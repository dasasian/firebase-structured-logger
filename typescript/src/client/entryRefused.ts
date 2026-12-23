const MAX_ANSWER_CHARACTERS = 100

export interface EntryRefusedOptions {
  /** The entry is too large: it is sent once more without its attachments. */
  tooLarge?: boolean
}

/**
 * Throw this from a `logFunction` of your own when the server will never take the entry. The
 * entry is then dropped at once and counted in the report of dropped entries. With `tooLarge`
 * it is first sent once more without its attachments.
 *
 * Throw it only for an answer that no later send can change. Offline, a server that is down
 * (5xx), an expired sign-in (401, 403) and a wrong address (404) can all pass: for those throw
 * any other error, and the entry waits.
 */
export class EntryRefused extends Error {
  readonly answer: string
  readonly tooLarge: boolean

  /**
   * `answer` is what the server said, as a status or a short code. It is written to the logs,
   * cut at 100 characters, so it must hold no personal data.
   */
  constructor(answer: string, options: EntryRefusedOptions = {}) {
    super(`log refused: ${answer}`)
    this.name = 'EntryRefused'
    this.answer = answer
    this.tooLarge = options.tooLarge === true
  }
}

export interface SendFailure {
  /** A status, a code or an error's name, never an error's message. */
  answer: string
  refused: boolean
  tooLarge: boolean
}

export type SendResult = 'sent' | SendFailure

/**
 * What a `logFunction` threw. `EntryRefused` is known by its name, so that it is also known
 * from another copy of this package, and a Firebase callable's error by its `code` and
 * message, so that no Firebase is loaded.
 */
export function readSendFailure(thrown: unknown): SendFailure {
  const { name, answer, tooLarge, code, status, message } = (thrown ?? {}) as Record<string, unknown>
  const cut = (said: unknown) => String(said).slice(0, MAX_ANSWER_CHARACTERS)
  const refusal = (said: unknown, isTooLarge: boolean) => ({ answer: cut(said), refused: true, tooLarge: isTooLarge })

  if (name === 'EntryRefused') return refusal(answer ?? name, tooLarge === true)
  if (typeof code === 'string' && code.startsWith('functions/')) {
    if (typeof message === 'string' && message.endsWith('[413]')) return refusal(413, true)
    if (code === 'functions/invalid-argument') return refusal(code, false)
  }
  const said = typeof status === 'number' ? status : typeof code === 'string' ? code : typeof name === 'string' ? name : 'unknown'
  return { answer: cut(said), refused: false, tooLarge: false }
}
