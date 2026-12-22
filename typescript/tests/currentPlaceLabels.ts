/**
 * `currentPlaceLabels()` (#109): a feedback form that is its own page sends the place it was
 * opened from. Checked on the sent entry.
 *
 * Run: npx tsx tests/currentPlaceLabels.ts
 */

import { spawnSync } from 'child_process'
import { jsdomWindow } from './browserStubs.js'

import { initLogger, sendFeedback, currentPlaceLabels } from '../src/client/index.js'
import { navigatedTo } from '../src/client/navigation.js'
import { setCurrentRoute } from '../src/client/breadcrumbs.js'
import { enableViews } from '../src/client/views.js'
import { captureEntries } from '../src/testing.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

const PLACE_KEYS = ['path', 'route', 'routeSource', 'screen', 'view']

const capture = captureEntries()

async function sent(message: string): Promise<LogPayload['labels']> {
  await capture.settled()
  const entry = capture.entries.findLast((e) => e.message === message)
  return JSON.parse(JSON.stringify(entry?.labels ?? {})) as LogPayload['labels']
}

function showOnly(view: string | undefined): void {
  jsdomWindow.document.body.innerHTML = view ? `<section data-fsl-view="${view}"></section>` : ''
}

function testBeforeInitLogger() {
  console.log('\nTest: before initLogger it does not throw, and every key is there')
  const place = currentPlaceLabels()
  assert('every key is there', Object.keys(place).sort().join(',') === PLACE_KEYS.join(','), Object.keys(place).join(','))
  assert('none has a value', Object.values(place).every((value) => value === undefined), JSON.stringify(place))
}

async function testItAgreesWithAnEntryWrittenNow() {
  console.log('\nTest: it gives the values an entry written at that moment gets')
  const logger = initLogger({ appId: 'place', releaseId: 'r1', logFunction: capture.logFunction })
  enableViews()
  setCurrentRoute({ screen: 'Checkout', route: '/orders/:id', path: '/orders/7', routeSource: 'pattern' })
  showOnly('payment')
  const place = currentPlaceLabels()
  logger.warning('written now')
  const labels = await sent('written now')
  for (const key of PLACE_KEYS as (keyof typeof place)[]) {
    assert(`${key} is the same`, place[key] !== undefined && labels[key] === place[key], `${labels[key]} / ${place[key]}`)
  }
}

async function testAFeedbackFormThatIsItsOwnPage() {
  console.log('\nTest: feedback from a form that is its own page gets the page it was opened from')
  navigatedTo('Checkout', { route: '/checkout', path: '/checkout' })
  showOnly('payment')
  const openedFrom = currentPlaceLabels()
  navigatedTo('Feedback', { route: '/feedback', path: '/feedback' })
  showOnly('feedback_form')

  sendFeedback('the discount did not apply', { labels: { ...openedFrom, rating: '5' } })
  const labels = await sent('the discount did not apply')
  assert('screen', labels.screen === 'Checkout', labels.screen)
  assert('route', labels.route === '/checkout', labels.route)
  assert('path', labels.path === '/checkout', labels.path)
  assert('view', labels.view === 'payment', labels.view)
  assert('the app\'s own label', labels.rating === '5', labels.rating)
}

async function testALabelWithNoValueReplacesToo() {
  console.log('\nTest: a form with its own view, opened from a page with none, sends no view')
  navigatedTo('Home')
  showOnly(undefined)
  const openedFrom = currentPlaceLabels()
  navigatedTo('Feedback', { route: '/feedback', path: '/feedback' })
  showOnly('feedback_form')

  sendFeedback('no view', { labels: openedFrom })
  const labels = await sent('no view')
  assert('no view', !('view' in labels), JSON.stringify(labels))
  assert('no route', !('route' in labels), JSON.stringify(labels))
  assert('no path', !('path' in labels), JSON.stringify(labels))
  assert('the screen it came from', labels.screen === 'Home', labels.screen)
}

function testInNodeWithNoWindow() {
  console.log('\nTest: in Node with no window it does not throw')
  const script =
    "import('./src/client/index.ts').then((m) => { const c = m.default ?? m; process.stdout.write(typeof window + ' ' + Object.keys(c.currentPlaceLabels()).sort().join(',')) })"
  const child = spawnSync('npx', ['tsx', '-e', script], { encoding: 'utf-8' })
  assert('it returns every key', child.stdout === `undefined ${PLACE_KEYS.join(',')}`, child.stdout + child.stderr)
}

type AppLabels = { rating?: string; orderId?: string }

/** Never called: `npm run typecheck` checks that these compile. */
export function theResultIsAssignableToTheLabelsOfEveryCall() {
  const openedFrom = currentPlaceLabels()
  sendFeedback('t', { labels: openedFrom })
  sendFeedback('t', { labels: { ...openedFrom, rating: '5' } })
  sendFeedback<AppLabels>('t', { labels: { ...openedFrom, rating: '5' } })

  const plain = initLogger({ appId: 'a', releaseId: 'r', logFunction: capture.logFunction })
  plain.sendFeedback('t', { labels: { ...openedFrom, rating: '5' } })
  plain.error(new Error('e'), openedFrom)
  plain.error(new Error('e'), { ...openedFrom, rating: '5' })

  const typed = initLogger<AppLabels>({ appId: 'a', releaseId: 'r', logFunction: capture.logFunction })
  typed.sendFeedback('t', { labels: openedFrom })
  typed.sendFeedback('t', { labels: { ...openedFrom, rating: '5' } })
  typed.error(new Error('e'), openedFrom)
  typed.error(new Error('e'), { ...openedFrom, rating: '5' })
}

async function run() {
  testInNodeWithNoWindow()
  testBeforeInitLogger()
  await testItAgreesWithAnEntryWrittenNow()
  await testAFeedbackFormThatIsItsOwnPage()
  await testALabelWithNoValueReplacesToo()
  reportResults()
}

run()
