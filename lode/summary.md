# Summary

This checkout is a fork of Sidebery, a Firefox WebExtension that shows tabs and bookmarks in the sidebar. Upstream is `mbnuqw/sidebery`, branch `v5`, at remote `upstream`. The owned fork is remote `origin`.

The fork is a stack of commits on branch `v5` above `upstream/v5`. Every fork commit except the Lode commit serves container routing: Sidebery's reopening of a tab in another Firefox container when its URL matches a container's include or exclude rules. The fork's goal is one guarantee:

> A top-level URL that a container's include rule matches loads only in that container.

[containers/routing.md](containers/routing.md) describes how the code keeps that guarantee and where it stops.

## Boundaries

- Upstream code outside container routing is upstream's. The fork changes it only where routing needs it, such as `AsyncQueue` in `src/utils.ts` and tab state in `src/services/tabs.*.ts`.
- The `lode/` directory belongs to the fork's changes and goes with them, including in upstream pull requests. See [practices.md](practices.md).
- `docs/wiki/` and `docs/AMO/` are upstream's end-user documentation and AMO listing. They do not describe fork behavior.
