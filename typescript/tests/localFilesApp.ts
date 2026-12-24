/**
 * The process that tests/localFiles.ts starts: a development server, or with K_SERVICE set a
 * deployed one, that gets entries with files. STORAGE_EMULATOR_HOST is the parent's fake.
 *
 * Arguments: <scenario> <log folder>
 */

import fs from 'fs'
import path from 'path'
import { initLogger, writeLog, createLogWriter } from '../src/functions/logger.js'
import { createHttpLogHandler, type HttpLogResponse } from '../src/functions/httpHandler.js'
import { configureAttachments } from '../src/functions/sourceMapCache.js'

const [scenario, logFolder] = process.argv.slice(2)
const BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 1])

async function send(entry: Record<string, unknown>): Promise<void> {
  const res: HttpLogResponse = { statusCode: 0, setHeader() {}, end() {} }
  await createHttpLogHandler({ authorize: 'unauthenticated', bucket: 'no-such-bucket' })(
    { method: 'POST', headers: {}, body: { message: 'feedback', severity: 'ERROR', labels: { appId: 'app' }, ...entry } },
    res,
  )
  if (res.statusCode !== 204) throw new Error(`answered ${res.statusCode}`)
}

async function untilBothAreReady(mine: string): Promise<void> {
  fs.writeFileSync(mine, '')
  const folder = path.dirname(mine)
  while (fs.readdirSync(folder).filter((name) => name.startsWith('ready-')).length < 2) {
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
}

async function run(): Promise<void> {
  configureAttachments({ bucket: 'no-such-bucket' })
  const oneEntryInEachFile = scenario === 'rotation' || scenario === 'start'
  const { FSL_MAX_RECORDS, FSL_MAX_ROTATED } = process.env
  initLogger({
    appId: 'app',
    logLocalDir: logFolder,
    ...(oneEntryInEachFile ? { logMaxRecordsPerFile: 1, logMaxRotatedFiles: 1 } : {}),
    ...(FSL_MAX_RECORDS ? { logMaxRecordsPerFile: Number(FSL_MAX_RECORDS) } : {}),
    ...(FSL_MAX_ROTATED ? { logMaxRotatedFiles: Number(FSL_MAX_ROTATED) } : {}),
  })
  const server = createLogWriter({ appId: 'app' })

  if (scenario === 'files') {
    await send({ attachments: { 'screenshot.png': BYTES.toString('base64') } })
    server.error(new Error('boom'), undefined, undefined, { 'screenshot.png': BYTES })
  } else if (scenario === 'names') {
    const cases = fs
      .readFileSync(path.join(process.env.FSL_NAME_CASES!), 'utf-8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { sent: string[] })
    for (const { sent } of cases) {
      const attachments = Object.fromEntries(sent.map((name, i) => [name, Buffer.from(String(i)).toString('base64')]))
      writeLog({ message: 'names', severity: 'ERROR', labels: {} as never, attachments })
    }
    server.warning('case', undefined, undefined, { 'Photo.png': 'upper', 'photo.png': 'lower' })
  } else if (scenario === 'failedSave') {
    fs.writeFileSync(path.join(logFolder, 'attachments'), 'a file where the folder goes')
    server.warning('not saved', undefined, undefined, { 'a.txt': 'x' })
  } else if (scenario === 'tooLong') {
    server.warning('long', undefined, { text: 'y'.repeat(200_000) })
    server.warning('long with a file', undefined, { text: 'y'.repeat(200_000) }, { 'a.txt': 'x' })
  } else if (scenario === 'maps') {
    const stack = 'Error: boom\n    at f (https://example.com/assets/app-LOCAL.js:1:10)'
    await send({ labels: { appId: 'app', releaseId: 'r1' }, jsonPayload: { error: { message: 'boom', name: 'Error', stack } } })
    const nativeStack = 'MyApp 0A1B2C3D-0000-0000-0000-000000000000 0x45dc'
    await send({ jsonPayload: { error: { message: 'boom', name: 'Error', nativeStack } } })
  } else if (scenario === 'rotation') {
    fs.mkdirSync(path.join(logFolder, 'attachments', '01ARZ3NDEKTSV4RRFFQ69G5FAV'), { recursive: true })
    for (let i = 0; i < 3; i++) {
      server.warning(`entry ${i}`, undefined, undefined, { 'a.txt': `${i}` })
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  } else if (scenario === 'oneMore') {
    server.warning('one more')
  } else if (scenario === 'many') {
    await untilBothAreReady(path.join(logFolder, `ready-${process.env.FSL_WRITER}`))
    for (let i = 0; i < Number(process.env.FSL_ENTRIES); i++) server.warning(`${process.env.FSL_WRITER} ${i}`)
  } else if (scenario !== 'start') {
    throw new Error(`unknown scenario ${scenario}`)
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
