/**
 * Receive client logs over plain HTTP, for a backend that is not Cloud Functions
 * (#34).
 *
 * The client half was already portable — `logFunction` is any
 * `(payload) => Promise<unknown>`, and `httpsCallable()` merely happens to fit.
 * What was missing was a receiving end that does not require a callable.
 *
 * It needs no framework. It reads `method`, `headers` and the body, and writes through
 * `statusCode` / `setHeader` / `end`, the Node core shapes, which `http.createServer`,
 * Express and a Firebase `onRequest` all give. A body that a framework has parsed is used
 * as it is; one that nobody has read is read here, because `express.json()` skips a `fetch`
 * with no `Content-Type` and refuses more than 100 KB, a small screenshot.
 */

import { finished, type Readable } from 'stream'
import { ClientLogError, createClientLogHandler, type ClientLogHandlerConfig } from './logHandler'
import type { LogPayload } from '../shared/types'
import { resolveTraceProject, runWithTrace, traceIdFromHeaders } from './traceContext'

/** The parts of a request this handler reads. */
export interface HttpLogRequest {
  method?: string
  headers: Record<string, string | string[] | undefined>
  /**
   * The body, where a framework has parsed it. A string or a `Buffer` is read as JSON. Left
   * out, the request is read as the stream that Node's `IncomingMessage` is.
   */
  body?: unknown
}

/** The parts of a response this handler writes. */
export interface HttpLogResponse {
  statusCode: number
  setHeader(name: string, value: string): unknown
  end(body?: string): unknown
}

export interface HttpLogHandlerConfig extends ClientLogHandlerConfig {
  /**
   * Who is allowed to POST a log.
   *
   * Required, and with no default, because the honest default does not exist. A
   * callable gets Firebase's own token check for free; an HTTP endpoint gets
   * nothing, and an open one writes to the customer's Cloud Logging bill on
   * anyone's say-so.
   *
   * This is a **gate, not an identity check**. The handler never reads
   * `request.auth` — `userId` arrives self-reported in the client's own labels
   * either way. Its job is to keep strangers out, not to establish who is
   * speaking.
   *
   * Verify a Firebase ID token:
   *
   *     import { getAuth } from 'firebase-admin/auth'
   *     authorize: async (req) => {
   *       const header = String(req.headers.authorization ?? '')
   *       if (!header.startsWith('Bearer ')) return false
   *       try { await getAuth().verifyIdToken(header.slice(7)); return true }
   *       catch { return false }
   *     }
   *
   * Pass the literal `'unauthenticated'` to open the endpoint deliberately —
   * behind a VPC, an API gateway, or IAM that already did the work. It is spelled
   * out at the call site so nobody arrives there by omission.
   */
  authorize: ((request: HttpLogRequest) => boolean | Promise<boolean>) | 'unauthenticated'

  /**
   * Value for `Access-Control-Allow-Origin`. Defaults to `*`, matching
   * `createClientLogFunction`'s `cors: true`.
   *
   * A gate that reads a cookie works only when the page and this handler are on the
   * same origin. The handler never sends `Access-Control-Allow-Credentials`, so a
   * browser blocks a request that carries a cookie to another origin, whatever this
   * value is. Across origins, send a bearer token in a header.
   */
  allowOrigin?: string
}

const MAX_BODY_BYTES = 10 * 1024 * 1024
const HEADERS_ALLOWED_WHEN_NONE_ARE_ASKED = 'Content-Type, Authorization'

const STATUS: Record<ClientLogError['code'], number> = {
  'invalid-argument': 400,
  internal: 500,
}

function send(res: HttpLogResponse, status: number, body?: Record<string, string>): void {
  res.statusCode = status
  if (body) {
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify(body))
  } else {
    res.end()
  }
}

function answerPreflight(req: HttpLogRequest, res: HttpLogResponse): void {
  const asked = req.headers['access-control-request-headers']
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', asked ? String(asked) : HEADERS_ALLOWED_WHEN_NONE_ARE_ASKED)
  res.setHeader('Vary', 'Origin, Access-Control-Request-Headers')
  res.setHeader('Access-Control-Max-Age', '3600')
  return send(res, 204)
}

type BodyRead = { entry: unknown } | { status: 400 | 408 | 413 | 500; error: string }

const TOO_LARGE: BodyRead = { status: 413, error: 'The request body is over 10 MB' }

function parseJson(text: string): BodyRead {
  try {
    return { entry: JSON.parse(text) as unknown }
  } catch {
    return { status: 400, error: 'The request body is not JSON' }
  }
}

/**
 * Bytes over the limit are thrown away as they arrive, and the connection stays open: a server
 * that closes it while the client is still sending gives the client a broken pipe, not the 413.
 */
function readUpToTheLimit(request: Readable): Promise<BodyRead> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    let bytes = 0
    const keep = (chunk: Buffer | string): void => {
      const buffer = Buffer.from(chunk)
      bytes += buffer.length
      if (bytes <= MAX_BODY_BYTES) {
        chunks.push(buffer)
        return
      }
      request.off('data', keep)
      chunks.length = 0
      resolve(TOO_LARGE)
    }
    finished(request, { writable: false }, (failure) => {
      resolve(
        failure
          ? { status: 408, error: 'The request body did not arrive whole' }
          : parseJson(Buffer.concat(chunks).toString('utf-8')),
      )
    })
    request.on('data', keep)
    request.resume()
  })
}

function unreadStreamOf(req: HttpLogRequest): Readable | undefined {
  const stream = req as unknown as Partial<Readable>
  if (typeof stream.on !== 'function' || stream.readableDidRead || stream.readableEnded) return undefined
  return stream as Readable
}

function isEmptyObject(value: unknown): boolean {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype && Object.keys(value).length === 0
}

/**
 * Express 4's body parsers leave `{}` on a request they skip, so an empty object on a stream
 * that nobody has read is no body.
 */
async function readBody(req: HttpLogRequest): Promise<BodyRead> {
  const unread = unreadStreamOf(req)
  if (unread && (req.body === undefined || isEmptyObject(req.body))) {
    if (Number(req.headers['content-length']) > MAX_BODY_BYTES) return TOO_LARGE
    return readUpToTheLimit(unread)
  }
  if (typeof req.body === 'string') return parseJson(req.body)
  if (req.body instanceof Uint8Array) return parseJson(Buffer.from(req.body).toString('utf-8'))
  if (req.body !== undefined) return { entry: req.body }
  return {
    status: 500,
    error:
      'No request body: it was read before this handler and not put on req.body. ' +
      'Mount the handler before whatever reads it, or leave the parsed body there, as express.json() does',
  }
}

async function handleUnderRequestTrace(
  handler: (request: { data: LogPayload }) => Promise<void>,
  req: HttpLogRequest,
  entry: unknown,
): Promise<void> {
  await resolveTraceProject()
  await runWithTrace(traceIdFromHeaders(req.headers), () =>
    handler({ data: entry as LogPayload }),
  )
}

/**
 * Build a request handler that receives `LogPayload` over HTTP. It answers 204, or 400 for a
 * request that holds no entry, 401, 405 or 413. A body that did not arrive whole is 408, and one
 * that was read before the handler 500, because a client drops an entry that is answered 400.
 *
 *     import { createServer } from 'http'
 *     import { createHttpLogHandler } from '@dasasian/firebase-structured-logger/functions'
 *
 *     createServer(createHttpLogHandler({ bucket, authorize })).listen(8080)
 *
 * In Express, mount it with `app.all`, so it also answers the browser's `OPTIONS` request:
 * `app.all('/fsl-client-logs', createHttpLogHandler({ bucket, authorize }))`. It reads the body itself, up
 * to 10 MB of JSON whatever the `Content-Type`. A body a parser has put on `req.body` is used
 * as it is, and then the parser's own limit and types apply.
 *
 * `authorize` is asked before the body is read, so a stranger cannot fill the memory.
 *
 * On the client, point `logFunction` at it:
 *
 *     import { httpsLogFunction } from '@dasasian/firebase-structured-logger/client'
 *
 *     logFunction: httpsLogFunction('/fsl-client-logs', () => user.getIdToken())
 *
 * The entry's rules are those of `createClientLogHandler`. Entries it writes carry the
 * request's trace, read from `X-Cloud-Trace-Context` or `traceparent`, so they group with the
 * platform's own request log. firebase-functions does that only inside its own wrappers, so
 * this handler reads the headers itself.
 */
export function createHttpLogHandler(
  config: HttpLogHandlerConfig,
): (req: HttpLogRequest, res: HttpLogResponse) => Promise<void> {
  const handler = createClientLogHandler(config)
  const allowOrigin = config.allowOrigin ?? '*'

  return async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', allowOrigin)
    res.setHeader('Vary', 'Origin')

    if (req.method === 'OPTIONS') return answerPreflight(req, res)

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS')
      return send(res, 405, { error: 'Use POST' })
    }

    if (config.authorize !== 'unauthenticated') {
      let allowed = false
      try {
        allowed = await config.authorize(req)
      } catch (err) {
        console.warn('[fsl] authorize() threw; rejecting the request:', err)
      }
      if (!allowed) return send(res, 401, { error: 'Unauthorized' })
    }

    try {
      const read = await readBody(req)
      if ('error' in read) return send(res, read.status, { error: read.error })
      await handleUnderRequestTrace(handler, req, read.entry)
      return send(res, 204)
    } catch (err) {
      if (err instanceof ClientLogError) {
        return send(res, STATUS[err.code], { error: err.message })
      }
      console.error('[fsl] Unhandled error in the HTTP log handler:', err)
      return send(res, 500, { error: 'Failed to process log' })
    }
  }
}
