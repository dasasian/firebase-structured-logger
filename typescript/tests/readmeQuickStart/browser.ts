declare global {
  interface ImportMeta {
    readonly env: Record<string, string | undefined>
  }
}

import { initLogger, setupGlobalErrorHandler, sendFeedback } from '../../src/client/index.js'
import { enableActions } from '../../src/client/actions.js'
import { enableNavigation } from '../../src/client/navigation.js'
import { getFunctions, httpsCallable } from 'firebase/functions'

export const logger = initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsCallable(getFunctions(), 'logFrontendEvent'),
})

setupGlobalErrorHandler()
enableNavigation()
enableActions()

export function sendReport(text: string, screenshot: Blob) {
  sendFeedback(text, { attachments: { screenshot } })
}
