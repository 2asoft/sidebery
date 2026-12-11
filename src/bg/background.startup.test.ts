import { beforeEach, describe, expect, test, vi } from 'vitest'

const never = () => new Promise<void>(() => {})

vi.mock('src/services/ipc', () => ({
  setInstanceType: vi.fn(),
  registerActions: vi.fn(),
  setupGlobalMessageListener: vi.fn(),
  setupConnectionListener: vi.fn(),
  onConnected: vi.fn(),
  onDisconnectedType: vi.fn(),
  sendToSidebar: vi.fn(),
}))
vi.mock('src/services/ippc.addon', () => ({ setInstanceType: vi.fn() }))
vi.mock('src/services/logs', () => ({
  setInstanceType: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  err: vi.fn(),
}))
vi.mock('src/services/info.bg', () => ({
  setInstanceType: vi.fn(),
  loadVersionInfo: vi.fn(never),
  saveVersion: vi.fn(),
  versionToInt: vi.fn(),
  getProfileId: vi.fn(),
}))
vi.mock('src/services/windows.bg', () => ({
  byId: new Map(),
  load: vi.fn(never),
  setupWindowsListeners: vi.fn(),
  createWithTabs: vi.fn(),
  isWindowTabsLocked: vi.fn(),
}))
vi.mock('src/services/containers.bg', () => ({
  load: vi.fn(never),
  getContainers: vi.fn(),
  setContainers: vi.fn(),
  createAndSave: vi.fn(),
  removeAndSave: vi.fn(),
  importContainers: vi.fn(),
}))
vi.mock('src/services/settings.bg', () => ({
  state: {},
  load: vi.fn(never),
  setupSettingsChangeListener: vi.fn(),
}))
vi.mock('src/services/tabs.bg', () => ({
  byId: {},
  cacheByWin: {},
  load: vi.fn(never),
  setupListeners: vi.fn(),
  cacheTabsData: vi.fn(),
  getGroupPageInitData: vi.fn(),
  getPlaceholderPageInitData: vi.fn(),
  tabsApiProxy: vi.fn(),
  getSidebarTabs: vi.fn(),
  detachSidebarTabs: vi.fn(),
  openTabs: vi.fn(),
  initInternalPageScripts: vi.fn(),
  waitForReady: vi.fn(() => Promise.resolve()),
}))
vi.mock('src/services/sidebar.bg', () => ({
  load: vi.fn(never),
  setupListeners: vi.fn(),
  setActivePanelId: vi.fn(),
}))
vi.mock('src/services/storage.bg', () => ({ setFromRemoteFg: vi.fn() }))
vi.mock('src/services/permissions.bg', () => ({ load: vi.fn(), setupListeners: vi.fn() }))
vi.mock('src/services/favicons.bg', () => ({ load: vi.fn(), saveFavicon: vi.fn() }))
vi.mock('src/services/menu.bg', () => ({
  setupListeners: vi.fn(),
  createBrowserActionMenu: vi.fn(),
}))
vi.mock('src/services/snapshots.bg', () => ({
  load: vi.fn(never),
  scheduleSnapshots: vi.fn(),
  saveSnapshots: vi.fn(),
  saveLegacySnapshots: vi.fn(),
  getSnapshotsInfo: vi.fn(),
  getSnapshot: vi.fn(),
  getAllSnapshots: vi.fn(),
  createSnapshot: vi.fn(),
  addSnapshot: vi.fn(),
  removeSnapshot: vi.fn(),
  openWindows: vi.fn(),
}))
vi.mock('src/services/sync.bg', () => ({
  save: vi.fn(),
  saveTabs: vi.fn(),
  Google: { saveProfileInfo: vi.fn(), removeByType: vi.fn(), removeCachedId: vi.fn() },
  Firefox: { remove: vi.fn() },
  remove: vi.fn(),
  removeByType: vi.fn(),
  getData: vi.fn(),
  load: vi.fn(),
}))
vi.mock('src/services/omnibox.bg', () => ({ setupListeners: vi.fn(), load: vi.fn() }))
vi.mock('src/services/styles.bg', () => ({ setupListeners: vi.fn(), load: vi.fn() }))

describe('background startup listener registration', () => {
  beforeEach(() => {
    vi.resetModules()
    const addListener = vi.fn()
    const hasListener = vi.fn(() => false)
    const removeListener = vi.fn()
    Object.defineProperty(browser, 'webRequest', {
      configurable: true,
      value: {
        onBeforeRequest: { addListener, hasListener, removeListener },
        onErrorOccurred: {
          addListener: vi.fn(),
          hasListener: vi.fn(() => false),
          removeListener: vi.fn(),
        },
      },
    })
    Object.defineProperty(browser.tabs, 'onRemoved', {
      configurable: true,
      value: { addListener: vi.fn(), hasListener: vi.fn(() => false), removeListener: vi.fn() },
    })
  })

  test('registers the blocking webRequest.onBeforeRequest listener synchronously before any await', async () => {
    await import('src/bg/background')

    expect(browser.webRequest.onBeforeRequest.addListener).toHaveBeenCalledTimes(1)
    expect(browser.webRequest.onBeforeRequest.addListener).toHaveBeenCalledWith(
      expect.any(Function),
      { incognito: false, types: ['main_frame'], urls: ['<all_urls>'] },
      ['blocking']
    )
  })
})
