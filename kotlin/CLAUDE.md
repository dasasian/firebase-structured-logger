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
Compose has both. Of Compose it takes `ui`, with the runtime that it brings, and no foundation and no Material. An
app with no Compose gets the two as well, and builds and runs with them.

**Compose 1.6.0 or later, so `compileSdk` 34 or later.** That is the oldest Compose with everything the marks use in
its public API, and the library's AAR asks for no more than it does. An app on a newer Compose keeps its own.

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

Without the call fsl sets no handler, keeps no record of the run and reads none of Android's. It is called at launch,
in every run: a run that did not call it is not reported. Called before `configure`, it takes effect there.

**An uncaught error is saved as it happens,** with its trail, its place and its labels, and sent at the next start,
with its own time and `sentLate`. Nothing is sent as the app dies: the process has moments left. The entry is a
file of its own, written whole before the handler returns, and it becomes a waiting entry at the next start. A run
that dies while it still reads the crashes of earlier runs leaves its own for the next, which can ask for its files. The
handler takes no lock of the client's, since another thread can hold it for ever: it reads the run's record as it
is in memory. It then calls the handler that was there before it, also when its own part fails, so another crash
tool and Android's own dialog work as without fsl. A tool that sets its handler later must call fsl's. An
`OutOfMemoryError` and a `StackOverflowError` are errors like any other. An `OutOfMemoryError` with nothing left to
allocate is lost.

**A checked exception keeps its own name.** Kotlin has none, but Java does, and what leaves the main thread
checked reaches the handler inside a `RuntimeException` of the code that started the process. Reported as it
arrives, every such crash would be one `RuntimeException`, so fsl takes it out of that wrapper and of no other.

**The other two are matched to the run that ended,** by its process id: of the runs of this process, the newest
that had started by the time Android gives, if it had that id. So an id that Android used again takes the run that
had it, and a record of a run that fsl has no record of is not sent: the first start with `enableCrashReports`
sends nothing that is older. Such a record says no release, and the release of today could be the wrong one. A
record that was read is remembered, the last 50, and not read again.

A run leaves a record, as on iOS: its trail, its labels and its screen, written as they change, on the thread that
changes them, because a run that is killed gets no last word. The last 5 are kept, in
`com.dasasian.fsl/runs` under `noBackupFilesDir`, since a record holds the user id. A process other than the main
one has its own, `runs-<process name>`, and reads only the exit records of its own name. A record costs about
0.4 ms on an emulator for each step of a full trail, where a step alone is a few microseconds.

A crash and a freeze are both an `ERROR`, because a freeze is in Android's record only when it ended the app. So
there is no `hangSeverity`, which iOS has for a freeze that the app came back from. One that the person waited out
is not reported, nor is one they ended in any other way than "Close app". The entry has the run's trail and place,
which iOS leaves off a freeze: the run ended there. The messages are fixed, `The app crashed` and `The app froze`.
Android does not say for how long. They spend no budget and are not counted as repeats, as on iOS. A crash loop is
bounded by the waiting entries: 50.

| Entry | `errorType` | `error.message` | `error.stack` |
|---|---|---|---|
| uncaught error | the class, `SaveError.DiskFull` | the error's own | as Java writes it, with each cause |
| freeze | `Hang`, as on iOS | `freeze` | `Hang: freeze`, then the main thread's Java frames, `\tat …` |
| crash in native code | the signal, `SIGSEGV` | `crash` | `SIGSEGV: crash`, then one place, as iOS writes it |

A crash has `errorCategory: crash`. Each block of a stack holds 100 lines at most, so an endless recursion cannot
make an entry large. The shortened names and `r8-map-id-…` of a release build are in a freeze's frames as in an
uncaught error's.

**A crash in native code is read from Android's tombstone,** a protobuf, by a reader of fsl's own that takes the
signal and the crashing thread's frames, so the library has no protobuf. The place is the first frame in the app's
own code, a library or compiled Kotlin and Java, or else the first: `at libpay.so.charge (libpay.so:1:1)`, or
`at libpay.so+0x45dc (libpay.so:1:1)` where Android gives no function name. `error.nativeStack` holds every frame,
`<binary> <build id> 0x<offset> pc`, with `-` where there is no build id. Android's build id is not a UUID, so the
receivers leave these lines as they are. `abort_message` is not read: it can hold anything.

**Android does not always hand over the tombstone.** It gives it to the app only when the app's end was noted close
enough after the crash: 1 second on Android 12, 5 on 13 and 14, and writing the stack comes in between, which a slow
device needs longer for. Such a crash is reported as `Crash: crash`, with its trail and labels and no place. An app
whose code in native libraries crashes twice within a minute has its second crash recorded as an uncaught error, with
no tombstone, and that one is not reported: nothing says that it was one.

`attachments` is the function that iOS has, asked at the next start under the same rules: once for each report,
on a thread of its own, oldest first, never when consent is `NOT_GRANTED`. The report is on disk before the call
and held for a minute at most. A function that throws costs the files and not the report.

## Release builds

R8 renames the code of a release build and moves its lines, and writes a mapping file that says how. It is what a
source map is to a web build, so the design is the root `CLAUDE.md`'s, "The build uploads its maps". The app adds
one Gradle plugin, `com.dasasian.fsl`, and names the bucket:

```kotlin
plugins {
    id("com.android.application")
    id("com.dasasian.fsl")
}

fsl { bucket = "my-app.firebasestorage.app" }
```

`prefix` is the folder in the bucket, `sourcemaps` unless the receiver was given another. `FIREBASE_STORAGE_BUCKET`
wins over `bucket`. A variant with a bucket of its own, such as a staging flavour, sets it on its task:

```kotlin
tasks.withType<com.dasasian.fsl.gradle.FslMapTask>().configureEach {
    if (variantName == "stagingRelease") bucket.set("my-staging.firebasestorage.app")
}
```

The plugin is the Gradle build in `firebase-structured-logger-gradle-plugin/`, which this project includes.
`../gradlew test` there runs its tests: they build a small app with a fake `gcloud` and take about half a
minute, with no device. Gradle does not watch files in them: a test changes the build file and builds at once, and
Gradle, told of a change a moment late, used the file from before it.

**R8 names each build itself, and fsl uses that name.** It writes the build's id into its mapping file and into every
shortened line of a stack, `at h6.f(r8-map-id-2ee5…:3)`, the id being 64 hex characters. So the plugin only uploads,
to `sourcemaps/<id>/`, the app holds nothing for it, and the payload has no field for it: the receiver, Node and Go,
reads the id from the stack. The release id cannot do that: two builds of one version can differ.

**The oldest Android Gradle plugin is 8.12.** It brings R8 8.12, the first that writes such an id. An older one
writes `SourceFile`, and the plugin stops a bundle's build and says so. The plugin is compiled against the API of
8.12.0 and with metadata that the Kotlin of Gradle 8.13 reads. Its tests run 9.0.0 and 9.5.3 on Gradle 9.9.4.
Android's 8.x plugins do not run on Gradle 9.6 or later, so 8.12 itself has not been run here.

**Only an app bundle uploads.** Google Play takes a bundle, and nobody needs one otherwise, so it is what an archive
is on iOS. A release APK is often a trial on one's own phone and uploads nothing, and the plugin says so in one
line. An app that is given out as an APK sets `FSL_UPLOAD_MAPS=on`; `off` stops a bundle's upload, and another
value stops the build. A build that R8 does not shorten has no map and says so, and a debug build has no task.

**No bundle comes out whose map was not uploaded.** The upload is a step between the Android plugin's bundle and the
file in `build/outputs/bundle/`, so a build that fails there writes no new bundle. It runs in every build, also when
nothing else does: the bucket may not have the map of a bundle that Gradle did not build again. The APK's task runs
after `assemble`, since only `FSL_UPLOAD_MAPS=on` uploads there. Both work with the configuration cache. The build
also stops when there is no bucket, when the upload fails, and when the build's dex does not hold `r8-map-id-<id>`:
`-renamesourcefileattribute` with `-keepattributes SourceFile` replaces the id in every stack, and such a map would
never be found. Without the second rule the first changes nothing.

**The sign-in and the upload are `gcloud`'s, as on iOS.** `FSL_GCLOUD`, else the `gcloud` on the build's path, else
on that of the person's login shell, since Android Studio is often started without one. A key file named in
`GOOGLE_APPLICATION_CREDENTIALS` is used and nothing else is.

**The map stays R8's own and is uploaded in 256 pieces.** A source map finds a position in a file. A line of an Android
stack gives a class, a method and a line, so no position is there to look up, and a conversion would have to invent
one. The receiver opens only the pieces that a stack needs. For a map of 15.7 MB the pieces are 16.2 MB in all,
half of them are under 28 KB, and the largest is 1.1 MB.

### The pieces

An object is `<prefix>/<id>/<n>.map`, with `n` from 0 to 255. **All 256 are written, also the empty ones**, so a
piece that is not there is a map that is not there. An empty one is `{"x_fsl":1,"classes":{},"files":{}}`.

```json
{"x_fsl":1,
 "classes":{"a.b":"com.shop.Cart -> a.b:\n# {\"id\":\"sourceFile\",\"fileName\":\"Cart.kt\"}\n    1:1:int total():12:12 -> a\n"},
 "files":{"com.shop.MoneyKt":"Money.kt"}}
```

- `x_fsl` is the version of this layout.
- A class of the mapping is a header line, one that does not start with a space or `#` and is
  `<original> -> <shortened>:`, and every line up to the next header. `classes` holds, under the shortened name,
  those lines as they are, the header first and each ended by a line feed.
- A class goes to the piece that FNV-1a of 32 bits gives for the UTF-8 bytes of its shortened name, modulo 256:
  offset `0x811c9dc5`, prime `0x01000193`, unsigned.
- `files` holds the source file of each class that a method line of the piece names with its class,
  `com.shop.MoneyKt.format(…)`, and that has one. It can be a class of another piece.

`go/testdata/r8maps/` holds a mapping of R8, its pieces (the ones that are not empty), and stacks with what every
receiver writes for them. The plugin's test holds its pieces to those files, and the receivers' tests their stacks.

### What the reader does

- A stack that does not hold `(r8-map-id-` costs nothing and asks for nothing.
- Where this list says spaces, it means what JavaScript's `\s` matches, the Unicode spaces too.
- A frame is `<spaces>at <class>.<method>(r8-map-id-<64 hex, small letters>[:<line>])`, the line of at most 9
  digits, the class and the method with no parenthesis and the method with no dot. A line of the stack with
  an exception's class is the first one, unless it is `Hang: freeze`, or one that starts, after spaces, with
  `Caused by: ` or `Suppressed: `. The class on it is all up to a space, a colon or a parenthesis, and after it
  comes nothing or a colon. The class is written with its original name. It names no build, so it is read
  with the id of the next frame below it, else of the first. A name under `java.`, `javax.`, `android.` or
  `dalvik.` is not looked up.
- A line of more than 1000 characters, counted in UTF-16 units as JavaScript does, is not read, and only the first
  200 frames and exception lines are, a frame being one that names a build. So one entry asks for 200 pieces at most.
- One shortened line is written as 100 frames at most.
- A line of a section whose first character after spaces is `#` is a comment, a JSON object from after the `#`, for
  the method line above it. One that is no JSON is passed over. Any other line that is no method line ends the method
  that comments are read for.
- A frame's methods are those of the ranges `from:to` of its class and shortened name that hold its line, else of
  the lines with no range. Consecutive lines with one range are one line of the release that is several calls,
  because R8 puts a function's code inside its caller. They are written innermost first.
- The original line is the line itself when the map gives none. With one number, or two that are equal, it is that
  number. With a range it is `originalFrom + line - from`, no more than `originalTo`. 0 means that no line is known.
- A frame is written `<spaces>at <class>.<method>(<file>[:<line>])`. The file of a method's class is its
  `sourceFile`, from the section for the section's own class and else from `files`, else the name of the outer class
  with `.java`, or for a name that ends with `Kt`, the rest with `.kt`.
- A method that has the comment `com.android.tools.r8.synthesized` is one that R8 made, and its frames are left out.
  A method is told from another by its return type, name and parameters.
- `com.android.tools.r8.rewriteFrame` with `throws(L<class>;)` is for the exception the line above names, on its
  first frame that the map holds. Its `removeInnerFrames(n)` leaves out the innermost `n`. The `n` of all rules that
  match are added, and nothing is left out when that is more than there are.
- **The constructors of the exception that is thrown are left out of the top of its trace, as the runtime leaves them
  out** of a stack that nothing shortened. R8 puts them inside the caller, so the map gives them back. It holds for the
  one frame line directly below an exception's line, a `Caused by:` or `Suppressed:` one too, after the two rules
  above. Of what would be written for it, look at the frames from the innermost on, as long as each is an `<init>`:
  where one of them is the `<init>` of the thrown class, by its original name, leave out every frame up to and
  including the last such one. So the constructors of the classes it extends go with it. With none of the thrown class
  all stay: `Order.<init>` that throws is a real place. When nothing is left the line writes nothing, and the next line
  is read as any other. Where R8 did not put a constructor inside its caller, the runtime has left it out already and
  there is nothing to do. A line that stays as it came, a system's line too, is the top of its trace, so the lines
  below it keep what they hold. A freeze names no exception and keeps everything.
- R8 can move code that repeats into a function of its own, marked `com.android.tools.r8.outline`. Its line is known
  only with the line that called it, so it is held, and the next frame's `com.android.tools.r8.outlineCallsite`
  says which position of the caller it stands for. That position is looked up in the same method, where the methods
  of one shortened name are told apart by their ranges: a new one begins where the name changes or `from` does not
  grow. When the next line cannot say, the held line stays as it came.
- A position that only an `outlineCallsite` stands for is no line of the code. A frame of a stack prefers any
  other range that holds its line.
- When two readings of one line differ, the line stays as it came. So does every line that cannot be read: a class,
  a method or a line that the map does not hold, a piece that is missing, damaged or of another `x_fsl`.

Node and Go wrote the same bytes for 157,594 stacks of that map, stacks of up to 13 lines with causes, system lines
and constructors among them. On a map of 15.7 MB, 116,646 of 117,594 one-frame and two-frame stacks came out as from Google's `retrace`
(cmdline-tools 9.6.0-alpha15), before the constructors were left out, which is where fsl differs on purpose:
`retrace` keeps them. The 948 others are of three kinds: 914 keep one more outer frame, where `retrace`
drops the function that was really called; 28 have one answer where `retrace` adds a placeholder position as a
second; and in 6 `retrace` takes a moved line from another method of the same name.

A cold stack of 200 lines took, with pieces from this machine, 114 ms and about 33 MB of memory in Node, and
165 ms and 40 to 55 MB in Go. A stack that was seen before takes about 1 ms and needs no map.

## Screens, views and actions are marks

`Modifier.fslScreen("Checkout")` is a place the person is in and `Modifier.fslView("Discount sheet")` is a label only,
with the rules of iOS: the screen in front names the entry, and the one beneath is in front again when it goes. Of one
inside another the innermost counts, and `inFront` is for what is drawn over everything, as on iOS. The model of what
is on show is plain Kotlin, which the shared cases drive, and the step of a new screen waits for the turn of the main
thread to end, so screens that change places in one turn leave one step.

**A mark counts while some of it can be seen.** It is a modifier node that is told where it is, and asks how much of
its bounds is left after every parent has clipped it. So a page that a pager keeps ready beside the screen, a row that
a lazy list holds but does not show, a closed drawer and a mark of no size are not on show. A mark goes on the
container that fills the screen: on a title, it goes when the title scrolls away. This costs a little work for each
marked node in a frame in which it moves, and none in any other. iOS counts every view that appeared, also one in a
plain scroll view that is out of sight.

**A layout that stops placing a child, and keeps it composed, keeps its mark.** Compose tells of that only from
version 1.10 on, which needs `compileSdk` 35. Pagers and lazy lists are not such layouts. Nor does fsl hear of a
`ComposeView` that the app makes invisible, or of something drawn over a mark.

**A mark is first counted when its lifecycle owner is resumed.** A navigation library gives each destination one, and
it is resumed when the transition to it ends. So a back gesture that shows the screen beneath and is taken back adds no
step, with Navigation 2 and 3, and fsl depends on neither. Until the transition ends, entries name the screen that is
leaving. `AnimatedContent` and `Crossfade` have no lifecycle of their own: the new screen counts at once. Under an
activity that lets it show through, an activity is paused, so what loads there is not in front until it is resumed.

**A dialog, a bottom sheet and a popup are windows of their own.** Their screens are in front because they came
last. Compose's node tree ends at the window, so a screen in a dialog is not known to be inside the one that opened
it. That matters for `inFront` only: a dialog over such a screen says `inFront` too.

**An activity that is covered is a hidden window of iOS.** One that stops while another of the app's is resumed has
its marks set aside, and one that is started again counts as shown at that moment. So an activity with no mark does
not borrow the screen beneath it, and `FirstActivity` is in front in its `onResume`, before the one that left is
destroyed. An app that goes to the background covers none, and keeps its marks.

**An activity that is made anew keeps its marks until they are there again.** For a new configuration, and when the
system destroyed it in the background, a mark that goes is kept, and the same mark of the new activity takes its
place, so there is no step and no view twice. What is not there again is forgotten after the first frame.

**An action is named on the function that runs it:** `onClick = fslAction("tap_pay") { pay() }`. It adds the step and
then runs the app's code, so an error thrown there has the step in its trail. iOS needs a form of `Button` and one of
`Binding`; in Compose every control takes a function, so one form serves a button, a switch and the app's own
controls. `fslAction` is a composable and remembers its function: Compose compares a function parameter by instance,
and a new one each time would recompose the control with every change of its parent. A control that hands over a value
has a lambda that names it, `{ isOn -> }`; with no name, Kotlin takes it for a button's and refuses to compile.

**A router names its screens once it is connected,** as on the web: opening order 42 gives `screen: Order`,
`route: /order/:id` and `path: /order/42`, with one `nav` step. The name is `fslScreens` for both of Google's routers,
said once: `fslScreens(navController)` for Navigation 2, and `entryProvider = fslScreens(entryProvider { … })` for
Navigation 3. Each is a small library of its own, so an app that uses neither carries nothing for it. A router's
screen follows the rules of a mark. A mark inside it, or on a sheet or a lock screen over it, names the entry.

**The name comes from the route and never from the class.** R8 shortens a class name, and `Order` arrives as `o60`. What a
serializable route is called, its serial name, stays, and so does the text of a route. So:

| Route | `screen` | `route` | `path` |
|---|---|---|---|
| the typed `Order(id = 42)` | `Order` | `/order/:id` | `/order/42` |
| the typed `Search(query = "tea")`, where `query` has a default | `Search` | `/search` | `/search` |
| the text `order/{id}` | `/order/:id` | `/order/:id` | `/order/42` |

**The name of a serializable route is its serial name without the package.** The package is what stands before the
first part that begins with a capital, so a sealed group keeps its name, `Admin.Users`, and a serial name with no
capital is taken whole. `route` is that name with each part's first letter small, `/admin/users`, then `/:name` for
each value the path takes.

**Which routes of Navigation 2 are text is read from the destination's number.** A `@SerialName("Checkout")` and a
text route `Checkout` look the same. Navigation numbers a destination with a text route by the hash of
`android-app://androidx.navigation/` and that text, and a serializable one by its serializer, in 2.7.0 and in 2.10.2.
The device tests of a serial name with no dot hold this.

A text route has no name, so `screen` is the pattern, as on the web. A name made from its first word would be a guess.
A key of Navigation 3 that is not serializable, and that `adjust` does not name, names nothing, with one line in
logcat. Its `toString` is not used: an app can write anything into it.

**The path holds what the app put in the route.** A required value fills it, whatever it is, and one with a default or
a list is left out, as the web leaves out the query. fsl does not judge which value is personal: the app decides,
with `adjust`, which is given the router's answer and returns the one to use, as on the web. The guide says that an
email in a route is in the logs.

A value is percent-encoded as the web's `encodeURIComponent` does it, an enum is its name, and no value is `null`. A
type of the app's own has no text that is sure to be its place in a path, so it stays `:name`. A value can be a part
of a segment, as in `file-{id}.pdf`.

**`adjust` also gets the back stack entry, or the key,** which the web's does not need: a key that is not serializable
can be named from nothing else. It runs once for each screen shown. With no `screen` in its answer the router names
nothing. If it throws, the router's answer is used, with one warning.

An enum in a typed route of Navigation 2 needs `-keepnames enum` for the app's own release build. That is
Navigation's rule, without which the app crashes, so fsl's rules file has nothing for it. The same
is so for a serializable key or route whose companion object has a name: with `kotlinx.serialization` before 1.10,
R8 removes the way to its serializer, and Navigation 3 crashes when it saves its state. From 1.10 it works.

**A router's last screen stays until its next one is shown.** A tab that is saved and restored, and one pane of two
that changes, take the old screen down before the new one is resumed. In between, a screen beneath, the other pane or
none at all would be in front, and each would be a step. So a screen the router takes down is kept while another is
awaited. A mark inside it stays with it.

**A redirect is one step, its destination, with one exception.** Navigation 2.7 resumes the first destination of a
`NavHost` before anything in it runs, so a redirect from there is two steps. It was on screen, and fsl waits for no
second frame to find out whether it stays.

Two mechanisms, because the routers differ. In Navigation 3 fsl wraps the content of each entry in a mark. Navigation 2
lets nobody wrap every destination, so fsl follows the lifecycle of each one, and a mark knows which it is
inside. A listener alone would add a step for each rotation.

Kotlin has no type for a text that is fixed in the code, so the guide says what Swift's compiler enforces: a step's
name holds no id and no person's data.

## Labels only a phone has

`platform` is `android`, with `deviceModel` and `osVersion`, as on iOS.

## Tests

The logic is plain Kotlin and is tested on the Mac with no emulator, the shared cases among it. What only Android has
runs on an emulator: the marks, a real crash, a real freeze, the connection, the background. Before a release that is
Android 12 and the newest one.

**A process that dies takes its instrumentation with it,** so the crash tests end processes of the test app's own,
one for each way of dying: an uncaught error, a freeze and a signal. The test reads what the next start of that
process sends. The traces and tombstones in `src/test/resources/crashes/` are Android's own, from emulators with
12 and 17, with the threads and tables that no test reads taken out.

A `NavDisplay` inside a destination of Navigation 2 names the entry because its screen is shown last: fsl cannot tell
that one is inside the other. A device test holds it.

The routers' device tests are in `composeTests` too. `-PcomposeInTests=oldest` runs Navigation 2.7.0, and the text
routes only, since typed routes came with 2.8.0 and Navigation 3 needs a newer Compose. `-Pnavigation2=2.8.0` and
`-Pnavigation3=1.0.0` run the oldest versions that have them; before a release, those too. The live app names its
screens through Navigation 2 on the way to the Firebase function and through Navigation 3 on the way to the Go
server, both with typed routes, so the names are checked in a shortened build.

The marks' device tests are a module of their own, `composeTests`, which calls only what an app can call. It runs on the
newest Compose, and with `-PcomposeInTests=oldest` on 1.6.0; before a release, both. A change to what keeps the marks
of an activity that the system destroys is tried by hand with "Don't keep activities" on: a test cannot set it.

**The live test runs the real library too.** `live/` is a small app, no part of what is published, that `npm run smoke`
and `npm run smoke:local` build and start beside the web and the iOS client. It does what they do, sends through the
Firebase function and to the Go server, and is held against the same list of checks. It is a release build, shortened
by R8, because that is what people have: the checks for Android alone are `platform`, `deviceModel`, `osVersion`, an
error class that kept its name, a stack that names its build, and an error that nothing catches, which ends the
visit and arrives after the restart. The run starts an emulator of its own, with no
window, whose disk is thrown away, and stops it at the end; a phone or an emulator that is open is not touched.

The app goes to the background, which sends its summaries, and is then killed and started again, which sends the
entry whose first send failed. So those two paths, which the other clients' programs do not have, are tried here. On a
machine with no Android SDK, no emulator or no Java the leg is reported as not run, never as passed.

**The guide for coding agents is `CAPABILITIES.md` here,** in the shape of the iOS one. Its Kotlin blocks are the text
of the files in `guide/src/test/kotlin/`, a module that is not published, and its Gradle blocks configure an app in the
plugin's tests. `CapabilitiesTest` holds that every public name of every module is in it.

**A plain unit test of an app cannot see what was sent:** it has no `Context` to call `configure` with. Under
Robolectric it has one, and the guide's example of a test is run that way. Robolectric 4.18.1 runs on JDK 27, 4.16.1
does not.

`firebase-structured-logger-testing` is a library of its own for an app's tests, with `captureEntries()`, `settled()`
and `resetSession()`. A test pins every public name.

The Gradle project is this folder. The logic is plain Kotlin behind `Clock`, `Folder` and `Platform`, and
`android/` holds what only Android has. The routers' libraries are `firebase-structured-logger-navigation2` and
`-navigation3`. The public names of each module are pinned in its own `api/public-names.api`, which
`PublicNamesTest` holds them against. The binary compatibility check that Kotlin's own Gradle plugin brings reads
no class of an Android library with the Kotlin that is built into the Android plugin, so the test reads the
compiled classes with the validator's library.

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
fun enableCrashReports(attachments: ((LogPayload) -> Map<String, ByteArray>)? = null)
fun currentPlaceLabels(): Map<String, String?>                    // screen, route, path, view
fun Modifier.fslScreen(name: String, route: String? = null, ids: List<String> = emptyList(),
                       inFront: Boolean = false): Modifier     // outside FSL, as are the next three
fun Modifier.fslView(name: String): Modifier
@Composable fun fslAction(name: String, action: () -> Unit): () -> Unit
@Composable fun <T> fslAction(name: String, action: (T) -> Unit): (T) -> Unit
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
class LogPayload.ErrorPayload { val message: String; val stack: String; val name: String; val cause: String?
                                val nativeStack: String? }

data class NavigationLabels(screen: String? = null, route: String? = null, path: String? = null)   // a router's answer

@InternalFslApi object TestingAccess { suspend fun settled(); fun resetSession() }   // for the testing library
@InternalFslApi object RouterAccess { labelsOfRoute, nameOfSerial, patternOfSerial, screenAwaited,
                                      screenNoLongerAwaited, screenShown, screenGone, mark }   // for the router libraries
```

In `com.dasasian.fsl.navigation2`, from `firebase-structured-logger-navigation2`, which takes Navigation 2.7.0 or newer:

```kotlin
@Composable fun fslScreens(navController: NavController,
                           adjust: ((NavigationLabels, NavBackStackEntry) -> NavigationLabels)? = null)
```

In `com.dasasian.fsl.navigation3`, from `firebase-structured-logger-navigation3`, which takes Navigation 3 1.0.0 or
newer and `compileSdk` 36:

```kotlin
fun <T : Any> fslScreens(entryProvider: (T) -> NavEntry<T>,
                         adjust: ((NavigationLabels, T) -> NavigationLabels)? = null): (T) -> NavEntry<T>
```

`trace` and `step` are inline, so one function serves a coroutine and plain code, and the closure runs where the
caller runs. An app can put their code in its own only when it is built for the same Java or a later one, so the
libraries are built for Java 11, and the guide's examples are compiled for it. `Trace.beginStep` and
`Trace.finishStep` are in the compiled class because an inline function calls them, and cannot be written in an
app's code. The `$stable` fields in `api/public-names.api` are the Compose compiler's.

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
is `X.Y.Z-rc.N`, which an app gets only when it names it. It is said once, as `fslVersion` in `gradle.properties`, for
the four libraries and the Gradle plugin, and a test holds the versions in `CAPABILITIES.md` to it.

**A candidate is tried from a folder first,** so an app on the same machine can test it with nothing published:

```bash
./gradlew publishToFolder -PfslRepository=/an/absolute/path
```

It writes the libraries, their sources, the plugin and the plugin's marker, unsigned, as a Maven repository. The app
adds one line to `pluginManagement { repositories }` and one to `dependencyResolutionManagement { repositories }` of
its settings file, and names the version:

```kotlin
maven { url = uri("/an/absolute/path"); content { includeGroupByRegex("com\\.dasasian.*") } }
```

Going to Maven Central is removing those two lines, where `mavenCentral()` is there already. Nothing else in the app
changes: the group, the artifact names, the plugin id and the version are the same. A folder is not Maven Central in
one thing: a version can be published to it again. Then the app's next build takes the new files; a build of what was
published is what was tried, so publish to Maven Central from the same commit.

**Maven Central gets one signed zip, uploaded by hand.** `./maven-central-bundle.sh` publishes to an empty folder with
the task above, signs each file with the maintainer's `gpg` key and packs the folder as
`build/maven-central/fsl-<version>.zip`. `gpg` asks for the passphrase. The maintainer uploads the zip at
central.sonatype.com with "Publish Component", where it is checked, and nothing is public until they press the button
that publishes it. So no Maven Central token is on the machine, and a release is two decisions of a person. A
candidate's zip can be uploaded for the check alone and dropped.

The signing is in the script and not in Gradle, so an app can try a candidate from a folder without a key, and the two
Gradle builds need no signing set-up each.

`publishing.gradle.kts` holds what the two Gradle builds share: the POM, the folder, and the `-javadoc.jar` that Maven
Central asks for beside each library. That jar holds a README with the address of the docs and nothing else: the
doc comments are in the sources jar, which an editor shows.

`CAPABILITIES.md` is packed at the top of the library's AAR, which is how an agent in an app reads the guide of the
version the app has: an app does not get this repo.
