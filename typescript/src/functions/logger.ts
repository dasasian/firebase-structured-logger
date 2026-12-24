import { AsyncLocalStorage } from "async_hooks";
import * as fs from "fs";
import * as path from "path";
import { ulid } from "ulid";
/** @ts-ignore */
import type { write as FirebaseWrite } from "firebase-functions/logger";
import type { LogSeverity, LogPayload, BreadcrumbEntry } from "../shared/types";
import { SEVERITY_ORDER, SEVERITIES, isLogSeverity, isFeedback } from "../shared/severity";
import { toError, toErrorPayload, messageOrNameWhenBlank } from "../shared/error";
import { BASE_LABEL_KEYS } from "../shared/types";
import { getAttachmentBucket, getAttachmentPrefix, answersBeforeSaved } from "./sourceMapCache";
import { attachmentPath } from "../shared/paths.js";
import { makeSelfIgnoringFolder } from "../shared/ignoredFolder.js";
import { traceField } from "./traceContext";
import type { Bucket } from "@google-cloud/storage";

type EntryWriter = typeof FirebaseWrite;

/**
 * OPTIONAL PEER — firebase-functions is loaded lazily, on purpose.
 *
 * On Cloud Functions it is always installed, and its `write()` is the only way to
 * attach the trace id of the current invocation: every v2 trigger (HTTP, callable,
 * Firestore, Pub/Sub, scheduler…) reads it from the incoming request and keeps it in
 * a store the package does not export. So where it exists, we use it.
 *
 * On Cloud Run, or any Node server behind `createHttpLogHandler`, it is not installed,
 * and a top-level import made this whole entry point fail on `require` there (#39).
 * Without it, `writeJsonLine` does the same job and traceContext supplies the trace.
 *
 * `require` rather than `await import`: `writeLog` is synchronous, and in this
 * CommonJS build a dynamic import compiles to `require` anyway.
 */
function loadFirebaseWrite(): EntryWriter | null {
  try {
    return (require("firebase-functions/logger") as { write: EntryWriter }).write;
  } catch {
    return null;
  }
}

let entryWriter: EntryWriter | undefined;

function writeEntry(entry: Parameters<EntryWriter>[0]): void {
  entryWriter ??= loadFirebaseWrite() ?? writeJsonLine;
  entryWriter(entry);
}

/**
 * JSON.stringify with a circular-safe replacer: a self-referencing object is
 * written as "[Circular]" rather than throwing, and an object that is only used
 * twice is written twice, as firebase-functions' `write()` does. Shared by
 * writeJsonLine and the entry-size budget below — both have to measure/emit the
 * exact same bytes.
 */
function safeStringify(value: unknown): string {
  const ancestors: unknown[] = [];
  return JSON.stringify(value, function (this: unknown, _key, v: unknown) {
    if (typeof v !== "object" || v === null) return v;
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
    if (ancestors.includes(v)) return "[Circular]";
    ancestors.push(v);
    return v;
  });
}

/**
 * What firebase-functions' `write()` does, minus the trace id: one JSON line, WARNING
 * and above to stderr and the rest to stdout (its console mapping), and a
 * self-referencing object written as "[Circular]" rather than throwing. Cloud Run's log
 * agent promotes `severity`, `message` and the `logging.googleapis.com/*` keys exactly
 * as Cloud Functions does.
 *
 * Writes to the streams, not `console`: firebase-functions' compat module patches
 * `console`, and a patched `console.error` would wrap this line a second time.
 */
export function writeJsonLine(entry: Parameters<EntryWriter>[0]): void {
  const line = safeStringify(entry);
  const toStderr =
    isLogSeverity(entry.severity) && SEVERITY_ORDER[entry.severity] <= SEVERITY_ORDER.WARNING;
  (toStderr ? process.stderr : process.stdout).write(line + "\n");
}

/**
 * Cloud Functions and Cloud Run both cut a stdout/stderr log line at exactly
 * 102,400 bytes (100 KiB) — past that, the platform delivers it as broken
 * plain text with no severity or labels, and Error Reporting never sees it
 * (issue #21). The margin below that ceiling covers firebase-functions adding
 * its own trace field after this measurement, plus multi-byte UTF-8
 * characters, which count for more bytes than JS string length.
 */
const MAX_ENTRY_BYTES = 90 * 1024;
const MAX_FIELD_BYTES = 8 * 1024;
const MAX_LABEL_BYTES = 1024;
const MAX_ALL_LABELS_BYTES = 32 * 1024;
const MAX_STACK_BYTES = 10 * 1024;
const MAX_LAST_RESORT_ERROR_TEXT_BYTES = 4 * 1024;
const OVERFLOW_ATTACHMENT_NAME = "fsl-overflow.json";
const STACK_TRUNCATION_MARKER = "    … truncated by fsl";
const STACK_FRAME_LINE = /^\s+at |@\S*:\d+:\d+$/;
const PROMOTED_LABELS_FIELD = "logging.googleapis.com/labels";
const TRACE_FIELD = "logging.googleapis.com/trace";
const MAX_CLIENT_TIME_AGE_MS = 8 * 24 * 60 * 60 * 1000;
const MAX_CLIENT_CLOCK_SKEW_MS = 5 * 60 * 1000;
const ELLIPSIS = "…";
const ELLIPSIS_BYTES = Buffer.byteLength(ELLIPSIS, "utf-8");
const STACK_FRAMES_TO_KEEP_IN_TURN = [30, 15, 7, 3, 1];

type Entry = Record<string, unknown>;

function entryByteLength(entry: unknown): number {
  return Buffer.byteLength(safeStringify(entry), "utf-8");
}

/** The bytes a string takes inside a JSON line, where a quote or a control character is escaped. */
function bytesInJson(text: string): number {
  return Buffer.byteLength(JSON.stringify(text), "utf-8") - 2;
}

/**
 * Cut a string to `maxBytes` bytes as written in JSON, ending in "…" when it was cut. No
 * character is cut in half: half of a surrogate pair is written as a six byte escape, more
 * than the pair, so the longest start that fits never ends in one.
 */
function truncateToBytes(text: string, maxBytes: number): string {
  if (text.length <= maxBytes && bytesInJson(text) <= maxBytes) return text;
  let lo = 0;
  let hi = Math.min(text.length, maxBytes);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (bytesInJson(text.slice(0, mid)) <= maxBytes - ELLIPSIS_BYTES) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo) + ELLIPSIS;
}

/** A string is cut; anything else that is too large is cut as its JSON text. */
function truncateValue(value: unknown, maxBytes: number): unknown {
  if (typeof value === "string") return truncateToBytes(value, maxBytes);
  const json: string | undefined = safeStringify(value);
  if (json === undefined || Buffer.byteLength(json, "utf-8") <= maxBytes) return value;
  return truncateToBytes(json, maxBytes);
}

function truncateFields(object: object, maxBytesByKey: Record<string, number>): Entry {
  const next: Entry = { ...object };
  for (const [key, maxBytes] of Object.entries(maxBytesByKey)) {
    if (key in next) next[key] = truncateValue(next[key], maxBytes);
  }
  return next;
}

/**
 * Cut the header of a stack, which holds the whole message, and each frame line, and keep
 * the first `keepFrames` frames. A frame is looked for after `message`, which can quote
 * another stack.
 */
function truncateStack(stack: string, message: unknown, keepFrames: number): string {
  const lines = stack.split("\n");
  const messageStart = typeof message === "string" && message ? stack.indexOf(message) : -1;
  const linesBeforeMessageEnds =
    messageStart < 0 ? 0 : stack.slice(0, messageStart + (message as string).length).split("\n").length;
  const found = lines.findIndex((line, i) => i >= linesBeforeMessageEnds && STACK_FRAME_LINE.test(line));
  const firstFrame = found < 0 ? lines.length : found;

  const header = firstFrame > 0 ? [truncateToBytes(lines.slice(0, firstFrame).join("\n"), MAX_FIELD_BYTES)] : [];
  const frames = lines.slice(firstFrame);
  const kept = frames.slice(0, keepFrames).map((line) => truncateToBytes(line, MAX_LABEL_BYTES));
  return [...header, ...kept, ...(frames.length > keepFrames ? [STACK_TRUNCATION_MARKER] : [])].join("\n");
}

function withStacksOf(entry: Entry, original: Entry, keepFrames: number): Entry {
  const originalError = original.error as Entry | undefined;
  const next = { ...entry };
  if (typeof original.stack_trace === "string") {
    next.stack_trace = truncateStack(original.stack_trace, originalError?.message, keepFrames);
  }
  if (typeof originalError?.stack === "string") {
    next.error = { ...(next.error as Entry), stack: truncateStack(originalError.stack, originalError.message, keepFrames) };
  }
  return next;
}

// Top-level keys writeLog itself puts on the entry, or that it spreads
// straight from jsonPayload.error/breadcrumbs. Anything else spread from
// jsonPayload (context, or a future field) is an "other payload key" for
// shrink step (b). severity, the two logging.googleapis.com/* keys and
// serviceContext are never removed by any step.
const PROTECTED_ENTRY_KEYS = new Set([
  "severity",
  "timestamp",
  "message",
  PROMOTED_LABELS_FIELD,
  TRACE_FIELD,
  "stack_trace",
  "serviceContext",
  "error",
  "breadcrumbs",
]);

function withoutIgnoredValues(entry: Entry): Entry {
  const { ignoredFields: _valuesTheFullCopyKeeps, ...rest } = entry;
  return rest;
}

/** Keep only the last 10 breadcrumbs, each with its `data` field removed. */
function shrinkBreadcrumbs(entry: Entry): Entry {
  if (!Array.isArray(entry.breadcrumbs)) return entry;
  const breadcrumbs = (entry.breadcrumbs as BreadcrumbEntry[]).slice(-10).map(({ data: _data, ...rest }) => rest);
  return { ...entry, breadcrumbs };
}

function withoutOtherPayloadKeys(entry: Entry): Entry {
  return Object.fromEntries(Object.entries(entry).filter(([key]) => PROTECTED_ENTRY_KEYS.has(key)));
}

function withShorterReadableStack(entry: Entry): Entry {
  const error = entry.error as Entry | undefined;
  if (typeof error?.readableStack !== "string") return entry;
  return { ...entry, error: { ...error, readableStack: truncateToWholeLines(error.readableStack, MAX_STACK_BYTES) } };
}

function truncateToWholeLines(text: string, maxBytes: number): string {
  const cut = truncateToBytes(text, maxBytes - bytesInJson(`\n${STACK_TRUNCATION_MARKER}`));
  if (cut === text) return text;
  return `${cut.slice(0, Math.max(cut.lastIndexOf("\n"), 0))}\n${STACK_TRUNCATION_MARKER}`;
}

function withTruncatedTexts(entry: Entry): Entry {
  const next = truncateFields(entry, { message: MAX_FIELD_BYTES });
  if (typeof next.error === "object" && next.error !== null) {
    next.error = truncateFields(next.error, { message: MAX_FIELD_BYTES, name: MAX_FIELD_BYTES, cause: MAX_FIELD_BYTES });
  }
  if (Array.isArray(next.breadcrumbs)) {
    next.breadcrumbs = (next.breadcrumbs as BreadcrumbEntry[]).map((crumb) =>
      truncateFields(crumb, { timestamp: MAX_LABEL_BYTES, type: MAX_LABEL_BYTES, name: MAX_LABEL_BYTES }),
    );
  }
  return next;
}

function withTruncatedLabelValues(entry: Entry): Entry {
  const labels = entry[PROMOTED_LABELS_FIELD] as Entry;
  const next: Entry = {
    ...entry,
    [PROMOTED_LABELS_FIELD]: Object.fromEntries(
      Object.entries(labels).map(([key, value]) => [key, truncateValue(value, MAX_LABEL_BYTES)]),
    ),
  };
  if (next.serviceContext) {
    next.serviceContext = truncateFields(next.serviceContext as object, { service: MAX_LABEL_BYTES, version: MAX_LABEL_BYTES });
  }
  return next;
}

/** When the labels together are still too large: fsl's own stay, then the app's while they fit. */
function withoutLabelsOverBudget(entry: Entry): Entry {
  const labels = entry[PROMOTED_LABELS_FIELD] as Entry;
  const fslKeys: ReadonlySet<string> = new Set(BASE_LABEL_KEYS);
  const fslFirst = Object.entries(labels).sort(([a], [b]) => Number(fslKeys.has(b)) - Number(fslKeys.has(a)));
  let bytes = 0;
  const kept = fslFirst.filter(([key, value]) => {
    const size = entryByteLength({ [key]: value });
    if (bytes + size > MAX_ALL_LABELS_BYTES) return false;
    bytes += size;
    return true;
  });
  return { ...entry, [PROMOTED_LABELS_FIELD]: Object.fromEntries(kept) };
}

/**
 * The last step, for an entry that is large in a way the steps above do not know: only the
 * fields fsl writes stay, each with a limit, and together the limits are under the budget.
 */
function onlyFieldsFslWrites(entry: Entry): Entry {
  const limits: Record<string, number> = {
    severity: MAX_LABEL_BYTES,
    message: MAX_FIELD_BYTES,
    timestamp: MAX_LABEL_BYTES,
    [TRACE_FIELD]: MAX_LABEL_BYTES,
    stack_trace: MAX_STACK_BYTES,
  };
  const kept: Entry = { [PROMOTED_LABELS_FIELD]: entry[PROMOTED_LABELS_FIELD] };
  for (const key of Object.keys(limits)) {
    if (key in entry) kept[key] = truncateValue(entry[key], limits[key]);
  }
  if (typeof entry.serviceContext === "object" && entry.serviceContext !== null) {
    const { service, version } = entry.serviceContext as Entry;
    kept.serviceContext = { service, version };
  }
  if (typeof entry.error === "object" && entry.error !== null) {
    const { message, name, cause, stack } = entry.error as Entry;
    kept.error = truncateFields(
      { message, name, cause, stack },
      {
        message: MAX_LAST_RESORT_ERROR_TEXT_BYTES,
        name: MAX_LAST_RESORT_ERROR_TEXT_BYTES,
        cause: MAX_LAST_RESORT_ERROR_TEXT_BYTES,
        stack: MAX_STACK_BYTES,
      },
    );
  }
  return kept;
}

/**
 * Shrink a too-large entry, re-measuring after each step and stopping as soon
 * as it fits under MAX_ENTRY_BYTES. Order runs from least to most useful:
 * the values of `ignoredFields` first, then
 * breadcrumb `data`, then whole non-error payload keys, then the ends of
 * long texts and labels, then the tail of a stack. Error Reporting groups on
 * the type and the top frames, so those are kept longest.
 *
 * Builds new objects at every step — the caller's original entry (and the
 * copy saved as the overflow attachment) must not be mutated.
 */
function shrinkEntry(original: Entry): Entry {
  const steps: Array<(entry: Entry) => Entry> = [
    withoutIgnoredValues,
    shrinkBreadcrumbs,
    withoutOtherPayloadKeys,
    withShorterReadableStack,
    (entry) => withStacksOf(withTruncatedTexts(entry), original, Infinity),
    withTruncatedLabelValues,
    withoutLabelsOverBudget,
    ...STACK_FRAMES_TO_KEEP_IN_TURN.map((frames) => (entry: Entry) => withStacksOf(entry, original, frames)),
    onlyFieldsFslWrites,
  ];
  let entry = original;
  for (const step of steps) {
    if (entryByteLength(entry) <= MAX_ENTRY_BYTES) break;
    entry = step(entry);
  }
  return entry;
}

// Warned once per process, not per entry — an app producing one oversized
// entry usually produces many, and the cause is the same every time.
let warnedOverBudget = false;
function warnOverBudget(objectPath: string | undefined): void {
  if (warnedOverBudget) return;
  warnedOverBudget = true;
  console.warn(
    `[fsl] A log entry was over ${MAX_ENTRY_BYTES} bytes. Cloud Functions and Cloud Run cut a ` +
      "line at 102,400 bytes and it would have arrived broken, so it was shortened before writing.",
  );
  console.warn(
    objectPath
      ? `[fsl]   The full entry was saved to ${objectPath}.`
      : "[fsl]   It was lost: there is no Storage to save the full entry to. " +
          "Fix: name a bucket (createHttpLogHandler({ bucket }) or configureAttachments({ bucket })).",
  );
}

const IS_EMULATOR = process.env.FUNCTIONS_EMULATOR === "true";
const IS_LIVE_OR_TEST_PROCESS =
  Boolean(process.env.K_SERVICE) ||
  process.env.NODE_ENV === "production" ||
  process.env.NODE_ENV === "test";
const IS_DEVELOPMENT_PROCESS = IS_EMULATOR || !IS_LIVE_OR_TEST_PROCESS;
export const LOG_FILENAME = "dev.jsonl";

interface FunctionsLoggerConfig {
  appId: string;
  /**
   * Labels of the whole server, such as `environment: 'staging'`: on every line this server writes
   * of its own, also outside a request, and on none that an app sent. A request's label
   * (`withLogging`) and a log call's win over one of the same name. Never a value of one request or
   * person: every other line would carry it too. Copied here; one with no value is left out.
   */
  labels?: Record<string, string | undefined>;
  /**
   * A folder for the local log file `dev.jsonl`, which `fsl logs --local` reads.
   * The file is written only in a development process: inside the Functions
   * emulator, or on any server where `K_SERVICE` is unset and `NODE_ENV` is neither
   * `production` nor `test`. With no value no file is written. What the process
   * prints does not change. A live server that is not on Cloud Run or Cloud
   * Functions must run with `NODE_ENV=production`, or it writes the file too. A
   * test runner that sets no `NODE_ENV` (Mocha, `node --test`) writes the file
   * too: set `NODE_ENV=test` in the test script.
   */
  logLocalDir?: string;
  logMaxRecordsPerFile?: number; // default 2000
  logMaxRotatedFiles?: number; // default 5
  minSeverity?: LogSeverity; // default 'DEBUG' in the Functions emulator, 'WARNING' everywhere else
}

let globalConfig: FunctionsLoggerConfig | null = null;
let currentRecordCount = 0;

/**
 * Initialize the functions-side logger.
 * Call once at module load (before any onCall handlers run).
 */
export function initLogger(config: FunctionsLoggerConfig): void {
  globalConfig = { ...config, labels: cleanLabels(config.labels) };
  currentRecordCount = 0;

  if (IS_DEVELOPMENT_PROCESS && config.logLocalDir) {
    makeSelfIgnoringFolder(config.logLocalDir);
    rotateLogFile(config.logLocalDir, config.logMaxRotatedFiles ?? 5);
  }
}

function tolerateAnotherWorkerWinning(fileOperation: () => void): void {
  try {
    fileOperation();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

/**
 * Rotate the current log file to a timestamped backup, delete oldest files beyond limit.
 */
function rotateLogFile(logDir: string, maxRotatedFiles: number): void {
  const current = path.join(logDir, LOG_FILENAME);
  try {
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    tolerateAnotherWorkerWinning(() =>
      fs.renameSync(current, path.join(logDir, `dev-${timestamp}.jsonl`)),
    );

    const rotatedOldestFirst = fs
      .readdirSync(logDir)
      .filter((f) => f.startsWith("dev-") && f.endsWith(".jsonl"))
      .sort();

    const toDelete = rotatedOldestFirst.slice(
      0,
      Math.max(0, rotatedOldestFirst.length - maxRotatedFiles),
    );
    for (const f of toDelete) {
      tolerateAnotherWorkerWinning(() => fs.unlinkSync(path.join(logDir, f)));
    }
  } catch (err) {
    console.warn("[fsl] Failed to rotate log file:", err);
  }
}

const SAVE_WAIT_LIMIT_MS = 10_000;
const savesOfTheRequest = new AsyncLocalStorage<Promise<void>[]>();

/** Run `run` with every file save that a log line in it starts added to `saves`. */
export function runCollectingSaves<T>(saves: Promise<void>[], run: () => T): T {
  return savesOfTheRequest.run(saves, run);
}

/**
 * Wait for the saves, `SAVE_WAIT_LIMIT_MS` at most. `undefined`, and so no turn of the event
 * loop, where there is nothing to wait for. The saves must not reject.
 */
export function waitForSaves(saves: Promise<void>[]): Promise<void> | undefined {
  if (saves.length === 0 || answersBeforeSaved()) return undefined;
  return new Promise((resolve) => {
    const limit = setTimeout(() => {
      console.warn(
        `[fsl] A file was not saved in ${SAVE_WAIT_LIMIT_MS / 1000} seconds; the request no longer waits for it.`,
      );
      resolve();
    }, SAVE_WAIT_LIMIT_MS);
    void Promise.all(saves).then(() => {
      clearTimeout(limit);
      resolve();
    });
  });
}

async function uploadLogAttachments(
  bucket: Bucket,
  logId: string,
  logAttachments: Record<string, string>,
): Promise<void> {
  const results = await Promise.allSettled(
    Object.entries(logAttachments).map(async ([name, data]) => {
      const file = bucket.file(attachmentPath(logId, name, getAttachmentPrefix()));
      await file.save(Buffer.from(data, "base64"));
    }),
  );
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

// Warn once per bad value: writeLog is on the per-log path, and a caller with a
// broken severity will hit it every time.
const warnedSeverities = new Set<string>();
function coerceUnknownSeverity(value: unknown): LogSeverity {
  const shown = typeof value === "string" ? value : String(value);
  if (!warnedSeverities.has(shown)) {
    warnedSeverities.add(shown);
    console.warn(
      `[fsl] Unknown severity ${JSON.stringify(shown)} — writing as ERROR. ` +
        `Valid values: ${SEVERITIES.join(", ")}.`,
    );
  }
  return "ERROR";
}

const FIREBASE_FUNCTIONS_CONSOLE_MAPPING: Record<
  LogSeverity,
  (message: string, ...args: unknown[]) => void
> = {
  ERROR: console.error,
  WARNING: console.warn,
  NOTICE: console.info,
  DEBUG: console.debug,
  INFO: console.log,
};

/**
 * Strip null/undefined labels and convert all values to strings for Cloud Logging.
 */
export function cleanLabels(
  labels: Record<string, unknown> | undefined,
): Record<string, string> {
  if (!labels) return {};
  const cleaned: Record<string, string> = {};
  for (const [key, value] of Object.entries(labels)) {
    if (value !== null && value !== undefined) {
      cleaned[key] = String(value);
    }
  }
  return cleaned;
}

function attachmentBucketOrNullWhenStorageThrows(): Bucket | null {
  try {
    return getAttachmentBucket();
  } catch (err) {
    console.warn("[fsl] Log attachment upload failed:", err);
    return null;
  }
}

interface CloudLoggingTimestamp {
  seconds: number;
  nanos: number;
}

function honouredClientTimestamp(
  labels: Record<string, unknown>,
  isoTimestamp: string | undefined,
): CloudLoggingTimestamp | undefined {
  const isLateOrSummary = labels.sentLate === "true" || labels.repeatCount !== undefined;
  if (!isLateOrSummary || !isoTimestamp) return undefined;
  const parsed = Date.parse(isoTimestamp);
  if (Number.isNaN(parsed)) return undefined;
  const now = Date.now();
  if (now - parsed > MAX_CLIENT_TIME_AGE_MS || parsed - now > MAX_CLIENT_CLOCK_SKEW_MS) return undefined;
  return { seconds: Math.floor(parsed / 1000), nanos: (parsed % 1000) * 1_000_000 };
}

function moveStackForErrorReporting(
  payload: LogPayload,
  severity: LogSeverity,
  labels: Record<string, string | undefined>,
): { reportingFields: Record<string, unknown>; jsonPayload: LogPayload["jsonPayload"] } {
  const stack = payload.jsonPayload?.error?.stack;
  const isReportable =
    stack && SEVERITY_ORDER[severity] <= SEVERITY_ORDER.ERROR && !isFeedback(payload.labels);
  const service = labels.appId ?? globalConfig?.appId;
  if (!isReportable || !service) return { reportingFields: {}, jsonPayload: payload.jsonPayload };

  const { error, ...rest } = payload.jsonPayload!;
  const { stack: _movedToStackTrace, ...errorWithoutStack } = error!;
  return {
    reportingFields: {
      stack_trace: stack,
      serviceContext: {
        service,
        ...(labels.releaseId ? { version: labels.releaseId } : {}),
      },
    },
    jsonPayload: { ...rest, error: errorWithoutStack },
  };
}

function writeShrunkEntryAndSaveFull(finishedEntry: Record<string, unknown>, logId: string): void {
  const overflowBucket = attachmentBucketOrNullWhenStorageThrows();
  const overflowPath = attachmentPath(logId, OVERFLOW_ATTACHMENT_NAME, getAttachmentPrefix());

  const flaggedEntry = {
    ...finishedEntry,
    [PROMOTED_LABELS_FIELD]: {
      ...(finishedEntry[PROMOTED_LABELS_FIELD] as Record<string, string>),
      truncated: "true",
      ...(overflowBucket ? { hasAttachments: "true" } : {}),
    },
  };

  writeEntry(shrinkEntry(flaggedEntry) as unknown as Parameters<EntryWriter>[0]);

  if (overflowBucket) {
    const saving = overflowBucket
      .file(overflowPath)
      .save(Buffer.from(safeStringify(finishedEntry), "utf-8"))
      .catch((err) => {
        console.warn(`[fsl] Overflow upload failed for ${overflowPath}:`, err);
      });
    savesOfTheRequest.getStore()?.push(saving);
  }

  warnOverBudget(overflowBucket ? overflowPath : undefined);
}

function appendToLocalLogFile(
  payload: LogPayload & { functionName?: string; requestId?: string },
  severity: LogSeverity,
  labels: Record<string, unknown>,
): void {
  if (!globalConfig?.logLocalDir) return;
  try {
    const entry = {
      timestamp: new Date().toISOString(),
      severity,
      message: payload.message,
      labels,
      jsonPayload: payload.jsonPayload,
      ...(payload.functionName ? { functionName: payload.functionName } : {}),
      ...(payload.requestId ? { requestId: payload.requestId } : {}),
    };
    const maxRecords = globalConfig.logMaxRecordsPerFile ?? 2000;
    const maxRotated = globalConfig.logMaxRotatedFiles ?? 5;
    if (currentRecordCount >= maxRecords) {
      rotateLogFile(globalConfig.logLocalDir, maxRotated);
      currentRecordCount = 0;
    }
    const logFile = path.join(globalConfig.logLocalDir, LOG_FILENAME);
    fs.appendFileSync(logFile, JSON.stringify(entry) + "\n", "utf-8");
    currentRecordCount++;
  } catch (err) {
    console.warn("[fsl] Failed to write to log file:", err);
  }
}

/**
 * Write a structured log entry. Transport depends on environment.
 *
 * A severity outside the known set is written as ERROR, with one warning per bad
 * value, rather than dropped. Feedback (`labels.feedback`) is exempt from
 * `minSeverity`. In production the labels go under
 * `logging.googleapis.com/labels` and `jsonPayload` is spread to the top level; an
 * ERROR with a stack carries it at `stack_trace` for Error Reporting; a line over
 * 90 KiB is shrunk, with the full entry saved as an attachment. The line is written before
 * any save ends; the request that `runCollectingSaves` wraps is what waits for them.
 */
export function writeLog(
  payload: LogPayload & { functionName?: string; requestId?: string },
): void {
  const severity = isLogSeverity(payload.severity)
    ? payload.severity
    : coerceUnknownSeverity(payload.severity);

  const minSeverity =
    globalConfig?.minSeverity ?? (IS_EMULATOR ? "DEBUG" : "WARNING");
  const isFeedbackExemptFromFloor = isFeedback(payload.labels);
  if (
    !isFeedbackExemptFromFloor &&
    SEVERITY_ORDER[severity] > SEVERITY_ORDER[minSeverity]
  ) {
    return;
  }

  const logId = ulid();
  const hasAttachmentsToUpload = Boolean(
    payload.attachments && Object.keys(payload.attachments).length > 0,
  );
  const attachmentBucket = hasAttachmentsToUpload
    ? attachmentBucketOrNullWhenStorageThrows()
    : null;
  const hasAttachments = attachmentBucket !== null;
  const labels = {
    ...payload.labels,
    logId,
    ...(hasAttachments ? { hasAttachments: "true" } : {}),
  };

  if (attachmentBucket) {
    const saving = uploadLogAttachments(attachmentBucket, logId, payload.attachments!).catch((err) => {
      console.warn("[fsl] Log attachment upload failed:", err);
    });
    savesOfTheRequest.getStore()?.push(saving);
  }

  if (IS_DEVELOPMENT_PROCESS) appendToLocalLogFile(payload, severity, labels);

  if (IS_EMULATOR) {
    FIREBASE_FUNCTIONS_CONSOLE_MAPPING[severity](
      `[${severity}] ${payload.message}`,
      labels,
    );
    return;
  }

  const { reportingFields, jsonPayload } = moveStackForErrorReporting(payload, severity, labels);
  const fallbackTrace = traceField();
  const clientTimestamp = honouredClientTimestamp(labels, payload.timestamp);

  const finishedEntry: Record<string, unknown> = {
    severity,
    message: payload.message,
    ...(fallbackTrace ? { [TRACE_FIELD]: fallbackTrace } : {}),
    ...reportingFields,
    ...jsonPayload,
    [PROMOTED_LABELS_FIELD]: labels,
    ...(clientTimestamp ? { timestamp: clientTimestamp } : {}),
  };

  if (entryByteLength(finishedEntry) <= MAX_ENTRY_BYTES) {
    writeEntry(finishedEntry as Parameters<EntryWriter>[0]);
    return;
  }

  writeShrunkEntryAndSaveFull(finishedEntry, logId);
}

function logAttachmentsToBase64(
  logAttachments: Record<string, string | Buffer> | undefined,
): Record<string, string> | undefined {
  if (!logAttachments) return undefined;
  const result: Record<string, string> = {};
  for (const [k, v] of Object.entries(logAttachments)) {
    if (typeof v === "string") result[k] = Buffer.from(v, "utf-8").toString("base64");
    else result[k] = Buffer.isBuffer(v) ? v.toString("base64") : v;
  }
  return result;
}

const objectsGivenToErrorLogging = new WeakSet<object>();

export function rememberErrorWasLogged(raw: unknown): void {
  if (typeof raw === "object" && raw !== null) objectsGivenToErrorLogging.add(raw);
}

export function wasErrorAlreadyLogged(raw: unknown): boolean {
  return typeof raw === "object" && raw !== null && objectsGivenToErrorLogging.has(raw);
}

/**
 * Convenience wrapper that builds a logger object for a given label set.
 */
export function createLogWriter(
  baseLabels: Record<string, string | undefined>,
) {
  const merge = (extra?: Record<string, string | undefined>) => {
    const labels = { ...globalConfig?.labels, ...baseLabels, ...extra };
    const appId = labels.appId ?? globalConfig?.appId;
    return (appId === undefined ? labels : { ...labels, appId }) as LogPayload["labels"];
  };

  const write = (
    severity: LogSeverity,
    message: string,
    labels?: Record<string, string | undefined>,
    context?: Record<string, unknown>,
    attachments?: Record<string, string | Buffer>,
  ): void => {
    writeLog({
      message,
      severity,
      labels: merge(labels),
      jsonPayload: { context },
      attachments: logAttachmentsToBase64(attachments),
    });
  };

  return {
    error(
      raw: unknown,
      labels?: Record<string, string | undefined>,
      context?: Record<string, unknown>,
      attachments?: Record<string, string | Buffer>,
    ): void {
      rememberErrorWasLogged(raw);
      const error = toError(raw);
      writeLog({
        message: messageOrNameWhenBlank(error.message, error.name, labels?.errorType),
        severity: "ERROR",
        labels: merge({ errorType: error.name, ...labels }),
        jsonPayload: { context, error: toErrorPayload(error) },
        attachments: logAttachmentsToBase64(attachments),
      });
    },
    info: (
      message: string,
      labels?: Record<string, string | undefined>,
      context?: Record<string, unknown>,
      attachments?: Record<string, string | Buffer>,
    ): void => write("INFO", message, labels, context, attachments),
    warning: (
      message: string,
      labels?: Record<string, string | undefined>,
      context?: Record<string, unknown>,
      attachments?: Record<string, string | Buffer>,
    ): void => write("WARNING", message, labels, context, attachments),
    debug: (
      message: string,
      labels?: Record<string, string | undefined>,
      context?: Record<string, unknown>,
      attachments?: Record<string, string | Buffer>,
    ): void => write("DEBUG", message, labels, context, attachments),
  };
}

/**
 * The logger of one request. In `attachments` a string is text, stored as UTF-8, also when
 * it looks like base64 or a data URL. Give bytes as a `Buffer`.
 */
export type LogWriter = ReturnType<typeof createLogWriter>;

// Re-export severity type for consumers
export type { LogSeverity };
