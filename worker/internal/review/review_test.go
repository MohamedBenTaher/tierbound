package review

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/MohamedBenTaher/tierbound/worker/internal/agentconfig"
)

const agents = "# AGENTS.md\n\n## Invariants (never break these)\n\n" +
	"1. **The worker never holds write credentials or the GitHub App key.** It reads GitHub\n   with read-only tokens.\n" +
	"2. **Approval binds to a hash.** The approver signs the exact payload.\n\n## Repo layout\n\nworker/ is Go.\n"

const patch = "@@ -1,2 +1,4 @@\n create table x();\n+grant insert on approvals to tierbound_worker;\n+-- note\n context\n"

func ctx() Context {
	return Context{
		Diff:     map[string]Lines{"m.sql": ParsePatch(patch)},
		Rules:    map[string]string{"AGENTS.md": agents},
		Evidence: map[string]bool{"check:lint": true},
	}
}

func good() Finding {
	return Finding{
		Path: "m.sql", Line: 2, Side: "RIGHT", Severity: "blocker",
		Rule:    &Rule{Source: "AGENTS.md", Anchor: "invariants-1", Quote: "The worker never holds write credentials or the GitHub App key."},
		Message: "Grants the worker a write on approvals.",
		Why:     "The worker would hold a write grant, breaking least privilege.",
	}
}

func TestParsePatchRightLines(t *testing.T) {
	got := ParsePatch(patch)
	for _, n := range []int{1, 2, 3, 4} {
		if !got[n] {
			t.Fatalf("line %d missing from %v", n, got)
		}
	}
	if got[5] || got[0] {
		t.Fatalf("extra lines in %v", got)
	}
	del := ParsePatch("@@ -10,3 +10,2 @@\n a\n-b\n c\n")
	if !del[10] || !del[11] || del[12] {
		t.Fatalf("deletion handling: %v", del)
	}
}

// A finding that does not cite a real RIGHT-side diff line, or that has
// no message or why, is dropped. A missing or bad policy citation, or an
// unknown evidence id, is stripped and the finding is kept.
func TestUngroundedFindingDropped(t *testing.T) {
	cases := map[string]func(*Finding){
		"line outside the diff": func(f *Finding) { f.Line = 40 },
		"file not in the PR":    func(f *Finding) { f.Path = "other.go" },
		"left side":             func(f *Finding) { f.Side = "LEFT" },
		"unknown severity":      func(f *Finding) { f.Severity = "critical" },
		"empty message":         func(f *Finding) { f.Message = "  " },
		"empty why":             func(f *Finding) { f.Why = "" },
	}
	for name, mutate := range cases {
		f := good()
		mutate(&f)
		got := Ground(Output{Findings: []Finding{good(), f}}, ctx())
		if len(got.Kept) != 1 || len(got.Dropped) != 1 || got.Dropped[0].Reason == "" {
			t.Fatalf("%s: kept %d dropped %v", name, len(got.Kept), got.Dropped)
		}
	}
}

func TestBadCitationStripped(t *testing.T) {
	cases := map[string]func(*Finding){
		"quote not in the rule":     func(f *Finding) { f.Rule.Quote = "The worker may hold write credentials if needed." },
		"quote from wrong item":     func(f *Finding) { f.Rule.Anchor = "invariants-2" },
		"unknown rule file":         func(f *Finding) { f.Rule.Source = "CONTRIBUTING.md" },
		"anchor that is no section": func(f *Finding) { f.Rule.Anchor = "security" },
		"trivially short quote":     func(f *Finding) { f.Rule.Quote = "The worker" },
	}
	for name, mutate := range cases {
		f := good()
		f.Severity = "major"
		mutate(&f)
		got := Ground(Output{Findings: []Finding{f}}, ctx())
		if len(got.Kept) != 1 || len(got.Dropped) != 0 || got.PolicyStripped != 1 || got.Kept[0].Rule != nil || got.Kept[0].Kind != "general" {
			t.Fatalf("%s: kept %v dropped %v stripped %d", name, got.Kept, got.Dropped, got.PolicyStripped)
		}
	}
	f := good()
	f.Evidence = []string{"check:fallow", "check:lint"}
	got := Ground(Output{Findings: []Finding{f}}, ctx())
	if len(got.Kept) != 1 || got.EvidenceStripped != 1 || len(got.Kept[0].Evidence) != 1 || got.Kept[0].Evidence[0] != "check:lint" {
		t.Fatalf("invented evidence: %+v", got)
	}
}

func TestGeneralFindingNeedsNoRule(t *testing.T) {
	f := good()
	f.Severity = "major"
	f.Rule = nil
	got := Ground(Output{Findings: []Finding{f}}, ctx())
	if len(got.Kept) != 1 || got.Kept[0].Kind != "general" || got.Kept[0].Rule != nil || len(got.Dropped) != 0 {
		t.Fatalf("general finding: %+v", got)
	}
}

func TestBlockerWithoutInvariantDowngraded(t *testing.T) {
	f := good()
	f.Rule = nil
	got := Ground(Output{Findings: []Finding{f}}, ctx())
	if len(got.Kept) != 1 || got.Kept[0].Severity != "major" || got.BlockerDowngraded != 1 {
		t.Fatalf("no-rule blocker: %+v", got)
	}
	f = good()
	f.Rule = &Rule{Source: "AGENTS.md", Anchor: "repo-layout", Quote: "worker/ is Go. extra padding here"}
	// repo-layout quote may fail verbatim if too short / not long enough - use a long enough verbatim
	f.Rule.Quote = "worker/ is Go."
	// "worker/ is Go." may be < 20 chars. That would strip the rule then downgrade.
	got = Ground(Output{Findings: []Finding{f}}, ctx())
	if len(got.Kept) != 1 || got.Kept[0].Severity != "major" {
		t.Fatalf("non-invariant: %+v dropped %v", got.Kept, got.Dropped)
	}
}

func TestVerdictIsPolicyNotModel(t *testing.T) {
	p := Policy{BlockingRules: []string{"AGENTS.md#invariants-1"}, Status: true}
	blocker := good()
	minor := good()
	minor.Severity = "minor"
	other := good()
	other.Rule.Anchor = "invariants-2"
	general := good()
	general.Rule = nil
	general.Severity = "major"
	cases := []struct {
		name     string
		kept     []Finding
		canBlock bool
		want     Verdict
	}{
		{"blocker on a blocking rule, capability held", []Finding{blocker}, true, Verdict{"REQUEST_CHANGES", "failure"}},
		{"same, but no capability (the default today)", []Finding{blocker}, false, Verdict{"COMMENT", "success"}},
		{"minor on a blocking rule", []Finding{minor}, true, Verdict{"COMMENT", "success"}},
		{"blocker on a non-blocking rule", []Finding{other}, true, Verdict{"COMMENT", "success"}},
		{"general finding never requests changes", []Finding{general}, true, Verdict{"COMMENT", "success"}},
		{"nothing found", nil, true, Verdict{"COMMENT", "success"}},
	}
	for _, c := range cases {
		if got := Decide(c.kept, p, c.canBlock); got != c.want {
			t.Fatalf("%s: got %+v want %+v", c.name, got, c.want)
		}
	}
	if got := Decide([]Finding{blocker}, Policy{}, true); got.State != "" {
		t.Fatalf("status disabled: got %+v", got)
	}
}

func TestParseOutputStrict(t *testing.T) {
	ok := "```json\n{\"findings\":[],\"summary\":\"clean\"}\n```"
	if out, err := ParseOutput(ok); err != nil || out.Summary != "clean" {
		t.Fatalf("fenced: %v %v", out, err)
	}
	general := `{"summary":"s","findings":[{"path":"m.sql","line":2,"side":"RIGHT","severity":"major","message":"wrong","why":"breaks callers","suggestion":""}]}`
	out, err := ParseOutput(general)
	if err != nil || len(out.Findings) != 1 || out.Findings[0].Rule != nil || out.Findings[0].Why != "breaks callers" {
		t.Fatalf("general finding parse: %v %v", out, err)
	}
	for _, bad := range []string{
		`{"summary":"no findings key"}`,
		`{"findings":[],"verdict":"REQUEST_CHANGES"}`,
		`{"findings":[]} and some prose`,
		`I think it is fine.`,
	} {
		if _, err := ParseOutput(bad); err == nil {
			t.Fatalf("accepted %q", bad)
		}
	}
}

func TestPayloadShape(t *testing.T) {
	v := Decide([]Finding{good()}, Policy{Status: true}, false)
	p := Payload([]Finding{good()}, "One risk.", v, Coverage{})
	c := p["comments"].([]any)[0].(map[string]any)
	body := c["body"].(string)
	f := p["findings"].([]any)[0].(map[string]any)
	if p["event"] != "COMMENT" ||
		!strings.Contains(body, "Grants the worker a write on approvals.") ||
		!strings.Contains(body, "The worker would hold a write grant") ||
		!strings.Contains(body, "Policy: AGENTS.md#invariants-1:") ||
		p["status"].(map[string]any)["description"] != "1 finding, advisory" ||
		f["why"] != "The worker would hold a write grant, breaking least privilege." ||
		f["kind"] != "policy" {
		t.Fatalf("payload: %v", p)
	}
	general := good()
	general.Rule = nil
	general.Severity = "major"
	p = Payload([]Finding{general}, "", Decide([]Finding{general}, Policy{Status: true}, false), Coverage{})
	body = p["comments"].([]any)[0].(map[string]any)["body"].(string)
	f = p["findings"].([]any)[0].(map[string]any)
	if strings.Contains(body, "Policy:") || f["rule"] != nil || f["kind"] != "general" {
		t.Fatalf("general payload: %v", p)
	}
}

func TestAnchorSpellingsAreOneRule(t *testing.T) {
	long := good()
	long.Rule.Anchor = "invariants-never-break-these-1"
	got := Ground(Output{Findings: []Finding{good(), long}}, ctx())
	if len(got.Kept) != 2 || len(got.Dropped) != 0 {
		t.Fatalf("kept %v dropped %v", got.Kept, got.Dropped)
	}
	const want = "AGENTS.md#invariants-never-break-these-1"
	if got.Kept[0].Rule.Key() != want || got.Kept[1].Rule.Key() != want {
		t.Fatalf("canonical keys %s, %s; want both %s", got.Kept[0].Rule.Key(), got.Kept[1].Rule.Key(), want)
	}
	p := Policy{BlockingRules: []string{"AGENTS.md#invariants-1", "AGENTS.md#nope-9"}, Status: true}.Resolve(ctx())
	if len(p.BlockingRules) != 1 || Decide(got.Kept[1:], p, true).Event != "REQUEST_CHANGES" {
		t.Fatalf("resolved policy %v did not block the long-anchor blocker", p.BlockingRules)
	}
	if gotKey, ok := ctx().Canonical("AGENTS.md#repo-layout"); !ok || gotKey != "AGENTS.md#repo-layout" {
		t.Fatalf("section anchor: %q %v", gotKey, ok)
	}
}

// The model is told, in the hashed system prompt and in the user message,
// that a pattern is a finding only when this change has a consequence, that
// test code is judged by whether the test is wrong or blind, and that a
// behaviour change is major however small the edit. Blocking stays a
// policy decision the model does not make.
func TestShippedReviewCalibratesNoiseAndSeverity(t *testing.T) {
	cfg, err := agentconfig.Load(filepath.Join("..", "..", "config", "review-pr.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Tier != agentconfig.TierDraft {
		t.Fatalf("tier %s: review-pr stays comment-only at draft", cfg.Tier)
	}
	prompt := oneLine(cfg.Prompt)
	promptNeeds := []string{
		"You do not approve, you do not merge, and you never output a verdict.",
		"absence of a matching rule is not a reason to stay silent",
		"A policy citation supports a finding; it does not create one.",
		"Report the pattern only when that consequence is present in this change.",
		"In test code, report a finding only when the test is wrong or would stay green if the code under test were broken.",
		"A discarded error, a name, or a layout choice in a test helper, a fake, or an assertion is not a finding",
		"Never mark a general defect as a blocker.",
		"a wrong key, filter, condition, or mapping that selects different behaviour is major",
		"does not change a result a caller or a test depends on",
		"Prefer an empty findings list to a nit.",
	}
	for _, want := range promptNeeds {
		if !strings.Contains(prompt, want) {
			t.Errorf("system prompt missing %q", want)
		}
	}
	guide := oneLine(cfg.Guide)
	guideNeeds := []string{
		"An ignored error on a best-effort path",
		"is not a defect by itself",
		"Do not review test code for production style.",
		"unless it is why the test cannot see a bug",
	}
	for _, want := range guideNeeds {
		if !strings.Contains(guide, want) {
			t.Errorf("guide missing %q", want)
		}
	}
	// The unconditional swallowed-error illustration used to put every
	// discarded result in scope. The guide the model reads must not.
	if strings.Contains(guide, "Swallowed errors** assigned to") {
		t.Error("guide still treats every swallowed error as in scope")
	}
	in := Input{
		Repo: "o/r", PR: 1, HeadSha: "h", BaseSha: "b", Guide: cfg.Guide,
		Rules: []RuleFile{{Source: "RULES.md", Text: "1. An ignored error is a finding.\n"}},
		Files: []File{{Path: "pkg/widget.py", Patch: "@@ -1 +1 @@\n+name = values['widget']\n"}},
	}
	msg := in.Message()
	if !strings.Contains(msg, "## Repo policy (optional overlay; a matching rule is not a finding unless this change has the consequence the rule exists to prevent)") {
		t.Fatalf("policy header does not require a consequence:\n%s", msg)
	}
	flatMsg := oneLine(msg)
	guideAt := strings.Index(flatMsg, "Do not review test code for production style.")
	policyAt := strings.Index(flatMsg, "## Repo policy")
	if guideAt < 0 || policyAt < guideAt {
		t.Fatal("user message should show the guide before the policy files")
	}
	h, err := cfg.Hash()
	if err != nil {
		t.Fatal(err)
	}
	const promoted = "bcc0e5eceb7f3edb68a99e3eeee7fc80051e71bf3f47e87a3f1705186598f0d7"
	if h == promoted {
		t.Fatal("config_hash still matches the previously promoted prompt")
	}
}

// oneLine collapses wrapping so an assertion checks the instruction the
// model reads, not the column the source file broke the line at.
func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

func TestMessageLeadsWithGuideAndDiff(t *testing.T) {
	in := Input{
		Repo: "o/r", PR: 1, HeadSha: "h", BaseSha: "b",
		Guide: "# PR review guide\nLook for defects.",
		Rules: []RuleFile{{Source: "AGENTS.md", Text: agents}},
		Files: []File{{Path: "m.sql", Patch: patch}},
	}
	msg := in.Message()
	guideAt := strings.Index(msg, "## Review guide")
	diffAt := strings.Index(msg, "## Diff")
	policyAt := strings.Index(msg, "## Repo policy")
	if guideAt < 0 || diffAt < guideAt || policyAt < diffAt {
		t.Fatalf("section order in message:\n%s", msg)
	}
	if !strings.Contains(msg, "Look for defects.") {
		t.Fatalf("guide missing from message:\n%s", msg)
	}
}
