/**
 * `createHttpLogHandler` over real sockets, the parts that are Node's own: who reads the body
 * behind which framework, a connection that drops, a length that is wrong, the size limit on
 * the wire, and JSON that JavaScript treats specially. The rules every receiver follows are in
 * `server-cases/receiver/`.
 *
 * Runs with FUNCTIONS_EMULATOR unset, so the lines are those of a live server, and writes the
 * local log file too, as any development server does.
 *
 * Run: npx tsx tests/receiver.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset: this suite reads the lines of a live server')
  process.exit(1)
}
delete process.env.K_SERVICE
delete process.env.NODE_ENV

import './browserStubs.js'
import fs from 'fs'
import http from 'http'
import net, { type AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import express from 'express'
import { assert, reportResults, readLastEntry, clearLog } from './testHelpers.js'

const LOG_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-receiver-'))
const TEN_MB = 10 * 1024 * 1024
const ENTRY = { message: 'hello', severity: 'WARNING', labels: { appId: 'web' } }

type Line = Record<string, unknown> & { 'logging.googleapis.com/labels': Record<string, string> }
type Listener = http.RequestListener

const lines: Line[] = []
const notices: string[] = []

function captureLines(): void {
  for (const stream of [process.stdout, process.stderr]) {
    const write = stream.write.bind(stream)
    stream.write = ((chunk: string, ...rest: unknown[]) => {
      if (String(chunk).startsWith('{')) lines.push(JSON.parse(String(chunk)) as Line)
      else if (String(chunk).startsWith('[fsl]')) notices.push(String(chunk))
      else return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
      return true
    }) as typeof stream.write
  }
}

async function withServer<T>(listener: Listener, run: (port: number) => Promise<T>): Promise<T> {
  const server = http.createServer(listener)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    return await run((server.address() as AddressInfo).port)
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

interface Answer {
  status: number
  body: string
}

function answerWithin(milliseconds: number, answer: Promise<Answer>): Promise<Answer> {
  let timer: NodeJS.Timeout
  const hung = new Promise<Answer>((resolve) => (timer = setTimeout(() => resolve({ status: 0, body: 'no answer' }), milliseconds)))
  return Promise.race([answer, hung]).finally(() => clearTimeout(timer))
}

function post(port: number, body: string | Buffer, headers: Record<string, string> = {}): Promise<Answer> {
  return answerWithin(10_000, fetch(`http://127.0.0.1:${port}/`, { method: 'POST', headers, body: Buffer.from(body) })
    .then(async (response) => ({ status: response.status, body: await response.text() })))
}

/** Sends exactly these bytes, and gives what came back once the server closes or falls silent. */
function sendRaw(port: number, bytes: string, { dropAfter }: { dropAfter?: number } = {}): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    let received = ''
    let silence: NodeJS.Timeout
    const settle = (): void => {
      clearTimeout(silence)
      socket.destroy()
      resolve(received)
    }
    socket.on('data', (data) => {
      received += String(data)
      clearTimeout(silence)
      silence = setTimeout(settle, 100)
    })
    socket.on('close', settle)
    socket.on('error', settle)
    socket.write(bytes)
    silence = setTimeout(settle, dropAfter ?? 3000)
  })
}

const head = (length: number): string => `POST / HTTP/1.1\r\nHost: x\r\nContent-Length: ${length}\r\n\r\n`

async function main(): Promise<void> {
  const { initLogger } = await import('../src/functions/logger.js')
  const { createHttpLogHandler } = await import('../src/functions/httpHandler.js')
  const { createClientLogHandler, ClientLogError } = await import('../src/functions/logHandler.js')
  initLogger({ appId: 'server-app', logLocalDir: LOG_DIR })
  captureLines()

  const open = createHttpLogHandler({ authorize: 'unauthenticated' })
  const json = JSON.stringify(ENTRY)

  async function writes(name: string, listener: Listener, body: string, headers?: Record<string, string>): Promise<void> {
    lines.length = 0
    const answer = await withServer(listener, (port) => post(port, body, headers))
    assert(`${name}: 204 and the line`, answer.status === 204 && lines.length === 1 && lines[0].message === 'hello', `${answer.status} ${answer.body} ${lines.length} lines`)
  }

  function behind(...middleware: express.RequestHandler[]): Listener {
    const app = express()
    for (const step of middleware) app.use(step)
    app.all('/', open)
    return app
  }

  console.log('\nTest: who reads the body')
  await writes('plain http.createServer', open, json)
  await writes('express() with no parser', behind(), json)
  await writes('express.json(), no Content-Type: the handler reads it', behind(express.json()), json)
  await writes('express.json() with its type', behind(express.json()), json, { 'Content-Type': 'application/json' })
  await writes('express.raw() for every type', behind(express.raw({ type: '*/*' })), json)
  await writes('express.text() for every type', behind(express.text({ type: '*/*' })), json)
  await writes('express.raw() for another type', behind(express.raw()), json)
  await writes('a parser that leaves {} on what it skips, as Express 4 does', behind((req, _res, next) => { req.body = req.body || {}; next() }), json)

  const asFirebaseOnRequest = (parse: (raw: Buffer) => unknown): express.RequestHandler => async (req, _res, next) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const raw = Buffer.concat(chunks)
    Object.assign(req, { rawBody: raw, body: parse(raw) })
    next()
  }
  await writes('the whole body in rawBody and an object in body, as onRequest has', behind(asFirebaseOnRequest((raw) => JSON.parse(String(raw)))), json)
  await writes('the same with a text in body', behind(asFirebaseOnRequest(String)), json)
  await writes('the same with a Buffer in body', behind(asFirebaseOnRequest((raw) => raw)), json)

  console.log('\nTest: a body somebody else has read, and not put on req.body')
  lines.length = 0
  const consumed = await withServer(behind(asFirebaseOnRequest(() => undefined)), (port) => post(port, json))
  assert('500 at once, saying so, so that the entry waits', consumed.status === 500 && consumed.body.includes('read before this handler'), `${consumed.status} ${consumed.body}`)
  const consumedEmpty = await withServer(behind(asFirebaseOnRequest(() => undefined)), (port) => post(port, ''))
  assert('an empty body too', consumedEmpty.status === 500, `${consumedEmpty.status} ${consumedEmpty.body}`)
  assert('nothing written', lines.length === 0)

  console.log('\nTest: authorize is asked before the body is read')
  let readBeforeAsked: boolean | undefined
  const refusing = createHttpLogHandler({ authorize: (req) => { readBeforeAsked = (req as http.IncomingMessage).readableDidRead; return false } })
  const early = await withServer(refusing, (port) => sendRaw(port, head(1000)))
  assert('a stranger is answered 401 before any body has been sent', early.startsWith('HTTP/1.1 401'), early.split('\r\n')[0])
  assert('and nothing had been read', readBeforeAsked === false)

  lines.length = 0
  const readsTheBody = createHttpLogHandler({ authorize: (req) => (req.body as { message?: string } | undefined)?.message === 'hello' })
  const app = express()
  app.use(express.json())
  app.all('/', readsTheBody)
  const behindParser = await withServer(app, (port) => post(port, json, { 'Content-Type': 'application/json' }))
  assert('an authorize that reads req.body behind a parser still works', behindParser.status === 204, `${behindParser.status}`)
  const withoutParser = await withServer(readsTheBody, (port) => post(port, json))
  assert('with no parser it finds none, as before', withoutParser.status === 401, `${withoutParser.status}`)

  const consumes = (keep: boolean) => createHttpLogHandler({
    authorize: async (req) => {
      const chunks: Buffer[] = []
      for await (const chunk of req as http.IncomingMessage) chunks.push(chunk as Buffer)
      if (keep) req.body = Buffer.concat(chunks)
      return true
    },
  })
  await writes('an authorize that reads the stream and leaves it on req.body', consumes(true), json)
  const eaten = await withServer(consumes(false), (port) => post(port, json))
  assert('one that reads the stream and keeps it: 500, no hang', eaten.status === 500 && eaten.body.includes('read before this handler'), `${eaten.status} ${eaten.body}`)

  await writes('an authorize that paused the stream', createHttpLogHandler({ authorize: (req) => { (req as http.IncomingMessage).pause(); return true } }), json)

  console.log('\nTest: a connection that drops, and a length that is wrong')
  const settled: string[] = []
  const watched: Listener = (req, res) => void open(req, res).then(() => settled.push('done'), () => settled.push('failed'))
  lines.length = 0
  await withServer(watched, async (port) => {
    await sendRaw(port, head(json.length) + json.slice(0, 20), { dropAfter: 50 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert('half a body and a dropped connection: the handler ends, writing nothing', settled.join() === 'done' && lines.length === 0, `${settled} ${lines.length}`)
    const next = await post(port, json)
    assert('and the server still serves', next.status === 204)
  })

  let slowly: () => void = () => {}
  const afterTheDrop = createHttpLogHandler({ authorize: () => new Promise((resolve) => (slowly = () => resolve(true))) })
  settled.length = 0
  lines.length = 0
  await withServer((req, res) => void afterTheDrop(req, res).then(() => settled.push('done')), async (port) => {
    await sendRaw(port, head(json.length) + json.slice(0, 20), { dropAfter: 50 })
    await new Promise((resolve) => setTimeout(resolve, 50))
    slowly()
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert('dropped while authorize was still asking: the handler ends too', settled.join() === 'done' && lines.length === 0, `${settled} ${lines.length}`)
  })

  lines.length = 0
  settled.length = 0
  await withServer(watched, async (port) => {
    await sendRaw(port, head(json.length + 500) + json, { dropAfter: 200 })
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert('a Content-Length longer than the body, then gone: nothing written', settled.join() === 'done' && lines.length === 0, `${settled} ${lines.length}`)
  })
  let statusOfABrokenBody = 0
  await withServer(
    (req, res) => void open(req, res).then(() => (statusOfABrokenBody = res.statusCode)),
    async (port) => {
      await sendRaw(port, head(json.length) + json.slice(0, 20), { dropAfter: 50 })
      await new Promise((resolve) => setTimeout(resolve, 100))
    },
  )
  assert('a body that breaks off is 408, which is no refusal', statusOfABrokenBody === 408, String(statusOfABrokenBody))

  const short = await withServer(open, (port) => sendRaw(port, head(20) + json))
  assert('a Content-Length shorter than the body: 400, the text is cut', short.startsWith('HTTP/1.1 400'), short.split('\r\n')[0])

  console.log('\nTest: the size limit')
  const keepAlive = new http.Agent({ keepAlive: true })
  const padded = (size: number): string => json + ' '.repeat(size - json.length)
  await writes('exactly 10 MB', open, padded(TEN_MB))
  const declared = await withServer(open, (port) => sendRaw(port, head(TEN_MB + 1)))
  assert('a declared length over the limit is answered before any of the body is sent', declared.startsWith('HTTP/1.1 413'), declared.split('\r\n')[0])
  lines.length = 0
  for (const size of [TEN_MB + 1, 30 * TEN_MB / 10]) {
    const answer = await withServer(open, (port) => post(port, padded(size)))
    assert(`${size} bytes: the client receives the 413`, answer.status === 413, `${answer.status} ${answer.body}`)
    const chunked = await withServer(open, (port) => answerWithin(10_000, new Promise<Answer>((resolve) => {
      const sentWhole = new Promise<void>((sent) => queueMicrotask(() => request.on('finish', () => sent())))
      const request = http.request({ port, method: 'POST', agent: keepAlive }, (response) => {
        response.resume()
        void sentWhole.then(() => resolve({ status: response.statusCode!, body: '' }))
      })
      request.on('error', (error) => resolve({ status: 0, body: String(error) }))
      for (let sent = 0; sent < size; sent += 65536) request.write(Buffer.alloc(Math.min(65536, size - sent), 32))
      request.end()
    })))
    assert(`${size} bytes with no declared length: 413`, chunked.status === 413, `${chunked.status} ${chunked.body}`)
  }
  assert('nothing written', lines.length === 0)
  keepAlive.destroy()

  console.log('\nTest: names that mean something to JavaScript')
  const special = '{"message":"hello","severity":"WARNING","__proto__":{"a":1},"labels":{"__proto__":"x","constructor":"c","toString":"t"},' +
    '"jsonPayload":{"__proto__":{"severity":"EMERGENCY"},"constructor":{"prototype":{"polluted":1}},"context":{"__proto__":{"polluted":1}},' +
    '"breadcrumbs":[{"__proto__":{"polluted":1},"constructor":"c"}],"error":{"__proto__":{"stack":5},"constructor":"c"}},' +
    '"attachments":{"__proto__":"eA=="}}'
  await writes('__proto__ and constructor in every object', open, special)
  assert('the severity is the entry’s own', lines[0]?.severity === 'WARNING')
  assert('constructor and toString are fields like any other', lines[0]?.['logging.googleapis.com/labels'].constructor === ('c' as unknown) && lines[0]['logging.googleapis.com/labels'].toString === ('t' as unknown))
  assert('no prototype was changed', ({} as { polluted?: number }).polluted === undefined && ([] as unknown as { polluted?: number }).polluted === undefined)

  console.log('\nTest: very deep nesting')
  const nested = (depth: number): string => '['.repeat(depth) + ']'.repeat(depth)
  const deep = (context: string): string => `{"message":"hello","severity":"WARNING","jsonPayload":{"context":${context}}}`
  await writes('1000 levels', open, deep(nested(1000)))
  assert('are written', lines[0]?.context !== undefined && lines[0]['logging.googleapis.com/labels'].ignoredFields === undefined)
  for (const depth of [1001, 1_000_000]) {
    await writes(`${depth} levels`, open, deep(nested(depth)))
    assert(`${depth} levels are left out and named`, lines[0]?.context === undefined && lines[0]?.['logging.googleapis.com/labels'].ignoredFields === 'context', JSON.stringify(lines[0]).slice(0, 200))
    assert('with a text in place of the value', (lines[0]?.ignoredFields as { context?: string }).context === '[nested too deeply]')
  }
  await writes('deep under a label', open, `{"message":"hello","severity":"WARNING","labels":{"a":${nested(100_000)}}}`)
  await writes('deep under a reserved name', open, `{"message":"hello","severity":"WARNING","jsonPayload":{"httpRequest":${nested(100_000)}}}`)

  console.log('\nTest: the local log file follows the same rules')
  clearLog(LOG_DIR)
  await writes('a reserved name and a damaged part', open, JSON.stringify({ ...ENTRY, jsonPayload: { severity: 'EMERGENCY', breadcrumbs: [null], extra: 1 } }))
  const local = readLastEntry(LOG_DIR)
  assert('its severity is the entry’s', local?.severity === 'WARNING', local?.severity)
  assert('it names what was left out', local?.labels?.ignoredFields === 'breadcrumbs,severity', local?.labels?.ignoredFields)
  assert('and keeps the values', JSON.stringify(local?.jsonPayload) === '{"breadcrumbs":[],"extra":1,"ignoredFields":{"severity":"EMERGENCY","breadcrumbs":[null]}}', JSON.stringify(local?.jsonPayload))

  console.log('\nTest: the callable follows the same rules')
  const callable = createClientLogHandler()
  for (const data of [null, undefined, 'text', []]) {
    const refused = await callable({ data: data as never }).then(() => 'written', (error: unknown) => (error instanceof ClientLogError ? error.code : String(error)))
    assert(`${JSON.stringify(data)} as data is invalid-argument`, refused === 'invalid-argument', refused)
  }
  lines.length = 0
  await callable({ data: { ...ENTRY, jsonPayload: { severity: 'EMERGENCY' } } as never })
  assert('a reserved name is left out', lines[0]?.severity === 'WARNING' && lines[0]['logging.googleapis.com/labels'].ignoredFields === 'severity')

  console.log('\nTest: an error with no text, from the client logger to the line')
  const { initLogger: initClientLogger, getClientLogger } = await import('../src/client/logger.js')
  lines.length = 0
  await withServer(open, async (port) => {
    const answers: number[] = []
    initClientLogger({ appId: 'web', releaseId: 'r1', logFunction: async (payload) => answers.push((await post(port, JSON.stringify(payload))).status) })
    getClientLogger().error(new TypeError())
    await new Promise((resolve) => setTimeout(resolve, 200))
    assert('logger.error(new TypeError()) is answered 204', answers.join() === '204', answers.join())
  })
  assert('and is on a line as TypeError', lines.length === 1 && lines[0].message === 'TypeError' && lines[0].severity === 'ERROR', JSON.stringify(lines).slice(0, 300))

  console.log('\nTest: the backend’s own error with no text')
  const { createLogWriter } = await import('../src/functions/logger.js')
  lines.length = 0
  createLogWriter({}).error(new TypeError())
  createLogWriter({}).error('  ')
  createLogWriter({}).error(Object.assign(new Error(), { name: '' }), { errorType: 'CheckoutError' })
  createLogWriter({}).error(Object.assign(new Error(), { name: '' }))
  assert('is named on its line', lines.map((line) => line.message).join() === 'TypeError,Error,CheckoutError,(no message)', lines.map((line) => line.message).join())

  console.log('\nTest: a reserved name is left out, and no warning is written for it')
  assert('no [fsl] notice about entries', notices.filter((notice) => /ignored|left out/i.test(notice)).length === 0, notices.join(''))

  fs.rmSync(LOG_DIR, { recursive: true, force: true })
  reportResults()
  process.exit(0)
}

main().catch((err) => {
  fs.rmSync(LOG_DIR, { recursive: true, force: true })
  console.error('Fatal:', err)
  process.exit(1)
})
