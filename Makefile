# Developer and operator commands for tierbound.
# Run from the repo root. `make help` lists targets and variables.
#
# Recipes stay POSIX sh so this file works with GNU make 3.81 and BSD make
# on macOS. Secrets in .env are sourced into the recipe environment and
# never printed.

SHELL = /bin/sh

# Worker-relative agent config, e.g. config/review-pr.toml.
# Empty: eval-gate runs every agent; other targets use DEFAULT_CONFIG.
AGENT_CONFIG =
DEFAULT_CONFIG = config/triage-drafter.toml

# promote.sh destination: remote (hosted, default) or local (supabase start).
PROMOTE_TARGET = remote

# Optional extra args for test-effector (passed through to go test).
TEST_EFFECTOR_ARGS =

.PHONY: help eval-gate eval-record eval-block-gate eval-dry-run \
	promote promote-local config-hash \
	worker test go-checks pre-commit fallow test-effector hosted-config-push

help:
	@echo "tierbound Make targets"
	@echo ""
	@echo "Eval"
	@echo "  eval-gate         Replay committed recordings (./evals/gate.sh)."
	@echo "                    All agents, or one AGENT_CONFIG."
	@echo "  eval-record       Re-draft the golden set for AGENT_CONFIG and write"
	@echo "                    evals/.../results/<config_hash>.json. Loads .env."
	@echo "                    Needs the config's provider API key. Costs API calls."
	@echo "  eval-block-gate   Read-only -block-gate score for AGENT_CONFIG"
	@echo "                    (default config/review-pr.toml). Does not grant block."
	@echo "  eval-dry-run      Load and validate the golden fixtures for AGENT_CONFIG."
	@echo ""
	@echo "Promote"
	@echo "  promote           Gate, then set config_hash = evals_passed_hash"
	@echo "                    via evals/promote.sh. PROMOTE_TARGET=remote|local."
	@echo "                    Always comment-only: never sets PROMOTE_BLOCK=1."
	@echo "  promote-local     Same as promote with PROMOTE_TARGET=local."
	@echo "  config-hash       Print the config_hash of AGENT_CONFIG."
	@echo ""
	@echo "Worker and checks"
	@echo "  worker            Run the worker for AGENT_CONFIG. Loads .env."
	@echo "  test              cd worker && go test ./..."
	@echo "  go-checks         scripts/go-checks.sh (gofmt, vet, lint, test)."
	@echo "  pre-commit        pre-commit run --all-files"
	@echo "  fallow            scripts/fallow-audit-hook.sh"
	@echo "  test-effector     scripts/test-effector.sh (local stack + fake GitHub)."
	@echo "  hosted-config-push  scripts/hosted-config-push.sh (hosted db push"
	@echo "                    and config push; needs the Supabase CLI linked)."
	@echo ""
	@echo "Variables"
	@echo "  AGENT_CONFIG      Worker-relative TOML. Empty means every agent for"
	@echo "                    eval-gate, otherwise $(DEFAULT_CONFIG)."
	@echo "                    Examples: config/triage-drafter.toml,"
	@echo "                    config/issue-drafter.toml, config/review-pr.toml."
	@echo "  PROMOTE_TARGET    remote (default) or local. Used by make promote."
	@echo "  DEFAULT_CONFIG    Fallback when AGENT_CONFIG is empty"
	@echo "                    ($(DEFAULT_CONFIG))."
	@echo "  TEST_EFFECTOR_ARGS  Extra args for scripts/test-effector.sh."
	@echo ""
	@echo "Examples"
	@echo "  make eval-gate"
	@echo "  make eval-gate AGENT_CONFIG=config/issue-drafter.toml"
	@echo "  make eval-record AGENT_CONFIG=config/review-pr.toml"
	@echo "  make eval-block-gate"
	@echo "  make promote AGENT_CONFIG=config/review-pr.toml"
	@echo "  make promote-local AGENT_CONFIG=config/triage-drafter.toml"
	@echo "  make worker AGENT_CONFIG=config/triage-drafter.toml"

# Replay recordings. No API key. Matches CI eval-gate.
eval-gate:
	@if [ -n "$(AGENT_CONFIG)" ]; then \
		AGENT_CONFIG="$(AGENT_CONFIG)" ./evals/gate.sh; \
	else \
		./evals/gate.sh; \
	fi

# Record drafts for one config. Source repo-root .env when present.
# Do not echo .env or key values.
eval-record:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	if [ ! -f "worker/$$config" ]; then \
		echo "eval-record: missing worker/$$config" >&2; exit 1; \
	fi; \
	name=$$(sed -n 's/^name *= *"\(.*\)"/\1/p' "worker/$$config"); \
	if [ -z "$$name" ]; then \
		echo "eval-record: cannot read agent name from worker/$$config" >&2; exit 1; \
	fi; \
	if [ "$$name" = "triage-drafter" ]; then \
		golden="../evals/golden"; \
	else \
		golden="../evals/$$name/golden"; \
	fi; \
	if [ -f .env ]; then set -a; . ./.env; set +a; fi; \
	cd worker && go run ./cmd/evalscore -record -config "$$config" "$$golden"

# Replay and apply the stricter block bar. Read-only. Does not promote
# and does not set PROMOTE_BLOCK.
eval-block-gate:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="config/review-pr.toml"; fi; \
	if [ ! -f "worker/$$config" ]; then \
		echo "eval-block-gate: missing worker/$$config" >&2; exit 1; \
	fi; \
	name=$$(sed -n 's/^name *= *"\(.*\)"/\1/p' "worker/$$config"); \
	if [ -z "$$name" ]; then \
		echo "eval-block-gate: cannot read agent name from worker/$$config" >&2; exit 1; \
	fi; \
	if [ "$$name" = "triage-drafter" ]; then \
		golden="../evals/golden"; \
	else \
		golden="../evals/$$name/golden"; \
	fi; \
	cd worker && go run ./cmd/evalscore -block-gate -config "$$config" "$$golden"

eval-dry-run:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	if [ ! -f "worker/$$config" ]; then \
		echo "eval-dry-run: missing worker/$$config" >&2; exit 1; \
	fi; \
	name=$$(sed -n 's/^name *= *"\(.*\)"/\1/p' "worker/$$config"); \
	if [ -z "$$name" ]; then \
		echo "eval-dry-run: cannot read agent name from worker/$$config" >&2; exit 1; \
	fi; \
	if [ "$$name" = "triage-drafter" ]; then \
		golden="../evals/golden"; \
	else \
		golden="../evals/$$name/golden"; \
	fi; \
	cd worker && go run ./cmd/evalscore -dry-run -config "$$config" "$$golden"

# Hosted promote by default. Comment-only: PROMOTE_BLOCK is forced off so
# review-pr cannot receive the block capability from this Makefile.
promote:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	PROMOTE_BLOCK=0 PROMOTE_TARGET="$(PROMOTE_TARGET)" AGENT_CONFIG="$$config" ./evals/promote.sh

promote-local:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	PROMOTE_BLOCK=0 PROMOTE_TARGET=local AGENT_CONFIG="$$config" ./evals/promote.sh

config-hash:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	cd worker && go run ./cmd/worker -print-config-hash -config "$$config"

worker:
	@config="$(AGENT_CONFIG)"; \
	if [ -z "$$config" ]; then config="$(DEFAULT_CONFIG)"; fi; \
	if [ -f .env ]; then set -a; . ./.env; set +a; fi; \
	cd worker && go run ./cmd/worker -config "$$config"

test:
	cd worker && go test ./...

go-checks:
	./scripts/go-checks.sh

pre-commit:
	pre-commit run --all-files

fallow:
	./scripts/fallow-audit-hook.sh

test-effector:
	./scripts/test-effector.sh $(TEST_EFFECTOR_ARGS)

hosted-config-push:
	./scripts/hosted-config-push.sh
