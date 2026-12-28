package fsl

import (
	"context"
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"sync"
)

const (
	pieceBytes    = 262_144
	linesLookedUp = 200
	offsetsUnder  = 1 << 31
	mapVersion    = 1
)

var (
	nativeStackLine = regexp.MustCompile(`^(.{1,255}) ([0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}) 0x([0-9A-Fa-f]{1,16})( pc)?$`)
	crashPlaceLine  = regexp.MustCompile(`\n    at ([^\n ]+)\+0x[0-9a-f]+ \(([^\n ]+):1:1\)$`)
	packageFolders  = regexp.MustCompile(`(^|/)(Pods|Carthage|SourcePackages/checkouts|\.build/checkouts)/`)
	notInATypeName  = regexp.MustCompile(`[^\p{L}\p{M}\p{N}_]`)
	fileExtension   = regexp.MustCompile(`\.[^.]*$`)
)

type nativeLine struct {
	binary, uuid string
	offset       int
}

type mapPiece struct {
	uuid   string
	number int
}

func isNeverTheAppsBinary(binary string) bool {
	return binary == "dyld" || strings.HasSuffix(binary, ".dylib") && !strings.HasSuffix(binary, ".debug.dylib")
}

func parseNativeLine(text string) (nativeLine, bool) {
	found := nativeStackLine.FindStringSubmatch(text)
	if found == nil || isNeverTheAppsBinary(found[1]) {
		return nativeLine{}, false
	}
	offset, err := strconv.ParseUint(found[3], 16, 64)
	if err != nil {
		return nativeLine{}, false
	}
	if found[4] == "" {
		if offset == 0 {
			return nativeLine{}, false
		}
		offset--
	}
	if offset >= offsetsUnder {
		return nativeLine{}, false
	}
	return nativeLine{found[1], strings.ToUpper(found[2]), int(offset)}, true
}

func pieceOf(line nativeLine) mapPiece { return mapPiece{line.uuid, line.offset / pieceBytes} }

// crashPlaceIn finds the one place of a crash's stack, `at MyApp+0x45dc (MyApp:1:1)`: where its
// line starts, and the binary it names.
func crashPlaceIn(stack string) (start int, binary string, found bool) {
	at := crashPlaceLine.FindStringSubmatchIndex(stack)
	if at == nil || stack[at[2]:at[3]] != stack[at[4]:at[5]] {
		return 0, "", false
	}
	return at[0], stack[at[2]:at[3]], true
}

func appBuildsOf(lines []*nativeLine, crashBinary string) map[string]bool {
	underscored := func(line *nativeLine) string { return strings.ReplaceAll(line.binary, " ", "_") }
	builds := map[string]bool{}
	for _, line := range lines {
		if line == nil {
			continue
		}
		if crashBinary == "" {
			crashBinary = underscored(line)
		}
		if underscored(line) == crashBinary {
			builds[line.uuid] = true
		}
	}
	return builds
}

func (s *mapStore) warnOncePerBuild(uuid string, warn func()) {
	if s.once("build|" + uuid + "|" + currentSettings().SourceMaps.Prefix) {
		warn()
	}
}

func (s *mapStore) warnNoBuildMap(buildID, of, cost, fileName string) {
	if writesLocalFile(currentSettings().LogLocalDir) {
		return
	}
	place := placeOfMap(buildID, fileName)
	storage := "not available (no bucket or no sign-in)"
	if place.bucket != "" && openBucket(place.bucket) != nil {
		storage = "gs://" + place.bucket + "/" + place.object + " (not found)"
	}
	s.warnOncePerBuild(buildID, func() {
		notice("No source map for build %s of %s, so %s.", buildID, of, cost)
		notice("  storage: %s", storage)
		notice("  Check that the build uploaded its maps, and that their prefix and bucket match " +
			"Config.SourceMaps. Nothing verifies that for you.")
	})
}

func (s *mapStore) warnUnreadableBuildMap(uuid string, version any) {
	said := "missing"
	if version != nil {
		written, _ := json.Marshal(version)
		said = string(written)
	}
	s.warnOncePerBuild(uuid, func() {
		notice("A source map of build %s has x_fsl %s, which this version of fsl does not read.", uuid, said)
		notice("  It is not used. Update fsl on the server.")
	})
}

func (s *mapStore) readPieces(ctx context.Context, wanted map[mapPiece]map[int]bool) map[mapPiece]*sourceMap {
	read := map[mapPiece]*sourceMap{}
	var lock sync.Mutex
	var loading sync.WaitGroup
	for piece := range wanted {
		loading.Go(func() {
			defer neverBringTheServerDown()
			loaded := s.storedMap(ctx, piece.uuid, strconv.Itoa(piece.number))
			lock.Lock()
			defer lock.Unlock()
			read[piece] = loaded
		})
	}
	loading.Wait()
	return read
}

func (s *mapStore) lookUp(ctx context.Context, lines []*nativeLine, appBuilds map[string]bool) [][]level {
	bucket, prefix := placeOfMap("", "").bucket, currentSettings().SourceMaps.Prefix
	levels, keys := make([][]level, len(lines)), make([]string, len(lines))
	wanted := map[mapPiece]map[int]bool{}
	for i, line := range lines {
		if line == nil {
			continue
		}
		keys[i] = answerKey("ios", bucket, prefix, line.uuid, line.offset)
		if known, there := s.answers.find(keys[i]); there {
			levels[i] = known.([]level)
			continue
		}
		if wanted[pieceOf(*line)] == nil {
			wanted[pieceOf(*line)] = map[int]bool{}
		}
		wanted[pieceOf(*line)][line.offset] = true
	}
	read := s.readPieces(ctx, wanted)

	s.decoding.Lock()
	defer s.decoding.Unlock()
	answers := map[mapPiece]map[int][]level{}
	for i, line := range lines {
		if line == nil || levels[i] != nil {
			continue
		}
		piece := pieceOf(*line)
		loaded := read[piece]
		if loaded == nil {
			if appBuilds[line.uuid] {
				s.warnNoBuildMap(line.uuid, "'"+line.binary+"'", "its lines of the call stack stay addresses",
					strconv.Itoa(piece.number))
			}
			continue
		}
		if loaded.version != float64(mapVersion) {
			s.warnUnreadableBuildMap(line.uuid, loaded.version)
			continue
		}
		if answers[piece] == nil {
			answers[piece] = map[int][]level{}
			if onlyMappingCharacters(loaded.mappings) {
				answers[piece] = loaded.levelsAt(wanted[piece])
			}
		}
		if found := answers[piece][line.offset]; len(found) > 0 {
			levels[i] = found
			s.answers.remember(keys[i], found)
		}
	}
	return levels
}

func shownLevel(binary string, at level) string {
	place := at.source
	if place != compilerGeneratedPlace {
		place += ":" + strconv.Itoa(at.line)
	}
	name := at.name
	if name == "" {
		name = "<unknown>"
	}
	return binary + "  " + name + " (" + place + ")"
}

func isTheAppsOwnCode(at level) bool {
	inTheProjectsFolders := strings.Contains(at.source, "/") &&
		!strings.HasPrefix(at.source, "/") && !strings.HasPrefix(at.source, "../")
	return at.line > 0 && inTheProjectsFolders && !packageFolders.MatchString(at.source)
}

// crashPlace is the place as fsl's iOS client writes that of a logged error: the file's name,
// then the function's.
func crashPlace(levels [][]level) (string, bool) {
	for _, found := range levels {
		for _, at := range found {
			if !isTheAppsOwnCode(at) {
				continue
			}
			name := swiftFunctionName(at.name)
			if name == "main" {
				continue
			}
			if name == "" {
				name = "unnamed"
			}
			file := fileExtension.ReplaceAllString(at.source[strings.LastIndexByte(at.source, '/')+1:], "")
			typeName := notInATypeName.ReplaceAllString(file, "_")
			return "\n    at " + typeName + "." + name + " (" + at.source + ":" + strconv.Itoa(at.line) + ":1)", true
		}
	}
	return "", false
}

// readNativeStack makes the call stack of an iOS entry readable with the maps of its builds.
// nativeStack stays as sent and readableStack is added beside it; a crash's stack names the
// first readable place of the app's own code. The error is as it came when no line can be read.
func readNativeStack(ctx context.Context, sent *object) (result *object) {
	nativeStack, isText := sent.value("nativeStack").(string)
	if !isText {
		return sent
	}
	defer func() {
		if failure := recover(); failure != nil {
			notice("Symbolication failed, so the stack is as it came: %v", failure)
			result = sent
		}
	}()
	texts := strings.Split(nativeStack, "\n")
	lines := make([]*nativeLine, len(texts))
	for i, text := range texts[:min(len(texts), linesLookedUp)] {
		if line, ok := parseNativeLine(text); ok {
			lines[i] = &line
		}
	}
	stack := sent.text("stack")
	placeStart, crashBinary, isACrash := crashPlaceIn(stack)
	levels := sourceMaps.lookUp(ctx, lines, appBuildsOf(lines, crashBinary))

	var readable []string
	anyRead := false
	for i, text := range texts {
		if levels[i] == nil {
			readable = append(readable, text)
			continue
		}
		anyRead = true
		for _, at := range levels[i] {
			readable = append(readable, shownLevel(lines[i].binary, at))
		}
	}
	if !anyRead {
		return sent
	}
	next := sent.clone()
	if place, found := crashPlace(levels); isACrash && found {
		next.set("stack", stack[:placeStart]+place)
	}
	next.set("readableStack", strings.Join(readable, "\n"))
	return next
}
