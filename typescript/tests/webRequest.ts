/**
 * `withLogging` around a web request's handler, in real Express 4 and 5 apps on a local port
 * and in a Firebase `onRequest`, with the lines read as they are written to stdout and stderr.
 *
 * Run: npx tsx tests/webRequest.ts
 */

import { once } from 'events'
import { createRequire } from 'module'
import type { AddressInfo } from 'net'
import path from 'path'
import express5, { type Express, type NextFunction, type Request, type Response } from 'express'
import { onRequest, type Request as FirebaseRequest } from 'firebase-functions/v2/https'
import { initLogger, withLogging, logInfo, logWarn } from '../src/functions/index.js'
import { resetTraceProject } from '../src/functions/traceContext.js'
import { assert, reportResults } from './testHelpers.js'

const express4 = createRequire(path.join(process.cwd(), 'package.json'))('express-4') as typeof express5

const PROJECT = 'demo-web-request'
const LABELS = 'logging.googleapis.com/labels'
const TRACE = 'logging.googleapis.com/trace'
const TRACE_A = '105445aa7843bc8bf206b12000100000'
const TRACE_B = '0af7651916cd43dd8448eb211c80319c'

delete process.env.FUNCTIONS_EMULATOR
delete process.env.K_SERVICE
delete process.env.GOOGLE_CLOUD_PROJECT
process.env.GCLOUD_PROJECT = PROJECT

initLogger({ appId: 'web-app', minSeverity: 'DEBUG' })

interface Line {
  severity: string
  message: string
  stack_trace?: string
  context?: Record<string, unknown>
  [LABELS]: Record<string, string>
  [TRACE]?: string
}

let written: string[] = []

async function linesWrittenWhile(run: () => Promise<unknown>): Promise<Line[]> {
  written = []
  const streams = [process.stdout, process.stderr]
  const originals = streams.map((stream) => stream.write)
  for (const stream of streams) stream.write = ((chunk: string) => { written.push(String(chunk)); return true }) as typeof stream.write
  try {
    await run()
  } finally {
    streams.forEach((stream, i) => { stream.write = originals[i] })
  }
  return written.filter((chunk) => chunk.startsWith('{')).map((chunk) => JSON.parse(chunk) as Line)
}

const traceName = (traceId: string) => `projects/${PROJECT}/traces/${traceId}`
const traceHeader = (traceId: string) => ({ 'X-Cloud-Trace-Context': `${traceId}/1;o=1` })

const reachedExpress: unknown[] = []
const nextError = new Error('given to next')

function arrivalOfTwo(): () => Promise<void> {
  let arrived = 0
  let open: () => void
  const both = new Promise<void>((resolve) => (open = resolve))
  return () => {
    if (++arrived === 2) open()
    return both
  }
}

function orderApp(express: typeof express5, catchesRejections: boolean, thrownByTheApp: Error): Express {
  const app = express()
  app.set('env', 'test')
  const bothArrived = arrivalOfTwo()
  const parseBody = express.json()

  const mount = (route: string, handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>) => {
    if (catchesRejections) app.post(route, handler)
    else app.post(route, (req, res, next) => { handler(req, res, next).catch(next) })
  }

  mount('/success', withLogging((req: Request) => ({ functionName: 'orders', labels: { store: String(req.query.store) } }), async (req: Request, res: Response) => {
    logInfo('order placed')
    res.status(201).json({ ok: req.path })
  }))
  mount('/throw', withLogging({ functionName: 'orders' }, async (_req: Request, _res: Response) => {
    throw thrownByTheApp
  }))
  mount('/body', withLogging({ functionName: 'orders' }, async (req: Request, res: Response) => {
    await new Promise<void>((resolve, reject) => parseBody(req, res, (err?: unknown) => (err ? reject(err) : resolve())))
    res.sendStatus(204)
  }))
  mount('/refusal', withLogging({ functionName: 'orders' }, async (_req: Request, _res: Response) => {
    throw Object.assign(new Error('no such order'), { status: 404, expose: true })
  }))
  mount('/call-elsewhere', withLogging({ functionName: 'orders' }, async (_req: Request, _res: Response) => {
    throw Object.assign(new Error('the other server said 404'), { status: 404 })
  }))
  mount('/together', withLogging((req: Request) => ({ functionName: 'orders', labels: { store: String(req.query.store) } }), async (req: Request, res: Response) => {
    await bothArrived()
    logWarn(`from ${String(req.query.store)}`)
    res.sendStatus(204)
  }))
  mount('/passed-on', withLogging({ functionName: 'first' }, async (_req: Request, _res: Response, next: NextFunction) => next()))
  app.post('/passed-on', (_req, res) => { logWarn('second handler'); res.send('second') })
  mount('/next-error', withLogging({ functionName: 'orders' }, async (_req: Request, _res: Response, next: NextFunction) => next(nextError)))

  app.use((err: unknown, _req: Request, _res: Response, next: NextFunction) => {
    reachedExpress.push(err)
    next(err)
  })
  return app
}

async function serving(app: Express, run: (url: string) => Promise<void>): Promise<void> {
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  } finally {
    server.close()
  }
}

async function send(url: string, traceId: string, body?: string): Promise<number> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...traceHeader(traceId), 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(5_000),
  })
  await res.text()
  return res.status
}

async function testExpress(version: string, catchesRejections: boolean): Promise<void> {
  const express = version === '4' ? express4 : express5
  const thrownByTheApp = new Error(`card reader gone in Express ${version}`)
  const app = orderApp(express, catchesRejections, thrownByTheApp)
  await serving(app, async (url) => {
    let status = 0
    const request = (route: string, body?: string) =>
      linesWrittenWhile(async () => { status = await send(`${url}${route}`, TRACE_A, body) })

    console.log(`\nTest: Express ${version}, a request that ends well`)
    let lines = await request('/success?store=s1')
    assert('the answer is the handler\'s', status === 201, `got ${status}`)
    assert('its line has the function name and the label from the request',
      lines.length === 1 && lines[0][LABELS].functionName === 'orders' && lines[0][LABELS].store === 's1', JSON.stringify(lines))
    assert('and the trace of the headers', lines[0]?.[TRACE] === traceName(TRACE_A), String(lines[0]?.[TRACE]))

    console.log(`\nTest: Express ${version}, a throw`)
    reachedExpress.length = 0
    lines = await request('/throw')
    assert('Express answers 500', status === 500, `got ${status}`)
    assert('and got the same error', reachedExpress.length === 1 && reachedExpress[0] === thrownByTheApp)
    assert('one ERROR with the stack, the labels and the trace',
      lines.length === 1 && lines[0].severity === 'ERROR' && !!lines[0].stack_trace
        && lines[0][LABELS].functionName === 'orders' && lines[0][TRACE] === traceName(TRACE_A), JSON.stringify(lines))

    console.log(`\nTest: Express ${version}, a broken JSON body inside the wrapped route`)
    lines = await request('/body', '{"item":')
    assert('Express answers 400', status === 400, `got ${status}`)
    assert('one WARNING with the status and no stack',
      lines.length === 1 && lines[0].severity === 'WARNING' && lines[0].context?.status === 400 && lines[0].stack_trace === undefined, JSON.stringify(lines))

    console.log(`\nTest: Express ${version}, a refusal, and the failed call to another server`)
    lines = await request('/refusal')
    assert('Express answers 404', status === 404, `got ${status}`)
    assert('an error that says it is a refusal is a WARNING',
      lines.length === 1 && lines[0].severity === 'WARNING' && lines[0].context?.status === 404 && lines[0].stack_trace === undefined, JSON.stringify(lines))
    lines = await request('/call-elsewhere')
    assert('a bare status is an ERROR', lines.length === 1 && lines[0].severity === 'ERROR' && !!lines[0].stack_trace, JSON.stringify(lines))

    console.log(`\nTest: Express ${version}, two requests at one time`)
    lines = await linesWrittenWhile(() => Promise.all([
      send(`${url}/together?store=a`, TRACE_A),
      send(`${url}/together?store=b`, TRACE_B),
    ]))
    const of = (store: string) => lines.find((line) => line.message === `from ${store}`)
    assert('each keeps its own label and trace',
      lines.length === 2 && of('a')?.[LABELS].store === 'a' && of('a')?.[TRACE] === traceName(TRACE_A)
        && of('b')?.[LABELS].store === 'b' && of('b')?.[TRACE] === traceName(TRACE_B), JSON.stringify(lines))

    console.log(`\nTest: Express ${version}, next`)
    lines = await request('/passed-on')
    assert('next() reaches the next handler', status === 200 && lines.length === 1 && lines[0].message === 'second handler', `${status} ${JSON.stringify(lines)}`)
    reachedExpress.length = 0
    lines = await request('/next-error')
    assert('next(error) reaches Express and is not logged', status === 500 && reachedExpress[0] === nextError && lines.length === 0, `${status} ${JSON.stringify(lines)}`)
  })
}

async function testFirebaseOnRequest(): Promise<void> {
  console.log('\nTest: onRequest(withLogging(…)), where Firebase adds the trace too')
  const app = express5()
  const order = onRequest(withLogging({ functionName: 'order' }, async (_req: FirebaseRequest, res: Response) => {
    logWarn('from a function')
    res.sendStatus(204)
  }))
  app.post('/order', (req, res) => { void order(req as FirebaseRequest, res) })
  await serving(app, async (url) => {
    const lines = await linesWrittenWhile(() => send(`${url}/order`, TRACE_B))
    assert('the line has the function name', lines.length === 1 && lines[0][LABELS].functionName === 'order', JSON.stringify(lines))
    assert('and one trace', written.join('').split(TRACE).length === 2 && lines[0]?.[TRACE] === traceName(TRACE_B), written.join(''))
  })
}

async function testArgumentsAndHeaders(): Promise<void> {
  console.log('\nTest: arguments, results and the headers of other shapes')
  const second = {}
  const third = () => {}
  const result = {}
  let received: unknown[] = []
  const wrapped = withLogging({ functionName: 'f' }, async (req: { headers?: unknown; auth?: { uid: string } }, res: object, next: () => void) => {
    received = [req, res, next]
    logWarn('line')
    return result
  })
  let returned: unknown
  const request = { headers: new Headers(traceHeader(TRACE_A)), auth: { uid: 'u1' } }
  let lines = await linesWrittenWhile(async () => { returned = await wrapped(request, second, third) })
  assert('every argument arrives unchanged', received[0] === request && received[1] === second && received[2] === third)
  assert('and the result comes back unchanged', returned === result)
  assert('a fetch Headers gives the trace', lines[0]?.[TRACE] === traceName(TRACE_A), JSON.stringify(lines))
  assert('userId is auth.uid', lines[0]?.[LABELS].userId === 'u1')

  lines = await linesWrittenWhile(() => wrapped({}, second, third))
  assert('a request with no headers has no trace', lines.length === 1 && lines[0][TRACE] === undefined, JSON.stringify(lines))
}

async function testSignInThatIsNotFirebase(): Promise<void> {
  console.log('\nTest: a sign-in of another kind is a label')
  const app = express5()
  app.use((req, _res, next) => { Object.assign(req, { user: { id: 'u9' } }); next() })
  app.post('/signed-in', withLogging((req: Request & { user?: { id: string } }) => ({ functionName: 'orders', labels: { userId: req.user?.id } }), async (_req: Request, res: Response) => {
    logWarn('signed in elsewhere')
    res.sendStatus(204)
  }))
  await serving(app, async (url) => {
    const lines = await linesWrittenWhile(() => send(`${url}/signed-in`, TRACE_A))
    assert('the label is the userId', lines[0]?.[LABELS].userId === 'u9', JSON.stringify(lines))
  })
}

async function testProjectLookedUp(): Promise<void> {
  console.log('\nTest: on Cloud Run the first request waits for the project, and only one with a trace')
  delete process.env.GCLOUD_PROJECT
  process.env.K_SERVICE = 'orders'
  resetTraceProject()
  const realFetch = globalThis.fetch
  let asked = 0
  let answerTheLookup: () => void = () => {}
  globalThis.fetch = (() => {
    asked++
    return new Promise((resolve) => { answerTheLookup = () => resolve(new globalThis.Response(PROJECT)) })
  }) as typeof fetch

  let started = 0
  const wrapped = withLogging({ functionName: 'f' }, async (_req: object, _res: object, _next?: unknown) => {
    started++
    logWarn('line')
  })
  assert('the lookup starts when the handler is wrapped', asked === 1, `asked ${asked} times`)

  let startedAtOnce = false
  await linesWrittenWhile(() => {
    const running = wrapped({ headers: {} }, {})
    startedAtOnce = started === 1
    return running
  })
  assert('a request with no trace starts at once', startedAtOnce)

  let startedBeforeTheAnswer = true
  const lines = await linesWrittenWhile(async () => {
    const running = wrapped({ headers: traceHeader(TRACE_A) }, {})
    await new Promise((resolve) => setImmediate(resolve))
    startedBeforeTheAnswer = started === 2
    answerTheLookup()
    await running
  })
  assert('a traced one has not started before the answer', !startedBeforeTheAnswer)
  assert('its first line has the full trace name', lines[0]?.[TRACE] === traceName(TRACE_A), JSON.stringify(lines))

  await linesWrittenWhile(() => {
    const running = wrapped({ headers: traceHeader(TRACE_B) }, {})
    startedAtOnce = started === 3
    return running
  })
  assert('once known, a traced request starts at once', startedAtOnce)
  assert('the project was asked for once', asked === 1, `asked ${asked} times`)

  globalThis.fetch = realFetch
  delete process.env.K_SERVICE
  process.env.GCLOUD_PROJECT = PROJECT
  resetTraceProject()
}

async function main(): Promise<void> {
  await testExpress('4', false)
  await testExpress('5', true)
  await testFirebaseOnRequest()
  await testArgumentsAndHeaders()
  await testSignInThatIsNotFirebase()
  await testProjectLookedUp()
  reportResults()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
