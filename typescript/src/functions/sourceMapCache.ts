import * as fs from 'fs'
import * as path from 'path'
import type * as FirebaseAdminStorage from 'firebase-admin/storage'
import type * as CloudStorage from '@google-cloud/storage'
import type { Bucket } from '@google-cloud/storage'
import type { EncodedSourceMap } from '@jridgewell/trace-mapping'
import { embeddedMapPath, embeddedMarkerPath, storageMapPath } from '../shared/paths.js'
import { forgetAnswers } from './answerCache'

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
 *   3. neither                             -> no Storage; warned once, see warnNoStorage
 *
 * "Set up" means that initializeApp() has made the default app. It is asked at each use,
 * because an app can log before it calls initializeApp().
 *
 * Step 2 needs the name because only firebase-admin knows the app's default bucket.
 * @google-cloud/storage is a regular dependency (the `fsl` CLI uses it); it is loaded
 * lazily too, because it is heavy and a Cloud Functions instance never needs it.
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

/** Which step of the chain a lookup for `bucketName` would take. */
export function storageSource(bucketName = defaultBucket): StorageSource {
  if (adminStorageWithAnApp()) return 'firebase-admin'
  return bucketName ? 'google-cloud-storage' : 'none'
}

/**
 * The most memory the maps in the Storage cache take, the least recently used going first. A
 * map is kept parsed and not decoded, and counted at twice its text: what it takes when its
 * strings need two bytes a character, where most take little more than one.
 *
 * A map that was not found is kept too and takes no room, so it is not asked for again.
 */
const MAX_CACHE_BYTES = 64 * 1024 * 1024
const MEMORY_PER_BYTE_OF_A_PARSED_MAP = 2

interface CacheEntry {
  map: EncodedSourceMap | null
  bytes: number
}

const cache = new Map<string, CacheEntry>()
let cacheBytes = 0

/** Read, moving the entry to the most-recent position. */
function cacheGet(key: string): CacheEntry | undefined {
  const entry = cache.get(key)
  if (!entry) return undefined
  cache.delete(key)
  cache.set(key, entry)
  return entry
}

function cacheSet(key: string, map: EncodedSourceMap | null, bytes: number): void {
  const existing = cache.get(key)
  if (existing) cacheBytes -= existing.bytes

  const size = map === null ? 0 : bytes
  cache.set(key, { map, bytes: size })
  cacheBytes += size

  for (const [k, entry] of cache) {
    if (cacheBytes <= MAX_CACHE_BYTES) break
    if (k === key || entry.map === null) continue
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
  clearMapsButNotAnswers: () => {
    cache.clear()
    cacheBytes = 0
    embeddedCache.clear()
    embeddedRelease = undefined
  },
  stats: () => ({ entries: cache.size, bytes: cacheBytes, limit: MAX_CACHE_BYTES }),
}

/**
 * Embedded (deployed release) maps, keyed by bundle filename.
 *
 * Deliberately unbounded: this only ever holds the maps for the one release the
 * function was deployed with, so it is bounded by that build's chunk count and
 * every entry is hot. The Storage cache is the one that grows without limit —
 * it accumulates across releases.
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
  if (bucketName) {
    cloudStorage ??= new (loadCloudStorage().Storage)()
    return cloudStorage.bucket(bucketName)
  }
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

function readEmbeddedSourceMap(fileName: string): EncodedSourceMap | null {
  try {
    const mapPath = embeddedMapPath(process.cwd(), fileName)
    if (!fs.existsSync(mapPath)) return null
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
 * Load source map from Firebase Storage (for older releases).
 */
export async function loadStorageSourceMap(
  releaseId: string,
  fileName: string,
  bucketName?: string,
  prefix?: string,
): Promise<EncodedSourceMap | null> {
  const cacheKey = storageMapCacheKey(releaseId, fileName, bucketName, prefix)
  const hit = cacheGet(cacheKey)
  if (hit) return hit.map

  try {
    const bucket = getBucket(bucketName)
    if (!bucket) return null

    const file = bucket.file(storageMapPath(releaseId, fileName, prefix))
    const [exists] = await file.exists()

    if (!exists) {
      cacheSet(cacheKey, null, 0)
      return null
    }

    const [content] = await file.download()
    const sourceMap = JSON.parse(content.toString()) as EncodedSourceMap
    cacheSet(cacheKey, sourceMap, content.length * MEMORY_PER_BYTE_OF_A_PARSED_MAP)
    return sourceMap
  } catch (err) {
    console.warn(`[fsl] Failed to load Storage map for ${releaseId}/${fileName}:`, err)
    cacheSet(cacheKey, null, 0)
    return null
  }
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

  if (embedded) {
    warnReleaseFallback(releaseId, marker)
    return { map: embedded, isOfAnotherRelease: true }
  }

  warnNothingResolved(releaseId, fileName, bucketName, prefix)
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

const warnedBuilds = new Set<string>()

function warnOncePerBuild(uuid: string, prefix: string | undefined, lines: string[]): void {
  const key = `${uuid}|${prefix ?? ''}`
  if (warnedBuilds.has(key)) return
  warnedBuilds.add(key)
  for (const line of lines) console.warn(line)
}

export function warnNoBuildMap(
  build: { uuid: string; binary: string },
  fileName: string,
  bucketName?: string,
  prefix?: string,
): void {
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

// Warn once per (release, prefix). This sits on the per-error path.
const warnedMisses = new Set<string>()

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
  const key = `${releaseId}|${prefix ?? ''}`
  if (warnedMisses.has(key)) return
  warnedMisses.add(key)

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

/** Reset the warn-once sets. Tests only. */
export function resetSourceMapWarnings(): void {
  warnedMisses.clear()
  warnedFallbacks.clear()
  warnedBuilds.clear()
}

// Warn once per (release, marker) pair — this sits on the per-error path.
const warnedFallbacks = new Set<string>()
function warnReleaseFallback(releaseId: string, marker: string | null): void {
  const key = `${releaseId}|${marker}`
  if (warnedFallbacks.has(key)) return
  warnedFallbacks.add(key)
  console.warn(
    `[fsl] Stack is from release '${releaseId}' but the deployed maps are for ` +
      `'${marker}', and Storage has no map for '${releaseId}'. Symbolicating with ` +
      'the deployed maps — line numbers may be wrong if the bundle changed between ' +
      'releases. If you did not mean to version releases, ignore this; if you did, ' +
      'check that the client\'s releaseId matches the one used at upload time.',
  )
}

export function clearSourceMapCache(): void {
  cache.clear()
  cacheBytes = 0
  embeddedCache.clear()
  embeddedRelease = undefined
  warnedFallbacks.clear()
  forgetAnswers()
}
