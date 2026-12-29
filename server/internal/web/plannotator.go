package web

import (
	"errors"
	"net/url"
	"strconv"
	"strings"

	"ade/server/internal/access"
)

// Inbox is a browser destination. The gateway never dials it or supplies
// credentials. Only the operator can add an origin to the frame policy.
type Inbox struct {
	Name   string `json:"name"`
	Origin string `json:"origin"`
	Embed  bool   `json:"embed"`
}

func validateInboxes(entries []Inbox, gateway string) error {
	invalid := errors.New("invalid ade_plannotator entry: use a unique name and a separate HTTPS origin or http://localhost:port")
	if len(entries) > 16 {
		return invalid
	}
	public, _ := url.Parse(gateway)
	names, origins := map[string]bool{}, map[string]bool{}
	for i := range entries {
		e := &entries[i]
		e.Name = machineLabel(e.Name)
		if e.Name == "" || names[e.Name] {
			return invalid
		}
		names[e.Name] = true
		raw := strings.TrimSuffix(e.Origin, "/")
		if strings.HasPrefix(raw, "http://localhost:") {
			s := strings.TrimPrefix(raw, "http://localhost:")
			port, err := strconv.ParseUint(s, 10, 16)
			if err != nil || port == 0 || s[0] == '0' {
				return invalid
			}
			e.Origin = raw
		} else {
			origin, err := access.Origin(raw)
			if err != nil {
				return invalid
			}
			u, _ := url.Parse(origin)
			// Host-only cookies still span ports.
			if strings.EqualFold(u.Hostname(), public.Hostname()) || strings.HasSuffix(strings.ToLower(u.Hostname()), ".localhost") {
				return invalid
			}
			e.Origin = strings.ToLower(origin)
		}
		if origins[e.Origin] {
			return invalid
		}
		origins[e.Origin] = true
	}
	return nil
}

func (a *auth) browserInboxes(host string) []Inbox {
	var entries []Inbox
	for _, entry := range a.inboxes {
		// A remote browser's localhost is a different machine.
		if !a.sites[host].secure || strings.HasPrefix(entry.Origin, "https://") {
			entries = append(entries, entry)
		}
	}
	return entries
}

func (a *auth) inboxPolicy(host string) string {
	var frames []string
	for _, entry := range a.browserInboxes(host) {
		if entry.Embed {
			frames = append(frames, entry.Origin)
		}
	}
	if len(frames) == 0 {
		return browserPolicy
	}
	return browserPolicy + "; frame-src 'self' " + strings.Join(frames, " ")
}
