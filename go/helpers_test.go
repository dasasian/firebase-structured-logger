package fsl

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type written struct {
	raw, lines, notices []string
	stdout, stderr      string
}

func capture(t *testing.T, run func()) written {
	t.Helper()
	folder := t.TempDir()
	open := func(name string) *os.File {
		file, err := os.Create(filepath.Join(folder, name))
		if err != nil {
			t.Fatal(err)
		}
		return file
	}
	out, errOut := open("out"), open("err")
	stdout, stderr := os.Stdout, os.Stderr
	restore := func() { os.Stdout, os.Stderr = stdout, stderr }
	defer restore()
	os.Stdout, os.Stderr = out, errOut
	run()
	restore()

	var result written
	for _, file := range []*os.File{out, errOut} {
		data, err := os.ReadFile(file.Name())
		if err != nil {
			t.Fatal(err)
		}
		if file == out {
			result.stdout = string(data)
		} else {
			result.stderr = string(data)
		}
		for line := range strings.Lines(string(data)) {
			line = strings.TrimSuffix(line, "\n")
			if strings.HasPrefix(line, "[fsl]") {
				result.notices = append(result.notices, line)
			} else {
				result.raw = append(result.raw, line)
			}
		}
	}
	return result
}

type line struct {
	Severity   string            `json:"severity"`
	Message    string            `json:"message"`
	Trace      string            `json:"logging.googleapis.com/trace"`
	StackTrace string            `json:"stack_trace"`
	Service    map[string]string `json:"serviceContext"`
	Context    map[string]any    `json:"context"`
	Error      *errorPayload     `json:"error"`
	Labels     map[string]string `json:"logging.googleapis.com/labels"`
}

func linesOf(t *testing.T, run func()) []line {
	t.Helper()
	var lines []line
	for _, raw := range capture(t, run).raw {
		var parsed line
		if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
			t.Fatalf("not JSON: %v: %.300s", err, raw)
		}
		lines = append(lines, parsed)
	}
	return lines
}

func oneLine(t *testing.T, run func()) line {
	t.Helper()
	lines := linesOf(t, run)
	if len(lines) != 1 {
		t.Fatalf("%d lines written, not one: %+v", len(lines), lines)
	}
	return lines[0]
}

func setUp(t *testing.T, config Config) {
	t.Helper()
	t.Setenv("K_SERVICE", "")
	t.Setenv("GCLOUD_PROJECT", "")
	t.Setenv("GOOGLE_CLOUD_PROJECT", "")
	before := settings.Load()
	t.Cleanup(func() { settings.Store(before) })
	InitLogger(config)
}

func stackFunctions(stack string) []string {
	var functions []string
	afterHeader := false
	for text := range strings.SplitSeq(stack, "\n") {
		if afterHeader && !strings.HasPrefix(text, "\t") {
			function := text[strings.LastIndex(text, "/")+1:]
			if args := strings.LastIndex(function, "("); args > 0 {
				function = function[:args]
			}
			functions = append(functions, function)
		}
		if strings.HasPrefix(text, "goroutine ") && strings.HasSuffix(text, "[running]:") {
			afterHeader = true
		}
	}
	return functions
}
