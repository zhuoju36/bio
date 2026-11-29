#!/usr/bin/env bash
#
# 构建 bio-occt-sidecar（K2）。
#
# 前置：build-occt-minimal.sh 已完成，OCCT 的 OpenCASCADEConfig.cmake 可被
# find_package 找到。产物默认在 /tmp，不写进仓库。
#
# 用法：
#   native/occt-sidecar/scripts/build-sidecar.sh
#   native/occt-sidecar/scripts/build-sidecar.sh --occt-dir /opt/occt --prefix /opt/bio-occt
#   BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar/bin/bio-occt-sidecar \
#     node --test packages/bio-occt-native/src/native.integration.test.ts

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
OCCT_DIR="/tmp/occt/install"
BUILD_DIR="/tmp/bio-occt-sidecar-build"
PREFIX="/tmp/bio-occt-sidecar"
JOBS="$(nproc 2>/dev/null || echo 4)"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --occt-dir) OCCT_DIR="$2"; shift 2 ;;
    --build-dir) BUILD_DIR="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --jobs) JOBS="$2"; shift 2 ;;
    -h|--help) sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

CONFIG="${OCCT_DIR}/lib/cmake/opencascade/OpenCASCADEConfig.cmake"
if [[ ! -f "${CONFIG}" ]]; then
  echo "[sidecar] 找不到 ${CONFIG}" >&2
  echo "[sidecar] 请先运行 scripts/build-occt-minimal.sh，或用 --occt-dir 指向已安装的 OCCT。" >&2
  exit 1
fi

echo "[sidecar] 配置（OCCT ${OCCT_DIR}）"
cmake -S "${SOURCE_DIR}" -B "${BUILD_DIR}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DOpenCASCADE_DIR="${OCCT_DIR}/lib/cmake/opencascade" \
  -DCMAKE_INSTALL_PREFIX="${PREFIX}" \
  -DCMAKE_BUILD_RPATH="${OCCT_DIR}/lib" \
  > "${BUILD_DIR}.configure.log" 2>&1

echo "[sidecar] 编译（-j${JOBS}）"
cmake --build "${BUILD_DIR}" -j"${JOBS}"

echo "[sidecar] 安装到 ${PREFIX}"
cmake --install "${BUILD_DIR}" > "${BUILD_DIR}.install.log" 2>&1

BIN="${PREFIX}/bin/bio-occt-sidecar"
if [[ ! -x "${BIN}" ]]; then
  echo "[sidecar] 安装后找不到可执行文件 ${BIN}" >&2
  exit 1
fi
echo "[sidecar] 完成：$(ls -lh "${BIN}" | awk '{print $5}')  ${BIN}"
echo
echo "运行真机测试："
echo "  BIO_OCCT_NATIVE_BIN=${BIN} node --test packages/bio-occt-native/src/native.integration.test.ts"
echo "启用原生后端（K2 只到探测/最小几何，完整 SolidKernel 在 K3）："
echo "  BIO_GEOMETRY_RUNTIME=native BIO_OCCT_NATIVE_BIN=${BIN} pnpm run demo:web"
