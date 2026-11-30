#!/usr/bin/env bash
# 从 pinned 上游构建 AutoRemesher 质量探针 wasm（P260 / M4b）。
#
# 为什么不用 npm 的 autoremesher@0.1.1：
#   它的 binding 把所有非四边形面 `continue` 掉，闭合输入会出现边界边，
#   无法回答“算法是否水密”。本目录的 bindings.cpp 保留全部面。
#
# 产物默认放 /tmp（**不入库**）：
#   ${BIO_P260_WASM_DIR:-/tmp/p260-quad-wasm}/autoremesher.{js,wasm}
#
# 依赖：em++（emsdk）、git、网络（首次抓取 pinned commit）。
# 用法：
#   source ~/dev/emsdk/emsdk_env.sh
#   packages/bio-mesh/probe/build-wasm.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="${BIO_P260_WASM_DIR:-/tmp/p260-quad-wasm}"
BUILD_DIR="${BIO_P260_BUILD_DIR:-/tmp/p260-quad-wasm-build}"
UPSTREAM_REPO="${BIO_P260_UPSTREAM_REPO:-https://github.com/huxingyi/autoremesher.git}"
# 1.2.0 的 wasm 参考构建所用 commit；MIT（1.0.0 起）。锁死，不跟 master。
UPSTREAM_COMMIT="${BIO_P260_UPSTREAM_COMMIT:-4a49f82f720f647691c09a7d8a16fa63be208aad}"
UPSTREAM="$BUILD_DIR/upstream"

if [ -n "${EMSDK:-}" ] && [ -f "$EMSDK/emsdk_env.sh" ]; then
  # shellcheck disable=SC1091
  source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1 || true
fi
if ! command -v em++ >/dev/null 2>&1; then
  echo "error: 找不到 em++。先安装 emsdk 并 source emsdk_env.sh，或设 EMSDK=..." >&2
  exit 1
fi

mkdir -p "$BUILD_DIR"

# 取 pinned commit。网络偶发 HTTP/2 framing 错误：默认协议重试两次，再退回
# HTTP/1.1 一次。仍然失败就报错退出，不偷偷换 commit。
fetch_pinned() {
  local attempt
  for attempt in 1 2 3; do
    local http_flags=()
    if [ "$attempt" -eq 3 ]; then
      http_flags=(-c http.version=HTTP/1.1)
    fi
    if git -C "$UPSTREAM" "${http_flags[@]}" fetch --depth 1 origin "$UPSTREAM_COMMIT"; then
      git -C "$UPSTREAM" checkout -q FETCH_HEAD
      return 0
    fi
    echo "fetch 失败（第 $attempt 次），3 s 后重试 ..." >&2
    sleep 3
  done
  return 1
}

if [ ! -d "$UPSTREAM/.git" ]; then
  echo "fetch upstream $UPSTREAM_COMMIT ..."
  git init -q "$UPSTREAM"
fi
if ! git -C "$UPSTREAM" remote get-url origin >/dev/null 2>&1; then
  git -C "$UPSTREAM" remote add origin "$UPSTREAM_REPO"
fi
ACTUAL_COMMIT="$(git -C "$UPSTREAM" rev-parse -q --verify HEAD 2>/dev/null || true)"
if [ "$ACTUAL_COMMIT" != "$UPSTREAM_COMMIT" ]; then
  echo "fetch upstream $UPSTREAM_COMMIT ..."
  if ! fetch_pinned; then
    echo "error: 无法从 $UPSTREAM_REPO 取到 $UPSTREAM_COMMIT" >&2
    exit 1
  fi
  ACTUAL_COMMIT="$(git -C "$UPSTREAM" rev-parse HEAD)"
fi
if [ "$ACTUAL_COMMIT" != "$UPSTREAM_COMMIT" ]; then
  echo "error: upstream commit 不匹配：$ACTUAL_COMMIT ≠ $UPSTREAM_COMMIT" >&2
  exit 1
fi

# wasm32 的 size_t 是 32 位；不 widen 会让 halfedge key 全部碰撞（上游已修，
# 但 pinned commit 需要这个补丁）。幂等。
PATCH="$HERE/patches/0001-fix-wasm32-halfedge-key-shift.patch"
if git -C "$UPSTREAM" apply --ignore-whitespace --check --reverse "$PATCH" >/dev/null 2>&1; then
  echo "patch already applied"
elif git -C "$UPSTREAM" apply --ignore-whitespace --check "$PATCH" >/dev/null 2>&1; then
  echo "applying patch"
  git -C "$UPSTREAM" apply --ignore-whitespace "$PATCH"
else
  echo "error: patch 不能应用到 $UPSTREAM_COMMIT" >&2
  exit 1
fi

AR="$UPSTREAM/src/AutoRemesher"
ISO="$UPSTREAM/thirdparty/isotropicremesher"
MESHOPT="$UPSTREAM/thirdparty/meshoptimizer/src"

SOURCES=(
  "$AR/autoremesher.cpp"
  "$AR/constrainedleastsquares.cpp"
  "$AR/framefield.cpp"
  "$AR/isotropicremesher.cpp"
  "$AR/meshseparator.cpp"
  "$AR/mixedintegerleastsquares.cpp"
  "$AR/parameterizer.cpp"
  "$AR/positionkey.cpp"
  "$AR/quadextractor.cpp"
  "$AR/quadparameterizer.cpp"
  "$AR/singularitysimplifier.cpp"
  "$AR/surfacemesh.cpp"
  "$ISO/axisalignedboundingboxtree.cpp"
  "$ISO/isotropichalfedgemesh.cpp"
  "$ISO/isotropicremesher.cpp"
  "$MESHOPT/indexgenerator.cpp"
  "$MESHOPT/simplifier.cpp"
  "$HERE/bindings.cpp"
)

# 与 liriliri/wasm-builds 的参考构建一致（MIT；参数见其 build.sh）。
# TBB 用本目录 tbb_shim 的顺序实现；Eigen 是 header-only。
FLAGS=(
  -std=c++17
  -O3
  -DNDEBUG
  -I"$UPSTREAM/include"
  -I"$UPSTREAM/thirdparty/eigen"
  -I"$ISO"
  -I"$MESHOPT"
  -I"$HERE/tbb_shim"
  --bind
  -s MODULARIZE=1
  -s EXPORT_NAME=createAutoRemesherModule
  -s ENVIRONMENT=web,worker,node
  -s ALLOW_MEMORY_GROWTH=1
  -s INITIAL_MEMORY=128mb
  -s STACK_SIZE=32mb
  -s EXIT_RUNTIME=0
  -s ASSERTIONS=0
  --no-entry
  -s EXPORT_ES6=0
)

mkdir -p "$OUT_DIR"
em++ "${FLAGS[@]}" -o "$OUT_DIR/autoremesher.js" "${SOURCES[@]}"

echo "built: $OUT_DIR/autoremesher.js + autoremesher.wasm"
ls -lh "$OUT_DIR/autoremesher.js" "$OUT_DIR/autoremesher.wasm"
sha256sum "$OUT_DIR/autoremesher.wasm"
