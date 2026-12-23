package fsl

import (
	"context"
	"errors"
	"fmt"
	"io"
	"sync"
	"testing"
)

type sliceError []error

func (sliceError) Error() string { return "slice" }

type fieldsError struct{ fields []string }

func (fieldsError) Error() string { return "fields" }

type sameAsAnything struct{ name string }

func (e *sameAsAnything) Error() string { return e.name }
func (*sameAsAnything) Is(error) bool   { return true }

type wrapsItself struct{}

func (e *wrapsItself) Error() string { return "loop" }
func (e *wrapsItself) Unwrap() error { return e }

func TestAnErrorIsLoggedOnce(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	pay, cache := errors.New("pay"), errors.New("cache")
	slice, fields := sliceError{io.EOF}, fieldsError{[]string{"a"}}
	loop := &wrapsItself{}
	for name, c := range map[string]struct {
		logged  []error
		returns error
		lines   int
	}{
		"the same":                     {[]error{pay}, pay, 1},
		"wrapped on the way out":       {[]error{pay}, fmt.Errorf("a: %w", pay), 1},
		"wrapped at the log call":      {[]error{fmt.Errorf("load: %w", pay)}, pay, 1},
		"joined, one logged":           {[]error{cache}, errors.Join(pay, cache), 2},
		"joined, both logged":          {[]error{pay, cache}, errors.Join(pay, cache), 3 - 1},
		"logged joined, one returned":  {[]error{errors.Join(pay, cache)}, pay, 1},
		"another":                      {[]error{cache}, pay, 2},
		"the same text, another value": {[]error{errors.New("pay")}, pay, 2},
		"its own Is matches anything":  {[]error{&sameAsAnything{"a"}}, &sameAsAnything{"b"}, 2},
		"a slice type":                 {[]error{slice}, slice, 1},
		"a struct that holds a slice":  {[]error{fields}, fields, 1},
		"another slice":                {[]error{sliceError{io.EOF}}, sliceError{io.ErrClosedPipe}, 2},
		"an error that wraps itself":   {[]error{loop}, loop, 1},
		"a shared value":               {[]error{io.EOF}, io.EOF, 1},
		"two failures, one cause":      {[]error{fmt.Errorf("cache: %w", context.DeadlineExceeded)}, fmt.Errorf("pay: %w", context.DeadlineExceeded), 2},
		"one cause, joined with it":    {[]error{fmt.Errorf("cache: %w", io.EOF), pay}, errors.Join(pay, fmt.Errorf("db: %w", io.EOF)), 3},
		"the cause logged on its own":  {[]error{fmt.Errorf("a: %w", pay), pay}, fmt.Errorf("b: %w", pay), 2},
		"a slice type, one cause":      {[]error{fmt.Errorf("a: %w", slice)}, fmt.Errorf("b: %w", slice), 2},
	} {
		t.Run(name, func(t *testing.T) {
			lines := linesOf(t, func() {
				_ = WithLogging(context.Background(), Call{}, func(ctx context.Context) error {
					for _, err := range c.logged {
						LogError(ctx, err)
					}
					return c.returns
				})
			})
			if len(lines) != c.lines {
				t.Errorf("%d lines, not %d", len(lines), c.lines)
			}
		})
	}
}

func TestWhatOneRequestLoggedAnotherStillLogs(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		for range 2 {
			_ = WithLogging(context.Background(), Call{}, func(context.Context) error { return io.EOF })
		}
		LogError(context.Background(), io.EOF)
		_ = WithLogging(context.Background(), Call{}, func(context.Context) error { return io.EOF })
	})
	if len(lines) != 4 {
		t.Errorf("%d lines", len(lines))
	}
}

func TestNestedCallsWriteOneLine(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	pay := errors.New("pay")
	found := oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{FunctionName: "a"}, func(ctx context.Context) error {
			return WithLogging(ctx, Call{FunctionName: "b"}, func(ctx context.Context) error {
				err := WithLogging(ctx, Call{FunctionName: "c"}, func(context.Context) error { return pay })
				return fmt.Errorf("in b: %w", err)
			})
		})
	})
	if found.Labels["functionName"] != "c" {
		t.Error(found.Labels)
	}
}

func TestAnOuterCallLogsAnotherFailureWithTheSameCause(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		_ = WithLogging(context.Background(), Call{}, func(ctx context.Context) error {
			_ = WithLogging(ctx, Call{}, func(context.Context) error {
				return fmt.Errorf("cache: %w", context.DeadlineExceeded)
			})
			return fmt.Errorf("pay: %w", context.DeadlineExceeded)
		})
	})
	if len(lines) != 2 {
		t.Errorf("%d lines, not 2", len(lines))
	}
}

func TestManyRequestsAndGoroutinesAtOnce(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		var requests sync.WaitGroup
		for i := range 50 {
			requests.Go(func() {
				name := fmt.Sprint("r", i)
				_ = WithLogging(context.Background(), Call{FunctionName: name}, func(ctx context.Context) error {
					var inside sync.WaitGroup
					for range 8 {
						inside.Go(func() {
							_ = WithLogging(ctx, Call{FunctionName: name}, func(ctx context.Context) error {
								err := fmt.Errorf("own %s", name)
								LogError(ctx, err, Labels{"of": name})
								return err
							})
						})
					}
					inside.Wait()
					return nil
				})
			})
		}
		requests.Wait()
	})
	if len(lines) != 400 {
		t.Fatalf("%d lines, not 400", len(lines))
	}
	for _, found := range lines {
		if found.Labels["of"] != found.Labels["functionName"] {
			t.Fatalf("labels of another request: %v", found.Labels)
		}
	}
}

func TestAnErrorWhoseMethodsPanic(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	var nilPointer *statusErrorWithField
	for _, run := range []func(){
		func() { LogError(context.Background(), nilPointer) },
		func() {
			_ = WithLogging(context.Background(), Call{}, func(context.Context) error { return nilPointer })
		},
	} {
		found := oneLine(t, run)
		want := "<*fsl.statusErrorWithField: its Error method panicked: runtime error: invalid memory address or nil pointer dereference>"
		if found.Message != want || found.Labels["errorType"] != "fsl.statusErrorWithField" {
			t.Errorf("%q %v", found.Message, found.Labels)
		}
	}
	found := oneLine(t, func() { LogError(context.Background(), nil) })
	if found.Message != "<nil>" || found.Labels["errorType"] != "error" {
		t.Errorf("%q %v", found.Message, found.Labels)
	}
	found = oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{RefusalOf: func(error) (string, int, bool) { panic("bad") }},
			func(context.Context) error { return io.EOF })
	})
	if found.Severity != "ERROR" {
		t.Error(found.Severity)
	}
}

type statusErrorWithField struct{ text string }

func (e *statusErrorWithField) Error() string { return e.text }

func TestErrorType(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	custom := &statusErrorWithField{"x"}
	for name, c := range map[string]struct {
		err  error
		want string
	}{
		"errors.New":            {errors.New("a"), "error"},
		"context.Canceled":      {context.Canceled, "error"},
		"its own type":          {custom, "fsl.statusErrorWithField"},
		"wrapped":               {fmt.Errorf("a: %w", custom), "fsl.statusErrorWithField"},
		"two verbs":             {fmt.Errorf("%w %w", io.EOF, custom), "fsl.statusErrorWithField"},
		"joined, second branch": {errors.Join(io.EOF, custom, fieldsError{}), "fsl.statusErrorWithField"},
		"no type anywhere":      {fmt.Errorf("a: %w", errors.Join(io.EOF)), "error"},
		"a value type":          {fieldsError{}, "fsl.fieldsError"},
	} {
		t.Run(name, func(t *testing.T) {
			found := oneLine(t, func() { LogError(context.Background(), c.err) })
			if found.Labels["errorType"] != c.want || found.Error.Name != c.want {
				t.Errorf("%q %q, not %q", found.Labels["errorType"], found.Error.Name, c.want)
			}
		})
	}
	named := oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{Labels: Labels{"errorType": "OfTheRequest"}}, func(ctx context.Context) error {
			LogError(ctx, custom, Labels{"errorType": "OfTheCall"})
			return nil
		})
	})
	if named.Labels["errorType"] != "OfTheCall" || named.Error.Name != "fsl.statusErrorWithField" {
		t.Error(named.Labels, named.Error.Name)
	}
}
