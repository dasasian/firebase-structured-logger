package fsl

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path"
	"strings"
	"sync"
	"time"

	"golang.org/x/oauth2"
	"golang.org/x/oauth2/google"
)

const (
	storageScope            = "https://www.googleapis.com/auth/devstorage.read_write"
	storageEndpoint         = "https://storage.googleapis.com"
	emulatorVariable        = "STORAGE_EMULATOR_HOST"
	storageTries            = 3
	defaultAttachmentPrefix = "logAttachments"
	defaultSourceMapPrefix  = "sourcemaps"
	overflowObjectName      = "fsl-overflow.json"
)

var (
	storageRetryDelays = [storageTries - 1]time.Duration{200 * time.Millisecond, 800 * time.Millisecond}
	saveAttemptTimeout = 30 * time.Second
	readAttemptTimeout = 5 * time.Second
	errObjectNotThere  = errors.New("there is no such object")
)

type storageSignIn struct {
	once   sync.Once
	client *http.Client
}

var signIn = &storageSignIn{}

var warnNoBucket = sync.OnceFunc(noticeNoBucket)

func noticeNoBucket() {
	notice("No Storage: no bucket is named. Only the source maps in sourcemaps/current/ are read, " +
		"and attachments are dropped (the log entry is kept). Fix: name a bucket in InitLogger (Config.Bucket).")
}

type bucket struct {
	name   string
	base   string
	client *http.Client
}

// openBucket is nil when nothing can be saved or read: no bucket is named, or this machine
// has no sign-in. Each is said once.
func openBucket(name string) *bucket {
	if name == "" {
		warnNoBucket()
		return nil
	}
	if host := os.Getenv(emulatorVariable); host != "" {
		if !strings.Contains(host, "://") {
			host = "http://" + host
		}
		return &bucket{name: name, base: strings.TrimRight(host, "/"), client: http.DefaultClient}
	}
	current := signIn
	current.once.Do(func() {
		source, err := google.DefaultTokenSource(context.Background(), storageScope)
		if err != nil {
			notice("No Storage: Google's sign-in was not found, so nothing is saved to Storage or read from it: %s", oneLineOf(err))
			return
		}
		current.client = &http.Client{Transport: &oauth2.Transport{Source: source}}
	})
	if current.client == nil {
		return nil
	}
	return &bucket{name: name, base: storageEndpoint, client: current.client}
}

func oneLineOf(err error) string {
	return truncated(strings.Join(strings.Fields(err.Error()), " "), maxLabelBytes)
}

func inBucket(name, ownName string) string {
	if ownName != "" {
		return ownName
	}
	return name
}

func objectName(prefix, fallback string, parts ...string) string {
	if prefix == "" {
		prefix = fallback
	}
	name := strings.Trim(prefix, "/") + "/" + strings.Join(parts, "/")
	return strings.ToValidUTF8(strings.TrimLeft(name, "/"), "\uFFFD")
}

func escapedInFull(text string) string {
	return strings.ReplaceAll(url.QueryEscape(text), "+", "%20")
}

func passing(status int) bool {
	return status == http.StatusRequestTimeout || status == http.StatusTooManyRequests || status >= http.StatusInternalServerError
}

func (b *bucket) try(ctx context.Context, attemptTimeout time.Duration, method, address, contentType string, body []byte) (content []byte, again bool, err error) {
	ctx, cancel := context.WithTimeout(ctx, attemptTimeout)
	defer cancel()
	request, err := http.NewRequestWithContext(ctx, method, address, bytes.NewReader(body))
	if err != nil {
		return nil, false, err
	}
	if contentType != "" {
		request.Header.Set("Content-Type", contentType)
	}
	response, err := b.client.Do(request)
	if err != nil {
		return nil, true, err
	}
	defer response.Body.Close()
	content, err = io.ReadAll(response.Body)
	switch {
	case response.StatusCode == http.StatusNotFound && method == http.MethodGet:
		return nil, false, errObjectNotThere
	case response.StatusCode >= http.StatusMultipleChoices:
		return nil, passing(response.StatusCode), fmt.Errorf("Storage answered %s", response.Status)
	}
	return content, err != nil, err
}

func (b *bucket) request(ctx context.Context, attemptTimeout time.Duration, method, address, contentType string, body []byte) ([]byte, error) {
	for tried := 1; ; tried++ {
		content, again, err := b.try(ctx, attemptTimeout, method, address, contentType, body)
		if err == nil || !again || tried == storageTries {
			return content, err
		}
		select {
		case <-ctx.Done():
			return nil, err
		case <-time.After(storageRetryDelays[tried-1]):
		}
	}
}

func (b *bucket) save(name string, content []byte) error {
	contentType := mime.TypeByExtension(path.Ext(name))
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	address := b.base + "/upload/storage/v1/b/" + escapedInFull(b.name) + "/o?uploadType=media&name=" + escapedInFull(name)
	_, err := b.request(context.Background(), saveAttemptTimeout, http.MethodPost, address, contentType, content)
	return err
}

func (b *bucket) read(ctx context.Context, name string) ([]byte, error) {
	address := b.base + "/storage/v1/b/" + escapedInFull(b.name) + "/o/" + escapedInFull(name) + "?alt=media"
	return b.request(ctx, readAttemptTimeout, http.MethodGet, address, "", nil)
}
