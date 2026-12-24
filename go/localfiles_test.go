package fsl

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

var sentBytes = []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n', 0, 255, 1}

func countedStorage(t *testing.T) *atomic.Int32 {
	t.Helper()
	requests := &atomic.Int32{}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		requests.Add(1)
		if r.Method == http.MethodGet {
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(server.Close)
	t.Setenv("STORAGE_EMULATOR_HOST", server.URL)
	return requests
}

func aDevelopmentServerWithABucket(t *testing.T) (folder string, requests *atomic.Int32) {
	t.Helper()
	folder = asADevelopmentServer(t)
	requests = countedStorage(t)
	setUp(t, Config{AppID: "shop", LogLocalDir: folder, Bucket: "no-such-bucket"})
	return folder, requests
}

func send(t *testing.T, body map[string]any) {
	t.Helper()
	sent := map[string]any{"message": "feedback", "severity": "ERROR"}
	for key, value := range body {
		sent[key] = value
	}
	encoded, err := json.Marshal(sent)
	if err != nil {
		t.Fatal(err)
	}
	answer := httptest.NewRecorder()
	NewHTTPLogHandler(Unauthenticated, HTTPLogConfig{}).ServeHTTP(answer, httptest.NewRequest("POST", "/", strings.NewReader(string(encoded))))
	if answer.Code != http.StatusNoContent {
		t.Fatal(answer.Code, answer.Body)
	}
}

func labelsIn(entry map[string]any) map[string]any { return entry["labels"].(map[string]any) }

func filesIn(t *testing.T, folder string, entry map[string]any) map[string]string {
	t.Helper()
	entryFolder := filepath.Join(folder, "attachments", labelsIn(entry)["logId"].(string))
	found, err := os.ReadDir(entryFolder)
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, file := range found {
		content, err := os.ReadFile(filepath.Join(entryFolder, file.Name()))
		if err != nil {
			t.Fatal(err)
		}
		files[file.Name()] = string(content)
	}
	return files
}

func TestFilesStayBesideTheLocalFile(t *testing.T) {
	folder, requests := aDevelopmentServerWithABucket(t)
	out := capture(t, func() {
		send(t, map[string]any{"attachments": map[string]any{"screenshot.png": base64.StdEncoding.EncodeToString(sentBytes)}})
		LogError(context.Background(), errors.New("boom"), Attachments{"screenshot.png": sentBytes})
	})
	entries := entriesIn(t, filepath.Join(folder, "dev.jsonl"))
	if len(entries) != 2 {
		t.Fatal(len(entries))
	}
	for _, entry := range entries {
		if labelsIn(entry)["hasAttachments"] != "true" || filesIn(t, folder, entry)["screenshot.png"] != string(sentBytes) {
			t.Error(entry)
		}
	}
	if requests.Load() != 0 || len(out.notices) != 0 {
		t.Error(requests.Load(), out.notices)
	}
}

func TestADeployedServerSavesFilesToStorage(t *testing.T) {
	folder, requests := aDevelopmentServerWithABucket(t)
	t.Setenv("K_SERVICE", "orders")
	capture(t, func() {
		_ = WithLogging(context.Background(), Call{}, func(ctx context.Context) error {
			LogWarn(ctx, "w", Attachments{"a": sentBytes})
			return nil
		})
	})
	if _, err := os.Stat(filepath.Join(folder, "attachments")); requests.Load() != 1 || !os.IsNotExist(err) {
		t.Error(requests.Load(), err)
	}
}

func nameCases(t *testing.T) (cases []struct{ Sent, Saved []string }) {
	t.Helper()
	file, err := os.Open("testdata/localfiles/names.jsonl")
	if err != nil {
		t.Fatal(err)
	}
	defer file.Close()
	lines := bufio.NewScanner(file)
	for lines.Scan() {
		var found struct{ Sent, Saved []string }
		if err := json.Unmarshal(lines.Bytes(), &found); err != nil {
			t.Fatal(err)
		}
		cases = append(cases, found)
	}
	return cases
}

func TestNamesFromAStranger(t *testing.T) {
	folder, _ := aDevelopmentServerWithABucket(t)
	cases := nameCases(t)
	capture(t, func() {
		for _, one := range cases {
			attachments := map[string]any{}
			for i, name := range one.Sent {
				attachments[name] = base64.StdEncoding.EncodeToString([]byte(strconv.Itoa(i)))
			}
			send(t, map[string]any{"attachments": attachments})
		}
		LogWarn(context.Background(), "case", Attachments{"Photo.png": []byte("upper"), "photo.png": []byte("lower")})
	})
	entries := entriesIn(t, filepath.Join(folder, "dev.jsonl"))
	for i, one := range cases {
		files := filesIn(t, folder, entries[i])
		for at, name := range one.Saved {
			if content, there := files[name]; !there || content != strconv.Itoa(at) || len(files) != len(one.Saved) {
				t.Errorf("%q saved as %v, not %q", one.Sent, files, one.Saved)
				break
			}
		}
	}
	var contents []string
	for _, content := range filesIn(t, folder, entries[len(cases)]) {
		contents = append(contents, content)
	}
	slices.Sort(contents)
	if !slices.Equal(contents, []string{"lower", "upper"}) {
		t.Error("two names that differ in case only:", contents)
	}
	for _, place := range []struct {
		folder string
		count  int
	}{{filepath.Join(folder, "attachments"), len(entries)}, {filepath.Dir(folder), 1}} {
		if found, _ := os.ReadDir(place.folder); len(found) != place.count {
			t.Error("something was written beside:", place.folder, len(found))
		}
	}
}

func TestAFailedSaveKeepsTheEntry(t *testing.T) {
	folder, _ := aDevelopmentServerWithABucket(t)
	os.WriteFile(filepath.Join(folder, "attachments"), []byte("a file where the folder goes"), 0o644)
	out := capture(t, func() { LogWarn(context.Background(), "not saved", Attachments{"a.txt": []byte("x")}) })
	entries := entriesIn(t, filepath.Join(folder, "dev.jsonl"))
	if len(entries) != 1 || labelsIn(entries[0])["hasAttachments"] != nil {
		t.Error(entries)
	}
	if len(out.raw) != 1 || len(out.notices) != 1 || !strings.Contains(out.notices[0], "Failed to save an attachment") {
		t.Error(out.raw, out.notices)
	}
}

func TestATooLongEntryHasNoFullCopy(t *testing.T) {
	folder, requests := aDevelopmentServerWithABucket(t)
	overBudgetWarned = &sync.Once{}
	long := strings.Repeat("y", 200_000)
	out := capture(t, func() {
		LogWarn(context.Background(), "long", Context{"text": long})
		send(t, map[string]any{"jsonPayload": map[string]any{"context": long}, "attachments": map[string]any{"a": "eA=="}})
	})
	var printed []line
	for _, raw := range out.raw {
		var parsed struct {
			Labels map[string]string `json:"logging.googleapis.com/labels"`
		}
		json.Unmarshal([]byte(raw), &parsed)
		printed = append(printed, line{Labels: parsed.Labels})
	}
	if printed[0].Labels["truncated"] != "true" || printed[0].Labels["hasAttachments"] != "" || printed[1].Labels["hasAttachments"] != "true" {
		t.Error(printed)
	}
	if want := "The full entry was saved to " + filepath.Join(folder, "dev.jsonl") + "."; !strings.Contains(out.stderr, want) {
		t.Error(out.notices)
	}
	if found, _ := os.ReadDir(filepath.Join(folder, "attachments")); len(found) != 1 || requests.Load() != 0 {
		t.Error(len(found), requests.Load())
	}
}

func TestTheReceiverAsksStorageForNoMap(t *testing.T) {
	_, requests := aDevelopmentServerWithABucket(t)
	before := sourceMaps
	t.Cleanup(func() { sourceMaps = before })
	sourceMaps = newMapStore()
	stacks := []map[string]any{
		{"stack": "Error: boom\n    at f (https://example.com/assets/app-LOCAL.js:1:10)"},
		{"nativeStack": "MyApp 0A1B2C3D-0000-0000-0000-000000000000 0x45dc"},
	}
	sendBoth := func() written {
		return capture(t, func() {
			for _, stack := range stacks {
				stack["message"], stack["name"] = "boom", "Error"
				send(t, map[string]any{"labels": map[string]any{"releaseId": "r1"}, "jsonPayload": map[string]any{"error": stack}})
			}
		})
	}
	if out := sendBoth(); requests.Load() != 0 || len(out.notices) != 0 {
		t.Error(requests.Load(), out.notices)
	}
	t.Setenv("K_SERVICE", "orders")
	if out := sendBoth(); requests.Load() == 0 || len(out.notices) == 0 {
		t.Error("a deployed server", requests.Load(), out.notices)
	}
}

func TestRotationDeletesTheFilesOfItsEntries(t *testing.T) {
	folder := asADevelopmentServer(t)
	stays := filepath.Join(folder, "attachments", "01ARZ3NDEKTSV4RRFFQ69G5FAV")
	gone := filepath.Join(folder, "attachments", "01BX5ZZKBKACTAV9WEVGEMMVRZ")
	outside := filepath.Join(filepath.Dir(folder), "keep")
	for _, made := range []string{stays, gone, outside} {
		if err := os.MkdirAll(made, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	os.WriteFile(filepath.Join(folder, "dev-2000-01-01.jsonl"), []byte("not JSON\n"+
		`{"labels":{"logId":"01BX5ZZKBKACTAV9WEVGEMMVRZ"}}`+"\n"+
		`{"labels":{"logId":"../../keep"}}`+"\n"+`{"labels":{"logId":".."}}`+"\n"), 0o644)
	for i := range maxRotatedFiles {
		os.WriteFile(filepath.Join(folder, "dev-2000-02-0"+strconv.Itoa(i+1)+".jsonl"), nil, 0o644)
	}
	os.WriteFile(filepath.Join(folder, "dev.jsonl"), []byte(strings.Repeat("{}\n", maxRecords)), 0o644)
	setUp(t, Config{LogLocalDir: folder})
	capture(t, func() { LogWarn(context.Background(), "the next") })
	for folderPath, there := range map[string]bool{stays: true, gone: false, outside: true} {
		if _, err := os.Stat(folderPath); os.IsNotExist(err) == there {
			t.Error(folderPath, err)
		}
	}
}
