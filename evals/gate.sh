#!/usr/bin/env bash
# Eval gate (plan steps 3.2, 4.7). Deterministic by default: for each agent
# config, replays the committed recording for its config_hash and fails if
# it is missing or scores below that agent's rubric. Needs no secrets.
#
#   evals/gate.sh                                        every agent
#   AGENT_CONFIG=config/issue-drafter.toml evals/gate.sh one agent
#
# Golden sets: triage-drafter -> evals/golden (the v1 layout); any other
# agent <name> -> evals/<name>/golden, with rubric.json and results/ beside it.
#
# review-pr (evals/review-pr, set-level scorer) needs a recording for its
# current config_hash. The rule-gated prompt was recorded as 53af9650
# (gpt-6.1-sol, 2026-11-16). The general-review prompt (guide hashed,
# bcc0e5ec…) has no recording yet; the gate fails until one is made with
# OPENAI_API_KEY (see evals/review-pr/README.md).
#
# Optional live check: with EVAL_LIVE=1 and the config's provider key set,
# also drafts the golden set with the model right now and scores that
# (catches a recording that no longer matches what the model does). Off by
# default: it costs API calls and model output is not deterministic.
set -euo pipefail
cd "$(dirname "$0")/../worker"

ALL_CONFIGS=(config/triage-drafter.toml config/issue-drafter.toml config/review-pr.toml)

golden_for() {
  local name
  name="$(sed -n 's/^name *= *"\(.*\)"/\1/p' "$1")"
  [[ "$name" =~ ^[a-z0-9-]+$ ]] || { echo "eval gate: bad agent name in $1" >&2; return 1; }
  if [[ "$name" == "triage-drafter" ]]; then echo ../evals/golden; else echo "../evals/$name/golden"; fi
}

if [[ -n "${AGENT_CONFIG:-}" ]]; then configs=("$AGENT_CONFIG"); else configs=("${ALL_CONFIGS[@]}"); fi

for config in "${configs[@]}"; do
  golden="$(golden_for "$config")"
  echo "== eval gate: $config ($golden)"
  go run ./cmd/evalscore -config "$config" "$golden"
  if [[ "${EVAL_LIVE:-0}" == "1" ]]; then
    # evalscore refuses with the missing key's name (no provider fallback).
    go run ./cmd/evalscore -live -config "$config" "$golden"
  fi
done
