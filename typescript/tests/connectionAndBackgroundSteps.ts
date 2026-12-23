/**
 * The `state` steps for the connection and for leaving the page (#109). They are in the trail
 * of the next entry, send nothing on their own, and only a change is a step.
 *
 * Run: npx tsx tests/connectionAndBackgroundSteps.ts
 */

import { spawnSync } from 'child_process'
import { setOnline, setVisibility, aMinuteLater } from './browserStubs.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

const STEPS = ['connection_lost', 'connection_back', 'app_background', 'app_foreground']

/** The client reads the connection and the visibility when it loads, so they are set first. */
async function loadTheClientOnAPageThatOpenedOfflineInABackgroundTab() {
  setOnline(false)
  setVisibility('hidden')
  return {
    ...(await import('../src/client/logger.js')),
    ...(await import('../src/client/breadcrumbs.js')),
    ...(await import('../src/client/rateLimiter.js')),
    ...(await import('../src/testing.js')),
  }
}

type Client = Awaited<ReturnType<typeof loadTheClientOnAPageThatOpenedOfflineInABackgroundTab>>

const stepsInTrail = (client: Client) =>
  client.getLastBreadcrumbs(50).filter((crumb) => STEPS.includes(crumb.name)).map((crumb) => crumb.name).join(',')

function testWithoutInitLogger() {
  console.log('\nTest: an app that never calls initLogger gets no steps')
  const script = `
    (async () => {
      const stubs = await import('./tests/browserStubs.ts')
      await import('./src/client/logger.ts')
      const trail = await import('./src/client/breadcrumbs.ts')
      const { setOnline, setVisibility } = stubs.default ?? stubs
      setOnline(false)
      setVisibility('hidden')
      setOnline(true)
      setVisibility('visible')
      process.stdout.write(JSON.stringify((trail.default ?? trail).getLastBreadcrumbs(50)))
    })()
  `
  const child = spawnSync('npx', ['tsx', '-e', script], { encoding: 'utf-8' })
  assert('the trail is empty', child.stdout === '[]', child.stdout + child.stderr)
}

async function run() {
  testWithoutInitLogger()
  const client = await loadTheClientOnAPageThatOpenedOfflineInABackgroundTab()

  const capture = client.captureEntries()
  const logger = client.initLogger({ appId: 'steps', releaseId: 'r1', logFunction: capture.logFunction })
  const sent = async (message: string): Promise<LogPayload | undefined> => {
    await capture.settled()
    return capture.entries.findLast((entry) => entry.message === message)
  }
  const trailOf = (entry: LogPayload | undefined) =>
    (entry?.jsonPayload?.breadcrumbs ?? []).map((crumb) => `${crumb.type}:${crumb.name}`).join(',')

  console.log('\nTest: a page that is offline and in the background adds nothing until that changes')
  setOnline(false)
  setVisibility('hidden')
  assert('the same state is no step', stepsInTrail(client) === '', stepsInTrail(client))

  console.log('\nTest: each change is a step in the trail of the next entry, and none sends an entry')
  setOnline(true)
  setVisibility('visible')
  setOnline(false)
  setVisibility('hidden')
  await capture.settled()
  assert('nothing was sent', capture.entries.length === 0, JSON.stringify(capture.entries))
  logger.warning('after the steps')
  assert(
    'the four steps are in its trail, in order, as state breadcrumbs',
    trailOf(await sent('after the steps')) ===
      'state:connection_back,state:app_foreground,state:connection_lost,state:app_background',
    trailOf(await sent('after the steps')),
  )
  assert(
    'a step carries no data',
    client.getLastBreadcrumbs(50).every((crumb) => crumb.data === undefined),
  )

  console.log('\nTest: the same state twice in a row is one step')
  client.resetSession()
  setOnline(false)
  setOnline(false)
  setVisibility('hidden')
  setVisibility('hidden')
  assert('one of each', stepsInTrail(client) === 'connection_lost,app_background', stepsInTrail(client))

  console.log('\nTest: a second initLogger does not add the steps twice')
  client.initLogger({ appId: 'steps', releaseId: 'r1', logFunction: capture.logFunction })
  client.resetSession()
  setOnline(true)
  setVisibility('visible')
  assert('one of each', stepsInTrail(client) === 'connection_back,app_foreground', stepsInTrail(client))

  console.log('\nTest: resetSession() — the next test does not lose its first step')
  setOnline(false)
  setVisibility('hidden')
  client.resetSession()
  setOnline(false)
  setVisibility('hidden')
  assert('both are steps again', stepsInTrail(client) === 'connection_lost,app_background', stepsInTrail(client))

  console.log('\nTest: clearUser() empties the trail and the state stays known')
  logger.clearUser()
  setOnline(false)
  assert('still offline is still no step', stepsInTrail(client) === '', stepsInTrail(client))

  console.log('\nTest: an entry logged right after the tab is hidden has app_background')
  client.resetSession()
  capture.clear()
  setVisibility('hidden')
  logger.warning('just hidden')
  assert('it is in the trail', trailOf(await sent('just hidden')) === 'state:app_background', trailOf(await sent('just hidden')))

  console.log('\nTest: what waits to be sent when the tab is hidden keeps the trail it was written with')
  client.resetSession()
  capture.clear()
  setVisibility('visible')
  let refusing = true
  const refused: LogPayload[] = []
  const offlineLogger = client.initLogger({
    appId: 'steps',
    releaseId: 'r1',
    logFunction: async (data) => {
      if (refusing) {
        refused.push(data)
        throw new Error('no network')
      }
      return capture.logFunction(data)
    },
  })
  const realConsoleError = console.error
  console.error = () => {}
  offlineLogger.warning('waits')
  await capture.settled()
  console.error = realConsoleError
  refusing = false
  await aMinuteLater(() => setVisibility('hidden'))
  const late = await sent('waits')
  assert('it was sent on hidden', late?.labels.sentLate === 'true', JSON.stringify(late?.labels))
  assert('its trail has no later step', trailOf(late) === trailOf(refused[0]), `${trailOf(late)} / ${trailOf(refused[0])}`)

  console.log('\nTest: a step does not change the repeat signature')
  client.resetSession()
  capture.clear()
  client.configureRateLimiter({ duplicateLimit: 1 })
  const again = client.initLogger({ appId: 'steps', releaseId: 'r1', logFunction: capture.logFunction })
  const realWarn = console.warn
  console.warn = () => {}
  again.error(new Error('same crash'))
  setOnline(false)
  again.error(new Error('same crash'))
  console.warn = realWarn
  await capture.settled()
  assert('the second is counted as a repeat', capture.entries.length === 1, `got ${capture.entries.length}`)

  reportResults()
}

run()
