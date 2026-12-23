package fsl

import (
	"slices"
	"strings"
)

const (
	levelsAtMost           = 100
	compilerGeneratedPlace = "<compiler-generated>"
)

// level is one function at an address: the innermost first, then those it was inlined into.
type level struct {
	name, source string
	line         int
}

type segment struct {
	column, source, line, name int
}

const (
	noSource = -1
	noName   = -1
)

// eachGeneratedLine gives every line of the mappings in turn, its segments in the order of their
// columns, and stops when visit says false. The mappings must hold nothing but base64 digits,
// commas and semicolons.
func eachGeneratedLine(mappings string, visit func([]segment) bool) {
	var segments []segment
	source, originalLine, originalColumn, name := 0, 0, 0, 0
	for text := range strings.SplitSeq(mappings, ";") {
		segments = segments[:0]
		column, sorted := 0, true
		for written := range strings.SplitSeq(text, ",") {
			var values [5]int
			count, value, shift := 0, 0, 0
			for i := 0; i < len(written) && count < len(values); i++ {
				digit := strings.IndexByte(base64Digits, written[i])
				value |= (digit & 31) << shift
				shift += 5
				if digit&32 == 0 {
					if values[count] = value >> 1; value&1 == 1 {
						values[count] = -values[count]
					}
					count, value, shift = count+1, 0, 0
				}
			}
			if count == 0 {
				continue
			}
			column += values[0]
			next := segment{column: column, source: noSource, name: noName}
			if count >= 4 {
				source += values[1]
				originalLine += values[2]
				originalColumn += values[3]
				next.source, next.line = source, originalLine+1
			}
			if count == 5 {
				name += values[4]
				next.name = name
			}
			sorted = sorted && (len(segments) == 0 || segments[len(segments)-1].column <= column)
			segments = append(segments, next)
		}
		if !sorted {
			slices.SortStableFunc(segments, func(a, b segment) int { return a.column - b.column })
		}
		if !visit(segments) {
			return
		}
	}
}

// segmentAt is the segment that answers for a column: the first of those at exactly it, else the
// last one before it.
func segmentAt(segments []segment, column int) (segment, bool) {
	at, exact := slices.BinarySearchFunc(segments, column, func(s segment, column int) int { return s.column - column })
	if exact {
		return segments[at], true
	}
	if at == 0 {
		return segment{}, false
	}
	return segments[at-1], true
}

func onlyMappingCharacters(mappings string) bool {
	return strings.IndexFunc(mappings, func(c rune) bool {
		return c != ',' && c != ';' && !strings.ContainsRune(base64Digits, c)
	}) < 0
}

// levelsAt reads the map of a build for the addresses of one stack. A column is an offset into
// the binary, and each generated line is one level of inlining. The map is read where it is, so
// nothing decoded is kept.
func (m *sourceMap) levelsAt(offsets map[int]bool) map[int][]level {
	found := map[int][]level{}
	open := keysOf(offsets)
	generatedLine := 0
	eachGeneratedLine(m.mappings, func(segments []segment) bool {
		stillOpen := open[:0]
		for _, offset := range open {
			here, there := segmentAt(segments, offset)
			if !there || here.source < 0 || here.source >= len(m.sources) || m.sources[here.source] == "" {
				continue
			}
			next := level{source: strings.Clone(m.sources[here.source]), line: here.line}
			if here.name >= 0 && here.name < len(m.names) {
				next.name = strings.Clone(m.names[here.name])
			}
			if next.source == compilerGeneratedPlace && next.name == "" {
				continue
			}
			found[offset] = append(found[offset], next)
			stillOpen = append(stillOpen, offset)
		}
		open = stillOpen
		generatedLine++
		return len(open) > 0 && generatedLine < levelsAtMost
	})
	return found
}
