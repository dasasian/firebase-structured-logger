import { createHash } from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import type * as FirebaseAdminStorage from 'firebase-admin/storage'
import type * as CloudStorage from '@google-cloud/storage'
import type { Bucket } from '@google-cloud/storage'
import type { EncodedSourceMap } from '@jridgewell/trace-mapping'
import { embeddedMapPath, embeddedMarkerPath, storageMapPath } from '../shared/paths.js'
import { forgetAnswers } from './answerCache'
import { localLogFolder } from './localFiles'

/**
 * OPTIONAL PEER — firebase-admin is loaded lazily, on purpose.
 *
 * Storage is needed for two things only: maps of releases older than the deployed one,
 * and attachments. A top-level import made the whole `/functions` entry point fail on
 * `require` on a backend without firebase-admin, even one that never touches Storage
 * (#39). So Storage is resolved on first use, down a chain:
 *
 *   1. firebase-admin installed and set up  -> its Storage, and its default bucket
 *   2. otherwise, a bucket named           -> @google-cloud/storage with that bucket
 *   3. otherwise, FIREBASE_CONFIG has one   -> @google-cloud/storage with its storageBucket
 *   4. none of these                       -> no Storage; warned once, see warnNoStorage
 *
 * "Set up" means that initializeApp() has made the default app. It is asked at each use,
 * because an app can log before it calls initializeApp().
 *
 * Cloud Functions sets FIREBASE_CONFIG, so step 3 finds the default bucket there.
 * @google-cloud/storage is a regular dependency (the `fsl` CLI uses it); it is loaded
 * lazily too, because it is heavy and many instances never need it.
 *
 * `require` rather than `await import`: `getBucket` is synchronous, and in this
 * CommonJS build a dynamic import compiles to `require` anyway.
 */
function loadFirebaseAdminStorage(): typeof FirebaseAdminStorage | null {
  try {
    return require('firebase-admin/storage') as typeof FirebaseAdminStorage
  } catch {
    return null
  }
}

function loadCloudStorage(): typeof CloudStorage {
  return require('@google-cloud/storage') as typeof CloudStorage
}

/** Which step of the chain Storage resolves to. */
export type StorageSource = 'firebase-admin' | 'google-cloud-storage' | 'none'

function lacksDefaultApp(admin: typeof FirebaseAdminStorage): boolean {
  try {
    admin.getStorage()
    return false
  } catch (err) {
    return (err as { code?: unknown }).code === 'app/no-app'
  }
}

// undefined = not yet resolved. Resolved once: a package is either installed or not
// for the life of the process, and this sits on the per-error path.
let adminStorage: typeof FirebaseAdminStorage | null | undefined
let cloudStorage: CloudStorage.Storage | undefined

function resolveAdminStorage(): typeof FirebaseAdminStorage | null {
  if (adminStorage === undefined) adminStorage = loadFirebaseAdminStorage()
  return adminStorage
}

function adminStorageWithAnApp(): typeof FirebaseAdminStorage | null {
  const admin = resolveAdminStorage()
  return admin && !lacksDefaultApp(admin) ? admin : null
}

function storageBucketOfFirebaseConfig(): string | undefined {
  try {
    const config = process.env.FIREBASE_CONFIG
    if (!config) return undefined
    const json = config.startsWith('{') ? config : fs.readFileSync(config, 'utf8')
    const { storageBucket } = JSON.parse(json) as { storageBucket?: unknown }
    return typeof storageBucket === 'string' && storageBucket !== '' ? storageBucket : undefined
  } catch {
    return undefined
  }
}

function defaultBucketWithoutAnApp(): string | undefined {
  const firebaseEmulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST
  if (!process.env.STORAGE_EMULATOR_HOST) {
    const wouldReachARealBucket = firebaseEmulatorHost
      ? firebaseEmulatorHost.includes('://')
      : process.env.FUNCTIONS_EMULATOR === 'true'
    if (wouldReachARealBucket) return undefined
  }
  return storageBucketOfFirebaseConfig()
}

function sharedCloudStorage(): CloudStorage.Storage {
  cloudStorage ??= new (loadCloudStorage().Storage)()
  return cloudStorage
}

function cloudStorageForTheDefaultBucket(): CloudStorage.Storage {
  const firebaseEmulatorHost = process.env.FIREBASE_STORAGE_EMULATOR_HOST
  if (!firebaseEmulatorHost || process.env.STORAGE_EMULATOR_HOST) return sharedCloudStorage()
  return new (loadCloudStorage().Storage)({ apiEndpoint: `http://${firebaseEmulatorHost}` })
}

/** Which step of the chain a lookup for `bucketName` would take. */
export function storageSource(bucketName = defaultBucket): StorageSource {
  if (adminStorageWithAnApp()) return 'firebase-admin'
  return bucketName || defaultBucketWithoutAnApp() ? 'google-cloud-storage' : 'none'
}

/**
 * The most memory the maps in the Storage cache take, the least recently used going first. A
 * map is kept parsed and not decoded, and counted at twice its text: what it takes when its
 * strings need two bytes a character, where most take little more than one.
 */
const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MEMORY_PER_BYTE_OF_A_PARSED_MAP = 2

interface CacheEntry {
  map: EncodedSourceMap
  bytes: number
}

const MAP_NOT_THERE_BELIEVED_MS = 10 * 60_000
const FAILED_READ_BELIEVED_MS = 60_000
const FAILED_READ_SAID_AGAIN_MS = 60 * 60_000
const MAP_READ_LIMIT_MS = 10_000
const LISTED_AT_MOST = 1000

/**
 * A time for each of the last keys given, the oldest going first. A key is kept as its hash, so
 * that a sender's own words take no more room than any other key.
 */
class RecentTimes {
  private readonly times = new Map<string, number>()

  get size(): number {
    return this.times.size
  }

  get(key: string): number | undefined {
    return this.times.get(hashOf(key))
  }

  set(key: string, time: number): void {
    const hash = hashOf(key)
    this.times.delete(hash)
    this.times.set(hash, time)
    if (this.times.size > LISTED_AT_MOST) this.times.delete(this.times.keys().next().value!)
  }

  clear(): void {
    this.times.clear()
  }
}

function hashOf(key: string): string {
  return createHash('sha256').update(key).digest('base64')
}

const notFetchedUntil = new RecentTimes()
const warnedAt = new RecentTimes()
const reading = new Map<string, Promise<EncodedSourceMap | null>>()

function isToBeSaid(key: string, againAfterMs = Infinity): boolean {
  const said = warnedAt.get(key)
  if (said !== undefined && Date.now() - said < againAfterMs) return false
  warnedAt.set(key, Date.now())
  return true
}

const cache = new Map<string, CacheEntry>()
let cacheBytes = 0

/** Read, moving the entry to the most-recent position. A null map is one not to ask for yet. */
function cacheGet(key: string): CacheEntry | { map: null } | undefined {
  const entry = cache.get(key)
  if (!entry) return (notFetchedUntil.get(key) ?? 0) > Date.now() ? { map: null } : undefined
  cache.delete(key)
  cache.set(key, entry)
  return entry
}

function cacheSet(key: string, map: EncodedSourceMap | null, bytes: number): void {
  if (map === null) {
    notFetchedUntil.set(key, Date.now() + MAP_NOT_THERE_BELIEVED_MS)
    return
  }

  const existing = cache.get(key)
  if (existing) cacheBytes -= existing.bytes

  cache.set(key, { map, bytes })
  cacheBytes += bytes

  for (const [k, entry] of cache) {
    if (cacheBytes <= MAX_CACHE_BYTES) break
    if (k === key) continue
    cache.delete(k)
    cacheBytes -= entry.bytes
  }
}

/**
 * Test-only handle on the cache internals. Not exported from the package entry
 * point, so it is not public API — the eviction policy is worth asserting
 * directly rather than inferring from behaviour through a live bucket.
 */
export const __cacheForTests = {
  get: (key: string) => cacheGet(key),
  set: (key: string, map: EncodedSourceMap | null, bytes: number) => cacheSet(key, map, bytes),
  clear: () => clearSourceMapCache(),
  clearMapsButNotAnswers: () => clearMaps(),
  stats: () => ({
    entries: cache.size,
    bytes: cacheBytes,
    limit: MAX_CACHE_BYTES,
    notFetched: notFetchedUntil.size,
    warned: warnedAt.size,
    embedded: embeddedCache.size,
  }),
}

/**
 * Embedded (deployed release) maps, keyed by bundle filename.
 *
 * It holds only the files that are there, so it is bounded by the one deployed
 * build. A name with no file is not kept: a sender chooses it.
 */
const embeddedCache = new Map<string, EncodedSourceMap | null>()

// Which release the embedded maps belong to, written by
// `fsl upload-sourcemaps --embed-sourcemaps`. undefined = not yet read,
// null = no marker (older deploys, or embedding was never used).
let embeddedRelease: string | null | undefined

// Process-wide fallback bucket. Used by writeLog() for attachments, which has
// no per-handler config to draw on. Source-map lookups do NOT rely on this —
// they take the bucket explicitly, so two handlers configured with different
// buckets cannot silently resolve to whichever was constructed last.
let defaultBucket: string | undefined

export function configureSourceMapBucket(bucketName: string): void {
  defaultBucket = bucketName
}

/**
 * Where attachments are written.
 *
 * Global on purpose, and global in the API so the shape does not lie. The
 * upload happens in `writeLog`, which is reached from every log call — including
 * `logError()` inside a handler that never went through `createClientLogHandler`
 * — so there is no per-instance config for it to read. Accepting this as a field
 * on the handler would let a second handler silently retarget the first's
 * attachments, which is the module-scoped-state trap in CLAUDE.md.
 *
 * Unset fields keep today's behaviour: the bucket falls back to
 * `configureSourceMapBucket`'s value and then to the project default, and the
 * prefix to `logAttachments/`. Never calling this changes nothing.
 *
 * The project default is that of the app `initializeApp()` set up, and with no such app
 * the `storageBucket` of `FIREBASE_CONFIG`, which Cloud Functions sets.
 *
 * The log receivers and `withLogging` end a request only once the files its logs saved are
 * saved, or after 10 seconds, because a server can lose the CPU once it has answered.
 * `answerBeforeSaved: true` turns that wait off, for a server whose CPU is always allocated
 * or an answer that must never wait.
 */
export function configureAttachments(options: { bucket?: string; prefix?: string; answerBeforeSaved?: boolean }): void {
  if (options.bucket !== undefined) attachmentBucket = options.bucket
  if (options.prefix !== undefined) attachmentPrefix = options.prefix
  if (options.answerBeforeSaved !== undefined) answerBeforeSaved = options.answerBeforeSaved
}

let attachmentBucket: string | undefined
let attachmentPrefix: string | undefined
let answerBeforeSaved = false

/** Whether a request ends without waiting for its files. */
export function answersBeforeSaved(): boolean {
  return answerBeforeSaved
}

/**
 * Bucket for attachments: explicit, then the source-map bucket, then the project
 * default. Null when there is no Storage at all — see loadFirebaseAdminStorage.
 */
export function getAttachmentBucket(): Bucket | null {
  return getBucket(attachmentBucket ?? defaultBucket)
}

/** Prefix for attachments, defaulting to the documented one. */
export function getAttachmentPrefix(): string | undefined {
  return attachmentPrefix
}

/** Reset attachment config. Tests only — production configures once at module load. */
export function resetAttachmentConfig(): void {
  attachmentBucket = undefined
  attachmentPrefix = undefined
  answerBeforeSaved = false
}

/**
 * Resolve the configured Storage bucket, falling back to the project default — or
 * null when the chain ends with no Storage (see loadFirebaseAdminStorage).
 *
 * The return type is spelled out rather than inferred: without it the emitted
 * `.d.ts` would need to name `Bucket` from a path inside `node_modules`, which
 * TypeScript 7 rejects as non-portable (TS2883).
 *
 * firebase-admin throws from here, synchronously, when it is set up with no default
 * bucket and none is named; callers on the per-error path treat that as a miss.
 */
export function getBucket(bucketName = defaultBucket): Bucket | null {
  const admin = adminStorageWithAnApp()
  if (admin) return bucketName ? admin.getStorage().bucket(bucketName) : admin.getStorage().bucket()
  if (bucketName) return sharedCloudStorage().bucket(bucketName)
  const defaultOfTheProject = defaultBucketWithoutAnApp()
  if (defaultOfTheProject) return cloudStorageForTheDefaultBucket().bucket(defaultOfTheProject)
  warnNoStorage()
  return null
}

let warnedNoStorage = false

/**
 * Say once that there is no Storage, and what that costs. Nothing fails without it —
 * which is exactly why it has to be said: errors from older releases simply stay
 * minified and attachments simply vanish.
 */
function warnNoStorage(): void {
  if (warnedNoStorage) return
  warnedNoStorage = true
  const [cause, otherFix] = resolveAdminStorage()
    ? ['is installed but initializeApp() was not called, and', 'call initializeApp()']
    : ['is not installed and', 'install firebase-admin']
  console.warn(`[fsl] No Storage: firebase-admin ${cause} no bucket is named.`)
  console.warn("[fsl]   Only the source maps embedded in this deploy resolve; errors from older")
  console.warn('[fsl]   releases stay minified, and attachments are dropped (the log entry is kept).')
  console.warn('[fsl]   Fix: name a bucket (createHttpLogHandler({ bucket }) or')
  console.warn(`[fsl]   configureAttachments({ bucket })), or ${otherFix}.`)
}

/** Forget which Storage the chain resolved to, and the warning. Tests only. */
export function resetStorageResolution(): void {
  adminStorage = undefined
  cloudStorage = undefined
  warnedNoStorage = false
}

/**
 * Load source map from embedded current release directory (instant for current release).
 * Result is memoised — this sits on the per-error hot path and the embedded maps
 * cannot change while the instance is alive.
 */
function loadEmbeddedSourceMap(fileName: string): EncodedSourceMap | null {
  const cached = embeddedCache.get(fileName)
  if (cached !== undefined) return cached

  const sourceMap = readEmbeddedSourceMap(fileName)
  if (sourceMap === undefined) return null
  embeddedCache.set(fileName, sourceMap)
  return sourceMap
}

/** The release the embedded maps were built from, or null if unmarked. */
function readEmbeddedRelease(): string | null {
  if (embeddedRelease !== undefined) return embeddedRelease
  try {
    const markerPath = embeddedMarkerPath(process.cwd())
    embeddedRelease = fs.existsSync(markerPath)
      ? fs.readFileSync(markerPath, 'utf-8').trim() || null
      : null
  } catch {
    embeddedRelease = null
  }
  return embeddedRelease
}

function readEmbeddedSourceMap(fileName: string): EncodedSourceMap | null | undefined {
  try {
    const mapPath = embeddedMapPath(process.cwd(), fileName)
    if (!fs.existsSync(mapPath)) return undefined
    return JSON.parse(fs.readFileSync(mapPath, 'utf-8')) as EncodedSourceMap
  } catch {
    return null
  }
}

/** The bucket and the folder a lookup of a map goes to, as far as fsl names them. */
export function mapLookupScope(bucketName?: string, prefix?: string): [string, string] {
  return [bucketName ?? defaultBucket ?? '', prefix ?? '']
}

function storageMapCacheKey(releaseId: string, fileName: string, bucketName?: string, prefix?: string): string {
  return [...mapLookupScope(bucketName, prefix), releaseId, fileName].join('/')
}

/**
 * Load source map from Firebase Storage (for older releases). `null`, with nothing asked,
 * while the local log file is written.
 */
export async function loadStorageSourceMap(
  releaseId: string,
  fileName: string,
  bucketName?: string,
  prefix?: string,
): Promise<EncodedSourceMap | null> {
  if (localLogFolder()) return null
  const cacheKey = storageMapCacheKey(releaseId, fileName, bucketName, prefix)
  const hit = cacheGet(cacheKey)
  if (hit) return hit.map

  let underWay = reading.get(cacheKey)
  if (!underWay) {
    underWay = readStorageMap(cacheKey, releaseId, fileName, bucketName, prefix).finally(() => reading.delete(cacheKey))
    reading.set(cacheKey, underWay)
  }
  return underWay
}

async function readStorageMap(
  cacheKey: string,
  releaseId: string,
  fileName: string,
  bucketName?: string,
  prefix?: string,
): Promise<EncodedSourceMap | null> {
  try {
    const bucket = getBucket(bucketName)
    if (!bucket) return null

    const content = await withinReadLimit(downloadIfThere(bucket, storageMapPath(releaseId, fileName, prefix)))
    if (!content) {
      cacheSet(cacheKey, null, 0)
      return null
    }

    const sourceMap = JSON.parse(content.toString()) as EncodedSourceMap
    cacheSet(cacheKey, sourceMap, content.length * MEMORY_PER_BYTE_OF_A_PARSED_MAP)
    return sourceMap
  } catch (err) {
    if (isToBeSaid(`failed|${cacheKey}`, FAILED_READ_SAID_AGAIN_MS)) {
      console.warn(`[fsl] Failed to load Storage map for ${releaseId}/${fileName}:`, err)
    }
    notFetchedUntil.set(cacheKey, Date.now() + FAILED_READ_BELIEVED_MS)
    return null
  }
}

async function downloadIfThere(bucket: Bucket, objectPath: string): Promise<Buffer | null> {
  const file = bucket.file(objectPath)
  const [exists] = await file.exists()
  if (!exists) return null
  const [content] = await file.download()
  return content
}

function withinReadLimit<T>(read: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no answer in ${MAP_READ_LIMIT_MS} ms`)), MAP_READ_LIMIT_MS)
  })
  return Promise.race([read, late]).finally(() => clearTimeout(timer))
}

/**
 * Resolve the source map for a bundle in a given release.
 *
 * The embedded directory is keyed by filename alone and holds exactly one
 * release's maps, so preferring it unconditionally meant an old stack could be
 * resolved with the CURRENT release's map — plausible-looking wrong line
 * numbers, which is worse than none. But requiring an exact match would break
 * apps that simply deploy and never version anything: they have one release's
 * maps, never need Storage, and their releaseId will not match a marker.
 *
 * So Storage is preferred only when it actually has something better:
 *
 *   matches the embedded release  -> embedded, no network
 *   differs                       -> Storage, falling back to embedded on a miss
 *
 * That is strictly better than preferring embedded in every case, and it leaves
 * the unversioned setup working exactly as before. Deploys from before markers
 * existed have no marker, so the release cannot be compared and embedded is used
 * as it always was.
 *
 * Embedded maps are read from `sourcemaps/current/` under the process working
 * directory, which is the deployed backend's, on Cloud Functions or anywhere else
 * that ships the directory.
 */
export async function findSourceMap(
  releaseId: string,
  fileName: string,
  bucketName?: string,
  prefix?: string,
): Promise<{ map: EncodedSourceMap | null; isOfAnotherRelease: boolean }> {
  const embedded = loadEmbeddedSourceMap(fileName)
  const marker = readEmbeddedRelease()

  const embeddedReleaseUnknown = marker === null
  if (embedded && (embeddedReleaseUnknown || marker === releaseId)) return { map: embedded, isOfAnotherRelease: false }

  const stored = await loadStorageSourceMap(releaseId, fileName, bucketName, prefix)
  if (stored) return { map: stored, isOfAnotherRelease: false }

  const storageWasAsked = !localLogFolder()
  if (embedded) {
    if (storageWasAsked) warnReleaseFallback(releaseId, marker)
    return { map: embedded, isOfAnotherRelease: true }
  }

  if (storageWasAsked) warnNothingResolved(releaseId, fileName, bucketName, prefix)
  return { map: null, isOfAnotherRelease: false }
}

export async function getSourceMap(
  releaseId: string,
  fileName: string,
  bucketName?: string,
  prefix?: string,
): Promise<EncodedSourceMap | null> {
  return (await findSourceMap(releaseId, fileName, bucketName, prefix)).map
}

/** Where in Storage a map is looked for, in words for a warning. */
function storageLookedIn(releaseId: string, fileName: string, bucketName?: string, prefix?: string): string {
  if (storageSource(bucketName) === 'none') {
    const whyNoAdminStorage = resolveAdminStorage() ? 'initializeApp() not called' : 'no firebase-admin'
    return `not available (${whyNoAdminStorage}, no bucket named)`
  }
  const bucket = bucketName ?? defaultBucket ?? '<project default>'
  return `gs://${bucket}/${storageMapPath(releaseId, fileName, prefix)} (not found)`
}

function warnOncePerBuild(uuid: string, prefix: string | undefined, lines: string[]): void {
  if (!isToBeSaid(`build|${uuid}|${prefix ?? ''}`)) return
  for (const line of lines) console.warn(line)
}

export function warnNoBuildMap(
  build: { uuid: string; binary: string },
  fileName: string,
  bucketName?: string,
  prefix?: string,
): void {
  if (localLogFolder()) return
  warnOncePerBuild(build.uuid, prefix, [
    `[fsl] No source map for build ${build.uuid} of '${build.binary}', so its lines of the call stack stay addresses.`,
    `[fsl]   storage: ${storageLookedIn(build.uuid, fileName, bucketName, prefix)}`,
    '[fsl]   Check that the build uploaded its maps, and that their prefix and bucket match',
    '[fsl]   createClientLogHandler({ sourceMaps }). Nothing verifies that for you.',
  ])
}

export function warnUnreadableBuildMap(uuid: string, version: unknown, prefix?: string): void {
  warnOncePerBuild(uuid, prefix, [
    `[fsl] A source map of build ${uuid} has x_fsl ${JSON.stringify(version) ?? 'missing'}, which this version of fsl does not read.`,
    '[fsl]   It is not used. Update fsl on the server.',
  ])
}

/**
 * Say so when a stack could not be symbolicated from anywhere.
 *
 * Silence here is the expensive failure. A wrong bucket, a wrong prefix, a
 * release whose maps were never uploaded and an `fsl` step missing from the
 * deploy script all produce the same thing — a minified stack, and no signal
 * which of the four it was. With the prefix configurable (#35) there is one more
 * way to land here, and the two ends are checked against each other by nothing.
 *
 * So name the exact places that were looked in. A prefix mismatch is obvious the
 * moment you see the object name that was tried.
 */
function warnNothingResolved(
  releaseId: string,
  fileName: string,
  bucketName: string | undefined,
  prefix: string | undefined,
): void {
  if (!isToBeSaid(`missing|${releaseId}|${prefix ?? ''}`)) return

  const storage = storageLookedIn(releaseId, fileName, bucketName, prefix)
  console.warn(
    `[fsl] No source map for '${fileName}' at release '${releaseId}' — this stack stays minified.`,
  )
  console.warn(`[fsl]   embedded: ${embeddedMapPath(process.cwd(), fileName)} (not found)`)
  console.warn(`[fsl]   storage:  ${storage}`)
  console.warn(
    '[fsl]   Check that the deploy runs `fsl upload-sourcemaps`, and that its --prefix',
  )
  console.warn(
    '[fsl]   and --bucket match createClientLogHandler({ sourceMaps }). Nothing verifies that for you.',
  )
}

/** Forget which warnings were said. Tests only. */
export function resetSourceMapWarnings(): void {
  warnedAt.clear()
}

function warnReleaseFallback(releaseId: string, marker: string | null): void {
  if (!isToBeSaid(`fallback|${releaseId}|${marker}`)) return
  console.warn(
    `[fsl] Stack is from release '${releaseId}' but the deployed maps are for ` +
      `'${marker}', and Storage has no map for '${releaseId}'. Symbolicating with ` +
      'the deployed maps — line numbers may be wrong if the bundle changed between ' +
      'releases. If you did not mean to version releases, ignore this; if you did, ' +
      'check that the client\'s releaseId matches the one used at upload time.',
  )
}

function clearMaps(): void {
  cache.clear()
  cacheBytes = 0
  notFetchedUntil.clear()
  reading.clear()
  embeddedCache.clear()
  embeddedRelease = undefined
}

export function clearSourceMapCache(): void {
  clearMaps()
  resetSourceMapWarnings()
  forgetAnswers()
}
