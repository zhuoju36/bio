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

#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Poly_Triangle.hxx>
#include <Poly_Triangulation.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColStd_Array2OfReal.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <gp_Pnt.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#include <cmath>
#include <cstdint>
#include <limits>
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

}  // namespace bio::occt
