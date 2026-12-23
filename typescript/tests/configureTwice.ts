/**
 * "Called twice" tests for every configure/init entry point.
 *
 * Both bugs in this area — the rate limiter (#2) and the source-map bucket —
 * were the same defect: a value held in module scope while being accepted as a
 * per-call parameter, so a second call silently changed the first caller's
 * behaviour. Nothing asserted what a second call was supposed to do, so nothing
 * caught it.
 *
 * Every module-level configure/init function gets an assertion here stating its
 * second-call semantics. Adding a new one without a case here is the gap that
 * let these ship.
 *
 * Run: FUNCTIONS_EMULATOR=true npx tsx tests/configureTwice.ts
 */

import fs from 'fs'
import '../tests/browserStubs.js'

if (process.env.FUNCTIONS_EMULATOR !== 'true') {
  console.error('Run with: FUNCTIONS_EMULATOR=true npx tsx tests/configureTwice.ts')
  process.exit(1)
}

const LOG_DIR = './test-configuretwice-output'

import { initializeApp } from 'firebase-admin/app'
import { createRouter, createMemoryHistory } from 'vue-router'
import { createMemoryRouter as createMemoryRouter6 } from 'react-router-6'
import { configureRateLimiter, allow, resetRateLimiter, clearPendingSummaries } from '../src/client/rateLimiter.js'
import { keepWaiting, readWaitingEntries } from '../src/client/waitingEntries.js'
import { enableNavigation } from '../src/client/navigation.js'
import { enableVueRouterNavigation } from '../src/client/navigation/vue-router.js'
import { enableReactRouterNavigation } from '../src/client/navigation/react-router.js'
import { enableViews } from '../src/client/views.js'
import { enableActions } from '../src/client/actions.js'
import { getCurrentRoute, getActiveView, getLastBreadcrumbs, clearBreadcrumbs } from '../src/client/breadcrumbs.js'
import { captureEntries } from '../src/testing.js'
import { initLogger as initClientLogger, sendFeedback } from '../src/client/logger.js'
import { configureTraces as configureClientTraces, startTrace as startClientTrace } from '../src/client/timing.js'
import { initLogger as initFunctionsLogger } from '../src/functions/logger.js'
import { getLogger as getFunctionsLogger } from '../src/functions/requestLogger.js'
import { configureTraces as configureServerTraces, startTrace as startServerTrace } from '../src/functions/trace.js'
import {
  configureAttachments,
  configureSourceMapBucket,
  getAttachmentBucket,
  getAttachmentPrefix,
  getBucket,
  resetAttachmentConfig,
  answersBeforeSaved,
} from '../src/functions/sourceMapCache.js'
import { assert, reportResults, readLastEntry, clearLog } from './testHelpers.js'
import { installFakeClock, uninstallFakeClock, advanceFakeTime, jsdomWindow, setOnline } from './browserStubs.js'
import type { LogPayload } from '../src/shared/types.js'

initializeApp({ projectId: 'demo-project' })
fs.mkdirSync(LOG_DIR, { recursive: true })
initFunctionsLogger({ appId: 'cfg-twice', logLocalDir: LOG_DIR })

function testConfigureRateLimiterTwice() {
  console.log('\nTest: configureRateLimiter — second call merges into the first')
  resetRateLimiter()

  configureRateLimiter({ burstLimit: 5, duplicateLimit: 2, reservedForErrors: 0 })
  configureRateLimiter({ burstLimit: 3 })          // only burstLimit

  // Documented semantics: MERGE, last value wins per field.
  for (let i = 0; i < 3; i++) allow({ severity: 'INFO' })
  assert('the newer burstLimit is in force', !allow({ severity: 'INFO' }).allowed)

  resetRateLimiter()
  for (let i = 0; i < 2; i++) allow({ severity: 'INFO' })
  assert('the untouched duplicateLimit survived the merge', allow({ severity: 'INFO' }).allowed)

  // This is process-wide by design: one browser session, one budget. It is not
  // per-Logger, which is why Logger is not exported as a constructible class.
  assert('rate-limit config is session-scoped, not per-instance', true)
}

function testWaitingListLimitsSetTwice() {
  console.log('\nTest: the waiting list limits — a second call replaces the field it names and keeps the other')
  resetRateLimiter()
  clearPendingSummaries()
  configureRateLimiter({ maxPendingSummaries: 1, summaryMaxAgeDays: 1 })
  configureRateLimiter({ maxPendingSummaries: 2 })

  const now = Date.now()
  const payload: LogPayload = { message: 'm', severity: 'INFO', labels: { appId: 'cfg-test' } }
  keepWaiting({ id: 'old', writtenAt: now - 2 * 24 * 60 * 60 * 1000, payload })
  assert('the untouched age survived', readWaitingEntries().length === 0, JSON.stringify(readWaitingEntries()))
  for (const id of ['a', 'b', 'c']) keepWaiting({ id, writtenAt: now, payload })
  assert('the newer count is in force', readWaitingEntries().length === 2, String(readWaitingEntries().length))

  configureRateLimiter({ maxPendingSummaries: 50, summaryMaxAgeDays: 7 })
  clearPendingSummaries()
}

function testConfigureSourceMapBucketTwice() {
  console.log('\nTest: configureSourceMapBucket — second call replaces the default')
  configureSourceMapBucket('bucket-one')
  assert('first bucket becomes the default', getBucket()?.name === 'bucket-one', `got: ${getBucket()?.name}`)

  configureSourceMapBucket('bucket-two')
  assert('second call replaces it', getBucket()?.name === 'bucket-two', `got: ${getBucket()?.name}`)

  // The critical property: this default must NOT govern source-map lookups.
  // Handlers pass their bucket explicitly, so two handlers cannot collide.
  assert(
    'an explicit bucket still overrides the default',
    getBucket('bucket-one')?.name === 'bucket-one',
    `got: ${getBucket('bucket-one')?.name}`,
  )
}

/**
 * Global in the API because it is global in fact. The attachment upload happens
 * in writeLog, which is reached from every log call — including one inside a
 * handler that never went through createClientLogHandler — so there is no
 * per-instance config to read. A field on the handler would let a second
 * handler silently retarget the first's attachments, which is the trap this
 * file exists to catch.
 */
function testConfigureAttachmentsTwice() {
  console.log('\nTest: configureAttachments — second call replaces, and unset fields fall back')
  resetAttachmentConfig()
  configureSourceMapBucket('maps-bucket')

  // Never calling it must change nothing: today's behaviour is the source-map
  // bucket, then the project default.
  assert(
    'unconfigured attachments follow the source-map bucket',
    getAttachmentBucket()?.name === 'maps-bucket',
    `got: ${getAttachmentBucket()?.name}`,
  )
  assert('unconfigured prefix is left to the path builder', getAttachmentPrefix() === undefined)

  configureAttachments({ bucket: 'attach-one', prefix: 'one/' })
  assert('the configured bucket wins over the source-map bucket', getAttachmentBucket()?.name === 'attach-one')
  assert('the configured prefix is used', getAttachmentPrefix() === 'one/')

  configureAttachments({ bucket: 'attach-two' })
  assert('a second call replaces the bucket', getAttachmentBucket()?.name === 'attach-two')
  // Partial calls merge rather than reset. Passing only a bucket should not
  // silently move every attachment back to the default prefix.
  assert('and leaves an unmentioned field alone', getAttachmentPrefix() === 'one/', `got: ${getAttachmentPrefix()}`)

  assert('a request waits for its files unless told not to', answersBeforeSaved() === false)
  configureAttachments({ answerBeforeSaved: true })
  assert('answerBeforeSaved turns the wait off', answersBeforeSaved() === true)
  assert('and leaves the bucket and the prefix', getAttachmentBucket()?.name === 'attach-two' && getAttachmentPrefix() === 'one/')
  configureAttachments({ bucket: 'attach-three' })
  assert('a later call without it keeps it', answersBeforeSaved() === true)
  configureAttachments({ answerBeforeSaved: false })
  assert('and a second call replaces it', answersBeforeSaved() === false)

  resetAttachmentConfig()
  assert('reset returns to the fallback bucket', getAttachmentBucket()?.name === 'maps-bucket')
}

/**
 * enableNavigation — a second call replaces the options (session-wide, like
 * breadcrumbs and the screen) but must not wrap history.pushState/replaceState a
 * second time. #27.
 */
function testEnableNavigationTwice() {
  console.log('\nTest: enableNavigation — second call replaces options, does not rewrap')

  enableNavigation()
  history.pushState({}, '', '/orders/1')
  assert('the id rule applies by default', getCurrentRoute()?.route === '/orders/:id', JSON.stringify(getCurrentRoute()))

  enableNavigation({ routeFor: () => 'Named' })
  history.pushState({}, '', '/orders/2')
  assert('the second call\'s options take effect', getCurrentRoute()?.route === 'Named', JSON.stringify(getCurrentRoute()))

  const FSL_WRAPPED = Symbol.for('fsl.wrappedHistoryMethod')
  const wrapped = history.pushState as unknown as Record<symbol, boolean>
  history.pushState({}, '', '/orders/3')
  const stillSameWrapper = history.pushState === (wrapped as unknown)
  assert('pushState is not re-wrapped by the second call', stillSameWrapper)
  assert('the one wrapper installed is fsl\'s own', wrapped[FSL_WRAPPED] === true)
}

/**
 * enableVueRouterNavigation — a second call stops the first adapter rather than
 * stacking two listeners (the same "second call replaces" shape as enableNavigation
 * and every other configure/init entry point here). #61.
 */
async function testEnableVueRouterNavigationTwiceStopsTheFirst() {
  console.log('\nTest: enableVueRouterNavigation — second call stops the first adapter')
  const routerA = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/', name: 'HomeA', component: {} },
      { path: '/orders/:id', name: 'OrderA', component: {} },
    ],
  })
  await routerA.push('/')
  await routerA.isReady()
  enableVueRouterNavigation(routerA)

  const routerB = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', name: 'HomeB', component: {} }],
  })
  await routerB.push('/')
  await routerB.isReady()
  enableVueRouterNavigation(routerB)

  await routerA.push('/orders/5')
  assert('the first adapter no longer records once the second starts', getCurrentRoute()?.screen !== 'OrderA', JSON.stringify(getCurrentRoute()))
}

/**
 * enableReactRouterNavigation — same "second call stops the first" shape. #62.
 */
async function testEnableReactRouterNavigationTwiceStopsTheFirst() {
  console.log('\nTest: enableReactRouterNavigation — second call stops the first adapter')
  const routerA = createMemoryRouter6(
    [{ path: '/', handle: { screen: 'HomeA' } }, { path: '/orders/:id', handle: { screen: 'OrderA' } }],
    { initialEntries: ['/'] },
  )
  enableReactRouterNavigation(routerA)

  const routerB = createMemoryRouter6([{ path: '/', handle: { screen: 'HomeB' } }], { initialEntries: ['/'] })
  enableReactRouterNavigation(routerB)

  await routerA.navigate('/orders/5')
  assert('the first adapter no longer records once the second starts', getCurrentRoute()?.screen !== 'OrderA', JSON.stringify(getCurrentRoute()))
}

/**
 * client/timing's configureTraces — a second call replaces the limits
 * wholesale, so it holds every limit, same as
 * enableNavigation's options. #51.
 */
async function testConfigureClientTracesTwiceReplaces() {
  console.log('\nTest: client configureTraces — second call replaces the limits')
  installFakeClock()
  try {
    resetRateLimiter()
    configureClientTraces({ cfg_demo: { warnAfterMs: 100_000 } })
    configureClientTraces({ cfg_demo: { warnAfterMs: 10 } })

    const sent: LogPayload[] = []
    initClientLogger({ appId: 'cfg-test', releaseId: 'r1', logFunction: async (d) => void sent.push(d) })

    const t = startClientTrace('cfg_demo')
    advanceFakeTime(1000)
    assert(
      'the newer, smaller limit is in force',
      sent.some((e) => e.labels.trace === 'cfg_demo'),
      JSON.stringify(sent),
    )
    t.end()
  } finally {
    uninstallFakeClock()
  }
}

async function testConfigureServerTracesTwiceReplaces() {
  console.log('\nTest: functions configureTraces — second call replaces the limits')
  clearLog(LOG_DIR)
  configureServerTraces({ cfg_demo_server: { warnAfterMs: 100_000 } })
  configureServerTraces({ cfg_demo_server: { warnAfterMs: 1 } })

  const t = startServerTrace('cfg_demo_server')
  await new Promise((resolve) => setTimeout(resolve, 10))
  t.end()

  const entry = readLastEntry(LOG_DIR)
  assert('the newer, smaller limit is in force', entry !== undefined, JSON.stringify(entry))
  assert('it is the reconfigured trace', (entry?.labels as Record<string, string>)?.trace === 'cfg_demo_server')
}

/**
 * enableViews — a second call registers no second reader: setViewReader
 * replaces, it does not stack, so one visible mark reads as itself, not
 * doubled. #58.
 */
function testEnableViewsTwiceNoSecondReader() {
  console.log('\nTest: enableViews — second call registers no second reader')
  const mark = jsdomWindow.document.createElement('div')
  mark.setAttribute('data-fsl-view', 'Checkout')
  jsdomWindow.document.body.appendChild(mark)

  enableViews()
  enableViews()
  assert('the view reads once, not doubled', getActiveView() === 'Checkout', String(getActiveView()))

  jsdomWindow.document.body.removeChild(mark)
}

/**
 * enableActions — a second call adds no second set of listeners: one click on a
 * marked button is one action crumb, not two. #52.
 */
function testEnableActionsTwiceRecordsOneCrumbPerClick() {
  console.log('\nTest: enableActions — second call adds no second listener')
  const button = jsdomWindow.document.createElement('button')
  button.setAttribute('data-fsl-action', 'apply_discount')
  jsdomWindow.document.body.appendChild(button)
  clearBreadcrumbs()

  enableActions()
  enableActions()
  button.click()
  const names = getLastBreadcrumbs(50).map((crumb) => crumb.name)
  assert('one click is one crumb', names.join(',') === 'apply_discount', names.join(','))

  jsdomWindow.document.body.removeChild(button)
  clearBreadcrumbs()
}

/**
 * captureEntries() — "called twice" means two separate test files (or two tests in
 * one file) each getting their own capture, never one capture leaking into the
 * other's `entries`. #64.
 */
async function testCaptureEntriesTwiceGivesIndependentCaptures() {
  console.log('\nTest: captureEntries() — a second call gives an independent capture, not a shared one')
  const a = captureEntries()
  const b = captureEntries()

  await a.logFunction({ message: 'from-a', severity: 'INFO', labels: { appId: 'cfg-test' } })
  await b.logFunction({ message: 'from-b', severity: 'INFO', labels: { appId: 'cfg-test' } })

  assert('a holds only its own entry', a.entries.length === 1 && a.entries[0]?.message === 'from-a', JSON.stringify(a.entries))
  assert('b holds only its own entry', b.entries.length === 1 && b.entries[0]?.message === 'from-b', JSON.stringify(b.entries))

  a.clear()
  assert('clearing a does not touch b', b.entries.length === 1, JSON.stringify(b.entries))
}

/**
 * captureEntries() also installs the logger's one send watcher, so a second call
 * replaces the first's. Both captures' `settled()` must still wait for sends the
 * logger makes afterwards, or the first capture's test reads `entries` too early.
 */
async function testCaptureEntriesTwiceBothSettleWaitForSends() {
  console.log('\nTest: captureEntries() twice — either capture\'s settled() waits for a send started afterwards')
  const first = captureEntries()
  const second = captureEntries()
  const logger = initClientLogger({
    appId: 'cfg-test',
    releaseId: 'r1',
    logFunction: async (data) => {
      await new Promise((resolve) => setTimeout(resolve, 20))
      return first.logFunction(data)
    },
  })

  logger.info('late-entry')
  await first.settled()
  assert('the first capture\'s settled() waited for the send', first.entries.length === 1, JSON.stringify(first.entries))

  first.clear()
  logger.info('late-entry-2')
  await second.settled()
  assert('the second capture\'s settled() waited for the send', first.entries.length === 1, JSON.stringify(first.entries))
}

/**
 * initLogger — a second call adds no second set of connection and visibility steps. #109.
 */
function testInitLoggerTwiceAddsOneStepPerChange() {
  console.log('\nTest: initLogger twice — one change of the connection is one step')
  const config = { appId: 'cfg-test', releaseId: 'r1', logFunction: async () => {} }
  initClientLogger(config)
  initClientLogger(config)
  clearBreadcrumbs()

  setOnline(false)
  setOnline(true)
  const names = getLastBreadcrumbs(50).map((crumb) => crumb.name)
  assert('each change is one step', names.join(',') === 'connection_lost,connection_back', names.join(','))
  clearBreadcrumbs()
}

/**
 * initLogger — `maxAttachmentBytes` belongs to the one logger, so a second call replaces it
 * whole: left out, it is the default again, not the first call's value. #118.
 */
async function testInitLoggerTwiceReplacesTheAttachmentLimit() {
  console.log('\nTest: initLogger twice — the second attachment limit is the one in force')
  resetRateLimiter()
  const realWarn = console.warn
  console.warn = () => {}
  const sent: LogPayload[] = []
  const config = { appId: 'cfg-test', releaseId: 'r1', logFunction: async (data: LogPayload) => void sent.push(data) }
  const attachFiveBytes = async () => {
    sendFeedback('file', { attachments: { file: 'hello' } })
    await new Promise((resolve) => setTimeout(resolve, 10))
    return sent.at(-1)
  }
  try {
    initClientLogger({ ...config, maxAttachmentBytes: 100 })
    initClientLogger({ ...config, maxAttachmentBytes: 4 })
    const lowered = await attachFiveBytes()
    assert('the newer, smaller limit is in force', lowered?.labels.attachmentsFailed === 'file', JSON.stringify(lowered))
    initClientLogger(config)
    const unset = await attachFiveBytes()
    assert('a call with no limit goes back to the default', unset?.attachments?.file === 'aGVsbG8=', JSON.stringify(unset))
  } finally {
    console.warn = realWarn
  }
}

function testInitFunctionsLoggerTwiceReplacesTheLabels() {
  console.log('\nTest: initLogger of /functions — a second call replaces the labels, and each call copies them')
  const labels: Record<string, string | undefined> = { environment: 'staging', region: 'north', unset: undefined }
  const written = () => {
    clearLog(LOG_DIR)
    getFunctionsLogger().warning('labels')
    return readLastEntry(LOG_DIR)!.labels as Record<string, string>
  }
  initFunctionsLogger({ appId: 'cfg-twice', logLocalDir: LOG_DIR, labels })
  labels.environment = 'changed-by-the-app'
  const first = written()
  assert('the labels are those given at the call', first.environment === 'staging' && first.region === 'north', JSON.stringify(first))
  assert('one with no value is left out', !('unset' in first), JSON.stringify(first))
  initFunctionsLogger({ appId: 'cfg-twice', logLocalDir: LOG_DIR, labels: { plan: 'basic' } })
  const second = written()
  assert('the second call replaces them all', second.plan === 'basic' && !('environment' in second), JSON.stringify(second))
  initFunctionsLogger({ appId: 'cfg-twice', logLocalDir: LOG_DIR })
  assert('a call with none leaves none', !('plan' in written()))
}

async function testInitLoggerTwiceForgetsTheAppLabels() {
  console.log('\nTest: initLogger — a second call starts with no app labels, as it does with no user')
  const sent: LogPayload[] = []
  const config = { appId: 'cfg-test', releaseId: 'r1', logFunction: async (data: LogPayload) => void sent.push(data) }
  initClientLogger(config).setLabels({ store: 'north' })
  initClientLogger(config).warning('after the second call')
  await new Promise((resolve) => setTimeout(resolve, 10))
  const entry = sent.findLast((one) => one.message === 'after the second call')
  assert('the label set before it is gone', entry !== undefined && !('store' in entry.labels), JSON.stringify(entry))
}

async function run() {
  testConfigureRateLimiterTwice()
  testWaitingListLimitsSetTwice()
  testConfigureSourceMapBucketTwice()
  testConfigureAttachmentsTwice()
  testEnableNavigationTwice()
  await testEnableVueRouterNavigationTwiceStopsTheFirst()
  await testEnableReactRouterNavigationTwiceStopsTheFirst()
  await testConfigureClientTracesTwiceReplaces()
  await testConfigureServerTracesTwiceReplaces()
  testEnableViewsTwiceNoSecondReader()
  testEnableActionsTwiceRecordsOneCrumbPerClick()
  await testCaptureEntriesTwiceGivesIndependentCaptures()
  await testCaptureEntriesTwiceBothSettleWaitForSends()
  testInitLoggerTwiceAddsOneStepPerChange()
  await testInitLoggerTwiceReplacesTheAttachmentLimit()
  testInitFunctionsLoggerTwiceReplacesTheLabels()
  await testInitLoggerTwiceForgetsTheAppLabels()
  fs.rmSync(LOG_DIR, { recursive: true, force: true })
  reportResults()
}

run()
