import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { BgTab } from 'src/types'
import * as Settings from 'src/services/settings'

vi.mock('src/services/tabs.bg', () => ({
  byId: {} as Record<ID, BgTab>,
  reopenTab: vi.fn(),
  showProxyBadge: vi.fn(),
  hideProxyBadge: vi.fn(),
  isEmptyTabUrl: (url: string) =>
    url === '' || url.startsWith('about:blank') || url.startsWith('about:newtab'),
}))

import {
  containersProxies,
  getContainerRequestAction,
  getContainerRequestRoute,
  proxyReqHandler,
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

describe('container request routing', () => {
  beforeEach(() => {
    Settings.state.containerReopenPreserveSource = false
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

  test('leaves an unmatched URL in its source container without an exclude rule', () => {
    // Arrange
    const url = urls[defaultContainer]

    // Act
    const route = getContainerRequestRoute(containerA, url, includeRules, {})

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
      Settings.state.containerReopenPreserveSource = true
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

  test('routes a non-GET request for a URL owned by another container', () => {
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
    expect(action).toEqual({
      type: 'reroute',
      targetContainerId: containerB,
      preserveSource: false,
    })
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
