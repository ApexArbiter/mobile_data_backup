#!/usr/bin/env bash
# Make a new release. Usage: scripts/release.sh 1.4.1
# 1. Sets the version everywhere.  2. Checks CHANGELOG.md has notes for it.
# 3. Commits, tags vX.Y.Z and pushes. GitHub then builds Windows + Linux and publishes the Release.
set -euo pipefail
v="${1:?usage: scripts/release.sh X.Y.Z}"
cd "$(dirname "$0")/.."
grep -q "^## \[$v\]" CHANGELOG.md || { echo "Add a '## [$v] - $(date +%F)' section to CHANGELOG.md first."; exit 1; }
git diff --quiet HEAD -- . ':!CHANGELOG.md' || { echo "Commit or undo your other changes first."; git status --short; exit 1; }
git rev-parse "v$v" >/dev/null 2>&1 && { echo "Tag v$v already exists."; exit 1; }
scripts/set-version.sh "$v" >/dev/null
git add -A
git commit -m "Release v$v"
git tag -a "v$v" -m "Photo Backup $v"
git push origin HEAD "v$v"
echo "Pushed v$v. GitHub is building it now: https://github.com/$(git remote get-url origin | sed -E 's#.*github.com[:/]##; s#\.git$##')/actions"
