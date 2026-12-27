/**
 * Runs the real clients of every platform as programs of their own: the web's `realClient.ts`, the
 * Mac program in `swift/live/` and the Android app of `androidClient.ts`. The addresses hold the project, so they go in through
 * the environment, as the token does, and are scrubbed from anything a program printed.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { fileURLToPath } from 'url'
import { runAndroidClient } from './androidClient.js'
import { planClientRun, type ClientName } from './checks.js'
import { scrubbed, whatTheBuildPrinted, type ClientProblem, type ClientSettings, type Destination, type FinishedClient } from './clientProgram.js'

const execFileAsync = promisify(execFile)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SWIFT_PACKAGE = path.join(HERE, '../../swift/live')
const PROGRAM_TIME_LIMIT_MS = 240_000

export interface StartedClients {
  finished: Promise<{ clients: FinishedClient[]; problems: ClientProblem[] }>
}

interface SwiftProgram {
  path?: string
  notRun?: string
  failure?: string
}

async function buildSwiftProgram(): Promise<SwiftProgram> {
  if (process.platform !== 'darwin') return { notRun: 'it needs a Mac' }
  try {
    await execFileAsync('swift', ['--version'])
  } catch {
    return { notRun: 'there is no Swift on this machine' }
  }
  try {
    const inPackage = { cwd: SWIFT_PACKAGE, maxBuffer: 64 * 1024 * 1024 }
    await execFileAsync('swift', ['build'], inPackage)
    const { stdout } = await execFileAsync('swift', ['build', '--show-bin-path'], inPackage)
    return { path: path.join(stdout.trim(), 'FSLLive') }
  } catch (err) {
    return { failure: whatTheBuildPrinted(err) }
  }
}

async function runClient(
  client: ClientName,
  destination: Destination,
  settings: ClientSettings,
  command: string,
  args: string[],
  ownEnv: Record<string, string>,
): Promise<FinishedClient> {
  const run = planClientRun(client, destination.receiver, settings.base)
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...ownEnv,
    FSL_SMOKE_URL: destination.url,
    FSL_SMOKE_FORM: destination.receiver === 'callable' ? 'callable' : 'plain',
    FSL_SMOKE_TOKEN: destination.token ?? '',
    FSL_SMOKE_APP_ID: settings.appId,
    FSL_SMOKE_RELEASE_ID: settings.releaseId,
    FSL_SMOKE_RUN_ID: run.runId,
    FSL_SMOKE_ERROR_MESSAGE: run.errorMessage,
    FSL_SMOKE_LATE_MESSAGE: run.lateMessage,
    FSL_SMOKE_FEEDBACK_TEXT: run.feedbackText,
    FSL_SMOKE_FILE_NAME: run.fileName,
  }
  try {
    const { stdout, stderr } = await execFileAsync(command, args, { env, encoding: 'utf-8', timeout: PROGRAM_TIME_LIMIT_MS })
    return { run, exitCode: 0, output: scrubbed(stdout + stderr, destination) }
  } catch (err) {
    const failed = err as { code?: number; stdout?: string; stderr?: string }
    return {
      run,
      exitCode: typeof failed.code === 'number' ? failed.code : 1,
      output: scrubbed(`${failed.stdout ?? ''}${failed.stderr ?? ''}`, destination),
    }
  }
}

/** The iOS program keeps its waiting entries under a home made for this one run, never the person's. */
async function runSwiftClient(program: string, destination: Destination, settings: ClientSettings): Promise<FinishedClient> {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'fsl-smoke-home-'))
  try {
    return await runClient('ios', destination, settings, program, [], { HOME: home, CFFIXED_USER_HOME: home })
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
}

async function runWebClient(destinations: Destination[], settings: ClientSettings): Promise<FinishedClient[]> {
  const args = ['--import', 'tsx', path.join(HERE, 'realClient.ts')]
  return Promise.all(destinations.map((destination) => runClient('web', destination, settings, process.execPath, args, {})))
}

async function runIosClient(
  destinations: Destination[],
  settings: ClientSettings,
): Promise<{ problem?: ClientProblem; finished: FinishedClient[] }> {
  const { path: program, notRun, failure } = await buildSwiftProgram()
  if (!program) return { problem: { client: 'ios', notRun, failure }, finished: [] }
  return { finished: await Promise.all(destinations.map((destination) => runSwiftClient(program, destination, settings))) }
}

/** Starts every client together, each at every destination. */
export function startClients(destinations: Destination[], settings: ClientSettings): StartedClients {
  const running = Promise.all([
    runWebClient(destinations, settings),
    runIosClient(destinations, settings),
    runAndroidClient(destinations, settings),
  ])
  return {
    finished: running.then(([web, ios, android]) => ({
      clients: [...web, ...ios.finished, ...android.finished],
      problems: [ios.problem, android.problem].filter((problem) => problem !== undefined),
    })),
  }
}
