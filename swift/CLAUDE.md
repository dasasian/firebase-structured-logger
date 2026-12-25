# The iOS client

`import FirebaseStructuredLogger`; the class is `FSL`. A Swift class and its module cannot
share a name without trouble, so they do not. The rules for every language are in the root
`CLAUDE.md`, "One product in several languages". This file holds what is different on iOS.

## No Firebase in it

The package uses Apple's frameworks only. The app passes `logFunction`, which sends a payload,
and in a Firebase app that is one line that calls the callable. So an app without Firebase can
use it, and nobody's build gains a second copy of an SDK.

iOS 18 or later, in Swift 6 language mode.

`logFunction` is `@Sendable (LogPayload) async throws -> Void`, and a send failed when it throws.
`LogPayload` is `Encodable` and `Sendable`, for an app that sends JSON, and has `jsonObject`, the
same content as dictionaries, for a callable:
`{ _ = try await functions.httpsCallable("log").call($0.jsonObject) }`. Firebase's `call` takes `Any`,
so it accepts the struct itself when the app compiles and then refuses it on every send. The docs
show `jsonObject`, and the smoke app sends both ways.

An app that sends to a server of its own passes `FSL.httpsLogFunction(url, token: { … }, headers: { … })`,
where each of the two can be left out. The rules are in the root `CLAUDE.md`, "`httpsLogFunction` sends to
a receiver that is no Firebase function". It has one form and not the web's two, because Swift lets a
caller leave an argument out.

## Setup

`FSL.configure(appId:releaseId:consent:logFunction:)`, once, at launch. `initLogger` exists only as an
unavailable, renamed declaration with the web's parameters, so a person or an agent who types the web's name is told the
right one by the compiler. A second `configure` replaces the first, as a second `initLogger`
does on the web. The trail, the counts and the waiting entries stay, and
the user is set again.

`FSL.sendTestLog()` is the web's: an error, a warning and an info entry, to check a new setup.

`setUser` and `clearUser` are the web's, and `clearUser` empties the trail: the next person's
report must not carry the last person's steps. Labels win in the web's order: what fsl knows,
then the user's, then the call's own.

**A label is named by plain text or by a name the app declared.** `labels: ["orderId": id]` always
works. An app that writes `extension FSL.LabelKey { static let orderId: Self = "orderId" }` once can
write `labels: [.orderId: id]`, and a mistyped name does not compile. Declaring is optional, as a
labels type is on the web; there it then holds for every call, and here plain text still passes.

**A label's value can be `nil`.** It means "no value", replaces a label fsl set itself, and is not
sent, as `undefined` does on the web.

**Every call works from any thread, returns at once and keeps its order.** The entry with its trail
and labels is taken before the call returns, and only the send is later. So an action followed by
an error is in that error's trail, and an error logged just before a crash is not lost: the entry is on
disk before the call returns. Its attachments are written after, and one that did not get there is
named in `attachmentsFailed`.

**`configure` also takes `minSeverity`, `rateLimitOptions` and `maxAttachmentBytes`, all optional.** `RateLimitConfig` has
the web's five settings with the web's names and defaults: `burstLimit`, `rechargeSecondsPerLog`,
`reservedForErrors`, `duplicateLimit` and `summaryIntervalMinutes`. The names the web removes in
2.0 are not here, and neither is `storageKey`, which is about the browser. The budget and the
counts are of one run of the app, as they are of one tab.

**Before `configure`, a step is kept and an entry is dropped,** with one line in `os.Logger`. An app
never crashes because it logged too early. In an Xcode preview nothing is sent. An app extension
is not supported yet.

`info` and `debug` exist, with `minSeverity`. The default floor is `DEBUG` in a debug build and
`WARNING` in a release build, as Xcode built the package; an app with build configurations of its
own names passes `minSeverity`.

A send that fails is written to `os.Logger`, once for an entry. An app whose log function
refuses everything must not look as if it had no errors.

## The app says whether the person agreed

Apple's review rules ask an app for the person's consent before it collects usage data, even
anonymous data, and an easy way to withdraw it (5.1.1), and for consent before it records what
the person does (2.5.14). The app answers for its SDKs. So `consent` has no default: a developer
who has not thought about it cannot compile. The app can change it at any time, with
`FSL.setConsent(.granted)`.

| `consent` | Trail | Every other entry | Feedback |
|---|---|---|---|
| `.pending`, not asked yet | kept on the phone | wait on the phone, within the limits of the waiting entries | sent, without the trail |
| `.granted` | recorded | sent, with those that waited | sent, with the trail |
| `.notGranted` | not recorded, and emptied | not sent; those that waited are deleted, and so are the crash records and the counts of dropped entries | sent, without the trail |

Feedback is sent in every case, because the person wrote it and pressed Send. The trail is not
part of what they wrote, so it goes only with consent. The screen it came from goes in every case:
it says where the report was written, and is no record of what the person did.

Consent is read again when an entry is sent. Feedback that was written with a trail and still
waits when the person says no is sent without it. A send that has already started is not called
back. The counts of repeats are entries that wait, so a no deletes them too.

**fsl makes the app choose, keeps the meaning of each value, and has no opinion on the answer.**
It never asks the person: whether to ask, when and in which words belongs to the app, and so does
the switch in its settings. An app that relies on its privacy policy passes `.granted` at launch.
One that takes Send as a yes calls `setConsent(.granted)` when the person presses it, and the
trail kept while `.pending` goes with the report when `sendFeedback` comes after it; from then on it is a yes to everything. One
that asks starts with `.pending`. `sendFeedback` has no option for the trail: that would be a
second kind of consent.

The docs say what each value does and name Apple's two rules. They recommend no wording and no
answer.

The iPhone's own analytics settings cover what Apple collects; an app cannot read them.

**The package holds a privacy manifest**, `PrivacyInfo.xcprivacy`, which Xcode joins with the
others into one report. It lists the most fsl can collect: crash data, performance data
(freeze reports and slow traces), other diagnostic data, product interaction (the trail), user id and customer support (feedback), linked to the person,
never for tracking, and the reason for each restricted Apple call the package makes. A new kind
of data or a new restricted call changes this file in the same commit. A page of the site says
which boxes of the App Store's privacy section each part of fsl means; the answers are the app's.

## An error is the app's sentence, the error, and the line that logged it

`error("sign-out failed", error)`. The sentence says what the app was doing, which the error
does not know; it is the entry's `message`. The error gives `errorType` and `jsonPayload.error`,
with its own description and its underlying error as `cause`. The error can be left out.

**`errorType` is the type and the case: `SaveError.diskFull`.** A Swift app lists its errors as
cases of one type and catches them in one place, so with the type alone Error Reporting makes one
group of them and a real bug hides in a harmless one. The values in a case are left out, because
they can be personal: `tooBig(name: "…")` is `SaveError.tooBig`. A struct or a class gives its
type name.

**A network error is named in words too: `URLError.timedOut`**, from the names Apple gives the codes,
in a table in the package. Error Reporting ignores the digits of a type: with `NSURLErrorDomain -1009`
and `NSURLErrorDomain -1001` it made one group of "offline" and "timed out", and `.1001` did no
better. Any other `NSError` gives its domain and code, `NSCocoaErrorDomain 4`. Two codes of such a
domain in one function are one group there, and the label still tells them apart.

For an error declared in Swift the name comes from its type, never from the `NSError` it bridges to:
every Swift error bridges to one, its code there is the place of the case in the list, which changes when a case is added,
and the domain of a private type holds a memory address.

The error's description is its `errorDescription` when it is a `LocalizedError`, and its
`errorType` when it is not: Swift's stand-in, "The operation couldn't be completed", says nothing.

The file, the line and the function come from the compiler and are in `error.stack`, never in the
app's `context`. They need no symbols and can be
read at once. An app's own wrapper around `error` must take them and pass them on, or every
error seems to come from the wrapper.

A repeat is recognised as on the web: `errorType`, sentence, screen and the last 3 actions. The error's own description is not in it, because it can change each
time.

**`error.stack` is the error and one place, written as JavaScript writes a stack.** Error Reporting reads the
stack formats of a few languages, and Swift is not one. It gives an entry with another format no
group, so nobody sees it there. So the client writes:

```
PermissionError: Not allowed.
    at DraftStore.restoreDraft (MyApp/DraftStore.swift:41:1)
```

This form was tried against Error Reporting and is grouped. What it needs:

- The first line starts with `errorType`. It keeps two errors of one function in two groups.
- The function has its file's name in front. The group is made of the error type and the function
  and not of the file, so two functions called `load` would share one.
- The function has no brackets or argument labels, and the line has a column, always `1`. With
  `restoreDraft()` and `:41` under a type line, the entry had no group.
- A description of more than one line is written on one.
- Nothing follows the place. One address line below it, and the entry has no group.

The line number is not part of the group, so a bug keeps its group when the code around it moves.

**The call stack goes too, as raw addresses, in `error.nativeStack`.** Each line holds the binary's name, the build's
UUID and the offset in it. With those three, any entry can be read later, by the
receiver that has the build's maps or by hand on a Mac that has its symbols. An entry sent without them can
never be read, so they are in the format from the first release.

A line is `<binary> <UUID> 0x<offset>`, with ` pc` after it for the instruction that was running.
The offset counts from the binary's load address and is what `atos -offset` takes. A line without
` pc` is where a call returns to, so a reader looks up one byte earlier. A reader also expands
inlined calls (`atos -i`). A crash report from a real iPhone fits this format as it arrives.

The stack shows where the error was logged, not where it was thrown: a function that threw has
already returned. So the sentence, the file and the line are the first evidence, and a trace's
`step` that fails leaves its name in the trail ("Traces"). The Swift runtime can call a handler on
each throw, but only through a private slot, and App Review allows public API only (2.5.1). So
the package does not use it (#112).

An error thrown in a `Task` that nobody awaits is dropped by Swift. No hook hears it, and the
docs say so.

## Crash reports come from an earlier run

`enableCrashReports()` asks MetricKit for crashes and for hangs, which is Apple's word for a
freeze. The report arrives at a later launch, so it must describe the run that crashed and not
the one that sends it. That run left a record on disk: its trail, screen, labels and
release, written as they change, because a run that is killed gets no last word. The
last 5 are kept, and the report finds its own by the process id.

An app's own log lines are not in the record. They are free text and can hold a name or an email,
where a step's name is fixed in the code; an app adds detail with `bc.state`.

**An app that keeps a log of its own can send it with the crash.** `enableCrashReports` takes `attachments`, a
function that gets the report as it will be sent and returns files by name, as every other call takes them.
fsl collects no log lines: what is in the file, and whether it may be sent, is the app's choice. The
report can come a day and several launches later, so the app finds the right file by a label. It starts a file
at each launch and says its name with `setLabels(["logFile": "monday.txt"])`; the report has the labels
of the run that crashed, so `report.labels["logFile"]` is that run's file.

The function is asked once for each report, a freeze's too, off the main thread, and never when consent is
`.notGranted`. The report is saved before the function runs and gets its files after, so a function that fails or
crashes costs the files and not the report, and is not asked again at the next launch. The files follow the
limit and the rules of every attachment. It is no function of its own, such as `onCrash`: that is one more
name to learn, and an app that has no log writes `enableCrashReports()` as before.

The report is on disk, and remembered as delivered, before the function runs, and its first send waits for
the function. Only memory holds it back, so after a run that ended in the function it is a waiting entry
like any other and goes without files. That is not enough to end a loop: the crash in the function is a
crash of its own, with a report at the next launch, and asking about that one would crash again. So the
run's record says while the function runs, and a report of a run whose record still says so goes without
files. A run that the person closed at that moment is marked too, and has no crash to report.

A report is held for one minute from the start of its call, the time `httpsLogFunction` gives a server
that says nothing: reading a log takes far less, and a longer wait only delays the crash, since a phone's
app is often closed within minutes. It is checked where waiting entries go, so the minute timer releases
it up to a minute later. A function that is still running then blocks the queue, and nothing runs beside it:
the reports behind it go without files, as do those that arrive until it returns.

The functions run on a queue of their own, one report at a time, oldest first, so one may block, read
files and call fsl. Under `.pending` it is asked at once, and the files wait on the phone with their report;
a no deletes both, and what a function returns after it is thrown away, as after `resetSession()`. A second
`enableCrashReports` sets the function for the reports that arrive after it, and with no function it takes
the first away.

Reports are read with one of Apple's two interfaces and never both, or a crash arrives twice:
`MetricManager` from iOS 27, and `MXMetricManager` before it.

**A freeze has no trail and no place.** A run that froze went on, so its record holds where that
run ended, perhaps hours after the freeze, and Apple promises no exact time: a report can cover 24
hours. So a freeze's entry has no trail and no `screen`, `route`, `path` or `view`. It keeps the
labels of the app, the device and the user and the release of its run, its length and its stack,
and its `timestamp` is the end of the report's time range. Where a user signed out in the
run, or another took their place, nobody can know who froze, so the user's labels are left out too.
The first `setUser` of a run is no such change: most apps restore the session a moment after launch.

So a crash of 1.0 reported after the update to 1.1 is labelled 1.0, and its `timestamp` is the
record's last change, the nearest time anyone knows, with `sentLate`. With no record it takes
the release from the report itself, the end of the report's time range, and no trail.

A crash is an `ERROR`, with `errorCategory` `crash` as on the web. A freeze that the app came back
from is a `WARNING` with its length, as a slow run is, and **the app can say otherwise**:
`FSL.enableCrashReports(hangSeverity: .error)`. It is an option because fsl writes this entry
itself, so the app has no other place to say how much a freeze matters to it. A level below
`minSeverity` sends none.

Their messages are fixed, `The app crashed` and `The app froze for 6.2 s`, with the kind of crash as
`errorType`. They spend no budget and are not counted as repeats: iOS sends each once. With no
process id in the report, the newest record of an earlier run with the same release is taken, and
with none of the same release, no trail.

`nativeStack` holds the thread that crashed or logged, its newest 100 lines, so an endless recursion
cannot make an entry too large. Before iOS 27, MetricKit writes no JSON at all for a stack of 255
frames or more, so such a crash arrives with no call stack.

The record holds a user id, so its folder is left out of backups. With crash reports off, no
record is written.

A crash has no function name on the phone, so its `stack` names
the place, the first line of the call stack that is in the app's own binary:

```
EXC_BREAKPOINT: crash
    at MyApp+0x45dc (MyApp:1:1)
```

The receiver that has the build's maps writes the function, the file and the line there instead, so the
same crash stays in one group from version to version, which was tried against Error Reporting. The
function is written as in a logged error, `Checkout.applyDiscount`. One inside a closure is named by the
function that holds it, `CheckoutView.body`: with Swift's own `closure #1 in CheckoutView.body.getter`
there, the entry had no group. Without the maps the place stays as it is: each
place that crashes is a group of its own, and since the offset changes with each build, the same crash
starts a new group in the next version. That was chosen over one group for each kind of crash, which
puts many bugs in one.

Crashlytics was considered and left out. It covers crashes and logged errors, sends at the next
launch, and takes no feedback, warnings, files or traces. An app can use it beside fsl.

## A dSYM becomes a source map

One step in Xcode's build runs `swift/upload-symbols` from the package the app already has. It turns each
dSYM of the build into a source map, cuts it into pieces and uploads them. The rules for both platforms
are in the root `CLAUDE.md`, "The build uploads its maps". It is written in Swift, because a Mac that
builds an iOS app has Swift and may have no Node. A build that is no archive does nothing: the script
ends before it compiles anything.

```
"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-structured-logger/swift/upload-symbols"
```

That is the step of an app that names the package by its address, the same in a build and in an archive.
With a local package it is the path to it.

**The script compiles the tool each time**, from `swift/UploadSymbols/`, with a clean environment, since a
build step's points the compiler at the iOS SDK. That takes some seconds of an archive, and there is no
cache to go wrong. It is no target of `Package.swift`, so an app neither builds nor ships it, and no build
plugin: a plugin runs before the dSYM exists and cannot use the network.

**The same tool takes an archive that is finished**, `upload-symbols MyApp.xcarchive`: for a CI that calls it
after the archive, for an upload that was missed, and for a version that is out already. `--prefix` is the
one of `fsl upload-sourcemaps`. A `.env.local` is not read: the step's settings are Xcode's, and the sandbox
hides the project's files.

**What it reads of a dSYM.** `dwarfdump` gives the lines and the functions, inlined ones too. The header of
the DWARF file gives the UUID, the load address and the symbol table. `swift-demangle` and `c++filt` write
the names. The symbol table names what DWARF does not, such as the thunks the compiler makes. Where two
symbols share an address the linker has kept one copy of the code for several functions, and the map says
`<deduplicated_symbol>`, as `atos` does: naming one of them could be wrong. Each processor type in a dSYM
with a 64-bit build is a build of its own.

**Each map is checked before it is uploaded.** `dwarfdump` prints text that is made to be read, and a new
Xcode can change it. So the tool looks up some dozens of addresses of each dSYM, spread over the code and
with inlined ones among them, in the map and with `atos -i`. The number of levels, each file and each line
must be the same, and no more than one name in ten may differ. A wrong map is worse than none: it names the
wrong line.

**Xcode's script sandbox stays on.** The step names the files it reads as its input files, and Xcode then
lets it read them: the file inside the dSYM (the `.dSYM` folder is not enough), and the app's
`GoogleService-Info.plist`, best the copy inside the built app, whose path is the same in every project.
The input files are the list of what is uploaded, so an extension or a framework of the app's own is one
line more. The step warns about each dSYM beside them that it was not given. Xcode does not mind an input
file that is not there. The phase is the last one, with "Based on dependency analysis" unchecked.

**The phase is "For install builds only".** The script ends by itself in a build that is no archive, but it has
to be opened for that. With derived data inside the project's folder the package's checkout is there too, and
the sandbox refuses the script, so every build failed. With the box checked Xcode does not start it. An archive
does need it, so an archive's derived data is outside the project's folder, where Xcode puts it by default, or
the app has no phase and uploads the finished archive. The script and each file of `UploadSymbols/` as input files work
as well, and the folder does not; that list would break with each file we add.

**An archive read on its own uploads every dSYM in it**, a third party's too. One of an app or an extension
with no line numbers stops the run. Another with none is left out with a warning, since a vendor's library
often has only symbols.

**The column is the offset, and the line is the level of inlining.** Swift copies small functions into
their callers, so one address is often in several functions. Line 1 of the map holds the innermost,
line 2 the function it was copied into, and so on. So a reader looks one offset up in each line until
there is nothing, and has what `atos -i` gives.

**Piece `n` holds the offsets from `n` times 262,144**, as `sourcemaps/<UUID>/<n>.map`, with the UUID in
capitals, as `dwarfdump` and `UUID.uuidString` write it. A position that
goes on from the piece before is written again at its start, so a piece is read alone.

Names are written as Swift code shows them, not as the compiler stores them. One of more than 300 characters,
as of a symbol made for a nested SwiftUI type, loses its generic arguments, and one still too long is cut
and ends with `…`, for which a receiver takes no function's name. A place with no line, which
the compiler made up, has the source `<compiler-generated>`.

**A path starts at the top of the git repository that holds the project**, so a package beside the project
is still the app's own code, and where there is no repository, at the project's folder. A file outside
keeps its name only, so no name of a person's home folder is in the bucket or the log. For that the folder
is never the home folder or above it. The project's folder is `SRCROOT` in a step, and in an archive the
folder the compiler ran in for the file with `main`. `--project-folder` names another, and the tool warns
when no file of the app is inside it.

**The bucket is `FIREBASE_STORAGE_BUCKET`, or the `STORAGE_BUCKET` of the app's
`GoogleService-Info.plist`**, a file with a fixed format. With neither, the build says which to set.

**`gcloud` does the upload**, with the person's login, a key file or a CI's sign-in without a key. It is
the tool `fsl logs` uses, and a sign-in and an upload written in Swift would be a second copy of what
Google keeps right. All pieces go in one `gcloud storage cp`, compressed on the way and stored plain, so
no receiver meets a stored `Content-Encoding`. Uploading again writes the same bytes. Xcode starts a step
without the person's `PATH`, and `gcloud` run with Xcode's finds the wrong Python, so the tool asks the
account's own shell for its environment, and an interactive one when the first has no `gcloud`.
`FSL_GCLOUD` names a `gcloud` that neither finds. A key file is read as the other tools read it (root
`CLAUDE.md`, "The tools sign in with a key file"), and one inside the project is also an input file.

**The dSYM is still kept**, as Xcode does with each archive. A map can be made from it again, and the
frames of Apple's own frameworks are in neither: those lines stay addresses.

**Its tests are Mac only** (`UploadSymbolsTests`): they build a made-up app with its dSYM, hold every
address of it against `atos -i`, and upload to a fake `gcloud`. The maps in
`go/testdata/buildmaps/converter/` are what the converter writes from the places beside them, and the Node
and Go tests read them, so the converter and the receivers cannot drift apart.

## Entries wait on disk

The rule is the web's: saved, sent, then removed. A phone has room, so
the size is the one limit that differs, and an entry and its
attachments are files in one folder. 50 entries,
50 MB in all, 7 days. The folder is left out of backups.

An entry's attachments may hold 7 MB together, or what `configure` gets as `maxAttachmentBytes`, as
on the web (#118). One that does not fit is left out and named in `attachmentsFailed`, and the entry
is sent.

The waits after a failure, `FSL.EntryRefused`, the second send without files and the report of what was
dropped are the web's too. A callable's refusal is the `NSError` domain `com.firebase.functions` with the
code of `invalidArgument`, read with no Firebase. Its 413 cannot be told from a 500: both are `internal`.
The counts are a file beside the waiting entries. The report goes only while consent is `.granted`; under
`.pending` the counts are kept, and a no deletes them and counts nothing. An entry dropped while its first
send is still queued is counted only if that send fails.

They go after `configure`, when the connection comes back, on the minute timer while the app is
in front, and when it goes to the background, inside a background task so that iOS lets the send
finish. An app needs no queue of its own for feedback, so `sendFeedback` sends, as on the web.

## Screens, views and actions are marks

`.fslScreen(_:route:ids:)` is a place the person is in: the `screen`, `route` and `path` labels
and one `nav` step. The one in front names the entry. `.fslView(_:)` is a label only, joined in
`view` in the order they appeared, and holds only what the app marked as a view. A view leaves the
label when it disappears. SwiftUI does not say that a sheet covers a view, so a view under a sheet
stays in it.

**A mark in a hidden window does not count.** An app can show a message in a `UIWindow` of its own and
then set `isHidden`, and SwiftUI calls `onDisappear` for nothing there. So each mark holds a view of no
size, which tells it the window it is in, and fsl listens for UIKit's two notifications, a window
hidden and a window visible. The screen beneath is then in front, with its `nav` step, as when a sheet
closes. A window that is shown again counts as shown at that moment: its screen is in front, also of
one that appeared meanwhile. An app in the background hides no window, so its marks stay.

- The view has no size, so `ImageRenderer` draws nothing for it. With a size it draws a warning sign.
- The window is not asked when an entry is written: that can be on any thread, and only the main thread
  may ask.
- A window that is let go needs no rule of its own: SwiftUI then calls `onDisappear`. A mark also ends
  when its `@State` storage is released.

**A screen that covers the others says so:** `.fslScreen("Locked", inFront: true)`. An app can draw its lock
screen over everything, and a list beneath can finish loading after it and appear last. SwiftUI does not say
what is drawn on top, and the app knows. While such a mark is on show it is in front, whatever appears or is
is marked beneath it, and that adds no `nav` step. A screen marked inside it counts with it, so
the innermost names the entry, as elsewhere. Of two, the one shown last wins. When it goes, the screen that
would have been in front without it is, with its `nav` step. The web has no such mark: there the address
or its `navigatedTo` names the page, and nothing that loads late can.

**A button's action is named inside the button:** `Button("Pay", fslAction: "tap_pay") { pay() }`.
fsl adds the `action` step and then runs the app's action, so an error that action throws has the
step in its trail. Each form of SwiftUI's `Button` has the same form with `fslAction`: a title that
is translated, a title from a variable, a system image, a role, and any label the app draws.

There is no `.fslAction` view modifier. A modifier sees the touch and not the action, so it misses a
keyboard shortcut and VoiceOver, which press a button without a touch, and a tap gesture added to
a button in a `List` can stop the button from working. The step is part of the action, so it is there
exactly when the action ran: a disabled button adds nothing.

A test holds the string literal case: `Button("pay.title", fslAction: …)` must take the
`LocalizedStringKey` form, or the app loses its translations and nothing else fails.

**A switch or a picker is named on the value it changes:**
`Toggle("Save card", isOn: $saveCard.fslAction("save_card"))`. It is an extension of `Binding`, so
it works on any control that takes one, the app's own too. fsl adds the step and then sets the
value. A change the app makes itself adds nothing, which `.onChange(of:)` cannot tell apart: the
trail would say that the person moved a switch they never touched. The new value is not recorded.

Only for a value that changes once for each choice. A `Slider`, a `Stepper` or a `TextField` sets its
value many times and would fill the trail. There is
no second way that names the value where it is declared: it saves a few characters, and works only
for a value the view owns.

When a sheet or a pushed screen closes, the one beneath is in front again: it names the entries
that follow and adds a `nav` step. Two windows on an iPad share one trail, and the screen shown last
in either is in front. Screens that change places in one update leave one step, for the
one that stays.

**While a finger moves one screen off another, what comes into view is not yet a screen**, so a swipe that
is taken back changes nothing. A SwiftUI mark asks for the transition when it appears, and counts when that
transition ends and was not taken back, also where the screen that left has no mark. Nothing is asked between
two appearances, so this costs nothing per frame. A screen that first appears on the page that stays, during a
swipe that is then taken back, is not told apart from the one beneath, and waits until a marked screen goes.
A paged `TabView` has no transition: a page is a screen as soon as it comes into view, and one that is taken
back leaves a `nav` step for it and one for the page before.

**A screen shown by UIKit has the same mark, on its view controller:** `camera.fslScreen("Camera")`, called
once, where the app makes or shows it. It has the parameters of the SwiftUI one and follows the same rules, so
one rule covers an app: every screen gets `.fslScreen`. It counts while the controller's view is in a
window that is shown. When it goes, by a button, a swipe or code, the screen beneath is in front again, with its
`nav` step, and the app calls nothing. A second call renames the screen. The mark holds the controller weakly.

**fsl adds nothing to the controller and changes no method of UIKit: it looks.** Apple says the view hierarchy
of `UIImagePickerController` "is private and must not be modified", and of the mail and message composers "You
must not modify the view hierarchy presented by this view controller"; the hierarchy of `PHPickerViewController`
belongs to the system, and `SFSafariViewController` may not be obscured. So the view of no size that a SwiftUI
mark uses is not used here. A run loop observer compares each mark with `viewIfLoaded?.window`, at the end of
every turn of the main thread, after UIKit has drawn. That also never loads a view, and tells of a hidden window
with no notification. A turn in which nothing came or went compares each mark's window and nothing more, some
millionths of a second for ten marks: it runs with every frame.

- A call to fsl on the main thread looks first, so what is logged in the completion of a `dismiss` names the screen
  beneath. A call from another thread has what the last turn saw.
- While a finger is moving one screen off another, a controller that comes into the window is not yet a screen. One
  that is let go of never was, so a swipe that is taken back adds no step.
- A screen inside another is the one that names the entry: a child controller in a marked parent, a SwiftUI
  screen in a marked hosting controller, a marked controller in a SwiftUI screen (the SwiftUI screens around a
  place reach UIKit as a trait), and one presented by a marked controller. A presented controller's presenter is
  often the navigation or tab controller and not the marked child; the order in which they were shown then
  decides.
- On the simulator the mark was tried on the photo picker, the camera, the Safari view, the share sheet and the
  document picker: each was named while shown, the screen beneath came back, the console had no new warning and
  the delegate answered as before. The simulator makes no mail or message composer.

There is no `navigatedTo` on iOS, which the web has. It says "the person is here now" and nothing says when they
leave, so a camera over a checkout named every later entry `Camera`. A web page has no object that a mark
could be on; a UIKit screen has. Nor does fsl name a controller by itself: that takes a changed UIKit method, and
gives names such as `UIHostingController`. There is no `bc.nav` and no `setScreen`; the web removes both in 2.0.
The shared cases' `screen` step is played on iOS through a `package` entry of the client.

**Anything else is a step from code**, with the web's names: `FSL.bc.action("refresh_menu")`,
`FSL.bc.state("cart_emptied")` and `FSL.bc.handledError(error)`. A pull to refresh, a tap gesture
or a link that opened the app has no mark of its own, and gets none: a mark for each would always
miss one.

**A step's name is a `StaticString`, and a step carries no data** but a `nav` step's route and
path. The compiler then refuses a name with an email or an id in it. The web cannot check that. The
shared cases read names from files, so their runner uses an entry with `package` access that takes a
`String`.

`FSL.currentPlaceLabels()` returns the labels of where the person is now, as on the web. The
feedback form is a screen too, and without them every report comes from `Feedback`. The app takes
them when the form opens and passes them as `labels` to `FSL.sendFeedback`: labels the app
passes replace fsl's own on every call.

## Traces

A `step` whose call throws adds a `state` step to the trail, `<name> failed`, before the error
reaches the caller, and passes the error on unchanged. One that works adds nothing, and neither
does a cancelled call: a `CancellationError`, a `URLError` with the code `cancelled`, which is what
a cancelled network call throws, or `NSUserCancelledError`. The web does the same for its own.

The names are the web's: `FSL.configureTraces(["load_menu": TraceLimits(warnAfter: .seconds(3), steps:
["fetch": .seconds(1)])])`, `FSL.trace("load_menu") { t in try await t.step("fetch") { … } }`, and
`FSL.startTrace("load_menu")` for a run that begins in one place and ends in another. `trace` and
`step` pass on the result and the error, and run their closure where the caller runs, so a view
model on the main actor needs nothing extra.

A step that begins in one place and ends in another is `startStep`, then `end()` or `end(error)`. Its
`TraceStep` is `Sendable`, because a delegate or a completion handler answers on a thread of its own.

As on the web: one warning for a slow run, nothing for one in time, and the warning spends the
budget like any other. Limits are a `Duration`. Time is measured on a clock that a change of the
phone's date does not move. A run and its steps are judged each second and when they end. A run during which the app went to the background is not judged.

## Labels only a phone has

`platform` is `ios`, which Safari on an iPhone also sends; an entry with `browser` came from a
web page. `deviceModel` (`iPhone18,1`) and `osVersion` are fields of
`BaseLabels`, so `fsl logs` knows them.

## Tests

`FirebaseStructuredLoggerTesting` is a second product, for an app's tests. `captureEntries()`
gives the entries that were really sent, `settled()` waits for the sends, and `resetSession()` empties
the trail, the counts and the waiting entries, as on the web. It also forgets every screen and view, so
that one test's views do not reach the next: a marked view or view controller that is still on show is known
again only when it appears again. Asking each mark on show to name itself once more was left out, because it
would bring back the views that the reset is there to drop. What the shared cases need beyond that
(the clock, the connection, the background, a restart) has `package` access. It is not in the main product, so an app does not ship it.

The package's own tests need no phone and no cloud, and the shared cases run among them.

**The logic is tested on the Mac, with `swift test`, in seconds and with no simulator.** What only iOS has,
its windows, its notifications and its model name, is in `IPhoneTests` and needs one. A package's test process
has no window scene, so UIKit presents nothing there, no transition animates and on iOS 18 a tab bar does not
change tabs. Sheets, full screens, the camera, tabs and a swipe that is taken back are in `swift/PresentationTests/`, a small app of its own that its `run.sh` builds
with `swiftc` from the package's sources, runs on the simulator and reads. It uses public names only, and is no
target of `Package.swift`. So
the package builds for macOS, where it hears no background and no swipe: that is for its tests, and
only iOS is supported. `swift/test.sh` runs both parts. `swift/test.sh all` runs every test on a simulator,
before a release, because iOS can answer otherwise than the Mac.

**The live test runs the real package too.** `swift/live/` is a small program for the Mac, a package of its own
that names this one by path, so an app never builds it. `npm run smoke` starts it beside the web's
`realClient.ts`. Each of the two sends through the Firebase function and to the Go server, and one list of
checks reads what Google stored for all four, so a difference between two clients or two servers fails.
What only iOS has (`deviceModel`, `osVersion`, `nativeStack`) is checked for it alone. On a machine with no
Swift the leg is reported as not run, never as passed.

`swift/smoke/` is a small app for what no test can show: a release build on a real iPhone, a real
crash, a real log function. It is run by hand before a release that changes the iOS client, and
is in no test command, as the smoke run of the npm package is not. It sends with `URLSession`,
so it needs no Firebase, and it has one button for each thing to prove. The address of the log
function and the signing team are in a local settings file that git ignores, beside an example
file with empty values. A clone without that file builds for the Simulator and sends nowhere.

## Every public name

These signatures compile together in Swift 6 mode for iOS 18, called from a view, a model on the main
actor and an actor. A name that is not here is not public, and a test pins the list.

```swift
enum Consent { case pending, granted, notGranted }
struct FSL.LabelKey: Hashable, Sendable, ExpressibleByStringLiteral   // init(_ name: String), let name: String
typealias FSL.Labels = [LabelKey: String?]

FSL.configure(appId: String, releaseId: String, consent: Consent,
              minSeverity: LogSeverity? = nil, rateLimitOptions: RateLimitConfig = RateLimitConfig(),
              maxAttachmentBytes: Int = 7_000_000,
              logFunction: @escaping @Sendable (LogPayload) async throws -> Void)
FSL.httpsLogFunction(_ url: URL, token: (@Sendable () async throws -> String?)? = nil,
                     headers: (@Sendable () async throws -> [String: String])? = nil)
    -> @Sendable (LogPayload) async throws -> Void
struct FSL.EntryRefused: Error, Sendable              // init(_ answer: String, tooLarge: Bool = false)
FSL.setConsent(_: Consent)
FSL.setUser(_: String, labels: Labels = [:])
FSL.clearUser()
FSL.setLabels(_: Labels)

FSL.error(_ message: String, _ error: (any Error)? = nil, labels: Labels = [:],
          context: [String: any Encodable & Sendable] = [:], attachments: [String: Data] = [:],
          file: String = #fileID, line: Int = #line, function: String = #function)
FSL.warning(_ message: String, labels:, context:, attachments:)     // info and debug are the same
FSL.sendFeedback(_ text: String, labels:, attachments:)
FSL.sendTestLog()
FSL.enableCrashReports(hangSeverity: LogSeverity = .warning,
                       attachments: (@Sendable (LogPayload) -> [String: Data])? = nil)

FSL.bc.action(_: StaticString)
FSL.bc.state(_: StaticString)
FSL.bc.handledError(_: any Error)
FSL.currentPlaceLabels() -> Labels

FSL.configureTraces(_: [String: TraceLimits])
FSL.trace(_ name: StaticString, _ body: (Trace) async throws -> T) async rethrows -> T
FSL.startTrace(_ name: StaticString) -> Trace
Trace.step(_ name: StaticString, _ body: () async throws -> T) async rethrows -> T
Trace.startStep(_ name: StaticString) -> TraceStep
TraceStep.end(_ error: (any Error)? = nil)
Trace.end()

View.fslScreen(_: StaticString, route: StaticString? = nil, ids: [String] = [], inFront: Bool = false)
UIViewController.fslScreen(_: StaticString, route: StaticString? = nil, ids: [String] = [], inFront: Bool = false)
View.fslView(_: StaticString)
Button(…, fslAction: StaticString, …)
Binding.fslAction(_: StaticString)                                   // where Value: Sendable
```

`trace` and `step` also take `isolation: isolated (any Actor)? = #isolation`, which the caller never
writes: it is what lets their closures use the caller's own state. `path` is `route` with each `:key`
replaced, in order, by the next of `ids`; the shared cases give ids by key, and their runner puts
them in the route's order. `initLogger` is declared only to point to `configure`. Public too: `LogPayload` with its
`jsonObject` and, to read, its `message`, `severity`, `labels`, `breadcrumbs`, `context`, `error`, `attachments`
and `timestamp`, with `LogPayload.Breadcrumb` and `LogPayload.ErrorPayload`; `LogSeverity`, `RateLimitConfig` and
`TraceLimits`; and in the testing product `captureEntries()`, `entries`, `clear()`, `settled()` and `resetSession()`.
