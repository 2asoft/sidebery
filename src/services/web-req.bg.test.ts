import { describe, expect, test, vi } from 'vitest'
import type { BgTab } from 'src/types'

vi.mock('src/services/tabs.bg', () => ({
  byId: {} as Record<ID, BgTab>,
  reopenTab: vi.fn(),
  showProxyBadge: vi.fn(),
  hideProxyBadge: vi.fn(),
}))

import { getContainerRequestRoute } from 'src/services/web-req.bg'

describe('container request routing', () => {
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
})
