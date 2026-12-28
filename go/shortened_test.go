package fsl

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const r8Maps = "testdata/r8maps"

type shortenedCase struct{ Promise, Stack, Written string }

func shortenedCases(t *testing.T) (cases []shortenedCase, buildID string) {
	t.Helper()
	data, err := os.ReadFile(r8Maps + "/stacks.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(data, &cases); err != nil {
		t.Fatal(err)
	}
	return cases, regexp.MustCompile(`r8-map-id-([0-9a-f]{64})`).FindStringSubmatch(cases[0].Stack)[1]
}

func startBucketWithTheSharedPieces(t *testing.T, buildID string) *bucketFake {
	t.Helper()
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	for number := range pieces {
		content, err := os.ReadFile(filepath.Join(r8Maps, "pieces", fmt.Sprintf("%d.map", number)))
		if err != nil {
			content = []byte(`{"x_fsl":1,"classes":{},"files":{}}`)
		}
		fake.objects[pieceName(buildID, number)] = string(content)
	}
	return fake
}

func readShortened(t *testing.T, stack string) (readable string, notices []string) {
	t.Helper()
	var got *object
	output := capture(t, func() { got = readShortenedStack(context.Background(), objectOf("stack", stack)) })
	return got.text("stack"), output.notices
}

func frameOfBuild(method string, line int, id string) string {
	return fmt.Sprintf("\tat %s(r8-map-id-%s:%d)", method, id, line)
}

func TestTheSharedShortenedStacksAreReadAsOnNode(t *testing.T) {
	cases, id := shortenedCases(t)
	for _, expected := range cases {
		startBucketWithTheSharedPieces(t, id)
		if got, _ := readShortened(t, expected.Stack); got != expected.Written {
			t.Errorf("%s:\n%s\nnot\n%s", expected.Promise, got, expected.Written)
		}
	}
}

func TestAStackThatNamesNoBuildIsAsItIsAndReadsNothing(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	sent := objectOf("stack", "Error: m\n    at pay (app.js:1:2)")
	if got := readShortenedStack(context.Background(), sent); got != sent || len(gets(fake)) != 0 {
		t.Error("it was read")
	}
}

func TestABuildIDThatIsNone64HexIsPartOfNoName(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	stack := strings.Join([]string{
		frameOfBuild("a.b", 1, strings.Repeat("../", 20)+"abcd"),
		frameOfBuild("a.b", 1, strings.Repeat("A", 64)),
		frameOfBuild("a.b", 1, strings.Repeat("a", 63)),
	}, "\n")
	if got, _ := readShortened(t, stack); got != stack || len(gets(fake)) != 0 {
		t.Error(got)
	}
}

func TestOneShortenedStackAsksForAtMost200Pieces(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	var frames []string
	for i := range 5000 {
		frames = append(frames, frameOfBuild("a.b", 1, fmt.Sprintf("%064x", i)))
	}
	_, notices := readShortened(t, strings.Join(frames, "\n"))
	said := strings.Join(notices, "\n")
	if asked := len(gets(fake)); asked != linesLookedUp || strings.Count(said, "No source map") != 1 {
		t.Errorf("asked for %d and said:\n%s", asked, said)
	}
}

func TestAShortenedLineOver1000CharactersIsNotRead(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	stack := frameOfBuild(strings.Repeat("a.", 600)+"b", 1, strings.Repeat("a", 64))
	if got, _ := readShortened(t, stack); got != stack || len(gets(fake)) != 0 {
		t.Error(got)
	}
}

func TestAShortenedStackSeenBeforeNeedsNoMap(t *testing.T) {
	cases, id := shortenedCases(t)
	fake := startBucketWithTheSharedPieces(t, id)
	first, _ := readShortened(t, cases[0].Stack)
	gets(fake)
	forgetMapsOnly()
	if again, _ := readShortened(t, cases[0].Stack); again != first || len(gets(fake)) != 0 {
		t.Errorf("the second reading gave %q", again)
	}
}

func TestADamagedPieceOfAnR8MapLeavesTheStack(t *testing.T) {
	cases, id := shortenedCases(t)
	for name, piece := range map[string]string{
		"no classes":                    `{"x_fsl":1}`,
		"a class that is no section":    `{"x_fsl":1,"classes":{"example.shop.Checkout":7,"example.shop.b":"not a map"},"files":{}}`,
		"a layout that is not known":    `{"x_fsl":2,"classes":{},"files":{}}`,
		"a file that is no JSON object": `[`,
	} {
		fake := startBucketWithTheSharedPieces(t, id)
		for object := range fake.objects {
			fake.objects[object] = piece
		}
		got, notices := readShortened(t, cases[0].Stack)
		if got != cases[0].Stack {
			t.Errorf("%s: %s", name, got)
		}
		if said := strings.Join(notices, "\n"); name == "no classes" && !strings.Contains(said, "no classes or no files") {
			t.Errorf("said: %s", said)
		}
	}
}
