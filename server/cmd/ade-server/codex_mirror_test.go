package main

import (
	"maps"
	"testing"
	"time"
)

func TestMirrorOnlySelectedAnswer(t *testing.T) {
	m := &codexMirror{out: make(chan map[string]string, 8)}
	receive := func(want map[string]string) {
		t.Helper()
		select {
		case got := <-m.out:
			if !maps.Equal(got, want) {
				t.Fatal("unexpected mirror event")
			}
		default:
			t.Fatal("missing mirror event")
		}
	}
	m.request([]byte(`{"id":1,"method":"thread/start","params":{}}`))
	m.request([]byte(`{"id":2,"method":"thread/start","params":{"threadSource":"thread_title"}}`))
	m.observe([]byte(`{"id":2,"result":{"thread":{"id":"other"}}}`))
	m.observe([]byte(`{"id":1,"result":{"thread":{"id":"main"}}}`))
	receive(map[string]string{"agent": "codex", "session": "main", "text": ""})
	observe := func(method, params string) {
		m.observe([]byte(`{"method":"` + method + `","params":{"threadId":"main","turnId":"t",` + params + `}}`))
	}
	observe("turn/started", `"turn":{"id":"t"}`)
	observe("item/started", `"item":{"type":"agentMessage","phase":"commentary","id":"skip"}`)
	observe("item/agentMessage/delta", `"itemId":"skip","delta":"progress"`)
	observe("item/started", `"item":{"type":"agentMessage","phase":"final_answer","id":"a"}`)
	m.observe([]byte(`{"method":"item/agentMessage/delta","params":{"threadId":"other","turnId":"t","itemId":"a","delta":"other"}}`))
	observe("item/agentMessage/delta", `"itemId":"a","delta":"hello"`)
	receive(map[string]string{"agent": "codex", "session": "main", "text": "hello", "previewID": "a"})
	observe("item/completed", `"item":{"type":"agentMessage","phase":"final_answer","id":"a","text":"finished"}`)
	observe("turn/completed", `"turn":{"id":"t","status":"interrupted"}`)
	receive(map[string]string{"agent": "codex", "session": "main", "text": "", "previewID": "a"})
	observe("item/agentMessage/delta", `"itemId":"a","delta":"late"`)
	if len(m.out) != 0 {
		t.Fatal("interrupted turn published")
	}
}

func TestMirrorFlushesBeforeGenerationResumes(t *testing.T) {
	m := &codexMirror{thread: "s", turn: "t", item: "a", out: make(chan map[string]string, 8)}
	m.mu.Lock()
	m.add("first")
	m.add(" and second")
	m.mu.Unlock()
	for _, want := range []string{"first", "first and second"} {
		select {
		case event := <-m.out:
			if event["text"] != want || event["previewID"] != "a" {
				t.Fatal("wrong partial answer")
			}
		case <-time.After(time.Second):
			t.Fatal("lost last chunk while model paused")
		}
	}
}
