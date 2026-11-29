#!/usr/bin/env bash
# ============================================================
#  引识 Yinshi · 甲骨文服务器状态上报
#  每 5 分钟把磁盘 / 内存 / 负载 / 网卡流量 推给网站 API
#  纯出站请求，不需要开端口、不需要 SSL、不动防火墙
#
#  安装： bash report.sh --install --key <PUSH_KEY>
#  查看： bash report.sh --status
#  卸载： bash report.sh --uninstall
# ============================================================
set -u

DIR="${HOME}/.yinshi-report"
CONF="${DIR}/conf.sh"
STATE="${DIR}/state"
LOG="${DIR}/report.log"
API_DEFAULT="https://api.myinshi.com"

mkdir -p "$DIR" 2>/dev/null || true

log() { printf '%s  %s\n' "$(date '+%F %T')" "$*" >>"$LOG" 2>/dev/null; }

rot() {
  [ -f "$LOG" ] || return 0
  [ "$(wc -c <"$LOG" 2>/dev/null || echo 0)" -gt 200000 ] && tail -c 60000 "$LOG" >"$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
}

# ---------- 采集 ----------
num() { case "${1:-}" in ''|*[!0-9]*) echo 0 ;; *) echo "$1" ;; esac; }

collect() {
  local dt du df mt mu l1 up nin nout
  read -r dt du df <<<"$(df -B1 --output=size,used,avail / 2>/dev/null | tail -n1 | awk '{print $1, $2, $3}')"
  case "${dt:-}" in ''|*[!0-9]*) read -r dt du df <<<"$(df -P -B1 / 2>/dev/null | awk 'END{print $2, $3, $4}')" ;; esac
  read -r mt mu <<<"$(free -b 2>/dev/null | awk '/^Mem:/{print $2, $3}')"

  dt=$(num "$dt"); du=$(num "$du"); df=$(num "$df")
  mt=$(num "$mt"); mu=$(num "$mu")

  l1="$(awk '{print $1}' /proc/loadavg 2>/dev/null || echo 0)"
  case "$l1" in ''|*[!0-9.]*) l1=0 ;; esac

  up="$(awk '{printf "%d", $1}' /proc/uptime 2>/dev/null || echo 0)"
  up=$(num "$up")

  read -r nin nout <<<"$(awk 'NR>2{line=$0;sub(/^[ \t]+/,"",line);if(line ~ /^lo:/)next;sub(/^[^:]+:/,"",line);split(line,f," ");rx+=f[1];tx+=f[9]}END{printf "%d %d\n",rx,tx}' /proc/net/dev 2>/dev/null)"
  nin=$(num "$nin"); nout=$(num "$nout")

  local month sm shr shx inM outM
  month="$(date +%Y-%m)"
  sm=""; shr=0; shx=0
  [ -f "$STATE" ] && read -r sm shr shx <"$STATE" 2>/dev/null
  shr=$(num "$shr"); shx=$(num "$shx")
  if [ "$sm" != "$month" ] || [ "$shr" -gt "$nin" ] || [ "$shx" -gt "$nout" ]; then
    sm="$month"; shr="$nin"; shx="$nout"
  fi
  printf '%s %s %s\n' "$sm" "$shr" "$shx" >"$STATE" 2>/dev/null

  inM=$((nin - shr));  [ "$inM" -lt 0 ] && inM=0
  outM=$((nout - shx)); [ "$outM" -lt 0 ] && outM=0

  printf '{"host":"%s","diskTotal":%s,"diskUsed":%s,"diskFree":%s,"memTotal":%s,"memUsed":%s,"load1":%s,"uptime":%s,"netIn":%s,"netOut":%s,"netInMonth":%s,"netOutMonth":%s,"month":"%s"}' \
    "$(hostname 2>/dev/null | cut -c1-40)" "$dt" "$du" "$df" "$mt" "$mu" "$l1" "$up" "$nin" "$nout" "$inM" "$outM" "$month"
}

# ---------- 推送 ----------
push_once() {
  [ -f "$CONF" ] || { echo "未安装：请先运行 --install --key <PUSH_KEY>"; exit 1; }
  # shellcheck disable=SC1090
  . "$CONF"
  : "${API:=$API_DEFAULT}"; : "${KEY:=}"
  [ -z "$KEY" ] && { echo "缺少 KEY"; exit 1; }

  local payload resp code
  payload="$(collect)"
  resp="$(curl -sS -m 20 -X POST "${API%/}/api/server/push" \
    -H 'Content-Type: application/json' \
    -H "X-Push-Key: ${KEY}" \
    --data "$payload" -w '\n%{http_code}' 2>&1)"
  code="$(printf '%s' "$resp" | tail -n1)"
  if [ "$code" = "200" ]; then
    log "OK $(printf '%s' "$payload" | cut -c1-160)"
  else
    log "FAIL http=$code $(printf '%s' "$resp" | head -n1 | cut -c1-160)"
  fi
  echo "$resp" | head -n1
}

# ---------- 安装 ----------
cmd_install() {
  local key="" api="$API_DEFAULT"
  while [ $# -gt 0 ]; do
    case "$1" in
      --key) key="${2:-}"; shift 2 ;;
      --api) api="${2:-}"; shift 2 ;;
      *) shift ;;
    esac
  done
  if [ -z "$key" ]; then
    echo "用法： bash report.sh --install --key <PUSH_KEY>"
    exit 1
  fi

  # 把自己复制到固定位置，避免 /tmp 被清理
  if [ "$(readlink -f "$0" 2>/dev/null || echo "$0")" != "$(readlink -f "$DIR/report.sh" 2>/dev/null || echo "$DIR/report.sh")" ]; then
    cp "$0" "$DIR/report.sh" 2>/dev/null && chmod +x "$DIR/report.sh" 2>/dev/null
  fi

  printf 'API=%q\nKEY=%q\n' "$api" "$key" >"$CONF"
  chmod 600 "$CONF" 2>/dev/null
  : >"$STATE" 2>/dev/null

  if command -v crontab >/dev/null 2>&1; then
    local line
    line="*/5 * * * * /bin/bash \"$DIR/report.sh\" --once >/dev/null 2>&1"
    ( crontab -l 2>/dev/null | grep -v 'yinshi-report/report.sh'; echo "$line" ) | crontab - 2>/dev/null \
      && echo "· 已加入定时任务（每 5 分钟）" \
      || echo "! 定时任务写入失败，请手动执行： crontab -e"
  else
    echo "! 没有 crontab，可用 systemd 或手动定时运行： bash $DIR/report.sh --once"
  fi

  echo "· 立即上报一次测试…"
  push_once || true
  echo ""
  echo "安装完成。日志： $LOG"
  echo "查看状态： bash $DIR/report.sh --status"
}

cmd_status() {
  echo "配置文件： $CONF"
  [ -f "$CONF" ] && sed 's/^KEY=.*/KEY=******/' "$CONF" || echo "（未安装）"
  echo "定时任务："
  crontab -l 2>/dev/null | grep 'yinshi-report/report.sh' || echo "（无）"
  echo "最近日志："
  tail -n 5 "$LOG" 2>/dev/null || echo "（暂无）"
}

cmd_uninstall() {
  crontab -l 2>/dev/null | grep -v 'yinshi-report/report.sh' | crontab - 2>/dev/null || true
  echo "· 已移除定时任务"
  rm -rf "$DIR"
  echo "· 已删除 $DIR"
}

# ---------- 入口 ----------
case "${1:---once}" in
  --install) shift; cmd_install "$@" ;;
  --status) cmd_status ;;
  --uninstall) cmd_uninstall ;;
  --once|"") rot; push_once ;;
  *) echo "用法： bash report.sh [--install --key KEY | --once | --status | --uninstall]" ;;
esac
