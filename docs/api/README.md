# API

Base URL: the API origin (default `http://127.0.0.1:3000`). The machine-readable description is served at `GET /api/v1/openapi.json` and is the authoritative route list; this page is a map.

Conventions: JSON bodies; session cookie or bearer token; state-changing requests need the CSRF token from `GET /api/v1/auth/csrf` in the `x-csrf-token` header. Errors are `{ "message": ... }` with an HTTP status. Secrets are never returned.

| Group | Routes |
| --- | --- |
| Health | `GET /health`, `GET /api/v1/health` |
| Auth | `/api/v1/auth/` `bootstrap/status`, `bootstrap`, `csrf`, `login`, `logout`, `me`, `password`, `register` |
| Admin | `/api/v1/admin/` `users`, `roles`, `sessions`, `public-site` |
| Catalog | `GET /api/v1/catalog/providers` (filters: `q`, `accessModel`, `category`, `systemType`, `integrationStatus`, `keyRequirement`) |
| Ecosystem | `/api/v1/ecosystem/systems`, `/systems/{systemId}`, `POST /detect/local-runtimes`, `POST /detect/coding-agents` |
| Providers | `/api/v1/providers`, `/providers/{providerId}/models`, `/providers/{providerId}/usage` |
| Models and policy | `/api/v1/models`, `POST /models/route-preview`, `/model-policies`, `/platform/model-policies` |
| Projects | `/api/v1/projects`, `/projects/{projectId}`, `/tasks`, `/specialist`, `POST /ai/execute`, agent memory |
| Agents | `/api/v1/agents`, `/agents/select`, `/agents/{agentId}/versions`, `/evaluations` |
| Workflows | `/projects/{projectId}/workflows`, `/workflow-runs`, approvals, resume, activate |
| Runtime | `/api/v1/runtime/` `devices`, `enroll`, `heartbeat`, `jobs`, `logs`, `pairings`, `workspaces` |
| Public site | `GET /api/v1/public/site` |

Compatibility endpoints under a project: `POST /p/{projectId}/v1/messages` (Anthropic style, `x-api-key` accepted) and `POST /p/{projectId}/v1/responses`, both with optional SSE streaming. MCP server: `POST /p/{projectId}/v1/mcp` (see [MCP](../mcp/README.md)). Quota: `GET/PUT /api/v1/providers/{providerId}/quota`. All are mock-tested only. Conversations: `GET/POST /api/v1/projects/{projectId}/conversations`, `GET/DELETE …/conversations/{id}`, `POST …/conversations/{id}/messages` (permission `execution.submit`; visible only to their creator; each turn goes through the free-only router with a bounded history window; migration `0018` applied on a test database, the HTTP endpoints not exercised against it). Project API tokens: `GET/POST /api/v1/projects/{projectId}/api-tokens` and `DELETE …/api-tokens/{tokenId}` (permission `platform.manage`). A token (`fapt_…`) is shown once, stored only as a PBKDF2-SHA256 hash (210,000 iterations, about 35 ms of CPU per check on the thread pool, measured on the build host; every compat request pays it), expires optionally, and authenticates only `/p/{projectId}/v1/*` for its own project, acting with its creator's permissions. Migrations `0017`–`0021` have been applied to a real PostgreSQL 16 test database (see [migrations](../development/migrations.md)).
