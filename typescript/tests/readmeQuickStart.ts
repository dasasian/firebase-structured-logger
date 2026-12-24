/**
 * The README's quick start is the text of files that are compiled: three under
 * tests/readmeQuickStart/, which the typecheck covers, one of the Swift tests and one of the
 * Go tests. This suite fails when the README and those files differ, and when a name in code
 * type in the "Say it once" table is not in src/. It reads text only and needs no Go or Xcode.
 *
 * Run: npx tsx tests/readmeQuickStart.ts
 */

import fs from 'fs'
import { assert, reportResults } from './testHelpers.js'

const SPECIFIERS_BY_SOURCE_PATH: Record<string, string> = {
  "'../../src/client/index.js'": "'@dasasian/firebase-structured-logger/client'",
  "'../../src/client/actions.js'": "'@dasasian/firebase-structured-logger/client/actions'",
  "'../../src/client/navigation.js'": "'@dasasian/firebase-structured-logger/client/navigation'",
  "'../../src/functions/index.js'": "'@dasasian/firebase-structured-logger/functions'",
}

const WHERE_EACH_NAME_IN_THE_SAY_IT_ONCE_TABLE_LIVES: Record<string, { file: string; text: string }> = {
  setupGlobalErrorHandler: { file: 'src/client/errorHandler.ts', text: 'export function setupGlobalErrorHandler(' },
  enableNavigation: { file: 'src/client/navigation.ts', text: 'export function enableNavigation(' },
  clearUser: { file: 'src/client/logger.ts', text: '  clearUser(' },
  'FSL.enableCrashReports': { file: '../swift/Sources/FirebaseStructuredLogger/FSL.swift', text: 'public static func enableCrashReports(' },
  'FSL.setUser': { file: '../swift/Sources/FirebaseStructuredLogger/FSL.swift', text: 'public static func setUser(' },
  fslAction: { file: '../swift/Sources/FirebaseStructuredLogger/Marks.swift', text: 'fslAction' },
  fslScreen: { file: '../swift/Sources/FirebaseStructuredLogger/Marks.swift', text: 'public func fslScreen(' },
  setUser: { file: 'src/client/logger.ts', text: '  setUser(' },
  'data-fsl-action': { file: 'src/client/actions.ts', text: "'data-fsl-action'" },
  'data-fsl-view': { file: 'src/client/views.ts', text: "'data-fsl-view'" },
  sendFeedback: { file: 'src/client/index.ts', text: 'sendFeedback' },
  logWarn: { file: 'src/functions/index.ts', text: 'logWarn' },
  withLogging: { file: 'src/functions/requestLogger.ts', text: 'export function withLogging<' },
  enableActions: { file: 'src/client/actions.ts', text: 'export function enableActions(' },
  enableViews: { file: 'src/client/views.ts', text: 'export function enableViews(' },
}

function readmeSection(heading: string): string {
  return fs.readFileSync('../README.md', 'utf8').split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? ''
}

function quickStartBlocks(language: 'ts' | 'swift' | 'go'): string[] {
  const blocks = readmeSection('Quick start').matchAll(new RegExp('```' + language + '\\n([\\s\\S]*?)```', 'g'))
  return [...blocks].map((match) => match[1].trim())
}

function goExampleBody(file: string): string {
  const body = fs.readFileSync(file, 'utf8').split('func Example() {\n')[1]?.split('\n}\n')[0] ?? ''
  return body.replace(/^\t/gm, '').trim()
}

function namesInCodeType(section: string): string[] {
  const spans = [...section.matchAll(/`([^`]+)`/g)].map((match) => match[1])
  return [...new Set(spans.map((span) => /data-fsl-[a-z]+/.exec(span)?.[0] ?? /((?:FSL\.)?\w+)\(/.exec(span)?.[1] ?? /^(\w+):/.exec(span)?.[1] ?? span))]
}

function fixtureFromFirstImport(file: string): string {
  let text = fs.readFileSync(file, 'utf8')
  for (const [sourcePath, packageName] of Object.entries(SPECIFIERS_BY_SOURCE_PATH)) {
    text = text.split(sourcePath).join(packageName)
  }
  return text.slice(text.search(/^import /m)).trim()
}

const blocks = quickStartBlocks('ts')
assert('the quick start has three ts blocks', blocks.length === 3, `found ${blocks.length}`)
assert('the Cloud Functions block is tests/readmeQuickStart/backend.ts', blocks[0] === fixtureFromFirstImport('tests/readmeQuickStart/backend.ts'))
assert('the Node block is tests/readmeQuickStart/nodeServer.ts', blocks[1] === fixtureFromFirstImport('tests/readmeQuickStart/nodeServer.ts'))
assert('the web block is tests/readmeQuickStart/browser.ts', blocks[2] === fixtureFromFirstImport('tests/readmeQuickStart/browser.ts'))

const swiftBlocks = quickStartBlocks('swift')
const swiftFile = '../swift/Tests/FirebaseStructuredLoggerTests/ReadmeQuickStart.swift'
assert('the quick start has one swift block', swiftBlocks.length === 1, `found ${swiftBlocks.length}`)
assert('the swift block is ReadmeQuickStart.swift', swiftBlocks[0] === fixtureFromFirstImport(swiftFile))

const goBlocks = quickStartBlocks('go')
assert('the quick start has one go block', goBlocks.length === 1, `found ${goBlocks.length}`)
assert('the go block is the Example of go/readme_test.go', goBlocks[0] === goExampleBody('../go/readme_test.go'))

const namesInTheTable = namesInCodeType(readmeSection('Say it once, where it happens'))
assert('the "Say it once" section names what an app writes', namesInTheTable.length >= 5, `found ${namesInTheTable.length}`)
for (const name of namesInTheTable) {
  const home = WHERE_EACH_NAME_IN_THE_SAY_IT_ONCE_TABLE_LIVES[name]
  assert(`${name} has a check`, home !== undefined)
  assert(`${name} is in ${home?.file ?? 'src/'}`, home !== undefined && fs.readFileSync(home.file, 'utf8').includes(home.text))
}
reportResults()
