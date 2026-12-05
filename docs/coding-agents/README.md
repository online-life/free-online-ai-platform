# Coding agents

Status: **detection plus review rules**. Task execution, project assignment, execution history and monitoring are **planned**; nothing launches an agent on a task.

`POST /api/v1/ecosystem/detect/coding-agents` (requires `provider.manage` and CSRF) looks for these commands on PATH: `claude`, `codex`, `opencode`, `goose`, `crush`, `qwen`, `cline`, `cursor-agent` / `cursor`. It reports found or not found. It does not run them, verify their identity or configure them.

Coding clients consume a gateway endpoint; they are not model sources. The endpoints they usually need (`/v1/messages` for Claude Code, `/v1/responses` for Codex) exist but are mock-tested only (see [API](../api/README.md)). Automatic setup of agents, skills and environment variables is not built.

## Review and approval rules (library only)

`apps/api/src/modules/agents/agent-change-review.ts` holds the rules a future task runner must pass before anything is applied. It runs no process and reads no file.

- `classifyCommand(line)` maps a proposed command to the approval categories `DESTRUCTIVE`, `NETWORK`, `CREDENTIAL_ACCESS`, `PRODUCTION`, `DATABASE`, `DEPLOY`, `GIT_PUSH`, `PR_MERGE`, `PUBLISH`, `PRIVILEGE`, `OBFUSCATED` and `WORKSPACE_ESCAPE`. A command it cannot read reliably (substitution, `eval`, piping into a shell, `python -c`, over 8,000 characters) is `OBFUSCATED` and needs approval; an unrecognised command is not treated as proven safe.
- `reviewPatch(diff)` turns a unified diff into a plain-language review: files, added and removed lines, deletions, and flags for paths outside the workspace, credential or git-internal files, CI and container configuration, migrations, dependency files, binary or mode changes, and secret-looking added lines. Secret values are never copied into the review. Diffs over 2 MB are truncated and require approval.
- `decideApproval(categories, approved)` denies by default; an approval must name each category it covers.

The heuristics are pattern based and unit-tested only (`apps/api/test/agent-change-review.test.mjs`); they are a first gate, not a sandbox. The Linux sandbox, a stored approval record, a runner per agent and the console screen do not exist yet.
