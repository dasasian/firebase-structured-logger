import { AsyncLocalStorage } from 'async_hooks'
/** @ts-ignore */
import type { CallableRequest } from 'firebase-functions/v2/https'
import { toError } from '../shared/error'
import {
  createLogWriter,
  cleanLabels,
  rememberErrorWasLogged,
  wasErrorAlreadyLogged,
  runCollectingSaves,
  waitForSaves,
  type LogWriter,
} from './logger'
import { pendingTraceProject, runWithTrace, traceIdOfRequest } from './traceContext'

const storage = new AsyncLocalStorage<LogWriter>()

interface RequestLoggerOptions<AppLabels extends Record<string, string | undefined>> {
  functionName?: string
  appId?: string
  labels?: Partial<AppLabels>
}

function writerFor<AppLabels extends Record<string, string | undefined>>(
  request: object,
  extra?: RequestLoggerOptions<AppLabels>,
): LogWriter {
  return createLogWriter(
    cleanLabels({
      functionName: extra?.functionName,
      userId: (request as { auth?: { uid?: string } }).auth?.uid,
      appId: extra?.appId,
      ...extra?.labels,
    }),
  )
}

function refusalStatus(thrown: unknown): number | undefined {
  if (typeof thrown !== 'object' || thrown === null) return undefined
  const { httpErrorCode, expose, status } = thrown as {
    httpErrorCode?: { status?: unknown }
    expose?: unknown
    status?: unknown
  }
  const saidByTheErrorItself = httpErrorCode?.status ?? (expose === true ? status : undefined)
  return typeof saidByTheErrorItself === 'number' && saidByTheErrorItself < 500 ? saidByTheErrorItself : undefined
}

function logThrown(writer: LogWriter, thrown: unknown): void {
  if (wasErrorAlreadyLogged(thrown)) return
  const status = refusalStatus(thrown)
  if (status === undefined) {
    writer.error(thrown)
    return
  }
  const error = toError(thrown)
  rememberErrorWasLogged(thrown)
  writer.warning(error.message, { errorType: error.name }, { code: (thrown as { code?: unknown }).code, status })
}

/**
 * Wrap a handler so every log inside it carries the request's labels: an onCall, onSchedule
 * or onTaskDispatched handler, or a web request's `(req, res, next)`, in Express and in a
 * Firebase `onRequest`.
 *
 * This is the correct way to scope a request logger. The store is bound with
 * `AsyncLocalStorage.run()`, which restores the previous context when the
 * handler settles — so a request's labels cannot outlive the request.
 *
 * What the handler throws is logged with those labels and thrown again, the same value,
 * so a handler needs no `try`/`catch` only to log. It is a `WARNING` with its code and
 * status and no stack where the error says itself that it is a refusal: a 4xx
 * `HttpsError`, or `expose: true` with a `status` under 500, as the errors of Express and
 * of the `http-errors` package have. Anything else is an `ERROR`, also an error with a bare
 * `status`. An error already given to `logError` is not logged a second time. Only a throw
 * is logged: an error given to `next(error)` is not.
 *
 * Every argument goes to the handler unchanged and fsl never touches a response. The
 * lines of a request with `headers` carry its trace, read from `X-Cloud-Trace-Context` or
 * `traceparent`, so they group with the platform's request log.
 *
 * Where a log in the handler saved a file (an attachment, or the full copy of a line that was
 * shortened), the result or the error is given only once it is saved, or after 10 seconds.
 * A web handler that has sent its answer by then may lose the CPU before the file is saved.
 * `configureAttachments({ answerBeforeSaved: true })` turns the wait off.
 *
 * @example
 * export const myFunc = onCall(
 *   withLogging<AppLabels>({ functionName: 'myFunc' }, async (request) => {
 *     logInfo('started')
 *   }),
 * )
 *
 * A web handler's parameters carry their types: TypeScript cannot take them from
 * `app.post(…)` or `onRequest(…)`.
 *
 * @example
 * app.post('/orders', withLogging({ functionName: 'orders' }, async (req: Request, res: Response) => {
 *   res.sendStatus(204)
 * }))
 *
 * Express 5 answers what such a handler throws. Express 4 does not catch a rejected
 * promise, so there pass it on, or the throw ends the process:
 * `app.post('/orders', (req, res, next) => orders(req, res).catch(next))`.
 *
 * For the other triggers, name the event type: `withLogging<AppLabels, ScheduledEvent>`
 * inside `onSchedule`, `withLogging<AppLabels, Request<Data>>` inside `onTaskDispatched`.
 * `userId` comes from `auth.uid` when the request has one; a schedule has none. Any other
 * sign-in gives it as a label.
 *
 * Labels that depend on the request are computed per call, from its first argument:
 *
 * @example
 * withLogging<AppLabels>(
 *   (request) => ({ functionName: 'myFunc', labels: { orgId: request.data.orgId } }),
 *   async (request) => { ... },
 * )
 */
export function withLogging<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
  Req extends object = CallableRequest,
  Res = any,
>(
  options:
    | RequestLoggerOptions<AppLabels>
    | ((request: Req) => RequestLoggerOptions<AppLabels>),
  handler: (request: Req) => Res | Promise<Res>,
): (request: Req) => Promise<Res>
export function withLogging<
  AppLabels extends Record<string, string | undefined> = Record<string, string | undefined>,
  Req extends object = any,
  WebResponse = any,
  Next = any,
  Res = any,
>(
  options:
    | RequestLoggerOptions<AppLabels>
    | ((request: Req) => RequestLoggerOptions<AppLabels>),
  handler: (request: Req, response: WebResponse, next: Next) => Res | Promise<Res>,
): (request: Req, response: WebResponse, next?: Next) => Promise<Res>
export function withLogging(
  options:
    | RequestLoggerOptions<Record<string, string | undefined>>
    | ((request: object) => RequestLoggerOptions<Record<string, string | undefined>>),
  handler: (request: object, ...rest: unknown[]) => unknown,
): (request: object, ...rest: unknown[]) => Promise<unknown> {
  void pendingTraceProject()
  return (request, ...rest) => {
    const resolved = typeof options === 'function' ? options(request) : options
    const writer = writerFor(request, resolved)
    const traceId = traceIdOfRequest(request)
    const saves: Promise<void>[] = []
    const handleAndLogTheThrow = async () => {
      const projectForTheTraceName = traceId ? pendingTraceProject() : undefined
      if (projectForTheTraceName) await projectForTheTraceName
      try {
        return await handler(request, ...rest)
      } catch (thrown) {
        logThrown(writer, thrown)
        throw thrown
      } finally {
        const saving = waitForSaves(saves)
        if (saving) await saving
      }
    }
    return runWithTrace(traceId, () => storage.run(writer, () => runCollectingSaves(saves, handleAndLogTheThrow)))
  }
}

/**
 * Retrieve the request-scoped logger.
 *
 * Returns an anonymous writer (no request labels) when called outside a
 * request. `withLogging` unwinds the scope when a handler settles, so this is
 * genuinely anonymous rather than whatever ran last.
 */
export function getLogger(): LogWriter {
  return storage.getStore() ?? createLogWriter({})
}
