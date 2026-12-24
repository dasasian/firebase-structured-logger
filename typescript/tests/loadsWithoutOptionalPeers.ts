/**
 * No source file imports an optional peer at module load.
 *
 * `firebase`, `firebase-functions` and `firebase-admin` are all optional peers, and the
 * package has to run without them: the browser half posts to any endpoint, and
 * `createHttpLogHandler` exists for a backend that is not Cloud Functions and may not be
 * Firebase at all. Two top-level imports broke that anyway (#39) — `firebase-functions`
 * in logger.ts and logHandler.ts, then `firebase-admin/storage` in sourceMapCache.ts,
 * which a check for firebase-functions alone did not see. Where a peer is used it is
 * loaded lazily, in a named loader at the top of the file (see CLAUDE.md).
 *
 * A source check rather than a runtime one on purpose. The peers are installed in this
 * repo's devDependencies, so "load it without them" cannot be staged under the other
 * suites. `npm run smoke:install` does the runtime version against the packed tarball.
 * `import type` is fine at run time, since it erases. It stays in the `.d.ts`, where an app
 * without the peer and with `skipLibCheck: false` cannot resolve it, so there each one has
 * a `@ts-ignore` comment above it. The declarations are made in memory and read here.
 * `vite.d.ts` may name `vite`, since only a Vite app imports it.
 *
 * Run: npx tsx tests/loadsWithoutOptionalPeers.ts
 */

import * as fs from 'fs'
import * as path from 'path'
import ts from 'typescript'
import { assert, reportResults } from './testHelpers.js'

const PEERS = ['firebase', 'firebase-functions', 'firebase-admin', 'vite']
const SOURCE_DIRS = ['client', 'functions', 'shared', 'tools']

// A value import (not `import type`) from a peer or any of its subpaths.
// One statement at a time: the lazy match may not run on into the next `import`.
function valueImportOf(peer: string): RegExp {
  return new RegExp(
    `^import\\s+(?!type\\b)(?:(?!\\bimport\\b)[\\s\\S])*?\\bfrom\\s+['"]${peer}(\\/[^'"]*)?['"]`,
    'm',
  )
}

function sourceFiles(): string[] {
  const srcDir = path.join(process.cwd(), 'src')
  const topLevel = fs
    .readdirSync(srcDir, { encoding: 'utf-8' })
    .filter((f) => f.endsWith('.ts'))
    .map((f) => path.join(srcDir, f))

  return topLevel.concat(
    SOURCE_DIRS.flatMap((d) => {
      const dir = path.join(srcDir, d)
      if (!fs.existsSync(dir)) return []
      return fs
        .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
        .filter((f) => f.endsWith('.ts'))
        .map((f) => path.join(dir, f))
    }),
  )
}

const PEER_NAMED_IN_A_DECLARATION = new RegExp(
  `(\\bfrom\\s+|\\bimport\\(\\s*|<reference types=)['"](${PEERS.join('|')})(/[^'"]*)?['"]`,
)
const DECLARATIONS_OF_VITE_APPS_ONLY = 'vite.d.ts'
const IGNORE_COMMENT = '/** @ts-ignore */'

function emittedDeclarations(): Map<string, string> {
  const configFile = ts.readConfigFile(path.join(process.cwd(), 'tsconfig.json'), ts.sys.readFile)
  const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, process.cwd())
  const program = ts.createProgram(config.fileNames, { ...config.options, emitDeclarationOnly: true })
  const declarations = new Map<string, string>()
  program.emit(undefined, (file, text) => {
    if (file.endsWith('.d.ts')) declarations.set(path.relative(config.options.outDir!, file), text)
  })
  return declarations
}

function checkDeclarations() {
  console.log('\nTest: each optional peer that a declaration file names is under a ts-ignore comment')
  const declarations = emittedDeclarations()
  let named = 0
  for (const [name, text] of declarations) {
    if (name === DECLARATIONS_OF_VITE_APPS_ONLY) continue
    const lines = text.split('\n')
    lines.forEach((line, i) => {
      if (/^\s*(\*|\/\/|\/\*)/.test(line) && !line.startsWith('/// <reference')) return
      if (!PEER_NAMED_IN_A_DECLARATION.test(line)) return
      named += 1
      assert(`${name} has the comment above: ${line}`, lines[i - 1] === IGNORE_COMMENT, lines[i - 1])
    })
  }
  assert(`${declarations.size} declaration files were read, and they name a peer ${named} times`, named > 0)
}

function run() {
  console.log('\nTest: no source file imports an optional peer at module load')
  const files = sourceFiles()
  assert('there are source files to check', files.length > 0)
  for (const file of files) {
    const src = fs.readFileSync(file, 'utf-8')
    const name = path.relative(path.join(process.cwd(), 'src'), file)
    for (const peer of PEERS) {
      const hit = src.match(valueImportOf(peer))
      if (hit) assert(`${name} has no top-level value import from ${peer}`, false, hit[0])
    }
  }
  assert(`${files.length} files checked against ${PEERS.join(', ')}`, true)
  checkDeclarations()
  reportResults()
}

run()
