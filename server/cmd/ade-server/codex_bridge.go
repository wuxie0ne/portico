package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/coder/websocket"
	"golang.org/x/sys/unix"
)

// Keep the TUI as the terminal's foreground group leader. A child owns a
// single-use socket and a dedicated app-server, with no shared daemon.
func launchCodexStream(path, socket string, args []string) error {
	argv := []string{"codex", "--remote", ""}
options:
	for i, arg := range args {
		switch arg {
		case "--no-daemon": // Already implicit, incompatible with --remote.
		case "--":
			argv = append(argv, args[i:]...)
			break options
		case "--no-alt-screen", "--last", "--all":
			argv = append(argv, arg)
		default:
			// Remote mode may silently ignore local configuration overrides.
			if strings.HasPrefix(arg, "-") {
				return errors.New("streaming supports Codex defaults, --no-alt-screen and resume/fork only; use read-with without --stream for other settings")
			}
			argv = append(argv, arg)
		}
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	bridge := exec.Command(exe, "codex-bridge")
	bridge.Env = append(os.Environ(), "PORTICO_REPLIES_SOCKET="+socket)
	pipe, err := bridge.StdoutPipe()
	if err != nil {
		return err
	}
	if err := bridge.Start(); err != nil {
		return err
	}
	defer func() {
		pipe.Close()
		bridge.Process.Kill()
		bridge.Wait()
	}()
	endpoint, err := bufio.NewReader(pipe).ReadString('\n')
	if err != nil {
		return errors.New("could not start private Codex stream")
	}
	argv[2] = strings.TrimSpace(endpoint)
	return syscall.Exec(path, argv, os.Environ())
}

// npm launchers can start the native TUI as a child. Restrict access to
// this user's process group even inside the private socket directory.
func codexPeer(conn net.Conn) bool {
	raw, err := conn.(*net.UnixConn).SyscallConn()
	if err != nil {
		return false
	}
	var allowed bool
	err = raw.Control(func(fd uintptr) {
		cred, err := unix.GetsockoptUcred(int(fd), unix.SOL_SOCKET, unix.SO_PEERCRED)
		if err == nil && int(cred.Uid) == os.Getuid() {
			group, err := unix.Getpgid(int(cred.Pid))
			allowed = err == nil && group == unix.Getpgrp()
		}
	})
	return err == nil && allowed
}

func codexBridge() error {
	socket := os.Getenv("PORTICO_REPLIES_SOCKET")
	if socket == "" {
		return errors.New("missing reply socket")
	}
	ws, err := connectCodex()
	if err != nil {
		return err
	}
	defer ws.CloseNow()
	return relayCodex(ws, socket)
}

func connectCodex() (*websocket.Conn, error) {
	parent := os.Getppid()
	dir, err := os.MkdirTemp("/tmp", "portico-reader-")
	if err != nil {
		return nil, err
	}
	defer os.Remove(dir)
	path := filepath.Join(dir, "rpc")
	l, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	defer l.Close()
	connected := make(chan *websocket.Conn)
	stop := make(chan struct{})
	defer close(stop)
	server := http.Server{
		ConnState: func(c net.Conn, state http.ConnState) {
			if state == http.StateNew && !codexPeer(c) {
				c.Close()
			}
		},
		ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/rpc" || r.Header.Get("Origin") != "" {
				http.Error(w, "invalid endpoint", http.StatusForbidden)
				return
			}
			ws, err := websocket.Accept(w, r, nil)
			if err != nil {
				return
			}
			select {
			case connected <- ws:
			case <-stop:
				ws.CloseNow()
			}
		}),
	}
	defer server.Close()
	go server.Serve(l)
	fmt.Println("unix://" + path)
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	deadline := time.After(30 * time.Second)
	for {
		select {
		case ws := <-connected:
			return ws, nil
		case <-ticker.C:
			if os.Getppid() != parent {
				return nil, errors.New("Codex exited before connecting")
			}
		case <-deadline:
			return nil, errors.New("no Codex client")
		}
	}
}

func relayCodex(ws *websocket.Conn, socket string) error {
	cmd := exec.Command("codex", "app-server", "--stdio")
	cmd.Env = append(os.Environ(), "PORTICO_REPLIES_SOCKET=")
	in, err := cmd.StdinPipe()
	if err != nil {
		return err
	}
	out, err := cmd.StdoutPipe()
	if err != nil {
		in.Close()
		return err
	}
	if err := cmd.Start(); err != nil {
		return err
	}
	mirror := newCodexMirror(socket)
	defer mirror.close()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	// Match the app-server's line-delimited JSON transport. Never interpret
	// user data as multiple requests or forward diagnostics into the TUI.
	const maxMessage = 64 << 20
	ws.SetReadLimit(maxMessage)
	var pumps sync.WaitGroup
	pumps.Go(func() {
		defer cancel()
		for {
			kind, data, err := ws.Read(ctx)
			if err != nil || kind != websocket.MessageText {
				return
			}
			var line bytes.Buffer
			if json.Compact(&line, data) != nil {
				return
			}
			mirror.request(data)
			line.WriteByte('\n')
			if _, err := in.Write(line.Bytes()); err != nil {
				return
			}
		}
	})
	pumps.Go(func() {
		defer cancel()
		scan := bufio.NewScanner(out)
		scan.Buffer(nil, maxMessage)
		for scan.Scan() {
			data := scan.Bytes()
			mirror.observe(data)
			if ws.Write(ctx, websocket.MessageText, data) != nil {
				return
			}
		}
	})
	<-ctx.Done()
	in.Close()
	out.Close()
	timer := time.AfterFunc(3*time.Second, func() { cmd.Process.Kill() })
	defer timer.Stop()
	pumps.Wait()
	return cmd.Wait()
}
