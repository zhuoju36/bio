#!/usr/bin/env bash
# 构建 geom-fuzz（C++ / OpenNURBS）。
#
# 与 `bio/tools/3dm-sidecar/build.sh` 同口径：OpenNURBS 是第三方源码，不入库；
# 优先复用 `3dm-sidecar/build/third_party/opennurbs`（已是固定 tag），也可以：
#   - `OPENNURBS_DIR=/path/to/opennurbs tools/geom-fuzz/build.sh`
#   - 或直接跑 CMake 让 FetchContent 从 GitHub 拉固定 tag（需要网络）。
#
# 用法：
#   tools/geom-fuzz/build.sh            # 默认 Release，16 并发
#   tools/geom-fuzz/build.sh --clean    # 先删 build/ 再重建
#   JOBS=8 tools/geom-fuzz/build.sh
#
# 产物：tools/geom-fuzz/build/geom-fuzz

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${BUILD_DIR:-${SCRIPT_DIR}/build}"
OPENNURBS_DIR="${OPENNURBS_DIR:-${SCRIPT_DIR}/../3dm-sidecar/build/third_party/opennurbs}"
JOBS="${JOBS:-$( (command -v nproc >/dev/null 2>&1 && nproc) || echo 4 )}"

CLEAN=0
for arg in "$@"; do
  case "$arg" in
    --clean) CLEAN=1 ;;
    -h|--help)
      sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *)
      echo "未知参数：$arg（支持 --clean / --help）" >&2
      exit 2
      ;;
  esac
done

if [[ "$CLEAN" == "1" ]]; then
  echo "==> --clean：删除 ${BUILD_DIR}"
  rm -rf "${BUILD_DIR}"
fi

require_tool() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "构建失败：找不到 $1。" >&2
    echo "需要 cmake(>=3.16) 与 C++17 编译器（g++/clang++）。Ubuntu：" >&2
    echo "  sudo apt install build-essential cmake" >&2
    exit 1
  fi
}
require_tool cmake
if command -v g++ >/dev/null 2>&1; then :; elif command -v clang++ >/dev/null 2>&1; then :; else
  echo "构建失败：找不到 C++ 编译器（g++ 或 clang++）。" >&2
  exit 1
fi

CMAKE_ARGS=(-S "${SCRIPT_DIR}" -B "${BUILD_DIR}" -DCMAKE_BUILD_TYPE=Release)
if [[ -f "${OPENNURBS_DIR}/opennurbs.h" ]]; then
  echo "==> 复用 OpenNURBS 源码：${OPENNURBS_DIR}"
  CMAKE_ARGS+=("-DBIO_GEOM_FUZZ_OPENNURBS_SOURCE_DIR=${OPENNURBS_DIR}")
else
  echo "==> 本地没有 OpenNURBS（${OPENNURBS_DIR}），交给 CMake FetchContent"
  echo "    想离线构建：先跑 tools/3dm-sidecar/build.sh，或指定 OPENNURBS_DIR=..."
fi

echo "==> CMake 配置：${BUILD_DIR}"
if ! cmake "${CMAKE_ARGS[@]}"; then
  echo "构建失败：CMake 配置阶段失败（见上方错误）。" >&2
  exit 1
fi

echo "==> 编译（-j ${JOBS}）"
if ! cmake --build "${BUILD_DIR}" --target geom-fuzz -j "${JOBS}"; then
  echo "构建失败：编译/链接阶段失败（见上方错误）。" >&2
  exit 1
fi

BINARY="${BUILD_DIR}/geom-fuzz"
if [[ ! -x "${BINARY}" ]]; then
  echo "构建失败：没有产出可执行文件 ${BINARY}。" >&2
  exit 1
fi

echo ""
echo "==> 构建成功：${BINARY}"
echo "    一键对拍：tools/geom-fuzz/run.sh"
