#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""原生 3dm → NDJSON sidecar（B 原型）。

为什么需要它：`rhino3dm` 的 **wasm** 路径受 4 GB 地址空间限制，1.73 GiB 文件
在 7.7 s 后 `Aborted()`；同一份文件用原生 Python `rhino3dm` 可以读（实测
68 s / 113,988 对象 / RSS 3.34 GB）。Node 侧只需要 ArchDocument 的对象层，
所以这里把“读 3dm + 提取几何”放在 Python 子进程里，用逐行 NDJSON 回传。

协议（与 `@building-in-one/bio-3dm-native` 的 `types.ts` 对应）：
  1. 首行 header：{type:'header', protocol, units, metersPerUnit, objectCount, layers}
  2. 每个可导入对象一行：{type:'object', kind, id, index, layerId, layerIndex, ...}
     坐标一律是**文件单位**（换算到米是 Node 侧的事）。
  3. 末行 done：{type:'done', warnings, stats}
  4. 硬失败：{type:'error', code, message} 后以非零码退出。

**不支持的几何不逐行输出**：1.73 GiB 文件有 10 万+ 个 Brep，逐行会把“跳过”
变成几十 MB 噪声。sidecar 只在 done.stats.skippedByKind 里给按 Rhino 类型汇总
的计数，Node 侧生成一条聚合 warning。这就是本脚本最重要的性能决定。

已知能力边界（报告里如实写）：
  - 原生 rhino3dm **没有** `Mesh.CreateFromBrep`，Brep 无法三角化，跳过；
  - Extrusion **不再跳过**：输出 `kind:'extrusion'` 行（外轮廓 + 向量 +
    封盖标志），由 Node 侧落成 `extrude-surface`；封盖与内层洞不伪造；
  - 只有“文件里已有 Mesh/曲线/点”能被导入；需要 Brep 的用户必须先在 Rhino
    里网格化；
  - 块（InstanceDefinition/InstanceReference）不支持，整块跳过。

用法：
    /tmp/bio-3dm-native-venv/bin/python import_3dm.py /path/to/model.3dm
"""

from __future__ import annotations

import json
import sys
import time
from collections import Counter

try:
    import rhino3dm
except Exception as import_error:  # pragma: no cover - 环境问题，不是几何逻辑
    # 仍然按协议输出一行 error，调用方（Node）能拿到可读原因而不是裸退出码。
    sys.stdout.write(
        json.dumps(
            {
                "type": "error",
                "code": "rhino3dm-missing",
                "message": "无法 import rhino3dm：%s。请先 pip install rhino3dm。" % import_error,
            },
            ensure_ascii=False,
        )
        + "\n"
    )
    sys.stdout.flush()
    sys.exit(3)


# 3dm UnitSystem → (1 单位 = 多少米, 短名)。与 bio-3dm/src/units.ts 的表一致；
# None/Unset/CustomUnits 不在表里 → 按米处理并在 Node 侧告警。
UNIT_TABLE = {
    "Meters": (1.0, "m"),
    "Millimeters": (0.001, "mm"),
    "Centimeters": (0.01, "cm"),
    "Decimeters": (0.1, "dm"),
    "Dekameters": (10.0, "dam"),
    "Hectometers": (100.0, "hm"),
    "Kilometers": (1000.0, "km"),
    "Megameters": (1e6, "Mm"),
    "Gigameters": (1e9, "Gm"),
    "Microns": (1e-6, "μm"),
    "Nanometers": (1e-9, "nm"),
    "Angstroms": (1e-10, "Å"),
    "Inches": (0.0254, "in"),
    "Feet": (0.3048, "ft"),
    "Yards": (0.9144, "yd"),
    "Miles": (1609.344, "mi"),
    "NauticalMiles": (1852.0, "nmi"),
    "Microinches": (2.54e-8, "μin"),
    "Mils": (2.54e-5, "mil"),
    "PrinterPoints": (0.0254 / 72, "pt"),
    "PrinterPicas": (0.0254 / 6, "pica"),
    "AstronomicalUnits": (1.495978707e11, "au"),
    "LightYears": (9.4607304725808e15, "ly"),
    "Parsecs": (3.0856775814913673e16, "pc"),
}


def emit(payload):
    """写一行 NDJSON 并立即 flush，让 Node 侧可以边读边映射。"""
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def fail(code, message, exit_code=2):
    emit({"type": "error", "code": code, "message": message})
    return exit_code


def point3(value):
    """Point3d/Point3f → [x, y, z]；不接受 None。"""
    return [float(value.X), float(value.Y), float(value.Z)]


def point4(value):
    """Point4d → 只取 xyz（NURBS 权重不写进 ArchDocument）。"""
    return [float(value.X), float(value.Y), float(value.Z)]


def vector3(value):
    return [float(value.X), float(value.Y), float(value.Z)]


def hex_color(color):
    """rhino3dm 颜色元组 (r,g,b,a) → '#RRGGBB'；越界/缺字段返回 None。"""
    try:
        r, g, b = int(color[0]), int(color[1]), int(color[2])
    except Exception:
        return None
    if any(channel < 0 or channel > 255 for channel in (r, g, b)):
        return None
    return "#%02X%02X%02X" % (r, g, b)


def unit_of(settings):
    """返回 (metersPerUnit 或 None, 短名)。None 表示无法识别（按米 + 告警）。"""
    unit_system = settings.ModelUnitSystem
    name = getattr(unit_system, "name", None)
    if name in UNIT_TABLE:
        factor, label = UNIT_TABLE[name]
        return factor, label
    return None, "unknown"


def layer_records(model, warnings):
    """图层表 → header.layers（顺序即 layerIndex 契约）。"""
    records = []
    # 与对象表同理：迭代比按下标访问快得多（图层数一般不多，但口径统一）。
    for index, layer in enumerate(model.Layers):
        try:
            layer_id = str(layer.Id) if layer.Id is not None else ""
            parent = layer.ParentLayerId
            parent_id = None
            if parent is not None:
                parent_text = str(parent)
                if parent_text != "00000000-0000-0000-0000-000000000000":
                    parent_id = parent_text
            records.append(
                {
                    "id": layer_id,
                    "name": str(layer.Name or ""),
                    "fullPath": str(getattr(layer, "FullPath", "") or layer.Name or ""),
                    "parentId": parent_id,
                    "color": hex_color(layer.Color),
                    "visible": bool(layer.Visible),
                    "locked": bool(layer.Locked),
                }
            )
        except Exception as error:
            # 图层下标必须保留：对象用 layerIndex 指回来，跳过会造成错位。
            warnings.append("第 %d 个图层读取失败（%s），已用占位图层" % (index + 1, error))
            records.append(
                {
                    "id": "",
                    "name": "图层 %d" % (index + 1),
                    "fullPath": "图层 %d" % (index + 1),
                    "parentId": None,
                    "color": None,
                    "visible": True,
                    "locked": False,
                }
            )
    return records


def curve_payload(geometry):
    """NurbsCurve → 最接近的精确表示。

    优先级（与 wasm 路径的语义一致）：
      1. degree-1 NURBS 的 `TryGetPolyline`：精确折线；
      2. `TryGetCircle`：精确整圆（OpenNURBS 只对真正的圆返回有效值）；
      3. `TryGetArc`：精确弧（文件里的圆弧常以 NURBS 保存）；
      4. 其余：控制点当样条拟合点（**近似**，Node 侧会追加一条聚合告警）。

    椭圆不走 `TryGetEllipse`：rhino3dm 8.35 的 Python Ellipse 没有构造器、
    字段也不稳定；退化成控制点样条比伪造一个 ellipse 更诚实。
    """
    polyline = geometry.TryGetPolyline()
    if polyline is not None and polyline.Count >= 2:
        return {
            "kind": "polyline",
            "points": [point3(polyline[i]) for i in range(polyline.Count)],
            "closed": bool(geometry.IsClosed),
        }
    circle = geometry.TryGetCircle()
    if circle is not None and circle.IsValid:
        return {
            "kind": "circle",
            "center": point3(circle.Center),
            "normal": vector3(circle.Normal),
            "radius": float(circle.Radius),
        }
    arc = geometry.TryGetArc()
    if arc is not None and arc.IsValid:
        return {
            "kind": "arc",
            "start": point3(arc.StartPoint),
            "through": point3(arc.MidPoint),
            "end": point3(arc.EndPoint),
        }
    return {
        "kind": "spline",
        "points": [point4(geometry.Points[i]) for i in range(len(geometry.Points))],
        "closed": bool(geometry.IsClosed),
    }


def arc_curve_payload(geometry):
    """ArcCurve → 整圆或三点弧。"""
    arc = geometry.Arc
    if not arc.IsValid:
        return None
    if bool(getattr(geometry, "IsCompleteCircle", False)):
        return {
            "kind": "circle",
            "center": point3(arc.Center),
            "normal": vector3(arc.Plane.ZAxis),
            "radius": float(arc.Radius),
        }
    return {
        "kind": "arc",
        "start": point3(arc.StartPoint),
        "through": point3(arc.MidPoint),
        "end": point3(arc.EndPoint),
    }


def mesh_payload(geometry):
    """Mesh → 扁平顶点/索引（四边形按 (a,b,c)+(a,c,d) 拆成三角形）。

    `Mesh.Faces[i]` 在 Python 里返回 4 元组：三角形是 (a,b,c,c)，四边形是
    (a,b,c,d)；这个“第 4 位是否等于第 3 位”的判据与 wasm 路径一致。
    """
    vertex_count = len(geometry.Vertices)
    face_count = len(geometry.Faces)
    if vertex_count < 3 or face_count < 1:
        return None
    positions = []
    for index in range(vertex_count):
        positions.extend(point3(geometry.Vertices[index]))
    indices = []
    for index in range(face_count):
        face = geometry.Faces[index]
        a, b, c, d = int(face[0]), int(face[1]), int(face[2]), int(face[3])
        indices.extend((a, b, c))
        if d != c:
            indices.extend((a, c, d))
    normals = None
    normal_count = len(geometry.Normals)
    if normal_count == vertex_count:
        normals = []
        for index in range(normal_count):
            normals.extend(vector3(geometry.Normals[index]))
    return {
        "kind": "mesh",
        "positions": positions,
        "indices": indices,
        "normals": normals,
    }


def geometry_payload(geometry):
    """按 Rhino 类型分派；不支持的返回 None（由调用方计入 skippedByKind）。"""
    type_name = type(geometry).__name__
    if type_name == "Point":
        return {"kind": "point", "point": point3(geometry.Location)}
    if type_name == "LineCurve":
        line = geometry.Line
        return {"kind": "line", "start": point3(line.From), "end": point3(line.To)}
    if type_name == "PolylineCurve":
        points = [point3(geometry.Point(i)) for i in range(geometry.PointCount)]
        return {"kind": "polyline", "points": points, "closed": bool(geometry.IsClosed)}
    if type_name == "ArcCurve":
        return arc_curve_payload(geometry)
    if type_name == "NurbsCurve":
        return curve_payload(geometry)
    if type_name == "Mesh":
        return mesh_payload(geometry)
    return None


def extrusion_payload(geometry):
    """Extrusion → 外层 3D 轮廓 + 拉伸向量 + 封盖标志。

    轮廓取 index 0（外层）；内层洞（ProfileCount > 1）不展开，随
    `profileCount` 回传，Node 侧按它告警而不是静默丢洞。

    `profile` 与普通曲线行同构，优先复用 `geometry_payload`。PolyCurve 等没有
    专用分支的轮廓退到 `ToNurbsCurve()` 再分类；这样 C++ / Python 两个后端与
    wasm 路径都走同一套“曲线行”映射，Node 侧不需要 extrusion 专用曲线逻辑。

    任何字段读不到都返回 None：调用方计入 skippedByKind，不输出半条记录。
    """
    try:
        profile_count = int(getattr(geometry, "ProfileCount", 0) or 0)
        if profile_count < 1:
            return None
        profile_curve = geometry.Profile3d(0, 0.0)
        if profile_curve is None:
            return None
        profile = geometry_payload(profile_curve)
        if profile is None:
            profile_curve = profile_curve.ToNurbsCurve()
            if profile_curve is None:
                return None
            profile = curve_payload(profile_curve)
        start = geometry.PathStart
        end = geometry.PathEnd
        vector = [
            float(end.X - start.X),
            float(end.Y - start.Y),
            float(end.Z - start.Z),
        ]
        return {
            "kind": "extrusion",
            "profile": profile,
            "vector": vector,
            "cappedTop": bool(geometry.IsCappedAtTop),
            "cappedBottom": bool(geometry.IsCappedAtBottom),
            "profileCount": profile_count,
        }
    except Exception:
        # 单个坏 Extrusion 不阻断整份文件；调用方按 skipped 计数并聚合告警。
        return None


def object_attributes(attributes):
    """对象级样式：只回传 ArchDocument 认识的字段。"""
    payload = {}
    name = getattr(attributes, "Name", None)
    if isinstance(name, str) and name.strip() != "":
        payload["name"] = name
    try:
        if attributes.ColorSource == rhino3dm.ObjectColorSource.ColorFromObject:
            color = hex_color(attributes.ObjectColor)
            if color is not None:
                payload["color"] = color
    except Exception:
        pass
    try:
        if attributes.Visible is False:
            payload["visible"] = False
    except Exception:
        pass
    try:
        if attributes.Mode == rhino3dm.ObjectMode.Locked:
            payload["locked"] = True
    except Exception:
        pass
    return payload


def max_rss_bytes():
    """进程峰值 RSS（Linux 的 ru_maxrss 单位是 KB，macOS 是字节）。"""
    try:
        import resource

        value = int(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss)
        return value if sys.platform == "darwin" else value * 1024
    except Exception:
        return 0


def main(argv):
    if len(argv) != 2:
        return fail(
            "usage",
            "用法：import_3dm.py <file.3dm>（只接受一个路径参数）",
        )
    path = argv[1]
    started = time.monotonic()

    try:
        model = rhino3dm.File3dm.Read(path)
    except Exception as error:
        return fail("read-failed", "rhino3dm 读取 3dm 失败：%s" % error)
    if model is None:
        return fail(
            "read-failed",
            "不是有效的 3dm 文件，或 rhino3dm 无法解析该版本：%s" % path,
        )

    warnings = []
    meters_per_unit, unit_label = unit_of(model.Settings)
    layers = layer_records(model, warnings)
    object_count = len(model.Objects)

    emit(
        {
            "type": "header",
            "protocol": 1,
            "units": unit_label,
            "metersPerUnit": meters_per_unit,
            "objectCount": object_count,
            "layers": layers,
        }
    )

    skipped = Counter()
    imported = 0
    failed = 0
    # 必须用迭代而不是 `model.Objects[i]`：Python 绑定的按下标访问是 O(n) 级
    # 的慢路径（实测 1000 个对象 23 s），而迭代是 5000 个 0.13 s。
    for index, obj in enumerate(model.Objects):
        try:
            attributes = obj.Attributes
            # 块定义内部的几何会在顶层对象表里再出现一次；不跳过会和块实例
            # 重复，且 3dm 块本身不支持（wasm 路径同样跳过）。
            if bool(getattr(attributes, "IsInstanceDefinitionObject", False)):
                skipped["InstanceDefinitionObject"] += 1
                continue
            geometry = obj.Geometry
            if geometry is None:
                failed += 1
                continue
            type_name = type(geometry).__name__
            if type_name in ("Brep", "PolyCurve", "InstanceReference"):
                # Brep：原生库没有三角化；PolyCurve/块实例：暂不支持。
                skipped[type_name] += 1
                continue
            if type_name == "Extrusion":
                # 挤出对象落成 extrude-surface：外轮廓 + 向量；封盖/内层洞由
                # Node 侧告警（文档 extrude-surface 没有封盖/洞语义）。
                payload = extrusion_payload(geometry)
            else:
                payload = geometry_payload(geometry)
            if payload is None:
                skipped[type_name] += 1
                continue
            layer_index = int(attributes.LayerIndex)
            layer_id = ""
            if 0 <= layer_index < len(layers):
                layer_id = layers[layer_index]["id"]
            record = {
                "type": "object",
                "kind": payload.pop("kind"),
                "id": str(getattr(attributes, "Id", "") or ""),
                "index": index + 1,
                "layerId": layer_id,
                "layerIndex": layer_index,
            }
            record.update(object_attributes(attributes))
            record.update(payload)
            emit(record)
            imported += 1
        except Exception:
            # 单个对象损坏不阻断整份文件：Node 侧按 failedObjects 聚合告警。
            failed += 1

    emit(
        {
            "type": "done",
            "warnings": warnings,
            "stats": {
                "objectCount": object_count,
                "importedObjects": imported,
                "failedObjects": failed,
                "skippedByKind": dict(skipped),
                "layerCount": len(layers),
                "unitSystem": unit_label,
                "elapsedMs": int((time.monotonic() - started) * 1000),
                "maxRssBytes": max_rss_bytes(),
            },
        }
    )
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
