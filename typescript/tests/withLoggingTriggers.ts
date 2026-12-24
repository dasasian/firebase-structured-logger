/**
 * Type test: withLogging wraps the handlers of onCall, onSchedule, onTaskDispatched and
 * onRequest, and an Express route.
 *
 * Nothing here runs. `npm run typecheck` is the test: if one of these stops
 * type-checking, tsc fails.
 */

import express, { type Request as ExpressRequest, type Response, type NextFunction } from 'express'
import { onCall, onRequest, type CallableRequest, type Request as HttpsRequest } from 'firebase-functions/v2/https'
import { onSchedule, type ScheduledEvent } from 'firebase-functions/v2/scheduler'
import { onTaskDispatched, type Request } from 'firebase-functions/v2/tasks'
import { withLogging } from '../src/functions/requestLogger.js'

type AppLabels = { orgId?: string }

export const callable = onCall(
  withLogging<AppLabels>({ functionName: 'callable' }, async (request) => {
    const typed: CallableRequest = request
    return typed.data
  }),
)

export const scheduled = onSchedule(
  'every 5 minutes',
  withLogging<AppLabels, ScheduledEvent>({ functionName: 'scheduled' }, async (event) => {
    const scheduleTime: string = event.scheduleTime
    void scheduleTime
  }),
)

export const dispatched = onTaskDispatched(
  { retryConfig: { maxAttempts: 1 } },
  withLogging<AppLabels, Request<{ id: string }>>(
    (request) => ({ functionName: 'dispatched', labels: { orgId: request.data.id } }),
    async (request) => {
      const id: string = request.data.id
      void id
    },
  ),
)

const app = express()

app.post('/orders', withLogging({ functionName: 'orders' }, async (req: ExpressRequest, res: Response) => {
  res.json({ path: req.path })
}))

app.post('/orders/:id', withLogging<AppLabels>(
  { functionName: 'orders', labels: { orgId: 'o1' } },
  async (req: ExpressRequest<{ id: string }>, _res: Response, next: NextFunction) => {
    const id: string = req.params.id
    void id
    next()
  },
))

const orders = withLogging({ functionName: 'orders' }, async (_req: ExpressRequest, res: Response) => {
  res.sendStatus(204)
})

app.post('/passed-on', (req, res, next) => {
  orders(req, res).catch(next)
})

export const web = onRequest(withLogging({ functionName: 'web' }, async (req: HttpsRequest, res: Response) => {
  res.send(req.rawBody)
}))

// @ts-expect-error
app.post('/unannotated', withLogging({ functionName: 'unannotated' }, async (req, res) => res.end()))
