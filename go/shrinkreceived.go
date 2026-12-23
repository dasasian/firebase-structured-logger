package fsl

import (
	"regexp"
	"slices"
	"strings"
)

const (
	maxLastResortErrorTextBytes  = 4 * 1024
	maxLastResortStackBytes      = 10 * 1024
	breadcrumbsKeptWhenShrinking = 10
	labelsField                  = "logging.googleapis.com/labels"
	traceFieldName               = "logging.googleapis.com/trace"
)

var stackFrameLine = regexp.MustCompile(`^[\s\p{Z}]+at |@[^\s\p{Z}]*:\d+:\d+$`)

var fieldsShrinkingKeeps = map[string]bool{
	"severity": true, "timestamp": true, "message": true, labelsField: true, traceFieldName: true,
	"stack_trace": true, "serviceContext": true, "error": true, "breadcrumbs": true,
}

func bytesOfText(text string) int { return len(appendQuoted(nil, text)) - 2 }

func truncatedValue(value any, maxBytes int) any {
	if text, isText := value.(string); isText {
		return truncatedBy(text, maxBytes, bytesOfText)
	}
	encoded := string(encodeJSON(value))
	if len(encoded) <= maxBytes {
		return value
	}
	return truncatedBy(encoded, maxBytes, bytesOfText)
}

func withTruncatedFields(found *object, maxBytes int, names ...string) *object {
	next := found.clone()
	for _, name := range names {
		if value, there := next.get(name); there {
			next.set(name, truncatedValue(value, maxBytes))
		}
	}
	return next
}

func truncatedStack(stack string, message any, keepFrames int) string {
	lines := strings.Split(stack, "\n")
	linesOfTheMessage := 0
	if said, isText := message.(string); isText && said != "" {
		if start := strings.Index(stack, said); start >= 0 {
			linesOfTheMessage = strings.Count(stack[:start+len(said)], "\n") + 1
		}
	}
	firstFrame := len(lines)
	for i := linesOfTheMessage; i < len(lines); i++ {
		if stackFrameLine.MatchString(lines[i]) {
			firstFrame = i
			break
		}
	}
	var kept []string
	if firstFrame > 0 {
		kept = append(kept, truncatedBy(strings.Join(lines[:firstFrame], "\n"), maxFieldBytes, bytesOfText))
	}
	frames := lines[firstFrame:]
	for _, frame := range frames[:min(keepFrames, len(frames))] {
		kept = append(kept, truncatedBy(frame, maxLabelBytes, bytesOfText))
	}
	if len(frames) > keepFrames {
		kept = append(kept, stackTruncationMarker)
	}
	return strings.Join(kept, "\n")
}

func withStacksOfOriginal(line, original *object, keepFrames int) *object {
	originalError, _ := original.value("error").(*object)
	next := line.clone()
	if stack, isText := original.value("stack_trace").(string); isText {
		next.set("stack_trace", truncatedStack(stack, originalError.value("message"), keepFrames))
	}
	if stack, isText := originalError.value("stack").(string); isText {
		kept, _ := next.value("error").(*object)
		if kept == nil {
			kept = newObject()
		}
		kept = kept.clone()
		kept.set("stack", truncatedStack(stack, originalError.value("message"), keepFrames))
		next.set("error", kept)
	}
	return next
}

func withoutTheIgnoredValues(line *object) *object {
	next := line.clone()
	next.remove(labelThatNamesWhatWasLeft)
	return next
}

func withFewerBreadcrumbData(line *object) *object {
	steps, isList := line.value("breadcrumbs").([]any)
	if !isList {
		return line
	}
	var kept []any
	for _, step := range steps[max(0, len(steps)-breadcrumbsKeptWhenShrinking):] {
		if found, isObject := step.(*object); isObject {
			found = found.clone()
			found.remove("data")
			step = found
		}
		kept = append(kept, step)
	}
	next := line.clone()
	next.set("breadcrumbs", kept)
	return next
}

func withoutOtherPayloadFields(line *object) *object {
	next := newObject()
	for _, key := range line.keys {
		if fieldsShrinkingKeeps[key] {
			next.set(key, line.values[key])
		}
	}
	return next
}

func withShorterTexts(line *object) *object {
	next := withTruncatedFields(line, maxFieldBytes, "message")
	if found, isObject := next.value("error").(*object); isObject {
		next.set("error", withTruncatedFields(found, maxFieldBytes, "message", "name", "cause"))
	}
	if steps, isList := next.value("breadcrumbs").([]any); isList {
		var kept []any
		for _, step := range steps {
			if found, isObject := step.(*object); isObject {
				step = withTruncatedFields(found, maxLabelBytes, "timestamp", "type", "name")
			}
			kept = append(kept, step)
		}
		next.set("breadcrumbs", kept)
	}
	return next
}

func withShorterLabels(line *object) *object {
	next := line.clone()
	labels := next.value(labelsField).(*object)
	next.set(labelsField, withTruncatedFields(labels, maxLabelBytes, labels.keys...))
	if service, isObject := next.value("serviceContext").(*object); isObject {
		next.set("serviceContext", withTruncatedFields(service, maxLabelBytes, "service", "version"))
	}
	return next
}

func withFewerLabels(line *object) *object {
	labels := line.value(labelsField).(*object)
	keys := labels.orderedKeys()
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
	kept, total := newObject(), 0
	for _, key := range keys {
		size := len(encodeJSON(objectOf(key, labels.values[key])))
		if total+size > maxAllLabelsBytes {
			continue
		}
		total += size
		kept.set(key, labels.values[key])
	}
	next := line.clone()
	next.set(labelsField, kept)
	return next
}

func onlyTheFieldsFslWrites(line *object) *object {
	kept := objectOf(labelsField, line.value(labelsField))
	for _, field := range []struct {
		name     string
		maxBytes int
	}{
		{"severity", maxLabelBytes}, {"message", maxFieldBytes}, {"timestamp", maxLabelBytes},
		{traceFieldName, maxLabelBytes}, {"stack_trace", maxLastResortStackBytes},
	} {
		if value, there := line.get(field.name); there {
			kept.set(field.name, truncatedValue(value, field.maxBytes))
		}
	}
	only := func(found *object, names ...string) *object {
		picked := newObject()
		for _, name := range names {
			if value, there := found.get(name); there {
				picked.set(name, value)
			}
		}
		return picked
	}
	if service, isObject := line.value("serviceContext").(*object); isObject {
		kept.set("serviceContext", only(service, "service", "version"))
	}
	if found, isObject := line.value("error").(*object); isObject {
		picked := only(found, "message", "name", "cause", "stack")
		picked = withTruncatedFields(picked, maxLastResortErrorTextBytes, "message", "name", "cause")
		kept.set("error", withTruncatedFields(picked, maxLastResortStackBytes, "stack"))
	}
	return kept
}

func truncatedToWholeLines(text string, maxBytes int) string {
	cut := truncatedBy(text, maxBytes-bytesOfText("\n"+stackTruncationMarker), bytesOfText)
	if cut == text {
		return text
	}
	return cut[:max(strings.LastIndexByte(cut, '\n'), 0)] + "\n" + stackTruncationMarker
}

func withShorterReadableStack(line *object) *object {
	found, _ := line.value("error").(*object)
	readable, isText := found.value("readableStack").(string)
	if !isText {
		return line
	}
	shorter := found.clone()
	shorter.set("readableStack", truncatedToWholeLines(readable, maxLastResortStackBytes))
	next := line.clone()
	next.set("error", shorter)
	return next
}

// shrunkReceived is Node's order of shortening: what is least useful goes first. The line
// given is not changed, since it is also the full copy.
func shrunkReceived(flagged *object) *object {
	steps := []func(*object) *object{
		withoutTheIgnoredValues,
		withFewerBreadcrumbData,
		withoutOtherPayloadFields,
		withShorterReadableStack,
		func(line *object) *object { return withStacksOfOriginal(withShorterTexts(line), flagged, 1<<30) },
		withShorterLabels,
		withFewerLabels,
	}
	for _, frames := range stackFramesToKeepInTurn {
		steps = append(steps, func(line *object) *object { return withStacksOfOriginal(line, flagged, frames) })
	}
	steps = append(steps, onlyTheFieldsFslWrites)
	next := flagged
	for _, step := range steps {
		if len(encodeJSON(next)) <= maxEntryBytes {
			break
		}
		next = step(next)
	}
	return next
}
