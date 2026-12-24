declare function isSignedIn(request: { headers: Record<string, unknown> }): Promise<boolean>

import { createServer } from 'node:http'
import { initLogger, createHttpLogHandler } from '../../src/functions/index.js'

initLogger({ appId: 'my-app' })

const receiveLog = createHttpLogHandler({ bucket: 'my-app-logs', authorize: isSignedIn })

createServer(receiveLog).listen(Number(process.env.PORT ?? 8080))
