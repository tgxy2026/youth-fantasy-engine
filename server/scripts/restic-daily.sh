#!/usr/bin/env bash
# 每日停写备份：restic 去重加密，包含 users.json / users / v2 / community / .secret
# 密码文件不入库：生产路径 /root/.yfe-restic.pass
set -u
export HOME=/root
export XDG_CACHE_HOME=/root/.cache
export RESTIC_REPOSITORY=/opt/yfe/backups/restic
export RESTIC_PASSWORD_FILE=/root/.yfe-restic.pass
LOG=/opt/yfe/logs/restic.log
LOCK=/opt/yfe/backups/.maintenance.lock
FLOCK=/opt/yfe/backups/.restic.lock
mkdir -p /opt/yfe/logs /opt/yfe/backups
exec 9>"$FLOCK"
flock -n 9 || { echo "$(date -Is) already running" >>"$LOG"; exit 75; }
WAS_ACTIVE=0
systemctl is-active --quiet yfe-web && WAS_ACTIVE=1
cleanup() {
  rm -f "$LOCK"
  if [ "$WAS_ACTIVE" = 1 ]; then systemctl start yfe-web >/dev/null 2>&1 || true; fi
}
trap cleanup EXIT
touch "$LOCK"
if [ "$WAS_ACTIVE" = 1 ]; then
  systemctl stop yfe-web >/dev/null 2>&1 || { echo "$(date -Is) stop failed" >>"$LOG"; exit 1; }
fi
echo "$(date -Is) backup begin" >>"$LOG"
restic backup /opt/yfe/data --tag daily --host yfe >>"$LOG" 2>&1
RC=$?
if [ "$RC" -eq 0 ]; then
  restic forget --keep-daily 7 --keep-weekly 4 --keep-monthly 6 --prune >>"$LOG" 2>&1
  RC=$?
fi
echo "$(date -Is) backup done rc=$RC" >>"$LOG"
exit "$RC"
