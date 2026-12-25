#!/usr/bin/env bash
# Exit 0 when every path changed between two commits is documentation that no CI step reads,
# so CI may skip install, typecheck and tests. Any other path, an empty diff or any error: exit
# non-zero, and CI runs everything. ci.yml runs the copy from the PR's base commit, so a PR
# cannot widen this list for itself. It is no guard against a PR that edits ci.yml: a PR runs
# its own copy of the workflow, and that copy can drop the gate or the steps.
# usage: bash scripts/health/docs-only.sh <base> <head>
set -u
[ $# -eq 2 ] || exit 2
files=$(git -c core.quotepath=false diff --name-only --no-renames "$1" "$2") || exit 2
[ -n "$files" ] || exit 1
while IFS= read -r f; do
  case "$f" in
    docs/*) ;;
    # Read by tests/thirdPartyNotices.test.ts and npm run notices:check.
    THIRD-PARTY-NOTICES.md) echo "runs CI: $f"; exit 1 ;;
    */*.md) echo "runs CI: $f"; exit 1 ;;
    *.md) ;;
    *) echo "runs CI: $f"; exit 1 ;;
  esac
done <<< "$files"
echo "docs only: $(printf '%s\n' "$files" | wc -l) file(s)"
