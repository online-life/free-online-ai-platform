# Free Online AI Platform Engineering Instructions

## Project Identity

Free Online AI Platform is a general-purpose AI platform.
It is not tied to one programming language, project, industry,
database, model provider, or execution environment.

## Non-Negotiable Rules

1. Read the README and the relevant source before editing. The README is the only documentation file.
2. Never change project scope without explicit authorization.
3. Never invent completed work, test results, or capabilities.
4. Never delete existing functionality without approval.
5. Never expose secrets, tokens, passwords, or API keys.
6. Never execute untrusted code with host root privileges.
7. Never allow agents to bypass permissions or user instructions.
8. Never connect agents directly to model providers.
9. All provider communication must pass through the approved gateway.
10. Paid models and paid services are never part of the default or free-first route. They may be used only through a separate, explicitly enabled "Paid" section with its own opt-in, budget, agents and accounting (owner decision 2026-12-05). A free route must never silently fall back to paid.
11. Verify current pricing and licensing before enabling any service.
12. Every component needs technical specifications and explicit acceptance criteria.
13. Run the available build, type, dependency and security validations after each implementation task. The owner removed all repository documentation, Docker files and test suites (2026-12-19); `README.md` is the only documentation. Do not re-add tests or docs without owner approval; report which checks are unavailable.
14. Report failures honestly.
15. Record incomplete work and unresolved risks.
16. Keep project contexts and files isolated.
17. Do not introduce microservices without an approved architectural decision.
18. Do not download model weights or activate providers without approval.

## Required Workflow

1. Inspect the requested scope.
2. Read the relevant source and README sections.
3. Identify dependencies.
4. Propose the smallest safe implementation plan.
5. Implement only the approved scope.
6. Run build, type, dependency, and security checks.
7. Review changed files.
8. Report exact results.

## Required Completion Report

- Objective.
- Files inspected.
- Files created or modified.
- Implementation details.
- Commands executed.
- Validation commands executed.
- Validation results and any checks not available.
- Security considerations.
- Known limitations.
- Remaining work.

A task is not complete merely because code was written.
It is complete only after its acceptance criteria pass.

## Engineering Standards
Keep the modular monolith; do not introduce microservices without an approved architectural decision.
Do not download models, activate providers, or start services without explicit approval.
