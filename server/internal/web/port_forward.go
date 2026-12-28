package web

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"os"
	"slices"
	"sync"
	"syscall"
	"time"
)

type portForward struct {
	ID         string `json:"id"`
	Address    string `json:"address"`
	Port       int    `json:"port"`
	Host       string `json:"host"`
	TargetPort int    `json:"targetPort"`
	Enabled    bool   `json:"enabled"`
}

type portForwardView struct {
	portForward
	Status string `json:"status"`
}

type portSnapshot struct {
	Revision  string            `json:"revision"`
	Forwards  []portForwardView `json:"forwards"`
	Addresses []portAddress     `json:"addresses"`
}

type portChange struct {
	Revision   string `json:"revision"`
	Action     string `json:"action"`
	ID         string `json:"id"`
	Address    string `json:"address"`
	Port       int    `json:"port"`
	Host       string `json:"host"`
	TargetPort int    `json:"targetPort"`
}

// Bind the record to its original registration and route. The endpoint also
// verifies the persistent host identity before forwarding any bytes.
type savedForward struct {
	portForward
	Route string `json:"route"`
}

func forwardRoute(ep *Endpoint) string {
	if ep == nil || ep.lifetime.Err() != nil {
		return ""
	}
	if ep.Socket != "" {
		return ep.Socket
	}
	return ep.Origin
}

func (f savedForward) valid() bool {
	ip, err := netip.ParseAddr(f.Address)
	return err == nil && !ip.Is4In6() && ip.Zone() == "" &&
		(ip.IsGlobalUnicast() || ip.IsLoopback() || ip.IsUnspecified()) &&
		f.Port > 0 && f.Port <= 65535 && f.TargetPort > 0 && f.TargetPort <= 65535 &&
		machineID.MatchString(f.Host) && f.ID != "" && f.Route != ""
}

const maxPortForwards = 128

type portForwards struct {
	mu       sync.Mutex
	path     string
	hosts    *Registry
	revision string
	rows     []savedForward
	active   map[string]*portListener
	streams  chan struct{}
	workers  sync.WaitGroup
	closed   bool
}

func newPortForwards(path string, hosts *Registry) (*portForwards, error) {
	p := &portForwards{path: path, hosts: hosts, revision: registryID(8),
		active: make(map[string]*portListener), streams: make(chan struct{}, 128)}
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return p, nil
	}
	if err != nil {
		return nil, err
	}
	invalid := errors.New("invalid port forwarding document")
	if decodeJSON(data, &p.rows) != nil || p.rows == nil || len(p.rows) > maxPortForwards {
		return nil, invalid
	}
	seen := make(map[string]bool)
	for _, f := range p.rows {
		if !f.valid() || seen[f.ID] {
			return nil, invalid
		}
		seen[f.ID] = true
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, f := range p.rows {
		if f.Enabled {
			p.start(f)
		}
	}
	return p, nil
}

func (p *portForwards) Close() {
	p.mu.Lock()
	p.closed = true
	for _, l := range p.active {
		l.stop()
	}
	clear(p.active)
	p.mu.Unlock()
	p.workers.Wait()
}

func (p *portForwards) Snapshot() portSnapshot {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.hosts.mu.RLock()
	defer p.hosts.mu.RUnlock()
	out := portSnapshot{Revision: p.revision + p.hosts.revision, Forwards: make([]portForwardView, 0, len(p.rows))}
	for _, f := range p.rows {
		status := "off"
		if l := p.active[f.ID]; l != nil {
			status = l.status
			if ep := p.hosts.endpoints[f.Host]; ep == nil || ep != l.ep {
				status = "unavailable"
			}
		}
		out.Forwards = append(out.Forwards, portForwardView{f.portForward, status})
	}
	return out
}

func (p *portForwards) Update(req portChange, valid func() bool) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.hosts.mu.RLock()
	defer p.hosts.mu.RUnlock()
	if !valid() {
		return noLogin
	}
	if p.closed || req.Revision != p.revision+p.hosts.revision {
		return configChanged
	}
	invalid := &machineError{400, "portico.invalid_forward"}
	rows := slices.Clone(p.rows)
	index := slices.IndexFunc(rows, func(f savedForward) bool { return f.ID == req.ID })
	if req.Action == "save" && req.ID == "" && len(rows) < maxPortForwards {
		index = len(rows)
		rows = append(rows, savedForward{portForward: portForward{ID: registryID(12)}})
	}
	if index < 0 {
		return invalid
	}
	f := &rows[index]
	if f.Enabled && req.Action != "disable" {
		return &machineError{409, "portico.forward_enabled"}
	}
	switch req.Action {
	case "save":
		f.Address, f.Port, f.Host, f.TargetPort = req.Address, req.Port, req.Host, req.TargetPort
		f.Route = forwardRoute(p.hosts.endpoints[req.Host])
		if !f.valid() {
			return invalid
		}
		f.Address = netip.MustParseAddr(f.Address).String()
	case "enable":
		if forwardRoute(p.hosts.endpoints[f.Host]) != f.Route {
			return invalid
		}
		f.Enabled = true
	case "disable":
		f.Enabled = false
	case "delete":
		rows = slices.Delete(rows, index, index+1)
	default:
		return invalid
	}
	if err := writeState(p.path, rows); err != nil {
		return err
	}
	p.rows = rows
	p.revision = registryID(8)
	if l := p.active[req.ID]; l != nil {
		l.stop()
		delete(p.active, req.ID)
	}
	if req.Action == "enable" {
		p.startLocked(*f, p.hosts.endpoints[f.Host])
	}
	return nil
}

// A listener and all of its clients live for one enablement and endpoint
// lease. Never move an accepted socket to a replacement, even on immediate
// disable and re-enable of the same row.
type portListener struct {
	status    string
	ep        *Endpoint
	socket    *net.TCPListener
	cancel    context.CancelFunc
	stopWatch func() bool
	retry     *time.Timer
}

func (l *portListener) stop() {
	if l.retry != nil {
		l.retry.Stop()
	}
	if l.socket != nil {
		l.stopWatch()
		l.cancel()
		l.socket.Close()
	}
}

func (p *portForwards) start(f savedForward) {
	p.startLocked(f, p.hosts.Endpoint(f.Host))
}

func (p *portForwards) startLocked(f savedForward, ep *Endpoint) {
	l := &portListener{ep: ep}
	p.active[f.ID] = l
	restart := func() {
		p.mu.Lock()
		defer p.mu.Unlock()
		if p.active[f.ID] == l {
			l.stop()
			p.start(f)
		}
	}
	if forwardRoute(ep) != f.Route {
		l.status = "unavailable"
		if ep == nil || ep.lifetime.Err() != nil {
			l.retry = time.AfterFunc(5*time.Second, restart)
		}
		return
	}
	addr := netip.AddrPortFrom(netip.MustParseAddr(f.Address), uint16(f.Port))
	network := "tcp4"
	if addr.Addr().Is6() {
		network = "tcp6" // Keep :: IPv6 only.
	}
	socket, err := net.ListenTCP(network, net.TCPAddrFromAddrPort(addr))
	if err != nil {
		switch {
		case errors.Is(err, syscall.EADDRINUSE):
			l.status = "conflict"
		case errors.Is(err, syscall.EADDRNOTAVAIL):
			l.status = "waiting"
			l.retry = time.AfterFunc(5*time.Second, restart)
		default:
			l.status = "failed"
		}
		return
	}
	ctx, cancel := context.WithCancel(ep.lifetime)
	l.socket, l.cancel, l.status = socket, cancel, "listening"
	l.stopWatch = context.AfterFunc(ep.lifetime, restart)
	p.workers.Go(func() { p.accept(ctx, f, l) })
}

func (p *portForwards) accept(ctx context.Context, f savedForward, l *portListener) {
	// This reflects the most recent handshake with the execution server.
	// Resetting a client socket says nothing about the host's availability.
	ready := func(err error) {
		p.mu.Lock()
		defer p.mu.Unlock()
		if ctx.Err() != nil {
			return
		}
		switch {
		case errors.Is(err, ErrIncompatible):
			l.status = "unsupported"
		case err != nil:
			l.status = "unavailable"
		default:
			l.status = "listening"
		}
	}
	// Bound both a single exposed port and the gateway total. This also
	// bounds accidental cycles through a local or SSH-forwarded execution host.
	slots := make(chan struct{}, 32)
	for {
		client, err := l.socket.AcceptTCP()
		if err != nil {
			if ctx.Err() == nil {
				p.mu.Lock()
				l.status = "failed"
				l.stop()
				p.mu.Unlock()
			}
			return
		}
		if ctx.Err() != nil || len(slots) == cap(slots) {
			client.Close()
			continue
		}
		select {
		case p.streams <- struct{}{}:
			slots <- struct{}{}
		default:
			client.Close()
			continue
		}
		p.workers.Go(func() {
			defer func() { <-slots; <-p.streams }()
			l.ep.ForwardTCP(ctx, client, f.TargetPort, ready)
		})
	}
}
