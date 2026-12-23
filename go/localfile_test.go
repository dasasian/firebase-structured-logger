package fsl

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"testing"
)

func asADevelopmentServer(t *testing.T) string {
	t.Helper()
	before := runningUnderTest
	runningUnderTest = func() bool { return false }
	t.Cleanup(func() { runningUnderTest = before })
	return filepath.Join(t.TempDir(), ".fsl-logs")
}

func entriesIn(t *testing.T, file string) []map[string]any {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	var entries []map[string]any
	for text := range strings.Lines(string(data)) {
		var entry map[string]any
		if err := json.Unmarshal([]byte(text), &entry); err != nil {
			t.Fatal(err)
		}
		entries = append(entries, entry)
	}
	return entries
}

func TestTheLocalLogFile(t *testing.T) {
	folder := asADevelopmentServer(t)
	setUp(t, Config{AppID: "shop", LogLocalDir: folder})
	long := strings.Repeat("x", 200_000)
	capture(t, func() {
		_ = WithLogging(context.Background(), Call{FunctionName: "orders"}, func(ctx context.Context) error {
			LogWarn(ctx, long, Context{"items": 2})
			LogInfo(ctx, "below the floor")
			return &statusErrorWithField{"declined"}
		})
	})
	entries := entriesIn(t, filepath.Join(folder, "dev.jsonl"))
	if len(entries) != 2 {
		t.Fatalf("%d entries", len(entries))
	}
	warning, failure := entries[0], entries[1]
	if warning["message"] != long || !regexp.MustCompile(`^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$`).MatchString(warning["timestamp"].(string)) {
		t.Error("the message was shortened or the time is in another form")
	}
	if got, _ := json.Marshal(warning["jsonPayload"]); string(got) != `{"context":{"items":2}}` {
		t.Errorf("%s", got)
	}
	payload := failure["jsonPayload"].(map[string]any)["error"].(map[string]any)
	if failure["severity"] != "ERROR" || failure["labels"].(map[string]any)["functionName"] != "orders" ||
		payload["message"] != "declined" || !strings.Contains(payload["stack"].(string), "\ngoroutine ") {
		t.Errorf("%v", failure)
	}
	if ignore, err := os.ReadFile(filepath.Join(folder, ".gitignore")); string(ignore) != "*\n" || err != nil {
		t.Error("the folder is not ignored", err)
	}
}

func TestNoLocalFile(t *testing.T) {
	t.Run("in a test", func(t *testing.T) {
		folder := filepath.Join(t.TempDir(), "logs")
		setUp(t, Config{LogLocalDir: folder})
		capture(t, func() { LogError(context.Background(), errors.New("e")) })
		if _, err := os.Stat(folder); !os.IsNotExist(err) {
			t.Error("a test wrote the folder", err)
		}
	})
	t.Run("on Cloud Run", func(t *testing.T) {
		folder := asADevelopmentServer(t)
		setUp(t, Config{})
		t.Setenv("K_SERVICE", "orders")
		t.Setenv("GOOGLE_CLOUD_PROJECT", "example-project")
		InitLogger(Config{LogLocalDir: folder})
		capture(t, func() { LogError(context.Background(), errors.New("e")) })
		if _, err := os.Stat(folder); !os.IsNotExist(err) {
			t.Error("a live server wrote the folder", err)
		}
	})
}

func TestTheLocalLogFileRotates(t *testing.T) {
	folder := asADevelopmentServer(t)
	if err := os.MkdirAll(folder, 0o755); err != nil {
		t.Fatal(err)
	}
	for i := range 7 {
		os.WriteFile(filepath.Join(folder, fmt.Sprintf("dev-2000-01-0%d.jsonl", i+1)), nil, 0o644)
	}
	os.WriteFile(filepath.Join(folder, "dev.jsonl"), []byte("{}\n"), 0o644)
	os.WriteFile(filepath.Join(folder, ".gitignore"), []byte("mine"), 0o644)
	setUp(t, Config{LogLocalDir: folder})
	rotated := func() []string {
		found, _ := filepath.Glob(filepath.Join(folder, "dev-*.jsonl"))
		return found
	}
	if len(rotated()) != maxRotatedFiles || slices.ContainsFunc(rotated(), func(n string) bool { return strings.Contains(n, "01-03") }) {
		t.Error("at the start:", rotated())
	}
	if _, err := os.Stat(filepath.Join(folder, "dev.jsonl")); !os.IsNotExist(err) {
		t.Error("the current file was not put aside")
	}
	if ignore, _ := os.ReadFile(filepath.Join(folder, ".gitignore")); string(ignore) != "mine" {
		t.Error("the app's .gitignore was overwritten")
	}
	capture(t, func() {
		for range maxRecords + 1 {
			LogWarn(context.Background(), "w")
		}
	})
	if got := len(entriesIn(t, filepath.Join(folder, "dev.jsonl"))); got != 1 {
		t.Errorf("%d entries after %d", got, maxRecords+1)
	}
}

func TestTheLocalLogFileOfAProcessThatIsNoTest(t *testing.T) {
	for environment, entries := range map[string]int{"": 2, "K_SERVICE=orders": 0} {
		folder := filepath.Join(t.TempDir(), "logs")
		command := exec.Command("go", "run", "./testdata/localfileapp", folder)
		command.Env = append(os.Environ(), "K_SERVICE=", "GOOGLE_CLOUD_PROJECT=example-project")
		if environment != "" {
			command.Env = append(command.Env, environment)
		}
		if output, err := command.CombinedOutput(); err != nil {
			t.Fatalf("%v: %s", err, output)
		}
		if entries == 0 {
			if _, err := os.Stat(folder); !os.IsNotExist(err) {
				t.Errorf("%s wrote the file", environment)
			}
		} else if got := len(entriesIn(t, filepath.Join(folder, "dev.jsonl"))); got != entries {
			t.Errorf("%d entries", got)
		}
	}
}
