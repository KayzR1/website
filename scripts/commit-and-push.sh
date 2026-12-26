#!/usr/bin/env bash
# Commits what the sync generated and pushes it to main.
# If the push is rejected (you saved in /admin while the sync was running), drop our commit, re-apply the
# new projects on top of the newest main, rebuild the pages and try again. Nothing you saved is overwritten.
# Needs git user.name and user.email set. ADDED_FILE is the list of projects the sync added.
set -euo pipefail
for attempt in 1 2 3 4 5; do
  if git diff --quiet && [ -z "$(git ls-files --others --exclude-standard)" ]; then echo "No changes."; exit 0; fi
  git add -A
  git commit -q -m "Add new projects from GitHub"
  if git push -q; then echo "Pushed."; exit 0; fi
  echo "Push rejected (attempt $attempt): main changed meanwhile. Re-applying on the newest main."
  git fetch -q origin main
  git reset -q --hard origin/main
  if [ -n "${ADDED_FILE:-}" ] && [ -f "$ADDED_FILE" ]; then node scripts/apply-added.mjs "$ADDED_FILE"; fi
  node scripts/build.mjs
  sleep $((attempt * 3))
done
echo "::error::Could not push after 5 attempts. The new projects will be found again on the next run."
exit 1
