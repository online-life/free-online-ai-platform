## What and why

<!-- One or two sentences. Link the issue. -->

## Checks run

- [ ] `pnpm typecheck`
- [ ] `pnpm api:build` and `pnpm web:build`
- [ ] `pnpm prisma:validate` (with `DATABASE_URL` set), if the schema changed
- [ ] Tried on macOS / Windows / Linux, or the change is OS-independent

## Safety

- [ ] No secrets, tokens or private configuration added
- [ ] No Docker dependency added
- [ ] A free route cannot fall back to a paid one
- [ ] No new privileged or destructive behaviour without approval
- [ ] `README.md` updated if behaviour or setup changed
