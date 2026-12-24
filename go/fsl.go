// Package fsl is fsl's logger for a server written in Go.
//
// Every line is one JSON object on stdout, or on stderr from WARNING up, in the shape that
// Cloud Logging and Error Reporting read on Cloud Run, and that "fsl logs" searches.
//
// Call [InitLogger] once, wrap each request's handler in [WithLogging], and pass the
// context it gives to every log call.
//
// [NewHTTPLogHandler] receives the entries of fsl's web and iOS clients. Attachments, the
// full copy of a line that was too long, and the source maps that make a browser's stack
// readable are in the Cloud Storage bucket named in [Config].
//
// [WithTrace] and [StartTrace] say which step of a slow request was slow, by the limits in
// [Config].
package fsl

import (
	"context"
	"maps"
	"sync/atomic"
)

// Severity is how serious a line is, as Cloud Logging names it.
type Severity string

// The severities, the most serious first.
const (
	SeverityError   Severity = "ERROR"
	SeverityWarning Severity = "WARNING"
	SeverityInfo    Severity = "INFO"
	SeverityDebug   Severity = "DEBUG"
)

// Config is what [InitLogger] takes.
type Config struct {
	// AppID names the app on every line, and the service in Error Reporting. Without it an
	// ERROR keeps its stack under "error" and is not reported.
	AppID string
	// Labels are what belongs to the whole server, such as "environment": on every line it writes
	// of its own, also outside a request, and on none that an app sent. A label of the request
	// ([Call]) or of a log call with the same name wins, unless its value is empty. Never a value
	// of one request or person: every other line would carry it too. [InitLogger] takes a copy.
	Labels Labels
	// MinSeverity is the floor: less serious lines are not written. The default, also for a
	// value that is no severity, is [SeverityWarning]. A line with the label "feedback" set
	// to "true" is written whatever the floor.
	MinSeverity Severity
	// LogLocalDir is a folder for the file that "fsl logs --local" reads, ".fsl-logs" in the
	// project root. The file is written only when K_SERVICE is not set and the process is not
	// a test. A live server outside Cloud Run must leave this empty, or it writes the file too.
	// While the file is written, nothing is saved to Storage and nothing is read from it, also
	// with a Bucket: an entry's files go to attachments/<logId>/ in this folder, which
	// "fsl logs attachments <logId> --local" names, and source maps are read from
	// sourcemaps/current/ only. Deleting an old log file deletes the files of its entries.
	// A server that starts again goes on with the file that is there; a new one begins only
	// when it holds 2,000 entries.
	LogLocalDir string
	// Bucket is the Cloud Storage bucket for attachments, for the full copy of a line that
	// was too long, and for source maps. With none, nothing is saved, only the maps in
	// sourcemaps/current/ under the working directory are read, and fsl says so once.
	Bucket string
	// Attachments says where files are saved, when it is not the default.
	Attachments AttachmentConfig
	// SourceMaps says where source maps are read from, when it is not the default.
	SourceMaps SourceMapConfig
	// Traces are the limits of each kind of run, by the name given to [WithTrace] or
	// [StartTrace]. [InitLogger] takes a copy.
	Traces map[string]TraceLimits
}

// AttachmentConfig is where files are saved, and whether a request waits for them.
type AttachmentConfig struct {
	// Bucket holds the files, when not [Config].Bucket.
	Bucket string
	// Prefix is their folder, "logAttachments" when empty. A file is at
	// <Prefix>/<logId>/<name>, where "fsl logs attachments" looks by default.
	Prefix string
	// AnswerBeforeSaved makes [WithLogging] return, and the log handler answer, without
	// waiting for the files. Only for a server whose CPU is allocated after an answer:
	// without it, a Cloud Run server can lose a file that the line says is there.
	AnswerBeforeSaved bool
}

// SourceMapConfig is where source maps are read from. It must match the flags of
// "fsl upload-sourcemaps"; nothing checks that.
type SourceMapConfig struct {
	// Bucket holds the maps, when not [Config].Bucket.
	Bucket string
	// Prefix is their folder, "sourcemaps" when empty.
	Prefix string
}

// Labels are what a line can be searched by. A label with an empty value is not written,
// and does not replace a value the request has.
type Labels map[string]string

// Context is data that a line carries and that is not searched by label. A value that JSON
// cannot hold, such as NaN, a channel or a cycle, is written as a short text that says what
// it was, and an error as its message. An error in a field of a struct is written as
// encoding/json writes it, which is often {}.
type Context map[string]any

// Attachments are files of a log call, by name. Each is saved to the bucket of [Config] under
// the line's logId; the line has the label "hasAttachments". Inside [WithLogging] the request
// waits for them. Outside, nothing waits, and a process that ends can lose them.
type Attachments map[string][]byte

// Extra is what a log call can carry after its message or error: [Labels], [Context] or
// [Attachments]. Two of one kind are joined, and the later wins.
type Extra interface{ addTo(*callExtras) }

type callExtras struct {
	labels      Labels
	context     Context
	attachments Attachments
}

func (a Attachments) addTo(extras *callExtras) {
	if extras.attachments == nil {
		extras.attachments = Attachments{}
	}
	maps.Copy(extras.attachments, a)
}

func (l Labels) addTo(extras *callExtras) {
	if extras.labels == nil {
		extras.labels = Labels{}
	}
	l.copyNonEmptyInto(extras.labels)
}

func (l Labels) copyNonEmptyInto(into Labels) {
	for key, value := range l {
		if value != "" {
			into[key] = value
		}
	}
}

func (c Context) addTo(extras *callExtras) {
	if extras.context == nil {
		extras.context = Context{}
	}
	maps.Copy(extras.context, c)
}

func joined(extras []Extra) callExtras {
	var all callExtras
	for _, extra := range extras {
		if extra != nil {
			extra.addTo(&all)
		}
	}
	return all
}

var settings atomic.Pointer[Config]

func currentSettings() Config {
	if config := settings.Load(); config != nil {
		return *config
	}
	return Config{}
}

// InitLogger sets the logger up. Call it once, when the server starts; a second call
// replaces the settings. A line written before it has no appId and is not reported to Error
// Reporting. It does not block: on Cloud Run the project is looked up in the background.
func InitLogger(config Config) {
	if config.MinSeverity != "" && !config.MinSeverity.known() {
		notice("Unknown MinSeverity %q, so the floor is WARNING.", config.MinSeverity)
		config.MinSeverity = ""
	}
	serverLabels := Labels{}
	config.Labels.copyNonEmptyInto(serverLabels)
	config.Labels = serverLabels
	config.Traces = copyOfTraceLimits(config.Traces)
	settings.Store(&config)
	startProjectLookup()
	openLocalFile(config.LogLocalDir)
}

// LogError writes an ERROR for err, with a stack that starts at the line that called it.
// The label "errorType" is the type of err unless the call gives one. Inside [WithLogging],
// err and what it wraps are not written again when the handler returns them. A nil err is a
// line with the message "<nil>". An error whose text is empty or only spaces has the type of
// the error as the line's message.
func LogError(ctx context.Context, err error, extras ...Extra) {
	defer neverBringTheServerDown()
	request := scopeOf(ctx)
	if request != nil && err != nil {
		request.logged.remember(err)
	}
	text, kind := textOfError(err), errorType(err)
	message := messageOrNameWhenBlank(text, kind)
	write(ctx, record{
		severity:  SeverityError,
		message:   message,
		errorType: kind,
		extras:    joined(extras),
		err:       payloadOf(err, text),
		stack:     captureStack(message, false),
	})
}

// LogWarn writes a WARNING.
func LogWarn(ctx context.Context, message string, extras ...Extra) {
	logMessage(ctx, SeverityWarning, message, extras)
}

// LogInfo writes an INFO line. It is below the default floor, see [Config].
func LogInfo(ctx context.Context, message string, extras ...Extra) {
	logMessage(ctx, SeverityInfo, message, extras)
}

// LogDebug writes a DEBUG line. It is below the default floor, see [Config].
func LogDebug(ctx context.Context, message string, extras ...Extra) {
	logMessage(ctx, SeverityDebug, message, extras)
}

func logMessage(ctx context.Context, severity Severity, message string, extras []Extra) {
	defer neverBringTheServerDown()
	write(ctx, record{severity: severity, message: message, extras: joined(extras)})
}

func neverBringTheServerDown() {
	if failure := recover(); failure != nil {
		notice("A log line was not written: %v", failure)
	}
}
