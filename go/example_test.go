package fsl_test

import (
	"context"
	"errors"
	"net/http"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

// httpError is an app's own way to refuse a call.
type httpError struct {
	status  int
	code    string
	message string
}

func (e *httpError) Error() string { return e.message }

func refusedCall(err error) (string, int, bool) {
	var refused *httpError
	if errors.As(err, &refused) {
		return refused.code, refused.status, true
	}
	return "", 0, false
}

func signedInUser(*http.Request) string { return "u1" }

func placeOrder(ctx context.Context) error {
	fsl.LogWarn(ctx, "Coupon expired", fsl.Labels{"couponId": "c1"}, fsl.Context{"items": 2})
	return &httpError{http.StatusNotFound, "not-found", "No such order"}
}

// logged turns a handler that returns an error into an http.Handler, with every call of the
// server passing through this one place.
func logged(functionName string, handler func(http.ResponseWriter, *http.Request) error) http.Handler {
	return fsl.WithRequestTrace(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		call := fsl.Call{FunctionName: functionName, UserID: signedInUser(r), RefusalOf: refusedCall}
		err := fsl.WithLogging(r.Context(), call, func(ctx context.Context) error {
			return handler(w, r.WithContext(ctx))
		})
		var refused *httpError
		switch {
		case errors.As(err, &refused):
			http.Error(w, refused.message, refused.status)
		case err != nil:
			http.Error(w, "Something went wrong", http.StatusInternalServerError)
		}
	}))
}

// A net/http handler returns no error, so the app wraps handlers that do.
func ExampleWithLogging_netHTTP() {
	fsl.InitLogger(fsl.Config{AppID: "my-app"})

	http.Handle("/orders", logged("orders", func(w http.ResponseWriter, r *http.Request) error {
		return placeOrder(r.Context())
	}))
}

// An interceptor of an RPC library calls the next handler inside WithLogging. This one has
// the shape of a gRPC unary interceptor.
func ExampleWithLogging_interceptor() {
	type handlerFunc func(ctx context.Context, request any) (any, error)

	intercept := func(ctx context.Context, request any, method string, headers http.Header, next handlerFunc) (response any, err error) {
		call := fsl.Call{FunctionName: method, RefusalOf: refusedCall}
		err = fsl.WithLogging(fsl.WithTraceHeaders(ctx, headers), call, func(ctx context.Context) error {
			response, err = next(ctx, request)
			return err
		})
		return response, err
	}
	_ = intercept
}

// The labels and the context are each left out when there is none. Inside WithLogging, an
// error that was logged is not written again when the handler returns it, also wrapped.
func ExampleLogError() {
	handler := func(ctx context.Context) error {
		if err := placeOrder(ctx); err != nil {
			fsl.LogError(ctx, err, fsl.Labels{"step": "place"})
			return errors.Join(err)
		}
		return nil
	}
	_ = fsl.WithLogging(context.Background(), fsl.Call{FunctionName: "checkout"}, handler)
}
