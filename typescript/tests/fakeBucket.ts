/**
 * Cloud Storage on a local port, as far as saving and reading a source map need it. The
 * bucket's name says how it answers: `refused-bucket` 403, `missing-bucket` 404,
 * `silent-bucket` never.
 */

import crypto from 'crypto'
import http from 'http'
import type { AddressInfo } from 'net'
import { CRC32C } from '@google-cloud/storage'

export interface FakeBucket {
  host: string
  /** `<bucket>/<object name>` to what was saved. */
  objects: Map<string, string>
  close: () => void
}

function checksumsOf(body: Buffer): { crc32c: string; md5Hash: string } {
  const crc = new CRC32C()
  crc.update(body)
  return { crc32c: crc.toString(), md5Hash: crypto.createHash('md5').update(body).digest('base64') }
}

export async function startFakeBucket(): Promise<FakeBucket> {
  const objects = new Map<string, string>()
  let host = ''
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const url = new URL(req.url ?? '', host)
      const bucket = /\/b\/([^/]+)\/o/.exec(url.pathname)?.[1] ?? url.searchParams.get('bucket') ?? ''
      const json = (status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (bucket === 'silent-bucket') return
      if (bucket === 'refused-bucket') return json(403, { error: { code: 403, message: 'the account may not create objects' } })
      if (bucket === 'missing-bucket') return json(404, { error: { code: 404, message: 'The specified bucket does not exist.' } })
      if (req.method === 'POST' && url.searchParams.get('uploadType') === 'resumable') {
        const object = `${bucket}/${url.searchParams.get('name')}`
        return res.writeHead(200, { location: `${host}/session?object=${encodeURIComponent(object)}` }).end()
      }
      if (url.pathname === '/session') {
        const body = Buffer.concat(chunks)
        objects.set(url.searchParams.get('object') as string, body.toString())
        return json(200, checksumsOf(body))
      }
      const object = `${bucket}/${decodeURIComponent(url.pathname.split('/o/')[1] ?? '')}`
      const saved = objects.get(object)
      if (saved === undefined) return json(404, { error: { code: 404, message: 'No such object' } })
      res.writeHead(200, { 'x-goog-hash': `crc32c=${checksumsOf(Buffer.from(saved)).crc32c}` }).end(saved)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return {
    host,
    objects,
    close: () => {
      server.closeAllConnections()
      server.close()
    },
  }
}
