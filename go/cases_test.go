package fsl_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"maps"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

const (
	casesFolder         = "../server-cases"
	cloudRunCutsALineAt = 102_400
	labelsKey           = "logging.googleapis.com/labels"
	traceKey            = "logging.googleapis.com/trace"
)

var stepFields = map[string][]string{
	"request":              {"as", "in", "functionName", "userId", "labels", "headers", "web"},
	"debug":                {"in", "message", "labels", "context"},
	"info":                 {"in", "message", "labels", "context"},
	"warning":              {"in", "message", "labels", "context"},
	"error":                {"in", "type", "message", "cause", "labels", "context"},
	"returns":              {"in"},
	"refuses":              {"in", "code", "status", "message"},
	"fails":                {"in", "type", "message"},
	"failsWithLoggedError": {"in"},
	"failsWithInnerError":  {"in"},
	"trace":                {"in", "as", "name"},
	"step":                 {"in", "trace", "name", "takes", "type", "message", "goesOn", "startStep"},
	"wait":                 {"in", "ms"},
	"end":                  {"in", "trace"},
	"receive":              {"entry", "body", "headers", "authorized", "answer"},
	"preflight":            {"asks", "authorized", "answer"},
}

var endsARequest = []string{"returns", "refuses", "fails", "failsWithLoggedError", "failsWithInnerError"}

var writtenFields = []string{"severity", "message", labelsKey, traceKey, "stack_trace", "serviceContext", "error", "context"}

type text string

func (t *text) UnmarshalJSON(data []byte) error {
	var plain string
	if json.Unmarshal(data, &plain) == nil {
		*t = text(plain)
		return nil
	}
	var repeated struct {
		Repeat string `json:"repeat"`
		Times  int    `json:"times"`
		Then   string `json:"then"`
	}
	if err := decodeStrictly(data, &repeated); err != nil {
		return err
	}
	*t = text(strings.Repeat(repeated.Repeat, repeated.Times) + repeated.Then)
	return nil
}

type step struct {
	Do           string            `json:"do"`
	As           string            `json:"as"`
	In           string            `json:"in"`
	FunctionName string            `json:"functionName"`
	UserID       string            `json:"userId"`
	Labels       fsl.Labels        `json:"labels"`
	Headers      map[string]string `json:"headers"`
	Context      fsl.Context       `json:"context"`
	Message      text              `json:"message"`
	Type         string            `json:"type"`
	Cause        string            `json:"cause"`
	Code         string            `json:"code"`
	Status       int               `json:"status"`
	Entry        any               `json:"entry"`
	Body         *text             `json:"body"`
	Authorized   *bool             `json:"authorized"`
	Answer       int               `json:"answer"`
	Asks         string            `json:"asks"`
	Trace        string            `json:"trace"`
	Name         string            `json:"name"`
	Takes        int               `json:"takes"`
	Ms           int               `json:"ms"`
	GoesOn       bool              `json:"goesOn"`
	StartStep    bool              `json:"startStep"`
	Web          bool              `json:"web"`
}

type expectedFile struct {
	Line   int            `json:"line"`
	Name   string         `json:"name"`
	Text   *string        `json:"text"`
	Fields map[string]any `json:"fields"`
}

type expectedError struct {
	Message       text    `json:"message"`
	Cause         *string `json:"cause"`
	Stack         *string `json:"stack"`
	NativeStack   *string `json:"nativeStack"`
	ReadableStack *string `json:"readableStack"`
}

type expectedLine struct {
	Severity   string         `json:"severity"`
	Message    text           `json:"message"`
	Labels     map[string]any `json:"labels"`
	Context    any            `json:"context"`
	Error      *expectedError `json:"error"`
	Trace      any            `json:"trace"`
	ReportedAs any            `json:"reportedAs"`
	Fields     map[string]any `json:"fields"`
}

type caseLimits struct {
	WarnAfterMs int            `json:"warnAfterMs"`
	Steps       map[string]int `json:"steps"`
}

func traceLimitsOf(listed map[string]caseLimits) map[string]fsl.TraceLimits {
	milliseconds := func(count int) time.Duration { return time.Duration(count) * time.Millisecond }
	limits := map[string]fsl.TraceLimits{}
	for name, one := range listed {
		steps := map[string]time.Duration{}
		for step, limit := range one.Steps {
			steps[step] = milliseconds(limit)
		}
		limits[name] = fsl.TraceLimits{WarnAfter: milliseconds(one.WarnAfterMs), Steps: steps}
	}
	return limits
}

type serverCase struct {
	Promise string `json:"promise"`
	Setup   struct {
		AppID       string       `json:"appId"`
		Labels      fsl.Labels   `json:"labels"`
		MinSeverity fsl.Severity `json:"minSeverity"`
		Project     string       `json:"project"`
		Saves       string       `json:"saves"`

		Traces map[string]caseLimits `json:"traces"`
	} `json:"setup"`
	Stored map[string]json.RawMessage `json:"stored"`
	Steps  []json.RawMessage          `json:"steps"`
	Lines  []expectedLine             `json:"lines"`
	Files  *[]expectedFile            `json:"files"`
}

type PaymentError struct{ said, cause string }

func (e *PaymentError) Error() string { return e.said }

func (e *PaymentError) Unwrap() error {
	if e.cause == "" {
		return nil
	}
	return errors.New(e.cause)
}

type StockError struct{ PaymentError }

type refusal struct {
	code    string
	status  int
	message string
}

func (r *refusal) Error() string { return r.message }

func refusalOf(err error) (string, int, bool) {
	var found *refusal
	if errors.As(err, &found) {
		return found.code, found.status, true
	}
	return "", 0, false
}

func errorOfType(t *testing.T, kind, message, cause string) error {
	switch kind {
	case "PaymentError":
		return &PaymentError{message, cause}
	case "StockError":
		return &StockError{PaymentError{message, cause}}
	}
	t.Fatalf("the runner has no error of type %s", kind)
	return nil
}

func decodeStrictly(data []byte, into any) error {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	return decoder.Decode(into)
}

func stepsOf(found serverCase) ([]step, error) {
	var steps []step
	open := map[string]string{}
	traces, unended := map[string]bool{}, map[string]bool{}
	for _, raw := range found.Steps {
		var fields map[string]any
		var next step
		if err := errors.Join(json.Unmarshal(raw, &fields), decodeStrictly(raw, &next)); err != nil {
			return nil, err
		}
		known, ok := stepFields[next.Do]
		if !ok {
			return nil, fmt.Errorf("unknown step %q", next.Do)
		}
		for field := range fields {
			if field != "do" && !slices.Contains(known, field) {
				return nil, fmt.Errorf("%s has the unknown field %s", next.Do, field)
			}
		}
		if next.Do == "receive" || next.Do == "preflight" {
			steps = append(steps, next)
			continue
		}
		if _, isOpen := open[next.In]; next.In != "" && !isOpen {
			return nil, fmt.Errorf("%s is in the request %s, which is not open", next.Do, next.In)
		}
		if next.Do == "request" {
			open[next.As] = next.In
		}
		if next.Do == "trace" {
			traces[next.As], unended[next.As] = true, true
		}
		if (next.Do == "step" || next.Do == "end") && !traces[next.Trace] {
			return nil, fmt.Errorf("%s is of the trace %s, which never started", next.Do, next.Trace)
		}
		if next.StartStep && next.Type != "" {
			return nil, fmt.Errorf("the step %s begins with startStep, which has no error", next.Name)
		}
		if next.Do == "end" {
			delete(unended, next.Trace)
		}
		if slices.Contains(endsARequest, next.Do) {
			if slices.Contains(slices.Collect(maps.Values(open)), next.In) {
				return nil, fmt.Errorf("the request %s ends while one inside it is open", next.In)
			}
			delete(open, next.In)
		}
		steps = append(steps, next)
	}
	if len(open) > 0 {
		return nil, fmt.Errorf("the requests %v never end", open)
	}
	if len(unended) > 0 {
		return nil, fmt.Errorf("the traces %v never end", unended)
	}
	return steps, nil
}

type openRequest struct {
	steps     chan step
	played    chan struct{}
	endedWith error
}

type startedTraces map[string]*fsl.Trace

var stepsGoingOn sync.WaitGroup

func runStep(t *testing.T, traces startedTraces, s step) {
	var failure error
	if s.Type != "" {
		failure = errorOfType(t, s.Type, string(s.Message), "")
	}
	trace := traces[s.Trace]
	underWay := make(chan struct{})
	work := func() error {
		close(underWay)
		time.Sleep(time.Duration(s.Takes) * time.Millisecond)
		return failure
	}
	run := func() {
		if s.StartStep {
			step := trace.StartStep(s.Name)
			_ = work()
			step.End()
			return
		}
		received := trace.Step(s.Name, work)
		if received != failure {
			t.Errorf("the caller of the step %s got %v, not its own %v", s.Name, received, failure)
		}
	}
	if !s.GoesOn {
		run()
		return
	}
	stepsGoingOn.Go(run)
	<-underWay
}

func playStep(t *testing.T, ctx context.Context, traces startedTraces, s step) error {
	switch s.Do {
	case "trace":
		traces[s.As] = fsl.StartTrace(ctx, s.Name)
	case "step":
		runStep(t, traces, s)
	case "wait":
		time.Sleep(time.Duration(s.Ms) * time.Millisecond)
	case "end":
		traces[s.Trace].End()
	case "debug":
		fsl.LogDebug(ctx, string(s.Message), s.Labels, s.Context)
	case "info":
		fsl.LogInfo(ctx, string(s.Message), s.Labels, s.Context)
	case "warning":
		fsl.LogWarn(ctx, string(s.Message), s.Labels, s.Context)
	case "error":
		err := errorOfType(t, s.Type, string(s.Message), s.Cause)
		fsl.LogError(ctx, err, s.Labels, s.Context)
		return err
	default:
		t.Errorf("the step %s cannot happen outside a request", s.Do)
	}
	return nil
}

func startRequest(t *testing.T, ctx context.Context, request step, requests map[string]*openRequest, traces startedTraces) {
	open := &openRequest{steps: make(chan step), played: make(chan struct{})}
	requests[request.As] = open
	headers := http.Header{}
	for name, value := range request.Headers {
		headers.Set(name, value)
	}
	call := fsl.Call{FunctionName: request.FunctionName, UserID: request.UserID, Labels: request.Labels, RefusalOf: refusalOf}
	go func() {
		var thrown error
		received := fsl.WithLogging(fsl.WithTraceHeaders(ctx, headers), call, func(ctx context.Context) error {
			var lastLogged error
			var inside *openRequest
			open.played <- struct{}{}
			for next := range open.steps {
				switch next.Do {
				case "request":
					startRequest(t, ctx, next, requests, traces)
					inside = requests[next.As]
				case "returns":
					return nil
				case "refuses":
					thrown = &refusal{next.Code, next.Status, string(next.Message)}
					return thrown
				case "fails":
					thrown = errorOfType(t, next.Type, string(next.Message), "")
					return thrown
				case "failsWithLoggedError":
					thrown = lastLogged
					return thrown
				case "failsWithInnerError":
					thrown = inside.endedWith
					return thrown
				default:
					if logged := playStep(t, ctx, traces, next); logged != nil {
						lastLogged = logged
					}
				}
				open.played <- struct{}{}
			}
			return nil
		})
		if received != thrown {
			t.Errorf("the caller of %s got %v, not the handler's own %v", request.As, received, thrown)
		}
		open.endedWith = thrown
		open.played <- struct{}{}
	}()
	<-open.played
}

func expandRepeats(value any) any {
	switch known := value.(type) {
	case []any:
		for i, item := range known {
			known[i] = expandRepeats(item)
		}
	case map[string]any:
		if repeat, isText := known["repeat"].(string); isText {
			times, _ := known["times"].(float64)
			then, _ := known["then"].(string)
			return strings.Repeat(repeat, int(times)) + then
		}
		for key, item := range known {
			known[key] = expandRepeats(item)
		}
	}
	return value
}

func sendToReceiver(t *testing.T, next step) {
	t.Helper()
	authorize := fsl.Unauthenticated
	if next.Authorized != nil && !*next.Authorized {
		authorize = func(*http.Request) bool { return false }
	}
	server := httptest.NewServer(fsl.NewHTTPLogHandler(authorize, fsl.HTTPLogConfig{}))
	defer server.Close()
	method, body := http.MethodPost, ""
	switch {
	case next.Do == "preflight":
		method = http.MethodOptions
	case next.Body != nil:
		body = string(*next.Body)
	default:
		encoded, err := json.Marshal(expandRepeats(next.Entry))
		if err != nil {
			t.Fatal(err)
		}
		body = string(encoded)
	}
	request, err := http.NewRequest(method, server.URL, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	for name, value := range next.Headers {
		request.Header.Set(name, value)
	}
	if next.Do == "preflight" {
		request.Header.Set("Access-Control-Request-Headers", next.Asks)
	}
	response, err := server.Client().Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	answered, _ := io.ReadAll(response.Body)
	if response.StatusCode != next.Answer {
		t.Errorf("answered %d, not %d: %s", response.StatusCode, next.Answer, answered)
	}
	if next.Do != "preflight" {
		return
	}
	allowed := strings.Split(strings.ReplaceAll(strings.ToLower(response.Header.Get("Access-Control-Allow-Headers")), " ", ""), ",")
	for _, asked := range strings.Split(strings.ReplaceAll(strings.ToLower(next.Asks), " ", ""), ",") {
		if !slices.Contains(allowed, asked) {
			t.Errorf("the preflight does not allow %s", asked)
		}
	}
}

func play(t *testing.T, steps []step, storage *fakeStorage, savedByAnAnswer map[string]string) {
	requests := map[string]*openRequest{}
	traces := startedTraces{}
	for _, next := range steps {
		switch {
		case next.Do == "receive" || next.Do == "preflight":
			sendToReceiver(t, next)
			if storage != nil {
				maps.Copy(savedByAnAnswer, storage.objects())
			}
		case next.Do == "request" && next.In == "":
			startRequest(t, context.Background(), next, requests, traces)
		case next.In == "":
			playStep(t, context.Background(), traces, next)
		default:
			open := requests[next.In]
			open.steps <- next
			<-open.played
		}
	}
	stepsGoingOn.Wait()
}

func writtenWhile(t *testing.T, run func()) []string {
	t.Helper()
	captured, err := os.Create(filepath.Join(t.TempDir(), "written"))
	if err != nil {
		t.Fatal(err)
	}
	stdout, stderr := os.Stdout, os.Stderr
	os.Stdout, os.Stderr = captured, captured
	defer func() { os.Stdout, os.Stderr = stdout, stderr }()
	run()
	os.Stdout, os.Stderr = stdout, stderr
	written, err := os.ReadFile(captured.Name())
	if err != nil {
		t.Fatal(err)
	}
	var lines []string
	for line := range strings.Lines(string(written)) {
		if !strings.HasPrefix(line, "[fsl]") {
			lines = append(lines, strings.TrimRight(line, "\n"))
		}
	}
	return lines
}

func comparable(expected expectedLine) map[string]any {
	line := map[string]any{"severity": expected.Severity, "message": string(expected.Message), "labels": expected.Labels}
	if expected.Context != nil {
		line["context"] = expected.Context
	}
	if expected.Error != nil {
		written := map[string]any{"message": string(expected.Error.Message)}
		if expected.Error.Cause != nil {
			written["cause"] = *expected.Error.Cause
		}
		for name, value := range map[string]*string{
			"stack": expected.Error.Stack, "nativeStack": expected.Error.NativeStack, "readableStack": expected.Error.ReadableStack,
		} {
			if value != nil {
				written[name] = *value
			}
		}
		line["error"] = written
	}
	if expected.Trace != nil {
		line["trace"] = expected.Trace
	}
	if expected.ReportedAs != nil {
		line["reportedAs"] = expected.ReportedAs
	}
	if expected.Fields != nil {
		line["fields"] = expandRepeats(expected.Fields)
	}
	return line
}

func compareFiles(expected []expectedFile, written []string, saved map[string]string) error {
	var paths []string
	for _, file := range expected {
		var line map[string]any
		if file.Line > len(written) {
			return fmt.Errorf("there is no line %d for %s", file.Line, file.Name)
		}
		if err := json.Unmarshal([]byte(written[file.Line-1]), &line); err != nil {
			return err
		}
		paths = append(paths, fmt.Sprintf("logAttachments/%s/%s", line[labelsKey].(map[string]any)["logId"], file.Name))
	}
	if found := slices.Sorted(maps.Keys(saved)); !slices.Equal(found, slices.Sorted(slices.Values(paths))) {
		return fmt.Errorf("saved by the answer: %v; expected: %v", found, paths)
	}
	for i, file := range expected {
		if file.Text != nil && saved[paths[i]] != *file.Text {
			return fmt.Errorf("%s holds something else", file.Name)
		}
		var content map[string]any
		if file.Fields != nil {
			if err := json.Unmarshal([]byte(saved[paths[i]]), &content); err != nil {
				return err
			}
		}
		for field, value := range file.Fields {
			if !reflect.DeepEqual(content[field], expandRepeats(value)) {
				return fmt.Errorf("%s has another %s", file.Name, field)
			}
		}
	}
	return nil
}

func withinItsRange(written, expected any) any {
	asRange, ok := expected.(map[string]any)
	atLeast, hasLow := asRange["atLeast"].(float64)
	under, hasHigh := asRange["under"].(float64)
	number, isNumber := written.(float64)
	if ok && len(asRange) == 2 && hasLow && hasHigh && isNumber && number == math.Trunc(number) && number >= atLeast && number < under {
		return expected
	}
	return written
}

func judgeMeasuredTimes(written map[string]any, expected expectedLine, runs map[string]bool) error {
	context, _ := written["context"].(map[string]any)
	timing, _ := context["timing"].(map[string]any)
	listedContext, _ := expected.Context.(map[string]any)
	listed, _ := listedContext["timing"].(map[string]any)
	if timing == nil || listed == nil {
		return nil
	}
	labels := written[labelsKey].(map[string]any)
	run, _ := labels["run"].(string)
	if run == "" || runs[run] {
		return errors.New("every line of a slow run needs a run of its own")
	}
	runs[run] = true
	delete(labels, "run")
	timing["elapsedMs"] = withinItsRange(timing["elapsedMs"], listed["elapsedMs"])
	steps, _ := timing["steps"].(map[string]any)
	listedSteps, _ := listed["steps"].(map[string]any)
	for name := range steps {
		steps[name] = withinItsRange(steps[name], listedSteps[name])
	}
	return nil
}

func compare(found serverCase, steps []step, written []string) error {
	var lines []map[string]any
	logIDs, runs := map[string]bool{}, map[string]bool{}
	for i, raw := range written {
		if len(raw) >= cloudRunCutsALineAt {
			return errors.New("a line is longer than Cloud Run takes")
		}
		var line map[string]any
		if err := json.Unmarshal([]byte(raw), &line); err != nil {
			return fmt.Errorf("line %d is not JSON: %w", i+1, err)
		}
		others := map[string]any{}
		for field, value := range line {
			if !slices.Contains(writtenFields, field) {
				others[field] = value
			}
		}
		labels := line[labelsKey].(map[string]any)
		logID, _ := labels["logId"].(string)
		if logID == "" || logIDs[logID] {
			return errors.New("every line needs a logId of its own")
		}
		logIDs[logID] = true
		delete(labels, "logId")
		if i < len(found.Lines) {
			if err := judgeMeasuredTimes(line, found.Lines[i], runs); err != nil {
				return err
			}
		}

		isRefusal := slices.ContainsFunc(steps, func(s step) bool { return s.Do == "refuses" && string(s.Message) == line["message"] })
		kind, hasType := labels["errorType"].(string)
		listed := i < len(found.Lines) && found.Lines[i].Labels["errorType"] != nil
		switch {
		case isRefusal && !hasType:
			return fmt.Errorf("line %d has no errorType", i+1)
		case hasType && listed:
			labels["errorType"] = kind[strings.LastIndex(kind, ".")+1:]
		case hasType && isRefusal:
			delete(labels, "errorType")
		}

		if (line["serviceContext"] == nil) != (line["stack_trace"] == nil) {
			return errors.New("a stack_trace and a serviceContext go together")
		}
		compared := map[string]any{"severity": line["severity"], "message": line["message"], "labels": labels}
		if value, ok := line["context"]; ok {
			compared["context"] = value
		}
		if payload, ok := line["error"].(map[string]any); ok {
			kept := map[string]any{"message": payload["message"]}
			if cause, ok := payload["cause"]; ok {
				kept["cause"] = cause
			}
			var listed expectedError
			if i < len(found.Lines) && found.Lines[i].Error != nil {
				listed = *found.Lines[i].Error
			}
			if stack, ok := line["stack_trace"]; listed.Stack != nil && ok {
				kept["stack"] = stack
			} else if listed.Stack != nil {
				kept["stack"] = payload["stack"]
			}
			if listed.NativeStack != nil {
				kept["nativeStack"] = payload["nativeStack"]
			}
			if readable, ok := payload["readableStack"]; ok {
				kept["readableStack"] = readable
			}
			compared["error"] = kept
		}
		if value, ok := line[traceKey]; ok {
			compared["trace"] = value
		}
		if value, ok := line["serviceContext"]; ok {
			compared["reportedAs"] = value
		}
		if len(others) > 0 {
			compared["fields"] = others
		}
		lines = append(lines, compared)
	}
	var expected []map[string]any
	for _, line := range found.Lines {
		expected = append(expected, comparable(line))
	}
	if !reflect.DeepEqual(lines, expected) {
		got, _ := json.Marshal(lines)

		want, _ := json.Marshal(expected)
		return fmt.Errorf("\n written:  %.1500s\n expected: %.1500s", got, want)
	}
	return nil
}

func TestServerCases(t *testing.T) {
	var files []string
	for _, folder := range []string{casesFolder, filepath.Join(casesFolder, "receiver")} {
		found, err := filepath.Glob(filepath.Join(folder, "*.json"))
		if err != nil || len(found) == 0 {
			t.Fatalf("there are no server cases to play in %s: %v", folder, err)
		}
		files = append(files, found...)
	}
	for _, file := range files {
		t.Run(filepath.Base(file), func(t *testing.T) {
			data, err := os.ReadFile(file)
			if err != nil {
				t.Fatal(err)
			}
			var found serverCase
			if err := decodeStrictly(data, &found); err != nil {
				t.Fatal(err)
			}
			if found.Promise == "" || found.Setup.AppID == "" || found.Steps == nil || found.Lines == nil {
				t.Fatal("a case has a promise, a setup with an appId, steps and lines")
			}
			steps, err := stepsOf(found)
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("K_SERVICE", "")
			t.Setenv("GCLOUD_PROJECT", "")
			t.Setenv("GOOGLE_CLOUD_PROJECT", found.Setup.Project)
			config := fsl.Config{AppID: found.Setup.AppID, Labels: found.Setup.Labels, MinSeverity: found.Setup.MinSeverity, Traces: traceLimitsOf(found.Setup.Traces)}
			var storage *fakeStorage
			if found.Files != nil {
				storage = startFakeStorage(t, found.Setup.Saves == "fail")
				config.Bucket = "case-bucket"
				for name, content := range found.Stored {
					storage.stored[name] = string(content)
				}
			}
			if found.Stored != nil && found.Files == nil {
				t.Fatal("stored needs a bucket, which files gives")
			}
			fsl.InitLogger(config)
			fsl.ForgetMaps(t)
			savedByAnAnswer := map[string]string{}
			written := writtenWhile(t, func() { play(t, steps, storage, savedByAnAnswer) })
			if found.Files != nil {
				if err := compareFiles(*found.Files, written, savedByAnAnswer); err != nil {
					t.Errorf("%s: %v", found.Promise, err)
				}
			}
			if err := compare(found, steps, written); err != nil {
				t.Errorf("%s: %v", found.Promise, err)
			}
		})
	}
}
