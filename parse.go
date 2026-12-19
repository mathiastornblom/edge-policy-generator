package main

import (
	"encoding/json"
	"errors"
	"html"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// Policy is one policy as the web UI sees it.
type Policy struct {
	Name          string         `json:"name"`
	Caption       string         `json:"caption"`
	Category      string         `json:"category"`
	Type          string         `json:"type"` // boolean, string, integer, list, dict
	Enum          []EnumItem     `json:"enum,omitempty"`
	Supported     []Support      `json:"supported"`
	Description   []string       `json:"description"` // paragraphs; lines starting with "• " are bullets
	Example       any            `json:"example,omitempty"`
	Recommendable bool           `json:"recommendable"`
	Mandatory     bool           `json:"mandatory"` // false when the policy can only be recommended
	Deprecated    bool           `json:"deprecated"`
	Obsolete      bool           `json:"obsolete"`
	Features      map[string]any `json:"features,omitempty"`
	Locks         []Lock         `json:"locks,omitempty"` // other policies that make this one have no effect
}

// EnumItem is one allowed value of an int-enum or string-enum policy.
type EnumItem struct {
	Value   any    `json:"value"`
	Caption string `json:"caption"`
	ID      string `json:"id,omitempty"` // the option's name in the templates, e.g. ProxyDisabled
}

// Support is one "Supported versions" line: platform since version, until version (0 = still supported).
type Support struct {
	Platform string `json:"platform"` // linux (derived from mac, see linux.go), windows or mac
	Since    int    `json:"since"`
	Until    int    `json:"until,omitempty"`
}

// Templates is the parsed policy list.
type Templates struct {
	Version  string   `json:"version"`
	Policies []Policy `json:"policies"`
}

var (
	reHeading   = regexp.MustCompile(`<h([23])><a name="([^"]+)"></a>([^<]*)</h[23]>`)
	reH4        = regexp.MustCompile(`(?s)<h4>(.*?)</h4>`)
	reSupLine   = regexp.MustCompile(`On (.+?) since (\d+)(?:,? until (\d+)| or later)`)
	reLi        = regexp.MustCompile(`(?s)<li>(.*?)</li>`)
	reExample   = regexp.MustCompile(`(?s)<h6>Example value:</h6>\s*<pre>(.*?)</pre>`)
	reMacEx     = regexp.MustCompile(`(?s)<li>Example value:</li>\s*<pre>(.*?)</pre>`)
	reTag       = regexp.MustCompile(`<[^>]+>`)
	reSpaces    = regexp.MustCompile(`[ \t\r\n]+`)
	reEnumLine  = regexp.MustCompile(`^\*\s+(\S+) \((.*?)\) = (.*)$`)
	rePlistScal = regexp.MustCompile(`^<(true|false)/>$|^<integer>(-?\d+)</integer>$|^<string>(.*)</string>$`)
)

// ParsePolicyList parses msedgepolicylist.html from the Edge policy templates.
func ParsePolicyList(doc []byte) (*Templates, error) {
	s := string(doc)
	t := &Templates{}
	heads := reHeading.FindAllStringSubmatchIndex(s, -1)
	category := ""
	seen := map[string]bool{}
	for i, h := range heads {
		level := s[h[2]:h[3]]
		anchor := s[h[4]:h[5]]
		if level == "2" {
			category = strings.TrimSuffix(anchor, "-policies")
			if category == "Additional" {
				category = "Additional settings"
			}
			continue
		}
		end := len(s)
		if i+1 < len(heads) {
			end = heads[i+1][0]
		}
		if seen[anchor] {
			continue
		}
		p, ok := parsePolicy(anchor, category, s[h[1]:end])
		if ok {
			seen[anchor] = true
			t.Policies = append(t.Policies, p)
		}
	}
	if len(t.Policies) < 100 {
		return nil, errors.New("policy list has too few policies; the file format may have changed")
	}
	sort.Slice(t.Policies, func(a, b int) bool { return t.Policies[a].Name < t.Policies[b].Name })
	addLinuxSupport(t.Policies)
	addLocks(t.Policies)
	return t, nil
}

func parsePolicy(name, category, body string) (Policy, bool) {
	p := Policy{Name: name, Category: category, Mandatory: true}
	if m := reH4.FindStringSubmatch(body); m != nil {
		c := text(m[1])
		switch {
		case strings.HasSuffix(c, "(obsolete)"):
			p.Obsolete = true
			c = strings.TrimSpace(strings.TrimSuffix(c, "(obsolete)"))
		case strings.HasSuffix(c, "(deprecated)"):
			p.Deprecated = true
			c = strings.TrimSpace(strings.TrimSuffix(c, "(deprecated)"))
		}
		p.Caption = c
	}
	sections := map[string]string{}
	for _, part := range strings.Split(body, "<h5>")[1:] {
		head, rest, ok := strings.Cut(part, "</h5>")
		if !ok {
			continue
		}
		head = strings.TrimSuffix(strings.TrimSpace(head), ":")
		if _, dup := sections[head]; !dup {
			sections[head] = rest
		}
	}

	switch dt := text(sections["Data Type"]); {
	case strings.HasPrefix(dt, "Boolean"):
		p.Type = "boolean"
	case strings.HasPrefix(dt, "Integer"):
		p.Type = "integer"
	case strings.HasPrefix(dt, "String"):
		p.Type = "string"
	case strings.HasPrefix(dt, "List of strings"):
		p.Type = "list"
	case strings.HasPrefix(dt, "Dictionary"):
		p.Type = "dict"
	default:
		return p, false
	}

	for _, li := range reLi.FindAllStringSubmatch(sections["Supported versions"], -1) {
		m := reSupLine.FindStringSubmatch(text(li[1]))
		if m == nil {
			continue
		}
		since, _ := strconv.Atoi(m[2])
		until, _ := strconv.Atoi(m[3])
		where := strings.ToLower(m[1])
		if strings.Contains(where, "windows") {
			p.Supported = append(p.Supported, Support{Platform: "windows", Since: since, Until: until})
		}
		if strings.Contains(where, "macos") {
			p.Supported = append(p.Supported, Support{Platform: "mac", Since: since, Until: until})
		}
	}

	p.Features = map[string]any{}
	for _, li := range reLi.FindAllStringSubmatch(sections["Supported features"], -1) {
		k, v, ok := strings.Cut(text(li[1]), ":")
		if !ok {
			continue
		}
		k, v = strings.TrimSpace(k), strings.TrimSpace(v)
		p.Features[k] = strings.HasPrefix(v, "Yes")
	}
	p.Recommendable = p.Features["Can be recommended"] == true
	if v, ok := p.Features["Can be mandatory"]; ok && v == false {
		p.Mandatory = false
	}

	desc := strings.TrimSpace(sections["Description"])
	// Options are listed at the end of the description:
	// "Policy options mapping:<br><br>* Name (value) = Caption<br><br>…Use the preceding information when configuring this policy."
	if i := strings.Index(desc, "Policy options mapping:"); i >= 0 {
		var items []EnumItem
		for _, line := range strings.Split(desc[i:], "<br>") {
			m := reEnumLine.FindStringSubmatch(strings.TrimSpace(text(line)))
			if m == nil {
				continue
			}
			var v any = m[2]
			if p.Type == "integer" {
				n, err := strconv.Atoi(m[2])
				if err != nil {
					continue
				}
				v = n
			}
			items = append(items, EnumItem{Value: v, Caption: m[3], ID: m[1]})
		}
		if len(items) > 0 && p.Type != "boolean" && p.Type != "dict" {
			p.Enum = items
			desc = desc[:i]
		}
	}
	p.Description = paragraphs(desc)
	p.Example = parseExample(p.Type, body)
	return p, true
}

// parseExample reads the Windows example value, or the macOS one when there is no Windows example.
func parseExample(typ, body string) any {
	if m := reExample.FindStringSubmatch(body); m != nil {
		ex := strings.TrimSpace(html.UnescapeString(m[1]))
		switch typ {
		case "boolean", "integer":
			if strings.HasPrefix(ex, "0x") {
				n, err := strconv.ParseInt(ex[2:], 16, 64)
				if err == nil {
					if typ == "boolean" {
						return n != 0
					}
					return int(n)
				}
			}
		case "string":
			var out string
			if json.Unmarshal([]byte(ex), &out) == nil {
				return out
			}
		case "list":
			var list []any
			for _, line := range strings.Split(ex, "\n") {
				_, v, ok := strings.Cut(line, " = ")
				var item any
				if ok && json.Unmarshal([]byte(strings.TrimSpace(v)), &item) == nil {
					list = append(list, item)
				}
			}
			if list != nil {
				return list
			}
		case "dict":
			if _, j, ok := strings.Cut(ex, " = "); ok {
				var out any
				if json.Unmarshal([]byte(j), &out) == nil {
					return out
				}
			}
		}
	}
	if m := reMacEx.FindStringSubmatch(body); m != nil {
		ex := strings.TrimSpace(html.UnescapeString(m[1]))
		if sm := rePlistScal.FindStringSubmatch(ex); sm != nil {
			switch {
			case sm[1] != "" && typ == "boolean":
				return sm[1] == "true"
			case sm[2] != "" && typ == "integer":
				n, _ := strconv.Atoi(sm[2])
				return n
			case typ == "string" && strings.HasPrefix(ex, "<string>"):
				return sm[3]
			}
		}
	}
	return nil
}

// text turns an HTML fragment into plain text.
func text(h string) string {
	return strings.TrimSpace(reSpaces.ReplaceAllString(html.UnescapeString(reTag.ReplaceAllString(h, "")), " "))
}

// paragraphs splits description HTML into plain-text paragraphs and bullets.
// Edge descriptions separate paragraphs with <br> and mark bullets with "* " or "- ".
func paragraphs(h string) []string {
	r := strings.NewReplacer("<p>", "\x00", "</p>", "\x00", "<ul>", "\x00", "</ul>", "\x00", "<li>", "\x00• ", "</li>", "\x00", "<br/>", "\x00", "<br />", "\x00", "<br>", "\x00")
	var out []string
	for _, part := range strings.Split(r.Replace(h), "\x00") {
		t := text(part)
		if strings.HasPrefix(t, "* ") || strings.HasPrefix(t, "- ") {
			t = "• " + strings.TrimSpace(t[2:])
		}
		if t != "" && t != "•" {
			out = append(out, t)
		}
	}
	return out
}
