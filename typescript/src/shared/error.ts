import type { ErrorPayload } from './types'

/** Coerce an unknown thrown value into an Error. */
export function toError(raw: unknown): Error {
  return raw instanceof Error ? raw : new Error(String(raw))
}

/**
 * `message`, or the first of `names` that has text, or `(no message)`. An error with an empty
 * message, as `new TypeError()` has, is named on its line. Only spaces count as empty.
 */
export function messageOrNameWhenBlank(message: string, ...names: unknown[]): string {
  const hasText = (text: unknown): text is string => typeof text === 'string' && text.trim() !== ''
  return [message, ...names].find(hasText) ?? '(no message)'
}

/** Build the wire-shape error payload logged under `jsonPayload.error`. */
export function toErrorPayload(error: Error): ErrorPayload {
  return {
    message: error.message,
    stack: error.stack,
    name: error.name,
    cause: error.cause != null ? String(error.cause) : undefined,
  }
}
