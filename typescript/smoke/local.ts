/**
 * The live test's checks, tried on this machine before anything is deployed.
 *
 *   npm run smoke:local
 *
 * The real clients send to the Go smoke server and to a stand-in for the callable, `/work` of
 * both Cloud Run servers is called, Storage is a small server here, and the lines the servers
 * print are given to the checks in `checks.ts`. Then each thing the checks look for is broken
 * in turn, and the check that should see it has to fail. The clients' requests also go to a
 * second set of servers with a local log folder (`localLog.ts`). The Android app's build uploads its R8
 * map through a `gcloud` of this test's own, and the callable stand-in reads it. Nothing is sent to Google. It
 * needs Go, and runs the iOS client on a Mac with Swift and the Android client where there is an emulator.
 */

import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { spawn, execFile, type ChildProcess } from 'child_process'
import { once } from 'events'
import { createHash } from 'crypto'
import { promisify } from 'util'
import { fileURLToPath } from 'url'
import type { AddressInfo } from 'net'
import { ulid } from 'ulid'
import {
  checkClientRun,
  checkWorkTrace,
  type Check,
  type ClientFacts,
  type ClientName,
  type ClientRun,
  type SmokeEntry,
  type SmokeEntryData,
  ANDROID_APP,
} from './checks.js'
import { startClients } from './clientRuns.js'
import {
  RESTARTS_THAT_EACH_LOG_AN_ENTRY,
  alsoToTheLocalLogServer,
  bodyOf,
  breakLocalLogChecks,
  checkLocalLog,
  logOneEntryAgain,
  type MirroredRequests,
} from './localLog.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PACKAGE = path.join(HERE, '..')
const execFileAsync = promisify(execFile)

const APP_ID = 'smoke-app'
const BUCKET = 'local-bucket'
const RELEASE_ID = 'smoke-local'
const IDENTITY_TOKEN = 'local-identity-token'

let passed = 0
let failed = 0
const assert: Check = (name, condition, detail) => {
  if (condition) {
    console.log(`  ✓ ${name}`)
    passed++
  } else {
    console.error(`  ✗ ${name}${detail ? `: ${detail}` : ''}`)
    failed++
  }
}

async function listen(server: http.Server): Promise<string> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function freePort(): Promise<number> {
  const server = http.createServer()
  const address = await listen(server)
  await new Promise((resolve) => server.close(resolve))
  return Number(new URL(address).port)
}

function crc32c(content: Buffer): string {
  let crc = 0xffffffff
  for (const byte of content) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0x82f63b78 & -(crc & 1))
  }
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE((crc ^ 0xffffffff) >>> 0)
  return sum.toString('base64')
}

/** The requests of Storage that fsl's Node and Go receivers make, with what was saved kept in memory. */
function fakeStorage(saved: Map<string, Buffer>, uploaded?: string): http.Server {
  const uploadedObject = (name: string) => {
    const file = uploaded && name ? path.join(uploaded, name) : undefined
    return file && fs.existsSync(file) && fs.statSync(file).isFile() ? fs.readFileSync(file) : undefined
  }
  const save = (res: http.ServerResponse, name: string, content: Buffer) => {
    saved.set(name, content)
    const metadata = { name, bucket: BUCKET, size: String(content.length), crc32c: crc32c(content), md5Hash: createHash('md5').update(content).digest('base64') }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(metadata))
  }
  return http.createServer((req, res) => {
    void bodyOf(req).then((body) => {
      const url = new URL(req.url ?? '/', 'http://storage')
      const name = url.searchParams.get('name') ?? ''
      const uploadType = url.searchParams.get('uploadType')
      if (req.method === 'POST' && uploadType === 'media') return save(res, name, body)
      if (req.method === 'POST' && uploadType === 'resumable') {
        const session = `http://${req.headers.host}/session?name=${encodeURIComponent(name)}`
        return void res.writeHead(200, { Location: session }).end()
      }
      if (req.method === 'PUT' && url.pathname === '/session') return save(res, name, body)
      const asked = decodeURIComponent(url.pathname.split('/o/')[1] ?? '')
      const object = saved.get(asked) ?? uploadedObject(asked)
      if (req.method === 'GET' && object) return void res.writeHead(200).end(object)
      res.writeHead(404).end()
    })
  })
}

/** A `gcloud` that copies what it is given to upload into `folder`, as if that were the bucket. */
function fakeGcloud(program: string, folder: string): string {
  const script = [
    '#!/bin/sh',
    'for argument; do case "$argument" in gs://*|--*|storage|cp) ;; *) tree="$argument";; esac; done',
    `cp -R "$tree" '${folder}/'`,
  ]
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(program, `${script.join('\n')}\n`, { mode: 0o755 })
  return program
}

/** The calls of the Android app's crash as its source has them, the innermost first. */
function crashFramesOfTheAndroidApp(): string {
  const source = fs.readFileSync(path.join(PACKAGE, '../kotlin/live/src/main/kotlin', ANDROID_APP.replaceAll('.', '/'), 'MainActivity.kt'), 'utf8')
  const lines = source.split('\n')
  const frame = (method: string, code: string) =>
    `\tat ${ANDROID_APP}.LiveRun.${method}(MainActivity.kt:${lines.findIndex((line) => line.trim() === code) + 1})`
  return [frame('takeTheLastCard', 'throw CheckoutError.Unhandled()'), frame('payTheLastOrder', 'takeTheLastCard()')].join('\n')
}

interface PrintedLine {
  severity?: string
  timestamp?: { seconds: number; nanos?: number }
  time?: string
  'logging.googleapis.com/labels'?: Record<string, string>
  'logging.googleapis.com/trace'?: string
}

/** A printed line as Cloud Logging would give it back: with no time of its own, it gets the time it arrived. */
function entryOf(line: string): SmokeEntry | undefined {
  if (!line.startsWith('{')) return undefined
  const printed = JSON.parse(line) as PrintedLine & SmokeEntryData
  const { severity, timestamp, time, 'logging.googleapis.com/labels': labels, 'logging.googleapis.com/trace': trace, ...data } = printed
  const own = timestamp ? new Date(timestamp.seconds * 1000 + (timestamp.nanos ?? 0) / 1e6).toISOString() : time
  return { data, metadata: { severity, labels, trace, timestamp: own ?? new Date().toISOString() } }
}

interface Server {
  url: string
  entries: SmokeEntry[]
  child: ChildProcess
}

const whatElseTheServersPrinted: string[] = []

/** Starts a server that prints its log lines, and returns once it answers, or `portTaken` when another program got the port first. */
async function startServerOn(
  port: number,
  command: string,
  args: string[],
  env: Record<string, string>,
  children: ChildProcess[],
): Promise<Server | 'portTaken'> {
  const child = spawn(command, args, {
    cwd: PACKAGE,
    env: { ...process.env, ...env, PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  children.push(child)
  const allPrinted = once(child, 'close')
  const entries: SmokeEntry[] = []
  const otherLines: string[] = []
  for (const stream of [child.stdout, child.stderr]) {
    let unfinished = ''
    stream?.on('data', (part: Buffer) => {
      const lines = (unfinished + part.toString()).split('\n')
      unfinished = lines.pop() ?? ''
      for (const line of lines) {
        const entry = entryOf(line)
        if (entry) entries.push(entry)
        else if (line) {
          otherLines.push(line)
          whatElseTheServersPrinted.push(line)
        }
      }
    })
  }
  const url = `http://127.0.0.1:${port}`
  for (let tries = 0; tries < 200 && child.exitCode === null; tries++) {
    try {
      await fetch(url, { method: 'OPTIONS' })
      return { url, entries, child }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }
  child.kill()
  await allPrinted
  if (otherLines.some((line) => line.includes('address already in use'))) return 'portTaken'
  throw new Error(`${command} ${args.join(' ')} did not start`)
}

async function startServer(command: string, args: string[], env: Record<string, string>, children: ChildProcess[]): Promise<Server> {
  for (let tries = 0; tries < 5; tries++) {
    const server = await startServerOn(await freePort(), command, args, env, children)
    if (server !== 'portTaken') return server
  }
  throw new Error(`${command} ${args.join(' ')} found each of 5 ports taken`)
}

/** What Cloud Run's IAM check does in front of a private service: no token, no entry. */
function identityGate(behind: string): http.Server {
  return http.createServer((req, res) => {
    void bodyOf(req).then(async (body) => {
      if (req.headers.authorization !== `Bearer ${IDENTITY_TOKEN}`) return void res.writeHead(401).end()
      const answer = await fetch(`${behind}${req.url}`, {
        method: req.method,
        headers: {
          'Content-Type': req.headers['content-type'] ?? 'application/json',
          ...(req.headers['x-cloud-trace-context'] ? { 'X-Cloud-Trace-Context': String(req.headers['x-cloud-trace-context']) } : {}),
        },
        body: req.method === 'POST' ? new Uint8Array(body) : undefined,
      })
      res.writeHead(answer.status).end(await answer.text())
    })
  })
}

/** The Node Cloud Run server as it is deployed, with the package built from the working tree. */
async function prepareNodeService(folder: string): Promise<string> {
  await execFileAsync('npm', ['run', 'build'], { cwd: PACKAGE })
  const scope = path.join(folder, 'node_modules/@dasasian')
  fs.mkdirSync(scope, { recursive: true })
  fs.symlinkSync(PACKAGE, path.join(scope, 'firebase-structured-logger'))
  fs.copyFileSync(path.join(HERE, 'cloudrun/server.js'), path.join(folder, 'server.js'))
  return path.join(folder, 'server.js')
}

interface Breakage {
  what: string
  failingCheck: string
  break(entries: SmokeEntry[]): SmokeEntry[]
  facts?: Partial<ClientFacts>
  onlyFor?: ClientName[]
}

function change(entries: SmokeEntry[], which: (entry: SmokeEntry) => boolean, edit: (entry: SmokeEntry) => void): SmokeEntry[] {
  const found = entries.findIndex(which)
  if (found >= 0) edit(entries[found])
  return entries
}

function clientBreakages(run: ClientRun): Breakage[] {
  const labels = (entry: SmokeEntry) => entry.metadata!.labels!
  const isFullCopy = (entry: SmokeEntry) => labels(entry).repeatKey !== undefined
  const isSummary = (entry: SmokeEntry) => labels(entry).repeatOf !== undefined
  const isFeedback = (entry: SmokeEntry) => entry.data?.message === run.feedbackText
  const isLate = (entry: SmokeEntry) => entry.data?.message === run.lateMessage
  const later = (entry: SmokeEntry, ms: number) => {
    entry.metadata!.timestamp = new Date(Date.parse(entry.metadata!.timestamp!) + ms).toISOString()
  }
  const without = (entry: SmokeEntry, gone: (crumb: { type: string; name: string }) => boolean) => {
    entry.data!.breadcrumbs = entry.data!.breadcrumbs!.filter((crumb) => !gone(crumb))
  }
  return [
    { what: 'a wrong screen label', failingCheck: 'every entry names the screen', break: (e) => change(e, isFullCopy, (entry) => void (labels(entry).screen = 'Elsewhere')) },
    { what: 'a wrong user label', failingCheck: 'every entry has the app', break: (e) => change(e, isFeedback, (entry) => void (labels(entry).userId = 'someone-else')) },
    { what: 'an action missing from a full copy', failingCheck: 'full copies, one repeatKey', break: (e) => change(e, isFullCopy, (entry) => without(entry, (c) => c.name === 'tap_place_order')) },
    { what: 'no screen step in the feedback', failingCheck: 'the feedback carries the trail', break: (e) => change(e, isFeedback, (entry) => without(entry, (c) => c.type === 'nav')) },
    { what: 'the file not saved', failingCheck: 'its file is saved', break: (e) => e, facts: { savedFile: async () => undefined } },
    { what: 'a summary missing', failingCheck: 'summaries arrived', break: (e) => e.filter((entry, i) => i !== e.findIndex(isSummary)) },
    { what: 'a summary filed at the wrong time', failingCheck: 'every summary is filed at its lastSeen', break: (e) => change(e, isSummary, (entry) => later(entry, 8_000)) },
    { what: 'the late entry filed when it arrived', failingCheck: 'filed at the time it was written', break: (e) => change(e, isLate, (entry) => later(entry, 8_000)) },
    { what: 'the late entry not marked', failingCheck: 'it is marked sentLate', break: (e) => change(e, isLate, (entry) => void delete labels(entry).sentLate) },
    { what: 'no deviceModel', failingCheck: 'deviceModel and osVersion', onlyFor: ['ios', 'android'], break: (e) => change(e, isFullCopy, (entry) => void delete labels(entry).deviceModel) },
    { what: 'no osVersion', failingCheck: 'deviceModel and osVersion', onlyFor: ['ios', 'android'], break: (e) => change(e, isLate, (entry) => void delete labels(entry).osVersion) },
    { what: 'no nativeStack', failingCheck: 'has a nativeStack', onlyFor: ['ios'], break: (e) => change(e, isFullCopy, (entry) => void delete entry.data!.error!.nativeStack) },
    { what: 'a shortened name of the error class', failingCheck: 'kept the name of its error class', onlyFor: ['android'], break: (e) => change(e, isFullCopy, (entry) => void (labels(entry).errorType = 'b')) },
    { what: 'a stack with no line of its build', failingCheck: 'every full copy has a stack', onlyFor: ['android'], break: (e) => change(e, isFullCopy, (entry) => void (entry.data!.stack_trace = entry.data!.stack_trace!.replace(/r8-map-id-|\.kt:/g, ''))) },
    { what: 'no route from the router', failingCheck: 'the route and the path', onlyFor: ['android'], break: (e) => change(e, isFeedback, (entry) => void delete labels(entry).route) },
    { what: 'the crash missing', failingCheck: 'nothing caught arrived once', onlyFor: ['android'], break: (e) => e.filter((entry) => entry.data?.message !== 'The app crashed') },
    { what: 'a crash with no trail', failingCheck: 'the trail of the run it ended', onlyFor: ['android'], break: (e) => change(e, (entry) => entry.data?.message === 'The app crashed', (entry) => without(entry, (c) => c.type === 'nav')) },
    { what: 'a path with no value', failingCheck: 'the route and the path', onlyFor: ['android'], break: (e) => change(e, isSummary, (entry) => void (labels(entry).path = '/checkout/:order')) },
  ]
}

async function failuresOf(checking: (check: Check) => void | Promise<void>): Promise<string[]> {
  const failures: string[] = []
  await checking((name, condition) => void (condition || failures.push(name)))
  return failures
}

async function breakClientChecks(run: ClientRun, entries: SmokeEntry[], facts: ClientFacts): Promise<void> {
  const unseen: string[] = []
  const breakages = clientBreakages(run).filter((b) => !b.onlyFor || b.onlyFor.includes(run.client))
  for (const breakage of breakages) {
    const broken = breakage.break(structuredClone(entries))
    const failures = await failuresOf((check) => checkClientRun(run, broken, { ...facts, ...breakage.facts }, check))
    if (!failures.some((name) => name.includes(breakage.failingCheck))) unseen.push(breakage.what)
  }
  assert(`${run.client} to ${run.receiver}: each of ${breakages.length} breakages fails its check`, unseen.length === 0,
    `not seen: ${unseen.join('; ')}`)
}

async function breakTraceChecks(language: string, runId: string, requestTrace: string, entries: SmokeEntry[]): Promise<void> {
  const traceLine = (e: SmokeEntry) => e.metadata?.labels?.trace !== undefined
  const breakages: Array<[string, (copy: SmokeEntry[]) => SmokeEntry[]]> = [
    ['"still waiting" in the message', (e) => change(e, traceLine, (entry) => void (entry.data!.message += ', still waiting'))],
    ['no step label', (e) => change(e, traceLine, (entry) => void delete entry.metadata!.labels!.step)],
    ['no timing', (e) => change(e, traceLine, (entry) => void (entry.data!.context = {}))],
    ['two lines', (e) => [...e, ...e.filter(traceLine)]],
    ['no line', (e) => e.filter((entry) => !traceLine(entry))],
    ['a line with no trace', (e) => change(e, traceLine, (entry) => void delete entry.metadata!.trace)],
  ]
  const unseen: string[] = []
  for (const [what, broken] of breakages) {
    const failures = await failuresOf((check) => checkWorkTrace(runId, requestTrace, broken(structuredClone(entries)), check))
    if (failures.length === 0) unseen.push(what)
  }
  assert(`${language} /work: each of ${breakages.length} breakages fails a check`, unseen.length === 0, `not seen: ${unseen.join('; ')}`)
}

interface LocalLogServer {
  name: 'callable' | 'go'
  appFolder: string
  server: Server
  mirrored: MirroredRequests
  storageRequests: string[]
  start(): Promise<Server>
}

async function restartAndLogEachTime(local: LocalLogServer): Promise<void> {
  for (let restart = 0; restart < RESTARTS_THAT_EACH_LOG_AN_ENTRY; restart++) {
    const stopped = local.server.child.exitCode === null ? once(local.server.child, 'exit') : undefined
    local.server.child.kill()
    await stopped
    local.server = await local.start()
    await logOneEntryAgain(local.server.url, local.mirrored)
  }
}

async function main(folder: string, children: ChildProcess[], listening: http.Server[]): Promise<void> {
  const saved = new Map<string, Buffer>()
  const uploaded = path.join(folder, 'bucket')
  const storage = fakeStorage(saved, uploaded)
  listening.push(storage)
  const serverEnv = {
    STORAGE_EMULATOR_HOST: await listen(storage),
    GCE_METADATA_HOST: '127.0.0.1:1',
    GCLOUD_PROJECT: '',
    GOOGLE_CLOUD_PROJECT: '',
    FSL_SMOKE_BUCKET: BUCKET,
    FSL_SMOKE_APP_ID: APP_ID,
  }

  const goBinary = path.join(folder, 'go-server')
  await execFileAsync('go', ['build', '-o', goBinary, '.'], { cwd: path.join(PACKAGE, '../go/smoke') })
  const serve = (command: string, args: string[], env: Record<string, string> = serverEnv) => startServer(command, args, env, children)
  const callableArgs = ['--import', 'tsx', path.join(HERE, 'callableStandIn.ts')]
  const callable = await serve(process.execPath, callableArgs)
  const go = await serve(goBinary, [])
  const node = await serve(process.execPath, [await prepareNodeService(folder)])
  const gate = identityGate(go.url)
  listening.push(gate)
  const gateUrl = await listen(gate)

  const startWithALogFolder = async (name: LocalLogServer['name'], command: string, args: string[]): Promise<LocalLogServer> => {
    const appFolder = path.join(folder, `${name}-app`)
    fs.mkdirSync(appFolder)
    const storageRequests: string[] = []
    const ownStorage = fakeStorage(new Map())
    ownStorage.on('request', (req: http.IncomingMessage) => storageRequests.push(`${req.method} ${req.url}`))
    listening.push(ownStorage)
    const env = {
      ...serverEnv,
      STORAGE_EMULATOR_HOST: await listen(ownStorage),
      FSL_SMOKE_LOG_DIR: path.join(appFolder, '.fsl-logs'),
      K_SERVICE: '',
      NODE_ENV: '',
    }
    const start = () => serve(command, args, env)
    return { name, appFolder, storageRequests, start, server: await start(), mirrored: { bodies: [], localStatuses: [] } }
  }
  const localServers = await Promise.all([
    startWithALogFolder('callable', process.execPath, callableArgs),
    startWithALogFolder('go', goBinary, []),
  ])
  const inFrontOfBoth = async (answering: Server, local: LocalLogServer) => {
    const front = alsoToTheLocalLogServer(answering.url, local.server.url, local.mirrored)
    listening.push(front)
    return listen(front)
  }
  const [callableForClients, goForClients] = await Promise.all([
    inFrontOfBoth(callable, localServers[0]),
    inFrontOfBoth(go, localServers[1]),
  ])
  const clientGate = identityGate(goForClients)
  listening.push(clientGate)
  const clientGateUrl = await listen(clientGate)

  console.log('\n  --- /work: one trace with a slow step ---')
  const works = [
    { language: 'Node', server: node, url: node.url },
    { language: 'Go', server: go, url: gateUrl },
  ]
  for (const { language, server, url } of works) {
    const runId = `${ulid()}-${language.toLowerCase()}`
    const traceId = createHash('md5').update(runId).digest('hex')
    const res = await fetch(`${url}/work?run=${runId}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${IDENTITY_TOKEN}`, 'X-Cloud-Trace-Context': `${traceId}/1;o=1` },
    })
    assert(`${language}: /work is answered 204`, res.status === 204, `got ${res.status}`)
    await new Promise((resolve) => setTimeout(resolve, 300))
    const lines = server.entries.filter((e) => e.metadata?.labels?.smokeRunId === runId)
    checkWorkTrace(runId, traceId, lines, (name, condition, detail) => assert(`${language}: ${name}`, condition, detail))
    await breakTraceChecks(language, runId, traceId, lines)
  }

  console.log('\n  --- the real clients ---')
  const started = startClients(
    [
      { receiver: 'callable', url: callableForClients },
      { receiver: 'go', url: `${clientGateUrl}/fsl-client-logs`, token: IDENTITY_TOKEN },
    ],
    {
      base: ulid(),
      appId: APP_ID,
      releaseId: RELEASE_ID,
      androidBuildEnv: {
        FSL_UPLOAD_MAPS: 'on',
        FSL_GCLOUD: fakeGcloud(path.join(folder, 'gcloud'), uploaded),
        FIREBASE_STORAGE_BUCKET: BUCKET,
        GOOGLE_APPLICATION_CREDENTIALS: '',
        FIREBASE_SERVICE_ACCOUNT_PATH: '',
      },
    },
  )
  const { clients: finished, problems } = await started.finished
  for (const { client, notRun } of problems) if (notRun) console.log(`  NOT RUN: the ${client} client, because ${notRun}`)
  for (const { client, failure } of problems) assert(`the ${client} client was built and started`, failure === undefined, failure)
  await new Promise((resolve) => setTimeout(resolve, 500))

  const facts: ClientFacts = {
    appId: APP_ID,
    releaseId: RELEASE_ID,
    savedFile: async (logId, fileName) => saved.get(`logAttachments/${logId}/${fileName}`)?.toString(),
  }
  for (const { run, exitCode, output } of finished) {
    const who = `${run.client} to ${run.receiver}`
    for (const line of output.split('\n').filter(Boolean)) console.log(`  ${who}: ${line}`)
    assert(`${who}: the program sent every entry and exited 0`, exitCode === 0, `exit code ${exitCode}`)
    const server = run.receiver === 'go' ? go : callable
    const entries = server.entries.filter((e) => e.metadata?.labels?.smokeRunId === run.runId)
    const readsAndroidStacks = run.client === 'android' && run.receiver === 'callable'
    const factsOfTheRun = readsAndroidStacks ? { ...facts, readCrashFrames: crashFramesOfTheAndroidApp() } : facts
    await checkClientRun(run, entries, factsOfTheRun, assert)
    await breakClientChecks(run, entries, factsOfTheRun)
  }

  console.log('\n  --- the local log file, read back after restarts ---')
  for (const { client, notRun } of problems) {
    if (notRun) console.log(`  NOT RUN: the ${client} client's feedback in the local log, because ${notRun}`)
  }
  await Promise.all(localServers.map(restartAndLogEachTime))
  for (const local of localServers) {
    const left = {
      server: local.name,
      appFolder: local.appFolder,
      runs: finished.map(({ run }) => run).filter((run) => run.receiver === local.name),
      localStatuses: local.mirrored.localStatuses,
      storageRequests: local.storageRequests,
    }
    await checkLocalLog(left, assert)
    await breakLocalLogChecks(left, assert)
  }
}

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-smoke-local-'))
const children: ChildProcess[] = []
const listening: http.Server[] = []
const started = Date.now()

main(folder, children, listening)
  .catch((err) => {
    console.error('\nFatal:', err instanceof Error ? err.message : err)
    failed++
  })
  .finally(() => {
    for (const child of children) child.kill()
    for (const server of listening) server.close()
    fs.rmSync(folder, { recursive: true, force: true })
    if (failed > 0) for (const line of whatElseTheServersPrinted) console.log(`  server: ${line}`)
    console.log(`\nResults: ${passed} passed, ${failed} failed, in ${Math.round((Date.now() - started) / 1000)}s`)
    process.exit(failed > 0 ? 1 : 0)
  })
