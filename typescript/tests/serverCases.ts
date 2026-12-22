/**
 * The server cases (`server-cases/`, its README): each file is played through the real server
 * logger's public API, and every line it writes is compared with the file.
 *
 * Run: npx tsx tests/serverCases.ts
 */

import { AsyncLocalStorage } from 'async_hooks'
import fs from 'fs'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import { HttpsError, type CallableRequest, type FunctionsErrorCode } from 'firebase-functions/v2/https'
import { initLogger, withLogging, logError, logInfo, logWarn, logDebug } from '../src/functions/index.js'
import { runWithTrace, traceIdFromHeaders } from '../src/functions/traceContext.js'
import type { LogSeverity } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

type Labels = Record<string, string>
type Text = string | { repeat: string; times: number; then?: string }
interface RequestStep { do: 'request'; as: string; in?: string; functionName: string; userId?: string; labels?: Labels; headers?: Labels }
type HandlerStep =
  | { do: 'debug' | 'info' | 'warning'; in?: string; message: Text; labels?: Labels; context?: Record<string, unknown> }
  | { do: 'error'; in?: string; type: string; message: Text; cause?: string; labels?: Labels; context?: Record<string, unknown> }
  | { do: 'returns' | 'failsWithLoggedError' | 'failsWithInnerError'; in: string }
  | { do: 'refuses'; in: string; code: FunctionsErrorCode; status: number; message: string }
  | { do: 'fails'; in: string; type: string; message: string }

interface ExpectedLine {
  severity: string
  message: Text
  labels: Labels
  context?: Record<string, unknown>
  error?: { message: Text; cause?: string }
  trace?: string
  reportedAs?: { service: string; version?: string }
}

interface ServerCase {
  promise: string
  setup: { appId: string; minSeverity?: LogSeverity; project?: string }
  steps: (RequestStep | HandlerStep)[]
  lines: ExpectedLine[]
}

interface OpenRequest {
  play(step: HandlerStep): Promise<void>
  openInside(request: RequestStep): OpenRequest
  endedWith(): Error | undefined
  outcome: Promise<unknown>
}

const CASES = path.resolve(process.cwd(), '..', 'server-cases')
const CLOUD_RUN_CUTS_A_LINE_AT = 102_400
const LABELS = 'logging.googleapis.com/labels'
const TRACE = 'logging.googleapis.com/trace'
const CASE_FIELDS = ['promise', 'setup', 'steps', 'lines']
const SETUP_FIELDS = ['appId', 'minSeverity', 'project']
const EXPECTED_FIELDS = ['severity', 'message', 'labels', 'context', 'error', 'trace', 'reportedAs']
const WRITTEN_FIELDS = ['severity', 'message', LABELS, TRACE, 'stack_trace', 'serviceContext', 'error', 'context']
const STEP_FIELDS: Record<string, string[]> = {
  request: ['as', 'in', 'functionName', 'userId', 'labels', 'headers'],
  debug: ['in', 'message', 'labels', 'context'],
  info: ['in', 'message', 'labels', 'context'],
  warning: ['in', 'message', 'labels', 'context'],
  error: ['in', 'type', 'message', 'cause', 'labels', 'context'],
  returns: ['in'],
  refuses: ['in', 'code', 'status', 'message'],
  fails: ['in', 'type', 'message'],
  failsWithLoggedError: ['in'],
  failsWithInnerError: ['in'],
}
const ENDS_A_REQUEST = ['returns', 'refuses', 'fails', 'failsWithLoggedError', 'failsWithInnerError']

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run without FUNCTIONS_EMULATOR: the emulator prints lines in another form')
  process.exit(1)
}
delete process.env.GCLOUD_PROJECT

const textOf = (text: Text): string => (typeof text === 'string' ? text : text.repeat.repeat(text.times) + (text.then ?? ''))

function refuseUnknownFields(found: object, known: string[], where: string): void {
  const unknown = Object.keys(found).filter((field) => !known.includes(field))
  if (unknown.length > 0) throw new Error(`${where} has the unknown field ${unknown.join(', ')}`)
}

function checkCase(found: ServerCase): void {
  refuseUnknownFields(found, CASE_FIELDS, 'the case')
  refuseUnknownFields(found.setup, SETUP_FIELDS, 'setup')
  const open = new Map<string, string | undefined>()
  for (const step of found.steps) {
    const fields = STEP_FIELDS[step.do]
    if (!fields) throw new Error(`unknown step ${step.do}`)
    refuseUnknownFields(step, ['do', ...fields], step.do)
    if (step.in !== undefined && !open.has(step.in)) throw new Error(`${step.do} is in the request ${step.in}, which is not open`)
    if (step.do === 'request') open.set(step.as, step.in)
    if (!ENDS_A_REQUEST.includes(step.do)) continue
    const ending = (step as { in: string }).in
    if ([...open.values()].includes(ending)) throw new Error(`the request ${ending} ends while one inside it is open`)
    open.delete(ending)
  }
  if (open.size > 0) throw new Error(`the request ${[...open.keys()].join(', ')} never ends`)
  for (const line of found.lines) refuseUnknownFields(line, EXPECTED_FIELDS, 'a line')
}

function errorOfType(type: string, message: string, cause?: string): Error {
  const error = new Error(message, cause === undefined ? undefined : { cause })
  error.name = type
  return error
}

function log(step: HandlerStep): Error | undefined {
  if (step.do === 'debug') logDebug(textOf(step.message), step.labels, step.context)
  if (step.do === 'info') logInfo(textOf(step.message), step.labels, step.context)
  if (step.do === 'warning') logWarn(textOf(step.message), step.labels, step.context)
  if (step.do !== 'error') return undefined
  const error = errorOfType(step.type, textOf(step.message), step.cause)
  logError(error, step.labels, step.context)
  return error
}

function errorThatEnds(step: HandlerStep, lastLogged: Error | undefined, inner: Error | undefined): Error | undefined {
  if (step.do === 'failsWithLoggedError') return lastLogged
  if (step.do === 'failsWithInnerError') return inner
  if (step.do === 'fails') return errorOfType(step.type, step.message)
  if (step.do !== 'refuses') return undefined
  const refusal = new HttpsError(step.code, step.message)
  if (refusal.httpErrorCode.status !== step.status) throw new Error(`${step.code} is not ${step.status} on this platform`)
  return refusal
}

function openRequest(request: RequestStep): OpenRequest {
  let giveNext: (step: HandlerStep) => void = () => {}
  let nextStep = new Promise<HandlerStep>((resolve) => (giveNext = resolve))
  let thrown: Error | undefined
  let lastInside: OpenRequest | undefined
  let openInside: (inner: RequestStep) => OpenRequest

  const handler = withLogging(
    { functionName: request.functionName, labels: request.labels },
    async () => {
      let lastLogged: Error | undefined
      openInside = AsyncLocalStorage.bind((inner: RequestStep) => (lastInside = openRequest(inner)))
      for (;;) {
        const step = await nextStep
        nextStep = new Promise((resolve) => (giveNext = resolve))
        if (ENDS_A_REQUEST.includes(step.do)) {
          thrown = errorThatEnds(step, lastLogged, lastInside?.endedWith())
          if (thrown) throw thrown
          return
        }
        lastLogged = log(step) ?? lastLogged
      }
    },
  )
  const call = { data: {}, auth: request.userId && { uid: request.userId, token: {} } } as unknown as CallableRequest
  const outcome = runWithTrace(traceIdFromHeaders(request.headers ?? {}), () => handler(call)).then(
    () => { if (thrown) throw new Error('the error did not reach the caller') },
    (received) => { if (received !== thrown) throw received },
  )
  outcome.catch(() => {})
  return {
    outcome,
    openInside: (inner) => openInside(inner),
    endedWith: () => thrown,
    async play(step) {
      giveNext(step)
      await new Promise((resolve) => setImmediate(resolve))
    },
  }
}

async function writtenWhile(run: () => Promise<void>): Promise<string[]> {
  const written: string[] = []
  const streams = [process.stdout, process.stderr]
  const originals = streams.map((stream) => stream.write)
  for (const stream of streams) stream.write = ((chunk: string) => { written.push(String(chunk)); return true }) as typeof stream.write
  try {
    await run()
  } finally {
    streams.forEach((stream, i) => { stream.write = originals[i] })
  }
  return written.filter((write) => !write.startsWith('[fsl]')).map((write) => write.trimEnd())
}

async function play(found: ServerCase): Promise<void> {
  const requests = new Map<string, OpenRequest>()
  for (const step of found.steps) {
    if (step.do === 'request') requests.set(step.as, step.in === undefined ? openRequest(step) : requests.get(step.in)!.openInside(step))
    else if (step.in === undefined) log(step)
    else await requests.get(step.in)!.play(step)
  }
  await Promise.all([...requests.values()].map((request) => request.outcome))
}

function comparable(expected: ExpectedLine): Record<string, unknown> {
  const { error } = expected
  return { ...expected, message: textOf(expected.message), ...(error ? { error: { ...error, message: textOf(error.message) } } : {}) }
}

function asExpectedLine(written: Record<string, unknown>, expected: ExpectedLine | undefined): Record<string, unknown> {
  refuseUnknownFields(written, WRITTEN_FIELDS, 'a written line')
  const { logId: _logId, ...labels } = written[LABELS] as Labels
  if (labels.errorType !== undefined) {
    if (expected?.labels.errorType === undefined) delete labels.errorType
    else labels.errorType = labels.errorType.split('.').pop()!
  }
  const error = written.error as { message: string; cause?: string } | undefined
  if ((written.serviceContext === undefined) !== (written.stack_trace === undefined)) throw new Error('a stack_trace and a serviceContext go together')
  return {
    severity: written.severity,
    message: written.message,
    labels,
    ...(written.context !== undefined ? { context: written.context } : {}),
    ...(error ? { error: { message: error.message, ...(error.cause !== undefined ? { cause: error.cause } : {}) } } : {}),
    ...(written[TRACE] !== undefined ? { trace: written[TRACE] } : {}),
    ...(written.serviceContext !== undefined ? { reportedAs: written.serviceContext } : {}),
  }
}

function endsWithoutAListedType(found: ServerCase, line: Record<string, unknown>): boolean {
  return found.steps.some((step) => step.do === 'refuses' && step.message === line.message)
}

function compare(found: ServerCase, raw: string[]): void {
  const lines = raw.map((text) => {
    if (Buffer.byteLength(text) >= CLOUD_RUN_CUTS_A_LINE_AT) throw new Error('a line is longer than Cloud Run takes')
    return JSON.parse(text) as Record<string, unknown>
  })
  const logIds = lines.map((line) => (line[LABELS] as Labels).logId)
  if (logIds.some((id) => !id) || new Set(logIds).size !== logIds.length) throw new Error('every line needs a logId of its own')
  for (const [i, line] of lines.entries()) {
    const hasType = (line[LABELS] as Labels).errorType !== undefined
    const isRefusal = endsWithoutAListedType(found, line)
    if (isRefusal && !hasType) throw new Error(`line ${i + 1} has no errorType`)
    if (!isRefusal && hasType && found.lines[i]?.labels.errorType === undefined) throw new Error(`line ${i + 1} has an errorType the case does not list`)
  }
  const written = lines.map((line, i) => asExpectedLine(line, found.lines[i]))
  const expected = found.lines.map(comparable)
  if (!isDeepStrictEqual(written, expected)) {
    throw new Error(`\n    written:  ${JSON.stringify(written).replace(/x{20,}/g, (run) => `x*${run.length}`).slice(0, 1500)}\n    expected: ${JSON.stringify(expected).replace(/x{20,}/g, (run) => `x*${run.length}`).slice(0, 1500)}`)
  }
}

async function main(): Promise<void> {
  const files = fs.readdirSync(CASES).filter((name) => name.endsWith('.json')).sort()
  assert('there are server cases to play', files.length > 0)
  for (const file of files) {
    try {
      const found = JSON.parse(fs.readFileSync(path.join(CASES, file), 'utf-8')) as ServerCase
      checkCase(found)
      if (found.setup.project) process.env.GOOGLE_CLOUD_PROJECT = found.setup.project
      else delete process.env.GOOGLE_CLOUD_PROJECT
      initLogger({ appId: found.setup.appId, minSeverity: found.setup.minSeverity })
      compare(found, await writtenWhile(() => play(found)))
      assert(`${file}: ${found.promise}`, true)
    } catch (failure) {
      assert(file, false, failure instanceof Error ? failure.message : String(failure))
    }
  }
  reportResults()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
