#!/usr/bin/env bash
# install-backup-sync.sh — installs a daily systemd timer that copies the
# app's verified database backups and uploaded files to the S3 backup bucket.
# Idempotent: safe to run again (e.g. after changing the bucket).
#
#   sudo bash infra/scripts/install-backup-sync.sh <bucket-name>
#
# Uses the server's IAM role (no keys on disk). It never deletes anything in
# S3 — old copies expire through the bucket's lifecycle rule.
set -Eeuo pipefail

BUCKET="${1:?usage: install-backup-sync.sh <bucket-name>}"
DATA_ROOT="${DATA_ROOT:-/home/ec2-user/ixitek-data}"

if [[ $EUID -ne 0 ]]; then
  echo "Run with sudo." >&2
  exit 1
fi
command -v aws >/dev/null || { echo "AWS CLI not found (preinstalled on Amazon Linux 2023)." >&2; exit 1; }

cat > /usr/local/sbin/ixitek-backup-sync <<SYNC
#!/usr/bin/env bash
set -Eeuo pipefail
# Database dumps (already verified by the app) and uploaded files.
aws s3 sync "${DATA_ROOT}/backups" "s3://${BUCKET}/backups/" --only-show-errors --no-progress
aws s3 sync "${DATA_ROOT}/storage" "s3://${BUCKET}/storage/" --only-show-errors --no-progress --exclude "img-cache/*"
echo "off-site backup sync finished: \$(date -u +%FT%TZ)"
SYNC
chmod 755 /usr/local/sbin/ixitek-backup-sync

cat > /etc/systemd/system/ixitek-backup-sync.service <<'UNIT'
[Unit]
Description=Copy IXITEK backups and uploads to S3
Wants=network-online.target
After=network-online.target

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/ixitek-backup-sync
Nice=10
IOSchedulingClass=idle
UNIT

cat > /etc/systemd/system/ixitek-backup-sync.timer <<'UNIT'
[Unit]
Description=Daily off-site copy of IXITEK backups

[Timer]
# 21:30 UTC = 03:00 IST (Amazon Linux clocks run on UTC)
OnCalendar=*-*-* 21:30:00
RandomizedDelaySec=15min
Persistent=true

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now ixitek-backup-sync.timer
echo "Installed. Next run: $(systemctl show ixitek-backup-sync.timer -p NextElapseUSecRealtime --value)"
echo "Run once now with:   sudo systemctl start ixitek-backup-sync && journalctl -u ixitek-backup-sync -n 20"
