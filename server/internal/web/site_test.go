package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"ade/server/internal/api"
	"ade/server/internal/host"
	"github.com/google/uuid"
)

func TestSitePreview(t *testing.T) {
	f := testAuth(t)
	dir := t.TempDir()
	sock := filepath.Join(dir, "ade.sock")
	reg, err := NewRegistry(dir, HostConfigs{"studio": {Socket: sock}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	registerSitePreviews(f.mux, reg)
	info := hostFixtureInfo(uuid.NewString())
	info.Capabilities = append(info.Capabilities, host.FileSite)
	listenFixture(t, sock, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/info" {
			writeJSON(w, 200, info)
			return
		}
		q := r.URL.Query()
		if r.URL.Path != "/v1/files/site" || r.Header.Get("Cookie") != "" || q.Get("root") != "/site" || len(q) != 3 {
			t.Error("untrusted request crossed the host boundary")
			w.WriteHeader(400)
			return
		}
		w.Header().Set("X-Root-ID", "root")
		if q.Get("probe") == "1" {
			return
		}
		if q.Get("rootID") != "root" {
			t.Error("lost root identity")
		}
		w.Header().Set("Content-Type", api.SiteType(q.Get("path")))
		_, _ = w.Write([]byte(q.Get("path")))
	}))
	const origin = remoteTestOrigin
	cookie := f.signIn(t, origin, f.code())
	other := f.signIn(t, origin, f.code())
	get := func(path, auth, dest string, status int) string {
		t.Helper()
		r := httptest.NewRequest("GET", origin+path, nil)
		r.Header.Set("Cookie", auth)
		r.Header.Set("Sec-Fetch-Dest", dest)
		w := httptest.NewRecorder()
		f.guard(f.mux).ServeHTTP(w, r)
		if w.Code != status || w.Header().Get("Cache-Control") != "private, no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" {
			t.Fatalf("unexpected site response: got %d, want %d", w.Code, status)
		}
		if status == 200 && !strings.HasSuffix(path, w.Body.String()) {
			t.Fatal("wrong site resource")
		}
		return w.Header().Get("Content-Security-Policy")
	}
	for _, scripts := range []bool{false, true} {
		request, _ := json.Marshal(object{"action": "open", "host": "studio", "root": "/site", "path": "a b.htm", "scripts": scripts})
		w := f.call(t, "POST", origin+"/api/site", origin, cookie, string(request), 200)
		var result struct{ ID, URL string }
		if json.Unmarshal(w.Body.Bytes(), &result) != nil || result.URL != "/preview/"+result.ID+"/a%20b.htm" {
			t.Fatal("invalid preview address")
		}
		base := "/preview/" + result.ID + "/"
		credential := cookie
		if scripts {
			c := w.Result().Cookies()[0]
			if !c.HttpOnly || !c.Secure || c.Path != base || c.SameSite != http.SameSiteNoneMode || strings.Contains(result.URL, c.Value) {
				t.Fatal("unsafe preview credential")
			}
			credential = c.Name + "=" + c.Value
			get(result.URL, cookie, "iframe", 403)
			get(base+"app.js", credential, "script", 200)
			f.call(t, "GET", origin+"/api/auth", "", credential, "", 401)
		} else {
			if len(w.Result().Cookies()) != 0 {
				t.Fatal("unexpected additional cookie")
			}
			get(base+"app.js", cookie, "script", 403)
		}
		get(result.URL, "", "iframe", 403)
		get(result.URL, other, "iframe", 403)
		get(result.URL, credential, "document", 403)
		get(base+".git/index.html", credential, "iframe", 403)
		get(base+"app.js", credential, "worker", 403)
		get(base+"theme.css", credential, "style", 200)
		policy := get(base+"pages/next.html", credential, "iframe", 200)
		if strings.Contains(policy, "allow-scripts") != scripts || strings.Contains(policy, "allow-same-origin") == scripts || !strings.Contains(policy, "default-src 'none'") {
			t.Fatal("sandbox changed")
		}
		closeBody := `{"action":"close","id":"` + result.ID + `"}`
		f.call(t, "POST", origin+"/api/site", origin, other, closeBody, 204)
		get(base+"index.html", credential, "iframe", 200)
		if scripts {
			f.call(t, "POST", origin+"/api/logout", origin, cookie, "", 204)
		} else {
			f.call(t, "POST", origin+"/api/site", origin, cookie, closeBody, 204)
		}
		get(base+"index.html", credential, "iframe", 403)
	}
}

func TestSiteRequiresCapability(t *testing.T) {
	f := testAuth(t)
	dir := t.TempDir()
	sock := filepath.Join(dir, "old.sock")
	reg, err := NewRegistry(dir, HostConfigs{"old": {Socket: sock}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer reg.Close()
	registerSitePreviews(f.mux, reg)
	listenFixture(t, sock, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/info" {
			t.Error("site request sent to old host")
		}
		writeJSON(w, 200, hostFixtureInfo(uuid.NewString()))
	}))
	cookie := f.signIn(t, localTestOrigin, f.code())
	body := `{"action":"open","host":"old","root":"~/report","path":"index.html"}`
	w := f.call(t, "POST", localTestOrigin+"/api/site", localTestOrigin, cookie, body, 501)
	if w.Body.String() != "portico.site_unsupported" {
		t.Fatal("missing upgrade guidance")
	}
}
