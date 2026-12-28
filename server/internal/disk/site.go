package disk

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"ade/server/internal/api"
	"golang.org/x/sys/unix"
)

// Browser page loads can burst past the four interactive file slots. Bound
// the total number admitted and let a smaller set stream independently.
func siteHandler() http.HandlerFunc {
	queue := &service{slots: make(chan struct{}, 64)}
	active := make(chan struct{}, 8)
	return queue.serve(func(w http.ResponseWriter, r *http.Request) (object, error) {
		select {
		case active <- struct{}{}:
			defer func() { <-active }()
		case <-r.Context().Done():
			return nil, r.Context().Err()
		}
		return nil, serveSite(w, r)
	})
}

func serveSite(w http.ResponseWriter, r *http.Request) error {
	q, err := url.ParseQuery(r.URL.RawQuery)
	probe := q.Get("probe") == "1"
	if err != nil || len(q) != 3 || len(q["root"]) != 1 || len(q["path"]) != 1 ||
		(probe && len(q["probe"]) != 1) || (!probe && (len(q["rootID"]) != 1 || q.Get("rootID") == "")) {
		return httpError(400)
	}
	raw := q.Get("root")
	if !filepath.IsAbs(raw) && raw != "~" && !strings.HasPrefix(raw, "~/") {
		return httpError(400)
	}
	root, err := resolve(raw, false)
	if err != nil {
		return err
	}
	if root == "/" || strings.Contains(root, "/.") {
		return httpError(403)
	}
	path := api.SitePath(q.Get("path"))
	if filepath.IsAbs(path) || !validPath(path) {
		return httpError(400)
	}
	media := api.SiteType(path)
	if media == "" {
		return httpError(403)
	}
	dir, err := openPath(root, unix.O_PATH|unix.O_DIRECTORY)
	if err != nil {
		return err
	}
	defer dir.Close()
	stRoot, err := info(dir)
	if err != nil {
		return err
	}
	id := identity(stRoot)
	// A clean rebuild can reuse the inode of a deleted directory. Include
	// its birth time where available, since normal edits change ctime.
	var sx unix.Statx_t
	if unix.Statx(fileno(dir), "", unix.AT_EMPTY_PATH, unix.STATX_BTIME, &sx) == nil && sx.Mask&unix.STATX_BTIME != 0 {
		id += ":" + strconv.FormatInt(time.Unix(sx.Btime.Sec, int64(sx.Btime.Nsec)).UnixNano(), 10)
	}
	if !probe && q.Get("rootID") != id {
		return httpError(412)
	}
	// Resolve relative to the same directory descriptor we just checked.
	// Never follow a link, cross a mount or open a device for reading.
	entry, err := confined(fileno(dir), path, unix.O_PATH, true)
	if err != nil {
		return err
	}
	defer entry.Close()
	file, st, err := pinned(entry)
	if err != nil {
		return err
	}
	defer file.Close()
	if st.Nlink != 1 {
		return httpError(403)
	}
	if err := r.Context().Err(); err != nil {
		return err
	}
	h := w.Header()
	h.Set("X-Root-ID", id)
	// The gateway restricts scripting for the account home directory.
	// Check directory identity as well as spelling to cover bind mounts.
	home, homeErr := os.UserHomeDir()
	var homeStat unix.Stat_t
	if homeErr != nil || root == home || unix.Stat(home, &homeStat) != nil ||
		homeStat.Dev == stRoot.Dev && homeStat.Ino == stRoot.Ino {
		h.Set("X-Site-Home", "1")
	}
	h.Set("Content-Type", media)
	h.Set("Cache-Control", "private, no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	if probe {
		w.WriteHeader(http.StatusOK)
		return nil
	}
	http.ServeContent(w, r, path, time.Time{}, file)
	return nil
}
