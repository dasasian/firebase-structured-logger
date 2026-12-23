/**
 * One launch of the app in a shared case (`payload-cases/`), from its start or a `restart` step
 * to the next one. `payloadCases.ts` runs it as its own process, because a restarted app has
 * nothing in memory and keeps what was on disk.
 */

import fs from 'fs'
import {
  installFakeClock,
  advanceFakeTime,
  setOnline,
  setVisibility,
  localStorageStub,
  jsdomWindow,
} from './browserStubs.js'
import type { LogPayload } from '../src/shared/types.js'
import { SESSION_START, type Launch, type LaunchResult, type Step } from './payloadCaseFormat.js'


async function drain(): Promise<void> {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
}

function pathOf(route: string, ids: Record<string, string>): string {
  return route.replace(/:(\w+)/g, (_match, key: string) => {
    if (ids[key] === undefined) throw new Error(`the route ${route} has no id "${key}"`)
    return ids[key]
  })
}

async function play(launch: Launch): Promise<LaunchResult> {
  let nowSeconds = launch.startSeconds
  installFakeClock(SESSION_START + nowSeconds * 1000)
  for (const [key, value] of Object.entries(launch.storage)) localStorageStub.setItem(key, value)

  const client = await import('../src/client/index.js')
  const { navigatedTo } = await import('../src/client/navigation.js')
  const { enableViews } = await import('../src/client/views.js')
  const { trace } = await import('../src/client/timing.js')

  let sendsWork = launch.sendsWork
  let refusal = launch.refusal
  const refusedForGood: string[] = []
  const delivered: LogPayload[] = []
  const refused: LogPayload[] = []
  const placeLabels = new Map<string, ReturnType<typeof client.currentPlaceLabels>>()

  async function advanceTo(seconds: number): Promise<void> {
    while (nowSeconds < seconds) {
      const next = Math.min(seconds, nowSeconds + 1)
      advanceFakeTime(Math.round((next - nowSeconds) * 1000))
      nowSeconds = next
      await drain()
    }
  }

  async function runTraceStep(name: string, outcome: 'succeeds' | 'fails' | 'cancelled', inTwoHalves = false): Promise<void> {
    const thrown = new Error(`${name} ${outcome}`)
    if (outcome === 'cancelled') thrown.name = 'AbortError'
    if (inTwoHalves) {
      await trace('payload-case', (running) => running.startStep(name).end(outcome === 'succeeds' ? undefined : thrown))
      return
    }
    let caught: unknown
    await trace('payload-case', (running) =>
      running.step(name, () => {
        if (outcome !== 'succeeds') throw thrown
      }),
    ).catch((error: unknown) => {
      caught = error
    })
    const expected = outcome === 'succeeds' ? undefined : thrown
    if (caught !== expected) throw new Error(`the step "${name}" did not pass its error on unchanged`)
  }

  const logger = client.initLogger({
    appId: launch.appId,
    releaseId: launch.releaseId,
    minSeverity: 'WARNING',
    async logFunction(payload) {
      const asSent = JSON.parse(JSON.stringify(payload)) as LogPayload
      if (refusal === 'entry' || (refusal === 'files' && asSent.attachments)) {
        refused.push(asSent)
        refusedForGood.push(asSent.labels.clientEntryId ?? '')
        const isTooLarge = refusal === 'files'
        throw new client.EntryRefused(isTooLarge ? '413' : '400', { tooLarge: isTooLarge })
      }
      if (!sendsWork) {
        refused.push(asSent)
        throw new Error('the send was refused')
      }
      delivered.push(asSent)
    },
  })
  enableViews()
  advanceFakeTime(0)
  await drain()

  async function apply(step: Step): Promise<void> {
    const document = jsdomWindow.document
    switch (step.do) {
      case 'screen':
        navigatedTo(step.name, step.route ? { route: step.route, path: pathOf(step.route, step.ids ?? {}) } : {})
        return
      case 'openView': {
        const view = document.createElement('div')
        view.setAttribute('data-fsl-view', step.name)
        document.body.appendChild(view)
        return
      }
      case 'closeView': {
        const open = [...document.querySelectorAll('[data-fsl-view]')]
        const view = open.reverse().find((element) => element.getAttribute('data-fsl-view') === step.name)
        if (!view) throw new Error(`no view "${step.name}" is open`)
        view.remove()
        return
      }
      case 'action':
        client.bc.action(step.name)
        return
      case 'setUser':
        logger.setUser(step.id, step.labels)
        return
      case 'setLabels':
        logger.setLabels(Object.fromEntries(Object.entries(step.labels).map(([name, value]) => [name, value ?? undefined])))
        return
      case 'clearUser':
        logger.clearUser()
        return
      case 'error': {
        const error = new Error(step.message)
        error.name = step.type
        logger.error(error, step.labels)
        return
      }
      case 'warning':
        logger.warning(step.message, step.labels)
        return
      case 'feedback': {
        const taken = step.placeLabels === undefined ? {} : placeLabels.get(step.placeLabels)
        if (!taken) throw new Error(`no place labels were taken as "${step.placeLabels}"`)
        const files = step.files && Object.fromEntries(step.files.map((name) => [name, new Blob(['content'])]))
        client.sendFeedback(step.text, { labels: { ...taken, ...step.labels }, attachments: files })
        return
      }
      case 'takePlaceLabels':
        placeLabels.set(step.as, client.currentPlaceLabels())
        return
      case 'step':
        return runTraceStep(step.name, step.outcome, step.startStep)
      case 'offline':
      case 'online':
        setOnline(step.do === 'online')
        return
      case 'background':
      case 'foreground':
        setVisibility(step.do === 'background' ? 'hidden' : 'visible')
        return
      case 'sends':
        sendsWork = step.work
        refusal = step.refusal
        return
      case 'wait':
        return
      default:
        throw new Error(`unknown step "${(step as { do: string }).do}"`)
    }
  }

  for (const step of launch.steps) {
    await advanceTo(step.atSeconds)
    for (let i = 0; i < ('times' in step ? (step.times ?? 1) : 1); i++) {
      await apply(step)
      await drain()
    }
  }

  const storage: Record<string, string> = {}
  for (let i = 0; i < jsdomWindow.localStorage.length; i++) {
    const key = jsdomWindow.localStorage.key(i) as string
    storage[key] = jsdomWindow.localStorage.getItem(key) as string
  }
  return { delivered, refused, refusedForGood, storage, sendsWork, refusal }
}

async function main(): Promise<void> {
  const [launchFile, resultFile] = process.argv.slice(2)
  const launch = JSON.parse(fs.readFileSync(launchFile, 'utf-8')) as Launch
  fs.writeFileSync(resultFile, JSON.stringify(await play(launch)))
  process.exit(0)
}

main().catch((error: unknown) => {
  console.error(`launch failed: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
})
