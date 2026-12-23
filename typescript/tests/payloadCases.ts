/**
 * The shared cases (`payload-cases/`, its README): each file is a session, played through the
 * real client logger's public API, and every entry sent is compared with the file.
 *
 * Run: npx tsx tests/payloadCases.ts
 */

import { execFile } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { isDeepStrictEqual, promisify } from 'util'
import type { LogPayload } from '../src/shared/types.js'
import {
  checkCase,
  ID_LABELS,
  PLATFORM_LABELS,
  SESSION_START,
  TIME_LABELS,
  type ExpectedEntry,
  type Launch,
  type LaunchResult,
  type PayloadCase,
  type Step,
} from './payloadCaseFormat.js'
import { assert, reportResults } from './testHelpers.js'

const CASES = path.resolve(process.cwd(), '..', 'payload-cases')
const PAYLOAD_FIELDS = ['message', 'severity', 'labels', 'jsonPayload', 'timestamp']
const JSON_PAYLOAD_FIELDS = ['breadcrumbs', 'context', 'error', 'droppedEntries', 'lastAnswer']
const execFileAsync = promisify(execFile)
const UTC_ISO_TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/

interface Sent {
  delivered: LogPayload[]
  refused: LogPayload[]
  refusedForGood: string[]
}

function launchesOf(found: PayloadCase): { releaseId: string; startSeconds: number; steps: Step[] }[] {
  const launches = [{ releaseId: found.setup.releaseId, startSeconds: 0, steps: [] as Step[] }]
  for (const step of found.steps) {
    const current = launches[launches.length - 1]
    if (step.do !== 'restart') current.steps.push(step)
    else {
      current.steps.push({ atSeconds: step.atSeconds, do: 'wait' })
      launches.push({ releaseId: step.releaseId ?? current.releaseId, startSeconds: step.atSeconds, steps: [] })
    }
  }
  return launches
}

function reasonOf(failure: unknown): string {
  const { stderr, message } = failure as { stderr?: string; message: string }
  return stderr?.split('\n').find((line) => line.startsWith('launch failed:')) ?? (stderr || message)
}

async function runLaunch(launch: Launch, folder: string): Promise<LaunchResult> {
  const launchFile = path.join(folder, 'launch.json')
  const resultFile = path.join(folder, 'result.json')
  fs.rmSync(resultFile, { force: true })
  fs.writeFileSync(launchFile, JSON.stringify(launch))
  const args = ['--import', 'tsx', 'tests/payloadCaseLaunch.ts', launchFile, resultFile]
  await execFileAsync(process.execPath, args, { timeout: 60_000 }).catch((failure: unknown) => {
    throw new Error(reasonOf(failure))
  })
  return JSON.parse(fs.readFileSync(resultFile, 'utf-8')) as LaunchResult
}

async function play(found: PayloadCase): Promise<Sent> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-payload-case-'))
  try {
    const sent: Sent = { delivered: [], refused: [], refusedForGood: [] }
    let carried: Pick<Launch, 'storage' | 'sendsWork' | 'refusal'> = { storage: {}, sendsWork: true }
    for (const launch of launchesOf(found)) {
      const result = await runLaunch({ appId: found.setup.appId, ...launch, ...carried }, folder)
      sent.delivered.push(...result.delivered)
      sent.refused.push(...result.refused)
      sent.refusedForGood.push(...result.refusedForGood)
      carried = { storage: result.storage, sendsWork: result.sendsWork, refusal: result.refusal }
    }
    return sent
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

const shown = (value: unknown) => (value === undefined ? 'nothing' : JSON.stringify(value))

function secondsOf(time: string | undefined): number | string | undefined {
  if (time === undefined) return undefined
  return UTC_ISO_TIME.test(time) ? (Date.parse(time) - SESSION_START) / 1000 : `not an ISO 8601 UTC time: ${time}`
}

class Comparison {
  readonly mismatches: string[] = []
  private readonly idsByName = new Map<string, string>()
  private readonly entryIds = new Set<string>()

  private field(entry: number, field: string, expected: unknown, actual: unknown): void {
    if (isDeepStrictEqual(expected, actual)) return
    this.mismatches.push(`entry ${entry}: ${field}: expected ${shown(expected)}, actual ${shown(actual)}`)
  }

  private id(entry: number, field: string, name: string, actual: string | undefined): void {
    const bound = this.idsByName.get(name)
    if (!actual) {
      this.mismatches.push(`entry ${entry}: ${field}: expected the id "${name}", actual nothing`)
    } else if (bound !== undefined) {
      if (bound !== actual) this.mismatches.push(`entry ${entry}: ${field}: expected the id "${name}" again, actual a different one`)
    } else {
      const other = [...this.idsByName].find(([, value]) => value === actual)?.[0]
      if (other) this.mismatches.push(`entry ${entry}: ${field}: expected a new id "${name}", actual the id "${other}"`)
      this.idsByName.set(name, actual)
    }
  }

  private labels(entry: number, expected: ExpectedEntry['labels'], sent: Record<string, string | undefined>): void {
    const clientEntryId = sent.clientEntryId
    if (!clientEntryId || this.entryIds.has(clientEntryId)) {
      this.mismatches.push(`entry ${entry}: labels.clientEntryId: expected an id of its own, actual ${shown(clientEntryId)}`)
    }
    if (clientEntryId) this.entryIds.add(clientEntryId)

    const names = new Set([...Object.keys(expected), ...Object.keys(sent)])
    for (const name of names) {
      if (name === 'clientEntryId' || PLATFORM_LABELS.includes(name)) continue
      const want = expected[name]
      if (ID_LABELS.includes(name) && want !== undefined) this.id(entry, `labels.${name}`, String(want), sent[name])
      else this.field(entry, `labels.${name}`, want, TIME_LABELS.includes(name) ? secondsOf(sent[name]) : sent[name])
    }
  }

  private breadcrumbs(entry: number, expected: ExpectedEntry, sent: LogPayload): void {
    const actual = (sent.jsonPayload?.breadcrumbs ?? []).map(({ timestamp, ...crumb }) => ({
      ...crumb,
      atSeconds: (timestamp - SESSION_START) / 1000,
    }))
    const wanted = expected.breadcrumbs ?? []
    for (let i = 0; i < Math.max(wanted.length, actual.length); i++) {
      this.field(entry, `breadcrumbs[${i}]`, wanted[i], actual[i])
    }
  }

  entry(entry: number, expected: ExpectedEntry, sent: LogPayload): void {
    for (const key of Object.keys(sent)) {
      if (!PAYLOAD_FIELDS.includes(key)) this.field(entry, key, undefined, (sent as unknown as Record<string, unknown>)[key])
    }
    const jsonPayload = (sent.jsonPayload ?? {}) as Record<string, unknown>
    for (const key of Object.keys(jsonPayload)) {
      if (!JSON_PAYLOAD_FIELDS.includes(key)) this.field(entry, `jsonPayload.${key}`, undefined, jsonPayload[key])
    }

    this.field(entry, 'severity', expected.severity, sent.severity)
    this.field(entry, 'message', expected.message, sent.message)
    this.labels(entry, expected.labels, sent.labels)
    this.breadcrumbs(entry, expected, sent)
    this.field(entry, 'carriesError', expected.carriesError ?? false, jsonPayload.error !== undefined)
    this.field(entry, 'timeSeconds', expected.timeSeconds, secondsOf(sent.timestamp))

    const { droppedEntries, lastAnswer } = jsonPayload as NonNullable<LogPayload['jsonPayload']>
    const comparesTheAnswer = expected.report?.lastAnswer !== undefined
    const report = droppedEntries && { ...droppedEntries, ...(comparesTheAnswer ? { lastAnswer } : {}) }
    this.field(entry, 'report', expected.report, report)

    const repeat = sent.jsonPayload?.context?.repeat as { count: number; firstSeen: string; lastSeen: string } | undefined
    const context = repeat && {
      repeat: { ...repeat, firstSeen: secondsOf(repeat.firstSeen), lastSeen: secondsOf(repeat.lastSeen) },
    }
    this.field(entry, 'context', expected.repeat && { repeat: expected.repeat }, context ?? sent.jsonPayload?.context)
  }

  refusals(expected: ExpectedEntry[], sent: Sent): void {
    const refusedIds = new Set(sent.refused.map((payload) => payload.labels.clientEntryId))
    sent.delivered.forEach((payload, index) => {
      const id = payload.labels.clientEntryId
      this.field(index + 1, 'refusedFirst', expected[index]?.refusedFirst ?? false, refusedIds.has(id))
      refusedIds.delete(id)
    })
    for (const payload of sent.refused) {
      if (!refusedIds.delete(payload.labels.clientEntryId)) continue
      if (sent.refusedForGood.includes(payload.labels.clientEntryId ?? '')) continue
      this.mismatches.push(`a refused entry was never delivered: ${shown(payload.message)}`)
    }
  }
}

function mismatchesOf(found: PayloadCase, sent: Sent): string[] {
  const expected = found.entries.flatMap(({ times, ...entry }) => Array<ExpectedEntry>(times ?? 1).fill(entry))
  const comparison = new Comparison()
  for (let i = 0; i < Math.max(expected.length, sent.delivered.length); i++) {
    const payload = sent.delivered[i]
    if (!payload) comparison.mismatches.push(`entry ${i + 1}: missing: expected ${shown(expected[i].message)}, actual nothing`)
    else if (!expected[i]) comparison.mismatches.push(`entry ${i + 1}: not expected: ${shown(payload.message)}`)
    else comparison.entry(i + 1, expected[i], payload)
  }
  comparison.refusals(expected, sent)
  return comparison.mismatches
}

function caseFiles(): string[] {
  if (!fs.existsSync(CASES)) return []
  return fs.readdirSync(CASES).filter((name) => name.endsWith('.json')).sort()
}

async function playFile(file: string): Promise<{ file: string; promise: string; mismatches: string[] }> {
  let promise = ''
  try {
    const found = checkCase(JSON.parse(fs.readFileSync(path.join(CASES, file), 'utf-8')))
    promise = found.promise
    return { file, promise, mismatches: mismatchesOf(found, await play(found)) }
  } catch (error) {
    return { file, promise, mismatches: [error instanceof Error ? error.message.trim() : String(error)] }
  }
}

async function run(): Promise<void> {
  const files = caseFiles()
  console.log(`\nTest: the shared cases in ${path.basename(CASES)}/`)
  if (files.length === 0) assert('there are cases to run', false, `no .json file in ${CASES}`)

  for (const { file, promise, mismatches } of await Promise.all(files.map(playFile))) {
    assert(`${file}: ${promise}`, mismatches.length === 0, mismatches.map((line) => `\n      case ${file}: ${line}`).join(''))
  }

  reportResults()
}

run()
