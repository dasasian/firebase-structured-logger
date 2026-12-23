/**
 * A request ends after its files are saved: the log receiver, and `withLogging` for the
 * server's own lines. Storage is a stub whose saves end when the test says, fail, or never end.
 *
 * Runs with FUNCTIONS_EMULATOR unset: the full copy of a shortened line is saved by the branch
 * of a live server only.
 *
 * Run: npx tsx tests/savesAreWaitedFor.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset: this suite reads the lines of a live server')
  process.exit(1)
}

import { File } from '@google-cloud/storage'
import 'firebase-functions/logger'
import { initializeApp } from 'firebase-admin/app'
import type { CallableRequest } from 'firebase-functions/v2/https'
import { initLogger } from '../src/functions/logger.js'
import { withLogging, getLogger } from '../src/functions/requestLogger.js'
import { createClientLogHandler } from '../src/functions/logHandler.js'
import { createHttpLogHandler } from '../src/functions/httpHandler.js'
import { configureAttachments, resetAttachmentConfig } from '../src/functions/sourceMapCache.js'
import { assert, reportResults } from './testHelpers.js'

process.env.STORAGE_EMULATOR_HOST = 'http://127.0.0.1:9'
initializeApp({ projectId: 'demo-saves' })
initLogger({ appId: 'saves' })

const huge = 'x'.repeat(100_000)
const call = { data: {} } as unknown as CallableRequest

interface Save {
  name: string
  succeed(): void
  fail(): void
}

const saves: Save[] = []
File.prototype.save = function save(this: File): Promise<void> {
  return new Promise((resolve, reject) => {
    saves.push({ name: this.name, succeed: () => resolve(), fail: () => reject(new Error('Storage said no')) })
  })
} as typeof File.prototype.save

const written: string[] = []
const warnings: string[] = []
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream)
  stream.write = ((chunk: string, ...rest: unknown[]) => {
    if (String(chunk).startsWith('{')) written.push(String(chunk))
    else if (String(chunk).startsWith('[fsl]')) warnings.push(String(chunk))
    else return (write as (...args: unknown[]) => boolean)(chunk, ...rest)
    return true
  }) as typeof stream.write
}

function start(): void {
  saves.length = 0
  written.length = 0
  warnings.length = 0
  resetAttachmentConfig()
  configureAttachments({ bucket: 'demo-saves-bucket' })
}

const aWhile = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20))

interface Watched {
  done: boolean
  outcome: Promise<{ result?: unknown; error?: unknown }>
}

function watch(run: Promise<unknown>): Watched {
  const watched = { done: false } as Watched
  watched.outcome = run.then(
    (result) => ((watched.done = true), { result }),
    (error: unknown) => ((watched.done = true), { error }),
  )
  return watched
}

function receiveOverHttp(entry: unknown): Watched & { status: () => number } {
  const response = { statusCode: 0, setHeader() {}, end() {} }
  const watched = watch(createHttpLogHandler({ authorize: 'unauthenticated' })({ method: 'POST', headers: {}, body: entry }, response))
  return Object.assign(watched, { status: () => response.statusCode })
}

const entryWithFiles = { message: 'm', severity: 'WARNING', attachments: { a: 'eA==', b: 'eQ==' } }
const longEntry = { message: 'm', severity: 'WARNING', jsonPayload: { context: { huge } } }

async function ticksOf(run: () => Promise<unknown>): Promise<number> {
  let ticks = 0
  let done = false
  void run().then(() => (done = true))
  while (!done) {
    await null
    ticks++
  }
  return ticks
}

async function testTheReceiverWaits(): Promise<void> {
  console.log('\nTest: the receiver answers after the files are saved')
  for (const [name, entry, files] of [['attachments', entryWithFiles, 2], ['the full copy of a shortened line', longEntry, 1]] as const) {
    start()
    const received = receiveOverHttp(entry)
    await aWhile()
    assert(`${name}: the line is written first`, written.length === 1)
    assert(`${name}: no answer while ${files} save(s) run`, saves.length === files && !received.done && received.status() === 0, `${saves.length} ${received.status()}`)
    saves.forEach((save) => save.succeed())
    await received.outcome
    assert(`${name}: then 204`, received.status() === 204)
  }

  start()
  const callable = watch(createClientLogHandler()({ data: entryWithFiles as never }))
  await aWhile()
  assert('the callable waits too', !callable.done)
  saves.forEach((save) => save.succeed())
  assert('and returns', (await callable.outcome).error === undefined)
}

async function testWithLoggingWaits(): Promise<void> {
  console.log('\nTest: withLogging gives the result or the error after the files are saved')
  const result = { kept: true }
  const thrown = new Error('the handler failed')
  const longError = new Error(huge)
  const handlers: [string, () => unknown, { result?: unknown; error?: unknown }][] = [
    ['logError with an attachment, then a return', () => (getLogger().error(new Error('b'), {}, {}, { a: 'x' }), result), { result }],
    ['logError with an attachment, then a throw', () => { getLogger().error(new Error('b'), {}, {}, { a: 'x' }); throw thrown }, { error: thrown }],
    ['a shortened line, then a return', () => (getLogger().warning('m', {}, { huge }), result), { result }],
    ['a throw whose own line is shortened', () => { throw longError }, { error: longError }],
  ]
  for (const [name, handler, expected] of handlers) {
    start()
    const run = watch(withLogging({}, async () => handler())(call))
    await aWhile()
    assert(`${name}: waits`, saves.length === 1 && !run.done, `${saves.length} ${run.done}`)
    saves[0].succeed()
    const outcome = await run.outcome
    assert(`${name}: the same value`, outcome.result === expected.result && outcome.error === expected.error)
  }

  start()
  const order: string[] = []
  const inner = withLogging({}, async () => getLogger().warning('inner', {}, {}, { inner: 'x' }))
  const outer = watch(withLogging({}, async () => {
    getLogger().warning('outer', {}, {}, { outer: 'x' })
    await inner(call)
    order.push('inner ended')
  })(call))
  await aWhile()
  assert('a call inside a call waits for its own file', saves.length === 2 && order.length === 0)
  saves[1].succeed()
  await aWhile()
  assert('then the outer handler goes on, and waits for its own', order.length === 1 && !outer.done)
  saves[0].succeed()
  await outer.outcome
}

async function testAFailedSave(): Promise<void> {
  console.log('\nTest: a save that fails')
  start()
  const received = receiveOverHttp(entryWithFiles)
  await aWhile()
  saves[0].fail()
  await aWhile()
  assert('one failed file does not end the wait for the other', !received.done)
  saves[1].succeed()
  await received.outcome
  assert('the answer is a success', received.status() === 204)
  assert('and the server has one warning', warnings.length === 1 && warnings[0].includes('Storage said no'), warnings.join(''))

  start()
  const copy = receiveOverHttp(longEntry)
  await aWhile()
  saves[0].fail()
  await copy.outcome
  assert('the same for the full copy', copy.status() === 204 && warnings.some((warning) => warning.includes('Overflow upload failed')))
}

async function testASaveThatNeverEnds(): Promise<void> {
  console.log('\nTest: a save that never ends')
  const realSetTimeout = global.setTimeout
  const limits: number[] = []
  global.setTimeout = ((run: () => void, milliseconds: number) => {
    if (milliseconds !== 10_000) return realSetTimeout(run, milliseconds)
    limits.push(milliseconds)
    return realSetTimeout(run, 60)
  }) as typeof setTimeout
  try {
    start()
    const received = receiveOverHttp(entryWithFiles)
    const result = { kept: true }
    const run = watch(withLogging({}, async () => (getLogger().error(new Error('b'), {}, {}, { a: 'x' }), result))(call))
    await aWhile()
    assert('both wait at first', !received.done && !run.done)
    assert('with a limit of 10 seconds', limits.length === 2, `${limits.length}`)
    await new Promise((resolve) => realSetTimeout(resolve, 200))
    assert('the receiver answers 204 when the limit passes', received.done && received.status() === 204, `${received.status()}`)
    assert('withLogging gives its result', run.done && (await run.outcome).result === result)
    assert('both lines were written', written.length === 2)
    assert('and each wait that gave up is a warning', warnings.filter((warning) => warning.includes('not saved in 10 seconds')).length === 2, warnings.join(''))
  } finally {
    global.setTimeout = realSetTimeout
  }
}

async function testAnswerBeforeSaved(): Promise<void> {
  console.log('\nTest: answerBeforeSaved')
  start()
  configureAttachments({ answerBeforeSaved: true })
  const received = receiveOverHttp(entryWithFiles)
  const run = watch(withLogging({}, async () => getLogger().error(new Error('b'), {}, {}, { a: 'x' }))(call))
  await aWhile()
  assert('neither waits', received.done && run.done && received.status() === 204 && saves.length === 3, `${received.done} ${run.done}`)
}

async function testNothingToWaitFor(): Promise<void> {
  console.log('\nTest: what a request that saved nothing pays')
  start()
  const asBefore = async (): Promise<unknown> => {
    try {
      return await (async () => 1)()
    } catch (thrown) {
      throw thrown
    }
  }
  const wrapped = withLogging({}, async () => 1)
  const expected = await ticksOf(asBefore)
  const ticks = await ticksOf(() => wrapped(call))
  assert('no turn more than a try around the handler', ticks === expected, `${ticks} and ${expected}`)

  const timers = (): number => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length
  const before = timers()
  const saved = watch(withLogging({}, async () => getLogger().warning('m', {}, {}, { a: 'x' }))(call))
  await aWhile()
  saves[0].succeed()
  await saved.outcome
  assert('a wait that ended leaves no timer', timers() === before, `${timers()} and ${before}`)
}

async function testALogOutsideTheRequest(): Promise<void> {
  console.log('\nTest: a log call that nothing can wait for')
  start()
  let later: Promise<void> = Promise.resolve()
  const run = watch(withLogging({}, async () => {
    later = aWhile().then(() => getLogger().warning('after the handler returned', {}, {}, { a: 'x' }))
  })(call))
  await run.outcome
  await later
  assert('after the handler has returned: written, and the save started', written.length === 1 && saves.length === 1)
  getLogger().warning('outside', {}, {}, { a: 'x' })
  assert('outside withLogging: written, and the save started', written.length === 2 && saves.length === 2)
}

async function main(): Promise<void> {
  await testTheReceiverWaits()
  await testWithLoggingWaits()
  await testAFailedSave()
  await testASaveThatNeverEnds()
  await testAnswerBeforeSaved()
  await testNothingToWaitFor()
  await testALogOutsideTheRequest()
  reportResults()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
