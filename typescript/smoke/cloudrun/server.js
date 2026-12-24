/**
 * The Cloud Run half of the smoke run: the backend #39 was about.
 *
 * Plain `http`, no framework, and deliberately NO firebase-functions and NO
 * firebase-admin in package.json — the setup a Hono or Express service on Cloud Run
 * actually has. So everything here goes down the fallback paths:
 *
 *   logging   -> writeJsonLine (stdout/stderr JSON), not firebase-functions' write()
 *   trace     -> parsed from the request header by createHttpLogHandler
 *   storage   -> @google-cloud/storage with FSL_SMOKE_BUCKET (step 2 of the chain)
 *
 * /fsl-client-logs hands the request to the receiver unread; /work is a web route wrapped in
 * withLogging, which writes a line of its own with a file and runs one trace with a slow step.
 * go/smoke serves the same two, and the smoke run asks both the same.
 *
 * The package comes from a local tarball of the working tree, packed by
 * `npm run smoke:deploy:run` — not from npm.
 *
 * Not public: deployed with --no-allow-unauthenticated, so Cloud Run's IAM check is
 * the gate and the handler itself is 'unauthenticated'. The smoke run calls it with
 * an identity token from `gcloud auth print-identity-token`.
 */

const http = require('http')
const { setTimeout: sleep } = require('timers/promises')
const { initLogger, createHttpLogHandler, withLogging, logWarn, configureTraces, trace } = require('@dasasian/firebase-structured-logger/functions')

initLogger({ appId: process.env.FSL_SMOKE_APP_ID || 'smoke-app', minSeverity: 'DEBUG' })
configureTraces({ fsl_smoke_work: { steps: { slow_step: 50 } } })

const logHandler = createHttpLogHandler({
  authorize: 'unauthenticated',
  bucket: process.env.FSL_SMOKE_BUCKET,
})

const runIdOf = (req) => new URL(req.url, 'http://smoke').searchParams.get('run')

const work = withLogging(
  (req) => ({ functionName: 'fslSmokeWork', labels: { smokeRunId: runIdOf(req) } }),
  async (req, _res) => {
    const runId = runIdOf(req)
    logWarn(`[fsl-verify] own line ${runId}`, undefined, undefined, { [`own-${runId}.txt`]: `own ${runId}` })
    await trace('fsl_smoke_work', (run) => run.step('slow_step', () => sleep(100)))
  },
)

const routes = {
  '/fsl-client-logs': (req, res) => logHandler(req, res),
  '/work': async (req, res) => {
    await work(req, res)
    res.statusCode = 204
    res.end()
  },
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://smoke')
  const route = routes[url.pathname]
  if (!route) {
    res.statusCode = 404
    res.end()
    return
  }
  Promise.resolve(route(req, res)).catch((err) => {
    console.error('[smoke-cloudrun] handler threw', err)
    res.statusCode = 500
    res.end()
  })
})

server.listen(Number(process.env.PORT) || 8080)
