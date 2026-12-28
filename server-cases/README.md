# The server cases

Each `.json` file here is what happened on a server and every log line it must write. Every fsl
server logger has a runner that plays all of them through its public API. `payload-cases/` does the
same for the clients: what an app sends. This folder is what a server writes.

The Node runner is `typescript/tests/serverCases.ts`, the Go runner `go/cases_test.go`. Each plays
this folder and `receiver/`, the cases of the receiver of the apps' entries.

## A case

```json
{
  "promise": "One sentence saying what must hold.",
  "setup": {"appId": "example-app", "minSeverity": "INFO", "project": "example-project"},
  "steps": [
    {"do": "request", "as": "a", "functionName": "orders", "userId": "u1"},
    {"do": "info", "in": "a", "message": "Order placed"},
    {"do": "refuses", "in": "a", "code": "not-found", "status": 404, "message": "No such order"}
  ],
  "lines": [
    {"severity": "INFO", "message": "Order placed", "labels": {"functionName": "orders", "userId": "u1"}},
    {
      "severity": "WARNING",
      "message": "No such order",
      "labels": {"functionName": "orders", "userId": "u1"},
      "context": {"code": "not-found", "status": 404}
    }
  ]
}
```

The four top fields above are required, and `files` and `stored` are the only others. In `setup` only `appId` is required.
Without `minSeverity` the logger's own default holds, which is `WARNING` on a live server.

`setup.labels` holds the labels of the whole server, as `initLogger` takes them.

`setup.traces` holds the limits of the traces, by name, in milliseconds:
`{"place_order": {"warnAfterMs": 2000, "steps": {"charge_card": 1000}}}`. Without it there is no limit.

## Steps

They happen one after the other. Requests can be open at the same time, and `in` says which one a
step happens in. Without `in`, it happens outside every request.

| `do` | Fields | What happens |
|---|---|---|
| `request` | `as`, `in?`, `functionName`, `userId?`, `labels?`, `headers?`, `web?` | A call arrives and its handler starts. With `in`, the handler of that request makes the call. With `"web": true` it is a web request, `(req, res, next)` in Node: its trace is read from its headers, and `refuses` is the web framework's error that says it is a refusal. |
| `debug`, `info`, `warning` | `in?`, `message`, `labels?`, `context?` | The app logs a line. |
| `error` | `in?`, `type`, `message`, `cause?`, `labels?`, `context?` | The app logs an error of this type. |
| `returns` | `in` | The handler ends well. |
| `refuses` | `in`, `code`, `status`, `message` | The handler ends with the platform's error for a refused call. |
| `fails` | `in`, `type`, `message` | The handler ends with an error of this type. |
| `failsWithLoggedError` | `in` | The handler ends with the error it logged last. |
| `failsWithInnerError` | `in` | The handler ends with the error that ended the last request made inside it. |

An error that ends a handler must reach the caller unchanged. Every request must end, one made inside
another before that one.

A message can be `{"repeat": "x", "times": 9, "then": "…"}` in place of a text.

## A trace's steps

| `do` | Fields | What happens |
|---|---|---|
| `trace` | `in?`, `as`, `name` | A run of the trace `name` starts. |
| `step` | `in?`, `trace`, `name`, `takes`, `type?`, `message?`, `goesOn?`, `startStep?` | A step of the run `trace` takes `takes` milliseconds or more. With `type` and `message` it fails with that error. With `"goesOn": true` the next step happens while this one still runs; it has finished before the lines are compared. With `"startStep": true` it is begun with `startStep` and ended with `end`, and has no `type`: a server's `end` takes no error. |
| `wait` | `in?`, `ms` | `ms` milliseconds or more pass, in no step. |
| `end` | `in?`, `trace` | The run ends. A later `step` of it still happens. |

A step must give its caller its own result, or its own error, unchanged. Every run must end. `takes`
and `ms` are waits that really happen, so a case keeps them short, and far from its limits.

## A receiver's steps

Each is one HTTP request to the log receiver, over a socket, and the next step starts when it is
answered.

| `do` | Fields | What happens |
|---|---|---|
| `receive` | `entry` or `body`, `headers?`, `authorized?`, `answer` | A `POST` of `entry` as JSON, or of the text `body`. It has no `Content-Type` unless `headers` gives one. |
| `preflight` | `asks`, `authorized?`, `answer` | An `OPTIONS` that asks to send the headers in `asks`. The answer must allow every one. |

`answer` is the status. With `"authorized": false` the receiver's check says no; without it, yes.
An object `{"repeat": "x", "times": 9}` anywhere in `entry`, or in a line's `fields` or a file's,
stands for the text.

## Files

A case with `files`, also an empty list, gives the receiver a bucket; a case without it has none.
`stored` is what that bucket holds before the first step, each object's name and its JSON, such as the maps of
an iOS build: `{"sourcemaps/<UUID>/0.map": {"version": 3, "x_fsl": 1, …}}`, or the pieces of an Android
build's R8 map, `{"sourcemaps/<id>/97.map": {"x_fsl": 1, "classes": …, "files": …}}`, those of
`go/testdata/r8maps/`; an Android case leaves the empty pieces out unless a line needs one. These are not
among `files`.
`setup.saves` is `"fail"` when every save must fail. A save takes a moment, and `files` lists every
object that was saved by the time of the answers, not one saved after: a receiver answers once its
files are saved. They are under `logAttachments/<logId>/<name>`:

| Field | Meaning |
|---|---|
| `line` | The number of the line, from 1, whose `logId` is in the object's name. |
| `name` | The file's name. |
| `text?` | What it holds. |
| `fields?` | Where it holds JSON, fields of it that must be equal. |

## Lines

`lines` holds every line written, in order. One more, one fewer or another order is a failure.

| Field | Compared with |
|---|---|
| `severity`, `message` | the line's own |
| `labels` | `logging.googleapis.com/labels`, all of them |
| `context?` | `context`, whole. Left out: the line has none. |
| `error?` | `error.message`, and `error.cause` when named. Left out: the line has no `error`. |
| `error.stack?`, `error.nativeStack?` | Compared when named. `stack` is the line's `stack_trace` where it has one. |
| `error.readableStack?` | Whole. Left out: the line has none. |
| `trace?` | `logging.googleapis.com/trace`. Left out: the line has none. |
| `reportedAs?` | `serviceContext`; the line must also have a `stack_trace`. Left out: it has neither. |
| `fields?` | Every other field of the line, whole. Left out: the line has no other. |

A field of a line that is none of these is a failure. So is a line of 102,400 bytes or more, where
Cloud Run cuts it.

**`logId`** is not listed. Every line must have one, unlike that of any other.

**The line of a slow run** has a `context.timing`. Its `elapsedMs` and each of its `steps` are measured,
so a case states a range: `{"atLeast": 100, "under": 2000}` is a whole number from 100 up to, and not,
2000. The names in `steps` are compared as the rest is. Its label `run` is not listed: every such line
must have one, unlike that of any other.

**`errorType`** is compared after its last dot, because a language can write the package in front:
`shop.PaymentError` is `PaymentError`. The one of a refused call is the platform's own; it must be
there, and is not listed.

`error.name` differs by platform and is not compared. fsl's own notices to the developer start with
`[fsl]` and are not lines.

## Changing a case

**`labels.ignoredFields`** lists its names in the order of their characters, so two languages
write the same text. A case that leaves a part out says it in `fields.ignoredFields` too.

A case goes in when the Node logger passes it, or with the change that makes it pass. Before it
goes in, break the behaviour it promises and see it fail.
