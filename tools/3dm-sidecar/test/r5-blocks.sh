#!/usr/bin/env bash
# R5：3dm 块/实例、组、用户字符串、不透明用户数据（读 + --write-doc 写回）。
#
# 夹具用 Python rhino3dm 现场生成（不入库）：Widget 块（line + 圆）、Assembly
# 块（嵌套 Widget 实例）、顶层 Assembly 实例、一个组、对象/图层用户字符串。
#
# 覆盖：
#   1. 读：block-definition/group 行、定义内几何、嵌套 definitionId、userStrings；
#   2. 开关：--no-blocks/--no-groups/--no-user-data 后旧形状输出；
#   3. 写：--write-doc（bio-arch JSON）→ 再读，块/实例/组/用户字符串/变换一致；
#   4. 选择集：3dm 无存储，写回明确 N/A（summary.selectionSets + warning）。
#
# 找不到二进制或 Python rhino3dm 时 SKIP（构建产物/第三方数据不入库）。
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
BINARY="${BIO_3DM_NATIVE_BIN:-${REPO_ROOT}/tools/3dm-sidecar/build/cmake/3dm-sidecar}"
PYTHON="${BIO_3DM_R5_PYTHON:-/tmp/bio-3dm-native-venv/bin/python}"

if [[ ! -x "${BINARY}" ]]; then
  echo "SKIP: 未找到 3dm-sidecar 二进制（${BINARY}）；先跑 tools/3dm-sidecar/build.sh"
  exit 0
fi
if [[ ! -x "${PYTHON}" ]]; then
  PYTHON="$(command -v python3 || true)"
fi
if [[ -z "${PYTHON}" ]] || ! "${PYTHON}" -c 'import rhino3dm' >/dev/null 2>&1; then
  echo "SKIP: 没有 Python rhino3dm（${PYTHON}）；夹具需要 tools/rhino3dm-sidecar/README.md 的 venv"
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

"${PYTHON}" - "${TMP_DIR}/fixture.3dm" <<'PY'
import sys
import rhino3dm as r

path = sys.argv[1]
f = r.File3dm()
f.Settings.ModelUnitSystem = r.UnitSystem.Meters
layers = f.Layers
li = layers.AddLayer('Blocks', (255, 0, 0, 255))
layers[li].SetUserString('discipline', 'structure')

def attrs(name, user=None, groups=()):
    a = r.ObjectAttributes()
    a.Name = name
    a.LayerIndex = li
    for key, value in (user or {}).items():
        a.SetUserString(key, value)
    for group in groups:
        a.AddToGroup(group)
    return a

line = r.LineCurve(r.Point3d(0, 0, 0), r.Point3d(1, 0, 0))
circle = r.Circle(r.Point3d(0.5, 0.5, 0), 0.25).ToNurbsCurve()
defs = f.InstanceDefinitions
widget = defs.Add('Widget', 'user widget', '', '', r.Point3d(0, 0, 0),
                  (line, circle),
                  (attrs('w-line', {'role': 'edge'}), attrs('w-circle', {'role': 'hole'})))
widget_guid = defs[widget].Id
nested = r.InstanceReference(widget_guid, r.Transform.Translation(2, 0, 0))
assembly = defs.Add('Assembly', 'nested', '', '', r.Point3d(0, 0, 0),
                    (nested,), (attrs('nested-ref'),))
objects = f.Objects
objects.AddInstanceObject(
    r.InstanceReference(defs[assembly].Id, r.Transform.Translation(10, 0, 0)),
    attrs('assembly-instance', {'role': 'instance'}))
objects.AddPoint(r.Point3d(5, 5, 0), attrs('marker', {'role': 'marker'}))
objects.AddLine(r.Point3d(0, 0, 0), r.Point3d(0, 1, 0), attrs('axis'))
groups = f.Groups
group = r.Group()
group.Name = 'Bracket'
groups.Add(group)
group_index = groups.FindName('Bracket').Index
objects.AddPolyline([r.Point3d(0, 0, 0), r.Point3d(1, 1, 0), r.Point3d(2, 0, 0)],
                    attrs('g-line', {'g': 'line'}, [group_index]))
objects.AddPoint(r.Point3d(3, 3, 0), attrs('g-point', None, [group_index]))
if not f.Write(path, 7):
    raise SystemExit('failed to write fixture')
PY

"${BINARY}" "${TMP_DIR}/fixture.3dm" > "${TMP_DIR}/read.ndjson"

echo "== 1. 读块/组/用户字符串"
check "块定义 2 个、定义内几何 2/1、嵌套引用指向 Widget" python3 - "${TMP_DIR}/read.ndjson" <<'PY'
import json, sys
blocks = []
groups = []
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'block-definition':
        blocks.append(value)
    if value.get('type') == 'group':
        groups.append(value)
assert len(blocks) == 2, blocks
by_name = {b['name']: b for b in blocks}
assert set(by_name) == {'Widget', 'Assembly'}, by_name
widget = by_name['Widget']
assembly = by_name['Assembly']
assert len(widget['objects']) == 2, widget
assert len(assembly['objects']) == 1, assembly
nested = assembly['objects'][0]
assert nested['kind'] == 'instance-reference'
assert nested['definitionId'] == widget['id']
assert nested['transformOrder'] == 'row-major'
assert nested['transform'][3] == 2  # 平移 x
assert {o.get('userStrings', {}).get('role') for o in widget['objects']} == {'edge', 'hole'}
assert len(groups) == 1 and groups[0]['name'] == 'Bracket' and groups[0]['memberCount'] == 2
print('ok')
PY
check "图层用户字符串与对象用户字符串进入输出" python3 - "${TMP_DIR}/read.ndjson" <<'PY'
import json, sys
header = None
marker = None
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'header':
        header = value
    if value.get('type') == 'object' and value.get('name') == 'marker':
        marker = value
assert header['layers'][0]['userStrings'] == {'discipline': 'structure'}, header['layers']
assert marker['userStrings'] == {'role': 'marker'}, marker
print('ok')
PY
check "done.stats 报告块/组/用户字符串计数" python3 - "${TMP_DIR}/read.ndjson" <<'PY'
import json, sys
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'done':
        stats = value['stats']
        assert stats['blockDefinitions'] == 2, stats
        assert stats['blockInstances'] == 2, stats
        assert stats['groups'] == 1, stats
        assert stats['userStrings'] >= 5, stats
        break
else:
    raise AssertionError('no done')
print('ok')
PY

echo "== 2. 关闭开关：输出里没有 R5 记录/字段"
"${BINARY}" "${TMP_DIR}/fixture.3dm" --no-blocks --no-groups --no-user-data > "${TMP_DIR}/off.ndjson"
check "--no-blocks/--no-groups/--no-user-data 后没有 block-definition/group/userStrings" python3 - "${TMP_DIR}/off.ndjson" <<'PY'
import json, sys
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    assert value.get('type') not in {'block-definition', 'group'}, value.get('type')
    assert 'userStrings' not in value, value
    for obj in value.get('objects', []):
        assert 'userStrings' not in obj
print('ok')
PY

echo "== 3. --write-doc：块/实例/组/用户字符串写回并重读"
cat > "${TMP_DIR}/doc.json" <<'JSON'
{
  "format": "bio-arch",
  "version": 6,
  "units": "m",
  "tolerance": 1e-6,
  "layers": [
    { "id": "ly-1", "name": "Blocks", "visible": true, "locked": false, "order": 0,
      "userStrings": { "discipline": "structure" } }
  ],
  "currentLayerId": "ly-1",
  "counters": { "point": 0, "curve": 0, "surface": 0, "mesh": 0, "annotation": 0, "block": 0, "layer": 1 },
  "objects": [
    { "kind": "block-definition", "id": "blk-1", "layerId": "ly-1", "name": "Widget",
      "description": "user widget", "userStrings": { "category": "component" },
      "objects": [
        { "kind": "line", "id": "cv-1", "layerId": "ly-1", "start": [0, 0, 0], "end": [1, 0, 0],
          "userStrings": { "role": "edge" } },
        { "kind": "arc", "id": "cv-2", "layerId": "ly-1", "center": [0.5, 0.5, 0],
          "radius": 0.25, "normal": [0, 0, 1], "xAxis": [1, 0, 0],
          "startAngle": 0, "endAngle": 6.283185307179586,
          "userStrings": { "role": "hole" } }
      ] },
    { "kind": "block-definition", "id": "blk-2", "layerId": "ly-1", "name": "Assembly",
      "objects": [
        { "kind": "block-instance", "id": "bin-1", "layerId": "ly-1", "definitionId": "blk-1",
          "transform": [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] }
      ] },
    { "kind": "block-instance", "id": "bin-2", "layerId": "ly-1", "definitionId": "blk-2",
      "transform": [1, 0, 0, 10, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      "userStrings": { "role": "instance" } },
    { "kind": "point", "id": "pt-1", "layerId": "ly-1", "point": [5, 5, 0],
      "userStrings": { "role": "marker" } },
    { "kind": "polyline", "id": "cv-3", "layerId": "ly-1",
      "vertices": [[0, 0, 0], [1, 1, 0], [2, 0, 0]], "closed": false,
      "style": { "name": "g-line" }, "userStrings": { "g": "line" } }
  ],
  "groups": [ { "id": "grp-1", "name": "Bracket", "objectIds": ["cv-3", "pt-1"] } ],
  "selectionSets": [ { "id": "sel-1", "name": "Preset", "objectIds": ["pt-1"] } ],
  "userStrings": { "site": "r5-fixture" }
}
JSON
"${BINARY}" --write-doc "${TMP_DIR}/doc.json" --out "${TMP_DIR}/doc.3dm" > "${TMP_DIR}/write.json"
check "write-doc summary：2 定义 / 2 实例 / 1 组 / 选择集 N/A" python3 - "${TMP_DIR}/write.json" <<'PY'
import json, sys
value = json.loads(open(sys.argv[1], encoding='utf-8').read())
assert value['blockDefinitions'] == 2, value
assert value['blockInstances'] == 2, value
assert value['groups'] == 1, value
assert value['selectionSets'] == 1, value
assert any('选择集' in w for w in value['warnings']), value['warnings']
assert value['skippedObjects'] == 0, value
print('ok')
PY
"${BINARY}" "${TMP_DIR}/doc.3dm" > "${TMP_DIR}/doc-read.ndjson"
check "重读：2 定义（嵌套保持）/ 1 组 / 变换/用户字符串/文档用户字符串一致" python3 - "${TMP_DIR}/doc-read.ndjson" <<'PY'
import json, sys
blocks = {}
groups = []
header = None
objects = {}
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'header':
        header = value
    if value.get('type') == 'block-definition':
        blocks[value['name']] = value
    if value.get('type') == 'group':
        groups.append(value)
    if value.get('type') == 'object':
        objects[value.get('kind')] = value
assert set(blocks) == {'Widget', 'Assembly'}, blocks
widget = blocks['Widget']
assembly = blocks['Assembly']
assert len(widget['objects']) == 2, widget
nested = assembly['objects'][0]
assert nested['kind'] == 'instance-reference'
assert nested['definitionId'] == widget['id']
assert nested['transform'][3] == 2
assert widget['userStrings'] == {'category': 'component'}, widget
assert {o.get('userStrings', {}).get('role') for o in widget['objects']} == {'edge', 'hole'}
assert header['layers'][0]['userStrings'] == {'discipline': 'structure'}, header['layers']
assert header['userStrings'] == {'site': 'r5-fixture'}, header
assert len(groups) == 1 and groups[0]['memberCount'] == 2, groups
assert objects['instance-reference']['transform'][3] == 10
assert objects['instance-reference']['userStrings'] == {'role': 'instance'}
assert objects['point']['userStrings'] == {'role': 'marker'}
assert objects['polyline']['style' if False else 'userStrings'] == {'g': 'line'}
print('ok')
PY

echo "== 4. 不透明用户数据（未知类）往返"
python3 - "${TMP_DIR}/doc.json" "${TMP_DIR}/doc-ud.json" <<'PY'
import json, sys
document = json.load(open(sys.argv[1], encoding='utf-8'))
document['objects'].append({
    'kind': 'point', 'id': 'pt-9', 'layerId': 'ly-1', 'point': [9, 9, 0],
    'userData': [{
        'pluginId': '11111111-1111-1111-1111-111111111111',
        'classId': '22222222-2222-2222-2222-222222222222',
        'dataBase64': 'AAECAw==',
    }],
})
json.dump(document, open(sys.argv[2], 'w', encoding='utf-8'))
PY
"${BINARY}" --write-doc "${TMP_DIR}/doc-ud.json" --out "${TMP_DIR}/doc-ud.3dm" > "${TMP_DIR}/write-ud.json"
check "未知类用户数据写回（summary.userDataOpaque=1）" python3 - "${TMP_DIR}/write-ud.json" <<'PY'
import json, sys
value = json.loads(open(sys.argv[1], encoding='utf-8').read())
assert value['userDataOpaque'] == 1, value
assert all('选择集' in w for w in value['warnings']), value['warnings']
print('ok')
PY
"${BINARY}" "${TMP_DIR}/doc-ud.3dm" > "${TMP_DIR}/doc-ud-read.ndjson"
check "重读后 base64/pluginId/classId 原样保留" python3 - "${TMP_DIR}/doc-ud-read.ndjson" <<'PY'
import json, sys
found = None
for line in open(sys.argv[1], encoding='utf-8'):
    value = json.loads(line)
    if value.get('type') == 'object' and value.get('userData'):
        found = value['userData']
assert found == [{
    'pluginId': '11111111-1111-1111-1111-111111111111',
    'classId': '22222222-2222-2222-2222-222222222222',
    'dataBase64': 'AAECAw==',
    'archiveVersion': 80,
}], found
print('ok')
PY

echo "OK: ${pass} 项检查通过"
