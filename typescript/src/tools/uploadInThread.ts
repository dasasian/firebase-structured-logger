import * as path from 'path'
import { Worker } from 'worker_threads'
import type { KeyFile } from './keyFile.js'

export interface ThreadUpload {
  maps: ReadonlyArray<{ fileName: string; json: string }>
  bucket: string
  releaseId: string
  prefix?: string
  keyFile?: KeyFile
}

export interface UploadProblem {
  reason: string
  remedy: string
}

export type ThreadMessage = { saved: true } | { done: true; problem?: UploadProblem }

const THREAD_FILE = path.join(__dirname, `uploadThread${path.extname(__filename)}`)

/**
 * `saveMapsToStorage` in a thread of its own, which is ended when a map takes longer than
 * `limitMs`. The Storage library cannot abandon a request, and one that is never answered
 * would keep a build's process alive for ever. Resolves with what went wrong, if anything.
 */
export function uploadMapsInAThread(upload: ThreadUpload, limitMs: number): Promise<UploadProblem | undefined> {
  const thread = new Worker(THREAD_FILE, { workerData: upload })
  let timer: NodeJS.Timeout | undefined

  return new Promise<UploadProblem | undefined>((resolve) => {
    let saved = 0
    const giveEachMapTheLimit = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        const reason = `${upload.maps[saved]?.fileName} was not uploaded within ${limitMs / 1000} s`
        resolve({ reason, remedy: 'Check the connection and the bucket, and build again.' })
      }, limitMs)
    }
    const fail = (reason: string) => resolve({ reason, remedy: 'Correct this and build again.' })

    thread.on('message', (message: ThreadMessage) => {
      if ('done' in message) return resolve(message.problem)
      saved++
      giveEachMapTheLimit()
    })
    thread.on('error', (error: Error) => fail(error.message))
    thread.on('exit', (code) => fail(`the upload ended with code ${code}`))
    giveEachMapTheLimit()
  }).finally(async () => {
    clearTimeout(timer)
    await thread.terminate()
  })
}
