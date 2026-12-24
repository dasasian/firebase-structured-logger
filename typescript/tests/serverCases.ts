/**
 * The server cases (`server-cases/`, its README): each file is played through the real server
 * logger's public API, and every line it writes is compared with the file. Those in
 * `receiver/` send entries to `createHttpLogHandler` over a real socket, with Storage
 * replaced by a map, which holds what a case stores.
 *
 * Run: npx tsx tests/serverCases.ts
 */

import { AsyncLocalStorage } from 'async_hooks'
import fs from 'fs'
import http from 'http'
import type { AddressInfo } from 'net'
import path from 'path'
import { isDeepStrictEqual } from 'util'
import { File } from '@google-cloud/storage'
import { initializeApp } from 'firebase-admin/app'
import { HttpsError, type CallableRequest, type FunctionsErrorCode } from 'firebase-functions/v2/https'
import {
  initLogger,
  withLogging,
  logError,
  logInfo,
  logWarn,
  logDebug,
  configureAttachments,
  createHttpLogHandler,
  configureTraces,
  startTrace,
  type Trace,
  type TraceConfig,
} from '../src/functions/index.js'
import { clearSourceMapCache, resetAttachmentConfig, resetSourceMapWarnings } from '../src/functions/sourceMapCache.js'
import { runWithTrace, traceIdFromHeaders } from '../src/functions/traceContext.js'
import type { LogSeverity } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

type Labels = Record<string, string>
type Text = string | { repeat: string; times: number; then?: string }
interface RequestStep { do: 'request'; as: string; in?: string; functionName: string; userId?: string; labels?: Labels; headers?: Labels; web?: boolean }
type HandlerStep =
  | { do: 'debug' | 'info' | 'warning'; in?: string; message: Text; labels?: Labels; context?: Record<string, unknown> }
  | { do: 'error'; in?: string; type: string; message: Text; cause?: string; labels?: Labels; context?: Record<string, unknown> }
  | { do: 'returns' | 'failsWithLoggedError' | 'failsWithInnerError'; in: string }
  | { do: 'refuses'; in: string; code: FunctionsErrorCode; status: number; message: string }
  | { do: 'fails'; in: string; type: string; message: string }
type TraceStep =
  | { do: 'trace'; in?: string; as: string; name: string }
  | { do: 'step'; in?: string; trace: string; name: string; takes: number; type?: string; message?: string; goesOn?: boolean; startStep?: boolean }
  | { do: 'wait'; in?: string; ms: number }
  | { do: 'end'; in?: string; trace: string }
type ReceiverStep =
  | { do: 'receive'; entry?: unknown; body?: Text; headers?: Labels; authorized?: boolean; answer: number }
  | { do: 'preflight'; asks: string; authorized?: boolean; answer: number }
type Step = RequestStep | HandlerStep | TraceStep | ReceiverStep

interface ExpectedFile {
  line: number
  name: string
  text?: string
  fields?: Record<string, unknown>
}

interface ExpectedLine {
  severity: string
  message: Text
  labels: Labels
  context?: Record<string, unknown>
  error?: { message: Text; cause?: string; stack?: string; nativeStack?: string; readableStack?: string }
  trace?: string
  reportedAs?: { service: string; version?: string }
  fields?: Record<string, unknown>
}

interface ServerCase {
  promise: string
  setup: { appId: string; labels?: Labels; minSeverity?: LogSeverity; project?: string; saves?: 'fail'; traces?: TraceConfig }
  stored?: Record<string, unknown>
  steps: Step[]
  lines: ExpectedLine[]
  files?: ExpectedFile[]
}

interface OpenRequest {
  play(step: HandlerStep | TraceStep): Promise<void>
  openInside(request: RequestStep): OpenRequest
  endedWith(): Error | undefined
  outcome: Promise<unknown>
}

const CASES = path.resolve(process.cwd(), '..', 'server-cases')
const CLOUD_RUN_CUTS_A_LINE_AT = 102_400
const LABELS = 'logging.googleapis.com/labels'
const TRACE = 'logging.googleapis.com/trace'
const CASE_FIELDS = ['promise', 'setup', 'stored', 'steps', 'lines', 'files']
const SETUP_FIELDS = ['appId', 'labels', 'minSeverity', 'project', 'saves', 'traces']
const LIMIT_FIELDS = ['warnAfterMs', 'steps']
const TRACE_STEPS = ['trace', 'step', 'wait', 'end']
const EXPECTED_FIELDS = ['severity', 'message', 'labels', 'context', 'error', 'trace', 'reportedAs', 'fields']
const FILE_FIELDS = ['line', 'name', 'text', 'fields']
const ERROR_FIELDS = ['message', 'cause', 'stack', 'nativeStack', 'readableStack']
const WRITTEN_FIELDS = ['severity', 'message', LABELS, TRACE, 'stack_trace', 'serviceContext', 'error', 'context']
const STEP_FIELDS: Record<string, string[]> = {
  request: ['as', 'in', 'functionName', 'userId', 'labels', 'headers', 'web'],
  debug: ['in', 'message', 'labels', 'context'],
  info: ['in', 'message', 'labels', 'context'],
  warning: ['in', 'message', 'labels', 'context'],
  error: ['in', 'type', 'message', 'cause', 'labels', 'context'],
  returns: ['in'],
  refuses: ['in', 'code', 'status', 'message'],
  fails: ['in', 'type', 'message'],
  failsWithLoggedError: ['in'],
  failsWithInnerError: ['in'],
  trace: ['in', 'as', 'name'],
  step: ['in', 'trace', 'name', 'takes', 'type', 'message', 'goesOn', 'startStep'],
  wait: ['in', 'ms'],
  end: ['in', 'trace'],
  receive: ['entry', 'body', 'headers', 'authorized', 'answer'],
  preflight: ['asks', 'authorized', 'answer'],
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

function expandRepeats(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(expandRepeats)
  if (typeof value !== 'object' || value === null) return value
  if ('repeat' in value && 'times' in value) return textOf(value as Text)
  return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, expandRepeats(inner)]))
}

function checkCase(found: ServerCase): void {
  refuseUnknownFields(found, CASE_FIELDS, 'the case')
  refuseUnknownFields(found.setup, SETUP_FIELDS, 'setup')
  for (const [name, limits] of Object.entries(found.setup.traces ?? {})) refuseUnknownFields(limits, LIMIT_FIELDS, `the limits of ${name}`)
  const open = new Map<string, string | undefined>()
  const traces = new Set<string>()
  const unended = new Set<string>()
  for (const step of found.steps) {
    const fields = STEP_FIELDS[step.do]
    if (!fields) throw new Error(`unknown step ${step.do}`)
    refuseUnknownFields(step, ['do', ...fields], step.do)
    if (step.do === 'step' && step.startStep && step.type !== undefined) throw new Error('a step begun with startStep ends with no error on a server')
    if (step.do === 'receive' || step.do === 'preflight') continue
    if (step.in !== undefined && !open.has(step.in)) throw new Error(`${step.do} is in the request ${step.in}, which is not open`)
    if (step.do === 'request') open.set(step.as, step.in)
    if (step.do === 'trace') {
      traces.add(step.as)
      unended.add(step.as)
    }
    if ((step.do === 'step' || step.do === 'end') && !traces.has(step.trace)) throw new Error(`${step.do} is of the trace ${step.trace}, which never started`)
    if (step.do === 'end') unended.delete(step.trace)
    if (!ENDS_A_REQUEST.includes(step.do)) continue
    const ending = (step as { in: string }).in
    if ([...open.values()].includes(ending)) throw new Error(`the request ${ending} ends while one inside it is open`)
    open.delete(ending)
  }
  if (open.size > 0) throw new Error(`the request ${[...open.keys()].join(', ')} never ends`)
  if (unended.size > 0) throw new Error(`the trace ${[...unended].join(', ')} never ends`)
  if (found.stored && !found.files) throw new Error('stored needs a bucket, which files gives')
  for (const line of found.lines) {
    refuseUnknownFields(line, EXPECTED_FIELDS, 'a line')
    if (line.error) refuseUnknownFields(line.error, ERROR_FIELDS, 'the error of a line')
  }
  for (const file of found.files ?? []) refuseUnknownFields(file, FILE_FIELDS, 'a file')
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

function errorThatEnds(step: HandlerStep, lastLogged: Error | undefined, inner: Error | undefined, web: boolean): Error | undefined {
  if (step.do === 'failsWithLoggedError') return lastLogged
  if (step.do === 'failsWithInnerError') return inner
  if (step.do === 'fails') return errorOfType(step.type, step.message)
  if (step.do !== 'refuses') return undefined
  if (web) return Object.assign(new Error(step.message), { code: step.code, status: step.status, expose: true })
  const refusal = new HttpsError(step.code, step.message)
  if (refusal.httpErrorCode.status !== step.status) throw new Error(`${step.code} is not ${step.status} on this platform`)
  return refusal
}

const startedTraces = new Map<string, Trace>()
const stepsGoingOn: Promise<void>[] = []

async function takeAtLeast(ms: number): Promise<void> {
  const until = Date.now() + ms
  do await new Promise((resolve) => setTimeout(resolve, until - Date.now()))
  while (Date.now() < until)
}

async function runStep(step: TraceStep & { do: 'step' }): Promise<void> {
  const failure = step.type === undefined ? undefined : errorOfType(step.type, step.message!)
  if (step.startStep) {
    const started = startedTraces.get(step.trace)!.startStep(step.name)
    await takeAtLeast(step.takes)
    started.end()
    return
  }
  const result = {}
  const [outcome] = await Promise.allSettled([
    startedTraces.get(step.trace)!.step(step.name, async () => {
      await takeAtLeast(step.takes)
      if (failure) throw failure
      return result
    }),
  ])
  const received = outcome.status === 'fulfilled' ? outcome.value : outcome.reason
  if (received !== (failure ?? result)) throw new Error(`the step ${step.name} did not give the caller its own ${failure ? 'error' : 'result'}`)
}

async function playTrace(step: TraceStep): Promise<void> {
  if (step.do === 'trace') startedTraces.set(step.as, startTrace(step.name))
  if (step.do === 'step' && !step.goesOn) await runStep(step)
  if (step.do === 'step' && step.goesOn) {
    const going = runStep(step)
    going.catch(() => {})
    stepsGoingOn.push(going)
  }
  if (step.do === 'wait') await takeAtLeast(step.ms)
  if (step.do === 'end') startedTraces.get(step.trace)!.end()
}

const isTraceStep = (step: Step): step is TraceStep => TRACE_STEPS.includes(step.do)

function openRequest(request: RequestStep): OpenRequest {
  let giveNext: (step: HandlerStep | TraceStep) => void = () => {}
  let nextStep = new Promise<HandlerStep | TraceStep>((resolve) => (giveNext = resolve))
  let tracePlayed: (played: Promise<void>) => void = () => {}
  let thrown: Error | undefined
  let lastInside: OpenRequest | undefined
  let openInside: (inner: RequestStep) => OpenRequest

  const handle = async () => {
      let lastLogged: Error | undefined
      openInside = AsyncLocalStorage.bind((inner: RequestStep) => (lastInside = openRequest(inner)))
      for (;;) {
        const step = await nextStep
        nextStep = new Promise((resolve) => (giveNext = resolve))
        if (isTraceStep(step)) {
          const played = playTrace(step)
          tracePlayed(played)
          await played.catch(() => {})
          continue
        }
        if (ENDS_A_REQUEST.includes(step.do)) {
          thrown = errorThatEnds(step, lastLogged, lastInside?.endedWith(), request.web === true)
          if (thrown) throw thrown
          return
        }
        lastLogged = log(step) ?? lastLogged
      }
  }
  const auth = request.userId ? { uid: request.userId, token: {} } : undefined
  const callAsWebRequest = () => {
    const req = { headers: request.headers ?? {}, auth, labels: request.labels }
    const handler = withLogging((asked: typeof req) => ({ functionName: request.functionName, labels: asked.labels }), (_req: typeof req, _res: object, _next: () => void) => handle())
    return handler(req, {}, () => {})
  }
  const callAsFunction = () => {
    const handler = withLogging({ functionName: request.functionName, labels: request.labels }, handle)
    return runWithTrace(traceIdFromHeaders(request.headers ?? {}), () => handler({ data: {}, auth } as unknown as CallableRequest))
  }
  const outcome = (request.web ? callAsWebRequest() : callAsFunction()).then(
    () => { if (thrown) throw new Error('the error did not reach the caller') },
    (received) => { if (received !== thrown) throw received },
  )
  outcome.catch(() => {})
  return {
    outcome,
    openInside: (inner) => openInside(inner),
    endedWith: () => thrown,
    async play(step) {
      const traced = isTraceStep(step) ? new Promise<void>((resolve) => (tracePlayed = resolve)) : undefined
      giveNext(step)
      await (traced ?? new Promise((resolve) => setImmediate(resolve)))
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

const saved = new Map<string, string>()
let savesFail = false
File.prototype.save = async function save(this: File, data: unknown): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 50))
  if (savesFail) throw new Error('the case says that saving fails')
  saved.set(this.name, String(data))
}

const stored = new Map<string, string>()
File.prototype.exists = async function exists(this: File): Promise<[boolean]> {
  return [stored.has(this.name)]
} as typeof File.prototype.exists
File.prototype.download = async function download(this: File): Promise<[Buffer]> {
  return [Buffer.from(stored.get(this.name)!)]
} as typeof File.prototype.download

async function sendToReceiver(step: ReceiverStep, hasBucket: boolean): Promise<Response> {
  const handler = createHttpLogHandler({
    authorize: step.authorized === false ? () => false : 'unauthenticated',
    ...(hasBucket ? { sourceMaps: { bucket: 'case-bucket' } } : {}),
  })
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
  try {
    if (step.do === 'preflight') {
      return await fetch(url, { method: 'OPTIONS', headers: { 'Access-Control-Request-Headers': step.asks } })
    }
    const body = step.body === undefined ? JSON.stringify(expandRepeats(step.entry)) : textOf(step.body)
    return await fetch(url, { method: 'POST', headers: step.headers, body: Buffer.from(body) })
  } finally {
    server.close()
  }
}

async function receive(step: ReceiverStep, hasBucket: boolean, savedByAnAnswer: Map<string, string>): Promise<void> {
  const response = await sendToReceiver(step, hasBucket)
  for (const [name, content] of saved) savedByAnAnswer.set(name, content)
  if (response.status !== step.answer) throw new Error(`answered ${response.status}, not ${step.answer}: ${await response.text()}`)
  if (step.do !== 'preflight') return
  const allowed = (response.headers.get('access-control-allow-headers') ?? '').toLowerCase().split(/\s*,\s*/)
  const missing = step.asks.toLowerCase().split(/\s*,\s*/).filter((name) => !allowed.includes(name))
  if (missing.length > 0) throw new Error(`the preflight does not allow ${missing.join(', ')}`)
}

async function play(found: ServerCase, savedByAnAnswer: Map<string, string>): Promise<void> {
  const requests = new Map<string, OpenRequest>()
  for (const step of found.steps) {
    if (step.do === 'receive' || step.do === 'preflight') await receive(step, found.files !== undefined, savedByAnAnswer)
    else if (step.do === 'request') requests.set(step.as, step.in === undefined ? openRequest(step) : requests.get(step.in)!.openInside(step))
    else if (step.in === undefined) await (isTraceStep(step) ? playTrace(step) : log(step))
    else await requests.get(step.in)!.play(step)
  }
  await Promise.all([...requests.values()].map((request) => request.outcome))
  await Promise.all(stepsGoingOn.splice(0))
}

function comparable(expected: ExpectedLine): Record<string, unknown> {
  const { error, fields } = expected
  return {
    ...expected,
    message: textOf(expected.message),
    ...(error ? { error: { ...error, message: textOf(error.message) } } : {}),
    ...(fields ? { fields: expandRepeats(fields) } : {}),
  }
}

function comparedError(
  written: NonNullable<ExpectedLine['error']>,
  stack: string | undefined,
  expected: ExpectedLine['error'],
): Record<string, unknown> {
  const { message, cause, nativeStack, readableStack } = written
  return {
    message,
    ...(cause !== undefined ? { cause } : {}),
    ...(expected?.stack !== undefined ? { stack } : {}),
    ...(expected?.nativeStack !== undefined ? { nativeStack } : {}),
    ...(readableStack !== undefined ? { readableStack } : {}),
  }
}

function asExpectedLine(written: Record<string, unknown>, expected: ExpectedLine | undefined): Record<string, unknown> {
  const others = Object.entries(written).filter(([field]) => !WRITTEN_FIELDS.includes(field))
  const { logId: _logId, ...labels } = written[LABELS] as Labels
  if (labels.errorType !== undefined) {
    if (expected?.labels.errorType === undefined) delete labels.errorType
    else labels.errorType = labels.errorType.split('.').pop()!
  }
  const error = written.error as ExpectedLine['error'] & { message: string } | undefined
  const errorStack = (written.stack_trace as string | undefined) ?? error?.stack
  if ((written.serviceContext === undefined) !== (written.stack_trace === undefined)) throw new Error('a stack_trace and a serviceContext go together')
  return {
    severity: written.severity,
    message: written.message,
    labels,
    ...(written.context !== undefined ? { context: written.context } : {}),
    ...(error ? { error: comparedError(error, errorStack, expected?.error) } : {}),
    ...(written[TRACE] !== undefined ? { trace: written[TRACE] } : {}),
    ...(written.serviceContext !== undefined ? { reportedAs: written.serviceContext } : {}),
    ...(others.length > 0 ? { fields: Object.fromEntries(others) } : {}),
  }
}

function withinItsRange(written: unknown, expected: unknown): unknown {
  if (typeof expected !== 'object' || expected === null || !isDeepStrictEqual(Object.keys(expected).sort(), ['atLeast', 'under'])) return written
  const { atLeast, under } = expected as { atLeast: number; under: number }
  return Number.isInteger(written) && (written as number) >= atLeast && (written as number) < under ? expected : written
}

function judgeMeasuredTimes(written: Record<string, any>, expected: ExpectedLine, runs: Set<string>): void {
  const timing = written.context?.timing
  const listed = expected.context?.timing as { elapsedMs?: unknown; steps?: Record<string, unknown> } | undefined
  if (!timing || !listed) return
  const { run } = written[LABELS] as Labels
  if (!run || runs.has(run)) throw new Error('every line of a slow run needs a run of its own')
  runs.add(run)
  delete written[LABELS].run
  timing.elapsedMs = withinItsRange(timing.elapsedMs, listed.elapsedMs)
  for (const name of Object.keys(timing.steps ?? {})) timing.steps[name] = withinItsRange(timing.steps[name], listed.steps?.[name])
}

function endsWithoutAListedType(found: ServerCase, line: Record<string, unknown>): boolean {
  return found.steps.some((step) => step.do === 'refuses' && step.message === line.message)
}

function compareFiles(expected: ExpectedFile[], lines: Record<string, unknown>[], savedByAnAnswer: Map<string, string>): void {
  const paths = expected.map((file) => `logAttachments/${(lines[file.line - 1][LABELS] as Labels).logId}/${file.name}`)
  const found = [...savedByAnAnswer.keys()]
  if (!isDeepStrictEqual([...found].sort(), [...paths].sort())) throw new Error(`saved by the answer: ${found.join(', ') || 'nothing'}; expected: ${paths.join(', ') || 'nothing'}`)
  for (const [i, file] of expected.entries()) {
    const content = savedByAnAnswer.get(paths[i])!
    if (file.text !== undefined && content !== file.text) throw new Error(`${file.name} holds something else`)
    for (const [field, value] of Object.entries(file.fields ?? {})) {
      if (!isDeepStrictEqual(JSON.parse(content)[field], expandRepeats(value))) throw new Error(`${file.name} has another ${field}`)
    }
  }
}

function compare(found: ServerCase, raw: string[], savedByAnAnswer: Map<string, string>): void {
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
  const runs = new Set<string>()
  lines.forEach((line, i) => { if (found.lines[i]) judgeMeasuredTimes(line, found.lines[i], runs) })
  const written = lines.map((line, i) => asExpectedLine(line, found.lines[i]))
  const expected = found.lines.map(comparable)
  compareFiles(found.files ?? [], lines, savedByAnAnswer)
  if (!isDeepStrictEqual(written, expected)) {
    throw new Error(`\n    written:  ${JSON.stringify(written).replace(/x{20,}/g, (run) => `x*${run.length}`).slice(0, 1500)}\n    expected: ${JSON.stringify(expected).replace(/x{20,}/g, (run) => `x*${run.length}`).slice(0, 1500)}`)
  }
}

function caseFiles(folder: string): string[] {
  return fs.readdirSync(path.join(CASES, folder)).filter((name) => name.endsWith('.json')).sort().map((name) => path.join(folder, name))
}

async function main(): Promise<void> {
  initializeApp({ projectId: 'demo-server-cases' })
  const files = [...caseFiles('.'), ...caseFiles('receiver')]
  assert('there are server cases to play', caseFiles('.').length > 0 && caseFiles('receiver').length > 0)
  for (const file of files) {
    try {
      const found = JSON.parse(fs.readFileSync(path.join(CASES, file), 'utf-8')) as ServerCase
      checkCase(found)
      if (found.setup.project) process.env.GOOGLE_CLOUD_PROJECT = found.setup.project
      else delete process.env.GOOGLE_CLOUD_PROJECT
      initLogger({ appId: found.setup.appId, labels: found.setup.labels, minSeverity: found.setup.minSeverity })
      resetAttachmentConfig()
      configureTraces(found.setup.traces ?? {})
      startedTraces.clear()
      if (found.files) configureAttachments({ bucket: 'case-bucket' })
      savesFail = found.setup.saves === 'fail'
      saved.clear()
      stored.clear()
      for (const [name, content] of Object.entries(found.stored ?? {})) stored.set(name, JSON.stringify(content))
      clearSourceMapCache()
      resetSourceMapWarnings()
      const savedByAnAnswer = new Map<string, string>()
      compare(found, await writtenWhile(() => play(found, savedByAnAnswer)), savedByAnAnswer)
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
