package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

// checkTemplateValue reports why v does not fit policy p, or "".
func checkTemplateValue(p Policy, raw json.RawMessage) string {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return err.Error()
	}
	switch p.Type {
	case "boolean":
		if _, ok := v.(bool); !ok {
			return "want true or false"
		}
	case "integer":
		n, ok := v.(json.Number)
		if _, err := n.Int64(); !ok || err != nil {
			return "want a whole number"
		}
	case "string":
		if _, ok := v.(string); !ok {
			return "want text"
		}
	case "list":
		l, ok := v.([]any)
		if !ok {
			return "want a list"
		}
		for _, x := range l {
			if _, ok := x.(string); !ok {
				return "want a list of strings"
			}
		}
	default:
		if _, isList := p.Example.([]any); isList {
			if _, ok := v.([]any); !ok {
				return "want a JSON list"
			}
			break
		}
		if _, ok := v.(map[string]any); !ok {
			return "want a JSON object"
		}
	}
	if len(p.Enum) > 0 && p.Type != "list" {
		got := fmt.Sprint(v)
		for _, e := range p.Enum {
			if fmt.Sprint(e.Value) == got {
				return ""
			}
		}
		return fmt.Sprintf("%s is not one of the options", got)
	}
	return ""
}

// TestEmbeddedCommunityTemplates checks the built-in starter templates against
// the built-in policy list, so a template never loads with skipped settings.
func TestEmbeddedCommunityTemplates(t *testing.T) {
	list, err := parseCommunity(embeddedCommunity)
	if err != nil {
		t.Fatal(err)
	}
	if len(list) < 5 {
		t.Fatalf("only %d templates", len(list))
	}
	_, byName := embeddedByName(t)
	for _, tm := range list {
		for _, b := range tm.Browsers {
			if b != "edge" {
				t.Errorf("%s: unknown browser %q", tm.ID, b)
			}
		}
		all := map[string]json.RawMessage{}
		for level, set := range map[string]map[string]json.RawMessage{"mandatory": tm.Policies, "recommended": tm.Recommended} {
			for name, raw := range set {
				all[name] = raw
				p, ok := byName[name]
				if !ok {
					t.Errorf("%s: %s is not in the policy templates", tm.ID, name)
					continue
				}
				if msg := checkTemplateValue(p, raw); msg != "" {
					t.Errorf("%s: %s = %s: %s", tm.ID, name, raw, msg)
				}
				// Linux support is the macOS data minus the macOS-only features (linux.go).
				onLinux := false
				for _, s := range p.Supported {
					if s.Platform == "linux" && s.Until == 0 {
						onLinux = true
					}
				}
				if !onLinux {
					t.Errorf("%s: %s is not supported on Linux", tm.ID, name)
				}
				if p.Deprecated || p.Obsolete {
					t.Errorf("%s: %s is deprecated or obsolete", tm.ID, name)
				}
				if level == "recommended" && !p.Recommendable {
					t.Errorf("%s: %s can't be recommended", tm.ID, name)
				}
				if level == "mandatory" && !p.Mandatory {
					t.Errorf("%s: %s can only be recommended", tm.ID, name)
				}
			}
		}
		// No setting may be switched off by another setting of the same template.
		for name := range all {
			for _, l := range byName[name].Locks {
				raw, ok := all[l.By]
				if !ok {
					continue
				}
				var v any
				json.Unmarshal(raw, &v)
				if l.When == "set" || fmt.Sprint(v) == fmt.Sprint(l.Value) {
					t.Errorf("%s: %s has no effect because of %s", tm.ID, name, l.By)
				}
			}
		}
		for _, r := range tm.Review {
			if _, ok := all[r]; !ok {
				t.Errorf("%s: review names %s, which the template does not set", tm.ID, r)
			}
		}
	}
}

func TestParseCommunity(t *testing.T) {
	if _, err := parseCommunity([]byte(`{"schema":2,"templates":[]}`)); err == nil {
		t.Error("unknown schema accepted")
	}
	if _, err := parseCommunity([]byte(`not json`)); err == nil {
		t.Error("bad JSON accepted")
	}
	list, err := parseCommunity([]byte(`{"schema":1,"templates":[
		{"id":"a","name":"A","description":"","policies":{"X":true}},
		{"id":"a","name":"Duplicate","policies":{"X":true}},
		{"id":"","name":"No id","policies":{"X":true}},
		{"id":"empty","name":"No settings"},
		{"id":"b","name":"B","recommended":{"Y":1}}]}`))
	if err != nil {
		t.Fatal(err)
	}
	if len(list) != 2 || list[0].ID != "a" || list[1].ID != "b" {
		t.Errorf("got %+v", list)
	}
}

func TestResolveSource(t *testing.T) {
	for in, want := range map[string]string{
		"acme/policy-templates":                                "https://raw.githubusercontent.com/acme/policy-templates/HEAD/edge/index.json",
		"https://github.com/acme/policy-templates":             "https://raw.githubusercontent.com/acme/policy-templates/HEAD/edge/index.json",
		"https://github.com/acme/policy-templates.git":         "https://raw.githubusercontent.com/acme/policy-templates/HEAD/edge/index.json",
		"https://github.com/acme/policy-templates/tree/stable": "https://raw.githubusercontent.com/acme/policy-templates/stable/edge/index.json",
		"https://example.com/templates/index.json":             "https://example.com/templates/index.json",
	} {
		got, _, err := resolveSource(in, "")
		if err != nil || got != want {
			t.Errorf("%s: got %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "http://example.com/index.json", "file:///etc/passwd", "acme", "https://example.com/page", "a/b/c"} {
		if got, _, err := resolveSource(bad, ""); err == nil {
			t.Errorf("%q accepted as %q", bad, got)
		}
	}
	if _, _, err := resolveSource("acme/x", "../main"); err == nil {
		t.Error("bad branch accepted")
	}
}

func TestCommunityFetchAndFallback(t *testing.T) {
	oldC, oldS := communityURL, sourcesURL
	defer func() { communityURL, sourcesURL = oldC, oldS }()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/missing", "/sources-missing":
			http.NotFound(w, r)
		case "/sources.json":
			// A listed source whose address is not on GitHub is skipped.
			w.Write([]byte(`{"schema":1,"sources":[{"id":"x","name":"X","repo":"not a repo"}]}`))
		case "/other/index.json":
			w.Write([]byte(`{"schema":1,"templates":[{"id":"live","name":"Other","description":"x","policies":{"ShowHomeButton":false}}]}`))
		default:
			w.Write([]byte(`{"schema":1,"templates":[{"id":"live","name":"Live","description":"x","policies":{"ShowHomeButton":true}}]}`))
		}
	}))
	defer srv.Close()
	// The test server is plain http; resolveSource only takes https, so extra sources
	// are tested through a source address it rejects and through the listed sources.
	communityURL = srv.URL + "/index.json"
	sourcesURL = srv.URL + "/sources.json"
	res, err := (&communityCache{}).get(false, false, "not/a/repo/at/all", "acme")
	if err != nil || res.Source != "live" || len(res.Templates) != 1 || res.Templates[0].ID != "live" || res.Templates[0].Source != "community" {
		t.Fatalf("live: %+v %v", res, err)
	}
	if len(res.Sources) != 3 || res.Sources[1].Kind != "yours" || res.Sources[1].Reason == "" {
		t.Errorf("sources: %+v", res.Sources)
	}

	communityURL = srv.URL + "/missing"
	sourcesURL = srv.URL + "/sources-missing"
	res, err = (&communityCache{}).get(false, false)
	if err != nil || res.Source != "embedded" || res.Reason == "" || len(res.Templates) < 5 {
		t.Fatalf("fallback: %+v %v", res, err)
	}

	res, err = (&communityCache{}).get(true, false, "acme/templates")
	if err != nil || res.Source != "embedded" || res.Reason != "" || len(res.Sources) != 2 || res.Sources[1].OK {
		t.Fatalf("offline: %+v %v", res, err)
	}
}

func TestListedAndExtraSources(t *testing.T) {
	oldC, oldS := communityURL, sourcesURL
	defer func() { communityURL, sourcesURL = oldC, oldS }()
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/sources.json":
			w.Write([]byte(`{"schema":1,"sources":[{"id":"team","name":"Team","repo":"` + "https://" + r.Host + `/team/index.json"}]}`))
		case "/team/index.json":
			w.Write([]byte(`{"schema":1,"templates":[{"id":"t1","name":"Team one","description":"x","policies":{"ShowHomeButton":true}}]}`))
		case "/gone/index.json":
			http.NotFound(w, r)
		case "/mine/index.json":
			w.Write([]byte(`{"schema":1,"templates":[{"id":"m1","name":"Mine","description":"x","policies":{"ShowHomeButton":true}}]}`))
		default:
			w.Write([]byte(`{"schema":1,"templates":[{"id":"c1","name":"Community","description":"x","policies":{"ShowHomeButton":true}}]}`))
		}
	}))
	defer srv.Close()
	oldClient := newHTTPClientHook
	newHTTPClientHook = func(c *http.Client) { c.Transport = srv.Client().Transport }
	defer func() { newHTTPClientHook = oldClient }()

	communityURL = srv.URL + "/index.json"
	sourcesURL = srv.URL + "/sources.json"
	res, err := (&communityCache{}).get(false, false, srv.URL+"/mine/index.json", srv.URL+"/gone/index.json")
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, tm := range res.Templates {
		got[tm.ID] = tm.Source
	}
	if got["c1"] != "community" || got["t1"] != "listed-team" || got["m1"] != "yours-1" || len(got) != 3 {
		t.Errorf("templates: %v", got)
	}
	if len(res.Sources) != 4 || !res.Sources[1].OK || !res.Sources[2].OK || res.Sources[3].OK || res.Sources[3].Reason == "" {
		t.Errorf("sources: %+v", res.Sources)
	}
}

func TestEmptyCommunityIndex(t *testing.T) {
	old := communityURL
	defer func() { communityURL = old }()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"schema":1,"browser":"edge","templates":[]}`))
	}))
	defer srv.Close()
	communityURL = srv.URL + "/index.json"
	res, err := (&communityCache{}).get(false, false)
	if err != nil || res.Source != "embedded" || res.Reason != "There are no edge templates there yet." {
		t.Fatalf("source %q, reason %q, %v", res.Source, res.Reason, err)
	}
}
