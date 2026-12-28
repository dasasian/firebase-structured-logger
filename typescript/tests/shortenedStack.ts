/**
 * The R8 map a release build of an Android app uploaded in pieces, read by the receiver. The
 * pieces and the stacks in `go/testdata/r8maps/` are what every receiver is held to: `written`
 * is what Google's `retrace` wrote for `stack`, except where a line cannot be read and for the
 * constructors of the thrown exception, which `retrace` keeps.
 *
 * Run: npx tsx tests/shortenedStack.ts
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { File } from '@google-cloud/storage'
import { readShortenedStack } from '../src/functions/shortenedStack.js'
import { clearSourceMapCache, __cacheForTests } from '../src/functions/sourceMapCache.js'
import { assert, reportResults } from './testHelpers.js'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'go', 'testdata', 'r8maps')
const PIECES = path.join(FIXTURES, 'pieces')
const EMPTY_PIECE = '{"x_fsl":1,"classes":{},"files":{}}'

interface Case {
  promise: string
  stack: string
  written: string
}

const cases = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'stacks.json'), 'utf-8')) as Case[]
const buildId = /r8-map-id-([0-9a-f]{64})/.exec(cases[0].stack)![1]

let asked: string[] = []
let contentOf: (name: string) => string | null = storedPiece

function storedPiece(name: string): string {
  const file = path.join(PIECES, path.basename(name))
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : EMPTY_PIECE
}

File.prototype.exists = async function (this: File) {
  asked.push(this.name)
  return [contentOf(this.name) !== null]
} as typeof File.prototype.exists

File.prototype.download = async function (this: File) {
  return [Buffer.from(contentOf(this.name)!)]
} as typeof File.prototype.download

const warnings: string[] = []
console.warn = (...parts: unknown[]) => void warnings.push(parts.join(' '))

function forget(): void {
  clearSourceMapCache()
  asked = []
  warnings.length = 0
  contentOf = storedPiece
}

async function read(stack: string): Promise<string> {
  const error = await readShortenedStack({ message: 'm', name: 'n', stack }, 'my-bucket')
  return error!.stack!
}

const frame = (name: string, line: number, id = buildId) => `\tat ${name}(r8-map-id-${id}:${line})`

async function main(): Promise<void> {
  console.log('\nWhat retrace writes')
  for (const { promise, stack, written } of cases) {
    forget()
    const got = await read(stack)
    assert(promise, got === written, `\n${got}\nwanted\n${written}`)
  }

  console.log('\nA stack that names no build')
  forget()
  const browser = { message: 'm', name: 'n', stack: 'Error: m\n    at pay (app.js:1:2)' }
  assert('is returned as it is', (await readShortenedStack(browser, 'my-bucket')) === browser)
  assert('asks for nothing', asked.length === 0)

  console.log('\nWhat a sender writes')
  forget()
  const notAnId = [frame('a.b', 1, '../'.repeat(20) + 'abcd'), frame('a.b', 1, 'A'.repeat(64)), frame('a.b', 1, 'a'.repeat(63))].join('\n')
  assert('a build id that is not 64 hex characters stays', (await read(notAnId)) === notAnId)
  assert('and is part of no path', asked.length === 0)

  forget()
  const manyBuilds = Array.from({ length: 5000 }, (_, i) => frame('a.b', 1, i.toString(16).padStart(64, '0'))).join('\n')
  contentOf = () => null
  await read(manyBuilds)
  assert('one stack asks for at most 200 pieces', asked.length === 200, String(asked.length))
  assert('and warns of the first build only', warnings.filter((line) => line.includes('No source map')).length === 1)

  forget()
  const longLine = `\tat ${'a.'.repeat(600)}b(r8-map-id-${buildId}:1)`
  assert('a line over 1000 characters stays', (await read(longLine)) === longLine)
  assert('and asks for nothing', asked.length === 0)

  console.log('\nThe answers are remembered')
  forget()
  await read(cases[0].stack)
  __cacheForTests.clearMapsButNotAnswers()
  asked = []
  const again = await read(cases[0].stack)
  assert('a stack seen before is written as before', again === cases[0].written)
  assert('and needs no map', asked.length === 0, asked.join(', '))

  console.log('\nA damaged map')
  forget()
  contentOf = () => '{"x_fsl":1}'
  assert('leaves the stack as it came', (await read(cases[0].stack)) === cases[0].stack)
  assert('and is said', warnings.some((line) => line.includes('no classes or no files')))

  forget()
  contentOf = () => '{"x_fsl":1,"classes":{"example.shop.Checkout":7,"example.shop.b":"not a map"},"files":{}}'
  assert('a class that is no section of a map leaves its lines', (await read(cases[0].stack)) === cases[0].stack)

  reportResults()
}

void main()
