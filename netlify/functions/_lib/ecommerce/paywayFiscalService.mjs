import { authorizeInvoice, reconcileInvoice, verifyAuthorizedInvoice } from "../arca/authorizer.mjs";
import { arcaSafeStatus, loadArcaPublicConfig } from "../arca/config.mjs";
import { invoiceEmailConfiguration } from "../arca/invoiceEmail.mjs";
import { inspectInvoicePdfReadiness } from "../arca/invoicePdf.mjs";
import { configuredFirebaseProjectId, PRODUCTION_FIREBASE_PROJECT_ID } from "../firebaseProject.mjs";
import { assertValidCuit } from "../arca/cuit.mjs";
import { resolveVoucherType } from "../arca/authorizationPlan.mjs";
import { getTaxpayer } from "../arca/registry.mjs";
import { syncInvoiceToSale } from "../arca/invoicePersistence.mjs";
import { adminGetDocument } from "../firestoreAdminRest.mjs";
import { normalizeBilling } from "./channelService.mjs";
import { commerceError } from "./commerceDomain.mjs";
import {
  assertRequestedInvoiceClass,
  prepareEcommerceInvoiceFiscal,
  resolveEcommerceReceiver,
} from "./fiscalService.mjs";
import { paywayAmount, paywayConfig } from "./paywayGateway.mjs";

export function webFiscalEnvironment(env) {
  if (env.PAYWAY_ENVIRONMENT !== "production") {
    paywayConfig(env);
    return "homologation";
  }
  if (env.CONTEXT !== "production" || env.ARCA_ENVIRONMENT !== "production" ||
      env.PAYWAY_ENABLED !== "true" || !env.PAYWAY_PRODUCTION_SITE_ID ||
      env.FIREBASE_PROJECT_ID !== PRODUCTION_FIREBASE_PROJECT_ID ||
      configuredFirebaseProjectId(env) !== PRODUCTION_FIREBASE_PROJECT_ID ||
      env.VITE_PREVIEW_FIREBASE_PROJECT_ID) {
    throw commerceError("payway-isolation-required", "Revisá el entorno de facturación.", 403);
  }
  loadArcaPublicConfig(env);
  return "production";
}

function assertFiscalReady(env, { requireCae = false } = {}) {
  const status = arcaSafeStatus(env);
  const production = status.environment === "production";
  const canIssue = production
    ? status.taSharedCacheConfigured && status.productionReadonlyEnabled && !status.productionCaeTargetSaleCode &&
      status.productionCaeEnabled && status.productionAutoAuthorizeEnabled &&
      status.productionInvoicePreparationEnabled && status.productionAutoAuthorizeSources.includes("ecommerce")
    : status.caeHomologationEnabled;
  if (!status.issuerConfigured || !status.pointOfSaleConfigured ||
      !status.issuerVatConditionConfigured || !status.credentialsReady ||
      (requireCae && (!canIssue || !status.invoicePdfIssuerReady || !(status.consumerFinalIdThreshold > 0)))) {
    throw commerceError("ecommerce-fiscal-unavailable", "La configuración fiscal está incompleta.", 503);
  }
}

export async function previewPaywayBilling(cuit, {
  env = process.env,
  checkReadiness = assertFiscalReady,
  lookup = getTaxpayer,
} = {}) {
  webFiscalEnvironment(env);
  if (typeof cuit !== "string" || !/^\d{2}-?\d{8}-?\d$/.test(cuit.trim()))
    throw commerceError("ecommerce-receiver-cuit-invalid", "Ingresá un CUIT válido.", 400);
  const digits = assertValidCuit(cuit);
  checkReadiness(env);
  let taxpayer;
  const receiver = await resolveEcommerceReceiver({ cuit: digits }, {
    env, getTaxpayerFn: async (id, options) => {
      taxpayer = await lookup(id, options);
      return taxpayer;
    },
  });
  const { voucherClass } = resolveVoucherType({
    issuerVatCondition: env.ARCA_ISSUER_VAT_CONDITION, receiverVatConditionId: receiver.vatConditionId,
  });
  const fiscal = taxpayer.fiscalAddress;
  return {
    voucherClass,
    name: (taxpayer.businessName || [taxpayer.lastName, taxpayer.firstName].filter(Boolean).join(" ")).slice(0, 200),
    address: {
      street: fiscal?.address?.slice(0, 100) || "",
      city: fiscal?.locality?.slice(0, 50) || "",
      province: fiscal?.province?.slice(0, 70) || "",
      postalCode: fiscal?.postalCode?.slice(0, 10) || "",
    },
  };
}

export function assertWebInvoiceReady(env) {
  const environment = webFiscalEnvironment(env);
  assertFiscalReady(env, { requireCae: true });
  if (!inspectInvoicePdfReadiness(env).ready)
    throw commerceError("ecommerce-fiscal-unavailable", "Revisá el encabezado del comprobante.", 503);
  loadArcaPublicConfig(env);
  resolveVoucherType({ issuerVatCondition: env.ARCA_ISSUER_VAT_CONDITION, receiverVatConditionId: 5 });
  if (environment === "production" && !invoiceEmailConfiguration(env).ready) {
    throw commerceError("ecommerce-fiscal-unavailable", "Falta configurar la entrega de facturas.", 503);
  }
}

export async function validatePaywayBilling(rawBilling, {
  env = process.env,
  checkReadiness = assertFiscalReady,
  resolveReceiver = resolveEcommerceReceiver,
} = {}) {
  if (rawBilling?.mode !== "fiscal") return;
  webFiscalEnvironment(env);
  const billing = normalizeBilling(rawBilling);
  checkReadiness(env);
  const receiver = await resolveReceiver({ cuit: billing.cuit }, { env });
  resolveVoucherType({ issuerVatCondition: env.ARCA_ISSUER_VAT_CONDITION, receiverVatConditionId: receiver.vatConditionId });
  assertRequestedInvoiceClass(billing, receiver, env);
}

export async function requestPaywayInvoice({
  orderId,
  order,
  existingInvoiceId = null,
  env = process.env,
  checkReadiness = assertFiscalReady,
  getDocument = adminGetDocument,
  prepare = prepareEcommerceInvoiceFiscal,
  authorize = authorizeInvoice,
  reconcile = reconcileInvoice,
  verify = verifyAuthorizedInvoice,
  sync = syncInvoiceToSale,
} = {}) {
  const environment = webFiscalEnvironment(env);
  const production = environment === "production";
  if (order?.sourceType !== "ecommerce" || order.paymentProvider !== "payway" ||
      order.paymentEnvironment !== (production ? "production" : "sandbox") ||
      order.paymentStatus !== "approved" || !order.saleId) {
    throw commerceError("ecommerce-payment-not-approved", "El pedido todavía no tiene un pago aprobado.", 409);
  }
  if (production) {
    const payment = (await getDocument(`payments/${order.paymentId}`, { env }))?.data;
    const receipt = payment?.gateway?.receipt;
    if (order.testData || order.simulated || order.status !== "confirmed" || !payment ||
        payment.testData || payment.simulated || payment.amount !== order.total || payment.currency !== "ARS" ||
        payment?.orderId !== orderId || payment.saleId !== order.saleId || payment.status !== "approved" ||
        payment.provider !== "payway" || payment.paymentEnvironment !== "production" ||
        receipt?.verified !== true || receipt.environment !== "production" || receipt.status !== "approved" ||
        receipt.siteId !== env.PAYWAY_PRODUCTION_SITE_ID || receipt.currency !== "ARS" ||
        !receipt.providerId || receipt.providerId !== order.paymentReference ||
        receipt.operationId !== payment.gateway.operationId || receipt.amount !== paywayAmount(order.total)) {
      throw commerceError("payway-evidence-required", "Falta confirmar el pago productivo.", 403);
    }
  }
  let invoiceId = order.invoiceId;
  let invoice = invoiceId ? (await getDocument(`invoices/${invoiceId}`, { env }))?.data : null;
  if (invoice && (invoice.fiscalEnvironment !== environment ||
      invoice.documentKind === "credit_note" || invoice.sourceType !== "ecommerce" || invoice.sourceId !== order.saleId ||
      (production && String(invoice.issuerCuit) !== env.ARCA_ISSUER_CUIT.replace(/\D/g, "")))) {
    throw commerceError("ecommerce-sale-invoice-conflict", "La factura no corresponde al pedido.", 409);
  }
  // A late confirmation in Gestión must never prepare or authorize a new voucher.
  if (existingInvoiceId !== null) {
    if (invoiceId !== existingInvoiceId || invoice?.status !== "authorized" || !invoice.authorization?.cae) {
      return { invoiceStatus: invoice?.status, documentAvailable: false };
    }
    let matched = invoice.verification?.matched === true;
    if (!matched && !invoice.verification?.checkedAt) {
      matched = (await verify({ invoiceId, env })).matched === true;
      await sync({ invoiceId, env });
    }
    return { invoiceStatus: "authorized", documentAvailable: matched };
  }
  checkReadiness(env, { requireCae: true });
  if (!invoice) {
    const prepared = await prepare({
      orderId,
      idempotencyKey: order.idempotencyKey,
      requestedByName: "Tienda Flor Mía",
      env,
    });
    invoiceId = prepared.invoiceId;
    invoice = (await getDocument(`invoices/${invoiceId}`, { env }))?.data;
  }
  const actions = { invoiceId, env };
  let invoiceStatus = invoice?.status || "pending";
  if (invoiceStatus === "authorized" && invoice.verification?.matched === true) {
    if (order.invoiceStatus !== "authorized") await sync(actions);
    return { invoiceStatus, documentAvailable: true };
  }
  if (invoiceStatus === "reconciling") {
    invoiceStatus = (await reconcile(actions)).status;
  } else if (invoiceStatus === "pending") {
    const result = await authorize({
      ...actions,
      issuerVatCondition: env.ARCA_ISSUER_VAT_CONDITION,
      allowCaeRequest: true,
      automaticRequest: true,
    });
    invoiceStatus = result.status;
  }
  let documentAvailable = false;
  if (invoiceStatus === "authorized") {
    documentAvailable = (await verify(actions)).matched === true;
  }
  await sync(actions);
  return { invoiceStatus, documentAvailable };
}
