package fsl

import (
	"fmt"
	"reflect"
	"strings"
)

type errorPayload struct {
	Message string `json:"message"`
	Stack   string `json:"stack,omitempty"`
	Name    string `json:"name,omitempty"`
	Cause   string `json:"cause,omitempty"`
}

const (
	nilErrorText     = "<nil>"
	plainErrorType   = "error"
	noErrorTypeAtAll = ""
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

func errorType(err error) string {
	if found := firstOwnType(err, 0); found != noErrorTypeAtAll {
		return found
	}
	return plainErrorType
}

func firstOwnType(err error, depth int) string {
	if err == nil || depth > maxWrapDepth {
		return noErrorTypeAtAll
	}
	if name := reflect.TypeOf(err).String(); !typesWithoutATypeOfTheirOwn[name] {
		return strings.TrimLeft(name, "*")
	}
	one, several := wrappedBy(err)
	if one != nil {
		return firstOwnType(one, depth+1)
	}
	for _, branch := range several {
		if found := firstOwnType(branch, depth+1); found != noErrorTypeAtAll {
			return found
		}
	}
	return noErrorTypeAtAll
}

func payloadOf(err error, message string) *errorPayload {
	payload := &errorPayload{Message: message, Name: errorType(err)}
	if cause, _ := wrappedBy(err); cause != nil {
		payload.Cause = textOfError(cause)
	}
	return payload
}
