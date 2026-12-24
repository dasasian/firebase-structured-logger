/**
 * The backend of the README's quick start, run as it is written, with the FIREBASE_CONFIG that
 * Cloud Functions sets and no initializeApp(): an entry's attachment is saved in the default
 * bucket, and its stack is read with the source map that is there.
 *
 * Storage is a small server on this machine, so no request leaves it.
 *
 * Run: npx tsx tests/readmeQuickStartBackend.ts
 */

import { startFakeBucket } from './fakeBucket.js'
import { assert, reportResults } from './testHelpers.js'

const BUCKET = 'default-bucket'
const BUNDLE = 'app-QUICKSTART.js'
const MAP = { version: 3, sources: ['../../src/checkout.ts'], names: ['applyDiscount'], mappings: 'IASEA' }

async function writtenDuring(call: () => unknown): Promise<string> {
  const written: string[] = []
  const realOut = process.stdout.write.bind(process.stdout)
  const realErr = process.stderr.write.bind(process.stderr)
  const grab = ((chunk: unknown) => (written.push(String(chunk)), true)) as typeof process.stdout.write
  process.stdout.write = grab
  process.stderr.write = grab
  try {
    await call()
  } finally {
    process.stdout.write = realOut
    process.stderr.write = realErr
  }
  return written.join('')
}

async function run() {
  delete process.env.FUNCTIONS_EMULATOR
  delete process.env.FIREBASE_STORAGE_EMULATOR_HOST
  const storage = await startFakeBucket()
  process.env.STORAGE_EMULATOR_HOST = storage.host
  process.env.FIREBASE_CONFIG = JSON.stringify({ projectId: 'demo-quick-start', storageBucket: BUCKET })
  storage.objects.set(`${BUCKET}/sourcemaps/quick-start-release/${BUNDLE}.map`, JSON.stringify(MAP))

  const { logFrontendEvent } = await import('./readmeQuickStart/backend.js')
  const data = {
    message: 'the discount did not apply',
    severity: 'ERROR',
    labels: { appId: 'my-app', releaseId: 'quick-start-release' },
    jsonPayload: { error: { name: 'Error', message: 'boom', stack: `applyDiscount@https://app.example.com/assets/${BUNDLE}:1:4` } },
    attachments: { note: Buffer.from('the cart').toString('base64') },
  }
  const output = await writtenDuring(() => logFrontendEvent.run({ data } as unknown as Parameters<typeof logFrontendEvent.run>[0]))

  const saved = [...storage.objects].find(([name]) => name.startsWith(`${BUCKET}/logAttachments/`) && name.endsWith('/note'))
  assert('the attachment is in the default bucket', saved?.[1] === 'the cart', [...storage.objects.keys()].join(', '))
  assert('the entry says it has one', output.includes('"hasAttachments":"true"'), output)
  assert('the stack is read with the map of the default bucket', output.includes('checkout.ts:10'), output)
  assert('nothing says there is no Storage', !output.includes('No Storage'), output)

  storage.close()
  reportResults()
}

run()
