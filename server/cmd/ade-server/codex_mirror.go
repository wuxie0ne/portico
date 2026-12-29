package main

import (
	"encoding/json"
	"strings"
	"sync"
	"time"
)

// Observe only the thread selected by the interactive client. In particular,
// thread/started can also describe a child agent, and resumed history must
// never be treated as a new answer.
type codexMirror struct {
	mu                          sync.Mutex
	pending, thread, turn, item string
	text                        strings.Builder
	final                       string
	last                        time.Time
	flush                       *time.Timer
	out                         chan map[string]string
	done                        chan struct{}
}

func newCodexMirror(socket string) *codexMirror {
	m := &codexMirror{out: make(chan map[string]string, 8), done: make(chan struct{})}
	go func() {
		defer close(m.done)
		for event := range m.out {
			sendReply(socket, event)
		}
	}()
	return m
}

func (m *codexMirror) close() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.reset()
	close(m.out)
	select {
	case <-m.done:
	case <-time.After(1200 * time.Millisecond):
	}
}

// A slow or unavailable reader must never stall the CLI. Leave slots for
// completion and cancellation when dropping intermediate snapshots.
func (m *codexMirror) send(id, text string, preview bool) {
	event := map[string]string{"agent": "codex", "session": m.thread, "text": text}
	if preview {
		if text != "" && len(m.out) >= 2 {
			return
		}
		event["previewID"] = id
	} else if id != "" {
		event["id"] = id
	}
	select {
	case m.out <- event:
	default:
	}
}

func (m *codexMirror) reset() {
	if m.flush != nil {
		m.flush.Stop()
		m.flush = nil
	}
	if m.item != "" {
		m.send(m.item, "", true)
	}
	m.turn, m.item, m.final = "", "", ""
	m.text.Reset()
	m.last = time.Time{}
}

func (m *codexMirror) request(data []byte) {
	var q struct {
		Params struct {
			Ephemeral    bool
			ThreadSource string
		}
		Method string
		ID     json.RawMessage
	}
	if json.Unmarshal(data, &q) != nil || len(q.ID) == 0 {
		return
	}
	if q.Params.Ephemeral || (q.Params.ThreadSource != "" && q.Params.ThreadSource != "user") {
		return
	}
	switch q.Method {
	case "thread/start", "thread/resume", "thread/fork":
		m.mu.Lock()
		m.pending = string(q.ID)
		m.mu.Unlock()
	}
}

func (m *codexMirror) observe(data []byte) {
	var e struct {
		Method string
		ID     json.RawMessage
		Result struct{ Thread struct{ ID string } }
		Params struct {
			ThreadID, TurnID, ItemID, Delta string
			Item                            struct{ Type, ID, Phase, Text string }
			Turn                            struct{ ID, Status string }
		}
	}
	if json.Unmarshal(data, &e) != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.pending != "" && e.Method == "" && string(e.ID) == m.pending {
		m.pending = ""
		if id := e.Result.Thread.ID; id != "" {
			m.reset()
			m.thread = id
			m.send("", "", false)
		}
		return
	}
	p := e.Params
	if m.thread == "" || p.ThreadID != m.thread {
		return
	}
	switch e.Method {
	case "turn/started":
		m.reset()
		m.turn = p.Turn.ID
	case "turn/completed":
		if m.turn == "" || m.turn != p.Turn.ID {
			return
		}
		if p.Turn.Status == "completed" && m.final != "" {
			m.send(m.turn, m.final, false)
			m.item = ""
		}
		m.reset()
	case "item/started", "item/agentMessage/delta", "item/completed":
		if m.turn == "" || m.turn != p.TurnID {
			return
		}
		switch e.Method {
		case "item/started":
			if p.Item.Type != "agentMessage" || p.Item.ID == "" || p.Item.Phase != "final_answer" {
				return
			}
			if m.flush != nil {
				m.flush.Stop()
				m.flush = nil
			}
			m.item = p.Item.ID
			m.text.Reset()
			m.final = ""
			m.last = time.Time{}
			m.add(p.Item.Text)
		case "item/agentMessage/delta":
			if m.item != "" && m.item == p.ItemID && m.final == "" {
				m.add(p.Delta)
			}
		case "item/completed":
			if p.Item.Type != "agentMessage" || (p.Item.Phase != "final_answer" && p.Item.Phase != "") {
				return
			}
			if len(p.Item.Text) <= 256<<10 && strings.TrimSpace(p.Item.Text) != "" {
				m.final = p.Item.Text
			}
		}
	}
}

func (m *codexMirror) add(delta string) {
	if m.text.Len()+len(delta) > 256<<10 {
		m.reset()
		return
	}
	m.text.WriteString(delta)
	if m.flush != nil || strings.TrimSpace(m.text.String()) == "" {
		return
	}
	if delay := 120*time.Millisecond - time.Since(m.last); delay > 0 {
		// Flush the trailing chunk even if generation pauses here.
		var timer *time.Timer
		timer = time.AfterFunc(delay, func() {
			m.mu.Lock()
			defer m.mu.Unlock()
			if m.flush == timer {
				m.flush = nil
				m.show()
			}
		})
		m.flush = timer
		return
	}
	m.show()
}

func (m *codexMirror) show() {
	m.send(m.item, m.text.String(), true)
	m.last = time.Now()
}
