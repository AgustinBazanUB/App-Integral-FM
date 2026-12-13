import { createHash } from "node:crypto";
import { adminGetDocument } from "../firestoreAdminRest.mjs";
import { buildInvoicePdf } from "../arca/invoicePdf.mjs";
import { sendInvoiceEmail } from "../arca/invoiceEmail.mjs";
import { requestPaywayInvoice, webFiscalEnvironment } from "./paywayFiscalService.mjs";

export function orderHasDocument(order, invoice) {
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
  send = sendInvoiceEmail, render = buildInvoicePdf,
} = {}) {
  const path = `orders/${orderId}`;
  const order = (await getDocument(path, { env }))?.data;
  const result = await issue({ orderId, order, env, getDocument });
  if (!result.documentAvailable) return result;
  const current = (await getDocument(path, { env }))?.data;
  const invoiceId = current?.invoiceId;
  const invoice = invoiceId && (await getDocument(`invoices/${invoiceId}`, { env }))?.data;
  if (!orderHasDocument(current, invoice) || current.saleId !== order.saleId) {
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
    const { pdf, filename } = render({ invoice, env });
    await send({ invoiceId, invoice, pdf, filename, to: current.customer.email,
      requestId, uid: "ecommerce", env });
    return { ...result, emailStatus: "accepted" };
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
