#!/usr/bin/env python3
"""比较 sidecar `--breps-topology` 的 Brep 行（原始 vs 写回后重读）。

用法：
  compare_topology.py <original.ndjson> <roundtrip.ndjson> [绝对容差]

只比较 `kind:"brep"` 行的 `topology` 对象；缺失的顶点/边/trim 容差按写回
缺省 1e-6 归一化（sidecar 对 ON_UNSET_VALUE 会省略 tolerance 字段）。
"""

import json
import sys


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


def normalize(topology):
    topology = json.loads(json.dumps(topology))
    for vertex in topology.get("vertices", []):
        vertex.setdefault("tolerance", 1e-6)
    for edge in topology.get("edges", []):
        edge.setdefault("tolerance", 1e-6)
    for trim in topology.get("trims", []):
        trim.setdefault("tolerance", 1e-6)
    return topology


def compare(path, left, right, tolerance, diffs, limit=20):
    if len(diffs) >= limit:
        return
    if isinstance(left, dict) and isinstance(right, dict):
        for key in sorted(set(left) | set(right)):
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
    original = load_breps(sys.argv[1])
    roundtrip = load_breps(sys.argv[2])
    if len(original) != len(roundtrip):
        print(f"FAIL: Brep 数 {len(original)} vs {len(roundtrip)}")
        return 1
    failures = 0
    for index, (left, right) in enumerate(zip(original, roundtrip)):
        if not left.get("topology") or not right.get("topology"):
            print(f"FAIL brep[{index}]: 缺少 topology（输入需用 --breps-topology 导出）")
            failures += 1
            continue
        left_topology = normalize(left["topology"])
        right_topology = normalize(right["topology"])
        diffs = []
        compare("topology", left_topology, right_topology, tolerance, diffs)
        if diffs:
            failures += 1
            print(f"FAIL brep[{index}]:")
            for diff in diffs:
                print("   ", diff)
    if failures:
        print(f"FAIL: {failures}/{len(original)} 个 Brep 不一致")
        return 1
    print(f"OK: {len(original)} 个 Brep topology 一致（容差 {tolerance:g}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
