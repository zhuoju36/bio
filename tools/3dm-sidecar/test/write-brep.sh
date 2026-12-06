#!/usr/bin/env bash
# 3dm-sidecar `--write-brep-json` 集成测试（不需要网络/第三方数据）。
#
# 覆盖：
#   1. sidecar Brep JSON → 3dm → --breps-topology 重读 → topology 深对拍；
#   2. 重读后再写回（3dm → JSON → 3dm），验证 plane 参数域能再次恢复；
#   3. bio-geom 文档 → 3dm；
#   4. NDJSON（两行）+ stdin；
#   5. --units/--tolerance 写入模型设置；
#   6. faces-only 旧行、非法索引、坏 JSON：非 0 退出且不写半份文件。
#
# 二进制：$BIO_3DM_NATIVE_BIN，或仓库内 tools/3dm-sidecar/build/cmake/3dm-sidecar。
# 找不到二进制或 python3 时打印 SKIP 并以 0 退出（构建产物不入库）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BINARY="${BIO_3DM_NATIVE_BIN:-${REPO_ROOT}/tools/3dm-sidecar/build/cmake/3dm-sidecar}"
FIXTURES="${SCRIPT_DIR}/fixtures"
COMPARE="${SCRIPT_DIR}/compare_topology.py"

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
fail_case() {
  local name="$1"
  local log="$2"
  echo "  ✅ ${name}（退出码非 0，stderr：$(head -n 1 "${log}" | cut -c1-120)）"
  pass=$((pass + 1))
}

echo "== 1. sidecar Brep JSON → 3dm → --breps-topology 重读"
"${BINARY}" --write-brep-json "${FIXTURES}/square-plane-brep.json" \
  --out "${TMP_DIR}/square.3dm" --units m --tolerance 1e-6 > "${TMP_DIR}/square.write.json"
grep -q '"type":"write-done"' "${TMP_DIR}/square.write.json"
grep -q '"isValid":true' "${TMP_DIR}/square.write.json"
grep -q '"breps":1' "${TMP_DIR}/square.write.json"
"${BINARY}" "${TMP_DIR}/square.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/square.rt.ndjson"
check "topology 深对拍（1e-12）" python3 "${COMPARE}" \
  "${FIXTURES}/square-plane-brep.json" "${TMP_DIR}/square.rt.ndjson" 1e-12
check "重读后没有 warnings" test "$(python3 - "${TMP_DIR}/square.rt.ndjson" <<'PY'
import json, sys
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") == "brep":
        print(len(value.get("warnings") or []))
        break
PY
)" = "0"

echo "== 2. 3dm → Brep JSON → 3dm（plane 参数域二次恢复）"
python3 - "${TMP_DIR}/square.rt.ndjson" "${TMP_DIR}/square2.ndjson" <<'PY'
import json, sys
out = []
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") == "brep":
        out.append(json.dumps(value, separators=(",", ":")))
open(sys.argv[2], "w").write("\n".join(out) + "\n")
PY
"${BINARY}" --write-brep-json "${TMP_DIR}/square2.ndjson" --out "${TMP_DIR}/square2.3dm" \
  > "${TMP_DIR}/square2.write.json"
"${BINARY}" "${TMP_DIR}/square2.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/square2.rt.ndjson"
check "二次写回 topology 仍一致" python3 "${COMPARE}" \
  "${FIXTURES}/square-plane-brep.json" "${TMP_DIR}/square2.rt.ndjson" 1e-12

echo "== 3. bio-geom 文档 → 3dm"
"${BINARY}" --write-brep-json "${FIXTURES}/square-plane-bio-geom.json" \
  --out "${TMP_DIR}/bio.3dm" > "${TMP_DIR}/bio.write.json"
"${BINARY}" "${TMP_DIR}/bio.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/bio.rt.ndjson"
check "bio-geom topology 深对拍" python3 "${COMPARE}" \
  "${FIXTURES}/square-plane-brep.json" "${TMP_DIR}/bio.rt.ndjson" 1e-12

echo "== 3c. rotation/extrusion 曲面（有理圆 + 闭合边 + seam trim）"
for name in cylinder-rev cylinder-ext plane-ext; do
  "${BINARY}" --write-brep-json "${FIXTURES}/${name}-brep.json" \
    --out "${TMP_DIR}/${name}.3dm" > /dev/null
  "${BINARY}" "${TMP_DIR}/${name}.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/${name}.rt.ndjson"
  check "${name} topology 深对拍" python3 "${COMPARE}" \
    "${FIXTURES}/${name}-brep.json" "${TMP_DIR}/${name}.rt.ndjson" 1e-12
done
"${BINARY}" --write-brep-json "${FIXTURES}/cylinder-rev-bio-geom.json" \
  --out "${TMP_DIR}/cylinder-rev-bg.3dm" > /dev/null
"${BINARY}" "${TMP_DIR}/cylinder-rev-bg.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/cylinder-rev-bg.rt.ndjson"
check "bio-geom 有理圆旋转曲面（欧氏 controlPoints）" python3 "${COMPARE}" \
  "${FIXTURES}/cylinder-rev-brep.json" "${TMP_DIR}/cylinder-rev-bg.rt.ndjson" 1e-12

echo "== 4. NDJSON（两行）+ stdin"
cat "${FIXTURES}/square-plane-brep.json" "${FIXTURES}/square-plane-brep.json" \
  | "${BINARY}" --write-brep-json - --out "${TMP_DIR}/two.3dm" > "${TMP_DIR}/two.write.json"
grep -q '"breps":2' "${TMP_DIR}/two.write.json"
"${BINARY}" "${TMP_DIR}/two.3dm" --breps-topology > "${TMP_DIR}/two.rt.ndjson"
check "写出一份 3dm 含 2 个 Brep" test "$(grep -c '"kind":"brep"' "${TMP_DIR}/two.rt.ndjson")" = "2"

echo "== 5. --units / --tolerance 写入模型设置"
"${BINARY}" --write-brep-json "${FIXTURES}/square-plane-brep.json" \
  --out "${TMP_DIR}/mm.3dm" --units mm --tolerance 1e-5 > /dev/null
"${BINARY}" "${TMP_DIR}/mm.3dm" > "${TMP_DIR}/mm.header.ndjson"
check "单位 mm / metersPerUnit=0.001" python3 - "${TMP_DIR}/mm.header.ndjson" <<'PY'
import json, sys
header = json.loads(open(sys.argv[1]).readline())
assert header["units"] == "mm", header["units"]
assert abs(header["metersPerUnit"] - 0.001) < 1e-15, header["metersPerUnit"]
print("ok")
PY

echo "== 5b. 没有 --units 时沿用 header.units；--units 覆盖 header"
python3 - "${FIXTURES}/square-plane-brep.json" "${TMP_DIR}/header-mm.ndjson" <<'PY'
import json, sys
brep = json.load(open(sys.argv[1]))
header = {"type": "header", "protocol": 1, "units": "mm", "metersPerUnit": 0.001,
          "objectCount": 1, "layers": []}
open(sys.argv[2], "w").write(json.dumps(header, separators=(",", ":")) + "\n" +
                             json.dumps(brep, separators=(",", ":")) + "\n")
PY
"${BINARY}" --write-brep-json "${TMP_DIR}/header-mm.ndjson" --out "${TMP_DIR}/header-mm.3dm" \
  > /dev/null
"${BINARY}" "${TMP_DIR}/header-mm.3dm" > "${TMP_DIR}/header-mm.header.ndjson"
check "header.units=mm 被沿用" python3 - "${TMP_DIR}/header-mm.header.ndjson" <<'PY'
import json, sys
header = json.loads(open(sys.argv[1]).readline())
assert header["units"] == "mm", header["units"]
print("ok")
PY
"${BINARY}" --write-brep-json "${TMP_DIR}/header-mm.ndjson" --out "${TMP_DIR}/header-m.3dm" \
  --units m > /dev/null
"${BINARY}" "${TMP_DIR}/header-m.3dm" > "${TMP_DIR}/header-m.header.ndjson"
check "--units 覆盖 header.units" python3 - "${TMP_DIR}/header-m.header.ndjson" <<'PY'
import json, sys
header = json.loads(open(sys.argv[1]).readline())
assert header["units"] == "m", header["units"]
print("ok")
PY

echo "== 6. 旧 faces-only 行被明确拒绝"
echo "sentinel" > "${TMP_DIR}/sentinel.3dm"
if "${BINARY}" --write-brep-json "${FIXTURES}/square-plane-faces-only.json" \
    --out "${TMP_DIR}/sentinel.3dm" 2> "${TMP_DIR}/faces.err"; then
  echo "  ❌ faces-only 本应失败" >&2
  exit 1
fi
grep -q -- "--breps-topology" "${TMP_DIR}/faces.err"
check "失败后不覆盖已有输出文件" test "$(cat "${TMP_DIR}/sentinel.3dm")" = "sentinel"
fail_case "faces-only 明确提示 --breps-topology" "${TMP_DIR}/faces.err"

echo "== 7. 非法索引被拒绝（不写半份文件）"
python3 - "${FIXTURES}/square-plane-brep.json" "${TMP_DIR}/bad-index.json" <<'PY'
import json, sys
value = json.load(open(sys.argv[1]))
value["topology"]["faces"][0]["surface"] = 99
open(sys.argv[2], "w").write(json.dumps(value, separators=(",", ":")) + "\n")
PY
if "${BINARY}" --write-brep-json "${TMP_DIR}/bad-index.json" --out "${TMP_DIR}/bad.3dm" \
    2> "${TMP_DIR}/bad-index.err"; then
  echo "  ❌ 非法索引本应失败" >&2
  exit 1
fi
check "失败时没有生成输出文件" test ! -e "${TMP_DIR}/bad.3dm"
fail_case "非法索引报可读错误" "${TMP_DIR}/bad-index.err"

echo "== 8. 坏 JSON 被拒绝"
if printf '{"format":"bio-geom","version":1,"brep":' \
    | "${BINARY}" --write-brep-json - --out "${TMP_DIR}/broken.3dm" \
      2> "${TMP_DIR}/broken.err"; then
  echo "  ❌ 坏 JSON 本应失败" >&2
  exit 1
fi
check "坏 JSON 不生成输出文件" test ! -e "${TMP_DIR}/broken.3dm"
fail_case "坏 JSON 报可读错误" "${TMP_DIR}/broken.err"
check "没有遗留临时文件" test "$(find "${TMP_DIR}" -maxdepth 1 -name '*.tmp-*' | wc -l)" = "0"

echo "== 8b. R3 类型化曲线（--typed-curves，默认开）"
# 默认输出的 Brep 曲线带 curveType/typedCurve；edge 带 typedDomain（类型参数域）。
"${BINARY}" --write-brep-json "${FIXTURES}/square-plane-brep.json" \
  --out "${TMP_DIR}/typed.3dm" > /dev/null
"${BINARY}" "${TMP_DIR}/typed.3dm" --breps-topology > "${TMP_DIR}/typed.ndjson"
check "方形单面：4 条 line 曲线 + 4 个 typedDomain" python3 - "${TMP_DIR}/typed.ndjson" <<'PY2'
import json, sys
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") != "brep":
        continue
    topology = value.get("topology") or {}
    kinds = [curve.get("curveType") for curve in topology.get("curves", [])]
    assert kinds == ["line"] * 4, kinds
    for curve in topology["curves"]:
        typed = curve.get("typedCurve") or {}
        assert len(typed.get("start", [])) == 3, typed
        assert len(typed.get("end", [])) == 3, typed
    for edge in topology.get("edges", []):
        domain = edge.get("typedDomain")
        assert domain is not None, edge
        assert abs(domain[0]) < 1e-12 and abs(domain[1] - 1.0) < 1e-12, domain
    for trim in topology.get("trims", []):
        curve2d = trim["curve2d"]
        assert curve2d["curveType"] == "line", curve2d.get("curveType")
        assert len(curve2d["typedCurve"]["start"]) == 2, curve2d["typedCurve"]
    print("ok")
    break
else:
    raise SystemExit("没有找到 Brep 行")
PY2
"${BINARY}" "${TMP_DIR}/typed.3dm" --breps-topology --no-typed-curves > "${TMP_DIR}/typed-r2.ndjson"
check "关闭模式无 curveType/typedCurve/typedDomain" python3 - "${TMP_DIR}/typed-r2.ndjson" <<'PY2'
import sys
text = open(sys.argv[1], encoding="utf-8").read()
for key in ("curveType", "typedCurve", "typedDomain"):
    assert key not in text, key
print("ok")
PY2
# 类型化 JSON → 3dm → 重读：类型与 typedDomain 保持（走写回通道的 typed 输入）。
python3 - "${TMP_DIR}/typed.ndjson" "${TMP_DIR}/typed-in.ndjson" <<'PY2'
import json, sys
out = []
for line in open(sys.argv[1]):
    value = json.loads(line)
    if value.get("kind") == "brep":
        out.append(json.dumps(value, separators=(",", ":")))
open(sys.argv[2], "w").write("\n".join(out) + "\n")
PY2
"${BINARY}" --write-brep-json "${TMP_DIR}/typed-in.ndjson" --out "${TMP_DIR}/typed2.3dm" \
  > "${TMP_DIR}/typed2.write.json"
"${BINARY}" "${TMP_DIR}/typed2.3dm" --breps-topology > "${TMP_DIR}/typed2.ndjson"
check "typed 写回后拓扑/类型/typedDomain 一致" python3 "${SCRIPT_DIR}/compare_typed.py" \
  "${TMP_DIR}/typed.ndjson" "${TMP_DIR}/typed2.ndjson" 1e-12

echo ""
echo "OK: ${pass} 项检查通过"
