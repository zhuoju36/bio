#include "shapes.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <string>
#include <utility>
#include <vector>

#include "json_writer.h"
#include "metrics.h"

namespace gf {
namespace {

constexpr double kPi = 3.14159265358979323846;
constexpr double kRefTolerance = 1e-9;
constexpr double kNaN = std::numeric_limits<double>::quiet_NaN();

/* ───────────────────────── JSON 小工具 ───────────────────────── */

std::string PointJson(const ON_3dPoint& point) {
  char buffer[96];
  std::snprintf(buffer, sizeof(buffer), "[%.17g,%.17g,%.17g]", point.x, point.y,
                point.z);
  return std::string(buffer);
}

std::string VectorJson(const ON_3dVector& vector) {
  char buffer[96];
  std::snprintf(buffer, sizeof(buffer), "[%.17g,%.17g,%.17g]", vector.x, vector.y,
                vector.z);
  return std::string(buffer);
}

std::string N(double value) {
  char buffer[48];
  std::snprintf(buffer, sizeof(buffer), "%.17g", value);
  return std::string(buffer);
}

/// 组装一条记录的 "params" 对象（随机尺寸参数，便于报告/复现时人读）。
std::string Params(std::initializer_list<std::pair<const char*, std::string>> items) {
  std::string out = "{";
  bool first = true;
  for (const auto& item : items) {
    if (!first) out += ',';
    first = false;
    out += '"';
    out += item.first;
    out += "\":";
    out += item.second;
  }
  out += '}';
  return out;
}

/* ───────────────────── 几何 → geom-core JSON ───────────────────── */

std::string NurbsCurveJson(const ON_NurbsCurve& nurbs) {
  JsonWriter writer;
  writer.BeginObject();
  writer.Key("kind");
  writer.String("nurbs");
  writer.Key("degree");
  writer.Number(nurbs.Order() - 1);
  writer.Key("knots");
  writer.BeginArray();
  // geom-core 要"完整"结点向量（n+p+2 个）；OpenNURBS 内部省略了首尾各一个
  // superfluous 结点，用 SuperfluousKnot() 补回来。
  writer.Number(nurbs.SuperfluousKnot(0));
  for (int index = 0; index < nurbs.KnotCount(); ++index) {
    writer.Number(nurbs.Knot(index));
  }
  writer.Number(nurbs.SuperfluousKnot(1));
  writer.EndArray();
  writer.Key("controlPoints");
  writer.BeginArray();
  for (int index = 0; index < nurbs.CVCount(); ++index) {
    ON_3dPoint point;
    nurbs.GetCV(index, point);
    writer.Raw(PointJson(point));
  }
  writer.EndArray();
  const bool rational = nurbs.IsRational();
  if (rational) {
    writer.Key("weights");
    writer.BeginArray();
    for (int index = 0; index < nurbs.CVCount(); ++index) {
      writer.Number(nurbs.Weight(index));
    }
    writer.EndArray();
  }
  writer.Key("rational");
  writer.Bool(rational);
  writer.Key("closed");
  writer.Bool(nurbs.IsClosed());
  writer.EndObject();
  return writer.Take();
}

/// 任意 ON_Curve → geom-core Curve JSON（line/arc/polyline/nurbs）。
std::string CurveJson(const ON_Curve& curve) {
  if (const ON_LineCurve* line = ON_LineCurve::Cast(&curve)) {
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("line");
    writer.Key("start");
    writer.Raw(PointJson(line->m_line.from));
    writer.Key("end");
    writer.Raw(PointJson(line->m_line.to));
    writer.EndObject();
    return writer.Take();
  }
  if (const ON_PolylineCurve* polyline = ON_PolylineCurve::Cast(&curve)) {
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("polyline");
    writer.Key("points");
    writer.BeginArray();
    for (int index = 0; index < polyline->m_pline.Count(); ++index) {
      writer.Raw(PointJson(polyline->m_pline[index]));
    }
    writer.EndArray();
    writer.Key("closed");
    writer.Bool(polyline->IsClosed());
    writer.EndObject();
    return writer.Take();
  }
  if (const ON_ArcCurve* arc = ON_ArcCurve::Cast(&curve)) {
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("arc");
    writer.Key("center");
    writer.Raw(PointJson(arc->m_arc.plane.origin));
    writer.Key("radius");
    writer.Number(arc->m_arc.radius);
    writer.Key("normal");
    writer.Raw(VectorJson(arc->m_arc.plane.zaxis));
    writer.Key("xAxis");
    writer.Raw(VectorJson(arc->m_arc.plane.xaxis));
    writer.Key("startAngle");
    writer.Number(0.0);  // ON_Arc 的参数化从平面 x 轴（角度 0）起
    writer.Key("endAngle");
    writer.Number(arc->m_arc.AngleRadians());
    writer.EndObject();
    return writer.Take();
  }
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(&curve)) {
    return NurbsCurveJson(*nurbs);
  }
  // 其它曲线（PolyCurve 等）转精确 NURBS；转不出来时由调用方记录失败。
  ON_NurbsCurve form;
  if (curve.GetNurbForm(form) >= 1) return NurbsCurveJson(form);
  return std::string();
}

std::string NurbsSurfaceJson(const ON_NurbsSurface& nurbs) {
  JsonWriter writer;
  writer.BeginObject();
  writer.Key("kind");
  writer.String("nurbs");
  writer.Key("degreeU");
  writer.Number(nurbs.Order(0) - 1);
  writer.Key("degreeV");
  writer.Number(nurbs.Order(1) - 1);
  writer.Key("knotsU");
  writer.BeginArray();
  writer.Number(nurbs.SuperfluousKnot(0, 0));
  for (int index = 0; index < nurbs.KnotCount(0); ++index) {
    writer.Number(nurbs.Knot(0, index));
  }
  writer.Number(nurbs.SuperfluousKnot(0, 1));
  writer.EndArray();
  writer.Key("knotsV");
  writer.BeginArray();
  writer.Number(nurbs.SuperfluousKnot(1, 0));
  for (int index = 0; index < nurbs.KnotCount(1); ++index) {
    writer.Number(nurbs.Knot(1, index));
  }
  writer.Number(nurbs.SuperfluousKnot(1, 1));
  writer.EndArray();
  writer.Key("controlPoints");
  writer.BeginArray();
  for (int i = 0; i < nurbs.CVCount(0); ++i) {
    writer.BeginArray();
    for (int j = 0; j < nurbs.CVCount(1); ++j) {
      ON_3dPoint point;
      nurbs.GetCV(i, j, point);
      writer.Raw(PointJson(point));
    }
    writer.EndArray();
  }
  writer.EndArray();
  const bool rational = nurbs.IsRational();
  if (rational) {
    writer.Key("weights");
    writer.BeginArray();
    for (int i = 0; i < nurbs.CVCount(0); ++i) {
      writer.BeginArray();
      for (int j = 0; j < nurbs.CVCount(1); ++j) {
        writer.Number(nurbs.Weight(i, j));
      }
      writer.EndArray();
    }
    writer.EndArray();
  }
  writer.Key("rational");
  writer.Bool(rational);
  writer.EndObject();
  return writer.Take();
}

/// 任意 ON_Surface → geom-core Surface JSON（plane/nurbs/revolution/extrusion）。
std::string SurfaceJson(const ON_Surface& surface) {
  if (const ON_PlaneSurface* plane = ON_PlaneSurface::Cast(&surface)) {
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("plane");
    writer.Key("origin");
    writer.Raw(PointJson(plane->m_plane.origin));
    writer.Key("normal");
    writer.Raw(VectorJson(plane->m_plane.zaxis));
    writer.Key("xAxis");
    writer.Raw(VectorJson(plane->m_plane.xaxis));
    writer.EndObject();
    return writer.Take();
  }
  if (const ON_NurbsSurface* nurbs = ON_NurbsSurface::Cast(&surface)) {
    return NurbsSurfaceJson(*nurbs);
  }
  if (const ON_RevSurface* revolution = ON_RevSurface::Cast(&surface)) {
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("revolution");
    writer.Key("curve");
    writer.Raw(CurveJson(*revolution->m_curve));
    writer.Key("axisOrigin");
    writer.Raw(PointJson(revolution->m_axis.from));
    writer.Key("axisDirection");
    writer.Raw(VectorJson(revolution->m_axis.Direction()));
    writer.EndObject();
    return writer.Take();
  }
  if (const ON_Extrusion* extrusion = ON_Extrusion::Cast(&surface)) {
    ON_Curve* profile = extrusion->Profile3d(0, 0.0);
    if (profile == nullptr) return std::string();
    JsonWriter writer;
    writer.BeginObject();
    writer.Key("kind");
    writer.String("extrusion");
    writer.Key("profile");
    writer.Raw(CurveJson(*profile));
    writer.Key("vector");
    writer.Raw(VectorJson(extrusion->PathEnd() - extrusion->PathStart()));
    writer.EndObject();
    delete profile;
    return writer.Take();
  }
  ON_NurbsSurface form;
  if (surface.GetNurbForm(form) >= 1) return NurbsSurfaceJson(form);
  return std::string();
}

/* ───────────────────────── 形状工具 ───────────────────────── */

ON_3dVector RandomUnitVector(Rng& rng) {
  const double z = rng.Range(-1.0, 1.0);
  const double angle = rng.Range(0.0, 2.0 * kPi);
  const double radius = std::sqrt(std::max(0.0, 1.0 - z * z));
  return ON_3dVector(radius * std::cos(angle), radius * std::sin(angle), z);
}

/// 随机平面：原点随机、法向随机、x 轴取与法向正交的单位向量。
ON_Plane RandomPlane(Rng& rng, const ON_3dPoint& origin) {
  const ON_3dVector normal = RandomUnitVector(rng);
  ON_3dVector helper = std::abs(normal.z) < 0.9 ? ON_3dVector(0, 0, 1)
                                                : ON_3dVector(1, 0, 0);
  ON_3dVector xaxis = helper - normal * (helper * normal);
  xaxis.Unitize();
  ON_Plane plane;
  plane.CreateFromNormal(origin, normal);
  plane.xaxis = xaxis;
  plane.yaxis = ON_3dVector::CrossProduct(normal, xaxis);
  plane.zaxis = normal;
  return plane;
}

void FixUnsetTolerances(ON_Brep& brep, double tolerance) {
  for (int index = 0; index < brep.m_V.Count(); ++index) {
    if (!(brep.m_V[index].m_tolerance >= 0.0)) {
      brep.m_V[index].m_tolerance = tolerance;
    }
  }
  for (int index = 0; index < brep.m_E.Count(); ++index) {
    if (!(brep.m_E[index].m_tolerance >= 0.0)) {
      brep.m_E[index].m_tolerance = tolerance;
    }
  }
  for (int index = 0; index < brep.m_T.Count(); ++index) {
    if (!(brep.m_T[index].m_tolerance[0] >= 0.0)) {
      brep.m_T[index].m_tolerance[0] = tolerance;
    }
    if (!(brep.m_T[index].m_tolerance[1] >= 0.0)) {
      brep.m_T[index].m_tolerance[1] = tolerance;
    }
  }
}

int NakedEdgeCount(const ON_Brep& brep) {
  int naked = 0;
  if (brep.m_E.Count() == 0) return 0;
  std::vector<int> uses(static_cast<size_t>(brep.m_E.Count()), 0);
  for (int index = 0; index < brep.m_T.Count(); ++index) {
    const int edge = brep.m_T[index].m_ei;
    if (edge >= 0 && edge < static_cast<int>(uses.size())) ++uses[edge];
  }
  for (size_t index = 0; index < uses.size(); ++index) {
    if (uses[index] != 2) ++naked;
  }
  return naked;
}

ON_PolylineCurve MakePolyline(const std::vector<ON_3dPoint>& points,
                              bool closed) {
  ON_3dPointArray array;
  for (const ON_3dPoint& point : points) array.Append(point);
  if (closed && array.Count() > 0 && array[0] != array[array.Count() - 1]) {
    array.Append(array[0]);
  }
  return ON_PolylineCurve(array);
}

/* ───────────────────── expected 条目 JSON ───────────────────── */

struct CurveRecord {
  ON_Curve* curve = nullptr;
  std::string kind;
  bool closed = false;
  bool rational = false;
  double analytic = kNaN;
  std::string params;
};

struct SurfaceRecord {
  ON_Surface* surface = nullptr;  // 未裁剪
  ON_Brep* trimmed = nullptr;     // 单面 B-Rep（裁剪）
  std::string kind;
  double analytic = kNaN;
  std::string params;

  // 参考积分范围（OpenNURBS 曲面的参数域）。
  ON_Interval ref_u = ON_Interval(0.0, 1.0);
  ON_Interval ref_v = ON_Interval(0.0, 1.0);

  // 是否要在 JSON 里写 uRange/vRange（geom-core 参数化口径）。
  // 平面/拉伸曲面的参数域无界或与 geom-core 口径不同，必须显式给；
  // 旋转曲面/NURBS 用自然参数域，不写。
  bool has_metadata_ranges = false;
  ON_Interval u_range = ON_Interval(0.0, 1.0);
  ON_Interval v_range = ON_Interval(0.0, 1.0);
};

struct BrepRecord {
  ON_Brep* brep = nullptr;
  std::string kind;
  double area_analytic = kNaN;
  double volume_analytic = kNaN;
  std::string params;
};

class DatasetBuilder {
 public:
  DatasetBuilder(Rng& rng, Dataset& dataset) : rng_(rng), dataset_(dataset) {}

  bool AddCurve(CurveRecord record, std::string& error);
  bool AddSurface(SurfaceRecord record, std::string& error);
  bool AddTrimmedSurface(SurfaceRecord record, std::string& error);
  bool AddBrep(BrepRecord record, std::string& error);

  int NextId() { return next_id_++; }

 private:
  Rng& rng_;
  Dataset& dataset_;
  int next_id_ = 1;
};

bool DatasetBuilder::AddCurve(CurveRecord record, std::string& error) {
  if (record.curve == nullptr) {
    error = "生成了空曲线";
    return false;
  }
  std::string geometry = CurveJson(*record.curve);
  if (geometry.empty()) {
    error = "曲线无法转成 geom-core 几何 JSON（" + record.kind + "）";
    delete record.curve;
    return false;
  }
  const Integral length = CurveLength(*record.curve, kRefTolerance);
  if (!std::isfinite(length.value)) {
    error = "曲线弧长积分失败（" + record.kind + "）";
    delete record.curve;
    return false;
  }
  const std::string uuid = DeterministicUuid(NextId());
  const std::string name = "curve " + record.kind + " " + uuid.substr(26);

  JsonWriter writer;
  writer.BeginObject();
  writer.Key("id");
  writer.String(uuid);
  writer.Key("kind");
  writer.String(record.kind);
  writer.Key("closed");
  writer.Bool(record.closed);
  writer.Key("rational");
  writer.Bool(record.rational);
  if (!record.params.empty()) {
    writer.Key("params");
    writer.Raw(record.params);
  }
  writer.Key("length");
  writer.Number(length.value);
  if (std::isfinite(record.analytic)) {
    const double denominator = std::max(1.0, std::abs(record.analytic));
    const double relative = std::abs(length.value - record.analytic) / denominator;
    dataset_.curve_analytic_max_rel =
        std::max(dataset_.curve_analytic_max_rel, relative);
    ++dataset_.curve_analytic_checked;
    writer.Key("lengthAnalytic");
    writer.Number(record.analytic);
  }
  writer.Key("curve");
  writer.Raw(geometry);
  writer.EndObject();
  if (!dataset_.curves_json.empty()) dataset_.curves_json += ",";
  dataset_.curves_json += writer.Take();

  dataset_.curve_objects.push_back(ModelObject{record.curve, name, uuid});
  ++dataset_.curve_count;
  return true;
}

bool DatasetBuilder::AddSurface(SurfaceRecord record, std::string& error) {
  if (record.surface == nullptr) {
    error = "生成了空曲面";
    return false;
  }
  std::string geometry = SurfaceJson(*record.surface);
  if (geometry.empty()) {
    error = "曲面无法转成 geom-core 几何 JSON（" + record.kind + "）";
    delete record.surface;
    return false;
  }
  const Integral area = SurfaceArea(*record.surface, record.ref_u, record.ref_v,
                                    kRefTolerance);
  if (!std::isfinite(area.value)) {
    error = "曲面面积积分失败（" + record.kind + "）";
    delete record.surface;
    return false;
  }
  const std::string uuid = DeterministicUuid(NextId());
  const std::string name = "surface " + record.kind + " " + uuid.substr(26);

  JsonWriter writer;
  writer.BeginObject();
  writer.Key("id");
  writer.String(uuid);
  writer.Key("kind");
  writer.String(record.kind);
  writer.Key("trimmed");
  writer.Bool(false);
  if (!record.params.empty()) {
    writer.Key("params");
    writer.Raw(record.params);
  }
  writer.Key("area");
  writer.Number(area.value);
  if (std::isfinite(record.analytic)) {
    const double denominator = std::max(1.0, std::abs(record.analytic));
    const double relative = std::abs(area.value - record.analytic) / denominator;
    if (relative > 1e-6) {
      std::fprintf(stderr, "surface-check %s numeric=%.17g analytic=%.17g rel=%.3e u=[%g,%g] v=[%g,%g]\n",
                   record.kind.c_str(), area.value, record.analytic, relative,
                   record.ref_u[0], record.ref_u[1], record.ref_v[0], record.ref_v[1]);
    }
    dataset_.surface_analytic_max_rel =
        std::max(dataset_.surface_analytic_max_rel, relative);
    ++dataset_.surface_analytic_checked;
    writer.Key("areaAnalytic");
    writer.Number(record.analytic);
  }
  if (record.has_metadata_ranges) {
    writer.Key("uRange");
    writer.BeginArray();
    writer.Number(record.u_range[0]);
    writer.Number(record.u_range[1]);
    writer.EndArray();
    writer.Key("vRange");
    writer.BeginArray();
    writer.Number(record.v_range[0]);
    writer.Number(record.v_range[1]);
    writer.EndArray();
  }
  writer.Key("surface");
  writer.Raw(geometry);
  writer.EndObject();
  if (!dataset_.surfaces_json.empty()) dataset_.surfaces_json += ",";
  dataset_.surfaces_json += writer.Take();

  dataset_.surface_objects.push_back(
      ModelObject{record.surface, name, uuid});
  ++dataset_.surface_count;
  return true;
}

bool DatasetBuilder::AddTrimmedSurface(SurfaceRecord record, std::string& error) {
  if (record.trimmed == nullptr) {
    error = "生成了空裁剪 B-Rep";
    return false;
  }
  FixUnsetTolerances(*record.trimmed, 1e-9);
  const int naked = NakedEdgeCount(*record.trimmed);
  const bool closed = naked == 0;
  const std::string uuid = DeterministicUuid(NextId());
  const std::string name = "trimmed-surface " + record.kind + " " +
                           uuid.substr(26);

  JsonWriter writer;
  writer.BeginObject();
  writer.Key("id");
  writer.String(uuid);
  writer.Key("kind");
  writer.String(record.kind);
  writer.Key("trimmed");
  writer.Bool(true);
  writer.Key("area");
  writer.Number(record.analytic);
  writer.Key("faceCount");
  writer.Number(record.trimmed->m_F.Count());
  writer.Key("valid");
  writer.Bool(record.trimmed->IsValid());
  writer.Key("closed");
  writer.Bool(closed);
  if (!record.params.empty()) {
    writer.Key("params");
    writer.Raw(record.params);
  }
  writer.EndObject();
  if (!dataset_.surfaces_json.empty()) dataset_.surfaces_json += ",";
  dataset_.surfaces_json += writer.Take();

  dataset_.surface_objects.push_back(
      ModelObject{record.trimmed, name, uuid});
  ++dataset_.surface_count;
  ++dataset_.trimmed_surface_count;
  return true;
}

bool DatasetBuilder::AddBrep(BrepRecord record, std::string& error) {
  if (record.brep == nullptr) {
    error = "生成了空 B-Rep（" + record.kind + "）";
    return false;
  }
  FixUnsetTolerances(*record.brep, 1e-9);
  const bool valid = record.brep->IsValid();
  const bool solid = record.brep->IsSolid();
  const int naked = NakedEdgeCount(*record.brep);
  const bool closed = naked == 0;
  const int face_count = static_cast<int>(record.brep->m_F.Count());

  double area = record.area_analytic;
  double volume = record.volume_analytic;
  bool numeric_reference = false;
  if (!std::isfinite(area) || !std::isfinite(volume)) {
    // 没有解析值的实体：6 张无裁剪面的四边形球，用散度定理 + 面积积分。
    const Integral numeric_area = UntrimmedFaceAreaSum(*record.brep, kRefTolerance);
    const Integral numeric_volume = StarShapedBrepVolume(*record.brep, kRefTolerance);
    if (!std::isfinite(numeric_area.value) || !std::isfinite(numeric_volume.value)) {
      error = "B-Rep 数值参考积分失败（" + record.kind + "）";
      delete record.brep;
      return false;
    }
    area = numeric_area.value;
    volume = numeric_volume.value;
    numeric_reference = true;
  }

  const std::string uuid = DeterministicUuid(NextId());
  const std::string name = "brep " + record.kind + " " + uuid.substr(26);

  JsonWriter writer;
  writer.BeginObject();
  writer.Key("id");
  writer.String(uuid);
  writer.Key("kind");
  writer.String(record.kind);
  writer.Key("valid");
  writer.Bool(valid);
  writer.Key("closed");
  writer.Bool(closed);
  writer.Key("solid");
  writer.Bool(solid);
  writer.Key("faceCount");
  writer.Number(face_count);
  writer.Key("area");
  writer.Number(area);
  writer.Key("volume");
  writer.Number(volume);
  if (!numeric_reference) {
    writer.Key("areaAnalytic");
    writer.Number(record.area_analytic);
    writer.Key("volumeAnalytic");
    writer.Number(record.volume_analytic);
  }
  writer.Key("referenceKind");
  writer.String(numeric_reference ? "quadrature" : "analytic");
  if (!record.params.empty()) {
    writer.Key("params");
    writer.Raw(record.params);
  }
  writer.EndObject();
  if (!dataset_.breps_json.empty()) dataset_.breps_json += ",";
  dataset_.breps_json += writer.Take();

  dataset_.brep_objects.push_back(ModelObject{record.brep, name, uuid});
  ++dataset_.brep_count;
  if (!valid) {
    ++dataset_.generation_failures;
    dataset_.warnings.push_back("B-Rep " + record.kind + " 未通过 IsValid()");
  }
  return true;
}

/* ───────────────────────── 曲线生成 ───────────────────────── */

CurveRecord MakeLineCurve(Rng& rng) {
  ON_3dPoint start;
  ON_3dPoint end;
  do {
    start = ON_3dPoint(rng.Range(-10.0, 10.0), rng.Range(-10.0, 10.0),
                       rng.Range(-10.0, 10.0));
    end = ON_3dPoint(rng.Range(-10.0, 10.0), rng.Range(-10.0, 10.0),
                     rng.Range(-10.0, 10.0));
  } while (start.DistanceTo(end) < 0.5);
  CurveRecord record;
  record.curve = new ON_LineCurve(start, end);
  record.kind = "line";
  record.analytic = start.DistanceTo(end);
  record.params = Params({{"length", N(record.analytic)}});
  return record;
}

CurveRecord MakePolylineCurve(Rng& rng) {
  const int count = rng.Int(3, 12);
  std::vector<ON_3dPoint> points;
  points.reserve(static_cast<size_t>(count));
  for (int index = 0; index < count; ++index) {
    points.push_back(ON_3dPoint(rng.Range(-10.0, 10.0), rng.Range(-10.0, 10.0),
                                rng.Range(-10.0, 10.0)));
  }
  const bool closed = rng.Coin(0.5);
  double length = 0.0;
  for (size_t index = 1; index < points.size(); ++index) {
    length += points[index - 1].DistanceTo(points[index]);
  }
  if (closed) length += points.back().DistanceTo(points.front());
  CurveRecord record;
  record.curve = new ON_PolylineCurve(MakePolyline(points, closed));
  record.kind = "polyline";
  record.closed = closed;
  record.analytic = length;
  record.params = Params(
      {{"pointCount", std::to_string(count)}, {"closed", closed ? "true" : "false"}});
  return record;
}

CurveRecord MakeArcCurve(Rng& rng, bool full_circle) {
  const ON_3dPoint center(rng.Range(-8.0, 8.0), rng.Range(-8.0, 8.0),
                          rng.Range(-8.0, 8.0));
  const ON_Plane plane = RandomPlane(rng, center);
  const double radius = rng.Range(0.3, 8.0);
  const double sweep = full_circle ? 2.0 * kPi : rng.Range(0.3, 1.9 * kPi);
  ON_ArcCurve* curve = nullptr;
  if (full_circle) {
    curve = new ON_ArcCurve(ON_Circle(plane, radius));
  } else {
    const double start = rng.Range(0.0, 2.0 * kPi);
    curve = new ON_ArcCurve(ON_Arc(plane, center, radius, sweep));
    // ON_Arc(plane, center, radius, angle) 从 0 开始；需要随机起始角时旋转平面。
    if (start > 0.0) {
      ON_Plane rotated = plane;
      rotated.Rotate(start, plane.zaxis);
      ON_Arc arc(rotated, center, radius, sweep);
      delete curve;
      curve = new ON_ArcCurve(arc);
    }
  }
  CurveRecord record;
  record.curve = curve;
  record.kind = full_circle ? "circle" : "arc";
  record.closed = full_circle;
  record.analytic = radius * sweep;
  record.params =
      Params({{"radius", N(radius)}, {"sweep", N(sweep)}});
  return record;
}

CurveRecord MakeEllipseCurve(Rng& rng) {
  const ON_3dPoint center(rng.Range(-8.0, 8.0), rng.Range(-8.0, 8.0),
                          rng.Range(-8.0, 8.0));
  const ON_Plane plane = RandomPlane(rng, center);
  double major = rng.Range(0.5, 8.0);
  double minor = rng.Range(0.15, 0.95) * major;
  if (minor > major) std::swap(major, minor);
  ON_Ellipse ellipse(plane, major, minor);
  ON_NurbsCurve form;
  CurveRecord record;
  if (ellipse.GetNurbForm(form) < 1) return record;  // curve=nullptr → 失败
  record.curve = new ON_NurbsCurve(form);
  record.kind = "ellipse";
  record.closed = true;
  record.rational = form.IsRational();
  record.params = Params({{"majorRadius", N(major)}, {"minorRadius", N(minor)}});
  // 椭圆周长没有初等闭式；只给数值参考。
  return record;
}

CurveRecord MakeNurbsCurve(Rng& rng) {
  const int degree = rng.Int(2, 4);
  const int control_count = degree + 1 + rng.Int(0, 7);
  const bool rational = rng.Coin(0.5);
  const bool closed = rng.Coin(0.35);
  ON_NurbsCurve* curve = new ON_NurbsCurve(3, rational, degree + 1, control_count);

  // 结点：clamped + 随机内部结点。注意 OpenNURBS 内部结点数组比标准完整
  // 结点向量少首尾各一个 superfluous 结点（KnotCount = order + cv - 2），
  // 所以首尾各只有 order-1 = degree 个重结点。
  const int order = degree + 1;
  const int knot_count = curve->KnotCount();
  const int interior_count = control_count - order;
  std::vector<double> interior;
  for (int index = 0; index < interior_count; ++index) {
    interior.push_back(rng.Range(0.05, 0.95));
  }
  std::sort(interior.begin(), interior.end());
  for (int index = 0; index < knot_count; ++index) {
    double value = 0.0;
    if (index < order - 1) {
      value = 0.0;
    } else if (index >= knot_count - (order - 1)) {
      value = 1.0;
    } else {
      value = interior[static_cast<size_t>(index - (order - 1))];
    }
    curve->SetKnot(index, value);
  }

  std::vector<ON_3dPoint> points;
  points.reserve(static_cast<size_t>(control_count));
  for (int index = 0; index < control_count; ++index) {
    points.push_back(ON_3dPoint(rng.Range(-8.0, 8.0), rng.Range(-8.0, 8.0),
                                rng.Range(-8.0, 8.0)));
  }
  if (closed) points.back() = points.front();
  for (int index = 0; index < control_count; ++index) {
    curve->SetCV(index, points[index]);
    if (rational) curve->SetWeight(index, rng.Range(0.3, 3.0));
  }

  CurveRecord record;
  record.curve = curve;
  record.kind = "nurbs";
  record.closed = closed;
  record.rational = rational;
  record.params = Params({{"degree", std::to_string(degree)},
                          {"controlCount", std::to_string(control_count)},
                          {"rational", rational ? "true" : "false"},
                          {"closed", closed ? "true" : "false"}});
  return record;
}

bool BuildCurves(Rng& rng, int count, DatasetBuilder& builder, Dataset& dataset,
                 std::string& error) {
  const char* kinds[6] = {"line", "polyline", "arc", "circle", "ellipse",
                          "nurbs"};
  for (int index = 0; index < count; ++index) {
    const std::string kind = kinds[index % 6];
    CurveRecord record;
    if (kind == "line") record = MakeLineCurve(rng);
    else if (kind == "polyline") record = MakePolylineCurve(rng);
    else if (kind == "arc") record = MakeArcCurve(rng, false);
    else if (kind == "circle") record = MakeArcCurve(rng, true);
    else if (kind == "ellipse") record = MakeEllipseCurve(rng);
    else record = MakeNurbsCurve(rng);
    if (!builder.AddCurve(std::move(record), error)) return false;
  }
  if (dataset.curve_count < 200) {
    error = "曲线数量少于 200";
    return false;
  }
  return true;
}

/* ───────────────────────── 曲面生成 ───────────────────────── */

SurfaceRecord MakePlaneSurface(Rng& rng) {
  const ON_3dPoint origin(rng.Range(-10.0, 10.0), rng.Range(-10.0, 10.0),
                          rng.Range(-10.0, 10.0));
  const ON_Plane plane = RandomPlane(rng, origin);
  const double width = rng.Range(0.5, 12.0);
  const double height = rng.Range(0.5, 12.0);
  ON_PlaneSurface* surface = new ON_PlaneSurface(plane);
  // extents 是几何矩形，domain 是求值参数域；bSynchDomain=true 让两者一致，
  // 这样 P(u,v) = origin + xaxis*u + yaxis*v（|S_u×S_v| = 1），与 geom-core
  // 平面口径（单位轴 + 显式 uRange/vRange）一致。
  surface->SetExtents(0, ON_Interval(0.0, width), true);
  surface->SetExtents(1, ON_Interval(0.0, height), true);
  SurfaceRecord record;
  record.surface = surface;
  record.kind = "plane";
  record.analytic = width * height;
  record.params = Params({{"width", N(width)}, {"height", N(height)}});
  record.ref_u = ON_Interval(0.0, width);
  record.ref_v = ON_Interval(0.0, height);
  record.has_metadata_ranges = true;
  record.u_range = record.ref_u;
  record.v_range = record.ref_v;
  return record;
}

SurfaceRecord MakeExtrusionSurface(Rng& rng) {
  const double width = rng.Range(0.5, 10.0);
  const double height = rng.Range(0.5, 12.0);
  ON_Extrusion extrusion;
  extrusion.SetPathAndUp(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, height),
                         ON_3dVector(0, 1, 0));
  ON_LineCurve* profile = new ON_LineCurve(ON_3dPoint(-width * 0.5, 0, 0),
                                          ON_3dPoint(width * 0.5, 0, 0));
  if (!extrusion.SetOuterProfile(profile, false)) {
    delete profile;
    return SurfaceRecord{};
  }
  SurfaceRecord record;
  record.surface = new ON_Extrusion(extrusion);
  record.kind = "extrusion";
  record.analytic = width * height;
  record.params = Params({{"width", N(width)}, {"height", N(height)}});
  // ON_Extrusion 的 u=轮廓参数域（直线是 [0,宽度]）、v=路径参数域 [0,高度]；
  // geom-core 的 extrusion 是 u=平移比例 [0,1]、v=轮廓参数域（直线 [0,1]）。
  record.ref_u = record.surface->Domain(0);
  record.ref_v = record.surface->Domain(1);
  record.has_metadata_ranges = true;
  record.u_range = ON_Interval(0.0, 1.0);
  record.v_range = ON_Interval(0.0, 1.0);
  return record;
}

SurfaceRecord MakeRevolutionSurface(Rng& rng) {
  const double radius = rng.Range(0.5, 8.0);
  const double height = rng.Range(0.5, 10.0);
  ON_RevSurface* revolution = new ON_RevSurface();
  revolution->m_curve =
      new ON_LineCurve(ON_3dPoint(radius, 0, 0), ON_3dPoint(radius, 0, height));
  revolution->m_axis = ON_Line(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, 1));
  revolution->SetAngleRadians(0.0, 2.0 * kPi);
  revolution->m_t = ON_Interval(0.0, 2.0 * kPi);
  SurfaceRecord record;
  record.surface = revolution;
  record.kind = "revolution";
  // 圆柱侧面解析面积 2πRh；曲面参数化是 (u=角度, v=母线参数)。
  record.analytic = 2.0 * kPi * radius * height;
  record.params = Params({{"radius", N(radius)}, {"height", N(height)}});
  record.ref_u = revolution->Domain(0);
  record.ref_v = revolution->Domain(1);
  return record;
}

SurfaceRecord MakeNurbsSurface(Rng& rng) {
  const int degree_u = rng.Int(2, 3);
  const int degree_v = rng.Int(2, 3);
  const int count_u = degree_u + 1 + rng.Int(0, 3);
  const int count_v = degree_v + 1 + rng.Int(0, 3);
  const bool rational = rng.Coin(0.5);
  ON_NurbsSurface* surface =
      new ON_NurbsSurface(3, rational, degree_u + 1, degree_v + 1, count_u,
                          count_v);

  auto make_knots = [&rng](ON_NurbsSurface& surface, int dir, int degree,
                           int count) {
    const int order = degree + 1;
    const int knot_count = surface.KnotCount(dir);
    const int interior_count = count - order;
    std::vector<double> interior;
    for (int index = 0; index < interior_count; ++index) {
      interior.push_back(rng.Range(0.08, 0.92));
    }
    std::sort(interior.begin(), interior.end());
    for (int index = 0; index < knot_count; ++index) {
      double value = 0.0;
      if (index < order - 1) {
        value = 0.0;
      } else if (index >= knot_count - (order - 1)) {
        value = 1.0;
      } else {
        value = interior[static_cast<size_t>(index - (order - 1))];
      }
      surface.SetKnot(dir, index, value);
    }
  };
  make_knots(*surface, 0, degree_u, count_u);
  make_knots(*surface, 1, degree_v, count_v);
  const double base = rng.Range(0.5, 9.0);
  for (int i = 0; i < count_u; ++i) {
    for (int j = 0; j < count_v; ++j) {
      const double u = static_cast<double>(i) / std::max(1, count_u - 1);
      const double v = static_cast<double>(j) / std::max(1, count_v - 1);
      const ON_3dPoint point(
          base * u, base * v,
          base * 0.35 * std::sin(kPi * u) * std::cos(kPi * v) +
              rng.Range(-0.3, 0.3));
      surface->SetCV(i, j, point);
      if (rational) surface->SetWeight(i, j, rng.Range(0.4, 2.5));
    }
  }
  SurfaceRecord record;
  record.surface = surface;
  record.kind = "nurbs";
  record.ref_u = surface->Domain(0);
  record.ref_v = surface->Domain(1);
  record.params = Params({{"degreeU", std::to_string(degree_u)},
                          {"degreeV", std::to_string(degree_v)},
                          {"controlU", std::to_string(count_u)},
                          {"controlV", std::to_string(count_v)},
                          {"rational", rational ? "true" : "false"}});
  return record;
}

SurfaceRecord MakeTrimmedPlane(Rng& rng, bool rectangular_hole) {
  const double width = rng.Range(2.0, 12.0);
  const double height = rng.Range(2.0, 12.0);
  const ON_Plane plane(ON_3dPoint(0, 0, 0), ON_3dVector(1, 0, 0),
                       ON_3dVector(0, 1, 0));
  ON_PolylineCurve outer;
  outer.m_pline.Append(ON_3dPoint(0, 0, 0));
  outer.m_pline.Append(ON_3dPoint(width, 0, 0));
  outer.m_pline.Append(ON_3dPoint(width, height, 0));
  outer.m_pline.Append(ON_3dPoint(0, height, 0));
  outer.m_pline.Append(ON_3dPoint(0, 0, 0));
  for (int index = 0; index < 5; ++index) {
    outer.m_t.Append(static_cast<double>(index));
  }
  ON_Brep* brep = ON_BrepTrimmedPlane(plane, outer);
  if (brep == nullptr) return SurfaceRecord{};

  double hole_area = 0.0;
  ON_SimpleArray<ON_Curve*> hole;
  if (rectangular_hole) {
    const double hole_width = rng.Range(0.2, 0.5) * width;
    const double hole_height = rng.Range(0.2, 0.5) * height;
    const double x0 = rng.Range(0.1, 0.9) * (width - hole_width);
    const double y0 = rng.Range(0.1, 0.9) * (height - hole_height);
    ON_PolylineCurve* boundary = new ON_PolylineCurve();
    boundary->m_pline.Append(ON_3dPoint(x0, y0, 0));
    boundary->m_pline.Append(ON_3dPoint(x0 + hole_width, y0, 0));
    boundary->m_pline.Append(ON_3dPoint(x0 + hole_width, y0 + hole_height, 0));
    boundary->m_pline.Append(ON_3dPoint(x0, y0 + hole_height, 0));
    boundary->m_pline.Append(ON_3dPoint(x0, y0, 0));
    for (int index = 0; index < 5; ++index) {
      boundary->m_t.Append(static_cast<double>(index));
    }
    hole.Append(boundary);
    hole_area = hole_width * hole_height;
  } else {
    const double radius = rng.Range(0.1, 0.35) * std::min(width, height);
    const ON_3dPoint center(rng.Range(radius * 1.5, width - radius * 1.5),
                            rng.Range(radius * 1.5, height - radius * 1.5), 0.0);
    hole.Append(new ON_ArcCurve(ON_Circle(plane, center, radius)));
    hole_area = kPi * radius * radius;
  }
  if (!brep->NewPlanarFaceLoop(0, ON_BrepLoop::inner, hole, true)) {
    delete brep;
    return SurfaceRecord{};
  }

  SurfaceRecord record;
  record.trimmed = brep;
  record.kind = rectangular_hole ? "trimmed-plane-rect-hole"
                                 : "trimmed-plane-circle-hole";
  record.analytic = width * height - hole_area;
  record.params = Params({{"width", N(width)},
                          {"height", N(height)},
                          {"holeArea", N(hole_area)}});
  return record;
}

SurfaceRecord MakeTrimmedRevolution(Rng& rng) {
  const double radius = rng.Range(1.0, 8.0);
  const double height = rng.Range(1.0, 10.0);
  ON_RevSurface* revolution = new ON_RevSurface();
  revolution->m_curve =
      new ON_LineCurve(ON_3dPoint(radius, 0, 0), ON_3dPoint(radius, 0, height));
  revolution->m_axis = ON_Line(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, 1));
  revolution->SetAngleRadians(0.0, 2.0 * kPi);
  revolution->m_t = ON_Interval(0.0, 2.0 * kPi);
  ON_Brep* brep = ON_BrepRevSurface(revolution, false, false);
  if (brep == nullptr) return SurfaceRecord{};
  SurfaceRecord record;
  record.trimmed = brep;
  record.kind = "trimmed-tube";
  record.analytic = 2.0 * kPi * radius * height;
  record.params = Params({{"radius", N(radius)}, {"height", N(height)}});
  return record;
}

bool BuildSurfaces(Rng& rng, const GenerateOptions& options,
                   DatasetBuilder& builder, Dataset& dataset,
                   std::string& error) {
  const int untrimmed = options.surfaces - options.trimmed_surfaces;
  if (untrimmed < 0) {
    error = "裁剪曲面数量超过曲面总数";
    return false;
  }
  for (int index = 0; index < untrimmed; ++index) {
    SurfaceRecord record;
    switch (index % 4) {
      case 0: record = MakePlaneSurface(rng); break;
      case 1: record = MakeExtrusionSurface(rng); break;
      case 2: record = MakeRevolutionSurface(rng); break;
      default: record = MakeNurbsSurface(rng); break;
    }
    if (!builder.AddSurface(std::move(record), error)) return false;
  }
  for (int index = 0; index < options.trimmed_surfaces; ++index) {
    SurfaceRecord record;
    switch (index % 3) {
      case 0: record = MakeTrimmedPlane(rng, false); break;
      case 1: record = MakeTrimmedPlane(rng, true); break;
      default: record = MakeTrimmedRevolution(rng); break;
    }
    if (!builder.AddTrimmedSurface(std::move(record), error)) return false;
  }
  if (dataset.surface_count < 100) {
    error = "曲面数量少于 100";
    return false;
  }
  return true;
}

/* ───────────────────────── B-Rep 生成 ───────────────────────── */

BrepRecord MakeBoxBrep(Rng& rng) {
  const double a = rng.Range(0.5, 10.0);
  const double b = rng.Range(0.5, 10.0);
  const double c = rng.Range(0.5, 10.0);
  const ON_3dPoint offset(rng.Range(-5.0, 5.0), rng.Range(-5.0, 5.0),
                          rng.Range(-5.0, 5.0));
  ON_3dPoint corners[8] = {
      offset,
      offset + ON_3dVector(a, 0, 0),
      offset + ON_3dVector(a, b, 0),
      offset + ON_3dVector(0, b, 0),
      offset + ON_3dVector(0, 0, c),
      offset + ON_3dVector(a, 0, c),
      offset + ON_3dVector(a, b, c),
      offset + ON_3dVector(0, b, c),
  };
  BrepRecord record;
  record.brep = ON_BrepBox(corners);
  record.kind = "box";
  record.area_analytic = 2.0 * (a * b + b * c + c * a);
  record.volume_analytic = a * b * c;
  record.params = Params({{"a", N(a)}, {"b", N(b)}, {"c", N(c)}});
  return record;
}

/// 正规 n 边形（逆时针）在 xy 平面，返回顶点与面积/周长。
struct PolygonProfile {
  std::vector<ON_3dPoint> points;
  double area = 0.0;
  double perimeter = 0.0;
};

PolygonProfile MakeRegularPolygon(Rng& rng, int sides, double radius,
                                  const ON_3dPoint& center) {
  PolygonProfile profile;
  const double start = rng.Range(0.0, 2.0 * kPi);
  for (int index = 0; index < sides; ++index) {
    const double angle = start + 2.0 * kPi * index / sides;
    profile.points.push_back(
        center + ON_3dVector(radius * std::cos(angle), radius * std::sin(angle), 0));
  }
  // 面积（鞋带公式）与周长（直接求边长和，不依赖曲线求值）。
  double twice_area = 0.0;
  for (size_t index = 0; index < profile.points.size(); ++index) {
    const ON_3dPoint& current = profile.points[index];
    const ON_3dPoint& next = profile.points[(index + 1) % profile.points.size()];
    twice_area += current.x * next.y - next.x * current.y;
    profile.perimeter += current.DistanceTo(next);
  }
  profile.area = std::abs(twice_area) * 0.5;
  return profile;
}

BrepRecord MakePrismBrep(Rng& rng) {
  const int sides = rng.Int(3, 8);
  const double radius = rng.Range(0.5, 6.0);
  const double height = rng.Range(0.5, 10.0);
  const ON_3dPoint center(rng.Range(-5.0, 5.0), rng.Range(-5.0, 5.0), 0.0);
  const PolygonProfile profile = MakeRegularPolygon(rng, sides, radius, center);

  ON_Extrusion extrusion;
  extrusion.SetPathAndUp(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, height),
                         ON_3dVector(0, 1, 0));
  std::vector<ON_3dPoint> points = profile.points;
  ON_3dPointArray array;
  for (const ON_3dPoint& point : points) array.Append(point);
  array.Append(points.front());  // 闭合
  ON_PolylineCurve* boundary = new ON_PolylineCurve(array);
  if (!extrusion.SetOuterProfile(boundary, true)) {
    delete boundary;
    return BrepRecord{};
  }
  BrepRecord record;
  record.brep = extrusion.BrepForm();
  record.kind = "prism";
  record.area_analytic = 2.0 * profile.area + profile.perimeter * height;
  record.volume_analytic = profile.area * height;
  record.params = Params({{"sides", std::to_string(sides)},
                          {"radius", N(radius)},
                          {"height", N(height)}});
  return record;
}

BrepRecord MakeWasherBrep(Rng& rng) {
  double inner = rng.Range(0.5, 5.0);
  double outer = inner + rng.Range(0.5, 5.0);
  const double height = rng.Range(0.5, 8.0);
  ON_RevSurface* revolution = new ON_RevSurface();
  ON_PolylineCurve* profile = new ON_PolylineCurve();
  profile->m_pline.Append(ON_3dPoint(inner, 0, 0));
  profile->m_pline.Append(ON_3dPoint(outer, 0, 0));
  profile->m_pline.Append(ON_3dPoint(outer, 0, height));
  profile->m_pline.Append(ON_3dPoint(inner, 0, height));
  profile->m_pline.Append(ON_3dPoint(inner, 0, 0));
  for (int index = 0; index < 5; ++index) {
    profile->m_t.Append(static_cast<double>(index));
  }
  revolution->m_curve = profile;
  revolution->m_axis = ON_Line(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, 1));
  revolution->SetAngleRadians(0.0, 2.0 * kPi);
  revolution->m_t = ON_Interval(0.0, 2.0 * kPi);
  BrepRecord record;
  record.brep = ON_BrepRevSurface(revolution, false, false);
  record.kind = "washer";
  record.area_analytic = 2.0 * kPi * (inner + outer) * height +
                         2.0 * kPi * (outer * outer - inner * inner);
  record.volume_analytic = kPi * (outer * outer - inner * inner) * height;
  record.params = Params({{"innerRadius", N(inner)},
                          {"outerRadius", N(outer)},
                          {"height", N(height)}});
  return record;
}

BrepRecord MakeNurbsPrismBrep(Rng& rng) {
  const double radius = rng.Range(1.0, 5.0);
  const double height = rng.Range(0.5, 8.0);
  const int control_count = rng.Int(8, 12);
  const int degree = rng.Int(2, 3);
  const double wobble = rng.Range(0.0, 0.2);
  const double phase = rng.Range(0.0, 2.0 * kPi);
  ON_NurbsCurve* profile =
      new ON_NurbsCurve(3, false, degree + 1, control_count);
  const int order = degree + 1;
  const int knot_count = profile->KnotCount();
  const int interior_count = control_count - order;
  for (int index = 0; index < knot_count; ++index) {
    double value = 0.0;
    if (index < order - 1) {
      value = 0.0;
    } else if (index >= knot_count - (order - 1)) {
      value = 1.0;
    } else {
      value = static_cast<double>(index - (order - 1) + 1) /
              static_cast<double>(interior_count + 1);
    }
    profile->SetKnot(index, value);
  }
  std::vector<ON_3dPoint> points;
  for (int index = 0; index < control_count; ++index) {
    const double angle = phase + 2.0 * kPi * index / (control_count - 1);
    const double local_radius =
        radius * (1.0 + wobble * std::sin(3.0 * angle + phase));
    points.push_back(ON_3dPoint(local_radius * std::cos(angle),
                                local_radius * std::sin(angle), 0.0));
  }
  points.back() = points.front();  // 闭合（C0 接缝）
  for (int index = 0; index < control_count; ++index) {
    profile->SetCV(index, points[index]);
  }
  if (!profile->IsClosed()) {
    std::fprintf(stderr, "nurbs-prism: profile IsClosed()=false\n");
    delete profile;
    return BrepRecord{};
  }

  const Integral profile_area = ClosedPlanarCurveArea(*profile, kRefTolerance);
  const Integral profile_length = CurveLength(*profile, kRefTolerance);
  if (!std::isfinite(profile_area.value) || !std::isfinite(profile_length.value)) {
    std::fprintf(stderr, "nurbs-prism: 参考积分失败 area=%g len=%g\n",
                 profile_area.value, profile_length.value);
    delete profile;
    return BrepRecord{};
  }

  ON_Extrusion extrusion;
  extrusion.SetPathAndUp(ON_3dPoint(0, 0, 0), ON_3dPoint(0, 0, height),
                         ON_3dVector(0, 1, 0));
  if (!extrusion.SetOuterProfile(profile, true)) {
    std::fprintf(stderr, "nurbs-prism: SetOuterProfile 失败\n");
    delete profile;
    return BrepRecord{};
  }
  BrepRecord record;
  record.brep = extrusion.BrepForm();
  record.kind = "nurbs-prism";
  record.area_analytic =
      2.0 * profile_area.value + profile_length.value * height;
  record.volume_analytic = profile_area.value * height;
  record.params = Params({{"baseRadius", N(radius)},
                          {"height", N(height)},
                          {"degree", std::to_string(degree)},
                          {"controlCount", std::to_string(control_count)}});
  return record;
}

BrepRecord MakeQuadSphereBrep(Rng& rng) {
  const double radius = rng.Range(1.0, 6.0);
  const ON_3dPoint center(rng.Range(-5.0, 5.0), rng.Range(-5.0, 5.0),
                          rng.Range(-5.0, 5.0));
  BrepRecord record;
  record.brep = ON_BrepQuadSphere(center, radius);
  record.kind = "quad-sphere";
  record.params = Params({{"radius", N(radius)}});
  // 6 张无裁剪有理二次曲面片；没有可靠解析值，用散度定理/曲面积分给参考值
  // （在 DatasetBuilder::AddBrep 里完成）。
  return record;
}

bool BuildBreps(Rng& rng, int count, DatasetBuilder& builder, Dataset& dataset,
                std::string& error) {
  for (int index = 0; index < count; ++index) {
    BrepRecord record;
    switch (index % 5) {
      case 0: record = MakeBoxBrep(rng); break;
      case 1: record = MakePrismBrep(rng); break;
      case 2: record = MakeWasherBrep(rng); break;
      case 3: record = MakeNurbsPrismBrep(rng); break;
      default: record = MakeQuadSphereBrep(rng); break;
    }
    if (record.brep == nullptr) {
      std::fprintf(stderr, "Breps[%d] 构造失败（index%%5=%d）\n", index, index % 5);
      return false;
    }
    if (!builder.AddBrep(std::move(record), error)) return false;
  }
  if (dataset.brep_count < 50) {
    error = "B-Rep 数量少于 50";
    return false;
  }
  return true;
}

}  // namespace

bool GenerateDataset(Rng& rng, const GenerateOptions& options, Dataset& dataset,
                     std::string& error) {
  DatasetBuilder builder(rng, dataset);
  if (!BuildCurves(rng, options.curves, builder, dataset, error)) return false;
  if (!BuildSurfaces(rng, options, builder, dataset, error)) return false;
  if (!BuildBreps(rng, options.breps, builder, dataset, error)) return false;
  return true;
}

}  // namespace gf
