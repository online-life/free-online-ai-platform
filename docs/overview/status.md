# What it is, and where it stands

Free Online AI Platform is a self-hosted control plane. You connect model sources you already have access to (your own provider keys, gateways you run, local model servers, access platforms). The platform keeps a free-first policy, records what it routes, and lets agents and workflows work inside isolated projects.

![Capability map](../diagrams/capability-map.svg)

## Feature matrix

| Area | Status | Notes |
| --- | --- | --- |
| Owner bootstrap, sessions, CSRF, roles, tenants, projects | Implemented | One-time bootstrap token; forced first password change |
| Tenant isolation | Implemented | PostgreSQL row-level security on every tenant table; `pnpm acceptance:rls` passed 27 checks as a non-superuser role on PostgreSQL 16 (2026-12-05); migration `0020` closed a gap on six runtime tables. See [migrations](../development/migrations.md) |
| Quota reservation on PostgreSQL | Implemented | `pnpm acceptance:quota` passed 15 checks: 4 processes, limit never exceeded, SIGKILL between reserve and settle reclaimed after a 15-minute expiry, settle/release idempotent (migration `0021`). Reclaim is lazy, with no background sweeper |
| Backup and restore | Partial | A `pg_dump`/`pg_restore` round trip into a second database kept data, 50 forced-RLS tables and all policies; the shipped backup scripts and the Docker volume path were not run, and there is no scheduled backup |
| Encrypted provider keys | Implemented | AES-256-GCM, versioned keyring. A re-encryption tool for existing rows is not built |
| Unified gateway (OpenAI-compatible) | Implemented | Free-only eligibility per model offer. SSE streaming, mock-tested |
| Automatic routing and fallback | Implemented | Selection by route mode; fallback only on retryable errors before output; never to paid |
| Native adapters (Anthropic, Gemini, Cohere, Bedrock) | Implemented | Written from public vendor docs; mock-tested only, not verified against real services. Bedrock has no streaming |
| `/v1/messages`, `/v1/responses` | Implemented | Mock-tested only |
| Provider quota ledger | Implemented | Limits are operator-declared; usage is measured. Migration `0016` not applied to a real DB yet |
| Provider directory (180 entries) with search/filter API | Implemented | Directory only. No entry is verified against its vendor |
| Connection presets | Partial | 19 presets for the generic OpenAI-compatible adapter. A preset is endpoint configuration, not a verified free tier |
| AI Ecosystem screen (add, test, discover, enable, edit, rotate key, disconnect) | Implemented | Verified with mock upstreams only; never run against a real FreeLLMAPI, LiteLLM, etc. |
| Per-model enable/disable and hide/show in AI Ecosystem | Implemented | Rows call the existing model endpoints; hiding changes console visibility only, never routing eligibility; rendering unit-tested, API path covered by `acceptance:ecosystem` (49/49) for enable/disable; hide/show not exercised in a browser |
| Per-model cost class | Implemented | FREE_VERIFIED, FREE_LIMITED, FREE_TRIAL, PAID, LOCAL, SUBSCRIPTION_REQUIRED, UNKNOWN_COST |
| Local runtime detection | Implemented | Loopback probe only; identity is not verified; nothing is started |
| Coding-agent detection | Implemented | Looks on PATH only |
| Routing decision record | Implemented | Stored with each usage record, never contains credentials |
| Agents, workflows, approvals | Partial | Model-only steps. No tool bridge, no autonomous project lifecycle |
| Execution runtime | Partial | Bubblewrap sandbox, Linux only |
| Web console | Partial | Overview, Projects, Providers, AI Ecosystem, Models policy, Settings, admin pages. Several sections show an honest "not available" state |
| Desktop shell | Partial | Electron shell configured; installers not built, unsigned |
| Desktop: bundled CLI and remote-server connection | Implemented | Address validation, private settings file and hardening are unit-tested; the app itself has never been built, installed or run on Windows, macOS or Linux |
| npm CLI package | Not published | `free-ai` runs from the repository today |
| Declared limits and usage view | Implemented | In each AI Ecosystem card; limits are operator-declared, usage is measured here. Provider-reported remaining quota is not read |
| Image generation (OpenAI-compatible) | Implemented | Adapter operation `IMAGE` via `/images/generations`, routed under the free-only policy; mock-tested only; no console screen |
| Audio, transcription and video providers | Planned | |
| MCP server | Implemented | `POST /p/{projectId}/v1/mcp`, one `chat` tool via the free-only router; unit-tested only |
| MCP client library | Implemented | Streamable HTTP (JSON replies only), SSRF-guarded, allow-listed tools, schema-checked arguments, bounded text results; mock-tested |
| MCP server registry API | Implemented | `/api/v1/projects/{id}/mcp-servers` (CRUD, tool discovery, call). https only, no stored credentials, empty allow-list permits nothing, audited; unit-tested with a mock server; migration `0019` not applied to a real DB |
| MCP registry console screen, per-call approvals and authenticated MCP servers | Planned | Users can only manage servers through the API today |
| Coding-agent change review and approval rules | Partial | Library only: command and diff classification, deny-by-default decision; unit-tested; not wired to any runner, store or screen |
| Coding-agent task execution | Planned | Detection exists, execution does not |
| Durable conversations (API) | Implemented | Persisted per user and project; no console, desktop or CLI chat screen yet; migration `0018` not applied to a real DB |
| Project API tokens | Implemented | `fapt_…`, hashed; migration `0017` not applied to a real DB |
| `free-ai chat` (one-shot) | Implemented | Needs `FREE_AI_PROJECT_ID` and `FREE_AI_PROJECT_TOKEN`; tested against a mock server |
| Chat page in the web console (also inside the desktop app) | Implemented | Projects, persistent conversations, model field (`auto` or `provider/model`), stop, delete; rendering is unit-tested; never run against a live API. No streaming, regenerate, attachments or export yet |
| Interactive terminal chat | Planned | `free-ai chat` is one-shot |
| Paid section | Planned | Policy decided: separate opt-in, budget and accounting; never an automatic fallback |
| Signed installers, auto-update | Planned | |

## Principles

- **Free first.** Unknown, trial and paid offers are blocked from the free route. A free route never falls back to paid.
- **No fabricated state.** A connection or model is shown as available only after a real, successful check.
- **No evasion.** The platform does not create accounts, rotate identities or chain gateways to get around quotas or terms.
- **Keys stay server-side.** They are encrypted at rest and never returned to the browser.

See [Architecture](../architecture/README.md) and [Security](../security/README.md).
