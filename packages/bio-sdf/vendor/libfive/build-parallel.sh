#!/usr/bin/env bash
# 重新构建 bio-sdf 的 libfive wasm（并行版）。
#
# 前置条件：
#   1. LIBFIVE_SRC 指向 libfive commit 918387a9220dbac2f7ab32fb35e274c6794439cf 的源码树；
#   2. 已按 SOURCE_OFFER.md 的说明把 5 个补丁打进该源码树（脚本会检查）；
#   3. EIGEN_INCLUDE 指向 Eigen 3.4.0 的 include 目录（只暴露 Eigen，避免其它
#      Emscripten 头把 emsdk 的覆盖掉）；
#   4. BOOST_INCLUDE（缺省 /usr/include）里有 Boost 1.74 头文件；
#   5. EMCC（缺省 emcc）是 Emscripten 4.0.14。
#
# 用法：
#   LIBFIVE_SRC=/path/to/libfive EIGEN_INCLUDE=/path/to/eigen3 \
#     ./build-parallel.sh -O2 8
#
# 产物写到本目录的 dist/。构建后跑 `node ../../scripts/check-wasm.mjs`
# 校验 SHA-256 与体积；不匹配就更新 wasm-manifest.json。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

: "${LIBFIVE_SRC:?请设置 LIBFIVE_SRC 指向 commit 918387a 的 libfive 源码树}"
: "${EIGEN_INCLUDE:?请设置 EIGEN_INCLUDE 指向 Eigen 3.4.0 的 include 目录}"
EMCC="${EMCC:-emcc}"
BOOST_INCLUDE="${BOOST_INCLUDE:-/usr/include}"
OPT="${1:--O2}"
JOBS="${2:-8}"
OUT="${OUT:-$HERE/dist}"
BUILD="${BUILD_DIR:-$HERE/.build}"
OBJ="$BUILD/obj-${OPT//-/}"

if ! command -v "$EMCC" >/dev/null 2>&1; then
  echo "找不到 emcc：$EMCC（请 source emsdk_env.sh 或设置 EMCC）" >&2
  exit 1
fi
if ! grep -q "LIBFIVE_SINGLE_THREADED" \
  "$LIBFIVE_SRC/libfive/src/render/brep/worker_pool.inl"; then
  echo "libfive 源码没有打单线程补丁；请先按 SOURCE_OFFER.md 应用 patches/0001..0005。" >&2
  exit 1
fi

mkdir -p "$OUT" "$OBJ"

CXXFLAGS=(
  -std=c++17 "$OPT"
  -D__USE_ISOC99
  -DBOOST_NO_CXX98_FUNCTION_BASE
  -DLIBFIVE_SINGLE_THREADED
  -DNDEBUG
  -DEIGEN_NO_DEBUG
  -I"$LIBFIVE_SRC/libfive/include"
  -I"$EIGEN_INCLUDE"
  -idirafter "$BOOST_INCLUDE"
  -Wno-deprecated-declarations
  -Wno-unused-variable
  -Wno-unused-parameter
)
CXXFLAGS_STR="${CXXFLAGS[*]}"

# 并行编译；对象按源文件路径扁平命名。CXXFLAGS 通过字符串导出（构建路径里
# 不应有空格；这是原 spike 验证过的调用方式）。
compile_one() {
  local src="$1" name obj
  name=$(echo "$src" | sed 's#^libfive/src/##; s#/#_#g; s#\.cpp$##')
  obj="$OBJ/$name.o"
  if [ ! -f "$obj" ] || [ "$LIBFIVE_SRC/$src" -nt "$obj" ]; then
    # shellcheck disable=SC2086
    "$EMCC" $CXXFLAGS_STR -c "$LIBFIVE_SRC/$src" -o "$obj"
  fi
}
export -f compile_one
export OBJ LIBFIVE_SRC EMCC CXXFLAGS_STR

mapfile -t SRC < "$HERE/sources.txt"
printf '%s\n' "${SRC[@]}" |
  xargs -P "$JOBS" -I{} bash -c 'compile_one "$@"' _ {}

"$EMCC" "${CXXFLAGS[@]}" -c "$HERE/wrapper.cpp" -o "$OBJ/wrapper.o"

mapfile -t OBJS < <(for src in "${SRC[@]}"; do
  name=$(echo "$src" | sed 's#^libfive/src/##; s#/#_#g; s#\.cpp$##')
  echo "$OBJ/$name.o"
done)

"$EMCC" "${OBJS[@]}" "$OBJ/wrapper.o" \
  -lembind \
  -sMODULARIZE=1 -sEXPORT_ES6=1 -sEXPORT_NAME=createLibfiveSdf \
  -sENVIRONMENT=node,web -sASSERTIONS=0 \
  -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB -sMAXIMUM_MEMORY=2GB \
  -sSTACK_SIZE=8MB -sFILESYSTEM=1 \
  -o "$OUT/libfive_sdf.mjs"

echo "构建完成：$OUT/libfive_sdf.mjs + libfive_sdf.wasm"
echo "下一步：node $HERE/../../scripts/check-wasm.mjs"
