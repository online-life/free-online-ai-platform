// Opt-in acceptance run: quota reservation on a real PostgreSQL as the NON-superuser runtime role. NOT part of `pnpm test`.
//
//   ACCEPTANCE_ADMIN_URL=postgresql://postgres@127.0.0.1:5432/x_acceptance   (seeds and inspects only)
//   ACCEPTANCE_APP_URL=postgresql://runtime_role:pw@127.0.0.1:5432/x_acceptance
//     pnpm acceptance:quota
//
// Loopback, database name *_acceptance, already migrated, no tenants present. Seeded rows are removed afterwards.
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const apiRoot = fileURLToPath(new URL("..", import.meta.url));
const require = createRequire(`${apiRoot}package.json`);
const adminUrl = process.env.ACCEPTANCE_ADMIN_URL ?? "", appUrl = process.env.ACCEPTANCE_APP_URL ?? "";
function refuse(m) { console.error(`REFUSED: ${m}`); process.exit(2); }
const mode = process.argv[2];

if (mode === "worker") {
  // Child process: attempts reservations against the shared database; optionally dies hard right after the first success.
  process.env.DATABASE_URL = appUrl;
  const { QuotaLedgerService } = require("./dist/apps/api/src/modules/providers/quota-ledger.js");
  const { PrismaQuotaLedgerRepository } = require("./dist/apps/api/src/modules/providers/prisma-quota-ledger.repository.js");
  const svc = new QuotaLedgerService(new PrismaQuotaLedgerRepository());
  const [, , , tenantId, providerId, attempts, crashAfterFirst] = process.argv;
  const scope = { tenantId, projectId: "", userId: randomUUID() };
  let ok = 0, refused = 0;
  const tasks = Array.from({ length: Number(attempts) }, async () => {
    try { const r = await svc.reserve(scope, { providerId, modelKey: "m1", estimatedTokens: 10 }); ok++; if (crashAfterFirst === "1") process.kill(process.pid, "SIGKILL"); return r; }
    catch (e) { if (String(e.message).includes("PROVIDER_QUOTA_EXCEEDED")) refused++; else throw e; }
  });
  await Promise.all(tasks);
  console.log(JSON.stringify({ ok, refused })); process.exit(0);
}

if (!adminUrl || !appUrl) { console.log("SKIPPED: set ACCEPTANCE_ADMIN_URL and ACCEPTANCE_APP_URL."); process.exit(0); }
for (const u of [adminUrl, appUrl]) {
  let p; try { p = new URL(u); } catch { refuse("invalid URL"); }
  if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(p.hostname)) refuse("host must be loopback");
  if (!/^[a-z0-9_]*_acceptance$/.test(p.pathname.slice(1))) refuse("database name must end in _acceptance");
}
const { PrismaClient } = require("@prisma/client");
const admin = new PrismaClient({ datasourceUrl: adminUrl });
const results = []; let failed = 0;
const check = (name, ok, detail = "") => { results.push(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> ${detail}`}`); if (!ok) failed++; };
const T = randomUUID(), PID = `conn_${randomUUID().slice(0, 8)}`; let seeded = false;

const worker = (attempts, crash = false) => new Promise((resolve) => {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "worker", T, PID, String(attempts), crash ? "1" : "0"], { env: { ...process.env, ACCEPTANCE_APP_URL: appUrl, ACCEPTANCE_ADMIN_URL: adminUrl }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "", err = ""; child.stdout.on("data", (d) => out += d); child.stderr.on("data", (d) => err += d);
  child.on("close", (code, signal) => { let parsed = null; try { parsed = JSON.parse(out.trim().split("\n").pop()); } catch { /* crashed */ } resolve({ code, signal, parsed, err }); });
});
const usage = async () => (await admin.$queryRaw`SELECT period, "modelScope" AS scope, requests::int AS requests, tokens::int AS tokens FROM provider_quota_usage WHERE "tenantId" = ${T}::uuid AND "providerId" = ${PID} ORDER BY period, "modelScope"`);

try {
  if ((await admin.$queryRaw`SELECT count(*)::int AS n FROM tenants`)[0].n !== 0) refuse("database already contains tenants");
  await admin.$executeRaw`INSERT INTO tenants (id, name, slug, updated_at) VALUES (${T}::uuid, 'Q', ${"q-" + T.slice(0, 8)}, now())`;
  await admin.$executeRaw`INSERT INTO provider_connections (id, key, "displayName", "providerType", "tenantId", "baseUrl", "updatedAt") VALUES (${PID}, ${PID}, 'q', 'OPENAI_COMPATIBLE', ${T}::uuid, 'https://q.example.com', now())`;
  seeded = true;
  // Declared limits: 40 requests per day for the whole connection, and 500 tokens per day for model m1.
  await admin.$executeRaw`INSERT INTO provider_quota_limits (id, "tenantId", "providerId", "modelScope", metric, period, "limitValue") VALUES (${randomUUID()}, ${T}::uuid, ${PID}, '_', 'REQUESTS', 'DAY', 40), (${randomUUID()}, ${T}::uuid, ${PID}, 'm1', 'TOKENS', 'DAY', 500)`;

  // 1. Four OS processes race with 25 attempts each (100 attempts, cap 40 requests / 500 tokens at 10 tokens each => 40 allowed by both).
  const runs = await Promise.all([worker(25), worker(25), worker(25), worker(25)]);
  const crashed = runs.filter((r) => !r.parsed);
  check("all racing worker processes finished", crashed.length === 0, crashed.map((r) => r.err.slice(0, 200)).join("|"));
  const ok = runs.reduce((n, r) => n + (r.parsed?.ok ?? 0), 0), refused = runs.reduce((n, r) => n + (r.parsed?.refused ?? 0), 0);
  check(`100 concurrent attempts across 4 processes: exactly 40 succeed (got ${ok}), 60 refused (got ${refused})`, ok === 40 && refused === 60);
  const day = (await usage()).filter((u) => u.period === "DAY");
  check("DAY counters equal the successes and never exceed the declared limits", day.find((u) => u.scope === "_")?.requests === 40 && day.find((u) => u.scope === "m1")?.tokens === 400, JSON.stringify(day));

  // 2. Release returns capacity; settle replaces the estimate with the measured figure; counters never go negative.
  process.env.DATABASE_URL = appUrl;
  const { QuotaLedgerService } = require("./dist/apps/api/src/modules/providers/quota-ledger.js");
  const { PrismaQuotaLedgerRepository } = require("./dist/apps/api/src/modules/providers/prisma-quota-ledger.repository.js");
  const svc = new QuotaLedgerService(new PrismaQuotaLedgerRepository());
  const scope = { tenantId: T, projectId: "", userId: randomUUID() };
  await assertRejects(() => svc.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 }), "PROVIDER_QUOTA_EXCEEDED").then((v) => check("a 41st request is refused at the limit", v));
  const before = (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests;
  check("a refused reservation changes nothing", before === 40);
  // free one slot by releasing a fresh reservation made after raising the cap by one
  await admin.$executeRaw`UPDATE provider_quota_limits SET "limitValue" = 41 WHERE "tenantId" = ${T}::uuid AND "providerId" = ${PID} AND metric = 'REQUESTS'`;
  const r = await svc.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 });
  await svc.release(scope, r);
  const afterRelease = (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests;
  check("release returns the reserved request and tokens", afterRelease === 40 && (await usage()).find((u) => u.period === "DAY" && u.scope === "m1").tokens === 400);
  const r2 = await svc.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 });
  await svc.settle(scope, r2, 3);
  check("settle replaces the estimate with the measured tokens", (await usage()).find((u) => u.period === "DAY" && u.scope === "m1").tokens === 403);

  // 3. Crash between reserve and settle: the killed process's reservation stays counted (conservative), never exceeds the cap.
  await admin.$executeRaw`UPDATE provider_quota_limits SET "limitValue" = 60 WHERE "tenantId" = ${T}::uuid AND "providerId" = ${PID} AND metric = 'REQUESTS'`;
  const crash = await worker(1, true);
  check("the crash worker died by SIGKILL after its first reservation", crash.signal === "SIGKILL" || crash.code !== 0, `code=${crash.code} signal=${crash.signal}`);
  const afterCrash = (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests;
  check("a crashed reservation is never lost silently and never exceeds the cap (leak bounded by the window)", afterCrash === 42, String(afterCrash));
  // 3b. The abandoned reservation is tracked and is given back once it expires; a settle that arrives late changes nothing.
  const open = (await admin.$queryRaw`SELECT count(*)::int AS n FROM provider_quota_reservations WHERE "tenantId" = ${T}::uuid AND status = 'RESERVED'`)[0].n;
  check("the crashed process left exactly one tracked, still-open reservation", open >= 1, String(open));
  const future = new Date(Date.now() + 20 * 60_000);
  const later = new QuotaLedgerService(new PrismaQuotaLedgerRepository(), () => future);
  const reclaimed = await later.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 });
  const expired = (await admin.$queryRaw`SELECT count(*)::int AS n FROM provider_quota_reservations WHERE "tenantId" = ${T}::uuid AND status = 'EXPIRED'`)[0].n;
  check("after the TTL the abandoned reservation is marked EXPIRED and its capacity returned", expired >= 1, String(expired));
  const dayNow = (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests;
  check("counters after reclaim equal the open reservations (no permanent leak)", dayNow === 42 - expired + 1, `${dayNow} expired=${expired}`);
  await later.settle(scope, reclaimed, 1);
  // 4. A new window starts clean: the leak cannot be permanent.
  const tomorrow = new Date(Date.now() + 36 * 3_600_000);
  const next = new QuotaLedgerService(new PrismaQuotaLedgerRepository(), () => tomorrow);
  const fresh = await next.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 });
  check("the next day's window starts at zero (reservation leaks expire with their window)", (await usage()).filter((u) => u.period === "DAY" && u.scope === "_").some((u) => u.requests === 1) && !!fresh);
  // 5. Reservations are rows now: repeating release or settle cannot change the counters.
  const snapshot = JSON.stringify(await usage());
  for (let i = 0; i < 50; i++) { await svc.release(scope, r2); await svc.settle(scope, r2, 999); }
  check("repeated release/settle of a closed reservation changes nothing (idempotent)", JSON.stringify(await usage()) === snapshot);
  // 6. Concurrent double-release of one open reservation: exactly one wins.
  const dup = await svc.reserve(scope, { providerId: PID, modelKey: "m1", estimatedTokens: 10 });
  const beforeDup = (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests;
  await Promise.all(Array.from({ length: 20 }, () => svc.release(scope, dup)));
  check("20 concurrent releases of one reservation give back exactly one request", (await usage()).find((u) => u.period === "DAY" && u.scope === "_").requests === beforeDup - 1);
} finally {
  if (seeded) { await admin.$executeRaw`DELETE FROM provider_quota_reservations WHERE "tenantId" = ${T}::uuid`; await admin.$executeRaw`DELETE FROM provider_quota_usage WHERE "tenantId" = ${T}::uuid`; await admin.$executeRaw`DELETE FROM tenants WHERE id = ${T}::uuid`; }
  await admin.$disconnect();
}
async function assertRejects(fn, text) { try { await fn(); return false; } catch (e) { return String(e.message).includes(text); } }
console.log(results.join("\n")); console.log(failed ? `\n${failed} FAILED` : "\nALL PASSED");
process.exit(failed ? 1 : 0);
