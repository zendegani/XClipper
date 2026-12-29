#!/usr/bin/env sh
# Lightweight opt-in pre-commit check (typecheck + Biome + Knip).
# Designed to coexist with existing local hooks such as TruffleHog — never
# overwrite .git/hooks/pre-commit destructively.
#
# Opt-in usage (append to an existing .git/hooks/pre-commit, or invoke directly):
#   sh scripts/pre-commit-check.sh
#
# Example .git/hooks/pre-commit snippet:
#   # ... existing TruffleHog or other checks ...
#   sh "$(git rev-parse --show-toplevel)/scripts/pre-commit-check.sh"
set -eu

npm run typecheck
npm run check
