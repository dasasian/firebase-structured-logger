package fsl

import (
	"container/list"
	"sync"
)

const (
	answersRemembered = 5000
	longestKeyKept    = 1024
)

type rememberedAnswer struct {
	key    string
	answer any
}

// answerStore keeps the answers to the last lines of stacks that a source map was read for, web
// and iOS together, the least recently used going first. A line that no map could answer is
// never kept.
type answerStore struct {
	mu     sync.Mutex
	recent *list.List
	stored map[string]*list.Element
}

func newAnswerStore() *answerStore {
	return &answerStore{recent: list.New(), stored: map[string]*list.Element{}}
}

// answerKey is the key of one line: everything its answer depends on. It is empty when the
// parts, some of which a sender chose, are too long to keep.
func answerKey(parts ...any) string {
	length := 0
	for _, part := range parts {
		if text, isText := part.(string); isText {
			length += len(text)
		}
	}
	if length > longestKeyKept {
		return ""
	}
	return string(encodeJSON(parts))
}

func (s *answerStore) find(key string) (any, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	element, there := s.stored[key]
	if !there {
		return nil, false
	}
	s.recent.MoveToFront(element)
	return element.Value.(*rememberedAnswer).answer, true
}

// remember keeps the answer. Its strings must not be slices of a map's text, which would be
// kept with them.
func (s *answerStore) remember(key string, answer any) {
	if key == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if element, there := s.stored[key]; there {
		element.Value.(*rememberedAnswer).answer = answer
		s.recent.MoveToFront(element)
		return
	}
	s.stored[key] = s.recent.PushFront(&rememberedAnswer{key, answer})
	if s.recent.Len() > answersRemembered {
		oldest := s.recent.Remove(s.recent.Back()).(*rememberedAnswer)
		delete(s.stored, oldest.key)
	}
}
