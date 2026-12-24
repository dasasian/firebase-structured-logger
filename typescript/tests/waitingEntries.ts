/**
 * Entries wait in the browser until they are sent (#105): a saved list in `localStorage`,
 * attachments in IndexedDB. Everything is driven through the real logger; the two stores are
 * read directly only to check what a visit leaves behind.
 *
 * Run: npx tsx tests/waitingEntries.ts
 */

import { localStorageStub, withFrozenTime, setVisibility, setOnline, aMinuteLater, installFakeClock, uninstallFakeClock, advanceFakeTime } from './browserStubs.js'
import { IDBFactory } from 'fake-indexeddb'
import { initLogger, sendFeedback, type InitLoggerConfig } from '../src/client/logger.js'
import { configureRateLimiter, resetRateLimiter } from '../src/client/rateLimiter.js'
import { addBreadcrumb, resetBreadcrumbSession, setNavigationEnabled, setCurrentRoute, setViewReader } from '../src/client/breadcrumbs.js'
import { resetSession } from '../src/testing.js'
import { resetDeprecationWarnings } from '../src/shared/deprecate.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults, until } from './testHelpers.js'

const globals = globalThis as Record<string, unknown>
const LIST_KEY = 'fsl_waiting_entries'
const OLD_SUMMARY_KEY = 'fsl_pending_summaries'
const DATABASE = 'fsl_waiting_attachments'
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const PNG_BASE64 = Buffer.from('a screenshot').toString('base64')

const wait = (ms = 25) => new Promise((resolve) => setTimeout(resolve, ms))

async function drainMicrotasks() {
  for (let i = 0; i < 200; i++) await Promise.resolve()
}

interface Sender {
  logFunction: (payload: LogPayload) => Promise<void>
  attempts: LogPayload[]
  delivered: LogPayload[]
}

function sender(refuses: (payload: LogPayload) => boolean = () => false): Sender {
  const attempts: LogPayload[] = []
  const delivered: LogPayload[] = []
  return {
    attempts,
    delivered,
    async logFunction(payload) {
      attempts.push(payload)
      if (refuses(payload)) throw new Error('offline')
      delivered.push(payload)
    },
  }
}

const offline = () => sender(() => true)

async function visit(to: Sender['logFunction'], extra: Partial<InitLoggerConfig> = {}) {
  const logger = initLogger({ appId: 'test', releaseId: 'r1', logFunction: to, ...extra })
  await wait()
  return logger
}

function newTab() {
  resetRateLimiter()
  resetBreadcrumbSession()
}

async function hideTab() {
  setVisibility('hidden')
  await wait()
  setVisibility('visible')
}

function freshBrowser() {
  localStorageStub.failing = false
  globals.indexedDB = new IDBFactory()
  resetSession()
  localStorageStub.clear()
  setNavigationEnabled(false)
  configureRateLimiter({ burstLimit: 1000, duplicateLimit: 3, reservedForErrors: 0 })
}

function listText(): string {
  return localStorageStub.peek(LIST_KEY) ?? '[]'
}

function waiting(): { id: string; payload: LogPayload; failedSends?: number }[] {
  return JSON.parse(listText()) as { id: string; payload: LogPayload; failedSends?: number }[]
}

function inDatabase<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const opening = (globals.indexedDB as IDBFactory).open(DATABASE, 1)
    opening.onupgradeneeded = () => void opening.result.createObjectStore('attachments')
    opening.onerror = () => reject(opening.error)
    opening.onsuccess = () => {
      const transaction = opening.result.transaction('attachments', mode)
      const request = use(transaction.objectStore('attachments'))
      transaction.oncomplete = () => {
        opening.result.close()
        resolve(request.result)
      }
    }
  })
}

const fileKeys = () => inDatabase('readonly', (store) => store.getAllKeys())

const screenshot = () => new Blob(['a screenshot'], { type: 'image/png' })

const filesStored = (count: number) => until(async () => (await fileKeys()).length === count)
const everySendFailed = (entries: number) =>
  until(() => waiting().length === entries && waiting().every((entry) => entry.failedSends))
const sentAndGone = (to: Sender, delivered: number) =>
  until(() => to.delivered.length >= delivered && waiting().length === 0)

async function testEveryKindArrivesAtTheNextVisitAsItWasWritten() {
  console.log('\nTest: an error, a warning, feedback and a summary that failed arrive next visit as written')
  freshBrowser()
  configureRateLimiter({ duplicateLimit: 1 })
  const first = offline()
  const writtenAt = Date.now() - 3 * HOUR
  const logger = await visit(first.logFunction)
  setNavigationEnabled(true)
  logger.setUser('u1', { plan: 'pro' })
  withFrozenTime(writtenAt, () => {
    setCurrentRoute({ screen: 'Checkout', route: '/checkout/:id', path: '/checkout/7' })
    addBreadcrumb('action', 'tap_pay')
    logger.error(new Error('pay failed'), { orderId: 'o1' } as never)
    logger.warning('card slow')
    sendFeedback('the button did nothing')
    logger.error(new Error('pay failed'))
    setVisibility('hidden')
  })
  await wait()
  setVisibility('visible')

  assert('a first attempt carries no time and no sentLate', first.attempts[0].timestamp === undefined && first.attempts[0].labels.sentLate === undefined)
  assert('four entries wait', waiting().length === 4, listText())

  newTab()
  setNavigationEnabled(false)
  const second = sender()
  await visit(second.logFunction, { releaseId: 'r2' })
  await wait()

  const written = new Date(writtenAt).toISOString()
  const kinds: [string, (p: LogPayload) => boolean][] = [
    ['error', (p) => p.message === 'pay failed'],
    ['warning', (p) => p.message === 'card slow'],
    ['feedback', (p) => p.labels.feedback === 'true'],
    ['summary', (p) => p.labels.repeatCount !== undefined],
  ]
  for (const [kind, is] of kinds) {
    const found = second.delivered.filter(is)
    assert(`${kind}: exactly one entry`, found.length === 1, `got ${found.length}`)
    const entry = found[0]
    assert(`${kind}: the first visit's time`, entry?.timestamp === written, `${entry?.timestamp} vs ${written}`)
    assert(
      `${kind}: the first visit's labels`,
      entry?.labels.releaseId === 'r1' && entry.labels.userId === 'u1' && entry.labels.plan === 'pro' && entry.labels.screen === 'Checkout' && entry.labels.route === '/checkout/:id',
      JSON.stringify(entry?.labels),
    )
    assert(`${kind}: marked sentLate`, entry?.labels.sentLate === 'true')
    const firstAttempt = first.attempts.find(is)
    assert(`${kind}: the same clientEntryId as the first attempt`, !!entry?.labels.clientEntryId && entry.labels.clientEntryId === firstAttempt?.labels.clientEntryId)
  }
  const trailNames = (p: LogPayload | undefined) => (p?.jsonPayload?.breadcrumbs ?? []).map((b) => b.name)
  for (const [kind, is] of kinds.slice(0, 3)) {
    const entry = second.delivered.find(is)
    assert(`${kind}: the first visit's trail`, trailNames(entry).includes('tap_pay'), JSON.stringify(trailNames(entry)))
  }
  assert('every entry has its own id', new Set(second.delivered.map((p) => p.labels.clientEntryId)).size === 4)
  assert('nothing is left waiting', waiting().length === 0, listText())
}

async function testASuccessfulSendLeavesNothing() {
  console.log('\nTest: a successful send leaves nothing in either store')
  freshBrowser()
  let finish: () => void = () => {}
  let isSending = false
  await visit(() => new Promise<void>((resolve) => { finish = resolve; isSending = true }))
  sendFeedback('with a file', { attachments: { screenshot: screenshot() } })
  await until(() => isSending)
  await filesStored(1)
  assert('the entry waits while its send runs', waiting().length === 1)
  assert('and its file is stored', (await fileKeys()).length === 1)
  finish()
  await until(() => waiting().length === 0)
  await filesStored(0)
  assert('the list is empty', waiting().length === 0, listText())
  assert('no file is left', (await fileKeys()).length === 0)
}

async function feedbackThenNextVisit(between: () => Promise<unknown> = async () => {}) {
  await visit(offline().logFunction)
  sendFeedback('look', { attachments: { screenshot: screenshot() } })
  await everySendFailed(1)
  await between()
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await sentAndGone(second, 1)
  return second.delivered
}

async function testFeedbackWithAScreenshot() {
  console.log('\nTest: feedback with a screenshot arrives whole, or names what is missing')
  freshBrowser()
  const whole = await feedbackThenNextVisit(() => filesStored(1))
  assert('it arrives once, with the screenshot', whole.length === 1 && whole[0].attachments?.screenshot === PNG_BASE64, JSON.stringify(whole))
  assert('and names nothing as failed', whole[0]?.labels.attachmentsFailed === undefined)
  await filesStored(0)
  assert('its file is deleted with it', (await fileKeys()).length === 0)

  freshBrowser()
  const gone = await feedbackThenNextVisit(async () => {
    await filesStored(1)
    await inDatabase('readwrite', (store) => store.clear())
  })
  assert('file gone: it arrives without the screenshot', gone.length === 1 && gone[0].attachments === undefined, JSON.stringify(gone))
  assert('file gone: and names it', gone[0]?.labels.attachmentsFailed === 'screenshot', gone[0]?.labels.attachmentsFailed)

  freshBrowser()
  globals.indexedDB = { open: () => { throw new Error('broken') }, databases: async () => [] }
  const broken = await feedbackThenNextVisit()
  assert('IndexedDB broken: it arrives without the screenshot', broken.length === 1 && broken[0].attachments === undefined, JSON.stringify(broken))
  assert('IndexedDB broken: and names it', broken[0]?.labels.attachmentsFailed === 'screenshot', broken[0]?.labels.attachmentsFailed)

  freshBrowser()
  delete globals.indexedDB
  const none = await feedbackThenNextVisit()
  assert('no IndexedDB at all: the same', none.length === 1 && none[0].labels.attachmentsFailed === 'screenshot', JSON.stringify(none))
}

async function testTheFiftyFirstDropsTheOldestAndItsFile() {
  console.log('\nTest: the 51st entry drops the oldest, and its file goes with it')
  freshBrowser()
  await visit(offline().logFunction)
  const start = Date.now()
  withFrozenTime(start - 1000, () => sendFeedback('oldest', { attachments: { screenshot: screenshot() } }))
  await filesStored(1)
  for (let i = 0; i < 49; i++) withFrozenTime(start + i, () => sendFeedback(`entry ${i}`))
  await everySendFailed(50)
  assert('50 wait, the oldest among them', waiting().length === 50 && listText().includes('oldest'))
  assert('its file is stored', (await fileKeys()).length === 1)
  withFrozenTime(start + 100, () => sendFeedback('entry 49'))
  await everySendFailed(50)
  await filesStored(0)
  assert('still 50', waiting().length === 50, String(waiting().length))
  assert('the oldest was dropped', !listText().includes('oldest') && listText().includes('entry 49'))
  assert('and its file with it', (await fileKeys()).length === 0)
}

async function testAnEntryPastSevenDaysIsDeletedNotSent() {
  console.log('\nTest: an entry past 7 days is deleted and not sent, with its file')
  freshBrowser()
  const first = offline()
  await visit(first.logFunction)
  withFrozenTime(Date.now() - 8 * DAY, () => sendFeedback('ancient', { attachments: { screenshot: screenshot() } }))
  withFrozenTime(Date.now() - 6 * DAY, () => sendFeedback('recent'))
  await until(() => first.attempts.length === 2)
  await everySendFailed(1)
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await until(() => second.attempts.length === 2 && waiting().length === 0)
  assert('only the 6-day entry is sent, then the count of the other', second.attempts.map((p) => p.message).join() === 'recent,fsl dropped 1 entry', second.attempts.map((p) => p.message).join())
  assert('nothing is left', waiting().length === 0, listText())
  assert('no file is left', (await fileKeys()).length === 0)
}

async function testAFileTooLargeIsNamedAtTheFirstSendAndLater() {
  console.log('\nTest: a file too large is named on the saved entry, the first send and the later one')
  freshBrowser()
  const first = offline()
  await visit(first.logFunction, { maxAttachmentBytes: 20 })
  sendFeedback('look', { attachments: { recording: new Blob(['x'.repeat(21)]), screenshot: screenshot() } })
  const savedBeforeTheNextLine = waiting()[0]?.payload.labels.attachmentsFailed
  await everySendFailed(1)
  assert('saved with the label before the next line runs', savedBeforeTheNextLine === 'recording', savedBeforeTheNextLine)
  assert('the first send names it', first.attempts[0]?.labels.attachmentsFailed === 'recording', first.attempts[0]?.labels.attachmentsFailed)
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await sentAndGone(second, 1)
  const later = second.delivered[0]
  assert('the later send has the file that fitted', later?.attachments?.screenshot === PNG_BASE64, JSON.stringify(later))
  assert('and only that one', Object.keys(later?.attachments ?? {}).join(',') === 'screenshot')
  assert('and names the other once, whatever limit the later visit has', later?.labels.attachmentsFailed === 'recording', later?.labels.attachmentsFailed)
}

async function testTooLargeAndNotKeptAreBothNamed() {
  console.log('\nTest: one file too large and one IndexedDB could not keep are both named, once each')
  freshBrowser()
  globals.indexedDB = { open: () => { throw new Error('broken') }, databases: async () => [] }
  await visit(offline().logFunction, { maxAttachmentBytes: 20 })
  sendFeedback('look', { attachments: { recording: new Blob(['x'.repeat(21)]), screenshot: screenshot() } })
  await everySendFailed(1)
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await sentAndGone(second, 1)
  const later = second.delivered[0]
  assert('the entry arrives without files', second.delivered.length === 1 && later.attachments === undefined, JSON.stringify(later))
  assert('naming both', later?.labels.attachmentsFailed === 'recording,screenshot', later?.labels.attachmentsFailed)
}

async function testAFileWithNoEntryIsDeletedAtTheStart() {
  console.log('\nTest: at the start of a visit a file whose entry is gone is deleted')
  freshBrowser()
  await inDatabase('readwrite', (store) => store.put({ a: 'b' }, 'no-such-entry'))
  await visit(sender().logFunction)
  await filesStored(0)
  assert('the orphan is gone', (await fileKeys()).length === 0)
}

async function testAnEntryWithNoAttachmentNeverOpensIndexedDB() {
  console.log('\nTest: an entry with no attachment never opens IndexedDB')
  freshBrowser()
  const factory = new IDBFactory()
  let opens = 0
  const open = factory.open.bind(factory)
  factory.open = (...args: Parameters<IDBFactory['open']>) => {
    opens++
    return open(...args)
  }
  globals.indexedDB = factory
  const logger = await visit(offline().logFunction, { minSeverity: 'INFO' })
  logger.error(new Error('no files'))
  sendFeedback('no files either')
  logger.info('every file left out', undefined, undefined, { big: new Blob(['x'.repeat(8_000_000)]) })
  await everySendFailed(3)
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await sentAndGone(second, 3)
  assert('open was never called', opens === 0, String(opens))
}

async function testTextGoesLaterAsTheSameText() {
  console.log('\nTest: a waiting entry with text goes later with that text, encoded once')
  freshBrowser()
  const text = '{"items":3}\n😀'
  const first = offline()
  await visit(first.logFunction)
  sendFeedback('with text', { attachments: { state: text } })
  await everySendFailed(1)
  newTab()
  const second = sender()
  await visit(second.logFunction)
  await sentAndGone(second, 1)
  const later = second.delivered[0]?.attachments?.state
  assert('it arrives once', second.delivered.length === 1, JSON.stringify(second.attempts))
  assert('decoding it once gives the text', Buffer.from(later ?? '', 'base64').toString('utf-8') === text, later)
  assert('it is what the first attempt carried', later !== undefined && later === first.attempts[0]?.attachments?.state, later)
}

async function testTheSendNeverWaitsForIndexedDB() {
  console.log('\nTest: with a store that never answers, entries still go out')
  freshBrowser()
  globals.indexedDB = { open: () => ({}), databases: () => new Promise(() => {}) }
  const first = sender()
  await visit(first.logFunction)
  sendFeedback('goes out', { attachments: { screenshot: screenshot() } })
  await sentAndGone(first, 1)
  assert('the first attempt went out, with its file', first.delivered[0]?.attachments?.screenshot === PNG_BASE64, JSON.stringify(first.attempts))
  assert('and left the list', waiting().length === 0)

  await visit(offline().logFunction)
  sendFeedback('goes out later', { attachments: { screenshot: screenshot() } })
  await everySendFailed(1)
  newTab()
  const second = sender()
  installFakeClock(Date.now())
  try {
    initLogger({ appId: 'test', releaseId: 'r1', logFunction: second.logFunction })
    advanceFakeTime(0)
    await drainMicrotasks()
    advanceFakeTime(5_000)
    await drainMicrotasks()
  } finally {
    uninstallFakeClock()
  }
  assert('a later attempt goes out too', second.delivered.length === 1, JSON.stringify(second.attempts))
  assert('naming the file it could not read', second.delivered[0]?.labels.attachmentsFailed === 'screenshot')
}

async function testAPassStopsAtTheFirstFailure() {
  console.log('\nTest: a pass stops at the first failure, and a refused entry does not hold up the rest')
  freshBrowser()
  await visit(offline().logFunction)
  const start = Date.now()
  ;['poison', 'second', 'third'].forEach((text, i) => withFrozenTime(start + i, () => sendFeedback(text)))
  await wait()

  newTab()
  const stillOffline = offline()
  await visit(stillOffline.logFunction)
  await wait()
  assert('offline, a pass makes one request', stillOffline.attempts.length === 1, String(stillOffline.attempts.length))
  assert('the one that failed went to the back', waiting().map((e) => e.payload.message).join() === 'second,third,poison', waiting().map((e) => e.payload.message).join())

  freshBrowser()
  await visit(offline().logFunction)
  ;['poison', 'second', 'third'].forEach((text, i) => withFrozenTime(start + i, () => sendFeedback(text)))
  await wait()
  newTab()
  const picky = sender((p) => p.message === 'poison')
  await visit(picky.logFunction)
  await wait()
  assert('the first pass ends at the refused one', picky.delivered.length === 0)
  await hideTab()
  assert('the next sends the others', picky.delivered.map((p) => p.message).join() === 'second,third', picky.delivered.map((p) => p.message).join())
  assert('and only the refused one waits', waiting().length === 1 && waiting()[0].payload.message === 'poison')
}

function loadLoggerCollectingItsTimer(): { module: typeof import('../src/client/logger.js'); everyMinute: () => void } {
  const callbacks: { run: () => void; everyMs?: number }[] = []
  const realSetInterval = globalThis.setInterval
  globals.setInterval = (run: () => void, everyMs?: number) => {
    callbacks.push({ run, everyMs })
    return {}
  }
  try {
    const modulePath = require.resolve('../src/client/logger.ts')
    delete require.cache[modulePath]
    const module = require(modulePath) as typeof import('../src/client/logger.js')
    const minute = callbacks.find((callback) => callback.everyMs === 60_000)
    if (!minute) throw new Error('the logger started no minute timer')
    return { module, everyMinute: minute.run }
  } finally {
    globals.setInterval = realSetInterval
  }
}

async function testTheMinuteTimerSendsWhatWaits() {
  console.log('\nTest: an entry that failed goes out on the minute timer, in the same visit')
  freshBrowser()
  let online = false
  const to = sender(() => !online)
  const { module, everyMinute } = loadLoggerCollectingItsTimer()
  const logger = module.initLogger({ appId: 'test', releaseId: 'r1', logFunction: to.logFunction })
  await wait()
  logger.error(new Error('no signal'))
  await wait()
  assert('it failed and waits', to.delivered.length === 0 && waiting().length === 1, listText())
  online = true
  await aMinuteLater(async () => {
    everyMinute()
    await wait()
  })
  assert('the timer sent it once, marked late', to.delivered.length === 1 && to.delivered[0]?.labels.sentLate === 'true', JSON.stringify(to.delivered.map((p) => p.labels)))
  assert('nothing waits any more', waiting().length === 0, listText())
}

async function testAPassSendsOneAtATime() {
  console.log('\nTest: a pass sends one entry at a time')
  freshBrowser()
  await visit(offline().logFunction)
  for (const text of ['a', 'b', 'c']) sendFeedback(text)
  await wait()
  newTab()
  let running = 0
  let most = 0
  let done = 0
  await visit(async () => {
    most = Math.max(most, ++running)
    await wait(10)
    running--
    done++
  })
  await wait(60)
  assert('all three went', done === 3, String(done))
  assert('never two at once', most === 1, String(most))
}

async function testARunningFirstSendIsNotSentAgain() {
  console.log('\nTest: an entry whose first send is running is not sent by a pass in the same tab')
  freshBrowser()
  let calls = 0
  await visit(() => {
    calls++
    return new Promise<never>(() => {})
  })
  sendFeedback('slow', { attachments: { screenshot: screenshot() } })
  sendFeedback('also slow')
  await until(() => calls === 2)
  await hideTab()
  await hideTab()
  assert('each was sent once', calls === 2, String(calls))
}

async function reconnect() {
  setOnline(false)
  setOnline(true)
  await wait()
}

async function testAHiddenTabDoesNotSendOnReconnect() {
  console.log('\nTest: a hidden tab sends nothing when the connection comes back, and a visible one does')
  freshBrowser()
  let down = true
  const to = sender(() => down)
  await visit(to.logFunction)
  setVisibility('hidden')
  sendFeedback('written in a hidden tab')
  await wait()
  down = false
  await reconnect()
  assert('hidden: no further attempt', to.attempts.length === 1, String(to.attempts.length))
  assert('hidden: the entry stays', waiting().length === 1, listText())
  setVisibility('visible')
  await reconnect()
  assert('visible: it is sent', to.delivered.length === 1 && to.delivered[0]?.labels.sentLate === 'true', String(to.delivered.length))
  assert('visible: nothing waits', waiting().length === 0, listText())
}

async function testAReconnectDuringARunningSend() {
  console.log('\nTest: a reconnect while a send is still running does not send that entry again')
  freshBrowser()
  let down = true
  const calls: string[] = []
  const finish: (() => void)[] = []
  await visit(async (payload) => {
    calls.push(payload.message)
    if (payload.message === 'hangs') await new Promise<void>((resolve) => finish.push(resolve))
    else if (down) throw new Error('offline')
  })
  sendFeedback('failed')
  await wait()
  sendFeedback('hangs')
  await wait()
  down = false
  await reconnect()
  assert('the one that failed goes, the running one is left alone', calls.join() === 'failed,hangs,failed', calls.join())
  finish.forEach((done) => done())
  await wait()
  assert('nothing waits', waiting().length === 0, listText())

  freshBrowser()
  down = true
  calls.length = 0
  finish.length = 0
  await visit(async (payload) => {
    calls.push(payload.message)
    if (down) throw new Error('offline')
    await new Promise<void>((resolve) => finish.push(resolve))
  })
  sendFeedback('slow')
  sendFeedback('next')
  await wait()
  down = false
  await reconnect()
  await reconnect()
  assert('a second reconnect during the pass starts no second one', calls.join() === 'slow,next,slow', calls.join())
  for (let i = 0; i < finish.length; i++) {
    finish[i]()
    await wait()
  }
  assert('and the pass finishes', calls.join() === 'slow,next,slow,next' && waiting().length === 0, listText())
}

async function testAReconnectWhoseSendFails() {
  console.log('\nTest: a reconnect whose send fails makes one attempt and keeps every entry')
  freshBrowser()
  const to = offline()
  await visit(to.logFunction)
  const start = Date.now()
  ;['first', 'second'].forEach((text, i) => withFrozenTime(start + i, () => sendFeedback(text)))
  await wait()
  const before = to.attempts.length
  await reconnect()
  assert('one attempt', to.attempts.length === before + 1, String(to.attempts.length - before))
  assert('both still wait, the failed one at the back', waiting().map((e) => e.payload.message).join() === 'second,first', listText())
}

async function testAReconnectWithNoDocument() {
  console.log('\nTest: where there is a window and no document, a reconnect still sends')
  freshBrowser()
  let down = true
  const to = sender(() => down)
  await visit(to.logFunction)
  sendFeedback('no document')
  await wait()
  down = false
  const document = globals.document
  delete globals.document
  try {
    await reconnect()
  } finally {
    globals.document = document
  }
  assert('it is sent', to.delivered.length === 1, String(to.delivered.length))
}

async function testASummaryDescribesItsOwnError() {
  console.log('\nTest: a summary sent from another page carries its own page, and no trail or view')
  for (const signedInAtTheSend of ['u1', 'u2']) {
    freshBrowser()
    configureRateLimiter({ duplicateLimit: 1 })
    const to = sender()
    const logger = await visit(to.logFunction)
    setNavigationEnabled(true)
    setViewReader(() => 'payment')
    logger.setUser('u1', { plan: 'pro' })
    setCurrentRoute({ screen: 'Checkout', route: '/checkout/:id', path: '/checkout/1' })
    logger.error(new Error('pay failed'))
    logger.error(new Error('pay failed'))
    setCurrentRoute({ screen: 'Checkout', route: '/checkout/:id', path: '/checkout/2' })
    logger.error(new Error('pay failed'))
    setCurrentRoute({ screen: 'Home', route: '/home', path: '/home' })
    if (signedInAtTheSend !== 'u1') logger.setUser(signedInAtTheSend, { plan: 'free' })
    await hideTab()
    setViewReader(() => undefined)

    const summary = to.delivered.find((p) => p.labels.repeatCount !== undefined)
    assert('screen, route and path are the last repeat\'s', summary?.labels.screen === 'Checkout' && summary.labels.route === '/checkout/:id' && summary.labels.path === '/checkout/2', JSON.stringify(summary?.labels))
    assert('no view', summary?.labels.view === undefined, summary?.labels.view)
    assert('no trail', summary?.jsonPayload?.breadcrumbs === undefined, JSON.stringify(summary?.jsonPayload))
    assert('it keeps the user it counted', summary?.labels.userId === 'u1')
    assert(
      signedInAtTheSend === 'u1' ? 'still signed in: the setUser labels' : 'another user: none of their setUser labels',
      summary?.labels.plan === (signedInAtTheSend === 'u1' ? 'pro' : undefined),
      summary?.labels.plan,
    )
    assert('a first attempt has lastSeen as its time and no sentLate', summary?.timestamp === summary?.labels.lastSeen && summary?.labels.sentLate === undefined)
  }
}

async function testASummaryBelowTheFloorLeavesNothing() {
  console.log('\nTest: a summary below the severity floor is not sent and does not wait')
  freshBrowser()
  configureRateLimiter({ duplicateLimit: 1 })
  const to = sender()
  const logger = await visit(to.logFunction, { minSeverity: 'ERROR' })
  logger.error(new Error('x'))
  logger.error(new Error('x'))
  await hideTab()
  assert('one error, no summary', to.attempts.length === 1, String(to.attempts.length))
  assert('nothing waits', waiting().length === 0 && (localStorageStub.peek(OLD_SUMMARY_KEY) ?? '[]') === '[]')
}

async function testTheListNeverPassesOneMegabyte() {
  console.log('\nTest: the list never passes 1 MB, and the oldest are dropped first')
  freshBrowser()
  const to = offline()
  const logger = await visit(to.logFunction)
  const start = Date.now()
  let largest = 0
  for (let i = 0; i < 30; i++) {
    withFrozenTime(start + i, () => logger.error(new Error(`big ${i}.`), undefined, { blob: 'x'.repeat(100_000) }))
    largest = Math.max(largest, listText().length)
  }
  await wait()
  assert('never over 1,000,000 characters', largest <= 1_000_000, String(largest))
  assert('it is used', largest > 900_000, String(largest))
  assert('the newest is kept and the oldest dropped', listText().includes('big 29.') && !listText().includes('big 0.'))

  const before = waiting().length
  logger.error(new Error('enormous'), undefined, { blob: 'x'.repeat(2_000_000) })
  assert('an entry larger than the list is not saved and drops nothing', waiting().length === before && !listText().includes('enormous'))
  assert('but is still sent', to.attempts.some((p) => p.message === 'enormous'))
}

async function testTheDeprecatedOptionsLimitTheWholeList() {
  console.log('\nTest: maxPendingSummaries and summaryMaxAgeDays limit the whole list and warn once each')
  freshBrowser()
  resetDeprecationWarnings()
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '))
  try {
    const rateLimitOptions = { maxPendingSummaries: 2, summaryMaxAgeDays: 1 }
    await visit(offline().logFunction, { rateLimitOptions })
    await visit(offline().logFunction, { rateLimitOptions })
    const start = Date.now()
    ;['one', 'two', 'three'].forEach((text, i) => withFrozenTime(start + i, () => sendFeedback(text)))
    assert('2 entries are kept', waiting().map((e) => e.payload.message).join() === 'two,three', listText())
    withFrozenTime(start - 2 * DAY, () => sendFeedback('two days old'))
    await wait()
    newTab()
    const second = sender()
    await visit(second.logFunction)
    await wait()
    assert('an entry past 1 day is not sent', !second.attempts.some((p) => p.message === 'two days old'))
  } finally {
    console.warn = realWarn
    configureRateLimiter({ maxPendingSummaries: 50, summaryMaxAgeDays: 7 })
  }
  for (const name of ['maxPendingSummaries', 'summaryMaxAgeDays']) {
    const lines = warnings.filter((w) => w.includes(`"${name}" is deprecated`))
    assert(`${name} warned once`, lines.length === 1, JSON.stringify(lines))
  }
}

async function testASummaryFromAnEarlierVersionIsSentOnce() {
  console.log('\nTest: a summary left under the earlier key is taken in once and sent')
  freshBrowser()
  const lastSeen = new Date(Date.now() - HOUR).toISOString()
  localStorageStub.setItem(
    OLD_SUMMARY_KEY,
    JSON.stringify([
      { id: 'old-1', message: 'left over', errorType: 'Error', screen: 'Cart', releaseId: 'r0', repeatOf: 'k', repeatCount: 4, firstSeen: lastSeen, lastSeen, createdAt: Date.now() - HOUR, bootId: 'an-earlier-load' },
    ]),
  )
  const to = sender()
  await visit(to.logFunction)
  await wait()
  await visit(to.logFunction)
  await wait()
  const sent = to.delivered
  assert('sent once', sent.length === 1, String(sent.length))
  assert('with its own release, screen and time', sent[0]?.labels.releaseId === 'r0' && sent[0].labels.screen === 'Cart' && sent[0].timestamp === lastSeen, JSON.stringify(sent[0]))
  assert('marked sentLate, with its id', sent[0]?.labels.sentLate === 'true' && sent[0].labels.clientEntryId === 'old-1')
  assert('the earlier key is empty', (localStorageStub.peek(OLD_SUMMARY_KEY) ?? '[]') === '[]')
}

async function testWithNoLocalStorageTheListIsInMemory() {
  console.log('\nTest: where localStorage fails, entries wait in memory for the page load, without a warning')
  freshBrowser()
  localStorageStub.failing = true
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(args.join(' '))
  try {
    let down = true
    const to = sender(() => down)
    const logger = await visit(to.logFunction)
    logger.error(new Error('no storage'), undefined, { nested: { n: 1 } })
    await wait()
    down = false
    await aMinuteLater(hideTab)
    assert('it is sent later in the same page', to.delivered.length === 1 && to.delivered[0].labels.sentLate === 'true', JSON.stringify(to.attempts.length))
    await hideTab()
    assert('and only once', to.delivered.length === 1)
  } finally {
    console.warn = realWarn
    localStorageStub.failing = false
  }
  assert('no warning', warnings.length === 0, JSON.stringify(warnings))
}

async function testAStoreThatFailsInOneDirectionStillHoldsTheList() {
  console.log('\nTest: with only writes failing (a full quota) or only reads failing, a failed entry is still sent later')
  const real = { getItem: localStorageStub.getItem, setItem: localStorageStub.setItem }
  const refuse = (): never => {
    throw new Error('storage refused')
  }
  for (const broken of ['setItem', 'getItem'] as const) {
    freshBrowser()
    localStorageStub[broken] = refuse
    try {
      let down = true
      const to = sender(() => down)
      await visit(to.logFunction)
      sendFeedback('kept')
      await wait()
      down = false
      await aMinuteLater(hideTab)
      assert(`${broken} fails: sent later`, to.delivered.length === 1, String(to.delivered.length))
    } finally {
      localStorageStub[broken] = real[broken] as never
      resetSession()
    }
  }
}

async function testResetSessionEmptiesBothStores() {
  console.log('\nTest: resetSession() empties the waiting entries and their files')
  freshBrowser()
  await visit(offline().logFunction)
  sendFeedback('waits', { attachments: { screenshot: screenshot() } })
  await everySendFailed(1)
  await filesStored(1)
  assert('an entry and a file wait', waiting().length === 1 && (await fileKeys()).length === 1)
  resetSession()
  await filesStored(0)
  assert('the list is empty', waiting().length === 0, listText())
  assert('no file is left', (await fileKeys()).length === 0)
  const to = sender()
  await visit(to.logFunction)
  await wait()
  assert('nothing is sent afterwards', to.attempts.length === 0)
}

async function main() {
  const realError = console.error
  console.error = (...args: unknown[]) => {
    if (!String(args[0]).startsWith('[fsl] Failed to send log')) realError(...args)
  }
  await testEveryKindArrivesAtTheNextVisitAsItWasWritten()
  await testASuccessfulSendLeavesNothing()
  await testFeedbackWithAScreenshot()
  await testTheFiftyFirstDropsTheOldestAndItsFile()
  await testAnEntryPastSevenDaysIsDeletedNotSent()
  await testAFileTooLargeIsNamedAtTheFirstSendAndLater()
  await testTooLargeAndNotKeptAreBothNamed()
  await testAFileWithNoEntryIsDeletedAtTheStart()
  await testAnEntryWithNoAttachmentNeverOpensIndexedDB()
  await testTextGoesLaterAsTheSameText()
  await testTheSendNeverWaitsForIndexedDB()
  await testAPassStopsAtTheFirstFailure()
  await testAHiddenTabDoesNotSendOnReconnect()
  await testAReconnectDuringARunningSend()
  await testAReconnectWhoseSendFails()
  await testAReconnectWithNoDocument()
  await testTheMinuteTimerSendsWhatWaits()
  await testAPassSendsOneAtATime()
  await testARunningFirstSendIsNotSentAgain()
  await testASummaryDescribesItsOwnError()
  await testASummaryBelowTheFloorLeavesNothing()
  await testTheListNeverPassesOneMegabyte()
  await testTheDeprecatedOptionsLimitTheWholeList()
  await testASummaryFromAnEarlierVersionIsSentOnce()
  await testWithNoLocalStorageTheListIsInMemory()
  await testAStoreThatFailsInOneDirectionStillHoldsTheList()
  await testResetSessionEmptiesBothStores()
  reportResults()
}

main()
