package main

import (
	"maps"
	"strings"
	"testing"
)

func TestCodexEvent(t *testing.T) {
	event := func(body string) map[string]string { return codexEvent(strings.NewReader(body)) }
	session := `"session_id":"test","cwd":"/private","transcript_path":"private.jsonl","prompt":"private"`
	start := event(`{"hook_event_name":"SessionStart",` + session + `}`)
	if !maps.Equal(start, map[string]string{"agent": "codex", "session": "test"}) {
		t.Fatal("unexpected startup fields")
	}
	stop := `{"hook_event_name":"Stop",` + session + `,"turn_id":"t","last_assistant_message":`
	body := event(stop + `"# Heading\n\ntext\n"}`)
	want := map[string]string{"agent": "codex", "session": "test", "id": "t", "text": "# Heading\n\ntext\n"}
	if !maps.Equal(body, want) {
		t.Fatal("reply changed or included unrelated hook data")
	}
	for _, invalid := range []string{
		`{"hook_event_name":"Interrupt",` + session + `}`,
		`{"hook_event_name":"Stop",` + session + `,"last_assistant_message":"missing turn"}`,
		stop + `null}`, stop + `"  "}`, stop + `"partial`,
		stop + `"` + strings.Repeat("x", (256<<10)+1) + `"}`,
	} {
		if event(invalid) != nil {
			t.Fatal("invalid event reached the reader")
		}
	}
}
