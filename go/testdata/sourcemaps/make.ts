/**
 * Writes the source maps of this folder and, for each, what Node's receiver answers at many
 * positions of it. `go test` reads the files and needs no Node. Run it again when the Node
 * library changes, from typescript/:
 *
 *   npx tsx ../go/testdata/sourcemaps/make.ts
 */

import fs from 'fs'
import { createRequire } from 'module'
import path from 'path'
import { fileURLToPath } from 'url'
import {
  formatStackTrace,
  parseStackTrace,
  symbolicate,
  symbolicateStackTrace,
} from '../../../typescript/src/functions/symbolicate'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const TYPESCRIPT = path.resolve(HERE, '../../../typescript')
const load = createRequire(path.join(TYPESCRIPT, 'package.json'))
const { buildSync } = load('esbuild') as typeof import('../../../typescript/node_modules/esbuild')
const { decode, encode } = load('@jridgewell/sourcemap-codec') as typeof import('../../../typescript/node_modules/@jridgewell/sourcemap-codec')

type Map_ = Record<string, unknown> & { mappings?: string }
type Segment = [number] | [number, number, number, number] | [number, number, number, number, number]

function bundled(entry: string, options: { minify: boolean; sourceRoot?: string }): Map_ {
  const built = buildSync({
    entryPoints: [path.join(TYPESCRIPT, entry)], bundle: true, write: false, format: 'esm', platform: 'browser',
    sourcemap: 'external', sourcesContent: false, minify: options.minify, sourceRoot: options.sourceRoot,
    outdir: path.join(TYPESCRIPT, 'dist-never-written'), external: ['firebase*', 'vue', 'react', 'vue-router', 'react-router'],
  })
  return JSON.parse(built.outputFiles.find((file) => file.path.endsWith('.map'))!.text) as Map_
}

const lines: Segment[][] = [
  [[5, 0, 0, 0], [10, 0, 0, 4, 0], [20], [30, 0, 1, 0], [30, 1, 7, 7, 1], [40, 1, 2, 2]],
  [],
  [[8, 1, 3, 1, 2], [8], [12], [12, 0, 4, 1], [16, 2, 0, 0, 0]],
  [[0, 0, 9, 9, 3]],
]
const handMade = (extra: Map_): Map_ => ({
  version: 3, sources: ['a.ts', './b/../c.ts', null], names: ['alpha', 'beta', '', 'delta'], mappings: encode(lines), ...extra,
})

const oddSources = [
  'plain.ts', './dot.ts', '../up.ts', '../../up2.ts', 'a/./b/../c.ts', '/abs/x/../y.ts', '//host/a/../b.ts',
  'webpack://app/./src/a.ts', 'webpack:///src/../b.ts?x=1#y', 'turbopack:///[project]/a b/é.ts', 'file:///C:/a/../b.ts',
  'file://c:/d.ts', 'file:relative.ts', 'https://u@h.example:8/a//b/', 'http://h.example', '?q', '#h', '.', '..', 'a/..', 'a//b', 'a/', '',
]
const oneSegmentEach: Segment[][] = [oddSources.map((_, i) => [i * 2, i, i, 0] as Segment)]

const maps: Record<string, Map_> = {
  'minified-client': bundled('src/client/index.ts', { minify: true }),
  'minified-functions-with-root': bundled('src/shared/error.ts', { minify: true, sourceRoot: 'webpack://app/' }),
  'readable-navigation': bundled('src/client/navigation.ts', { minify: false }),
  'hand-made': handMade({}),
  'hand-made-relative-root': handMade({ sourceRoot: '../src/./x/..' }),
  'hand-made-absolute-root': handMade({ sourceRoot: '/srv/app/' }),
  'hand-made-url-root': handMade({ sourceRoot: 'https://cdn.example/assets' }),
  'no-names': handMade({ names: undefined }),
  'odd-sources': { version: 3, sources: oddSources, names: [], mappings: encode(oneSegmentEach) },
  sections: { version: 3, sections: [{ offset: { line: 0, column: 0 }, map: handMade({}) }] },
  'no-mappings': { version: 3, sources: ['a.ts'], names: [] },
  'empty-mappings': { version: 3, sources: ['a.ts'], names: [], mappings: '' },
  'no-version': handMade({ version: undefined }),
}

const SAMPLES_OF_A_LARGE_MAP = 400

function positionsOf(map: Map_): [number, number][] {
  const decoded = typeof map.mappings === 'string' ? decode(map.mappings) : decode(encode(lines))
  const segments = decoded.flatMap((line, i) => line.map((segment) => [i + 1, segment[0]] as [number, number]))
  const step = Math.max(1, Math.floor(segments.length / SAMPLES_OF_A_LARGE_MAP))
  const wanted = new Set<string>()
  const add = (line: number, column: number) => { if (column >= 0) wanted.add(`${line}:${column}`) }
  for (const [i, [line, column]] of segments.entries()) {
    if (i % step === 0) for (const near of [-1, 0, 1]) add(line, column + near)
  }
  for (let line = 1; line <= decoded.length + 1; line += Math.max(1, Math.floor(decoded.length / 100))) {
    for (const column of [0, 1, 2, 3, 100_000]) add(line, column)
    if (segments.length <= 100) for (let column = 4; column < 50; column++) add(line, column)
  }
  return [...wanted].map((key) => key.split(':').map(Number) as [number, number])
}

for (const [name, map] of Object.entries(maps)) {
  fs.writeFileSync(path.join(HERE, `${name}.js.map`), JSON.stringify(map))
  const answers = positionsOf(map).map(([line, column]) =>
    JSON.stringify({ line, column, answer: symbolicate(map as never, line, column) }))
  fs.writeFileSync(path.join(HERE, `${name}.answers.jsonl`), answers.join('\n') + '\n')
  console.log(name, answers.length, 'positions,', answers.filter((a) => !a.endsWith('"answer":null}')).length, 'answered')
}

const columns = positionsOf(maps['minified-client']).filter(([line]) => line === 1).map(([, column]) => column)
const [a, b, c, d] = [columns[30], columns[300], columns[600], columns[900]]
const bundle = 'https://shop.example/assets/minified-client.js'
const stacks = {
  chrome: `TypeError: x is undefined\n    at pay (${bundle}:1:${a})\n    at ${bundle}:1:${b}\n    at async Object.run [as go] (${bundle}?v=3:1:${c})\n    at <anonymous>`,
  firefox: `pay@${bundle}:1:${a}\n@${bundle}:1:${b}\nrun/<@${bundle}#top:1:${c}\nglobal code@${bundle}:1:${d}\n`,
  safari: `pay@${bundle}:1:${d}\n@${bundle}:1:${c}\n[native code]\nmodule code@${bundle}:1:${b}`,
  unmapped: `    at f (${bundle}:9:1)\n    at g (${bundle}:1:0)\n    at h (https://shop.example/other.js:1:5)`,
}
fs.writeFileSync(path.join(HERE, 'stacks.jsonl'), Object.entries(stacks).map(([browser, stack]) => JSON.stringify({
  browser, stack, readable: formatStackTrace(symbolicateStackTrace(parseStackTrace(stack), (frame) =>
    frame.fileName?.includes('minified-client.js') ? maps['minified-client'] as never : null)),
})).join('\n') + '\n')
