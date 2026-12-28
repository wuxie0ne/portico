package web

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"path/filepath"
	"testing"
	"time"

	"ade/server/internal/host"
	"github.com/google/uuid"
)

func forwardListener(t *testing.T) *net.TCPListener {
	t.Helper()
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	ln.SetDeadline(time.Now().Add(5 * time.Second))
	return ln
}

func forwardPair(t *testing.T) (*net.TCPConn, *net.TCPConn) {
	t.Helper()
	ln := forwardListener(t)
	client, err := net.DialTCP("tcp4", nil, ln.Addr().(*net.TCPAddr))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { client.Close() })
	client.SetDeadline(time.Now().Add(5 * time.Second))
	accepted, err := ln.AcceptTCP()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { accepted.Close() })
	return client, accepted
}

func TestEndpointTCPForward(t *testing.T) {
	cfg := host.Config{State: filepath.Join(t.TempDir(), "private"), Socket: "unused"}
	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan error, 1)
	ready := make(chan struct{})
	go func() {
		done <- host.Run(ctx, cfg, false, func(*http.ServeMux, host.Config) (func(), error) {
			close(ready)
			return func() {}, nil
		})
	}()
	select {
	case <-ready:
	case err := <-done:
		cancel()
		t.Fatal(err)
	case <-time.After(5 * time.Second):
		cancel()
		t.Fatal("host startup")
	}
	defer func() {
		cancel()
		select {
		case err := <-done:
			if err != nil {
				t.Error(err)
			}
		case <-time.After(5 * time.Second):
			t.Error("host shutdown blocked")
		}
	}()
	for _, test := range []string{"response after FIN", "stop after FIN", "revoke idle stream"} {
		t.Run(test, func(t *testing.T) {
			ep := newEndpoint("http://localhost", cfg.SocketPath("host"), "", "")
			defer ep.Close()
			service := forwardListener(t)
			client, accepted := forwardPair(t)
			session, stop := context.WithCancel(t.Context())
			defer stop()
			result := make(chan error, 1)
			go func() {
				result <- ep.ForwardTCP(session, accepted, service.Addr().(*net.TCPAddr).Port, func(err error) {
					if err != nil && session.Err() == nil && ep.lifetime.Err() == nil {
						t.Error(err)
					}
				})
			}()
			target, err := service.AcceptTCP()
			if err != nil {
				t.Fatal(err)
			}
			defer target.Close()
			target.SetDeadline(time.Now().Add(5 * time.Second))
			if test == "revoke idle stream" {
				ep.Close()
				if _, err = target.Read(make([]byte, 1)); err != io.EOF {
					t.Fatal("registration did not end target", err)
				}
			} else {
				payload := bytes.Repeat([]byte{0, 255, 3, 128}, 35000)
				if _, err = client.Write(payload); err != nil {
					t.Fatal(err)
				}
				if err = client.CloseWrite(); err != nil {
					t.Fatal(err)
				}
				if got, err := io.ReadAll(target); err != nil || !bytes.Equal(got, payload) {
					t.Fatal("request", len(got), err)
				}
				if test == "stop after FIN" {
					stop()
				} else {
					if _, err = target.Write(payload); err != nil {
						t.Fatal(err)
					}
					if err = target.CloseWrite(); err != nil {
						t.Fatal(err)
					}
					if got, err := io.ReadAll(client); err != nil || !bytes.Equal(got, payload) {
						t.Fatal("response", len(got), err)
					}
				}
			}
			select {
			case err := <-result:
				if test == "response after FIN" && err != nil {
					t.Fatal(err)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("blocked forwarder")
			}
		})
	}
}

func TestEndpointTCPUnsupported(t *testing.T) {
	sock := filepath.Join(t.TempDir(), "old.sock")
	listenFixture(t, sock, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/v1/info" {
			t.Error("unexpected stream to old host")
		}
		writeJSON(w, 200, hostFixtureInfo(uuid.NewString()))
	}))
	ep := newEndpoint("http://localhost", sock, "", "")
	defer ep.Close()
	_, accepted := forwardPair(t)
	if err := ep.ForwardTCP(t.Context(), accepted, 3001, func(err error) {
		if !errors.Is(err, ErrIncompatible) {
			t.Error(err)
		}
	}); !errors.Is(err, ErrIncompatible) {
		t.Fatal(err)
	}
}
