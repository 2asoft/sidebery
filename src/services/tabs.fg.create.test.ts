import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import * as D from 'src/defaults'
import * as Tabs from 'src/services/tabs.fg'
import * as Containers from 'src/services/containers'
import { MTab, addMTab, resetMTabs } from 'src/defaults/mocks.tabs.fg'
import { addMPanel, resetMSidebar } from 'src/defaults/mocks.sidebar.fg'

const containerA = 'firefox-container-a'

function tabsPanel(newTabCtx: string) {
  return { ...D.TABS_PANEL_STATE, id: 'panel', newTabCtx }
}

function newTabFixture(cookieStoreId = D.DEFAULT_CONTAINER_ID) {
  return new MTab({ id: 7, cookieStoreId })
}

describe('Tabs.getNewTabPanelContainer()', () => {
  afterEach(() => {
    Containers.reactive.byId = {}
  })

  test('assigns the panel container to a new default-container tab', () => {
    // Arrange
    Containers.reactive.byId = { [containerA]: { ...D.DEFAULT_CONTAINER, id: containerA } }
    const options = { tab: newTabFixture(), panel: tabsPanel(containerA) }

    // Act
    const containerId = Tabs.getNewTabPanelContainer({
      ...options,
      restored: false,
      reopened: false,
    })

    // Assert
    expect(containerId).toBe(containerA)
  })

  test('does not assign a container to a restored tab', () => {
    // Arrange
    Containers.reactive.byId = { [containerA]: { ...D.DEFAULT_CONTAINER, id: containerA } }
    const options = { tab: newTabFixture(), panel: tabsPanel(containerA) }

    // Act
    const containerId = Tabs.getNewTabPanelContainer({
      ...options,
      restored: true,
      reopened: false,
    })

    // Assert
    expect(containerId).toBeUndefined()
  })

  test('does not assign a container to a tab reopened by container routing', () => {
    // Arrange
    Containers.reactive.byId = { [containerA]: { ...D.DEFAULT_CONTAINER, id: containerA } }
    const options = { tab: newTabFixture(), panel: tabsPanel(containerA) }

    // Act
    const containerId = Tabs.getNewTabPanelContainer({
      ...options,
      restored: false,
      reopened: true,
    })

    // Assert
    expect(containerId).toBeUndefined()
  })

  test('does not assign a container that no longer exists', () => {
    // Arrange
    const options = { tab: newTabFixture(), panel: tabsPanel(containerA) }

    // Act
    const containerId = Tabs.getNewTabPanelContainer({
      ...options,
      restored: false,
      reopened: false,
    })

    // Assert
    expect(containerId).toBeUndefined()
  })
})

describe('Tabs.takeNewTabContainer()', () => {
  beforeEach(() => {
    Containers.reactive.byId = { [containerA]: { ...D.DEFAULT_CONTAINER, id: containerA } }
    addMPanel({ id: 'panel-a', newTabCtx: containerA })
    addMPanel({ id: 'panel-b', newTabCtx: 'none' })
  })

  afterEach(() => {
    resetMTabs()
    resetMSidebar()
    Containers.reactive.byId = {}
  })

  test('hands over the panel container of a known tab', async () => {
    // Arrange
    addMTab({ id: 7, panelId: 'panel-a', reopenOnFirstRequestInContainer: containerA })

    // Act
    const containerId = await Tabs.takeNewTabContainer(7)

    // Assert
    expect(containerId).toBe(containerA)
  })

  test('hands over the panel container only once', async () => {
    // Arrange
    addMTab({ id: 7, panelId: 'panel-a', reopenOnFirstRequestInContainer: containerA })
    await Tabs.takeNewTabContainer(7)

    // Act
    const containerId = await Tabs.takeNewTabContainer(7)

    // Assert
    expect(containerId).toBeNull()
  })

  test('waits for the sidebar to process a newly created tab', async () => {
    // Arrange
    const pending = Tabs.takeNewTabContainer(7)
    addMTab({ id: 7, panelId: 'panel-a', reopenOnFirstRequestInContainer: containerA })

    // Act
    Tabs.notifyTabCreated(7)
    const containerId = await pending

    // Assert
    expect(containerId).toBe(containerA)
  })

  test('does not hand over the container of a panel the tab left', async () => {
    // Arrange
    addMTab({ id: 7, panelId: 'panel-b', reopenOnFirstRequestInContainer: containerA })

    // Act
    const containerId = await Tabs.takeNewTabContainer(7)

    // Assert
    expect(containerId).toBeNull()
  })

  test('does not hand over a container the panel no longer assigns', async () => {
    // Arrange
    addMTab({ id: 7, panelId: 'panel-a', reopenOnFirstRequestInContainer: 'firefox-container-old' })

    // Act
    const containerId = await Tabs.takeNewTabContainer(7)

    // Assert
    expect(containerId).toBeNull()
  })

  test('answers for a new tab the sidebar skips', async () => {
    // Arrange
    const pending = Tabs.takeNewTabContainer(7)

    // Act
    Tabs.notifyTabSkipped(7)
    const containerId = await Promise.race([
      pending,
      new Promise(resolve => setTimeout(() => resolve('still waiting'), 50)),
    ])

    // Assert
    expect(containerId).toBeNull()
  })

  test('answers for a skipped tab after the sidebar has moved on', async () => {
    // Arrange
    Tabs.notifyTabSkipped(7)

    // Act
    const containerId = await Tabs.takeNewTabContainer(7)

    // Assert
    expect(containerId).toBeNull()
  })

  test('reports a tab the sidebar does not know yet', async () => {
    // Arrange
    vi.useFakeTimers()
    const pending = Tabs.takeNewTabContainer(7)

    // Act
    await vi.runAllTimersAsync()
    const containerId = await pending

    // Assert
    vi.useRealTimers()
    expect(containerId).toBeUndefined()
  })
})
