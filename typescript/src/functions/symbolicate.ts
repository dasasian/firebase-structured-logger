import { TraceMap, originalPositionFor, type EncodedSourceMap } from '@jridgewell/trace-mapping'

export interface StackFrame {
  raw: string
  fileName?: string
  functionName?: string
  lineNumber?: number
  columnNumber?: number
}

const CHROME_FRAME_WITH_FUNCTION = /^at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$/
const CHROME_FRAME_WITHOUT_FUNCTION = /^at\s+(.+?):(\d+):(\d+)$/
const FIREFOX_OR_SAFARI_FRAME = /^(.*?)@(.+?):(\d+):(\d+)$/

/**
 * Parse browser stack trace into structured frames.
 * Handles Chrome, Firefox, and Safari formats (including anonymous frames).
 */
export function parseStackTrace(stack: string): StackFrame[] {
  const frames: StackFrame[] = []

  for (const line of stack.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue

    const chromeMatch = trimmed.match(CHROME_FRAME_WITH_FUNCTION)
    if (chromeMatch) {
      frames.push({
        raw: trimmed,
        functionName: chromeMatch[1],
        fileName: chromeMatch[2],
        lineNumber: parseInt(chromeMatch[3], 10),
        columnNumber: parseInt(chromeMatch[4], 10),
      })
      continue
    }

    const chromeSimple = trimmed.match(CHROME_FRAME_WITHOUT_FUNCTION)
    if (chromeSimple) {
      frames.push({
        raw: trimmed,
        functionName: 'anonymous',
        fileName: chromeSimple[1],
        lineNumber: parseInt(chromeSimple[2], 10),
        columnNumber: parseInt(chromeSimple[3], 10),
      })
      continue
    }

    const firefoxMatch = trimmed.match(FIREFOX_OR_SAFARI_FRAME)
    if (firefoxMatch) {
      frames.push({
        raw: trimmed,
        functionName: firefoxMatch[1] || 'anonymous',
        fileName: firefoxMatch[2],
        lineNumber: parseInt(firefoxMatch[3], 10),
        columnNumber: parseInt(firefoxMatch[4], 10),
      })
      continue
    }

    frames.push({ raw: trimmed })
  }

  return frames
}

export interface OriginalPosition {
  source: string
  line: number
  column: number
  name?: string
}

/**
 * Look up original source location for a generated line/column.
 *
 * A decoded map takes many times the memory of the map it was made from, so `decoded` is for
 * the lookups of one stack and is dropped with it, never kept beside the cached maps.
 */
export function symbolicate(
  sourceMap: EncodedSourceMap,
  generatedLine: number,
  generatedColumn: number,
  decoded = new Map<EncodedSourceMap, TraceMap>(),
): OriginalPosition | null {
  try {
    let tracer = decoded.get(sourceMap)
    if (!tracer) {
      tracer = new TraceMap(sourceMap)
      decoded.set(sourceMap, tracer)
    }
    const result = originalPositionFor(tracer, {
      line: generatedLine,
      column: generatedColumn,
    })
    if (!result.source) return null
    return {
      source: result.source,
      line: result.line ?? generatedLine,
      column: result.column ?? generatedColumn,
      name: result.name ?? undefined,
    }
  } catch {
    return null
  }
}

/**
 * Apply source maps to all frames in a stack trace.
 *
 * `resolve` picks the source map for a given frame, so a stack spanning several
 * bundles is handled by the same code path as a single-bundle one. Pass
 * `() => map` when one map covers the whole stack.
 */
export function symbolicateStackTrace(
  frames: StackFrame[],
  resolve: (frame: StackFrame) => EncodedSourceMap | null | undefined,
): StackFrame[] {
  const decoded = new Map<EncodedSourceMap, TraceMap>()
  return frames.map((frame) => {
    if (!frame.lineNumber || !frame.columnNumber || !frame.fileName) return frame

    const sourceMap = resolve(frame)
    if (!sourceMap) return frame

    const result = symbolicate(sourceMap, frame.lineNumber, frame.columnNumber, decoded)
    return result ? withPosition(frame, result) : frame
  })
}

export function withPosition(frame: StackFrame, position: OriginalPosition): StackFrame {
  return {
    ...frame,
    fileName: position.source,
    lineNumber: position.line,
    columnNumber: position.column,
    functionName: position.name ?? frame.functionName,
  }
}

/**
 * Format symbolicated frames back to a stack trace string.
 */
export function formatStackTrace(frames: StackFrame[]): string {
  return frames
    .map((frame) => {
      if (!frame.fileName) return frame.raw
      const func = frame.functionName ?? 'anonymous'
      return `    at ${func} (${frame.fileName}:${frame.lineNumber ?? '?'}:${frame.columnNumber ?? '?'})`
    })
    .join('\n')
}
