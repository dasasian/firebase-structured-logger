/**
 * iOS call stacks and the remembered answers of the receiver: the maps of the builds are read
 * from a fake firebase-admin/storage, the answers and the names are those of
 * `go/testdata/buildmaps/`, which the Go logger reads too.
 *
 * Run: npx tsx tests/nativeStack.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset — an emulator-mode run reads no map')
  process.exit(1)
}

import fs from 'fs'
import Module from 'module'
import os from 'os'
import path from 'path'
import { createClientLogHandler } from '../src/functions/logHandler.js'
import { readNativeStack } from '../src/functions/nativeStack.js'
import { swiftFunctionName } from '../src/functions/swiftFunctionName.js'
import { ANSWERS_REMEMBERED, answerKey, countRememberedAnswers, forgetAnswers, rememberAnswer, rememberedAnswer } from '../src/functions/answerCache.js'
import { __cacheForTests as maps, resetSourceMapWarnings, resetStorageResolution } from '../src/functions/sourceMapCache.js'
import { assert, reportResults } from './testHelpers.js'

type Load = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Load }
const realLoad = loader._load

const TEST_DATA = path.resolve(process.cwd(), '..', 'go', 'testdata', 'buildmaps')
const APP = 'A1B2C3D4-0000-4000-8000-000000000001'
const APPLE = 'A1B2C3D4-0000-4000-8000-000000000002'
const BASE64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

const objects = new Map<string, string>()
let asked: string[] = []

const fakeStorage = {
  getStorage: () => ({
    bucket: () => ({
      file: (name: string) => ({
        exists: async () => {
          asked.push(name)
          return [objects.has(name)]
        },
        download: async () => [Buffer.from(objects.get(name)!)],
        save: async (content: Buffer) => void objects.set(name, content.toString()),
      }),
    }),
  }),
}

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

function mapOfOneLevel(source: string, functions: [column: number, name: string][]): string {
  let column = 0
  const mappings = functions.map(([at], i) => {
    const segment = [at - column, 0, 0, 0, i === 0 ? 0 : 1].map(vlq).join('')
    column = at
    return segment
  })
  return JSON.stringify({ version: 3, x_fsl: 1, sources: [source], names: functions.map(([, name]) => name), mappings: mappings.join(',') })
}

const pieceName = (uuid: string, number: number) => `sourcemaps/${uuid}/${number}.map`

function forgetEverything(): void {
  maps.clear()
  resetSourceMapWarnings()
  objects.clear()
  asked = []
}

async function whileCapturing(run: () => Promise<unknown>): Promise<{ lines: Record<string, any>[]; warnings: string[] }> {
  const written: string[] = []
  const warnings: string[] = []
  const streams = [process.stdout, process.stderr]
  const originals = streams.map((stream) => stream.write)
  const warn = console.warn
  console.warn = (...parts: unknown[]) => void warnings.push(parts.join(' '))
  for (const stream of streams) stream.write = ((chunk: string) => (written.push(String(chunk)), true)) as typeof stream.write
  try {
    await run()
  } finally {
    console.warn = warn
    streams.forEach((stream, i) => { stream.write = originals[i] })
  }
  return { lines: written.filter((line) => line.startsWith('{')).map((line) => JSON.parse(line)), warnings }
}

async function read(nativeStack: string, stack = 's') {
  let result: Awaited<ReturnType<typeof readNativeStack>>
  const { warnings } = await whileCapturing(async () => {
    result = await readNativeStack({ message: 'crash', stack, nativeStack }, 'bucket')
  })
  return { readable: result!.readableStack, stack: result!.stack, warnings }
}

const jsonLines = <T>(file: string): T[] =>
  fs.readFileSync(path.join(TEST_DATA, file), 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as T)

async function testTheAddressesOfAMap() {
  console.log('\nTest: every address gives the levels of the answers the Go logger is held to')
  forgetEverything()
  objects.set(pieceName(APP, 1), fs.readFileSync(path.join(TEST_DATA, 'app.map'), 'utf-8'))
  const answers = jsonLines<{ offset: number; levels: { name: string; source: string; line: number }[] }>('answers.jsonl')
  let differing = 0
  for (let from = 0; from < answers.length; from += 200) {
    const some = answers.slice(from, from + 200)
    const sent = some.map(({ offset }) => `MyApp ${APP} 0x${offset.toString(16)} pc`)
    const expected = some.flatMap(({ levels }, i) =>
      levels.length === 0
        ? [sent[i]]
        : levels.map(({ name, source, line }) => `MyApp  ${name || '<unknown>'} (${source === '<compiler-generated>' ? source : `${source}:${line}`})`),
    )
    if ((await read(sent.join('\n'))).readable !== expected.join('\n')) differing++
  }
  assert(`${answers.length} addresses read as listed`, answers.length > 1000 && differing === 0, `${differing} stacks differ`)
}

async function testTheMapsTheConverterWrites() {
  console.log("\nTest: the maps of iOS's upload step give the places they were made from")
  forgetEverything()
  const folder = path.join(TEST_DATA, 'converter')
  for (const number of [0, 1, 2]) objects.set(pieceName(APP, number), fs.readFileSync(path.join(folder, `${number}.map`), 'utf-8'))
  const places = jsonLines<{ offset: number; levels: { name: string; source: string; line: number }[] }>('converter/places.jsonl')
  const wrong: string[] = []
  for (const [i, { offset, levels }] of places.entries()) {
    const nextChange = places[i + 1]?.offset ?? offset + 100
    for (const at of new Set([offset, nextChange - 1, ...(offset < 262144 && nextChange > 262144 ? [262144] : [])])) {
      const sent = `MyApp ${APP} 0x${at.toString(16)} pc`
      const expected = levels.length === 0
        ? undefined
        : levels.map(({ name, source, line }) => `MyApp  ${name || '<unknown>'} (${source === '<compiler-generated>' ? source : `${source}:${line}`})`).join('\n')
      const { readable } = await read(sent)
      if (readable !== expected) wrong.push(`${at}: ${readable}`)
    }
  }
  assert('each place is read as it was written', places.length > 5 && wrong.length === 0, wrong.join('; '))
}

function testTheNames() {
  console.log('\nTest: a name gives its function')
  const names = jsonLines<{ shown: string; bare: string }>('names.jsonl')
  const wrong = names.filter(({ shown, bare }) => (swiftFunctionName(shown) ?? '') !== bare)
  assert(`${names.length} names`, wrong.length === 0, wrong.map(({ shown }) => `${shown} gives ${swiftFunctionName(shown)}`).join('; '))
}

async function testAStackWhoseLinesAreKnownReadsNoMap() {
  console.log('\nTest: a stack whose lines are all known reads no map')
  forgetEverything()
  objects.set(pieceName(APP, 0), mapOfOneLevel('MyApp/Checkout.swift', [[0xff, 'Checkout.pay()']]))
  objects.set(pieceName(APP, 1), mapOfOneLevel('MyApp/Cart.swift', [[0x40000, 'Cart.add()']]))
  const first = (await read(`MyApp ${APP} 0x100`)).readable
  assert('the first reading reads its piece', first === 'MyApp  Checkout.pay() (MyApp/Checkout.swift:1)' && asked.length === 1, String(first))

  maps.clearMapsButNotAnswers()
  objects.delete(pieceName(APP, 0))
  asked = []
  const second = (await read(`MyApp ${APP} 0x100`)).readable
  assert('the second gives the same and reads nothing', second === first && asked.length === 0, `${second}, ${asked}`)

  const more = (await read(`MyApp ${APP} 0x100\nMyApp ${APP} 0x40001`)).readable
  assert('one new line reads that line\'s map only', more === `${first}\nMyApp  Cart.add() (MyApp/Cart.swift:1)` && asked.join() === pieceName(APP, 1), `${more}, ${asked}`)
}

async function testWhatWasNotFoundIsNotRemembered() {
  console.log('\nTest: a line that was not found is looked for again')
  forgetEverything()
  await read(`MyApp ${APP} 0x100`)
  assert('nothing is remembered', countRememberedAnswers() === 0)
  maps.clearMapsButNotAnswers()
  objects.set(pieceName(APP, 0), mapOfOneLevel('MyApp/Checkout.swift', [[0xff, 'Checkout.pay()']]))
  assert('it is read after the upload', (await read(`MyApp ${APP} 0x100`)).readable?.includes('Checkout.pay()') === true)
}

async function testTheWarnings() {
  console.log("\nTest: one warning for the app's build with no map, and none for Apple's")
  forgetEverything()
  const native = [`libswiftCore.dylib ${APPLE} 0x10 pc`, `My App ${APP} 0x45dc`, `UIKitCore ${APPLE} 0x50`].join('\n')
  const crash = 'EXC_BREAKPOINT: crash\n    at My_App+0x45dc (My_App:1:1)'
  const { warnings } = await read(native, crash)
  const said = warnings.join('\n')
  assert('it names the build and where it was looked for', said.includes(`build ${APP} of 'My App'`) && said.includes(`gs://bucket/${pieceName(APP, 0)} (not found)`), said)
  assert('and no other build', !said.includes(APPLE), said)
  assert('no file is asked for a system dylib', asked.join() === [pieceName(APP, 0), pieceName(APPLE, 0)].join(), asked.join())
  assert('once', (await read(native, crash)).warnings.length === 0)

  forgetEverything()
  const none = await read(
    [`libswiftCore.dylib ${APP} 0x10`, `dyld ${APP} 0x10`, `MyApp ${APP} 0x0`, `MyApp ${APP} 0xffffffffffffffff pc`, 'MyApp ../../etc 0x10', `MyApp ${APP} 0x80000001`].join('\n'),
  )
  assert('no file is asked for an address that cannot be', none.readable === undefined && asked.length === 0 && none.warnings.length === 0, `${none.readable} | ${asked} | ${none.warnings}`)
}

async function testAMapOfAnotherVersion() {
  console.log('\nTest: a map of another version is not used, and it is said')
  forgetEverything()
  objects.set(pieceName(APP, 0), mapOfOneLevel('MyApp/Checkout.swift', [[0xff, 'Checkout.pay()']]).replace('"x_fsl":1', '"x_fsl":2'))
  const { readable, warnings } = await read(`MyApp ${APP} 0x100`)
  assert('not read', readable === undefined)
  assert('said', warnings.join('\n').includes('x_fsl 2'), warnings.join('\n'))
}

function testTheAnswersKept() {
  console.log('\nTest: the last 5000 answers are kept')
  forgetAnswers()
  for (let i = 0; i < ANSWERS_REMEMBERED; i++) rememberAnswer(answerKey('k', i), i)
  rememberedAnswer(answerKey('k', 0))
  rememberAnswer(answerKey('k', ANSWERS_REMEMBERED), 0)
  assert('the least recently used goes first', rememberedAnswer(answerKey('k', 0)) !== undefined && rememberedAnswer(answerKey('k', 1)) === undefined)
  assert('and no more', countRememberedAnswers() === ANSWERS_REMEMBERED)
  assert('a key too long is not kept', answerKey('x'.repeat(2000)) === null)
}

const webEntry = (releaseId: string, ...bundles: string[]) => ({
  data: {
    message: 'm',
    severity: 'ERROR',
    labels: { appId: 'a', releaseId },
    jsonPayload: { error: { message: 'm', stack: bundles.map((bundle) => `at f (https://x/${bundle}:1:1)`).join('\n') } },
  },
})

const webMap = (source: string) => JSON.stringify({ version: 3, sources: [source], names: [], mappings: 'AAAA' })

async function stackOf(releaseId: string, ...bundles: string[]): Promise<string> {
  const handler = createClientLogHandler({ sourceMaps: { bucket: 'bucket' } })
  const { lines } = await whileCapturing(() => handler(webEntry(releaseId, ...bundles) as never))
  return lines[0].stack_trace
}

async function testTheAnswersOfAWebStack() {
  console.log('\nTest: the answers of a web stack are remembered')
  forgetEverything()
  objects.set('sourcemaps/r1/app.js.map', webMap('a.ts'))
  objects.set('sourcemaps/r1/other.js.map', webMap('b.ts'))
  const first = await stackOf('r1', 'app.js')
  maps.clearMapsButNotAnswers()
  objects.delete('sourcemaps/r1/app.js.map')
  asked = []
  const second = await stackOf('r1', 'app.js')
  assert('the same stack, and no map read', first === second && first.includes('a.ts') && asked.length === 0, `${first}, ${second}, ${asked}`)
  const more = await stackOf('r1', 'app.js', 'other.js')
  assert("one new line reads that line's map only", more.includes('a.ts') && more.includes('b.ts') && asked.join() === 'sourcemaps/r1/other.js.map', `${more}, ${asked}`)
}

async function testAnotherReleasesMapIsNotRemembered() {
  console.log("\nTest: an answer from another release's map is not remembered")
  forgetEverything()
  const before = process.cwd()
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-answers-'))
  fs.mkdirSync(path.join(folder, 'sourcemaps', 'current'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'sourcemaps', 'current', 'app.js.map'), webMap('deployed.ts'))
  fs.writeFileSync(path.join(folder, 'sourcemaps', 'current', '.release'), 'r2')
  process.chdir(folder)
  try {
    const first = await stackOf('r1', 'app.js')
    maps.clearMapsButNotAnswers()
    objects.set('sourcemaps/r1/app.js.map', webMap('its-own.ts'))
    const second = await stackOf('r1', 'app.js')
    assert('the deployed map, then its own', first.includes('deployed.ts') && second.includes('its-own.ts'), `${first}, ${second}`)
  } finally {
    process.chdir(before)
    fs.rmSync(folder, { recursive: true })
    maps.clear()
  }
}

async function testALongReadableStack() {
  console.log('\nTest: readableStack is cut before the other texts, and the full copy has it whole')
  forgetEverything()
  objects.set(pieceName(APP, 0), mapOfOneLevel('MyApp/Checkout.swift', [[0xff, `Checkout.pay${'x'.repeat(1000)}()`]]))
  const nativeStack = Array(200).fill(`MyApp ${APP} 0x100`).join('\n')
  const message = 'm'.repeat(9000)
  const handler = createClientLogHandler({ sourceMaps: { bucket: 'bucket' } })
  const { lines } = await whileCapturing(() =>
    handler({ data: { message, severity: 'ERROR', labels: { appId: 'a' }, jsonPayload: { error: { message: 'crash', stack: 'crash\n    at a (b:1:1)', nativeStack } } } } as never),
  )
  const [line] = lines
  const readable: string = line.error.readableStack
  assert('cut at a whole line', readable.length < 10 * 1024 && readable.endsWith('(MyApp/Checkout.swift:1)\n    … truncated by fsl'), readable.slice(-60))
  assert('the message and the stack are whole', line.message === message && line.stack_trace === 'crash\n    at a (b:1:1)')
  const full = [...objects.keys()].find((name) => name.endsWith('fsl-overflow.json'))!
  assert('the full copy has every line', JSON.parse(objects.get(full)!).error.readableStack.split('\n').length === 200)
}

async function run() {
  loader._load = function (request, parent, isMain) {
    if (request === 'firebase-admin/storage') return fakeStorage
    return realLoad.call(this, request, parent, isMain)
  }
  resetStorageResolution()
  try {
    await testTheAddressesOfAMap()
    await testTheMapsTheConverterWrites()
    testTheNames()
    await testAStackWhoseLinesAreKnownReadsNoMap()
    await testWhatWasNotFoundIsNotRemembered()
    await testTheWarnings()
    await testAMapOfAnotherVersion()
    testTheAnswersKept()
    await testTheAnswersOfAWebStack()
    await testAnotherReleasesMapIsNotRemembered()
    await testALongReadableStack()
  } finally {
    loader._load = realLoad
  }
  reportResults()
}

void run()
