package host

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"encoding/json/jsontext"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"ade/server/internal/api"
	"ade/server/internal/state"
)

const ReloadAgentPath = "agent-profiles/reload"
const agentPath = "PORTICO_AGENT_PATH="

var providers = map[string]string{"codex": "Codex", "pi": "Pi"}

func executable(name string) (string, error) {
	path, err := exec.LookPath(name)
	if err != nil || !filepath.IsAbs(path) || strings.ContainsAny(path, ":\r\n") {
		return "", fmt.Errorf("install %s on this host and check your PATH", name)
	}
	info, err := os.Stat(path)
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0002 != 0 {
		return "", fmt.Errorf("expected a trusted executable for %s", name)
	}
	return path, nil
}

// The login shell and systemd user service can have different PATHs. Keep
// only the required runtime directories in the order the operator selected.
func agentCommand(provider string) ([]string, error) {
	adapter, err := executable(provider + "-acp")
	if err != nil {
		return nil, err
	}
	wanted := map[string]bool{}
	if node, err := executable("node"); err == nil {
		wanted[filepath.Dir(node)] = true
	}
	if provider == "pi" {
		pi, err := executable("pi")
		if err != nil {
			return nil, err
		}
		wanted[filepath.Dir(pi)] = true
	}
	if len(wanted) == 0 {
		return []string{adapter}, nil
	}
	var dirs []string
	for _, path := range filepath.SplitList(os.Getenv("PATH")) {
		if dir := filepath.Clean(path); wanted[dir] {
			dirs = append(dirs, dir)
			delete(wanted, dir)
		}
	}
	return []string{"/usr/bin/env", agentPath + strings.Join(dirs, ":"), adapter}, nil
}

// Only interpret the exact helper-generated format. All other profiles keep
// their original argv, including user-supplied /usr/bin/env commands.
func managedAgent(name string, argv []string) bool {
	provider := strings.ToLower(name)
	if name == "" || providers[provider] != name || len(argv) == 0 {
		return false
	}
	path := argv[len(argv)-1]
	if !filepath.IsAbs(path) || filepath.Base(path) != provider+"-acp" {
		return false
	}
	if len(argv) == 1 {
		return provider == "codex"
	}
	if len(argv) != 3 || argv[0] != "/usr/bin/env" || !strings.HasPrefix(argv[1], agentPath) {
		return false
	}
	dirs := strings.Split(strings.TrimPrefix(argv[1], agentPath), ":")
	return len(dirs) <= 2 && !slices.ContainsFunc(dirs, func(d string) bool { return !filepath.IsAbs(d) })
}

func expandAgentPath(name string, argv []string) {
	if len(argv) != 3 || !managedAgent(name, argv) {
		return
	}
	prefix := strings.TrimPrefix(argv[1], agentPath)
	if path := os.Getenv("PATH"); path != "" {
		prefix += ":" + path
	}
	argv[1] = "PATH=" + prefix
}

func readAgentFile(file string) ([]byte, os.FileInfo, error) {
	f, err := os.OpenFile(file, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, nil, err
	}
	defer f.Close()
	before, err := f.Stat()
	if err != nil {
		return nil, nil, err
	}
	stat := before.Sys().(*syscall.Stat_t)
	if !before.Mode().IsRegular() || stat.Uid != uint32(os.Getuid()) || stat.Nlink != 1 || before.Mode().Perm()&0222 != 0200 {
		return nil, nil, errors.New("use a regular host configuration owned by this account with mode 0600")
	}
	raw, err := io.ReadAll(f)
	if err == nil && !jsontext.Value(raw).IsValid() {
		err = errors.New("expected valid host configuration with unique JSON keys")
	}
	return raw, before, err
}

type AgentActivation struct {
	Provider string `json:"provider"`
	Expected string `json:"expected"`
}

// Hosts can share a state directory across different --config invocations.
// Compare the original command before either process adds its own PATH.
func activation(provider, file string, command []string) AgentActivation {
	digest := api.Digest([]any{provider, file, command})
	return AgentActivation{provider, hex.EncodeToString(digest)}
}

// SaveAgent adds an installed provider without executing it. The returned
// activation is safe to retry against the same local host.
func SaveAgent(file, provider string) (Config, AgentActivation, error) {
	if providers[provider] == "" {
		return Config{}, AgentActivation{}, errors.New("choose codex or pi")
	}
	command, err := agentCommand(provider)
	if err != nil {
		return Config{}, AgentActivation{}, err
	}
	if file == "" {
		file = ManagedPath()
	}
	file, err = filepath.Abs(Path(file))
	if err != nil {
		return Config{}, AgentActivation{}, err
	}
	c, err := saveProfile(file, providers[provider], command)
	return c, activation(provider, file, command), err
}

// Serialize concurrent CLI invocations across atomic renames. Keep the input
// document separate from the resolved Config, which contains absolute paths,
// defaults and an in-memory bearer token.
func saveProfile(file, name string, command []string) (Config, error) {
	parent := filepath.Dir(file)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return Config{}, err
	}
	dir, err := os.Open(parent)
	if err != nil {
		return Config{}, err
	}
	defer dir.Close()
	if err := syscall.Flock(int(dir.Fd()), syscall.LOCK_EX); err != nil {
		return Config{}, err
	}
	raw, before, err := readAgentFile(file)
	if os.IsNotExist(err) {
		raw = []byte("{}")
	} else if err != nil {
		return Config{}, err
	}
	var fields map[string]json.RawMessage
	if json.Unmarshal(raw, &fields) != nil || fields == nil {
		return Config{}, errors.New("expected a host configuration object")
	}
	// Reordering case-insensitive aliases would change the decoded values.
	profileKey := "agent_profiles"
	seen := map[string]bool{}
	for key := range fields {
		folded := strings.ToLower(key)
		if seen[folded] {
			return Config{}, errors.New("duplicate host configuration keys")
		}
		seen[folded] = true
		if folded == "agent_profiles" {
			profileKey = key
		}
	}
	profiles := map[string]json.RawMessage{}
	if data, ok := fields[profileKey]; ok {
		if json.Unmarshal(data, &profiles) != nil || profiles == nil {
			return Config{}, errors.New("expected an object of agent_profiles")
		}
	}
	if data, ok := profiles[name]; ok {
		var old []string
		if json.Unmarshal(data, &old) != nil || !slices.Equal(old, command) {
			return Config{}, fmt.Errorf("%s already has a different command, leaving the host configuration unchanged", name)
		}
		return load(file, bytes.NewReader(raw))
	}
	if len(profiles) >= 64 {
		return Config{}, errors.New("the host already has 64 agent profiles")
	}
	profiles[name], _ = json.Marshal(command)
	fields[profileKey], err = json.Marshal(profiles)
	if err != nil {
		return Config{}, err
	}
	updated, err := json.MarshalIndent(fields, "", "  ")
	if err != nil {
		return Config{}, err
	}
	c, err := load(file, bytes.NewReader(updated))
	if err != nil {
		return Config{}, err
	}
	// An editor outside this CLI may have replaced the file while we parsed it.
	current, err := os.Lstat(file)
	if before == nil && !os.IsNotExist(err) || before != nil && (err != nil || !os.SameFile(before, current) ||
		before.Sys().(*syscall.Stat_t).Ctim != current.Sys().(*syscall.Stat_t).Ctim) {
		return Config{}, errors.New("host configuration changed, check the file and retry")
	}
	return c, state.Write(file, append(updated, '\n'), 0600)
}

// Import one named profile from the running service's own file. Local
// administration can neither redirect that read nor provide an argv over HTTP.
func RegisterAgentReload(m *http.ServeMux, c Config, add func(string, []string) error) {
	m.HandleFunc("POST /v1/"+ReloadAgentPath, func(w http.ResponseWriter, r *http.Request) {
		if r.Context().Value(localListener{}) != true {
			api.Error(w, 403, "local_only")
			return
		}
		var req AgentActivation
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256))
		dec.DisallowUnknownFields()
		if dec.Decode(&req) != nil || dec.Decode(new(any)) != io.EOF || providers[req.Provider] == "" {
			api.Error(w, 400, "bad_request")
			return
		}
		name := providers[req.Provider]
		var fresh Config
		raw, _, err := readAgentFile(c.Source)
		if err != nil || json.Unmarshal(raw, &fresh) != nil {
			api.Error(w, 409, "configuration_unavailable")
			return
		}
		argv := fresh.Profiles[name]
		if !managedAgent(name, argv) || activation(req.Provider, c.Source, argv) != req {
			api.Error(w, 409, "profile_changed")
			return
		}
		expandAgentPath(name, argv)
		if add(name, argv) != nil {
			api.Error(w, 409, "profile_unavailable")
			return
		}
		api.JSON(w, 200, req.Provider)
	})
}
