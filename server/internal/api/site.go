package api

import (
	"io/fs"
	"path"
	"strings"
)

// Keep the allowlist identical at both ends of the relay, independent of the
// system MIME database. A site may include source archives and credentials.
var siteTypes = map[string]string{
	".html":  "text/html; charset=utf-8",
	".htm":   "text/html; charset=utf-8",
	".css":   "text/css; charset=utf-8",
	".js":    "text/javascript; charset=utf-8",
	".mjs":   "text/javascript; charset=utf-8",
	".png":   "image/png",
	".jpg":   "image/jpeg",
	".jpeg":  "image/jpeg",
	".gif":   "image/gif",
	".svg":   "image/svg+xml",
	".webp":  "image/webp",
	".avif":  "image/avif",
	".ico":   "image/x-icon",
	".woff":  "font/woff",
	".woff2": "font/woff2",
	".ttf":   "font/ttf",
	".otf":   "font/otf",
}

// SitePath maps a directory URL only to its index document.
func SitePath(name string) string {
	if name == "" || strings.HasSuffix(name, "/") {
		return name + "index.html"
	}
	return name
}

// SiteType returns an empty string for a disallowed site-relative path.
func SiteType(name string) string {
	name = SitePath(name)
	if !fs.ValidPath(name) || len(name) > 4095 || strings.ContainsAny(name, "\x00\\") ||
		strings.HasPrefix(name, ".") || strings.Contains(name, "/.") {
		return ""
	}
	return siteTypes[strings.ToLower(path.Ext(name))]
}
