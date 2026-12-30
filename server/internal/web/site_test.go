package web

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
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
			if q.Get("path") == "home.html" {
				w.Header().Set("X-Site-Home", "1")
			}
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
	const jsDelivr = "https://cdn.jsdelivr.net/npm/"
	open := func(path string, scripts bool, sources []string, status int) *httptest.ResponseRecorder {
		t.Helper()
		request, _ := json.Marshal(object{"action": "open", "host": "studio", "root": "/site", "path": path, "scripts": scripts, "scriptSources": sources})
		return f.call(t, "POST", origin+"/api/site", origin, cookie, string(request), status)
	}
	open("a.htm", false, []string{jsDelivr}, 400)
	for _, sources := range [][]string{{jsDelivr, jsDelivr}, {jsDelivr, "https://unknown.example/"}, {"https://cdn.jsdelivr.net/"}, {jsDelivr + "; connect-src *"}} {
		open("a.htm", true, sources, 400)
	}
	open("home.html", true, []string{jsDelivr}, 403)
	home := open("home.html", false, nil, 200)
	if !strings.Contains(home.Body.String(), `"scriptsAllowed":false`) || strings.Contains(home.Body.String(), jsDelivr) {
		t.Fatal("offered scripts for the account home")
	}
	for _, mode := range []struct {
		scripts bool
		sources []string
	}{{false, nil}, {true, nil}, {true, []string{jsDelivr}}} {
		scripts := mode.scripts
		w := open("a b.htm", scripts, mode.sources, 200)
		var result struct {
			ID, URL                string
			AvailableScriptSources []string
		}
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
			if !slices.Contains(result.AvailableScriptSources, jsDelivr) {
				t.Fatal("preview did not advertise supported script sources")
			}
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
		want := "script-src 'unsafe-inline' " + origin + base
		if len(mode.sources) > 0 {
			want += " " + jsDelivr
		}
		if scripts && !strings.HasSuffix(policy, "; "+want) || strings.Contains(policy, jsDelivr) != (len(mode.sources) > 0) || strings.Contains(policy, "connect-src") {
			t.Fatalf("unexpected script permissions: %s", policy)
		}
		closeBody := `{"action":"close","id":"` + result.ID + `"}`
		f.call(t, "POST", origin+"/api/site", origin, other, closeBody, 204)
		get(base+"index.html", credential, "iframe", 200)
		if len(mode.sources) > 0 {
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
