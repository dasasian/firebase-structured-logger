/**
 * Client attachment tests — the Blob → base64 path.
 *
 * `logger.ts` turns a Blob/File into base64 via FileReader.readAsDataURL before
 * sending. Nothing covered it: there was no Blob or FileReader in the test
 * environment until browserStubs moved to jsdom. This is the path a feedback
 * screenshot will ride (#9), so it should not stay unverified.
 *
 * Run: npx tsx tests/attachments.ts
 */

// Must come first — supplies Blob/FileReader, and the logger reads navigator
// at module load.
import './browserStubs.js'

import { initLogger } from '../src/client/logger.js'
import { configureRateLimiter, resetRateLimiter } from '../src/client/rateLimiter.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

function makeLogger(maxAttachmentBytes?: number): { send: (a?: Record<string, Blob | File | string>) => void; last: () => LogPayload | undefined } {
  let captured: LogPayload | undefined
  configureRateLimiter({ burstLimit: 500, duplicateLimit: 99 })
  resetRateLimiter()
  const logger = initLogger({
    appId: 'acme',
    releaseId: 'r1',
    minSeverity: 'DEBUG',
    maxAttachmentBytes,
    logFunction: async (data) => {
      captured = data
    },
  })
  return {
    send: (attachments) => logger.info('with attachment', undefined, undefined, attachments),
    last: () => captured,
  }
}

const flush = async () => {
  for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 1))
}

const b64 = (s: string) => Buffer.from(s, 'utf-8').toString('base64')

// --- Blob conversion ---

async function testBlobRoundTrip() {
  console.log('\nTest: a Blob is converted to base64')
  const { send, last } = makeLogger()

  send({ note: new Blob(['hello world'], { type: 'text/plain' }) })
  await flush()

  const got = last()?.attachments?.note
  assert('the attachment is present', !!got)
  assert('it is base64 of the content', got === b64('hello world'), `got: ${got}`)
  assert('the data: URL prefix was stripped', got?.includes(',') === false, `got: ${got}`)
}

async function testFileIsTreatedAsABlob() {
  console.log('\nTest: a File works the same way (File extends Blob)')
  const { send, last } = makeLogger()

  send({ shot: new File(['screenshot bytes'], 'shot.png', { type: 'image/png' }) })
  await flush()

  assert('the File converted', last()?.attachments?.shot === b64('screenshot bytes'), `got: ${last()?.attachments?.shot}`)
}

async function testStringPassesThroughUntouched() {
  console.log('\nTest: a string attachment short-circuits FileReader')
  const { send, last } = makeLogger()

  // assetToBase64 returns strings as-is — the caller is expected to have
  // encoded them already.
  send({ preencoded: 'YWxyZWFkeSBiYXNlNjQ=' })
  await flush()

  assert('the string is passed through unchanged', last()?.attachments?.preencoded === 'YWxyZWFkeSBiYXNlNjQ=')
}

async function testBinaryContentSurvives() {
  console.log('\nTest: binary content survives — a screenshot is the real use case')
  const { send, last } = makeLogger()

  // A PNG magic number plus bytes that are not valid UTF-8.
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0xfe])
  send({ png: new Blob([bytes], { type: 'image/png' }) })
  await flush()

  const got = last()?.attachments?.png
  assert('the attachment is present', !!got)
  assert(
    'the bytes round-trip exactly',
    got === Buffer.from(bytes).toString('base64'),
    `got: ${got}`,
  )
  assert(
    'decoding recovers the PNG magic number',
    got !== undefined && Buffer.from(got, 'base64')[0] === 0x89,
  )
}

async function testEmptyBlob() {
  console.log('\nTest: an empty Blob does not become undefined')
  const { send, last } = makeLogger()

  send({ empty: new Blob([]) })
  await flush()

  const got = last()?.attachments?.empty
  assert('the key is present', last()?.attachments !== undefined && 'empty' in last()!.attachments!)
  assert('the value is an empty string, not undefined', got === '', `got: ${JSON.stringify(got)}`)
}

async function testSeveralAttachments() {
  console.log('\nTest: several attachments in one call each convert')
  const { send, last } = makeLogger()

  send({
    a: new Blob(['first']),
    b: new Blob(['second']),
    c: 'third-already-encoded',
  })
  await flush()

  const got = last()?.attachments
  assert('all three are present', got !== undefined && Object.keys(got).length === 3, `got: ${JSON.stringify(got && Object.keys(got))}`)
  assert('first converted', got?.a === b64('first'), `got: ${got?.a}`)
  assert('second converted', got?.b === b64('second'), `got: ${got?.b}`)
  assert('the string passed through', got?.c === 'third-already-encoded')
}

// --- Absence ---

async function testNoAttachmentsKeyWhenNonePassed() {
  console.log('\nTest: the attachments key is omitted when there are none')
  const { send, last } = makeLogger()

  send()
  await flush()
  assert('no attachments key on the payload', last()?.attachments === undefined)

  send({})
  await flush()
  assert('an empty object also omits the key', last()?.attachments === undefined)
}


// --- Failure path ---

async function testUnreadableAttachmentDoesNotDropTheLog() {
  console.log('\nTest: an unreadable attachment does not take the log down with it')
  const { send, last } = makeLogger()

  // Not a Blob and not a string: assetToBase64 hands it to
  // FileReader.readAsDataURL, which rejects. A real browser raises
  // NotReadableError when a File is moved or deleted between selection and send.
  send({ bad: { not: 'a blob' } as unknown as Blob })
  await flush()

  const p = last()
  assert('the log was still sent', !!p, 'the entry was lost with the attachment')
  assert('the message survived', p?.message === 'with attachment')
  assert('no attachments key, since none converted', p?.attachments === undefined)
  assert(
    'the failure is recorded as a queryable label',
    p?.labels.attachmentsFailed === 'bad',
    `got: ${p?.labels.attachmentsFailed}`,
  )
}

async function testPartialAttachmentFailure() {
  console.log('\nTest: one bad attachment does not discard the good ones')
  const { send, last } = makeLogger()

  send({
    good: new Blob(['keep me']),
    bad: { not: 'a blob' } as unknown as Blob,
    alsoGood: 'already-encoded',
  })
  await flush()

  const p = last()
  assert('the log was sent', !!p)
  assert('the good Blob converted', p?.attachments?.good === b64('keep me'), `got: ${p?.attachments?.good}`)
  assert('the string passed through', p?.attachments?.alsoGood === 'already-encoded')
  assert('the bad one is absent', p?.attachments?.bad === undefined)
  assert('only the bad one is named', p?.labels.attachmentsFailed === 'bad', `got: ${p?.labels.attachmentsFailed}`)
}

async function testNoFailureLabelWhenAllSucceed() {
  console.log('\nTest: attachmentsFailed is absent when everything converts')
  const { send, last } = makeLogger()

  send({ a: new Blob(['x']) })
  await flush()

  assert('no attachmentsFailed label', last()?.labels.attachmentsFailed === undefined,
    `got: ${last()?.labels.attachmentsFailed}`)
}

// --- The size limit (#118) ---

async function sendCapturingWarnings(
  attachments: Record<string, Blob | File | string>,
  maxAttachmentBytes?: number,
): Promise<{ entry: LogPayload | undefined; warnings: string[] }> {
  const { send, last } = makeLogger(maxAttachmentBytes)
  const warnings: string[] = []
  const realWarn = console.warn
  console.warn = (...args: unknown[]) => void warnings.push(String(args[0]))
  try {
    send(attachments)
    await flush()
  } finally {
    console.warn = realWarn
  }
  return { entry: last(), warnings }
}

const sentNames = (entry: LogPayload | undefined) => Object.keys(entry?.attachments ?? {}).join(',')
const leftOut = (entry: LogPayload | undefined) => entry?.labels.attachmentsFailed

async function testAFileOverTheLimitIsLeftOutUnread() {
  console.log('\nTest: a file over the limit is left out and never read; the entry is sent')
  let reads = 0
  const realRead = FileReader.prototype.readAsDataURL
  FileReader.prototype.readAsDataURL = function (blob: Blob) {
    reads++
    realRead.call(this, blob)
  }
  try {
    const { entry, warnings } = await sendCapturingWarnings({ 'recording.mov': new Blob(['x'.repeat(11)]) }, 10)
    assert('the entry is sent', entry?.message === 'with attachment')
    assert('with no attachments', entry?.attachments === undefined, sentNames(entry))
    assert('naming the file', leftOut(entry) === 'recording.mov', leftOut(entry))
    assert('the file was not read', reads === 0, String(reads))
    assert('one warning, naming it', warnings.length === 1 && warnings[0].includes('recording.mov'), JSON.stringify(warnings))
  } finally {
    FileReader.prototype.readAsDataURL = realRead
  }
}

async function testTheLimitIsForAllOfOneEntryInOrder() {
  console.log('\nTest: the limit is for one entry altogether, taken in the order given')
  const big = new Blob(['x'.repeat(11)])
  const small = new Blob(['x'.repeat(4)])
  const bigFirst = await sendCapturingWarnings({ big, small }, 10)
  assert('a smaller one after a big one still goes', sentNames(bigFirst.entry) === 'small', sentNames(bigFirst.entry))
  assert('and only the big one is named', leftOut(bigFirst.entry) === 'big', leftOut(bigFirst.entry))

  const six = () => new Blob(['x'.repeat(6)])
  const { entry, warnings } = await sendCapturingWarnings({ first: six(), second: six(), third: small, fourth: six() }, 10)
  assert('the first of two that only fit alone goes', sentNames(entry) === 'first,third', sentNames(entry))
  assert('the others are named', leftOut(entry) === 'second,fourth', leftOut(entry))
  assert('one warning for the entry', warnings.length === 1, JSON.stringify(warnings))

  const exact = await sendCapturingWarnings({ a: six(), b: small }, 10)
  assert('exactly the limit fits', sentNames(exact.entry) === 'a,b' && leftOut(exact.entry) === undefined, sentNames(exact.entry))
}

async function testTheDefaultLimit() {
  console.log('\nTest: the default limit is 7,000,000 bytes')
  const over = await sendCapturingWarnings({ over: new Blob([new Uint8Array(7_000_001)]) })
  assert('one byte more is left out', over.entry?.attachments === undefined && leftOut(over.entry) === 'over', leftOut(over.entry))
  const atIt = await sendCapturingWarnings({ atIt: 'A'.repeat(9_333_334) + '==' })
  assert('7,000,000 bytes go', sentNames(atIt.entry) === 'atIt' && leftOut(atIt.entry) === undefined, leftOut(atIt.entry))
}

async function testAStringCountsAsTheBytesItDecodesTo() {
  console.log('\nTest: a string counts as the bytes it decodes to from base64')
  for (const text of ['hell', 'hello', 'hello!']) {
    const encoded = b64(text)
    const fits = await sendCapturingWarnings({ encoded }, text.length)
    assert(`${encoded} fits in ${text.length}`, sentNames(fits.entry) === 'encoded', leftOut(fits.entry))
    const over = await sendCapturingWarnings({ encoded }, text.length - 1)
    assert(`${encoded} does not fit in ${text.length - 1}`, leftOut(over.entry) === 'encoded', sentNames(over.entry))
  }
  const accented = await sendCapturingWarnings({ text: 'é'.repeat(8) }, 11)
  assert('text outside ASCII counts by its bytes, not its characters', leftOut(accented.entry) === 'text', sentNames(accented.entry))
}

async function testALimitThatIsNotAPositiveNumber() {
  console.log('\nTest: 0, a negative number and NaN let no file with contents through')
  for (const limit of [0, -1, NaN]) {
    const { entry } = await sendCapturingWarnings({ file: new Blob(['x']) }, limit)
    assert(`${limit}: the entry is sent without the file`, entry?.message === 'with attachment' && leftOut(entry) === 'file', JSON.stringify(entry?.labels))
  }
}

async function testAMissingFileDoesNotDropTheLog() {
  console.log('\nTest: a null attachment does not take the log down')
  const { entry } = await sendCapturingWarnings({ shot: null as unknown as Blob, small: new Blob(['x']) }, 10)
  assert('the entry is sent', entry?.message === 'with attachment')
  assert('the other file goes', sentNames(entry) === 'small', sentNames(entry))
  assert('the null one is named', leftOut(entry) === 'shot', leftOut(entry))
}

async function testALeftOutAndAnUnreadableFileAreBothNamed() {
  console.log('\nTest: one too large and one unreadable are both named on the first send')
  const { entry } = await sendCapturingWarnings(
    { big: new Blob(['x'.repeat(11)]), bad: { size: 1 } as unknown as Blob, good: new Blob(['x']) },
    10,
  )
  assert('the good one goes', sentNames(entry) === 'good', sentNames(entry))
  assert('each of the others is named once', leftOut(entry) === 'big,bad', leftOut(entry))
}

// --- Runner ---

async function run() {
  await testBlobRoundTrip()
  await testFileIsTreatedAsABlob()
  await testStringPassesThroughUntouched()
  await testBinaryContentSurvives()
  await testEmptyBlob()
  await testSeveralAttachments()
  await testNoAttachmentsKeyWhenNonePassed()
  await testUnreadableAttachmentDoesNotDropTheLog()
  await testPartialAttachmentFailure()
  await testNoFailureLabelWhenAllSucceed()
  await testAFileOverTheLimitIsLeftOutUnread()
  await testTheLimitIsForAllOfOneEntryInOrder()
  await testTheDefaultLimit()
  await testAStringCountsAsTheBytesItDecodesTo()
  await testALimitThatIsNotAPositiveNumber()
  await testAMissingFileDoesNotDropTheLog()
  await testALeftOutAndAnUnreadableFileAreBothNamed()
  reportResults()
}

run().catch((err) => {
  console.error('Fatal:', err)
  process.exit(1)
})
