package web

import (
	"errors"
	"net"
	"net/http"
)

type portAddress struct {
	Address string `json:"address"`
	Name    string `json:"name"`
}

// Interface addresses are suggestions only. A saved address can temporarily
// disappear, for example when the gateway starts before a VPN.
func listenAddresses() []portAddress {
	out := []portAddress{}
	seen := make(map[string]bool)
	add := func(ip, name string) {
		if !seen[ip] {
			out = append(out, portAddress{ip, name})
			seen[ip] = true
		}
	}
	interfaces, _ := net.Interfaces()
	for _, i := range interfaces {
		if i.Flags&net.FlagUp == 0 {
			continue
		}
		addresses, _ := i.Addrs()
		for _, addr := range addresses {
			network, ok := addr.(*net.IPNet)
			if !ok {
				continue
			}
			ip := network.IP
			if ip.IsLoopback() || ip.IsGlobalUnicast() {
				add(ip.String(), i.Name)
			}
		}
	}
	for _, ip := range []string{"127.0.0.1", "::1", "0.0.0.0", "::"} {
		add(ip, "")
	}
	return out
}

func (p *portForwards) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodPost {
		var change portChange
		if err := readJSON(r, 2048, &change); err != nil {
			var large *http.MaxBytesError
			if errors.As(err, &large) {
				w.WriteHeader(http.StatusRequestEntityTooLarge)
			} else {
				relayError(w, 400, "portico.invalid_forward")
			}
			return
		}
		valid := func() bool { return authorized(r) }
		err := p.Update(change, valid)
		if !valid() {
			w.WriteHeader(401)
			return
		}
		if err != nil {
			var failure *machineError
			if !errors.As(err, &failure) {
				failure = &machineError{500, "portico.config_save_failed"}
			}
			relayError(w, failure.status, failure.code)
			return
		}
	}
	view := p.Snapshot()
	view.Addresses = listenAddresses()
	writeJSON(w, 200, view)
}
