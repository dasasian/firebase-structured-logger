import * as fs from "fs";
import * as path from "path";
import { LOCAL_ATTACHMENTS_FOLDER } from "../shared/paths.js";
import { makeSelfIgnoringFolder } from "../shared/ignoredFolder.js";

export const LOG_FILENAME = "dev.jsonl";

const IS_LIVE_OR_TEST_PROCESS =
  Boolean(process.env.K_SERVICE) ||
  process.env.NODE_ENV === "production" ||
  process.env.NODE_ENV === "test";
const IS_DEVELOPMENT_PROCESS = process.env.FUNCTIONS_EMULATOR === "true" || !IS_LIVE_OR_TEST_PROCESS;

const LOG_ID_AS_FSL_WRITES_IT = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CHARACTERS_NO_FILE_NAME_HOLDS = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;
const NAMES_WINDOWS_KEEPS_FOR_DEVICES = /^(con|prn|aux|nul|com[0-9]|lpt[0-9]) *(\.|$)/i;
const LONGEST_FILE_NAME_BYTES = 200;
const LONGEST_EXTENSION_KEPT_BYTES = 20;
const ROTATION_LOCK_FOLDER = ".rotating";
const LOCK_OF_A_KILLED_PROCESS_AFTER_MS = 10_000;

interface LocalFileConfig {
  logLocalDir?: string;
  logMaxRecordsPerFile?: number;
  logMaxRotatedFiles?: number;
}

interface LinesCounted {
  inode: number;
  bytes: number;
  lines: number;
  endsMidLine: boolean;
}

const NOTHING_COUNTED: LinesCounted = { inode: 0, bytes: 0, lines: 0, endsMidLine: false };

let settings: { folder: string; maxRecords: number; maxRotatedFiles: number } | undefined;
let counted = NOTHING_COUNTED;

/** Where this process writes the local log file from now on; with no folder, or outside development, nowhere. */
export function openLocalLogFile(config: LocalFileConfig): void {
  counted = NOTHING_COUNTED;
  settings =
    IS_DEVELOPMENT_PROCESS && config.logLocalDir
      ? {
          folder: config.logLocalDir,
          maxRecords: config.logMaxRecordsPerFile ?? 2000,
          maxRotatedFiles: config.logMaxRotatedFiles ?? 5,
        }
      : undefined;
  if (!settings) return;
  makeSelfIgnoringFolder(settings.folder);
}

/**
 * The folder of the local log file while it is written, else `undefined`. While there is one,
 * nothing is saved to Cloud Storage and nothing is read from it.
 */
export function localLogFolder(): string | undefined {
  return settings?.folder;
}

function tolerateAnotherWorkerWinning(fileOperation: () => void): void {
  try {
    fileOperation();
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

function logIdOfLine(line: string): string[] {
  try {
    const logId = (JSON.parse(line) as { labels?: { logId?: unknown } }).labels?.logId;
    return typeof logId === "string" && LOG_ID_AS_FSL_WRITES_IT.test(logId) ? [logId] : [];
  } catch {
    return [];
  }
}

function deleteWithTheFilesOfItsEntries(logDir: string, logFileName: string): void {
  const logFile = path.join(logDir, logFileName);
  tolerateAnotherWorkerWinning(() => {
    for (const logId of fs.readFileSync(logFile, "utf-8").split("\n").flatMap(logIdOfLine)) {
      fs.rmSync(path.join(logDir, LOCAL_ATTACHMENTS_FOLDER, logId), { recursive: true, force: true });
    }
    fs.unlinkSync(logFile);
  });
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
    for (const f of toDelete) deleteWithTheFilesOfItsEntries(logDir, f);
  } catch (err) {
    console.warn("[fsl] Failed to rotate log file:", err);
  }
}

function countLines(file: string, known: LinesCounted): LinesCounted {
  let descriptor: number;
  try {
    descriptor = fs.openSync(file, "r");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return NOTHING_COUNTED;
    throw err;
  }
  try {
    const { ino, size } = fs.fstatSync(descriptor);
    const before = ino === known.inode && size >= known.bytes ? known : NOTHING_COUNTED;
    const added = Buffer.alloc(size - before.bytes);
    const read = fs.readSync(descriptor, added, 0, added.length, before.bytes);
    let { lines, endsMidLine } = before;
    for (let at = added.indexOf("\n"); at !== -1 && at < read; at = added.indexOf("\n", at + 1)) lines++;
    if (read > 0) endsMidLine = added[read - 1] !== "\n".charCodeAt(0);
    return { inode: ino, bytes: before.bytes + read, lines, endsMidLine };
  } finally {
    fs.closeSync(descriptor);
  }
}

function unlessAnotherProcessIsRotating(logDir: string, rotate: () => void): void {
  const lock = path.join(logDir, ROTATION_LOCK_FOLDER);
  try {
    fs.mkdirSync(lock);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    tolerateAnotherWorkerWinning(() => {
      if (Date.now() - fs.statSync(lock).mtimeMs > LOCK_OF_A_KILLED_PROCESS_AFTER_MS) fs.rmdirSync(lock);
    });
    return;
  }
  try {
    rotate();
  } finally {
    tolerateAnotherWorkerWinning(() => fs.rmdirSync(lock));
  }
}

/** Add one line to the local log file, if one is written. `serialize` is not called otherwise. */
export function appendToLocalLogFile(serialize: () => string): void {
  if (!settings) return;
  const { folder, maxRecords, maxRotatedFiles } = settings;
  const current = path.join(folder, LOG_FILENAME);
  try {
    const line = serialize();
    counted = countLines(current, counted);
    if (counted.lines >= maxRecords) {
      unlessAnotherProcessIsRotating(folder, () => {
        if (countLines(current, NOTHING_COUNTED).lines >= maxRecords) rotateLogFile(folder, maxRotatedFiles);
      });
      counted = countLines(current, NOTHING_COUNTED);
    }
    fs.appendFileSync(current, (counted.endsMidLine ? "\n" : "") + line + "\n", "utf-8");
  } catch (err) {
    console.warn("[fsl] Failed to write to log file:", err);
  }
}

function splitExtension(name: string): [string, string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

function cutToBytes(text: string, maxBytes: number): string {
  let kept = "";
  let bytes = 0;
  for (const character of text) {
    bytes += Buffer.byteLength(character, "utf-8");
    if (bytes > maxBytes) break;
    kept += character;
  }
  return kept;
}

function shortEnoughForADisk(name: string): string {
  if (Buffer.byteLength(name, "utf-8") <= LONGEST_FILE_NAME_BYTES) return name;
  const [stem, extension] = splitExtension(name);
  const extensionBytes = Buffer.byteLength(extension, "utf-8");
  if (extensionBytes > LONGEST_EXTENSION_KEPT_BYTES) return cutToBytes(name, LONGEST_FILE_NAME_BYTES);
  return cutToBytes(stem, LONGEST_FILE_NAME_BYTES - extensionBytes) + extension;
}

/**
 * The name a sender's file has on disk: one that names a file inside its folder on macOS, Linux
 * and Windows. Go's `localFileNameOf` gives the same; `go/testdata/localfiles/names.jsonl` holds both.
 */
function fileNameOnDisk(sent: string): string {
  const wellFormed = Buffer.from(sent, "utf-8").toString("utf-8");
  const name = shortEnoughForADisk(wellFormed.replace(CHARACTERS_NO_FILE_NAME_HOLDS, "_"))
    .replace(/(?<![. ])[. ]+$/, (dotsAndSpaces) => "_".repeat(dotsAndSpaces.length)) || "_";
  return NAMES_WINDOWS_KEEPS_FOR_DEVICES.test(name) ? `_${name}` : name;
}

function writeUnderAFreeName(folder: string, name: string, content: Buffer): void {
  const [stem, extension] = splitExtension(name);
  for (let number = 1; ; number++) {
    const file = path.join(folder, number === 1 ? name : `${stem}-${number}${extension}`);
    try {
      fs.writeFileSync(file, content, { flag: "wx" });
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
  }
}

/**
 * Save an entry's files, given as base64 by name, in `attachments/<logId>/` of `logDir`. Returns
 * how many were saved; one that could not be is a warning. Of two names that are one on this disk,
 * the later in byte order gets `-2`.
 */
export function saveBesideLocalLogFile(logDir: string, logId: string, files: Record<string, string>): number {
  const folder = path.join(logDir, LOCAL_ATTACHMENTS_FOLDER, logId);
  const inByteOrder = Object.entries(files).sort(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  let saved = 0;
  for (const [sent, data] of inByteOrder) {
    try {
      makeSelfIgnoringFolder(logDir);
      fs.mkdirSync(folder, { recursive: true });
      writeUnderAFreeName(folder, fileNameOnDisk(sent), Buffer.from(data, "base64"));
      saved++;
    } catch (err) {
      console.warn("[fsl] Failed to save an attachment beside the log file:", err);
    }
  }
  return saved;
}
