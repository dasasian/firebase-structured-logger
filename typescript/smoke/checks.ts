/**
 * The checks of the live test that need nothing but the entries: `run.ts` holds them against
 * what Google stored, and `local.ts` against what local servers printed.
 */

export interface SmokeEntryData {
  message?: string
  stack_trace?: string
  serviceContext?: { service?: string; version?: string }
  error?: { message?: string; name?: string; stack?: string; cause?: string; nativeStack?: string }
  breadcrumbs?: Array<{ type: string; name: string }>
  context?: Record<string, unknown>
  [key: string]: unknown
}

export interface SmokeEntryMeta {
  severity?: string
  labels?: Record<string, string | undefined>
  trace?: string
  timestamp?: string
  textPayload?: string
  errorGroups?: Array<{ id?: string }>
  [key: string]: unknown
}

export interface SmokeEntry {
  data?: SmokeEntryData
  metadata?: SmokeEntryMeta
  errorGroups?: Array<{ id?: string }>
}

export type Check = (name: string, condition: boolean, detail?: string) => void

export type ClientName = 'web' | 'ios' | 'android'
export type ReceiverName = 'callable' | 'go'

/** One client sending to one receiver, and the words its entries are known by. */
export interface ClientRun {
  client: ClientName
  receiver: ReceiverName
  runId: string
  errorMessage: string
  lateMessage: string
  feedbackText: string
  fileName: string
}

export function planClientRun(client: ClientName, receiver: ReceiverName, base: string): ClientRun {
  const runId = `${base}-${client}-${receiver}`
  return {
    client,
    receiver,
    runId,
    errorMessage: `[fsl-verify] ${client} via ${receiver} checkout failed ${runId}`,
    lateMessage: `[fsl-verify] ${client} via ${receiver} sent late ${runId}`,
    feedbackText: `[fsl-verify] ${client} via ${receiver} report ${runId}`,
    fileName: `client-note-${runId}.txt`,
  }
}

export interface ClientFacts {
  appId: string
  releaseId: string
  /** The content of a saved attachment, or undefined when it is not there. */
  savedFile(logId: string, fileName: string): Promise<string | undefined>
  /**
   * Given when the receiver reads the Android app's stacks with its uploaded R8 map: the top lines
   * the stack of its crash must then have, which hold calls that R8 put inside one another.
   */
  readCrashFrames?: string
}

const PATH_A_ACTIONS = ['apply_discount', 'tap_place_order']
const PATH_B_ACTIONS = ['edit_quantity', 'tap_place_order']
const FULL_COPIES = 6
const SUMMARIES = 2
const ENTRIES_OF_A_VISIT = FULL_COPIES + SUMMARIES + 2
const CRASH_MESSAGE = 'The app crashed'

/** The Android app ends its visit with an error that nothing catches, which arrives after its restart. */
export function entriesOfAClientRun(client: ClientName): number {
  return client === 'android' ? ENTRIES_OF_A_VISIT + 1 : ENTRIES_OF_A_VISIT
}

const SUMMARY_TIME_TOLERANCE_MS = 1_000
const LATE_TIME_TOLERANCE_MS = 2_000
const NATIVE_STACK_LINE = /^\S+ [0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12} 0x[0-9a-f]+( pc)?$/
const OS_VERSION = { ios: /^\d+\.\d+/, android: /^\d+/ }
const STACK_LINE_OF_A_SHORTENED_BUILD = /^\tat [\w.$]+\(r8-map-id-[0-9a-f]{64}:\d+\)$/m
const STACK_LINE_OF_THE_APP_AS_WRITTEN = /^\tat com\.dasasian\.fsl\.live\.[\w$.<>-]+\([\w]+\.kt:\d+\)$/m
export const ANDROID_APP = 'com.dasasian.fsl.live'

export function actionsSinceLastNav(entry: SmokeEntry): string[] {
  const crumbs = entry.data?.breadcrumbs ?? []
  const lastNavIndex = crumbs.map((crumb) => crumb.type).lastIndexOf('nav')
  return crumbs
    .slice(lastNavIndex + 1)
    .filter((crumb) => crumb.type === 'action')
    .map((crumb) => crumb.name)
}

function holdsTheWholeTrail(entry: SmokeEntry | undefined): boolean {
  const crumbs = entry?.data?.breadcrumbs ?? []
  const actions = crumbs.filter((crumb) => crumb.type === 'action').map((crumb) => crumb.name)
  return crumbs.some((crumb) => crumb.type === 'nav' && crumb.name.includes('Checkout'))
    && [...PATH_A_ACTIONS, ...PATH_B_ACTIONS].every((action) => actions.includes(action))
    && crumbs.some((crumb) => crumb.type === 'error')
}

function millisecondsApart(entry: SmokeEntry | undefined, expected: number): number {
  return Math.abs(Date.parse(entry?.metadata?.timestamp ?? '') - expected)
}

export async function checkClientRun(run: ClientRun, entries: SmokeEntry[], facts: ClientFacts, assert: Check): Promise<void> {
  const check: Check = (name, condition, detail) => assert(`${run.client} to ${run.receiver}: ${name}`, condition, detail)
  const labelsOf = (entry: SmokeEntry | undefined) => entry?.metadata?.labels ?? {}
  const messageOf = (entry: SmokeEntry) => String(entry.data?.message ?? '')
  const describeLabels = (wrong: SmokeEntry[]) => `${wrong.length} wrong, first: ${JSON.stringify(labelsOf(wrong[0]))}`
  const every = (name: string, of: SmokeEntry[], holds: (entry: SmokeEntry) => boolean) => {
    const wrong = of.filter((entry) => !holds(entry))
    check(name, of.length > 0 && wrong.length === 0, of.length === 0 ? 'no entries' : describeLabels(wrong))
  }

  const fullCopies = entries.filter((e) => labelsOf(e).repeatKey !== undefined)
  const summaries = entries.filter((e) => labelsOf(e).repeatOf !== undefined)
  const feedback = entries.filter((e) => messageOf(e) === run.feedbackText)
  const late = entries.filter((e) => messageOf(e) === run.lateMessage)

  const crashes = run.client === 'android' ? entries.filter((e) => messageOf(e) === CRASH_MESSAGE) : []
  const expected = entriesOfAClientRun(run.client)
  check(`${expected} entries arrived`, entries.length === expected, `got ${entries.length}`)
  every('every entry has the app, the release, the user, the run and an entry id', entries, (e) => {
    const labels = labelsOf(e)
    return labels.appId === facts.appId && labels.releaseId === facts.releaseId && labels.userId === 'smoke-user'
      && labels.smokeRunId === run.runId && !!labels.clientEntryId && labels.logId?.length === 26
  })
  check('no two entries share a clientEntryId',
    new Set(entries.map((e) => labelsOf(e).clientEntryId)).size === entries.length)
  every('every entry names the screen', entries, (e) => labelsOf(e).screen === 'Checkout')

  const keyOf = (entry: SmokeEntry) => labelsOf(entry).repeatKey
  const sameActions = (a: string[], b: string[]) => a.join() === b.join()
  const distinctKeys = (copies: SmokeEntry[]) => [...new Set(copies.map(keyOf))]
  check(`${FULL_COPIES} full copies arrived`, fullCopies.length === FULL_COPIES, `got ${fullCopies.length}`)
  check('they carry 2 distinct repeatKeys', distinctKeys(fullCopies).length === 2, `got ${distinctKeys(fullCopies).length}`)
  every('every full copy is an ERROR with its errorType and message', fullCopies, (e) =>
    e.metadata?.severity === 'ERROR' && !!labelsOf(e).errorType && messageOf(e) === run.errorMessage)
  for (const [name, actions] of [['A', PATH_A_ACTIONS], ['B', PATH_B_ACTIONS]] as const) {
    const copies = fullCopies.filter((e) => sameActions(actionsSinceLastNav(e), actions))
    const keys = distinctKeys(copies)
    check(`path ${name}: 3 full copies, one repeatKey, breadcrumbs show ${actions.join(' then ')}`,
      copies.length === 3 && keys.length === 1,
      `got ${copies.length} copies under ${keys.length} keys; actions seen: ${JSON.stringify(fullCopies.map(actionsSinceLastNav))}`)
    const ofPath = summaries.filter((e) => labelsOf(e).repeatOf === keys[0])
    check(`path ${name}: one summary points at its repeatKey`, keys.length === 1 && ofPath.length === 1, `got ${ofPath.length}`)
    check(`path ${name}: the summary counts 1 repeat`, labelsOf(ofPath[0]).repeatCount === '1',
      `got ${labelsOf(ofPath[0]).repeatCount}`)
  }
  check(`${SUMMARIES} summaries arrived`, summaries.length === SUMMARIES, `got ${summaries.length}`)
  every('every summary is a WARNING with the errorType of its error', summaries, (e) =>
    e.metadata?.severity === 'WARNING' && labelsOf(e).errorType === labelsOf(fullCopies[0]).errorType)
  every('every summary is filed at its lastSeen', summaries, (e) =>
    millisecondsApart(e, Date.parse(labelsOf(e).lastSeen ?? '')) <= SUMMARY_TIME_TOLERANCE_MS)

  const report = feedback[0]
  check('the feedback arrived once', feedback.length === 1, `got ${feedback.length}`)
  check('it is a NOTICE marked as feedback, with a file',
    report?.metadata?.severity === 'NOTICE' && labelsOf(report).feedback === 'true' && labelsOf(report).hasAttachments === 'true',
    `severity ${report?.metadata?.severity}, labels ${JSON.stringify(labelsOf(report))}`)
  check('the feedback carries the trail: the screen, both paths and the errors', holdsTheWholeTrail(report),
    `got ${JSON.stringify(report?.data?.breadcrumbs)}`)
  const logId = labelsOf(report).logId
  const content = logId === undefined ? undefined : await facts.savedFile(logId, run.fileName)
  check('its file is saved under its logId', content === run.feedbackText,
    content === undefined ? `no file ${run.fileName} under ${logId}` : `the content differs: ${content.slice(0, 80)}`)

  const sentLate = late[0]
  check('the entry whose first send failed arrived once', late.length === 1, `got ${late.length}`)
  check('it is marked sentLate, and no other entry but a crash is',
    labelsOf(sentLate).sentLate === 'true'
      && entries.every((e) => e === sentLate || crashes.includes(e) || labelsOf(e).sentLate === undefined),
    `marked: ${entries.filter((e) => labelsOf(e).sentLate !== undefined).map(messageOf).join(' | ')}`)
  check('it is filed at the time it was written, not the time it arrived',
    millisecondsApart(sentLate, Number(labelsOf(sentLate).smokeWrittenAt)) <= LATE_TIME_TOLERANCE_MS,
    `filed ${sentLate?.metadata?.timestamp}, written ${new Date(Number(labelsOf(sentLate).smokeWrittenAt) || 0).toISOString()}`)
  check('it carries the trail', holdsTheWholeTrail(sentLate), `got ${JSON.stringify(sentLate?.data?.breadcrumbs)}`)

  if (run.client === 'web') return
  const osVersion = OS_VERSION[run.client]
  every(`every entry has platform ${run.client}, deviceModel and osVersion`, entries, (e) =>
    labelsOf(e).platform === run.client && !!labelsOf(e).deviceModel && osVersion.test(labelsOf(e).osVersion ?? ''))
  if (run.client === 'ios') {
    every('every full copy has a nativeStack that names the program', fullCopies, (e) => {
      const lines = String(e.data?.error?.nativeStack ?? '').split('\n')
      return lines.every((line) => NATIVE_STACK_LINE.test(line)) && lines.some((line) => line.startsWith('FSLLive '))
    })
    return
  }
  every('every full copy kept the name of its error class', fullCopies, (e) =>
    labelsOf(e).errorType === 'CheckoutError.Declined'
      && String(e.data?.stack_trace ?? '').startsWith(`${ANDROID_APP}.CheckoutError$Declined: `))
  const { readCrashFrames } = facts
  const isStackOfTheBuild = (stack: string) => readCrashFrames === undefined
    ? STACK_LINE_OF_A_SHORTENED_BUILD.test(stack)
    : STACK_LINE_OF_THE_APP_AS_WRITTEN.test(stack) && !stack.includes('r8-map-id-')
  every(
    readCrashFrames === undefined
      ? 'every full copy has a stack that names its shortened build'
      : 'every full copy has a stack read with the map of its build',
    fullCopies,
    (e) => isStackOfTheBuild(String(e.data?.stack_trace ?? '')),
  )
  every('every entry has the route and the path that the router gave its screen', entries, (e) =>
    labelsOf(e).route === '/checkout/:order' && labelsOf(e).path === '/checkout/42')

  const crash = crashes[0]
  check('the error that nothing caught arrived once', crashes.length === 1, `got ${crashes.length}`)
  check('it is an ERROR marked as a crash and sent late, with the name of its class',
    crash?.metadata?.severity === 'ERROR' && labelsOf(crash).errorCategory === 'crash'
      && labelsOf(crash).sentLate === 'true' && labelsOf(crash).errorType === 'CheckoutError.Unhandled',
    `severity ${crash?.metadata?.severity}, labels ${JSON.stringify(labelsOf(crash))}`)
  const crashStack = String(crash?.data?.stack_trace ?? '')
  check('its stack is of the class and of its build',
    crashStack.startsWith(`${ANDROID_APP}.CheckoutError$Unhandled: `) && isStackOfTheBuild(crashStack),
    `got ${crashStack.slice(0, 600)}`)
  if (readCrashFrames !== undefined) {
    check('its stack begins with the calls as a debug build writes them',
      crashStack.includes(`nothing caught this\n${readCrashFrames}\n`), `got ${crashStack.slice(0, 600)}`)
  }
  check('it has the trail of the run it ended', holdsTheWholeTrail(crash), `got ${JSON.stringify(crash?.data?.breadcrumbs)}`)
}

export const WORK_TRACE = 'fsl_smoke_work'
export const WORK_STEP = 'slow_step'
export const WORK_STEP_LIMIT_MS = 50

interface Timing {
  elapsedMs?: number
  limitMs?: number
  steps?: Record<string, number>
  waiting?: string[]
}

/**
 * The lines `/work` of a Cloud Run service wrote for one run: its trace is one WARNING, and
 * every line carries `requestTrace`, the trace of the request that was sent.
 */
export function checkWorkTrace(runId: string, requestTrace: string, entries: SmokeEntry[], check: Check): void {
  check('every line of the request carries its trace',
    entries.length > 0 && entries.every((e) => e.metadata?.trace === requestTrace),
    `expected ${requestTrace}, got: ${entries.map((e) => e.metadata?.trace).join(', ')}`)
  const traced = entries.filter((e) => e.metadata?.labels?.trace !== undefined)
  const line = traced[0]
  const labels = line?.metadata?.labels ?? {}
  const timing = (line?.data?.context?.timing ?? {}) as Timing
  check('the slow step of the trace is one WARNING', traced.length === 1 && line?.metadata?.severity === 'WARNING',
    `got ${traced.length}, severity ${line?.metadata?.severity}`)
  check('its message names the step and the limit, with no "still waiting"',
    line?.data?.message === `${WORK_TRACE} slow: ${WORK_STEP} passed ${WORK_STEP_LIMIT_MS} ms`, `got: ${line?.data?.message}`)
  check('it has the labels of the trace and of its request',
    labels.trace === WORK_TRACE && labels.slow === 'step' && labels.step === WORK_STEP && !!labels.run
      && labels.functionName === 'fslSmokeWork' && labels.smokeRunId === runId,
    `got: ${JSON.stringify(labels)}`)
  check('its timing holds the limit and the finished step',
    timing.limitMs === WORK_STEP_LIMIT_MS && (timing.elapsedMs ?? 0) >= WORK_STEP_LIMIT_MS
      && (timing.steps?.[WORK_STEP] ?? 0) >= WORK_STEP_LIMIT_MS && timing.waiting?.length === 0,
    `got: ${JSON.stringify(timing)}`)
}
