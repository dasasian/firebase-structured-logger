import { TraceMap, originalPositionFor, type EncodedSourceMap } from '@jridgewell/trace-mapping'
import type { ErrorPayload } from '../shared/types'
import { answerKey, rememberAnswer, rememberedAnswer } from './answerCache'
import { loadStorageSourceMap, mapLookupScope, warnNoBuildMap, warnUnreadableBuildMap } from './sourceMapCache'
import { swiftFunctionName } from './swiftFunctionName'

const PIECE_BYTES = 262_144
const LINES_LOOKED_UP = 200
const LEVELS_AT_MOST = 100
const OFFSETS_UNDER = 2 ** 31
const MAP_VERSION = 1
const COMPILER_GENERATED = '<compiler-generated>'
const ONLY_MAPPING_CHARACTERS = /^[A-Za-z0-9+/,;]*$/
const NATIVE_LINE =
  /^(.{1,255}) ([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}) 0x([0-9A-Fa-f]{1,16})( pc)?$/
const CRASH_PLACE = /\n    at ([^\n ]+)\+0x[0-9a-f]+ \(\1:1:1\)$/
const FOLDERS_OF_PACKAGES = /(^|\/)(Pods|Carthage|SourcePackages\/checkouts|\.build\/checkouts)\//

/** One function at an address: the innermost first, then those it was inlined into. */
interface Level {
  name: string
  source: string
  line: number
}

interface NativeLine {
  binary: string
  uuid: string
  offset: number
}

interface Build {
  uuid: string
  binary: string
}

function isNeverTheAppsBinary(binary: string): boolean {
  return binary === 'dyld' || (binary.endsWith('.dylib') && !binary.endsWith('.debug.dylib'))
}

function parseNativeLine(text: string): NativeLine | null {
  const found = NATIVE_LINE.exec(text)
  if (!found) return null
  const [, binary, uuid, hex, isTheInstruction] = found
  const offset = parseInt(hex, 16) - (isTheInstruction ? 0 : 1)
  if (offset < 0 || offset >= OFFSETS_UNDER || isNeverTheAppsBinary(binary)) return null
  return { binary, uuid: uuid.toUpperCase(), offset }
}

function levelsAt(tracer: TraceMap, offset: number): Level[] {
  const levels: Level[] = []
  for (let generatedLine = 1; generatedLine <= LEVELS_AT_MOST; generatedLine++) {
    const found = originalPositionFor(tracer, { line: generatedLine, column: offset })
    if (!found.source || (found.source === COMPILER_GENERATED && !found.name)) break
    levels.push({ name: typeof found.name === 'string' ? found.name : '', source: found.source, line: found.line! })
  }
  return levels
}

interface Piece {
  uuid: string
  number: number
  offsets: Set<number>
}

interface PieceRead {
  answers: Map<number, Level[]>
  missing: boolean
}

async function readPiece(piece: Piece, bucket?: string, prefix?: string): Promise<PieceRead> {
  const map = await loadStorageSourceMap(piece.uuid, String(piece.number), bucket, prefix)
  const answers = new Map<number, Level[]>()
  if (!map) return { answers, missing: true }
  const version = (map as EncodedSourceMap & { x_fsl?: unknown }).x_fsl
  if (version !== MAP_VERSION) {
    warnUnreadableBuildMap(piece.uuid, version, prefix)
    return { answers, missing: false }
  }
  try {
    if (!ONLY_MAPPING_CHARACTERS.test(map.mappings as string)) throw new Error('its mappings are damaged')
    const tracer = new TraceMap(map)
    for (const offset of piece.offsets) answers.set(offset, levelsAt(tracer, offset))
  } catch (err) {
    console.warn(`[fsl] Failed to read the map ${piece.number} of build ${piece.uuid}:`, err)
  }
  return { answers, missing: false }
}

const asACrashNamesIt = (binary: string) => binary.replace(/ /g, '_')

function appBuildsOf(lines: (NativeLine | null)[], crashBinary: string | undefined): Set<string> {
  const parsed = lines.filter((line) => line !== null)
  const appBinary = crashBinary ?? (parsed[0] && asACrashNamesIt(parsed[0].binary))
  return new Set(parsed.filter((line) => asACrashNamesIt(line.binary) === appBinary).map((line) => line.uuid))
}

async function lookUp(
  lines: (NativeLine | null)[],
  appBuilds: Set<string>,
  bucket?: string,
  prefix?: string,
): Promise<(Level[] | undefined)[]> {
  const scope = mapLookupScope(bucket, prefix)
  const keys = lines.map((line) => line && answerKey('ios', ...scope, line.uuid, line.offset))
  const known = keys.map((key) => rememberedAnswer<Level[]>(key))
  const pieces = new Map<string, Piece>()
  lines.forEach((line, i) => {
    if (!line || known[i]) return
    const number = Math.floor(line.offset / PIECE_BYTES)
    const name = `${line.uuid}/${number}`
    const piece = pieces.get(name) ?? { uuid: line.uuid, number, offsets: new Set<number>() }
    piece.offsets.add(line.offset)
    pieces.set(name, piece)
  })
  const read = new Map(
    await Promise.all([...pieces].map(async ([name, piece]) => [name, await readPiece(piece, bucket, prefix)] as const)),
  )
  const binaries = new Map<string, Build>(lines.flatMap((line) => (line ? [[line.uuid, line]] : [])))
  for (const [name, piece] of pieces) {
    if (read.get(name)!.missing && appBuilds.has(piece.uuid)) {
      const of = `'${binaries.get(piece.uuid)!.binary}'`
      warnNoBuildMap(piece.uuid, of, 'its lines of the call stack stay addresses', String(piece.number), bucket, prefix)
    }
  }
  return lines.map((line, i) => {
    if (!line || known[i]) return known[i]
    const found = read.get(`${line.uuid}/${Math.floor(line.offset / PIECE_BYTES)}`)!.answers.get(line.offset)
    if (!found?.length) return undefined
    rememberAnswer(keys[i], found)
    return found
  })
}

function shownLevel(binary: string, { name, source, line }: Level): string {
  const place = source === COMPILER_GENERATED ? source : `${source}:${line}`
  return `${binary}  ${name || '<unknown>'} (${place})`
}

function isTheAppsOwnCode({ source, line }: Level): boolean {
  const isInTheProjectsFolders = source.includes('/') && !source.startsWith('/') && !source.startsWith('../')
  return line > 0 && isInTheProjectsFolders && !FOLDERS_OF_PACKAGES.test(source)
}

/** The place as fsl's iOS client writes that of a logged error: the file's name, then the function's. */
function crashPlace(levels: (Level[] | undefined)[]): string | null {
  for (const level of levels.flatMap((found) => found ?? [])) {
    if (!isTheAppsOwnCode(level)) continue
    const name = swiftFunctionName(level.name)
    if (name === 'main') continue
    const file = level.source.slice(level.source.lastIndexOf('/') + 1).replace(/\.[^.]*$/, '')
    const type = file.replace(/[^\p{L}\p{M}\p{N}_]/gu, '_')
    return `    at ${type}.${name ?? 'unnamed'} (${level.source}:${level.line}:1)`
  }
  return null
}

/**
 * Make the call stack of an iOS entry readable with the maps of its builds. `nativeStack` stays
 * as sent and `readableStack` is added beside it; a crash's `stack` names the first readable place
 * of the app's own code. The error is returned as it came when no line can be read.
 */
export async function readNativeStack(
  error: ErrorPayload | undefined,
  bucket?: string,
  prefix?: string,
): Promise<ErrorPayload | undefined> {
  if (typeof error?.nativeStack !== 'string') return error
  try {
    const sent = error.nativeStack.split('\n')
    const lines = sent.map((text, i) => (i < LINES_LOOKED_UP ? parseNativeLine(text) : null))
    const crash = typeof error.stack === 'string' ? CRASH_PLACE.exec(error.stack) : null
    const levels = await lookUp(lines, appBuildsOf(lines, crash?.[1]), bucket, prefix)
    if (!levels.some((found) => found)) return error
    const readableStack = sent
      .flatMap((text, i) => levels[i]?.map((level) => shownLevel(lines[i]!.binary, level)) ?? [text])
      .join('\n')
    const place = crash && crashPlace(levels)
    const stack = place ? { stack: error.stack!.replace(CRASH_PLACE, () => `\n${place}`) } : {}
    return { ...error, ...stack, readableStack }
  } catch (err) {
    console.warn('[fsl] Symbolication failed:', err)
    return error
  }
}
