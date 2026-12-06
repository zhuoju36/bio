#!/usr/bin/env bash
# R3 类型化曲线（顶层对象）验证：line/polyline/arc/circle/ellipse/NURBS。
#
# 数据来自 `tools/geom-fuzz`（固定随机种子生成的 3dm，不入库）：
#   tools/geom-fuzz/run.sh   # 或已有 tools/geom-fuzz/out/curves.3dm
# 找不到文件/二进制时打印 SKIP 并以 0 退出（构建产物与随机数据都不入库）。
#
# 覆盖：
#   1. 默认（--typed-curves）：40 line / 40 polyline / 40 arc / 40 circle /
#      40 ellipse / 40 spline；ellipse 带 center/normal/xAxis/长短轴/角度；
#   2. 椭圆参数与 geom-fuzz 的 expected-metrics.json 对得上（半径/长短轴）；
#   3. --no-typed-curves：与 R2 一致（椭圆退回 spline，80 spline），且没有
#      ellipse/typed 字段。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BINARY="${BIO_3DM_NATIVE_BIN:-${REPO_ROOT}/tools/3dm-sidecar/build/cmake/3dm-sidecar}"
FUZZ_OUT="${REPO_ROOT}/tools/geom-fuzz/out"

if [[ ! -x "${BINARY}" ]]; then
  echo "SKIP: 未找到 3dm-sidecar 二进制（${BINARY}）；先跑 tools/3dm-sidecar/build.sh"
  exit 0
fi
if [[ ! -f "${FUZZ_OUT}/curves.3dm" ]]; then
  echo "SKIP: 缺少 ${FUZZ_OUT}/curves.3dm；先跑 tools/geom-fuzz/run.sh"
  exit 0
fi
if ! command -v python3 >/dev/null 2>&1; then
  echo "SKIP: 未找到 python3（测试用它对拍 JSON）"
  exit 0
fi

TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "${TMP_DIR}"; }
trap cleanup EXIT

pass=0
check() {
  local name="$1"
  shift
  if "$@"; then
    echo "  ✅ ${name}"
    pass=$((pass + 1))
  else
    echo "  ❌ ${name}" >&2
    exit 1
  fi
}

"${BINARY}" "${FUZZ_OUT}/curves.3dm" > "${TMP_DIR}/typed.ndjson"
"${BINARY}" "${FUZZ_OUT}/curves.3dm" --no-typed-curves > "${TMP_DIR}/r2.ndjson"

echo "== 1. 默认输出：六种曲线各 40 条"
check "line/polyline/arc/circle/ellipse/spline = 40/40/40/40/40/40" python3 - \
  "${TMP_DIR}/typed.ndjson" <<'PY'
import collections, json, sys
counts = collections.Counter()
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'object':
        counts[value['kind']] += 1
expected = {'line': 40, 'polyline': 40, 'arc': 40, 'circle': 40, 'ellipse': 40, 'spline': 40}
assert dict(counts) == expected, dict(counts)
print('ok', dict(counts))
PY

echo "== 2. 椭圆参数与 geom-fuzz 生成参数一致"
check "ellipse 的长/短半轴与 expected-metrics.json 一致" python3 - \
  "${TMP_DIR}/typed.ndjson" "${FUZZ_OUT}/expected-metrics.json" <<'PY'
import json, sys
ellipses = []
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'object' and value.get('kind') == 'ellipse':
        ellipses.append(value)
metrics = json.load(open(sys.argv[2], encoding='utf-8'))
expected = [item for item in metrics['curves'] if item['kind'] == 'ellipse']
assert len(ellipses) == len(expected) == 40, (len(ellipses), len(expected))
scale = 1.0  # geom-fuzz 的单位就是米
for got, want in zip(ellipses, expected):
    major = want['params']['majorRadius']
    minor = want['params']['minorRadius']
    assert abs(got['majorRadius'] - major) <= 1e-9 * max(1.0, major), (got, want)
    assert abs(got['minorRadius'] - minor) <= 1e-9 * max(1.0, minor), (got, want)
    assert abs(got['startAngle']) <= 1e-12
    assert abs(got['endAngle'] - 6.283185307179586) <= 1e-12
    for key in ('center', 'normal', 'xAxis'):
        assert len(got[key]) == 3, (key, got)
    assert abs(sum(component * component for component in got['normal']) - 1.0) <= 1e-12
    assert abs(sum(component * component for component in got['xAxis']) - 1.0) <= 1e-12
    assert abs(sum(component * component for component in got['center'])) > 0.0
print('ok', len(ellipses), 'ellipses')
PY

echo "== 3. --no-typed-curves 与 R2 输出一致（旧输出兼容）"
check "关闭后没有 ellipse/typed 字段，椭圆退回 spline（80 spline）" python3 - \
  "${TMP_DIR}/r2.ndjson" <<'PY'
import collections, json, sys
counts = collections.Counter()
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    # 对象名里可能含 "ellipse"（geom-fuzz 命名），只看 kind 字段。
    assert 'curveType' not in value and 'typedCurve' not in value
    if value.get('type') == 'object':
        counts[value['kind']] += 1
assert counts['spline'] == 80, counts
assert counts['ellipse'] == 0
print('ok', dict(counts))
PY

echo ""
echo "OK: ${pass} 项检查通过"
