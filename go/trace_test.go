package fsl

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"
)

const (
	exampleTrace      = "105445aa7843bc8bf206b12000100000"
	otherExampleTrace = "0af7651916cd43dd8448eb211c80319c"
)

func metadataServer(t *testing.T, answer http.HandlerFunc) {
	t.Helper()
	server := httptest.NewServer(answer)
	beforeURL, beforeLookup := metadataProjectURL, lookup.Load()
	metadataProjectURL = server.URL
	lookup.Store(&projectLookup{})
	t.Cleanup(func() {
		metadataProjectURL = beforeURL
		lookup.Store(beforeLookup)
		server.Close()
	})
}

func traceOfAWarning(t *testing.T, headers http.Header) string {
	t.Helper()
	return oneLine(t, func() { LogWarn(WithTraceHeaders(context.Background(), headers), "w") }).Trace
}

func TestTheProjectComesFromTheMetadataServerAndNothingWaitsForIt(t *testing.T) {
	setUp(t, Config{})
	release := make(chan struct{})
	var asked atomic.Int32
	metadataServer(t, func(w http.ResponseWriter, r *http.Request) {
		asked.Add(1)
		if r.Header.Get("Metadata-Flavor") != "Google" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		<-release
		w.Write([]byte("example-project\n"))
	})
	t.Setenv("K_SERVICE", "orders")
	start := time.Now()
	InitLogger(Config{})
	headers := http.Header{"x-cloud-trace-context": {exampleTrace + "/1;o=1"}}
	before := traceOfAWarning(t, headers)
	if waited := time.Since(start); waited > 500*time.Millisecond {
		t.Error("waited", waited)
	}
	if before != exampleTrace {
		t.Error("before the answer:", before)
	}
	close(release)
	for deadline := time.Now().Add(2 * time.Second); lookup.Load().found.Load() == nil && time.Now().Before(deadline); {
		time.Sleep(time.Millisecond)
	}
	if after := traceOfAWarning(t, headers); after != "projects/example-project/traces/"+exampleTrace {
		t.Error("after the answer:", after)
	}
	InitLogger(Config{})
	if asked.Load() != 1 {
		t.Error("asked", asked.Load(), "times")
	}
}

func TestWhereTheProjectIsNotAskedFor(t *testing.T) {
	setUp(t, Config{})
	var asked atomic.Int32
	metadataServer(t, func(http.ResponseWriter, *http.Request) { asked.Add(1) })
	headers := http.Header{"Traceparent": {"00-" + otherExampleTrace + "-b7ad6b7169203331-01"}}
	InitLogger(Config{})
	if got := traceOfAWarning(t, headers); got != otherExampleTrace {
		t.Error("off Cloud Run:", got)
	}
	t.Setenv("K_SERVICE", "orders")
	t.Setenv("GOOGLE_CLOUD_PROJECT", "second")
	InitLogger(Config{})
	if got := traceOfAWarning(t, headers); got != "projects/second/traces/"+otherExampleTrace {
		t.Error(got)
	}
	t.Setenv("GCLOUD_PROJECT", "first")
	if got := traceOfAWarning(t, headers); got != "projects/first/traces/"+otherExampleTrace {
		t.Error(got)
	}
	time.Sleep(20 * time.Millisecond)
	if asked.Load() != 0 {
		t.Error("asked", asked.Load(), "times")
	}
}

func TestWithRequestTrace(t *testing.T) {
	setUp(t, Config{})
	handler := WithRequestTrace(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		LogWarn(r.Context(), "w")
	}))
	request := httptest.NewRequest(http.MethodGet, "/", nil)
	request.Header.Set("X-Cloud-Trace-Context", exampleTrace)
	found := oneLine(t, func() { handler.ServeHTTP(httptest.NewRecorder(), request) })
	if found.Trace != exampleTrace {
		t.Error(found.Trace)
	}
}
