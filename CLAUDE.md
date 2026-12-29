# CLAUDE.md — working conventions for this repo

## What this is

Structured logging for Firebase apps — a client logger (`/client`), a Cloud Functions
logger (`/functions`), and the `fsl` CLI (`/tools`). Published as
`@dasasian/firebase-structured-logger` — an npm library, **not** an MCP server, so there is
no MCP registry step.

## Build / test

The npm package is in `typescript/`. Run every `npm` command there, and read the paths in
this file to the package's own files (`src/`, `tests/`, `smoke/`, `scripts/`, `skills/`,
`package.json`, `tsconfig*.json`, `CAPABILITIES.md`) from that folder. `README.md`,
`CHANGELOG.md`, `LICENSE` and `assets/` are at the repo root.

`npm run build` (tsc) · `npm run typecheck` · `npm test`.

The Go module is in `go/`, with its design in `go/CLAUDE.md`. Run `go test -race ./...` there; it
needs no cloud, no Node and no network. `npm test` needs no Go.

The Swift package is `Package.swift` at the repo root, with its code under `swift/`.
`swift test` runs its logic tests on the Mac, in seconds. `swift/test.sh`, from anywhere, runs those,
then the few that need an iOS simulator, and holds its public names against
`swift/public-names.txt`; `swift/test.sh all` runs every test on the simulator, before a release. It
needs a Mac with Xcode, and `npm test` does not.

The Android library is the Gradle project in `kotlin/`, with its design in `kotlin/CLAUDE.md`. It needs a JDK and
the Android SDK (`JAVA_HOME`, `ANDROID_HOME`), and `npm test` needs neither. `./gradlew testDebugUnitTest` runs
its logic tests and the shared cases on the Mac, `./gradlew connectedDebugAndroidTest` what only Android has, on
the emulator or phone that is connected, and `./gradlew assembleRelease` builds the libraries. The Gradle
plugin that uploads R8's maps is a build of its own, `kotlin/firebase-structured-logger-gradle-plugin/`, with
its tests under `../gradlew test` there.

**TypeScript 6, not 7, on purpose.** Both were tried against this repo: the emitted `.js`
is byte-identical across 5.9, 6.0 and 7.0, and 7 changes only quote style in one `.d.ts`.
6 is chosen because 7.0 has no programmatic compiler API until 7.1, and tools this
package may want (typedoc, typescript-eslint) need it. Both builds use `module`/
`moduleResolution: node16` — TS 7 removed `Node` (node10) — so moving to 7 later is a
version bump. Dependabot ignores TypeScript majors for that reason.

`typecheck` runs **two** configs. `tsconfig.json` is the build — CommonJS, `rootDir ./src`,
and it covers `src/` only. `tsconfig.check.json` covers `tests/` and `smoke/` as well, with
ESM settings and `noEmit`, because `smoke/run.ts` uses `import.meta` and CommonJS rejects it
(TS1470). Neither file was type-checked at all until #38, which is how
`entry.metadata.errorGroups` — a field the Logging client does not surface — reached a live
smoke run and reported, wrongly, that Cloud Error Reporting had grouped nothing.

`.gitignore` ignores `*.json` (Firebase credentials) and lists the exceptions. A new JSON
config needs its own `!` line, or `git add -A` skips it silently and it only exists on
your machine — `tsconfig.check.json` did exactly that, and CI failed with TS5058.

That only works while the harness stays typed. `smoke/run.ts` has no `any` in it on purpose:
`any` is what let that bug through, so re-introducing one silently disarms the check for the
file that most needs it.

`tsc` does not remove output for sources you deleted, so `dist/` keeps stale files and
`npm pack` will happily ship them — `packDeploy.js` was still in the 0.4.0 tarball after
its source was removed. `prepublishOnly` runs `clean && build` for that reason. Check
`npm pack --dry-run` after deleting any source file.

`.nvmrc` pins **22** for local work — `nvm use` picks it up in this directory. Keep the
installed 22 current (`nvm install 22`): jsdom 31, a test dependency, needs 22.22.2 or
later. Node 20 fails in ways that look like code problems: `firebase-functions` pulls in
`jwks-rsa` → `jose` 6, which is ESM-only, so `firebase deploy` dies during codebase
analysis with `ERR_REQUIRE_ESM` and a plain `require()` of the built `/functions` entry
point does the same.

**Node 22 is the supported floor, and CI runs 22 and 24.** `engines` says `>=22`;
`firebase-admin` 14 and `@google-cloud/storage` 8 both require it; 24 is the current LTS.
Node 20 was dropped at 1.0 — it reached end of life on 2026-04-30 and gets no security
fixes. If you change the matrix, update the required status checks on `main` too
(`build (22)`, `build (24)` today), or PRs wait forever on a check that never runs.

`npm test` runs the `tests/*.ts` tsx suites through `tests/run.ts`, four at once, each in a
process of its own, and prints each suite's output whole when it ends. The last lines are the
totals and the suites that failed. A suite fails the run when a check fails, when it exits with
an error, prints no `Results:` line, or runs past 120 seconds. Keep them green.

A new suite gets a line in `SUITES` in `tests/run.ts`, with `emulator` when it needs
`FUNCTIONS_EMULATOR`; a helper goes in `NOT_SUITES`. A file in `tests/` that is in neither fails
the run. Suites run beside each other, so a suite writes to a temporary folder or to a folder
that carries its own name. One that writes `sourcemaps/` in its working folder is marked
`ownFolder`, and two that build `dist/` are marked `buildsDist` and take turns. A suite starts a
TypeScript child with `runTypeScript` from `tests/typeScriptProcess.ts`: `npx tsx` costs a few
times as much per child.

While building, run the suites of what you change (`npx tsx tests/<name>.ts`, with
`FUNCTIONS_EMULATOR=true` where `tests/run.ts` says `emulator`). Before a merge, run everything
once. Repeat a test many times only when it is new and depends on time.

Most functions-side suites — `errorPayload`, `requestLogger`, `handler`, `symbolication` —
run under `FUNCTIONS_EMULATOR=true` (set in `tests/run.ts`) so they exercise
emulator mode without live credentials, writing to a throwaway `dev.jsonl`.

**`productionOutput` and `handlerSymbolication` deliberately run with that flag UNSET.** `writeLog` has two branches
that emit structurally different entries — emulator nests `jsonPayload`, production spreads
it to top level — and for a long time only the emulator branch was tested. It captures
**stdout and stderr** (firebase-functions routes ERROR to `console.error`, so a stdout-only
capture misses every error entry) and asserts the exact bytes Cloud Logging ingests. Change
the emitted shape and this is the suite that should stop you.

`handlerSymbolication` drives `createClientLogHandler` end to end — minified stack in,
source location out. It needs no cloud: `getSourceMap` checks the embedded map before
falling through to Storage, so maps written to `sourcemaps/current/` satisfy the whole
path. `FUNCTIONS_EMULATOR` is an environment **variable**, not a process — nothing has to
be started. It uses `app-HANDLER1.js` and friends because `symbolication` writes maps too:
`npm test` gives each its own folder, but run alone from `typescript/` they use the same
`sourcemaps/current/`, where a shared fixture name would let one suite's map silently satisfy
the other's lookup.

`storageChain` also runs with the flag unset. `firebase-admin` is an optional peer, so
Storage resolves down a chain (firebase-admin, when set up → a named bucket via
`@google-cloud/storage` → the `storageBucket` of `FIREBASE_CONFIG` → none); the suite stages "not installed" with a `Module._load` hook, because the package
is always present in this repo. `STORAGE_EMULATOR_HOST` points at a fake Storage on a local
port in it, which records where each file went, and at a closed local port in
`productionOutput`, so no attachment upload can reach real Storage with this machine's
credentials.

`entrySize` runs with the flag unset too — the 90 KiB shrink-and-warn path lives entirely
in `writeLog`'s production branch; the local file has no line-length ceiling, so there is
nothing there to test. It reuses `storageChain`'s
`Module._load` hook for the "no Storage at all" case, and `productionOutput`'s closed-port
`STORAGE_EMULATOR_HOST` so the overflow upload fails fast instead of reaching real Storage.
One case needs the failure itself — it asserts the failed upload names the overflow
object — and that warning arrives from the upload's own `.catch`, asynchronously, after
`writeLog` has already returned; the test has to keep its `console.warn` stub in place
across a flush, not just the synchronous call, or the warning fires after the stub is
gone and the assertion sees nothing.

**`npm run smoke:install`** is the check nothing in `npm test` can do: it builds, packs,
installs the tarball into an empty temp directory with no optional peers, and sends one
ERROR through `createHttpLogHandler` from CommonJS and ESM. It needs the npm registry and
nothing else. Run it before a release — it is how the `firebase-admin` import in
`sourceMapCache.ts` was found, after a require hook that blocked only `firebase-functions`
had passed.

**`npm run smoke:local`** plays the live test's clients and checks against servers on this machine, and
reads the clients' feedback back from a local log file after restarts, in about a minute, with no cloud. Run it before the merge of a change to `smoke/`, `swift/live/`, `kotlin/live/` or
`go/smoke/`: no other test runs those programs.

Support modules, not suites themselves, besides `typeScriptProcess` above:

- `tests/testHelpers.ts` — `assert`, `reportResults`, `readLastEntry(dir)`, `clearLog(dir)`,
  `makeRequest(payload)`, `until(isSo)` for a write that ends when it ends, not after a set time.
  Every suite uses these; don't re-roll them per file.
- `tests/fakeBucket.ts` — Storage on a local port for saving and reading maps; `vitePlugin` builds
  a small app with each Vite major against it, each build in a process (`viteBuildProcess`) with an empty
  home and no metadata server, so no build can find the machine's sign-in.
- `tests/browserStubs.ts` — in-memory `sessionStorage`, a fake `window` with
  `dispatchWindowEvent`/`listenerCount`, a stub `navigator`, and `withFrozenTime`.
  **Import it before the module under test** — `rateLimiter` reads `window` and
  `client/logger` reads `navigator` at module load, so a later stub is too late.
- `tests/logsHelpers.ts` — `runFsl(argv, { cwd, cloud, gcloudOutput, env })` runs `fsl logs`
  against a fake transport and returns stdout, stderr, the exit code and every request the
  transport saw; `cloudEntry()` builds a `gcloud logging read --format json` element.
  The fake project id and bucket are sentinels the suites assert never appear in output.

`receiver` drives `createHttpLogHandler` over real sockets, with `FUNCTIONS_EMULATOR` unset: behind
each framework shape, a dropped connection, a wrong length, the size limit. What every receiver in
every language must do is not there but in `server-cases/receiver/`, which `serverCases` plays.
`receivedAsBefore` holds the exact bytes that entries of fsl's own clients gave before the receiver
read them part by part (`tests/fixtures/receivedAsBefore/`); a change there changes what an app's
searches see, and `--record` writes it anew.

`savesAreWaitedFor` holds the rule in "A request ends after its files are saved", with a Storage whose
saves end when the test says. It runs with `FUNCTIONS_EMULATOR` unset, where the full copy is saved.

`labelKeys` drives the client and functions loggers through every scenario that emits a
label and fails on a key `BaseLabels` does not declare. `BaseLabels` is what `fsl logs`
validates `--where labels.<key>` against and what the shipped `.d.ts` tells an agent fsl
writes, so a new label gets a field and a one-line comment there in the same change.
`logsLocal` runs with `FUNCTIONS_EMULATOR=true` because the emulator's default severity floor
is DEBUG and it writes an INFO entry; it reads files the logger really wrote.

`localLogFile` is the suite for the rule in "The backend writes the local log file in
development only". The logger reads `FUNCTIONS_EMULATOR`, `K_SERVICE` and `NODE_ENV` when its
module loads, so each case starts `localLogFileApp` as a child process with the environment
under test and compares the file and the printed bytes. It strips those three variables from
the parent's environment first, so it passes under any `NODE_ENV`.

`errorPayload` is the parity suite: the client and functions loggers must build an identical
`ErrorPayload`. They share `src/shared/error.ts` now, but they drifted once before.

`payloadCases` plays the shared cases in `payload-cases/` (its README is the format) through
the client logger's public API, each case in a process of its own, because the logger reads
the page and starts its timers when it loads, and a `restart` step is a new process over the
same `localStorage`. The cases hold fsl's default limits, so changing a default changes
cases, and that is a change of behaviour in every language. A new payload field fails the
suite until a case can hold it; a label that only one platform sends goes in the named list
in `tests/payloadCaseFormat.ts` and in the README.

`serverCases` plays `server-cases/` (its README is the format) through the server logger's public
API and reads what was written to stdout and stderr.

## Module-scoped state — the rule

Two bugs came from the same mistake, so it is worth stating plainly:

> **A config value stored in module scope must not be accepted as a per-call or
> per-instance parameter.**

`new Logger({ rateLimitOptions })` and `createClientLogHandler({ bucketName })`
both *looked* scoped to the thing being constructed. Neither was — a second call
silently changed the first caller's behaviour, with no error. The parameter
position was the lie, not the global state.

Two honest resolutions when you hit this: make it global in the API too (a
separate `configureX()` the caller invokes once), or make it genuinely
per-instance.

What is legitimately module-scoped here, and why:

| State | Why global is correct |
|---|---|
| breadcrumbs, current screen, active activity | one user, one session, one path |
| the client `Logger` singleton | see below |
| the last connection and visibility state | one tab on one device |
| source-map and TraceMap caches | pure caches, keyed by content |
| `AsyncLocalStorage` in `requestLogger` | per-request by design, not global |
| the set of errors a backend logger has written | a `WeakSet` keyed by the error object itself: no config, no size, gone with the error |

**The waiting entries live in `localStorage`, and that is shared across tabs.** The budget
and duplicate counts are per tab (`sessionStorage`), but an entry that was not sent has to
survive the tab closing, so it goes where every tab of the origin can see it ("An entry
waits in the browser until it is sent", below). Anything added there needs the same
treatment: an id, an owner, a size cap and an expiry.

**Where browser storage fails, the limiter keeps the same state in memory.** A page can
have no `sessionStorage` or `localStorage`, or have one that throws: a private window, a
sandboxed iframe, blocked site data, a full quota, and Node, where an app's tests run with
no DOM. The limiter read a fresh state on each call there, so it counted nothing: twenty
of the same error sent twenty entries, and a test saw a stream no browser sends. So from
the first read or write that fails, that store's state (the budget and duplicate counts,
or the waiting entries) lives in a module variable for the rest of the page load. A reload
loses it, which is far less than no limit. There is no option and no warning: the app has
nothing to change.

**fsl sends repeat summaries itself, and the logger has no method for it.** The counts of a
tab become summaries when the tab goes hidden or their hour is up, and each summary is then
an entry like any other: written once, sent, and kept until it is sent. A public method
would read as the way to send them, and an app has nothing to call. `tests/publicApi.ts`
pins the client logger's public members, so a method that becomes public by accident fails
the typecheck. A test sends summaries the way a browser does: `setVisibility('hidden')`.

**The client logger is a session singleton.** `Logger` is exported as a *type
only* — annotate with `Logger<AppLabels>`, construct via `initLogger()`. A
second instance would silently share breadcrumbs, screen, activity and the
rate-limit budget while looking independent. The functions side is the opposite
and correctly so: requests are concurrent, so each gets its own writer via
`AsyncLocalStorage`.

`tests/publicApi.ts` pins the exported names of each entry point.
`tests/configureTwice.ts` asserts the second-call semantics of every
`configureX`/`init`. **A new configure/init function needs a case in that
file** — its absence is what let both bugs ship.

## An entry waits in the browser until it is sent

A send can fail: the user is offline, the tab closes, the log function refuses. So the
client logger saves every entry before it sends it, and removes it only when the send has
succeeded. What is left is sent later, in the same visit or the next. This holds for every
entry that passed the severity floor and the rate limiter: errors, warnings, feedback,
repeat summaries, and `info` and `debug` where the floor lets them through.

A checkout error at 10:02, with the user offline; the tab closes at 10:03; the user is back
at 18:40. The entry goes out then, stamped 10:02, with the trail, the labels and the release
of 10:02.

**Two stores, because they fail differently.** The entry is in `localStorage`, which writes
before the next line runs, so an entry is never lost to a tab that closes. Its attachments
are in IndexedDB, under the entry's id: `localStorage` holds about 5 MB for the whole
origin, and one screenshot can fill it. IndexedDB writes in the background, so an attachment
can be lost where its entry is not. An entry sent without one names it in
`attachmentsFailed`. An entry with no attachment never opens IndexedDB.

**The save never holds up the send.** The send starts as soon as the entry is in
`localStorage`, and never waits for IndexedDB. A browser with a broken IndexedDB logs as if
there were none.

**An entry is written once.** Its labels, trail, release and time are those of the moment it
was written, and a later send reads none of them again. So an entry written before a sign-out
keeps the user it was written for, and the limiter, which let it through once, does not judge
it again or spend budget on it.

**Every entry has a `clientEntryId`**, made when it is written and the same on every attempt.
A send can arrive and its answer be lost, and two open tabs can send the same waiting entry;
both are accepted, and the id shows them. `logId` cannot do this: the server makes a new one
on each arrival. "Client" is every frontend, the native ones included.

**An entry sent from the waiting list says so.** It carries `sentLate: "true"`, which means
"arrived later than it was written", in the same visit or a later one, and its `timestamp`,
the time it was written; a repeat summary's is its `lastSeen`, late or not. The server keeps
a client's time only for those two, and only from 8 days back to 5 minutes ahead. A first
attempt sends no time and gets the server's: a user's clock can be wrong, and there it would
buy nothing.

**When the waiting entries go.** After `initLogger`, on the minute timer, when the browser says
that the connection is back (its `online` event) and the tab is visible, and when the tab
goes hidden. They go one at a time, and a pass stops at the first that fails, so a user who
is offline makes one request a minute and not fifty. The one that failed goes to the back, so it
cannot hold up the rest.

**An entry that failed waits longer each time**: 1, 2, 4, 8, 16 and 32 minutes, and then an hour. A server
that is in trouble is not asked by every open app each minute, and feedback with 7 MB of files is not
uploaded sixty times an hour. The wait belongs to the entry and is saved with it, so one bad entry slows no
other. A start of the app and a connection that is back end every wait, because something may have changed; the
count of failures stays, so the next wait is the next in the row. A wait that is longer than its own length
from now means that the device's clock was set back, and the entry is due. A timer can tick a moment early,
so an entry with less than a second left is due.

**A refused entry is dropped at once.** Offline, a server that is down and a sign-in that has expired can
pass, and an entry the server will never take cannot. `httpsLogFunction` knows it by the answer 400, and a
callable by its `invalid-argument`. An app's own `logFunction` says it by throwing `EntryRefused`, since only
the app knows what its server's answers mean. 401, 403, 404 and every 5xx are no refusal: a new token, a
deploy or a corrected address can cure them, and the entry goes on waiting. A refusal does not end a pass:
the server answered, and the entry is gone. `EntryRefused` is known by its name and not by `instanceof`,
because a bundle can hold two copies of the package.

So a receiver answers 400 only when the entry itself is at fault. A body that did not arrive whole is 408, and
one that something mounted before the handler has read is 500: a second try or a deploy cures those.

**One that is too large goes once more without its files.** The files are what makes an entry large, and a
person's words must not be lost with them. The answer is 413, or `EntryRefused` with `tooLarge`. The files are
then named in `attachmentsFailed`, and only a second refusal drops the entry. A callable's 413 is
`functions/unknown` with a message that ends in `[413]`, and only when the browser can read the answer: one
with no CORS headers is `functions/internal`, the same as being offline, and on iOS every 413 is `internal`.
That entry waits until it is 7 days old. fsl's own limit on attachments is what keeps it from being sent.

**What was dropped is reported in one entry.** An entry can be refused, pass its 7 days, or be the oldest when
the room is full, and nobody would know. So the client counts them by reason, with the last answer of the
server, and after the next send that succeeds it writes one `WARNING`, `fsl dropped 3 entries`, with the
counts and that answer in its body. It says nothing of what the entries held: the content can be what the server refused. The
counts are saved until the report is sent. A report that is refused is dropped and not counted, or it would
report itself for ever. With a wrong address nothing arrives, the report neither, so the first drop is also one
warning in the console.

**The report's fields** are `jsonPayload.droppedEntries`, with `refused`, `expired` and `noRoom`, and
`jsonPayload.lastAnswer`, the last answer that a dropped entry itself got: a status, a code or the name of an
error, never a message, and at most 100 characters. It carries the labels of the moment and no trail, is no
waiting entry, and goes again after the next success when it fails. A floor above `WARNING` keeps no counts.
An entry is counted by the tab that takes it out of the list, so once; one that was dropped while it was
being sent is counted only if that send failed. One tab sends the report at a time; one that never finished
is taken over after 5 minutes. A repeat summary that is dropped counts as one entry.

The `online` event is there because the minute after a reconnect is when a person closes the
tab. It is a hint that a send can work now and no proof, so it starts the same pass as the timer:
if the first send fails, the pass ends and nothing is lost. Every tab of the origin gets the
event at the same moment and they share the list, so if each one sent, two tabs would send every
entry twice. So a hidden tab does nothing on the event: the visible one sends for all of them, and
with none visible the timer does. Two windows side by side can still both send, and
`clientEntryId` shows it.

**The limits are fixed: 50 entries, 1 MB in all, 7 days.** Past the first two the oldest is
dropped; past the third an entry is deleted, not sent; each is counted in the report. The megabyte is for the app: the 5 MB
are its own too, and a logger must not fill them. Seven days is inside the eight the server
accepts. An attachment is deleted with its entry, and one whose entry is gone is deleted at
the next start. There is no option: `maxPendingSummaries` and `summaryMaxAgeDays`, from when
only summaries waited, are deprecated and until 2.0 set the limits of the whole list.
Summaries that an earlier version left under its own key are taken into the list once.

**Attachments too large for the app's server are left out, and the entry goes without them.** A
server refuses a request over its limit every time, so an entry with a 40 MB recording would be
tried for 7 days and then deleted, and the person's words with it. `maxAttachmentBytes` in
`initLogger` is the most that the attachments of one entry may hold together, counted before
base64. The default is 7 MB, which is under 10 MB when it is encoded, the smallest limit a Google
function has. Only the app knows what its server takes, so it can change it. They are taken in the
order given, on iOS in the order of their names, since a dictionary has none; one that does not fit is named in `attachmentsFailed`, with one warning, and a smaller
one after it still goes. It is decided when the entry is written.

**A repeat summary describes its own error, not the moment it is written.** It is written when
the tab goes hidden or the hour is up, and by then the user can be on another page. So it
carries the `screen`, `route` and `path` of the last repeat it counts, no `view` and no trail,
and the labels given to `setUser` only while that user is still the one signed in. Read at
that later moment instead, a Checkout error's summary said `route: /home`.

The backend logger has none of this. It writes to its process's own output, and there is no
send that can fail.

## `httpsLogFunction` sends to a receiver that is no Firebase function

`httpsCallable` is a ready-made `logFunction` for a Firebase function. For a Go server, or a Node server
of one's own, `httpsLogFunction(url, token)` is the same: one line, on the web and on iOS. Left to the
app, the part it forgets is that `fetch` does not fail when the server refuses, and a refused entry then
counts as sent and is deleted.

The long form takes `{ token, headers }`. `headers` is for what `httpsCallable` adds by itself or a
gateway asks for, such as App Check's `X-Firebase-AppCheck`. Both are functions and are asked for each
send, because both kinds of token expire. No token means no `Authorization` header, and the server
decides. When one of them fails, the send failed: an entry never goes without what the app asked for.
fsl loads no Firebase for this, so any sign-in works.

**Only a success is a success.** 400 and 413 are a refusal (above). Any other answer outside 200 to 299 fails, and so does a redirect: followed, a
redirected POST can become a GET of some page that answers 200, and the entry is lost.

**A server that never answers fails too**, because entries wait for the one before them. On the web that
is after 2 minutes, long enough for 7 MB of files on a slow line. On iOS it is after a minute in which
nothing moved.

A send that is under way when the tab closes is not saved by a special mode: the entry is still in the
browser and goes at the next visit.

The address in every example is `/fsl-client-logs`. It is only an example; `/log` said too little and
can be a route of the app.

It is in `/client` and not an entry point of its own, because every app needs a `logFunction`.

## What a receiver does with an entry

The receiver is the server's half: `createHttpLogHandler`, `createClientLogFunction`, and Go's
`NewHTTPLogHandler`. An entry comes from an app that can be old, changed by its developer, or not ours at
all, so every receiver follows the same rules.

**It reads the request itself.** A request whose body nobody has parsed is read by the handler, up to 10 MB,
as JSON whatever its `Content-Type`. A body that a framework has parsed is used as it is; a text or a
`Buffer`, as a Firebase `onRequest` leaves a `text/plain` body, is read as JSON. A longer body is answered
413 and the rest thrown away, with the connection left open: closed while the client is still sending, the
client gets a broken pipe and not the answer. So a server that
only receives logs needs no framework. Left to the app, it went wrong in two ways that look like nothing:
`express.json()` skips a `fetch` with no `Content-Type`, and refuses more than 100 KB, a small screenshot.
`authorize` is asked before the body is read, so a stranger cannot fill the memory.

**An app can add anything, and replace nothing.** A field that fsl does not know is written to the line as it
came. A name that fsl or Google gives a meaning cannot come from an entry's `jsonPayload`: `severity`,
`message`, `time`, `timestamp`, `timestampSeconds`, `timestampNanos`, `httpRequest`, `serviceContext`,
`stack_trace`, `@type`, `eventTime`, `ignoredFields`, and all that begins with `logging.googleapis.com/`. It
was possible: an entry marked `WARNING` was written as `EMERGENCY`, with another message.

**A damaged part costs that part and not the entry.** A step that is no object, labels or an error that are
none, a stack or a label that is no text (a number or a boolean is written as text), a part nested more than
1000 deep, which cannot be written at all: each is left out and the rest is written. An error there would make the
client send the same entry again for seven days. Only an entry whose message is missing or no text, or whose
severity is unknown, is refused.

**An empty message is no reason to refuse.** `throw new TypeError()` has one, and refused it was sent for seven
days and lost. The line's message is then the name of the error, `TypeError`; with no error, the label
`errorType`; with neither, `(no message)`. The receiver does it and not the client, because old versions of an
app go on sending.

**What was left out is on the entry.** The label `ignoredFields` names it, `breadcrumbs,severity`, so a
search finds it with the app, the release and the screen that sent it. The values are in the body, under
`ignoredFields`, because they can be worth something to the developer. They go first when a line is too
long, and the full copy has them. There is no warning on the server: a sender of rubbish would fill the
log with it.

**It makes an iOS call stack readable, and keeps the addresses.** `error.nativeStack` stays as it came, and
`error.readableStack` beside it has the same lines with function, file and line, one for each level of
inlining. A line with no map stays an address. In a crash's `error.stack`, the place becomes the first
readable line of the app's own code, which is what groups it. A line that is no `pc` is looked up one byte
earlier. The pieces are read at the same time, and one that is missing or damaged costs its own lines.
`readableStack` is fsl's own: one that an entry brings is left out and named in `ignoredFields`. On a line too
long it is the first of the texts to be cut, and the full copy has it whole.

**Which lines of an iOS stack are read.** A line is `<binary> <UUID> 0x<offset>`, with ` pc` for the
instruction itself. A binary's name of more than 255 characters is no line. The UUID is checked and written in capitals in the object's name,
`sourcemaps/<UUID>/<n>.map`. An offset of 2 GB or more is none, and only the first 200 lines are read, since a
client sends 100 and each line can ask Storage for a file. A line of `dyld` or of a `.dylib` is never read:
the App Store takes no dylib of an app's own, so it is Apple's (a debug build's `.debug.dylib` is the app's).
Apple's frameworks have no maps either, and each server asks for one at most once in 10 minutes. A map
is read only when its `x_fsl` is 1, and another number is said once for the build.

**A line of `readableStack` is `MyApp  Checkout.applyDiscount(_:) (MyApp/Checkout.swift:42)`**, one for each
level, the innermost first, with the binary in front of each. A place that the compiler made up has no line,
`(<compiler-generated>)`.

**The app's own code is told by its path.** The upload step writes a path from the folder of the app's
repository, or of its project where there is none, and of a file outside it the name only. So a place is the
app's own when its path has a folder and is not under `Pods`, `Carthage` or a package's `checkouts`, which can
lie inside the project. Swift's library copied into the app, and a package from elsewhere, have no folder. A
file at the top is written `./App.swift`, so it has one. `main` is passed over: a crash in Apple's code on the
main thread reaches it at the bottom of its stack, and would put many bugs in one group. With no place left, the
address stays.

**The place is written as a logged error's**, the file's name and then the function's,
`CheckoutView.body (MyApp/CheckoutView.swift:12:1)`. The function's name is what `#function` would give:
without type, argument labels, generics and accessor, and for a closure or a `defer` the function that holds
it. A character of a file's name that no type name has becomes `_`. Where the function has no plain name, as
an operator, or where the upload step cut the name, which then ends with `…`, it is `unnamed`. Both loggers are held to one table of names, `go/testdata/buildmaps/names.jsonl`.

**The warning for a missing map is for the app's own build.** For a crash that is the binary its stack names,
and for any other entry the binary of the first line, which is where the entry was logged. It cannot tell one
case: a crash with no line of the app's at all names its first line, and if that is a framework of Apple's,
it is warned about, once.

**It lets a browser send any header.** The answer to `OPTIONS` allows the headers the browser asks for, with
`Vary: Access-Control-Request-Headers`, as the `cors` package and with it every Firebase callable does. A fixed
list blocked `X-Firebase-AppCheck`, and the next app has a header of its own. `*` is not enough: by the
standard it leaves out `Authorization`. It opens nothing, because `authorize` decides and fsl never allows
cookies from another origin. `OPTIONS` carries no token, so a check that an app puts in front of the
handler must let it through.

## The build uploads its maps

A browser's stack, an iPhone's and a release build's of an Android app have one problem: the build
holds positions or short names, and a second file says which code they are. On the web that file is the
source map, on iOS the dSYM, on Android R8's mapping. So there is one design: **the build that makes
the file uploads it to the app's bucket, and the receiver reads it when an entry arrives.** Left to a
separate command, the part that is forgotten is the upload, and nothing says so until a stack is
unreadable.

| | Web | iOS | Android |
|---|---|---|---|
| The app adds | a Vite plugin, `/vite` | one build step in Xcode | a Gradle plugin, `com.dasasian.fsl` |
| Folder in the bucket | `sourcemaps/<releaseId>/` | `sourcemaps/<build UUID>/` | `sourcemaps/<R8's map id>/` |
| File in it | one source map for each bundle | one source map for each 256 KB of code | 256 pieces of R8's mapping |
| Uploaded with | `@google-cloud/storage`, as `fsl upload-sourcemaps` does | `gcloud storage` | `gcloud storage` |

**Android's map is not a source map.** A source map answers for a position in a file, and a line of an
Android stack gives a class, a method and a line: there is no position to look up. So R8's own text is
uploaded, cut by class, with `x_fsl` as the version of the cut. The format, the reader's rules and the
plugin's are in `kotlin/CLAUDE.md`, "Release builds". A release there is an app bundle.

An example: a crash on iOS sends `MyApp <UUID> 0x45dc`. The receiver reads piece 0 of that UUID and
writes `applyDiscount (Checkout.swift:42)`.

**On the web, one release id.** The plugin takes the git commit, or the `VITE_RELEASE_ID` that is
given, and sets it for the app and for the upload, so the two cannot differ. A build with changes that
are not committed gets the commit and the time of the build. It makes maps that the public files do not
point to, uploads them and removes them from the output, with the code of `fsl upload-sourcemaps`, which
stays for every other build tool. Vite is an optional peer that only `/vite` loads.

**The release id must match the maps, not the source.** It is `VITE_RELEASE_ID`, from the environment or
Vite's env files, else the short commit, as the docs have always shown it. A change that is not committed,
an untracked file too, adds the time, and the build's output folder does not count, or an app that does
not ignore `dist/` would be dirty from its second build. With no git the id is `build-<time>`: nobody can
tell its source, but the app and its maps carry the same one. The time is the start of the build's
process, because Vite makes a new plugin for each environment of one app build, and they must agree.

**No map is ever written to the output.** `build.sourcemap` is `'hidden'` for every browser build, whatever
the app set, and each output's own setting too. The maps are taken out of the bundle before it is
written, so an upload that fails, a later plugin that throws and a killed build leave none. A plugin that
builds after the bundle, as one for a service worker does, follows `build.sourcemap` and writes a map with
a comment of its own. So when the build closes, a `.map` beside a script, new or changed since the build
started and not from `public/`, is removed with its comment. A server build (`--ssr`, a server
environment) keeps the app's settings and uploads nothing: the receiver reads a browser's stacks only, and
a server's output is not published. `build --watch` is development, as a dev server is.

**The plugin uploads in a thread.** The Storage library cannot abandon a request, and one that is never
answered keeps `vite build` running for ever. A thread can be ended, so a map that takes more than a
minute costs the upload and not the build. The command has no such limit and calls the same function.

**`CI` set to `false` or `0` is not set**, since some tools read it so.

**Vite has no upper limit in `peerDependencies`**: an optional peer outside its range still stops an
`npm install`. The tests build with every major from 4.

**The plugin puts no copy in the backend.** A copy saves one download for each server that starts, and
costs an order (web build first, backend deploy after), a setting that names the backend's folder, and a
second place where a map can be the wrong one. An app with no bucket has no other place, so
`fsl upload-sourcemaps --embed-sourcemaps` stays, off unless it is asked for.

**On iOS, the UUID that Apple puts in each build.** An entry has carried it since the first release, so
an app that is already installed gets readable stacks when its build's maps are uploaded and the
receiver is new enough. The converter is in `swift/CLAUDE.md`, "A dSYM becomes a source map".

**A release uploads its maps, a check does not, and a release that cannot upload stops.** Only the maps of
a released build are ever read. On iOS a release is an archive, for TestFlight and the App Store alike, and
Xcode says which build is one (`ACTION` is `install`). So only an archive uploads, on any machine.

On the web a build cannot tell. A commit hook runs the same `npm run build` as a deploy from the same laptop,
and it would upload maps at every commit that no stack asks for. The deploy script knows, so it says so:
`FSL_UPLOAD_MAPS=on`. With `CI` set and nothing said, a build counts as a release, because that is where most
are made; a CI job that only checks sets `off`, and the one that forgets fails and is told. Any other build
uploads nothing and says in one line how a release does. It still has the release id and leaves no map in the
output. There is no build that tries to upload, fails and goes on: such a release has stacks nobody can read.

`FSL_UPLOAD_MAPS` is `on` or `off`, and another value stops the build, since a typo would look like a choice.
It and `CI` are read from the environment of the build only and not from Vite's env files, since there they
would make every build a release. A deploy script that forgets it is found by the line in the build's output and by the
receiver's warning (below). `off` holds on iOS too.

**A map that is not found is said once.** The receiver warns with the build and the address in the bucket
where it looked. A wrong bucket and an upload that was forgotten look the same as no fault at all otherwise.

**No map is an answer for a while only.** "Not there" is believed for 10 minutes, so a map that is uploaded
after the first error is used, and a failure (a timeout after 10 seconds, a 5xx, a sign-in, a damaged file)
for 1 minute. Callers that ask at the same moment share one request. A failed request is said again after an
hour for the same map, so a bucket that stays down is heard of and does not fill the log. The list of what
was not fetched and the list of warnings said hold the last 1000 each, by hash, because the keys hold the
sender's words.

**The cache of maps is limited by the memory it takes, not by the size of the files.** A decoded map takes
about 13 times its text in Node and 6 times in Go. So a map is kept parsed, decoded for the stack that
needs it, and the decoded form is dropped with that stack.

**The answers are remembered, one for each line of a stack.** After a bad release many people send the same
crash, and each would decode the same maps again. An answer is where one position of one build was
written: for iOS, one address with every level of inlining. It is kept for each line and not for the whole
stack, because two stacks often share most of their lines, and a stack begins with a message that can
differ each time. A map is read and decoded only when a line of it is new, so a repeated crash needs no
map, also when the map has left the cache. The last 5000 answers are kept, 3 or 4 MB, web and iOS together.
"Not found" is not remembered here, so a map that is uploaded later is not hidden by it. Nor is an answer from
the maps of another release, which stand in only until Storage has the release's own. A key longer than 1024
characters, which only a sender's own release id can make, is not kept. There is no option: a wrong number
costs some milliseconds, and nobody would know a better one.

**fsl deletes no map and sets no rule for it; that is the developer's.** With no rule the files stay, so
doing nothing is safe, and it costs little: 100 versions of a large iOS app are about 300 MB. A map holds
names from the code and no person's data. The docs say two things about a rule. One by age can delete the
map of the version people still use, when an app is not released for that long. And it must name the
`sourcemaps/` folder, since the bucket often holds the app's own files too.

**The sign-in is Google's, and fsl adds no account and no token.** The rule for a key file is the one of
the other tools: named in `GOOGLE_APPLICATION_CREDENTIALS`, it is used and nothing else is. The maps are
not sent through the log receiver, which has access to the bucket already: it would then take files from
outside, behind one more secret.

**Why source maps for iOS.** The standard (ECMA-426) allows a map of compiled code, where the column is
the position in the program, and WebAssembly tools write them. Node reads them with the library that is
here; Go reads a build's map itself, since each of its lines is one level of inlining and its columns are
large. Sentry's SymCache and LLVM's GSYM need less memory, but no library reads either in both
languages, and SymCache's reader takes its newest version only. A map in pieces is small enough: a crash
of an app with 15 MB of code that needs 10 pieces took 42 MB in Node, and the whole map 190 MB. Each map
carries `x_fsl: 1`, the version of this layout, so a later one can differ.

## What a receiver does with an Android stack

A crash of a release build arrives as `at h6.f(r8-map-id-2ee5…:3)` and is written
`at com.shop.Checkout.pay(Checkout.kt:42)`, with each call that R8 put inside another. A class name of an
exception, in the first line or a cause, gets its original name too. The constructors of the thrown exception,
which the map gives back at the top of a trace, are left out, as the runtime leaves them out of any other stack.
Node and Go write the same bytes.

**`stack` is rewritten in place, as a browser's is**, and the original is not kept. An Android stack has no
second field as iOS has: its lines are one stack in the form every reader knows, and Error Reporting groups
by what is written. A line that cannot be read stays as it came, so the id that says which build it is stays
with it.

Everything else is what the receiver does for any stack: the limits of the map cache and of the answers, the
10 seconds, "not there" for 10 minutes, one warning for the build of the first line, and nothing read from
Storage while the local log file is written. The id is 64 hex characters before it is part of a path, and one
entry asks for 200 pieces at most.

## Shared SDKs — one copy in the user's tree

`@google-cloud/storage` is a real dependency, and users almost always have a second
route to it: `firebase-admin` brings it as an optional dependency (13.x → `^7`, 14.5+ →
`^8`). If our range and theirs do not overlap, npm installs two copies. So the range is
`^7.19.0 || ^8.1.0`, wide on purpose, the way `firebase-functions` accepts four majors
of `firebase-admin`: npm reuses whichever copy is already there. Widening a range is
not a breaking change. `npm run smoke:install` installs each major and pushes an
attachment through it, so both keep working rather than merely loading. Keep the
range covering every major a supported `firebase-admin` uses. A major that no `firebase-admin` brings
yet is left out: 9 is, whose types do not fit the `Bucket` of 8 and whose HTTP layer is another one.

## One product in several languages

fsl has clients and receivers in more than one language, in this one repo, and one version
number covers them all: 1.8 on iOS does what 1.8 on the web does. Each language has one
folder, made when its code arrives and not before. `Package.swift` is the exception, at the
top, because Swift finds a package only there. A Swift release is the git tag; there is no
upload. A Kotlin release is an upload to Maven Central, as npm's is to npm; its design is in
`kotlin/CLAUDE.md`.

**The same name for the same thing.** An API, a parameter or a label starts from the web's
name. Another name is right only where the thing itself differs, and then it is the word the
platform uses: iOS sets up with `FSL.configure`, as Firebase does there, and has
`enableCrashReports()` where the web has `setupGlobalErrorHandler()`, because it hears less.
One thing never has two working names.

**When in doubt, work as the web client does.** Where a platform's way is better, it changes
for every platform. An improvement kept to one is how they drift apart.

**fsl gives the tools and keeps their meaning; the app decides what to mark.** Whether a
sheet is a screen or a view is the app's choice. That a screen is a step in the trail and a
view is only a label is fsl's, and is the same everywhere.

**On by default is what sends nothing by itself**: the trail, the rate limiter, the waiting
entries, and `state` steps for the connection lost and back and for the app going out of
sight and returning. An app that uses fsl for feedback alone gains from each of them. What
makes entries of its own, uncaught errors and crash reports, is one call the app makes.

**The payload grows and never shrinks within a major version.** People keep an old app on a
phone for months, so a receiver accepts what every earlier version sent. A field can be
added; none is renamed, removed or given another meaning.

### The shared cases

`payload-cases/` holds the behaviour every client must have, as data: each case is a session,
what happened and when, and every entry that must be sent. Each language has a small runner
that plays the cases through its real logger. A client is released only when it passes all of
them.

A session and not a single entry, because most of what goes wrong needs more than one event:
two paths to one crash are two errors, a sign-out must clear the last person's steps, an
entry written offline goes out later with its own time.

The web client is the reference. A case goes in when the web passes it, or with the change
that makes the web pass it. A case names only what every platform has. What one platform has
alone, `browser` or `deviceModel`, React's errors or MetricKit's, is tested in that
platform's own suite. A runner fails on a step it does not know, and never skips a case.

`server-cases/` is the same for the server loggers: what happened in a call, and every line that must
be written. The Node logger is the reference there.

## Optional peers — never at module load

`firebase`, `firebase-functions`, `firebase-admin` and `vite` are optional peers, and the package
has to load without any of them: the browser half posts anywhere, and
`createHttpLogHandler` runs on Cloud Run or any Node server that may not be Firebase at
all. A top-level import of a peer breaks that for everyone who has not installed it, and
nothing in `npm test` notices on its own, because this repo always has them installed.
That shipped twice in one release cycle (#39): first `firebase-functions`, then
`firebase-admin/storage`, which a check for the first did not cover.

So a peer is loaded lazily, in a **named loader at the top of the file** with a comment
saying why — `loadFirebaseWrite`, `loadFirebaseHttps`, `loadFirebaseAdminStorage` — and
its types come from an `import type` line, which erases. `require` inside the loader, not
`await import`: the call sites are synchronous, and this CommonJS build compiles a
dynamic import to `require` anyway.

Where a peer is missing, say what that costs, once — never fail silently. The Storage
chain in `sourceMapCache.ts` is the worked example.

**A peer that is installed and not set up counts as missing.** `firebase-admin` can be in the tree because
another package brought it, and with no `initializeApp()` it has no Storage to give. A named bucket is then
opened with `@google-cloud/storage`, and with no name one warning says both fixes. It is decided at each
use, since an app can log before it calls `initializeApp()`. Any other error of the peer is reported as it
is: hiding it would hide the app's own mistake.

**With no bucket named and no app set up, fsl reads the default bucket from `FIREBASE_CONFIG`.** Firebase
gives each function its project's settings in that variable, and `initializeApp()` reads them from there too.
`firebase-functions` sets up only an app of its own, so a function that never calls `initializeApp()` had no
Storage: the quick start as written dropped each screenshot and read no source map. fsl opens the bucket with
`@google-cloud/storage` and sets up no app: a default app that fsl made would make the app's own
`initializeApp()` fail. A bucket that is named wins, and so does an app that is set up. Outside Firebase the
variable is not there, and the warning is as before.

**The types load without the peer too.** `import type` erases from the JavaScript and stays in the `.d.ts`,
where an app without the peer and with `skipLibCheck: false` cannot resolve it. So a type import of a peer
that reaches a `.d.ts` has `/** @ts-ignore */` above it, in that form because `tsc` drops a `//` comment
there. With the peer the types are its own. Without it, only the names that are the peer's, the callable's
request and the result of `createClientLogFunction()`, are `any`. fsl's own types in their place broke apps
that have Firebase, and a fallback in `package.json` `imports` needed a new export for names that an app
without Firebase does not use. `/vite` names `vite`, since only a Vite app imports it.

`tests/loadsWithoutOptionalPeers.ts` checks every `src/` file for a top-level value
import of any peer, and every declaration file for a peer with no comment above it.
`npm run smoke:install` does both for real against the packed tarball.

## fsl doctor — facts, not guesses

Doctor reports only what it can read from a file with a fixed format — `firebase.json`,
`package.json`, `node_modules/*/package.json`, `dist/`, `.release` — and never infers
from source code. A check that has to guess ("is `initLogger` called?") stays out, or
ships later as a finding marked as a hint. A doctor that is sometimes wrong is ignored.

The Setup lines follow the same rule. The Storage line names the library the installed
packages give, and no bucket: an app can name a bucket in code, and doctor does not read
code.

A finding's fix must work as written. `install-skills` does not replace a skill file that
is there unless it can ask or gets `--force`, so the fix of `skill-out-of-date` names
`--force`; without it an agent runs the fix, nothing changes, and the finding stays.
Replacing a stamped file with no flag was rejected: a person may have changed it.

A check that cannot run is the error `could-not-check`, never a pass: expo-doctor once
exited 0 when it could not read its config, and CI went green on projects nobody
checked. The finding ids and `--json` fields are public API from 1.0.

**Doctor finds each half of the app in a fixed order, and the first answer wins.** The
backend folder: `--backend`; then the `functions` key of `firebase.json`; then a search;
then no answer. The web build: `--dist`; then each `hosting.public`; then no answer. A
flag wins because a person typed it. `firebase.json` answers only for a key it holds: a
file with `hosting` and no `functions` key names a web build and no backend, which is a
Hosting app whose backend runs on Cloud Run.

The search is a deduction from two files with a fixed format, never from source code. The
candidates are the project root and each folder one level down whose `package.json` lists
this package as a dependency. A candidate that holds a web build folder is the web side
and is removed. The search answers only when the web build is known and exactly one
candidate is left; with no known web build, one folder with fsl could be either half. No
candidate left means the backend is not checked, and doctor does not say that the app has
none. More than one left, or one with no known web build, is `could-not-check`: the
message names the folders and the fix names the flag. A `package.json` the search cannot
parse, in a folder that is not a web build, is also `could-not-check`: that folder may be
the backend.

**A Go server is a backend that doctor names and does not check.** A phone app with a Go server has the
npm package in one folder for its tools alone, so there is no web build and no Node backend to name, and
the search's `could-not-check` asked for one. So when no web build is known and the search has at most one
candidate, doctor looks for a `go.mod` that requires fsl's Go module, in the same folders. With one, the
kind is `go` and there is no finding, as with a `--backend` and no web build. The Setup line names the
server, says that it is not checked, and names the folder with the npm package and the flag to pass if that
is a web app or a Node server. `--backend` may name the Go server's folder too. A Go server beside a known
web build or a Node backend changes nothing.

The kind is `firebase` only when the backend folder is the one the `functions` key names,
so `callable-without-firebase-functions` can appear only when that key is there.
`setup.backendFrom` says which step answered (`flag`, `firebase.json`, `search`), and the
Setup line marks a backend that the search found, so a person can see the deduction and
correct it with `--backend`. The search has one case it gets wrong: a second web app that
has fsl, is not in `hosting`, and is the only candidate left is taken for the backend.

**A skill runs the `fsl` of the installed package it found.** `fsl` on npm is another
author's package, and `npx fsl` in a folder with no local install reaches for that one. A
project root can be such a folder: an app with `backend/` and `frontend/` and no root
`package.json` has no install there. A project root with no install must name the folder
that has one anyway, so a skill runs the bin by its path,
`<install folder>/node_modules/.bin/fsl`, which asks npm nothing.

## Skills and `fsl logs` are for agents

The skills and the CLI are read by a coding agent far more often than by a person, and
they are designed for that reader.

`CAPABILITIES.md` is written for an agent reader, never a person: every capability has the
same four headings in the same order (Gives, Fits when, Add, Mistakes); each section stands alone,
with no "see above" and no pointer to another section; Fits when lists things to grep for
(imports, calls, markup), not situations; Add is one entry point and one minimal example
that `tests/capabilities.ts` checks against the real exports; each mistake reads
pattern → why it is wrong → the fix. No motivation, no history. Keep that shape when you edit it.

**An example in `CAPABILITIES.md` must work as written, because an agent copies it.** So
every client `initLogger` example passes `releaseId` and `logFunction`, which the type
requires, and `tests/capabilities.ts` checks each one. Two more
have a reason that the example cannot show. A labels type is a `type` alias: the limit on
`AppLabels` is `Record<string, string | undefined>`, an `interface` has no index signature,
and `initLogger<MyAppLabels>` then fails with TS2344. `tests/` type-checks both forms, so
the Mistakes line about it stays true. And `createHttpLogHandler` is mounted with `app.all`:
the handler answers the browser's `OPTIONS` request itself, and under `app.post` Express
answers it first, with no CORS headers, so the browser blocks every log from another origin.

**The iOS client has a guide of its own, `swift/CAPABILITIES.md`.** An iOS app has no npm package, so the
web's file does not reach it; the Swift package is checked out whole, so this one does, at the version the
app uses. It has the same shape and the same reader. What is for iOS alone, such as the Xcode build step, is
only there. What an app's server must do is in both, since an agent has one of the two files open. The doc
comment of `FSL` names it, which is where an agent begins. Its examples are the text of a file in the Swift tests,
so each one compiles, and a test holds that every public name is in the guide.

**Every deprecated name is a Mistakes line.** The review knows a deprecated name only
through `CAPABILITIES.md`; the run-time warning and the `@deprecated` tag need a person at
a console or an editor. So each name has a line with its replacement, in the section a
reader of that code is in, and a test joins the list the deprecation tests use to those
lines: a new deprecation with no line fails. Doctor reads no source code and has no check
for this.

**A comment names no README section and no page of the site.** Doc comments reach apps
through the `.d.ts` files, and agents read them there; a section can be cut and a page
address can change. A comment says by itself what a caller must know.

**Facts live in the package; skills hold only steps.** `install-skills` copies a skill
into the app, and the copy does not change when the app updates fsl — POUR5 ran a copy
that still taught `bc.nav` for months. So what an app can add to its code and config is in
`CAPABILITIES.md`, which ships in the package and always matches the installed version:
for each capability, what it gives, when it fits, how to add it, and the mistakes to
avoid. The tools an agent runs are not capabilities and are not in it: `/fsl-review` runs
`fsl doctor` itself, and `/fsl-logs` and the command's own errors teach `fsl logs`. A skill says how to
work (read the file, read the code, propose, stop) and names nothing that a release can
change. The one thing a stale copy can still get wrong is its own steps, so
`install-skills` stamps `fsl-version` into the frontmatter and doctor reports
`skill-out-of-date` when it differs from the fsl running doctor — the same package that
stamped it, read from its own `package.json`, within doctor's rule. Labels an app adds are not in `CAPABILITIES.md`: `fsl logs schema` reads
them from the logs, and an agent reads `AppLabels` and the `labels` arguments in the
app's own code for what it *could* write.

**`/fsl-review` proposes and stops.** It reads `CAPABILITIES.md` and the code in the
scope, and says how fsl could best serve that code. No levels, no fixed output shape,
no `file:line` quota: the user trims the proposal, and what happens next — edits, issues,
subagents — is an ordinary request to their agent, not the skill's business. It runs
`fsl doctor` only when the scope is the whole project; doctor checks the setup, and the
setup has nothing to say about `src/checkout`.

**The review lists what the code has before it decides where a capability fits.** The
"Fits when" lines of `CAPABILITIES.md` are words to search for, and an agent that has a
word list searches the list and stops: an app with hand-made overlays has none of the
words. So the review first lists what is in the scope, each component file and each block
that is rendered on a condition, and then decides for each item which capability covers
it, or none. The words help to find places; they are not the limit of the search. The
proposal says in one line what was read, so the owner can see what was not looked for.

**Before the review proposes to remove code, it reads the comments at that place.** A
line that matches a Mistakes pattern can be there for a reason the pattern does not know.
When the code says why it is there, the proposal gives both sides and does not call the
removal a fix.

**The review checks every Mistakes line of a capability the code already uses.** A
capability that is in the code is not, for that reason, used correctly: an app had
`bc.handledError` one line above `logger.error`, and a review that saw the client setup
"present and correct" did not name it. "Say nothing about code that is already right" is
a rule for the proposal, and "right" is decided only after the Mistakes lines of that
capability were held against the code.

**Where a capability fits many places, the proposal is by user flow and ends with a
question.** The review can see where a mark fits; only the owner knows which flows matter,
and a mark on everything fills the trail with small clicks. So the proposal groups the
places by what the user is trying to do ("Checkout: 5 controls"), says which flow it would
do first, and asks which flows matter most. The question comes after the code is read,
never before: a goal asked for with nothing to choose from gets a vague answer. The skill
states this step in general terms and names no capability. Which flows to prefer for a
capability is a fact, so it lives in that capability's section of `CAPABILITIES.md`.

**`fsl logs` is flags named after SQL clauses, never a SQL string.** An agent writes
`--where labels.screen=Checkout --group-by labels.screen` reliably; a single
`"SELECT ... WHERE severity='ERROR'"` needs nested quotes, and one extra shell quoting
layer is the most common way an agent's command fails. Flags are also checkable one at a
time, so an unknown field is an error that names the valid ones and shows an example —
agents invent flags, and the error is where they learn. Output is JSONL, `--select` is the
field mask, `--limit` is 100 by default and 1000 at most, and a cut result says on stderr
how many more there were and how to narrow. The transport is `gcloud logging read`:
every path to Cloud Logging needs `gcloud` for ADC anyway, so a Google library would add
install weight for 1.5 seconds. The transport is one function behind the filter builder,
so `@google-cloud/logging` can replace it later without touching a flag. The query
processor and the local-file reader are the ones from `firebase-mcp-server`, copied, not
shared as a package: two users do not justify a third repo. Group by, distinct and
aggregates stay because they are what lets an agent answer "which screen?" in ten lines
instead of five thousand; `dist/tools` never reaches an app's bundle, so its size is
not a cost.

**`fsl logs` sends a condition to the server only when it surely means the same there.**
A label key nobody has confirmed (not in `BaseLabels`, `schema.json` or the entries read)
stays client-side: a typo sent to Cloud Logging returns zero entries and leaves nothing to
compare the key against, and the "Did you mean" error would never fire. The bucket for
`attachments` comes from `--bucket` or `FIREBASE_STORAGE_BUCKET`, the variable
`upload-sourcemaps` reads: `firebase.json` holds no bucket name, and doctor's rule is to
read only what a file's fixed format says.

**`fsl logs` reads the entries fsl wrote, unless `--all` asks for every line.** The scan
stops at 5000 entries, and on Cloud Run a service's own request lines fill it: a question
over seven days was answered from the last day, and `schema` showed two labels. So the
filter asks Cloud Logging for entries that carry the `logId` label, which the backend puts on
every line it writes, its own and those it receives. It asked for `appId` before, which a
backend's own lines did not have, and a failed function's error was not found. `--all` reads every line of the service, for the failure where fsl wrote
nothing: out of memory, a crash at startup. A query that finds nothing says that `--all`
exists, because that is the moment an agent needs it. When the scan stopped at its limit
and nothing matched, the answer is "not known", never "0 matched": the tool read the
newest entries only.

**A flag's value comes after `=` or after a space, in every `fsl` command.** `fsl logs`
takes `--project my-id`, so a person types `--backend backend` for doctor too; read as a
switch, that was a backend folder named `true`. A flag that takes a value and gets none
is an error that shows the correct form, never the word `true`.

**An error's example is for the command that was typed.** A wrong flag on
`fsl logs schema` shows a `schema` example, never a query: an agent copies the example.

**A word `fsl logs` does not know is an error.** `schema` and `attachments` come directly
after `logs`. A word anywhere else was ignored, so `fsl logs --local schema` ran a plain
query and printed "0 entries matched", which reads as an empty schema. The error shows the
correct form, as the errors for an unknown flag and an unknown field do.

**The tools sign in with a key file when one is named, and then with nothing else.** The
name is `GOOGLE_APPLICATION_CREDENTIALS`, Google's own, a path to a key file; the tools
load `.env.local`, so an app writes it once. `fsl upload-sourcemaps` passes the file to
the Storage library. `fsl logs` starts `gcloud`, which ignores that name, so it hands the
file to its `gcloud` process alone through `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE`; the
person's own `gcloud` login is not touched. With no key file named, `gcloud logging read`
signs in with `gcloud auth login`, not application-default credentials.

The key wins: a tool that was given a key never falls back to the personal login. A
fallback hides the real fault (the last error is about the login, not the key), works on
one machine and fails on the next, and lets a person's account do an upload that was
meant for the service account. So a key that may not read logs is one error that names the
role, `roles/logging.viewer`, and a path to a file that is not there is an error from the
tool that reads it, never a silent use of another account. Doctor has no check for the
key: no key file is a correct setup, and a role cannot be read from disk.

A leading `~` in the path is the home folder: `.env.local` is read by fsl and not by a
shell, so nothing else expands it, and a person writes the path as in a terminal.

Only a path. The key as text in a variable has no standard name, and `gcloud` takes a
file, so fsl would write a secret to disk on every run. No flag either: the line in
`.env.local` is written once, and a flag is typed on every command.
`FIREBASE_SERVICE_ACCOUNT_PATH` is the deprecated name for the same path. It still works,
warns once, and wins when both are set, which is what `upload-sourcemaps` did before.

**`fsl logs schema` keeps two kinds of knowledge apart.** `fromLogs` is what the logs
show — keys, counts, up to three sample values — and `--refresh` rewrites it. `fromCode`
is what an agent found by reading the app, added with `--add name [meaning]`, and
`--refresh` leaves it alone. Samples are skipped for `userId` and for any app-added key whose name
contains `email`, `name` or `phone`, so the file can be pasted into an issue; keys in
`BASE_LABEL_KEYS` other than `userId` are fsl's own and keep theirs (`functionName` is a
code name, not a person's). The cache is `.fsl-logs/schema.json`, per machine, and ignored
by git because every folder fsl creates for logs holds a `.gitignore` of `*`
(`makeSelfIgnoringFolder`, which never overwrites one): dev logs and downloaded
attachments can hold user data, and a setup step an app must remember is one it forgets.

**`install-skills` asks before it removes a skill**, and `--force` answers yes. It
removes only skills this package used to ship (`logs`, `query-logs`), never anything an
app wrote itself.

## Tests run from a fresh clone

Everything in `npm test` and `npm run smoke:install` must run for someone who has just
cloned the repo and run `npm install` — no Google Cloud project, no `.env` files, no
installs in `smoke/`. Doctor's tests build small fake projects in temp folders rather
than pointing at `smoke/functions` or `smoke/cloudrun`, which depend on the maintainer's
private smoke setup. Only `npm run smoke` needs a real project.

## Where the user is — one way in for each kind of place

A page with a URL change is navigation (`enableNavigation`); a page without one is
`navigatedTo`; anything inside or on top of a page is a view (`enableViews()` and
`data-fsl-view` markup), a label and never a breadcrumb; what the user did is `bc.action` or markup
(`data-fsl-action` with `enableActions()`). Each produces one breadcrumb or label, never two for the same
event — that is why `bc.nav` and `setScreen` are ignored once navigation is on.
`labelsFor` customises the default `history` wrapper only. A router adapter
(`/client/navigation/vue-router`, `/client/navigation/react-router`) is a second source
of the same event, not a `labelsFor`: it listens to the router instead of wrapping
`history`, because the router knows the pattern and name and `pushState` does not. Its
one option, `adjust`, edits the router's answer. Only one source runs — the adapter wins
over `enableNavigation()` with one warning, and a second adapter call stops the first.

The adapters type the router structurally and have no peer dependency: they read
`router.subscribe` / `state.matches` (React Router data router, 6.4+ and 7) and
`afterEach` / `currentRoute` (Vue Router 4 and 5). The rules that keep one change one crumb:
React records the first page only once `router.state.initialized` is true — before
that, matches exist but loaders have not run, so a first-load redirect would record a
page nobody saw — and after that only when `location.key` changes, so a loader
`redirect()` collapses to its final page, while a `<Navigate>` element records both the page
that renders it and the page it ends on; `route` is joined from the route configs, so it never holds the `basename`, while
`path` (`location.pathname`) does; Vue skips a navigation with a `failure` and
anything before the first real match (`START_LOCATION`), and uses `to.path`, never
`fullPath`. Tests drive real routers in memory — `createMemoryRouter`, and
`createRouter` with `createMemoryHistory` — with two majors of each router installed
through npm aliases.

**`currentPlaceLabels()` returns the labels that say where the user is now**: `screen`,
`route`, `path`, `routeSource` and `view`, each with the value an entry written at that moment
would get. A feedback form can be a page of its own, and then every report says `screen:
Feedback`. So the app takes the labels when the form opens and gives them to
`sendFeedback(text, { labels })`. There is no option for it: labels the app passes replace
fsl's own on every call, and that rule does the work. A label with no value is in the result as
`undefined`, so it replaces too: a form with a view, opened from a page with none, does not
report its own view as the place.

## A label belongs to the app, a person, a request or one entry

A tablet on a counter belongs to one store. Every entry of it should say `store: main-street`, also before
anyone signs in and after they sign out. That is no fact about the person, so `setUser` is the wrong place.

| | Everything | A person or a request |
|---|---|---|
| Web and iOS | `setLabels`, at any time | `setUser`, until `clearUser` |
| Node and Go | `labels` of `initLogger`, `Labels` of Go's `Config` | `withLogging` |

**The narrower one wins**: fsl's own, then the app's or the server's, then the person's or the request's, then
the log call's.

**`setLabels` adds to what is set.** A key with no value (`undefined`, `nil`) is removed. `clearUser` leaves
these labels alone. They live as long as the page or the run, and the app sets them again at a start; a second
`initLogger` or `configure` forgets them with the user. An entry
has those of the moment it was written, a repeat summary those of the last repeat it counts, and a crash report
those of the moment of the crash. They are no part of the repeat signature.

**A server has no `setLabels`.** It serves many people at once, and a label set in one request would be on the
lines of all the others. So its labels are set once, at the start, and a request's are given to `withLogging`.

**An entry that arrives from an app gets none of the server's labels.** `environment: staging` of the receiver
would read as if the app had said it.

## The connection and the background are steps in the trail

"The discount didn't apply" reads differently with `connection_lost` just before it. So the
client logger adds `state` breadcrumbs, on by default from `initLogger`: `connection_lost` and
`connection_back` from the browser's `offline` and `online` events, and `app_background` and
`app_foreground` from `visibilitychange`. The names are the same on every platform.

On iOS there is one more, `memory_warning`, when the system says that memory is short. An app then often throws
away images and caches, and what fails next makes sense only with that step before it. No browser says so.
One that comes while the app is in the background is a step too, after `app_background`.

They go with the next entry and never send one. Only a change is a step, and a memory warning is one only when it
is not the newest step already: a page that opens
offline or in a background tab adds nothing until that changes, and the same state twice in a
row is one step. They are `state` steps, so the repeat signature does not change. fsl observes
the browser's own events and wraps nothing; with no `window` it does nothing. `online` means
that the device has a network and not that the internet can be reached, so no step does not
prove that the connection was good.

## Errors a framework catches are logged where it catches them

`setupGlobalErrorHandler()` hears only what reaches `window`, and a framework that catches
an error stops it there. So fsl takes each error at the hook of whoever caught it, and every
error has exactly one way in:

| Caught by | Hook | Wired by |
|---|---|---|
| nothing | `window` `error` / `unhandledrejection` | `setupGlobalErrorHandler()` |
| a React boundary — React Router's default page, an `errorElement`, an `ErrorBoundary` | `createRoot(el, { onCaughtError })` | the app, with `handleReactError` |
| Vue | `app.config.errorHandler` | the app, with `handleVueError` |
| a data router's loader or action | `router.state.errors` | the React Router adapter, always on |
| Vue Router — a guard that throws, a lazy route that fails | `router.onError` | the Vue Router adapter, always on |

The sets do not overlap — tested with real routers: a render error reaches only
`onCaughtError`, a loader error only `router.state.errors` — so nothing is logged twice, and
the app's own boundary shows UI and never logs. `onCaughtError` cannot move into the
adapter: the root exists before the router. Route labels need no extra work, because
navigation already puts them on every entry. A `redirect()` is a page change, never an error;
an adapter called again, or stopped, takes its error listener with it, so an app that makes
a new router at each sign-in does not log twice.

## An error that reaches the browser logger leaves one breadcrumb

The trail of an entry is self-contained: the reader of one feedback entry, or of a later
error, sees what happened before it with no second query. So an error that reached the
logger must be in the trail of everything after it, and the app must not have to say so:
the error is stated once, at `logger.error()` or at the hook that caught it.

When an entry that carries an error reaches the client logger, the logger adds one `error`
breadcrumb whose name is the entry's `errorType`, and no data. It reads that entry's own
trail first, so an entry never lists itself, and it does both before `error()` returns, so
feedback sent in the same tick shows the error. Every way in ends at the same place
(`logger.error()`, the global handler, the React and Vue hooks, the router adapters), so
each gets the breadcrumb with no code of its own.

Sent or not. An error the rate limiter counts as a duplicate, or refuses, still happened,
and a breadcrumb lives for five minutes while a duplicate is counted for far longer: with
a breadcrumb for sent entries only, a crash at 10:00, the same crash at 10:20 and feedback
at 10:21 gave a trail with no crash in it. What the limiter decides is what goes to the
server; the trail is what the user went through.

Never twice in a row. When the newest breadcrumb in the trail is already an `error` with
the same name, the logger adds nothing, so a loop that throws fifty times leaves one
breadcrumb and the user's clicks stay in the trail. A crash, a click and the same crash
are three breadcrumbs, which is the true story. A repeat summary adds nothing; it is sent
later and is not an event of that moment. The repeat signature reads `action` breadcrumbs
only, so this changes no signature.

`bc.handledError` stays for the opposite case: an error the code handled and did not log.

## A request ends after its files are saved

Cloud Run and Cloud Functions may take the CPU away once a request is answered, and an upload still under
way then stalls or is lost while the entry says `hasAttachments`. So the line is written, the saves it
started are waited for, and then the receiver answers and `withLogging` returns the handler's result or
throws its error. The line is first, so a save that hangs or fails never costs it. A failed save is one
warning and the answer is still a success: an error would make the client send the whole entry again and
write a second line. The wait is 10 seconds at most, so a hung upload cannot hold a request for ever.
`configureAttachments({ answerBeforeSaved: true })` turns it off for both, for a server whose CPU is always
allocated or an answer that must never wait; Go has the same name. A request that saved nothing waits for
nothing, not one turn of the event loop. A log call outside `withLogging` has nothing that could wait.

## The backend writes the local log file in development only

`fsl logs --local` reads a file the backend writes on the developer's machine, into
`logLocalDir`. The Functions emulator is one kind of development; a server started with
`tsx watch` or `node` is another, and it gets the same file. So the file is written when
`logLocalDir` is set and the process is not in production, and production is read from two
facts: `K_SERVICE` is set, which Cloud Run and Cloud Functions both do, or `NODE_ENV` is
`production`, the Node convention that covers a VM and every other host. Inside the
emulator the file is written as before.

A test run is not development either. An app's unit tests call the same logger, and their
errors in `dev.jsonl` would answer "what failed just now" with failures nobody had. So
`NODE_ENV` `test` writes no file, as `production` does; Jest and Vitest both set it before
any app code loads. A runner that sets no `NODE_ENV` (Mocha, `node --test`) still writes,
and its app sets `NODE_ENV=test` in the test script. Inside the emulator `NODE_ENV` is not
read.

An app sets `logLocalDir` once, in code that also runs live, so the check is fsl's and not
the app's. With no `logLocalDir`, no file is ever written. The case fsl cannot see is a
live server off Google Cloud that never set `NODE_ENV`: there the file is written, bounded
by its record and rotation limits, and the app can pass `logLocalDir` only when it knows it
is in development.

Only the file is new off the emulator. What the process prints is the production shape, as
before, and an entry in the file has the shape the emulator branch writes, which is the
one `fsl logs --local` reads. The severity floor does not move either: `DEBUG` in the
emulator, `WARNING` everywhere else, so the file of a dev server holds warnings and errors
until the app passes `minSeverity`. A lower floor would also change what that server
prints, which is a second change.

**While the file is written, nothing goes to Cloud Storage and nothing is read from it.** A developer who
sends feedback with a screenshot to try the form would otherwise put it beside the files of real users, or,
with no bucket, lose it. So an entry's files are saved in `attachments/<logId>/` in the same folder, where
`fsl logs attachments` puts what it downloads, and the entry has `hasAttachments` as in production. This needs no
bucket and no sign-in, and is the same in the Functions emulator, also when the Storage emulator runs. There is
no option: a developer who wants to try a real bucket leaves `logLocalDir` out.

`fsl logs attachments <logId> --local` names the files that are there and asks no cloud.

The name of a file comes from whoever sent the entry. A name can hold `../`, so on disk each character that could
lead out of the folder becomes `_`, and a file is never written outside its entry's folder. So do the other
characters Windows refuses and a name's last dots and spaces; a device name such as `CON` gets `_` in front, and a
name is cut to 200 bytes. Of two names that are one on the disk, the second gets `-2`: the disk is asked, by
creating the file only if it is new, because what is one name differs between disks. Node and Go give the same
names, held by `go/testdata/localfiles/names.jsonl`.

An entry too long for one printed line is whole in the local file, so no full copy is saved, and the warning says
where the whole entry is.

The receiver looks for source maps in the app's own folder, `sourcemaps/current/`, and does not ask Storage. A dev
server's files are not minified and have no maps there, so there is no warning about a missing one either.

**A new log file begins when the last one is full, and not when the server starts.** A server under
`tsx watch` starts again each time a file is saved, and the emulator does too. With a new file for each start
and five old ones kept, a person's feedback was gone after six starts, while their agent was still at work on
it. So a start goes on with the file that is there. Whether it is full is read from the file and not from a
count in the process, since the emulator runs several workers that write to one file. One process at a time puts a full file away,
and the folder `.rotating` says that one is at it: two at the same moment gave their files one name, and the
second replaced the first.

When the oldest log file is deleted, the files of its entries go with it. A folder that belongs to no entry of
that file, such as one that was downloaded, stays.

## A backend handler's throw is logged by `withLogging`

Logging is an aspect: a handler reads the same with logging or without it. So a handler
needs no `try`/`catch` only to log. `withLogging` already wraps the handler, which makes it
the one place that can log a throw with the request's labels, and it then throws the same
value again, unchanged — the caller's result, a schedule's failure and a task's retry are
what they were.

The severity follows the rule the React Router adapter uses for responses. An error that
carries an HTTP status below 500 is an answer to the caller, not a fault, and is a
`WARNING` with its code and status and no stack: `permission-denied`, `not-found`,
`invalid-argument`. Anything else is an `ERROR` with the full error payload: a plain
`Error`, a status of 500 or more. The status is read from the error's own
`httpErrorCode.status`, the shape of the Firebase `HttpsError`, so nothing imports
`firebase-functions` for it.

An error is logged once. Every backend `error()` call remembers the object it was given,
and `withLogging` skips a throw it finds there. So a handler that still has
`catch (err) { logError(err); throw err }` keeps one entry, and an app removes those blocks
when it wants to. A handler that logs one error and throws a different one gets two
entries, because they are two errors. `withLogging` remembers the object of a `WARNING`
too, so a throw through two nested `withLogging` is one entry, written by the inner one. A
`WARNING` carries the `errorType` label, the error's `name`, as an `ERROR` does.

There is no option to turn this off. A handler that wants silence catches the error and
does not throw it again; a refusal that is not a fault is an `HttpsError` with a 4xx code.

Firebase also logs: for a callable that throws anything but an `HttpsError`, the SDK writes
its own `Unhandled error` entry at `ERROR`, with none of fsl's labels. fsl leaves it there.
The only way to stop it is to throw a different error from the one the app threw, and fsl
never changes an app's error. So such a throw is two `ERROR` entries: ours, which the
labels find, and Firebase's.

Only `withLogging` does this. `createHttpLogHandler` receives a browser's logs and wraps
no handler of the app's.

**It wraps a web request's handler too**, `(req, res, next)`, for Express, a plain Node server and Firebase's
`onRequest`. Each argument goes to the handler as it came. There is no second name and no middleware: one
wrapper for each handler is what a callable has, and Go, and only there is the function's name known.

The trace comes from the request's `headers`, a plain object or a `Headers`, as the log receiver reads it, so
the lines group with the request in Cloud Logging. `userId` is `auth.uid` only; another sign-in gives it as a
label, from the request.

**A refusal says so itself.** Besides `httpErrorCode.status`, an error with `expose === true` and a `status`
under 500 is one: the shape of the `http-errors` package, and so of the errors that Express makes, such as
that of a broken JSON body. A `status` alone is not enough. The error of a failed call to another server has
one too, and a 404 from there is this server's fault.

**Only a throw is logged.** `next(error)` is no throw. An app's own Express error handler still gets what a
wrapped handler throws, after it was logged, so it answers and has nothing to log for that route.

**fsl does not touch the response**, so it cannot hold the answer back until a log line's files are saved: a
handler that calls `res.json()` has answered. `withLogging` still waits for the files before it returns, and
the docs say what Cloud Run can do in between.

**A web handler's parameters carry their types**, `(req: Request, res: Response)`. TypeScript cannot take them
from `app.post(…)`, whose own signature is generic, or from `onRequest(…)`: the callable's signature, which is
generic too and has to be tried first, has already given the parameters no type. With the web signature first,
a callable's `request` lost `CallableRequest`. So the second overload reads the types the handler states, and a
handler without them is a compile error, not an `any`.

**Who answers a throw is the framework.** Express 5 catches the rejected promise and answers with the error's
`status`. Express 4 does not, so a throw ends the process, as it does for every `async` handler without fsl;
an Express 4 app passes it on with `.catch(next)`, also for a handler that is not `async`, since a wrapped one
always returns a promise. An `onRequest` has no error handler: Google's Functions Framework answers every
throw with 500, also a refusal, so there the handler answers a refusal itself.

**The project of the trace name is asked for when the handler is wrapped**, on Cloud Run with no project
variable, and only a request with a trace that arrives before the answer waits for it, a second at most. So the
first line of a new instance has the full name, and every other request starts at once. Where Firebase's logger
adds its own trace, in an `onRequest` and a task, it writes the same field over fsl's: a line has one.

## Views are read when an entry is written

`/client/views` keeps no state about what is open: no listeners, no observers, no
open/close calls. When an entry is built, the core asks the reader that
`enableViews()` registered through `setViewReader()` in `breadcrumbs.ts` — a named
setter, not a general "extra labels" hook, so a later helper cannot silently replace it.
The reader joins the names of visible `[data-fsl-view]` marks in page order;
visibility is `checkVisibility()` with `getClientRects()` as the fallback. Repeat
summaries skip it: they are sent later, and the view at send time is not where the
errors happened. jsdom has no layout, so tests stub `checkVisibility` in
`tests/browserStubs.ts`.

## `/testing` is for apps' tests, and asserts what ships

`captureEntries()` is a `logFunction` that keeps what the logger sends — the real
output, after cleaning, size limits and the rate limiter — not a getter of internal
state; a getter would let an app's test pass while the sent entry is wrong.
`resetSession()` is separate from `capture.clear()` on purpose: one resets the
logger's session state, the waiting entries included, the other the test's list. No core module imports
`/testing`, and nothing in it may need a DOM.

Log calls return `void`: a promise would be a floating promise at every log call in an
app. So a test waits with `capture.settled()`. The core tells `/testing` about each send
through `setSendWatcher` in `logger.ts`, a named setter that no entry point exports. With
no watcher set, the call does nothing, and the list of running sends lives in `/testing`,
so production keeps none. The logger has one watcher, so a second `captureEntries()` replaces
the first's — and the running sends are one list in `/testing`, not one per capture, or the
first capture's `settled()` would return at once while its entries were still on the way.
`tests/configureTwice.ts` pins that.

## Repeats are told apart by what the user did

A repeat's signature is the error type, the message, the screen, and the names of the last
3 `action` breadcrumbs at most since the last `nav` breadcrumb. Two paths to one crash are
often two bugs, so each gets its own full copies and summary. Only signals that move at
human speed go in: a flood repeats with no new click between, so it keeps one signature and
stays collapsed. Never `data`, timestamps, `state` breadcrumbs (an app can emit them in a
loop) or network breadcrumbs (their URLs carry ids). There is no option: an app with no
actions gets the signature it always had. No label shows the path on a summary;
`repeatKey` joins it to a full copy, whose breadcrumbs do.

## Marked actions are recorded where the browser delivers them

`/client/actions` adds three listeners on the document, all in the capture phase:
`click`, `submit` and `change`. Capture, so a crumb is recorded before the app's handler
runs (an error that handler throws carries the click) and `stopPropagation` in the app
cannot hide it. Each event finds the nearest `[data-fsl-action]` on `composedPath()`, so a
mark inside an open shadow root counts. The marked element decides which event is its
action, so nothing is recorded twice: `<form>` on `submit`; `<select>`, `<input>`,
`<textarea>` on `change`; anything else on `click`. An event whose nearest mark expects a
different event is ignored. Only the attribute's value is read, and it becomes an `action`
breadcrumb through `addBreadcrumb`; never the element's text, value or other attributes,
which can hold personal data. Observe only: no browser API is wrapped.

## Optional client helpers are separate entry points

Navigation, and the helpers after it (#51 timing, #58 views, #52 marked actions, #53 network), each
ship as their own subpath — `/client/navigation`, not an `initLogger` option. A bundler
cannot drop code behind a runtime option, and this package is CommonJS, which bundlers
barely trim at all; a separate file that is never imported costs nothing. The core
`/client` must not import a helper — `tests/` bundles `/client` and asserts none of the
helper's code is in it. A helper hands data to the core through a small setter in a core
module (as `screen` does through `breadcrumbs.ts`), never the other way round.

Dynamic `import()` was considered and rejected: in a CommonJS build it compiles to
`require`, so nothing splits, and a late load misses the route changes made before it
arrives.

## Traces report misbehaviour, nothing else

Timing traces (`/client/timing`, `/functions`, and Go's `WithTrace` and `StartTrace`) exist to explain the slow case. A run that
finishes within its limits sends nothing — no entry, no breadcrumb, no console line —
and there is no sampling or percentile story, on purpose: measuring what is normal is a
monitoring tool's job. A run that was hidden or paused is never judged, because a
browser pausing a page is not the app being slow; the late-tick watchdog exists because
laptop sleep often fires no event. The server judges only when a step or trace ends: no
timers, since the CPU can be throttled after a response.

**A client judges at those same ends and once a second while a run goes.** The look each second finds the
run that never ends. Alone it missed one that ended between two looks: with a limit of 1.5 seconds, a load of
1.9 was not reported, and a limit must mean what it says. A run that was hidden, paused or in the
background is judged at no end either, and a sleep that no look has noticed yet is noticed at the end first.
At the end of a step a client judges that step only, unlike a server, which judges the run there too: the
client has its own look for a run that goes on, and a load that ends right after its last step is then not
said to be still waiting.

**The message says `, still waiting` only when what passed its limit is still going**, the step or the
run. One found by the look each second says so; one found when it has ended says `place_order slow: charge_card
passed 1000 ms`, on a client and a server alike. A run is reported once, whichever finds it first. **A run that has ended
is not judged by its own limit again.** A step that outlives its run is still judged by the step's.

**A step that fails is misbehaviour, and leaves one breadcrumb.** When the function of a
client trace's `step` throws or rejects, the client adds a `state` breadcrumb named
`<step> failed`, before the error reaches the caller. The app logs the error where it catches
it, and the trail then says which call broke. The breadcrumb has no data: the error's message
can hold personal data, and the app logs the error itself. The error goes on unchanged, the
same object. An `AbortError` is a call the app cancelled, not a failure, and adds nothing.

**A step that begins in one place and ends in another is `startStep`.** A map starts to load when it appears,
and a callback says much later that it is ready, so there is no one function to wrap. `trace.startStep(name)`
gives the step and its `end()` ends it, on every platform, as `startTrace` does for a run. `step` stays the
usual form, because it cannot be left open. It is the pair that Apple's signposts, Sentry and OpenTelemetry have.

There is one way to end a step. On a client `end(error)` takes the error, if there was one, and then does what
`step` does when its function throws: the `<step> failed` breadcrumb, and nothing for a call the app cancelled.
With no error it is a plain end, so a callback passes on what it got. On a server `end()` takes nothing: there
is no trail to note it in. A second `end` does nothing. After the trace has ended, an `end` does nothing on a
client, and a server still judges the step by its own limit. A step that is never ended goes on: a client finds
it over its limit, and a server, which judges only at an end, says nothing of it and still judges the run.

It does not depend on time, so a trace with no limits, and one that was hidden or paused, notes
its failed step too. A step inside a step is two breadcrumbs, the inner one first. A step called
after its trace has ended adds nothing. Only the client does this: the backend has no trail.

## Wrapping browser APIs

Navigation tracking wraps `history.pushState` and `replaceState` — browsers send no
event when a single-page app changes route, so there is no other way to see it. That is
patching someone else's page, so it is opt-in (`enableNavigation()`), and the wrapper must
call the original with the same arguments and `this` and return its result, wrap once
however often `initLogger` runs, and leave alone any wrapper another tool installed
before or after it. Prefer observing to wrapping wherever the browser offers it
(`popstate`, `PerformanceObserver`); a wrapper is the exception that needs a reason.

## Docs for people live on the site, not in this repo

`https://fsl.dasasian.com/` is the product site (Starlight, in the `dasasian-web` repo).
It holds every page a person reads. This repo holds three things: a short `README.md`,
`CAPABILITIES.md` for agents, and the code with its doc comments.

npm takes the README and the licence from the package folder, so `prepack` copies the root
`README.md` and `LICENSE` into `typescript/`. Git ignores the copies; edit the root files.
A link in the README is an absolute address: npm resolves a relative one from
`typescript/`.

The README is the front page: the one npm and GitHub show, and the one a visitor judges the package
by in a few seconds. It tells the story of the site's front page. It holds what answers "what is
this and why would I click": the site's headline and tagline; its two pictures
(`assets/what-arrives.svg` and `assets/ask-your-agent.svg`: what a user wrote, and the agent's
answer, with no field name, time or code, whose `alt` text says the same in words); the four steps
of working with a coding agent, and why there is no dashboard; five results, feedback first, each
with a link; a quick start in the order of the site, the server (Cloud Functions open, Node and Go
folded) and then a web or iOS app, with sending feedback in it; the idea in one table ("Say it once,
where it happens": where, what you write, what you get); and four links into the site. Then come a
few lines for coding agents and the licence. It has no list of the site's pages: the site has its
menu, an agent has `llms.txt`, and a list here has to change with each page. It explains nothing
more, and a new part needs a reason this paragraph can state: the long README grew one good section
at a time. Two copies of one explanation drift, and the long README was where 1.4.0's examples that
did not compile lived.

So the quick start is compiled. Its code blocks are the text of three files under
`tests/readmeQuickStart/`, which the typecheck covers, of `ReadmeQuickStart.swift` in the Swift
tests and of `go/readme_test.go`, and `npm test` fails when the README and those files differ. It
compares text, so it needs no Go and no Xcode. Every name in code type in the "Say it once" section
must exist in `src/`, or in `swift/Sources/` for an iOS name; the same test fails on one that does
not, and on one it has no check for. When the site moves or removes a page that the README links to,
the `dasasian-web` session says so. README links to the site end with a slash, because the site
redirects an address without one.

`assets/share.svg` is the picture for a shared link to the site. `assets/hero.svg` and
`assets/how-it-works.svg` stay where they are, because the pages of older versions on npm load
them from `main`.

Text for people never moves into `CAPABILITIES.md`; that file keeps its shape for its
reader. A deprecation is stated in the code, with a `@deprecated` tag that names the
replacement: the `.d.ts` files are the only place in the package that can say it. When
a change needs a page changed, tell the `dasasian-web` session what changed; this repo
does not hold the page.

## Releasing

A library → **npm only** (no registry, no `server.json`, no tag-triggered publish workflow).
Full process + gotchas: `../PUBLISHING.md`. The short version:

0. **Check the site against the release before you publish.** The `dasasian-web` session
   writes the pages; this repo tells it what changed at each merge. That is not enough:
   before 1.5.0 a check found 3 stale lines and 6 missing facts, each one a small fact
   that was never sent or never applied. So hold every line of `[Unreleased]` against the
   site's release branch, as the files are on disk (its work can be uncommitted), and
   send the list of what is stale or missing to that session. Check the README's links
   against the site's pages in the same pass. The release does not wait for the site;
   the site is deployed after the publish, because its pages describe the new version.
1. Update `CHANGELOG.md` ([Keep a Changelog](https://keepachangelog.com) format): rename
   `[Unreleased]` to `[X.Y.Z] — <date>`, open a fresh empty `[Unreleased]`, and update the
   two link refs at the bottom of the file.
2. Bump `version` in `typescript/package.json`, and the iOS and Go versions in the README's install
   lines, which say "release candidate" only while there is no full release of them.
3. Commit `chore: release X.Y.Z` and push.
4. **Wait for CI on `main` to go green** (`gh run list --branch main --limit 1`). 0.7.0
   shipped on a red `main`: `tsconfig.check.json` was never committed, local typecheck
   passed because the file existed here, and nobody looked at the run.
5. `npm publish` from `typescript/` — needs your OTP. Traps: a `404 on PUT` = lapsed token
   (`npm login`);
   `npm view` can 404 for ~2 min after a *successful* publish (confirm with
   `npm access list packages`, don't re-publish).
   Then `npm dist-tag add @dasasian/firebase-structured-logger@X.Y.Z next`, also with your
   OTP. A plain publish moves `latest` only, so `next` stays on the last release candidate,
   and `@next` would install a version older than the release.
6. Two tags on one commit: `git tag vX.Y.Z && git tag go/vX.Y.Z && git push origin vX.Y.Z go/vX.Y.Z`.
   The first is also the Swift release, and the second is the Go one, since Go finds a module in a
   folder only by a tag with the folder's name. Never move or reuse a pushed tag: Go keeps its own
   copy of a version for ever, so a fault is fixed in the next version. Before tagging, run
   `swift/test.sh all` and the live test (`npm run smoke`). Then
   `gh release create vX.Y.Z` with the CHANGELOG notes.
7. Tell the `dasasian-web` session the version is on npm. It merges its release branch,
   this repo checks the pages again, and the operator deploys the site. Only
   `npm publish` and the release need your credentials; an agent drives the rest.

**A release candidate goes to the `next` tag.** Its version is `X.Y.Z-rc.N`, the
CHANGELOG lines stay under `[Unreleased]`, and it is published with
`npm publish --tag next`. npm 10 gives any version published without a tag the `latest`
tag, a candidate too, and every new install would then get it. So `prepublishOnly` first
runs `scripts/refuseCandidateAsLatest.ts`, which stops a candidate that has no other tag. An app
on `^1.5.0` never gets a candidate; one that tries it names the exact version, in its web
app and its backend. A candidate has the same two tags, `vX.Y.Z-rc.N` and `go/vX.Y.Z-rc.N`; a Swift
app names it with `exact:`, a Go server with `@vX.Y.Z-rc.N`.
