import { createHash } from "node:crypto";
import { adminGetDocument } from "../firestoreAdminRest.mjs";
import { buildInvoicePdf } from "../arca/invoicePdf.mjs";
import { syncInvoiceToSale } from "../arca/invoicePersistence.mjs";
import { sendInvoiceEmail } from "../arca/invoiceEmail.mjs";
import { requestPaywayInvoice, webFiscalEnvironment } from "./paywayFiscalService.mjs";

export function orderHasDocument(order, invoice) {
  const billing = order?.billing;
  const receiver = invoice?.authorization?.receiverDocument || invoice?.receiverSnapshot;
  if (billing) {
    const fiscal = billing.mode === "fiscal";
    const type = fiscal ? 80 : Number(billing.documentNumber ? billing.documentType : 99);
    const number = String(fiscal ? billing.cuit : billing.documentNumber || "0").replace(/\D/g, "");
    if (!number || Number(receiver?.documentType) !== type || String(receiver?.documentNumber) !== number ||
        (billing.requestedClass && invoice?.authorization?.voucherClass !== billing.requestedClass)) return false;
  }
  if (order?.paymentEnvironment === "production" && (!billing || order.paymentProvider !== "payway" ||
      !order.total || invoice?.authorization?.fiscal?.total !== order.total)) return false;
  return Boolean(order?.saleId && order.paymentStatus === "approved" && order.sourceType === "ecommerce" &&
    ["sandbox", "production"].includes(order.paymentEnvironment) &&
    (order.paymentEnvironment === "sandbox" ||
      (!order.testData && !order.simulated && !invoice?.testData && !invoice?.simulated)) &&
    invoice?.sourceType === "ecommerce" && invoice.sourceId === order.saleId &&
    invoice.documentKind !== "credit_note" && invoice.status === "authorized" &&
    invoice.verification?.matched === true && invoice.authorization?.cae &&
    invoice.fiscalEnvironment === (order.paymentEnvironment === "sandbox" ? "homologation" : "production"));
}

// Only the server can select the destination, invoice and idempotency key.
export async function deliverOrderInvoice(orderId, {
  env = process.env, getDocument = adminGetDocument, issue = requestPaywayInvoice,
  send = sendInvoiceEmail, render = buildInvoicePdf, existingInvoiceId = null,
} = {}) {
  const path = `orders/${orderId}`;
  const order = (await getDocument(path, { env }))?.data;
  const result = await issue({ orderId, order, env, getDocument, existingInvoiceId });
  if (!result.documentAvailable) return result;
  const current = (await getDocument(path, { env }))?.data;
  const invoiceId = current?.invoiceId;
  const invoice = invoiceId && (await getDocument(`invoices/${invoiceId}`, { env }))?.data;
  if (!orderHasDocument(current, invoice) || current.saleId !== order.saleId ||
      (existingInvoiceId !== null && invoiceId !== existingInvoiceId)) {
    return { invoiceStatus: result.invoiceStatus, documentAvailable: false };
  }
  if (current.paymentEnvironment === "sandbox") return { ...result, emailStatus: "test" };
  if (webFiscalEnvironment(env) !== "production" || current.paymentEnvironment !== "production" ||
      current.testData || current.simulated || invoice.simulated || invoice.testData ||
      String(invoice.issuerCuit) !== env.ARCA_ISSUER_CUIT.replace(/\D/g, "")) {
    return { ...result, documentAvailable: false };
  }
  const requestId = createHash("sha256").update("web-invoice|" + invoiceId).digest("hex");
  try {
    const sale = (await getDocument(`sales/${current.saleId}`, { env }))?.data;
    if (sale?.status !== "active" || sale.fiscalCancellation || sale.orderId !== orderId ||
        sale.fiscalInvoiceId !== invoiceId || sale.total !== current.total || sale.testData || sale.simulated) {
      return { ...result, emailStatus: "withheld" };
    }
    const { pdf, filename } = render({ invoice, env });
    await send({ invoiceId, invoice, pdf, filename, to: current.customer.email,
      requestId, uid: "ecommerce", env });
    return { ...result, emailStatus: "accepted" };
  } catch {
    return { ...result, emailStatus: "unconfirmed" };
  }
}

// Called only after a Gestión authorization, verification or reconciliation.
// SMTP runs outside the Firestore transaction, with the same key as checkout.
export async function syncAndDeliverInvoice({ invoiceId, env = process.env }, {
  sync = syncInvoiceToSale, deliver = deliverOrderInvoice,
} = {}) {
  const result = await sync({ invoiceId, env });
  const fiscal = result.fiscalInvoice;
  if (!result.orderId || fiscal?.sourceType !== "ecommerce" || fiscal.status !== "authorized" ||
      fiscal.environment !== "production" || env.CONTEXT !== "production" ||
      !fiscal.cae || fiscal.verificationMatched === false) return result;
  try {
    const delivery = await deliver(result.orderId, { env, existingInvoiceId: invoiceId });
    return { ...result, emailStatus: delivery.emailStatus || "withheld" };
  } catch {
    return { ...result, emailStatus: "unconfirmed" };
  }
}

// Both checkout and administrative reconciliation run this after the payment commit.
export async function invoiceAfterPayment(result, deliver = deliverOrderInvoice) {
  const order = result.order;
  if (!order?.saleId || order.paymentStatus !== "approved") return result;
  try {
    const invoice = await deliver(order.id);
    return { ...result, order: { ...order, ...invoice } };
  } catch {
    // Preserve the approved payment. The buyer can retry the same invoice privately.
    return { ...result, order: { ...order, documentAvailable: false, invoiceRetry: true } };
  }
}
