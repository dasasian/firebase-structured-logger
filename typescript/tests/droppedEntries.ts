/**
 * A send that fails (#141): the waits between attempts, the entries a server refuses or finds too
 * large, and the report of what was dropped. The clock is set, never waited for.
 *
 * Run: npx tsx tests/droppedEntries.ts
 */

import { installFakeClock, advanceFakeTime, setFakeNow, localStorageStub, setOnline, setVisibility } from './browserStubs.js'
import { IDBFactory } from 'fake-indexeddb'
import type { InitLoggerConfig } from '../src/client/logger.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults, until } from './testHelpers.js'

const START = Date.UTC(2030, 0, 1)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const LIST_KEY = 'fsl_waiting_entries'
const DROPPED_KEY = 'fsl_dropped_entries'

installFakeClock(START)

const globals = globalThis as Record<string, unknown>
const warnings: string[] = []
console.warn = (...parts: unknown[]) => void warnings.push(parts.join(' '))
const realError = console.error
console.error = (...parts: unknown[]) => {
  if (!String(parts[0]).startsWith('[fsl]')) realError(...parts)
}

type Client = typeof import('../src/client/index.js')
type Testing = typeof import('../src/testing.js')
let client: Client
let testing: Testing

async function drain(): Promise<void> {
  for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve))
}

async function minutes(count: number): Promise<void> {
  for (let i = 0; i < count; i++) {
    advanceFakeTime(MINUTE)
    await drain()
  }
}

interface Attempt {
  payload: LogPayload
  minute: number
}

function server(answer: (payload: LogPayload) => unknown = () => undefined) {
  const attempts: Attempt[] = []
  const delivered: LogPayload[] = []
  const state = { answer }
  return {
    state,
    attempts,
    delivered,
    messages: () => delivered.map((payload) => payload.message),
    sendsOf: (message: string) => attempts.filter((attempt) => attempt.payload.message === message),
    reports: () => delivered.filter((payload) => payload.message.startsWith('fsl dropped')),
    async logFunction(payload: LogPayload) {
      const asSent = JSON.parse(JSON.stringify(payload)) as LogPayload
      attempts.push({ payload: asSent, minute: Math.round((Date.now() - START) / MINUTE) })
      const failure = state.answer(asSent)
      if (failure) throw failure
      delivered.push(asSent)
    },
  }
}

const offline = () => new TypeError('Failed to fetch')
const refused = (answer = '400', tooLarge = false) => new client.EntryRefused(answer, { tooLarge })
const only = (message: string, failure: () => unknown) => (payload: LogPayload) =>
  payload.message === message ? failure() : undefined

async function start(logFunction: (payload: LogPayload) => Promise<unknown>, extra: Partial<InitLoggerConfig> = {}) {
  const logger = client.initLogger({ appId: 'test', releaseId: 'r1', minSeverity: 'WARNING', logFunction, ...extra })
  advanceFakeTime(0)
  await drain()
  return logger
}

async function fresh(): Promise<void> {
  localStorageStub.failing = false
  globals.indexedDB = new IDBFactory()
  testing.resetSession()
  localStorageStub.clear()
  warnings.length = 0
  setVisibility('visible')
  setOnline(true)
  await drain()
}

const waiting = () => JSON.parse(localStorageStub.peek(LIST_KEY) ?? '[]') as { id: string; payload: LogPayload; attachmentNames?: string[]; failedSends?: number }[]
const reportedCounts = (payload: LogPayload | undefined) => (payload?.jsonPayload as Record<string, unknown> | undefined)?.droppedEntries
const lastAnswer = (payload: LogPayload | undefined) => (payload?.jsonPayload as Record<string, unknown> | undefined)?.lastAnswer
const counts = (refusedCount: number, expired = 0, noRoom = 0) => JSON.stringify({ refused: refusedCount, expired, noRoom })
const screenshot = () => ({ screenshot: new Blob(['a screenshot'], { type: 'image/png' }) })

function storedFiles(): Promise<IDBValidKey[]> {
  return new Promise((resolve) => {
    const opening = (globals.indexedDB as IDBFactory).open('fsl_waiting_attachments', 1)
    opening.onupgradeneeded = () => void opening.result.createObjectStore('attachments')
    opening.onsuccess = () => {
      const request = opening.result.transaction('attachments').objectStore('attachments').getAllKeys()
      request.onsuccess = () => {
        opening.result.close()
        resolve(request.result)
      }
    }
  })
}

async function testOneFailingEntryOverEightHours() {
  console.log('\nTest: one failing entry is sent at most 14 times in 8 hours, with growing waits')
  await fresh()
  const to = server(offline)
  const logger = await start(to.logFunction)
  const began = Math.round((Date.now() - START) / MINUTE)
  logger.warning('stuck')
  await drain()
  await minutes(8 * 60)
  const at = to.attempts.map((attempt) => attempt.minute - began)
  console.log(`      sends: ${at.length}, at minutes ${at.join(', ')}`)
  assert('14 sends at most', at.length <= 14, String(at.length))
  const gaps = at.slice(1).map((minute, index) => minute - at[index])
  assert('the waits are 1, 2, 4, 8, 16, 32 and then 60 minutes', gaps.join(',') === '1,2,4,8,16,32,60,60,60,60,60,60', gaps.join(','))
}

async function testAStartAndAConnectionEndTheWaitsAndHidingDoesNot() {
  console.log('\nTest: a start of the app and a connection that is back make every entry due; hiding does not')
  await fresh()
  const to = server(offline)
  const logger = await start(to.logFunction)
  logger.warning('one')
  logger.warning('two')
  await drain()
  await minutes(20)

  let before = to.attempts.length
  setVisibility('hidden')
  await drain()
  setVisibility('visible')
  assert('going hidden sends nothing that still waits', to.attempts.length === before, String(to.attempts.length - before))

  to.state.answer = () => undefined
  setOnline(false)
  setOnline(true)
  await drain()
  assert('a connection that is back sends both at once', to.delivered.length === 2, to.messages().join())

  to.state.answer = offline
  logger.warning('three')
  await drain()
  await minutes(20)
  to.state.answer = () => undefined
  before = to.attempts.length
  await start(to.logFunction)
  assert('a start sends it at once', to.attempts.length === before + 1 && to.messages().includes('three'), to.messages().join())
}

async function testAnEntryNotYetDueIsPassedOver() {
  console.log('\nTest: an entry that is not due is passed over, and a pass still ends at the first failure')
  await fresh()
  const to = server(offline)
  const logger = await start(to.logFunction)
  logger.warning('old')
  await drain()
  await minutes(8)
  logger.warning('new')
  logger.warning('newer')
  await drain()
  const before = to.attempts.length
  await minutes(2)
  const sentSince = to.attempts.slice(before).map((attempt) => attempt.payload.message)
  assert('one send a minute, of the entries that are due', sentSince.length >= 1 && sentSince.length <= 2 && !sentSince.includes('old'), sentSince.join())
}

async function testAnEntryOfAnEarlierVersionIsDueAtOnce() {
  console.log('\nTest: an entry saved with no wait on it is due at once')
  await fresh()
  const to = server()
  await start(to.logFunction)
  localStorageStub.setItem(
    LIST_KEY,
    JSON.stringify([{ id: 'old', writtenAt: Date.now(), payload: { message: 'from before', severity: 'WARNING', labels: { clientEntryId: 'old' } } }]),
  )
  await minutes(1)
  assert('sent at the next tick', to.messages().join() === 'from before', to.messages().join())
}

async function testAClockSetBackFreezesNothing() {
  console.log('\nTest: a device clock set back does not leave an entry waiting longer than its wait')
  await fresh()
  const to = server(offline)
  const logger = await start(to.logFunction)
  logger.warning('stuck')
  await drain()
  await minutes(3)
  to.state.answer = () => undefined
  const now = Date.now()
  setFakeNow(now - DAY)
  setVisibility('hidden')
  await drain()
  setVisibility('visible')
  assert('it goes', to.messages().join() === 'stuck', to.messages().join())
  setFakeNow(now)
}

async function testA400FromHttpsLogFunctionDropsTheEntry() {
  console.log('\nTest: httpsLogFunction drops an entry answered 400, and keeps one answered 401, 403, 404 or 503')
  const realFetch = globals.fetch
  for (const status of [400, 401, 403, 404, 503]) {
    await fresh()
    let posts = 0
    globals.fetch = async () => {
      posts++
      return new Response(null, { status })
    }
    const logger = await start(client.httpsLogFunction('/logs'))
    logger.warning('entry')
    await drain()
    await minutes(5)
    if (status === 400) assert('400: sent once and gone', posts === 1 && waiting().length === 0, `${posts} sends, ${waiting().length} waiting`)
    else assert(`${status}: kept and sent again`, posts > 1 && waiting().length === 1, `${posts} sends, ${waiting().length} waiting`)
  }
  globals.fetch = realFetch
}

async function testTooLargeGoesOnceMoreWithoutItsFiles() {
  console.log('\nTest: an entry answered 413 goes once more without its files, at once')
  const realFetch = globals.fetch
  await fresh()
  const posted: LogPayload[] = []
  globals.fetch = async (_url: string, init: { body: string }) => {
    const payload = JSON.parse(init.body) as LogPayload
    posted.push(payload)
    return new Response(null, { status: payload.attachments ? 413 : 204 })
  }
  await start(client.httpsLogFunction('/logs'))
  client.sendFeedback('look', { attachments: screenshot() })
  await until(async () => posted.length === 2 && waiting().length === 0 && (await storedFiles()).length === 0)
  assert('two sends, at once', posted.length === 2, String(posted.length))
  assert('the second has no files', posted[1] !== undefined && posted[1].attachments === undefined)
  assert('and names them', posted[1]?.labels.attachmentsFailed === 'screenshot', posted[1]?.labels.attachmentsFailed)
  assert('with the same clientEntryId', posted[0].labels.clientEntryId === posted[1]?.labels.clientEntryId)
  assert('nothing waits and no file is kept', waiting().length === 0 && (await storedFiles()).length === 0)
  globals.fetch = realFetch
}

async function testTooLargeThenOfflineWaitsWithoutItsFiles() {
  console.log('\nTest: the send without files that fails leaves the entry waiting without them, and they are deleted')
  await fresh()
  const to = server((payload) => (payload.attachments ? refused('413', true) : offline()))
  await start(to.logFunction)
  client.sendFeedback('look', { attachments: screenshot() })
  await until(async () => !!waiting()[0]?.failedSends && (await storedFiles()).length === 0)
  assert('it waits without the files', waiting().length === 1 && waiting()[0].attachmentNames === undefined, JSON.stringify(waiting()))
  assert('the stored files are deleted', (await storedFiles()).length === 0)
  to.state.answer = () => undefined
  await minutes(2)
  assert('it arrives, naming them', to.delivered[0]?.labels.attachmentsFailed === 'screenshot' && to.delivered[0].attachments === undefined, JSON.stringify(to.delivered[0]))
}

async function testRefusedAgainOrTooLargeWithNoFilesIsDropped() {
  console.log('\nTest: too large with no files, or refused again without them, is dropped')
  await fresh()
  const none = server(only('bare', () => refused('413', true)))
  let logger = await start(none.logFunction)
  logger.warning('bare')
  await drain()
  await minutes(3)
  assert('no files: one send', none.sendsOf('bare').length === 1 && waiting().length === 0, String(none.sendsOf('bare').length))

  await fresh()
  const twice = server(only('look', () => refused('413', true)))
  logger = await start(twice.logFunction)
  client.sendFeedback('look', { attachments: screenshot() })
  await until(() => twice.sendsOf('look').length === 2 && waiting().length === 0)
  await minutes(3)
  assert('refused again: two sends and gone', twice.sendsOf('look').length === 2 && waiting().length === 0, String(twice.sendsOf('look').length))
  logger.warning('next')
  await drain()
  assert('counted once', JSON.stringify(reportedCounts(twice.reports()[0])) === counts(1), JSON.stringify(twice.reports()))
}

async function testARefusalIsReportedAfterTheNextSendThatSucceeds() {
  console.log('\nTest: an app\'s own refusal drops the entry, and one WARNING reports it after the next success')
  await fresh()
  const to = server(only('bad', () => refused('422 wrong shape')))
  const logger = await start(to.logFunction)
  logger.setUser('u1', { plan: 'pro' })
  client.addBreadcrumb('action', 'tap')
  logger.warning('bad', { orderId: 'secret-order' } as never, { email: 'jo@example.com' })
  await drain()
  await minutes(3)
  assert('sent once', to.sendsOf('bad').length === 1)
  assert('nothing is reported before a send succeeds', to.delivered.length === 0)
  assert('one console warning for the first drop', warnings.filter((line) => line.includes('Dropped')).length === 1, warnings.join(' / '))
  logger.warning('bad')
  await drain()
  assert('and none for the next', warnings.filter((line) => line.includes('Dropped')).length === 1, warnings.join(' / '))

  logger.warning('good')
  await drain()
  const report = to.reports()[0]
  assert('the report follows the success', to.messages().join() === 'good,fsl dropped 2 entries', to.messages().join())
  assert('a WARNING', report?.severity === 'WARNING')
  assert('with the counts by reason', JSON.stringify(reportedCounts(report)) === counts(2), JSON.stringify(report))
  assert('and the last answer', lastAnswer(report) === '422 wrong shape', String(lastAnswer(report)))
  assert('with the labels of the moment', report?.labels.userId === 'u1' && report.labels.plan === 'pro' && !!report.labels.clientEntryId)
  assert('no trail, context or error', JSON.stringify(Object.keys(report?.jsonPayload ?? {})) === '["droppedEntries","lastAnswer"]', JSON.stringify(report?.jsonPayload))
  assert('nothing of what the entries held', !JSON.stringify(report).includes('secret-order') && !JSON.stringify(report).includes('jo@example.com'))
  assert('it is not sent late and has no time of its own', report?.labels.sentLate === undefined && report?.timestamp === undefined)

  logger.warning('later')
  await drain()
  assert('reported once', to.reports().length === 1)
  client.sendFeedback('trail')
  await drain()
  const trail = to.delivered.at(-1)?.jsonPayload?.breadcrumbs?.filter((crumb) => crumb.type !== 'state').map((crumb) => crumb.name)
  assert('the report made no breadcrumb', JSON.stringify(trail) === '["tap"]', JSON.stringify(trail))
}

async function testOneEntryIsSingularAndTheAnswerIsShort() {
  console.log('\nTest: one dropped entry, and an answer that is cut to 100 characters')
  await fresh()
  const to = server(only('bad', () => refused('x'.repeat(500))))
  const logger = await start(to.logFunction)
  logger.warning('bad')
  logger.warning('good')
  await drain()
  await minutes(1)
  assert('fsl dropped 1 entry', to.reports()[0]?.message === 'fsl dropped 1 entry', to.messages().join())
  assert('100 characters', String(lastAnswer(to.reports()[0])).length === 100, String(lastAnswer(to.reports()[0])).length.toString())
}

async function testExpiredAndNoRoomAreCounted() {
  console.log('\nTest: entries past 7 days and the oldest of a full list are counted, with the answer they got')
  await fresh()
  const unavailable = () => Object.assign(new Error('secret text for jo@example.com'), { status: 503 })
  const to = server(unavailable)
  let logger = await start(to.logFunction)
  logger.warning('ancient')
  await drain()
  setFakeNow(Date.now() + 8 * DAY)
  to.state.answer = () => undefined
  logger.warning('after')
  await drain()
  assert('expired: 1, with the status', JSON.stringify(reportedCounts(to.reports()[0])) === counts(0, 1) && lastAnswer(to.reports()[0]) === '503', JSON.stringify(to.reports()))

  await fresh()
  const full = server(offline)
  logger = await start(full.logFunction)
  for (let i = 0; i < 52; i++) client.sendFeedback(`entry ${i}`)
  await drain()
  full.state.answer = () => undefined
  await start(full.logFunction)
  await minutes(1)
  assert('no room: 2', JSON.stringify(reportedCounts(full.reports()[0])) === counts(0, 0, 2), JSON.stringify(full.reports()))
  assert('the name of the error, not its message', lastAnswer(full.reports()[0]) === undefined || lastAnswer(full.reports()[0]) === 'TypeError', String(lastAnswer(full.reports()[0])))
}

async function testAFailedReportKeepsItsCountsAndARefusedOneLosesThem() {
  console.log('\nTest: a report that fails is sent after a later success; one that is refused is lost and not counted')
  await fresh()
  const to = server((payload) => (payload.message === 'bad' ? refused() : payload.message.startsWith('fsl') ? offline() : undefined))
  let logger = await start(to.logFunction)
  logger.warning('bad')
  logger.warning('good')
  await drain()
  await minutes(3)
  assert('it was tried once and is not a waiting entry', to.attempts.filter((a) => a.payload.message.startsWith('fsl')).length === 1 && waiting().length === 0, JSON.stringify(waiting()))
  to.state.answer = () => undefined
  logger.warning('again')
  await drain()
  assert('the counts were kept', JSON.stringify(reportedCounts(to.reports()[0])) === counts(1), JSON.stringify(to.reports()))

  await fresh()
  const refusing = server((payload) => (payload.message === 'bad' || payload.message.startsWith('fsl') ? refused() : undefined))
  logger = await start(refusing.logFunction)
  logger.warning('bad')
  logger.warning('good')
  await drain()
  refusing.state.answer = () => undefined
  logger.warning('again')
  await drain()
  assert('nothing is reported after a refused report', refusing.reports().length === 0, refusing.messages().join())
}

async function testTheReportSpendsNoBudgetAndObeysTheFloor() {
  console.log('\nTest: the report spends no budget, and a floor of ERROR keeps it back')
  await fresh()
  const to = server(only('bad', () => refused()))
  const logger = await start(to.logFunction, { rateLimitOptions: { burstLimit: 2, reservedForErrors: 0 } })
  logger.warning('bad')
  logger.warning('good')
  await drain()
  assert('both of the budget went to the app, and the report came too', to.messages().join() === 'good,fsl dropped 1 entry', to.messages().join())

  await fresh()
  const quiet = server(only('bad', () => refused()))
  const errorsOnly = await start(quiet.logFunction, { minSeverity: 'ERROR', rateLimitOptions: { burstLimit: 50 } })
  errorsOnly.error('bad')
  errorsOnly.error('good')
  await drain()
  assert('no report under a floor of ERROR', quiet.reports().length === 0, quiet.messages().join())
  assert('and no counts are kept', localStorageStub.peek(DROPPED_KEY) === null, String(localStorageStub.peek(DROPPED_KEY)))
}

async function testTwoTabsCountOnceAndOneReports() {
  console.log('\nTest: a tab does not count what another removed, and does not report what another is reporting')
  await fresh()
  const to = server()
  const logger = await start(to.logFunction)
  to.state.answer = only('shared', () => {
    localStorageStub.setItem(LIST_KEY, '[]')
    return refused()
  })
  logger.warning('shared')
  logger.warning('good')
  await drain()
  assert('not counted here', to.reports().length === 0 && localStorageStub.peek(DROPPED_KEY) === null, String(localStorageStub.peek(DROPPED_KEY)))

  localStorageStub.setItem(DROPPED_KEY, JSON.stringify({ refused: 3, expired: 0, noRoom: 0, reportStartedAt: Date.now() }))
  logger.warning('good')
  await drain()
  assert('another tab is reporting: none from here', to.reports().length === 0, to.messages().join())
  setFakeNow(Date.now() + 6 * MINUTE)
  logger.warning('good')
  await drain()
  assert('a report that never ended is taken over', JSON.stringify(reportedCounts(to.reports()[0])) === counts(3), JSON.stringify(to.reports()))
}

async function testResetSessionClearsTheCountsAndStorageThatFailsCostsNothing() {
  console.log('\nTest: resetSession clears the counts, and a broken localStorage changes nothing but what is stored')
  await fresh()
  const to = server(only('bad', () => refused()))
  let logger = await start(to.logFunction)
  logger.warning('bad')
  await drain()
  testing.resetSession()
  logger.warning('good')
  await drain()
  assert('nothing to report', to.messages().join() === 'good', to.messages().join())

  await fresh()
  localStorageStub.failing = true
  const broken = server(only('bad', () => refused()))
  logger = await start(broken.logFunction)
  logger.warning('bad')
  logger.warning('good')
  await drain()
  assert('counted and reported from memory', broken.messages().join() === 'good,fsl dropped 1 entry', broken.messages().join())
  localStorageStub.failing = false
}

async function run() {
  client = await import('../src/client/index.js')
  testing = await import('../src/testing.js')
  const tests = [
    testOneFailingEntryOverEightHours,
    testAStartAndAConnectionEndTheWaitsAndHidingDoesNot,
    testAnEntryNotYetDueIsPassedOver,
    testAnEntryOfAnEarlierVersionIsDueAtOnce,
    testAClockSetBackFreezesNothing,
    testA400FromHttpsLogFunctionDropsTheEntry,
    testTooLargeGoesOnceMoreWithoutItsFiles,
    testTooLargeThenOfflineWaitsWithoutItsFiles,
    testRefusedAgainOrTooLargeWithNoFilesIsDropped,
    testARefusalIsReportedAfterTheNextSendThatSucceeds,
    testOneEntryIsSingularAndTheAnswerIsShort,
    testExpiredAndNoRoomAreCounted,
    testAFailedReportKeepsItsCountsAndARefusedOneLosesThem,
    testTheReportSpendsNoBudgetAndObeysTheFloor,
    testTwoTabsCountOnceAndOneReports,
    testResetSessionClearsTheCountsAndStorageThatFailsCostsNothing,
  ]
  for (const test of tests) {
    try {
      await test()
    } catch (error) {
      assert(`${test.name} ran`, false, error instanceof Error ? error.message : String(error))
    }
  }
  reportResults()
  process.exit(process.exitCode ?? 0)
}

void run()
