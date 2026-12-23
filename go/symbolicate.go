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

func mapsOfBundles(ctx context.Context, releaseID string, bundles map[string]bool) map[string]releaseMap {
	found := map[string]releaseMap{}
	var lock sync.Mutex
	var loading sync.WaitGroup
	for bundle := range bundles {
		loading.Go(func() {
			defer neverBringTheServerDown()
			loaded := sourceMaps.find(ctx, releaseID, bundle)
			if loaded.sourceMap == nil {
				return
			}
			lock.Lock()
			defer lock.Unlock()
			found[bundle] = loaded
		})
	}
	loading.Wait()
	return found
}

func keysOf[K comparable, V any](found map[K]V) []K {
	keys := make([]K, 0, len(found))
	for key := range found {
		keys = append(keys, key)
	}
	return keys
}

type frameLookup struct {
	bundle, key string
	known       *originalPosition
}

// lookupsOf says, for each frame that a map can answer, which one and whether the answer is
// remembered.
func lookupsOf(releaseID string, frames []stackFrame) []*frameLookup {
	bucket, prefix := placeOfMap("", "").bucket, currentSettings().SourceMaps.Prefix
	lookups := make([]*frameLookup, len(frames))
	for i, frame := range frames {
		bundle := bundleOf(frame.fileName)
		if bundle == "" || frame.line == 0 || frame.column == 0 {
			continue
		}
		lookups[i] = &frameLookup{bundle: bundle, key: answerKey("web", bucket, prefix, releaseID, bundle, frame.line, frame.column)}
		if known, there := sourceMaps.answers.find(lookups[i].key); there {
			position := known.(originalPosition)
			lookups[i].known = &position
		}
	}
	return lookups
}

// readableStack is the stack with each frame that a map of the release knows put back to
// where it was written. It is the stack as it came when there is no map to read it with, and
// when reading it panics. Only the maps of the frames whose answers are not remembered are
// read.
func readableStack(ctx context.Context, releaseID, stack string) (readable string) {
	defer func() {
		if failure := recover(); failure != nil {
			notice("Symbolication failed, so the stack is as it came: %v", failure)
			readable = stack
		}
	}()
	frames := parseWebStack(stack)
	lookups := lookupsOf(releaseID, frames)
	unknown, anyKnown := map[string]bool{}, false
	for _, lookup := range lookups {
		switch {
		case lookup == nil:
		case lookup.known != nil:
			anyKnown = true
		default:
			unknown[lookup.bundle] = true
		}
	}
	maps := mapsOfBundles(ctx, releaseID, unknown)
	if len(maps) == 0 && !anyKnown {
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
		if lookup := lookups[i]; lookup != nil {
			position := lookup.known
			if found, there := decoded[lookup.bundle]; position == nil && there {
				if answer, ok := found.position(frame.line, frame.column); ok {
					answer.source, answer.name = strings.Clone(answer.source), strings.Clone(answer.name)
					if position = &answer; !maps[lookup.bundle].isOfAnotherRelease {
						sourceMaps.answers.remember(lookup.key, answer)
					}
				}
			}
			if position != nil {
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
