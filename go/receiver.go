package fsl

import (
	"context"
	"encoding/base64"
	"errors"
	"io"
	"math"
	"net/http"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"
)

// HTTPLogConfig is what [NewHTTPLogHandler] takes besides the check of the caller. The zero
// value is Node's defaults.
type HTTPLogConfig struct {
	// AllowOrigin is the Access-Control-Allow-Origin of every answer, "*" when empty. No
	// cookie is ever allowed from another origin, so across origins the app sends a token in
	// a header.
	AllowOrigin string
	// MaxBodyBytes is the longest request body that is read, 10 MB when 0.
	MaxBodyBytes int64
}

const (
	defaultMaxBodyBytes            = 10 * 1024 * 1024
	headersAllowedWhenNoneAreAsked = "Content-Type, Authorization"
	maxClientTimeAge               = 8 * 24 * time.Hour
	maxClientClockSkew             = 5 * time.Minute
)

// Unauthenticated lets everyone send, for a server that has checked the caller already or
// that only trusted callers can reach. An open address writes to the owner's log bill for
// anyone.
func Unauthenticated(*http.Request) bool { return true }

// NewHTTPLogHandler receives the entries of fsl's web and iOS clients: one entry as JSON by
// POST, answered 204. It reads the body itself, whatever its Content-Type, and writes the
// line that the Node receiver writes. Attachments, the full copy of a long line and source
// maps need a bucket, see [Config].
//
// authorize is asked before the body is read: false, or a panic, is answered 401. It may be
// called for many requests at once. A check that reads the body must put it back.
//
// The handler answers the browser's OPTIONS request itself, so mount it for every method:
// "/fsl-client-logs" on a ServeMux, not "POST /fsl-client-logs". A check in front of it must
// let OPTIONS through, since it carries no token.
//
//	mux.Handle("/fsl-client-logs", fsl.NewHTTPLogHandler(isSignedIn, fsl.HTTPLogConfig{}))
//
// It answers once the entry's files are saved, or after 10 seconds, unless
// [AttachmentConfig].AnswerBeforeSaved. A save that fails is a warning and the answer is
// still 204. An entry is refused (400) only when its message is missing or no string, its
// severity is missing or unknown, or the body is no JSON object; a body over the limit is
// 413. A body that did not arrive whole is 408, and one that was read before the handler 500,
// because a client drops an entry that is answered 400. The entry's line has its own labels and none of a [WithLogging] around the handler.
// Limit slow senders with the ReadTimeout of the [http.Server].
func NewHTTPLogHandler(authorize func(*http.Request) bool, config HTTPLogConfig) http.Handler {
	if config.AllowOrigin == "" {
		config.AllowOrigin = "*"
	}
	if config.MaxBodyBytes <= 0 {
		config.MaxBodyBytes = defaultMaxBodyBytes
	}
	return &logHandler{authorize, config}
}

type logHandler struct {
	authorize func(*http.Request) bool
	config    HTTPLogConfig
}

func (h *logHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Access-Control-Allow-Origin", h.config.AllowOrigin)
	w.Header().Set("Vary", "Origin")
	switch {
	case r.Method == http.MethodOptions:
		answerPreflight(w, r)
	case r.Method != http.MethodPost:
		w.Header().Set("Allow", "POST, OPTIONS")
		sendError(w, http.StatusMethodNotAllowed, "Use POST")
	case !h.allows(r):
		answerAtOnce(w, r, http.StatusUnauthorized, "Unauthorized", h.config.MaxBodyBytes)
	default:
		h.receive(w, r)
	}
}

func answerPreflight(w http.ResponseWriter, r *http.Request) {
	asked := strings.Join(r.Header.Values("Access-Control-Request-Headers"), ", ")
	if asked == "" {
		asked = headersAllowedWhenNoneAreAsked
	}
	w.Header().Set("Access-Control-Allow-Methods", "POST, OPTIONS")
	w.Header().Set("Access-Control-Allow-Headers", asked)
	w.Header().Set("Vary", "Origin, Access-Control-Request-Headers")
	w.Header().Set("Access-Control-Max-Age", "3600")
	w.WriteHeader(http.StatusNoContent)
}

func sendError(w http.ResponseWriter, status int, message string) {
	body := encodeJSON(objectOf("error", message))
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(status)
	w.Write(body)
}

func (h *logHandler) allows(r *http.Request) (allowed bool) {
	defer func() {
		if failure := recover(); failure != nil {
			notice("authorize() panicked; rejecting the request: %v", failure)
			allowed = false
		}
	}()
	return h.authorize(r)
}

// answerAtOnce refuses a request whose body has not been read: it answers, and then throws
// away up to discardAtMost bytes of the body with the connection left open, since closed while
// the caller is still sending, it gets a broken pipe and not the answer. HTTP/2 needs none of
// this: the answer reaches the caller, who then stops sending.
func answerAtOnce(w http.ResponseWriter, r *http.Request, status int, message string, discardAtMost int64) {
	if r.ProtoMajor != 1 {
		sendError(w, status, message)
		return
	}
	response := http.NewResponseController(w)
	response.EnableFullDuplex()
	sendError(w, status, message)
	response.Flush()
	io.Copy(io.Discard, io.LimitReader(r.Body, discardAtMost))
}

func (h *logHandler) refuseTooLarge(w http.ResponseWriter, r *http.Request) {
	message := "The request body is over 10 MB"
	if h.config.MaxBodyBytes != defaultMaxBodyBytes {
		message = "The request body is over " + strconv.FormatInt(h.config.MaxBodyBytes, 10) + " bytes"
	}
	answerAtOnce(w, r, http.StatusRequestEntityTooLarge, message, math.MaxInt64)
}

func (h *logHandler) receive(w http.ResponseWriter, r *http.Request) {
	if r.ContentLength > h.config.MaxBodyBytes {
		h.refuseTooLarge(w, r)
		return
	}
	var body []byte
	var err error
	if r.Body != nil {
		body, err = io.ReadAll(io.LimitReader(r.Body, h.config.MaxBodyBytes+1))
	}
	var overAnOuterLimit *http.MaxBytesError
	switch {
	case errors.As(err, &overAnOuterLimit) || int64(len(body)) > h.config.MaxBodyBytes:
		h.refuseTooLarge(w, r)
		return
	case err != nil:
		sendError(w, http.StatusRequestTimeout, "The request body did not arrive whole")
		return
	case len(body) == 0 && r.ContentLength > 0:
		sendError(w, http.StatusInternalServerError, "No request body: it was read before this handler. Mount the handler before whatever reads it")
		return
	}
	sent, err := parseJSON(body)
	if err != nil {
		sendError(w, http.StatusBadRequest, "The request body is not JSON")
		return
	}
	entry, refused := readReceivedEntry(sent)
	if refused != "" {
		sendError(w, http.StatusBadRequest, refused)
		return
	}
	if !writeAndSave(r.Context(), r.Header, entry) {
		sendError(w, http.StatusInternalServerError, "Failed to process log")
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func writeAndSave(ctx context.Context, headers http.Header, entry receivedEntry) (written bool) {
	saves := &saveList{}
	defer saves.wait()
	defer func() {
		if failure := recover(); failure != nil {
			notice("Error processing client log: %v", failure)
			written = false
		}
	}()
	waitForProject()
	if found, isObject := entry.payload.value("error").(*object); isObject {
		if found.text("stack") != "" {
			releaseID := "unknown"
			if value, there := entry.labels.get("releaseId"); there {
				releaseID, _ = value.(string)
			}
			found = found.clone()
			found.set("stack", readableStack(ctx, releaseID, found.text("stack")))
		}
		entry.payload.set("error", readShortenedStack(ctx, readNativeStack(ctx, found)))
	}
	writeReceived(WithTraceHeaders(ctx, headers), saves, entry)
	return true
}

func decodedAsNode(text string) []byte {
	var clean strings.Builder
	for _, c := range []byte(text) {
		if c == '=' {
			break
		}
		switch {
		case c == '-':
			c = '+'
		case c == '_':
			c = '/'
		}
		if strings.IndexByte(base64Digits, c) >= 0 {
			clean.WriteByte(c)
		}
	}
	usable := clean.String()
	if len(usable)%4 == 1 {
		usable = usable[:len(usable)-1]
	}
	decoded := make([]byte, base64.RawStdEncoding.DecodedLen(len(usable)))
	written, _ := base64.RawStdEncoding.Decode(decoded, []byte(usable))
	return decoded[:written]
}

// clientTimeForms are the ways of writing a time that Node's Date.parse reads and that a
// client or a proxy can send.
var clientTimeForms = []struct {
	layout string
	zone   *time.Location
}{
	{time.RFC3339Nano, time.UTC},
	{"2006-01-02T15:04:05.999999999Z0700", time.UTC},
	{"2006-01-02T15:04Z07:00", time.UTC},
	{"2006-01-02T15:04:05.999999999", time.Local},
	{time.DateOnly, time.UTC},
	{"Mon, 02 Jan 2006 15:04:05 GMT", time.UTC},
}

func parseClientTime(sent string) (at time.Time, err error) {
	written := strings.ToUpper(sent)
	if len(written) > len(time.DateOnly) && written[len(time.DateOnly)] == ' ' && written[0] >= '0' && written[0] <= '9' {
		written = written[:len(time.DateOnly)] + "T" + written[len(time.DateOnly)+1:]
	}
	if strings.Contains(written, ",") && !strings.HasSuffix(written, " GMT") {
		return at, errors.New("not a time Node reads")
	}
	for _, form := range clientTimeForms {
		if at, err = time.ParseInLocation(form.layout, written, form.zone); err == nil {
			break
		}
	}
	return at, err
}

func clientTime(labels *object, sent string) (*object, bool) {
	_, isSummary := labels.get("repeatCount")
	if !isSummary && labels.text("sentLate") != "true" || sent == "" {
		return nil, false
	}
	at, err := parseClientTime(sent)
	at = at.Truncate(time.Millisecond)
	if now := time.Now(); err != nil || now.Sub(at) > maxClientTimeAge || at.Sub(now) > maxClientClockSkew {
		return nil, false
	}
	return objectOf("seconds", int(at.Unix()), "nanos", at.Nanosecond()), true
}

func writeReceived(ctx context.Context, saves *saveList, entry receivedEntry) {
	config := currentSettings()
	labels := entry.labels
	isFeedback := labels.text(feedbackLabel) == "true"
	if !isFeedback && belowFloor(config, entry.severity) {
		return
	}
	logID := newLogID(time.Now())
	labels.set("logId", logID)
	if entry.attachments.size() > 0 {
		files := map[string][]byte{}
		for _, name := range entry.attachments.keys {
			files[name] = decodedAsNode(entry.attachments.text(name))
		}
		if writesLocalFile(config.LogLocalDir) {
			if saveBesideLocalFile(config.LogLocalDir, logID, files) > 0 {
				labels.set("hasAttachments", "true")
			}
		} else if to := openBucket(inBucket(config.Bucket, config.Attachments.Bucket)); to != nil {
			labels.set("hasAttachments", "true")
			saves.start(func() { saveFiles(to, config.Attachments.Prefix, logID, files) })
		}
	}
	appendReceivedToLocalFile(config.LogLocalDir, entry)

	line := objectOf("severity", string(entry.severity), "message", entry.message)
	if trace := traceName(ctx); trace != "" {
		line.set(traceFieldName, trace)
	}
	payload := entry.payload
	found, _ := payload.value("error").(*object)
	appID, hasAppID := labels.get("appId")
	service := config.AppID
	if hasAppID {
		service, _ = appID.(string)
	}
	if stack := found.text("stack"); stack != "" && entry.severity == SeverityError && !isFeedback && service != "" {
		line.set("stack_trace", stack)
		reportedAs := objectOf("service", service)
		if release := labels.text("releaseId"); release != "" {
			reportedAs.set("version", release)
		}
		line.set("serviceContext", reportedAs)
		withoutStack := found.clone()
		withoutStack.remove("stack")
		payload = payload.clone()
		payload.remove("error")
		payload.set("error", withoutStack)
	}
	for _, key := range payload.orderedKeys() {
		line.set(key, payload.values[key])
	}
	line.set(labelsField, labels)
	if at, honoured := clientTime(labels, entry.timestamp); honoured {
		line.set("timestamp", at)
	}

	encoded := encodeJSON(line)
	if len(encoded) > maxEntryBytes {
		encoded = encodeJSON(shortenedAndSaved(config, saves, line, encoded, logID))
	}
	writeLine(streamFor(entry.severity), encoded)
}

func shortenedAndSaved(config Config, saves *saveList, line *object, full []byte, logID string) *object {
	to, name := overflowPlace(config, logID)
	flagged := line.clone()
	labels := line.value(labelsField).(*object).clone()
	labels.set(truncatedLabel, "true")
	if to != nil {
		labels.set("hasAttachments", "true")
	}
	flagged.set(labelsField, labels)
	shortened := shrunkReceived(flagged)
	saveOverflow(saves, config.LogLocalDir, to, name, full)
	return shortened
}

// overflowPlace has no bucket when the full copy is not to be saved, or cannot be.
func overflowPlace(config Config, logID string) (*bucket, string) {
	if writesLocalFile(config.LogLocalDir) {
		return nil, ""
	}
	name := objectName(config.Attachments.Prefix, defaultAttachmentPrefix, logID, overflowObjectName)
	if where := inBucket(config.Bucket, config.Attachments.Bucket); where != "" {
		return openBucket(where), name
	}
	return nil, name
}

func saveOverflow(saves *saveList, localFolder string, to *bucket, name string, full []byte) {
	if to == nil {
		warnOverBudget(localFilePath(localFolder))
		return
	}
	saves.start(func() {
		if err := to.save(name, full); err != nil {
			notice("Overflow upload failed for %s: %s", name, oneLineOf(err))
		}
	})
	warnOverBudget(name)
}

func saveFiles(to *bucket, prefix, logID string, files map[string][]byte) {
	var saving sync.WaitGroup
	var lock sync.Mutex
	var failed error
	for name, content := range files {
		saving.Go(func() {
			if err := to.save(objectName(prefix, defaultAttachmentPrefix, logID, name), content); err != nil {
				lock.Lock()
				defer lock.Unlock()
				failed = err
			}
		})
	}
	saving.Wait()
	if failed != nil {
		notice("Log attachment upload failed: %s", oneLineOf(failed))
	}
}

func streamFor(severity Severity) *os.File {
	if severityRank[severity] <= severityRank[SeverityWarning] {
		return os.Stderr
	}
	return os.Stdout
}
