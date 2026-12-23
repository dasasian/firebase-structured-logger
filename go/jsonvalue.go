package fsl

import (
	"errors"
	"math"
	"slices"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

type object struct {
	keys   []string
	values map[string]any
}

func newObject() *object { return &object{values: map[string]any{}} }

func objectOf(pairs ...any) *object {
	made := newObject()
	for i := 0; i < len(pairs); i += 2 {
		made.set(pairs[i].(string), pairs[i+1])
	}
	return made
}

func (o *object) set(key string, value any) {
	if _, there := o.values[key]; !there {
		o.keys = append(o.keys, key)
	}
	o.values[key] = value
}

func (o *object) get(key string) (any, bool) {
	if o == nil {
		return nil, false
	}
	value, there := o.values[key]
	return value, there
}

func (o *object) value(key string) any {
	value, _ := o.get(key)
	return value
}

func (o *object) text(key string) string {
	text, _ := o.value(key).(string)
	return text
}

func (o *object) remove(key string) {
	if _, there := o.values[key]; !there {
		return
	}
	delete(o.values, key)
	o.keys = slices.DeleteFunc(o.keys, func(k string) bool { return k == key })
}

func (o *object) size() int {
	if o == nil {
		return 0
	}
	return len(o.keys)
}

func (o *object) clone() *object {
	copied := &object{keys: slices.Clone(o.keys), values: make(map[string]any, len(o.values))}
	for key, value := range o.values {
		copied.values[key] = value
	}
	return copied
}

// orderedKeys is the order of a JavaScript object: array indexes first, by number, and then
// the other keys as they were added.
func (o *object) orderedKeys() []string {
	var indexes, others []string
	for _, key := range o.keys {
		if _, isIndex := arrayIndex(key); isIndex {
			indexes = append(indexes, key)
		} else {
			others = append(others, key)
		}
	}
	slices.SortFunc(indexes, func(a, b string) int {
		first, _ := arrayIndex(a)
		second, _ := arrayIndex(b)
		return int(int64(first) - int64(second))
	})
	return append(indexes, others...)
}

func arrayIndex(key string) (uint32, bool) {
	if key == "" || len(key) > 10 || (len(key) > 1 && key[0] == '0') || key[0] < '0' || key[0] > '9' {
		return 0, false
	}
	number, err := strconv.ParseUint(key, 10, 32)
	return uint32(number), err == nil && number < math.MaxUint32
}

var errNotJSON = errors.New("the text is not JSON")

type jsonReader struct {
	text string
	at   int
}

type openContainer struct {
	object *object
	list   []any
	key    string
}

// parseJSON reads what JavaScript's JSON.parse reads, at any depth: a lone surrogate is kept,
// and a key given twice keeps its first place and its last value.
func parseJSON(data []byte) (any, error) {
	reader := &jsonReader{text: asUTF8(data)}
	var open []*openContainer
	for {
		value, container, err := reader.start()
		if err != nil {
			return nil, err
		}
		if container != nil {
			open = append(open, container)
			continue
		}
		for {
			if len(open) == 0 {
				reader.skipSpace()
				if reader.at != len(reader.text) {
					return nil, errNotJSON
				}
				return value, nil
			}
			top := open[len(open)-1]
			if top.object != nil {
				top.object.set(top.key, value)
			} else {
				top.list = append(top.list, value)
			}
			if reader.take(',') {
				if top.object != nil {
					if top.key, err = reader.key(); err != nil {
						return nil, err
					}
				}
				break
			}
			switch {
			case top.object != nil && reader.take('}'):
				value = top.object
			case top.object == nil && reader.take(']'):
				value = top.list
			default:
				return nil, errNotJSON
			}
			open = open[:len(open)-1]
		}
	}
}

func (r *jsonReader) start() (any, *openContainer, error) {
	r.skipSpace()
	switch {
	case r.take('{'):
		if r.take('}') {
			return newObject(), nil, nil
		}
		key, err := r.key()
		return nil, &openContainer{object: newObject(), key: key}, err
	case r.take('['):
		if r.take(']') {
			return []any{}, nil, nil
		}
		return nil, &openContainer{list: []any{}}, nil
	}
	value, err := r.scalar()
	return value, nil, err
}

func (r *jsonReader) skipSpace() {
	for r.at < len(r.text) && strings.IndexByte(" \t\n\r", r.text[r.at]) >= 0 {
		r.at++
	}
}

func (r *jsonReader) take(wanted byte) bool {
	r.skipSpace()
	if r.at < len(r.text) && r.text[r.at] == wanted {
		r.at++
		return true
	}
	return false
}

func (r *jsonReader) key() (string, error) {
	r.skipSpace()
	if r.at >= len(r.text) || r.text[r.at] != '"' {
		return "", errNotJSON
	}
	key, err := r.quoted()
	if err != nil || !r.take(':') {
		return "", errNotJSON
	}
	return key, nil
}

func (r *jsonReader) scalar() (any, error) {
	rest := r.text[r.at:]
	for word, value := range map[string]any{"true": true, "false": false, "null": nil} {
		if strings.HasPrefix(rest, word) {
			r.at += len(word)
			return value, nil
		}
	}
	if strings.HasPrefix(rest, `"`) {
		return r.quoted()
	}
	return r.number()
}

func (r *jsonReader) digits() int {
	from := r.at
	for r.at < len(r.text) && r.text[r.at] >= '0' && r.text[r.at] <= '9' {
		r.at++
	}
	return r.at - from
}

func (r *jsonReader) number() (any, error) {
	from := r.at
	next := func(among string) bool {
		if r.at < len(r.text) && strings.IndexByte(among, r.text[r.at]) >= 0 {
			r.at++
			return true
		}
		return false
	}
	next("-")
	if !next("0") && r.digits() == 0 {
		return nil, errNotJSON
	}
	if next(".") && r.digits() == 0 {
		return nil, errNotJSON
	}
	if next("eE") {
		next("+-")
		if r.digits() == 0 {
			return nil, errNotJSON
		}
	}
	number, _ := strconv.ParseFloat(r.text[from:r.at], 64)
	return number, nil
}

var shortEscapes = map[byte]byte{'"': '"', '\\': '\\', '/': '/', 'b': '\b', 'f': '\f', 'n': '\n', 'r': '\r', 't': '\t'}

func (r *jsonReader) quoted() (string, error) {
	r.at++
	var built strings.Builder
	for from := r.at; r.at < len(r.text); {
		switch c := r.text[r.at]; {
		case c == '"':
			built.WriteString(r.text[from:r.at])
			r.at++
			return built.String(), nil
		case c < 0x20:
			return "", errNotJSON
		case c != '\\':
			r.at++
		default:
			built.WriteString(r.text[from:r.at])
			if err := r.escape(&built); err != nil {
				return "", err
			}
			from = r.at
		}
	}
	return "", errNotJSON
}

func (r *jsonReader) codeUnit(at int) (rune, bool) {
	if at+6 > len(r.text) || r.text[at] != '\\' || r.text[at+1] != 'u' {
		return 0, false
	}
	unit, err := strconv.ParseUint(r.text[at+2:at+6], 16, 16)
	return rune(unit), err == nil
}

func (r *jsonReader) escape(built *strings.Builder) error {
	if r.at+1 >= len(r.text) {
		return errNotJSON
	}
	if plain, short := shortEscapes[r.text[r.at+1]]; short {
		built.WriteByte(plain)
		r.at += 2
		return nil
	}
	unit, ok := r.codeUnit(r.at)
	if !ok {
		return errNotJSON
	}
	r.at += 6
	if low, ok := r.codeUnit(r.at); ok && utf16.DecodeRune(unit, low) != utf8.RuneError {
		built.WriteRune(utf16.DecodeRune(unit, low))
		r.at += 6
		return nil
	}
	if utf16.IsSurrogate(unit) {
		built.Write([]byte{0xE0 | byte(unit>>12), 0x80 | byte(unit>>6)&0x3F, 0x80 | byte(unit)&0x3F})
		return nil
	}
	built.WriteRune(unit)
	return nil
}

// asUTF8 decodes as Node and browsers do: each longest wrong start of a character is one
// U+FFFD.
func asUTF8(data []byte) string {
	if utf8.Valid(data) {
		return string(data)
	}
	var built strings.Builder
	for len(data) > 0 {
		r, size := utf8.DecodeRune(data)
		if r == utf8.RuneError && size == 1 {
			size = lengthOfBrokenStart(data)
		}
		built.WriteRune(r)
		data = data[size:]
	}
	return built.String()
}

func lengthOfBrokenStart(data []byte) int {
	lead := data[0]
	lowest, highest, following := byte(0x80), byte(0xBF), 0
	switch {
	case lead >= 0xC2 && lead <= 0xDF:
		following = 1
	case lead >= 0xE0 && lead <= 0xEF:
		following = 2
		if lead == 0xE0 {
			lowest = 0xA0
		}
		if lead == 0xED {
			highest = 0x9F
		}
	case lead >= 0xF0 && lead <= 0xF4:
		following = 3
		if lead == 0xF0 {
			lowest = 0x90
		}
		if lead == 0xF4 {
			highest = 0x8F
		}
	}
	length := 1
	for length <= following && length < len(data) && data[length] >= lowest && data[length] <= highest {
		length++
		lowest, highest = 0x80, 0xBF
	}
	return length
}

// encodeJSON writes what JavaScript's JSON.stringify writes, byte for byte.
func encodeJSON(value any) []byte { return appendJSON(nil, value) }

func appendJSON(into []byte, value any) []byte {
	switch known := value.(type) {
	case nil:
		return append(into, "null"...)
	case bool:
		return strconv.AppendBool(into, known)
	case int:
		return strconv.AppendInt(into, int64(known), 10)
	case float64:
		if math.IsNaN(known) || math.IsInf(known, 0) {
			return append(into, "null"...)
		}
		return append(into, numberText(known)...)
	case string:
		return appendQuoted(into, known)
	case []any:
		into = append(into, '[')
		for i, item := range known {
			if i > 0 {
				into = append(into, ',')
			}
			into = appendJSON(into, item)
		}
		return append(into, ']')
	case *object:
		into = append(into, '{')
		for i, key := range known.orderedKeys() {
			if i > 0 {
				into = append(into, ',')
			}
			into = appendJSON(append(appendQuoted(into, key), ':'), known.values[key])
		}
		return append(into, '}')
	}
	return append(into, "null"...)
}

// numberText is what JavaScript's String gives for a number.
func numberText(number float64) string {
	switch {
	case math.IsInf(number, 1):
		return "Infinity"
	case math.IsInf(number, -1):
		return "-Infinity"
	case number == 0:
		return "0"
	}
	if size := math.Abs(number); size >= 1e-6 && size < 1e21 {
		return strconv.FormatFloat(number, 'f', -1, 64)
	}
	text := strconv.FormatFloat(number, 'e', -1, 64)
	text = strings.Replace(text, "e-0", "e-", 1)
	return strings.Replace(text, "e+0", "e+", 1)
}

func appendQuoted(into []byte, text string) []byte {
	const hex = "0123456789abcdef"
	into = append(into, '"')
	for i := 0; i < len(text); i++ {
		switch c := text[i]; {
		case c == '"' || c == '\\':
			into = append(into, '\\', c)
		case c == '\b':
			into = append(into, '\\', 'b')
		case c == '\t':
			into = append(into, '\\', 't')
		case c == '\n':
			into = append(into, '\\', 'n')
		case c == '\f':
			into = append(into, '\\', 'f')
		case c == '\r':
			into = append(into, '\\', 'r')
		case c < 0x20:
			into = append(into, '\\', 'u', '0', '0', hex[c>>4], hex[c&15])
		case c == 0xED && i+2 < len(text) && text[i+1] >= 0xA0:
			unit := 0xD000 | int(text[i+1]&0x3F)<<6 | int(text[i+2]&0x3F)
			into = append(into, '\\', 'u', hex[unit>>12], hex[unit>>8&15], hex[unit>>4&15], hex[unit&15])
			i += 2
		default:
			into = append(into, c)
		}
	}
	return append(into, '"')
}
