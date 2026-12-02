#!/usr/bin/env bash
# incident.sh — keeps ONE GitHub issue per outage, labelled "uptime":
#   sites down, no open issue   → open one (GitHub notifies you)
#   sites down, issue open      → comment only when the set of down sites changes
#   all up, issue open          → comment "recovered" and close it
# Needs: GH_TOKEN (issues: write), GH_REPO, DOWN (from check-sites.sh).
set -Eeuo pipefail

LABEL="uptime"
DOWN="${DOWN:-}"
RUN_URL="${GITHUB_SERVER_URL:-https://github.com}/${GH_REPO}/actions/runs/${GITHUB_RUN_ID:-0}"
NOW="$(date -u '+%Y-%m-%d %H:%M UTC')"

gh label create "$LABEL" --color D93F0B --description "Automated uptime incidents" --force >/dev/null
open_issue="$(gh issue list --label "$LABEL" --state open --limit 1 --json number --jq '.[0].number // empty')"

if [[ -n "$DOWN" ]]; then
  title="🔴 Site down: $DOWN"
  body="**Down:** $DOWN
**Checked:** $NOW from GitHub Actions (outside the AWS server)
**Details:** $RUN_URL

Checklist: open the site in a browser → check the hosting panel / \`docker ps\` → check the last deploy. This issue closes itself when every site is back up."
  if [[ -z "$open_issue" ]]; then
    gh issue create --title "$title" --label "$LABEL" --body "$body"
  elif [[ "$(gh issue view "$open_issue" --json title --jq .title)" != "$title" ]]; then
    gh issue edit "$open_issue" --title "$title" >/dev/null
    gh issue comment "$open_issue" --body "$body"
  else
    echo "Incident #$open_issue already open for: $DOWN"
  fi
elif [[ -n "$open_issue" ]]; then
  gh issue comment "$open_issue" --body "✅ All sites are back up ($NOW). $RUN_URL"
  gh issue close "$open_issue" --reason completed
else
  echo "All sites up; no open incident."
fi
