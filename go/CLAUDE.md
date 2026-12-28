# The Go server logger

What `/functions` is on Node, for a server written in Go. The rules for every language are in the
root `CLAUDE.md`, "One product in several languages". This file holds what is different in Go.

## Two halves

| First, built: a server's own lines | Second: receiving the apps' entries |
|---|---|
| `InitLogger`, `LogError`, `LogWarn`, `LogInfo`, `LogDebug` | the client log receiver |
| `WithLogging`, `WithRequestTrace` | readable browser stacks, from source maps |
| the severity floor, the size limit, the trace, Error Reporting | attachments and the saved copy of a shortened line |
| the local log file, traces with limits | |

Both are there from 1.6, because one version number says that every language does the same.

## The module

`github.com/dasasian/firebase-structured-logger/go`, package `fsl`. Go finds a module in a folder
only by a tag with the folder's name in front, so a release has a second tag, `go/v1.8.0`, on the
same commit as `v1.8.0`.

**Two packages from outside, and no Google Cloud client.** A line is JSON on stdout or stderr, which
Cloud Run collects, and needs nothing. Storage needs a sign-in, and that is Google's
`golang.org/x/oauth2/google`: fsl never holds a token, and asks for one that is good for Storage
only. Google's Storage library was measured and left out: a bare server grows from 8 MB to 52 MB with
it, and to 47 MB when it is never called, because what a package sets up when it loads stays in the
program. With the sign-in alone it is 11 MB. Source maps are read with `go-sourcemap/sourcemap`, which
Elastic's APM server and Grafana Alloy use for the same work.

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

**What belongs to the whole server is `Labels` in `Config`**, Node's `labels` of `initLogger`: on every line the
server writes of its own, also outside a request, and on none that an app sent. `InitLogger` takes a copy. The
rule for which label wins is in the root `CLAUDE.md`, "A label belongs to the app, a person, a request or one
entry". An empty value of a narrower one does not remove it.

**A call takes only what it needs, as on Node.** After the message or the error come `fsl.Labels` and
`fsl.Context`, each left out when there is none, and `fsl.Attachments`. Go has no optional
arguments, so these are the types of one last, repeatable parameter; anything else there does not
compile. With a fixed place for each, most calls would end in `nil, nil`.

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
`error` and `context`. Under 90 KiB, shortened in Node's order, with the full line saved as
`fsl-overflow.json` where a bucket is named; without one, fsl's warning says so once.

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

## Slow work

As on Node, a trace says which step of a slow request was slow, and a run within its limits writes
nothing. The rules are in the root `CLAUDE.md`, "Traces report misbehaviour, nothing else".

```go
err := fsl.WithTrace(ctx, "place_order", func(trace *fsl.Trace) error {
    return trace.Step("charge_card", func() error { return charge(ctx) })
})
```

With a limit of 1 second on `charge_card`, a charge of 3 seconds is one `WARNING`, Node's line with
Node's message, labels and `timing`, and the labels of the request in `ctx`.

It is judged when a step ends and when the trace ends, by no timer, and one run writes one line at
most. The error or the panic of a step goes on unchanged, and its time is judged all the same.
`WithTrace` ends the trace however its function ends. A run started with `StartTrace` is ended by the
app, with `defer trace.End()`. A step after the end runs and is not timed.

A step that begins in one function and ends in another is `step := trace.StartStep("charge_card")` and
`step.End()`, which takes no error, as on Node.

Steps can run in goroutines beside each other, so a `Trace` is safe for that. As on Node, a run keeps
a step by its name: of two with one name at once, or one inside the other, only the one that ends first
is timed, from the later start, so a slow one can go unjudged. Such steps need names of their own. Also
as on Node, a step that started before the end and ends after it is still judged, by its own limit only.

`WithTrace` and not `Trace`, Node's name: in Go a type and a function cannot share one, and the type is
what an app passes on. The limits are `Traces` in `Config`, because a Go server has one call that sets
it up. They are durations and not numbers of milliseconds; the line has milliseconds, as on Node. A
limit of zero or less is no limit: it is what a field left out holds. Node reports every run with
`warnAfterMs: 0`.

## Receiving what the apps send

`NewHTTPLogHandler` is Node's `createHttpLogHandler`: an `http.Handler` that takes one entry as JSON,
writes its line and answers 204. The rules are in the root `CLAUDE.md`, "What a receiver does with an entry",
and an entry gives the same line on both.

**It takes fsl's plain entry, and not the form a Firebase callable sends.** An app that calls a function
by its name reaches Firebase's own address and never a Go server, so taking that form would help
nobody. An app that moves leaves its Node function in place for the versions people have installed, and
new versions send the plain entry to the new address. Both write the same lines.

**Who may send is the first argument, so it cannot be forgotten.** `authorize` gets the request and
says yes or no; a no is a 401. An open address writes to the owner's log bill for anyone. A server that
has already checked the caller passes `fsl.Unauthenticated`, Node's word: the handler checks nothing. It
is a gate and not an identity: `userId` is what the app says, as on Node. An `authorize` that panics
is a no.

The body is read up to `MaxBodyBytes`, 10 MB by default, which is what the clients' limit on
attachments is made for. One over it is a 413, and one that is not JSON a 400.

An entry's line has the labels the app sent, and none of a `WithLogging` around the handler: they belong
to the server's request, and the entry to a moment on somebody's phone. The trace is that of the
request.

## Files go to one bucket

`Bucket` in `Config` names it once, for attachments, for the full copy of a shortened line and for source
maps. `Attachments` and `SourceMaps` can each name another, and a prefix; the folders are Node's, so
`fsl logs attachments` and `fsl upload-sourcemaps` need no change. Node can find a project's default
bucket through `firebase-admin`. Go has no such library here, so with no name nothing is saved, the
line is written, and fsl says so once.

fsl makes two requests of its own, save one object and read one object, over HTTPS. A save or a read that
fails for a passing reason (no answer, 408, 429, 5xx) is tried again, three times in all. An object's
name is escaped: it holds a name the app sent. `STORAGE_EMULATOR_HOST` is honoured, as in Google's
libraries, and then nobody signs in.

**A request ends after its files are saved.** Cloud Run may take the CPU away once a request is answered,
and a save still under way is then lost while the line says that the file is there. So the line is
written, the saves it started are waited for, and then the handler answers and `WithLogging` returns.
A request that saved nothing waits for nothing. The wait is 10 seconds at most, and a save that failed
is a warning on the server: the app gets its 204 all the same, because an error would make it send the
whole entry again. `AnswerBeforeSaved` turns the wait off, for a server whose CPU is always allocated
or an answer that must never wait: the app decides. A log call outside `WithLogging` has nothing that
could wait.

## A stack is made readable

As on Node: the frames of the stack are looked up in the maps of the entry's `releaseId`, first in
`sourcemaps/current/` under the working directory, with its `.release`, and then in the bucket, with the
same order, fallback, cache limit and warnings. A container needs that folder copied into it, or the
bucket. So is an iOS call stack, `error.nativeStack`, with the pieces of
its builds: the root `CLAUDE.md`, "What a receiver does with an entry". A stack is left as it is when
a map is missing or cannot be read.

The answers are remembered as on Node, the last 5000, and a map's answers are copies, or each would keep
the whole text of its map.

So is the Java stack of a release build of an Android app, whose lines name their build, with the pieces of R8's
mapping. The pieces and what a line becomes are in `kotlin/CLAUDE.md`, "Release builds", and `shortened.go` writes
what Node writes, byte for byte: both are held to `testdata/r8maps/`. A piece is kept parsed in the cache of maps as
any other map, and the classes of it that a stack needs are read for that stack and dropped with it. What is
remembered of a line is a copy, or each answer would keep the whole text of its class.

The library has open faults: some maps make it panic, and some positions give the line of another. So a
panic there leaves the stack as it came, and a test looks up the same positions in the same maps with
Go and with Node's library and fails where they differ.

**A build's map is read without it.** Each of its lines is one level of inlining and its columns are offsets
into the binary, so `buildmap.go` goes through the mappings once for all the addresses of a stack and keeps
nothing decoded. The same test holds it to Node's answers, `testdata/buildmaps/`.

## The local log file

With `LogLocalDir` set, a server in development writes the file `fsl logs --local` reads, in Node's
shape, limits and rotation. It is written when `K_SERVICE` is not set and the process is not a test,
which `testing.Testing()` knows. Go has no `NODE_ENV`, so on a live server outside Google Cloud an app
leaves `LogLocalDir` empty.

While the file is written, an entry's files are saved in `attachments/<logId>/` beside it and Storage is neither
written nor read, as in Node and for the reasons given in the root `CLAUDE.md`.

## Every public name

These compile together, with a `net/http` server and an interceptor that use them. A name that is not
here is not public, and a test pins the list.

```go
type Config struct {
    AppID       string
    MinSeverity Severity
    Labels      Labels
    LogLocalDir string
    Bucket      string
    Attachments AttachmentConfig
    SourceMaps  SourceMapConfig
    Traces      map[string]TraceLimits
}
type AttachmentConfig struct { Bucket, Prefix string; AnswerBeforeSaved bool }
type SourceMapConfig struct { Bucket, Prefix string }
type TraceLimits struct { WarnAfter time.Duration; Steps map[string]time.Duration }
type Severity string   // SeverityError, SeverityWarning, SeverityInfo, SeverityDebug
type Labels map[string]string
type Context map[string]any
type Attachments map[string][]byte
type Extra interface{ … }   // Labels, Context or Attachments
type Trace struct{ … }
type TraceStep struct{ … }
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
func WithTrace(ctx context.Context, name string, work func(*Trace) error) error
func StartTrace(ctx context.Context, name string) *Trace
func (*Trace) Step(name string, work func() error) error
func (*Trace) StartStep(name string) *TraceStep
func (*Trace) End()
func (*TraceStep) End()
func WithRequestTrace(next http.Handler) http.Handler
func WithTraceHeaders(ctx context.Context, headers http.Header) context.Context

type HTTPLogConfig struct { AllowOrigin string; MaxBodyBytes int64 }
func NewHTTPLogHandler(authorize func(*http.Request) bool, config HTTPLogConfig) http.Handler
func Unauthenticated(*http.Request) bool
```

A bucket and a prefix are in `Config` and not in the handler, as they are on Node, because the line's
files are saved outside any handler: a field there would be a setting that two handlers share in secret.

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
logger passes, through the public API and reads what was written. The receiver has cases there too: an
entry that arrives, the answer, the lines and the files. Storage is a small server in the test.

What that cannot show is shown on Google Cloud: the sign-in to Storage, a file saved before the answer, the
trace beside Cloud Run's own request log, the group in Error Reporting. A small Go server in `go/smoke/` is
deployed to the smoke project beside the Node one, and `npm run smoke` runs one list of checks against both,
a stack read with a map from Storage among them. One list, so a difference between the two languages fails.
It is a module of its own, so an app that uses fsl never downloads it.
