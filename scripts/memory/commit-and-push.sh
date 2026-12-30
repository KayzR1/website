#!/usr/bin/env bash
# Commits what the capture wrote to memory/ and pushes it. Run from the memory repo's checkout; CODE is where this repo's scripts are.
# If the push is rejected (you edited an entry in /admin while the capture was running), drop our commit, add the
# new entries again on top of the newest files and try again. Nothing you saved is overwritten.
# Needs git user.name and user.email set. ADDED_FILE is the list of entries the capture added; FIND_RESULT is the result the opportunity finder saved
# (it is put on top of the newest memory/opportunities.json, so a listing you dismissed meanwhile stays dismissed).
set -euo pipefail
: "${CODE:?CODE must point at the checkout with scripts/memory}"
for attempt in 1 2 3 4 5; do
  if git diff --quiet -- memory && [ -z "$(git ls-files --others --exclude-standard memory)" ]; then echo "No changes."; exit 0; fi
  git add memory
  git commit -q -m "Update memory"
  if git push -q; then echo "Pushed."; exit 0; fi
  echo "Push rejected (attempt $attempt): the repo changed meanwhile. Adding the new entries on the newest files."
  git fetch -q origin
  git reset -q --hard "origin/$(git rev-parse --abbrev-ref HEAD)"
  if [ -n "${ADDED_FILE:-}" ] && [ -f "$ADDED_FILE" ]; then MEMORY_DIR=memory node "$CODE/scripts/memory/capture.mjs" --apply "$ADDED_FILE"; fi
  if [ -n "${FIND_RESULT:-}" ] && [ -f "$FIND_RESULT" ]; then MEMORY_DIR=memory node "$CODE/scripts/memory/find.mjs" --apply "$FIND_RESULT"; fi
  sleep $((attempt * 3))
done
echo "::error::Could not push after 5 attempts. The same work is found again on the next run."
exit 1
