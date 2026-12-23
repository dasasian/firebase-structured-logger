import type { DroppedEntryCounts } from '../shared/types'

const STORAGE_KEY = 'fsl_dropped_entries'
const UNFINISHED_REPORT_IS_TAKEN_OVER_AFTER_MS = 5 * 60_000

export type DropReason = keyof DroppedEntryCounts

interface DroppedRecord extends DroppedEntryCounts {
  lastAnswer?: string
  /** Set while one tab sends the report, so that no other tab sends it too. */
  reportStartedAt?: number
}

export interface DroppedReport {
  counts: DroppedEntryCounts
  lastAnswer?: string
}

let recordWhenLocalStorageFails: { record: DroppedRecord | undefined } | undefined
let hasWarnedOfADrop = false

function load(): DroppedRecord | undefined {
  if (recordWhenLocalStorageFails) return recordWhenLocalStorageFails.record
  let stored: string | null
  try {
    stored = localStorage.getItem(STORAGE_KEY)
  } catch {
    recordWhenLocalStorageFails = { record: undefined }
    return undefined
  }
  try {
    return (JSON.parse(stored ?? 'null') as DroppedRecord | null) ?? undefined
  } catch {
    return undefined
  }
}

function store(record: DroppedRecord | undefined): void {
  if (recordWhenLocalStorageFails) {
    recordWhenLocalStorageFails.record = record
    return
  }
  try {
    if (record) localStorage.setItem(STORAGE_KEY, JSON.stringify(record))
    else localStorage.removeItem(STORAGE_KEY)
  } catch {
    recordWhenLocalStorageFails = { record }
  }
}

/** `answer` is the last one the dropped entry got, if it was ever sent. */
export function countDroppedEntry(reason: DropReason, answer: string | undefined): void {
  const record = load() ?? { refused: 0, expired: 0, noRoom: 0 }
  store({ ...record, [reason]: record[reason] + 1, ...(answer ? { lastAnswer: answer } : {}) })
  if (hasWarnedOfADrop) return
  hasWarnedOfADrop = true
  console.warn(
    `[fsl] Dropped a log entry that was not sent (${reason}${answer ? `: ${answer}` : ''}). ` +
      'The count is sent after the next send that succeeds.',
  )
}

/**
 * The counts to report, or `undefined` when there are none or another tab is reporting them.
 * The caller must give the result to `finishDroppedReport`.
 */
export function startDroppedReport(): DroppedReport | undefined {
  const record = load()
  if (!record) return undefined
  const sinceAnotherStarted = Date.now() - (record.reportStartedAt ?? -Infinity)
  if (sinceAnotherStarted >= 0 && sinceAnotherStarted < UNFINISHED_REPORT_IS_TAKEN_OVER_AFTER_MS) return undefined
  store({ ...record, reportStartedAt: Date.now() })
  const { refused, expired, noRoom, lastAnswer } = record
  return { counts: { refused, expired, noRoom }, lastAnswer }
}

/** With `keepTheCounts` false they are done with, whether the report arrived or was refused. */
export function finishDroppedReport(report: DroppedReport, keepTheCounts: boolean): void {
  const record = load()
  if (!record) return
  const { reportStartedAt, ...unreported } = record
  if (!keepTheCounts) {
    for (const reason of Object.keys(report.counts) as DropReason[]) {
      unreported[reason] = Math.max(0, unreported[reason] - report.counts[reason])
    }
  }
  store(unreported.refused + unreported.expired + unreported.noRoom > 0 ? unreported : undefined)
}

export function forgetDroppedCounts(): void {
  if (load()) store(undefined)
}

/** For `resetSession()`: no counts, and the next drop warns again. */
export function resetDroppedEntries(): void {
  recordWhenLocalStorageFails = undefined
  hasWarnedOfADrop = false
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    return
  }
}
