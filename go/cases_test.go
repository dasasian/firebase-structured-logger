package fsl_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

const (
	casesFolder         = "../server-cases"
	cloudRunCutsALineAt = 102_400
	labelsKey           = "logging.googleapis.com/labels"
	traceKey            = "logging.googleapis.com/trace"
)

var stepFields = map[string][]string{
	"request":              {"as", "in", "functionName", "userId", "labels", "headers"},
	"debug":                {"in", "message", "labels", "context"},
	"info":                 {"in", "message", "labels", "context"},
	"warning":              {"in", "message", "labels", "context"},
	"error":                {"in", "type", "message", "cause", "labels", "context"},
	"returns":              {"in"},
	"refuses":              {"in", "code", "status", "message"},
	"fails":                {"in", "type", "message"},
	"failsWithLoggedError": {"in"},
	"failsWithInnerError":  {"in"},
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
}

type expectedError struct {
	Message text    `json:"message"`
	Cause   *string `json:"cause"`
}

type expectedLine struct {
	Severity   string         `json:"severity"`
	Message    text           `json:"message"`
	Labels     map[string]any `json:"labels"`
	Context    any            `json:"context"`
	Error      *expectedError `json:"error"`
	Trace      any            `json:"trace"`
	ReportedAs any            `json:"reportedAs"`
}

type serverCase struct {
	Promise string `json:"promise"`
	Setup   struct {
		AppID       string       `json:"appId"`
		MinSeverity fsl.Severity `json:"minSeverity"`
		Project     string       `json:"project"`
	} `json:"setup"`
	Steps []json.RawMessage `json:"steps"`
	Lines []expectedLine    `json:"lines"`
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
		if _, isOpen := open[next.In]; next.In != "" && !isOpen {
			return nil, fmt.Errorf("%s is in the request %s, which is not open", next.Do, next.In)
		}
		if next.Do == "request" {
			open[next.As] = next.In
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
	return steps, nil
}

type openRequest struct {
	steps     chan step
	played    chan struct{}
	endedWith error
}

func logStep(t *testing.T, ctx context.Context, s step) error {
	switch s.Do {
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

func startRequest(t *testing.T, ctx context.Context, request step, requests map[string]*openRequest) {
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
					startRequest(t, ctx, next, requests)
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
					if logged := logStep(t, ctx, next); logged != nil {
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

func play(t *testing.T, steps []step) {
	requests := map[string]*openRequest{}
	for _, next := range steps {
		switch {
		case next.Do == "request" && next.In == "":
			startRequest(t, context.Background(), next, requests)
		case next.In == "":
			logStep(t, context.Background(), next)
		default:
			open := requests[next.In]
			open.steps <- next
			<-open.played
		}
	}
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
		line["error"] = written
	}
	if expected.Trace != nil {
		line["trace"] = expected.Trace
	}
	if expected.ReportedAs != nil {
		line["reportedAs"] = expected.ReportedAs
	}
	return line
}

func compare(found serverCase, steps []step, written []string) error {
	var lines []map[string]any
	logIDs := map[string]bool{}
	for i, raw := range written {
		if len(raw) >= cloudRunCutsALineAt {
			return errors.New("a line is longer than Cloud Run takes")
		}
		var line map[string]any
		if err := json.Unmarshal([]byte(raw), &line); err != nil {
			return fmt.Errorf("line %d is not JSON: %w", i+1, err)
		}
		for field := range line {
			if !slices.Contains(writtenFields, field) {
				return fmt.Errorf("a written line has the unknown field %s", field)
			}
		}
		labels := line[labelsKey].(map[string]any)
		logID, _ := labels["logId"].(string)
		if logID == "" || logIDs[logID] {
			return errors.New("every line needs a logId of its own")
		}
		logIDs[logID] = true
		delete(labels, "logId")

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
			compared["error"] = kept
		}
		if value, ok := line[traceKey]; ok {
			compared["trace"] = value
		}
		if value, ok := line["serviceContext"]; ok {
			compared["reportedAs"] = value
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
	files, err := filepath.Glob(filepath.Join(casesFolder, "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("there are no server cases to play: %v", err)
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
			fsl.InitLogger(fsl.Config{AppID: found.Setup.AppID, MinSeverity: found.Setup.MinSeverity})
			written := writtenWhile(t, func() { play(t, steps) })
			if err := compare(found, steps, written); err != nil {
				t.Errorf("%s: %v", found.Promise, err)
			}
		})
	}
}
