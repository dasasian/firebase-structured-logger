export type LogSeverity = 'ERROR' | 'WARNING' | 'NOTICE' | 'INFO' | 'DEBUG'

export interface BaseLabels {
  /**
   * The app that wrote the entry, from `initLogger({ appId })`. On a backend's own line,
   * one given to `withLogging` or to the call replaces it, and with no `initLogger` there
   * is none. An entry received from a client keeps the client's own.
   */
  appId: string
  /** The signed-in user, from `setUser()`. On client entries it is self-reported, not verified. */
  userId?: string
  /** The screen name, from navigation, `navigatedTo()` or the deprecated `setScreen()`. */
  screen?: string
  /** The browser's platform: `ios`, `android`, `macos`, `windows`, `linux`, `web` when none match, or `unknown` outside a browser. The iOS client writes `ios` too and the Android client `android`; an entry with `browser` came from a web page. Client entries only. */
  platform?: string
  /** The browser family, e.g. `Chrome`. Client entries only. */
  browser?: string
  /** The release the code was built from, from `initLogger({ releaseId })`; the key to its source maps. */
  releaseId?: string
  /**
   * The error's class name, e.g. `TypeError`. Set on error entries. On iOS it is the type and the
   * case, `SaveError.diskFull`; a network error is `URLError.timedOut`, and any other `NSError`
   * its domain and code, `NSCocoaErrorDomain 4`.
   */
  errorType?: string
  /** What kind of failure it was, e.g. `crash`. Set by the global error handlers. */
  errorCategory?: string
  /** The route pattern, e.g. `/orders/:id/items`. Set by `enableNavigation()` or `navigatedTo()`. */
  route?: string
  /** The real path, e.g. `/orders/1042/items`. Set by `enableNavigation()` or `navigatedTo()`. */
  path?: string
  /** The visible marks, joined with ` › `, e.g. `payment › Attachment`. Set by `enableViews()`. */
  view?: string
  /**
   * Whether `route` came from the deprecated `routeFor` or the id rule.
   * @deprecated Removed in 2.0 — a `labelsFor` answer is final and carries no source.
   */
  routeSource?: 'router' | 'pattern'
  /** Ties an error's full copies to the one summary of its repeats. Set on the first copies of a repeating error. */
  repeatKey?: string
  /** On a repeat summary: the `repeatKey` of the error it counts. */
  repeatOf?: string
  /** On a repeat summary: how many more times the error happened after its full copies. */
  repeatCount?: string
  /** On a repeat summary: when the first counted repeat happened, ISO time. */
  firstSeen?: string
  /** On a repeat summary: when the last counted repeat happened, ISO time. */
  lastSeen?: string
  /**
   * `true` on an entry that arrived later than it was written: its first send did not succeed,
   * or it is a repeat summary counted by an earlier visit. Its `timestamp` is the time it was
   * written (a repeat summary's is `lastSeen`); Cloud Logging's `receiveTimestamp` says when it
   * arrived.
   */
  sentLate?: string
  /** `true` when the entry was too large for Cloud Logging and fsl cut it down; the full entry is an attachment. */
  truncated?: string
  /** `true` when files were saved for this entry; read them with `fsl logs attachments <logId>`. */
  hasAttachments?: string
  /** The entry's own id, and the folder name of its attachments. The functions logger puts it on every line, which is how `fsl logs` finds them. */
  logId?: string
  /** The function that handled the request, on entries written in a request. */
  functionName?: string
  /** The name of the timing trace that ran slow. */
  trace?: string
  /** Ties together the entries of one run of a timing trace. */
  run?: string
  /** What ran slow: the whole `trace`, or one `step`. */
  slow?: 'trace' | 'step'
  /** The name of the slow step, when `slow` is `step`. */
  step?: string
  /** `true` on a report a person sent with `sendFeedback()`. */
  feedback?: string
  /**
   * The entry's id, made by the client when it writes the entry and the same on every attempt
   * to send it, so an entry that arrived twice can be recognised. Client entries only.
   */
  clientEntryId?: string
  /**
   * The names of attachments the entry was sent without, joined with `,`: larger than
   * `maxAttachmentBytes` allows, unreadable, or not kept for a later send. Client entries only.
   */
  attachmentsFailed?: string
  /**
   * What the receiver left out of an entry it received: names joined with `,`, e.g.
   * `breadcrumbs,severity`, or `error.stack`. A field the entry may not set, or a damaged part.
   * The values are in the body under `ignoredFields`, and in the full copy of a shortened entry.
   */
  ignoredFields?: string
  /** The phone's model, e.g. `iPhone18,1` or `Pixel 9`. iOS and Android client entries only. */
  deviceModel?: string
  /** The version of iOS or Android, e.g. `27.2` or `16`. iOS and Android client entries only. */
  osVersion?: string
}

/** Every key of `BaseLabels`, for tools that need the names at run time. */
export const BASE_LABEL_KEYS = [
  'appId', 'userId', 'screen', 'platform', 'browser', 'releaseId', 'errorType', 'errorCategory',
  'route', 'path', 'view', 'routeSource', 'repeatKey', 'repeatOf', 'repeatCount', 'firstSeen',
  'lastSeen', 'sentLate', 'truncated', 'hasAttachments', 'logId', 'functionName', 'trace', 'run',
  'slow', 'step', 'feedback', 'clientEntryId', 'attachmentsFailed', 'ignoredFields', 'deviceModel',
  'osVersion',
] as const satisfies readonly (keyof BaseLabels)[]

/**
 * What `enableNavigation()` and `navigatedTo()` (both
 * `@dasasian/firebase-structured-logger/client/navigation`) hand to the core logger for
 * the current page, through `setCurrentRoute` in `client/breadcrumbs.ts`. Used exactly
 * as given — a field left out is not logged — so every field is optional.
 */
export interface NavigationLabels {
  route?: string
  screen?: string
  path?: string
  /** @deprecated Removed in 2.0. Set only by `defaultLabelsFor()` and the deprecated `routeFor`/`cleanPath`/`path: false`. */
  routeSource?: 'router' | 'pattern'
}

export interface ErrorPayload {
  message: string
  stack?: string
  name?: string
  cause?: string
  /**
   * The call stack of a native client as addresses, one frame on each line:
   * `<binary> <build UUID> 0x<offset>`, with ` pc` after it for the instruction that was running.
   * Without ` pc` the offset is where a call returns to. The offset counts from the binary's load
   * address. Reading it needs the build's symbols. Android sends its build id, or `-`, in the place
   * of the UUID, and the receiver leaves such a line as it is.
   */
  nativeStack?: string
  /**
   * `nativeStack` with its lines read from the build's maps, written by the log receiver: one line
   * for each function at an address, the innermost first, `<binary>  <function> (<file>:<line>)`.
   * A line that could not be read stays as sent. An entry cannot set it.
   */
  readableStack?: string
}

/** How many entries the client gave up on, by why. */
export interface DroppedEntryCounts {
  refused: number
  expired: number
  noRoom: number
}

export interface LogPayload {
  message: string
  severity: LogSeverity
  labels: BaseLabels & Record<string, string | undefined>
  jsonPayload?: {
    breadcrumbs?: BreadcrumbEntry[]
    context?: Record<string, unknown>
    error?: ErrorPayload
    /** Only on the client's report of dropped entries, with `lastAnswer`. */
    droppedEntries?: DroppedEntryCounts
    /** The last answer a dropped entry got: a status, a code or an error's name. */
    lastAnswer?: string
  }
  /** Base64-encoded attachments keyed by name. Uploaded to GCS, stripped before writing to Cloud Logging. */
  attachments?: Record<string, string>
  /**
   * Client-supplied ISO timestamp: when the entry was written. Only honoured for an entry sent
   * late (`labels.sentLate` is `'true'`) or a repeat summary (`labels.repeatCount` present),
   * and only within the last 8 days and not more than 5 minutes in the future. Anything else
   * keeps the server's own time.
   */
  timestamp?: string
}

export interface BreadcrumbEntry {
  timestamp: number
  type: 'action' | 'state' | 'nav' | 'error'
  name: string
  data?: Record<string, unknown>
}
