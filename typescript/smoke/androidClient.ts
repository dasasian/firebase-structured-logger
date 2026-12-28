/**
 * Runs the Android client: the small app in `kotlin/live/`, as a release build, on an emulator of
 * its own with no window, whose disk is thrown away. The addresses hold the project, so they reach
 * the app through the standard input of `adb`, and are scrubbed from what the app printed.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFile, spawn, type ChildProcess } from 'child_process'
import { promisify } from 'util'
import { fileURLToPath } from 'url'
import { ANDROID_APP, planClientRun } from './checks.js'
import { scrubbed, whatTheBuildPrinted, type ClientProblem, type ClientSettings, type Destination, type FinishedClient } from './clientProgram.js'

const execFileAsync = promisify(execFile)
const GRADLE_PROJECT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../kotlin')
const APK = path.join(GRADLE_PROJECT, 'live/build/outputs/apk/release/live-release.apk')
const BOOT_TIME_LIMIT_MS = 180_000
const OUTCOME_TIME_LIMIT_MS = 200_000
const PORTS_OF_EMULATORS = Array.from({ length: 16 }, (_, i) => 5584 - 2 * i)

/** The top of the stack of the Android app's crash as a debug build writes it. */
export function crashFramesOfTheAndroidApp(): string {
  const source = fs.readFileSync(path.join(GRADLE_PROJECT, 'live/src/main/kotlin', ANDROID_APP.replaceAll('.', '/'), 'MainActivity.kt'), 'utf8')
  const lines = source.split('\n')
  const frame = (method: string, code: string) =>
    `\tat ${ANDROID_APP}.LiveRun.${method}(MainActivity.kt:${lines.findIndex((line) => line.trim() === code) + 1})`
  return [
    frame('takeTheLastCard', 'throw CheckoutError.Unhandled()'),
    frame('payTheLastOrder', 'takeTheLastCard()'),
    frame('crash$lambda$0', 'Handler(Looper.getMainLooper()).post { payTheLastOrder() }'),
  ].join('\n')
}

interface Tools {
  sdk: string
  java: string
  virtualDevice: string
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function works(command: string, args: string[]): Promise<boolean> {
  return execFileAsync(command, args).then(() => true, () => false)
}

async function findJava(): Promise<string | undefined> {
  const homes = [process.env.JAVA_HOME, '/opt/homebrew/opt/openjdk/libexec/openjdk.jdk/Contents/Home']
  for (const home of homes) if (home && (await works(path.join(home, 'bin/java'), ['-version']))) return home
  return undefined
}

/** The emulator is `FSL_SMOKE_AVD`, or else the last by name, the newest where names end in a version. */
async function findTools(): Promise<Tools | string> {
  const sdk = process.env.ANDROID_HOME || path.join(os.homedir(), 'Library/Android/sdk')
  if (!fs.existsSync(path.join(sdk, 'platform-tools/adb'))) return 'there is no Android SDK on this machine'
  const java = await findJava()
  if (!java) return 'there is no Java on this machine'
  const listed = await execFileAsync(path.join(sdk, 'emulator/emulator'), ['-list-avds']).then((r) => r.stdout, () => '')
  const virtualDevices = listed.split('\n').filter((line) => /^[\w.-]+$/.test(line)).sort()
  const virtualDevice = process.env.FSL_SMOKE_AVD || virtualDevices.at(-1)
  return virtualDevice ? { sdk, java, virtualDevice } : 'there is no Android emulator on this machine'
}

class Emulator {
  private constructor(private readonly adb: string, private readonly serial: string, private readonly child: ChildProcess) {}

  static async start({ sdk, virtualDevice }: Tools): Promise<Emulator> {
    const adb = path.join(sdk, 'platform-tools/adb')
    const { stdout: inUse } = await execFileAsync(adb, ['devices'])
    const port = PORTS_OF_EMULATORS.find((candidate) => !inUse.includes(`emulator-${candidate}`))
    if (port === undefined) throw new Error('every port for an emulator is taken')
    const child = spawn(path.join(sdk, 'emulator/emulator'), [
      '-avd', virtualDevice, '-port', String(port), '-read-only', '-no-snapshot', '-no-window', '-no-audio', '-no-boot-anim',
      '-no-metrics', '-gpu', 'swiftshader_indirect',
    ], { stdio: 'ignore' })
    const emulator = new Emulator(adb, `emulator-${port}`, child)
    const started = Date.now()
    while (Date.now() - started < BOOT_TIME_LIMIT_MS && child.exitCode === null) {
      const booted = await emulator.run(['shell', 'getprop', 'sys.boot_completed']).catch(() => '')
      if (booted.trim() === '1') return emulator
      await wait(1_000)
    }
    emulator.stop()
    throw new Error(`the emulator ${virtualDevice} did not start`)
  }

  async run(args: string[]): Promise<string> {
    const { stdout } = await execFileAsync(this.adb, ['-s', this.serial, ...args], { maxBuffer: 16 * 1024 * 1024 })
    return stdout
  }

  /** Runs a command that holds a secret: no argument of a program on this machine shows it. */
  async runSecretly(command: string): Promise<void> {
    const child = spawn(this.adb, ['-s', this.serial, 'shell'], { stdio: ['pipe', 'ignore', 'ignore'] })
    child.stdin.end(`${command}\n`)
    await new Promise((resolve) => child.once('close', resolve))
  }

  stop(): void {
    this.child.kill()
  }
}

async function startApp(emulator: Emulator, texts: Record<string, string>, isRestart: boolean): Promise<void> {
  const quoted = (text: string) => `'${text.split("'").join("'\\''")}'`
  const extras = Object.entries(texts).map(([name, text]) => `--es ${name} ${quoted(text)}`)
  await emulator.runSecretly(
    `am start -S -W -n ${ANDROID_APP}/.MainActivity --ez isRestart ${isRestart} ${extras.join(' ')}`)
}

async function outcomeOf(emulator: Emulator, start: string): Promise<string> {
  const started = Date.now()
  while (Date.now() - started < OUTCOME_TIME_LIMIT_MS) {
    const printed = await emulator.run(['logcat', '-d', '-v', 'raw', '-s', 'FSLLive:I'])
    const line = printed.split('\n').find((candidate) => candidate.startsWith(`${start} `))
    if (line) return line.slice(start.length + 1).trim()
    await wait(500)
  }
  return 'said nothing in time'
}

async function runOn(emulator: Emulator, destination: Destination, settings: ClientSettings): Promise<FinishedClient> {
  const run = planClientRun('android', destination.receiver, settings.base)
  const { hostname, port } = new URL(destination.url)
  if (hostname === '127.0.0.1') await emulator.run(['reverse', `tcp:${port}`, `tcp:${port}`])
  await emulator.run(['shell', 'pm', 'clear', ANDROID_APP])
  const texts = {
    url: destination.url,
    form: destination.receiver === 'callable' ? 'callable' : 'plain',
    router: destination.receiver === 'callable' ? 'navigation2' : 'navigation3',
    ...(destination.token ? { token: destination.token } : {}),
    appId: settings.appId,
    releaseId: settings.releaseId,
    runId: run.runId,
    errorMessage: run.errorMessage,
    lateMessage: run.lateMessage,
    feedbackText: run.feedbackText,
    fileName: run.fileName,
  }
  await startApp(emulator, texts, false)
  const visit = await outcomeOf(emulator, `${run.runId} visit`)
  await startApp(emulator, texts, true)
  const restart = await outcomeOf(emulator, `${run.runId} restart`)
  if (visit === 'sent' && restart === 'sent') return { run, exitCode: 0, output: 'the Android client sent every entry' }
  const ofFsl = await emulator.run(['logcat', '-d', '-v', 'raw', '-s', 'fsl', 'AndroidRuntime:E'])
  return { run, exitCode: 1, output: scrubbed(`the visit: ${visit}\nthe restart: ${restart}\n${ofFsl}`, destination) }
}

/** Builds the app, starts an emulator beside the build, and runs the app for one destination after another. */
export async function runAndroidClient(
  destinations: Destination[],
  settings: ClientSettings,
): Promise<{ problem?: ClientProblem; finished: FinishedClient[] }> {
  const tools = await findTools()
  if (typeof tools === 'string') return { problem: { client: 'android', notRun: tools }, finished: [] }
  const env = { ...process.env, ...settings.androidBuildEnv, JAVA_HOME: tools.java, ANDROID_HOME: tools.sdk }
  const building = execFileAsync('./gradlew', ['--console=plain', '-q', ':live:assembleRelease'], {
    cwd: GRADLE_PROJECT, env, maxBuffer: 64 * 1024 * 1024,
  }).then(() => undefined, whatTheBuildPrinted)
  const emulator = await Emulator.start(tools).catch((err: unknown) => String(err))
  const failure = await building
  if (typeof emulator === 'string') return { problem: { client: 'android', failure: emulator }, finished: [] }
  try {
    if (failure !== undefined) return { problem: { client: 'android', failure }, finished: [] }
    await emulator.run(['install', '-r', APK])
    const finished: FinishedClient[] = []
    for (const destination of destinations) finished.push(await runOn(emulator, destination, settings))
    return { finished }
  } finally {
    emulator.stop()
  }
}
