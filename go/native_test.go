package fsl

import (
	"context"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"
)

const (
	appBuild   = "A1B2C3D4-0000-4000-8000-000000000001"
	otherBuild = "A1B2C3D4-0000-4000-8000-000000000002"
)

func TestTheAddressesOfAMapGiveTheLevelsOfNodesLibrary(t *testing.T) {
	data, err := os.ReadFile("testdata/buildmaps/app.map")
	if err != nil {
		t.Fatal(err)
	}
	found, err := parseSourceMap(data)
	if err != nil {
		t.Fatal(err)
	}
	expected := jsonLines[struct {
		Offset int
		Levels []struct {
			Name, Source string
			Line         int
		}
	}](t, "testdata/buildmaps/answers.jsonl")
	offsets := map[int]bool{}
	for _, answer := range expected {
		offsets[answer.Offset] = true
	}
	got := found.levelsAt(offsets)
	differences := 0
	for _, answer := range expected {
		var want []level
		for _, at := range answer.Levels {
			want = append(want, level{at.Name, at.Source, at.Line})
		}
		if !reflect.DeepEqual(got[answer.Offset], want) {
			if differences++; differences <= 3 {
				t.Errorf("offset %d: got %+v, Node says %+v", answer.Offset, got[answer.Offset], want)
			}
		}
	}
	if differences > 0 || len(expected) < 1000 {
		t.Errorf("%d of %d offsets differ", differences, len(expected))
	}
}

func TestTheMapsOfTheIOSUploadStepGiveThePlacesTheyWereMadeFrom(t *testing.T) {
	const pieceBytes = 262_144
	places := jsonLines[struct {
		Offset int
		Levels []struct {
			Name, Source string
			Line         int
		}
	}](t, "testdata/buildmaps/converter/places.jsonl")
	for i, place := range places {
		next := place.Offset + 100
		if i+1 < len(places) {
			next = places[i+1].Offset
		}
		offsets := []int{place.Offset, next - 1}
		if place.Offset < pieceBytes && next > pieceBytes {
			offsets = append(offsets, pieceBytes)
		}
		var want []level
		for _, at := range place.Levels {
			want = append(want, level{at.Name, at.Source, at.Line})
		}
		for _, offset := range offsets {
			data, err := os.ReadFile(fmt.Sprintf("testdata/buildmaps/converter/%d.map", offset/pieceBytes))
			if err != nil {
				t.Fatal(err)
			}
			piece, err := parseSourceMap(data)
			if err != nil {
				t.Fatal(err)
			}
			if got := piece.levelsAt(map[int]bool{offset: true})[offset]; !reflect.DeepEqual(got, want) {
				t.Errorf("offset %d: got %+v, not %+v", offset, got, want)
			}
		}
	}
}

func TestANameGivesItsFunctionAsOnNode(t *testing.T) {
	for _, name := range jsonLines[struct{ Shown, Bare string }](t, "testdata/buildmaps/names.jsonl") {
		if got := swiftFunctionName(name.Shown); got != name.Bare {
			t.Errorf("%q gives %q, not %q", name.Shown, got, name.Bare)
		}
	}
}

// mapOfOneLevel puts one function at each column, in the order given, which must be ascending.
func mapOfOneLevel(source string, functions map[int]string, columns ...int) string {
	var mappings strings.Builder
	names := []string{}
	column, name := 0, 0
	for i, at := range columns {
		if i > 0 {
			mappings.WriteByte(',')
		}
		names = append(names, functions[at])
		for _, value := range []int{at - column, 0, 0, 0, i - name} {
			vlq(&mappings, value)
		}
		column, name = at, i
	}
	return string(encodeJSON(objectOf("version", 3, "x_fsl", 1, "sources", []any{source}, "names", anyList(names), "mappings", mappings.String())))
}

func anyList(texts []string) []any {
	list := make([]any, len(texts))
	for i, text := range texts {
		list[i] = text
	}
	return list
}

func pieceName(uuid string, number int) string {
	return fmt.Sprintf("sourcemaps/%s/%d.map", uuid, number)
}

func nativeError(stack string, lines ...string) *object {
	return objectOf("message", "crash", "stack", stack, "nativeStack", strings.Join(lines, "\n"))
}

func readNative(t *testing.T, sent *object) (readable, stack string, notices []string) {
	t.Helper()
	var got *object
	output := capture(t, func() { got = readNativeStack(context.Background(), sent) })
	return got.text("readableStack"), got.text("stack"), output.notices
}

func gets(fake *bucketFake) []string {
	fake.mu.Lock()
	defer fake.mu.Unlock()
	var names []string
	for _, request := range fake.requests {
		names = append(names, request.name)
	}
	fake.requests = nil
	return names
}

func forgetMapsOnly() {
	answers := sourceMaps.answers
	sourceMaps = newMapStore()
	sourceMaps.answers = answers
}

func TestAStackWhoseLinesAreKnownReadsNoMap(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	fake.objects[pieceName(appBuild, 0)] = mapOfOneLevel("MyApp/Checkout.swift", map[int]string{0xff: "Checkout.pay()"}, 0xff)
	fake.objects[pieceName(appBuild, 1)] = mapOfOneLevel("MyApp/Cart.swift", map[int]string{0x40000: "Cart.add()"}, 0x40000)
	sent := nativeError("s", "MyApp "+appBuild+" 0x100")
	first, _, _ := readNative(t, sent)
	if first != "MyApp  Checkout.pay() (MyApp/Checkout.swift:1)" || len(gets(fake)) != 1 {
		t.Fatalf("the first reading gave %q", first)
	}

	forgetMapsOnly()
	delete(fake.objects, pieceName(appBuild, 0))
	if again, _, _ := readNative(t, sent); again != first || len(gets(fake)) != 0 {
		t.Errorf("the second reading gave %q", again)
	}

	withOneMore, _, _ := readNative(t, nativeError("s", "MyApp "+appBuild+" 0x100", "MyApp "+appBuild+" 0x40001"))
	if names := gets(fake); withOneMore != first+"\nMyApp  Cart.add() (MyApp/Cart.swift:1)" || !reflect.DeepEqual(names, []string{pieceName(appBuild, 1)}) {
		t.Errorf("one new line gave %q and read %v", withOneMore, names)
	}
}

func TestALineThatWasNotFoundIsNotRemembered(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	sent := nativeError("s", "MyApp "+appBuild+" 0x100")
	if readable, _, _ := readNative(t, sent); readable != "" {
		t.Fatal(readable)
	}
	forgetMapsOnly()
	fake.objects[pieceName(appBuild, 0)] = mapOfOneLevel("MyApp/Checkout.swift", map[int]string{0xff: "Checkout.pay()"}, 0xff)
	if readable, _, _ := readNative(t, sent); !strings.Contains(readable, "Checkout.pay()") {
		t.Errorf("after the upload: %q", readable)
	}
}

func TestTheAnswersOfAWebStackAreRemembered(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	one := `{"version":3,"sources":["a.ts"],"names":[],"mappings":"AAAA"}`
	fake.objects["sourcemaps/r1/app.js.map"], fake.objects["sourcemaps/r1/other.js.map"] = one, one
	const stack = "at f (https://x/app.js:1:1)"
	var first, again, more string
	capture(t, func() { first = readableStack(context.Background(), "r1", stack) })
	gets(fake)
	forgetMapsOnly()
	delete(fake.objects, "sourcemaps/r1/app.js.map")
	capture(t, func() { again = readableStack(context.Background(), "r1", stack) })
	if names := gets(fake); first != again || !strings.Contains(first, "a.ts") || len(names) != 0 {
		t.Errorf("%q, %q, read %v", first, again, names)
	}
	capture(t, func() { more = readableStack(context.Background(), "r1", stack+"\nat g (https://x/other.js:1:1)") })
	if names := gets(fake); strings.Count(more, "a.ts") != 2 || !reflect.DeepEqual(names, []string{"sourcemaps/r1/other.js.map"}) {
		t.Errorf("%q, read %v", more, names)
	}
}

func TestAnAnswerFromAnotherReleasesMapIsNotRemembered(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	inFolderWithMaps(t, map[string]string{
		"app.js.map":  `{"version":3,"sources":["deployed.ts"],"names":[],"mappings":"AAAA"}`,
		releaseMarker: "r2",
	})
	const stack = "at f (https://x/app.js:1:1)"
	var first, second string
	capture(t, func() { first = readableStack(context.Background(), "r1", stack) })
	forgetMapsOnly()
	fake.objects["sourcemaps/r1/app.js.map"] = `{"version":3,"sources":["its-own.ts"],"names":[],"mappings":"AAAA"}`
	capture(t, func() { second = readableStack(context.Background(), "r1", stack) })
	if !strings.Contains(first, "deployed.ts") || !strings.Contains(second, "its-own.ts") {
		t.Errorf("%q then %q", first, second)
	}
}

func TestOneWarningForTheAppsBuildWithNoMapAndNoneForApples(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	sent := nativeError("EXC_BREAKPOINT: crash\n    at My_App+0x45dc (My_App:1:1)",
		"libswiftCore.dylib "+otherBuild+" 0x10 pc", "My App "+appBuild+" 0x45dc", "UIKitCore "+otherBuild+" 0x50")
	_, _, notices := readNative(t, sent)
	said := strings.Join(notices, "\n")
	if len(notices) != 3 || !strings.Contains(said, appBuild+" of 'My App'") || !strings.Contains(said, "gs://b/"+pieceName(appBuild, 0)) {
		t.Errorf("said:\n%s", said)
	}
	for _, name := range gets(fake) {
		if name == pieceName(otherBuild, 0) {
			continue
		}
		if name != pieceName(appBuild, 0) {
			t.Errorf("asked for %s", name)
		}
	}
	if _, _, again := readNative(t, sent); len(again) != 0 {
		t.Errorf("said again: %v", again)
	}
}

func TestNoFileIsAskedForASystemDylibOrAnAddressThatCannotBe(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	sent := nativeError("s", "libswiftCore.dylib "+appBuild+" 0x10", "dyld "+appBuild+" 0x10", "MyApp "+appBuild+" 0x0",
		"MyApp "+appBuild+" 0xffffffffffffffff pc", "MyApp ../../etc 0x10", "MyApp "+appBuild+" 0x80000001")
	if readable, _, notices := readNative(t, sent); readable != "" || len(notices) != 0 || len(gets(fake)) != 0 {
		t.Errorf("%q %v", readable, notices)
	}
}

func TestAMapOfAnotherVersionIsNotUsed(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	fake.objects[pieceName(appBuild, 0)] = strings.Replace(
		mapOfOneLevel("MyApp/Checkout.swift", map[int]string{0xff: "Checkout.pay()"}, 0xff), `"x_fsl":1`, `"x_fsl":2`, 1)
	readable, _, notices := readNative(t, nativeError("s", "MyApp "+appBuild+" 0x100"))
	if readable != "" || len(notices) != 2 || !strings.Contains(notices[0], "x_fsl 2") {
		t.Errorf("%q %v", readable, notices)
	}
}

func TestTheFiveThousandAnswersLastUsedAreKept(t *testing.T) {
	store := newAnswerStore()
	for i := range answersRemembered {
		store.remember(answerKey("k", i), i)
	}
	store.find(answerKey("k", 0))
	store.remember(answerKey("k", answersRemembered), 0)
	_, first := store.find(answerKey("k", 0))
	_, second := store.find(answerKey("k", 1))
	if !first || second || store.recent.Len() != answersRemembered {
		t.Errorf("%v %v %d", first, second, store.recent.Len())
	}
	if answerKey(strings.Repeat("x", longestKeyKept+1)) != "" {
		t.Error("a key longer than is kept")
	}
}

func TestReadableStackIsCutBeforeTheOtherTexts(t *testing.T) {
	long := strings.Repeat("MyApp  Checkout.pay() (MyApp/Checkout.swift:1)\n", 3000)
	line := objectOf("severity", "ERROR", "message", strings.Repeat("m", 9000), labelsField, newObject(),
		"error", objectOf("message", "crash", "stack", "crash\n    at a (b:1:1)", "readableStack", long))
	before := string(encodeJSON(line))
	shortened := shrunkReceived(line)
	found := shortened.value("error").(*object)
	readable := found.text("readableStack")
	if len(encodeJSON(shortened)) > maxEntryBytes || len(readable) > maxLastResortStackBytes ||
		!strings.HasSuffix(readable, "(MyApp/Checkout.swift:1)\n"+stackTruncationMarker) {
		t.Errorf("readableStack was cut to %d bytes, ending %q", len(readable), readable[max(0, len(readable)-80):])
	}
	if shortened.text("message") != line.text("message") || found.text("stack") != "crash\n    at a (b:1:1)" {
		t.Error("the message or the stack was cut too")
	}
	if string(encodeJSON(line)) != before {
		t.Error("the line of the full copy was changed")
	}
}
