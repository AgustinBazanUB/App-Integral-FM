import assert from "node:assert/strict";
import test from "node:test";
import { checkRegistryIssuer, serverStatus } from "../netlify/functions/arca-taxpayer.mjs";
import { cuitCheckDigit } from "../netlify/functions/_lib/arca/cuit.mjs";

const base = "30" + "0".repeat(8);
const env = { ARCA_ENVIRONMENT: "homologation", ARCA_ISSUER_CUIT: base + cuitCheckDigit(base) };

test("un dummy sano no acredita representación en el padrón", async () => {
  const healthy = { appServer: "OK", authServer: "OK", dbServer: "OK" };
  assert.equal(serverStatus(healthy), "ok");
  assert.equal(serverStatus({ ...healthy, dbServer: "ERROR" }), "error");
  assert.equal(serverStatus({ ...healthy, authServer: null }), "error");
  const result = await checkRegistryIssuer(env, async () => {
    throw Object.assign(new Error("detalle privado"), { code: "soap:Server" });
  });
  assert.equal(result.status, "error");
  assert.equal(result.error.code, "soap:Server");
  assert.doesNotMatch(JSON.stringify(result), /privado/);
});

test("consulta al emisor de homologación sin exigir PV ni devolver datos fiscales", async () => {
  const result = await checkRegistryIssuer(env, async (id, options) => {
    assert.equal(id, env.ARCA_ISSUER_CUIT);
    assert.equal(options.env, env);
    return { found: true, keyStatus: "ACTIVO", cuit: id, businessName: "Reservado" };
  });
  assert.deepEqual(result, { status: "ok", data: { found: true, active: true }, error: null });
  const missing = await checkRegistryIssuer(env, async () => ({ found: false }));
  assert.equal(missing.status, "error");
  await assert.rejects(checkRegistryIssuer({ ...env, ARCA_ENVIRONMENT: "production" },
    () => assert.fail("No contactar producción")), { code: "homologation-only" });
});
