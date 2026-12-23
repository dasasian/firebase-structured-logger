package fsl

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
	"unicode/utf8"
)

func TestBeforeInitLoggerAndASecondCall(t *testing.T) {
	before := settings.Load()
	t.Cleanup(func() { settings.Store(before) })
	t.Setenv("K_SERVICE", "")
	settings.Store(nil)

	found := oneLine(t, func() { LogError(context.Background(), errors.New("early")) })
	if _, has := found.Labels["appId"]; has || found.Service != nil || found.StackTrace != "" || found.Error.Stack == "" {
		t.Errorf("%+v", found)
	}
	InitLogger(Config{AppID: "one", MinSeverity: SeverityDebug})
	InitLogger(Config{AppID: "two"})
	found = oneLine(t, func() {
		LogInfo(context.Background(), "below")
		LogWarn(context.Background(), "after")
	})
	if found.Labels["appId"] != "two" {
		t.Error(found.Labels)
	}
}

func TestInitLoggerDuringLogCalls(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		var all sync.WaitGroup
		for i := range 20 {
			all.Go(func() { InitLogger(Config{AppID: fmt.Sprint("app", i)}) })
			all.Go(func() { LogWarn(context.Background(), "w") })
		}
		all.Wait()
	})
	if len(lines) != 20 {
		t.Errorf("%d lines", len(lines))
	}
}

func TestTheFloor(t *testing.T) {
	logAll := func() {
		ctx := context.Background()
		LogError(ctx, errors.New("e"))
		LogWarn(ctx, "w")
		LogInfo(ctx, "i")
		LogDebug(ctx, "d")
		LogDebug(ctx, "f", Labels{"feedback": "true"})
	}
	for floor, want := range map[Severity]string{
		"": "e w f", SeverityError: "e f", SeverityWarning: "e w f", SeverityInfo: "e w i f",
		SeverityDebug: "e w i d f", "verbose": "e w f",
	} {
		t.Run(string(floor), func(t *testing.T) {
			var messages []string
			for _, found := range linesOf(t, func() { setUp(t, Config{MinSeverity: floor}); logAll() }) {
				messages = append(messages, found.Message)
			}
			slices.Sort(messages)
			wanted := strings.Fields(want)
			slices.Sort(wanted)
			if got := strings.Join(messages, " "); got != strings.Join(wanted, " ") {
				t.Errorf("%q, not %q", got, want)
			}
		})
	}
}

func TestWhichStreamALineGoesTo(t *testing.T) {
	setUp(t, Config{AppID: "shop", MinSeverity: SeverityDebug})
	output := capture(t, func() {
		ctx := context.Background()
		LogError(ctx, errors.New("an error"))
		LogWarn(ctx, "a warning")
		LogInfo(ctx, "some info")
		LogDebug(ctx, "a detail")
	})
	for _, text := range []string{"an error", "a warning"} {
		if !strings.Contains(output.stderr, text) || strings.Contains(output.stdout, text) {
			t.Errorf("%s is not on stderr only", text)
		}
	}
	for _, text := range []string{"some info", "a detail"} {
		if !strings.Contains(output.stdout, text) || strings.Contains(output.stderr, text) {
			t.Errorf("%s is not on stdout only", text)
		}
	}
}

type countsWrites struct {
	mu                    sync.Mutex
	writes                []string
	inFlight, overlapping atomic.Int32
}

func (c *countsWrites) Write(p []byte) (int, error) {
	if c.inFlight.Add(1) > 1 {
		c.overlapping.Add(1)
	}
	defer c.inFlight.Add(-1)
	time.Sleep(100 * time.Microsecond)
	c.mu.Lock()
	defer c.mu.Unlock()
	c.writes = append(c.writes, string(p))
	return len(p), nil
}

func TestALineIsOneWrite(t *testing.T) {
	destination := &countsWrites{}
	var all sync.WaitGroup
	for range 100 {
		all.Go(func() { writeLine(destination, []byte(`{"a":1}`)) })
	}
	all.Wait()
	if len(destination.writes) != 100 || destination.overlapping.Load() != 0 {
		t.Fatalf("%d writes, %d at the same time as another", len(destination.writes), destination.overlapping.Load())
	}
	for _, write := range destination.writes {
		if write != "{\"a\":1}\n" {
			t.Fatalf("%q", write)
		}
	}
	setUp(t, Config{AppID: "shop"})
	lines := linesOf(t, func() {
		for i := range 100 {
			all.Go(func() { LogWarn(context.Background(), strings.Repeat("y", 1000*(i%50))) })
		}
		all.Wait()
	})
	if len(lines) != 100 {
		t.Errorf("%d lines", len(lines))
	}
}

func TestTheBytesOfALine(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	output := capture(t, func() {
		LogWarn(context.Background(), "<a> & \u2028 \xff", Labels{"empty": "", "tag": "<b>"}, Labels{"tag": "<c>"}, nil)
	})
	raw := output.raw[0]
	for _, want := range []string{`<a> & \u2028 `, `"tag":"<c>"`} {
		if !strings.Contains(raw, want) {
			t.Errorf("no %s in %s", want, raw)
		}
	}
	if !utf8.ValidString(raw) || strings.Contains(raw, "empty") || strings.Contains(raw, "context") {
		t.Error(raw)
	}
	if !regexp.MustCompile(`"logId":"[0-7][0-9A-HJKMNP-TV-Z]{25}"`).MatchString(raw) {
		t.Error("the logId is no ULID: " + raw)
	}
}

func TestALogIDStartsWithItsTime(t *testing.T) {
	id := newLogID(time.UnixMilli(1469918176385))
	if !strings.HasPrefix(id, "01ARYZ6S41") || len(id) != 26 {
		t.Error(id)
	}
}

func TestAnEmptyLabelKeepsTheRequestsValue(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	found := oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{UserID: "u1", Labels: Labels{"userId": "", "bar": ""}}, func(ctx context.Context) error {
			LogWarn(ctx, "w", Labels{"userId": "", "appId": ""})
			return nil
		})
	})
	if found.Labels["userId"] != "u1" || found.Labels["appId"] != "shop" || len(found.Labels) != 3 {
		t.Error(found.Labels)
	}
}

func TestTheServersLabelsAreThoseOfTheInitLoggerCall(t *testing.T) {
	labels := Labels{"environment": "staging", "empty": ""}
	setUp(t, Config{AppID: "shop", Labels: labels})
	labels["environment"] = "changed-by-the-app"
	found := oneLine(t, func() {
		_ = WithLogging(context.Background(), Call{Labels: Labels{"environment": ""}}, func(ctx context.Context) error {
			LogWarn(ctx, "w", Labels{"environment": ""})
			return nil
		})
	})
	if found.Labels["environment"] != "staging" || len(found.Labels) != 3 {
		t.Error(found.Labels)
	}
	InitLogger(Config{AppID: "shop"})
	if found := oneLine(t, func() { LogWarn(context.Background(), "w") }); len(found.Labels) != 2 {
		t.Error(found.Labels)
	}
}

func TestTheWorstLineIsStillUnderTheLimit(t *testing.T) {
	long := strings.Repeat("\x01€\"", 5_000)
	labels := Labels{"releaseId": long, "userId": "u1"}
	for i := range 200 {
		labels[fmt.Sprint("app", i)] = long
	}
	labels[strings.Repeat("k", 40_000)] = "a key too large"
	for name, config := range map[string]Config{"reported": {AppID: long}, "not reported": {}} {
		t.Run(name, func(t *testing.T) {
			setUp(t, config)
			overBudgetWarned = &sync.Once{}
			output := capture(t, func() {
				for range 2 {
					deep(150, func() {
						LogError(context.Background(), fmt.Errorf("%s: %w", long, errors.New(long)), labels, Context{"big": long})
					})
				}
			})
			if len(output.notices) != 2 || !strings.Contains(output.notices[1], "no copy") {
				t.Errorf("the notices: %.300q", output.notices)
			}
			for _, raw := range output.raw {
				if len(raw) > maxEntryBytes || !utf8.ValidString(raw) {
					t.Fatalf("%d bytes", len(raw))
				}
			}
			var found line
			if err := json.Unmarshal([]byte(output.raw[0]), &found); err != nil {
				t.Fatal(err)
			}
			stack := found.StackTrace + found.Error.Stack
			if found.Labels["truncated"] != "true" || found.Labels["userId"] != "u1" || found.Severity != "ERROR" ||
				found.Context != nil || !strings.Contains(stack, "\ngoroutine ") || !strings.Contains(stack, "go.deep(") {
				t.Errorf("%v", found.Labels["truncated"])
			}
			if _, kept := found.Labels["hasAttachments"]; kept {
				t.Error("nothing was saved")
			}
		})
	}
}

func TestALineUnderTheLimitIsNotTouched(t *testing.T) {
	setUp(t, Config{AppID: "shop"})
	message := strings.Repeat("z", 80_000)
	found := oneLine(t, func() { LogWarn(context.Background(), message) })
	if found.Message != message || found.Labels["truncated"] != "" {
		t.Error("shortened")
	}
}

func TestTheNoticeGoesToStderr(t *testing.T) {
	output := capture(t, func() { notice("n %d", 1) })
	if output.stderr != "[fsl] n 1\n" || output.stdout != "" {
		t.Errorf("%q %q", output.stderr, output.stdout)
	}
}
