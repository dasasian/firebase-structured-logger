package fsl

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

const aWebMap = `{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}`

type setClock struct {
	mu sync.Mutex
	at time.Time
}

func (c *setClock) now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.at
}

func (c *setClock) pass(duration time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at = c.at.Add(duration)
}

func startClockedBucket(t *testing.T, fake *bucketFake) (*bucketFake, *setClock) {
	t.Helper()
	setUp(t, Config{Bucket: "b"})
	startBucket(t, fake)
	clock := &setClock{at: time.Date(2030, 1, 1, 0, 0, 0, 0, time.UTC)}
	sourceMaps.now = clock.now
	return fake, clock
}

func TestAFailedRequestIsAskedAgainAfterAMinute(t *testing.T) {
	status := http.StatusForbidden
	fake, clock := startClockedBucket(t, &bucketFake{answer: func(int, *http.Request) int { return status }})
	fake.objects["sourcemaps/r1/app.js.map"] = aWebMap
	read := func() (found bool) {
		capture(t, func() { found = sourceMaps.storedMap(context.Background(), "r1", "app.js") != nil })
		return found
	}
	if read() {
		t.Fatal("a map from a request that was refused")
	}
	status = 0
	clock.pass(time.Minute - 1)
	if read() || len(fake.seen()) != 1 {
		t.Errorf("within the minute: %d requests", len(fake.seen()))
	}
	clock.pass(1)
	if !read() || len(fake.seen()) != 2 {
		t.Errorf("after the minute: %d requests", len(fake.seen()))
	}
}

func TestADamagedFileIsAskedAgainAfterAMinute(t *testing.T) {
	fake, clock := startClockedBucket(t, &bucketFake{})
	fake.objects["sourcemaps/r1/app.js.map"] = "<html>"
	read := func() (found bool) {
		capture(t, func() { found = sourceMaps.storedMap(context.Background(), "r1", "app.js") != nil })
		return found
	}
	read()
	fake.objects["sourcemaps/r1/app.js.map"] = aWebMap
	clock.pass(time.Minute - 1)
	if read() || len(fake.seen()) != 1 {
		t.Errorf("within the minute: %d requests", len(fake.seen()))
	}
	clock.pass(1)
	if !read() {
		t.Error("the good file was not read after the minute")
	}
}

func TestAMapUploadedAfterTheFirstErrorOfItsReleaseIsUsed(t *testing.T) {
	fake, clock := startClockedBucket(t, &bucketFake{})
	inFolderWithMaps(t, nil)
	sourceMaps.now = clock.now
	read := func() (got string) {
		capture(t, func() { got = readableStack(context.Background(), "r1", "at f (https://x/app.js:1:1)") })
		return got
	}
	read()
	fake.objects["sourcemaps/r1/app.js.map"] = aWebMap
	clock.pass(10*time.Minute - 1)
	if got := read(); strings.Contains(got, "a.ts") || len(fake.seen()) != 1 {
		t.Errorf("within 10 minutes: %q, %d requests", got, len(fake.seen()))
	}
	clock.pass(1)
	if got := read(); !strings.Contains(got, "a.ts") || len(fake.seen()) != 2 {
		t.Errorf("after 10 minutes: %q, %d requests", got, len(fake.seen()))
	}
}

func TestTheWarningOfAMissingMapStaysOnce(t *testing.T) {
	fake, clock := startClockedBucket(t, &bucketFake{})
	output := capture(t, func() {
		for range 4 {
			sourceMaps.find(context.Background(), "r1", "app.js")
			clock.pass(10 * time.Minute)
		}
	})
	if said := timesSaid(output.notices, "stays minified"); len(fake.seen()) != 4 || said != 1 {
		t.Errorf("%d requests, said %d times", len(fake.seen()), said)
	}
}

func TestABucketDownForAnHour(t *testing.T) {
	fake, clock := startClockedBucket(t, &bucketFake{answer: func(int, *http.Request) int { return http.StatusForbidden }})
	read := func() { sourceMaps.storedMap(context.Background(), "r1", "app.js") }
	output := capture(t, func() {
		for range 360 {
			read()
			clock.pass(10 * time.Second)
		}
	})
	if said := timesSaid(output.notices, "Failed to load Storage map"); len(fake.seen()) != 60 || said != 1 {
		t.Errorf("%d requests, said %d times in the hour", len(fake.seen()), said)
	}
	if said := timesSaid(capture(t, read).notices, "Failed to load Storage map"); said != 1 {
		t.Errorf("said %d times in the next hour", said)
	}
}

func TestManyUnknownReleasesStayWithinTheLimit(t *testing.T) {
	fake, _ := startClockedBucket(t, &bucketFake{})
	release := func(i int) string { return "unknown-" + strconv.Itoa(i) + "-" + strings.Repeat("x", 500) }
	capture(t, func() {
		for i := range listedAtMost + 500 {
			sourceMaps.find(context.Background(), release(i), "never-"+strconv.Itoa(i)+".js")
		}
	})
	if stored, notFetched, warned := len(sourceMaps.stored), len(sourceMaps.notFetched.listed), len(sourceMaps.warned.listed); stored != 0 || notFetched != listedAtMost || warned != listedAtMost {
		t.Errorf("%d maps, %d not there, %d warnings", stored, notFetched, warned)
	}
	if len(sourceMaps.embedded) != 0 {
		t.Errorf("%d embedded names that are not there are kept", len(sourceMaps.embedded))
	}
	before := len(fake.seen())
	capture(t, func() {
		sourceMaps.storedMap(context.Background(), release(listedAtMost+499), "never-"+strconv.Itoa(listedAtMost+499)+".js")
		sourceMaps.storedMap(context.Background(), release(0), "never-0.js")
	})
	if asked := len(fake.seen()) - before; asked != 1 {
		t.Errorf("%d requests, the oldest was not the one dropped", asked)
	}
}

func TestTenFrameworksOfApplesCostTenRequestsEachTenMinutes(t *testing.T) {
	fake, clock := startClockedBucket(t, &bucketFake{})
	var lines []string
	for i := range 10 {
		lines = append(lines, fmt.Sprintf("Framework%d A1B2C3D4-0000-4000-8000-0000000000%02d 0x10", i, i))
	}
	capture(t, func() {
		for range 60 {
			readNativeStack(context.Background(), nativeError("s", lines...))
			clock.pass(time.Minute)
		}
	})
	if len(fake.seen()) != 60 {
		t.Errorf("%d requests in an hour of crashes", len(fake.seen()))
	}
}

func timesSaid(notices []string, part string) int {
	said := 0
	for _, notice := range notices {
		if strings.Contains(notice, part) {
			said++
		}
	}
	return said
}
