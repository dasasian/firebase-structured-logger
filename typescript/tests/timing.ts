/**
 * `trace`/`startTrace`/`configureTraces` from `/client/timing` (#51).
 *
 * Covers the watchdog (a 1 s check, faked here so nothing waits for real time —
 * see `installFakeClock` in `browserStubs.ts`), the hidden-tab and late-tick
 * cases that are never judged, step vs. trace limits, overlap between two runs
 * of the same trace, the callback form, the end()/step-after-end edge cases,
 * `performance.mark`/`measure` cleanup, the breadcrumb a failed step leaves
 * (#113), and that none of this reaches the core `/client` bundle.
 *
 * Run: npx tsx tests/timing.ts
 */

import '../tests/browserStubs.js'
import * as path from 'path'
import { build } from 'esbuild'
import { assert, reportResults } from './testHelpers.js'
import { initLogger, getClientLogger } from '../src/client/logger.js'
import { configureTraces, trace, startTrace } from '../src/client/timing.js'
import { setVisibility, installFakeClock, uninstallFakeClock, advanceFakeTime, setFakeNow, fireDueTimers } from './browserStubs.js'
import { clearBreadcrumbs, getLastBreadcrumbs, MAX_BREADCRUMBS } from '../src/client/breadcrumbs.js'
import type { BreadcrumbEntry, LogPayload } from '../src/shared/types.js'

let sent: LogPayload[] = []
function initTimingLogger(): void {
  initLogger({
    appId: 'timing-test',
    releaseId: 'r1',
    minSeverity: 'DEBUG',
    logFunction: async (data) => void sent.push(data),
  })
}

function resetSent(): void {
  sent = []
}

function pending(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void
  const promise = new Promise<void>((r) => (resolve = r))
  return { promise, resolve }
}

// --- Fast runs send nothing ---

async function testFastRunSendsNothing() {
  console.log('\nTest: a run within its limits sends no entry')
  resetSent()
  configureTraces({ fast_demo: { warnAfterMs: 5000, steps: { quick: 5000 } } })

  await trace('fast_demo', async (t) => {
    await t.step('quick', async () => {})
  })

  assert('nothing was sent', sent.length === 0, JSON.stringify(sent))
}

// --- No limits configured ---

async function testNoLimitsConfiguredSendsNothing() {
  console.log('\nTest: a trace with no limits configured sends nothing, however slow')
  installFakeClock()
  try {
    resetSent()
    configureTraces({})

    const t = startTrace('unconfigured_demo')
    const step1 = t.step('slow', () => pending().promise)
    advanceFakeTime(10_000)
    assert('nothing was sent', sent.length === 0, JSON.stringify(sent))
    t.end()
    void step1
  } finally {
    uninstallFakeClock()
  }
}

// --- Trace limit ---

async function testTraceLimitReportsWhileAStepIsWaiting() {
  console.log('\nTest: a run past warnAfterMs sends exactly one WARNING, naming the waiting step')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ trace_limit_demo: { warnAfterMs: 2500 } })

    const t = startTrace('trace_limit_demo')
    await t.step('sign-in', async () => advanceFakeTime(600))
    const { promise: productsPromise, resolve: resolveProducts } = pending()
    const stepPromise = t.step('products', () => productsPromise)

    advanceFakeTime(3000)

    assert('exactly one entry was sent', sent.length === 1, JSON.stringify(sent))
    const entry = sent[0]
    assert('severity is WARNING', entry.severity === 'WARNING', entry.severity)
    assert('slow is trace', entry.labels.slow === 'trace', JSON.stringify(entry.labels))
    assert('no step label for a trace-level warning', entry.labels.step === undefined, JSON.stringify(entry.labels))
    assert('trace label names the trace', entry.labels.trace === 'trace_limit_demo')
    const timing = entry.jsonPayload?.context?.timing as {
      elapsedMs: number
      limitMs: number
      steps: Record<string, number>
      waiting: string[]
    }
    assert('limitMs is the trace limit', timing.limitMs === 2500, JSON.stringify(timing))
    assert('the finished step is listed with its ms', timing.steps['sign-in'] === 600, JSON.stringify(timing))
    assert('the waiting step is named', timing.waiting.includes('products'), JSON.stringify(timing))

    resolveProducts()
    await stepPromise
    t.end()
    assert('nothing more was sent once the run later ends', sent.length === 1, JSON.stringify(sent))
  } finally {
    uninstallFakeClock()
  }
}

// --- Step limit ---

async function testStepLimitReportsWhileRunning() {
  console.log('\nTest: a step past its own limit is reported while still running')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ step_limit_demo: { steps: { slow: 1500 } } })

    const t = startTrace('step_limit_demo')
    const { promise: slowPromise, resolve: resolveSlow } = pending()
    const stepPromise = t.step('slow', () => slowPromise)

    advanceFakeTime(2000)

    assert('exactly one entry was sent', sent.length === 1, JSON.stringify(sent))
    const entry = sent[0]
    assert('slow is step', entry.labels.slow === 'step', JSON.stringify(entry.labels))
    assert('step names the slow step', entry.labels.step === 'slow', JSON.stringify(entry.labels))

    resolveSlow()
    await stepPromise
    t.end()
  } finally {
    uninstallFakeClock()
  }
}

// --- Not judged: hidden ---

async function testHiddenRunIsNeverReported() {
  console.log('\nTest: a run hidden at any point sends nothing even when late')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ hidden_demo: { warnAfterMs: 1500 } })

    const t = startTrace('hidden_demo')
    const { promise: slowPromise, resolve: resolveSlow } = pending()
    const stepPromise = t.step('slow', () => slowPromise)

    setVisibility('hidden')
    advanceFakeTime(3000)

    assert('nothing was sent', sent.length === 0, JSON.stringify(sent))
    setVisibility('visible')
    resolveSlow()
    await stepPromise
    t.end()
  } finally {
    uninstallFakeClock()
  }
}

// --- Not judged: a late watchdog tick ---

async function testLateWatchdogTickIsNeverReported() {
  console.log('\nTest: a run where the watchdog tick arrives 5s+ late sends nothing')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ late_tick_demo: { warnAfterMs: 1500 } })

    const t = startTrace('late_tick_demo')
    t.step('slow', () => pending().promise)

    setFakeNow(6500)
    fireDueTimers()

    assert('nothing was sent', sent.length === 0, JSON.stringify(sent))
    t.end()
  } finally {
    uninstallFakeClock()
  }
}

// --- Overlap ---

async function testOverlappingRunsDoNotMix() {
  console.log('\nTest: two concurrent runs of the same trace carry different run labels, and their steps never mix')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ overlap_demo: { steps: { s: 1500 } } })

    const t1 = startTrace('overlap_demo')
    const t2 = startTrace('overlap_demo')
    const p1 = t1.step('s', () => pending().promise)
    const p2 = t2.step('s', () => pending().promise)

    advanceFakeTime(2000)

    assert('two entries were sent', sent.length === 2, JSON.stringify(sent))
    const [run1, run2] = sent.map((e) => e.labels.run)
    assert('the two runs carry different run labels', run1 !== undefined && run1 !== run2, JSON.stringify(sent))
    for (const entry of sent) {
      assert('each entry reports its own trace', entry.labels.trace === 'overlap_demo')
      assert('each entry reports its own step', entry.labels.step === 's')
    }

    t1.end()
    t2.end()
    void p1
    void p2
  } finally {
    uninstallFakeClock()
  }
}

// --- Callback form ---

async function testCallbackFormEndsOnResolveAndReject() {
  console.log('\nTest: trace(name, fn) ends when fn resolves and when it rejects, and the rejection reaches the caller')
  configureTraces({})

  const result = await trace('callback_demo', async (t) => {
    await t.step('x', async () => 42)
    return 'done'
  })
  assert('the resolved value passes through', result === 'done')

  let caught: unknown
  try {
    await trace('callback_demo_reject', async () => {
      throw new Error('boom')
    })
  } catch (err) {
    caught = err
  }
  assert('the rejection reached the caller', caught instanceof Error && caught.message === 'boom')
}

// --- Edge cases ---

async function testStepAfterEndAndDoubleEndAreIgnored() {
  console.log('\nTest: a step after end(), and a second end(), send nothing and do not throw')
  resetSent()
  configureTraces({ edge_demo: { steps: { late: 1 } } })

  const t = startTrace('edge_demo')
  t.end()

  let ran = false
  const result = await t.step('late', async () => {
    ran = true
    return 'value'
  })
  assert('the function still ran', ran)
  assert("the function's result still comes back", result === 'value')
  assert('nothing was sent for a step after end', sent.length === 0, JSON.stringify(sent))
  assert(
    'no mark was created for a step after end',
    (performance.getEntriesByType('mark') as { name: string }[]).filter((e) => e.name.includes('edge_demo')).length === 0,
  )

  let threw = false
  try {
    t.end()
  } catch {
    threw = true
  }
  assert('a second end() does not throw', !threw)
}

async function testStepStillRunningAtEndKeepsItsOutcome() {
  console.log('\nTest: a step still running when its trace ends gives the caller its own result or error')
  configureTraces({})

  const resolving = startTrace('late_resolve_demo')
  const { promise, resolve } = pending()
  const resultPromise = resolving.step('s', () => promise.then(() => 'value'))
  resolving.end()
  resolve()
  const result = await resultPromise.catch((err: unknown) => err)
  assert('the result comes back', result === 'value', String(result))

  const rejecting = startTrace('late_reject_demo')
  const own = new Error('mine')
  const { promise: gate, resolve: open } = pending()
  const errorPromise = rejecting.step('s', () => gate.then(() => Promise.reject(own)))
  rejecting.end()
  open()
  const caught = await errorPromise.catch((err: unknown) => err)
  assert('the same error comes back', caught === own, String(caught))

  assert(
    'no mark was left behind',
    (performance.getEntriesByType('mark') as { name: string }[]).filter((e) => e.name.includes('late_')).length === 0,
  )
}

// --- A failed step leaves a breadcrumb ---

function stateCrumbs(): string[] {
  return getLastBreadcrumbs(MAX_BREADCRUMBS)
    .filter((crumb) => crumb.type === 'state')
    .map((crumb) => crumb.name)
}

interface Outcome {
  caught: unknown
  settled: 'resolved' | 'rejected'
  trailAtCatch: string[]
}

/** What the caller of a step sees, with the trail as it is on the first line of its catch block. */
async function outcomeOf(step: () => Promise<unknown>): Promise<Outcome> {
  try {
    await step()
    return { caught: undefined, settled: 'resolved', trailAtCatch: stateCrumbs() }
  } catch (caught) {
    return { caught, settled: 'rejected', trailAtCatch: stateCrumbs() }
  }
}

async function testFailedStepBeforeInitLogger() {
  console.log('\nTest: a step that fails before initLogger() leaves its breadcrumb and passes its own error on')
  clearBreadcrumbs()
  const own = new Error('too early')

  const { caught, trailAtCatch } = await outcomeOf(() =>
    startTrace('early_demo').step('boot', () => Promise.reject(own)),
  )

  configureTraces({ early_slow_demo: { warnAfterMs: 0 } })
  const warned: string[] = []
  const realWarn = console.warn
  console.warn = (...parts: unknown[]) => void warned.push(parts.join(' '))
  try {
    startTrace('early_slow_demo').end()
  } finally {
    console.warn = realWarn
  }
  assert('a slow run ended before initLogger() throws nothing and says so', warned.join().includes('early_slow_demo'), warned.join())

  assert('the caller got its own error', caught === own, String(caught))
  assert('the breadcrumb is there', trailAtCatch.join() === 'boot failed', JSON.stringify(trailAtCatch))
}

async function testLoggedStepErrorHasTheStepInItsTrail() {
  console.log('\nTest: an error a step threw, logged by the app, has "<step> failed" in its trail')
  resetSent()
  clearBreadcrumbs()
  configureTraces({})

  try {
    await trace('open_account', async (t) => {
      await t.step('load session', async () => {})
      await t.step('load profile', () => Promise.reject(new Error('no profile for jo@example.com')))
    })
  } catch (err) {
    getClientLogger().error(err)
  }

  const trail = (sent[0]?.jsonPayload?.breadcrumbs ?? []) as BreadcrumbEntry[]
  const crumb = trail.find((entry) => entry.name === 'load profile failed')
  assert('the trail holds the failed step', crumb !== undefined, JSON.stringify(trail))
  assert('it is a state breadcrumb', crumb?.type === 'state', JSON.stringify(crumb))
  assert('it has no data', crumb?.data === undefined, JSON.stringify(crumb))
  assert(
    'the step that worked added nothing',
    trail.filter((entry) => entry.type === 'state').length === 1,
    JSON.stringify(trail),
  )
}

async function testEveryKindOfThrowPassesThroughUnchanged() {
  console.log('\nTest: rejecting or throwing at once, an Error or not, the caller gets the same value with the breadcrumb in place')
  configureTraces({})
  const thrownValues: [string, unknown][] = [
    ['an Error', new Error('boom')],
    ['a string', 'boom'],
    ['undefined', undefined],
    ['null', null],
    ['a TimeoutError', new DOMException('slow', 'TimeoutError')],
  ]

  for (const [label, value] of thrownValues) {
    const ways: [string, () => Promise<never>][] = [
      ['rejected', () => Promise.reject(value)],
      [
        'thrown at once',
        () => {
          throw value
        },
      ],
    ]
    for (const [way, fn] of ways) {
      clearBreadcrumbs()
      const t = startTrace('throw_demo')
      const { caught, settled, trailAtCatch } = await outcomeOf(() => t.step('call', fn))
      t.end()
      assert(`${label}, ${way}: the same value`, settled === 'rejected' && caught === value, String(caught))
      assert(`${label}, ${way}: one breadcrumb`, trailAtCatch.join() === 'call failed', JSON.stringify(trailAtCatch))
    }
  }
}

async function testCancelledStepAddsNothing() {
  console.log('\nTest: a cancelled call, a thrown value named AbortError, adds nothing')
  configureTraces({})
  const aborted = new AbortController()
  aborted.abort()
  const cancellations: [string, unknown][] = [
    ['what an aborted signal gives', aborted.signal.reason],
    ['an Error renamed AbortError', Object.assign(new Error('stop'), { name: 'AbortError' })],
    ['a plain object, no Error', { name: 'AbortError' }],
  ]

  for (const [label, value] of cancellations) {
    clearBreadcrumbs()
    const t = startTrace('cancel_demo')
    const { caught, trailAtCatch } = await outcomeOf(() => t.step('call', () => Promise.reject(value)))
    t.end()
    assert(`${label}: the same value`, caught === value, String(caught))
    assert(`${label}: no breadcrumb`, trailAtCatch.length === 0, JSON.stringify(trailAtCatch))
  }
}

async function testNestedStepsAddInnerFirst() {
  console.log('\nTest: each step the error passes adds its own breadcrumb, inner first')
  clearBreadcrumbs()
  configureTraces({})
  const own = new Error('deep')

  const t = startTrace('nested_demo')
  const { caught, trailAtCatch } = await outcomeOf(() =>
    t.step('outer', () => t.step('inner', () => Promise.reject(own))),
  )
  t.end()

  assert('the same error', caught === own)
  assert('inner then outer', trailAtCatch.join() === 'inner failed,outer failed', JSON.stringify(trailAtCatch))
}

async function testSlowFailingStepReportsAndLeavesItsBreadcrumb() {
  console.log('\nTest: a slow step that then fails is reported as before and leaves its breadcrumb')
  installFakeClock()
  try {
    resetSent()
    clearBreadcrumbs()
    configureTraces({ slow_fail_demo: { steps: { call: 1500 } } })

    const t = startTrace('slow_fail_demo')
    let fail!: () => void
    const outcome = outcomeOf(() =>
      t.step('call', () => new Promise((_, reject) => (fail = () => reject(new Error('late'))))),
    )
    advanceFakeTime(2000)
    assert('the slow step was reported', sent.length === 1 && sent[0].labels.step === 'call', JSON.stringify(sent))
    fail()
    const { trailAtCatch } = await outcome
    t.end()
    assert('the breadcrumb is there', trailAtCatch.join() === 'call failed', JSON.stringify(trailAtCatch))
    assert('failing sent nothing more', sent.length === 1, JSON.stringify(sent))
  } finally {
    uninstallFakeClock()
  }
}

async function testHiddenRunStillNotesAFailedStep() {
  console.log('\nTest: a run that was hidden is never judged slow, and still notes its failed step')
  clearBreadcrumbs()
  configureTraces({ hidden_fail_demo: { warnAfterMs: 1500 } })

  const t = startTrace('hidden_fail_demo')
  setVisibility('hidden')
  const { trailAtCatch } = await outcomeOf(() => t.step('call', () => Promise.reject(new Error('x'))))
  setVisibility('visible')
  t.end()

  assert('the breadcrumb is there', trailAtCatch.join() === 'app_background,call failed', JSON.stringify(trailAtCatch))
}

async function testFailureAroundTheEndOfATrace() {
  console.log('\nTest: a step called before end() notes a later failure; one called after it does not')
  clearBreadcrumbs()
  configureTraces({})

  const t = startTrace('ended_demo')
  let fail!: () => void
  const running = outcomeOf(() =>
    t.step('running', () => new Promise((_, reject) => (fail = () => reject(new Error('later'))))),
  )
  t.end()
  fail()
  const stillRunning = await running
  assert('the running step left one', stillRunning.trailAtCatch.join() === 'running failed', JSON.stringify(stillRunning.trailAtCatch))

  clearBreadcrumbs()
  const own = new Error('after')
  const after = await outcomeOf(() => t.step('too late', () => Promise.reject(own)))
  assert('the step after end() passes its error on', after.caught === own)
  assert('and adds nothing', after.trailAtCatch.length === 0, JSON.stringify(after.trailAtCatch))
}

async function testLongStepNameKeepsFailed() {
  console.log('\nTest: a long step name keeps the word "failed"')
  clearBreadcrumbs()
  configureTraces({})
  const longName = 'n'.repeat(5000)

  const t = startTrace('long_demo')
  const { trailAtCatch } = await outcomeOf(() => t.step(longName, () => Promise.reject(new Error('x'))))
  t.end()

  assert('the whole name and the word', trailAtCatch[0] === `${longName} failed`, String(trailAtCatch[0]?.length))
}

// --- Marks ---

async function testMarksAndMeasuresAreClearedOnEnd() {
  console.log("\nTest: after a run ends, performance.getEntriesByType('mark'/'measure') hold none of its entries")
  const entriesFor = (type: string) =>
    (performance.getEntriesByType(type) as { name: string }[]).filter((e) => e.name.includes('marks_demo'))

  assert('no marks exist before the run', entriesFor('mark').length === 0)

  const t = startTrace('marks_demo')
  await t.step('m1', async () => {})
  assert('a mark exists mid-run', entriesFor('mark').length > 0)
  assert('a measure exists mid-run', entriesFor('measure').length > 0)

  t.end()
  assert('no marks remain for this run after end', entriesFor('mark').length === 0, JSON.stringify(performance.getEntriesByType('mark')))
  assert('no measures remain for this run after end', entriesFor('measure').length === 0)
}

// --- Severity floor ---

async function testWarningPassesTheProductionFloor() {
  console.log('\nTest: a timing WARNING passes the severity floor even when only WARNING+ is allowed')
  installFakeClock()
  try {
    const floorSent: LogPayload[] = []
    initLogger({
      appId: 'floor-test',
      releaseId: 'r1',
      minSeverity: 'WARNING',
      logFunction: async (data) => void floorSent.push(data),
    })
    configureTraces({ floor_demo: { warnAfterMs: 500 } })

    const t = startTrace('floor_demo')
    t.step('slow', () => pending().promise)
    advanceFakeTime(1000)

    assert('the WARNING reached logFunction under a WARNING floor', floorSent.length === 1, JSON.stringify(floorSent))
    t.end()
  } finally {
    uninstallFakeClock()
    initTimingLogger()
  }
}

// --- Judged at an end ---

interface TimingOfEntry {
  elapsedMs: number
  limitMs: number
  steps: Record<string, number>
  waiting: string[]
}

const messages = () => sent.map((entry) => entry.message).join(' | ')
const timingOf = (entry: LogPayload | undefined) => entry?.jsonPayload?.context?.timing as TimingOfEntry | undefined

async function onFakeClock(run: () => void | Promise<void>): Promise<void> {
  installFakeClock()
  try {
    resetSent()
    clearBreadcrumbs()
    await run()
  } finally {
    setVisibility('visible')
    uninstallFakeClock()
  }
}

async function testARunJustOverItsLimitIsReportedAtItsEnd() {
  console.log('\nTest: a run that ends just over its limit, between two looks, is one warning; just under, none')
  await onFakeClock(() => {
    configureTraces({ load_repairs: { warnAfterMs: 2100 } })
    const over = startTrace('load_repairs')
    advanceFakeTime(2400)
    assert('no look found it', sent.length === 0, messages())
    over.end()
    over.end()
    advanceFakeTime(3000)
    assert('one warning, not still waiting', messages() === 'load_repairs slow: passed 2100 ms', messages())
    assert('its labels', sent[0]?.labels.slow === 'trace' && sent[0].labels.step === undefined && sent[0].labels.trace === 'load_repairs', JSON.stringify(sent[0]?.labels))
    assert('its timing', timingOf(sent[0])?.elapsedMs === 2400 && timingOf(sent[0])?.limitMs === 2100, JSON.stringify(timingOf(sent[0])))

    resetSent()
    const under = startTrace('load_repairs')
    advanceFakeTime(2050)
    under.end()
    assert('just under: nothing', sent.length === 0, messages())
  })
}

async function testAStepJustOverItsLimitIsReportedAtItsEnd() {
  console.log('\nTest: a step that ends just over its limit is one warning, with step and startStep alike')
  await onFakeClock(async () => {
    configureTraces({ sync: { steps: { fetch: 1500 } } })

    const under = startTrace('sync')
    await under.step('fetch', async () => advanceFakeTime(1499))
    under.end()
    assert('just under: nothing', sent.length === 0, messages())

    const wrapped = startTrace('sync')
    await wrapped.step('fetch', async () => advanceFakeTime(1600))
    assert('reported at the end of the step, while the run goes', messages() === 'sync slow: fetch passed 1500 ms', messages())
    assert('its labels', sent[0]?.labels.slow === 'step' && sent[0].labels.step === 'fetch', JSON.stringify(sent[0]?.labels))
    assert('its timing', timingOf(sent[0])?.steps.fetch === 1600 && timingOf(sent[0])?.waiting.length === 0, JSON.stringify(timingOf(sent[0])))
    wrapped.end()
    assert('and not again at the end of the run', sent.length === 1, messages())

    resetSent()
    const halves = startTrace('sync')
    const fetching = halves.startStep('fetch')
    advanceFakeTime(1600)
    fetching.end()
    halves.end()
    assert('startStep: one warning', messages() === 'sync slow: fetch passed 1500 ms', messages())
  })
}

async function testWhatALookReportedIsNotReportedAtItsEnd() {
  console.log('\nTest: what a look has reported is not reported again when its step or run ends')
  await onFakeClock(async () => {
    configureTraces({ seen: { warnAfterMs: 1500, steps: { fetch: 500 } } })
    const t = startTrace('seen')
    await t.step('fetch', async () => advanceFakeTime(3000))
    t.end()
    assert('one warning, the look\'s', messages() === 'seen slow: fetch passed 500 ms, still waiting', messages())
  })
}

async function testAStepBesideOthersIsReportedWhileTheRunGoes() {
  console.log('\nTest: a step that ends over its limit beside others is the run\'s one warning')
  await onFakeClock(async () => {
    configureTraces({ boot: { warnAfterMs: 5000, steps: { products: 500 } } })
    const t = startTrace('boot')
    const places = t.startStep('places')
    const products = t.startStep('products')
    advanceFakeTime(600)
    products.end()
    assert('reported', messages() === 'boot slow: products passed 500 ms', messages())
    assert('the other is waiting', timingOf(sent[0])?.waiting.join() === 'places', JSON.stringify(timingOf(sent[0])))
    advanceFakeTime(9000)
    places.end()
    t.end()
    assert('the run is reported no more', sent.length === 1, messages())
  })
}

async function testAStepStillGoingWhenItsRunEnds() {
  console.log('\nTest: a step still going over its limit when the run ends says still waiting')
  await onFakeClock(() => {
    configureTraces({ left: { steps: { fetch: 100 } } })
    const t = startTrace('left')
    t.startStep('fetch')
    advanceFakeTime(200)
    t.end()
    assert('still waiting', messages() === 'left slow: fetch passed 100 ms, still waiting', messages())
  })
}

async function testAFailedStepIsInTheTrailOfItsOwnWarning() {
  console.log('\nTest: a step that fails over its limit is in the trail of its warning; a cancelled one is still slow')
  await onFakeClock(async () => {
    configureTraces({ failing: { steps: { call: 100 } } })
    const t = startTrace('failing')
    await t.step('call', async () => {
      advanceFakeTime(200)
      throw new Error('no')
    }).catch(() => {})
    t.end()
    const trail = (sent[0]?.jsonPayload?.breadcrumbs ?? []) as BreadcrumbEntry[]
    assert('the warning has the breadcrumb', trail.map((crumb) => crumb.name).join() === 'call failed', JSON.stringify(trail))

    resetSent()
    clearBreadcrumbs()
    const cancelled = startTrace('failing')
    await cancelled.step('call', async () => {
      advanceFakeTime(200)
      throw Object.assign(new Error('stop'), { name: 'AbortError' })
    }).catch(() => {})
    cancelled.end()
    assert('the time was still spent', messages() === 'failing slow: call passed 100 ms', messages())
  })
}

async function testAHiddenRunIsNotJudgedAtAnEnd() {
  console.log('\nTest: a run that was hidden, or that started hidden, is not judged at an end')
  await onFakeClock(() => {
    configureTraces({ away: { warnAfterMs: 100, steps: { fetch: 100 } } })
    const hidden = startTrace('away')
    const step = hidden.startStep('fetch')
    setVisibility('hidden')
    setVisibility('visible')
    advanceFakeTime(500)
    step.end()
    hidden.end()
    assert('hidden once: nothing', sent.length === 0, messages())

    setVisibility('hidden')
    const startedHidden = startTrace('away')
    const lateStep = startedHidden.startStep('fetch')
    setVisibility('visible')
    advanceFakeTime(500)
    lateStep.end()
    startedHidden.end()
    assert('started hidden: nothing', sent.length === 0, messages())
  })
}

async function testASleepNoLookHasNoticedIsNoticedAtAnEnd() {
  console.log('\nTest: a sleep that no look has noticed yet is noticed at the end, before judging')
  await onFakeClock(() => {
    configureTraces({ asleep: { warnAfterMs: 1500, steps: { fetch: 1500 } } })

    const run = startTrace('asleep')
    setFakeNow(60_000)
    run.end()
    assert('at the end of a run: nothing', sent.length === 0, messages())

    const stepped = startTrace('asleep')
    const fetching = stepped.startStep('fetch')
    setFakeNow(120_000)
    fetching.end()
    stepped.end()
    assert('at the end of a step, and then of its run: nothing', sent.length === 0, messages())

    const before = startTrace('asleep')
    setFakeNow(180_000)
    const after = startTrace('asleep')
    advanceFakeTime(1600)
    after.end()
    before.end()
    assert('a run started after the sleep is judged, the one that slept is not', sent.length === 1 && timingOf(sent[0])?.elapsedMs === 1600, JSON.stringify(sent.map(timingOf)))
  })
}

// --- Not in the core bundle ---

function stepsNotedAsFailed(): string[] {
  return getLastBreadcrumbs(MAX_BREADCRUMBS)
    .filter((crumb) => crumb.name.endsWith(' failed'))
    .map((crumb) => crumb.name)
}

async function testStepInTwoHalvesEndsOnce() {
  console.log('\nTest: a step begun with startStep ends once, with its first end')
  clearBreadcrumbs()
  configureTraces({})
  const t = startTrace('halves_demo')

  const noError = t.startStep('no_error')
  noError.end(null)
  noError.end(new Error('late'))
  const failing = t.startStep('failing')
  failing.end('no connection')
  failing.end(new Error('again'))
  t.startStep('nothing_thrown').end(undefined)
  t.end()

  assert('only the first end of each counts', stepsNotedAsFailed().join() === 'failing failed', stepsNotedAsFailed().join())
}

async function testEndOfAStepAfterTheTraceDoesNothing() {
  console.log('\nTest: after the trace has ended, the end of a step does nothing')
  clearBreadcrumbs()
  resetSent()
  configureTraces({})
  const t = startTrace('late_end_demo')
  const begunBefore = t.startStep('begun_before')
  t.end()
  begunBefore.end(new Error('too late'))
  t.startStep('begun_after').end(new Error('too late'))

  assert('no breadcrumb', stepsNotedAsFailed().length === 0, stepsNotedAsFailed().join())
  assert('no mark is left', performance.getEntriesByType('mark').every((mark) => !mark.name.includes('late_end_demo')))
  assert('nothing was sent', sent.length === 0, JSON.stringify(sent))
}

async function testStepNeverEndedIsReportedAsSlow() {
  console.log('\nTest: a step that is never ended is reported once it passes its limit')
  installFakeClock()
  try {
    resetSent()
    configureTraces({ never_ended_demo: { steps: { map: 1500 } } })
    const t = startTrace('never_ended_demo')
    t.startStep('map')
    advanceFakeTime(3000)

    assert('one entry', sent.length === 1, JSON.stringify(sent))
    assert('it says the step is still waiting', sent[0]?.message === 'never_ended_demo slow: map passed 1500 ms, still waiting', sent[0]?.message)
    t.end()
  } finally {
    uninstallFakeClock()
  }
}

async function testTimingCodeIsNotInTheCoreBundle() {
  console.log('\nTest: an esbuild bundle of src/client/index.ts contains none of the timing code')
  const result = await build({
    stdin: {
      contents: "export * from './src/client/index'",
      resolveDir: path.join(process.cwd()),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'browser',
    write: false,
    logLevel: 'silent',
  })
  const code = result.outputFiles[0].text
  assert('configureTraces is absent', !code.includes('configureTraces'), 'found configureTraces in the core bundle')
  assert('startTrace is absent', !code.includes('startTrace'), 'found startTrace in the core bundle')
  assert('the watchdog interval constant is absent', !code.includes('WATCHDOG_INTERVAL_MS'), 'found the watchdog in the core bundle')
}

async function run() {
  await testFailedStepBeforeInitLogger()
  initTimingLogger()
  await testFastRunSendsNothing()
  await testNoLimitsConfiguredSendsNothing()
  await testTraceLimitReportsWhileAStepIsWaiting()
  await testStepLimitReportsWhileRunning()
  await testHiddenRunIsNeverReported()
  await testLateWatchdogTickIsNeverReported()
  await testOverlappingRunsDoNotMix()
  await testCallbackFormEndsOnResolveAndReject()
  await testStepAfterEndAndDoubleEndAreIgnored()
  await testStepStillRunningAtEndKeepsItsOutcome()
  await testLoggedStepErrorHasTheStepInItsTrail()
  await testEveryKindOfThrowPassesThroughUnchanged()
  await testCancelledStepAddsNothing()
  await testNestedStepsAddInnerFirst()
  await testSlowFailingStepReportsAndLeavesItsBreadcrumb()
  await testHiddenRunStillNotesAFailedStep()
  await testFailureAroundTheEndOfATrace()
  await testLongStepNameKeepsFailed()
  await testMarksAndMeasuresAreClearedOnEnd()
  await testWarningPassesTheProductionFloor()
  await testStepInTwoHalvesEndsOnce()
  await testEndOfAStepAfterTheTraceDoesNothing()
  await testStepNeverEndedIsReportedAsSlow()
  await testARunJustOverItsLimitIsReportedAtItsEnd()
  await testAStepJustOverItsLimitIsReportedAtItsEnd()
  await testWhatALookReportedIsNotReportedAtItsEnd()
  await testAStepBesideOthersIsReportedWhileTheRunGoes()
  await testAStepStillGoingWhenItsRunEnds()
  await testAFailedStepIsInTheTrailOfItsOwnWarning()
  await testAHiddenRunIsNotJudgedAtAnEnd()
  await testASleepNoLookHasNoticedIsNoticedAtAnEnd()
  await testTimingCodeIsNotInTheCoreBundle()
  reportResults()
}

run()
