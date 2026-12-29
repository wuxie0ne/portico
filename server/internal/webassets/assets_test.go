package webassets

import (
	"compress/gzip"
	"io"
	"net/http/httptest"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

func TestBundleAndCache(t *testing.T) {
	base := fstest.MapFS{
		"index.html": {Data: []byte(`<!-- bundle --><link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css"><!-- /bundle -->`)},
		"a.css":      {Data: []byte("p{color:red}")},
		"b.css":      {Data: []byte("p{color:blue}")},
	}
	dev := fstest.MapFS{"config.json": {Data: []byte("private")}}
	h, err := New(base, dev)
	if err != nil {
		t.Fatal(err)
	}
	page := httptest.NewRecorder()
	page.Header().Set("Vary", "Cookie")
	h.ServeHTTP(page, httptest.NewRequest("GET", "/", nil))
	if strings.Join(page.Header().Values("Vary"), ",") != "Cookie,Accept-Encoding" {
		t.Fatal("lost login-dependent page policy")
	}
	get := func(url, key, value string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", url, nil)
		if key != "" {
			r.Header.Set(key, value)
		}
		h.ServeHTTP(w, r)
		return w
	}
	bundle := func() string {
		ref := regexp.MustCompile(`/a.css\?bundle=[a-f0-9]{24}`).FindString(get("/", "", "").Body.String())
		if ref == "" {
			t.Fatal("no bundle")
		}
		return ref
	}
	url := bundle()
	w := get(url, "Accept-Encoding", "gzip")
	z, err := gzip.NewReader(w.Body)
	if err != nil {
		t.Fatal(err)
	}
	defer z.Close()
	b, err := io.ReadAll(z)
	if err != nil || !strings.Contains(string(b), "p{color:red}") || !strings.Contains(string(b), "p{color:blue}") || !strings.Contains(w.Header().Get("Cache-Control"), "immutable") {
		t.Fatal("bad bundle")
	}
	if get(url, "If-None-Match", w.Header().Get("ETag")).Code != 304 || get(url, "Range", "bytes=0-1").Code != 206 {
		t.Fatal("conditional transfer failed")
	}
	dev["b.css"] = &fstest.MapFile{Data: []byte("p{color:green}")}
	if bundle() == url || get(url, "", "").Header().Get("Cache-Control") != "no-cache" {
		t.Fatal("stale version cached")
	}
	if get("/config.json", "", "").Code != 404 {
		t.Fatal("exposed non-public file")
	}
}

func TestPrecompressedRuntime(t *testing.T) {
	h, err := New(fstest.MapFS{"index.html": {}, "ghostty.wasm": {Data: []byte("raw")}, "ghostty.wasm.br": {Data: []byte("encoded")}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	for header, want := range map[string]string{"gzip, br": "encoded", "br;q=0": "raw", "": "raw"} {
		r := httptest.NewRequest("GET", "/ghostty.wasm", nil)
		r.Header.Set("Accept-Encoding", header)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Body.String() != want || (w.Header().Get("Content-Encoding") == "br") != (want == "encoded") {
			t.Fatal(header)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest("GET", "/ghostty.wasm.br", nil))
	if w.Code != 404 {
		t.Fatal("sidecar exposed")
	}
}

func TestSandboxedReaderAssets(t *testing.T) {
	js, _ := asset([]byte("export {}")).compressed()
	css, _ := asset([]byte("body{}")).compressed()
	h, err := New(fstest.MapFS{
		"index.html":                  {Data: []byte("index")},
		"app.bundle.js":               {Data: []byte("application")},
		"reader.bundle.js.gz":         {Data: js},
		"reader.bundle.css.gz":        {Data: css},
		"reader-chunk-AB2C3456.js.gz": {Data: js},
		"reader-asset-12345678.woff2": {Data: []byte("font")},
		"inter.woff2":                 {Data: []byte("shared")},
		"mono.woff2":                  {Data: []byte("terminal")},
		"reader-secret.js":            {Data: []byte("other")},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	get := func(url, encoding, key, value string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest("GET", url, nil)
		r.Header.Set("Origin", "null")
		r.Header.Set("Accept-Encoding", encoding)
		if key != "" {
			r.Header.Set(key, value)
		}
		h.ServeHTTP(w, r)
		return w
	}
	for _, tc := range []struct {
		url, mime, body string
		immutable       bool
	}{
		{"/reader.bundle.js", "text/javascript", "export {}", false},
		{"/reader.bundle.css", "text/css; charset=utf-8", "body{}", false},
		{"/reader-chunk-AB2C3456.js", "text/javascript", "export {}", true},
		{"/reader-asset-12345678.woff2", "font/woff2", "font", true},
		{"/inter.woff2", "font/woff2", "shared", false},
	} {
		w := get(tc.url, "gzip;q=0", "", "")
		headers := w.Header()
		if w.Code != 200 || w.Body.String() != tc.body || headers.Get("Content-Type") != tc.mime ||
			headers.Get("Access-Control-Allow-Origin") != "*" || headers.Get("Access-Control-Allow-Credentials") != "" ||
			strings.Contains(headers.Get("Cache-Control"), "immutable") != tc.immutable {
			t.Errorf("reader response %s %d %v", tc.url, w.Code, headers)
		}
		if next := get(tc.url, "gzip", "If-None-Match", headers.Get("ETag")); next.Code != 304 || next.Header().Get("Access-Control-Allow-Origin") != "*" {
			t.Errorf("cannot revalidate %s", tc.url)
		}
	}
	if compressed := get("/reader.bundle.js", "gzip", "", ""); compressed.Header().Get("Content-Encoding") != "gzip" || compressed.Body.String() != string(js) {
		t.Fatal("did not serve the embedded gzip representation")
	}
	if part := get("/reader.bundle.js", "gzip", "Range", "bytes=1-2"); part.Code != 206 || part.Body.String() != "xp" {
		t.Fatal("did not serve identity range")
	}
	for _, url := range []string{"/", "/app.bundle.js", "/reader-secret.js", "/reader.bundle.js.gz", "/mono.woff2"} {
		w := get(url, "", "", "")
		if w.Header().Get("Access-Control-Allow-Origin") != "" || (strings.HasSuffix(url, ".gz") && w.Code != 404) {
			t.Errorf("exposed %s", url)
		}
	}
}
