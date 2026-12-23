package fsl

import (
	"context"
	"errors"
	"regexp"
	"runtime/pprof"
	"strings"
	"testing"
)

var errBoom = errors.New("boom")

func firstFrame(t *testing.T, stack string) string {
	t.Helper()
	functions := stackFunctions(stack)
	if len(functions) == 0 {
		t.Fatalf("no frames in %q", stack)
	}
	return functions[0]
}

func logsDirectly()                                             { LogError(context.Background(), errBoom) }
func appHelper(ctx context.Context)                             { LogError(ctx, errBoom) }
func logsThroughAHelper()                                       { appHelper(context.Background()) }
func deferredDirectly()                                         { defer LogError(context.Background(), errBoom) }
func passedAsAValue(log func(context.Context, error, ...Extra)) { log(context.Background(), errBoom) }

func returnsAnError() {
	_ = WithLogging(context.Background(), Call{}, func(context.Context) error { return errBoom })
}

func appAdapter(handler func(context.Context) error) {
	_ = WithLogging(context.Background(), Call{}, handler)
}

func returnsThroughAnAdapter() { appAdapter(func(context.Context) error { return errBoom }) }

func panicsWithAValue() { panic("boom") }

type thing struct{ field int }

//go:noinline
func nilThing() *thing { return nil }

func panicsOnNil() { _ = nilThing().field }

func panicsOnIndex() {
	var list []int
	i := len(list) + 3
	_ = list[i]
}

func panicsOnANilMap() {
	var m map[string]int
	m["a"] = 1
}

func panicsInsideARequest(cause func()) {
	defer func() { _ = recover() }()
	_ = WithLogging(context.Background(), Call{}, func(context.Context) error {
		cause()
		return nil
	})
}

func TestTheStackStartsWhereTheErrorWasLogged(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	for name, c := range map[string]struct {
		run  func()
		want string
	}{
		"LogError":                    {logsDirectly, "go.logsDirectly"},
		"through an app's helper":     {logsThroughAHelper, "go.appHelper"},
		"a deferred LogError":         {deferredDirectly, "go.deferredDirectly"},
		"LogError passed as a value":  {func() { passedAsAValue(LogError) }, "go.passedAsAValue"},
		"a returned error":            {returnsAnError, "go.returnsAnError"},
		"returned through an adapter": {returnsThroughAnAdapter, "go.appAdapter"},
		"a panic with a value":        {func() { panicsInsideARequest(panicsWithAValue) }, "go.panicsWithAValue"},
		"a nil pointer":               {func() { panicsInsideARequest(panicsOnNil) }, "go.panicsOnNil"},
		"an index out of range":       {func() { panicsInsideARequest(panicsOnIndex) }, "go.panicsOnIndex"},
		"a write to a nil map":        {func() { panicsInsideARequest(panicsOnANilMap) }, "go.panicsOnANilMap"},
	} {
		t.Run(name, func(t *testing.T) {
			found := oneLine(t, c.run)
			if first := firstFrame(t, found.StackTrace); first != c.want {
				t.Errorf("the first frame is %s, not %s:\n%s", first, c.want, found.StackTrace)
			}
			lines := strings.Split(found.StackTrace, "\n")
			if lines[0] != found.Message || !regexp.MustCompile(`^goroutine \d+ \[running\]:$`).MatchString(lines[1]) {
				t.Errorf("the stack starts %q, %q", lines[0], lines[1])
			}
		})
	}
}

func deep(n int, run func()) {
	if n == 0 {
		run()
		return
	}
	deep(n-1, run)
}

func TestAShortenedStackKeepsItsGoroutineLineAndFirstFrames(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	longMessage := errors.New(strings.Repeat("x", 200_000))
	found := oneLine(t, func() { deep(200, func() { LogError(context.Background(), longMessage) }) })
	lines := strings.Split(found.StackTrace, "\n")
	if len(lines[0]) != maxFieldBytes || !strings.HasSuffix(lines[0], ellipsis) {
		t.Errorf("the message in the stack is %d bytes", len(lines[0]))
	}
	if !strings.HasPrefix(lines[1], "goroutine ") || !strings.HasPrefix(firstFrame(t, found.StackTrace), "go.TestAShortened") {
		t.Errorf("lost the goroutine line or the first frame:\n%.600s", strings.Join(lines[1:], "\n"))
	}

	huge := &stackTrace{message: "m", goroutine: "goroutine 1 [running]:"}
	for range 100 {
		huge.frames = append(huge.frames, "main.f("+strings.Repeat("a", 3000)+")\n\t/x/"+strings.Repeat("b", 3000)+".go:1")
	}
	short := huge.shortened(3)
	parts := strings.Split(short, "\n")
	if len(parts) != 9 || parts[1] != huge.goroutine || parts[8] != stackTruncationMarker || len(parts[2]) > maxLabelBytes {
		t.Errorf("shortened to %d lines", len(parts))
	}
}

func TestTheGoroutineLineCarriesNoProfilerLabels(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	t.Setenv("GODEBUG", "tracebacklabels=1")
	var traceback string
	var found line
	pprof.Do(context.Background(), pprof.Labels("user", "someone"), func(context.Context) {
		traceback = currentTraceback()
		found = oneLine(t, logsDirectly)
	})
	if !strings.Contains(traceback, "someone") {
		t.Skip("this Go writes no labels in a traceback")
	}
	if header := strings.Split(found.StackTrace, "\n")[1]; !regexp.MustCompile(`^goroutine \d+ \[running\]:$`).MatchString(header) {
		t.Errorf("the goroutine line is %q", header)
	}
}

func TestProfilerLabelsLeaveTheGoroutineLineInEveryForm(t *testing.T) {
	for given, want := range map[string]string{
		"goroutine 7 [running]:":                                       "goroutine 7 [running]:",
		"goroutine 7 [running, locked to thread]:":                     "goroutine 7 [running, locked to thread]:",
		"goroutine 7 [running] {user: someone}:":                       "goroutine 7 [running]:",
		`goroutine 7 [running labels:{"user": "someone"}]:`:            "goroutine 7 [running]:",
		`goroutine 7 [running labels:{"user": "a]b"}]:`:                "goroutine 7 [running]:",
		`goroutine 7 [running] {user: "x labels:{y", other: someone}:`: "goroutine 7 [running]:",
	} {
		if got := withoutProfilerLabels(given); got != want {
			t.Errorf("%q became %q", given, got)
		}
	}
}
