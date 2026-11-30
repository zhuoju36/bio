/**
 * 最小几何操作：OCCT → 协议 JSON（K2）。
 *
 * 这里只做"能算出来"的事：箱/球/倒圆角、B 样条控制网、未修剪面。所有结果都
 * 带上精确面积/体积（`GProp`）与包围盒（`BRepBndLib`），客户端不靠网格反算。
 *
 * 网格约定：
 * - 每个面独立追加顶点（不去重），`faceOfTriangle` 记录 0 基 faceIndex；
 * - normals 按三角形叉积累加到顶点后归一化（面朝外；REVERSED 面取反）；
 * - 顶点/下标使用 double 输出，客户端转 Float32Array/Uint32Array。
 */

#include "geometry.hpp"

#include "errors.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GProp_GProps.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Poly_Triangle.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColStd_Array2OfReal.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_DataMapOfShapeInteger.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Shell.hxx>
#include <gp_Pnt.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <limits>
#include <sstream>
#include <string>
#include <vector>

namespace bio::occt {
namespace {

struct Bounds {
  double min[3];
  double max[3];
};

gp_Pnt toPnt(const std::array<double, 3>& point) {
  return gp_Pnt(point[0], point[1], point[2]);
}

void requireFinite(double value, const std::string& what) {
  if (!std::isfinite(value)) {
    fail("sidecar-invalid-parameter", what + " 必须是有限数值。");
  }
}

void requirePositive(double value, const std::string& what) {
  if (!std::isfinite(value) || value <= 0) {
    fail("sidecar-invalid-parameter", what + " 必须是正有限数。");
  }
}

void requireDeflection(double deflection) {
  requirePositive(deflection, "deflection");
  if (deflection > 1.0e3) {
    fail("sidecar-invalid-parameter", "deflection 过大（> 1000 m），请检查单位。");
  }
}

Bounds computeBounds(const TopoDS_Shape& shape) {
  Bnd_Box box;
  BRepBndLib::AddOptimal(shape, box, Standard_False, Standard_False);
  if (box.IsVoid()) {
    fail("sidecar-operation-failed", "无法计算包围盒（形状为空或退化）。");
  }
  Bounds bounds{};
  box.Get(bounds.min[0], bounds.min[1], bounds.min[2], bounds.max[0], bounds.max[1], bounds.max[2]);
  return bounds;
}

double surfaceArea(const TopoDS_Shape& shape) {
  GProp_GProps props;
  BRepGProp::SurfaceProperties(shape, props);
  const double area = props.Mass();
  if (!std::isfinite(area) || area < 0) {
    fail("sidecar-operation-failed", "面积积分得到非法值。");
  }
  return area;
}

double volumeOf(const TopoDS_Shape& shape) {
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props);
  const double volume = props.Mass();
  if (!std::isfinite(volume) || volume < 0) {
    fail("sidecar-operation-failed", "体积积分得到非法值。");
  }
  return volume;
}

json boundsJson(const Bounds& bounds) {
  return {
      {"min", json::array({bounds.min[0], bounds.min[1], bounds.min[2]})},
      {"max", json::array({bounds.max[0], bounds.max[1], bounds.max[2]})},
  };
}

/**
 * 三角剖分 → 协议 mesh。
 *
 * 先量三角形数再分配：超过上限立刻失败，不等到 OOM。`faceOfTriangle` 与
 * `indices` 按面追加，二者长度必须自洽（客户端会再校验一次）。
 */
struct MeshResult {
  json mesh;
  int faceCount;
};

MeshResult buildMesh(const TopoDS_Shape& shape, double deflection, int maxTriangles) {
  requireDeflection(deflection);
  BRepMesh_IncrementalMesh mesher(shape, deflection, Standard_False, 0.5, Standard_False);
  if (!mesher.IsDone()) {
    fail("sidecar-operation-failed", "BRepMesh 三角剖分失败（形状可能退化）。");
  }

  std::vector<double> positions;
  std::vector<double> normals;
  std::vector<std::uint32_t> indices;
  std::vector<std::uint32_t> faceOfTriangle;
  std::vector<double> accumulatedNormals;

  std::int64_t estimatedTriangles = 0;
  int faceCount = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(explorer.Current());
    TopLoc_Location location;
    const Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(face, location);
    if (triangulation.IsNull()) {
      fail("sidecar-operation-failed", "三角剖分后仍有面没有网格（OCCT 内部不一致）。");
    }
    estimatedTriangles += triangulation->NbTriangles();
    if (estimatedTriangles > maxTriangles) {
      fail("sidecar-limit-exceeded",
           "网格三角形数超过上限 " + std::to_string(maxTriangles) + "；请降低细分。");
    }

    const gp_Trsf& transform = location.Transformation();
    const auto base = static_cast<std::uint32_t>(positions.size() / 3);
    for (int node = 1; node <= triangulation->NbNodes(); ++node) {
      const gp_Pnt point = triangulation->Node(node).Transformed(transform);
      positions.push_back(point.X());
      positions.push_back(point.Y());
      positions.push_back(point.Z());
      normals.push_back(0.0);
      normals.push_back(0.0);
      normals.push_back(0.0);
    }
    accumulatedNormals.resize(normals.size(), 0.0);

    const bool reversed = face.Orientation() == TopAbs_REVERSED;
    for (int triangleIndex = 1; triangleIndex <= triangulation->NbTriangles(); ++triangleIndex) {
      const Poly_Triangle triangle = triangulation->Triangle(triangleIndex);
      int n1 = 1;
      int n2 = 2;
      int n3 = 3;
      triangle.Get(n1, n2, n3);
      const auto i1 = base + static_cast<std::uint32_t>(n1 - 1);
      const auto i2 = base + static_cast<std::uint32_t>(n2 - 1);
      const auto i3 = base + static_cast<std::uint32_t>(n3 - 1);
      indices.push_back(i1);
      indices.push_back(i2);
      indices.push_back(i3);
      faceOfTriangle.push_back(static_cast<std::uint32_t>(faceCount));

      const gp_Pnt p1 = triangulation->Node(n1).Transformed(transform);
      const gp_Pnt p2 = triangulation->Node(n2).Transformed(transform);
      const gp_Pnt p3 = triangulation->Node(n3).Transformed(transform);
      gp_Vec normal = gp_Vec(p1, p2).Crossed(gp_Vec(p1, p3));
      if (reversed) normal.Reverse();
      const double nx = normal.X();
      const double ny = normal.Y();
      const double nz = normal.Z();
      const std::uint32_t local[3] = {i1, i2, i3};
      for (const std::uint32_t vertex : local) {
        const std::size_t offset = static_cast<std::size_t>(vertex) * 3;
        accumulatedNormals[offset] += nx;
        accumulatedNormals[offset + 1] += ny;
        accumulatedNormals[offset + 2] += nz;
      }
    }
    if (accumulatedNormals.size() != normals.size()) {
      accumulatedNormals.resize(normals.size(), 0.0);
    }
    ++faceCount;
  }

  if (positions.empty() || indices.empty()) {
    fail("sidecar-operation-failed", "形状没有生成任何三角形。");
  }

  for (std::size_t index = 0; index < normals.size(); index += 3) {
    const double nx = accumulatedNormals[index];
    const double ny = accumulatedNormals[index + 1];
    const double nz = accumulatedNormals[index + 2];
    const double length = std::sqrt(nx * nx + ny * ny + nz * nz);
    if (length > 0) {
      normals[index] = nx / length;
      normals[index + 1] = ny / length;
      normals[index + 2] = nz / length;
    } else {
      normals[index] = 0.0;
      normals[index + 1] = 0.0;
      normals[index + 2] = 1.0;
    }
  }

  return {
      {
          {"positions", positions},
          {"normals", normals},
          {"indices", indices},
          {"faceOfTriangle", faceOfTriangle},
      },
      faceCount,
  };
}

json tessellationResult(const TopoDS_Shape& shape,
                        double deflection,
                        bool withVolume,
                        int maxTriangles,
                        const std::string& shapeId) {
  MeshResult meshed = buildMesh(shape, deflection, maxTriangles);
  const Bounds bounds = computeBounds(shape);
  const std::size_t triangleCount = static_cast<std::size_t>(meshed.mesh["indices"].size()) / 3;
  json result = {
      {"shapeId", shapeId},
      {"faceCount", meshed.faceCount},
      {"triangleCount", triangleCount},
      {"mesh", std::move(meshed.mesh)},
      {"bounds", boundsJson(bounds)},
      {"area", surfaceArea(shape)},
  };
  if (withVolume) {
    result["volume"] = volumeOf(shape);
  }
  return result;
}

/** clamped 均匀节点：端点重数 degree+1，内部节点重数 1。 */
struct KnotSpec {
  std::vector<double> values;
  std::vector<int> multiplicities;
};

KnotSpec clampedKnots(int poleCount, int degree) {
  KnotSpec spec;
  spec.values.push_back(0.0);
  spec.multiplicities.push_back(degree + 1);
  const int internal = poleCount - degree - 1;
  for (int index = 1; index <= internal; ++index) {
    spec.values.push_back(static_cast<double>(index) / static_cast<double>(internal + 1));
    spec.multiplicities.push_back(1);
  }
  spec.values.push_back(1.0);
  spec.multiplicities.push_back(degree + 1);
  return spec;
}

std::array<double, 3> parsePole(const json& value, const std::string& what) {
  if (!value.is_array() || value.size() != 3) {
    fail("sidecar-invalid-parameter", what + " 必须是 3 个数值的数组。");
  }
  std::array<double, 3> point{};
  for (std::size_t index = 0; index < 3; ++index) {
    const auto& item = value[index];
    if (!item.is_number()) {
      fail("sidecar-invalid-parameter", what + " 含非数值分量。");
    }
    point[index] = item.get<double>();
    requireFinite(point[index], what);
  }
  return point;
}

}  // namespace

ShapeTessellation tessellateBox(const std::array<double, 3>& size,
                   const std::array<double, 3>& origin,
                   double deflection,
                   int maxTriangles,
                   const std::string& shapeId) {
  for (const double value : size) requirePositive(value, "size");
  for (const double value : origin) requireFinite(value, "origin");
  requireDeflection(deflection);
  const TopoDS_Shape shape =
      BRepPrimAPI_MakeBox(toPnt(origin), size[0], size[1], size[2]).Shape();
  return {shape, tessellationResult(shape, deflection, true, maxTriangles, shapeId)};
}

ShapeTessellation tessellateSphere(double radius,
                      const std::array<double, 3>& center,
                      double deflection,
                      int maxTriangles,
                      const std::string& shapeId) {
  requirePositive(radius, "radius");
  for (const double value : center) requireFinite(value, "center");
  requireDeflection(deflection);
  const TopoDS_Shape shape = BRepPrimAPI_MakeSphere(toPnt(center), radius).Shape();
  return {shape, tessellationResult(shape, deflection, true, maxTriangles, shapeId)};
}

ShapeTessellation tessellateFilletBox(const std::array<double, 3>& size,
                         const std::array<double, 3>& origin,
                         double radius,
                         double deflection,
                         int maxTriangles,
                         const std::string& shapeId) {
  for (const double value : size) requirePositive(value, "size");
  for (const double value : origin) requireFinite(value, "origin");
  requirePositive(radius, "radius");
  requireDeflection(deflection);
  const double smallest = std::min({size[0], size[1], size[2]});
  if (radius >= smallest / 2.0) {
    fail("sidecar-invalid-parameter",
         "radius 必须小于最小边长的 1/2（否则相邻圆角相互吞并，OCCT 无法构建）。");
  }

  const TopoDS_Shape box =
      BRepPrimAPI_MakeBox(toPnt(origin), size[0], size[1], size[2]).Shape();
  BRepFilletAPI_MakeFillet fillet(box);
  int edgeCount = 0;
  for (TopExp_Explorer explorer(box, TopAbs_EDGE); explorer.More(); explorer.Next()) {
    fillet.Add(radius, TopoDS::Edge(explorer.Current()));
    ++edgeCount;
  }
  if (edgeCount == 0) {
    fail("sidecar-operation-failed", "长方体没有可倒圆角的棱。");
  }
  fillet.Build();
  if (!fillet.IsDone()) {
    fail("sidecar-operation-failed",
         "倒圆角失败（OCCT BRepFilletAPI 未完成）；请减小 radius 或检查尺寸。");
  }
  const TopoDS_Shape shape = fillet.Shape();
  return {shape, tessellationResult(shape, deflection, true, maxTriangles, shapeId)};
}

Handle(Geom_BSplineSurface) makeBsplineSurface(const json& poles,
                                               const json* weights,
                                               int degreeU,
                                               int degreeV) {
  if (!poles.is_array() || poles.empty()) {
    fail("sidecar-invalid-parameter", "poles 必须是非空的二维数组 poles[u][v]。");
  }
  const int rows = static_cast<int>(poles.size());
  if (!poles[0].is_array() || poles[0].empty()) {
    fail("sidecar-invalid-parameter", "poles[0] 必须是非空的 Vec3 数组。");
  }
  const int columns = static_cast<int>(poles[0].size());
  if (rows < 2 || columns < 2) {
    fail("sidecar-invalid-parameter", "poles 至少 2 行 × 2 列。");
  }
  if (rows > 64 || columns > 64) {
    fail("sidecar-limit-exceeded", "poles 行列数不能超过 64。");
  }
  if (degreeU < 1 || degreeU > 25 || rows < degreeU + 1) {
    fail("sidecar-invalid-parameter", "degreeU 必须在 1..25 且小于 poles 行数。");
  }
  if (degreeV < 1 || degreeV > 25 || columns < degreeV + 1) {
    fail("sidecar-invalid-parameter", "degreeV 必须在 1..25 且小于 poles 列数。");
  }

  TColgp_Array2OfPnt poleArray(1, rows, 1, columns);
  for (int u = 0; u < rows; ++u) {
    if (!poles[u].is_array() || static_cast<int>(poles[u].size()) != columns) {
      fail("sidecar-invalid-parameter", "poles 第 " + std::to_string(u) + " 行列数不一致。");
    }
    for (int v = 0; v < columns; ++v) {
      poleArray.SetValue(u + 1, v + 1, toPnt(parsePole(
                                        poles[u][v], "poles[" + std::to_string(u) + "][" +
                                                         std::to_string(v) + "]")));
    }
  }

  const KnotSpec uknotsSpec = clampedKnots(rows, degreeU);
  const KnotSpec vknotsSpec = clampedKnots(columns, degreeV);
  TColStd_Array1OfReal uknots(1, static_cast<int>(uknotsSpec.values.size()));
  TColStd_Array1OfInteger umults(1, static_cast<int>(uknotsSpec.multiplicities.size()));
  TColStd_Array1OfReal vknots(1, static_cast<int>(vknotsSpec.values.size()));
  TColStd_Array1OfInteger vmults(1, static_cast<int>(vknotsSpec.multiplicities.size()));
  for (int index = 0; index < static_cast<int>(uknotsSpec.values.size()); ++index) {
    uknots.SetValue(index + 1, uknotsSpec.values[index]);
    umults.SetValue(index + 1, uknotsSpec.multiplicities[index]);
  }
  for (int index = 0; index < static_cast<int>(vknotsSpec.values.size()); ++index) {
    vknots.SetValue(index + 1, vknotsSpec.values[index]);
    vmults.SetValue(index + 1, vknotsSpec.multiplicities[index]);
  }

  if (weights == nullptr) {
    return new Geom_BSplineSurface(poleArray, uknots, vknots, umults, vmults, degreeU, degreeV,
                                   Standard_False, Standard_False);
  }
  if (!weights->is_array() || static_cast<int>(weights->size()) != rows) {
    fail("sidecar-invalid-parameter", "weights 行数必须等于 poles 行数。");
  }
  TColStd_Array2OfReal weightArray(1, rows, 1, columns);
  for (int u = 0; u < rows; ++u) {
    if (!(*weights)[u].is_array() || static_cast<int>((*weights)[u].size()) != columns) {
      fail("sidecar-invalid-parameter", "weights 第 " + std::to_string(u) + " 行列数不一致。");
    }
    for (int v = 0; v < columns; ++v) {
      if (!(*weights)[u][v].is_number()) {
        fail("sidecar-invalid-parameter", "weights 含非数值分量。");
      }
      const double weight = (*weights)[u][v].get<double>();
      if (!std::isfinite(weight) || weight <= 0) {
        fail("sidecar-invalid-parameter", "weights 必须为正有限数。");
      }
      weightArray.SetValue(u + 1, v + 1, weight);
    }
  }
  return new Geom_BSplineSurface(poleArray, weightArray, uknots, vknots, umults, vmults, degreeU,
                                 degreeV, Standard_False, Standard_False);
}

json controlNetJson(const std::string& surfaceId,
                    const Handle(Geom_BSplineSurface)& surface) {
  if (surface.IsNull()) {
    fail("sidecar-shape-not-found", "曲面句柄为空。");
  }
  const TColgp_Array2OfPnt& poles = surface->Poles();
  json poleRows = json::array();
  for (int u = poles.LowerRow(); u <= poles.UpperRow(); ++u) {
    json row = json::array();
    for (int v = poles.LowerCol(); v <= poles.UpperCol(); ++v) {
      const gp_Pnt& point = poles.Value(u, v);
      row.push_back(json::array({point.X(), point.Y(), point.Z()}));
    }
    poleRows.push_back(std::move(row));
  }

  json weightRows = nullptr;
  const bool rational = surface->IsURational() || surface->IsVRational();
  if (rational) {
    const TColStd_Array2OfReal* weights = surface->Weights();
    if (weights != nullptr) {
      weightRows = json::array();
      for (int u = weights->LowerRow(); u <= weights->UpperRow(); ++u) {
        json row = json::array();
        for (int v = weights->LowerCol(); v <= weights->UpperCol(); ++v) {
          row.push_back(weights->Value(u, v));
        }
        weightRows.push_back(std::move(row));
      }
    }
  }

  const TColStd_Array1OfReal& uknots = surface->UKnots();
  const TColStd_Array1OfReal& vknots = surface->VKnots();
  const TColStd_Array1OfInteger& umults = surface->UMultiplicities();
  const TColStd_Array1OfInteger& vmults = surface->VMultiplicities();
  json uknotValues = json::array();
  json vknotValues = json::array();
  json umultValues = json::array();
  json vmultValues = json::array();
  for (int index = uknots.Lower(); index <= uknots.Upper(); ++index) {
    uknotValues.push_back(uknots.Value(index));
    umultValues.push_back(umults.Value(index));
  }
  for (int index = vknots.Lower(); index <= vknots.Upper(); ++index) {
    vknotValues.push_back(vknots.Value(index));
    vmultValues.push_back(vmults.Value(index));
  }

  return {
      {"surfaceId", surfaceId},
      {"degreeU", surface->UDegree()},
      {"degreeV", surface->VDegree()},
      {"poles", std::move(poleRows)},
      {"weights", std::move(weightRows)},
      {"rational", rational},
      {"knotsU", std::move(uknotValues)},
      {"knotsV", std::move(vknotValues)},
      {"multiplicitiesU", std::move(umultValues)},
      {"multiplicitiesV", std::move(vmultValues)},
      {"periodic", surface->IsUPeriodic() || surface->IsVPeriodic()},
  };
}

void setSurfacePole(const Handle(Geom_BSplineSurface)& surface,
                    int u,
                    int v,
                    const std::array<double, 3>& point) {
  if (surface.IsNull()) {
    fail("sidecar-shape-not-found", "曲面句柄为空。");
  }
  if (u < 0 || u >= surface->NbUPoles() || v < 0 || v >= surface->NbVPoles()) {
    fail("sidecar-invalid-parameter",
         "极点下标越界：u=" + std::to_string(u) + ", v=" + std::to_string(v) + "（极点 " +
             std::to_string(surface->NbUPoles()) + "×" + std::to_string(surface->NbVPoles()) +
             "，0 基）。");
  }
  for (const double value : point) requireFinite(value, "point");
  surface->SetPole(u + 1, v + 1, toPnt(point));
}

TopoDS_Face makeFaceFromSurface(const Handle(Geom_BSplineSurface)& surface,
                                double tolerance) {
  if (surface.IsNull()) {
    fail("sidecar-shape-not-found", "曲面句柄为空。");
  }
  requirePositive(tolerance, "tolerance");
  BRepBuilderAPI_MakeFace builder(surface, tolerance);
  if (!builder.IsDone()) {
    fail("sidecar-operation-failed", "BRepBuilderAPI_MakeFace 未能从未修剪曲面建面。");
  }
  return builder.Face();
}

ShapeTessellation tessellateFace(const TopoDS_Face& face,
                                  double deflection,
                                  int maxTriangles,
                                  const std::string& shapeId,
                                  const std::string& faceId) {
  json result = tessellationResult(face, deflection, false, maxTriangles, shapeId);
  result["faceId"] = faceId;
  return {face, std::move(result)};
}

/* ─────────────────────── 三角网格 → 多面 B-Rep（P262） ─────────────────────── */

namespace {

/** 解析后的输入网格：点位保持索引共享，三角形保持原始绕向。 */
struct TriangleMeshData {
  std::vector<gp_Pnt> points;
  std::vector<std::array<int, 3>> triangles;
};

/**
 * 解析 `positions`（flat xyz）与 `indices`（flat 三角顶点下标）。
 *
 * 校验在进 OCCT 之前完成：非数值/非有限/下标越界/退化三角形都给出带索引的
 * 可操作错误——不要让 OCCT 在 `MakePolygon` 里抛一句没有上下文的异常。
 */
TriangleMeshData parseTriangleMesh(const json& mesh, int maxTriangles) {
  if (!mesh.is_object()) {
    fail("sidecar-invalid-parameter", "mesh 必须是对象 {positions, indices}。");
  }
  const json* positions = nullptr;
  const json* indices = nullptr;
  if (mesh.contains("positions") && mesh["positions"].is_array()) positions = &mesh["positions"];
  if (mesh.contains("indices") && mesh["indices"].is_array()) indices = &mesh["indices"];
  if (positions == nullptr) {
    fail("sidecar-invalid-parameter", "mesh.positions 必须是数值数组（flat xyz）。");
  }
  if (indices == nullptr) {
    fail("sidecar-invalid-parameter", "mesh.indices 必须是整数数组（flat 三角下标）。");
  }
  if (positions->size() % 3 != 0) {
    fail("sidecar-invalid-parameter",
         "mesh.positions 长度必须是 3 的倍数（收到 " + std::to_string(positions->size()) + "）。");
  }
  if (indices->size() % 3 != 0) {
    fail("sidecar-invalid-parameter",
         "mesh.indices 长度必须是 3 的倍数（收到 " + std::to_string(indices->size()) + "）。");
  }
  const int triangleCount = static_cast<int>(indices->size() / 3);
  if (triangleCount <= 0) {
    fail("sidecar-invalid-parameter", "网格至少要有 1 个三角形。");
  }
  if (triangleCount > maxTriangles) {
    fail("sidecar-limit-exceeded",
         "输入三角形数 " + std::to_string(triangleCount) + " 超过 MeshToNURBS 上限 " +
             std::to_string(maxTriangles) +
             "；请先抽稀/分块（逐三角建面会让 BRep 体积按三角数线性增长）。");
  }
  const int vertexCount = static_cast<int>(positions->size() / 3);
  if (vertexCount < 3) {
    fail("sidecar-invalid-parameter", "网格至少要有 3 个顶点。");
  }
  // 每个三角形最多引入 3 个新顶点；更多意味着输入里有未被任何三角形引用的点，
  // 不是错误但会让面/顶点计数对不上，直接拒绝比默默带着孤立点更好。
  if (vertexCount > triangleCount * 3) {
    fail("sidecar-invalid-parameter",
         "顶点数 " + std::to_string(vertexCount) + " 超过三角形数的 3 倍（" +
             std::to_string(triangleCount * 3) + "）：网格含大量未被任何三角形引用的孤立点。");
  }

  TriangleMeshData result;
  result.points.reserve(static_cast<std::size_t>(vertexCount));
  for (std::size_t index = 0; index < positions->size(); index += 3) {
    std::array<double, 3> point{};
    for (std::size_t axis = 0; axis < 3; ++axis) {
      const json& value = (*positions)[index + axis];
      if (!value.is_number()) {
        fail("sidecar-invalid-parameter",
             "mesh.positions[" + std::to_string(index + axis) + "] 不是数值。");
      }
      const double number = value.get<double>();
      requireFinite(number, "mesh.positions");
      if (std::abs(number) > 1.0e9) {
        fail("sidecar-invalid-parameter",
             "mesh.positions 坐标 " + std::to_string(number) + " 过大（单位应为米）。");
      }
      point[axis] = number;
    }
    result.points.push_back(toPnt(point));
  }

  result.triangles.reserve(static_cast<std::size_t>(triangleCount));
  for (int triangleIndex = 0; triangleIndex < triangleCount; ++triangleIndex) {
    std::array<int, 3> triangle{};
    for (int corner = 0; corner < 3; ++corner) {
      const json& value = (*indices)[static_cast<std::size_t>(triangleIndex) * 3 + corner];
      if (!value.is_number()) {
        fail("sidecar-invalid-parameter",
             "mesh.indices[" + std::to_string(triangleIndex * 3 + corner) + "] 不是数值。");
      }
      const double raw = value.get<double>();
      if (!std::isfinite(raw) || std::floor(raw) != raw) {
        fail("sidecar-invalid-parameter",
             "mesh.indices[" + std::to_string(triangleIndex * 3 + corner) + "] 必须是整数。");
      }
      if (raw < 0 || raw >= vertexCount) {
        fail("sidecar-invalid-parameter",
             "mesh.indices[" + std::to_string(triangleIndex * 3 + corner) + "]=" +
                 std::to_string(static_cast<long long>(raw)) + " 越界（顶点数 " +
                 std::to_string(vertexCount) + "）。");
      }
      triangle[corner] = static_cast<int>(raw);
    }
    if (triangle[0] == triangle[1] || triangle[1] == triangle[2] || triangle[0] == triangle[2]) {
      fail("sidecar-invalid-parameter",
           "三角形 " + std::to_string(triangleIndex) + " 有重复顶点（退化三角形）。");
    }
    const gp_Vec a = gp_Vec(result.points[static_cast<std::size_t>(triangle[0])],
                            result.points[static_cast<std::size_t>(triangle[1])]);
    const gp_Vec b = gp_Vec(result.points[static_cast<std::size_t>(triangle[0])],
                            result.points[static_cast<std::size_t>(triangle[2])]);
    // 1e-12 m² 的三角形在建筑尺度没有几何意义，OCCT 的 MakeFace 也建不出稳定平面。
    if (a.Crossed(b).SquareMagnitude() <= 1.0e-24) {
      fail("sidecar-invalid-parameter",
           "三角形 " + std::to_string(triangleIndex) + " 面积过小（退化三角形）。");
    }
    result.triangles.push_back(triangle);
  }
  return result;
}

/** 标准 base64（BRep 文本是 UTF-8/ASCII 字节；协议只传 JSON 字符串）。 */
std::string base64Encode(const std::string& bytes) {
  static constexpr char kTable[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string encoded;
  encoded.reserve(((bytes.size() + 2) / 3) * 4);
  std::size_t index = 0;
  while (index + 2 < bytes.size()) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    const auto b1 = static_cast<unsigned char>(bytes[index + 1]);
    const auto b2 = static_cast<unsigned char>(bytes[index + 2]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[((b0 & 0x03) << 4) | (b1 >> 4)]);
    encoded.push_back(kTable[((b1 & 0x0f) << 2) | (b2 >> 6)]);
    encoded.push_back(kTable[b2 & 0x3f]);
    index += 3;
  }
  const std::size_t rest = bytes.size() - index;
  if (rest == 1) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[(b0 & 0x03) << 4]);
    encoded.append("==");
  } else if (rest == 2) {
    const auto b0 = static_cast<unsigned char>(bytes[index]);
    const auto b1 = static_cast<unsigned char>(bytes[index + 1]);
    encoded.push_back(kTable[b0 >> 2]);
    encoded.push_back(kTable[((b0 & 0x03) << 4) | (b1 >> 4)]);
    encoded.push_back(kTable[(b1 & 0x0f) << 2]);
    encoded.push_back('=');
  }
  return encoded;
}

/**
 * 唯一子形状计数（不是遍历次数）。
 *
 * 缝合后的 shell 里一条边被两张面共享，`TopExp_Explorer` 会按"面的引用"重复
 * 访问它；快照的 edgeCount/vertexCount 必须与 P259 的 `captureGeoBrep` 同口径
 * （唯一形状数），否则边数会平白翻倍。
 */
int countSubShapes(const TopoDS_Shape& shape, TopAbs_ShapeEnum type) {
  TopTools_IndexedMapOfShape map;
  TopExp::MapShapes(shape, type, map);
  return map.Extent();
}

/**
 * 闭合 shell → Solid。
 *
 * 只有恰好一张壳、且 `BRep_Tool::IsClosed` 为真才提升；多壳/开口保持原样，
 * 不把"看起来像盒子"的复合体谎报成实体（后续体积/布尔都依赖真实类型）。
 */
TopoDS_Shape promoteClosedShell(const TopoDS_Shape& shape) {
  if (shape.IsNull() || shape.ShapeType() == TopAbs_SOLID) return shape;
  TopoDS_Shell shell;
  int shellCount = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_SHELL); explorer.More(); explorer.Next()) {
    shell = TopoDS::Shell(explorer.Current());
    ++shellCount;
  }
  if (shellCount != 1 || !BRep_Tool::IsClosed(shell)) return shape;
  BRepBuilderAPI_MakeSolid maker(shell);
  if (!maker.IsDone()) return shape;
  return maker.Solid();
}

/** 单壳形状的唯一壳（多壳/无壳返回空壳）。 */
TopoDS_Shell singleShellOf(const TopoDS_Shape& shape) {
  TopoDS_Shell shell;
  int shellCount = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_SHELL); explorer.More(); explorer.Next()) {
    shell = TopoDS::Shell(explorer.Current());
    ++shellCount;
  }
  return shellCount == 1 ? shell : TopoDS_Shell();
}

/**
 * 实体朝向规范化：GProp 体积为负说明输入三角形绕向朝内。
 *
 * 不把负体积取绝对值了事：P259 的 wasm 快照把 `volume > 0` 当作
 * `topology.solid`，一个朝内的 Solid 到那边会被读成"非实体"。这里翻转壳（必要
 * 时再翻整个 shape）重新建 Solid，几何不变、朝向变成外向；`windingNormalized`
 * 如实告诉调用方这次规范化发生过。
 */
bool makeOutwardSolid(TopoDS_Shape& shape, bool& windingNormalized) {
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props);
  double volume = props.Mass();
  if (volume >= 0) return true;
  windingNormalized = true;
  TopoDS_Shell shell = singleShellOf(shape);
  if (!shell.IsNull()) {
    TopoDS_Shell reversed = shell;
    reversed.Reverse();
    BRepBuilderAPI_MakeSolid maker(reversed);
    if (maker.IsDone()) {
      shape = maker.Solid();
      GProp_GProps flipped;
      BRepGProp::VolumeProperties(shape, flipped);
      if (flipped.Mass() > 0) return true;
    }
  }
  // 壳翻转在自交/退化壳上可能不生效；再翻整个 shape 兜底一次。
  shape.Reverse();
  GProp_GProps whole;
  BRepGProp::VolumeProperties(shape, whole);
  return whole.Mass() > 0;
}

/** 边的显示折线（与 wasm 快照的 `edges[].points` 同口径：世界坐标、米）。 */
json edgePolyline(const TopoDS_Edge& edge, double deflection) {
  BRepAdaptor_Curve curve(edge);
  GCPnts_QuasiUniformDeflection sampler(curve, deflection);
  json points = json::array();
  if (sampler.IsDone() && sampler.NbPoints() >= 2) {
    for (int index = 1; index <= sampler.NbPoints(); ++index) {
      const gp_Pnt& point = sampler.Value(index);
      points.push_back(point.X());
      points.push_back(point.Y());
      points.push_back(point.Z());
    }
    return points;
  }
  // 折线采样失败时退回边的两个端点：仍然如实给出位置，不省略这条边。
  const gp_Pnt first = curve.Value(curve.FirstParameter());
  const gp_Pnt last = curve.Value(curve.LastParameter());
  points.push_back(first.X());
  points.push_back(first.Y());
  points.push_back(first.Z());
  points.push_back(last.X());
  points.push_back(last.Y());
  points.push_back(last.Z());
  return points;
}

}  // namespace

MeshBrepResult meshToBrep(const json& mesh,
                          bool mergeCoplanar,
                          double tolerance,
                          double deflection,
                          int maxTriangles,
                          const std::string& shapeId) {
  requirePositive(tolerance, "tolerance");
  if (tolerance > 1.0) {
    fail("sidecar-invalid-parameter", "tolerance 过大（> 1 m），请检查单位。");
  }
  requireDeflection(deflection);
  const TriangleMeshData input = parseTriangleMesh(mesh, maxTriangles);

  std::vector<TopoDS_Face> faces;
  faces.reserve(input.triangles.size());
  for (std::size_t triangleIndex = 0; triangleIndex < input.triangles.size(); ++triangleIndex) {
    const std::array<int, 3>& triangle = input.triangles[triangleIndex];
    const gp_Pnt& p1 = input.points[static_cast<std::size_t>(triangle[0])];
    const gp_Pnt& p2 = input.points[static_cast<std::size_t>(triangle[1])];
    const gp_Pnt& p3 = input.points[static_cast<std::size_t>(triangle[2])];
    BRepBuilderAPI_MakePolygon polygon(p1, p2, p3, Standard_True);
    if (!polygon.IsDone()) {
      fail("sidecar-operation-failed",
           "三角形 " + std::to_string(triangleIndex) + " 的闭合多边形构建失败。");
    }
    BRepBuilderAPI_MakeFace faceMaker(polygon.Wire(), Standard_True);
    if (!faceMaker.IsDone()) {
      fail("sidecar-operation-failed",
           "三角形 " + std::to_string(triangleIndex) + " 无法构建平面 face（可能三点共线）。");
    }
    faces.push_back(faceMaker.Face());
  }

  BRepBuilderAPI_Sewing sewing(tolerance);
  for (const TopoDS_Face& face : faces) sewing.Add(face);
  sewing.Perform();
  TopoDS_Shape shape = sewing.SewedShape();
  if (shape.IsNull()) {
    fail("sidecar-operation-failed", "缝合后得到空形状。");
  }

  if (mergeCoplanar) {
    ShapeUpgrade_UnifySameDomain unify(shape, Standard_True, Standard_True, Standard_False);
    unify.Build();
    const TopoDS_Shape merged = unify.Shape();
    if (!merged.IsNull()) shape = merged;
  }
  shape = promoteClosedShell(shape);
  if (shape.IsNull()) {
    fail("sidecar-operation-failed", "合并/提升后得到空形状。");
  }

  const bool isSolid = shape.ShapeType() == TopAbs_SOLID;
  bool windingNormalized = false;
  double solidVolume = 0;
  if (isSolid) {
    GProp_GProps volumeProps;
    BRepGProp::VolumeProperties(shape, volumeProps);
    solidVolume = volumeProps.Mass();
    if (solidVolume < 0) {
      if (!makeOutwardSolid(shape, windingNormalized)) {
        fail("sidecar-operation-failed", "实体体积为负且无法规范化朝向（壳可能自交/退化）。");
      }
      GProp_GProps normalizedProps;
      BRepGProp::VolumeProperties(shape, normalizedProps);
      solidVolume = normalizedProps.Mass();
    }
  }
  const BRepCheck_Analyzer analyzer(shape);
  const bool valid = analyzer.IsValid();

  int freeEdgeCount = 0;
  int nonManifoldEdgeCount = 0;
  {
    TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
    TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    for (int index = 1; index <= edgeFaces.Extent(); ++index) {
      const int faceCount = edgeFaces.FindFromIndex(index).Extent();
      if (faceCount == 1) ++freeEdgeCount;
      else if (faceCount > 2) ++nonManifoldEdgeCount;
    }
  }
  // `closed` 指拓扑封闭（每条边恰好两面）；开口网格仍会返回 shell，但明确标 false。
  const bool closed = freeEdgeCount == 0 && nonManifoldEdgeCount == 0;

  const int faceCount = countSubShapes(shape, TopAbs_FACE);
  const int edgeCount = countSubShapes(shape, TopAbs_EDGE);
  const int vertexCount = countSubShapes(shape, TopAbs_VERTEX);

  json faceAreas = json::array();
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(explorer.Current());
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    faceAreas.push_back(props.Mass());
  }

  json edges = json::array();
  {
    TopTools_DataMapOfShapeInteger faceIndex;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceIndex.Bind(explorer.Current(), nextFaceIndex);
      ++nextFaceIndex;
    }
    TopTools_IndexedMapOfShape edgeMap;
    TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);
    TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
    TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    for (int index = 1; index <= edgeMap.Extent(); ++index) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
      std::vector<int> adjacent;
      if (edgeFaces.Contains(edge)) {
        for (const TopoDS_Shape& face : edgeFaces.FindFromKey(edge)) {
          if (faceIndex.IsBound(face)) adjacent.push_back(faceIndex.Find(face));
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      edges.push_back({
          {"points", edgePolyline(edge, deflection)},
          {"faceIndices", adjacent},
      });
    }
  }

  const MeshResult meshed = buildMesh(shape, deflection, maxTriangles * 4 + 64);
  const Bounds bounds = computeBounds(shape);
  const double area = surfaceArea(shape);
  const int inputTriangleCount = static_cast<int>(input.triangles.size());

  std::ostringstream stream;
  // 用 **VERSION_1** 而不是 CURRENT：P259 的 wasm worker 用 opencascade.js 1.1.1
  // （较旧的 OCCT）读 BRep，V3 拓扑格式在它那边报
  // "File was not written with this version of the topology"。V1 是两代都能读的
  // 最小公分母；不写三角化（theWithTriangles=false），所以也没丢信息。
  BRepTools::Write(shape, stream, Standard_False, Standard_False,
                   TopTools_FormatVersion_VERSION_1);
  const std::string brep = stream.str();
  if (brep.empty()) {
    fail("sidecar-operation-failed", "BRepTools::Write 没有写出任何字节。");
  }
  // 快照必须能被 OCCT 重新打开：写-读往返在返回前验证，序列化格式问题不推迟到
  // 调用方 restore 时才暴露。
  {
    TopoDS_Shape restored;
    BRep_Builder builder;
    std::istringstream inputStream(brep);
    BRepTools::Read(restored, inputStream, builder);
    if (restored.IsNull()) {
      fail("sidecar-operation-failed", "写出的 BRep 字节无法读回（序列化往返失败）。");
    }
    const BRepCheck_Analyzer restoredAnalyzer(restored);
    if (!restoredAnalyzer.IsValid() || countSubShapes(restored, TopAbs_FACE) != faceCount ||
        std::abs(surfaceArea(restored) - area) > 1.0e-7 * std::max(1.0, area)) {
      fail("sidecar-operation-failed", "BRep 字节读回后的面数/面积与写入前不一致。");
    }
  }

  json result = {
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"inputTriangleCount", inputTriangleCount},
      {"mergeCoplanar", mergeCoplanar},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", isSolid},
      {"closed", closed},
      {"freeEdgeCount", freeEdgeCount},
      {"nonManifoldEdgeCount", nonManifoldEdgeCount},
      {"valid", valid},
      {"windingNormalized", windingNormalized},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", meshed.mesh},
      {"topology",
       {{"solid", isSolid}, {"faceAreas", std::move(faceAreas)}, {"edges", std::move(edges)}}},
  };
  if (isSolid) {
    // 已在上方规范化朝向后取正值；不取绝对值（朝内实体到 P259 会被读成非实体）。
    result["volume"] = solidVolume;
  }
  return {shape, std::move(result)};
}

}  // namespace bio::occt
