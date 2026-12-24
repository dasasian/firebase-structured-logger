/**
 * A stand-in for the deployed `fslSmokeClient`, started by `smoke/local.ts`: the real
 * `createClientLogHandler` behind a plain HTTP server that takes the callable's `{data}` form.
 */

import http from 'http'
import { initializeApp } from 'firebase-admin/app'
import { initLogger } from '../src/functions/logger.js'
import { createClientLogHandler } from '../src/functions/logHandler.js'

initializeApp({ projectId: 'demo-fsl-smoke', storageBucket: process.env.FSL_SMOKE_BUCKET })
initLogger({ appId: process.env.FSL_SMOKE_APP_ID ?? 'smoke-app', minSeverity: 'DEBUG', logLocalDir: process.env.FSL_SMOKE_LOG_DIR })
const handle = createClientLogHandler()

async function answer(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part as Buffer)
  const { data } = JSON.parse(Buffer.concat(parts).toString()) as { data: unknown }
  await handle({ data } as Parameters<typeof handle>[0])
  res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"result":null}')
}

http
  .createServer((req, res) => {
    answer(req, res).catch((err: unknown) => {
      console.error(err instanceof Error ? err.message : err)
      res.writeHead(500).end()
    })
  })
  .listen(Number(process.env.PORT), '127.0.0.1')
