export function arcaSourceTypeForSale(sale = {}) {
  if (["admin_quick_sale", "seller_sale", "ecommerce"].includes(sale.sourceType)) return sale.sourceType;
  if (sale.fiscalInvoice?.sourceType) return sale.fiscalInvoice.sourceType;
  if (sale.ticketRequested === true || "ticketStatus" in sale) return "seller_sale";
  return "admin_quick_sale";
}

export function supportsThermalInvoice(sourceType, documentKind) {
  return documentKind !== "credit_note" && ["admin_quick_sale", "seller_sale"].includes(sourceType);
}

export function requestsThermalPrint({ mode, disposition, print58 }) {
  return mode === "pdf" && disposition === "inline" && print58 === true;
}
