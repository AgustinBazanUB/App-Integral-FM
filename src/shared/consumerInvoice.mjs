import { isValidCuit } from "../../netlify/functions/_lib/arca/cuit.mjs";

// ARCA, RG 1415 Anexo II. Se admite identificar antes del límite general.
export function consumerThreshold(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? Math.min(amount, 10000000) : 10000000;
}

export function validConsumerDocument(type, value) {
  const number = String(value ?? "").trim();
  if (Number(type) === 96) return /^\d{7,8}$/.test(number) && Number(number) > 0;
  return [80, 86, 87].includes(Number(type)) && /^\d{2}-?\d{8}-?\d$/.test(number) &&
    Number(number.replaceAll("-", "")) > 0 && isValidCuit(number);
}
