#!/usr/bin/env bash
# Usage: TAG_NAME=… PRERELEASE=true|false publish-release.sh <asset-dir> <notes-file>
# One `gh release create` drafts, uploads and publishes: an immutable release refuses any asset after publication.
set -euo pipefail

dir=${1:?usage: publish-release.sh <asset-dir> <notes-file>}
notes=${2:?usage: publish-release.sh <asset-dir> <notes-file>}
: "${TAG_NAME:?}" "${PRERELEASE:?}" "${GITHUB_SHA:?}" "${GITHUB_REF:?}"

latest=(--latest)
[ "$PRERELEASE" = "true" ] && latest=(--prerelease --latest=false)

# Source: https://docs.github.com/en/rest/releases/releases#create-a-release
explain_changed_workflows() {
  grep -Eq 'HTTP 403: Resource not accessible by integration \(https://[^)]*/releases\)' "$1" || return 0
  [ "$GITHUB_REF" = refs/heads/main ] || return 0
  git fetch --quiet --depth=1 origin main || return 0
  local changed
  changed=$(git diff --name-only "$GITHUB_SHA" FETCH_HEAD -- .github/workflows) || return 0
  [ -n "$changed" ] || return 0
  echo "::error::GitHub refused to create $TAG_NAME: workflow files on main changed after this run started (${changed//$'\n'/, }), and GITHUB_TOKEN may not tag a commit whose workflow files differ from main's. Nothing was published. Dispatch release.yml again from the current main; re-running this job publishes the same commit and fails again."
}

err=$(mktemp)
trap 'rm -f "$err"' EXIT
if ! gh release create "$TAG_NAME" "$dir"/* --target "$GITHUB_SHA" --title "$TAG_NAME" --notes-file "$notes" "${latest[@]}" 2>"$err"; then
  cat "$err" >&2
  explain_changed_workflows "$err"
  exit 1
fi
cat "$err" >&2
echo "Published $TAG_NAME (prerelease=$PRERELEASE) with $(find "$dir" -maxdepth 1 -type f | wc -l | tr -d ' ') assets."
