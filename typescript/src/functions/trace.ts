import { ulid } from 'ulid'
import { getLogger } from './requestLogger'
import { TraceRun, traceMessage, traceLabels, traceContext, type TraceConfig } from '../shared/trace'

export type { TraceConfig, TraceLimits } from '../shared/trace'

export interface Trace {
  step<T>(name: string, fn: () => T | Promise<T>): Promise<T>
  /**
   * A step that begins in one place and ends in another. `step` is the usual form, because it
   * cannot be left open: the server judges only at an end, so a step that is never ended is
   * never reported as slow, and the run is still judged.
   */
  startStep(name: string): TraceStep
  end(): void
}

export interface TraceStep {
  /**
   * Ends the step and judges it, also after the run has ended. It takes no error: a server has
   * no trail to note one in. A second call does nothing.
   */
  end(): void
}

let config: TraceConfig = {}

/** Replaces every limit. Read when a run starts, so configure before the first one. */
export function configureTraces(newConfig: TraceConfig): void {
  config = newConfig
}

function now(): number {
  return Date.now()
}

/**
 * Judged only when a step finishes or the trace ends — no timer, since Cloud
 * Functions and Cloud Run can throttle the CPU once a response is sent (see
 * CLAUDE.md, "Traces report misbehaviour, nothing else"). Sent through the
 * request-scoped writer, so it carries that request's labels like any other entry.
 */
function report(run: TraceRun, found: ReturnType<TraceRun['check']>): void {
  if (!found) return
  run.markReported()
  getLogger().warning(traceMessage(run.name, found), traceLabels(run.name, run.run, found), traceContext(found))
}

function beginStep(run: TraceRun, name: string): () => void {
  if (run.isEnded) return () => {}
  run.startStep(name)
  return () => {
    const ms = run.endStep(name)
    if (ms !== undefined) report(run, run.checkFinishedStep(name, ms))
    report(run, run.check())
  }
}

function startRun(name: string): Trace {
  const run = new TraceRun(name, config[name], now, ulid())

  return {
    async step(stepName, fn) {
      const end = beginStep(run, stepName)
      try {
        return await fn()
      } finally {
        end()
      }
    },
    startStep(stepName) {
      const end = beginStep(run, stepName)
      let hasEnded = false
      return {
        end() {
          if (hasEnded) return
          hasEnded = true
          end()
        },
      }
    },
    end() {
      if (run.isEnded) return
      report(run, run.end())
    },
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
