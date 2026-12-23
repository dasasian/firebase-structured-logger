import type { LogPayload } from '../shared/types'
import { deleteWaitingAttachments, closeAttachmentDatabase, setWaitingEntryIdReader } from './waitingAttachments'
import { countDroppedEntry, type DropReason } from './droppedEntries'
import type { SendResult } from './entryRefused'

const STORAGE_KEY = 'fsl_waiting_entries'
const MAX_LIST_CHARACTERS = 1_000_000
const DAY_MS = 24 * 60 * 60 * 1000
const MINUTES_TO_WAIT_AFTER_EACH_FAILURE = [1, 2, 4, 8, 16, 32, 60]
const EARLY_TIMER_TICK_MS = 1_000

/** An entry as it was written, waiting until its send succeeds. */
export interface WaitingEntry {
  /** Sent as the label `clientEntryId`. */
  id: string
  writtenAt: number
  payload: LogPayload
  /** The files the entry was written with; their contents are in IndexedDB under `id`. */
  attachmentNames?: string[]
  failedSends?: number
  /** Not tried before this time. Absent where the entry is due at once. */
  nextSendAt?: number
  lastAnswer?: string
}

let maxEntries = 50
let maxAgeDays = 7
let listWhenLocalStorageFails: WaitingEntry[] | undefined
const idsBeingSent = new Set<string>()
const droppedWhileBeingSent = new Map<string, DropReason>()
let runningPass: symbol | undefined

/** Limits of the whole list, for the deprecated rate limiter options. A field left out is unchanged. */
export function setWaitingListLimits(limits: { maxEntries?: number; maxAgeDays?: number }): void {
  maxEntries = limits.maxEntries ?? maxEntries
  maxAgeDays = limits.maxAgeDays ?? maxAgeDays
}

export function newEntryId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function parseList<T>(stored: string | null): T[] {
  if (!stored) return []
  try {
    const parsed: unknown = JSON.parse(stored)
    return Array.isArray(parsed) ? (parsed.filter(Boolean) as T[]) : []
  } catch {
    return []
  }
}

function loadList(): WaitingEntry[] {
  if (listWhenLocalStorageFails) return listWhenLocalStorageFails
  let stored: string | null
  try {
    stored = localStorage.getItem(STORAGE_KEY)
  } catch {
    listWhenLocalStorageFails = []
    return listWhenLocalStorageFails
  }
  return parseList<WaitingEntry>(stored)
}

function isExpired(entry: WaitingEntry, now: number): boolean {
  return now - entry.writtenAt >= maxAgeDays * DAY_MS
}

function withinLimits(entries: WaitingEntry[]): WaitingEntry[] {
  const now = Date.now()
  const fresh = entries.filter((entry) => !isExpired(entry, now))
  let count = fresh.length
  let characters = JSON.stringify(fresh).length
  const dropped = new Set<WaitingEntry>()
  for (const oldest of [...fresh].sort((a, b) => a.writtenAt - b.writtenAt)) {
    if (count <= maxEntries && characters <= MAX_LIST_CHARACTERS) break
    dropped.add(oldest)
    count -= 1
    characters -= JSON.stringify(oldest).length + 1
  }
  return fresh.filter((entry) => !dropped.has(entry))
}

function waitAfter(failedSends: number): number {
  const step = Math.min(failedSends, MINUTES_TO_WAIT_AFTER_EACH_FAILURE.length) - 1
  return MINUTES_TO_WAIT_AFTER_EACH_FAILURE[step] * 60_000
}

function isDue(entry: WaitingEntry, now: number): boolean {
  if (!entry.nextSendAt || !entry.failedSends) return true
  const left = entry.nextSendAt - now
  const theClockWasSetBack = left > waitAfter(entry.failedSends)
  return left <= EARLY_TIMER_TICK_MS || theClockWasSetBack
}

function deleteFilesOf(entry: WaitingEntry): void {
  if (entry.attachmentNames) deleteWaitingAttachments(entry.id)
}

function storeList(entries: WaitingEntry[]): WaitingEntry[] {
  const kept = withinLimits(entries)
  if (listWhenLocalStorageFails) {
    listWhenLocalStorageFails = kept
  } else {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(kept))
    } catch {
      listWhenLocalStorageFails = kept
    }
  }
  const keptIds = new Set(kept.map((entry) => entry.id))
  const now = Date.now()
  for (const entry of entries) {
    if (keptIds.has(entry.id)) continue
    deleteFilesOf(entry)
    const reason = isExpired(entry, now) ? 'expired' : 'noRoom'
    if (idsBeingSent.has(entry.id)) droppedWhileBeingSent.set(entry.id, reason)
    else countDroppedEntry(reason, entry.lastAnswer)
  }
  return kept
}

/** The list in the order it is sent. An entry past its age is deleted here, with its files. */
export function readWaitingEntries(): WaitingEntry[] {
  const entries = loadList()
  const now = Date.now()
  const overLimit = entries.length > maxEntries || entries.some((entry) => isExpired(entry, now))
  return overLimit ? storeList(entries) : [...entries]
}

setWaitingEntryIdReader(() => new Set(loadList().map((entry) => entry.id)))

export function isStillWaiting(id: string): boolean {
  return loadList().some((entry) => entry.id === id)
}

function copyThatFitsTheList(entry: WaitingEntry): WaitingEntry | undefined {
  try {
    const serialised = JSON.stringify(entry)
    if (serialised.length + 2 > MAX_LIST_CHARACTERS) return undefined
    return JSON.parse(serialised) as WaitingEntry
  } catch {
    return undefined
  }
}

/**
 * Saves a copy of the entry before the next line runs. An entry that cannot be written as
 * JSON, or is larger than the whole list may be, is not saved, and the result is `false`.
 */
export function keepWaiting(entry: WaitingEntry): boolean {
  const copy = copyThatFitsTheList(entry)
  if (copy) storeList([...loadList(), copy])
  return !!copy
}

export function removeWaitingEntry(id: string): void {
  const entries = loadList()
  const removed = entries.find((entry) => entry.id === id)
  if (!removed) return
  storeList(entries.filter((entry) => entry !== removed))
  deleteFilesOf(removed)
}

function dropRefusedEntry(id: string, answer: string): void {
  if (!isStillWaiting(id)) return
  removeWaitingEntry(id)
  countDroppedEntry('refused', answer)
}

function changeWaitingEntry(id: string, change: (entry: WaitingEntry) => WaitingEntry): void {
  const entries = loadList()
  if (entries.some((entry) => entry.id === id)) storeList(entries.map((entry) => (entry.id === id ? change(entry) : entry)))
}

function waitLonger(id: string, failedAt: number, answer: string): void {
  changeWaitingEntry(id, (entry) => {
    const failedSends = (entry.failedSends ?? 0) + 1
    return { ...entry, failedSends, nextSendAt: failedAt + waitAfter(failedSends), lastAnswer: answer }
  })
}

/** Deletes an entry's files and has it sent without them from now on, naming them. */
export function leaveOutWaitingFiles(id: string, attachmentsFailed: string): void {
  changeWaitingEntry(id, ({ attachmentNames, ...entry }) => ({
    ...entry,
    payload: { ...entry.payload, labels: { ...entry.payload.labels, attachmentsFailed } },
  }))
  deleteWaitingAttachments(id)
}

/** For a start of the app and a connection that is back: no entry waits any longer. */
export function makeEveryEntryDue(): void {
  const entries = loadList()
  if (entries.some((entry) => entry.nextSendAt)) storeList(entries.map(({ nextSendAt, ...entry }) => entry))
}

function moveToBack(id: string): void {
  const entries = loadList()
  const moved = entries.find((entry) => entry.id === id)
  if (moved) storeList([...entries.filter((entry) => entry !== moved), moved])
}

/**
 * Runs one send of a saved entry and keeps `sendWaitingEntriesOneAtATime` away from it while it
 * runs. A sent entry is removed, a refused one is removed and counted, and any other waits.
 * One that was dropped from the list while this ran is counted only if it was not sent.
 * `send` must not reject.
 */
export async function sendThenStopWaiting(id: string, send: () => Promise<SendResult>): Promise<SendResult> {
  idsBeingSent.add(id)
  try {
    const startedAt = Date.now()
    const result = await send()
    if (result === 'sent') removeWaitingEntry(id)
    else if (result.refused) dropRefusedEntry(id, result.answer)
    else waitLonger(id, startedAt, result.answer)
    const reasonItWasDropped = droppedWhileBeingSent.get(id)
    if (reasonItWasDropped && result !== 'sent') countDroppedEntry(result.refused ? 'refused' : reasonItWasDropped, result.answer)
    return result
  } finally {
    idsBeingSent.delete(id)
    droppedWhileBeingSent.delete(id)
  }
}

/**
 * Sends the entries that are due, in list order. The first that fails ends the pass and goes to
 * the back; a refused one is dropped and the pass goes on. A call while a pass is running does
 * nothing.
 */
export async function sendWaitingEntriesOneAtATime(
  send: (entry: WaitingEntry) => Promise<SendResult>,
  afterEachSent: () => Promise<void>,
): Promise<void> {
  if (runningPass) return
  const pass = Symbol()
  runningPass = pass
  try {
    for (const { id } of readWaitingEntries()) {
      if (runningPass !== pass) return
      const entry = readWaitingEntries().find((waiting) => waiting.id === id)
      if (!entry || idsBeingSent.has(id) || !isDue(entry, Date.now())) continue
      const result = await sendThenStopWaiting(id, () => send(entry))
      if (result === 'sent') await afterEachSent()
      else if (!result.refused) {
        moveToBack(id)
        return
      }
    }
  } finally {
    if (runningPass === pass) runningPass = undefined
  }
}

/** Empties the list and deletes its files, including the in-memory list used where `localStorage` fails. */
export function clearWaitingEntries(): void {
  for (const entry of loadList()) deleteFilesOf(entry)
  closeAttachmentDatabase()
  listWhenLocalStorageFails = undefined
  idsBeingSent.clear()
  droppedWhileBeingSent.clear()
  runningPass = undefined
  try {
    localStorage.removeItem(STORAGE_KEY)
  } catch {
    return
  }
}
