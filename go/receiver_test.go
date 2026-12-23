package fsl

import (
	"bufio"
	"bytes"
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"testing/iotest"
	"time"
)

const anEntry = `{"message":"hello","severity":"WARNING","labels":{"appId":"web"}}`

func serve(t *testing.T, handler http.Handler) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return server
}

func openHandler() http.Handler { return NewHTTPLogHandler(Unauthenticated, HTTPLogConfig{}) }

func post(t *testing.T, client *http.Client, address string, body io.Reader) (int, string) {
	t.Helper()
	response, err := client.Post(address, "", body)
	if err != nil {
		t.Error(err)
		return 0, ""
	}
	defer response.Body.Close()
	answer, _ := io.ReadAll(response.Body)
	return response.StatusCode, string(answer)
}

// sendRaw sends exactly these bytes and gives the status line that comes back, if any.
func sendRaw(t *testing.T, server *httptest.Server, sent string, wait time.Duration) string {
	t.Helper()
	connection, err := net.Dial("tcp", server.Listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	defer connection.Close()
	io.WriteString(connection, sent)
	connection.SetReadDeadline(time.Now().Add(wait))
	status, _ := bufio.NewReader(connection).ReadString('\n')
	return strings.TrimSpace(status)
}

func head(length int) string {
	return "POST / HTTP/1.1\r\nHost: x\r\nContent-Length: " + strconv.Itoa(length) + "\r\n\r\n"
}

func paddedTo(size int) string { return anEntry + strings.Repeat(" ", size-len(anEntry)) }

type unsized struct{ io.Reader }

func TestTheSizeLimit(t *testing.T) {
	setUp(t, Config{})
	server := serve(t, openHandler())
	const limit = defaultMaxBodyBytes
	var status int
	written := capture(t, func() {
		status, _ = post(t, server.Client(), server.URL, strings.NewReader(paddedTo(limit)))
	})
	if status != 204 || len(written.raw) != 1 {
		t.Errorf("exactly the limit: %d, %d lines", status, len(written.raw))
	}
	written = capture(t, func() {
		if got := sendRaw(t, server, head(limit+1), 3*time.Second); got != "HTTP/1.1 413 Request Entity Too Large" {
			t.Errorf("a declared length over the limit, before any body: %q", got)
		}
		for _, size := range []int{limit + 1, 3 * limit} {
			for name, body := range map[string]io.Reader{
				"declared": strings.NewReader(paddedTo(size)), "chunked": unsized{strings.NewReader(paddedTo(size))},
			} {
				status, answer := post(t, server.Client(), server.URL, body)
				if status != 413 || answer != `{"error":"The request body is over 10 MB"}` {
					t.Errorf("%s %d: %d %s", name, size, status, answer)
				}
			}
		}
	})
	if len(written.raw) != 0 {
		t.Errorf("written: %.300q", written.raw)
	}
	small := serve(t, NewHTTPLogHandler(Unauthenticated, HTTPLogConfig{MaxBodyBytes: 10}))
	if status, answer := post(t, small.Client(), small.URL, strings.NewReader(anEntry)); status != 413 || !strings.Contains(answer, "over 10 bytes") {
		t.Errorf("a limit of its own: %d %s", status, answer)
	}
	outer := serve(t, http.MaxBytesHandler(openHandler(), 10))
	if status, _ := post(t, outer.Client(), outer.URL, unsized{strings.NewReader(anEntry)}); status != 413 {
		t.Errorf("under http.MaxBytesHandler: %d", status)
	}
}

func TestAStrangerIsRefusedBeforeTheBodyIsRead(t *testing.T) {
	setUp(t, Config{})
	for name, authorize := range map[string]func(*http.Request) bool{
		"says no": func(*http.Request) bool { return false },
		"panics":  func(*http.Request) bool { panic("no token") },
		"is nil":  nil,
	} {
		handler := NewHTTPLogHandler(authorize, HTTPLogConfig{})
		server := serve(t, handler)
		written := capture(t, func() {
			if got := sendRaw(t, server, head(1000), 3*time.Second); got != "HTTP/1.1 401 Unauthorized" {
				t.Errorf("%s, before any body: %q", name, got)
			}
			if status, _ := post(t, server.Client(), server.URL, strings.NewReader(anEntry)); status != 401 {
				t.Errorf("%s: %d", name, status)
			}
		})
		if status, _ := post(t, server.Client(), server.URL, strings.NewReader(paddedTo(3*1024*1024))); status != 401 {
			t.Errorf("%s with a large body: %d", name, status)
		}
		if len(written.raw) != 0 {
			t.Errorf("%s: lines %q", name, written.raw)
		}
	}
}

func TestAConnectionThatDropsAndAWrongLength(t *testing.T) {
	setUp(t, Config{})
	ended := make(chan struct{}, 10)
	handler := openHandler()
	server := serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		handler.ServeHTTP(w, r)
		ended <- struct{}{}
	}))
	written := capture(t, func() {
		for name, sent := range map[string]string{
			"half a body, then gone":            head(len(anEntry)) + anEntry[:20],
			"a length longer than what follows": head(len(anEntry)+500) + anEntry,
		} {
			sendRaw(t, server, sent, 100*time.Millisecond)
			select {
			case <-ended:
			case <-time.After(3 * time.Second):
				t.Errorf("%s: the handler did not end", name)
			}
		}
		if got := sendRaw(t, server, head(20)+anEntry, 3*time.Second); got != "HTTP/1.1 400 Bad Request" {
			t.Errorf("a length shorter than the body: %q", got)
		}
	})
	if len(written.raw) != 0 {
		t.Errorf("written: %q", written.raw)
	}
}

func TestABodyThatBreaksOffIsNoRefusal(t *testing.T) {
	setUp(t, Config{})
	broken := io.MultiReader(strings.NewReader(anEntry[:20]), iotest.ErrReader(io.ErrUnexpectedEOF))
	answer := httptest.NewRecorder()
	written := capture(t, func() {
		openHandler().ServeHTTP(answer, httptest.NewRequest(http.MethodPost, "/fsl-client-logs", broken))
	})
	if answer.Code != 408 || len(written.raw) != 0 {
		t.Errorf("status %d, %d lines", answer.Code, len(written.raw))
	}
}

func TestASlowBody(t *testing.T) {
	setUp(t, Config{})
	slowly := func() io.Reader {
		reader, writer := io.Pipe()
		go func() {
			for _, part := range []string{anEntry[:10], anEntry[10:30], anEntry[30:]} {
				time.Sleep(150 * time.Millisecond)
				io.WriteString(writer, part)
			}
			writer.Close()
		}()
		return reader
	}
	server := serve(t, openHandler())
	written := capture(t, func() {
		if status, _ := post(t, server.Client(), server.URL, slowly()); status != 204 {
			t.Errorf("a body that arrives slowly: %d", status)
		}
	})
	if len(written.raw) != 1 {
		t.Errorf("%d lines", len(written.raw))
	}
	impatient := httptest.NewUnstartedServer(openHandler())
	impatient.Config.ReadTimeout = 200 * time.Millisecond
	impatient.Start()
	defer impatient.Close()
	written = capture(t, func() {
		sendRaw(t, impatient, head(len(anEntry))+anEntry[:10], 2*time.Second)
	})
	if len(written.raw) != 0 {
		t.Errorf("past the server's ReadTimeout: %q", written.raw)
	}
}

func TestABodyThatAMiddlewareHasRead(t *testing.T) {
	setUp(t, Config{})
	handler := openHandler()
	reads := func(putBack bool) *httptest.Server {
		return serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			body, _ := io.ReadAll(r.Body)
			if putBack {
				r.Body = io.NopCloser(bytes.NewReader(body))
			}
			handler.ServeHTTP(w, r)
		}))
	}
	written := capture(t, func() {
		kept := reads(false)
		status, answer := post(t, kept.Client(), kept.URL, strings.NewReader(anEntry))
		if status != 500 || !strings.Contains(answer, "read before this handler") {
			t.Errorf("read and kept: %d %s", status, answer)
		}
		back := reads(true)
		if status, _ := post(t, back.Client(), back.URL, strings.NewReader(anEntry)); status != 204 {
			t.Errorf("read and put back: %d", status)
		}
	})
	if len(written.raw) != 1 {
		t.Errorf("%d lines", len(written.raw))
	}
}

func TestMethodsAndMounting(t *testing.T) {
	setUp(t, Config{})
	mux := http.NewServeMux()
	mux.Handle("/fsl-client-logs", openHandler())
	mux.Handle("POST /only-post", openHandler())
	mux.Handle("/api/", http.StripPrefix("/api", openHandler()))
	server := serve(t, mux)
	ask := func(method, path string) *http.Response {
		request, _ := http.NewRequest(method, server.URL+path, nil)
		request.Header.Add("Access-Control-Request-Headers", "authorization, x-own")
		response, err := server.Client().Do(request)
		if err != nil {
			t.Fatal(err)
		}
		response.Body.Close()
		return response
	}
	for _, path := range []string{"/fsl-client-logs", "/api/fsl-client-logs"} {
		preflight := ask(http.MethodOptions, path)
		if preflight.StatusCode != 204 || preflight.Header.Get("Access-Control-Allow-Headers") != "authorization, x-own" ||
			preflight.Header.Get("Access-Control-Allow-Origin") != "*" || preflight.Header.Get("Vary") != "Origin, Access-Control-Request-Headers" {
			t.Errorf("%s: %d %v", path, preflight.StatusCode, preflight.Header)
		}
		for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPut} {
			if refused := ask(method, path); refused.StatusCode != 405 || refused.Header.Get("Allow") != "POST, OPTIONS" {
				t.Errorf("%s %s: %d %v", method, path, refused.StatusCode, refused.Header)
			}
		}
		capture(t, func() {
			if status, _ := post(t, server.Client(), server.URL+path, strings.NewReader(anEntry)); status != 204 {
				t.Errorf("POST %s: %d", path, status)
			}
		})
	}
	if preflight := ask(http.MethodOptions, "/only-post"); preflight.StatusCode != 405 || preflight.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Errorf("a pattern with a method now lets the preflight through: %d", preflight.StatusCode)
	}
}

func TestOverHTTP2(t *testing.T) {
	setUp(t, Config{})
	server := httptest.NewUnstartedServer(openHandler())
	server.EnableHTTP2 = true
	server.StartTLS()
	defer server.Close()
	written := capture(t, func() {
		response, err := server.Client().Post(server.URL, "", strings.NewReader(anEntry))
		if err != nil || response.ProtoMajor != 2 || response.StatusCode != 204 {
			t.Errorf("%v %+v", err, response)
		}
		for _, body := range []io.Reader{strings.NewReader(paddedTo(2 * defaultMaxBodyBytes)), unsized{strings.NewReader(paddedTo(2 * defaultMaxBodyBytes))}} {
			if status, _ := post(t, server.Client(), server.URL, body); status != 413 {
				t.Errorf("over the limit: %d", status)
			}
		}
	})
	if len(written.raw) != 1 {
		t.Errorf("%d lines", len(written.raw))
	}
}

func TestAnEntryHasNoneOfTheServersRequestLabelsAndItsTrace(t *testing.T) {
	setUp(t, Config{AppID: "server-app"})
	handler := openHandler()
	server := serve(t, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		WithLogging(r.Context(), Call{FunctionName: "outer", UserID: "u9"}, func(ctx context.Context) error {
			handler.ServeHTTP(w, r.WithContext(ctx))
			return nil
		})
	}))
	written := oneLine(t, func() {
		request, _ := http.NewRequest(http.MethodPost, server.URL, strings.NewReader(anEntry))
		request.Header.Set("Traceparent", "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01")
		if response, err := server.Client().Do(request); err != nil || response.StatusCode != 204 {
			t.Error(err)
		}
	})
	if written.Labels["functionName"] != "" || written.Labels["userId"] != "" || written.Labels["appId"] != "web" {
		t.Errorf("labels %v", written.Labels)
	}
	if written.Trace != "0123456789abcdef0123456789abcdef" {
		t.Errorf("trace %q", written.Trace)
	}
}

func TestAClientsTimeIsReadAsOnNode(t *testing.T) {
	const moment = "2026-03-04T05:06:07.008Z"
	want, _ := time.Parse(time.RFC3339Nano, moment)
	for _, sent := range []string{
		moment, "2026-03-04T05:06:07.008999Z", "2026-03-04T05:06:07.008+00:00", "2026-03-04T05:06:07.008+0000",
		"2026-03-04 05:06:07.008Z", "2026-03-04t05:06:07.008z", "2026-03-04T10:36:07.008+05:30",
	} {
		if at, err := parseClientTime(sent); err != nil || !at.Truncate(time.Millisecond).Equal(want) {
			t.Errorf("%q: %v %v", sent, at, err)
		}
	}
	if at, err := parseClientTime("Wed, 04 Mar 2026 05:06:07 GMT"); err != nil || !at.Equal(want.Truncate(time.Second)) {
		t.Errorf("an HTTP date: %v %v", at, err)
	}
	for _, sent := range []string{"yesterday", "2026-03-04T05:06:07,008Z", " " + moment, "1772600767008"} {
		if at, err := parseClientTime(sent); err == nil {
			t.Errorf("%q is read as %v", sent, at)
		}
	}
}
