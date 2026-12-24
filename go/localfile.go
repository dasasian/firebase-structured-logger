package fsl

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"
)

const (
	localFileName   = "dev.jsonl"
	maxRecords      = 2000
	maxRotatedFiles = 5
	isoMilliseconds = "2006-01-02T15:04:05.000Z"

	localAttachmentsFolder    = "attachments"
	longestFileNameBytes      = 200
	longestExtensionKeptBytes = 20
	charactersNoFileNameHolds = `<>:"/\|?*`

	rotationLockFolder         = ".rotating"
	lockOfAKilledProcessMaxAge = 10 * time.Second
)

var (
	runningUnderTest = testing.Testing
	localFileLock    sync.Mutex
	counted          linesCounted

	logIDAsFslWritesIt          = regexp.MustCompile(`^[0-9A-HJKMNP-TV-Z]{26}$`)
	namesWindowsKeepsForDevices = regexp.MustCompile(`(?i)^(con|prn|aux|nul|com[0-9]|lpt[0-9]) *(\.|$)`)
)

type linesCounted struct {
	file        os.FileInfo
	bytes       int64
	lines       int
	endsMidLine bool
}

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
	counted = linesCounted{}
	if err := makeSelfIgnoringFolder(folder); err != nil {
		notice("Failed to make the log folder: %v", err)
	}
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
		if err := removeWithTheFilesOfItsEntries(folder, old); err != nil && !errors.Is(err, fs.ErrNotExist) {
			notice("Failed to rotate log file: %v", err)
		}
	}
}

func removeWithTheFilesOfItsEntries(folder, logFile string) error {
	written, err := os.ReadFile(logFile)
	if err != nil {
		return err
	}
	for text := range bytes.Lines(written) {
		var line struct {
			Labels struct {
				LogID string `json:"logId"`
			} `json:"labels"`
		}
		_ = json.Unmarshal(text, &line)
		if logIDAsFslWritesIt.MatchString(line.Labels.LogID) {
			if err := os.RemoveAll(filepath.Join(folder, localAttachmentsFolder, line.Labels.LogID)); err != nil {
				return err
			}
		}
	}
	return os.Remove(logFile)
}

// localFilePath is the local log file while it is written, and else empty.
func localFilePath(folder string) string {
	if !writesLocalFile(folder) {
		return ""
	}
	return filepath.Join(folder, localFileName)
}

func splitExtension(name string) (stem, extension string) {
	if dot := strings.LastIndexByte(name, '.'); dot > 0 {
		return name[:dot], name[dot:]
	}
	return name, ""
}

func cutToBytes(text string, maxBytes int) string {
	end := min(len(text), maxBytes)
	for end > 0 && end < len(text) && !utf8.RuneStart(text[end]) {
		end--
	}
	return text[:end]
}

func shortEnoughForADisk(name string) string {
	if len(name) <= longestFileNameBytes {
		return name
	}
	stem, extension := splitExtension(name)
	if len(extension) > longestExtensionKeptBytes {
		return cutToBytes(name, longestFileNameBytes)
	}
	return cutToBytes(stem, longestFileNameBytes-len(extension)) + extension
}

// localFileNameOf is the name a sender's file has on disk: one that names a file inside its
// folder on macOS, Linux and Windows. Node gives the same; testdata/localfiles/names.jsonl
// holds both.
func localFileNameOf(sent string) string {
	name := strings.Map(func(character rune) rune {
		if character < ' ' || character == 0x7f || strings.ContainsRune(charactersNoFileNameHolds, character) {
			return '_'
		}
		return character
	}, strings.ToValidUTF8(sent, "\uFFFD"))
	name = shortEnoughForADisk(name)
	kept := strings.TrimRight(name, ". ")
	name = kept + strings.Repeat("_", len(name)-len(kept))
	if name == "" {
		return "_"
	}
	if namesWindowsKeepsForDevices.MatchString(name) {
		return "_" + name
	}
	return name
}

func writeUnderAFreeName(folder, name string, content []byte) error {
	stem, extension := splitExtension(name)
	for number := 1; ; number++ {
		tried := name
		if number > 1 {
			tried = stem + "-" + strconv.Itoa(number) + extension
		}
		path := filepath.Join(folder, tried)
		file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return err
		}
		_, err = file.Write(content)
		if err = errors.Join(err, file.Close()); err != nil {
			os.Remove(path)
		}
		return err
	}
}

// saveBesideLocalFile saves an entry's files in attachments/<logId>/ and says how many it saved.
func saveBesideLocalFile(folder, logID string, files map[string][]byte) (saved int) {
	entryFolder := filepath.Join(folder, localAttachmentsFolder, logID)
	for _, sent := range slices.Sorted(maps.Keys(files)) {
		err := makeSelfIgnoringFolder(folder)
		if err == nil {
			err = os.MkdirAll(entryFolder, 0o755)
		}
		if err == nil {
			err = writeUnderAFreeName(entryFolder, localFileNameOf(sent), files[sent])
		}
		if err != nil {
			notice("Failed to save an attachment beside the log file: %v", err)
			continue
		}
		saved++
	}
	return saved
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

func countLines(path string, known linesCounted) (linesCounted, error) {
	file, err := os.Open(path)
	if errors.Is(err, fs.ErrNotExist) {
		return linesCounted{}, nil
	}
	if err != nil {
		return linesCounted{}, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return linesCounted{}, err
	}
	if known.file == nil || !os.SameFile(known.file, info) || info.Size() < known.bytes {
		known = linesCounted{}
	}
	added, err := io.ReadAll(io.NewSectionReader(file, known.bytes, info.Size()-known.bytes))
	if err != nil {
		return linesCounted{}, err
	}
	if len(added) > 0 {
		known.endsMidLine = added[len(added)-1] != '\n'
	}
	known.file = info
	known.bytes += int64(len(added))
	known.lines += bytes.Count(added, []byte{'\n'})
	return known, nil
}

func rotateUnlessAnotherProcessIs(folder string) error {
	lock := filepath.Join(folder, rotationLockFolder)
	if err := os.Mkdir(lock, 0o755); err != nil {
		if !errors.Is(err, fs.ErrExist) {
			return err
		}
		if info, err := os.Stat(lock); err == nil && time.Since(info.ModTime()) > lockOfAKilledProcessMaxAge {
			os.Remove(lock)
		}
		return nil
	}
	defer os.Remove(lock)
	now, err := countLines(filepath.Join(folder, localFileName), linesCounted{})
	if err == nil && now.lines >= maxRecords {
		rotate(folder)
	}
	return err
}

func appendLine(folder string, encoded []byte) (err error) {
	localFileLock.Lock()
	defer localFileLock.Unlock()
	path := filepath.Join(folder, localFileName)
	if counted, err = countLines(path, counted); err != nil {
		return err
	}
	if counted.lines >= maxRecords {
		if err := rotateUnlessAnotherProcessIs(folder); err != nil {
			return err
		}
		if counted, err = countLines(path, linesCounted{}); err != nil {
			return err
		}
	}
	line := append(encoded, '\n')
	if counted.endsMidLine {
		line = append([]byte{'\n'}, line...)
	}
	file, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o644)
	if err != nil {
		return err
	}
	_, err = file.Write(line)
	return errors.Join(err, file.Close())
}
