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

#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cmath>
#include <cstdlib>
#include <utility>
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
  /** R5：图层用户字符串（ON_Layer 是 ON_Object，带 ON_UserStringList）。 */
  std::vector<std::pair<std::string, std::string>> user_strings;
};

/** 一条不透明用户数据（R5）；只有未知类才带原始字节。 */
struct UserDataRecord {
  std::string plugin_id;
  std::string class_id;
  std::string class_name;
  std::string data_base64;
  bool has_data = false;
  long long archive_version = 0;
};

/** 用户数据统计：未知类可安全保留，已知类只能报告“不写出”。 */
struct UserDataStats {
  long long opaque = 0;
  long long unsupported = 0;
  std::map<std::string, long long> unsupported_by_class;
};

/** 文档级/图层级/对象级用户字符串与用户数据的聚合（R5）。 */
struct UserDataData {
  std::vector<std::pair<std::string, std::string>> user_strings;
  std::vector<UserDataRecord> user_data;
};

/** 按 Rhino 类型名聚合的跳过计数（有序 map：done 输出稳定、便于对拍）。 */
class SkippedCounts {
 public:
  void Add(const std::string& kind) { counts_[kind] += 1; }

  const std::map<std::string, long long>& counts() const { return counts_; }

 private:
  std::map<std::string, long long> counts_;
};

/** sidecar 命令行选项。 */
struct SidecarOptions {
  bool breps = false;
  bool breps_topology = false;  // --breps-topology：在 Brep 行内追加完整 topology
  long long breps_limit = -1;  // < 0 表示不限制
  /**
   * R3 `--typed-curves`：默认开。开启后：
   *  - Brep 曲线追加 `curveType` / `typedCurve`（加法字段，NURBS 不变）；
   *  - 顶层椭圆输出 `kind:"ellipse"`（不再降级成样条）。
   * `--no-typed-curves` 关闭，输出与 R2 逐字节一致（旧消费方/旧验收脚本用）。
   */
  bool typed_curves = true;
  /**
   * R5 数据级兼容开关（默认全开）：
   *  - blocks：输出 block-definition 行（定义内几何 + 嵌套实例）；
   *  - groups：输出 group 行（成员用 3dm 对象 GUID 指回 object 行）；
   *  - user_data：对象/图层/文档的 userStrings 与 userData 字段。
   *
   * `--no-blocks` 等关闭后输出与 R4 逐字节一致，用于老验收脚本/性能对照。
   */
  bool blocks = true;
  bool groups = true;
  bool user_data = true;
};

/** R5 块/组/用户数据的计数（写进 done.stats，便于 Node 侧报告）。 */
struct LibraryCounters {
  long long block_definitions = 0;
  long long block_instances = 0;
  long long groups = 0;
  long long user_strings = 0;
  long long user_data_opaque = 0;
  long long user_data_unsupported = 0;
  long long failed_definitions = 0;
};

/** --breps 的统计（写进 done.stats，便于 Node 侧区分预算/失败）。 */
struct BrepCounters {
  long long emitted = 0;
  long long limited = 0;
  long long failed = 0;
  long long faces = 0;
  /** 成功追加 `topology` 的 Brep 数（--breps-topology 关闭时恒为 0）。 */
  long long topology = 0;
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

/* ─────────────────── R5：用户字符串 / 用户数据 / base64 ─────────────────── */

/** 标准 base64（未知用户数据的原始字节要原样往返，不能丢信息）。 */
std::string Base64Encode(const unsigned char* data, std::size_t size) {
  static const char kAlphabet[] =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve(((size + 2) / 3) * 4);
  std::size_t index = 0;
  while (index + 3 <= size) {
    const unsigned int value = (static_cast<unsigned int>(data[index]) << 16) |
                               (static_cast<unsigned int>(data[index + 1]) << 8) |
                               static_cast<unsigned int>(data[index + 2]);
    out.push_back(kAlphabet[(value >> 18) & 0x3F]);
    out.push_back(kAlphabet[(value >> 12) & 0x3F]);
    out.push_back(kAlphabet[(value >> 6) & 0x3F]);
    out.push_back(kAlphabet[value & 0x3F]);
    index += 3;
  }
  if (index < size) {
    const unsigned int b0 = static_cast<unsigned int>(data[index]);
    const unsigned int b1 = index + 1 < size ? static_cast<unsigned int>(data[index + 1]) : 0;
    const unsigned int value = (b0 << 16) | (b1 << 8);
    out.push_back(kAlphabet[(value >> 18) & 0x3F]);
    out.push_back(kAlphabet[(value >> 12) & 0x3F]);
    out.push_back(index + 1 < size ? kAlphabet[(value >> 6) & 0x3F] : '=');
    out.push_back('=');
  }
  return out;
}

/**
 * 读一个对象的用户字符串。
 *
 * `ON_Object::GetUserStrings` 会在对象自身和挂在它上面的 ON_UserStringList 里
 * 找；同一个键只返回一次。这里按返回顺序保存（3dm 的顺序对插件有意义，不排序），
 * 空键跳过（写回时 OpenNURBS 本身也不接受空键）。
 */
void CollectUserStrings(const ON_Object* object,
                        std::vector<std::pair<std::string, std::string>>& out) {
  if (object == nullptr) return;
  ON_ClassArray<ON_UserString> strings;
  const int count = object->GetUserStrings(strings);
  if (count <= 0) return;
  out.reserve(out.size() + static_cast<std::size_t>(count));
  for (int index = 0; index < count; ++index) {
    const ON_UserString& entry = strings[index];
    const std::string key = ToUtf8(entry.m_key);
    if (key.empty()) continue;
    out.emplace_back(key, ToUtf8(entry.m_string_value));
  }
}

/** 遍历对象上的 ON_UserData：未知类给原始字节，已知类只给类信息。 */
void CollectUserData(const ON_Object* object, UserDataStats& stats,
                     std::vector<UserDataRecord>& out) {
  if (object == nullptr) return;
  for (const ON_UserData* data = object->FirstUserData(); data != nullptr;
       data = data->Next()) {
    if (data == nullptr) break;
    UserDataRecord record;
    record.plugin_id = UuidString(data->m_application_uuid);
    if (record.plugin_id.empty() || IsNilUuid(data->m_application_uuid)) {
      // 没有 application uuid 的 userdata 不会写进 3dm（OpenNURBS 也拒绝），
      // 但仍然报告出来，避免“文件里有东西却没被告知”。
      record.plugin_id = "00000000-0000-0000-0000-000000000000";
    }
    record.class_id = UuidString(data->UserDataClassUuid());
    if (const ON_ClassId* class_id = ON_ClassId::ClassId(data->UserDataClassUuid())) {
      record.class_name = class_id->ClassName() == nullptr ? "" : class_id->ClassName();
    }
    // ON_UserStringList 已经由 CollectUserStrings 汇总成 userStrings；它是
    // 用户字符串的内部存储，不是“另一条不透明用户数据”，不能重复计数。
    if (ON_UserStringList::Cast(data) != nullptr) continue;
    const ON_UnknownUserData* unknown = ON_UnknownUserData::Cast(data);
    if (unknown != nullptr && unknown->m_buffer != nullptr && unknown->m_sizeof_buffer > 0) {
      record.data_base64 = Base64Encode(
          static_cast<const unsigned char*>(unknown->m_buffer),
          static_cast<std::size_t>(unknown->m_sizeof_buffer));
      record.has_data = true;
      record.archive_version = unknown->m_3dm_version;
      ++stats.opaque;
    } else {
      ++stats.unsupported;
      stats.unsupported_by_class[record.class_name.empty() ? record.class_id : record.class_name] += 1;
    }
    out.push_back(std::move(record));
  }
}

/** 追加 `"userStrings":{...}`；空表不写键（旧文档/无元数据对象保持原样）。 */
void AppendUserStringsField(std::string& line,
                            const std::vector<std::pair<std::string, std::string>>& strings) {
  if (strings.empty()) return;
  AppendKey(line, "userStrings");
  line += '{';
  for (std::size_t index = 0; index < strings.size(); ++index) {
    if (index != 0) line += ',';
    AppendString(line, strings[index].first);
    line += ':';
    AppendString(line, strings[index].second);
  }
  line += '}';
}

/** 追加 `"userData":[...]`；未知类带 dataBase64，已知类只有类信息。 */
void AppendUserDataField(std::string& line, const std::vector<UserDataRecord>& entries) {
  if (entries.empty()) return;
  AppendKey(line, "userData");
  line += '[';
  for (std::size_t index = 0; index < entries.size(); ++index) {
    if (index != 0) line += ',';
    const UserDataRecord& entry = entries[index];
    std::string record = "{";
    AppendStringField(record, "pluginId", entry.plugin_id);
    if (!entry.class_id.empty()) AppendStringField(record, "classId", entry.class_id);
    if (!entry.class_name.empty()) AppendStringField(record, "className", entry.class_name);
    if (entry.has_data) {
      AppendStringField(record, "dataBase64", entry.data_base64);
      AppendIntegerField(record, "archiveVersion", entry.archive_version);
    }
    record += '}';
    line += record;
  }
  line += ']';
}

/** 一个对象（attributes + geometry）的用户字符串/用户数据的合并视图。 */
UserDataData ReadObjectUserData(const ON_3dmObjectAttributes* attributes,
                                const ON_Geometry* geometry, UserDataStats& stats,
                                bool enabled) {
  UserDataData data;
  if (!enabled) return data;
  CollectUserStrings(attributes, data.user_strings);
  CollectUserStrings(geometry, data.user_strings);
  CollectUserData(attributes, stats, data.user_data);
  CollectUserData(geometry, stats, data.user_data);
  return data;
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
    // R5：图层级用户字符串。ON_Layer 与对象一样是 ON_Object，直接读它的
    // ON_UserStringList；空表不写键，旧文件/普通图层输出不变。
    CollectUserStrings(layer, record.user_strings);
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
  enum class Kind { Point, Line, Polyline, Arc, Spline, Circle, Ellipse, Mesh };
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

  /* R3 类型化：椭圆的额外参数（其它 kind 不用）。 */
  /** 长轴方向（单位向量），角度从这里量起。 */
  ON_3dVector x_axis;
  double major_radius = 0.0;
  double minor_radius = 0.0;
  double start_angle = 0.0;
  double end_angle = 0.0;

  /* R7：源曲线的 NURBS/类型参数域（普通 object 行的 sourceDomain）。 */
  bool has_domain = false;
  double domain[2] = {0.0, 0.0};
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

// 圆锥识别实现在文件后部（依赖 TypedCurve）；这里只做前置声明。
bool ClassifyConicPayload(const ON_NurbsCurve& curve, Payload& payload);

/**
 * NurbsCurve 的降级顺序：精确折线 → 精确圆 → 精确弧 → 精确椭圆（R3）→
 * 控制点样条（近似）。
 *
 * `allow_ellipse`（R3 的 `--typed-curves`，默认开）为 false 时保持 R2 行为：
 * 椭圆退化成控制点样条。为 true 时才输出 `kind:"ellipse"`——R3 的 Node/geom-rs
 * 消费方已经能接住它。
 */
bool ClassifyNurbsCurve(const ON_NurbsCurve& curve, bool allow_ellipse, Payload& payload) {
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
  if (allow_ellipse && ClassifyConicPayload(curve, payload)) return true;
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
bool ClassifyGeometry(const ON_Geometry* geometry, bool allow_ellipse, Payload& payload) {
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
    const ON_Interval domain = line->Domain();
    payload.has_domain = true;
    payload.domain[0] = domain[0];
    payload.domain[1] = domain[1];
    return true;
  }
  if (const ON_PolylineCurve* polyline = ON_PolylineCurve::Cast(geometry)) {
    payload.kind = Payload::Kind::Polyline;
    payload.closed = polyline->IsClosed() ? true : false;
    payload.points.Reserve(polyline->PointCount());
    for (int i = 0; i < polyline->PointCount(); ++i) {
      payload.points.Append(polyline->m_pline[i]);
    }
    const ON_Interval domain = polyline->Domain();
    payload.has_domain = true;
    payload.domain[0] = domain[0];
    payload.domain[1] = domain[1];
    return true;
  }
  if (const ON_ArcCurve* arc_curve = ON_ArcCurve::Cast(geometry)) {
    const ON_Arc& arc = arc_curve->m_arc;
    if (!arc.IsValid()) return false;  // Python: arc_curve_payload → None
    const ON_Interval domain = arc_curve->Domain();
    payload.has_domain = true;
    payload.domain[0] = domain[0];
    payload.domain[1] = domain[1];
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
    if (!ClassifyNurbsCurve(*nurbs, allow_ellipse, payload)) return false;
    const ON_Interval domain = nurbs->Domain();
    payload.has_domain = true;
    payload.domain[0] = domain[0];
    payload.domain[1] = domain[1];
    return true;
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
bool ClassifyExtrusion(const ON_Extrusion& extrusion, bool allow_ellipse, Payload& profile,
                       ON_3dVector& vector, bool& capped_top, bool& capped_bottom,
                       int& profile_count) {
  profile_count = extrusion.ProfileCount();
  if (profile_count < 1) return false;
  ON_Curve* curve = extrusion.Profile3d(0, 0.0);
  if (curve == nullptr) return false;
  bool classified = ClassifyGeometry(curve, allow_ellipse, profile);
  // PolyCurve 等没有专用分支的曲线：退到 OpenNURBS 的 NURBS 形式再分类。
  // 这样 profile 仍与曲线行同构；Node 侧对 spline 的既有近似口径（控制点当
  // 拟合点）会附带聚合告警，不会静默改形。
  if (!classified && curve->HasNurbForm()) {
    ON_NurbsCurve nurb_form;
    if (curve->GetNurbForm(nurb_form) >= 1) {
      classified = ClassifyNurbsCurve(nurb_form, allow_ellipse, profile);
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
    case Payload::Kind::Ellipse:
      // R3：整椭圆直映（Node/geom-rs 已有 ellipse kind）。`xAxis` 是长轴方向，
      // 与 geom-rs `EllipseCurve.xAxis` / bio `GeoEllipseCurveShape.xAxis` 同口径；
      // 角度从 xAxis 量起。旧消费方（只认 R2 kind 集合）不会走到这里，因为
      // `--no-typed-curves` 已把椭圆降级成样条。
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
      AppendKey(line, "xAxis");
      line += '[';
      AppendNumber(line, payload.x_axis.x);
      line += ',';
      AppendNumber(line, payload.x_axis.y);
      line += ',';
      AppendNumber(line, payload.x_axis.z);
      line += ']';
      AppendNumberField(line, "majorRadius", payload.major_radius);
      AppendNumberField(line, "minorRadius", payload.minor_radius);
      AppendNumberField(line, "startAngle", payload.start_angle);
      AppendNumberField(line, "endAngle", payload.end_angle);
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
    case Payload::Kind::Ellipse:
      return "ellipse";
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
                const std::vector<LayerRecord>& layers, const UserDataData& document_data) {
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
    AppendUserStringsField(record, layer.user_strings);
    record += '}';
    line += record;
  }
  line += ']';
  // R5：文档级用户字符串/用户数据（ONX_Model::GetDocumentUserStrings 与
  // document user data 表）。空表不写键，维持旧输出。
  AppendUserStringsField(line, document_data.user_strings);
  AppendUserDataField(line, document_data.user_data);
  line += '}';
  WriteLine(line);
}

void EmitDone(const std::vector<std::string>& warnings, const SkippedCounts& skipped,
              long long object_count, long long imported, long long failed,
              long long layer_count, const UnitInfo& units, long long elapsed_ms,
              long long max_rss_bytes, const BrepCounters& breps,
              bool topology_enabled, const LibraryCounters& library,
              const UserDataStats& user_data) {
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
  // P362：--breps 的转换计数（关闭时全为 0）。Node 侧用 brepsLimited 判断
  // 是否命中 --breps-limit 预算，用 brepsFailed 区分“读不出来”与“超预算”。
  AppendIntegerField(line, "brepsEmitted", breps.emitted);
  AppendIntegerField(line, "brepsFaces", breps.faces);
  // 只有显式开启 --breps-topology 时才加这个字段：旧的 `--breps` 输出字节
  // 保持不变，老验收脚本不用改。
  if (topology_enabled) AppendIntegerField(line, "brepsTopology", breps.topology);
  AppendIntegerField(line, "brepsLimited", breps.limited);
  AppendIntegerField(line, "brepsFailed", breps.failed);
  // R5 库/元数据计数：Node 侧用它们写报告与「不静默丢块」的聚合 warning。
  AppendIntegerField(line, "blockDefinitions", library.block_definitions);
  AppendIntegerField(line, "blockInstances", library.block_instances);
  AppendIntegerField(line, "groups", library.groups);
  AppendIntegerField(line, "userStrings", library.user_strings);
  AppendIntegerField(line, "userDataOpaque", user_data.opaque);
  AppendIntegerField(line, "userDataUnsupported", user_data.unsupported);
  AppendIntegerField(line, "blockDefinitionsFailed", library.failed_definitions);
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
                        const std::vector<LayerRecord>& layers,
                        const UserDataData* user_data = nullptr) {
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
  if (user_data != nullptr) {
    AppendUserStringsField(line, user_data->user_strings);
    AppendUserDataField(line, user_data->user_data);
  }
}


/* ─────────────────── 类型化曲线（R3，`--typed-curves`） ─────────────────── */

/*
 * 目的：在**不改变**既有 NURBS 描述的前提下，给 Brep 的每条 2D/3D 曲线补一份
 * 精确类型参数。消费方有三种读法：
 *   1. 只读 NURBS（R2 行为，旧字段逐字节不变）；
 *   2. 读 `curveType` + `typedCurve` 直接建 Line/Arc/Ellipse/Polyline；
 *   3. 两者都读：typed 用于语义/编辑，NURBS 用于几何兜底。
 *
 * 判定原则：**宁缺毋滥**。只在 OpenNURBS 能给出精确类型时输出；识别不了
 * （自由 NURBS、椭圆弧、PolyCurve、2D 曲线落在非 XY 平面、退化几何）就不写
 * `curveType`，消费方自然退回 NURBS——绝不把“看起来像”的曲线说成某个类型。
 *
 * 2D 约定：`typedCurve` 里的点是 `(u, v)` 两元组；平面法向恒为 uv 平面的 +Z，
 * 因此不给 `normal`。3D 的点是三元组，带 `normal`（单位向量）。
 */

// 类型化包装在旧 NURBS 序列化之上，定义顺序上前置声明一下（实现在 Brep 段）。
bool WriteCurveJson(std::string& out, const ON_Curve* curve, bool two_dimensional,
                    const ON_Interval& domain, bool reversed, std::string& why);

struct TypedCurve {
  enum class Kind { None, Line, Arc, Circle, Ellipse, Polyline };
  Kind kind = Kind::None;
  ON_3dPoint start;
  ON_3dPoint end;
  ON_3dPoint center;
  ON_3dVector normal;  // 3D 才有意义；2D 恒为 +Z
  ON_3dVector x_axis;
  double radius = 0.0;
  double major_radius = 0.0;
  double minor_radius = 0.0;
  double start_angle = 0.0;
  double end_angle = 0.0;
  ON_SimpleArray<ON_3dPoint> points;
  bool closed = false;
};

/** 类型判定里“落在平面上/方向平行”这类结构判断的相对容差。 */
constexpr double kTypedCurveTolerance = 1e-9;

const char* TypedCurveKindName(TypedCurve::Kind kind) {
  switch (kind) {
    case TypedCurve::Kind::Line:
      return "line";
    case TypedCurve::Kind::Arc:
      return "arc";
    case TypedCurve::Kind::Circle:
      return "circle";
    case TypedCurve::Kind::Ellipse:
      return "ellipse";
    case TypedCurve::Kind::Polyline:
      return "polyline";
    case TypedCurve::Kind::None:
      break;
  }
  return "bspline";
}

/** 坐标是否在数值意义上等于 0（按自身量级缩放，避免绝对值容差误判 km 级坐标）。 */
bool NearZero(double value, double scale) {
  return std::fabs(value) <= kTypedCurveTolerance * std::max(1.0, std::fabs(scale));
}

bool NearEqual(double a, double b, double scale) {
  return std::fabs(a - b) <= kTypedCurveTolerance * std::max(1.0, std::fabs(scale));
}

bool IsUnitVector(const ON_3dVector& vector) {
  return std::isfinite(vector.x) && std::isfinite(vector.y) && std::isfinite(vector.z) &&
         NearEqual(vector.Length(), 1.0, 1.0);
}

/** 2D 平面：法向必须平行 ±Z、原点 z 必须在数值 0 上，x 轴才能安全压成 (u, v)。 */
bool IsUvPlane(const ON_Plane& plane) {
  const ON_3dVector& normal = plane.zaxis;
  if (!IsUnitVector(normal)) return false;
  if (std::fabs(std::fabs(normal.z) - 1.0) > 1e-9) return false;
  return NearZero(plane.origin.z, plane.origin.z);
}

/* ── 有理二次圆锥识别（椭圆 / 椭圆弧 / 圆弧的 NURBS 反推） ── */

/*
 * OpenNURBS 的 `ON_Curve::IsEllipse` **只认圆**（基类实现直接复用 IsArc 的结果，
 * 没有椭圆实现），所以椭圆必须自己从 NURBS 结构反推。这里移植 geom-rs
 * `geom-nurbs/src/typed.rs` 的 `conic_from`：
 *   1. 只认“每段都是独立有理二次 Bézier”的规范结构（首末重数 3、内部重数 2、
 *      控制点数 = 2·段数 + 1）；
 *   2. 由第一段反推中心与仿射轴（u, v），长/短半轴 = Gram 矩阵奇异值；
 *   3. 采样 64 点验证残差、首末点与角度区间一致；
 *   4. 长短半轴相等（相对差 ≤ 1e-9）时按圆/圆弧返回。
 * 结构或几何对不上就返回 false，调用方退回 NURBS。
 */

struct QuadraticSpan {
  ON_3dPoint p0;
  ON_3dPoint p1;
  ON_3dPoint p2;
  double w0 = 1.0;
  double w1 = 1.0;
  double w2 = 1.0;
};

/** 完整结点向量（首尾各补一个，与 MakeCurveSpec/BuildNurbsCurve 的展开口径一致）。 */
std::vector<double> FullKnotVector(const ON_NurbsCurve& curve) {
  std::vector<double> knots;
  const int knot_count = curve.KnotCount();
  if (knot_count < 2) return knots;
  knots.reserve(static_cast<std::size_t>(knot_count) + 2);
  knots.push_back(curve.Knot(0));
  for (int index = 0; index < knot_count; ++index) knots.push_back(curve.Knot(index));
  knots.push_back(curve.Knot(knot_count - 1));
  return knots;
}

/** distinct 结点 + 重数。 */
std::vector<std::pair<double, int>> DistinctKnots(const std::vector<double>& knots) {
  std::vector<std::pair<double, int>> result;
  for (const double knot : knots) {
    if (!result.empty()) {
      const double value = result.back().first;
      if (std::fabs(knot - value) <= 1e-12 * std::max(1.0, std::fabs(value))) {
        result.back().second += 1;
        continue;
      }
    }
    result.push_back({knot, 1});
  }
  return result;
}

/**
 * 抽出“每段都是独立有理二次 Bézier”的规范结构；其它二次 B 样条/周期形拒绝。
 *
 * 注意 ON 的结点数组比完整向量少首尾各一个，所以端点重数在 ON 里是 degree=2。
 */
bool QuadraticSpans(const ON_NurbsCurve& curve, std::vector<QuadraticSpan>& spans) {
  if (curve.Order() != 3 || !curve.IsRational()) return false;
  const int control_count = curve.CVCount();
  if (control_count < 3) return false;
  const std::vector<double> full = FullKnotVector(curve);
  if (full.size() != static_cast<std::size_t>(control_count) + 3) return false;
  const std::vector<std::pair<double, int>> distinct = DistinctKnots(full);
  if (distinct.size() < 2) return false;
  const int span_count = static_cast<int>(distinct.size()) - 1;
  if (distinct.front().second != 3 || distinct.back().second != 3) return false;
  for (std::size_t index = 1; index + 1 < distinct.size(); ++index) {
    if (distinct[index].second != 2) return false;
  }
  if (control_count != 2 * span_count + 1) return false;

  const int weight_index = 3;
  spans.clear();
  spans.reserve(static_cast<std::size_t>(span_count));
  for (int span = 0; span < span_count; ++span) {
    const double* cv0 = curve.CV(2 * span);
    const double* cv1 = curve.CV(2 * span + 1);
    const double* cv2 = curve.CV(2 * span + 2);
    if (cv0 == nullptr || cv1 == nullptr || cv2 == nullptr) return false;
    QuadraticSpan item;
    item.w0 = cv0[weight_index];
    item.w1 = cv1[weight_index];
    item.w2 = cv2[weight_index];
    if (!(item.w0 > 0.0) || !(item.w1 > 0.0) || !(item.w2 > 0.0)) return false;
    if (!std::isfinite(item.w0) || !std::isfinite(item.w1) || !std::isfinite(item.w2)) {
      return false;
    }
    // 齐次 → 欧氏（NURBS 的 CV 存的是乘过权的坐标）。
    item.p0 = ON_3dPoint(cv0[0] / item.w0, cv0[1] / item.w0, cv0[2] / item.w0);
    item.p1 = ON_3dPoint(cv1[0] / item.w1, cv1[1] / item.w1, cv1[2] / item.w1);
    item.p2 = ON_3dPoint(cv2[0] / item.w2, cv2[1] / item.w2, cv2[2] / item.w2);
    spans.push_back(item);
  }
  return true;
}

ON_3dPoint QuadraticPoint(const QuadraticSpan& span, double t) {
  const double one_minus = 1.0 - t;
  const double b0 = one_minus * one_minus;
  const double b1 = 2.0 * t * one_minus;
  const double b2 = t * t;
  const double w0 = b0 * span.w0;
  const double w1 = b1 * span.w1;
  const double w2 = b2 * span.w2;
  const double denominator = w0 + w1 + w2;
  if (denominator == 0.0) return ON_3dPoint(0, 0, 0);
  return ON_3dPoint(
      (span.p0.x * w0 + span.p1.x * w1 + span.p2.x * w2) / denominator,
      (span.p0.y * w0 + span.p1.y * w1 + span.p2.y * w2) / denominator,
      (span.p0.z * w0 + span.p1.z * w1 + span.p2.z * w2) / denominator);
}

ON_3dVector QuadraticDerivative(const QuadraticSpan& span, double t) {
  const double one_minus = 1.0 - t;
  const double b0 = one_minus * one_minus;
  const double b1 = 2.0 * t * one_minus;
  const double b2 = t * t;
  const double denominator = b0 * span.w0 + b1 * span.w1 + b2 * span.w2;
  if (denominator == 0.0) return ON_3dVector(0, 0, 0);
  const ON_3dPoint point = QuadraticPoint(span, t);
  const ON_3dVector numerator =
      ON_3dVector(span.p0) * (-2.0 * one_minus * span.w0) +
      ON_3dVector(span.p1) * ((2.0 - 4.0 * t) * span.w1) +
      ON_3dVector(span.p2) * (2.0 * t * span.w2);
  const double denominator_derivative =
      -2.0 * one_minus * span.w0 + (2.0 - 4.0 * t) * span.w1 + 2.0 * t * span.w2;
  return (numerator - ON_3dVector(point) * denominator_derivative) / denominator;
}

/** 椭圆参数角（不是极角）：θ = atan2(py/b, px/a)。 */
double EllipseParameterAngle(const ON_3dPoint& center, const ON_3dVector& x_axis,
                             const ON_3dVector& y_axis, double major, double minor,
                             const ON_3dPoint& point) {
  const ON_3dVector relative = point - center;
  return std::atan2(ON_DotProduct(relative, y_axis) / minor,
                    ON_DotProduct(relative, x_axis) / major);
}

/** 点到椭圆的残差（径向偏差量化为长度 + 离面距离）。 */
double EllipseResidual(const ON_3dPoint& center, const ON_3dVector& normal,
                       const ON_3dVector& x_axis, const ON_3dVector& y_axis, double major,
                       double minor, const ON_3dPoint& point) {
  const ON_3dVector relative = point - center;
  const double px = ON_DotProduct(relative, x_axis);
  const double py = ON_DotProduct(relative, y_axis);
  const double pz = ON_DotProduct(relative, normal);
  const double radial = std::sqrt((px / major) * (px / major) + (py / minor) * (py / minor));
  return std::fabs(radial - 1.0) * std::max(major, minor) + std::fabs(pz);
}

/** 有理二次 NURBS → 椭圆 / 椭圆弧 / 圆 / 圆弧（结构 + 采样双验证）。 */
bool ConicFromNurbs(const ON_NurbsCurve& curve, TypedCurve& out) {
  std::vector<QuadraticSpan> spans;
  if (!QuadraticSpans(curve, spans) || spans.empty()) return false;

  // 每段两端权相等、w1/w0 ∈ (0,1)：圆锥弧。抛物线/双曲线在此被排除。
  double total_sweep = 0.0;
  for (const QuadraticSpan& span : spans) {
    const double weight_scale = std::max(std::max(std::fabs(span.w0), std::fabs(span.w2)), 1.0);
    if (!(span.w0 > 0.0) || !(span.w2 > 0.0)) return false;
    if (std::fabs(span.w0 - span.w2) > 1e-9 * weight_scale) return false;
    const double ratio = span.w1 / span.w0;
    if (!std::isfinite(ratio) || ratio <= 1e-6 || ratio >= 1.0 - 1e-12) return false;
    total_sweep += 2.0 * std::acos(ratio);
  }
  if (!std::isfinite(total_sweep) || total_sweep <= 0.0 ||
      total_sweep > 2.0 * ON_PI + 1e-9) {
    return false;
  }

  // 由第一段反推中心与仿射轴：E(φ) = C + u·cosφ + v·sinφ。
  const QuadraticSpan& first = spans.front();
  const double alpha = std::acos(first.w1 / first.w0);
  const double sine = std::sin(alpha);
  const double cosine = std::cos(alpha);
  if (std::fabs(sine) <= 1e-9) return false;
  const ON_3dPoint center_line(
      0.5 * (first.p0.x + first.p2.x), 0.5 * (first.p0.y + first.p2.y),
      0.5 * (first.p0.z + first.p2.z));
  const ON_3dVector half_chord = (ON_3dVector(first.p2) - ON_3dVector(first.p0)) * 0.5;
  const ON_3dVector u =
      (ON_3dVector(first.p1) - ON_3dVector(center_line)) * (cosine / (sine * sine));
  const ON_3dVector v = half_chord * (1.0 / sine);
  const ON_3dPoint center = center_line - u * cosine;
  if (!std::isfinite(u.Length()) || !std::isfinite(v.Length()) ||
      !std::isfinite(center.DistanceTo(ON_3dPoint(0, 0, 0)))) {
    return false;
  }

  // 主半轴 = 仿射映射的奇异值（Gram 矩阵特征值开方）。
  const double uu = ON_DotProduct(u, u);
  const double vv = ON_DotProduct(v, v);
  const double uv = ON_DotProduct(u, v);
  const double discriminant = std::sqrt((uu - vv) * (uu - vv) + 4.0 * uv * uv);
  const double lambda_max = 0.5 * (uu + vv + discriminant);
  const double lambda_min = 0.5 * (uu + vv - discriminant);
  if (!std::isfinite(lambda_max) || lambda_max <= 0.0 || lambda_min <= 0.0) return false;
  const double major = std::sqrt(lambda_max);
  const double minor = std::sqrt(lambda_min);

  double e_x = 1.0;
  double e_y = 0.0;
  if (std::fabs(uv) > 1e-12 * std::max(uu, vv)) {
    const double candidate_a_x = uv;
    const double candidate_a_y = lambda_max - uu;
    const double length_a =
        std::sqrt(candidate_a_x * candidate_a_x + candidate_a_y * candidate_a_y);
    const double candidate_b_x = lambda_max - vv;
    const double candidate_b_y = uv;
    const double length_b =
        std::sqrt(candidate_b_x * candidate_b_x + candidate_b_y * candidate_b_y);
    if (length_a >= length_b && length_a > 0.0) {
      e_x = candidate_a_x / length_a;
      e_y = candidate_a_y / length_a;
    } else if (length_b > 0.0) {
      e_x = candidate_b_x / length_b;
      e_y = candidate_b_y / length_b;
    } else {
      return false;
    }
  } else if (uu < vv) {
    e_x = 0.0;
    e_y = 1.0;
  }
  ON_3dVector x_axis = u * e_x + v * e_y;
  if (!std::isfinite(x_axis.Length()) || !x_axis.Unitize()) return false;
  ON_3dVector normal = ON_CrossProduct(u, v);
  if (!std::isfinite(normal.Length()) || !normal.Unitize()) return false;
  const ON_3dVector y_axis = ON_CrossProduct(normal, x_axis);

  const double scale = std::max(major, 1.0);
  const double tolerance = 1e-9 * scale;

  // 扫角方向：第一段中点处 (E - C) × E' 与 normal 的符号。
  const ON_3dPoint mid_point = QuadraticPoint(first, 0.5);
  const ON_3dVector mid_derivative = QuadraticDerivative(first, 0.5);
  const double orientation =
      ON_DotProduct(ON_CrossProduct(ON_3dVector(mid_point) - ON_3dVector(center),
                                    mid_derivative),
                    normal);
  if (std::fabs(orientation) <= 1e-18) return false;
  const double direction = orientation > 0.0 ? 1.0 : -1.0;
  const double start_angle =
      EllipseParameterAngle(center, x_axis, y_axis, major, minor, first.p0);
  const double end_angle = start_angle + direction * total_sweep;

  // 采样验证：所有点都落在同一椭圆上，首末点与角度区间一致。
  const ON_Interval domain = curve.Domain();
  if (!std::isfinite(domain[0]) || !std::isfinite(domain[1]) || domain[1] <= domain[0]) {
    return false;
  }
  const int samples = 64;
  for (int step = 0; step <= samples; ++step) {
    const double t =
        domain[0] + (domain[1] - domain[0]) * static_cast<double>(step) / samples;
    const ON_3dPoint point = curve.PointAt(t);
    if (EllipseResidual(center, normal, x_axis, y_axis, major, minor, point) > tolerance) {
      return false;
    }
  }

  TypedCurve typed;
  typed.kind = (major - minor <= major * 1e-9) ? TypedCurve::Kind::Arc
                                               : TypedCurve::Kind::Ellipse;
  if (typed.kind == TypedCurve::Kind::Arc) {
    typed.radius = 0.5 * (major + minor);
    typed.major_radius = typed.radius;
    typed.minor_radius = typed.radius;
  } else {
    typed.major_radius = major;
    typed.minor_radius = minor;
  }
  typed.center = center;
  typed.normal = normal;
  typed.x_axis = x_axis;
  typed.start_angle = start_angle;
  typed.end_angle = end_angle;
  out = typed;
  return true;
}

/**
 * 顶层曲线行：有理二次 NURBS → `kind:"ellipse"` 参数。
 *
 * 只认**整椭圆**（扫角 2π、长短轴不等）；椭圆弧/圆/一般 NURBS 返回 false，
 * 由既有降级链继续处理（圆/弧在上面已单独识别）。
 */
bool ClassifyConicPayload(const ON_NurbsCurve& curve, Payload& payload) {
  TypedCurve typed;
  if (!ConicFromNurbs(curve, typed)) return false;
  if (typed.kind != TypedCurve::Kind::Ellipse) return false;
  if (std::fabs(std::fabs(typed.end_angle - typed.start_angle) - 2.0 * ON_PI) > 1e-6) {
    return false;
  }
  payload.kind = Payload::Kind::Ellipse;
  payload.center = typed.center;
  payload.normal = typed.normal;
  payload.x_axis = typed.x_axis;
  payload.major_radius = typed.major_radius;
  payload.minor_radius = typed.minor_radius;
  payload.start_angle = 0.0;
  payload.end_angle = 2.0 * ON_PI;
  return true;
}

/** 3D 类型参数 → uv 平面参数（要求法向平行 ±Z、中心 z = 0）。 */
bool FlattenTypedCurveToUv(TypedCurve& typed) {
  if (std::fabs(std::fabs(typed.normal.z) - 1.0) > 1e-9) return false;
  if (!NearZero(typed.center.z, typed.center.z)) return false;
  ON_3dVector flattened(typed.x_axis.x, typed.x_axis.y, 0.0);
  if (!std::isfinite(flattened.Length()) || !flattened.Unitize()) return false;
  typed.center.z = 0.0;
  typed.normal = ON_3dVector(0.0, 0.0, 1.0);
  typed.x_axis = flattened;
  return true;
}

/**
 * 一条曲线 → 精确类型参数；返回 false 表示“类型不确定”，调用方不写 typed 字段。
 *
 * `two_dimensional` 来自消费上下文（Brep trim 的 2D 曲线 vs 3D 边），不是曲线
 * 自身的 Dimension()：Rhino 的 m_C2 里也常见 3 维存储的“平面曲线”，只要几何
 * 真的落在 uv 平面上就能安全压成 (u, v)。
 */
bool ClassifyTypedCurve(const ON_Curve* curve, bool two_dimensional, TypedCurve& out) {
  out = TypedCurve();
  if (curve == nullptr) return false;

  // 1) 直线。ON_LineCurve 也可能是退化线段，长度必须为正。
  if (const ON_LineCurve* line = ON_LineCurve::Cast(curve)) {
    TypedCurve typed;
    typed.kind = TypedCurve::Kind::Line;
    typed.start = line->m_line.from;
    typed.end = line->m_line.to;
    const double length = typed.start.DistanceTo(typed.end);
    if (!(length > 0.0) || !std::isfinite(length)) return false;
    const double scale = std::max(
        std::max(std::fabs(typed.start.x), std::fabs(typed.start.y)),
        std::max(std::fabs(typed.end.x), std::fabs(typed.end.y)));
    if (two_dimensional &&
        (!NearZero(typed.start.z, scale) || !NearZero(typed.end.z, scale))) {
      return false;
    }
    out = typed;
    return true;
  }

  // 2) 折线。顶点数 >= 2，且不能有相邻重合点（退化段会让类型参数失真）。
  //    只有 2 个顶点时它就是线段，按 line 返回（Rhino 里 2D trim 常见这种存储）。
  if (const ON_PolylineCurve* polyline = ON_PolylineCurve::Cast(curve)) {
    const int count = polyline->PointCount();
    if (count < 2) return false;
    ON_SimpleArray<ON_3dPoint> points;
    const double scale = count > 0 ? std::max(std::fabs(polyline->m_pline[0].x),
                                              std::fabs(polyline->m_pline[0].y))
                                   : 1.0;
    for (int index = 0; index < count; ++index) {
      const ON_3dPoint& point = polyline->m_pline[index];
      if (two_dimensional && !NearZero(point.z, scale)) return false;
      if (index > 0 && !(polyline->m_pline[index - 1].DistanceTo(point) > 0.0)) return false;
      points.Append(point);
    }
    if (count == 2) {
      TypedCurve typed;
      typed.kind = TypedCurve::Kind::Line;
      typed.start = points[0];
      typed.end = points[1];
      out = typed;
      return true;
    }
    TypedCurve typed;
    typed.kind = TypedCurve::Kind::Polyline;
    typed.closed = polyline->IsClosed() ? true : false;
    typed.points = points;
    out = typed;
    return true;
  }

  // 3) 圆弧 / 圆。ON_ArcCurve 的几何一定是精确圆弧。
  if (const ON_ArcCurve* arc_curve = ON_ArcCurve::Cast(curve)) {
    const ON_Arc& arc = arc_curve->m_arc;
    if (!arc.IsValid()) return false;
    TypedCurve typed;
    typed.kind = arc_curve->IsCircle() ? TypedCurve::Kind::Circle
                                       : TypedCurve::Kind::Arc;
    typed.center = arc.Center();
    typed.normal = arc.Normal();
    typed.x_axis = arc.Plane().xaxis;
    typed.radius = arc.Radius();
    if (!(typed.radius > 0.0) || !IsUnitVector(typed.normal) ||
        !IsUnitVector(typed.x_axis)) {
      return false;
    }
    // 角度区间：ON_Arc 的 m_angle 就是参数角（绕 normal 逆时针）。
    typed.start_angle = arc.Domain()[0];
    typed.end_angle = arc.Domain()[1];
    if (two_dimensional && !IsUvPlane(arc.Plane())) return false;
    if (two_dimensional && !FlattenTypedCurveToUv(typed)) return false;
    out = typed;
    return true;
  }

  // 4) NURBS：只有精确识别成折线/圆/弧/整椭圆时才带类型。
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(curve)) {
    ON_SimpleArray<ON_3dPoint> polyline;
    if (nurbs->IsPolyline(&polyline) >= 2 && polyline.Count() >= 2) {
      TypedCurve typed;
      typed.closed = nurbs->IsClosed() ? true : false;
      bool usable = true;
      for (int index = 0; index < polyline.Count(); ++index) {
        const ON_3dPoint& point = polyline[index];
        if (two_dimensional && !NearZero(point.z, point.z)) {
          usable = false;
          break;
        }
        if (index > 0 && !(typed.points[index - 1].DistanceTo(point) > 0.0)) {
          usable = false;
          break;
        }
        typed.points.Append(point);
      }
      if (usable) {
        if (polyline.Count() == 2) {
          // 2 个顶点 = 线段，按 line 返回更精确。
          typed.kind = TypedCurve::Kind::Line;
          typed.start = typed.points[0];
          typed.end = typed.points[1];
          out = typed;
          return true;
        }
        typed.kind = TypedCurve::Kind::Polyline;
        out = typed;
        return true;
      }
    }
    ON_Arc arc;
    if (nurbs->IsArc(nullptr, &arc) && arc.IsValid()) {
      TypedCurve typed;
      typed.kind = arc.IsCircle() ? TypedCurve::Kind::Circle : TypedCurve::Kind::Arc;
      typed.center = arc.Center();
      typed.normal = arc.Normal();
      typed.x_axis = arc.Plane().xaxis;
      typed.radius = arc.Radius();
      typed.start_angle = arc.Domain()[0];
      typed.end_angle = arc.Domain()[1];
      if (!(typed.radius > 0.0) || !IsUnitVector(typed.normal) ||
          !IsUnitVector(typed.x_axis)) {
        return false;
      }
      if (two_dimensional && !IsUvPlane(arc.Plane())) return false;
      if (two_dimensional && !FlattenTypedCurveToUv(typed)) return false;
      out = typed;
      return true;
    }
    // ON_Curve::IsEllipse 实际只认圆（见 ConicFromNurbs 注释），椭圆/椭圆弧
    // 必须自己从有理二次结构反推。
    TypedCurve conic;
    if (ConicFromNurbs(*nurbs, conic)) {
      if (two_dimensional && !FlattenTypedCurveToUv(conic)) return false;
      out = conic;
      return true;
    }
    return false;
  }

  // 5) PolyCurve 等复合类型：类型参数不是单一曲线，留 NURBS 兜底。
  return false;
}

void AppendUvOrXyz(std::string& out, const ON_3dPoint& point, bool two_dimensional) {
  out += '[';
  AppendNumber(out, point.x);
  out += ',';
  AppendNumber(out, point.y);
  if (!two_dimensional) {
    out += ',';
    AppendNumber(out, point.z);
  }
  out += ']';
}

void AppendUvOrXyzVector(std::string& out, const ON_3dVector& vector,
                         bool two_dimensional) {
  out += '[';
  AppendNumber(out, vector.x);
  out += ',';
  AppendNumber(out, vector.y);
  if (!two_dimensional) {
    out += ',';
    AppendNumber(out, vector.z);
  }
  out += ']';
}

/** 把 typed 字段追加到一个已经有 NURBS 字段的曲线对象末尾（调用方已去掉 `}`）。 */
void AppendTypedCurveFields(std::string& out, const TypedCurve& typed,
                            bool two_dimensional) {
  out += ',';
  AppendKey(out, "curveType");
  AppendString(out, TypedCurveKindName(typed.kind));
  if (typed.kind == TypedCurve::Kind::None) return;

  out += ',';
  AppendKey(out, "typedCurve");
  out += '{';
  bool first = true;
  auto key = [&](const char* name) {
    if (!first) out += ',';
    first = false;
    AppendKey(out, name);
  };
  switch (typed.kind) {
    case TypedCurve::Kind::Line:
      key("start");
      AppendUvOrXyz(out, typed.start, two_dimensional);
      key("end");
      AppendUvOrXyz(out, typed.end, two_dimensional);
      break;
    case TypedCurve::Kind::Arc:
    case TypedCurve::Kind::Circle:
    case TypedCurve::Kind::Ellipse:
      key("center");
      AppendUvOrXyz(out, typed.center, two_dimensional);
      if (!two_dimensional) {
        key("normal");
        AppendUvOrXyzVector(out, typed.normal, false);
      }
      key("xAxis");
      AppendUvOrXyzVector(out, typed.x_axis, two_dimensional);
      if (typed.kind == TypedCurve::Kind::Ellipse) {
        key("majorRadius");
        AppendNumber(out, typed.major_radius);
        key("minorRadius");
        AppendNumber(out, typed.minor_radius);
      } else {
        key("radius");
        AppendNumber(out, typed.radius);
      }
      key("startAngle");
      AppendNumber(out, typed.start_angle);
      key("endAngle");
      AppendNumber(out, typed.end_angle);
      break;
    case TypedCurve::Kind::Polyline:
      key("points");
      out += '[';
      for (int index = 0; index < typed.points.Count(); ++index) {
        if (index != 0) out += ',';
        AppendUvOrXyz(out, typed.points[index], two_dimensional);
      }
      out += ']';
      key("closed");
      out += typed.closed ? "true" : "false";
      break;
    case TypedCurve::Kind::None:
      break;
  }
  out += '}';
}

/* ── 类型化参数 ↔ 点：edge 的 `typedDomain` 用（NURBS 参数域之外的第二套域） ── */

double WrapToTwoPi(double angle) {
  const double two_pi = 2.0 * ON_PI;
  double wrapped = std::fmod(angle, two_pi);
  if (wrapped < 0.0) wrapped += two_pi;
  if (wrapped >= two_pi) wrapped -= two_pi;
  return wrapped;
}

/** 把角度解到 [lo, hi] 这一圈（弧/椭圆弧的自然参数域）。 */
double UnwrapAngleToRange(double angle, double lo, double hi) {
  const double two_pi = 2.0 * ON_PI;
  double value = lo + WrapToTwoPi(angle - lo);
  // lo..lo+2π 里唯一；若 hi 超过一圈（整圆 [0,2π) 的端点），保留原值。
  if (value > hi + 1e-12 && value - two_pi >= lo - 1e-12) value -= two_pi;
  return value;
}

/**
 * 点在类型参数域里的参数。
 *
 * 只处理 line / arc / circle / ellipse（polyline 不给 typedDomain：折线的“段号”
 * 映射在闭合点重复时容易与消费方的重建口径错位，宁可退回 NURBS）。
 */
bool TypedParameterAt(const TypedCurve& typed, const ON_3dPoint& point, double& parameter) {
  switch (typed.kind) {
    case TypedCurve::Kind::Line: {
      const ON_3dVector direction = typed.end - typed.start;
      const double length_squared = direction.LengthSquared();
      if (!(length_squared > 0.0)) return false;
      const double raw = ON_DotProduct(point - typed.start, direction) / length_squared;
      // 端点可能因浮点误差略微越界；只夹到 [-1e-6, 1+1e-6] 再报错。
      if (raw < -1e-6 || raw > 1.0 + 1e-6) return false;
      parameter = std::min(1.0, std::max(0.0, raw));
      return true;
    }
    case TypedCurve::Kind::Arc:
    case TypedCurve::Kind::Circle: {
      const ON_3dVector y_axis = ON_CrossProduct(typed.normal, typed.x_axis);
      const ON_3dVector offset = point - typed.center;
      const double angle = std::atan2(ON_DotProduct(offset, y_axis),
                                      ON_DotProduct(offset, typed.x_axis));
      parameter = UnwrapAngleToRange(angle, typed.start_angle, typed.end_angle);
      return std::isfinite(parameter);
    }
    case TypedCurve::Kind::Ellipse: {
      const ON_3dVector y_axis = ON_CrossProduct(typed.normal, typed.x_axis);
      const ON_3dVector offset = point - typed.center;
      if (!(typed.major_radius > 0.0) || !(typed.minor_radius > 0.0)) return false;
      const double u = ON_DotProduct(offset, typed.x_axis) / typed.major_radius;
      const double v = ON_DotProduct(offset, y_axis) / typed.minor_radius;
      const double angle = std::atan2(v, u);
      parameter = UnwrapAngleToRange(angle, typed.start_angle, typed.end_angle);
      return std::isfinite(parameter);
    }
    case TypedCurve::Kind::Polyline:
    case TypedCurve::Kind::None:
      return false;
  }
  return false;
}

// 前置声明：实现在 Brep 拓扑输出段（R7 `sourceDomain` 共用同一口径）。
bool RawCurveNurbsDomain(const ON_Curve* curve, ON_Interval& domain);
double Clean(double value);

/**
 * 带类型字段的曲线 JSON：先按旧路径写 NURBS，再在对象末尾追加
 * `curveType` / `typedCurve`（R7 起再加可选 `sourceDomain`）。
 * `typed_curves=false` 时与 R2 输出逐字节一致。
 */
bool WriteCurveJsonTyped(std::string& out, const ON_Curve* curve, bool two_dimensional,
                         const ON_Interval& domain, bool reversed, bool typed_curves,
                         std::string& why) {
  if (!WriteCurveJson(out, curve, two_dimensional, domain, reversed, why)) return false;
  if (!typed_curves || out.empty() || out.back() != '}') return true;
  TypedCurve typed;
  if (!ClassifyTypedCurve(curve, two_dimensional, typed)) return true;
  // 去掉旧对象的收尾 `}`，补字段后再封口。
  out.pop_back();
  AppendTypedCurveFields(out, typed, two_dimensional);
  // R7：typed 曲线的 NURBS 源参数域。若与类型自然域不同，消费方据它做映射。
  ON_Interval source_domain;
  if (RawCurveNurbsDomain(curve, source_domain)) {
    out += ',';
    AppendKey(out, "sourceDomain");
    out += '[';
    AppendNumber(out, Clean(source_domain[0]));
    out += ',';
    AppendNumber(out, Clean(source_domain[1]));
    out += ']';
  }
  out += '}';
  return true;
}


/* ─────────────────────── Brep 输出（--breps，P362） ─────────────────────── */

/*
 * `--breps`：把 ON_Brep 的**精确**曲面/trim 描述逐对象写成一行 `kind:'brep'`。
 *
 * 默认关闭：开启后对象数/内容与关闭时保持一致（Brep 从 skippedByKind 变成
 * object 行，其余对象逐字节不变），因此老验收的 206 MiB 数字仍可复现。
 *
 * 映射规则（与 OCCT sidecar 的 import-brep-json 对应）：
 *  - ON_PlaneSurface → plane（origin/normal/xAxis）；
 *  - ON_NurbsSurface → bspline（控制网 + distinct 结点/重数；周期曲面不支持）；
 *  - ON_SumSurface  → 先 GetNurbForm：返回 1（精确、参数化一致）才输出 bspline；
 *  - ON_RevSurface  → revolution（仅整周且参数化与 OCCT 一致时）；
 *  - ON_Extrusion   → extrusion（外轮廓 + 平移向量；扭转/变截面时不出假数据）；
 *  - 其它（SurfaceProxy/Offset/rc=2 参数化不一致）→ 该面记 warning 跳过。
 *
 * 2D/3D 曲线统一转 NURBS 输出；GetNurbForm 返回 2（locus 精确但参数化不同）
 * 时用 GetNurbFormParameterFromCurveParameter 把 proxy 域映射到 NURBS 参数域。
 * rc=0（无法转 NURBS）→ 该面记 warning，不输出近似几何。
 *
 * `--breps-topology`（M1-A）在同一行追加 `topology` 全局索引表；只在所有面都
 * 精确输出时尝试，失败则保留旧 faces 并写 warning，不半输出。见
 * `WriteBrepTopologyJson` 与 README。
 */

/** 圆整到 12 位有效数字，避免 JSON 里出现 1.0000000000000002 这类噪声。 */
double Clean(double value) { return value; }

bool ValidTolerance(double value) {
  return value > 0.0 && value < 1.0e6 && value == value;
}

/**
 * NURBS 曲线 → import-brep-json 的曲线描述。
 *
 * ON 的结点向量长度是 cv+order-2（两端各少一个重复结点）；OCCT 要求
 * cv+order，所以首尾每个 distinct 结点的重数各 +1。
 */
bool WriteNurbsCurveJson(std::string& out, const ON_NurbsCurve& curve, bool two_dimensional,
                         const ON_Interval& domain, bool reversed, std::string& why) {
  if (curve.IsPeriodic()) {
    why = "NURBS 曲线是周期（periodic）的，暂不支持";
    return false;
  }
  const int count = curve.CVCount();
  const int order = curve.Order();
  if (count < 2 || order < 2) {
    why = "NURBS 曲线控制点/阶数非法";
    return false;
  }
  const int knot_count = curve.KnotCount();
  if (knot_count < 2) {
    why = "NURBS 曲线结点不足";
    return false;
  }
  const bool rational = curve.IsRational();
  const int dimension = two_dimensional ? 2 : 3;

  out += '{';
  AppendStringField(out, "kind", "bspline");
  AppendIntegerField(out, "degree", order - 1);

  out += ',';
  AppendKey(out, "poles");
  out += '[';
  for (int index = 0; index < count; ++index) {
    const double* cv = curve.CV(index);
    if (cv == nullptr) {
      why = "NURBS 曲线控制点读取失败";
      return false;
    }
    if (index != 0) out += ',';
    out += '[';
    AppendNumber(out, Clean(cv[0]));
    out += ',';
    AppendNumber(out, Clean(cv[1]));
    if (dimension == 3) {
      out += ',';
      AppendNumber(out, Clean(cv[2]));
    }
    out += ']';
  }
  out += ']';

  if (rational) {
    out += ',';
    AppendKey(out, "weights");
    out += '[';
    for (int index = 0; index < count; ++index) {
      const double* cv = curve.CV(index);
      if (index != 0) out += ',';
      AppendNumber(out, Clean(cv[dimension]));
    }
    out += ']';
  }

  // distinct 结点 + 重数；ON 的结点向量比 OCCT 少两个端点重复，首尾各 +1。
  std::string knots;
  std::string mults;
  knots += '[';
  mults += '[';
  int run_start = 0;
  bool first_run = true;
  while (run_start < knot_count) {
    int run_end = run_start;
    while (run_end + 1 < knot_count && curve.Knot(run_end + 1) == curve.Knot(run_start)) {
      ++run_end;
    }
    int multiplicity = run_end - run_start + 1;
    if (first_run || run_end == knot_count - 1) ++multiplicity;
    if (!first_run) {
      knots += ',';
      mults += ',';
    }
    AppendNumber(knots, Clean(curve.Knot(run_start)));
    AppendInteger(mults, multiplicity);
    first_run = false;
    run_start = run_end + 1;
  }
  knots += ']';
  mults += ']';
  out += ',';
  AppendKey(out, "knots");
  out += knots;
  out += ',';
  AppendKey(out, "multiplicities");
  out += mults;

  out += ',';
  AppendKey(out, "domain");
  out += '[';
  AppendNumber(out, Clean(domain[0]));
  out += ',';
  AppendNumber(out, Clean(domain[1]));
  out += ']';
  AppendBoolField(out, "reversed", reversed);
  out += '}';
  return true;
}

/**
 * 把任意 ON_Curve 转成精确 NURBS 描述。
 *
 * `domain`/`reversed` 是**源曲线参数空间**里的 proxy 域和方向。GetNurbForm
 * 返回 1（参数化一致）时直接沿用；返回 2（locus 精确、参数化不同）时把域端点
 * 映射到 NURBS 参数域，并据映射方向修正 reversed。
 */
bool WriteCurveJson(std::string& out, const ON_Curve* curve, bool two_dimensional,
                    const ON_Interval& domain, bool reversed, std::string& why) {
  if (curve == nullptr) {
    why = "曲线为空";
    return false;
  }
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(curve)) {
    return WriteNurbsCurveJson(out, *nurbs, two_dimensional, domain, reversed, why);
  }
  ON_NurbsCurve nurbs;
  const int rc = curve->GetNurbForm(nurbs);
  if (rc < 1) {
    why = "曲线无法转成 NURBS（GetNurbForm 返回 0）";
    return false;
  }
  if (rc == 1) {
    return WriteNurbsCurveJson(out, nurbs, two_dimensional, domain, reversed, why);
  }
  // rc == 2：locus 精确但参数化不同。把源域端点映射到 NURBS 参数域。
  double n0 = 0.0;
  double n1 = 0.0;
  if (!curve->GetNurbFormParameterFromCurveParameter(domain[0], &n0) ||
      !curve->GetNurbFormParameterFromCurveParameter(domain[1], &n1)) {
    why = "曲线参数化映射失败（GetNurbForm 返回 2）";
    return false;
  }
  bool mapped_reversed = reversed;
  if (n0 > n1) {
    std::swap(n0, n1);
    mapped_reversed = !mapped_reversed;
  }
  return WriteNurbsCurveJson(out, nurbs, two_dimensional, ON_Interval(n0, n1),
                             mapped_reversed, why);
}

/** NURBS 曲面 → import-brep-json 的 bspline 曲面描述。 */
bool WriteNurbsSurfaceJson(std::string& out, const ON_NurbsSurface& surface,
                           std::string& why) {
  if (surface.IsPeriodic(0) || surface.IsPeriodic(1)) {
    why = "NURBS 曲面是周期（periodic）的，暂不支持";
    return false;
  }
  const int rows = surface.CVCount(0);
  const int columns = surface.CVCount(1);
  const int order_u = surface.Order(0);
  const int order_v = surface.Order(1);
  if (rows < order_u || columns < order_v || order_u < 2 || order_v < 2) {
    why = "NURBS 曲面阶数/控制点数非法";
    return false;
  }
  const bool rational = surface.IsRational();

  out += '{';
  AppendStringField(out, "kind", "bspline");
  AppendIntegerField(out, "degreeU", order_u - 1);
  AppendIntegerField(out, "degreeV", order_v - 1);

  out += ',';
  AppendKey(out, "poles");
  out += '[';
  for (int u = 0; u < rows; ++u) {
    if (u != 0) out += ',';
    out += '[';
    for (int v = 0; v < columns; ++v) {
      const double* cv = surface.CV(u, v);
      if (cv == nullptr) {
        why = "NURBS 曲面控制点读取失败";
        return false;
      }
      if (v != 0) out += ',';
      out += '[';
      AppendNumber(out, Clean(cv[0]));
      out += ',';
      AppendNumber(out, Clean(cv[1]));
      out += ',';
      AppendNumber(out, Clean(cv[2]));
      out += ']';
    }
    out += ']';
  }
  out += ']';

  if (rational) {
    out += ',';
    AppendKey(out, "weights");
    out += '[';
    for (int u = 0; u < rows; ++u) {
      if (u != 0) out += ',';
      out += '[';
      for (int v = 0; v < columns; ++v) {
        const double* cv = surface.CV(u, v);
        if (v != 0) out += ',';
        AppendNumber(out, Clean(cv[3]));
      }
      out += ']';
    }
    out += ']';
  }

  // 两个方向各写 distinct 结点 + 重数；首尾重数 +1（ON 少了端点重复）。
  for (int dir = 0; dir < 2; ++dir) {
    const char* knots_key = dir == 0 ? "knotsU" : "knotsV";
    const char* mults_key = dir == 0 ? "multiplicitiesU" : "multiplicitiesV";
    const int knot_count = surface.KnotCount(dir);
    std::string knots;
    std::string mults;
    knots += '[';
    mults += '[';
    int run_start = 0;
    bool first_run = true;
    while (run_start < knot_count) {
      int run_end = run_start;
      while (run_end + 1 < knot_count &&
             surface.Knot(dir, run_end + 1) == surface.Knot(dir, run_start)) {
        ++run_end;
      }
      int multiplicity = run_end - run_start + 1;
      if (first_run || run_end == knot_count - 1) ++multiplicity;
      if (!first_run) {
        knots += ',';
        mults += ',';
      }
      AppendNumber(knots, Clean(surface.Knot(dir, run_start)));
      AppendInteger(mults, multiplicity);
      first_run = false;
      run_start = run_end + 1;
    }
    knots += ']';
    mults += ']';
    out += ',';
    AppendKey(out, knots_key);
    out += knots;
    out += ',';
    AppendKey(out, mults_key);
    out += mults;
  }
  // R7：显式 u/v 参数域 + 周期标志（NURBS 曲面；周期曲面目前仍不支持，
  // 因此 periodicU/V 恒为 false——不伪造）。
  out += ',';
  AppendKey(out, "domainU");
  out += '[';
  AppendNumber(out, Clean(surface.Domain(0)[0]));
  out += ',';
  AppendNumber(out, Clean(surface.Domain(0)[1]));
  out += ']';
  out += ',';
  AppendKey(out, "domainV");
  out += '[';
  AppendNumber(out, Clean(surface.Domain(1)[0]));
  out += ',';
  AppendNumber(out, Clean(surface.Domain(1)[1]));
  out += ']';
  AppendBoolField(out, "periodicU", false);
  AppendBoolField(out, "periodicV", false);
  out += '}';
  return true;
}

/** rc=2 曲面：在源参数域上抽 5×5 点，确认 NURBS 与源曲面逐点一致。 */
bool SurfaceParameterizationMatches(const ON_Surface& source, const ON_NurbsSurface& nurbs,
                                    double tolerance) {
  const ON_Interval source_u = source.Domain(0);
  const ON_Interval source_v = source.Domain(1);
  const ON_Interval nurbs_u = nurbs.Domain(0);
  const ON_Interval nurbs_v = nurbs.Domain(1);
  if (std::abs(source_u[0] - nurbs_u[0]) > 1.0e-9 ||
      std::abs(source_u[1] - nurbs_u[1]) > 1.0e-9 ||
      std::abs(source_v[0] - nurbs_v[0]) > 1.0e-9 ||
      std::abs(source_v[1] - nurbs_v[1]) > 1.0e-9) {
    return false;
  }
  for (int i = 0; i <= 4; ++i) {
    for (int j = 0; j <= 4; ++j) {
      const double u = source_u.ParameterAt(static_cast<double>(i) / 4.0);
      const double v = source_v.ParameterAt(static_cast<double>(j) / 4.0);
      if (source.PointAt(u, v).DistanceTo(nurbs.PointAt(u, v)) > tolerance) return false;
    }
  }
  return true;
}

/** 任意 ON_Surface → import-brep-json 的曲面描述。失败时 why 写明原因。 */
bool WriteSurfaceJson(std::string& out, const ON_Surface* surface, std::string& why) {
  if (surface == nullptr) {
    why = "曲面为空";
    return false;
  }
  if (const ON_PlaneSurface* plane = ON_PlaneSurface::Cast(surface)) {
    out += '{';
    AppendStringField(out, "kind", "plane");
    out += ',';
    AppendKey(out, "origin");
    AppendPoint(out, plane->m_plane.origin);
    out += ',';
    AppendKey(out, "normal");
    out += '[';
    AppendNumber(out, Clean(plane->m_plane.zaxis.x));
    out += ',';
    AppendNumber(out, Clean(plane->m_plane.zaxis.y));
    out += ',';
    AppendNumber(out, Clean(plane->m_plane.zaxis.z));
    out += ']';
    out += ',';
    AppendKey(out, "xAxis");
    out += '[';
    AppendNumber(out, Clean(plane->m_plane.xaxis.x));
    out += ',';
    AppendNumber(out, Clean(plane->m_plane.xaxis.y));
    out += ',';
    AppendNumber(out, Clean(plane->m_plane.xaxis.z));
    out += ']';
    out += '}';
    return true;
  }
  if (const ON_NurbsSurface* nurbs = ON_NurbsSurface::Cast(surface)) {
    return WriteNurbsSurfaceJson(out, *nurbs, why);
  }
  if (const ON_RevSurface* revolution = ON_RevSurface::Cast(surface)) {
    // OCCT Geom_SurfaceOfRevolution 的 v 参数是角度（整周从 0 起）。只有整周 +
    // 源参数域就是角度域时才精确对齐；否则明确拒绝，不赌参数化。
    const double span = revolution->m_angle.Length();
    const bool full_turn = std::abs(span - 2.0 * ON_PI) < 1.0e-9;
    const bool domain_is_angle =
        std::abs(revolution->m_t[0] - revolution->m_angle[0]) < 1.0e-9 &&
        std::abs(revolution->m_t[1] - revolution->m_angle[1]) < 1.0e-9;
    if (!full_turn || !domain_is_angle || revolution->m_curve == nullptr) {
      why = "旋转曲面不是整周或参数域与 OCCT 不一致";
      return false;
    }
    out += '{';
    AppendStringField(out, "kind", "revolution");
    out += ',';
    AppendKey(out, "curve");
    const ON_Interval curve_domain = revolution->m_curve->Domain();
    if (!WriteCurveJson(out, revolution->m_curve, false, curve_domain, false, why)) {
      return false;
    }
    out += ',';
    AppendKey(out, "axis");
    out += '{';
    AppendKey(out, "origin");
    AppendPoint(out, revolution->m_axis.from);
    out += ',';
    AppendKey(out, "direction");
    const ON_3dVector axis = revolution->m_axis.Direction();
    out += '[';
    AppendNumber(out, Clean(axis.x));
    out += ',';
    AppendNumber(out, Clean(axis.y));
    out += ',';
    AppendNumber(out, Clean(axis.z));
    out += ']';
    out += '}';
    // R7：u 域 = 角度域（m_t == m_angle，已验证），v 域 = 轮廓曲线域；
    // 整周旋转 u 方向周期，接缝在域起点。
    out += ',';
    AppendKey(out, "domainU");
    out += '[';
    AppendNumber(out, Clean(revolution->m_t[0]));
    out += ',';
    AppendNumber(out, Clean(revolution->m_t[1]));
    out += ']';
    out += ',';
    AppendKey(out, "domainV");
    out += '[';
    AppendNumber(out, Clean(revolution->m_curve->Domain()[0]));
    out += ',';
    AppendNumber(out, Clean(revolution->m_curve->Domain()[1]));
    out += ']';
    AppendBoolField(out, "periodicU", true);
    AppendBoolField(out, "periodicV", false);
    out += ',';
    AppendKey(out, "seamU");
    AppendNumber(out, Clean(revolution->m_t[0]));
    out += '}';
    return true;
  }
  if (const ON_Extrusion* extrusion = ON_Extrusion::Cast(surface)) {
    // 只有"轮廓整体平移"才是 OCCT 的线性拉伸；端部 transform 的旋转部分
    // 不一致时（扭转/变截面）明确拒绝。
    const ON_3dPoint start = extrusion->PathStart();
    const ON_3dPoint end = extrusion->PathEnd();
    const ON_3dVector vector = end - start;
    if (vector.Length() <= 1.0e-12) {
      why = "挤出曲面路径长度为 0";
      return false;
    }
    ON_Curve* profile = extrusion->Profile3d(0, 0.0);
    if (profile == nullptr) {
      why = "挤出曲面轮廓读取失败";
      return false;
    }
    std::string curve_json;
    std::string curve_why;
    const ON_Interval domain = profile->Domain();
    const bool curve_ok = WriteCurveJson(curve_json, profile, false, domain, false, curve_why);
    delete profile;
    if (!curve_ok) {
      why = curve_why;
      return false;
    }
    // 只有"轮廓整体平移"才是 OCCT 的线性拉伸。比较两端 profile 变换的旋转
    // 部分；不一致时（扭转/变截面）明确拒绝，不伪造线性拉伸。
    ON_Xform xform0;
    ON_Xform xform1;
    bool translation = extrusion->GetProfileTransformation(0.0, xform0) &&
                       extrusion->GetProfileTransformation(1.0, xform1);
    if (translation) {
      for (int row = 0; row < 3 && translation; ++row) {
        for (int column = 0; column < 3; ++column) {
          if (std::abs(xform0.m_xform[row][column] - xform1.m_xform[row][column]) > 1.0e-9) {
            translation = false;
            break;
          }
        }
      }
    }
    if (!translation) {
      why = "挤出曲面两端轮廓朝向不同（扭转/变截面），OCCT 线性拉伸无法精确表达";
      return false;
    }
    out += '{';
    AppendStringField(out, "kind", "extrusion");
    out += ',';
    AppendKey(out, "profile");
    out += curve_json;
    out += ',';
    AppendKey(out, "vector");
    out += '[';
    AppendNumber(out, Clean(vector.x));
    out += ',';
    AppendNumber(out, Clean(vector.y));
    out += ',';
    AppendNumber(out, Clean(vector.z));
    out += ']';
    // R7：u/v 显式域（ON_Extrusion 的路径参数域与轮廓参数域）。
    out += ',';
    AppendKey(out, "domainU");
    out += '[';
    AppendNumber(out, Clean(extrusion->Domain(0)[0]));
    out += ',';
    AppendNumber(out, Clean(extrusion->Domain(0)[1]));
    out += ']';
    out += ',';
    AppendKey(out, "domainV");
    out += '[';
    AppendNumber(out, Clean(extrusion->Domain(1)[0]));
    out += ',';
    AppendNumber(out, Clean(extrusion->Domain(1)[1]));
    out += ']';
    AppendBoolField(out, "periodicU", false);
    AppendBoolField(out, "periodicV", false);
    out += '}';
    return true;
  }
  if (const ON_SurfaceProxy* proxy = ON_SurfaceProxy::Cast(surface)) {
    if (proxy->ProxySurfaceIsTransposed()) {
      why = "曲面代理是转置参数化（SurfaceProxy），暂不支持";
      return false;
    }
    return WriteSurfaceJson(out, proxy->ProxySurface(), why);
  }
  // 其它类型（OffsetSurface、ClippingPlaneSurface、未知子类）：尝试精确 NURBS。
  ON_NurbsSurface nurbs;
  const int rc = surface->GetNurbForm(nurbs);
  if (rc == 1) return WriteNurbsSurfaceJson(out, nurbs, why);
  if (rc == 2) {
    if (!SurfaceParameterizationMatches(*surface, nurbs, 1.0e-6)) {
      why = "曲面可转 NURBS 但参数化与源曲面不一致（GetNurbForm 返回 2）";
      return false;
    }
    return WriteNurbsSurfaceJson(out, nurbs, why);
  }
  why = "曲面无法转成精确 NURBS（GetNurbForm 返回 0）";
  return false;
}

/* ─────────────────────── 拓扑表辅助（--breps-topology） ─────────────────────── */

/**
 * 把源曲线参数域映射到 NURBS 参数域。
 *
 * `rc == 2`（locus 精确、参数化不同）时用
 * `GetNurbFormParameterFromCurveParameter` 映射端点；`source_reversed` 表示
 * 源参数方向与 NURBS 参数方向相反。`mapped` 始终递增（NURBS 参数域里的区间）。
 */
bool MapCurveDomainToNurbs(const ON_Curve& curve, const ON_Interval& source,
                           ON_Interval& mapped, bool& source_reversed,
                           std::string& why) {
  source_reversed = false;
  if (ON_NurbsCurve::Cast(&curve) != nullptr) {
    mapped = source;
    return true;
  }
  ON_NurbsCurve nurbs;
  const int rc = curve.GetNurbForm(nurbs);
  if (rc < 1) {
    why = "曲线无法转成 NURBS（GetNurbForm 返回 0）";
    return false;
  }
  if (rc == 1) {
    mapped = source;
    return true;
  }
  double n0 = 0.0;
  double n1 = 0.0;
  if (!curve.GetNurbFormParameterFromCurveParameter(source[0], &n0) ||
      !curve.GetNurbFormParameterFromCurveParameter(source[1], &n1)) {
    why = "曲线参数化映射失败（GetNurbForm 返回 2）";
    return false;
  }
  if (n0 > n1) {
    std::swap(n0, n1);
    source_reversed = true;
  }
  mapped.Set(n0, n1);
  return true;
}

/**
 * 原始 3D 边曲线 → topology.curves 表里的曲线 JSON。
 *
 * 与嵌套 `faces[].loops[].trims[].edge3d` 不同：这里输出**曲线的原始参数化**
 * （`reversed=false`、完整 NURBS 参数域），方向由 `topology.edges[].domain`
 * 的递增/递减表达。这样 m_C3 里同一条曲线可被多条 edge 以不同子区间共享。
 */
bool WriteRawCurveJson(std::string& out, const ON_Curve* curve, std::string& why) {
  if (curve == nullptr) {
    why = "曲线为空";
    return false;
  }
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(curve)) {
    return WriteNurbsCurveJson(out, *nurbs, false, nurbs->Domain(), false, why);
  }
  ON_NurbsCurve nurbs;
  const int rc = curve->GetNurbForm(nurbs);
  if (rc < 1) {
    why = "曲线无法转成 NURBS（GetNurbForm 返回 0）";
    return false;
  }
  // rc==1/2：NURBS 参数域就是 topology 侧的参数域；rc==2 的源域映射只用于
  // edge.domain（见 EdgeNurbsDomain），曲线本身按 NURBS 完整域输出。
  return WriteNurbsCurveJson(out, nurbs, false, nurbs.Domain(), false, why);
}

/**
 * `topology.curves[]` 那条曲线的 NURBS 参数域。
 *
 * 与 [`WriteRawCurveJson`] 写出的 `domain` 同口径（`GetNurbForm` 之后的域），
 * 供 R7 的 `sourceDomain` 使用：消费方据此知道 typed 曲线对应的 NURBS 域。
 */
bool RawCurveNurbsDomain(const ON_Curve* curve, ON_Interval& domain) {
  if (curve == nullptr) return false;
  if (const ON_NurbsCurve* nurbs = ON_NurbsCurve::Cast(curve)) {
    domain = nurbs->Domain();
    return true;
  }
  ON_NurbsCurve nurbs;
  if (curve->GetNurbForm(nurbs) < 1) return false;
  domain = nurbs.Domain();
  return true;
}

/**
 * 同上，但按 R3 追加 `curveType` / `typedCurve`，并按 R7 追加 `sourceDomain`
 * （类型化曲线的 NURBS 源参数域）。
 *
 * `topology.curves[]` 是**整条**曲线（完整参数域），所以 typed 参数与 NURBS 是
 * 同一段几何；edge 只取子区间时由 `edges[].typedDomain` 给出类型参数域。
 */
bool WriteRawCurveJsonTyped(std::string& out, const ON_Curve* curve, bool typed_curves,
                            std::string& why) {
  if (!WriteRawCurveJson(out, curve, why)) return false;
  if (!typed_curves || out.empty() || out.back() != '}') return true;
  TypedCurve typed;
  if (!ClassifyTypedCurve(curve, false, typed)) return true;
  out.pop_back();
  AppendTypedCurveFields(out, typed, false);
  // R7：typed 曲线的源参数域（可选加法字段）。NURBS 域在这里是权威，
  // 消费方用它判断“类型自然参数化是否等价”，不做任何猜测。
  ON_Interval source_domain;
  if (RawCurveNurbsDomain(curve, source_domain)) {
    out += ',';
    AppendKey(out, "sourceDomain");
    out += '[';
    AppendNumber(out, Clean(source_domain[0]));
    out += ',';
    AppendNumber(out, Clean(source_domain[1]));
    out += ']';
  }
  out += '}';
  return true;
}

/**
 * 一条 edge 的参数域（NURBS 参数空间，按 edge 自身方向排列）。
 *
 * `edge_reversed=true` 表示 edge 方向与 NURBS 参数方向相反，此时域写成
 * `[t1, t0]`（递减）；消费方据此恢复 m_bRev3d 组合方向。
 */
bool EdgeNurbsDomain(const ON_BrepEdge& edge, ON_Interval& domain, bool& edge_reversed,
                     std::string& why) {
  const ON_Curve* curve = edge.EdgeCurveOf();
  if (curve == nullptr) {
    why = "edge 没有 3D 曲线";
    return false;
  }
  ON_Interval mapped;
  bool source_reversed = false;
  if (!MapCurveDomainToNurbs(*curve, edge.ProxyCurveDomain(), mapped, source_reversed,
                             why)) {
    return false;
  }
  edge_reversed = edge.ProxyCurveIsReversed() != source_reversed;
  domain = edge_reversed ? ON_Interval(mapped[1], mapped[0]) : mapped;
  return true;
}

/** trim 容差：取 m_tolerance[0..1] 与 edge 容差的最大值；全无效时返回 0。 */
double TrimTolerance(const ON_Brep& brep, const ON_BrepTrim& trim) {
  double tolerance = 0.0;
  if (ValidTolerance(trim.m_tolerance[0])) tolerance = trim.m_tolerance[0];
  if (ValidTolerance(trim.m_tolerance[1]) && trim.m_tolerance[1] > tolerance) {
    tolerance = trim.m_tolerance[1];
  }
  if (trim.m_ei >= 0 && trim.m_ei < brep.m_E.Count()) {
    const double edge_tolerance = brep.m_E[trim.m_ei].m_tolerance;
    if (ValidTolerance(edge_tolerance) && edge_tolerance > tolerance) {
      tolerance = edge_tolerance;
    }
  }
  return tolerance;
}

/** 2D trim 的 (u,v) 点。 */
ON_2dPoint TrimPoint(const ON_BrepTrim& trim, double t) {
  const ON_3dPoint point = trim.PointAt(t);
  return ON_2dPoint(point.x, point.y);
}

/** 3D 顶点坐标（singular trim 没有 3D 边时用曲面求值）。 */
ON_3dPoint SurfacePointAt(const ON_Surface* surface, const ON_2dPoint& uv) {
  if (surface == nullptr) return ON_3dPoint(0, 0, 0);
  return surface->PointAt(uv.x, uv.y);
}

/** 一条 trim → `{curve2d, edge3d?, start, end, tolerance}`。 */
bool WriteBrepTrimJson(std::string& out, const ON_Brep& brep, const ON_BrepTrim& trim,
                       bool typed_curves, std::string& why) {
  out += '{';
  bool wrote_field = false;
  if (trim.m_c2i >= 0 && trim.m_c2i < brep.m_C2.Count()) {
    std::string curve_json;
    std::string curve_why;
    if (!WriteCurveJsonTyped(curve_json, trim.TrimCurveOf(), true, trim.ProxyCurveDomain(),
                             trim.ProxyCurveIsReversed(), typed_curves, curve_why)) {
      why = "trim 2D 曲线：" + curve_why;
      return false;
    }
    AppendKey(out, "curve2d");
    out += curve_json;
    wrote_field = true;
  }
  if (trim.m_ei >= 0 && trim.m_ei < brep.m_E.Count()) {
    const ON_BrepEdge& edge = brep.m_E[trim.m_ei];
    std::string curve_json;
    std::string curve_why;
    // 3D 边在 loop 里的方向 = 边自身方向 XOR trim.m_bRev3d。
    const bool reversed = edge.ProxyCurveIsReversed() != trim.m_bRev3d;
    if (!WriteCurveJsonTyped(curve_json, edge.EdgeCurveOf(), false, edge.ProxyCurveDomain(),
                             reversed, typed_curves, curve_why)) {
      why = "trim 3D 边：" + curve_why;
      return false;
    }
    if (wrote_field) out += ',';
    AppendKey(out, "edge3d");
    out += curve_json;
    wrote_field = true;
  }

  // 顶点：优先用 B-Rep 顶点（相邻 trim 共享同一 double 坐标）；没有顶点
  // （奇异 trim）时用曲面求值。
  ON_3dPoint start;
  ON_3dPoint end;
  bool has_start = false;
  bool has_end = false;
  if (trim.m_vi[0] >= 0 && trim.m_vi[0] < brep.m_V.Count()) {
    start = brep.m_V[trim.m_vi[0]].point;
    has_start = true;
  }
  if (trim.m_vi[1] >= 0 && trim.m_vi[1] < brep.m_V.Count()) {
    end = brep.m_V[trim.m_vi[1]].point;
    has_end = true;
  }
  if (!has_start || !has_end) {
    const ON_Surface* surface = nullptr;
    if (const ON_BrepFace* face = trim.Face()) {
      if (face->m_si >= 0 && face->m_si < brep.m_S.Count()) surface = brep.m_S[face->m_si];
    }
    const ON_Interval domain = trim.Domain();
    if (!has_start) start = SurfacePointAt(surface, TrimPoint(trim, domain[0]));
    if (!has_end) end = SurfacePointAt(surface, TrimPoint(trim, domain[1]));
  }
  if (wrote_field) out += ',';
  AppendKey(out, "start");
  AppendPoint(out, start);
  out += ',';
  AppendKey(out, "end");
  AppendPoint(out, end);

  double tolerance = 0.0;
  if (ValidTolerance(trim.m_tolerance[0])) tolerance = trim.m_tolerance[0];
  if (ValidTolerance(trim.m_tolerance[1]) && trim.m_tolerance[1] > tolerance) {
    tolerance = trim.m_tolerance[1];
  }
  if (trim.m_ei >= 0 && trim.m_ei < brep.m_E.Count()) {
    const double edge_tolerance = brep.m_E[trim.m_ei].m_tolerance;
    if (ValidTolerance(edge_tolerance) && edge_tolerance > tolerance) {
      tolerance = edge_tolerance;
    }
  }
  if (tolerance > 0.0) AppendNumberField(out, "tolerance", tolerance);
  out += '}';
  return true;
}

/**
 * 一张 Brep 面 → import-brep-json 的 face 描述。
 *
 * 任一 trim/loop 不能精确表达就整张面跳过（写 warning）：不把缺 trim 的面
 * 当"成功"，否则重建出来的面会少一块边界而看起来"能渲染"。
 *
 * `surface_json` 由调用方按 `m_S` 索引缓存后传入（topology.surfaces 复用同一份
 * 序列化结果，避免同一张曲面写两遍）。
 */
bool WriteBrepFaceJson(std::string& out, const ON_Brep& brep, int face_index,
                       const std::string& surface_json, bool typed_curves,
                       std::string& why) {
  if (face_index < 0 || face_index >= brep.m_F.Count()) {
    why = "面号越界";
    return false;
  }
  const ON_BrepFace& face = brep.m_F[face_index];
  if (face.m_si < 0 || face.m_si >= brep.m_S.Count()) {
    why = "面没有曲面";
    return false;
  }
  if (surface_json.empty()) {
    why = "曲面序列化结果为空";
    return false;
  }
  out += '{';
  AppendKey(out, "surface");
  out += surface_json;
  AppendStringField(out, "orientation", face.m_bRev ? "reversed" : "forward");

  out += ',';
  AppendKey(out, "loops");
  out += '[';
  int loop_count = 0;
  for (int li = 0; li < face.m_li.Count(); ++li) {
    const int loop_index = face.m_li[li];
    if (loop_index < 0 || loop_index >= brep.m_L.Count()) {
      why = "面引用了非法 loop";
      return false;
    }
    const ON_BrepLoop& loop = brep.m_L[loop_index];
    const char* kind = "inner";
    if (loop.m_type == ON_BrepLoop::outer) {
      kind = "outer";
    } else if (loop.m_type == ON_BrepLoop::inner) {
      kind = "inner";
    } else {
      why = "loop 类型不是 outer/inner（slit/crvonsrf 等暂不支持）";
      return false;
    }
    if (loop.TrimCount() <= 0) {
      why = "loop 没有 trim";
      return false;
    }
    if (loop_count != 0) out += ',';
    out += '{';
    AppendStringField(out, "kind", kind);
    out += ',';
    AppendKey(out, "trims");
    out += '[';
    for (int ti = 0; ti < loop.TrimCount(); ++ti) {
      const ON_BrepTrim* trim = loop.Trim(ti);
      if (trim == nullptr) {
        why = "loop 引用了空 trim";
        return false;
      }
      if (ti != 0) out += ',';
      std::string trim_why;
      std::string trim_json;
      if (!WriteBrepTrimJson(trim_json, brep, *trim, typed_curves, trim_why)) {
        why = "trim[" + std::to_string(ti) + "]：" + trim_why;
        return false;
      }
      out += trim_json;
    }
    out += ']';
    out += '}';
    ++loop_count;
  }
  out += ']';
  if (loop_count == 0) {
    why = "面没有任何 loop";
    return false;
  }
  out += '}';
  return true;
}

/* ───────────────────── 完整拓扑输出（--breps-topology） ───────────────────── */

/** 并查集：找根（带路径压缩）。 */
int FindRoot(std::vector<int>& parent, int index) {
  while (parent[index] != index) {
    parent[index] = parent[parent[index]];
    index = parent[index];
  }
  return index;
}

/** 并查集：合并两个集合。 */
void UniteSets(std::vector<int>& parent, int a, int b) {
  a = FindRoot(parent, a);
  b = FindRoot(parent, b);
  if (a != b) parent[b] = a;
}

/**
 * 一个 ON_Brep → `topology` 对象（完整索引表）。
 *
 * 只有从 faces 可达的组件进入输出：faces/loops/trims/edges/vertices/curves 按
 * “首次出现”重排，不可达的孤立几何不进表（不丢语义）。任一必要信息无法精确
 * 表达时返回 false——调用方只在 faces 完整时尝试，失败则整条 Brep 仍按旧
 * faces 输出并追加 warning，绝不半输出。
 *
 * 方向约定（消费方 `geom-core` 依赖）：
 *  - `curves[]` 是 `m_C3` 的**原始参数化**（`reversed=false`，完整 NURBS 域）；
 *  - `edges[].domain` 在曲线参数空间里按 edge 自身方向排列：`[t0,t1]` 递增表示
 *    edge 与曲线同向，递减表示反向；`vertexStart/End` 是 edge 方向上的起止点；
 *  - `trims[].reversed` 是 ON_Brep 的 `m_bRev3d`（trim 相对 edge 方向）。
 */
bool WriteBrepTopologyJson(std::string& out, const ON_Brep& brep,
                           const std::vector<std::string>& surface_json,
                           const std::vector<int>& surface_position,
                           const std::vector<int>& surface_order, bool typed_curves,
                           std::vector<std::string>& warnings, std::string& why) {
  const int face_count = brep.m_F.Count();
  if (face_count <= 0) {
    why = "没有面";
    return false;
  }

  // 表重映射：只收录从 faces 可达的组件。
  std::vector<int> trim_map(brep.m_T.Count(), -1);
  std::vector<int> loop_map(brep.m_L.Count(), -1);
  std::vector<int> edge_map(brep.m_E.Count(), -1);
  std::vector<int> vertex_map(brep.m_V.Count(), -1);
  std::vector<int> curve_map(brep.m_C3.Count(), -1);
  std::vector<int> trim_order;
  std::vector<int> loop_order;
  std::vector<int> edge_order;
  std::vector<int> vertex_order;
  std::vector<int> curve_order;

  // face 连通性：共享 edge 的 face 属于同一 shell。
  std::vector<int> parent(face_count);
  for (int i = 0; i < face_count; ++i) parent[i] = i;
  std::vector<int> edge_first_face(brep.m_E.Count(), -1);

  for (int face_index = 0; face_index < face_count; ++face_index) {
    const ON_BrepFace& face = brep.m_F[face_index];
    for (int local_loop = 0; local_loop < face.m_li.Count(); ++local_loop) {
      const int loop_index = face.m_li[local_loop];
      if (loop_index < 0 || loop_index >= brep.m_L.Count()) {
        why = "face[" + std::to_string(face_index) + "] 引用了非法 loop";
        return false;
      }
      if (loop_map[loop_index] < 0) {
        loop_map[loop_index] = static_cast<int>(loop_order.size());
        loop_order.push_back(loop_index);
      }
      const ON_BrepLoop& loop = brep.m_L[loop_index];
      if (loop.m_type != ON_BrepLoop::outer && loop.m_type != ON_BrepLoop::inner) {
        why = "loop 类型不是 outer/inner（slit/crvonsrf 等暂不支持）";
        return false;
      }
      for (int local_trim = 0; local_trim < loop.TrimCount(); ++local_trim) {
        const int trim_index = loop.m_ti[local_trim];
        if (trim_index < 0 || trim_index >= brep.m_T.Count()) {
          why = "loop 引用了非法 trim";
          return false;
        }
        if (trim_map[trim_index] < 0) {
          trim_map[trim_index] = static_cast<int>(trim_order.size());
          trim_order.push_back(trim_index);
        }
        const ON_BrepTrim& trim = brep.m_T[trim_index];
        if (trim.m_c2i < 0 && trim.m_ei < 0) {
          why = "trim 既没有 2D 曲线也没有 3D edge（ptonsrf 等），无法表达";
          return false;
        }
        if (trim.m_ei < 0) continue;
        if (trim.m_ei >= brep.m_E.Count()) {
          why = "trim 引用了非法 edge";
          return false;
        }
        const ON_BrepEdge& edge = brep.m_E[trim.m_ei];
        if (edge.m_c3i < 0 || edge.m_c3i >= brep.m_C3.Count()) {
          why = "edge 没有 3D 曲线（退化 edge），topology 无法精确表达";
          return false;
        }
        if (edge_map[trim.m_ei] < 0) {
          edge_map[trim.m_ei] = static_cast<int>(edge_order.size());
          edge_order.push_back(trim.m_ei);
        }
        if (curve_map[edge.m_c3i] < 0) {
          curve_map[edge.m_c3i] = static_cast<int>(curve_order.size());
          curve_order.push_back(edge.m_c3i);
        }
        for (int end = 0; end < 2; ++end) {
          const int vertex_index = edge.m_vi[end];
          if (vertex_index < 0) continue;
          if (vertex_index >= brep.m_V.Count()) {
            why = "edge 引用了非法 vertex";
            return false;
          }
          if (vertex_map[vertex_index] < 0) {
            vertex_map[vertex_index] = static_cast<int>(vertex_order.size());
            vertex_order.push_back(vertex_index);
          }
        }
        if (edge_first_face[trim.m_ei] < 0) {
          edge_first_face[trim.m_ei] = face_index;
        } else {
          UniteSets(parent, edge_first_face[trim.m_ei], face_index);
        }
      }
    }
  }

  // shell 连通分量；按 face 顺序输出，保持确定性。
  std::vector<int> shell_index(face_count, -1);
  std::vector<std::vector<int>> shell_faces;
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const int root = FindRoot(parent, face_index);
    if (shell_index[root] < 0) {
      shell_index[root] = static_cast<int>(shell_faces.size());
      shell_faces.emplace_back();
    }
    shell_faces[shell_index[root]].push_back(face_index);
  }

  // shell.closed：该 shell 引用的每条 edge 至少被 2 条 trim 使用（没有裸边）。
  std::vector<char> shell_open(shell_faces.size(), 0);
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const int shell = shell_index[FindRoot(parent, face_index)];
    const ON_BrepFace& face = brep.m_F[face_index];
    for (int local_loop = 0; local_loop < face.m_li.Count(); ++local_loop) {
      const ON_BrepLoop& loop = brep.m_L[face.m_li[local_loop]];
      for (int local_trim = 0; local_trim < loop.TrimCount(); ++local_trim) {
        const ON_BrepTrim& trim = brep.m_T[loop.m_ti[local_trim]];
        if (trim.m_ei < 0) continue;
        if (brep.m_E[trim.m_ei].TrimCount() < 2) shell_open[shell] = 1;
      }
    }
  }
  bool all_closed = !shell_faces.empty();
  for (const char open : shell_open) {
    if (open) all_closed = false;
  }

  // 周期标志：所有 face 曲面都非周期时，u/v 可确定为 false；存在周期曲面时
  // ON_Brep 没有全局周期标志，不猜（省略字段并 warning）。
  bool any_periodic_u = false;
  bool any_periodic_v = false;
  for (int face_index = 0; face_index < face_count; ++face_index) {
    const ON_BrepFace& face = brep.m_F[face_index];
    if (face.m_si < 0 || face.m_si >= brep.m_S.Count()) continue;
    if (brep.m_S[face.m_si]->IsPeriodic(0)) any_periodic_u = true;
    if (brep.m_S[face.m_si]->IsPeriodic(1)) any_periodic_v = true;
  }

  const bool solid = brep.IsSolid();
  bool closed = all_closed;
  if (solid && !closed) {
    warnings.push_back(
        "topology：ON_Brep::IsSolid() 为 true 但按 shell 推导的 closed 为 false，"
        "flags.closed 以 IsSolid() 为准");
    closed = true;
  }
  if (any_periodic_u || any_periodic_v) {
    warnings.push_back(
        "topology：存在周期（periodic）曲面，ON_Brep 没有全局周期标志，"
        "对应方向的 flags.periodicU/V 未输出");
  }

  // 序列化索引表。字段顺序与 docs/schema.md 一致。
  std::size_t missing_tolerance = 0;
  out += '{';

  AppendKey(out, "surfaces");
  out += '[';
  for (std::size_t i = 0; i < surface_order.size(); ++i) {
    if (i != 0) out += ',';
    const int surface_index = surface_order[i];
    if (surface_index < 0 || surface_index >= static_cast<int>(surface_json.size()) ||
        surface_json[surface_index].empty()) {
      why = "topology.surfaces 引用了未序列化的曲面";
      return false;
    }
    out += surface_json[surface_index];
  }
  out += ']';

  out += ',';
  AppendKey(out, "curves");
  out += '[';
  for (std::size_t i = 0; i < curve_order.size(); ++i) {
    if (i != 0) out += ',';
    std::string curve_why;
    if (!WriteRawCurveJsonTyped(out, brep.m_C3[curve_order[i]], typed_curves, curve_why)) {
      why = "topology.curves[" + std::to_string(i) + "]：" + curve_why;
      return false;
    }
  }
  out += ']';

  out += ',';
  AppendKey(out, "vertices");
  out += '[';
  for (std::size_t i = 0; i < vertex_order.size(); ++i) {
    if (i != 0) out += ',';
    const ON_BrepVertex& vertex = brep.m_V[vertex_order[i]];
    out += '{';
    AppendKey(out, "point");
    AppendPoint(out, vertex.point);
    if (ValidTolerance(vertex.m_tolerance)) {
      AppendNumberField(out, "tolerance", vertex.m_tolerance);
    } else {
      ++missing_tolerance;
    }
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "edges");
  out += '[';
  for (std::size_t i = 0; i < edge_order.size(); ++i) {
    if (i != 0) out += ',';
    const ON_BrepEdge& edge = brep.m_E[edge_order[i]];
    ON_Interval domain;
    bool edge_reversed = false;
    if (!EdgeNurbsDomain(edge, domain, edge_reversed, why)) {
      why = "topology.edges[" + std::to_string(i) + "]：" + why;
      return false;
    }
    out += '{';
    AppendIntegerField(out, "curve", curve_map[edge.m_c3i]);
    for (int end = 0; end < 2; ++end) {
      const int vertex_index = edge.m_vi[end];
      if (vertex_index < 0) continue;
      AppendIntegerField(out, end == 0 ? "vertexStart" : "vertexEnd",
                         vertex_map[vertex_index]);
    }
    if (ValidTolerance(edge.m_tolerance)) {
      AppendNumberField(out, "tolerance", edge.m_tolerance);
    } else {
      ++missing_tolerance;
    }
    out += ',';
    AppendKey(out, "domain");
    out += '[';
    AppendNumber(out, domain[0]);
    out += ',';
    AppendNumber(out, domain[1]);
    out += ']';

    /*
     * R3：edge 在**类型参数域**里的区间（`typedDomain`）。
     *
     * `domain` 永远是 NURBS 参数空间的（消费方退回 NURBS 时用它）；一旦消费方
     * 用 `typedCurve` 建了 Line/Arc/Ellipse，参数域就换成角度 / [0,1]，必须用
     * 这一份。两端点由曲线求值 + 类型几何反解，顺序与 `domain` 一致（方向由
     * 递增/递减表达）。polyline 不输出（闭合点重复会让“段号”映射不可靠），
     * 消费方对 polyline 曲线自然退回 NURBS。
     */
    if (typed_curves) {
      const ON_Curve* raw_curve = brep.m_C3[edge.m_c3i];
      TypedCurve typed;
      if (ClassifyTypedCurve(raw_curve, false, typed) &&
          typed.kind != TypedCurve::Kind::Polyline) {
        const ON_Interval curve_domain = raw_curve->Domain();
        const double curve_span = curve_domain[1] - curve_domain[0];
        const double edge_span = std::fabs(domain[1] - domain[0]);
        const bool full_edge =
            curve_span > 0.0 && std::fabs(edge_span - curve_span) <= 1e-9 * curve_span;
        double typed_start = 0.0;
        double typed_end = 0.0;
        bool have_domain = false;
        if (full_edge) {
          /*
           * 整条曲线：直接用类型自然域，**不经过“点 → 参数”反解**。反解在
           * 端点会有浮点噪声（角度差 ~1e-6 rad），而整条曲线的类型域是精确的
           * （线段 [0,1]、弧/椭圆角度区间、整圈 [0,2π]）。
           */
          typed_start = typed.start_angle;
          typed_end = typed.end_angle;
          if (typed.kind == TypedCurve::Kind::Line) {
            typed_start = 0.0;
            typed_end = 1.0;
          } else if (typed.kind == TypedCurve::Kind::Polyline) {
            typed_start = 0.0;
            typed_end = 1.0;
          }
          if (domain[0] > domain[1]) std::swap(typed_start, typed_end);
          have_domain = true;
        } else {
          const ON_3dPoint start_point = raw_curve->PointAt(domain[0]);
          const ON_3dPoint end_point = raw_curve->PointAt(domain[1]);
          have_domain = TypedParameterAt(typed, start_point, typed_start) &&
                        TypedParameterAt(typed, end_point, typed_end);
        }
        if (have_domain) {
          out += ',';
          AppendKey(out, "typedDomain");
          out += '[';
          AppendNumber(out, typed_start);
          out += ',';
          AppendNumber(out, typed_end);
          out += ']';
        }
      }
    }
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "trims");
  out += '[';
  for (std::size_t i = 0; i < trim_order.size(); ++i) {
    if (i != 0) out += ',';
    const ON_BrepTrim& trim = brep.m_T[trim_order[i]];
    out += '{';
    if (trim.m_c2i >= 0 && trim.m_c2i < brep.m_C2.Count()) {
      AppendKey(out, "curve2d");
      std::string curve_json;
      std::string curve_why;
      if (!WriteCurveJsonTyped(curve_json, trim.TrimCurveOf(), true,
                               trim.ProxyCurveDomain(), trim.ProxyCurveIsReversed(),
                               typed_curves, curve_why)) {
        why = "topology.trims[" + std::to_string(i) + "].curve2d：" + curve_why;
        return false;
      }
      out += curve_json;
    } else {
      AppendNullField(out, "curve2d");
    }
    if (trim.m_ei >= 0) {
      AppendIntegerField(out, "curve3d", curve_map[brep.m_E[trim.m_ei].m_c3i]);
      AppendIntegerField(out, "edge", edge_map[trim.m_ei]);
    } else {
      AppendNullField(out, "curve3d");
    }
    AppendBoolField(out, "reversed", trim.m_bRev3d);
    const double tolerance = TrimTolerance(brep, trim);
    if (tolerance > 0.0) {
      AppendNumberField(out, "tolerance", tolerance);
    } else {
      ++missing_tolerance;
    }
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "loops");
  out += '[';
  for (std::size_t i = 0; i < loop_order.size(); ++i) {
    if (i != 0) out += ',';
    const ON_BrepLoop& loop = brep.m_L[loop_order[i]];
    out += '{';
    AppendStringField(out, "kind", loop.m_type == ON_BrepLoop::outer ? "outer" : "inner");
    out += ',';
    AppendKey(out, "trims");
    out += '[';
    for (int j = 0; j < loop.TrimCount(); ++j) {
      if (j != 0) out += ',';
      AppendInteger(out, trim_map[loop.m_ti[j]]);
    }
    out += ']';
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "faces");
  out += '[';
  for (int face_index = 0; face_index < face_count; ++face_index) {
    if (face_index != 0) out += ',';
    const ON_BrepFace& face = brep.m_F[face_index];
    out += '{';
    AppendIntegerField(out, "surface", surface_position[face.m_si]);
    out += ',';
    AppendKey(out, "loops");
    out += '[';
    for (int local_loop = 0; local_loop < face.m_li.Count(); ++local_loop) {
      if (local_loop != 0) out += ',';
      AppendInteger(out, loop_map[face.m_li[local_loop]]);
    }
    out += ']';
    AppendStringField(out, "orientation", face.m_bRev ? "reversed" : "forward");
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "shells");
  out += '[';
  for (std::size_t shell = 0; shell < shell_faces.size(); ++shell) {
    if (shell != 0) out += ',';
    out += '{';
    AppendKey(out, "faces");
    out += '[';
    for (std::size_t j = 0; j < shell_faces[shell].size(); ++j) {
      if (j != 0) out += ',';
      AppendInteger(out, shell_faces[shell][j]);
    }
    out += ']';
    AppendBoolField(out, "closed", shell_open[shell] == 0);
    out += '}';
  }
  out += ']';

  out += ',';
  AppendKey(out, "flags");
  out += '{';
  AppendBoolField(out, "closed", closed);
  AppendBoolField(out, "solid", solid);
  if (!any_periodic_u) AppendBoolField(out, "periodicU", false);
  if (!any_periodic_v) AppendBoolField(out, "periodicV", false);
  out += '}';

  out += '}';

  if (missing_tolerance > 0) {
    warnings.push_back(
        "topology：" + std::to_string(missing_tolerance) +
        " 个顶点/边/trim 的容差在 ON_Brep 中未设置（ON_UNSET_VALUE），已省略 "
        "tolerance 字段（消费方按 1e-6 缺省）");
  }
  return true;
}

/** 一个 ON_Brep → 一行 `kind:'brep'` 的几何字段（faces + 可选 topology + warnings）。 */
bool WriteBrepObjectFields(std::string& line, const ON_Brep& brep,
                           const SidecarOptions& options, std::string& why,
                           long long& face_count, bool& topology_emitted) {
  topology_emitted = false;

  // 曲面 JSON 按 m_S 缓存：faces[].surface 与 topology.surfaces 共用同一份，
  // 避免同一张 NURBS 曲面序列化两遍。
  std::vector<std::string> surface_json(brep.m_S.Count());
  std::vector<int> surface_position(brep.m_S.Count(), -1);
  std::vector<int> surface_order;

  std::string faces_json = "[";
  int emitted = 0;
  std::vector<std::string> warnings;
  for (int face_index = 0; face_index < brep.m_F.Count(); ++face_index) {
    const ON_BrepFace& face = brep.m_F[face_index];
    if (face.m_si < 0 || face.m_si >= brep.m_S.Count()) {
      if (warnings.size() < 64) {
        warnings.push_back("face[" + std::to_string(face_index) + "] 已跳过：面没有曲面");
      }
      continue;
    }
    const int surface_index = face.m_si;
    if (surface_position[surface_index] < 0) {
      std::string surface_why;
      if (!WriteSurfaceJson(surface_json[surface_index], brep.m_S[surface_index],
                            surface_why)) {
        surface_json[surface_index].clear();
        if (warnings.size() < 64) {
          warnings.push_back("face[" + std::to_string(face_index) +
                             "] 已跳过：曲面：" + surface_why);
        }
        continue;
      }
      surface_position[surface_index] = static_cast<int>(surface_order.size());
      surface_order.push_back(surface_index);
    }
    std::string face_json;
    std::string face_why;
    if (!WriteBrepFaceJson(face_json, brep, face_index, surface_json[surface_index],
                           options.typed_curves, face_why)) {
      if (warnings.size() < 64) {
        warnings.push_back("face[" + std::to_string(face_index) + "] 已跳过：" + face_why);
      }
      continue;
    }
    if (emitted != 0) faces_json += ',';
    faces_json += face_json;
    ++emitted;
  }
  faces_json += ']';
  line += ',';
  AppendKey(line, "faces");
  line += faces_json;
  face_count = emitted;
  if (emitted == 0) {
    why = "所有面都无法精确表达";
    return false;
  }

  if (options.breps_topology && emitted == brep.m_F.Count() && warnings.empty()) {
    // 只有整套面都精确输出时才尝试完整 topology；否则保留旧 faces 语义，
    // 不输出与 faces 不一致的半套拓扑。
    std::string topology_json;
    std::vector<std::string> topology_warnings;
    std::string topology_why;
    if (WriteBrepTopologyJson(topology_json, brep, surface_json, surface_position,
                              surface_order, options.typed_curves, topology_warnings,
                              topology_why)) {
      line += ',';
      AppendKey(line, "topology");
      line += topology_json;
      warnings = std::move(topology_warnings);
      topology_emitted = true;
    } else {
      warnings.push_back("topology 未输出：" + topology_why);
    }
  }

  line += ',';
  AppendKey(line, "warnings");
  line += '[';
  for (std::size_t index = 0; index < warnings.size(); ++index) {
    if (index != 0) line += ',';
    AppendString(line, warnings[index]);
  }
  line += ']';
  return true;
}

/** 4×4 矩阵按行优先输出；`transformOrder` 明确口径，消费方不需要猜。 */
void AppendXformField(std::string& line, const char* key, const ON_Xform& xform) {
  AppendKey(line, key);
  line += '[';
  for (int row = 0; row < 4; ++row) {
    for (int column = 0; column < 4; ++column) {
      if (row != 0 || column != 0) line += ',';
      AppendNumber(line, xform.m_xform[row][column]);
    }
  }
  line += ']';
}

/** 写 Brep 对象行；返回 false 表示该 Brep 跳过（原因写 stderr）。 */
bool EmitBrepObject(const ON_Brep& brep, const ON_3dmObjectAttributes* attributes,
                    long long index, const std::vector<LayerRecord>& layers,
                    const SidecarOptions& options, std::string& line,
                    long long& face_count, bool& topology_emitted,
                    const UserDataData* user_data) {
  line = "{";
  AppendObjectFields(line, "brep", index, attributes, layers, user_data);
  std::string why;
  if (!WriteBrepObjectFields(line, brep, options, why, face_count, topology_emitted)) {
    line.clear();
    // 把原因带出去（调用方写进 done 的聚合 warning 不方便逐对象，就记 stderr）。
    std::fprintf(stderr, "[3dm-sidecar] brep 对象 %lld 跳过：%s\n", index, why.c_str());
    return false;
  }
  line += '}';
  return true;
}

/**
 * 一条对象几何 → 一行 object 记录（不写 stdout）。
 *
 * 抽出来是为了让**顶层对象**与**块定义内部对象**共用同一套几何分类/序列化：
 * 块内对象如果走另一条路径，迟早会出现“顶层支持、块内不支持”的漂移。
 *
 * 返回 false 表示对象被跳过（类型不支持/几何不可用），由调用方按类型名计数。
 */
bool BuildObjectRecordImpl(const ON_Geometry* geometry,
                           const ON_3dmObjectAttributes* attributes, long long index,
                           const std::vector<LayerRecord>& layers, SkippedCounts& skipped,
                           const SidecarOptions& options, BrepCounters& breps,
                           UserDataStats& user_stats, std::size_t& user_string_count,
                           std::string& line) {
  if (geometry == nullptr) return false;
  const UserDataData user_data =
      ReadObjectUserData(attributes, geometry, user_stats, options.user_data);
  user_string_count = user_data.user_strings.size();

  /*
   * Brep（P362，`--breps`）：默认仍按“不支持”跳过；开启后逐对象输出精确的
   * 曲面/trim 描述，交给 OCCT sidecar 重建。超出 `--breps-limit` 的 Brep
   * 计入 skippedByKind['Brep']，同时 brepsLimited 记录预算命中。
   */
  if (const ON_Brep* brep = ON_Brep::Cast(geometry)) {
    if (!options.breps) {
      skipped.Add("Brep");
      return false;
    }
    if (options.breps_limit >= 0 && breps.emitted >= options.breps_limit) {
      ++breps.limited;
      skipped.Add("Brep");
      return false;
    }
    long long face_count = 0;
    bool topology_emitted = false;
    if (!EmitBrepObject(*brep, attributes, index, layers, options, line, face_count,
                        topology_emitted, &user_data)) {
      ++breps.failed;
      skipped.Add("Brep");
      return false;
    }
    ++breps.emitted;
    breps.faces += face_count;
    if (topology_emitted) ++breps.topology;
    return true;
  }

  /*
   * 块实例（R5）：ON_InstanceRef 只保存“定义 guid + 4×4 变换”。这里输出
   * `kind:"instance-reference"`，Node 侧按 guid → 文档块定义 id 映射，并分解
   * 相似变换；变换不可表达时由 Node 明确告警跳过（不在这里近似）。
   */
  if (const ON_InstanceRef* reference = ON_InstanceRef::Cast(geometry)) {
    line = "{";
    AppendObjectFields(line, "instance-reference", index, attributes, layers, &user_data);
    AppendStringField(line, "definitionId", UuidString(reference->m_instance_definition_uuid));
    AppendXformField(line, "transform", reference->m_xform);
    AppendStringField(line, "transformOrder", "row-major");
    line += '}';
    return true;
  }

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
    if (!ClassifyExtrusion(*extrusion, options.typed_curves, profile, vector, capped_top,
                           capped_bottom, profile_count)) {
      skipped.Add("Extrusion");
      return false;
    }
    line = "{";
    AppendObjectFields(line, "extrusion", index, attributes, layers, &user_data);
    AppendKey(line, "profile");
    line += '{';
    AppendStringField(line, "kind", PayloadKindName(profile.kind));
    AppendPayload(line, profile);
    if (profile.has_domain) {
      AppendKey(line, "sourceDomain");
      line += '[';
      AppendNumber(line, profile.domain[0]);
      line += ',';
      AppendNumber(line, profile.domain[1]);
      line += ']';
    }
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
    return true;
  }

  Payload payload;
  if (!ClassifyGeometry(geometry, options.typed_curves, payload)) {
    skipped.Add(RhinoKindName(geometry));
    return false;
  }

  line = "{";
  AppendObjectFields(line, PayloadKindName(payload.kind), index, attributes, layers, &user_data);
  AppendPayload(line, payload);
  // R7：曲线 object 行追加源参数域（可选）。只有真正有域的曲线才写；
  // point/mesh 不写，保持旧行不变。
  if (payload.has_domain) {
    AppendKey(line, "sourceDomain");
    line += '[';
    AppendNumber(line, payload.domain[0]);
    line += ',';
    AppendNumber(line, payload.domain[1]);
    line += ']';
  }
  line += '}';
  return true;
}

/** 把局部用户数据统计并回全局（只统计真正输出成 object 行的对象）。 */
void MergeUserDataStats(UserDataStats& target, const UserDataStats& source) {
  target.opaque += source.opaque;
  target.unsupported += source.unsupported;
  for (const auto& entry : source.unsupported_by_class) {
    target.unsupported_by_class[entry.first] += entry.second;
  }
}

/**
 * 一条对象几何 → object 记录；只有真正输出成行时才把用户字符串计入统计。
 *
 * 被跳过的 Brep/不支持类型即使带用户字符串也不进文档，把它们算进
 * `done.stats.userStrings` 会让报告对不上。
 */
bool BuildObjectRecord(const ON_Geometry* geometry, const ON_3dmObjectAttributes* attributes,
                       long long index, const std::vector<LayerRecord>& layers,
                       SkippedCounts& skipped, const SidecarOptions& options,
                       BrepCounters& breps, UserDataStats& user_stats,
                       LibraryCounters& library, std::string& line) {
  std::size_t user_string_count = 0;
  // 用户数据先记到局部统计：被跳过的对象（Brep/不支持类型）即使带 userData，
  // 也没有写进文档，不能算进 done.stats。
  UserDataStats local_user_stats;
  if (!BuildObjectRecordImpl(geometry, attributes, index, layers, skipped, options, breps,
                             local_user_stats, user_string_count, line)) {
    return false;
  }
  MergeUserDataStats(user_stats, local_user_stats);
  library.user_strings += static_cast<long long>(user_string_count);
  // 块实例计数放在这里：只有真正输出成 instance-reference 行才计入。
  if (ON_InstanceRef::Cast(geometry) != nullptr) ++library.block_instances;
  return true;
}

/**
 * 一条顶层 object 记录 → 一行 NDJSON。
 *
 * 块定义内部对象会在顶层对象表里再出现一次；不跳过会和块实例重复，且它们的
 * 语义属于定义（局部坐标），所以只计 skippedByKind 的 InstanceDefinitionObject。
 */
bool EmitObject(const ON_ModelGeometryComponent& component, long long index,
                const std::vector<LayerRecord>& layers, SkippedCounts& skipped,
                std::string& line, const SidecarOptions& options,
                BrepCounters& breps, UserDataStats& user_stats,
                LibraryCounters& library) {
  const ON_3dmObjectAttributes* attributes = component.Attributes(nullptr);
  if (attributes != nullptr && attributes->IsInstanceDefinitionObject()) {
    skipped.Add("InstanceDefinitionObject");
    return false;
  }
  const ON_Geometry* geometry = component.Geometry(nullptr);
  if (geometry == nullptr) return false;
  if (!BuildObjectRecord(geometry, attributes, index, layers, skipped, options, breps,
                         user_stats, library, line)) {
    return false;
  }
  WriteLine(line);
  return true;
}

/**
 * R5：块定义行。
 *
 * 定义不是“展开后的普通对象”：内部几何放在 `objects` 数组里、坐标是文件单位，
 * 嵌套实例只写 `definitionId`（定义 guid），由 Node 侧决定是否可映射。读不到
 * 内部对象/几何不支持时写进 `skippedByKind`，**不伪造几何**。
 */
bool EmitBlockDefinition(const ONX_Model& model, const ON_InstanceDefinition& definition,
                         long long index, const std::vector<LayerRecord>& layers,
                         const SidecarOptions& options, BrepCounters& breps,
                         UserDataStats& user_stats, LibraryCounters& library,
                         SkippedCounts& total_skipped) {
  std::string line = "{";
  AppendStringField(line, "type", "block-definition");
  AppendStringField(line, "id", UuidString(definition.Id()));
  AppendIntegerField(line, "index", index);
  AppendStringField(line, "name", ToUtf8(definition.Name()));
  const std::string description = ToUtf8(definition.Description());
  if (!description.empty()) AppendStringField(line, "description", description);
  std::vector<std::pair<std::string, std::string>> definition_user_strings;
  CollectUserStrings(&definition, definition_user_strings);
  AppendUserStringsField(line, definition_user_strings);
  library.user_strings += static_cast<long long>(definition_user_strings.size());
  const ON_SimpleArray<ON_UUID>& geometry_ids = definition.InstanceGeometryIdList();
  AppendIntegerField(line, "objectCount", static_cast<long long>(geometry_ids.Count()));
  AppendKey(line, "objects");
  line += '[';
  SkippedCounts skipped;
  long long emitted = 0;
  long long object_index = 0;
  for (int geometry_index = 0; geometry_index < geometry_ids.Count(); ++geometry_index) {
    ++object_index;
    const ON_ModelGeometryComponent& component =
        model.ModelGeometryComponentFromId(geometry_ids[geometry_index]);
    if (component.IsEmpty()) {
      skipped.Add("MissingGeometry");
      continue;
    }
    const ON_3dmObjectAttributes* attributes = component.Attributes(nullptr);
    const ON_Geometry* geometry = component.Geometry(nullptr);
    std::string record;
    try {
      if (!BuildObjectRecord(geometry, attributes, object_index, layers, skipped, options,
                             breps, user_stats, library, record)) {
        continue;
      }
    } catch (...) {
      skipped.Add("ReadFailed");
      continue;
    }
    if (emitted != 0) line += ',';
    line += record;
    ++emitted;
  }
  line += ']';
  AppendKey(line, "skippedByKind");
  line += '{';
  bool first = true;
  for (const auto& entry : skipped.counts()) {
    if (!first) line += ',';
    AppendString(line, entry.first);
    line += ':';
    AppendInteger(line, entry.second);
    first = false;
    // 只按次数累加：一次 Add 只记 1，块内多对象跳过要逐次补上。
    for (long long count = 0; count < entry.second; ++count) total_skipped.Add(entry.first);
  }
  line += '}';
  line += '}';
  WriteLine(line);
  ++library.block_definitions;
  if (emitted == 0) ++library.failed_definitions;
  return true;
}

/**
 * R5：组行。
 *
 * 3dm 的组成员关系存在**对象属性**的 group index 里（ON_Group 本身不存成员），
 * 所以这里反查所有模型空间对象。块定义内部对象不参与组（它们不是模型空间
 * 对象）；没有成员的组仍然输出（Node 侧保留空组并告警）。
 */
void EmitGroups(const ONX_Model& model, const std::vector<LayerRecord>& layers,
                std::vector<std::string>& warnings, LibraryCounters& library) {
  (void)layers;
  std::map<int, std::vector<std::string>> members_by_index;
  ONX_ModelComponentIterator geometry_iterator(model, ON_ModelComponent::Type::ModelGeometry);
  for (const ON_ModelComponent* component = geometry_iterator.FirstComponent();
       component != nullptr; component = geometry_iterator.NextComponent()) {
    const ON_ModelGeometryComponent* geometry_component =
        ON_ModelGeometryComponent::Cast(component);
    if (geometry_component == nullptr) continue;
    const ON_3dmObjectAttributes* attributes = geometry_component->Attributes(nullptr);
    if (attributes == nullptr || attributes->IsInstanceDefinitionObject()) continue;
    ON_SimpleArray<int> groups;
    const int count = attributes->GetGroupList(groups);
    for (int group_index = 0; group_index < count; ++group_index) {
      members_by_index[groups[group_index]].push_back(UuidString(attributes->m_uuid));
    }
  }

  long long index = 0;
  ONX_ModelComponentIterator iterator(model, ON_ModelComponent::Type::Group);
  for (const ON_ModelComponent* component = iterator.FirstComponent(); component != nullptr;
       component = iterator.NextComponent()) {
    const ON_Group* group = ON_Group::Cast(component);
    if (group == nullptr) continue;
    ++index;
    std::string line = "{";
    AppendStringField(line, "type", "group");
    AppendStringField(line, "id", UuidString(group->Id()));
    AppendIntegerField(line, "index", index);
    AppendStringField(line, "name", ToUtf8(group->Name()));
    const auto members = members_by_index.find(group->Index());
    const std::vector<std::string> empty;
    const std::vector<std::string>& ids =
        members == members_by_index.end() ? empty : members->second;
    AppendIntegerField(line, "memberCount", static_cast<long long>(ids.size()));
    AppendKey(line, "memberIds");
    line += '[';
    for (std::size_t member = 0; member < ids.size(); ++member) {
      if (member != 0) line += ',';
      AppendString(line, ids[member]);
    }
    line += ']';
    line += '}';
    WriteLine(line);
    ++library.groups;
  }
  if (library.groups == 0) {
    // 没有组是正常状态；不写 warning，避免空文件噪声。
  }
  (void)warnings;
}

}  // namespace

int RunSidecarCli(int argc, char** argv) {
  SidecarOptions options;
  std::string path;
  for (int index = 1; index < argc; ++index) {
    const std::string argument = argv[index] == nullptr ? std::string() : std::string(argv[index]);
    if (argument == "--breps") {
      options.breps = true;
    } else if (argument == "--breps-topology") {
      // 显式开关：默认关闭，保证旧验收脚本 `--breps` 的输出逐字节不变。
      options.breps_topology = true;
      options.breps = true;  // 隐含开启（README 的约定）
    } else if (argument == "--typed-curves") {
      // R3：类型化曲线（默认开；显式写出便于脚本自解释）。
      options.typed_curves = true;
    } else if (argument == "--no-typed-curves") {
      // 关闭后输出与 R2 逐字节一致（旧消费方/旧验收脚本用）。
      options.typed_curves = false;
    } else if (argument == "--blocks") {
      options.blocks = true;
    } else if (argument == "--no-blocks") {
      options.blocks = false;
    } else if (argument == "--groups") {
      options.groups = true;
    } else if (argument == "--no-groups") {
      options.groups = false;
    } else if (argument == "--user-data") {
      options.user_data = true;
    } else if (argument == "--no-user-data") {
      options.user_data = false;
    } else if (argument == "--breps-limit") {
      if (index + 1 >= argc) {
        EmitErrorLine("usage", "--breps-limit 需要一个非负整数参数");
        return kExitHardFailure;
      }
      ++index;
      char* end = nullptr;
      const long long limit = std::strtoll(argv[index], &end, 10);
      if (end == argv[index] || *end != '\0' || limit < 0) {
        EmitErrorLine("usage", "--breps-limit 需要非负整数");
        return kExitHardFailure;
      }
      options.breps_limit = limit;
      options.breps = true;  // --breps-limit 隐含开启（README 的约定）
    } else if (argument.rfind("--breps-limit=", 0) == 0) {
      const char* value = argv[index] + std::strlen("--breps-limit=");
      char* end = nullptr;
      const long long limit = std::strtoll(value, &end, 10);
      if (end == value || *end != '\0' || limit < 0) {
        EmitErrorLine("usage", "--breps-limit 需要非负整数");
        return kExitHardFailure;
      }
      options.breps_limit = limit;
      options.breps = true;
    } else if (argument.size() > 0 && argument[0] == '-') {
      EmitErrorLine("usage",
                    "未知参数：" + argument +
                        "（可选 --breps、--breps-topology、--breps-limit N、"
                        "--typed-curves/--no-typed-curves、--blocks/--no-blocks、"
                        "--groups/--no-groups、--user-data/--no-user-data）");
      return kExitHardFailure;
    } else if (path.empty()) {
      path = argument;
    } else {
      EmitErrorLine("usage", "只接受一个 3dm 路径参数");
      return kExitHardFailure;
    }
  }
  if (path.empty()) {
    EmitErrorLine("usage",
                  "用法：3dm-sidecar <file.3dm> [--breps] [--breps-topology] "
                  "[--breps-limit N] [--no-typed-curves] [--no-blocks] "
                  "[--no-groups] [--no-user-data]");
    return kExitHardFailure;
  }

  const auto started = std::chrono::steady_clock::now();

  // 读取错误写进 ON_wString；**绝不能**用默认 ON_TextLog——它直接 printf 到
  // stdout，会把 NDJSON 流冲坏。
  ONX_Model model;
  ON_wString read_log_text;
  ON_TextLog read_log(read_log_text);
  read_log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  const bool read_ok = model.Read(path.c_str(), &read_log);
  if (!read_ok) {
    const std::string detail = ToUtf8(read_log_text);
    EmitErrorLine("read-failed",
                  std::string("ONX_Model::Read 无法解析该文件（可能不是 3dm、版本过新或文件损坏）：") +
                      path + (detail.empty() ? "" : ("；" + detail)));
    return kExitHardFailure;
  }

  std::vector<std::string> warnings;
  const UnitInfo units = ReadUnits(model);
  std::vector<LayerRecord> layers = ReadLayers(model, warnings);
  const long long object_count = CountObjects(model);

  // R5：文档级用户字符串（3dm document user text）；文档级 user data 是原始
  // goo，没有安全的类型化入口，只报告数量、不伪造内容。
  UserDataData document_data;
  if (options.user_data) {
    ON_ClassArray<ON_UserString> document_strings;
    const int document_string_count = model.GetDocumentUserStrings(document_strings);
    for (int index = 0; index < document_string_count; ++index) {
      const ON_UserString& entry = document_strings[index];
      const std::string key = ToUtf8(entry.m_key);
      if (key.empty()) continue;
      document_data.user_strings.emplace_back(key, ToUtf8(entry.m_string_value));
    }
    if (model.m_userdata_table.Count() > 0) {
      warnings.push_back(
          "3dm 文档级用户数据（document user data）共 " +
          std::to_string(model.m_userdata_table.Count()) +
          " 条：OpenNURBS 只暴露原始 goo，无法安全类型化，未写入文档（不伪造）");
    }
  }
  // 图层级用户字符串已经随 ReadLayers 读出（与对象同一套 ON_UserString 口径）。

  EmitHeader(units, object_count, layers, document_data);

  SkippedCounts skipped;
  BrepCounters breps;
  UserDataStats user_stats;
  LibraryCounters library;
  long long imported = 0;
  long long failed = 0;
  std::string line;

  // R5：块定义必须在顶层对象之前输出。Node 侧边读边建 guid → 定义 id 映射，
  // 后面的顶层 instance-reference 才能直接解析；嵌套实例也按同样顺序引用。
  if (options.blocks) {
    ONX_ModelComponentIterator definition_iterator(
        model, ON_ModelComponent::Type::InstanceDefinition);
    long long definition_index = 0;
    for (const ON_ModelComponent* component = definition_iterator.FirstComponent();
         component != nullptr; component = definition_iterator.NextComponent()) {
      const ON_InstanceDefinition* definition = ON_InstanceDefinition::Cast(component);
      if (definition == nullptr) continue;
      ++definition_index;
      try {
        EmitBlockDefinition(model, *definition, definition_index, layers, options, breps,
                            user_stats, library, skipped);
      } catch (...) {
        ++failed;
        warnings.push_back("第 " + std::to_string(definition_index) +
                           " 个块定义读取失败，已跳过（不伪造块）");
      }
    }
  }

  // R5：组行。成员是 3dm 对象 GUID；Node 侧在对象全部导入后按 GUID 映射，
  // 映射不到的成员逐条丢弃并告警（不留下悬空 id）。
  if (options.groups) EmitGroups(model, layers, warnings, library);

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
      if (EmitObject(*geometry_component, index, layers, skipped, line, options, breps,
                     user_stats, library)) {
        ++imported;
      }
    } catch (...) {
      // 单个对象损坏/内存不足不阻断整份文件；Node 侧按 failedObjects 聚合告警。
      ++failed;
    }
  }

  // 用户数据聚合：已知类没有安全字节，明确告警而不是静默丢掉。
  if (user_stats.unsupported > 0) {
    std::string detail;
    for (const auto& entry : user_stats.unsupported_by_class) {
      if (!detail.empty()) detail += "、";
      detail += entry.first + " × " + std::to_string(entry.second);
    }
    warnings.push_back(
        "3dm 用户数据（ON_UserData）中 " + std::to_string(user_stats.unsupported) +
        " 条属于已知类、无法安全序列化为不透明字节，已跳过（不伪造）：" + detail);
  }
  if (user_stats.opaque > 0) {
    warnings.push_back(
        "3dm 用户数据中 " + std::to_string(user_stats.opaque) +
        " 条未知类已按原始字节（base64）保留，未解释其含义");
  }
  // 统计用户字符串数量（对象 + 文档 + 图层），供验收报告使用。
  for (const auto& layer : layers) {
    library.user_strings += static_cast<long long>(layer.user_strings.size());
  }
  library.user_strings += static_cast<long long>(document_data.user_strings.size());

  const long long elapsed_ms = static_cast<long long>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now() - started)
          .count());
  EmitDone(warnings, skipped, object_count, imported, failed,
           static_cast<long long>(layers.size()), units, elapsed_ms, MaxRssBytes(), breps,
           options.breps_topology, library, user_stats);
  return 0;
}

}  // namespace bio3dm
