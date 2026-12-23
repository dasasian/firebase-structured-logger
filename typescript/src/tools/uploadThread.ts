import { parentPort, workerData } from 'worker_threads'
import { saveMapsToStorage } from './uploadSourceMaps.js'
import type { ThreadMessage, ThreadUpload, UploadProblem } from './uploadInThread.js'

interface StorageFailure {
  message?: string
  code?: unknown
  response?: { status?: number; data?: { error?: { message?: string } } }
}

function whatToDoAbout(error: unknown): UploadProblem {
  const failure = error as StorageFailure
  const reason = String(failure.response?.data?.error?.message ?? failure.message)
  const status = failure.response?.status ?? failure.code
  if (error instanceof SyntaxError) {
    return { reason: 'the key file is not valid JSON', remedy: 'Download the key again, or unset GOOGLE_APPLICATION_CREDENTIALS.' }
  }
  if (reason.includes('Could not load the default credentials')) {
    return {
      reason: 'there is no sign-in to Google Cloud',
      remedy: 'Run `gcloud auth application-default login`, or set GOOGLE_APPLICATION_CREDENTIALS to the path of a key file, and build again.',
    }
  }
  if (status === 401 || status === 403) return { reason, remedy: 'Give the account roles/storage.objectUser on the bucket, and build again.' }
  if (status === 404) return { reason, remedy: 'Check the name of the bucket, and build again.' }
  return { reason, remedy: 'Check the connection and the bucket, and build again.' }
}

const tell = (message: ThreadMessage) => parentPort?.postMessage(message)

async function upload({ maps, ...rest }: ThreadUpload): Promise<void> {
  try {
    await saveMapsToStorage({
      ...rest,
      maps: maps.map(({ fileName, json }) => ({ fileName, read: () => json })),
      onSaved: () => tell({ saved: true }),
    })
    tell({ done: true })
  } catch (error) {
    tell({ done: true, problem: whatToDoAbout(error) })
  }
}

upload(workerData as ThreadUpload)
