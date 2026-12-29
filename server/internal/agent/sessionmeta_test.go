package agent

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestSessionMetaCommands(t *testing.T) {
	var meta sessionMeta
	list := object{"sessionUpdate": "available_commands_update", "availableCommands": []any{
		object{"name": "status", "description": "Show usage", "_meta": object{"secret": "private"}},
		object{"name": "/status", "description": "duplicate"},
		object{"name": "skill:检查", "input": object{"hint": "path", "secret": "private"}},
		object{"name": "$review"},
		object{"name": "/custom"},
	}}
	if !meta.update(list) || meta.update(list) {
		t.Fatal("a command list should only invalidate the transcript when it changes")
	}
	want := []object{
		{"name": "status", "description": "Show usage"},
		{"name": "skill:检查", "description": "", "input": object{"hint": "path"}},
		{"name": "$review", "description": ""},
		{"name": "/custom", "description": ""},
	}
	full := object{}
	meta.detail(full)
	if !reflect.DeepEqual(full["available_commands"], want) {
		t.Fatal("unexpected command labels, inputs or metadata")
	}
	delta := object{"append": ""}
	meta.detail(delta)
	if delta["available_commands"] != nil {
		t.Fatal("append retransmitted commands")
	}
	list["availableCommands"] = []any{}
	if !meta.update(list) || len(meta.commands) != 0 {
		t.Fatal("empty snapshot failed to remove commands")
	}
}

func TestSessionMetaCommandLimits(t *testing.T) {
	var raw []any
	for _, bad := range []string{"", "/", "$", "/$x", "//x", "a/b", "a b", "a\u200bb", "a\nb", "a\u202eb", strings.Repeat("x", 129)} {
		raw = append(raw, object{"name": bad})
	}
	if len(availableCommands(raw)) != 0 {
		t.Fatal("unsafe command could be inserted into a draft")
	}
	for i := range 300 {
		raw = append(raw, object{"name": fmt.Sprintf("cmd%d", i)})
	}
	if len(availableCommands(raw)) != 256 {
		t.Fatal("unexpected command count")
	}
	for _, item := range raw {
		obj(item)["description"] = strings.Repeat("<", 512)
	}
	cmds := availableCommands(raw)
	if len(cmds) == 0 || len(encoded(cmds)) > 64<<10 {
		t.Fatal("escaped descriptions must fit the byte limit")
	}
}

func TestSessionMetaUsage(t *testing.T) {
	var meta sessionMeta
	u := object{"sessionUpdate": "usage_update", "used": float64(0), "size": float64(64000), "cost": object{"amount": 42}}
	if !meta.update(u) || meta.update(u) || meta.update(object{"sessionUpdate": "token_usage", "usage": object{"totalTokens": 30}}) {
		t.Fatal("unexpected context change")
	}
	out := object{"append": "more"}
	meta.detail(out)
	if string(encoded(out["usage"])) != `{"used":0,"size":64000}` {
		t.Fatal("zero usage or size was lost, or unrelated metadata was sent")
	}
	for _, invalid := range []any{nil, "100", -1.0, 0.5, float64(1 << 53)} {
		u["used"] = invalid
		meta.update(u)
		if meta.usage != nil {
			t.Fatal("invalid token count")
		}
	}
	u["used"], u["size"] = 1.0, 0.0
	if meta.update(u) || meta.usage != nil {
		t.Fatal("empty context window")
	}
}

func TestSessionMetaQuota(t *testing.T) {
	var meta sessionMeta
	snapshot := object{"pools": []any{
		object{"poolId": "credits", "meters": []any{object{"window": "P7D", "usedPercent": 99.0}}},
		object{"poolId": "codex", "label": "private", "meters": []any{
			object{"meterId": "primary", "window": "P7D", "usedPercent": 36.0, "unit": "private"},
			object{"meterId": "secondary", "window": "PT5H", "usedPercent": 2.5},
			object{"window": "P1M", "usedPercent": 60.0},
		}},
	}}
	if !meta.updateQuota(snapshot) || meta.updateQuota(snapshot) {
		t.Fatal("duplicate snapshot")
	}
	out := object{}
	meta.detail(out)
	if string(encoded(out["quota"])) != `[{"window":"P7D","usedPercent":36},{"window":"PT5H","usedPercent":2.5}]` {
		t.Fatal("wrong quota meters or leaked pool fields")
	}
	if !meta.updateQuota(object{"pools": []any{}}) || len(meta.quota) != 0 {
		t.Fatal("account change retained quota")
	}
	for _, invalid := range []any{nil, "50", -1.0, 101.0} {
		pool := object{"poolId": "codex", "meters": []any{object{"window": "P7D", "usedPercent": invalid}}}
		if meta.updateQuota(object{"pools": []any{pool}}) {
			t.Fatal("invalid quota")
		}
	}
}

func TestSessionMetaEvents(t *testing.T) {
	p := &adapter{}
	a := &conversation{s: &Service{changed: make(chan struct{})}, state: "idle", session: "parent"}
	event := func(method string, params object) {
		t.Helper()
		if !p.event(object{"method": method, "params": params}, a.session, a, nil) {
			t.Fatal("unexpected adapter error")
		}
	}
	update := func(id string, value object) {
		event("session/update", object{"sessionId": id, "update": value})
	}
	commands := object{"sessionUpdate": "available_commands_update", "availableCommands": []any{object{"name": "status"}}}
	usage := object{"sessionUpdate": "usage_update", "used": 123840.0, "size": 258400.0}
	quota := object{"pools": []any{object{"poolId": "codex", "meters": []any{object{"window": "P7D", "usedPercent": 36.0}}}}}
	marker := object{"opencode/child-session": object{"id": "child"}}
	for _, u := range []object{commands, usage} {
		update("other", u)
		u["_meta"] = marker
		update(a.session, u)
		delete(u, "_meta")
	}
	quota["sessionId"] = "other"
	event("quota/status_update", quota)
	delete(quota, "sessionId")
	quota["_meta"] = marker
	event("quota/status_update", quota)
	delete(quota, "_meta")
	if a.revision != 0 {
		t.Fatal("metadata crossed a session boundary")
	}

	update(a.session, commands)
	a.state = "running"
	a.changed(a.history.chunk("agent", "start", child{}))
	if a.detail(0)["available_commands"] == nil {
		t.Fatal("lost idle command discovery")
	}
	base := a.revision
	update(a.session, usage)
	event("quota/status_update", quota)
	a.changed(a.history.chunk("agent", " end", child{}))
	delta := a.detail(base)
	if delta["append"] != " end" || delta["available_commands"] != nil || delta["usage"] == nil || delta["quota"] == nil {
		t.Fatal("counter update should share a text delta")
	}
	event("quota/status_update", object{"pools": []any{}})
	if next := a.detail(base); next["quota"] != nil || next["append"] != " end" {
		t.Fatal("retained a previous account's quota")
	}
	commands["availableCommands"] = []any{}
	update(a.session, commands)
	if next := a.detail(base); next["available_commands"] != nil || next["append"] != nil {
		t.Fatal("command removal must invalidate the text delta")
	}
}
