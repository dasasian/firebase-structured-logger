package fsl

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"strings"
	"testing"
	"time"
)

type panicsWhenMarshalled struct{}

func (panicsWhenMarshalled) MarshalJSON() ([]byte, error) { panic("no") }

type failsWhenMarshalled struct{}

func (failsWhenMarshalled) MarshalJSON() ([]byte, error) { return []byte("{broken"), nil }

type panicsWhenAsked struct{}

func (panicsWhenAsked) Error() string { panic("no") }

type node struct {
	Name string
	Next *node
}

func TestAValueJSONCannotHoldNeverCostsTheLine(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	cycle := map[string]any{"name": "c"}
	cycle["self"] = cycle
	list := []any{nil}
	list[0] = list
	ring := &node{Name: "a"}
	ring.Next = ring
	twice := []any{1}
	var nilMap map[string]any

	found := oneLine(t, func() {
		LogWarn(context.Background(), "with context", Context{
			"nan": math.NaN(), "inf": float32(math.Inf(-1)), "channel": make(chan int), "function": strings.TrimSpace,
			"complex": 1i, "error": errors.New("broke"), "errors": []error{errors.New("a")}, "byName": map[string]error{"k": errors.New("b")},
			"inside": map[string]any{"nan": math.NaN(), "kept": 1}, "cycle": cycle, "list": list, "ring": ring,
			"panics": panicsWhenMarshalled{}, "invalid": failsWhenMarshalled{}, "errorPanics": panicsWhenAsked{},
			"twice": []any{twice, twice}, "nilMap": nilMap, "at": time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC),
			"bytes": []byte("hi"), "struct": struct{ A, b int }{1, 2}, "numbers": map[int]string{1: "one"},
		})
	})
	got := func(key string) string {
		encoded, _ := json.Marshal(found.Context[key])
		return string(encoded)
	}
	for key, want := range map[string]string{
		"nan": `"NaN"`, "inf": `"-Inf"`, "channel": `"[chan int]"`, "function": `"[func(string) string]"`,
		"complex": `"[complex128]"`, "error": `"broke"`, "errors": `["a"]`, "byName": `{"k":"b"}`,
		"inside": `{"kept":1,"nan":"NaN"}`, "cycle": `{"name":"c","self":"[Circular]"}`, "list": `["[Circular]"]`,
		"twice": `[[1],[1]]`, "nilMap": `null`, "at": `"2026-01-02T03:04:05Z"`, "bytes": `"aGk="`, "struct": `{"A":1}`,
		"numbers": `{"1":"one"}`,
	} {
		if got(key) != want {
			t.Errorf("%s is %s, not %s", key, got(key), want)
		}
	}
	for _, key := range []string{"ring", "panics", "invalid"} {
		if !strings.HasPrefix(got(key), `"[not JSON: `) || len(got(key)) > maxLabelBytes+2 {
			t.Errorf("%s is %.200s", key, got(key))
		}
	}
	if !strings.Contains(got("errorPanics"), "its Error method panicked: no") {
		t.Error(got("errorPanics"))
	}
}
