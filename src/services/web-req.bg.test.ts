import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from 'vitest'
import type { BgTab, Container } from 'src/types'
import * as Settings from 'src/services/settings'
import * as Containers from 'src/services/containers'
import { DEFAULT_CONTAINER } from 'src/defaults'
import { TabReopenRuleType } from 'src/enums'

const tabs = vi.hoisted(() => ({
  byId: {} as Record<ID, BgTab>,
  reopenTab: vi.fn(),
  waitForReady: vi.fn(() => Promise.resolve()),
  showProxyBadge: vi.fn(),
  hideProxyBadge: vi.fn(),
  isEmptyTabUrl: (url: string) =>
    url === '' || url.startsWith('about:blank') || url.startsWith('about:newtab'),
}))

vi.mock('src/services/tabs.bg', () => tabs)

const ipc = vi.hoisted(() => ({
  isConnected: vi.fn(),
  sidebar: vi.fn(),
  sendToLastFocusedSidebar: vi.fn(),
}))

vi.mock('src/services/ipc.bg', () => ipc)

import {
  containerRequestHandler,
  containersProxies,
  disableAutoReopening,
  enableAutoReopening,
  getContainerRequestAction,
  getContainerRequestRoute,
  listenToContainerRequestsAtStartup,
  proxyReqHandler,
  containerRequestErrorHandler,
  decideHeldSubmission,
  resolveRequestTab,
  updateReqHandlers,
} from 'src/services/web-req.bg'

function tab(overrides: Partial<BgTab> = {}): BgTab {
  return {
    id: 2,
    windowId: 1,
    index: 1,
    url: 'https://site1.com/page',
    title: 'Site 1',
    active: true,
    cookieStoreId: 'firefox-container-1',
    highlighted: true,
    hidden: false,
    incognito: false,
    isInReaderMode: false,
    lastAccessed: 0,
    pinned: false,
    ...overrides,
  }
}

function request(
  overrides: Partial<browser.webRequest.ReqDetails> = {}
): browser.webRequest.ReqDetails {
  return {
    cookieStoreId: 'firefox-default',
    documentUrl: '',
    frameId: 0,
    incognito: false,
    method: 'GET',
    originUrl: '',
    parentFrameId: -1,
    proxyInfo: { type: 'direct' },
    requestId: 'request-1',
    tabId: 2,
    thirdParty: false,
    timeStamp: 0,
    type: 'main_frame',
    url: 'https://example.com/page',
    ...overrides,
  }
}

function setTabCreatedEvent(event: typeof browser.tabs.onCreated): void {
  Object.defineProperty(browser.tabs, 'onCreated', { configurable: true, value: event })
}

function setTabRemovedEvent(event: typeof browser.tabs.onRemoved): void {
  Object.defineProperty(browser.tabs, 'onRemoved', { configurable: true, value: event })
}

type RuleFixture = { include?: string[]; exclude?: string[] }

function eventStub() {
  const listeners = new Set<(...args: any[]) => any>()
  return {
    addListener: vi.fn((fn: (...args: any[]) => any) => {
      listeners.add(fn)
    }),
    removeListener: vi.fn((fn: (...args: any[]) => any) => {
      listeners.delete(fn)
    }),
    hasListener: vi.fn((fn: (...args: any[]) => any) => listeners.has(fn)),
  }
}

function webRequestStub() {
  return {
    onAuthRequired: eventStub(),
    onBeforeRequest: eventStub(),
    onBeforeSendHeaders: eventStub(),
    onCompleted: eventStub(),
    onErrorOccurred: eventStub(),
  }
}

function setWebRequest(value: ReturnType<typeof webRequestStub> | undefined): void {
  Object.defineProperty(browser, 'webRequest', { configurable: true, value })
}

function containersWithRules(rulesByContainer: Record<string, RuleFixture>) {
  const byId: Record<string, Container> = {}
  for (const [id, rules] of Object.entries(rulesByContainer)) {
    const include = (rules.include ?? []).map(url => ({ type: TabReopenRuleType.Include, url }))
    const exclude = (rules.exclude ?? []).map(url => ({ type: TabReopenRuleType.Exclude, url }))
    byId[id] = {
      ...DEFAULT_CONTAINER,
      id,
      cookieStoreId: id,
      reopenRulesActive: true,
      reopenRules: [...include, ...exclude].map((rule, i) => ({ id: i, active: true, ...rule })),
    }
  }
  return byId
}

function loadReopenRules(rulesByContainer: Record<string, RuleFixture>): void {
  Containers.reactive.byId = containersWithRules(rulesByContainer)
  Object.defineProperty(browser.proxy, 'onRequest', {
    configurable: true,
    value: { addListener: vi.fn(), removeListener: vi.fn(), hasListener: () => false },
  })
  updateReqHandlers()
}

describe('container request routing', () => {
  beforeEach(() => {
    tabs.byId = {}
    Settings.state.containerReopenPreserveSource = false
    Settings.state.newTabCtxReopen = false
    ipc.isConnected.mockReset().mockReturnValue(false)
    ipc.sidebar.mockReset()
    tabs.reopenTab.mockReset().mockResolvedValue(true)
    vi.restoreAllMocks()
    setTabCreatedEvent({
      addListener: vi.fn(),
      removeListener: vi.fn(),
      hasListener: vi.fn(),
    })
    setTabRemovedEvent({
      addListener: vi.fn(),
      removeListener: vi.fn(),
      hasListener: vi.fn(),
    })
  })

  test('resolves a newly opened tab before the created event is processed', async () => {
    // Arrange
    const nativeTab = tab({ url: 'about:blank', openerTabId: 1 })
    const get = vi.fn().mockResolvedValue(nativeTab)
    browser.tabs.get = get

    // Act
    const result = await resolveRequestTab(nativeTab.id)

    // Assert
    expect(result).toEqual({
      ...nativeTab,
      initialNavigationPending: true,
      newTabContainerPending: true,
    })
    expect(get).toHaveBeenCalledWith(nativeTab.id)
  })

  test('waits for a newly opened tab when it is not immediately available', async () => {
    // Arrange
    const nativeTab = tab({ url: 'about:blank', openerTabId: 1 })
    let onCreated: ((createdTab: browser.tabs.Tab) => void) | undefined
    setTabCreatedEvent({
      addListener: (listener: (createdTab: browser.tabs.Tab) => void) => (onCreated = listener),
      removeListener: vi.fn(),
      hasListener: vi.fn(),
    })
    browser.tabs.get = vi.fn().mockRejectedValue(new Error('Invalid tab ID'))
    const resultPromise = resolveRequestTab(nativeTab.id)

    // Act
    onCreated?.(nativeTab)
    const result = await resultPromise

    // Assert
    expect(result).toEqual({
      ...nativeTab,
      initialNavigationPending: true,
      newTabContainerPending: true,
    })
  })

  test('stops waiting when the requested tab is removed', async () => {
    // Arrange
    let onRemoved: Parameters<typeof browser.tabs.onRemoved.addListener>[0] | undefined
    setTabRemovedEvent({
      addListener: listener => (onRemoved = listener),
      removeListener: vi.fn(),
      hasListener: vi.fn(),
    })
    browser.tabs.get = vi.fn().mockRejectedValue(new Error('Invalid tab ID'))
    const resultPromise = resolveRequestTab(2)

    // Act
    onRemoved?.(2, { isWindowClosing: false, windowId: 1 })
    const result = await resultPromise

    // Assert
    expect(result).toBeUndefined()
  })

  const defaultContainer = 'firefox-default'
  const containerA = 'firefox-container-a'
  const containerB = 'firefox-container-b'
  const urls: Record<string, string> = {
    [defaultContainer]: 'https://example.com/page',
    [containerA]: 'https://site1.com/page',
    [containerB]: 'https://site2.com/page',
  }
  const includeRules = [
    { ctx: containerA, value: /^https:\/\/site1\.com(?:\/|$)/ },
    { ctx: containerB, value: /^https:\/\/site2\.com(?:\/|$)/ },
  ]
  const excludeRules = {
    [containerA]: [/^https:\/\/example\.com(?:\/|$)/],
    [containerB]: [/^https:\/\/example\.com(?:\/|$)/],
  }

  test.each([
    [defaultContainer, defaultContainer, undefined],
    [defaultContainer, containerA, { type: 'container', containerId: containerA }],
    [defaultContainer, containerB, { type: 'container', containerId: containerB }],
    [containerA, defaultContainer, { type: 'default' }],
    [containerA, containerA, undefined],
    [containerA, containerB, { type: 'container', containerId: containerB }],
    [containerB, defaultContainer, { type: 'default' }],
    [containerB, containerA, { type: 'container', containerId: containerA }],
    [containerB, containerB, undefined],
  ])('routes a request from %s for the URL of %s', (source, target, expectedRoute) => {
    // Arrange
    const url = urls[target]

    // Act
    const route = getContainerRequestRoute(source, url, includeRules, excludeRules)

    // Assert
    expect(route).toEqual(expectedRoute)
  })

  test('sends an unclaimed URL out of a container with include rules', () => {
    // Arrange
    const url = urls[defaultContainer]

    // Act
    const route = getContainerRequestRoute(containerA, url, includeRules, {})

    // Assert
    expect(route).toEqual({ type: 'default' })
  })

  test('leaves an unclaimed URL in a container without include rules', () => {
    // Arrange
    const url = urls[defaultContainer]

    // Act
    const route = getContainerRequestRoute('firefox-container-c', url, includeRules, {})

    // Assert
    expect(route).toBeUndefined()
  })

  const overlappingRules = [
    { ctx: containerA, value: 'shared.example' },
    { ctx: containerB, value: 'shared.example' },
  ]
  const sharedUrl = 'https://shared.example/page'

  test.each([containerA, containerB])(
    'keeps an overlapping URL in %s, whose include rule matches it',
    source => {
      // Arrange
      const rules = overlappingRules

      // Act
      const route = getContainerRequestRoute(source, sharedUrl, rules, {})

      // Assert
      expect(route).toBeUndefined()
    }
  )

  test('sends an overlapping URL from elsewhere to the first matching rule', () => {
    // Arrange
    const rules = overlappingRules

    // Act
    const route = getContainerRequestRoute(defaultContainer, sharedUrl, rules, {})

    // Assert
    expect(route).toEqual({ type: 'container', containerId: containerA })
  })

  test('replaces a new source tab when rerouting its initial request', () => {
    // Arrange
    const info = { cookieStoreId: containerA, method: 'GET', url: urls[containerB] }
    const newTab = tab({ cookieStoreId: containerA, initialNavigationPending: true })

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, {})

    // Assert
    expect(action).toEqual({
      type: 'reroute',
      targetContainerId: containerB,
      preserveSource: false,
    })
  })

  test.each(['', 'about:blank', 'about:newtab'])(
    'replaces an empty source tab with URL %j',
    sourceUrl => {
      const action = getContainerRequestAction(
        { cookieStoreId: defaultContainer, method: 'GET', url: urls[containerA] },
        tab({
          cookieStoreId: defaultContainer,
          initialNavigationPending: false,
          url: sourceUrl,
        }),
        includeRules,
        {}
      )

      expect(action).toEqual({
        type: 'reroute',
        targetContainerId: containerA,
        preserveSource: false,
      })
    }
  )

  test('replaces a loaded source tab by default', () => {
    const action = getContainerRequestAction(
      { cookieStoreId: containerA, method: 'GET', url: urls[containerB] },
      tab({ cookieStoreId: containerA, initialNavigationPending: false }),
      includeRules,
      {}
    )

    expect(action).toEqual({
      type: 'reroute',
      targetContainerId: containerB,
      preserveSource: false,
    })
  })

  test('preserves a loaded source tab when configured', () => {
    Settings.state.containerReopenPreserveSource = true
    const action = getContainerRequestAction(
      { cookieStoreId: containerA, method: 'GET', url: urls[containerB] },
      tab({ cookieStoreId: containerA, initialNavigationPending: false }),
      includeRules,
      {}
    )

    expect(action).toEqual({
      type: 'reroute',
      targetContainerId: containerB,
      preserveSource: true,
    })
  })

  test('holds a non-GET request for a URL owned by another container', () => {
    // Arrange
    const info = { cookieStoreId: containerA, method: 'POST', url: urls[containerB] }

    // Act
    const action = getContainerRequestAction(
      info,
      tab({ cookieStoreId: containerA }),
      includeRules,
      {}
    )

    // Assert
    expect(action).toEqual({ type: 'hold', ownerContainerId: containerB })
  })

  test('allows an excluded non-GET request instead of recreating it as GET', () => {
    // Arrange
    const info = { cookieStoreId: containerA, method: 'POST', url: urls[defaultContainer] }
    const excludes = { [containerA]: [/^https:\/\/example\.com(?:\/|$)/] }

    // Act
    const action = getContainerRequestAction(
      info,
      tab({ cookieStoreId: containerA }),
      includeRules,
      excludes
    )

    // Assert
    expect(action).toEqual({ type: 'allow' })
  })

  test('keeps a new-tab request when the panel container accepts only other URLs', () => {
    // Arrange
    const info = { cookieStoreId: defaultContainer, method: 'GET', url: urls[defaultContainer] }
    const newTab = tab({ cookieStoreId: defaultContainer, initialNavigationPending: true })

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, {}, containerA)

    // Assert
    expect(action).toEqual({ type: 'allow' })
  })

  test('uses a panel container without include rules for an unclaimed URL', () => {
    // Arrange
    const info = { cookieStoreId: defaultContainer, method: 'GET', url: urls[defaultContainer] }
    const newTab = tab({ cookieStoreId: defaultContainer, initialNavigationPending: true })
    const panelContainer = 'firefox-container-c'

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, {}, panelContainer)

    // Assert
    expect(action).toEqual({
      type: 'reroute',
      targetContainerId: panelContainer,
      preserveSource: false,
    })
  })

  test('keeps a new-tab request when the panel container excludes its URL', () => {
    // Arrange
    const info = { cookieStoreId: defaultContainer, method: 'GET', url: urls[defaultContainer] }
    const newTab = tab({ cookieStoreId: defaultContainer, initialNavigationPending: true })
    const excludes = { [containerA]: [/^https:\/\/example\.com(?:\/|$)/] }

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, excludes, containerA)

    // Assert
    expect(action).toEqual({ type: 'allow' })
  })

  test('keeps a new-tab request already in the panel container', () => {
    // Arrange
    const panelContainer = 'firefox-container-c'
    const info = { cookieStoreId: panelContainer, method: 'GET', url: urls[defaultContainer] }
    const newTab = tab({ cookieStoreId: panelContainer, initialNavigationPending: true })

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, {}, panelContainer)

    // Assert
    expect(action).toEqual({ type: 'allow' })
  })

  test('allows a non-GET new-tab request instead of recreating it as GET', () => {
    // Arrange
    const info = { cookieStoreId: defaultContainer, method: 'POST', url: urls[defaultContainer] }
    const newTab = tab({ cookieStoreId: defaultContainer, initialNavigationPending: true })

    // Act
    const action = getContainerRequestAction(info, newTab, includeRules, {}, containerA)

    // Assert
    expect(action).toEqual({ type: 'allow' })
  })

  test('reroutes a new tab into the container its sidebar panel assigns', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({
      cookieStoreId: defaultContainer,
      initialNavigationPending: true,
      newTabContainerPending: true,
    })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    ipc.sidebar.mockResolvedValue(containerA)
    const info = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(ipc.sidebar).toHaveBeenCalledWith(newTab.windowId, 'takeNewTabContainer', newTab.id)
    expect(tabs.reopenTab).toHaveBeenCalledWith(newTab, urls[defaultContainer], containerA, {
      preserveSource: false,
    })
    expect(response).toEqual({ cancel: true })
  })

  test('asks the sidebar about a new tab whose first page loaded without a request', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({
      cookieStoreId: defaultContainer,
      initialNavigationPending: false,
      newTabContainerPending: true,
      url: 'moz-extension://new-tab-page/index.html',
    })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    ipc.sidebar.mockResolvedValue(containerA)
    const info = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(ipc.sidebar).toHaveBeenCalledWith(newTab.windowId, 'takeNewTabContainer', newTab.id)
    expect(response).toEqual({ cancel: true })
  })

  test('asks the sidebar about a new tab only once', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({ cookieStoreId: defaultContainer, newTabContainerPending: true })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    ipc.sidebar.mockResolvedValue(null)
    const info = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })
    await containerRequestHandler(info)

    // Act
    await containerRequestHandler({ ...info, requestId: 'request-2' })

    // Assert
    expect(ipc.sidebar).toHaveBeenCalledTimes(1)
  })

  test('asks again while the sidebar does not know the new tab yet', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({ cookieStoreId: defaultContainer, newTabContainerPending: true })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    ipc.sidebar.mockResolvedValue(undefined)
    const info = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })
    await containerRequestHandler(info)

    // Act
    await containerRequestHandler({ ...info, requestId: 'request-2' })

    // Assert
    expect(ipc.sidebar).toHaveBeenCalledTimes(2)
  })

  test("spends the panel container on a new tab's first request of any method", async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({ cookieStoreId: defaultContainer, newTabContainerPending: true })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    ipc.sidebar.mockResolvedValue(containerA)
    const post = request({
      cookieStoreId: defaultContainer,
      method: 'POST',
      url: urls[defaultContainer],
    })
    await containerRequestHandler(post)

    // Act
    const response = await containerRequestHandler({
      ...post,
      method: 'GET',
      requestId: 'request-2',
    })

    // Assert
    expect(ipc.sidebar).not.toHaveBeenCalled()
    expect(response).toBeUndefined()
  })

  test('drops a reroute whose tab started another request meanwhile', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const newTab = tab({ cookieStoreId: defaultContainer, newTabContainerPending: true })
    tabs.byId[newTab.id] = newTab
    ipc.isConnected.mockReturnValue(true)
    let answer = (_: string): void => {}
    ipc.sidebar.mockReturnValue(new Promise<string>(resolve => (answer = resolve)))
    const first = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })
    const firstResponse = containerRequestHandler(first)
    await new Promise(resolve => setTimeout(resolve, 0))

    // Act
    await containerRequestHandler({
      ...first,
      requestId: 'request-2',
      url: 'https://example.com/next',
    })
    answer(containerA)
    const response = await firstResponse

    // Assert
    expect(response).toEqual({ cancel: true })
    expect(tabs.reopenTab).not.toHaveBeenCalled()
  })

  test('does not ask the sidebar about a loaded tab', async () => {
    // Arrange
    Settings.state.newTabCtxReopen = true
    loadReopenRules({})
    const loadedTab = tab({ cookieStoreId: defaultContainer, initialNavigationPending: false })
    tabs.byId[loadedTab.id] = loadedTab
    ipc.isConnected.mockReturnValue(true)
    const info = request({ cookieStoreId: defaultContainer, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(ipc.sidebar).not.toHaveBeenCalled()
    expect(response).toBeUndefined()
  })

  test('does not reroute private requests', async () => {
    const response = await containerRequestHandler(request({ incognito: true }))

    expect(response).toBeUndefined()
    expect(tabs.reopenTab).not.toHaveBeenCalled()
  })

  test('honors a temporary manual-routing override', async () => {
    const sourceTab = tab({ cookieStoreId: containerB, initialNavigationPending: true })
    tabs.byId[sourceTab.id] = sourceTab
    disableAutoReopening(containerB, 1000)

    const response = await containerRequestHandler(
      request({ cookieStoreId: containerB, requestId: 'manual-override' })
    )
    enableAutoReopening([])

    expect(response).toBeUndefined()
    expect(tabs.reopenTab).not.toHaveBeenCalled()
  })

  describe('held form submission', () => {
    let requestId = ''
    const post = () =>
      request({ cookieStoreId: containerA, method: 'POST', requestId, url: urls[containerB] })
    const flush = () => new Promise(resolve => setTimeout(resolve, 0))
    type RemovedListener = Parameters<typeof browser.tabs.onRemoved.addListener>[0]
    let executeScript: Mock<typeof browser.tabs.executeScript>
    let onTabRemoved: RemovedListener | undefined

    function promptToken(): string {
      const call = executeScript.mock.calls.find(([, opts]) => opts.code)
      const code = call?.[1].code ?? ''
      const data = JSON.parse(code.slice(code.indexOf('=') + 1).replace(/;$/, '')) as {
        token: string
      }
      return data.token
    }

    beforeEach(() => {
      requestId = crypto.randomUUID()
      loadReopenRules({ [containerB]: { include: ['site2.com'] } })
      tabs.byId[2] = tab({ cookieStoreId: containerA, url: 'https://forms.example/page' })
      executeScript = vi.fn<typeof browser.tabs.executeScript>().mockResolvedValue([true])
      browser.tabs.executeScript = executeScript
      onTabRemoved = undefined
      setTabRemovedEvent({
        addListener: (listener: RemovedListener) => (onTabRemoved = listener),
        removeListener: vi.fn(),
        hasListener: vi.fn(),
      })
    })

    test('sends the original request when the user chooses to', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      decideHeldSubmission(promptToken(), 'send')
      const response = await responsePromise

      // Assert
      expect(response).toBeUndefined()
      expect(executeScript).toHaveBeenCalledWith(2, {
        file: '../injections/submission-prompt.js',
        runAt: 'document_start',
        matchAboutBlank: true,
      })
    })

    test('cancels the request when the user declines', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      decideHeldSubmission(promptToken(), 'cancel')
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
      expect(tabs.reopenTab).not.toHaveBeenCalled()
    })

    test('opens the owned URL in the owner container next to the form', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      decideHeldSubmission(promptToken(), 'openInOwner')
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
      expect(tabs.reopenTab).toHaveBeenCalledWith(tabs.byId[2], urls[containerB], containerB, {
        preserveSource: true,
      })
    })

    test('lets the redirect of a sent submission through', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()
      decideHeldSubmission(promptToken(), 'send')
      await responsePromise

      // Act
      const response = await containerRequestHandler({ ...post(), method: 'GET' })

      // Assert
      expect(response).toBeUndefined()
      expect(tabs.reopenTab).not.toHaveBeenCalled()
    })

    test('cancels the request when it fails before a decision', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      containerRequestErrorHandler({
        ...post(),
        error: 'NS_BINDING_ABORTED',
        fromCache: false,
        ip: '',
        tabId: 2,
      })
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
    })

    test('removes only its own prompt once decided', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()
      const token = promptToken()

      // Act
      decideHeldSubmission(token, 'cancel')
      await responsePromise

      // Assert
      expect(executeScript).toHaveBeenCalledWith(2, {
        code: `window.removeSideberySubmissionPrompt?.(${JSON.stringify(token)});`,
        runAt: 'document_start',
        matchAboutBlank: true,
      })
    })

    test('cancels the request when the prompt cannot be shown', async () => {
      // Arrange
      executeScript.mockRejectedValue(new Error('Missing host permission'))

      // Act
      const response = await containerRequestHandler(post())

      // Assert
      expect(response).toEqual({ cancel: true })
    })

    test('cancels the request when its tab starts another navigation', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      void containerRequestHandler(
        request({ cookieStoreId: containerA, requestId: 'request-2', url: urls[containerA] })
      )
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
    })

    test('cancels the request when its tab closes', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Act
      onTabRemoved?.(2, { isWindowClosing: false, windowId: 1 })
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
    })

    test('ignores a decision with an unknown token', async () => {
      // Arrange
      const responsePromise = containerRequestHandler(post())
      await flush()
      decideHeldSubmission('forged-token', 'send')

      // Act
      decideHeldSubmission(promptToken(), 'cancel')
      const response = await responsePromise

      // Assert
      expect(response).toEqual({ cancel: true })
    })

    test('marks the tab in its sidebar while the decision is pending', async () => {
      // Arrange
      ipc.isConnected.mockReturnValue(true)
      ipc.sidebar.mockResolvedValue(undefined)

      // Act
      const responsePromise = containerRequestHandler(post())
      await flush()

      // Assert
      expect(ipc.sidebar).toHaveBeenCalledWith(1, 'setTabSubmissionPending', 2, true)
      decideHeldSubmission(promptToken(), 'cancel')
      await responsePromise
      expect(ipc.sidebar).toHaveBeenCalledWith(1, 'setTabSubmissionPending', 2, false)
    })
  })

  test('opens a link from a container with include rules to an unclaimed URL in the default container', async () => {
    // Arrange
    loadReopenRules({ [containerA]: { include: ['site1.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA, initialNavigationPending: true })
    const info = request({ cookieStoreId: containerA, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(tabs.reopenTab).toHaveBeenCalledWith(tabs.byId[2], urls[defaultContainer], undefined, {
      preserveSource: false,
    })
    expect(response).toEqual({ cancel: true })
  })

  test('cancels a request for an owned URL when its replacement cannot be created', async () => {
    // Arrange
    loadReopenRules({ [containerB]: { include: ['site2.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA })
    tabs.reopenTab.mockRejectedValue(new Error('Invalid cookieStoreId'))
    const info = request({ cookieStoreId: containerA, url: urls[containerB] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(response).toEqual({ cancel: true })
  })

  test('allows an excluded request when its replacement cannot be created', async () => {
    // Arrange
    loadReopenRules({ [containerA]: { exclude: ['example.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA })
    tabs.reopenTab.mockRejectedValue(new Error('Window closed'))
    const info = request({ cookieStoreId: containerA, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(response).toBeUndefined()
  })

  test('cancels a request for an owned URL when its tab cannot be resolved', async () => {
    // Arrange
    vi.useFakeTimers()
    loadReopenRules({ [containerB]: { include: ['site2.com'] } })
    browser.tabs.get = vi.fn().mockRejectedValue(new Error('Invalid tab ID'))
    const info = request({ cookieStoreId: containerA, url: urls[containerB] })

    // Act
    const responsePromise = containerRequestHandler(info)
    await vi.runAllTimersAsync()
    const response = await responsePromise

    // Assert
    vi.useRealTimers()
    expect(response).toEqual({ cancel: true })
    expect(tabs.reopenTab).not.toHaveBeenCalled()
  })

  test('stops waiting for a tab that never appears', async () => {
    // Arrange
    vi.useFakeTimers()
    browser.tabs.get = vi.fn().mockRejectedValue(new Error('Invalid tab ID'))

    // Act
    const resultPromise = resolveRequestTab(2)
    await vi.runAllTimersAsync()
    const result = await resultPromise

    // Assert
    vi.useRealTimers()
    expect(result).toBeUndefined()
  })

  test('routes a manually reopened tab to the container that owns its URL', async () => {
    // Arrange
    loadReopenRules({ [containerB]: { include: ['site2.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA, preventAutoReopening: true })
    const info = request({ cookieStoreId: containerA, url: urls[containerB] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(tabs.reopenTab).toHaveBeenCalledWith(tabs.byId[2], urls[containerB], containerB, {
      preserveSource: false,
    })
    expect(response).toEqual({ cancel: true })
  })

  test('keeps a manually reopened tab in a container that excludes its URL', async () => {
    // Arrange
    loadReopenRules({ [containerA]: { exclude: ['example.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA, preventAutoReopening: true })
    const info = request({ cookieStoreId: containerA, url: urls[defaultContainer] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    expect(tabs.reopenTab).not.toHaveBeenCalled()
    expect(response).toBeUndefined()
  })

  test('routes an owned URL during a temporary manual-routing override', async () => {
    // Arrange
    loadReopenRules({ [containerB]: { include: ['site2.com'] } })
    tabs.byId[2] = tab({ cookieStoreId: containerA })
    disableAutoReopening(containerA, 1000)
    const info = request({ cookieStoreId: containerA, url: urls[containerB] })

    // Act
    const response = await containerRequestHandler(info)

    // Assert
    enableAutoReopening([])
    expect(tabs.reopenTab).toHaveBeenCalledWith(tabs.byId[2], urls[containerB], containerB, {
      preserveSource: false,
    })
    expect(response).toEqual({ cancel: true })
  })

  test('selects the proxy configured for the routed container', () => {
    const proxy: browser.proxy.ProxyInfo = { host: 'proxy.example', port: '8080', type: 'http' }
    containersProxies[containerA] = proxy

    const result = proxyReqHandler({
      cookieStoreId: containerA,
      documentUrl: '',
      frameId: 0,
      fromCache: false,
      incognito: false,
      method: 'GET',
      originUrl: '',
      parentFrameId: -1,
      requestId: 'proxy-request',
      tabId: 2,
      thirdParty: false,
      timeStamp: 0,
      type: 'main_frame',
      url: urls[containerA],
    })
    delete containersProxies[containerA]

    expect(result).toBe(proxy)
  })
})

describe('container routing at browser startup', () => {
  const rulesKey = 'containerRoutingRules'
  const containerB = 'firefox-container-b'
  const ownedRequest = () =>
    request({ cookieStoreId: 'firefox-default', url: 'https://b.com/page' })
  const storedRules = (includes: [string, string][]) =>
    JSON.stringify({ includes, excludes: [], names: { [containerB]: 'B' } })

  async function freshWebReq() {
    vi.resetModules()
    return await import('src/services/web-req.bg')
  }

  beforeEach(() => {
    localStorage.clear()
    setWebRequest(webRequestStub())
    Object.defineProperty(browser.proxy, 'onRequest', { configurable: true, value: eventStub() })
    tabs.byId = { 2: tab({ cookieStoreId: 'firefox-default' }) }
    tabs.reopenTab.mockReset().mockResolvedValue(true)
    tabs.waitForReady.mockReset().mockResolvedValue(undefined)
  })

  afterEach(() => {
    setWebRequest(undefined)
  })

  test.each([
    ['with', storedRules([[containerB, 'b.com']])],
    ['without', null],
  ])('listens during startup %s stored rules', (_, stored) => {
    // Arrange
    if (stored) localStorage.setItem(rulesKey, stored)

    // Act
    listenToContainerRequestsAtStartup()

    // Assert
    expect(browser.webRequest.onBeforeRequest.addListener).toHaveBeenCalledWith(
      containerRequestHandler,
      { urls: ['<all_urls>'], incognito: false, types: ['main_frame'] },
      ['blocking']
    )
  })

  test('routes a startup request with the rules stored by the previous session', async () => {
    // Arrange
    localStorage.setItem(rulesKey, storedRules([[containerB, 'b.com']]))
    const FreshWebReq = await freshWebReq()
    FreshWebReq.listenToContainerRequestsAtStartup()

    // Act
    const response = await FreshWebReq.containerRequestHandler(ownedRequest())

    // Assert
    expect(response).toEqual({ cancel: true })
    expect(tabs.reopenTab).toHaveBeenCalledWith(tabs.byId[2], 'https://b.com/page', containerB, {
      preserveSource: false,
    })
  })

  test('does not route startup requests without stored rules', async () => {
    // Arrange
    const FreshWebReq = await freshWebReq()
    FreshWebReq.listenToContainerRequestsAtStartup()

    // Act
    const response = FreshWebReq.containerRequestHandler(ownedRequest())

    // Assert
    expect(response).toBeUndefined()
  })

  test('ignores stored rules it cannot parse', async () => {
    // Arrange
    localStorage.setItem(rulesKey, '{"includes": "b.com"}')
    const FreshWebReq = await freshWebReq()
    FreshWebReq.listenToContainerRequestsAtStartup()

    // Act
    const response = FreshWebReq.containerRequestHandler(ownedRequest())

    // Assert
    expect(response).toBeUndefined()
  })

  test('waits for the tab list before rerouting a startup request', async () => {
    // Arrange
    let markTabsReady = (): void => {}
    tabs.waitForReady.mockReturnValue(new Promise<void>(resolve => (markTabsReady = resolve)))
    localStorage.setItem(rulesKey, storedRules([[containerB, 'b.com']]))
    const FreshWebReq = await freshWebReq()
    FreshWebReq.listenToContainerRequestsAtStartup()

    // Act
    const responsePromise = FreshWebReq.containerRequestHandler(ownedRequest())
    await new Promise(resolve => setTimeout(resolve, 0))
    const reopenedBeforeReady = tabs.reopenTab.mock.calls.length
    markTabsReady()
    await responsePromise

    // Assert
    expect(reopenedBeforeReady).toBe(0)
    expect(tabs.reopenTab).toHaveBeenCalledTimes(1)
  })

  test('drops a reroute whose tab started another request while tabs loaded', async () => {
    // Arrange
    let markTabsReady = (): void => {}
    tabs.waitForReady.mockReturnValue(new Promise<void>(resolve => (markTabsReady = resolve)))
    localStorage.setItem(rulesKey, storedRules([[containerB, 'b.com']]))
    const FreshWebReq = await freshWebReq()
    FreshWebReq.listenToContainerRequestsAtStartup()
    const firstResponse = FreshWebReq.containerRequestHandler(ownedRequest())
    await new Promise(resolve => setTimeout(resolve, 0))

    // Act
    void FreshWebReq.containerRequestHandler(
      request({ cookieStoreId: 'firefox-default', requestId: 'request-2' })
    )
    markTabsReady()
    const response = await firstResponse

    // Assert
    expect(response).toEqual({ cancel: true })
    expect(tabs.reopenTab).not.toHaveBeenCalled()
  })

  test('stores the rules for the next browser start', () => {
    // Arrange
    Containers.reactive.byId = containersWithRules({ [containerB]: { include: ['b.com'] } })

    // Act
    updateReqHandlers()

    // Assert
    const stored = JSON.parse(localStorage.getItem(rulesKey) ?? '{}') as { includes: unknown }
    expect(stored.includes).toEqual([[containerB, 'b.com']])
  })

  test('forgets the stored rules once no rule needs them', () => {
    // Arrange
    localStorage.setItem(rulesKey, storedRules([[containerB, 'b.com']]))
    Settings.state.newTabCtxReopen = false
    Containers.reactive.byId = {}

    // Act
    updateReqHandlers()

    // Assert
    expect(localStorage.getItem(rulesKey)).toBeNull()
  })

  test('keeps listening after container routing turns off', () => {
    // Arrange
    vi.mocked(browser.webRequest.onBeforeRequest.hasListener).mockReturnValue(true)
    Settings.state.newTabCtxReopen = false
    Containers.reactive.byId = {}

    // Act
    updateReqHandlers()

    // Assert
    expect(browser.webRequest.onBeforeRequest.removeListener).not.toHaveBeenCalled()
  })
})
