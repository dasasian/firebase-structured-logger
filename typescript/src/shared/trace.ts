/**
 * The pure bookkeeping behind `/client/timing` and `/functions`' `trace`/`startTrace` —
 * which steps are finished (with their ms) and which are still running, checked
 * against configured limits through an injected monotonic clock so tests never wait
 * for real time. The two entry points differ only in how often they call `check()`
 * (a watchdog tick in the browser, a step/trace boundary on the server, per
 * CLAUDE.md "Traces report misbehaviour, nothing else") and in what they do with
 * the `TraceReport` it returns.
 */
export interface TraceLimits {
  warnAfterMs?: number
  steps?: Record<string, number>
}

/** `configureTraces({ name: { warnAfterMs?, steps? } })`. */
export type TraceConfig = Record<string, TraceLimits>

export interface TraceReport {
  slow: 'trace' | 'step'
  step?: string
  elapsedMs: number
  limitMs: number
  steps: Record<string, number>
  waiting: string[]
  stillGoing: boolean
}

export class TraceRun {
  readonly run: string
  private readonly startedAt: number
  private readonly finishedSteps: Record<string, number> = {}
  private readonly runningSteps = new Map<string, number>()
  private reported = false
  private ended = false

  constructor(
    readonly name: string,
    private readonly limits: TraceLimits | undefined,
    private readonly clock: () => number,
    runId: string,
  ) {
    this.run = runId
    this.startedAt = clock()
  }

  get isEnded(): boolean {
    return this.ended
  }

  get hasReported(): boolean {
    return this.reported
  }

  startStep(name: string): void {
    if (this.ended) return
    this.runningSteps.set(name, this.clock())
  }

  endStep(name: string): number | undefined {
    const startedAt = this.runningSteps.get(name)
    if (startedAt === undefined) return undefined
    this.runningSteps.delete(name)
    const ms = this.clock() - startedAt
    this.finishedSteps[name] = ms
    return ms
  }

  /** Ends the run and returns the first limit crossed at its end, judged as `check()` judges. */
  end(): TraceReport | undefined {
    this.ended = true
    return this.checkRunLimit(false) ?? this.checkRunningSteps()
  }

  /**
   * The first limit crossed right now, or undefined. The run's own limit is judged only until
   * `end()`. Does not itself mark the run as reported — callers do that only once they have
   * actually sent it.
   */
  check(): TraceReport | undefined {
    const ofRun = this.ended ? undefined : this.checkRunLimit(true)
    return ofRun ?? this.checkRunningSteps()
  }

  private checkRunLimit(stillGoing: boolean): TraceReport | undefined {
    if (this.reported) return undefined
    const limitMs = this.limits?.warnAfterMs
    const elapsedMs = this.clock() - this.startedAt
    if (limitMs === undefined || elapsedMs < limitMs) return undefined
    return {
      slow: 'trace',
      elapsedMs,
      limitMs,
      steps: { ...this.finishedSteps },
      waiting: [...this.runningSteps.keys()],
      stillGoing,
    }
  }

  private checkRunningSteps(): TraceReport | undefined {
    if (this.reported) return undefined
    for (const [stepName, startedAt] of this.runningSteps) {
      const limitMs = this.limits?.steps?.[stepName]
      if (limitMs === undefined) continue
      const stepElapsedMs = this.clock() - startedAt
      if (stepElapsedMs >= limitMs) {
        return {
          slow: 'step',
          step: stepName,
          elapsedMs: stepElapsedMs,
          limitMs,
          steps: { ...this.finishedSteps },
          waiting: [...this.runningSteps.keys()],
          stillGoing: true,
        }
      }
    }
    return undefined
  }

  /**
   * The server's counterpart to `check()`'s step loop: a step that has already
   * been moved into `finishedSteps` (so `endStep` has already run for it) is no
   * longer in `runningSteps` for `check()` to see, yet the instant it finished
   * is the only one the server — with no timer — gets to judge it against its
   * own limit. `ms` is the duration `endStep` just returned for it.
   */
  checkFinishedStep(name: string, ms: number): TraceReport | undefined {
    if (this.reported || !this.limits) return undefined
    const limitMs = this.limits.steps?.[name]
    if (limitMs === undefined || ms < limitMs) return undefined
    return {
      slow: 'step',
      step: name,
      elapsedMs: ms,
      limitMs,
      steps: { ...this.finishedSteps },
      waiting: [...this.runningSteps.keys()],
      stillGoing: false,
    }
  }

  markReported(): void {
    this.reported = true
  }
}

/**
 * The message of a slow-trace entry, e.g. `"app_boot slow: products passed 3000 ms"`. It ends
 * in `, still waiting` when the step or run that passed its limit has not finished.
 */
export function traceMessage(name: string, report: TraceReport): string {
  const subject = report.slow === 'step' ? `${report.step} ` : ''
  const still = report.stillGoing ? ', still waiting' : ''
  return `${name} slow: ${subject}passed ${report.limitMs} ms${still}`
}

export function traceLabels(name: string, run: string, report: TraceReport): Record<string, string> {
  const labels: Record<string, string> = { trace: name, run, slow: report.slow }
  if (report.step !== undefined) labels.step = report.step
  return labels
}

export function traceContext(report: TraceReport): Record<string, unknown> {
  return {
    timing: {
      elapsedMs: report.elapsedMs,
      limitMs: report.limitMs,
      steps: report.steps,
      waiting: report.waiting,
    },
  }
}
