/**
 * The `fsl()` Vite plugin, held against real Vite builds of a small app and a fake bucket on a
 * local port: the maps reach the bucket under the release id the app reads, a stack of the
 * built bundle is readable through `createClientLogHandler`, no map is left in the output,
 * only a release uploads, and a release that cannot upload stops.
 *
 * Every build runs in a process whose home is an empty folder and whose metadata server and
 * proxy are a closed port, so no build can find this machine's sign-in or reach Google.
 *
 * Run: npx tsx tests/vitePlugin.ts
 */

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset — that flag disables symbolication')
  process.exit(1)
}

import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { pathToFileURL } from 'url'
import { createClientLogHandler } from '../src/functions/logHandler.js'
import { initLogger } from '../src/functions/logger.js'
import { fsl } from '../src/vite.js'
import type { LogPayload } from '../src/shared/types.js'
import { startFakeBucket, type FakeBucket } from './fakeBucket.js'
import { assert, makeRequest, reportResults } from './testHelpers.js'
import { TYPESCRIPT_NODE_ARGS } from './typeScriptProcess.js'
import type { ViteBuildJob } from './viteBuildProcess.js'

const TESTS = path.join(process.cwd(), 'tests')
const CLI = path.join(process.cwd(), 'src', 'tools', 'index.ts')
const WORK = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-vite-')))
const CLOSED_PORT = 'http://127.0.0.1:9'
const BUCKET = 'made-up-bucket'
const RELEASE = { FSL_UPLOAD_MAPS: 'on' }
const NOT_A_RELEASE_LINE = 'since this build is not a release'

let storage: FakeBucket

const APP_FILES: Record<string, string> = {
  '.gitignore': 'out*/\n',
  'package.json': '{ "private": true, "type": "module" }',
  'index.html': '<!doctype html><meta charset="utf-8"><p>%VITE_RELEASE_ID%</p><script type="module" src="/src/main.ts"></script>',
  'src/checkout.ts': "export function applyDiscount(total: number): number {\n  if (total > 0) throw new Error('boom')\n  return total\n}\n",
  'src/main.ts': [
    "import { applyDiscount } from './checkout'",
    'const { VITE_RELEASE_ID: destructured } = import.meta.env',
    'let stack = ""',
    'try { applyDiscount(1) } catch (error) { stack = (error as Error).stack ?? "" }',
    'const page = globalThis as unknown as Record<string, unknown>',
    'page.result = { releaseId: import.meta.env.VITE_RELEASE_ID, destructured, stack }',
    'if (typeof page.Worker === "function") new Worker(new URL("./worker.ts", import.meta.url), { type: "module" })',
    "import('./lazy').then((lazy) => lazy.greet())",
  ].join('\n'),
  'src/lazy.ts': 'export function greet() { return "hello" }\n',
  'src/worker.ts': 'self.onmessage = () => { throw new Error("worker") }\n',
  'src/entryServer.ts': 'export function render() { return import.meta.env.VITE_RELEASE_ID }\n',
  'public/tiles.js.map': 'a map from public',
}

function git(cwd: string, ...args: string[]): string {
  const identity = ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false']
  const env = { PATH: process.env.PATH, HOME: WORK, GIT_CONFIG_NOSYSTEM: '1' }
  return execFileSync('git', [...identity, ...args], { cwd, env, encoding: 'utf-8' }).trim()
}

function makeApp(name: string, files: Record<string, string> = {}, repository = false): string {
  const root = path.join(WORK, name)
  for (const [file, content] of Object.entries({ ...APP_FILES, ...files })) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }
  if (!repository) return root
  git(root, 'init', '-q')
  git(root, 'add', '.')
  git(root, 'commit', '-qm', 'app')
  return root
}

interface Run {
  status: number | null
  output: string
}

function withoutThisMachinesSignIn(env: Record<string, string | undefined>): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    HOME: path.join(WORK, 'home'),
    GCE_METADATA_HOST: '127.0.0.1:9',
    HTTPS_PROXY: CLOSED_PORT,
    NO_PROXY: '127.0.0.1',
    GIT_CONFIG_NOSYSTEM: '1',
    STORAGE_EMULATOR_HOST: storage.host,
    ...env,
  }
}

function runProcess(args: string[], cwd: string, env: NodeJS.ProcessEnv): Promise<Run> {
  const child = spawn(process.execPath, [...TYPESCRIPT_NODE_ARGS, ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] })
  const chunks: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
  child.stderr.on('data', (chunk: Buffer) => chunks.push(chunk))
  return new Promise((resolve) => child.on('close', (status) => resolve({ status, output: Buffer.concat(chunks).toString() })))
}

function build(job: Partial<ViteBuildJob> & { root: string }, env: Record<string, string | undefined> = {}): Promise<Run> {
  const whole: ViteBuildJob = { vite: 'vite', outDir: 'out', ...job }
  return runProcess([path.join(TESTS, 'viteBuildProcess.ts'), JSON.stringify(whole)], process.cwd(), withoutThisMachinesSignIn(env))
}

function filesUnder(folder: string): string[] {
  if (!fs.existsSync(folder)) return []
  return fs
    .readdirSync(folder, { recursive: true, encoding: 'utf-8' })
    .filter((name) => fs.statSync(path.join(folder, name)).isFile())
}

const read = (folder: string, file: string) => fs.readFileSync(path.join(folder, file), 'utf-8')

function publishedMapsAndComments(folder: string): string[] {
  return filesUnder(folder).filter(
    (file) =>
      (file.endsWith('.map') && path.basename(file) !== 'tiles.js.map') ||
      (/\.(js|css|html)$/.test(file) && read(folder, file).includes('sourceMappingURL')),
  )
}

function assertNothingPublished(what: string, folder: string): void {
  const published = publishedMapsAndComments(folder)
  assert(`${what}: no map and no sourceMappingURL comment in the output`, published.length === 0, published.join(', '))
}

function savedUnder(releaseId: string, prefix = 'sourcemaps', bucket = BUCKET): string[] {
  const start = `${bucket}/${prefix}/${releaseId}/`
  return [...storage.objects.keys()].filter((name) => name.startsWith(start)).map((name) => name.slice(start.length))
}

interface PageResult {
  releaseId: string
  destructured: string
  stack: string
}

async function runBuiltPage(folder: string): Promise<PageResult> {
  const bundle = filesUnder(folder).find((file) => /assets[\\/]index-.*\.js$/.test(file)) as string
  const page = globalThis as unknown as Record<string, unknown>
  delete page.result
  page.window = page
  await import(pathToFileURL(path.join(folder, bundle)).href).catch(() => {})
  delete page.window
  return page.result as PageResult
}

async function readableStackOf(result: PageResult): Promise<string> {
  const lines: string[] = []
  const realOut = process.stdout.write.bind(process.stdout)
  const realErr = process.stderr.write.bind(process.stderr)
  const grab = ((chunk: unknown) => (lines.push(String(chunk)), true)) as typeof process.stdout.write
  const data: LogPayload = {
    message: 'boom',
    severity: 'ERROR',
    labels: { appId: 'shop', releaseId: result.releaseId } as LogPayload['labels'],
    jsonPayload: { error: { message: 'boom', name: 'Error', stack: result.stack } },
  }
  process.stdout.write = grab
  process.stderr.write = grab
  try {
    await createClientLogHandler({ sourceMaps: { bucket: BUCKET } })(makeRequest(data))
  } finally {
    process.stdout.write = realOut
    process.stderr.write = realErr
  }
  const entry = JSON.parse(lines.join('').split('\n').find((line) => line.startsWith('{')) ?? '{}') as { stack_trace?: string }
  return entry.stack_trace ?? ''
}

async function assertStackIsReadable(vite: string, folder: string, releaseId: string): Promise<void> {
  const result = await runBuiltPage(folder)
  assert(`${vite}: the app reads the release id of the upload`, result?.releaseId === releaseId, `${result?.releaseId} and ${releaseId}`)
  assert(`${vite}: also when it takes it apart from import.meta.env`, result?.destructured === releaseId)
  const readable = await readableStackOf(result)
  assert(`${vite}: the stack names the source file and line`, /src\/checkout\.ts:2:\d+/.test(readable), readable)
}

async function testReleaseFromGit(): Promise<void> {
  console.log('\nTest: a clean repository is named by its commit, and the stack is readable')
  const root = makeApp('clean', {}, true)
  const commit = git(root, 'rev-parse', '--short', 'HEAD')
  const out = path.join(root, 'out')
  const run = await build({ root }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the build succeeds', run.status === 0, run.output)
  const saved = savedUnder(commit)
  assert('the maps of the page, the lazy chunk and the worker are saved under the commit', saved.length === 3, saved.join(', '))
  assert('it says what it uploaded', run.output.includes(`→ gs://${BUCKET}/sourcemaps/${commit}/`) && run.output.includes('Source map upload complete.'), run.output)
  assert('no source text is uploaded', [...storage.objects.values()].every((map) => !map.includes('sourcesContent')))
  assertNothingPublished('a build that uploaded', out)
  assert('a map from public/ is left as it was', read(out, 'tiles.js.map') === 'a map from public')
  assert('index.html has the release id', read(out, 'index.html').includes(`<p>${commit}</p>`))
  await assertStackIsReadable('vite 8', out, commit)

  console.log('\nTest: an output folder that git does not ignore does not make the next build dirty')
  fs.writeFileSync(path.join(root, '.gitignore'), '')
  git(root, 'commit', '-qam', 'no ignore')
  const next = git(root, 'rev-parse', '--short', 'HEAD')
  const again = await build({ root, outDir: 'out' }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the release id is the commit alone', again.output.includes(`for release ${next}...`), again.output)

  console.log('\nTest: changes that are not committed add the time of the build')
  fs.appendFileSync(path.join(root, 'src', 'lazy.ts'), '// changed\n')
  const dirty = await build({ root }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the release id is the commit and the time', new RegExp(`for release ${next}-\\d{8}T\\d{6}Z\\.\\.\\.`).test(dirty.output), dirty.output)
}

async function testReleaseGivenAndOptions(): Promise<void> {
  console.log('\nTest: no git and no VITE_RELEASE_ID names the build by its time')
  const root = makeApp('plain')
  const untitled = await build({ root, outDir: 'out-time' }, { ...RELEASE, FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the release id is build- and the time', /for release build-\d{8}T\d{6}Z\.\.\./.test(untitled.output), untitled.output)

  console.log('\nTest: VITE_RELEASE_ID of the environment, and the bucket and prefix options')
  const given = await build(
    { root, outDir: 'out-given', options: { bucket: 'option-bucket', prefix: 'maps/web/' } },
    { ...RELEASE, VITE_RELEASE_ID: 'v1.2.3', FIREBASE_STORAGE_BUCKET: BUCKET },
  )
  assert('the maps are under them', savedUnder('v1.2.3', 'maps/web', 'option-bucket').length === 3, given.output)
  assert('the app has the given id', read(path.join(root, 'out-given'), 'index.html').includes('<p>v1.2.3</p>'))

  console.log("\nTest: VITE_RELEASE_ID and the bucket from Vite's env files")
  const withFiles = makeApp('envfiles', {
    '.env.production': 'VITE_RELEASE_ID=from-file\n',
    '.env.local': `VITE_FIREBASE_STORAGE_BUCKET=${BUCKET}\n`,
  })
  const fromFiles = await build({ root: withFiles }, RELEASE)
  assert('the maps are under the id of the file', savedUnder('from-file').length === 3, fromFiles.output)
}

async function testNothingIsPublished(): Promise<void> {
  const root = makeApp('maps')
  const env = { FSL_UPLOAD_MAPS: 'off', VITE_FIREBASE_STORAGE_BUCKET: 'off-bucket' }
  const cases: Array<[string, Record<string, unknown>]> = [
    ['build.sourcemap true', { sourcemap: true }],
    ["build.sourcemap 'inline'", { sourcemap: 'inline' }],
    ["an output's own sourcemap 'inline'", { rollupOptions: { output: { sourcemap: 'inline' } } }],
  ]
  console.log('\nTest: whatever the app set, no map is published; FSL_UPLOAD_MAPS=off uploads nothing')
  await Promise.all(
    cases.map(async ([what, settings], index) => {
      const run = await build({ root, outDir: `out-${index}`, build: settings }, env)
      assert(`${what}: the build succeeds`, run.status === 0, run.output)
      assert(`${what}: it says once that uploads are off`, run.output.split('FSL_UPLOAD_MAPS=off').length === 2, run.output)
      assertNothingPublished(what, path.join(root, `out-${index}`))
    }),
  )
  assert('nothing was uploaded', ![...storage.objects.keys()].some((name) => name.startsWith('off-bucket/')))

  console.log('\nTest: a map that another plugin writes after the bundle is removed, with its comment')
  const other = await build({ root, outDir: 'out-other', beside: 'writesItsOwnMap' }, env)
  assert('the build succeeds', other.status === 0, other.output)
  assertNothingPublished('another plugin', path.join(root, 'out-other'))
  assert('its code is left', read(path.join(root, 'out-other'), 'sw.js') === 'self.x = 1\n')

  console.log('\nTest: a map that was in the folder before is left alone')
  const kept = path.join(root, 'out-kept')
  fs.mkdirSync(kept)
  fs.writeFileSync(path.join(kept, 'old.js'), '')
  fs.writeFileSync(path.join(kept, 'old.js.map'), '{}')
  await build({ root, outDir: 'out-kept', build: { emptyOutDir: false } }, env)
  assert('it is still there', fs.existsSync(path.join(kept, 'old.js.map')))

  console.log('\nTest: a plugin that fails later leaves no map behind')
  const failed = await build({ root, outDir: 'out-failed', beside: 'throws' }, env)
  assert('the build fails', failed.status !== 0, failed.output)
  assertNothingPublished('a failed build', path.join(root, 'out-failed'))
}

async function testServerBuilds(): Promise<void> {
  console.log('\nTest: an app build with a server environment uploads the maps of the browser only')
  const root = makeApp('ssr', {}, true)
  const commit = git(root, 'rev-parse', '--short', 'HEAD')
  const run = await build({ root, kind: 'app' }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: 'app-bucket' })
  assert('the build succeeds', run.status === 0, run.output)
  const saved = savedUnder(commit, 'sourcemaps', 'app-bucket')
  assert('the maps of the browser are saved', saved.length === 3 && !saved.some((name) => name.includes('entryServer')), saved.join(', '))
  assertNothingPublished('an app build', path.join(root, 'out'))
  const server = filesUnder(path.join(root, 'out', 'server')).find((file) => file.endsWith('entryServer.js')) as string
  assert('the server has the same release id', read(path.join(root, 'out', 'server'), server).includes(commit))

  console.log('\nTest: vite build --ssr uploads nothing')
  const ssr = await build({ root, outDir: 'out-ssr', build: { ssr: 'src/entryServer.ts' } }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: 'app-bucket' })
  assert('the build succeeds and uploads nothing', ssr.status === 0 && !ssr.output.includes('[fsl]'), ssr.output)
}

interface CannotUpload {
  name: string
  env: Record<string, string | undefined>
  says: RegExp
}

async function testCannotUpload(): Promise<void> {
  const root = makeApp('failing', { 'key.json': '{ "private_key": "SECRET-BYTES" ', 'out-unused': '' })
  const cases: CannotUpload[] = [
    { name: 'no bucket', env: {}, says: /no bucket is named\.\n.*VITE_FIREBASE_STORAGE_BUCKET/ },
    {
      name: 'no sign-in',
      env: { VITE_FIREBASE_STORAGE_BUCKET: BUCKET, STORAGE_EMULATOR_HOST: undefined },
      says: /there is no sign-in to Google Cloud\.\n.*gcloud auth application-default login/,
    },
    { name: 'refused', env: { VITE_FIREBASE_STORAGE_BUCKET: 'refused-bucket' }, says: /may not create objects\.\n.*roles\/storage\.objectUser/ },
    { name: 'no such bucket', env: { VITE_FIREBASE_STORAGE_BUCKET: 'missing-bucket' }, says: /Check the name of the bucket/ },
    {
      name: 'a key file that is not there',
      env: { VITE_FIREBASE_STORAGE_BUCKET: BUCKET, GOOGLE_APPLICATION_CREDENTIALS: '/nowhere/key.json' },
      says: /GOOGLE_APPLICATION_CREDENTIALS names \/nowhere\/key\.json, which is not a file/,
    },
  ]
  console.log('\nTest: a release that cannot upload stops the build')
  for (const { name, env, says } of cases) {
    const slug = name.replace(/\W+/g, '-')
    const [person, ci] = await Promise.all([
      build({ root, outDir: `out-${slug}` }, { ...env, ...RELEASE }),
      build({ root, outDir: `out-${slug}-ci` }, { ...env, CI: 'true' }),
    ])
    for (const [where, run, outDir] of [['on, no CI', person, `out-${slug}`], ['CI', ci, `out-${slug}-ci`]] as const) {
      assert(`${name}, ${where}: the build fails`, run.status !== 0, run.output)
      assert(`${name}, ${where}: it says what to do`, says.test(run.output) && run.output.includes('FSL_UPLOAD_MAPS=off'), run.output)
      assert(`${name}, ${where}: it says so once`, run.output.split('NOT uploaded').length === 2, run.output)
      assertNothingPublished(`${name}, ${where}`, path.join(root, outDir))
    }
  }

  console.log('\nTest: a key file that is not JSON is not printed')
  const broken = await build(
    { root, outDir: 'out-broken-key' },
    { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: BUCKET, GOOGLE_APPLICATION_CREDENTIALS: path.join(root, 'key.json'), STORAGE_EMULATOR_HOST: undefined },
  )
  assert('it fails', broken.status !== 0 && broken.output.includes('NOT uploaded'), broken.output)
  assert('nothing of the key is in the output', !broken.output.includes('SECRET'), broken.output)
}

interface Cell {
  asked: string | undefined
  ci: string | undefined
  then: 'uploads' | 'is no release' | 'is off' | 'stops'
}

function assertOneLineAtTheEnd(what: string, output: string, line: string): void {
  const ofThePlugin = output.split('\n').filter((written) => written.startsWith('[fsl]'))
  assert(`${what}: it says so once`, output.split(line).length === 2, output)
  assert(`${what}: as the last line of the plugin`, ofThePlugin.at(-1)?.includes(line) === true, output)
}

async function testWhichBuildsUpload(): Promise<void> {
  console.log('\nTest: FSL_UPLOAD_MAPS and CI decide whether a build uploads')
  const root = makeApp('cells')
  const cells: Cell[] = [
    { asked: undefined, ci: undefined, then: 'is no release' },
    { asked: undefined, ci: 'true', then: 'uploads' },
    { asked: '', ci: undefined, then: 'is no release' },
    { asked: '', ci: 'true', then: 'uploads' },
    { asked: undefined, ci: 'false', then: 'is no release' },
    { asked: 'on', ci: undefined, then: 'uploads' },
    { asked: 'on', ci: 'true', then: 'uploads' },
    { asked: 'off', ci: undefined, then: 'is off' },
    { asked: 'off', ci: 'true', then: 'is off' },
    { asked: 'yes', ci: undefined, then: 'stops' },
    { asked: 'yes', ci: 'true', then: 'stops' },
  ]
  await Promise.all(
    cells.map(async ({ asked, ci, then }, index) => {
      const what = `FSL_UPLOAD_MAPS=${JSON.stringify(asked) ?? 'not set'}, CI=${ci ?? 'not set'}`
      const releaseId = `cell-${index}`
      const outDir = `out-${index}`
      const run = await build(
        { root, outDir },
        { FSL_UPLOAD_MAPS: asked, CI: ci, VITE_RELEASE_ID: releaseId, VITE_FIREBASE_STORAGE_BUCKET: BUCKET },
      )
      const saved = savedUnder(releaseId)
      assert(`${what}: the bucket gets ${then === 'uploads' ? 'the maps' : 'nothing'}`, saved.length === (then === 'uploads' ? 3 : 0), saved.join(', '))
      assertNothingPublished(what, path.join(root, outDir))
      if (then === 'stops') {
        assert(`${what}: the build fails`, run.status !== 0, run.output)
        assert(`${what}: it names the value and the two it takes`, /FSL_UPLOAD_MAPS is 'yes'\. Set it to on,.* or to off,/.test(run.output), run.output)
        return
      }
      assert(`${what}: the build succeeds`, run.status === 0, run.output)
      assert(`${what}: the app has its release id`, read(path.join(root, outDir), 'index.html').includes(`<p>${releaseId}</p>`))
      if (then === 'uploads') assert(`${what}: it says it uploaded`, run.output.includes('Source map upload complete.'), run.output)
      if (then === 'is no release') assertOneLineAtTheEnd(what, run.output, NOT_A_RELEASE_LINE)
      if (then === 'is off') assertOneLineAtTheEnd(what, run.output, 'FSL_UPLOAD_MAPS=off')
    }),
  )

  console.log("\nTest: FSL_UPLOAD_MAPS and CI in Vite's env files are not read")
  const withFile = makeApp('asked-in-a-file', { '.env.production': 'FSL_UPLOAD_MAPS=on\nCI=true\n' })
  const run = await build({ root: withFile }, { VITE_RELEASE_ID: 'asked-in-a-file', VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the build succeeds and uploads nothing', run.status === 0 && savedUnder('asked-in-a-file').length === 0, run.output)
  assert('it says the build is not a release', run.output.includes(NOT_A_RELEASE_LINE), run.output)

  console.log('\nTest: a value that is neither on nor off stops a server build too')
  const ssr = await build({ root, outDir: 'out-ssr', build: { ssr: 'src/entryServer.ts' } }, { FSL_UPLOAD_MAPS: 'ON' })
  assert('the build fails', ssr.status !== 0 && ssr.output.includes("FSL_UPLOAD_MAPS is 'ON'"), ssr.output)

  console.log('\nTest: an app build that is not a release says so once')
  const app = await build({ root, kind: 'app', outDir: 'out-app' }, { VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
  assert('the build succeeds', app.status === 0, app.output)
  assertOneLineAtTheEnd('an app build', app.output, NOT_A_RELEASE_LINE)
}

async function testAFileThatIsNeverTaken(): Promise<void> {
  console.log('\nTest: a map that is never taken is given up after its limit, and the process can end')
  const script = path.join(WORK, 'silent.cts')
  fs.writeFileSync(
    script,
    [
      `const { uploadMapsInAThread } = require(${JSON.stringify(path.join(process.cwd(), 'src', 'tools', 'uploadInThread.ts'))})`,
      "const upload = { maps: [{ fileName: 'app.js.map', json: '{}' }], bucket: 'silent-bucket', releaseId: 'r1' }",
      'uploadMapsInAThread(upload, 1000).then((problem: { reason: string }) => console.log(problem.reason))',
    ].join('\n'),
  )
  const stuck = setTimeout(() => assert('the process ends', false, 'it was still running after 20 s'), 20_000)
  const run = await runProcess([script], process.cwd(), withoutThisMachinesSignIn({}))
  clearTimeout(stuck)
  assert('it says which map was not uploaded, and ends', run.status === 0 && run.output.includes('app.js.map was not uploaded within 1 s'), run.output)
}

async function testWhereItApplies(): Promise<void> {
  console.log('\nTest: only a production build')
  const apply = (fsl() as unknown as { apply: (config: object, env: { command: string }) => boolean }).apply
  const vitest = process.env.VITEST
  delete process.env.VITEST
  assert('a build', apply({}, { command: 'build' }))
  assert('not a dev server or a preview', !apply({}, { command: 'serve' }))
  assert('not build --watch', !apply({ build: { watch: {} } }, { command: 'build' }))
  process.env.VITEST = 'true'
  assert('not a test run of Vitest', !apply({}, { command: 'build' }))
  if (vitest === undefined) delete process.env.VITEST
  else process.env.VITEST = vitest
}

async function testEarlierMajors(): Promise<void> {
  for (const major of ['4', '5', '6', '7']) {
    console.log(`\nTest: Vite ${major}`)
    const root = makeApp(`vite-${major}`, {}, true)
    const commit = git(root, 'rev-parse', '--short', 'HEAD')
    const run = await build({ root, vite: `vite-${major}`, build: { sourcemap: true } }, { ...RELEASE, VITE_FIREBASE_STORAGE_BUCKET: BUCKET })
    assert(`vite ${major}: the build succeeds`, run.status === 0, run.output)
    assert(`vite ${major}: the maps are saved`, savedUnder(commit).length === 3, run.output)
    assertNothingPublished(`vite ${major}`, path.join(root, 'out'))
    await assertStackIsReadable(`vite ${major}`, path.join(root, 'out'), commit)
  }
}

async function testTheCommand(): Promise<void> {
  console.log('\nTest: fsl upload-sourcemaps says and does what it did')
  const root = path.join(WORK, 'command')
  fs.mkdirSync(path.join(root, 'dist'), { recursive: true })
  fs.writeFileSync(path.join(root, 'dist', 'app.js.map'), '{"version":3,"sources":[],"names":[],"mappings":""}')
  const command = (bucket: string, ...more: string[]) =>
    runProcess([CLI, 'upload-sourcemaps', `--bucket=${bucket}`, '--release=r1', ...more], root, withoutThisMachinesSignIn({}))
  const refused = await command('refused-bucket', '--embed-sourcemaps', '--backend=functions')
  assert('a refused upload with embedded maps exits 3', refused.status === 3 && refused.output.includes('GCS upload FAILED for release r1'), refused.output)
  fs.writeFileSync(path.join(root, 'dist', 'app.js.map'), '{"version":3,"sources":[],"names":[],"mappings":""}')
  const run = await command('command-bucket')
  assert('it exits 0', run.status === 0, run.output)
  const expected = [
    '[fsl] Uploading 1 source map(s) for release r1...',
    '  ✓ app.js.map → gs://command-bucket/sourcemaps/r1/app.js.map',
    '  ✗ deleted dist/app.js.map',
    '[fsl] Source map upload complete.',
  ]
  assert('with these lines', run.output.trim() === expected.join('\n'), run.output)
}

async function run(): Promise<void> {
  storage = await startFakeBucket()
  process.env.STORAGE_EMULATOR_HOST = storage.host
  process.env.HOME = path.join(WORK, 'home')
  fs.mkdirSync(process.env.HOME, { recursive: true })
  initLogger({ appId: 'shop', minSeverity: 'DEBUG' })
  try {
    await testWhereItApplies()
    await testReleaseFromGit()
    await testEarlierMajors()
    await Promise.all([testReleaseGivenAndOptions(), testNothingIsPublished(), testServerBuilds(), testTheCommand()])
    await testWhichBuildsUpload()
    await testCannotUpload()
    await testAFileThatIsNeverTaken()
  } finally {
    storage.close()
    fs.rmSync(WORK, { recursive: true, force: true })
  }
  reportResults()
}

run()
