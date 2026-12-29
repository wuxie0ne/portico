package terminal

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"os"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	"golang.org/x/sys/unix"
)

// Adapter messages never supply terminal IDs, paths, commands or recipients.
// Only the host can associate a local process with a registered live PTY.
type replyEvent struct {
	Agent, Session, ID, Text string
	PreviewID                string `json:"previewID,omitempty"`
}

func readReply(r io.Reader) (replyEvent, bool) {
	var event replyEvent
	scan := bufio.NewScanner(r)
	scan.Buffer(nil, 512<<10+1)
	if !scan.Scan() || !utf8.Valid(scan.Bytes()) || json.Unmarshal(scan.Bytes(), &event) != nil {
		return event, false
	}
	if (event.Agent != "codex" && event.Agent != "pi") || event.Session == "" ||
		len(event.Session) > 256 || !printable(event.Session) || len(event.Text) > 256<<10 {
		return event, false
	}
	// A separate preview ID makes an old host reject partial text as missing a final ID.
	if event.PreviewID != "" {
		return event, event.ID == "" && len(event.PreviewID) <= 256 && printable(event.PreviewID) &&
			(event.Text == "" || strings.TrimSpace(event.Text) != "")
	}
	return event, event.ID == "" && event.Text == "" ||
		event.ID != "" && len(event.ID) <= 256 && printable(event.ID) && strings.TrimSpace(event.Text) != ""
}

// A Pi extension runs inside the foreground program. A Codex hook can
// run several children down the tree, possibly in its own process group.
func replyPeer(c *net.UnixConn) int {
	raw, err := c.SyscallConn()
	if err != nil {
		return 0
	}
	var pid int
	err = raw.Control(func(fd uintptr) {
		cred, err := unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
		if err == nil && int(cred.Uid) == os.Getuid() {
			pid = int(cred.Pid)
		}
	})
	if err != nil {
		return 0
	}
	return pid
}

func replyProcess(row record, pid int) (recipient, bool) {
	// The core refreshes foreground names asynchronously. Consult the live tty
	// process group even if a newly started hook arrived before that refresh.
	fg, ok := ttyForeground(row, pid)
	if row.State != "live" || !ok {
		return recipient{}, false
	}
	app := application(pid, fg.name)
	// pnpm starts Node with the entry point's real path, not "pi".
	if app == "" && (fg.name == "node" || fg.name == "nodejs" || fg.name == "MainThread" || fg.name == "node-MainThread") {
		args, _ := os.ReadFile(procPath(pid, "cmdline"))
		argv := bytes.SplitN(args, []byte{0}, 3)
		if len(argv) >= 2 {
			switch path := string(argv[1]); {
			case strings.HasSuffix(path, "/pi-coding-agent/dist/bundle/cli.js"), strings.HasSuffix(path, "/pi-coding-agent/dist/cli.js"):
				app = "pi"
			case strings.HasSuffix(path, "/codex/bin/codex.js"):
				app = "codex"
			}
		}
	}
	return recipient{app, pid, fg.started}, app == "codex" || app == "pi"
}

func (s *Service) registerReply(ctx context.Context, peer int, event replyEvent) bool {
	c, err := dial(ctx, s.socket)
	if err != nil {
		return false
	}
	defer c.Close()
	l, err := s.list(ctx, c)
	if err != nil {
		return false
	}
	for depth := 0; depth < 12 && peer > 1; depth++ {
		p, ok := processInfo(peer)
		if !ok {
			return false
		}
		if p.group == peer && p.tty != "0" {
			for id, row := range l.byID {
				owner, ok := replyProcess(row, peer)
				if ok && owner.app == event.Agent && owner.started == p.started {
					return s.replies.record(id, owner, event)
				}
			}
			return false
		}
		peer = p.parent
	}
	return false
}

// ListenReplies receives one newline-delimited event per local connection.
// Acknowledging after the foreground check keeps short-lived hook peers alive.
func (s *Service) ListenReplies(l *net.UnixListener) {
	s.replies.listener = l
	go func() {
		slots := make(chan struct{}, 8)
		for {
			c, err := l.AcceptUnix()
			if err != nil {
				return
			}
			select {
			case slots <- struct{}{}:
			default:
				c.Close()
				continue
			}
			go func() {
				defer func() { <-slots }()
				defer c.Close()
				ctx, cancel := context.WithTimeout(s.lifetime, 2*time.Second)
				defer cancel()
				deadline, _ := ctx.Deadline()
				c.SetDeadline(deadline)
				peer := replyPeer(c)
				if event, ok := readReply(c); ok && peer > 1 && s.registerReply(ctx, peer, event) {
					io.WriteString(c, "ok\n")
				}
			}()
		}
	}()
}

// Keep one replaceable preview outside the ring of immutable replies.
// Only opaque identifiers and Markdown leave this host.
type reply struct {
	ID     string `json:"id"`
	Text   string `json:"text"`
	source string
}
type replySession struct {
	owner                recipient
	source, key, version string
	changed              chan struct{}
	preview              reply
	entries              []reply
	size                 int
	updated              time.Time
}
type replyStore struct {
	listener *net.UnixListener
	mu       sync.Mutex
	sessions map[string]*replySession
}

func (s *replySession) notify() {
	if s.changed != nil {
		close(s.changed)
	}
	s.changed = make(chan struct{})
	s.version = uuid.NewString()
}

// Wait before opening the core connection. The normal read then rechecks
// terminal membership and foreground ownership, even on timeout.
func (store *replyStore) wait(ctx, lifetime context.Context, terminal, version string) error {
	store.mu.Lock()
	s := store.sessions[terminal]
	if s == nil || s.version != version {
		store.mu.Unlock()
		return nil
	}
	changed := s.changed
	store.mu.Unlock()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-lifetime.Done():
		return lifetime.Err()
	case <-changed:
	case <-time.After(4 * time.Second):
	}
	return nil
}

func (store *replyStore) record(terminal string, owner recipient, event replyEvent) bool {
	store.mu.Lock()
	defer store.mu.Unlock()
	if store.sessions == nil {
		store.sessions = make(map[string]*replySession)
	}
	s := store.sessions[terminal]
	if s == nil || s.owner != owner || s.source != event.Session {
		if event.PreviewID != "" && event.Text == "" {
			return true // An old cancellation cannot replace the current session.
		}
		if s != nil {
			close(s.changed)
		} else if len(store.sessions) >= 32 {
			oldest := ""
			for id, item := range store.sessions {
				if oldest == "" || item.updated.Before(store.sessions[oldest].updated) {
					oldest = id
				}
			}
			close(store.sessions[oldest].changed)
			delete(store.sessions, oldest)
		}
		s = &replySession{owner: owner, source: event.Session, key: uuid.NewString()}
		store.sessions[terminal] = s
	}
	s.updated = time.Now()
	if s.apply(event) || s.changed == nil {
		s.notify()
	}
	return true
}

// apply reports whether readers need a new version.
func (s *replySession) apply(event replyEvent) bool {
	if id := event.PreviewID; id != "" {
		if event.Text == "" {
			if s.preview.source != id {
				return false
			}
			s.preview = reply{}
		} else {
			if s.preview.source != id {
				s.preview = reply{ID: uuid.NewString(), source: id}
			} else if s.preview.Text == event.Text {
				return false
			}
			s.preview.Text = event.Text
		}
		return true
	}
	if event.ID == "" {
		return false
	}
	cleared := s.preview.ID != ""
	s.preview = reply{}
	// A Stop hook may continue the same turn and publish revised text.
	for _, e := range s.entries {
		if e.source == event.ID && e.Text == event.Text {
			return cleared
		}
	}
	s.entries = append(s.entries, reply{uuid.NewString(), event.Text, event.ID})
	s.size += len(event.Text)
	for len(s.entries) > 16 || s.size > 1<<20 {
		s.size -= len(s.entries[0].Text)
		s.entries = slices.Delete(s.entries, 0, 1)
	}
	return true
}

func (store *replyStore) read(row record, after string) object {
	store.mu.Lock()
	defer store.mu.Unlock()
	s := store.sessions[row.id()]
	if s != nil {
		if owner, ok := replyProcess(row, s.owner.pid); ok && owner == s.owner {
			entries := s.entries
			for i, e := range entries {
				if e.ID == after {
					entries = entries[i+1:]
					break
				}
			}
			batch := object{"agent": owner.app, "session": s.key, "version": s.version, "replies": append([]reply{}, entries...)}
			if s.preview.ID != "" {
				batch["preview"] = s.preview
			}
			return batch
		}
	}
	return object{"agent": "", "session": "", "replies": []reply{}}
}
