# The Android client

The library is `com.dasasian:firebase-structured-logger` on Maven Central, the package is
`com.dasasian.fsl` and the object is `FSL`. The rules for every language are in the root
`CLAUDE.md`, "One product in several languages". Where this file says nothing, Android does what
`swift/CLAUDE.md` says for iOS: consent, labels, the order of steps and entries, the limits of the
waiting entries, feedback, traces. This file holds what is different on Android.

## No Firebase in it

The app passes `logFunction`, which sends a payload, or `FSL.httpsLogFunction(url, token, headers)`
for a server of its own. It is a `suspend` function, and a send failed when it throws. So the library
needs Kotlin's coroutines, and Compose for the marks, and nothing else: every app that is written in
Compose has both.

**Android 12 (API 31) or later.** From 12 on, Android keeps the stack of a crash in native code, so one way of
reading crashes covers every version. Before it, fsl would need a crash catcher of its own for native code.

## Setup

`FSL.configure(context, appId, releaseId, consent, logFunction)`, once, in the app's `Application`. `context` is
the one parameter that the other clients do not have: files and the connection are reached through it. The
library's own manifest asks for the internet and for the state of the network, two permissions that Android
grants without asking the person.

The default floor is `DEBUG` in an app that can be debugged and `WARNING` in any other.

`consent` has no default, as on iOS. Google Play asks an app to say what it collects, in its data safety form, and
the app answers for its libraries. The guide says which answers each part of fsl means; the answers are the
app's.

Waiting entries are files in the app's folder that is left out of backups. They go after `configure`, when the
connection comes back, on the minute timer while the app is in front, and when it goes to the background. What
Android stops there goes at the next start. fsl adds no background job: that is one more library, and an entry
that waits is not lost.

## An error is the app's sentence and the error

`FSL.error("sign-out failed", error)`. A Kotlin error carries the stack of where it was thrown, which Swift's does
not, so `error.stack` is that stack, in the form Java writes and Error Reporting reads. With no error given, it is
the stack of the call.

`errorType` is the class's name with the class it is declared in, `SaveError.DiskFull`, so that two cases of one
sealed class are two groups.

**The names of errors are never shortened.** The library brings a rule for R8, the tool that shortens names in a
release build, that keeps the name of every class that is a `Throwable`. The name is a label, a step in the trail,
and part of what tells repeats apart, all written on the phone. Shortened, each would change with every build,
and the server would have to repair it in all those places.

A cancelled call is a `CancellationException`, and is no failure of a step.

## Crashes and freezes

`FSL.enableCrashReports()`, the same call as on iOS. What it hears comes from two places, and each kind from one
of them only, or a crash would arrive twice.

| What ended the app | Read from | When |
|---|---|---|
| an error in Kotlin or Java that nothing caught | the handler that fsl sets for uncaught errors | as the app dies |
| the app not responding, a crash in native code | Android's own record, `ApplicationExitInfo` | at the next start |

**An uncaught error is saved as it happens,** with its trail, its place, its labels and its files, and sent at the
next start, with its own time and `sentLate`. Nothing is sent as the app dies: the process has moments left. The
handler then calls the one that was there before it, so another crash tool and Android's own dialog work as
without fsl.

**The other two are matched to the run that ended,** by its process id, from the record of each run that iOS keeps
too. The entry has that run's trail, place, labels and release, and the time that Android gives. A record that
was read is not read again.

A crash and a freeze are both an `ERROR`, because a freeze is in Android's record only when it ended the app. So
there is no `hangSeverity`, which iOS has for a freeze that the app came back from. One that the person waited out
is not reported.

`attachments` is the function that iOS has, asked at the next start under the same rules.

## Release builds

R8 renames the code of a release build and moves its lines, and writes a mapping file that says how. It is what a
source map is to a web build, so the design is the root `CLAUDE.md`'s, "The build uploads its maps". The app adds
one Gradle plugin, `com.dasasian.fsl`, and names the bucket.

**The plugin gives each build an id,** puts it in the app, and uploads the build's map to
`sourcemaps/<build id>/`. The entry carries the id, and the receiver, Node and Go, finds the map by it. The release id cannot do
that: two builds of one version can differ.

**Only an app bundle uploads.** Google Play takes a bundle, and nobody needs one otherwise, so it is what an archive
is on iOS. A release APK is often a trial on one's own phone and uploads nothing, and the plugin says so in one
line. An app that is given out as an APK sets `FSL_UPLOAD_MAPS=on`; `off` stops a bundle's upload. A bundle whose
map cannot be uploaded stops the build.

**The map is converted to a source map when it is uploaded,** as a dSYM is, so that Node and Go read one format. This
is to be proven before anything else is built, on a real R8 build. What it must hold:

- One line of the release can be several calls, because R8 puts a function's code inside its caller.
- R8 can move code that repeats into a function of its own. The line in it is known only with the line that
  called it.
- A frame that R8 made itself is left out.

If the format cannot hold one of these, the receiver reads R8's own file, and this section changes.

## Screens, views and actions are marks

`Modifier.fslScreen("Checkout")` is a place the person is in and `Modifier.fslView("Discount sheet")` is a label only,
with the rules of iOS: the screen in front names the entry, and the one beneath is in front again when it goes.

**An action is named on the function that runs it:** `onClick = fslAction("tap_pay") { pay() }`. It adds the step and
then runs the app's code, so an error thrown there has the step in its trail. iOS needs a form of `Button` and one of
`Binding`; in Compose every control takes a function, so one form serves a button, a switch and the
app's own controls.

fsl does not listen to a router yet. Google has two, Navigation 2 and Navigation 3, which work differently, and the
marks work with both and with none. A listener comes when an app that uses fsl has chosen one, as an addition: the
marks stay.

Kotlin has no type for a text that is fixed in the code, so the guide says what Swift's compiler enforces: a step's
name holds no id and no person's data.

## Labels only a phone has

`platform` is `android`, with `deviceModel` and `osVersion`, as on iOS.

## Tests

The logic is plain Kotlin and is tested on the Mac with no emulator, the shared cases among it. What only Android has
runs on an emulator: the marks, a real crash, a real freeze, the connection, the background. Before a release that is
Android 12 and the newest one.

`firebase-structured-logger-testing` is a library of its own for an app's tests, with `captureEntries()`, `settled()`
and `resetSession()`. A test pins every public name.

## Publishing

Maven Central, signed, by the maintainer and never from a script that runs by itself. A version there cannot be
changed or removed, so a fault is fixed in the next one. The version is the one of all of fsl, and a release candidate
is `X.Y.Z-rc.N`, which an app gets only when it names it.
