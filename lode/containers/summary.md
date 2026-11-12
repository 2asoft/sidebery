# Containers

Sidebery reopens tabs in other Firefox containers by per-container reopen rules and by panel new-tab containers. The fork's changes in this checkout are all in this area.

| File                     | Content                                                                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| [routing.md](routing.md) | The ownership guarantee, route decision order, startup listener, panel handoff, held submissions, and limits |

Source map:

| Path                                  | Responsibility                                                            |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `src/services/web-req.bg.ts`          | Blocking listener, route decision, held submissions, stored routing rules |
| `src/bg/background.ts`                | Synchronous startup registration of the listener                          |
| `src/services/containers.ts`          | `parseReopenRule`                                                         |
| `src/services/tabs.fg.create.ts`      | Panel new-tab container decision and `takeNewTabContainer`, manual reopen |
| `src/services/tabs.bg.ts`             | `reopenTab`, initial navigation state, `waitForReady`                     |
| `src/injections/submission-prompt.ts` | In-page prompt for held submissions                                       |
| `src/utils.ts`                        | `AsyncQueue` and `GLOBAL_QUEUE`, which serialize reroutes                 |
