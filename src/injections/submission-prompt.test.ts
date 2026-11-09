import { afterEach, describe, expect, test, vi } from 'vitest'
import { createSubmissionPromptBar } from 'src/injections/submission-prompt'

const data = {
  token: 'token',
  text: {
    message: '"Bank" container owns https://bank.example/pay.',
    openInOwner: 'Open this page in "Bank"',
    send: 'Send from "Personal"',
    cancel: 'Cancel',
  },
}

describe('createSubmissionPromptBar()', () => {
  test('shows the message and one button per choice', () => {
    // Arrange
    const onChoice = vi.fn()

    // Act
    const bar = createSubmissionPromptBar(data, onChoice)

    // Assert
    expect(bar.textContent).toContain(data.text.message)
    const choices = Array.from(bar.querySelectorAll('button')).map(b => b.dataset.choice)
    expect(choices).toEqual(['openInOwner', 'send', 'cancel'])
  })

  test('ignores clicks that page scripts dispatch', () => {
    // Arrange
    const onChoice = vi.fn()
    const bar = createSubmissionPromptBar(data, onChoice)
    const send = bar.querySelector<HTMLButtonElement>('button[data-choice="send"]')

    // Act
    send?.click()

    // Assert
    expect(onChoice).not.toHaveBeenCalled()
  })
})

describe('submission prompt in the page', () => {
  async function showPrompt(token: string): Promise<Element | null> {
    window.sideberySubmissionPrompt = { ...data, token }
    vi.resetModules()
    await import('src/injections/submission-prompt')
    return document.documentElement.lastElementChild
  }

  afterEach(() => {
    window.removeSideberySubmissionPrompt?.()
  })

  test("keeps a prompt when asked to remove another submission's prompt", async () => {
    // Arrange
    const host = await showPrompt('token-b')

    // Act
    window.removeSideberySubmissionPrompt?.('token-a')

    // Assert
    expect(host?.isConnected).toBe(true)
  })

  test('removes its own prompt', async () => {
    // Arrange
    const host = await showPrompt('token-b')

    // Act
    window.removeSideberySubmissionPrompt?.('token-b')

    // Assert
    expect(host?.isConnected).toBe(false)
  })

  test('reattaches the prompt when the page removes it', async () => {
    // Arrange
    const host = await showPrompt('token-b')

    // Act
    host?.remove()
    await new Promise(resolve => setTimeout(resolve, 0))

    // Assert
    expect(host?.isConnected).toBe(true)
  })
})
