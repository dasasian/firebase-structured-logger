const DATABASE_NAME = 'fsl_waiting_attachments'
const STORE_NAME = 'attachments'
const LONGEST_WAIT_FOR_STORED_FILES_MS = 5_000

let database: Promise<IDBDatabase> | undefined
let readIdsOfEntriesStillWaiting: () => Set<string> = () => new Set()

/**
 * The waiting list says which ids still have an entry; files stored under any other id are
 * deleted. A second call replaces the reader.
 */
export function setWaitingEntryIdReader(reader: () => Set<string>): void {
  readIdsOfEntriesStillWaiting = reader
}

function deleteFilesWhoseEntryIsGone(opened: IDBDatabase): void {
  try {
    const store = opened.transaction(STORE_NAME, 'readwrite').objectStore(STORE_NAME)
    const request = store.getAllKeys()
    request.onsuccess = () => {
      const waiting = readIdsOfEntriesStillWaiting()
      for (const key of request.result) {
        if (!waiting.has(String(key))) store.delete(key)
      }
    }
  } catch {
    database = undefined
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (database) return database
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, 1)
    request.onupgradeneeded = () => void request.result.createObjectStore(STORE_NAME)
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const opened = request.result
      opened.onversionchange = () => {
        opened.close()
        database = undefined
      }
      deleteFilesWhoseEntryIsGone(opened)
      resolve(opened)
    }
  })
  opening.catch(() => {
    database = undefined
  })
  database = opening
  return opening
}

function runOnStore<T>(mode: IDBTransactionMode, use: (store: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  return openDatabase()
    .then(
      (opened) =>
        new Promise<T>((resolve, reject) => {
          const transaction = opened.transaction(STORE_NAME, mode)
          const request = use(transaction.objectStore(STORE_NAME))
          transaction.oncomplete = () => resolve(request.result)
          transaction.onabort = () => reject(transaction.error)
        }),
    )
    .catch(() => undefined)
}

/** Stores one entry's files, in the background. Never throws; where IndexedDB fails they are not stored. */
export function keepWaitingAttachments(entryId: string, files: Record<string, string>): void {
  void runOnStore('readwrite', (store) => store.put(files, entryId))
}

/** Deletes one entry's files, after any store or delete asked for before it. Never throws. */
export function deleteWaitingAttachments(entryId: string): void {
  void runOnStore('readwrite', (store) => store.delete(entryId))
}

/** One entry's stored files, or `undefined` when they are gone or IndexedDB fails or does not answer in 5 seconds. */
export function readWaitingAttachments(entryId: string): Promise<Record<string, string> | undefined> {
  return new Promise((resolve) => {
    const giveUp = setTimeout(() => resolve(undefined), LONGEST_WAIT_FOR_STORED_FILES_MS)
    void runOnStore<Record<string, string> | undefined>('readonly', (store) => store.get(entryId)).then((files) => {
      clearTimeout(giveUp)
      resolve(files)
    })
  })
}

/**
 * For the start of a visit. Deletes files whose entry is gone, and creates no database where
 * an app has never stored a file. A browser with no `indexedDB.databases()` does this when
 * the database is first opened instead.
 */
export async function deleteAttachmentsLeftBehind(): Promise<void> {
  try {
    const existing = await indexedDB.databases()
    if (!existing.some((found) => found.name === DATABASE_NAME)) return
    if (database) deleteFilesWhoseEntryIsGone(await database)
    else await openDatabase()
  } catch {
    return
  }
}

/** For `resetSession()`: the next use opens the database again. */
export function closeAttachmentDatabase(): void {
  void database?.then(
    (opened) => opened.close(),
    () => undefined,
  )
  database = undefined
}
