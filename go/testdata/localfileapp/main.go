// A server's process that is no test, for TestTheLocalLogFileOfAProcessThatIsNoTest.
package main

import (
	"context"
	"errors"
	"os"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

func main() {
	fsl.InitLogger(fsl.Config{AppID: "shop", LogLocalDir: os.Args[1]})
	_ = fsl.WithLogging(context.Background(), fsl.Call{FunctionName: "orders", UserID: "u1"}, func(ctx context.Context) error {
		fsl.LogWarn(ctx, "Coupon expired", nil, fsl.Context{"items": 2})
		fsl.LogInfo(ctx, "below the floor")
		return errors.New("card declined")
	})
}
