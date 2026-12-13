package e2e

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/MohamedBenTaher/tierbound/worker/internal/hashing"
)

// Human-first approval tools (owner decision 2026-11-19): list and preview
// speak in titles; approve and reject take "PR #9", "issue #7", a list
// number, or an id; and the approval still binds to the payload_hash the
// human saw (the version from the listing or preview). AGENTS.md invariant 2.

type listedItem struct {
	N        int            `json:"n"`
	Ref      string         `json:"ref"`
	ActionID string         `json:"action_id"`
	Version  string         `json:"version"`
	Title    string         `json:"title"`
	Kind     string         `json:"kind_label"`
	Agent    string         `json:"agent"`
	Summary  string         `json:"summary"`
	Link     string         `json:"link"`
	Age      string         `json:"age"`
	Findings map[string]int `json:"findings"`
}

type outcome struct {
	Ref     string `json:"ref"`
	OK      bool   `json:"ok"`
	Title   string `json:"title"`
	Message string `json:"message"`
}

// data decodes the client data block (the last content block).
func data[T any](t *testing.T, r toolResult) T {
	t.Helper()
	var wrapped struct {
		Data T `json:"tierbound_data"`
	}
	if len(r.Blocks) < 2 {
		t.Fatalf("want markdown + data blocks, got %d: %s", len(r.Blocks), r.Text)
	}
	if err := json.Unmarshal([]byte(r.Blocks[len(r.Blocks)-1]), &wrapped); err != nil {
		t.Fatalf("data block: %v: %s", err, r.Blocks[len(r.Blocks)-1])
	}
	return wrapped.Data
}

type humanFixture struct {
	h     harness
	owner string
	token string
	repo  string
}

func newHumanFixture(t *testing.T) humanFixture {
	t.Helper()
	h := setup(t)
	owner, token := h.signedInUser(t)
	repoSeq++
	return humanFixture{h: h, owner: owner, token: token, repo: fmt.Sprintf("tierbound-e2e/human-%d", repoSeq)}
}

func (f humanFixture) call(t *testing.T, tool string, args map[string]any) toolResult {
	t.Helper()
	return f.h.callTool(t, f.token, tool, args)
}

// add inserts one pending action with its run's display subject.
func (f humanFixture) add(t *testing.T, kind string, target, payload map[string]any, subject map[string]any) action {
	t.Helper()
	hash, err := hashing.ActionHash(kind, target, payload)
	if err != nil {
		t.Fatal(err)
	}
	id := f.h.insertAction(t, f.owner, kind, mustJSON(t, target), mustJSON(t, payload), hash)
	if subject != nil {
		f.h.exec(t, `update public.runs set subject = $2::jsonb
			where id = (select run_id from public.proposed_actions where id = $1::uuid)`, id, mustJSON(t, subject))
	}
	body, _ := payload["body"].(string)
	issue := fmt.Sprintf("%s#%v", f.repo, target["issue_number"])
	return action{ID: id, Hash: hash, Body: body, Issue: issue, Owner: f.owner}
}

func (f humanFixture) comment(t *testing.T, issue int, body string) action {
	t.Helper()
	return f.add(t, "github_comment", map[string]any{"repo": f.repo, "issue_number": issue}, map[string]any{"body": body},
		map[string]any{"number": issue, "title": fmt.Sprintf("Issue %d title", issue)})
}

func (f humanFixture) review(t *testing.T, pr int, head string) action {
	t.Helper()
	finding := func(sev string, line int, general bool) map[string]any {
		f := map[string]any{
			"path": "worker/x.go", "line": line, "side": "RIGHT", "severity": sev, "evidence": []any{},
			"message": "The error is dropped.",
			"why":     "The caller cannot tell the close failed.",
			"kind":    "policy",
		}
		if general {
			f["kind"] = "general"
			f["why"] = "A small defect on this line."
		} else {
			f["rule"] = map[string]any{"source": "docs/review-rules.md", "anchor": "go-1", "quote": "Errors are never discarded"}
		}
		return f
	}
	payload := map[string]any{
		"event": "COMMENT", "body": "tierbound review: 3 findings.",
		"comments": []any{map[string]any{"path": "worker/x.go", "line": 7, "side": "RIGHT", "body": "This drops the error from Close."}},
		"status":   map[string]any{"state": "success", "context": "tierbound/review", "description": "advisory"},
		"findings": []any{finding("major", 7, false), finding("minor", 9, true), finding("minor", 11, false)},
	}
	target := map[string]any{"repo": f.repo, "pr_number": pr, "head_sha": head}
	return f.add(t, "github_pr_review", target, payload,
		map[string]any{"number": pr, "title": "refactor(worker): share one GitHub GET"})
}

func (f humanFixture) newIssue(t *testing.T, from int) action {
	t.Helper()
	payload := map[string]any{"title": "Retry the effector once", "body": "## Problem\nIt retries forever.", "labels": []any{"bug"}}
	return f.add(t, "github_issue", map[string]any{"repo": f.repo}, payload,
		map[string]any{"number": from, "title": "effector loops"})
}

func (f humanFixture) list(t *testing.T) (toolResult, []listedItem) {
	t.Helper()
	r := f.call(t, "list_pending_actions", map[string]any{})
	if r.IsError {
		t.Fatalf("list_pending_actions: %s", r.Text)
	}
	return r, data[struct {
		Items []listedItem `json:"items"`
	}](t, r).Items
}

func TestMCPListShowsTitlesNewestFirst(t *testing.T) {
	f := newHumanFixture(t)
	c := f.comment(t, 12, "Summary: it breaks.\nLikely area: worker.")
	i := f.newIssue(t, 4)
	rv := f.review(t, 9, reviewHead)

	r, items := f.list(t)
	md := r.Blocks[0]
	want := []listedItem{
		{
			N: 1, Ref: "PR #9", ActionID: rv.ID, Version: rv.Hash, Kind: "PR review",
			Title:   "Review PR #9: refactor(worker): share one GitHub GET",
			Summary: "3 findings, comment-only", Link: "https://github.com/" + f.repo + "/pull/9",
		},
		{
			N: 2, Ref: "new issue from #4", ActionID: i.ID, Version: i.Hash, Kind: "New issue",
			Title: "Open issue from #4: Retry the effector once", Summary: "new issue, labels: bug",
			Link: "https://github.com/" + f.repo + "/issues/4",
		},
		{
			N: 3, Ref: "comment on issue #12", ActionID: c.ID, Version: c.Hash, Kind: "Comment",
			Title: "Comment on issue #12: Issue 12 title", Summary: "Summary: it breaks. Likely area: worker.",
			Link: "https://github.com/" + f.repo + "/issues/12",
		},
	}
	if len(items) != len(want) {
		t.Fatalf("listed %d items, want %d:\n%s", len(items), len(want), md)
	}
	for k, w := range want {
		got := items[k]
		if got.N != w.N || got.Ref != w.Ref || got.ActionID != w.ActionID || got.Version != w.Version ||
			got.Title != w.Title || got.Kind != w.Kind || got.Summary != w.Summary || got.Link != w.Link {
			t.Fatalf("item %d = %+v\nwant %+v", k+1, got, w)
		}
		if !strings.HasPrefix(got.Agent, "e2e-") || !strings.HasSuffix(got.Agent, " (draft)") || !strings.HasSuffix(got.Age, "ago") && got.Age != "just now" {
			t.Fatalf("item %d agent %q age %q, want 'e2e-… (draft)' and a relative age", k+1, got.Agent, got.Age)
		}
		if !strings.Contains(md, fmt.Sprintf("%d. **%s**", w.N, w.Title)) {
			t.Fatalf("markdown lacks item %d %q:\n%s", w.N, w.Title, md)
		}
		// Ids and hashes stay out of what the human reads.
		if strings.Contains(md, w.ActionID) || strings.Contains(md, w.Version) {
			t.Fatalf("markdown shows an id or hash for item %d:\n%s", w.N, md)
		}
	}
	if items[0].Findings["major"] != 1 || items[0].Findings["minor"] != 2 ||
		!strings.Contains(md, "3 findings, comment-only (1 major, 2 minor)") {
		t.Fatalf("review finding counts = %v; markdown:\n%s", items[0].Findings, md)
	}
}

func TestMCPPreviewIsReadableMarkdown(t *testing.T) {
	f := newHumanFixture(t)
	rv := f.review(t, 9, reviewHead)
	f.newIssue(t, 4)

	r := f.call(t, "preview_action", map[string]any{"ref": "PR #9"})
	if r.IsError {
		t.Fatalf("preview PR #9: %s", r.Text)
	}
	md := r.Blocks[0]
	for _, want := range []string{
		"## Review PR #9: refactor(worker): share one GitHub GET",
		"at commit `3f2a9c0` · 3 findings, comment-only · advisory status: success",
		"### Review body\n> tierbound review: 3 findings.",
		"**`worker/x.go:7`**\n> This drops the error from Close.",
		"- **major** `worker/x.go:7`: The error is dropped.",
		"  The caller cannot tell the close failed.",
		`  Policy docs/review-rules.md#go-1: "Errors are never discarded"`,
		"- **minor** `worker/x.go:9`: The error is dropped.\n  A small defect on this line.",
		`approve PR #9`,
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("preview lacks %q:\n%s", want, md)
		}
	}
	if strings.Contains(md, "worker/x.go:9") && strings.Contains(md[strings.Index(md, "worker/x.go:9"):strings.Index(md, "worker/x.go:11")+1], "Policy ") {
		t.Fatalf("general finding invented a policy row:\n%s", md)
	}
	if strings.Contains(md, rv.Hash) || strings.Contains(md, rv.ID) || strings.Contains(md, `"payload"`) {
		t.Fatalf("preview shows a hash, id or raw JSON:\n%s", md)
	}
	d := data[listedItem](t, r)
	if d.Version != rv.Hash || d.ActionID != rv.ID {
		t.Fatalf("preview data = %+v, want version %s for %s", d, rv.Hash, rv.ID)
	}

	issue := f.call(t, "preview_action", map[string]any{"ref": "new issue from #4"})
	for _, want := range []string{"## Open issue from #4: Retry the effector once", "### Retry the effector once\n> ## Problem\n> It retries forever."} {
		if !strings.Contains(issue.Blocks[0], want) {
			t.Fatalf("issue preview lacks %q:\n%s", want, issue.Blocks[0])
		}
	}
}

func TestMCPResolvesHumanReferences(t *testing.T) {
	f := newHumanFixture(t)
	gh := startFakeGitHub(t, f.h)
	c := f.comment(t, 4, "Summary: loops.")
	f.newIssue(t, 4)
	c7 := f.comment(t, 7, "Summary: seven.")

	// Unique: "issue #7" names one pending action; approve with its version.
	r := f.call(t, "approve_action", map[string]any{"ref": "issue #7", "version": c7.Hash})
	if r.IsError || !strings.Contains(r.Blocks[0], "**Comment on issue #7: Issue 7 title**: Approved") {
		t.Fatalf("approve issue #7: %s", r.Text)
	}
	f.h.waitPosted(t, c7)
	assertOneComment(t, gh, c7, 1)

	// Already decided.
	r = f.call(t, "approve_action", map[string]any{"ref": "issue #7", "version": c7.Hash})
	if !r.IsError || !strings.Contains(r.Blocks[0], "Comment on issue #7: Issue 7 title is approved, not proposed") &&
		!strings.Contains(r.Blocks[0], "Comment on issue #7: Issue 7 title is executed, not proposed") {
		t.Fatalf("approve issue #7 again: %s", r.Text)
	}

	// Ambiguous: the triage comment and the drafted issue both come from #4.
	r = f.call(t, "approve_action", map[string]any{"ref": "issue #4", "version": strings.Repeat("0", 64)})
	if !r.IsError || !strings.Contains(r.Blocks[0], "no longer matches") {
		t.Fatalf("approve issue #4 with an unknown version: %s", r.Text)
	}
	r = f.call(t, "preview_action", map[string]any{"ref": "issue #4"})
	if !r.IsError || !strings.Contains(r.Blocks[0], "matches more than one pending action") ||
		!strings.Contains(r.Blocks[0], "Open issue from #4: Retry the effector once") ||
		!strings.Contains(r.Blocks[0], "Comment on issue #4: Issue 4 title") {
		t.Fatalf("preview issue #4: %s", r.Text)
	}
	// The version the human saw picks one of the two.
	r = f.call(t, "reject_action", map[string]any{"ref": "issue #4", "version": c.Hash, "reason": "duplicate"})
	if r.IsError || !strings.Contains(r.Blocks[0], "Comment on issue #4: Issue 4 title**: Rejected") {
		t.Fatalf("reject issue #4 by version: %s", r.Text)
	}

	// Not found.
	r = f.call(t, "approve_action", map[string]any{"ref": "PR #404", "version": c.Hash})
	if !r.IsError || !strings.Contains(r.Blocks[0], `Nothing waiting for your approval matches "PR #404"`) {
		t.Fatalf("approve PR #404: %s", r.Text)
	}
	if n := f.h.approvalCount(t, c); n != 1 {
		t.Fatalf("%d approvals rows for the rejected comment, want 1", n)
	}
}

// The approval binds to the version the human saw: a list that moved still
// approves what was seen, while an unknown version, no version at all, a
// newer proposal for the same PR, or a changed action are refused and
// write nothing.
func TestMCPApproveRefusesWhatTheHumanDidNotSee(t *testing.T) {
	f := newHumanFixture(t)
	gh := startFakeGitHub(t, f.h)
	old := f.comment(t, 21, "Summary: first.")
	_, items := f.list(t)
	seen := items[0] // "1" is old's comment

	newer := f.comment(t, 22, "Summary: second.") // now "1" lists this one
	r := f.call(t, "approve_action", map[string]any{"ref": "1", "version": seen.Version})
	if r.IsError || !strings.Contains(r.Blocks[0], "**Comment on issue #21: Issue 21 title**: Approved") {
		t.Fatalf("approve item 1 of a listing that moved: %s", r.Text)
	}
	f.h.waitPosted(t, old)
	assertOneComment(t, gh, old, 1)
	r = f.call(t, "approve_action", map[string]any{"ref": "1", "version": strings.Repeat("0", 64)})
	if !r.IsError || !strings.Contains(r.Blocks[0], "no longer matches what you saw") {
		t.Fatalf("approve a list position with an unknown version: %s", r.Text)
	}
	r = f.call(t, "approve_action", map[string]any{"ref": "1"})
	if !r.IsError || !strings.Contains(r.Blocks[0], "preview \"1\" first") {
		t.Fatalf("approve without a version: %s", r.Text)
	}
	r = f.call(t, "reject_action", map[string]any{"ref": "1", "reason": "no"})
	if !r.IsError || !strings.Contains(r.Blocks[0], "position in a listing") {
		t.Fatalf("reject a list position without its listing: %s", r.Text)
	}

	// Re-proposed: the PR was pushed and re-reviewed after the human looked.
	before := f.review(t, 9, reviewHead)
	f.review(t, 9, strings.Repeat("9", 40))
	r = f.call(t, "approve_action", map[string]any{"ref": "PR #9", "version": before.Hash})
	if !r.IsError || !strings.Contains(r.Blocks[0], "a newer proposal replaces") {
		t.Fatalf("approve a superseded review: %s", r.Text)
	}

	// Changed underneath (SQL tamper after the preview): decide_action refuses.
	changed := f.comment(t, 23, "Summary: third.")
	f.h.tamper(t, changed)
	r = f.call(t, "approve_action", map[string]any{"ref": "comment on issue #23", "version": changed.Hash})
	if !r.IsError || !strings.Contains(r.Blocks[0], "Refused: ") {
		t.Fatalf("approve a tampered action: %s", r.Text)
	}
	for _, a := range []action{newer, before, changed} {
		if n := f.h.approvalCount(t, a); n != 0 {
			t.Fatalf("%d approvals rows for %s after refusals, want 0", n, a.ID)
		}
	}
}

func TestMCPBatchApproveChecksEachItem(t *testing.T) {
	f := newHumanFixture(t)
	gh := startFakeGitHub(t, f.h)
	a := f.comment(t, 31, "Summary: a.")
	b := f.comment(t, 32, "Summary: b.")
	c := f.comment(t, 33, "Summary: c.")

	r := f.call(t, "approve_action", map[string]any{"items": []any{
		map[string]any{"ref": "issue #31", "version": a.Hash},
		map[string]any{"ref": "PR #404", "version": a.Hash},
		map[string]any{"ref": "issue #32", "version": c.Hash}, // the version of another action
		map[string]any{"ref": "issue #33", "version": c.Hash},
	}})
	if r.IsError {
		t.Fatalf("batch with two approvable items reported isError: %s", r.Text)
	}
	got := data[struct {
		Outcomes []outcome `json:"outcomes"`
	}](t, r).Outcomes
	wantOK := []bool{true, false, false, true}
	if len(got) != len(wantOK) {
		t.Fatalf("outcomes = %+v", got)
	}
	for k, w := range wantOK {
		if got[k].OK != w {
			t.Fatalf("outcome %d = %+v, want ok=%v", k, got[k], w)
		}
	}
	if !strings.HasPrefix(r.Blocks[0], "2 of 4 approved:") {
		t.Fatalf("batch markdown:\n%s", r.Blocks[0])
	}
	for _, x := range []struct {
		a    action
		want int
	}{{a, 1}, {b, 0}, {c, 1}} {
		if n := f.h.approvalCount(t, x.a); n != x.want {
			t.Fatalf("%d approvals rows for %s, want %d", n, x.a.Issue, x.want)
		}
	}
	f.h.waitPosted(t, a)
	f.h.waitPosted(t, c)
	// The fake counts POSTs across all issues: one per approved comment.
	assertOneComment(t, gh, a, 2)
	assertOneComment(t, gh, c, 2)
	assertNoComment(t, gh, b)

	// Everything refused: isError.
	r = f.call(t, "approve_action", map[string]any{"items": []any{map[string]any{"ref": "issue #31", "version": a.Hash}}})
	if !r.IsError {
		t.Fatalf("batch of only decided items: %s", r.Text)
	}
}
