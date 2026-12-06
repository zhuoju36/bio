#!/usr/bin/env bash
# 一键对拍：构建 geom-fuzz → 生成固定种子数据 → 3dm-sidecar 抽 NDJSON →
# 跑 geom-rs 对拍器 → 写出 geom-rs/docs/openurbs-validation.md。
#
# 前置：
#   - `bio/tools/3dm-sidecar/build/cmake/3dm-sidecar` 已构建（否则先跑
#     `tools/3dm-sidecar/build.sh`，并把 binary 路径给 BIO_3DM_SIDECAR）；
#   - `geom-rs` 与 `bio` 在同一个父目录下（否则用 GEOM_RS_DIR 指过去）；
#   - cargo 可用（默认找 PATH，其次 ~/.cargo/bin/cargo）。
#
# 用法：
#   tools/geom-fuzz/run.sh
#   SEED=12345 tools/geom-fuzz/run.sh
#   OUT=/tmp/fuzz-out GEOM_RS_DIR=/path/to/geom-rs tools/geom-fuzz/run.sh
#
# 产物（默认 tools/geom-fuzz/out/，已在 .gitignore 里）：
#   curves.3dm / surfaces.3dm / breps.3dm
#   expected-metrics.json   每条记录的 id/类型/几何/参考指标
#   curves.ndjson / surfaces.ndjson / breps.ndjson（sidecar 输出）
#   report.json             机器可读对拍结果
#   *.sidecar.log           sidecar 的 stderr（warnings）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT="${OUT:-${SCRIPT_DIR}/out}"
SEED="${SEED:-20261206}"
SIDECAR="${BIO_3DM_SIDECAR:-${SCRIPT_DIR}/../3dm-sidecar/build/cmake/3dm-sidecar}"
GEOM_RS_DIR="${GEOM_RS_DIR:-${SCRIPT_DIR}/../../../geom-rs}"
DOC="${DOC:-${GEOM_RS_DIR}/docs/openurbs-validation.md}"
CARGO="${CARGO:-$(command -v cargo 2>/dev/null || echo "${HOME}/.cargo/bin/cargo")}"

if [[ ! -x "${SIDECAR}" ]]; then
  echo "找不到 3dm-sidecar：${SIDECAR}" >&2
  echo "先构建：tools/3dm-sidecar/build.sh；或用 BIO_3DM_SIDECAR=/path/to/3dm-sidecar 指定。" >&2
  exit 1
fi
if [[ ! -x "${CARGO}" ]]; then
  echo "找不到 cargo：${CARGO}" >&2
  exit 1
fi
if [[ ! -d "${GEOM_RS_DIR}/crates/geom-core" ]]; then
  echo "GEOM_RS_DIR 不像 geom-rs 仓库：${GEOM_RS_DIR}" >&2
  exit 1
fi

mkdir -p "${OUT}"

echo "==> 1/4 构建 geom-fuzz"
"${SCRIPT_DIR}/build.sh"

echo "==> 2/4 生成数据集（seed=${SEED}）"
"${SCRIPT_DIR}/build/geom-fuzz" --out "${OUT}" --seed "${SEED}"

echo "==> 3/4 3dm-sidecar 抽 NDJSON"
"${SIDECAR}" "${OUT}/curves.3dm" > "${OUT}/curves.ndjson" 2> "${OUT}/curves.sidecar.log"
"${SIDECAR}" "${OUT}/surfaces.3dm" --breps-topology \
  > "${OUT}/surfaces.ndjson" 2> "${OUT}/surfaces.sidecar.log"
"${SIDECAR}" "${OUT}/breps.3dm" --breps-topology \
  > "${OUT}/breps.ndjson" 2> "${OUT}/breps.sidecar.log"
echo "    curves.ndjson   $(wc -l < "${OUT}/curves.ndjson") 行"
echo "    surfaces.ndjson $(wc -l < "${OUT}/surfaces.ndjson") 行"
echo "    breps.ndjson    $(wc -l < "${OUT}/breps.ndjson") 行"

echo "==> 4/4 geom-rs 对拍"
if ! ( cd "${GEOM_RS_DIR}" && "${CARGO}" run --release -p opennurbs-validate -- \
    --data "${OUT}" --report "${OUT}/report.json" --doc "${DOC}" ); then
  echo "对拍失败（见上方输出）。如果只是当前工作树有其他改动导致编译失败，" >&2
  echo "可以先用 git worktree 的干净 HEAD 跑对拍器，见 README。" >&2
  exit 1
fi

echo ""
echo "==> 完成"
echo "    数据：${OUT}"
echo "    机器可读报告：${OUT}/report.json"
echo "    对拍报告：${DOC}"
