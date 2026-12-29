package web

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestWorkspaceInbox(t *testing.T) {
	f := testAuth(t)
	path := filepath.Join(t.TempDir(), "registry")
	registerInbox(f.mux, path)
	cookie := f.signIn(t, remoteTestOrigin, f.code())
	url := remoteTestOrigin + "/api/plannotator/threads/msg_one"
	f.call(t, "GET", url, "", "", "", 401)
	f.call(t, "POST", url+"/reply", localTestOrigin, cookie, "{}", 403)
	f.call(t, "GET", url, "", cookie, "", 503)

	inbox := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		for _, name := range []string{"Cookie", "Origin", "Authorization"} {
			if r.Header.Get(name) != "" {
				t.Errorf("forwarded %s", name)
			}
		}
		switch r.URL.Path {
		case "/api/inbox/health":
			fmt.Fprint(w, `{"ok":true,"app":"plannotator-inbox","version":"0.29.60","pid":3,"serverSession":"private"}`)
		case "/api/inbox/threads/msg_one":
			fmt.Fprint(w, `{"serverSession":"private","thread":{"thread_id":"msg_one","project":{"root":"private"},"messages":[{"seq":2,"id":"msg_one","author":{"kind":"agent","session":"private"},"attachments":[{"path":"private"}]}]}}`)
		case "/api/inbox/messages/msg_one/reply":
			var data object
			if r.Method != "POST" || json.NewDecoder(r.Body).Decode(&data) != nil || len(data) != 5 || data["serverSession"] != "private" || data["words"] != "hello" || data["seen_through_seq"] != float64(2) {
				t.Error("unexpected reply")
			}
			fmt.Fprint(w, `{"reply":{"author":{"kind":"person"},"thread_id":"msg_one"}}`)
		case "/api/inbox/attachments/att_one/view":
			fmt.Fprint(w, `{"serverSession":"private","attachment":{"id":"att_one","sent_sha256":"original"},"text":"private","content_sha256":"replacement"}`)
		default:
			t.Errorf("unexpected upstream path %s", r.URL.Path)
		}
	}))
	defer inbox.Close()
	registry := func(session string) {
		data := fmt.Sprintf(`{"version":"0.29.60","port":%d,"pid":3,"serverSession":%q,"token":"private"}`, inbox.Listener.Addr().(*net.TCPAddr).Port, session)
		if err := os.WriteFile(path, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	registry("expired")
	f.call(t, "GET", url, "", cookie, "", 503)
	registry("private")
	f.call(t, "GET", remoteTestOrigin+"/api/plannotator/attachments/att_one", "", cookie, "", 502)
	response := f.call(t, "GET", url, "", cookie, "", 200)
	var thread inboxThread
	if strings.Contains(response.Body.String(), "private") || response.Header().Get("Cache-Control") != "no-store" || json.Unmarshal(response.Body.Bytes(), &thread) != nil || thread.Revision == "" {
		t.Fatal("unsafe thread projection")
	}
	for rev, status := range map[string]int{"stale": 409, thread.Revision: 200} {
		body := fmt.Sprintf(`{"revision":%q,"words":"hello","key":"12345678-1234-1234-1234-123456789abc","approval":true,"to":"another"}`, rev)
		f.call(t, "POST", url+"/reply", remoteTestOrigin, cookie, body, status)
	}
}

func TestReaderLoginAndIsolation(t *testing.T) {
	f := testAuth(t)
	path := remoteTestOrigin + "/api/plannotator/reader"
	cookie := f.signIn(t, remoteTestOrigin, f.code())
	f.mux.HandleFunc("GET /api/plannotator/reader", serveReader)
	f.call(t, "GET", remoteTestOrigin+"/api/plannotator/threads", "", cookie, "", 404)
	f.call(t, "GET", path, "", "", "", 401)
	r := httptest.NewRequest("GET", path, nil)
	r.Header.Set("Cookie", cookie)
	res := httptest.NewRecorder()
	f.guard(f.mux).ServeHTTP(res, r)
	if res.Code != 200 {
		t.Fatalf("reader status %d", res.Code)
	}
	h := res.Header()
	if h.Get("Cache-Control") != "no-store" || h.Get("Referrer-Policy") != "no-referrer" || h.Get("Access-Control-Allow-Origin") != "" {
		t.Fatal("private reader page must remain local")
	}
	policy := h.Get("Content-Security-Policy")
	if !strings.Contains(policy, "default-src 'none'") || !strings.Contains(policy, "sandbox allow-scripts;") || strings.Contains(policy, "allow-same-origin") || !strings.Contains(policy, "frame-ancestors 'self'") || strings.Contains(policy, "connect-src") {
		t.Fatalf("unexpected reader policy %s", policy)
	}
	if !strings.Contains(res.Body.String(), "/reader.bundle.js") || strings.Contains(res.Body.String(), "private") {
		t.Fatal("expected empty reader shell")
	}
}
