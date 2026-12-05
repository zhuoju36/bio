#!/usr/bin/env bash
# 构建原生 3dm sidecar（C++ / OpenNURBS）。
#
# 为什么要有这个脚本：OpenNURBS 是第三方源码，**不入库**（.gitignore 忽略
# build/），CMake 的 FetchContent 在每次换构建目录时都要重新下载 200+ MB。
# 这里先把固定 tag 的源码 shallow clone 到 build/third_party/opennurbs，再把
# 路径传给 CMake；换编译参数只重编、不重下。
#
# 网络不可达时**明确失败**（exit 1），不会留下半成品或伪造“已构建”。此时可以：
#   - 自备 opennurbs 源码，然后：
#       cmake -S tools/3dm-sidecar -B /tmp/bio-3dm-build \
#         -DBIO_3DM_OPENNURBS_SOURCE_DIR=/path/to/opennurbs
#   - 或继续用 Python 回退（Node 客户端在找不到二进制时会自动回退）。
#
# 用法：
#   tools/3dm-sidecar/build.sh            # 默认 Release，16 并发
#   tools/3dm-sidecar/build.sh --clean    # 先删 build/ 再重建（含第三方源码）
#   JOBS=8 tools/3dm-sidecar/build.sh
#
# 产物：tools/3dm-sidecar/build/cmake/3dm-sidecar
#       （Node 客户端按 build/cmake → build → build/bin 的顺序探测）

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUILD_DIR="${BUILD_DIR:-${SCRIPT_DIR}/build}"
OPENNURBS_TAG="${OPENNURBS_TAG:-v8.35.26251.13001}"
OPENNURBS_DIR="${OPENNURBS_DIR:-${BUILD_DIR}/third_party/opennurbs}"
CMAKE_BUILD_DIR="${BUILD_DIR}/cmake"
JOBS="${JOBS:-$( (command -v nproc >/dev/null 2>&1 && nproc) || echo 4 )}"

CLEAN=0
for arg in "$@"; do
  case "$arg" in
    --clean) CLEAN=1 ;;
    -h|--help)
      sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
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
    echo "需要 cmake(>=3.16)、git 与 C++17 编译器（g++/clang++）。Ubuntu：" >&2
    echo "  sudo apt install build-essential cmake git" >&2
    exit 1
  fi
}
require_tool cmake
require_tool git
if command -v g++ >/dev/null 2>&1; then :; elif command -v clang++ >/dev/null 2>&1; then :; else
  echo "构建失败：找不到 C++ 编译器（g++ 或 clang++）。" >&2
  exit 1
fi

mkdir -p "${BUILD_DIR}/third_party"

if [[ ! -f "${OPENNURBS_DIR}/opennurbs.h" ]]; then
  echo "==> 获取 openNURBS ${OPENNURBS_TAG}（shallow clone，不入库）"
  echo "    目标：${OPENNURBS_DIR}"
  rm -rf "${OPENNURBS_DIR}"
  if ! git clone --depth 1 --branch "${OPENNURBS_TAG}" \
      https://github.com/mcneel/opennurbs.git "${OPENNURBS_DIR}"; then
    echo "" >&2
    echo "构建失败：无法从 GitHub 获取 openNURBS ${OPENNURBS_TAG}。" >&2
    echo "  仓库：https://github.com/mcneel/opennurbs.git" >&2
    echo "  已尝试目录：${OPENNURBS_DIR}（失败后已清空，不留半成品）" >&2
    echo "  ？检查网络/代理/GitHub 可达性（cd /tmp && git ls-remote https://github.com/mcneel/opennurbs）。" >&2
    echo "  ？或自备源码后用 -DBIO_3DM_OPENNURBS_SOURCE_DIR 指向它；" >&2
    echo "  ？暂不构建也可以：Node 客户端会回退 Python rhino3dm（stats.backend=python）。" >&2
    exit 1
  fi
else
  echo "==> 复用已有 openNURBS 源码：${OPENNURBS_DIR}"
fi

if [[ ! -f "${OPENNURBS_DIR}/CMakeLists.txt" ]]; then
  echo "构建失败：${OPENNURBS_DIR} 不像 opennurbs 仓库（缺 CMakeLists.txt）。" >&2
  echo "用 --clean 重来，或删除该目录后重跑。" >&2
  exit 1
fi

echo "==> CMake 配置：${CMAKE_BUILD_DIR}"
if ! cmake -S "${SCRIPT_DIR}" -B "${CMAKE_BUILD_DIR}" \
    -DCMAKE_BUILD_TYPE=Release \
    -DBIO_3DM_OPENNURBS_TAG="${OPENNURBS_TAG}" \
    -DBIO_3DM_OPENNURBS_SOURCE_DIR="${OPENNURBS_DIR}"; then
  echo "构建失败：CMake 配置阶段失败（见上方错误）。" >&2
  exit 1
fi

echo "==> 编译（-j ${JOBS}）"
if ! cmake --build "${CMAKE_BUILD_DIR}" --target 3dm-sidecar -j "${JOBS}"; then
  echo "构建失败：编译/链接阶段失败（见上方错误）。" >&2
  exit 1
fi

BINARY="${CMAKE_BUILD_DIR}/3dm-sidecar"
if [[ ! -x "${BINARY}" ]]; then
  echo "构建失败：没有产出可执行文件 ${BINARY}。" >&2
  exit 1
fi

echo ""
echo "==> 构建成功：${BINARY}"
echo "    直接运行：\"${BINARY}\" \"/path/to/model.3dm\" > model.ndjson"
echo "    Node 客户端：export BIO_3DM_NATIVE_BIN=\"${BINARY}\""
echo "    （不设置也可以：仓库内构建会按 tools/3dm-sidecar/build/cmake 自动发现）"
