import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const m = "../dist/apps/api/src/modules/";
const { QuotaLedgerService, InMemoryQuotaLedgerRepository, windowStart, windowEnd, QuotaLimitsPutSchema } = require(m + "providers/quota-ledger.js");
const { UnifiedGatewayService } = require(m + "providers/unified-gateway.service.js");
const { SmartModelRouterService } = require(m + "model-intelligence/smart-model-router.service.js");

const scopeA = { tenantId: "tenant-a", projectId: "p" };
const scopeB = { tenantId: "tenant-b", projectId: "p" };
let now = new Date("2026-12-05T10:30:20Z");
const clock = () => now;
const svc = () => new QuotaLedgerService(new InMemoryQuotaLedgerRepository(), clock);

test("windows are UTC calendar windows", () => {
  assert.equal(windowStart("MINUTE", now).toISOString(), "2026-12-05T10:30:00.000Z");
  assert.equal(windowStart("DAY", now).toISOString(), "2026-12-05T00:00:00.000Z");
  assert.equal(windowStart("MONTH", now).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(windowEnd("MONTH", windowStart("MONTH", new Date("2026-12-31T23:59:59Z"))).toISOString(), "2027-01-01T00:00:00.000Z");
  assert.equal(windowEnd("MINUTE", windowStart("MINUTE", now)).toISOString(), "2026-12-05T10:31:00.000Z");
});

test("no declared limit means nothing is enforced, but usage is still measured", async () => {
  const q = svc();
  for (let i = 0; i < 5; i++) { await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }); await q.record(scopeA, { providerId: "p1", modelKey: "m", tokens: 10 }); }
  const s = await q.status(scopeA, "p1");
  assert.deepEqual(s.limits, []); assert.deepEqual(s.usage.DAY, { requests: 5, tokens: 50 }); assert.deepEqual(s.usage.MONTH, { requests: 5, tokens: 50 });
});

test("request limits block the next call before it is sent, per window", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "MINUTE", limitValue: 2 }] });
  for (let i = 0; i < 2; i++) { await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }); await q.record(scopeA, { providerId: "p1", modelKey: "m" }); }
  await assert.rejects(q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }), /PROVIDER_QUOTA_EXCEEDED/);
  const before = now; now = new Date("2026-12-05T10:31:01Z");
  await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }); // new minute window
  now = before;
});

test("token limits use the caller's bound (max_tokens) as the estimate", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "TOKENS", period: "DAY", limitValue: 100 }] });
  await q.record(scopeA, { providerId: "p1", modelKey: "m", tokens: 80 });
  await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 20 });
  await assert.rejects(q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 21 }), /PROVIDER_QUOTA_EXCEEDED/);
  await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }); // unknown estimate: only measured usage is checked
});

test("model-scoped limits apply only to that model; provider-scoped limits to all", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1, modelKey: "small" }, { metric: "REQUESTS", period: "DAY", limitValue: 3 }] });
  await q.record(scopeA, { providerId: "p1", modelKey: "small" });
  await assert.rejects(q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "small" }), /PROVIDER_QUOTA_EXCEEDED/);
  await q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "big" });
  await q.record(scopeA, { providerId: "p1", modelKey: "big" }); await q.record(scopeA, { providerId: "p1", modelKey: "big" });
  await assert.rejects(q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "big" }), /PROVIDER_QUOTA_EXCEEDED/);
});

test("ledgers are isolated per tenant and per provider", async () => {
  const repo = new InMemoryQuotaLedgerRepository(); const q = new QuotaLedgerService(repo, clock);
  await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1 }] });
  await q.record(scopeA, { providerId: "p1", modelKey: "m" });
  await assert.rejects(q.assertWithinLimits(scopeA, { providerId: "p1", modelKey: "m" }), /PROVIDER_QUOTA_EXCEEDED/);
  await q.assertWithinLimits(scopeB, { providerId: "p1", modelKey: "m" }); await q.assertWithinLimits(scopeA, { providerId: "p2", modelKey: "m" });
  assert.deepEqual((await q.status(scopeB, "p1")).usage.DAY, { requests: 0, tokens: 0 });
});

test("status reports used, remaining and the reset time; declared source is explicit", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "TOKENS", period: "MONTH", limitValue: 1000 }] });
  await q.record(scopeA, { providerId: "p1", modelKey: "m", tokens: 400 });
  const [row] = (await q.status(scopeA, "p1")).limits;
  assert.deepEqual(row, { modelKey: null, metric: "TOKENS", period: "MONTH", limitValue: 1000, used: 400, remaining: 600, windowStart: "2026-12-01T00:00:00.000Z", resetsAt: "2027-01-01T00:00:00.000Z", source: "USER_DECLARED" });
});

test("limit input is validated: positive integers, known enums, no duplicates", () => {
  for (const bad of [{ limits: [{ metric: "COST", period: "DAY", limitValue: 1 }] }, { limits: [{ metric: "REQUESTS", period: "WEEK", limitValue: 1 }] }, { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 0 }] }, { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1.5 }] }, { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1, extra: 1 }] }, { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1 }, { metric: "REQUESTS", period: "DAY", limitValue: 2 }] }, { limits: [], extra: 1 }])
    assert.throws(() => QuotaLimitsPutSchema.parse(bad));
  assert.doesNotThrow(() => QuotaLimitsPutSchema.parse({ limits: [] }));
});

// ---- gateway integration ----
const provider = { id: "p1", key: "gw", name: "P", baseUrl: "https://gw.example.com/v1", status: "ACTIVE", billingMode: "UNKNOWN", freeTierStatus: "UNKNOWN", timeoutMs: 5000, secretReference: "r", providerType: "OPENAI_COMPATIBLE", authenticationType: "BEARER", customHeaders: {}, healthStatus: "AVAILABLE" };
const model = { modelId: "m1", capabilities: ["TEXT_GENERATION"], enabled: true, privacyApproved: true, billingMode: "FREE", freeTierStatus: "VERIFIED_FREE", contextWindow: 1000, maxOutputTokens: 100 };
const req = { providerKey: "gw", modelKey: "m1", operation: "CHAT", messages: [{ role: "user", content: "hi" }], requestId: "r1", parameters: {} };
function gateway(quota, adapter) {
  let sent = 0;
  const a = adapter ?? { supports: () => true, execute: async () => { sent++; return { output: "ok", usage: { inputTokens: 3, outputTokens: 4 } }; }, executeStream: async function* () { sent++; yield { type: "delta", text: "a" }; yield { type: "done", usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } }; } };
  const g = new UnifiedGatewayService({ findByKey: async () => provider, listActive: async () => [provider], findModel: async () => model }, { get: () => a }, { resolve: async () => "k" }, { record: async () => {} }, undefined, quota);
  return { g, sent: () => sent };
}
test("gateway counts usage, enforces declared limits before sending, and never breaks an answer if accounting fails", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 2 }] });
  const { g, sent } = gateway(q);
  await g.execute(req, scopeA); for await (const _ of g.stream(req, scopeA)) { /* drain */ }
  assert.equal(sent(), 2);
  assert.deepEqual((await q.status(scopeA, "p1")).usage.DAY, { requests: 2, tokens: 9 });
  await assert.rejects(g.execute(req, scopeA), /PROVIDER_QUOTA_EXCEEDED/);
  await assert.rejects((async () => { for await (const _ of g.stream(req, scopeA)) { /* */ } })(), /PROVIDER_QUOTA_EXCEEDED/);
  assert.equal(sent(), 2, "nothing was sent once the limit was reached");
  const broken = { reserve: async () => ({ providerId: "p1", modelKey: "m1", reservedTokens: 0, entries: [] }), settle: async () => { throw new Error("db down"); }, release: async () => {} };
  assert.equal((await gateway(broken).g.execute(req, scopeA)).output, "ok");
});
test("a failed upstream attempt still counts as a request", async () => {
  const q = svc(); const failing = { supports: () => true, execute: async () => { throw new Error("PROVIDER_UPSTREAM_UNAVAILABLE"); } };
  await assert.rejects(gateway(q, failing).g.execute(req, scopeA), /PROVIDER_UPSTREAM_UNAVAILABLE/);
  assert.deepEqual((await q.status(scopeA, "p1")).usage.DAY, { requests: 1, tokens: 0 });
});
test("router falls back to another provider when one is over its declared quota", async () => {
  const models = [{ key: "m1", providerKey: "a" }, { key: "m2", providerKey: "b" }];
  const selection = { select: async (raw) => ({ model: models.find((x) => !(raw.excludedModels ?? []).includes(`${x.providerKey}:${x.key}`)), score: 1, reasons: [] }) };
  const gateway = { execute: async (r) => { if (r.providerKey === "a") throw new Error("PROVIDER_QUOTA_EXCEEDED"); return { output: "from-b" }; } };
  const out = await new SmartModelRouterService(selection, gateway).execute({ selection: {}, operation: "CHAT", messages: [{ role: "user", content: "x" }], requestId: "r", maxFallbacks: 1 }, scopeA);
  assert.equal(out.providerKey, "b"); assert.equal(out.fallbackCount, 1);
});

test("router maps IMAGE to the IMAGE_GENERATION capability and rejects AUDIO at validation", async () => {
  const seenCaps = []; const selection = { select: async (raw) => { seenCaps.push(raw.capabilities); return { model: { key: "img", providerKey: "gw" }, score: 1, reasons: [] }; } };
  const gateway = { execute: async (r) => ({ output: [{ url: "https://x/y.png" }], op: r.operation }) };
  const router = new SmartModelRouterService(selection, gateway);
  const ok = await router.execute({ selection: {}, operation: "IMAGE", input: "a cube", requestId: "r" }, scopeA);
  assert.deepEqual(seenCaps[0], ["IMAGE_GENERATION"]); assert.equal(ok.result.op, "IMAGE");
  await assert.rejects(router.execute({ selection: {}, operation: "AUDIO", input: "x", requestId: "r" }, scopeA));
  assert.equal(seenCaps.length, 1, "AUDIO never reached model selection");
});

test("concurrent reservations can never overshoot a declared limit", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 5 }, { metric: "TOKENS", period: "DAY", limitValue: 1000 }] });
  const results = await Promise.allSettled(Array.from({ length: 40 }, () => q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 100 })));
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 5, "only five fit under the request limit");
  assert.ok(results.filter((r) => r.status === "rejected").every((r) => /PROVIDER_QUOTA_EXCEEDED/.test(r.reason.message)));
  const s = await q.status(scopeA, "p1");
  assert.deepEqual(s.usage.DAY, { requests: 5, tokens: 500 });
});

test("a refused reservation counts nothing in any bucket; the token cap is enforced atomically too", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "TOKENS", period: "MINUTE", limitValue: 150 }] });
  await q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 100 });
  await assert.rejects(q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 100 }), /PROVIDER_QUOTA_EXCEEDED/);
  assert.deepEqual((await q.status(scopeA, "p1")).usage, { MINUTE: { requests: 1, tokens: 100 }, DAY: { requests: 1, tokens: 100 }, MONTH: { requests: 1, tokens: 100 } });
});

test("settle replaces the estimate with the reported figure, drops it when none was reported, and release gives everything back", async () => {
  const q = svc();
  const a = await q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 200 }); await q.settle(scopeA, a, 37);
  const b = await q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 200 }); await q.settle(scopeA, b, undefined);
  assert.deepEqual((await q.status(scopeA, "p1")).usage.DAY, { requests: 2, tokens: 37 }, "reported tokens only; the unreported estimate is not counted as measured");
  const c = await q.reserve(scopeA, { providerId: "p1", modelKey: "m", estimatedTokens: 50 }); await q.release(scopeA, c);
  assert.deepEqual((await q.status(scopeA, "p1")).usage.DAY, { requests: 2, tokens: 37 });
});

test("the gateway releases the reservation when the credential cannot be resolved, so nothing is counted", async () => {
  const q = svc(); await q.setLimits(scopeA, "p1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1 }] });
  const g = new UnifiedGatewayService({ findByKey: async () => provider, listActive: async () => [provider], findModel: async () => model }, { get: () => ({ supports: () => true, execute: async () => ({ output: "ok" }) }) }, { resolve: async () => { throw new Error("SECRET_UNAVAILABLE"); } }, { record: async () => {} }, undefined, q);
  await assert.rejects(g.execute(req, scopeA), /SECRET_UNAVAILABLE/);
  assert.deepEqual((await q.status(scopeA, "p1")).usage.DAY, { requests: 0, tokens: 0 });
  await assert.rejects(g.execute(req, scopeA), /SECRET_UNAVAILABLE/, "the single allowed request was not burned");
});

test("the Prisma repository reserves with one conditional UPDATE per bucket inside a single transaction", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/modules/providers/prisma-quota-ledger.repository.ts", import.meta.url), "utf8");
  assert.match(src, /async reserve\(/); assert.match(src, /UPDATE "provider_quota_usage"[\s\S]*"requests" \+ .*<=/); assert.match(src, /throw refused/); assert.match(src, /GREATEST\(0/);
  assert.equal((src.match(/withTenantTransaction\(/g) ?? []).length >= 5, true);
});

test("settle and release are idempotent: a repeat or late call changes nothing", async () => {
  const s = svc(); await s.setLimits(scopeA, "c1", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 5 }] });
  const keep = await s.reserve(scopeA, { providerId: "c1", modelKey: "m", estimatedTokens: 10 });
  const gone = await s.reserve(scopeA, { providerId: "c1", modelKey: "m", estimatedTokens: 10 });
  await s.release(scopeA, gone); await s.release(scopeA, gone); await s.release(scopeA, gone);
  await s.settle(scopeA, keep, 4); await s.settle(scopeA, keep, 999); await s.release(scopeA, keep);
  const st = await s.status(scopeA, "c1");
  assert.equal(st.limits[0].used, 1, "only the settled request remains counted");
  assert.equal(st.usage.DAY.tokens, 4, "the first settle wins; later calls are ignored");
});

test("abandoned reservations expire: capacity returns after the TTL and settling late changes nothing", async () => {
  const saved = now; const s = svc(); await s.setLimits(scopeA, "c2", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 1 }] });
  const lost = await s.reserve(scopeA, { providerId: "c2", modelKey: "m", estimatedTokens: 5 });
  await assert.rejects(s.reserve(scopeA, { providerId: "c2", modelKey: "m" }), /PROVIDER_QUOTA_EXCEEDED/);
  now = new Date(saved.getTime() + 14 * 60_000);
  await assert.rejects(s.reserve(scopeA, { providerId: "c2", modelKey: "m" }), /PROVIDER_QUOTA_EXCEEDED/, "not yet expired");
  now = new Date(saved.getTime() + 16 * 60_000);
  const fresh = await s.reserve(scopeA, { providerId: "c2", modelKey: "m" });
  assert.ok(fresh.id !== lost.id);
  await s.settle(scopeA, lost, 7); // late: already reclaimed, must not touch the counters
  assert.equal((await s.status(scopeA, "c2")).limits[0].used, 1);
  now = saved;
});

test("reservations are isolated by tenant and connection", async () => {
  const s = svc(); await s.setLimits(scopeA, "c3", { limits: [{ metric: "REQUESTS", period: "DAY", limitValue: 2 }] });
  const r = await s.reserve(scopeA, { providerId: "c3", modelKey: "m" });
  await s.release(scopeB, r); await s.release(scopeA, { ...r, providerId: "other" });
  assert.equal((await s.status(scopeA, "c3")).limits[0].used, 1, "another tenant or connection cannot release it");
});
