export const NOW = Date.parse('2026-06-01T12:00:00.000Z')

const release = { appId: 'web', releaseId: 'as-before-1' }
const browser = { ...release, screen: 'Checkout', platform: 'macos', browser: 'chrome', userId: 'u1' }
const crumbs = [
  { timestamp: 1780315100000, type: 'nav', name: 'Cart → Checkout' },
  { timestamp: 1780315101000, type: 'action', name: 'pay', data: { total: 12.5, items: [1, 2], coupon: null } },
  { timestamp: 1780315102000, type: 'state', name: 'connection_lost' },
]
const webStack = 'TypeError: x is undefined\n    at pay (https://shop.example/assets/app-ASBEFORE.js:1:200)\n    at https://shop.example/assets/app-ASBEFORE.js:1:40'

export const ENTRIES_AS_SENT: Record<string, unknown> = {
  webError: {
    message: 'x is undefined',
    severity: 'ERROR',
    labels: { ...browser, route: '/checkout/:id', path: '/checkout/4', view: 'payment › Attachment', errorType: 'TypeError', clientEntryId: 'e1' },
    jsonPayload: { breadcrumbs: crumbs, context: { orderId: 'o1', nested: { list: [{ a: 1 }] } }, error: { message: 'x is undefined', stack: webStack, name: 'TypeError', cause: 'Error: gone' } },
  },
  webWarning: {
    message: 'Payment slow',
    severity: 'WARNING',
    labels: { ...browser, trace: 'checkout', run: 'r1', slow: 'step', step: 'charge', clientEntryId: 'e2' },
    jsonPayload: { breadcrumbs: crumbs, context: { ms: 9000 } },
  },
  webInfo: { message: 'héllo "quoted" 🎉\nsecond line', severity: 'INFO', labels: { ...browser, clientEntryId: 'e3' }, jsonPayload: { breadcrumbs: [] } },
  webFeedback: {
    message: 'The discount did not apply',
    severity: 'NOTICE',
    labels: { ...browser, feedback: 'true', attachmentsFailed: 'video.webm', clientEntryId: 'e4' },
    jsonPayload: { breadcrumbs: crumbs },
    attachments: { 'screenshot.png': 'aGVsbG8=' },
  },
  webRepeatSummary: {
    message: 'Repeated 4 more times: x is undefined',
    severity: 'WARNING',
    labels: { ...browser, errorType: 'TypeError', repeatOf: 'k1', repeatCount: '4', firstSeen: '2026-06-01T10:00:00.000Z', lastSeen: '2026-06-01T11:00:00.000Z', clientEntryId: 'e5' },
    jsonPayload: { context: { repeat: { count: 4, firstSeen: '2026-06-01T10:00:00.000Z', lastSeen: '2026-06-01T11:00:00.000Z' } } },
    timestamp: '2026-06-01T11:00:00.000Z',
  },
  webSentLate: {
    message: 'Checkout failed',
    severity: 'ERROR',
    labels: { ...browser, errorType: 'Error', sentLate: 'true', repeatKey: 'k2', clientEntryId: 'e6' },
    jsonPayload: { breadcrumbs: crumbs, error: { message: 'Checkout failed', name: 'Error' } },
    timestamp: '2026-05-31T09:02:03.456Z',
  },
  firstRelease: {
    message: 'old client',
    severity: 'ERROR',
    labels: { appId: 'web', releaseId: 'unknown', screen: null, userId: 7, platform: 'web', browser: 'safari', errorType: 'Error', flag: true },
    jsonPayload: { breadcrumbs: [{ timestamp: 1, type: 'nav', name: 'a' }], error: { message: 'old client', stack: 'Error: old client\nrender@https://shop.example/assets/app-ASBEFORE.js:1:9', name: 'Error' } },
  },
  textAttachmentAsItWasSent: {
    message: 'state attached',
    severity: 'WARNING',
    labels: { ...browser },
    jsonPayload: { breadcrumbs: [] },
    attachments: { state: '{"cart":[]}' },
    somethingElse: 'not written',
  },
  iosError: {
    message: 'The disk is full.',
    severity: 'ERROR',
    labels: { appId: 'ios', releaseId: '1.4 (88)', platform: 'ios', deviceModel: 'iPhone18,1', osVersion: '27.2', errorType: 'SaveError.diskFull', screen: 'Editor', clientEntryId: '7F0E' },
    jsonPayload: {
      breadcrumbs: [{ name: 'Editor', type: 'nav', timestamp: 1780315100000 }],
      context: { bytes: 1024, ratio: 0.5, ok: false, none: null },
      error: { name: 'SaveError.diskFull', message: 'The disk is full.', stack: 'SaveError.diskFull: The disk is full.\n    at save (Editor.swift:41)', nativeStack: 'App 0A1B 0x1f40 pc\nApp 0A1B 0x2000', cause: 'POSIXError 28' },
    },
  },
  iosFeedbackWithoutConsent: {
    message: 'Love it',
    severity: 'NOTICE',
    labels: { appId: 'ios', releaseId: '1.4 (88)', platform: 'ios', feedback: 'true', sentLate: 'true', clientEntryId: '9A' },
    jsonPayload: {},
    timestamp: '2026-05-30T09:00:00.000Z',
  },
  largeEntry: {
    message: 'a large entry',
    severity: 'WARNING',
    labels: { ...browser },
    jsonPayload: { breadcrumbs: crumbs, context: { dump: 'x'.repeat(100_000) } },
  },
}
