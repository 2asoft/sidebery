import { InstanceType } from 'src/enums'
import type { HeldSubmissionChoice } from 'src/services/web-req.bg'

export interface SubmissionPromptData {
  token: string
  text: {
    message: string
    openInOwner: string
    send: string
    cancel: string
  }
}

export type SubmissionChoiceHandler = (choice: HeldSubmissionChoice) => void

const BAR_STYLE = `
  all: initial;
  box-sizing: border-box;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  color-scheme: light dark;
  background: Canvas;
  color: CanvasText;
  border-bottom: 1px solid GrayText;
  box-shadow: 0 1px 8px #0004;
  font: 14px/1.4 system-ui, sans-serif;
`
const MESSAGE_STYLE = 'all: initial; flex: 1 1 320px; color: inherit; font: inherit;'
const BUTTON_STYLE = `
  all: initial;
  padding: 4px 10px;
  border: 1px solid GrayText;
  border-radius: 4px;
  background: ButtonFace;
  color: ButtonText;
  font: inherit;
  cursor: pointer;
`

/**
 * Build the prompt bar. Only clicks the user makes reach onChoice: page
 * scripts can dispatch synthetic clicks, but those are not trusted events.
 */
export function createSubmissionPromptBar(
  data: SubmissionPromptData,
  onChoice: SubmissionChoiceHandler
): HTMLElement {
  const bar = document.createElement('div')
  bar.setAttribute('role', 'alertdialog')
  bar.style.cssText = BAR_STYLE

  const message = document.createElement('span')
  message.style.cssText = MESSAGE_STYLE
  message.textContent = data.text.message
  bar.appendChild(message)

  const buttons: [string, HeldSubmissionChoice][] = [
    [data.text.openInOwner, 'openInOwner'],
    [data.text.send, 'send'],
    [data.text.cancel, 'cancel'],
  ]
  for (const [label, choice] of buttons) {
    const button = document.createElement('button')
    button.type = 'button'
    button.dataset.choice = choice
    button.style.cssText = BUTTON_STYLE
    button.textContent = label
    button.addEventListener('click', event => {
      if (event.isTrusted) onChoice(choice)
    })
    bar.appendChild(button)
  }

  return bar
}

function showSubmissionPrompt(data: SubmissionPromptData): void {
  window.removeSideberySubmissionPrompt?.()

  // The closed shadow root and the isTrusted check stop page scripts from
  // clicking the bar, but the host element lives in the page: a hostile page
  // can restyle it or draw over it and mislead a real click onto "Send".
  // Opening in the owner container and cancelling are safe either way.
  const host = document.createElement('div')
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; inset: 0 0 auto 0;'
  const shadow = host.attachShadow({ mode: 'closed' })

  // The request stays held until the user answers, so the page must not be
  // able to make the prompt disappear.
  const keepAttached = new MutationObserver(() => {
    if (!host.isConnected) document.documentElement.appendChild(host)
  })
  keepAttached.observe(document.documentElement, { childList: true })

  // Without a token: remove the current prompt. With one: only that
  // submission's prompt, so a late cleanup cannot remove a newer prompt.
  const remove = (token?: string) => {
    if (token !== undefined && token !== data.token) return
    keepAttached.disconnect()
    host.remove()
    window.removeSideberySubmissionPrompt = undefined
  }
  const onChoice: SubmissionChoiceHandler = choice => {
    remove()
    void browser.runtime.sendMessage({
      dstType: InstanceType.bg,
      action: 'decideHeldSubmission',
      args: [data.token, choice],
    })
  }

  shadow.appendChild(createSubmissionPromptBar(data, onChoice))
  document.documentElement.appendChild(host)
  window.removeSideberySubmissionPrompt = remove
}

if (window.sideberySubmissionPrompt) {
  showSubmissionPrompt(window.sideberySubmissionPrompt)
  window.sideberySubmissionPrompt = undefined
}
