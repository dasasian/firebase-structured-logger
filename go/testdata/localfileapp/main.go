// The program that localfile_test.go starts. Arguments: <log folder> [file | one | many <writer> <entries>]
package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	fsl "github.com/dasasian/firebase-structured-logger/go"
)

func main() {
	folder := os.Args[1]
	fsl.InitLogger(fsl.Config{AppID: "shop", LogLocalDir: folder})
	ctx := context.Background()
	switch append(os.Args[2:], "")[0] {
	case "file":
		fsl.LogWarn(ctx, "feedback", fsl.Attachments{"screenshot.png": []byte("png")})
	case "one":
		fsl.LogWarn(ctx, "one more")
	case "many":
		writer := os.Args[3]
		entries, _ := strconv.Atoi(os.Args[4])
		untilBothAreReady(filepath.Join(folder, "ready-"+writer))
		for i := range entries {
			fsl.LogWarn(ctx, fmt.Sprint(writer, " ", i))
		}
	default:
		_ = fsl.WithLogging(ctx, fsl.Call{FunctionName: "orders", UserID: "u1"}, func(ctx context.Context) error {
			fsl.LogWarn(ctx, "Coupon expired", nil, fsl.Context{"items": 2})
			fsl.LogInfo(ctx, "below the floor")
			return errors.New("card declined")
		})
	}
}

func untilBothAreReady(mine string) {
	if err := os.WriteFile(mine, nil, 0o644); err != nil {
		panic(err)
	}
	for {
		ready, _ := filepath.Glob(filepath.Join(filepath.Dir(mine), "ready-*"))
		if len(ready) >= 2 {
			return
		}
		time.Sleep(time.Millisecond)
	}
}
