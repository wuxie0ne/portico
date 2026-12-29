package web

import (
	"io"
	"net/http"
)

// Keep reviewer CSS, scripts, storage and shortcuts out of the terminal page.
// The frame starts empty. Its sole input is a snapshot over a private port.
// Unlike shared site previews it has no authenticated subresources.
const readerPolicy = "default-src 'none'; sandbox allow-scripts; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src data: blob:; worker-src blob:"

const readerPage = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Plannotator</title><link rel="stylesheet" crossorigin="anonymous" href="/reader.bundle.css">
<script type="module" crossorigin="anonymous" src="/reader.bundle.js"></script></head>
<body><div id="root"></div></body></html>`

func serveReader(w http.ResponseWriter, r *http.Request) {
	h := w.Header()
	h.Set("Content-Security-Policy", readerPolicy)
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-store")
	_, _ = io.WriteString(w, readerPage)
}
