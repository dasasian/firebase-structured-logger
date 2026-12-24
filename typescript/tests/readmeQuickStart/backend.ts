declare function discountedTotal(data: unknown): Promise<number>

import { onCall } from 'firebase-functions/v2/https'
import { initLogger, createClientLogFunction, withLogging } from '../../src/functions/index.js'

initLogger({ appId: 'my-app' })

export const logFrontendEvent = createClientLogFunction()

export const applyDiscount = onCall(
  withLogging({ functionName: 'applyDiscount' }, async (request) => {
    return discountedTotal(request.data)
  }),
)
