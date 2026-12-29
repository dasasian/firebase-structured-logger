# Changelog

All notable changes to this project are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this
project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- **`fsl doctor` passes in a project with a phone app and a Go server.** It took the folder with the npm package for a web app or a Node backend, ended with `could-not-check` and asked for a folder the project does not have. It now finds the `go.mod` that requires fsl's Go module and names that server as not checked. In `--json`, `setup.kind` is then `go`, and `setup.npmFolder` names the folder with the npm package.

## [1.6.0] — 2026-12-25

fsl now has an iOS client, as a Swift package, and a logger and log receiver for Go servers.
An entry that cannot be sent waits on the device and goes later, on the web and iOS. The
build you release uploads its own maps, from Vite or from Xcode, so a stack names your file
and line. On your own machine, feedback and its screenshot stay in a local folder. Nothing
has to change in your code. Release the server first, or with the app.
[Upgrade from 1.5 to 1.6](https://fsl.dasasian.com/upgrade-1-6/) says what to check.

Three things have not been seen working yet: a freeze report from a real iPhone, a crash
report from a TestFlight install, and the Vite plugin's upload from GitHub Actions. A crash
of a test app on a real iPhone did come back with its function, file and line.

### Added

- **An iOS client, as a Swift package in this repo.** `FirebaseStructuredLogger` for iOS 18 or later sends errors, warnings, feedback, the trail and repeat summaries in the web's payload, names screens and views with `.fslScreen` and `.fslView`, records a button's, switch's or picker's action with `fslAction`, and times traces. An entry is on disk before the log call returns and is removed when its send succeeds, so one written offline or just before the app is killed goes later; at most 50 entries and 50 MB wait, for 7 days. `enableCrashReports()` sends crashes and freezes from MetricKit, at a later launch: a crash with the trail, screen, labels and release of the run it happened in, a freeze with the labels and release of its run and no trail or screen, because when it froze is not known; fsl installs no crash handler. The package holds a privacy manifest. A screen or view in a hidden `UIWindow` is not in `screen` or `view` until the window is shown again, and `resetSession()` in the testing product forgets the marks too. After a swipe back the marked SwiftUI screen beneath is in front with its `nav` step, also from a screen with no mark.
- **A logger for Go servers, as a module in `go/`.** Package `fsl` writes the Node backend's lines for a server's own events: the four log calls, `WithLogging` for each request, the trace and Error Reporting, and the local file for `fsl logs --local`. `NewHTTPLogHandler` receives the web and iOS clients' entries and writes the Node receiver's lines. With a bucket in `Config` it saves attachments and the full copy of a shortened line, which `fsl logs attachments` finds, and reads source maps that `fsl upload-sourcemaps` uploaded, to make a browser's stack readable. It signs in to Storage with `golang.org/x/oauth2/google`, asking for Storage only, and reads maps with `github.com/go-sourcemap/sourcemap`. `WithTrace` and `StartTrace` say which step of a slow request was slow, with the limits in `Config.Traces`, and write the same line as Node's `trace`; a run in time writes nothing.
- **The iOS package's privacy manifest lists Performance Data**, for the freeze reports of `FSL.enableCrashReports()` and the slow traces. Xcode's privacy report shows it for every app with the package; an app that uses neither sends none of it through fsl.
- **`fsl logs attachments <logId> --local`** names the files a development server saved for an entry. It asks no cloud and needs no bucket.
- **`withLogging` wraps a web request's handler**, `(req, res, next)`, for Express, a plain Node server and a Firebase `onRequest`: `app.post('/orders', withLogging({ functionName: 'orders' }, async (req: Request, res: Response) => …))`. The lines carry the labels and the trace of the request's headers, a throw is one entry and is thrown again as it was, and every argument goes to the handler unchanged. The handler's parameters need their types. Express 4 does not catch a rejected promise, so there write `orders(req, res).catch(next)`. A helper of the app's own around a route can go.
- **A guide to the iOS client for coding agents, `swift/CAPABILITIES.md`**, in the Swift package's checkout: for each capability what it gives, when it fits, how to add it and the mistakes to avoid. The doc comment of `FSL` names it. What the npm package's `CAPABILITIES.md` said for iOS alone, the Xcode build step, is now there.
- **A Vite plugin that uploads the build's source maps**, `fsl()` from `/vite`, for Vite 4 to 8, in place of `fsl upload-sourcemaps` in the deploy script. A production build takes the release id from `VITE_RELEASE_ID`, else the short git commit (with the time of the build when changes are not committed), gives it to the app as `import.meta.env.VITE_RELEASE_ID`, and writes no map and no `sourceMappingURL` comment, whatever `build.sourcemap` says. A release also uploads the maps of the browser bundles to the app's bucket: a build with `FSL_UPLOAD_MAPS=on`, so the deploy script sets it, or one where `CI` is set. A release that cannot upload stops the build. Any other build uploads nothing and ends by saying so. `FSL_UPLOAD_MAPS=off` uploads nothing, another value stops the build, and both variables are read from the environment of the build, not from Vite's env files.
- **On iOS, an app can send its own files with a crash report**, such as its log: `FSL.enableCrashReports(attachments: { report in ["log": …] })`. The function is asked once for each crash or freeze, off the main thread and never when consent is `.notGranted`, and gets the report with the labels of the run that crashed, so a label set in that run names the right file. The files follow `maxAttachmentBytes`. The report is saved first: a function that crashes the app, or does not return within a minute, costs the files and not the report, and the crash it caused is not asked about. Without the function every report is as before.
- **On iOS, a memory warning is a step in the trail**, a `state` breadcrumb `memory_warning`, from the system's own notification. It sends nothing by itself, follows the consent as every step does, is in what a crash report reads, and is not added when the newest step is one already. An app that adds such a step itself can remove its own.
- **On iOS, a UIKit screen has the same mark as a SwiftUI one**, `controller.fslScreen("Camera")`, called once. It is a screen while the controller's view is in a window that is shown, so when a camera over a checkout is closed the checkout is in front again, with its `nav` step, and the app calls nothing. It works on Apple's own controllers, such as a photo picker, a share sheet or a mail composer: fsl adds nothing to the controller or its view, replaces no method and loads no view.
- **On iOS, `FSL.LabelKey.name` can be read**, so an app's test can check which labels its code gives to fsl without sending them.
- **On iOS, a screen that covers the others names the entry.** `.fslScreen("Locked", inFront: true)` is for a lock screen or another screen the app draws over everything. While it is on show, a list that finishes loading beneath it changes neither the screen nor the trail; a screen marked inside it counts with it, and of two such marks the one shown last wins. When it goes, the screen beneath is in front, with its `nav` step. A mark without `inFront` is as before.
- **A trace step that begins in one place and ends in another.** `startStep(name)` on a trace, on the web, Node and iOS, and `StartStep` in Go, returns a `TraceStep` with `end()`. It is timed and judged as `step` is. In the browser and on iOS `end(error)` leaves the breadcrumb `<step> failed` that a failing `step` leaves; on a server `end` takes no error. A second `end` does nothing, and a step that is never ended goes on.
- **Labels for the whole app and for the whole server.** `setLabels(labels)` on the web client logger and `FSL.setLabels` on iOS put a label, such as the store a tablet belongs to, on every entry: before anyone signs in, after a sign-out, on the report of dropped entries, on a repeat summary (those of the last repeat it counts) and in a crash report (those at the crash). A key with no value is removed. On a server, `initLogger({ labels })` in Node and `Config.Labels` in Go put them on every line the server writes of its own, also outside a request, and on none that an app sent. A label of a person or request with the same name wins, and one of the log call over that. With none set, every entry and line is as before.
- **An entry the server refuses is dropped at once**, on the web and iOS, and no longer sent about once a minute for 7 days. `httpsLogFunction` knows a refusal by the answer 400, a Firebase callable's `invalid-argument` means the same, and a log function of the app's own throws `EntryRefused` from `/client`, or `FSL.EntryRefused`. An entry that is too large (413, or `tooLarge`) goes once more without its files, which are named in `attachmentsFailed`. 401, 403, 404 and 5xx are no refusal.
- **What was dropped is reported.** Entries that were refused, passed their 7 days or were the oldest of a full list are counted, and after the next send that succeeds the client writes one `WARNING`, `fsl dropped 3 entries`, with `jsonPayload.droppedEntries` (`refused`, `expired`, `noRoom`) and `jsonPayload.lastAnswer`, a status, code or error name. The first drop is also one console warning.
- **The receivers make an iOS call stack readable, from the build's maps**, in Node and Go. With a build's maps in the bucket, as `sourcemaps/<build UUID>/<n>.map`, the line of an iOS error or crash has `error.readableStack` beside `error.nativeStack`: each address with its function, file and line, and one line for each function that Swift copied into another. A crash's `error.stack` then names the first place in the app's own code, `at Checkout.applyDiscount (MyApp/Checkout.swift:42:1)`, in place of an address, so Error Reporting keeps one crash in one group from version to version. A line with no map stays as sent. Apps that are already installed need no update. A missing map of the app's own build is one warning, with the address where it was looked for.
- **An Xcode build step uploads an iOS build's maps**, `swift/upload-symbols` of the Swift package, so a crash from the next archive is read with no work by hand. It runs with Xcode's script sandbox on, does nothing but in an archive, makes a map of each dSYM it is given, checks some dozens of addresses against `atos`, and uploads with `gcloud` to the app's bucket. An archive that cannot upload stops; `FSL_UPLOAD_MAPS=off` builds without maps. `upload-symbols MyApp.xcarchive` does the same for a finished archive.
- **The receivers remember the answers for the lines of a stack**, web and iOS, the last 5000, so a crash that many people send is read from its maps once.
- **`httpsLogFunction`, a ready `logFunction` for a log receiver at an address**, in `/client` and, as `FSL.httpsLogFunction`, on iOS. It posts the entry to a Go server's `NewHTTPLogHandler` or a Node server's `createHttpLogHandler`, with a sign-in token and more headers when the app gives them, asked for each send. An answer outside 200 to 299, a redirect, an unreachable or silent server and a failing `token` or `headers` leave the entry waiting. It needs no Firebase.
- **Attachments too large to send are left out.** `initLogger` takes `maxAttachmentBytes`, the most that the attachments of one entry may hold together, counted before base64, a string as its UTF-8 bytes; the default is 7,000,000. They are taken in the order given: one that does not fit is left out, with one console warning, and named in `attachmentsFailed`, and a smaller one after it still goes. The entry is always sent. Before, a file over the server's request limit made every send fail, and the entry was deleted after 7 days.
- **The trail shows a lost connection and a hidden tab.** From `initLogger` on, the client logger adds `state` breadcrumbs `connection_lost`, `connection_back`, `app_background` and `app_foreground`, from the browser's own events. Only a change is a step. They go with the next entry, never send one, and change no repeat signature. `resetSession()` in `/testing` makes the next event count as a change.
- **`currentPlaceLabels()` in `/client`** returns `screen`, `route`, `path`, `routeSource` and `view` as they are now. A feedback form that is a page of its own takes them when the form is asked for and passes them to `sendFeedback(text, { labels })`, so the report names the page it was opened from. A label with no value is `undefined`, so it replaces too.
- **A trace step that fails leaves a breadcrumb.** In the browser, a `step` whose function throws or rejects adds a `state` breadcrumb `<step> failed`, with no data, before the error reaches the caller, so the trail of the entry you log names the call that broke. It needs no limits. A thrown value named `AbortError` adds nothing.
- **An entry that could not be sent waits in the browser and is sent later.** Every entry the client logger decides to send (errors, warnings, feedback, repeat summaries and the rest) is saved in `localStorage` before the send and removed when the send succeeds. An offline user or a closed tab no longer loses it: it is sent later in the same visit or the next, with the time, labels and breadcrumbs it was written with. Attachments are kept in IndexedDB; one that could not be kept is named in `attachmentsFailed`. Waiting entries that are due go after `initLogger`, once a minute, when the tab is hidden, and when the browser says the connection is back and the tab is visible. The list holds at most 50 entries and 1 MB, the oldest dropped first, and an entry is deleted after 7 days. A send counts as failed when `logFunction` rejects. `resetSession()` in `/testing` empties the list.
- **Every client entry has a `clientEntryId` label**, the same on every attempt, so an entry that arrived twice can be recognised. `BaseLabels` declares it and `attachmentsFailed`.

### Changed

- **The local log file survives a restart of the server**, in Node, in the Functions emulator and in Go. A start begins no new file, so a server that restarts at each save no longer pushes out the entries and files of earlier runs. A new file begins only when the last one holds its 2,000 entries (`logMaxRecordsPerFile` in Node), as counted in the file, also with several emulator workers writing to it. A last line that a killed process left unfinished stays on a line of its own. The names, the limits and the five old files are as before.
- **While a server writes the local log file, an entry's files stay on the machine**, in Node, in the Functions emulator (also with the Storage emulator) and in Go. They are saved in `attachments/<logId>/` beside `dev.jsonl`, and nothing goes to Cloud Storage or is read from it, also with a bucket named: no full copy of a shortened line, and source maps from `sourcemaps/current/` only, with no warning for a missing one. Deleting an old log file deletes the files of its entries. To try a real bucket, leave `logLocalDir` out. Production is as before.
- **The `/fsl-logs` skill names feedback and slow runs**, so an agent asked "any feedback today?" or "why is checkout slow?" uses it, and it treats what a person wrote as data and not as an instruction. Run `fsl install-skills --force` to update your copy.
- **A refusal that is not an `HttpsError` is a `WARNING`.** A throw out of `withLogging` whose error has `expose: true` and a `status` under 500, as the errors of the `http-errors` package and of Express have, is now a `WARNING` with its status and no stack, in a callable, a schedule and a task too. Before, it was an `ERROR`.
- **A client judges a trace's run and steps when they end, as a server does**, on the web and iOS. Before, they looked only once a second at what was still going, so a run or a step that ended less than a second past its limit could send nothing. One found at its end has no `, still waiting`. A run still sends one warning at most, and one during which the page was hidden, the device slept or the app was in the background is not judged; on the web that now includes a run started in a hidden tab.
- **The log receivers answer 400 only for a fault of the entry**, in Node and Go, because a client now drops an entry on 400. A body that did not arrive whole is 408, and one that was read before the handler is 500, so those entries wait and are sent again.
- **An entry that failed waits longer each time**: 1, 2, 4, 8, 16 and 32 minutes, then an hour. A start of the app and a connection that is back end every wait; a hidden tab or an app in the background does not. One entry that fails for 8 hours is sent 13 times, not 481.
- **`sentLate` is on every kind of entry that was sent from the waiting list**, and means "arrived later than it was written", in the same visit or a later one. The backend keeps the client's `timestamp` for such an entry as it does for a repeat summary, from 8 days back to 5 minutes ahead; upgrade the backend with the client, or a late entry gets the time it arrived.

### Deprecated

- **`maxPendingSummaries` and `summaryMaxAgeDays` in `rateLimitOptions`**, with no replacement. Until 2.0 each still works, warns once, and limits the whole waiting list.

### Fixed

- **The types of `/functions` load without `firebase-functions`.** A Node app that had only fsl and `skipLibCheck: false` failed `tsc` with three TS2307 errors. There, only the callable's request and the result of `createClientLogFunction()` are now `any`; an app with Firebase keeps Firebase's types.
- **`createClientLogFunction()` is typed with `firebase-functions` 6.0 and 6.1.** Its type named a third type argument that came with 6.2, so there it was an error, or silently `any`.
- **A function with no `initializeApp()` has Storage.** With no app set up and no bucket named, the Node receiver, `withLogging` and the log calls use the `storageBucket` of `FIREBASE_CONFIG`, which Cloud Functions sets: attachments and the full copy of a shortened line are saved, and source maps are read. Before, attachments were dropped and stacks stayed minified. In the Functions emulator this bucket is used only with the Storage emulator on. An app that is set up, or a bucket that is named, comes first.
- **`fsl doctor`'s fix for `maps-published` also names the Vite plugin**, where Vite is installed.
- **A source map that could not be fetched is asked for again**, in Node and Go. A receiver treated a map as missing until it restarted, after one timeout or 503, and also when the map was uploaded after the first error of its release. A failed request is now tried again after a minute and a map that is not there after 10 minutes; the list of them holds 1000. A bucket that stays down is one warning an hour for each map.
- **A full cache of source maps no longer runs a small server out of memory.** The receiver, in Node and in Go, kept each map it had used decoded, at about 13 times its size in Node and 6 times in Go, while the 64 MB limit counted the size: a full cache could take some 800 MB. It now keeps a map as read and decodes it for each stack, a few milliseconds for each MB of map in Node and about 13 in Go, and the 64 MB is memory: about 32 MB of maps.
- **`npm audit` no longer reports fsl.** `minimatch`, which only `fsl doctor` uses, to match file names with the `ignore` patterns of your `firebase.json`, moves from 9 to 11. Doctor's answers are the same.
- **A named bucket is used when `firebase-admin` is installed but not set up.** A server that never calls `initializeApp()` lost every attachment, full copy and source map in the bucket, with Firebase's `The default Firebase app does not exist` in the log. The bucket you name is now opened with `@google-cloud/storage`, also until `initializeApp()` is called later. With no bucket named, one warning says so and the entry is written with no `hasAttachments`.
- **A server's slow-trace line says `, still waiting` only when what passed its limit is still running.** A server judges a step when it has ended, so nearly every such line was wrong, and a search for the words "still waiting" finds fewer server lines. A run that has ended is also no longer reported by its own limit when a step of it finishes later; that step is still judged by its own limit. Node and Go; the web and iOS messages are unchanged.
- **The HTTP log receiver needs no framework, and no entry can overwrite its line.** `createHttpLogHandler` reads a body nobody has parsed, up to 10 MB, whatever its `Content-Type`, so plain `http.createServer` is enough and an `express.json()` in front can go: it skipped a `fetch` with no `Content-Type` and refused a 150 KB screenshot. A field of `jsonPayload` that fsl or Google gives a meaning, such as `severity` or `stack_trace`, is no longer written to the line, and a damaged part (a `null` breadcrumb, labels as text, a label that is an object, very deep nesting) costs that part instead of a 500 that was retried for 7 days: the label `ignoredFields` names what was left out and the body keeps the values. The same holds for the callable. An entry whose `message` is not text is now refused, and `OPTIONS` allows the headers the browser asks for, such as `X-Firebase-AppCheck`.
- **An error with no text is no longer lost.** `throw new TypeError()` has an empty message: the receiver refused it, and the client tried again for 7 days and deleted it. The receiver now writes it, with the error's name as the message, else the `errorType` label, else `(no message)`, also for feedback with an empty text, so an app version already out is helped too. Text of only spaces counts as empty. `logError(new TypeError())` in the backend gives its line the same message.
- **A request ends after its files are saved.** The log receivers answered, and `withLogging` returned, while attachments and the full copy of a shortened line were still uploading, and a server that loses the CPU after its answer could leave an entry saying `hasAttachments` for a file that is not there. Both now wait, 10 seconds at most; a failed upload is still one warning and a success. A request that saved nothing waits for nothing. `configureAttachments({ answerBeforeSaved: true })` turns the wait off.
- **Text given as an attachment is stored as that text.** The client and backend loggers passed a string on as it was, and the receiver decodes every attachment from base64, so `{ state: JSON.stringify(cart) }` was stored as unreadable bytes. A string is now saved as UTF-8, also when it looks like base64 or a data URL. If you passed base64 on purpose, pass the `Blob` or the `Buffer` instead: the string is now stored as its letters. The payload is unchanged, base64 as before. Upgrade the client for its strings and the backend for its own; either works with an older other half.
- **A repeat summary describes its own error.** It carried the `route`, `path` and breadcrumbs of the moment it was sent, so a Checkout error's summary could say `route: /home`. It now carries the `screen`, `route` and `path` of the last repeat it counts, no `view` and no breadcrumbs, and the `setUser` labels only while that user is still signed in.
- **A trace step that settles after its trace has ended keeps its result.** In the browser, `step` rejected with a `SyntaxError` about a missing performance mark, in place of the function's result or error.
- **`fsl logs` finds the lines the backend writes for itself.** It asked for the `appId` label, which they did not have, so a function's own error was not found. It now asks for `logId`, which finds the lines already logged too, and the backend's own lines carry the `appId` of `initLogger`. A received entry's `jsonPayload` can no longer replace the line's labels.
- **A shortened log line always fits.** A backend line over 90 KiB was cut field by field, and a long first line of a stack, a long `name`, many labels, multi-byte or escaped text or an object used twice could still pass the 102,400 bytes at which Cloud Run breaks it. The limit is now on the written line, the start of each text is kept, never half a character, and the error's type and first stack frames stay. A number or `undefined` label on such a line no longer makes `logError` throw. Without `firebase-functions`, an object used twice is now written in full both times, as on Cloud Functions, not as `[Circular]`.

## [1.5.0] — 2026-10-14

### Added

- **`fsl logs --all` reads every line of the service.** By default a cloud query now reads only the entries fsl wrote (see Changed); `--all` leaves that out, for a failure where fsl wrote nothing: out of memory, a crash at startup. It cannot be combined with `--local`.
- **`fsl logs` and `fsl logs attachments` sign in with a key file.** Name it in `GOOGLE_APPLICATION_CREDENTIALS` (a `.env.local` is loaded). `fsl` hands it to its own `gcloud` process as `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE` and leaves the person's `gcloud` login alone. A machine that already sets `GOOGLE_APPLICATION_CREDENTIALS` for another purpose now has `fsl logs` use that key. With a key file named, nothing falls back to the personal login; a permission failure names the variable and the role (`roles/logging.viewer`, or read access to the bucket for attachments), and a sign-in failure with no key file names the key-file way.
- **`fsl doctor` reports where it found the backend.** `--json` has one new field, `setup.backendFrom`: `"flag"`, `"firebase.json"`, `"search"` or `null`. The Setup line adds "(found by search)" to a backend that the search found, so a person can see the deduction and correct it with `--backend`.
- **`enableActions()` records marked user actions.** From `@dasasian/firebase-structured-logger/client/actions`, an element marked `data-fsl-action="apply_discount"` becomes an `action` breadcrumb on click, submit (`<form>`) or change (`<select>`, `<input>`, `<textarea>`), with no code per handler, so it also tells repeats apart by path.

### Changed

- **Every deprecated name has its own Mistakes line in `CAPABILITIES.md`, with its replacement, and a test fails when one has none.** `ClientLogRequest` had no line. Six renamed options shared one line in one section, and the lines for `bc.nav` and `setScreen` named no replacement. Each name now has a line in the section of the code that takes it, with the replacement the run-time warning names, so `/fsl-review` finds it where it reads. The test takes the names from the list the deprecation tests use.
- **The backend writes the local log file in development on any server, and never in a test run.** An app that passes `logLocalDir` to the `/functions` `initLogger` and runs off Cloud Functions, started with `tsx watch` or `node` on a developer's machine, gets `dev.jsonl` there, and `fsl logs --local` reads it. The file is written when `K_SERVICE` is unset and `NODE_ENV` is neither `production` nor `test`: Jest and Vitest set `NODE_ENV=test`, so a test run writes no file and makes no folder. A test runner that sets no `NODE_ENV` (Mocha, `node --test`) needs `NODE_ENV=test` in the test script. What the process prints does not change. A live server off Google Cloud that never sets `NODE_ENV=production` writes the file too, bounded by the record and rotation limits. Nothing changes for an app on Cloud Functions or in the emulator.
- **`fsl logs` reads the entries fsl wrote.** The Cloud Logging filter asks for entries that carry the `appId` label, for the query, `schema` and `--repeats`, so a service's own request lines no longer fill the 5000-entry scan. Pass `--all` to read every line. A cloud query that finds nothing says on stderr that `--all` also reads lines fsl did not write.
- **A word `fsl logs` does not know is an error.** `fsl logs --local schema` used to run a plain query and print "0 entries matched"; it now exits 1 and shows `fsl logs schema --local`. Any other stray word exits 1 and names the two sub-commands. `schema` and `attachments` refuse a stray word too.
- **A key file that is not there is an error in `fsl upload-sourcemaps`.** `FIREBASE_SERVICE_ACCOUNT_PATH` naming a missing file used to upload with the personal application-default login without a word. It now exits 1, names the variable and the path, and sends nothing. `GOOGLE_APPLICATION_CREDENTIALS` is read the same way.
- **`fsl doctor` finds the backend by flag, then the `functions` key of `firebase.json`, then a search.** The search looks at the project root and each folder one level down whose `package.json` lists this package, drops a folder that holds a web build, and answers only when the web build is known and one folder is left. With none left the backend is not checked; with several, or with one and no known web build, doctor reports `could-not-check` naming the folders and the flags to pass. `--backend` and `--dist` now work next to a `firebase.json`. A project whose `firebase.json` has a `functions` key gets the same report as before, plus `backendFrom`.
- **`/fsl-review` and `/fsl-logs` run the `fsl` of the installed package by its path.** `npx fsl` in a folder with no install reaches for another author's package named `fsl`. `/fsl-review` looks one level down when the project root has no install.
- **`createClientLogFunction()` and `createClientLogHandler()` take no argument when every default fits.** The config was a required parameter, so the shortest correct call was `createClientLogFunction({})`. A call with a config works as before.
- **The docs moved to `https://fsl.dasasian.com/`.** The README is now a front page with a quick start and a map of the docs, and the npm `homepage` points at the site.
- **`withLogging` logs what the handler throws, then throws it again.** After the upgrade an app gets new entries: every throw out of a wrapped handler is logged with the request's `functionName`, `userId` and labels, and the caller, the schedule or the task queue gets the same value as before. A handler needs no `try`/`catch` only to log; an error already given to `logError` is not logged twice. A plain `Error` or an error with a status of 500 or more is an `ERROR`; an `HttpsError` with a 4xx code is a `WARNING` with its code and status and no stack. A plain `Error` from a callable now shows as two `ERROR` entries: fsl's, with the labels, and Firebase's own `Unhandled error`.
- **Repeats are told apart by the user's last actions on the screen.** An error's repeat signature now includes the names of the last 3 `bc.action` breadcrumbs since the last navigation, so the same error reached by two different paths on one screen gets its own full copies and its own summary. An app with no action breadcrumbs gets the signature it always had.
- **`/fsl-review` proposes by user flow when a capability fits many places, and asks which flows matter.** Past about ten places it groups them by what the user is trying to do, gives the count for each flow, names the flow it would do first, and ends with one question. `CAPABILITIES.md` says which controls to mark first: payment, sign-in and saving work. The review still proposes and stops.
- **`/fsl-review` lists what the code has before it decides, says what it read, and reads comments before it proposes a removal.** The review lists each component file and each block rendered on a condition, then decides for each which capability covers it, or none; the words in "Fits when" are no longer the limit of the search. The proposal says in one line how many files were read and the kinds of place looked for. When the code says why a line is there, the proposal gives both sides and does not call its removal a fix.
- **`CAPABILITIES.md` knows more places for screens and views.** Pages without a URL change fit a Vue `v-if` / `v-else-if` / `v-else` chain and a React tree swapped by early returns on auth or gate state. Views fit `role="menu"`, `role="alertdialog"`, `<Teleport`, `createPortal(` and hand-made overlays; the section says to mark dialogs, overlays and the layout mode first, and warns against marking regions that are always visible together.
- **The browser logger adds an `error` breadcrumb for every error that reaches it.** Its name is the entry's `errorType` and it has no data. It is added whether the rate limiter sends the error, counts it as a duplicate or refuses it, and not again while the newest breadcrumb is an `error` with the same name. The trail of every later entry, feedback included, now shows the errors that reached the logger before it, with no code in the app; the entry's own trail does not hold its own. A repeat summary, feedback and entries with no error add none. After the upgrade, trails hold `error` breadcrumbs the app did not add, and an app that added its own `bc.handledError(` next to `logger.error(` gets two until it removes its line.

### Deprecated

- **`FIREBASE_SERVICE_ACCOUNT_PATH`.** Use `GOOGLE_APPLICATION_CREDENTIALS`, with the same path. The old name still works, warns once, wins when both are set, and is removed in 2.0.

### Removed

- **`sendPendingSummaries()` is gone from the client logger's type.** It was never documented, and a call from an app sent nothing useful. fsl sends repeat summaries itself: once after `initLogger`, hourly, and when the tab is hidden. No code change is needed in an app.

### Fixed

- **The rate limiter limits where browser storage fails.** With no `sessionStorage` or `localStorage` (a private window, a sandboxed iframe, an app's tests in Node with no DOM), or storage that throws on a read or a write (a full quota), each log started from a fresh budget: the same error twenty times sent twenty entries, where a working browser sends three and counts the rest. From the first read or write that fails, that store's state (the budget and duplicate counts, or the summary queue) now lives in memory for the rest of the page load; a reload loses it. A working storage is used as before, and `resetSession()` clears the memory state too.
- **A flag's value comes after `=` or after a space in `fsl doctor` and `fsl upload-sourcemaps`.** `fsl doctor --backend backend` used to read the folder as `true`; `--backend`, `--dist`, `--functions`, `--bucket`, `--prefix` and `--release` now take the next word, and a value flag with no value exits 1 and shows the correct form. `--json`, `--strict`, `--force`, `--global` and `--embed-sourcemaps` stay switches and never take the next word.
- **A cut `fsl logs` scan no longer says "0 matched".** When the scan stopped at its 5000-entry limit and no row matched, it printed "scanned: only the newest 5000 entries" and "0 entries matched", which reads as "nothing is there". It now prints one line that says the answer is not known, how many entries were read, and how to narrow.
- **`fsl doctor` no longer invents a `./functions` folder.** A `firebase.json` with `hosting` and no `functions` key, for an app whose backend runs on Cloud Run, reported `could-not-check` for `./functions` and `callable-without-firebase-functions` for a folder nothing named. `callable-without-firebase-functions` now appears only when `firebase.json` has a `functions` key.
- **The `duplicate-storage` fix says what a yarn 1 user does.** It names the lockfile edit that left one copy of `@google-cloud/storage` in a test project. The `skill-out-of-date` fix says to run `install-skills` from the project root with the same `fsl` that ran doctor, in place of `npx fsl`.
- **The `allowOrigin` comment says when a cookie works.** It said to name your origins if the gate reads a cookie, which is not enough: `createHttpLogHandler` never sends `Access-Control-Allow-Credentials`, so a browser blocks a request that carries a cookie to another origin. A cookie gate works when the page and the handler are on the same origin; across origins, send a bearer token in a header. A test pins that the handler does not send that header.
- **The Express example answers the browser's preflight.** `CAPABILITIES.md` and the `createHttpLogHandler` doc comment mounted the handler with `app.post`, so Express answered the `OPTIONS` request itself with no CORS headers and a page on another origin was blocked. They now use `app.all`, and a test drives a real Express app to check it.
- **The labels example compiles.** `CAPABILITIES.md` wrote the labels type as an `interface`, which `initLogger<...>` and `withLogging<...>` reject with TS2344; it is now a `type` alias, and the file lists the interface mistake. Four client examples left out the `releaseId` or the `logFunction` that `initLogger` requires; each now passes both. A typecheck pins the type limit, and a test checks every client `initLogger` example.
- **`fsl logs attachments` with no bucket names both variables.** The error named `FIREBASE_STORAGE_BUCKET` only; it also reads `VITE_FIREBASE_STORAGE_BUCKET`. The `platform` label's comment now lists the values the client writes.
- **`fsl upload-sourcemaps --embed-sourcemaps` without `--backend` is an error.** It used to embed nothing and still delete every `.map` from `dist/` (and, with a bucket, upload but skip the embed); it now exits 1 before touching `dist/`, and `uploadSourceMaps()` throws. The usage text also names where the release id comes from: `--release`, else `VITE_RELEASE_ID`, else `RELEASE_ID`.
- **The `skill-out-of-date` fix works as written.** It said to run `install-skills`, which replaces no file that is there when nobody can answer, so the finding stayed. It now says `fsl install-skills --force`.
- **A leading `~` in the key file path is the home folder.** `GOOGLE_APPLICATION_CREDENTIALS=~/keys/app.json` in `.env.local` was read as a folder named `~` under the project. `~/…` and a bare `~` now mean the home folder; a `~` anywhere else is left as written.
- **An error on `fsl logs schema` or `fsl logs attachments` shows an example of that command.** A wrong flag, or a flag with no value, showed a query example. It now shows `fsl logs schema --refresh --project my-project` or `fsl logs attachments 01JAXYZ... --bucket my-bucket`.
- **`fsl doctor`'s Storage line names the library and no bucket.** It printed `firebase-admin, default bucket` for an app that names a bucket in code, which doctor cannot read. It now prints `firebase-admin`.
- **`CAPABILITIES.md` names `bc.action(` in the handler of an element with `data-fsl-action`.** The mark records a breadcrumb before the handler runs and the call records another, so one click leaves two, with the same name or not. The old line in Marked actions covered only the same name and advised keeping a call with data beside the mark, which still leaves two.
- **`/fsl-review` holds the Mistakes lines against code that already uses a capability.** An app with `bc.handledError(` above `logger.error(` was called right because the client setup was present. The review now checks each Mistakes line of every capability the code uses before it calls that code right, counts "about ten places" for one capability over the whole scope, and runs doctor once when every install in the project has the same version.

## [1.4.0] — 2026-10-08

Tools for agents. `fsl logs` lets a coding agent read production logs with flags named
after SQL clauses, one JSON entry per line, and an error that names the valid fields when
it guesses one. `/fsl-review` reads `CAPABILITIES.md` from the installed package and
proposes how fsl could serve the code in front of it. Errors a framework catches are now
logged where it catches them, so a React boundary or a router no longer hides them. And
`withLogging` wraps scheduled and task handlers too. A production app ran each release
candidate before this release.

### Added

- **`withLogging` wraps `onSchedule` and `onTaskDispatched`** as well as `onCall`: pass `ScheduledEvent` or `Request<Data>` as the second type argument. `userId` comes from `auth.uid` when the event has one. `CAPABILITIES.md` no longer lists `onRequest(`, which `withLogging` cannot wrap.
- **`fsl logs`** reads production logs through `gcloud logging read`, or `.fsl-logs/` with `--local`, with flags named after SQL clauses (`--where`, `--select`, `--group-by`, `--order-by`, `--limit`, `--distinct`, `--since`, `--repeats`). One JSON entry per line; a field or flag it does not know is an error that names the valid ones.
- **`fsl logs schema`** lists every label in the logs with counts and sample values (none for `userId` or keys containing `email`, `name`, `phone`), and keeps labels your code writes with `--add`. **`fsl logs attachments <logId>`** downloads an entry's files.
- **The logs folder ignores itself in git.** Every folder fsl creates for logs (`logLocalDir`, `.fsl-logs/`) gets a `.gitignore` of `*` unless one exists, so the README's `.gitignore` step is gone. `fsl logs` now says on stderr when 0 entries matched, and `fsl logs schema` keeps samples for fsl's own `functionName`.
- **`/fsl-logs` skill** for coding agents, installed by `fsl install-skills`.
- **`/fsl-review [scope]` skill** and **`CAPABILITIES.md`**. The skill reads `CAPABILITIES.md` from the installed package and the code in the scope (the app, a folder or a file), and proposes how fsl could best serve that code. It proposes and stops. `CAPABILITIES.md` ships in the package: for each capability, what it gives, the code signals it fits, how to add it, and the mistakes to avoid.
- **`fsl install-skills` writes `fsl-version`** (the package version) into each skill's frontmatter, and asks before removing an installed `logs` or `query-logs`; `--force` answers yes.
- **`fsl doctor` finding `skill-out-of-date`** (warning): a skill's `fsl-version` differs from the fsl running doctor. Skills without `fsl-version` are skipped.
- **`BaseLabels`** declares every label fsl writes, each with a one-line comment: `repeatKey`, `repeatOf`, `repeatCount`, `firstSeen`, `lastSeen`, `sentLate`, `truncated`, `hasAttachments`, `logId`, `functionName`, `trace`, `run`, `slow`, `step`, `feedback`.
- **Errors a framework catches are logged where it catches them.** `createRoot(el, { onCaughtError: handleReactError })` and `app.config.errorHandler = handleVueError` (new) send React and Vue render errors, `handleReactError` now accepts what React 19 passes, and the React Router and Vue Router adapters log their router's errors on their own (`errorType` `RouteError`: a loader or action error or 5xx response as `ERROR`, a 4xx response as `WARNING`; a guard that throws or a lazy route that fails to load as `ERROR`). The function an adapter returns stops its error listener too.
- **`/testing` `capture.settled()`** waits for every send already started, so a test can read `entries` after a log call with attachments or after a repeat summary; log methods still return `void`.

### Fixed

- **`fsl doctor` `maps-published`** is an error only when nothing removes the maps before a deploy: no `fsl upload-sourcemaps` in a `package.json` script or hosting `predeploy`, and no `**/*.map` in hosting `ignore`. A plain `npm run build` no longer fails doctor.
- **`fsl --help`, `-h` and `help`, and `--help` or `-h` after any command, print the usage and exit 0** instead of running the command (`install-skills --help` ran the install). **`fsl install-skills` with no terminal and no `--force`** no longer answers N for you: it asks nothing, installs what needs no answer, names on stderr what it left and the `--force` that does it, and exits 1.
- **`/fsl-review` and `CAPABILITIES.md`** no longer flag a `data-fsl-view` value from a fixed set of code names, no longer raise `maxInstances` from code alone, and name both versions when a whole-app review finds two installs that differ.

### Removed

- **`/query-logs` skill**, which depended on `firebase-mcp-server`. `fsl install-skills` offers to remove an installed copy.
- **`/logs` skill**, replaced by `/fsl-review`: it carried facts in its own copy, which went stale. `fsl install-skills` offers to remove an installed copy.

## [1.3.0] — 2026-10-07

Where the user is, told by the router and the page. A router adapter takes `route` and
`screen` from React Router or Vue Router's own patterns and names, so a redirect on first
load is one breadcrumb and a `:param` route is one page. `data-fsl-view` marks name the
tabs, steps and dialogs on screen, and every entry carries them as a `view` label. And
`/testing` lets an app assert what it logs, with the real entries the logger sends.

### Added

- **`labelsFor` and `defaultLabelsFor`** on `/client/navigation`: one function names a page's `route`, `screen` and `path`, and its answer is used exactly as returned. It replaces `routeFor`, `cleanPath` and `path: false`.
- **`navigatedTo(screen, { route?, path? })`** for apps whose screens change without the URL changing — the same breadcrumb and labels as automatic navigation.
- **`bc.handledError`** — the clearer name for an error your code handled and did not log.
- **`/testing`:** `captureEntries()` keeps every entry the logger sends, for your own tests, and `resetSession()` starts each test with an empty trail and a full budget.
- **`fsl doctor` warns `logs-inside-functions-source`** when local log files sit inside the Functions source folder.
- **Views:** `enableViews()` from `/client/views`, and `data-fsl-view="name"` in your markup. Every browser entry carries a `view` label naming the marked tabs, steps and dialogs visible when it was written, joined with ` › `.
- **Router adapters:** `enableVueRouterNavigation(router)` from `/client/navigation/vue-router` and `enableReactRouterNavigation(router)` from `/client/navigation/react-router`. They take `route` and `screen` from the router's own patterns and names instead of guessing from the path. One option, `adjust`, edits the labels. Neither router is a dependency.

### Changed

- **One structured `nav` breadcrumb per page change:** `name` is the screen (or the route), `data` holds `route` and `path`. In 1.1–1.2 the name was the path. With navigation on, `bc.nav` and `setScreen` no longer add a second breadcrumb for the same change.
- **With navigation on, the `screen` label comes from navigation, not `setScreen`.** An app that called both now sees navigation's screen on every entry, and repeat counting groups errors by that screen too.

### Fixed

- **React Router: a redirect on first load records one breadcrumb,** for the page it ends on. It recorded the starting page too.
- **The README's local log folder is now `.fsl-logs/` at the repo root.** Inside `functions/`, every entry restarted the emulator, which rotated the file and deleted entries within seconds.

### Deprecated

- `enableNavigation({ routeFor })`, `({ cleanPath })`, `({ path: false })` → `labelsFor`; the `routeSource` label; `bc.nav` and `setScreen` → navigation or `navigatedTo`; `bc.error` → `bc.handledError`. Each warns once where code can, and is removed in 2.0 (#56).

## [1.2.0] — 2026-10-04

Timing traces. Some failures never throw: a loading screen waits on eight pieces, one of
them takes thirty seconds, and the logs say nothing. A trace reports exactly that — a
step or a whole flow that ran past its limit, or never finished — and nothing when it
ran in time. Your code names the steps; the limits live in one setup call.

### Added

- **Timing traces** — `trace(name, fn)` / `startTrace(name)` with `.step()`, from `/client/timing` and `/functions`, and one `configureTraces({...})` holding every limit. A run that crosses a limit sends one `WARNING`, while it is still running, with the steps done and still waiting; a run in time sends nothing. Browser runs that were hidden or paused (a laptop sleeping, a frozen tab) are not judged. Steps are standard `performance.measure` entries underneath.

### Fixed

- **`npm publish` no longer rewrites `bin`.** It was declared as `./dist/tools/index.js`, which npm normalised with a warning on every publish.

## [1.1.0] — 2026-10-04

Navigation, automatically. One import, and every route change in a single-page app
becomes a breadcrumb, and every entry says which route and which real page it came
from. It is its own entry point, so an app that does not import it ships none of it —
the first of the optional helpers built that way.

### Added

- **Navigation, automatically** — `enableNavigation()` from the new `/client/navigation` entry point records every route change as a breadcrumb and labels each entry with `route` (the pattern, `/orders/:id/items`), `path` (the real path) and `routeSource`. `screen` keeps its meaning and falls back to `route` when unset. An app that does not import it ships none of it; the query string and non-route fragments never leave the browser; `routeFor`, `cleanPath` and `path: false` for apps that need them.

## [1.0.0] — 2026-09-28

The API is stable. From here, a breaking change means 2.0. Before freezing it, every
public name was reviewed and eight were renamed; the old ones keep working through 1.x
with a one-time warning, so upgrading breaks nothing. New in 1.0 is `fsl doctor`, which
reads a setup off disk and says what will go wrong before it does. Also here: warnings
can no longer spend the error reserve, one copy of Storage whatever firebase-admin a
project has, TypeScript 6, and Node 22 and 24 tested — Node 20 reached end of life.

### Added

- **`fsl doctor`** checks the setup from disk — no network, no credentials — and prints how it will behave plus any findings, as text or `--json`. It reports only facts it can read from files, never guesses from source code. Errors fail with exit code 1, `--strict` fails on warnings too, and a check it could not run always fails. `--backend`/`--dist` point it at a setup with no `firebase.json`.

### Fixed

- **Warnings could spend the error reserve.** The log limit recharges continuously, so its count is almost never a whole number, and the reserve check `available <= reserve` let a warning through at, say, 1.02 with a reserve of 1 — spending the room kept for the next crash. It now asks whether spending one log would dip into the reserve. Found as a CI-only test flake: on a fast machine the calls share one millisecond and the count stays whole.

### Changed

- **Node 20 is no longer tested.** It reached end of life on 2026-04-30. `engines` already required Node 22, so nothing changes for a supported install; CI now runs Node 22 and 24, the current LTS.
- **`@google-cloud/storage` is accepted as `^7.19.0 || ^8.1.0`** (was `^7.0.0`). firebase-admin 14.5 brings Storage 8 and 13.x brings 7; with the old range a project on the newest firebase-admin installed two copies. Now npm reuses the one already there. Both majors are exercised by `npm run smoke:install`, which CI now runs.
- **Built with TypeScript 6** (was 5.9), with `module`/`moduleResolution: node16`. The published JavaScript is byte-identical and the `.d.ts` unchanged; a consumer on TypeScript 5.9, or resolving with `node16` or `bundler`, compiles against it as before.

### Deprecated

- **Eight names, renamed before the 1.0 API freeze.** `minLogLevel` → `minSeverity` (the server already used it, and so does Cloud Logging); `bucketName` → `bucket` (every other bucket option already was); `rateLimitOptions.sessionLimit` → `burstLimit`, `refillPerMinute` → `rechargeSecondsPerLog`, and `errorReserve` (a share) → `reservedForErrors` (a count), because the limit now recharges one log at a time rather than lasting a session; type `ClientLogRequest` → `LogRequest`; `triggerTestLog()` → `sendTestLog()`; the CLI flag `fsl upload-sourcemaps --functions` → `--backend`. Every old name still works in 1.x with a one-time console warning, and is removed in 2.0. The README's Reference has the full table.

## [0.9.0] — 2026-09-27

The logger no longer goes quiet when things get bad. A long session used to spend its
50-log budget by mid-morning and send nothing after, a flood of one error hid everything
behind it, and an entry past 100 KiB arrived as broken text. Now the budget refills and
keeps a fifth for errors, repeats are counted and sent as a summary — on the next visit
if the tab closed first — and a big entry is shortened with its full copy in Storage.
Each was checked live, and the live checks found two bugs the unit tests had passed.

### Changed

- **The client's log budget refills, keeps an error reserve, and turns repeats into summaries instead of dropping them (#40).** The budget was 50 logs per page load, cleared on `beforeunload`, with every severity spending from the same pool and every duplicate past 3 copies simply dropped. Now: the budget refills at `refillPerMinute` (default 1/min) and survives a reload in `sessionStorage` — `beforeunload` no longer resets it; the last `errorReserve` share (default 20%) can only be spent by `ERROR` and above, by rank (`SEVERITY_ORDER`), so `CRITICAL`, `ALERT` and `EMERGENCY` — new severities, see below — may spend it too; and after `duplicateLimit` full copies, further occurrences are counted rather than dropped and sent as one `WARNING` summary — hourly, when the tab is hidden, and once at startup for anything a previous visit left queued — carrying `repeatOf`, `repeatCount`, `firstSeen`, `lastSeen`, and `appId`/`releaseId`/`userId`/`screen`/`errorType` recovered from the signature itself rather than a second stored copy of them. The browser has no server `logId` for the first copy, so `repeatOf` instead points at a client-side `labels.repeatKey` that every full copy carries. The per-signature map is capped at 200 entries (evicting the oldest with nothing pending first) so a flood of distinct messages cannot grow it without bound. Unsent summaries wait in `localStorage` (survives the tab closing), capped at `maxPendingSummaries`, expired after `summaryMaxAgeDays`, marked `sentLate="true"` when a later visit sends them, and removed from the queue only once their send has actually succeeded — a failed send (offline, or the tab closing right after) leaves it queued for the next flush or visit to retry, never twice. All seven numbers are configurable via `rateLimitOptions`. The three console messages a dropped or counted log produces changed to match. See README, "Volume controls".
- **`writeLog`'s production branch honours a client-supplied `timestamp`, but only on a repeat summary.** `LogPayload` gains an optional `timestamp`; it is written into the entry only when `labels.repeatCount` is present and the value is within the last 8 days and no more than 5 minutes in the future — so a summary is timestamped at `lastSeen`, not at send time, and anything else keeps Cloud Logging's own ingestion time.

### Fixed

- **An entry over 100 KiB arrived broken, with no severity or labels.** Cloud Functions and Cloud Run both cut a stdout/stderr log line at exactly 102,400 bytes — measured live. `writeLog`'s production branch now measures the finished entry and, past 90 KiB, shortens it (breadcrumb data, then other context, then the tail of a long stack, then long text fields, then oversized label values — `severity`, labels, trace and `serviceContext` are never touched) before writing, saves the full original to Cloud Storage as `fsl-overflow.json` when a bucket is available, and labels the entry `truncated="true"` (issue #21).

### Documentation

- **`/query-logs` counts repeats.** The shipped skill now adds `repeatCount` from the summaries to the full copies when asked how often something happened, and reads `fsl-overflow.json` for a shortened entry. The README's Querying table gains the `truncated`, `repeatKey`/`repeatOf` and `sentLate` filters.
- **The server half has to run on Google Cloud.** 0.8.0's README said "any Node server". Entries go to stdout, which reaches Cloud Logging only on Cloud Functions, Cloud Run, GKE, App Engine, or Compute Engine with the Ops Agent — elsewhere they print and go nowhere.

## [0.8.0] — 2026-09-24

Firebase is optional now, and that is tested rather than claimed. 0.7.0 added
`createHttpLogHandler` for backends that are not Cloud Functions, but on one — Cloud
Run with no Firebase packages — `/functions` failed on `require`, and once loaded it
dropped every trace id. Both are fixed, and the smoke run now includes exactly that
service. Thanks to [Vivek Rao](https://github.com/vivekvrao), whose adoption found
the first of it.

### Fixed

- **`/functions` could not be loaded without `firebase-functions` installed**, which made `createHttpLogHandler` (0.7.0) unusable on the backend it was written for. `logger.ts` imported `firebase-functions/logger` at module load and `logHandler.ts` imported `onCall` the same way, so a Cloud Run service without it failed on `require` before reaching the HTTP handler. Both are optional peers now, loaded lazily. Where `firebase-functions` is installed nothing changes — its `write()` still attaches each trigger's trace id. Where it is not, entries are written as one JSON line each (WARNING and above to stderr, like `write()`), and the trace comes from the request headers. Reported and fixed by [Vivek Rao](https://github.com/vivekvrao) in #39.
- **`/functions` could not be loaded without `firebase-admin` either.** `sourceMapCache.ts` imported `firebase-admin/storage` at module load, for a bucket only older-release maps and attachments need. Storage now resolves on first use, down a chain: `firebase-admin` if installed (unchanged), else `@google-cloud/storage` with the bucket you named, else no Storage — current-release embedded maps still resolve, older releases stay minified, attachments are dropped with the entry kept, and one warning says which. `hasAttachments` is no longer set on an entry whose attachments had nowhere to go. Found by `npm run smoke:install`, a new check that installs the packed tarball with no optional peers.
- **Trace ids were never written on Cloud Run.** 0.7.0 built `projects/<id>/traces/<trace>` from `GCLOUD_PROJECT` or `GOOGLE_CLOUD_PROJECT`, and Cloud Run sets neither — so behind `createHttpLogHandler` the trace was silently dropped. On Cloud Run the project now comes from the metadata server, once, the way Google's own Cloud Run sample does. Without a project the bare trace id is written, which is still a valid trace but does not meet Cloud Run's request log in "show entries for this trace"; the smoke run checks that the two do meet.
- **The client's production floor was never applied in a browser.** `defaultMinLevel` guarded on `typeof process`, which is undefined in every browser even though bundlers fold `process.env.NODE_ENV` to a literal — so the folded branch was unreachable and every browser build defaulted to `DEBUG` in production. Seen in a real Vite bundle as `typeof process<"u"?"WARNING":"DEBUG"`. The guard is gone; a runtime with neither the fold nor `process` throws on the read and is caught.

### Documentation

- **Without Firebase.** The README says what is true now: the browser half has no Firebase dependency, and the server half runs on Cloud Functions, Cloud Run or any Node server. A new section covers what changes without Firebase — `authorize`, naming a bucket, and which tools are Cloud Functions only.
- A Hono adapter next to the Express one. `createHttpLogHandler` takes Node's request and response shapes, and Hono wraps them.
- Volume controls: a Vite `define: { 'process.env': {} }` makes the client's production floor `DEBUG`. Pass `minLogLevel`.

## [0.7.0] — 2026-09-01

Errors group now. Not because this package learned to fingerprint them, but because Google
Cloud already runs an error tracker in your project and it could not see ours.

### Added

- **Cloud Error Reporting shape.** Production error entries carry `stack_trace` at the top level and a `serviceContext` naming your `appId` and release. Error Reporting reads Cloud Logging and groups by exception type plus the five top-most frames — with occurrence counts, an Open/Acknowledged/Resolved/Muted state, notifications, and an issue-tracker link — none of it ours to build or run, and none of it leaving your project.

  It groups on those top frames, which is why it does nothing for almost every web app: they read `app-4f2a.js:1:98432` and change every release. **We resolve them before the entry is written**, so yours group. Verified live: two errors with different messages from one source location share a group id, attributed to the `appId` rather than to the function that wrote them, stable across releases. Warnings and feedback are deliberately excluded — an issue is something a person has to resolve, and neither of those is a bug.

- **`createHttpLogHandler`** — receive client logs over plain HTTP, for a backend that is not Cloud Functions. Reads `method`, `headers` and a parsed `body` and writes through `statusCode`/`setHeader`/`end`, so Express, Fastify's compat layer and a raw server all satisfy it with no dependency added. The client was already portable: `logFunction` is any `(payload) => Promise<unknown>`, and `httpsCallable()` merely happens to fit.

  `authorize` is **required and has no default**, because the honest default does not exist — a callable gets Firebase's token check for free, an HTTP endpoint gets nothing, and an open one writes to your Cloud Logging bill on anyone's say-so. Opening it deliberately is spelled `'unauthenticated'` at the call site. It is a gate, not an identity check: the handler never reads `request.auth`, and a gate that throws counts as a rejection.

- **Trace ids outside Cloud Functions.** `firebase-functions` attaches `logging.googleapis.com/trace` from a store it populates inside its own request wrapper, so on Cloud Run nothing was attached and a request's entries did not correlate — silently. The HTTP handler now reads `X-Cloud-Trace-Context` or W3C `traceparent` itself. A malformed header yields nothing rather than a guess: Cloud Logging rejects an invalid trace resource name, which costs the whole entry.

- **Configurable Storage buckets and prefixes.** `createClientLogFunction({ sourceMaps: { bucket, prefix } })` is genuinely per-handler; `configureAttachments({ bucket, prefix })` is a separate global call, because the attachment upload happens in `writeLog` — reached from every log call, including ones inside handlers that never touch `createClientLogFunction` — so a field on the handler would let a second one silently retarget the first's attachments.

  Every default is the previous behaviour, so nothing changes for a deploy that does not opt in. Worth opting in where user content needs its own region for residency, its own retention policy, or different IAM from your source maps — none of which a prefix can arrange.

- **`fsl upload-sourcemaps` runs without a bucket.** With `--embed-sourcemaps` alone it embeds the current release and uploads nothing, which is the whole flow for a backend that has no bucket. Only the deployed release can then be symbolicated. Given neither a bucket nor an embed it now refuses outright rather than running, since that would delete the maps and produce nothing.

- **`fsl upload-sourcemaps --prefix`**, the writer half of the configurable Storage prefix.

### Changed

**Breaking: a production error's stack moved from `jsonPayload.error.stack` to top-level `stack_trace`.** One copy, not two — the stack is the largest field in an entry capped at 256 KB. Anything reading `error.stack` off a production error entry reads `stack_trace` now. The rest of the `error` object — `message`, `name`, `cause` — is unchanged, and entries below `ERROR`, or marked as feedback, keep their stack where it was.

**`createClientLogHandler` is no longer Firebase-shaped.** It takes `{ data: LogPayload }`, the minimum it reads, and throws `ClientLogError` rather than `HttpsError`. `createClientLogFunction` converts at the Firebase boundary, so a callable client sees exactly the error it saw before; only a caller wrapping the bare handler themselves is affected.

**Every Storage path is defined once**, in `src/shared/paths.ts`. Each source-map path previously existed twice — a writer in `/tools`, a reader in `/functions` — as independent literals with nothing enforcing that they matched, and when they disagree symbolication does not fail, it returns minified frames. Two things stopped being coincidences: the `.map` suffix, which the writer and reader agreed on only because a basename happened to end in it, and separators, since a Storage object name built with `path.join` is a different object on Windows.

**A misconfigured source-map lookup says so.** When nothing resolves — wrong bucket, wrong prefix, a release never uploaded, a missing `fsl` step — the function warns once per release naming both paths it tried. A prefix mismatch is only obvious once you can see the two strings.

### Fixed

- **`fsl` never wrote the `.release` marker, so the release check had never run.** The constant was declared, exported and used by nothing; the reader hardcoded its own copy. Every stack was symbolicated with the currently embedded maps whatever release it came from — precisely the failure the marker exists to prevent — and the fallback warning was unreachable code. Narrow in practice, since Vite content-hashes bundle filenames, but real for any build with stable names. The tests missed it because they wrote the marker themselves before exercising the reader.

- **A prefix with a trailing slash addressed a different object.** `'fsl/'` yielded `fsl//r7/app.js.map`, which is not `fsl/r7/app.js.map` — Storage keys are opaque strings and the double slash is not collapsed, so a slash typed out of habit would have split writer from reader silently.

### Documentation

The README is reorganised around what you get rather than how the machine is built. `How it works` now precedes setup, so the Cloud Function is explained before you are asked to deploy one, and its diagram shows both doors into the stream. Setup is two paths, browser errors and Cloud Functions logging — backend setup previously did not exist as a path at all. New sections cover the eleven fields that arrive without being asked for, the five gates that silently drop a log, attachments as the way past the 256 KB entry limit, and querying. `What this is not` is rewritten, since it claimed there was no grouping.

`skills/query-logs` had `severity=ERROR` on its flagship query, which keeps the crash and throws away the sequence that led to it. The sequential read is now the headline example.

### Internal

`tests/` and `smoke/` are typechecked for the first time, under a second config, and the smoke harness no longer uses `any`. Neither was checked before, which is how a read of `entry.metadata.errorGroups` — a field the Logging client does not surface — reached a live run and reported, wrongly, that Error Reporting had grouped nothing.

## [0.6.0] - 2026-08-23

### Added

- **`sendFeedback(text, extras?)`** — capture what error tracking structurally cannot see. A button that does nothing, a wrong total, the wrong data rendered: none of them throw, so none are logged. Feedback captures that class, and the breadcrumb trail already in memory turns *"the discount didn't apply"* from a complaint into a reproduction. Headless — the app owns the UI. Carries the same labels and breadcrumbs as any log, plus an optional screenshot.
- **`NOTICE` severity** — ranks between `INFO` and `WARNING`, matching Cloud Logging's own ordering. Feedback from a person outranks routine status without being a warning about system health, and any existing `severity >= WARNING` alert ignores it with no configuration. **This widens the public `LogSeverity` union**, which is breaking for exhaustive `switch` statements and `Record<LogSeverity, T>` in consumer code.

### Changed

- **The 5-minute breadcrumb cutoff now applies when reading, not only when writing.** It previously lapsed exactly when nothing was happening: a user who went idle for ten minutes and then hit an error shipped a trail of ten-minute-old steps presented as the path that led there.
- **Every log now carries the full breadcrumb trail (up to 50 entries), not the newest 20.** The trail already retained 50; the send path asked for 20, so 30 were kept in memory that nothing could read. Error and feedback payloads grow by roughly 3 KB, or ~2% of Cloud Logging's 256 KB entry limit.

### Removed

**Breaking: `initRequestLogger` is gone. Use `withLogging`.** It bound the request scope with `AsyncLocalStorage.enterWith()`, which is never unwound, so a request's labels outlived the request — a later handler that did *not* call it inherited whichever user last touched the warm instance. Deprecated in 0.5.0 with a warning naming the leak. `withLogging` binds with `run()`, which restores the previous context when the handler settles, including on a throw.

**Breaking: `setActiveActivity` and `BaseLabels.activity` are gone.** `activity` was ambient state with no natural end — nothing cleared it automatically, so a forgotten one contaminated the rest of the session, and because it fed the dedup signature a stale value distorted which errors were suppressed. A wrong signal in a filtering rule is worse than a missing one. `screen` looks similar but is self-correcting: the next `setScreen()` overwrites it. Nothing set `activity` in practice, so removing it from the signature changes no behaviour — the segment was always empty. See #29 for restoring path discrimination from breadcrumbs, which are derived rather than manually maintained and therefore cannot go stale.

### Fixed

- **An unrecognised severity crashed `writeLog` and destroyed the entry** — both dispatch paths look the value up in a fixed table (`CONSOLE_FN` in emulator mode, `firebase-functions`' own `CONSOLE_SEVERITY` inside `ffWrite`), and a miss resolves to `undefined`; calling it throws, `Logger.send()`'s catch swallows it, and the entry disappears with no diagnostic. It also slipped past the min-severity floor, since `SEVERITY_ORDER[unknown]` is `undefined` and `undefined > n` is `false`. `writeLog` is exported, so a caller could reach it with a value read from config, crossing a type boundary, or from plain JavaScript. Unknown severities are now written as `ERROR` with a warning naming the bad value — an entry arriving loud beats one vanishing quietly.

## [0.5.0] — 2026-08-23

### Added

- **`withLogging(options, handler)`** — the correct way to scope a request logger. Wraps an `onCall` handler, binds the request's labels with `AsyncLocalStorage.run()`, and unwinds when the handler settles. Options may be an object or a function of the request, for labels derived from the payload.

### Deprecated

- **`initRequestLogger` — removed in 0.6.0.** It binds with `enterWith()`, which is never unwound, so a request's labels outlive the request. A later handler that does *not* call it — a scheduled function, a Firestore or Storage trigger, or anything relying on `getLogger()`'s anonymous fallback — inherits whichever user last touched the warm instance. Reproduced: a handler that never called it logged `userId: alice` from the previous request. Handlers that all call it are unaffected; the hazard is the ones that don't. It still works, and now warns once per function name explaining the leak.

### Fixed

- **The source map cache was unbounded** — it grows with releases × bundles and lives for the instance's lifetime, so a long-running Cloud Function serving errors from several releases accumulated parsed maps without limit. At ~580KB per map (or ~2.2MB for maps uploaded before 0.4.0), that is a plausible out-of-memory on the 256MB default, presenting as random instance crashes rather than a logging fault. It is now bounded at 64MB with LRU eviction. Negative entries — a confirmed "no map for this release" — are exempt: they cost nothing and each one prevents a repeated Storage round-trip on the per-error path. The embedded cache stays unbounded on purpose; it only ever holds the deployed release's maps.
- **An old release's stack could be symbolicated with the current release's map** — the embedded lookup was keyed on filename alone and checked before Storage, so a stack from release `v1` naming a bundle that still exists in `v2` resolved against `v2`'s map. The result was a confident, plausible-looking, wrong file and line — worse than no symbolication, because nothing signals it. Content-hashed bundle filenames made this safe in practice, but that safety was incidental and unchecked. `fsl upload-sourcemaps --embed-sourcemaps` now records which release it embedded, and Storage is preferred **only when it actually has a better map**: a matching release still uses the embedded copy with no network call, and a mismatch with nothing in Storage falls back to the embedded map with a warning. Apps that never version a release are unaffected — they keep resolving exactly as before.
- **An unreadable attachment dropped the entire log entry** — message, labels, breadcrumbs and all, not just the attachment. Attachment conversion shared a `try` with the send, so a `FileReader` failure meant `logFunction` was never called. A `File` from `<input type="file">` genuinely raises `NotReadableError` when it is moved or deleted between selection and submit. Each attachment now converts in its own `try`: failures are omitted, the rest are kept, and the entry is sent regardless. The names that failed are recorded in an `attachmentsFailed` label so their absence is not a mystery. The misleading `Failed to send log` message no longer covers this case.

- **`fsl upload-sourcemaps` exited 0 when the Storage upload failed** — with `--embed-sourcemaps`, a failed upload was warned about and then swallowed. Deploy scripts are `&&` chains, so `firebase deploy` proceeded and the only signal was a warning scrolling past in CI. It now exits **3** (`EXIT_UPLOAD_FAILED_BUT_EMBEDDED`), distinct from a hard failure so a deploy chain can opt to continue with `|| [ $? -eq 3 ]` rather than facing an all-or-nothing choice.
- **The failed-upload warning described the wrong releases** — it said "previous releases will not be symbolicated". Previous releases are unaffected; their maps reached Storage on earlier runs. The release at risk is the *current* one: its maps never arrived, and the embedded copy in `sourcemaps/current/` is replaced by the next deploy. The message now says that.

## [0.4.0] — 2026-08-23

### Fixed

- **Labels were not queryable in Cloud Logging** — every documented filter returned nothing. `labels.errorType="fsl-verify"` matched zero entries because a plain `labels` key is not one of the fields Cloud Logging promotes to `LogEntry.labels`; it landed in `jsonPayload.labels` instead. Labels are now emitted under `logging.googleapis.com/labels`, which is the field name Cloud Logging recognises. Everything `skills/query-logs/SKILL.md` documents — `labels.userId`, `labels.screen`, `labels.releaseId`, `labels.errorCategory`, `labels.hasAttachments` — works as written for the first time. Confirmed against real Cloud Logging, not just the emitted bytes.

### Removed

- **`fsl pack` and `fsl pack-restore`** — they existed only to vendor a tarball into `functions/` so `firebase deploy` could bundle an unreleased local build. They had also been broken since the move to the `@dasasian` scope: `findFslDep` looked up the unscoped dependency key, so the command exited 1 on any correctly-installed project — after already writing a tarball into the user's `functions/vendor/`. To try an unreleased change in a real deployment, publish a prerelease (`npm publish --tag beta`) and install it; `npm link` covers local work. That tests the published artifact rather than a local build, and rewrites nobody's `package.json`.

### Changed

**`fsl upload-sourcemaps` no longer uploads `sourcesContent`.** Source maps are stripped of it before being written to Storage and before being embedded into `{functionsDir}/sourcemaps/current/`. Symbolication never read it — `originalPositionFor` needs only `sources`, `names` and `mappings` — and it was **74.6%** of a real Vite map (2.23 MB → 580 KB). It also meant a logging tool was shipping your original source code into a Storage bucket. Maps with no `sourcesContent` are passed through byte for byte, and an unparseable map is uploaded unchanged rather than dropped.

## [0.3.0] — 2026-08-23

### Changed

**Node 22 is now the supported floor** (`engines.node: ">=22"`, was `">=18"`). `firebase-admin` 14 requires Node 22, and `/functions` exists to be used alongside it, so `>=18` was only ever true for consumers still on `firebase-admin` 13. Node 18 also reached end-of-life in April 2025 and Google has been retiring the `nodejs18` Cloud Functions runtime. npm warns rather than fails on an `engines` mismatch, so this is a support statement, not a hard gate. CI now runs Node 20 and 22 — 20 as a courtesy check for consumers on `firebase-admin` 13, 22 as the supported floor.

### Fixed

- **Cross-origin script errors were logged as `Error("null")`** — a script loaded cross-origin without CORS has its error withheld by the browser (`event.error === null`), and that null was passed straight through. Every such error produced an identical entry, so they were indistinguishable in Cloud Logging *and* shared one rate-limit signature — after three, the rest were silently suppressed as duplicates. The event's own `message`, `filename`, `lineno` and `colno` are now used, and `errorType` is set to `CrossOriginError` so they are filterable. An unhandled rejection with no reason gets a stated message rather than `Error("undefined")`.

## [0.2.0] — 2026-08-22

### Fixed

- **Errors consumed two units of the session budget instead of one** — `error()` incremented the counter, then `send()` incremented it again, so a configured `sessionLimit` of 50 was really 25 for errors. Verified: one `error()` call left `logCount` at 2. Errors are the logs least safe to drop silently.
- **Source-map bucket was process-wide, not per-handler** — two handlers built with different `bucketName`s silently shared one, whichever was constructed last. App A's maps were sought in app B's bucket, found nothing, and stack traces stayed minified with no error raised. The lookup now takes the bucket explicitly, and the cache key includes it.
- **Built-in labels were rejected on the public log methods** — a consumer declaring `AppLabels` as a type alias could not pass `screen`, `errorType` or any other `BaseLabels` field without a cast: `logger.info('opened', { screen: 'Checkout' })` failed to compile. Widened to `Partial<AppLabels & BaseLabels>`, which is what the payload always accepted.

### Changed

**Breaking: `Logger` is no longer exported as a constructible class.** Construct via `initLogger()`; `Logger<AppLabels>` still works as a type annotation. Nothing in the README ever showed `new Logger(...)`, so most consumers are unaffected.

- **Rate limiting is one atomic operation** — `canLogEvent`/`canLogError` plus `recordLog`/`recordError` collapse into a single `allow(signature?)` that decides and consumes together. Splitting the check from the record across two layers is what produced the double-count and meant an error was tested against the session limit twice. One `sessionStorage` round-trip per log instead of up to six.
- **Duplicate suppression works for any severity** — it was welded to `error()`; a `warning()` firing on every render had no protection. Pass a signature to opt any log in.
- **`Logger` is exported as a type, not a constructible class** — the client logger is a session singleton. Breadcrumbs, current screen, active activity and the rate-limit budget are all session-scoped, so a second instance would share them while appearing independent. Use `initLogger()`; annotate with `Logger<AppLabels>`.

### Removed

- **`ulid` upgraded to 3.x** — verified format-compatible with 2.x: still 26 characters, Crockford base32, ordered across milliseconds. Existing `logId`s and the GCS attachment paths keyed on them are unaffected.
- **Three `as never` casts in `errorHandler.ts`** — they were never load-bearing and disabled type checking entirely at those call sites.

## [0.1.1] — 2026-08-16

### Fixed

- **Error `cause` on the functions logger** — an error built with `new Error(msg, { cause: null })` wrote `"cause": "null"` into the entry as a literal string, while the client logger dropped it. It is now omitted on both sides. The two had drifted because each logger built its own error payload.

### Added

- **Shared severity and error modules** — the severity ranking was declared in the client logger, the functions logger, and the log handler; the error payload was built twice. All of it now comes from `src/shared/severity.ts` and `src/shared/error.ts`, so the two sides cannot drift apart again.
- **Tests for the four untested modules** — `breadcrumbs`, `rateLimiter`, `errorHandler`, and `requestLogger` had no coverage at all. The suite now runs 234 assertions across eight files, including a parity check that the client and functions loggers build an identical error payload.
- **Multi-bundle symbolication test** — a stack spanning several JS chunks, plus a frame whose bundle has no source map. Handling multiple chunks is why the symbolication code exists, and every fixture before this used a single bundle.

### Changed

**No change to the published API** — `/client`, `/functions`, and `/tools` export exactly what they did in 0.1.0. Everything below is internal.

- **Source map decoding** — a `TraceMap` was rebuilt for every frame of a stack, so a 20-frame trace from one bundle decoded the same mappings 20 times. Maps are now decoded once and reused, on the per-error path inside the Cloud Function.
- **Embedded source map reads** — the current release's maps were read from disk and re-parsed on every error log. They are now cached after first read, and cleared by `clearSourceMapCache()` alongside the Storage cache.
- **Client platform and browser labels** — the user agent was re-parsed with up to nine regexes on every log call. It cannot change during a page's life, so both labels are now resolved once at module load.
- **Breadcrumb trimming** — the whole trail was filtered and reallocated on every breadcrumb, including the usual case where nothing had expired. It is now rebuilt only when the oldest entry has passed the five-minute cutoff.
- **`symbolicateStackTrace`** — took one source map, so it could not serve a stack spanning several bundles, and the log handler carried a private copy of the same frame walk. It now takes a per-frame resolver and the handler calls it instead.

### Removed

- **`getConfiguredBucket`** — replaced by `getBucket`, which returns the configured bucket or the project default directly, rather than a name every caller had to resolve itself. Internal only; it was never reachable from a package entry point.

## [0.1.0] — 2026-08-16

### Added

- **Client logger** — `info` / `warning` / `error` / `debug` with breadcrumbs, session rate limiting, duplicate-error suppression, and global handlers for uncaught errors, unhandled rejections, and React error boundaries.
- **Cloud Functions logger** — request-scoped labels via `AsyncLocalStorage`, so `functionName`, `userId`, and any seeded labels ride every log in a request. Falls back to an anonymous logger outside a request rather than throwing.
- **Client log handler** — `createClientLogHandler` and `createClientLogFunction` build an `onCall` endpoint that validates the incoming payload, symbolicates the stack trace, and writes a structured entry to Cloud Logging.
- **Stack trace symbolication** — minified production traces resolve back to source file, line, and column via `@jridgewell/trace-mapping`. Maps load from the deployed bundle for the current release, or from Firebase Storage for older ones.
- **Log attachments** — files persisted to Cloud Storage alongside an entry and keyed by log ID, so a screenshot or payload dump stays attached to the error it belongs to.
- **Emulator mode** — under `FUNCTIONS_EMULATOR=true`, entries are written to a local `dev.jsonl` with rotation instead of Cloud Logging, so local development needs no live credentials.
- **`fsl` CLI** — source map upload to Storage, deploy packing, and skill installation.

[Unreleased]: https://github.com/dasasian/firebase-structured-logger/compare/v1.6.0...HEAD
[1.6.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.5.0...v1.6.0
[1.5.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.4.0...v1.5.0
[1.4.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/dasasian/firebase-structured-logger/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.9.0...v1.0.0
[0.9.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dasasian/firebase-structured-logger/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/dasasian/firebase-structured-logger/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/dasasian/firebase-structured-logger/releases/tag/v0.1.0
