import { cleanLabels } from './logger'
import { messageOrNameWhenBlank } from '../shared/error'
import { SEVERITIES } from '../shared/severity'
import type { LogPayload, LogSeverity } from '../shared/types'

const MAX_NESTING = 1000
const NESTED_TOO_DEEPLY = '[nested too deeply]'
const GOOGLE_FIELD_PREFIX = 'logging.googleapis.com/'
const FIELDS_AN_ENTRY_CANNOT_SET = new Set([
  'severity',
  'message',
  'time',
  'timestamp',
  'timestampSeconds',
  'timestampNanos',
  'httpRequest',
  'serviceContext',
  'stack_trace',
  '@type',
  'eventTime',
  'ignoredFields',
])
const LABEL_THAT_NAMES_WHAT_WAS_LEFT_OUT = 'ignoredFields'

type Fields = Record<string, unknown>
type LeaveOut = (name: string, value: unknown) => void

/** An entry as a receiver writes it: every part of it is of the type its name says. */
export interface ReceivedEntry {
  message: string
  severity: LogSeverity
  labels: LogPayload['labels']
  jsonPayload: NonNullable<LogPayload['jsonPayload']>
  attachments?: Record<string, string>
  timestamp?: string
}

function isObject(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNestedTooDeeply(value: unknown): boolean {
  const unvisited: [unknown, number][] = [[value, 1]]
  while (unvisited.length > 0) {
    const [next, depth] = unvisited.pop()!
    if (typeof next !== 'object' || next === null) continue
    if (depth > MAX_NESTING) return true
    for (const inner of Object.values(next)) unvisited.push([inner, depth + 1])
  }
  return false
}

function readError(error: unknown, leaveOut: LeaveOut): unknown {
  if (error === null) return error
  if (!isObject(error)) return leaveOut('error', error)
  const { readableStack, ...sent } = error
  if (readableStack !== undefined) leaveOut('error.readableStack', readableStack)
  const { stack, ...withoutStack } = sent
  if (stack === undefined || stack === null || typeof stack === 'string') return sent
  leaveOut('error.stack', stack)
  return withoutStack
}

function readBreadcrumbs(breadcrumbs: unknown, leaveOut: LeaveOut): unknown {
  if (breadcrumbs === null) return breadcrumbs
  if (!Array.isArray(breadcrumbs)) return leaveOut('breadcrumbs', breadcrumbs)
  const notSteps = breadcrumbs.filter((step) => !isObject(step))
  if (notSteps.length === 0) return breadcrumbs
  leaveOut('breadcrumbs', notSteps)
  return breadcrumbs.filter(isObject)
}

function readJsonPayload(jsonPayload: unknown, leaveOut: LeaveOut): Fields {
  if (jsonPayload === undefined || jsonPayload === null) return {}
  if (!isObject(jsonPayload)) {
    leaveOut('jsonPayload', jsonPayload)
    return {}
  }
  const kept = Object.entries(jsonPayload).flatMap(([name, value]): [string, unknown][] => {
    if (FIELDS_AN_ENTRY_CANNOT_SET.has(name) || name.startsWith(GOOGLE_FIELD_PREFIX) || isNestedTooDeeply(value)) {
      leaveOut(name, value)
      return []
    }
    if (name === 'error') {
      const error = readError(value, leaveOut)
      return error === undefined ? [] : [[name, error]]
    }
    if (name === 'breadcrumbs') {
      const breadcrumbs = readBreadcrumbs(value, leaveOut)
      return breadcrumbs === undefined ? [] : [[name, breadcrumbs]]
    }
    return [[name, value]]
  })
  return Object.fromEntries(kept)
}

function readLabels(labels: unknown, leaveOut: LeaveOut): Record<string, string> {
  if (labels === undefined || labels === null) return {}
  if (!isObject(labels)) {
    leaveOut('labels', labels)
    return {}
  }
  const texts = Object.entries(labels).filter(([name, value]) => {
    const isText = typeof value !== 'object' || value === null
    const canBeSet = name !== LABEL_THAT_NAMES_WHAT_WAS_LEFT_OUT
    if (isText && canBeSet) return true
    leaveOut(`labels.${name}`, value)
    return false
  })
  return cleanLabels(Object.fromEntries(texts))
}

function readAttachments(attachments: unknown, leaveOut: LeaveOut): Record<string, string> | undefined {
  if (attachments === undefined || attachments === null) return undefined
  if (!isObject(attachments)) {
    leaveOut('attachments', attachments)
    return undefined
  }
  const files = Object.entries(attachments).filter((file): file is [string, string] => {
    if (typeof file[1] === 'string') return true
    leaveOut(`attachments.${file[0]}`, file[1])
    return false
  })
  return Object.fromEntries(files)
}

function readTimestamp(timestamp: unknown, leaveOut: LeaveOut): string | undefined {
  if (typeof timestamp === 'string') return timestamp
  if (timestamp !== undefined && timestamp !== null) leaveOut('timestamp', timestamp)
  return undefined
}

/**
 * Read what a sender called an entry. A damaged part, and a field that only fsl or Google may
 * set, is left out: `labels.ignoredFields` names it and `jsonPayload.ignoredFields` keeps its
 * value. `refused` says why nothing of the entry can be written.
 */
export function readReceivedEntry(data: unknown): ReceivedEntry | { refused: string } {
  if (!isObject(data)) return { refused: 'Missing message or severity' }
  const { message, severity } = data
  if (typeof message !== 'string' || !severity) return { refused: 'Missing message or severity' }
  if (!SEVERITIES.includes(severity as LogSeverity)) {
    return { refused: `Invalid severity: ${typeof severity === 'string' ? severity : 'not a text'}` }
  }

  const leftOut = new Map<string, unknown>()
  const leaveOut: LeaveOut = (name, value) => {
    leftOut.set(name, isNestedTooDeeply(value) ? NESTED_TOO_DEEPLY : value)
  }
  const labels = readLabels(data.labels, leaveOut)
  const jsonPayload = readJsonPayload(data.jsonPayload, leaveOut)
  const attachments = readAttachments(data.attachments, leaveOut)
  const timestamp = readTimestamp(data.timestamp, leaveOut)

  if (leftOut.size > 0) labels[LABEL_THAT_NAMES_WHAT_WAS_LEFT_OUT] = [...leftOut.keys()].sort().join(',')

  const errorName = (jsonPayload.error as { name?: unknown } | null | undefined)?.name

  return {
    message: messageOrNameWhenBlank(message, errorName, labels.errorType),
    severity: severity as LogSeverity,
    labels: labels as unknown as LogPayload['labels'],
    jsonPayload: leftOut.size > 0 ? { ...jsonPayload, ignoredFields: Object.fromEntries(leftOut) } : jsonPayload,
    attachments,
    timestamp,
  }
}
