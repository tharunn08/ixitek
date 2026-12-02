#!/usr/bin/env bash
# check-sites.sh — checks every site in prometheus/sites.yml from OUTSIDE the
# AWS server (GitHub's network). Used by .github/workflows/uptime.yml.
# A site is UP when its health URL returns 2xx within 20 s; each site gets
# 3 tries 10 s apart so a single blip does not open an incident.
#
# Writes a Markdown table to $GITHUB_STEP_SUMMARY and `down=<site> (<code>), ...`
# to $GITHUB_OUTPUT. Always exits 0; the workflow decides what to do.
set -Eeuo pipefail

SITES_FILE="${1:-monitoring/prometheus/sites.yml}"
SUMMARY="${GITHUB_STEP_SUMMARY:-/dev/stdout}"
OUTPUT="${GITHUB_OUTPUT:-/dev/null}"
UA="ixitek-uptime/1.0 (+https://github.com/${GITHUB_REPOSITORY:-tharunn08/ixitek})"

mapfile -t ROWS < <(yq -r '.[] | [.labels.site, .targets[0]] | @tsv' "$SITES_FILE")
[[ ${#ROWS[@]} -gt 0 ]] || { echo "No sites found in $SITES_FILE" >&2; exit 1; }

down=()
{
  echo "### Uptime check — $(date -u '+%Y-%m-%d %H:%M UTC')"
  echo
  echo "| Site | Result | HTTP | Time |"
  echo "|---|---|---|---|"
} >>"$SUMMARY"

for row in "${ROWS[@]}"; do
  IFS=$'\t' read -r site url <<<"$row"
  code="000"; secs="-"
  for attempt in 1 2 3; do
    out="$(curl -sS -o /dev/null -L --max-time 20 -A "$UA" -w '%{http_code} %{time_total}' "$url" 2>/dev/null || true)"
    code="${out%% *}"; secs="${out##* }"
    [[ "$code" =~ ^2[0-9][0-9]$ ]] && break
    [[ $attempt -lt 3 ]] && sleep 10
  done
  if [[ "$code" =~ ^2[0-9][0-9]$ ]]; then
    printf '| %s | ✅ UP | %s | %.2f s |\n' "$site" "$code" "$secs" >>"$SUMMARY"
  else
    [[ -z "$code" || "$code" == "000" ]] && code="no answer"
    printf '| %s | 🔴 DOWN | %s | – |\n' "$site" "$code" >>"$SUMMARY"
    down+=("$site ($code)")
  fi
done

joined="$(IFS=','; echo "${down[*]:-}")"
joined="${joined//,/, }"
echo "down=$joined" >>"$OUTPUT"
echo "Down: ${joined:-none}"
