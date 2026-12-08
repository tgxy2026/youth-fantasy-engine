#!/usr/bin/env bash
# 3.5.2 · 生产社区监测（聚合指标，不读取/输出正文、uid、昵称）
# 检查：服务 active、社区可检查、最近社区备份新鲜度、磁盘使用率。
# 告警：logger 写入系统日志；外部通道未配置，不伪装成已送达。
set -u

TOOL=/opt/yfe/tools/community-backup/community-backup.mjs
DATA=/opt/yfe/data/community
BACKUP_ROOT=/opt/yfe/backups
LOG=/opt/yfe/logs/community-monitor.log
STATUS=/opt/yfe/logs/community-monitor-status.json
WARN_AGE_H=26
CRIT_AGE_H=52
WARN_DISK=70
CRIT_DISK=85

mkdir -p /opt/yfe/logs
log() { printf '%s %s\n' "$(date -Is)" "$*" >>"$LOG"; }
alert() {
  log "ALERT $*"
  logger -p user.err -t yfe-community-monitor "$*" 2>/dev/null || true
}

SERVICE_OK=false
systemctl is-active --quiet yfe-web && SERVICE_OK=true

INSPECT_OK=false
INSPECT_OUT=$(node "$TOOL" inspect --data "$DATA" --json 2>&1)
if printf '%s' "$INSPECT_OUT" | grep -q '"ok": true'; then INSPECT_OK=true; fi

LATEST=""
if [ -d "$BACKUP_ROOT" ]; then
  LATEST=$(find "$BACKUP_ROOT" -maxdepth 1 -type d -name 'community-*' -printf '%T@ %p\n' 2>/dev/null | sort -nr | head -n1 | cut -d' ' -f2-)
fi
AGE_H=""
if [ -n "$LATEST" ]; then
  LATEST_TS=$(stat -c %Y "$LATEST" 2>/dev/null || echo 0)
  NOW_TS=$(date +%s)
  if [ "$LATEST_TS" -gt 0 ]; then AGE_H=$(( (NOW_TS - LATEST_TS) / 3600 )); fi
fi

DISK=$(df --output=pcent /opt/yfe | tail -n1 | tr -dc '0-9')
DISK=${DISK:-0}
RESULT=ok

if [ "$SERVICE_OK" != true ]; then alert "yfe-web 不是 active"; RESULT=alert; fi
if [ "$INSPECT_OK" != true ]; then alert "社区只读检查失败"; RESULT=alert; fi
if [ -z "$AGE_H" ]; then
  alert "未找到社区备份目录"; RESULT=alert
elif [ "$AGE_H" -ge "$CRIT_AGE_H" ]; then
  alert "最近社区备份已 ${AGE_H}h（严重阈值 ${CRIT_AGE_H}h）"; RESULT=alert
elif [ "$AGE_H" -ge "$WARN_AGE_H" ]; then
  alert "最近社区备份已 ${AGE_H}h（警告阈值 ${WARN_AGE_H}h）"; RESULT=alert
fi
if [ "$DISK" -ge "$CRIT_DISK" ]; then
  alert "数据盘使用率 ${DISK}%（严重阈值 ${CRIT_DISK}%）"; RESULT=alert
elif [ "$DISK" -ge "$WARN_DISK" ]; then
  alert "数据盘使用率 ${DISK}%（警告阈值 ${WARN_DISK}%）"; RESULT=alert
fi

cat >"$STATUS" <<EOF
{"at":"$(date -Is)","result":"$RESULT","serviceActive":$SERVICE_OK,"inspectOk":$INSPECT_OK,"latestBackup":"$LATEST","backupAgeHours":${AGE_H:-null},"diskPercent":$DISK}
EOF
log "CHECK result=$RESULT service=$SERVICE_OK inspect=$INSPECT_OK ageHours=${AGE_H:-unknown} disk=${DISK}%"
if [ "$RESULT" != ok ]; then exit 1; fi
exit 0
