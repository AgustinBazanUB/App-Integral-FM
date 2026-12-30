import assert from "node:assert/strict";
import { localFirebaseEmulator } from "../netlify/functions/_lib/firebaseEmulator.mjs";
import { adminCommitDocuments, adminGetDocument } from "../netlify/functions/_lib/firestoreAdminRest.mjs";
import { reserveEcommerceCheckout, createEcommerceOrder } from "../netlify/functions/_lib/ecommerce/commerceService.mjs";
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
await adminCommitDocuments([
  { type: "create", path: "products/" + productId, data: { name: "Aceite QA", active: true, defaultPrice: 1000, arcaVatRate: 21 } },
  { type: "create", path: stock, data: { productId, active: true, currentStock: 50, price: 1000 } },
  { type: "create", path: settings, data: { productId, minimumRemainingStock: 15, dailyLimit: 10 } },
], { env });
const buyers = [1, 2].map(() => ({
  requestId: crypto.randomUUID(), accessToken: crypto.randomUUID(), items: [{ productId, quantity: 10 }],
  customer: { fullName: "Cliente QA", email: "qa@example.invalid", phone: "+54 9 11 2345-6789" },
  deliveryMethod: "pickup",
}));
const results = await Promise.allSettled(buyers.map(body => reserveEcommerceCheckout({ body, env })));
console.log("Reservas", results.map(r => r.reason?.code || r.status));
assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
assert.equal(results.find(r => r.reason)?.reason.code, "ecommerce-stock-insufficient");
const body = buyers[results.findIndex(r => r.status === "fulfilled")];
const { order } = await createEcommerceOrder({ body: { ...body, checkoutReservation: true }, env });
const pay = () => confirmEcommercePayment({ orderId: order.id, idempotencyKey: body.requestId, actor: { uid: actor.id, role: "admin" },
  provider: "simulation", status: "approved", reference: "simulation:" + order.id, env });
const first = await pay();
await pay();
assert.equal((await get(settings)).soldToday, 10);
assert.equal((await get(stock)).currentStock, 50);
const dispatch = { shipmentId: first.order.shipmentId, mode: "approve", originType: "location", originId: location.id, requestId: crypto.randomUUID() };
for (let i = 0; i < 2; i++) await shippingOperation({ body: dispatch, session: { uid: actor.id, profile: actor }, env });
const balance = webInventory(await get(stock), await get(settings));
assert.equal(balance.physical, 40);
assert.equal(balance.reserved, 0);
assert.equal(balance.sold, 10);
assert.equal(balance.available, 0);
console.log("OK", balance);
