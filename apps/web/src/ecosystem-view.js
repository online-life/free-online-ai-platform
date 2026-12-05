// Pure renderers for the AI Ecosystem screen. They only turn API read-model
// objects into escaped HTML; they never receive, build or echo credentials.
export const SYSTEM_CHOICES = Object.freeze([
  { id: "freellmapi", label: "FreeLLMAPI", kind: "GATEWAY_SOFTWARE" },
  { id: "litellm", label: "LiteLLM", kind: "GATEWAY_SOFTWARE" },
  { id: "omniroute", label: "OmniRoute", kind: "GATEWAY_SOFTWARE" },
  { id: "bifrost", label: "Bifrost", kind: "GATEWAY_SOFTWARE" },
  { id: "ollama", label: "Ollama", kind: "LOCAL_RUNTIME" },
  { id: "lm-studio", label: "LM Studio", kind: "LOCAL_RUNTIME" },
  { id: "vllm", label: "vLLM", kind: "LOCAL_RUNTIME" },
  { id: "sglang", label: "SGLang", kind: "LOCAL_RUNTIME" },
  { id: "llama-cpp", label: "llama.cpp", kind: "LOCAL_RUNTIME" },
  { id: "localai", label: "LocalAI", kind: "LOCAL_RUNTIME" },
  { id: "jan", label: "Jan", kind: "LOCAL_RUNTIME" },
  { id: "koboldcpp", label: "KoboldCpp", kind: "LOCAL_RUNTIME" },
  { id: "text-generation-inference", label: "Text Generation Inference", kind: "LOCAL_RUNTIME" },
]);

const KIND_LABELS = {
  GATEWAY_SOFTWARE: "Gateway software (routes to upstream providers)",
  LOCAL_RUNTIME: "Local runtime (runs on your hardware)",
  REMOTE_PROVIDER: "Remote provider endpoint",
  UNCLASSIFIED: "Unclassified local server",
};

const STATE_LABELS = {
  NEVER_TESTED: "Not tested yet",
  VERIFIED: "Verified (check passed within 5 minutes)",
  STALE: "Last check passed, but is older than 5 minutes",
  FAILED: "Last check failed",
};

const BASIS_LABELS = {
  VERIFIED_EVIDENCE: "Official evidence on file",
  EVIDENCE_EXPIRED: "Evidence expired",
  UNVERIFIED: "Unverified",
};

const BLOCK_LABELS = {
  CONNECTION_NOT_VERIFIED: "Connection has no fresh successful check",
  PROVIDER_DISABLED: "Connection is disabled",
  MODEL_NOT_ENABLED: "Model is not enabled",
  PRIVACY_NOT_APPROVED: "Privacy not approved",
  SELF_HOSTED_CLAIM_NOT_ALLOWED_FOR_THIS_SYSTEM: "A gateway cannot claim self-hosted compute",
  QUOTA_ENFORCEMENT_UNAVAILABLE: "Limited-free quota cannot be enforced yet",
  COST_NOT_VERIFIED_FREE: "Cost not verified as free",
  COST_EVIDENCE_EXPIRED: "Cost evidence expired",
  COST_EVIDENCE_MISSING: "No cost evidence on file",
};

const ASSUMPTION_LABELS = {
  LOCAL_SERVER_FLAVOR_UNDECLARED: "Software behind this local URL is not declared, so self-hosted claims are refused.",
  USAGE_ENDPOINT_OPTIONAL_PROBED_ON_REQUEST: "Usage counters are probed on request and may be unsupported.",
};

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

export function label(map, code) {
  return Object.hasOwn(map, code) ? map[code] : code;
}

export function formatTime(iso) {
  if (!iso) return "never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "unknown" : date.toLocaleString("en");
}

export function connectionLine(system) {
  const { state, checkedAt, latencyMs, errorCode } = system.connection;
  const parts = [label(STATE_LABELS, state)];
  if (checkedAt) parts.push(`last check ${formatTime(checkedAt)}${latencyMs != null ? ` (${latencyMs} ms)` : ""}`);
  if (errorCode) parts.push(`error ${errorCode}`);
  return parts.join(" · ");
}

export function systemChoiceOptions() {
  const group = (kind, title) => `<optgroup label="${escapeHtml(title)}">${SYSTEM_CHOICES.filter((item) => item.kind === kind).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.label)}</option>`).join("")}</optgroup>`;
  return `${group("GATEWAY_SOFTWARE", "Gateway software")}${group("LOCAL_RUNTIME", "Local runtimes")}`;
}

export function renderSystemCard(system) {
  const id = escapeHtml(system.id);
  const identityNote = system.identity.basis === "DECLARED" ? "Type declared by you; the platform does not verify what runs behind the URL."
    : system.identity.basis === "LEGACY_PRESET_KEY" ? "Type inferred from a legacy preset key; not verified."
      : "No system type declared.";
  const assumptions = system.assumptions.map((code) => `<li>${escapeHtml(label(ASSUMPTION_LABELS, code))}</li>`).join("");
  return `<article class="provider-card ecosystem-card" data-system-id="${id}">
    <div class="provider-heading">
      <div class="task-row provider-title-row"><span class="task-marker">${system.enabled ? "●" : "○"}</span><span><strong>${escapeHtml(system.name)}</strong><small>${escapeHtml(system.flavorLabel || "Undeclared")} · ${escapeHtml(label(KIND_LABELS, system.systemKind))}</small></span></div>
      <div class="provider-actions">
        <button class="text-button eco-test" data-id="${id}">Test connection</button>
        <button class="text-button eco-toggle" data-id="${id}" data-enabled="${system.enabled}">${system.enabled ? "Disable" : "Enable"}</button>
        <button class="text-button eco-disconnect" data-id="${id}">Disconnect</button>
      </div>
    </div>
    <p class="provider-health eco-state eco-state-${escapeHtml(system.connection.state.toLowerCase())}">${escapeHtml(connectionLine(system))}</p>
    <p class="provider-health">${escapeHtml(system.baseUrl)} · credential: ${system.hasCredential ? "stored encrypted (never shown)" : "none"}</p>
    <p class="provider-health">${escapeHtml(identityNote)}</p>
    <p class="provider-health">Models: ${escapeHtml(system.discovery.modelCount)} discovered, ${escapeHtml(system.cost.enabled)} enabled, ${escapeHtml(system.cost.freeRouteEligible)} eligible for the free route, ${escapeHtml(system.cost.unverified)} without verified cost. Last discovery: ${escapeHtml(formatTime(system.discovery.lastModelSync))}</p>
    ${assumptions ? `<ul class="provider-health eco-assumptions">${assumptions}</ul>` : ""}
    <p class="provider-error hidden" id="eco-error-${id}" role="alert"></p>
    <details><summary>Edit connection</summary>
      <form class="provider-create-form provider-edit-form eco-edit-form" data-id="${id}" data-flavor="${escapeHtml(system.flavor || "")}">
        <label>Display name<input name="name" required minlength="2" value="${escapeHtml(system.name)}"/></label>
        <label>Endpoint URL<input name="baseUrl" type="url" required value="${escapeHtml(system.baseUrl)}"/></label>
        <label>System type<select name="flavor"><option value="">Unchanged / undeclared</option>${systemChoiceOptions()}</select></label>
        <label>Replace connection key<input name="apiKey" type="password" autocomplete="new-password" placeholder="Leave blank to keep the stored key"/></label>
        <small>Saving settings disables the connection and clears its health until you test it again. Changing the system type replaces this connection's declared metadata.</small>
        <button class="primary-button" type="submit">Save settings</button>
      </form>
    </details>
    <details class="eco-models" data-id="${id}"><summary>Models and cost source</summary><div class="provider-model-list" id="eco-models-${id}"><button class="text-button eco-load-models" data-id="${id}">Load models</button></div></details>
    <details class="eco-quota" data-id="${id}"><summary>Declared limits and measured usage</summary><div id="eco-quota-${id}"><button class="text-button eco-load-quota" data-id="${id}">Load limits</button></div></details>
  </article>`;
}

export function renderModelRow(model, systemId) {
  const blockers = model.freeRoute.blockedBy.map((code) => `<li>${escapeHtml(label(BLOCK_LABELS, code))}</li>`).join("");
  const cost = model.cost;
  const detail = [
    `cost source: ${label(BASIS_LABELS, cost.basis)}`,
    cost.provenance ? `via ${cost.provenance}` : null,
    cost.upstreamProviderId ? `upstream ${cost.upstreamProviderId}` : null,
    `${cost.officialEvidenceCount} official evidence item(s)`,
    cost.verifiedAt ? `verified ${formatTime(cost.verifiedAt)}` : null,
    cost.expiresAt ? `expires ${formatTime(cost.expiresAt)}` : null,
  ].filter(Boolean).join(" · ");
  return `<article class="provider-model eco-model"><div><strong>${escapeHtml(model.displayName)}</strong><small>Cost class: ${escapeHtml(model.costClass || "UNKNOWN_COST")}</small><small>${escapeHtml(model.modelId)} · ${escapeHtml(model.billingMode)} · ${escapeHtml(model.freeTierStatus)} · ${model.enabled ? "enabled" : "not enabled"}${model.visible === false ? " · hidden" : ""}</small><small>${escapeHtml(detail)}</small><small>${model.freeRoute.eligible ? "Eligible for the free route" : "Blocked from the free route:"}</small>${blockers ? `<ul class="eco-blockers">${blockers}</ul>` : ""}${systemId ? `<small class="eco-model-error" role="status"></small>` : ""}</div>${systemId ? `<button class="text-button eco-model-toggle" data-system="${escapeHtml(systemId)}" data-model="${escapeHtml(model.modelId)}" data-enabled="${model.enabled ? "true" : "false"}">${model.enabled ? "Disable model" : "Enable model"}</button><button class="text-button eco-model-visibility" data-system="${escapeHtml(systemId)}" data-model="${escapeHtml(model.modelId)}" data-visible="${model.visible === false ? "false" : "true"}">${model.visible === false ? "Show model" : "Hide model"}</button>` : ""}</article>`;
}

export function renderModelList(models, systemId) {
  return models.length ? models.map((model) => renderModelRow(model, systemId)).join("") : "<p>No models discovered. Run a connection test to discover them.</p>";
}

const ERROR_LABELS = {
  CUSTOM_PROVIDERS_DISABLED: "Custom connections are turned off in the platform policy. A platform owner can enable them under Models.",
  LOCAL_MODELS_DISABLED: "Local endpoints are turned off in the platform policy. A platform owner can enable them under Models.",
  PROVIDER_HEALTH_CHECK_REQUIRED: "Enabling needs a successful connection test within the last 5 minutes. Run Test connection first.",
  LOCAL_PROVIDER_CONNECTOR_REQUIRED: "This address is local, so it must be added as a local runtime or gateway.",
  LOCAL_PROVIDER_ENDPOINT_REQUIRED: "A local connection must point to localhost or the Docker host.",
  PROVIDER_NOT_FOUND: "This connection no longer exists.",
};

export function explainError(message) {
  return Object.hasOwn(ERROR_LABELS, message) ? ERROR_LABELS[message] : message;
}

const KEY_LABELS = { NO_KEY_POSSIBLE: "May need no key (local)", CUSTOMER_KEY: "Your own key/account", DEPENDS_ON_UPSTREAM: "Depends on the upstreams you attach", NOT_APPLICABLE: "Not a model source", UNKNOWN: "Unknown" };
const BLOCK_ON_LABELS = { AWAITING_USER_CREDENTIALS: "Waiting for your credentials", AWAITING_RUNTIME_APPROVAL: "Needs the software running / your approval", ADAPTER_NOT_IMPLEMENTED: "No adapter yet", IDENTITY_RESEARCH_REQUIRED: "Identity needs research" };

export function renderDirectoryRows(items) {
  if (!items.length) return "<p>No directory entries match.</p>";
  return `<div class="model-table">${items.map((entry) => {
    const i = entry.integration;
    return `<article class="model-row eco-directory-row"><strong>${escapeHtml(entry.name)}</strong><span>${escapeHtml(i.systemType)} · ${escapeHtml(label(KEY_LABELS, i.keyRequirement))}</span><small>Integration: ${escapeHtml(i.status)}${i.verification.mockTested ? " (tested with mocks only)" : ""} · not verified against the real service</small><small>${escapeHtml(i.statusBasis)}</small>${i.blockedOn ? `<small>${escapeHtml(label(BLOCK_ON_LABELS, i.blockedOn))}</small>` : ""}</article>`;
  }).join("")}</div>`;
}

export function renderDetectedRuntimes(items) {
  if (!items.length) return "<p>No local model server answered on the API host's loopback ports. Nothing was started or installed.</p>";
  return items.map((item) => `<article class="provider-model"><div><strong>${escapeHtml(item.endpoint)}</strong><small>Possible: ${escapeHtml(item.candidates.join(", "))} (identity not verified; you declare the type)</small><small>${escapeHtml(item.modelCount)} model(s)${item.models.length ? `: ${escapeHtml(item.models.slice(0, 5).join(", "))}` : ""}</small></div><button class="text-button eco-use-detected" data-base-url="${escapeHtml(item.baseUrl)}" data-flavor="${escapeHtml(item.candidates.length === 1 ? item.candidates[0] : "")}">Use in the form</button></article>`).join("");
}

export function renderDetectedAgents(items) {
  return items.map((item) => `<article class="provider-model"><div><strong>${escapeHtml(item.name)}</strong><small>${item.installed ? `Found on the API host PATH as "${escapeHtml(item.command)}"` : "Not found on the API host PATH"}${item.version ? ` · ${escapeHtml(item.version)}` : ""}</small><small>Authentication and headless support unknown. Running tasks is not available yet.</small></div></article>`).join("");
}

const QUOTA_PERIOD_LABELS = Object.freeze({ MINUTE: "per minute", DAY: "per day", MONTH: "per month" });
const QUOTA_METRIC_LABELS = Object.freeze({ REQUESTS: "requests", TOKENS: "tokens" });

/** Limits are what the operator declared, not vendor-verified; usage is what this platform measured. */
export function renderQuotaPanel(status, systemId) {
  const id = escapeHtml(systemId);
  const rows = status.limits.map((limit, index) => `<tr><td>${limit.modelKey ? escapeHtml(limit.modelKey) : "all models"}</td><td>${escapeHtml(label(QUOTA_METRIC_LABELS, limit.metric))} ${escapeHtml(label(QUOTA_PERIOD_LABELS, limit.period))}</td><td>${Number(limit.used)} / ${Number(limit.limitValue)} (${Number(limit.remaining)} left)</td><td>resets ${escapeHtml(formatTime(limit.resetsAt))}</td><td><button class="text-button eco-quota-remove" data-id="${id}" data-index="${index}">Remove</button></td></tr>`).join("");
  const usage = ["MINUTE", "DAY", "MONTH"].map((period) => `${escapeHtml(label(QUOTA_PERIOD_LABELS, period))}: ${Number(status.usage[period]?.requests ?? 0)} requests, ${Number(status.usage[period]?.tokens ?? 0)} tokens`).join(" · ");
  return `<p><small>Limits are declared by you, not verified with the provider. Usage is measured by this platform only. A request over a limit is refused before it is sent.</small></p>
    <p><small>Measured: ${usage}</small></p>
    ${rows ? `<table class="eco-quota-table"><tbody>${rows}</tbody></table>` : "<p>No limits declared.</p>"}
    <form class="eco-quota-form" data-id="${id}"><label>Metric<select name="metric"><option value="REQUESTS">requests</option><option value="TOKENS">tokens</option></select></label><label>Period<select name="period"><option value="MINUTE">per minute</option><option value="DAY" selected>per day</option><option value="MONTH">per month</option></select></label><label>Limit<input name="limitValue" type="number" min="1" step="1" required/></label><label>Model (optional)<input name="modelKey" maxlength="200" placeholder="all models"/></label><button class="primary-button" type="submit">Add limit</button></form>
    <small class="eco-quota-error" role="status"></small>`;
}

/** The PUT body that replaces the declared limits after adding or removing one row. */
export function quotaLimitsBody(status, change) {
  const limits = status.limits.map((l) => ({ metric: l.metric, period: l.period, limitValue: l.limitValue, ...(l.modelKey ? { modelKey: l.modelKey } : {}) }));
  if (change.remove !== undefined) limits.splice(change.remove, 1);
  if (change.add) limits.push(change.add);
  return { limits };
}
