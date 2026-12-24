#!/usr/bin/env node
import * as fs from 'fs'
import * as path from 'path'
import { uploadSourceMaps, bucketNamedIn, EXIT_UPLOAD_FAILED_BUT_EMBEDDED } from './uploadSourceMaps'
import { installSkills } from './installSkills'
import { runDoctor, exitCodeFor, formatDoctorReport } from './doctor'
import { warnDeprecated } from '../shared/deprecate'
import { runLogs } from './logs/command'
import { KeyFileError } from './keyFile'
import { parseCommandFlags, UPLOAD_FLAGS, DOCTOR_FLAGS, INSTALL_SKILLS_FLAGS } from './commandFlags'
import { UsageError } from './logs/flags'

const [, , command, ...rawArgs] = process.argv

const USAGE = `
firebase-structured-logger (fsl)

A flag's value follows = or a space: --backend=backend and --backend backend are the same.

Commands:
  fsl upload-sourcemaps [--bucket=<name>] [--backend=<path>] [--embed-sourcemaps] [--release=<id>] [--dist=<path>] [--prefix=<path>]
      Upload .map files from dist/ to Cloud Storage and delete them locally.
      --bucket defaults to VITE_FIREBASE_STORAGE_BUCKET or FIREBASE_STORAGE_BUCKET (loaded from .env.local automatically).
      --backend path to the backend directory (e.g. ./functions or ./backend). --functions is
               a deprecated alias, kept for existing scripts.
      --embed-sourcemaps copies maps to {backend}/sourcemaps/current/ for fast lookup of current release.
               Requires --backend. Given without --bucket, embeds only and uploads nothing — for a
               backend with no bucket. Only the deployed release can then be symbolicated.
      --prefix Cloud Storage prefix to upload under (default sourcemaps/). Must match
               createClientLogHandler({ sourceMaps: { prefix } }) or maps are not found.
      Signs in with the key file named by GOOGLE_APPLICATION_CREDENTIALS if set, otherwise with
      application-default credentials. A named file that is not there is an error.
      FIREBASE_SERVICE_ACCOUNT_PATH is the deprecated name for the same path and wins when both are set.
      Release ID is required: --release, else VITE_RELEASE_ID, else RELEASE_ID.

  fsl doctor [--backend=<path>] [--dist=<path>] [--strict] [--json]
      Check the project's setup from disk: how logging, trace ids, Storage and the
      callable will behave, and any findings. The backend folder is --backend, else the
      functions key of firebase.json, else the one folder (the project root or a folder
      one level down) whose package.json lists this package and that holds no web build.
      The web build is --dist, else each hosting.public of firebase.json. When the search
      cannot pick one folder, doctor reports could-not-check and names the flags to pass.
      --strict  also fail (exit 1) on warnings, not just errors.
      --json    print the same result as JSON instead of the human-readable report.
      Exit code: 0 with no errors, 1 with an error (or a warning under --strict).

  fsl --help | -h | help, or --help | -h after any command: print this text and exit 0.

  fsl install-skills [--global] [--force]
      Copy skills/ to .claude/skills/ (project) or ~/.claude/skills/ (--global).
      Prompts before overwriting existing skills, and before removing a skill this
      package no longer ships (logs, query-logs). Use --force to skip prompts. With no terminal
      to answer on and no --force it asks nothing, installs what needs no answer, lists on
      stderr what it left, and exits 1.

  fsl logs [--where field=value]... [--select a,b] [--group-by f] [--order-by "f desc"]
           [--limit N] [--distinct f] [--since 1h] [--local] [--project <id>] [--repeats <repeatKey>] [--all]
      Read the entries fsl wrote in production (through gcloud logging read) or, with --local,
      .fsl-logs/*.jsonl, the file the backend writes in development when initLogger has logLocalDir.
      --all reads every line of the service instead, for a failure where fsl wrote nothing; it
      cannot be combined with --local.
      Signs in with the key file named by GOOGLE_APPLICATION_CREDENTIALS if set (the service account
      needs roles/logging.viewer), otherwise with your own gcloud auth login.
      One JSON entry per line. --where operators: = != >= <= ~ (contains). --limit is 100 by
      default, 1000 at most; a cut result says on stderr how many more there were.
      --select with no value lists the fields. Project: --project, else .firebaserc.
  fsl logs schema [--refresh] [--add name [meaning]]... [--remove name] [--json] [--local]
      Every label key in the last 500 entries of the last 7 days, with counts and samples.
  fsl logs attachments <logId> [--bucket <name>] [--local]
      With --local, name the files a development server saved in .fsl-logs/attachments/<logId>/;
      no cloud is asked. Without it, download an entry's files there through gcloud storage, signed
      in as above (the key file's account needs read access to the bucket).


`

function wantsHelp(): boolean {
  return command === 'help' || [command, ...rawArgs].some(arg => arg === '--help' || arg === '-h')
}

function loadEnvFile(filePath: string): void {
  const resolved = path.resolve(process.cwd(), filePath)
  if (!fs.existsSync(resolved)) return
  for (const line of fs.readFileSync(resolved, 'utf-8').split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    const key = trimmed.slice(0, eq).trim()
    let value = trimmed.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    if (!process.env[key]) process.env[key] = value
  }
}

async function main() {
  if (wantsHelp()) {
    console.log(USAGE)
    return
  }

  loadEnvFile('.env.local')

  switch (command) {
    case 'upload-sourcemaps': {
      const { values: args, switches } = parseCommandFlags(rawArgs, UPLOAD_FLAGS)
      const bucket = args.bucket ?? bucketNamedIn(process.env)
      const embed = switches.has('embed-sourcemaps')
      if (args.functions !== undefined) {
        warnDeprecated('--functions', '--backend')
      }
      const backend = args.backend ?? args.functions
      if (!bucket && !embed) {
        console.error('Usage: fsl upload-sourcemaps [--bucket=<name>] [--backend=<path>] [--embed-sourcemaps] [--release=<id>] [--dist=<path>] [--prefix=<path>]')
        console.error('Bucket can also be set via VITE_FIREBASE_STORAGE_BUCKET or FIREBASE_STORAGE_BUCKET env var (loaded from .env.local automatically).')
        console.error('Omit the bucket only with --embed-sourcemaps, to embed the current release without uploading.')
        process.exit(1)
      }
      if (embed && !backend) {
        console.error('[fsl] --embed-sourcemaps needs --backend=<path> to say where to embed the maps.')
        console.error('Example: fsl upload-sourcemaps --embed-sourcemaps --backend=./functions')
        process.exit(1)
      }
      const result = await uploadSourceMaps({
        bucket,
        release: args.release,
        distDir: args.dist,
        functionsDir: backend,
        embedSourcemaps: embed,
        prefix: args.prefix,
      })
      if (!result.uploaded) process.exit(EXIT_UPLOAD_FAILED_BUT_EMBEDDED)
      break
    }

    case 'install-skills': {
      const { switches } = parseCommandFlags(rawArgs, INSTALL_SKILLS_FLAGS)
      process.exit(await installSkills({ global: switches.has('global'), force: switches.has('force') }))
    }

    case 'logs': {
      process.exit(await runLogs(rawArgs))
    }

    case 'doctor': {
      const { values, switches } = parseCommandFlags(rawArgs, DOCTOR_FLAGS)
      const report = runDoctor({
        projectRoot: process.cwd(),
        backend: values.backend,
        dist: values.dist,
      })
      if (switches.has('json')) {
        console.log(JSON.stringify({ ...report, exitCode: exitCodeFor(report, switches.has('strict')) }))
      } else {
        console.log(formatDoctorReport(report))
      }
      process.exit(exitCodeFor(report, switches.has('strict')))
    }

    default: {
      console.log(USAGE)
      if (command) {
        console.error(`Unknown command: ${command}`)
        process.exit(1)
      }
    }
  }
}

main().catch((err) => {
  console.error(err instanceof KeyFileError || err instanceof UsageError ? err.message : err)
  process.exit(1)
})
