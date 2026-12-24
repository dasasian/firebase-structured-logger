package fsl

import (
	"context"
	"fmt"
	"net/http"
	"reflect"
	"sync"
)

// Call describes one request, for [WithLogging].
type Call struct {
	// FunctionName is the label "functionName" of every line of the request.
	FunctionName string
	// UserID is the signed-in user, the label "userId". Empty when nobody is signed in.
	UserID string
	// Labels are more labels of every line of the request. One of them wins over
	// FunctionName, UserID, the appId and the Labels of [Config], but not over the "errorType" of an
	// error: give that one to the log call. They are read once, when the request starts.
	Labels Labels
	// RefusalOf says whether an error is a refusal of the call, and with which code and HTTP
	// status. A status under 500 is a WARNING, 500 or more an ERROR. With no RefusalOf every
	// returned error is an ERROR. It must find the refusal in a wrapped error, with
	// errors.As. A call inside a call does not inherit it.
	RefusalOf func(error) (code string, status int, ok bool)
}

const statusClientClosedRequest = 499

type scopeKey struct{}

type scope struct {
	labels     Labels
	logged     *loggedErrors
	parent     *scope
	innerPanic any
	saves      *saveList
}

type loggedErrors struct {
	requestCtx context.Context
	mu         sync.Mutex
	comparable map[error]howLogged
	others     []uncomparableLogged
}

type howLogged int

const (
	notLogged howLogged = iota
	loggedInsideAnother
	loggedItself
)

type uncomparableLogged struct {
	err error
	how howLogged
}

func scopeOf(ctx context.Context) *scope {
	if ctx == nil {
		return nil
	}
	request, _ := ctx.Value(scopeKey{}).(*scope)
	return request
}

func newScope(ctx context.Context, call Call) *scope {
	labels := Labels{}
	Labels{"functionName": call.FunctionName, "userId": call.UserID}.copyNonEmptyInto(labels)
	call.Labels.copyNonEmptyInto(labels)
	request := &scope{labels: labels, parent: scopeOf(ctx), saves: &saveList{}}
	if request.parent != nil {
		request.logged = request.parent.logged
	} else {
		request.logged = &loggedErrors{requestCtx: ctx, comparable: map[error]howLogged{}}
	}
	return request
}

// WithLogging runs one request: every line written with the context it gives the handler
// has the request's labels. It returns what the handler returns, the same value, and logs
// an error on the way, so a handler needs no log call of its own for it:
//
//   - an error, or a refusal with status 500 or more, is an ERROR with a stack;
//   - a refusal with a status under 500 is a WARNING with its code and status;
//   - context.Canceled, when ctx itself was cancelled, is a WARNING with code "cancelled"
//     and status 499;
//   - an error already given to [LogError] in this request, or written by a WithLogging
//     inside this one, is not written again, also when it was wrapped since. Nor is what it
//     wraps, when returned bare. Two errors that only wrap the same cause are two lines.
//
// The code that gets the returned error does not log it either: a [LogError] there is a second
// line, without the request's labels.
//
// Only an error that wraps context.Canceled counts as cancelled. A client library can report
// the same with an error of its own, which is an ERROR unless RefusalOf says otherwise.
//
// A panic is logged as an ERROR and goes on with the same value. [http.ErrAbortHandler] is
// not logged. A panic in a goroutine that the handler starts is not seen.
//
// It returns, and passes a panic on, once the files that its lines saved are saved, or after
// 10 seconds, unless [AttachmentConfig].AnswerBeforeSaved. A cancelled ctx stops no save.
//
// A call inside a call has its own labels in place of the outer ones. A log call with
// another context, such as context.Background, writes a line with no request labels.
func WithLogging(ctx context.Context, call Call, handler func(context.Context) error) error {
	if ctx == nil {
		ctx = context.Background()
	}
	request := newScope(ctx, call)
	inRequest := context.WithValue(ctx, scopeKey{}, request)

	defer request.saves.wait()
	returned := false
	defer func() {
		if returned {
			return
		}
		if value := recover(); value != nil {
			request.logPanic(inRequest, value)
			panic(value)
		}
	}()
	err := handler(inRequest)
	returned = true
	if err != nil {
		request.logReturned(inRequest, call.RefusalOf, err)
	}
	return err
}

func (s *scope) logReturned(ctx context.Context, refusalOf func(error) (string, int, bool), err error) {
	defer neverBringTheServerDown()
	if s.logged.covers(err) {
		return
	}
	defer s.logged.remember(err)

	message := textOfError(err)
	line := record{severity: SeverityWarning, message: message, errorType: errorType(err)}
	code, status, isRefusal := askRefusal(refusalOf, err)
	switch {
	case isRefusal && status < http.StatusInternalServerError:
		line.extras.context = Context{"code": code, "status": status}
	case !isRefusal && s.logged.requestCtx.Err() == context.Canceled && isCancellation(err, 0):
		line.extras.context = Context{"code": "cancelled", "status": statusClientClosedRequest}
	default:
		line.severity = SeverityError
		line.message = messageOrNameWhenBlank(message, line.errorType)
		line.err = payloadOf(err, message)
		line.stack = captureStack(line.message, false)
	}
	write(ctx, line)
}

func askRefusal(refusalOf func(error) (string, int, bool), err error) (code string, status int, ok bool) {
	if refusalOf == nil {
		return "", 0, false
	}
	defer func() {
		if failure := recover(); failure != nil {
			notice("RefusalOf panicked, so the error is logged as no refusal: %v", failure)
			code, status, ok = "", 0, false
		}
	}()
	return refusalOf(err)
}

func (s *scope) logPanic(ctx context.Context, value any) {
	defer neverBringTheServerDown()
	if value == http.ErrAbortHandler {
		return
	}
	if !s.sawFromInside(value) {
		s.writePanic(ctx, value)
	}
	s.tellParent(value)
}

func (s *scope) writePanic(ctx context.Context, value any) {
	line := record{severity: SeverityError}
	if err, isError := value.(error); isError {
		text := textOfError(err)
		line.errorType = errorType(err)
		line.message = messageOrNameWhenBlank(text, line.errorType)
		line.err = payloadOf(err, text)
		s.logged.remember(err)
	} else {
		text := fmt.Sprint(value)
		line.message = messageOrNameWhenBlank(text)
		line.err = &errorPayload{Message: text}
	}
	line.stack = captureStack(line.message, true)
	write(ctx, line)
}

func (s *scope) sawFromInside(value any) bool {
	s.logged.mu.Lock()
	defer s.logged.mu.Unlock()
	return same(s.innerPanic, value)
}

func (s *scope) tellParent(value any) {
	if s.parent == nil {
		return
	}
	s.logged.mu.Lock()
	defer s.logged.mu.Unlock()
	s.parent.innerPanic = value
}

const (
	maxWrapDepth    = 100
	maxWrappedTotal = 1000
)

func wrappedBy(err error) (one error, several []error) {
	defer func() {
		if recover() != nil {
			one, several = nil, nil
		}
	}()
	switch wrapper := err.(type) {
	case interface{ Unwrap() error }:
		return wrapper.Unwrap(), nil
	case interface{ Unwrap() []error }:
		return nil, wrapper.Unwrap()
	}
	return nil, nil
}

func (l *loggedErrors) remember(err error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	how := loggedItself
	pending := []error{err}
	for seen := 0; len(pending) > 0 && seen < maxWrappedTotal; seen++ {
		next := pending[len(pending)-1]
		pending = pending[:len(pending)-1]
		if next == nil {
			continue
		}
		if reflect.ValueOf(next).Comparable() {
			l.comparable[next] = max(l.comparable[next], how)
		} else {
			l.others = append(l.others, uncomparableLogged{next, how})
		}
		how = loggedInsideAnother
		one, several := wrappedBy(next)
		pending = append(append(pending, one), several...)
	}
}

func (l *loggedErrors) howLogged(err error) howLogged {
	l.mu.Lock()
	defer l.mu.Unlock()
	if reflect.ValueOf(err).Comparable() {
		return l.comparable[err]
	}
	how := notLogged
	for _, other := range l.others {
		if same(other.err, err) {
			how = max(how, other.how)
		}
	}
	return how
}

func (l *loggedErrors) covers(returned error) bool {
	return l.coversFrom(returned, loggedInsideAnother, 0)
}

func (l *loggedErrors) coversFrom(err error, atLeast howLogged, depth int) bool {
	if depth > maxWrapDepth {
		return false
	}
	if l.howLogged(err) >= atLeast {
		return true
	}
	one, several := wrappedBy(err)
	if one != nil {
		return l.coversFrom(one, loggedItself, depth+1)
	}
	branches := 0
	for _, branch := range several {
		if branch == nil {
			continue
		}
		if !l.coversFrom(branch, atLeast, depth+1) {
			return false
		}
		branches++
	}
	return branches > 0
}

func same(a, b any) bool {
	if reflect.TypeOf(a) != reflect.TypeOf(b) {
		return false
	}
	if reflect.ValueOf(a).Comparable() && reflect.ValueOf(b).Comparable() {
		return a == b
	}
	return reflect.DeepEqual(a, b)
}

func matchesByItsOwnIs(err, target error) bool {
	matcher, ok := err.(interface{ Is(error) bool })
	return ok && matcher.Is(target)
}

func isCancellation(err error, depth int) (cancelled bool) {
	defer func() {
		if recover() != nil {
			cancelled = false
		}
	}()
	if depth > maxWrapDepth {
		return false
	}
	if err == context.Canceled || matchesByItsOwnIs(err, context.Canceled) {
		return true
	}
	one, several := wrappedBy(err)
	if one != nil {
		return isCancellation(one, depth+1)
	}
	branches := 0
	for _, branch := range several {
		if branch == nil {
			continue
		}
		if !isCancellation(branch, depth+1) {
			return false
		}
		branches++
	}
	return branches > 0
}
