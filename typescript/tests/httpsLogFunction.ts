/**
 * `httpsLogFunction` against real HTTP servers on this machine, and through the real logger
 * where the question is whether an entry still waits. `createHttpLogHandler` is the receiver;
 * a server of the test's own records bytes and headers and answers as told.
 *
 * Run: FUNCTIONS_EMULATOR=true npx tsx tests/httpsLogFunction.ts
 */

import { localStorageStub, setVisibility, aMinuteLater } from './browserStubs.js'
import { IDBFactory } from 'fake-indexeddb'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import os from 'os'
import path from 'path'
import { httpsLogFunction, initLogger } from '../src/client/index.js'
import { httpsLogFunctionWithTimeLimit } from '../src/client/httpsLogFunction.js'
import { configureRateLimiter } from '../src/client/rateLimiter.js'
import { captureEntries, resetSession } from '../src/testing.js'
import { initLogger as initServerLogger } from '../src/functions/logger.js'
import { createHttpLogHandler } from '../src/functions/httpHandler.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults, readLastEntry } from './testHelpers.js'

const globals = globalThis as Record<string, unknown>
const sends = captureEntries()

type LogFunction = (payload: LogPayload) => Promise<void>

interface Received {
  path: string
  method: string
  headers: http.IncomingHttpHeaders
  body: Buffer
}

interface TestServer {
  address: string
  url: string
  requests: Received[]
  close(): void
}

/** `answer` of `'silent'` never answers. A redirect points at `/elsewhere`, which answers 200. */
async function serve(answer: () => number | 'silent'): Promise<TestServer> {
  const requests: Received[] = []
  const server = http.createServer((req, res) => {
    const parts: Buffer[] = []
    req.on('data', (part: Buffer) => parts.push(part))
    req.on('end', () => {
      requests.push({ path: req.url ?? '', method: req.method ?? '', headers: req.headers, body: Buffer.concat(parts) })
      const status = req.url === '/elsewhere' ? 200 : answer()
      if (status === 'silent') return
      res.writeHead(status, status >= 300 && status < 400 ? { Location: '/elsewhere' } : {})
      res.end()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    address,
    url: `${address}/fsl-client-logs`,
    requests,
    close() {
      server.close()
      server.closeAllConnections()
    },
  }
}

function waiting(): number {
  return (JSON.parse(localStorageStub.peek('fsl_waiting_entries') ?? '[]') as unknown[]).length
}

function within<T>(milliseconds: number, work: Promise<T>): Promise<T | 'still running'> {
  let timer: NodeJS.Timeout
  const late = new Promise<'still running'>((resolve) => (timer = setTimeout(() => resolve('still running'), milliseconds)))
  return Promise.race([work, late]).finally(() => clearTimeout(timer))
}

async function freshVisit(logFunction: LogFunction) {
  globals.indexedDB = new IDBFactory()
  resetSession()
  localStorageStub.clear()
  configureRateLimiter({ burstLimit: 1000, duplicateLimit: 1000, reservedForErrors: 0 })
  const logger = initLogger({ appId: 'web', releaseId: 'r1', logFunction })
  await new Promise((resolve) => setTimeout(resolve, 10))
  return logger
}

async function logOne(logFunction: LogFunction, message = 'one entry'): Promise<void> {
  const logger = await freshVisit(logFunction)
  logger.warning(message)
  await within(5_000, sends.settled())
}

async function hideTheTab(): Promise<void> {
  setVisibility('hidden')
  await within(5_000, sends.settled())
  setVisibility('visible')
}

async function refusalOf(logFunction: LogFunction): Promise<string> {
  const entry: LogPayload = { message: 'm', severity: 'WARNING', labels: { appId: 'web', releaseId: 'r1' } }
  const outcome = await within(5_000, logFunction(entry).then(() => '', String))
  return outcome === 'still running' ? 'still running' : outcome
}

async function testTheRealReceiverTakesAnEntry() {
  console.log('\nTest: createHttpLogHandler takes an entry, with its token checked')
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-https-'))
  initServerLogger({ appId: 'server', logLocalDir: logDir, minSeverity: 'DEBUG' })
  const asked: (string | undefined)[] = []
  const server = http.createServer(
    createHttpLogHandler({
      authorize: (req) => {
        asked.push(req.headers.authorization as string | undefined)
        return req.headers.authorization === 'Bearer good'
      },
    }),
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/fsl-client-logs`
  try {
    const signedInUser = { getIdToken: async () => 'good' }
    const auth: { currentUser?: typeof signedInUser } = { currentUser: signedInUser }
    await logOne(httpsLogFunction(url, () => auth.currentUser?.getIdToken()), 'Überprüfung ✓ 日本')
    assert('the receiver was asked with the token', asked.join() === 'Bearer good', asked.join())
    assert('it wrote the entry', readLastEntry(logDir)?.message === 'Überprüfung ✓ 日本', JSON.stringify(readLastEntry(logDir)))
    assert('and the entry no longer waits', waiting() === 0, String(waiting()))

    await logOne(httpsLogFunction(url, () => 'stale'))
    assert('an entry the receiver refuses waits', waiting() === 1, String(waiting()))
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

async function testTheBodyIsTheEntryAsJson() {
  console.log('\nTest: the request is a POST of exactly the entry as JSON')
  const server = await serve(() => 204)
  try {
    const send = httpsLogFunction(server.url)
    let handed: LogPayload | undefined
    const logger = await freshVisit(async (payload) => {
      handed = payload
      await send(payload)
    })
    logger.error(new Error('Zahlung fehlgeschlagen — 支払い'), undefined, { total: 3 }, { 'note.txt': 'grüße' })
    await within(5_000, sends.settled())
    const [request] = server.requests
    assert('one request', server.requests.length === 1, String(server.requests.length))
    assert('a POST', request?.method === 'POST')
    assert('to the address', request?.path === '/fsl-client-logs', request?.path)
    assert('as JSON', request?.headers['content-type'] === 'application/json', request?.headers['content-type'])
    assert('the bytes are the entry as JSON', request?.body.equals(Buffer.from(JSON.stringify(handed), 'utf-8')) === true, request?.body.toString())
    const body = JSON.parse(request?.body.toString('utf-8') ?? '{}') as LogPayload
    assert('with the non-ASCII text', body.message === 'Zahlung fehlgeschlagen — 支払い', body.message)
    assert('and the attachment', body.attachments?.['note.txt'] === Buffer.from('grüße').toString('base64'), JSON.stringify(body.attachments))
  } finally {
    server.close()
  }
}

async function testASuccessRemovesTheEntry() {
  console.log('\nTest: after 204 and after 200 the entry no longer waits')
  for (const status of [204, 200]) {
    const server = await serve(() => status)
    try {
      await logOne(httpsLogFunction(server.url))
      assert(`${status}: sent once`, server.requests.length === 1, String(server.requests.length))
      assert(`${status}: nothing waits`, waiting() === 0, String(waiting()))
    } finally {
      server.close()
    }
  }
}

async function testARefusalKeepsTheEntry() {
  console.log('\nTest: after 401, 500 and every redirect the entry still waits')
  for (const status of [401, 500, 301, 302, 303, 307, 308]) {
    const server = await serve(() => status)
    try {
      await logOne(httpsLogFunction(server.url, () => 'secret'))
      assert(`${status}: the server was asked`, server.requests.length >= 1, String(server.requests.length))
      assert(`${status}: the entry waits`, waiting() === 1, String(waiting()))
      assert(`${status}: nothing went to the redirect's target`, !server.requests.some((r) => r.path === '/elsewhere'))
    } finally {
      server.close()
    }
  }
}

async function testNoAnswerKeepsTheEntry() {
  console.log('\nTest: an unreachable server and a silent one leave the entry waiting')
  const gone = await serve(() => 204)
  gone.close()
  await logOne(httpsLogFunction(gone.url))
  assert('unreachable: the entry waits', waiting() === 1, String(waiting()))

  const silent = await serve(() => 'silent')
  try {
    await logOne(httpsLogFunctionWithTimeLimit(silent.url, undefined, 200))
    assert('silent: the server was asked', silent.requests.length === 1, String(silent.requests.length))
    assert('silent: the entry waits', waiting() === 1, String(waiting()))
    const refusal = await refusalOf(httpsLogFunctionWithTimeLimit(silent.url, undefined, 200))
    assert('silent: the send ends with an error', refusal !== '' && refusal !== 'still running', refusal)
  } finally {
    silent.close()
  }
}

async function testTheTimeLimitIsTwoMinutes() {
  console.log('\nTest: the time limit is 2 minutes')
  const server = await serve(() => 204)
  const realSetTimeout = globalThis.setTimeout
  const delays: number[] = []
  globalThis.setTimeout = ((callback: () => void, ms?: number) => {
    delays.push(ms ?? 0)
    return realSetTimeout(callback, ms)
  }) as typeof setTimeout
  try {
    await httpsLogFunction(server.url)({ message: 'm', severity: 'WARNING', labels: { appId: 'web', releaseId: 'r1' } })
    assert('a timer of 120000 ms was set', delays.includes(120_000), delays.join())
  } finally {
    globalThis.setTimeout = realSetTimeout
    server.close()
  }
}

async function testAFailingTokenOrHeadersIsAFailedSend() {
  console.log('\nTest: when token or headers fails, nothing is sent and the entry waits')
  const failing: Record<string, Parameters<typeof httpsLogFunction>[1]> = {
    'token throws': () => {
      throw new Error('no token')
    },
    'token rejects': () => Promise.reject(new Error('no token')),
    'headers throws': {
      token: () => 't',
      headers: () => {
        throw new Error('no App Check')
      },
    },
    'headers rejects': { headers: () => Promise.reject(new Error('no App Check')) },
  }
  for (const [name, option] of Object.entries(failing)) {
    const server = await serve(() => 204)
    try {
      await logOne(httpsLogFunction(server.url, option))
      assert(`${name}: nothing was sent`, server.requests.length === 0, String(server.requests.length))
      assert(`${name}: the entry waits`, waiting() === 1, String(waiting()))
    } finally {
      server.close()
    }
  }
}

async function testTokenAndHeadersAreAskedForEachSend() {
  console.log('\nTest: token and headers are asked again for a second attempt')
  let status = 500
  const server = await serve(() => status)
  let tokens = 0
  let headerSets = 0
  try {
    await logOne(
      httpsLogFunction(server.url, {
        token: async () => `token-${++tokens}`,
        headers: async () => ({ 'X-Firebase-AppCheck': `check-${++headerSets}` }),
      }),
    )
    status = 204
    await aMinuteLater(hideTheTab)
    assert('two attempts', server.requests.length === 2, String(server.requests.length))
    assert(
      'each with its own token',
      server.requests.map((r) => r.headers.authorization).join() === 'Bearer token-1,Bearer token-2',
      server.requests.map((r) => r.headers.authorization).join(),
    )
    assert(
      'and its own headers',
      server.requests.map((r) => r.headers['x-firebase-appcheck']).join() === 'check-1,check-2',
    )
    assert('then nothing waits', waiting() === 0, String(waiting()))
  } finally {
    server.close()
  }
}

async function testNoTokenNoAuthorizationHeader() {
  console.log('\nTest: with no token there is no Authorization header')
  const without: Record<string, Parameters<typeof httpsLogFunction>[1]> = {
    'the url alone': undefined,
    'empty options': {},
    undefined: () => undefined,
    null: async () => null,
    'an empty string': () => '',
  }
  for (const [name, option] of Object.entries(without)) {
    const server = await serve(() => 204)
    try {
      const refusal = await refusalOf(httpsLogFunction(server.url, option))
      assert(`${name}: sent`, refusal === '' && server.requests.length === 1, refusal)
      assert(`${name}: no header`, server.requests[0]?.headers.authorization === undefined, server.requests[0]?.headers.authorization)
    } finally {
      server.close()
    }
  }
}

async function testTheAppsHeaderWins() {
  console.log("\nTest: a header the app gives replaces fsl's own, whatever its case")
  const server = await serve(() => 204)
  try {
    await refusalOf(
      httpsLogFunction(server.url, {
        token: () => 'from-token',
        headers: () => ({ AUTHORIZATION: 'Custom own', 'content-type': 'text/plain' }),
      }),
    )
    const headers = server.requests[0]?.headers
    assert('authorization is the app’s alone', headers?.authorization === 'Custom own', headers?.authorization)
    assert('content type is the app’s alone', headers?.['content-type'] === 'text/plain', headers?.['content-type'])
  } finally {
    server.close()
  }
}

async function testARelativeAddressGoesToFetchAsItIs() {
  console.log('\nTest: a relative address is given to fetch as it is')
  const server = await serve(() => 204)
  const realFetch = globalThis.fetch
  const asked: string[] = []
  globalThis.fetch = ((address: string, init: RequestInit) => {
    asked.push(address)
    return realFetch(server.address + address, init)
  }) as typeof fetch
  try {
    const refusal = await refusalOf(httpsLogFunction('/fsl-client-logs'))
    assert('sent', refusal === '' && server.requests.length === 1, refusal)
    assert('fetch got the relative address', asked.join() === '/fsl-client-logs', asked.join())
  } finally {
    globalThis.fetch = realFetch
    server.close()
  }
}

async function run() {
  await testTheRealReceiverTakesAnEntry()
  await testTheBodyIsTheEntryAsJson()
  await testASuccessRemovesTheEntry()
  await testARefusalKeepsTheEntry()
  await testNoAnswerKeepsTheEntry()
  await testTheTimeLimitIsTwoMinutes()
  await testAFailingTokenOrHeadersIsAFailedSend()
  await testTokenAndHeadersAreAskedForEachSend()
  await testNoTokenNoAuthorizationHeader()
  await testTheAppsHeaderWins()
  await testARelativeAddressGoesToFetchAsItIs()
  reportResults()
  process.exit(0)
}

run()
