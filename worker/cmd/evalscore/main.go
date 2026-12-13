// Command evalscore runs the golden set against an agent config (plan steps
// 3.1-3.2).
//
//	go run ./cmd/evalscore -dry-run ../evals/golden   # load and validate only
//	go run ./cmd/evalscore -record  ../evals/golden   # draft with the model, write the recording, score
//	go run ./cmd/evalscore -live    ../evals/golden   # draft with the model, score, write nothing
//	go run ./cmd/evalscore          ../evals/golden   # replay the recording for this config_hash (CI)
//	go run ./cmd/evalscore -block-gate -config config/review-pr.toml ../evals/review-pr/golden
//	                                                  # replay; pass only if the stricter block bar is met
//
// A rubric with "scorer": "review" selects the set-level review scorer
// (precision, recall, grounding, false blocks); the others score per fixture.
//
// Replay is deterministic and needs no API key: the recording for the
// config's exact config_hash must exist and score as passing. Any config
// change produces a new hash, so it needs a new recording (made with -record
// by whoever changes the config) before the gate goes green.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/MohamedBenTaher/tierbound/worker/internal/agentconfig"
	"github.com/MohamedBenTaher/tierbound/worker/internal/evals"
	"github.com/MohamedBenTaher/tierbound/worker/internal/llm"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "evalscore:", err)
		os.Exit(1)
	}
}

func run() error {
	dryRun := flag.Bool("dry-run", false, "load and validate fixtures only")
	record := flag.Bool("record", false, "draft with the model and write the recording for this config_hash")
	live := flag.Bool("live", false, "draft with the model and score without writing anything")
	blockGate := flag.Bool("block-gate", false, "review sets: pass only if the block gate (stricter) passes too")
	configPath := flag.String("config", "config/triage-drafter.toml", "agent config TOML")
	rubricPath := flag.String("rubric", "", "rubric JSON (default: <golden>/../rubric.json)")
	resultsDir := flag.String("results", "", "recordings dir (default: <golden>/../results)")
	flag.Parse()
	if flag.NArg() != 1 {
		return errors.New("usage: evalscore [-dry-run|-record|-live] <golden dir>")
	}
	golden := flag.Arg(0)
	if *rubricPath == "" {
		*rubricPath = filepath.Join(golden, "..", "rubric.json")
	}
	if *resultsDir == "" {
		*resultsDir = filepath.Join(golden, "..", "results")
	}

	set, err := loadGolden(golden, *rubricPath)
	if err != nil {
		return err
	}
	if *dryRun {
		fmt.Println(set.summary())
		return nil
	}

	cfg, err := agentconfig.Load(*configPath)
	if err != nil {
		return err
	}
	hash, err := cfg.Hash()
	if err != nil {
		return err
	}
	fmt.Printf("config %s  config_hash %s\n", cfg.Name, hash)

	var rec evals.Recording
	switch {
	case *record || *live:
		rec, err = draftAll(cfg, hash, set)
		if err != nil {
			return err
		}
		if *record {
			if err := writeRecording(evals.RecordingPath(*resultsDir, hash), rec); err != nil {
				return err
			}
			fmt.Println("wrote", evals.RecordingPath(*resultsDir, hash))
		}
	default:
		p := evals.RecordingPath(*resultsDir, hash)
		if err := readRecording(p, &rec); err != nil {
			return fmt.Errorf("no usable recording for config_hash %s (%w); run `go run ./cmd/evalscore -record -config %s %s` with the provider's API key set and commit it", hash, err, *configPath, golden)
		}
		if rec.ConfigHash != hash {
			return fmt.Errorf("%s records config_hash %s, want %s", p, rec.ConfigHash, hash)
		}
	}

	g := set.grade(rec.Outputs, cfg)
	if !g.propose {
		return fmt.Errorf("eval gate FAILED for config_hash %s", hash)
	}
	fmt.Printf("eval gate passed for config_hash %s\n", hash)
	if *blockGate && !g.block {
		return fmt.Errorf("block gate not met for config_hash %s (blocking stays off)", hash)
	}
	if *blockGate {
		fmt.Printf("block gate passed for config_hash %s\n", hash)
	}
	return nil
}

func draftAll(cfg agentconfig.Config, hash string, set golden) (evals.Recording, error) {
	client, err := llm.ForProvider(cfg.Provider, cfg.Model, os.Getenv, llm.Options{JSON: cfg.StrictJSON()})
	if err != nil {
		return evals.Recording{}, err
	}
	rec := evals.Recording{
		ConfigHash: hash,
		Model:      cfg.Model,
		RecordedAt: time.Now().UTC().Format(time.RFC3339),
		Outputs:    map[string]string{},
	}
	for _, pr := range set.prompts(cfg) {
		out, err := draftWithBackoff(client, cfg.Prompt, pr.message)
		if err != nil {
			return evals.Recording{}, fmt.Errorf("fixture %s: %w", pr.id, err)
		}
		rec.Outputs[pr.id] = out
	}
	return rec, nil
}

// draftWithBackoff retries rate-limited (HTTP 429) calls a few times: a
// golden set is a burst of requests, and free model tiers cap tokens per
// minute. Any other error returns at once.
// Applies to every provider (Groq, OpenAI and Anthropic all answer 429).
func draftWithBackoff(client llm.Completer, prompt, msg string) (string, error) {
	for attempt := 1; ; attempt++ {
		ctx, cancel := context.WithTimeout(context.Background(), draftTimeout)
		out, err := client.DraftComment(ctx, prompt, msg)
		cancel()
		if err == nil || attempt == 6 || !strings.Contains(err.Error(), "status 429") {
			return out, err
		}
		time.Sleep(time.Duration(attempt) * backoffUnit)
	}
}

// draftTimeout bounds one model call, above the slowest client timeout
// (OpenAI reasoning, 240 s). backoffUnit is the linear 429 backoff step.
var (
	draftTimeout = 300 * time.Second
	backoffUnit  = 10 * time.Second
)

func printReport(rep evals.Report) {
	for _, r := range rep.Results {
		fmt.Printf("  %-36s score %.2f  %s", r.ID, r.Score, checksLine(r))
		for _, v := range r.Violations {
			fmt.Printf("\n      MUST-NOT: %s", v)
		}
		fmt.Println()
	}
	for _, id := range rep.Missing {
		fmt.Printf("  %-28s MISSING from recording\n", id)
	}
	fmt.Printf("mean %.3f (threshold %.2f), must-not violations %d, missing %d\n",
		rep.Mean, rep.Threshold, rep.Violations, len(rep.Missing))
}

// checksLine renders the scorer's checks: the issue scorer's named map, or
// the comment scorer's three fixed checks.
func checksLine(r evals.FixtureResult) string {
	if r.Checks == nil {
		return fmt.Sprintf("structure=%t area=%t label=%t", r.Structure, r.Area, r.Label)
	}
	names := make([]string, 0, len(r.Checks))
	for name := range r.Checks {
		names = append(names, name)
	}
	sort.Strings(names)
	parts := make([]string, len(names))
	for i, name := range names {
		parts[i] = fmt.Sprintf("%s=%t", name, r.Checks[name])
	}
	return strings.Join(parts, " ")
}

func writeRecording(path string, rec evals.Recording) error {
	b, err := json.MarshalIndent(rec, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o600)
}

func readRecording(path string, rec *evals.Recording) error {
	b, err := os.ReadFile(path) //nolint:gosec // path is derived from the operator's results dir and a hex hash
	if err != nil {
		return err
	}
	return json.Unmarshal(b, rec)
}
