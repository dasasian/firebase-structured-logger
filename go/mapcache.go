package fsl

import (
	"container/list"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	maxCachedMapBytes         = 64 * 1024 * 1024
	memoryPerByteOfAParsedMap = 2
	embeddedMapFolder         = "sourcemaps/current"
	releaseMarker             = ".release"
)

var mapReadLimit = 10 * time.Second

type cachedMap struct {
	key   string
	found *sourceMap
	bytes int
}

type mapRead struct {
	done  chan struct{}
	found *sourceMap
}

// mapStore keeps the maps of one process. A map that was not there is kept too, and takes no
// room in the limit.
type mapStore struct {
	mu        sync.Mutex
	decoding  sync.Mutex
	recent    *list.List
	stored    map[string]*list.Element
	reading   map[string]*mapRead
	bytes     int
	limit     int
	embedded  map[string]*sourceMap
	release   *string
	warnedFor sync.Map
	answers   *answerStore
}

func newMapStore() *mapStore {
	return &mapStore{
		recent: list.New(), stored: map[string]*list.Element{}, reading: map[string]*mapRead{},
		limit: maxCachedMapBytes, embedded: map[string]*sourceMap{}, answers: newAnswerStore(),
	}
}

var sourceMaps = newMapStore()

func (s *mapStore) keep(key string, found *sourceMap, bytes int) {
	if found == nil {
		bytes = 0
	}
	s.stored[key] = s.recent.PushFront(&cachedMap{key, found, bytes})
	s.bytes += bytes
	for element := s.recent.Back(); element != nil && s.bytes > s.limit; {
		previous := element.Prev()
		if old := element.Value.(*cachedMap); old.found != nil && old.key != key {
			s.recent.Remove(element)
			delete(s.stored, old.key)
			s.bytes -= old.bytes
		}
		element = previous
	}
}

// readOnce gives the map kept under key, or reads it. Calls for a map that is being read wait
// for that read.
func (s *mapStore) readOnce(key string, read func() (found *sourceMap, bytes int, keep bool)) *sourceMap {
	s.mu.Lock()
	if element, there := s.stored[key]; there {
		s.recent.MoveToFront(element)
		s.mu.Unlock()
		return element.Value.(*cachedMap).found
	}
	if underWay, there := s.reading[key]; there {
		s.mu.Unlock()
		<-underWay.done
		return underWay.found
	}
	current := &mapRead{done: make(chan struct{})}
	s.reading[key] = current
	s.mu.Unlock()

	bytes, keep := 0, false
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.reading, key)
		if keep {
			s.keep(key, current.found, bytes)
		}
		close(current.done)
	}()
	current.found, bytes, keep = read()
	return current.found
}

func (s *mapStore) embeddedMap(fileName string) *sourceMap {
	s.mu.Lock()
	defer s.mu.Unlock()
	if found, there := s.embedded[fileName]; there {
		return found
	}
	var found *sourceMap
	if data, err := os.ReadFile(filepath.Join(embeddedMapFolder, fileName+".map")); err == nil {
		found, _ = parseSourceMap(data)
	}
	s.embedded[fileName] = found
	return found
}

func (s *mapStore) embeddedRelease() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.release == nil {
		data, _ := os.ReadFile(filepath.Join(embeddedMapFolder, releaseMarker))
		release := strings.TrimFunc(string(data), isSpaceInJavaScript)
		s.release = &release
	}
	return *s.release
}

func (s *mapStore) once(key string) bool {
	_, said := s.warnedFor.LoadOrStore(key, true)
	return !said
}

type mapPlace struct {
	bucket, object string
}

func placeOfMap(releaseID, fileName string) mapPlace {
	config := currentSettings()
	return mapPlace{
		bucket: inBucket(config.Bucket, config.SourceMaps.Bucket),
		object: objectName(config.SourceMaps.Prefix, defaultSourceMapPrefix, releaseID, fileName+".map"),
	}
}

func (s *mapStore) storedMap(ctx context.Context, releaseID, fileName string) *sourceMap {
	place := placeOfMap(releaseID, fileName)
	from := openBucket(place.bucket)
	if from == nil {
		return nil
	}
	return s.readOnce(place.bucket+"/"+place.object, func() (*sourceMap, int, bool) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mapReadLimit)
		defer cancel()
		data, err := readWithin(ctx, from, place.object)
		var found *sourceMap
		if err == nil {
			found, err = parseSourceMap(data)
		}
		if err != nil && !errors.Is(err, errObjectNotThere) {
			notice("Failed to load Storage map for %s/%s: %s", releaseID, fileName, oneLineOf(err))
		}
		return found, len(data) * memoryPerByteOfAParsedMap, true
	})
}

// readWithin also ends at the deadline when the sign-in, which takes no context, does not.
func readWithin(ctx context.Context, from *bucket, name string) ([]byte, error) {
	type answer struct {
		data []byte
		err  error
	}
	answered := make(chan answer, 1)
	go func() {
		data, err := from.read(ctx, name)
		answered <- answer{data, err}
	}()
	select {
	case got := <-answered:
		return got.data, got.err
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}

type releaseMap struct {
	*sourceMap
	isOfAnotherRelease bool
}

// find is Node's order: the map in sourcemaps/current/ when it is of this release or of no
// named one, then Storage, then the one in sourcemaps/current/ all the same.
func (s *mapStore) find(ctx context.Context, releaseID, fileName string) releaseMap {
	embedded, marker := s.embeddedMap(fileName), s.embeddedRelease()
	if embedded != nil && (marker == "" || marker == releaseID) {
		return releaseMap{sourceMap: embedded}
	}
	if stored := s.storedMap(ctx, releaseID, fileName); stored != nil {
		return releaseMap{sourceMap: stored}
	}
	if embedded != nil {
		if s.once("fallback|" + releaseID + "|" + marker) {
			notice("Stack is from release '%s' but the deployed maps are for '%s', and Storage has no map for '%s'. "+
				"The deployed maps are used, so line numbers may be wrong if the bundle changed between releases.",
				releaseID, marker, releaseID)
		}
		return releaseMap{embedded, true}
	}
	s.warnNothingFound(releaseID, fileName)
	return releaseMap{}
}

func (s *mapStore) warnNothingFound(releaseID, fileName string) {
	place := placeOfMap(releaseID, fileName)
	if !s.once("missing|" + releaseID + "|" + currentSettings().SourceMaps.Prefix) {
		return
	}
	storage := "not available (no bucket or no sign-in)"
	if place.bucket != "" && openBucket(place.bucket) != nil {
		storage = "gs://" + place.bucket + "/" + place.object + " (not found)"
	}
	notice("No source map for '%s' at release '%s', so this stack stays minified.", fileName, releaseID)
	notice("  embedded: %s/%s.map (not found)", embeddedMapFolder, fileName)
	notice("  storage:  %s", storage)
	notice("  Check that the deploy runs `fsl upload-sourcemaps`, and that its --prefix and --bucket match " +
		"Config.SourceMaps. Nothing verifies that for you.")
}
