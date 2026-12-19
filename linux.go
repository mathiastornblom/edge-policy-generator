package main

// Microsoft's policy templates list support for Windows and macOS only. Microsoft
// Edge for Linux reads the same JSON policy files as other Chromium-based
// browsers, and the policies that work on Linux are, in practice, the ones that
// also work on macOS: Windows-only policies (Internet Explorer mode, Application
// Guard, Group Policy and Windows integration) have no effect there.
//
// So the "Linux" platform in this program uses each policy's macOS support
// lines, minus the policies below, which drive features that only exist on
// macOS. The list is curated by hand and applied every time the templates are
// parsed. Tests check that every entry still names a policy, so stale entries
// show up.
var macOnlyFeatures = map[string]string{
	"AdHocCodeSigningForPWAsEnabled":           "Signs installed web apps with macOS code signing.",
	"CreatePasskeysInICloudKeychain":           "Uses the macOS iCloud Keychain.",
	"MAUEnabled":                               "Uses Microsoft AutoUpdate, which only exists on macOS.",
	"UpdatePolicyOverride":                     "Configures Microsoft AutoUpdate, which only exists on macOS.",
	"UpdateOnZeroWindowEnabled":                "Relaunch behaviour of the macOS updater.",
	"WarnBeforeQuittingEnabled":                "The macOS Cmd+Q quit warning.",
	"ReduceIPAddressChangeNotificationEnabled": "Tunes the macOS network change notifier.",
	"BuiltinCertificateVerifierEnabled":        "Switched the certificate verifier on macOS only.",
}

// addLinuxSupport adds a "linux" support line, copied from the macOS line, to
// every policy that is not a macOS-only feature.
func addLinuxSupport(list []Policy) {
	for i := range list {
		p := &list[i]
		if _, macOnly := macOnlyFeatures[p.Name]; macOnly {
			continue
		}
		var add []Support
		for _, s := range p.Supported {
			if s.Platform == "mac" {
				add = append(add, Support{Platform: "linux", Since: s.Since, Until: s.Until})
			}
		}
		p.Supported = append(add, p.Supported...)
	}
}
