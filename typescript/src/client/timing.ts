import { addBreadcrumb } from './breadcrumbs'
import { getLoggerIfInitialised } from './logger'
import { TraceRun, traceMessage, traceLabels, traceContext, type TraceConfig, type TraceReport } from '../shared/trace'

export type { TraceConfig, TraceLimits } from '../shared/trace'

function newPageLocalRunId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
}

/**
 * `@dasasian/firebase-structured-logger/client/timing` — its own entry point
 * (CLAUDE.md, "Optional client helpers are separate entry points"), so an app
 * that never imports it ships none of this. Touches no browser global at module
 * load — `performance`, `document` and the timers below are only read once a
 * trace actually starts.
 */
/**
 * One run of a trace sends one warning at most, the first time it is found over a limit: by the
 * look taken once a second at what is still going, or when a step or the run ends. A run during
 * which the page was hidden, or the device slept, is not judged.
 */
export interface Trace {
  /**
   * When `fn` throws or rejects, the trail gets a `state` breadcrumb `<name> failed` before the
   * caller sees the error, which is passed on unchanged. A thrown value named `AbortError` is a
   * cancelled call and adds nothing, as does a step called after the trace has ended.
   */
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>
  /**
   * A step that begins in one place and ends in another, such as a map that starts to load when it
   * appears and says in a callback that it is ready. `step` is the usual form, because it cannot be
   * left open: a step that is never ended goes on, and is reported once it passes its limit.
   */
  startStep(name: string): TraceStep
  end(): void
}

export interface TraceStep {
  /**
   * Ends the step. With an `error` it does what `step` does when its function throws: the
   * breadcrumb `<name> failed`, and nothing for an `AbortError`. `undefined` and `null` are no
   * error, so a callback can pass on what it got. A second call does nothing, and neither does a
   * call after the trace has ended.
   */
  end(error?: unknown): void
}

let config: TraceConfig = {}

/** Replaces every limit. Read when a run starts, so configure before the first one. */
export function configureTraces(newConfig: TraceConfig): void {
  config = newConfig
}

interface ActiveRun {
  run: TraceRun
  disqualified: boolean
  marks: string[]
  measures: string[]
}

const WATCHDOG_INTERVAL_MS = 1000
const LATE_THRESHOLD_MS = 5000

const activeRuns = new Set<ActiveRun>()
let watchdogId: ReturnType<typeof setInterval> | undefined
let visibilityWired = false
let tickCountedFrom: number | undefined

function now(): number {
  return performance.now()
}

function markName(run: TraceRun, step: string, kind: 'start' | 'end' | 'measure'): string {
  return `fsl:${run.name}:${run.run}:${step}:${kind}`
}

function disqualifyActiveRuns(): void {
  for (const active of activeRuns) active.disqualified = true
}

function onVisibilityChange(): void {
  if (document.visibilityState === 'hidden') disqualifyActiveRuns()
}

/** No-op outside a browser (Node, SSR) — nothing there can ever go hidden. */
function wireVisibility(): void {
  if (visibilityWired) return
  visibilityWired = true
  if (typeof document === 'undefined') return
  document.addEventListener('visibilitychange', onVisibilityChange)
}

function reportUnlessDisqualified(active: ActiveRun, report: TraceReport | undefined): void {
  if (!report || active.disqualified) return
  const { run } = active
  run.markReported()
  const logger = getLoggerIfInitialised()
  if (!logger) return console.warn(`[fsl] Slow trace "${run.name}" not logged: initLogger() has not run`)
  logger.warning(traceMessage(run.name, report), traceLabels(run.name, run.run, report), traceContext(report))
}

function disqualifyRunsIfTheTickIsOverdue(): void {
  const nowMs = Date.now()
  if (tickCountedFrom === undefined || nowMs - tickCountedFrom - WATCHDOG_INTERVAL_MS < LATE_THRESHOLD_MS) return
  tickCountedFrom = nowMs
  disqualifyActiveRuns()
}

function tick(): void {
  disqualifyRunsIfTheTickIsOverdue()
  tickCountedFrom = Date.now()
  for (const active of activeRuns) reportUnlessDisqualified(active, active.run.check())
}

function ensureWatchdog(): void {
  wireVisibility()
  if (watchdogId !== undefined) return
  tickCountedFrom = Date.now()
  watchdogId = setInterval(tick, WATCHDOG_INTERVAL_MS)
}

function stopWatchdogIfIdle(): void {
  if (activeRuns.size > 0 || watchdogId === undefined) return
  clearInterval(watchdogId)
  watchdogId = undefined
}

function isCancellation(thrown: unknown): boolean {
  return (thrown as { name?: unknown } | null | undefined)?.name === 'AbortError'
}

type FinishStep = (failure?: { thrown: unknown }) => void

function beginStep(run: TraceRun, active: ActiveRun, name: string): FinishStep {
  if (run.isEnded) return () => {}

  const startMark = markName(run, name, 'start')
  const endMark = markName(run, name, 'end')
  const measureName = markName(run, name, 'measure')
  active.marks.push(startMark, endMark)
  active.measures.push(measureName)

  performance.mark(startMark)
  run.startStep(name)
  return (failure) => {
    if (failure && !isCancellation(failure.thrown)) addBreadcrumb('state', `${name} failed`)
    if (run.isEnded) return
    const ms = run.endStep(name)
    performance.mark(endMark)
    performance.measure(measureName, startMark, endMark)
    disqualifyRunsIfTheTickIsOverdue()
    if (ms !== undefined) reportUnlessDisqualified(active, run.checkFinishedStep(name, ms))
  }
}

async function runStep<T>(run: TraceRun, active: ActiveRun, name: string, fn: () => T | Promise<T>): Promise<T> {
  const finish = beginStep(run, active, name)
  let result: T
  try {
    result = await fn()
  } catch (thrown) {
    finish({ thrown })
    throw thrown
  }
  finish()
  return result
}

function stepEndedByTheApp(run: TraceRun, active: ActiveRun, name: string): TraceStep {
  const finish = beginStep(run, active, name)
  let hasEnded = false
  return {
    end(error) {
      if (hasEnded || run.isEnded) return
      hasEnded = true
      finish(error === undefined || error === null ? undefined : { thrown: error })
    },
  }
}

function endRun(run: TraceRun, active: ActiveRun): void {
  if (run.isEnded) return
  disqualifyRunsIfTheTickIsOverdue()
  reportUnlessDisqualified(active, run.end())
  for (const mark of active.marks) performance.clearMarks(mark)
  for (const measure of active.measures) performance.clearMeasures(measure)
  activeRuns.delete(active)
  stopWatchdogIfIdle()
}

function startRun(name: string): Trace {
  const run = new TraceRun(name, config[name], now, newPageLocalRunId())
  const startsOutOfSight = typeof document !== 'undefined' && document.visibilityState === 'hidden'
  const active: ActiveRun = { run, disqualified: startsOutOfSight, marks: [], measures: [] }

  if (config[name]) {
    disqualifyRunsIfTheTickIsOverdue()
    activeRuns.add(active)
    ensureWatchdog()
  }

  return {
    step: (stepName, fn) => runStep(run, active, stepName, fn),
    startStep: (stepName) => stepEndedByTheApp(run, active, stepName),
    end: () => endRun(run, active),
  }
}

/** `startTrace(name)` returns the object; call `.end()` when the flow is over. */
export function startTrace(name: string): Trace {
  return startRun(name)
}

/** Runs `fn` with a trace object and ends the trace when `fn` settles, either way. */
export async function trace<T>(name: string, fn: (t: Trace) => T | Promise<T>): Promise<T> {
  const handle = startRun(name)
  try {
    return await fn(handle)
  } finally {
    handle.end()
  }
}
