package main

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"ade/server/internal/host"
	"ade/server/internal/state"
)

//go:embed pi-reader.ts
var piReader []byte

// Keep the terminal's process group and normal CLI arguments. Only this
// invocation loads the adapter. Neither program's settings are rewritten.
func readWith(c host.Config, args []string) error {
	if len(args) == 0 || (args[0] != "codex" && args[0] != "pi") {
		return errors.New("usage: ade-server read-with [--config path] codex|pi [arguments...]")
	}
	name := args[0]
	path, err := exec.LookPath(name)
	if err != nil {
		return err
	}
	if err := host.Private(c.State, true); err != nil {
		return err
	}
	socket := c.SocketPath("replies")
	if info, err := os.Lstat(socket); err != nil || info.Mode()&os.ModeSocket == 0 {
		return errors.New("reply socket unavailable, check the running execution host and --config")
	}
	argv := []string{name}
	switch name {
	case "pi":
		file := filepath.Join(c.State, "pi-reader.ts")
		if err := state.Write(file, piReader, 0600); err != nil {
			return err
		}
		argv = append(argv, "-e", file)
	case "codex":
		if len(args) > 1 && args[1] == "--stream" {
			return launchCodexStream(path, socket, args[2:])
		}
		exe, err := os.Executable()
		if err != nil {
			return err
		}
		argv = append(argv, codexHooks(exe)...)
		fmt.Fprintln(os.Stderr, "Portico: review the SessionStart and Stop hooks at startup or in /hooks.")
	}
	if err := os.Setenv("PORTICO_REPLIES_SOCKET", socket); err != nil {
		return err
	}
	return syscall.Exec(path, append(argv, args[1:]...), os.Environ())
}

func codexHooks(exe string) []string {
	// Codex parses a TOML value, then passes the command to a shell. The
	// hook reads the payload on stdin so no prompt or reply enters argv.
	command := "'" + strings.ReplaceAll(exe, "'", "'\"'\"'") + "' codex-reply"
	value := `=[{hooks=[{type="command",command=` + strconv.Quote(command) + `,statusMessage="Portico reader",timeout=3}]}]`
	return []string{"-c", "hooks.SessionStart" + value, "-c", "hooks.Stop" + value}
}

func codexEvent(input io.Reader) map[string]string {
	var e struct {
		Event   string `json:"hook_event_name"`
		Session string `json:"session_id"`
		Turn    string `json:"turn_id"`
		Text    string `json:"last_assistant_message"`
	}
	if json.NewDecoder(io.LimitReader(input, 1<<20)).Decode(&e) != nil || e.Session == "" {
		return nil
	}
	payload := map[string]string{"agent": "codex", "session": e.Session}
	switch e.Event {
	case "SessionStart":
	case "Stop":
		if e.Turn == "" || len(e.Text) > 256<<10 || strings.TrimSpace(e.Text) == "" {
			return nil
		}
		payload["id"], payload["text"] = e.Turn, e.Text
	default:
		return nil
	}
	return payload
}

func codexReply(input io.Reader, socket string) {
	if socket == "" {
		return
	}
	payload := codexEvent(input)
	if payload == nil {
		return
	}
	sendReply(socket, payload)
}

func sendReply(socket string, payload map[string]string) {
	// The host checks our foreground ancestry while the hook is alive.
	conn, err := net.DialTimeout("unix", socket, 250*time.Millisecond)
	if err != nil {
		return
	}
	defer conn.Close()
	conn.SetDeadline(time.Now().Add(time.Second))
	enc := json.NewEncoder(conn)
	enc.SetEscapeHTML(false)
	if enc.Encode(payload) == nil {
		io.CopyN(io.Discard, conn, 3)
	}
}
