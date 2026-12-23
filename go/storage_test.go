package fsl

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

type storageRequest struct {
	method, name, authorization, contentType, content string
}

// bucketFake answers each request with what answer says, 200 when it says 0.
type bucketFake struct {
	mu       sync.Mutex
	requests []storageRequest
	objects  map[string]string
	answer   func(number int, r *http.Request) int
	delay    time.Duration
	release  chan struct{}
}

func (f *bucketFake) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	content, _ := io.ReadAll(r.Body)
	name := r.URL.Query().Get("name")
	if r.Method == http.MethodGet {
		name, _ = url.PathUnescape(r.URL.EscapedPath()[strings.LastIndex(r.URL.EscapedPath(), "/o/")+3:])
	}
	f.mu.Lock()
	f.requests = append(f.requests, storageRequest{r.Method, name, r.Header.Get("Authorization"), r.Header.Get("Content-Type"), string(content)})
	number := len(f.requests)
	f.mu.Unlock()
	select {
	case <-time.After(f.delay):
	case <-f.release:
	}
	status := 0
	if f.answer != nil {
		status = f.answer(number, r)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case status != 0:
		w.WriteHeader(status)
	case r.Method == http.MethodPost:
		f.objects[name] = string(content)
	default:
		found, there := f.objects[name]
		if !there {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		io.WriteString(w, found)
	}
}

func (f *bucketFake) seen() []storageRequest {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.requests)
}

func (f *bucketFake) saved() map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	copied := map[string]string{}
	for name, content := range f.objects {
		copied[name] = content
	}
	return copied
}

func startBucket(t *testing.T, fake *bucketFake) *bucketFake {
	t.Helper()
	fake.objects, fake.release = map[string]string{}, make(chan struct{})
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	t.Cleanup(func() { close(fake.release) })
	t.Setenv("STORAGE_EMULATOR_HOST", server.URL)
	forgetMaps(t)
	warnings := warnNoBucket
	warnNoBucket = sync.OnceFunc(noticeNoBucket)
	t.Cleanup(func() { warnNoBucket = warnings })
	return fake
}

func withFile(name string) string {
	return `{"message":"m","severity":"WARNING","attachments":{` + string(encodeJSON(name)) + `:"aGVsbG8="}}`
}

func receive(t *testing.T, server *httptest.Server, body string) (written written, took time.Duration) {
	t.Helper()
	written = capture(t, func() {
		started := time.Now()
		if status, answer := post(t, server.Client(), server.URL, strings.NewReader(body)); status != 204 {
			t.Errorf("answered %d %s", status, answer)
		}
		took = time.Since(started)
	})
	return written, took
}

func TestARequestEndsAfterItsFilesAreSaved(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{delay: 300 * time.Millisecond})
	server := serve(t, openHandler())
	_, took := receive(t, server, withFile("a.json"))
	if len(fake.saved()) != 1 || took < 300*time.Millisecond {
		t.Errorf("answered after %s with %v saved", took, fake.saved())
	}
	if got := fake.seen()[0]; got.contentType != "application/json" || got.content != "hello" || got.authorization != "" {
		t.Errorf("the request to the emulator: %+v", got)
	}

	ctx, cancel := context.WithCancel(context.Background())
	capture(t, func() {
		WithLogging(ctx, Call{}, func(ctx context.Context) error {
			LogError(ctx, errors.New("m"), Attachments{"own.txt": []byte("x")})
			cancel()
			return nil
		})
	})
	if len(fake.saved()) != 2 {
		t.Errorf("a cancelled request stopped the save or did not wait for it: %v", fake.saved())
	}
	capture(t, func() {
		defer func() {
			if recover() == nil {
				t.Error("the panic did not go on")
			}
			if len(fake.saved()) != 3 {
				t.Errorf("a panic did not wait for the save: %v", fake.saved())
			}
		}()
		WithLogging(context.Background(), Call{}, func(ctx context.Context) error {
			LogWarn(ctx, "m", Attachments{"panic.txt": []byte("x")})
			panic("boom")
		})
	})
	started := time.Now()
	capture(t, func() {
		WithLogging(context.Background(), Call{}, func(context.Context) error { return nil })
	})
	if time.Since(started) > 100*time.Millisecond {
		t.Error("a request that saved nothing waited")
	}
}

func shortened(t *testing.T, limit *time.Duration) time.Duration {
	real := *limit
	*limit = 300 * time.Millisecond
	t.Cleanup(func() { *limit = real })
	return *limit
}

func TestTheWaitForASaveAndForAMapIsTenSeconds(t *testing.T) {
	if saveWaitLimit != 10*time.Second || mapReadLimit != 10*time.Second {
		t.Errorf("a save %s, a map %s", saveWaitLimit, mapReadLimit)
	}
}

func TestAStorageThatHangsHoldsTheAnswerToTheLimit(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	limit := shortened(t, &saveWaitLimit)
	startBucket(t, &bucketFake{delay: time.Hour})
	written, took := receive(t, serve(t, openHandler()), withFile("a.json"))
	if took < limit || took > limit+2*time.Second {
		t.Errorf("answered after %s", took)
	}
	if len(written.raw) != 1 || !slices.ContainsFunc(written.notices, func(n string) bool { return strings.Contains(n, "not saved in "+limit.String()) }) {
		t.Errorf("%q %q", written.raw, written.notices)
	}
}

func TestAnswerBeforeSaved(t *testing.T) {
	setUp(t, Config{Bucket: "b", Attachments: AttachmentConfig{AnswerBeforeSaved: true}})
	fake := startBucket(t, &bucketFake{delay: 500 * time.Millisecond})
	if _, took := receive(t, serve(t, openHandler()), withFile("a")); took > 400*time.Millisecond {
		t.Errorf("waited %s", took)
	}
	for deadline := time.Now().Add(3 * time.Second); len(fake.saved()) == 0; time.Sleep(20 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the file was never saved")
		}
	}
}

func TestASaveIsTriedThreeTimesForAPassingReason(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	server := serve(t, openHandler())
	for status, tries := range map[int]int{401: 1, 403: 1, 404: 1, 412: 1, 408: 3, 429: 3, 500: 3, 503: 3} {
		fake := startBucket(t, &bucketFake{answer: func(int, *http.Request) int { return status }})
		written, _ := receive(t, server, withFile("a"))
		if len(fake.seen()) != tries {
			t.Errorf("%d: %d tries, not %d", status, len(fake.seen()), tries)
		}
		if len(written.raw) != 1 || len(written.notices) != 1 || !strings.Contains(written.notices[0], "upload failed: Storage answered") {
			t.Errorf("%d: %q %q", status, written.raw, written.notices)
		}
	}
	fake := startBucket(t, &bucketFake{answer: func(number int, _ *http.Request) int {
		if number < 3 {
			return 503
		}
		return 0
	}})
	if written, _ := receive(t, server, withFile("a")); len(fake.saved()) != 1 || len(written.notices) != 0 {
		t.Errorf("the third try: %v %q", fake.saved(), written.notices)
	}
	t.Setenv("STORAGE_EMULATOR_HOST", "127.0.0.1:1")
	if written, took := receive(t, server, withFile("a")); took < time.Second || len(written.raw) != 1 || len(written.notices) != 1 {
		t.Errorf("no answer at all: %s %q", took, written.notices)
	}
}

func TestTheNameOfAnObject(t *testing.T) {
	setUp(t, Config{Bucket: "b", Attachments: AttachmentConfig{Prefix: "/own/files/"}})
	fake := startBucket(t, &bucketFake{})
	server := serve(t, openHandler())
	const name = `a b/../c é?#%&+=.txt`
	written, _ := receive(t, server, withFile(name))
	var parsed line
	json.Unmarshal([]byte(written.raw[0]), &parsed)
	want := "own/files/" + parsed.Labels["logId"] + "/" + name
	if _, there := fake.saved()[want]; !there {
		t.Errorf("saved %v, not %q", fake.saved(), want)
	}
}

func TestNoBucketIsSaidOnce(t *testing.T) {
	setUp(t, Config{})
	fake := startBucket(t, &bucketFake{})
	server := serve(t, openHandler())
	var notices []string
	for range 3 {
		written, _ := receive(t, server, withFile("a"))
		notices = append(notices, written.notices...)
		if len(written.raw) != 1 || strings.Contains(written.raw[0], "hasAttachments") {
			t.Errorf("%q", written.raw)
		}
	}
	if len(notices) != 1 || !strings.Contains(notices[0], "no bucket is named") || len(fake.seen()) != 0 {
		t.Errorf("%q", notices)
	}
}

func forgetSignIn(t *testing.T) {
	t.Helper()
	before := signIn
	signIn = &storageSignIn{}
	t.Cleanup(func() { signIn = before })
}

func TestNoSignInIsSaidOnceAndTheLineIsWritten(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	forgetSignIn(t)
	forgetMaps(t)
	t.Setenv("STORAGE_EMULATOR_HOST", "")
	t.Setenv("GOOGLE_APPLICATION_CREDENTIALS", "/no/such/key.json")
	server := serve(t, openHandler())
	body := strings.Replace(withFile("a"), `"message":"m"`, `"message":"m","jsonPayload":{"error":{"stack":"at f (https://x/none.js:1:1)"}}`, 1)
	var notices []string
	for range 3 {
		written, took := receive(t, server, body)
		notices = append(notices, written.notices...)
		if len(written.raw) != 1 || strings.Contains(written.raw[0], "hasAttachments") || took > 2*time.Second {
			t.Errorf("%s %q", took, written.raw)
		}
	}
	signInNotices := slices.DeleteFunc(slices.Clone(notices), func(n string) bool { return !strings.Contains(n, "sign-in was not found") })
	if len(signInNotices) != 1 || slices.ContainsFunc(notices, func(n string) bool { return strings.Contains(n, "upload failed") }) {
		t.Errorf("%q", notices)
	}
}

func TestTheSignInAsksForStorageOnlyAndNoTokenIsWritten(t *testing.T) {
	const token = "secret-token-4711"
	var mu sync.Mutex
	var scopes []string
	metadata := serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Metadata-Flavor", "Google")
		if strings.HasSuffix(r.URL.Path, "/token") {
			mu.Lock()
			scopes = append(scopes, r.URL.Query().Get("scopes"))
			mu.Unlock()
			io.WriteString(w, `{"access_token":"`+token+`","expires_in":3600,"token_type":"Bearer"}`)
			return
		}
		io.WriteString(w, "example")
	}))
	setUp(t, Config{Bucket: "b"})
	forgetSignIn(t)
	fake := &bucketFake{}
	startBucket(t, fake)
	endpoint := storageEndpoint
	storageEndpoint = os.Getenv("STORAGE_EMULATOR_HOST")
	t.Cleanup(func() { storageEndpoint = endpoint })
	t.Setenv("STORAGE_EMULATOR_HOST", "")
	t.Setenv("GCE_METADATA_HOST", strings.TrimPrefix(metadata.URL, "http://"))
	server := serve(t, openHandler())
	body := strings.Replace(withFile("a"), `"message":"m"`, `"message":"m","jsonPayload":{"error":{"stack":"at f (https://x/none.js:1:1)"}}`, 1)

	written, _ := receive(t, server, body)
	fake.answer = func(int, *http.Request) int { return 403 }
	refused, _ := receive(t, server, strings.Replace(body, "none.js", "other.js", 1))

	seen := fake.seen()
	if len(seen) < 2 || slices.ContainsFunc(seen, func(r storageRequest) bool { return r.authorization != "Bearer "+token }) {
		t.Errorf("Storage was not asked with the token: %+v", seen)
	}
	if len(scopes) == 0 || slices.ContainsFunc(scopes, func(s string) bool { return s != "https://www.googleapis.com/auth/devstorage.read_write" }) {
		t.Errorf("the scopes asked: %q", scopes)
	}
	all := written.stdout + written.stderr + refused.stdout + refused.stderr
	if !strings.Contains(all, "403") || strings.Contains(all, token) {
		t.Errorf("the output: %s", all)
	}
}

func TestAMapFromStorage(t *testing.T) {
	data, err := os.ReadFile("testdata/sourcemaps/minified-client.js.map")
	if err != nil {
		t.Fatal(err)
	}
	stacks := jsonLines[struct{ Browser, Stack, Readable string }](t, "testdata/sourcemaps/stacks.jsonl")
	entry := func(release string) string {
		return string(encodeJSON(objectOf("message", "m", "severity", "ERROR", "labels", objectOf("appId", "web", "releaseId", release),
			"jsonPayload", objectOf("error", objectOf("message", "m", "stack", stacks[0].Stack)))))
	}
	readable := func(w written) bool { return len(w.raw) == 1 && strings.Contains(w.raw[0], "src/client/") }
	setUp(t, Config{Bucket: "b", SourceMaps: SourceMapConfig{Prefix: "maps/"}})
	fake := startBucket(t, &bucketFake{delay: 100 * time.Millisecond})
	fake.objects["maps/r1/minified-client.js.map"] = string(data)
	inFolderWithMaps(t, nil)
	server := serve(t, openHandler())

	var together sync.WaitGroup
	written := capture(t, func() {
		for range 40 {
			together.Go(func() { post(t, server.Client(), server.URL, strings.NewReader(entry("r1"))) })
		}
		together.Wait()
	})
	if len(written.raw) != 40 || strings.Count(written.stderr, "src/client/") < 40 {
		t.Errorf("%d lines", len(written.raw))
	}
	if len(fake.seen()) != 1 {
		t.Errorf("the map was read %d times", len(fake.seen()))
	}

	for range 2 {
		missing, _ := receive(t, server, entry("r2"))
		if readable(missing) {
			t.Error("a release with no map was made readable")
		}
	}
	if len(fake.seen()) != 2 {
		t.Errorf("a map that is not there was asked for again: %d", len(fake.seen()))
	}

	for status, tries := range map[int]int{403: 1, 503: 3} {
		before := len(fake.seen())
		fake.answer = func(int, *http.Request) int { return status }
		refused, _ := receive(t, server, entry("r"+http.StatusText(status)))
		if readable(refused) || len(fake.seen())-before != tries || !strings.Contains(refused.stderr, "Failed to load Storage map") {
			t.Errorf("%d: %d tries, %q", status, len(fake.seen())-before, refused.notices)
		}
	}
}

func TestAMapThatAnswersLateDoesNotHoldTheLineForever(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	limit := shortened(t, &mapReadLimit)
	startBucket(t, &bucketFake{delay: time.Hour})
	inFolderWithMaps(t, nil)
	written, took := receive(t, serve(t, openHandler()), `{"message":"m","severity":"ERROR","jsonPayload":{"error":{"stack":"at f (https://x/a.js:1:1)"}}}`)
	if took < limit || took > limit+2*time.Second || len(written.raw) != 1 || !strings.Contains(written.raw[0], "a.js:1:1") {
		t.Errorf("%s %q", took, written.raw)
	}
}

func TestWhichMapIsUsed(t *testing.T) {
	aMap := func(source string) string {
		return `{"version":3,"sources":["` + source + `"],"names":[],"mappings":"AAAA"}`
	}
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	fake.objects["sourcemaps/old/app.js.map"] = aMap("from-storage.ts")
	inFolderWithMaps(t, map[string]string{"app.js.map": aMap("embedded.ts"), releaseMarker: " now\n"})
	read := func(release string) string {
		var got string
		capture(t, func() { got = readableStack(context.Background(), release, "at f (https://x/app.js:1:1)") })
		return got
	}
	for release, source := range map[string]string{"now": "embedded.ts", "old": "from-storage.ts", "lost": "embedded.ts"} {
		if got := read(release); !strings.Contains(got, source) {
			t.Errorf("release %s: %s, not %s", release, got, source)
		}
	}
	if seen := len(fake.seen()); seen != 2 {
		t.Errorf("%d reads", seen)
	}
}

func TestTheCacheOfMapsHasALimit(t *testing.T) {
	store := newMapStore()
	store.limit = 100
	reads := 0
	get := func(key string, there bool) {
		store.readOnce(key, func() (*sourceMap, int, bool) {
			reads++
			if !there {
				return nil, 1000, true
			}
			return &sourceMap{}, 40, true
		})
	}
	get("gone", false)
	get("a", true)
	get("b", true)
	get("a", true)
	get("c", true)
	get("a", true)
	get("gone", false)
	if reads != 4 || store.bytes != 80 {
		t.Errorf("%d reads, %d bytes", reads, store.bytes)
	}
	get("b", true)
	if reads != 5 {
		t.Error("the map used longest ago was not the one dropped")
	}
}

func TestManyEntriesAtOnceWithFiles(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	server := serve(t, openHandler())
	var together sync.WaitGroup
	written := capture(t, func() {
		for range 50 {
			together.Go(func() {
				post(t, server.Client(), server.URL, strings.NewReader(`{"message":"m","severity":"WARNING","attachments":{"a":"`+
					base64.StdEncoding.EncodeToString([]byte("one"))+`","b":"dHdv"}}`))
			})
		}
		together.Wait()
	})
	if len(written.raw) != 50 || len(fake.saved()) != 100 {
		t.Errorf("%d lines, %d files", len(written.raw), len(fake.saved()))
	}
}

func TestAShortenedLineOfTheServersOwnSavesTheFullCopy(t *testing.T) {
	setUp(t, Config{AppID: "app", Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	overBudgetWarned = &sync.Once{}
	written := capture(t, func() {
		WithLogging(context.Background(), Call{}, func(ctx context.Context) error {
			LogError(ctx, errors.New("m"), Context{"big": strings.Repeat("x", 100_000)})
			return nil
		})
	})
	var parsed line
	json.Unmarshal([]byte(written.raw[0]), &parsed)
	name := "logAttachments/" + parsed.Labels["logId"] + "/fsl-overflow.json"
	var full line
	json.Unmarshal([]byte(fake.saved()[name]), &full)
	if parsed.Labels["truncated"] != "true" || parsed.Labels["hasAttachments"] != "true" || len(full.Context["big"].(string)) != 100_000 {
		t.Errorf("labels %v, saved %d names", parsed.Labels, len(fake.saved()))
	}
	if !strings.Contains(written.stderr, "The full entry was saved to "+name) {
		t.Errorf("%q", written.notices)
	}
}

func TestAMapIsStillReadForARequestThatIsGone(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	fake.objects["sourcemaps/r1/app.js.map"] = `{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}`
	inFolderWithMaps(t, nil)
	gone, cancel := context.WithCancel(context.Background())
	cancel()
	var got string
	capture(t, func() { got = readableStack(gone, "r1", "at f (https://x/app.js:1:1)") })
	if !strings.Contains(got, "a.ts") {
		t.Errorf("a cancelled request lost the map: %q", got)
	}
}
