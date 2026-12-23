/**
 * An entry that fsl's own clients send, of any version so far, is written byte for byte as the
 * receiver of 1.6.0 wrote it, `logId` apart. The expected lines were recorded from that code.
 *
 * Run: npx tsx tests/receivedAsBefore.ts
 */

import fs from 'fs'
import path from 'path'
import { initLogger } from '../src/functions/logger.js'
import { createHttpLogHandler } from '../src/functions/httpHandler.js'
import { ENTRIES_AS_SENT, NOW } from './fixtures/receivedAsBefore/entries.js'
import { assert, reportResults } from './testHelpers.js'

if (process.env.FUNCTIONS_EMULATOR === 'true') {
  console.error('Run with FUNCTIONS_EMULATOR unset: this suite reads the lines of a live server')
  process.exit(1)
}
delete process.env.GCLOUD_PROJECT
delete process.env.GOOGLE_CLOUD_PROJECT
process.env.STORAGE_EMULATOR_HOST = 'http://127.0.0.1:9'

const EXPECTED = path.join(process.cwd(), 'tests', 'fixtures', 'receivedAsBefore', 'lines.jsonl')

initLogger({ appId: 'server-app', minSeverity: 'DEBUG' })

async function writtenFor(entry: unknown): Promise<string> {
  const written: string[] = []
  const streams = [process.stdout, process.stderr]
  const originals = streams.map((stream) => stream.write)
  for (const stream of streams) stream.write = ((chunk: string) => { written.push(String(chunk)); return true }) as typeof stream.write
  try {
    const response = { statusCode: 0, setHeader() {}, end() {} }
    await createHttpLogHandler({ authorize: 'unauthenticated' })({ method: 'POST', headers: {}, body: JSON.parse(JSON.stringify(entry)) }, response)
    written.push(String(response.statusCode))
  } finally {
    streams.forEach((stream, i) => { stream.write = originals[i] })
  }
  return written.filter((write) => !write.startsWith('[fsl]')).map((write) => write.trimEnd()).join(' ').replace(/"logId":"[0-9A-Z]{26}"/g, '"logId":"<logId>"')
}

async function main(): Promise<void> {
  Date.now = () => NOW
  const written: Record<string, string> = {}
  for (const [name, entry] of Object.entries(ENTRIES_AS_SENT)) written[name] = await writtenFor(entry)
  if (process.argv.includes('--record')) {
    fs.writeFileSync(EXPECTED, Object.entries(written).map((pair) => JSON.stringify(pair)).join('\n') + '\n')
    return
  }
  const expected = new Map(fs.readFileSync(EXPECTED, 'utf-8').trim().split('\n').map((line) => JSON.parse(line) as [string, string]))
  assert('every entry has its recorded line', expected.size === Object.keys(written).length)
  for (const [name, line] of Object.entries(written)) {
    assert(`${name}: the same bytes`, line === expected.get(name), `\n    written:  ${line.slice(0, 600)}\n    recorded: ${expected.get(name)?.slice(0, 600)}`)
  }
  reportResults()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
