#!/usr/bin/env python3
"""比较两次 `--breps-topology` 输出的 R3 类型化字段。

用法：
  compare_typed.py <before.ndjson> <after.ndjson> [绝对容差]

只比较与类型相关的字段：
  - `topology.curves[].curveType` / `typedCurve`；
  - `topology.edges[].typedDomain`；
  - `topology.trims[].curve2d.curveType` / `typedCurve`；
  - `faces[].loops[].trims[].curve2d/edge3d` 的 `curveType` / `typedCurve`（旧
    faces 通道也带同一份类型字段）。

NURBS 数值不在这里比（`compare_topology.py` 负责）；本脚本回答“类型有没有
在 3dm → JSON → 3dm 的往返里丢失或漂移”。
"""

import json
import sys


TYPED_KEYS = ("curveType", "typedCurve", "typedDomain")


def load_breps(path):
    breps = []
    with open(path, "r", encoding="utf-8") as stream:
        for line in stream:
            line = line.strip()
            if not line:
                continue
            value = json.loads(line)
            if isinstance(value, dict) and value.get("kind") == "brep":
                breps.append(value)
    return breps


def compare(path, left, right, tolerance, diffs, limit=20):
    if len(diffs) >= limit:
        return
    if isinstance(left, dict) and isinstance(right, dict):
        for key in sorted(set(left) | set(right)):
            if key not in TYPED_KEYS:
                continue
            if key not in left:
                diffs.append(f"{path}.{key}: 仅重读结果有")
            elif key not in right:
                diffs.append(f"{path}.{key}: 仅原始结果有")
            else:
                compare(f"{path}.{key}", left[key], right[key], tolerance, diffs, limit)
        return
    if isinstance(left, list) and isinstance(right, list):
        if len(left) != len(right):
            diffs.append(f"{path}: 长度 {len(left)} vs {len(right)}")
            return
        for index, (a, b) in enumerate(zip(left, right)):
            compare(f"{path}[{index}]", a, b, tolerance, diffs, limit)
        return
    if isinstance(left, (int, float)) and isinstance(right, (int, float)):
        if abs(left - right) > tolerance:
            diffs.append(f"{path}: {left!r} vs {right!r}（Δ={abs(left - right):.6g}）")
        return
    if left != right:
        diffs.append(f"{path}: {left!r} vs {right!r}")


def main():
    if len(sys.argv) not in (3, 4):
        print(__doc__, file=sys.stderr)
        return 2
    tolerance = float(sys.argv[3]) if len(sys.argv) == 4 else 1e-12
    before = load_breps(sys.argv[1])
    after = load_breps(sys.argv[2])
    if len(before) != len(after):
        print(f"FAIL: Brep 数 {len(before)} vs {len(after)}")
        return 1
    failures = 0
    typed_count = 0
    for index, (left, right) in enumerate(zip(before, after)):
        diffs = []
        compare(f"brep[{index}].topology", left.get("topology") or {},
                right.get("topology") or {}, tolerance, diffs)
        compare(f"brep[{index}].faces", left.get("faces") or [],
                right.get("faces") or [], tolerance, diffs)
        for curve in (left.get("topology") or {}).get("curves", []):
            if curve.get("curveType"):
                typed_count += 1
        if diffs:
            failures += 1
            print(f"FAIL brep[{index}]:")
            for diff in diffs:
                print("   ", diff)
    if failures:
        print(f"FAIL: {failures}/{len(before)} 个 Brep 类型字段不一致")
        return 1
    print(f"OK: {len(before)} 个 Brep 类型字段一致（{typed_count} 条 typed 曲线，"
          f"容差 {tolerance:g}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
