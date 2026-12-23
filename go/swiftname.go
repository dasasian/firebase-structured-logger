package fsl

import (
	"regexp"
	"strings"
)

var (
	plainName              = regexp.MustCompile(`^[\p{L}_][\p{L}\p{M}\p{N}_]*$`)
	mangledName            = regexp.MustCompile(`^_?\$[sS]`)
	objectiveCMethod       = regexp.MustCompile(`^(?:__\d+)?[-+]\[[^\] ]+ ([A-Za-z_]\w*)`)
	blockInC               = regexp.MustCompile(`^__([A-Za-z_]\w*?)_block_invoke`)
	copyNumberOfTheBuilder = regexp.MustCompile(`(?:(?:\.(?:cold|resume|destroy|cleanup|llvm))?\.\d+)+$`)
	wrapperOfAName         = regexp.MustCompile(`^(?:\(\d+\) (?:await|suspend) resume partial function for |partial apply(?: forwarder)? for |async function pointer to |specialized |merged |dynamic |distributed |@objc |@nonobjc |static )`)
	protocolWitness        = regexp.MustCompile(`^protocol witness for (.*) in conformance .*$`)
	heldByAnother          = regexp.MustCompile(`^(?:implicit closure|closure|\$defer)[ (]`)
	madeForAnother         = regexp.MustCompile(`^(?:default argument \d+ of|variable initialization expression of|property wrapper backing initializer of|one-time initialization function for) `)
	accessorOfAProperty    = regexp.MustCompile(`^(?:getter|setter|modify|read|willset|didset|unsafeAddressor|unsafeMutableAddressor|materializeForSet)$`)
	numberOfADeclaration   = regexp.MustCompile(` #\d+( |$)`)
)

func splitAtOutermostIn(name string) (before, after string, found bool) {
	depth := 0
	for i := 0; i < len(name); i++ {
		switch c := name[i]; {
		case c == '(' || c == '<':
			depth++
		case c == ')' || c == '>' && (i == 0 || name[i-1] != '-'):
			depth--
		case depth == 0 && strings.HasPrefix(name[i:], " in "):
			return name[:i], name[i+4:], true
		}
	}
	return "", "", false
}

func withoutGenerics(name string) string {
	depth := 0
	var kept strings.Builder
	for i := 0; i < len(name); i++ {
		switch c := name[i]; {
		case c == '<':
			depth++
		case c == '>' && (i == 0 || name[i-1] != '-'):
			depth--
		case depth == 0:
			kept.WriteByte(c)
		}
	}
	return kept.String()
}

func declarationNamedIn(name string) string {
	for {
		before := name
		name = wrapperOfAName.ReplaceAllString(name, "")
		name = protocolWitness.ReplaceAllString(name, "$1")
		name = madeForAnother.ReplaceAllString(name, "")
		if first, rest, found := splitAtOutermostIn(name); found {
			if name = first; heldByAnother.MatchString(first) {
				name = rest
			}
		}
		if name == before {
			return name
		}
	}
}

// swiftFunctionName is the bare name of the function a demangled Swift or Objective-C name
// belongs to, as #function gives it: without type, argument labels, generics and accessor, and
// for a closure or a defer the function that holds it. It is empty where that is no plain name,
// as for an operator, and for a name that the upload step cut, which ends with "…".
func swiftFunctionName(shown string) string {
	if mangledName.MatchString(shown) || strings.HasSuffix(shown, "…") {
		return ""
	}
	for _, objectiveC := range []*regexp.Regexp{objectiveCMethod, blockInC} {
		if found := objectiveC.FindStringSubmatch(shown); found != nil {
			return found[1]
		}
	}
	declaration := declarationNamedIn(copyNumberOfTheBuilder.ReplaceAllString(shown, ""))
	if number := numberOfADeclaration.FindStringSubmatchIndex(declaration); number != nil {
		declaration = declaration[:number[0]] + declaration[number[2]:]
	}
	before, _, _ := strings.Cut(withoutGenerics(declaration), "(")
	segments := strings.Split(strings.TrimSpace(before), ".")
	if len(segments) > 1 && accessorOfAProperty.MatchString(segments[len(segments)-1]) {
		segments = segments[:len(segments)-1]
	}
	bare := strings.TrimPrefix(segments[len(segments)-1], "$")
	switch bare {
	case "__allocating_init":
		bare = "init"
	case "__deallocating_deinit":
		bare = "deinit"
	}
	if !plainName.MatchString(bare) {
		return ""
	}
	return bare
}
