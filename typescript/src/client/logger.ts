import type { LogSeverity, LogPayload, ErrorPayload, BaseLabels } from '../shared/types'
import { SEVERITY_ORDER, FEEDBACK_LABEL } from '../shared/severity'
import { toError, toErrorPayload } from '../shared/error'
import { warnDeprecated } from '../shared/deprecate'
import {
  addBreadcrumb,
  getLastBreadcrumbs,
  MAX_BREADCRUMBS,
  setCurrentScreen,
  clearBreadcrumbs,
  getActiveScreen,
  currentPlaceLabels,
  getActionNamesSinceLastNav,
} from './breadcrumbs'
import {
  allow,
  signatureFor,
  describeSignature,
  configureRateLimiter,
  flushDueSummaries,
  peekPendingSummaries,
  acknowledgeSummary,
  type RateLimitConfig,
  type SentSummary,
} from './rateLimiter'
import {
  isStillWaiting,
  keepWaiting,
  leaveOutWaitingFiles,
  makeEveryEntryDue,
  newEntryId,
  sendThenStopWaiting,
  sendWaitingEntriesOneAtATime,
  type WaitingEntry,
} from './waitingEntries'
import { deleteAttachmentsLeftBehind, keepWaitingAttachments, readWaitingAttachments } from './waitingAttachments'
import { countDroppedEntry, finishDroppedReport, forgetDroppedCounts, startDroppedReport } from './droppedEntries'
import { readSendFailure, type SendResult } from './entryRefused'

export type { RateLimitConfig }

const ACTIONS_IN_SIGNATURE = 3
const DEFAULT_MAX_ATTACHMENT_BYTES = 7_000_000
const BYTES_PER_CALL_THAT_FITS_THE_STACK = 0x8000

type LogCallable = (data: LogPayload) => Promise<unknown>

type SendWatcher = (sending: Promise<unknown>) => void

let sendWatcher: SendWatcher | undefined

/**
 * Tells `/testing` about every send as it starts, a pass over the waiting entries among them.
 * Not exported from any entry point. A second call replaces the first watcher; `undefined`
 * removes it.
 */
export function setSendWatcher(watcher: SendWatcher | undefined): void {
  sendWatcher = watcher
}

export interface FeedbackOptions<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
> {
  /**
   * A screenshot or any file. Rides the same GCS path as error attachments. A string is text,
   * stored as UTF-8, also when it looks like base64 or a data URL; give bytes as a `Blob`.
   */
  attachments?: Record<string, Blob | File | string>
  /** Anything the app wants to tag — which widget, which flow, its own ticket id. */
  labels?: Partial<AppLabels & BaseLabels>
}

export interface InitLoggerConfig<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
> {
  appId: string
  releaseId: string
  /**
   * Sends one entry. The send failed when it rejects, and the entry is then tried again after 1,
   * 2, 4, 8, 16 and 32 minutes and then each hour, for 7 days; at once after a start of the app
   * and when the connection is back. Reject with `EntryRefused` to drop it instead.
   */
  logFunction: LogCallable
  minSeverity?: LogSeverity
  rateLimitOptions?: RateLimitConfig
  /**
   * The most that all the attachments of one entry may hold together, in bytes before base64.
   * Default 7,000,000. They are taken in the order given; one that does not fit is left out, with
   * one console warning, and named in the label `attachmentsFailed`, and a smaller one after it
   * still goes. The entry is always sent. A string counts as its UTF-8 bytes.
   * Raise it only as far as the server behind `logFunction` accepts: base64 adds a third.
   */
  maxAttachmentBytes?: number
  /** @deprecated Use `minSeverity`. */
  minLogLevel?: LogSeverity
}

/**
 * No `typeof process` guard, on purpose. Every bundler folds `process.env.NODE_ENV` to a
 * string literal at build time, so the comparison is safe in a browser — but `process`
 * itself does not exist there, and guarding on it meant the folded branch was never
 * reached: every browser build defaulted to DEBUG in production, and the documented
 * "WARNING in production" default was true only under Node. Seen in a real Vite bundle as
 * `typeof process<"u"?"WARNING":"DEBUG"`. A runtime with neither the fold nor
 * `process` throws on the read, and that is the case the catch is for.
 */
function defaultMinLevel(): LogSeverity {
  try {
    return process.env.NODE_ENV === 'production' ? 'WARNING' : 'DEBUG'
  } catch {
    return 'DEBUG'
  }
}

// Order matters — first match wins.
const PLATFORMS: [RegExp, string][] = [
  [/iPhone|iPad|iPod/, 'ios'],
  [/Android/, 'android'],
  [/Mac/, 'macos'],
  [/Win/, 'windows'],
  [/Linux/, 'linux'],
]

const BROWSERS: [RegExp, string][] = [
  [/Firefox/, 'firefox'],
  [/Edg/, 'edge'],
  [/Chrome/, 'chrome'],
  [/Safari/, 'safari'],
]

function matchUserAgent(table: [RegExp, string][], fallback: string): string {
  if (typeof navigator === 'undefined') return 'unknown'
  const ua = navigator.userAgent
  return table.find(([pattern]) => pattern.test(ua))?.[1] ?? fallback
}

// The user agent never changes for the lifetime of the page, so resolve both
// once at module load rather than re-running the regexes on every log call.
const PLATFORM = matchUserAgent(PLATFORMS, 'web')
const BROWSER = matchUserAgent(BROWSERS, 'unknown')

async function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = reader.result as string
      resolve(result.split(',')[1] ?? result)
    }
    reader.onerror = reject
    reader.readAsDataURL(blob)
  })
}

function textToUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let oneCharacterPerByte = ''
  for (let start = 0; start < bytes.length; start += BYTES_PER_CALL_THAT_FITS_THE_STACK) {
    oneCharacterPerByte += String.fromCharCode(...bytes.subarray(start, start + BYTES_PER_CALL_THAT_FITS_THE_STACK))
  }
  return btoa(oneCharacterPerByte)
}

async function assetToBase64(asset: Blob | File | string): Promise<string> {
  return typeof asset === 'string' ? textToUtf8Base64(asset) : blobToBase64(asset)
}

function bytesBeforeBase64(attachment: Blob | File | string): number {
  if (typeof attachment !== 'string') return attachment?.size ?? 0
  return new Blob([attachment]).size
}

function splitAtTheSizeLimit(
  attachments: Record<string, Blob | File | string>,
  maxBytes: number,
): { fitting: Record<string, Blob | File | string>; tooLargeNames: string[] } {
  const fitting: Record<string, Blob | File | string> = {}
  const tooLargeNames: string[] = []
  let bytesLeft = maxBytes
  for (const [name, attachment] of Object.entries(attachments)) {
    const bytes = bytesBeforeBase64(attachment)
    if (bytes <= bytesLeft) {
      fitting[name] = attachment
      bytesLeft -= bytes
    } else {
      tooLargeNames.push(name)
    }
  }
  return { fitting, tooLargeNames }
}

async function convertReadableAttachmentsKeepingTheEntry(
  attachments: Record<string, Blob | File | string>,
): Promise<{ converted: Record<string, string> | undefined; failedNames: string[] }> {
  const converted: Record<string, string> = {}
  const failedNames: string[] = []
  for (const [name, attachment] of Object.entries(attachments)) {
    try {
      converted[name] = await assetToBase64(attachment)
    } catch (err) {
      failedNames.push(name)
      console.warn(
        `[fsl] Could not read attachment "${name}" — sending the log without it:`,
        err instanceof Error ? err.message : err,
      )
    }
  }
  return { converted: Object.keys(converted).length > 0 ? converted : undefined, failedNames }
}

export class Logger<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
> {
  private readonly config: InitLoggerConfig<AppLabels>
  private readonly minLevel: number
  private userId: string | undefined
  private userLabels: Partial<AppLabels> = {}
  private appLabels: Record<string, string> = {}

  constructor(config: InitLoggerConfig<AppLabels>) {
    this.config = config
    if (config.minLogLevel !== undefined) warnDeprecated('minLogLevel', 'minSeverity')
    this.minLevel = SEVERITY_ORDER[config.minSeverity ?? config.minLogLevel ?? defaultMinLevel()]
    if (config.rateLimitOptions) {
      configureRateLimiter(config.rateLimitOptions)
    }
  }

  /**
   * Labels of the whole app, such as the store a tablet belongs to: on every entry from now on,
   * also before anyone signs in and after `clearUser()`. Adds to those set before; a key with no
   * value (`undefined`) is removed. Where a `setUser` label or a label of a log call has the same
   * name, that one wins. They last as long as the page, so set them again after a reload or a
   * second `initLogger`. An entry has those of the moment it was written.
   */
  setLabels(labels: Partial<AppLabels>): void {
    const merged: Record<string, string | undefined> = { ...this.appLabels, ...labels }
    this.appLabels = Object.fromEntries(
      Object.entries(merged).filter((label): label is [string, string] => label[1] !== undefined && label[1] !== null),
    )
  }

  setUser(uid: string, extraLabels?: Partial<AppLabels>): void {
    this.userId = uid
    this.userLabels = extraLabels ?? {}
  }

  clearUser(): void {
    this.userId = undefined
    this.userLabels = {}
    clearBreadcrumbs()
  }

  /** @deprecated Use `enableNavigation()`, or `navigatedTo()` without URL routing. */
  setScreen(screen: string): void {
    setCurrentScreen(screen)
  }

  addBreadcrumb(
    type: 'action' | 'state' | 'nav' | 'error',
    name: string,
    data?: Record<string, unknown>,
  ): void {
    addBreadcrumb(type, name, data)
  }

  /**
   * Sends the error. An entry that cannot be sent, this one or any other, waits in the browser
   * and is sent later, in this visit or the next, unless the server refuses it (`EntryRefused`).
   *
   * Every error that reaches the logger also leaves one `error` breadcrumb named
   * with its `errorType`, with no data, so the trail of every later entry shows it. That holds
   * when the rate limiter counts the error as a duplicate or refuses it. Nothing is added when the
   * newest breadcrumb is already an `error` with the same name.
   *
   * In `attachments`, here and on every log method, a string is text, stored as UTF-8, also
   * when it looks like base64 or a data URL. Give bytes as a `Blob` or a `File`.
   */
  error(
    raw: unknown,
    labels?: Partial<AppLabels & BaseLabels>,
    context?: Record<string, unknown>,
    attachments?: Record<string, Blob | File | string>,
  ): void {
    const error = toError(raw)

    const errorLabels: Record<string, string | undefined> = {
      errorType: error.name || 'UnknownError',
      ...(labels as Record<string, string | undefined>),
    }

    this.send(
      error.message,
      'ERROR',
      errorLabels,
      context,
      attachments,
      toErrorPayload(error),
      signatureFor(error, getActiveScreen(), getActionNamesSinceLastNav(ACTIONS_IN_SIGNATURE)),
    )
  }

  info(
    message: string,
    labels?: Partial<AppLabels & BaseLabels>,
    context?: Record<string, unknown>,
    attachments?: Record<string, Blob | File | string>,
  ): void {
    this.send(message, 'INFO', labels as Record<string, string | undefined>, context, attachments)
  }

  warning(
    message: string,
    labels?: Partial<AppLabels & BaseLabels>,
    context?: Record<string, unknown>,
    attachments?: Record<string, Blob | File | string>,
  ): void {
    this.send(message, 'WARNING', labels as Record<string, string | undefined>, context, attachments)
  }

  debug(
    message: string,
    labels?: Partial<AppLabels & BaseLabels>,
    context?: Record<string, unknown>,
    attachments?: Record<string, Blob | File | string>,
  ): void {
    this.send(message, 'DEBUG', labels as Record<string, string | undefined>, context, attachments)
  }

  /**
   * Send feedback a user typed, carrying everything the logger already knows.
   *
   * This exists because error tracking only sees things that throw. A button
   * that does nothing, a total that comes out wrong, the wrong data rendered —
   * none of them throw, so none are captured, and you hear about them weeks
   * later. Feedback is the capture mechanism for that whole class, and it is
   * actionable only because the breadcrumb trail, errors that reached the logger before it included, is
   * already in memory when the user hits send: "the discount didn't apply" is a complaint, the same
   * sentence plus the trail is a reproduction.
   *
   * Exempt from the severity floor and the rate limiter: both control events the
   * system emits, and feedback is a person sending a message, rare by nature. The
   * exemption keys on the record being feedback, not on its NOTICE severity.
   *
   * Headless — the app owns the UI. Returns nothing: a reference number is
   * meaningless to a user with no portal to check it against. An app wanting
   * correlation passes its own id as a label, which it knows before sending.
   */
  sendFeedback(text: string, extras?: FeedbackOptions<AppLabels>): void {
    const isFeedback = true
    this.send(
      text,
      'NOTICE',
      { [FEEDBACK_LABEL]: 'true', ...(extras?.labels as Record<string, string | undefined>) },
      undefined,
      extras?.attachments,
      undefined,
      undefined,
      isFeedback,
    )
  }

  private send(...args: Parameters<Logger<AppLabels>['deliver']>): void {
    const delivering = this.deliver(...args)
    sendWatcher?.(delivering)
  }

  private labelsOfThisMoment(): LogPayload['labels'] {
    return {
      appId: this.config.appId,
      releaseId: this.config.releaseId,
      ...currentPlaceLabels(),
      userId: this.userId,
      platform: PLATFORM,
      browser: BROWSER,
      ...this.appLabels,
      ...this.userLabels,
    }
  }

  private isBelowFloor(severity: LogSeverity): boolean {
    return SEVERITY_ORDER[severity] > this.minLevel
  }

  private async deliver(
    message: string,
    severity: LogSeverity,
    labels?: Record<string, string | undefined>,
    context?: Record<string, unknown>,
    attachments?: Record<string, Blob | File | string>,
    error?: ErrorPayload,
    signature?: string,
    isFeedback = false,
  ): Promise<void> {
    if (!isFeedback && this.isBelowFloor(severity)) return

    const allLabels: LogPayload['labels'] = { ...this.labelsOfThisMoment(), ...labels }

    const trailBeforeThisEntry = getLastBreadcrumbs(MAX_BREADCRUMBS)
    if (error) {
      const errorBreadcrumbName = allLabels.errorType ?? 'UnknownError'
      const newestBreadcrumb = trailBeforeThisEntry[trailBeforeThisEntry.length - 1]
      const sameErrorIsAlreadyNewest = newestBreadcrumb?.type === 'error' && newestBreadcrumb.name === errorBreadcrumbName
      if (!sameErrorIsAlreadyNewest) addBreadcrumb('error', errorBreadcrumbName)
    }

    const decision = isFeedback
      ? ({ allowed: true } as const)
      : allow({ severity, signature, labels: allLabels, labelsOfTheApp: this.appLabels })
    if (!decision.allowed) {
      if (decision.reason === 'duplicate') {
        console.warn(`[fsl] Duplicate counted for the next summary: ${describeSignature(decision.signature ?? '')}`)
      } else if (decision.reason === 'reserve') {
        console.warn('[fsl] Log limit: only errors can use the reserved logs now')
      } else {
        console.warn('[fsl] Log limit reached — recharging, next log in about a minute')
      }
      return
    }

    const keyJoiningFullCopiesToTheirRepeatSummary = 'repeatKey' in decision ? decision.repeatKey : undefined
    if (keyJoiningFullCopiesToTheirRepeatSummary) {
      allLabels.repeatKey = keyJoiningFullCopiesToTheirRepeatSummary
    }

    const clientEntryId = newEntryId()
    allLabels.clientEntryId = clientEntryId

    const { fitting, tooLargeNames } = splitAtTheSizeLimit(
      attachments ?? {},
      this.config.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES,
    )
    if (tooLargeNames.length > 0) {
      allLabels.attachmentsFailed = tooLargeNames.join(',')
      console.warn(`[fsl] Too large for maxAttachmentBytes, sending the log without: ${tooLargeNames.join(', ')}`)
    }

    const payload: LogPayload = {
      message,
      severity,
      labels: allLabels,
      jsonPayload: {
        breadcrumbs: trailBeforeThisEntry,
        context,
        error,
      },
    }

    const attachmentNames = Object.keys(fitting)
    const isSaved = keepWaiting({
      id: clientEntryId,
      writtenAt: Date.now(),
      payload,
      ...(attachmentNames.length > 0 ? { attachmentNames } : {}),
    })

    const result = await this.sendThenReportDropped(clientEntryId, async () => {
      if (attachmentNames.length === 0) return this.attempt(payload)

      const { converted, failedNames } = await convertReadableAttachmentsKeepingTheEntry(fitting)
      if (converted && isStillWaiting(clientEntryId)) keepWaitingAttachments(clientEntryId, converted)
      if (failedNames.length > 0) allLabels.attachmentsFailed = [...tooLargeNames, ...failedNames].join(',')
      return this.attemptWithoutFilesIfTooLarge(clientEntryId, { ...payload, ...(converted ? { attachments: converted } : {}) })
    })
    if (!isSaved && result !== 'sent') countDroppedEntry(result.refused ? 'refused' : 'noRoom', result.answer)
  }

  private async attempt(payload: LogPayload): Promise<SendResult> {
    try {
      await this.config.logFunction(payload)
      return 'sent'
    } catch (err) {
      console.error('[fsl] Failed to send log:', err instanceof Error ? err.message : err)
      return readSendFailure(err)
    }
  }

  private async attemptWithoutFilesIfTooLarge(id: string, payload: LogPayload): Promise<SendResult> {
    const result = await this.attempt(payload)
    const { attachments, ...withoutFiles } = payload
    if (result === 'sent' || !result.tooLarge || !attachments) return result
    const attachmentsFailed = [payload.labels.attachmentsFailed, ...Object.keys(attachments)].filter(Boolean).join(',')
    leaveOutWaitingFiles(id, attachmentsFailed)
    return this.attempt({ ...withoutFiles, labels: { ...payload.labels, attachmentsFailed } })
  }

  private async sendThenReportDropped(id: string, send: () => Promise<SendResult>): Promise<SendResult> {
    const result = await sendThenStopWaiting(id, send)
    if (result === 'sent') await this.reportDroppedEntries()
    return result
  }

  private async reportDroppedEntries(): Promise<void> {
    if (this.isBelowFloor('WARNING')) return forgetDroppedCounts()
    const report = startDroppedReport()
    if (!report) return
    const { counts, lastAnswer } = report
    const total = counts.refused + counts.expired + counts.noRoom
    const result = await this.attempt({
      message: `fsl dropped ${total} ${total === 1 ? 'entry' : 'entries'}`,
      severity: 'WARNING',
      labels: { ...this.labelsOfThisMoment(), clientEntryId: newEntryId() },
      jsonPayload: { droppedEntries: counts, ...(lastAnswer ? { lastAnswer } : {}) },
    })
    finishDroppedReport(report, result !== 'sent' && !result.refused)
  }

  private async sendFromWaitingList(entry: WaitingEntry): Promise<SendResult> {
    const names = entry.attachmentNames ?? []
    const stored = names.length > 0 ? await readWaitingAttachments(entry.id) : undefined
    const found = names.filter((name) => stored?.[name] !== undefined)
    const missing = names.filter((name) => !found.includes(name))
    const sentWithout = [entry.payload.labels.attachmentsFailed, ...missing].filter(Boolean)

    return this.attemptWithoutFilesIfTooLarge(entry.id, {
      ...entry.payload,
      labels: {
        ...entry.payload.labels,
        sentLate: 'true',
        ...(sentWithout.length > 0 ? { attachmentsFailed: sentWithout.join(',') } : {}),
      },
      timestamp: entry.payload.timestamp ?? new Date(entry.writtenAt).toISOString(),
      ...(found.length > 0 ? { attachments: stored } : {}),
    })
  }

  private sendWaiting(): void {
    this.takeQueuedSummariesIntoTheList()
    const passing = sendWaitingEntriesOneAtATime(
      (entry) => this.sendFromWaitingList(entry),
      () => this.reportDroppedEntries(),
    )
    sendWatcher?.(passing)
  }

  private takeQueuedSummariesIntoTheList(): void {
    for (const summary of peekPendingSummaries()) {
      if (this.isBelowFloor('WARNING')) {
        acknowledgeSummary(summary.id)
        continue
      }
      const payload = this.repeatSummaryPayload(summary)
      keepWaiting({ id: summary.id, writtenAt: summary.createdAt, payload })
      acknowledgeSummary(summary.id)
      if (summary.sentLate) continue
      const sending = this.sendThenReportDropped(summary.id, () => this.attempt(payload))
      sendWatcher?.(sending)
    }
  }

  private repeatSummaryPayload(summary: SentSummary): LogPayload {
    const itsUserIsStillSignedIn = summary.userId !== undefined && summary.userId === this.userId
    return {
      message: `Repeated ${summary.repeatCount} more times: ${summary.message}`,
      severity: 'WARNING',
      labels: {
        appId: this.config.appId,
        releaseId: summary.releaseId ?? this.config.releaseId,
        platform: PLATFORM,
        browser: BROWSER,
        ...summary.appLabels,
        ...(itsUserIsStillSignedIn ? (this.userLabels as Record<string, string | undefined>) : {}),
        userId: summary.userId,
        screen: summary.screen,
        route: summary.route,
        path: summary.path,
        view: undefined,
        errorType: summary.errorType,
        repeatOf: summary.repeatOf,
        repeatCount: String(summary.repeatCount),
        firstSeen: summary.firstSeen,
        lastSeen: summary.lastSeen,
        clientEntryId: summary.id,
      },
      jsonPayload: {
        context: {
          repeat: { count: summary.repeatCount, firstSeen: summary.firstSeen, lastSeen: summary.lastSeen },
        },
      },
      timestamp: summary.lastSeen,
    }
  }
}

/**
 * Send user feedback through the configured logger.
 *
 * Module-level for the same reason as `addBreadcrumb` and `bc`: the app calls
 * it from wherever its feedback UI lives, without threading a logger through.
 */
export function sendFeedback<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
>(text: string, extras?: FeedbackOptions<AppLabels>): void {
  getClientLogger<AppLabels>().sendFeedback(text, extras)
}

/**
 * Send a test log entry to verify the logging pipeline is working end-to-end.
 * Logs at all severities with errorType: 'fsl-verify'. Safe to call in dev only.
 *
 * After clicking, check:
 * 1. dev.jsonl has entries with labels.errorType === 'fsl-verify'
 * 2. Stack trace is symbolicated (points to source file, not minified bundle)
 * 3. MCP query: source: local, where: [{ field: "labels.errorType", operator: "==", value: "fsl-verify" }]
 */
export function sendTestLog(): void {
  console.info('[fsl] sendTestLog called')
  const logger = getClientLogger()
  const testError = new Error('[fsl-verify] Test error — logging pipeline check')
  console.info('[fsl] sending error log...')
  logger.error(testError, { errorType: 'fsl-verify' }, { test: true })
  console.info('[fsl] sending warning log...')
  logger.warning('[fsl-verify] Test warning', { errorType: 'fsl-verify' })
  console.info('[fsl] sending info log...')
  logger.info('[fsl-verify] Test info', { errorType: 'fsl-verify' })
  console.info('[fsl] sendTestLog scheduled — sends are fire-and-forget; check dev.jsonl in ~1-2s')
}

/** @deprecated Use `sendTestLog()`. */
export function triggerTestLog(): void {
  warnDeprecated('triggerTestLog', 'sendTestLog')
  sendTestLog()
}

let instance: Logger<Record<string, string | undefined>> | null = null

function sendWhatIsWaitingOnceInitHasFinished(): void {
  if (typeof setTimeout !== 'undefined') {
    setTimeout(() => {
      void deleteAttachmentsLeftBehind()
      makeEveryEntryDue()
      instance?.['sendWaiting']()
    }, 0)
  }
}

/**
 * Sets up the session's one client logger. A later call replaces its config.
 *
 * From the first call on, a change of the connection or of the tab's visibility adds a `state`
 * breadcrumb: `connection_lost`, `connection_back`, `app_background` or `app_foreground`. It
 * goes with the next entry and never sends one.
 */
export function initLogger<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
>(config: InitLoggerConfig<AppLabels>): Logger<AppLabels> {
  instance = new Logger(config) as Logger<Record<string, string | undefined>>

  sendWhatIsWaitingOnceInitHasFinished()

  return instance as Logger<AppLabels>
}

let warnedLoggerMissingInHook = false

/**
 * For code that runs inside a framework's or router's own error path (`handleReactError`,
 * `handleVueError`, the router adapters), where a throw would turn an error the framework
 * handled into an exception in the app. Returns `undefined` before `initLogger()`, saying
 * once on the console that errors are not being logged. Not exported from any entry point.
 */
export function getLoggerForFrameworkHook(): Logger<Record<string, string | undefined>> | undefined {
  if (instance) return instance
  if (!warnedLoggerMissingInHook) {
    warnedLoggerMissingInHook = true
    console.warn('[fsl] Framework error not logged: initLogger() has not run')
  }
  return undefined
}

/** For code that may run before `initLogger()` and must not throw into the app. Not exported from any entry point. */
export function getLoggerIfInitialised(): Logger<Record<string, string | undefined>> | undefined {
  return instance ?? undefined
}

export function getClientLogger<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
>(): Logger<AppLabels> {
  if (!instance) throw new Error('[fsl] initLogger() not called')
  return instance as Logger<AppLabels>
}

type ConnectionStep = 'connection_lost' | 'connection_back'
type VisibilityStep = 'app_background' | 'app_foreground'

const lastKnownState: { connection?: ConnectionStep; visibility?: VisibilityStep } = {}

function addStateBreadcrumbOnChange<Kind extends keyof typeof lastKnownState>(
  kind: Kind,
  step: NonNullable<(typeof lastKnownState)[Kind]>,
): void {
  if (lastKnownState[kind] === step) return
  lastKnownState[kind] = step
  if (instance) addBreadcrumb('state', step)
}

function visibilityStep(): VisibilityStep {
  return document.visibilityState === 'hidden' ? 'app_background' : 'app_foreground'
}

function isTabHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

/**
 * For `resetSession()` in `/testing`: the next connection or visibility event counts as a
 * change, whatever the last one was. Not exported from any entry point.
 */
export function forgetLastKnownConnectionAndVisibility(): void {
  delete lastKnownState.connection
  delete lastKnownState.visibility
}

if (typeof document !== 'undefined') {
  lastKnownState.visibility = visibilityStep()
  document.addEventListener('visibilitychange', () => {
    addStateBreadcrumbOnChange('visibility', visibilityStep())
    if (document.visibilityState !== 'hidden') return
    flushDueSummaries(true)
    instance?.['sendWaiting']()
  })
}

if (typeof window !== 'undefined') {
  lastKnownState.connection = typeof navigator !== 'undefined' && navigator.onLine === false ? 'connection_lost' : 'connection_back'
  window.addEventListener?.('offline', () => addStateBreadcrumbOnChange('connection', 'connection_lost'))
  window.addEventListener?.('online', () => {
    addStateBreadcrumbOnChange('connection', 'connection_back')
    makeEveryEntryDue()
    if (!isTabHidden()) instance?.['sendWaiting']()
  })

  const interval = setInterval(() => {
    flushDueSummaries()
    instance?.['sendWaiting']()
  }, 60_000)
  ;(interval as unknown as { unref?: () => void }).unref?.()
}
