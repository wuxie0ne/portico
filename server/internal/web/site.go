package web

import (
	"context"
	"io"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"

	"ade/server/internal/api"
	"ade/server/internal/host"
)

const (
	siteIdle      = 30 * time.Minute
	previewCookie = "__Secure-portico-preview"
)

// Only the browser loads these scripts. The static viewer can suggest a
// source, but enabling local scripts alone never opts into a third party.
var siteScriptSources = []string{
	"https://cdn.jsdelivr.net/npm/",
	"https://cdnjs.cloudflare.com/ajax/libs/",
	"https://unpkg.com/",
	"https://esm.sh/",
}

// An iframe can see its own URL. Never put a directory credential in it.
// Only the authenticated control route can create or release a view.
type sitePreviews struct {
	hosts *Registry
	mu    sync.Mutex
	views map[string]*siteView
}
type siteView struct {
	login                *browserLogin
	endpoint             *Endpoint
	root, rootID, secret string
	scriptSources        []string
	ctx                  context.Context
	cancel               context.CancelFunc
	expires              time.Time
	timer                *time.Timer
}

func registerSitePreviews(mux *http.ServeMux, hosts *Registry) {
	p := &sitePreviews{hosts: hosts, views: make(map[string]*siteView)}
	mux.HandleFunc("POST /api/site", p.manage)
	mux.HandleFunc("GET /preview/{id}/{file...}", p.resource)
}

// Scripted frames have an opaque origin and cannot use the Strict login
// cookie. Give them a separate, path-limited, read-only credential. Browsers
// that block this cookie must fail closed.
func siteCookie(id, secret string) *http.Cookie {
	age := int(loginLifetime.Seconds())
	if secret == "" {
		age = -1
	}
	return &http.Cookie{Name: previewCookie, Value: secret, Path: "/preview/" + id + "/",
		HttpOnly: true, Secure: true, SameSite: http.SameSiteNoneMode, MaxAge: age}
}

func (p *sitePreviews) manage(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Action, ID, Host, Root, Path string
		Scripts                      bool
		ScriptSources                []string
	}
	err := readJSON(r, 32<<10, &req)
	if !authorized(r) {
		w.WriteHeader(401)
		return
	}
	if err != nil {
		relayError(w, 400, "portico.site_invalid")
		return
	}
	login := requestLogin(r)
	if req.Action == "close" {
		p.mu.Lock()
		if v := p.views[req.ID]; v != nil && v.login == login {
			v.cancel()
			if v.secret != "" {
				http.SetCookie(w, siteCookie(req.ID, ""))
			}
		}
		p.mu.Unlock()
		w.WriteHeader(204)
		return
	}
	if req.Action != "open" || req.Root == "/" || !resourcePath(req.Root) ||
		req.Path == "" || strings.HasSuffix(req.Path, "/") || !strings.HasPrefix(api.SiteType(req.Path), "text/html") {
		relayError(w, 400, "portico.site_invalid")
		return
	}
	for i, src := range req.ScriptSources {
		if !req.Scripts || !slices.Contains(siteScriptSources, src) || slices.Contains(req.ScriptSources[:i], src) {
			relayError(w, 400, "portico.site_invalid")
			return
		}
	}
	ep := p.hosts.Endpoint(req.Host)
	if ep == nil {
		relayError(w, 410, "portico.site_unavailable")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	_, _, info, err := ep.connection(ctx, false)
	if err != nil {
		relayError(w, 502, "portico.site_unavailable")
		return
	}
	if !slices.Contains(info.Capabilities, host.FileSite) {
		relayError(w, 501, "portico.site_unsupported")
		return
	}
	probe := url.Values{"root": {req.Root}, "path": {req.Path}, "probe": {"1"}}
	res, err := ep.Do(ctx, "GET", "files/site", probe, nil, nil)
	if err != nil {
		relayError(w, 502, "portico.site_unavailable")
		return
	}
	defer res.Body.Close()
	rootID := res.Header.Get("X-Root-ID")
	home := req.Root == "~" || res.Header.Get("X-Site-Home") == "1"
	if res.StatusCode != 200 || rootID == "" || len(rootID) > 256 || (req.Scripts && home) {
		relayError(w, 403, "portico.site_invalid")
		return
	}
	if !authorized(r) || p.hosts.Endpoint(req.Host) != ep {
		relayError(w, 410, "portico.site_unavailable")
		return
	}
	id := registryID(16)
	v := &siteView{login: login, endpoint: ep, root: req.Root, rootID: rootID}
	if req.Scripts {
		v.secret = registryID(32)
		v.scriptSources = req.ScriptSources
	}
	if !p.add(id, v) {
		relayError(w, 429, "portico.site_limit")
		return
	}
	if v.secret != "" {
		http.SetCookie(w, siteCookie(id, v.secret))
	}
	entry := url.URL{Path: "/preview/" + id + "/" + req.Path}
	result := object{"id": id, "url": entry.EscapedPath(), "scriptsAllowed": !home}
	if !req.Scripts && !home {
		result["availableScriptSources"] = siteScriptSources
	}
	writeJSON(w, 200, result)
}

func (p *sitePreviews) add(id string, v *siteView) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if len(p.views) >= 64 {
		return false
	}
	v.ctx, v.cancel = context.WithCancel(v.login.ctx)
	stop := context.AfterFunc(v.endpoint.lifetime, v.cancel)
	p.views[id] = v
	v.expires = time.Now().Add(siteIdle)
	v.timer = time.AfterFunc(siteIdle, func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if v.ctx.Err() != nil {
			return
		}
		if left := time.Until(v.expires); left > 0 {
			v.timer.Reset(left)
		} else {
			v.cancel()
		}
	})
	context.AfterFunc(v.ctx, func() {
		stop()
		p.mu.Lock()
		defer p.mu.Unlock()
		v.timer.Stop()
		delete(p.views, id)
	})
	return true
}

func (p *sitePreviews) lookup(r *http.Request) *siteView {
	p.mu.Lock()
	defer p.mu.Unlock()
	v := p.views[r.PathValue("id")]
	if v == nil || v.login.host != r.Host || v.ctx.Err() != nil || !time.Now().Before(v.expires) {
		return nil
	}
	site := v.login.owner.sites[r.Host]
	name, key := site.cookie, v.login.key
	if v.secret != "" {
		name, key = previewCookie, v.secret
	}
	cookie, err := r.Cookie(name)
	if err != nil || cookie.Value != key {
		return nil
	}
	v.login.owner.mu.Lock()
	active := v.login.activeLocked()
	v.login.owner.mu.Unlock()
	if !active || v.endpoint.lifetime.Err() != nil {
		return nil
	}
	v.expires = time.Now().Add(siteIdle)
	return v
}

func (v *siteView) policy(id string) string {
	prefix := v.login.owner.sites[v.login.host].origin + "/preview/" + id + "/"
	// Never combine allow-scripts with allow-same-origin. Set sandbox on
	// responses too, even when a document is opened outside the UI.
	mode := "allow-same-origin"
	if v.secret != "" {
		mode = "allow-scripts; script-src 'unsafe-inline' " + prefix
		for _, src := range v.scriptSources {
			mode += " " + src
		}
	}
	return "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; worker-src 'none'; " +
		"img-src data: " + prefix + "; font-src data: " + prefix + "; style-src 'unsafe-inline' " + prefix + "; sandbox " + mode
}

func (p *sitePreviews) resource(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Cache-Control", "private, no-store")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Security-Policy", "default-src 'none'; sandbox; frame-ancestors 'self'")
	reject := func(code int) {
		http.Error(w, "Preview unavailable · 无法预览", code)
	}
	v := p.lookup(r)
	if v == nil {
		reject(403)
		return
	}
	file := r.PathValue("file")
	media := api.SiteType(file)
	dest := r.Header.Get("Sec-Fetch-Dest")
	if media == "" || !validSiteDestination(media, dest, v.secret != "") {
		reject(403)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 60*time.Second)
	defer cancel()
	defer context.AfterFunc(v.ctx, cancel)()
	query := url.Values{"root": {v.root}, "rootID": {v.rootID}, "path": {file}}
	res, err := v.endpoint.Do(ctx, "GET", "files/site", query, nil, http.Header{"Accept-Encoding": {"identity"}})
	if err != nil {
		reject(502)
		return
	}
	defer res.Body.Close()
	if res.StatusCode != 200 || res.Header.Get("X-Root-ID") != v.rootID || res.Header.Get("Content-Type") != media {
		reject(404)
		return
	}
	body, err := fileReader(res)
	if err != nil {
		reject(502)
		return
	}
	defer body.Close()
	if ctx.Err() != nil || v.ctx.Err() != nil {
		reject(410)
		return
	}
	h.Set("Content-Type", media)
	h.Set("Content-Security-Policy", v.policy(r.PathValue("id")))
	if r.Method == "HEAD" {
		w.WriteHeader(200)
		return
	}
	if _, err := io.Copy(w, body); err != nil {
		panic(http.ErrAbortHandler)
	}
}

func validSiteDestination(media, dest string, scripts bool) bool {
	switch dest {
	case "iframe":
		return strings.HasPrefix(media, "text/html")
	case "image":
		return strings.HasPrefix(media, "image/")
	case "style":
		return strings.HasPrefix(media, "text/css")
	case "font":
		return strings.HasPrefix(media, "font/")
	case "script":
		return scripts && strings.HasPrefix(media, "text/javascript")
	}
	return false
}
