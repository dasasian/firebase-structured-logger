import type { LogPayload } from '../shared/types'

const TIME_LIMIT_MS = 120_000

type TokenSource = () => string | null | undefined | Promise<string | null | undefined>

export interface HttpsLogFunctionOptions {
  /**
   * The sign-in token, sent as `Authorization: Bearer <token>`. Asked for each send, because a
   * token expires. With no token, or an empty one, no `Authorization` header is sent.
   */
  token?: TokenSource
  /**
   * More headers, such as App Check's `X-Firebase-AppCheck`. Asked for each send. One given
   * here replaces fsl's own of the same name, whatever its case.
   */
  headers?: () => Record<string, string> | Promise<Record<string, string>>
}

/**
 * `httpsLogFunction` with another time limit, for the tests of this package. Not exported from
 * any entry point.
 */
export function httpsLogFunctionWithTimeLimit(
  url: string,
  tokenOrOptions: TokenSource | HttpsLogFunctionOptions | undefined,
  timeLimitMs: number,
): (payload: LogPayload) => Promise<void> {
  const options = typeof tokenOrOptions === 'function' ? { token: tokenOrOptions } : (tokenOrOptions ?? {})
  return async (payload) => {
    const headers = new Headers({ 'Content-Type': 'application/json' })
    const token = await options.token?.()
    if (token) headers.set('Authorization', `Bearer ${token}`)
    for (const [name, value] of Object.entries((await options.headers?.()) ?? {})) headers.set(name, value)

    const noAnswerInTime = new AbortController()
    const timer = setTimeout(() => noAnswerInTime.abort(), timeLimitMs)
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        redirect: 'error',
        signal: noAnswerInTime.signal,
      })
      if (!response.ok) throw new Error(`log refused: ${response.status}`)
    } finally {
      clearTimeout(timer)
    }
  }
}

/**
 * A ready `logFunction` for a log receiver at an address: it posts the entry as JSON to `url`,
 * which can be relative (`/fsl-client-logs`). The second argument is the token function, or
 * `{ token, headers }`.
 *
 * It throws, so the entry waits and is sent again, when the answer is outside 200 to 299, when
 * it is a redirect, when the server cannot be reached or has not answered in 2 minutes, and when
 * `token` or `headers` throws.
 */
export function httpsLogFunction(
  url: string,
  tokenOrOptions?: TokenSource | HttpsLogFunctionOptions,
): (payload: LogPayload) => Promise<void> {
  return httpsLogFunctionWithTimeLimit(url, tokenOrOptions, TIME_LIMIT_MS)
}
