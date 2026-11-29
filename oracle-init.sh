#!/usr/bin/env bash
# 引识 Yinshi · 甲骨文服务器初始化（网页托管 + 额度上报）
set -u
ROOT=/www/wwwroot/myinshi.com
REPO=https://raw.githubusercontent.com/Yinshi2333/myinshi/main

echo "===== 1/3 放行系统防火墙 80 / 443 ====="
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q "Status: active"; then
  ufw allow 80/tcp  >/dev/null 2>&1 && echo "  ufw: 80 已放行"
  ufw allow 443/tcp >/dev/null 2>&1 && echo "  ufw: 443 已放行"
fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-service=http  >/dev/null 2>&1
  firewall-cmd --permanent --add-service=https >/dev/null 2>&1
  firewall-cmd --reload >/dev/null 2>&1 && echo "  firewalld: 80/443 已放行"
fi
iptables -I INPUT -p tcp --dport 80  -j ACCEPT 2>/dev/null && echo "  iptables: 80 已放行"
iptables -I INPUT -p tcp --dport 443 -j ACCEPT 2>/dev/null && echo "  iptables: 443 已放行"
command -v netfilter-persistent >/dev/null 2>&1 && netfilter-persistent save >/dev/null 2>&1
[ -f /etc/sysconfig/iptables ] && { command -v service >/dev/null 2>&1 && service iptables save >/dev/null 2>&1; }

echo "===== 2/3 下载网页文件 ====="
mkdir -p "$ROOT"
cd "$ROOT" || exit 1
n=0
for f in index.html styles.css app.js; do
  if curl -fsSL --retry 3 --retry-delay 2 "$REPO/$f" -o "$f"; then
    printf "  %-12s %8s 字节\n" "$f" "$(wc -c <"$f")"
    n=$((n+1))
  else
    echo "  !! $f 下载失败"
  fi
done
chmod 644 index.html styles.css app.js 2>/dev/null
[ "$n" -eq 3 ] && echo "  三个文件就绪：$ROOT" || echo "  !! 文件不全，请重跑"
chown -R www:www "$ROOT" 2>/dev/null || chown -R nginx:nginx "$ROOT" 2>/dev/null

echo "===== 3/3 安装额度上报（每 5 分钟） ====="
curl -fsSL --retry 3 "$REPO/report.sh" -o /tmp/report.sh || echo "  !! 上报脚本下载失败"
if [ -s /tmp/report.sh ]; then
  bash /tmp/report.sh --install --key "${PUSH_KEY:?PUSH_KEY 未设置，请先 export}" >/dev/null 2>&1
  bash /tmp/report.sh --once >/dev/null 2>&1
  bash /tmp/report.sh --status 2>/dev/null | head -6
fi

echo
echo "===== 完成 ====="
ls -l "$ROOT"
echo
echo "下一步：宝塔 → 网站 → 找到 myinshi.com → 设置 → SSL → Let's Encrypt → 申请 → 开启强制 HTTPS"
