# fsl capabilities

Package: `@dasasian/firebase-structured-logger`. Entry points: `/client`, `/client/navigation`, `/client/navigation/react-router`, `/client/navigation/vue-router`, `/client/views`, `/client/actions`, `/client/timing`, `/functions`, `/testing`, and the `fsl` CLI.

Each section below has the same four headings: Gives, Fits when, Add, Mistakes. A section is complete on its own.

## Error capture

### Gives
- Uncaught errors and unhandled rejections from the browser, written to Cloud Logging with the source file and line resolved from source maps.
- Errors React or Vue catch, which never reach `window`: `onCaughtError: handleReactError` on `createRoot` and `app.config.errorHandler = handleVueError`, each logged once as an `ERROR`.
- Labels on every entry: `appId`, `releaseId`, `screen`, `platform`, `browser`, `errorType`, `userId` (after `setUser`), the last 50 breadcrumbs.
- Rate limits: 50-log burst per tab, 3 full copies of a repeated error, then a counted summary.
- An entry that could not be sent (offline, a closed tab, a `logFunction` that rejects) waits in the browser and is sent later, in this visit or the next, with its own time, labels and breadcrumbs, marked `labels.sentLate="true"`. At most 50 entries, 1 MB, 7 days. `labels.clientEntryId` is the same on every attempt. After each failure it waits longer: 1, 2, 4, 8, 16, 32 minutes, then an hour; a start of the app or a connection that is back ends the wait.
- An entry the server will never take is dropped at once: `httpsLogFunction` knows it by the answer 400, a Firebase callable by `functions/invalid-argument`, and a `logFunction` of the app's own says it by throwing `EntryRefused`. An entry that is too large (413) goes once more without its attachments, named in `labels.attachmentsFailed`. A callable's 413 is seen only when the browser can read the answer; an answer with no CORS headers looks like being offline (`functions/internal`), so that entry is sent again until it is 7 days old.
- One `WARNING`, `fsl dropped 3 entries`, after the next send that succeeds, with `jsonPayload.droppedEntries` (`refused`, `expired`, `noRoom`) and `jsonPayload.lastAnswer`.

### Fits when
- The app imports from `firebase/functions` or has a `fetch` to its own backend, and has no `initLogger(` call.
- `window.onerror`, `addEventListener('error'` or `unhandledrejection` handlers that only `console.error`.
- `catch` blocks that swallow an error and log nothing.
- `createRoot(` with no `onCaughtError` (any React app: a data router always adds its own error boundary), or `createApp(` with no `app.config.errorHandler`.

### Add
```ts
import { initLogger, setupGlobalErrorHandler, httpsLogFunction } from '@dasasian/firebase-structured-logger/client'

export const logger = initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsLogFunction('/fsl-client-logs'),
})

setupGlobalErrorHandler()
```
React 19 and Vue 3 catch errors before `window` sees them. Hand them to fsl where the framework catches them:
```ts
import { handleReactError, handleVueError } from '@dasasian/firebase-structured-logger/client'

createRoot(document.getElementById('root')!, { onCaughtError: handleReactError }).render(<App />)

app.config.errorHandler = handleVueError
```
`httpsLogFunction(url)` is the ready `logFunction` for a receiver at an address: a Go server with `NewHTTPLogHandler`, or a Node server with `createHttpLogHandler`. It throws when the answer is no success, so the entry is kept, and for 400 and 413 it throws `EntryRefused`. With a Firebase function, pass `logFunction: httpsCallable(getFunctions(), 'logFrontendEvent')` instead.

A `logFunction` of the app's own fails by rejecting. It throws `EntryRefused` for an answer that no later send can change, with a status or short code as the answer:
```ts
import { initLogger, EntryRefused } from '@dasasian/firebase-structured-logger/client'

initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: async (entry) => {
    const response = await fetch('/fsl-client-logs', { method: 'POST', body: JSON.stringify(entry) })
    if (response.status === 422) throw new EntryRefused('422')
    if (response.status === 413) throw new EntryRefused('413', { tooLarge: true })
    if (!response.ok) throw new Error(`log not accepted: ${response.status}`)
  },
})
```

The receiving end is `createClientLogFunction` or `createHttpLogHandler` from `@dasasian/firebase-structured-logger/functions`.

### Mistakes
- `initLogger(` without `minSeverity` in a Vite app whose config has `define: { 'process.env': {} }` → `NODE_ENV` reads undefined and the floor becomes `DEBUG` in production → pass `minSeverity` explicitly.
- `createRoot(` without `onCaughtError` → React's default error page, every `errorElement` and every `ErrorBoundary` catch the error, so `window` never sees it and nothing is logged → pass `onCaughtError: handleReactError`.
- `onCaughtError` passed to `createRoot(` with React below 19 → that React does not have the option, so what a boundary catches is not logged → call `handleReactError(error, info)` in the `componentDidCatch(error, info)` of the app's class boundary; after the move to React 19, keep only `onCaughtError`, or each error is logged twice.
- An `errorElement` or error boundary that calls `logger.error` → the error is also logged by `onCaughtError`, so it appears twice → show the UI and do not log.
- `createApp(` without `app.config.errorHandler` → Vue's component errors are not logged → assign `app.config.errorHandler = handleVueError`.
- A second `new Logger(` or a second `initLogger(` expected to be independent → the client logger is one session singleton → call `initLogger` once and import the returned logger.
- `logger.info(` expected in production logs with no `minSeverity: 'INFO'` → the default floor in production is `WARNING` on the client and on the function → set `minSeverity` on both sides.
- `minLogLevel:` in an `initLogger(` config → deprecated, removed in 2.0 → `minSeverity`.
- `sessionLimit:` in `rateLimitOptions` → deprecated, removed in 2.0 → `burstLimit`.
- `refillPerMinute:` in `rateLimitOptions` → deprecated, removed in 2.0 → `rechargeSecondsPerLog` (`60 / refillPerMinute`).
- `errorReserve:` in `rateLimitOptions` → deprecated, removed in 2.0 → `reservedForErrors`, a count rather than a share (`Math.round(errorReserve * burstLimit)`).
- `summaryMaxAgeDays:` in `rateLimitOptions` → deprecated, removed in 2.0 → remove the option; a waiting entry is deleted after 7 days.
- `maxPendingSummaries:` in `rateLimitOptions` → deprecated, removed in 2.0 → remove the option; 50 entries and 1 MB wait at most.
- A `logFunction` that resolves when the server refused the entry, such as a `fetch` with no check of `response.ok` → the entry counts as sent and is not tried again → throw when the response is not ok.
- `throw new EntryRefused(` for a 401, a 403, a 404, a 5xx or a network error → the entry is dropped at once and lost, though a new sign-in, a deploy or a connection would have delivered it → throw any other error; `EntryRefused` is only for an entry the server will never take.
- `throw new EntryRefused(error.message)` or a response body as the answer → it is written to the logs and can hold personal data or an address → give the status or a short code.
- `triggerTestLog(` → deprecated, removed in 2.0 → `sendTestLog`.
- No call to `sendTestLog` ever made → nothing proves the round trip → wire `sendTestLog()` to a dev-only button and look for `labels.errorType="fsl-verify"`.

## Breadcrumbs

### Gives
- A trail of the last 50 steps (at most 5 minutes old), attached to every error and every piece of feedback. Held in memory only.
- `bc.action`, `bc.state`, `bc.handledError`.
- Four `state` breadcrumbs with no code, from `initLogger` on: `connection_lost` and `connection_back` (the browser's `offline` and `online` events), `app_background` and `app_foreground` (the tab hidden or shown). Only a change is a step, and a step never sends an entry. `online` means the device has a network, not that the internet can be reached.
- An `error` breadcrumb, named with the entry's `errorType`, for every error that reaches the client logger, from `logger.error(`, the global handler, `handleReactError`, `handleVueError` and the router adapters. No data. It is added whether the rate limiter sends the error, counts it as a duplicate or refuses it, and not again while the newest breadcrumb is an `error` with the same name.

### Fits when
- Click or submit handlers that call something that can fail (`await`, `fetch(`, `httpsCallable(`) with no `bc.action(` before it.
- `catch` blocks that handle an error, do not log it, and continue.
- Existing `bc.nav(` or `bc.error(` calls.
- `<button`, `<form`, `<select` or `onClick=` / `@click=` handlers whose action matters to the path and carries no data: mark them with `data-fsl-action` instead of calling `bc.action(`.

### Add
```ts
import { bc } from '@dasasian/firebase-structured-logger/client'

bc.action('apply_discount', { code: 'SAVE10' })
bc.state('total_recalculated', { total: 42 })
bc.handledError('draft_save_failed', { attempt: 1 })
```

### Mistakes
- `bc.error(` → deprecated, removed in 2.0 → `bc.handledError(` and only for an error that was handled and not logged.
- `bc.handledError(` next to `logger.error(` for the same error → the logger already adds an `error` breadcrumb for every error that reaches it, sent or not, and never twice in a row, so the trail shows the error twice → remove the breadcrumb, with no condition.
- `bc.action(` in the handler of an element that also has `data-fsl-action` → the mark records an `action` breadcrumb before the handler runs and the call records another, so one click leaves two breadcrumbs, with the same name or not → keep one: delete the call, or take the mark off and keep the call when it carries data.
- `bc.action('x', { email, token, card })` → breadcrumb `data` is written to the logs verbatim → record the step, not the data.
- `bc.nav(` anywhere → deprecated, removed in 2.0; ignored when navigation is on → `enableNavigation()`, or `navigatedTo()` without URL routing.
- `bc.state(` or `bc.action(` in an `offline`, `online` or `visibilitychange` listener to record the connection or the tab being hidden → `initLogger` already records these steps, so the trail shows each twice → delete the breadcrumb call.

## Navigation

### Gives
- One `nav` breadcrumb per page change, and the labels `screen`, `route` (pattern, e.g. `/orders/:id/items`), `path` (real path, e.g. `/orders/1042/items`) on every entry.
- Query string never recorded; fragment recorded only when it is a route.
- Route errors, logged once each after the page is recorded, with the labels of the page they happened on: with React Router, a loader or action that throws or returns an error response (an `Error` or 5xx as `ERROR`, a 4xx such as 404 as `WARNING`); with Vue Router, a guard that throws or a lazy route that fails to load (`ERROR`). `errorType` is `RouteError`.
- Two ways in, one source runs at a time: `enableNavigation()` wraps `history.pushState` and `replaceState`; a router adapter listens to the router. An adapter wins over `enableNavigation()`.

### Fits when
- `createBrowserRouter(`, `createMemoryRouter(`, `RouterProvider` from `react-router` (React Router 6.4+ or 7, data router) → use the React Router adapter.
- `createRouter(` from `vue-router` → use the Vue Router adapter.
- `<BrowserRouter>` or any other router, or hand-rolled `history.pushState` → use `enableNavigation()`.
- `bc.nav(`, `setScreen(` or `logger.setScreen(` calls, or a `useEffect` that records the page on location change.

### Add
React Router data router:
```ts
import { enableReactRouterNavigation } from '@dasasian/firebase-structured-logger/client/navigation/react-router'

enableReactRouterNavigation(router)
```
`screen` comes from `handle: { screen: 'OrderItems' }` on a route; without it `screen` is the route pattern.

Vue Router 4 or 5:
```ts
import { enableVueRouterNavigation } from '@dasasian/firebase-structured-logger/client/navigation/vue-router'

enableVueRouterNavigation(router)
```
`screen` comes from the route `name`.

No router adapter applies:
```ts
import { enableNavigation } from '@dasasian/firebase-structured-logger/client/navigation'

enableNavigation()
```

### Mistakes
- `bc.nav(` while an adapter or `enableNavigation()` is on → records the same page twice, so fsl ignores it and warns → delete the call.
- `setScreen(` or `logger.setScreen(` → deprecated, removed in 2.0; while navigation is on it is ignored with a warning → `enableNavigation()`, or `navigatedTo()` without URL routing; delete the call and name the screen with `handle: { screen }` (React Router) or the route `name` (Vue Router).
- A `<Navigate>` redirect with a hand-written `bc.action(` or `navigatedTo(` beside it → the adapter already records the page that holds the `<Navigate>` and the page it ends on, so the hand-written call adds a third breadcrumb → delete the call.
- Per-route hand-written `navigatedTo(` calls in an app with a router → the adapter already sees every route change → use the adapter and remove them.
- Route errors expected from `<BrowserRouter>` or `enableNavigation()` → they have no loaders or actions, so there is nothing to log → use a data router (`createBrowserRouter`) with the adapter.
- `enableNavigation()` and an adapter both called → the adapter wins and a warning is printed → keep only the adapter.
- An adapter called for a router that the app later replaces or a test throws away, with its result ignored → it goes on listening to the old router → call the function it returned, which stops it, its route errors included; a second adapter call stops the first by itself.
- `enableReactRouterNavigation(` called with `<BrowserRouter>` (no data router) → the adapter reads `router.subscribe` and `router.state`, which only a data router has → use `enableNavigation()`, or move to `createBrowserRouter` and then use the adapter.
- A `labelsFor` passed together with an adapter → `labelsFor` does not apply to adapters → use the adapter's `adjust` option.
- A `:param` route or a nested route given a hand-written `screen` per URL → `route` is the joined pattern, so every id is one page → remove it.
- `routeFor`, `cleanPath`, `path: false` options, the `routeSource` label → deprecated, removed in 2.0 → `labelsFor`.

## Pages without a URL change

### Gives
- The same `nav` breadcrumb and `screen`, `route`, `path` labels as navigation, for a page change that did not change the URL.

### Fits when
- State-driven screen switching: `useState('home')` with a `switch (screen)` render, a `currentView` or `step` variable swapped without `pushState`.
- A Vue component whose template is a `v-if` / `v-else-if` / `v-else` chain that swaps the whole tree on auth or gate state.
- A React component with no screen variable that swaps the whole tree by a chain of early returns, or by a conditional render, on auth or gate state.
- Wizards and tab shells where the address bar never changes.
- `bc.nav(` or `setScreen(` calls (both deprecated).

### Add
```ts
import { navigatedTo } from '@dasasian/firebase-structured-logger/client/navigation'

navigatedTo('Checkout')
```
Call it at each screen change. Optional second argument: `{ route, path }`.

### Mistakes
- `navigatedTo(` called for a change that also changes the URL while `enableNavigation()` or an adapter is on → one page change is one breadcrumb → remove the call.
- `navigatedTo(` for a dialog, tab or step inside a page → that is a view, not a page → mark it with `data-fsl-view` and call `enableViews()` from `@dasasian/firebase-structured-logger/client/views`.
- `bc.nav(` / `setScreen(` → deprecated → `navigatedTo(`.

## Views

### Gives
- A `view` label on every browser entry: the names of the visible `data-fsl-view` marks, in page order, joined with ` › ` (for example `payment › Attachment`). No visible mark, no label.
- Read when the entry is written. No open or close calls.

### Fits when
- Dialog, modal, drawer or popover components: `role="dialog"`, `<dialog`, `aria-modal`, `Modal`, `Dialog`, `Drawer` in JSX or templates.
- Menus and alerts: `role="menu"`, `role="alertdialog"`.
- Overlays built by hand: `<Teleport`, `createPortal(`, and an element shown on a condition (`v-if`, `&&`) next to a backdrop, with or without a role.
- Tab panels (`role="tabpanel"`) and wizard step containers.
- No `data-fsl-view` attribute anywhere in the markup.

### Add
```ts
import { enableViews } from '@dasasian/firebase-structured-logger/client/views'

enableViews()
```
```html
<section data-fsl-view="payment">…</section>
<div class="modal" data-fsl-view="Attachment">…</div>
```
Put the mark in the one shared modal component and pass the name in as a prop, so every dialog is marked once.
Mark first the dialogs, the overlays and the layout mode; they tell most about where the user was. Menus tell least and cost least, so mark them last.

### Mistakes
- A dialog, modal or drawer element with no `data-fsl-view` while `enableViews()` is called → the dialog is invisible to the `view` label → add the mark, once, in the shared modal component.
- `` data-fsl-view={`Order ${order.id}`} `` or any mark whose value is a record id, name, email or free text → the value reaches every log entry as user data → use a value from a fixed set of code names, as in `` data-fsl-view={`Tab ${tab.name}`} `` where `tab.name` is one of `"details"`, `"history"`.
- A mark on every row of a list → the label becomes `row › row › row` → mark the list once.
- A mark on each of several regions that are always visible together, such as two panes shown in every layout mode → the same names are on every entry and tell nothing → mark the layout mode once, with a name from a fixed set, or mark nothing.
- `bc.action(` used to say a dialog is open → a view is a label, not a breadcrumb → mark the dialog; keep `bc.action` for the click that opened it.
- `enableViews` imported from `/client` → it lives in its own entry point → import from `/client/views`.
- Marks inside a web component's shadow root → not found → move the mark outside the shadow root.
- `enableViews()` never called but `data-fsl-view` present → the marks are ignored → call it once at startup.
- A closed dialog hidden with `opacity: 0` or `visibility: hidden` that keeps its `data-fsl-view` → a browser without `checkVisibility()`, such as Safari before 17.4, counts it as open, so `view` names it → hide it with `display: none`, or do not render it.

## Marked actions

### Gives
- One `action` breadcrumb per user action on an element marked `data-fsl-action`, with the attribute's value as its name and no `data`. The same breadcrumb `bc.action(name)` records, recorded before the app's own handler runs.
- The marked element decides its event: `<form>` on submit, `<select>`, `<input>` and `<textarea>` on change, anything else on click. Enter on a button is a click.
- The nearest mark wins: a click on an icon inside a marked button records the button's name. Marks inside open shadow roots are found.

### Fits when
- `<button`, `<a `, `<form`, `<select`, `<input`, `<textarea` and `role="button"` elements with `onClick=`, `@click=`, `(click)=`, `onSubmit=`, `@submit=`, `onChange=` or `@change=` handlers.
- Handlers that start something that can fail (`await`, `fetch(`, `httpsCallable(`) and carry no data worth recording.
- No `data-fsl-action` attribute anywhere in the markup.

### Add
```ts
import { enableActions } from '@dasasian/firebase-structured-logger/client/actions'

enableActions()
```
```html
<button data-fsl-action="apply_discount">Apply</button>
<select data-fsl-action="choose_shipping">…</select>
<form data-fsl-action="checkout_submitted">…</form>
```
Mark the element that gets the event, once, in the shared button or form component, and pass the name in as a prop.
Mark first the controls of the flows where a failure costs the user most: payment, sign-in and saving work.

### Mistakes
- `` data-fsl-action={`apply ${code}`} `` or any mark whose value is a code, name, email, id or free text → the value reaches every error's trail as user data → use a fixed name such as `apply_discount`; for data, call `bc.action('apply_discount', { code })` in the handler.
- A mark on a wrapper around a `<form>`, `<select>` or `<input>` → the wrapper counts on click while the control counts on change, so the change is not the wrapper's action → put the mark on the control or the form itself.
- A mark on a `<form>` plus marks on its submit button → the submit is recorded for the form and the button's click is recorded as a second action → mark the form only.
- A mark on every row, option or key press of a list → the 50-entry trail fills with repeats and pushes out the steps that matter → mark the controls that start something.
- `bc.action(` in the handler of an element that also has `data-fsl-action` → the mark records an `action` breadcrumb before the handler runs and the call records another, so one click leaves two breadcrumbs, with the same name or not → keep one: delete the call, or take the mark off and keep the call when it carries data.
- `enableActions` imported from `/client` → it lives in its own entry point → import from `/client/actions`.
- Marks inside a closed shadow root → not found → move the mark outside the closed root, or open the root.
- `enableActions()` never called but `data-fsl-action` present → the marks are ignored → call it once at startup.

## User and labels

### Gives
- `setUser(uid, extraLabels)` puts `userId` and the extra labels on every client entry until `clearUser()`. The backend writes `userId` from the verified `request.auth.uid`, so `labels.userId="…"` returns both halves.
- `setLabels(labels)` on the client logger puts labels of the whole app on every entry from then on, before sign-in and after `clearUser()` too. It adds to those set before; a key with `undefined` is removed. They last as long as the page.
- On the backend, `initLogger({ labels })` puts labels of the whole server on every line it writes of its own, also outside a request, and on none that an app sent. A server has no `setLabels`.
- Where two have the same name, the narrower one wins: fsl's own, then the app's or the server's, then the person's (`setUser`) or the request's (`withLogging`), then the log call's.
- One shared labels type used on both sides.

### Fits when
- An auth state listener: `onAuthStateChanged(`, `useAuth(`, a sign-in or sign-out handler.
- Log calls that repeat the same label (`orderId`, `organizationId`) in many places.
- A value that is fixed for a device or a deployment and repeated: `storeId`, `tenant`, `environment`, `region`, in many log calls, in `setUser(` or in every `withLogging(`.
- An `AppLabels` or similar labels type already exported from a shared file.

### Add
```ts
import { initLogger, httpsLogFunction } from '@dasasian/firebase-structured-logger/client'

type MyAppLabels = {
  organizationId?: string
  storeId?: string
}

const logger = initLogger<MyAppLabels>({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsLogFunction('/fsl-client-logs'),
})

logger.setLabels({ storeId })

logger.setUser(uid, { organizationId })
logger.clearUser()
```
Call `setUser` on sign in and `clearUser` on sign out, and `setLabels` as soon as the app knows the value, at each start.
On the server, once at module load:
```ts
import { initLogger } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app', labels: { environment: 'staging' } })
```

### Mistakes
- An auth listener that calls `setUser` on sign in and has no `clearUser` on sign out → the next person on the device inherits the previous `userId` → call `clearUser()` when the user is null.
- `userId` passed as a label on log calls → `setUser` already attaches it → remove it.
- A fact of the device or the app given to `setUser`, such as `setUser(uid, { storeId })` → entries before sign-in and after `clearUser()` lack it → `logger.setLabels({ storeId })`.
- `setLabels(` called only where the value is chosen, such as a settings screen → the labels last as long as the page, so after a reload they are gone → call it at each start too, from the saved value.
- A value of one request or person in the server's `labels`, such as `initLogger({ labels: { orderId } })` inside a handler → the server serves many at once, and every later line of every request carries it → give it to `withLogging(` or to the log call.
- Treating client `userId` as verified → it is self-reported by the browser → use it for debugging only; backend entries carry the verified uid.
- A labels type written as `interface` and passed to `initLogger<` or `withLogging<` → `tsc` reports TS2344, because an interface has no index signature and the limit is `Record<string, string | undefined>` → write it as a `type` alias.
- Email, name or phone in a label → labels are written to the logs verbatim → use an id.

## Release ids and source maps

### Gives
- `releaseId` on every entry, tied to the source maps uploaded for that build, so a minified stack resolves to `Checkout.tsx:42`.
- With Vite, the plugin `fsl()` of `/vite` does it all in the build: a production build takes the release id from `VITE_RELEASE_ID`, else the short git commit (with the time of the build when changes are not committed), gives it to the app as `import.meta.env.VITE_RELEASE_ID`, and leaves no map in the output. A release also uploads the maps to Cloud Storage: a build with `FSL_UPLOAD_MAPS=on`, or one where `CI` is set. Any other production build uploads nothing and says so in one line. A dev server, a preview, a Vitest run and `build --watch` are untouched. Its options are `bucket` and `prefix`. A release that cannot upload (no bucket, no sign-in, refused) stops the build. `FSL_UPLOAD_MAPS=off` uploads nothing, also where `CI` is set, and a value other than `on` or `off` stops the build.
- For any other build tool, `fsl upload-sourcemaps` uploads the `.map` files to Cloud Storage, can embed the current release's maps into the backend deploy, and deletes the maps from `dist/`.

### Fits when
- `vite.config.ts` or `vite.config.js` present.
- `package.json` has a `deploy` script that runs `firebase deploy`, with no `fsl()` in the Vite config and no `fsl upload-sourcemaps`.
- `initLogger(` with `releaseId` missing or a literal string.
- A Vite config whose `plugins` have no `fsl(`.

### Add
```ts
import { initLogger, httpsLogFunction } from '@dasasian/firebase-structured-logger/client'

initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsLogFunction('/fsl-client-logs'),
})
```
With Vite, add the plugin to `vite.config.ts`:
```ts
import { defineConfig } from 'vite'
import { fsl } from '@dasasian/firebase-structured-logger/vite'

export default defineConfig({ plugins: [fsl()] })
```
and `FSL_UPLOAD_MAPS=on` in the deploy script of `package.json`, on the command that builds:
```json
{ "scripts": { "deploy": "FSL_UPLOAD_MAPS=on npm run build && firebase deploy --project my-project" } }
```
The bucket is `VITE_FIREBASE_STORAGE_BUCKET` or `FIREBASE_STORAGE_BUCKET`, from the environment or Vite's env files, or `fsl({ bucket: 'my-app.appspot.com' })`, and the receiving handler reads the same one. It signs in with the key file named by `GOOGLE_APPLICATION_CREDENTIALS`, from the environment or Vite's env files, else with application-default credentials (`gcloud auth application-default login`), and needs the role `roles/storage.objectUser` on the bucket. `FSL_UPLOAD_MAPS` and `CI` are read from the environment of the build, not from Vite's env files. A deploy that runs where `CI` is set needs no `FSL_UPLOAD_MAPS`, and a CI job that only checks the build, such as a pull request's, sets `FSL_UPLOAD_MAPS=off`.

With another build tool, or a backend with no bucket:
```bash
export VITE_RELEASE_ID=$(git rev-parse --short HEAD) && npm run build && npx fsl upload-sourcemaps --backend=./functions --embed-sourcemaps && firebase deploy
```
The build must write source maps; in Vite that is `build: { sourcemap: true }`, with the command only.

### Mistakes
- `.map` files left in the folder hosting serves → the source code is public → add `fsl()` to the Vite config, or run `fsl upload-sourcemaps` before deploy; `fsl doctor` reports `maps-published`.
- `fsl upload-sourcemaps` still run after a Vite build with `fsl()` → there are no maps left, and with no `VITE_RELEASE_ID` set the command exits 1 and stops the deploy → remove the command.
- A deploy script that builds with `fsl()`, run where `CI` is not set, with no `FSL_UPLOAD_MAPS=on` → the build is not a release, so nothing is uploaded and the stacks of what is deployed stay minified → put `FSL_UPLOAD_MAPS=on` in front of the command that builds.
- `FSL_UPLOAD_MAPS` in an env file of Vite, such as `.env.production` → it is not read → set it in the deploy script.
- `FSL_UPLOAD_MAPS=on` in the environment of a build that a commit hook runs → every commit uploads maps that no stack asks for, and a commit with no sign-in fails → set it only in the deploy script.
- An app's own `define` of `import.meta.env.VITE_RELEASE_ID` in a Vite config that has `fsl()` → the plugin replaces it without a word → remove the `define`, and give the id as the variable `VITE_RELEASE_ID`.
- An app moves from `fsl upload-sourcemaps --embed-sourcemaps` to `fsl()` and leaves its backend as it was → the plugin puts no maps in the backend, so a receiver that can read no bucket, or another one than the build uploads to, leaves stacks minified → deploy the backend with fsl 1.6.0 or later first, since an earlier one with no `initializeApp()` reads no bucket; in Cloud Functions the project's default bucket then needs no setup; name any other as `sourceMaps: { bucket }` on the receiving handler, give the backend's service account `roles/storage.objectViewer` on it, and remove `sourcemaps/current/` from the backend.
- `build.sourcemap: true` left in a Vite config that has `fsl()` → the plugin builds with `'hidden'` whatever it says → remove the line.
- A CI job that only checks the build, with `fsl()` and no `FSL_UPLOAD_MAPS=off` → `CI` is set and it has no sign-in, so the build fails → set `FSL_UPLOAD_MAPS=off` in that job.
- `VITE_RELEASE_ID` set in a deploy script or env file of an app with `fsl()` → it replaces the commit the plugin reads, and a value that stays the same ties new builds to old maps → remove it, or set it only to an id that is new for each build.
- `sourcemaps/current/` left in the backend after moving to `fsl()` → nothing writes it any more → delete the folder.
- Maps in `sourcemaps/current/` with no `.release` file beside them → nothing says which release they are, so a stack of an older one gets a wrong line and no warning → run `fsl upload-sourcemaps --embed-sourcemaps --backend=<dir>` again, which writes it; `fsl doctor` reports `embedded-maps-without-release`.
- `fsl upload-sourcemaps --embed-sourcemaps` in a project with no Storage whose `.env.local` names a bucket → the command takes the bucket from the file, cannot upload, and exits 3, which stops a deploy joined with `&&` → pass an empty `--bucket=`.
- A `releaseId` in `initLogger` that differs from the value used at upload → maps are not found, stacks stay minified → use the same variable in both.
- `--bucket` or `--prefix` on the upload with no matching `sourceMaps: { bucket, prefix }` on the receiving handler → the handler looks elsewhere and finds nothing → set both ends to the same values.
- `--functions=<dir>` on `upload-sourcemaps` → deprecated, removed in 2.0 → `--backend=<dir>`.
- `FIREBASE_SERVICE_ACCOUNT_PATH` in a script or CI file → deprecated, removed in 2.0 → `GOOGLE_APPLICATION_CREDENTIALS`, with the same path.
- `releaseId` hard-coded to a constant → a build is no longer tied to its own source maps → pass the git SHA.

## Attachments

### Gives
- A final `attachments` argument on every log method. Files go to Cloud Storage under `logAttachments/{logId}/{name}`, not into the entry. Entry labels `logId` and `hasAttachments="true"` locate them.
- Client types: `Record<string, Blob | File | string>`. Backend types: `Record<string, string | Buffer>`.
- A string is text, stored as UTF-8, also when it looks like base64 or a data URL. A `Blob`, a `File` or a `Buffer` is stored as its bytes.
- In Cloud Functions the project's default bucket needs no setup and no `initializeApp()`: it is the `storageBucket` of `FIREBASE_CONFIG`. A bucket the app names, or else an app `initializeApp()` set up, comes first.
- On the backend, the log receivers and `withLogging` end a request only once the files it saved are saved, 10 seconds at most: a server can lose the CPU once it has answered. A save that fails is a warning and the request still succeeds. `configureAttachments({ answerBeforeSaved: true })` turns the wait off.
- On the client, `initLogger({ maxAttachmentBytes })` is the most the attachments of one entry hold together, before base64; default 7,000,000. They are taken in the order given; one that does not fit is left out, with one console warning, and named in `labels.attachmentsFailed`. The entry is still sent.
- While a backend writes the local log file (`logLocalDir` in a development process), the files are saved in `{logLocalDir}/attachments/{logId}/` and nothing goes to Cloud Storage, also with a bucket named. It needs no bucket and no sign-in. `fsl logs attachments <logId> --local` names them.

### Fits when
- Error handlers around a canvas, camera, file upload or large request: `toBlob(`, `new Blob(`, `JSON.stringify(` of a store or cart passed into a log label or `context`.
- Log calls with very large objects as `context`.
- Large files given to a log call or `sendFeedback`: `MediaRecorder`, `type="file"`, `getDisplayMedia(`.

### Add
```ts
import { initLogger, httpsLogFunction } from '@dasasian/firebase-structured-logger/client'

const logger = initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsLogFunction('/fsl-client-logs'),
})

logger.error(err, { orderId }, undefined, { photo: blob, state: JSON.stringify(cart) })
```
To store them in another bucket, call this once at module load in the functions entry file:
```ts
import { configureAttachments } from '@dasasian/firebase-structured-logger/functions'

configureAttachments({ bucket: 'my-app-user-content', prefix: 'evidence' })
```

### Mistakes
- `maxAttachmentBytes` raised past what the server takes, counting the third base64 adds (`createHttpLogHandler` takes 10 MB, which the default 7,000,000 fits) → every send is refused and the entry is deleted after 7 days, its message too → keep it under three quarters of the server's request limit.
- Base64 or a data URL passed as an attachment string (`toDataURL(`, `readAsDataURL(`, `.toString('base64')`) → it is stored as its letters, not as the file → pass the `Blob` or the `Buffer`.
- A large payload placed in `context` or a label → a Cloud Logging entry over 256 KB fails to write → pass it as an attachment.
- `configureAttachments(` inside a request handler or passed per handler → it is global → call it once at module load.
- `logError(` with attachments in a handler with no `withLogging(` around it → nothing waits for the upload, and the server can lose the CPU before the file is saved → wrap the handler in `withLogging`.
- `configureAttachments({ answerBeforeSaved: true })` on a Cloud Run service or function that has the CPU only while it handles a request → a file can be lost after the answer while its entry says `hasAttachments` → leave the option out.
- A server outside Cloud Functions with no bucket named and no `initializeApp()` → attachments are dropped and the log says so once → name a `bucket` on the handler, or call `initializeApp()` with a `storageBucket`. Cloud Functions needs neither: the default bucket is the `storageBucket` of `FIREBASE_CONFIG`.
- No lifecycle rule on `logAttachments/` → nothing expires attachments → add a lifecycle rule.
- `configureAttachments({ prefix })` with files fetched by `fsl logs attachments` → the command reads `logAttachments/` only and does not find them → fetch them with `gcloud storage cp`, or keep the default prefix.
- Two versions of `@google-cloud/storage` in the backend's `node_modules` → two copies are loaded and a `Bucket` of one does not fit the types of the other → `npm dedupe`; `fsl doctor` reports `duplicate-storage`, with the fix for yarn 1.

## Feedback

### Gives
- `sendFeedback(text, options)` writes a `NOTICE` entry with the breadcrumb trail, which shows the errors that reached the logger before it as `error` breadcrumbs, `screen`, `userId`, `releaseId`, `platform`, `browser`, and optional attachments and labels. Marked `labels.feedback="true"`.
- Feedback that could not be sent waits in the browser with its attachments and is sent later. An attachment the browser could not keep is named in `labels.attachmentsFailed`.
- No UI, returns nothing, exempt from the rate limiter and the severity floor, not sent to Error Reporting.
- `currentPlaceLabels()` returns `screen`, `route`, `path`, `routeSource` and `view` as they are now, for a form that is a page of its own. Passed in `labels`, they replace the form page's; one with no value is `undefined` and replaces too.

### Fits when
- A "report a problem", "send feedback" or "contact support" form or button.
- A `mailto:` link or a third-party widget used for bug reports.
- A feedback form that is a route or screen of its own: `/feedback`, `/support`, `FeedbackPage`, `navigatedTo('Feedback')`.

### Add
```ts
import { sendFeedback, currentPlaceLabels } from '@dasasian/firebase-structured-logger/client'

sendFeedback(text, { attachments: { screenshot }, labels: { orderId } })

// A form that is a page of its own: in the control that opens it, before the page changes.
const openedFrom = currentPlaceLabels()
// On send, on the form page.
sendFeedback(text, { labels: { ...openedFrom, orderId } })
```

### Mistakes
- `logger.error(` or `logger.info(` used for what a person typed → feedback needs its own severity and exemptions → `sendFeedback(`.
- UI that waits for a reference id from `sendFeedback` → it returns nothing → show a thank-you and pass the app's own id as a label if correlation is needed.
- An alert on `labels.feedback` expecting it to fire at `WARNING` → feedback is `NOTICE`, below `WARNING` → query it by label.
- `sendFeedback(` on a feedback page with no place labels → the entry gets the screen of the moment it is sent, so every report says the form's page → call `currentPlaceLabels()` in the control that opens the form, keep the result, and pass it in `labels`.
- `currentPlaceLabels()` called by the form page itself, on mount or on send → the page has already changed, so it returns the form's own place → call it before the app shows the form.

## Timing traces

### Gives
- A `WARNING` when a named run or one of its steps passes its limit, one for a run at most. A step and a run are judged when they end. The browser also looks once a second at what is still going, so it finds one that never finishes, and it never judges a run during which the page was hidden or the device slept. The message ends in `, still waiting` when what passed its limit has not finished. A run inside its limits sends nothing.
- In the browser, a step that throws or rejects adds a `state` breadcrumb `<step> failed`, with or without limits, so the next entry's trail names the call that broke. The error reaches the caller unchanged; logging it stays the app's job. A thrown value named `AbortError` is a cancelled call and adds nothing.
- Labels `trace`, `run`, `slow` (`trace` or `step`), `step`, plus `timing` in the body.
- Same API on the client and on the server.

### Fits when
- A loading screen awaiting several things: `Promise.all([` of loaders at boot or on mount.
- Hand-written `performance.now()` or `Date.now()` subtraction logged with `console.log`.
- Reports of slow screens that produce no errors.

### Add
```ts
import { trace, configureTraces } from '@dasasian/firebase-structured-logger/client/timing'

configureTraces({ app_boot: { warnAfterMs: 8000, steps: { products: 3000 } } })

await trace('app_boot', async (boot) => {
  await Promise.all([
    boot.step('products', () => loadProducts()),
    boot.step('places', () => loadPlaces()),
  ])
})
```
For a flow spanning functions: `startTrace(name)`, then `.step(...)`, then `.end()`.
For a step that one function begins and another ends, such as a map that reports it is ready by an event:
```ts
import { startTrace } from '@dasasian/firebase-structured-logger/client/timing'

const boot = startTrace('app_boot')
const mapStep = boot.startStep('map')
map.once('load', () => {
  mapStep.end()
  boot.end()
})
map.once('error', (error) => mapStep.end(error))
```
`end(error)` notes a failed step as a `step` that throws does; on the server `end()` takes no error. Its type is `TraceStep`. On the server, import `trace`, `startTrace`, `configureTraces` from `@dasasian/firebase-structured-logger/functions`.

### Mistakes
- `trace(` for a name with no entry in `configureTraces(` → timed but never reported → add limits.
- `configureTraces(` called after the first run starts → limits are read when a run starts → call it at startup.
- A run name or step name built from a value (`` `load_${id}` ``) → names must be fixed → use a fixed name.
- `step(` or `startStep(` after `end()`, or a second `end()` → ignored → remove it.
- `startStep(` where the work is one call that returns a promise → an early return or a throw can miss `end` → `step(name, () => call())`.
- `end()` on a path where the work failed → the trail has no `<step> failed` → in the browser, `end(error)`.
- Using traces for percentiles or sampling → not supported → use a monitoring tool.

## Testing what an app logs

### Gives
- `captureEntries()` returns `{ logFunction, entries, clear(), settled() }`; `entries` are what the logger sends, after cleaning, size limits and the rate limiter.
- `resetSession()` empties the trail, current page, rate-limit budget, duplicate counts and the entries waiting to be sent. Navigation and views stay enabled, and so do the user and the labels of `setLabels`.

### Fits when
- Test files (`*.test.ts`, `*.test.tsx`, `*.spec.ts`) in an app that imports `@dasasian/firebase-structured-logger/client`.
- Tests that mock `fetch` or `httpsCallable` to inspect log payloads.

### Add
```ts
import { initLogger } from '@dasasian/firebase-structured-logger/client'
import { captureEntries, resetSession } from '@dasasian/firebase-structured-logger/testing'

const capture = captureEntries()
const logger = initLogger({ appId: 'test', releaseId: 'test', logFunction: capture.logFunction })

beforeEach(() => {
  resetSession()
  capture.clear()
})

test('logs the probe', async () => {
  logger.info('probe')
  await capture.settled()
  const entry = capture.entries.findLast((e) => e.message === 'probe')
  expect(entry?.labels.appId).toBe('test')
})
```

### Mistakes
- `capture.entries` read right after a log call, with no `await capture.settled()` → an entry with attachments reaches `logFunction` only after its files are read → `await capture.settled()` first.
- `capture.entries[0]` or `entries.at(-1)` → the logger also sends its own entries, and a rate-limited entry is missing → find by message with `findLast`.
- No `resetSession()` in `beforeEach` → the 50-crumb trail and 50-entry budget carry over between tests → call it before each test.
- A test of `data-fsl-view` in a node environment → views need a DOM → use jsdom.
- `/testing` imported from application code → it is for test files only → import it in tests.
- `logger.info(` expected in `capture.entries` where the tests run with `NODE_ENV=production` → the default floor is `WARNING` there → pass `minSeverity: 'DEBUG'` to the test's `initLogger`.

## Cloud Functions logger

### Gives
- `initLogger` for the backend, then `logInfo`, `logWarn`, `logError`, `logDebug` writing the same entry shape as the client.
- With `logLocalDir` set, a development process writes entries to `{logLocalDir}/dev.jsonl`, which `fsl logs --local` reads: in the Functions emulator instead of Cloud Logging, on any other server besides the normal output. A process is in development when `K_SERVICE` is unset and `NODE_ENV` is neither `production` nor `test`. Jest and Vitest set `NODE_ENV=test`, so a test run writes no file. With no `logLocalDir`, no file is written. A server that starts again goes on with the file that is there; a new one begins only when it holds `logMaxRecordsPerFile` entries (2,000), and five old ones are kept. While the file is written, nothing is saved to Cloud Storage or read from it: an entry's files go to `{logLocalDir}/attachments/{logId}/`, source maps are read from `sourcemaps/current/` only, and deleting an old log file deletes the files of its entries.

### Fits when
- `functions/` directory with `firebase.json` containing `"functions"`.
- `console.log(` or `console.error(` in `onCall`, `onRequest`, `onDocumentWritten` handlers.
- `import … from 'firebase-functions'` with no `@dasasian/firebase-structured-logger/functions` import.

### Add
```ts
import { initLogger, logInfo, logError } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app', logLocalDir: '../.fsl-logs' })

logInfo('started', { orderId })
logError(err, { orderId })
```
`initLogger` runs at module load in the functions entry file.

### Mistakes
- `logLocalDir` set to a folder inside the Functions source folder → the emulator restarts on every entry and a deploy uploads the files → point it outside, for example `'../.fsl-logs'`; `fsl doctor` reports `logs-inside-functions-source`.
- `initLogger({ logLocalDir })` in a live server that is not on Cloud Run or Cloud Functions, with `NODE_ENV` not `production` → `K_SERVICE` is unset there, so the server counts as development and writes `dev.jsonl` on the live machine → start the live server with `NODE_ENV=production`, or pass `logLocalDir` only when `NODE_ENV` is not `production`.
- A test script run by Mocha or `node --test` with `logLocalDir` set and no `NODE_ENV` → neither runner sets `NODE_ENV`, so the tests count as development and write `dev.jsonl` → set `NODE_ENV=test` in the test script.
- `logInfo(` or `logDebug(` expected in `dev.jsonl` on a development server that is not the Functions emulator, with no `minSeverity` → the default floor is `DEBUG` only in the emulator and `WARNING` everywhere else, so the file holds warnings and errors → pass `minSeverity: 'DEBUG'` in development only, for example `minSeverity: process.env.K_SERVICE === undefined && process.env.NODE_ENV !== 'production' ? 'DEBUG' : undefined`: `minSeverity` is one floor for the whole process, live too, so the same value in code that also runs live makes the live server write every debug line.
- `initLogger(` missing in the functions entry file → the backend logger is not configured → call it at module load.
- `initLogger` imported from `/client` inside `functions/` → wrong half → import from `/functions`.
- `console.log(` left in handlers beside `logInfo(` → unstructured lines, no labels → replace with `logInfo(`.
- `console.log(JSON.stringify({ severity, labels: { … } }))` → Cloud Logging reads labels only under `logging.googleapis.com/labels`, so these stay in the payload and `labels.screen="Checkout"` finds nothing → `logInfo(message, labels)`.
- A large object printed with `console.log(` → Cloud Run and Cloud Functions cut a line at 100 KiB, and it arrives as broken text with no severity and no labels → `logInfo(` with the object as an attachment; fsl shortens a line that is too long and marks it `labels.truncated="true"`.
- `entry.metadata.errorGroups` read with `@google-cloud/logging` → that library leaves the field out, so it is always undefined → read the entry with the Cloud Logging REST API.
- Node below 22 in `functions/package.json` `engines.node` or `firebase.json` `runtime` → unsupported → `nodejs22` or later; `fsl doctor` reports `node-version`.

## withLogging and createHttpLogHandler

### Gives
- `withLogging` binds `functionName`, the verified `userId` and any labels to everything logged inside one handler call; they cannot leak into another request.
- `withLogging` logs what the handler throws, with those labels, and throws the same value again. It is a `WARNING` with its code and status and no stack when the error says it is a refusal: an `HttpsError` with a 4xx code, or `expose: true` with a `status` under 500, which the errors of the `http-errors` package and of Express (a broken JSON body) have. Anything else is an `ERROR`, also an error with a bare `status`. An error already given to `logError(` is not logged again, and an error given to `next(error)` is not logged.
- `withLogging` wraps a web request's handler, `(req, res, next)`, in Express, a plain Node server and a Firebase `onRequest`. Every argument arrives unchanged and fsl does not touch the response. The lines carry the trace of the request's `X-Cloud-Trace-Context` or `traceparent` header, so they group with the platform's request log. `userId` is `req.auth.uid` only.
- `httpsLogFunction(url, token)` or `httpsLogFunction(url, { token, headers })`, from `/client`, is the ready `logFunction` that sends to `createHttpLogHandler`, or to Go's `NewHTTPLogHandler`. It posts the entry as JSON; `url` can be relative. `token` gives the sign-in token, sent as `Authorization: Bearer …`, with no header when it gives nothing; `headers` gives more headers. Both are asked for each send. The entry is kept and sent again when the answer is outside 200 to 299, when it is a redirect, when the server cannot be reached or has not answered in 2 minutes, and when `token` or `headers` throws. It needs no Firebase.
- `createClientLogFunction` is a ready callable that receives browser logs. `createHttpLogHandler` is an `(req, res)` handler for any Node server on Google Cloud, for backends that are not Cloud Functions. It needs no framework: it reads the body itself, up to 10 MB of JSON whatever the `Content-Type`, and uses a body a framework has parsed as it is. It asks `authorize` before it reads the body, and lets a browser send any header.
- An entry can add fields to its line and replace none of fsl's or Google's. A reserved field in `jsonPayload` (such as `severity`, `message`, `timestamp`, `stack_trace`, `serviceContext` or `logging.googleapis.com/*`) and a damaged part (a breadcrumb that is no object, a stack that is no text, a label that is an object) are left out and the rest is written. `labels.ignoredFields` names them, `jsonPayload.ignoredFields` keeps their values. An entry is refused (400) only when `message` is missing or is no string, or `severity` is missing or unknown. An empty message, as `new TypeError()` has, is written as the error's name, else the `errorType` label, else `(no message)`.
- An entry of an iOS app carries its call stack as addresses in `error.nativeStack`. With the build's maps in the receiver's bucket, at `sourcemaps/<build UUID>/<n>.map`, the line also has `error.readableStack` with function, file and line, and a crash's stack names the first place in the app's own code. `nativeStack` stays as sent, and an address with no map stays an address. The bucket and prefix are those of the web source maps, `bucket` or `sourceMaps: { bucket, prefix }`. `fsl upload-sourcemaps` uploads web maps only, not an iOS build's.

### Fits when
- `onCall(`, `onSchedule(` or `onTaskDispatched(` handlers whose body is not wrapped in `withLogging(`.
- A `catch (` block inside an `onCall(` handler whose only work is `logError(` and `throw`.
- `export const logFrontendEvent` absent from the functions entry file, while the client sets `logFunction: httpsCallable(`.
- `app.get(`, `app.post(`, `router.` or `onRequest(` handlers that are not wrapped in `withLogging(`, or a helper of the app's own that calls `withLogging(` around an Express route.
- `express()` or `new Hono()` servers on Cloud Run with a client that sends its logs with `httpsLogFunction(` or its own `fetch`.
- A `logFunction` that calls `fetch(`.

### Add
Cloud Functions:
```ts
import { withLogging, logInfo, createClientLogFunction } from '@dasasian/firebase-structured-logger/functions'

export const checkout = onCall(
  withLogging({ functionName: 'checkout' }, async (request) => {
    logInfo('started')
  }),
)

export const nightly = onSchedule(
  'every day 02:00',
  withLogging<AppLabels, ScheduledEvent>({ functionName: 'nightly' }, async (event) => {
    logInfo('started')
  }),
)

export const logFrontendEvent = createClientLogFunction({ bucket: 'my-app.firebasestorage.app' })
```
A web request, in an Express app or in an `onRequest(`. The handler's parameters carry their types: TypeScript cannot take them from `app.post(` or `onRequest(`.
```ts
import { withLogging, logInfo } from '@dasasian/firebase-structured-logger/functions'
import type { Request, Response } from 'express'

app.post(
  '/orders',
  withLogging((req) => ({ functionName: 'orders', labels: { orgId: req.get('x-org') } }), async (req: Request, res: Response) => {
    logInfo('order placed')
    res.sendStatus(201)
  }),
)
```
Express 5 answers what the handler throws. Express 4 does not catch a rejected promise, so there keep the wrapped handler and pass it on: `app.post('/orders', (req, res, next) => { orders(req, res).catch(next) })`.

Cloud Run or any Node server:
```ts
import { createServer } from 'http'
import { initLogger, createHttpLogHandler } from '@dasasian/firebase-structured-logger/functions'

initLogger({ appId: 'my-app' })
const receiveLog = createHttpLogHandler({ bucket: 'my-app.firebasestorage.app', authorize: async (req) => isSignedIn(req) })

createServer(receiveLog).listen(Number(process.env.PORT ?? 8080))
```
In an Express app, mount it with `app.all('/fsl-client-logs', createHttpLogHandler({ authorize }))`. `isSignedIn` is the app's own check: a send to the page's own origin carries its cookies, and a check of a token needs the client to give it.

The client of such a server, here with a sign-in token and App Check:
```ts
import { initLogger, httpsLogFunction } from '@dasasian/firebase-structured-logger/client'

initLogger({
  appId: 'my-app',
  releaseId: import.meta.env.VITE_RELEASE_ID ?? 'dev',
  logFunction: httpsLogFunction('https://api.example.com/fsl-client-logs', {
    token: () => auth.currentUser?.getIdToken(),
    headers: async () => ({ 'X-Firebase-AppCheck': (await getToken(appCheck)).token }),
  }),
})
```
With neither, `httpsLogFunction('/fsl-client-logs')` is enough. An app can still write its own `logFunction`.

### Mistakes
- `logFunction: httpsLogFunction(` with no `headers` in an app with App Check that sent with `httpsCallable(` before → the callable added `X-Firebase-AppCheck` by itself and this does not, so a server that checks it refuses every entry → give it in `headers`.
- A token given as a fixed value in the app's own `fetch`, such as ``Authorization: `Bearer ${idToken}` `` with `idToken` read once → a token expires after an hour and every later send is refused → `httpsLogFunction(url, () => auth.currentUser?.getIdToken())`, which asks for each send.
- `createHttpLogHandler({` without `authorize` → required; an open endpoint writes to the log bill on anyone's say-so → pass a function, or `'unauthenticated'` only when a gateway or IAM already gates it.
- `app.post('/fsl-client-logs', createHttpLogHandler(` → Express answers the browser's `OPTIONS` preflight itself, with no CORS headers, so the handler's own answer never runs and a page on another origin is blocked → mount it with `app.all`.
- `express.json()` or another body parser in front of `createHttpLogHandler` with its default limit → a parsed body is used as it is, so the parser refuses more than 100 KB, a small screenshot, with a 413 → remove it for this route, or give it `{ limit: '10mb' }`.
- A middleware that reads the request body and does not set `req.body`, mounted before `createHttpLogHandler` → nothing is left to read and every entry is answered 500 and waits on the device → mount the handler first.
- A sign-in check in front of `createHttpLogHandler` that also checks `OPTIONS` → the browser's preflight carries no token, so it is refused and the browser sends no log → let `OPTIONS` through to the handler.
- `withLogging` inside `onSchedule(` or `onTaskDispatched(` without the event type → `request` is typed as `CallableRequest` and `tsc` rejects it → pass `ScheduledEvent` (from `firebase-functions/v2/scheduler`) or `Request<Data>` (from `firebase-functions/v2/tasks`) as the second type argument.
- A wrapped web handler with no types on `req` and `res` → `tsc` reports TS7006, because it cannot take them from `app.post(` or `onRequest(` → write them: `async (req: Request, res: Response) =>`.
- A wrapped handler mounted directly in an Express 4 app, `app.post('/orders', withLogging(` → a throw is a rejected promise, which Express 4 does not catch, so the process ends → `app.post('/orders', (req, res, next) => { orders(req, res).catch(next) })`.
- `logError(` in an Express error handler, `(err, req, res, next)`, for what a wrapped route threw → `withLogging` has logged it already, so there are two entries, the second with no `functionName` or `userId` → remove the `logError(` once every route is wrapped; until then the routes that are not wrapped need it.
- `next(error)` in a wrapped route, for an error that nothing else logs → `withLogging` logs only what is thrown → `throw error`, in Express 5.
- An `HttpsError` thrown in an Express route → Express reads `status`, which it does not have, and answers 500 → throw an error with `status` and `expose: true`, as `createError(404, 'No such order')` of the `http-errors` package makes.
- A refusal thrown in an `onRequest(` handler → there is no error handler, and every throw is answered 500 → answer it in the handler, `res.status(404).send(…)`.
- An error with a `status` and no `expose`, thrown to refuse a web request → it is logged as an `ERROR`, because the error of a failed call to another server looks the same → add `expose: true`.
- `withLogging(` around an Express error handler, `(err, req, res, next)` → Express knows one by its four parameters, which the wrapped function does not have → leave it unwrapped.
- A web handler that answers, then logs a file with `attachments` → `withLogging` waits for the upload, but Cloud Run can take the CPU once the response is sent → log it before `res.send(` or `res.json(`.
- `try { … } catch (err) { logError(err); throw err }` in a handler wrapped by `withLogging` → the block exists only to log, and `withLogging` logs the throw already, once, with the request's labels → remove the `try`/`catch`.
- A refusal thrown as a plain `Error`, such as `throw new Error('not allowed')` → it is logged as an `ERROR`, and Firebase answers the caller `internal` and writes its own `Unhandled error` entry → throw an `HttpsError` with a 4xx code, such as `permission-denied`; it is logged as a `WARNING` and the caller gets that code.
- `userId` passed as a label inside `withLogging` → taken from `request.auth.uid` already (absent in a schedule) → remove it. A sign-in of another kind, such as `req.user.id`, is no `auth.uid`, and giving it as the label `userId` is right.
- The request's user or labels kept in a module variable and added to each log call → a server handles several requests at once, so one person's id gets on another's lines → `withLogging(`, with a function in place of the options for labels that come from the request.
- A handler that calls `logInfo(` with no `withLogging(` around it → entries carry no `functionName` or `userId` → wrap it.
- `bucketName:` in a `createClientLogFunction(`, `createClientLogHandler(` or `createHttpLogHandler(` config → deprecated, removed in 2.0 → `bucket`.
- `ClientLogRequest` type → deprecated, removed in 2.0 → `LogRequest`.
- `maxInstances` raised on `createClientLogFunction` from reading the code alone → `maxInstances: 1` is the cost guard → raise it only when logs show dropped client entries.
