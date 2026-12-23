# The Go server logger

What `/functions` is on Node, for a server written in Go. The rules for every language are in the
root `CLAUDE.md`, "One product in several languages". This file holds what is different in Go.

It is the design, written before the code.

## What comes first, and what waits

| First: a server's own lines | Later: receiving the apps' entries |
|---|---|
| `InitLogger`, `LogError`, `LogWarn`, `LogInfo`, `LogDebug` | the client log receiver |
| `WithLogging`, `WithRequestTrace` | readable browser stacks, from source maps |
| the severity floor, the size limit, the trace, Error Reporting | attachments and the saved copy of a shortened line |
| the local log file | traces with limits (`trace`, `startTrace`) |

There is no release tag until both halves are there, because one version number says that every
language does the same. Until then an app names a commit.

## The module

`github.com/dasasian/firebase-structured-logger/go`, package `fsl`. Go finds a module in a folder
only by a tag with the folder's name in front, so a release has a second tag, `go/v1.8.0`, on the
same commit as `v1.8.0`.

**The standard library only.** No Firebase, no Google Cloud client: a line is JSON on stdout or
stderr, which Cloud Run collects. The receiver will need Storage, and gets it through an
interface that the app fills.

## A request's labels travel in the context

Node finds the request's logger without being given it. Go has no such store: what belongs to a
request is passed as `ctx`. So every call takes it first.

```go
err := fsl.WithLogging(ctx, fsl.Call{FunctionName: "team", UserID: uid}, func(ctx context.Context) error {
    fsl.LogWarn(ctx, "Invite not found", fsl.Labels{"inviteId": id})
    return invite(ctx)
})
```

A call with a `ctx` from outside any request writes a line with no request labels. The labels
cannot reach another request, because each has its own `ctx`.

`WithLogging` knows no web framework. An app puts it in the one place its calls pass through,
such as an interceptor of its RPC library. `WithRequestTrace` wraps an `http.Handler` and puts the
trace of the request's headers in the `ctx`; without it the lines are written and do not group.

A label with an empty value is not written. Go cannot tell a value that was never set from an
empty one, and Node leaves out a label that was never set.

**A call takes only what it needs, as on Node.** After the message or the error come `fsl.Labels` and
`fsl.Context`, each left out when there is none, and later `fsl.Attachments`. Go has no optional
arguments, so these are the types of one last, repeatable parameter; anything else there does not
compile. With a fixed place for each, most calls would end in `nil, nil`, and attachments would break
every call already written.

## An error that a call returns

As on Node, `WithLogging` logs what the call returns and passes on the same value.

| The call returns | The line |
|---|---|
| an error, or a refusal with status 500 or more | `ERROR`, with a stack |
| a refusal with a status under 500 | `WARNING`, with `code` and `status`, no stack |
| an error already logged in this request | none |
| `context canceled`, and the request's own `ctx` was cancelled | `WARNING`, `code` `cancelled`, `status` 499, no stack |
| nothing | none |

Go has no common type for a refusal, so `fsl.Call` takes `RefusalOf func(error) (code string,
status int, ok bool)`. With none, every returned error is an `ERROR`. The code is written as the
app gives it: an app that moves from Node gives the codes it had (`permission-denied`), and its
searches go on working.

**A request that the caller gave up is not a fault of the server.** Go cancels its `ctx`, and the
call ends with `context canceled`. Node stops nothing, so it has no such case. It is a `WARNING`: a
slow page that people leave shows in the log, and nothing reaches Error Reporting. `RefusalOf` is
asked first, so an app can say otherwise. A deadline that passed is an `ERROR`: that is the server
being slow.

**An error is already logged in two cases: it is, or wraps, an error that was given to `LogError` or
was written by an inner `WithLogging`; or it is itself something that error wraps.** On Node it is the
same object. In Go an error is usually wrapped on its way out, or wrapped at the log call and returned
bare, and neither may make a second line. Two errors that only wrap the same cause are two failures: a
cache call and a payment call that both end in `context.DeadlineExceeded` are two lines. So one failure
wrapped in two different ways is two lines as well: a line too many is better than a lost error. For
`errors.Join`, every branch must have been logged, or a logged cache error would hide a payment error
returned with it. The error values themselves are compared, never with `errors.Is`, because a type can
define its own `Is` and two different failures would match. A bare `io.EOF`, logged for one file and
returned for another in one request, is one line.

A nested `WithLogging` shares that memory, and its labels replace the outer ones, as on Node.

**A panic** is an `ERROR` with the panic's text, the `errorType` of the value when it is an error, and
the frames from the one that panicked. It then goes on, unchanged, and an outer `WithLogging` does not
write it again. `http.ErrAbortHandler` is Go's way to end an answer on purpose and writes nothing. A
goroutine that the handler starts is not covered: Go lets nobody else catch its panic.

A nil error given to `LogError` is a line with the message `<nil>`. An error whose own text panics, as
a nil pointer of an error type does, is a line that says so. Logging never brings a server down.

## In a server

`WithLogging` takes a function that returns an error. A `net/http` handler returns none, so an app
wraps handlers that do, and an RPC interceptor calls the next handler inside it. The doc comments show
both. `WithRequestTrace` is for `net/http`; an interceptor that has only the headers calls
`WithTraceHeaders`.

## errorType

The type of the error, with its package: `fs.PathError`, `connect.Error`. Many packages call their
type `Error`, so the name alone says nothing.

An error made with `errors.New` or `fmt.Errorf` has no type of its own. fsl looks through what it
wraps and takes the first type that is not one of these. With none it is `error`, as it is
`Error` on Node, and the message tells two of them apart. `*` is left out. For a joined error it is that of the first branch that
has one. A refusal has it too. An app names one with the label `errorType`, which wins, as every label of a call does.

## The stack is where the error was logged

A Go error does not carry a stack, so fsl takes it at `LogError`, or where the call returned. It
starts at the caller's line and not inside fsl: Error Reporting groups by the top lines, and with
fsl's own on top every error would be one group.

An error returned to `WithLogging` has no useful line left, since every call returned through the
same place. The message and `errorType` are then the evidence.

**`stack_trace` is the message, then what `runtime.Stack` gives:** the line `goroutine N [running]:`
and the frames. It was tried against Error Reporting. Two errors with different messages in one
function are two groups, and an error stays in its group when its line moves. So `order not found`
and `card declined`, both made with `errors.New` and both of type `error`, stay apart, returned to
`WithLogging` or logged. Written as a web stack, the two were one group.

## The line

The same line as on Node, so `fsl logs` needs no change: `severity`, `message`, the labels under
`logging.googleapis.com/labels`, the trace, `stack_trace` and `serviceContext` for an `ERROR`,
`error` and `context`. Under 90 KiB, shortened in Node's order; until attachments are there, no full
copy is saved, and fsl's warning says so once.

One line is one write under a lock, so two requests never mix theirs. `WARNING` and above go to
stderr, the rest to stdout. Nothing is held back, so a line is out before a process ends.

The project for the trace comes from the environment or, on Cloud Run, once from Google's metadata
server, as on Node.

**The floor is `WARNING`**, Node's default on a live server. `MinSeverity` in `InitLogger` changes it.

`error` holds `message`, `name`, which is `errorType`, and `cause`, the text of the error it wraps.
`logId` is a ULID, written with the standard library.

**A value that JSON cannot hold never costs the line.** `NaN`, a channel or a cycle in `fsl.Context`
becomes a short text that says what it was. An error there becomes its message: Go would write `{}`.

**Before `InitLogger`** a line is written without `appId` and `serviceContext`, as on Node, and a second
call replaces the settings. The project is looked up in `GCLOUD_PROJECT`, then
`GOOGLE_CLOUD_PROJECT`, then, only on Cloud Run and for a second at most, on the metadata server,
without holding up the start.

## The local log file

With `LogLocalDir` set, a server in development writes the file `fsl logs --local` reads, in Node's
shape, limits and rotation. It is written when `K_SERVICE` is not set and the process is not a test,
which `testing.Testing()` knows. Go has no `NODE_ENV`, so on a live server outside Google Cloud an app
leaves `LogLocalDir` empty.

## Every public name

These compile together, with a `net/http` server and an interceptor that use them. A name that is not
here is not public, and a test pins the list.

```go
type Config struct { AppID string; MinSeverity Severity; LogLocalDir string }
type Severity string   // SeverityError, SeverityWarning, SeverityInfo, SeverityDebug
type Labels map[string]string
type Context map[string]any
type Extra interface{ … }   // Labels or Context, and later Attachments
type Call struct {
    FunctionName, UserID string
    Labels    Labels
    RefusalOf func(error) (code string, status int, ok bool)
}

func InitLogger(Config)
func LogError(ctx context.Context, err error, extras ...Extra)
func LogWarn(ctx context.Context, message string, extras ...Extra)
func LogInfo(ctx context.Context, message string, extras ...Extra)
func LogDebug(ctx context.Context, message string, extras ...Extra)
func WithLogging(ctx context.Context, call Call, handler func(context.Context) error) error
func WithRequestTrace(next http.Handler) http.Handler
func WithTraceHeaders(ctx context.Context, headers http.Header) context.Context
```

`Call` and not `Request`, which every Go server already uses for `http.Request`. Two `Labels` in one
call are joined, and the later wins.

## Not log/slog

Go's own `log/slog` is a common choice, and Google's sample wraps it. It has no place for labels
apart from other fields, and no rule for a refusal, an error's type or Error Reporting. So fsl's
calls are the ones to use, with the web's names. A line another library writes with `slog` is
collected by Cloud Run without the request's labels. A handler that gives it those can be added
when an app needs one.

## Tests

`go test ./...` needs no cloud. It plays the server cases (`server-cases/`), the same files the Node
logger passes, through the public API and reads what was written.
