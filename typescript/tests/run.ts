/**
 * `npm test`: every suite, a few at once, each in a process of its own. A suite's output is
 * printed whole when it ends; the last lines are the totals and the suites that failed.
 *
 * Run: npx tsx tests/run.ts
 */

import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TYPESCRIPT_NODE_ARGS } from './typeScriptProcess.js'

interface Suite {
  name: string
  emulator?: true
  /** Runs in a temporary folder: it writes and removes `sourcemaps/` in its working folder. */
  ownFolder?: true
  /** It builds into `dist/`, so two such suites never run beside each other. */
  buildsDist?: true
}

const SUITES: Suite[] = [
  { name: 'logger' },
  { name: 'browserBundle' },
  { name: 'breadcrumbs' },
  { name: 'navigation', buildsDist: true },
  { name: 'actions' },
  { name: 'vueRouterNavigation' },
  { name: 'reactRouterNavigation' },
  { name: 'testing', buildsDist: true },
  { name: 'timing' },
  { name: 'rateLimiter' },
  { name: 'rateLimiterStorageFails' },
  { name: 'waitingEntries' },
  { name: 'droppedEntries' },
  { name: 'callableAnswers' },
  { name: 'errorHandler' },
  { name: 'attachments' },
  { name: 'feedback' },
  { name: 'errorBreadcrumb' },
  { name: 'connectionAndBackgroundSteps' },
  { name: 'currentPlaceLabels' },
  { name: 'paths' },
  { name: 'loadsWithoutOptionalPeers' },
  { name: 'sourceMapStripping' },
  { name: 'errorPayload', emulator: true },
  { name: 'requestLogger', emulator: true },
  { name: 'webRequest' },
  { name: 'serverTrace', emulator: true },
  { name: 'handler', emulator: true },
  { name: 'views', emulator: true },
  { name: 'httpHandler', emulator: true },
  { name: 'expressMount', emulator: true },
  { name: 'httpsLogFunction', emulator: true },
  { name: 'receiver' },
  { name: 'shortenedStack' },
  { name: 'savesAreWaitedFor' },
  { name: 'symbolication', emulator: true, ownFolder: true },
  { name: 'publicApi', emulator: true },
  { name: 'configureTwice', emulator: true },
  { name: 'deprecatedNames', emulator: true },
  { name: 'productionOutput' },
  { name: 'storageChain', ownFolder: true },
  { name: 'entrySize' },
  { name: 'handlerSymbolication', ownFolder: true },
  { name: 'releaseResolution', ownFolder: true },
  { name: 'sourceMapCacheBounds' },
  { name: 'sourceMapCacheKey' },
  { name: 'sourceMapCacheMemory' },
  { name: 'mapAskedAgain' },
  { name: 'nativeStack' },
  { name: 'doctor' },
  { name: 'doctorProcess' },
  { name: 'uploadSourcemapsBackend' },
  { name: 'vitePlugin' },
  { name: 'labelKeys' },
  { name: 'logsQuery' },
  { name: 'logsSchema' },
  { name: 'logsEntriesFslWrote' },
  { name: 'logsKeyFile' },
  { name: 'logsLocal', emulator: true },
  { name: 'localLogFile' },
  { name: 'localFiles' },
  { name: 'installSkills' },
  { name: 'commandFlags' },
  { name: 'cliHelp' },
  { name: 'capabilities', emulator: true },
  { name: 'readmeQuickStart' },
  { name: 'readmeQuickStartBackend' },
  { name: 'reactRouterNavigateElement' },
  { name: 'frameworkErrorsReact' },
  { name: 'frameworkErrorsVue' },
  { name: 'frameworkHooksWithoutLogger' },
  { name: 'payloadCases' },
  { name: 'serverCases' },
  { name: 'receivedAsBefore' },
  { name: 'refuseCandidateAsLatest' },
]

const NOT_SUITES = [
  'browserStubs',
  'deprecatedList',
  'fakeBucket',
  'fakeStorage',
  'localFilesApp',
  'labelsTypeLimit',
  'localLogFileApp',
  'logsHelpers',
  'payloadCaseFormat',
  'payloadCaseLaunch',
  'run',
  'testHelpers',
  'typeScriptProcess',
  'viteBuildProcess',
  'withLoggingTriggers',
]

const AT_ONCE = Math.min(4, os.availableParallelism())
const TIME_LIMIT_SECONDS = 120

const TESTS = path.join(process.cwd(), 'tests')

interface Outcome {
  name: string
  passed: number
  failed: number
  /** Why the suite fails the run; absent when it passed. */
  problem?: string
}

const running = new Set<number>()

function killGroup(pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ESRCH') throw err
  }
}

function environmentOf(suite: Suite): NodeJS.ProcessEnv {
  const env = { ...process.env }
  delete env.FUNCTIONS_EMULATOR
  if (suite.emulator) env.FUNCTIONS_EMULATOR = 'true'
  if (suite.ownFolder) env.TSX_TSCONFIG_PATH = path.join(process.cwd(), 'tsconfig.json')
  return env
}

function problemOf(code: number | null, signal: NodeJS.Signals | null, timedOut: boolean, result: RegExpMatchArray | undefined): string | undefined {
  if (timedOut) return `ran past ${TIME_LIMIT_SECONDS} s`
  if (signal) return `ended by ${signal}`
  if (result && Number(result[2]) > 0) return `${result[2]} failed`
  if (code !== 0) return `exit code ${code}`
  if (!result) return 'printed no result line'
  if (Number(result[1]) === 0) return 'no check passed'
  return undefined
}

function runSuite(suite: Suite): Promise<Outcome> {
  const folder = suite.ownFolder ? fs.mkdtempSync(path.join(os.tmpdir(), `fsl-suite-${suite.name}-`)) : undefined
  const started = Date.now()
  const child = spawn(process.execPath, [...TYPESCRIPT_NODE_ARGS, path.join(TESTS, `${suite.name}.ts`)], {
    cwd: folder ?? process.cwd(),
    env: environmentOf(suite),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  const pid = child.pid as number
  running.add(pid)

  const output: Buffer[] = []
  const standardOutput: Buffer[] = []
  child.stdout.on('data', (chunk: Buffer) => {
    output.push(chunk)
    standardOutput.push(chunk)
  })
  child.stderr.on('data', (chunk: Buffer) => output.push(chunk))

  let timedOut = false
  const limit = setTimeout(() => {
    timedOut = true
    killGroup(pid)
  }, TIME_LIMIT_SECONDS * 1000)

  return new Promise((resolve) => {
    child.on('close', (code, signal) => {
      clearTimeout(limit)
      running.delete(pid)
      if (folder) fs.rmSync(folder, { recursive: true, force: true })
      const result = [...Buffer.concat(standardOutput).toString().matchAll(/^Results: (\d+) passed, (\d+) failed$/gm)].pop()
      const problem = problemOf(code, signal, timedOut, result)
      const seconds = ((Date.now() - started) / 1000).toFixed(1)
      process.stdout.write(`\n=== ${suite.name} (${seconds} s)${problem ? ` FAILED: ${problem}` : ''}\n`)
      process.stdout.write(Buffer.concat(output))
      resolve({ name: suite.name, passed: Number(result?.[1] ?? 0), failed: Number(result?.[2] ?? 0), problem })
    })
  })
}

async function runAll(): Promise<Outcome[]> {
  const waiting = [...SUITES]
  const outcomes: Outcome[] = []
  let distInUse = false
  return new Promise((resolve, reject) => {
    const startMore = () => {
      while (running.size < AT_ONCE) {
        const next = waiting.findIndex((suite) => !(suite.buildsDist && distInUse))
        if (next === -1) break
        const [suite] = waiting.splice(next, 1)
        if (suite.buildsDist) distInUse = true
        runSuite(suite).then((outcome) => {
          outcomes.push(outcome)
          if (suite.buildsDist) distInUse = false
          startMore()
        }).catch(reject)
      }
      if (outcomes.length === SUITES.length) resolve(outcomes)
    }
    startMore()
  })
}

function filesInNoList(): string[] {
  const listed = new Set([...SUITES.map((suite) => suite.name), ...NOT_SUITES])
  return fs
    .readdirSync(TESTS)
    .filter((file) => /\.[cm]?[jt]sx?$/.test(file))
    .filter((file) => !listed.has(file.replace(/\.ts$/, '')))
}

async function main(): Promise<void> {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) {
    process.on(signal, () => {
      running.forEach(killGroup)
      process.exit(130)
    })
  }
  const started = Date.now()
  const outcomes = await runAll()
  const unlisted = filesInNoList()
  const failures = [
    ...outcomes.filter((outcome) => outcome.problem).map((outcome) => `${outcome.name}: ${outcome.problem}`),
    ...unlisted.map((file) => `tests/${file}: in neither list of tests/run.ts`),
  ]
  const total = (key: 'passed' | 'failed') => outcomes.reduce((sum, outcome) => sum + outcome[key], 0)
  const seconds = ((Date.now() - started) / 1000).toFixed(1)
  console.log(`\n${'═'.repeat(40)}`)
  console.log(`${outcomes.length} suites, ${total('passed')} checks passed, ${total('failed')} failed, ${seconds} s, ${AT_ONCE} at once`)
  if (failures.length === 0) return
  console.log(`FAILED:\n${failures.map((failure) => `  ${failure}`).join('\n')}`)
  process.exitCode = 1
}

main().catch((err) => {
  running.forEach(killGroup)
  console.error(err)
  process.exit(1)
})
