import { invoiceLogo } from "./invoiceLogo.mjs";
import {
  assemblePdf, commandText, commandLine, drawQr, wrap, dmy, money,
  issuerVatLabel, receiverVatLabel, receiverDocumentLabel,
} from "./invoicePdfDrawing.mjs";

const mm = 72 / 25.4;
const roll = 58 * mm;
const left = 5 * mm;
const right = roll - left;
const width = right - left;

// Draw down from the top, then set the MediaBox to the actual roll length.
// No scaling, rasterized fonts or assumed A4 printer margins.
export function renderThermal({
  issuer, displayedCuit, issueDate, customerName, docType, docNumber,
  voucherCode, voucherClass, invoice, rows, matrix, sample,
}) {
  const auth = invoice.authorization || {};
  const fiscal = auth.fiscal || {};
  const sale = invoice.saleSnapshot || {};
  const receiver = invoice.receiverSnapshot || {};
  let y = -5 * mm;
  let stream = "";
  const line = (value, size = 7.5, bold = false) => {
    for (const part of wrap(value, width - 1, size)) {
      y -= size + 2;
      stream += commandText(left, y, size, part, bold);
    }
  };
  const rule = () => {
    y -= 5;
    stream += commandLine(left, y, right, y, 0.65);
    y -= 3;
  };
  const pair = (label, value, size = 8, bold = false) => {
    const digits = money(Math.abs(value || 0));
    const text = (value < 0 ? "-$ " : "$ ") + digits;
    const units = digits.replace(/[.,]/g, "").length * 0.556
      + (digits.match(/[.,]/g) || []).length * 0.278 + 0.834 + (value < 0 ? 0.333 : 0);
    const x = right - size * units;
    if (wrap(label, Math.max(10, x - left - 3), size).length > 1) {
      line(label, size, bold);
    } else {
      stream += commandText(left, y - size - 2, size, label, bold);
    }
    y -= size + 2;
    stream += commandText(x, y, size, text, bold);
  };

  stream += invoiceLogo(right - 30, y, 30);
  stream += commandText(left, y - 12, 12, "FACTURA " + voucherClass, true);
  stream += commandText(left, y - 23, 7.5, "Código " + voucherCode + " / ORIGINAL");
  stream += commandText(left, y - 34, 8, String(auth.pointOfSale).padStart(5, "0") + "-" + String(auth.voucherNumber).padStart(8, "0"), true);
  y -= 37;
  line("Fecha de emisión: " + dmy(issueDate));
  if (sample) line("PRUEBA SIN VALIDEZ FISCAL", 7.5, true);
  else if (invoice.fiscalEnvironment !== "production") line("HOMOLOGACIÓN SIN VALIDEZ FISCAL", 7.5, true);
  rule();
  line(issuer.legalName, 8, true);
  line("CUIT: " + displayedCuit);
  line("IVA " + issuerVatLabel(issuer.vatCondition));
  line("IIBB: " + issuer.grossIncome);
  line("Inicio de act.: " + issuer.activityStart);
  if (issuer.fiscalAddress) line("Fiscal: " + issuer.fiscalAddress);
  line("Comercial: " + issuer.commercialAddress);
  rule();
  line(customerName, 8, true);
  if (Number(docType) !== 99) {
    line(receiverDocumentLabel(docType, docNumber));
    line(receiverVatLabel(receiver.vatConditionId || auth.receiverVatConditionId));
  }
  if (receiver.address) line(receiver.address);
  if (sale.saleCode) line("Venta: " + sale.saleCode);
  if (sale.locationName) line("Ubicación: " + sale.locationName);
  const payment = sale.payment?.label || sale.payment?.method;
  if (payment) line("Pago: " + payment);
  rule();
  line("DETALLE", 8, true);
  for (const { item, rateLabel, discount, value } of rows) {
    y -= 3;
    if (item) {
      const product = item.name || item.productName || "Producto";
      // Keep the unit beside the package size when the description wraps.
      line(product.replace(/(\d)\s+(kg|g|ml|cc|l)\b/gi, "$1\u00a0$2"), 7.5, true);
      pair(item.qty + " x " + money(item.unitPrice) + rateLabel, value, 7);
    } else {
      line("Descuento: " + discount, 7.5);
      pair("Bonificación", value, 7.5);
    }
  }
  rule();
  pair("Subtotal", sale.subtotal ?? sale.totalBeforeDiscounts ?? sale.total);
  if (Number(sale.discountTotal) > 0) pair("Descuentos", -sale.discountTotal);
  if (voucherClass === "A") {
    pair("Neto gravado", fiscal.net);
    pair("IVA", fiscal.vat);
    if (fiscal.tributes) pair("Otros tributos", fiscal.tributes);
  }
  y -= 3;
  pair("TOTAL", fiscal.total ?? sale.total, 11, true);
  if (voucherClass === "B") {
    rule();
    line("Régimen de Transparencia Fiscal al Consumidor (Ley 27.743)", 7, true);
    pair("IVA contenido", fiscal.vat, 7);
    pair("Otros imp. nac. indirectos", fiscal.tributes, 7);
  }
  rule();
  line("CAE N°: " + auth.cae, 8, true);
  line("Vto. CAE: " + dmy(auth.caeExpiration), 7.5);
  if (sample) line("CAE y QR ficticios", 7.5);
  const moduleSize = 4 * 72 / 203;
  const side = matrix.length * moduleSize;
  y -= side + 8;
  stream += drawQr(matrix, (roll - side) / 2, y, moduleSize);
  const height = Math.ceil(-y + 6 * mm);
  return assemblePdf([`q 1 0 0 1 0 ${height} cm\n${stream}Q\n`], roll, height);
}
