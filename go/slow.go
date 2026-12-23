package fsl

import (
	"context"
	"maps"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// TraceLimits is how long one kind of run may take, by [Config].Traces. A limit of zero is no
// limit.
type TraceLimits struct {
	// WarnAfter is for the whole run.
	WarnAfter time.Duration
	// Steps is for each step, by its name.
	Steps map[string]time.Duration
}

// Trace is one run of something that can be slow, from [WithTrace] or [StartTrace]. It is safe
// for steps that run in goroutines beside each other. A nil or zero Trace runs its steps and
// writes nothing.
type Trace struct {
	ctx       context.Context
	name, run string
	limits    TraceLimits
	startedAt time.Time

	mu              sync.Mutex
	finished        map[string]time.Duration
	running         []runningStep
	ended, reported bool
}

type runningStep struct {
	name      string
	startedAt time.Time
}

type slowness struct {
	slow, step     string
	elapsed, limit time.Duration
	finished       map[string]time.Duration
	waiting        []string
	stillGoing     bool
}

// StartTrace starts a run that is judged by the limits [Config].Traces has for name, as they
// are now. The app ends it, with "defer trace.End()".
//
// A run past a limit writes one WARNING, with the labels of the request in ctx, the name of
// the slow step, and the time of each finished step. A run within its limits writes nothing.
// It is judged when a step ends and when the run ends, by no timer: work that never ends is
// not reported.
func StartTrace(ctx context.Context, name string) *Trace {
	now := time.Now()
	return &Trace{
		ctx:       ctx,
		name:      name,
		run:       newLogID(now),
		limits:    currentSettings().Traces[name],
		startedAt: now,
		finished:  map[string]time.Duration{},
	}
}

// WithTrace runs work as one [Trace], which ends when work returns or panics. It returns what
// work returns, the same value. See [StartTrace] for what is written.
func WithTrace(ctx context.Context, name string, work func(*Trace) error) error {
	trace := StartTrace(ctx, name)
	defer trace.End()
	return work(trace)
}

// Step runs work and times it under name. It returns what work returns, the same value, and a
// panic of work goes on; the time is judged in both cases. After [Trace.End] work runs and is
// not timed.
//
// Give steps that run at the same time, or one inside another, names of their own. Of two
// with one name, only the one that ends first gets a time, counted from the later start.
func (t *Trace) Step(name string, work func() error) error {
	step := t.StartStep(name)
	defer step.End()
	return work()
}

// TraceStep is one step of a [Trace], from [Trace.StartStep]. A nil or zero TraceStep does
// nothing.
type TraceStep struct {
	trace *Trace
	name  string
	ended atomic.Bool
}

// StartStep starts a step that one function begins and another ends, with [TraceStep.End]. It
// is timed and judged as [Trace.Step] is. A step that is never ended says nothing of itself:
// the run is still judged when it ends. A step started after [Trace.End] is not timed.
//
// Give steps that run at the same time names of their own, as for [Trace.Step].
func (t *Trace) StartStep(name string) *TraceStep {
	if !t.startStep(name) {
		return &TraceStep{}
	}
	return &TraceStep{trace: t, name: name}
}

// End ends the step, once: a second call does nothing. A step that ends after its run is
// judged by its own limit all the same. It is safe to call from any goroutine.
func (s *TraceStep) End() {
	if s == nil || s.trace == nil || s.ended.Swap(true) {
		return
	}
	s.trace.endStep(s.name)
}

// End judges the run, once. A step still running then is listed as waiting.
func (t *Trace) End() {
	if !t.wasStarted() {
		return
	}
	defer neverBringTheServerDown()
	t.report(t.judgeEnd())
}

func (t *Trace) wasStarted() bool {
	return t != nil && t.finished != nil
}

func (t *Trace) startStep(name string) bool {
	if !t.wasStarted() {
		return false
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return false
	}
	now := time.Now()
	if i := t.indexOfRunning(name); i >= 0 {
		t.running[i].startedAt = now
	} else {
		t.running = append(t.running, runningStep{name, now})
	}
	return true
}

func (t *Trace) indexOfRunning(name string) int {
	return slices.IndexFunc(t.running, func(step runningStep) bool { return step.name == name })
}

func (t *Trace) endStep(name string) {
	defer neverBringTheServerDown()
	t.report(t.judgeStepEnd(name))
}

func (t *Trace) judgeStepEnd(name string) *slowness {
	t.mu.Lock()
	defer t.mu.Unlock()
	var found *slowness
	if i := t.indexOfRunning(name); i >= 0 {
		took := time.Since(t.running[i].startedAt)
		t.running = slices.Delete(t.running, i, i+1)
		t.finished[name] = took
		if past(took, t.limits.Steps[name]) {
			found = &slowness{slow: "step", step: name, elapsed: took, limit: t.limits.Steps[name]}
		}
	}
	if found == nil && !t.ended {
		found = t.runPastItsLimit(true)
	}
	if found == nil {
		found = t.runningStepPastItsLimit()
	}
	return t.claimTheOneLine(found)
}

func (t *Trace) judgeEnd() *slowness {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.ended {
		return nil
	}
	t.ended = true
	found := t.runPastItsLimit(false)
	if found == nil {
		found = t.runningStepPastItsLimit()
	}
	return t.claimTheOneLine(found)
}

func past(took, limit time.Duration) bool {
	return limit > 0 && took >= limit
}

func (t *Trace) runPastItsLimit(stillGoing bool) *slowness {
	if elapsed := time.Since(t.startedAt); past(elapsed, t.limits.WarnAfter) {
		return &slowness{slow: "trace", elapsed: elapsed, limit: t.limits.WarnAfter, stillGoing: stillGoing}
	}
	return nil
}

func (t *Trace) runningStepPastItsLimit() *slowness {
	for _, step := range t.running {
		if took := time.Since(step.startedAt); past(took, t.limits.Steps[step.name]) {
			return &slowness{slow: "step", step: step.name, elapsed: took, limit: t.limits.Steps[step.name], stillGoing: true}
		}
	}
	return nil
}

func (t *Trace) claimTheOneLine(found *slowness) *slowness {
	if found == nil || t.reported {
		return nil
	}
	t.reported = true
	found.finished = maps.Clone(t.finished)
	found.waiting = make([]string, 0, len(t.running))
	for _, step := range t.running {
		found.waiting = append(found.waiting, step.name)
	}
	return found
}

func (t *Trace) report(found *slowness) {
	if found == nil {
		return
	}
	limitMs := float64(found.limit) / float64(time.Millisecond)
	steps := map[string]int64{}
	for name, took := range found.finished {
		steps[name] = took.Milliseconds()
	}
	subject := ""
	if found.slow == "step" {
		subject = found.step + " "
	}
	message := t.name + " slow: " + subject + "passed " + strconv.FormatFloat(limitMs, 'f', -1, 64) + " ms"
	if found.stillGoing {
		message += ", still waiting"
	}
	LogWarn(t.ctx, message,
		Labels{"trace": t.name, "run": t.run, "slow": found.slow, "step": found.step},
		Context{"timing": map[string]any{
			"elapsedMs": found.elapsed.Milliseconds(),
			"limitMs":   limitMs,
			"steps":     steps,
			"waiting":   found.waiting,
		}})
}

func copyOfTraceLimits(limits map[string]TraceLimits) map[string]TraceLimits {
	copied := maps.Clone(limits)
	for name, one := range copied {
		one.Steps = maps.Clone(one.Steps)
		copied[name] = one
	}
	return copied
}
