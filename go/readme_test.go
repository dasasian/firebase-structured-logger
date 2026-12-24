package fsl_test

import (
	"net/http"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

func isSignedIn(*http.Request) bool { return true }

// The text of this function is the README's Go quick start; `npm test` compares them.
func Example() {
	fsl.InitLogger(fsl.Config{AppID: "my-app", Bucket: "my-app-logs"})

	http.Handle("/fsl-client-logs", fsl.NewHTTPLogHandler(isSignedIn, fsl.HTTPLogConfig{}))
}
