package fsl

import (
	"encoding"
	"encoding/json"
	"fmt"
	"math"
	"reflect"
	"slices"
	"strconv"
)

const (
	maxContextDepth = 100
	circularText    = "[Circular]"
)

func writableContext(context Context) json.RawMessage {
	if len(context) == 0 {
		return nil
	}
	encoded, err := marshal(writable(map[string]any(context), nil))
	if err != nil {
		encoded, _ = marshal(unwritable(context, err))
	}
	return encoded
}

func unwritable(value any, why any) string {
	return truncated(fmt.Sprintf("[not JSON: %T: %v]", value, why), maxLabelBytes)
}

func writable(value any, ancestors []uintptr) (result any) {
	defer func() {
		if failure := recover(); failure != nil {
			result = unwritable(value, failure)
		}
	}()
	switch known := value.(type) {
	case nil:
		return nil
	case error:
		return textOfError(known)
	case json.Marshaler, encoding.TextMarshaler, []byte:
		return encodedOrText(value)
	}
	found := reflect.ValueOf(value)
	switch found.Kind() {
	case reflect.Float32, reflect.Float64:
		if number := found.Float(); math.IsNaN(number) || math.IsInf(number, 0) {
			return strconv.FormatFloat(number, 'g', -1, 64)
		}
		return value
	case reflect.Chan, reflect.Func, reflect.Complex64, reflect.Complex128, reflect.UnsafePointer:
		return fmt.Sprintf("[%T]", value)
	case reflect.Map, reflect.Slice:
		if found.IsNil() {
			return nil
		}
		if found.Kind() == reflect.Map && found.Type().Key().Kind() != reflect.String {
			return encodedOrText(value)
		}
		if slices.Contains(ancestors, found.Pointer()) {
			return circularText
		}
		ancestors = append(ancestors, found.Pointer())
		fallthrough
	case reflect.Array:
		if len(ancestors) > maxContextDepth {
			return "[too deep]"
		}
		return writableItems(found, ancestors)
	}
	return encodedOrText(value)
}

func writableItems(found reflect.Value, ancestors []uintptr) any {
	if found.Kind() == reflect.Map {
		object := map[string]any{}
		for entry := found.MapRange(); entry.Next(); {
			object[entry.Key().String()] = writable(entry.Value().Interface(), ancestors)
		}
		return object
	}
	list := make([]any, found.Len())
	for i := range list {
		list[i] = writable(found.Index(i).Interface(), ancestors)
	}
	return list
}

func encodedOrText(value any) any {
	encoded, err := marshal(value)
	if err != nil {
		return unwritable(value, err)
	}
	return json.RawMessage(encoded)
}
