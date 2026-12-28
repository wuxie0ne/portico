package host

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strconv"
	"time"

	"ade/server/internal/api"
	"github.com/coder/websocket"
)

const (
	TCPForward   = "tcp_forward"
	forwardChunk = 32 << 10
)

func forwardTCP(w http.ResponseWriter, r *http.Request) {
	// Accept only the port. Never take a dial address from the request.
	port, err := strconv.ParseUint(r.URL.Query().Get("port"), 10, 16)
	if err != nil || port == 0 || r.URL.RawQuery != "port="+strconv.FormatUint(port, 10) {
		api.Error(w, 400, "invalid_port")
		return
	}
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	defer ws.CloseNow()
	dialer := net.Dialer{Timeout: 5 * time.Second}
	conn, err := dialer.DialContext(r.Context(), "tcp4", "127.0.0.1:"+strconv.FormatUint(port, 10))
	if err != nil {
		return
	}
	defer conn.Close()
	RelayTCP(r.Context(), conn.(*net.TCPConn), ws)
}

// RelayTCP runs at both ends of a dedicated, authenticated WebSocket. An
// empty binary message carries a TCP FIN. The peer may still need to send a
// response after receiving it. Neither side buffers a queue or replays data.
func RelayTCP(ctx context.Context, tcp *net.TCPConn, ws *websocket.Conn) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	defer context.AfterFunc(ctx, func() { tcp.Close() })()
	ws.SetReadLimit(forwardChunk)
	sent := make(chan error, 1)
	go func() {
		err := sendTCP(ctx, tcp, ws)
		if err != nil {
			cancel()
		}
		sent <- err
	}()

	err := receiveTCP(ctx, tcp, ws)
	if err != nil {
		cancel()
	} else {
		// Keep observing disconnects even after a half-close. Otherwise an
		// idle TCP reader can outlive the gateway or a revoked registration.
		defer context.AfterFunc(ws.CloseRead(ctx), func() { tcp.Close() })()
	}
	return errors.Join(err, <-sent)
}

func sendTCP(ctx context.Context, tcp *net.TCPConn, ws *websocket.Conn) error {
	buf := make([]byte, forwardChunk)
	for {
		n, err := tcp.Read(buf)
		if n > 0 {
			if e := ws.Write(ctx, websocket.MessageBinary, buf[:n]); e != nil {
				return e
			}
		}
		if err == io.EOF {
			return ws.Write(ctx, websocket.MessageBinary, nil)
		}
		if err != nil {
			return err
		}
	}
}

func receiveTCP(ctx context.Context, tcp *net.TCPConn, ws *websocket.Conn) error {
	// Keep one frame buffer per stream and publish only complete messages.
	var data bytes.Buffer
	data.Grow(forwardChunk + bytes.MinRead)
	for {
		kind, message, err := ws.Reader(ctx)
		if err != nil {
			return err
		}
		if kind != websocket.MessageBinary {
			return errors.New("invalid TCP forwarding message")
		}
		data.Reset()
		if _, err := data.ReadFrom(message); err != nil {
			return err
		}
		if data.Len() == 0 {
			return tcp.CloseWrite()
		}
		if _, err := tcp.Write(data.Bytes()); err != nil {
			return err
		}
	}
}
