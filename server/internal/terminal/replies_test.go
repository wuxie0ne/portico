package terminal

import (
	"bufio"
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
		store.record("terminal", owner, replyEvent{"pi", "s:branch", fmt.Sprint(n), strings.Repeat("x", 256<<10)})
	}
	s := store.sessions["terminal"]
	if len(s.entries) != 4 || s.size != 1<<20 {
		t.Fatal("reply buffer exceeded byte limit")
	}
	store.record("terminal", owner, replyEvent{"pi", "s:other", "", ""})
	if next := store.sessions["terminal"]; next.key == s.key || len(next.entries) != 0 {
		t.Fatal("branch change reused previous session")
	}
	owner.started = "2"
	for n := range 20 {
		store.record("terminal", owner, replyEvent{"pi", "s:other", fmt.Sprint(n), "short"})
	}
	store.record("terminal", owner, replyEvent{"pi", "s:other", "19", "different"})
	entries := store.sessions["terminal"].entries
	if len(entries) != 16 || entries[14].Text != "short" || entries[15].Text != "different" || entries[14].ID == entries[15].ID {
		t.Fatal("reply count or immutable ID violated")
	}
}

func sendTestReply(socket, text string) bool {
	c, err := net.DialTimeout("unix", socket, time.Second)
	if err != nil {
		return false
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(2 * time.Second))
	if json.NewEncoder(c).Encode(replyEvent{"codex", "private-session", text, "# " + text}) != nil {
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
