package agent

import (
	"math"
	"reflect"
	"slices"
	"strings"
	"unicode"
)

// Keep only the fields displayed by this conversation. Neither account
// identities nor extension metadata belong in the browser's command list.
type sessionMeta struct {
	commands []object
	usage    *contextUsage
	quota    []quotaWindow
}

type contextUsage struct {
	Used uint64 `json:"used"`
	Size uint64 `json:"size"`
}

type quotaWindow struct {
	Window      string  `json:"window"`
	UsedPercent float64 `json:"usedPercent"`
}

// A name may be copied into a draft verbatim. Never shorten or sanitize
// one into a different command. Keep Pi's skill:... and Codex's $... names.
func validCommandName(name string) bool {
	if len(name) > 512 || clean(name, 128) != name {
		return false
	}
	if strings.HasPrefix(name, "$") || strings.HasPrefix(name, "/") {
		name = name[1:]
	}
	return name != "" && !strings.ContainsAny(name, "$/") && !strings.ContainsFunc(name, unicode.IsSpace)
}

func availableCommands(raw []any) []object {
	var commands []object
	seen := make(map[string]bool)
	left := (64 << 10) - 2
	for _, v := range raw {
		c := obj(v)
		name := str(c["name"])
		key := strings.TrimPrefix(name, "/")
		if !validCommandName(name) || seen[key] {
			continue
		}
		// A short prefix should not retain an entire oversized description.
		cmd := object{"name": name, "description": strings.Clone(clean(str(c["description"]), 256))}
		if hint, ok := obj(c["input"])["hint"].(string); ok {
			cmd["input"] = object{"hint": strings.Clone(clean(hint, 128))}
		}
		left -= len(encoded(cmd)) + 1
		if left < 0 {
			break
		}
		seen[key] = true
		commands = append(commands, cmd)
		if len(commands) == 256 {
			break
		}
	}
	return commands
}

// Only usage_update reports context occupancy. token_usage and older
// prompt totals describe model calls and can count the same input twice.
func (m *sessionMeta) update(u object) bool {
	switch str(u["sessionUpdate"]) {
	case "usage_update":
		used, usedOK := u["used"].(float64)
		size, sizeOK := u["size"].(float64)
		var usage *contextUsage
		if usedOK && sizeOK && used >= 0 && size > 0 && used < 1<<53 && size < 1<<53 &&
			math.Trunc(used) == used && math.Trunc(size) == size {
			usage = &contextUsage{uint64(used), uint64(size)}
		}
		if reflect.DeepEqual(m.usage, usage) {
			return false
		}
		m.usage = usage
		return true
	case "", "available_commands_update":
		// A session setup result can also include an initial list.
		raw, ok := u["availableCommands"].([]any)
		if !ok {
			return false
		}
		commands := availableCommands(raw)
		if reflect.DeepEqual(m.commands, commands) {
			return false
		}
		m.commands = commands
		return true
	}
	return false
}

// Each conversation has its own ACP connection. Codex sends a full
// connection-level snapshot, including an empty one on account changes.
// A weekly meter can be primary or secondary. Never infer a duration
// from its position, or combine model-specific pools with the plan.
func (m *sessionMeta) updateQuota(params object) bool {
	pools, _ := params["pools"].([]any)
	var quota []quotaWindow
	for _, v := range pools {
		pool := obj(v)
		if pool["poolId"] != "codex" {
			continue
		}
		meters, _ := pool["meters"].([]any)
		for _, item := range meters {
			meter := obj(item)
			window := str(meter["window"])
			used, ok := meter["usedPercent"].(float64)
			if (window == "P7D" || window == "PT5H") && ok && used >= 0 && used <= 100 &&
				!slices.ContainsFunc(quota, func(q quotaWindow) bool { return q.Window == window }) {
				quota = append(quota, quotaWindow{window, used})
			}
		}
		break
	}
	if slices.Equal(m.quota, quota) {
		return false
	}
	m.quota = quota
	return true
}

func (m *sessionMeta) detail(out object) {
	// Changing the command list invalidates the transcript append base.
	// Text deltas inherit the original list and refresh just the counters.
	if _, delta := out["append"]; !delta && len(m.commands) > 0 {
		out["available_commands"] = m.commands
	}
	if m.usage != nil {
		out["usage"] = m.usage
	}
	if len(m.quota) > 0 {
		out["quota"] = m.quota
	}
}
