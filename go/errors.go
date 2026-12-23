package fsl

import (
	"fmt"
	"reflect"
	"strings"
	"unicode"
)

type errorPayload struct {
	Message string `json:"message"`
	Stack   string `json:"stack,omitempty"`
	Name    string `json:"name,omitempty"`
	Cause   string `json:"cause,omitempty"`
}

const (
	nilErrorText   = "<nil>"
	plainErrorType = "error"
	noMessageText  = "(no message)"
)

var typesWithoutATypeOfTheirOwn = map[string]bool{
	"*errors.errorString": true,
	"*errors.joinError":   true,
	"*fmt.wrapError":      true,
	"*fmt.wrapErrors":     true,
}

func textOfError(err error) (text string) {
	if err == nil {
		return nilErrorText
	}
	defer func() {
		if failure := recover(); failure != nil {
			text = fmt.Sprintf("<%T: its Error method panicked: %v>", err, failure)
		}
	}()
	return err.Error()
}

func messageOrNameWhenBlank(message string, names ...string) string {
	for _, text := range append([]string{message}, names...) {
		if strings.TrimFunc(text, isSpaceInJavaScript) != "" {
			return text
		}
	}
	return noMessageText
}

func isSpaceInJavaScript(r rune) bool {
	const byteOrderMark, nextLine = '\uFEFF', '\u0085'
	return r == byteOrderMark || r != nextLine && unicode.IsSpace(r)
}

func errorType(err error) string {
	if found := firstOwnType(err, 0); found != "" {
		return found
	}
	return plainErrorType
}

func firstOwnType(err error, depth int) string {
	if err == nil || depth > maxWrapDepth {
		return ""
	}
	if name := reflect.TypeOf(err).String(); !typesWithoutATypeOfTheirOwn[name] {
		return strings.TrimLeft(name, "*")
	}
	one, several := wrappedBy(err)
	if one != nil {
		return firstOwnType(one, depth+1)
	}
	for _, branch := range several {
		if found := firstOwnType(branch, depth+1); found != "" {
			return found
		}
	}
	return ""
}

func payloadOf(err error, message string) *errorPayload {
	payload := &errorPayload{Message: message, Name: errorType(err)}
	if cause, _ := wrappedBy(err); cause != nil {
		payload.Cause = textOfError(cause)
	}
	return payload
}
