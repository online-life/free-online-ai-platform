<p align="center">
  <img src="assets/brand/repository-banner.svg" alt="Free Online AI Platform" width="100%">
</p>

<h1 align="center">Free Online AI Platform</h1>

<p align="center"><strong>One interface for free AI models. Bring your own provider keys, let the platform route and organise the work, and keep everything free by policy.</strong></p>

<p align="center">
  <a href="#run-it-locally">Run locally</a> ·
  <a href="#desktop-app">Desktop app</a> ·
  <a href="#terminal">Terminal</a> ·
  <a href="#brand-icons">Brand icons</a> ·
  <a href="#status">Status</a>
</p>

<p align="center">
  <a href="https://github.com/online-life/free-online-ai-platform/actions/workflows/ci.yml"><img src="https://github.com/online-life/free-online-ai-platform/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-blue.svg" alt="Apache-2.0"></a>
  <img src="https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white" alt="Node.js 22+">
  <img src="https://img.shields.io/badge/Release-Pre--release-orange" alt="Pre-release">
</p>

This file is the only documentation in the repository. If something is not described here, it is not promised.

> **Pre-release.** No stable version, npm package or signed installer is published. Provider connections have been tested against mock upstreams only, never against a real third-party service. See [Status](#status).

## What it is

A self-hosted platform with a single web console (and optional desktop shell and CLI) that:

- takes **your own** API keys or local runtimes (Groq, OpenRouter, Gemini, Ollama, LM Studio, vLLM and many more) and stores the keys encrypted;
- exposes **one unified endpoint** per project (OpenAI-compatible chat, Anthropic-style `/v1/messages`, `/responses`, and an MCP server) so apps and coding agents talk to the platform and never to a provider directly;
- **routes only to offers verified as free.** A free route never silently falls back to a paid one. Paid models exist only in a separate, explicitly enabled "Paid" section (policy decided, not built);
- distributes work across the providers you supplied, enforces per-project quotas, and records an immutable audit log.

It is free software (Apache-2.0) with no subscription. Your only costs are whatever hardware you host on; provider usage stays inside each provider's free tier.

## Architecture

A modular monolith (no microservices):

| Part | Path | Role |
| --- | --- | --- |
| API | `apps/api` | TypeScript, Prisma 6, PostgreSQL with forced row-level security and an append-only audit log. Gateway, free-only router, quota ledger, conversations, MCP server and client, agents. |
| Web console | `apps/web` | Dependency-free JavaScript UI served by `server.mjs` with a strict CSP. |
| Desktop app | `apps/desktop` | Electron app for macOS, Windows and Linux (unsigned, not published). |
| Runtime | `services/ai-runtime` | Sandboxed code-execution runtime (Linux, Bubblewrap). |
| CLI | `packages/cli`, `scripts/free-ai.mjs` | `free-ai chat` and the local launcher. |

Request path: client → project token (`fapt_…`) → API → free-only router → provider adapter (SSRF-guarded HTTP) → your provider or local runtime. Fallback happens at most twice and only before any output has been sent.

## Run it locally

Requirements: Node.js 22+, pnpm 9, and a PostgreSQL 16 database you can reach (local or remote). The launcher does not install PostgreSQL.

```bash
git clone https://github.com/online-life/free-online-ai-platform.git
cd free-online-ai-platform
export DATABASE_URL='postgresql://USER:PASSWORD@127.0.0.1:5432/free_ai'
node scripts/free-ai.mjs setup     # writes a private .env, installs, migrates, builds
node scripts/free-ai.mjs start     # starts API + web in the background
node scripts/free-ai.mjs url       # prints the console address
```

Other commands: `stop`, `restart`, `status`, `logs`, `doctor`, `backup FILE`, `restore FILE`. `./scripts/free-ai` (Linux/macOS) and `scripts\free-ai.cmd` (Windows) are thin wrappers; `pnpm setup|start|stop` also work.

`setup` creates `.env` (mode 600) with a bootstrap token and an encryption master key. **Back both up together with the database.** Provider API keys are never placed in files; add them in the console. Open the console, create the owner with the bootstrap token, add a provider, test it, enable it.

Main variables: `DATABASE_URL`, `BOOTSTRAP_TOKEN`, `SECRETS_MASTER_KEY` (base64 of 32 random bytes), `API_HOST`, `API_PORT`, `WEB_HOST`, `WEB_PORT`, `WEB_ORIGIN`, `API_BASE_URL`, `LOG_LEVEL`. See `.env.example`.

## Desktop app

`apps/desktop` is an Electron shell for **macOS (DMG/ZIP, universal), Windows (NSIS installer and portable) and Linux (AppImage, deb, rpm)**. It starts and stops your local platform, runs diagnostics, opens the workspace in a window, or connects to a platform server you point it at (https, or http on localhost only). It never asks for or stores provider keys.

The app drives the same `free-ai` commands as the terminal. Choose the platform folder once ("Choose platform folder"), then Set up / Start. Set up needs `DATABASE_URL` in the environment or an existing `.env`; if it is missing, the app shows the exact message.

```bash
cd apps/desktop
npm install
npm run dist:linux     # or dist:mac on macOS, dist:win on Windows
```

Installers land in `apps/desktop/release/`. They are **unsigned** (macOS Gatekeeper and Windows SmartScreen will warn) until signing certificates are provided to CI.

## Terminal

Everything the desktop app does also works from a terminal on all three systems, with Node.js 22+ and nothing else:

| Task | macOS / Linux | Windows (PowerShell or cmd) |
| --- | --- | --- |
| Launcher | `./scripts/free-ai <command>` | `scripts\free-ai.cmd <command>` |
| Any OS | `node scripts/free-ai.mjs <command>` | `node scripts\free-ai.mjs <command>` |
| Chat through a running platform | `node packages/cli/bin/free-ai.js chat` | same |

Commands: `setup`, `start`, `stop`, `restart`, `status`, `logs`, `doctor`, `url`, `api-url`, `backup FILE`, `restore FILE` (backup and restore need `bash` and the PostgreSQL client tools; on Windows use Git Bash or WSL). Set `FREE_AI_HOME` to run them from outside the checkout.

No container runtime is used or required anywhere in the platform, the desktop app or the CI.

## Hosting it on a site

The same build can be run on a server behind a TLS reverse proxy: set `WEB_ORIGIN` and `API_BASE_URL` to the public HTTPS origins, use a managed PostgreSQL, and keep `.env` private. **A multi-user hosted service run by the project owners is not built or deployed.** That needs infrastructure, a domain, abuse controls and a privacy/terms policy that do not exist yet.

## Brand icons

Marks for 56 AI models, inference providers, gateways, clouds, local runtimes, media tools and coding agents live in `apps/web/assets/providers/`. They are single-colour SVGs from `@lobehub/icons-static-svg` (MIT), tinted by the page for light and dark themes. Brands without a published mark (SGLang, LiteLLM, Bifrost, OmniRoute, FreeLLMAPI, Jan, LocalAI, llama.cpp) show a neutral mark.

**To add a brand:**

1. Save a small single-colour SVG (`fill="currentColor"`, no scripts or external links) as `apps/web/assets/providers/<id>.svg`.
2. Add one row to `BRAND_ROWS` in `apps/web/src/provider-identity.js`: `[id, display name, category, [aliases]]`. Aliases are lowercase fragments that appear in a connection's name.
3. Restart the web server (or run `pnpm web:build`). The server generates the mask rule for every SVG in that folder, so no CSS edit is needed.

**To add a provider preset** (default base URL, models, cost class), add an entry in `apps/web/src/provider-presets.js`. Logos are trademarks of their owners and identify the service only; they imply no endorsement.

## Security

- Keys are encrypted at rest (versioned master key); responses never return them.
- Row-level security is forced on tenant tables; the audit log is immutable.
- Outbound provider calls pass through an SSRF-guarded client; local endpoints must be loopback.
- Untrusted code runs only in the sandbox runtime, never with host root.
- Project tokens are hashed (PBKDF2-SHA256); MCP servers are https-only with a deny-by-default tool allow-list.

Report vulnerabilities privately through GitHub Security Advisories on this repository.

## Status

| Area | State |
| --- | --- |
| Owner bootstrap, sessions, roles, tenants, projects, audit | Implemented |
| Encrypted provider keys, free-only router, quota ledger | Implemented; mock upstreams only |
| OpenAI-compatible, Anthropic, Gemini, Cohere, Bedrock adapters | Implemented; never run against the real services |
| Unified endpoints, MCP server and client, MCP server registry API | Implemented; no registry screen |
| Chat page with persistent conversations | Implemented; no streaming in the UI, no attachments |
| Local launcher, backup and restore | Implemented and run against a real PostgreSQL |
| Brand icon gallery | Implemented; verified in a browser |
| Desktop app (Linux) | AppImage and deb built and launched here; the packaged CLI runs |
| Desktop app (macOS, Windows) | Configured and built by CI only; never run by the maintainer; unsigned |
| Terminal on macOS, Windows, Linux | CI smoke job on all three; full setup/start verified on Linux only |
| Hosted multi-user service | Not built |
| Image, audio, video generation | Not built |
| Paid section | Policy decided; not built |
| Automated test suite, repository docs | **Removed by owner decision (2026-12-19).** Type checks, build, `prisma validate` and CI migration apply remain. |

## License

Apache-2.0, see `LICENSE` and `NOTICE`.
