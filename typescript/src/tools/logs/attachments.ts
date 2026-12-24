import * as fs from 'fs'
import * as path from 'path'
import { makeSelfIgnoringFolder } from '../../shared/ignoredFolder.js'
import { ATTACHMENT_PREFIX, LOCAL_ATTACHMENTS_FOLDER } from '../../shared/paths.js'
import { LOCAL_LOG_DIR } from './entry.js'
import { UsageError } from './flags.js'
import type { ChildEnvironment, GcloudRunner } from './gcloud.js'

const LOG_ID_PATTERN = /^[A-Za-z0-9]+$/

export function attachmentFolder(cwd: string, logId: string): string {
  return path.join(cwd, LOCAL_LOG_DIR, LOCAL_ATTACHMENTS_FOLDER, logId)
}

export function checkLogId(logId: string | undefined): string {
  if (logId === undefined || !LOG_ID_PATTERN.test(logId)) {
    throw new UsageError('fsl logs attachments needs the entry\'s logId (labels.logId).\nExample: fsl logs attachments 01JAXYZ... (add --local for an entry of fsl logs --local)')
  }
  return logId
}

export interface DownloadedAttachments {
  names: string[]
  folder: string
}

/** Lists `logAttachments/<logId>/` in the bucket and copies it to `.fsl-logs/attachments/<logId>/`, both through `gcloud storage`. */
export async function downloadAttachments(run: GcloudRunner, bucket: string, logId: string, cwd: string, childEnvironment?: ChildEnvironment): Promise<DownloadedAttachments> {
  const source = `gs://${bucket}/${ATTACHMENT_PREFIX}/${logId}`
  const listing = await run(['storage', 'ls', `${source}/`], childEnvironment)
  const names = listing.split('\n').map((line) => line.trim()).filter(Boolean).map((url) => url.slice(url.lastIndexOf('/') + 1))
  const folder = attachmentFolder(cwd, logId)
  makeSelfIgnoringFolder(path.join(cwd, LOCAL_LOG_DIR))
  fs.mkdirSync(folder, { recursive: true })
  if (names.length > 0) await run(['storage', 'cp', `${source}/*`, folder], childEnvironment)
  return { names, folder }
}

/** The files a development server saved for the entry, in `.fsl-logs/attachments/<logId>/`. */
export function localAttachments(cwd: string, logId: string): DownloadedAttachments {
  const folder = attachmentFolder(cwd, logId)
  const names = fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []
  return { names, folder }
}
