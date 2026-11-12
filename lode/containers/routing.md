# Container routing

Container routing runs in the background page as one blocking `webRequest.onBeforeRequest` listener for main-frame requests, `containerRequestHandler` in `src/services/web-req.bg.ts`. No other blocking listener decides routing. The sidebar page has none: it answers one question about panel new-tab containers over IPC.

## The ownership guarantee

A URL that a container's include rule matches loads only in that container. The code keeps this guarantee by failing closed on every `container` route:

- A GET request in the wrong container is cancelled, and the URL reopens in the owner container.
- A non-GET request becomes a held submission. It is never recreated as GET, because that would drop its body.
- If the replacement tab cannot be created, or the request's tab never appears within `D.REQUEST_TAB_WAIT_MS` (1000 ms), the request is cancelled.
- A manual reopen does not exempt a tab from include rules.

Exclude-type routes (`default` and `panel`) fail open. When they cannot be applied, the request proceeds unchanged. They apply only to GET requests. Manual reopen suppresses them for the reopened tabs.

## Route decision

`getContainerRequestRoute(sourceContainerId, url)` decides from the rules alone, with no history:

1. If an include rule of the source container matches, the request stays.
2. Otherwise, if another container's include rule matches, the route is `container` with the first matching rule's container.
3. If the source container has include rules, the unclaimed URL goes to the default container. A container with include rules holds only the URLs its rules match.
4. If an exclude rule of the source container matches, the URL goes to the default container.
5. Otherwise the request stays.

When no rule route applies, `getPanelContainerRoute` may route a new tab to its panel new-tab container (see below). The panel route is skipped when the panel container's own rules would send the URL away again.

`getContainerRequestAction` turns the route into `allow`, `hold`, or `reroute`. A reroute replaces the tab during initial navigation or when the tab is empty. With preserve source enabled, a reroute from a loaded page opens a new tab next to the source instead.

`Tabs.reopenTab` runs through `Utils.GLOBAL_QUEUE`. The handler waits for `Tabs.waitForReady()` first, so replacement tabs do not race the initial `tabs.query` snapshot. A request that the same tab has superseded with a newer main-frame request while it waited is cancelled, not rerouted.

The handler ignores incognito requests, non-main-frame requests, and requests without a tab. Proxy selection is a separate `proxy.onRequest` listener, registered only while some container has a proxy.

## Startup

Firefox persists a blocking listener only when the background page registers it synchronously at top level. Firefox then starts the extension early for matching requests at the next browser startup. `src/bg/background.ts` calls `WebReq.listenToContainerRequestsAtStartup()` before any `await`, on every start. The listener stays registered while routing is inactive and then returns at once.

Configuration loads asynchronously, so the startup listener routes with the stored routing rules from `localStorage`, the only storage the background page can read synchronously. `updateReqHandlers` replaces them with the loaded configuration and rewrites the stored copy. When no rule or panel routing is configured, it removes the stored copy.

Limit: Firefox persists the listener only after the `webRequest` permission is granted, so the first browser restart after granting it is not covered. This statement rests on Firefox documentation, not on a live test.

Reference: Firefox Source Docs, "Event Listeners Persistence", https://firefox-source-docs.mozilla.org/toolkit/components/extensions/webextensions/events.html

## Panel new-tab containers

The sidebar decides the panel container, because only the sidebar knows a tab's panel and whether the tab restores a closed tab or replaces one that routing reopened. Background `panelId` values are refreshed only during snapshot creation (`Tabs.updateBgTabsTreeData`), so the background must not decide from them.

1. When the sidebar handles a new default-container tab, it records `tab.reopenOnFirstRequestInContainer` from `getNewTabPanelContainer` in `src/services/tabs.fg.create.ts`. Restored, attached, and routing-reopened tabs get none.
2. The background asks `takeNewTabContainer` over IPC only for a GET request in the default container, with `newTabCtxReopen` enabled, no rule route, no manual-reopen suppression, and a connected sidebar.
3. `takeNewTabContainer` hands the container over once, and only if the tab's current panel still assigns it. The tab may have moved to another panel, or the panel setting may have changed.

A new tab's first main-frame request spends the question, whatever its method. The background asks again only when the sidebar did not know the tab yet. With the sidebar closed, there is no panel routing.

## Held submissions

A non-GET request to a URL that another container owns stays pending while the background injects a prompt bar into the tab (`src/injections/submission-prompt.ts`, injected at `document_start`). The bar offers three choices:

- Open the URL in the owner container, in a new tab next to the form.
- Send the request from its current container. The original request proceeds unchanged, and its redirects keep the same request id, so they pass too.
- Cancel.

A later main-frame request from the same tab, closing the tab, an error on the held request, or a failure to inject the bar cancels it. The sidebar marks the tab while the request waits.

Each held submission has a random token. The decision message `decideHeldSubmission` and the bar removal both carry it, so a stale bar cannot answer for or remove a newer one.

Known limit: the bar is in a closed shadow root and accepts only clicks with `event.isTrusted`, but its host element lives in the page DOM. A hostile page can restyle the host or draw over it and mislead a real click onto "Send". "Open in owner" and "Cancel" are safe either way.

## Verification limits

The unit tests mock the `browser` API (`tests/env-setup.ts`). They do not show Firefox's listener persistence across a real restart, `tabs.executeScript` scheduling, or how the prompt renders on a hostile page. Check those claims in a live Firefox profile, or against Firefox Source Docs, MDN, or Firefox source. See [../practices.md](../practices.md).
