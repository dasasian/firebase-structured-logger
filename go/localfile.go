package fsl

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	localFileName   = "dev.jsonl"
	maxRecords      = 2000
	maxRotatedFiles = 5
	isoMilliseconds = "2006-01-02T15:04:05.000Z"
)

var (
	runningUnderTest = testing.Testing
	localFileLock    sync.Mutex
	recordsInFile    int
)

type localPayload struct {
	Context json.RawMessage `json:"context,omitempty"`
	Error   *errorPayload   `json:"error,omitempty"`
}

type localEntry struct {
	Timestamp string       `json:"timestamp"`
	Severity  Severity     `json:"severity"`
	Message   string       `json:"message"`
	Labels    Labels       `json:"labels"`
	Payload   localPayload `json:"jsonPayload"`
}

func writesLocalFile(folder string) bool {
	return folder != "" && os.Getenv("K_SERVICE") == "" && !runningUnderTest()
}

func openLocalFile(folder string) {
	if !writesLocalFile(folder) {
		return
	}
	localFileLock.Lock()
	defer localFileLock.Unlock()
	recordsInFile = 0
	if err := makeSelfIgnoringFolder(folder); err != nil {
		notice("Failed to make the log folder: %v", err)
		return
	}
	rotate(folder)
}

func makeSelfIgnoringFolder(folder string) error {
	if err := os.MkdirAll(folder, 0o755); err != nil {
		return err
	}
	ignore, err := os.OpenFile(filepath.Join(folder, ".gitignore"), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if errors.Is(err, fs.ErrExist) {
		return nil
	}
	if err != nil {
		return err
	}
	_, err = ignore.WriteString("*\n")
	return errors.Join(err, ignore.Close())
}

func rotate(folder string) {
	stamp := strings.NewReplacer(":", "-", ".", "-").Replace(time.Now().UTC().Format(isoMilliseconds))
	err := os.Rename(filepath.Join(folder, localFileName), filepath.Join(folder, "dev-"+stamp+".jsonl"))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		notice("Failed to rotate log file: %v", err)
		return
	}
	rotatedOldestFirst, err := filepath.Glob(filepath.Join(folder, "dev-*.jsonl"))
	if err != nil {
		notice("Failed to rotate log file: %v", err)
		return
	}
	slices.Sort(rotatedOldestFirst)
	for _, old := range rotatedOldestFirst[:max(0, len(rotatedOldestFirst)-maxRotatedFiles)] {
		if err := os.Remove(old); err != nil && !errors.Is(err, fs.ErrNotExist) {
			notice("Failed to rotate log file: %v", err)
		}
	}
}

func appendReceivedToLocalFile(folder string, entry receivedEntry) {
	if !writesLocalFile(folder) {
		return
	}
	encoded := encodeJSON(objectOf(
		"timestamp", time.Now().UTC().Format(isoMilliseconds),
		"severity", string(entry.severity),
		"message", entry.message,
		"labels", entry.labels,
		"jsonPayload", entry.payload,
	))
	if err := appendLine(folder, encoded); err != nil {
		notice("Failed to write to log file: %v", err)
	}
}

func appendToLocalFile(folder string, line record, labels Labels, context json.RawMessage) {
	if !writesLocalFile(folder) {
		return
	}
	payload := localPayload{Context: context, Error: line.err}
	if line.stack != nil {
		withStack := *line.err
		withStack.Stack = line.stack.full()
		payload.Error = &withStack
	}
	encoded, err := marshal(localEntry{
		Timestamp: time.Now().UTC().Format(isoMilliseconds),
		Severity:  line.severity,
		Message:   line.message,
		Labels:    labels,
		Payload:   payload,
	})
	if err == nil {
		err = appendLine(folder, encoded)
	}
	if err != nil {
		notice("Failed to write to log file: %v", err)
	}
}

func appendLine(folder string, encoded []byte) error {
	localFileLock.Lock()
	defer localFileLock.Unlock()
	if recordsInFile >= maxRecords {
		rotate(folder)
		recordsInFile = 0
	}
	file, err := os.OpenFile(filepath.Join(folder, localFileName), os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	_, err = file.Write(append(encoded, '\n'))
	if err == nil {
		recordsInFile++
	}
	return errors.Join(err, file.Close())
}
