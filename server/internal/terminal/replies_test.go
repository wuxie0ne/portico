package terminal

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestReplyBounds(t *testing.T) {
	for _, invalid := range []string{
		`{}`,
		`{"agent":"pi","session":"s","id":"final","previewID":"preview","text":"ambiguous"}`,
		`{"agent":"pi","session":"s","previewID":"preview","text":" "}`,
		`{"agent":"pi","session":"s","previewID":"preview","text":"` + strings.Repeat("x", 256<<10+1) + `"}`,
		`{"agent":"pi","session":"s","id":"abc"}`,
		`{"agent":"pi","session":"s","text":"missing id"}`,
		`{"agent":"sh","session":"s","id":"x","text":"unknown"}`,
		`{"agent":"codex","session":"s","id":"abc","text":"` + strings.Repeat("x", 256<<10+1) + `"}`,
	} {
		if _, ok := readReply(strings.NewReader(invalid)); ok {
			t.Fatal("accepted invalid reply")
		}
	}
	var store replyStore
	owner := recipient{"pi", 10, "1"}
	for n := range 40 {
		store.record("terminal", owner, replyEvent{Agent: "pi", Session: "s:branch", ID: fmt.Sprint(n), Text: strings.Repeat("x", 256<<10)})
	}
	s := store.sessions["terminal"]
	if len(s.entries) != 4 || s.size != 1<<20 {
		t.Fatal("reply buffer exceeded byte limit")
	}
	store.record("terminal", owner, replyEvent{Agent: "pi", Session: "s:other", ID: "", Text: ""})
	if next := store.sessions["terminal"]; next.key == s.key || len(next.entries) != 0 {
		t.Fatal("branch change reused previous session")
	}
	owner.started = "2"
	for n := range 20 {
		store.record("terminal", owner, replyEvent{Agent: "pi", Session: "s:other", ID: fmt.Sprint(n), Text: "short"})
	}
	store.record("terminal", owner, replyEvent{Agent: "pi", Session: "s:other", ID: "19", Text: "different"})
	entries := store.sessions["terminal"].entries
	if len(entries) != 16 || entries[14].Text != "short" || entries[15].Text != "different" || entries[14].ID == entries[15].ID {
		t.Fatal("reply count or immutable ID violated")
	}
}

func TestReplyPreview(t *testing.T) {
	var store replyStore
	owner := recipient{"pi", 10, "1"}
	event, ok := readReply(strings.NewReader(`{"agent":"pi","session":"s","previewID":"p","text":"# Draft"}`))
	if !ok || event.PreviewID != "p" {
		t.Fatal("missing preview")
	}
	store.record("a", owner, event)
	s := store.sessions["a"]
	first, version, changed := s.preview.ID, s.version, s.changed
	if uuid.Validate(first) != nil || uuid.Validate(version) != nil || len(s.entries) != 0 {
		t.Fatal("preview leaked into history")
	}
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if store.wait(ctx, t.Context(), "a", version) != context.Canceled {
		t.Fatal("cancelled reader did not stop")
	}
	store.record("b", owner, event)
	store.record("a", owner, event)
	if s.version != version {
		t.Fatal("unrelated write woke reader")
	}
	event.Text += " 世界"
	store.record("a", owner, event)
	select {
	case <-changed:
	default:
		t.Fatal("preview did not wake reader")
	}
	if s.version == version || s.preview.ID != first || s.preview.Text != event.Text || len(s.entries) != 0 {
		t.Fatal("preview update replaced identity or added a reply")
	}
	if store.wait(ctx, t.Context(), "a", version) != nil {
		t.Fatal("waited on stale version")
	}
	aborted, ok := readReply(strings.NewReader(`{"agent":"pi","session":"s","previewID":"p","text":""}`))
	if !ok {
		t.Fatal("could not clear preview")
	}
	store.record("a", owner, aborted)
	if s.preview.ID != "" || len(s.entries) != 0 {
		t.Fatal("cancelled preview persisted")
	}
	event.PreviewID = "new"
	store.record("a", owner, event)
	store.record("a", owner, aborted)
	if s.preview.ID == "" || s.preview.ID == first {
		t.Fatal("stale cancellation lost preview")
	}
	store.record("a", owner, replyEvent{Agent: "pi", Session: "s", ID: "final", Text: "Done"})
	if len(s.entries) != 1 || s.entries[0].Text != "Done" || s.preview.ID != "" {
		t.Fatal("final did not replace preview")
	}
}

func sendTestReply(socket, text string) bool {
	c, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		return false
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	if json.NewEncoder(c).Encode(replyEvent{Agent: "codex", Session: "private-session", ID: text, Text: "# " + text}) != nil {
		return false
	}
	line, _ := bufio.NewReader(c).ReadString('\n')
	return line == "ok\n"
}

// A synthetic Codex in a disposable PTY starts a separate hook child.
func TestReplyAdapter(t *testing.T) {
	if filepath.Base(os.Args[0]) != "codex" {
		return
	}
	if os.Getenv("IS_REPLY_HOOK") == "1" {
		for _, id := range []string{"one", "one", "two"} {
			if !sendTestReply("replies.sock", id) {
				t.Fatal("reply rejected")
			}
		}
		return
	}
	child := exec.Command(os.Args[0], "-test.run=^TestReplyAdapter$")
	child.Env = append(os.Environ(), "IS_REPLY_HOOK=1")
	err := child.Run()
	if err != nil {
		os.WriteFile("failed", nil, 0600)
	}
	time.Sleep(15 * time.Second)
}

func TestTerminalReplies(t *testing.T) {
	f := start(t)
	socket := filepath.Join(f.dir, "replies.sock")
	attach := func() {
		l, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
		if err != nil {
			t.Fatal(err)
		}
		f.s.ListenReplies(l)
	}
	attach()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(exe, filepath.Join(f.dir, "codex")); err != nil {
		t.Fatal(err)
	}
	launch := func(argv ...string) string {
		return "/" + str(f.request("", object{"action": "create", "key": uuid.NewString(), "cwd": f.dir, "argv": argv}, 200)["id"]) + "/replies"
	}
	other := launch("/bin/cat")
	target := launch("./codex", "-test.run=^TestReplyAdapter$")
	second := launch("./codex", "-test.run=^TestReplyAdapter$")
	var data object
	var rows []any
	for {
		data = f.request(target, nil, 200)
		rows = data["replies"].([]any)
		if len(rows) == 2 && len(f.request(second, nil, 200)["replies"].([]any)) == 2 {
			break
		}
		if _, err := os.Stat(filepath.Join(f.dir, "failed")); err == nil || f.ctx.Err() != nil {
			t.Fatal("disposable adapter failed")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if data["agent"] != "codex" || uuid.Validate(str(data["session"])) != nil || rows[0].(object)["text"] != "# one" {
		t.Fatal("unexpected reply metadata")
	}
	after := str(rows[0].(object)["id"])
	if uuid.Validate(after) != nil || len(f.request(target+"?after="+after, nil, 200)["replies"].([]any)) != 1 {
		t.Fatal("unusable incremental cursor")
	}
	if sendTestReply(socket, "outside") || len(f.request(other, nil, 200)["replies"].([]any)) != 0 {
		t.Fatal("reply not isolated to the originating peer")
	}
	version := str(data["version"])
	if uuid.Validate(version) != nil {
		t.Fatal("missing version")
	}
	f.request(target+"?wait=1&version=wrong", nil, 400)
	id := strings.Split(target, "/")[1]
	f.s.replies.mu.Lock()
	owner := f.s.replies.sessions[id].owner
	f.s.replies.mu.Unlock()
	go func() {
		time.Sleep(50 * time.Millisecond)
		f.s.replies.record(id, owner, replyEvent{Agent: "codex", Session: "private-session", PreviewID: "private-preview", Text: "# Draft"})
	}()
	begin := time.Now()
	next := f.request(target+"?after="+str(rows[1].(object)["id"])+"&wait=1&version="+version, nil, 200)
	draft, _ := next["preview"].(object)
	if time.Since(begin) > 2*time.Second || next["version"] == version || draft["text"] != "# Draft" || uuid.Validate(str(draft["id"])) != nil || len(next["replies"].([]any)) != 0 {
		t.Fatal("preview did not reach the waiting reader")
	}
	t.Run("simultaneous readers", func(t *testing.T) {
		for _, path := range []string{target, second, target, second} {
			t.Run("reader", func(t *testing.T) {
				t.Parallel()
				view := *f
				view.t = t
				batch := view.request(path, nil, 200)
				if (batch["session"] == data["session"]) != (path == target) {
					t.Fatal("two processes sharing an upstream session also shared a cursor")
				}
			})
		}
	})
	f.restart()
	f.request(target, nil, 503)
	attach()
	if f.request(target, nil, 200)["session"] != "" {
		t.Fatal("recovered transient reply after restart")
	}
}
