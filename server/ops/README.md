# 生产运维配置

这里存放网页版生产环境的可复现配置。目标是让服务器上的 cron、systemd drop-in、
fail2ban、logrotate 与备份脚本都能从仓库找回，而不是只存在于某台机器的 `/etc` 下。

## 文件映射

| 仓库文件 | 生产位置 |
| --- | --- |
| `server/yfe-web.service` | `/etc/systemd/system/yfe-web.service` |
| `server/ops/systemd/10-hardening.conf` | `/etc/systemd/system/yfe-web.service.d/10-hardening.conf` |
| `server/ops/systemd/community-anon-key.conf` | `/etc/systemd/system/yfe-web.service.d/community-anon-key.conf` |
| `server/ops/cron/yfe-boot` | `/etc/cron.d/yfe-boot` |
| `server/ops/cron/yfe-restic` | `/etc/cron.d/yfe-restic` |
| `server/ops/cron/yfe-community-backup` | `/etc/cron.d/yfe-community-backup` |
| `server/ops/root-crontab.example` | root crontab（`crontab` 命令安装，不是 `/etc/cron.d`） |
| `server/ops/fail2ban/yfe.local` | `/etc/fail2ban/jail.d/yfe.local` |
| `server/ops/logrotate/yfe` | `/etc/logrotate.d/yfe` |
| `server/scripts/restic-daily.sh` | `/opt/yfe/scripts/restic-daily.sh` |
| `server/scripts/community-backup-daily.sh` | `/opt/yfe/scripts/community-backup-daily.sh` |
| `server/scripts/community-monitor.sh` | `/opt/yfe/scripts/community-monitor.sh` |
| `server/scripts/healthcheck.sh` | `/opt/yfe/scripts/healthcheck.sh`（root crontab 调用） |
| `server/scripts/diskcheck.sh` | `/opt/yfe/scripts/diskcheck.sh`（root crontab 调用） |
| `server/scripts/statssummary.sh` | `/opt/yfe/scripts/statssummary.sh`（root crontab 调用） |
| `server/ops/env.example` | 环境变量模板（按实际部署方式引入） |

`fail2ban/yfe.local` 与生产值有一处刻意差异：管理员固定 IP 被移除，安装时按需在本机填写，
不要提交到仓库。restic 密码只放在服务器的 `/root/.yfe-restic.pass`，仓库不保存。

## 安装配置

在服务器上以 root 执行（仓库已同步到 `/opt/yfe` 或临时目录时）：

```bash
mkdir -p /etc/systemd/system/yfe-web.service.d
install -m 0644 server/ops/systemd/*.conf /etc/systemd/system/yfe-web.service.d/
install -m 0644 server/ops/cron/yfe-* /etc/cron.d/
install -m 0644 server/ops/fail2ban/yfe.local /etc/fail2ban/jail.d/yfe.local
install -m 0644 server/ops/logrotate/yfe /etc/logrotate.d/yfe
install -m 0755 server/scripts/restic-daily.sh /opt/yfe/scripts/restic-daily.sh
install -m 0755 server/scripts/community-backup-daily.sh /opt/yfe/scripts/community-backup-daily.sh
install -m 0755 server/scripts/community-monitor.sh /opt/yfe/scripts/community-monitor.sh
install -m 0755 server/scripts/healthcheck.sh /opt/yfe/scripts/healthcheck.sh
install -m 0755 server/scripts/diskcheck.sh /opt/yfe/scripts/diskcheck.sh
install -m 0755 server/scripts/statssummary.sh /opt/yfe/scripts/statssummary.sh
systemctl daemon-reload
systemctl restart yfe-web
fail2ban-client reload
# root crontab 需要单独核对后安装：
#   crontab server/ops/root-crontab.example
```

`bash server/deploy.sh` 只同步代码和 `server/scripts/deploy.sh`，不会自动安装
`/etc/systemd/system`、`/etc/cron.d`、fail2ban 或 logrotate 配置；这些按上表手工安装。

安装前先确认 `/opt/yfe` 下数据目录、日志目录、备份目录与 `/root/.yfe-restic.pass` 已存在。
脚本以 root 运行，数据文件属主应为 `yfe:yfe`；用 root 手工跑管理命令后要 `chown` 回来。

## 部署检查清单

1. `bash server/deploy.sh` 完成构建、上传、原子替换和健康检查。
2. `systemctl status yfe-web` 为 active；`journalctl -u yfe-web -n 50` 无启动错误。
3. `curl -fsS http://127.0.0.1:8082/api/ping` 有响应。
4. `curl -I https://youth-fantasy-engine.online` 返回 200/301/302，CSP、robots、security.txt 仍在线。
5. `ls -l /etc/cron.d/yfe-*` 与 `crontab -l` 中的任务存在且时间正确。
6. 备份完成后检查 `/opt/yfe/logs/restic.log` 与 `restic snapshots`。

## 备份与恢复演练

```bash
export RESTIC_REPOSITORY=/opt/yfe/backups/restic
export RESTIC_PASSWORD_FILE=/root/.yfe-restic.pass
restic snapshots
restic check
restic restore latest --target /tmp/yfe-restore-check --include /opt/yfe/data/users.json
```

恢复演练至少核对 `users.json`、一个账号的 `index.json` 与一个对象文件的校验和；
确认无误后再清理临时恢复目录。异地备份与外部告警目前未启用，不要把它们当作已有能力。
