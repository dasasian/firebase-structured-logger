package fsl

import (
	"slices"
	"strings"
	"unicode/utf16"
)

const (
	maxReceivedNesting        = 1000
	nestedTooDeeplyText       = "[nested too deeply]"
	googleFieldPrefix         = "logging.googleapis.com/"
	labelThatNamesWhatWasLeft = "ignoredFields"
)

var fieldsAnEntryCannotSet = map[string]bool{
	"severity": true, "message": true, "time": true, "timestamp": true, "timestampSeconds": true,
	"timestampNanos": true, "httpRequest": true, "serviceContext": true, "stack_trace": true,
	"@type": true, "eventTime": true, "ignoredFields": true,
}

type receivedEntry struct {
	message     string
	severity    Severity
	labels      *object
	payload     *object
	attachments *object
	timestamp   string
}

type leftOutParts struct{ *object }

func (l leftOutParts) add(name string, value any) {
	if isNestedTooDeeply(value) {
		value = nestedTooDeeplyText
	}
	l.set(name, value)
}

func isNestedTooDeeply(value any) bool {
	type found struct {
		value any
		depth int
	}
	unvisited := []found{{value, 1}}
	for len(unvisited) > 0 {
		next := unvisited[len(unvisited)-1]
		unvisited = unvisited[:len(unvisited)-1]
		var inside []any
		switch container := next.value.(type) {
		case *object:
			for _, inner := range container.values {
				inside = append(inside, inner)
			}
		case []any:
			inside = container
		default:
			continue
		}
		if next.depth > maxReceivedNesting {
			return true
		}
		for _, inner := range inside {
			unvisited = append(unvisited, found{inner, next.depth + 1})
		}
	}
	return false
}

func isFalsy(value any) bool {
	return value == nil || value == "" || value == false || value == float64(0)
}

// readReceivedEntry reads what a sender called an entry, by the rules of the Node receiver.
// refused says why nothing of it can be written.
func readReceivedEntry(data any) (entry receivedEntry, refused string) {
	const missing = "Missing message or severity"
	sent, isObject := data.(*object)
	if !isObject {
		return entry, missing
	}
	message, isText := sent.value("message").(string)
	severity := sent.value("severity")
	if !isText || isFalsy(severity) {
		return entry, missing
	}
	name, isText := severity.(string)
	if !Severity(name).known() {
		if !isText {
			name = "not a text"
		}
		return entry, "Invalid severity: " + name
	}

	leftOut := leftOutParts{newObject()}
	entry.severity = Severity(name)
	entry.labels = readLabels(sent.value("labels"), leftOut)
	entry.payload = readPayload(sent.value("jsonPayload"), leftOut)
	entry.attachments = readAttachments(sent.value("attachments"), leftOut)
	switch timestamp := sent.value("timestamp").(type) {
	case string:
		entry.timestamp = timestamp
	case nil:
	default:
		leftOut.add("timestamp", timestamp)
	}

	if leftOut.size() > 0 {
		names := slices.Clone(leftOut.keys)
		slices.SortFunc(names, func(a, b string) int {
			return slices.Compare(utf16.Encode([]rune(a)), utf16.Encode([]rune(b)))
		})
		entry.labels.set(labelThatNamesWhatWasLeft, strings.Join(names, ","))
		entry.payload.set(labelThatNamesWhatWasLeft, leftOut.object)
	}
	errorPart, _ := entry.payload.value("error").(*object)
	entry.message = messageOrNameWhenBlank(message, errorPart.text("name"), entry.labels.text("errorType"))
	return entry, ""
}

func readLabels(sent any, leftOut leftOutParts) *object {
	labels := newObject()
	if sent == nil {
		return labels
	}
	given, isObject := sent.(*object)
	if !isObject {
		leftOut.add("labels", sent)
		return labels
	}
	for _, name := range given.orderedKeys() {
		value := given.values[name]
		var text string
		switch known := value.(type) {
		case nil:
		case string:
			text = known
		case bool:
			text = "false"
			if known {
				text = "true"
			}
		case float64:
			text = numberText(known)
		default:
			leftOut.add("labels."+name, value)
			continue
		}
		if name == labelThatNamesWhatWasLeft {
			leftOut.add("labels."+name, value)
		} else if value != nil {
			labels.set(name, text)
		}
	}
	return labels
}

func readPayload(sent any, leftOut leftOutParts) *object {
	payload := newObject()
	if sent == nil {
		return payload
	}
	given, isObject := sent.(*object)
	if !isObject {
		leftOut.add("jsonPayload", sent)
		return payload
	}
	for _, name := range given.orderedKeys() {
		value := given.values[name]
		switch {
		case fieldsAnEntryCannotSet[name] || strings.HasPrefix(name, googleFieldPrefix) || isNestedTooDeeply(value):
			leftOut.add(name, value)
		case name == "error":
			if kept, ok := readError(value, leftOut); ok {
				payload.set(name, kept)
			}
		case name == "breadcrumbs":
			if kept, ok := readBreadcrumbs(value, leftOut); ok {
				payload.set(name, kept)
			}
		default:
			payload.set(name, value)
		}
	}
	return payload
}

func readError(value any, leftOut leftOutParts) (any, bool) {
	if value == nil {
		return nil, true
	}
	found, isObject := value.(*object)
	if !isObject {
		leftOut.add("error", value)
		return nil, false
	}
	if readable, there := found.get("readableStack"); there {
		leftOut.add("error.readableStack", readable)
		found = found.clone()
		found.remove("readableStack")
	}
	stack := found.value("stack")
	if _, isText := stack.(string); isText || stack == nil {
		return found, true
	}
	leftOut.add("error.stack", stack)
	withoutStack := found.clone()
	withoutStack.remove("stack")
	return withoutStack, true
}

func readBreadcrumbs(value any, leftOut leftOutParts) (any, bool) {
	if value == nil {
		return nil, true
	}
	list, isList := value.([]any)
	if !isList {
		leftOut.add("breadcrumbs", value)
		return nil, false
	}
	steps, notSteps := []any{}, []any{}
	for _, step := range list {
		if _, isObject := step.(*object); isObject {
			steps = append(steps, step)
		} else {
			notSteps = append(notSteps, step)
		}
	}
	if len(notSteps) > 0 {
		leftOut.add("breadcrumbs", notSteps)
	}
	return steps, true
}

func readAttachments(sent any, leftOut leftOutParts) *object {
	files := newObject()
	if sent == nil {
		return files
	}
	given, isObject := sent.(*object)
	if !isObject {
		leftOut.add("attachments", sent)
		return files
	}
	for _, name := range given.orderedKeys() {
		if _, isText := given.values[name].(string); isText {
			files.set(name, given.values[name])
		} else {
			leftOut.add("attachments."+name, given.values[name])
		}
	}
	return files
}
