package fsl

import (
	"sync"
	"time"
)

var saveWaitLimit = 10 * time.Second

type saveList struct {
	mu      sync.Mutex
	pending []<-chan struct{}
}

// start runs save on its own, so that nothing that happens to the request can stop it.
func (l *saveList) start(save func()) {
	done := make(chan struct{})
	if l != nil {
		l.mu.Lock()
		l.pending = append(l.pending, done)
		l.mu.Unlock()
	}
	go func() {
		defer close(done)
		defer neverBringTheServerDown()
		save()
	}()
}

func (l *saveList) wait() {
	l.mu.Lock()
	pending := l.pending
	l.pending = nil
	l.mu.Unlock()
	if len(pending) == 0 || currentSettings().Attachments.AnswerBeforeSaved {
		return
	}
	limit := time.NewTimer(saveWaitLimit)
	defer limit.Stop()
	for _, done := range pending {
		select {
		case <-done:
		case <-limit.C:
			notice("A file was not saved in %s; the request no longer waits for it.", saveWaitLimit)
			return
		}
	}
}
