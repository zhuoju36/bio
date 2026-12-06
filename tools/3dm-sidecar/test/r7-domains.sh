#!/usr/bin/env bash
# R7：3dm 参数域契约回归（曲面 domainU/domainV/periodicU/seamU、typed sourceDomain）。
#
# 覆盖：
#   1. RevSurface / Extrusion：写出→重读的 u/v 域、周期、接缝一致（1e-12）；
#   2. typed 曲线：写回 JSON 带 sourceDomain，且等于 NURBS 域；
#   3. 域字段再写回一次：第二次重读与第一次逐字段一致（域不被写回通道丢弃）。
#
# 二进制：$BIO_3DM_NATIVE_BIN，或仓库内 tools/3dm-sidecar/build/cmake/3dm-sidecar。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BINARY="${BIO_3DM_NATIVE_BIN:-${REPO_ROOT}/tools/3dm-sidecar/build/cmake/3dm-sidecar}"
FIXTURES="${SCRIPT_DIR}/fixtures"

if [[ ! -x "${BINARY}" ]]; then
  echo "SKIP: 未找到 3dm-sidecar 二进制（${BINARY}）；先跑 tools/3dm-sidecar/build.sh"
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

echo "== 1. 旋转/拉伸曲面的 u/v 域与周期/接缝"
for name in cylinder-rev plane-ext; do
  "${BINARY}" --write-brep-json "${FIXTURES}/${name}-brep.json" \
    --out "${TMP_DIR}/${name}.3dm" > /dev/null
  "${BINARY}" "${TMP_DIR}/${name}.3dm" --breps-topology --no-typed-curves \
    > "${TMP_DIR}/${name}.ndjson"
done
check "cylinder-rev：domainU=[0,2π]、domainV=[0,1]、periodicU、seamU=0" python3 - "${TMP_DIR}/cylinder-rev.ndjson" <<'PY'
import json, math, sys
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") != "brep":
        continue
    surface = value["topology"]["surfaces"][0]
    assert surface["kind"] == "revolution", surface["kind"]
    u, v = surface["domainU"], surface["domainV"]
    assert abs(u[0]) <= 1e-12 and abs(u[1] - 2 * math.pi) <= 1e-12, u
    assert abs(v[0]) <= 1e-12 and abs(v[1] - 1.0) <= 1e-12, v
    assert surface["periodicU"] is True, surface
    assert surface["periodicV"] is False, surface
    assert abs(surface["seamU"]) <= 1e-12, surface
    break
else:
    raise SystemExit("没有找到 Brep 行")
print("ok")
PY
check "plane-ext：3dm u=轮廓域 [0,1]、v=路径域 [0,10]" python3 - "${TMP_DIR}/plane-ext.ndjson" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") != "brep":
        continue
    surface = value["topology"]["surfaces"][0]
    assert surface["kind"] == "extrusion", surface["kind"]
    u, v = surface["domainU"], surface["domainV"]
    assert abs(u[0]) <= 1e-12 and abs(u[1] - 1.0) <= 1e-12, u
    assert abs(v[0]) <= 1e-12 and abs(v[1] - 10.0) <= 1e-12, v
    assert surface["periodicU"] is False and surface["periodicV"] is False, surface
    break
else:
    raise SystemExit("没有找到 Brep 行")
print("ok")
PY

echo "== 2. typed 曲线 sourceDomain"
"${BINARY}" --write-brep-json "${FIXTURES}/square-plane-brep.json" \
  --out "${TMP_DIR}/typed.3dm" > /dev/null
"${BINARY}" "${TMP_DIR}/typed.3dm" --breps-topology > "${TMP_DIR}/typed.ndjson"
check "4 条 line 曲线的 sourceDomain = [0,1] 且与 domain 一致" python3 - "${TMP_DIR}/typed.ndjson" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") != "brep":
        continue
    curves = value["topology"]["curves"]
    assert len(curves) == 4, len(curves)
    for curve in curves:
        assert curve.get("curveType") == "line", curve.get("curveType")
        source = curve.get("sourceDomain")
        assert source is not None, curve
        assert abs(source[0]) <= 1e-12 and abs(source[1] - 1.0) <= 1e-12, source
    for trim in value["topology"]["trims"]:
        curve2d = trim["curve2d"]
        assert curve2d.get("curveType") == "line", curve2d.get("curveType")
        assert curve2d.get("sourceDomain") == [0, 1], curve2d.get("sourceDomain")
    break
else:
    raise SystemExit("没有找到 Brep 行")
print("ok")
PY

echo "== 3. 第二次写回：域字段不被写回通道丢弃"
for name in cylinder-rev plane-ext; do
  python3 - "${TMP_DIR}/${name}.ndjson" "${TMP_DIR}/${name}-in.ndjson" <<'PY'
import json, sys
out = []
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") == "brep":
        out.append(json.dumps(value, separators=(",", ":")))
open(sys.argv[2], "w").write("\n".join(out) + "\n")
PY
  "${BINARY}" --write-brep-json "${TMP_DIR}/${name}-in.ndjson" \
    --out "${TMP_DIR}/${name}-2.3dm" > /dev/null
  "${BINARY}" "${TMP_DIR}/${name}-2.3dm" --breps-topology --no-typed-curves \
    > "${TMP_DIR}/${name}-2.ndjson"
  check "${name}：两次重读域逐字段一致" python3 - "${TMP_DIR}/${name}.ndjson" "${TMP_DIR}/${name}-2.ndjson" <<'PY'
import json, sys
def surfaces(path):
    for line in open(path):
        value = json.loads(line)
        if value.get("kind") == "brep":
            return value["topology"]["surfaces"]
    raise SystemExit("没有找到 Brep 行")
left = surfaces(sys.argv[1])
right = surfaces(sys.argv[2])
assert len(left) == len(right), (len(left), len(right))
for a, b in zip(left, right):
    assert a["kind"] == b["kind"], (a["kind"], b["kind"])
    for key in ("domainU", "domainV", "periodicU", "periodicV", "seamU"):
        if key in a or key in b:
            assert key in a and key in b, (key, a.get(key), b.get(key))
            if isinstance(a[key], list):
                for x, y in zip(a[key], b[key]):
                    assert abs(x - y) <= 1e-12, (key, a[key], b[key])
            else:
                assert a[key] == b[key], (key, a[key], b[key])
print("ok")
PY
done

echo ""
echo "OK: ${pass} 项检查通过"
