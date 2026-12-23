package fsl

import (
	"context"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

var (
	chromeFrameWithFunction    = regexp.MustCompile(`^at\s+(.+?)\s+\((.+?):(\d+):(\d+)\)$`)
	chromeFrameWithoutFunction = regexp.MustCompile(`^at\s+(.+?):(\d+):(\d+)$`)
	firefoxOrSafariFrame       = regexp.MustCompile(`^(.*?)@(.+?):(\d+):(\d+)$`)
	bundleInAddress            = regexp.MustCompile(`/([^/]+\.js)(?:[?#].*)?$`)
)

type stackFrame struct {
	raw, fileName, functionName string
	line, column                int
}

func parseWebStack(stack string) []stackFrame {
	number := func(text string) int {
		value, _ := strconv.Atoi(text)
		return value
	}
	var frames []stackFrame
	for line := range strings.SplitSeq(stack, "\n") {
		trimmed := strings.TrimFunc(line, isSpaceInJavaScript)
		if trimmed == "" {
			continue
		}
		frame := stackFrame{raw: trimmed}
		if found := chromeFrameWithFunction.FindStringSubmatch(trimmed); found != nil {
			frame.functionName, frame.fileName, frame.line, frame.column = found[1], found[2], number(found[3]), number(found[4])
		} else if found := chromeFrameWithoutFunction.FindStringSubmatch(trimmed); found != nil {
			frame.functionName, frame.fileName, frame.line, frame.column = "anonymous", found[1], number(found[2]), number(found[3])
		} else if found := firefoxOrSafariFrame.FindStringSubmatch(trimmed); found != nil {
			frame.functionName, frame.fileName, frame.line, frame.column = found[1], found[2], number(found[3]), number(found[4])
			if frame.functionName == "" {
				frame.functionName = "anonymous"
			}
		}
		frames = append(frames, frame)
	}
	return frames
}

func bundleOf(address string) string {
	if found := bundleInAddress.FindStringSubmatch(address); found != nil {
		return found[1]
	}
	return ""
}

func mapsOfBundles(ctx context.Context, releaseID string, frames []stackFrame) map[string]*sourceMap {
	found := map[string]*sourceMap{}
	for _, frame := range frames {
		if bundle := bundleOf(frame.fileName); bundle != "" {
			found[bundle] = nil
		}
	}
	var lock sync.Mutex
	var loading sync.WaitGroup
	for _, bundle := range keysOf(found) {
		loading.Go(func() {
			defer neverBringTheServerDown()
			loaded := sourceMaps.find(ctx, releaseID, bundle)
			lock.Lock()
			defer lock.Unlock()
			found[bundle] = loaded
		})
	}
	loading.Wait()
	for bundle, loaded := range found {
		if loaded == nil {
			delete(found, bundle)
		}
	}
	return found
}

func keysOf(found map[string]*sourceMap) []string {
	keys := make([]string, 0, len(found))
	for key := range found {
		keys = append(keys, key)
	}
	return keys
}

// readableStack is the stack with each frame that a map of the release knows put back to
// where it was written. It is the stack as it came when there is no map to read it with, and
// when reading it panics.
func readableStack(ctx context.Context, releaseID, stack string) (readable string) {
	defer func() {
		if failure := recover(); failure != nil {
			notice("Symbolication failed, so the stack is as it came: %v", failure)
			readable = stack
		}
	}()
	frames := parseWebStack(stack)
	maps := mapsOfBundles(ctx, releaseID, frames)
	if len(maps) == 0 {
		return stack
	}
	sourceMaps.decoding.Lock()
	defer sourceMaps.decoding.Unlock()
	decoded := map[string]decodedMap{}
	for bundle, loaded := range maps {
		decoded[bundle] = loaded.decoded()
	}
	lines := make([]string, len(frames))
	for i, frame := range frames {
		if frame.fileName == "" {
			lines[i] = frame.raw
			continue
		}
		if found, there := decoded[bundleOf(frame.fileName)]; there && frame.line != 0 && frame.column != 0 {
			if position, ok := found.position(frame.line, frame.column); ok {
				frame.fileName, frame.line, frame.column = position.source, position.line, position.column
				if position.name != "" {
					frame.functionName = position.name
				}
			}
		}
		lines[i] = "    at " + frame.functionName + " (" + frame.fileName + ":" + strconv.Itoa(frame.line) + ":" + strconv.Itoa(frame.column) + ")"
	}
	return strings.Join(lines, "\n")
}
