/**
 * The memory the cached source maps take stays under the cache's limit (#138), once each
 * has been used for a stack. The maps have the shape of a minified bundle's: one long line,
 * about 8 bytes of text for each segment. Storage is a fake firebase-admin/storage.
 *
 * Run: npx tsx tests/sourceMapCacheMemory.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset — an emulator-mode run would not reach the Storage lookup')
  process.exit(1)
}

import Module from 'module'
import v8 from 'v8'
import vm from 'vm'
import { __cacheForTests as cache, getSourceMap, resetStorageResolution } from '../src/functions/sourceMapCache.js'
import { parseStackTrace, symbolicateStackTrace } from '../src/functions/symbolicate.js'
import { assert, reportResults } from './testHelpers.js'

v8.setFlagsFromString('--expose-gc')
const collectGarbage = vm.runInNewContext('gc') as () => void

type Load = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Load }
const realLoad = loader._load

const MB = 1024 * 1024
const SEGMENTS_OF_A_ONE_MB_MAP = 130_000
const BUNDLE = 'app-MEMORY.js'
const STACK = `TypeError: x\n    at a (https://x/${BUNDLE}:1:40)\n    at b (https://x/${BUNDLE}:1:40000)`

const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function vlq(value: number): string {
  let rest = value < 0 ? (-value << 1) | 1 : value << 1
  let text = ''
  do {
    const digit = rest & 31
    rest >>>= 5
    text += BASE64[rest ? digit | 32 : digit]
  } while (rest)
  return text
}

const mappings = Array.from({ length: SEGMENTS_OF_A_ONE_MB_MAP }, (_, i) =>
  [3 + (i % 40), i % 500 === 0 ? 1 : 0, i % 7 === 0 ? 1 : 0, (i % 31) - 15, i % 3 === 0 ? 1 : 0].map(vlq).join(''),
).join(',')

function mapText(release: string, sourcesContent?: string[]): string {
  return JSON.stringify({
    version: 3,
    sources: Array.from({ length: 300 }, (_, i) => `../../src/${release}/module${i}.ts`),
    sourcesContent,
    names: Array.from({ length: 4000 }, (_, i) => `${release}Name${i}`),
    mappings,
  })
}

let downloads = 0
let contentOf = (release: string) => mapText(release)

const fakeStorage = {
  getStorage: () => ({
    bucket: () => ({
      file: (objectPath: string) => ({
        exists: async () => [true],
        download: async () => {
          downloads++
          return [Buffer.from(contentOf(objectPath.split('/')[1]))]
        },
      }),
    }),
  }),
}

/** Reads the release's map as the receiver does and uses it for a stack of two frames. */
async function readStack(release: string): Promise<boolean> {
  const map = await getSourceMap(release, BUNDLE, 'bucket')
  const frames = symbolicateStackTrace(parseStackTrace(STACK), () => map)
  return frames.filter((frame) => frame.fileName?.includes(`/${release}/`)).length === 2
}

function memoryInUse(): number {
  collectGarbage()
  collectGarbage()
  const { heapUsed, external } = process.memoryUsage()
  return heapUsed + external
}

const inMB = (bytes: number) => `${Math.round(bytes / MB)} MB`

async function testAFullCacheStaysUnderTheLimit() {
  console.log('\nTest: a full cache of maps that were used takes less memory than the limit')
  await readStack('warm')
  cache.clear()
  const { limit } = cache.stats()
  const releases = 48
  const textBytes = releases * Buffer.byteLength(mapText('r10'))

  const before = memoryInUse()
  let resolved = 0
  for (let i = 0; i < releases; i++) if (await readStack(`r${i + 10}`)) resolved++
  const taken = memoryInUse() - before
  const { entries, bytes } = cache.stats()

  assert('every stack was resolved', resolved === releases, `${resolved} of ${releases}`)
  assert('the maps read hold more text than the cache may', textBytes > limit / 2, inMB(textBytes))
  assert('the cache filled and dropped maps', entries < releases && bytes > limit * 0.9, `${entries} maps, ${inMB(bytes)}`)
  assert('the memory taken is under the limit', taken < limit, `${inMB(taken)} of ${inMB(limit)}`)
  assert('and it is the maps that take it', taken > limit / 4, `${inMB(taken)} of ${inMB(limit)}`)
  console.log(`    ${entries} maps of ${releases} kept, ${inMB(taken)} taken, limit ${inMB(limit)}`)
}

async function testOneMapLargerThanTheLimitIsStillUsed() {
  console.log('\nTest: one map larger than the limit is used, and kept until the next')
  cache.clear()
  const content = 'x'.repeat(cache.stats().limit)
  contentOf = (release) => mapText(release, [content])
  downloads = 0

  assert('its stack is resolved', await readStack('huge'))
  assert('and again without a second download', (await readStack('huge')) && downloads === 1, `${downloads} downloads`)
  contentOf = (release) => mapText(release)
}

async function run() {
  loader._load = function (request, parent, isMain) {
    if (request === 'firebase-admin/storage') return fakeStorage
    return realLoad.call(this, request, parent, isMain)
  }
  resetStorageResolution()
  try {
    await testAFullCacheStaysUnderTheLimit()
    await testOneMapLargerThanTheLimitIsStillUsed()
  } finally {
    loader._load = realLoad
  }
  reportResults()
}

void run()
