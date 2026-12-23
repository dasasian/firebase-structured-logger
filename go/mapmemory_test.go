package fsl

import (
	"context"
	"encoding/json"
	"fmt"
	"runtime"
	"strings"
	"testing"
)

const base64VLQ = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

func vlq(into *strings.Builder, value int) {
	rest := value << 1
	if value < 0 {
		rest = -value<<1 | 1
	}
	for {
		digit := rest & 31
		if rest >>= 5; rest == 0 {
			into.WriteByte(base64VLQ[digit])
			return
		}
		into.WriteByte(base64VLQ[digit|32])
	}
}

// minifiedMappings has the shape of a minified bundle's: one long line, about 8 bytes of
// text for each segment.
func minifiedMappings(segments int) string {
	var all strings.Builder
	for i := range segments {
		if i > 0 {
			all.WriteByte(',')
		}
		step := func(every int) int {
			if i%every == 0 {
				return 1
			}
			return 0
		}
		for _, value := range []int{3 + i%40, step(500), step(7), i%31 - 15, step(3)} {
			vlq(&all, value)
		}
	}
	return all.String()
}

func mapOfRelease(t *testing.T, release, mappings string) []byte {
	t.Helper()
	sources, names := make([]string, 300), make([]string, 4000)
	for i := range sources {
		sources[i] = fmt.Sprintf("../../src/%s/module%d.ts", release, i)
	}
	for i := range names {
		names[i] = fmt.Sprintf("%sName%d", release, i)
	}
	data, err := json.Marshal(map[string]any{"version": 3, "sources": sources, "names": names, "mappings": mappings})
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func memoryInUse() int {
	runtime.GC()
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	return int(stats.HeapAlloc)
}

func TestAFullCacheOfUsedMapsStaysUnderTheLimit(t *testing.T) {
	setUp(t, Config{Bucket: "b"})
	fake := startBucket(t, &bucketFake{})
	const releases = 48
	mappings := minifiedMappings(130_000)
	textBytes := 0
	for i := range releases + 1 {
		data := mapOfRelease(t, fmt.Sprintf("r%d", i), mappings)
		fake.objects[fmt.Sprintf("sourcemaps/r%d/app.js.map", i)] = string(data)
		textBytes += len(data)
	}
	resolved := func(i int) bool {
		release := fmt.Sprintf("r%d", i)
		stack := readableStack(context.Background(), release, "at a (https://x/app.js:1:40)\nat b (https://x/app.js:1:40000)")
		return strings.Count(stack, "/"+release+"/") == 2
	}
	resolved(releases)

	before := memoryInUse()
	for i := range releases {
		if !resolved(i) {
			t.Fatalf("the stack of release %d was not resolved", i)
		}
	}
	taken := memoryInUse() - before

	if textBytes <= maxCachedMapBytes/memoryPerByteOfAParsedMap || sourceMaps.recent.Len() >= releases {
		t.Fatalf("the cache was not filled: %d bytes of maps, %d kept", textBytes, sourceMaps.recent.Len())
	}
	if taken >= maxCachedMapBytes || taken <= maxCachedMapBytes/4 {
		t.Errorf("%d maps take %d MB, the limit is %d MB", sourceMaps.recent.Len(), taken>>20, maxCachedMapBytes>>20)
	}
	t.Logf("%d maps of %d kept, %d MB taken", sourceMaps.recent.Len(), releases, taken>>20)
	runtime.KeepAlive(fake)
}
