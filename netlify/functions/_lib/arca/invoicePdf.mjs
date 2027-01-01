import { supportsThermalInvoice } from "../../../../src/shared/arcaSourceType.mjs";
import { buildArcaQrPayload, qrMatrix } from "./invoiceQr.mjs";
import { invoiceLogo } from "./invoiceLogo.mjs";

import {
  money, dmy, ymd, wrap, commandText, commandLine, commandRect, assemblePdf,
  issuerVatLabel, receiverVatLabel, receiverDocumentLabel, drawQr,
} from "./invoicePdfDrawing.mjs";
import { renderThermal } from "./invoiceThermal.mjs";

function issuerHeader(issuer) {
  const fields = [
    ["Razón social:", 101, issuer.legalName],
    ["Dirección fiscal:", 111, issuer.fiscalAddress],
    ["Dirección comercial:", 130, issuer.commercialAddress],
  ];
  for (const size of [8, 7.5, 7]) {
    let y = 793;
    let header = "";
    for (const [label, x, value] of fields) {
      if (!value) continue;
      header += commandText(39, y, 8, label, true);
      const lines = wrap(value, 217, size, 256 - x);
      lines.forEach((line, index) => {
        header += commandText(index ? 39 : x, y, size, line);
        y -= 10;
      });
      y -= 3;
    }
    if (y >= 702) return header;
  }
  throw Object.assign(new Error("Los datos del emisor exceden el espacio del encabezado del PDF."), {
    code: "arca-pdf-issuer-address-too-long", status: 409,
  });
}

function amount(x, y, value, size = 9, bold = false) {
  const label = money(Math.abs(value || 0));
  // Tabular figures in Helvetica: digits 556, periods and commas 278 units.
  const width = label.replace(/[.,]/g, "").length * 0.556 + (label.match(/[.,]/g) || []).length * 0.278;
  const fontSize = Math.min(size, Math.floor(580 / width) / 10);
  const start = Number((x + 61 - width * fontSize).toFixed(2));
  return commandText(value < 0 ? x - 11 : x - 5, y, size, value < 0 ? "- $" : "$", bold)
    + commandText(start, y, fontSize, label, bold);
}

function tableHeader(y) {
  return commandText(39, y, 9, "Cantidad", true)
    + commandText(100, y, 9, "Detalle", true)
    + commandText(362, y, 9, "P. Unitario", true)
    + commandText(477, y, 9, "Subtotal", true)
    + commandLine(35, y - 11, 560, y - 11);
}

function requiredIssuer(env = {}) {
  const issuer = {
    legalName: String(env.ARCA_ISSUER_LEGAL_NAME || "").trim(),
    fiscalAddress: String(env.ARCA_ISSUER_FISCAL_ADDRESS || "").trim(),
    commercialAddress: String(
      env.ARCA_ISSUER_COMMERCIAL_ADDRESS || env.ARCA_ISSUER_FISCAL_ADDRESS || "",
    ).trim(),
    grossIncome: String(env.ARCA_ISSUER_GROSS_INCOME || "").trim(),
    activityStart: String(env.ARCA_ISSUER_ACTIVITY_START || "").trim(),
    vatCondition: String(env.ARCA_ISSUER_VAT_CONDITION || "").trim(),
  };
  const missing = Object.entries(issuer)
    .filter(([key, value]) => key !== "fiscalAddress" && !value)
    .map(([key]) => key);
  if (missing.length) {
    const error = new Error(`Faltan datos del emisor para generar un comprobante PDF completo: ${missing.join(", ")}.`);
    error.code = "arca-pdf-issuer-data-missing";
    error.status = 409;
    error.missing = missing;
    throw error;
  }
  return { ...issuer, header: issuerHeader(issuer) };
}

export function inspectInvoicePdfReadiness(env = {}) {
  try {
    requiredIssuer(env);
    return { ready: true, missing: [] };
  } catch (error) {
    return { ready: false, missing: Array.isArray(error.missing) ? error.missing : [] };
  }
}

export function buildInvoicePdf({ invoice, env = {}, print58 = false } = {}) {
  if (!invoice || invoice.status !== "authorized") {
    const error = new Error("Sólo se puede generar el PDF de una factura autorizada.");
    error.code = "arca-pdf-invoice-not-authorized";
    error.status = 409;
    throw error;
  }
  if (invoice.verification?.matched !== true) {
    const error = new Error("La factura debe estar verificada contra ARCA antes de generar el PDF.");
    error.code = "arca-pdf-invoice-not-verified";
    error.status = 409;
    throw error;
  }

  const issuer = requiredIssuer(env);
  const auth = invoice.authorization || {};
  const sale = invoice.saleSnapshot || {};
  const receiver = invoice.receiverSnapshot || {};
  const fiscal = auth.fiscal || {};
  const issueDate = ymd(auth.authorizedAt || auth.plannedAt || sale.saleCreatedAt || invoice.createdAt);
  const qr = buildArcaQrPayload({
    issueDate,
    issuerCuit: invoice.issuerCuit || env.ARCA_ISSUER_CUIT,
    pointOfSale: auth.pointOfSale,
    voucherType: auth.voucherType,
    voucherNumber: auth.voucherNumber,
    total: fiscal.total ?? sale.total,
    receiverDocumentType: auth.receiverDocument?.documentType ?? receiver.documentType,
    receiverDocumentNumber: auth.receiverDocument?.documentNumber ?? receiver.documentNumber,
    cae: auth.cae,
  });
  const thermal = print58 === true && supportsThermalInvoice(invoice.sourceType, invoice.documentKind);
  const result = renderInvoiceLayout({
    invoice, issuer, issueDate, qrText: qr.url, thermal,
    issuerCuit: invoice.issuerCuit || env.ARCA_ISSUER_CUIT,
  });
  return { ...result, qrUrl: qr.url };
}

// The offline sample shares only the drawing code. No request can select a
// different QR, issuer or authorization path in buildInvoicePdf.
export function buildInvoiceSample({ invoice, env, issueDate, thermal = false }) {
  return renderInvoiceLayout({
    invoice, issuer: requiredIssuer(env), issueDate, issuerCuit: env.ARCA_ISSUER_CUIT, thermal,
    qrText: "FLOR MIA - QR FICTICIO - SIN VALIDEZ FISCAL", sample: true,
  });
}

function renderInvoiceLayout({ invoice, issuer, issueDate, issuerCuit, qrText, thermal, sample = false }) {
  const auth = invoice.authorization || {};
  const sale = invoice.saleSnapshot || {};
  const receiver = invoice.receiverSnapshot || {};
  const fiscal = auth.fiscal || {};
  const matrix = qrMatrix(qrText);
  const voucherClass = String(auth.voucherClass || "").toUpperCase();
  const documentTitle = invoice.documentKind === "credit_note" ? "Nota de crédito" : "Factura";
  const voucherCode = String(auth.voucherType || "").padStart(2, "0");
  issuerCuit = String(issuerCuit || "").replace(/\D/g, "");
  const displayedCuit = issuerCuit.length === 11
    ? `${issuerCuit.slice(0, 2)}-${issuerCuit.slice(2, 10)}-${issuerCuit.slice(10)}`
    : issuerCuit;
  const customerName = receiver.name || sale.customer?.name || (Number(receiver.vatConditionId) === 5 ? "A CONSUMIDOR FINAL" : "NR");
  const docType = auth.receiverDocument?.documentType ?? receiver.documentType;
  const docNumber = auth.receiverDocument?.documentNumber ?? receiver.documentNumber;
  const filename = `${invoice.documentKind === "credit_note" ? "Nota_de_credito" : "Factura"}_${voucherClass || "ARCA"}_${String(auth.pointOfSale || "").padStart(5, "0")}-${String(auth.voucherNumber || "").padStart(8, "0")}.pdf`;
  const items = Array.isArray(sale.items) ? sale.items : [];
  const fiscalProducts = Array.isArray(invoice.productFiscalSnapshot) ? invoice.productFiscalSnapshot : [];
  const vatRateByProduct = new Map(fiscalProducts.map((product) => [String(product.productId || ""), product.arcaVatRate]));
  const rows = items.map(item => {
    const rate = vatRateByProduct.get(String(item.productId || ""));
    const rateLabel = rate == null || !Number.isFinite(Number(rate))
      ? ""
      : ` (IVA ${Number(rate).toLocaleString("es-AR", { maximumFractionDigits: 1 })}%)`;
    return { item, rateLabel, value: item.subtotal };
  });
  for (const discount of Array.isArray(sale.discounts) ? sale.discounts : []) {
    if (Number(discount?.amountApplied) > 0) {
      rows.push({ discount: discount.name || "Descuento aplicado", value: -discount.amountApplied });
    }
  }

  if (thermal) {
    const pdf = renderThermal({
      issuer, displayedCuit, issueDate, customerName, docType, docNumber, voucherCode, voucherClass,
      invoice, rows, matrix, sample,
    });
    return { pdf, filename: "Ticket_58mm_" + filename };
  }

  const pages = [];
  let stream = "";
  const pushPage = () => {
    pages.push(stream);
    stream = "";
  };

  // Match the supplied paper invoice's three-part composition: boxed issuer,
  // open transaction detail, and a separate authorization/QR footer.
  stream += commandRect(30, 694, 535, 116);
  stream += commandRect(263, 740, 69, 70);
  stream += commandText(285, 770, 34, voucherClass || "-", true);
  stream += commandText(275, 750, 9, `Código ${voucherCode}`);
  stream += issuer.header;
  stream += invoiceLogo();
  stream += commandText(39, 705, 8, "Condición de IVA:", true);
  stream += commandText(117, 705, 8, issuerVatLabel(issuer.vatCondition));
  stream += commandText(353, 790, invoice.documentKind === "credit_note" ? 10 : 12, documentTitle.toUpperCase(), true);
  stream += commandText(353, 774, 8, `PV: ${String(auth.pointOfSale || "").padStart(5, "0")} - N° ${String(auth.voucherNumber || "").padStart(8, "0")}`, true);
  stream += commandText(353, 757, 8, `Fecha Emisión: ${dmy(issueDate)}`, true);
  stream += commandText(353, 740, 8, `CUIT: ${displayedCuit}`, true);
  stream += commandText(353, 723, 8, `Ingresos Brutos: ${issuer.grossIncome}`, true);
  stream += commandText(353, 706, 8, `Inicio de Actividades: ${issuer.activityStart}`, true);

  stream += commandText(39, 673, 8, "Razón social:", true);
  const nameLines = wrap(customerName, 188, 8);
  stream += commandText(110, 673, 8, nameLines.length === 1 ? customerName : "Ver razón social debajo");
  stream += commandText(39, 655, 8, "Cond. de IVA:", true);
  stream += commandText(110, 655, 8, receiverVatLabel(receiver.vatConditionId || auth.receiverVatConditionId));
  stream += commandText(39, 637, 8, "Documento:", true);
  stream += commandText(110, 637, 8, receiverDocumentLabel(docType, docNumber));
  stream += commandText(307, 673, 8, "Venta origen:", true);
  stream += commandText(374, 673, 8, sale.saleCode || invoice.sourceId || "-");
  if (sale.payment?.label || sale.payment?.method) {
    stream += commandText(307, 655, 8, "Cond. de venta:", true);
    stream += commandText(385, 655, 8, sale.payment.label || sale.payment.method);
  }
  if (sale.locationName) {
    stream += commandText(307, 637, 8, "Ubicación:", true);
    stream += commandText(361, 637, 8, sale.locationName);
  }

  const nameDetails = nameLines.length > 1 ? wrap("Razón social: " + customerName, 515, 8) : [];
  nameDetails.forEach((line, index) => {
    stream += commandText(39, 619 - index * 10, 8, line);
  });
  const extraHeight = Math.max(0, nameDetails.length - 1) * 10;
  if (invoice.documentKind === "credit_note") {
    const original=invoice.associatedInvoice?.authorization || {};
    stream += commandText(39, 605 - extraHeight, 9, `Factura asociada: ${original.voucherClass || ""} ${String(original.pointOfSale || "").padStart(5,"0")}-${String(original.voucherNumber || "").padStart(8,"0")}`, true);
    stream += commandText(39, 589 - extraHeight, 8, "Anulación total de la venta original.");
  }
  // Keep a line for the discount and reserve space for totals, B transparency and QR.
  for (const row of rows) {
    const description = row.item
      ? (row.item.name || row.item.productName || "Producto") + row.rateLabel
      : "Descuento: " + row.discount;
    row.lines = wrap(description, 250);
  }
  const firstHeader = invoice.documentKind === "credit_note" ? 566 - extraHeight : 590 - extraHeight;
  stream += tableHeader(firstHeader);
  let y = firstHeader - 30;
  const bottom = 308;
  const continuationHeight = 10;
  const wrappedHeight = rows.reduce((height, row) => height + (row.lines.length - 1) * continuationHeight, 0);
  const available = Math.floor((y - bottom - wrappedHeight) / Math.max(1, rows.length - 1));
  const pitch = available < 15 ? 22 : Math.min(22, available);
  const nextPage = () => {
    stream += commandText(39, 275, 8, "Continúa en la página siguiente.");
    pushPage();
    stream += commandText(39, 790, 10, `${issuer.legalName} · ${documentTitle} ${voucherClass} ${auth.pointOfSale}-${auth.voucherNumber}`, true);
    stream += commandLine(35, 776, 560, 776);
    stream += tableHeader(755);
    y = 725;
  };
  for (const { item, lines, value } of rows) {
    if (y - (lines.length - 1) * continuationHeight < bottom) nextPage();
    if (item) {
      stream += commandText(56, y, 9, String(item.qty || 0));
      stream += amount(367, y, item.unitPrice);
    }
    stream += amount(482, y, value);
    lines.forEach((line, index) => {
      if (index) y -= continuationHeight;
      if (y < bottom) nextPage();
      stream += commandText(100, y, index ? 8 : 9, line);
    });
    y -= pitch;
  }

  y = Math.min(y + pitch - 42, 405);
  stream += commandText(354, y, 9, "Sub-Total:", true);
  stream += amount(482, y, sale.subtotal ?? sale.totalBeforeDiscounts ?? sale.total);
  y -= 19;
  if (Number(sale.discountTotal || 0) > 0) {
    stream += commandText(354, y, 9, "Descuentos:");
    stream += amount(482, y, -sale.discountTotal);
    y -= 19;
  }
  stream += commandText(354, y, 9, "Neto gravado:");
  stream += amount(482, y, fiscal.net);
  y -= 19;
  stream += commandText(354, y, 9, "IVA:");
  stream += amount(482, y, fiscal.vat);
  y -= 25;
  stream += commandText(354, y, 11, "Total:", true);
  stream += amount(482, y, fiscal.total ?? sale.total, 11, true);

  if (voucherClass === "B") {
    stream += commandText(39, 239, 8, "Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)", true);
    stream += commandText(39, 223, 8, `IVA Contenido: $ ${money(fiscal.vat)}`);
    stream += commandText(39, 208, 8, `Otros Impuestos Nacionales Indirectos: $ ${money(fiscal.tributes || 0)}`);
  }

  stream += commandRect(30, 55, 535, 105);
  stream += drawQr(matrix, 47, 73, 1.15);
  stream += commandText(133, 130, 10, `CAE N°: ${auth.cae || "-"}`, true);
  stream += commandText(133, 109, 10, `VTO. CAE: ${dmy(auth.caeExpiration)}`, true);
  stream += commandText(133, 73, 7, `Hoja: ${pages.length + 1} de ${pages.length + 1}`);
  stream += commandText(508, 73, 8, "ORIGINAL");
  if (sample) {
    stream += commandText(338, 130, 10, "MUESTRA SIN VALIDEZ FISCAL", true);
    stream += commandText(380, 109, 9, "CAE y QR ficticios");
  } else if (invoice.fiscalEnvironment !== "production") {
    stream += commandText(235, 93, 8, "HOMOLOGACIÓN - SIN VALIDEZ FISCAL", true);
  }

  pushPage();
  const output = assemblePdf(pages);
  return { pdf: output, filename };
}
