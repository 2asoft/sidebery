import { describe, expect, test } from 'vitest'
import { getInitialNavigationPending } from 'src/services/tabs.bg'

describe('initial navigation state', () => {
  test('remains pending after an empty page completes', () => {
    // Arrange
    const url = 'about:blank'

    // Act
    const pending = getInitialNavigationPending(true, url, 'complete')

    // Assert
    expect(pending).toBe(true)
  })

  test('remains pending while the entered URL starts loading', () => {
    // Arrange
    const url = 'https://site1.com/page'

    // Act
    const pending = getInitialNavigationPending(true, url, 'loading')

    // Assert
    expect(pending).toBe(true)
  })

  test('finishes after a non-empty page completes', () => {
    // Arrange
    const url = 'https://site1.com/page'

    // Act
    const pending = getInitialNavigationPending(true, url, 'complete')

    // Assert
    expect(pending).toBe(false)
  })
})
