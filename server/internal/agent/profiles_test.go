package agent

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"
	"testing"
)

func TestSetupChecksServicePathOnlyOnRequest(t *testing.T) {
	root := t.TempDir()
	t.Setenv("PATH", root)
	t.Setenv("PROBE_MARKER", filepath.Join(root, "ran"))
	install := func(name string, mode os.FileMode) {
		if err := os.WriteFile(filepath.Join(root, name), []byte("#!/bin/sh\n: > \"$PROBE_MARKER\"\n"), mode); err != nil {
			t.Fatal(err)
		}
	}
	install("codex-acp", 0700)
	install("node", 0700)
	install("pi", 0600)
	s, err := New(root, nil, "git")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	check := func(query string, expected map[string]bool) {
		t.Helper()
		w := httptest.NewRecorder()
		s.list(w, httptest.NewRequest("GET", "/v1/agents"+query, nil))
		var reply struct {
			Setup, Capabilities map[string]bool
			Profiles            []string
		}
		if err := json.Unmarshal(w.Body.Bytes(), &reply); err != nil {
			t.Fatal(err)
		}
		if !reply.Capabilities["agent_setup"] || (reply.Setup == nil) != (expected == nil) || !maps.Equal(reply.Setup, expected) ||
			len(reply.Profiles) != 0 || bytes.Contains(w.Body.Bytes(), []byte(root)) {
			t.Fatalf("unexpected setup data: %v", reply.Setup)
		}
	}
	check("", nil)
	check("?setup=other", nil)
	want := map[string]bool{"codex_acp": true, "codex": false, "pi_acp": false, "pi": false, "node": true}
	check("?setup=1", want)
	install("pi-acp", 0700)
	want["pi_acp"] = true
	check("?setup=1&since="+strconv.FormatUint(s.revision, 10), want)
	check("", nil)
	if _, err := os.Stat(os.Getenv("PROBE_MARKER")); !os.IsNotExist(err) || s.listener != nil {
		t.Fatal("checking programs caused side effects")
	}
}

func TestAddProfile(t *testing.T) {
	t.Chdir(t.TempDir())
	s, err := New("state", nil, "git")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	previous, revision := s.changed, s.revision
	for _, args := range [][]string{nil, {" "}, {"pi-acp", "a\x00b"}} {
		if s.AddProfile("Pi", args) == nil || s.listener != nil || previous != s.changed {
			t.Fatal("invalid program enabled")
		}
	}
	args := []string{"pi-acp"}
	// The first attempt cannot create the delegation socket. A retry after
	// fixing the directory must publish once and wake the original poll.
	if s.AddProfile("Pi", args) == nil || s.listener != nil || len(s.profiles) != 0 || previous != s.changed {
		t.Fatal("failed activation published a program")
	}
	if err := os.Mkdir("state", 0700); err != nil {
		t.Fatal(err)
	}
	if err := s.AddProfile("Pi", args); err != nil {
		t.Fatal(err)
	}
	select {
	case <-previous:
	default:
		t.Fatal("existing poll not woken")
	}
	args[0] = "replacement"
	listener, names := s.listener, s.profileNames
	if listener == nil || s.revision != revision+1 || s.AddProfile("Pi", []string{"pi-acp"}) != nil ||
		s.AddProfile("Pi", args) == nil || s.revision != revision+1 || s.profiles["Pi"][0] != "pi-acp" {
		t.Fatal("duplicate or conflicting request changed the enabled program")
	}
	if err := s.AddProfile("Codex", []string{"codex-acp"}); err != nil {
		t.Fatal(err)
	}
	if s.listener != listener || !slices.Equal(names, []string{"Pi"}) || !slices.Equal(s.profileNames, []string{"Codex", "Pi"}) {
		t.Fatal("existing socket or published list changed")
	}
	s.Close()
	if _, err := os.Stat(s.socket); !os.IsNotExist(err) || s.AddProfile("Other", args) == nil {
		t.Fatal("closed service retained or reopened the socket")
	}
}

func TestAddingProfilesDuringLaunchAndDiscovery(t *testing.T) {
	root := t.TempDir()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	original := map[string][]string{"Custom": {exe, "fake-adapter"}}
	s, err := New(root, original, "git")
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	if s.AddProfile("Custom", []string{"different"}) == nil {
		t.Fatal("overwrote existing custom command")
	}
	var group sync.WaitGroup
	for _, action := range []string{"create", "discover"} {
		group.Go(func() {
			_, e := s.dispatch(t.Context(), object{"action": action, "profile": "Custom", "cwd": root, "key": token(16)})
			if (action == "create" && e != nil) || (action == "discover" && (e == nil || e.code != "history_unsupported")) {
				t.Errorf("%s with original profile: %v", action, e)
			}
		})
	}
	for i := 1; i < maxProfiles; i++ {
		group.Go(func() {
			if err := s.AddProfile(strconv.Itoa(i), []string{"test"}); err != nil {
				t.Error(err)
			}
			s.list(httptest.NewRecorder(), httptest.NewRequest("GET", "/v1/agents", nil))
		})
	}
	group.Wait()
	if len(original) != 1 || len(s.profileNames) != maxProfiles || s.AddProfile("Extra", []string{"test"}) == nil ||
		s.AddProfile("Custom", original["Custom"]) != nil {
		t.Fatal("profile capacity or idempotence changed")
	}
}
