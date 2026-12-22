/**
 * `fsl logs` reads the entries fsl wrote unless `--all` asks for every line, says "not known"
 * after a scan that stopped at its limit, and refuses a word it does not know.
 * The filter is read from the requests the fake transport recorded, and held against lines
 * the backend logger really wrote; whether Cloud Logging reads `labels.logId:*` as "has the
 * label" needs a real project.
 *
 * Run: npx tsx tests/logsEntriesFslWrote.ts
 */

import fs from 'fs'
import path from 'path'
import { initializeApp } from 'firebase-admin/app'
import { HttpsError, type CallableRequest } from 'firebase-functions/v2/https'
import { initLogger } from '../src/functions/logger.js'
import { createClientLogHandler } from '../src/functions/logHandler.js'
import { getLogger, withLogging } from '../src/functions/requestLogger.js'
import { configureTraces, trace } from '../src/functions/trace.js'
import { assert, reportResults } from './testHelpers.js'
import { FAKE_BUCKET, FAKE_PROJECT, cloudEntry, runFsl, tempProject, withFirebaserc } from './logsHelpers.js'
import { MAX_CLOUD_ENTRIES } from '../src/tools/logs/command.js'

process.env.STORAGE_EMULATOR_HOST = 'http://127.0.0.1:9'
initializeApp({ projectId: 'demo-entries-fsl-wrote' })

const LOG_ID_TERM = '(labels.logId:* OR jsonPayload.labels.logId:*)'
const ALL_HINT = '--all also reads lines fsl did not write.'

function projectWithFirebaserc(): string {
  const cwd = tempProject()
  withFirebaserc(cwd)
  return cwd
}

type Line = Record<string, unknown>

async function linesWrittenBy(write: () => unknown): Promise<Line[]> {
  const chunks: string[] = []
  const realOut = process.stdout.write
  const realErr = process.stderr.write
  const realWarn = console.warn
  const grab = ((chunk: unknown) => {
    chunks.push(String(chunk))
    return true
  }) as typeof process.stdout.write
  process.stdout.write = grab
  process.stderr.write = grab
  console.warn = () => {}
  try {
    await write()
    for (let i = 0; i < 25; i++) await new Promise((resolve) => setTimeout(resolve, 1))
  } finally {
    process.stdout.write = realOut
    process.stderr.write = realErr
    console.warn = realWarn
  }
  return chunks.join('').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as Line)
}

function labelsOf(line: Line | undefined): Record<string, string> {
  return (line?.['logging.googleapis.com/labels'] as Record<string, string> | undefined) ?? {}
}

/** The line as Cloud Logging stores it: the labels key is promoted, the rest is the payload. */
function asIngested(line: Line): Record<string, unknown> {
  const { 'logging.googleapis.com/labels': labels, severity, ...jsonPayload } = line
  return { labels, severity, jsonPayload }
}

function alternativeHolds(alternative: string, entry: Record<string, unknown>): boolean {
  const parsed = /^([\w.]+)(?::\*|="([^"]*)")$/.exec(alternative)
  if (!parsed) throw new Error(`this suite cannot evaluate the filter alternative: ${alternative}`)
  const [, field, wanted] = parsed
  const found = field.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], entry)
  return wanted === undefined ? found !== undefined : found === wanted
}

function labelTermsHold(filter: string, line: Line): boolean {
  const terms = filter.split(' AND ').filter((term) => term.includes('labels.') && !term.includes('resource.type'))
  if (terms.length === 0) throw new Error(`no label term in the filter: ${filter}`)
  return terms.every((term) => term.slice(1, -1).split(' OR ').some((alternative) => alternativeHolds(alternative, asIngested(line))))
}

async function filterOf(argv: string[]): Promise<string> {
  const run = await runFsl(argv, { cwd: projectWithFirebaserc(), cloud: [] })
  return run.cloudRequests[0].filter
}

function assertFound(name: string, lines: Line[], filter: string): void {
  assert(`${name}: the filter finds the line`, lines.length > 0 && lines.every((line) => labelTermsHold(filter, line)), JSON.stringify(lines).slice(0, 300))
}

async function testALineWrittenWithoutInitLoggerIsFound() {
  console.log('\nTest: with no initLogger a line has no appId and is still found')
  const lines = await linesWrittenBy(() => getLogger().error(new Error('before init')))
  assert('no appId', lines.length === 1 && !('appId' in labelsOf(lines[0])), JSON.stringify(lines))
  assertFound('no initLogger', lines, await filterOf([]))
}

async function testEveryKindOfLineIsFound() {
  console.log('\nTest: the default filter holds for every kind of line the backend logger writes')
  initLogger({ appId: 'entries-app', minSeverity: 'DEBUG' })
  configureTraces({ checkout: { warnAfterMs: 0 } })
  const receive = createClientLogHandler({ bucket: 'demo-entries-fsl-wrote' })
  const throwing = (thrown: Error) => () => withLogging({ functionName: 'pay' }, async () => { throw thrown })({} as CallableRequest).catch(() => {})
  const kinds: Array<[string, () => unknown]> = [
    ['logError', () => getLogger().error(new Error('boom'))],
    ['a warning', () => getLogger().warning('careful')],
    ['info', () => getLogger().info('hello')],
    ['debug', () => getLogger().debug('detail')],
    ['a thrown Error', throwing(new Error('crash'))],
    ['a thrown 4xx HttpsError', throwing(new HttpsError('not-found', 'no order'))],
    ['a slow trace', () => trace('checkout', () => undefined)],
    ['a shortened line', () => getLogger().error(new Error('long'), {}, { blob: 'x'.repeat(200_000) })],
    ['a received client entry', () => receive({ data: { message: 'from the browser', severity: 'ERROR', labels: { appId: 'web-app' } } })],
  ]
  const filter = await filterOf([])
  for (const [name, write] of kinds) assertFound(name, await linesWrittenBy(write), filter)
}

async function testNoPayloadCanRemoveLogId() {
  console.log('\nTest: neither a label nor a received payload replaces or removes logId')
  const receive = createClientLogHandler()
  const own = await linesWrittenBy(() => getLogger().error(new Error('boom'), { logId: 'mine' }))
  assert('an app label named logId is replaced by fsl', own.length === 1 && labelsOf(own[0]).logId !== 'mine' && labelsOf(own[0]).logId?.length === 26, JSON.stringify(own))
  const hostile = await linesWrittenBy(() =>
    receive({
      data: {
        message: 'from the browser',
        severity: 'ERROR',
        labels: { appId: 'web-app', logId: 'theirs' },
        jsonPayload: { 'logging.googleapis.com/labels': { appId: 'other' } } as never,
      },
    }),
  )
  assert('a payload key named like the labels field does not replace them', labelsOf(hostile[0]).logId?.length === 26 && labelsOf(hostile[0]).appId === 'web-app', JSON.stringify(hostile))
}

async function testTheAppIdOfALine() {
  console.log('\nTest: the appId of a line is the one given closest to it, and a client line keeps its own')
  const receive = createClientLogHandler()
  const appIdOf = async (write: () => unknown) => labelsOf((await linesWrittenBy(write))[0]).appId
  const inRequest = (appId: string | undefined, write: () => void) => () => withLogging({ functionName: 'f', appId }, async () => write())({} as CallableRequest)
  assert('an own line carries the appId of initLogger', (await appIdOf(() => getLogger().warning('own'))) === 'entries-app')
  assert('so does a line inside a request', (await appIdOf(inRequest(undefined, () => getLogger().warning('own')))) === 'entries-app')
  assert('the appId of withLogging wins', (await appIdOf(inRequest('request-app', () => getLogger().warning('own')))) === 'request-app')
  assert('the appId of the call wins over both', (await appIdOf(inRequest('request-app', () => getLogger().warning('own', { appId: 'call-app' })))) === 'call-app')
  assert('the appId of the call wins on an error', (await appIdOf(() => getLogger().error(new Error('e'), { appId: 'call-app' }))) === 'call-app')
  assert('an appId of undefined on the call is not one given', (await appIdOf(() => getLogger().warning('own', { appId: undefined }))) === 'entries-app')
  assert('a client line keeps its own', (await appIdOf(() => receive({ data: { message: 'm', severity: 'ERROR', labels: { appId: 'web-app' } } }))) === 'web-app')
  assert('a client line with none gets none', (await appIdOf(() => receive({ data: { message: 'm', severity: 'ERROR', labels: {} as never } }))) === undefined)
  const [requestError] = await linesWrittenBy(inRequest('request-app', () => getLogger().error(new Error('e'))))
  assert('serviceContext names the same appId', (requestError.serviceContext as { service: string }).service === 'request-app', JSON.stringify(requestError))
  const [ownError] = await linesWrittenBy(() => getLogger().error(new Error('e')))
  assert('and the appId of initLogger outside a request', (ownError.serviceContext as { service: string }).service === 'entries-app', JSON.stringify(ownError))
  assertFound('--where labels.appId', [ownError], await filterOf(['--where', 'labels.appId=entries-app']))
}

async function testDefaultQueryAsksForTheLogIdLabel() {
  console.log('\nTest: a default query, schema and --repeats ask for entries that carry logId; --all does not')
  const cwd = projectWithFirebaserc()
  const query = await runFsl(['--since', '2h'], { cwd, cloud: [] })
  assert('the exact default filter', query.cloudRequests[0].filter ===
    '(resource.type="cloud_function" OR resource.type="cloud_run_revision") AND NOT logName:"cloudaudit.googleapis.com" AND timestamp>="2026-03-10T10:00:00.000Z" AND ' + LOG_ID_TERM, query.cloudRequests[0].filter)
  const all = await runFsl(['--since', '2h', '--all'], { cwd, cloud: [] })
  assert('--all leaves the term out', !all.cloudRequests[0].filter.includes('logId'), all.cloudRequests[0].filter)
  assert('--all keeps the rest of the filter', all.cloudRequests[0].filter.includes('resource.type="cloud_run_revision"') && all.cloudRequests[0].filter.includes('timestamp>='))
  const schema = await runFsl(['schema', '--refresh'], { cwd, cloud: [] })
  assert('schema asks for logId', schema.cloudRequests[0].filter.includes(LOG_ID_TERM), schema.cloudRequests[0].filter)
  const repeats = await runFsl(['--repeats', 'RK1'], { cwd, cloud: [] })
  assert('--repeats asks for logId', repeats.cloudRequests[0].filter.includes(LOG_ID_TERM), repeats.cloudRequests[0].filter)
  const repeatsAll = await runFsl(['--repeats', 'RK1', '--all'], { cwd, cloud: [] })
  assert('--repeats --all leaves it out', !repeatsAll.cloudRequests[0].filter.includes('logId'), repeatsAll.cloudRequests[0].filter)
}

async function testNoRowsNamesAllOnlyWhenItWouldHelp() {
  console.log('\nTest: a cloud query with no rows names --all; --all and --local do not')
  const cwd = projectWithFirebaserc()
  const plain = await runFsl([], { cwd, cloud: [] })
  assert('one line that names --all', plain.stderr.length === 1 && plain.stderr[0] === `0 entries matched in the last 1h. ${ALL_HINT}`, plain.stderr.join('\n'))
  const all = await runFsl(['--all'], { cwd, cloud: [] })
  assert('--all: the plain line', all.stderr.join('\n') === '0 entries matched in the last 1h.', all.stderr.join('\n'))
  const local = tempProject()
  fs.mkdirSync(path.join(local, '.fsl-logs'))
  const localRun = await runFsl(['--local'], { cwd: local })
  assert('--local: the plain line, no hint', localRun.stderr.join('\n') === '0 entries matched in .fsl-logs/*.jsonl in the last 1h.', localRun.stderr.join('\n'))
}

async function testAllWithLocalIsRefused() {
  console.log('\nTest: --all with --local is refused with a reason')
  const run = await runFsl(['--all', '--local'], { cwd: projectWithFirebaserc(), cloud: [] })
  assert('exits 1', run.code === 1)
  assert('says why', run.stderr[0].includes('--all') && run.stderr[0].includes('--local') && run.stderr[0].includes('Cloud Logging'), run.stderr.join('\n'))
  assert('reads nothing', run.cloudRequests.length === 0 && run.stdout.length === 0)
}

function unrelatedEntries(count: number) {
  return Array.from({ length: count }, () => cloudEntry({ message: 'GET /health' }))
}

async function testCutScanWithNoRowsIsNotKnown() {
  console.log('\nTest: a scan at its limit with no rows says "not known", never "0 matched"')
  const cwd = projectWithFirebaserc()
  const cut = await runFsl(['--where', 'message~timeout', '--since', '7d'], { cwd, cloud: unrelatedEntries(MAX_CLOUD_ENTRIES) })
  const text = cut.stderr.join('\n')
  assert('exit 0', cut.code === 0)
  assert('one line', cut.stderr.length === 1, text)
  assert('says it is not known and how many were read', text.startsWith('Not known whether anything matched in the last 7d:') && text.includes(`newest ${MAX_CLOUD_ENTRIES} entries`), text)
  assert('says older entries were not read and how to narrow', text.includes('older entries were not read') && text.includes('Narrow with --since or --where'), text)
  assert('the line ends at the narrowing advice and does not name --all', text.endsWith('Narrow with --since or --where.') && !text.includes('--all'), text)
  assert('neither of the two old lines', !text.includes('scanned:') && !text.includes('0 entries matched'), text)
  const cutAll = await runFsl(['--where', 'message~timeout', '--all'], { cwd, cloud: unrelatedEntries(MAX_CLOUD_ENTRIES) })
  assert('--all: one line, without the hint', cutAll.stderr.length === 1 && cutAll.stderr[0].startsWith('Not known') && !cutAll.stderr[0].includes('--all'), cutAll.stderr.join('\n'))
  const grouped = await runFsl(['--distinct', 'labels.releaseId', '--since', '7d'], { cwd, cloud: unrelatedEntries(MAX_CLOUD_ENTRIES) })
  assert('a distinct over nothing found is the same line', grouped.stderr.length === 1 && grouped.stderr[0].startsWith('Not known'), grouped.stderr.join('\n'))
  const repeats = await runFsl(['--repeats', 'RK1'], { cwd, cloud: unrelatedEntries(MAX_CLOUD_ENTRIES) })
  assert('--repeats: not known, and no "scanned" line', repeats.stderr.length === 1 && repeats.stderr[0].startsWith('Not known'), repeats.stderr.join('\n'))
}

async function testScanBelowTheLimitStillSaysZeroMatched() {
  console.log('\nTest: a scan below its limit with no rows says "0 matched"')
  const cwd = projectWithFirebaserc()
  const run = await runFsl(['--where', 'message~timeout'], { cwd, cloud: unrelatedEntries(MAX_CLOUD_ENTRIES - 1) })
  assert('the zero line, with the hint', run.stderr.join('\n') === `0 entries matched in the last 1h. ${ALL_HINT}`, run.stderr.join('\n'))
}

async function testCutScanWithRowsKeepsTheScannedLine() {
  console.log('\nTest: a scan at its limit with rows keeps the "scanned" line')
  const cwd = projectWithFirebaserc()
  const cloud = [...unrelatedEntries(MAX_CLOUD_ENTRIES - 1), cloudEntry({ message: 'timeout reading cart' })]
  const run = await runFsl(['--where', 'message~timeout'], { cwd, cloud })
  assert('one row', run.stdout.length === 1)
  assert('the scanned line, and no not-known line', run.stderr.length === 1 && run.stderr[0].startsWith('scanned: only the newest'), run.stderr.join('\n'))
}

async function testAWordTheCommandDoesNotKnowIsAnError() {
  console.log('\nTest: a stray word ends the run with exit 1')
  const cwd = projectWithFirebaserc()
  const misplaced = await runFsl(['--local', 'schema'], { cwd })
  assert('schema after a flag: exit 1', misplaced.code === 1)
  assert('shows the correct form with the user\'s flag', misplaced.stderr.join('\n').includes('fsl logs schema --local'), misplaced.stderr.join('\n'))
  assert('prints nothing on stdout', misplaced.stdout.length === 0)
  const withSwitches = await runFsl(['--where', 'severity=ERROR', '--json', '--local', 'schema'], { cwd, cloud: [] })
  assert('keeps the switches schema accepts and drops the rest', withSwitches.stderr.join('\n').includes('Correct form: fsl logs schema --json --local') && !withSwitches.stderr.join('\n').includes('--where'), withSwitches.stderr.join('\n'))
  assert('reads nothing', withSwitches.cloudRequests.length === 0)
  const withProject = await runFsl(['--project', FAKE_PROJECT, 'schema'], { cwd, cloud: [] })
  const projectOutput = withProject.stdout.concat(withProject.stderr).join('\n')
  assert('a misplaced schema with --project shows the form and not the project id', withProject.code === 1 && projectOutput.includes('Correct form: fsl logs schema') && !projectOutput.includes(FAKE_PROJECT), projectOutput)
  const withBucket = await runFsl(['--bucket', FAKE_BUCKET, 'attachments', '01JABC'], { cwd })
  const bucketOutput = withBucket.stdout.concat(withBucket.stderr).join('\n')
  assert('a misplaced attachments with --bucket keeps the logId and not the bucket', withBucket.code === 1 && bucketOutput.includes('Correct form: fsl logs attachments 01JABC') && !bucketOutput.includes(FAKE_BUCKET), bucketOutput)
  const attachments = await runFsl(['--since', '2h', 'attachments', '01JABC'], { cwd })
  assert('attachments after a flag shows its form with the logId', attachments.code === 1 && attachments.stderr.join('\n').includes('Correct form: fsl logs attachments 01JABC'), attachments.stderr.join('\n'))
  const nonsense = await runFsl(['--local', 'nonsense'], { cwd })
  const text = nonsense.stderr.join('\n')
  assert('any other word: exit 1', nonsense.code === 1)
  assert('names both sub-commands and gives an example', text.includes('schema') && text.includes('attachments') && text.includes('Example: fsl logs schema --local') && text.includes('"nonsense"'), text)
}

async function testSubcommandsRefuseAStrayWordToo() {
  console.log('\nTest: schema and attachments refuse a stray word, and still take their own words')
  const cwd = projectWithFirebaserc()
  const schema = await runFsl(['schema', 'nonsense', '--local'], { cwd })
  assert('schema: exit 1 naming the word', schema.code === 1 && schema.stderr[0].includes('"nonsense"'), schema.stderr.join('\n'))
  const meaning = await runFsl(['schema', '--local', '--add', 'venueId', 'the', 'venue'], { cwd })
  assert('an unquoted meaning leaves a word over: exit 1 with the quoted example', meaning.code === 1 && meaning.stderr[0].includes('"the venue the order belongs to"'), meaning.stderr.join('\n'))
  const quoted = await runFsl(['schema', '--add', 'venueId', 'the venue', '--remove', 'old', '--json'], { cwd, cloud: [] })
  assert('--add name "meaning" and --remove name are not stray words', quoted.code === 0, quoted.stderr.join('\n'))
  const attachments = await runFsl(['attachments', '01JABC', 'extra'], { cwd, env: { FIREBASE_STORAGE_BUCKET: 'b' } })
  assert('attachments: a second word is refused', attachments.code === 1 && attachments.stderr[0].includes('"extra"') && attachments.gcloudCalls.length === 0, attachments.stderr.join('\n'))
  const fine = await runFsl(['attachments', '01JABC'], { cwd, env: { FIREBASE_STORAGE_BUCKET: 'b' } })
  assert('attachments with its logId still runs', fine.code === 0 && fine.gcloudCalls.length > 0, fine.stderr.join('\n'))
}

async function main() {
  await testALineWrittenWithoutInitLoggerIsFound()
  await testEveryKindOfLineIsFound()
  await testNoPayloadCanRemoveLogId()
  await testTheAppIdOfALine()
  await testDefaultQueryAsksForTheLogIdLabel()
  await testNoRowsNamesAllOnlyWhenItWouldHelp()
  await testAllWithLocalIsRefused()
  await testCutScanWithNoRowsIsNotKnown()
  await testScanBelowTheLimitStillSaysZeroMatched()
  await testCutScanWithRowsKeepsTheScannedLine()
  await testAWordTheCommandDoesNotKnowIsAnError()
  await testSubcommandsRefuseAStrayWordToo()
  reportResults()
}

main()
