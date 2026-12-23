package fsl_test

import (
	"context"
	"net/http"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

func isSignedIn(*http.Request) bool { return true }

func chargeCard(context.Context, *http.Request) error { return nil }

// The text of this function is the README's Go quick start; `npm test` compares them.
func Example() {
	fsl.InitLogger(fsl.Config{AppID: "my-app", Bucket: "my-app-logs"})

	http.Handle("/fsl-client-logs", fsl.NewHTTPLogHandler(isSignedIn, fsl.HTTPLogConfig{}))

	http.Handle("/checkout", fsl.WithRequestTrace(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		err := fsl.WithLogging(r.Context(), fsl.Call{FunctionName: "checkout"}, func(ctx context.Context) error {
			return chargeCard(ctx, r)
		})
		if err != nil {
			http.Error(w, "Something went wrong", http.StatusInternalServerError)
		}
	})))
}
