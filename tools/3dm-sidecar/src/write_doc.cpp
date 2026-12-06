/**
 * `--write-doc`：BiO 文档 JSON → 3dm。
 *
 * 为什么单独一条命令：`--write-brep-json` 的输入是 Brep 行/geom-core 文档，
 * 目标是“精确重建 B-Rep”；R5 需要的是**数据级**往返（块、实例、组、用户
 * 字符串、用户数据），对象类型以 bio-geo 的 ArchDocument 为准。两条写路径
 * 分工明确，互不改写对方的输入契约。
 *
 * 支持的几何（其它类型跳过并写 warning，不伪造）：
 *  point / line / polyline / arc / ellipse / nurbs-curve / mesh /
 *  block-definition / block-instance。
 */

#include "write_doc.h"

#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <map>
#include <set>
#include <string>
#include <utility>
#include <vector>

#if defined(__linux__) || defined(__APPLE__)
#include <unistd.h>
#endif

#include "opennurbs.h"

#include "json_parser.h"
#include "json_writer.h"

namespace bio3dm {
namespace {

constexpr int kExitHardFailure = 2;
constexpr double kTwoPi = 6.283185307179586476925286766559;
constexpr double kGeometryTolerance = 1e-12;

std::string Truncate(const std::string& value, std::size_t max_chars) {
  if (value.size() <= max_chars) return value;
  return value.substr(0, max_chars) + "…（已截断）";
}

void LogError(const std::string& message) {
  std::fprintf(stderr, "[3dm-sidecar] %s\n", message.c_str());
}

bool ReadWholeFile(const std::string& path, std::string& out, std::string& error) {
  std::FILE* file = std::fopen(path.c_str(), "rb");
  if (file == nullptr) {
    error = "无法打开输入文件 " + path + "：" + std::strerror(errno);
    return false;
  }
  std::fseek(file, 0, SEEK_END);
  const long size = std::ftell(file);
  std::fseek(file, 0, SEEK_SET);
  if (size < 0) {
    std::fclose(file);
    error = "无法读取输入文件大小：" + path;
    return false;
  }
  out.resize(static_cast<std::size_t>(size));
  const std::size_t read = size == 0 ? 0 : std::fread(out.data(), 1, out.size(), file);
  std::fclose(file);
  if (read != out.size()) {
    error = "读取输入文件不完整：" + path;
    return false;
  }
  return true;
}

long long ProcessId() {
#if defined(_WIN32)
  return static_cast<long long>(_getpid());
#else
  return static_cast<long long>(getpid());
#endif
}

bool AtomicWrite(const std::string& output, const ONX_Model& model, std::string& error) {
  const std::string temporary =
      output + ".tmp-" + std::to_string(ProcessId()) + "-" +
      std::to_string(static_cast<long long>(
          std::chrono::steady_clock::now().time_since_epoch().count()));
  std::FILE* probe = std::fopen(temporary.c_str(), "wb");
  if (probe == nullptr) {
    error = "无法创建输出文件 " + output + "：" + std::strerror(errno);
    return false;
  }
  std::fclose(probe);
  std::remove(temporary.c_str());
  ON_wString log_text;
  ON_TextLog log(log_text);
  log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  if (!model.Write(temporary.c_str(), 0, &log)) {
    std::remove(temporary.c_str());
    const ON_String utf8 = log_text;
    const std::string detail = utf8.Array() == nullptr ? std::string() : std::string(utf8.Array());
    error = "写出 3dm 失败：" + (detail.empty() ? "ONX_Model::Write 返回 false" : detail);
    return false;
  }
  std::FILE* file = std::fopen(temporary.c_str(), "rb");
  if (file == nullptr) {
    std::remove(temporary.c_str());
    error = "写出的临时文件不存在：" + temporary;
    return false;
  }
  std::fseek(file, 0, SEEK_END);
  const long size = std::ftell(file);
  std::fclose(file);
  if (size <= 0) {
    std::remove(temporary.c_str());
    error = "写出的 3dm 文件为空：" + temporary;
    return false;
  }
  if (std::rename(temporary.c_str(), output.c_str()) != 0) {
    std::remove(temporary.c_str());
    error = "无法把临时文件重命名为 " + output + "：" + std::strerror(errno);
    return false;
  }
  return true;
}

/* ─────────────────────────── 小工具 ─────────────────────────── */

std::string ToUtf8(const ON_wString& value) {
  const ON_String utf8 = value;
  const char* text = utf8.Array();
  return text == nullptr ? std::string() : std::string(text);
}

bool ReadString(const JsonValue& value, const char* key, std::string& out) {
  if (!value.IsObject()) return false;
  const JsonValue* item = value.Find(key);
  if (item == nullptr || !item->IsString()) return false;
  out = item->text;
  return true;
}

bool ReadNumber(const JsonValue& value, const char* key, double& out) {
  if (!value.IsObject()) return false;
  const JsonValue* item = value.Find(key);
  if (item == nullptr || !item->IsNumber() || !std::isfinite(item->number)) return false;
  out = item->number;
  return true;
}

bool ReadBool(const JsonValue& value, const char* key, bool& out) {
  if (!value.IsObject()) return false;
  const JsonValue* item = value.Find(key);
  if (item == nullptr || !item->IsBool()) return false;
  out = item->boolean;
  return true;
}

bool ReadVec3(const JsonValue* value, ON_3dVector& out) {
  if (value == nullptr || !value->IsArray() || value->items.size() < 3) return false;
  double xyz[3] = {0, 0, 0};
  for (int index = 0; index < 3; ++index) {
    const JsonValue& item = value->items[static_cast<std::size_t>(index)];
    if (!item.IsNumber() || !std::isfinite(item.number)) return false;
    xyz[index] = item.number;
  }
  out = ON_3dVector(xyz[0], xyz[1], xyz[2]);
  return true;
}

bool ReadVec3Field(const JsonValue& value, const char* key, ON_3dVector& out) {
  return value.IsObject() && ReadVec3(value.Find(key), out);
}

bool ReadNumberArray(const JsonValue& value, const char* key, std::vector<double>& out) {
  if (!value.IsObject()) return false;
  const JsonValue* item = value.Find(key);
  if (item == nullptr || !item->IsArray()) return false;
  out.clear();
  out.reserve(item->items.size());
  for (const JsonValue& entry : item->items) {
    if (!entry.IsNumber() || !std::isfinite(entry.number)) return false;
    out.push_back(entry.number);
  }
  return true;
}

std::string ToLower(std::string value) {
  for (char& ch : value) {
    if (ch >= 'A' && ch <= 'Z') ch = static_cast<char>(ch - 'A' + 'a');
  }
  return value;
}

/** 标准 base64 解码；非法字符/长度返回 false（不静默丢半段字节）。 */
bool Base64Decode(const std::string& text, std::vector<unsigned char>& out) {
  auto value_of = [](char ch) -> int {
    if (ch >= 'A' && ch <= 'Z') return ch - 'A';
    if (ch >= 'a' && ch <= 'z') return ch - 'a' + 26;
    if (ch >= '0' && ch <= '9') return ch - '0' + 52;
    if (ch == '+') return 62;
    if (ch == '/') return 63;
    return -1;
  };
  if (text.empty()) {
    out.clear();
    return true;
  }
  if (text.size() % 4 != 0) return false;
  out.clear();
  out.reserve(text.size() / 4 * 3);
  for (std::size_t index = 0; index < text.size(); index += 4) {
    const char c0 = text[index];
    const char c1 = text[index + 1];
    const char c2 = text[index + 2];
    const char c3 = text[index + 3];
    const int v0 = value_of(c0);
    const int v1 = value_of(c1);
    if (v0 < 0 || v1 < 0) return false;
    const bool pad2 = c2 == '=';
    const bool pad3 = c3 == '=';
    if (pad2 && !pad3) return false;
    const int v2 = pad2 ? 0 : value_of(c2);
    const int v3 = pad3 ? 0 : value_of(c3);
    if (v2 < 0 || v3 < 0) return false;
    out.push_back(static_cast<unsigned char>((v0 << 2) | (v1 >> 4)));
    if (!pad2) out.push_back(static_cast<unsigned char>(((v1 & 0x0F) << 4) | (v2 >> 2)));
    if (!pad3) out.push_back(static_cast<unsigned char>(((v2 & 0x03) << 6) | v3));
  }
  return true;
}

/** 法向 → 平面基：xAxis 缺省时取一个与法向垂直的确定方向。 */
ON_3dVector Perpendicular(const ON_3dVector& normal) {
  const ON_3dVector n = normal.IsUnitVector() ? normal : normal.UnitVector();
  const ON_3dVector reference = std::abs(n.x) < 0.9 ? ON_3dVector(1, 0, 0) : ON_3dVector(0, 1, 0);
  ON_3dVector x = ON_CrossProduct(reference, n);
  if (!x.IsUnitVector()) x = ON_CrossProduct(ON_3dVector(0, 0, 1), n);
  return x.UnitVector();
}

/* ─────────────────────────── 属性 ─────────────────────────── */

bool ReadUserStrings(const JsonValue& object, ON_Object& target) {
  const JsonValue* value = object.Find("userStrings");
  if (value == nullptr) return true;
  if (!value->IsObject()) return false;
  // 逐条 SetUserString 而不是一次 SetUserStrings：OpenNURBS 的
  // ON_UserStringList::SetUserStrings 在 count==1 时只更新已存在的键，
  // 不会追加第一条（源码行为，不是本工具的选择）。逐条调用是稳定的。
  for (const auto& entry : value->members) {
    if (entry.first.empty() || !entry.second.IsString()) continue;
    target.SetUserString(ON_wString(entry.first.c_str()).Array(),
                         ON_wString(entry.second.text.c_str()).Array());
  }
  return true;
}

/**
 * 只写“未知类”的不透明用户数据：有 classId + dataBase64 才能原样往返。
 * 只有类信息的条目跳过（不编造字节），由调用方计入 unsupported。
 */
bool ReadUserData(const JsonValue& object, ON_Object& target, long long& opaque,
                  long long& unsupported) {
  const JsonValue* value = object.Find("userData");
  if (value == nullptr) return true;
  if (!value->IsArray()) return false;
  for (const JsonValue& entry : value->items) {
    if (!entry.IsObject()) continue;
    std::string class_id;
    std::string plugin_id;
    std::string data;
    ReadString(entry, "classId", class_id);
    ReadString(entry, "pluginId", plugin_id);
    ReadString(entry, "dataBase64", data);
    if (class_id.empty() || plugin_id.empty() || data.empty()) {
      ++unsupported;
      continue;
    }
    const ON_UUID class_uuid = ON_UuidFromString(class_id.c_str());
    const ON_UUID plugin_uuid = ON_UuidFromString(plugin_id.c_str());
    if (ON_UuidIsNil(class_uuid) || ON_UuidIsNil(plugin_uuid)) {
      ++unsupported;
      continue;
    }
    std::vector<unsigned char> bytes;
    if (!Base64Decode(data, bytes) || bytes.empty()) {
      ++unsupported;
      continue;
    }
    ON_UnknownUserData* user_data = new ON_UnknownUserData();
    user_data->m_unknownclass_uuid = class_uuid;
    user_data->m_application_uuid = plugin_uuid;
    user_data->m_userdata_uuid = class_uuid;
    // copycount 必须 > 0：ON_UnknownUserData 的拷贝构造在 copycount=0 时会丢弃
    // 缓冲区；模型组件在加入时可能拷贝属性，否则数据会静默消失。
    user_data->m_userdata_copycount = 1;
    user_data->m_sizeof_buffer = static_cast<int>(bytes.size());
    user_data->m_buffer = onmalloc(bytes.size());
    if (user_data->m_buffer == nullptr) {
      delete user_data;
      ++unsupported;
      continue;
    }
    std::memcpy(user_data->m_buffer, bytes.data(), bytes.size());
    double version = 0;
    if (ReadNumber(entry, "archiveVersion", version) && version > 5) {
      user_data->m_3dm_version = static_cast<int>(version);
    } else {
      // OpenNURBS 在 m_3dm_version <= 3 时会拒绝重写未知用户数据；0 是默认值，
      // 必须显式写成当前 archive 版本，否则数据静默消失。
      user_data->m_3dm_version = ON_BinaryArchive::CurrentArchiveVersion();
    }
    // 同理：m_3dm_opennurbs_version_number < 200701010 也会被跳过。
    user_data->m_3dm_opennurbs_version_number = ON::Version();
    if (!target.AttachUserData(user_data)) {
      delete user_data;
      ++unsupported;
      continue;
    }
    ++opaque;
  }
  return true;
}

bool ParseColor(const std::string& text, ON_Color& color) {
  if (text.size() != 7 || text[0] != '#') return false;
  int channels[3] = {0, 0, 0};
  for (int index = 0; index < 3; ++index) {
    int value = 0;
    for (int digit = 0; digit < 2; ++digit) {
      const char ch = text[static_cast<std::size_t>(1 + index * 2 + digit)];
      int nibble = -1;
      if (ch >= '0' && ch <= '9') nibble = ch - '0';
      else if (ch >= 'a' && ch <= 'f') nibble = ch - 'a' + 10;
      else if (ch >= 'A' && ch <= 'F') nibble = ch - 'A' + 10;
      if (nibble < 0) return false;
      value = value * 16 + nibble;
    }
    channels[index] = value;
  }
  color = ON_Color(channels[0], channels[1], channels[2]);
  return true;
}

/* ─────────────────────────── 几何 ─────────────────────────── */

/** 椭圆/椭圆弧 → 精确有理二次 NURBS（每段 ≤ 90°，权重 cos(θ/2)）。 */
ON_NurbsCurve* BuildEllipseNurbs(const ON_Plane& plane, double major, double minor,
                                 double start_angle, double end_angle) {
  double sweep = end_angle - start_angle;
  if (!(sweep > 0)) return nullptr;
  if (sweep > kTwoPi + 1e-12) return nullptr;
  const int segments = std::max(1, static_cast<int>(std::ceil(sweep / (ON_PI / 2) - 1e-12)));
  const int cv_count = segments * 2 + 1;
  ON_NurbsCurve* curve = new ON_NurbsCurve(3, true, 3, cv_count);
  std::vector<ON_3dPoint> points;
  std::vector<double> weights;
  points.reserve(static_cast<std::size_t>(cv_count));
  weights.reserve(static_cast<std::size_t>(cv_count));
  const double step = sweep / segments;
  for (int segment = 0; segment < segments; ++segment) {
    const double t0 = start_angle + step * segment;
    const double t1 = t0 + step;
    const double mid = (t0 + t1) / 2;
    const double scale = 1.0 / std::cos(step / 2);
    auto point_at = [&](double angle) {
      return plane.origin + plane.xaxis * (major * std::cos(angle)) +
             plane.yaxis * (minor * std::sin(angle));
    };
    if (segment == 0) {
      points.push_back(point_at(t0));
      weights.push_back(1.0);
    }
    points.push_back(plane.origin + plane.xaxis * (major * std::cos(mid) * scale) +
                     plane.yaxis * (minor * std::sin(mid) * scale));
    weights.push_back(std::cos(step / 2));
    points.push_back(point_at(t1));
    weights.push_back(1.0);
  }
  for (int index = 0; index < cv_count; ++index) {
    curve->SetCV(index, points[static_cast<std::size_t>(index)]);
    curve->SetWeight(index, weights[static_cast<std::size_t>(index)]);
  }
  // clamped 节点：两端重数 3，内部接点重数 2。
  std::vector<double> knots(static_cast<std::size_t>(cv_count + 2));
  int knot_index = 0;
  knots[static_cast<std::size_t>(knot_index++)] = 0.0;
  knots[static_cast<std::size_t>(knot_index++)] = 0.0;
  knots[static_cast<std::size_t>(knot_index++)] = 0.0;
  for (int segment = 1; segment < segments; ++segment) {
    knots[static_cast<std::size_t>(knot_index++)] = static_cast<double>(segment);
    knots[static_cast<std::size_t>(knot_index++)] = static_cast<double>(segment);
  }
  knots[static_cast<std::size_t>(knot_index++)] = static_cast<double>(segments);
  knots[static_cast<std::size_t>(knot_index++)] = static_cast<double>(segments);
  knots[static_cast<std::size_t>(knot_index++)] = static_cast<double>(segments);
  for (int index = 0; index < knot_index; ++index) {
    curve->SetKnot(index, knots[static_cast<std::size_t>(index)]);
  }
  if (!curve->IsValid()) {
    delete curve;
    return nullptr;
  }
  return curve;
}

/** NURBS 控制点/权/节点 → ON_NurbsCurve。 */
ON_NurbsCurve* BuildNurbsCurve(const JsonValue& object, std::string& why) {
  double degree = 0;
  if (!ReadNumber(object, "degree", degree) || !std::isfinite(degree) || degree < 1) {
    why = "nurbs-curve.degree 非法";
    return nullptr;
  }
  const int order = static_cast<int>(degree) + 1;
  const JsonValue* points_value = object.Find("controlPoints");
  if (points_value == nullptr || !points_value->IsArray() || points_value->items.size() < 2) {
    why = "nurbs-curve 缺 controlPoints 或少于 2 个";
    return nullptr;
  }
  const int cv_count = static_cast<int>(points_value->items.size());
  std::vector<double> weights;
  const bool rational = ReadNumberArray(object, "weights", weights);
  if (rational && static_cast<int>(weights.size()) != cv_count) {
    why = "nurbs-curve.weights 数量与控制点不一致";
    return nullptr;
  }
  ON_NurbsCurve* curve = new ON_NurbsCurve(3, rational, order, cv_count);
  for (int index = 0; index < cv_count; ++index) {
    ON_3dVector point;
    if (!ReadVec3(&points_value->items[static_cast<std::size_t>(index)], point)) {
      delete curve;
      why = "nurbs-curve 控制点不是三个有限数";
      return nullptr;
    }
    curve->SetCV(index, ON_3dPoint(point));
    if (rational) curve->SetWeight(index, weights[static_cast<std::size_t>(index)]);
  }
  std::vector<double> knots;
  if (!ReadNumberArray(object, "knots", knots)) {
    delete curve;
    why = "nurbs-curve 缺 knots";
    return nullptr;
  }
  std::vector<double> multiplicities;
  if (!ReadNumberArray(object, "multiplicities", multiplicities) ||
      multiplicities.size() != knots.size()) {
    delete curve;
    why = "nurbs-curve 的 knots/multiplicities 数量不一致";
    return nullptr;
  }
  int knot_index = 0;
  for (std::size_t index = 0; index < knots.size(); ++index) {
    const int count = static_cast<int>(multiplicities[index]);
    if (count < 1) {
      delete curve;
      why = "nurbs-curve 的节点重数必须 ≥ 1";
      return nullptr;
    }
    for (int repeat = 0; repeat < count; ++repeat) {
      if (knot_index >= curve->KnotCount()) {
        delete curve;
        why = "nurbs-curve 节点总数超过 KnotCount";
        return nullptr;
      }
      curve->SetKnot(knot_index++, knots[index]);
    }
  }
  if (knot_index != curve->KnotCount()) {
    delete curve;
    why = "nurbs-curve 节点总数与 KnotCount 不一致";
    return nullptr;
  }
  bool reversed = false;
  ReadBool(object, "reversed", reversed);
  if (reversed) curve->Reverse();
  if (!curve->IsValid()) {
    delete curve;
    why = "nurbs-curve 构造后 IsValid=false";
    return nullptr;
  }
  return curve;
}

/** 文档对象记录 → ON_Geometry；不支持的类型返回 nullptr 并写 why。 */
ON_Geometry* BuildGeometry(const JsonValue& object, std::string& why) {
  std::string kind;
  if (!ReadString(object, "kind", kind)) {
    why = "对象缺 kind";
    return nullptr;
  }
  kind = ToLower(kind);
  if (kind == "point") {
    ON_3dVector point;
    if (!ReadVec3Field(object, "point", point)) {
      why = "point 坐标非法";
      return nullptr;
    }
    return new ON_Point(point);
  }
  if (kind == "line") {
    ON_3dVector start;
    ON_3dVector end;
    if (!ReadVec3Field(object, "start", start) || !ReadVec3Field(object, "end", end)) {
      why = "line 端点非法";
      return nullptr;
    }
    return new ON_LineCurve(ON_Line(start, end));
  }
  if (kind == "polyline") {
    // bio-geo 的 polyline 字段是 `vertices`；旧交换输入可能叫 `points`，两者都认。
    const JsonValue* points = object.Find("vertices");
    if (points == nullptr || !points->IsArray()) points = object.Find("points");
    if (points == nullptr || !points->IsArray() || points->items.size() < 2) {
      why = "polyline 顶点少于 2 个";
      return nullptr;
    }
    ON_PolylineCurve* curve = new ON_PolylineCurve();
    ON_SimpleArray<ON_3dPoint>& array = curve->m_pline;
    for (const JsonValue& item : points->items) {
      ON_3dVector point;
      if (!ReadVec3(&item, point)) {
        delete curve;
        why = "polyline 顶点不是三个有限数";
        return nullptr;
      }
      array.Append(ON_3dPoint(point));
    }
    bool closed = false;
    ReadBool(object, "closed", closed);
    if (closed && array.Count() > 1 && array[0] != array[array.Count() - 1]) {
      array.Append(array[0]);
    }
    if (array.Count() < 2) {
      delete curve;
      why = "polyline 顶点不足";
      return nullptr;
    }
    return curve;
  }
  if (kind == "arc" || kind == "circle") {
    ON_3dVector center;
    ON_3dVector normal;
    ON_3dVector x_axis;
    double radius = 0;
    if (!ReadVec3Field(object, "center", center) || !ReadVec3Field(object, "normal", normal) ||
        !ReadNumber(object, "radius", radius) || !(radius > 0)) {
      why = "arc/circle 的 center/normal/radius 非法";
      return nullptr;
    }
    if (!ReadVec3Field(object, "xAxis", x_axis)) x_axis = Perpendicular(normal);
    const ON_3dVector y_axis = ON_CrossProduct(normal, x_axis);
    const ON_Plane plane(center, x_axis, y_axis);
    ON_Circle circle(plane, radius);
    double start_angle = 0.0;
    double end_angle = kTwoPi;
    if (kind == "arc") {
      if (!ReadNumber(object, "startAngle", start_angle) ||
          !ReadNumber(object, "endAngle", end_angle)) {
        why = "arc 缺 startAngle/endAngle";
        return nullptr;
      }
    }
    if (!(end_angle > start_angle) || end_angle - start_angle > kTwoPi + 1e-12) {
      why = "arc 角度区间非法（要求 0 < end-start ≤ 2π）";
      return nullptr;
    }
    ON_Arc arc(circle, ON_Interval(start_angle, end_angle));
    ON_ArcCurve* curve = new ON_ArcCurve(arc);
    bool reversed = false;
    ReadBool(object, "reversed", reversed);
    if (reversed) curve->Reverse();
    if (!curve->IsValid()) {
      delete curve;
      why = "arc 构造后 IsValid=false";
      return nullptr;
    }
    return curve;
  }
  if (kind == "ellipse") {
    ON_3dVector center;
    ON_3dVector normal;
    ON_3dVector x_axis;
    double major = 0;
    double minor = 0;
    if (!ReadVec3Field(object, "center", center) || !ReadVec3Field(object, "normal", normal) ||
        !ReadNumber(object, "majorRadius", major) || !ReadNumber(object, "minorRadius", minor) ||
        !(major > 0) || !(minor > 0) || minor > major) {
      why = "ellipse 的 center/normal/长半轴/短半轴非法";
      return nullptr;
    }
    if (!ReadVec3Field(object, "xAxis", x_axis)) x_axis = Perpendicular(normal);
    const ON_3dVector y_axis = ON_CrossProduct(normal, x_axis);
    const ON_Plane plane(center, x_axis, y_axis);
    double start_angle = 0.0;
    double end_angle = kTwoPi;
    ReadNumber(object, "startAngle", start_angle);
    ReadNumber(object, "endAngle", end_angle);
    ON_NurbsCurve* curve = BuildEllipseNurbs(plane, major, minor, start_angle, end_angle);
    if (curve == nullptr) {
      why = "ellipse 角度区间非法或 NURBS 构造失败";
      return nullptr;
    }
    bool reversed = false;
    ReadBool(object, "reversed", reversed);
    if (reversed) curve->Reverse();
    return curve;
  }
  if (kind == "nurbs-curve") {
    return BuildNurbsCurve(object, why);
  }
  if (kind == "mesh") {
    std::string positions_base64;
    std::string indices_base64;
    if (!ReadString(object, "positionsBase64", positions_base64) ||
        !ReadString(object, "indicesBase64", indices_base64)) {
      why = "mesh 缺 positionsBase64/indicesBase64";
      return nullptr;
    }
    std::vector<unsigned char> positions_bytes;
    std::vector<unsigned char> indices_bytes;
    if (!Base64Decode(positions_base64, positions_bytes) ||
        !Base64Decode(indices_base64, indices_bytes)) {
      why = "mesh base64 非法";
      return nullptr;
    }
    if (positions_bytes.size() % 12 != 0 || indices_bytes.size() % 12 != 0) {
      why = "mesh 顶点/索引字节数不是 12 的倍数";
      return nullptr;
    }
    const std::size_t vertex_count = positions_bytes.size() / 12;
    const std::size_t triangle_count = indices_bytes.size() / 12;
    ON_Mesh* mesh = new ON_Mesh(static_cast<int>(triangle_count), static_cast<int>(vertex_count), false, false);
    const float* positions = reinterpret_cast<const float*>(positions_bytes.data());
    for (std::size_t index = 0; index < vertex_count; ++index) {
      mesh->SetVertex(static_cast<int>(index),
                      ON_3fPoint(positions[index * 3], positions[index * 3 + 1],
                                 positions[index * 3 + 2]));
    }
    const unsigned int* indices = reinterpret_cast<const unsigned int*>(indices_bytes.data());
    for (std::size_t index = 0; index < triangle_count; ++index) {
      const unsigned int a = indices[index * 3];
      const unsigned int b = indices[index * 3 + 1];
      const unsigned int c = indices[index * 3 + 2];
      if (a >= vertex_count || b >= vertex_count || c >= vertex_count) {
        delete mesh;
        why = "mesh 索引越界";
        return nullptr;
      }
      mesh->SetTriangle(static_cast<int>(index), static_cast<int>(a), static_cast<int>(b),
                        static_cast<int>(c));
    }
    if (!mesh->IsValid()) {
      delete mesh;
      why = "mesh IsValid=false";
      return nullptr;
    }
    return mesh;
  }
  why = "不支持写回的几何类型 kind=" + kind;
  return nullptr;
}

}  // namespace

/* ─────────────────────────── 主流程 ─────────────────────────── */

namespace {

struct WriteDocOptions {
  std::string input;
  std::string output;
  bool has_units = false;
  ON::LengthUnitSystem units = ON::LengthUnitSystem::Meters;
};

void EmitWriteDocSummary(const std::string& out, long long objects, long long block_definitions,
                         long long block_instances, long long groups, long long user_strings,
                         long long user_data_opaque, long long skipped, long long selection_sets,
                         long long elapsed_ms, long long file_bytes,
                         const std::vector<std::string>& warnings) {
  std::string line = "{";
  AppendStringField(line, "type", "write-doc-done");
  AppendStringField(line, "out", out);
  AppendIntegerField(line, "objects", objects);
  AppendIntegerField(line, "blockDefinitions", block_definitions);
  AppendIntegerField(line, "blockInstances", block_instances);
  AppendIntegerField(line, "groups", groups);
  AppendIntegerField(line, "userStrings", user_strings);
  AppendIntegerField(line, "userDataOpaque", user_data_opaque);
  AppendIntegerField(line, "skippedObjects", skipped);
  AppendIntegerField(line, "selectionSets", selection_sets);
  AppendIntegerField(line, "elapsedMs", elapsed_ms);
  AppendIntegerField(line, "fileBytes", file_bytes);
  AppendKey(line, "warnings");
  line += '[';
  for (std::size_t index = 0; index < warnings.size(); ++index) {
    if (index != 0) line += ',';
    AppendString(line, warnings[index]);
  }
  line += ']';
  line += '}';
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

}  // namespace

int RunWriteDocCli(int argc, char** argv) {
  WriteDocOptions options;
  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index] == nullptr ? std::string() : std::string(argv[index]);
    if (argument == "--write-doc") {
      if (index + 1 >= argc) {
        LogError("--write-doc 需要一个 JSON 文件路径或 -");
        return kExitHardFailure;
      }
      options.input = argv[++index] == nullptr ? std::string() : std::string(argv[index]);
    } else if (argument.rfind("--write-doc=", 0) == 0) {
      options.input = argument.substr(std::strlen("--write-doc="));
    } else if (argument == "--out") {
      if (index + 1 >= argc) {
        LogError("--out 需要一个输出路径");
        return kExitHardFailure;
      }
      options.output = argv[++index] == nullptr ? std::string() : std::string(argv[index]);
    } else if (argument.rfind("--out=", 0) == 0) {
      options.output = argument.substr(std::strlen("--out="));
    } else if (argument == "--units") {
      if (index + 1 >= argc) {
        LogError("--units 需要一个单位名");
        return kExitHardFailure;
      }
      ++index;
      options.has_units = true;
      // 与 write-brep 同口径的少量单位；写回 bio 文档默认 m。
      const std::string unit = argv[index] == nullptr ? "" : std::string(argv[index]);
      if (unit == "mm") options.units = ON::LengthUnitSystem::Millimeters;
      else if (unit == "cm") options.units = ON::LengthUnitSystem::Centimeters;
      else if (unit == "in") options.units = ON::LengthUnitSystem::Inches;
      else if (unit == "ft") options.units = ON::LengthUnitSystem::Feet;
      else options.units = ON::LengthUnitSystem::Meters;
    } else if (!argument.empty() && argument[0] == '-') {
      LogError("未知参数：" + argument + "（--write-doc 只接受 --write-doc/--out/--units）");
      return kExitHardFailure;
    } else if (options.input.empty()) {
      options.input = argument;
    } else {
      LogError("多余的位置参数：" + argument);
      return kExitHardFailure;
    }
  }
  if (options.input.empty() || options.output.empty()) {
    LogError("用法：3dm-sidecar --write-doc <document.json> --out <file.3dm> [--units m]");
    return kExitHardFailure;
  }

  const auto started = std::chrono::steady_clock::now();
  std::string content;
  std::string error;
  if (options.input == "-") {
    char buffer[65536];
    std::size_t read = 0;
    while ((read = std::fread(buffer, 1, sizeof(buffer), stdin)) > 0) {
      content.append(buffer, read);
    }
  } else if (!ReadWholeFile(options.input, content, error)) {
    LogError(error);
    return kExitHardFailure;
  }

  JsonValue document;
  if (!ParseJson(content, document, error) || !document.IsObject()) {
    LogError("输入不是合法的 JSON 对象：" + error);
    return kExitHardFailure;
  }
  const JsonValue* objects = document.Find("objects");
  if (objects == nullptr || !objects->IsArray()) {
    LogError("输入缺 objects 数组（需要 bio-arch 文档）");
    return kExitHardFailure;
  }

  std::vector<std::string> warnings;
  ONX_Model model;
  model.m_settings.m_ModelUnitsAndTolerances.m_unit_system = ON_UnitSystem(options.units);
  double tolerance = 1e-6;
  ReadNumber(document, "tolerance", tolerance);
  if (!(tolerance > 0)) tolerance = 1e-6;
  model.m_settings.m_ModelUnitsAndTolerances.SetAbsoluteTolerance(tolerance);
  model.m_settings.m_PageUnitsAndTolerances = model.m_settings.m_ModelUnitsAndTolerances;

  /* 图层：父先于子，bio ly-N → 3dm 图层 index。 */
  std::map<std::string, int> layer_index;
  long long layer_user_strings = 0;
  const JsonValue* layers = document.Find("layers");
  std::vector<const JsonValue*> layer_records;
  if (layers != nullptr && layers->IsArray()) {
    for (const JsonValue& layer : layers->items) {
      if (layer.IsObject()) layer_records.push_back(&layer);
    }
  }
  if (layer_records.empty()) {
    const int index = model.AddDefaultLayer(L"Default", ON_Color::Black);
    if (index < 0) {
      LogError("无法添加默认图层");
      return kExitHardFailure;
    }
    layer_index["ly-1"] = index;
  } else {
    std::vector<std::string> ids;
    std::map<std::string, std::size_t> index_by_id;
    std::map<std::string, ON_UUID> uuid_by_id;
    for (std::size_t index = 0; index < layer_records.size(); ++index) {
      std::string id;
      ReadString(*layer_records[index], "id", id);
      if (id.empty()) id = "ly-" + std::to_string(index + 1);
      ids.push_back(id);
      index_by_id.emplace(id, index);
      ON_UUID uuid;
      ON_CreateUuid(uuid);
      uuid_by_id.emplace(id, uuid);
    }
    // 父先于子：手工拓扑序（父缺失时按根层）。
    std::vector<std::size_t> ordered;
    std::vector<int> state(layer_records.size(), 0);
    for (std::size_t start = 0; start < layer_records.size(); ++start) {
      std::vector<std::size_t> stack{start};
      while (!stack.empty()) {
        const std::size_t current = stack.back();
        if (state[current] == 0) {
          state[current] = 1;
          std::string parent;
          ReadString(*layer_records[current], "parentId", parent);
          const auto found = index_by_id.find(parent);
          if (found != index_by_id.end() && state[found->second] == 0) {
            stack.push_back(found->second);
            continue;
          }
        }
        stack.pop_back();
        if (state[current] != 2) {
          state[current] = 2;
          ordered.push_back(current);
        }
      }
    }
    for (const std::size_t index : ordered) {
      const JsonValue& record = *layer_records[index];
      ON_Layer layer;
      std::string name;
      ReadString(record, "name", name);
      layer.SetName(ON_wString(name.empty() ? ("Layer " + std::to_string(index + 1)).c_str()
                                              : name.c_str()));
      std::string color;
      if (ReadString(record, "color", color)) {
        ON_Color parsed;
        if (ParseColor(color, parsed)) layer.SetColor(parsed);
      }
      bool visible = true;
      bool locked = false;
      ReadBool(record, "visible", visible);
      ReadBool(record, "locked", locked);
      layer.SetVisible(visible);
      layer.SetLocked(locked);
      std::string parent;
      ReadString(record, "parentId", parent);
      const auto parent_found = uuid_by_id.find(parent);
      if (parent_found != uuid_by_id.end()) layer.SetParentLayerId(parent_found->second);
      if (layer.SetId(uuid_by_id[ids[index]])) {
        // ok
      }
      std::vector<std::pair<std::string, std::string>> unused;
      (void)unused;
      ReadUserStrings(record, layer);
      const JsonValue* user_strings = record.Find("userStrings");
      if (user_strings != nullptr && user_strings->IsObject()) {
        layer_user_strings += static_cast<long long>(user_strings->members.size());
      }
      const ON_ModelComponentReference reference = model.AddModelComponent(layer, false);
      const ON_ModelComponent* component = reference.ModelComponent();
      if (component == nullptr) {
        warnings.push_back("图层「" + name + "」加入 3dm 失败，已跳过");
        continue;
      }
      layer_index[ids[index]] = component->Index();
    }
  }

  /* 块定义：先建 id/guid，再按依赖顺序导入内嵌几何。 */
  const JsonValue* object_array = objects;
  std::vector<const JsonValue*> definition_records;
  std::vector<const JsonValue*> top_records;
  std::vector<const JsonValue*> instance_records;
  for (const JsonValue& object : object_array->items) {
    if (!object.IsObject()) continue;
    std::string kind;
    ReadString(object, "kind", kind);
    kind = ToLower(kind);
    if (kind == "block-definition") definition_records.push_back(&object);
    else if (kind == "block-instance") instance_records.push_back(&object);
    else top_records.push_back(&object);
  }
  std::map<std::string, ON_UUID> definition_guid;
  std::map<std::string, ON_InstanceDefinition> definition_components;
  for (const JsonValue* record : definition_records) {
    std::string id;
    std::string name;
    ReadString(*record, "id", id);
    ReadString(*record, "name", name);
    if (id.empty()) continue;
    ON_UUID uuid;
    ON_CreateUuid(uuid);
    definition_guid[id] = uuid;
    ON_InstanceDefinition definition;
    definition.SetId(uuid);
    definition.SetName(ON_wString((name.empty() ? id : name).c_str()));
    std::string description;
    ReadString(*record, "description", description);
    if (!description.empty()) definition.SetDescription(ON_wString(description.c_str()));
    definition_components.emplace(id, definition);
  }

  long long block_instances = 0;
  long long skipped_objects = 0;
  long long user_data_opaque = 0;
  long long user_data_unsupported = 0;
  long long user_strings = layer_user_strings;
  std::set<std::string> built_definitions;
  bool progress = true;
  while (progress) {
    progress = false;
    for (const JsonValue* record : definition_records) {
      std::string id;
      ReadString(*record, "id", id);
      if (id.empty() || built_definitions.count(id) != 0) continue;
      const JsonValue* inner_objects = record->Find("objects");
      if (inner_objects == nullptr || !inner_objects->IsArray()) continue;
      // 嵌套定义必须先建（否则实例只能悬空）；这里先检查依赖是否已 build。
      bool blocked = false;
      for (const JsonValue& inner : inner_objects->items) {
        std::string kind;
        ReadString(inner, "kind", kind);
        if (ToLower(kind) != "block-instance") continue;
        std::string ref;
        ReadString(inner, "definitionId", ref);
        if (!ref.empty() && built_definitions.count(ref) == 0) blocked = true;
      }
      if (blocked) continue;

      ON_InstanceDefinition definition = definition_components[id];
      if (!ReadUserStrings(*record, definition)) {
        warnings.push_back("块定义「" + id + "」的用户字符串非法，已忽略");
      }
      const JsonValue* definition_user_strings = record->Find("userStrings");
      if (definition_user_strings != nullptr && definition_user_strings->IsObject()) {
        user_strings += static_cast<long long>(definition_user_strings->members.size());
      }
      std::vector<ON_UUID> geometry_ids;
      long long definition_objects = 0;
      for (const JsonValue& inner : inner_objects->items) {
        std::string kind;
        ReadString(inner, "kind", kind);
        const bool is_instance = ToLower(kind) == "block-instance";
        ON_Geometry* geometry = nullptr;
        if (is_instance) {
          std::string ref;
          ReadString(inner, "definitionId", ref);
          const auto parent = definition_guid.find(ref);
          if (parent == definition_guid.end()) {
            warnings.push_back("块定义「" + id + "」的嵌套实例引用了未知定义 " + ref + "，已跳过");
            ++skipped_objects;
            continue;
          }
          ON_InstanceRef* reference = new ON_InstanceRef();
          reference->m_instance_definition_uuid = parent->second;
          double identity[16] = {1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1};
          const JsonValue* transform = inner.Find("transform");
          if (transform != nullptr && transform->IsArray() && transform->items.size() == 16) {
            for (int row = 0; row < 4; ++row) {
              for (int column = 0; column < 4; ++column) {
                const JsonValue& value = transform->items[static_cast<std::size_t>(row * 4 + column)];
                if (value.IsNumber() && std::isfinite(value.number)) {
                  identity[row * 4 + column] = value.number;
                }
              }
            }
          }
          for (int row = 0; row < 4; ++row) {
            for (int column = 0; column < 4; ++column) {
              reference->m_xform.m_xform[row][column] = identity[row * 4 + column];
            }
          }
          geometry = reference;
          ++block_instances;
        } else {
          std::string why;
          geometry = BuildGeometry(inner, why);
          if (geometry == nullptr) {
            warnings.push_back("块定义「" + id + "」的对象跳过：" + why);
            ++skipped_objects;
            continue;
          }
        }
        ON_3dmObjectAttributes* attributes = new ON_3dmObjectAttributes();
        attributes->SetMode(ON::idef_object);
        std::string layer_id;
        ReadString(inner, "layerId", layer_id);
        const auto layer = layer_index.find(layer_id);
        if (layer != layer_index.end()) attributes->m_layer_index = layer->second;
        std::string name;
        if (ReadString(inner, "name", name) && !name.empty()) {
          attributes->m_name = ON_wString(name.c_str());
        }
        const JsonValue* inner_style = inner.Find("style");
        if (name.empty() && inner_style != nullptr && inner_style->IsObject()) {
          ReadString(*inner_style, "name", name);
          if (!name.empty()) attributes->m_name = ON_wString(name.c_str());
        }
        ON_UUID geometry_uuid;
        ON_CreateUuid(geometry_uuid);
        attributes->m_uuid = geometry_uuid;
        if (!ReadUserStrings(inner, *attributes)) {
          warnings.push_back("块定义「" + id + "」的用户字符串非法，已忽略");
        }
        ReadUserData(inner, *attributes, user_data_opaque, user_data_unsupported);
        const JsonValue* user_strings_value = inner.Find("userStrings");
        if (user_strings_value != nullptr && user_strings_value->IsObject()) {
          user_strings += static_cast<long long>(user_strings_value->members.size());
        }
        const ON_ModelComponentReference reference =
            model.AddManagedModelGeometryComponent(geometry, attributes, false);
        if (reference.IsEmpty()) {
          delete geometry;
          delete attributes;
          warnings.push_back("块定义「" + id + "」的对象加入模型失败，已跳过");
          ++skipped_objects;
          continue;
        }
        geometry_ids.push_back(geometry_uuid);
        ++definition_objects;
      }
      if (definition_objects == 0) {
        warnings.push_back("块定义「" + id + "」没有可写回的几何，已跳过");
        ++skipped_objects;
        built_definitions.insert(id);
        progress = true;
        continue;
      }
      ON_SimpleArray<ON_UUID> geometry_id_list;
      for (const ON_UUID& geometry_id : geometry_ids) geometry_id_list.Append(geometry_id);
      definition.SetInstanceGeometryIdList(geometry_id_list);
      const ON_ModelComponentReference reference = model.AddModelComponent(definition, false);
      if (reference.IsEmpty()) {
        warnings.push_back("块定义「" + id + "」加入 3dm 失败，已跳过");
      }
      built_definitions.insert(id);
      progress = true;
    }
  }

  // 嵌套成环/依赖永远不满足时不会写任何定义；明确告警而不是静默产出空块表。
  for (const JsonValue* record : definition_records) {
    std::string id;
    ReadString(*record, "id", id);
    if (id.empty() || built_definitions.count(id) != 0) continue;
    warnings.push_back("块定义「" + id + "」未能写回：嵌套依赖成环或引用了不存在的定义");
    ++skipped_objects;
  }

  /* 组：先建表拿到 index；成员关系要写进对象属性。 */
  const JsonValue* group_values = document.Find("groups");
  std::map<std::string, int> group_index;
  std::vector<std::pair<std::string, std::vector<std::string>>> group_members;
  if (group_values != nullptr && group_values->IsArray()) {
    for (const JsonValue& group : group_values->items) {
      if (!group.IsObject()) continue;
      std::string id;
      std::string name;
      ReadString(group, "id", id);
      ReadString(group, "name", name);
      ON_Group component;
      ON_UUID uuid;
      ON_CreateUuid(uuid);
      component.SetId(uuid);
      component.SetName(ON_wString((name.empty() ? id : name).c_str()));
      const ON_ModelComponentReference reference = model.AddModelComponent(component, false);
      const ON_ModelComponent* added = reference.ModelComponent();
      if (added == nullptr) {
        warnings.push_back("组「" + name + "」加入 3dm 失败，已跳过");
        continue;
      }
      group_index[id] = added->Index();
      std::vector<std::string> members;
      const JsonValue* object_ids = group.Find("objectIds");
      if (object_ids != nullptr && object_ids->IsArray()) {
        for (const JsonValue& member : object_ids->items) {
          if (member.IsString()) members.push_back(member.text);
        }
      }
      group_members.emplace_back(id, std::move(members));
    }
  }
  std::map<std::string, std::vector<int>> groups_by_object;
  for (const auto& entry : group_members) {
    const auto found = group_index.find(entry.first);
    if (found == group_index.end()) continue;
    for (const std::string& object_id : entry.second) {
      groups_by_object[object_id].push_back(found->second);
    }
  }

  /* 顶层几何（含块实例）。 */
  std::map<std::string, ON_UUID> top_object_uuid;
  long long written_objects = 0;
  auto add_top_object = [&](const JsonValue& object) -> bool {
    std::string kind;
    ReadString(object, "kind", kind);
    const std::string normalized = ToLower(kind);
    ON_Geometry* geometry = nullptr;
    if (normalized == "block-instance") {
      std::string ref;
      ReadString(object, "definitionId", ref);
      const auto definition = definition_guid.find(ref);
      if (definition == definition_guid.end() || built_definitions.count(ref) == 0) {
        warnings.push_back("块实例引用的定义 " + ref + " 没有写回，已跳过该实例");
        ++skipped_objects;
        return false;
      }
      ON_InstanceRef* reference = new ON_InstanceRef();
      reference->m_instance_definition_uuid = definition->second;
      const JsonValue* transform = object.Find("transform");
      if (transform != nullptr && transform->IsArray() && transform->items.size() == 16) {
        for (int row = 0; row < 4; ++row) {
          for (int column = 0; column < 4; ++column) {
            const JsonValue& value = transform->items[static_cast<std::size_t>(row * 4 + column)];
            if (value.IsNumber() && std::isfinite(value.number)) {
              reference->m_xform.m_xform[row][column] = value.number;
            }
          }
        }
      }
      geometry = reference;
      ++block_instances;
    } else {
      std::string why;
      geometry = BuildGeometry(object, why);
      if (geometry == nullptr) {
        warnings.push_back("对象 " + normalized + " 跳过：" + why);
        ++skipped_objects;
        return false;
      }
    }
    ON_3dmObjectAttributes* attributes = new ON_3dmObjectAttributes();
    std::string layer_id;
    ReadString(object, "layerId", layer_id);
    const auto layer = layer_index.find(layer_id);
    if (layer != layer_index.end()) attributes->m_layer_index = layer->second;
    std::string name;
    if (ReadString(object, "name", name) && !name.empty()) {
      attributes->m_name = ON_wString(name.c_str());
    }
    const JsonValue* style = object.Find("style");
    if (name.empty() && style != nullptr && style->IsObject()) {
      ReadString(*style, "name", name);
      if (!name.empty()) attributes->m_name = ON_wString(name.c_str());
    }
    if (style != nullptr && style->IsObject()) {
      std::string color;
      if (ReadString(*style, "color", color)) {
        ON_Color parsed;
        if (ParseColor(color, parsed)) {
          attributes->m_color = parsed;
          attributes->SetColorSource(ON::color_from_object);
        }
      }
      bool visible = true;
      if (ReadBool(*style, "visible", visible) && !visible) attributes->SetVisible(false);
      bool locked = false;
      if (ReadBool(*style, "locked", locked) && locked) attributes->SetMode(ON::locked_object);
    }
    std::string object_id;
    ReadString(object, "id", object_id);
    const auto groups = groups_by_object.find(object_id);
    if (groups != groups_by_object.end()) {
      for (const int index : groups->second) attributes->AddToGroup(index);
    }
    if (!ReadUserStrings(object, *attributes)) {
      warnings.push_back("对象 " + normalized + " 的用户字符串非法，已忽略");
    }
    ReadUserData(object, *attributes, user_data_opaque, user_data_unsupported);
    const JsonValue* user_strings_value = object.Find("userStrings");
    if (user_strings_value != nullptr && user_strings_value->IsObject()) {
      user_strings += static_cast<long long>(user_strings_value->members.size());
    }
    ON_UUID geometry_uuid;
    ON_CreateUuid(geometry_uuid);
    attributes->m_uuid = geometry_uuid;
    const ON_ModelComponentReference reference =
        model.AddManagedModelGeometryComponent(geometry, attributes, false);
    if (reference.IsEmpty()) {
      delete geometry;
      delete attributes;
      warnings.push_back("对象 " + normalized + " 加入模型失败，已跳过");
      ++skipped_objects;
      return false;
    }
    if (!object_id.empty()) top_object_uuid[object_id] = geometry_uuid;
    ++written_objects;
    return true;
  };
  for (const JsonValue* record : top_records) add_top_object(*record);
  for (const JsonValue* record : instance_records) add_top_object(*record);

  /* 文档级用户字符串。 */
  const JsonValue* document_strings = document.Find("userStrings");
  long long document_user_string_count = 0;
  if (document_strings != nullptr && document_strings->IsObject()) {
    for (const auto& entry : document_strings->members) {
      if (entry.first.empty() || !entry.second.IsString()) continue;
      if (model.SetDocumentUserString(ON_wString(entry.first.c_str()),
                                      ON_wString(entry.second.text.c_str()))) {
        ++document_user_string_count;
      }
    }
  }
  user_strings += document_user_string_count;

  const JsonValue* selection_sets = document.Find("selectionSets");
  long long selection_set_count =
      selection_sets != nullptr && selection_sets->IsArray()
          ? static_cast<long long>(selection_sets->items.size())
          : 0;
  if (selection_set_count > 0) {
    warnings.push_back(
        "文档有 " + std::to_string(selection_set_count) +
        " 个命名选择集：3dm 不存储选择集（OpenNURBS 无公开 API），已跳过（不伪造）");
  }

  if (!AtomicWrite(options.output, model, error)) {
    LogError(error);
    return kExitHardFailure;
  }
  long long file_bytes = 0;
  {
    std::FILE* file = std::fopen(options.output.c_str(), "rb");
    if (file != nullptr) {
      std::fseek(file, 0, SEEK_END);
      file_bytes = std::ftell(file);
      std::fclose(file);
    }
  }
  const long long elapsed_ms = static_cast<long long>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now() - started)
          .count());
  EmitWriteDocSummary(options.output, written_objects,
                      static_cast<long long>(built_definitions.size()), block_instances,
                      static_cast<long long>(group_index.size()), user_strings,
                      user_data_opaque, skipped_objects, selection_set_count, elapsed_ms,
                      file_bytes, warnings);
  return 0;
}

}  // namespace bio3dm
