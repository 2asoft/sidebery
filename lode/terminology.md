# Terminology

Container
: A Firefox contextual identity, addressed by `cookieStoreId`. The default container is `firefox-default` (`D.DEFAULT_CONTAINER_ID`).

Reopen rule
: A string configured on a container in the setup page. A plain string matches as a substring of the URL. `/.../flags` is a `RegExp`; `parseReopenRule` in `src/services/containers.ts` drops the `g` and `y` flags.

Include rule
: A reopen rule that claims URLs for its container (`IncludeRule` in `src/services/web-req.bg.ts`).

Owner container
: The container whose include rule matches a URL. When several containers' include rules match, a request already in one of them stays there; otherwise the first matching rule's container is the owner.

Claimed URL, unclaimed URL
: A URL that some include rule matches, or that no include rule matches.

Exclude rule
: A reopen rule that sends an unclaimed URL out of its container to the default container.

Route
: The decision `getContainerRequestRoute` returns for a URL in a source container: `container` (the owner), `default`, or none. `getPanelContainerRoute` adds `panel`. Only a `container` route enforces the ownership guarantee. `default` and `panel` routes are exclude-type routes.

Request action
: What `getContainerRequestAction` does with a route: `allow`, `reroute` (cancel the request and reopen the URL in the target container), or `hold` (keep a non-GET request pending and ask the user).

Panel new-tab container
: The container a sidebar tabs panel assigns to new tabs (`panel.newTabCtx`). Panel routing applies only with the `newTabCtxReopen` setting enabled.

Preserve source
: The `containerReopenPreserveSource` setting. When a loaded page navigates to a rerouted URL, the URL opens in a new tab next to the source, and the source tab stays.

Initial navigation
: A tab's first load. `initialNavigationPending` stays set until the tab completes a page other than `about:blank` or `about:newtab`. During initial navigation a reroute replaces the tab even with preserve source enabled.

Manual reopen
: The "Reopen in container" action. It marks the new tabs with `preventAutoReopening` and briefly disables routing into the target container (`disableAutoReopening`).

Held submission
: A non-GET main-frame request to a URL another container owns, kept pending while an in-page prompt asks the user. See [containers/routing.md](containers/routing.md#held-submissions).

Stored routing rules
: The raw include and exclude rules and container names that `updateReqHandlers` writes to `localStorage` key `containerRoutingRules`, for use at the next browser startup.
