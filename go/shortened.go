package fsl

import (
	"context"
	"encoding/binary"
	"hash/fnv"
	"math"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode/utf16"
)

const (
	pieces               = 256
	framesOfALineAtMost  = 100
	longestLineRead      = 1000
	namesItsBuild        = "(r8-map-id-"
	firstLineOfAFreeze   = "Hang: freeze"
	noLine               = -1
	anyMethod            = -1
	constructorName      = "<init>"
	spaceInJavaScript    = `\t\n\v\f\r \x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}`
	restOfALineInJSRegex = `[^\n\r\x{2028}\x{2029}]`
)

var (
	shortenedFrame = regexp.MustCompile(`^([` + spaceInJavaScript + `]*at )([^()]+)\.([^.()]+)` +
		`\(r8-map-id-([0-9a-f]{64})(?::([0-9]{1,9}))?\)$`)
	exceptionLine = regexp.MustCompile(`^([` + spaceInJavaScript + `]*(?:Caused by: |Suppressed: )?)` +
		`([^` + spaceInJavaScript + `:()]+)(:` + restOfALineInJSRegex + `*)?$`)
	exceptionFurtherDown = regexp.MustCompile(`^[` + spaceInJavaScript + `]*(Caused by|Suppressed): `)
	frameOfAnyBuild      = regexp.MustCompile(`^[` + spaceInJavaScript + `]*at `)
	nameNoAppShortens    = regexp.MustCompile(`^(java|javax|android|dalvik)\.`)
	classHeader          = regexp.MustCompile(`^([^` + spaceInJavaScript + `]+) -> ([^` + spaceInJavaScript + `]+):$`)
	methodLine           = regexp.MustCompile(`^ {4}(?:([0-9]+):([0-9]+):)?([^` + spaceInJavaScript + `:]+) ` +
		`([^(]+)\(([^)]*)\)(?::([0-9]+))?(?::([0-9]+))? -> (` + restOfALineInJSRegex + `+)$`)
	thrownCondition   = regexp.MustCompile(`^throws\(L([^;]+);\)$`)
	removeInnerFrames = regexp.MustCompile(`^removeInnerFrames\(([0-9]+)\)$`)
)

type shortenedMethod struct {
	holder, name, signature  string
	originalFrom, originalTo int
}

type rewriteRule struct {
	conditions, actions []string
}

// lineRange is the methods that one range of shortened lines holds, the innermost first. The
// ranges of one method of the release have the same method number.
type lineRange struct {
	method    int
	from, to  int
	methods   []shortenedMethod
	rewrites  []rewriteRule
	callsite  map[string]int
	isStandIn bool
}

type shortenedClass struct {
	original, sourceFile  string
	methods               map[string][]*lineRange
	synthesized, outlines map[string]bool
}

type originalFrame struct {
	text        string
	synthesized bool
	constructs  string
}

// meaning is one reading of one shortened line.
type meaning struct {
	frames   []originalFrame
	rewrites []rewriteRule
	outline  bool
	callsite map[string]int
	method   int
}

// numberIn is the number that a text of digits writes, the largest there is when it is too
// long, and noLine for no text.
func numberIn(digits string) int {
	if digits == "" {
		return noLine
	}
	number, _ := strconv.Atoi(digits)
	return number
}

func textsIn(list any) []string {
	found, _ := list.([]any)
	var texts []string
	for _, item := range found {
		text, _ := item.(string)
		texts = append(texts, strings.Clone(text))
	}
	return texts
}

func (c *shortenedClass) readComment(line string, method *shortenedMethod, held *lineRange) {
	read, err := parseJSON([]byte(line[strings.IndexByte(line, '#')+1:]))
	if err != nil {
		return
	}
	comment, isObject := read.(*object)
	if !isObject {
		return
	}
	id := comment.text("id")
	if id == "sourceFile" {
		c.sourceFile = comment.text("fileName")
	}
	if method == nil || held == nil {
		return
	}
	switch id {
	case "com.android.tools.r8.synthesized":
		c.synthesized[method.signature] = true
	case "com.android.tools.r8.outline":
		c.outlines[method.signature] = true
	case "com.android.tools.r8.outlineCallsite":
		positions, _ := comment.value("positions").(*object)
		held.callsite = map[string]int{}
		if positions != nil {
			for _, position := range positions.keys {
				if at, isNumber := positions.value(position).(float64); isNumber {
					held.callsite[strings.Clone(position)] = int(at)
				}
			}
		}
	case "com.android.tools.r8.rewriteFrame":
		held.rewrites = append(held.rewrites,
			rewriteRule{textsIn(comment.value("conditions")), textsIn(comment.value("actions"))})
	}
}

func parseShortenedClass(section string) *shortenedClass {
	header, rest, _ := strings.Cut(section, "\n")
	found := classHeader.FindStringSubmatch(header)
	if found == nil {
		return nil
	}
	read := &shortenedClass{original: found[1], methods: map[string][]*lineRange{},
		synthesized: map[string]bool{}, outlines: map[string]bool{}}
	var held *lineRange
	var method *shortenedMethod
	heldName, previousName, methodNumber, previousEnd := "", "", 0, 0
	for line := range strings.SplitSeq(rest, "\n") {
		if strings.HasPrefix(strings.TrimLeftFunc(line, isSpaceInJavaScript), "#") {
			read.readComment(line, method, held)
			continue
		}
		parts := methodLine.FindStringSubmatch(line)
		if parts == nil {
			method = nil
			continue
		}
		from, to := numberIn(parts[1]), numberIn(parts[2])
		returns, qualified, arguments, shortened := parts[3], parts[4], parts[5], parts[8]
		dot := strings.LastIndexByte(qualified, '.')
		holder := read.original
		if dot >= 0 {
			holder = qualified[:dot]
		}
		method = &shortenedMethod{holder: holder, name: qualified[dot+1:],
			signature:    returns + " " + qualified + "(" + arguments,
			originalFrom: numberIn(parts[6]), originalTo: numberIn(parts[7])}
		if held != nil && heldName == shortened && from != noLine && held.from == from && held.to == to {
			held.methods = append(held.methods, *method)
			continue
		}
		if shortened != previousName || from != noLine && from <= previousEnd {
			methodNumber++
		}
		held = &lineRange{method: methodNumber, from: from, to: to, methods: []shortenedMethod{*method}}
		previousName, heldName, previousEnd = shortened, shortened, max(to, 0)
		read.methods[shortened] = append(read.methods[shortened], held)
	}
	for _, ofTheName := range read.methods {
		markStandIns(ofTheName)
	}
	return read
}

// markStandIns marks the positions that only the call site of an outline stands for, which no
// line of a stack holds.
func markStandIns(ranges []*lineRange) {
	type position struct{ method, line int }
	standIns := map[position]bool{}
	for _, held := range ranges {
		for _, line := range held.callsite {
			standIns[position{held.method, line}] = true
		}
	}
	for _, held := range ranges {
		held.isStandIn = held.from != noLine && held.from == held.to && standIns[position{held.method, held.from}]
	}
}

// fileNameOfClass is the file that a class with none in the map is taken to be in, as Google's
// retrace names it.
func fileNameOfClass(className string) string {
	outer, _, _ := strings.Cut(className[strings.LastIndexByte(className, '.')+1:], "$")
	if kotlin, isKotlin := strings.CutSuffix(outer, "Kt"); isKotlin {
		return kotlin + ".kt"
	}
	return outer + ".java"
}

func originalLineOf(method shortenedMethod, held *lineRange, line int) int {
	switch {
	case method.originalFrom == noLine:
		return line
	case method.originalTo == noLine || method.originalTo == method.originalFrom || held.from == noLine:
		return method.originalFrom
	}
	return min(method.originalFrom+line-held.from, method.originalTo)
}

// rangesHolding are the ranges of a shortened method that say what a line is. within is the
// method of the release the line is known to be in, or anyMethod.
func rangesHolding(all []*lineRange, line, within int) []*lineRange {
	var holding, inTheStack, rangeless []*lineRange
	for _, held := range all {
		if within != anyMethod && held.method != within {
			continue
		}
		if held.from == noLine {
			rangeless = append(rangeless, held)
		} else if line >= held.from && line <= held.to {
			holding = append(holding, held)
			if within == anyMethod && !held.isStandIn {
				inTheStack = append(inTheStack, held)
			}
		}
	}
	switch {
	case len(inTheStack) > 0:
		return inTheStack
	case len(holding) > 0:
		return holding
	}
	return rangeless
}

func meaningsOf(files *object, class *shortenedClass, method string, line, within int) []meaning {
	var found []meaning
	for _, held := range rangesHolding(class.methods[method], line, within) {
		read := meaning{method: held.method, rewrites: held.rewrites, callsite: held.callsite}
		for i, called := range held.methods {
			read.outline = read.outline || class.outlines[called.signature]
			if i >= framesOfALineAtMost {
				continue
			}
			sourceFile := class.sourceFile
			if called.holder != class.original {
				sourceFile = files.text(called.holder)
			}
			if sourceFile == "" {
				sourceFile = fileNameOfClass(called.holder)
			}
			number := originalLineOf(called, held, line)
			if number > 0 {
				sourceFile += ":" + strconv.Itoa(number)
			}
			frame := originalFrame{text: called.holder + "." + called.name + "(" + sourceFile + ")",
				synthesized: class.synthesized[called.signature]}
			if called.name == constructorName {
				frame.constructs = strings.Clone(called.holder)
			}
			read.frames = append(read.frames, frame)
		}
		found = append(found, read)
	}
	return found
}

// classPieceOf is the piece that holds a class: FNV-1a, 32 bits, of its shortened name.
func classPieceOf(shortenedName string) int {
	hash := fnv.New32a()
	hash.Write([]byte(shortenedName))
	return int(binary.BigEndian.Uint32(hash.Sum(nil)) % pieces)
}

type classPiece struct {
	id     string
	number int
}

type readClasses struct {
	files   *object
	classes *object
	parsed  map[string]*shortenedClass
}

// stackMaps are the maps of the builds that the lines of one stack name, each piece read once.
type stackMaps struct {
	warnedBuild string
	scope       [2]string
	read        map[classPiece]*readClasses
}

func (m *stackMaps) usable(ctx context.Context, piece classPiece) *readClasses {
	number := strconv.Itoa(piece.number)
	found := sourceMaps.storedMap(ctx, piece.id, number)
	if found == nil {
		if piece.id == m.warnedBuild {
			sourceMaps.warnNoBuildMap(piece.id, "an Android app", "its shortened stack stays as it came", number)
		}
		return nil
	}
	if found.version != float64(mapVersion) {
		sourceMaps.warnUnreadableBuildMap(piece.id, found.version)
		return nil
	}
	if found.classes == nil || found.files == nil {
		notice("Failed to read the map %s of build %s: it has no classes or no files.", number, piece.id)
		return nil
	}
	return &readClasses{found.files, found.classes, map[string]*shortenedClass{}}
}

// fetch reads the pieces at once, so that one stack waits for Storage once.
func (m *stackMaps) fetch(ctx context.Context, wanted map[classPiece]bool) {
	var lock sync.Mutex
	var loading sync.WaitGroup
	for piece := range wanted {
		loading.Go(func() {
			defer neverBringTheServerDown()
			found := m.usable(ctx, piece)
			lock.Lock()
			defer lock.Unlock()
			m.read[piece] = found
		})
	}
	loading.Wait()
}

func (m *stackMaps) class(ctx context.Context, id, name string) (*shortenedClass, *object) {
	piece := classPiece{id, classPieceOf(name)}
	found, there := m.read[piece]
	if !there {
		found = m.usable(ctx, piece)
		m.read[piece] = found
	}
	if found == nil {
		return nil, nil
	}
	class := found.parsed[name]
	if class == nil {
		if class = parseShortenedClass(found.classes.text(name)); class != nil {
			found.parsed[name] = class
		}
	}
	return class, found.files
}

type shortenedLine struct {
	at, className, method, id string
	line                      int
}

type thrownLine struct {
	before, className, after, id string
}

type stackLine struct {
	frame     *shortenedLine
	exception *thrownLine
}

func (m *stackMaps) frameKey(frame *shortenedLine, line, within int) string {
	return answerKey("android", m.scope[0], m.scope[1], frame.id, frame.className, frame.method, line, within)
}

func (m *stackMaps) classKey(exception *thrownLine) string {
	return answerKey("android-class", m.scope[0], m.scope[1], exception.id, exception.className)
}

func (m *stackMaps) meaningsAt(ctx context.Context, frame *shortenedLine, line, within int) []meaning {
	key := m.frameKey(frame, line, within)
	if known, there := sourceMaps.answers.find(key); there {
		return known.([]meaning)
	}
	class, files := m.class(ctx, frame.id, frame.className)
	if class == nil {
		return nil
	}
	found := meaningsOf(files, class, frame.method, line, within)
	if len(found) > 0 {
		sourceMaps.answers.remember(key, found)
	}
	return found
}

func (m *stackMaps) originalClassName(ctx context.Context, exception *thrownLine) string {
	if nameNoAppShortens.MatchString(exception.className) {
		return exception.className
	}
	key := m.classKey(exception)
	if known, there := sourceMaps.answers.find(key); there {
		return known.(string)
	}
	class, _ := m.class(ctx, exception.id, exception.className)
	if class == nil {
		return exception.className
	}
	original := strings.Clone(class.original)
	sourceMaps.answers.remember(key, original)
	return original
}

func isShortEnough(line string) bool {
	return len(line) <= longestLineRead || len(utf16.Encode([]rune(line))) <= longestLineRead
}

// readShortenedLines gives the lines of a stack that can be looked up, up to linesLookedUp of
// them, and the id of the first build that one of them names.
func readShortenedLines(sent []string) (lines []stackLine, firstID string) {
	lines = make([]stackLine, len(sent))
	for i, text := range sent {
		if !isShortEnough(text) {
			continue
		}
		if parts := shortenedFrame.FindStringSubmatch(text); parts != nil {
			lines[i].frame = &shortenedLine{parts[1], parts[2], parts[3], parts[4], numberIn(parts[5])}
			if firstID == "" {
				firstID = parts[4]
			}
		}
	}
	if firstID == "" {
		return nil, ""
	}
	ids := make([]string, len(sent))
	for i, id := len(sent)-1, firstID; i >= 0; i-- {
		if lines[i].frame != nil {
			id = lines[i].frame.id
		}
		ids[i] = id
	}
	lookedUp := 0
	for i, text := range sent {
		switch {
		case lookedUp >= linesLookedUp:
			lines[i] = stackLine{}
		case lines[i].frame != nil:
			lookedUp++
		case (i == 0 && text != firstLineOfAFreeze || exceptionFurtherDown.MatchString(text)) && isShortEnough(text):
			if parts := exceptionLine.FindStringSubmatch(text); parts != nil {
				lines[i].exception = &thrownLine{parts[1], parts[2], parts[3], ids[i]}
				lookedUp++
			}
		}
	}
	return lines, firstID
}

func (m *stackMaps) piecesFor(lines []stackLine) map[classPiece]bool {
	wanted := map[classPiece]bool{}
	for _, line := range lines {
		switch {
		case line.frame != nil:
			if line.frame.line == noLine {
				continue
			}
			if _, known := sourceMaps.answers.find(m.frameKey(line.frame, line.frame.line, anyMethod)); !known {
				wanted[classPiece{line.frame.id, classPieceOf(line.frame.className)}] = true
			}
		case line.exception != nil && !nameNoAppShortens.MatchString(line.exception.className):
			if _, known := sourceMaps.answers.find(m.classKey(line.exception)); !known {
				wanted[classPiece{line.exception.id, classPieceOf(line.exception.className)}] = true
			}
		}
	}
	return wanted
}

func withoutRemovedFrames(read meaning, thrown string) []originalFrame {
	removed := 0
	for _, rule := range read.rewrites {
		matches := thrown != "" && len(rule.conditions) > 0 && !slices.ContainsFunc(rule.conditions, func(condition string) bool {
			found := thrownCondition.FindStringSubmatch(condition)
			return found == nil || strings.ReplaceAll(found[1], "/", ".") != thrown
		})
		if !matches {
			continue
		}
		for _, action := range rule.actions {
			if found := removeInnerFrames.FindStringSubmatch(action); found != nil {
				removed += min(numberIn(found[1]), math.MaxInt32)
			}
		}
	}
	if removed <= len(read.frames) {
		return read.frames[removed:]
	}
	return read.frames
}

// withoutConstructorsOfTheThrown is the frames of the top line of a trace without the
// constructors of the exception thrown, and of the classes it extends, which the runtime leaves
// out of a stack that nothing shortened.
func withoutConstructorsOfTheThrown(frames []originalFrame, thrown string) []originalFrame {
	if thrown == "" {
		return frames
	}
	end := 0
	for i := 0; i < len(frames) && frames[i].constructs != ""; i++ {
		if frames[i].constructs == thrown {
			end = i + 1
		}
	}
	return frames[end:]
}

// writtenFor is the lines written for one shortened line, and false when it stays as it came.
func writtenFor(frame *shortenedLine, meanings []meaning, thrown, thrownOnTop string) ([]string, bool) {
	var written []string
	for i, read := range meanings {
		var lines []string
		kept := slices.DeleteFunc(slices.Clone(withoutRemovedFrames(read, thrown)),
			func(original originalFrame) bool { return original.synthesized })
		for _, original := range withoutConstructorsOfTheThrown(kept, thrownOnTop) {
			lines = append(lines, frame.at+original.text)
		}
		if i > 0 && !slices.Equal(lines, written) {
			return nil, false
		}
		written = lines
	}
	return written, len(meanings) > 0
}

func (m *stackMaps) write(ctx context.Context, sent []string, lines []stackLine) []string {
	var written []string
	thrown, thrownOnTop, outlined, outlinedAt := "", "", "", noLine
	keepTheOutline := func() {
		if outlinedAt == noLine {
			return
		}
		written = append(written, outlined)
		outlinedAt, thrownOnTop = noLine, ""
	}
	for i, text := range sent {
		frame := lines[i].frame
		if frame == nil || frame.line == noLine {
			keepTheOutline()
			if exception := lines[i].exception; exception != nil {
				thrown = m.originalClassName(ctx, exception)
				thrownOnTop = thrown
				written = append(written, exception.before+thrown+exception.after)
			} else {
				if frameOfAnyBuild.MatchString(text) {
					thrownOnTop = ""
				}
				written = append(written, text)
			}
			continue
		}
		meanings := m.meaningsAt(ctx, frame, frame.line, anyMethod)
		if outlinedAt != noLine {
			position := strconv.Itoa(outlinedAt)
			site := slices.IndexFunc(meanings, func(read meaning) bool {
				_, there := read.callsite[position]
				return there
			})
			if site >= 0 {
				meanings = m.meaningsAt(ctx, frame, meanings[site].callsite[position], meanings[site].method)
				outlinedAt = noLine
			} else {
				keepTheOutline()
			}
		}
		if len(meanings) > 0 && !slices.ContainsFunc(meanings, func(read meaning) bool { return !read.outline }) {
			outlined, outlinedAt = text, frame.line
			continue
		}
		if replaced, isRead := writtenFor(frame, meanings, thrown, thrownOnTop); isRead {
			written = append(written, replaced...)
		} else {
			written = append(written, text)
		}
		thrownOnTop = ""
		if len(meanings) > 0 {
			thrown = ""
		}
	}
	keepTheOutline()
	return written
}

// readShortenedStack makes the Java stack of a release build of an Android app readable with the
// map that R8 wrote for it, which its lines name. stack is rewritten, as a browser's is. A line
// that cannot be read stays as it came, and the error is as it came when none can.
func readShortenedStack(ctx context.Context, sent *object) (result *object) {
	stack, isText := sent.value("stack").(string)
	if !isText || !strings.Contains(stack, namesItsBuild) {
		return sent
	}
	defer func() {
		if failure := recover(); failure != nil {
			notice("Symbolication failed, so the stack is as it came: %v", failure)
			result = sent
		}
	}()
	texts := strings.Split(stack, "\n")
	lines, firstID := readShortenedLines(texts)
	if firstID == "" {
		return sent
	}
	maps := &stackMaps{
		warnedBuild: firstID,
		scope:       [2]string{placeOfMap("", "").bucket, currentSettings().SourceMaps.Prefix},
		read:        map[classPiece]*readClasses{},
	}
	maps.fetch(ctx, maps.piecesFor(lines))
	readable := strings.Join(maps.write(ctx, texts, lines), "\n")
	if readable == stack {
		return sent
	}
	next := sent.clone()
	next.set("stack", readable)
	return next
}
