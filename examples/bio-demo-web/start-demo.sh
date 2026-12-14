#!/usr/bin/env bash
#
# 演示服务启动器：固定 DXF / DWG 解析器配置后 `exec node server.ts`。
#
# 为什么需要它：演示服务可以在裸 `node server.ts` 下启动，但 DXF 导入依赖
# draft-rs 的 Node wasm 产物、DWG 导入依赖原生 `draft-sidecar`。开发机上这些
# 产物在**仓库同级**的 draft-rs 里（`bio/../draft-rs`），每次手写两条绝对路径
# 既容易写错、也容易在换 worktree 后失效。本脚本用自身位置推导默认值，只在
# 产物真的存在时才导出对应变量，缺产物时打印一行提示并继续启动（不阻断）。
#
# 环境变量（均可显式覆盖；默认值见下）：
#   PORT               监听端口，默认 5199
#   BIO_PROFILE        装配的 profile，默认 struct
#   DRAFT_MODULE       DXF 解析器（draft-rs 的 pkg/draft_io.js，Node 目标 wasm）
#                      默认 <本脚本>/../../../draft-rs/pkg/draft_io.js（仓库同级的 draft-rs）
#   BIO_DWG_SIDECAR    DWG 解析器（原生 draft-sidecar 可执行文件）
#                      默认 <本脚本>/../../../draft-rs/target/release/draft-sidecar
#
# 常驻方式由调用者决定（脚本前台 exec，不自己 setsid / nohup）：
#   setsid nohup ./start-demo.sh >/tmp/bio-demo.log 2>&1 &
#
# 用法：
#   ./start-demo.sh
#   PORT=5199 BIO_PROFILE=struct ./start-demo.sh
#   DRAFT_MODULE=/abs/path/draft_io.js BIO_DWG_SIDECAR=/abs/path/draft-sidecar ./start-demo.sh

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd -- "$SCRIPT_DIR/../.." && pwd)"

# draft-rs 的默认位置：与本仓库同级（开发布局）；也兼容把 draft-rs 克隆在
# 仓库内部（bio/draft-rs）的布局。用 `cd ... && pwd` 规范化路径，日志里不出现
# `../../..`（验收与排障都要能直接复制路径）。
DRAFT_RS_DIR_REPO_SIBLING="$SCRIPT_DIR/../../../draft-rs"
if [ -d "$DRAFT_RS_DIR_REPO_SIBLING" ]; then
  DRAFT_RS_DIR="$(cd -- "$DRAFT_RS_DIR_REPO_SIBLING" && pwd)"
else
  DRAFT_RS_DIR="$REPO_ROOT/draft-rs"
fi

PORT="${PORT:-5199}"
BIO_PROFILE="${BIO_PROFILE:-struct}"
export PORT BIO_PROFILE

# DXF：wasm 内核。显式给定的 DRAFT_MODULE 原样尊重（由服务端报错更准确）；
# 只对默认值做"存在才导出"，避免一个不存在的绝对路径把服务端的探测逻辑挡掉。
if [ -n "${DRAFT_MODULE:-}" ]; then
  export DRAFT_MODULE
  echo "[start-demo] DRAFT_MODULE=${DRAFT_MODULE}（显式指定）"
else
  DRAFT_MODULE_DEFAULT="$DRAFT_RS_DIR/pkg/draft_io.js"
  if [ -f "$DRAFT_MODULE_DEFAULT" ]; then
    export DRAFT_MODULE="$DRAFT_MODULE_DEFAULT"
    echo "[start-demo] DRAFT_MODULE=${DRAFT_MODULE}"
  else
    echo "[start-demo] 未找到 DXF 解析器：${DRAFT_MODULE_DEFAULT}（DXF 导入会返回 503；见 draft-rs/README.md 的构建命令）。" >&2
  fi
fi

# DWG：原生 sidecar。按要求**只有可执行文件存在才导出**；不存在就打印提示，
# 让服务按仓库布局自行探测（或继续以 503 拒绝 DWG），不阻断启动。
BIO_DWG_SIDECAR_DEFAULT="$DRAFT_RS_DIR/target/release/draft-sidecar"
BIO_DWG_SIDECAR="${BIO_DWG_SIDECAR:-$BIO_DWG_SIDECAR_DEFAULT}"
if [ -f "$BIO_DWG_SIDECAR" ]; then
  export BIO_DWG_SIDECAR
  echo "[start-demo] BIO_DWG_SIDECAR=${BIO_DWG_SIDECAR}"
else
  echo "[start-demo] 未找到 DWG sidecar：${BIO_DWG_SIDECAR}（DWG 导入会返回 503；见 draft-rs/README.md 的 build-sidecar 命令）。" >&2
fi

echo "[start-demo] profile=${BIO_PROFILE} 端口=${PORT}（前台运行；常驻请由调用者 setsid/nohup）"
cd "$SCRIPT_DIR"
exec node server.ts
