package fsl

import (
	"context"
	"errors"
	"net/http"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"testing"
)

func recovered(run func()) (value any) {
	defer func() { value = recover() }()
	run()
	return nil
}

func inARequest(name string, handler func(context.Context) error) {
	_ = WithLogging(context.Background(), Call{FunctionName: name}, handler)
}

func TestAPanic(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	cause := &statusErrorWithField{"broken"}
	for name, c := range map[string]struct {
		value     any
		lines     int
		message   string
		errorType string
	}{
		"an error":        {cause, 1, "broken", "fsl.statusErrorWithField"},
		"a string":        {"boom", 1, "boom", ""},
		"a slice":         {[]int{1}, 1, "[1]", ""},
		"ErrAbortHandler": {http.ErrAbortHandler, 0, "", ""},
	} {
		t.Run(name, func(t *testing.T) {
			var after any
			lines := linesOf(t, func() {
				after = recovered(func() {
					inARequest("outer", func(ctx context.Context) error {
						return WithLogging(ctx, Call{FunctionName: "inner"}, func(context.Context) error { panic(c.value) })
					})
				})
			})
			if !same(after, c.value) {
				t.Errorf("the panic went on as %v", after)
			}
			if len(lines) != c.lines {
				t.Fatalf("%d lines", len(lines))
			}
			if c.lines == 1 {
				found := lines[0]
				if found.Severity != "ERROR" || found.Message != c.message || found.Labels["errorType"] != c.errorType ||
					found.Labels["functionName"] != "inner" || found.StackTrace == "" {
					t.Errorf("%+v", found)
				}
			}
		})
	}
}

func TestALaterPanicOfTheSameValueIsWritten(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		inARequest("outer", func(ctx context.Context) error {
			for range 3 {
				recovered(func() {
					_ = WithLogging(ctx, Call{FunctionName: "item"}, func(context.Context) error { panic("boom") })
				})
			}
			return nil
		})
	})
	if len(lines) != 3 {
		t.Errorf("%d lines", len(lines))
	}
}

func TestAPanicTurnedIntoAnErrorIsNotWrittenAgain(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	cause := errors.New("broken")
	oneLine(t, func() {
		inARequest("outer", func(ctx context.Context) error {
			value := recovered(func() {
				_ = WithLogging(ctx, Call{}, func(context.Context) error { panic(cause) })
			})
			return value.(error)
		})
	})
}

func TestGoexitWritesNothingAndGoesOn(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		done := make(chan bool, 1)
		go func() {
			returned := false
			defer func() { done <- returned }()
			inARequest("a", func(context.Context) error { runtime.Goexit(); return nil })
			returned = true
		}()
		if <-done {
			t.Error("Goexit was stopped")
		}
	})
	if len(lines) != 0 {
		t.Error(lines)
	}
}

//go:noinline
func explodes() { panic(errors.New("unhandled")) }

func TestTheCrashOutputKeepsTheValueAndTheFrames(t *testing.T) {
	if how := os.Getenv("FSL_CRASH"); how != "" {
		if how == "logged" {
			inARequest("a", func(context.Context) error { explodes(); return nil })
		}
		explodes()
	}
	crash := func(how string) string {
		command := exec.Command(os.Args[0], "-test.run=^TestTheCrashOutputKeepsTheValueAndTheFrames$")
		command.Env = append(os.Environ(), "FSL_CRASH="+how)
		output, err := command.CombinedOutput()
		if err == nil {
			t.Fatal("the process did not crash")
		}
		return string(output)
	}
	logged := crash("logged")
	if !strings.Contains(logged, "panic: unhandled") || !regexp.MustCompile(`(?m)^panic: unhandled.*\[recovered, repanicked\]$`).MatchString(logged) {
		t.Error("the panic's text changed:", logged)
	}
	trace := logged[strings.LastIndex(logged, "\npanic: "):]
	if !strings.Contains(trace, "go.explodes()") {
		t.Error("the crash output lost the frame that panicked:", logged)
	}
}
