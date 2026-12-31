# IXITEK monitoring — Prometheus, Grafana, Alertmanager

Watches the IXITEK app on AWS **and all five websites**, and tells you by email
(and optionally Telegram) when something breaks.

```
 EC2 app server (everything on 127.0.0.1 — nothing public)
 ┌───────────────────────────────────────────────────────────────────┐
 │  ixitek blue :5001 ─┐                                              │
 │  ixitek green :5002 ┼─ /api/metrics (token) ─┐                     │
 │  node_exporter :9100 ─ CPU/RAM/disk ─────────┼─▶ Prometheus :9090 ─┼─▶ Alertmanager :9093 ─▶ email / Telegram
 │  blackbox :9115 ─ HTTPS checks of all sites ─┘        │            │        │
 │                                              Grafana :3000         │        └─▶ dead man's switch (optional)
 └───────────────────────────────────────────────────────────────────┘
 GitHub Actions (every 15 min, outside AWS) ─▶ same site list ─▶ "uptime" issue + email
```

| Folder / file | Purpose |
|---|---|
| `prometheus/prometheus.yml` | What to scrape: app (blue + green), host, sites, the stack itself |
| `prometheus/sites.yml` | **The list of websites** — edit this to add/remove a site |
| `prometheus/rules/alerts.yml` | 19 alert rules: sites, app, host, monitoring itself |
| `prometheus/tests/alerts.test.yml` | Unit tests for the alerts (`promtool test rules`) |
| `alertmanager/render-config.sh` | Builds `alertmanager.yml` from env vars (secrets stay in files) |
| `blackbox/blackbox.yml` | "Site is up" = health URL answers 2xx over valid HTTPS within 15 s |
| `grafana/tools/build_dashboards.py` | Dashboards as code → `grafana/dashboards/*.json` |
| `docker-compose.yml` | The stack (pinned image versions, memory limits, log rotation) |
| `deploy.sh` | Install/upgrade on the server: validate first, then start |
| `uptime/` | External checks used by `.github/workflows/uptime.yml` |

## Dashboards

- **Websites — uptime**: UP/DOWN per site, uptime %, response time, HTTPS
  certificate days left, HTTP status.
- **IXITEK — application**: live color (blue/green), version, requests/s,
  5xx %, p50/p95/p99 latency, busiest and slowest routes, memory, event-loop
  delay, database ping.
- **AWS server — EC2 host**: CPU (incl. steal), memory, disk, network, uptime.

## Alerts

| Alert | Fires when | Severity |
|---|---|---|
| SiteDown | a site fails every check for 3 min | critical |
| SiteSlow | a site takes > 5 s for 15 min | warning |
| TlsCertificateExpiring | < 14 days (warning) / < 3 days (critical) | both |
| IxitekAppDown | neither blue nor green answers for 2 min | critical |
| IxitekDatabaseDown | the app cannot ping the database for 2 min | critical |
| IxitekHighErrorRate | > 5 % of requests are 5xx for 10 min | warning |
| IxitekSlowResponses | p95 latency > 1.5 s for 10 min | warning |
| IxitekEventLoopLag | Node.js event loop blocked > 0.5 s | warning |
| IxitekBothColorsRunning | blue and green both up for 30 min (half-finished deploy) | warning |
| HostDiskSpaceLow | < 15 % free (warning) / < 5 % (critical) | both |
| HostDiskWillFillIn24Hours | trend says the disk fills within a day | warning |
| HostMemoryLow / HostOutOfMemoryKill / HostHighCpu | resource pressure | warning |
| MonitoringTargetDown / AlertmanagerNotificationsFailing | the monitoring itself is broken | warning |
| Watchdog | always — heartbeat for an external dead man's switch | none |

Critical alerts repeat every hour (email + Telegram), warnings every 4 hours.
When the app is down, its database/latency/error alerts are suppressed, and a
critical alert silences its own warning twin.

## Install on the server

Needs: the server from `infra/` (Docker, the self-hosted runner) with **≥ 2 GB
RAM** (t3.small or bigger) — the stack uses ~850 MB.

1. In GitHub → **Settings → Secrets and variables → Actions → Secrets**, add:

   | Secret | Example |
   |---|---|
   | `ALERT_EMAIL_TO` | your inbox |
   | `ALERT_EMAIL_FROM` | `alerts@ixitek.com` (a real mailbox) |
   | `ALERT_SMTP_HOST` / `ALERT_SMTP_PORT` | `smtp.hostinger.com` / `465` |
   | `ALERT_SMTP_USERNAME` / `ALERT_SMTP_PASSWORD` | that mailbox's login |
   | `ALERT_TELEGRAM_BOT_TOKEN` / `ALERT_TELEGRAM_CHAT_ID` | optional — from @BotFather |
   | `ALERT_DEADMANS_SWITCH_URL` | optional — e.g. a free healthchecks.io ping URL |

2. **Actions → Monitoring → Run workflow**, tick *Deploy*, run on `main`.
   The job validates every config file with `promtool`/`amtool` before it
   touches the running stack, then prints the health of every scrape target.
3. The first deploy adds `METRICS_TOKEN` to the app's `.env`. App metrics
   appear after the next app deploy (any push to `main`).
4. Optional hardening: add `location = /api/metrics { return 404; }` to the
   nginx server block (new servers from Terraform already have it).

## Open Grafana (private — no public port)

```bash
# With Session Manager (from infra/terraform):
$(terraform output -raw grafana_tunnel_command)
# …or with SSH:
ssh -L 3000:127.0.0.1:3000 ec2-user@aws.ixitek.com
```

Then open http://localhost:3000 — user `admin`, password on the server:
`cat ~/ixitek-monitoring/secrets/grafana/admin_password`.

## Change something

- **Add a website**: add an entry to `prometheus/sites.yml` → PR → merge →
  run the deploy. The GitHub uptime check picks it up automatically.
- **Change an alert**: edit `rules/alerts.yml` *and* its test in
  `tests/alerts.test.yml`; CI runs `promtool test rules`.
- **Change a dashboard**: edit `grafana/tools/build_dashboards.py`, run it,
  commit the JSON (CI fails if they differ).

## Run it on your laptop (demo)

```bash
cd monitoring
mkdir -p secrets/prometheus secrets/alertmanager secrets/grafana
printf admin > secrets/grafana/admin_password
printf x > secrets/prometheus/metrics_token
printf x > secrets/alertmanager/smtp_password
ALERT_EMAIL_TO=me@example.com ALERT_EMAIL_FROM=me@example.com ALERT_SMTP_HOST=localhost \
  ALERT_SMTP_PORT=25 ALERT_SMTP_USERNAME=me bash alertmanager/render-config.sh > alertmanager/alertmanager.yml
docker compose up -d   # Linux; on Docker Desktop host networking needs to be enabled
```

The website checks work from anywhere; app and host panels stay empty locally.
