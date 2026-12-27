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

The default floor is `DEBUG` in an app that can be debugged and `WARNING` in any other. `minSeverity`,
`rateLimitOptions` and `maxAttachmentBytes` are optional, as on iOS. An entry's attachments are taken in the
order the app gives them, as on the web. `logFunction` is called off the main thread, one entry at a time.

Before `configure`, a step is kept and an entry is dropped, with one line in logcat. So the unit test of an
app, which has no `Context`, can call fsl and nothing fails.

**A label is named by a text,** `labels = mapOf("orderId" to id)`. There is no `LabelKey`, which iOS has so
that a declared name can be written `.orderId`: a `const val` does that in Kotlin. A `null` value means "no
value". `context` is read as the call is made: texts, numbers, booleans, `null`, maps and lists stay what they
are, and anything else is sent as its `toString()`.

`consent` has no default, as on iOS. Google Play asks an app to say what it collects, in its data safety form, and
the app answers for its libraries. The guide says which answers each part of fsl means; the answers are the
app's.

Waiting entries are files in the app's folder that is left out of backups. They go after `configure`, when the
connection comes back, on the minute timer while the app is in front, and when it goes to the background. What
Android stops there goes at the next start. fsl adds no background job: that is one more library, and an entry
that waits is not lost.

The folder is `com.dasasian.fsl/waiting` under `noBackupFilesDir`. **A process of the app's other than its main
one has a folder of its own,** `waiting-<process name>`: two processes on one folder would delete each other's
files and send entries twice. An entry that such a process left goes when that process next starts.

**"In front" is one of the app's activities being started.** The first start of a run is the launch and no step,
and an activity that is made anew for a new configuration never left. A run that began with no activity, for a
push say, is not known to be out of sight, so its minute timer runs.

**Short memory is `onLowMemory`, and `onTrimMemory` with `RUNNING_LOW`, `RUNNING_CRITICAL` or `COMPLETE`.** The
other levels say only that the app went out of sight. From Android 14 on the system sends none of the three, so
there `memory_warning` comes from `onLowMemory` alone, which Android promises for no case.

A callable's refusal is a `FirebaseFunctionsException` with the code `INVALID_ARGUMENT`, known by its class name
and read with no Firebase, so the library's R8 rules keep its `getCode`. Its 413 cannot be told from another
failure.

`httpsLogFunction` uses `HttpURLConnection` and gives a server a minute in which nothing moves, as on iOS, while
the body is written too. An app that sends to a plain `http` address allows it in its own manifest.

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

With no error given, `errorType` is `Error`, as on the web, and the stack begins `java.lang.Error: <sentence>`
and goes on with the calls, the app's own first. An error's `message` is the error's own, and its `errorType` where
it has none. There is no `nativeStack`, and no file or line parameter: the stack has them.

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

**R8 names each build itself, and fsl uses that name.** It writes the build's id into its mapping file and into every
shortened line of a stack, `at h6.f(r8-map-id-2ee5…:3)`. So the plugin only uploads, to `sourcemaps/<id>/`, the
app holds nothing for it, and the payload has no field for it: the receiver, Node and Go, reads the id from the stack.
The release id cannot do that: two builds of one version can differ.

**Only an app bundle uploads.** Google Play takes a bundle, and nobody needs one otherwise, so it is what an archive
is on iOS. A release APK is often a trial on one's own phone and uploads nothing, and the plugin says so in one
line. An app that is given out as an APK sets `FSL_UPLOAD_MAPS=on`; `off` stops a bundle's upload. A bundle whose
map cannot be uploaded stops the build.

**The map stays R8's own and is uploaded in 256 pieces.** A source map finds a position in a file. A line of an Android
stack gives a class, a method and a line, so no position is there to look up, and a conversion would have to invent
one. The section of a class goes to the piece that a hash of its shortened name gives, and the receiver opens only the
pieces that a stack needs. For a map of 15.7 MB half the pieces are under 28 KB, and the largest is about 1 MB. A piece
also holds the source file of each class that its lines refer to, which can be in another piece.

What the reader holds to, as Google's `retrace` does:

- One line of the release can be several calls, because R8 puts a function's code inside its caller. They are written
  innermost first.
- R8 can move code that repeats into a function of its own. The line in it is known only with the line that
  called it, so it is carried to the next line of the stack.
- A frame that R8 made itself is left out.
- An original line 0 means that no line is known. A class with no source file gets the file its name suggests.

A trial reader gave what `retrace` gives for 103,983 of 104,460 lines. The others are placeholder positions of
moved code, which no real stack holds. R8's rule for a `NullPointerException` (`rewriteFrame`) is not tried yet.

## Screens, views and actions are marks

`Modifier.fslScreen("Checkout")` is a place the person is in and `Modifier.fslView("Discount sheet")` is a label only,
with the rules of iOS: the screen in front names the entry, and the one beneath is in front again when it goes.

**An action is named on the function that runs it:** `onClick = fslAction("tap_pay") { pay() }`. It adds the step and
then runs the app's code, so an error thrown there has the step in its trail. iOS needs a form of `Button` and one of
`Binding`; in Compose every control takes a function, so one form serves a button, a switch and the
app's own controls.

**A router names its screens once it is connected,** as on the web: opening order 42 gives `screen: Order`,
`route: /order/:id` and `path: /order/42`, with one `nav` step. Google has two routers, and each has a small library
of its own here, so an app that uses neither carries nothing for it. Navigation 2 tells a listener of each change.
In Navigation 3 the app owns the list of open screens, so fsl marks each screen as it is shown. The marks work with
both and with none, and stay for what a router does not know: a sheet, a lock screen. A mark inside a router's
screen names the entry, as the innermost screen always does.

To be proven on a release build before the names are settled: R8 shortens class names, and a screen that is named by
its class must not arrive as `b3`. Nor may a back gesture that is taken back, or a screen that a redirect passes
through, leave a step.

Kotlin has no type for a text that is fixed in the code, so the guide says what Swift's compiler enforces: a step's
name holds no id and no person's data.

The model of what is on show is in the library before the marks are, and the shared cases drive it: screens and
views told apart by an id, each with the ids it is inside, and a screen that covers the others. The step of a new
screen waits for the turn of the main thread to end, so screens that change places in one turn leave one step.

## Labels only a phone has

`platform` is `android`, with `deviceModel` and `osVersion`, as on iOS.

## Tests

The logic is plain Kotlin and is tested on the Mac with no emulator, the shared cases among it. What only Android has
runs on an emulator: the marks, a real crash, a real freeze, the connection, the background. Before a release that is
Android 12 and the newest one.

**The live test runs the real library too.** `live/` is a small app, no part of what is published, that `npm run smoke`
and `npm run smoke:local` build and start beside the web and the iOS client. It does what they do, sends through the
Firebase function and to the Go server, and is held against the same list of checks. It is a release build, shortened
by R8, because that is what people have: the checks for Android alone are `platform`, `deviceModel`, `osVersion`, an
error class that kept its name, and a stack that names its build. The run starts an emulator of its own, with no
window, whose disk is thrown away, and stops it at the end; a phone or an emulator that is open is not touched.

The app goes to the background, which sends its summaries, and is then killed and started again, which sends the
entry whose first send failed. So those two paths, which the other clients' programs do not have, are tried here. On a
machine with no Android SDK, no emulator or no Java the leg is reported as not run, never as passed.

`firebase-structured-logger-testing` is a library of its own for an app's tests, with `captureEntries()`, `settled()`
and `resetSession()`. A test pins every public name.

The Gradle project is this folder. The logic is plain Kotlin behind `Clock`, `Folder` and `Platform`, and
`android/` holds what only Android has. The public names of both modules are pinned in each one's
`api/public-names.api`, which `PublicNamesTest` holds them against. The binary compatibility check that Kotlin's
own Gradle plugin brings reads no class of an Android library with the Kotlin that is built into the Android
plugin, so the test reads the compiled classes with the validator's library.

## Every public name

A name that is not here is not public. All are in `com.dasasian.fsl`.

```kotlin
object FSL
fun configure(context: Context, appId: String, releaseId: String, consent: Consent,
              minSeverity: LogSeverity? = null, rateLimitOptions: RateLimitConfig = RateLimitConfig(),
              maxAttachmentBytes: Int = 7_000_000, logFunction: suspend (LogPayload) -> Unit)
fun httpsLogFunction(url: String, token: (suspend () -> String?)? = null,
                     headers: (suspend () -> Map<String, String>)? = null): suspend (LogPayload) -> Unit
class FSL.EntryRefused(val answer: String, val tooLarge: Boolean = false) : Exception
fun setConsent(consent: Consent)
fun setUser(userId: String, labels: Map<String, String?> = emptyMap())
fun clearUser()
fun setLabels(labels: Map<String, String?>)
fun error(message: String, error: Throwable? = null, labels: Map<String, String?> = emptyMap(),
          context: Map<String, Any?> = emptyMap(), attachments: Map<String, ByteArray> = emptyMap())
fun warning(message: String, labels, context, attachments)       // also info and debug
fun sendFeedback(text: String, labels: Map<String, String?> = emptyMap(),
                 attachments: Map<String, ByteArray> = emptyMap())
fun sendTestLog()
fun currentPlaceLabels(): Map<String, String?>                    // screen, route, path, view
fun configureTraces(limits: Map<String, TraceLimits>)
inline fun <T> trace(name: String, body: (Trace) -> T): T
fun startTrace(name: String): Trace
object FSL.bc { fun action(name: String); fun state(name: String); fun handledError(error: Throwable) }

enum class Consent { PENDING, GRANTED, NOT_GRANTED }
enum class LogSeverity { ERROR, WARNING, NOTICE, INFO, DEBUG }
class RateLimitConfig(burstLimit: Int = 50, rechargeSecondsPerLog: Int = 60, reservedForErrors: Int = 10,
                      duplicateLimit: Int = 3, summaryIntervalMinutes: Int = 60)
class TraceLimits(warnAfter: Duration? = null, steps: Map<String, Duration> = emptyMap())   // kotlin.time
class Trace { inline fun <T> step(name: String, body: () -> T): T; fun startStep(name: String): TraceStep; fun end() }
class TraceStep { fun end(failure: Throwable? = null) }
class LogPayload { val message; val severity; val labels: Map<String, String>; val breadcrumbs: List<Breadcrumb>?
                   val context: Map<String, Any?>; val error: ErrorPayload?; val attachments: Map<String, ByteArray>
                   val timestamp: String?; val jsonObject: Map<String, Any?>; fun toJson(): String }
class LogPayload.Breadcrumb { val timestamp: Long; val type: Kind; val name: String; val data: Map<String, String> }
enum class LogPayload.Breadcrumb.Kind { NAV, ACTION, STATE, ERROR }
class LogPayload.ErrorPayload { val message: String; val stack: String; val name: String; val cause: String? }

@InternalFslApi object TestingAccess { suspend fun settled(); fun resetSession() }   // for the testing library
```

`trace` and `step` are inline, so one function serves a coroutine and plain code, and the closure runs where the
caller runs. `Trace.beginStep` and `Trace.finishStep` are in the compiled class because an inline function calls
them, and cannot be written in an app's code.

In `com.dasasian.fsl.testing`, from `firebase-structured-logger-testing`:

```kotlin
fun captureEntries(): Capture
class Capture { val entries: List<LogPayload>; val logFunction: suspend (LogPayload) -> Unit
                fun clear(); suspend fun settled() }
fun resetSession()
```

## Publishing

Maven Central, signed, by the maintainer and never from a script that runs by itself. A version there cannot be
changed or removed, so a fault is fixed in the next one. The version is the one of all of fsl, and a release candidate
is `X.Y.Z-rc.N`, which an app gets only when it names it.
