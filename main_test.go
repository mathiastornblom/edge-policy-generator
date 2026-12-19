package main

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"
)

func embeddedByName(t *testing.T) (*Templates, map[string]Policy) {
	t.Helper()
	tp, err := embeddedTemplates()
	if err != nil {
		t.Fatalf("embedded templates: %v", err)
	}
	byName := map[string]Policy{}
	for _, p := range tp.Policies {
		byName[p.Name] = p
	}
	return tp, byName
}

func TestEmbeddedTemplates(t *testing.T) {
	tp, byName := embeddedByName(t)
	if majorOf(tp.Version) < 100 {
		t.Errorf("version %q", tp.Version)
	}
	if len(byName) < 500 {
		t.Fatalf("only %d policies", len(byName))
	}
	check := func(name, typ string) Policy {
		p, ok := byName[name]
		if !ok {
			t.Fatalf("%s missing", name)
		}
		if p.Type != typ {
			t.Errorf("%s: type %q, want %q", name, p.Type, typ)
		}
		if len(p.Supported) == 0 {
			t.Errorf("%s: no supported versions", name)
		}
		if p.Caption == "" || p.Category == "" || len(p.Description) == 0 {
			t.Errorf("%s: caption %q, category %q, %d description paragraphs", name, p.Caption, p.Category, len(p.Description))
		}
		return p
	}
	if p := check("HomepageLocation", "string"); p.Example != "https://www.contoso.com" || !p.Recommendable || !p.Mandatory {
		t.Errorf("HomepageLocation: %+v", p)
	}
	if p := check("RestoreOnStartup", "integer"); len(p.Enum) != 4 || p.Enum[0].Value != 5 || p.Example != 4 && p.Example != 5 && p.Example != 1 && p.Example != 6 {
		t.Errorf("RestoreOnStartup enum %+v example %v", p.Enum, p.Example)
	}
	if p := check("ProxyMode", "string"); len(p.Enum) != 5 || p.Enum[0].Value != "direct" || !p.Deprecated {
		t.Errorf("ProxyMode: enum %+v deprecated %v", p.Enum, p.Deprecated)
	}
	for _, para := range byName["ProxyMode"].Description {
		if para == "Use the preceding information when configuring this policy." {
			t.Error("ProxyMode: options mapping left in the description")
		}
	}
	if p := check("ExtensionInstallForcelist", "list"); p.Example == nil || len(p.Example.([]any)) != 2 {
		t.Errorf("ExtensionInstallForcelist example %v", p.Example)
	}
	if p := check("ManagedFavorites", "dict"); p.Example == nil {
		t.Error("ManagedFavorites: no example")
	}
	if p := check("ExtensionSettings", "dict"); p.Example == nil {
		t.Error("ExtensionSettings: no example")
	}
	if p := check("DefaultSearchProviderEnabled", "boolean"); p.Example != true {
		t.Errorf("DefaultSearchProviderEnabled example %v", p.Example)
	}
	if p := check("ExplicitlyAllowedNetworkPorts", "list"); len(p.Enum) == 0 {
		t.Error("ExplicitlyAllowedNetworkPorts: no options")
	}
	obsolete, noExample := 0, 0
	for _, p := range tp.Policies {
		if p.Obsolete {
			obsolete++
		}
		if p.Example == nil {
			noExample++
		}
	}
	if noExample > len(tp.Policies)/50 {
		t.Errorf("%d policies have no example value; the example format may have changed", noExample)
	}
	if obsolete < 10 {
		t.Errorf("only %d obsolete policies", obsolete)
	}
}

func TestVersionFile(t *testing.T) {
	if v := parseVersionFile("MAJOR=159\nMINOR=0\nBUILD=4402\nPATCH=72\n"); v != "159.0.4402.72" {
		t.Errorf("got %q", v)
	}
}

func TestPickTemplates(t *testing.T) {
	rel := func(v string) release {
		r := release{ProductVersion: v}
		r.Artifacts = append(r.Artifacts, struct {
			ArtifactName  string
			Location      string
			Hash          string
			HashAlgorithm string
		}{"cab", "https://example.test/" + v + ".cab", "AB", "SHA256"})
		return r
	}
	products := []product{
		{Product: "Stable", Releases: []release{{ProductVersion: "158.0.1.2"}, {ProductVersion: "159.0.4402.72"}}},
		{Product: "Beta", Releases: []release{{ProductVersion: "160.0.4443.27"}}},
		{Product: "Policy", Releases: []release{rel("161.0.4465.0"), rel("159.0.4402.55"), rel("160.0.4443.27"), rel("159.0.4402.72"), rel("158.0.1.2")}},
	}
	src, err := pickTemplates(products)
	if err != nil {
		t.Fatal(err)
	}
	if src.version != "159.0.4402.72" || src.sha256 != "ab" {
		t.Errorf("picked %+v", src)
	}
	src, err = pickTemplates(products[2:])
	if err != nil || src.version != "161.0.4465.0" {
		t.Errorf("without Stable: %+v %v", src, err)
	}
}

func TestWebFilesEmbedded(t *testing.T) {
	for _, f := range []string{"web/index.html", "web/app.js", "web/style.css"} {
		if _, err := fs.Stat(webFS, f); err != nil {
			t.Errorf("%s not embedded: %v", f, err)
		}
	}
}

func TestLocalOnly(t *testing.T) {
	h := localOnly(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	for host, want := range map[string]int{
		"127.0.0.1:8767": http.StatusOK,
		"localhost:8767": http.StatusOK,
		"[::1]:8767":     http.StatusOK,
		"evil.example":   http.StatusForbidden,
	} {
		r := httptest.NewRequest(http.MethodGet, "/", nil)
		r.Host = host
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Errorf("host %s: got %d, want %d", host, w.Code, want)
		}
	}
}
