// Provider and model brand marks.
//
// HOW TO ADD A BRAND
//   1. Put a single-colour SVG at apps/web/assets/providers/<id>.svg that uses fill="currentColor"
//      (the page colours it for dark and light themes). Keep it small (under ~10 KB), no scripts, no external links.
//   2. Add one row to BRANDS below: [id, display name, category, [aliases]]. `id` is the file name without .svg.
//      Aliases are lowercase fragments that appear in a connection's key or display name (for example "lm-studio").
//   3. Restart the web server (the server generates one mask rule per SVG, so no CSS edit); the mark appears wherever a provider or model is shown. A name with no match gets a
//      neutral letter mark, so a missing icon never breaks the page.
// Marks are the property of their owners and are used only to identify the service they name, which does not imply
// endorsement. The shipped SVGs come from @lobehub/icons-static-svg (MIT); see NOTICE.
// category: model | inference | gateway | cloud | local | media | agent
const BRAND_ROWS = [
  ["openai", "OpenAI", "model", []],
  ["anthropic", "Anthropic", "model", []],
  ["claude", "Claude", "model", []],
  ["gemini", "Google Gemini", "model", ["google-ai-studio", "google ai studio", "gemini"]],
  ["google", "Google", "model", []],
  ["mistral", "Mistral AI", "model", []],
  ["deepseek", "DeepSeek", "model", []],
  ["qwen", "Qwen", "model", ["alibaba"]],
  ["meta", "Meta Llama", "model", ["llama"]],
  ["xai", "xAI Grok", "model", ["grok", "xai-grok"]],
  ["cohere", "Cohere", "model", []],
  ["zhipu", "Zhipu GLM", "model", ["glm"]],
  ["moonshot", "Moonshot Kimi", "model", ["kimi"]],
  ["minimax", "MiniMax", "model", []],
  ["ai21", "AI21 Labs", "model", []],
  ["ibm", "IBM Granite", "model", ["granite"]],
  ["baidu", "Baidu ERNIE", "model", ["ernie"]],
  ["bytedance", "ByteDance Doubao", "model", ["doubao"]],
  ["microsoft", "Microsoft", "model", ["phi"]],
  ["perplexity", "Perplexity", "model", []],
  ["groq", "Groq", "inference", []],
  ["cerebras", "Cerebras", "inference", []],
  ["together", "Together AI", "inference", []],
  ["fireworks", "Fireworks AI", "inference", []],
  ["deepinfra", "DeepInfra", "inference", []],
  ["sambanova", "SambaNova", "inference", []],
  ["hyperbolic", "Hyperbolic", "inference", []],
  ["novita", "Novita AI", "inference", []],
  ["nvidia", "NVIDIA NIM", "inference", ["nim"]],
  ["huggingface", "Hugging Face", "inference", ["hugging-face"]],
  ["replicate", "Replicate", "inference", []],
  ["cloudflare", "Cloudflare Workers AI", "inference", ["workers-ai"]],
  ["openrouter", "OpenRouter", "gateway", []],
  ["aws", "Amazon Bedrock", "cloud", ["bedrock", "amazon"]],
  ["azure", "Azure AI", "cloud", []],
  ["googlecloud", "Google Cloud Vertex AI", "cloud", ["vertex"]],
  ["ollama", "Ollama", "local", []],
  ["lmstudio", "LM Studio", "local", ["lm-studio"]],
  ["vllm", "vLLM", "local", []],
  ["openwebui", "Open WebUI", "local", ["open-webui"]],
  ["stability", "Stability AI", "media", []],
  ["flux", "Black Forest Labs FLUX", "media", []],
  ["midjourney", "Midjourney", "media", []],
  ["runway", "Runway", "media", []],
  ["elevenlabs", "ElevenLabs", "media", []],
  ["suno", "Suno", "media", []],
  ["claudecode", "Claude Code", "agent", ["claude-code"]],
  ["codex", "Codex CLI", "agent", ["codex-cli"]],
  ["cline", "Cline", "agent", []],
  ["cursor", "Cursor", "agent", []],
  ["goose", "Goose", "agent", []],
  ["opencode", "OpenCode", "agent", []],
  ["roocode", "Roo Code", "agent", ["roo-code"]],
  ["windsurf", "Windsurf", "agent", []],
  ["geminicli", "Gemini CLI", "agent", ["gemini-cli"]],
  ["copilot", "GitHub Copilot", "agent", ["github-copilot"]]
];

export const brands = Object.freeze(BRAND_ROWS.map(([id, name, category, aliases]) => Object.freeze({ id, name, category, aliases: Object.freeze(aliases), icon: `/assets/providers/${id}.svg` })));

/** Longest matching brand id or alias inside a key or display name; null when none matches. */
export function resolveBrand(text) {
  const haystack = String(text ?? "").toLowerCase().replace(/[\s_]+/g, "-");
  if (!haystack) return null;
  let best = null; let bestLength = 0;
  for (const brand of brands) {
    for (const token of [brand.id, ...brand.aliases]) {
      if (token.length > bestLength && haystack.includes(token)) { best = brand; bestLength = token.length; }
    }
  }
  return best;
}

// Only connector types that exist in the API registry are listed here. These
// are neutral type marks, not provider logos or claims of native integrations.
export const providerIdentityRegistry = Object.freeze({
  OPENAI_COMPATIBLE: Object.freeze({ id: "OPENAI_COMPATIBLE", name: "OpenAI-compatible API", integrationType: "Compatible endpoint", verification: "Connector type" }),
  LOCAL_OPENAI_COMPATIBLE: Object.freeze({ id: "LOCAL_OPENAI_COMPATIBLE", name: "Local OpenAI-compatible server", integrationType: "Self-hosted connector", verification: "Connector type" }),
});

export function providerIdentity(type) {
  return providerIdentityRegistry[type] ?? Object.freeze({ id: "UNKNOWN", name: "Unverified provider", integrationType: "Unknown connection", verification: "Unverified" });
}

export function providerMark(type, label, hint) {
  const identity = providerIdentity(type);
  const brand = resolveBrand(hint ?? label);
  if (brand) return `<span class="provider-identity-mark brand-mark" role="img" aria-label="${escapeAttribute(label || brand.name)}" title="${escapeAttribute(brand.name)}"><span class="brand-icon" data-brand="${escapeAttribute(brand.id)}"></span></span>`;
  return `<span class="provider-identity-mark" role="img" aria-label="${escapeAttribute(label || identity.name)}" title="${escapeAttribute(identity.name)}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="8.5"></circle><path d="M3.8 12h16.4M12 3.5c2.2 2.3 3.3 5.1 3.3 8.5s-1.1 6.2-3.3 8.5c-2.2-2.3-3.3-5.1-3.3-8.5s1.1-6.2 3.3-8.5Z"></path></svg></span>`;
}

function escapeAttribute(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
}
