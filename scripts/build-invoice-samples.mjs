import { mkdir, writeFile } from "node:fs/promises";
import { buildInvoiceSample } from "../netlify/functions/_lib/arca/invoicePdf.mjs";

// Static review files only. Never read issuer settings, sessions or sale records.
if (process.env.CONTEXT !== "deploy-preview") throw new Error("Solo para Deploy Preview.");

const env = {
  ARCA_ISSUER_CUIT: "30000000000",
  ARCA_ISSUER_LEGAL_NAME: "EMPRESA DE PRUEBA SOCIEDAD ANONIMA",
  ARCA_ISSUER_FISCAL_ADDRESS: "Calle de Prueba 123, Distrito Modelo, Mendoza (5500)",
  ARCA_ISSUER_COMMERCIAL_ADDRESS: "Avenida de Prueba 456, CABA",
  ARCA_ISSUER_GROSS_INCOME: "0000000",
  ARCA_ISSUER_ACTIVITY_START: "01/01/2020",
  ARCA_ISSUER_VAT_CONDITION: "responsable_inscripto",
};

const items = [
  ["Aceite de Oliva Arbequina 500 cc", 2, 14520],
  ["Aceite de Oliva Arbosana 500 cc", 1, 15125],
  ["Aceite de Oliva Coratina 500 cc", 1, 15125],
  ["Aceite de Oliva Arauco 500 cc", 1, 15730],
  ["Aceite de Oliva Picual 500 cc", 1, 14520],
  ["Aceite de Oliva Blend 500 cc", 2, 13915],
  ["Aceite de Oliva Virgen Extra 2 L", 1, 48400],
  ["Aceitunas Griegas 350 g", 2, 6050],
  ["Almendras 500 g", 1, 10890],
  ["Pistachos Tostados y Salados 400 g", 1, 18150],
].map(([name, qty, unitPrice], index) => ({ productId: String(index), name, qty, unitPrice, subtotal: qty * unitPrice }));

const subtotal = items.reduce((sum, item) => sum + item.subtotal, 0);
const discountTotal = 3630;
const total = subtotal - discountTotal;
const net = Math.round(total / 1.21);
await mkdir("dist/muestras", { recursive: true });
for (const voucherClass of ["A", "B"]) {
  const invoice = {
    receiverSnapshot: voucherClass === "A"
      ? { name: "Almacén de Prueba S.A.", vatConditionId: 1, documentType: 80, documentNumber: "30000000015" }
      : { vatConditionId: 5, documentType: 99, documentNumber: "0" },
    saleSnapshot: {
      saleCode: "FM-PRUEBA-0001", locationName: "Local de prueba", payment: { label: "Pago con débito" },
      items, subtotal, discountTotal, total, discounts: [{ name: "Promo 3 AOVE", amountApplied: discountTotal }],
    },
    productFiscalSnapshot: items.map(({ productId }) => ({ productId, arcaVatRate: 21 })),
    authorization: {
      voucherClass, voucherType: voucherClass === "A" ? 1 : 6, pointOfSale: 99999, voucherNumber: 99999999,
      fiscal: { net, vat: total - net, total }, cae: "00000000000000", caeExpiration: "20270110",
    },
  };
  for (const thermal of [false, true]) {
    const { pdf } = buildInvoiceSample({ invoice, env, issueDate: "2026-12-31", thermal });
    const prefix = thermal ? "ticket-58mm" : "factura";
    await writeFile(`dist/muestras/${prefix}-${voucherClass.toLowerCase()}.pdf`, pdf);
  }
}
