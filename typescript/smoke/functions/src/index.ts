/**
 * Smoke-test Cloud Functions.
 *
 * Deployed to a dedicated smoke project so the runner can write real logs and
 * query them back. Never published — `files` in typescript/package.json is
 * ["dist", "skills"], so `smoke/` stays out of the tarball.
 *
 * They depend on a tarball packed from the working tree at deploy time
 * (`npm run smoke:deploy`), so a run tests the code about to ship, before it
 * reaches npm. What a consumer installs from npm (the exports map, the files in
 * the tarball, the peer dependencies) is `npm run smoke:install`'s job.
 *
 * All project-specific values come from the environment — see .env.example.
 * Nothing identifying is committed.
 */

import { onCall, HttpsError } from 'firebase-functions/v2/https'
import { getApps, initializeApp } from 'firebase-admin/app'
import {
  initLogger,
  createClientLogFunction,
  createClientLogHandler,
  withLogging,
  logError,
  logInfo,
  logWarn,
  type LogPayload,
} from '@dasasian/firebase-structured-logger/functions'

const FUNCTION_WITHOUT_AN_APP = 'fslSmokeNoApp'

if (process.env.FUNCTION_TARGET !== FUNCTION_WITHOUT_AN_APP) initializeApp()

const APP_ID = process.env.FSL_SMOKE_APP_ID ?? 'smoke-app'
const BUCKET = process.env.FSL_SMOKE_BUCKET

// The production floor defaults to WARNING. The run asserts on INFO entries
// too, so without this half of them would never be emitted — and the failure
// would look like an ingestion problem rather than a config one.
initLogger({ appId: APP_ID, minSeverity: 'DEBUG' })

const OPTS = { maxInstances: 1, cors: true }

/** Client path with the bucket resolved by default — what most consumers do. */
export const fslSmokeClient = createClientLogFunction(OPTS)

/**
 * Client path with an explicit bucket.
 *
 * What this does NOT prove: with a single bucket both functions resolve to the
 * same place, so this covers the explicit-bucket code path, not
 * per-handler isolation. Isolation is covered deterministically in
 * tests/configureTwice.ts.
 */
export const fslSmokeClientBucket = createClientLogFunction(
  BUCKET ? { ...OPTS, bucket: BUCKET } : OPTS,
)

/**
 * Backend path — withLogging + AsyncLocalStorage, a different route to writeLog.
 *
 * Deploying this is the only way to confirm the wrapper's returned signature
 * genuinely satisfies onCall with the real firebase-functions types and runtime.
 * A unit test drives it with a synthetic CallableRequest, which cannot settle
 * that.
 */
export const fslSmokeBackend = onCall(
  OPTS,
  withLogging(
    (request) => ({
      functionName: 'fslSmokeBackend',
      appId: APP_ID,
      labels: { smokeRunId: (request.data as { runId?: string })?.runId },
    }),
    async (request) => {
      const { runId } = (request.data ?? {}) as { runId?: string }
      if (!runId) throw new HttpsError('invalid-argument', 'runId is required')

      logInfo('[fsl-verify] backend info', { errorType: 'fsl-verify' }, { via: 'logInfo' })
      logWarn('[fsl-verify] backend warning', { errorType: 'fsl-verify' })
      logError(new Error('[fsl-verify] backend error'), { errorType: 'fsl-verify' }, { via: 'logError' })

      return { ok: true, runId }
    },
  ),
)

/**
 * Feedback path, behind a WARNING floor — the half of the exemption that only
 * production can prove.
 *
 * Deployed functions do not share instances, so this one owning a WARNING floor
 * cannot affect the others. That floor is the point: it is what a real consumer
 * runs, and it is what silently swallowed feedback when only the CLIENT floor
 * had been exempted. The runner sends a plain NOTICE and a feedback NOTICE
 * through here and asserts that exactly one survives.
 */
export const fslSmokeFeedback = onCall<LogPayload, void>(OPTS, async (request) => {
  initLogger({ appId: APP_ID, minSeverity: 'WARNING' })
  return createClientLogHandler({})(request)
})

/**
 * A receiver in a process that never calls `initializeApp()`, so its attachment reaches the
 * default bucket through `FIREBASE_CONFIG` or not at all. It refuses to answer where a
 * default app is there, which would prove nothing.
 */
export const fslSmokeNoApp = onCall<LogPayload, void>(OPTS, async (request) => {
  if (getApps().some((app) => app.name === '[DEFAULT]')) {
    throw new HttpsError('failed-precondition', 'initializeApp() was called in this process')
  }
  return createClientLogHandler({})(request)
})

/**
 * A callable whose handler throws what the caller asks for: a plain `Error`, a 4xx
 * `HttpsError`, or an error it logs itself before throwing it again.
 *
 * Only a deploy shows what `withLogging` does with a throw next to Firebase's own
 * `onCall` wrapper, which answers the caller and writes an `Unhandled error` entry of its
 * own. A unit test drives `withLogging` with a request it made, so it has no such wrapper.
 */
export const fslSmokeThrows = onCall(
  OPTS,
  withLogging(
    (request) => ({
      functionName: 'fslSmokeThrows',
      appId: APP_ID,
      labels: { smokeRunId: (request.data as { runId?: string })?.runId },
    }),
    async (request) => {
      const { runId, mode, message } = (request.data ?? {}) as {
        runId?: string
        mode?: string
        message?: string
      }
      if (!runId || !message) throw new HttpsError('invalid-argument', 'runId and message are required')

      if (mode === 'plain') throw new Error(message)
      if (mode === 'refusal') throw new HttpsError('permission-denied', message)
      if (mode === 'logged') {
        try {
          throw new Error(message)
        } catch (err) {
          logError(err)
          throw err
        }
      }
      throw new HttpsError('invalid-argument', 'mode must be plain, refusal or logged')
    },
  ),
)
