import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { memoryServices } from "./helpers/memoryFirestore.mjs";
import {
  CUSTOMER_EXPORT_HEADERS,
  CUSTOMER_EXPORT_ZONE_ALL,
  CUSTOMER_EXPORT_ZONE_NONE,
  buildCustomerExportFilename,
  buildCustomersExportCsv,
  buildCustomersExportJson,
  collectExportZoneOptions,
  filterCustomersForExport,
} from "../src/gestion/customers/customerExport.js";

const now = new Date("2026-12-31T18:30:00Z"); // 2026-12-31 15:30 Argentina (jueves)

const zones = [
  { id: "z-trib", name: "Tribunales", order: 1, active: true },
  { id: "z-pal", name: "Palermo", order: 2, active: true },
  { id: "z-old", name: "Microcentro", order: 3, active: false },
];

const sampleCustomers = [
  {
    id: "c1",
    name: "Ana Pérez",
    phone: "11 5555-0001",
    phoneNormalized: "1155550001",
    zoneId: "z-trib",
    zoneName: "Tribunales",
    active: true,
    deleted: false,
    createdAt: { toDate: () => new Date("2026-12-29T15:00:00Z") }, // martes de esta semana
  },
  {
    id: "c2",
    name: "Bruno Gómez",
    phone: "+54 9 11 5555-0002",
    phoneNormalized: "1155550002",
    zoneId: "z-pal",
    zoneName: "Palermo",
    active: true,
    deleted: false,
    createdAt: "2026-12-05T04:00:00Z", // este mes, fuera de esta semana
  },
  {
    id: "c3",
    name: "Carla Ruiz",
    phone: "11 5555-0003",
    phoneNormalized: "1155550003",
    zoneId: "",
    zoneName: "",
    active: true,
    deleted: false,
    originalCreatedAt: { seconds: Math.floor(new Date("2026-04-10T14:00:00Z").getTime() / 1000) },
    createdAt: "2026-12-30T14:00:00Z", // migrada: originalCreatedAt define el alta real (abril 2026)
  },
  {
    id: "c4",
    name: "Diego Histórico",
    phone: "11 5555-0004",
    phoneNormalized: "1155550004",
    zoneId: "",
    zoneName: "Belgrano",
    customZone: "Belgrano",
    active: true,
    deleted: false,
    createdAt: "2025-11-15T12:00:00Z", // año anterior
  },
  {
    id: "c5",
    name: "Eva Bloqueada",
    phone: "11 5555-0005",
    phoneNormalized: "1155550005",
    zoneId: "z-trib",
    zoneName: "Tribunales",
    active: true,
    deleted: false,
    doNotContact: true,
    createdAt: "2026-12-30T12:00:00Z",
  },
  {
    id: "c6",
    name: "Sin Teléfono Válido",
    phone: "1234",
    phoneNormalized: "1234",
    zoneId: "z-trib",
    zoneName: "Tribunales",
    active: true,
    deleted: false,
    createdAt: "2026-12-30T12:00:00Z",
  },
  {
    id: "c7",
    name: "Sin Fecha",
    phone: "11 5555-0007",
    phoneNormalized: "1155550007",
    zoneId: "z-pal",
    zoneName: "Palermo",
    active: true,
    deleted: false,
  },
  {
    id: "c8-deleted",
    name: "Eliminado",
    phone: "11 5555-0008",
    phoneNormalized: "1155550008",
    zoneId: "z-trib",
    zoneName: "Tribunales",
    active: false,
    deleted: true,
    createdAt: "2026-12-30T12:00:00Z",
  },
  {
    id: "c1-dup",
    name: "Duplicado Ana",
    phone: "+54 9 11 5555-0001",
    phoneNormalized: "1155550001",
    zoneId: "z-trib",
    zoneName: "Tribunales",
    active: true,
    deleted: false,
    createdAt: "2026-12-28T12:00:00Z",
  },
];

test("exportación por defecto incluye todos los clientes aptos para WhatsApp y deduplica teléfonos", () => {
  const { rows, summary } = filterCustomersForExport(sampleCustomers, {}, { zones, now });

  assert.equal(summary.totalDatabase, 8);
  assert.equal(summary.matchedFilters, 7); // c1-dup deduplicado, c8-deleted omitido
  assert.equal(summary.whatsappReady, 5);
  assert.equal(summary.excludedNotReady, 2);
  assert.equal(summary.exported, 5);
  assert.deepEqual(
    rows.map((row) => row.id).sort(),
    ["c1", "c2", "c3", "c4", "c7"],
  );
  const ana = rows.find((row) => row.id === "c1");
  assert.equal(ana.phone, "5491155550001");
  assert.equal(ana.whatsappUrl, "https://wa.me/5491155550001");
  assert.equal(ana.createdAt, "2026-12-29");
});

test("desactivar filtro de aptos para WhatsApp exporta también bloqueados o con teléfono incompleto", () => {
  const { rows, summary } = filterCustomersForExport(
    sampleCustomers,
    { onlyWhatsappReady: false },
    { zones, now },
  );
  assert.equal(summary.exported, 7);
  assert.equal(summary.excludedNotReady, 0);
  assert.equal(rows.find((row) => row.id === "c5")?.whatsappReady, false);
  assert.equal(rows.find((row) => row.id === "c6")?.whatsappReady, false);
});

test("filtros por zona contemplan zonas configuradas, personalizadas y sin zona", () => {
  const directory = collectExportZoneOptions(sampleCustomers, zones);
  assert.equal(directory.withoutZoneCount, 1);
  assert.ok(directory.options.some((option) => option.label === "Belgrano" && option.custom === true));

  const tribunales = filterCustomersForExport(sampleCustomers, { zone: "id:z-trib" }, { zones, now });
  assert.deepEqual(tribunales.rows.map((row) => row.id), ["c1"]);

  const belgrano = filterCustomersForExport(sampleCustomers, { zone: "name:belgrano" }, { zones, now });
  assert.deepEqual(belgrano.rows.map((row) => row.id), ["c4"]);

  const sinZona = filterCustomersForExport(
    sampleCustomers,
    { zone: CUSTOMER_EXPORT_ZONE_NONE },
    { zones, now },
  );
  assert.deepEqual(sinZona.rows.map((row) => row.id), ["c3"]);
});

test("filtros por fecha agregada respetan semana, mes, año y rango personalizado en hora Argentina", () => {
  const thisWeek = filterCustomersForExport(sampleCustomers, { datePreset: "this_week" }, { zones, now });
  assert.deepEqual(thisWeek.rows.map((row) => row.id), ["c1"]);
  assert.equal(thisWeek.summary.missingDateCount, 1); // c7 sin fecha

  const thisMonth = filterCustomersForExport(sampleCustomers, { datePreset: "this_month" }, { zones, now });
  assert.deepEqual(thisMonth.rows.map((row) => row.id), ["c1", "c2"]);

  const thisYear = filterCustomersForExport(sampleCustomers, { datePreset: "this_year" }, { zones, now });
  // c3 usa originalCreatedAt (abril 2026), c4 es 2025
  assert.deepEqual(thisYear.rows.map((row) => row.id), ["c1", "c2", "c3"]);

  const custom = filterCustomersForExport(
    sampleCustomers,
    { datePreset: "custom", fromDate: "2026-04-01", toDate: "2026-12-10" },
    { zones, now },
  );
  assert.deepEqual(custom.rows.map((row) => row.id), ["c2", "c3"]);

  assert.throws(
    () => filterCustomersForExport(
      sampleCustomers,
      { datePreset: "custom", fromDate: "2026-12-31", toDate: "2026-12-01" },
      { zones, now },
    ),
    /posterior/i,
  );
});

test("combina filtro de zona y fecha agregada simultáneamente", () => {
  const result = filterCustomersForExport(
    sampleCustomers,
    { zone: "id:z-pal", datePreset: "this_month" },
    { zones, now },
  );
  assert.deepEqual(result.rows.map((row) => row.id), ["c2"]);
});

test("CSV genera BOM UTF-8, escapa comas/comillas y protege fórmulas en campos de texto", () => {
  const csv = buildCustomersExportCsv([
    {
      id: "c-csv",
      phone: "5491155550099",
      phoneDisplay: "11-5555-0099",
      name: '=HYPERLINK("x"), "Ana"',
      zone: "Zona Norte, CABA",
      whatsappUrl: "https://wa.me/5491155550099",
      createdAt: "2026-12-31",
      whatsappReady: true,
    },
  ]);

  assert.ok(csv.startsWith("\uFEFF"));
  const lines = csv.slice(1).trim().split("\r\n");
  assert.equal(lines[0], CUSTOMER_EXPORT_HEADERS.join(","));
  assert.match(lines[1], /^5491155550099,11-5555-0099,"'=HYPERLINK\(""x""\), ""Ana""","Zona Norte, CABA",https:\/\/wa\.me\/5491155550099,2026-12-31,Si,c-csv$/);
});

test("JSON y nombre de archivo reflejan filtros aplicados", () => {
  const { rows, summary } = filterCustomersForExport(sampleCustomers, { datePreset: "this_week" }, { zones, now });
  const parsed = JSON.parse(buildCustomersExportJson(rows, { now, filters: { datePreset: "this_week" }, summary }));
  assert.equal(parsed.source, "App-Integral-FM");
  assert.equal(parsed.customers.length, 1);
  assert.equal(parsed.customers[0].whatsappPhone, "5491155550001");

  assert.equal(
    buildCustomerExportFilename({ format: "csv", zone: CUSTOMER_EXPORT_ZONE_ALL, datePreset: "all", now }),
    "clientes-flor-mia-todos-2026-12-31.csv",
  );
  assert.equal(
    buildCustomerExportFilename({ format: "json", zone: "id:z-trib", zoneLabel: "Tribunales", datePreset: "this_month", now }),
    "clientes-flor-mia-zona-tribunales-este-mes-2026-12-31.json",
  );
});

test("LoyalCustomersPage expone el botón Exportar clientes y el servicio pagina toda la base con documentId", async () => {
  const page = await readFile(new URL("../src/gestion/pages/LoyalCustomersPage.jsx", import.meta.url), "utf8");
  const modal = await readFile(new URL("../src/gestion/customers/CustomerExportModal.jsx", import.meta.url), "utf8");
  const service = await readFile(new URL("../src/gestion/customers/crmService.js", import.meta.url), "utf8");

  assert.match(page, /Exportar clientes/);
  assert.match(page, /CustomerExportModal/);
  assert.match(modal, /listAllCustomersForExport/);
  assert.match(modal, /Todas las zonas/);
  assert.match(service, /export async function listAllCustomersForExport/);
  assert.match(service, /orderBy\(documentId\(\)\)/);
});

test("listAllCustomersForExport pagina más de 500 clientes e incluye registros sin updatedAt/createdAt", async () => {
  const { state, service } = await memoryServices('export * from "./src/gestion/customers/crmService.js";');
  const admin = { id: "admin", role: "admin", active: true, name: "Admin QA" };
  for (let index = 0; index < 520; index += 1) {
    const id = `c_${String(index).padStart(4, "0")}`;
    state.data.set(`customers/${id}`, {
      phone: `115555${String(index).padStart(4, "0")}`,
      phoneNormalized: `115555${String(index).padStart(4, "0")}`,
      active: true,
      deleted: index === 10,
      ...(index % 2 === 0 ? { createdAt: new Date(Date.UTC(2026, 11, 1, 12, index % 60)) } : {}),
    });
  }

  const all = await service.listAllCustomersForExport(admin);
  assert.equal(all.length, 519);
  assert.equal(state.queries.length, 2);
  assert.equal(all.some((item) => item.id === "c_0010"), false);
  assert.equal(all.some((item) => item.id === "c_0001"), true);

  await assert.rejects(
    service.listAllCustomersForExport({ id: "seller", role: "seller", active: true }),
    /permiso/i,
  );
});
