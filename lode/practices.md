# Practices

## Fork commit stack

- Branch `v5` carries the fork as commits above `upstream/v5`. Rebase the stack onto `upstream/v5` to take upstream changes.
- Each commit has one purpose and its own tests. Commit messages follow Conventional Commits with a scope, such as `fix(containers): ...`. The body explains the defect or need, the mechanism, and the limits.
- Fold a repair of a fork commit into that commit with `git commit --fixup=<sha>` and an autosquash rebase, so the stack stays one commit per change.
- Update `lode/` in the commit that changes the behavior it describes. `lode/` changes stay in the fork's history and in upstream pull requests.
- `origin/v5` can lag behind the local stack.

## Verification

- `npm test` runs Vitest in jsdom with the mocked `browser` API from `tests/env-setup.ts` and `tests/ipc-setup.ts`.
- `npm run lint` runs ESLint and `vue-tsc --noemit`. `npm run lint.types` runs only the type check.
- `npm run dev` builds into `addon/`, and `npm run dev.run` starts Firefox with it through web-ext.

Unit tests prove routing logic. They do not prove Firefox event ordering, listener persistence across a real restart, or script-injection timing. Base claims about those on Firefox Source Docs, MDN, or Firefox source, and on a live Firefox run when the claim matters. Report which evidence a claim rests on.

## Regression scenarios for container routing

A routing change needs tests for the transitions below, beyond the pure route helpers. Each has a regression test today in `src/services/web-req.bg.test.ts`, `src/services/tabs.fg.create.test.ts`, `src/services/containers.test.ts`, or `src/utils.test.ts`.

- The same URL requested repeatedly with a regexp rule; rules carry no state between matches.
- Overlapping include rules of several containers.
- A non-GET request to an owned URL, a later request from the same tab while it is held, and a late removal aimed at an older prompt.
- A failed replacement-tab creation, and a request whose tab never appears.
- A rejected task in `GLOBAL_QUEUE`.
- A restored closed tab, and a tab that routing itself reopened.
- Navigation in a tab after a manual reopen.
- A startup request routed with stored routing rules, and with none stored.
- A new tab moved to another panel, or its panel setting changed, before its first request.
