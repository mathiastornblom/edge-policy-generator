package main

import (
	"regexp"
	"strconv"
	"strings"
)

// Lock says that a policy has no effect while another policy is set, or is set
// to a given value. The page greys out a locked row and shows Reason on hover.
type Lock struct {
	By     string `json:"by"`              // the policy that wins
	When   string `json:"when"`            // "set" (any value) or "equals"
	Value  any    `json:"value,omitempty"` // for "equals"
	Reason string `json:"reason"`          // the sentence from the policy templates
}

// The locks are read from the policy descriptions every time the templates are
// parsed, so a newly downloaded policy list brings its own rules with it.
var (
	reSentenceEnd = regexp.MustCompile(`([.!?])\s+`)
	reWord        = regexp.MustCompile(`[A-Za-z][A-Za-z0-9]+`)

	// The described policy has no effect in some case.
	reMoot = regexp.MustCompile(`(?i)(this policy(?:'s value)? (?:setting )?(?:has no effect|is ignored|will be ignored|does nothing)|this (?:list|setting) is ignored|has no effect (?:unless|if)|overrides this policy|only takes effect if)`)
	// The described policy wins over the policies named in the sentence.
	reOverrides = regexp.MustCompile(`(?i)(this (?:policy|setting) (?:will )?overrides?\b|it takes precedence over the|which it will override|while overriding the)`)
	// Policies that only win for matching URLs or origins, not as a whole.
	rePerSite = regexp.MustCompile(`(ForUrls|ForOrigins|ForSites)$`)

	reUnless   = regexp.MustCompile(`(?i)\bunless\b|\bonly takes effect if\b`)
	reOnTrue   = regexp.MustCompile(`(?i)\b(?:is|are) (?:set to )?(?:Enabled|true)\b|\bset to (?:Enabled|True)\b`)
	reOnFalse  = regexp.MustCompile(`(?i)\b(?:is|are) (?:set to )?(?:Disabled|false)\b|\bset to (?:Disabled|False)\b`)
	reOnUnset  = regexp.MustCompile(`(?i)\b(?:unset|not set|left unset|empty)\b`)
	reOnSet    = regexp.MustCompile(`(?i)\b(?:is set|is specified|if present|former is specified|is configured|has not been (?:specified|set))\b`)
	reEnumVal  = regexp.MustCompile(`\(value (-?\d+)\)`)
	reOnlyPart = regexp.MustCompile(`(?i)\band (?:does not|doesn't)\b|\b(?:does not|doesn't) (?:include|contain)\b`)
	reTrueOrUn = regexp.MustCompile(`(?i)\b(?:Enabled|true) or unset\b`)
)

// addLocks fills in Policy.Locks for every policy in the list.
func addLocks(list []Policy) {
	byName := make(map[string]*Policy, len(list))
	for i := range list {
		byName[list[i].Name] = &list[i]
	}
	add := func(target *Policy, l Lock) {
		if target == nil || l.By == target.Name {
			return
		}
		for _, have := range target.Locks {
			if have.By == l.By && have.When == l.When && have.Value == l.Value {
				return
			}
		}
		target.Locks = append(target.Locks, l)
	}

	for i := range list {
		p := &list[i]
		for n, s := range sentences(p.Description) {
			refs := policyNames(s, p.Name, byName)
			if len(refs) == 0 {
				continue
			}
			lower := strings.ToLower(s)

			// A deprecated policy names its replacement near the top. Edge uses
			// the replacement when both are set.
			if p.Deprecated && n < 3 && strings.Contains(lower, "instead") &&
				(strings.Contains(lower, "use ") || strings.Contains(lower, "using ")) {
				for _, r := range refs {
					reason := s
					if !strings.Contains(lower, "deprecated") {
						reason = "This policy is deprecated. " + s
					}
					add(p, Lock{By: r, When: "set", Reason: reason})
				}
				continue
			}

			if (reMoot.MatchString(s) || strings.Contains(s, p.Name+" is ignored")) && len(refs) == 1 {
				if l, ok := mootLock(s, refs[0], byName[refs[0]]); ok {
					add(p, l)
				}
				continue
			}

			if reOverrides.MatchString(s) && !rePerSite.MatchString(p.Name) {
				for _, r := range refs {
					add(byName[r], Lock{By: p.Name, When: "set", Reason: p.Name + ": " + s})
				}
			}
		}
	}

	// Two policies that each switch the other off would both be locked; drop such pairs.
	for i := range list {
		p := &list[i]
		kept := p.Locks[:0]
		for _, l := range p.Locks {
			if other := byName[l.By]; other != nil && other.lockedBy(p.Name) {
				continue
			}
			kept = append(kept, l)
		}
		p.Locks = kept
		if len(p.Locks) == 0 {
			p.Locks = nil
		}
	}
}

func (p *Policy) lockedBy(name string) bool {
	for _, l := range p.Locks {
		if l.By == name {
			return true
		}
	}
	return false
}

// mootLock works out when the sentence says the described policy has no effect.
func mootLock(s, by string, ctl *Policy) (Lock, bool) {
	l := Lock{By: by, Reason: s}
	if reOnlyPart.MatchString(s) {
		// "ignored if X is set and does not include Basic": depends on X's content.
		return l, false
	}
	boolean := ctl != nil && ctl.Type == "boolean"
	switch {
	case reUnless.MatchString(s):
		// "has no effect unless X is Enabled": locked while X is Disabled.
		if !boolean {
			return l, false
		}
		switch {
		case reOnTrue.MatchString(s):
			l.When, l.Value = "equals", false
		case reOnFalse.MatchString(s):
			l.When, l.Value = "equals", true
		default:
			return l, false
		}
	case reTrueOrUn.MatchString(s) && boolean:
		l.When, l.Value = "equals", true
	case reOnUnset.MatchString(s):
		// "If X is unset, this policy has no effect" is a dependency, not a conflict.
		return l, false
	case reEnumVal.MatchString(s) && ctl != nil && ctl.Type == "integer":
		m := reEnumVal.FindStringSubmatch(s)
		n, _ := strconv.Atoi(m[1])
		l.When, l.Value = "equals", n
	case boolean && reOnTrue.MatchString(s):
		l.When, l.Value = "equals", true
	case boolean && reOnFalse.MatchString(s):
		l.When, l.Value = "equals", false
	case boolean && strings.Contains(strings.ToLower(s), " enabled"):
		l.When, l.Value = "equals", true
	case boolean && strings.Contains(strings.ToLower(s), " disabled"):
		l.When, l.Value = "equals", false
	case boolean && strings.Contains(strings.ToLower(s), "new tab page"):
		// "If the homepage is set to the New Tab Page, by the user or HomepageIsNewTabPage, …"
		l.When, l.Value = "equals", true
	case reOnSet.MatchString(s), strings.Contains(s, "overrides this policy"):
		l.When = "set"
	default:
		return l, false
	}
	return l, true
}

// sentences splits description paragraphs into sentences.
func sentences(paras []string) []string {
	var out []string
	for _, para := range paras {
		para = strings.TrimPrefix(para, "• ")
		for _, s := range strings.Split(reSentenceEnd.ReplaceAllString(para, "$1\x00"), "\x00") {
			if s = strings.TrimSpace(s); s != "" {
				out = append(out, s)
			}
		}
	}
	return out
}

// policyNames returns the known policy names in s, other than self, in order.
func policyNames(s, self string, known map[string]*Policy) []string {
	var out []string
	seen := map[string]bool{self: true}
	for _, w := range reWord.FindAllString(s, -1) {
		if known[w] != nil && !seen[w] {
			seen[w] = true
			out = append(out, w)
		}
	}
	return out
}
