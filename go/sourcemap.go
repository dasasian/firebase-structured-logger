package fsl

import (
	"errors"
	"strconv"
	"strings"

	"github.com/go-sourcemap/sourcemap"
)

type sourceMap struct {
	mappings string
	sources  []string
	names    []string
	version  any
	classes  *object
	files    *object
}

type decodedMap struct {
	*sourceMap
	lines    []string
	consumer *sourcemap.Consumer
}

type originalPosition struct {
	source, name string
	line, column int
}

var errNotASourceMap = errors.New("the file is not a source map")

// parseSourceMap gives an error for a file that is no JSON object.
func parseSourceMap(data []byte) (parsed *sourceMap, err error) {
	read, err := parseJSON(data)
	if err != nil {
		return nil, err
	}
	found, isObject := read.(*object)
	if !isObject {
		return nil, errNotASourceMap
	}
	parsed = &sourceMap{mappings: found.text("mappings"), version: found.value("x_fsl")}
	parsed.classes, _ = found.value("classes").(*object)
	parsed.files, _ = found.value("files").(*object)
	root := found.text("sourceRoot")
	if root != "" {
		root += "/"
	}
	sources, _ := found.value("sources").([]any)
	names, _ := found.value("names").([]any)
	for _, source := range sources {
		text, _ := source.(string)
		parsed.sources = append(parsed.sources, normalizedSource(root+text))
	}
	for _, name := range names {
		text, _ := name.(string)
		parsed.names = append(parsed.names, text)
	}
	return parsed, nil
}

// decoded takes several times the memory of the map, so it is made for one stack and dropped
// with it, never kept in the cache. A map whose mappings cannot be used gives no answers, as
// with Node's library.
func (m *sourceMap) decoded() (result decodedMap) {
	result.sourceMap = m
	defer func() {
		if failure := recover(); failure != nil {
			result.consumer = nil
		}
	}()
	numbered := func(count int) []any {
		list := make([]any, count)
		for i := range list {
			list[i] = strconv.Itoa(i)
		}
		return list
	}
	consumer, err := sourcemap.Parse("", encodeJSON(objectOf(
		"version", 3, "sources", numbered(len(m.sources)), "names", numbered(len(m.names)), "mappings", m.mappings)))
	if err == nil {
		result.consumer, result.lines = consumer, strings.Split(m.mappings, ";")
	}
	return result
}

// position is where the code at a line, from 1, and a column, from 0, was written. The library
// alone answers from an earlier line, or for code that has no source, where Node's library
// gives no answer, so the line's own segments are checked first.
func (m decodedMap) position(line, column int) (originalPosition, bool) {
	if m.consumer == nil || line < 1 || line > len(m.lines) {
		return originalPosition{}, false
	}
	fields, found := fieldsOfSegmentAt(m.lines[line-1], column)
	if !found || fields < 4 {
		return originalPosition{}, false
	}
	source, name, originalLine, originalColumn, found := m.consumer.Source(line, column)
	index, err := strconv.Atoi(source)
	if !found || err != nil || index >= len(m.sources) || m.sources[index] == "" {
		return originalPosition{}, false
	}
	position := originalPosition{source: m.sources[index], line: originalLine, column: originalColumn}
	if named, err := strconv.Atoi(name); err == nil && fields >= 5 && named < len(m.names) {
		position.name = m.names[named]
	}
	return position, true
}

const base64Digits = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

// fieldsOfSegmentAt is the number of values of the segment that answers for a column: the
// first of those at exactly it, else the last one before it. A line whose columns go
// backwards has none.
func fieldsOfSegmentAt(line string, column int) (fields int, found bool) {
	current, at := 0, -1
	for segment := range strings.SplitSeq(line, ",") {
		delta, shift, values := 0, 0, 0
		for i := 0; i < len(segment); i++ {
			digit := strings.IndexByte(base64Digits, segment[i])
			if digit < 0 {
				return 0, false
			}
			if values == 0 {
				delta |= (digit & 31) << shift
				shift += 5
			}
			if digit&32 == 0 {
				values++
			}
		}
		if values == 0 {
			continue
		}
		if delta&1 == 1 && delta > 1 {
			return 0, false
		}
		current += delta >> 1
		if current > column {
			break
		}
		if current != column || at != column {
			at, fields, found = current, values, true
		}
	}
	return fields, found
}
