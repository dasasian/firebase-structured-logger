# The shared cases

Each `.json` file here is one session of an app: what happened, when, and every entry that
must be sent. Every fsl client has a runner that plays all of them through its real logger.
Why they exist is in the root `CLAUDE.md`, "The shared cases".

The web runner is `typescript/tests/payloadCases.ts`, and the Android runner
`kotlin/firebase-structured-logger/src/test/kotlin/com/dasasian/fsl/SharedCaseTest.kt`.

## A case

```json
{
  "promise": "One sentence saying what must hold.",
  "setup": {"appId": "example-app", "releaseId": "1.0.0"},
  "steps": [
    {"atSeconds": 1, "do": "action", "name": "place-order"},
    {"atSeconds": 2, "do": "error", "type": "PaymentError", "message": "Card declined"},
    {"atSeconds": 3, "do": "feedback", "text": "It did not work"}
  ],
  "entries": [
    {
      "severity": "ERROR",
      "message": "Card declined",
      "labels": {"appId": "example-app", "releaseId": "1.0.0", "errorType": "PaymentError", "repeatKey": "declined"},
      "breadcrumbs": [{"type": "action", "name": "place-order", "atSeconds": 1}],
      "carriesError": true
    },
    {
      "severity": "NOTICE",
      "message": "It did not work",
      "labels": {"appId": "example-app", "releaseId": "1.0.0", "feedback": "true"},
      "breadcrumbs": [
        {"type": "action", "name": "place-order", "atSeconds": 1},
        {"type": "error", "name": "PaymentError", "atSeconds": 2}
      ]
    }
  ]
}
```

All four top fields are required, and there are no others.

## What a runner does

**Every case starts from nothing**: no stored entries or counts, an empty trail, no user, no
screen, no view. The app is in front, and it has a connection.

**Set up the logger** with `appId` and `releaseId`, a log function the runner controls, views
turned on where that is a choice, and the severity floor at `WARNING`, fsl's default in a
released app. Set nothing else. Every limit a case depends on is fsl's default, so a client
needs no way to change one, and the defaults are held to be the same everywhere:

| Limit | Default |
|---|---|
| age of a step in the trail | under 5 minutes |
| full copies of one error before it is counted | 3 |
| actions since the last screen that tell two errors apart | 3 |
| a count of repeats is sent | 60 minutes after the first counted one, or when the app goes to the background |
| entries that can go at once | 50, the last 10 only for errors |
| one more entry can go | every 60 seconds |
| an entry that failed is not tried again for | 1, 2, 4, 8, 16 and 32 minutes, then 60; none after a start or when the connection is back |
| waiting entries that are due go | at the next start, when the connection comes back, and once a minute |

**Control the clock.** `atSeconds` counts from the start of the session, when the logger is
set up. Steps are in time order. Before a step, move the clock to its time and let every
timer due on the way run, one second at a time, and every send they start finish. Steps with
the same time run in order with no time between them. After each step, let the sends it
started finish. The case is over after the last step: nothing later is run.

**Check the whole file before playing it.** An unknown step, or an unknown field anywhere
(labels and a breadcrumb's `data` are compared, not listed), fails the case. A folder with no
case fails the run. A runner never skips a case.

## Steps

Every step has `atSeconds` and `do`. A field marked `?` can be left out.

| `do` | Fields | What happens | Web call |
|---|---|---|---|
| `screen` | `name`, `route?`, `ids?` | The person is now on this screen. `path` is `route` with each `:key` replaced by `ids.key`. With no `route` there is no `path`. | `navigatedTo` |
| `openView` | `name` | A view opens on top of the screen, inside any already open. | adds a `data-fsl-view` element |
| `closeView` | `name` | The newest open view of this name closes. | removes it |
| `action` | `name` | The person did something the app marked. | `bc.action` |
| `setUser` | `id`, `labels?` | | `setUser` |
| `clearUser` | | | `clearUser` |
| `setLabels` | `labels` | The app sets labels of the whole app. A value of `null` removes that label. | `setLabels` |
| `error` | `type`, `message`, `labels?`, `times?` | The app logs an error of this type. | `logger.error` |
| `warning` | `message`, `labels?`, `times?` | | `logger.warning` |
| `feedback` | `text`, `labels?`, `placeLabels?`, `files?`, `times?` | Feedback is sent. `placeLabels` names labels taken earlier; they are passed as labels, and `labels` win over them. `files` names attachments, each a few bytes. | `sendFeedback` |
| `takePlaceLabels` | `as` | Keep the labels of the current place under this name. | `currentPlaceLabels` |
| `step` | `name`, `outcome`, `startStep?` | A trace with no limits runs one step. `outcome` is `succeeds`, `fails`, or `cancelled` (the platform's own cancellation error). The error must reach the caller unchanged. With `"startStep": true` the step is begun with `startStep` and ended with `end`, which is given the error. | `trace`, `step`, `startStep` |
| `offline`, `online` | | The device loses or finds a connection, as the system reports it. | browser events |
| `background`, `foreground` | | The app goes out of sight or comes back. | `visibilitychange` |
| `sends` | `work`, `refusal?` | From now on the log function accepts (`true`) or fails (`false`). It accepts at the start. `refusal` `entry` makes it throw `EntryRefused` with the answer `400` for every entry; `files` makes it throw `EntryRefused` with `tooLarge` and the answer `413` for each entry that carries attachments, and `work` holds for the others. A `sends` step with no `refusal` ends it. | the runner's `logFunction` |
| `restart` | `releaseId?` | The app is closed and started again, as this release if one is given. What was saved to disk stays; everything in memory goes. The log function goes on as it was. | a new process with the same `localStorage` |
| `wait` | | Only time passes. | |

`times` is how often the step happens, one after the other at the same moment.

For `error`, `type` is what becomes the `errorType` label, and `message` is the entry's
`message`. A client whose error call takes a sentence and an error passes `message` as the
sentence and an error of that type.

## Entries

`entries` holds every entry the log function accepted, in the order it accepted them. One
more, one fewer or another order is a failure.

| Field | Compared with |
|---|---|
| `severity`, `message` | the entry's own. |
| `labels` | all of the entry's labels, see below. A label that is not listed must not be there; one with no value is not there. |
| `breadcrumbs?` | `jsonPayload.breadcrumbs`, all of them, in order. Each has `type`, `name`, `atSeconds` (its `timestamp`, counted from the start of the session) and `data?`. Left out: the entry has none. |
| `carriesError?` | whether there is a `jsonPayload.error`. What is inside differs by platform and is not compared. Left out: `false`. |
| `timeSeconds?` | the entry's `timestamp`, counted from the start of the session. Left out: the entry has no `timestamp`. |
| `repeat?` | `jsonPayload.context.repeat`: `count`, and `firstSeen` and `lastSeen` in seconds from the start. Left out: the entry has no `context`. |
| `refusedFirst?` | whether the log function failed for this entry before it accepted it, with the same `clientEntryId`. Left out: `false`. |
| `report?` | `jsonPayload.droppedEntries`, the counts `refused`, `expired` and `noRoom`, and `lastAnswer?`, which is `jsonPayload.lastAnswer` and is not compared when left out. Left out: the entry reports nothing. |
| `times?` | this many entries in a row, the same in all but their ids. |

A payload field or a `jsonPayload` field that is none of these is a failure.

**Times** are never compared as written by the client. The labels `firstSeen` and `lastSeen`,
and the fields above, hold seconds from the start of the session, as numbers. The sent value
must be an ISO 8601 time in UTC (a breadcrumb's is milliseconds since 1970).

**Ids** are never compared by value. In the labels `repeatKey` and `repeatOf` a case holds a
name of its own choosing: the same name means the same id, and two names mean two ids, within
one case. `clientEntryId` is not listed: every entry must have one, unlike that of any other
accepted entry.

**A failed send** is not an entry. How often a client tries again is not compared. But an
entry that failed and was never accepted by the end of the case is a failure, unless the log
function threw `EntryRefused` for it. One that is sent again after that, and accepted, is an
entry, and so one too many.

**Platform labels** are ignored, and a case never lists them: `platform`, `browser`,
`routeSource`, `deviceModel`, `deviceKind`, `osVersion`. Any other label that a case does not
list is a failure.

## Changing a case

A case goes in when the web client passes it, or with the change that makes it pass. Before
it goes in, break the behaviour it promises and see it fail.
