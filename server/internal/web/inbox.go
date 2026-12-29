package web

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"
)

// Project only display fields. The registry also holds an MCP token and
// upstream messages include local paths and harness session identifiers.
type inboxInstance struct {
	Port          int
	PID           int
	Version       string
	ServerSession string
}

type inboxRow struct {
	ID      string `json:"thread_id"`
	Subject string `json:"subject"`
	Name    string `json:"thread_name"`
	Project struct {
		Name string `json:"name"`
	} `json:"project"`
	Last  string `json:"last_at"`
	Count int    `json:"message_count"`
}
type inboxFile struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"`
	Hash string `json:"sent_sha256"`
}
type inboxMessage struct {
	ID      string `json:"id"`
	Seq     int    `json:"seq"`
	Body    string `json:"body"`
	Words   string `json:"own_words"`
	Created string `json:"created_at"`
	Author  struct {
		Kind string `json:"kind"`
		Name string `json:"name"`
		Host string `json:"host"`
	} `json:"author"`
	Files []inboxFile `json:"attachments"`
}
type inboxThread struct {
	inboxRow
	Messages []inboxMessage `json:"messages"`
	Revision string         `json:"revision"`
	Target   string         `json:"target"`
}

var inboxHTTP = &http.Client{
	Transport:     &http.Transport{IdleConnTimeout: 30 * time.Second},
	Timeout:       8 * time.Second,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

func (i inboxInstance) request(r *http.Request, path string, post object, out any) bool {
	method := http.MethodGet
	var body io.Reader
	if post != nil {
		method = http.MethodPost
		post["serverSession"] = i.ServerSession
		data, err := json.Marshal(post)
		if err != nil || !authorized(r) {
			return false
		}
		body = bytes.NewReader(data)
	}
	req, err := http.NewRequestWithContext(r.Context(), method, fmt.Sprintf("http://127.0.0.1:%d/api/inbox/%s", i.Port, path), body)
	if err != nil {
		return false
	}
	if post != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := inboxHTTP.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return false
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20+1))
	if err != nil || len(data) > 8<<20 {
		return false
	}
	var envelope struct{ ServerSession string }
	if post == nil && (json.Unmarshal(data, &envelope) != nil || envelope.ServerSession != i.ServerSession) {
		return false
	}
	return json.Unmarshal(data, out) == nil
}

func connectInbox(r *http.Request, path string) (i inboxInstance, ok bool) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0077 != 0 || info.Size() > 65536 {
		return
	}
	if json.NewDecoder(io.LimitReader(f, 65536)).Decode(&i) != nil || i.Port < 1 || i.Port > 65535 || i.PID <= 0 || i.Version != "0.29.60" || i.ServerSession == "" {
		return
	}
	var health struct {
		OK           bool
		App, Version string
		PID          int
	}
	return i, i.request(r, "health", nil, &health) && health.OK && health.App == "plannotator-inbox" && health.Version == i.Version && health.PID == i.PID
}

var inboxID = regexp.MustCompile("^msg_[A-Za-z0-9]+$")
var attachmentID = regexp.MustCompile("^att_[A-Za-z0-9]+$")

func (i inboxInstance) thread(r *http.Request, id string) *inboxThread {
	var data struct{ Thread inboxThread }
	if !inboxID.MatchString(id) || !i.request(r, "threads/"+id, nil, &data) || data.Thread.ID != id || len(data.Thread.Messages) == 0 {
		return nil
	}
	t := &data.Thread
	t.Target = ""
	for _, m := range t.Messages {
		if m.Author.Kind == "agent" && inboxID.MatchString(m.ID) {
			t.Target = m.ID
		}
	}
	t.Revision = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s/%s/%s/%d", i.ServerSession, id, t.Target, t.Messages[len(t.Messages)-1].Seq))))
	return t
}

func registerInbox(mux *http.ServeMux, path string) {
	mux.HandleFunc("GET /api/plannotator/reader", serveReader)
	handle := func(pattern string, fn func(inboxInstance, *http.Request) (any, int)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			i, ok := connectInbox(r, path)
			if !ok {
				writeJSON(w, 503, nil)
				return
			}
			data, status := fn(i, r)
			writeJSON(w, status, data)
		})
	}
	handle("GET /api/plannotator/threads", func(i inboxInstance, r *http.Request) (any, int) {
		var list struct {
			Sections []struct{ Threads []inboxRow }
		}
		if !i.request(r, "threads", nil, &list) {
			return nil, 502
		}
		rows := []inboxRow{}
		for _, s := range list.Sections {
			for _, row := range s.Threads {
				if inboxID.MatchString(row.ID) {
					rows = append(rows, row)
				}
			}
		}
		return rows, 200
	})
	handle("GET /api/plannotator/threads/{id}", func(i inboxInstance, r *http.Request) (any, int) {
		t := i.thread(r, r.PathValue("id"))
		if t == nil {
			return nil, 502
		}
		return t, 200
	})
	handle("GET /api/plannotator/attachments/{id}", func(i inboxInstance, r *http.Request) (any, int) {
		id := r.PathValue("id")
		var view struct {
			Attachment inboxFile
			Text       *string
			Hash       string `json:"content_sha256"`
		}
		if !attachmentID.MatchString(id) || !i.request(r, "attachments/"+id+"/view?version=sent", nil, &view) || view.Attachment.ID != id || view.Text == nil || view.Hash == "" || view.Hash != view.Attachment.Hash {
			return nil, 502
		}
		return object{"text": view.Text, "hash": view.Hash}, 200
	})
	handle("POST /api/plannotator/threads/{id}/reply", sendInboxReply)
}

func sendInboxReply(i inboxInstance, r *http.Request) (any, int) {
	var input struct{ Revision, Words, Key string }
	if readJSON(r, 128<<10, &input) != nil || strings.TrimSpace(input.Words) == "" || len(input.Key) != 36 {
		return nil, 400
	}
	t := i.thread(r, r.PathValue("id"))
	if t == nil || t.Target == "" || t.Revision != input.Revision {
		return nil, 409
	}
	var result struct {
		Reply struct {
			Thread string `json:"thread_id"`
			Author struct{ Kind string }
		}
	}
	if !i.request(r, "messages/"+t.Target+"/reply", object{
		"words": input.Words, "questions": []string{}, "seen_through_seq": t.Messages[len(t.Messages)-1].Seq, "idempotency_key": input.Key,
	}, &result) || result.Reply.Thread != t.ID || result.Reply.Author.Kind != "person" {
		return nil, 502
	}
	return object{"sent": true}, 200
}
