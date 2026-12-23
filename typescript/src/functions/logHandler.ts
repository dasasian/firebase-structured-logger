import type * as FirebaseHttps from 'firebase-functions/v2/https'
import type { LogPayload, ErrorPayload } from '../shared/types'
import { warnDeprecated } from '../shared/deprecate'
import { writeLog, runCollectingSaves, waitForSaves } from './logger'
import { readReceivedEntry } from './receivedEntry'
import { configureSourceMapBucket, getSourceMap } from './sourceMapCache'
import {
  parseStackTrace,
  symbolicateStackTrace,
  formatStackTrace,
  type StackFrame,
} from './symbolicate'

/**
 * OPTIONAL PEER — firebase-functions is loaded lazily, on purpose.
 *
 * Only createClientLogFunction needs it, and that only runs on Cloud Functions, where
 * it is always installed. A top-level import made the whole `/functions` entry point
 * fail on `require` on a backend that wants createHttpLogHandler and nothing else
 * (#39). `require` rather than `await import`: createClientLogFunction must return
 * the function synchronously, because `firebase deploy` reads the export at load.
 */
function loadFirebaseHttps(): typeof FirebaseHttps {
  return require('firebase-functions/v2/https') as typeof FirebaseHttps
}

export interface ClientLogHandlerConfig {
  /**
   * Storage bucket for **both** source maps and attachments.
   *
   * Maps go to `sourcemaps/{releaseId}/`, attachments to `logAttachments/{logId}/`.
   * Defaults to the project's default bucket.
   *
   * Attachments read it as a fallback, not directly — this sets the process-wide
   * default that `writeLog` reaches for, since the upload happens outside any
   * handler. Override either half independently with `sourceMaps` below or
   * `configureAttachments()`.
   */
  bucket?: string
  /** @deprecated Use `bucket`. */
  bucketName?: string
  cors?: boolean | string | string[]
  maxInstances?: number
  /**
   * Where this handler looks for source maps in Cloud Storage.
   *
   * Genuinely per-handler: both values travel explicitly to `getSourceMap`, so
   * two handlers configured differently cannot resolve to whichever was
   * constructed last. `sourceMaps.bucket` overrides the top-level `bucket` for
   * map lookups only.
   *
   * `prefix` must match `fsl upload-sourcemaps --prefix`. They are the two ends
   * of one contract (#35) and nothing checks them against each other — when they
   * disagree the maps are simply not found and stacks stay minified.
   *
   * Attachments are configured separately, with `configureAttachments()` — the
   * upload happens outside any handler, so a field here would be a lie.
   */
  sourceMaps?: { bucket?: string; prefix?: string }
}

/**
 * `bucket`, falling back to the deprecated `bucketName` with a warning. The new
 * name wins when both are given, and the warning still fires — see #44.
 */
function resolveBucket(config: ClientLogHandlerConfig): string | undefined {
  if (config.bucketName !== undefined) warnDeprecated('bucketName', 'bucket')
  return config.bucket ?? config.bucketName
}

/**
 * What the bare handler throws.
 *
 * It used to throw `HttpsError` directly, which made the handler
 * Firebase-shaped in its failures as well as its input — a caller running it
 * behind anything else got an error carrying a callable protocol's vocabulary.
 * `createClientLogFunction` converts these back, so a callable client sees
 * exactly what it saw before.
 *
 * `internal` has already been logged with its cause by the handler, so whoever
 * catches it only has to turn it into a response.
 */
export class ClientLogError extends Error {
  constructor(
    readonly code: 'invalid-argument' | 'internal',
    message: string,
  ) {
    super(message)
    this.name = 'ClientLogError'
  }
}

/**
 * The minimum the handler actually reads.
 *
 * `CallableRequest` was in the signature and only `.data` was ever touched —
 * not `.auth`, not `.rawRequest`. Saying so is what lets an Express adapter, or
 * anything else, call this without constructing a callable request (#34).
 */
export interface LogRequest {
  data: LogPayload
}

/** @deprecated Use `LogRequest`. */
export type ClientLogRequest = LogRequest

/**
 * Extract the bundle filename (e.g. "index-DnZ05f3M.js") from a frame URL.
 */
function bundleFileFromUrl(url: string): string | null {
  const match = url.match(/\/([^/]+\.js)(?:[?#].*)?$/)
  return match ? match[1] : null
}

function uniqueBundleFiles(frames: StackFrame[]): Set<string> {
  const bundleFiles = new Set<string>()
  for (const frame of frames) {
    if (frame.fileName) {
      const bundle = bundleFileFromUrl(frame.fileName)
      if (bundle) bundleFiles.add(bundle)
    }
  }
  return bundleFiles
}

async function loadSourceMapsByBundle(
  releaseId: string,
  bundleFiles: Set<string>,
  bucketName?: string,
  prefix?: string,
): Promise<Map<string, NonNullable<Awaited<ReturnType<typeof getSourceMap>>>>> {
  const sourceMaps = new Map<string, NonNullable<Awaited<ReturnType<typeof getSourceMap>>>>()
  await Promise.all(
    Array.from(bundleFiles).map(async (bundle) => {
      const map = await getSourceMap(releaseId, bundle, bucketName, prefix)
      if (map) sourceMaps.set(bundle, map)
    }),
  )
  return sourceMaps
}

/**
 * Attempt to symbolicate a minified error stack trace using source maps.
 * Loads source maps per-bundle so multiple chunks are handled correctly.
 */
async function symbolicateError(
  releaseId: string,
  error: ErrorPayload | undefined,
  bucketName?: string,
  prefix?: string,
): Promise<ErrorPayload | undefined> {
  if (!error?.stack) return error

  try {
    const frames = parseStackTrace(error.stack)

    const bundleFiles = uniqueBundleFiles(frames)

    if (bundleFiles.size === 0) return error

    const sourceMaps = await loadSourceMapsByBundle(releaseId, bundleFiles, bucketName, prefix)

    if (sourceMaps.size === 0) return error

    const symbolicated = symbolicateStackTrace(frames, (frame) => {
      const bundle = frame.fileName && bundleFileFromUrl(frame.fileName)
      return bundle ? sourceMaps.get(bundle) : null
    })

    return { ...error, stack: formatStackTrace(symbolicated) }
  } catch (err) {
    console.warn('[fsl] Symbolication failed:', err)
  }

  return error
}

/**
 * Create an onCall handler that receives LogPayload from the client,
 * symbolicates stack traces, and writes structured entries to Cloud Logging.
 *
 * Only an entry whose `message` is missing or is no string, or whose `severity` is missing or
 * unknown, is refused. An empty message, or one of only spaces, is written as the name of the
 * entry's error, else its `errorType` label, else `(no message)`. A damaged part is left out
 * and the rest is written. A field of `jsonPayload` that fsl or
 * Cloud Logging gives a meaning, such as `severity`, `stack_trace` or any
 * `logging.googleapis.com/*`, never reaches the line. The label `ignoredFields` names what was
 * left out, and `jsonPayload.ignoredFields` keeps the values.
 *
 * It returns once the entry's files are saved, or after 10 seconds, unless
 * `configureAttachments({ answerBeforeSaved: true })`. A save that fails is a warning, and the
 * entry counts as received.
 * With no argument, every option takes its default.
 *
 * @example
 * export const logFrontendEvent = onCall(createClientLogHandler({ bucket: 'my-bucket' }))
 */
export function createClientLogHandler(config: ClientLogHandlerConfig = {}) {
  const bucket = resolveBucket(config)
  if (bucket) configureSourceMapBucket(bucket)

  return async (request: LogRequest): Promise<void> => {
    const entry = readReceivedEntry(request.data)
    if ('refused' in entry) throw new ClientLogError('invalid-argument', entry.refused)
    const { message, severity, labels, jsonPayload } = entry

    const isEmulator = process.env.FUNCTIONS_EMULATOR === 'true'
    const saves: Promise<void>[] = []

    try {
      let processedError = jsonPayload.error
      if (processedError?.stack && !isEmulator) {
        const releaseId = labels.releaseId ?? 'unknown'
        processedError = await symbolicateError(
          releaseId,
          processedError,
          config.sourceMaps?.bucket ?? bucket,
          config.sourceMaps?.prefix,
        )
      }

      runCollectingSaves(saves, () =>
        writeLog({
          message,
          severity,
          labels,
          jsonPayload: { ...jsonPayload, error: processedError },
          attachments: entry.attachments,
          timestamp: entry.timestamp,
        }),
      )
    } catch (err) {
      console.error('[fsl] Error processing client log:', err)
      throw new ClientLogError('internal', 'Failed to process log')
    }
    const saving = waitForSaves(saves)
    if (saving) await saving
  }
}

/**
 * Convenience factory that wraps createClientLogHandler in onCall.
 * Use when you want a ready-to-export Cloud Function.
 * With no argument, every option takes its default.
 *
 * @example
 * export const logFrontendEvent = createClientLogFunction()
 */
export function createClientLogFunction(
  config: ClientLogHandlerConfig & { cors?: boolean | string | string[]; maxInstances?: number } = {},
) {
  const handler = createClientLogHandler(config)
  const { onCall, HttpsError } = loadFirebaseHttps()
  return onCall<LogPayload, void>(
    { cors: config.cors ?? true, maxInstances: config.maxInstances ?? 1 },
    async (request) => {
      try {
        await handler(request)
      } catch (err) {
        if (err instanceof ClientLogError) throw new HttpsError(err.code, err.message)
        throw err
      }
    },
  )
}
