package agent

import (
	"bytes"
	"context"
	"fmt"
	"maps"
	"os"
	"strings"
	"testing"
	"testing/synctest"
	"time"
)

func selector(id, category, current string, choices ...string) object {
	var options []any
	for _, value := range choices {
		options = append(options, object{"name": "Option " + value, "value": value, "_meta": "private"})
	}
	return object{"id": id, "type": "select", "category": category, "name": category, "currentValue": current,
		"options": options, "_meta": object{"provider": "private"}}
}

func TestSessionOptionProjection(t *testing.T) {
	model := selector("provider-model", "model", "one", "one", "two")
	model["options"] = []any{object{"name": "Group", "group": "private", "options": model["options"]}}
	mode := selector("mode", "mode", "read-only", "read-only", "agent-full-access")
	duplicate := selector("dup", "model", "one", "one")
	options := configOptions([]any{
		model, mode, duplicate, duplicate, selector("other", "secret", "private", "private"),
		selector("missing", "thought_level", "unlisted", "one"),
		selector("ambiguous", "model", "one", "one", "one"),
		selector("broken", "model", "x\ny", "x\ny"),
	})
	if len(options) != 2 || len(options[0].Options) != 2 || !options[1].Permission ||
		len(options[1].Options) != 1 || options[1].Options[0].Value != "read-only" ||
		bytes.Contains(encoded(options), []byte("private")) {
		t.Fatalf("invalid session settings projection: %v", options)
	}
	// Bound escaped descriptions even for an adapter with many providers.
	huge := selector("huge", "model", "0")
	var large []any
	for i := range 500 {
		large = append(large, object{"value": fmt.Sprint(i), "name": "Entry", "description": strings.Repeat("<", 240)})
	}
	huge["options"] = large
	if got := configOptions([]any{huge, model}); len(got) != 1 || got[0].ID != "provider-model" {
		t.Fatal("oversized choices shadowed an unrelated selector")
	}
}

func configConversation(t *testing.T) *conversation {
	t.Helper()
	dir, e := pin(t.TempDir())
	if e != nil {
		t.Fatal(e)
	}
	s := &Service{changed: make(chan struct{}), actions: map[string]receipt{}}
	a := &conversation{id: "one", s: s, dir: dir, state: "idle", seq: 2, session: "s", send: make(chan object, 4)}
	t.Cleanup(func() { dir.file.Close() })
	s.agents = map[string]*conversation{a.id: a}
	a.history.config = configOptions([]any{
		selector("model", "model", "A", "A", "B"),
		selector("mode", "mode", "read-only", "read-only", "agent-full-access"),
	})
	a.changed(false)
	return a
}

func changeModel(a *conversation) object {
	return object{"action": "configure", "id": a.id, "key": token(16), "turn": float64(a.turn),
		"revision": float64(a.revision), "config_id": "model", "value": "B"}
}

func TestConfigureValidationAndReceipt(t *testing.T) {
	a := configConversation(t)
	post := func(d object, want *rejection) object {
		t.Helper()
		result, e := a.s.dispatch(t.Context(), d)
		if e != want {
			t.Fatalf("got %v want %v", e, want)
		}
		return result
	}
	for _, invalid := range []object{
		{"config_id": "mode", "value": "read-only"}, {"config_id": "mode", "value": "agent-full-access"},
		{"config_id": "unknown"}, {"value": "not-listed"}, {"value": true}, {"sessionId": "foreign"},
	} {
		d := changeModel(a)
		maps.Copy(d, invalid)
		post(d, bad)
	}
	for _, field := range []string{"turn", "revision"} {
		d := changeModel(a)
		d[field] = float64(-1)
		post(d, stale)
	}
	a.outgoing = map[string]*delegation{"w": {}}
	post(changeModel(a), busy)
	a.outgoing = nil
	d := changeModel(a)
	accepted := post(d, nil)
	defer a.timer.Stop()
	if accepted["revision"] != a.revision {
		t.Fatal("missing acceptance revision")
	}
	post(d, nil)
	copy := maps.Clone(d)
	copy["action"] = "lookup_configure"
	post(copy, nil)
	copy["action"], copy["value"] = "configure", "A"
	post(copy, stale)
	post(changeModel(a), busy)
	post(object{"action": "prompt", "id": a.id, "key": token(16), "turn": 0.0, "text": "wait"}, busy)
	if len(a.send) != 1 || a.state != "configuring" || a.turn != 0 || a.history.config[0].Current != "A" {
		t.Fatal("invalid request, retry or optimistic change reached the session")
	}
	msg := <-a.send
	want := call(3, "session/set_config_option", object{"sessionId": "s", "configId": "model", "value": "B"})
	if !bytes.Equal(encoded(msg), encoded(want)) {
		t.Fatal("unexpected ACP request")
	}
	a.finishConfig(nil)
	copy["action"], copy["value"] = "lookup_configure", "B"
	if lookup := post(copy, nil); lookup["revision"] != accepted["revision"] || lookup["revision"] == a.revision {
		t.Fatal("lookup must identify the accepted change after its completion")
	}
	if a.state != "idle" || a.detail(0)["config_error"] != "config_rejected" || a.history.config[0].Current != "A" {
		t.Fatal("rejection lost the confirmed state")
	}
	post(changeModel(a), nil)
	a.finishConfig(object{})
	if a.state != "idle" || a.configError != "config_unconfirmed" || len(a.history.config) != 0 {
		t.Fatal("unconfirmed selection left stale settings")
	}
}

func TestConfigurationPinsWorkingDirectory(t *testing.T) {
	a := configConversation(t)
	if err := os.Rename(a.dir.path, t.TempDir()+"/moved"); err != nil {
		t.Fatal(err)
	}
	if e := a.configure(changeModel(a)); e != cwdChanged || len(a.send) != 0 {
		t.Fatal("configured the wrong checkout")
	}
}

func sessionNotice(session string, update object) object {
	return object{"jsonrpc": "2.0", "method": "session/update", "params": object{"sessionId": session, "update": update}}
}

func TestSettingsSurvivePassiveUpdates(t *testing.T) {
	a := configConversation(t)
	p := &adapter{}
	selection := changeModel(a)
	// Codex advertises commands just after announcing an idle session.
	p.event(sessionNotice("s", object{"sessionUpdate": "available_commands_update",
		"availableCommands": []any{object{"name": "status"}}}), a.session, a, nil)
	p.event(sessionNotice("s", object{"sessionUpdate": "usage_update", "used": 4.0, "size": 1024.0}), a.session, a, nil)
	if a.revision != a.configRevision+2 {
		t.Fatal("late commands and counters invalidated a current settings picker")
	}
	for _, revision := range []any{float64(a.configRevision) - 1, float64(a.configRevision) + 0.5, float64(a.revision) + 1, nil} {
		d := maps.Clone(selection)
		d["revision"] = revision
		if a.configure(d) != stale {
			t.Fatal("accepted an invalid settings revision")
		}
	}
	if e := a.configure(selection); e != nil {
		t.Fatal(e)
	}
	p.event(sessionNotice("s", object{"sessionUpdate": "usage_update", "used": 5.0, "size": 1024.0}), a.session, a, nil)
	a.finishConfig(object{"configOptions": []any{selector("model", "model", "B", "A", "B")}})
	if a.history.meta.usage != nil || a.configure(selection) != stale {
		t.Fatal("previous model's context or choice survived a model change")
	}
	prior := changeModel(a)
	change := object{"sessionUpdate": "config_option_update", "configOptions": []any{selector("model", "model", "A", "A", "B")}}
	p.event(sessionNotice("other", change), a.session, a, nil)
	change["_meta"] = object{"opencode/child-session": object{"id": "child"}}
	p.event(sessionNotice("s", change), a.session, a, nil)
	if a.history.config[0].Current != "B" {
		t.Fatal("settings crossed session boundary")
	}
	delete(change, "_meta")
	p.event(sessionNotice("s", change), a.session, a, nil)
	if a.history.config[0].Current != "A" || a.configure(prior) != stale {
		t.Fatal("external change left a stale selection usable")
	}
}

func TestSessionConfigurationLifecycle(t *testing.T) {
	for _, method := range []string{"session/new", "session/load"} {
		t.Run(method, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				a := configConversation(t)
				a.history, a.state = history{}, "starting"
				if method == "session/new" {
					a.session = ""
				}
				ctx, cancel := context.WithCancel(t.Context())
				defer cancel()
				a.cancel = cancel
				p := &adapter{send: a.send, events: make(chan object, 8)}
				go a.loop(ctx, p)
				<-a.send
				caps := object{"loadSession": true, "sessionCapabilities": object{"list": object{}}}
				p.events <- object{"jsonrpc": "2.0", "id": 1.0, "result": object{"protocolVersion": 1.0, "agentCapabilities": caps}}
				if (<-a.send)["method"] != method {
					t.Fatal("unexpected setup method")
				}
				for _, sid := range []string{"s", "other"} {
					p.events <- sessionNotice(sid, object{"sessionUpdate": "available_commands_update", "availableCommands": []any{object{"name": sid}}})
				}
				result := object{"configOptions": []any{selector("model", "model", "A", "A", "B")}}
				if method == "session/new" {
					result["sessionId"] = "s"
				}
				p.events <- object{"jsonrpc": "2.0", "id": 2.0, "result": result}
				synctest.Wait()
				if a.state != "idle" || len(a.history.meta.commands) != 1 || a.history.meta.commands[0]["name"] != "s" {
					t.Fatal("startup metadata missing or from another session")
				}
				if _, e := a.s.dispatch(t.Context(), changeModel(a)); e != nil {
					t.Fatal(e)
				}
				<-a.send
				next := []any{selector("model", "model", "B", "A", "B"), selector("reasoning_effort", "thought_level", "high", "high", "max")}
				p.events <- sessionNotice("s", object{"sessionUpdate": "config_option_update", "configOptions": next})
				p.events <- sessionNotice("s", object{"sessionUpdate": "usage_update", "used": 0.0, "size": 64000.0})
				time.Sleep(31 * time.Second)
				synctest.Wait()
				if a.state != "configuring" || a.configError != "config_timeout" || a.history.config[0].Current != "A" {
					t.Fatal("timeout or early notification incorrectly settled the change")
				}
				p.events <- object{"jsonrpc": "2.0", "id": 3.0, "result": object{"configOptions": next}}
				synctest.Wait()
				if a.state != "idle" || a.configError != "" || a.turn != 0 || len(a.history.config) != 2 ||
					a.history.config[0].Current != "B" || a.history.meta.usage == nil || a.history.meta.usage.Size != 64000 {
					t.Fatal("late reply failed to apply all new settings and the new context window")
				}
			})
		})
	}
}
