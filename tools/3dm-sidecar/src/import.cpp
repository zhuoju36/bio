/**
 * `3dm-sidecar` 的协议与主流程。
 *
 * 契约来源：`tools/rhino3dm-sidecar/import_3dm.py`。C++ 版必须让
 * `@building-in-one/bio-3dm-native` 的 `import.ts` **一行都不用改**就能消费，
 * 所以这里刻意保持：
 *
 *  1. 首行 header（protocol/units/metersPerUnit/objectCount/layers）；
 *  2. 每个可导入对象一行 object，坐标是**文件单位**；
 *  3. 末行 done（warnings + stats）；
 *  4. 硬失败写一行 error 后以非零码退出；
 *  5. 不支持的几何（Brep/块实例…）不逐行输出，只在
 *     done.stats.skippedByKind 里按 Rhino 类型名聚合——1.73 GiB 文件有
 *     10 万+ 个 Brep，逐行会把“跳过”变成几十 MB 噪声。
 *  6. Extrusion **不是**跳过项：输出 `kind:'extrusion'` 行（profile 与曲线行
 *     同构 + vector + 封盖标志），Node 侧落成 extrude-surface。
 *
 * 为什么先 `ONX_Model::Read()` 完整读入再输出：header 里的 `objectCount` 是
 * 文件的对象表总数，3dm 的对象表没有“先写总数”的区块，必须读完才知道。这
 * 与 Python 版一致；真正避免的是“把整份 NDJSON 先攒在内存里”——对象行是
 * 边算边写、逐行 flush 的。
 *
 * 已知能力边界（与 Python 版同口径）：
 *  - Brep/Surface 没有三角化，跳过；
 *  - Extrusion 只取外层轮廓（内层洞随 profileCount 告警）、不表达封盖；
 *  - 块（InstanceDefinition/InstanceReference）不支持，跳过；
 *  - NurbsCurve 优先还原精确折线/圆/弧，否则用控制点近似为样条；
 *    Extrusion 的 PolyCurve 轮廓先转 NURBS 再走同一分类。
 */

#include "import.h"

#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <map>
#include <string>
#include <vector>

#include "opennurbs.h"

#include "json_writer.h"

#if defined(__linux__) || defined(__APPLE__)
#include <sys/resource.h>
#endif

namespace bio3dm {
namespace {

/** 线协议版本；与 `bio-3dm-native/src/types.ts` 的常量同步。 */
constexpr int kProtocolVersion = 1;

/** error message 里最多带多少字符，避免把整段读取日志塞进一行。 */
constexpr std::size_t kMessageMaxChars = 4000;

/** sidecar 硬失败退出码；与 Python 版一致（2 = 读取/参数失败）。 */
constexpr int kExitHardFailure = 2;

struct UnitInfo {
  /** 是否是 Python 版 UNIT_TABLE 认识的标准单位。 */
  bool known = false;
  /** 1 个源单位 = 多少米（unknown 时无意义）。 */
  double meters_per_unit = 1.0;
  /** 短名（m/mm/…）；unknown 时为 "unknown"。 */
  std::string label = "unknown";
};

struct LayerRecord {
  std::string id;
  std::string name;
  std::string full_path;
  bool has_parent = false;
  std::string parent_id;
  bool has_color = false;
  std::string color;
  bool visible = true;
  bool locked = false;
};

/** 按 Rhino 类型名聚合的跳过计数（有序 map：done 输出稳定、便于对拍）。 */
class SkippedCounts {
 public:
  void Add(const std::string& kind) { counts_[kind] += 1; }

  const std::map<std::string, long long>& counts() const { return counts_; }

 private:
  std::map<std::string, long long> counts_;
};

/* ─────────────────────────── 小工具 ─────────────────────────── */

/** ON_wString（UTF-16/32）→ UTF-8 字节串；空指针/空串都返回 ""。 */
std::string ToUtf8(const ON_wString& value) {
  // ON_wString → UTF-8：ON_String 的 wchar 构造/赋值会做 UTF-16/32 → UTF-8 转换。
  const ON_String utf8 = value;
  const char* text = utf8.Array();
  return text == nullptr ? std::string() : std::string(text);
}

/** ON_UUID → 小写带连字符的标准文本；nil 也返回全零串（与 Python `str(uuid)` 一致）。 */
std::string UuidString(const ON_UUID& id) {
  char buffer[64] = {0};
  ON_UuidToString(id, buffer);
  return std::string(buffer);
}

bool IsNilUuid(const ON_UUID& id) { return ON_UuidIsNil(id); }

/**
 * ON_Color → `#RRGGBB`。
 *
 * 与 Python `hex_color()` 同口径：UnsetColor（未显式设置）不算颜色，返回空串，
 * 让调用方写 null，而不是把 0xFFFFFFFF 拆成 #FFFFFF 冒充白色。
 */
bool HexColor(const ON_Color& color, std::string& out) {
  if (color.Compare(ON_Color::UnsetColor) == 0) return false;
  const int red = color.Red();
  const int green = color.Green();
  const int blue = color.Blue();
  if (red < 0 || red > 255 || green < 0 || green > 255 || blue < 0 || blue > 255) {
    return false;
  }
  char buffer[16];
  std::snprintf(buffer, sizeof(buffer), "#%02X%02X%02X", red, green, blue);
  out = buffer;
  return true;
}

/** 字符串是否只有空白（Python 的 `name.strip() != ""` 判据）。 */
bool IsBlank(const std::string& value) {
  for (const unsigned char byte : value) {
    if (byte != ' ' && byte != '\t' && byte != '\r' && byte != '\n' && byte != '\f' &&
        byte != '\v') {
      return false;
    }
  }
  return true;
}

/** 截断超长文本（按字节），用于 error message。 */
std::string Truncate(const std::string& value, std::size_t max_chars) {
  if (value.size() <= max_chars) return value;
  return value.substr(0, max_chars) + "…（已截断）";
}

/** 写一行 NDJSON 并立即 flush：Node 侧边读边映射，不等整个文件结束。 */
void WriteLine(const std::string& line) {
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

/** 硬失败的 error 行；调用方随后以非零码退出。 */
void EmitErrorLine(const char* code, const std::string& message) {
  std::string line = "{";
  AppendStringField(line, "type", "error");
  AppendStringField(line, "code", code);
  AppendStringField(line, "message", Truncate(message, kMessageMaxChars));
  line += '}';
  WriteLine(line);
}

/** 进程峰值 RSS（字节）；Linux 的 ru_maxrss 单位是 KB，macOS 是字节。 */
long long MaxRssBytes() {
#if defined(__linux__) || defined(__APPLE__)
  struct rusage usage;
  if (getrusage(RUSAGE_SELF, &usage) != 0) return 0;
  const long long value = static_cast<long long>(usage.ru_maxrss);
#if defined(__APPLE__)
  return value;
#else
  return value * 1024;
#endif
#else
  return 0;
#endif
}

/* ─────────────────────────── 单位 ─────────────────────────── */

/**
 * 3dm 单位 → (metersPerUnit, 短名)。
 *
 * 短名必须与 Python 版 UNIT_TABLE 一致（`units`/`unitSystem` 是 Node 侧
 * `sourceUnits` 的原样透传）；换算系数用 OpenNURBS 自己的 UnitScale，避免
 * 手抄 0.0254/72 之类常量抄错。None/Unset/CustomUnits 不在 Python 表里，
 * 一律 unknown，由 Node 侧按米处理并告警。
 */
UnitInfo ReadUnits(const ONX_Model& model) {
  UnitInfo info;
  const ON_UnitSystem& units = model.m_settings.m_ModelUnitsAndTolerances.m_unit_system;
  const ON::LengthUnitSystem system = units.UnitSystem();
  switch (system) {
    case ON::LengthUnitSystem::Meters:
      info.label = "m";
      break;
    case ON::LengthUnitSystem::Millimeters:
      info.label = "mm";
      break;
    case ON::LengthUnitSystem::Centimeters:
      info.label = "cm";
      break;
    case ON::LengthUnitSystem::Decimeters:
      info.label = "dm";
      break;
    case ON::LengthUnitSystem::Dekameters:
      info.label = "dam";
      break;
    case ON::LengthUnitSystem::Hectometers:
      info.label = "hm";
      break;
    case ON::LengthUnitSystem::Kilometers:
      info.label = "km";
      break;
    case ON::LengthUnitSystem::Megameters:
      info.label = "Mm";
      break;
    case ON::LengthUnitSystem::Gigameters:
      info.label = "Gm";
      break;
    case ON::LengthUnitSystem::Microns:
      info.label = "μm";
      break;
    case ON::LengthUnitSystem::Nanometers:
      info.label = "nm";
      break;
    case ON::LengthUnitSystem::Angstroms:
      info.label = "Å";
      break;
    case ON::LengthUnitSystem::Inches:
      info.label = "in";
      break;
    case ON::LengthUnitSystem::Feet:
      info.label = "ft";
      break;
    case ON::LengthUnitSystem::Yards:
      info.label = "yd";
      break;
    case ON::LengthUnitSystem::Miles:
      info.label = "mi";
      break;
    case ON::LengthUnitSystem::NauticalMiles:
      info.label = "nmi";
      break;
    case ON::LengthUnitSystem::Microinches:
      info.label = "μin";
      break;
    case ON::LengthUnitSystem::Mils:
      info.label = "mil";
      break;
    case ON::LengthUnitSystem::PrinterPoints:
      info.label = "pt";
      break;
    case ON::LengthUnitSystem::PrinterPicas:
      info.label = "pica";
      break;
    case ON::LengthUnitSystem::AstronomicalUnits:
      info.label = "au";
      break;
    case ON::LengthUnitSystem::LightYears:
      info.label = "ly";
      break;
    case ON::LengthUnitSystem::Parsecs:
      info.label = "pc";
      break;
    default:
      // None / Unset / CustomUnits：Python 侧同样落到 "unknown"。
      return info;
  }
  info.known = true;
  info.meters_per_unit = ON::UnitScale(system, ON::LengthUnitSystem::Meters);
  return info;
}

/* ─────────────────────────── 图层 ─────────────────────────── */

/** 父链递归求 Rhino 风格的 `父::子` 全路径；有环/父缺失时停住，不递归爆栈。 */
std::string FullPathOf(std::size_t index, const std::vector<LayerRecord>& layers,
                       const std::map<std::string, std::size_t>& index_by_id) {
  std::vector<std::string> names;
  std::size_t current = index;
  std::size_t depth = 0;
  while (depth <= layers.size()) {
    names.push_back(layers[current].name);
    if (!layers[current].has_parent) break;
    const auto parent = index_by_id.find(layers[current].parent_id);
    if (parent == index_by_id.end() || parent->second == current) break;
    current = parent->second;
    ++depth;
  }
  std::string path;
  for (auto it = names.rbegin(); it != names.rend(); ++it) {
    if (!path.empty()) path += "::";
    path += *it;
  }
  return path;
}

/**
 * 图层表 → header.layers。
 *
 * 顺序就是 `layerIndex` 契约：对象用下标指回图层，所以任何一条都不能跳过；
 * 读不到名字时给占位名（Python 版同样用“图层 N”占位并追加 warning）。
 */
std::vector<LayerRecord> ReadLayers(const ONX_Model& model, std::vector<std::string>& warnings) {
  std::vector<LayerRecord> layers;
  ONX_ModelComponentIterator iterator(model, ON_ModelComponent::Type::Layer);
  for (const ON_ModelComponent* component = iterator.FirstComponent(); component != nullptr;
       component = iterator.NextComponent()) {
    const ON_Layer* layer = ON_Layer::Cast(component);
    if (layer == nullptr) {
      warnings.push_back("第 " + std::to_string(layers.size() + 1) +
                         " 个图层不是 ON_Layer，已用占位图层");
      LayerRecord placeholder;
      placeholder.name = "图层 " + std::to_string(layers.size() + 1);
      placeholder.full_path = placeholder.name;
      layers.push_back(std::move(placeholder));
      continue;
    }
    LayerRecord record;
    record.id = UuidString(component->Id());
    record.name = ToUtf8(component->Name());
    record.visible = layer->IsVisible();
    record.locked = layer->IsLocked();
    const ON_UUID parent = layer->ParentLayerId();
    if (!IsNilUuid(parent)) {
      record.has_parent = true;
      record.parent_id = UuidString(parent);
    }
    std::string color;
    if (HexColor(layer->Color(), color)) {
      record.has_color = true;
      record.color = std::move(color);
    }
    layers.push_back(std::move(record));
  }

  // FullPath 需要整张表（父图层可能排在子图层后面），所以单独一遍。
  std::map<std::string, std::size_t> index_by_id;
  for (std::size_t i = 0; i < layers.size(); ++i) {
    if (!layers[i].id.empty()) index_by_id.emplace(layers[i].id, i);
  }
  for (std::size_t i = 0; i < layers.size(); ++i) {
    layers[i].full_path = FullPathOf(i, layers, index_by_id);
  }
  return layers;
}

/* ─────────────────────────── 几何分派 ─────────────────────────── */

/** 解析后的对象几何；只保存“一行 NDJSON 需要的标量/少量点”。 */
struct Payload {
  enum class Kind { Point, Line, Polyline, Arc, Spline, Circle, Mesh };
  Kind kind = Kind::Point;

  ON_3dPoint point;
  ON_3dPoint start;
  ON_3dPoint through;
  ON_3dPoint end;
  ON_3dPoint center;
  ON_3dVector normal;
  double radius = 0.0;
  bool closed = false;
  /** polyline/spline 的点（文件单位）。 */
  ON_SimpleArray<ON_3dPoint> points;
  /** 网格直接借用 model 里的对象；不复制几百万个顶点。 */
  const ON_Mesh* mesh = nullptr;
};

/**
 * Rhino 类型名（与 Python `type(geometry).__name__` 对齐）。
 *
 * OpenNURBS 的 ClassName 是 `ON_Mesh` 这种带前缀的名字，去掉 `ON_` 后多数
 * 与 rhino3dm 暴露的类名一致；不一致的少数（InstanceRef）单独映射。
 */
std::string RhinoKindName(const ON_Geometry* geometry) {
  const ON_ClassId* class_id = geometry->ClassId();
  const char* raw = class_id == nullptr ? nullptr : class_id->ClassName();
  std::string name = (raw == nullptr || *raw == '\0') ? "Unknown" : raw;
  if (name.rfind("ON_", 0) == 0) name.erase(0, 3);
  if (name == "InstanceRef") return "InstanceReference";
  // rhino3dm 没有 ON_ClippingPlaneSurface 的专用包装类，Python 版
  // `type(geometry).__name__` 落到基类 "Surface"。这里对齐，保证 skippedByKind
  // 的键与 Python 版逐键一致（Node 侧的聚合 warning 文案也才能对拍）。
  if (name == "ClippingPlaneSurface") return "Surface";
  return name;
}

void AppendPoint(std::string& out, const ON_3dPoint& point) {
  out += '[';
  AppendNumber(out, point.x);
  out += ',';
  AppendNumber(out, point.y);
  out += ',';
  AppendNumber(out, point.z);
  out += ']';
}

void AppendPoints(std::string& out, const ON_SimpleArray<ON_3dPoint>& points) {
  out += '[';
  for (int i = 0; i < points.Count(); ++i) {
    if (i != 0) out += ',';
    AppendPoint(out, points[i]);
  }
  out += ']';
}

/**
 * NurbsCurve 的降级顺序与 Python 版一致：精确折线 → 精确圆 → 精确弧 →
 * 控制点样条（近似）。椭圆刻意不走 IsEllipse：Node 侧没有椭圆 kind，退化成
 * 控制点样条比伪造一个不存在的类型更诚实。
 */
bool ClassifyNurbsCurve(const ON_NurbsCurve& curve, Payload& payload) {
  ON_SimpleArray<ON_3dPoint> polyline;
  if (curve.IsPolyline(&polyline) >= 2 && polyline.Count() >= 2) {
    payload.kind = Payload::Kind::Polyline;
    payload.points = polyline;
    payload.closed = curve.IsClosed() ? true : false;
    return true;
  }
  ON_Arc arc;
  if (curve.IsArc(nullptr, &arc) && arc.IsValid()) {
    if (arc.IsCircle()) {
      payload.kind = Payload::Kind::Circle;
      payload.center = arc.Center();
      payload.normal = arc.Normal();
      payload.radius = arc.Radius();
    } else {
      payload.kind = Payload::Kind::Arc;
      payload.start = arc.StartPoint();
      payload.through = arc.MidPoint();
      payload.end = arc.EndPoint();
    }
    return true;
  }
  payload.kind = Payload::Kind::Spline;
  payload.closed = curve.IsClosed() ? true : false;
  const int count = curve.CVCount();
  payload.points.Reserve(count);
  for (int i = 0; i < count; ++i) {
    ON_4dPoint cv;
    if (!curve.GetCV(i, cv)) continue;
    payload.points.Append(ON_3dPoint(cv.x, cv.y, cv.z));
  }
  return true;
}

/**
 * 按 Rhino 类型分派；返回 false 表示“不支持/不可用”，调用方计入
 * skippedByKind（类型名由 {@link RhinoKindName} 给出）。
 */
bool ClassifyGeometry(const ON_Geometry* geometry, Payload& payload) {
  if (geometry == nullptr) return false;

  if (const ON_Point* point = ON_Point::Cast(geometry)) {
    payload.kind = Payload::Kind::Point;
    payload.point = point->point;
    return true;
  }
  if (const ON_LineCurve* line = ON_LineCurve::Cast(geometry)) {
    payload.kind = Payload::Kind::Line;
    payload.start = line->m_line.from;
    payload.end = line->m_line.to;
    return true;
  }
  if (const ON_PolylineCurve* polyline = ON_PolylineCurve::Cast(geometry)) {
    payload.kind = Payload::Kind::Polyline;
    payload.closed = polyline->IsClosed() ? true : false;
    payload.points.Reserve(polyline->PointCount());
    for (int i = 0; i < polyline->PointCount(); ++i) {
      payload.points.Append(polyline->m_pline[i]);
    }
    return true;
  }
  if (const ON_ArcCurve* arc_curve = ON_ArcCurve::Cast(geometry)) {
    const ON_Arc& arc = arc_curve->m_arc;
    if (!arc.IsValid()) return false;  // Python: arc_curve_payload → None
    if (arc_curve->IsCircle()) {
      payload.kind = Payload::Kind::Circle;
      payload.center = arc.Center();
      payload.normal = arc.Normal();
      payload.radius = arc.Radius();
    } else {
      payload.kind = Payload::Kind::Arc;
      payload.start = arc.StartPoint();
      payload.through = arc.MidPoint();
      payload.end = arc.EndPoint();
    }
    return true;
  }
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(geometry)) {
    return ClassifyNurbsCurve(*nurbs, payload);
  }
  if (const ON_Mesh* mesh = ON_Mesh::Cast(geometry)) {
    // Python: vertex_count < 3 or face_count < 1 → None → 计入 skipped。
    if (mesh->VertexCount() < 3 || mesh->FaceCount() < 1) return false;
    payload.kind = Payload::Kind::Mesh;
    payload.mesh = mesh;
    return true;
  }
  return false;
}

/**
 * ON_Extrusion → 外层 3D 轮廓 + 拉伸向量 + 封盖标志。
 *
 * 轮廓取 index 0（外层）并复用 {@link ClassifyGeometry}，保证 extrusion 的
 * `profile` 与普通曲线行**同构**，Node 侧只有一套曲线映射逻辑。内层洞
 * （ProfileCount > 1）不展开：文档 `extrude-surface` 只有一个 profile，
 * `profileCount` 随行回传，Node 侧按它告警而不是静默丢洞。
 *
 * `Profile3d()` 返回**堆上**曲线，所有权在调用方；这里分类完立即 delete，
 * 不让 profile 曲线跟着整份文件驻留内存。
 */
bool ClassifyExtrusion(const ON_Extrusion& extrusion, Payload& profile,
                       ON_3dVector& vector, bool& capped_top, bool& capped_bottom,
                       int& profile_count) {
  profile_count = extrusion.ProfileCount();
  if (profile_count < 1) return false;
  ON_Curve* curve = extrusion.Profile3d(0, 0.0);
  if (curve == nullptr) return false;
  bool classified = ClassifyGeometry(curve, profile);
  // PolyCurve 等没有专用分支的曲线：退到 OpenNURBS 的 NURBS 形式再分类。
  // 这样 profile 仍与曲线行同构；Node 侧对 spline 的既有近似口径（控制点当
  // 拟合点）会附带聚合告警，不会静默改形。
  if (!classified && curve->HasNurbForm()) {
    ON_NurbsCurve nurb_form;
    if (curve->GetNurbForm(nurb_form) >= 1) {
      classified = ClassifyNurbsCurve(nurb_form, profile);
    }
  }
  delete curve;
  if (!classified) return false;

  vector = extrusion.PathEnd() - extrusion.PathStart();
  // ON_Extrusion::IsCapped(): bit0 = 底封盖，bit1 = 顶封盖（见 opennurbs_beam.h）。
  const int caps = extrusion.IsCapped();
  capped_bottom = (caps & 1) != 0;
  capped_top = (caps & 2) != 0;
  return true;
}

/** 把解析好的几何写成 object 行的几何字段。 */
void AppendPayload(std::string& line, const Payload& payload) {
  switch (payload.kind) {
    case Payload::Kind::Point:
      AppendKey(line, "point");
      AppendPoint(line, payload.point);
      return;
    case Payload::Kind::Line:
      AppendKey(line, "start");
      AppendPoint(line, payload.start);
      AppendKey(line, "end");
      AppendPoint(line, payload.end);
      return;
    case Payload::Kind::Polyline:
    case Payload::Kind::Spline: {
      AppendKey(line, "points");
      AppendPoints(line, payload.points);
      AppendBoolField(line, "closed", payload.closed);
      return;
    }
    case Payload::Kind::Arc:
      AppendKey(line, "start");
      AppendPoint(line, payload.start);
      AppendKey(line, "through");
      AppendPoint(line, payload.through);
      AppendKey(line, "end");
      AppendPoint(line, payload.end);
      return;
    case Payload::Kind::Circle:
      AppendKey(line, "center");
      AppendPoint(line, payload.center);
      AppendKey(line, "normal");
      line += '[';
      AppendNumber(line, payload.normal.x);
      line += ',';
      AppendNumber(line, payload.normal.y);
      line += ',';
      AppendNumber(line, payload.normal.z);
      line += ']';
      AppendNumberField(line, "radius", payload.radius);
      return;
    case Payload::Kind::Mesh: {
      const ON_Mesh& mesh = *payload.mesh;
      const int vertex_count = mesh.VertexCount();
      const int face_count = mesh.FaceCount();

      AppendKey(line, "positions");
      line += '[';
      for (int i = 0; i < vertex_count; ++i) {
        const ON_3dPoint vertex = mesh.Vertex(i);
        if (i != 0) line += ',';
        AppendNumber(line, vertex.x);
        line += ',';
        AppendNumber(line, vertex.y);
        line += ',';
        AppendNumber(line, vertex.z);
      }
      line += ']';

      // 四边形按 (a,b,c)+(a,c,d) 拆三角形；三角形在 ON_MeshFace 里 vi[2]==vi[3]。
      AppendKey(line, "indices");
      line += '[';
      bool first = true;
      for (int i = 0; i < face_count; ++i) {
        const ON_MeshFace& face = mesh.m_F[i];
        const int a = face.vi[0];
        const int b = face.vi[1];
        const int c = face.vi[2];
        const int d = face.vi[3];
        if (!first) line += ',';
        AppendInteger(line, a);
        line += ',';
        AppendInteger(line, b);
        line += ',';
        AppendInteger(line, c);
        first = false;
        if (d != c) {
          line += ',';
          AppendInteger(line, a);
          line += ',';
          AppendInteger(line, c);
          line += ',';
          AppendInteger(line, d);
        }
      }
      line += ']';

      // 法线是可选优化：数量与顶点对不上时整组丢弃（Python 写 null）。
      AppendKey(line, "normals");
      if (mesh.m_N.Count() == vertex_count) {
        line += '[';
        for (int i = 0; i < vertex_count; ++i) {
          if (i != 0) line += ',';
          AppendNumber(line, mesh.m_N[i].x);
          line += ',';
          AppendNumber(line, mesh.m_N[i].y);
          line += ',';
          AppendNumber(line, mesh.m_N[i].z);
        }
        line += ']';
      } else {
        AppendNull(line);
      }
      return;
    }
  }
}

const char* PayloadKindName(Payload::Kind kind) {
  switch (kind) {
    case Payload::Kind::Point:
      return "point";
    case Payload::Kind::Line:
      return "line";
    case Payload::Kind::Polyline:
      return "polyline";
    case Payload::Kind::Arc:
      return "arc";
    case Payload::Kind::Spline:
      return "spline";
    case Payload::Kind::Circle:
      return "circle";
    case Payload::Kind::Mesh:
      return "mesh";
  }
  return "";
}

/* ─────────────────────────── header / done ─────────────────────────── */

long long CountObjects(const ONX_Model& model) {
  // ONX_ModelComponentIterator::ActiveComponentCount() 在首次 FirstComponent()
  // 之前返回 0（内部列表尚未绑定），所以老老实实迭代一遍。
  ONX_ModelComponentIterator iterator(model, ON_ModelComponent::Type::ModelGeometry);
  long long count = 0;
  for (const ON_ModelComponent* component = iterator.FirstComponent(); component != nullptr;
       component = iterator.NextComponent()) {
    ++count;
  }
  return count;
}

void EmitHeader(const UnitInfo& units, long long object_count,
                const std::vector<LayerRecord>& layers) {
  std::string line = "{";
  AppendStringField(line, "type", "header");
  AppendIntegerField(line, "protocol", kProtocolVersion);
  AppendStringField(line, "units", units.label);
  if (units.known) {
    AppendNumberField(line, "metersPerUnit", units.meters_per_unit);
  } else {
    AppendNullField(line, "metersPerUnit");
  }
  AppendIntegerField(line, "objectCount", object_count);
  AppendKey(line, "layers");
  line += '[';
  for (std::size_t i = 0; i < layers.size(); ++i) {
    if (i != 0) line += ',';
    const LayerRecord& layer = layers[i];
    std::string record = "{";
    AppendStringField(record, "id", layer.id);
    AppendStringField(record, "name", layer.name);
    AppendStringField(record, "fullPath", layer.full_path);
    if (layer.has_parent) {
      AppendStringField(record, "parentId", layer.parent_id);
    } else {
      AppendNullField(record, "parentId");
    }
    if (layer.has_color) {
      AppendStringField(record, "color", layer.color);
    } else {
      AppendNullField(record, "color");
    }
    AppendBoolField(record, "visible", layer.visible);
    AppendBoolField(record, "locked", layer.locked);
    record += '}';
    line += record;
  }
  line += ']';
  line += '}';
  WriteLine(line);
}

void EmitDone(const std::vector<std::string>& warnings, const SkippedCounts& skipped,
              long long object_count, long long imported, long long failed,
              long long layer_count, const UnitInfo& units, long long elapsed_ms,
              long long max_rss_bytes) {
  std::string line = "{";
  AppendStringField(line, "type", "done");
  AppendKey(line, "warnings");
  line += '[';
  for (std::size_t i = 0; i < warnings.size(); ++i) {
    if (i != 0) line += ',';
    AppendString(line, warnings[i]);
  }
  line += ']';
  AppendKey(line, "stats");
  line += '{';
  AppendIntegerField(line, "objectCount", object_count);
  AppendIntegerField(line, "importedObjects", imported);
  AppendIntegerField(line, "failedObjects", failed);
  AppendKey(line, "skippedByKind");
  line += '{';
  bool first = true;
  for (const auto& entry : skipped.counts()) {
    if (!first) line += ',';
    AppendString(line, entry.first);
    line += ':';
    AppendInteger(line, entry.second);
    first = false;
  }
  line += '}';
  AppendIntegerField(line, "layerCount", layer_count);
  AppendStringField(line, "unitSystem", units.label);
  AppendIntegerField(line, "elapsedMs", elapsed_ms);
  AppendIntegerField(line, "maxRssBytes", max_rss_bytes);
  line += '}';
  line += '}';
  WriteLine(line);
}

/* ─────────────────────────── 对象行 ─────────────────────────── */

/**
 * 写 object 行共有的字段（type/kind/id/index/layerId/layerIndex + 样式）。
 *
 * 普通几何与 extrusion 的差别只在几何字段，公共头单独抽出来，避免两处
 * 各自漂移（例如以后给样式加字段时只改这里）。
 */
void AppendObjectFields(std::string& line, const char* kind, long long index,
                        const ON_3dmObjectAttributes* attributes,
                        const std::vector<LayerRecord>& layers) {
  AppendStringField(line, "type", "object");
  AppendStringField(line, "kind", kind);
  AppendStringField(line, "id",
                    attributes == nullptr ? std::string() : UuidString(attributes->m_uuid));
  AppendIntegerField(line, "index", index);

  int layer_index = attributes == nullptr ? -1 : attributes->m_layer_index;
  std::string layer_id;
  if (layer_index >= 0 && static_cast<std::size_t>(layer_index) < layers.size()) {
    layer_id = layers[static_cast<std::size_t>(layer_index)].id;
  }
  AppendStringField(line, "layerId", layer_id);
  AppendIntegerField(line, "layerIndex", layer_index);

  if (attributes != nullptr) {
    const std::string name = ToUtf8(attributes->m_name);
    if (!name.empty() && !IsBlank(name)) AppendStringField(line, "name", name);
    if (attributes->ColorSource() == ON::color_from_object) {
      std::string color;
      if (HexColor(attributes->m_color, color)) AppendStringField(line, "color", color);
    }
    if (!attributes->IsVisible()) AppendBoolField(line, "visible", false);
    if (attributes->Mode() == ON::locked_object) AppendBoolField(line, "locked", true);
  }
}

/**
 * 一条 object 记录 → 一行 NDJSON。
 *
 * 返回 false 表示对象被跳过（类型不支持/几何不可用），由调用方按类型名计数；
 * 抛异常（bad_alloc 等）由调用方计 failedObjects，不中断整份文件——单个坏
 * 对象不该让 1.73 GiB 的导入整体失败。
 */
bool EmitObject(const ON_ModelGeometryComponent& component, long long index,
                const std::vector<LayerRecord>& layers, SkippedCounts& skipped,
                std::string& line) {
  const ON_3dmObjectAttributes* attributes = component.Attributes(nullptr);
  // 块定义内部对象会在顶层对象表里再出现一次；不跳过会和块实例重复，
  // 且 3dm 块本身不支持（Python 版同样处理）。
  if (attributes != nullptr && attributes->IsInstanceDefinitionObject()) {
    skipped.Add("InstanceDefinitionObject");
    return false;
  }
  const ON_Geometry* geometry = component.Geometry(nullptr);
  if (geometry == nullptr) return false;

  /*
   * Extrusion 并非“不支持的几何”：它能给出外层轮廓 + 向量，Node 侧可以
   * 落成 `extrude-surface`。这里单独发 `kind:'extrusion'` 行，profile 与曲线
   * 行同构；封盖标志随行带回，由 Node 侧写“封盖未导入”的 warning（文档
   * extrude-surface 没有封盖语义，不在这里伪造封盖）。
   */
  if (const ON_Extrusion* extrusion = ON_Extrusion::Cast(geometry)) {
    Payload profile;
    ON_3dVector vector;
    bool capped_top = false;
    bool capped_bottom = false;
    int profile_count = 0;
    if (!ClassifyExtrusion(*extrusion, profile, vector, capped_top, capped_bottom,
                           profile_count)) {
      skipped.Add("Extrusion");
      return false;
    }
    line = "{";
    AppendObjectFields(line, "extrusion", index, attributes, layers);
    AppendKey(line, "profile");
    line += '{';
    AppendStringField(line, "kind", PayloadKindName(profile.kind));
    AppendPayload(line, profile);
    line += '}';
    AppendKey(line, "vector");
    line += '[';
    AppendNumber(line, vector.x);
    line += ',';
    AppendNumber(line, vector.y);
    line += ',';
    AppendNumber(line, vector.z);
    line += ']';
    AppendBoolField(line, "cappedTop", capped_top);
    AppendBoolField(line, "cappedBottom", capped_bottom);
    AppendIntegerField(line, "profileCount", profile_count);
    line += '}';
    WriteLine(line);
    return true;
  }

  Payload payload;
  if (!ClassifyGeometry(geometry, payload)) {
    skipped.Add(RhinoKindName(geometry));
    return false;
  }

  line = "{";
  AppendObjectFields(line, PayloadKindName(payload.kind), index, attributes, layers);
  AppendPayload(line, payload);
  line += '}';
  WriteLine(line);
  return true;
}

}  // namespace

int RunSidecarCli(int argc, char** argv) {
  if (argc != 2) {
    EmitErrorLine("usage", "用法：3dm-sidecar <file.3dm>（只接受一个路径参数）");
    return kExitHardFailure;
  }
  const char* path = argv[1];
  if (path == nullptr || path[0] == '\0') {
    EmitErrorLine("usage", "3dm 路径不能为空");
    return kExitHardFailure;
  }

  const auto started = std::chrono::steady_clock::now();

  // 读取错误写进 ON_wString；**绝不能**用默认 ON_TextLog——它直接 printf 到
  // stdout，会把 NDJSON 流冲坏。
  ONX_Model model;
  ON_wString read_log_text;
  ON_TextLog read_log(read_log_text);
  read_log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  const bool read_ok = model.Read(path, &read_log);
  if (!read_ok) {
    const std::string detail = ToUtf8(read_log_text);
    EmitErrorLine("read-failed",
                  std::string("ONX_Model::Read 无法解析该文件（可能不是 3dm、版本过新或文件损坏）：") +
                      path + (detail.empty() ? "" : ("；" + detail)));
    return kExitHardFailure;
  }

  std::vector<std::string> warnings;
  const UnitInfo units = ReadUnits(model);
  const std::vector<LayerRecord> layers = ReadLayers(model, warnings);
  const long long object_count = CountObjects(model);

  EmitHeader(units, object_count, layers);

  SkippedCounts skipped;
  long long imported = 0;
  long long failed = 0;
  std::string line;
  ONX_ModelComponentIterator iterator(model, ON_ModelComponent::Type::ModelGeometry);
  long long index = 0;
  for (const ON_ModelComponent* component = iterator.FirstComponent(); component != nullptr;
       component = iterator.NextComponent()) {
    ++index;
    const ON_ModelGeometryComponent* geometry_component =
        ON_ModelGeometryComponent::Cast(component);
    if (geometry_component == nullptr) {
      ++failed;
      continue;
    }
    try {
      if (EmitObject(*geometry_component, index, layers, skipped, line)) ++imported;
    } catch (...) {
      // 单个对象损坏/内存不足不阻断整份文件；Node 侧按 failedObjects 聚合告警。
      ++failed;
    }
  }

  const long long elapsed_ms = static_cast<long long>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now() - started)
          .count());
  EmitDone(warnings, skipped, object_count, imported, failed,
           static_cast<long long>(layers.size()), units, elapsed_ms, MaxRssBytes());
  return 0;
}

}  // namespace bio3dm
