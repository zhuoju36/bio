#!/usr/bin/env bash
#
# 在 /tmp 构建**最小 OCCT**（K2 sidecar 用），不安装到系统、不提交产物。
#
# 只构建 Foundation / ModelingData / ModelingAlgorithms（含 TKFillet、TKMesh、
# TKBO）。关掉 DataExchange（STEP/IGES）、Visualization、Draw、OCAF：K2 的
# 最小几何不需要它们，能显著缩短构建时间与安装体积。
#
# 实测（16 核 / 31 GB，OCCT 7.9.1，Release 共享库）：
#   下载 47 MB / 34 s；配置 4 s；编译 9 min 28 s；安装 66 MB。
#   构建目录 242 MB，源码 299 MB。
#
# 用法：
#   native/occt-sidecar/scripts/build-occt-minimal.sh
#   native/occt-sidecar/scripts/build-occt-minimal.sh --work /tmp/occt --prefix /tmp/occt/install
#
# 环境变量：无（全部走参数，便于 Dockerfile 复现）。

set -euo pipefail

VERSION="7.9.1"
WORK="/tmp/occt"
PREFIX="${WORK}/install"
JOBS="$(nproc 2>/dev/null || echo 4)"
SOURCE_URL=""
SHA256="de442298cd8860f5580b01007f67f0ecd0b8900cfa4da467fa3c823c2d1a45df"

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) VERSION="$2"; shift 2 ;;
    --work) WORK="$2"; shift 2 ;;
    --prefix) PREFIX="$2"; shift 2 ;;
    --jobs) JOBS="$2"; shift 2 ;;
    --source-url) SOURCE_URL="$2"; shift 2 ;;
    --sha256) SHA256="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage >&2; exit 2 ;;
  esac
done

TAG="V${VERSION//./_}"
TARBALL="${WORK}/occt-${VERSION}.tar.gz"
SOURCE_DIR="${WORK}/OCCT-${VERSION//./_}"
BUILD_DIR="${WORK}/build"
LOG_DIR="${WORK}/logs"
if [[ -z "${SOURCE_URL}" ]]; then
  SOURCE_URL="https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/refs/tags/${TAG}"
fi

mkdir -p "${WORK}" "${LOG_DIR}"

if [[ ! -f "${SOURCE_DIR}/CMakeLists.txt" ]]; then
  if [[ ! -f "${TARBALL}" ]]; then
    echo "[occt] 下载 ${SOURCE_URL}"
    curl -fL --retry 3 --connect-timeout 20 -o "${TARBALL}" "${SOURCE_URL}"
  fi
  if [[ -n "${SHA256}" ]]; then
    actual="$(sha256sum "${TARBALL}" | awk '{print $1}')"
    if [[ "${actual}" != "${SHA256}" ]]; then
      echo "[occt] 校验失败：sha256=${actual}，期望 ${SHA256}" >&2
      echo "[occt] 如确实要使用其它版本/镜像，传 --sha256 '' 跳过校验。" >&2
      exit 1
    fi
  fi
  echo "[occt] 解压 ${TARBALL}"
  tar -xzf "${TARBALL}" -C "${WORK}"
fi

echo "[occt] 配置（源码 ${SOURCE_DIR}，构建 ${BUILD_DIR}）"
cmake -S "${SOURCE_DIR}" -B "${BUILD_DIR}" \
  -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_LIBRARY_TYPE=Shared \
  -DCMAKE_INSTALL_PREFIX="${PREFIX}" \
  -DBUILD_MODULE_Visualization=OFF \
  -DBUILD_MODULE_ApplicationFramework=OFF \
  -DBUILD_MODULE_DataExchange=OFF \
  -DBUILD_MODULE_Draw=OFF \
  -DBUILD_MODULE_DETools=OFF \
  -DUSE_TK=OFF \
  -DUSE_FREETYPE=OFF \
  -DUSE_TBB=OFF \
  -DUSE_XLIB=OFF \
  -DUSE_OPENGL=OFF \
  -DUSE_OPENVR=OFF \
  -DUSE_FFMPEG=OFF \
  -DUSE_FREEIMAGE=OFF \
  -DUSE_RAPIDJSON=OFF \
  > "${LOG_DIR}/configure.log" 2>&1

started="$(date +%s)"
echo "[occt] 编译（-j${JOBS}，日志 ${LOG_DIR}/build.log）"
cmake --build "${BUILD_DIR}" -j"${JOBS}" > "${LOG_DIR}/build.log" 2>&1
finished="$(date +%s)"

echo "[occt] 安装到 ${PREFIX}"
cmake --install "${BUILD_DIR}" > "${LOG_DIR}/install.log" 2>&1

echo "[occt] 完成：$((finished - started)) 秒；安装体积 $(du -sh "${PREFIX}" | awk '{print $1}')"
echo "[occt] OpenCASCADE_DIR=${PREFIX}/lib/cmake/opencascade"
