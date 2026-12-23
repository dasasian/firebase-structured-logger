// Command smoke is the Go half of the Cloud Run leg of `npm run smoke`, built from the working
// tree. It serves what typescript/smoke/cloudrun/server.js serves: /log receives the apps'
// entries, /work writes a line of its own with a file.
//
// The service is private, so Cloud Run's IAM check is the gate and the receiver itself is
// Unauthenticated.
package main

import (
	"cmp"
	"context"
	"log"
	"net/http"
	"os"
	"time"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

func work(w http.ResponseWriter, r *http.Request) {
	runID := r.URL.Query().Get("run")
	call := fsl.Call{FunctionName: "fslSmokeWork", Labels: fsl.Labels{"smokeRunId": runID}}
	fsl.WithLogging(fsl.WithTraceHeaders(r.Context(), r.Header), call, func(ctx context.Context) error {
		fsl.LogWarn(ctx, "[fsl-verify] own line "+runID, fsl.Attachments{"own-" + runID + ".txt": []byte("own " + runID)})
		return nil
	})
	w.WriteHeader(http.StatusNoContent)
}

func main() {
	fsl.InitLogger(fsl.Config{
		AppID:       cmp.Or(os.Getenv("FSL_SMOKE_APP_ID"), "smoke-app"),
		MinSeverity: fsl.SeverityDebug,
		Bucket:      os.Getenv("FSL_SMOKE_BUCKET"),
	})

	routes := http.NewServeMux()
	routes.Handle("/log", fsl.NewHTTPLogHandler(fsl.Unauthenticated, fsl.HTTPLogConfig{}))
	routes.HandleFunc("/work", work)
	server := &http.Server{
		Addr:        ":" + cmp.Or(os.Getenv("PORT"), "8080"),
		Handler:     routes,
		ReadTimeout: time.Minute,
	}
	log.Fatal(server.ListenAndServe())
}
