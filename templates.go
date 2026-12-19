package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	// defaultReleasesURL lists Microsoft Edge releases, including the policy templates.
	defaultReleasesURL = "https://edgeupdates.microsoft.com/api/products?view=enterprise"
	policyList         = "html/en-US/msedgepolicylist.html"
	versionFile        = "VERSION"
)

// templatesURL can be changed with -templates-url: either the releases list
// (JSON) or a direct link to a MicrosoftEdgePolicyTemplates .cab or .zip, for
// example on a local mirror.
var templatesURL = defaultReleasesURL

// downloaded counts the bytes received during the current download.
var downloaded atomic.Int64

// DownloadStatus is what the page shows about the policy templates download.
type DownloadStatus struct {
	State     string    `json:"state"` // idle, downloading, live, embedded
	Offline   bool      `json:"offline"`
	URL       string    `json:"url"`
	Started   time.Time `json:"started,omitzero"`
	Finished  time.Time `json:"finished,omitzero"`
	Bytes     int64     `json:"bytes"`
	Elapsed   float64   `json:"elapsed"` // seconds
	Version   string    `json:"version,omitempty"`
	Policies  int       `json:"policies,omitempty"`
	Reason    string    `json:"reason,omitempty"` // plain-language reason the download failed
	Detail    string    `json:"detail,omitempty"` // the technical error
	FetchedAt time.Time `json:"fetchedAt,omitzero"`
}

func newHTTPClient(timeout time.Duration) *http.Client {
	tr := http.DefaultTransport.(*http.Transport).Clone() // keeps HTTPS_PROXY / HTTP_PROXY support
	tr.DialContext = (&net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}).DialContext
	tr.TLSHandshakeTimeout = 10 * time.Second
	tr.ResponseHeaderTimeout = 20 * time.Second
	c := &http.Client{Timeout: timeout, Transport: tr}
	if newHTTPClientHook != nil {
		newHTTPClientHook(c)
	}
	return c
}

// newHTTPClientHook lets tests change the HTTP clients, for example to trust a test server.
var newHTTPClientHook func(*http.Client)

// friendlyError explains a policy templates download error in plain language.
func friendlyError(err error) string { return friendlyErrorFor(templatesURL, err) }

// friendlyErrorFor explains an error downloading from rawURL in plain language.
func friendlyErrorFor(rawURL string, err error) string {
	host := "the download server"
	var ue *url.Error
	if errors.As(err, &ue) {
		if u, e := url.Parse(ue.URL); e == nil && u.Host != "" {
			host = u.Host
		}
	} else if u, e := url.Parse(rawURL); e == nil && u.Host != "" {
		host = u.Host
	}
	var dnsErr *net.DNSError
	var certErr *tls.CertificateVerificationError
	var unknownAuth x509.UnknownAuthorityError
	var httpErr *httpStatusError
	var netErr net.Error
	switch {
	case errors.As(err, &dnsErr):
		return fmt.Sprintf("Could not look up %s. The computer may be offline, or DNS is blocked.", host)
	case errors.As(err, &certErr), errors.As(err, &unknownAuth):
		return fmt.Sprintf("The secure connection to %s was not trusted. A proxy or firewall that inspects HTTPS traffic may be in the way.", host)
	case errors.As(err, &httpErr):
		if u, e := url.Parse(httpErr.url); e == nil && u.Host != "" {
			host = u.Host
		}
		switch httpErr.code {
		case http.StatusProxyAuthRequired:
			return "A proxy server asks for a login (HTTP 407). Set HTTPS_PROXY with credentials, or download on another network."
		case http.StatusForbidden, http.StatusUnavailableForLegalReasons:
			return fmt.Sprintf("Access to %s was refused (HTTP %d). A proxy or web filter may be blocking it.", host, httpErr.code)
		}
		return fmt.Sprintf("%s answered with an error (HTTP %d).", host, httpErr.code)
	case errors.Is(err, syscall.ECONNREFUSED):
		return fmt.Sprintf("The connection to %s was refused. A firewall may be blocking it.", host)
	case errors.Is(err, syscall.ECONNRESET), errors.Is(err, io.ErrUnexpectedEOF), errors.Is(err, io.EOF):
		return fmt.Sprintf("The connection to %s was cut off. A firewall or proxy may be blocking it.", host)
	case errors.Is(err, syscall.ENETUNREACH), errors.Is(err, syscall.EHOSTUNREACH):
		return "There is no network route to the internet. The computer may be offline."
	case errors.As(err, &netErr) && netErr.Timeout():
		return fmt.Sprintf("The connection to %s timed out. A firewall may be silently blocking it, or the network is very slow.", host)
	case errors.Is(err, errChecksum):
		return "The downloaded policy templates did not match Microsoft's checksum. A proxy may have changed the file."
	case errors.Is(err, errParse) && rawURL == templatesURL:
		return "The policy templates were downloaded but could not be read. Their format may have changed."
	case errors.Is(err, errParse):
		return "The file was downloaded but could not be read. Its format may have changed."
	}
	return fmt.Sprintf("The download from %s failed.", host)
}

type httpStatusError struct {
	code int
	url  string
}

func (e *httpStatusError) Error() string {
	return fmt.Sprintf("GET %s: HTTP %d %s", e.url, e.code, http.StatusText(e.code))
}

var (
	errParse    = errors.New("could not read the policy templates")
	errChecksum = errors.New("checksum mismatch")
)

//go:embed templates/msedgepolicylist.html.gz
var embeddedList []byte

//go:embed templates/VERSION
var embeddedVersion string

type templatesCache struct {
	stMu   sync.Mutex
	status DownloadStatus

	mu       sync.Mutex
	json     []byte
	source   string // "live" or "embedded"
	version  string
	count    int
	fetchErr string
}

type templatesResult struct {
	json     []byte
	source   string
	version  string
	count    int
	fetchErr string
}

func (c *templatesCache) get(offline, refresh bool) (templatesResult, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.json != nil && !refresh {
		return c.result(), nil
	}
	c.fetchErr = ""
	var reason, detail string
	if !offline {
		start := time.Now()
		downloaded.Store(0)
		c.setStatus(func(s *DownloadStatus) {
			*s = DownloadStatus{State: "downloading", URL: templatesURL, Started: start}
		})
		t, src, err := fetchLive()
		if err == nil {
			if err = c.store(t, "live"); err == nil {
				log.Printf("downloaded policy templates %s (%d policies, %.1f MB) from %s in %s", t.Version, len(t.Policies), float64(downloaded.Load())/1e6, src, time.Since(start).Round(time.Millisecond))
				c.setStatus(func(s *DownloadStatus) {
					s.State, s.URL, s.Finished, s.Version, s.Policies, s.FetchedAt = "live", src, time.Now(), t.Version, len(t.Policies), time.Now()
				})
				return c.result(), nil
			}
		}
		reason, detail = friendlyError(err), err.Error()
		c.fetchErr = reason
		log.Printf("could not download the policy templates, using the built-in copy: %s (%v)", reason, err)
	}
	t, err := embeddedTemplates()
	if err != nil {
		return templatesResult{}, err
	}
	if err := c.store(t, "embedded"); err != nil {
		return templatesResult{}, err
	}
	c.setStatus(func(s *DownloadStatus) {
		s.State, s.Offline, s.URL, s.Finished = "embedded", offline, templatesURL, time.Now()
		s.Reason, s.Detail, s.Version, s.Policies = reason, detail, t.Version, len(t.Policies)
	})
	return c.result(), nil
}

func (c *templatesCache) setStatus(f func(*DownloadStatus)) {
	c.stMu.Lock()
	defer c.stMu.Unlock()
	f(&c.status)
}

// Status reports the download state without waiting for a download to finish.
func (c *templatesCache) Status() DownloadStatus {
	c.stMu.Lock()
	defer c.stMu.Unlock()
	s := c.status
	if s.State == "" {
		s.State = "idle"
	}
	s.Bytes = downloaded.Load()
	if !s.Started.IsZero() {
		end := s.Finished
		if end.IsZero() || s.State == "downloading" {
			end = time.Now()
		}
		s.Elapsed = end.Sub(s.Started).Seconds()
	}
	return s
}

func (c *templatesCache) store(t *Templates, source string) error {
	data, err := jsonMarshal(t)
	if err != nil {
		return err
	}
	c.json, c.source, c.version, c.count = data, source, t.Version, len(t.Policies)
	return nil
}

func (c *templatesCache) result() templatesResult {
	return templatesResult{json: c.json, source: c.source, version: c.version, count: c.count, fetchErr: c.fetchErr}
}

func embeddedTemplates() (*Templates, error) {
	zr, err := gzip.NewReader(bytes.NewReader(embeddedList))
	if err != nil {
		return nil, err
	}
	doc, err := io.ReadAll(zr)
	if err != nil {
		return nil, err
	}
	t, err := ParsePolicyList(doc)
	if err != nil {
		return nil, err
	}
	t.Version = parseVersionFile(embeddedVersion)
	return t, nil
}

// parseVersionFile turns "MAJOR=160\nMINOR=0\nBUILD=4443\nPATCH=27" into "160.0.4443.27".
func parseVersionFile(s string) string {
	v := map[string]string{}
	for _, line := range strings.Split(s, "\n") {
		if k, val, ok := strings.Cut(strings.TrimSpace(line), "="); ok {
			v[k] = val
		}
	}
	if v["MAJOR"] == "" {
		return ""
	}
	return strings.Join([]string{v["MAJOR"], v["MINOR"], v["BUILD"], v["PATCH"]}, ".")
}

// release is one entry of the Edge releases list.
type release struct {
	ProductVersion string
	Platform       string
	PublishedTime  string
	Artifacts      []struct {
		ArtifactName  string
		Location      string
		Hash          string
		HashAlgorithm string
	}
}

type product struct {
	Product  string
	Releases []release
}

// templatesSource is where to download the policy templates from.
type templatesSource struct {
	url     string
	sha256  string // expected checksum, when the releases list gives one
	version string
}

// pickTemplates chooses the policy templates that match the current Stable
// release of Microsoft Edge: the newest templates of the highest Stable major
// version. If there is no match, it falls back to the newest templates.
func pickTemplates(products []product) (templatesSource, error) {
	stable := 0
	var policies []release
	for _, p := range products {
		switch p.Product {
		case "Stable":
			for _, r := range p.Releases {
				stable = max(stable, majorOf(r.ProductVersion))
			}
		case "Policy":
			policies = append(policies, p.Releases...)
		}
	}
	sort.Slice(policies, func(a, b int) bool { return versionLess(policies[b].ProductVersion, policies[a].ProductVersion) })
	pick := -1
	for i, r := range policies {
		if stable == 0 || majorOf(r.ProductVersion) == stable {
			pick = i
			break
		}
	}
	if pick < 0 && len(policies) > 0 {
		pick = 0
	}
	if pick < 0 {
		return templatesSource{}, fmt.Errorf("%w: no policy templates in the Edge releases list", errParse)
	}
	r := policies[pick]
	for _, a := range r.Artifacts {
		if a.Location != "" && (a.ArtifactName == "cab" || a.ArtifactName == "zip") {
			src := templatesSource{url: a.Location, version: r.ProductVersion}
			if strings.EqualFold(a.HashAlgorithm, "SHA256") {
				src.sha256 = strings.ToLower(a.Hash)
			}
			return src, nil
		}
	}
	return templatesSource{}, fmt.Errorf("%w: policy templates %s have no download link", errParse, r.ProductVersion)
}

func majorOf(v string) int {
	n, _ := strconv.Atoi(strings.SplitN(v, ".", 2)[0])
	return n
}

func versionLess(a, b string) bool {
	pa, pb := strings.Split(a, "."), strings.Split(b, ".")
	for i := 0; i < len(pa) || i < len(pb); i++ {
		var x, y int
		if i < len(pa) {
			x, _ = strconv.Atoi(pa[i])
		}
		if i < len(pb) {
			y, _ = strconv.Atoi(pb[i])
		}
		if x != y {
			return x < y
		}
	}
	return false
}

// fetchLive downloads the newest policy templates and parses the English policy list.
// It returns the templates and the URL they came from.
func fetchLive() (*Templates, string, error) {
	data, src, err := fetchArchive()
	if err != nil {
		return nil, src.url, err
	}
	doc, ver, err := policyFiles(data)
	if err != nil {
		return nil, src.url, err
	}
	t, err := ParsePolicyList(doc)
	if err != nil {
		return nil, src.url, fmt.Errorf("%w: %v", errParse, err)
	}
	if t.Version = parseVersionFile(ver); t.Version == "" {
		t.Version = src.version
	}
	return t, src.url, nil
}

// fetchArchive downloads the policy templates .cab (or .zip).
func fetchArchive() ([]byte, templatesSource, error) {
	src := templatesSource{url: templatesURL}
	lower := strings.ToLower(strings.SplitN(templatesURL, "?", 2)[0])
	if !strings.HasSuffix(lower, ".cab") && !strings.HasSuffix(lower, ".zip") {
		body, err := httpGet(templatesURL, 60*time.Second, 32<<20)
		if err != nil {
			return nil, src, err
		}
		var products []product
		if err := json.Unmarshal(body, &products); err != nil {
			return nil, src, fmt.Errorf("%w: releases list: %v", errParse, err)
		}
		if src, err = pickTemplates(products); err != nil {
			return nil, templatesSource{url: templatesURL}, err
		}
	}
	data, err := httpGet(src.url, 10*time.Minute, 512<<20)
	if err != nil {
		return nil, src, err
	}
	if src.sha256 != "" {
		sum := sha256.Sum256(data)
		if hex.EncodeToString(sum[:]) != src.sha256 {
			return nil, src, fmt.Errorf("%w: %s", errChecksum, src.url)
		}
	}
	return data, src, nil
}

// policyFiles returns the English policy list and the VERSION file from a templates .cab or .zip.
func policyFiles(data []byte) (doc []byte, ver string, err error) {
	if bytes.HasPrefix(data, []byte("MSCF")) {
		_, zipData, err := extractCab(data, func(name string) bool { return strings.HasSuffix(strings.ToLower(name), ".zip") })
		if err != nil {
			return nil, "", fmt.Errorf("%w: %v", errParse, err)
		}
		data = zipData
	}
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, "", fmt.Errorf("%w: %v", errParse, err)
	}
	if doc, err = readZipFile(zr, policyList); err != nil {
		return nil, "", err
	}
	if v, err := readZipFile(zr, versionFile); err == nil {
		ver = string(v)
	}
	return doc, ver, nil
}

// refreshBuiltin downloads the newest templates and writes the built-in copy
// into dir (used by the release workflow before building).
func refreshBuiltin(dir string) error {
	data, src, err := fetchArchive()
	if err != nil {
		return err
	}
	doc, ver, err := policyFiles(data)
	if err != nil {
		return err
	}
	t, err := ParsePolicyList(doc)
	if err != nil {
		return err
	}
	var gz bytes.Buffer
	zw, _ := gzip.NewWriterLevel(&gz, gzip.BestCompression)
	zw.Write(doc)
	if err := zw.Close(); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "msedgepolicylist.html.gz"), gz.Bytes(), 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "VERSION"), []byte(strings.TrimSpace(ver)+"\n"), 0o644); err != nil {
		return err
	}
	fmt.Printf("Wrote policy templates %s (%d policies) from %s to %s\n", parseVersionFile(ver), len(t.Policies), src.url, dir)
	return nil
}

func readZipFile(zr *zip.Reader, name string) ([]byte, error) {
	for _, f := range zr.File {
		if !strings.EqualFold(f.Name, name) {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		defer rc.Close()
		return io.ReadAll(io.LimitReader(rc, 64<<20))
	}
	return nil, fmt.Errorf("%w: %s not found in the templates", errParse, name)
}

func httpGet(u string, timeout time.Duration, limit int64) ([]byte, error) {
	client := newHTTPClient(timeout)
	req, err := http.NewRequest(http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", "edge-policy-generator/"+version)
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, &httpStatusError{code: resp.StatusCode, url: u}
	}
	return io.ReadAll(io.LimitReader(countingReader{resp.Body}, limit))
}

// countingReader adds the bytes it reads to the download counter.
type countingReader struct{ r io.Reader }

func (c countingReader) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	downloaded.Add(int64(n))
	return n, err
}
