#!/usr/bin/env bash
# deploy.sh — install or upgrade the monitoring stack on the EC2 app server.
# Run by the "Monitoring" GitHub workflow on the self-hosted runner, or by hand:
#
#   ALERT_EMAIL_TO=you@example.com ALERT_EMAIL_FROM=alerts@ixitek.com \
#   ALERT_SMTP_HOST=smtp.hostinger.com ALERT_SMTP_PORT=465 \
#   ALERT_SMTP_USERNAME=alerts@ixitek.com ALERT_SMTP_PASSWORD='...' \
#   bash monitoring/deploy.sh
#
# Optional: ALERT_TELEGRAM_BOT_TOKEN + ALERT_TELEGRAM_CHAT_ID, ALERT_DEADMANS_SWITCH_URL,
#           MONITORING_DIR (default ~/ixitek-monitoring), APP_ENV_FILE,
#           ALLOW_LOW_MEMORY=1 to skip the 2 GB RAM check.
#
# Safe to run again: it validates the new config with promtool/amtool BEFORE
# touching the running stack, keeps the Grafana password and Prometheus data,
# and never restarts the app.
set -Eeuo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="${MONITORING_DIR:-$HOME/ixitek-monitoring}"
APP_ENV_FILE="${APP_ENV_FILE:-/home/ec2-user/ixitek-config/.env}"
COMPOSE_VERSION="${COMPOSE_VERSION:-v2.32.4}"
MIN_MEMORY_MB=1800

log() { printf '\n==> %s\n' "$*"; }
die() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# ── Preflight ──────────────────────────────────────────────────────────────
log "Preflight"
command -v docker >/dev/null || die "Docker is not installed."
docker info >/dev/null 2>&1 || die "This user cannot talk to Docker (add it to the docker group)."

mem_mb=$(( $(awk '/^MemTotal:/ {print $2}' /proc/meminfo) / 1024 ))
echo "Server memory: ${mem_mb} MB"
if (( mem_mb < MIN_MEMORY_MB )) && [[ "${ALLOW_LOW_MEMORY:-}" != "1" ]]; then
  die "The stack needs ~850 MB on top of the app; this server has ${mem_mb} MB in total.
Resize to t3.small (2 GB) or bigger — instance_type in infra/terraform — or set ALLOW_LOW_MEMORY=1 at your own risk."
fi

for v in ALERT_EMAIL_TO ALERT_EMAIL_FROM ALERT_SMTP_HOST ALERT_SMTP_PORT ALERT_SMTP_USERNAME ALERT_SMTP_PASSWORD; do
  [[ -n "${!v:-}" ]] || die "$v is not set (GitHub: Settings → Secrets and variables → Actions)."
done
if [[ -n "${ALERT_TELEGRAM_CHAT_ID:-}" && -z "${ALERT_TELEGRAM_BOT_TOKEN:-}" ]]; then
  die "ALERT_TELEGRAM_CHAT_ID is set but ALERT_TELEGRAM_BOT_TOKEN is not."
fi

# Docker Compose v2 plugin (Amazon Linux 2023's docker package does not ship it).
if ! docker compose version >/dev/null 2>&1; then
  log "Installing Docker Compose ${COMPOSE_VERSION} (checksum verified)"
  arch="$(uname -m)"
  plugin_dir="$HOME/.docker/cli-plugins"
  url="https://github.com/docker/compose/releases/download/${COMPOSE_VERSION}/docker-compose-linux-${arch}"
  tmp="$(mktemp -d)"
  curl -fsSL "$url" -o "$tmp/docker-compose"
  curl -fsSL "$url.sha256" -o "$tmp/docker-compose.sha256"
  (cd "$tmp" && echo "$(awk '{print $1}' docker-compose.sha256)  docker-compose" | sha256sum -c -)
  install -d "$plugin_dir"
  install -m 755 "$tmp/docker-compose" "$plugin_dir/docker-compose"
  rm -rf "$tmp"
fi
docker compose version

# ── Files ──────────────────────────────────────────────────────────────────
log "Copying configuration to $DEST"
install -d -m 750 "$DEST"
for d in prometheus alertmanager blackbox grafana; do
  rm -rf "${DEST:?}/$d"
  cp -R "$SRC/$d" "$DEST/$d"
done
rm -rf "$DEST/grafana/tools"
cp "$SRC/docker-compose.yml" "$DEST/docker-compose.yml"

# ── Secrets ────────────────────────────────────────────────────────────────
# secrets/ is 0700 so other users on the host cannot read it. Each service
# mounts only its own sub-folder; inside the container the files must be
# readable by the service user (nobody / grafana), hence 0711 folders + 0444 files.
log "Writing secrets (values are never printed)"
install -d -m 700 "$DEST/secrets"
install -d -m 711 "$DEST/secrets/prometheus" "$DEST/secrets/alertmanager" "$DEST/secrets/grafana"

write_secret() { # path value
  local tmp
  tmp="$(mktemp "$DEST/secrets/.tmp.XXXXXX")"
  printf '%s' "$2" >"$tmp"
  chmod 444 "$tmp"
  mv -f "$tmp" "$1"
}

random_secret() { head -c 48 /dev/urandom | od -An -tx1 | tr -d ' \n' | head -c "${1:-48}"; }

# The app's metrics token lives in the app's .env; Prometheus needs the same one.
APP_TOKEN_ADDED=0
metrics_token=""
if [[ -f "$APP_ENV_FILE" ]]; then
  metrics_token="$(sed -n 's/^METRICS_TOKEN=//p' "$APP_ENV_FILE" | tail -n 1 | tr -d "\"' \r")"
else
  echo "WARNING: $APP_ENV_FILE not found — app metrics will be missing until it has METRICS_TOKEN."
fi
if [[ -z "$metrics_token" && -f "$APP_ENV_FILE" ]]; then
  metrics_token="$(random_secret 64)"
  printf '\n# Added by monitoring/deploy.sh on %s — protects GET /api/metrics\nMETRICS_TOKEN=%s\n' \
    "$(date -u +%FT%TZ)" "$metrics_token" >>"$APP_ENV_FILE"
  APP_TOKEN_ADDED=1
fi
write_secret "$DEST/secrets/prometheus/metrics_token" "${metrics_token:-metrics-disabled}"

if [[ ! -s "$DEST/secrets/grafana/admin_password" ]]; then
  write_secret "$DEST/secrets/grafana/admin_password" "$(random_secret 32)"
  GRAFANA_PASSWORD_CREATED=1
fi
write_secret "$DEST/secrets/alertmanager/smtp_password" "$ALERT_SMTP_PASSWORD"
write_secret "$DEST/secrets/alertmanager/telegram_bot_token" "${ALERT_TELEGRAM_BOT_TOKEN:-}"

bash "$DEST/alertmanager/render-config.sh" >"$DEST/alertmanager/alertmanager.yml"

# ── Validate before touching the running stack ─────────────────────────────
cd "$DEST"
log "Pulling images"
docker compose pull --quiet

log "Validating configuration"
docker compose run --rm --no-deps --entrypoint promtool prometheus check config /etc/prometheus/prometheus.yml
docker compose run --rm --no-deps --entrypoint amtool alertmanager check-config /etc/alertmanager/alertmanager.yml
docker compose run --rm --no-deps blackbox --config.file=/etc/blackbox/blackbox.yml --config.check

# ── Start / update ─────────────────────────────────────────────────────────
log "Starting the stack"
docker compose up -d --remove-orphans
# Config files are bind mounts: tell running services to re-read them.
curl -fsS -X POST http://127.0.0.1:9090/-/reload >/dev/null 2>&1 || true
curl -fsS -X POST http://127.0.0.1:9093/-/reload >/dev/null 2>&1 || true

log "Waiting for health checks"
check() { # name url
  for _ in $(seq 1 30); do
    if curl -fsS -o /dev/null "$2"; then printf '  %-14s OK\n' "$1"; return 0; fi
    sleep 2
  done
  printf '  %-14s FAILED (%s)\n' "$1" "$2"
  return 1
}
failed=0
check prometheus http://127.0.0.1:9090/-/ready || failed=1
check alertmanager http://127.0.0.1:9093/-/ready || failed=1
check grafana http://127.0.0.1:3000/api/health || failed=1
check node-exporter http://127.0.0.1:9100/metrics || failed=1
check blackbox http://127.0.0.1:9115/-/healthy || failed=1
if (( failed )); then
  docker compose ps
  docker compose logs --tail 50
  die "Some monitoring services are not healthy."
fi

sleep 35 # one scrape interval
log "Scrape targets"
targets_json="$(mktemp)"
curl -fsS http://127.0.0.1:9090/api/v1/targets -o "$targets_json"
python3 - "$targets_json" <<'PY'
import json, sys
targets = json.load(open(sys.argv[1]))["data"]["activeTargets"]
for t in sorted(targets, key=lambda t: (t["labels"]["job"], t["labels"]["instance"])):
    labels = t["labels"]
    print("  %-8s %-13s %s  %s" % (t["health"], labels["job"], labels["instance"], t.get("lastError", "")))
PY
rm -f "$targets_json"

log "Done"
docker compose ps --format 'table {{.Service}}\t{{.Status}}'
if [[ "${GRAFANA_PASSWORD_CREATED:-0}" == "1" ]]; then
  echo "Grafana admin password was generated: read it on the server with"
  echo "  cat $DEST/secrets/grafana/admin_password"
fi
if [[ "$APP_TOKEN_ADDED" == "1" ]]; then
  echo
  echo "NOTE: METRICS_TOKEN was added to $APP_ENV_FILE."
  echo "      The app picks it up on its next deploy (push to main, or re-run 'Ixitek Production CI/CD')."
  echo "      Until then the ixitek-app targets show 404 — that is expected."
fi
