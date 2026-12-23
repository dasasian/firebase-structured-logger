/**
 * A map that could not be fetched is asked for again, and what is kept of it has a limit:
 * "not there" is believed for 10 minutes, a failure for 1. Storage is a fake
 * firebase-admin/storage and the clock is set here, so no cloud is involved and nothing waits.
 *
 * Run: npx tsx tests/mapAskedAgain.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset — an emulator-mode run would not reach the Storage lookup')
  process.exit(1)
}

import Module from 'module'
import { readNativeStack } from '../src/functions/nativeStack.js'
import { __cacheForTests as maps, getSourceMap, resetSourceMapWarnings, resetStorageResolution } from '../src/functions/sourceMapCache.js'
import { assert, reportResults } from './testHelpers.js'

type Load = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Load }
const realLoad = loader._load

const MINUTE = 60_000
const AT_MOST = 1000

let now = Date.parse('2030-01-01T00:00:00Z')
Date.now = () => now

const objects = new Map<string, string>()
let asked: string[] = []
let answer: (name: string) => Promise<boolean> = async (name) => objects.has(name)

const fakeStorage = {
  getStorage: () => ({
    bucket: () => ({
      file: (name: string) => ({
        exists: async () => {
          asked.push(name)
          return [await answer(name)]
        },
        download: async () => [Buffer.from(objects.get(name)!)],
      }),
    }),
  }),
}

const warnings: string[] = []
console.warn = (...parts: unknown[]) => void warnings.push(parts.join(' '))

const webMap = JSON.stringify({ version: 3, sources: ['a.ts'], names: [], mappings: 'AAAA' })
const objectOf = (release: string) => `sourcemaps/${release}/app.js.map`
const mapOf = (release: string) => getSourceMap(release, 'app.js', 'bucket')
const failing = async (): Promise<boolean> => {
  throw new Error('503 Service Unavailable')
}
const saidOfAFailure = () => warnings.filter((line) => line.includes('Failed to load Storage map')).length
const saidOfAMissingMap = () => warnings.filter((line) => line.includes('stays minified')).length

function forgetEverything(): void {
  maps.clear()
  resetSourceMapWarnings()
  objects.clear()
  asked = []
  warnings.length = 0
  answer = async (name) => objects.has(name)
}

async function testAFailedRequestIsAskedAgainAfterAMinute() {
  console.log('\nTest: a failed request is asked again after a minute')
  forgetEverything()
  objects.set(objectOf('r1'), webMap)
  answer = failing
  assert('the first reading has no map', (await mapOf('r1')) === null)
  answer = async (name) => objects.has(name)
  now += MINUTE - 1
  assert('within the minute nothing is asked', (await mapOf('r1')) === null && asked.length === 1, `${asked.length} asked`)
  now += 1
  assert('after it the map is read', (await mapOf('r1')) !== null && asked.length === 2, `${asked.length} asked`)
}

async function testADamagedFileIsAskedAgainAfterAMinute() {
  console.log('\nTest: a damaged file is asked again after a minute')
  forgetEverything()
  objects.set(objectOf('r1'), '<html>')
  assert('the damaged file is no map', (await mapOf('r1')) === null)
  objects.set(objectOf('r1'), webMap)
  now += MINUTE - 1
  assert('within the minute nothing is asked', (await mapOf('r1')) === null && asked.length === 1, `${asked.length} asked`)
  now += 1
  assert('after it the good file is read', (await mapOf('r1')) !== null)
}

async function testAMapUploadedAfterTheFirstErrorIsUsed() {
  console.log('\nTest: a map uploaded after the first error of its release is used with no restart')
  forgetEverything()
  assert('not there yet', (await mapOf('r1')) === null)
  objects.set(objectOf('r1'), webMap)
  now += 10 * MINUTE - 1
  assert('within 10 minutes nothing is asked', (await mapOf('r1')) === null && asked.length === 1, `${asked.length} asked`)
  now += 1
  assert('after them it is used', (await mapOf('r1')) !== null && asked.length === 2, `${asked.length} asked`)
}

async function testTheWarningOfAMissingMapStaysOnce() {
  console.log('\nTest: the warning of a missing map is said once, however often it is asked')
  forgetEverything()
  for (let i = 0; i < 4; i++) {
    await mapOf('r1')
    now += 10 * MINUTE
  }
  assert('asked each time', asked.length === 4, `${asked.length} asked`)
  assert('said once', saidOfAMissingMap() === 1, `${saidOfAMissingMap()} said`)
}

async function testABucketDownForAnHour() {
  console.log('\nTest: a bucket down for an hour is asked once a minute, and said once an hour')
  forgetEverything()
  answer = failing
  for (let second = 0; second < 3600; second += 10) {
    await mapOf('r1')
    now += 10_000
  }
  assert('60 requests in the hour', asked.length === 60, `${asked.length} asked`)
  assert('one warning', saidOfAFailure() === 1, `${saidOfAFailure()} said`)
  await mapOf('r1')
  assert('and another in the next hour', saidOfAFailure() === 2, `${saidOfAFailure()} said`)
}

async function testManyAtOnceAreOneRequest() {
  console.log('\nTest: callers that ask at the same moment share one request')
  forgetEverything()
  objects.set(objectOf('r1'), webMap)
  const found = await Promise.all(Array.from({ length: 20 }, () => mapOf('r1')))
  assert('one request, one map for all', asked.length === 1 && found.every((map) => map === found[0] && map !== null), `${asked.length} asked`)

  forgetEverything()
  answer = failing
  await Promise.all(Array.from({ length: 20 }, () => mapOf('r2')))
  assert('one request and one warning when it fails', asked.length === 1 && saidOfAFailure() === 1, `${asked.length} asked, ${saidOfAFailure()} said`)
}

async function testARequestThatIsNeverAnswered() {
  console.log('\nTest: a request that is never answered fails after 10 seconds')
  forgetEverything()
  objects.set(objectOf('r1'), webMap)
  answer = () => new Promise<boolean>(() => {})
  const realSetTimeout = global.setTimeout
  global.setTimeout = ((run: () => void, ms?: number) => realSetTimeout(run, ms === 10_000 ? 5 : ms)) as typeof setTimeout
  try {
    const outcome = await Promise.race([mapOf('r1'), new Promise((resolve) => realSetTimeout(() => resolve('still waiting'), 500))])
    assert('it gives no map and goes on', outcome === null, `${outcome}`)
    answer = async (name) => objects.has(name)
    now += MINUTE
    assert('and is asked again', (await Promise.race([mapOf('r1'), new Promise((resolve) => realSetTimeout(() => resolve(null), 500))])) !== null)
  } finally {
    global.setTimeout = realSetTimeout
  }
}

async function testManyUnknownReleases() {
  console.log('\nTest: many unknown releases keep the lists within their limits')
  forgetEverything()
  const release = (i: number) => `unknown-${i}-${'x'.repeat(2000)}`
  for (let i = 0; i < AT_MOST + 500; i++) await mapOf(release(i))
  const { entries, notFetched, warned, embedded } = maps.stats()
  assert('nothing takes room among the maps', entries === 0, `${entries}`)
  assert('1000 are remembered as not there', notFetched === AT_MOST, `${notFetched}`)
  assert('and 1000 warnings', warned === AT_MOST, `${warned}`)
  assert('no embedded name that is not there is kept', embedded === 0, `${embedded}`)
  asked = []
  await mapOf(release(AT_MOST + 499))
  await mapOf(release(0))
  assert('the oldest went first', asked.join() === objectOf(release(0)), `${asked.length} asked`)

  for (let i = 0; i < 100; i++) await getSourceMap('r1', `never-${i}.js`, 'bucket')
  assert('a sender\'s bundle names are not kept', maps.stats().embedded === 0, `${maps.stats().embedded}`)
}

async function testAnIOSStackWithTenFrameworksOfApple() {
  console.log("\nTest: ten frameworks of Apple's cost ten requests each 10 minutes")
  forgetEverything()
  const uuid = (i: number) => `A1B2C3D4-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`
  const nativeStack = Array.from({ length: 10 }, (_, i) => `Framework${i} ${uuid(i)} 0x10`).join('\n')
  for (let minute = 0; minute < 60; minute++) {
    await readNativeStack({ message: 'crash', stack: 's', nativeStack }, 'bucket')
    now += MINUTE
  }
  assert('60 requests in an hour of crashes', asked.length === 60, `${asked.length} asked`)
}

async function run() {
  loader._load = function (request, parent, isMain) {
    if (request === 'firebase-admin/storage') return fakeStorage
    return realLoad.call(this, request, parent, isMain)
  }
  resetStorageResolution()
  try {
    await testAFailedRequestIsAskedAgainAfterAMinute()
    await testADamagedFileIsAskedAgainAfterAMinute()
    await testAMapUploadedAfterTheFirstErrorIsUsed()
    await testTheWarningOfAMissingMapStaysOnce()
    await testABucketDownForAnHour()
    await testManyAtOnceAreOneRequest()
    await testARequestThatIsNeverAnswered()
    await testManyUnknownReleases()
    await testAnIOSStackWithTenFrameworksOfApple()
  } finally {
    loader._load = realLoad
  }
  reportResults()
}

void run()
