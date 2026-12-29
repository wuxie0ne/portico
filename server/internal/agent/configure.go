package agent

import (
	"math"
	"reflect"
	"slices"
	"strings"
	"time"
)

// Session settings are a bounded projection of the current adapter's ACP v1
// configOptions. Never relay raw metadata or accept a browser-defined option.
type configOption struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	Category    string         `json:"category"`
	Type        string         `json:"type"`
	Current     string         `json:"currentValue"`
	Options     []configChoice `json:"options"`
	Permission  bool           `json:"permission,omitempty"`
}

type configChoice struct {
	Value       string `json:"value"`
	Name        string `json:"name"`
	Description string `json:"description,omitempty"`
}

func configOptions(raw any) []configOption {
	items, _ := raw.([]any)
	if len(items) > 64 {
		return nil
	}
	count := map[string]int{}
	for _, item := range items {
		count[str(obj(item)["id"])]++
	}
	var result []configOption
	left := (256 << 10) - 2
	for _, item := range items {
		src := obj(item)
		id, category := str(src["id"]), str(src["category"])
		if src["type"] != "select" || !validName(id) || count[id] != 1 {
			continue
		}
		switch category {
		case "model", "thought_level", "collaboration_mode", "mode":
		default:
			continue
		}
		option := configOption{
			ID: id, Type: "select", Category: category, Current: str(src["currentValue"]),
			Name: clean(str(src["name"]), 120), Description: clean(str(src["description"]), 256),
			Permission: category == "mode" || strings.EqualFold(strings.TrimSpace(id), "mode"),
		}
		if option.Name == "" || !option.choices(src["options"]) {
			continue
		}
		size := len(encoded(option)) + 1
		if size > left {
			continue
		}
		left -= size
		result = append(result, option)
	}
	return result
}

// Accept flat choices or one level of groups. A duplicate value or an
// unlisted current value would make the selector ambiguous. Permissions
// stay read-only, including custom profiles, and expose only the active mode.
func (o *configOption) choices(raw any) bool {
	seen := map[string]bool{}
	items, _ := raw.([]any)
	if len(items) > 1024 {
		return false
	}
	for _, item := range items {
		group := []any{item}
		if opts, ok := obj(item)["options"]; ok {
			group, _ = opts.([]any)
			if len(group) == 0 || len(group) > 1024 {
				return false
			}
		}
		for _, raw := range group {
			choice := obj(raw)
			value := str(choice["value"])
			if value == "" || len(value) > 512 || value != clean(value, 512) || seen[value] || len(seen) >= 1024 {
				return false
			}
			seen[value] = true
			if o.Permission && o.Current != value {
				continue
			}
			name := clean(str(choice["name"]), 160)
			if name == "" {
				return false
			}
			o.Options = append(o.Options, configChoice{value, name, clean(str(choice["description"]), 240)})
		}
	}
	return seen[o.Current]
}

type configChange struct {
	id, value string
	next      sessionSettings
}

type sessionSettings struct {
	config []configOption
	meta   sessionMeta
}

func (h *sessionSettings) update(u object) bool {
	if u["sessionUpdate"] == "config_option_update" {
		return h.replaceConfig(configOptions(u["configOptions"]))
	}
	return h.meta.update(u)
}

func (h *sessionSettings) replaceConfig(next []configOption) bool {
	if reflect.DeepEqual(h.config, next) {
		return false
	}
	for _, prior := range h.config {
		if prior.Category == "model" && !slices.ContainsFunc(next, func(o configOption) bool {
			return o.ID == prior.ID && o.Category == prior.Category && o.Current == prior.Current
		}) {
			h.meta.usage = nil
		}
	}
	h.config = next
	return true
}

func (a *conversation) configure(data object) *rejection {
	if !a.available() {
		return busy
	}
	revision, ok := data["revision"].(float64)
	if !ok || revision != math.Trunc(revision) || revision < float64(a.configRevision) || revision > float64(a.revision) {
		return stale
	}
	if !exact(data, "action", "key", "id", "turn", "revision", "config_id", "value") {
		return bad
	}
	id, value := str(data["config_id"]), str(data["value"])
	if !slices.ContainsFunc(a.history.config, func(o configOption) bool {
		return o.ID == id && !o.Permission && slices.ContainsFunc(o.Options, func(c configChoice) bool { return c.Value == value })
	}) {
		return bad
	}
	if !a.dir.current() {
		return cwdChanged
	}
	a.seq++
	if e := a.queue(call(a.seq, "session/set_config_option", object{
		"sessionId": a.session, "configId": id, "value": value,
	})); e != nil {
		return e
	}
	a.pending = a.seq
	// Settings updates replace whole slices and counters, so a shallow
	// snapshot can collect the adapter's events without publishing early.
	change := &configChange{id: id, value: value, next: a.history.sessionSettings}
	a.configChange = change
	a.configError = ""
	a.state = "configuring"
	a.timer = time.AfterFunc(30*time.Second, func() {
		a.s.mu.Lock()
		defer a.s.mu.Unlock()
		// A slow adapter may still apply the change. Wait for its exact
		// response or an explicit End instead of sending under unknown settings.
		if a.configChange == change {
			a.configError = "config_timeout"
			a.changed(false)
		}
	})
	a.changed(false)
	return nil
}

func (a *conversation) finishConfig(result object) {
	change := a.configChange
	a.timer.Stop()
	a.timer = nil
	a.configChange = nil
	a.configError = ""
	a.state = "idle"
	if result == nil {
		a.configError = "config_rejected"
	} else {
		// One change can replace other choices, e.g. reasoning levels
		// after switching models. The response is the complete list.
		change.next.replaceConfig(configOptions(result["configOptions"]))
		if !slices.ContainsFunc(change.next.config, func(o configOption) bool {
			return o.ID == change.id && o.Current == change.value
		}) {
			a.configError = "config_unconfirmed"
		}
	}
	a.history.config = change.next.config
	a.history.meta.usage = change.next.meta.usage
	a.changed(false)
}
