// Optional acceptance run for Slice 1 (AI Ecosystem). NOT part of `pnpm test`.
//
//   ACCEPTANCE_DATABASE_URL=postgresql://user:pw@127.0.0.1:5432/free_ai_acceptance \
//     pnpm acceptance:ecosystem
//
// Safety rules enforced below, before anything is written:
//  - the URL must point at loopback and the database name must end in "_acceptance";
//  - the database must contain no tenants (a fresh, dedicated database);
//  - everything the run creates is deleted afterwards, on success and on failure.
// It starts the compiled API and a loopback mock OpenAI-compatible server in
// this process tree only. No external network, no model weights, no real keys.
import http from "node:http";
import net from "node:net";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";

const apiRoot = fileURLToPath(new URL("..", import.meta.url));
const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const adminUrl = process.env.ACCEPTANCE_DATABASE_URL ?? "";
const appUrl = process.env.ACCEPTANCE_API_DATABASE_URL || adminUrl;

function refuse(message) { console.error(`REFUSED: ${message}`); process.exit(2); }
if (!adminUrl) { console.log("SKIPPED: set ACCEPTANCE_DATABASE_URL to a dedicated loopback database whose name ends in _acceptance."); process.exit(0); }
for (const url of new Set([adminUrl, appUrl])) {
  let parsed; try { parsed = new URL(url); } catch { refuse("database URL is not valid"); }
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) refuse("database host must be loopback");
  if (!/^[a-z0-9_]*_acceptance$/.test(parsed.pathname.slice(1))) refuse("database name must end in _acceptance");
}

const require = createRequire(`${apiRoot}package.json`);
const { PrismaClient } = require("@prisma/client");
const admin = new PrismaClient({ datasourceUrl: adminUrl });
const results = []; let failed = 0;
const check = (name, ok, detail = "") => { results.push(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${detail}`}`); if (!ok) failed++; };

const KEY_A = `acc-key-A-${randomBytes(8).toString("hex")}`, KEY_B = `acc-key-B-${randomBytes(8).toString("hex")}`, BAD = `acc-bad-${randomBytes(8).toString("hex")}`;
const secrets = [KEY_A, KEY_B, BAD];
const leaked = (text) => secrets.some((secret) => text.includes(secret));

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); }); });

// ---- mock OpenAI-compatible upstream (accepts either tenant's key) ----
let mockMode = "ok"; const seenAuth = [];
const mock = http.createServer((req, res) => {
  seenAuth.push(req.headers.authorization ?? "-");
  if (mockMode === "down") { res.writeHead(500); return res.end("{}"); }
  const ok = [KEY_A, KEY_B].some((key) => req.headers.authorization === `Bearer ${key}`);
  res.writeHead(ok ? 200 : 401, { "content-type": "application/json" });
  res.end(ok ? JSON.stringify({ object: "list", data: [{ id: "mock-a" }, { id: "mock-b" }] }) : '{"error":"bad key"}');
});

class Client {
  cookies = {}; csrf = "";
  constructor(base) { this.base = base; }
  async call(method, path, body, { auth = true } = {}) {
    const headers = { "content-type": "application/json" };
    if (auth) { headers.cookie = Object.entries(this.cookies).map(([k, v]) => `${k}=${v}`).join("; "); if (method !== "GET") headers["x-csrf-token"] = this.csrf; }
    const r = await fetch(this.base + path, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    for (const c of r.headers.getSetCookie?.() ?? []) { const [kv] = c.split(";"); const i = kv.indexOf("="); this.cookies[kv.slice(0, i)] = kv.slice(i + 1); if (kv.slice(0, i) === "freeai_csrf") this.csrf = decodeURIComponent(kv.slice(i + 1)); }
    const text = await r.text(); let json = {}; try { json = JSON.parse(text); } catch { /* non-JSON error body */ }
    return { status: r.status, json, text };
  }
  async login(tenantId, username, password, newPassword) {
    this.cookies = {}; this.csrf = "";
    await this.call("GET", "/api/v1/auth/csrf", undefined, { auth: false });
    let r = await this.call("POST", "/api/v1/auth/login", { tenantId, username, password }, { auth: false });
    this.csrf = r.json.csrfToken ?? this.csrf;
    if (r.json.mustChangePassword) r = await this.call("POST", "/api/v1/auth/password", { currentPassword: password, newPassword });
    return r;
  }
}

let apiProcess; let mockPort; let verifiedEmpty = false;
async function cleanup() {
  try { apiProcess?.kill("SIGTERM"); } catch { /* already stopped */ }
  mock.close();
  if (!verifiedEmpty) { await admin.$disconnect(); return; } // never delete from a database not proven empty
  try {
    // audit_logs rejects row DELETE (immutable); TRUNCATE is the sanctioned reset of a database proven empty above.
    await admin.$executeRawUnsafe("TRUNCATE TABLE tenants CASCADE");
    await admin.$executeRawUnsafe("UPDATE platform_setup_state SET completed = false WHERE id = 1");
    await admin.$executeRawUnsafe("UPDATE global_model_policy SET custom_providers_enabled = false, local_models_enabled = false WHERE id = 1");
    const left = await admin.$queryRawUnsafe("SELECT count(*)::int AS n FROM tenants");
    console.log(`cleanup: tenants remaining = ${left[0].n}`);
  } catch (error) { console.log(`cleanup FAILED: ${error.message}`); failed++; }
  await admin.$disconnect();
}

async function main() {
  const existing = await admin.$queryRawUnsafe("SELECT count(*)::int AS n FROM tenants").catch(() => null);
  const migrate = spawnSync("pnpm", ["prisma:migrate:deploy"], { cwd: repoRoot, env: { ...process.env, DATABASE_URL: adminUrl }, encoding: "utf8" });
  if (migrate.status !== 0) refuse(`migration failed: ${migrate.stderr.slice(0, 300)}`);
  const tenants = await admin.$queryRawUnsafe("SELECT count(*)::int AS n FROM tenants");
  if (tenants[0].n !== 0) refuse(`database already holds ${tenants[0].n} tenant(s); use a fresh dedicated database (checked before: ${existing?.[0]?.n ?? "no schema"})`);
  const appRole = new URL(appUrl).username;
  const appRoleInfo = await admin.$queryRawUnsafe(`SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = '${appRole.replace(/'/g, "''")}'`);
  const rlsExercised = appRoleInfo[0] && !appRoleInfo[0].rolsuper && !appRoleInfo[0].rolbypassrls;
  console.log(rlsExercised ? "note: API role is non-superuser, row-level security is exercised." : "WARNING: API role is a superuser or bypasses RLS; isolation below is enforced by application checks only. Set ACCEPTANCE_API_DATABASE_URL to a restricted role to exercise RLS.");
  verifiedEmpty = true;

  mockPort = await freePort(); await new Promise((r) => mock.listen(mockPort, "127.0.0.1", r));
  const apiPort = await freePort(); const bootstrapToken = randomBytes(24).toString("hex");
  apiProcess = spawn("node", ["apps/api/dist/apps/api/src/main.js"], { cwd: repoRoot, stdio: "ignore", env: { ...process.env, DATABASE_URL: appUrl, NODE_ENV: "development", API_HOST: "127.0.0.1", API_PORT: String(apiPort), BOOTSTRAP_TOKEN: bootstrapToken, SECRETS_MASTER_KEY: randomBytes(32).toString("base64") } });
  const base = `http://127.0.0.1:${apiPort}`;
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${base}/health`)).ok) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 500)); }

  const A = new Client(base), B = new Client(base), LOW = new Client(base);
  let r = await new Client(base).call("GET", "/api/v1/ecosystem/systems", undefined, { auth: false });
  check("unauthenticated list is rejected", r.status === 401, r.status);

  // ---- tenant A: bootstrap owner ----
  await A.call("GET", "/api/v1/auth/csrf", undefined, { auth: false });
  r = await A.call("POST", "/api/v1/auth/bootstrap", { bootstrapToken, tenantName: "Acceptance A", tenantSlug: "acceptance-a" }, { auth: false });
  check("tenant A owner bootstrapped", r.status === 201, r.text);
  const tenantA = r.json.tenant.id, ownerA = r.json.credentials;
  await A.login(tenantA, ownerA.username, ownerA.password, `Cc3-${randomBytes(12).toString("hex")}`);
  r = await A.call("GET", "/api/v1/platform/model-policies"); const policy = r.json;
  r = await A.call("PUT", "/api/v1/platform/model-policies", { ...Object.fromEntries(["freeModelsEnabled", "paidModelsEnabled", "localModelsEnabled", "customProvidersEnabled", "automaticDiscovery", "automaticRefresh"].map((k) => [k, policy[k]])), localModelsEnabled: true, customProvidersEnabled: true, monthlyCostLimit: policy.monthlyCostLimit ?? null });
  check("platform policy allows custom local connections", r.status === 200, r.text);

  // ---- tenant B: created directly (bootstrap is one-time), owner-equivalent permissions ----
  process.env.DATABASE_URL = appUrl;
  const { withTenantTransaction } = require(`${apiRoot}dist/apps/api/src/infrastructure/database/transaction.js`);
  const { hashPassword } = require(`${apiRoot}dist/apps/api/src/modules/authentication/password-hash.js`);
  const { IdentityService } = require(`${apiRoot}dist/apps/api/src/modules/identity/identity.service.js`);
  const tenantB = (await import("node:crypto")).randomUUID(); const passB = `Dd4-${randomBytes(12).toString("hex")}`;
  await withTenantTransaction({ tenantId: tenantB }, async (tx) => {
    await tx.tenant.create({ data: { id: tenantB, name: "Acceptance B", slug: "acceptance-b" } });
    const user = await tx.user.create({ data: { tenantId: tenantB, username: "owner-b", normalizedUsername: "owner-b", passwordHash: await hashPassword(passB), passwordChangeRequired: false } });
    const roleB = await tx.role.create({ data: { tenantId: tenantB, name: "OWNER_B", description: "acceptance" } });
    const keys = ["provider.manage", "provider.activate"];
    const perms = await Promise.all(keys.map((key) => tx.permission.create({ data: { tenantId: tenantB, key }, select: { id: true } })));
    await tx.userRole.create({ data: { tenantId: tenantB, userId: user.id, roleId: roleB.id } });
    await tx.rolePermission.createMany({ data: perms.map(({ id }) => ({ tenantId: tenantB, roleId: roleB.id, permissionId: id, effect: "ALLOW" })) });
  });
  r = await B.login(tenantB, "owner-b", passB, passB);
  check("tenant B owner can sign in", r.status === 200, r.text);

  const system = (key, name, apiKey, extra = {}) => ({ key, name, baseUrl: `http://127.0.0.1:${mockPort}/v1`, providerType: "LOCAL_OPENAI_COMPATIBLE", authenticationType: "BEARER", billingMode: "FREE_LIMITED", freeTierStatus: "UNKNOWN", timeoutMs: 15000, maxRetries: 2, customHeaders: {}, metadata: { gatewayFlavor: "freellmapi" }, pricingMetadata: {}, privacyMetadata: {}, apiKey, ...extra });

  // ---- lifecycle (tenant A) ----
  r = await A.call("POST", "/api/v1/providers", system("acc-gw-a", "Gateway A", KEY_A)); check("A: add system", r.status === 201, r.text);
  check("A: create response has no key", !leaked(r.text));
  const idA = r.json.id;
  const stored = await admin.$queryRawUnsafe("SELECT ciphertext FROM provider_credentials");
  check("A: credential stored encrypted (no plaintext in DB)", stored.length === 1 && !leaked(JSON.stringify(stored)), `rows=${stored.length}`);
  r = await A.call("GET", "/api/v1/ecosystem/systems"); let s = r.json.items?.[0];
  check("A: declared gateway, disabled, never tested", s?.flavor === "freellmapi" && s.systemKind === "GATEWAY_SOFTWARE" && !s.enabled && s.connection.state === "NEVER_TESTED" && s.hasCredential, r.text);
  check("A: list has no key", !leaked(r.text));
  r = await A.call("POST", `/api/v1/providers/${idA}/enable`, {}); check("A: enable without a check is refused", r.status >= 400 && /HEALTH_CHECK_REQUIRED/.test(r.text), r.text);
  r = await A.call("POST", `/api/v1/providers/${idA}/test-connection`, {}); check("A: test discovers 2 models", r.json.available === true && r.json.discoveredModels === 2, r.text);
  check("A: stored key reached the upstream as Bearer", seenAuth.includes(`Bearer ${KEY_A}`));
  r = await A.call("GET", `/api/v1/ecosystem/systems/${idA}`);
  check("A: VERIFIED after a real check", r.json.connection?.state === "VERIFIED", r.text);
  check("A: no model is free-route eligible (cost unverified)", r.json.models?.length === 2 && r.json.models.every((m) => !m.freeRoute.eligible && m.freeRoute.blockedBy.includes("COST_NOT_VERIFIED_FREE")), JSON.stringify(r.json.models));
  r = await A.call("POST", `/api/v1/providers/${idA}/enable`, {}); check("A: enable after a verified check", r.status === 200, r.text);
  mockMode = "down"; r = await A.call("POST", `/api/v1/providers/${idA}/test-connection`, {});
  check("A: failing upstream -> available=false with a code", r.json.available === false && !!r.json.errorCode, r.text);
  r = await A.call("GET", "/api/v1/ecosystem/systems"); check("A: state FAILED", r.json.items[0].connection.state === "FAILED", r.text);
  mockMode = "ok";

  // ---- regression: PATCH must not reset fields it does not name ----
  r = await A.call("PATCH", `/api/v1/providers/${idA}`, { name: "Gateway A renamed" }); check("A: edit name", r.status === 200, r.text);
  const row = (await admin.$queryRawUnsafe(`SELECT metadata, "billingMode", "timeoutMs", "maxRetries", enabled FROM provider_connections WHERE id = '${idA}'`))[0];
  check("regression: PATCH keeps metadata.gatewayFlavor", row.metadata?.gatewayFlavor === "freellmapi", JSON.stringify(row));
  check("regression: PATCH keeps billingMode, timeoutMs and maxRetries", row.billingMode === "FREE_LIMITED" && row.timeoutMs === 15000 && row.maxRetries === 2, JSON.stringify(row));
  check("A: edit disables the connection and clears health", row.enabled === false && (await A.call("GET", "/api/v1/ecosystem/systems")).json.items[0].connection.state === "NEVER_TESTED");
  r = await A.call("POST", `/api/v1/providers/${idA}/rotate-key`, { apiKey: BAD }); check("A: rotate key (response has no key)", r.status === 200 && !leaked(r.text), r.text);
  r = await A.call("POST", `/api/v1/providers/${idA}/test-connection`, {}); check("A: wrong key reported as failed", r.json.available === false, r.text);
  await A.call("POST", `/api/v1/providers/${idA}/rotate-key`, { apiKey: KEY_A });
  r = await A.call("POST", `/api/v1/providers/${idA}/test-connection`, {}); check("A: correct key verifies again", r.json.available === true, r.text);

  // ---- tenant isolation ----
  r = await B.call("POST", "/api/v1/providers", system("acc-gw-b", "Gateway B", KEY_B)); check("B: add own system", r.status === 201, r.text);
  const idB = r.json.id;
  r = await B.call("POST", `/api/v1/providers/${idB}/test-connection`, {}); check("B: own system verifies with its own key", r.json.available === true, r.text);
  r = await B.call("GET", "/api/v1/ecosystem/systems");
  check("isolation: B lists only its own system", r.json.items?.length === 1 && r.json.items[0].id === idB && !r.text.includes(idA) && !r.text.includes("Gateway A"), r.text);
  const beforeA = (await admin.$queryRawUnsafe(`SELECT "displayName", enabled, "credentialId", metadata FROM provider_connections WHERE id = '${idA}'`))[0];
  r = await B.call("GET", `/api/v1/ecosystem/systems/${idA}`); check("isolation: B cannot read A's system detail", r.status === 404, `${r.status} ${r.text}`);
  r = await B.call("GET", `/api/v1/providers/${idA}/models`); check("isolation: B cannot list A's models", r.status >= 400 || (r.json.items ?? []).length === 0, `${r.status} ${r.text}`);
  for (const [name, path, body, method] of [["edit", `/api/v1/providers/${idA}`, { name: "pwned" }, "PATCH"], ["test", `/api/v1/providers/${idA}/test-connection`, {}, "POST"], ["enable", `/api/v1/providers/${idA}/enable`, {}, "POST"], ["disable", `/api/v1/providers/${idA}/disable`, {}, "POST"], ["rotate key", `/api/v1/providers/${idA}/rotate-key`, { apiKey: "attacker-key" }, "POST"], ["disconnect", `/api/v1/providers/${idA}/revoke-key`, {}, "POST"]]) {
    r = await B.call(method, path, body); check(`isolation: B cannot ${name} A's system`, r.status >= 400, `${r.status} ${r.text}`);
  }
  const afterA = (await admin.$queryRawUnsafe(`SELECT "displayName", enabled, "credentialId", metadata FROM provider_connections WHERE id = '${idA}'`))[0];
  check("isolation: A's record is byte-for-byte unchanged after B's attempts", JSON.stringify(beforeA) === JSON.stringify(afterA) && afterA.credentialId, `${JSON.stringify(beforeA)} vs ${JSON.stringify(afterA)}`);
  r = await A.call("GET", "/api/v1/ecosystem/systems"); check("isolation: A does not see B's system", r.json.items.length === 1 && !r.text.includes("Gateway B"), r.text);

  // ---- permissions inside a tenant ----
  const lowTemp = `Aa1-${randomBytes(12).toString("hex")}`, lowFinal = `Bb2-${randomBytes(12).toString("hex")}`; // generated per run, never a literal
  await new IdentityService().create({ tenantId: tenantA, username: "acc-lowpriv", password: lowTemp });
  await LOW.login(tenantA, "acc-lowpriv", lowTemp, lowFinal);
  for (const [n, m, p, b] of [["list", "GET", "/api/v1/ecosystem/systems"], ["detail", "GET", `/api/v1/ecosystem/systems/${idA}`], ["add", "POST", "/api/v1/providers", system("acc-x", "X", "k")], ["edit", "PATCH", `/api/v1/providers/${idA}`, { name: "x" }], ["test", "POST", `/api/v1/providers/${idA}/test-connection`, {}], ["disconnect", "POST", `/api/v1/providers/${idA}/revoke-key`, {}]]) {
    r = await LOW.call(m, p, b); check(`permissions: ${n} denied without provider.manage`, r.status === 403, `${r.status} ${r.text}`);
  }

  // ---- disconnect keeps records ----
  const before = { health: (await admin.$queryRawUnsafe(`SELECT count(*)::int n FROM provider_health_checks WHERE "providerId" = '${idA}'`))[0].n, models: (await admin.$queryRawUnsafe(`SELECT count(*)::int n FROM provider_models WHERE "providerId" = '${idA}'`))[0].n };
  r = await A.call("POST", `/api/v1/providers/${idA}/revoke-key`, {}); check("A: disconnect", r.status === 200, r.text);
  r = await A.call("GET", "/api/v1/ecosystem/systems"); check("A: disconnected -> disabled, no credential", !r.json.items[0].enabled && !r.json.items[0].hasCredential, r.text);
  const after = { health: (await admin.$queryRawUnsafe(`SELECT count(*)::int n FROM provider_health_checks WHERE "providerId" = '${idA}'`))[0].n, models: (await admin.$queryRawUnsafe(`SELECT count(*)::int n FROM provider_models WHERE "providerId" = '${idA}'`))[0].n };
  check("A: disconnect keeps health records and models", after.health === before.health && after.models === before.models && after.models === 2, JSON.stringify({ before, after }));
  r = await A.call("POST", `/api/v1/providers/${idA}/test-connection`, {}); check("A: test after disconnect does not succeed", r.json.available !== true, r.text);

  // ---- secrets never persisted outside the encrypted column ----
  const audit = await admin.$queryRawUnsafe("SELECT metadata::text AS m FROM audit_logs");
  check("no key material in audit log", !leaked(JSON.stringify(audit)));
  const conn = await admin.$queryRawUnsafe("SELECT metadata::text AS m, \"customHeaders\"::text AS h FROM provider_connections");
  check("no key material in connection metadata or headers", !leaked(JSON.stringify(conn)));
}

try { await main(); }
catch (error) { check("run completed without an unexpected error", false, error.stack ?? String(error)); }
finally { await cleanup(); }
console.log(results.join("\n")); console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
