package fsl_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

type fakeStorage struct {
	mu     sync.Mutex
	saved  map[string]string
	stored map[string]string
	fail   bool
}

// startFakeStorage serves the two requests fsl makes and points the logger at them.
func startFakeStorage(t *testing.T, fail bool) *fakeStorage {
	fake := &fakeStorage{saved: map[string]string{}, stored: map[string]string{}, fail: fail}
	server := httptest.NewServer(fake)
	t.Cleanup(server.Close)
	t.Setenv("STORAGE_EMULATOR_HOST", server.URL)
	return fake
}

func (f *fakeStorage) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	content, _ := io.ReadAll(r.Body)
	time.Sleep(50 * time.Millisecond)
	f.mu.Lock()
	defer f.mu.Unlock()
	switch {
	case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/upload/storage/v1/b/case-bucket/o"):
		if f.fail {
			http.Error(w, "the case says that saving fails", http.StatusServiceUnavailable)
			return
		}
		f.saved[r.URL.Query().Get("name")] = string(content)
	case r.Method == http.MethodGet:
		name, _ := url.PathUnescape(strings.TrimPrefix(r.URL.EscapedPath(), "/storage/v1/b/case-bucket/o/"))
		found, there := f.saved[name]
		if !there {
			found, there = f.stored[name]
		}
		if !there {
			http.NotFound(w, r)
			return
		}
		io.WriteString(w, found)
	default:
		http.Error(w, "not a request of fsl", http.StatusBadRequest)
	}
}

func (f *fakeStorage) objects() map[string]string {
	f.mu.Lock()
	defer f.mu.Unlock()
	copied := map[string]string{}
	for name, content := range f.saved {
		copied[name] = content
	}
	return copied
}
