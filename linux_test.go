package main

import "testing"

func TestLinuxSupport(t *testing.T) {
	_, byName := embeddedByName(t)
	for name := range macOnlyFeatures {
		p, ok := byName[name]
		if !ok {
			t.Errorf("macOnlyFeatures: %s is no longer in the templates; remove it", name)
			continue
		}
		if hasPlatform(p, "linux") {
			t.Errorf("%s is macOS-only but has Linux support", name)
		}
	}
	for name, want := range map[string]bool{
		"HomepageLocation":                 true,  // Windows and macOS
		"NtlmV2Enabled":                    true,  // macOS only in the templates, but not a macOS feature
		"InternetExplorerIntegrationLevel": false, // Windows only
		"ApplicationGuardContainerProxy":   false, // Windows only
		"CreatePasskeysInICloudKeychain":   false, // macOS feature
	} {
		if p, ok := byName[name]; !ok {
			t.Errorf("%s missing", name)
		} else if hasPlatform(p, "linux") != want {
			t.Errorf("%s: Linux support %v, want %v", name, !want, want)
		}
	}
}

func hasPlatform(p Policy, platform string) bool {
	for _, s := range p.Supported {
		if s.Platform == platform {
			return true
		}
	}
	return false
}
