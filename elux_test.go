package main

import (
	"encoding/json"
	"strings"
	"testing"
)

// TestEluxList checks web/elux.json, the settings eLux puts in the Edge
// managed folder itself: every policy must exist and every fixed value must fit.
// Keys that eLux sets but Microsoft's policy list doesn't have are kept apart
// under "unlisted"; when Microsoft adds one, this test says to move it.
func TestEluxList(t *testing.T) {
	raw, err := webFS.ReadFile("web/elux.json")
	if err != nil {
		t.Fatal(err)
	}
	var list struct {
		Files []struct {
			File     string                     `json:"file"`
			When     string                     `json:"when"`
			Keys     map[string]json.RawMessage `json:"keys"`
			Details  map[string]string          `json:"details"`
			Unlisted map[string]json.RawMessage `json:"unlisted"`
		} `json:"files"`
		Related map[string]string `json:"related"`
	}
	if err := json.Unmarshal(raw, &list); err != nil {
		t.Fatal(err)
	}
	_, byName := embeddedByName(t)
	if len(list.Files) == 0 {
		t.Fatal("no files")
	}
	for _, f := range list.Files {
		if !strings.HasSuffix(f.File, ".json") || f.When == "" || len(f.Keys) == 0 {
			t.Errorf("%s: needs a .json name, a when and keys", f.File)
		}
		// The default file names must sort before eLux's files, so eLux's values win by default.
		if f.File <= "edge-recommended.json" {
			t.Errorf("%s sorts before the default file names; the summary's advice assumes it sorts after", f.File)
		}
		for name, v := range f.Keys {
			p, ok := byName[name]
			if !ok {
				t.Errorf("%s: %s is not in the policy templates; move it to unlisted", f.File, name)
				continue
			}
			if !hasPlatform(p, "linux") {
				t.Errorf("%s: %s is not supported on Linux", f.File, name)
			}
			if string(v) != "null" {
				if msg := checkTemplateValue(p, v); msg != "" {
					t.Errorf("%s: %s: %s", f.File, name, msg)
				}
			}
		}
		for name := range f.Unlisted {
			if _, ok := byName[name]; ok {
				t.Errorf("%s: %s is in the policy templates now; move it from unlisted to keys", f.File, name)
			}
		}
		for name := range f.Details {
			if _, ok := f.Keys[name]; !ok {
				t.Errorf("%s: details for %s, which the file doesn't set", f.File, name)
			}
		}
	}
	for name := range list.Related {
		if _, ok := byName[name]; !ok {
			t.Errorf("related: %s is not in the policy templates", name)
		}
	}
}
