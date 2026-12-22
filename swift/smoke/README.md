# iOS trial and smoke app

A small app for what no test can show: a release build on a real iPhone. It answers the
questions of issue #107. It is not the package.

## Set up, once

1. Copy `Config/Local.example.xcconfig` to `Config/Local.xcconfig` and fill it in. git ignores it.
2. Write the address as `https:/$()/host/path`, because `//` starts a comment in that file.
3. Leave the address empty to send nowhere. Everything can still be shared off the phone.

## Install on an iPhone

1. On the iPhone, turn on Developer Mode (Settings, Privacy & Security).
2. Open `FSLSmoke.xcodeproj`, choose the iPhone, and press Run. The scheme builds Release
   and attaches no debugger.
3. Press Stop in Xcode, unplug the phone, and open the app from the Home Screen. A debugger
   keeps MetricKit from seeing a crash.
4. Do not change the code and build again until you have read the reports. The new build
   replaces the dSYM in DerivedData.

## Before you press anything

1. On the iPhone open Settings, Privacy & Security, Analytics & Improvements. Turn on
   "Share iPhone Analytics" and "Share With App Developers". Write down the iOS version.

## Logged errors (questions 2, 6 and 7)

1. Leave the switch "Record where errors are thrown" on.
2. Press "Log an error (synchronous)", "... thrown deep in async", "Real URLSession failure",
   "Real JSONDecoder failure" and "Log from deep inside async".
3. Press "Shape 1", "Shape 2" and "Shape 3". Each row must say "sent".
4. Press "Measure the cost of a throw" and wait for its row. Turn the switch off, close the app
   from the app switcher, open it, and measure again: off at launch, nothing is installed.
5. Press "... thrown deep in async" once with the switch off. Its entry has no `thrownStack`.
6. In the Google Cloud console open Error Reporting. Write down which of the three messages
   ("smoke: shape one line", "... raw addresses", "... report location") have a group, and
   what each group shows as its location.

## Crash and freeze (questions 1 and 4)

1. Turn on Airplane Mode.
2. Press "Freeze for 10 seconds". Wait until the app answers again.
3. Press "Crash". Note the time.
4. Open the app again. Note which "MetricKit report" rows are there and their arrival times.
   If there are none, open it again after an hour, and again the next day.
5. Turn off Airplane Mode and press "Send again".

## Analytics off (question 3)

1. Turn off both analytics settings.
2. Press "Crash" once. Open the app again, and again the next day.
3. Note whether a new report row appeared.

## Read the results on the Mac (questions 1, 2 and 5)

1. In the app press "Share all" and AirDrop the files to the Mac.
2. Run `python3 -I swift/smoke/symbolicate.py <the files>`.
3. Compare with the source. `error.stack` is where the error was logged, `error.thrownStack`
   where it was thrown. Innermost first:

| Button | `stack` (logged) | `thrownStack` |
|---|---|---|
| synchronous | `restoreDraft`, `openWorkspace`, `startSyncTrial` | `readDraft`, then the same three |
| async, URLSession, JSONDecoder | `startAsyncTrial` only: the others had returned | `fetchFromServer`, `loadProfile`, `refreshAccount`, `startAsyncTrial` |
| deep inside async | `logAfterSuspending`, `loadProfileAndLogInside`, `refreshAccountAndLogInside` | none: it was never thrown |
| crash | `decodeHeader`, `openCorruptFile`, `startCrashTrial` | |
| freeze | `spinTheMainThread`, `rebuildIndex`, `startFreezeTrial` | |

The `async` functions in these chains are marked `@inline(never)`. Without it the optimizer
inlines functions this small, and an inlined `async` function is missing from both stacks. An
inlined synchronous function is not missing: `atos -i` brings it back.

In a report, check `context.offsetRule` in the report's entry. It says which reading of
MetricKit's offset field fitted. Check also that the first line of each stack is the
innermost function, which the app assumes.

From iOS 27 both MetricKit APIs run, so one crash can give two report rows: `delivered` or
`past` from the old one, `newAPI` from the new one. Note which of them arrive.

## A stack line

    <binary> <UUID> 0x<offset>[ pc]

The offset is counted from the binary's load address, so it is the same in every launch and
is what `atos -offset` takes. ` pc` marks the instruction that was running. A line without it
is where a call returns to, and a reader looks up one byte earlier, or it can name the next
line or the wrong function.

## Which stack belongs to which error

`ThrowHook.c` hangs the stack on the thrown error object, so it lives exactly as long as the
error. It gives none rather than a doubtful one: for an error that was never thrown, a typed
throw, an error cast to its own type before logging, and an object thrown again from somewhere
that does not look like it passing up. Check a change to it with
`join-cases/run.sh <simulator udid> <iOS version>`.

## Without an iPhone

A Simulator build takes `-press syncError,crash,...` (the cases of `Trial`) and
`-report <file.json>`, which is received as a MetricKit report.
`fixtures/made-up-mx-report.json` is made up. No Simulator result answers a question.
