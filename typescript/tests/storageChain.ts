/**
 * The Storage chain: firebase-admin when it is set up, then a named bucket, then the
 * storageBucket of FIREBASE_CONFIG, then nothing.
 *
 * firebase-admin is an optional peer, and `/functions` has to work on a backend
 * without it (#39). Storage is resolved on first use down four steps — see
 * loadFirebaseAdminStorage in sourceMapCache.ts. The package is in this repo's
 * devDependencies, so "not installed" is staged with a require hook that refuses it.
 *
 * Storage is a fake on a local port, which records what reaches it, so no request leaves
 * the machine and each case can see where its file went.
 *
 * Runs with FUNCTIONS_EMULATOR unset: the attachment case goes through writeLog's
 * production branch, which is the one that writes the labels Cloud Logging sees.
 *
 * Run: npx tsx tests/storageChain.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset — the attachment case needs the production branch')
  process.exit(1)
}

import * as fs from 'fs'
import * as path from 'path'
import * as http from 'http'
import * as os from 'os'
import * as crypto from 'crypto'
import Module from 'module'
import type { AddressInfo } from 'net'
import { initializeApp, deleteApp, getApp } from 'firebase-admin/app'
import { getStorage } from 'firebase-admin/storage'
import { CRC32C } from '@google-cloud/storage'
import {
  getBucket,
  getSourceMap,
  storageSource,
  resetStorageResolution,
  clearSourceMapCache,
  resetSourceMapWarnings,
  resetAttachmentConfig,
  configureAttachments,
} from '../src/functions/sourceMapCache.js'
import { initLogger, writeLog, runCollectingSaves } from '../src/functions/logger.js'
import { embeddedDir, embeddedMapPath } from '../src/shared/paths.js'
import { assert, reportResults } from './testHelpers.js'

delete process.env.FIREBASE_CONFIG
delete process.env.FIREBASE_STORAGE_EMULATOR_HOST

const PROJECT = 'demo-storage-chain'
initLogger({ appId: 'chain', minSeverity: 'DEBUG' })

// --- staging "firebase-admin is not installed" ---

type Load = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Load }
const realLoad = loader._load

/** Refuse firebase-admin until the returned function is called. */
function blockFirebaseAdmin(): () => void {
  loader._load = function (request, parent, isMain) {
    if (request.startsWith('firebase-admin')) {
      throw Object.assign(new Error(`Cannot find module '${request}'`), { code: 'MODULE_NOT_FOUND' })
    }
    return realLoad.call(this, request, parent, isMain)
  }
  return () => {
    loader._load = realLoad
  }
}

function withoutFirebaseAdmin<T>(fn: () => T): T {
  const restore = blockFirebaseAdmin()
  try {
    return fn()
  } finally {
    restore()
  }
}

function captureWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
  try {
    return { result: fn(), warnings }
  } finally {
    console.warn = realWarn
  }
}

// --- a fake Storage ---

const SOURCE_MAP = JSON.stringify({ version: 3, sources: ['stored.ts'], names: [], mappings: '' })
const requests: string[] = []

function checksumsOf(body: Buffer): { crc32c: string; md5Hash: string } {
  const crc = new CRC32C()
  crc.update(body)
  return { crc32c: crc.toString(), md5Hash: crypto.createHash('md5').update(body).digest('base64') }
}

const fakeStorage = http.createServer((req, res) => {
  const chunks: Buffer[] = []
  req.on('data', (chunk: Buffer) => chunks.push(chunk))
  req.on('end', () => {
    const url = decodeURIComponent(req.url ?? '')
    requests.push(`${req.method} ${url}`)
    if (req.method === 'POST' && url.includes('uploadType=resumable')) {
      res.writeHead(200, { location: `http://${req.headers.host}/session` }).end()
    } else if (url.includes('alt=media')) {
      res.writeHead(200, { 'x-goog-hash': `crc32c=${checksumsOf(Buffer.from(SOURCE_MAP)).crc32c}` }).end(SOURCE_MAP)
    } else {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(checksumsOf(Buffer.concat(chunks))))
    }
  })
})

async function startFakeStorage(): Promise<void> {
  await new Promise<void>((resolve) => fakeStorage.listen(0, '127.0.0.1', resolve))
  process.env.STORAGE_EMULATOR_HOST = `http://127.0.0.1:${(fakeStorage.address() as AddressInfo).port}`
}

// --- one entry with a file, or one stack to map ---

interface Outcome {
  labels: Record<string, string> | undefined
  warnings: string[]
  requests: string[]
}

async function write(message: string, attachments?: Record<string, string>): Promise<Outcome> {
  requests.length = 0
  const lines: string[] = []
  const warnings: string[] = []
  const realOut = process.stdout.write.bind(process.stdout)
  const realErr = process.stderr.write.bind(process.stderr)
  const realWarn = console.warn
  const grab = ((chunk: unknown) => (lines.push(String(chunk)), true)) as typeof process.stdout.write
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
  try {
    const saves: Promise<void>[] = []
    runCollectingSaves(saves, () => {
      process.stdout.write = grab
      process.stderr.write = grab
      try {
        writeLog({ message, severity: 'INFO', labels: { appId: 'chain' } as never, attachments })
      } finally {
        process.stdout.write = realOut
        process.stderr.write = realErr
      }
    })
    await Promise.all(saves)
  } finally {
    console.warn = realWarn
  }
  const entry = lines
    .join('')
    .split('\n')
    .filter((l) => l.startsWith('{'))
    .map((l) => JSON.parse(l) as Record<string, unknown>)
    .find((e) => String(e.message).startsWith(message.slice(0, 10)))
  return {
    labels: entry?.['logging.googleapis.com/labels'] as Record<string, string> | undefined,
    warnings,
    requests: [...requests],
  }
}

const writeAttachment = () => write('chain attachment', { note: Buffer.from('hi').toString('base64') })
const writeLongLine = () => write(`long line ${'x'.repeat(200_000)}`)

const filePaths = [
  { kind: 'an attachment', write: writeAttachment, object: '/note' },
  { kind: 'the full copy of a long line', write: writeLongLine, object: '/fsl-overflow.json' },
]

let lookups = 0
async function lookUpMap(bucketName?: string) {
  requests.length = 0
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
  try {
    const map = await getSourceMap(`release-${++lookups}`, 'app-STORED.js', bucketName)
    return { map, warnings, requests: [...requests] }
  } finally {
    console.warn = realWarn
  }
}

function assertFilesReach(bucket: string, row: string) {
  return async () => {
    for (const { kind, write: writeFile, object } of filePaths) {
      const { labels, warnings, requests: sent } = await writeFile()
      assert(`${row}: ${kind} is claimed`, labels?.hasAttachments === 'true', `got ${labels?.hasAttachments}`)
      assert(
        `${row}: ${kind} is saved to ${bucket}`,
        sent.some((r) => r.includes(`/b/${bucket}/o`) && r.includes(object)),
        sent.join('\n'),
      )
      assert(
        `${row}: ${kind} warns of no failure`,
        !warnings.some((w) => w.includes('No Storage') || w.includes('failed')),
        warnings.join('\n'),
      )
    }
  }
}

async function assertMapComesFrom(bucket: string, row: string, named?: string) {
  const { map, warnings, requests: sent } = await lookUpMap(named)
  assert(`${row}: the source map is read`, map?.sources?.[0] === 'stored.ts', warnings.join('\n'))
  assert(`${row}: the source map is read from ${bucket}`, sent.some((r) => r.includes(`/b/${bucket}/o/`)), sent.join('\n'))
}

function freshChain() {
  resetAttachmentConfig()
  resetStorageResolution()
  resetSourceMapWarnings()
  clearSourceMapCache()
}

// --- the three steps ---

function usesTheClientOfFirebaseAdmin(bucketName: string): boolean {
  return getBucket(bucketName)?.storage === getStorage().bucket(bucketName).storage
}

async function testNoAppAndNoBucket() {
  console.log('\nTest: no initializeApp() and no bucket named — one warning, and no hasAttachments')
  freshChain()
  assert('the source is none', storageSource() === 'none')
  const first = await writeAttachment()
  const second = await writeLongLine()
  const third = await writeAttachment()
  const warnings = [...first.warnings, ...second.warnings, ...third.warnings]
  assert(
    'the warning names the cause',
    warnings.includes('[fsl] No Storage: firebase-admin is installed but initializeApp() was not called, and no bucket is named.'),
    warnings.join('\n'),
  )
  assert('the warning names the fix', warnings.some((w) => w.includes('or call initializeApp().')))
  assert('it is warned once, not per entry', warnings.filter((w) => w.includes('No Storage')).length === 1)
  assert('nothing else of firebase-admin is printed', !warnings.some((w) => w.includes('default Firebase app')), warnings.join('\n'))
  for (const [kind, outcome] of [['an attachment', first], ['the full copy', second]] as const) {
    assert(`${kind}: the line is written`, outcome.labels !== undefined)
    assert(`${kind}: hasAttachments is absent`, outcome.labels?.hasAttachments === undefined)
    assert(`${kind}: nothing is sent`, outcome.requests.length === 0, outcome.requests.join('\n'))
  }
  const lookup = await lookUpMap()
  assert('the source map is a miss', lookup.map === null)
  assert(
    'the miss says why Storage is not available',
    lookup.warnings.some((w) => w.includes('storage:  not available (initializeApp() not called, no bucket named)')),
    lookup.warnings.join('\n'),
  )
  assert('the miss prints no error of firebase-admin', !lookup.warnings.some((w) => w.includes('default Firebase app')))
}

async function testNoAppAndANamedBucket(row: string) {
  console.log(`\nTest: ${row}, a bucket named — @google-cloud/storage opens it`)
  freshChain()
  configureAttachments({ bucket: 'named-bucket' })
  assert(`${row}: the source is google-cloud-storage`, storageSource('named-bucket') === 'google-cloud-storage')
  await assertFilesReach('named-bucket', row)()
  await assertMapComesFrom('named-bucket', row, 'named-bucket')
}

const configOf = (storageBucket: unknown) => JSON.stringify({ projectId: PROJECT, storageBucket })

async function withEnvironment(changes: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const before = Object.fromEntries(Object.keys(changes).map((name) => [name, process.env[name]]))
  const set = (values: Record<string, string | undefined>) => {
    for (const [name, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
  set(changes)
  try {
    await fn()
  } finally {
    set(before)
  }
}

async function assertDefaultBucketIsUsed(row: string) {
  assert(`${row}: the source is google-cloud-storage`, storageSource() === 'google-cloud-storage')
  await assertFilesReach('configured-bucket', row)()
  await assertMapComesFrom('configured-bucket', row)
}

async function assertThereIsNoStorage(row: string) {
  assert(`${row}: the source is none`, storageSource() === 'none')
  const { labels, requests: sent } = await writeAttachment()
  assert(`${row}: the line is written`, labels !== undefined)
  assert(`${row}: hasAttachments is absent`, labels?.hasAttachments === undefined)
  assert(`${row}: nothing is sent`, sent.length === 0, sent.join('\n'))
}

async function testNoAppAndTheBucketOfFirebaseConfig() {
  console.log('\nTest: no initializeApp() and no bucket named — the storageBucket of FIREBASE_CONFIG')
  const file = path.join(os.tmpdir(), `fsl-storage-chain-${process.pid}.json`)
  fs.writeFileSync(file, configOf('configured-bucket'))
  for (const [row, config] of [['config as JSON', configOf('configured-bucket')], ['config as a file', file]]) {
    freshChain()
    await withEnvironment({ FIREBASE_CONFIG: config }, () => assertDefaultBucketIsUsed(row))
  }
  fs.rmSync(file)

  const unusable: [string, string][] = [
    ['broken JSON', '{"storageBucket": '],
    ['a file that is not there', file],
    ['a folder', os.tmpdir()],
    ['no storageBucket', JSON.stringify({ projectId: PROJECT })],
    ['an empty storageBucket', configOf('')],
    ['a storageBucket that is no text', configOf(7)],
  ]
  for (const [row, config] of unusable) {
    freshChain()
    await withEnvironment({ FIREBASE_CONFIG: config }, () => assertThereIsNoStorage(row))
  }

  freshChain()
  await withEnvironment({ FIREBASE_CONFIG: configOf('configured-bucket') }, async () => {
    configureAttachments({ bucket: 'named-bucket' })
    await assertFilesReach('named-bucket', 'named before FIREBASE_CONFIG')()
  })
}

async function testFirebaseConfigInTheEmulator() {
  console.log('\nTest: in the emulator, FIREBASE_CONFIG opens a bucket of the Storage emulator only')
  const fakeHost = process.env.STORAGE_EMULATOR_HOST as string
  const inTheEmulator = { FIREBASE_CONFIG: configOf('configured-bucket'), FUNCTIONS_EMULATOR: 'true' }

  freshChain()
  await withEnvironment({ ...inTheEmulator, STORAGE_EMULATOR_HOST: undefined }, () => {
    assert('no Storage emulator: the source is none', storageSource() === 'none')
    const { result } = captureWarnings(() => getBucket())
    assert('no Storage emulator: there is no bucket', result === null)
  })

  freshChain()
  await withEnvironment(inTheEmulator, () => assertDefaultBucketIsUsed('Storage emulator'))

  for (const emulated of [{}, { FUNCTIONS_EMULATOR: 'true' }]) {
    const row = `only FIREBASE_STORAGE_EMULATOR_HOST${'FUNCTIONS_EMULATOR' in emulated ? ', Functions emulator' : ''}`
    freshChain()
    const changes = {
      FIREBASE_CONFIG: configOf('configured-bucket'),
      STORAGE_EMULATOR_HOST: undefined,
      FIREBASE_STORAGE_EMULATOR_HOST: new URL(fakeHost).host,
      ...emulated,
    }
    await withEnvironment(changes, async () => {
      const endpoint = (getBucket()?.storage as { apiEndpoint?: string } | undefined)?.apiEndpoint
      assert(`${row}: the client is the emulator's`, endpoint === fakeHost, `got ${endpoint}`)
      if (endpoint !== fakeHost) return
      await assertDefaultBucketIsUsed(row)
    })
  }

  freshChain()
  await withEnvironment(
    { FIREBASE_CONFIG: configOf('configured-bucket'), STORAGE_EMULATOR_HOST: undefined, FIREBASE_STORAGE_EMULATOR_HOST: fakeHost },
    () => {
      assert('an emulator host with a protocol: the source is none', storageSource() === 'none')
    },
  )
}

async function testAppBeforeFirebaseConfig() {
  console.log('\nTest: initializeApp() after a bucket was opened from FIREBASE_CONFIG — the app is used')
  freshChain()
  await withEnvironment({ FIREBASE_CONFIG: configOf('configured-bucket') }, async () => {
    assert('the source is firebase-admin', storageSource() === 'firebase-admin')
    assert("the bucket is the app's", getBucket()?.name === 'default-bucket', `got ${getBucket()?.name}`)
    await assertFilesReach('default-bucket', 'app before FIREBASE_CONFIG')()
  })
}

async function testAppWithoutDefaultBucket() {
  console.log('\nTest: initializeApp() with no storageBucket and no bucket named — the error is reported')
  freshChain()
  for (const { kind, write: writeFile } of filePaths) {
    const { labels, warnings } = await writeFile()
    assert(`${kind}: hasAttachments is absent`, labels !== undefined && labels.hasAttachments === undefined)
    assert(
      `${kind}: firebase-admin's error is reported`,
      warnings.some((w) => w.startsWith('[fsl] Log attachment upload failed:') && w.includes('Bucket name not specified')),
      warnings.join('\n'),
    )
  }
  const lookup = await lookUpMap()
  assert(
    'the source map reports the error',
    lookup.warnings.some((w) => w.startsWith('[fsl] Failed to load Storage map') && w.includes('Bucket name not specified')),
    lookup.warnings.join('\n'),
  )
}

async function testAppAndANamedBucket() {
  console.log('\nTest: initializeApp() and a bucket named — firebase-admin is used')
  freshChain()
  configureAttachments({ bucket: 'named-bucket' })
  assert('the source is firebase-admin', storageSource('named-bucket') === 'firebase-admin')
  assert("firebase-admin's client opens the bucket", usesTheClientOfFirebaseAdmin('named-bucket'))
  await assertFilesReach('named-bucket', 'app, named')()
  await assertMapComesFrom('named-bucket', 'app, named', 'named-bucket')
}

async function testAppAndItsDefaultBucket() {
  console.log('\nTest: initializeApp() with a storageBucket and none named — the default bucket is used')
  freshChain()
  await assertFilesReach('default-bucket', 'app, default')()
  await assertMapComesFrom('default-bucket', 'app, default')
}

function testNamedBucketWithoutFirebaseAdmin() {
  console.log('\nTest: step 2 — without firebase-admin, a named bucket uses @google-cloud/storage')
  freshChain()
  withoutFirebaseAdmin(() => {
    assert('the source is google-cloud-storage', storageSource('chain-bucket') === 'google-cloud-storage')
    const { result: bucket, warnings } = captureWarnings(() => getBucket('chain-bucket'))
    assert('the bucket resolves', bucket?.name === 'chain-bucket', `got ${bucket?.name}`)
    assert('nothing is warned', warnings.length === 0, warnings.join('\n'))
  })
}

function testNoStorageWarnsOnce() {
  console.log('\nTest: step 3 — no firebase-admin and no bucket: null, and one warning')
  freshChain()
  withoutFirebaseAdmin(() => {
    assert('the source is none', storageSource(undefined) === 'none')
    const { result, warnings } = captureWarnings(() => [getBucket(undefined), getBucket(undefined)])
    assert('there is no bucket', result[0] === null && result[1] === null)
    assert('the warning names the cause', warnings[0]?.includes('firebase-admin is not installed and no bucket is named'))
    assert('it is warned once, not per call', warnings.filter((w) => w.includes('No Storage')).length === 1)
  })
}

async function testEmbeddedMapsStillResolveWithoutStorage() {
  console.log('\nTest: step 3 — the embedded map still resolves; a missing one says Storage is unavailable')
  freshChain()
  const fixture = 'app-CHAIN1.js'
  fs.mkdirSync(embeddedDir(process.cwd()), { recursive: true })
  fs.writeFileSync(
    embeddedMapPath(process.cwd(), fixture),
    JSON.stringify({ version: 3, sources: ['chain.ts'], names: [], mappings: '' }),
  )
  const restore = blockFirebaseAdmin()
  try {
    const warnings: string[] = []
    const realWarn = console.warn
    console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '))
    try {
      const embedded = await getSourceMap('any-release', fixture)
      assert('the embedded map resolves', embedded?.sources?.[0] === 'chain.ts')
      const missing = await getSourceMap('old-release', 'app-MISSING.js')
      assert('a missing map is null, not a throw', missing === null)
      assert(
        'the miss says Storage is not available',
        warnings.some((w) => w.includes('storage:  not available')),
        warnings.join('\n'),
      )
    } finally {
      console.warn = realWarn
    }
  } finally {
    restore()
    fs.rmSync(embeddedMapPath(process.cwd(), fixture), { force: true })
  }
}

async function testFilesDroppedWithoutFirebaseAdmin() {
  console.log('\nTest: step 3 — a file is dropped, the entry is kept, and not labelled')
  for (const { kind, write: writeFile } of filePaths) {
    freshChain()
    const restore = blockFirebaseAdmin()
    try {
      const { labels, warnings } = await writeFile()
      assert(`${kind}: the entry is written`, labels !== undefined)
      assert(`${kind}: hasAttachments is not claimed`, labels?.hasAttachments === undefined, `got ${labels?.hasAttachments}`)
      assert(`${kind}: the reason is warned`, warnings.some((w) => w.includes('firebase-admin is not installed')))
    } finally {
      restore()
    }
  }
}

async function run() {
  await startFakeStorage()

  testNamedBucketWithoutFirebaseAdmin()
  testNoStorageWarnsOnce()
  await testEmbeddedMapsStillResolveWithoutStorage()
  await testFilesDroppedWithoutFirebaseAdmin()

  await testNoAppAndNoBucket()
  await testNoAppAndANamedBucket('no app')
  await testNoAppAndTheBucketOfFirebaseConfig()
  await testFirebaseConfigInTheEmulator()

  initializeApp({ projectId: PROJECT }, 'not-the-default')
  await testNoAppAndANamedBucket('only a named app')

  initializeApp({ projectId: PROJECT })
  console.log('\nTest: initializeApp() after the first entry')
  assert('later uses take firebase-admin', storageSource() === 'firebase-admin')
  await testAppWithoutDefaultBucket()
  await testAppAndANamedBucket()

  await deleteApp(getApp())
  initializeApp({ projectId: PROJECT, storageBucket: 'default-bucket' })
  await testAppAndItsDefaultBucket()
  await testAppBeforeFirebaseConfig()

  fakeStorage.closeAllConnections()
  fakeStorage.close()
  fs.rmSync(path.join(process.cwd(), 'sourcemaps'), { recursive: true, force: true })
  reportResults()
}

run()
