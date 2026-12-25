# fsl capabilities for iOS

Swift package: `https://github.com/dasasian/firebase-structured-logger`. Products: `FirebaseStructuredLogger` for the app, `FirebaseStructuredLoggerTesting` for its tests. The class is `FSL`. iOS 18 or later, Swift 6 language mode, no Firebase dependency.

Each section below has the same four headings: Gives, Fits when, Add, Mistakes. A section is complete on its own.

## Setup and sending

### Gives
- `FSL.configure(appId:releaseId:consent:logFunction:)`, once, at launch. Every call of fsl then works from any thread, returns at once and keeps its order.
- `logFunction` is `@Sendable (LogPayload) async throws -> Void`. The send failed when it throws.
- `FSL.httpsLogFunction(url, token:, headers:)` is the ready `logFunction` for a receiver at an address. `token` is sent as `Authorization: Bearer …` and `headers` adds more, such as App Check's `X-Firebase-AppCheck`; both can be left out and both are asked for each send. They are closures, `@Sendable () async throws -> String?` and `-> [String: String]?`: `token: { try await session.currentToken() }`. A `nil` token sends no `Authorization` header, and when one of them throws the entry waits. It throws for every answer outside 200 to 299, for a redirect and when nothing has moved for a minute.
- With a Firebase callable: `{ _ = try await Functions.functions().httpsCallable("logFrontendEvent").call($0.jsonObject) }`.
- The server receives with `createClientLogFunction` (a Firebase callable) or `createHttpLogHandler` of the npm package `@dasasian/firebase-structured-logger/functions`, or with `NewHTTPLogHandler` of the Go module, each at version 1.6.0 or later.
- Labels on every entry: `appId`, `releaseId`, `platform` (`ios`), `deviceModel`, `osVersion`.
- `minSeverity` is the floor, one of `LogSeverity`'s `.error`, `.warning`, `.info`, `.debug`. By default `.debug` in a debug build and `.warning` in a release build, as Xcode built the package.
- `FSL.sendTestLog()` sends an error, a warning and an info entry with `labels.errorType="fsl-verify"`, to check a new setup.

### Fits when
- `@main` with `: App`, `UIApplicationDelegate`, `application(_:didFinishLaunchingWithOptions:)`, with no `FSL.configure(`.
- `import OSLog`, `Logger(subsystem:`, `os_log(`, `print(error` as the only record of a failure.
- `import FirebaseFunctions`, `httpsCallable(` or `URLSession` calls to the app's own backend.
- A `Package.swift` or `project.pbxproj` with no `firebase-structured-logger`.

### Add
In Xcode add the package by its address and its product `FirebaseStructuredLogger` to the app target. Call this once at launch, from the `App`'s `init()` or the app delegate. In a Firebase app, after `FirebaseApp.configure()`, pass the callable as `logFunction` instead.
```swift
import FirebaseStructuredLogger
import Foundation

func setUpLogging() {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "0"
    let build = info?["CFBundleVersion"] as? String ?? "0"
    let answer = UserDefaults.standard.object(forKey: "sharesDiagnostics") as? Bool
    FSL.configure(
        appId: "my-app",
        releaseId: "\(version)+\(build)",
        consent: answer.map { $0 ? Consent.granted : .notGranted } ?? .pending,
        logFunction: FSL.httpsLogFunction(URL(string: "https://api.example.com/fsl-client-logs")!)
    )
}
```

### Mistakes
- `call($0)` to a Firebase callable → `call` takes `Any`, so it compiles, and then refuses the struct on every send → `call($0.jsonObject)`.
- A `logFunction` that returns when the server refused the entry, such as `URLSession.shared.data(for:)` with no check of the status → the entry counts as sent and is deleted → throw for every answer outside 200 to 299, or use `FSL.httpsLogFunction`.
- `FSL.httpsLogFunction(` with no `headers` in an app whose server checks App Check → the callable added `X-Firebase-AppCheck` by itself and this does not, so every entry is refused → give it in `headers`.
- A token read once and returned by `token:` ever after → tokens expire and later sends fail → read the current token inside the closure.
- `FSL.initLogger(` → the web's name, which does not compile → `FSL.configure(appId:releaseId:consent:logFunction:)`.
- A second `FSL.configure(` expected to be independent → it replaces the first and forgets the user and the labels of `setLabels` → configure once, at launch.
- A log call before `configure`, such as in a property initializer of the `App` → the entry is dropped → configure first.
- `releaseId` a literal, or the version without the build number → two builds cannot be told apart → `"\(version)+\(build)"`.
- `FSL.info(` or `FSL.debug(` expected from a release or TestFlight build → the floor there is `.warning` → pass `minSeverity: .info`. An app with build configurations of its own names passes `minSeverity` too.
- Entries expected from an Xcode preview or an app extension → a preview sends nothing and an extension is not supported → try it in the app.

## Consent

### Gives
- `consent` of `FSL.configure` has no default: `Consent` is `.pending`, `.granted` or `.notGranted`. `FSL.setConsent(_:)` changes it at any time.
- `.pending`: the trail is kept and entries wait on the phone, within the limits of the waiting entries.
- `.granted`: entries are sent, with those that waited.
- `.notGranted`: no trail is recorded, entries are not sent, and those that waited are deleted, with the crash records.
- Feedback is sent in every case, with the trail only under `.granted`.
- fsl does not keep the answer: the app passes it at each launch. It asks the person nothing.
- Apple asks for consent before an app collects usage data, with an easy way to withdraw it (App Review 5.1.1), and before it records what the person does (2.5.14). The package holds a privacy manifest, which lists the most fsl can collect; Performance Data in it is for `enableCrashReports()` (freezes) and traces with limits, so an app that uses neither sends none through fsl. The answers in App Store Connect are the app's.

### Fits when
- `FSL.configure(` with `consent: .granted` written as a fixed value.
- `@AppStorage(` or `UserDefaults` keys with `consent`, `analytics`, `tracking`, `diagnostics` or `privacy` in their names.
- `Analytics.setAnalyticsCollectionEnabled(`, `ATTrackingManager`, a settings screen or an onboarding screen.

### Add
Pass the saved answer to `configure`, `.pending` while there is none, and call `setConsent` when the person answers.
```swift
import FirebaseStructuredLogger
import SwiftUI

struct DiagnosticsSetting: View {
    @AppStorage("sharesDiagnostics") private var sharesDiagnostics = false

    var body: some View {
        Toggle("Share diagnostics", isOn: $sharesDiagnostics)
            .onChange(of: sharesDiagnostics) { _, agreed in
                FSL.setConsent(agreed ? .granted : .notGranted)
            }
    }
}
```

### Mistakes
- `consent: .granted` before the person agreed, in an app that asks → entries and the trail leave the phone without their yes → `.pending` until they answer.
- `consent: .notGranted` while the person has not been asked → what happens before the answer is lost, and waiting entries and crash records are deleted → `.pending`.
- `consent: .pending` written as a fixed value, with `setConsent(` only on the screen that asks → the next launch starts at `.pending` again, so entries wait until they are dropped → pass the saved answer to `configure`.
- Nothing arriving in a new setup under `.pending` → entries wait → `FSL.setConsent(.granted)`.

## Errors and warnings

### Gives
- `FSL.error(message, error)` writes an `ERROR`. The message says what the app was doing. The error gives the label `errorType`, its type and case (`SaveError.diskFull`, without the values in the case; `URLError.timedOut`; `NSCocoaErrorDomain 4`), its description (`errorDescription` of a `LocalizedError`, else the `errorType`) and its underlying error as `cause`. The error can be left out.
- The file, line and function that logged it, and the call stack as addresses in `error.nativeStack`.
- `FSL.warning`, `FSL.info` and `FSL.debug` take a message. Every call takes `labels:`, `context:` (any `Encodable & Sendable` values) and `attachments:`.
- A repeated error (same `errorType`, message, screen and last 3 actions) is sent in full 3 times, then counted; the count goes when the app goes to the background or after an hour.
- At once 50 entries can go, then one a minute, the last 10 of the 50 for errors only. `rateLimitOptions: RateLimitConfig(burstLimit:rechargeSecondsPerLog:reservedForErrors:duplicateLimit:summaryIntervalMinutes:)` changes this.
- fsl hears no error by itself: there is no global handler for Swift errors.

### Fits when
- `catch {` blocks that are empty, or only `print(` or set a message to show.
- `try?` on a call that saves, pays, signs in or syncs.
- `Task {` with a `try` and no `catch`.
- `case .failure(` in completion handlers, `.sink(receiveCompletion:`.
- A function of the app's own named `logError` or `report(error`.

### Add
```swift
import FirebaseStructuredLogger
import Foundation

func refreshOrders(from address: URL) async {
    do {
        _ = try await URLSession.shared.data(from: address)
    } catch let error as URLError where error.code == .cancelled {
        FSL.debug("refreshing the orders was cancelled")
    } catch {
        FSL.error("refreshing the orders failed", error, context: ["attempt": 1])
    }
}

func cacheWasStale(ageInSeconds: Int) {
    FSL.warning("the order cache was stale", context: ["ageInSeconds": ageInSeconds])
    FSL.info("reading the orders from the server")
}
```

### Mistakes
- `Task { try await save() }` whose result nobody awaits → Swift drops the error and nothing hears it → `do`, `catch` and `FSL.error(` inside the task.
- `FSL.error("\(error)")` or a message that holds the error → the entry has no `errorType` of the error, and each new text is a new error to the repeat count → `FSL.error("saving the draft failed", error)`.
- An id, a name or an email in the message, such as `"order \(order.id) failed"` → every repeat looks like a new error, and personal data is in the logs → a fixed message, and the id as a label.
- A `LocalizedError` whose `errorDescription` holds an email or a name → the description is sent → keep personal data out of it.
- An app's own wrapper around `FSL.error(` without `file: String = #fileID, line: Int = #line, function: String = #function` passed on → every error seems to come from the wrapper → take them and pass them on.
- `minSeverity: .error` in a release build → warnings, freezes, slow traces and the report of dropped entries are not sent → leave the default.

## Breadcrumbs

### Gives
- A trail of the last 50 steps, at most 5 minutes old, on every entry but the count of a repeated error. Feedback carries it only under `.granted` consent. `FSL.clearUser()` empties it.
- `FSL.bc.action(name)` for what the person did, `FSL.bc.state(name)` for what became so, `FSL.bc.handledError(error)` for an error the code handled and did not log. A name is a `StaticString` and a step carries no data.
- With no code: a `nav` step for each marked screen, an `error` step for each error that reaches the logger, and the `state` steps `connection_lost`, `connection_back`, `app_background`, `app_foreground` and `memory_warning`.

### Fits when
- `.onTapGesture`, `.refreshable`, `.onOpenURL`, `.swipeActions`, `@IBAction`, `UIAction(`: things the person does that no `Button` names.
- `catch {` blocks that handle an error, do not log it, and continue.
- `NWPathMonitor`, `didEnterBackgroundNotification`, `scenePhase`, `didReceiveMemoryWarningNotification`.

### Add
```swift
import FirebaseStructuredLogger
import Foundation

struct Draft: Decodable {
    let text: String
}

func restoreDraft(from saved: Data) -> Draft? {
    FSL.bc.action("restore_draft")
    do {
        return try JSONDecoder().decode(Draft.self, from: saved)
    } catch {
        FSL.bc.handledError(error)
        FSL.bc.state("draft_discarded")
        return nil
    }
}
```

### Mistakes
- `FSL.bc.handledError(error)` next to `FSL.error(` for the same error → the logger adds an `error` step by itself, so the entry lists its own error or the trail shows it twice → remove the `handledError` call.
- `FSL.bc.state(` for the connection, the background or a memory warning → fsl adds these steps, so the trail shows each twice → delete the call.
- `FSL.bc.action("open_\(item.id)")` → does not compile, a name is fixed in the code → a fixed name; log the id as a label where an entry is written.
- A step for every row, key press or tick of a timer → the 50 steps fill and push out the ones that matter → name what starts something.

## Screens and views

### Gives
- `.fslScreen(name, route:, ids:)` marks a place the person is in: the labels `screen`, `route` and `path` and one `nav` step. `path` is `route` with each `:key` replaced, in order, by the next of `ids`. The innermost mark names the entry, else the one shown last.
- `controller.fslScreen("Camera")` is the same mark on a `UIViewController`, called once where the app makes it. When the controller goes, the screen beneath is in front again. It works on Apple's own controllers, and one that SwiftUI shows through a `UIViewControllerRepresentable` is marked in `makeUIViewController`; its sheet or cover then needs no mark of its own.
- `.fslScreen("Locked", inFront: true)` is for a screen the app draws over all the others: nothing that appears beneath it changes the screen.
- `.fslView(name)` marks a part of a screen: the label `view`, joined with ` › `. It adds no step. A view under a sheet stays in it.
- A mark in a hidden `UIWindow` does not count until the window is shown again.

### Fits when
- `NavigationStack`, `NavigationSplitView`, `NavigationLink`, `.navigationDestination(`, `TabView`.
- `.sheet(`, `.fullScreenCover(`, `.popover(`.
- `UIViewController`, `UIHostingController`, `UIImagePickerController`, `PHPickerViewController`, `SFSafariViewController`, `MFMailComposeViewController`, `.present(`, `.pushViewController(`.
- `.overlay {`, `ZStack` with an `if`, `.zIndex(`, a `UIWindow(` of the app's own.

### Add
Give every screen a mark, and each sheet's and cover's content one where it is presented.
```swift
import FirebaseStructuredLogger
import SwiftUI

struct OrdersScreen: View {
    let orderIds: [String]
    let isLocked: Bool
    @State private var isShowingHelp = false

    var body: some View {
        NavigationStack {
            List(orderIds, id: \.self) { id in
                NavigationLink("Order \(id)") {
                    List { Text("Total").fslView("OrderSummary") }
                        .fslScreen("Order", route: "/orders/:id", ids: [id])
                }
            }
            .toolbar { Button("Help", fslAction: "open_help") { isShowingHelp = true } }
            .sheet(isPresented: $isShowingHelp) {
                Text("Help").fslScreen("Help")
            }
            .fslScreen("Orders", route: "/orders")
        }
        .overlay {
            if isLocked {
                Color.black.fslScreen("Locked", inFront: true)
            }
        }
    }
}
```
A screen that UIKit shows:
```swift
import FirebaseStructuredLogger
import SafariServices
import UIKit

@MainActor
func showTerms(from presenter: UIViewController) {
    let terms = SFSafariViewController(url: URL(string: "https://example.com/terms")!)
    terms.fslScreen("Terms")
    presenter.present(terms, animated: true)
}
```

### Mistakes
- `.sheet(` or `.fullScreenCover(` whose content has no mark → its entries do not name it and the trail has no step for it → mark the content.
- One mark on the `NavigationStack` or the `TabView` only → every screen inside has that name → mark each destination and each tab's content.
- `.fslScreen("Order \(order.id)")` → does not compile, a name is fixed in the code → `.fslScreen("Order", route: "/orders/:id", ids: [order.id])`.
- `ids:` with no `route:` → there is no `path` to put them in → give the route with one `:key` for each id.
- An email or a name in `ids:` → it is in the `path` label and the trail → an opaque id.
- A lock screen drawn over the app with no `inFront: true` → a list beneath that loads late takes the screen → mark it `inFront: true`.
- `.fslScreen` on a card, a row or a panel → it names the whole entry and adds a `nav` step → `.fslView`.
- `.fslView` on every row of a list → the label repeats the name → mark the list once.
- An invisible SwiftUI view added to a UIKit controller to carry the mark, or a mark in `UIImagePickerController`'s view → Apple forbids changing some of these views → `controller.fslScreen(`.
- `FSL.navigatedTo(`, of 1.6.0-rc.1 → does not compile → `controller.fslScreen("Camera")`, once, where the app makes the controller.

## Actions

### Gives
- `Button(…, fslAction: "tap_pay") { pay() }` adds the `action` step and then runs the action, so an error the action throws has the step in its trail. Every form of SwiftUI's `Button` has it, after its other arguments: a title, `systemImage:`, `image:`, `role:` (`Button("Sign out", role: .destructive, fslAction: "sign_out")`) and a `label:` closure. A disabled button adds nothing.
- `$value.fslAction("save_card")` on a `Binding` adds the step when the control sets the value: a `Toggle`, a `Picker` or a control of the app's own. A change the app makes itself adds nothing, and the value is not recorded.
- A `NavigationLink` or a tab needs no action: the marked screen it shows is a step.
- The last 3 action names tell two repeats of one error apart.

### Fits when
- `Button(`, `Button {`, `Toggle(`, `Picker(`.
- `.onChange(of:` that records what the person chose.
- `.onTapGesture`, `.simultaneousGesture(TapGesture`, `.refreshable`, `.onOpenURL`, `UIButton`, `@IBAction`.

### Add
A `Button` is named inside it and a switch or picker on its binding; anything else is a call of `FSL.bc.action`.
```swift
import FirebaseStructuredLogger
import SwiftUI

struct CheckoutControls: View {
    @State private var savesCard = false
    @State private var isPaying = false

    var body: some View {
        List {
            Toggle("Save card", isOn: $savesCard.fslAction("save_card"))
            Button("Pay", fslAction: "tap_pay") { isPaying = true }
            Button(fslAction: "tap_help") {
                isPaying = false
            } label: {
                Image(systemName: "questionmark")
            }
        }
        .refreshable {
            FSL.bc.action("refresh_checkout")
        }
    }
}
```

### Mistakes
- `FSL.bc.action(` inside the action of a `Button(…, fslAction:` → one press leaves two steps → remove the call.
- `.onChange(of: isOn) { FSL.bc.action(` → it also records the changes the app makes, as if the person had moved the switch → `$isOn.fslAction(`.
- `.fslAction(` on the binding of a `Slider`, a `Stepper` or a `TextField` → they set their value many times and fill the trail → call `FSL.bc.action` when the person is done.
- `.simultaneousGesture(TapGesture` on a `Button` to record it → it misses a keyboard shortcut and VoiceOver, and can stop a button in a `List` from working → `Button(…, fslAction:`.
- `Button("Pay") { pay() }.fslAction("tap_pay")` → there is no view modifier, it does not compile → `Button("Pay", fslAction: "tap_pay") { pay() }`.

## User and labels

### Gives
- `FSL.setUser(userId, labels:)` puts `userId` and the extra labels on every entry until `FSL.clearUser()`, which also empties the trail.
- `FSL.setLabels(_:)` puts labels of the whole app on every entry from then on, before sign-in and after it. It adds to those set before; a key with `nil` is removed. They last as long as the run.
- `labels:` on any log call. `FSL.Labels` is `[FSL.LabelKey: String?]`. `extension FSL.LabelKey` declares a name once, so a mistyped `.storeId` does not compile; plain text and `FSL.LabelKey("storeId")` work too.
- Where two have the same name, the narrower wins: fsl's own, then the app's, then the user's, then the call's. A `nil` value removes fsl's own.

### Fits when
- `addStateDidChangeListener`, `signIn(`, `signOut(`, `Auth.auth().currentUser`, `ASAuthorizationController`.
- Log calls that repeat the same label.
- A value fixed for a device or a build and passed again and again: a store, a tenant, an environment.

### Add
Call `setUser` and `clearUser` where the sign-in state changes, and `setLabels` as soon as the app knows the value, at each launch.
```swift
import FirebaseStructuredLogger

extension FSL.LabelKey {
    static let storeId: Self = "storeId"
    static let basketId: Self = "basketId"
}

func storeWasChosen(_ storeId: String) {
    FSL.setLabels([.storeId: storeId])
}

func userChanged(to userId: String?) {
    if let userId {
        FSL.setUser(userId, labels: ["plan": "team"])
    } else {
        FSL.clearUser()
    }
}

func checkoutFailed(_ basketId: String, _ error: any Error) {
    FSL.error("checkout failed", error, labels: [.basketId: basketId])
}
```

### Mistakes
- `FSL.setUser(` on sign-in with no `FSL.clearUser()` on sign-out → the next person inherits the id and the trail → call it when the user becomes `nil`.
- An email, a name or a phone number as the user id or a label's value → labels are written to the logs as they are → an opaque id.
- A fact of the device given to `setUser`, such as `setUser(uid, labels: ["storeId": …])` → entries before sign-in and after sign-out lack it → `FSL.setLabels(`.
- `FSL.setLabels(` only where the value is chosen → labels last as long as the run, so the next launch lacks it → set it at each launch from the saved value.
- `userId` passed in `labels:` on log calls → `setUser` adds it → remove it.
- Treating `userId` as verified → the app reports it → the server's own entries carry the verified one.

## Feedback and attachments

### Gives
- `FSL.sendFeedback(text, labels:, attachments:)` writes a `NOTICE` entry (`LogSeverity.notice`) with `labels.feedback="true"`, the screen and the user, and the trail under `.granted` consent. Sent whatever the consent and `minSeverity`, under no limit, and not to Error Reporting. With no connection it waits and is sent later.
- `FSL.currentPlaceLabels()` returns `screen`, `route`, `path` and `view` as they are now; passed as `labels`, they replace those of the form.
- `attachments:` on every log call is `[String: Data]`. The server stores each as `logAttachments/{logId}/{name}` in Cloud Storage and marks the entry `hasAttachments="true"`.
- `maxAttachmentBytes` of `configure` is the most that one entry's attachments hold together, 7,000,000 by default. They are taken in the order of their names; one that does not fit is left out, named in `labels.attachmentsFailed`, and the entry is sent.
- The server needs a bucket: named on the receiving handler, or `firebase-admin`'s default one.

### Fits when
- A "report a problem", "feedback" or "support" button, form or view.
- `MFMailComposeViewController`, `mailto:`, `openURL(` to a support address, shake to report (`motionEnded(`).
- `UIGraphicsImageRenderer`, `ImageRenderer`, `drawHierarchy(`, `PhotosPicker`, `pngData()`, `jpegData(`.

### Add
Take the place where the form is opened, before the form is on screen.
```swift
import FirebaseStructuredLogger
import SwiftUI

struct ReportProblemButton: View {
    let screenshot: Data?
    @State private var openedFrom: FSL.Labels = [:]
    @State private var isReporting = false
    @State private var text = ""

    var body: some View {
        Button("Report a problem", fslAction: "open_report") {
            openedFrom = FSL.currentPlaceLabels()
            isReporting = true
        }
        .sheet(isPresented: $isReporting) {
            Form {
                TextField("What happened?", text: $text)
                Button("Send", fslAction: "send_report") {
                    let files = screenshot.map { ["screenshot.png": $0] } ?? [:]
                    FSL.sendFeedback(text, labels: openedFrom, attachments: files)
                    isReporting = false
                }
            }
            .fslScreen("Feedback")
        }
    }
}
```

### Mistakes
- `FSL.error(` or `FSL.info(` for what a person typed → feedback has its own severity and is under no limit or consent → `FSL.sendFeedback(`.
- `FSL.sendFeedback(` from a form with no place labels → every report says the form's screen → pass `FSL.currentPlaceLabels()`, taken when the form opens.
- `FSL.currentPlaceLabels()` called in the form's `onAppear` or on Send → it returns the form's own place → call it in the control that opens the form.
- UI that waits for a reference from `sendFeedback` → it returns nothing → show the thank-you at once.
- `data.base64EncodedString()` turned back into `Data` as an attachment → it is stored as its letters → pass the raw `Data`.
- A large value in `context:` or a label → an entry over 256 KB fails to write → an attachment.
- `maxAttachmentBytes` raised past what the server takes, counting the third that base64 adds (10 MB for a function) → `httpsLogFunction` is refused and sends the entry without its files, and a callable's entry is tried for 7 days and deleted, its message too → keep it under three quarters of the server's limit.

## Crash and freeze reports

### Gives
- `FSL.enableCrashReports()` sends crashes and freezes that MetricKit reports, at a later launch. fsl installs no crash handler, so another crash reporter works beside it.
- A crash is an `ERROR`, `The app crashed`, with `errorCategory="crash"` and the trail, screen, labels and release of the run it happened in.
- A freeze the app came back from is a `WARNING`, `The app froze for 6.2 s`; `hangSeverity: .error` changes that. It has the labels and release of its run, and no trail and no screen or view.
- `attachments:` is asked once for each report, of a crash or a freeze, off the main thread and never under `.notGranted`, for files to send with it. It gets the report as a `LogPayload` with the labels of the run that crashed. A report waits a minute for it at most, and then goes without files.

### Fits when
- `fatalError(`, `try!`, `as!`, force unwraps in code that runs for users.
- `MXMetricManager`, `MetricManager`, `MXMetricManagerSubscriber`, `NSSetUncaughtExceptionHandler`, `Crashlytics`.
- A log file of the app's own: `FileHandle`, `.appending(path: "logs")`, `CocoaLumberjack`.

### Add
Call it at launch, after `FSL.configure`. An app with no log of its own writes `FSL.enableCrashReports()` alone. One that has a log names this run's file in a label and finds the file of the report by it.
```swift
import FirebaseStructuredLogger
import Foundation

func startCrashReports() {
    let logs = URL.cachesDirectory.appending(path: "logs")
    let logOfThisRun = "\(Int(Date.now.timeIntervalSince1970)).txt"
    FSL.setLabels(["logFile": logOfThisRun])
    FSL.enableCrashReports(attachments: { report in
        guard let logOfThatRun = report.labels["logFile"],
              let log = try? Data(contentsOf: logs.appending(path: logOfThatRun))
        else { return [:] }
        return ["log.txt": log]
    })
}
```

### Mistakes
- A report expected at once → it comes at a later launch, often the next, can take a day and may not come → open the app again later.
- A report expected from the Simulator or a run with the debugger attached → neither is reported → an iPhone, the app opened from the Home Screen, with "Share iPhone Analytics" and "Share With App Developers" on.
- A trail or a screen expected on a freeze → nobody knows when in the run the app froze, so it has neither → read its stack.
- The log file found by this run's name inside `attachments:` → the report is of an earlier run, so the wrong log is sent → `report.labels["logFile"]`.
- `FSL.enableCrashReports(` called after sign-in or in a view's `onAppear` → a crash before it leaves no record of its run, so no trail → call it at launch.
- `hangSeverity: .info` → below the release floor, so no freeze is sent → `.warning` or `.error`.
- The app's own `MXMetricManagerSubscriber` that also logs each diagnostic → each crash is logged twice → remove its log call.

## Readable stacks

### Gives
- One Xcode build step, `swift/upload-symbols` of this package, turns each archive's dSYMs into maps and uploads them to the app's Cloud Storage bucket as `sourcemaps/<build UUID>/<n>.map`.
- The receiver then writes `error.readableStack`, with function, file and line for each address, beside `error.nativeStack`, and a crash's stack names the first place in the app's own code.
- The server needs the receiver of version 1.6.0 or later and the same bucket and prefix (`bucket`, or `sourceMaps: { bucket, prefix }`). `fsl upload-sourcemaps` uploads web maps only, not an iOS build's.
- With no map an address stays an address, and each place that crashes is a new group in every build.

### Fits when
- An app's `project.pbxproj` with `firebase-structured-logger` and no build phase that runs `upload-symbols`.
- `xcodebuild archive`, `fastlane`, `ci_scripts/`.
- Entries whose `error.nativeStack` has no `error.readableStack` beside it.

### Add
In the app target's Build Phases add a Run Script phase, keep it the last one, check "For install builds only" and uncheck "Based on dependency analysis". Its script, for a package added by its address (for a local package, the path to it):
```bash
"${BUILD_DIR%/Build/*}/SourcePackages/checkouts/firebase-structured-logger/swift/upload-symbols"
```
Its Input Files, the second only in an app with a `GoogleService-Info.plist`; add the file inside the dSYM of each extension and framework of the app too:
```text
$(DWARF_DSYM_FOLDER_PATH)/$(DWARF_DSYM_FILE_NAME)/Contents/Resources/DWARF/$(PRODUCT_NAME)
$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/GoogleService-Info.plist
```
Only an archive uploads. It needs `gcloud` on the Mac or CI, signed in or with `GOOGLE_APPLICATION_CREDENTIALS`, and the role `roles/storage.objectUser` on the bucket. The bucket is the `STORAGE_BUCKET` of the plist, or the build setting `FIREBASE_STORAGE_BUCKET`. `--prefix=<path>` sets another prefix than `sourcemaps`. `FSL_UPLOAD_MAPS=off` builds without maps. A finished archive is uploaded with `upload-symbols MyApp.xcarchive`.

### Mistakes
- The upload phase placed before other build phases → the dSYMs and the built plist it reads may not be there yet → keep it the last phase.
- The phase without "For install builds only", and derived data inside the project's folder (`-derivedDataPath`) → the sandbox refuses the script itself, `upload-symbols: Operation not permitted`, and every build fails → check the box.
- `xcodebuild archive` with derived data inside the project's folder → the same refusal, and the archive fails, also with `FSL_UPLOAD_MAPS=off` → derived data outside the project's folder, as Xcode has it by default, or no build phase and `upload-symbols MyApp.xcarchive` after the archive.
- The `.dSYM` folder as the input file → Xcode's sandbox still refuses to read it → name the file inside, `.dSYM/Contents/Resources/DWARF/<name>`.
- `GoogleService-Info.plist` not among the input files, with no `FIREBASE_STORAGE_BUCKET` → the sandbox hides it, there is no bucket and the archive stops → add the plist's line.
- `ENABLE_USER_SCRIPT_SANDBOXING = NO` for the step → it is not needed → keep the sandbox and list the input files.
- Debug Information Format `DWARF` for the configuration that is archived → there is no dSYM and the archive stops → `DWARF with dSYM File`.
- An extension's or an own framework's dSYM not among the input files → the step warns, and a crash in it stays unreadable → add its line.
- `FSL_UPLOAD_MAPS=off` set for the builds that are released → their stacks stay addresses → set it only where a build is not released.
- Another bucket or prefix at the receiver than at the upload → the maps are not found → the same values at both ends.

## Timing traces

### Gives
- A `WARNING` when a named run or one of its steps passes its limit, one for a run at most. A step and a run are judged when they end, and once a second while they go, so one that never finishes is found. The message ends in `, still waiting` when what passed its limit has not finished. One in time sends nothing, and a run during which the app was in the background is not judged.
- `FSL.trace(name) { trace in … }` with `trace.step(name) { … }` passes on the result and the error. `FSL.startTrace(name)` gives a `Trace`, ended by `trace.end()`, for a run that ends elsewhere; `trace.startStep(name)` gives a `TraceStep` with `end()` or `end(error)`, callable from any thread.
- A step that throws, or `end(error)`, adds the step `<name> failed` to the trail; a cancelled call adds nothing.
- Labels `trace`, `run`, `slow` (`trace` or `step`), `step`, and `context.timing`.

### Fits when
- `async let`, `withTaskGroup(`, `.task {` loading a screen from several calls.
- `ContinuousClock`, `CFAbsoluteTimeGetCurrent`, `Date()` subtraction, `os_signpost`, `OSSignposter`.
- Completion handlers and delegates that end work another function began.

### Add
Set the limits at launch, before the first run.
```swift
import FirebaseStructuredLogger
import Foundation

func setTraceLimits() {
    FSL.configureTraces([
        "load_menu": TraceLimits(warnAfter: .seconds(3), steps: ["fetch": .seconds(1)]),
        "sync": TraceLimits(steps: ["upload": .seconds(10)]),
    ])
}

func loadMenu(from address: URL) async throws -> Data {
    try await FSL.trace("load_menu") { trace in
        try await trace.step("fetch") {
            try await URLSession.shared.data(from: address).0
        }
    }
}

func sync(upload: (@escaping @Sendable ((any Error)?) -> Void) -> Void) {
    let trace = FSL.startTrace("sync")
    let uploading = trace.startStep("upload")
    upload { error in
        uploading.end(error)
        trace.end()
    }
}
```

### Mistakes
- A trace with no entry in `configureTraces(` → never reported → give it limits.
- `configureTraces(` after the first run started, or a second call with only the new names → limits are read when a run starts, and each call replaces them all → one call at launch.
- `startTrace(` with a path that returns without `end()` → reported as slow once its limit passes → end it on every path, or use `FSL.trace`.
- `startStep(` around one call that returns or throws → a path can miss `end` → `step(name) { … }`.
- `uploading.end()` where the work failed → the trail has no `upload failed` → `uploading.end(error)`.
- A step or run name built from a value → does not compile → a fixed name.
- Traces used for percentiles → only slow runs are sent → a monitoring tool.

## Entries that wait, are refused or dropped

### Gives
- An entry is on disk before the log call returns and is removed when its send has succeeded, so one written offline or just before the app is killed goes later. At most 50 entries, 50 MB and 7 days.
- Waiting entries go after `configure`, when the connection comes back, each minute while the app is in front, and when it goes to the background. After each failure an entry waits longer: 1, 2, 4, 8, 16, 32 minutes, then an hour.
- One sent late has `labels.sentLate="true"` and its own `timestamp`. `labels.clientEntryId` is the same on every attempt, so an entry that arrived twice can be told.
- A `logFunction` throws `FSL.EntryRefused(answer)` for an entry the server will never take: it is dropped at once. With `tooLarge: true` it goes once more without its files. It holds `.answer` and `.tooLarge`. `FSL.httpsLogFunction` throws it for 400 and 413, and a callable's `invalid-argument` counts as one.
- After the next send that succeeds, one `WARNING`, `fsl dropped 3 entries`, with `jsonPayload.droppedEntries` (`refused`, `expired`, `noRoom`) and `jsonPayload.lastAnswer`.

### Fits when
- A `logFunction` of the app's own: `URLSession.shared.data(for:`, `URLRequest(` or a gRPC call inside it.
- An offline queue or a retry of log sends in the app's own code.
- `NWPathMonitor` or `BGTaskScheduler` used to send logs later.

### Add
`FSL.httpsLogFunction` does this by itself. A function of the app's own says which answers are final.
```swift
import FirebaseStructuredLogger
import Foundation

func sendToTheLogServer(_ payload: LogPayload) async throws {
    var request = URLRequest(url: URL(string: "https://api.example.com/fsl-client-logs")!)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONEncoder().encode(payload)
    let (_, response) = try await URLSession.shared.data(for: request)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    if status == 422 { throw FSL.EntryRefused("422") }
    if status == 413 { throw FSL.EntryRefused("413", tooLarge: true) }
    guard 200..<300 ~= status else { throw URLError(.badServerResponse) }
}

func setUpLoggingToTheLogServer() {
    FSL.configure(appId: "my-app", releaseId: "1.0+1", consent: .pending, logFunction: sendToTheLogServer)
}
```

### Mistakes
- `throw FSL.EntryRefused(` for a 401, 403, 404, 5xx or a network error → the entry is lost, though a new sign-in, a deploy or a connection would have delivered it → throw any other error.
- `FSL.EntryRefused(` with the response body or an error's description → it is written to the logs → a status or a short code.
- A queue or a retry of the app's own around `logFunction` → fsl keeps the entry and tries again, so it arrives twice → send once and throw.
- A `logFunction` that waits with no time limit → entries are sent one at a time and the rest wait behind it → give the request a timeout.

## Testing what an app logs

### Gives
- `captureEntries()` returns a `Capture`: `.logFunction` for `configure`, `.entries` with what was sent after the floor, the limits and the consent, `.clear()`, and `await .settled()` for the sends already started.
- `resetSession()` empties the trail, the counts and the waiting entries and forgets every screen and view. The setup, the consent, the user and the app's labels stay.
- A `LogPayload` can be read: `.message`, `.severity`, `.labels`, `.context`, `.attachments`, `.timestamp`, `.breadcrumbs` and `.error`.
- `LogPayload.Breadcrumb` has `.timestamp`, `.name`, `.data` and `.type`, a `LogPayload.Breadcrumb.Kind`: `.nav`, `.action`, `.state` or `.error`.
- `LogPayload.ErrorPayload` has `.message`, `.stack`, `.name`, `.cause` and `.nativeStack`.
- `FSL.LabelKey` has `.name`, to check the labels an app's code builds.

### Fits when
- Test files with `import XCTest` or `import Testing` in an app that imports `FirebaseStructuredLogger`.
- A hand-written fake `logFunction` in a test.

### Add
Add the product `FirebaseStructuredLoggerTesting` to the test target only.
```swift
import FirebaseStructuredLogger
import FirebaseStructuredLoggerTesting
import XCTest

final class PaymentLoggingTests: XCTestCase {
    private struct CardDeclined: Error {}

    func testAFailedPaymentIsLoggedWithTheStepBeforeIt() async throws {
        let capture = captureEntries()
        FSL.configure(appId: "test", releaseId: "test", consent: .granted, logFunction: capture.logFunction)
        resetSession()

        FSL.bc.action("tap_pay")
        FSL.error("payment failed", CardDeclined())
        await capture.settled()

        let entry = try XCTUnwrap(capture.entries.last { $0.message == "payment failed" })
        XCTAssertEqual(entry.error?.name, "CardDeclined")
        XCTAssertEqual(entry.breadcrumbs?.last?.name, "tap_pay")
    }
}
```

### Mistakes
- `capture.entries` read with no `await capture.settled()` → a log call returns before its entry is sent → wait first.
- `capture.entries[0]` or `entries.last` alone → fsl sends entries of its own → find the entry by its message.
- No `resetSession()` in a test → the trail and the repeat counts carry over from the last test → call it first.
- `FirebaseStructuredLoggerTesting` added to the app target → it ships in the app → the test target only.
- A marked view still on show expected to be known after `resetSession()` → it is known again when it appears again → show it after the reset.
