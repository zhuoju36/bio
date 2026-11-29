#!/usr/bin/env bash
# 清理演示/验收留下的孤儿 server.ts（不监听任何端口、非 5199/3080）。
# 用法：scripts/cleanup-stale-demo-servers.sh [--dry-run]
set -u
dry=0
[ "${1:-}" = "--dry-run" ] && dry=1
listeners="$(ss -ltnp 2>/dev/null | sed -n 's/.*pid=\([0-9][0-9]*\).*/\1/p' | sort -u)"
killed=0
for pid in $(pgrep -f 'server\.ts' || true); do
  [ "$pid" = "$$" ] && continue
  if printf '%s\n' "$listeners" | grep -qx "$pid"; then continue; fi
  comm="$(cat "/proc/$pid/comm" 2>/dev/null || true)"
  case "$comm" in node|nodejs|MainThread) ;; *) continue ;; esac
  cmd="$(tr '\0' ' ' < "/proc/$pid/cmdline" 2>/dev/null || true)"
  case "$cmd" in *server.ts*) ;; *) continue ;; esac
  if [ "$dry" = 1 ]; then echo "would kill $pid $cmd"; else kill "$pid" 2>/dev/null && killed=$((killed+1)); fi
done
[ "$dry" = 1 ] || echo "cleaned=${killed}"
