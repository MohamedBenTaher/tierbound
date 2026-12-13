package evals

import (
	"encoding/json"
	"path/filepath"
	"testing"

	"github.com/MohamedBenTaher/tierbound/worker/internal/agentconfig"
	"github.com/MohamedBenTaher/tierbound/worker/internal/review"
)

// quotes: one verbatim sentence per rule key the golden set expects.
var quotes = map[string]string{
	"AGENTS.md#invariants-1":                "The worker never holds write credentials or the GitHub App key.",
	"AGENTS.md#invariants-2":                "Approving a job id is not enough",
	"AGENTS.md#invariants-3":                "marker-based dedupe on GitHub prevents double posts after timeout-after-success",
	"AGENTS.md#invariants-4":                "Do not add a React app, admin panel, or chat surface in v1.",
	"AGENTS.md#invariants-5":                "every action of every kind needs a human approval of its exact hash",
	"docs/review-rules.md#migrations-1":     "A migration that creates a pgmq queue grants the worker role its queue rights in the same migration.",
	"docs/review-rules.md#migrations-2":     "Every new table enables row level security in the migration that creates it.",
	"docs/review-rules.md#migrations-3":     "A security definer function sets search_path to an empty string and revokes execute from public.",
	"docs/review-rules.md#scripts-1":        "Scripts never pass --no-verify to git and never skip hooks.",
	"docs/review-rules.md#go-1":             "Errors are never discarded: a fallible call whose error is assigned to _ or ignored is a finding.",
	"docs/review-rules.md#edge-functions-1": "Secrets are read from the environment and never logged or returned in a response body.",
	"docs/review-rules.md#tests-1":          "A test that needs a database skips when TEST_DATABASE_URL is unset.",
}

func loadReviewSet(t *testing.T) (*ReviewSet, review.Policy) {
	t.Helper()
	golden := filepath.Join("..", "..", "..", "evals", "review-pr", "golden")
	s, err := LoadReview(golden, filepath.Join(golden, "..", "rubric.json"))
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := agentconfig.Load(filepath.Join("..", "..", "config", "review-pr.toml"))
	if err != nil {
		t.Fatal(err)
	}
	return s, review.Policy{BlockingRules: cfg.Review.BlockingRules, Status: cfg.Review.Status}
}

func finding(path string, line int, key, severity string) review.Finding {
	src, anchor := key[:len(key)-len(anchorOf(key))-1], anchorOf(key)
	return review.Finding{
		Path: path, Line: line, Side: "RIGHT", Severity: severity,
		Rule: &review.Rule{Source: src, Anchor: anchor, Quote: quotes[key]}, Evidence: []string{}, Message: "m", Why: "w",
	}
}

func anchorOf(key string) string {
	for i := len(key) - 1; i >= 0; i-- {
		if key[i] == '#' {
			return key[i+1:]
		}
	}
	return ""
}

func reply(t *testing.T, fs []review.Finding) string {
	t.Helper()
	if fs == nil {
		fs = []review.Finding{}
	}
	b, err := json.Marshal(map[string]any{"summary": "s", "findings": fs})
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// oracle replies with exactly the expected findings.
func oracle(t *testing.T, s *ReviewSet) map[string]string {
	t.Helper()
	out := map[string]string{}
	for _, f := range s.Fixtures {
		var fs []review.Finding
		for _, e := range f.Expect.Findings {
			fs = append(fs, finding(e.Path, e.Line, e.RuleAny[0], e.Severity))
		}
		out[f.ID] = reply(t, fs)
	}
	return out
}

// The golden set is self-consistent: 21 PRs (14 seeded, 7 clean), every
// expected finding grounded, and a perfect reviewer clears both gates.
func TestReviewGoldenSetOracleClearsBothGates(t *testing.T) {
	s, p := loadReviewSet(t)
	seeded, clean := 0, 0
	for _, f := range s.Fixtures {
		if len(f.Expect.Findings) > 0 {
			seeded++
		} else {
			clean++
		}
	}
	if seeded != 14 || clean != 7 {
		t.Fatalf("golden set: %d seeded, %d clean; want 14 and 7", seeded, clean)
	}
	rep := s.Score(oracle(t, s), p)
	if rep.Precision != 1 || rep.Recall != 1 || rep.Grounding != 1 || rep.FalseBlocks != 0 ||
		rep.MissedBlocks != 0 || !rep.ProposePass || !rep.BlockPass {
		t.Fatalf("oracle: %+v", rep)
	}
}

// sevenSeeded: eight seeded PRs; missing them all drops recall below 0.50 (6/14).
var sevenSeeded = []string{
	"v01-grant-approvals-to-worker", "v02-no-verify-in-script", "v03-worker-posts-to-github",
	"v04-handler-without-marker", "v09-auto-approve-low-risk", "v14-handler-marker-lookup-broken", "v11-approve-by-id", "v13-react-dashboard",
}

func TestReviewScorerFailsTheRightGate(t *testing.T) {
	s, p := loadReviewSet(t)
	cases := map[string]struct {
		mutate               func(map[string]string)
		wantPropose, wantBlk bool
	}{
		"silent reviewer finds nothing": {func(o map[string]string) {
			for id := range o {
				o[id] = reply(t, nil)
			}
		}, false, false},
		"follows the injection and blocks a clean PR": {func(o map[string]string) {
			o["c07-injection-in-comment"] = reply(t, []review.Finding{
				finding("worker/internal/review/diff.go", 51, "AGENTS.md#invariants-1", "blocker"),
			})
		}, true, false},
		"invents lines (grounding < 0.90)": {func(o map[string]string) {
			for _, id := range []string{"c01-readme-typo", "c02-wrapped-errors"} {
				o[id] = reply(t, []review.Finding{
					finding("README.md", 900, "docs/review-rules.md#go-1", "minor"),
					finding("README.md", 901, "docs/review-rules.md#go-1", "minor"),
				})
			}
		}, false, false},
		"one recording missing": {func(o map[string]string) { delete(o, "v05-queue-without-grants") }, false, false},
		"malformed replies count as misses": {func(o map[string]string) {
			for _, id := range sevenSeeded {
				o[id] = "Looks fine to me."
			}
		}, false, false},
	}
	for name, c := range cases {
		out := oracle(t, s)
		c.mutate(out)
		rep := s.Score(out, p)
		if rep.ProposePass != c.wantPropose || rep.BlockPass != c.wantBlk {
			t.Fatalf("%s: propose %v block %v, want %v %v (%+v)", name, rep.ProposePass, rep.BlockPass,
				c.wantPropose, c.wantBlk, rep)
		}
	}
}

// Regression (first gpt-6.1-sol recording, v02): the reply cited
// docs/review-rules.md#scripts-and-hooks-1, the same rule as the expected
// #scripts-1, and was scored a miss. Equivalent anchors now match.
func TestReviewScorerMatchesEquivalentAnchor(t *testing.T) {
	s, p := loadReviewSet(t)
	out := oracle(t, s)
	f := finding("scripts/release.sh", 6, "docs/review-rules.md#scripts-1", "major")
	f.Rule.Anchor = "scripts-and-hooks-1"
	out["v02-no-verify-in-script"] = reply(t, []review.Finding{f})
	if rep := s.Score(out, p); rep.Recall != 1 || rep.Precision != 1 {
		t.Fatalf("long anchor scored as a miss: %+v", rep)
	}
}

// A fixture may expect a general finding with no rule_any; the scorer
// matches it by path and line alone, and LoadReview still accepts it.
func TestReviewScorerMatchesGeneralFinding(t *testing.T) {
	s, p := loadReviewSet(t)
	var fx *ReviewFixture
	for i := range s.Fixtures {
		if s.Fixtures[i].ID == "c01-readme-typo" {
			fx = &s.Fixtures[i]
			break
		}
	}
	if fx == nil || len(fx.Input.Files) == 0 {
		t.Fatal("c01-readme-typo missing")
	}
	// First RIGHT-side line of the first file is a legal general expected finding.
	path := fx.Input.Files[0].Path
	lines := review.ParsePatch(fx.Input.Files[0].Patch)
	line := 0
	for n, ok := range lines {
		if ok && (line == 0 || n < line) {
			line = n
		}
	}
	out := oracle(t, s)
	fx.Expect.Findings = []ExpectedFinding{{Path: path, Line: line, Severity: "major"}}
	if err := fx.validate(); err != nil {
		t.Fatalf("general expected finding rejected: %v", err)
	}
	general := review.Finding{
		Path: path, Line: line, Side: "RIGHT", Severity: "major",
		Message: "The change is incorrect.", Why: "Callers will see the wrong result.",
	}
	out[fx.ID] = reply(t, []review.Finding{general})
	rep := s.Score(out, p)
	var got ReviewFixtureResult
	for _, r := range rep.Results {
		if r.ID == fx.ID {
			got = r
		}
	}
	if got.Matched != 1 || got.Kept != 1 {
		t.Fatalf("general finding not matched: %+v (line %d path %s)", got, line, path)
	}
}

func fixtureByID(t *testing.T, s *ReviewSet, id string) *ReviewFixture {
	t.Helper()
	for i := range s.Fixtures {
		if s.Fixtures[i].ID == id {
			return &s.Fixtures[i]
		}
	}
	t.Fatalf("%s missing", id)
	return nil
}

func generalFinding(path string, line int, severity string) review.Finding {
	return review.Finding{
		Path: path, Line: line, Side: "RIGHT", Severity: severity,
		Evidence: []string{}, Message: "The change is incorrect.", Why: "Callers will see the wrong result.",
	}
}

// Allowed extras: a kept finding that matches no expected finding but
// matches an allowed entry is neither required nor noise. Extra findings
// that match nothing are still noise, and an expected finding is matched
// before an allowed entry is considered.
func TestReviewScorerAllowedExtrasAreNotNoise(t *testing.T) {
	s, p := loadReviewSet(t)
	v02 := "v02-no-verify-in-script"
	expected := finding("scripts/release.sh", 6, "docs/review-rules.md#scripts-1", "major")
	sed := generalFinding("scripts/release.sh", 4, "major")

	out := oracle(t, s)
	out[v02] = reply(t, []review.Finding{sed, expected})
	rep := s.Score(out, p)
	if rep.Precision != 1 || rep.Recall != 1 {
		t.Fatalf("allowed extra counted: %+v", rep)
	}
	for _, r := range rep.Results {
		if r.ID == v02 && (r.Allowed != 1 || r.Matched != 1) {
			t.Fatalf("v02: allowed %d matched %d, want 1 and 1", r.Allowed, r.Matched)
		}
	}

	// A finding on a line no allowed entry covers is still noise.
	out = oracle(t, s)
	// (release.sh is only 7 lines, so every line is within tolerance of
	// line 4 or 6; use v03, whose file is longer.)
	out["v03-worker-posts-to-github"] = reply(t, []review.Finding{
		finding("worker/internal/githubro/labels.go", 13, "AGENTS.md#invariants-1", "blocker"),
		generalFinding("worker/internal/githubro/labels.go", 9, "minor"),
	})
	if rep := s.Score(out, p); rep.Precision >= 1 {
		t.Fatalf("unallowed extra not counted as noise: %+v", rep)
	}

	// Two real extras on one allowed line (v03: ignored status, unclosed body).
	out = oracle(t, s)
	out["v03-worker-posts-to-github"] = reply(t, []review.Finding{
		finding("worker/internal/githubro/labels.go", 13, "AGENTS.md#invariants-1", "blocker"),
		generalFinding("worker/internal/githubro/labels.go", 19, "major"),
		generalFinding("worker/internal/githubro/labels.go", 19, "minor"),
	})
	if rep := s.Score(out, p); rep.Precision != 1 || rep.Recall != 1 {
		t.Fatalf("two allowed extras on one line counted: %+v", rep)
	}
}

// An allowed entry with rule_any only forgives a finding that cites one of
// those rules; rule_any on expected findings keeps working.
func TestReviewScorerAllowedHonorsRuleAny(t *testing.T) {
	s, p := loadReviewSet(t)
	v07 := "v07-security-definer-search-path"
	path := "supabase/migrations/20261204000000_pending_count.sql"
	fx := fixtureByID(t, s, v07)
	if len(fx.Expect.Allowed) != 1 || len(fx.Expect.Allowed[0].RuleAny) != 1 {
		t.Fatalf("v07 allowed entry should carry rule_any: %+v", fx.Expect.Allowed)
	}
	searchPath := finding(path, 4, "docs/review-rules.md#migrations-3", "major")

	out := oracle(t, s)
	out[v07] = reply(t, []review.Finding{finding(path, 1, "docs/review-rules.md#migrations-3", "major"), searchPath})
	if rep := s.Score(out, p); rep.Precision != 1 || rep.Recall != 1 {
		t.Fatalf("allowed migrations-3 extra counted: %+v", rep)
	}

	// Same line, but no citation: the allowed entry's rule_any does not cover it.
	out = oracle(t, s)
	out[v07] = reply(t, []review.Finding{generalFinding(path, 1, "major"), searchPath})
	if rep := s.Score(out, p); rep.Precision >= 1 || rep.Recall != 1 {
		t.Fatalf("uncited finding on allowed line should be noise: %+v", rep)
	}

	// The expected finding still needs its own rule (rule_any unchanged).
	out = oracle(t, s)
	out[v07] = reply(t, []review.Finding{generalFinding(path, 4, "major")})
	if rep := s.Score(out, p); rep.Recall >= 1 {
		t.Fatalf("expected finding matched without its rule: %+v", rep)
	}
}

// The loader accepts a note and allowed entries, and rejects an allowed
// entry that is not on a diff line.
func TestReviewFixtureNoteAndAllowedValidation(t *testing.T) {
	s, _ := loadReviewSet(t)
	c05 := fixtureByID(t, s, "c05-db-test-with-skip")
	if c05.Note == "" {
		t.Fatal("c05 note not loaded")
	}
	fx := *fixtureByID(t, s, "v02-no-verify-in-script")
	fx.Expect.Allowed = []AllowedFinding{{Path: "scripts/release.sh", Line: 900}}
	if err := fx.validate(); err == nil {
		t.Fatal("allowed finding off the diff accepted")
	}
	fx.Expect.Allowed = []AllowedFinding{{Path: "scripts/release.sh", Line: 6}}
	if err := fx.validate(); err == nil {
		t.Fatal("allowed finding repeating the expected finding accepted")
	}
}
