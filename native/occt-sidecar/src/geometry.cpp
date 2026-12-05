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

#include "base64.hpp"
#include "errors.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepOffsetAPI_MakeFilling.hxx>
#include <BRepGProp.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCone.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakeSphere.hxx>
#include <BRepTools.hxx>
#include <BRepTools_ReShape.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <GeomAdaptor_Curve.hxx>
#include <GeomLProp_SLProps.hxx>
#include <GeomFill_ConstrainedFilling.hxx>
#include <GeomFill_NSections.hxx>
#include <GeomFill_SimpleBound.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_BSplineSurface.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <GeomProjLib.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_Plane.hxx>
#include <Geom_SphericalSurface.hxx>
#include <Geom_SurfaceOfLinearExtrusion.hxx>
#include <Geom_SurfaceOfRevolution.hxx>
#include <Geom_ToroidalSurface.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepLib.hxx>
#include <Geom_Curve.hxx>
#include <IntCurvesFace_ShapeIntersector.hxx>
#include <Poly_Triangle.hxx>
#include <Poly_Triangulation.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Failure.hxx>
#include <TColStd_Array1OfInteger.hxx>
#include <TColStd_Array1OfReal.hxx>
#include <TColStd_Array2OfReal.hxx>
#include <TColGeom_SequenceOfCurve.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <TColgp_Array2OfPnt.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_DataMapOfShapeInteger.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Vertex.hxx>
#include <gp_Ax1.hxx>
#include <gp_Dir.hxx>
#include <gp_Lin.hxx>
#include <gp_Mat.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <limits>
#include <map>
#include <set>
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

/** 角度偏差必须在 (0, π) 内：0 会让 BRepMesh 永远细分，π 以上没有意义。 */
void requireAngle(double angle) {
  constexpr double kPi = 3.14159265358979323846;
  if (!std::isfinite(angle) || angle <= 0.0 || angle >= kPi) {
    fail("sidecar-invalid-parameter", "angle 必须在 (0, π) 内（弧度）。");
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

MeshResult buildMesh(const TopoDS_Shape& shape,
                     double deflection,
                     double angle,
                     int maxTriangles) {
  requireDeflection(deflection);
  requireAngle(angle);
  BRepMesh_IncrementalMesh mesher(shape, deflection, Standard_False, angle, Standard_False);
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
  MeshResult meshed = buildMesh(shape, deflection, 0.5, maxTriangles);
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

/**
 * 网格边折线 + 相邻面（0 基，与 `faceOfTriangle` 的 face 顺序一致）。
 *
 * 与 `meshToBrep` 的 topology.edges 是同一条思路；body tessellate 也要让
 * 调用方能画硬边/做拾取，否则前端只能拿到三角形、拿不到 B-Rep 边。
 */
json meshEdgesJson(const TopoDS_Shape& shape, double deflection) {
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

  json edges = json::array();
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
        {"faceIds", adjacent},
    });
  }
  return edges;
}

}  // namespace

/* ─────────────────────── body（K3 完整 SolidKernel 核心） ─────────────────────── */

namespace {

double requireArrayNumber(const json& value, const std::string& what) {
  if (!value.is_number()) {
    fail("sidecar-invalid-parameter", what + " 必须是数值。");
  }
  const double number = value.get<double>();
  requireFinite(number, what);
  return number;
}

std::array<double, 3> requirePoint(const json& value, const std::string& what) {
  if (!value.is_array() || value.size() != 3) {
    fail("sidecar-invalid-parameter", what + " 必须是 3 个数值的数组。");
  }
  std::array<double, 3> point{};
  for (std::size_t index = 0; index < 3; ++index) {
    point[index] = requireArrayNumber(value[index], what);
  }
  return point;
}

int topoFaceIndex(const TopoDS_Shape& shape, const TopoDS_Face& target) {
  int index = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face face = TopoDS::Face(explorer.Current());
    if (face.IsSame(target)) return index;
    ++index;
  }
  return -1;
}

void appendUint16LE(std::string& out, std::uint16_t value) {
  out.push_back(static_cast<char>(value & 0xff));
  out.push_back(static_cast<char>((value >> 8) & 0xff));
}

void appendUint32LE(std::string& out, std::uint32_t value) {
  out.push_back(static_cast<char>(value & 0xff));
  out.push_back(static_cast<char>((value >> 8) & 0xff));
  out.push_back(static_cast<char>((value >> 16) & 0xff));
  out.push_back(static_cast<char>((value >> 24) & 0xff));
}

void appendFloatLE(std::string& out, double value) {
  const float single = static_cast<float>(value);
  std::uint32_t bits = 0;
  static_assert(sizeof(float) == sizeof(std::uint32_t), "STL 需要 32 位 float");
  std::memcpy(&bits, &single, sizeof(bits));
  appendUint32LE(out, bits);
}

}  // namespace

TopoDS_Shape makePrimitive(const std::string& kind,
                           const std::vector<double>& size,
                           const std::array<double, 3>& position) {
  for (const double value : position) requireFinite(value, "position");
  auto requireSize = [&size](std::size_t index, bool allowZero) -> double {
    if (index >= size.size()) {
      fail("sidecar-invalid-parameter", "size 的分量不足（按 kind 需要更多项）。");
    }
    const double value = size[index];
    requireFinite(value, "size");
    if (allowZero ? value < 0.0 : value <= 0.0) {
      fail("sidecar-invalid-parameter",
           std::string("size[") + std::to_string(index) + "] 必须" +
               (allowZero ? "非负" : "大于 0") + "。");
    }
    return value;
  };

  TopoDS_Shape shape;
  if (kind == "box") {
    const double dx = requireSize(0, false);
    const double dy = requireSize(1, false);
    const double dz = requireSize(2, false);
    shape = BRepPrimAPI_MakeBox(dx, dy, dz).Shape();
  } else if (kind == "cylinder") {
    const double radius = requireSize(0, false);
    const double height = requireSize(1, false);
    shape = BRepPrimAPI_MakeCylinder(radius, height).Shape();
  } else if (kind == "cone") {
    const double radius1 = requireSize(0, false);
    const double radius2 = requireSize(1, true);
    const double height = requireSize(2, false);
    shape = BRepPrimAPI_MakeCone(radius1, radius2, height).Shape();
  } else if (kind == "sphere") {
    const double radius = requireSize(0, false);
    shape = BRepPrimAPI_MakeSphere(radius).Shape();
  } else {
    fail("sidecar-invalid-parameter",
         "未知基本体 kind：" + kind + "（可选 box / cylinder / cone / sphere）。");
  }
  if (shape.IsNull()) {
    fail("sidecar-operation-failed", "基本体构造返回空形状：" + kind + "。");
  }

  const bool moved = position[0] != 0.0 || position[1] != 0.0 || position[2] != 0.0;
  if (moved) {
    gp_Trsf transform;
    transform.SetTranslation(gp_Vec(position[0], position[1], position[2]));
    BRepBuilderAPI_Transform builder(shape, transform, Standard_True);
    if (!builder.IsDone()) {
      fail("sidecar-operation-failed", "基本体建后平移失败。");
    }
    shape = builder.Shape();
    if (shape.IsNull()) {
      fail("sidecar-operation-failed", "基本体建后平移得到空形状。");
    }
  }
  return shape;
}

json massJson(const TopoDS_Shape& shape, bool withInertia) {
  if (shape.IsNull()) fail("sidecar-shape-not-found", "形状句柄为空。");
  GProp_GProps volumeProps;
  BRepGProp::VolumeProperties(shape, volumeProps);
  const double volume = volumeProps.Mass();
  if (!std::isfinite(volume) || volume < 0.0) {
    fail("sidecar-operation-failed", "体积积分得到非法值。");
  }
  GProp_GProps surfaceProps;
  BRepGProp::SurfaceProperties(shape, surfaceProps);
  const double area = surfaceProps.Mass();
  if (!std::isfinite(area) || area < 0.0) {
    fail("sidecar-operation-failed", "面积积分得到非法值。");
  }

  const gp_Pnt centre = volumeProps.CentreOfMass();
  json mass = {
      {"volume", volume},
      {"area", area},
      {"centroid", json::array({centre.X(), centre.Y(), centre.Z()})},
      {"bounds", boundsJson(computeBounds(shape))},
  };
  if (withInertia) {
    // GProp 的 MatrixOfInertia 是相对质心的 3×3；行主序摊平 9 个数
    // （与 `SolidKernel.query.mass` 的 `inertia` 口径一致）。
    const gp_Mat matrix = volumeProps.MatrixOfInertia();
    json values = json::array();
    for (int row = 1; row <= 3; ++row) {
      for (int column = 1; column <= 3; ++column) {
        values.push_back(matrix.Value(row, column));
      }
    }
    mass["inertia"] = std::move(values);
  }
  return mass;
}

json bodyInfoJson(const std::string& bodyId, const TopoDS_Shape& shape) {
  return {
      {"bodyId", bodyId},
      {"faceCount", countSubShapes(shape, TopAbs_FACE)},
      {"mass", massJson(shape, false)},
  };
}

TopoDS_Shape booleanShapes(const std::string& op,
                           const TopoDS_Shape& a,
                           const TopoDS_Shape& b) {
  if (a.IsNull() || b.IsNull()) {
    fail("sidecar-shape-not-found", "布尔输入含空形状。");
  }
  TopoDS_Shape result;
  if (op == "union") {
    BRepAlgoAPI_Fuse operation(a, b);
    operation.Build();
    if (!operation.IsDone()) {
      fail("sidecar-operation-failed", "布尔并集未完成（输入可能退化）。");
    }
    result = operation.Shape();
  } else if (op == "cut") {
    BRepAlgoAPI_Cut operation(a, b);
    operation.Build();
    if (!operation.IsDone()) {
      fail("sidecar-operation-failed", "布尔差集未完成（输入可能退化）。");
    }
    result = operation.Shape();
  } else if (op == "common") {
    BRepAlgoAPI_Common operation(a, b);
    operation.Build();
    if (!operation.IsDone()) {
      fail("sidecar-operation-failed", "布尔交集未完成（输入可能退化）。");
    }
    result = operation.Shape();
  } else {
    fail("sidecar-invalid-parameter",
         "未知布尔运算：" + op + "（可选 union / cut / common）。");
  }
  // 交集为空 / 被完全切除时 OCCT 返回空 compound；不把它登记成"体积 0 的
  // body"——调用方无法从 faceCount=0 区分"合法空体"与"算错了"。
  if (result.IsNull() || countSubShapes(result, TopAbs_FACE) == 0) {
    fail("sidecar-operation-failed", "布尔结果为空（输入可能不相交或完全被切除）。");
  }
  return result;
}

TopoDS_Shape transformShape(const TopoDS_Shape& shape, const json& spec) {
  if (!spec.is_object()) {
    fail("sidecar-invalid-parameter", "transform 参数必须是对象。");
  }
  gp_Trsf result;
  bool hasTransform = false;

  if (spec.contains("translate") && !spec["translate"].is_null()) {
    const std::array<double, 3> translate = requirePoint(spec["translate"], "translate");
    gp_Trsf step;
    step.SetTranslation(gp_Vec(translate[0], translate[1], translate[2]));
    result.Multiply(step);
    hasTransform = true;
  }
  if (spec.contains("rotate") && !spec["rotate"].is_null()) {
    const json& rotate = spec["rotate"];
    if (!rotate.is_object()) {
      fail("sidecar-invalid-parameter", "rotate 必须是对象 {axis, angle, center?}。");
    }
    if (!rotate.contains("axis") || !rotate.contains("angle")) {
      fail("sidecar-invalid-parameter", "rotate 需要 axis 与 angle。");
    }
    const std::array<double, 3> axis = requirePoint(rotate["axis"], "rotate.axis");
    const double length = std::sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]);
    if (!(length > 0.0)) {
      fail("sidecar-invalid-parameter", "rotate.axis 不能是零向量。");
    }
    const double angle = requireArrayNumber(rotate["angle"], "rotate.angle");
    std::array<double, 3> center{0.0, 0.0, 0.0};
    if (rotate.contains("center") && !rotate["center"].is_null()) {
      center = requirePoint(rotate["center"], "rotate.center");
    }
    const gp_Ax1 axisLine(toPnt(center),
                          gp_Dir(axis[0] / length, axis[1] / length, axis[2] / length));
    gp_Trsf step;
    step.SetRotation(axisLine, angle);
    result.Multiply(step);
    hasTransform = true;
  }
  if (spec.contains("scale") && !spec["scale"].is_null()) {
    const double scale = requireArrayNumber(spec["scale"], "scale");
    if (!(scale > 0.0)) {
      fail("sidecar-invalid-parameter", "scale 必须是有限正数。");
    }
    gp_Trsf step;
    step.SetScaleFactor(scale);
    result.Multiply(step);
    hasTransform = true;
  }
  if (!hasTransform) {
    fail("sidecar-invalid-parameter",
         "transform 至少需要 translate / rotate / scale 之一。");
  }
  BRepBuilderAPI_Transform builder(shape, result, Standard_True);
  builder.Build();
  if (!builder.IsDone()) {
    fail("sidecar-operation-failed", "BRepBuilderAPI_Transform 未完成。");
  }
  const TopoDS_Shape transformed = builder.Shape();
  if (transformed.IsNull()) {
    fail("sidecar-operation-failed", "变换结果为空形状。");
  }
  return transformed;
}

json tessellateBodyJson(const TopoDS_Shape& shape,
                        const std::string& bodyId,
                        double deflection,
                        double angle,
                        int maxTriangles) {
  MeshResult meshed = buildMesh(shape, deflection, angle, maxTriangles);
  const Bounds bounds = computeBounds(shape);
  meshed.mesh["edges"] = meshEdgesJson(shape, deflection);
  const std::size_t triangleCount = meshed.mesh["indices"].size() / 3;
  return {
      {"bodyId", bodyId},
      {"faceCount", meshed.faceCount},
      {"triangleCount", triangleCount},
      {"mesh", std::move(meshed.mesh)},
      {"bounds", boundsJson(bounds)},
      {"area", surfaceArea(shape)},
  };
}

json queryBodyJson(const TopoDS_Shape& shape, const json& query) {
  if (!query.is_object()) {
    fail("sidecar-invalid-parameter", "query 必须是对象。");
  }
  if (!query.contains("kind") || !query["kind"].is_string()) {
    fail("sidecar-invalid-parameter", "query.kind 必须是字符串。");
  }
  const std::string kind = query["kind"].get<std::string>();
  if (kind == "mass") {
    const bool withInertia = query.contains("withInertia") && query["withInertia"].is_boolean() &&
                             query["withInertia"].get<bool>();
    return {{"kind", "mass"}, {"mass", massJson(shape, withInertia)}};
  }
  if (kind == "bbox") {
    return {{"kind", "bbox"}, {"bounds", boundsJson(computeBounds(shape))}};
  }
  if (kind == "valid") {
    // 与 wasm 的 `query.valid` 同口径：直接问 BRepCheck，而不是"没抛异常"。
    const BRepCheck_Analyzer analyzer(shape);
    return {{"kind", "valid"}, {"valid", analyzer.IsValid()}};
  }
  if (kind == "ray") {
    if (!query.contains("ray") || !query["ray"].is_object()) {
      fail("sidecar-invalid-parameter", "query.ray 必须是对象 {origin, direction}。");
    }
    const json& ray = query["ray"];
    if (!ray.contains("origin") || !ray.contains("direction")) {
      fail("sidecar-invalid-parameter", "query.ray 需要 origin 与 direction。");
    }
    const std::array<double, 3> origin = requirePoint(ray["origin"], "ray.origin");
    const std::array<double, 3> direction = requirePoint(ray["direction"], "ray.direction");
    const double length = std::sqrt(direction[0] * direction[0] + direction[1] * direction[1] +
                                    direction[2] * direction[2]);
    if (!(length > 0.0)) {
      fail("sidecar-invalid-parameter", "ray.direction 不能是零向量。");
    }
    const gp_Lin line(toPnt(origin), gp_Dir(direction[0] / length, direction[1] / length,
                                            direction[2] / length));
    IntCurvesFace_ShapeIntersector intersector;
    // 只取向前的交点（参数 >= 0）：契约的 distance 是沿射线的米数，背后命中
    // 不是"在这条射线上"。
    intersector.Load(shape, 1.0e-7);
    intersector.Perform(line, 0.0, 1.0e12);
    if (!intersector.IsDone() || intersector.NbPnt() == 0) {
      return {{"kind", "ray"}, {"hit", nullptr}};
    }
    intersector.SortResult();
    const TopoDS_Face hitFace = intersector.Face(1);
    const gp_Pnt hitPoint = intersector.Pnt(1);
    const int faceId = topoFaceIndex(shape, hitFace);
    if (faceId < 0) {
      fail("sidecar-operation-failed", "射线命中的面不在该 body 的面表里。");
    }
    json hit = {
        {"faceId", faceId},
        {"point", json::array({hitPoint.X(), hitPoint.Y(), hitPoint.Z()})},
        {"distance", intersector.WParameter(1)},
    };
    return {{"kind", "ray"}, {"hit", std::move(hit)}};
  }
  fail("sidecar-invalid-parameter",
       "未知查询 kind：" + kind + "（可选 mass / bbox / valid / ray）。");
}

TopoDS_Shape importBrepText(const std::string& text) {
  if (text.empty()) {
    fail("sidecar-invalid-parameter", "BREP 字节为空。");
  }
  TopoDS_Shape shape;
  BRep_Builder builder;
  try {
    std::istringstream stream(text);
    BRepTools::Read(shape, stream, builder);
  } catch (const Standard_Failure& error) {
    fail("sidecar-import-failed",
         std::string("BREP 读取失败：") + error.GetMessageString());
  }
  if (shape.IsNull() || countSubShapes(shape, TopAbs_FACE) == 0) {
    fail("sidecar-import-failed", "BREP 读取失败（文件可能损坏或不是 BREP 文本）。");
  }
  return shape;
}

std::string exportBrepText(const TopoDS_Shape& shape) {
  std::ostringstream stream;
  // 与 meshToBrep 同口径用 VERSION_1：wasm 侧较旧的 OCCT 也能读回。
  BRepTools::Write(shape, stream, Standard_False, Standard_False,
                   TopTools_FormatVersion_VERSION_1);
  std::string bytes = stream.str();
  if (bytes.empty()) {
    fail("sidecar-export-failed", "BRepTools::Write 没有写出任何字节。");
  }
  return bytes;
}

std::string exportStlBinary(const TopoDS_Shape& shape,
                            double deflection,
                            double angle,
                            int maxTriangles) {
  requireDeflection(deflection);
  requireAngle(angle);
  BRepMesh_IncrementalMesh mesher(shape, deflection, Standard_False, angle, Standard_False);
  if (!mesher.IsDone()) {
    fail("sidecar-export-failed", "STL 导出前的三角剖分失败。");
  }

  std::vector<TopoDS_Face> faces;
  std::vector<TopLoc_Location> locations;
  std::int64_t triangleCount = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face face = TopoDS::Face(explorer.Current());
    TopLoc_Location location;
    const Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(face, location);
    if (triangulation.IsNull()) {
      fail("sidecar-export-failed", "三角剖分后仍有面没有网格（OCCT 内部不一致）。");
    }
    triangleCount += triangulation->NbTriangles();
    if (triangleCount > maxTriangles) {
      // P322：STL 每三角固定 50 B，再按 base64 的 4/3 放进协议单行；上限由
      // 单行 64 Mi 字符反推（见 sidecar.hpp 的 kMaxStlExportTriangles），
      // 不是网格化响应的 kMaxTriangles。明确告诉调用方为什么被拒。
      fail("sidecar-limit-exceeded",
           "STL 三角形数超过导出上限 " + std::to_string(maxTriangles) +
               "（二进制 STL 每三角 50 B，base64 后需放进 64 Mi 字符的协议单行）；" +
               "请增大 deflection/降低细分，或分块导出。");
    }
    faces.push_back(face);
    locations.push_back(location);
  }
  if (triangleCount <= 0) {
    fail("sidecar-export-failed", "形状没有可导出的三角形。");
  }

  std::string out(80, '\0');
  appendUint32LE(out, static_cast<std::uint32_t>(triangleCount));
  for (std::size_t faceIndex = 0; faceIndex < faces.size(); ++faceIndex) {
    const TopoDS_Face& face = faces[faceIndex];
    TopLoc_Location& location = locations[faceIndex];
    const Handle(Poly_Triangulation) triangulation = BRep_Tool::Triangulation(face, location);
    const gp_Trsf& transform = location.Transformation();
    const bool reversed = face.Orientation() == TopAbs_REVERSED;
    for (int triangleIndex = 1; triangleIndex <= triangulation->NbTriangles(); ++triangleIndex) {
      const Poly_Triangle triangle = triangulation->Triangle(triangleIndex);
      int n1 = 1;
      int n2 = 2;
      int n3 = 3;
      triangle.Get(n1, n2, n3);
      const gp_Pnt p1 = triangulation->Node(n1).Transformed(transform);
      const gp_Pnt p2 = triangulation->Node(n2).Transformed(transform);
      const gp_Pnt p3 = triangulation->Node(n3).Transformed(transform);
      gp_Vec normal = gp_Vec(p1, p2).Crossed(gp_Vec(p1, p3));
      if (reversed) normal.Reverse();
      const double length = normal.Magnitude();
      const double nx = length > 0.0 ? normal.X() / length : 0.0;
      const double ny = length > 0.0 ? normal.Y() / length : 0.0;
      const double nz = length > 0.0 ? normal.Z() / length : 0.0;
      appendFloatLE(out, nx);
      appendFloatLE(out, ny);
      appendFloatLE(out, nz);
      for (const gp_Pnt& point : {p1, p2, p3}) {
        appendFloatLE(out, point.X());
        appendFloatLE(out, point.Y());
        appendFloatLE(out, point.Z());
      }
      appendUint16LE(out, 0);
    }
  }
  return out;
}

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

  const MeshResult meshed = buildMesh(shape, deflection, 0.5, maxTriangles * 4 + 64);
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

/* ─────────────── 边圆角（P269：Polysurface 选定边 FilletEdge） ─────────────── */

namespace {

/** 建筑构件半径上限（米）：超过 1 km 几乎一定是单位错误。 */
constexpr double kMaxFilletRadius = 1.0e3;

/**
 * 面混接 G1 允许的最大法向角误差（rad，≈ 2.9°）。
 *
 * `BRepOffsetAPI_MakeFilling::G1Error()` 是实测最大法向夹角，不是"请求了 G1
 * 就等于满足"。实测某些边界环（开口盒顶面）解与支撑面成 90°，必须如实拒绝；
 * 这里不用一个更宽的阈值把"接近"说成"相切"。
 */
constexpr double kMaxSurfaceBlendG1Error = 0.05;

/**
 * 倒圆角结果的完整快照（与 `meshToBrep` 的拓扑/网格口径一致）。
 *
 * 客户端要把结果直接写回 `polysurface`（brepBase64 + topology + mesh +
 * area/bounds/valid），因此这里除了新 BRep 字节，还给出：
 *  - 逐面面积与**逐面三角数**（P261 面选择/高亮映射用）；
 *  - 边折线 + 相邻面（新边号与 `topology.edges` 顺序一致，可继续选边）；
 *  - 写-读往返校验：字节必须能被 OCCT 重新打开且面数/面积一致。
 */
json filletSnapshotJson(const TopoDS_Shape& shape,
                        double deflection,
                        int maxTriangles,
                        const std::string& shapeId,
                        bool isSolid,
                        double solidVolume,
                        const json& details = json::object()) {
  MeshResult meshed = buildMesh(shape, deflection, 0.5, maxTriangles);
  const Bounds bounds = computeBounds(shape);
  const double area = surfaceArea(shape);
  const int faceCount = countSubShapes(shape, TopAbs_FACE);
  const int edgeCount = countSubShapes(shape, TopAbs_EDGE);
  const int vertexCount = countSubShapes(shape, TopAbs_VERTEX);

  // 逐面三角数：buildMesh 每个面独立追加三角形，faceOfTriangle 长度 = 三角数。
  std::vector<int> triangleCounts(static_cast<std::size_t>(faceCount), 0);
  for (const auto& faceIndex : meshed.mesh["faceOfTriangle"]) {
    const int index = faceIndex.get<int>();
    if (index >= 0 && index < faceCount) ++triangleCounts[static_cast<std::size_t>(index)];
  }

  json faceAreas = json::array();
  json faceTriangleCounts = json::array();
  int faceIndex = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(explorer.Current());
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    faceAreas.push_back(props.Mass());
    faceTriangleCounts.push_back(triangleCounts[static_cast<std::size_t>(faceIndex)]);
    ++faceIndex;
  }

  json edges = json::array();
  {
    TopTools_DataMapOfShapeInteger faceIndices;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceIndices.Bind(explorer.Current(), nextFaceIndex);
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
          if (faceIndices.IsBound(face)) adjacent.push_back(faceIndices.Find(face));
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      edges.push_back({
          {"points", edgePolyline(edge, deflection)},
          {"faceIndices", adjacent},
      });
    }
  }

  const std::string brep = exportBrepText(shape);
  // 快照必须能被重新打开：面数/面积与写入前一致，序列化问题不推迟到 restore。
  {
    const TopoDS_Shape restored = importBrepText(brep);
    if (countSubShapes(restored, TopAbs_FACE) != faceCount ||
        std::abs(surfaceArea(restored) - area) > 1.0e-7 * std::max(1.0, area)) {
      fail("sidecar-operation-failed",
           "倒圆角结果的 BRep 字节读回后面数/面积与写入前不一致。");
    }
  }

  json result = {
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", isSolid},
      {"valid", true},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", std::move(meshed.mesh)},
      {"topology",
       {{"solid", isSolid},
        {"faceAreas", std::move(faceAreas)},
        {"faceTriangleCounts", std::move(faceTriangleCounts)},
        {"edges", std::move(edges)}}},
  };
  if (details.is_object()) {
    for (const auto& entry : details.items()) result[entry.key()] = entry.value();
  }
  if (isSolid) result["volume"] = solidVolume;
  return result;
}

}  // namespace

std::vector<int> resolveEdgeSelectors(const TopoDS_Shape& shape, const json& selectors) {
  if (!selectors.is_array() || selectors.empty()) {
    fail("sidecar-invalid-parameter", "edgeSelectors 必须是非空数组。");
  }
  if (shape.IsNull()) {
    fail("sidecar-shape-not-found", "边选择器输入形状为空。");
  }
  TopTools_IndexedMapOfShape edgeMap;
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);
  if (edgeMap.Extent() == 0) {
    fail("sidecar-operation-failed", "输入形状没有边，不能匹配选择器。");
  }

  struct EdgeProbe {
    int index;  // 0 基
    gp_Pnt start;
    gp_Pnt middle;
    gp_Pnt end;
  };
  std::vector<EdgeProbe> probes;
  probes.reserve(static_cast<std::size_t>(edgeMap.Extent()));
  for (int index = 1; index <= edgeMap.Extent(); ++index) {
    const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
    BRepAdaptor_Curve curve(edge);
    const double first = curve.FirstParameter();
    const double last = curve.LastParameter();
    probes.push_back({index - 1, curve.Value(first),
                      curve.Value(first + (last - first) * 0.5), curve.Value(last)});
  }

  std::vector<int> resolved;
  std::set<int> seen;
  for (std::size_t selectorIndex = 0; selectorIndex < selectors.size(); ++selectorIndex) {
    const json& selector = selectors[selectorIndex];
    const std::string label = "edgeSelectors[" + std::to_string(selectorIndex) + "]";
    if (!selector.is_object()) {
      fail("sidecar-invalid-parameter", label + " 必须是对象 {points, tolerance?}。");
    }
    if (!selector.contains("points") || !selector["points"].is_array() ||
        selector["points"].size() < 2) {
      fail("sidecar-invalid-parameter", label + ".points 至少需要 2 个 Vec3。");
    }
    const json& points = selector["points"];
    std::vector<std::array<double, 3>> parsed;
    parsed.reserve(points.size());
    for (std::size_t pointIndex = 0; pointIndex < points.size(); ++pointIndex) {
      parsed.push_back(
          parsePole(points[pointIndex], label + ".points[" + std::to_string(pointIndex) + "]"));
    }
    // 只有首/尾两点时没有可信的"中点采样"（直边可以取端点平均，曲边会偏），
    // 此时只按端点匹配；给 3 个点以上才启用中点判定（更能区分同端点的多条边）。
    const bool hasMiddleSample = parsed.size() >= 3;
    std::array<double, 3> middlePoint{};
    if (hasMiddleSample) {
      middlePoint = parsed[parsed.size() / 2];
    } else {
      for (std::size_t axis = 0; axis < 3; ++axis) {
        middlePoint[axis] = (parsed.front()[axis] + parsed.back()[axis]) * 0.5;
      }
    }
    double tolerance = 1.0e-3;
    if (selector.contains("tolerance") && !selector["tolerance"].is_null()) {
      if (!selector["tolerance"].is_number()) {
        fail("sidecar-invalid-parameter", label + ".tolerance 必须是正有限数（米）。");
      }
      tolerance = selector["tolerance"].get<double>();
      if (!std::isfinite(tolerance) || tolerance <= 0 || tolerance > 1.0) {
        fail("sidecar-invalid-parameter", label + ".tolerance 必须在 (0, 1] 米内。");
      }
    }

    const gp_Pnt selectorStart = toPnt(parsed.front());
    const gp_Pnt selectorMiddle = toPnt(middlePoint);
    const gp_Pnt selectorEnd = toPnt(parsed.back());
    const double toleranceSquared = tolerance * tolerance;
    auto near = [toleranceSquared](const gp_Pnt& a, const gp_Pnt& b) {
      return a.SquareDistance(b) <= toleranceSquared;
    };
    int matches = 0;
    int matchedIndex = -1;
    for (const EdgeProbe& probe : probes) {
      const bool sameOrientation =
          near(probe.start, selectorStart) && near(probe.end, selectorEnd);
      const bool reversedOrientation =
          near(probe.start, selectorEnd) && near(probe.end, selectorStart);
      if (!(sameOrientation || reversedOrientation)) continue;
      if (hasMiddleSample && !near(probe.middle, selectorMiddle)) continue;
      ++matches;
      matchedIndex = probe.index;
    }
    if (matches == 0) {
      fail("sidecar-invalid-parameter",
           label + " 未匹配到任何边（首/尾/中点与本地边的距离超过 tolerance=" +
               std::to_string(tolerance) + " m）；请重新选择边或改用 edgeIndices。");
    }
    if (matches > 1) {
      fail("sidecar-invalid-parameter",
           label + " 匹配到 " + std::to_string(matches) +
               " 条边（选择器几何不唯一）；请改用 edgeIndices 或缩小 tolerance。");
    }
    if (seen.insert(matchedIndex).second) resolved.push_back(matchedIndex);
  }
  if (resolved.empty()) {
    fail("sidecar-invalid-parameter", "edgeSelectors 没有解析出任何唯一边。");
  }
  return resolved;
}

namespace {

/**
 * 解析"按边号 / 全选"两种选择方式，并校验每条被选边恰好有 2 张不同相邻面。
 *
 * P269（FilletEdge）与 P305（BlendEdge）共用：两者都要求流形边（相邻面恰
 * 好 2 张）——开放边界边没有第二张面，圆角/混接曲面无从生成。选择器
 * （`edgeSelectors`）在 sidecar 层已经解析成边号，这里只处理 0 基索引。
 */
std::vector<int> collectEdgeSelection(const TopoDS_Shape& shape,
                                      const std::vector<int>& edgeIndices,
                                      bool selectAllEdges,
                                      const std::string& operation) {
  if (selectAllEdges && !edgeIndices.empty()) {
    fail("sidecar-invalid-parameter", "selectAll 与 edgeIndices 只能给一个。");
  }
  if (!selectAllEdges && edgeIndices.empty()) {
    fail("sidecar-invalid-parameter",
         "至少选择 1 条边（edgeIndices 非空，或 selectAll=true）。");
  }
  TopTools_IndexedMapOfShape edgeMap;
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);
  const int edgeCount = edgeMap.Extent();
  if (edgeCount == 0) {
    fail("sidecar-operation-failed", "输入形状没有边，不能" + operation + "。");
  }

  std::vector<int> selected;  // 0 基
  if (selectAllEdges) {
    selected.reserve(static_cast<std::size_t>(edgeCount));
    for (int index = 0; index < edgeCount; ++index) selected.push_back(index);
  } else {
    std::vector<bool> seen(static_cast<std::size_t>(edgeCount), false);
    for (const int index : edgeIndices) {
      if (index < 0 || index >= edgeCount) {
        fail("sidecar-invalid-parameter",
             "边索引越界：" + std::to_string(index) + "（该形状共 " +
                 std::to_string(edgeCount) + " 条边，0 基）。");
      }
      if (seen[static_cast<std::size_t>(index)]) {
        fail("sidecar-invalid-parameter", "边索引重复：" + std::to_string(index) + "。");
      }
      seen[static_cast<std::size_t>(index)] = true;
      selected.push_back(index);
    }
  }

  // 每个被选边必须有恰好 2 张**不同**的相邻面：开放边界/接缝/非流形边无法
  // 生成过渡面。提前判并说清楚，比让 OCCT 失败后只回 "未完成" 更可操作。
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  for (const int index : selected) {
    const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index + 1));
    TopTools_IndexedMapOfShape adjacent;
    if (edgeFaces.Contains(edge)) {
      for (const TopoDS_Shape& face : edgeFaces.FindFromKey(edge)) adjacent.Add(face);
    }
    if (adjacent.Extent() != 2) {
      fail("sidecar-operation-failed",
           "边 " + std::to_string(index) + " 有 " + std::to_string(adjacent.Extent()) +
               " 张不同相邻面（" + operation + "要求恰好 2 张）；开放边界/接缝/非流形边不支持。");
    }
  }
  return selected;
}

}  // namespace

BrepFilletResult filletBrepEdges(const TopoDS_Shape& shape,
                                 const std::vector<int>& edgeIndices,
                                 bool selectAllEdges,
                                 double radius,
                                 double deflection,
                                 int maxTriangles,
                                 const std::string& shapeId) {
  if (shape.IsNull()) {
    fail("sidecar-shape-not-found", "边圆角输入形状为空。");
  }
  requirePositive(radius, "radius");
  if (radius > kMaxFilletRadius) {
    fail("sidecar-invalid-parameter", "radius 过大（> 1000 m），请检查单位。");
  }
  requireDeflection(deflection);
  const std::vector<int> selected =
      collectEdgeSelection(shape, edgeIndices, selectAllEdges, "倒圆角");

  TopTools_IndexedMapOfShape edgeMap;
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);

  TopoDS_Shape result;
  try {
    BRepFilletAPI_MakeFillet fillet(shape);
    for (const int index : selected) {
      fillet.Add(radius, TopoDS::Edge(edgeMap(index + 1)));
    }
    fillet.Build();
    if (!fillet.IsDone()) {
      fail("sidecar-operation-failed",
           "倒圆角失败（OCCT BRepFilletAPI_MakeFillet 未完成）：radius=" +
               std::to_string(radius) + " m 可能过大，或相邻圆角在角点处相互吞并；失败轮廓 " +
               std::to_string(fillet.NbFaultyContours()) + " 条、失败顶点 " +
               std::to_string(fillet.NbFaultyVertices()) + " 个。请减小 radius 或减少所选边。");
    }
    result = fillet.Shape();
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         std::string("倒圆角时 OCCT 抛出异常：") +
             (detail.empty() ? "（无异常文本）" : detail) +
             "；请减小 radius 或减少所选边。");
  }
  if (result.IsNull()) {
    fail("sidecar-operation-failed", "倒圆角返回空形状。");
  }

  const BRepCheck_Analyzer analyzer(result);
  if (!analyzer.IsValid()) {
    fail("sidecar-operation-failed",
         "倒圆角结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；请减小 radius "
         "或减少所选边。");
  }

  // BRepFilletAPI 对实体常返回包含 solid 的 compound（不是 TopoDS_Solid 本身），
  // 所以"是否实体"按子形状里有没有 solid 判定；GProp 对 compound 一样能积分出
  // 总体积（多实体求和），这与 filletBox 的 tessellationResult 口径一致。
  const bool isSolid =
      result.ShapeType() == TopAbs_SOLID || countSubShapes(result, TopAbs_SOLID) > 0;
  double solidVolume = 0;
  if (isSolid) {
    GProp_GProps props;
    BRepGProp::VolumeProperties(result, props);
    solidVolume = props.Mass();
    if (solidVolume < 0) {
      bool windingNormalized = false;
      if (!makeOutwardSolid(result, windingNormalized)) {
        fail("sidecar-operation-failed", "倒圆角结果体积为负且无法规范化朝向。");
      }
      GProp_GProps normalized;
      BRepGProp::VolumeProperties(result, normalized);
      solidVolume = normalized.Mass();
    }
    if (!(solidVolume > 0)) {
      fail("sidecar-operation-failed",
           "倒圆角结果被判为实体但体积不是正数；请检查输入形状是否退化。");
    }
  }

  return {result,
          filletSnapshotJson(result, deflection, maxTriangles, shapeId, isSolid, solidVolume,
                             {{"selectedEdgeCount", static_cast<int>(selected.size())},
                              {"radius", radius}})};
}

/* ───────── P305：BlendEdge（边混接）与 Surface Blend（面混接） ───────── */

namespace {

/** 统一实体判定 + 体积积分（负体积时尝试规范化朝向）。 */
void resolveSolidMetrics(TopoDS_Shape& shape,
                         const std::string& operation,
                         bool& isSolid,
                         double& volume) {
  isSolid = shape.ShapeType() == TopAbs_SOLID || countSubShapes(shape, TopAbs_SOLID) > 0;
  volume = 0;
  if (!isSolid) return;
  GProp_GProps props;
  BRepGProp::VolumeProperties(shape, props);
  volume = props.Mass();
  if (volume < 0) {
    bool windingNormalized = false;
    if (!makeOutwardSolid(shape, windingNormalized)) {
      fail("sidecar-operation-failed", operation + "结果体积为负且无法规范化朝向。");
    }
    GProp_GProps normalized;
    BRepGProp::VolumeProperties(shape, normalized);
    volume = normalized.Mass();
  }
  if (!(volume > 0)) {
    fail("sidecar-operation-failed",
         operation + "结果被判为实体但体积不是正数；请检查输入形状是否退化。");
  }
}

/** 半径规律的可读描述（失败原文/结果元数据共用）。 */
std::string radiusSpecText(const BlendRadiusSpec& radii) {
  switch (radii.kind) {
    case BlendRadiusSpec::Kind::Constant:
      return "radius=" + std::to_string(radii.radius) + " m";
    case BlendRadiusSpec::Kind::TwoRadii:
      return "start=" + std::to_string(radii.startRadius) + " m, end=" +
             std::to_string(radii.endRadius) + " m（两端不同）";
    case BlendRadiusSpec::Kind::Variable: {
      std::string text = "沿边变半径（" + std::to_string(radii.points.size()) + " 个控制点）";
      return text;
    }
  }
  return "radius 规律未知";
}

void validateRadius(double radius, const std::string& label) {
  requirePositive(radius, label);
  if (radius > kMaxFilletRadius) {
    fail("sidecar-invalid-parameter", label + " 过大（> 1000 m），请检查单位。");
  }
}

}  // namespace

BrepFilletResult blendBrepEdges(const TopoDS_Shape& shape,
                                const std::vector<int>& edgeIndices,
                                bool selectAllEdges,
                                const BlendRadiusSpec& radii,
                                const std::string& continuity,
                                double angularTolerance,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId) {
  if (shape.IsNull()) {
    fail("sidecar-shape-not-found", "边混接输入形状为空。");
  }
  requireDeflection(deflection);

  GeomAbs_Shape internalContinuity = GeomAbs_C1;
  if (continuity == "G1") {
    internalContinuity = GeomAbs_C1;
  } else if (continuity == "G2") {
    internalContinuity = GeomAbs_C2;
  } else {
    fail("sidecar-invalid-parameter",
         "continuity 只支持 G1 / G2（收到 \"" + continuity +
             "\"）。圆角横截面本身只保证与支撑面相切；G2 映射到 OCCT "
             "BRepFilletAPI_MakeFillet 的**内部** C2 连续，不承诺到支撑面的曲率连续；"
             "C0/G3/CN 不支持，明确拒绝而不是降级。");
  }
  if (!(angularTolerance > 0) || angularTolerance > 1.0) {
    fail("sidecar-invalid-parameter",
         "angularTolerance 必须在 (0, 1] rad 内（默认 0.01）。");
  }

  const char* radiusMode = "constant";
  switch (radii.kind) {
    case BlendRadiusSpec::Kind::Constant:
      validateRadius(radii.radius, "radius");
      radiusMode = "constant";
      break;
    case BlendRadiusSpec::Kind::TwoRadii:
      validateRadius(radii.startRadius, "startRadius");
      validateRadius(radii.endRadius, "endRadius");
      radiusMode = "two-radii";
      break;
    case BlendRadiusSpec::Kind::Variable: {
      if (radii.points.size() < 2) {
        fail("sidecar-invalid-parameter",
             "变半径需要在 radiusLaw.points 里给至少 2 个 {t, radius} 控制点。");
      }
      if (radii.points.size() > 64) {
        fail("sidecar-invalid-parameter", "变半径控制点最多 64 个；请先抽稀。");
      }
      double previous = -1.0;
      for (std::size_t index = 0; index < radii.points.size(); ++index) {
        const auto& [t, radius] = radii.points[index];
        if (!(t > previous) || t < 0.0 || t > 1.0) {
          fail("sidecar-invalid-parameter",
               "radiusLaw.points 的 t 必须严格递增且在 [0,1] 内（第 " +
                   std::to_string(index) + " 个点 t=" + std::to_string(t) + "）。");
        }
        previous = t;
        validateRadius(radius, "radiusLaw.points[" + std::to_string(index) + "].radius");
      }
      if (std::abs(radii.points.front().first) > 1.0e-9 ||
          std::abs(radii.points.back().first - 1.0) > 1.0e-9) {
        fail("sidecar-invalid-parameter",
             "变半径控制点必须覆盖整条边：首点 t=0、末点 t=1（OCCT 的半径规律按边的"
             "相对参数 [0,1] 插值）。");
      }
      radiusMode = "variable";
      break;
    }
  }

  const std::vector<int> selected =
      collectEdgeSelection(shape, edgeIndices, selectAllEdges, "边混接");
  TopTools_IndexedMapOfShape edgeMap;
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);

  // OCCT 的两端不同半径重载用边的首/末顶点做线性规律：闭合边（首末同一
  // 顶点）没有两个端点，提前拒绝并给出替代方案，不让 OCCT 抛一句泛泛的异常。
  if (radii.kind == BlendRadiusSpec::Kind::TwoRadii) {
    for (const int index : selected) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index + 1));
      TopoDS_Vertex first;
      TopoDS_Vertex last;
      TopExp::Vertices(edge, first, last);
      if (first.IsNull() || last.IsNull() || first.IsSame(last)) {
        fail("sidecar-operation-failed",
             "边 " + std::to_string(index) +
                 " 是闭合边（首末顶点相同），不能使用“两端不同半径”；请改用常量半径或"
                 "“沿边变半径”（radiusLaw.points 首末都给同一半径即可）。");
      }
    }
  }

  TopoDS_Shape result;
  try {
    BRepFilletAPI_MakeFillet fillet(shape);
    fillet.SetContinuity(internalContinuity, angularTolerance);
    for (const int index : selected) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index + 1));
      switch (radii.kind) {
        case BlendRadiusSpec::Kind::Constant:
          fillet.Add(radii.radius, edge);
          break;
        case BlendRadiusSpec::Kind::TwoRadii:
          fillet.Add(radii.startRadius, radii.endRadius, edge);
          break;
        case BlendRadiusSpec::Kind::Variable: {
          const int count = static_cast<int>(radii.points.size());
          TColgp_Array1OfPnt2d law(1, count);
          for (int point = 0; point < count; ++point) {
            law.SetValue(point + 1,
                         gp_Pnt2d(radii.points[static_cast<std::size_t>(point)].first,
                                  radii.points[static_cast<std::size_t>(point)].second));
          }
          fillet.Add(law, edge);
          break;
        }
      }
    }
    fillet.Build();
    if (!fillet.IsDone()) {
      fail("sidecar-operation-failed",
           "边混接失败（OCCT BRepFilletAPI_MakeFillet 未完成）：continuity=" + continuity +
               "、" + radiusSpecText(radii) + "；失败轮廓 " +
               std::to_string(fillet.NbFaultyContours()) + " 条、失败顶点 " +
               std::to_string(fillet.NbFaultyVertices()) +
               " 个。请减小半径、减少所选边，或把 continuity 降为 G1。");
    }
    result = fillet.Shape();
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         std::string("边混接时 OCCT 抛出异常：") +
             (detail.empty() ? "（无异常文本）" : detail) + "；continuity=" + continuity +
             "、" + radiusSpecText(radii) +
             "。请减小半径、减少所选边，或把 continuity 降为 G1。");
  }
  if (result.IsNull()) {
    fail("sidecar-operation-failed", "边混接返回空形状。");
  }
  if (!BRepCheck_Analyzer(result).IsValid()) {
    fail("sidecar-operation-failed",
         "边混接结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；请减小半径、"
         "减少所选边，或把 continuity 降为 G1。");
  }

  bool isSolid = false;
  double solidVolume = 0;
  resolveSolidMetrics(result, "边混接", isSolid, solidVolume);

  json details = {
      {"selectedEdgeCount", static_cast<int>(selected.size())},
      {"continuity", continuity},
      {"angularTolerance", angularTolerance},
      {"radiusMode", radiusMode},
  };
  if (radii.kind == BlendRadiusSpec::Kind::Constant) {
    details["radius"] = radii.radius;
  } else if (radii.kind == BlendRadiusSpec::Kind::TwoRadii) {
    details["startRadius"] = radii.startRadius;
    details["endRadius"] = radii.endRadius;
  } else {
    json points = json::array();
    for (const auto& [t, radius] : radii.points) {
      points.push_back({{"t", t}, {"radius", radius}});
    }
    details["radiusLaw"] = {{"type", "variable"}, {"points", std::move(points)}};
  }
  return {result,
          filletSnapshotJson(result, deflection, maxTriangles, shapeId, isSolid, solidVolume,
                             details)};
}

BrepFilletResult blendBrepSurfaces(const TopoDS_Shape& shape,
                                   const std::vector<int>& edgeIndices,
                                   const std::string& continuity,
                                   const std::string& output,
                                   double tolerance,
                                   double deflection,
                                   int maxTriangles,
                                   const std::string& shapeId) {
  if (shape.IsNull()) {
    fail("sidecar-shape-not-found", "面混接输入形状为空。");
  }
  requireDeflection(deflection);
  if (!(tolerance > 0) || tolerance > 1.0) {
    fail("sidecar-invalid-parameter",
         "tolerance 必须在 (0, 1] m 内（默认 1e-4；建筑构件通常 1e-4~1e-3）。");
  }

  GeomAbs_Shape order = GeomAbs_C0;
  if (continuity == "G0") {
    order = GeomAbs_C0;
  } else if (continuity == "G1") {
    order = GeomAbs_G1;
  } else if (continuity == "G2") {
    fail("sidecar-invalid-parameter",
         "面混接本批只支持 G0 / G1。G2 需要 BRepOffsetAPI_MakeFilling 的曲率约束，"
         "本实现没有对任意边界验证 G2 误差，明确拒绝而不是给出未经证实的连续性。");
  } else {
    fail("sidecar-invalid-parameter",
         "continuity 只支持 G0 / G1（收到 \"" + continuity + "\"）；G2 明确不支持。");
  }
  if (output != "face" && output != "shell") {
    fail("sidecar-invalid-parameter",
         "output 只支持 \"face\"（只返回混接面）或 \"shell\"（与输入形状缝合）。");
  }

  if (edgeIndices.size() != 2) {
    fail("sidecar-invalid-parameter",
         "面混接需要恰好 2 条边界边（收到 " + std::to_string(edgeIndices.size()) + " 条）。");
  }
  TopTools_IndexedMapOfShape edgeMap;
  TopExp::MapShapes(shape, TopAbs_EDGE, edgeMap);
  const int edgeCount = edgeMap.Extent();
  if (edgeIndices[0] == edgeIndices[1]) {
    fail("sidecar-invalid-parameter", "面混接的两条边界边不能是同一条边。");
  }
  for (std::size_t index = 0; index < edgeIndices.size(); ++index) {
    if (edgeIndices[index] < 0 || edgeIndices[index] >= edgeCount) {
      fail("sidecar-invalid-parameter",
           "edgeIndices[" + std::to_string(index) + "]=" + std::to_string(edgeIndices[index]) +
               " 越界（该形状共 " + std::to_string(edgeCount) + " 条边，0 基）。");
    }
  }

  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  auto adjacentFaces = [&](const TopoDS_Edge& edge) {
    TopTools_IndexedMapOfShape adjacent;
    if (edgeFaces.Contains(edge)) {
      for (const TopoDS_Shape& face : edgeFaces.FindFromKey(edge)) adjacent.Add(face);
    }
    return adjacent;
  };

  std::vector<TopoDS_Face> supports(2);
  for (std::size_t index = 0; index < 2; ++index) {
    const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(edgeIndices[index] + 1));
    const TopTools_IndexedMapOfShape adjacent = adjacentFaces(edge);
    if (adjacent.Extent() != 1) {
      fail("sidecar-operation-failed",
           "边 " + std::to_string(edgeIndices[index]) + " 有 " +
               std::to_string(adjacent.Extent()) +
               " 张不同相邻面；面混接的两条边必须都是**开放边界边**（相邻面恰好 1 张），"
               "切向才唯一；相邻面 2 张的实体棱请改用边混接（BlendEdge）。");
    }
    supports[index] = TopoDS::Face(adjacent(1));
  }

  // 找包含这两条边的**自由边界环**。只给两条边时 OCCT 自动补的自由边不会
  // 并进 wire（实测 fill 面 BRepCheck 无效）；真实语义应当是"混接面填满这个
  // 开口"，所以把同一自由边界环的所有边都加成边界约束：两条选中边按请求的
  // G0/G1，其余边只作 C0 边界。两条选边不在同一环上则明确拒绝。
  std::vector<int> freeEdges;
  for (int index = 0; index < edgeCount; ++index) {
    if (adjacentFaces(TopoDS::Edge(edgeMap(index + 1))).Extent() == 1) {
      freeEdges.push_back(index);
    }
  }
  auto sameVertex = [](const TopoDS_Vertex& left, const TopoDS_Vertex& right) {
    if (left.IsNull() || right.IsNull()) return false;
    if (left.IsSame(right)) return true;
    return BRep_Tool::Pnt(left).Distance(BRep_Tool::Pnt(right)) <= 1.0e-7;
  };
  std::vector<bool> inLoop(static_cast<std::size_t>(edgeCount), false);
  std::vector<int> loop;
  std::vector<int> stack{edgeIndices[0]};
  inLoop[static_cast<std::size_t>(edgeIndices[0])] = true;
  while (!stack.empty()) {
    const int current = stack.back();
    stack.pop_back();
    loop.push_back(current);
    TopoDS_Vertex first;
    TopoDS_Vertex last;
    TopExp::Vertices(TopoDS::Edge(edgeMap(current + 1)), first, last);
    for (const int candidate : freeEdges) {
      if (inLoop[static_cast<std::size_t>(candidate)]) continue;
      TopoDS_Vertex candidateFirst;
      TopoDS_Vertex candidateLast;
      TopExp::Vertices(TopoDS::Edge(edgeMap(candidate + 1)), candidateFirst, candidateLast);
      const bool touches = sameVertex(first, candidateFirst) ||
                           sameVertex(first, candidateLast) ||
                           sameVertex(last, candidateFirst) || sameVertex(last, candidateLast);
      if (touches) {
        inLoop[static_cast<std::size_t>(candidate)] = true;
        stack.push_back(candidate);
      }
    }
  }
  if (!inLoop[static_cast<std::size_t>(edgeIndices[1])]) {
    fail("sidecar-operation-failed",
         "两条边界边不在同一个自由边界环上（边 " + std::to_string(edgeIndices[0]) +
             " 与边 " + std::to_string(edgeIndices[1]) +
             " 没有通过端点连通）；面混接需要同一个开口的两条对边。");
  }
  // Add 顺序影响 MakeFilling 的初值/解；按边号升序加入，保证同一输入可复现
  // （BFS 只用来找环，不用它的遍历顺序当 wire 顺序）。
  std::sort(loop.begin(), loop.end());

  TopoDS_Shape fillShape;
  double g0Error = 0;
  double g1Error = 0;
  try {
    BRepOffsetAPI_MakeFilling filling(3, 15, 3, Standard_False, 1.0e-5, tolerance, 0.01, 0.1, 8, 9);
    for (const int index : loop) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index + 1));
      const bool selected = index == edgeIndices[0] || index == edgeIndices[1];
      if (selected && order == GeomAbs_G1) {
        filling.Add(edge, supports[index == edgeIndices[0] ? 0 : 1], GeomAbs_G1, Standard_True);
      } else {
        filling.Add(edge, GeomAbs_C0, Standard_True);
      }
    }
    filling.Build();
    if (!filling.IsDone()) {
      fail("sidecar-operation-failed",
           "面混接失败（OCCT BRepOffsetAPI_MakeFilling 未完成）：continuity=" + continuity +
               "、tolerance=" + std::to_string(tolerance) +
               " m。边界环可能方向不一致或相切约束冲突；请改用 G0 或重新选择边界。");
    }
    fillShape = filling.Shape();
    if (fillShape.IsNull()) {
      fail("sidecar-operation-failed", "面混接返回空形状。");
    }
    g0Error = filling.G0Error();
    g1Error = order == GeomAbs_G1 ? filling.G1Error() : 0.0;
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         std::string("面混接时 OCCT 抛出异常：") +
             (detail.empty() ? "（无异常文本）" : detail) + "；continuity=" + continuity +
             "、tolerance=" + std::to_string(tolerance) +
             " m。请改用 G0 或重新选择边界。");
  }
  // MakeFilling 的"未完成=失败"之外还有"完成但约束没满足"：G1 时实测有的
  // 边界环（例如开口盒的顶面四边）解出的面与支撑面成 90°，G1Error≈π/2。
  // 这里按实测误差判定，不把"请求了 G1"当成"得到 G1"。
  if (g0Error > std::max(1.0e-3, tolerance * 10.0)) {
    fail("sidecar-operation-failed",
         "面混接结果没有贴住边界（G0Error=" + std::to_string(g0Error) +
             " m）；请重新选择边界或增大 tolerance。");
  }
  if (order == GeomAbs_G1 && g1Error > kMaxSurfaceBlendG1Error) {
    fail("sidecar-operation-failed",
         "面混接的 G1 相切约束没有被满足（最大法向角误差 " + std::to_string(g1Error) +
             " rad ≈ " + std::to_string(g1Error * 57.29577951308232) +
             "°；上限 " + std::to_string(kMaxSurfaceBlendG1Error) +
             " rad）。这个边界环上 OCCT 的填充解与支撑面相切不可行；请改用 G0，"
             "或换两条开放边界边。");
  }
  if (!BRepCheck_Analyzer(fillShape).IsValid()) {
    fail("sidecar-operation-failed",
         "面混接结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；请改用 G0 或"
         "重新选择边界。");
  }

  const int blendFaceCount = countSubShapes(fillShape, TopAbs_FACE);
  TopoDS_Shape result = fillShape;
  bool sewn = false;
  if (output == "shell") {
    BRepBuilderAPI_Sewing sewing(tolerance);
    sewing.Add(shape);
    sewing.Add(fillShape);
    sewing.Perform();
    const TopoDS_Shape sewed = sewing.SewedShape();
    if (sewed.IsNull()) {
      fail("sidecar-operation-failed",
           "面混接面已生成，但与输入形状缝合失败（BRepBuilderAPI_Sewing 返回空）；"
           "请增大 tolerance，或改用 output=\"face\" 只取混接面。");
    }
    // 缝合后如果恰好一张闭合壳，提升为 solid（与 meshToBrep 同口径）。
    result = promoteClosedShell(sewed);
    sewn = true;
    if (!BRepCheck_Analyzer(result).IsValid()) {
      fail("sidecar-operation-failed",
           "面混接缝合结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；"
           "请增大 tolerance，或改用 output=\"face\"。");
    }
  }

  bool isSolid = false;
  double solidVolume = 0;
  resolveSolidMetrics(result, "面混接", isSolid, solidVolume);

  json details = {
      {"continuity", continuity},
      {"output", output},
      {"blendFaceCount", blendFaceCount},
      {"g0Error", g0Error},
      {"g1Error", g1Error},
      {"sewn", sewn},
      {"boundaryEdgeCount", static_cast<int>(loop.size())},
      {"sourceFaceCount", countSubShapes(shape, TopAbs_FACE)},
      {"tolerance", tolerance},
  };
  return {result,
          filletSnapshotJson(result, deflection, maxTriangles, shapeId, isSolid, solidVolume,
                             details)};
}

/* ─────────────── 面级反修剪（P307：B-Rep 单面 Untrim） ─────────────── */

namespace {

/** 曲面类型的中文可读名；未知类型回 OCCT 类名（不猜语义）。 */
std::string surfaceTypeLabel(const Handle(Geom_Surface)& surface) {
  const std::string type = surface->DynamicType()->Name();
  if (type == "Geom_Plane") return "平面（Geom_Plane，自然参数域无界）";
  if (type == "Geom_CylindricalSurface") {
    return "圆柱面（Geom_CylindricalSurface，U 方向周期/局部无界）";
  }
  if (type == "Geom_ConicalSurface") {
    return "圆锥面（Geom_ConicalSurface，U 方向周期/局部无界）";
  }
  if (type == "Geom_SphericalSurface") {
    return "球面（Geom_SphericalSurface，UV 双周期）";
  }
  if (type == "Geom_ToroidalSurface") {
    return "圆环面（Geom_ToroidalSurface，UV 双周期）";
  }
  if (type == "Geom_SurfaceOfLinearExtrusion") {
    return "拉伸曲面（Geom_SurfaceOfLinearExtrusion，长度方向无界）";
  }
  if (type == "Geom_SurfaceOfRevolution") {
    return "旋转曲面（Geom_SurfaceOfRevolution，角度/母线方向无界）";
  }
  if (type == "Geom_OffsetSurface") {
    return "偏移曲面（Geom_OffsetSurface，自然域随底层曲面）";
  }
  return type + "（非 B 样条曲面，未实现自然域重建）";
}

/** 面级反修剪结果的完整快照（与 fillet 快照同口径 + 面/自然域信息）。 */
json untrimFaceSnapshotJson(const TopoDS_Shape& shape,
                            double previousFaceArea,
                            double newFaceArea,
                            int faceId,
                            const Handle(Geom_BSplineSurface)& surface,
                            double sewTolerance,
                            bool sewApplied,
                            double deflection,
                            int maxTriangles,
                            const std::string& shapeId) {
  MeshResult meshed = buildMesh(shape, deflection, 0.5, maxTriangles);
  const Bounds bounds = computeBounds(shape);
  const double area = surfaceArea(shape);
  const int faceCount = countSubShapes(shape, TopAbs_FACE);
  const int edgeCount = countSubShapes(shape, TopAbs_EDGE);
  const int vertexCount = countSubShapes(shape, TopAbs_VERTEX);
  const bool solid = countSubShapes(shape, TopAbs_SOLID) > 0;

  std::vector<int> triangleCounts(static_cast<std::size_t>(faceCount), 0);
  for (const auto& triangleFace : meshed.mesh["faceOfTriangle"]) {
    const int index = triangleFace.get<int>();
    if (index >= 0 && index < faceCount) ++triangleCounts[static_cast<std::size_t>(index)];
  }

  json faceAreas = json::array();
  json faceTriangleCounts = json::array();
  int faceIndex = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(explorer.Current());
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    faceAreas.push_back(props.Mass());
    faceTriangleCounts.push_back(triangleCounts[static_cast<std::size_t>(faceIndex)]);
    ++faceIndex;
  }

  json edges = json::array();
  int freeEdgeCount = 0;
  int nonManifoldEdgeCount = 0;
  {
    TopTools_DataMapOfShapeInteger faceIndices;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceIndices.Bind(explorer.Current(), nextFaceIndex);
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
          if (faceIndices.IsBound(face)) adjacent.push_back(faceIndices.Find(face));
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      if (adjacent.size() == 1) ++freeEdgeCount;
      else if (adjacent.size() > 2) ++nonManifoldEdgeCount;
      edges.push_back({
          {"points", edgePolyline(edge, deflection)},
          {"faceIndices", adjacent},
      });
    }
  }
  // `closed` 与 meshToBrep 同口径：每条边恰好两面才是封闭壳。
  const bool closed = freeEdgeCount == 0 && nonManifoldEdgeCount == 0;

  const std::string brep = exportBrepText(shape);
  {
    const TopoDS_Shape restored = importBrepText(brep);
    if (countSubShapes(restored, TopAbs_FACE) != faceCount ||
        std::abs(surfaceArea(restored) - area) > 1.0e-7 * std::max(1.0, area)) {
      fail("sidecar-operation-failed",
           "面级反修剪结果的 BRep 字节读回后面数/面积与写入前不一致（序列化问题）。");
    }
  }

  double u1 = 0;
  double u2 = 0;
  double v1 = 0;
  double v2 = 0;
  surface->Bounds(u1, u2, v1, v2);

  return {
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", solid},
      {"valid", true},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", std::move(meshed.mesh)},
      {"topology",
       {{"solid", solid},
        {"faceAreas", std::move(faceAreas)},
        {"faceTriangleCounts", std::move(faceTriangleCounts)},
        {"edges", std::move(edges)}}},
      {"faceId", faceId},
      {"previousFaceArea", previousFaceArea},
      {"newFaceArea", newFaceArea},
      {"naturalBounds", {{"u", json::array({u1, u2})}, {"v", json::array({v1, v2})}}},
      {"surfaceType", "bspline"},
      {"degreeU", surface->UDegree()},
      {"degreeV", surface->VDegree()},
      {"closed", closed},
      {"freeEdgeCount", freeEdgeCount},
      {"nonManifoldEdgeCount", nonManifoldEdgeCount},
      {"sewTolerance", sewTolerance},
      {"sewApplied", sewApplied},
  };
}

/**
 * 逐面面积序列是否保持不变（只允许目标面变化）。
 *
 * 缝合会重建壳；若它改变了其它面的顺序，"其它面不变"就无法保证（逐面颜色
 * 按面号存储会串色）。这里逐位比较其它面的面积，任何漂移都退回 ReShape
 * 结果（保留面序），而不是把可能串色的壳写进文档。
 */
bool otherFaceAreasPreserved(const std::vector<double>& before,
                             const std::vector<double>& after,
                             int faceId) {
  if (before.size() != after.size() || faceId < 0 ||
      static_cast<std::size_t>(faceId) >= before.size()) {
    return false;
  }
  for (std::size_t index = 0; index < before.size(); ++index) {
    if (static_cast<int>(index) == faceId) continue;
    const double scale = std::max(1.0, std::abs(before[index]));
    if (std::abs(before[index] - after[index]) > 1.0e-7 * scale) return false;
  }
  return true;
}

/** 若结果只剩一张封闭壳，提升为 Solid（保留实体的体积/查询语义）。 */
TopoDS_Shape promoteSingleClosedShell(const TopoDS_Shape& shape, bool& solid) {
  solid = false;
  if (shape.ShapeType() == TopAbs_SOLID) {
    solid = true;
    return shape;
  }
  if (shape.ShapeType() != TopAbs_SHELL) return shape;
  const TopoDS_Shell shell = TopoDS::Shell(shape);
  if (!shell.Closed()) return shape;
  BRepBuilderAPI_MakeSolid makeSolid(shell);
  if (!makeSolid.IsDone()) return shape;
  const TopoDS_Solid result = makeSolid.Solid();
  const BRepCheck_Analyzer analyzer(result);
  if (!analyzer.IsValid()) return shape;
  solid = true;
  return result;
}

}  // namespace

UntrimFaceResult untrimBrepFace(const TopoDS_Shape& shape,
                                int faceId,
                                double sewTolerance,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId) {
  if (shape.IsNull()) {
    fail("sidecar-shape-not-found", "面级反修剪的输入形状为空。");
  }
  requireDeflection(deflection);
  requirePositive(sewTolerance, "tolerance");
  if (sewTolerance > 1.0) {
    fail("sidecar-invalid-parameter", "tolerance 过大（> 1 m），请检查单位。");
  }

  std::vector<TopoDS_Face> faces;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    faces.push_back(TopoDS::Face(explorer.Current()));
  }
  const int faceCount = static_cast<int>(faces.size());
  if (faceCount == 0) {
    fail("sidecar-operation-failed", "输入形状没有面，无法做面级反修剪。");
  }
  if (faceId < 0 || faceId >= faceCount) {
    fail("sidecar-invalid-parameter",
         "faceId " + std::to_string(faceId) + " 越界（该形状共 " + std::to_string(faceCount) +
             " 张面，0 基）；请先刷新多重曲面面号再试。");
  }
  const TopoDS_Face& target = faces[static_cast<std::size_t>(faceId)];

  TopLoc_Location location;
  const Handle(Geom_Surface) surface = BRep_Tool::Surface(target, location);
  if (surface.IsNull()) {
    fail("sidecar-operation-failed",
         "第 " + std::to_string(faceId) + " 张面没有可用的底层曲面（BRep_Tool::Surface 为空）。");
  }
  const Handle(Geom_BSplineSurface) bspline = Handle(Geom_BSplineSurface)::DownCast(surface);
  if (bspline.IsNull()) {
    fail("sidecar-operation-failed",
         "第 " + std::to_string(faceId) + " 张面的底层曲面是 " +
             surfaceTypeLabel(surface) +
             "；自然参数域无界/无法按自然域重建，面级反修剪只支持 B 样条曲面。"
             "解析面（平面/圆柱/球面等）请先重建为 B 样条面，或使用曲面级「恢复修剪」。");
  }

  double u1 = 0;
  double u2 = 0;
  double v1 = 0;
  double v2 = 0;
  bspline->Bounds(u1, u2, v1, v2);
  if (!std::isfinite(u1) || !std::isfinite(u2) || !std::isfinite(v1) || !std::isfinite(v2) ||
      !(u2 > u1) || !(v2 > v1)) {
    fail("sidecar-operation-failed",
         "第 " + std::to_string(faceId) +
             " 张面的 B 样条曲面自然参数域无效（UV 界不是有限递增区间）；无法重建未修剪面。");
  }

  // 原面若已经是自然参数域（单外环 + UV 界与自然域一致）就是空操作：
  // 明确拒绝，不返回一份"看起来成功"的同一张面。
  int wireCount = 0;
  for (TopExp_Explorer wire(target, TopAbs_WIRE); wire.More(); wire.Next()) ++wireCount;
  double tu1 = 0;
  double tu2 = 0;
  double tv1 = 0;
  double tv2 = 0;
  BRepTools::UVBounds(target, tu1, tu2, tv1, tv2);
  const double uSpan = std::abs(u2 - u1);
  const double vSpan = std::abs(v2 - v1);
  const double uvScale = std::max({1.0, uSpan, vSpan});
  const bool boundsMatch =
      std::abs(tu1 - u1) <= 1.0e-7 * uvScale && std::abs(tu2 - u2) <= 1.0e-7 * uvScale &&
      std::abs(tv1 - v1) <= 1.0e-7 * uvScale && std::abs(tv2 - v2) <= 1.0e-7 * uvScale;
  if (wireCount <= 1 && boundsMatch) {
    fail("sidecar-operation-failed",
         "第 " + std::to_string(faceId) +
             " 张面已经是 B 样条曲面的自然参数域（未修剪），无需反修剪；未写回任何结果。");
  }

  GProp_GProps previousProps;
  BRepGProp::SurfaceProperties(target, previousProps);
  const double previousFaceArea = previousProps.Mass();

  TopoDS_Face naturalFace;
  try {
    // 自然域面：B 样条面是有界曲面，MakeFace(Geom_Surface, Tol) 按自然 UV 界建面。
    BRepBuilderAPI_MakeFace makeFace(bspline, 1.0e-7);
    if (!makeFace.IsDone()) {
      fail("sidecar-operation-failed",
           "OCCT 未能按第 " + std::to_string(faceId) +
               " 张面的自然参数域建面（BRepBuilderAPI_MakeFace 未完成）；未写回任何结果。");
    }
    naturalFace = makeFace.Face();
  } catch (const SidecarError&) {
    throw;
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         "按自然参数域重建第 " + std::to_string(faceId) + " 张面时 OCCT 抛出异常：" +
             (detail.empty() ? "（无异常文本）" : detail) + "；未写回任何结果。");
  }
  if (naturalFace.IsNull()) {
    fail("sidecar-operation-failed",
         "按自然参数域重建第 " + std::to_string(faceId) + " 张面得到空面；未写回任何结果。");
  }
  if (!location.IsIdentity()) naturalFace = TopoDS::Face(naturalFace.Moved(location));
  {
    const BRepCheck_Analyzer naturalAnalyzer(naturalFace);
    if (!naturalAnalyzer.IsValid()) {
      fail("sidecar-operation-failed",
           "按自然参数域重建的第 " + std::to_string(faceId) +
               " 张面未通过 BRepCheck_Analyzer（几何无效）；未写回任何结果。");
    }
  }
  GProp_GProps naturalProps;
  BRepGProp::SurfaceProperties(naturalFace, naturalProps);
  const double newFaceArea = naturalProps.Mass();
  if (!(newFaceArea > 0)) {
    fail("sidecar-operation-failed",
         "按自然参数域重建的第 " + std::to_string(faceId) +
             " 张面面积不是正数（几何退化）；未写回任何结果。");
  }

  // 替换单张面：其它面保持原 TShape 不变（这是"其它面不变"的结构保证）。
  TopoDS_Shape replaced;
  try {
    BRepTools_ReShape reshape;
    reshape.Replace(target, naturalFace);
    replaced = reshape.Apply(shape);
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         "替换第 " + std::to_string(faceId) + " 张面时 OCCT 抛出异常：" +
             (detail.empty() ? "（无异常文本）" : detail) + "；未写回任何结果。");
  }
  if (replaced.IsNull()) {
    fail("sidecar-operation-failed",
         "替换第 " + std::to_string(faceId) + " 张面后得到空形状；未写回任何结果。");
  }

  std::vector<double> previousAreas;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(explorer.Current(), props);
    previousAreas.push_back(props.Mass());
  }

  // 尽量缝合共享边：自然域超出原修剪边界时无法缝合的地方会成为自由边，这是
  // 反修剪的几何事实（如实报告 closed=false），不是失败；只有缝合后拓扑丢面/
  // 面序变化/结果无效才回退或拒绝。
  TopoDS_Shape finalShape = replaced;
  bool sewApplied = false;
  try {
    BRepBuilderAPI_Sewing sewing(sewTolerance);
    sewing.Add(replaced);
    sewing.Perform();
    const TopoDS_Shape sewed = sewing.SewedShape();
    if (!sewed.IsNull()) {
      const int sewedFaceCount = countSubShapes(sewed, TopAbs_FACE);
      std::vector<double> sewedAreas;
      for (TopExp_Explorer explorer(sewed, TopAbs_FACE); explorer.More(); explorer.Next()) {
        GProp_GProps props;
        BRepGProp::SurfaceProperties(explorer.Current(), props);
        sewedAreas.push_back(props.Mass());
      }
      if (sewedFaceCount == faceCount &&
          otherFaceAreasPreserved(previousAreas, sewedAreas, faceId)) {
        finalShape = sewed;
        sewApplied = true;
      }
    }
  } catch (const Standard_Failure&) {
    // 缝合失败不影响已完成的单面替换：保留 ReShape 结果并如实标 sewApplied=false。
    finalShape = replaced;
    sewApplied = false;
  }
  if (finalShape.IsNull()) {
    fail("sidecar-operation-failed",
         "面级反修剪结果为空（替换/缝合都没有得到形状）；未写回任何结果。");
  }

  bool solid = false;
  finalShape = promoteSingleClosedShell(finalShape, solid);

  const BRepCheck_Analyzer analyzer(finalShape);
  if (!analyzer.IsValid()) {
    fail("sidecar-operation-failed",
         "面级反修剪结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；"
         "请确认该面与相邻面没有相互穿插，或换一张面再试。");
  }

  return {finalShape,
          untrimFaceSnapshotJson(finalShape, previousFaceArea, newFaceArea, faceId, bspline,
                                 sewTolerance, sewApplied, deflection, maxTriangles, shapeId)};
}

/* ─────────────────────── 曲线网建面（P274 NetworkSrf） ─────────────────────── */

namespace {

/** 去重阈值：连续两点距离小于它视为重复点（避免插值矩阵奇异）。 */
constexpr double kDuplicatePointTolerance = 1.0e-12;

using NetworkPoint = std::array<double, 3>;
using NetworkPolyline = std::vector<NetworkPoint>;

double distanceSquared(const NetworkPoint& a, const NetworkPoint& b) {
  const double dx = a[0] - b[0];
  const double dy = a[1] - b[1];
  const double dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

/** 去掉连续重复点；不做曲线光顺（插值曲线按输入点走）。 */
NetworkPolyline cleanNetworkPolyline(const NetworkPolyline& raw) {
  NetworkPolyline cleaned;
  cleaned.reserve(raw.size());
  for (const NetworkPoint& point : raw) {
    if (!cleaned.empty() &&
        distanceSquared(cleaned.back(), point) <= kDuplicatePointTolerance) {
      continue;
    }
    cleaned.push_back(point);
  }
  return cleaned;
}

/**
 * 折线 → 过点 B 样条曲线。
 *
 * 用 `GeomAPI_Interpolate`（不是近似）：曲线网建面要求边界**精确**穿过输入点；
 * 端点/中点采样不一致会让 UI 里的曲线与成面边界对不上。2 个点也能插值出
 * 一次（直线）B 样条，不需要单独走 `Geom_Line` 分支。
 */
Handle(Geom_Curve) makeNetworkCurve(const NetworkPolyline& points, const std::string& label) {
  if (points.size() < 2) {
    fail("sidecar-invalid-parameter", label + " 至少需要 2 个点。");
  }
  if (static_cast<int>(points.size()) > kMaxNetworkCurvePoints) {
    fail("sidecar-limit-exceeded",
         label + " 有 " + std::to_string(points.size()) + " 个点，超过单条曲线上限 " +
             std::to_string(kMaxNetworkCurvePoints) + "；请先抽稀。");
  }
  Handle(TColgp_HArray1OfPnt) array =
      new TColgp_HArray1OfPnt(1, static_cast<Standard_Integer>(points.size()));
  for (std::size_t index = 0; index < points.size(); ++index) {
    const NetworkPoint& point = points[index];
    array->SetValue(static_cast<Standard_Integer>(index) + 1,
                    gp_Pnt(point[0], point[1], point[2]));
  }
  try {
    GeomAPI_Interpolate interpolate(array, Standard_False, 1.0e-7);
    interpolate.Perform();
    if (!interpolate.IsDone() || interpolate.Curve().IsNull()) {
      fail("sidecar-operation-failed",
           label + " 的 B 样条插值未完成（可能共线退化/点距过大）；请检查曲线坐标。");
    }
    return Handle(Geom_Curve)(interpolate.Curve().get());
  } catch (const SidecarError&) {
    throw;
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         label + " 的 B 样条插值时 OCCT 抛出异常：" +
             (detail.empty() ? "（无异常文本）" : detail));
  }
}

int findRoot(std::vector<int>& parent, int index) {
  int root = index;
  while (parent[static_cast<std::size_t>(root)] != root) {
    root = parent[static_cast<std::size_t>(root)];
  }
  while (parent[static_cast<std::size_t>(index)] != index) {
    const int next = parent[static_cast<std::size_t>(index)];
    parent[static_cast<std::size_t>(index)] = root;
    index = next;
  }
  return root;
}

void unionRoots(std::vector<int>& parent, int a, int b) {
  const int rootA = findRoot(parent, a);
  const int rootB = findRoot(parent, b);
  if (rootA != rootB) parent[static_cast<std::size_t>(rootB)] = rootA;
}

/**
 * 3/4 条曲线 → 单闭环的有向折线（首尾相接）。
 *
 * 端点按 `tolerance` 合并；每个合并点必须恰好有 2 个端点（简单闭环），否则
 * 明确失败：端点不接（1 个）或多条曲线共用端点/分支（>2 个）。合并点合法时
 * 沿环走一圈，自动决定每条曲线的朝向（必要时反转折线）。
 */
std::vector<NetworkPolyline> closeNetworkLoop(const std::vector<NetworkPolyline>& curves,
                                              double tolerance) {
  const int curveCount = static_cast<int>(curves.size());
  const int endpointCount = curveCount * 2;
  std::vector<int> parent(static_cast<std::size_t>(endpointCount));
  for (int index = 0; index < endpointCount; ++index) parent[static_cast<std::size_t>(index)] = index;

  auto pointOf = [&curves](int endpoint) -> const NetworkPoint& {
    const int curve = endpoint / 2;
    return endpoint % 2 == 0 ? curves[static_cast<std::size_t>(curve)].front()
                             : curves[static_cast<std::size_t>(curve)].back();
  };
  const double toleranceSquared = tolerance * tolerance;
  for (int a = 0; a < endpointCount; ++a) {
    for (int b = a + 1; b < endpointCount; ++b) {
      if (distanceSquared(pointOf(a), pointOf(b)) <= toleranceSquared) {
        unionRoots(parent, a, b);
      }
    }
  }
  std::map<int, std::vector<int>> groups;
  for (int endpoint = 0; endpoint < endpointCount; ++endpoint) {
    groups[findRoot(parent, endpoint)].push_back(endpoint);
  }
  for (const auto& entry : groups) {
    const std::vector<int>& endpoints = entry.second;
    if (endpoints.size() == 2) continue;
    const int endpoint = endpoints.front();
    const int curve = endpoint / 2;
    const std::string endName = endpoint % 2 == 0 ? "起点" : "终点";
    if (endpoints.size() == 1) {
      fail("sidecar-operation-failed",
           "曲线网不闭合：curves[" + std::to_string(curve) + "] 的" + endName +
               "没有与任何其它曲线的端点相接（容差 " + std::to_string(tolerance) +
               " m）；请让相邻边界端点相接，或增大 tolerance。");
    }
    fail("sidecar-operation-failed",
         "曲线网端点分叉：curves[" + std::to_string(curve) + "] 的" + endName + "附近有 " +
             std::to_string(endpoints.size()) +
             " 个端点重合（简单闭环要求恰好 2 个）；请移开重叠曲线或缩小 tolerance。");
  }

  const int startNode = findRoot(parent, 0);
  std::vector<bool> used(static_cast<std::size_t>(curveCount), false);
  std::vector<NetworkPolyline> loop;
  loop.reserve(static_cast<std::size_t>(curveCount));
  int currentCurve = 0;
  int entryNode = startNode;
  int exitNode = findRoot(parent, 1);
  for (int step = 0; step < curveCount; ++step) {
    if (used[static_cast<std::size_t>(currentCurve)]) {
      fail("sidecar-operation-failed",
           "曲线网不构成单一闭环：在 curves[" + std::to_string(currentCurve) +
               "] 处提前回到已使用的曲线。");
    }
    used[static_cast<std::size_t>(currentCurve)] = true;
    const int frontEndpoint = currentCurve * 2;
    const int backEndpoint = currentCurve * 2 + 1;
    int entryEndpoint = -1;
    if (findRoot(parent, frontEndpoint) == entryNode) entryEndpoint = frontEndpoint;
    else if (findRoot(parent, backEndpoint) == entryNode) entryEndpoint = backEndpoint;
    if (entryEndpoint < 0) {
      fail("sidecar-operation-failed",
           "曲线网不闭合：curves[" + std::to_string(currentCurve) +
               "] 的端点不在当前环的连接点上。");
    }
    const bool reversed = entryEndpoint == backEndpoint;
    NetworkPolyline points = curves[static_cast<std::size_t>(currentCurve)];
    if (reversed) std::reverse(points.begin(), points.end());
    loop.push_back(std::move(points));
    const int exitEndpoint = reversed ? frontEndpoint : backEndpoint;
    exitNode = findRoot(parent, exitEndpoint);
    // 合并点恰好 2 个端点；另一个端点就是下一条曲线。
    int nextEndpoint = -1;
    for (const int endpoint : groups[exitNode]) {
      if (endpoint != exitEndpoint) nextEndpoint = endpoint;
    }
    if (nextEndpoint < 0) {
      fail("sidecar-operation-failed", "曲线网闭环遍历失败：连接点没有第二条曲线。");
    }
    const int nextCurve = nextEndpoint / 2;
    if (step == curveCount - 1) {
      if (nextCurve != 0 || exitNode != startNode) {
        fail("sidecar-operation-failed",
             "曲线网不构成单一闭环：走完 " + std::to_string(curveCount) +
                 " 条曲线后没有回到起点（可能分成多个环）。");
      }
      continue;
    }
    if (used[static_cast<std::size_t>(nextCurve)]) {
      fail("sidecar-operation-failed",
           "曲线网不构成单一闭环：在 " + std::to_string(step + 1) + " 条曲线后提前闭合，" +
               "还有曲线未接入。");
    }
    currentCurve = nextCurve;
    entryNode = exitNode;
  }
  return loop;
}

/**
 * 3/4 条闭环 → Coons 填充面（`GeomFill_ConstrainedFilling`）。
 *
 * 这是 OCCT 里"按边界/曲线网生成 B 样条面"的正确入口；2×2 曲线网的四条边界
 * 就是它的四条 bound，结果与双线性 Coons 面一致。
 */
Handle(Geom_BSplineSurface) fillNetworkLoop(const std::vector<NetworkPolyline>& loop) {
  std::vector<Handle(GeomFill_Boundary)> bounds;
  bounds.reserve(loop.size());
  for (std::size_t index = 0; index < loop.size(); ++index) {
    Handle(Geom_Curve) curve =
        makeNetworkCurve(loop[index], "curves[" + std::to_string(index) + "]");
    Handle(GeomAdaptor_Curve) adaptor = new GeomAdaptor_Curve(curve);
    // 边界容差取 1e-6 m（建筑尺度下远小于输入精度）；角度容差 1e-3 rad。
    bounds.push_back(new GeomFill_SimpleBound(adaptor, 1.0e-6, 1.0e-3));
  }
  try {
    GeomFill_ConstrainedFilling filling(8, 9);
    if (bounds.size() == 3) {
      filling.Init(bounds[0], bounds[1], bounds[2]);
    } else {
      filling.Init(bounds[0], bounds[1], bounds[2], bounds[3]);
    }
    return filling.Surface();
  } catch (const SidecarError&) {
    throw;
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         "曲线网填充面时 OCCT 抛出异常：" + (detail.empty() ? "（无异常文本）" : detail) +
             "；请检查边界是否单闭环/是否自交。");
  }
}

/** 2 条曲线 → `GeomFill_NSections` 两张截面的放样面（规则/直纹面）。 */
Handle(Geom_BSplineSurface) loftTwoCurves(const std::vector<NetworkPolyline>& curves) {
  NetworkPolyline first = curves[0];
  NetworkPolyline second = curves[1];
  // 不扭转：若首首/尾尾距离大于首尾/尾首，把第二条反向。只做方向对齐，
  // 不改变曲线形状——扭转的放样面自交，不是用户要的网面。
  const double same =
      distanceSquared(first.front(), second.front()) +
      distanceSquared(first.back(), second.back());
  const double crossed =
      distanceSquared(first.front(), second.back()) +
      distanceSquared(first.back(), second.front());
  if (crossed < same) std::reverse(second.begin(), second.end());
  TColGeom_SequenceOfCurve sections;
  sections.Append(makeNetworkCurve(first, "curves[0]"));
  sections.Append(makeNetworkCurve(second, "curves[1]"));
  try {
    GeomFill_NSections law(sections);
    return law.BSplineSurface();
  } catch (const SidecarError&) {
    throw;
  } catch (const Standard_Failure& error) {
    const std::string detail = error.GetMessageString();
    fail("sidecar-operation-failed",
         "2 条曲线放样时 OCCT 抛出异常：" + (detail.empty() ? "（无异常文本）" : detail) +
             "；请检查两条曲线是否退化。");
  }
}

/** 单张面的完整快照：BRep 字节/面积/valid/拓扑/显示网格。 */
json networkSurfaceSnapshotJson(const TopoDS_Face& face,
                                const Handle(Geom_BSplineSurface)& surface,
                                const std::string& shapeId,
                                const std::string& mode,
                                int curveCount,
                                int uCurveCount,
                                int vCurveCount,
                                double deflection,
                                int maxTriangles) {
  MeshResult meshed = buildMesh(face, deflection, 0.5, maxTriangles);
  const Bounds bounds = computeBounds(face);
  const double area = surfaceArea(face);
  if (!(area > 0)) {
    fail("sidecar-operation-failed",
         "曲线网建面的面积不是正数（几何退化）；请检查输入曲线。");
  }
  const int faceCount = countSubShapes(face, TopAbs_FACE);
  const int edgeCount = countSubShapes(face, TopAbs_EDGE);
  const int vertexCount = countSubShapes(face, TopAbs_VERTEX);

  std::vector<int> triangleCounts(static_cast<std::size_t>(faceCount), 0);
  for (const auto& faceIndex : meshed.mesh["faceOfTriangle"]) {
    const int index = faceIndex.get<int>();
    if (index >= 0 && index < faceCount) ++triangleCounts[static_cast<std::size_t>(index)];
  }
  json faceAreas = json::array();
  json faceTriangleCounts = json::array();
  int currentFace = 0;
  for (TopExp_Explorer explorer(face, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& subFace = TopoDS::Face(explorer.Current());
    GProp_GProps props;
    BRepGProp::SurfaceProperties(subFace, props);
    faceAreas.push_back(props.Mass());
    faceTriangleCounts.push_back(triangleCounts[static_cast<std::size_t>(currentFace)]);
    ++currentFace;
  }

  json edges = json::array();
  {
    TopTools_DataMapOfShapeInteger faceIndices;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(face, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceIndices.Bind(explorer.Current(), nextFaceIndex);
      ++nextFaceIndex;
    }
    TopTools_IndexedMapOfShape edgeMap;
    TopExp::MapShapes(face, TopAbs_EDGE, edgeMap);
    TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
    TopExp::MapShapesAndAncestors(face, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    for (int index = 1; index <= edgeMap.Extent(); ++index) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
      std::vector<int> adjacent;
      if (edgeFaces.Contains(edge)) {
        for (const TopoDS_Shape& adjacentFace : edgeFaces.FindFromKey(edge)) {
          if (faceIndices.IsBound(adjacentFace)) {
            adjacent.push_back(faceIndices.Find(adjacentFace));
          }
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      edges.push_back({
          {"points", edgePolyline(edge, deflection)},
          {"faceIndices", adjacent},
      });
    }
  }

  const std::string brep = exportBrepText(face);
  {
    const TopoDS_Shape restored = importBrepText(brep);
    if (countSubShapes(restored, TopAbs_FACE) != faceCount ||
        std::abs(surfaceArea(restored) - area) > 1.0e-7 * std::max(1.0, area)) {
      fail("sidecar-operation-failed",
           "曲线网建面的 BRep 字节读回后面数/面积与写入前不一致（序列化问题）。");
    }
  }

  const bool closed = mode != "loft-2";
  return {
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", false},
      {"valid", true},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", std::move(meshed.mesh)},
      {"topology",
       {{"solid", false},
        {"faceAreas", std::move(faceAreas)},
        {"faceTriangleCounts", std::move(faceTriangleCounts)},
        {"edges", std::move(edges)}}},
      {"curveCount", curveCount},
      {"uCurveCount", uCurveCount},
      {"vCurveCount", vCurveCount},
      {"mode", mode},
      {"closed", closed},
      {"surfaceType", "bspline"},
      {"degreeU", surface->UDegree()},
      {"degreeV", surface->VDegree()},
  };
}

}  // namespace

NetworkSurfaceResult buildNetworkSurface(
    const std::vector<std::vector<std::array<double, 3>>>& curves,
    const std::string& mode,
    int uCount,
    int vCount,
    double tolerance,
    double deflection,
    int maxTriangles,
    const std::string& shapeId) {
  if (curves.size() < 2 || curves.size() > 4) {
    fail("sidecar-invalid-parameter",
         "曲线网需要 2–4 条曲线（收到 " + std::to_string(curves.size()) + " 条）。");
  }
  if (!std::isfinite(tolerance) || tolerance <= 0.0 || tolerance > 1.0) {
    fail("sidecar-invalid-parameter", "tolerance 必须在 (0, 1] 米内。");
  }
  requireDeflection(deflection);
  std::vector<NetworkPolyline> cleaned;
  cleaned.reserve(curves.size());
  for (std::size_t index = 0; index < curves.size(); ++index) {
    NetworkPolyline points = cleanNetworkPolyline(curves[index]);
    if (points.size() < 2) {
      fail("sidecar-invalid-parameter",
           "curves[" + std::to_string(index) + "] 去重后不足 2 个不同点。");
    }
    if (distanceSquared(points.front(), points.back()) <= tolerance * tolerance) {
      fail("sidecar-invalid-parameter",
           "curves[" + std::to_string(index) +
               "] 首尾重合（闭合曲线不能作为曲线网边界）；请使用开放曲线，"
               "闭合边界请改用「平面面」或「按曲线修剪」。");
    }
    cleaned.push_back(std::move(points));
  }

  Handle(Geom_BSplineSurface) surface;
  if (mode == "loft-2") {
    if (cleaned.size() != 2) {
      fail("sidecar-invalid-parameter", "loft-2 模式只接受恰好 2 条曲线。");
    }
    surface = loftTwoCurves(cleaned);
  } else {
    if (cleaned.size() < 3) {
      fail("sidecar-invalid-parameter", "闭环曲线网至少需要 3 条曲线。");
    }
    const std::vector<NetworkPolyline> loop = closeNetworkLoop(cleaned, tolerance);
    surface = fillNetworkLoop(loop);
  }
  if (surface.IsNull()) {
    fail("sidecar-operation-failed",
         "OCCT 未能由曲线网生成 B 样条面（结果曲面为空）；请检查边界是否共面/自交。");
  }

  const TopoDS_Face face = makeFaceFromSurface(surface, 1.0e-7);
  const BRepCheck_Analyzer analyzer(face);
  if (!analyzer.IsValid()) {
    fail("sidecar-operation-failed",
         "曲线网建面结果未通过 BRepCheck_Analyzer（几何无效，未返回结果）；"
         "请检查边界端点是否相接、是否共面/自交。");
  }
  return {face,
          networkSurfaceSnapshotJson(face, surface, shapeId, mode,
                                     static_cast<int>(cleaned.size()), uCount, vCount,
                                     deflection, maxTriangles)};
}

/* ─────────────────────── 曲面匹配（P306 MatchSrf） ─────────────────────── */

namespace {

constexpr double kMatchPi = 3.14159265358979323846;
/** G0 内部容差（米）：精确复制后只应剩浮点噪声。 */
constexpr double kMatchPositionTolerance = 1.0e-6;
/** G1 法向夹角容差（度）。 */
constexpr double kMatchAngleToleranceDeg = 1.0e-3;
/** G2 主曲率差容差（1/m）。 */
constexpr double kMatchCurvatureTolerance = 1.0e-4;

/** 非有理 clamped B 样条控制网：与 `makeBsplineSurface` 的非有理分支同口径。 */
struct MatchControlNet {
  int rows = 0;
  int columns = 0;
  int degreeU = 0;
  int degreeV = 0;
  std::vector<std::vector<gp_Pnt>> poles;
};

/**
 * 解析控制网（poles + 双次数）。
 *
 * 明确拒绝 `weights`：精确匹配依赖"极点整行 = 边界等参曲线控制点"，
 * 有理权值下复制极点不会得到同一条边界曲线（权值仍在源曲面上），
 * 强行做就是我们最不想要的假匹配。
 */
MatchControlNet parseMatchControlNet(const json& value, const std::string& what) {
  if (!value.is_object()) {
    fail("sidecar-invalid-parameter", what + " 必须是 {poles, degreeU, degreeV} 对象。");
  }
  if (value.contains("weights") && !value["weights"].is_null()) {
    fail("sidecar-invalid-parameter",
         what + " 含 weights（有理曲面）：精确匹配需要非有理 B 样条控制网"
                "（有理权值会改变极点与边界控制点的对应关系，本方法不做近似）。");
  }
  if (!value.contains("poles") || !value["poles"].is_array()) {
    fail("sidecar-invalid-parameter", what + ".poles 必须是二维 Vec3 数组。");
  }
  const json& rawPoles = value["poles"];
  const int rows = static_cast<int>(rawPoles.size());
  if (rows < 2 || !rawPoles[0].is_array() || rawPoles[0].empty()) {
    fail("sidecar-invalid-parameter", what + ".poles 至少 2 行 × 2 列。");
  }
  const int columns = static_cast<int>(rawPoles[0].size());
  if (rows > 64 || columns > 64) {
    fail("sidecar-limit-exceeded", what + " 极点行列数不能超过 64。");
  }
  if (!value.contains("degreeU") || !value["degreeU"].is_number_integer() ||
      !value.contains("degreeV") || !value["degreeV"].is_number_integer()) {
    fail("sidecar-invalid-parameter", what + ".degreeU / degreeV 必须是整数。");
  }
  const int degreeU = value["degreeU"].get<int>();
  const int degreeV = value["degreeV"].get<int>();
  if (degreeU < 1 || degreeU > 25 || rows < degreeU + 1) {
    fail("sidecar-invalid-parameter", what + ".degreeU 必须在 1..25 且小于极点行数。");
  }
  if (degreeV < 1 || degreeV > 25 || columns < degreeV + 1) {
    fail("sidecar-invalid-parameter", what + ".degreeV 必须在 1..25 且小于极点列数。");
  }
  MatchControlNet net;
  net.rows = rows;
  net.columns = columns;
  net.degreeU = degreeU;
  net.degreeV = degreeV;
  net.poles.assign(static_cast<std::size_t>(rows), {});
  for (int u = 0; u < rows; ++u) {
    const json& row = rawPoles[static_cast<std::size_t>(u)];
    if (!row.is_array() || static_cast<int>(row.size()) != columns) {
      fail("sidecar-invalid-parameter",
           what + ".poles 第 " + std::to_string(u) + " 行列数不一致。");
    }
    net.poles[static_cast<std::size_t>(u)].reserve(static_cast<std::size_t>(columns));
    for (int v = 0; v < columns; ++v) {
      const std::array<double, 3> point =
          parsePole(row[static_cast<std::size_t>(v)],
                    what + ".poles[" + std::to_string(u) + "][" + std::to_string(v) + "]");
      net.poles[static_cast<std::size_t>(u)].push_back(toPnt(point));
    }
  }
  return net;
}

/** 由控制网重建非有理 clamped 曲面（节点与 createBsplineSurface 同口径）。 */
Handle(Geom_BSplineSurface) matchSurfaceFromNet(const MatchControlNet& net) {
  TColgp_Array2OfPnt poleArray(1, net.rows, 1, net.columns);
  for (int u = 0; u < net.rows; ++u) {
    for (int v = 0; v < net.columns; ++v) {
      poleArray.SetValue(u + 1, v + 1, net.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)]);
    }
  }
  const KnotSpec uknotsSpec = clampedKnots(net.rows, net.degreeU);
  const KnotSpec vknotsSpec = clampedKnots(net.columns, net.degreeV);
  TColStd_Array1OfReal uknots(1, static_cast<int>(uknotsSpec.values.size()));
  TColStd_Array1OfInteger umults(1, static_cast<int>(uknotsSpec.multiplicities.size()));
  TColStd_Array1OfReal vknots(1, static_cast<int>(vknotsSpec.values.size()));
  TColStd_Array1OfInteger vmults(1, static_cast<int>(vknotsSpec.multiplicities.size()));
  for (int index = 0; index < static_cast<int>(uknotsSpec.values.size()); ++index) {
    uknots.SetValue(index + 1, uknotsSpec.values[static_cast<std::size_t>(index)]);
    umults.SetValue(index + 1, uknotsSpec.multiplicities[static_cast<std::size_t>(index)]);
  }
  for (int index = 0; index < static_cast<int>(vknotsSpec.values.size()); ++index) {
    vknots.SetValue(index + 1, vknotsSpec.values[static_cast<std::size_t>(index)]);
    vmults.SetValue(index + 1, vknotsSpec.multiplicities[static_cast<std::size_t>(index)]);
  }
  return new Geom_BSplineSurface(poleArray, uknots, vknots, umults, vmults, net.degreeU,
                                 net.degreeV, Standard_False, Standard_False);
}

/**
 * 边界侧解析结果。
 *
 * `alongU=true` 表示沿边方向是 U（即固定 v 的 v0/v1 边）；否则沿边方向是 V
 * （固定 u 的 u0/u1 边）。`atEnd` 表示固定方向取参数上端。
 */
struct MatchSide {
  std::string raw;
  bool alongU = false;
  bool atEnd = false;
  int alongCount = 0;
  int alongDegree = 0;
  int crossCount = 0;
  int crossDegree = 0;
};

MatchSide parseMatchSide(const std::string& raw,
                         const MatchControlNet& net,
                         const std::string& what) {
  MatchSide side;
  side.raw = raw;
  if (raw == "v0" || raw == "v1") {
    side.alongU = true;
    side.atEnd = raw == "v1";
    side.alongCount = net.rows;
    side.alongDegree = net.degreeU;
    side.crossCount = net.columns;
    side.crossDegree = net.degreeV;
    return side;
  }
  if (raw == "u0" || raw == "u1") {
    side.alongU = false;
    side.atEnd = raw == "u1";
    side.alongCount = net.columns;
    side.alongDegree = net.degreeV;
    side.crossCount = net.rows;
    side.crossDegree = net.degreeU;
    return side;
  }
  fail("sidecar-invalid-parameter",
       what + " 必须是 u0/u1/v0/v1（曲面的四条自然边界等参曲线）；收到 " + raw + "。");
}

const char* matchSideAxis(const MatchSide& side) { return side.alongU ? "U" : "V"; }

/** 取边界极点：row 为跨边界方向的第 offset 行（0 = 边界本身）。 */
gp_Pnt& matchSidePole(MatchControlNet& net, const MatchSide& side, int along, int offset) {
  if (side.alongU) {
    const int v = side.atEnd ? net.columns - 1 - offset : offset;
    return net.poles[static_cast<std::size_t>(along)][static_cast<std::size_t>(v)];
  }
  const int u = side.atEnd ? net.rows - 1 - offset : offset;
  return net.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(along)];
}

/** 在边界上按归一化参数 t∈[0,1] 取点与一阶导数（U/V 参数域取自曲面自身）。 */
void matchBoundaryD1(const Handle(Geom_BSplineSurface)& surface,
                     const MatchSide& side,
                     double t,
                     gp_Pnt& point,
                     gp_Vec& dU,
                     gp_Vec& dV) {
  Standard_Real u1 = 0.0;
  Standard_Real u2 = 0.0;
  Standard_Real v1 = 0.0;
  Standard_Real v2 = 0.0;
  surface->Bounds(u1, u2, v1, v2);
  if (side.alongU) {
    const double u = u1 + t * (u2 - u1);
    const double v = side.atEnd ? v2 : v1;
    surface->D1(u, v, point, dU, dV);
    return;
  }
  const double v = v1 + t * (v2 - v1);
  const double u = side.atEnd ? u2 : u1;
  surface->D1(u, v, point, dU, dV);
}

json pointJson(const gp_Pnt& point) {
  return json::array({point.X(), point.Y(), point.Z()});
}

/** 匹配后曲面快照：与曲线网建面同口径（BRep + 网格 + 拓扑 + 面积/包围盒）。 */
json matchSnapshotJson(const TopoDS_Face& face,
                       const Handle(Geom_BSplineSurface)& surface,
                       const MatchControlNet& matchedNet,
                       const MatchSide& sourceSide,
                       const MatchSide& targetSide,
                       const std::string& continuity,
                       bool orientationReversed,
                       bool changed,
                       const json& deviation,
                       const json& matchedEdge,
                       const json& targetEdge,
                       double deflection,
                       int maxTriangles,
                       const std::string& shapeId) {
  MeshResult meshed = buildMesh(face, deflection, 0.5, maxTriangles);
  const Bounds bounds = computeBounds(face);
  const double area = surfaceArea(face);
  if (!(area > 0)) {
    fail("sidecar-operation-failed", "曲面匹配后的面积不是正数（几何退化）。");
  }
  BRepCheck_Analyzer analyzer(face);
  if (!analyzer.IsValid()) {
    fail("sidecar-operation-failed",
         "曲面匹配结果未通过 BRepCheck_Analyzer；请检查两侧边界是否自交/退化。");
  }
  const int faceCount = countSubShapes(face, TopAbs_FACE);
  const int edgeCount = countSubShapes(face, TopAbs_EDGE);
  const int vertexCount = countSubShapes(face, TopAbs_VERTEX);

  json faceAreas = json::array();
  json faceTriangleCounts = json::array();
  std::vector<int> triangleCounts(static_cast<std::size_t>(faceCount), 0);
  for (const auto& faceIndex : meshed.mesh["faceOfTriangle"]) {
    const int index = faceIndex.get<int>();
    if (index >= 0 && index < faceCount) ++triangleCounts[static_cast<std::size_t>(index)];
  }
  int currentFace = 0;
  for (TopExp_Explorer explorer(face, TopAbs_FACE); explorer.More(); explorer.Next()) {
    GProp_GProps props;
    BRepGProp::SurfaceProperties(TopoDS::Face(explorer.Current()), props);
    faceAreas.push_back(props.Mass());
    faceTriangleCounts.push_back(triangleCounts[static_cast<std::size_t>(currentFace)]);
    ++currentFace;
  }

  json edges = json::array();
  {
    TopTools_DataMapOfShapeInteger faceIndices;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(face, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceIndices.Bind(explorer.Current(), nextFaceIndex);
      ++nextFaceIndex;
    }
    TopTools_IndexedMapOfShape edgeMap;
    TopExp::MapShapes(face, TopAbs_EDGE, edgeMap);
    TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
    TopExp::MapShapesAndAncestors(face, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    for (int index = 1; index <= edgeMap.Extent(); ++index) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
      std::vector<int> adjacent;
      if (edgeFaces.Contains(edge)) {
        for (const TopoDS_Shape& adjacentFace : edgeFaces.FindFromKey(edge)) {
          if (faceIndices.IsBound(adjacentFace)) {
            adjacent.push_back(faceIndices.Find(adjacentFace));
          }
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      edges.push_back({{"points", edgePolyline(edge, deflection)}, {"faceIndices", adjacent}});
    }
  }

  const std::string brep = exportBrepText(face);
  {
    const TopoDS_Shape restored = importBrepText(brep);
    if (countSubShapes(restored, TopAbs_FACE) != faceCount ||
        std::abs(surfaceArea(restored) - area) > 1.0e-7 * std::max(1.0, area)) {
      fail("sidecar-operation-failed",
           "曲面匹配的 BRep 字节读回后面数/面积与写入前不一致（序列化问题）。");
    }
  }

  json poleRows = json::array();
  for (int u = 0; u < matchedNet.rows; ++u) {
    json row = json::array();
    for (int v = 0; v < matchedNet.columns; ++v) {
      row.push_back(pointJson(matchedNet.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)]));
    }
    poleRows.push_back(std::move(row));
  }

  return {
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", false},
      {"valid", true},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", std::move(meshed.mesh)},
      {"topology",
       {{"solid", false},
        {"faceAreas", std::move(faceAreas)},
        {"faceTriangleCounts", std::move(faceTriangleCounts)},
        {"edges", std::move(edges)}}},
      {"surfaceType", "bspline"},
      {"degreeU", surface->UDegree()},
      {"degreeV", surface->VDegree()},
      {"poles", std::move(poleRows)},
      {"sourceSide", sourceSide.raw},
      {"targetSide", targetSide.raw},
      {"continuity", continuity},
      {"orientation", orientationReversed ? "reversed" : "forward"},
      {"changed", changed},
      {"deviation", deviation},
      {"matchedEdge", {{"points", std::move(matchedEdge)}}},
      {"targetEdge", {{"points", std::move(targetEdge)}}},
  };
}

}  // namespace

MatchSurfaceResult matchSurface(const json& sourceNet,
                                const json& targetNet,
                                const std::string& sourceSideRaw,
                                const std::string& targetSideRaw,
                                const std::string& continuity,
                                int samples,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId) {
  requireDeflection(deflection);
  MatchControlNet source = parseMatchControlNet(sourceNet, "source");
  // 目标只读，但极点访问器同时服务"读目标/写源"；复制一份小的控制网
  // 比在调用点做 const_cast 更清楚（控制网上限 64×64）。
  MatchControlNet target = parseMatchControlNet(targetNet, "target");
  const MatchControlNet original = source;

  const MatchSide sourceSide = parseMatchSide(sourceSideRaw, source, "sourceSide");
  const MatchSide targetSide = parseMatchSide(targetSideRaw, target, "targetSide");

  int levels = 0;
  if (continuity == "G0") {
    levels = 1;
  } else if (continuity == "G1") {
    levels = 2;
  } else if (continuity == "G2") {
    levels = 3;
  } else {
    fail("sidecar-invalid-parameter",
         "continuity 必须是 G0 / G1 / G2（G2 只在两侧跨边界规格相同时可精确匹配）；收到 " +
             continuity + "。");
  }

  // 沿边方向必须同规格：边界等参曲线的次数与极点数组就是它的控制点，
  // 次数/极点数不同意味着曲线不在同一 B 样条空间里，复制极点无法重合。
  if (sourceSide.alongCount != targetSide.alongCount ||
      sourceSide.alongDegree != targetSide.alongDegree) {
    fail("sidecar-operation-failed",
         "无法精确匹配边界：" + sourceSide.raw + " 沿 " + matchSideAxis(sourceSide) +
             " 方向为 " + std::to_string(sourceSide.alongCount) + " 个极点 / " +
             std::to_string(sourceSide.alongDegree) + " 度，" + targetSide.raw + " 沿 " +
             matchSideAxis(targetSide) + " 方向为 " + std::to_string(targetSide.alongCount) +
             " 个极点 / " + std::to_string(targetSide.alongDegree) +
             " 度；精确 G0 要求沿边次数与极点数目都相同（本实现不做升阶/节点插入）。");
  }
  if (levels >= 2 &&
      (sourceSide.crossCount != targetSide.crossCount ||
       sourceSide.crossDegree != targetSide.crossDegree)) {
    fail("sidecar-operation-failed",
         "无法精确做到 " + continuity + "：源曲面跨边界方向（" +
             std::string(sourceSide.alongU ? "V" : "U") + "）为 " +
             std::to_string(sourceSide.crossCount) + " 个极点 / " +
             std::to_string(sourceSide.crossDegree) + " 度，目标曲面跨边界方向（" +
             std::string(targetSide.alongU ? "V" : "U") + "）为 " +
             std::to_string(targetSide.crossCount) + " 个极点 / " +
             std::to_string(targetSide.crossDegree) +
             " 度；切向/曲率精确匹配要求跨边界方向同规格。可先用 G0（位置）匹配，"
             "或把两侧控制网改成相同次数与行列数。");
  }
  if (levels >= 3 && sourceSide.crossCount < 3) {
    fail("sidecar-operation-failed",
         "无法精确做到 G2：跨边界方向只有 " + std::to_string(sourceSide.crossCount) +
             " 个极点，没有第三行极点可复制（曲率匹配需要三行）。请改用 G0/G1。");
  }

  const int alongCount = sourceSide.alongCount;
  const bool orientationReversed = [&]() {
    const gp_Pnt& s0 = matchSidePole(source, sourceSide, 0, 0);
    const gp_Pnt& sN = matchSidePole(source, sourceSide, alongCount - 1, 0);
    const gp_Pnt& t0 = matchSidePole(target, targetSide, 0, 0);
    const gp_Pnt& tN = matchSidePole(target, targetSide, alongCount - 1, 0);
    const double forward = s0.Distance(t0) + sN.Distance(tN);
    const double reversed = s0.Distance(tN) + sN.Distance(t0);
    return reversed < forward;
  }();

  // 整行复制：目标行 → 源行。第二/三行使用同一个方向映射，保证切向/曲率
  // 对应关系与边界一致。
  for (int offset = 0; offset < levels; ++offset) {
    for (int along = 0; along < alongCount; ++along) {
      const int targetAlong = orientationReversed ? alongCount - 1 - along : along;
      matchSidePole(source, sourceSide, along, offset) =
          matchSidePole(target, targetSide, targetAlong, offset);
    }
  }

  bool changed = false;
  for (int u = 0; u < source.rows && !changed; ++u) {
    for (int v = 0; v < source.columns; ++v) {
      if (original.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)].Distance(
              source.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)]) > 1.0e-12) {
        changed = true;
        break;
      }
    }
  }

  const Handle(Geom_BSplineSurface) matched = matchSurfaceFromNet(source);
  const Handle(Geom_BSplineSurface) targetSurface = matchSurfaceFromNet(target);

  const int sampleCount =
      std::min(std::max(samples, 5), 201);
  double maxPosition = 0.0;
  double maxAngleDeg = 0.0;
  double maxCurvatureDelta = 0.0;
  int angleSamples = 0;
  int curvatureSamples = 0;
  json matchedEdge = json::array();
  json targetEdge = json::array();
  GeomLProp_SLProps matchedProps(matched, 2, 1.0e-9);
  GeomLProp_SLProps targetProps(targetSurface, 2, 1.0e-9);

  for (int index = 0; index <= sampleCount; ++index) {
    const double t = static_cast<double>(index) / static_cast<double>(sampleCount);
    gp_Pnt point;
    gp_Vec dU;
    gp_Vec dV;
    matchBoundaryD1(matched, sourceSide, t, point, dU, dV);
    matchedEdge.push_back(point.X());
    matchedEdge.push_back(point.Y());
    matchedEdge.push_back(point.Z());

    gp_Pnt targetPoint;
    gp_Vec targetDU;
    gp_Vec targetDV;
    matchBoundaryD1(targetSurface, targetSide, orientationReversed ? 1.0 - t : t, targetPoint,
                    targetDU, targetDV);
    targetEdge.push_back(targetPoint.X());
    targetEdge.push_back(targetPoint.Y());
    targetEdge.push_back(targetPoint.Z());

    const GeomAPI_ProjectPointOnSurf projector(point, targetSurface);
    if (!projector.IsDone() || projector.NbPoints() < 1) {
      fail("sidecar-operation-failed",
           "匹配边界第 " + std::to_string(index) + " 个采样点无法投影到目标曲面（Extrema 未收敛）。");
    }
    maxPosition = std::max(maxPosition, projector.LowerDistance());
    Standard_Real targetU = 0.0;
    Standard_Real targetV = 0.0;
    projector.LowerDistanceParameters(targetU, targetV);

    const gp_Vec matchedNormal = dU.Crossed(dV);
    gp_Pnt projectedPoint;
    gp_Vec projectedDU;
    gp_Vec projectedDV;
    targetSurface->D1(targetU, targetV, projectedPoint, projectedDU, projectedDV);
    const gp_Vec targetNormal = projectedDU.Crossed(projectedDV);
    double normalDot = 1.0;
    if (matchedNormal.Magnitude() > 1.0e-12 && targetNormal.Magnitude() > 1.0e-12) {
      normalDot = matchedNormal.Normalized().Dot(targetNormal.Normalized());
      const double cosine = std::abs(normalDot);
      const double clamped = std::min(1.0, std::max(0.0, cosine));
      maxAngleDeg = std::max(maxAngleDeg, std::acos(clamped) * 180.0 / kMatchPi);
      ++angleSamples;
    }

    Standard_Real matchedU = 0.0;
    Standard_Real matchedV = 0.0;
    {
      Standard_Real u1 = 0.0;
      Standard_Real u2 = 0.0;
      Standard_Real v1 = 0.0;
      Standard_Real v2 = 0.0;
      matched->Bounds(u1, u2, v1, v2);
      if (sourceSide.alongU) {
        matchedU = u1 + t * (u2 - u1);
        matchedV = sourceSide.atEnd ? v2 : v1;
      } else {
        matchedV = v1 + t * (v2 - v1);
        matchedU = sourceSide.atEnd ? u2 : u1;
      }
    }
    matchedProps.SetParameters(matchedU, matchedV);
    targetProps.SetParameters(targetU, targetV);
    if (matchedProps.IsCurvatureDefined() && targetProps.IsCurvatureDefined()) {
      // 匹配可能把跨边界导数反向（切平面对但法向相反）。主曲率是几何不变量、
      // 随法向整体取反且主方向互换：dot<0 时源 max 对应目标 -min、源 min 对应
      // 目标 -max。直接比较同名值会在"法向相反"的匹配上误报曲率不连续。
      const double matchedMax = matchedProps.MaxCurvature();
      const double matchedMin = matchedProps.MinCurvature();
      const double targetMax = targetProps.MaxCurvature();
      const double targetMin = targetProps.MinCurvature();
      double deltaMax = 0.0;
      double deltaMin = 0.0;
      if (normalDot >= 0.0) {
        deltaMax = std::abs(matchedMax - targetMax);
        deltaMin = std::abs(matchedMin - targetMin);
      } else {
        deltaMax = std::abs(matchedMax + targetMin);
        deltaMin = std::abs(matchedMin + targetMax);
      }
      maxCurvatureDelta = std::max({maxCurvatureDelta, deltaMax, deltaMin});
      ++curvatureSamples;
    }
  }

  if (angleSamples == 0) {
    fail("sidecar-operation-failed",
         "匹配边界的法向无法计算（曲面在该边界退化）；无法验证切向连续性。");
  }
  if (maxPosition > kMatchPositionTolerance) {
    fail("sidecar-operation-failed",
         "匹配后边界到目标曲面的最大距离 " + std::to_string(maxPosition) +
             " m 超过容差 " + std::to_string(kMatchPositionTolerance) +
             " m（内部校验失败，未返回近似结果）。");
  }
  if (levels >= 2 && maxAngleDeg > kMatchAngleToleranceDeg) {
    fail("sidecar-operation-failed",
         "匹配后法向最大夹角 " + std::to_string(maxAngleDeg) + "° 超过容差 " +
             std::to_string(kMatchAngleToleranceDeg) + "°（内部校验失败）。");
  }
  if (levels >= 3 && (curvatureSamples == 0 || maxCurvatureDelta > kMatchCurvatureTolerance)) {
    fail("sidecar-operation-failed",
         curvatureSamples == 0
             ? "匹配后主曲率无法计算，无法验证 G2；请改用 G0/G1。"
             : "匹配后主曲率最大差 " + std::to_string(maxCurvatureDelta) + " 1/m 超过容差 " +
                   std::to_string(kMatchCurvatureTolerance) + " 1/m（内部校验失败）。");
  }

  const TopoDS_Face face = makeFaceFromSurface(matched, 1.0e-7);
  const json deviation = {
      {"samples", sampleCount + 1},
      {"maxPosition", maxPosition},
      {"maxNormalAngleDeg", maxAngleDeg},
      {"maxCurvatureDelta", maxCurvatureDelta},
      {"positionTolerance", kMatchPositionTolerance},
      {"angleToleranceDeg", kMatchAngleToleranceDeg},
      {"curvatureTolerance", kMatchCurvatureTolerance},
  };
  return {
      face,
      matchSnapshotJson(face, matched, source, sourceSide, targetSide, continuity,
                        orientationReversed, changed, deviation, matchedEdge, targetEdge,
                        deflection, maxTriangles, shapeId),
  };
}



/* ───────────────────── 3dm Brep JSON → OCCT B-Rep（P362） ───────────────────── */

/*
 * `import-brep-json`：把 3dm sidecar 抽出的**精确** Brep 描述（解析曲面参数或
 * NURBS 控制网 + 逐 loop 的 2D/3D trim）重建成 OCCT TopoDS_Shape，再三角化。
 *
 * 诚实边界（详见 docs/native-occt-sidecar.md 与包 README）：
 *  - 只接受本文件定义并能**精确**表达的曲面：plane/cylinder/cone/sphere/torus/
 *    revolution/extrusion/bspline。不能表达的（periodic NURBS、SumSurface…）
 *    在 3dm 侧就记 warning，不会把近似值伪装成精确曲面；
 *  - trim 优先用调用方给的 pcurve；pcurve 与 3D 边不吻合时**丢弃 pcurve**、
 *    按 3D 边投影重建，并记 warning（绝不把错位的 pcurve 留在面上）；
 *  - 逐面构建：单面失败只记 warning 并继续，全部失败才整体报错；
 *  - 网格化用调用方给的 deflection/angle（缺省 0.5 / 0.5，与需求一致）。
 */

namespace {

/** 单个 brep 的面数上限（保护 sidecar 内存；正常建筑构件远小于此）。 */
constexpr int kMaxBrepJsonFaces = 20000;

/** 单条曲线控制点上限。 */
constexpr int kMaxBrepCurvePoles = 8192;

/** 单张 NURBS 曲面单方向控制点上限。 */
constexpr int kMaxBrepSurfacePoles = 256;

std::array<double, 3> importPoint3(const json& value, const std::string& what) {
  if (!value.is_array() || value.size() != 3) {
    fail("sidecar-invalid-parameter", what + " 必须是 3 个数值的数组。");
  }
  std::array<double, 3> point{};
  for (std::size_t index = 0; index < 3; ++index) {
    if (!value[index].is_number()) {
      fail("sidecar-invalid-parameter", what + " 含非数值分量。");
    }
    point[index] = value[index].get<double>();
    requireFinite(point[index], what);
  }
  return point;
}

std::array<double, 2> importPoint2(const json& value, const std::string& what) {
  if (!value.is_array() || value.size() != 2) {
    fail("sidecar-invalid-parameter", what + " 必须是 2 个数值的数组。");
  }
  std::array<double, 2> point{};
  for (std::size_t index = 0; index < 2; ++index) {
    if (!value[index].is_number()) {
      fail("sidecar-invalid-parameter", what + " 含非数值分量。");
    }
    point[index] = value[index].get<double>();
    requireFinite(point[index], what);
  }
  return point;
}

double importNumberField(const json& object, const char* key, const std::string& what) {
  if (!object.is_object() || !object.contains(key) || !object[key].is_number()) {
    fail("sidecar-invalid-parameter", what + "." + std::string(key) + " 必须是数值。");
  }
  const double value = object[key].get<double>();
  requireFinite(value, what + "." + std::string(key));
  return value;
}

double optionalNumberField(const json& object, const char* key, double fallback,
                           const std::string& what) {
  if (!object.is_object() || !object.contains(key) || object[key].is_null()) return fallback;
  if (!object[key].is_number()) {
    fail("sidecar-invalid-parameter", what + "." + std::string(key) + " 必须是数值。");
  }
  const double value = object[key].get<double>();
  requireFinite(value, what + "." + std::string(key));
  return value;
}

std::string importStringField(const json& object, const char* key, const std::string& what) {
  if (!object.is_object() || !object.contains(key) || !object[key].is_string()) {
    fail("sidecar-invalid-parameter", what + "." + std::string(key) + " 必须是字符串。");
  }
  return object[key].get<std::string>();
}

gp_Dir importDirection(const json& value, const std::string& what) {
  const std::array<double, 3> raw = importPoint3(value, what);
  const double length = std::sqrt(raw[0] * raw[0] + raw[1] * raw[1] + raw[2] * raw[2]);
  if (!(length > 0.0)) {
    fail("sidecar-invalid-parameter", what + " 不能是零向量。");
  }
  return gp_Dir(raw[0] / length, raw[1] / length, raw[2] / length);
}

gp_Pnt importPnt(const json& value, const std::string& what) {
  const std::array<double, 3> raw = importPoint3(value, what);
  return gp_Pnt(raw[0], raw[1], raw[2]);
}

/** 构造 gp_Ax3：必须给法向；xAxis 可选（缺省时 OCCT 自选一个正交方向）。 */
gp_Ax3 importAxisSystem(const json& spec, const std::string& what,
                        const char* originKey, const char* normalKey,
                        const char* xAxisKey) {
  const gp_Dir normal = importDirection(spec[normalKey], what + "." + normalKey);
  const gp_Pnt origin = importPnt(spec[originKey], what + "." + originKey);
  gp_Ax3 axis(origin, normal);
  if (spec.contains(xAxisKey) && !spec[xAxisKey].is_null()) {
    const gp_Dir xAxis = importDirection(spec[xAxisKey], what + "." + xAxisKey);
    if (std::abs(xAxis.Dot(normal)) > 1.0e-6) {
      fail("sidecar-invalid-parameter",
           what + "." + xAxisKey + " 必须与法向垂直（参数化要能和源曲面逐点对齐）。");
    }
    axis.SetXDirection(xAxis);
  }
  return axis;
}

/** 节点：distinct 结点 + 重数；或 flat 结点向量（自动去重）。 */
KnotSpec importKnots(const json& spec, int poleCount, int degree, const char* knotsKey,
                     const char* multsKey, const std::string& what) {
  KnotSpec result;
  if (spec.contains(multsKey) && !spec[multsKey].is_null()) {
    const json& knots = spec[knotsKey];
    const json& mults = spec[multsKey];
    if (!knots.is_array() || !mults.is_array() || knots.size() != mults.size() || knots.empty()) {
      fail("sidecar-invalid-parameter", what + " 的结点/重数数组长度必须一致且非空。");
    }
    for (std::size_t index = 0; index < knots.size(); ++index) {
      if (!knots[index].is_number() || !mults[index].is_number()) {
        fail("sidecar-invalid-parameter", what + " 的结点/重数必须是数值。");
      }
      const double knot = knots[index].get<double>();
      const double multiplicity = mults[index].get<double>();
      requireFinite(knot, what + ".knots");
      if (multiplicity < 1 || multiplicity > degree + 1 ||
          std::abs(multiplicity - std::round(multiplicity)) > 1.0e-9) {
        fail("sidecar-invalid-parameter", what + " 的重数必须是 1..degree+1 的整数。");
      }
      if (!result.values.empty() && !(knot > result.values.back())) {
        fail("sidecar-invalid-parameter", what + " 的 distinct 结点必须严格递增。");
      }
      result.values.push_back(knot);
      result.multiplicities.push_back(static_cast<int>(std::lround(multiplicity)));
    }
    int total = 0;
    for (const int count : result.multiplicities) total += count;
    if (total != poleCount + degree + 1) {
      fail("sidecar-invalid-parameter",
           what + " 的结点重数之和 " + std::to_string(total) + " != poleCount+degree+1 " +
               std::to_string(poleCount + degree + 1) + "。");
    }
    return result;
  }
  if (spec.contains(knotsKey) && !spec[knotsKey].is_null()) {
    const json& knots = spec[knotsKey];
    if (!knots.is_array() ||
        static_cast<int>(knots.size()) != poleCount + degree + 1) {
      fail("sidecar-invalid-parameter",
           what + " 的 flat 结点数必须是 poleCount+degree+1 = " +
               std::to_string(poleCount + degree + 1) + "。");
    }
    for (const json& item : knots) {
      if (!item.is_number()) fail("sidecar-invalid-parameter", what + " 的结点必须是数值。");
      const double knot = item.get<double>();
      requireFinite(knot, what + ".knots");
      if (!result.values.empty() && knot == result.values.back()) {
        // 与上一个结点相同：重数 +1。
        if (result.multiplicities.back() >= degree + 1) {
          fail("sidecar-invalid-parameter", what + " 的结点重数超过 degree+1。");
        }
        result.multiplicities.back() += 1;
      } else {
        if (!result.values.empty() && knot < result.values.back()) {
          fail("sidecar-invalid-parameter", what + " 的结点必须单调不减。");
        }
        result.values.push_back(knot);
        result.multiplicities.push_back(1);
      }
    }
    return result;
  }
  return clampedKnots(poleCount, degree);
}

/** 一条曲线（3D 或 2D）的公共解析：basis + domain/reversed。 */
struct CurveJson {
  bool present = false;
  Handle(Geom_Curve) curve3d;
  Handle(Geom2d_Curve) curve2d;
};

Handle(Geom_Curve) applyCurveRange(const Handle(Geom_Curve)& base, const json& spec,
                                   const std::string& what) {
  if (!spec.contains("domain") || spec["domain"].is_null()) return base;
  const std::array<double, 2> domain = importPoint2(spec["domain"], what + ".domain");
  if (!(domain[0] < domain[1])) {
    fail("sidecar-invalid-parameter", what + ".domain 必须递增 [t0,t1]。");
  }
  const bool reversed = spec.value("reversed", false);
  return new Geom_TrimmedCurve(base, domain[0], domain[1], !reversed);
}

Handle(Geom2d_Curve) applyCurveRange2d(const Handle(Geom2d_Curve)& base, const json& spec,
                                       const std::string& what) {
  if (!spec.contains("domain") || spec["domain"].is_null()) return base;
  const std::array<double, 2> domain = importPoint2(spec["domain"], what + ".domain");
  if (!(domain[0] < domain[1])) {
    fail("sidecar-invalid-parameter", what + ".domain 必须递增 [t0,t1]。");
  }
  const bool reversed = spec.value("reversed", false);
  return new Geom2d_TrimmedCurve(base, domain[0], domain[1], !reversed);
}

Handle(Geom_Curve) buildCurve3dBase(const json& spec, const std::string& what) {
  const std::string kind = importStringField(spec, "kind", what);
  if (kind == "line") {
    const gp_Pnt start = importPnt(spec["start"], what + ".start");
    const gp_Pnt end = importPnt(spec["end"], what + ".end");
    if (start.Distance(end) <= 1.0e-12) {
      fail("sidecar-invalid-parameter", what + " 是零长度直线。");
    }
    TColgp_Array1OfPnt poles(1, 2);
    poles.SetValue(1, start);
    poles.SetValue(2, end);
    TColStd_Array1OfReal knots(1, 2);
    knots.SetValue(1, 0.0);
    knots.SetValue(2, 1.0);
    TColStd_Array1OfInteger mults(1, 2);
    mults.SetValue(1, 2);
    mults.SetValue(2, 2);
    return new Geom_BSplineCurve(poles, knots, mults, 1);
  }
  if (kind == "bspline") {
    if (!spec.contains("poles") || !spec["poles"].is_array()) {
      fail("sidecar-invalid-parameter", what + ".poles 必须是控制点数组。");
    }
    const json& polesJson = spec["poles"];
    const int count = static_cast<int>(polesJson.size());
    if (count < 2 || count > kMaxBrepCurvePoles) {
      fail("sidecar-invalid-parameter", what + ".poles 数量必须在 2.." +
           std::to_string(kMaxBrepCurvePoles) + "。");
    }
    const int degree = static_cast<int>(importNumberField(spec, "degree", what));
    if (degree < 1 || degree > 25 || count < degree + 1) {
      fail("sidecar-invalid-parameter", what + ".degree 必须在 1..25 且小于控制点数。");
    }
    const KnotSpec knotSpec =
        importKnots(spec, count, degree, "knots", "multiplicities", what);
    TColgp_Array1OfPnt poleArray(1, count);
    for (int index = 0; index < count; ++index) {
      poleArray.SetValue(index + 1, importPnt(polesJson[index], what + ".poles"));
    }
    const int knotCount = static_cast<int>(knotSpec.values.size());
    TColStd_Array1OfReal knots(1, knotCount);
    TColStd_Array1OfInteger mults(1, knotCount);
    for (int index = 0; index < knotCount; ++index) {
      knots.SetValue(index + 1, knotSpec.values[index]);
      mults.SetValue(index + 1, knotSpec.multiplicities[index]);
    }
    Handle(Geom_BSplineCurve) curve;
    if (spec.contains("weights") && !spec["weights"].is_null()) {
      const json& weightsJson = spec["weights"];
      if (!weightsJson.is_array() || static_cast<int>(weightsJson.size()) != count) {
        fail("sidecar-invalid-parameter", what + ".weights 长度必须等于控制点数。");
      }
      TColStd_Array1OfReal weights(1, count);
      for (int index = 0; index < count; ++index) {
        if (!weightsJson[index].is_number()) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是数值。");
        }
        const double weight = weightsJson[index].get<double>();
        if (!(weight > 0.0) || !std::isfinite(weight)) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是正的有限数。");
        }
        weights.SetValue(index + 1, weight);
      }
      curve = new Geom_BSplineCurve(poleArray, weights, knots, mults, degree);
    } else {
      curve = new Geom_BSplineCurve(poleArray, knots, mults, degree);
    }
    return curve;
  }
  fail("sidecar-invalid-parameter",
       what + ".kind 只能是 line / bspline（当前 " + kind + "）。");
  return nullptr;
}

Handle(Geom2d_Curve) buildCurve2dBase(const json& spec, const std::string& what) {
  const std::string kind = importStringField(spec, "kind", what);
  if (kind == "line") {
    const std::array<double, 2> start = importPoint2(spec["start"], what + ".start");
    const std::array<double, 2> end = importPoint2(spec["end"], what + ".end");
    if (std::hypot(start[0] - end[0], start[1] - end[1]) <= 1.0e-12) {
      fail("sidecar-invalid-parameter", what + " 是零长度 2D 直线。");
    }
    TColgp_Array1OfPnt2d poles(1, 2);
    poles.SetValue(1, gp_Pnt2d(start[0], start[1]));
    poles.SetValue(2, gp_Pnt2d(end[0], end[1]));
    TColStd_Array1OfReal knots(1, 2);
    knots.SetValue(1, 0.0);
    knots.SetValue(2, 1.0);
    TColStd_Array1OfInteger mults(1, 2);
    mults.SetValue(1, 2);
    mults.SetValue(2, 2);
    return new Geom2d_BSplineCurve(poles, knots, mults, 1);
  }
  if (kind == "bspline") {
    if (!spec.contains("poles") || !spec["poles"].is_array()) {
      fail("sidecar-invalid-parameter", what + ".poles 必须是控制点数组。");
    }
    const json& polesJson = spec["poles"];
    const int count = static_cast<int>(polesJson.size());
    if (count < 2 || count > kMaxBrepCurvePoles) {
      fail("sidecar-invalid-parameter", what + ".poles 数量必须在 2.." +
           std::to_string(kMaxBrepCurvePoles) + "。");
    }
    const int degree = static_cast<int>(importNumberField(spec, "degree", what));
    if (degree < 1 || degree > 25 || count < degree + 1) {
      fail("sidecar-invalid-parameter", what + ".degree 必须在 1..25 且小于控制点数。");
    }
    const KnotSpec knotSpec =
        importKnots(spec, count, degree, "knots", "multiplicities", what);
    TColgp_Array1OfPnt2d poleArray(1, count);
    for (int index = 0; index < count; ++index) {
      const std::array<double, 2> point =
          importPoint2(polesJson[index], what + ".poles");
      poleArray.SetValue(index + 1, gp_Pnt2d(point[0], point[1]));
    }
    const int knotCount = static_cast<int>(knotSpec.values.size());
    TColStd_Array1OfReal knots(1, knotCount);
    TColStd_Array1OfInteger mults(1, knotCount);
    for (int index = 0; index < knotCount; ++index) {
      knots.SetValue(index + 1, knotSpec.values[index]);
      mults.SetValue(index + 1, knotSpec.multiplicities[index]);
    }
    Handle(Geom2d_BSplineCurve) curve;
    if (spec.contains("weights") && !spec["weights"].is_null()) {
      const json& weightsJson = spec["weights"];
      if (!weightsJson.is_array() || static_cast<int>(weightsJson.size()) != count) {
        fail("sidecar-invalid-parameter", what + ".weights 长度必须等于控制点数。");
      }
      TColStd_Array1OfReal weights(1, count);
      for (int index = 0; index < count; ++index) {
        if (!weightsJson[index].is_number()) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是数值。");
        }
        const double weight = weightsJson[index].get<double>();
        if (!(weight > 0.0) || !std::isfinite(weight)) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是正的有限数。");
        }
        weights.SetValue(index + 1, weight);
      }
      curve = new Geom2d_BSplineCurve(poleArray, weights, knots, mults, degree);
    } else {
      curve = new Geom2d_BSplineCurve(poleArray, knots, mults, degree);
    }
    return curve;
  }
  fail("sidecar-invalid-parameter",
       what + ".kind 只能是 line / bspline（当前 " + kind + "）。");
  return nullptr;
}

/** NURBS 曲面（控制网 + 结点 + 可选权重）。 */
Handle(Geom_Surface) buildBsplineSurface(const json& spec, const std::string& what) {
  const json& polesJson = spec["poles"];
  if (!polesJson.is_array() || polesJson.empty()) {
    fail("sidecar-invalid-parameter", what + ".poles 必须是非空二维数组。");
  }
  const int rows = static_cast<int>(polesJson.size());
  if (!polesJson[0].is_array() || polesJson[0].empty()) {
    fail("sidecar-invalid-parameter", what + ".poles[0] 必须是非空数组。");
  }
  const int columns = static_cast<int>(polesJson[0].size());
  if (rows < 2 || columns < 2) {
    fail("sidecar-invalid-parameter", what + ".poles 至少 2×2。");
  }
  if (rows > kMaxBrepSurfacePoles || columns > kMaxBrepSurfacePoles) {
    fail("sidecar-limit-exceeded",
         what + ".poles 单方向不能超过 " + std::to_string(kMaxBrepSurfacePoles) + "。");
  }
  const int degreeU = static_cast<int>(importNumberField(spec, "degreeU", what));
  const int degreeV = static_cast<int>(importNumberField(spec, "degreeV", what));
  if (degreeU < 1 || degreeU > 25 || rows < degreeU + 1) {
    fail("sidecar-invalid-parameter", what + ".degreeU 必须在 1..25 且小于行数。");
  }
  if (degreeV < 1 || degreeV > 25 || columns < degreeV + 1) {
    fail("sidecar-invalid-parameter", what + ".degreeV 必须在 1..25 且小于列数。");
  }
  const KnotSpec uKnots =
      importKnots(spec, rows, degreeU, "knotsU", "multiplicitiesU", what);
  const KnotSpec vKnots =
      importKnots(spec, columns, degreeV, "knotsV", "multiplicitiesV", what);

  TColgp_Array2OfPnt poleArray(1, rows, 1, columns);
  for (int u = 0; u < rows; ++u) {
    if (!polesJson[u].is_array() || static_cast<int>(polesJson[u].size()) != columns) {
      fail("sidecar-invalid-parameter",
           what + ".poles 第 " + std::to_string(u) + " 行列数不一致。");
    }
    for (int v = 0; v < columns; ++v) {
      poleArray.SetValue(u + 1, v + 1,
                         importPnt(polesJson[u][v], what + ".poles[" +
                                                          std::to_string(u) + "][" +
                                                          std::to_string(v) + "]"));
    }
  }

  TColStd_Array1OfReal uKnotArray(1, static_cast<int>(uKnots.values.size()));
  TColStd_Array1OfInteger uMultArray(1, static_cast<int>(uKnots.multiplicities.size()));
  TColStd_Array1OfReal vKnotArray(1, static_cast<int>(vKnots.values.size()));
  TColStd_Array1OfInteger vMultArray(1, static_cast<int>(vKnots.multiplicities.size()));
  for (int index = 0; index < static_cast<int>(uKnots.values.size()); ++index) {
    uKnotArray.SetValue(index + 1, uKnots.values[index]);
    uMultArray.SetValue(index + 1, uKnots.multiplicities[index]);
  }
  for (int index = 0; index < static_cast<int>(vKnots.values.size()); ++index) {
    vKnotArray.SetValue(index + 1, vKnots.values[index]);
    vMultArray.SetValue(index + 1, vKnots.multiplicities[index]);
  }

  if (spec.contains("weights") && !spec["weights"].is_null()) {
    const json& weightsJson = spec["weights"];
    if (!weightsJson.is_array() || static_cast<int>(weightsJson.size()) != rows) {
      fail("sidecar-invalid-parameter", what + ".weights 行数与 poles 不一致。");
    }
    TColStd_Array2OfReal weights(1, rows, 1, columns);
    for (int u = 0; u < rows; ++u) {
      if (!weightsJson[u].is_array() ||
          static_cast<int>(weightsJson[u].size()) != columns) {
        fail("sidecar-invalid-parameter",
             what + ".weights 第 " + std::to_string(u) + " 行列数不一致。");
      }
      for (int v = 0; v < columns; ++v) {
        if (!weightsJson[u][v].is_number()) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是数值。");
        }
        const double weight = weightsJson[u][v].get<double>();
        if (!(weight > 0.0) || !std::isfinite(weight)) {
          fail("sidecar-invalid-parameter", what + ".weights 必须是正的有限数。");
        }
        weights.SetValue(u + 1, v + 1, weight);
      }
    }
    return new Geom_BSplineSurface(poleArray, weights, uKnotArray, vKnotArray,
                                   uMultArray, vMultArray, degreeU, degreeV);
  }
  return new Geom_BSplineSurface(poleArray, uKnotArray, vKnotArray, uMultArray,
                                 vMultArray, degreeU, degreeV);
}

Handle(Geom_Surface) buildImportedSurface(const json& spec, const std::string& what) {
  const std::string kind = importStringField(spec, "kind", what);
  if (kind == "plane") {
    return new Geom_Plane(importAxisSystem(spec, what, "origin", "normal", "xAxis"));
  }
  if (kind == "cylinder") {
    const gp_Ax3 axis = importAxisSystem(spec, what, "origin", "axis", "xAxis");
    const double radius = importNumberField(spec, "radius", what);
    requirePositive(radius, what + ".radius");
    return new Geom_CylindricalSurface(axis, radius);
  }
  if (kind == "cone") {
    const gp_Ax3 axis = importAxisSystem(spec, what, "apex", "axis", "xAxis");
    const double radius = importNumberField(spec, "radius", what);
    const double halfAngle = importNumberField(spec, "halfAngle", what);
    requirePositive(radius, what + ".radius");
    requireFinite(halfAngle, what + ".halfAngle");
    if (!(std::abs(halfAngle) > 1.0e-9) || std::abs(halfAngle) >= M_PI / 2.0) {
      fail("sidecar-invalid-parameter", what + ".halfAngle 必须在 (-π/2, π/2) 且非零。");
    }
    return new Geom_ConicalSurface(axis, halfAngle, 0.0);
  }
  if (kind == "sphere") {
    const gp_Ax3 axis = importAxisSystem(spec, what, "center", "axis", "xAxis");
    const double radius = importNumberField(spec, "radius", what);
    requirePositive(radius, what + ".radius");
    return new Geom_SphericalSurface(axis, radius);
  }
  if (kind == "torus") {
    const gp_Ax3 axis = importAxisSystem(spec, what, "center", "axis", "xAxis");
    const double major = importNumberField(spec, "majorRadius", what);
    const double minor = importNumberField(spec, "minorRadius", what);
    requirePositive(major, what + ".majorRadius");
    requirePositive(minor, what + ".minorRadius");
    if (!(minor < major)) {
      fail("sidecar-invalid-parameter", what + ".minorRadius 必须小于 majorRadius。");
    }
    return new Geom_ToroidalSurface(axis, major, minor);
  }
  if (kind == "revolution") {
    if (!spec.contains("curve") || !spec["curve"].is_object()) {
      fail("sidecar-invalid-parameter", what + ".curve 必须是曲线对象。");
    }
    const Handle(Geom_Curve) curve = buildCurve3dBase(spec["curve"], what + ".curve");
    const Handle(Geom_Curve) ranged = applyCurveRange(curve, spec["curve"], what + ".curve");
    const json& axis = spec.contains("axis") ? spec["axis"] : json::object();
    if (!axis.is_object()) {
      fail("sidecar-invalid-parameter", what + ".axis 必须是 {origin,direction}。");
    }
    const gp_Pnt origin = importPnt(axis["origin"], what + ".axis.origin");
    const gp_Dir direction = importDirection(axis["direction"], what + ".axis.direction");
    return new Geom_SurfaceOfRevolution(ranged, gp_Ax1(origin, direction));
  }
  if (kind == "extrusion") {
    if (!spec.contains("profile") || !spec["profile"].is_object()) {
      fail("sidecar-invalid-parameter", what + ".profile 必须是曲线对象。");
    }
    const Handle(Geom_Curve) curve = buildCurve3dBase(spec["profile"], what + ".profile");
    const Handle(Geom_Curve) ranged =
        applyCurveRange(curve, spec["profile"], what + ".profile");
    const gp_Dir direction = importDirection(spec["vector"], what + ".vector");
    return new Geom_SurfaceOfLinearExtrusion(ranged, direction);
  }
  if (kind == "bspline") {
    return buildBsplineSurface(spec, what);
  }
  fail("sidecar-invalid-parameter",
       what + ".kind 暂不支持 " + kind +
           "（可选 plane/cylinder/cone/sphere/torus/revolution/extrusion/bspline）。");
  return nullptr;
}

/** 把 2D pcurve 与 3D 边做**参数无关**的一致性检查（点到曲线的最近距离）。 */
bool pcurveLiesOnCurve(const Handle(Geom2d_Curve)& pcurve,
                       const Handle(Geom_Curve)& curve,
                       const Handle(Geom_Surface)& surface,
                       double tolerance,
                       double& maxDistance) {
  if (pcurve.IsNull() || curve.IsNull() || surface.IsNull()) return false;
  const double first = pcurve->FirstParameter();
  const double last = pcurve->LastParameter();
  maxDistance = 0.0;
  int projectedSamples = 0;
  // 跳过两个端点：闭合曲线/退化端的投影在 OCCT 里可能返回 0 个点，不能据此
  // 判定 pcurve 错位。内部 7 个样本足够暴露"参数化/方向不对"的真实错位。
  for (int index = 1; index <= 7; ++index) {
    const double t = first + (last - first) * static_cast<double>(index) / 8.0;
    const gp_Pnt2d uv = pcurve->Value(t);
    const gp_Pnt point = surface->Value(uv.X(), uv.Y());
    // 必须用带点的构造；空对象直接 Perform 会拿到空曲线（OCCT 直接崩）。
    GeomAPI_ProjectPointOnCurve projector(point, curve);
    if (projector.NbPoints() < 1) continue;
    ++projectedSamples;
    maxDistance = std::max(maxDistance, projector.LowerDistance());
  }
  if (projectedSamples == 0) return true;  // 无法验证时不擅自丢弃源 pcurve
  return maxDistance <= tolerance;
}

/** 3D 边在曲面上的投影（pcurve 缺失或与 3D 边不吻合时用于重建）。 */
Handle(Geom2d_Curve) projectCurveOnSurface(const Handle(Geom_Curve)& curve,
                                           const Handle(Geom_Surface)& surface,
                                           double faceTolerance) {
  double projectionTolerance = std::max(faceTolerance * 10.0, 1.0e-9);
  try {
    return GeomProjLib::Curve2d(curve, curve->FirstParameter(), curve->LastParameter(),
                                surface, projectionTolerance);
  } catch (const Standard_Failure&) {
    return nullptr;
  }
}

/** 把每条边的 pcurve/3D 曲线参数域对齐（SameRange 只接 Edge）。 */
void sameRangeEdges(const TopoDS_Shape& shape, double tolerance) {
  for (TopExp_Explorer explorer(shape, TopAbs_EDGE); explorer.More(); explorer.Next()) {
    try {
      BRepLib::SameRange(TopoDS::Edge(explorer.Current()), tolerance);
    } catch (const Standard_Failure&) {
      // 单条边失败不阻断整张面；validity 会如实反映。
    }
  }
}

struct BrepTrimData {
  Handle(Geom_Curve) curve;
  Handle(Geom2d_Curve) pcurve;
  gp_Pnt start;
  gp_Pnt end;
  bool closed = false;
};

bool samePoint(const gp_Pnt& a, const gp_Pnt& b, double tolerance) {
  return a.Distance(b) <= tolerance;
}

/**
 * 构建一张面。返回 null 表示这张面失败（原因写进 warning）。
 * `faceIndex` 只用于 warning 文案。
 */
TopoDS_Face buildImportedFace(const json& faceJson, int faceIndex, double defaultTolerance,
                              bool& reversedOut, std::string& errorMessage,
                              std::string& notes) {
  try {
    if (!faceJson.is_object()) {
      errorMessage = "face 必须是对象";
      return {};
    }
    if (!faceJson.contains("surface") || !faceJson["surface"].is_object()) {
      errorMessage = "缺少 surface 对象";
      return {};
    }
    const double faceTolerance =
        std::max(optionalNumberField(faceJson, "tolerance", defaultTolerance,
                                     "face[" + std::to_string(faceIndex) + "]"),
                 1.0e-9);
    const Handle(Geom_Surface) surface =
        buildImportedSurface(faceJson["surface"], "face[" + std::to_string(faceIndex) + "].surface");
    if (surface.IsNull()) {
      errorMessage = "surface 构建失败";
      return {};
    }
    reversedOut = faceJson.value("orientation", "forward") == "reversed";

    if (!faceJson.contains("loops") || !faceJson["loops"].is_array() ||
        faceJson["loops"].empty()) {
      errorMessage = "缺少 loops（至少一个 outer loop）";
      return {};
    }
    const json& loopsJson = faceJson["loops"];

    TopoDS_Face face;
    BRep_Builder builder;
    builder.MakeFace(face, surface, faceTolerance);

    // outer loop 必须先加入：OCCT 用第一张 wire 定义外边界。
    std::vector<const json*> orderedLoops;
    for (const json& loop : loopsJson) {
      if (!loop.is_object()) continue;
      const std::string loopKind = loop.value("kind", "outer");
      if (loopKind == "outer") orderedLoops.insert(orderedLoops.begin(), &loop);
      else orderedLoops.push_back(&loop);
    }

    int addedWires = 0;
    for (const json* loopPtr : orderedLoops) {
      const json& loop = *loopPtr;
      const std::string loopKind = loop.value("kind", "outer");
      if (!loop.contains("trims") || !loop["trims"].is_array() || loop["trims"].empty()) {
        errorMessage = "loop(" + loopKind + ") 缺少 trims";
        return {};
      }
      const json& trimsJson = loop["trims"];

      std::vector<BrepTrimData> trims;
      trims.reserve(trimsJson.size());
      bool loopBad = false;
      for (std::size_t trimIndex = 0; trimIndex < trimsJson.size(); ++trimIndex) {
        const json& trimJson = trimsJson[trimIndex];
        const std::string trimWhat = "face[" + std::to_string(faceIndex) + "].loop(" +
                                     loopKind + ").trim[" + std::to_string(trimIndex) + "]";
        if (!trimJson.is_object()) {
          errorMessage = trimWhat + " 不是对象";
          loopBad = true;
          break;
        }
        const double trimTolerance =
            std::max(optionalNumberField(trimJson, "tolerance", faceTolerance, trimWhat),
                     1.0e-9);
        BrepTrimData data;
        const bool hasEdge3d = trimJson.contains("edge3d") && trimJson["edge3d"].is_object();
        if (hasEdge3d) {
          const Handle(Geom_Curve) base =
              buildCurve3dBase(trimJson["edge3d"], trimWhat + ".edge3d");
          data.curve = applyCurveRange(base, trimJson["edge3d"], trimWhat + ".edge3d");
        }

        const bool hasCurve2d =
            trimJson.contains("curve2d") && trimJson["curve2d"].is_object();
        if (hasCurve2d) {
          const Handle(Geom2d_Curve) base =
              buildCurve2dBase(trimJson["curve2d"], trimWhat + ".curve2d");
          data.pcurve = applyCurveRange2d(base, trimJson["curve2d"], trimWhat + ".curve2d");
        }

        if (data.curve.IsNull()) {
          if (data.pcurve.IsNull()) {
            errorMessage = trimWhat + " 既没有 edge3d 也没有 curve2d";
            loopBad = true;
            break;
          }
          // 没有 3D 边（singular trim）：在曲面上采样 pcurve，得到 3D 点列。
          const double pFirst = data.pcurve->FirstParameter();
          const double pLast = data.pcurve->LastParameter();
          std::vector<gp_Pnt> samples;
          samples.reserve(33);
          for (int sample = 0; sample <= 32; ++sample) {
            const double t = pFirst + (pLast - pFirst) * static_cast<double>(sample) / 32.0;
            const gp_Pnt2d uv = data.pcurve->Value(t);
            samples.push_back(surface->Value(uv.X(), uv.Y()));
          }
          bool degenerate = true;
          for (const gp_Pnt& point : samples) {
            if (!samePoint(point, samples.front(), std::max(trimTolerance, 1.0e-7))) {
              degenerate = false;
              break;
            }
          }
          if (degenerate) {
            // 奇异 trim 在曲面上退化为一个点：不建边，由相邻 trim 共享该顶点。
            data.closed = true;
            data.start = samples.front();
            data.end = samples.front();
            trims.push_back(std::move(data));
            continue;
          }
          // 非退化但没有 3D 边：用采样点插值成 BSpline（明确标注近似）。
          Handle(TColgp_HArray1OfPnt) points = new TColgp_HArray1OfPnt(1, 33);
          for (int sample = 0; sample <= 32; ++sample) {
            points->SetValue(sample + 1, samples[static_cast<std::size_t>(sample)]);
          }
          GeomAPI_Interpolate interpolate(points, Standard_False, std::max(trimTolerance, 1.0e-7));
          interpolate.Perform();
          if (!interpolate.IsDone()) {
            errorMessage = trimWhat + " 的 pcurve 无法在曲面上插值出 3D 边";
            loopBad = true;
            break;
          }
          data.curve = interpolate.Curve();
        }

        // 3D 边的起终点：优先用 trim 显式给的 start/end（与源 B-Rep 顶点一致）。
        if (trimJson.contains("start") && trimJson["start"].is_array()) {
          data.start = importPnt(trimJson["start"], trimWhat + ".start");
        } else {
          data.start = data.curve->Value(data.curve->FirstParameter());
        }
        if (trimJson.contains("end") && trimJson["end"].is_array()) {
          data.end = importPnt(trimJson["end"], trimWhat + ".end");
        } else {
          data.end = data.curve->Value(data.curve->LastParameter());
        }
        // 曲线端点与声明的顶点必须吻合，否则 wire 一定接不上。
        if (!samePoint(data.curve->Value(data.curve->FirstParameter()), data.start,
                       std::max(trimTolerance * 10.0, 1.0e-6)) ||
            !samePoint(data.curve->Value(data.curve->LastParameter()), data.end,
                       std::max(trimTolerance * 10.0, 1.0e-6))) {
          errorMessage = trimWhat + " 的 3D 边端点与 start/end 不一致";
          loopBad = true;
          break;
        }
        data.closed = samePoint(data.start, data.end, std::max(trimTolerance * 10.0, 1.0e-9));
        trims.push_back(std::move(data));
      }
      if (loopBad) return {};

      // 过滤奇异 trim（3D 退化点），剩余 trim 的顺序必须首尾相接。
      std::vector<BrepTrimData> active;
      active.reserve(trims.size());
      for (BrepTrimData& trim : trims) {
        if (trim.curve.IsNull()) continue;  // 奇异 trim
        active.push_back(std::move(trim));
      }
      if (active.empty()) {
        errorMessage = "loop(" + loopKind + ") 全部是奇异 trim，无法建 wire";
        return {};
      }

      const double connectTolerance = std::max(faceTolerance * 10.0, 1.0e-6);
      for (std::size_t index = 0; index + 1 < active.size(); ++index) {
        if (!samePoint(active[index].end, active[index + 1].start, connectTolerance)) {
          errorMessage = "loop(" + loopKind + ") 第 " + std::to_string(index) +
                         " 与下一 trim 端点不连续";
          return {};
        }
      }
      if (!samePoint(active.back().end, active.front().start, connectTolerance)) {
        errorMessage = "loop(" + loopKind + ") 不闭合";
        return {};
      }

      // 共享顶点：同一坐标只建一个 TopoDS_Vertex。闭合 trim 的 start==end，
      // 必须两端用**同一个** vertex（两个不同 vertex 同点会让 MakeEdge 失败）。
      std::vector<TopoDS_Vertex> vertices;
      vertices.reserve(active.size());
      for (std::size_t index = 0; index < active.size(); ++index) {
        TopoDS_Vertex vertex;
        bool reused = false;
        for (std::size_t previous = 0; previous < index; ++previous) {
          if (samePoint(active[previous].start, active[index].start, connectTolerance)) {
            vertex = vertices[previous];
            reused = true;
            break;
          }
        }
        if (!reused) {
          builder.MakeVertex(vertex, active[index].start, std::max(faceTolerance, 1.0e-7));
        }
        vertices.push_back(vertex);
      }

      std::vector<TopoDS_Edge> edges;
      edges.reserve(active.size());
      for (std::size_t index = 0; index < active.size(); ++index) {
        BrepTrimData& trim = active[index];
        try {
          // 用共享顶点建边：相邻 trim 用同一个 TopoDS_Vertex，wire 才能闭合。
          // 单条闭环边（整圆）没有"上一个顶点"，用 MakeEdge(curve) 让它自建顶点。
          // 闭合 trim（start==end）用同一个 vertex 两端；普通 trim 用"本 trim
          // 起点 → 下一条 trim 起点"的共享顶点。
          const bool closedTrim = trim.closed;
          BRepBuilderAPI_MakeEdge makeEdge =
              closedTrim
                  ? BRepBuilderAPI_MakeEdge(trim.curve)
                  : BRepBuilderAPI_MakeEdge(trim.curve, vertices[index],
                                            vertices[(index + 1) % vertices.size()]);
          if (!makeEdge.IsDone()) {
            errorMessage = "loop(" + loopKind + ") 第 " + std::to_string(index) + " 条边构建失败";
            return {};
          }
          TopoDS_Edge edge = makeEdge.Edge();
          // pcurve：先验证它确实落在 3D 边上；不吻合就丢弃并投影重建。
          if (!trim.pcurve.IsNull()) {
            double maxDistance = 0.0;
            if (!pcurveLiesOnCurve(trim.pcurve, trim.curve, surface,
                                   std::max(faceTolerance * 20.0, 1.0e-4), maxDistance)) {
              // 参数化/方向对不上：丢弃并按 3D 边投影重建；如实记进 warnings。
              if (!notes.empty()) notes += "；";
              notes += "trim[" + std::to_string(index) + "] 的 pcurve 与 3D 边不吻合（距 " +
                       std::to_string(maxDistance) + "），已按投影重建";
              trim.pcurve.Nullify();
            }
          }
          if (trim.pcurve.IsNull()) {
            trim.pcurve = projectCurveOnSurface(trim.curve, surface, faceTolerance);
            if (trim.pcurve.IsNull()) {
              if (!notes.empty()) notes += "；";
              notes += "trim[" + std::to_string(index) + "] 的 pcurve 投影失败（该面可能无网格）";
            }
          }
          if (!trim.pcurve.IsNull()) {
            builder.UpdateEdge(edge, trim.pcurve, face, std::max(faceTolerance, 1.0e-7));
          }
          edges.push_back(edge);
        } catch (const Standard_Failure& failure) {
          errorMessage = std::string("loop(") + loopKind + ") 第 " +
                         std::to_string(index) + " 条边构建失败：" + failure.GetMessageString();
          return {};
        }
      }

      TopoDS_Wire wire;
      try {
        if (edges.size() == 1) {
          BRepBuilderAPI_MakeWire makeWire(edges.front());
          if (!makeWire.IsDone()) {
            errorMessage = "loop(" + loopKind + ") 单边 wire 构建失败";
            return {};
          }
          wire = makeWire.Wire();
        } else {
          BRepBuilderAPI_MakeWire makeWire;
          for (const TopoDS_Edge& edge : edges) {
            makeWire.Add(edge);
          }
          if (!makeWire.IsDone()) {
            errorMessage = "loop(" + loopKind + ") wire 不闭合（相邻边顶点不共享）";
            return {};
          }
          wire = makeWire.Wire();
        }
      } catch (const Standard_Failure& failure) {
        errorMessage = std::string("loop(") + loopKind + ") wire 构建失败：" +
                       failure.GetMessageString();
        return {};
      }
      builder.Add(face, wire);
      ++addedWires;
    }
    if (addedWires == 0) {
      errorMessage = "没有成功加入任何 wire";
      return {};
    }
    face.Orientation(reversedOut ? TopAbs_REVERSED : TopAbs_FORWARD);
    try {
      // SameRange 先把 pcurve/3D 曲线的参数域对齐，SameParameter 再校验同参。
      // 缺了 SameRange 标志时 BRepCheck 会判"invalid"但状态是 NoError，很难查。
      sameRangeEdges(face, std::max(faceTolerance, 1.0e-7));
      BRepLib::SameParameter(face, std::max(faceTolerance, 1.0e-7), Standard_True);
    } catch (const Standard_Failure&) {
      // SameParameter 只是优化 pcurve 的一致性；失败不否决这张面，
      // 最终 validity 由 BRepCheck 判定。
    }
    return face;
  } catch (const Standard_Failure& failure) {
    errorMessage = failure.GetMessageString();
    return {};
  }
}

/** 形状里是否每个面的每条边都有 pcurve（缝合会丢掉它们）。 */
bool shapeHasPcurves(const TopoDS_Shape& shape) {
  for (TopExp_Explorer faceExplorer(shape, TopAbs_FACE); faceExplorer.More();
       faceExplorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(faceExplorer.Current());
    TopTools_IndexedMapOfShape edgeMap;
    TopExp::MapShapes(face, TopAbs_EDGE, edgeMap);
    for (int index = 1; index <= edgeMap.Extent(); ++index) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
      TopLoc_Location location;
      double first = 0.0;
      double last = 0.0;
      const Handle(Geom_Curve)& curve = BRep_Tool::Curve(edge, location, first, last);
      if (curve.IsNull()) continue;
      Handle(Geom2d_Curve) pcurve;
      Handle(Geom_Surface) surface;
      BRep_Tool::CurveOnSurface(edge, pcurve, surface, location, first, last);
      if (pcurve.IsNull()) return false;
    }
  }
  return true;
}

/**
 * 缝合后按 3D 边投影重建逐面 pcurve。
 *
 * BRepBuilderAPI_Sewing 会重建边并丢掉 pcurve。没有 pcurve，BRepMesh 无法
 * 三角化（面会是"没有网格"）。这里对每个面把它的边 3D 曲线投影到该面的
 * 曲面上，再用 UpdateEdge 写回；最后 SameParameter 统一参数。
 *
 * 已知限制：闭合曲面（圆柱/球）的 seam 边在曲面上有两条 pcurve（u=0 / u=2π），
 * 投影只能得到一条。这类面可能因此无法三角化——调用方会回退到未缝合的
 * face 复合体（原始 pcurve 还在），并写 warning，而不是输出半错的面。
 */
void rebuildShapePcurves(const TopoDS_Shape& shape, double tolerance) {
  BRep_Builder builder;
  for (TopExp_Explorer faceExplorer(shape, TopAbs_FACE); faceExplorer.More();
       faceExplorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(faceExplorer.Current());
    const Handle(Geom_Surface) surface = BRep_Tool::Surface(face);
    if (surface.IsNull()) continue;
    TopTools_IndexedMapOfShape edgeMap;
    TopExp::MapShapes(face, TopAbs_EDGE, edgeMap);
    for (int index = 1; index <= edgeMap.Extent(); ++index) {
      const TopoDS_Edge& edge = TopoDS::Edge(edgeMap(index));
      TopLoc_Location location;
      double first = 0.0;
      double last = 0.0;
      const Handle(Geom_Curve)& curve = BRep_Tool::Curve(edge, location, first, last);
      if (curve.IsNull()) continue;
      double projectionTolerance = std::max(tolerance * 10.0, 1.0e-9);
      Handle(Geom2d_Curve) pcurve;
      try {
        pcurve = GeomProjLib::Curve2d(curve, first, last, surface, projectionTolerance);
      } catch (const Standard_Failure&) {
        continue;
      }
      if (pcurve.IsNull()) continue;
      builder.UpdateEdge(edge, pcurve, face, std::max(tolerance, 1.0e-7));
    }
  }
  try {
    sameRangeEdges(shape, std::max(tolerance, 1.0e-7));
    BRepLib::SameParameter(shape, std::max(tolerance, 1.0e-7), Standard_True);
  } catch (const Standard_Failure&) {
    // 失败由后续 mesh/valid 体现。
  }
}

/** 统计自由边（相邻面 1）/ 非流形边（相邻面 >2）。 */
void countEdgeAdjacency(const TopoDS_Shape& shape, int& freeEdgeCount,
                        int& nonManifoldEdgeCount) {
  freeEdgeCount = 0;
  nonManifoldEdgeCount = 0;
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  for (int index = 1; index <= edgeFaces.Extent(); ++index) {
    const int adjacent = edgeFaces.FindFromIndex(index).Extent();
    if (adjacent == 1) {
      ++freeEdgeCount;
    } else if (adjacent > 2) {
      ++nonManifoldEdgeCount;
    }
  }
}

/** 未缝合的 face 复合体（保留原始 pcurve，缝合失败时的回退）。 */
TopoDS_Shape compoundOfFaces(const std::vector<TopoDS_Face>& faces) {
  BRep_Builder builder;
  TopoDS_Compound compound;
  builder.MakeCompound(compound);
  for (const TopoDS_Face& face : faces) builder.Add(compound, face);
  return compound;
}

/** 全部面 + 缝合 + 尽量提升为 solid。 */
TopoDS_Shape assembleImportedShape(const std::vector<TopoDS_Face>& faces, double sewTolerance,
                                   bool& solidOut, int& freeEdgeCount,
                                   int& nonManifoldEdgeCount) {
  solidOut = false;
  freeEdgeCount = 0;
  nonManifoldEdgeCount = 0;
  if (faces.empty()) return {};
  TopoDS_Shape shape;
  if (faces.size() == 1) {
    shape = faces.front();
  } else {
    BRepBuilderAPI_Sewing sewing(sewTolerance);
    for (const TopoDS_Face& face : faces) sewing.Add(face);
    sewing.Perform();
    shape = sewing.SewedShape();
    if (shape.IsNull()) {
      // 缝合失败不该吞掉已建好的面：退回 compound。
      BRep_Builder builder;
      TopoDS_Compound compound;
      builder.MakeCompound(compound);
      for (const TopoDS_Face& face : faces) builder.Add(compound, face);
      shape = compound;
    }
  }
  {
    TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
    TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
    for (int index = 1; index <= edgeFaces.Extent(); ++index) {
      const int adjacent = edgeFaces.FindFromIndex(index).Extent();
      if (adjacent == 1) ++freeEdgeCount;
      else if (adjacent > 2) ++nonManifoldEdgeCount;
    }
  }
  // 只有**拓扑闭合**的单一 shell 才提升为 solid；开口壳保留为 shell/compound。
  if (freeEdgeCount == 0 && nonManifoldEdgeCount == 0) {
    std::vector<TopoDS_Shell> shells;
    for (TopExp_Explorer explorer(shape, TopAbs_SHELL); explorer.More(); explorer.Next()) {
      shells.push_back(TopoDS::Shell(explorer.Current()));
    }
    if (shells.size() == 1) {
      try {
        BRepBuilderAPI_MakeSolid makeSolid(shells.front());
        if (makeSolid.IsDone()) {
          TopoDS_Solid solid = makeSolid.Solid();
          // 只做 tolerance 归一化。不要在这里调 OrientClosedSolid：它内部用
          // BRepClass3d_SolidExplorer 在 pcurve 不严格同参时可能直接段错误
          // （实测 206 MiB 文件的 NURBS 面）；朝向交给后续 GProp/调用方。
          try {
            BRepLib::UpdateTolerances(solid, Standard_True);
          } catch (const Standard_Failure&) {
            // 保留原样；下一行 analyzer 会如实判定。
          }
          if (BRepCheck_Analyzer(solid).IsValid()) {
            shape = solid;
            solidOut = true;
          }
        }
      } catch (const Standard_Failure&) {
        // 提升失败保留 shell（不伪造 solid）。
      }
    }
  }
  return shape;
}

}  // namespace

BrepImportResult importBrepJson(const json& spec, double deflection, double angle,
                                int maxTriangles, const std::string& shapeId) {
  requireDeflection(deflection);
  requireAngle(angle);
  if (!spec.is_object()) {
    fail("sidecar-invalid-parameter", "params.spec 必须是对象（{faces:[...], unitScale?}）。");
  }
  if (!spec.contains("faces") || !spec["faces"].is_array() || spec["faces"].empty()) {
    fail("sidecar-invalid-parameter", "spec.faces 必须是非空数组。");
  }
  const json& facesJson = spec["faces"];
  const int inputFaceCount = static_cast<int>(facesJson.size());
  if (inputFaceCount > kMaxBrepJsonFaces) {
    fail("sidecar-limit-exceeded",
         "单次 import-brep-json 的面数 " + std::to_string(inputFaceCount) + " 超过上限 " +
             std::to_string(kMaxBrepJsonFaces) + "；请拆分 Brep。");
  }
  const double unitScale = optionalNumberField(spec, "unitScale", 1.0, "spec");
  if (!(unitScale > 0.0)) {
    fail("sidecar-invalid-parameter", "spec.unitScale 必须是正数。");
  }
  const double defaultTolerance =
      std::max(optionalNumberField(spec, "tolerance", 1.0e-6, "spec"), 1.0e-9);

  json warnings = json::array();
  std::vector<TopoDS_Face> faces;
  faces.reserve(static_cast<std::size_t>(inputFaceCount));
  for (int index = 0; index < inputFaceCount; ++index) {
    bool reversed = false;
    std::string message;
    std::string notes;
    const TopoDS_Face face =
        buildImportedFace(facesJson[index], index, defaultTolerance, reversed, message, notes);
    if (!notes.empty() && warnings.size() < 200) {
      warnings.push_back("face[" + std::to_string(index) + "]：" + notes);
    }
    if (face.IsNull()) {
      if (warnings.size() < 200) {
        warnings.push_back("face[" + std::to_string(index) + "] 已跳过：" +
                           (message.empty() ? "未知错误" : message));
      }
      continue;
    }
    faces.push_back(face);
  }
  if (faces.empty()) {
    std::string detail;
    for (const json& warning : warnings) {
      if (!detail.empty()) detail += "；";
      detail += warning.get<std::string>();
      if (detail.size() > 1200) break;
    }
    fail("sidecar-import-failed",
         "所有 " + std::to_string(inputFaceCount) + " 张面都构建失败：" + detail);
  }

  // 缝合容差：缺省按最小/最大面尺寸取一个保守值（源单位）。
  double sewTolerance = optionalNumberField(spec, "sewTolerance", 0.0, "spec");
  if (!(sewTolerance > 0.0)) {
    sewTolerance = std::max(defaultTolerance * 10.0, 1.0e-7);
  }
  bool solid = false;
  int freeEdgeCount = 0;
  int nonManifoldEdgeCount = 0;
  TopoDS_Shape shape =
      assembleImportedShape(faces, sewTolerance, solid, freeEdgeCount, nonManifoldEdgeCount);
  if (shape.IsNull()) {
    fail("sidecar-import-failed", "面已建好但缝合/组装得到空形状。");
  }
  // 缝合会重建边、丢掉逐面 pcurve；没有 pcurve 的面无法三角化。这里按 3D 边
  // 投影重建 pcurve，并明确写 warning（不把"缝合成功"当成"几何可显示"）。
  if (!shapeHasPcurves(shape)) {
    warnings.push_back(
        "缝合后 pcurve 丢失：已按 3D 边投影重建（闭合曲面的 seam 可能不精确，"
        "失败面会回退为未缝合复合体）");
    rebuildShapePcurves(shape, defaultTolerance);
  }

  // 三角化：deflection/angle 由调用方给（3dm 导入缺省 0.5/0.5）。若缝合结果
  // 仍无法三角化（例如 seam 的 pcurve 重建不完整），回退到未缝合的 face
  // 复合体：原始 pcurve 还在，显示网格照常；不返回"看起来成功"的空面。
  MeshResult meshed;
  try {
    meshed = buildMesh(shape, deflection, angle, maxTriangles);
  } catch (const SidecarError& meshError) {
    if (meshError.code != "sidecar-operation-failed") throw;
    const TopoDS_Shape fallback = compoundOfFaces(faces);
    meshed = buildMesh(fallback, deflection, angle, maxTriangles);
    shape = fallback;
    solid = false;
    countEdgeAdjacency(shape, freeEdgeCount, nonManifoldEdgeCount);
    warnings.push_back(
        "缝合结果无法三角化（pcurve 重建不完整）：已回退为未缝合的面复合体；" +
        meshError.message);
  }
  // unitScale：3dm 是文件单位（mm/m/…），文档只存米。几何整体缩放；OCCT
  // tolerance 不随之缩放（来自源文件的容差按源单位，偏严不影响显示/网格）。
  if (std::abs(unitScale - 1.0) > 1.0e-15) {
    gp_Trsf trsf;
    trsf.SetScale(gp_Pnt(0.0, 0.0, 0.0), unitScale);
    BRepBuilderAPI_Transform transform(shape, trsf, Standard_True);
    if (!transform.IsDone()) {
      fail("sidecar-operation-failed", "unitScale 缩放失败。");
    }
    shape = transform.Shape();
  }

  const int faceCount = countSubShapes(shape, TopAbs_FACE);
  const int edgeCount = countSubShapes(shape, TopAbs_EDGE);
  const int vertexCount = countSubShapes(shape, TopAbs_VERTEX);

  // 写 BRep 并做一次读回校验（与其他方法同口径：序列化问题在 sidecar 暴露）。
  // 读回的形状**替换**内存形状：OCCT 的曲线表示/同参标志在写-读往返后由
  // reader 重新归一化，实测同一形状在内存里 BRepCheck 报 invalid（状态
  // NoError，典型是 SameRange 标志），读回后 valid。用读回形状做网格/拓扑/
  // 有效性判定，避免把"序列化能修好的问题"报成导入失败。
  std::string brep = exportBrepText(shape);
  {
    TopoDS_Shape restored;
    BRep_Builder builder;
    std::istringstream stream(brep);
    BRepTools::Read(restored, stream, builder);
    if (restored.IsNull() || countSubShapes(restored, TopAbs_FACE) != faceCount) {
      fail("sidecar-operation-failed", "写出的 BRep 字节读回后面数不一致。");
    }
    shape = restored;
    brep = exportBrepText(shape);
  }
  if (const char* debugPath = std::getenv("BIO_OCCT_IMPORT_DEBUG_BREP")) {
    if (debugPath[0] != '\0') {
      std::ofstream debugStream(debugPath, std::ios::binary);
      debugStream << brep;
    }
  }

  const json& faceOfTriangle = meshed.mesh["faceOfTriangle"];
  std::vector<int> faceTriangleCounts(static_cast<std::size_t>(faceCount), 0);
  for (const json& faceIndex : faceOfTriangle) {
    const int index = faceIndex.get<int>();
    if (index >= 0 && index < faceCount) ++faceTriangleCounts[static_cast<std::size_t>(index)];
  }

  json topologyFaces = json::array();
  json faceAreas = json::array();
  int faceIndex = 0;
  for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
    const TopoDS_Face& face = TopoDS::Face(explorer.Current());
    GProp_GProps props;
    BRepGProp::SurfaceProperties(face, props);
    const double area = props.Mass();
    faceAreas.push_back(area);
    topologyFaces.push_back({
        {"index", faceIndex},
        {"area", area},
        {"triangleCount", faceTriangleCounts[static_cast<std::size_t>(faceIndex)]},
    });
    ++faceIndex;
  }

  json topologyEdges = json::array();
  {
    TopTools_DataMapOfShapeInteger faceMap;
    int nextFaceIndex = 0;
    for (TopExp_Explorer explorer(shape, TopAbs_FACE); explorer.More(); explorer.Next()) {
      faceMap.Bind(explorer.Current(), nextFaceIndex);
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
        for (const TopoDS_Shape& adjacentFace : edgeFaces.FindFromKey(edge)) {
          if (faceMap.IsBound(adjacentFace)) adjacent.push_back(faceMap.Find(adjacentFace));
        }
      }
      std::sort(adjacent.begin(), adjacent.end());
      GProp_GProps props;
      BRepGProp::LinearProperties(edge, props);
      topologyEdges.push_back({
          {"index", index - 1},
          {"length", props.Mass()},
          {"points", edgePolyline(edge, deflection)},
          {"faceIndices", adjacent},
      });
    }
  }

  const Bounds bounds = computeBounds(shape);
  const double area = surfaceArea(shape);
  const bool valid = BRepCheck_Analyzer(shape).IsValid();

  json result = {
      {"ok", true},
      {"shapeId", shapeId},
      {"brepBase64", base64Encode(brep)},
      {"byteLength", brep.size()},
      {"inputFaceCount", inputFaceCount},
      {"faceCount", faceCount},
      {"edgeCount", edgeCount},
      {"vertexCount", vertexCount},
      {"solid", solid},
      {"closed", freeEdgeCount == 0 && nonManifoldEdgeCount == 0},
      {"freeEdgeCount", freeEdgeCount},
      {"nonManifoldEdgeCount", nonManifoldEdgeCount},
      {"valid", valid},
      {"area", area},
      {"bounds", boundsJson(bounds)},
      {"mesh", meshed.mesh},
      {"warnings", std::move(warnings)},
      {"topology",
       {{"faceCount", faceCount},
        {"edgeCount", edgeCount},
        {"faces", std::move(topologyFaces)},
        {"edges", std::move(topologyEdges)}}},
  };
  if (solid) {
    GProp_GProps volumeProps;
    BRepGProp::VolumeProperties(shape, volumeProps);
    result["volume"] = volumeProps.Mass();
  }
  return {shape, std::move(result)};
}

}  // namespace bio::occt
