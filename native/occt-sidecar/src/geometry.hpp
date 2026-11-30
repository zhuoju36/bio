/**
 * 最小几何操作的 C++ 接口（K2）。
 *
 * 与协议/会话解耦：这里只接 OCCT，输入是已校验/半校验的参数，输出是
 * 协议 JSON。会话分配 id、资源上限、错误码映射都在 `sidecar.cpp`。
 */

#pragma once

#include <nlohmann/json.hpp>

#include <array>
#include <string>

#include <Geom_BSplineSurface.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>

namespace bio::occt {

using json = nlohmann::json;

/** 默认弦高（米）：SI 单位下取 1 cm，视觉/面积都够用。 */
constexpr double kDefaultDeflection = 0.01;

/** 网格化结果：形状句柄留在会话里，payload 返回给客户端。 */
struct ShapeTessellation {
  TopoDS_Shape shape;
  json payload;
};

/** 长方体网格化（含精确面积/体积/包围盒）。 */
ShapeTessellation tessellateBox(const std::array<double, 3>& size,
                   const std::array<double, 3>& origin,
                   double deflection,
                   int maxTriangles,
                   const std::string& shapeId);

/** 球体网格化（含精确面积/体积/包围盒）。 */
ShapeTessellation tessellateSphere(double radius,
                      const std::array<double, 3>& center,
                      double deflection,
                      int maxTriangles,
                      const std::string& shapeId);

/** 长方体 12 条棱统一倒圆角后网格化。 */
ShapeTessellation tessellateFilletBox(const std::array<double, 3>& size,
                         const std::array<double, 3>& origin,
                         double radius,
                         double deflection,
                         int maxTriangles,
                         const std::string& shapeId);

/** 由极点/权值构造 clamped B 样条曲面（节点由本函数生成）。 */
Handle(Geom_BSplineSurface) makeBsplineSurface(const json& poles,
                                               const json* weights,
                                               int degreeU,
                                               int degreeV);

/** 曲面 → 控制网 JSON（`readSurfaceControlNet` / `setSurfacePole` 的返回）。 */
json controlNetJson(const std::string& surfaceId,
                    const Handle(Geom_BSplineSurface)& surface);

/** 改一个极点（0 基 u/v）；越界由 OCCT 抛异常，上层映射为参数错误。 */
void setSurfacePole(const Handle(Geom_BSplineSurface)& surface,
                    int u,
                    int v,
                    const std::array<double, 3>& point);

/** 从未修剪曲面建面（自然参数范围）。 */
TopoDS_Face makeFaceFromSurface(const Handle(Geom_BSplineSurface)& surface,
                                double tolerance);

/** 面网格化结果（`rebuildFace`）。 */
ShapeTessellation tessellateFace(const TopoDS_Face& face,
                    double deflection,
                    int maxTriangles,
                    const std::string& shapeId,
                    const std::string& faceId);

/**
 * 三角网格 → 多面 B-Rep（MeshToNURBS 的最小路径）。
 *
 * 每个三角形建一张平面 face（`BRepBuilderAPI_MakePolygon` +
 * `BRepBuilderAPI_MakeFace`），再按容差 `BRepBuilderAPI_Sewing` 缝成一张
 * shell；`mergeCoplanar=true` 时用 `ShapeUpgrade_UnifySameDomain` 把同一
 * 平面上的相邻三角形并成一张面。闭合 shell 提升为 Solid（可算体积）。
 *
 * 结果包含 OCCT BREP 字节（base64）、面/边/顶点计数、逐面面积、边折线、
 * 显示网格与 `valid`（`BRepCheck_Analyzer`）。写出的字节在返回前会用
 * `BRepTools::Read` 读回并比对，保证调用方拿到的快照可被 OCCT 重新打开。
 */
struct MeshBrepResult {
  TopoDS_Shape shape;
  json payload;
};

MeshBrepResult meshToBrep(const json& mesh,
                          bool mergeCoplanar,
                          double tolerance,
                          double deflection,
                          int maxTriangles,
                          const std::string& shapeId);

}  // namespace bio::occt
