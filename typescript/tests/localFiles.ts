/**
 * While the local log file is written, an entry's files are saved beside it and Storage is
 * neither written nor read. Each case is a process of its own with a fake Storage on a local
 * port that records every request it gets.
 *
 * Run: npx tsx tests/localFiles.ts
 */

import { spawn } from 'child_process'
import fs from 'fs'
import http from 'http'
import path from 'path'
import type { AddressInfo } from 'net'
import { assert, reportResults } from './testHelpers.js'
import { TYPESCRIPT_NODE_ARGS } from './typeScriptProcess.js'
import { runFsl, tempProject } from './logsHelpers.js'

const APP = path.join(process.cwd(), 'tests', 'localFilesApp.ts')
const NAME_CASES = path.join(process.cwd(), '..', 'go', 'testdata', 'localfiles', 'names.jsonl')
const BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 1])

const storageRequests: string[] = []
let storageAddress = ''

interface Ran {
  cwd: string
  logDir: string
  stdout: string
  stderr: string
  requests: string[]
}

function runApp(scenario: string, variables: Record<string, string> = {}, cwd = tempProject()): Promise<Ran> {
  const logDir = path.join(cwd, '.fsl-logs')
  const env: NodeJS.ProcessEnv = { ...process.env }
  for (const name of ['FUNCTIONS_EMULATOR', 'K_SERVICE', 'NODE_ENV', 'FIREBASE_CONFIG', 'FIREBASE_STORAGE_EMULATOR_HOST']) delete env[name]
  Object.assign(env, { STORAGE_EMULATOR_HOST: storageAddress, FSL_NAME_CASES: NAME_CASES }, variables)
  const before = storageRequests.length
  const child = spawn(process.execPath, [...TYPESCRIPT_NODE_ARGS, APP, scenario, logDir], { cwd, env })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  return new Promise((resolve, reject) => {
    child.on('close', (status) => {
      if (status !== 0) reject(new Error(`${scenario} exited ${status}: ${stderr}`))
      else resolve({ cwd, logDir, stdout, stderr, requests: storageRequests.slice(before) })
    })
  })
}

function entriesIn(logDir: string, file = 'dev.jsonl'): Record<string, any>[] {
  return fs.readFileSync(path.join(logDir, file), 'utf-8').trim().split('\n').map((line) => JSON.parse(line))
}

const filesOf = (ran: Ran, logId: string) => path.join(ran.logDir, 'attachments', logId)

async function testFilesStayOnTheMachine() {
  console.log('\nTest: from an app and from the server, a file is on disk and Storage gets no request')
  for (const [name, variables] of [['development', {}], ['emulator', { FUNCTIONS_EMULATOR: 'true' }]] as const) {
    const ran = await runApp('files', variables)
    const entries = entriesIn(ran.logDir)
    assert(`${name}: two entries`, entries.length === 2, ran.stderr)
    for (const [i, from] of ['app', 'server'].entries()) {
      const { logId, hasAttachments } = entries[i].labels
      assert(`${name}, ${from}: hasAttachments`, hasAttachments === 'true')
      assert(`${name}, ${from}: the exact bytes`, fs.readFileSync(path.join(filesOf(ran, logId), 'screenshot.png')).equals(BYTES))
    }
    assert(`${name}: no request to Storage`, ran.requests.length === 0, ran.requests.join(', '))
    assert(`${name}: no warning`, !ran.stderr.includes('[fsl]'), ran.stderr)

    const { logId } = entries[0].labels
    const listed = await runFsl(['attachments', logId, '--local'], { cwd: ran.cwd })
    const expected = JSON.stringify({ name: 'screenshot.png', savedTo: path.join('.fsl-logs', 'attachments', logId, 'screenshot.png') })
    assert(`${name}: fsl logs attachments --local names the file`, listed.code === 0 && listed.stdout.join('\n') === expected, listed.stdout.concat(listed.stderr).join('\n'))
    assert(`${name}: and asks no cloud`, listed.gcloudCalls.length === 0 && listed.cloudRequests.length === 0)
  }
}

async function testADeployedServerSavesToStorage() {
  console.log('\nTest: with K_SERVICE set the same entries go to Storage')
  const ran = await runApp('files', { K_SERVICE: 'my-service' })
  assert('two uploads', ran.requests.filter((request) => request.startsWith('POST /upload/storage/v1/b/no-such-bucket/o')).length === 2, ran.requests.join(', '))
  assert('no folder', !fs.existsSync(ran.logDir))
}

async function testNamesFromAStranger() {
  console.log('\nTest: no name writes outside its entry\'s folder, and none overwrites another')
  const ran = await runApp('names')
  const cases = fs.readFileSync(NAME_CASES, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as { sent: string[]; saved: string[] })
  const entries = entriesIn(ran.logDir)
  cases.forEach(({ sent, saved }, i) => {
    const folder = filesOf(ran, entries[i].labels.logId)
    const found = fs.readdirSync(folder)
    const rightContent = saved.every((name, at) => found.includes(name) && fs.readFileSync(path.join(folder, name), 'utf-8') === String(at))
    assert(`${JSON.stringify(sent).slice(0, 60)}`, found.length === saved.length && rightContent, JSON.stringify(found))
  })
  const caseFolder = filesOf(ran, entries[cases.length].labels.logId)
  const contents = fs.readdirSync(caseFolder).map((name) => fs.readFileSync(path.join(caseFolder, name), 'utf-8')).sort()
  assert('two names that differ in case only are both there', JSON.stringify(contents) === '["lower","upper"]', JSON.stringify(contents))
  assert('nothing beside the entries\' folders', fs.readdirSync(path.join(ran.logDir, 'attachments')).length === entries.length)
  assert('nothing beside the log folder', fs.readdirSync(ran.cwd).join() === '.fsl-logs', fs.readdirSync(ran.cwd).join())
}

async function testAFailedSaveKeepsTheEntry() {
  console.log('\nTest: a file that cannot be saved is a warning, and the entry is written')
  const ran = await runApp('failedSave')
  const [entry] = entriesIn(ran.logDir)
  assert('the entry is in the file', entry?.message === 'not saved')
  assert('with no hasAttachments', entry?.labels.hasAttachments === undefined)
  assert('a warning says so', ran.stderr.includes('[fsl] Failed to save an attachment'), ran.stderr)
  assert('the line is printed', ran.stderr.includes('"message":"not saved"'))
}

async function testATooLongEntry() {
  console.log('\nTest: a too long entry is whole in the local file, and no full copy is saved')
  const ran = await runApp('tooLong')
  const [first, second] = entriesIn(ran.logDir)
  const printed = ran.stderr.split('\n').filter((line) => line.startsWith('{')).map((line) => JSON.parse(line))
  assert('whole in the file', first.jsonPayload.context.text.length === 200_000)
  assert('the printed line has no hasAttachments', printed[0]['logging.googleapis.com/labels'].truncated === 'true' && printed[0]['logging.googleapis.com/labels'].hasAttachments === undefined)
  assert('but has it when a file was saved', printed[1]['logging.googleapis.com/labels'].hasAttachments === 'true' && second.labels.hasAttachments === 'true')
  assert('no full copy', !fs.existsSync(filesOf(ran, first.labels.logId)))
  assert('the warning says where the whole entry is', ran.stderr.includes(`The full entry was saved to ${path.join(ran.logDir, 'dev.jsonl')}.`), ran.stderr.slice(0, 400))
  assert('no request to Storage', ran.requests.length === 0)
}

async function testMapsAreNotAskedFor() {
  console.log('\nTest: the receiver reads sourcemaps/current/ only, and warns of no missing map')
  const cwd = tempProject()
  const embedded = path.join(cwd, 'sourcemaps', 'current')
  fs.mkdirSync(embedded, { recursive: true })
  const missing = await runApp('maps', {}, cwd)
  assert('no request to Storage', missing.requests.length === 0, missing.requests.join(', '))
  assert('no warning', !missing.stderr.includes('[fsl]'), missing.stderr)

  fs.writeFileSync(path.join(embedded, '.release'), 'another-release')
  fs.writeFileSync(path.join(embedded, 'app-LOCAL.js.map'), JSON.stringify({ version: 3, sources: ['src/cart.ts'], names: [], mappings: 'AAAA' }))
  fs.rmSync(path.join(cwd, '.fsl-logs'), { recursive: true, force: true })
  const found = await runApp('maps', {}, cwd)
  assert('the embedded map is still used', entriesIn(found.logDir)[0].jsonPayload.error.stack.includes('src/cart.ts:1:0'), entriesIn(found.logDir)[0].jsonPayload.error.stack)
  assert('with no request and no warning', found.requests.length === 0 && !found.stderr.includes('[fsl]'), found.stderr)

  const deployed = await runApp('maps', { K_SERVICE: 'my-service' }, cwd)
  assert('a deployed server asks Storage', deployed.requests.length > 0 && deployed.stderr.includes('[fsl]'), deployed.stderr)
}

async function testRotationDeletesTheFilesOfItsEntries() {
  console.log('\nTest: deleting a log file deletes the folders of its entries, and no other')
  const ran = await runApp('rotation')
  const logFiles = () => fs.readdirSync(ran.logDir).filter((name) => name.endsWith('.jsonl')).sort()
  const idsInLogs = () => logFiles().flatMap((file) => entriesIn(ran.logDir, file).map((entry) => entry.labels.logId as string))
  const folders = () => fs.readdirSync(path.join(ran.logDir, 'attachments')).sort()
  const downloaded = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
  const expected = () => [downloaded, ...idsInLogs()].sort()
  assert('two entries are left', idsInLogs().length === 2, logFiles().join())
  assert('their folders and the downloaded one stay', folders().join() === expected().join(), folders().join())

  await runApp('start', {}, ran.cwd)
  assert('a start rotates too', idsInLogs().length === 1 && folders().join() === expected().join(), `${logFiles()} ${folders()}`)

  const [oldest] = logFiles()
  const outside = path.join(ran.cwd, 'keep')
  fs.mkdirSync(outside)
  fs.appendFileSync(path.join(ran.logDir, oldest), 'not JSON\n{"labels":{"logId":"../../keep"}}\n{"labels":{"logId":".."}}\n')
  fs.writeFileSync(path.join(ran.logDir, 'dev.jsonl'), '{}\n')
  await new Promise((resolve) => setTimeout(resolve, 5))
  await runApp('start', {}, ran.cwd)
  assert('a logId that fsl did not write deletes nothing', fs.existsSync(outside) && folders().join() === downloaded, folders().join())
}

async function testAttachmentsWithNothingThere() {
  console.log('\nTest: fsl logs attachments --local says plainly that there is nothing')
  const cwd = tempProject()
  const noFolder = await runFsl(['attachments', '01JABC', '--local'], { cwd })
  assert('with no .fsl-logs/ it says so', noFolder.code === 1 && noFolder.stderr[0].includes('No .fsl-logs/ here'), noFolder.stderr.join())
  fs.mkdirSync(path.join(cwd, '.fsl-logs'))
  const none = await runFsl(['attachments', '01JABC', '--local'], { cwd })
  assert('an entry with no files', none.code === 0 && none.stdout.length === 0 && none.stderr.join() === 'No attachments for 01JABC.', none.stderr.join())
  const noBucket = await runFsl(['attachments', '01JABC'], { cwd })
  assert('the no-bucket error names --local', noBucket.stderr[0].includes('--local'))
}

async function main() {
  const storage = http.createServer((req, res) => {
    storageRequests.push(`${req.method} ${req.url}`)
    req.resume()
    req.on('end', () => {
      res.statusCode = req.method === 'POST' ? 200 : 404
      res.setHeader('Content-Type', 'application/json')
      res.end('{}')
    })
  })
  await new Promise<void>((resolve) => storage.listen(0, '127.0.0.1', resolve))
  storageAddress = `http://127.0.0.1:${(storage.address() as AddressInfo).port}`
  try {
    await testFilesStayOnTheMachine()
    await testADeployedServerSavesToStorage()
    await testNamesFromAStranger()
    await testAFailedSaveKeepsTheEntry()
    await testATooLongEntry()
    await testMapsAreNotAskedFor()
    await testRotationDeletesTheFilesOfItsEntries()
    await testAttachmentsWithNothingThere()
  } finally {
    storage.closeAllConnections()
    storage.close()
  }
  reportResults()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
