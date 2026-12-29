package main

import (
	"net"
	"net/http"
	"os"
	"testing"

	"ade/server/internal/host"
)

func TestReplySocketLifecycle(t *testing.T) {
	c := host.Config{State: t.TempDir()}
	socket := c.SocketPath("replies")
	// Simulate a socket left behind by an abrupt execution host exit.
	stale, err := net.ListenUnix("unix", &net.UnixAddr{Name: socket, Net: "unix"})
	if err != nil {
		t.Fatal(err)
	}
	stale.SetUnlinkOnClose(false)
	stale.Close()
	for range 2 {
		closeServices, err := register(http.NewServeMux(), c)
		if err != nil {
			t.Fatal(err)
		}
		before, err := os.Lstat(socket)
		if err != nil || before.Mode()&os.ModeSocket == 0 || before.Mode().Perm() != 0600 {
			t.Fatal("expected an account-private reply socket")
		}
		if extra, err := host.ListenPrivate(socket); err == nil {
			extra.Close()
			t.Fatal("replaced a running listener")
		}
		closeServices()
		if _, err := os.Lstat(socket); !os.IsNotExist(err) {
			t.Fatal("listener outlived the execution host")
		}
	}
	if err := os.WriteFile(socket, []byte("occupied"), 0600); err != nil {
		t.Fatal(err)
	}
	closeServices, err := register(http.NewServeMux(), c)
	if err != nil {
		t.Fatal(err)
	}
	closeServices()
	if raw, err := os.ReadFile(socket); err != nil || string(raw) != "occupied" {
		t.Fatal("an unrelated file was overwritten")
	}
}
