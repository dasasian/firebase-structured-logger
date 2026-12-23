package fsl

import (
	"regexp"
	"strings"
)

var (
	absoluteURLStart = regexp.MustCompile(`^[\w+.-]+://`)
	urlParts         = regexp.MustCompile(`^([\w+.-]+:)//([^@/#?]*@)?([^:/#?]*)(:\d+)?(/[^#?]*)?(\?[^#]*)?(#.*)?`)
	fileURLParts     = regexp.MustCompile(`(?i)^file:(?://([^/#?]*))?(/?[^#?]*)(\?[^#]*)?(#.*)?`)
	driveLetter      = regexp.MustCompile(`(?i)^[a-z]:`)
)

type uriKind int

const (
	relativeURI uriKind = iota
	absolutePathURI
	schemeRelativeURI
	absoluteURI
)

// normalizedSource is what Node's library makes of a source's name in a map, resolved against
// no address of the map, by the rules of @jridgewell/resolve-uri.
func normalizedSource(input string) string {
	if input == "" {
		return ""
	}
	kind := relativeURI
	var origin, uriPath, query string
	split := func(address string) []string {
		parts := urlParts.FindStringSubmatch(address)
		if parts == nil {
			return make([]string, 8)
		}
		uriPath, query = parts[5], parts[6]+parts[7]
		return parts
	}
	switch {
	case strings.HasPrefix(input, "//"):
		kind = schemeRelativeURI
		parts := split("http:" + input)
		origin = "//" + parts[2] + parts[3] + parts[4]
	case strings.HasPrefix(input, "/"):
		kind = absolutePathURI
		split("http://foo.com" + input)
	case strings.HasPrefix(input, "file:"):
		kind = absoluteURI
		parts := fileURLParts.FindStringSubmatch(input)
		host := parts[1]
		uriPath, query = parts[2], parts[3]+parts[4]
		if driveLetter.MatchString(host) {
			host, uriPath = "", host+uriPath
		}
		if !strings.HasPrefix(uriPath, "/") {
			uriPath = "/" + uriPath
		}
		origin = "file://" + host
	case absoluteURLStart.MatchString(input):
		kind = absoluteURI
		parts := split(input)
		origin = parts[1] + "//" + parts[2] + parts[3] + parts[4]
	default:
		split("http://foo.com/" + input)
	}
	if uriPath == "" {
		uriPath = "/"
	}
	isQueryOrHash := kind == relativeURI && (input[0] == '?' || input[0] == '#')
	normalized := normalizedPath(uriPath, kind == relativeURI)
	switch {
	case isQueryOrHash:
		return query
	case kind == relativeURI:
		relative := normalized[1:]
		if relative == "" {
			if query == "" {
				return "."
			}
			return query
		}
		startsAsRelative := func(text string) bool { return strings.ContainsRune(".?#", rune(text[0])) }
		if startsAsRelative(input) && !startsAsRelative(relative) {
			return "./" + relative + query
		}
		return relative + query
	}
	return origin + normalized + query
}

func normalizedPath(uriPath string, keepsExtraParents bool) string {
	pieces := strings.Split(uriPath, "/")
	var kept []string
	folders, addSlash := 0, false
	for _, piece := range pieces[1:] {
		switch piece {
		case "":
			addSlash = true
		case ".":
			addSlash = false
		case "..":
			addSlash = false
			if folders > 0 {
				addSlash = true
				folders--
				kept = kept[:len(kept)-1]
			} else if keepsExtraParents {
				kept = append(kept, piece)
			}
		default:
			addSlash = false
			kept = append(kept, piece)
			folders++
		}
	}
	joined := ""
	if len(kept) > 0 {
		joined = "/" + strings.Join(kept, "/")
	}
	if joined == "" || addSlash && !strings.HasSuffix(joined, "/..") {
		joined += "/"
	}
	return joined
}
