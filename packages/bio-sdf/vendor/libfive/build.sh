#!/usr/bin/env bash
# 顺序构建（单线程 emcc，全量约 15 分钟）。参数与 build-parallel.sh 相同。
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec "$HERE/build-parallel.sh" "${1:--O2}" 1
