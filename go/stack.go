package fsl

import (
	"path"
	"runtime"
	"strings"
)

type stackTrace struct {
	message   string
	goroutine string
	frames    []string
}

const (
	stackTruncationMarker = "    … truncated by fsl"
	maxStackBufferBytes   = 1 << 20
)

var packageFolder = func() string {
	_, file, _, _ := runtime.Caller(0)
	return path.Dir(file)
}()

func currentTraceback() string {
	for size := 16 << 10; ; size *= 2 {
		buffer := make([]byte, size)
		if written := runtime.Stack(buffer, false); written < size || size >= maxStackBufferBytes {
			return string(buffer[:written])
		}
	}
}

func captureStack(message string, panicking bool) *stackTrace {
	goroutine, rest, _ := strings.Cut(strings.TrimRight(currentTraceback(), "\n"), "\n")
	goroutine = withoutProfilerLabels(goroutine)
	frames := framesOf(rest)
	for len(frames) > 0 && isOwnFrame(frames[0]) {
		frames = frames[1:]
	}
	if panicking {
		frames = fromTheFrameThatPanicked(frames)
	}
	return &stackTrace{message: message, goroutine: goroutine, frames: frames}
}

func withoutProfilerLabels(goroutine string) string {
	endOfState := strings.Index(goroutine, "]")
	if endOfState < 0 {
		return goroutine
	}
	state, _, _ := strings.Cut(goroutine[:endOfState], " labels:{")
	return state + "]:"
}

func framesOf(traceback string) []string {
	var frames []string
	for line := range strings.SplitSeq(traceback, "\n") {
		if strings.HasPrefix(line, "\t") && len(frames) > 0 {
			frames[len(frames)-1] += "\n" + line
		} else {
			frames = append(frames, line)
		}
	}
	return frames
}

func isOwnFrame(frame string) bool {
	_, location, found := strings.Cut(frame, "\n\t")
	if !found {
		return false
	}
	file := location[:max(strings.LastIndex(location, ":"), 0)]
	return path.Dir(file) == packageFolder && !strings.HasSuffix(file, "_test.go")
}

func fromTheFrameThatPanicked(frames []string) []string {
	for i, frame := range frames {
		if !strings.HasPrefix(frame, "panic(") {
			continue
		}
		after := frames[i+1:]
		for len(after) > 1 && (strings.HasPrefix(after[0], "runtime.") || strings.HasPrefix(after[0], "internal/")) {
			after = after[1:]
		}
		return after
	}
	return frames
}

func (s *stackTrace) full() string {
	return strings.Join(append([]string{s.message, s.goroutine}, s.frames...), "\n")
}

func (s *stackTrace) shortened(keepFrames int) string {
	parts := []string{truncated(s.message, maxFieldBytes), s.goroutine}
	for _, frame := range s.frames[:min(keepFrames, len(s.frames))] {
		function, location, _ := strings.Cut(frame, "\n")
		parts = append(parts, truncated(function, maxLabelBytes))
		if location != "" {
			parts = append(parts, truncated(location, maxLabelBytes))
		}
	}
	if len(s.frames) > keepFrames {
		parts = append(parts, stackTruncationMarker)
	}
	return strings.Join(parts, "\n")
}
