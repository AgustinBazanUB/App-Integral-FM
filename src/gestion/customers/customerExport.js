import {
  addArgentinaDays,
  argentinaDateFromKey,
  argentinaDateKey,
  argentinaPeriodRange,
  lastSevenArgentinaDays,
} from "../../modules/locations/domain/time.js";
import { customerCommunicationAllowed } from "../marketing/whatsapp/campaignDomain.js";
import {
  canonicalWhatsAppPhone,
  cleanCustomerName,
  customerWhatsAppUrl,
  customerZoneLabel,
  formatPhoneForDisplay,
  normalizeCustomerPhone,
  normalizedSearchText,
} from "./customerDomain.js";

export const CUSTOMER_EXPORT_ZONE_ALL = "all";
export const CUSTOMER_EXPORT_ZONE_NONE = "__none";

export const CUSTOMER_EXPORT_DATE_PRESETS = Object.freeze([
  { id: "all", label: "Todas las fechas (todos)" },
  { id: "this_week", label: "Agregados esta semana" },
  { id: "this_month", label: "Agregados este mes" },
  { id: "this_year", label: "Agregados este año" },
  { id: "last_7_days", label: "Últimos 7 días" },
  { id: "last_30_days", label: "Últimos 30 días" },
  { id: "custom", label: "Rango personalizado" },
]);

export const CUSTOMER_EXPORT_FORMATS = Object.freeze([
  { id: "csv", label: "CSV (.csv) — Excel, Google Sheets y envío masivo" },
  { id: "json", label: "JSON (.json) — Estructurado para automatización y asistente" },
]);

export const CUSTOMER_EXPORT_HEADERS = Object.freeze([
  "Telefono",
  "Telefono Visible",
  "Nombre y Apellido",
  "Zona",
  "WhatsApp URL",
  "Fecha Alta",
  "Apto WhatsApp",
  "ID Cliente",
]);

export function toCustomerDate(value) {
  if (!value) return null;
  if (typeof value.toDate === "function") {
    const converted = value.toDate();
    return converted instanceof Date && !Number.isNaN(converted.valueOf()) ? converted : null;
  }
  if (typeof value === "object") {
    const seconds = value.seconds ?? value._seconds;
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      const nanos = Number(value.nanoseconds ?? value._nanoseconds ?? 0);
      const converted = new Date(seconds * 1000 + Math.floor(nanos / 1e6));
      return Number.isNaN(converted.valueOf()) ? null : converted;
    }
  }
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.valueOf()) ? null : date;
}

export function customerAddedDate(customer = {}) {
  return toCustomerDate(customer.originalCreatedAt) || toCustomerDate(customer.createdAt) || null;
}

export function resolveCustomerExportDateRange(
  { datePreset = "all", fromDate = "", toDate = "" } = {},
  now = new Date(),
) {
  if (!datePreset || datePreset === "all") return null;

  if (datePreset === "this_week") {
    const range = argentinaPeriodRange("week", now);
    return { ...range, preset: datePreset, label: "Agregados esta semana" };
  }
  if (datePreset === "this_month") {
    const range = argentinaPeriodRange("month", now);
    return { ...range, preset: datePreset, label: "Agregados este mes" };
  }
  if (datePreset === "this_year") {
    const range = argentinaPeriodRange("year", now);
    return { ...range, preset: datePreset, label: "Agregados este año" };
  }
  if (datePreset === "last_7_days") {
    const { start, end } = lastSevenArgentinaDays(now);
    return { start, end, preset: datePreset, label: "Últimos 7 días" };
  }
  if (datePreset === "last_30_days") {
    const today = argentinaDateFromKey(argentinaDateKey(now));
    return {
      start: addArgentinaDays(today, -29),
      end: addArgentinaDays(today, 1),
      preset: datePreset,
      label: "Últimos 30 días",
    };
  }
  if (datePreset === "custom") {
    if (!fromDate && !toDate) return null;
    const start = fromDate ? argentinaDateFromKey(fromDate) : null;
    const end = toDate ? addArgentinaDays(argentinaDateFromKey(toDate), 1) : null;
    if (start && end && start >= end) {
      throw new Error("La fecha «Desde» no puede ser posterior a la fecha «Hasta».");
    }
    return {
      start,
      end,
      preset: datePreset,
      label: `${fromDate || "inicio"} a ${toDate || "hoy"}`,
    };
  }
  throw new Error("Elegí un filtro de fecha válido.");
}

export function collectExportZoneOptions(customers = [], configuredZones = []) {
  const nonDeleted = (customers || []).filter((customer) => customer && customer.deleted !== true);
  const byKey = new Map();
  let withoutZoneCount = 0;

  (configuredZones || []).forEach((zone) => {
    const name = String(zone?.name || "").trim();
    const key = normalizedSearchText(name);
    if (!key) return;
    byKey.set(key, {
      value: zone.id ? `id:${zone.id}` : `name:${key}`,
      zoneId: zone.id || "",
      label: name,
      normalizedName: key,
      order: Number(zone.order || 0),
      active: zone.active !== false,
      custom: false,
      count: 0,
    });
  });

  const byId = new Map(
    [...byKey.values()]
      .filter((option) => option.zoneId)
      .map((option) => [option.zoneId, option]),
  );

  nonDeleted.forEach((customer) => {
    const label = customerZoneLabel(customer);
    const key = normalizedSearchText(label);
    const matched = (customer.zoneId && byId.get(customer.zoneId)) || (key ? byKey.get(key) : null);
    if (matched) {
      matched.count += 1;
      return;
    }
    if (!key) {
      withoutZoneCount += 1;
      return;
    }
    byKey.set(key, {
      value: `name:${key}`,
      zoneId: "",
      label,
      normalizedName: key,
      order: Number.MAX_SAFE_INTEGER,
      active: true,
      custom: true,
      count: 1,
    });
  });

  const options = [...byKey.values()].sort(
    (a, b) =>
      Number(a.custom) - Number(b.custom)
      || a.order - b.order
      || a.label.localeCompare(b.label, "es"),
  );

  return { options, withoutZoneCount, totalCount: nonDeleted.length };
}

function matchesExportZone(customer, zoneFilter, zoneOptions = []) {
  if (!zoneFilter || zoneFilter === CUSTOMER_EXPORT_ZONE_ALL) return true;
  const label = customerZoneLabel(customer);
  const normalizedLabel = normalizedSearchText(label);
  if (zoneFilter === CUSTOMER_EXPORT_ZONE_NONE) {
    return !customer.zoneId && !normalizedLabel;
  }
  const selectedOption = zoneOptions.find((option) => option.value === zoneFilter);
  if (selectedOption) {
    if (selectedOption.zoneId && customer.zoneId === selectedOption.zoneId) return true;
    return normalizedLabel === selectedOption.normalizedName;
  }
  if (zoneFilter.startsWith("id:")) {
    return customer.zoneId === zoneFilter.slice(3);
  }
  if (zoneFilter.startsWith("name:")) {
    return normalizedLabel === normalizedSearchText(zoneFilter.slice(5));
  }
  return customer.zoneId === zoneFilter || normalizedLabel === normalizedSearchText(zoneFilter);
}

function toExportRow(customer) {
  const phoneNormalized = normalizeCustomerPhone(customer.phoneNormalized || customer.phone);
  const whatsappPhone = canonicalWhatsAppPhone(phoneNormalized);
  const whatsappUrl = customerWhatsAppUrl(phoneNormalized);
  const communicationAllowed = customerCommunicationAllowed(customer);
  const whatsappReady = Boolean(communicationAllowed && whatsappPhone);
  const addedAt = customerAddedDate(customer);

  return {
    id: customer.id || "",
    phone: whatsappPhone || phoneNormalized || String(customer.phone || "").trim(),
    phoneNormalized,
    phoneDisplay: formatPhoneForDisplay(phoneNormalized || customer.phone) || String(customer.phone || "").trim(),
    whatsappPhone,
    whatsappUrl,
    name: cleanCustomerName(customer.name),
    zone: customerZoneLabel(customer),
    zoneId: customer.zoneId || "",
    createdAt: addedAt ? argentinaDateKey(addedAt) : "",
    createdAtIso: addedAt ? addedAt.toISOString() : "",
    active: customer.active !== false,
    communicationAllowed,
    whatsappReady,
  };
}

export function filterCustomersForExport(
  customers = [],
  filters = {},
  { zones = [], now = new Date() } = {},
) {
  const {
    zone = CUSTOMER_EXPORT_ZONE_ALL,
    datePreset = "all",
    fromDate = "",
    toDate = "",
    onlyWhatsappReady = true,
  } = filters || {};

  const nonDeleted = (customers || []).filter((customer) => customer && customer.deleted !== true);
  const { options: zoneOptions } = collectExportZoneOptions(nonDeleted, zones);
  const dateRange = resolveCustomerExportDateRange({ datePreset, fromDate, toDate }, now);

  let missingDateCount = 0;
  const matched = [];
  const seenKeys = new Set();

  nonDeleted.forEach((customer) => {
    if (!matchesExportZone(customer, zone, zoneOptions)) return;

    if (dateRange) {
      const addedAt = customerAddedDate(customer);
      if (!addedAt) {
        missingDateCount += 1;
        return;
      }
      if (dateRange.start && addedAt < dateRange.start) return;
      if (dateRange.end && addedAt >= dateRange.end) return;
    }

    const row = toExportRow(customer);
    const dedupKey = row.phoneNormalized ? `phone:${row.phoneNormalized}` : `id:${row.id}`;
    if (seenKeys.has(dedupKey)) return;
    seenKeys.add(dedupKey);
    matched.push(row);
  });

  matched.sort(
    (a, b) =>
      String(b.createdAtIso || "").localeCompare(String(a.createdAtIso || ""))
      || a.name.localeCompare(b.name, "es")
      || a.phone.localeCompare(b.phone),
  );

  const whatsappReadyRows = matched.filter((row) => row.whatsappReady);
  const exportedRows = onlyWhatsappReady ? whatsappReadyRows : matched;

  return {
    rows: exportedRows,
    dateRange,
    summary: {
      totalDatabase: nonDeleted.length,
      matchedFilters: matched.length,
      whatsappReady: whatsappReadyRows.length,
      excludedNotReady: onlyWhatsappReady ? matched.length - whatsappReadyRows.length : 0,
      missingDateCount,
      exported: exportedRows.length,
    },
  };
}

function sanitizeSpreadsheetText(value) {
  const text = String(value ?? "");
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
}

function csvCell(value, { sanitizeFormula = false } = {}) {
  const text = sanitizeFormula ? sanitizeSpreadsheetText(value) : String(value ?? "");
  if (/[",\r\n]/.test(text)) {
    return `"${text.replaceAll('"', '""')}"`;
  }
  return text;
}

export function buildCustomersExportCsv(rows = []) {
  const lines = [
    CUSTOMER_EXPORT_HEADERS.map((header) => csvCell(header)).join(","),
    ...(rows || []).map((row) => [
      csvCell(row.phone),
      csvCell(row.phoneDisplay),
      csvCell(row.name, { sanitizeFormula: true }),
      csvCell(row.zone, { sanitizeFormula: true }),
      csvCell(row.whatsappUrl),
      csvCell(row.createdAt),
      csvCell(row.whatsappReady ? "Si" : "No"),
      csvCell(row.id),
    ].join(",")),
  ];
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

export function buildCustomersExportJson(rows = [], meta = {}) {
  return `${JSON.stringify({
    exportedAt: (meta.now instanceof Date ? meta.now : new Date()).toISOString(),
    source: "App-Integral-FM",
    filters: meta.filters || {},
    summary: meta.summary || { exported: (rows || []).length },
    customers: (rows || []).map((row) => ({
      id: row.id,
      phone: row.phone,
      phoneDisplay: row.phoneDisplay,
      whatsappPhone: row.whatsappPhone,
      whatsappUrl: row.whatsappUrl,
      name: row.name,
      zone: row.zone,
      createdAt: row.createdAt,
      whatsappReady: row.whatsappReady,
    })),
  }, null, 2)}\n`;
}

function slugPart(value) {
  return normalizedSearchText(value)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

export function buildCustomerExportFilename({
  format = "csv",
  zone = CUSTOMER_EXPORT_ZONE_ALL,
  zoneLabel = "",
  datePreset = "all",
  fromDate = "",
  toDate = "",
  now = new Date(),
} = {}) {
  const extension = format === "json" ? "json" : "csv";
  const parts = ["clientes-flor-mia"];

  if (zone === CUSTOMER_EXPORT_ZONE_NONE) {
    parts.push("sin-zona");
  } else if (zone && zone !== CUSTOMER_EXPORT_ZONE_ALL) {
    const zoneSlug = slugPart(zoneLabel || zone);
    if (zoneSlug) parts.push(`zona-${zoneSlug}`);
  }

  const presetSlugs = {
    all: "todos",
    this_week: "esta-semana",
    this_month: "este-mes",
    this_year: "este-anio",
    last_7_days: "ultimos-7-dias",
    last_30_days: "ultimos-30-dias",
    custom: `${fromDate || "inicio"}-a-${toDate || "hoy"}`,
  };
  const dateSlug = presetSlugs[datePreset] || "todos";
  if (parts.length === 1 || datePreset !== "all") {
    parts.push(dateSlug);
  }

  parts.push(argentinaDateKey(now));
  return `${parts.join("-")}.${extension}`;
}
