<p align="center">
  <img src="https://raw.githubusercontent.com/dasasian/firebase-structured-logger/main/assets/hero.svg" alt="firebase-structured-logger — structured logging for Firebase apps" width="900">
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@dasasian/firebase-structured-logger"><img alt="npm" src="https://img.shields.io/npm/v/@dasasian/firebase-structured-logger?style=flat-square&label=npm&color=235a9b"></a>
  <a href="https://github.com/dasasian/firebase-structured-logger/actions/workflows/ci.yml"><img alt="CI" src="https://img.shields.io/github/actions/workflow/status/dasasian/firebase-structured-logger/ci.yml?branch=main&style=flat-square&label=CI"></a>
</p>

<p align="center">
  <a href="https://fsl.dasasian.com/"><strong>fsl.dasasian.com</strong></a>
</p>

# @dasasian/firebase-structured-logger

Structured logging for web, iOS, and Node or Go backends on Google Cloud.

Your web app crashed at `app-4f2a.js:1:98432`. This tells you it was `Checkout.tsx:42` — in your own Google Cloud project, next to your backend logs. Nothing leaves.

<p align="center">
  <img src="https://raw.githubusercontent.com/dasasian/firebase-structured-logger/main/assets/how-it-works.svg" alt="The browser has no credentials and no source maps. It sends each log to a Cloud Function in your own project, which holds both and writes to Cloud Logging, the same stream your backend functions write to." width="900">
</p>

## What you get

- **A minified stack becomes `Checkout.tsx:42`.** Your source maps stay on your server and never reach the browser. [Source maps](https://fsl.dasasian.com/source-maps/)
- **Web, iOS and backend logs are one stream.** One query finds all that one user did: `labels.userId="…"`. [Labels](https://fsl.dasasian.com/labels/)
- **You see the path to the error.** The pages, the clicks and the open dialog go with each entry. [Breadcrumbs](https://fsl.dasasian.com/breadcrumbs/)
- **Errors are grouped in Cloud Error Reporting.** You add no second product. [How it works](https://fsl.dasasian.com/errors-in-error-reporting/)
- **A flood costs three entries and a count.** Repeats are counted, not dropped. [Volume](https://fsl.dasasian.com/volume/)
- **Your coding agent reads the logs.** `fsl logs` and two skills come with the package. [fsl logs](https://fsl.dasasian.com/fsl-logs/) · [Skills](https://fsl.dasasian.com/skills/)

## Install

**Web and Node** (Node 22 or later):

```bash
npm install @dasasian/firebase-structured-logger
```

**iOS** (17 or later, release candidate): in Xcode, add the package `https://github.com/dasasian/firebase-structured-logger` with the exact version `1.6.0-rc.3`.

**Go** (1.26 or later, release candidate):

```bash
go get github.com/dasasian/firebase-structured-logger/go@v1.6.0-rc.3
```

## Quick start

In the browser:

```ts
import { initLogger, setupGlobalErrorHandler } from '@dasasian/firebase-structured-logger/client'
import { getFunctions, httpsCallable } from 'firebase/functions'

export const logger = initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsCallable(getFunctions(), 'logFrontendEvent'),
})

setupGlobalErrorHandler()
```

In your Cloud Functions:

```ts
import { onCall } from 'firebase-functions/v2/https'
import { initLogger, createClientLogFunction, withLogging } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app' })

export const logFrontendEvent = createClientLogFunction()

export const checkout = onCall(
  withLogging({ functionName: 'checkout' }, async (request) => {
    await chargeCard(request.data)
  }),
)
```

The handler holds no log code. What it throws is logged with `functionName` and the caller's `userId`, and thrown again. For stacks that name your source, add `fsl()` from `@dasasian/firebase-structured-logger/vite` to the plugins of your Vite config: each production build then sets the release id and leaves no source map in the public files, and the build you release, run with `FSL_UPLOAD_MAPS=on` or where `CI` is set, uploads its maps to your bucket.

In an iOS app, once at launch:

```swift
import FirebaseStructuredLogger
import Foundation

func startLogging() {
    FSL.configure(
        appId: "my-app",
        releaseId: Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "dev",
        consent: hasAgreed ? .granted : .pending,
        logFunction: FSL.httpsLogFunction(
            URL(string: "https://api.example.com/fsl-client-logs")!,
            token: { try await signInToken() }
        )
    )
    FSL.enableCrashReports()
}
```

This one sends to a server at an address. In a Firebase app, `logFunction` can call the function above: `{ _ = try await functions.httpsCallable("logFrontendEvent").call($0.jsonObject) }`. Whether the person agreed to logging is your app's question to ask, so `consent` has no default. For a crash that names function, file and line, add [one build step](https://github.com/dasasian/firebase-structured-logger/blob/main/swift/CAPABILITIES.md#readable-stacks) that uploads each archive's symbols.

In a Go server:

```go
fsl.InitLogger(fsl.Config{AppID: "my-app", Bucket: "my-app-logs"})

http.Handle("/fsl-client-logs", fsl.NewHTTPLogHandler(isSignedIn, fsl.HTTPLogConfig{}))

http.Handle("/checkout", fsl.WithRequestTrace(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
	err := fsl.WithLogging(r.Context(), fsl.Call{FunctionName: "checkout"}, func(ctx context.Context) error {
		return chargeCard(ctx, r)
	})
	if err != nil {
		http.Error(w, "Something went wrong", http.StatusInternalServerError)
	}
})))
```

The first handler receives what the web and iOS apps send. The second logs the error that `chargeCard` returns. The bucket holds attachments and source maps, and `isSignedIn` is your own check.

The full web and Node setup, with source maps, is in [Get started](https://fsl.dasasian.com/start/).

## Say it once, where it happens

Logging is an aspect of your app, not a part of each function. You state each fact one time, in the place where it is true, and fsl puts it on every entry.

| Where | You write | You get |
|---|---|---|
| At startup | `setupGlobalErrorHandler()` | Every uncaught error, with its stack resolved to your source. |
| Where the user signs in | `logger.setUser(uid)` | The user on every entry from then on. |
| On the button | `data-fsl-action="apply_discount"` | The click, as a step in the trail of any later error. |
| On the dialog | `data-fsl-view="Attachment"` | Every entry written while the dialog is open says so. |
| Around the handler | `withLogging({ functionName: 'checkout' }, handler)` | The function name and the caller's verified user id on every entry, and what the handler throws. |

The two attributes need `enableActions()` and `enableViews()` once at startup. A function takes no logger and no context, and it has no try and catch for the sake of a log. [See one function, before and after.](https://fsl.dasasian.com/#logging-stays-out-of-your-business-logic)

## Docs

[fsl.dasasian.com](https://fsl.dasasian.com/) · [Changelog](https://github.com/dasasian/firebase-structured-logger/blob/main/CHANGELOG.md)

- **Start:** [Home](https://fsl.dasasian.com/) · [Get started](https://fsl.dasasian.com/start/) · [How it works](https://fsl.dasasian.com/errors-in-error-reporting/)
- **Set up:** [Source maps](https://fsl.dasasian.com/source-maps/) · [React](https://fsl.dasasian.com/react/) · [Vue](https://fsl.dasasian.com/vue/) · [Cloud Functions](https://fsl.dasasian.com/cloud-functions/) · [Cloud Run](https://fsl.dasasian.com/cloud-run/) · [iOS](https://github.com/dasasian/firebase-structured-logger/blob/main/swift/CAPABILITIES.md) · [Go](https://github.com/dasasian/firebase-structured-logger/blob/main/go/CLAUDE.md)
- **Capture more:** [Breadcrumbs](https://fsl.dasasian.com/breadcrumbs/) · [Clicks and submits](https://fsl.dasasian.com/clicks-and-submits/) · [Tabs and dialogs](https://fsl.dasasian.com/tabs-and-dialogs/) · [Slow screens](https://fsl.dasasian.com/slow-screens/) · [Feedback](https://fsl.dasasian.com/feedback/) · [Attachments](https://fsl.dasasian.com/attachments/)
- **Find and read:** [Labels](https://fsl.dasasian.com/labels/) · [fsl logs](https://fsl.dasasian.com/fsl-logs/) · [Skills](https://fsl.dasasian.com/skills/)
- **Check and fix:** [Doctor](https://fsl.dasasian.com/doctor/) · [Troubleshooting](https://fsl.dasasian.com/troubleshooting/) · [Volume](https://fsl.dasasian.com/volume/) · [Local development](https://fsl.dasasian.com/local/) · [Testing](https://fsl.dasasian.com/testing/)
- **Reference:** [Browser API](https://fsl.dasasian.com/reference/client/) · [Backend API](https://fsl.dasasian.com/reference/functions/) · [CLI](https://fsl.dasasian.com/reference/cli/)

## For coding agents

`backend/node_modules/.bin/fsl install-skills`, run from the project root, adds `/fsl-review` and `/fsl-logs` to your project; use the folder where you installed the package in place of `backend`. Do not use `npx fsl` there: in a folder with no install, it runs another package with the same name. `node_modules/@dasasian/firebase-structured-logger/CAPABILITIES.md` says what an app can add, and [`swift/CAPABILITIES.md`](https://github.com/dasasian/firebase-structured-logger/blob/main/swift/CAPABILITIES.md) says it for an iOS app. [`llms.txt`](https://fsl.dasasian.com/llms.txt) lists every page.

## License

MIT © Dasasian
