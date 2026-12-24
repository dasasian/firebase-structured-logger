package fsl

import (
	"container/list"
	"context"
	"crypto/sha256"
	"errors"
	"math"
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
	mapNotThereBelieved       = 10 * time.Minute
	failedReadBelieved        = time.Minute
	failedReadSaidAgain       = time.Hour
	neverAgain                = time.Duration(math.MaxInt64)
	listedAtMost              = 1000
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

type listedTime struct {
	key [sha256.Size]byte
	at  time.Time
}

// recentTimes keeps a time for each of the last keys given, the oldest going first. A key is
// kept as its hash, so that a sender's own words take no more room than any other key.
type recentTimes struct {
	mu     sync.Mutex
	order  *list.List
	listed map[[sha256.Size]byte]*list.Element
}

func newRecentTimes() *recentTimes {
	return &recentTimes{order: list.New(), listed: map[[sha256.Size]byte]*list.Element{}}
}

func (r *recentTimes) get(key string) (time.Time, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	element, there := r.listed[sha256.Sum256([]byte(key))]
	if !there {
		return time.Time{}, false
	}
	return element.Value.(*listedTime).at, true
}

func (r *recentTimes) set(key string, at time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.put(sha256.Sum256([]byte(key)), at)
}

// renew sets the time of key to now and says so, unless it was set less than after ago.
func (r *recentTimes) renew(key string, now time.Time, after time.Duration) bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	hash := sha256.Sum256([]byte(key))
	if element, there := r.listed[hash]; there && now.Sub(element.Value.(*listedTime).at) < after {
		return false
	}
	r.put(hash, now)
	return true
}

func (r *recentTimes) put(hash [sha256.Size]byte, at time.Time) {
	if element, there := r.listed[hash]; there {
		r.order.Remove(element)
	}
	r.listed[hash] = r.order.PushFront(&listedTime{hash, at})
	if r.order.Len() > listedAtMost {
		delete(r.listed, r.order.Remove(r.order.Back()).(*listedTime).key)
	}
}

// mapStore keeps the maps of one process.
type mapStore struct {
	mu         sync.Mutex
	decoding   sync.Mutex
	recent     *list.List
	stored     map[string]*list.Element
	reading    map[string]*mapRead
	bytes      int
	limit      int
	embedded   map[string]*sourceMap
	release    *string
	notFetched *recentTimes
	warned     *recentTimes
	now        func() time.Time
	answers    *answerStore
}

func newMapStore() *mapStore {
	return &mapStore{
		recent: list.New(), stored: map[string]*list.Element{}, reading: map[string]*mapRead{},
		limit: maxCachedMapBytes, embedded: map[string]*sourceMap{}, answers: newAnswerStore(),
		notFetched: newRecentTimes(), warned: newRecentTimes(), now: time.Now,
	}
}

var sourceMaps = newMapStore()

func (s *mapStore) keep(key string, found *sourceMap, bytes int) {
	s.stored[key] = s.recent.PushFront(&cachedMap{key, found, bytes})
	s.bytes += bytes
	for element := s.recent.Back(); element != nil && s.bytes > s.limit; {
		previous := element.Prev()
		if old := element.Value.(*cachedMap); old.key != key {
			s.recent.Remove(element)
			delete(s.stored, old.key)
			s.bytes -= old.bytes
		}
		element = previous
	}
}

// readOnce gives the map kept under key, or reads it. Calls for a map that is being read wait
// for that read. A read that gives no map is not tried again for a while, a shorter one when
// it was not answered: a failure and not a map that is not there.
func (s *mapStore) readOnce(key string, read func() (found *sourceMap, bytes int, answered bool)) *sourceMap {
	s.mu.Lock()
	if element, there := s.stored[key]; there {
		s.recent.MoveToFront(element)
		s.mu.Unlock()
		return element.Value.(*cachedMap).found
	}
	if until, there := s.notFetched.get(key); there && s.now().Before(until) {
		s.mu.Unlock()
		return nil
	}
	if underWay, there := s.reading[key]; there {
		s.mu.Unlock()
		<-underWay.done
		return underWay.found
	}
	current := &mapRead{done: make(chan struct{})}
	s.reading[key] = current
	s.mu.Unlock()

	bytes, answered := 0, false
	defer func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		delete(s.reading, key)
		switch {
		case current.found != nil:
			s.keep(key, current.found, bytes)
		case answered:
			s.notFetched.set(key, s.now().Add(mapNotThereBelieved))
		default:
			s.notFetched.set(key, s.now().Add(failedReadBelieved))
		}
		close(current.done)
	}()
	current.found, bytes, answered = read()
	return current.found
}

func (s *mapStore) embeddedMap(fileName string) *sourceMap {
	s.mu.Lock()
	defer s.mu.Unlock()
	if found, there := s.embedded[fileName]; there {
		return found
	}
	data, err := os.ReadFile(filepath.Join(embeddedMapFolder, fileName+".map"))
	if err != nil {
		return nil
	}
	found, _ := parseSourceMap(data)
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
	return s.warned.renew(key, s.now(), neverAgain)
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
	if writesLocalFile(currentSettings().LogLocalDir) {
		return nil
	}
	place := placeOfMap(releaseID, fileName)
	from := openBucket(place.bucket)
	if from == nil {
		return nil
	}
	key := place.bucket + "/" + place.object
	return s.readOnce(key, func() (*sourceMap, int, bool) {
		ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), mapReadLimit)
		defer cancel()
		data, err := readWithin(ctx, from, place.object)
		var found *sourceMap
		if err == nil {
			found, err = parseSourceMap(data)
		}
		answered := err == nil || errors.Is(err, errObjectNotThere)
		if !answered && s.warned.renew("failed|"+key, s.now(), failedReadSaidAgain) {
			notice("Failed to load Storage map for %s/%s: %s", releaseID, fileName, oneLineOf(err))
		}
		return found, len(data) * memoryPerByteOfAParsedMap, answered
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
	storageWasAsked := !writesLocalFile(currentSettings().LogLocalDir)
	if embedded != nil {
		if storageWasAsked && s.once("fallback|"+releaseID+"|"+marker) {
			notice("Stack is from release '%s' but the deployed maps are for '%s', and Storage has no map for '%s'. "+
				"The deployed maps are used, so line numbers may be wrong if the bundle changed between releases.",
				releaseID, marker, releaseID)
		}
		return releaseMap{embedded, true}
	}
	if storageWasAsked {
		s.warnNothingFound(releaseID, fileName)
	}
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
