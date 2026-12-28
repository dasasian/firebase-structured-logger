/**
 * The leg of `local.ts` for the local log file. Every request a client sends is also given to a
 * second server that has a log folder; that server is then restarted, and the real `fsl logs`
 * reads what each client's feedback left in the folder.
 */

import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { fileURLToPath } from 'url'
import { entriesOfAClientRun, type Check, type ClientRun } from './checks.js'

const execFileAsync = promisify(execFile)
const FSL = path.join(path.dirname(fileURLToPath(import.meta.url)), '../dist/tools/index.js')

export const RESTARTS_THAT_EACH_LOG_AN_ENTRY = 7

export async function bodyOf(req: http.IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part as Buffer)
  return Buffer.concat(parts)
}

export interface MirroredRequests {
  bodies: Buffer[]
  localStatuses: number[]
}

async function post(url: string, body: Buffer): Promise<{ status: number; text: string }> {
  const answer = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: new Uint8Array(body) })
  return { status: answer.status, text: await answer.text() }
}

/** Gives each POST to both servers and answers as `answering` does, once both have answered. */
export function alsoToTheLocalLogServer(answering: string, local: string, mirrored: MirroredRequests): http.Server {
  return http.createServer((req, res) => {
    void bodyOf(req).then(async (body) => {
      const [answer, localStatus] = await Promise.all([
        post(`${answering}${req.url}`, body),
        post(`${local}${req.url}`, body).then((reply) => reply.status, () => 0),
      ])
      mirrored.bodies.push(body)
      mirrored.localStatuses.push(localStatus)
      res.writeHead(answer.status, { 'Content-Type': 'application/json' }).end(answer.text)
    })
  })
}

/** Logs one entry on a freshly started server, by sending it again one that has no file. */
export async function logOneEntryAgain(serverUrl: string, mirrored: MirroredRequests): Promise<void> {
  const withNoFile = mirrored.bodies.find((body) => !body.includes('"attachments"'))
  if (!withNoFile) return
  mirrored.localStatuses.push((await post(`${serverUrl}/fsl-client-logs`, withNoFile)).status)
}

export interface LocalLogLeft {
  server: string
  appFolder: string
  runs: ClientRun[]
  localStatuses: number[]
  storageRequests: string[]
}

async function fslLogs(cwd: string, args: string[]): Promise<Array<Record<string, string>>> {
  const { stdout } = await execFileAsync(process.execPath, [FSL, 'logs', ...args, '--local'], { cwd })
    .catch(() => ({ stdout: '' }))
  return stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, string>)
}

async function checkFeedbackReadBack(run: ClientRun, left: LocalLogLeft, check: Check): Promise<void> {
  const who = `${run.client} to ${left.server}`
  const found = await fslLogs(left.appFolder, [
    '--where', `labels.smokeRunId=${run.runId}`, '--where', 'labels.feedback=true', '--select', 'message,labels.logId',
  ])
  check(`${who}: fsl logs --local finds the feedback after ${RESTARTS_THAT_EACH_LOG_AN_ENTRY} restarts`,
    found.length === 1 && found[0].message === run.feedbackText, `got ${JSON.stringify(found)}`)
  const logId = found[0]?.['labels.logId']
  const files = logId === undefined ? [] : await fslLogs(left.appFolder, ['attachments', logId])
  check(`${who}: fsl logs attachments --local names its file`,
    files.length === 1 && files[0].name === run.fileName, `got ${JSON.stringify(files)}`)
  const savedTo = files[0] && path.join(left.appFolder, files[0].savedTo)
  check(`${who}: the file holds the bytes the client sent`,
    savedTo !== undefined && fs.existsSync(savedTo) && fs.readFileSync(savedTo).equals(Buffer.from(run.feedbackText)),
    savedTo ?? 'no file')
}

export async function checkLocalLog(left: LocalLogLeft, check: Check): Promise<void> {
  const sentByClients = left.runs.reduce((total, run) => total + entriesOfAClientRun(run.client), 0)
  const expected = sentByClients + RESTARTS_THAT_EACH_LOG_AN_ENTRY
  check(`${left.server} with a log folder: it took all ${expected} requests`,
    left.localStatuses.length === expected && left.localStatuses.every((status) => status >= 200 && status < 300),
    `got ${left.localStatuses.join(', ')}`)
  const read = await fslLogs(left.appFolder, ['--select', 'message', '--limit', '1000'])
  check(`${left.server} with a log folder: fsl logs --local reads all ${expected} entries`,
    read.length === expected, `got ${read.length}`)
  check(`${left.server} with a log folder: the stand-in Storage got nothing from it, though a bucket is named`,
    sentByClients > 0 && left.storageRequests.length === 0, left.storageRequests.join(', '))
  for (const run of left.runs) await checkFeedbackReadBack(run, left, check)
}

interface Breakage {
  what: string
  failingCheck: string
  break(copy: LocalLogLeft): void
}

function rewriteLogFiles(appFolder: string, edit: (lines: string[]) => string[]): void {
  const logDir = path.join(appFolder, '.fsl-logs')
  for (const name of fs.readdirSync(logDir).filter((file) => file.endsWith('.jsonl'))) {
    const file = path.join(logDir, name)
    const lines = fs.readFileSync(file, 'utf-8').split('\n').filter(Boolean)
    fs.writeFileSync(file, edit(lines).map((line) => `${line}\n`).join(''))
  }
}

function savedFileOf(appFolder: string, fileName: string): string {
  const attachments = path.join(appFolder, '.fsl-logs/attachments')
  const file = fs.readdirSync(attachments)
    .map((logId) => path.join(attachments, logId, fileName))
    .find((candidate) => fs.existsSync(candidate))
  if (!file) throw new Error(`no ${fileName} to break`)
  return file
}

function localLogBreakages(left: LocalLogLeft): Breakage[] {
  const ofTheServer: Breakage[] = [
    { what: 'a request refused', failingCheck: 'it took all', break: (copy) => void (copy.localStatuses[0] = 500) },
    { what: 'an entry taken out of the log', failingCheck: 'reads all', break: (copy) => rewriteLogFiles(copy.appFolder, (lines) => lines.slice(1)) },
    { what: 'a request to Storage', failingCheck: 'Storage got nothing', break: (copy) => void copy.storageRequests.push('POST /upload') },
  ]
  return ofTheServer.concat(left.runs.flatMap((run) => [
    {
      what: `${run.client}: the feedback taken out of the log`,
      failingCheck: `${run.client} to ${left.server}: fsl logs --local finds`,
      break: (copy: LocalLogLeft) => rewriteLogFiles(copy.appFolder, (lines) => lines.filter((line) => !line.includes(run.feedbackText))),
    },
    {
      what: `${run.client}: its file removed`,
      failingCheck: `${run.client} to ${left.server}: fsl logs attachments`,
      break: (copy: LocalLogLeft) => fs.rmSync(savedFileOf(copy.appFolder, run.fileName)),
    },
    {
      what: `${run.client}: its file changed`,
      failingCheck: `${run.client} to ${left.server}: the file holds`,
      break: (copy: LocalLogLeft) => fs.appendFileSync(savedFileOf(copy.appFolder, run.fileName), '!'),
    },
  ]))
}

/** Breaks a copy of the folder in one way at a time; the check for that way has to fail. */
export async function breakLocalLogChecks(left: LocalLogLeft, assert: Check): Promise<void> {
  const breakages = localLogBreakages(left)
  const seen = await Promise.all(breakages.map(async (breakage) => {
    const appFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-smoke-broken-'))
    try {
      fs.cpSync(left.appFolder, appFolder, { recursive: true })
      const copy = { ...structuredClone(left), appFolder }
      breakage.break(copy)
      const failures: string[] = []
      await checkLocalLog(copy, (name, condition) => void (condition || failures.push(name)))
      return failures.some((name) => name.includes(breakage.failingCheck))
    } finally {
      fs.rmSync(appFolder, { recursive: true, force: true })
    }
  }))
  const unseen = breakages.filter((_, i) => !seen[i]).map((breakage) => breakage.what)
  assert(`${left.server} with a log folder: each of ${breakages.length} breakages fails its check`, unseen.length === 0,
    `not seen: ${unseen.join('; ')}`)
}
