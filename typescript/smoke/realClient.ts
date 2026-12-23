/**
 * The real `/client` logger, run in jsdom, sending to one receiver: the deployed `fslSmokeClient`
 * callable, or a receiver at an address through `httpsLogFunction`.
 *
 * Started by `smoke/clientRuns.ts` as a child process, so jsdom's globals never exist in the
 * process that talks to Google. Everything it needs arrives in the environment; it prints
 * nothing that holds an address or a token and exits non-zero if any send failed.
 * `swift/live/` does the same with the iOS client.
 */

import { jsdomWindow, setVisibility } from '../tests/browserStubs.js'
import { initLogger } from '../src/client/logger.js'
import { httpsLogFunction } from '../src/client/httpsLogFunction.js'
import { bc } from '../src/client/breadcrumbs.js'
import { enableActions } from '../src/client/actions.js'
import { navigatedTo } from '../src/client/navigation.js'
import type { LogPayload } from '../src/shared/types.js'

const SCREEN = 'Checkout'
const ATTEMPTS_PER_PATH = 4
const ENTRIES_EXPECTED = 10
const SECONDS_ALLOWED = 180
const SECONDS_BEFORE_THE_LATE_ENTRY_GOES = 10

function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`${name} is not set`)
  return value
}

const env = {
  url: requiredEnv('FSL_SMOKE_URL'),
  form: requiredEnv('FSL_SMOKE_FORM'),
  token: process.env.FSL_SMOKE_TOKEN,
  appId: requiredEnv('FSL_SMOKE_APP_ID'),
  releaseId: requiredEnv('FSL_SMOKE_RELEASE_ID'),
  runId: requiredEnv('FSL_SMOKE_RUN_ID'),
  errorMessage: requiredEnv('FSL_SMOKE_ERROR_MESSAGE'),
  lateMessage: requiredEnv('FSL_SMOKE_LATE_MESSAGE'),
  feedbackText: requiredEnv('FSL_SMOKE_FEEDBACK_TEXT'),
  fileName: requiredEnv('FSL_SMOKE_FILE_NAME'),
}

let delivered = 0
let failed = 0
let hasRefusedTheLateEntry = false

async function postToCallable(payload: LogPayload): Promise<void> {
  const res = await fetch(env.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: payload }),
  })
  if (!res.ok) throw new Error(`the callable answered ${res.status}`)
}

const deliver = env.form === 'callable' ? postToCallable : httpsLogFunction(env.url, () => env.token)

/**
 * The first attempt of the late entry is refused, as a send fails when the browser is offline,
 * so that fsl sends it again later with its own time.
 */
async function logFunction(payload: LogPayload): Promise<void> {
  if (payload.message === env.lateMessage && !hasRefusedTheLateEntry) {
    hasRefusedTheLateEntry = true
    throw new Error('refused once, on purpose')
  }
  try {
    await deliver(payload)
  } catch (err) {
    failed++
    throw err
  }
  delivered++
}

const logger = initLogger<{ smokeRunId: string; smokeWrittenAt: string }>({
  appId: env.appId,
  releaseId: env.releaseId,
  minSeverity: 'DEBUG',
  logFunction,
})
logger.setUser('smoke-user', { smokeRunId: env.runId })
enableActions()

const page = jsdomWindow.document
page.body.innerHTML = `
  <button id="edit-quantity" data-fsl-action="edit_quantity">Edit quantity</button>
  <button id="place-order" data-fsl-action="tap_place_order">Place order</button>
`

function clickMarkedButton(id: string): void {
  const button = page.getElementById(id)
  if (!button) throw new Error(`no #${id} on the page`)
  button.click()
}

function failCheckout(): void {
  logger.error(new Error(env.errorMessage))
}

function actionsInCode(): void {
  bc.action('apply_discount')
  bc.action('tap_place_order')
  failCheckout()
}

function actionsFromMarkup(): void {
  clickMarkedButton('edit-quantity')
  clickMarkedButton('place-order')
  failCheckout()
}

function arriveOnTheScreenAndTry(path: () => void): void {
  navigatedTo(SCREEN)
  path()
}

const seconds = (count: number) => new Promise((resolve) => setTimeout(resolve, count * 1000))

async function main(): Promise<void> {
  for (const path of [actionsInCode, actionsFromMarkup]) {
    for (let attempt = 0; attempt < ATTEMPTS_PER_PATH; attempt++) arriveOnTheScreenAndTry(path)
  }
  logger.sendFeedback(env.feedbackText, { attachments: { [env.fileName]: env.feedbackText } })
  logger.warning(env.lateMessage, { smokeWrittenAt: String(Date.now()) })

  await seconds(SECONDS_BEFORE_THE_LATE_ENTRY_GOES)
  setVisibility('hidden')
  for (let waited = 0; waited < SECONDS_ALLOWED && delivered < ENTRIES_EXPECTED; waited++) await seconds(1)

  if (failed > 0) throw new Error(`${failed} sends failed`)
  if (delivered < ENTRIES_EXPECTED) throw new Error(`only ${delivered} of ${ENTRIES_EXPECTED} entries were sent`)
  console.log('the web client sent every entry')
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exitCode = 1
  })
  .finally(() => process.exit())
