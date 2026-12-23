package fsl

import (
	"context"
	"errors"
	"strings"
	"testing"
)

type quietError struct{ text string }

func (e *quietError) Error() string { return e.text }

func TestAnErrorWithNoTextIsNamedOnItsLine(t *testing.T) {
	setUp(t, Config{AppID: "app"})
	for name, write := range map[string]func(){
		"LogError": func() { LogError(context.Background(), &quietError{" \t\u00a0"}) },
		"returned": func() {
			WithLogging(context.Background(), Call{}, func(context.Context) error { return &quietError{" \t\u00a0"} })
		},
		"panic": func() {
			defer func() { recover() }()
			WithLogging(context.Background(), Call{}, func(context.Context) error { panic(&quietError{" \t\u00a0"}) })
		},
	} {
		written := oneLine(t, write)
		if written.Message != "fsl.quietError" || written.Error.Message != " \t\u00a0" || !strings.HasPrefix(written.StackTrace, "fsl.quietError\n") {
			t.Errorf("%s: %q %+v %.60q", name, written.Message, written.Error, written.StackTrace)
		}
	}
	if written := oneLine(t, func() { LogError(context.Background(), errors.New("")) }); written.Message != "error" {
		t.Errorf("an error with no type of its own: %q", written.Message)
	}
	panicked := oneLine(t, func() {
		defer func() { recover() }()
		WithLogging(context.Background(), Call{}, func(context.Context) error { panic("") })
	})
	if panicked.Message != "(no message)" {
		t.Errorf("an empty panic: %q", panicked.Message)
	}
}
