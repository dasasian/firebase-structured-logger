# iOS smoke app

What no test can show: a release build on a real iPhone, a real crash, a real log function. It uses
the package of this repo, so it tries the code as it is. Run it by hand before a release that changes
the iOS client. It is in no test command.

## What is automatic now

`npm run smoke`, run in `typescript/`, sends from the real package through a program for the Mac
(`swift/live/`) to the Firebase function and to the Go server, and reads what Google stored:
labels, the trail, repeats and their summaries, feedback with a file, an entry sent late with its
own time, `deviceModel`, `osVersion` and `nativeStack`. `typescript/smoke/README.md` has the
details.

By hand stays what a Mac and a simulator cannot show: Apple's delivery of crash and freeze
reports, the camera, and a save while the phone is locked. The steps below
also try what the program does not: the SwiftUI marks, consent, and an entry that waits while the
app is closed.

## Set up, once

1. Copy `Config/Local.example.xcconfig` to `Config/Local.xcconfig` and fill it in. git ignores it.
2. Write the address as `https:/$()/host/path`, because `//` starts a comment in that file.
3. Leave the address empty to send nowhere. Every entry is then saved on the phone only.

## Install on an iPhone

1. On the iPhone, turn on Developer Mode (Settings, Privacy & Security).
2. In Settings, Privacy & Security, Analytics & Improvements, turn on "Share iPhone Analytics" and
   "Share With App Developers". Write down the iOS version.
3. Open `FSLSmoke.xcodeproj`, choose the iPhone, and press Run. The scheme builds Release and
   attaches no debugger.
4. Press Stop in Xcode, unplug the phone, and open the app from the Home Screen. A debugger keeps
   MetricKit from seeing a crash.
5. Keep the build's dSYM until the reports are read: a new build replaces it in DerivedData.

## The run

Every entry given to the log function is in the list at the bottom, with what became of it.

| Do | Expect |
|---|---|
| Press the five logged errors | five entries "sent", each with `error.stack` and `nativeStack` |
| Open an order, warn there, go back; open help, warn and close | `screen`, `route`, `path`, `view`, and `nav` and `action` steps in the trail |
| Turn "Refuse every send" on, send feedback, close the app, open it, turn it off, wait a minute or leave the app | the feedback arrives with `sentLate` and the time it was written |
| Choose consent pending, log an error, then granted | nothing is sent while pending, then the entry with its trail |
| Choose consent notGranted, log an error and send feedback | only the feedback, with no trail |
| Choose granted, open an order, go back, press "Freeze for 10 seconds", wait until the app answers | a freeze entry at a later launch, with no trail and no screen |
| Press "Crash", note the time, open the app again | a crash entry, at this launch or a later one |
| Open the camera, a mail and a message for a moment | for each, a warning with that `screen`, then one with `Trials`; a mail needs an account in Mail |
| Open an entry of the list, swipe back, log an error | its `screen` is `Trials`, though the screen you left has no mark |
| Turn "Refuse every send" on, press "Warn in 20 seconds", lock the phone, unlock it after half a minute, close the app, open it and turn it off | the warning, with `sentLate` and the time it was written, says the protected files were closed |
| After "Crash" | the crash entry has `log.txt`, and the name in the file is its `logFile` label |
| "Crash", then open the app twice with `-crashInFiles YES` | the first time it closes at once; the second time it stays open, and both crashes arrive with no file |

Reports arrive late. With none, open the app again after an hour, and the next day. A crash entry
must have `errorCategory: crash`, the screen and the trail of the run that crashed, `sentLate`, and a
`timestamp` of that run.

For a crash of an older release: press "Crash", then raise the version (`MARKETING_VERSION`), install
over the app and open it. The entry must carry the old `releaseId`. Keep the old build's dSYM first.

Also turn Airplane Mode on before "Crash": the report must wait and arrive when it is off.

From a Mac, `xcrun devicectl device process launch --terminate-existing --device <id> -- <bundle id> -press
crash` opens the app with launch arguments, and `device copy from` reads `Documents/sent`.

## Upload the symbol maps

The target's last build phase, "Upload symbols", runs `swift/upload-symbols`. It does nothing but in an
archive, and there `Config/Smoke.xcconfig` turns it off. To upload, set `FSL_UPLOAD_MAPS = on` and
`FIREBASE_STORAGE_BUCKET` in `Config/Local.xcconfig`, sign `gcloud` in, and use Product, Archive. For an
archive made earlier:

    FIREBASE_STORAGE_BUCKET=<bucket> swift/upload-symbols <the>.xcarchive

The log receiver must read the same bucket. A crash entry in the log then has `error.readableStack`.

## Read the stacks on the Mac

1. In the app press "Share all" and AirDrop the files to the Mac.
2. Run `python3 -I swift/smoke/symbolicate.py <the files>`.
3. Compare with the source, innermost first. An error's stack is where it was logged:

| Entry | Expected |
|---|---|
| synchronous | `restoreDraft`, `openWorkspace`, `startSyncTrial` |
| async, URLSession, JSONDecoder | `startAsyncTrial` only: the functions that threw had returned (#112) |
| deep inside async | `logAfterSuspending`, `loadProfileAndLogInside`, `refreshAccountAndLogInside` |
| crash | `decodeHeader`, `openCorruptFile`, `startCrashTrial` |
| freeze | `spinTheMainThread`, `rebuildIndex`, `startFreezeTrial` |

The `async` functions in these chains are marked `@inline(never)`. Without it the optimizer
inlines functions this small, and an inlined `async` function is missing from the stack. An
inlined synchronous function is not missing: `atos -i` brings it back.

Check that the first line of a crash's and of a freeze's `nativeStack` is the innermost function, and
that the lines resolve. A freeze's tree is the one fsl turns around.

## Without an iPhone

A Simulator build takes the launch arguments `-press syncError,crash,...` (the cases of `Trial`),
`-consent pending` and `-offline YES`. The Simulator delivers no MetricKit report, so no Simulator
result says anything about crash reports.

    xcodebuild -project swift/smoke/FSLSmoke.xcodeproj -scheme FSLSmoke -destination 'generic/platform=iOS Simulator' build

## A stack line

    <binary> <UUID> 0x<offset>[ pc]

The offset is counted from the binary's load address, so it is the same in every launch and is what
`atos -offset` takes. ` pc` marks the instruction that was running. A line without it is where a call
returns to, and a reader looks up one byte earlier, or it can name the next line or the wrong
function.
