package agentconfig

import (
	"os"
	"path/filepath"
	"testing"
)

// configToml builds a valid config body with tier and tool_grant set
// exactly once, so overrides never trip TOML duplicate-key rejection.
func configToml(tier, toolGrant string) string {
	return `
name = "triage-drafter"
tier = "` + tier + `"
model = "openai/gpt-oss-20b"
tool_grant = ` + toolGrant + `
`
}

func writeConfig(t *testing.T, tomlBody, prompt string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "prompt.md"), []byte(prompt), 0o600); err != nil {
		t.Fatal(err)
	}
	body := "prompt_path = \"prompt.md\"\n" + tomlBody
	if err := os.WriteFile(filepath.Join(dir, "agent.toml"), []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "agent.toml")
}

func hashOf(t *testing.T, path string) string {
	t.Helper()
	cfg, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	h, err := cfg.Hash()
	if err != nil {
		t.Fatal(err)
	}
	if len(h) != 64 {
		t.Fatalf("config_hash is not a sha256 hex digest: %q", h)
	}
	return h
}

func TestShippedConfigHashesStable(t *testing.T) {
	path := filepath.Join("..", "..", "config", "triage-drafter.toml")
	if a, b := hashOf(t, path), hashOf(t, path); a != b {
		t.Fatalf("config_hash is not stable across loads: %s != %s", a, b)
	}
}

func TestHashBindsPromptContent(t *testing.T) {
	body := configToml("draft", `["github.read_issues"]`)
	a := hashOf(t, writeConfig(t, body, "draft a summary"))
	b := hashOf(t, writeConfig(t, body, "draft a summary, then a label"))
	if a == b {
		t.Fatal("changing prompt content did not change config_hash")
	}
}

func TestHashIgnoresToolGrantOrder(t *testing.T) {
	ordered := configToml("draft", `["github.read_issues", "github.read_labels"]`)
	shuffled := configToml("draft", `["github.read_labels", "github.read_issues"]`)
	a := hashOf(t, writeConfig(t, ordered, "p"))
	b := hashOf(t, writeConfig(t, shuffled, "p"))
	if a != b {
		t.Fatalf("tool_grant order changed config_hash: %s != %s", a, b)
	}
}

func TestLoadRejectsUnknownTier(t *testing.T) {
	path := writeConfig(t, configToml("commit", `["github.read_issues"]`), "p")
	if _, err := Load(path); err == nil {
		t.Fatal("tier commit was accepted; only read and draft exist")
	}
}

func TestLoadRejectsMissingPrompt(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "agent.toml")
	body := "name = \"x\"\ntier = \"read\"\nmodel = \"m\"\ntool_grant = [\"g\"]\nprompt_path = \"missing.md\"\n"
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(path); err == nil {
		t.Fatal("missing prompt file was accepted")
	}
}

// V2_ACTIONS 11: provider joins the hash only when set, so v1 hashes hold
// and switching provider changes the hash (and so re-runs the gate).
func TestProviderHashedOnlyWhenSet(t *testing.T) {
	base := Config{Prompt: "p", Model: "m", ToolGrant: []string{"github.propose_comment"}, Tier: "draft"}
	h0, _ := base.Hash()
	groq := base
	groq.Provider = "groq"
	anth := base
	anth.Provider = "anthropic"
	h1, _ := groq.Hash()
	h2, _ := anth.Hash()
	if h0 == h1 || h1 == h2 || h0 == h2 {
		t.Fatalf("hashes: unset %s groq %s anthropic %s; want all distinct", h0, h1, h2)
	}
	unset, _ := Config{Prompt: "p", Model: "m", ToolGrant: []string{"github.propose_comment"}, Tier: "draft"}.Hash()
	if unset != h0 {
		t.Fatal("unset provider hash unstable")
	}
}

// V2_ACTIONS 4.2 / GENERAL_REVIEW: review-policy is part of config_hash, so
// changing which rules may block re-runs the eval gate. A review grant may
// have empty policy sources. The guide is hashed when set.
func TestReviewPolicyIsHashed(t *testing.T) {
	c, err := Load(filepath.Join("..", "..", "config", "review-pr.toml"))
	if err != nil {
		t.Fatal(err)
	}
	if !c.Grants(GrantProposeReview) || c.Guide == "" || c.Provider != "openai" {
		t.Fatalf("review-pr config: %+v", c)
	}
	h0, _ := c.Hash()
	more := c
	more.Review.BlockingRules = append([]string{"AGENTS.md#repo-layout"}, c.Review.BlockingRules...)
	h1, _ := more.Hash()
	reordered := c
	reordered.Review.BlockingRules = []string{c.Review.BlockingRules[1], c.Review.BlockingRules[0]}
	reordered.Review.BlockingRules = append(reordered.Review.BlockingRules, c.Review.BlockingRules[2:]...)
	h2, _ := reordered.Hash()
	if h0 == h1 || h0 != h2 {
		t.Fatalf("hash: base %s, extra blocking rule %s (want different), reordered %s (want same)", h0, h1, h2)
	}

	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "p.md"), []byte("p"), 0o600)
	cfg := "name='r'\ntier='draft'\nmodel='m'\nprompt_path='p.md'\ntool_grant=['github.propose_review']\n"
	_ = os.WriteFile(filepath.Join(dir, "c.toml"), []byte(cfg), 0o600)
	loaded, err := Load(filepath.Join(dir, "c.toml"))
	if err != nil {
		t.Fatalf("review grant without rule_sources: %v", err)
	}
	if len(loaded.Review.RuleSources) != 0 {
		t.Fatalf("empty policy sources: %+v", loaded.Review)
	}
}

func TestGuideContentIsHashed(t *testing.T) {
	dir := t.TempDir()
	_ = os.WriteFile(filepath.Join(dir, "p.md"), []byte("prompt"), 0o600)
	_ = os.WriteFile(filepath.Join(dir, "g.md"), []byte("guide A"), 0o600)
	body := "name='r'\ntier='draft'\nmodel='m'\nprompt_path='p.md'\nguide_path='g.md'\ntool_grant=['github.propose_review']\n"
	_ = os.WriteFile(filepath.Join(dir, "c.toml"), []byte(body), 0o600)
	a := hashOf(t, filepath.Join(dir, "c.toml"))
	_ = os.WriteFile(filepath.Join(dir, "g.md"), []byte("guide B"), 0o600)
	b := hashOf(t, filepath.Join(dir, "c.toml"))
	if a == b {
		t.Fatal("changing guide content did not change config_hash")
	}
}
