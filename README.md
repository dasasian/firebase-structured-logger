<p align="center">
  <a href="https://www.npmjs.com/package/@dasasian/firebase-structured-logger"><img alt="npm" src="https://img.shields.io/npm/v/@dasasian/firebase-structured-logger?style=flat-square&label=npm&color=235a9b"></a>
  <a href="https://github.com/dasasian/firebase-structured-logger/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-235a9b?style=flat-square"></a>
</p>

<p align="center">
  <a href="https://fsl.dasasian.com/"><strong>fsl.dasasian.com</strong></a>
</p>

# Know what went wrong, without filling your code with logging

Ask your coding agent what's wrong, or if there's any feedback. A user's “the discount didn't apply” is there with the steps that led to it, the screen and the release. You name a button or a screen once, and firebase-structured-logger (fsl) adds the rest.

**Web · iOS · Cloud Functions · Node · Go, in your own Google Cloud project**

<p align="center">
  <img src="https://raw.githubusercontent.com/dasasian/firebase-structured-logger/main/assets/what-arrives.svg" alt="A user writes: the discount didn’t apply. You see what happened: they opened the cart, went to checkout and tapped Apply. Then the coupon lookup timed out on your server." width="49%">
  <img src="https://raw.githubusercontent.com/dasasian/firebase-structured-logger/main/assets/ask-your-agent.svg" alt="You ask your agent: Any feedback today? It answers: one, “the discount didn’t apply”. They had just tapped Apply at checkout. The coupon lookup timed out. Want me to add a retry?" width="49%">
</p>

Your server logged the lookup that failed. Your agent has the logs and your code side by side, so it can go from the complaint to the line behind it and offer a fix.

## Built for working with a coding agent

1. **Set it up.** Your agent does it from [one prompt](https://fsl.dasasian.com/start/#let-your-coding-agent-set-it-up).
2. **Review the code.** `/fsl-review` reads your code and proposes what to add.
3. **Ask what's wrong.** `/fsl-logs` reads your logs and finds the line behind the problem.
4. **Fix it.** Your agent proposes the fix, and you decide. After the next release, you ask again.

That's why there is no dashboard. Your agent can be wrong, so you read what it found before you take it. Every entry from your live app is yours to read in Google's console too. [Ask your agent](https://fsl.dasasian.com/ask-your-agent/)

## What you get

- **Your users tell you what went wrong.** A sentence from your own form arrives with the screen, the release, the steps before it and the screenshot you attach. With no connection it waits on the device, for up to 7 days. [User feedback](https://fsl.dasasian.com/feedback/)
- **You see the steps before it.** Name a button or a form once, and each use is a step in the trail. [Breadcrumbs](https://fsl.dasasian.com/entries/)
- **A stack names your file and line.** Your build uploads its maps, from Vite or from Xcode. On iOS, crashes and freezes arrive too. [Source maps](https://fsl.dasasian.com/source-maps/) · [Crash reports](https://fsl.dasasian.com/source-maps/#crashes-and-freezes-on-ios)
- **Your server's errors are in the same place.** A handler holds no log code, and one filter finds both sides: `labels.userId="…"`. [Your server](https://fsl.dasasian.com/server/)
- **You hear about the slow run.** Set a limit, and the run that passes it is logged. [Slow screens](https://fsl.dasasian.com/slow-screens/)

Entries and files go to Cloud Logging and Cloud Storage in your project, with no server of ours in between. When you ask your agent, the entries it reads go to whoever runs its model, as your code does.

## Quick start

Set up your server, then your app. [Get started](https://fsl.dasasian.com/start/) has each step, with the checks that it arrives.

### 1. Your server

For Cloud Functions, in your `functions/` folder (Node 22 or later):

```bash
npm install @dasasian/firebase-structured-logger
```

```ts
import { onCall } from 'firebase-functions/v2/https'
import { initLogger, createClientLogFunction, withLogging } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app' })

export const logFrontendEvent = createClientLogFunction()

export const applyDiscount = onCall(
  withLogging({ functionName: 'applyDiscount' }, async (request) => {
    return discountedTotal(request.data)
  }),
)
```

`logFrontendEvent` receives what your apps send. What `applyDiscount` throws is logged with the function name and the caller's `userId`, and thrown again. Turn Storage on in your project: screenshots and source maps go to its default bucket.

<details>
<summary>On a Node server of your own</summary>

```ts
import { createServer } from 'node:http'
import { initLogger, createHttpLogHandler } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app' })

const receiveLog = createHttpLogHandler({ bucket: 'my-app-logs', authorize: isSignedIn })

createServer(receiveLog).listen(Number(process.env.PORT ?? 8080))
```

`isSignedIn` is your own check of the sender, and the bucket holds attachments and source maps. [Set up your server](https://fsl.dasasian.com/server/) shows the check, Express, and how to log your server's own errors.

</details>

<details>
<summary>On a Go server</summary>

Go 1.26 or later:

```bash
go get github.com/dasasian/firebase-structured-logger/go@v1.6.0
```

```go
fsl.InitLogger(fsl.Config{AppID: "my-app", Bucket: "my-app-logs"})

http.Handle("/fsl-client-logs", fsl.NewHTTPLogHandler(isSignedIn, fsl.HTTPLogConfig{}))
```

`http.Handle` puts it on the default mux of `net/http`. `isSignedIn` is your own check of the sender. [Set up your server](https://fsl.dasasian.com/server/) shows how to log your server's own errors.

</details>

### 2. Your web app

```bash
npm install @dasasian/firebase-structured-logger
```

Import this once, after your `initializeApp()`:

```ts
import { initLogger, setupGlobalErrorHandler, sendFeedback } from '@dasasian/firebase-structured-logger/client'
import { enableActions } from '@dasasian/firebase-structured-logger/client/actions'
import { enableNavigation } from '@dasasian/firebase-structured-logger/client/navigation'
import { getFunctions, httpsCallable } from 'firebase/functions'

export const logger = initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsCallable(getFunctions(), 'logFrontendEvent'),
})

setupGlobalErrorHandler()
enableNavigation()
enableActions()

export function sendReport(text: string, screenshot: Blob) {
  sendFeedback(text, { attachments: { screenshot } })
}
```

Call `sendReport` from your own feedback form. With a Node or Go server, `logFunction` is `httpsLogFunction('https://api.example.com/fsl-client-logs', signInToken)`, from the same `/client` import. [Make stacks readable](https://fsl.dasasian.com/web/#4-make-stacks-readable) with one Vite plugin, and add the line for [React or Vue](https://fsl.dasasian.com/web/#3-catch-your-frameworks-errors).

### 3. Your iOS app

For iOS 18 or later. In Xcode, add the package `https://github.com/dasasian/firebase-structured-logger`, version 1.6.0 or later, and its product `FirebaseStructuredLogger`. Call `startLogging()` once at launch:

```swift
import FirebaseStructuredLogger
import Foundation

func startLogging() {
    let info = Bundle.main.infoDictionary
    let version = info?["CFBundleShortVersionString"] as? String ?? "0"
    let build = info?["CFBundleVersion"] as? String ?? "0"
    FSL.configure(
        appId: "my-app",
        releaseId: "\(version)+\(build)",
        consent: savedAnswer,
        logFunction: FSL.httpsLogFunction(
            URL(string: "https://api.example.com/fsl-client-logs")!,
            token: { try await signInToken() }
        )
    )
    FSL.enableCrashReports()
}

func sendReport(_ text: String, screenshot: Data) {
    FSL.sendFeedback(text, attachments: ["screenshot": screenshot])
}
```

This sends to a Node or Go server. With the Cloud Function above, import `FirebaseFunctions` and make `logFunction` `{ _ = try await Functions.functions().httpsCallable("logFrontendEvent").call($0.jsonObject) }`. `savedAnswer` is what the person said about logging, `.pending` while they have not: [consent](https://fsl.dasasian.com/ios/consent/) has no default. A crash names function, file and line after [one build step](https://fsl.dasasian.com/ios/#4-make-stacks-readable).

## Say it once, where it happens

You pass no context to a log call.

| Where | You write | You get |
|---|---|---|
| At startup | `setupGlobalErrorHandler()` `enableNavigation()` | Uncaught errors, and each page change as a step. [React and Vue](https://fsl.dasasian.com/web/#3-catch-your-frameworks-errors) need a line of their own. |
| If you want to know who it was | `logger.setUser(uid)` | Who it was, on every entry until `clearUser()`. |
| On the button | `data-fsl-action="apply_discount"` | Each click as a step. Turned on once with `enableActions()`. |
| On the dialog | `data-fsl-view="Attachment"` | Which dialog was open. Turned on once with `enableViews()`. |
| In the feedback form | `sendFeedback(text)` | What the user wrote, with the screen, the release and the steps before it. |
| Around the server's handler | `withLogging({ functionName: 'applyDiscount' }, handler)` | The function name and the signed-in user, and what the handler throws. |
| Where the server handles a failure itself | `logWarn('no coupon: ' + err.message)` | A line with the same user. |

On iOS the same facts are `FSL.enableCrashReports()` at launch, `FSL.setUser(uid)`, `fslAction: "apply_discount"` on a button and `.fslScreen("Checkout")` on a screen. [See one function, before and after.](https://fsl.dasasian.com/#logging-stays-out-of-your-business-logic)

## Docs

[Get started](https://fsl.dasasian.com/start/) · [User feedback](https://fsl.dasasian.com/feedback/) · [Troubleshooting](https://fsl.dasasian.com/troubleshooting/) · [Reference](https://fsl.dasasian.com/reference/client/) · [Changelog](https://github.com/dasasian/firebase-structured-logger/blob/main/CHANGELOG.md)

## For coding agents

The skills are in the package. From the project root, `backend/node_modules/.bin/fsl install-skills` adds `/fsl-review` and `/fsl-logs` to your project. Use the folder where you installed the package in place of `backend`. Do not use `npx fsl` there: in a folder with no install, it runs another package with the same name. `node_modules/@dasasian/firebase-structured-logger/CAPABILITIES.md` says what an app can add, and [`swift/CAPABILITIES.md`](https://github.com/dasasian/firebase-structured-logger/blob/main/swift/CAPABILITIES.md) says it for an iOS app. [`llms.txt`](https://fsl.dasasian.com/llms.txt) lists every page.

## License

MIT © Dasasian
