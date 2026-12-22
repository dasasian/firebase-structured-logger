# The iOS client

`import FirebaseStructuredLogger`; the class is `FSL`. A Swift class and its module cannot
share a name without trouble, so they do not. The rules for every language are in the root
`CLAUDE.md`, "One product in several languages". This file holds what is different on iOS.

## No Firebase in it

The package uses Apple's frameworks only. The app passes `logFunction`, which sends a payload,
and in a Firebase app that is one line that calls the callable. So an app without Firebase can
use it, and nobody's build gains a second copy of an SDK.

iOS 17 or later, in Swift 6 language mode.

## Setup

`FSL.configure(appId:releaseId:logFunction:)`, once, at launch. `initLogger` exists only as an
unavailable, renamed declaration, so a person or an agent who types the web's name is told the
right one by the compiler. A second `configure` replaces the first, as a second `initLogger`
does on the web.

`setUser` and `clearUser` are the web's, and `clearUser` empties the trail: the next person's
report must not carry the last person's steps. Labels win in the web's order: what fsl knows,
then the user's, then the call's own.

`info` and `debug` exist, with `minSeverity`. The default floor is `DEBUG` in a debug build and
`WARNING` in a release build.

A send that fails is written to `os.Logger`, once for an entry. An app whose log function
refuses everything must not look as if it had no errors.

## An error is the app's sentence, the error, and the line that logged it

`error("sign-out failed", error)`. The sentence says what the app was doing, which the error
does not know; it is the entry's `message`. The error gives `errorType`, its domain when it is
an `NSError` or bridged to one and its type name otherwise, and `jsonPayload.error`, with its
code, its own description and its underlying error as `cause`. The error can be left out.

The file, the line and the function come from the compiler. They need no symbols and can be
read at once. An app's own wrapper around `error` must take them and pass them on, or every
error seems to come from the wrapper.

A repeat is recognised as on the web, with the error's code added: type, code, sentence, screen
and the last 3 actions. The error's own description is not in it, because it can change each
time.

**The call stack goes too, as raw addresses.** Each line holds the binary's name, the build's
UUID and the offset in it. With those three, any entry can be read later, by `fsl logs` on a
Mac that has the build's symbols, or one day by the backend. An entry sent without them can
never be read, so they are in the format from the first release.

An error thrown in a `Task` that nobody awaits is dropped by Swift. No hook hears it, and the
docs say so.

## Crash reports come from an earlier run

`enableCrashReports()` asks MetricKit for crashes and for hangs, which is Apple's word for a
freeze. The report arrives at a later launch, so it must describe the run that crashed and not
the one that sends it. That run left a record on disk: its trail, screen, labels, release and
newest log lines, written as they change, because a run that is killed gets no last word. The
last 5 are kept, and the report finds its own by the process id.

So a crash of 1.0 reported after the update to 1.1 is labelled 1.0, and its `timestamp` is the
record's last change, the nearest time anyone knows, with `sentLate`. With no record it takes
the release from the report itself, the end of the report's time range, and no trail.

The record holds a user id, so its folder is left out of backups. With crash reports off, no
record is written.

Crashlytics was considered and left out. It covers crashes and logged errors, sends at the next
launch, and takes no feedback, warnings, files or traces. An app can use it beside fsl.

## Entries wait on disk

The rule is the web's: saved, sent, then removed. A phone has room, so an entry and its
attachments are files in one folder, and an attachment is lost only with its entry. 50 entries,
50 MB in all, 7 days. The folder is left out of backups.

They go after `configure`, when the connection comes back, on the minute timer while the app is
in front, and when it goes to the background, inside a background task so that iOS lets the send
finish. An app needs no queue of its own for feedback, so `sendFeedback` sends, as on the web.

## Screens, views and actions are marks in SwiftUI

`.fslScreen(_:route:ids:)` is a place the person is in: the `screen`, `route` and `path` labels
and one `nav` step. The one in front names the entry. `.fslView(_:)` is a label only, joined in
`view`, and holds only what the app marked as a view. `.fslAction(_:)` names what a control
does and adds an `action` step before the control's own action runs, so an error that action
throws has the step in its trail.

A screen shown by UIKit is named with calls instead of a modifier.

**A step's name is a `StaticString`, and a step carries no data** but a `nav` step's route and
path. The compiler then refuses a name with an email or an id in it. The web cannot check that.

Feedback can take the screen labels of where it was opened from. The feedback form is a screen
too, and without them every report comes from `Feedback`.

## Traces

As on the web: one warning for a slow run, nothing for one in time, and the warning spends the
budget like any other. Limits are a `Duration`. Time is measured on a clock that a change of the
phone's date does not move. A run during which the app went to the background is not judged.

## Labels only a phone has

`platform` is `ios`, which Safari on an iPhone also sends; an entry with `browser` came from a
web page. `deviceModel` (`iPhone18,1`), `deviceKind` (`iPhone`) and `osVersion` are fields of
`BaseLabels`, so `fsl logs` knows them.

## Tests

`FirebaseStructuredLoggerTesting` is a second product, for an app's tests. `captureEntries()`
gives the entries that were really sent, `settled()` waits for the sends, and the test moves the
clock. It is not in the main product, so an app does not ship it.

The package's own tests need no phone and no cloud, and the shared cases run among them.

`swift/smoke/` is a small app for what no test can show: a release build on a real iPhone, a real
crash, a real log function. It is run by hand before a release that changes the iOS client, and
is in no test command, as the smoke run of the npm package is not. It sends with `URLSession`,
so it needs no Firebase, and it has one button for each thing to prove. The address of the log
function and the signing team are in a local settings file that git ignores, beside an example
file with empty values. A clone without that file builds for the Simulator and sends nowhere.
