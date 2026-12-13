#!/usr/bin/env bash
# Run what CI runs, in the same order, before pushing:
#
#   scripts/check.sh
#
# Each step's output is cut to its last lines so a green run stays readable;
# run the step on its own (scripts/go-checks.sh, evals/gate.sh) for the full
# log. Needs no secrets: the eval gate replays committed recordings.
set -eu
cd "$(git rev-parse --show-toplevel)"

step() { printf '\n== %s\n' "$1"; }

step "go (gofmt, vet, golangci-lint, test)"
scripts/go-checks.sh 2>&1 | tail -n 20

step "fallow"
scripts/fallow-audit-hook.sh 2>&1 | tail -n 20

step "eval gate"
evals/gate.sh 2>&1 | tail -n 20

printf '\nall checks passed\n'
