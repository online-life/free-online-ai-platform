import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { SYSTEM_CHOICES, renderSystemCard, renderModelRow, renderModelList, connectionLine } from "../../web/src/ecosystem-view.js";

const require = createRequire(import.meta.url);
const { SYSTEM_FLAVORS } = require("../dist/apps/api/src/modules/providers/gateway-systems.js");

const system = (over = {}) => ({
  id: "p1", key: "gw", name: "GW", baseUrl: "http://localhost:3001/v1", systemKind: "GATEWAY_SOFTWARE",
  flavor: "freellmapi", flavorLabel: "FreeLLMAPI", identity: { basis: "DECLARED", verified: false },
  enabled: false, hasCredential: true,
  connection: { state: "NEVER_TESTED", checkedAt: null, latencyMs: null, errorCode: null },
  discovery: { modelCount: 0, lastModelSync: null },
  cost: { freeRouteEligible: 0, enabled: 0, unverified: 0, total: 0 }, assumptions: [], ...over,
});

test("UI system choices match the server's accepted flavors exactly", () => {
  assert.deepEqual(SYSTEM_CHOICES.map((c) => c.id).sort(), [...SYSTEM_FLAVORS.keys()].sort());
  for (const c of SYSTEM_CHOICES) assert.equal(SYSTEM_FLAVORS.get(c.id).systemKind, c.kind);
});

test("untrusted names, URLs and error codes are escaped", () => {
  const evil = '<img src=x onerror=alert(1)>"\'';
  const html = renderSystemCard(system({ name: evil, baseUrl: `http://x/${evil}`, connection: { state: "FAILED", checkedAt: null, latencyMs: null, errorCode: evil } }));
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
  assert.ok(!renderModelRow({ modelId: evil, displayName: evil, enabled: true, billingMode: evil, freeTierStatus: evil, cost: { basis: evil, provenance: evil, upstreamProviderId: evil, officialEvidenceCount: 0, verifiedAt: null, expiresAt: null }, freeRoute: { eligible: false, blockedBy: [evil] } }).includes("<img"));
});

test("secrets never reach the markup even if the API object carried them", () => {
  const html = renderSystemCard(system({ apiKey: "sk-LEAK-123", credential: "sk-LEAK-123", metadata: { token: "sk-LEAK-123" }, customHeaders: { authorization: "sk-LEAK-123" } }));
  assert.ok(!html.includes("sk-LEAK-123"));
  assert.match(html, /credential: stored encrypted \(never shown\)/);
  const keyInputs = html.match(/<input[^>]*type="password"[^>]*>/g) ?? [];
  assert.equal(keyInputs.length, 1);
  assert.ok(!/value=/.test(keyInputs[0]));
  assert.ok(/autocomplete="new-password"/.test(keyInputs[0]));
});

test("only a fresh successful check reads as verified", () => {
  for (const state of ["NEVER_TESTED", "STALE", "FAILED"]) {
    const line = connectionLine(system({ connection: { state, checkedAt: null, latencyMs: null, errorCode: null } }));
    assert.ok(!/^Verified/.test(line), state);
  }
  assert.match(connectionLine(system({ connection: { state: "VERIFIED", checkedAt: new Date().toISOString(), latencyMs: 12, errorCode: null } })), /^Verified/);
});

test("blocked models show their reasons and are never labelled eligible", () => {
  const html = renderModelList([{ modelId: "m", displayName: "m", enabled: false, billingMode: "UNKNOWN", freeTierStatus: "UNKNOWN",
    cost: { basis: "UNVERIFIED", provenance: null, upstreamProviderId: null, officialEvidenceCount: 0, verifiedAt: null, expiresAt: null },
    freeRoute: { eligible: false, blockedBy: ["COST_NOT_VERIFIED_FREE", "CONNECTION_NOT_VERIFIED"] } }]);
  assert.match(html, /Blocked from the free route/);
  assert.match(html, /Cost not verified as free/);
  assert.ok(!/Eligible for the free route/.test(html));
});

test("web screen never persists keys and uses CSRF-protected API helper only", () => {
  const main = readFileSync(new URL("../../web/src/main.js", import.meta.url), "utf8");
  const start = main.indexOf("const ecoNotices");
  const block = main.slice(start, main.indexOf("async function renderModels()"));
  assert.ok(block.length > 500);
  assert.ok(!/localStorage|sessionStorage|console\./.test(block));
  assert.ok(!/fetch\(/.test(block));
  assert.ok(/apiRequest\("\/api\/v1\/ecosystem\/systems"\)/.test(block));
});

test("known API error codes get readable text; unknown ones pass through escaped by the renderer", async () => {
  const { explainError } = await import("../../web/src/ecosystem-view.js");
  assert.match(explainError("CUSTOM_PROVIDERS_DISABLED"), /platform policy/);
  assert.equal(explainError("SOMETHING_ELSE"), "SOMETHING_ELSE");
  assert.equal(explainError("__proto__"), "__proto__");
});

test("directory and detection renderers escape hostile data and never imply verification", async () => {
  const { renderDirectoryRows, renderDetectedRuntimes, renderDetectedAgents } = await import("../../web/src/ecosystem-view.js");
  const evil = '<img src=x onerror=alert(1)>';
  const rows = renderDirectoryRows([{ name: evil, integration: { systemType: evil, keyRequirement: "CUSTOMER_KEY", status: "IMPLEMENTED", statusBasis: evil, blockedOn: "AWAITING_USER_CREDENTIALS", verification: { mockTested: true, realVerified: false } } }]);
  assert.ok(!rows.includes("<img"));
  assert.match(rows, /not verified against the real service/);
  assert.match(rows, /tested with mocks only/);
  const runtimes = renderDetectedRuntimes([{ endpoint: evil, baseUrl: evil, candidates: [evil], modelCount: 1, models: [evil] }]);
  assert.ok(!runtimes.includes("<img"));
  assert.match(runtimes, /identity not verified/);
  assert.match(renderDetectedRuntimes([]), /Nothing was started or installed/);
  const agents = renderDetectedAgents([{ name: evil, installed: true, command: evil, version: evil }]);
  assert.ok(!agents.includes("<img"));
  assert.match(agents, /Running tasks is not available yet/);
});

test("every ecosystem-view export that main.js uses is imported (undefined identifiers only fail at runtime)", async () => {
  const view = await import("../../web/src/ecosystem-view.js");
  const main = readFileSync(new URL("../../web/src/main.js", import.meta.url), "utf8");
  const importLine = main.split("\n").find((line) => line.includes('from "./ecosystem-view.js"')) ?? "";
  const body = main.replace(importLine, "");
  for (const name of Object.keys(view)) {
    const definedLocally = new RegExp(`(?:function|const|let)\\s+${name}\\b`).test(body);
    if (!definedLocally && new RegExp(`\\b${name}\\b`).test(body)) assert.ok(importLine.includes(name), `${name} is used in main.js but not imported`);
  }
});

test("model rows offer a per-model enable/disable control that is escaped and only shown for a known system", () => {
  const evil = '"><img src=x onerror=alert(1)>';
  const model = { modelId: evil, displayName: "m", enabled: false, billingMode: "UNKNOWN", freeTierStatus: "UNKNOWN", cost: { basis: "UNKNOWN", provenance: null, upstreamProviderId: null, officialEvidenceCount: 0, verifiedAt: null, expiresAt: null }, freeRoute: { eligible: false, blockedBy: [] } };
  const withSystem = renderModelRow(model, "sys-1");
  assert.ok(withSystem.includes("Enable model") && withSystem.includes('data-enabled="false"') && !withSystem.includes("<img"));
  assert.ok(renderModelRow({ ...model, enabled: true }, "sys-1").includes("Disable model"));
  assert.ok(!renderModelRow(model).includes("eco-model-toggle"));
});

test("model rows offer hide/show that reflects the stored visibility and is absent without a system", () => {
  const base = { modelId: "m", displayName: "m", enabled: true, billingMode: "FREE", freeTierStatus: "VERIFIED_FREE", cost: { basis: "UNVERIFIED", provenance: null, upstreamProviderId: null, officialEvidenceCount: 0, verifiedAt: null, expiresAt: null }, freeRoute: { eligible: false, blockedBy: [] } };
  const shown = renderModelRow({ ...base, visible: true }, "s1");
  assert.ok(shown.includes("Hide model") && shown.includes('data-visible="true"') && !shown.includes("· hidden"));
  const hidden = renderModelRow({ ...base, visible: false }, "s1");
  assert.ok(hidden.includes("Show model") && hidden.includes('data-visible="false"') && hidden.includes("· hidden"));
  assert.ok(!renderModelRow({ ...base, visible: true }).includes("eco-model-visibility"));
});

test("quota panel escapes values, states that limits are declared, and builds a replacement body", async () => {
  const { renderQuotaPanel, quotaLimitsBody } = await import("../../web/src/ecosystem-view.js");
  const evil = '"><img src=x onerror=alert(1)>';
  const status = { limits: [{ modelKey: evil, metric: "REQUESTS", period: "DAY", limitValue: 10, used: 4, remaining: 6, windowStart: "2026-12-05T00:00:00.000Z", resetsAt: "2026-12-06T00:00:00.000Z", source: "USER_DECLARED" }, { modelKey: null, metric: "TOKENS", period: "MONTH", limitValue: 1000, used: 0, remaining: 1000, windowStart: "2026-12-01T00:00:00.000Z", resetsAt: "2027-01-01T00:00:00.000Z", source: "USER_DECLARED" }], usage: { MINUTE: { requests: 0, tokens: 0 }, DAY: { requests: 4, tokens: 9 }, MONTH: { requests: 4, tokens: 9 } } };
  const html = renderQuotaPanel(status, evil);
  assert.ok(!html.includes("<img") && html.includes("declared by you") && html.includes("4 / 10 (6 left)") && html.includes("4 requests, 9 tokens"));
  assert.deepEqual(quotaLimitsBody(status, { remove: 0 }).limits, [{ metric: "TOKENS", period: "MONTH", limitValue: 1000 }]);
  assert.deepEqual(quotaLimitsBody(status, { add: { metric: "REQUESTS", period: "MINUTE", limitValue: 5 } }).limits.at(-1), { metric: "REQUESTS", period: "MINUTE", limitValue: 5 });
  assert.equal(quotaLimitsBody(status, { add: { metric: "REQUESTS", period: "MINUTE", limitValue: 5 } }).limits[0].modelKey, evil);
});

test("chat rendering escapes model output, formats only code, and shows usage without inventing cost", async () => {
  const { renderMessageText, renderMessage, renderThread, renderConversationList, parseChatModel, renderChatShell } = await import("../../web/src/chat-view.js");
  const evil = '<img src=x onerror=alert(1)><script>alert(1)</script>';
  assert.ok(!renderMessageText(evil).includes("<img") && !renderMessageText(evil).includes("<script"));
  assert.equal(renderMessageText("a `b` c"), "a <code>b</code> c");
  assert.match(renderMessageText("x\n```js\nconst a = '<b>';\n```\ny"), /<pre class="chat-code"><code>const a = &#39;&lt;b&gt;&#39;;<\/code><\/pre>/);
  assert.ok(!renderMessageText("**bold** [l](javascript:alert(1))").includes("<a "), "no links or markup from model text");
  const html = renderMessage({ role: "assistant", content: "hi", providerKey: "gw", modelKey: "m", usage: { inputTokens: 3, outputTokens: 4 }, createdAt: "2026-12-05T00:00:00Z" });
  assert.ok(html.includes("gw/m") && html.includes("tokens in 3 / out 4") && !/cost|\$/i.test(html));
  assert.ok(renderThread([]).includes("free-eligible"));
  const list = renderConversationList([{ id: evil, title: evil, updatedAt: "2026-12-05T00:00:00Z" }], evil);
  assert.ok(!list.includes("<img") && list.includes("aria-current"));
  assert.equal(parseChatModel(""), "auto"); assert.equal(parseChatModel("gw/m1"), "gw/m1");
  for (const bad of ["gw", "/m", "a b/c", "x".repeat(200) + "/m"]) assert.throws(() => parseChatModel(bad));
  assert.ok(/id="chat-form"/.test(renderChatShell()) && /role="log"/.test(renderChatShell()));
});

test("the Chat page is reachable: nav link, route, icon and page registration agree", async () => {
  const { readFileSync } = await import("node:fs");
  const html = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8"); const main = readFileSync(new URL("../../web/src/main.js", import.meta.url), "utf8");
  assert.match(html, /href="#chat" data-page="chat"/); assert.match(main, /const pages = \["dashboard", "chat"/); assert.match(main, /page === "chat"\) void renderChat\(\)/);
  assert.match(readFileSync(new URL("../../web/src/icons.js", import.meta.url), "utf8"), /"chat":/);
});
