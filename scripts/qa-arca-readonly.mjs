// Run in a fresh process. No shared ticket cache, Firebase or invoice operations.
import { readFileSync } from "node:fs";
import { X509Certificate } from "node:crypto";
import { assertFlorMiaIssuer, inspectArcaCredentialPair, ARCA_ENVIRONMENTS } from "../netlify/functions/_lib/arca/config.mjs";
import { requestAccessTicket } from "../netlify/functions/_lib/arca/wsaa.mjs";
import { getPointsOfSale } from "../netlify/functions/_lib/arca/wsfe.mjs";
import { getTaxpayer } from "../netlify/functions/_lib/arca/registry.mjs";
import { xmlTag } from "../netlify/functions/_lib/arca/xml.mjs";

const target = ARCA_ENVIRONMENTS.homologation;
const safeCode = code => /^(?:arca-[a-z-]+|soap:(?:Client|Server)|[A-Z_]+|(?:ns1:)?coe\.alreadyAuthenticated)$/.test(code || "") ? code : "unknown";
async function probe(env, service) {
  const billing = service === "wsfe";
  const result = { service, checkedAt: new Date().toISOString(), authenticated: false, requestChecked: false };
  try {
    const ticket = await requestAccessTicket(service, { env, fetchImpl: (url, options) => {
      if (url !== target.wsaaUrl) throw new Error();
      return fetch(url, { ...options, redirect: "error" });
    } });
    if (!ticket.token || !ticket.sign || !(ticket.expiresAt.getTime() > Date.now())) throw new Error();
    result.authenticated = true;
    // Record only the expiration, never the token/signature, so the next probe can wait.
    result.ticketExpiresAt = ticket.expiresAt.toISOString();
    const fetchImpl = async (url, options) => {
      const body = options.body;
      const allowed = billing
        ? url === target.wsfeUrl && body.includes("<ar:FEParamGetPtosVenta>")
        : [target.registryUrl, ...target.registryFallbackUrls].includes(url)
          && body.includes("<a5:getPersona_v2>") && xmlTag(body, "idPersona") === env.ARCA_ISSUER_CUIT;
      if (!allowed || xmlTag(body, billing ? "Cuit" : "cuitRepresentada") !== env.ARCA_ISSUER_CUIT ||
          xmlTag(body, "token") !== ticket.token || xmlTag(body, "sign") !== ticket.sign) throw new Error();
      result.requestChecked = true;
      const response = await fetch(url, { ...options, redirect: "error" });
      result.http = response.status;
      const xml = await response.clone().text();
      const errorCode = xmlTag(xmlTag(xml, "Err"), "Code");
      if (/^\d{1,6}$/.test(errorCode)) result.serviceCode = Number(errorCode);
      const message = xmlTag(xml, billing ? "Msg" : "faultstring") || "";
      result.mentionsRepresentation = /representa|relaci[oó]n|autorizad[oa] a (?:actuar|operar)/i.test(message);
      return response;
    };
    if (billing) {
      const { points, errors } = await getPointsOfSale({ env, fetchImpl });
      result.errors = errors.map(error => error.code);
      result.points = errors.length ? [] : points.map(p => ({
        number: p.number, blocked: p.blocked, dropped: Boolean(p.dropDate && p.dropDate !== "NULL"),
      }));
    } else {
      const issuer = await getTaxpayer(env.ARCA_ISSUER_CUIT, { env, fetchImpl });
      result.found = issuer.found;
      result.active = issuer.keyStatus === "ACTIVO";
    }
  } catch (error) {
    result.code = safeCode(error.code);
    if (error.causeCode) result.cause = safeCode(error.causeCode);
  }
  console.log(JSON.stringify(result));
  if (result.code || (billing ? !result.points.some(p => p.blocked === "N" && !p.dropped) : !result.found || !result.active)) process.exitCode = 1;
}

try {
  const env = {
    ARCA_ENVIRONMENT: "homologation",
    ARCA_ISSUER_CUIT: assertFlorMiaIssuer(process.env.ARCA_ISSUER_CUIT),
    ARCA_CERTIFICATE_PEM: readFileSync(process.env.QA_CERT_FILE, "utf8"),
    ARCA_PRIVATE_KEY_PEM: readFileSync(process.env.QA_KEY_FILE, "utf8"),
  };
  const pair = inspectArcaCredentialPair(env);
  if (!pair.ready) throw Object.assign(new Error(), { code: pair.errorCode });
  if (!/^(?:CN=Computadores Test)$/mi.test(new X509Certificate(env.ARCA_CERTIFICATE_PEM).issuer)) {
    throw Object.assign(new Error(), { code: "unexpected-test-issuer" });
  }
  console.log({ homologation: true, issuerMatches: true, pairReady: true, validTo: pair.validTo });
  for (const service of ["wsfe", "ws_sr_constancia_inscripcion"]) await probe(env, service);
} catch (error) {
  console.error({ code: safeCode(error.code) });
  process.exitCode = 1;
}
