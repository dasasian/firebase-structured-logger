/**
 * What a Firebase callable throws for the answers that matter, with the real `firebase` package
 * against a local server, and what fsl then does with the entry. Node's `fetch` checks no CORS:
 * a browser that gets an answer with no `Access-Control-Allow-Origin` gives the client what a
 * cut connection gives here.
 *
 * Run: npx tsx tests/callableAnswers.ts
 */

import './browserStubs.js'
import http from 'http'
import type { AddressInfo } from 'net'
import { initializeApp } from 'firebase/app'
import { getFunctions, httpsCallableFromURL } from 'firebase/functions'
import { initLogger, sendFeedback } from '../src/client/index.js'
import { resetSession } from '../src/testing.js'
import type { LogPayload } from '../src/shared/types.js'
import { assert, reportResults } from './testHelpers.js'

const TOO_LARGE_PAGE = '<html><title>413 Request Entity Too Large</title><body>Error: Request Entity Too Large</body></html>'

async function until(isDone: () => boolean) {
  const giveUpAt = Date.now() + 10_000
  while (!isDone() && Date.now() < giveUpAt) await new Promise((resolve) => setTimeout(resolve, 10))
  await new Promise((resolve) => setTimeout(resolve, 100))
}

type Answer = 'bad entry' | 'bad request page' | 'too large' | 'cut connection'

async function main() {
  let answer: Answer = 'bad entry'
  const posted: LogPayload[] = []
  const server = http.createServer((request, response) => {
    let body = ''
    request.on('data', (chunk) => (body += chunk))
    request.on('end', () => {
      const payload = (JSON.parse(body) as { data: LogPayload }).data
      posted.push(payload)
      const theSendWithoutFiles = answer === 'too large' && !payload.attachments
      if (theSendWithoutFiles) return response.writeHead(200, { 'content-type': 'application/json' }).end('{"result":null}')
      if (answer === 'cut connection') return request.socket.destroy()
      if (answer === 'bad entry') {
        response.writeHead(400, { 'content-type': 'application/json' })
        return response.end('{"error":{"status":"INVALID_ARGUMENT","message":"No message for jo@example.com"}}')
      }
      response.writeHead(answer === 'too large' ? 413 : 400, { 'content-type': 'text/html' }).end(TOO_LARGE_PAGE)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, resolve))
  const callable = httpsCallableFromURL(
    getFunctions(initializeApp({ projectId: 'demo-local', apiKey: 'none', appId: 'none' })),
    `http://localhost:${(server.address() as AddressInfo).port}/log`,
  )

  const thrown: { code?: string; message?: string }[] = []
  let finished = 0
  const logFunction = async (payload: LogPayload) => {
    try {
      await callable(payload)
    } catch (error) {
      thrown.push(error as { code?: string; message?: string })
      throw error
    } finally {
      finished++
    }
  }
  const printError = console.error
  console.error = (...args: unknown[]) => {
    if (!String(args[0]).startsWith('[fsl]')) printError(...args)
  }
  console.warn = () => {}

  async function sendOneWithAFile(as: Answer, sends: number) {
    resetSession()
    answer = as
    posted.length = 0
    thrown.length = 0
    finished = 0
    initLogger({ appId: 'test', releaseId: 'r1', logFunction })
    sendFeedback('look', { attachments: { state: 'some text' } })
    await until(() => finished >= sends)
    return JSON.parse(localStorage.getItem('fsl_waiting_entries') ?? '[]') as unknown[]
  }

  const expected: [Answer, string, string, number, number][] = [
    ['bad entry', 'functions/invalid-argument', 'No message for jo@example.com [400]', 1, 0],
    ['bad request page', 'functions/invalid-argument', 'invalid-argument [400]', 1, 0],
    ['too large', 'functions/unknown', 'unknown [413]', 2, 0],
    ['cut connection', 'functions/internal', 'internal [0]', 1, 1],
  ]
  for (const [as, code, message, sends, waiting] of expected) {
    console.log(`\nTest: the server answers: ${as}`)
    const left = await sendOneWithAFile(as, sends)
    assert(`code ${code}`, thrown[0]?.code === code, thrown[0]?.code)
    assert(`message "${message}"`, thrown[0]?.message === message, thrown[0]?.message)
    assert(`${sends} send(s), ${waiting} waiting`, posted.length === sends && left.length === waiting, `${posted.length} sends, ${left.length} waiting`)
    if (as === 'bad entry') {
      const dropped = localStorage.getItem('fsl_dropped_entries') ?? ''
      assert('the count holds the code and not the server\'s message', dropped.includes('functions/invalid-argument') && !dropped.includes('jo@example.com'), dropped)
    }
  }

  server.close()
  reportResults()
  process.exit(0)
}

void main()
