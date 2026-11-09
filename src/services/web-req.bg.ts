import type { BgTab, IPCheckResult } from 'src/types'
import type { SubmissionPromptData } from 'src/injections/submission-prompt'
import * as Utils from 'src/utils'
import * as E from 'src/enums'
import { InstanceType } from 'src/enums'
import * as D from 'src/defaults'
import * as Containers from 'src/services/containers'
import * as Tabs from 'src/services/tabs.bg'
import * as IPC from 'src/services/ipc.bg'
import * as Logs from 'src/services/logs'
import * as Settings from 'src/services/settings'
import { translate } from 'src/dict'

type optBlockingResponse = browser.webRequest.BlockingResponse | void

export interface IncludeRule {
  ctx: string
  value: RegExp | string
}

export type ContainerRequestRoute =
  | { type: 'container'; containerId: string }
  | { type: 'panel'; containerId: string }
  | { type: 'default' }
export type ContainerRequestAction =
  | { type: 'allow' }
  | { type: 'hold'; ownerContainerId: string }
  | { type: 'reroute'; targetContainerId?: string; preserveSource: boolean }

export let containersProxies: Record<string, browser.proxy.ProxyInfo> = {}

const BG_URL = browser.runtime.getURL('bg/background.html')

/**
 * localStorage key of the routing rules last configured, which the background
 * page reads synchronously to route requests made at browser startup.
 */
const ROUTING_RULES_KEY = 'containerRoutingRules'

/** Raw rules as configured: [containerId, "substring" or "/RegExp/"] pairs. */
interface StoredRoutingRules {
  includes: [string, string][]
  excludes: [string, string][]
  names: Record<string, string>
}

/** Include or exclude rules, or panel new-tab routing, are configured. */
let containerRoutingActive = false
/** Container names from the stored rules, until containers are loaded. */
let storedContainerNames: Record<string, string> = {}

let includeHostsRules: IncludeRule[] = []
let excludeHostsRules: Record<ID, (RegExp | string)[]> = {}
let proxyAuthCredentials: Record<string, browser.webRequest.AuthCredentials> = {}
const pendingProxyAuthRequests: Set<string> = new Set()
let ipCheckCtx: ID | undefined
let userAgents: Record<ID, string> = {}

let disableReopeningForContainer: string | undefined
let disableAutoReopeningTimeout: number | undefined
export function disableAutoReopening(containerId: string, delay: number) {
  disableReopeningForContainer = containerId

  clearTimeout(disableAutoReopeningTimeout)
  disableAutoReopeningTimeout = setTimeout(() => {
    disableReopeningForContainer = undefined
  }, delay)
}

export function enableAutoReopening(excludeTabIds: ID[]) {
  disableReopeningForContainer = undefined
  clearTimeout(disableAutoReopeningTimeout)

  for (const id of excludeTabIds) {
    const tab = Tabs.byId[id]
    if (tab) tab.preventAutoReopening = true
  }
}

async function checkIpInfoWithIPIFY_ORG(cookieStoreId: ID): Promise<IPCheckResult | null> {
  if (!cookieStoreId || !containersProxies[cookieStoreId]) return null
  ipCheckCtx = cookieStoreId

  let info: string
  const result: IPCheckResult = {}

  try {
    info = await fetch('https://api.ipify.org', {
      cache: 'reload',
    }).then(res => res.text())
  } catch (err) {
    return null
  }

  if (info) result.ip = info

  return result
}

async function checkIpInfoWithEXTREME_IP_LOOKUP_COM(
  cookieStoreId: ID
): Promise<IPCheckResult | null> {
  if (!cookieStoreId || !containersProxies[cookieStoreId]) return null
  ipCheckCtx = cookieStoreId

  interface IpInfo {
    status: string
    query: string
    country: string
  }

  let info: IpInfo
  const result: IPCheckResult = {}

  try {
    info = await fetch('https://extreme-ip-lookup.com/json', {
      cache: 'reload',
    }).then(r => r.json() as Promise<IpInfo>)
  } catch (err) {
    return null
  }
  if (!info) return null

  if (info.status !== 'success') return null
  if (info.query) result.ip = info.query
  if (info.country) result.country = info.country

  return result
}

export async function checkIpInfo(cookieStoreId: ID): Promise<IPCheckResult | null> {
  let result: IPCheckResult | null

  result = await checkIpInfoWithEXTREME_IP_LOOKUP_COM(cookieStoreId)
  if (!result) {
    result = await checkIpInfoWithIPIFY_ORG(cookieStoreId)
  }

  return result
}

/**
 * Update all configs related to requests handling and
 * set (or remove) event listeners.
 */
export function updateReqHandlers(): void {
  containersProxies = {}
  includeHostsRules = []
  excludeHostsRules = {}
  proxyAuthCredentials = {}
  pendingProxyAuthRequests.clear()
  userAgents = {}
  const storedRules: StoredRoutingRules = { includes: [], excludes: [], names: {} }

  // Check containers config
  for (const ctr of Object.values(Containers.reactive.byId)) {
    // Proxy
    if (ctr.proxified && ctr.proxy) {
      containersProxies[ctr.id] = { ...ctr.proxy }
      if (ctr.proxy.type.startsWith('http') && ctr.proxy.username && ctr.proxy.password) {
        proxyAuthCredentials[ctr.id] = {
          username: ctr.proxy.username,
          password: ctr.proxy.password,
        }
      }
    }

    // Reopen rules
    if (ctr.reopenRulesActive) {
      let ctrExclude = excludeHostsRules[ctr.id]

      for (const rule of ctr.reopenRules) {
        if (!rule.active) continue

        const subStrOrRE = Containers.parseReopenRule(rule.url)
        if (!subStrOrRE) continue

        storedRules.names[ctr.id] = ctr.name
        if (rule.type === E.TabReopenRuleType.Include) {
          includeHostsRules.push({ ctx: ctr.id, value: subStrOrRE })
          storedRules.includes.push([ctr.id, rule.url])
        } else {
          storedRules.excludes.push([ctr.id, rule.url])
          if (ctrExclude) ctrExclude.push(subStrOrRE)
          else {
            ctrExclude = [subStrOrRE]
            excludeHostsRules[ctr.id] = ctrExclude
          }
        }
      }
    }

    // User agents
    if (ctr.userAgentActive) {
      userAgents[ctr.id] = ctr.userAgent
    }
  }

  // Check features
  const hasIncRules = includeHostsRules.length > 0
  const hasExcRules = Object.keys(excludeHostsRules).length > 0
  const hasProxy = Object.keys(containersProxies).length > 0
  const hasCustomUserAgents = Object.keys(userAgents).length > 0
  const hasAuthProxy = hasProxy && Object.values(proxyAuthCredentials).length > 0

  // Update proxy badges
  if (hasProxy) {
    for (const tab of Object.values(Tabs.byId)) {
      if (!tab) continue
      if (containersProxies[tab.cookieStoreId] && !tab.proxified) {
        tab.proxified = true
        Tabs.showProxyBadge(tab.id)
      }
      if (!containersProxies[tab.cookieStoreId] && tab.proxified) {
        tab.proxified = false
        Tabs.hideProxyBadge(tab.id)
      }
    }
  } else {
    for (const tab of Object.values(Tabs.byId)) {
      if (!tab) continue
      if (tab.proxified) {
        tab.proxified = false
        Tabs.hideProxyBadge(tab.id)
      }
    }
  }

  containerRoutingActive = hasIncRules || hasExcRules || Settings.state.newTabCtxReopen
  if (containerRoutingActive) {
    turnOnContainerRequestHandler()
    localStorage.setItem(ROUTING_RULES_KEY, JSON.stringify(storedRules))
  } else {
    localStorage.removeItem(ROUTING_RULES_KEY)
  }

  if (hasProxy) turnOnProxyRequestHandler()
  else turnOffProxyRequestHandler()

  if (hasAuthProxy) turnOnAuthHandler()
  else turnOffAuthHandler()

  if (hasCustomUserAgents) turnOnBeforeSendHeadersHandler()
  else turnOffBeforeSendHeadersHandler()
}

let updateReqHandlersTimeout: number | undefined
export function updateReqHandlersDebounced(delay = 500): void {
  Logs.info('WebReq.bg.updateReqHandlersDebounced')
  clearTimeout(updateReqHandlersTimeout)
  updateReqHandlersTimeout = setTimeout(() => updateReqHandlers(), delay)
}

///
/// Container routing
///

function isRulePairList(value: unknown): value is [string, string][] {
  if (!Array.isArray(value)) return false
  return value.every(
    pair =>
      Array.isArray(pair) &&
      pair.length === 2 &&
      typeof pair[0] === 'string' &&
      typeof pair[1] === 'string'
  )
}

function parseStoredRoutingRules(raw: string | null): StoredRoutingRules | undefined {
  if (!raw) return
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return
  }
  if (typeof value !== 'object' || value === null) return
  const { includes, excludes, names } = value as Record<string, unknown>
  if (!isRulePairList(includes) || !isRulePairList(excludes)) return
  if (typeof names !== 'object' || names === null) return
  const stringNames = Object.entries(names).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string'
  )
  return { includes, excludes, names: Object.fromEntries(stringNames) }
}

function applyStoredRoutingRules(rules: StoredRoutingRules): void {
  for (const [ctx, url] of rules.includes) {
    const value = Containers.parseReopenRule(url)
    if (value) includeHostsRules.push({ ctx, value })
  }
  for (const [ctx, url] of rules.excludes) {
    const value = Containers.parseReopenRule(url)
    if (!value) continue
    excludeHostsRules[ctx] = [...(excludeHostsRules[ctx] ?? []), value]
  }
  storedContainerNames = rules.names
}

/**
 * Register the container request listener during the background page's
 * synchronous startup. Firefox persists only blocking listeners registered
 * there, and starts the extension early for matching requests made at the
 * next browser startup, so the listener stays registered even while routing
 * is inactive.
 *
 * Startup requests are routed with the rules stored by the previous session
 * until updateReqHandlers replaces them with the loaded configuration.
 */
export function listenToContainerRequestsAtStartup(): void {
  const storedRules = parseStoredRoutingRules(localStorage.getItem(ROUTING_RULES_KEY))
  if (storedRules) {
    applyStoredRoutingRules(storedRules)
    containerRoutingActive = true
  }
  turnOnContainerRequestHandler()
}

/**
 * A tab the background has not processed yet is new: onTabCreated will mark
 * it the same way.
 */
function untrackedNewTab(tab: browser.tabs.Tab): BgTab {
  return { ...tab, initialNavigationPending: true, newTabContainerPending: true }
}

export async function resolveRequestTab(tabId: ID): Promise<BgTab | undefined> {
  const trackedTab = Tabs.byId[tabId]
  if (trackedTab) return trackedTab

  return new Promise(resolve => {
    let finished = false

    const finish = (tab: BgTab | undefined) => {
      if (finished) return
      finished = true
      clearTimeout(timeout)
      browser.tabs.onCreated.removeListener(onCreated)
      browser.tabs.onRemoved.removeListener(onRemoved)
      resolve(tab)
    }
    const onCreated = (tab: browser.tabs.Tab) => {
      if (tab.id !== tabId) return
      finish(Tabs.byId[tabId] ?? untrackedNewTab(tab))
    }
    const onRemoved = (removedTabId: ID) => {
      if (removedTabId === tabId) finish(undefined)
    }

    browser.tabs.onCreated.addListener(onCreated)
    browser.tabs.onRemoved.addListener(onRemoved)
    const timeout = setTimeout(() => finish(undefined), D.REQUEST_TAB_WAIT_MS)
    browser.tabs.get(tabId).then(
      tab => finish(Tabs.byId[tabId] ?? untrackedNewTab(tab)),
      () => {
        const createdTab = Tabs.byId[tabId]
        if (createdTab) finish(createdTab)
      }
    )
  })
}

function ruleMatches(value: RegExp | string, url: string): boolean {
  if (Utils.isRegExp(value)) return (value as RegExp).test(url)
  return url.includes(value as string)
}

/**
 * Route a URL by include and exclude rules. A container with include rules
 * accepts only URLs those rules match: any other URL that no container
 * claims goes to the default container. A container without include rules
 * keeps every URL that no other container claims, unless its exclude rules
 * match it.
 */
export function getContainerRequestRoute(
  sourceContainerId: ID,
  url: string,
  includes: IncludeRule[] = includeHostsRules,
  excludes: Record<ID, (RegExp | string)[]> = excludeHostsRules
): ContainerRequestRoute | undefined {
  let includedUrl = false
  let sourceHasIncludeRule = false
  let sourceMatchesIncludeRule = false
  let matchedContainerId: string | undefined

  for (const rule of includes) {
    const sourceRule = sourceContainerId === rule.ctx
    if (sourceRule) sourceHasIncludeRule = true
    if (!ruleMatches(rule.value, url)) continue

    includedUrl = true
    if (sourceRule) sourceMatchesIncludeRule = true
    else if (!matchedContainerId) matchedContainerId = rule.ctx
  }

  if (sourceMatchesIncludeRule) return
  if (matchedContainerId) return { type: 'container', containerId: matchedContainerId }
  if (includedUrl) return
  if (sourceHasIncludeRule) return { type: 'default' }

  const sourceExcludes = excludes[sourceContainerId]
  if (sourceExcludes?.some(rule => ruleMatches(rule, url))) return { type: 'default' }

  return
}

/**
 * Route to the panel's new-tab container, unless that container's own rules
 * would send the URL away again.
 */
function getPanelContainerRoute(
  sourceContainerId: ID,
  url: string,
  panelContainerId: string | undefined,
  includes: IncludeRule[],
  excludes: Record<ID, (RegExp | string)[]>
): ContainerRequestRoute | undefined {
  if (!panelContainerId || panelContainerId === sourceContainerId) return
  if (getContainerRequestRoute(panelContainerId, url, includes, excludes)) return
  return { type: 'panel', containerId: panelContainerId }
}

/**
 * A manual reopen in a chosen container overrides exclude rules and panel
 * routing for that tab. Include rules still apply: their URLs open only in
 * the container that owns them.
 */
function isAutoReopeningSuppressed(cookieStoreId: string, tab: BgTab): boolean {
  if (tab.preventAutoReopening) return true
  return !!disableReopeningForContainer && disableReopeningForContainer === cookieStoreId
}

export function getContainerRequestAction(
  info: Pick<browser.webRequest.ReqDetails, 'cookieStoreId' | 'method' | 'url'>,
  tab: BgTab,
  includes: IncludeRule[] = includeHostsRules,
  excludes: Record<ID, (RegExp | string)[]> = excludeHostsRules,
  panelContainerId?: string
): ContainerRequestAction {
  const route =
    getContainerRequestRoute(info.cookieStoreId, info.url, includes, excludes) ??
    getPanelContainerRoute(info.cookieStoreId, info.url, panelContainerId, includes, excludes)
  if (!route) return { type: 'allow' }
  if (route.type !== 'container' && isAutoReopeningSuppressed(info.cookieStoreId, tab)) {
    return { type: 'allow' }
  }
  if (info.method !== 'GET' && route.type === 'container') {
    return { type: 'hold', ownerContainerId: route.containerId }
  }
  if (info.method !== 'GET') return { type: 'allow' }

  return {
    type: 'reroute',
    targetContainerId: route.type === 'default' ? undefined : route.containerId,
    preserveSource:
      Settings.state.containerReopenPreserveSource &&
      tab.initialNavigationPending !== true &&
      !Tabs.isEmptyTabUrl(tab.url),
  }
}

///
/// Held form submissions
///

export type HeldSubmissionChoice = 'send' | 'openInOwner' | 'cancel'

interface HeldSubmission {
  token: string
  requestId: string
  decide: (choice: HeldSubmissionChoice) => void
}

/** Pending decisions on non-GET requests to owned URLs, by tab. */
const heldSubmissions = new Map<ID, HeldSubmission>()

/**
 * Requests the user chose to send from their current container, by tab.
 * Their redirects keep the request id and go through as part of the same
 * submission.
 */
const sentSubmissions = new Map<ID, string>()

/**
 * Apply the user's choice from the in-page prompt. The token binds the
 * choice to the prompt that was shown for the held request.
 */
export function decideHeldSubmission(token: string, choice: HeldSubmissionChoice): void {
  for (const held of heldSubmissions.values()) {
    if (held.token === token) return held.decide(choice)
  }
}

function cancelHeldSubmission(tabId: ID): void {
  heldSubmissions.get(tabId)?.decide('cancel')
}

/** A held request that fails, for example when the user stops loading. */
export function containerRequestErrorHandler(info: browser.webRequest.ErrReqDetails): void {
  const held = heldSubmissions.get(info.tabId)
  if (held?.requestId === info.requestId) held.decide('cancel')
}

function setTabSubmissionPending(tab: BgTab, pending: boolean): void {
  if (!IPC.isConnected(InstanceType.sidebar, tab.windowId)) return
  IPC.sidebar(tab.windowId, 'setTabSubmissionPending', tab.id, pending).catch(err => {
    Logs.warn('WebReq.setTabSubmissionPending: Cannot update the sidebar:', err)
  })
}

function getContainerName(containerId: string): string {
  const container = Containers.reactive.byId[containerId]
  const name = container?.name ?? storedContainerNames[containerId]
  return name ?? translate('omnibox.reopen_in_ctr.default_ctr_name')
}

async function showSubmissionPrompt(tabId: ID, data: SubmissionPromptData): Promise<void> {
  await browser.tabs.executeScript(tabId, {
    code: `window.sideberySubmissionPrompt=${JSON.stringify(data)};`,
    runAt: 'document_start',
    matchAboutBlank: true,
  })
  await browser.tabs.executeScript(tabId, {
    file: '../injections/submission-prompt.js',
    runAt: 'document_start',
    matchAboutBlank: true,
  })
}

function removeSubmissionPrompt(tabId: ID, token: string): void {
  browser.tabs
    .executeScript(tabId, {
      code: `window.removeSideberySubmissionPrompt?.(${JSON.stringify(token)});`,
      runAt: 'document_start',
      matchAboutBlank: true,
    })
    .catch(() => {
      // The page has navigated away or the tab is gone
    })
}

/**
 * Keep the request pending and ask in the page whether to send it from its
 * current container. A later request from the same tab, or closing the tab,
 * cancels it.
 */
function askAboutHeldSubmission(
  tab: BgTab,
  info: browser.webRequest.ReqDetails,
  ownerContainerId: string
): Promise<HeldSubmissionChoice> {
  cancelHeldSubmission(tab.id)

  return new Promise(resolve => {
    const onRemoved = (tabId: ID) => {
      if (tabId === tab.id) held.decide('cancel')
    }
    const held: HeldSubmission = {
      token: crypto.randomUUID(),
      requestId: info.requestId,
      decide: choice => {
        if (heldSubmissions.get(tab.id) !== held) return
        heldSubmissions.delete(tab.id)
        browser.tabs.onRemoved.removeListener(onRemoved)
        setTabSubmissionPending(tab, false)
        removeSubmissionPrompt(tab.id, held.token)
        resolve(choice)
      },
    }
    heldSubmissions.set(tab.id, held)
    browser.tabs.onRemoved.addListener(onRemoved)
    setTabSubmissionPending(tab, true)

    const ownerName = getContainerName(ownerContainerId)
    const sourceName = getContainerName(tab.cookieStoreId)
    const prompt: SubmissionPromptData = {
      token: held.token,
      text: {
        message: translate('submission_prompt.message', info.url, ownerName, sourceName),
        openInOwner: translate('submission_prompt.open_in_owner', ownerName),
        send: translate('submission_prompt.send', sourceName),
        cancel: translate('submission_prompt.cancel'),
      },
    }
    showSubmissionPrompt(tab.id, prompt).catch(err => {
      Logs.err('WebReq.askAboutHeldSubmission: Cannot show the prompt:', err)
      held.decide('cancel')
    })
  })
}

/**
 * "Send" lets the original request through. "Open in owner" opens the owned
 * URL in the owner container next to the form, which stays as it was.
 */
async function holdSubmission(
  tab: BgTab,
  info: browser.webRequest.ReqDetails,
  ownerContainerId: string
): Promise<browser.webRequest.BlockingResponse | void> {
  const choice = await askAboutHeldSubmission(tab, info, ownerContainerId)
  if (choice === 'send') {
    sentSubmissions.set(tab.id, info.requestId)
    return
  }

  if (choice === 'openInOwner') {
    try {
      await Tabs.waitForReady()
      await Utils.GLOBAL_QUEUE.add(Tabs.reopenTab, tab, info.url, ownerContainerId, {
        preserveSource: true,
      })
    } catch (err) {
      Logs.err('WebReq.holdSubmission: Cannot open the URL in its container:', err)
    }
  }

  return { cancel: true }
}

function isOwnedByAnotherContainer(info: browser.webRequest.ReqDetails): boolean {
  return getContainerRequestRoute(info.cookieStoreId, info.url)?.type === 'container'
}

function isPanelContainerApplicable(info: browser.webRequest.ReqDetails, tab: BgTab): boolean {
  if (!Settings.state.newTabCtxReopen) return false
  if (info.method !== 'GET' || info.cookieStoreId !== D.DEFAULT_CONTAINER_ID) return false
  if (isAutoReopeningSuppressed(info.cookieStoreId, tab)) return false
  return !getContainerRequestRoute(info.cookieStoreId, info.url)
}

/**
 * Ask the sidebar which container its panel assigns to a new default-container
 * tab. Only the sidebar knows the tab's panel and whether it was restored.
 * The tab's first main-frame request spends the question, whatever its
 * method, unless the sidebar cannot answer yet.
 */
async function getNewTabPanelContainer(
  info: browser.webRequest.ReqDetails,
  tab: BgTab
): Promise<string | undefined> {
  if (!tab.newTabContainerPending) return
  if (!isPanelContainerApplicable(info, tab)) {
    tab.newTabContainerPending = false
    return
  }
  if (!IPC.isConnected(InstanceType.sidebar, tab.windowId)) return

  tab.newTabContainerPending = false
  let containerId: string | null | undefined
  try {
    containerId = await IPC.sidebar(tab.windowId, 'takeNewTabContainer', tab.id)
  } catch (err) {
    Logs.warn('WebReq.getNewTabPanelContainer: Cannot get panel container:', err)
  }
  if (containerId === undefined) tab.newTabContainerPending = true
  return containerId ?? undefined
}

/** The latest main-frame request of each tab; an earlier one is abandoned. */
const latestTabRequests = new Map<ID, string>()

function isSupersededRequest(info: browser.webRequest.ReqDetails): boolean {
  return latestTabRequests.get(info.tabId) !== info.requestId
}

function forgetTabRequests(tabId: ID): void {
  latestTabRequests.delete(tabId)
  sentSubmissions.delete(tabId)
}

export function containerRequestHandler(
  info: browser.webRequest.ReqDetails
):
  browser.webRequest.BlockingResponse | void | Promise<browser.webRequest.BlockingResponse | void> {
  if (!containerRoutingActive) return
  if (info.incognito || info.type !== 'main_frame' || info.tabId === browser.tabs.TAB_ID_NONE) {
    return
  }

  return routeContainerRequest(info)
}

async function routeContainerRequest(
  info: browser.webRequest.ReqDetails
): Promise<browser.webRequest.BlockingResponse | void> {
  if (sentSubmissions.get(info.tabId) === info.requestId) return
  sentSubmissions.delete(info.tabId)
  cancelHeldSubmission(info.tabId)
  latestTabRequests.set(info.tabId, info.requestId)
  const tab = await resolveRequestTab(info.tabId)
  if (!tab) return isOwnedByAnotherContainer(info) ? { cancel: true } : undefined

  const panelContainerId = await getNewTabPanelContainer(info, tab)
  if (isSupersededRequest(info)) return { cancel: true }
  const action = getContainerRequestAction(
    info,
    tab,
    includeHostsRules,
    excludeHostsRules,
    panelContainerId
  )
  if (action.type === 'allow') return
  if (action.type === 'hold') return holdSubmission(tab, info, action.ownerContainerId)

  try {
    await Tabs.waitForReady()
    if (isSupersededRequest(info)) return { cancel: true }
    await Utils.GLOBAL_QUEUE.add(Tabs.reopenTab, tab, info.url, action.targetContainerId, {
      preserveSource: action.preserveSource,
    })
    return { cancel: true }
  } catch (err) {
    Logs.err('WebReq.containerRequestHandler: Cannot reroute tab:', err)
    if (isOwnedByAnotherContainer(info)) return { cancel: true }
    return
  }
}

///
/// Proxy
///

export function proxyReqHandler(
  info: browser.proxy.RequestDetails
): browser.proxy.ProxyInfo | void {
  const tab = Tabs.byId[info.tabId]

  // Proxify requests for checking ip and other info
  if (!tab && ipCheckCtx && info.type === 'xmlhttprequest') {
    if (info.originUrl === BG_URL && containersProxies[ipCheckCtx]) {
      const ctx = ipCheckCtx
      ipCheckCtx = undefined
      return containersProxies[ctx]
    }
  }

  return containersProxies[info.cookieStoreId]
}

function proxyAuthReqHandler(
  info: browser.webRequest.AuthReqDetails
): browser.webRequest.BlockingResponse | void {
  if (!info.isProxy) return

  const authCredentials = proxyAuthCredentials[info.cookieStoreId]
  if (!authCredentials) return

  if (pendingProxyAuthRequests.has(info.requestId)) {
    return { cancel: true }
  } else {
    pendingProxyAuthRequests.add(info.requestId)
  }

  return { authCredentials }
}

function proxyAuthCompletedHandler(info: browser.webRequest.ReqDetails) {
  if (pendingProxyAuthRequests.has(info.requestId)) {
    cancelDebouncedProxyAuthErrorHandler(info.cookieStoreId)
    pendingProxyAuthRequests.delete(info.requestId)
  }
}

function proxyAuthWithErrorHandler(info: browser.webRequest.ErrReqDetails) {
  if (!pendingProxyAuthRequests.has(info.requestId)) return
  proxyAuthErrorHandlerDebounced(info.cookieStoreId, info.error, 640)
}

const proxyAuthErrorHandlerTimeouts: Map<string, number> = new Map()
function proxyAuthErrorHandlerDebounced(containerId: string, error: string, delay: number) {
  let timeout = proxyAuthErrorHandlerTimeouts.get(containerId)
  clearTimeout(timeout)
  timeout = setTimeout(() => {
    Logs.warn(`WebReq.proxyAuthWithErrorHandler: ${error}`)
    IPC.sendToLastFocusedSidebar('notifyAboutWrongProxyAuthData', containerId)
  }, delay)
  proxyAuthErrorHandlerTimeouts.set(containerId, timeout)
}
function cancelDebouncedProxyAuthErrorHandler(containerId: string) {
  clearTimeout(proxyAuthErrorHandlerTimeouts.get(containerId))
}

function turnOnContainerRequestHandler(): void {
  if (!browser.webRequest) return
  if (!browser.tabs.onRemoved.hasListener(forgetTabRequests)) {
    browser.tabs.onRemoved.addListener(forgetTabRequests)
  }
  if (!browser.webRequest.onErrorOccurred.hasListener(containerRequestErrorHandler)) {
    browser.webRequest.onErrorOccurred.addListener(containerRequestErrorHandler, {
      urls: ['<all_urls>'],
      types: ['main_frame'],
    })
  }
  const eventTarget = browser.webRequest.onBeforeRequest
  if (!eventTarget.hasListener(containerRequestHandler)) {
    const filter: browser.webRequest.RequestFilter = {
      urls: ['<all_urls>'],
      incognito: false,
      types: ['main_frame'],
    }
    eventTarget.addListener(containerRequestHandler, filter, ['blocking'])
  }
}

function turnOnProxyRequestHandler(): void {
  if (!browser.proxy) return
  if (!browser.proxy.onRequest.hasListener(proxyReqHandler)) {
    browser.proxy.onRequest.addListener(proxyReqHandler, { urls: ['<all_urls>'] })
  }
}

function turnOffProxyRequestHandler(): void {
  if (!browser.proxy) return
  if (browser.proxy.onRequest.hasListener(proxyReqHandler)) {
    browser.proxy.onRequest.removeListener(proxyReqHandler)
  }
}

function turnOnAuthHandler(): void {
  if (!browser.proxy || !browser.webRequest) return
  const filter = { urls: ['<all_urls>'] }
  if (!browser.webRequest.onAuthRequired.hasListener(proxyAuthReqHandler)) {
    browser.webRequest.onAuthRequired.addListener(proxyAuthReqHandler, filter, ['blocking'])
  }
  if (!browser.webRequest.onCompleted.hasListener(proxyAuthCompletedHandler)) {
    browser.webRequest.onCompleted.addListener(proxyAuthCompletedHandler, filter)
  }
  if (!browser.webRequest.onErrorOccurred.hasListener(proxyAuthWithErrorHandler)) {
    browser.webRequest.onErrorOccurred.addListener(proxyAuthWithErrorHandler, filter)
  }
}

function turnOffAuthHandler(): void {
  if (!browser.proxy || !browser.webRequest) return
  if (browser.webRequest.onAuthRequired.hasListener(proxyAuthReqHandler)) {
    browser.webRequest.onAuthRequired.removeListener(proxyAuthReqHandler)
  }
  if (browser.webRequest.onCompleted.hasListener(proxyAuthCompletedHandler)) {
    browser.webRequest.onCompleted.removeListener(proxyAuthCompletedHandler)
  }
  if (browser.webRequest.onErrorOccurred.hasListener(proxyAuthWithErrorHandler)) {
    browser.webRequest.onErrorOccurred.removeListener(proxyAuthWithErrorHandler)
  }
}

///
/// Before send headers
///

function beforeSendHeadersHandler(info: browser.webRequest.ReqDetails): optBlockingResponse {
  if (userAgents[info.cookieStoreId]) {
    const h = info.requestHeaders?.find(rh => rh.name === 'User-Agent')
    if (h) {
      h.value = userAgents[info.cookieStoreId]
      return { requestHeaders: info.requestHeaders }
    }
  }
}

function turnOnBeforeSendHeadersHandler(): void {
  if (!browser.webRequest) return
  const eventTarget = browser.webRequest.onBeforeSendHeaders
  if (!eventTarget.hasListener(beforeSendHeadersHandler)) {
    const filter = { urls: ['<all_urls>'] }
    eventTarget.addListener(beforeSendHeadersHandler, filter, ['blocking', 'requestHeaders'])
  }
}

function turnOffBeforeSendHeadersHandler(): void {
  if (!browser.webRequest) return
  if (browser.webRequest.onBeforeSendHeaders.hasListener(beforeSendHeadersHandler)) {
    browser.webRequest.onBeforeSendHeaders.removeListener(beforeSendHeadersHandler)
  }
}
