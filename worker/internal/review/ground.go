package review

import (
	"fmt"
	"slices"
	"strings"
)

// Severities a finding may carry.
var Severities = []string{"blocker", "major", "minor", "nit"}

// Reason codes recorded in runs.stats for dropped findings.
const (
	CodeNotInDiff       = "ungrounded_line"
	CodeFileNotInDiff   = "ungrounded_path"
	CodeWrongSide       = "wrong_side"
	CodeUnknownSeverity = "unknown_severity"
	CodeEmptyMessage    = "empty_message"
	CodeEmptyWhy        = "empty_why"
)

// Context is what grounding checks against: the PR diff, the rule files at
// the base sha, and the ids of evidence the worker collected (when any).
// Nothing here comes from the model. Evidence is optional support; a
// finding without a citation is normal.
type Context struct {
	Diff     map[string]Lines  // path -> commentable RIGHT lines
	Rules    map[string]string // source path -> file text at base sha
	Evidence map[string]bool   // evidence ids
}

// Dropped is a finding grounding refused, and why.
type Dropped struct {
	Finding Finding
	Reason  string
	Code    string
}

// Outcome is the result of grounding one model reply.
type Outcome struct {
	Kept              []Finding
	Dropped           []Dropped
	PolicyStripped    int
	EvidenceStripped  int
	BlockerDowngraded int
}

// Ground keeps the findings that cite a real diff line and explain the
// defect, and drops the rest with a reason. A dropped finding is never
// posted. A missing or invalid policy citation, or an unknown evidence
// id, is stripped and the finding is kept if the rest grounds. Severity
// "blocker" without a resolved AGENTS.md invariant is downgraded to major.
func Ground(out Output, c Context) Outcome {
	var o Outcome
	for _, raw := range out.Findings {
		f := raw
		if reason, code := c.refuse(f); reason != "" {
			o.Dropped = append(o.Dropped, Dropped{Finding: f, Reason: reason, Code: code})
			continue
		}
		if n := c.stripRule(&f); n > 0 {
			o.PolicyStripped += n
		}
		if n := c.stripEvidence(&f); n > 0 {
			o.EvidenceStripped += n
		}
		if f.Severity == "blocker" && !isInvariant(f.Rule) {
			f.Severity = "major"
			o.BlockerDowngraded++
		}
		if f.Rule != nil {
			f.Kind = "policy"
		} else {
			f.Kind = "general"
		}
		o.Kept = append(o.Kept, f)
	}
	return o
}

// Canonical resolves a rule key ("AGENTS.md#invariants-1") to the spelling
// Ground gives kept findings ("AGENTS.md#invariants-never-break-these-1").
// ok is false if the source is not a rule file here or the anchor does not
// resolve.
func (c Context) Canonical(key string) (string, bool) {
	i := strings.LastIndex(key, "#")
	if i < 0 {
		return "", false
	}
	text, ok := c.Rules[key[:i]]
	if !ok {
		return "", false
	}
	anchor, ok := canonicalAnchor(key[:i], text, key[i+1:])
	return key[:i] + "#" + anchor, ok
}

func (c Context) refuse(f Finding) (string, string) {
	if reason, code := c.diffLine(f); reason != "" {
		return reason, code
	}
	return shape(f)
}

func shape(f Finding) (string, string) {
	switch {
	case !slices.Contains(Severities, f.Severity):
		return fmt.Sprintf("unknown severity %q", f.Severity), CodeUnknownSeverity
	case strings.TrimSpace(f.Message) == "":
		return "empty message", CodeEmptyMessage
	case strings.TrimSpace(f.Why) == "":
		return "empty why", CodeEmptyWhy
	}
	return "", ""
}

func (c Context) diffLine(f Finding) (string, string) {
	lines, ok := c.Diff[f.Path]
	switch {
	case !ok:
		return fmt.Sprintf("%s is not in the diff", f.Path), CodeFileNotInDiff
	case f.Side != "RIGHT":
		return fmt.Sprintf("side %q: only RIGHT (new code) lines are reviewed", f.Side), CodeWrongSide
	case !lines[f.Line]:
		return fmt.Sprintf("%s:%d is not a line of the diff", f.Path, f.Line), CodeNotInDiff
	}
	return "", ""
}

// stripRule removes an invalid or empty policy citation and keeps the
// finding. A valid citation is canonicalized in place. Returns 1 if a
// present citation was stripped.
func (c Context) stripRule(f *Finding) int {
	if !f.Rule.present() {
		f.Rule = nil
		return 0
	}
	if reason := c.ruleOK(*f.Rule); reason != "" {
		f.Rule = nil
		return 1
	}
	anchor, _ := canonicalAnchor(f.Rule.Source, c.Rules[f.Rule.Source], f.Rule.Anchor)
	cp := *f.Rule
	cp.Anchor = anchor
	f.Rule = &cp
	return 0
}

func (c Context) ruleOK(r Rule) string {
	text, ok := c.Rules[r.Source]
	if !ok {
		return fmt.Sprintf("rule source %q is not a configured rule file", r.Source)
	}
	sp, ok := span(r.Source, text, r.Anchor)
	quote := normalize(r.Quote)
	switch {
	case !ok:
		return fmt.Sprintf("anchor %q not found in %s", r.Anchor, r.Source)
	case len(quote) < minQuote:
		return fmt.Sprintf("quote shorter than %d characters", minQuote)
	case !strings.Contains(normalize(sp), quote):
		return fmt.Sprintf("quote is not verbatim in %s", r.Key())
	}
	return ""
}

// stripEvidence drops unknown evidence ids and keeps the finding. Returns
// the number of ids removed.
func (c Context) stripEvidence(f *Finding) int {
	if len(f.Evidence) == 0 {
		return 0
	}
	kept := make([]string, 0, len(f.Evidence))
	n := 0
	for _, id := range f.Evidence {
		if c.Evidence[id] {
			kept = append(kept, id)
			continue
		}
		n++
	}
	f.Evidence = kept
	return n
}

// isInvariant reports whether the citation is a resolved AGENTS.md
// invariant, the only severity that may stay "blocker".
func isInvariant(r *Rule) bool {
	if r == nil {
		return false
	}
	if r.Source != "AGENTS.md" {
		return false
	}
	a := r.Anchor
	return a == "invariants" || strings.HasPrefix(a, "invariants-")
}
