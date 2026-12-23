package fsl

import (
	"context"
	"errors"
	"math"
	"reflect"
	"slices"
	"strconv"
	"sync"
	"testing"
	"time"
)

const (
	soon  = 20 * time.Millisecond
	work  = 40 * time.Millisecond
	ample = 10 * time.Second
)

func limitsOf(name string, limits TraceLimits) Config {
	return Config{AppID: "shop", Traces: map[string]TraceLimits{name: limits}}
}

func takes(duration time.Duration) func() error {
	return func() error {
		time.Sleep(duration)
		return nil
	}
}

func timingOf(t *testing.T, found line) map[string]any {
	t.Helper()
	timing, ok := found.Context["timing"].(map[string]any)
	if !ok {
		t.Fatalf("the line has no timing: %+v", found)
	}
	return timing
}

func finishedOf(t *testing.T, found line) []string {
	t.Helper()
	var names []string
	for name := range timingOf(t, found)["steps"].(map[string]any) {
		names = append(names, name)
	}
	slices.Sort(names)
	return names
}

func waitingOf(t *testing.T, found line) []any {
	t.Helper()
	return timingOf(t, found)["waiting"].([]any)
}

func wantSlowStep(t *testing.T, found line, step string) {
	t.Helper()
	if found.Labels["slow"] != "step" || found.Labels["step"] != step {
		t.Errorf("the labels are %v, not those of the slow step %s", found.Labels, step)
	}
}

func TestAPanicOfAStepGoesOnAndIsJudged(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"charge": soon}}))
	value := &statusErrorWithField{"broken"}
	var passed any
	found := oneLine(t, func() {
		passed = recovered(func() {
			_ = WithTrace(context.Background(), "order", func(trace *Trace) error {
				return trace.Step("charge", func() error {
					time.Sleep(work)
					panic(value)
				})
			})
		})
	})
	if passed != any(value) {
		t.Errorf("the panic is %v, not the step's own", passed)
	}
	wantSlowStep(t, found, "charge")
}

func TestAPanicOfTheTraceGoesOnAndIsJudged(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: soon}))
	var passed any
	found := oneLine(t, func() {
		passed = recovered(func() {
			_ = WithTrace(context.Background(), "order", func(*Trace) error {
				time.Sleep(work)
				panic("lost")
			})
		})
	})
	if passed != "lost" || found.Labels["slow"] != "trace" {
		t.Errorf("the panic is %v and the labels are %v", passed, found.Labels)
	}
}

func TestAPanicInATraceInARequestIsStillOneErrorWithItsStack(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: soon}))
	var passed any
	lines := linesOf(t, func() {
		passed = recovered(func() {
			inARequest("orders", func(ctx context.Context) error {
				return WithTrace(ctx, "order", func(trace *Trace) error {
					return trace.Step("charge", func() error {
						time.Sleep(work)
						panicsInAStep()
						return nil
					})
				})
			})
		})
	})
	if passed != "card gone" || len(lines) != 2 || lines[0].Severity != "WARNING" || lines[1].Severity != "ERROR" {
		t.Fatalf("panic %v, lines %+v", passed, lines)
	}
	if functions := stackFunctions(lines[1].StackTrace); len(functions) == 0 || functions[0] != "go.panicsInAStep" {
		t.Errorf("the stack starts at %v", functions)
	}
}

func panicsInAStep() {
	panic("card gone")
}

func TestAnErrorGoesOnUnchanged(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: soon}))
	declined := errors.New("declined")
	var fromStep, fromTrace error
	oneLine(t, func() {
		fromTrace = WithTrace(context.Background(), "order", func(trace *Trace) error {
			fromStep = trace.Step("charge", func() error {
				time.Sleep(work)
				return declined
			})
			return fromStep
		})
	})
	if fromStep != declined || fromTrace != declined {
		t.Errorf("the step gave %v and the trace %v", fromStep, fromTrace)
	}
}

func TestStepsInGoroutines(t *testing.T) {
	const steps = 50
	limits := map[string]time.Duration{}
	for i := range steps {
		limits[strconv.Itoa(i)] = soon
	}
	setUp(t, limitsOf("order", TraceLimits{Steps: limits}))
	found := oneLine(t, func() {
		_ = WithTrace(context.Background(), "order", func(trace *Trace) error {
			var all sync.WaitGroup
			for i := range steps {
				all.Go(func() { _ = trace.Step(strconv.Itoa(i), takes(work)) })
			}
			all.Wait()
			return nil
		})
	})
	if timed := len(finishedOf(t, found)) + len(waitingOf(t, found)); timed != steps {
		t.Errorf("%d steps are finished or waiting, not %d", timed, steps)
	}
}

func TestEndWhileStepsRunBeside(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: time.Nanosecond}))
	oneLine(t, func() {
		trace := StartTrace(context.Background(), "order")
		var all sync.WaitGroup
		for i := range 20 {
			all.Go(func() { _ = trace.Step(strconv.Itoa(i), takes(time.Millisecond)) })
			all.Go(trace.End)
		}
		all.Wait()
	})
}

func TestAStepAfterTheEndRunsAndIsNotTimed(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"late": soon}}))
	ran := false
	declined := errors.New("declined")
	var got error
	lines := linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		trace.End()
		got = trace.Step("late", func() error {
			ran = true
			time.Sleep(work)
			return declined
		})
		trace.End()
	})
	if !ran || got != declined || len(lines) != 0 {
		t.Errorf("ran %v, got %v, lines %+v", ran, got, lines)
	}
}

func TestAStepInTwoHalvesEndsOnceAndIsJudgedAfterTheRun(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"charge": soon, "quick": work}}))
	lines := linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		charge := trace.StartStep("charge")
		trace.End()
		time.Sleep(work)
		charge.End()
		charge.End()
	})
	if len(lines) != 1 {
		t.Fatalf("want one line, got %+v", lines)
	}
	wantSlowStep(t, lines[0], "charge")

	lines = linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		quick := trace.StartStep("quick")
		quick.End()
		time.Sleep(work + soon)
		quick.End()
		trace.End()
		late := trace.StartStep("charge")
		time.Sleep(work)
		late.End()
		var none *TraceStep
		none.End()
		(&TraceStep{}).End()
		(&Trace{}).StartStep("zero").End()
	})
	if len(lines) != 0 {
		t.Errorf("a second end, or a step begun after the run, was judged: %+v", lines)
	}
}

func TestAStepNeverEndedSaysNothingAndTheRunIsJudged(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: soon, Steps: map[string]time.Duration{"charge": time.Hour}}))
	var trace *Trace
	before := linesOf(t, func() {
		trace = StartTrace(context.Background(), "order")
		trace.StartStep("charge")
		time.Sleep(work)
	})
	if len(before) != 0 {
		t.Errorf("something was written before an end: %+v", before)
	}
	lines := linesOf(t, trace.End)
	if len(lines) != 1 || lines[0].Labels["slow"] != "trace" || !slices.Equal(waitingOf(t, lines[0]), []any{"charge"}) {
		t.Errorf("lines %+v", lines)
	}
}

func TestEndTwiceIsOneJudgement(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: work}))
	lines := linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		trace.End()
		time.Sleep(work + soon)
		trace.End()
	})
	if len(lines) != 0 {
		t.Errorf("an ended run was judged again: %+v", lines)
	}
}

func TestAStepStillRunningAtTheEndIsWaiting(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"charge": soon}}))
	release, started, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	found := oneLine(t, func() {
		trace := StartTrace(context.Background(), "order")
		go func() {
			defer close(done)
			_ = trace.Step("charge", func() error {
				close(started)
				<-release
				return nil
			})
		}()
		<-started
		time.Sleep(work)
		trace.End()
		close(release)
		<-done
	})
	wantSlowStep(t, found, "charge")
	if !reflect.DeepEqual(waitingOf(t, found), []any{"charge"}) || len(finishedOf(t, found)) != 0 {
		t.Errorf("timing is %v", timingOf(t, found))
	}
}

func TestAStepThatEndsAfterTheRunIsStillJudged(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"charge": work}}))
	release, started, done := make(chan struct{}), make(chan struct{}), make(chan struct{})
	found := oneLine(t, func() {
		trace := StartTrace(context.Background(), "order")
		go func() {
			defer close(done)
			_ = trace.Step("charge", func() error {
				close(started)
				<-release
				return nil
			})
		}()
		<-started
		trace.End()
		time.Sleep(work)
		close(release)
		<-done
	})
	wantSlowStep(t, found, "charge")
}

func TestTwoStepsOfOneName(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: time.Nanosecond}))
	var found line
	found = oneLine(t, func() {
		trace := StartTrace(context.Background(), "order")
		_ = trace.Step("load", func() error {
			return trace.Step("load", takes(soon))
		})
		trace.End()
	})
	if steps := timingOf(t, found)["steps"].(map[string]any); len(steps) != 1 || steps["load"].(float64) < float64(soon.Milliseconds()) {
		t.Errorf("the inner step is the one that ended first: %v", steps)
	}

	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"load": work}}))
	lines := linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		_ = trace.Step("load", func() error {
			_ = trace.Step("load", takes(0))
			time.Sleep(work + soon)
			return nil
		})
		trace.End()
	})
	if len(lines) != 0 {
		t.Errorf("Node times only the step that ends first, so the outer one is not judged: %+v", lines)
	}
}

func TestAZeroOrNegativeLimitIsNone(t *testing.T) {
	for _, limit := range []time.Duration{0, -time.Second} {
		setUp(t, limitsOf("order", TraceLimits{WarnAfter: limit, Steps: map[string]time.Duration{"charge": limit}}))
		lines := linesOf(t, func() {
			_ = WithTrace(context.Background(), "order", func(trace *Trace) error {
				return trace.Step("charge", takes(time.Millisecond))
			})
		})
		if len(lines) != 0 {
			t.Errorf("a limit of %v wrote %+v", limit, lines)
		}
	}
}

func TestATraceWithNoLimitsWritesNothing(t *testing.T) {
	for _, config := range []Config{{AppID: "shop"}, limitsOf("another", TraceLimits{WarnAfter: time.Nanosecond})} {
		setUp(t, config)
		ran := false
		lines := linesOf(t, func() {
			_ = WithTrace(context.Background(), "order", func(trace *Trace) error {
				return trace.Step("charge", func() error {
					ran = true
					return nil
				})
			})
		})
		if !ran || len(lines) != 0 {
			t.Errorf("ran %v, lines %+v", ran, lines)
		}
	}
}

func TestATraceThatWasNeverStartedRunsItsSteps(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	declined := errors.New("declined")
	for name, trace := range map[string]*Trace{"nil": nil, "zero": {}} {
		t.Run(name, func(t *testing.T) {
			var got error
			printed := capture(t, func() {
				got = trace.Step("charge", func() error { return declined })
				trace.End()
			})
			if got != declined || len(printed.raw)+len(printed.notices) != 0 {
				t.Errorf("got %v, printed %+v", got, printed)
			}
		})
	}
}

func TestTheLimitsAreThoseOfTheStartOfTheRun(t *testing.T) {
	steps := map[string]time.Duration{"charge": ample}
	traces := map[string]TraceLimits{"order": {Steps: steps}}
	setUp(t, Config{AppID: "shop", Traces: traces})
	steps["charge"] = time.Nanosecond
	traces["order"] = TraceLimits{WarnAfter: time.Nanosecond}
	lines := linesOf(t, func() {
		trace := StartTrace(context.Background(), "order")
		InitLogger(limitsOf("order", TraceLimits{WarnAfter: time.Nanosecond}))
		_ = trace.Step("charge", takes(time.Millisecond))
		trace.End()
	})
	if len(lines) != 0 {
		t.Errorf("the run was judged by limits set after it started: %+v", lines)
	}
}

func TestATraceInACancelledRequestIsStillWritten(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{WarnAfter: soon}))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	found := oneLine(t, func() {
		_ = WithLogging(ctx, Call{FunctionName: "orders"}, func(ctx context.Context) error {
			return WithTrace(ctx, "order", func(trace *Trace) error {
				return trace.Step("charge", takes(work))
			})
		})
	})
	if found.Labels["functionName"] != "orders" || found.Labels["trace"] != "order" {
		t.Errorf("the labels are %v", found.Labels)
	}
}

func TestTheLineOfASlowRun(t *testing.T) {
	setUp(t, limitsOf("order", TraceLimits{Steps: map[string]time.Duration{"charge": 1500 * time.Microsecond}}))
	found := oneLine(t, func() {
		_ = WithTrace(context.Background(), "order", func(trace *Trace) error {
			return trace.Step("charge", takes(soon))
		})
	})
	timing := timingOf(t, found)
	if found.Message != "order slow: charge passed 1.5 ms" || timing["limitMs"] != 1.5 {
		t.Errorf("message %q, timing %v", found.Message, timing)
	}
	if elapsed := timing["elapsedMs"].(float64); elapsed != math.Trunc(elapsed) || elapsed < 20 {
		t.Errorf("elapsedMs is %v, not whole milliseconds", elapsed)
	}
	if waiting := waitingOf(t, found); waiting == nil || len(waiting) != 0 {
		t.Errorf("waiting is %v, not an empty list", waiting)
	}
	if len(found.Labels["run"]) != 26 {
		t.Errorf("run is %q", found.Labels["run"])
	}
}
