/**
 * Attachment tests: what the client sends, and what is stored after the receiver or the
 * backend logger. A string is text, saved as UTF-8; a Blob, a File or a Buffer is its bytes.
 * The payload carries each as base64.
 *
 * Run: npx tsx tests/attachments.ts
 */

// Must come first — supplies Blob/FileReader, and the logger reads navigator
// at module load.
import './browserStubs.js'
import Module from 'module'

import { initLogger } from '../src/client/logger.js'
import { createClientLogHandler } from '../src/functions/logHandler.js'
import { createLogWriter } from '../src/functions/logger.js'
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

async function testAStringIsTextEvenWhenItLooksEncoded() {
  console.log('\nTest: a string that looks like base64 or a data URL is text')
  const { send, last } = makeLogger()

  send({ looksEncoded: 'YWxyZWFkeSBiYXNlNjQ=', dataUrl: 'data:text/plain;base64,aGk=' })
  await flush()

  const got = last()?.attachments
  assert('base64-looking text is encoded like any text', got?.looksEncoded === b64('YWxyZWFkeSBiYXNlNjQ='), got?.looksEncoded)
  assert('a data URL is encoded whole', got?.dataUrl === b64('data:text/plain;base64,aGk='), got?.dataUrl)
}

async function testLargeTextIsEncodedWhole() {
  console.log('\nTest: text of several megabytes with emoji is encoded whole')
  const { send, last } = makeLogger()
  const text = 'line 😀\n'.repeat(400_000)

  send({ large: text })
  await flush()

  const got = last()?.attachments?.large
  assert('every byte is there', got === b64(text), `length ${got?.length}, label ${last()?.labels.attachmentsFailed}`)
}

async function testAStringNeedsNoDom() {
  console.log('\nTest: a string is encoded where there is no FileReader, as in plain Node')
  const globals = globalThis as Record<string, unknown>
  const realFileReader = globals.FileReader
  delete globals.FileReader
  try {
    const { send, last } = makeLogger()
    send({ state: '{"items":3}' })
    await flush()
    assert('the text is sent', last()?.attachments?.state === b64('{"items":3}'), JSON.stringify(last()))
  } finally {
    globals.FileReader = realFileReader
  }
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
    c: 'third, as text',
  })
  await flush()

  const got = last()?.attachments
  assert('all three are present', got !== undefined && Object.keys(got).length === 3, `got: ${JSON.stringify(got && Object.keys(got))}`)
  assert('first converted', got?.a === b64('first'), `got: ${got?.a}`)
  assert('second converted', got?.b === b64('second'), `got: ${got?.b}`)
  assert('the string converted', got?.c === b64('third, as text'), got?.c)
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
    alsoGood: 'plain text',
  })
  await flush()

  const p = last()
  assert('the log was sent', !!p)
  assert('the good Blob converted', p?.attachments?.good === b64('keep me'), `got: ${p?.attachments?.good}`)
  assert('the string converted', p?.attachments?.alsoGood === b64('plain text'), p?.attachments?.alsoGood)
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
  const atIt = await sendCapturingWarnings({ atIt: 'A'.repeat(7_000_000) })
  assert('7,000,000 bytes go', sentNames(atIt.entry) === 'atIt' && leftOut(atIt.entry) === undefined, leftOut(atIt.entry))
}

async function testAStringCountsAsItsUtf8Bytes() {
  console.log('\nTest: a string counts as its UTF-8 bytes')
  for (const text of ['hello', 'aGVsbG8=', 'é'.repeat(8), 'ok 😀\n']) {
    const bytes = Buffer.byteLength(text, 'utf-8')
    const fits = await sendCapturingWarnings({ text }, bytes)
    assert(`${JSON.stringify(text)} fits in ${bytes}`, sentNames(fits.entry) === 'text', leftOut(fits.entry))
    const over = await sendCapturingWarnings({ text }, bytes - 1)
    assert(`${JSON.stringify(text)} does not fit in ${bytes - 1}`, leftOut(over.entry) === 'text', sentNames(over.entry))
  }
}

// --- What is stored ---

type Load = (request: string, parent: unknown, isMain: boolean) => unknown
const loader = Module as unknown as { _load: Load }
const realLoad = loader._load
const storedFiles = new Map<string, Buffer>()
const storingBucket = {
  file: (objectPath: string) => ({
    save: async (bytes: Buffer) => void storedFiles.set(objectPath.split('/').pop()!, bytes),
  }),
}
loader._load = function (request, parent, isMain) {
  if (request === 'firebase-admin/storage') return { getStorage: () => ({ bucket: () => storingBucket }) }
  return realLoad.call(this, request, parent, isMain)
}

const TEXT_WITH_EMOJI_AND_LINE_BREAK = '{"items":3}\nthank you 😀 é'
const BYTES_THAT_ARE_NOT_TEXT = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x00, 0xff, 0xfe]

async function testTheReceiverStoresWhatTheClientWasGiven() {
  console.log('\nTest: client to receiver, the stored files are the text and the bytes given')
  storedFiles.clear()
  const receive = createClientLogHandler()
  const logger = initLogger({
    appId: 'acme',
    releaseId: 'r1',
    minSeverity: 'DEBUG',
    logFunction: async (data) => receive({ data: JSON.parse(JSON.stringify(data)) }),
  })
  logger.warning('stored', undefined, undefined, {
    state: TEXT_WITH_EMOJI_AND_LINE_BREAK,
    shot: new Blob([new Uint8Array(BYTES_THAT_ARE_NOT_TEXT)]),
  })
  await flush()

  const text = storedFiles.get('state')?.toString('utf-8')
  assert('the same text is read back', text === TEXT_WITH_EMOJI_AND_LINE_BREAK, JSON.stringify(text))
  const shot = storedFiles.get('shot')
  assert('a Blob arrives byte for byte', shot?.equals(Buffer.from(BYTES_THAT_ARE_NOT_TEXT)) === true, shot?.toString('hex'))
}

async function testTheBackendLoggerStoresWhatItWasGiven() {
  console.log('\nTest: the backend logger stores the text and the bytes given')
  storedFiles.clear()
  createLogWriter({ appId: 'acme' }).warning('stored', undefined, undefined, {
    state: TEXT_WITH_EMOJI_AND_LINE_BREAK,
    shot: Buffer.from(BYTES_THAT_ARE_NOT_TEXT),
  })
  createLogWriter({ appId: 'acme' }).error(new Error('boom'), undefined, undefined, { errorState: 'aGVsbG8=' })
  await flush()

  const text = storedFiles.get('state')?.toString('utf-8')
  assert('the same text is read back', text === TEXT_WITH_EMOJI_AND_LINE_BREAK, JSON.stringify(text))
  const shot = storedFiles.get('shot')
  assert('a Buffer arrives byte for byte', shot?.equals(Buffer.from(BYTES_THAT_ARE_NOT_TEXT)) === true, shot?.toString('hex'))
  const errorState = storedFiles.get('errorState')?.toString('utf-8')
  assert('error() stores base64-looking text as its letters', errorState === 'aGVsbG8=', JSON.stringify(errorState))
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
  await testAStringIsTextEvenWhenItLooksEncoded()
  await testLargeTextIsEncodedWhole()
  await testAStringNeedsNoDom()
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
  await testAStringCountsAsItsUtf8Bytes()
  await testALimitThatIsNotAPositiveNumber()
  await testAMissingFileDoesNotDropTheLog()
  await testALeftOutAndAnUnreadableFileAreBothNamed()
  await testTheReceiverStoresWhatTheClientWasGiven()
  await testTheBackendLoggerStoresWhatItWasGiven()
  reportResults()
}

run().catch((err) => {
  console.error('Fatal:', err)
  process.exit(1)
})
