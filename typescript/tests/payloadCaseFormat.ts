/**
 * The shape of a shared case, as `payload-cases/README.md` describes it, and the check that a
 * file holds nothing else. A field or step added to the format is added here and there together.
 */

import type { LogPayload } from '../src/shared/types.js'

type Labels = Record<string, string>

/** The clock's reading when a session starts; a case counts from it. */
export const SESSION_START = Date.UTC(2030, 0, 1)

export type Step = { atSeconds: number } & (
  | { do: 'screen'; name: string; route?: string; ids?: Labels }
  | { do: 'openView' | 'closeView' | 'action'; name: string }
  | { do: 'setUser'; id: string; labels?: Labels }
  | { do: 'setLabels'; labels: Record<string, string | null> }
  | { do: 'clearUser' | 'offline' | 'online' | 'background' | 'foreground' | 'wait' }
  | { do: 'error'; type: string; message: string; labels?: Labels; times?: number }
  | { do: 'warning'; message: string; labels?: Labels; times?: number }
  | { do: 'feedback'; text: string; labels?: Labels; placeLabels?: string; files?: string[]; times?: number }
  | { do: 'takePlaceLabels'; as: string }
  | { do: 'step'; name: string; outcome: 'succeeds' | 'fails' | 'cancelled'; startStep?: boolean }
  | { do: 'sends'; work: boolean; refusal?: Refusal }
  | { do: 'restart'; releaseId?: string }
)

export type Refusal = 'entry' | 'files'

export interface ExpectedReport {
  refused: number
  expired: number
  noRoom: number
  lastAnswer?: string
}

export interface ExpectedBreadcrumb {
  type: string
  name: string
  atSeconds: number
  data?: Record<string, unknown>
}

export interface ExpectedEntry {
  severity: string
  message: string
  labels: Record<string, string | number>
  breadcrumbs?: ExpectedBreadcrumb[]
  carriesError?: boolean
  timeSeconds?: number
  repeat?: { count: number; firstSeen: number; lastSeen: number }
  refusedFirst?: boolean
  report?: ExpectedReport
  times?: number
}

export interface PayloadCase {
  promise: string
  setup: { appId: string; releaseId: string }
  steps: Step[]
  entries: ExpectedEntry[]
}

export interface Launch {
  appId: string
  releaseId: string
  startSeconds: number
  steps: Step[]
  sendsWork: boolean
  refusal?: Refusal
  storage: Record<string, string>
}

export interface LaunchResult {
  delivered: LogPayload[]
  refused: LogPayload[]
  storage: Record<string, string>
  sendsWork: boolean
  refusal?: Refusal
  /** The `clientEntryId` of each entry the log function refused for good or as too large. */
  refusedForGood: string[]
}

export const PLATFORM_LABELS = ['platform', 'browser', 'routeSource', 'deviceModel', 'deviceKind', 'osVersion']
export const ID_LABELS = ['repeatKey', 'repeatOf']
export const TIME_LABELS = ['firstSeen', 'lastSeen']

type Check = (value: unknown) => boolean
type Fields = Record<string, { check: Check; optional?: boolean }>

const isText: Check = (value) => typeof value === 'string' && value !== ''
const isSeconds: Check = (value) => typeof value === 'number' && value >= 0
const isCount: Check = (value) => Number.isInteger(value) && (value as number) > 0
const isFlag: Check = (value) => typeof value === 'boolean'
const isObject: Check = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)
const isList: Check = (value) => Array.isArray(value)
const isTextList: Check = (value) => Array.isArray(value) && value.length > 0 && value.every(isText)
const isNumberOfEntries: Check = (value) => Number.isInteger(value) && (value as number) >= 0
const isRefusal: Check = (value) => value === 'entry' || value === 'files'
const isTextMap: Check = (value) => isObject(value) && Object.values(value as object).every((item) => typeof item === 'string')
const isTextOrNullMap: Check = (value) => isObject(value) && Object.values(value as object).every((item) => item === null || typeof item === 'string')
const isOutcome: Check = (value) => value === 'succeeds' || value === 'fails' || value === 'cancelled'

const need = (check: Check) => ({ check })
const may = (check: Check) => ({ check, optional: true })

const STEP_FIELDS: Record<Step['do'], Fields> = {
  screen: { name: need(isText), route: may(isText), ids: may(isTextMap) },
  openView: { name: need(isText) },
  closeView: { name: need(isText) },
  action: { name: need(isText) },
  setUser: { id: need(isText), labels: may(isTextMap) },
  setLabels: { labels: need(isTextOrNullMap) },
  clearUser: {},
  error: { type: need(isText), message: need(isText), labels: may(isTextMap), times: may(isCount) },
  warning: { message: need(isText), labels: may(isTextMap), times: may(isCount) },
  feedback: { text: need(isText), labels: may(isTextMap), placeLabels: may(isText), files: may(isTextList), times: may(isCount) },
  takePlaceLabels: { as: need(isText) },
  step: { name: need(isText), outcome: need(isOutcome), startStep: may(isFlag) },
  offline: {},
  online: {},
  background: {},
  foreground: {},
  wait: {},
  sends: { work: need(isFlag), refusal: may(isRefusal) },
  restart: { releaseId: may(isText) },
}

const CASE_FIELDS: Fields = { promise: need(isText), setup: need(isObject), steps: need(isList), entries: need(isList) }
const SETUP_FIELDS: Fields = { appId: need(isText), releaseId: need(isText) }
const ENTRY_FIELDS: Fields = {
  severity: need(isText),
  message: need(isText),
  labels: need(isObject),
  breadcrumbs: may(isList),
  carriesError: may(isFlag),
  timeSeconds: may(isSeconds),
  repeat: may(isObject),
  refusedFirst: may(isFlag),
  report: may(isObject),
  times: may(isCount),
}
const BREADCRUMB_FIELDS: Fields = { type: need(isText), name: need(isText), atSeconds: need(isSeconds), data: may(isObject) }
const REPEAT_FIELDS: Fields = { count: need(isCount), firstSeen: need(isSeconds), lastSeen: need(isSeconds) }
const REPORT_FIELDS: Fields = {
  refused: need(isNumberOfEntries),
  expired: need(isNumberOfEntries),
  noRoom: need(isNumberOfEntries),
  lastAnswer: may(isText),
}

function checkFields(value: unknown, fields: Fields, where: string): void {
  if (!isObject(value)) throw new Error(`${where} is not an object`)
  const object = value as Record<string, unknown>
  for (const key of Object.keys(object)) {
    if (!Object.hasOwn(fields, key)) throw new Error(`${where} has an unknown field "${key}"`)
  }
  for (const [key, { check, optional }] of Object.entries(fields)) {
    if (object[key] === undefined && optional) continue
    if (!check(object[key])) throw new Error(`${where} has a missing or wrong field "${key}"`)
  }
}

function checkStep(step: unknown, where: string): void {
  const name = (step as { do?: unknown } | null)?.do
  if (typeof name !== 'string' || !Object.hasOwn(STEP_FIELDS, name)) {
    throw new Error(`${where} has an unknown step ${JSON.stringify(name)}`)
  }
  checkFields(step, { atSeconds: need(isSeconds), do: need(isText), ...STEP_FIELDS[name as Step['do']] }, `${where} (${name})`)
}

function checkExpectedLabels(labels: Record<string, unknown>, where: string): void {
  for (const [key, value] of Object.entries(labels)) {
    if (PLATFORM_LABELS.includes(key) || key === 'clientEntryId') {
      throw new Error(`${where} names the label "${key}", which a case does not hold`)
    }
    const right = TIME_LABELS.includes(key) ? isSeconds(value) : typeof value === 'string'
    if (!right) throw new Error(`${where} has a wrong value for the label "${key}"`)
  }
}

/** Throws, saying where, if `value` is not a case: an unknown step or field included. */
export function checkCase(value: unknown): PayloadCase {
  checkFields(value, CASE_FIELDS, 'the case')
  const found = value as PayloadCase
  checkFields(found.setup, SETUP_FIELDS, 'setup')
  if (found.steps.length === 0) throw new Error('the case has no steps')
  found.steps.forEach((step, index) => {
    checkStep(step, `step ${index + 1}`)
    if (index > 0 && step.atSeconds < found.steps[index - 1].atSeconds) throw new Error(`step ${index + 1} goes back in time`)
  })
  found.entries.forEach((entry, index) => {
    const where = `expected entry ${index + 1}`
    checkFields(entry, ENTRY_FIELDS, where)
    checkExpectedLabels(entry.labels, where)
    entry.breadcrumbs?.forEach((crumb) => checkFields(crumb, BREADCRUMB_FIELDS, `${where}, a breadcrumb`))
    if (entry.repeat) checkFields(entry.repeat, REPEAT_FIELDS, `${where}, repeat`)
    if (entry.report) checkFields(entry.report, REPORT_FIELDS, `${where}, report`)
  })
  return found
}
