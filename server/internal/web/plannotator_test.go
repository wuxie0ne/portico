package web

import (
	"net/http/httptest"
	"testing"
)

func TestInboxOrigins(t *testing.T) {
	for _, origin := range []string{
		"", "https://studio.test:4011", "http://127.0.0.1:4321", "http://localhost",
		"http://localhost:0", "http://localhost:65536", "http://localhost:8080/other",
		"http://inbox.test", "https://inbox.test/?token=secret", "https://a@inbox.test",
		"https://*.test", "https://inbox.test; connect-src *", "https://a.localhost",
		"javascript:alert(1)",
	} {
		if validateInboxes([]Inbox{{Name: "local", Origin: origin}}, remoteTestOrigin) == nil {
			t.Errorf("accepted %s", origin)
		}
	}
	for _, other := range []Inbox{
		{Name: "", Origin: "https://second.test"},
		{Name: "First", Origin: "https://second.test"},
		{Name: "Other", Origin: "https://first.test:443/"},
	} {
		if validateInboxes([]Inbox{{Name: "First", Origin: "https://first.test"}, other}, remoteTestOrigin) == nil {
			t.Error("ambiguous inbox")
		}
	}
}

func TestInboxFramePolicy(t *testing.T) {
	f := testAuth(t)
	f.inboxes = []Inbox{{"Desk", "http://localhost:38481", true}, {"Private", "https://inbox.test", true}, {"Link", "https://link.test", false}}
	if err := validateInboxes(f.inboxes, remoteTestOrigin); err != nil {
		t.Fatal(err)
	}
	for _, test := range []struct {
		origin, allowed string
		count           int
	}{
		{localTestOrigin, "http://localhost:38481 https://inbox.test", 3},
		{remoteTestOrigin, "https://inbox.test", 2},
	} {
		cookie := f.signIn(t, test.origin, f.code())
		for _, signed := range []bool{true, false} {
			req := httptest.NewRequest("GET", test.origin+"/", nil)
			if len(f.browserInboxes(req.Host)) != test.count {
				t.Fatal("incorrect browser entries")
			}
			want := browserPolicy
			if signed {
				req.Header.Set("Cookie", cookie)
				want += "; frame-src 'self' " + test.allowed
			}
			w := httptest.NewRecorder()
			f.guard(f.mux).ServeHTTP(w, req)
			if got := w.Header().Get("Content-Security-Policy"); got != want {
				t.Fatalf("got %s want %s", got, want)
			}
		}
	}
}
