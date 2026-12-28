# Smoke test

A manual, pre-release check that writes real log entries through deployed Cloud
Functions and queries them back. It exists to test the one contract nothing else
can reach:

```
our code  ->  stdout JSON       tests/productionOutput.ts proves this, in CI
stdout    ->  queryable entry   only observable from deployed compute
```

`labels` arriving at Google as a top-level key does not guarantee it becomes an
**entry label** you can filter on. That mapping took real trial and error, and
"structured, queryable entries" is the product promise — so it should not rest
on nothing.

**Not part of `npm test`.** Needs credentials, a deploy, and a minute of
ingestion lag.

## Setup

Run every command here from `typescript/`.

Needs your own Firebase project on Blaze. Project ids and bucket names are not
committed — copy `.env.example` to `.env.local` and fill it in.

```
cp smoke/.env.example smoke/.env.local     # then edit
cp smoke/.env.example smoke/functions/.env # bucket + app id only
gcloud auth application-default login
```

Blaze is required because deploying a function needs Cloud Build, Artifact
Registry and Cloud Storage enabled — not because of cost. Usage sits inside the
free tier.

## Running

```
npm run smoke:deploy       # packs the WORKING TREE, deploys the functions
npm run smoke:deploy:run   # packs the WORKING TREE, deploys the Cloud Run service
npm run smoke:deploy:go    # builds the WORKING TREE, deploys the Go Cloud Run service
npm run smoke:local        # no cloud: tries the checks against servers on this machine
npm run smoke              # invokes, waits for ingestion, asserts, cleans up
npm run smoke:install      # no cloud: installs the tarball with no optional peers
```

All of them pass `--project` explicitly. Nothing here relies on `.firebaserc` or on
whatever project the Firebase CLI or gcloud last considered active.

## The Cloud Run leg

One list of checks runs against two Cloud Run services, one for each server language, so a
difference between them fails the run:

| Service | Server | Deploy |
|---|---|---|
| `fsl-cloudrun-smoke` | `smoke/cloudrun/`, plain `http`, **no `firebase-functions` and no `firebase-admin`** | `npm run smoke:deploy:run` |
| `fsl-cloudrun-go-smoke` | `../go/smoke/`, plain `net/http` | `npm run smoke:deploy:go` |

Both are built from the working tree. Each serves `/fsl-client-logs`, the receiver of the apps'
entries, and `/work`, a request that logs a line of its own with a file and runs one trace with
a slow step. On both, `/work` is a wrapped web request (`withLogging` around `(req, res)`), and
its lines must carry the trace of Cloud Run's request log. The Node one proves the
fallback paths too: JSON lines instead of `write()`, and Storage through
`@google-cloud/storage` with a named bucket (#39). The Go one is the only place its sign-in
to Storage runs for real.

The checks: the answer; the file there when the answer has come, for a small entry, for one
of 150 KB with its full copy, and for the server's own line; the one `WARNING` of the slow
step, with its message, labels and `timing`; the trace; the group in Error
Reporting; a stack read with a map from Storage; a forged field and `ignoredFields`; an error
with no text; and `fsl logs attachments` downloading the file.

The trace check asserts what the console does: `trace="projects/<p>/traces/<id>"` must
find both our entry and Cloud Run's own request log. That is how the bare-id idea was
ruled out: Cloud Logging stores the bare id as written, so it never meets the
request log. Neither service sets a project variable, so it also proves the lookup on the
metadata server.

The services are private (`--no-allow-unauthenticated`); the run calls them with
`gcloud auth print-identity-token`. The first deploy creates an Artifact Registry
repository and runs Cloud Build, both inside the free tier at this size. A deploy
can fail once with "Resource readiness deadline exceeded" and no container logs;
that is on Google's side, and deploying again worked.

## The function with no `initializeApp()`

`fslSmokeNoApp` runs in a process that never calls `initializeApp()`, and fails the call if a
default app is there. An attachment sent through it must be in the project's default bucket,
which `FSL_SMOKE_BUCKET` names.

## The big-entry and repeat-summary legs

**A 300 KB entry** goes through the callable. Cloud Functions and Cloud Run cut a log
line at 102,400 bytes, and past that the entry arrives as broken text with no severity
or labels — measured with a throwaway experiment, 99 KB whole and 100 KB broken, on both.
The leg asserts the entry arrives as JSON, marked `truncated`, with its stack resolved
and the whole original in the bucket as `fsl-overflow.json`.

**A repeat summary stamped two hours back**, and a plain WARNING carrying the same stamp.
The summary must be filed at its own time and the plain entry at the server's. This is
the leg that found both of these, after the unit suites had passed:

- An RFC 3339 string under `timestamp` is ignored. Cloud Logging's agent reads a
  `{ seconds, nanos }` object, a `timestampSeconds`/`timestampNanos` pair, or a `time`
  string — nothing else.
- An entry whose body is only `message` is filed as `textPayload`, so a
  `jsonPayload.message` filter never finds it. Give every entry a second field.

## The real clients

Every other leg posts a payload the harness built by hand. This one runs the real loggers from
the working tree: the web's `/client` in jsdom (`smoke/realClient.ts`), the iOS package in a
small program for the Mac (`../swift/live/`), and the Android library in a small app on an emulator
(`../kotlin/live/`). So what a client decides (which copy is a repeat,
what a summary carries, which breadcrumbs go with an entry) is checked where it ends up: in
Cloud Logging.

Each client sends to both receivers, so there are six runs, each with a `smokeRunId` of its own:

| Receiver | How the entry is sent |
|---|---|
| the callable `fslSmokeClient` | a POST of the callable's `{data}` form |
| the Go service, `/fsl-client-logs` | `httpsLogFunction`, with the identity token of `gcloud` |

In each run one user reaches the same error on one screen by two paths, four times each:

| Path | First action |
|---|---|
| A | `apply_discount` |
| B | `edit_quantity`, on the web a click on a `data-fsl-action` button |

Both paths end with `tap_place_order`, and every attempt starts by arriving on the screen, as a
user does: the signature holds the last 3 `action` breadcrumbs since the last `nav` one, so
without the arrival the actions of attempt 1 and attempts 2 to 4 differ. Then the user sends
feedback with a file, and one warning is logged whose first send the program refuses, so fsl
sends it again later.

`smoke/checks.ts` holds one list of checks for all six runs: the 10 entries and their labels,
6 full copies under 2 `repeatKey`s with each path's actions, 2 summaries filed at their
`lastSeen`, the feedback with its trail and its saved file, and the late entry marked
`sentLate` and filed at the time it was written. A run of the Android app has an eleventh entry, its crash.
For iOS alone it also checks `platform`,
`deviceModel`, `osVersion` and `nativeStack`.

Each client is a child process (`smoke/clientRuns.ts`). The address and the token go in through
the environment and are scrubbed from anything the child printed. The iOS program gets a home
folder of its own (`CFFIXED_USER_HOME`), so its waiting entries never go into your Library, and
it stops before it logs anything when that did not work. The clients start at the beginning of
the run and are read at its end, so Google's delay is waited for once. The web client needs 10
seconds. The iOS client needs a minute: with `summaryIntervalMinutes: 0` its summaries and its
late entry go on fsl's minute timer, because a Mac has no background to go to.

On a machine that is no Mac or has no Swift, the iOS client is reported as `NOT RUN`, and the
results line counts it. It is never counted as passed.

The Android app is a release build, shortened by R8 (`smoke/androidClient.ts` builds it and starts it).
The run starts an emulator of its own with no window, whose disk is thrown away, and stops it at the end.
It takes the last one that `emulator -list-avds` names in alphabetical order, or the one in `FSL_SMOKE_AVD`.
The app visits, goes to the background, which sends its summaries, and is then killed and started again,
which sends its late entry. The visit ends with an error that nothing catches, which `enableCrashReports()`
sends after the restart. For Android alone the checks look for `platform`, `deviceModel`, `osVersion`,
an error class that kept its name, a stack that the receiver read with the R8 map that this build uploaded to the
bucket with `gcloud`, and that crash with its trail. It needs the Android SDK
(`ANDROID_HOME`, or its usual place on a Mac), Java (`JAVA_HOME`, or Homebrew's) and an emulator; without one
of them the Android client is reported as `NOT RUN`.

What the Android app does not try: the marks, a freeze, a crash in native code, and a real Firebase callable, whose form it
posts by hand as the iOS program does.

What the iOS program does not try: the SwiftUI marks (`.fslScreen`, `.fslView`, `fslAction:`),
the summaries that go when an app goes to the background, and crash reports.

## The Vite plugin

A small app is built with the working tree's `fsl()` and real Vite, as a release builds it, so an upload that
fails ends the run. Its map goes to the real bucket under a release of its own. The built page then
throws, and its minified stack is sent to the callable, which has to read that map: the entry must name
`src/checkout.ts:2`. The sign-in is the machine's application-default credentials. The maps are deleted
at the end of the run.

## Try the checks without a deploy

```
npm run smoke:local
```

The same clients send to the Go smoke server and to a stand-in for the callable, `/work` of both
Cloud Run servers is called, Storage is a small server on this machine, and the checks read the
lines the servers print. Then each thing the checks look for is broken in turn, and its check
has to fail. It needs Go, takes about a minute and a half and sends nothing to Google. It shows
nothing about what Google does with a line.

It also checks the local log file. Each request a client sends goes to a second callable stand-in
and Go server too, which have a log folder. Those two are restarted 7 times, one entry logged
after each start, and then `fsl logs --local` has to find each client's feedback and
`fsl logs attachments --local` its file, with the bytes the client sent. The stand-in Storage
must have got nothing from them.

## The thrown-error leg

`withLogging` logs what a handler throws and throws it again. A unit test drives it with
a request the test made, so it cannot show the part that only a deployed callable has:
Firebase's own wrapper, which answers the caller and writes its own `Unhandled error`
entry. This leg calls `fslSmokeThrows`, a callable whose handler throws what the caller
asks for, three times. Each call's message holds the run id.

| Call | The handler | The caller gets | Entries that hold the message |
|---|---|---|---|
| `plain` | throws `new Error(message)` | 500, `INTERNAL` | 2: fsl's `ERROR` with `functionName` and `smokeRunId`, and Firebase's `Unhandled error` with neither |
| `refusal` | throws `new HttpsError('permission-denied', message)` | 403, `PERMISSION_DENIED` | 1: fsl's `WARNING` with `context.code` and `context.status`, and no error payload |
| `logged` | catches, calls `logError(err)`, throws the same error | 500, `INTERNAL` | 2, not 3: fsl's `ERROR` from `logError`, and Firebase's |

The caller's answer is asserted too, because `withLogging` promises to throw the same
value again: a changed error would change the status or the code. The entries are found
by a text search for the message, not by a label: Firebase's entry has no fsl label, and
a label filter would hide the very entry the leg is there to count. The search keeps to
entries the function itself wrote (`resource.type="cloud_run_revision"`): Cloud Error
Reporting writes a `NOTICE` of its own to its `insights` log when it sees a new error
group, and that entry quotes the message (seen live: a third entry for one call). The leg waits a short
time (10 seconds) after the expected count arrives, reads once more, and asserts on that
last read, so a late third entry is seen. The leg runs last, so its entries (they hold the
run id too) do not change what the older legs wait for.

## What the deployed fixture covers

`functions/sourcemaps/current/` ships an embedded map for release
`smoke-embedded`, alongside a `.release` marker. Every run uses a unique
release id, so a stack naming that bundle is a genuine mismatch — which
exercises the release-aware resolution added for #20: the marker is read, the
mismatch detected, Storage consulted, and the embedded map used as a fallback.

That also strengthens the Storage assertion. Before the fixture existed the
embedded lookup missed trivially because nothing was deployed; now there ARE
embedded maps, so resolving a run's own release proves the lookup genuinely fell
through to Storage rather than reusing whatever shipped.

## Notes on the design

**Both deploys pack the working tree**, so a run tests the code about to ship,
before it reaches npm. What a consumer installs from npm (the exports map, the
files in the tarball, the peer dependencies) is `npm run smoke:install`'s job:
it packs the tarball and installs it in an empty directory with no cloud. The
functions keep no lockfile, because a local tarball's hash changes at every pack.

**Every run generates a ULID** and tags every entry with it. Without that, a
second run would match the first run's entries and pass for the wrong reason.

**The broad query matches on the run id in the payload text, not on labels.**
If it filtered on labels and found nothing, we could not tell "labels were not
promoted" from "nothing was logged". The label filter is asserted separately, as
a *result*.

**Absence is never asserted.** You cannot prove an entry will not arrive, only
that it has not arrived yet — a slow ingestion is indistinguishable from a
correct drop. Anything about entries *not* being written stays in the unit
suites, where it is deterministic.

**Symbolication here uses the Storage path on purpose.** The release id is
unique per run, so no embedded map exists and the lookup must fall through to
`loadStorageSourceMap` — the old-release branch that runs when a user on a stale
build hits an error. The embedded path is covered by
`tests/handlerSymbolication.ts` with no cloud at all.

**The deployed callables are publicly invokable**, as Firebase callables
normally are. `maxInstances: 1` caps the blast radius, and the project is
disposable — but do not point this at a project you care about.
