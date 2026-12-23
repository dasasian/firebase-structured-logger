package fsl

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type nodesAnswer struct {
	Line   int `json:"line"`
	Column int `json:"column"`
	Answer *struct {
		Source string  `json:"source"`
		Line   int     `json:"line"`
		Column int     `json:"column"`
		Name   *string `json:"name"`
	} `json:"answer"`
}

func jsonLines[T any](t *testing.T, path string) []T {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var all []T
	for line := range bytes.Lines(data) {
		var next T
		if err := json.Unmarshal(line, &next); err != nil {
			t.Fatal(err)
		}
		all = append(all, next)
	}
	return all
}

func testMap(t *testing.T, path string) decodedMap {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	found, err := parseSourceMap(data)
	if err != nil {
		t.Fatal(err)
	}
	return found.decoded()
}

func TestTheSamePositionsGiveTheAnswersOfNodesLibrary(t *testing.T) {
	files, err := filepath.Glob("testdata/sourcemaps/*.js.map")
	if err != nil || len(files) < 10 {
		t.Fatalf("the maps are missing: %v %v", files, err)
	}
	for _, file := range files {
		found := testMap(t, file)
		differences := 0
		for _, expected := range jsonLines[nodesAnswer](t, strings.TrimSuffix(file, ".js.map")+".answers.jsonl") {
			got, ok := found.position(expected.Line, expected.Column)
			want := expected.Answer
			same := !ok && want == nil
			if ok && want != nil {
				name := ""
				if want.Name != nil {
					name = *want.Name
				}
				same = got == originalPosition{want.Source, name, want.Line, want.Column}
			}
			if !same {
				if differences++; differences <= 3 {
					t.Errorf("%s %d:%d: got %v %+v, Node says %+v", file, expected.Line, expected.Column, ok, got, want)
				}
			}
		}
		if differences > 0 {
			t.Errorf("%s: %d positions differ", file, differences)
		}
	}
}

func inFolderWithMaps(t *testing.T, maps map[string]string) {
	t.Helper()
	folder := t.TempDir()
	current := filepath.Join(folder, embeddedMapFolder)
	if err := os.MkdirAll(current, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, content := range maps {
		if err := os.WriteFile(filepath.Join(current, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Chdir(folder)
	forgetMaps(t)
}

func forgetMaps(t *testing.T) {
	t.Helper()
	before := sourceMaps
	sourceMaps = newMapStore()
	t.Cleanup(func() { sourceMaps = before })
}

func TestStacksOfTheBrowsersReadAsOnNode(t *testing.T) {
	stacks := jsonLines[struct{ Browser, Stack, Readable string }](t, "testdata/sourcemaps/stacks.jsonl")
	data, err := os.ReadFile("testdata/sourcemaps/minified-client.js.map")
	if err != nil {
		t.Fatal(err)
	}
	setUp(t, Config{})
	inFolderWithMaps(t, map[string]string{"minified-client.js.map": string(data)})
	for _, expected := range stacks {
		var got string
		capture(t, func() { got = readableStack(context.Background(), "r1", expected.Stack) })
		if got != expected.Readable || expected.Browser != "unmapped" && !strings.Contains(got, "src/client/") {
			t.Errorf("%s:\n%s\nnot\n%s", expected.Browser, got, expected.Readable)
		}
	}
}

func TestAPanicInTheLibraryLeavesTheStackAsItCame(t *testing.T) {
	setUp(t, Config{})
	inFolderWithMaps(t, map[string]string{"app.js.map": `{"version":3,"sources":["a.ts"],"names":[],"mappings":"AKAA"}`})
	const stack = "Error: x\n    at f (https://a.example/app.js:1:1)"
	var got string
	output := capture(t, func() { got = readableStack(context.Background(), "r1", stack) })
	if got != stack || len(output.notices) != 1 || !strings.Contains(output.notices[0], "Symbolication failed") {
		t.Errorf("%q %q", got, output.notices)
	}
}

func TestAFileThatIsNoMapLeavesTheStackAsItCame(t *testing.T) {
	setUp(t, Config{})
	const stack = "Error: x\n    at f (https://a.example/app.js:1:1)"
	for _, damaged := range []string{"<html>", `"a text"`, `{"version":3,"mappings":"!!"}`, `{"version":3,"sources":["a"],"mappings":"g"}`} {
		inFolderWithMaps(t, map[string]string{"app.js.map": damaged})
		var got string
		capture(t, func() { got = readableStack(context.Background(), "r1", stack) })
		if strings.Contains(got, "a.ts") || !strings.Contains(got, "app.js:1:1") {
			t.Errorf("%s gives %q", damaged, got)
		}
	}
}
