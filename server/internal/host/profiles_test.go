package host

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func fakePrograms(t *testing.T, names ...string) string {
	t.Helper()
	dir := t.TempDir()
	for _, name := range names {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n: > \"$HOME/invoked\"\nexit 1\n"), 0700); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func TestSaveAgentPreservesHostSettings(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	adapter := fakePrograms(t, "pi-acp")
	node := fakePrograms(t, "node", "pi")
	cli := fakePrograms(t, "pi")
	t.Setenv("PATH", strings.Join([]string{adapter, cli, node}, ":"))
	file := filepath.Join(dir, "host.json")
	input := `{"state_dir":"data","token_file":"key","hc_socket":"core.sock","AGENT_PROFILES":{"custom":["./tool","--flags"]}}`
	token := strings.Repeat("q", 48)
	if err := os.WriteFile(filepath.Join(dir, "key"), []byte(token), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(input), 0600); err != nil {
		t.Fatal(err)
	}
	c, _, err := SaveAgent(file, "pi")
	if err != nil || c.State != filepath.Join(dir, "data") || c.Token != "Bearer "+token {
		t.Fatal("saved configuration did not resolve", err)
	}
	raw, err := os.ReadFile(file)
	var saved Config
	if err != nil || bytes.Contains(raw, []byte(token)) || json.Unmarshal(raw, &saved) != nil ||
		saved.State != "data" || saved.TokenFile != "key" || saved.Socket != "core.sock" ||
		!slices.Equal(saved.Profiles["custom"], []string{"./tool", "--flags"}) {
		t.Fatal("did not preserve relative settings or private data", err)
	}
	before, err := os.Stat(file)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := SaveAgent(file, "pi"); err != nil {
		t.Fatal(err)
	}
	if after, err := os.Stat(file); err != nil || !os.SameFile(before, after) {
		t.Fatal("repeated command replaced the file")
	}
	t.Setenv("PATH", "/service/bin:/usr/bin")
	c, err = Load(file)
	want := []string{"/usr/bin/env", "PATH=" + cli + ":" + node + ":/service/bin:/usr/bin", filepath.Join(adapter, "pi-acp")}
	if err != nil || !slices.Equal(c.Profiles["Pi"], want) || c.Profiles["custom"][0] != filepath.Join(dir, "tool") {
		t.Fatal("service lost the adapter, runtime directories or its own PATH", err)
	}
	if _, err := os.Stat(filepath.Join(dir, "invoked")); !os.IsNotExist(err) {
		t.Fatal("configuration ran a program")
	}
}

func TestFirstProfilesCanBeEnabledTogether(t *testing.T) {
	t.Setenv("HOME", t.TempDir())
	t.Setenv("PATH", fakePrograms(t, "codex-acp", "pi-acp", "pi"))
	results := make(chan error, 2)
	for _, provider := range []string{"codex", "pi"} {
		go func() {
			_, _, err := SaveAgent("", provider)
			results <- err
		}()
	}
	for range 2 {
		if err := <-results; err != nil {
			t.Error(err)
		}
	}
	if err := Private(ManagedPath(), false); err != nil {
		t.Fatal(err)
	}
	c, err := Load(ManagedPath())
	if err != nil || len(c.Profiles) != 2 || c.Profiles["Codex"] == nil || c.Profiles["Pi"] == nil {
		t.Fatal("missing agent after concurrent commands", err)
	}
}

func TestSaveAgentRefusesUnsafeEdits(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("HOME", dir)
	t.Setenv("PATH", fakePrograms(t, "codex-acp", "pi-acp"))
	for _, provider := range []string{"pi", "unknown", "../codex"} {
		if _, _, err := SaveAgent("", provider); err == nil {
			t.Fatal("missing Pi CLI or invalid provider accepted")
		}
	}
	if _, err := os.Stat(ManagedPath()); !os.IsNotExist(err) {
		t.Fatal("wrote file before checking requirements")
	}
	file := filepath.Join(dir, "host.json")
	for _, input := range []string{
		`{"agent_profiles":{"Codex":["./custom"]}}`,
		`{"agent_profiles":{"custom":["./custom"]},"agent_profiles":{}}`,
		`{"AGENT_PROFILES":{"custom":["./custom"]},"agent_profiles":{}}`,
		`{"state_dir":"a","STATE_DIR":"b"}`, `{"unknown_setting":1}`, `{"state_dir":""}`, `null`, `{}{}`, `{`,
	} {
		if err := os.WriteFile(file, []byte(input), 0600); err != nil {
			t.Fatal(err)
		}
		if _, _, err := SaveAgent(file, "codex"); err == nil {
			t.Fatalf("accepted %s", input)
		}
		if raw, err := os.ReadFile(file); err != nil || string(raw) != input {
			t.Fatal("modified an invalid or conflicting configuration")
		}
	}
	if err := os.WriteFile(file, []byte("{}"), 0600); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(dir, "link")
	if err := os.Symlink(file, link); err != nil {
		t.Fatal(err)
	}
	if _, _, err := SaveAgent(link, "codex"); err == nil {
		t.Fatal("followed a symbolic link")
	}
	if err := os.Chmod(file, 0660); err != nil {
		t.Fatal(err)
	}
	if _, _, err := SaveAgent(file, "codex"); err == nil {
		t.Fatal("edited a group-writable file")
	}
}

func TestKeepUserAgentCommandsLiteral(t *testing.T) {
	for _, tc := range []struct {
		name string
		argv []string
	}{
		{"Codex", []string{"/usr/bin/env", "PATH=/user", "/bin/codex-acp"}},
		{"Codex", []string{"/usr/bin/env", agentPath + "./local", "/bin/codex-acp"}},
		{"Codex", []string{"/usr/bin/env", agentPath + "/bin", "/bin/other"}},
		{"Custom", []string{"/usr/bin/env", agentPath + "/bin", "/bin/codex-acp"}},
		{"Pi", []string{"/usr/bin/env", agentPath + "/bin", "/bin/pi-acp", "--extra"}},
	} {
		got := slices.Clone(tc.argv)
		expandAgentPath(tc.name, got)
		if !slices.Equal(got, tc.argv) {
			t.Fatalf("rewrote custom %s profile", tc.name)
		}
	}
}
