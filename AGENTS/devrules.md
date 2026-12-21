# Development rules

Development rules of this package. Unlike `AGENTS/changelog.md` and `AGENTS/documentation.md`, this file is not shared with other AtomForge packages.

## General

- Keep changes focused and consistent with the existing code style. Edit the sources, never generated output.
- Preserve the public API and its behavior unless a breaking change is explicitly requested. A change that may require action from users is breaking: follow `AGENTS/changelog.md` and the *Upgrading chapter* rules in `AGENTS/documentation.md`.
- A change to the public API or its behavior is also a documentation change: update the documentation in the same task, following `AGENTS/documentation.md`.
- Before finishing, run the checks listed below and report what passed or failed.
- Only commit, push, or publish when asked.

## Project

- Source in `src/`: `server/` (handler, context, errors, middleware), `client/` (client, context, response, middleware), `util/`. Tests in `test/`, including compile-time type tests (`test/types.check.ts`). `dist/` is built with `tsc`.
- Test: `bun run test` (builds, type-checks the tests, and runs them under both Node.js and Bun) · Typecheck: `bun run typecheck` · Build: `bun run build`
- Release: `bun run pub <patch|minor|major>` · Verify: `bun run pub-check`
