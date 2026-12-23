package fsl

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"math"
	"os"
	"slices"
	"sort"
	"sync"
	"time"
	"unicode/utf8"
)

const (
	maxEntryBytes     = 90 * 1024
	maxFieldBytes     = 8 * 1024
	maxLabelBytes     = 1024
	maxAllLabelsBytes = 32 * 1024
	ellipsis          = "…"
	feedbackLabel     = "feedback"
	truncatedLabel    = "truncated"
)

var stackFramesToKeepInTurn = []int{30, 15, 7, 3, 1}

var keysFslWrites = map[string]bool{
	"appId": true, "userId": true, "screen": true, "platform": true, "browser": true, "releaseId": true,
	"errorType": true, "errorCategory": true, "route": true, "path": true, "view": true, "routeSource": true,
	"repeatKey": true, "repeatOf": true, "repeatCount": true, "firstSeen": true, "lastSeen": true, "sentLate": true,
	"truncated": true, "hasAttachments": true, "logId": true, "functionName": true, "trace": true, "run": true,
	"slow": true, "step": true, "feedback": true, "clientEntryId": true, "attachmentsFailed": true, "deviceModel": true,
	"ignoredFields": true, "osVersion": true,
}

var severityRank = map[Severity]int{
	SeverityError: 0, SeverityWarning: 1, "NOTICE": 2, SeverityInfo: 3, SeverityDebug: 4,
}

func (s Severity) known() bool {
	_, known := severityRank[s]
	return known
}

type record struct {
	severity  Severity
	message   string
	errorType string
	extras    callExtras
	err       *errorPayload
	stack     *stackTrace
}

type serviceContext struct {
	Service string `json:"service"`
	Version string `json:"version,omitempty"`
}

type entry struct {
	Severity       Severity        `json:"severity"`
	Message        string          `json:"message"`
	Trace          string          `json:"logging.googleapis.com/trace,omitempty"`
	StackTrace     string          `json:"stack_trace,omitempty"`
	ServiceContext *serviceContext `json:"serviceContext,omitempty"`
	Context        json.RawMessage `json:"context,omitempty"`
	Error          *errorPayload   `json:"error,omitempty"`
	Labels         Labels          `json:"logging.googleapis.com/labels"`
}

var outputLock sync.Mutex

func writeLine(destination io.Writer, line []byte) {
	outputLock.Lock()
	defer outputLock.Unlock()
	destination.Write(append(line, '\n'))
}

func notice(format string, values ...any) {
	writeLine(os.Stderr, []byte("[fsl] "+fmt.Sprintf(format, values...)))
}

func labelsOf(ctx context.Context, config Config, line record) Labels {
	labels := Labels{}
	if request := scopeOf(ctx); request != nil {
		maps.Copy(labels, request.labels)
	}
	if labels["appId"] == "" && config.AppID != "" {
		labels["appId"] = config.AppID
	}
	if line.errorType != "" {
		labels["errorType"] = line.errorType
	}
	maps.Copy(labels, line.extras.labels)
	return labels
}

func write(ctx context.Context, line record) {
	config := currentSettings()
	floor := config.MinSeverity
	if floor == "" {
		floor = SeverityWarning
	}
	labels := labelsOf(ctx, config, line)
	isFeedback := labels[feedbackLabel] == "true"
	if !isFeedback && severityRank[line.severity] > severityRank[floor] {
		return
	}
	labels["logId"] = newLogID(time.Now())
	carried := writableContext(line.extras.context)
	appendToLocalFile(config.LogLocalDir, line, labels, carried)

	finished := entry{
		Severity: line.severity,
		Message:  line.message,
		Trace:    traceName(ctx),
		Context:  carried,
		Error:    line.err,
		Labels:   labels,
	}
	if line.stack != nil {
		if service := labels["appId"]; service != "" && !isFeedback {
			finished.StackTrace = line.stack.full()
			finished.ServiceContext = &serviceContext{Service: service, Version: labels["releaseId"]}
		} else {
			withStack := *line.err
			withStack.Stack = line.stack.full()
			finished.Error = &withStack
		}
	}

	encoded, err := marshal(finished)
	if err == nil && len(encoded) > maxEntryBytes {
		finished.Labels = maps.Clone(labels)
		finished.Labels[truncatedLabel] = "true"
		encoded, err = marshal(shrunk(finished, line.stack))
		defer warnOverBudget()
	}
	if err != nil {
		notice("A log line was not written: %v", err)
		return
	}
	destination := os.Stdout
	if severityRank[line.severity] <= severityRank[SeverityWarning] {
		destination = os.Stderr
	}
	writeLine(destination, encoded)
}

func marshal(value any) ([]byte, error) {
	var buffer bytes.Buffer
	encoder := json.NewEncoder(&buffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(value); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buffer.Bytes(), []byte("\n")), nil
}

var warnOverBudget = sync.OnceFunc(noticeOverBudget)

func noticeOverBudget() {
	notice("A log entry was over %d bytes. Cloud Run cuts a line at 102,400 bytes and it would "+
		"have arrived broken, so it was shortened before writing.", maxEntryBytes)
	notice("  The rest was lost: the Go logger saves no copy of the full entry yet.")
}

func bytesInJSON(text string) int {
	encoded, err := marshal(text)
	if err != nil {
		return math.MaxInt
	}
	return len(encoded) - 2
}

func truncated(text string, maxBytes int) string {
	if len(text) <= maxBytes && bytesInJSON(text) <= maxBytes {
		return text
	}
	startOfRune := func(end int) int {
		for end > 0 && end < len(text) && !utf8.RuneStart(text[end]) {
			end--
		}
		return end
	}
	tooLong := sort.Search(min(len(text), maxBytes), func(end int) bool {
		return bytesInJSON(text[:startOfRune(end+1)]) > maxBytes-len(ellipsis)
	})
	return text[:startOfRune(tooLong)] + ellipsis
}

func shrunk(full entry, stack *stackTrace) entry {
	steps := []func(entry) entry{
		withoutContext,
		func(e entry) entry { return withStack(withTruncatedTexts(e), full, stack, math.MaxInt) },
		withTruncatedLabelValues,
		withoutLabelsOverBudget,
	}
	for _, frames := range stackFramesToKeepInTurn {
		steps = append(steps, func(e entry) entry { return withStack(e, full, stack, frames) })
	}
	next := full
	for _, step := range steps {
		if encoded, err := marshal(next); err == nil && len(encoded) <= maxEntryBytes {
			break
		}
		next = step(next)
	}
	return next
}

func withoutContext(e entry) entry {
	e.Context = nil
	return e
}

func withStack(e, full entry, stack *stackTrace, keepFrames int) entry {
	if stack == nil {
		return e
	}
	if full.StackTrace != "" {
		e.StackTrace = stack.shortened(keepFrames)
	} else if e.Error != nil {
		payload := *e.Error
		payload.Stack = stack.shortened(keepFrames)
		e.Error = &payload
	}
	return e
}

func withTruncatedTexts(e entry) entry {
	e.Message = truncated(e.Message, maxFieldBytes)
	if e.Error != nil {
		payload := *e.Error
		payload.Message = truncated(payload.Message, maxFieldBytes)
		payload.Name = truncated(payload.Name, maxFieldBytes)
		payload.Cause = truncated(payload.Cause, maxFieldBytes)
		e.Error = &payload
	}
	return e
}

func withTruncatedLabelValues(e entry) entry {
	labels := Labels{}
	for key, value := range e.Labels {
		labels[key] = truncated(value, maxLabelBytes)
	}
	e.Labels = labels
	if e.ServiceContext != nil {
		e.ServiceContext = &serviceContext{
			Service: truncated(e.ServiceContext.Service, maxLabelBytes),
			Version: truncated(e.ServiceContext.Version, maxLabelBytes),
		}
	}
	return e
}

func withoutLabelsOverBudget(e entry) entry {
	keys := slices.Sorted(maps.Keys(e.Labels))
	slices.SortStableFunc(keys, func(a, b string) int {
		switch {
		case keysFslWrites[a] == keysFslWrites[b]:
			return 0
		case keysFslWrites[a]:
			return -1
		default:
			return 1
		}
	})
	kept, total := Labels{}, 0
	for _, key := range keys {
		pair, err := marshal(Labels{key: e.Labels[key]})
		if err != nil || total+len(pair) > maxAllLabelsBytes {
			continue
		}
		total += len(pair)
		kept[key] = e.Labels[key]
	}
	e.Labels = kept
	return e
}

const crockfordAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

func newLogID(now time.Time) string {
	var id [26]byte
	milliseconds := uint64(now.UnixMilli())
	for i := 9; i >= 0; i-- {
		id[i] = crockfordAlphabet[milliseconds&31]
		milliseconds >>= 5
	}
	rand.Read(id[10:])
	for i := 10; i < len(id); i++ {
		id[i] = crockfordAlphabet[id[i]&31]
	}
	return string(id[:])
}
