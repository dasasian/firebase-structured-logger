import type { ErrorPayload } from '../shared/types'
import { answerKey, rememberAnswer, rememberedAnswer } from './answerCache'
import { loadStorageSourceMap, mapLookupScope, warnNoBuildMap, warnUnreadableBuildMap } from './sourceMapCache'

const MAP_VERSION = 1
const PIECES = 256
const LINES_LOOKED_UP = 200
const FRAMES_OF_A_LINE_AT_MOST = 100
const LONGEST_LINE_READ = 1000
const NAMES_ITS_BUILD = '(r8-map-id-'
const SHORTENED_FRAME = /^(\s*at )([^()]+)\.([^.()]+)\(r8-map-id-([0-9a-f]{64})(?::(\d{1,9}))?\)$/
const FRAME_OF_ANY_BUILD = /^\s*at /
const EXCEPTION_LINE = /^(\s*(?:Caused by: |Suppressed: )?)([^\s:()]+)(:.*)?$/
const EXCEPTION_FURTHER_DOWN = /^\s*(Caused by|Suppressed): /
const NAME_NO_APP_SHORTENS = /^(java|javax|android|dalvik)\./
const FIRST_LINE_OF_A_FREEZE = 'Hang: freeze'
const CLASS_HEADER = /^(\S+) -> (\S+):$/
const METHOD_LINE = /^ {4}(?:(\d+):(\d+):)?([^\s:]+) ([^(]+)\(([^)]*)\)(?::(\d+))?(?::(\d+))? -> (.+)$/
const THROWS = /^throws\(L([^;]+);\)$/
const REMOVE_INNER_FRAMES = /^removeInnerFrames\((\d+)\)$/

interface Method {
  holder: string
  name: string
  signature: string
  originalFrom?: number
  originalTo?: number
}

interface Rewrite {
  conditions?: string[]
  actions?: string[]
}

/**
 * The methods one range of shortened lines holds, the innermost first. The ranges of one method
 * of the release have the same `method` number.
 */
interface Range {
  method: number
  from?: number
  to?: number
  methods: Method[]
  rewrites: Rewrite[]
  callsite?: Record<string, number>
  /** A position that only an outline's call site stands for: no line of a stack holds it. */
  isStandIn?: boolean
}

interface ShortenedClass {
  original: string
  sourceFile?: string
  methods: Map<string, Range[]>
  synthesized: Set<string>
  outlines: Set<string>
}

interface Comment extends Rewrite {
  id?: string
  fileName?: string
  positions?: Record<string, number>
}

interface OriginalFrame {
  text: string
  synthesized: boolean
  /** The class the frame is a constructor of. */
  constructs?: string
}

/** What one shortened line can stand for: more than one only where the map cannot tell. */
interface Meaning {
  frames: OriginalFrame[]
  rewrites: Rewrite[]
  outline: boolean
  callsite?: Record<string, number>
  method: number
}

interface Piece {
  classes: Record<string, string>
  files: Record<string, string>
  parsed: Map<string, ShortenedClass>
}

interface Frame {
  at: string
  className: string
  method: string
  id: string
  line?: number
}

interface ExceptionLine {
  before: string
  className: string
  after: string
  id: string
}

type Line = { frame: Frame } | { exception: ExceptionLine } | null

function commentOf(text: string): Comment | null {
  try {
    return JSON.parse(text.slice(text.indexOf('#') + 1)) as Comment
  } catch {
    return null
  }
}

const numberOf = (text: string | undefined) => (text === undefined ? undefined : Number(text))

function parseClass(section: string): ShortenedClass | null {
  const [header, ...rest] = section.split('\n')
  const original = CLASS_HEADER.exec(header)?.[1]
  if (!original) return null
  const found: ShortenedClass = { original, methods: new Map(), synthesized: new Set(), outlines: new Set() }
  let range: Range | undefined
  let ranges: Range[] | undefined
  let method: Method | undefined
  let methodNumber = 0
  let previousName: string | undefined
  let previousEnd = 0
  for (const line of rest) {
    if (line.trimStart().startsWith('#')) {
      const comment = commentOf(line)
      if (comment?.id === 'sourceFile') found.sourceFile = comment.fileName
      if (!method || !range) continue
      if (comment?.id === 'com.android.tools.r8.synthesized') found.synthesized.add(method.signature)
      if (comment?.id === 'com.android.tools.r8.outline') found.outlines.add(method.signature)
      if (comment?.id === 'com.android.tools.r8.outlineCallsite') range.callsite = comment.positions
      if (comment?.id === 'com.android.tools.r8.rewriteFrame') range.rewrites.push(comment)
      continue
    }
    const parts = METHOD_LINE.exec(line)
    if (!parts) {
      method = undefined
      continue
    }
    const [, from, to, returns, qualified, args, originalFrom, originalTo, shortened] = parts
    const dot = qualified.lastIndexOf('.')
    method = {
      holder: dot < 0 ? original : qualified.slice(0, dot),
      name: qualified.slice(dot + 1),
      signature: `${returns} ${qualified}(${args}`,
      originalFrom: numberOf(originalFrom),
      originalTo: numberOf(originalTo),
    }
    const ofTheName = found.methods.get(shortened) ?? []
    found.methods.set(shortened, ofTheName)
    const sameRange = range && ranges === ofTheName && from !== undefined && range.from === Number(from) && range.to === Number(to)
    if (sameRange) {
      range!.methods.push(method)
    } else {
      if (shortened !== previousName || Number(from) <= previousEnd) methodNumber++
      range = { method: methodNumber, from: numberOf(from), to: numberOf(to), methods: [method], rewrites: [] }
      previousName = shortened
      previousEnd = Number(to ?? 0)
      ranges = ofTheName
      ofTheName.push(range)
    }
  }
  for (const ofTheName of found.methods.values()) markStandIns(ofTheName)
  return found
}

function markStandIns(ranges: Range[]): void {
  const standIns = new Set(
    ranges.flatMap(({ method, callsite }) => Object.values(callsite ?? {}).map((position) => `${method}:${position}`)),
  )
  for (const range of ranges) range.isStandIn = range.from === range.to && standIns.has(`${range.method}:${range.from}`)
}

/** The file a class with none in the map is taken to be in, as Google's `retrace` names it. */
function fileNameOfClass(className: string): string {
  const outer = className.slice(className.lastIndexOf('.') + 1).split('$')[0]
  return outer.endsWith('Kt') ? `${outer.slice(0, -2)}.kt` : `${outer}.java`
}

function originalLine(method: Method, range: Range, line: number): number {
  const { originalFrom, originalTo } = method
  if (originalFrom === undefined) return line
  if (originalTo === undefined || originalTo === originalFrom || range.from === undefined) return originalFrom
  return Math.min(originalFrom + line - range.from, originalTo)
}

function meaningsOf(
  piece: Piece,
  shortened: ShortenedClass,
  method: string,
  line: number,
  within?: number,
): Meaning[] {
  const all = shortened.methods.get(method) ?? []
  const ranges = within === undefined ? all : all.filter((range) => range.method === within)
  const holding = ranges.filter((range) => range.from !== undefined && line >= range.from && line <= range.to!)
  const inTheStack = within === undefined ? holding.filter((range) => !range.isStandIn) : []
  const hit = inTheStack.length > 0 ? inTheStack : holding
  const meant = hit.length > 0 ? hit : ranges.filter((range) => range.from === undefined)
  return meant.map((range) => ({
    frames: range.methods.slice(0, FRAMES_OF_A_LINE_AT_MOST).map((found) => {
      const sourceFile =
        found.holder === shortened.original
          ? shortened.sourceFile
          : Object.hasOwn(piece.files, found.holder)
            ? piece.files[found.holder]
            : undefined
      const number = originalLine(found, range, line)
      const place = `${sourceFile ?? fileNameOfClass(found.holder)}${number > 0 ? `:${number}` : ''}`
      return {
        text: `${found.holder}.${found.name}(${place})`,
        synthesized: shortened.synthesized.has(found.signature),
        constructs: found.name === '<init>' ? found.holder : undefined,
      }
    }),
    rewrites: range.rewrites,
    outline: range.methods.some((found) => shortened.outlines.has(found.signature)),
    callsite: range.callsite,
    method: range.method,
  }))
}

function classIn(piece: Piece, name: string): ShortenedClass | null {
  let found = piece.parsed.get(name)
  if (!found && Object.hasOwn(piece.classes, name)) {
    const parsed = parseClass(String(piece.classes[name]))
    if (parsed) piece.parsed.set(name, (found = parsed))
  }
  return found ?? null
}

/** FNV-1a, 32 bits, of the UTF-8 bytes of a shortened class name. */
function pieceOf(shortenedName: string): number {
  let hash = 0x811c9dc5
  for (const byte of Buffer.from(shortenedName)) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0
  return hash % PIECES
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The maps of the builds that the lines of one stack name, each piece read once. */
class BuildMaps {
  private readonly pieces = new Map<string, Promise<Piece | null>>()

  constructor(
    private readonly warnedBuild: string,
    private readonly bucket?: string,
    private readonly prefix?: string,
  ) {}

  piece(id: string, className: string): Promise<Piece | null> {
    const number = pieceOf(className)
    const name = `${id}/${number}`
    let piece = this.pieces.get(name)
    if (!piece) this.pieces.set(name, (piece = this.read(id, number)))
    return piece
  }

  private async read(id: string, number: number): Promise<Piece | null> {
    const read: unknown = await loadStorageSourceMap(id, String(number), this.bucket, this.prefix)
    if (!read) {
      if (id === this.warnedBuild) {
        warnNoBuildMap(id, 'an Android app', 'its shortened stack stays as it came', String(number), this.bucket, this.prefix)
      }
      return null
    }
    const { x_fsl: version, classes, files } = read as { x_fsl?: unknown; classes?: unknown; files?: unknown }
    if (version !== MAP_VERSION) {
      warnUnreadableBuildMap(id, version, this.prefix)
      return null
    }
    if (!isObject(classes) || !isObject(files)) {
      console.warn(`[fsl] Failed to read the map ${number} of build ${id}: it has no classes or no files.`)
      return null
    }
    return { classes, files, parsed: new Map() } as Piece
  }
}

function frameKey(scope: string[], frame: Frame, line: number, within?: number): string | null {
  return answerKey('android', ...scope, frame.id, frame.className, frame.method, line, within ?? '')
}

async function meaningsAt(
  maps: BuildMaps,
  scope: string[],
  frame: Frame,
  line: number,
  within?: number,
): Promise<Meaning[]> {
  const key = frameKey(scope, frame, line, within)
  const known = rememberedAnswer<Meaning[]>(key)
  if (known) return known
  const piece = await maps.piece(frame.id, frame.className)
  const shortened = piece && classIn(piece, frame.className)
  const meanings = shortened ? meaningsOf(piece!, shortened, frame.method, line, within) : []
  if (meanings.length > 0) rememberAnswer(key, meanings)
  return meanings
}

const classKey = (scope: string[], { id, className }: ExceptionLine) => answerKey('android-class', ...scope, id, className)

async function originalClassName(maps: BuildMaps, scope: string[], exception: ExceptionLine): Promise<string> {
  if (NAME_NO_APP_SHORTENS.test(exception.className)) return exception.className
  const key = classKey(scope, exception)
  const known = rememberedAnswer<string>(key)
  if (known) return known
  const piece = await maps.piece(exception.id, exception.className)
  const original = piece && classIn(piece, exception.className)?.original
  if (!original) return exception.className
  rememberAnswer(key, original)
  return original
}

/** The lines of a stack that can be looked up, up to [LINES_LOOKED_UP] of them. */
function readLines(sent: string[]): Line[] {
  const frames = sent.map((text) => {
    const parts = text.length <= LONGEST_LINE_READ ? SHORTENED_FRAME.exec(text) : null
    if (!parts) return null
    const [, at, className, method, id, line] = parts
    return { at, className, method, id, line: numberOf(line) }
  })
  const firstId = frames.find((frame) => frame)?.id
  if (!firstId) return []
  const idFrom: string[] = []
  for (let i = sent.length - 1, id = firstId; i >= 0; i--) {
    id = frames[i]?.id ?? id
    idFrom[i] = id
  }
  let lookedUp = 0
  return sent.map((text, i): Line => {
    if (lookedUp >= LINES_LOOKED_UP) return null
    const frame = frames[i]
    if (frame) {
      lookedUp++
      return { frame }
    }
    const isAnExceptionLine = (i === 0 && text !== FIRST_LINE_OF_A_FREEZE) || EXCEPTION_FURTHER_DOWN.test(text)
    const parts = isAnExceptionLine && text.length <= LONGEST_LINE_READ ? EXCEPTION_LINE.exec(text) : null
    if (!parts) return null
    const [, before, className, after = ''] = parts
    lookedUp++
    return { exception: { before, className, after, id: idFrom[i] } }
  })
}

/** Asks for every piece the lines need at once, so that one stack waits for Storage once. */
async function fetchPieces(maps: BuildMaps, scope: string[], lines: Line[]): Promise<void> {
  await Promise.all(
    lines.map((line) => {
      if (!line) return null
      if ('frame' in line) {
        const { frame } = line
        const isKnown = frame.line === undefined || rememberedAnswer(frameKey(scope, frame, frame.line))
        return isKnown ? null : maps.piece(frame.id, frame.className)
      }
      const { exception } = line
      const isKnown = NAME_NO_APP_SHORTENS.test(exception.className) || rememberedAnswer(classKey(scope, exception))
      return isKnown ? null : maps.piece(exception.id, exception.className)
    }),
  )
}

function withoutRemovedFrames({ frames, rewrites }: Meaning, thrown: string | undefined): OriginalFrame[] {
  const matching = rewrites.filter(
    ({ conditions = [] }) =>
      thrown !== undefined &&
      conditions.length > 0 &&
      conditions.every((condition) => THROWS.exec(condition)?.[1].replaceAll('/', '.') === thrown),
  )
  const removed = matching
    .flatMap(({ actions = [] }) => actions)
    .reduce((count, action) => count + Number(REMOVE_INNER_FRAMES.exec(action)?.[1] ?? 0), 0)
  return removed <= frames.length ? frames.slice(removed) : frames
}

/**
 * The frames of the top line of a trace without the constructors of the exception `thrown`, and of
 * the classes it extends, which the runtime leaves out of a stack that nothing shortened.
 */
function withoutConstructorsOfTheThrown(frames: OriginalFrame[], thrown: string | undefined): OriginalFrame[] {
  if (thrown === undefined) return frames
  let end = 0
  for (let i = 0; i < frames.length && frames[i].constructs !== undefined; i++) {
    if (frames[i].constructs === thrown) end = i + 1
  }
  return frames.slice(end)
}

/** The lines written for one shortened line, or `null` when it stays as it came. */
function writtenFor(
  frame: Frame,
  meanings: Meaning[],
  thrown: string | undefined,
  thrownOnTop: string | undefined,
): string[] | null {
  const alternatives = new Set(
    meanings.map((meaning) =>
      withoutConstructorsOfTheThrown(
        withoutRemovedFrames(meaning, thrown).filter((original) => !original.synthesized),
        thrownOnTop,
      )
        .map((original) => frame.at + original.text)
        .join('\n'),
    ),
  )
  if (alternatives.size !== 1) return null
  const [written] = alternatives
  return written === '' ? [] : written.split('\n')
}

interface Outlined {
  text: string
  position: number
}

async function writeStack(maps: BuildMaps, scope: string[], sent: string[], lines: Line[]): Promise<string[]> {
  const written: string[] = []
  let thrown: string | undefined
  let thrownOnTop: string | undefined
  let outlined: Outlined | undefined
  const keepTheOutline = () => {
    if (!outlined) return
    written.push(outlined.text)
    outlined = undefined
    thrownOnTop = undefined
  }
  for (const [i, text] of sent.entries()) {
    const line = lines[i]
    if (!line || !('frame' in line) || line.frame.line === undefined) {
      keepTheOutline()
      if (line && 'exception' in line) {
        thrown = await originalClassName(maps, scope, line.exception)
        thrownOnTop = thrown
        written.push(line.exception.before + thrown + line.exception.after)
      } else {
        if (FRAME_OF_ANY_BUILD.test(text)) thrownOnTop = undefined
        written.push(text)
      }
      continue
    }
    const { frame } = line
    let meanings = await meaningsAt(maps, scope, frame, frame.line!)
    if (outlined) {
      const position = outlined.position
      const site = meanings.find((meaning) => meaning.callsite && Object.hasOwn(meaning.callsite, position))
      if (site) {
        meanings = await meaningsAt(maps, scope, frame, site.callsite![position], site.method)
        outlined = undefined
      } else {
        keepTheOutline()
      }
    }
    if (meanings.length > 0 && meanings.every((meaning) => meaning.outline)) {
      outlined = { text, position: frame.line! }
      continue
    }
    written.push(...(writtenFor(frame, meanings, thrown, thrownOnTop) ?? [text]))
    thrownOnTop = undefined
    if (meanings.length > 0) thrown = undefined
  }
  keepTheOutline()
  return written
}

/**
 * Make the Java stack of a release build of an Android app readable with the map that R8 wrote
 * for it, which its lines name. `stack` is rewritten in place, as a browser's is. A line that
 * cannot be read stays as it came, and the error is returned as it came when none can.
 */
export async function readShortenedStack(
  error: ErrorPayload | undefined,
  bucket?: string,
  prefix?: string,
): Promise<ErrorPayload | undefined> {
  if (typeof error?.stack !== 'string' || !error.stack.includes(NAMES_ITS_BUILD)) return error
  try {
    const sent = error.stack.split('\n')
    const lines = readLines(sent)
    const firstId = lines.flatMap((line) => (line && 'frame' in line ? [line.frame.id] : []))[0]
    if (!firstId) return error
    const maps = new BuildMaps(firstId, bucket, prefix)
    const scope = mapLookupScope(bucket, prefix)
    await fetchPieces(maps, scope, lines)
    const stack = (await writeStack(maps, scope, sent, lines)).join('\n')
    return stack === error.stack ? error : { ...error, stack }
  } catch (err) {
    console.warn('[fsl] Symbolication failed:', err)
    return error
  }
}
