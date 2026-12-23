package fsl

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type statusError struct {
	status int
	cause  error
}

func (e *statusError) Error() string { return "refused" }
func (e *statusError) Unwrap() error { return e.cause }

func byStatus(err error) (string, int, bool) {
	var found *statusError
	if errors.As(err, &found) {
		return "gave-up", found.status, true
	}
	return "", 0, false
}

func TestACancelledCall(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	cancelled := func() (context.Context, context.CancelFunc) {
		ctx, cancel := context.WithCancel(context.Background())
		cancel()
		return ctx, cancel
	}
	gone, _ := cancelled()
	late, cancelLate := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancelLate()
	alive := context.Background()
	_, dialError := (&net.Dialer{}).DialContext(gone, "tcp", "127.0.0.1:1")

	for name, c := range map[string]struct {
		ctx      context.Context
		returns  func(context.Context) error
		refusal  func(error) (string, int, bool)
		severity string
		code     any
		status   any
	}{
		"the caller's cancel":     {gone, context.Context.Err, nil, "WARNING", "cancelled", 499.0},
		"wrapped":                 {gone, func(ctx context.Context) error { return fmt.Errorf("query: %w", ctx.Err()) }, nil, "WARNING", "cancelled", 499.0},
		"a cancelled dial":        {gone, func(context.Context) error { return dialError }, nil, "WARNING", "cancelled", 499.0},
		"joined with a fault":     {gone, func(ctx context.Context) error { return errors.Join(ctx.Err(), io.ErrUnexpectedEOF) }, nil, "ERROR", nil, nil},
		"two cancels joined":      {gone, func(ctx context.Context) error { return errors.Join(ctx.Err(), ctx.Err()) }, nil, "WARNING", "cancelled", 499.0},
		"another error":           {gone, func(context.Context) error { return io.ErrUnexpectedEOF }, nil, "ERROR", nil, nil},
		"a deadline":              {late, context.Context.Err, nil, "ERROR", nil, nil},
		"an inner context":        {alive, func(ctx context.Context) error { inner, _ := cancelled(); return inner.Err() }, nil, "ERROR", nil, nil},
		"RefusalOf answers first": {gone, func(ctx context.Context) error { return &statusError{409, ctx.Err()} }, byStatus, "WARNING", "gave-up", 409.0},
		"RefusalOf says a fault":  {gone, func(ctx context.Context) error { return &statusError{503, ctx.Err()} }, byStatus, "ERROR", nil, nil},
		"RefusalOf says no":       {gone, context.Context.Err, byStatus, "WARNING", "cancelled", 499.0},
	} {
		t.Run(name, func(t *testing.T) {
			found := oneLine(t, func() {
				_ = WithLogging(c.ctx, Call{RefusalOf: c.refusal}, c.returns)
			})
			if found.Severity != c.severity || found.Context["code"] != c.code || found.Context["status"] != c.status {
				t.Errorf("%s %v", found.Severity, found.Context)
			}
			if (found.StackTrace != "") != (c.severity == "ERROR") {
				t.Errorf("stack_trace with %s: %q", found.Severity, found.StackTrace)
			}
		})
	}
}

func TestAnInnerCallWhoseContextTheHandlerCancelledIsAnError(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	found := oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{FunctionName: "outer"}, func(ctx context.Context) error {
			child, cancel := context.WithCancel(ctx)
			cancel()
			return WithLogging(child, Call{FunctionName: "inner"}, context.Context.Err)
		})
	})
	if found.Severity != "ERROR" || found.Labels["functionName"] != "inner" {
		t.Errorf("%s %v", found.Severity, found.Labels)
	}
}

func TestAClientThatLeavesIsAWarning(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	arrived, done := make(chan struct{}), make(chan struct{})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer close(done)
		_ = WithLogging(r.Context(), Call{FunctionName: "slow"}, func(ctx context.Context) error {
			close(arrived)
			<-ctx.Done()
			return fmt.Errorf("page: %w", ctx.Err())
		})
	}))
	defer server.Close()
	found := oneLine(t, func() {
		ctx, leave := context.WithCancel(context.Background())
		go func() { <-arrived; leave() }()
		request, _ := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
		if _, err := server.Client().Do(request); err == nil {
			t.Error("the client did not leave")
		}
		<-done
	})
	if found.Severity != "WARNING" || found.Context["code"] != "cancelled" {
		t.Errorf("%s %v", found.Severity, found.Context)
	}
}
