#!/usr/bin/env bash
# Commits what notify.mjs wrote to memory/ and pushes it. If the push is rejected (you changed something in /admin meanwhile), rebase our commit
# on top of the newest files and try again: unlike the capture, our file is never lost, so a message is recorded before it is sent.
set -euo pipefail
git config user.name "github-actions[bot]"; git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
if git diff --quiet -- memory && [ -z "$(git ls-files --others --exclude-standard memory)" ]; then echo "No changes."; exit 0; fi
git add memory; git commit -q -m "Update notifications"
for attempt in 1 2 3 4 5; do
  if git push -q; then echo "Pushed."; exit 0; fi
  git pull -q --rebase; sleep $((attempt * 3))
done
echo "::error::Could not push after 5 attempts."; exit 1
