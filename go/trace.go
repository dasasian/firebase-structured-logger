package fsl

import (
	"context"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

type traceKey struct{}

var (
	cloudTraceHeader  = regexp.MustCompile(`^([0-9a-fA-F]{32})(?:/(\d+))?(?:;o=[01])?$`)
	traceparentHeader = regexp.MustCompile(`^[0-9a-fA-F]{2}-([0-9a-fA-F]{32})-[0-9a-fA-F]{16}-[0-9a-fA-F]{2}$`)
)

// WithRequestTrace puts the trace of each request's headers in its context, so that the
// lines written with that context group with the request in Cloud Logging. Without it the
// lines are written all the same.
func WithRequestTrace(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		next.ServeHTTP(writer, request.WithContext(WithTraceHeaders(request.Context(), request.Header)))
	})
}

// WithTraceHeaders is [WithRequestTrace] for a server that has only the headers, such as an
// interceptor of an RPC library. It reads X-Cloud-Trace-Context and then traceparent, in any
// letter case. With neither, or with a broken one, it returns ctx.
func WithTraceHeaders(ctx context.Context, headers http.Header) context.Context {
	for _, format := range []struct {
		name    string
		pattern *regexp.Regexp
	}{{"x-cloud-trace-context", cloudTraceHeader}, {"traceparent", traceparentHeader}} {
		if match := format.pattern.FindStringSubmatch(strings.TrimSpace(firstValue(headers, format.name))); match != nil {
			return context.WithValue(ctx, traceKey{}, match[1])
		}
	}
	return ctx
}

func firstValue(headers http.Header, name string) string {
	for key, values := range headers {
		if strings.EqualFold(key, name) && len(values) > 0 {
			return values[0]
		}
	}
	return ""
}

var metadataProjectURL = "http://metadata.google.internal/computeMetadata/v1/project/project-id"

const metadataTimeout = time.Second

type projectLookup struct {
	once  sync.Once
	asked sync.WaitGroup
	found atomic.Pointer[string]
}

var lookup atomic.Pointer[projectLookup]

func init() { lookup.Store(&projectLookup{}) }

func environmentProject() string {
	if project := os.Getenv("GCLOUD_PROJECT"); project != "" {
		return project
	}
	return os.Getenv("GOOGLE_CLOUD_PROJECT")
}

func startProjectLookup() {
	if environmentProject() != "" || os.Getenv("K_SERVICE") == "" {
		return
	}
	current := lookup.Load()
	current.once.Do(func() {
		url := metadataProjectURL
		current.asked.Go(func() { current.askMetadataServer(url) })
	})
}

func (p *projectLookup) askMetadataServer(url string) {
	client := &http.Client{Timeout: metadataTimeout, Transport: &http.Transport{Proxy: nil, DisableKeepAlives: true}}
	request, err := http.NewRequest(http.MethodGet, url, nil)
	if err != nil {
		return
	}
	request.Header.Set("Metadata-Flavor", "Google")
	response, err := client.Do(request)
	if err != nil {
		return
	}
	defer response.Body.Close()
	body, err := io.ReadAll(io.LimitReader(response.Body, maxLabelBytes))
	if project := strings.TrimSpace(string(body)); err == nil && response.StatusCode == http.StatusOK && project != "" {
		p.found.Store(&project)
	}
}

// waitForProject waits for the lookup on the metadata server, a second at most, so that the
// first entry's trace has the project.
func waitForProject() {
	startProjectLookup()
	lookup.Load().asked.Wait()
}

func traceName(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	id, _ := ctx.Value(traceKey{}).(string)
	if id == "" {
		return ""
	}
	project := environmentProject()
	if project == "" {
		startProjectLookup()
		if found := lookup.Load().found.Load(); found != nil {
			project = *found
		}
	}
	if project == "" {
		return id
	}
	return "projects/" + project + "/traces/" + id
}
