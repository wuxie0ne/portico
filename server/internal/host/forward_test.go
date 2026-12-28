package host

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestForwardPortOnly(t *testing.T) {
	for _, query := range []string{"", "port=0", "port=65536", "port=-1", "port=1&port=2", "port=localhost:80", "port=80&host=example.org"} {
		w := httptest.NewRecorder()
		forwardTCP(w, httptest.NewRequest("GET", "/v1/forward?"+query, nil))
		if w.Code != 400 || !strings.Contains(w.Body.String(), "invalid_port") {
			t.Fatalf("accepted %q", query)
		}
	}
}
