export { initLogger, getClientLogger, sendFeedback, sendTestLog, triggerTestLog } from './logger'
// Logger is exported as a TYPE only. The client logger is a session singleton:
// breadcrumbs, current screen and the rate-limit budget all
// live in module scope because they are facts about the session, not about an
// instance. A second `new Logger(...)` would share all of them while looking
// independent. Use initLogger() / getClientLogger(); annotate with Logger<T>.
export type { Logger, InitLoggerConfig, FeedbackOptions, RateLimitConfig } from './logger'
export { httpsLogFunction } from './httpsLogFunction'
export { EntryRefused } from './entryRefused'
export type { EntryRefusedOptions } from './entryRefused'
export { setupGlobalErrorHandler, handleReactError, handleVueError } from './errorHandler'
export { addBreadcrumb, bc, currentPlaceLabels } from './breadcrumbs'
export type { LogSeverity, LogPayload, BreadcrumbEntry, BaseLabels } from '../shared/types'
