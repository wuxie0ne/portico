package agent

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"sync"
	"testing"
)

func TestSummaryFollowsConversationRevision(t *testing.T) {
	s := &Service{changed: make(chan struct{}), order: []string{"lead", "peer"}}
	peer := &conversation{s: s, id: "peer"}
	a := &conversation{s: s, id: "lead", outgoing: map[string]*delegation{"peer": {manual: true}}}
	s.agents = map[string]*conversation{"lead": a, "peer": peer}
	a.history.add("report_issue", "private", object{"status": "unread", "id": "issue"})
	a.history.plan(object{"sessionUpdate": "plan", "entries": []any{object{"status": "pending", "content": "private plan"}}}, child{}, true)
	a.changed(false)
	row, other := a.summary(), peer.summary()
	body := encoded(row)
	if row.ManualPending != 1 || *row.DelegatedTo != "peer" || row.ReviewIssues != 1 || !bytes.Contains(body, []byte(`"plan_done":0`)) || bytes.Contains(body, []byte("private")) {
		t.Fatal("wrong summary shape")
	}
	if _, err := s.act(object{"action": "acknowledge_review", "id": "lead", "report": "issue", "turn": float64(0)}); err != nil {
		t.Fatal(err)
	}
	if next := a.summary(); next.Revision <= row.Revision || next.ReviewIssues != 0 || !bytes.Equal(encoded(row), body) || peer.summary() != other {
		t.Fatal("revision isolation")
	}
	a.history.finish("interrupted", "")
	a.changed(false)
	if bytes.Contains(encoded(a.summary()), []byte("plan_done")) {
		t.Fatal("finished plan leaked into next revision")
	}
}

func TestConcurrentListSnapshots(t *testing.T) {
	s := &Service{changed: make(chan struct{}), order: []string{"a"}}
	a := &conversation{s: s, id: "a"}
	s.agents = map[string]*conversation{"a": a}
	var group sync.WaitGroup
	group.Go(func() {
		for range 100 {
			s.mu.Lock()
			a.changed(a.history.chunk("agent", "x", child{}))
			s.mu.Unlock()
		}
	})
	for _, path := range []string{"/v1/agents", "/v1/agents?id=a", "/v1/agents?id=missing&second_id=a"} {
		group.Go(func() {
			for range 100 {
				rr := httptest.NewRecorder()
				s.list(rr, httptest.NewRequest("GET", path, nil))
				type transcript struct{ Messages []struct{ Text string } }
				var snap struct {
					Revision uint64
					Agents   []struct{ Revision uint64 }
					Detail   *transcript
					Second   *transcript `json:"second_detail"`
				}
				if err := json.Unmarshal(rr.Body.Bytes(), &snap); err != nil || len(snap.Agents) != 1 || snap.Revision != snap.Agents[0].Revision {
					t.Error("inconsistent snapshot")
					return
				}
				for _, detail := range []*transcript{snap.Detail, snap.Second} {
					if detail != nil && snap.Revision > 0 && (len(detail.Messages) != 1 || uint64(len(detail.Messages[0].Text)) != snap.Revision) {
						t.Error("detail out of sync")
						return
					}
				}
			}
		})
	}
	group.Wait()
}

func TestPairedDetailsAdvanceIndependently(t *testing.T) {
	s := &Service{changed: make(chan struct{}), order: []string{"a", "b"}}
	a, b := &conversation{s: s, id: "a"}, &conversation{s: s, id: "b"}
	s.agents = map[string]*conversation{"a": a, "b": b}
	get := func(query string) object {
		t.Helper()
		rr := httptest.NewRecorder()
		s.list(rr, httptest.NewRequest("GET", "/v1/agents?id=a&"+query, nil))
		var result object
		if err := json.Unmarshal(rr.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		return result
	}
	a.changed(a.history.chunk("agent", "first", child{}))
	b.changed(b.history.chunk("agent", "second", child{}))
	first := get("second_id=b")
	if obj(first["capabilities"])["paired_detail"] != true || obj(first["detail"])["id"] != "a" ||
		obj(first["second_detail"])["id"] != "b" {
		t.Fatal("expected both requested transcripts")
	}
	tails := "second_id=b&tail=1&second_tail=1&detail_since=1&second_detail_since=2"
	if idle := get(tails); idle["detail"] != nil || idle["second_detail"] != nil {
		t.Fatal("unchanged transcripts were retransmitted")
	}
	b.changed(b.history.chunk("agent", "🧭", child{}))
	if next := get(tails); next["detail"] != nil || obj(next["second_detail"])["append"] != "🧭" {
		t.Fatal("missing change on second pane only")
	}
	a.changed(a.history.chunk("agent", "A", child{}))
	b.changed(b.history.chunk("agent", "B", child{}))
	both := get(tails)
	if obj(both["detail"])["append"] != "A" || obj(both["second_detail"])["append"] != "🧭B" {
		t.Fatal("transcript offsets were mixed")
	}
	if next := get("second_id=b&second_tail=1&second_detail_since=1"); obj(next["second_detail"])["messages"] == nil {
		t.Fatal("wrong base revision must return a complete transcript")
	}
	if next := get("second_id=a"); next["second_detail"] != nil {
		t.Fatal("same conversation returned twice")
	}
}

// One active conversation advances while others retain their histories.
// Include HTTP serialization and the response buffer, excluding ACP I/O.
func BenchmarkAgentList(b *testing.B) {
	for _, n := range []int{1, 16, 32} {
		b.Run(strconv.Itoa(n), func(b *testing.B) {
			s := &Service{agents: map[string]*conversation{}, changed: make(chan struct{})}
			for i := 0; i < n; i++ {
				id := strconv.Itoa(i)
				a := &conversation{s: s, id: id, name: "Example", state: "idle", scope: scope{"Example", "/tmp/sample"}}
				s.order = append(s.order, id)
				s.agents[id] = a
				for range 128 {
					a.history.add("agent", "Previously completed turn", nil)
				}
				a.changed(false)
			}
			req := httptest.NewRequest("GET", "/v1/agents", nil)
			a := s.agents["0"]
			a.state = "running"
			b.ReportAllocs()
			for b.Loop() {
				a.changed(true)
				out := httptest.NewRecorder()
				s.list(out, req)
				if out.Code != 200 {
					b.Fatal(out.Code)
				}
				b.SetBytes(int64(out.Body.Len()))
			}
		})
	}
}

func TestRemovingWorkerInvalidatesLeadWithQueuedReport(t *testing.T) {
	dir, err := pin(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer dir.file.Close()
	s := &Service{changed: make(chan struct{}), order: []string{"lead", "worker"}}
	lead := &conversation{s: s, id: "lead", state: "running", outgoing: map[string]*delegation{}, dir: dir, send: make(chan object, 1)}
	worker := &conversation{s: s, id: "worker", state: "idle", dir: dir, send: make(chan object, 1), cancel: func() {}}
	s.agents = map[string]*conversation{"lead": lead, "worker": worker}
	if err := lead.delegate(worker, "check", false, nil); err != nil {
		t.Fatal(err)
	}
	worker.incoming.collect("result", true)
	if !worker.finish(object{"stopReason": "end_turn"}) {
		t.Fatal("worker completion")
	}
	before := lead.summary()
	if before.DelegatedTo == nil || *before.DelegatedTo != "worker" {
		t.Fatal("expected queued report")
	}
	for _, action := range []string{"end", "remove"} {
		if _, err := s.act(object{"action": action, "id": "worker", "turn": float64(worker.turn)}); err != nil {
			t.Fatal(err)
		}
	}
	if after := lead.summary(); after.DelegatedTo != nil || after.Revision <= before.Revision {
		t.Fatal("removed worker still in lead summary")
	}
	if !lead.finish(object{"stopReason": "end_turn"}) || len(lead.send) != 1 {
		t.Fatal("queued report lost")
	}
}
