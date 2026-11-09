import { afterEach, describe, expect, test } from 'vitest'
import * as Tabs from 'src/services/tabs.fg'
import { addMTab, resetMTabs } from 'src/defaults/mocks.tabs.fg'

describe('Tabs.setTabSubmissionPending()', () => {
  afterEach(() => {
    resetMTabs()
  })

  test('marks a tab whose form submission waits for a decision', () => {
    // Arrange
    const tab = addMTab({ id: 7 })

    // Act
    Tabs.setTabSubmissionPending(7, true)

    // Assert
    expect(tab.reactive.submissionPending).toBe(true)
  })

  test('clears the mark once the decision is made', () => {
    // Arrange
    const tab = addMTab({ id: 7 })
    Tabs.setTabSubmissionPending(7, true)

    // Act
    Tabs.setTabSubmissionPending(7, false)

    // Assert
    expect(tab.reactive.submissionPending).toBe(false)
  })
})
