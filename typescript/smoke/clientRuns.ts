/**
 * Runs the real clients of both platforms as programs of their own: the web's `realClient.ts`
 * and the Mac program in `swift/live/`. The addresses hold the project, so they go in through
 * the environment, as the token does, and are scrubbed from anything a program printed.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { fileURLToPath } from 'url'
import { planClientRun, type ClientName, type ClientRun, type ReceiverName } from './checks.js'

const execFileAsync = promisify(execFile)
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SWIFT_PACKAGE = path.join(HERE, '../../swift/live')
const PROGRAM_TIME_LIMIT_MS = 240_000

export interface Destination {
  receiver: ReceiverName
  url: string
  token?: string
}

export interface FinishedClient {
  run: ClientRun
  exitCode: number
  output: string
}

export interface StartedClients {
  /** Why the iOS client was not run, on a machine that cannot run it. */
  iosNotRun?: string
  /** What `swift build` printed, when the program did not build. */
  iosBuildError?: string
  finished: Promise<FinishedClient[]>
}

export interface ClientSettings {
  base: string
  appId: string
  releaseId: string
}

interface SwiftProgram {
  path?: string
  notRun?: string
  buildError?: string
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
    const failed = err as { stdout?: string; stderr?: string }
    return { buildError: `${failed.stdout ?? ''}${failed.stderr ?? ''}`.slice(-4_000) }
  }
}

function scrubbed(text: string, destination: Destination): string {
  const secrets: Array<[string, string]> = [
    [destination.url, '<url>'],
    [new URL(destination.url).host, '<host>'],
    ...(destination.token ? [[destination.token, '<token>'] as [string, string]] : []),
  ]
  return secrets.reduce((scrubbing, [secret, name]) => scrubbing.split(secret).join(name), text)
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

/** Builds the iOS program, then starts every client at every destination together. */
export async function startClients(destinations: Destination[], settings: ClientSettings): Promise<StartedClients> {
  const web = destinations.map((destination) =>
    runClient('web', destination, settings, process.execPath, ['--import', 'tsx', path.join(HERE, 'realClient.ts')], {}))
  const swift = await buildSwiftProgram()
  const program = swift.path
  const ios = program ? destinations.map((destination) => runSwiftClient(program, destination, settings)) : []
  return { iosNotRun: swift.notRun, iosBuildError: swift.buildError, finished: Promise.all([...web, ...ios]) }
}
