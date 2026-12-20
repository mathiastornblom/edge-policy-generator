# Edge for Linux Policy Generator

A small, single-file program for Windows, macOS and Linux that helps administrators build managed-policy files for **Microsoft Edge on Linux** with tickboxes instead of hand-written JSON.

Every time it starts, it downloads Microsoft's official Edge policy templates and reads the policy list inside, so new policies show up without updating the program. A copy of the policy list is built in, so it also works offline.

The output is Linux managed-policy JSON, ready for **UniconOS / Unicon eLux** (`/setup/microsoft-edge/managed/`) or for a standard Linux install of Microsoft Edge (`/etc/opt/edge/policies/…`).

## Download

Go to the [latest release](https://github.com/mathiastornblom/edge-policy-generator/releases/latest) and download the file for your system:

| System | File |
| --- | --- |
| Windows (most PCs) | `edge-policy-generator-<version>-windows-amd64.exe` |
| Windows on ARM | `edge-policy-generator-<version>-windows-arm64.exe` |
| macOS, Apple silicon (M1 and later) | `edge-policy-generator-<version>-darwin-arm64` |
| macOS, Intel | `edge-policy-generator-<version>-darwin-amd64` |
| Linux, x86-64 | `edge-policy-generator-<version>-linux-amd64` |
| Linux, ARM64 | `edge-policy-generator-<version>-linux-arm64` |

`SHA256SUMS.txt` in each release lists the checksums.

There is nothing to install. The program is one file.

## Start it

**Windows:** double-click the `.exe`. If SmartScreen warns about an unknown publisher, choose *More info* → *Run anyway* (the binaries are not code-signed).

**macOS:** in Terminal:

```bash
chmod +x edge-policy-generator-*-darwin-*
xattr -d com.apple.quarantine edge-policy-generator-*-darwin-*
./edge-policy-generator-*-darwin-*
```

The `xattr` line is needed once, because the binary is not signed by Apple.

**Linux:**

```bash
chmod +x edge-policy-generator-*-linux-*
./edge-policy-generator-*-linux-*
```

The program starts a small web server on your own computer (`http://127.0.0.1:8767`) and opens it in your browser. Your settings are never sent anywhere; the program only downloads the policy templates and asks GitHub whether a [newer version](#new-versions) is out. To quit, press **Ctrl+C** in the terminal window (or close that window); closing the browser tab leaves the program running.

### Policy templates download

When the program starts, it asks Microsoft's Edge release service (`edgeupdates.microsoft.com`) for the newest policy templates that match the current **Stable** version of Microsoft Edge, and downloads them (about 20 MB, from `msedge.sf.dl.delivery.mp.microsoft.com`). The download is checked against the SHA-256 checksum that Microsoft publishes. A bar at the top of the page shows the progress.

If the download fails, for example because a firewall or proxy blocks one of those hosts, the DNS lookup fails or the connection times out, a warning says why, which built-in version is used instead, and how to fix it, with a **Retry** button. The same reason is printed in the terminal window.

Behind a proxy, set `HTTPS_PROXY` before starting the program, for example `HTTPS_PROXY=http://proxy.example:8080 ./edge-policy-generator-…`. On Windows, use `set HTTPS_PROXY=…` in a command prompt first.

Click **Refresh** at the top right to download the templates again at any time.

## Build a policy file

The screen works like a policy editor in a management console: two steps on the left, **Select Settings** and **Summary**.

### 1. Select Settings

- **Target version:** use the platform and version drop-downs in the toolbar to choose the *platform* (Linux by default, or Windows, macOS, all platforms) and the Microsoft Edge *version* your devices run, or *Latest*. Only settings supported in that version, according to each policy's "Supported versions" data, are listed and exported. See *Which policies work on Linux* below.
- **Find settings:** pick a category under *View by category*, or type in *Search* (press `/` to jump there, `Esc` to clear). Search covers policy names, captions, descriptions and categories. Click *Setting* in the table header to sort A–Z or Z–A.
- **Read about a setting:** click `›` on a row to expand its description, its type and options, the versions it is supported on, and a link to Microsoft's documentation for the policy. Deprecated and obsolete policies are marked.
- **Select settings:**
  - tick the box on a row to include it with its default value (the example from the templates);
  - on on/off settings, click **Enable** or **Disable** for a one-click choice;
  - click **Edit** (or double-click the name) to open **Edit Setting**. It has *Enabled / Disabled* for on/off settings and a typed form for the others: a text box for strings, a number box for integers, a drop-down for settings with fixed options (integer or string), one value per line (or tickboxes) for lists, and a JSON box for dictionaries (some Edge "dictionary" policies, such as *ManagedFavorites*, take a JSON list). *Use default value* leaves the setting out. The *Description* and *Applies to* sections fold out. **Save** keeps your changes and **Cancel** throws them away.
- **Mandatory or recommended:** the *Level* column shows whether each setting can be mandatory, recommended or both. In **Edit Setting**, choose *Mandatory* (users can't change it) or *Recommended* (a default users can change). Only settings that the templates mark as "Can be recommended" can be recommended. This matters for standard Linux installs, which have a separate recommended folder. On UniconOS every file goes to one managed folder, so every setting is applied as mandatory there.
- **Conflicting settings:** some settings have no effect while another setting is selected, for example *DefaultDownloadDirectory* when *DownloadDirectory* is set, *SpellcheckLanguage* when *SpellcheckEnabled* is Disabled, or a deprecated proxy policy when *ProxySettings* is set. Such a row is greyed out with a padlock and can't be ticked. Hover over it to see which setting blocks it and the sentence from the policy description that says so.
- **Review:** the toolbar shows how many settings are selected, and each category shows its count. Tick **View selected only** to see just your selection.
- **Next** goes to the summary. **Clear all** removes the whole selection.

### 2. Summary

Lists every selected setting with its value and level, with **Edit** and **Remove** on each row. On the right:

- **Target:** *UniconOS / eLux* (default) or *Other Linux*, with the folder on the device. You can change the folder; **Use the default folder** puts the default back.
- **Files:** *One file with all settings* (default), or *Separate files for mandatory and recommended settings*.
- Check the live JSON preview, set the file name, and click **Download** (or **Copy**). With separate files, the footer **Download** button downloads both.

A warning appears when settings marked *Recommended* would be applied as mandatory, for example on UniconOS, and when a selected setting has no effect because another selected setting overrides it.

The default file names are `edge-policies.json` and `edge-recommended.json`.

### Import an earlier file

Click **Import…** at the top right, or drag a `.json` file onto the page. Both a plain policy file and one wrapped in `{"policies": …}` are accepted. The settings in the file are added to the current selection (use **Clear all** first to start over). A file whose name contains `recommended` is imported as recommended settings, any other file as mandatory. Settings that don't exist in the templates, or whose value has the wrong type, are reported and skipped.

Your current selection, version, target, folders and file names are also saved in the browser and come back the next time you start the program. They are saved per address, so if the program had to pick another port because 8767 was busy, start it again when the port is free, or import your file.

### Output format

A plain JSON object of policy names and values, which is what Microsoft Edge on Linux reads:

```json
{
  "HomepageLocation": "https://intranet.example.com",
  "RestoreOnStartup": 4
}
```

## Which policies work on Linux

Microsoft's policy templates only list support for **Windows** and **macOS**; there is no Linux column. Microsoft Edge for Linux reads the same JSON policies as other Chromium-based browsers, and in practice the policies that work there are the ones that also work on macOS. Windows-only policies, such as Internet Explorer mode, Application Guard and Windows sign-in integration, do nothing on Linux.

So the **Linux** platform in this program uses each policy's macOS support data, minus a short, hand-curated list of macOS-only features (Microsoft AutoUpdate, iCloud Keychain and similar, see `linux.go`). In *Applies to*, the Linux line is marked *from the macOS data*. Open `edge://policy` on a device to confirm that Edge accepted a policy: unknown or unsupported policies are flagged there.

## Deploy to UniconOS (Unicon eLux)

On UniconOS, every Microsoft Edge policy file goes to **`/setup/microsoft-edge/managed/`** (this is the program's default; you can type another folder in the summary, and the program remembers it). You can upload one file with all settings, or several files (for example one per topic); they all go in the same folder, and Edge combines them. Settings in this folder are applied as mandatory, so users can't change them.

1. In the Scout Console, open **Advanced device configuration → Files** (*Files configured for transfer*) for the devices.
2. Add each downloaded `.json` file as a source, with a destination in `/setup/microsoft-edge/managed/`, for example `/setup/microsoft-edge/managed/edge-policies.json`.
3. Restart the devices. Open `edge://policy` in Microsoft Edge to check the active policies.

Don't put the same policy in two files with different values: the browser does not say which one wins.

## Other Linux systems

Choose *Other Linux* as the target in the summary, and *Separate files* if you use recommended settings. Microsoft Edge's `.deb` and `.rpm` packages read:

| Level | Folder |
| --- | --- |
| Mandatory | `/etc/opt/edge/policies/managed/` |
| Recommended | `/etc/opt/edge/policies/recommended/` |

Open `edge://policy` to confirm the browser loaded your file.

## New versions

When the program starts, it asks GitHub (`api.github.com`) once whether a newer release is out. If there is one, a banner at the top names the new version and links to its download page. **What's new** opens the release notes of every release since the one you run, so you can see which features and fixes you would get. **✕** hides the banner until an even newer version comes out. The check is skipped with `-offline` or `-no-update-check`, and if GitHub can't be reached the program says nothing and works as usual.

## Command-line options

```
-addr string             address to listen on (default "127.0.0.1:8767"; port 0 picks a free port)
-no-browser              do not open a web browser automatically
-offline                 use the built-in copy of the policy templates instead of downloading them
-templates-url string    the Edge releases list (default: Microsoft's), or a direct link to a
                         MicrosoftEdgePolicyTemplates .cab or .zip, for example on a local mirror
-no-update-check         do not ask GitHub whether a newer version of this program is out
-releases-url string     where to ask for the list of releases of this program (default: this
                         repository's GitHub releases API)
-refresh-builtin dir     download the newest templates into dir (for example templates) and exit
-version                 print the version and exit
```

If port 8767 is taken, the program picks a free port and prints the address.

## Build from source

Needs [Go](https://go.dev/dl/) 1.24 or newer.

```bash
go build -o edge-policy-generator .
```

Cross-compile for another system, for example Windows:

```bash
GOOS=windows GOARCH=amd64 go build -o edge-policy-generator.exe .
```

To refresh the built-in offline copy of the policy list:

```bash
go run . -refresh-builtin templates
```

### Where the policy data comes from

Microsoft publishes the templates as `MicrosoftEdgePolicyTemplates.cab`, a cabinet file that holds a zip with ADMX/ADM files, a macOS manifest and an HTML policy list per language. There is no `policy_templates.json`. The program finds the download link in Microsoft's Edge release list, unpacks the cabinet (MSZIP) and the zip in memory, and parses `html/en-US/msedgepolicylist.html`, which has every policy's data type, options, "Supported versions", supported features (such as *Can be recommended*), description and example values. The version comes from the `VERSION` file in the zip.

The conflict rules are read from the policy descriptions each time the list is parsed, so a newly downloaded list brings its own rules. The program looks for sentences such as "This policy has no effect if X is set", "If X is disabled, this policy has no effect", "This policy only takes effect if X is enabled" and "This policy is deprecated. Use X instead". Rules that only apply to some URLs or some values of a list are left out, so a lock always means the whole setting is ignored.

## Releases

Releases are built by GitHub Actions (`.github/workflows/release.yml`). Pushing a tag that starts with `v` builds binaries for Windows, macOS and Linux (amd64 and arm64), bundles the newest policy list as the offline copy, and publishes them with checksums on the Releases page:

```bash
git tag v1.0.0
git push origin v1.0.0
```

## License

MIT, see [LICENSE](LICENSE). The bundled policy list in `templates/` comes from Microsoft's Edge policy templates and remains subject to Microsoft's terms. Microsoft Edge is a trademark of Microsoft Corporation. This project is not affiliated with or endorsed by Microsoft, Google, Citrix or Unicon.
