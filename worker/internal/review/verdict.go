package review

import (
	"fmt"
	"slices"
	"strings"
)

// StatusContext is the advisory commit status the review posts.
const StatusContext = "tierbound/review"

// Policy is review-policy from the agent config (part of config_hash).
type Policy struct {
	// BlockingRules lists the rule keys ("AGENTS.md#invariants-1") a
	// blocker finding must cite for the review to request changes.
	BlockingRules []string `toml:"blocking_rules"`
	// Status posts the advisory tierbound/review status when true.
	Status bool `toml:"status"`
}

// Verdict is the event and status the policy decides.
type Verdict struct {
	Event string // COMMENT or REQUEST_CHANGES
	State string // success, failure, or "" when no status is posted
}

// Decide applies the policy to grounded findings. The model's own opinion
// of the verdict is never read. Requesting changes needs all three: a
// grounded blocker, citing a blocking rule (an AGENTS.md invariant), and
// canBlock (the agent holds the block capability for its current
// config_hash; nobody holds it until the eval clears the stricter bar).
// General findings never request changes.
func Decide(kept []Finding, p Policy, canBlock bool) Verdict {
	v := Verdict{Event: "COMMENT", State: "success"}
	if canBlock && slices.ContainsFunc(kept, p.Blocks) {
		v = Verdict{Event: "REQUEST_CHANGES", State: "failure"}
	}
	if !p.Status {
		v.State = ""
	}
	return v
}

// Resolve rewrites BlockingRules to the canonical keys Ground gives kept
// findings, using the rule files of this review. Without it a blocker cited
// by an equivalent anchor spelling would silently not block. A blocking rule
// that does not resolve (its file is missing at base) is dropped: it can
// match nothing.
func (p Policy) Resolve(c Context) Policy {
	out := p
	out.BlockingRules = nil
	for _, k := range p.BlockingRules {
		if ck, ok := c.Canonical(k); ok {
			out.BlockingRules = append(out.BlockingRules, ck)
		}
	}
	return out
}

// Blocks reports whether a grounded finding may request changes under this
// policy: severity blocker and a blocking (invariant) rule.
func (p Policy) Blocks(f Finding) bool {
	return f.Severity == "blocker" && f.Rule != nil && slices.Contains(p.BlockingRules, f.Rule.Key())
}

// Payload builds the github_pr_review payload the approver sees and the
// effector posts. findings rides along (hashed, shown in the preview) so
// the approver sees the defect behind every comment.
func Payload(kept []Finding, summary string, v Verdict, cov Coverage) map[string]any {
	comments := make([]any, 0, len(kept))
	findings := make([]any, 0, len(kept))
	for _, f := range kept {
		comments = append(comments, map[string]any{"path": f.Path, "line": f.Line, "side": f.Side, "body": commentBody(f)})
		findings = append(findings, findingMap(f))
	}
	return map[string]any{
		"event":    v.Event,
		"body":     reviewBody(summary, len(kept), cov),
		"comments": comments,
		"status":   status(v, len(kept), cov),
		"findings": findings,
	}
}

func findingMap(f Finding) map[string]any {
	ev := make([]any, 0, len(f.Evidence))
	for _, e := range f.Evidence {
		ev = append(ev, e)
	}
	kind := f.Kind
	if kind == "" {
		if f.Rule != nil {
			kind = "policy"
		} else {
			kind = "general"
		}
	}
	m := map[string]any{
		"path": f.Path, "line": f.Line, "side": f.Side, "severity": f.Severity,
		"evidence": ev, "message": f.Message, "why": f.Why, "suggestion": f.Suggestion,
		"kind": kind,
	}
	if f.Rule != nil {
		m["rule"] = map[string]any{"source": f.Rule.Source, "anchor": f.Rule.Anchor, "quote": f.Rule.Quote}
	}
	return m
}

func commentBody(f Finding) string {
	var b strings.Builder
	fmt.Fprintf(&b, "**%s**: %s", f.Severity, f.Message)
	if w := strings.TrimSpace(f.Why); w != "" {
		fmt.Fprintf(&b, "\n\n%s", w)
	}
	if f.Rule != nil {
		fmt.Fprintf(&b, "\n\nPolicy: %s: %q", f.Rule.Key(), f.Rule.Quote)
	}
	if len(f.Evidence) > 0 {
		fmt.Fprintf(&b, "\n\nEvidence: %s", strings.Join(f.Evidence, ", "))
	}
	if s := strings.TrimSpace(f.Suggestion); s != "" {
		fmt.Fprintf(&b, "\n\nSuggestion: %s", s)
	}
	return b.String()
}

func plural(n int) string {
	if n == 1 {
		return "1 finding"
	}
	return fmt.Sprintf("%d findings", n)
}

// reviewBody leads with the verdict, then what was not reviewed, then the
// model's summary. A review that saw less than half of the code never reads
// as clean.
func reviewBody(summary string, n int, cov Coverage) string {
	head := "tierbound review: " + plural(n) + "."
	if cov.Partial() {
		head = "tierbound review: partial coverage, " + plural(n) + " in the part that was reviewed."
		if n == 0 {
			head = "tierbound review: partial coverage, no findings in the part that was reviewed. This is not a clean review."
		}
	}
	parts := []string{head}
	if note := cov.Note(); note != "" {
		parts = append(parts, note)
	}
	if s := strings.TrimSpace(summary); s != "" {
		parts = append(parts, s)
	}
	return strings.Join(parts, "\n\n")
}

// status describes the advisory commit status. The effector accepts only
// success or failure, so partial coverage is said in the description.
func status(v Verdict, n int, cov Coverage) any {
	if v.State == "" {
		return nil
	}
	desc := plural(n) + ", advisory"
	if v.State == "failure" {
		desc = plural(n) + ", blocking invariant cited"
	}
	if cov.Partial() {
		desc = fmt.Sprintf("partial coverage (%d of %d files), %s", cov.Reviewed(), cov.Total, desc)
	}
	return map[string]any{"state": v.State, "context": StatusContext, "description": desc}
}
