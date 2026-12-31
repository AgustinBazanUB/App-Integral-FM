// Dedicated local Firestore emulator. Both the gateway and fiscal responses are test doubles.
import assert from "node:assert/strict";
import {
  adminCommitDocuments as commit,
  adminGetDocument,
  adminListDocuments,
} from "../netlify/functions/_lib/firestoreAdminRest.mjs";
import { localFirebaseEmulator } from "../netlify/functions/_lib/firebaseEmulator.mjs";
import {
  reserveEcommerceCheckout,
  createEcommerceOrder,
} from "../netlify/functions/_lib/ecommerce/commerceService.mjs";
import { processPaywayPayment } from "../netlify/functions/_lib/ecommerce/paywayService.mjs";
import { requestPaywayInvoice } from "../netlify/functions/_lib/ecommerce/paywayFiscalService.mjs";
import { orderHasDocument } from "../netlify/functions/_lib/ecommerce/invoiceDelivery.mjs";
import { shippingOperation } from "../netlify/functions/_lib/shipping.mjs";
import { buildInvoicePdf } from "../netlify/functions/_lib/arca/invoicePdf.mjs";
import { summarizeSales } from "../src/modules/locations/domain/saleFacts.js";
import { webInventory, argentinaSaleDay } from "../src/shared/webInventory.mjs";
import { webTestSales, applyMetricsSection } from "../src/modules/locations/domain/metricsSections.js";
const id = () => crypto.randomUUID();
const project = "app-integral-fm-pruebas";
const env = {
  CONTEXT: "dev",
  FM_LOCAL_EMULATORS: "true",
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
  FIREBASE_PROJECT_ID: project,
  VITE_PREVIEW_FIREBASE_PROJECT_ID: project,
  VITE_FIREBASE_PROJECT_ID: project,
  FIREBASE_SERVICE_ACCOUNT_JSON: JSON.stringify({
    project_id: project,
    client_email: "mock@" + project + ".iam.gserviceaccount.com",
    private_key: "fake",
  }),
  PAYWAY_ENVIRONMENT: "sandbox",
  PAYWAY_ENABLED: "true",
  PAYWAY_SANDBOX_SITE_ID: "12345678",
  PAYWAY_SANDBOX_PUBLIC_KEY: "synthetic_public_key_000000",
  PAYWAY_SANDBOX_PRIVATE_KEY: "synthetic_private_key_000000",
  ARCA_ENVIRONMENT: "homologation",
  ARCA_ISSUER_VAT_CONDITION: "responsable_inscripto",
  ARCA_POINT_OF_SALE: "3",
  ARCA_ISSUER_CUIT: "20123456786",
  ARCA_ISSUER_LEGAL_NAME: "EMISOR FICTICIO QA",
  ARCA_ISSUER_COMMERCIAL_ADDRESS: "Calle QA 123",
  ARCA_ISSUER_GROSS_INCOME: "QA",
  ARCA_ISSUER_ACTIVITY_START: "2025-01-01",
  ARCA_CONSUMER_FINAL_ID_THRESHOLD: "1000000",
};
const url = localFirebaseEmulator("firestore", env);
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
const orig = globalThis.fetch;
globalThis.fetch = (input, init) => {
  assert.equal(new URL(input).origin, url);
  return orig(input, { ...init, redirect: "error" });
};
const get = async (path) => (await adminGetDocument(path, { env }))?.data;
const list = (path) => adminListDocuments(path, { env });
const create = (path, data) => ({ type: "create", path, data });
const update = (path, data) => commit([{ type: "update", path, data }], { env });
const admin = { id: "qa_admin", name: "QA Admin", role: "admin", active: true };
const session = { uid: admin.id, profile: admin };
const origin = { type: "location", id: "local_circuito" };
const rates = [
  { id: "caba", name: "CABA", province: "CABA", postalCodes: ["1000"], amount: 500, arcaVatRate: 21 },
  {
    id: "pba",
    name: "Provincia",
    province: "Buenos Aires",
    postalCodes: ["1900"],
    amount: 850,
    arcaVatRate: 21,
  },
];
const channel = {
  active: true,
  defaultOrigin: origin,
  authorizedOrigins: [origin],
  authorizedUserIds: [admin.id],
  pickup: { enabled: true, name: "Local QA", locationId: origin.id, address: "Calle QA 100" },
  delivery: { enabled: true, rates },
};
for (const [path, data] of Object.entries({
  "users/qa_admin": admin,
  "locations/local_circuito": { name: "Local QA", type: "store", active: true },
  "channels/ecommerce": channel,
})) {
  const old = await get(path);
  if (old) assert.deepEqual(old, data);
  else await commit([create(path, data)], { env });
}
const productId = "qa_" + id(),
  stock = "locationStock/" + origin.id + "/items/" + productId,
  settings = "ecommerceProductSettings/" + productId;
await commit(
  [
    create("products/" + productId, { name: "Aceite QA", active: true, defaultPrice: 1000, arcaVatRate: 21 }),
    create(stock, { productId, currentStock: 20, price: 1000, active: true }),
    create(settings, { productId, dailyLimit: 6, minimumRemainingStock: 10 }),
  ],
  { env },
);
const balance = async () => webInventory(await get(stock), await get(settings));
const orders = [];
for (const [route, status] of [
  ["pickup", "rejected"],
  ["pickup", "cancelled"],
  ["pickup", "approved"],
  ["caba", "approved"],
  ["pba", "timeout"],
]) {
  const rate = rates.find((r) => r.id === route);
  const body = {
    accessToken: id(),
    requestId: id(),
    items: [{ productId, quantity: 2 }],
    customer: { fullName: "Cliente QA", email: "qa@example.invalid", phone: "1198765432" },
    deliveryMethod: rate ? "delivery" : "pickup",
    shipping: rate
      ? {
          rateId: rate.id,
          address: {
            street: "Calle QA",
            number: "123",
            city: route === "pba" ? "La Plata" : "CABA",
            province: rate.province,
            postalCode: rate.postalCodes[0],
          },
        }
      : {},
  };
  const before = await balance();
  await reserveEcommerceCheckout({ body, env });
  assert.equal((await balance()).available, before.available - 2);
  const { order } = await createEcommerceOrder({ body: { ...body, checkoutReservation: true }, env });
  assert.equal(order.total, 2000 + (rate?.amount || 0));
  let calls = 0,
    receipt;
  const gateway = {
    charge: async (p) => {
      calls++;
      assert.equal(p.amount, order.total * 100);
      assert.equal(p.fraud_detection.retail_transaction_data.ship_to.state, route === "pba" ? "B" : "C");
      receipt = {
        ...p,
        id: 12345 + orders.length,
        site_id: env.PAYWAY_SANDBOX_SITE_ID,
        status: status === "timeout" ? "approved" : status,
      };
      if (status === "timeout") throw Error("mock timeout");
      return receipt;
    },
    find: async () => [receipt],
    info: async () => receipt,
  };
  const payment = {
    mode: "pay",
    orderId: order.id,
    accessToken: body.accessToken,
    token: "synthetic_token_0000000001",
    paymentMethodId: 1,
    bin: "450799",
    fingerprint: "synthetic_device_00000001",
    payerAddress: { street: "QA 123", city: "CABA", provinceCode: "C", postalCode: "1000" },
  };
  const args = { env, gateway, body: payment, clientIp: "192.0.2.1" };
  await assert.rejects(processPaywayPayment(args), { code: "ecommerce-fiscal-unavailable" });
  assert.equal(calls, 0);
  const simulate = (overrides) => processPaywayPayment({ ...args, checkFiscal: () => {}, ...overrides });
  let result = await simulate();
  if (status === "timeout") {
    assert.equal(result.gateway.state, "uncertain");
    result = await simulate({
      now: new Date(Date.now() + 20000),
      body: { mode: "reconcile", orderId: order.id, accessToken: body.accessToken },
    });
  }
  assert.equal(calls, 1);
  const op = "orders/" + order.id;
  if (["rejected", "cancelled"].includes(status)) {
    assert.equal(result.order.paymentStatus, status);
    assert.deepEqual(await balance(), before);
    assert.ok(!(await get(op)).saleId);
    console.log({ route, status, available: (await balance()).available });
    continue;
  }
  assert.equal(result.order.paymentStatus, "approved");
  await simulate();
  assert.equal(calls, 1);
  const paid = await get(op);
  assert.equal(paid.testData, true);
  assert.equal(paid.paymentEnvironment, "sandbox");
  assert.equal((await balance()).physical, before.physical);
  assert.equal((await balance()).sold, before.sold + 2);
  let issues = 0;
  const invoice = async () =>
    requestPaywayInvoice({
      orderId: order.id,
      order: await get(op),
      env,
      checkReadiness: () => {},
      authorize: async ({ invoiceId }) => {
        issues++;
        const path = "invoices/" + invoiceId,
          draft = await get(path);
        assert.equal(draft.fiscalEnvironment, "homologation");
        assert.equal(draft.saleSnapshot.total, order.total);
        const authorization = {
          cae: "12345678901234",
          voucherClass: "B",
          voucherType: 6,
          pointOfSale: 3,
          voucherNumber: orders.length + 1,
          fiscal: { total: order.total },
          authorizedAt: new Date(),
          receiverDocument: draft.receiverSnapshot,
        };
        await update(path, { status: "authorized", authorization });
        return { status: "authorized" };
      },
      verify: async ({ invoiceId }) => {
        await update("invoices/" + invoiceId, { verification: { matched: true } });
        return { matched: true };
      },
    });
  for (let i = 0; i < 2; i++) assert.equal((await invoice()).documentAvailable, true);
  assert.equal(issues, 1);
  const billed = await get(op),
    doc = await get("invoices/" + billed.invoiceId);
  assert.equal(orderHasDocument(billed, doc), true);
  assert.equal(orderHasDocument(billed, { ...doc, sourceId: "otro" }), false);
  const { pdf } = buildInvoicePdf({ invoice: doc, env });
  assert.equal(Buffer.from(pdf).subarray(0, 4).toString(), "%PDF");
  const ship = (mode, extra = {}) =>
    shippingOperation({
      session,
      env,
      body: { mode, shipmentId: billed.shipmentId, requestId: id(), ...extra },
    });
  const approval = { originType: "location", originId: origin.id, requestId: id() };
  for (const mode of ["cancel", "return", "undelivered"]) {
    await assert.rejects(ship(mode, { reason: "Prueba del bloqueo" }), /reserva pagada/);
  }
  await ship("incident", { reason: "Otro", note: "Prueba de pausa QA" });
  await assert.rejects(ship("approve", approval), /incidencia/);
  const paused = await balance();
  assert.equal(paused.reserved, 2);
  assert.equal(paused.physical, before.physical);
  await ship("resolve", { reason: "Entrega confirmada QA" });
  await ship("approve", approval);
  await ship("approve", approval);
  await ship("assign", { assignedPreparerIds: [admin.id], reason: "Preparación QA" });
  if (rate) {
    await ship("transport", { deliveryType: "manual", reason: "QA sin transporte externo" });
    await ship("start_preparing");
  }
  await ship("ready");
  if (rate) {
    const token = (id() + id()).replaceAll("-", "");
    await ship("issue_access", { kind: "courier", leg: "direct", newToken: token });
    for (const action of ["pickup", "deliver"])
      await shippingOperation({ env, body: { token, mode: "courier_action", action, requestId: id() } });
  } else {
    await assert.rejects(ship("pickup_complete", { pickupCode: "INCORRECTO" }));
    await ship("pickup_complete", { pickupCode: billed.pickupCode });
  }
  const done = await get(op);
  const shipment = await get("shipments/" + billed.shipmentId);
  const sale = await get("sales/" + billed.saleId);
  assert.equal(shipment.saleId, billed.saleId);
  assert.equal(shipment.status, "entregado");
  assert.equal(shipment.paymentStatus, "approved");
  assert.equal(shipment.stockOriginId, origin.id);
  assert.equal(shipment.stockOriginType, "location");
  assert.equal(shipment.orderId, order.id);
  assert.equal(shipment.total, done.total);
  assert.equal(shipment.stockCommitState, "committed");
  assert.equal(shipment.stockMovementIds.length, 1);
  const qty = done.items.reduce((sum, item) => sum + item.quantity, 0);
  assert.equal(qty, 2);
  assert.equal(
    shipment.itemsSnapshot.reduce((sum, item) => sum + item.qty, 0),
    qty,
  );
  const [row] = webTestSales([{ ...sale, id: billed.saleId }]);
  assert.equal(row.orderId, order.id);
  assert.equal(row.date, argentinaSaleDay(new Date(sale.createdAt)));
  assert.equal(row.total, done.total);
  assert.equal(row.units, qty);
  assert.equal(row.payment, "Sandbox aprobado");
  assert.equal(row.stock, "Salida confirmada");
  console.log({ route, qty, total: row.total, date: row.date, shipment: shipment.status });
  assert.equal(done.status, "completed");
  assert.equal(done.invoiceStatus, "authorized");
  const after = await balance();
  assert.equal(after.reserved, 0);
  assert.equal(after.physical, before.physical - 2);
  orders.push(order.id);
  console.log({
    route,
    total: order.total,
    status,
    final: done.status,
    issues,
    calls,
    blockedClosures: 3,
    incidentResolved: true,
    pdfGenerated: true,
    after,
  });
}
const sales = (await list("sales")).filter((s) => orders.includes(s.orderId));
assert.equal(sales.length, 3);
assert.equal(new Set(sales.map((sale) => sale.orderId)).size, 3);
const report = webTestSales([...sales, ...sales]);
assert.equal(report.length, 3);
assert.equal(
  report.reduce((sum, row) => sum + row.total, 0),
  7350,
);
assert.equal(
  report.reduce((sum, row) => sum + row.units, 0),
  6,
);
assert.equal(
  applyMetricsSection(sales, { section: "locations", locationType: "all", locationIds: [] }, []).length,
  0,
);
assert.equal(summarizeSales(sales).total, 0);
assert.equal((await list("stockMovements")).filter((r) => r.productId === productId).length, 3);
assert.equal((await list("shipments")).filter((r) => orders.includes(r.orderId)).length, 3);
assert.equal((await list("invoices")).filter((r) => sales.some((s) => s.id === r.sourceId)).length, 3);
assert.equal((await balance()).available, 0);
assert.equal((await balance()).physical, 14);
console.log("OK · 3 ventas, 3 movimientos, 3 envíos, 3 facturas simuladas, 0 ingresos reales.");
