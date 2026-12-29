package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"ade/server/internal/deploy"
	"ade/server/internal/host"
	"ade/server/internal/state"
)

func TestEnableAgent(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	for _, binary := range []string{"codex-acp", "pi-acp", "pi"} {
		if err := os.WriteFile(filepath.Join(home, binary), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	c, err := host.Load("")
	if err != nil {
		t.Fatal(err)
	}
	c.Socket = filepath.Join(home, "unused.sock")
	if err := os.MkdirAll(c.State, 0700); err != nil {
		t.Fatal(err)
	}
	remoteToken := strings.Repeat("z", 43)
	hash := sha256.Sum256([]byte(remoteToken))
	if err := state.JSON(filepath.Join(c.State, "gateways.json"), []string{fmt.Sprintf("%x", hash)}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	ready, done := make(chan struct{}), make(chan error, 1)
	go func() {
		done <- host.Run(ctx, c, true, func(m *http.ServeMux, cfg host.Config) (func(), error) {
			closeServices, err := register(m, cfg)
			if err == nil {
				close(ready)
			}
			return closeServices, err
		})
	}()
	select {
	case <-ready:
	case err := <-done:
		t.Fatal(err)
	case <-time.After(5 * time.Second):
		t.Fatal("startup")
	}
	defer func() {
		cancel()
		if err := <-done; err != nil {
			t.Error(err)
		}
	}()
	check := func(expected ...string) {
		t.Helper()
		var reply struct{ Profiles []string }
		if err := deploy.Request(c, false, "agents", nil, &reply); err != nil || !slices.Equal(expected, reply.Profiles) {
			t.Fatalf("expected %v, got %v, err %v", expected, reply.Profiles, err)
		}
	}
	check()
	for range 2 {
		if err := run([]string{"enable-agent", "codex"}); err != nil {
			t.Fatal(err)
		}
		check("Codex")
	}
	// A local CLI can save a second program independently of activating it.
	_, pending, err := host.SaveAgent("", "pi")
	if err != nil {
		t.Fatal(err)
	}
	// Two files with the same state directory reach the same listener. The
	// service must not import its own Pi profile on the other file's behalf.
	if err := run([]string{"enable-agent", "--config", filepath.Join(home, "alternate.json"), "pi"}); err == nil {
		t.Fatal("activated from an unrelated file")
	}
	check("Codex")
	var reply string
	stale := pending
	stale.Expected = strings.Repeat("0", 64)
	if err := deploy.Request(c, false, host.ReloadAgentPath, stale, &reply); err == nil {
		t.Fatal("accepted a stale activation")
	}
	if err := deploy.Request(c, false, host.ReloadAgentPath, map[string]any{"provider": "pi", "argv": []string{"other"}}, &reply); err == nil {
		t.Fatal("accepted a command in an activation request")
	}
	client := &http.Client{Timeout: 3 * time.Second, Transport: &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", c.SocketPath("remote"))
		},
	}}
	defer client.CloseIdleConnections()
	data, err := json.Marshal(pending)
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest("POST", "http://localhost/v1/"+host.ReloadAgentPath, bytes.NewReader(data))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+remoteToken)
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("paired listener returned %d", resp.StatusCode)
	}
	check("Codex")
	if err := run([]string{"enable-agent", "--config", host.ManagedPath(), "pi"}); err != nil {
		t.Fatal(err)
	}
	check("Codex", "Pi")
}

func TestEnableAgentOffline(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	t.Setenv("PATH", home)
	if err := os.WriteFile(filepath.Join(home, "codex-acp"), []byte("#!/bin/sh\nexit 1\n"), 0700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(home, "custom.json")
	if err := run([]string{"enable-agent", "--config", file, "codex"}); err == nil || !strings.Contains(err.Error(), "activation unconfirmed") {
		t.Fatal("reported success without a running host", err)
	}
	if c, err := host.Load(file); err != nil || c.Profiles["Codex"] == nil {
		t.Fatal("lost saved profile", err)
	}
	if _, err := os.Stat(host.ManagedPath()); !os.IsNotExist(err) {
		t.Fatal("custom command wrote to the default file")
	}
}
