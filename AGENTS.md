# memux

memux keeps global and per-project memories in local Markdown and connects them to agent CLIs. The CLI has no daemon or model API dependency. See `README.md` for the public interface; when available, the local `Docs/` directory contains the project specifications.

- Use strict TypeScript ESM and kebab-case filenames. Keep host-specific behavior in adapters.
- Read and validate host configurations before any mutation. Back up files before applying changes, use atomic writes, and preserve the original bytes for eject.
- Test real filesystem interactions under `.work/`. Never use the developer’s live agent configuration in automated tests.
- After each small fix or feature, exercise the affected public command in the real operating environment. For shared memory changes, use isolated storage and a real host session. Ask the same question with the startup hook disabled and enabled, verify the host reads the expected topic and answers from it, and record the result in project memory. Repeat the affected workflow after fixing a platform-specific failure.
- Before release run `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`, and `npm pack --dry-run`.
- Use Conventional Commits. Keep private specifications, backups, logs, and credentials out of Git.
