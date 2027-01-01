import assert from "node:assert/strict";
import { localFirebaseEmulator } from "../netlify/functions/_lib/firebaseEmulator.mjs";
import { adminCommitDocuments, adminGetDocument, adminListDocuments } from "../netlify/functions/_lib/firestoreAdminRest.mjs";
import { loadEcommerceCatalog, releaseEcommerceCheckout, reserveEcommerceCheckout, createEcommerceOrder } from "../netlify/functions/_lib/ecommerce/commerceService.mjs";
import { confirmEcommercePayment } from "../netlify/functions/_lib/ecommerce/paymentService.mjs";
import { shippingOperation } from "../netlify/functions/_lib/shipping.mjs";
import { webInventory } from "../src/shared/webInventory.mjs";

// Use a fresh local Firestore emulator. No inherited credentials, no remote fetch.
const project = "app-integral-fm-pruebas";
const env = {
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST,
  FM_LOCAL_EMULATORS: "true", CONTEXT: "dev", FIREBASE_PROJECT_ID: project,
  VITE_PREVIEW_FIREBASE_PROJECT_ID: project, ARCA_ENVIRONMENT: "homologation",
  ECOMMERCE_SIMULATED_PAYMENT_ENABLED: "true",
};
const url = localFirebaseEmulator("firestore", env);
assert.match(url, /^http:\/\/127\.0\.0\.1:\d+$/);
const localFetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  assert.equal(new URL(input).origin, url);
  return localFetch(input, { ...init, redirect: "error" });
};
const get = async path => (await adminGetDocument(path, { env }))?.data;
const location = { id: "localQA", type: "location" };
const actor = { id: "qaAdmin", role: "admin", active: true, name: "QA" };
const pickup = { locationId: location.id, enabled: true, name: "QA", address: "Calle ficticia 123" };
const channel = { active: true, defaultOrigin: location, authorizedOrigins: [location], pickup };
const seed = Object.entries({
  "locations/otroQA": { name: "Otro", type: "store", active: true },
  "warehouses/depositoQA": { name: "Depósito", active: true },
  "channels/ecommerce": channel, "users/qaAdmin": actor,
  "locations/localQA": { active: true, name: "Local QA", type: "store" },
});
for (const [path, data] of seed) {
  const existing = await get(path);
  if (existing) assert.deepEqual(existing, data);
  else await adminCommitDocuments([{ type: "create", path, data }], { env });
}
const productId = "qa_" + crypto.randomUUID();
const stock = "locationStock/localQA/items/" + productId;
const settings = "ecommerceProductSettings/" + productId;
const other = "locationStock/otroQA/items/" + productId;
const warehouse = "warehouseStock/depositoQA/items/" + productId;
await adminCommitDocuments([
  { type: "create", path: other, data: { productId, active: true, currentStock: 100 } },
  { type: "create", path: warehouse, data: { productId, active: true, currentStock: 50 } },
  { type: "create", path: "products/" + productId, data: { name: "Aceite QA", active: true, defaultPrice: 1000, arcaVatRate: 21 } },
  { type: "create", path: stock, data: { productId, active: true, currentStock: 20, price: 1000 } },
  { type: "create", path: settings, data: { productId, minimumRemainingStock: 0, dailyLimit: null } },
], { env });
const update = (path, data) => adminCommitDocuments([{ type: "update", path, data }], { env });
const available = async (expected, now = new Date()) => {
  const state = webInventory(await get(stock), await get(settings), now);
  assert.equal(state.available, expected);
  const catalog = await loadEcommerceCatalog({ env, now });
  assert.equal(catalog.location.id, location.id);
  const sku = catalog.products.find(p => p.id === productId);
  assert.equal(sku.stock, null); // The public response intentionally hides exact quantities.
  assert.equal(sku.commercialReady, expected > 0);
  assert.equal(sku.stockState, expected ? "available" : "out");
  return state;
};
const buyer = quantity => ({
  requestId: crypto.randomUUID(), accessToken: crypto.randomUUID(), items: [{ productId, quantity }],
  customer: { fullName: "Cliente QA", email: "qa@example.invalid", phone: "+54 9 11 2345-6789" },
  deliveryMethod: "pickup",
});
const insufficient = { code: "ecommerce-stock-insufficient" };
const reserve = body => reserveEcommerceCheckout({ body, env });
const cancel = body => releaseEcommerceCheckout({ body, env });
await available(20);
await assert.rejects(reserve(buyer(21)), insufficient);
const full = buyer(20);
await reserve(full);
await available(0);
await cancel(full);
const five = buyer(5);
const hold = await reserve(five);
assert.deepEqual(await reserve(five), hold);
assert.equal((await available(15)).pending, 5);
await assert.rejects(reserve(buyer(16)), insufficient);
await update(settings, { dailyLimit: 10 });
assert.equal((await available(5)).remaining, 5);
await assert.rejects(reserve(buyer(6)), insufficient);
await cancel(five);
await available(10);
await update(settings, { dailyLimit: 0 });
await available(0);
await assert.rejects(reserve(buyer(1)), insufficient);
await update(settings, { dailyLimit: null, minimumRemainingStock: 19 });
await available(1);
const last = [buyer(1), buyer(1)];
const race = await Promise.allSettled(last.map(reserve));
assert.equal(race.filter(r => r.status === "fulfilled").length, 1);
assert.equal(race.find(r => r.reason)?.reason.code, insufficient.code);
await available(0);
const expires = race.find(r => r.status === "fulfilled").value.expiresAt;
const later = new Date(expires + 1);
await available(1, later);
const replacement = buyer(1);
await reserveEcommerceCheckout({ body: replacement, env, now: later });
await releaseEcommerceCheckout({ body: replacement, env, now: later });
await available(1, later);
console.log("OK · local 20, reserva 5, cupos, última unidad, vencimiento y cancelación");
await update(stock, { currentStock: 50 });
await update(settings, { minimumRemainingStock: 15, dailyLimit: 10 });
await available(10);
const buyers = [buyer(10), buyer(10)];
const results = await Promise.allSettled(buyers.map(body => reserveEcommerceCheckout({ body, env })));
console.log("Reservas", results.map(r => r.reason?.code || r.status));
assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
assert.equal(results.find(r => r.reason)?.reason.code, "ecommerce-stock-insufficient");
const body = buyers[results.findIndex(r => r.status === "fulfilled")];
assert.equal((await available(0)).pending, 10);
const { order } = await createEcommerceOrder({ body: { ...body, checkoutReservation: true }, env });
const pay = () => confirmEcommercePayment({ orderId: order.id, idempotencyKey: body.requestId, actor: { uid: actor.id, role: "admin" },
  provider: "simulation", status: "approved", reference: "simulation:" + order.id, env });
const first = await pay();
await pay();
assert.equal((await get(settings)).soldToday, 10);
assert.equal((await get(stock)).currentStock, 50);
const dispatch = { shipmentId: first.order.shipmentId, mode: "approve", originType: "location", originId: location.id, requestId: crypto.randomUUID() };
const paid = await available(0);
const paidStock = await get(stock);
assert.equal(paidStock.ecommerceReservations[order.id].paid, true);
assert.equal(webInventory(paidStock, await get(settings), new Date(Date.now() + 86400000)).reserved, 10);
assert.equal(paid.reserved, 10);
assert.equal(paid.pending, 0);
await assert.rejects(cancel(body), { code: "ecommerce-order-conflict" });
const ship = (mode, extra = {}) => shippingOperation({
  body: { ...dispatch, requestId: crypto.randomUUID(), mode, ...extra },
  session: { uid: actor.id, profile: actor }, env,
});
for (const mode of ["cancel", "return", "undelivered"]) {
  await assert.rejects(ship(mode, { reason: "Bloqueo QA" }), /reserva pagada/);
  assert.deepEqual(await available(0), paid);
}
await assert.rejects(ship("approve", { originId: "otroQA" }), /no está habilitado para el canal web/);
await assert.rejects(ship("approve", { originType: "warehouse", originId: "depositoQA" }), /no está habilitado para el canal web/);
await ship("incident", { reason: "Otro", note: "Pausa de prueba" });
await assert.rejects(ship("approve"), /incidencia/);
assert.deepEqual(await available(0), paid);
await ship("resolve", { reason: "Prueba resuelta" });
for (let i = 0; i < 2; i++) await shippingOperation({ body: dispatch, session: { uid: actor.id, profile: actor }, env });
const balance = webInventory(await get(stock), await get(settings));
assert.equal(balance.physical, 40);
assert.equal((await get("orders/" + order.id)).reservationStatus, "consumed");
const shipment = await get("shipments/" + dispatch.shipmentId);
assert.equal(shipment.stockOriginId, location.id);
assert.equal(shipment.stockMovementIds.length, 1);
assert.equal(balance.reserved, 0);
assert.equal(balance.sold, 10);
assert.equal(balance.available, 0);
const midnight = new Date(paid.day + "T03:00:00Z").valueOf() + 86400000;
await available(0, new Date(midnight - 1));
const nextDay = await available(10, new Date(midnight));
assert.equal(nextDay.sold, 0);
assert.equal((await get(warehouse)).currentStock, 50);
assert.equal((await get(other)).currentStock, 100);
for (const name of ["sales", "shipments", "stockMovements"]) {
  const rows = await adminListDocuments(name, { env });
  const matches = rows.filter(row => name === "stockMovements" ? row.productId === productId : row.orderId === order.id);
  assert.equal(matches.length, 1, name);
  if (name === "stockMovements") assert.equal(matches[0].qty, -10);
}
console.log("OK", { paid, balance, nextDay });
