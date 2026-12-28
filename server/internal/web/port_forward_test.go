package web

import (
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
	"time"

	"ade/server/internal/host"
	"github.com/coder/websocket"
	"github.com/google/uuid"
)

func openForwards(t *testing.T, dir, socket string) *portForwards {
	t.Helper()
	hosts, err := NewRegistry(dir, HostConfigs{"A": {Socket: filepath.Join(dir, socket)}}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(hosts.Close)
	p, err := newPortForwards(filepath.Join(dir, "ports.json"), hosts)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(p.Close)
	return p
}

func editForward(t *testing.T, p *portForwards, req portChange) []portForwardView {
	t.Helper()
	req.Revision = p.Snapshot().Revision
	if err := p.Update(req, func() bool { return true }); err != nil {
		t.Fatal(err)
	}
	return p.Snapshot().Forwards
}

func TestPortForwardLifecycle(t *testing.T) {
	dir := t.TempDir()
	p := openForwards(t, dir, "a.sock")
	info := hostFixtureInfo(uuid.NewString())
	info.Capabilities = append(info.Capabilities, host.TCPForward)
	listenFixture(t, filepath.Join(dir, "a.sock"), http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/info" {
			writeJSON(w, 200, info)
			return
		}
		if r.URL.RequestURI() != "/v1/forward?port=3001" || r.Header.Get("X-ADE-Host") != info.HostID {
			t.Error("wrong registration or destination")
			return
		}
		ws, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Error(err)
			return
		}
		defer ws.CloseNow()
		ws.Write(r.Context(), websocket.MessageBinary, []byte("ok"))
		ws.Read(r.Context())
	}))

	busy := forwardListener(t)
	addr := busy.Addr().(*net.TCPAddr)
	create := portChange{Action: "save", Host: "A", Port: addr.Port, Address: "127.0.0.1", TargetPort: 3001}
	row := editForward(t, p, create)[0]
	if row.Enabled || row.Status != "off" {
		t.Fatal("new mapping must start disabled")
	}
	enable := portChange{Action: "enable", ID: row.ID}
	disable := portChange{Action: "disable", ID: row.ID}
	if editForward(t, p, enable)[0].Status != "conflict" {
		t.Fatal("listened on a substitute port")
	}
	busy.Close()
	editForward(t, p, disable)
	if editForward(t, p, enable)[0].Status != "listening" {
		t.Fatal("did not bind after explicit retry")
	}
	for _, action := range []string{"save", "delete"} {
		req := portChange{Revision: p.Snapshot().Revision, Action: action, ID: row.ID}
		if err := p.Update(req, func() bool { return true }); err == nil {
			t.Fatal("changed a live rule")
		}
	}
	client, err := net.DialTCP("tcp4", nil, addr)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	client.SetDeadline(time.Now().Add(5 * time.Second))
	buf := make([]byte, 2)
	if _, err := io.ReadFull(client, buf); err != nil || string(buf) != "ok" {
		t.Fatal("missing data", err)
	}
	editForward(t, p, disable)
	if _, err := client.Read(buf); err != io.EOF {
		t.Fatal("disable did not end the client connection", err)
	}
	editForward(t, p, enable)
	p.Close()
	changed := openForwards(t, dir, "b.sock")
	if changed.Snapshot().Forwards[0].Status != "unavailable" {
		t.Fatal("forward followed a changed endpoint")
	}
	changed.Close()
	restarted := openForwards(t, dir, "a.sock")
	if restarted.Snapshot().Forwards[0].Status != "listening" {
		t.Fatal("did not restore exact binding")
	}
	editForward(t, restarted, disable)
	if len(editForward(t, restarted, portChange{Action: "delete", ID: row.ID})) != 0 {
		t.Fatal("delete kept the row")
	}
}

func TestPortForwardValidation(t *testing.T) {
	p := openForwards(t, t.TempDir(), "a.sock")
	create := portChange{Action: "save", Host: "A", Port: 9001, Address: "127.0.0.1", TargetPort: 3001, Revision: p.Snapshot().Revision}
	authorized := func() bool { return true }
	for _, ip := range []string{"", "localhost", "::ffff:127.0.0.1", "224.0.0.1", "255.255.255.255", "fe80::1%eth0"} {
		req := create
		req.Address = ip
		if p.Update(req, authorized) == nil {
			t.Fatal("accepted invalid listener", ip)
		}
	}
	for _, port := range []int{-1, 0, 65536} {
		req := create
		req.TargetPort = port
		if p.Update(req, authorized) == nil {
			t.Fatal("invalid target port")
		}
		req.TargetPort, req.Port = 3001, port
		if p.Update(req, authorized) == nil {
			t.Fatal("invalid listener port")
		}
	}
	if err := p.Update(create, func() bool { return false }); err != noLogin {
		t.Fatal("expired login", err)
	}
	if err := os.Mkdir(p.path, 0700); err != nil {
		t.Fatal(err)
	}
	if p.Update(create, authorized) == nil || p.Snapshot().Revision != create.Revision {
		t.Fatal("failed write changed the document")
	}
	if err := os.Remove(p.path); err != nil {
		t.Fatal(err)
	}
	for _, ip := range []string{"127.0.0.1", "::1", "100.64.0.1", "0.0.0.0", "::", "192.0.2.30"} {
		req := create
		req.Address = ip
		editForward(t, p, req)
	}
	if err := p.Update(create, authorized); err != configChanged {
		t.Fatal("stale change", err)
	}
}
