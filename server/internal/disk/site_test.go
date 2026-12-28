package disk

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"

	"golang.org/x/sys/unix"
)

func siteRoute(root, path, id string) string {
	q := url.Values{"root": {root}, "path": {path}}
	if id == "" {
		q.Set("probe", "1")
	} else {
		q.Set("rootID", id)
	}
	return "files/site?" + q.Encode()
}

func TestSiteResources(t *testing.T) {
	mux, dir := fixture(t)
	must(t, os.Mkdir(dir+"/pages", 0700))
	put(t, dir+"/index.html", "<a href='pages/'>Next</a>")
	put(t, dir+"/pages/index.html", "next")
	w := request(t, mux, siteRoute("~", "index.html", ""), nil, 200)
	id := w.Header().Get("X-Root-ID")
	if id == "" || w.Header().Get("X-Site-Home") != "1" || w.Body.Len() != 0 || !strings.HasPrefix(w.Header().Get("Content-Type"), "text/html") {
		t.Fatal("probe must return entry metadata only")
	}
	for _, test := range []struct{ path, contentType string }{
		{"页面 #1.htm", "text/html"}, {"a.css", "text/css"}, {"app.mjs", "text/javascript"},
		{"icon.SVG", "image/svg+xml"}, {"title.woff2", "font/woff2"},
	} {
		put(t, dir+"/"+test.path, "asset")
		w = request(t, mux, siteRoute(dir, test.path, id), nil, 200)
		if !strings.HasPrefix(w.Header().Get("Content-Type"), test.contentType) || w.Body.String() != "asset" ||
			w.Header().Get("X-Content-Type-Options") != "nosniff" || w.Header().Get("X-Root-ID") != id || w.Header().Get("X-Site-Home") != "1" {
			t.Fatalf("unexpected resource %s", test.path)
		}
	}
	w = request(t, mux, siteRoute(dir, "pages/", id), nil, 200)
	if w.Body.String() != "next" {
		t.Fatal("missing directory index")
	}
	put(t, dir+"/big.png", strings.Repeat("1234", previewLimit))
	r := httptest.NewRequest(http.MethodGet, "/v1/"+siteRoute(dir, "big.png", id), nil)
	r.Header.Set("Range", "bytes=1-3")
	w = httptest.NewRecorder()
	mux.ServeHTTP(w, r)
	if w.Code != 206 || w.Body.String() != "234" {
		t.Fatal("range read failed")
	}
}

func TestSiteRootAndResourceBoundaries(t *testing.T) {
	mux, dir := fixture(t)
	root := dir + "/out"
	must(t, os.Mkdir(root, 0700))
	put(t, root+"/index.html", "original")
	put(t, dir+"/outside.js", "private")
	must(t, os.Symlink(root, dir+"/alias"))
	must(t, os.Symlink(dir+"/outside.js", root+"/escape.js"))
	must(t, os.Link(dir+"/outside.js", root+"/linked.js"))
	must(t, unix.Mkfifo(root+"/pipe.js", 0600))
	must(t, os.Mkdir(root+"/folder", 0700))
	probe := request(t, mux, siteRoute("~/out", "", ""), nil, 200)
	if probe.Header().Get("X-Site-Home") != "" {
		t.Fatal("site subfolder treated as the home directory")
	}
	id := probe.Header().Get("X-Root-ID")
	for _, path := range []string{"/index.html", "../outside.js", "folder//x.css", "a\\x.js", "a\x00.js"} {
		request(t, mux, siteRoute(root, path, id), nil, 400)
	}
	for _, path := range []string{".env.js", "a/.git/site.css", "app.js.map", "settings.yml", "config.json", "escape.js", "linked.js", "pipe.js"} {
		request(t, mux, siteRoute(root, path, id), nil, 403)
	}
	request(t, mux, siteRoute(root, "folder/", id), nil, 404)
	request(t, mux, siteRoute(dir+"/alias", "", ""), nil, 403)
	request(t, mux, siteRoute("/", "", ""), nil, 403)
	request(t, mux, siteRoute("out", "", ""), nil, 400)
	request(t, mux, siteRoute(root, "", id)+"&path=index.html", nil, 400)
	request(t, mux, siteRoute(root, "", id)+"&probe=1", nil, 400)
	request(t, mux, "files/site?root=~&path=index.html", nil, 400)
	must(t, os.Rename(root, dir+"/old"))
	must(t, os.Mkdir(root, 0700))
	put(t, root+"/index.html", "replaced")
	request(t, mux, siteRoute(root, "index.html", id), nil, 412)
}
