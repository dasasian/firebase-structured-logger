# fsl capabilities for Android

Libraries, at one version: `com.dasasian:firebase-structured-logger` for the app, `-navigation2` or `-navigation3` to name the screens of a router, `-testing` for its tests, and the Gradle plugin `com.dasasian.fsl`. The object is `FSL`, the package `com.dasasian.fsl`. Android 12 (`minSdk 31`) or later, `compileSdk` 34 or later, Kotlin 2.4.0 or later, no Firebase dependency. This file is at the top of the library's AAR, so it is the one of the version the app uses: `unzip -p <the AAR> CAPABILITIES.md`.

Each section below has the same four headings: Gives, Fits when, Add, Mistakes. A section is complete on its own.

## Setup and sending

### Gives
- `FSL.configure(context, appId, releaseId, consent, logFunction)`, once, in the app's `Application`. Every call of fsl then works from any thread, returns at once and keeps its order.
- `logFunction` is `suspend (LogPayload) -> Unit`, called off the main thread, one entry at a time. The send failed when it throws.
- `FSL.httpsLogFunction(url, token, headers)` is the ready `logFunction` for a receiver at an address. `token` is `suspend () -> String?`, sent as `Authorization: Bearer …`; `headers` is `suspend () -> Map<String, String>` and adds more, such as App Check's `X-Firebase-AppCheck`. Both can be left out and both are asked for each send. It throws for every answer outside 200 to 299, for a redirect and when nothing has moved for a minute.
- With a Firebase callable the app passes a function of its own that calls it with `payload.jsonObject`.
- A `LogPayload` has `.toJson()`, the body a receiver reads, and `.jsonObject`, the same as maps and lists.
- The server receives with `createClientLogFunction` (a Firebase callable) or `createHttpLogHandler` of the npm package `@dasasian/firebase-structured-logger/functions`, or with `NewHTTPLogHandler` of the Go module, each at version 1.6.0 or later; 1.7.0 or later reads the stacks of a release build.
- Labels on every entry: `appId`, `releaseId`, `platform` (`android`), `deviceModel`, `osVersion`.
- `minSeverity` is the floor, one of `LogSeverity`'s `ERROR`, `WARNING`, `NOTICE`, `INFO`, `DEBUG`. By default `DEBUG` in an app that can be debugged and `WARNING` in any other.
- `FSL.sendTestLog()` sends an error, a warning and an info entry with `labels.errorType="fsl-verify"`, to check a new setup.
- The library's manifest asks for `INTERNET` and `ACCESS_NETWORK_STATE`. It brings Compose `ui` and Kotlin's coroutines, also to an app with no Compose.

### Fits when
- A class that extends `Application`, or a manifest whose `<application>` has no `android:name`, with no `FSL.configure(`.
- `Log.e(`, `Log.w(`, `printStackTrace()` or `Timber.` as the only record of a failure.
- `getHttpsCallable(`, `Retrofit`, `OkHttpClient` or `HttpURLConnection` calls to the app's own backend.
- A `build.gradle.kts` or `libs.versions.toml` with no `com.dasasian:firebase-structured-logger`.

### Add
In the app module's build file, with `mavenCentral()` among the repositories:
```kts
dependencies {
    implementation("com.dasasian:firebase-structured-logger:1.7.0-rc.1")
}
```
Call `configure` in the `Application`, and name it in the manifest as `android:name=".ShopApplication"`.
```kotlin
import android.app.Application
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

class ShopApplication : Application() {
    override fun onCreate() {
        super.onCreate()
        val saved = getSharedPreferences("privacy", MODE_PRIVATE)
        val info = packageManager.getPackageInfo(packageName, 0)
        FSL.configure(
            context = this,
            appId = "my-app",
            releaseId = "${info.versionName}+${info.longVersionCode}",
            consent = when {
                !saved.contains("sharesDiagnostics") -> Consent.PENDING
                saved.getBoolean("sharesDiagnostics", false) -> Consent.GRANTED
                else -> Consent.NOT_GRANTED
            },
            logFunction = FSL.httpsLogFunction("https://api.example.com/fsl-client-logs"),
        )
    }
}
```
In a Firebase app, pass the callable as `logFunction` instead, `logFunction = ::sendToTheCallable`. `await` is of `org.jetbrains.kotlinx:kotlinx-coroutines-play-services`.
```kotlin
import com.dasasian.fsl.LogPayload
import com.google.firebase.Firebase
import com.google.firebase.functions.functions
import kotlinx.coroutines.tasks.await

suspend fun sendToTheCallable(payload: LogPayload) {
    Firebase.functions.getHttpsCallable("logFrontendEvent").call(payload.jsonObject).await()
}
```

### Mistakes
- `call(payload)` to a Firebase callable → `call` takes `Any?`, so it compiles, and then refuses the class on every send → `call(payload.jsonObject)`.
- A callable's `call(` with no `.await()` → the function returns at once, so an entry counts as sent when it was not → `await()` it.
- A `logFunction` that returns when the server refused the entry → the entry counts as sent and is deleted → throw for every answer outside 200 to 299, or use `FSL.httpsLogFunction`.
- `FSL.httpsLogFunction(` with no `headers` in an app whose server checks App Check → the callable added `X-Firebase-AppCheck` by itself and this does not, so every entry is refused → give it in `headers`.
- A token read once and returned by `token` ever after → tokens expire and later sends fail → read the current token inside the lambda.
- An `http://` address with no cleartext traffic allowed in the manifest → every send fails → `https`, or allow it for that address.
- `http://10.0.2.2` to reach a server on the developer's machine from an emulator, in an app with `targetSdk` 37 → the send fails and the entry waits → `adb reverse tcp:8080 tcp:8080` and `http://localhost:8080`.
- A second `FSL.configure(` expected to be independent → it replaces the first and forgets the user and the labels of `setLabels` → configure once.
- `FSL.configure(` in an `Activity` → it runs again for each new activity, forgetting the user → in the `Application`.
- A log call before `configure` → the entry is dropped → configure first.
- `releaseId` a literal, or the version name without the version code → two builds cannot be told apart → `"${info.versionName}+${info.longVersionCode}"`.
- `FSL.info(` or `FSL.debug(` expected from a release build → the floor there is `WARNING` → pass `minSeverity = LogSeverity.INFO`.

## Consent

### Gives
- `consent` of `FSL.configure` has no default: `Consent` is `PENDING`, `GRANTED` or `NOT_GRANTED`. `FSL.setConsent(consent)` changes it at any time.
- `PENDING`: the trail is kept and entries wait on the phone, within the limits of the waiting entries.
- `GRANTED`: entries are sent, with those that waited.
- `NOT_GRANTED`: no trail is recorded, entries are not sent, and those that waited are deleted, with the crash records.
- Feedback is sent in every case, with the trail only under `GRANTED`.
- fsl does not keep the answer: the app passes it at each start. It asks the person nothing.

### Fits when
- `FSL.configure(` with `consent = Consent.GRANTED` written as a fixed value.
- `SharedPreferences` or `DataStore` keys with `consent`, `analytics`, `tracking`, `diagnostics` or `privacy` in their names.
- `setAnalyticsCollectionEnabled(`, `setCrashlyticsCollectionEnabled(`, a settings screen or an onboarding screen.

### Add
Pass the saved answer to `configure`, `PENDING` while there is none, and call `setConsent` when the person answers.
```kotlin
import android.content.Context
import androidx.compose.material3.Switch
import androidx.compose.runtime.Composable
import androidx.core.content.edit
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

@Composable
fun DiagnosticsSwitch(context: Context, sharesDiagnostics: Boolean) {
    Switch(
        checked = sharesDiagnostics,
        onCheckedChange = { agreed ->
            context.getSharedPreferences("privacy", Context.MODE_PRIVATE)
                .edit { putBoolean("sharesDiagnostics", agreed) }
            FSL.setConsent(if (agreed) Consent.GRANTED else Consent.NOT_GRANTED)
        },
    )
}
```

### Mistakes
- `Consent.GRANTED` before the person agreed, in an app that asks → entries and the trail leave the phone without their yes → `PENDING` until they answer.
- `Consent.NOT_GRANTED` while the person has not been asked → what happens before the answer is lost, and waiting entries and crash records are deleted → `PENDING`.
- `Consent.PENDING` written as a fixed value, with `setConsent(` only on the screen that asks → the next start is `PENDING` again, so entries wait until they are dropped → pass the saved answer to `configure`.
- Nothing arriving in a new setup under `PENDING` → entries wait → `FSL.setConsent(Consent.GRANTED)`.

## Google Play's data safety form

### Gives
- What fsl sends, to the app's own server, for the answers in the Play Console. The answers are the app's: they depend on what it passes in and what its server keeps.
- Always: `appId`, `releaseId`, `platform`, `deviceModel`, `osVersion`, and the errors and warnings the app logs, with their messages and stacks: diagnostics.
- `enableCrashReports()`: crash logs, and reports of freezes, with the files its `attachments` function returns.
- Traces with limits: performance diagnostics.
- The trail: screens, and the actions and states the app marks: app interactions. The `path` of a screen holds the values the app puts in it.
- `setUser`: a user ID. Labels and `context`: whatever the app passes.
- `sendFeedback`: the text the person wrote, and the attachments, such as a screenshot.
- fsl reads no device ID, no advertising ID, no location and no contacts.
- Entries go only to the `logFunction` or address the app gives, so encryption in transit is what that address has.
- `Consent.NOT_GRANTED` stops everything but feedback, which the person sends.

### Fits when
- A release for Google Play of an app that has `FSL.configure(`.
- A privacy policy, or a `data_safety` file in the repository.

### Add
No code turns a part of the form on or off. An app that must not send something does not call the part that collects it, and passes the person's answer as consent:
```kotlin
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL

fun diagnosticsAnswerChanged(agreed: Boolean) {
    FSL.setConsent(if (agreed) Consent.GRANTED else Consent.NOT_GRANTED)
}
```

### Mistakes
- "No data collected" in the form of an app with fsl → entries leave the phone → declare what the app sends.
- A name, an email or a phone number as user id, label or route value → it is personal information in the logs and in the form → an opaque id.

## Errors and warnings

### Gives
- `FSL.error(message, error)` writes an `ERROR`. The message says what the app was doing. The error gives the label `errorType`, its class with the class it is declared in (`SaveError.DiskFull`), its own message, its stack and its cause. The error can be left out; the stack is then that of the call.
- `FSL.warning`, `FSL.info` and `FSL.debug` take a message. Every call takes `labels` (`Map<String, String?>`), `context` (a map of texts, numbers, booleans, maps and lists; anything else is sent as its `toString()`) and `attachments` (`Map<String, ByteArray>`).
- The names of `Throwable` classes are kept in a shortened build, by the library's own R8 rule.
- A repeated error (same `errorType`, message, screen and last 3 actions) is sent in full 3 times, then counted; the count goes when the app goes to the background or after an hour.
- At once 50 entries can go, then one a minute, the last 10 of the 50 for errors only. `rateLimitOptions = RateLimitConfig(burstLimit, rechargeSecondsPerLog, reservedForErrors, duplicateLimit, summaryIntervalMinutes)` of `configure` changes this.
- fsl hears a caught error only when the app logs it; `enableCrashReports()` hears the ones nothing catches.

### Fits when
- `catch (` blocks that are empty, or only `Log.` or show a message.
- `runCatching {` whose result is dropped with `getOrNull()` or `getOrDefault(`.
- `CoroutineExceptionHandler`, `.catch {` on a `Flow`, `addOnFailureListener`.
- A function of the app's own named `logError` or `reportError`.

### Add
```kotlin
import com.dasasian.fsl.FSL
import kotlin.coroutines.cancellation.CancellationException

suspend fun refreshOrders(fetch: suspend () -> Unit) {
    try {
        fetch()
    } catch (cancelled: CancellationException) {
        throw cancelled
    } catch (failure: Exception) {
        FSL.error("refreshing the orders failed", failure, context = mapOf("attempt" to 1))
    }
}

fun cacheWasStale(ageInSeconds: Int) {
    FSL.warning("the order cache was stale", context = mapOf("ageInSeconds" to ageInSeconds))
    FSL.info("reading the orders from the server")
    FSL.debug("the cache was dropped")
}
```

### Mistakes
- `catch (failure: Exception)` around a `suspend` call that logs what it caught → a cancelled coroutine is logged as an error → rethrow `CancellationException` first.
- `FSL.error("$failure")` or a message that holds the error → the entry has no `errorType` of the error, and each new text is a new error to the repeat count → `FSL.error("saving the draft failed", failure)`.
- An id, a name or an email in the message, such as `"order ${order.id} failed"` → every repeat looks like a new error, and personal data is in the logs → a fixed message, and the id as a label.
- An exception whose `message` holds an email or a name → the message is sent → keep personal data out of it.
- `minSeverity = LogSeverity.ERROR` in a release build → warnings, slow traces and the report of dropped entries are not sent → leave the default.

## Breadcrumbs

### Gives
- A trail of the last 50 steps, at most 5 minutes old, on every entry but the count of a repeated error. Feedback carries it only under `GRANTED` consent. `FSL.clearUser()` empties it.
- `FSL.bc.action(name)` for what the person did, `FSL.bc.state(name)` for what became so, `FSL.bc.handledError(error)` for an error the code handled and did not log. A step carries no data.
- With no code: a `nav` step for each marked screen, an `error` step for each error that reaches the logger, and the `state` steps `connection_lost`, `connection_back`, `app_background`, `app_foreground` and `memory_warning`.

### Fits when
- `.clickable`, `.combinedClickable`, `pointerInput`, `setOnClickListener`, `onNewIntent`, `PullToRefreshBox`, `BackHandler`: things the person does.
- `catch (` blocks that handle an error, do not log it, and continue.
- `ConnectivityManager`, `ProcessLifecycleOwner`, `onTrimMemory`.

### Add
```kotlin
import com.dasasian.fsl.FSL

fun restoreDraft(saved: String): Int? {
    FSL.bc.action("restore_draft")
    return try {
        saved.toInt()
    } catch (unreadable: NumberFormatException) {
        FSL.bc.handledError(unreadable)
        FSL.bc.state("draft_discarded")
        null
    }
}
```

### Mistakes
- `FSL.bc.handledError(failure)` next to `FSL.error(` for the same error → the logger adds an `error` step by itself, so the entry lists its own error or the trail shows it twice → remove the `handledError` call.
- `FSL.bc.state(` for the connection, the background or short memory → fsl adds these steps → delete the call.
- `FSL.bc.action("open_${item.id}")` → an id in the trail, and two paths look different → a fixed name; log the id as a label where an entry is written.
- A step for every row, key press or tick of a timer → the 50 steps fill and push out the ones that matter → name what starts something.

## Screens and views

### Gives
- `Modifier.fslScreen(name, route, ids, inFront)` marks a place the person is in: the labels `screen`, `route` and `path` and one `nav` step. `path` is `route` with each `:key` replaced, in order, by the next of `ids`. The innermost mark names the entry, else the one shown last, and the one beneath is in front again when it goes.
- `inFront = true` is for a screen the app draws over all the others: nothing marked beneath it changes the screen. A dialog over it names the entry only with `inFront` too.
- `Modifier.fslView(name)` marks a part of a screen: the label `view`, joined with ` › `. It adds no step.
- A mark counts while some of it can be seen and its lifecycle owner is resumed: a page a pager keeps ready, a row scrolled away and a closed drawer are not on show.
- `FSL.currentPlaceLabels()` returns `screen`, `route`, `path` and `view` as they are now.
- A screen made with Android Views has no mark, and no call names it: its entries carry no `screen`.

### Fits when
- `@Composable` functions that fill the screen, `NavHost(`, `NavDisplay(`, `HorizontalPager(`, `Scaffold(`.
- `Dialog(`, `AlertDialog(`, `ModalBottomSheet(`, `Popup(`.
- `if (` or `AnimatedContent(` blocks that change what fills the screen.

### Add
Give every screen a mark on the container that fills it. A router names its own screens with `-navigation2` or `-navigation3`.
```kotlin
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicText
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import com.dasasian.fsl.fslScreen
import com.dasasian.fsl.fslView

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun OrderScreen(orderId: String, showsHelp: Boolean, isLocked: Boolean, closeHelp: () -> Unit) {
    Box(Modifier.fillMaxSize().fslScreen("Order", route = "/orders/:id", ids = listOf(orderId))) {
        BasicText("Total", Modifier.fslView("OrderSummary"))
        if (showsHelp) {
            ModalBottomSheet(onDismissRequest = closeHelp) {
                BasicText("Help", Modifier.fslScreen("Help"))
            }
        }
        if (isLocked) {
            Box(Modifier.fillMaxSize().fslScreen("Locked", inFront = true))
        }
    }
}
```

### Mistakes
- `ModalBottomSheet(` or `Dialog(` whose content has no mark → its entries do not name it and the trail has no step for it → mark the content.
- A mark on the root of the app only → every screen inside has that name → mark each screen.
- A mark on a title or another small element → the screen is gone when it scrolls away → the container that fills the screen.
- `fslScreen("Order $orderId")` → an id in the name → `fslScreen("Order", route = "/orders/:id", ids = listOf(orderId))`.
- `ids` with no `route` → there is no `path` to put them in → give the route with one `:key` for each id.
- An email or a name in `ids` → it is in the `path` label and the trail → an opaque id.
- A lock screen drawn over the app with no `inFront = true` → a list beneath that loads late takes the screen → mark it `inFront = true`.
- `fslScreen` on a card, a row or a panel → it names the whole entry and adds a `nav` step → `fslView`.
- A mark and a router's `fslScreens` for the same destination → the mark inside wins and there are two names for one place → one of the two.

## Navigation 2

### Gives
- `-navigation2`: `fslScreens(navController, adjust)` names every screen, `screen`, `route` and `path`, with one `nav` step each. Navigation 2.7.0 or newer.
- A serializable route is named by its serial name without the package: `Order(42)` gives `screen: Order`, `route: /order/:id`, `path: /order/42`. A route given as text is named by its pattern: `screen` and `route` `/order/:id`.
- Every required value is in `path`; one with a default, and a list, is left out. A type of the app's own stays `:name`.
- `adjust` is given the router's `NavigationLabels(screen, route, path)` and the `NavBackStackEntry`, and returns what to use. With no `screen`, the destination is not named.

### Fits when
- `NavHost(`, `rememberNavController()`, `composable<`, `composable(route =`.

### Add
In the app module's build file:
```kts
dependencies {
    implementation("com.dasasian:firebase-structured-logger-navigation2:1.7.0-rc.1")
}
```
Call it once, beside the `NavHost`.
```kotlin
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import com.dasasian.fsl.navigation2.fslScreens
import kotlinx.serialization.Serializable

@Serializable
data class Order(val id: Int)

@Serializable
data class Invite(val email: String)

@Serializable
data object Orders

@Composable
fun AppNavigation() {
    val navController = rememberNavController()
    fslScreens(navController, adjust = { labels, _ ->
        if (labels.screen == "Invite") labels.copy(path = null) else labels
    })
    NavHost(navController, startDestination = Orders) {
        composable<Orders> { BasicText("Orders") }
        composable<Order> { BasicText("Order") }
        composable<Invite> { BasicText("Invite") }
    }
}
```

### Mistakes
- A required value of a route that is an email, a name or a token → it is in the `path` label and the trail, so in the logs → take it out with `adjust`, as `labels.copy(path = null)`.
- An enum in a typed route, in a build that R8 shortens, with no rule → Navigation crashes with `Cannot find class with name` → `-keepnames enum com.example.shop.Sort` in the app's rules.
- `fslScreens(` with another controller than the `NavHost`'s → nothing is named → pass the same one.
- `screen` or `route` built from a value in `adjust` → they are in the `nav` step → fixed texts.

## Navigation 3

### Gives
- `-navigation3`: `entryProvider = fslScreens(entryProvider { … }, adjust)` names every screen of a `NavDisplay`. Navigation 3 1.0.0 or newer, `compileSdk` 36 or later.
- A serializable key is named by its serial name without the package: `Product(42)` gives `screen: Product`, `route: /product/:id`, `path: /product/42`. Every value without a default that is no list is in `path`.
- `adjust` is given `NavigationLabels` and the key. A key that is not serializable names nothing unless `adjust` gives it a `screen`, with one line in logcat.

### Fits when
- `NavDisplay(`, `entryProvider {`, `rememberNavBackStack(`, `NavKey`.

### Add
In the app module's build file:
```kts
dependencies {
    implementation("com.dasasian:firebase-structured-logger-navigation3:1.7.0-rc.1")
}
```
Wrap the entry provider.
```kotlin
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.navigation3.runtime.NavKey
import androidx.navigation3.runtime.entryProvider
import androidx.navigation3.runtime.rememberNavBackStack
import androidx.navigation3.ui.NavDisplay
import com.dasasian.fsl.NavigationLabels
import com.dasasian.fsl.navigation3.fslScreens
import kotlinx.serialization.Serializable

@Serializable
data object Cart : NavKey

@Serializable
data class Product(val id: Int) : NavKey

@Composable
fun ShopNavigation() {
    val backStack = rememberNavBackStack(Cart)
    NavDisplay(
        backStack = backStack,
        onBack = { backStack.removeLastOrNull() },
        entryProvider = fslScreens(
            entryProvider<NavKey> {
                entry<Cart> { BasicText("Cart") }
                entry<Product> { BasicText("Product") }
            },
            adjust = { labels, key ->
                if (key is Product) labels.copy(screen = "Item", route = "/item/:id", path = "/item/${key.id}") else labels
            },
        ),
    )
}

val nameOfTheCart = NavigationLabels(screen = "Cart", route = "/cart", path = "/cart")
```

### Mistakes
- A value of a key that is an email, a name or a token → it is in the `path` label and the trail, so in the logs → take it out with `adjust`.
- A serializable key whose companion object has a name, such as `companion object Factory`, in a shortened build with `kotlinx-serialization-core` before 1.10 → R8 removes the way to its serializer: fsl names nothing and `rememberNavBackStack` crashes → 1.10.0 or later.
- A key that is not `@Serializable` and no `adjust` → its screen has no name → annotate it, or name it in `adjust`.

## Actions

### Gives
- `onClick = fslAction("tap_pay") { pay() }` adds the `action` step and then runs the code, so an error thrown there has the step in its trail. It is a composable and remembers its function.
- A control that hands over a value: `onCheckedChange = fslAction("save_card") { isOn -> save(isOn) }`. The value is not recorded.
- Outside a composable, call `FSL.bc.action` first.
- A navigation item needs no action: the marked screen it shows is a step.
- The last 3 action names tell two repeats of one error apart.

### Fits when
- `Button(`, `onClick =`, `onCheckedChange =`, `Switch(`, `Checkbox(`, `DropdownMenuItem(`, `.clickable`.

### Add
```kotlin
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import com.dasasian.fsl.fslAction

@Composable
fun CheckoutControls(savesCard: Boolean, saveCard: (Boolean) -> Unit, pay: () -> Unit) {
    Column {
        Switch(checked = savesCard, onCheckedChange = fslAction("save_card") { isOn -> saveCard(isOn) })
        Button(onClick = fslAction("tap_pay") { pay() }) {
            Text("Pay")
        }
    }
}
```

### Mistakes
- `onCheckedChange = fslAction("save_card") { save(it) }`, or `{ }` → a lambda that does not name its value is taken as a button's and does not compile → `{ isOn -> save(isOn) }`, or `{ _ -> }`.
- `FSL.bc.action(` inside the lambda given to `fslAction` → one press leaves two steps → remove the call.
- `fslAction(` on the `onValueChange` of a `TextField` or a `Slider` → they set their value many times and fill the trail → call `FSL.bc.action` when the person is done.
- `fslAction("open_${item.id}")` → an id in the trail → a fixed name.

## User and labels

### Gives
- `FSL.setUser(userId, labels)` puts `userId` and the extra labels on every entry until `FSL.clearUser()`, which also empties the trail.
- `FSL.setLabels(labels)` puts labels of the whole app on every entry from then on, before sign-in and after it. It adds to those set before; a key with `null` is removed. They last as long as the run.
- `labels` on any log call.
- Where two have the same name, the narrower wins: fsl's own, then the app's, then the user's, then the call's. A `null` value removes fsl's own.

### Fits when
- `addAuthStateListener`, `signIn`, `signOut()`, `currentUser`, `CredentialManager`.
- Log calls that repeat the same label.
- A value fixed for a device or a build and passed again and again: a store, a tenant, an environment.

### Add
Call `setUser` and `clearUser` where the sign-in state changes, and `setLabels` as soon as the app knows the value, at each start.
```kotlin
import com.dasasian.fsl.FSL

fun storeWasChosen(storeId: String) {
    FSL.setLabels(mapOf("storeId" to storeId))
}

fun userChanged(userId: String?) {
    if (userId != null) {
        FSL.setUser(userId, labels = mapOf("plan" to "team"))
    } else {
        FSL.clearUser()
    }
}

fun checkoutFailed(basketId: String, failure: Exception) {
    FSL.error("checkout failed", failure, labels = mapOf("basketId" to basketId))
}
```

### Mistakes
- `FSL.setUser(` on sign-in with no `FSL.clearUser()` on sign-out → the next person inherits the id and the trail → call it when the user is gone.
- An email, a name or a phone number as the user id or a label's value → labels are written to the logs as they are → an opaque id.
- A fact of the device given to `setUser` → entries before sign-in and after sign-out lack it → `FSL.setLabels(`.
- `FSL.setLabels(` only where the value is chosen → labels last as long as the run, so the next start lacks it → set it at each start from the saved value.
- `userId` passed in `labels` on log calls → `setUser` adds it → remove it.
- Treating `userId` as verified → the app reports it → the server's own entries carry the verified one.

## Feedback and attachments

### Gives
- `FSL.sendFeedback(text, labels, attachments)` writes a `NOTICE` entry with `labels.feedback="true"`, the screen and the user, and the trail under `GRANTED` consent. Sent whatever the consent and `minSeverity`, under no limit, and not to Error Reporting. With no connection it waits and is sent later.
- `FSL.currentPlaceLabels()` returns `screen`, `route`, `path` and `view` as they are now; passed as `labels`, they replace those of the form.
- `attachments` on every log call is `Map<String, ByteArray>`. The server stores each as `logAttachments/{logId}/{name}` in Cloud Storage and marks the entry `hasAttachments="true"`.
- `maxAttachmentBytes` of `configure` is the most that one entry's attachments hold together, 7,000,000 by default. They are taken in the order given; one that does not fit is left out, named in `labels.attachmentsFailed`, and the entry is sent.
- The server needs a bucket: named on the receiving handler, or `firebase-admin`'s default one.

### Fits when
- A "report a problem", "feedback" or "support" button, screen or dialog.
- `Intent.ACTION_SENDTO`, `mailto:`, shake to report (`SensorManager`).
- `PixelCopy`, `drawToBitmap(`, `rememberGraphicsLayer()`, `PickVisualMedia`, `Bitmap.compress(`.

### Add
Take the place where the form is opened, before the form is on screen.
```kotlin
import androidx.compose.foundation.layout.Column
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.TextField
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import com.dasasian.fsl.FSL
import com.dasasian.fsl.fslAction
import com.dasasian.fsl.fslScreen

@Composable
fun ReportAProblem(screenshot: ByteArray?) {
    var openedFrom by remember { mutableStateOf<Map<String, String?>?>(null) }
    var text by remember { mutableStateOf("") }
    Button(onClick = fslAction("open_report") { openedFrom = FSL.currentPlaceLabels() }) {
        Text("Report a problem")
    }
    openedFrom?.let { place ->
        Column(Modifier.fslScreen("Feedback")) {
            TextField(value = text, onValueChange = { text = it })
            Button(
                onClick = fslAction("send_report") {
                    val files = if (screenshot == null) emptyMap() else mapOf("screenshot.png" to screenshot)
                    FSL.sendFeedback(text, labels = place, attachments = files)
                    openedFrom = null
                },
            ) {
                Text("Send")
            }
        }
    }
}
```

### Mistakes
- `FSL.error(` or `FSL.info(` for what a person typed → feedback has its own severity and is under no limit or consent → `FSL.sendFeedback(`.
- `FSL.sendFeedback(` from a form with no place labels → every report says the form's screen → pass `FSL.currentPlaceLabels()`, taken when the form opens.
- `FSL.currentPlaceLabels()` called inside the form or on Send → it returns the form's own place → call it in the control that opens the form.
- UI that waits for a reference from `sendFeedback` → it returns nothing → show the thank-you at once.
- A `Bitmap`'s bytes turned into base64 text and then into an attachment → it is stored as its letters → pass the raw bytes.
- A large value, such as a file as text, in `context` or a label → the server shortens a line over 90 KB, and keeps the whole entry only where it has a bucket → an attachment.
- `maxAttachmentBytes` raised past what the server takes, counting the third that base64 adds (10 MB for a function) → `httpsLogFunction` is refused and sends the entry without its files, and a callable's entry is tried for 7 days and deleted, its message too → keep it under three quarters of the server's limit.

## Crash and freeze reports

### Gives
- `FSL.enableCrashReports()` sends what ends the app, at the next start: an error in Kotlin or Java that nothing caught, the app not responding, and a crash in native code.
- Each is an `ERROR` with the trail, screen, labels and release of the run it ended: `The app crashed` with `errorCategory="crash"`, or `The app froze`. A freeze the person waited out, or ended without "Close app", is not reported.
- For errors nothing catches it sets the process's uncaught exception handler, which calls the one set before, so another crash reporter keeps working.
- `attachments` is asked once for each report, off the main thread and never under `NOT_GRANTED`, for files to send with it. It gets the report as a `LogPayload` with the labels of the run that ended. A report waits a minute for it at most.

### Fits when
- `Thread.setDefaultUncaughtExceptionHandler`, `FirebaseCrashlytics`, `ApplicationExitInfo`, `!!`, `error(` and `check(` in code that runs for users.
- A log file of the app's own: `File(context.filesDir, "logs")`.

### Add
Call it at each start, after `FSL.configure`. An app with no log of its own writes `FSL.enableCrashReports()` alone. One that has a log names this run's file in a label and finds the file of the report by it.
```kotlin
import android.content.Context
import com.dasasian.fsl.FSL
import java.io.File

fun startCrashReports(context: Context) {
    val logs = File(context.filesDir, "logs")
    val logOfThisRun = "${System.currentTimeMillis()}.txt"
    FSL.setLabels(mapOf("logFile" to logOfThisRun))
    FSL.enableCrashReports(attachments = { report ->
        val log = report.labels["logFile"]?.let { File(logs, it) }
        if (log != null && log.isFile) mapOf("log.txt" to log.readBytes()) else emptyMap()
    })
}
```

### Mistakes
- A crash handler set after `enableCrashReports()` that does not call the one before → uncaught errors no longer reach fsl → keep `Thread.getDefaultUncaughtExceptionHandler()` and call it.
- A handler that ends the process (`exitProcess(`) before the one before it runs → the same → call the earlier one first.
- A report expected at once → it goes at the next start → open the app again.
- `FSL.enableCrashReports(` called after sign-in or on one screen only → a run that did not call it is not reported → call it at launch.
- The log file found by this run's name inside `attachments` → the report is of an earlier run, so the wrong log is sent → `report.labels["logFile"]`.

## Readable stacks

### Gives
- The Gradle plugin `com.dasasian.fsl`: when an app bundle of a build that R8 shortens is made, R8's mapping file is uploaded to the app's Cloud Storage bucket as `sourcemaps/<id>/<n>.map`, the id being the one R8 writes into each stack. The receiver of version 1.7.0 or later then writes file, line and original names.
- `fsl { bucket = "…" }` names the bucket, `prefix` another folder than `sourcemaps`. `FIREBASE_STORAGE_BUCKET` wins over `bucket`. A variant with a bucket of its own sets it on its task, a `FslMapTask`, whose `variantName` says which it is.
- Only a bundle uploads. An APK uploads with `FSL_UPLOAD_MAPS=on`; `off` stops a bundle's upload; another value stops the build. A build that R8 does not shorten has no map, and a debuggable build that R8 does not shorten has no task.
- No bundle comes out whose map was not uploaded: a missing bucket, a failed upload and a stack that would not name its build each stop the build.
- It uploads with `gcloud`: `FSL_GCLOUD`, else the one on the path or on that of the login shell. A key file named by `GOOGLE_APPLICATION_CREDENTIALS` is used and nothing else is. The role on the bucket is `roles/storage.objectUser`.
- It needs Android Gradle plugin 8.12 or later.

### Fits when
- `isMinifyEnabled = true` in an app with fsl and no `com.dasasian.fsl` plugin.
- `bundleRelease`, a CI workflow that uploads to Google Play.
- Entries whose stack lines hold `r8-map-id-`.

### Add
`mavenCentral()` is among `pluginManagement { repositories }` in the settings file. In the app module's build file:
```kts
plugins {
    id("com.android.application")
    id("com.dasasian.fsl") version "1.7.0-rc.1"
}

fsl { bucket = "my-app.firebasestorage.app" }
```
A flavour with a bucket of its own:
```kts
tasks.withType<com.dasasian.fsl.gradle.FslMapTask>().configureEach {
    if (variantName == "stagingRelease") bucket.set("my-staging.firebasestorage.app")
}
```

### Mistakes
- The plugin with Android Gradle plugin before 8.12 → R8 writes no id, and the bundle's build stops → update it.
- `-renamesourcefileattribute` together with `-keepattributes SourceFile` in the app's rules → stacks would not name their build, and the bundle's build stops → remove `-renamesourcefileattribute`.
- `FSL_UPLOAD_MAPS=off` set for the builds that are released → their stacks stay shortened → set it only where a build is not released.
- A bundle built in CI with no `gcloud` sign-in → the build stops → sign in, or name a key file in `GOOGLE_APPLICATION_CREDENTIALS`.
- An APK given to users with no `FSL_UPLOAD_MAPS=on` → its stacks stay shortened → set it for that build.
- Another bucket or prefix at the receiver than at the upload → the maps are not found → the same values at both ends.

## Timing traces

### Gives
- A `WARNING` when a named run or one of its steps passes its limit, one for a run at most. A step and a run are judged when they end, and once a second while they go. The message ends in `, still waiting` when what passed its limit has not finished. One in time sends nothing, and a run during which the app was in the background is not judged.
- `FSL.trace(name) { trace -> … }` with `trace.step(name) { … }` passes on the result and the error; both can suspend. `FSL.startTrace(name)` gives a `Trace`, ended by `trace.end()`; `trace.startStep(name)` gives a `TraceStep` with `end(failure)`, callable from any thread.
- `FSL.configureTraces(mapOf(name to TraceLimits(warnAfter, steps)))`, with `kotlin.time.Duration`s.
- A step that throws, or `end(failure)`, adds the step `<name> failed` to the trail; a cancelled coroutine adds nothing.
- Labels `trace`, `run`, `slow` (`trace` or `step`), `step`, and `context.timing`.

### Fits when
- `async {`, `awaitAll(`, `LaunchedEffect` loading a screen from several calls.
- `measureTime`, `System.currentTimeMillis()` or `SystemClock.elapsedRealtime()` subtraction.
- Callbacks that end work another function began, such as `addOnCompleteListener`.

### Add
Set the limits at launch, before the first run. `trace` and `step` are inline, so the app compiles for Java 17: `compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }`.
```kotlin
import com.dasasian.fsl.FSL
import com.dasasian.fsl.TraceLimits
import com.dasasian.fsl.TraceStep
import kotlin.time.Duration.Companion.seconds

fun setTraceLimits() {
    FSL.configureTraces(
        mapOf(
            "load_menu" to TraceLimits(warnAfter = 3.seconds, steps = mapOf("fetch" to 1.seconds)),
            "sync" to TraceLimits(steps = mapOf("upload" to 10.seconds)),
        ),
    )
}

suspend fun loadMenu(fetch: suspend () -> String): String =
    FSL.trace("load_menu") { trace ->
        trace.step("fetch") { fetch() }
    }

fun sync(upload: (onDone: (Throwable?) -> Unit) -> Unit) {
    val trace = FSL.startTrace("sync")
    val uploading: TraceStep = trace.startStep("upload")
    upload { failure ->
        uploading.end(failure)
        trace.end()
    }
}
```

### Mistakes
- `FSL.trace(` or `step(` in an app whose JVM target is below 17 → `Cannot inline bytecode built with JVM target 17` → set `compileOptions` to 17.
- A trace with no entry in `configureTraces(` → never reported → give it limits.
- `configureTraces(` after the first run started, or a second call with only the new names → limits are read when a run starts, and each call replaces them all → one call at launch.
- `startTrace(` with a path that returns without `end()` → reported as slow once its limit passes → end it on every path, or use `FSL.trace`.
- `uploading.end()` where the work failed → the trail has no `upload failed` → `uploading.end(failure)`.
- A step or run name built from a value → an id in the logs, and no limit matches → a fixed name.
- Traces used for percentiles → only slow runs are sent → a monitoring tool.

## Entries that wait, are refused or dropped

### Gives
- An entry is on disk before the log call returns and is removed when its send has succeeded, so one written offline or just before the app is killed goes later. At most 50 entries, 50 MB and 7 days, in a folder left out of backups. A process other than the main one has its own.
- Waiting entries go after `configure`, when the connection comes back, each minute while the app is in front, and when it goes to the background. After each failure an entry waits longer: 1, 2, 4, 8, 16, 32 minutes, then an hour. fsl adds no background job.
- One sent late has `labels.sentLate="true"` and its own `timestamp`. `labels.clientEntryId` is the same on every attempt, so an entry that arrived twice can be told.
- A `logFunction` throws `FSL.EntryRefused(answer)` for an entry the server will never take: it is dropped at once. With `tooLarge = true` it goes once more without its files. It holds `.answer` and `.tooLarge`. `FSL.httpsLogFunction` throws it for 400 and 413, and a callable's `INVALID_ARGUMENT` counts as one.
- After the next send that succeeds, one `WARNING`, `fsl dropped 3 entries`, with `jsonPayload.droppedEntries` (`refused`, `expired`, `noRoom`) and `jsonPayload.lastAnswer`.

### Fits when
- A `logFunction` of the app's own: `HttpURLConnection`, `OkHttpClient` or a gRPC call inside it.
- An offline queue or a retry of log sends in the app's own code.
- `WorkManager` used to send logs later.

### Add
`FSL.httpsLogFunction` does this by itself. A function of the app's own says which answers are final.
```kotlin
import android.content.Context
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.LogPayload
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

suspend fun sendToTheLogServer(payload: LogPayload) = withContext(Dispatchers.IO) {
    val connection = URL("https://api.example.com/fsl-client-logs").openConnection() as HttpURLConnection
    connection.connectTimeout = 60_000
    connection.readTimeout = 60_000
    connection.doOutput = true
    connection.setRequestProperty("Content-Type", "application/json")
    connection.outputStream.use { it.write(payload.toJson().encodeToByteArray()) }
    val status = connection.responseCode
    connection.disconnect()
    if (status == 422) throw FSL.EntryRefused("422")
    if (status == 413) throw FSL.EntryRefused("413", tooLarge = true)
    if (status !in 200..299) throw IOException("the log server answered $status")
}

fun setUpLoggingToTheLogServer(context: Context) {
    FSL.configure(context, "my-app", "1.0+1", Consent.PENDING, logFunction = ::sendToTheLogServer)
}
```

### Mistakes
- `throw FSL.EntryRefused(` for a 401, 403, 404, 5xx or a network error → the entry is lost, though a new sign-in, a deploy or a connection would have delivered it → throw any other error.
- `FSL.EntryRefused(` with the response body or an error's message → it is written to the logs → a status or a short code.
- A queue or a retry of the app's own around `logFunction` → fsl keeps the entry and tries again, so it arrives twice → send once and throw.
- A `logFunction` that waits with no time limit → entries are sent one at a time and the rest wait behind it → give the request a timeout.
- Blocking network code in a `logFunction` with no `withContext(Dispatchers.IO)` → it holds one of the few threads of the dispatcher it runs on → `withContext`.

## Testing what an app logs

### Gives
- `-testing`: `captureEntries()` returns a `Capture`: `.logFunction` for `configure`, `.entries` with what was sent after the floor, the limits and the consent, `.clear()`, and `.settled()`, a `suspend` function that returns when the sends already started are done.
- `resetSession()` empties the trail, the counts and the waiting entries and forgets every screen and view. The setup, the consent, the user and the app's labels stay.
- A `LogPayload` can be read: `.message`, `.severity`, `.labels`, `.context`, `.attachments`, `.timestamp`, `.breadcrumbs` and `.error`.
- `LogPayload.Breadcrumb` has `.timestamp`, `.name`, `.data` and `.type`, a `LogPayload.Breadcrumb.Kind`: `NAV`, `ACTION`, `STATE` or `ERROR`.
- `LogPayload.ErrorPayload` has `.message`, `.stack`, `.name`, `.cause` and `.nativeStack`.
- A test with no Android `Context`, a plain JVM unit test, cannot call `configure`: its log calls fail nothing and `entries` stays empty. A test under Robolectric, or on a device or emulator, has a `Context` and sees the entries.

### Fits when
- Files under `src/test` or `src/androidTest` in an app that imports `com.dasasian.fsl`.
- `RobolectricTestRunner`, `AndroidJUnit4`, a hand-written fake `logFunction` in a test.

### Add
In the app module's build file:
```kts
dependencies {
    testImplementation("com.dasasian:firebase-structured-logger-testing:1.7.0-rc.1")
    testImplementation("org.robolectric:robolectric:4.18.1")
    testImplementation("androidx.test:core:1.7.0")
    testImplementation("junit:junit:4.13.2")
}
```
A unit test under Robolectric. `application = Application::class` keeps the app's own `Application`, and its `configure`, out of the test.
```kotlin
import android.app.Application
import androidx.test.core.app.ApplicationProvider
import com.dasasian.fsl.Consent
import com.dasasian.fsl.FSL
import com.dasasian.fsl.testing.captureEntries
import com.dasasian.fsl.testing.resetSession
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [36])
class PaymentLoggingTest {
    private class CardDeclined : Exception()

    @Test
    fun aFailedPaymentIsLoggedWithTheStepBeforeIt() = runBlocking {
        val capture = captureEntries()
        val context = ApplicationProvider.getApplicationContext<Application>()
        FSL.configure(context, "test", "test", Consent.GRANTED, logFunction = capture.logFunction)
        resetSession()

        FSL.bc.action("tap_pay")
        FSL.error("payment failed", CardDeclined())
        capture.settled()

        val entry = capture.entries.last { it.message == "payment failed" }
        assertEquals("PaymentLoggingTest.CardDeclined", entry.error?.name)
        assertEquals("tap_pay", entry.breadcrumbs?.last()?.name)
    }
}
```

### Mistakes
- `captureEntries()` in a plain JVM unit test → there is no `Context` to configure fsl with, so nothing is captured → Robolectric, or `src/androidTest`.
- `capture.entries` read with no `capture.settled()` → a log call returns before its entry is sent → wait first.
- `capture.entries[0]` or `entries.last()` alone → fsl sends entries of its own → find the entry by its message.
- No `resetSession()` in a test → the trail and the repeat counts carry over from the last test → call it after `configure`.
- `implementation(` for `-testing` → it ships in the app → `testImplementation` or `androidTestImplementation`.
- Robolectric 4.16 on JDK 27 → `Unsupported class file major version` → 4.18.1 or later.
