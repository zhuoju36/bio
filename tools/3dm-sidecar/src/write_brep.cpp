/**
 * `--write-brep-json`：中性 Brep JSON → ON_Brep → `.3dm`。
 *
 * 输入两种（自动识别，均可 NDJSON 每行一条）：
 *  1. 3dm sidecar 的 `kind:"brep"` 行（必须带 `--breps-topology` 输出的
 *     `topology` 索引表；faces-only 旧行明确拒绝）；
 *  2. geom-core 的中性文档 `{"format":"bio-geom","version":1,"brep":{…}}`。
 *
 * 重建映射（详见 README）：
 *  - `surfaces` → `m_S`：plane / NURBS / revolution / extrusion；
 *  - `curves`   → `m_C3`（3D）与 `m_C2`（2D trim）；sidecar 行内联的 2D 曲线
 *    进入 `m_C2`，bio-geom 的合并曲线表按“被 edge 引用 = 3D、被 trim.curve2d
 *    引用 = 2D”拆分；
 *  - `vertices` → `m_V`，`edges` → `m_E`，`trims` → `m_T`，`loops` → `m_L`，
 *    `faces` → `m_F`；
 *  - 方向：`m_bRev3d = trim.reversed`（sidecar 口径，即 ON 的 m_bRev3d）；
 *    bio-geom 的 `Trim.reversed` 是相对曲线参数方向，写回时异或 edge.domain
 *    是否递减；`edge.domain` 递减 → edge 的 proxy 反向（`ON_CurveProxy::Reverse`
 *    后把 this-domain 恢复成递增，与 ON_BrepEdge::Read 的状态一致）；
 *  - 容差：字段缺省时用 `--tolerance`（缺省 1e-6）或 bio-geom 的
 *    `brep.tolerance`；边/顶点/trim 容差逐个写回；
 *  - 平面曲面在 JSON 里只有 origin/normal/xAxis，没有 extents/domain：从
 *    “trim 的 2D 起点 vs 对应 3D 顶点”的对应关系拟合仿射映射，恢复参数域，
 *    否则 2D trim 与 3D 边会对不上（真实文件里约 20% 的平面面不是恒等映射）。
 *
 * 写回后自检：与输入的面/边/trim/顶点数逐项比较、`ON_Brep::IsValid()`、
 * `IsSolid()`、以及“每个 trim 的 2D 起点经曲面求值后与 3D 顶点的最大距离”。
 * 任一硬性检查失败 → stderr 可读原因 + 非 0，且不写半份文件（先写临时文件，
 * 成功后 rename）。
 */

#include "write_brep.h"

#include <algorithm>
#include <cerrno>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <utility>
#include <vector>

#if defined(_WIN32)
#include <process.h>
#else
#include <unistd.h>
#endif

#include "opennurbs.h"

#include "json_parser.h"
#include "json_writer.h"

namespace bio3dm {
namespace {

/** 与读路径一致：2 = 参数/读取/构造硬失败。 */
constexpr int kExitHardFailure = 2;

/** 缺省建模容差（与 geom-core 的 DEFAULT_MODEL_TOLERANCE 一致）。 */
constexpr double kDefaultTolerance = 1.0e-6;

/** 2π；避免各编译器对 M_PI 的可见性差异。 */
constexpr double kTwoPi = 6.283185307179586476925286766559;

/** 错误信息截断长度。 */
constexpr std::size_t kMessageMaxChars = 4000;

void LogError(const std::string& message) {
  std::fprintf(stderr, "[3dm-sidecar] %s\n", message.c_str());
}

void LogWarning(const std::string& message) {
  std::fprintf(stderr, "[3dm-sidecar] 警告：%s\n", message.c_str());
}

std::string Truncate(const std::string& value, std::size_t max_chars) {
  if (value.size() <= max_chars) return value;
  return value.substr(0, max_chars) + "…（已截断）";
}

long long ProcessId() {
#if defined(_WIN32)
  return static_cast<long long>(_getpid());
#else
  return static_cast<long long>(getpid());
#endif
}

/* ─────────────────────────── 命令行 ─────────────────────────── */

struct WriteOptions {
  std::string input;
  std::string output;
  bool has_units = false;
  ON::LengthUnitSystem units = ON::LengthUnitSystem::Meters;
  bool has_tolerance = false;
  double tolerance = kDefaultTolerance;
};

const char* WriteUsage() {
  return "用法：3dm-sidecar --write-brep-json <input.json|-> --out <file.3dm>\n"
         "                   [--units m|mm|cm|dm|km|in|ft|yd|mi|μm|nm]\n"
         "                   [--tolerance 1e-6]\n"
         "\n"
         "输入：单 Brep 的 bio-geom 文档（format:\"bio-geom\"）或 3dm sidecar\n"
         "      --breps-topology 输出的 Brep 行；支持 NDJSON（每行一个 Brep，\n"
         "      header/done 行自动跳过）。旧 faces-only 行会被明确拒绝。\n";
}

/** `--units` 字符串 → ON 单位枚举；与读路径的短名一一对应。 */
bool ParseUnitName(const std::string& text, ON::LengthUnitSystem& out) {
  if (text == "m") {
    out = ON::LengthUnitSystem::Meters;
  } else if (text == "mm") {
    out = ON::LengthUnitSystem::Millimeters;
  } else if (text == "cm") {
    out = ON::LengthUnitSystem::Centimeters;
  } else if (text == "dm") {
    out = ON::LengthUnitSystem::Decimeters;
  } else if (text == "dam") {
    out = ON::LengthUnitSystem::Dekameters;
  } else if (text == "hm") {
    out = ON::LengthUnitSystem::Hectometers;
  } else if (text == "km") {
    out = ON::LengthUnitSystem::Kilometers;
  } else if (text == "μm" || text == "um") {
    out = ON::LengthUnitSystem::Microns;
  } else if (text == "nm") {
    out = ON::LengthUnitSystem::Nanometers;
  } else if (text == "in") {
    out = ON::LengthUnitSystem::Inches;
  } else if (text == "ft") {
    out = ON::LengthUnitSystem::Feet;
  } else if (text == "yd") {
    out = ON::LengthUnitSystem::Yards;
  } else if (text == "mi") {
    out = ON::LengthUnitSystem::Miles;
  } else {
    return false;
  }
  return true;
}

bool ParseWriteOptions(int argc, char** argv, WriteOptions& options, std::string& error) {
  for (int index = 1; index < argc; ++index) {
    const std::string argument =
        argv[index] == nullptr ? std::string() : std::string(argv[index]);
    auto take_value = [&](const char* name, std::string& target) -> bool {
      if (index + 1 >= argc) {
        error = std::string(name) + " 需要一个参数";
        return false;
      }
      ++index;
      target = argv[index] == nullptr ? std::string() : std::string(argv[index]);
      return true;
    };
    if (argument == "--write-brep-json") {
      if (!take_value("--write-brep-json", options.input)) return false;
    } else if (argument.rfind("--write-brep-json=", 0) == 0) {
      options.input = argument.substr(std::strlen("--write-brep-json="));
      if (options.input.empty()) {
        error = "--write-brep-json= 需要一个文件路径或 -";
        return false;
      }
    } else if (argument == "--out") {
      if (!take_value("--out", options.output)) return false;
    } else if (argument.rfind("--out=", 0) == 0) {
      options.output = argument.substr(std::strlen("--out="));
      if (options.output.empty()) {
        error = "--out= 需要一个文件路径";
        return false;
      }
    } else if (argument == "--units") {
      std::string value;
      if (!take_value("--units", value)) return false;
      if (!ParseUnitName(value, options.units)) {
        error = "未知单位：" + value + "（支持 m/mm/cm/dm/km/in/ft/yd/mi/μm/nm）";
        return false;
      }
      options.has_units = true;
    } else if (argument.rfind("--units=", 0) == 0) {
      const std::string value = argument.substr(std::strlen("--units="));
      if (!ParseUnitName(value, options.units)) {
        error = "未知单位：" + value + "（支持 m/mm/cm/dm/km/in/ft/yd/mi/μm/nm）";
        return false;
      }
      options.has_units = true;
    } else if (argument == "--tolerance") {
      std::string value;
      if (!take_value("--tolerance", value)) return false;
      char* end = nullptr;
      errno = 0;
      const double parsed = std::strtod(value.c_str(), &end);
      if (errno != 0 || end == value.c_str() || *end != '\0' || !std::isfinite(parsed) ||
          parsed <= 0.0) {
        error = "--tolerance 需要有限正数，实际为：" + value;
        return false;
      }
      options.tolerance = parsed;
      options.has_tolerance = true;
    } else if (argument.rfind("--tolerance=", 0) == 0) {
      const std::string value = argument.substr(std::strlen("--tolerance="));
      char* end = nullptr;
      errno = 0;
      const double parsed = std::strtod(value.c_str(), &end);
      if (errno != 0 || end == value.c_str() || *end != '\0' || !std::isfinite(parsed) ||
          parsed <= 0.0) {
        error = "--tolerance 需要有限正数，实际为：" + value;
        return false;
      }
      options.tolerance = parsed;
      options.has_tolerance = true;
    } else if (argument == "-h" || argument == "--help") {
      std::fputs(WriteUsage(), stdout);
      std::exit(0);
    } else if (!argument.empty() && argument[0] == '-') {
      error = "未知参数：" + argument;
      return false;
    } else {
      error = "多余的位置参数：" + argument + "（输入请用 --write-brep-json）";
      return false;
    }
  }
  if (options.input.empty()) {
    error = "缺少 --write-brep-json <input.json|->";
    return false;
  }
  if (options.output.empty()) {
    error = "缺少 --out <file.3dm>";
    return false;
  }
  if (options.output == "-") {
    error = "--out 不支持 stdout（.3dm 是二进制文件）";
    return false;
  }
  return true;
}

/* ─────────────────────────── JSON 小工具 ─────────────────────────── */

bool SetError(std::string& error, const std::string& message) {
  if (error.empty()) error = message;
  return false;
}

bool RequireObject(const JsonValue& value, const std::string& path, std::string& error) {
  if (!value.IsObject()) {
    return SetError(error, path + "：期望 JSON 对象");
  }
  return true;
}

bool RequireMember(const JsonValue& object, const char* key, const std::string& path,
                   const JsonValue*& out, std::string& error) {
  out = object.Find(key);
  if (out == nullptr) {
    return SetError(error, path + "：缺少字段 `" + key + "`");
  }
  return true;
}

bool GetNumber(const JsonValue& value, const std::string& path, double& out,
               std::string& error) {
  if (!value.IsNumber()) {
    return SetError(error, path + "：期望数字");
  }
  if (!std::isfinite(value.number)) {
    return SetError(error, path + "：数字必须是有限值");
  }
  out = value.number;
  return true;
}

bool GetOptionalNumber(const JsonValue& object, const char* key, const std::string& path,
                       bool& has_value, double& out, std::string& error) {
  const JsonValue* value = object.Find(key);
  if (value == nullptr || value->IsNull()) {
    has_value = false;
    return true;
  }
  has_value = true;
  return GetNumber(*value, path + "." + key, out, error);
}

bool GetInt(const JsonValue& value, const std::string& path, int& out,
            std::string& error) {
  double number = 0.0;
  if (!GetNumber(value, path, number, error)) return false;
  if (std::floor(number) != number || number < -2147483648.0 || number > 2147483647.0) {
    return SetError(error, path + "：期望 32 位整数");
  }
  out = static_cast<int>(number);
  return true;
}

bool GetBool(const JsonValue& value, const std::string& path, bool& out,
             std::string& error) {
  if (!value.IsBool()) {
    return SetError(error, path + "：期望布尔值");
  }
  out = value.boolean;
  return true;
}

bool GetString(const JsonValue& value, const std::string& path, std::string& out,
               std::string& error) {
  if (!value.IsString()) {
    return SetError(error, path + "：期望字符串");
  }
  out = value.text;
  return true;
}

bool GetOptionalBool(const JsonValue& object, const char* key, const std::string& path,
                     bool& out, std::string& error) {
  const JsonValue* value = object.Find(key);
  if (value == nullptr || value->IsNull()) return true;
  return GetBool(*value, path + "." + key, out, error);
}

bool GetOptionalString(const JsonValue& object, const char* key,
                       const std::string& path, std::string& out,
                       std::string& error) {
  const JsonValue* value = object.Find(key);
  if (value == nullptr || value->IsNull()) return true;
  return GetString(*value, path + "." + key, out, error);
}

bool GetFixedArray(const JsonValue& value, const std::string& path, std::size_t count,
                   std::vector<double>& out, std::string& error) {
  if (!value.IsArray() || value.items.size() != count) {
    return SetError(error, path + "：期望长度 " + std::to_string(count) + " 的数字数组");
  }
  out.resize(count);
  for (std::size_t index = 0; index < count; ++index) {
    if (!GetNumber(value.items[index], path + "[" + std::to_string(index) + "]", out[index],
                   error)) {
      return false;
    }
  }
  return true;
}

bool GetPoint3(const JsonValue& value, const std::string& path, ON_3dPoint& out,
               std::string& error) {
  std::vector<double> coordinates;
  if (!GetFixedArray(value, path, 3, coordinates, error)) return false;
  out = ON_3dPoint(coordinates[0], coordinates[1], coordinates[2]);
  return true;
}

bool GetVector3(const JsonValue& value, const std::string& path, ON_3dVector& out,
                std::string& error) {
  std::vector<double> coordinates;
  if (!GetFixedArray(value, path, 3, coordinates, error)) return false;
  out = ON_3dVector(coordinates[0], coordinates[1], coordinates[2]);
  if (out.Length() <= 0.0 || !std::isfinite(out.Length())) {
    return SetError(error, path + "：向量长度必须为正");
  }
  return true;
}

/* ─────────────────────────── 中间表示 ─────────────────────────── */

/** 一条 NURBS 曲线的完整描述（结点已展开成完整向量）。 */
struct CurveSpec {
  int degree = 0;
  std::vector<double> knots;  // 完整结点向量：len = 控制点数 + degree + 1
  std::vector<ON_3dPoint> points;
  std::vector<double> weights;  // rational == true 时与控制点同长
  bool rational = false;
  bool two_dimensional = false;
  bool reversed = false;
  // sidecar JSON 的 rational poles 是齐次坐标；bio-geom 的 controlPoints 是欧氏坐标。
  bool homogeneous_poles = false;
  std::string source_kind;
  /*
   * R3：来源是**类型化**曲线（line/arc/ellipse/polyline）时，输入 JSON 的
   * edge.domain / trim.curve2d.domain 是“类型自然参数域”（线段 [0,1]、角度、
   * 折线段号归一化），而 ON_Brep 里存的是这里构造出的 NURBS 参数域。
   * 二者是仿射关系：t_nurbs = s * scale + offset。
   * bspline 来源没有这项（domain 本来就是 NURBS 参数域）。
   */
  bool has_typed_domain_map = false;
  double typed_domain_scale = 1.0;
  double typed_domain_offset = 0.0;
};

/** 把输入的类型参数域映射到本 spec 的 NURBS 参数域。 */
double MapTypedParameterToNurbs(const CurveSpec& spec, double parameter) {
  if (!spec.has_typed_domain_map) return parameter;
  return parameter * spec.typed_domain_scale + spec.typed_domain_offset;
}

struct SurfaceSpec {
  enum class Kind { Plane, Nurbs, Revolution, Extrusion };
  Kind kind = Kind::Nurbs;
  std::string source_kind;

  // plane
  ON_3dPoint plane_origin;
  ON_3dVector plane_normal;
  ON_3dVector plane_xaxis;

  // nurbs
  int degree_u = 0;
  int degree_v = 0;
  std::vector<double> knots_u;
  std::vector<double> knots_v;
  std::vector<std::vector<ON_3dPoint>> poles;
  std::vector<std::vector<double>> weights;
  bool rational = false;
  // sidecar JSON 的 rational poles 是齐次坐标；bio-geom 的 controlPoints 是欧氏坐标。
  bool homogeneous_poles = false;

  // revolution / extrusion
  CurveSpec curve;
  ON_3dPoint axis_origin;
  ON_3dVector axis_direction;
  ON_3dVector extrusion_vector;
};

struct VertexSpec {
  ON_3dPoint point;
  double tolerance = kDefaultTolerance;
  bool has_tolerance = false;
};

struct EdgeSpec {
  int curve = -1;  // BrepSpec::curves3d 下标
  int vertex_start = -1;
  int vertex_end = -1;
  double tolerance = kDefaultTolerance;
  bool has_tolerance = false;
  bool has_domain = false;
  double domain[2] = {0.0, 0.0};
  bool reversed = false;       // edge 方向是否与曲线参数方向相反
  double subdomain[2] = {0.0, 0.0};  // 递增的曲线子区间
};

struct TrimSpec {
  int curve2d = -1;  // BrepSpec::curves2d 下标
  int curve3d = -1;  // BrepSpec::curves3d 下标；必须等于 edges[edge].curve
  int edge = -1;
  bool m_b_rev3d = false;
  double tolerance = kDefaultTolerance;
  bool has_tolerance = false;
  bool curve2d_reversed = false;
  bool has_curve2d_domain = false;
  double curve2d_domain[2] = {0.0, 0.0};
};

struct LoopSpec {
  bool outer = false;
  std::vector<int> trims;
};

struct FaceSpec {
  int surface = -1;
  std::vector<int> loops;
  bool reversed = false;
};

struct ShellSpec {
  std::vector<int> faces;
  bool closed = false;
};

struct BrepSpec {
  std::string name;
  std::string id;
  double tolerance = kDefaultTolerance;
  bool has_tolerance = false;
  bool has_flags = false;
  bool flag_solid = false;
  bool flag_closed = false;
  std::vector<SurfaceSpec> surfaces;
  std::vector<CurveSpec> curves3d;
  std::vector<CurveSpec> curves2d;
  std::vector<VertexSpec> vertices;
  std::vector<EdgeSpec> edges;
  std::vector<TrimSpec> trims;
  std::vector<LoopSpec> loops;
  std::vector<FaceSpec> faces;
  std::vector<ShellSpec> shells;
  std::vector<std::string> warnings;
};

/** 两个输入路径共用的拓扑引用检查：trim/loop 必须各有且仅有一个归属。 */
bool ValidateSpecReferences(const BrepSpec& spec, const std::string& path,
                            std::string& error) {
  if (spec.faces.empty()) {
    return SetError(error, path + "：没有任何 face");
  }
  if (spec.trims.empty() || spec.edges.empty() || spec.vertices.empty()) {
    return SetError(error, path + "：Brep 必须有 trims/edges/vertices（faces-only 或"
                                  "不完整拓扑无法重建 ON_Brep）");
  }
  std::vector<int> trim_owner(spec.trims.size(), 0);
  for (std::size_t loop_index = 0; loop_index < spec.loops.size(); ++loop_index) {
    for (const int trim_index : spec.loops[loop_index].trims) {
      if (trim_index < 0 || trim_index >= static_cast<int>(spec.trims.size())) {
        return SetError(error, path + ".loops[" + std::to_string(loop_index) +
                                    "]：trim 索引越界");
      }
      ++trim_owner[static_cast<std::size_t>(trim_index)];
    }
  }
  for (std::size_t trim_index = 0; trim_index < trim_owner.size(); ++trim_index) {
    if (trim_owner[trim_index] != 1) {
      return SetError(error, path + "：trim " + std::to_string(trim_index) + " 被 " +
                                  std::to_string(trim_owner[trim_index]) +
                                  " 个 loop 引用（必须恰好 1 个）");
    }
  }
  std::vector<int> loop_owner(spec.loops.size(), 0);
  for (std::size_t face_index = 0; face_index < spec.faces.size(); ++face_index) {
    for (const int loop_index : spec.faces[face_index].loops) {
      if (loop_index < 0 || loop_index >= static_cast<int>(spec.loops.size())) {
        return SetError(error, path + ".faces[" + std::to_string(face_index) +
                                    "]：loop 索引越界");
      }
      ++loop_owner[static_cast<std::size_t>(loop_index)];
    }
  }
  for (std::size_t loop_index = 0; loop_index < loop_owner.size(); ++loop_index) {
    if (loop_owner[loop_index] != 1) {
      return SetError(error, path + "：loop " + std::to_string(loop_index) + " 被 " +
                                  std::to_string(loop_owner[loop_index]) +
                                  " 个 face 引用（必须恰好 1 个）");
    }
  }
  return true;
}

double DefaultToleranceFor(const BrepSpec& spec, const WriteOptions& options) {
  if (options.has_tolerance) return options.tolerance;
  if (spec.has_tolerance) return spec.tolerance;
  return kDefaultTolerance;
}

/* ─────────────────────── 曲线 / 曲面解析 ─────────────────────── */

bool ValidateKnots(const std::vector<double>& knots, const std::string& path,
                   std::string& error) {
  if (knots.size() < 2) {
    return SetError(error, path + "：结点数不足");
  }
  for (std::size_t index = 0; index < knots.size(); ++index) {
    if (!std::isfinite(knots[index])) {
      return SetError(error, path + "：结点必须是有限数");
    }
    if (index > 0 && knots[index] < knots[index - 1]) {
      return SetError(error, path + "：结点向量必须单调不减");
    }
  }
  return true;
}

bool MakeCurveSpec(int degree, std::vector<double> knots,
                   std::vector<ON_3dPoint> points, std::vector<double> weights,
                   bool rational, bool two_dimensional, bool reversed, std::string source_kind,
                   const std::string& path, CurveSpec& out, std::string& error) {
  if (degree < 1) {
    return SetError(error, path + "：NURBS 次数必须 >= 1");
  }
  if (points.size() < static_cast<std::size_t>(degree) + 1) {
    return SetError(error, path + "：控制点数必须 >= degree + 1");
  }
  const std::size_t expected = points.size() + static_cast<std::size_t>(degree) + 1;
  if (knots.size() != expected) {
    return SetError(error, path + "：结点数 " + std::to_string(knots.size()) +
                                " 不等于控制点数 " + std::to_string(points.size()) +
                                " + degree " + std::to_string(degree) + " + 1 = " +
                                std::to_string(expected));
  }
  if (!ValidateKnots(knots, path + ".knots", error)) return false;
  if (rational) {
    if (weights.size() != points.size()) {
      return SetError(error, path + "：权重数必须与控制点数一致");
    }
    for (const double weight : weights) {
      if (!std::isfinite(weight) || weight <= 0.0) {
        return SetError(error, path + "：权重必须是有限正数");
      }
    }
  } else if (!weights.empty()) {
    return SetError(error, path + "：非有理曲线不得带 weights");
  }
  out = CurveSpec();
  out.degree = degree;
  out.knots = std::move(knots);
  out.points = std::move(points);
  out.weights = std::move(weights);
  out.rational = rational;
  out.two_dimensional = two_dimensional;
  out.reversed = reversed;
  out.source_kind = std::move(source_kind);
  return true;
}

/**
 * R3 类型化曲线（`kind:"line"|"polyline"|"arc"|"circle"|"ellipse"`）→ NURBS spec。
 *
 * 写回通道**同时**接受 typed 与 NURBS：typed 由消费方（geom-core / bio-geom）
 * 直接给出类型参数，这里精确转成 NURBS 再进 ON_Brep（3dm 的 m_C3 是 NURBS，
 * 但 line/arc/ellipse 的 NURBS 表示是精确的，几何零损失）。这样消费方不需要
 * 在 TS/Rust 里各写一份“初等曲线 → NURBS”的数学，避免两处实现漂移。
 */
bool ParseTypedCurve(const JsonValue& value, const std::string& kind,
                     const std::string& path, bool two_dimensional, CurveSpec& out,
                     std::string& error);

/** 3dm sidecar 的曲线（kind:"bspline"，poles + 压缩结点）。 */
bool ParseSidecarCurve(const JsonValue& value, const std::string& path,
                       bool two_dimensional, CurveSpec& out, std::string& error) {
  if (!RequireObject(value, path, error)) return false;
  std::string kind;
  const JsonValue* kind_value = nullptr;
  if (!RequireMember(value, "kind", path, kind_value, error)) return false;
  if (!GetString(*kind_value, path + ".kind", kind, error)) return false;
  if (kind != "bspline") {
    // R3：line/polyline/arc/circle/ellipse 直接按类型参数精确重建（无需先转 NURBS）。
    if (kind == "line" || kind == "polyline" || kind == "arc" || kind == "circle" ||
        kind == "ellipse") {
      return ParseTypedCurve(value, kind, path, two_dimensional, out, error);
    }
    return SetError(error, path + "：不支持的曲线 kind=\"" + kind +
                                "\"（支持 bspline / line / polyline / arc / circle / ellipse）");
  }
  int degree = 0;
  const JsonValue* degree_value = nullptr;
  if (!RequireMember(value, "degree", path, degree_value, error)) return false;
  if (!GetInt(*degree_value, path + ".degree", degree, error)) return false;

  const JsonValue* poles_value = nullptr;
  if (!RequireMember(value, "poles", path, poles_value, error)) return false;
  if (!poles_value->IsArray() || poles_value->items.empty()) {
    return SetError(error, path + ".poles：期望非空数组");
  }
  std::vector<ON_3dPoint> points;
  points.reserve(poles_value->items.size());
  for (std::size_t index = 0; index < poles_value->items.size(); ++index) {
    const std::string pole_path = path + ".poles[" + std::to_string(index) + "]";
    const JsonValue& pole = poles_value->items[index];
    if (!pole.IsArray() ||
        pole.items.size() != (two_dimensional ? 2u : 3u)) {
      return SetError(error, pole_path + "：期望 " +
                                  std::to_string(two_dimensional ? 2 : 3) +
                                  " 个坐标分量");
    }
    std::vector<double> coordinates;
    if (!GetFixedArray(pole, pole_path, two_dimensional ? 2 : 3, coordinates, error)) {
      return false;
    }
    points.emplace_back(coordinates[0], coordinates[1],
                        two_dimensional ? 0.0 : coordinates[2]);
  }

  std::vector<double> weights;
  bool rational = false;
  const JsonValue* weights_value = value.Find("weights");
  if (weights_value != nullptr && !weights_value->IsNull()) {
    rational = true;
    if (!weights_value->IsArray() || weights_value->items.size() != points.size()) {
      return SetError(error, path + ".weights：期望与控制点同长的数组");
    }
    weights.resize(points.size());
    for (std::size_t index = 0; index < points.size(); ++index) {
      if (!GetNumber(weights_value->items[index],
                     path + ".weights[" + std::to_string(index) + "]", weights[index],
                     error)) {
        return false;
      }
    }
  }

  const JsonValue* knots_value = nullptr;
  if (!RequireMember(value, "knots", path, knots_value, error)) return false;
  const JsonValue* mults_value = nullptr;
  if (!RequireMember(value, "multiplicities", path, mults_value, error)) return false;
  if (!knots_value->IsArray() || !mults_value->IsArray() ||
      knots_value->items.size() != mults_value->items.size()) {
    return SetError(error, path + ".knots：knots 与 multiplicities 必须是同长数组");
  }
  std::vector<double> full_knots;
  for (std::size_t index = 0; index < knots_value->items.size(); ++index) {
    double knot = 0.0;
    int multiplicity = 0;
    if (!GetNumber(knots_value->items[index],
                   path + ".knots[" + std::to_string(index) + "]", knot, error)) {
      return false;
    }
    if (!GetInt(mults_value->items[index],
                path + ".multiplicities[" + std::to_string(index) + "]", multiplicity,
                error)) {
      return false;
    }
    if (multiplicity < 1 || multiplicity > 1024) {
      return SetError(error, path + ".multiplicities[" + std::to_string(index) +
                                  "]：重数必须在 1–1024 之间");
    }
    for (int repeat = 0; repeat < multiplicity; ++repeat) full_knots.push_back(knot);
  }

  bool reversed = false;
  if (!GetOptionalBool(value, "reversed", path, reversed, error)) return false;

  if (!MakeCurveSpec(degree, std::move(full_knots), std::move(points),
                     std::move(weights), rational, two_dimensional, reversed, kind, path,
                     out, error)) {
    return false;
  }
  out.homogeneous_poles = rational;
  return true;
}

/** geom-core 中性曲线（kind:"nurbs"，controlPoints + 完整结点向量）。 */
bool ParseBioGeomCurve(const JsonValue& value, const std::string& path,
                       bool two_dimensional, CurveSpec& out, std::string& error) {
  if (!RequireObject(value, path, error)) return false;
  std::string kind;
  const JsonValue* kind_value = nullptr;
  if (!RequireMember(value, "kind", path, kind_value, error)) return false;
  if (!GetString(*kind_value, path + ".kind", kind, error)) return false;
  if (kind != "nurbs") {
    // 中性 brep 的 curves 表同样允许类型化曲线（R3）：bio-geom 的
    // `curveToThreeDm` 会按曲线自身类型写出，不必先合成为 NURBS。
    if (kind == "line" || kind == "polyline" || kind == "arc" || kind == "circle" ||
        kind == "ellipse") {
      return ParseTypedCurve(value, kind, path, two_dimensional, out, error);
    }
    return SetError(error, path + "：不支持的曲线 kind=\"" + kind +
                                "\"（支持 nurbs / line / polyline / arc / circle / ellipse）");
  }
  int degree = 0;
  const JsonValue* degree_value = nullptr;
  if (!RequireMember(value, "degree", path, degree_value, error)) return false;
  if (!GetInt(*degree_value, path + ".degree", degree, error)) return false;

  const JsonValue* points_value = nullptr;
  if (!RequireMember(value, "controlPoints", path, points_value, error)) return false;
  if (!points_value->IsArray() || points_value->items.empty()) {
    return SetError(error, path + ".controlPoints：期望非空数组");
  }
  std::vector<ON_3dPoint> points;
  points.reserve(points_value->items.size());
  for (std::size_t index = 0; index < points_value->items.size(); ++index) {
    ON_3dPoint point;
    if (!GetPoint3(points_value->items[index],
                   path + ".controlPoints[" + std::to_string(index) + "]", point, error)) {
      return false;
    }
    if (two_dimensional && std::abs(point.z) > 1e-9) {
      return SetError(error, path + ".controlPoints[" + std::to_string(index) +
                                  "].z：2D 曲线控制点 z 必须为 0，实际为 " +
                                  std::to_string(point.z));
    }
    if (two_dimensional) point.z = 0.0;
    points.push_back(point);
  }

  std::vector<double> weights;
  bool rational = false;
  const JsonValue* weights_value = value.Find("weights");
  if (weights_value != nullptr && !weights_value->IsNull()) {
    rational = true;
    if (!weights_value->IsArray() || weights_value->items.size() != points.size()) {
      return SetError(error, path + ".weights：期望与控制点同长的数组");
    }
    weights.resize(points.size());
    for (std::size_t index = 0; index < points.size(); ++index) {
      if (!GetNumber(weights_value->items[index],
                     path + ".weights[" + std::to_string(index) + "]", weights[index],
                     error)) {
        return false;
      }
    }
  }
  bool rational_flag = false;
  if (!GetOptionalBool(value, "rational", path, rational_flag, error)) return false;
  if (rational_flag != rational) {
    return SetError(error, path + "：rational 与 weights 是否存在不一致");
  }

  std::vector<double> knots;
  const JsonValue* knots_value = nullptr;
  if (!RequireMember(value, "knots", path, knots_value, error)) return false;
  if (!knots_value->IsArray()) {
    return SetError(error, path + ".knots：期望数组");
  }
  knots.resize(knots_value->items.size());
  for (std::size_t index = 0; index < knots_value->items.size(); ++index) {
    if (!GetNumber(knots_value->items[index],
                   path + ".knots[" + std::to_string(index) + "]", knots[index], error)) {
      return false;
    }
  }

  bool reversed = false;
  if (!GetOptionalBool(value, "reversed", path, reversed, error)) return false;

  if (!MakeCurveSpec(degree, std::move(knots), std::move(points), std::move(weights),
                     rational, two_dimensional, reversed, kind, path, out, error)) {
    return false;
  }
  out.homogeneous_poles = false;
  return true;
}

/* ───────────────────── R3 类型化曲线输入（精确重建） ───────────────────── */

/**
 * 读类型化点/向量：接受 2 元组 (u,v, z=0) 或 3 元组。
 *
 * 为什么两种都收：bio-geom 的 `brep.curves` 是**混合表**（2D trim 与 3D 边共用
 * 一张表、靠引用区分），解析单条曲线时还不知道它最终是 2D 还是 3D。2 元组
 * 一律补 z=0；`two_dimensional=true` 的上下文（sidecar 的 trim.curve2d）要求
 * z≈0，避免把 3D 曲线压成 (u,v) 后几何改变。
 */
bool GetPoint2or3(const JsonValue& value, const std::string& path, bool two_dimensional,
                  ON_3dPoint& out, std::string& error) {
  if (!value.IsArray()) return SetError(error, path + "：期望长度 2 或 3 的数组");
  if (value.items.size() != 2 && value.items.size() != 3) {
    return SetError(error, path + "：期望 2 或 3 个坐标分量");
  }
  const std::size_t count = value.items.size();
  std::vector<double> coordinates;
  if (!GetFixedArray(value, path, count, coordinates, error)) return false;
  const double z = count == 3 ? coordinates[2] : 0.0;
  if (two_dimensional && std::fabs(z) > 1e-9) {
    return SetError(error, path + ".z：2D 曲线的 z 必须为 0，实际为 " + std::to_string(z));
  }
  out = ON_3dPoint(coordinates[0], coordinates[1], two_dimensional ? 0.0 : z);
  return true;
}

bool GetVector2or3(const JsonValue& value, const std::string& path, bool two_dimensional,
                   ON_3dVector& out, std::string& error) {
  ON_3dPoint point;
  if (!GetPoint2or3(value, path, two_dimensional, point, error)) return false;
  out = ON_3dVector(point.x, point.y, point.z);
  return true;
}

/** 把欧氏控制点 + 权写进有理 NURBS（ON 的 CV 是齐次坐标）。 */
bool SetRationalCv(ON_NurbsCurve& curve, int index, const ON_3dPoint& point, double weight,
                   bool two_dimensional) {
  if (!(weight > 0.0) || !std::isfinite(weight)) return false;
  if (two_dimensional) {
    return curve.SetCV(index, ON_4dPoint(weight * point.x, weight * point.y, 0.0, weight));
  }
  return curve.SetCV(index,
                     ON_4dPoint(weight * point.x, weight * point.y, weight * point.z, weight));
}

/**
 * 圆锥曲线（圆/圆弧/椭圆/椭圆弧）→ 精确有理二次 NURBS。
 *
 * 每段扫角 ≤ 90°：段内三个控制点（端点 + 切向交点），中点权 `cos(Δ/2)`。
 * 整圈用 4 段（9 控制点），与 Rhino 写圆/椭圆的 NURBS 结构同构。
 */
bool BuildConicCurveSpec(const ON_3dPoint& center, const ON_3dVector& normal,
                         const ON_3dVector& x_axis, double radius_x, double radius_y,
                         double start_angle, double end_angle, bool two_dimensional,
                         bool reversed, const std::string& source_kind,
                         const std::string& path, CurveSpec& out, std::string& error) {
  if (!(radius_x > 0.0) || !(radius_y > 0.0)) {
    return SetError(error, path + "：半径/长短轴必须是有限正数");
  }
  ON_3dVector unit_normal = normal;
  if (!std::isfinite(unit_normal.Length()) || !unit_normal.Unitize()) {
    return SetError(error, path + ".normal：法向不能为零向量");
  }
  // xAxis 必须在法向平面内：去掉法向分量再单位化（输入有噪声也能用）。
  ON_3dVector unit_x = x_axis - unit_normal * ON_DotProduct(x_axis, unit_normal);
  if (!std::isfinite(unit_x.Length()) || !unit_x.Unitize()) {
    return SetError(error, path + ".xAxis：长轴方向不能与法向平行");
  }
  const ON_3dVector unit_y = ON_CrossProduct(unit_normal, unit_x);

  const double two_pi = 2.0 * ON_PI;
  if (!std::isfinite(start_angle) || !std::isfinite(end_angle)) {
    return SetError(error, path + "：角度必须是有限数");
  }
  double sweep = end_angle - start_angle;
  if (!(sweep > 0.0)) {
    return SetError(error, path + "：endAngle 必须大于 startAngle");
  }
  if (sweep > two_pi + 1e-9) {
    return SetError(error, path + "：扫角超过 2π（不是圆锥曲线的一段）");
  }
  if (sweep > two_pi - 1e-9) sweep = two_pi;
  const bool full = std::fabs(sweep - two_pi) <= 1e-9;
  int spans = 1;
  if (!full) {
    spans = static_cast<int>(std::ceil(sweep / (0.5 * ON_PI) - 1e-12));
    if (spans < 1) spans = 1;
  } else {
    spans = 4;
  }
  const double delta = sweep / static_cast<double>(spans);
  const double mid_weight = std::cos(0.5 * delta);
  if (!(mid_weight > 0.0)) {
    return SetError(error, path + "：分段扫角过大，圆锥曲线构造失败");
  }
  const int control_count = 2 * spans + 1;
  const int dimension = two_dimensional ? 2 : 3;
  ON_NurbsCurve curve;
  if (!curve.Create(dimension, true, 3, control_count)) {
    return SetError(error, path + "：ON_NurbsCurve::Create 失败");
  }
  // 完整结点向量：首尾重 3、内部重 2（段数 spans）。
  std::vector<double> full_knots;
  full_knots.reserve(static_cast<std::size_t>(control_count) + 3);
  full_knots.push_back(0.0);
  full_knots.push_back(0.0);
  full_knots.push_back(0.0);
  for (int span = 1; span < spans; ++span) {
    full_knots.push_back(static_cast<double>(span));
    full_knots.push_back(static_cast<double>(span));
  }
  for (int repeat = 0; repeat < 3; ++repeat) {
    full_knots.push_back(static_cast<double>(spans));
  }
  const int on_knot_count = curve.KnotCount();
  if (static_cast<std::size_t>(on_knot_count) + 2 != full_knots.size()) {
    return SetError(error, path + "：圆锥曲线结点数与控制点数不匹配");
  }
  for (int index = 0; index < on_knot_count; ++index) {
    if (!curve.SetKnot(index, full_knots[static_cast<std::size_t>(index) + 1])) {
      return SetError(error, path + "：设置结点失败");
    }
  }
  for (int span = 0; span < spans; ++span) {
    const double angle0 = start_angle + static_cast<double>(span) * delta;
    const double angle1 = angle0 + delta;
    const double angle_mid = 0.5 * (angle0 + angle1);
    const ON_3dPoint point0 = center + unit_x * (radius_x * std::cos(angle0)) +
                              unit_y * (radius_y * std::sin(angle0));
    const ON_3dPoint point2 = center + unit_x * (radius_x * std::cos(angle1)) +
                              unit_y * (radius_y * std::sin(angle1));
    const ON_3dPoint point_mid =
        center + unit_x * (radius_x * std::cos(angle_mid) / mid_weight) +
        unit_y * (radius_y * std::sin(angle_mid) / mid_weight);
    const int base = 2 * span;
    if (span == 0 && !SetRationalCv(curve, base, point0, 1.0, two_dimensional)) {
      return SetError(error, path + "：设置控制点失败");
    }
    if (!SetRationalCv(curve, base + 1, point_mid, mid_weight, two_dimensional) ||
        !SetRationalCv(curve, base + 2, point2, 1.0, two_dimensional)) {
      return SetError(error, path + "：设置控制点失败");
    }
  }
  if (!curve.IsValid()) {
    return SetError(error, path + "：构造出的圆锥曲线 NURBS 不合法");
  }

  // ON_Curve → CurveSpec：控制点转欧氏、结点展开成完整向量。
  const int cv_count = curve.CVCount();
  const int order = curve.Order();
  std::vector<ON_3dPoint> points;
  std::vector<double> weights;
  points.reserve(static_cast<std::size_t>(cv_count));
  weights.reserve(static_cast<std::size_t>(cv_count));
  const int weight_index = two_dimensional ? 2 : 3;
  for (int index = 0; index < cv_count; ++index) {
    const double* cv = curve.CV(index);
    if (cv == nullptr) return SetError(error, path + "：控制点读取失败");
    const double weight = cv[weight_index];
    if (!(weight > 0.0) || !std::isfinite(weight)) {
      return SetError(error, path + "：控制点权重非法");
    }
    points.emplace_back(cv[0] / weight, cv[1] / weight,
                        two_dimensional ? 0.0 : cv[2] / weight);
    weights.push_back(weight);
  }
  std::vector<double> knots;
  knots.reserve(static_cast<std::size_t>(cv_count) + static_cast<std::size_t>(order));
  const int knot_count = curve.KnotCount();
  knots.push_back(curve.Knot(0));
  for (int index = 0; index < knot_count; ++index) knots.push_back(curve.Knot(index));
  knots.push_back(curve.Knot(knot_count - 1));
  if (!MakeCurveSpec(order - 1, std::move(knots), std::move(points), std::move(weights),
                     true, two_dimensional, reversed, source_kind, path, out, error)) {
    return false;
  }
  out.homogeneous_poles = false;
  // 每段参数区间长度 1、对应角度 delta：t_nurbs = (angle - startAngle) / delta。
  if (!(delta > 0.0)) {
    return SetError(error, path + "：圆锥曲线分段角度非法");
  }
  out.has_typed_domain_map = true;
  out.typed_domain_scale = 1.0 / delta;
  out.typed_domain_offset = -start_angle / delta;
  return true;
}

/** 任意 ON_Curve → CurveSpec（欧氏控制点 + 完整结点向量）。 */
bool ConvertOnCurveToSpec(const ON_Curve& curve, bool two_dimensional, bool reversed,
                          const std::string& source_kind, const std::string& path,
                          CurveSpec& out, std::string& error) {
  ON_NurbsCurve nurbs;
  if (curve.GetNurbForm(nurbs) < 1) {
    return SetError(error, path + "：曲线无法转成精确 NURBS（GetNurbForm 返回 0）");
  }
  const int cv_count = nurbs.CVCount();
  const int order = nurbs.Order();
  if (cv_count < order || order < 2) {
    return SetError(error, path + "：NURBS 控制点数/阶数非法");
  }
  const bool rational = nurbs.IsRational();
  const int weight_index = two_dimensional ? 2 : 3;
  std::vector<ON_3dPoint> points;
  std::vector<double> weights;
  points.reserve(static_cast<std::size_t>(cv_count));
  weights.reserve(static_cast<std::size_t>(cv_count));
  for (int index = 0; index < cv_count; ++index) {
    const double* cv = nurbs.CV(index);
    if (cv == nullptr) return SetError(error, path + "：控制点读取失败");
    const double weight = rational ? cv[weight_index] : 1.0;
    if (!(weight > 0.0) || !std::isfinite(weight)) {
      return SetError(error, path + "：控制点权重非法");
    }
    points.emplace_back(cv[0] / weight, cv[1] / weight,
                        two_dimensional ? 0.0 : cv[2] / weight);
    if (rational) weights.push_back(weight);
  }
  std::vector<double> knots;
  knots.reserve(static_cast<std::size_t>(cv_count) + static_cast<std::size_t>(order));
  const int knot_count = nurbs.KnotCount();
  knots.push_back(nurbs.Knot(0));
  for (int index = 0; index < knot_count; ++index) knots.push_back(nurbs.Knot(index));
  knots.push_back(nurbs.Knot(knot_count - 1));
  if (!MakeCurveSpec(order - 1, std::move(knots), std::move(points), std::move(weights),
                     rational, two_dimensional, reversed, source_kind, path, out, error)) {
    return false;
  }
  out.homogeneous_poles = false;
  return true;
}

/** 类型化曲线 JSON → CurveSpec。字段口径与 3dm sidecar 的 `typedCurve` 一致。 */
bool ParseTypedCurve(const JsonValue& value, const std::string& kind,
                     const std::string& path, bool two_dimensional, CurveSpec& out,
                     std::string& error) {
  if (!RequireObject(value, path, error)) return false;
  bool reversed = false;
  if (!GetOptionalBool(value, "reversed", path, reversed, error)) return false;
  /*
   * 两种 typed 形态都收：
   *  - geom-core 回写：`{"kind":"line","typedCurve":{"start":…}}`（参数在
   *    `typedCurve` 里，kind 在外层）；
   *  - bio-geom 文档：`{"kind":"line","start":…}`（参数平铺）。
   */
  const JsonValue* nested = value.Find("typedCurve");
  const JsonValue& params =
      (nested != nullptr && nested->IsObject()) ? *nested : value;

  if (kind == "line") {
    const JsonValue* start_value = nullptr;
    const JsonValue* end_value = nullptr;
    if (!RequireMember(params, "start", path, start_value, error)) return false;
    if (!RequireMember(params, "end", path, end_value, error)) return false;
    ON_3dPoint start;
    ON_3dPoint end;
    if (!GetPoint2or3(*start_value, path + ".start", two_dimensional, start, error) ||
        !GetPoint2or3(*end_value, path + ".end", two_dimensional, end, error)) {
      return false;
    }
    if (!(start.DistanceTo(end) > 0.0)) {
      return SetError(error, path + "：直线两端点重合");
    }
    // 线段直接建 degree 1 NURBS（域 [0,1]）：typed 参数域与 NURBS 参数域一致，
    // edge.domain 无需换算（has_typed_domain_map 保持恒等）。
    std::vector<double> knots = {0.0, 0.0, 1.0, 1.0};
    if (!MakeCurveSpec(1, std::move(knots), {start, end}, {}, false, two_dimensional,
                       reversed, kind, path, out, error)) {
      return false;
    }
    out.has_typed_domain_map = true;
    out.typed_domain_scale = 1.0;
    out.typed_domain_offset = 0.0;
    return true;
  }

  if (kind == "polyline") {
    const JsonValue* points_value = nullptr;
    if (!RequireMember(params, "points", path, points_value, error)) return false;
    if (!points_value->IsArray() || points_value->items.size() < 2) {
      return SetError(error, path + ".points：折线至少需要 2 个点");
    }
    ON_SimpleArray<ON_3dPoint> points;
    for (std::size_t index = 0; index < points_value->items.size(); ++index) {
      ON_3dPoint point;
      if (!GetPoint2or3(points_value->items[index],
                        path + ".points[" + std::to_string(index) + "]", two_dimensional,
                        point, error)) {
        return false;
      }
      points.Append(point);
    }
    bool closed = false;
    if (!GetOptionalBool(value, "closed", path, closed, error)) return false;
    if (closed && points.Count() >= 2 &&
        !(points[0].DistanceTo(points[points.Count() - 1]) <= 0.0)) {
      // 闭合但点表未重复首点：补一个，闭合语义是首尾重合。
      points.Append(points[0]);
    }
    const int count = points.Count();
    std::vector<ON_3dPoint> poles;
    poles.reserve(static_cast<std::size_t>(count));
    for (int index = 0; index < count; ++index) poles.push_back(points[index]);
    // degree 1、每段一个单位参数区间：typed 参数 s ∈ [0,1] ↔ NURBS t = s·(count-1)。
    std::vector<double> knots;
    knots.reserve(static_cast<std::size_t>(count) + 2);
    knots.push_back(0.0);
    knots.push_back(0.0);
    for (int segment = 1; segment <= count - 2; ++segment) {
      knots.push_back(static_cast<double>(segment));
    }
    knots.push_back(static_cast<double>(count - 1));
    knots.push_back(static_cast<double>(count - 1));
    if (!MakeCurveSpec(1, std::move(knots), std::move(poles), {}, false, two_dimensional,
                       reversed, kind, path, out, error)) {
      return false;
    }
    out.has_typed_domain_map = true;
    out.typed_domain_scale = static_cast<double>(count - 1);
    out.typed_domain_offset = 0.0;
    return true;
  }

  if (kind == "arc" || kind == "circle" || kind == "ellipse") {
    const JsonValue* center_value = nullptr;
    if (!RequireMember(params, "center", path, center_value, error)) return false;
    ON_3dPoint center;
    if (!GetPoint2or3(*center_value, path + ".center", two_dimensional, center, error)) {
      return false;
    }
    ON_3dVector normal(0.0, 0.0, 1.0);
    if (const JsonValue* normal_value = params.Find("normal")) {
      if (!normal_value->IsNull() &&
          !GetVector2or3(*normal_value, path + ".normal", false, normal, error)) {
        return false;
      }
    }
    const JsonValue* x_axis_value = nullptr;
    if (!RequireMember(params, "xAxis", path, x_axis_value, error)) return false;
    ON_3dVector x_axis;
    if (!GetVector2or3(*x_axis_value, path + ".xAxis", two_dimensional, x_axis, error)) {
      return false;
    }
    double radius = 0.0;
    double radius_y = 0.0;
    if (kind == "ellipse") {
      const JsonValue* major_value = nullptr;
      const JsonValue* minor_value = nullptr;
      if (!RequireMember(params, "majorRadius", path, major_value, error)) return false;
      if (!RequireMember(params, "minorRadius", path, minor_value, error)) return false;
      if (!GetNumber(*major_value, path + ".majorRadius", radius, error) ||
          !GetNumber(*minor_value, path + ".minorRadius", radius_y, error)) {
        return false;
      }
    } else {
      const JsonValue* radius_value = nullptr;
      if (!RequireMember(params, "radius", path, radius_value, error)) return false;
      if (!GetNumber(*radius_value, path + ".radius", radius, error)) return false;
      radius_y = radius;
    }
    double start_angle = 0.0;
    double end_angle = 2.0 * ON_PI;
    if (kind != "circle") {
      const JsonValue* start_value = nullptr;
      const JsonValue* end_value = nullptr;
      if (!RequireMember(params, "startAngle", path, start_value, error)) return false;
      if (!RequireMember(params, "endAngle", path, end_value, error)) return false;
      if (!GetNumber(*start_value, path + ".startAngle", start_angle, error) ||
          !GetNumber(*end_value, path + ".endAngle", end_angle, error)) {
        return false;
      }
    }
    return BuildConicCurveSpec(center, normal, x_axis, radius, radius_y, start_angle,
                               end_angle, two_dimensional, reversed, kind, path, out,
                               error);
  }

  return SetError(error, path + "：不支持的曲线 kind=\"" + kind +
                              "\"（支持 bspline/nurbs/line/polyline/arc/circle/ellipse）");
}

bool ParseNurbsSurfaceArrays(const JsonValue& value, const std::string& path,
                             int degree_u, int degree_v, SurfaceSpec& out,
                             std::string& error) {
  const JsonValue* poles_value = nullptr;
  const char* poles_key = nullptr;
  if (value.Find("poles") != nullptr) {
    poles_key = "poles";
  } else if (value.Find("controlPoints") != nullptr) {
    poles_key = "controlPoints";
  } else {
    return SetError(error, path + "：缺少 poles/controlPoints");
  }
  if (!RequireMember(value, poles_key, path, poles_value, error)) return false;
  if (!poles_value->IsArray() || poles_value->items.empty()) {
    return SetError(error, path + "." + poles_key + "：期望非空二维数组");
  }
  const std::size_t rows = poles_value->items.size();
  if (!poles_value->items[0].IsArray() || poles_value->items[0].items.empty()) {
    return SetError(error, path + "." + poles_key + "[0]：期望非空数组");
  }
  const std::size_t columns = poles_value->items[0].items.size();
  out.poles.assign(rows, std::vector<ON_3dPoint>(columns));
  for (std::size_t u = 0; u < rows; ++u) {
    const std::string row_path =
        path + "." + poles_key + "[" + std::to_string(u) + "]";
    if (!poles_value->items[u].IsArray() ||
        poles_value->items[u].items.size() != columns) {
      return SetError(error, row_path + "：控制点网格不是矩形");
    }
    for (std::size_t v = 0; v < columns; ++v) {
      if (!GetPoint3(poles_value->items[u].items[v],
                     row_path + "[" + std::to_string(v) + "]", out.poles[u][v], error)) {
        return false;
      }
    }
  }
  if (rows < static_cast<std::size_t>(degree_u) + 1 ||
      columns < static_cast<std::size_t>(degree_v) + 1) {
    return SetError(error, path + "：控制点网格每向数量必须 >= degree + 1");
  }

  const JsonValue* weights_value = value.Find("weights");
  out.rational = false;
  out.weights.clear();
  if (weights_value != nullptr && !weights_value->IsNull()) {
    out.rational = true;
    if (!weights_value->IsArray() || weights_value->items.size() != rows) {
      return SetError(error, path + ".weights：期望与 poles 同形的二维数组");
    }
    out.weights.assign(rows, std::vector<double>(columns, 1.0));
    for (std::size_t u = 0; u < rows; ++u) {
      if (!weights_value->items[u].IsArray() ||
          weights_value->items[u].items.size() != columns) {
        return SetError(error, path + ".weights[" + std::to_string(u) +
                                    "]：网格不是矩形或与 poles 不一致");
      }
      for (std::size_t v = 0; v < columns; ++v) {
        if (!GetNumber(weights_value->items[u].items[v],
                       path + ".weights[" + std::to_string(u) + "][" +
                           std::to_string(v) + "]",
                       out.weights[u][v], error)) {
          return false;
        }
      }
    }
  }

  // 结点：sidecar 用压缩形式，bio-geom 用完整向量；统一展开成完整向量。
  const JsonValue* knots_u_value = value.Find("knotsU");
  const JsonValue* knots_v_value = value.Find("knotsV");
  if (knots_u_value == nullptr || knots_v_value == nullptr) {
    return SetError(error, path + "：缺少 knotsU/knotsV");
  }
  const JsonValue* mults_u_value = value.Find("multiplicitiesU");
  const JsonValue* mults_v_value = value.Find("multiplicitiesV");
  if (mults_u_value != nullptr || mults_v_value != nullptr) {
    if (mults_u_value == nullptr || mults_v_value == nullptr) {
      return SetError(error, path + "：multiplicitiesU/V 必须同时存在");
    }
    if (!knots_u_value->IsArray() || !mults_u_value->IsArray() ||
        knots_u_value->items.size() != mults_u_value->items.size()) {
      return SetError(error, path + ".knotsU：与 multiplicitiesU 长度不一致");
    }
    if (!knots_v_value->IsArray() || !mults_v_value->IsArray() ||
        knots_v_value->items.size() != mults_v_value->items.size()) {
      return SetError(error, path + ".knotsV：与 multiplicitiesV 长度不一致");
    }
    auto expand = [&](const JsonValue& knots, const JsonValue& mults,
                      const std::string& knot_path,
                      std::vector<double>& out_knots) -> bool {
      for (std::size_t index = 0; index < knots.items.size(); ++index) {
        double knot = 0.0;
        int multiplicity = 0;
        if (!GetNumber(knots.items[index], knot_path + "[" + std::to_string(index) + "]",
                       knot, error)) {
          return false;
        }
        if (!GetInt(mults.items[index],
                    knot_path + ".multiplicities[" + std::to_string(index) + "]",
                    multiplicity, error)) {
          return false;
        }
        if (multiplicity < 1 || multiplicity > 1024) {
          return SetError(error, knot_path + "：重数必须在 1–1024 之间");
        }
        for (int repeat = 0; repeat < multiplicity; ++repeat) out_knots.push_back(knot);
      }
      return true;
    };
    if (!expand(*knots_u_value, *mults_u_value, path + ".knotsU", out.knots_u)) {
      return false;
    }
    if (!expand(*knots_v_value, *mults_v_value, path + ".knotsV", out.knots_v)) {
      return false;
    }
  } else {
    if (!knots_u_value->IsArray() || !knots_v_value->IsArray()) {
      return SetError(error, path + ".knotsU/V：期望数组");
    }
    out.knots_u.resize(knots_u_value->items.size());
    out.knots_v.resize(knots_v_value->items.size());
    for (std::size_t index = 0; index < out.knots_u.size(); ++index) {
      if (!GetNumber(knots_u_value->items[index],
                     path + ".knotsU[" + std::to_string(index) + "]", out.knots_u[index],
                     error)) {
        return false;
      }
    }
    for (std::size_t index = 0; index < out.knots_v.size(); ++index) {
      if (!GetNumber(knots_v_value->items[index],
                     path + ".knotsV[" + std::to_string(index) + "]", out.knots_v[index],
                     error)) {
        return false;
      }
    }
  }
  out.homogeneous_poles = out.rational && std::strcmp(poles_key, "poles") == 0;
  const std::size_t expected_u = rows + static_cast<std::size_t>(degree_u) + 1;
  const std::size_t expected_v = columns + static_cast<std::size_t>(degree_v) + 1;
  if (out.knots_u.size() != expected_u) {
    return SetError(error, path + ".knotsU：结点数 " +
                                std::to_string(out.knots_u.size()) + " 不等于 " +
                                std::to_string(expected_u));
  }
  if (out.knots_v.size() != expected_v) {
    return SetError(error, path + ".knotsV：结点数 " +
                                std::to_string(out.knots_v.size()) + " 不等于 " +
                                std::to_string(expected_v));
  }
  if (!ValidateKnots(out.knots_u, path + ".knotsU", error)) return false;
  if (!ValidateKnots(out.knots_v, path + ".knotsV", error)) return false;
  return true;
}

bool ParseSurfaceCommon(const JsonValue& value, const std::string& path, bool bio_geom,
                        SurfaceSpec& out, std::string& error) {
  if (!RequireObject(value, path, error)) return false;
  std::string kind;
  const JsonValue* kind_value = nullptr;
  if (!RequireMember(value, "kind", path, kind_value, error)) return false;
  if (!GetString(*kind_value, path + ".kind", kind, error)) return false;
  out = SurfaceSpec();
  out.source_kind = kind;

  if (kind == "plane") {
    out.kind = SurfaceSpec::Kind::Plane;
    const JsonValue* origin_value = nullptr;
    const JsonValue* normal_value = nullptr;
    const JsonValue* xaxis_value = nullptr;
    if (!RequireMember(value, "origin", path, origin_value, error)) return false;
    if (!RequireMember(value, "normal", path, normal_value, error)) return false;
    if (!RequireMember(value, "xAxis", path, xaxis_value, error)) return false;
    if (!GetPoint3(*origin_value, path + ".origin", out.plane_origin, error)) return false;
    if (!GetVector3(*normal_value, path + ".normal", out.plane_normal, error)) return false;
    if (!GetVector3(*xaxis_value, path + ".xAxis", out.plane_xaxis, error)) return false;
    out.plane_normal.Unitize();
    // xAxis 必须与法向正交（sidecar 输出就是正交的；手写 JSON 可能不严格）。
    out.plane_xaxis = out.plane_xaxis - (out.plane_xaxis * out.plane_normal) * out.plane_normal;
    if (out.plane_xaxis.Length() <= 1e-12) {
      return SetError(error, path + ".xAxis：与 normal 平行，无法构成平面坐标系");
    }
    out.plane_xaxis.Unitize();
    return true;
  }

  if (kind == "bspline" || kind == "nurbs") {
    out.kind = SurfaceSpec::Kind::Nurbs;
    const JsonValue* degree_u_value = nullptr;
    const JsonValue* degree_v_value = nullptr;
    if (!RequireMember(value, "degreeU", path, degree_u_value, error)) return false;
    if (!RequireMember(value, "degreeV", path, degree_v_value, error)) return false;
    if (!GetInt(*degree_u_value, path + ".degreeU", out.degree_u, error)) return false;
    if (!GetInt(*degree_v_value, path + ".degreeV", out.degree_v, error)) return false;
    return ParseNurbsSurfaceArrays(value, path, out.degree_u, out.degree_v, out, error);
  }

  if (kind == "revolution") {
    out.kind = SurfaceSpec::Kind::Revolution;
    const JsonValue* curve_value = nullptr;
    if (!RequireMember(value, "curve", path, curve_value, error)) return false;
    if (!(bio_geom ? ParseBioGeomCurve(*curve_value, path + ".curve", false, out.curve,
                                       error)
                   : ParseSidecarCurve(*curve_value, path + ".curve", false, out.curve,
                                       error))) {
      return false;
    }
    if (bio_geom) {
      const JsonValue* axis_origin = nullptr;
      const JsonValue* axis_direction = nullptr;
      if (!RequireMember(value, "axisOrigin", path, axis_origin, error)) return false;
      if (!RequireMember(value, "axisDirection", path, axis_direction, error)) return false;
      if (!GetPoint3(*axis_origin, path + ".axisOrigin", out.axis_origin, error)) {
        return false;
      }
      if (!GetVector3(*axis_direction, path + ".axisDirection", out.axis_direction, error)) {
        return false;
      }
    } else {
      const JsonValue* axis_value = nullptr;
      if (!RequireMember(value, "axis", path, axis_value, error)) return false;
      if (!RequireObject(*axis_value, path + ".axis", error)) return false;
      const JsonValue* axis_origin = nullptr;
      const JsonValue* axis_direction = nullptr;
      if (!RequireMember(*axis_value, "origin", path + ".axis", axis_origin, error)) {
        return false;
      }
      if (!RequireMember(*axis_value, "direction", path + ".axis", axis_direction, error)) {
        return false;
      }
      if (!GetPoint3(*axis_origin, path + ".axis.origin", out.axis_origin, error)) {
        return false;
      }
      if (!GetVector3(*axis_direction, path + ".axis.direction", out.axis_direction,
                      error)) {
        return false;
      }
    }
    return true;
  }

  if (kind == "extrusion") {
    out.kind = SurfaceSpec::Kind::Extrusion;
    const JsonValue* profile_value = nullptr;
    const JsonValue* vector_value = nullptr;
    if (!RequireMember(value, "profile", path, profile_value, error)) return false;
    if (!RequireMember(value, "vector", path, vector_value, error)) return false;
    if (!(bio_geom ? ParseBioGeomCurve(*profile_value, path + ".profile", false,
                                       out.curve, error)
                   : ParseSidecarCurve(*profile_value, path + ".profile", false,
                                       out.curve, error))) {
      return false;
    }
    if (!GetVector3(*vector_value, path + ".vector", out.extrusion_vector, error)) {
      return false;
    }
    return true;
  }

  return SetError(error, path + "：M1-B1 不支持曲面 kind=\"" + kind +
                              "\"（只支持 plane/nurbs(bspline)/revolution/extrusion）");
}

/* ─────────────────────── 输入格式解析 ─────────────────────── */

bool ParseSurfaces(const JsonValue& array_value, const std::string& path, bool bio_geom,
                   std::vector<SurfaceSpec>& out, std::string& error) {
  if (!array_value.IsArray()) {
    return SetError(error, path + "：期望数组");
  }
  out.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    SurfaceSpec surface;
    if (!ParseSurfaceCommon(array_value.items[index],
                            path + "[" + std::to_string(index) + "]", bio_geom, surface,
                            error)) {
      return false;
    }
    out.push_back(std::move(surface));
  }
  return true;
}

bool ParseSidecarVertices(const JsonValue& array_value, const std::string& path,
                          BrepSpec& spec, std::string& error) {
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.vertices.clear();
  spec.vertices.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    VertexSpec vertex;
    const JsonValue* point_value = nullptr;
    if (!RequireMember(item, "point", item_path, point_value, error)) return false;
    if (!GetPoint3(*point_value, item_path + ".point", vertex.point, error)) return false;
    if (!GetOptionalNumber(item, "tolerance", item_path, vertex.has_tolerance,
                           vertex.tolerance, error)) {
      return false;
    }
    if (vertex.has_tolerance && (vertex.tolerance <= 0.0 || !std::isfinite(vertex.tolerance))) {
      return SetError(error, item_path + ".tolerance：必须是有限正数");
    }
    spec.vertices.push_back(vertex);
  }
  return true;
}

bool ParseSidecarEdges(const JsonValue& array_value, const std::string& path,
                       BrepSpec& spec, std::string& error) {
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.edges.clear();
  spec.edges.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    EdgeSpec edge;
    const JsonValue* curve_value = nullptr;
    if (!RequireMember(item, "curve", item_path, curve_value, error)) return false;
    if (!GetInt(*curve_value, item_path + ".curve", edge.curve, error)) return false;
    if (edge.curve < 0 || edge.curve >= static_cast<int>(spec.curves3d.size())) {
      return SetError(error, item_path + ".curve：曲线索引 " + std::to_string(edge.curve) +
                                  " 越界（curves3d 长度 " +
                                  std::to_string(spec.curves3d.size()) + "）");
    }
    // 顶点索引是整数，单独解析（缺失时构建阶段用曲线端点补）。
    if (const JsonValue* start_value = item.Find("vertexStart")) {
      if (!GetInt(*start_value, item_path + ".vertexStart", edge.vertex_start, error)) {
        return false;
      }
      if (edge.vertex_start < 0 ||
          edge.vertex_start >= static_cast<int>(spec.vertices.size())) {
        return SetError(error, item_path + ".vertexStart：顶点索引 " +
                                    std::to_string(edge.vertex_start) + " 越界");
      }
    }
    if (const JsonValue* end_value = item.Find("vertexEnd")) {
      if (!GetInt(*end_value, item_path + ".vertexEnd", edge.vertex_end, error)) {
        return false;
      }
      if (edge.vertex_end < 0 ||
          edge.vertex_end >= static_cast<int>(spec.vertices.size())) {
        return SetError(error, item_path + ".vertexEnd：顶点索引 " +
                                    std::to_string(edge.vertex_end) + " 越界");
      }
    }
    if (!GetOptionalNumber(item, "tolerance", item_path, edge.has_tolerance,
                           edge.tolerance, error)) {
      return false;
    }
    if (edge.has_tolerance && edge.tolerance <= 0.0) {
      return SetError(error, item_path + ".tolerance：必须是有限正数");
    }
    if (const JsonValue* domain_value = item.Find("domain")) {
      if (domain_value->IsNull()) {
        edge.has_domain = false;
      } else {
        std::vector<double> domain;
        if (!GetFixedArray(*domain_value, item_path + ".domain", 2, domain, error)) {
          return false;
        }
        if (!std::isfinite(domain[0]) || !std::isfinite(domain[1]) ||
            domain[0] == domain[1]) {
          return SetError(error, item_path + ".domain：必须是长度非 0 的有限区间");
        }
        edge.has_domain = true;
        // R3：曲线是 typed 时，输入的 domain 在类型自然参数域里，换算到 NURBS 域。
        const CurveSpec& curve_spec =
            spec.curves3d[static_cast<std::size_t>(edge.curve)];
        edge.domain[0] = MapTypedParameterToNurbs(curve_spec, domain[0]);
        edge.domain[1] = MapTypedParameterToNurbs(curve_spec, domain[1]);
        edge.reversed = edge.domain[0] > edge.domain[1];
        edge.subdomain[0] = std::min(edge.domain[0], edge.domain[1]);
        edge.subdomain[1] = std::max(edge.domain[0], edge.domain[1]);
      }
    }
    spec.edges.push_back(edge);
  }
  return true;
}

bool ParseSidecarTrims(const JsonValue& array_value, const std::string& path,
                       BrepSpec& spec, std::string& error) {
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.trims.clear();
  spec.trims.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    TrimSpec trim;
    const JsonValue* curve2d_value = item.Find("curve2d");
    if (curve2d_value != nullptr && !curve2d_value->IsNull()) {
      CurveSpec curve;
      if (!ParseSidecarCurve(*curve2d_value, item_path + ".curve2d", true, curve, error)) {
        return false;
      }
      trim.curve2d = static_cast<int>(spec.curves2d.size());
      spec.curves2d.push_back(std::move(curve));
      trim.curve2d_reversed = spec.curves2d.back().reversed;
      const JsonValue* domain_value = curve2d_value->Find("domain");
      if (domain_value != nullptr && !domain_value->IsNull()) {
        std::vector<double> domain;
        if (!GetFixedArray(*domain_value, item_path + ".curve2d.domain", 2, domain,
                           error)) {
          return false;
        }
        if (!std::isfinite(domain[0]) || !std::isfinite(domain[1]) ||
            domain[0] >= domain[1]) {
          return SetError(error, item_path + ".curve2d.domain：必须是递增有限区间");
        }
        // R3：curve2d 若是 typed 曲线（line/arc/ellipse/polyline），输入的
        // domain 在类型自然参数域里；换算到刚构造出的 NURBS 参数域。
        const CurveSpec& curve2d_spec = spec.curves2d[static_cast<std::size_t>(trim.curve2d)];
        const double mapped0 = MapTypedParameterToNurbs(curve2d_spec, domain[0]);
        const double mapped1 = MapTypedParameterToNurbs(curve2d_spec, domain[1]);
        if (!(mapped1 > mapped0)) {
          return SetError(error, item_path + ".curve2d.domain：类型参数域映射后不是递增区间");
        }
        trim.has_curve2d_domain = true;
        trim.curve2d_domain[0] = mapped0;
        trim.curve2d_domain[1] = mapped1;
      }
    }
    if (trim.curve2d < 0) {
      return SetError(error, item_path + ".curve2d：trim 缺少 2D 曲线；ON_Brep 要求每条 "
                                          "trim 都有 2D 曲线（M1-B1 不做 3D→2D 投影）");
    }
    if (const JsonValue* curve3d_value = item.Find("curve3d")) {
      if (!curve3d_value->IsNull()) {
        if (!GetInt(*curve3d_value, item_path + ".curve3d", trim.curve3d, error)) {
          return false;
        }
        if (trim.curve3d < 0 ||
            trim.curve3d >= static_cast<int>(spec.curves3d.size())) {
          return SetError(error, item_path + ".curve3d：曲线索引越界");
        }
      }
    }
    if (const JsonValue* edge_value = item.Find("edge")) {
      if (!edge_value->IsNull()) {
        if (!GetInt(*edge_value, item_path + ".edge", trim.edge, error)) return false;
        if (trim.edge < 0 || trim.edge >= static_cast<int>(spec.edges.size())) {
          return SetError(error, item_path + ".edge：edge 索引 " +
                                      std::to_string(trim.edge) + " 越界");
        }
        if (trim.curve3d != spec.edges[trim.edge].curve) {
          return SetError(error, item_path +
                                      "：trim.curve3d 与 edge.curve 不一致（拓扑表必须自洽）");
        }
      }
    }
    if (trim.edge < 0) {
      return SetError(error, item_path + ".edge：trim 没有 edge；ON_Brep 要求 trim 至少"
                                          "挂一条 3D 边（M1-B1 不支持 singular/ptonsrf）");
    }
    bool reversed = false;
    if (!GetOptionalBool(item, "reversed", item_path, reversed, error)) return false;
    trim.m_b_rev3d = reversed;
    if (!GetOptionalNumber(item, "tolerance", item_path, trim.has_tolerance,
                           trim.tolerance, error)) {
      return false;
    }
    if (trim.has_tolerance && trim.tolerance <= 0.0) {
      return SetError(error, item_path + ".tolerance：必须是有限正数");
    }
    spec.trims.push_back(trim);
  }
  return true;
}

bool ParseLoops(const JsonValue& array_value, const std::string& path, BrepSpec& spec,
                std::string& error) {
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.loops.clear();
  spec.loops.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    LoopSpec loop;
    std::string kind;
    const JsonValue* kind_value = nullptr;
    if (!RequireMember(item, "kind", item_path, kind_value, error)) return false;
    if (!GetString(*kind_value, item_path + ".kind", kind, error)) return false;
    if (kind == "outer") {
      loop.outer = true;
    } else if (kind == "inner") {
      loop.outer = false;
    } else {
      return SetError(error, item_path + ".kind：只支持 outer/inner，实际为 \"" + kind +
                                  "\"（slit/crvonsrf 等不在 M1-B1 范围）");
    }
    const JsonValue* trims_value = nullptr;
    if (!RequireMember(item, "trims", item_path, trims_value, error)) return false;
    if (!trims_value->IsArray() || trims_value->items.empty()) {
      return SetError(error, item_path + ".trims：期望非空数组");
    }
    loop.trims.resize(trims_value->items.size());
    for (std::size_t trim_index = 0; trim_index < trims_value->items.size(); ++trim_index) {
      if (!GetInt(trims_value->items[trim_index],
                  item_path + ".trims[" + std::to_string(trim_index) + "]",
                  loop.trims[trim_index], error)) {
        return false;
      }
      if (loop.trims[trim_index] < 0 ||
          loop.trims[trim_index] >= static_cast<int>(spec.trims.size())) {
        return SetError(error, item_path + ".trims[" + std::to_string(trim_index) +
                                    "]：trim 索引越界");
      }
    }
    spec.loops.push_back(std::move(loop));
  }
  return true;
}

bool ParseFaces(const JsonValue& array_value, const std::string& path, BrepSpec& spec,
                bool orientation_key, std::string& error) {
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.faces.clear();
  spec.faces.reserve(array_value.items.size());
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    FaceSpec face;
    const JsonValue* surface_value = nullptr;
    if (!RequireMember(item, "surface", item_path, surface_value, error)) return false;
    if (!GetInt(*surface_value, item_path + ".surface", face.surface, error)) return false;
    if (face.surface < 0 || face.surface >= static_cast<int>(spec.surfaces.size())) {
      return SetError(error, item_path + ".surface：曲面索引越界");
    }
    const JsonValue* loops_value = nullptr;
    if (!RequireMember(item, "loops", item_path, loops_value, error)) return false;
    if (!loops_value->IsArray() || loops_value->items.empty()) {
      return SetError(error, item_path + ".loops：期望非空数组");
    }
    face.loops.resize(loops_value->items.size());
    for (std::size_t loop_index = 0; loop_index < loops_value->items.size(); ++loop_index) {
      if (!GetInt(loops_value->items[loop_index],
                  item_path + ".loops[" + std::to_string(loop_index) + "]",
                  face.loops[loop_index], error)) {
        return false;
      }
      if (face.loops[loop_index] < 0 ||
          face.loops[loop_index] >= static_cast<int>(spec.loops.size())) {
        return SetError(error, item_path + ".loops[" + std::to_string(loop_index) +
                                    "]：loop 索引越界");
      }
    }
    if (orientation_key) {
      std::string orientation;
      const JsonValue* orientation_value = nullptr;
      if (!RequireMember(item, "orientation", item_path, orientation_value, error)) {
        return false;
      }
      if (!GetString(*orientation_value, item_path + ".orientation", orientation, error)) {
        return false;
      }
      if (orientation == "reversed") {
        face.reversed = true;
      } else if (orientation == "forward") {
        face.reversed = false;
      } else {
        return SetError(error, item_path + ".orientation：只支持 forward/reversed");
      }
    } else {
      if (!GetOptionalBool(item, "reversed", item_path, face.reversed, error)) {
        return false;
      }
    }
    spec.faces.push_back(face);
  }
  // 每个面必须恰好一个 outer loop，且 ON_Brep 约定 outer 在 m_li[0]。
  for (std::size_t face_index = 0; face_index < spec.faces.size(); ++face_index) {
    const FaceSpec& face = spec.faces[face_index];
    int outer_count = 0;
    for (std::size_t loop_index = 0; loop_index < face.loops.size(); ++loop_index) {
      if (spec.loops[face.loops[loop_index]].outer) {
        ++outer_count;
        if (loop_index != 0) {
          return SetError(error, path + "[" + std::to_string(face_index) +
                                      "].loops：outer loop 必须排在 loops[0]");
        }
      }
    }
    if (outer_count != 1) {
      return SetError(error, path + "[" + std::to_string(face_index) +
                                  "].loops：必须恰好 1 个 outer loop，实际 " +
                                  std::to_string(outer_count));
    }
  }
  return true;
}

bool ParseShells(const JsonValue& array_value, const std::string& path, BrepSpec& spec,
                 std::string& error) {
  if (array_value.IsNull()) return true;
  if (!array_value.IsArray()) return SetError(error, path + "：期望数组");
  spec.shells.clear();
  for (std::size_t index = 0; index < array_value.items.size(); ++index) {
    const std::string item_path = path + "[" + std::to_string(index) + "]";
    const JsonValue& item = array_value.items[index];
    if (!RequireObject(item, item_path, error)) return false;
    ShellSpec shell;
    const JsonValue* faces_value = nullptr;
    if (!RequireMember(item, "faces", item_path, faces_value, error)) return false;
    if (!faces_value->IsArray() || faces_value->items.empty()) {
      return SetError(error, item_path + ".faces：期望非空数组");
    }
    shell.faces.resize(faces_value->items.size());
    for (std::size_t face_index = 0; face_index < faces_value->items.size(); ++face_index) {
      if (!GetInt(faces_value->items[face_index],
                  item_path + ".faces[" + std::to_string(face_index) + "]",
                  shell.faces[face_index], error)) {
        return false;
      }
      if (shell.faces[face_index] < 0 ||
          shell.faces[face_index] >= static_cast<int>(spec.faces.size())) {
        return SetError(error, item_path + ".faces[" + std::to_string(face_index) +
                                    "]：面索引越界");
      }
    }
    if (!GetOptionalBool(item, "closed", item_path, shell.closed, error)) return false;
    spec.shells.push_back(std::move(shell));
  }
  return true;
}

bool ParseSidecarBrep(const JsonValue& value, const std::string& path, BrepSpec& spec,
                      std::string& error) {
  if (!RequireObject(value, path, error)) return false;
  std::string kind;
  if (const JsonValue* kind_value = value.Find("kind")) {
    if (!GetString(*kind_value, path + ".kind", kind, error)) return false;
  }
  if (kind != "brep") {
    return SetError(error, path + "：不是 kind=\"brep\" 的对象行（实际 kind=\"" + kind +
                                "\"）");
  }
  if (!GetOptionalString(value, "name", path, spec.name, error)) return false;
  if (!GetOptionalString(value, "id", path, spec.id, error)) return false;
  const JsonValue* topology_value = value.Find("topology");
  if (topology_value == nullptr || topology_value->IsNull()) {
    return SetError(error, path + "：缺少 topology；这是旧 faces-only Brep JSON，"
                                  "写回需要 3dm-sidecar --breps-topology 的输出");
  }
  if (!RequireObject(*topology_value, path + ".topology", error)) return false;
  const JsonValue* surfaces_value = nullptr;
  const JsonValue* curves_value = nullptr;
  const JsonValue* vertices_value = nullptr;
  const JsonValue* edges_value = nullptr;
  const JsonValue* trims_value = nullptr;
  const JsonValue* loops_value = nullptr;
  const JsonValue* faces_value = nullptr;
  if (!RequireMember(*topology_value, "surfaces", path + ".topology", surfaces_value,
                     error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "curves", path + ".topology", curves_value, error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "vertices", path + ".topology", vertices_value,
                     error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "edges", path + ".topology", edges_value, error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "trims", path + ".topology", trims_value, error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "loops", path + ".topology", loops_value, error)) {
    return false;
  }
  if (!RequireMember(*topology_value, "faces", path + ".topology", faces_value, error)) {
    return false;
  }

  if (!ParseSurfaces(*surfaces_value, path + ".topology.surfaces", false, spec.surfaces,
                     error)) {
    return false;
  }
  if (!curves_value->IsArray()) {
    return SetError(error, path + ".topology.curves：期望数组");
  }
  spec.curves3d.clear();
  spec.curves3d.reserve(curves_value->items.size());
  for (std::size_t index = 0; index < curves_value->items.size(); ++index) {
    CurveSpec curve;
    if (!ParseSidecarCurve(curves_value->items[index],
                           path + ".topology.curves[" + std::to_string(index) + "]", false,
                           curve, error)) {
      return false;
    }
    if (curve.reversed) {
      return SetError(error, path + ".topology.curves[" + std::to_string(index) +
                                  "].reversed：3D 曲线不允许 reversed=true"
                                  "（方向由 edges[].domain 表达）");
    }
    spec.curves3d.push_back(std::move(curve));
  }
  if (!ParseSidecarVertices(*vertices_value, path + ".topology.vertices", spec, error)) {
    return false;
  }
  if (!ParseSidecarEdges(*edges_value, path + ".topology.edges", spec, error)) return false;
  if (!ParseSidecarTrims(*trims_value, path + ".topology.trims", spec, error)) return false;
  if (!ParseLoops(*loops_value, path + ".topology.loops", spec, error)) return false;
  if (!ParseFaces(*faces_value, path + ".topology.faces", spec, true, error)) return false;
  if (const JsonValue* shells_value = topology_value->Find("shells")) {
    if (!ParseShells(*shells_value, path + ".topology.shells", spec, error)) return false;
  }
  if (const JsonValue* flags_value = topology_value->Find("flags")) {
    if (!flags_value->IsNull()) {
      if (!RequireObject(*flags_value, path + ".topology.flags", error)) return false;
      spec.has_flags = true;
      if (!GetOptionalBool(*flags_value, "solid", path + ".topology.flags",
                           spec.flag_solid, error)) {
        return false;
      }
      if (!GetOptionalBool(*flags_value, "closed", path + ".topology.flags",
                           spec.flag_closed, error)) {
        return false;
      }
    }
  }
  if (const JsonValue* warnings_value = value.Find("warnings")) {
    if (warnings_value->IsArray()) {
      for (const JsonValue& warning : warnings_value->items) {
        if (warning.IsString()) spec.warnings.push_back(warning.text);
      }
    }
  }
  return ValidateSpecReferences(spec, path, error);
}

bool ParseBioGeomDocument(const JsonValue& value, const std::string& path, BrepSpec& spec,
                          std::string& error) {
  std::string format;
  const JsonValue* format_value = nullptr;
  if (!RequireMember(value, "format", path, format_value, error)) return false;
  if (!GetString(*format_value, path + ".format", format, error)) return false;
  if (format != "bio-geom") {
    return SetError(error, path + ".format：期望 \"bio-geom\"，实际为 \"" + format + "\"");
  }
  int version = 0;
  const JsonValue* version_value = nullptr;
  if (!RequireMember(value, "version", path, version_value, error)) return false;
  if (!GetInt(*version_value, path + ".version", version, error)) return false;
  if (version != 1) {
    return SetError(error, path + ".version：M1-B1 只支持 version=1，实际为 " +
                                std::to_string(version));
  }
  const JsonValue* brep_value = nullptr;
  if (!RequireMember(value, "brep", path, brep_value, error)) return false;
  if (!RequireObject(*brep_value, path + ".brep", error)) return false;

  if (!GetOptionalNumber(*brep_value, "tolerance", path + ".brep", spec.has_tolerance,
                         spec.tolerance, error)) {
    return false;
  }
  if (spec.has_tolerance && (spec.tolerance <= 0.0 || !std::isfinite(spec.tolerance))) {
    return SetError(error, path + ".brep.tolerance：必须是有限正数");
  }

  const JsonValue* surfaces_value = nullptr;
  const JsonValue* curves_value = nullptr;
  const JsonValue* vertices_value = nullptr;
  const JsonValue* edges_value = nullptr;
  const JsonValue* trims_value = nullptr;
  const JsonValue* loops_value = nullptr;
  const JsonValue* faces_value = nullptr;
  if (!RequireMember(*brep_value, "surfaces", path + ".brep", surfaces_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "curves", path + ".brep", curves_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "vertices", path + ".brep", vertices_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "edges", path + ".brep", edges_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "trims", path + ".brep", trims_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "loops", path + ".brep", loops_value, error)) {
    return false;
  }
  if (!RequireMember(*brep_value, "faces", path + ".brep", faces_value, error)) {
    return false;
  }

  if (!ParseSurfaces(*surfaces_value, path + ".brep.surfaces", true, spec.surfaces, error)) {
    return false;
  }

  if (!curves_value->IsArray()) {
    return SetError(error, path + ".brep.curves：期望数组");
  }
  std::vector<CurveSpec> all_curves;
  all_curves.reserve(curves_value->items.size());
  for (std::size_t index = 0; index < curves_value->items.size(); ++index) {
    CurveSpec curve;
    if (!ParseBioGeomCurve(curves_value->items[index],
                           path + ".brep.curves[" + std::to_string(index) + "]", false,
                           curve, error)) {
      return false;
    }
    all_curves.push_back(std::move(curve));
  }

  if (!ParseSidecarVertices(*vertices_value, path + ".brep.vertices", spec, error)) {
    return false;
  }

  // edges 先解析出“哪些曲线被 edge 用作 3D 曲线”。
  if (!edges_value->IsArray()) {
    return SetError(error, path + ".brep.edges：期望数组");
  }
  spec.edges.clear();
  spec.edges.reserve(edges_value->items.size());
  std::vector<char> curve_is_3d(all_curves.size(), 0);
  for (std::size_t index = 0; index < edges_value->items.size(); ++index) {
    const std::string item_path = path + ".brep.edges[" + std::to_string(index) + "]";
    const JsonValue& item = edges_value->items[index];
    if (!RequireObject(item, item_path, error)) return false;
    EdgeSpec edge;
    const JsonValue* curve_value = nullptr;
    if (!RequireMember(item, "curve", item_path, curve_value, error)) return false;
    if (!GetInt(*curve_value, item_path + ".curve", edge.curve, error)) return false;
    if (edge.curve < 0 || edge.curve >= static_cast<int>(all_curves.size())) {
      return SetError(error, item_path + ".curve：曲线索引越界");
    }
    curve_is_3d[static_cast<std::size_t>(edge.curve)] = 1;
    if (const JsonValue* start_value = item.Find("vertexStart")) {
      if (!GetInt(*start_value, item_path + ".vertexStart", edge.vertex_start, error)) {
        return false;
      }
      if (edge.vertex_start < 0 ||
          edge.vertex_start >= static_cast<int>(spec.vertices.size())) {
        return SetError(error, item_path + ".vertexStart：顶点索引越界");
      }
    }
    if (const JsonValue* end_value = item.Find("vertexEnd")) {
      if (!GetInt(*end_value, item_path + ".vertexEnd", edge.vertex_end, error)) {
        return false;
      }
      if (edge.vertex_end < 0 ||
          edge.vertex_end >= static_cast<int>(spec.vertices.size())) {
        return SetError(error, item_path + ".vertexEnd：顶点索引越界");
      }
    }
    if (!GetOptionalNumber(item, "tolerance", item_path, edge.has_tolerance,
                           edge.tolerance, error)) {
      return false;
    }
    if (edge.has_tolerance && edge.tolerance <= 0.0) {
      return SetError(error, item_path + ".tolerance：必须是有限正数");
    }
    if (const JsonValue* domain_value = item.Find("domain")) {
      if (!domain_value->IsNull()) {
        std::vector<double> domain;
        if (!GetFixedArray(*domain_value, item_path + ".domain", 2, domain, error)) {
          return false;
        }
        if (!std::isfinite(domain[0]) || !std::isfinite(domain[1]) ||
            domain[0] == domain[1]) {
          return SetError(error, item_path + ".domain：必须是长度非 0 的有限区间");
        }
        edge.has_domain = true;
        // R3：同 ParseSidecarEdges；这里曲线表还没拆分，用 all_curves 取 typed 映射。
        const CurveSpec& curve_spec =
            all_curves[static_cast<std::size_t>(edge.curve)];
        edge.domain[0] = MapTypedParameterToNurbs(curve_spec, domain[0]);
        edge.domain[1] = MapTypedParameterToNurbs(curve_spec, domain[1]);
        edge.reversed = edge.domain[0] > edge.domain[1];
        edge.subdomain[0] = std::min(edge.domain[0], edge.domain[1]);
        edge.subdomain[1] = std::max(edge.domain[0], edge.domain[1]);
      }
    }
    spec.edges.push_back(edge);
  }

  // trims：2D 曲线索引先收集，之后和 3D 曲线一起拆分合并表。
  if (!trims_value->IsArray()) {
    return SetError(error, path + ".brep.trims：期望数组");
  }
  struct ParsedTrim {
    int curve2d = -1;
    int curve3d = -1;
    int edge = -1;
    bool reversed = false;
    double tolerance = kDefaultTolerance;
    bool has_tolerance = false;
  };
  std::vector<ParsedTrim> parsed_trims;
  parsed_trims.reserve(trims_value->items.size());
  std::vector<char> curve_is_2d(all_curves.size(), 0);
  for (std::size_t index = 0; index < trims_value->items.size(); ++index) {
    const std::string item_path = path + ".brep.trims[" + std::to_string(index) + "]";
    const JsonValue& item = trims_value->items[index];
    if (!RequireObject(item, item_path, error)) return false;
    ParsedTrim trim;
    const JsonValue* curve2d_value = item.Find("curve2d");
    if (curve2d_value == nullptr || curve2d_value->IsNull()) {
      return SetError(error, item_path + ".curve2d：trim 缺少 2D 曲线（ON_Brep 要求"
                                          "每条 trim 都有 2D 曲线）");
    }
    if (!GetInt(*curve2d_value, item_path + ".curve2d", trim.curve2d, error)) {
      return false;
    }
    if (trim.curve2d < 0 || trim.curve2d >= static_cast<int>(all_curves.size())) {
      return SetError(error, item_path + ".curve2d：曲线索引越界");
    }
    curve_is_2d[static_cast<std::size_t>(trim.curve2d)] = 1;
    if (const JsonValue* curve3d_value = item.Find("curve3d")) {
      if (!curve3d_value->IsNull()) {
        if (!GetInt(*curve3d_value, item_path + ".curve3d", trim.curve3d, error)) {
          return false;
        }
        if (trim.curve3d < 0 || trim.curve3d >= static_cast<int>(all_curves.size())) {
          return SetError(error, item_path + ".curve3d：曲线索引越界");
        }
      }
    }
    if (const JsonValue* edge_value = item.Find("edge")) {
      if (!edge_value->IsNull()) {
        if (!GetInt(*edge_value, item_path + ".edge", trim.edge, error)) return false;
        if (trim.edge < 0 || trim.edge >= static_cast<int>(spec.edges.size())) {
          return SetError(error, item_path + ".edge：edge 索引越界");
        }
        if (trim.curve3d != spec.edges[trim.edge].curve) {
          return SetError(error, item_path +
                                      "：trim.curve3d 与 edge.curve 不一致（拓扑表必须自洽）");
        }
      }
    }
    if (trim.edge < 0) {
      return SetError(error, item_path + ".edge：trim 没有 edge；ON_Brep 要求 trim 至少"
                                          "挂一条 3D 边");
    }
    if (!GetOptionalBool(item, "reversed", item_path, trim.reversed, error)) return false;
    if (!GetOptionalNumber(item, "tolerance", item_path, trim.has_tolerance,
                           trim.tolerance, error)) {
      return false;
    }
    if (trim.has_tolerance && trim.tolerance <= 0.0) {
      return SetError(error, item_path + ".tolerance：必须是有限正数");
    }
    parsed_trims.push_back(trim);
  }

  // 拆分合并曲线表：被 edge 引用 = 3D，被 trim.curve2d 引用 = 2D。
  std::vector<int> map_3d(all_curves.size(), -1);
  std::vector<int> map_2d(all_curves.size(), -1);
  for (std::size_t index = 0; index < all_curves.size(); ++index) {
    if (curve_is_3d[index] && curve_is_2d[index]) {
      return SetError(error, path + ".brep.curves[" + std::to_string(index) +
                                  "]：同一条曲线既被 edge 引用又被 trim.curve2d 引用，"
                                  "无法判断是 2D 还是 3D");
    }
    if (curve_is_3d[index]) {
      if (all_curves[index].reversed) {
        return SetError(error, path + ".brep.curves[" + std::to_string(index) +
                                    "].reversed：3D 曲线不支持 reversed=true"
                                    "（方向由 edges[].domain 表达）");
      }
      map_3d[index] = static_cast<int>(spec.curves3d.size());
      spec.curves3d.push_back(all_curves[index]);
    } else if (curve_is_2d[index]) {
      CurveSpec curve = all_curves[index];
      curve.two_dimensional = true;
      for (ON_3dPoint& point : curve.points) {
        if (std::abs(point.z) > 1e-9) {
          return SetError(error, path + ".brep.curves[" + std::to_string(index) +
                                      "].controlPoints：被 trim.curve2d 引用的曲线必须"
                                      "是 z=0 的 2D 曲线");
        }
        point.z = 0.0;
      }
      map_2d[index] = static_cast<int>(spec.curves2d.size());
      spec.curves2d.push_back(std::move(curve));
    } else {
      spec.warnings.push_back("曲线表[" + std::to_string(index) +
                              "] 没有被 edge/trim 引用，写回时丢弃（ON_Brep 只保存"
                              "可达曲线）");
    }
  }
  for (EdgeSpec& edge : spec.edges) {
    edge.curve = map_3d[static_cast<std::size_t>(edge.curve)];
    if (edge.curve < 0) {
      return SetError(error, path + ".brep.edges：edge 引用了未被标记为 3D 的曲线");
    }
  }
  for (ParsedTrim& parsed : parsed_trims) {
    if (parsed.curve3d < 0) {
      return SetError(error, path + ".brep.trims：trim 缺少 curve3d（必须与 "
                                  "edges[edge].curve 一致）");
    }
    TrimSpec trim;
    trim.curve2d = map_2d[static_cast<std::size_t>(parsed.curve2d)];
    trim.curve3d = map_3d[static_cast<std::size_t>(parsed.curve3d)];
    if (trim.curve2d < 0 || trim.curve3d < 0) {
      return SetError(error, path + ".brep.trims：曲线索引无法映射到 2D/3D 表");
    }
    trim.edge = parsed.edge;
    trim.tolerance = parsed.tolerance;
    trim.has_tolerance = parsed.has_tolerance;
    trim.curve2d_reversed = all_curves[static_cast<std::size_t>(parsed.curve2d)].reversed;
    // bio-geom 的 Trim.reversed 相对曲线参数方向；m_bRev3d 相对 edge 方向。
    const EdgeSpec& edge = spec.edges[static_cast<std::size_t>(trim.edge)];
    trim.m_b_rev3d = parsed.reversed ^ edge.reversed;
    spec.trims.push_back(trim);
  }

  if (!ParseLoops(*loops_value, path + ".brep.loops", spec, error)) return false;
  if (!ParseFaces(*faces_value, path + ".brep.faces", spec, false, error)) return false;
  if (const JsonValue* shells_value = brep_value->Find("shells")) {
    if (!ParseShells(*shells_value, path + ".brep.shells", spec, error)) return false;
  }
  if (const JsonValue* flags_value = brep_value->Find("flags")) {
    if (!flags_value->IsNull()) {
      if (!RequireObject(*flags_value, path + ".brep.flags", error)) return false;
      spec.has_flags = true;
      if (!GetOptionalBool(*flags_value, "solid", path + ".brep.flags", spec.flag_solid,
                           error)) {
        return false;
      }
      if (!GetOptionalBool(*flags_value, "closed", path + ".brep.flags", spec.flag_closed,
                           error)) {
        return false;
      }
    }
  }
  return ValidateSpecReferences(spec, path, error);
}

/** 自动识别一行 JSON 是 bio-geom 文档还是 sidecar Brep 行。 */
bool ParseBrepValue(const JsonValue& value, const std::string& path, BrepSpec& spec,
                    std::string& error) {
  if (!value.IsObject()) {
    return SetError(error, path + "：期望 JSON 对象");
  }
  const JsonValue* format_value = value.Find("format");
  if (format_value != nullptr && !format_value->IsNull()) {
    std::string format;
    if (!GetString(*format_value, path + ".format", format, error)) return false;
    if (format == "bio-geom") {
      return ParseBioGeomDocument(value, path, spec, error);
    }
    return SetError(error, path + ".format：未知格式 \"" + format +
                                "\"（只接受 \"bio-geom\" 或 sidecar Brep 行）");
  }
  return ParseSidecarBrep(value, path, spec, error);
}

/* ─────────────────────── ON 对象构建 ─────────────────────── */

bool BuildNurbsCurve(const CurveSpec& spec, const std::string& path, ON_NurbsCurve*& out,
                     std::string& error) {
  const int dimension = spec.two_dimensional ? 2 : 3;
  const int order = spec.degree + 1;
  const int control_count = static_cast<int>(spec.points.size());
  if (control_count < order) {
    return SetError(error, path + "：控制点数不足");
  }
  ON_NurbsCurve* curve = new ON_NurbsCurve();
  if (!curve->Create(dimension, spec.rational, order, control_count)) {
    delete curve;
    return SetError(error, path + "：ON_NurbsCurve::Create 失败");
  }
  // ON 的结点数组比 OCCT/geom-core 的完整向量少首尾各一个（长度 = cv+order-2）。
  const int on_knot_count = curve->KnotCount();
  const std::size_t offset = 1;
  if (spec.knots.size() < static_cast<std::size_t>(on_knot_count) + offset) {
    delete curve;
    return SetError(error, path + "：结点数不足以构建 ON_NurbsCurve");
  }
  for (int index = 0; index < on_knot_count; ++index) {
    if (!curve->SetKnot(index, spec.knots[static_cast<std::size_t>(index) + offset])) {
      delete curve;
      return SetError(error, path + "：设置结点失败");
    }
  }
  for (int index = 0; index < control_count; ++index) {
    const ON_3dPoint& point = spec.points[static_cast<std::size_t>(index)];
    bool ok = false;
    if (spec.rational) {
      const double weight = spec.weights[static_cast<std::size_t>(index)];
      if (spec.homogeneous_poles) {
        ok = curve->SetCV(index, ON_4dPoint(point.x, point.y, point.z, weight));
      } else {
        // ON 的 SetCV(ON_3dPoint) 会把坐标直接写进齐次槽位并把权重置 1；
        // 再 SetWeight 只改 w、不缩放坐标。要按“欧氏控制点 + 权重”写入，
        // 必须自己乘到齐次坐标里。
        ok = curve->SetCV(index,
                          ON_4dPoint(weight * point.x, weight * point.y,
                                     weight * point.z, weight));
      }
    } else {
      ok = curve->SetCV(index, point);
    }
    if (!ok) {
      delete curve;
      return SetError(error, path + "：设置控制点失败");
    }
  }
  if (!curve->IsValid()) {
    delete curve;
    return SetError(error, path + "：构造出的 ON_NurbsCurve 不合法");
  }
  out = curve;
  return true;
}

bool BuildNurbsSurface(const SurfaceSpec& spec, const std::string& path,
                       ON_NurbsSurface*& out, std::string& error) {
  const int rows = static_cast<int>(spec.poles.size());
  const int columns = rows > 0 ? static_cast<int>(spec.poles[0].size()) : 0;
  const int order_u = spec.degree_u + 1;
  const int order_v = spec.degree_v + 1;
  if (rows < order_u || columns < order_v) {
    return SetError(error, path + "：NURBS 曲面控制点网格不足");
  }
  const std::size_t expected_u =
      static_cast<std::size_t>(rows) + static_cast<std::size_t>(spec.degree_u) + 1;
  const std::size_t expected_v =
      static_cast<std::size_t>(columns) + static_cast<std::size_t>(spec.degree_v) + 1;
  if (spec.knots_u.size() != expected_u || spec.knots_v.size() != expected_v) {
    return SetError(error, path + "：NURBS 曲面结点数与控制点不匹配");
  }
  ON_NurbsSurface* surface = new ON_NurbsSurface();
  if (!surface->Create(3, spec.rational, order_u, order_v, rows, columns)) {
    delete surface;
    return SetError(error, path + "：ON_NurbsSurface::Create 失败");
  }
  for (int dir = 0; dir < 2; ++dir) {
    const std::vector<double>& knots = dir == 0 ? spec.knots_u : spec.knots_v;
    const int on_knot_count = surface->KnotCount(dir);
    for (int index = 0; index < on_knot_count; ++index) {
      if (!surface->SetKnot(dir, index, knots[static_cast<std::size_t>(index) + 1])) {
        delete surface;
        return SetError(error, path + "：设置曲面结点失败");
      }
    }
  }
  for (int u = 0; u < rows; ++u) {
    for (int v = 0; v < columns; ++v) {
      const ON_3dPoint& point = spec.poles[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)];
      bool ok = false;
      if (spec.rational) {
        const double weight =
            spec.weights[static_cast<std::size_t>(u)][static_cast<std::size_t>(v)];
        if (spec.homogeneous_poles) {
          ok = surface->SetCV(u, v, ON_4dPoint(point.x, point.y, point.z, weight));
        } else {
          ok = surface->SetCV(u, v,
                              ON_4dPoint(weight * point.x, weight * point.y,
                                         weight * point.z, weight));
        }
      } else {
        ok = surface->SetCV(u, v, point);
      }
      if (!ok) {
        delete surface;
        return SetError(error, path + "：设置曲面控制点失败");
      }
    }
  }
  if (!surface->IsValid()) {
    delete surface;
    return SetError(error, path + "：构造出的 ON_NurbsSurface 不合法");
  }
  out = surface;
  return true;
}

bool BuildPlaneSurface(const SurfaceSpec& spec, const std::string& path,
                       ON_PlaneSurface*& out, std::string& error) {
  const ON_3dVector yaxis = ON_CrossProduct(spec.plane_normal, spec.plane_xaxis);
  const ON_Plane plane(spec.plane_origin, spec.plane_xaxis, yaxis);
  if (!plane.IsValid()) {
    return SetError(error, path + "：平面坐标系不合法");
  }
  ON_PlaneSurface* surface = new ON_PlaneSurface();
  surface->m_plane = plane;
  // 参数域先给一个占位；建完 trim 后由 FitPlaneParameterization 恢复。
  surface->SetExtents(0, ON_Interval(-1.0, 1.0));
  surface->SetExtents(1, ON_Interval(-1.0, 1.0));
  surface->SetDomain(0, -1.0, 1.0);
  surface->SetDomain(1, -1.0, 1.0);
  out = surface;
  return true;
}

bool BuildRevolutionSurface(const SurfaceSpec& spec, const std::string& path,
                            ON_RevSurface*& out, std::string& error) {
  ON_NurbsCurve* curve = nullptr;
  if (!BuildNurbsCurve(spec.curve, path + ".curve", curve, error)) return false;
  if (curve->Dimension() != 3) {
    delete curve;
    return SetError(error, path + ".curve：旋转曲面轮廓必须是 3D 曲线");
  }
  ON_RevSurface* surface = new ON_RevSurface();
  surface->m_curve = curve;
  surface->m_axis = ON_Line(spec.axis_origin, spec.axis_origin + spec.axis_direction);
  // sidecar 只输出整周旋转；m_angle/m_t 保持 [0, 2π]（默认值）。
  surface->m_angle.Set(0.0, kTwoPi);
  surface->m_t.Set(0.0, kTwoPi);
  surface->m_bTransposed = false;
  if (!surface->IsValid()) {
    delete surface;
    return SetError(error, path + "：构造出的 ON_RevSurface 不合法");
  }
  out = surface;
  return true;
}

bool BuildExtrusionSurface(const SurfaceSpec& spec, const std::string& path,
                           ON_Extrusion*& out, std::string& error) {
  ON_NurbsCurve* profile3d = nullptr;
  if (!BuildNurbsCurve(spec.curve, path + ".profile", profile3d, error)) return false;
  if (profile3d->Dimension() != 3) {
    delete profile3d;
    return SetError(error, path + ".profile：挤出轮廓必须是 3D 曲线");
  }
  const ON_3dVector vector = spec.extrusion_vector;
  const double length = vector.Length();
  if (length <= 0.0) {
    delete profile3d;
    return SetError(error, path + ".vector：拉伸向量长度为 0");
  }
  const ON_3dVector tangent = vector / length;
  const ON_3dPoint base = profile3d->PointAtStart();
  if (!base.IsValid()) {
    delete profile3d;
    return SetError(error, path + ".profile：无法读取轮廓起点");
  }
  ON_3dVector up;
  up.PerpendicularTo(tangent);
  up.Unitize();
  if (!up.IsUnitVector()) {
    delete profile3d;
    return SetError(error, path + ".vector：无法构造与路径垂直的 up 向量");
  }
  // 与 ON_GetEndCapTransformation 的局部坐标系一致：zaxis = 路径切向，
  // yaxis = up，xaxis = up × tangent（右手系）。
  ON_Plane plane;
  plane.origin = base;
  plane.zaxis = tangent;
  plane.yaxis = up;
  plane.xaxis = ON_CrossProduct(up, tangent);
  plane.UpdateEquation();
  ON_Xform xform;
  xform.Rotation(ON_xy_plane, plane);
  const ON_Xform inverse = xform.Inverse();
  // 用 3D 轮廓控制点逆变换出 2D 轮廓，参数化（结点/权重）保持不变。
  std::vector<ON_3dPoint> local_points(profile3d->CVCount());
  double max_z = 0.0;
  for (int index = 0; index < profile3d->CVCount(); ++index) {
    ON_3dPoint cv;
    if (!profile3d->GetCV(index, cv)) {
      delete profile3d;
      return SetError(error, path + ".profile：读取控制点失败");
    }
    const ON_3dPoint local = inverse * cv;
    max_z = std::max(max_z, std::abs(local.z));
    local_points[static_cast<std::size_t>(index)] = ON_3dPoint(local.x, local.y, 0.0);
  }
  if (max_z > 1e-6) {
    delete profile3d;
    return SetError(error, path + ".profile：轮廓不在垂直路径的平面上（|z| 最大 " +
                                std::to_string(max_z) + "）");
  }
  // 用同样的结点/权重重建 2D 轮廓。
  CurveSpec profile2d_spec = spec.curve;
  profile2d_spec.two_dimensional = true;
  profile2d_spec.reversed = false;
  profile2d_spec.homogeneous_poles = false;
  profile2d_spec.points = std::move(local_points);
  if (profile2d_spec.rational) {
    profile2d_spec.weights.resize(static_cast<std::size_t>(profile3d->CVCount()));
    for (int index = 0; index < profile3d->CVCount(); ++index) {
      profile2d_spec.weights[static_cast<std::size_t>(index)] = profile3d->Weight(index);
    }
  }
  ON_NurbsCurve* profile2d = nullptr;
  if (!BuildNurbsCurve(profile2d_spec, path + ".profile", profile2d, error)) {
    delete profile3d;
    return false;
  }
  // profile3d 只用于取点；ON_Extrusion 自己持有 2D 轮廓。
  delete profile3d;

  ON_Extrusion* surface = new ON_Extrusion();
  if (!surface->SetPathAndUp(base, base + vector, up)) {
    delete surface;
    delete profile2d;
    return SetError(error, path + ".vector：ON_Extrusion::SetPathAndUp 失败");
  }
  if (!surface->SetOuterProfile(profile2d, false)) {
    delete surface;
    delete profile2d;
    return SetError(error, path + ".profile：ON_Extrusion::SetOuterProfile 失败");
  }
  out = surface;
  return true;
}

bool BuildSurface(const SurfaceSpec& spec, const std::string& path, ON_Surface*& out,
                  std::string& error) {
  out = nullptr;
  switch (spec.kind) {
    case SurfaceSpec::Kind::Plane: {
      ON_PlaneSurface* plane = nullptr;
      if (!BuildPlaneSurface(spec, path, plane, error)) return false;
      out = plane;
      return true;
    }
    case SurfaceSpec::Kind::Nurbs: {
      ON_NurbsSurface* nurbs = nullptr;
      if (!BuildNurbsSurface(spec, path, nurbs, error)) return false;
      out = nurbs;
      return true;
    }
    case SurfaceSpec::Kind::Revolution: {
      ON_RevSurface* revolution = nullptr;
      if (!BuildRevolutionSurface(spec, path, revolution, error)) return false;
      out = revolution;
      return true;
    }
    case SurfaceSpec::Kind::Extrusion: {
      ON_Extrusion* extrusion = nullptr;
      if (!BuildExtrusionSurface(spec, path, extrusion, error)) return false;
      out = extrusion;
      return true;
    }
  }
  return SetError(error, path + "：未知曲面类型");
}

/* ─────────────────────── ON_Brep 组装 ─────────────────────── */

struct BuildStats {
  int surfaces = 0;
  int curves3d = 0;
  int curves2d = 0;
  int vertices = 0;
  int edges = 0;
  int trims = 0;
  int loops = 0;
  int faces = 0;
  int synthesized_vertices = 0;
};

struct BuiltBrep {
  std::unique_ptr<ON_Brep> brep;
  BuildStats stats;
  std::vector<std::string> warnings;
  bool is_solid = false;
  bool is_valid = false;
  double max_trim_surface_error = 0.0;
  bool has_trim_surface_error = false;
};

/**
 * 旋转曲面角度域恢复。
 *
 * sidecar 只输出“整周且 m_t == m_angle”的旋转曲面，但不输出角度区间起点。
 * ON_RevSurface 的 u 参数就是角度本身（m_t == m_angle 时不做重映射），所以
 * 无论起始角是多少，同一 u 求值结果都一样；丢失的只是**参数域**。这里把
 * m_angle/m_t 平移到覆盖该曲面所有 trim 的 u 范围（整周），让 trim 落在参数域
 * 内，同时不改变任何几何值。重读 sidecar 仍只看 curve/axis，输出不变。
 */
void FitRevolutionParameterization(ON_Brep& brep,
                                   std::vector<std::string>& warnings) {
  for (int si = 0; si < brep.m_S.Count(); ++si) {
    ON_RevSurface* revolution = ON_RevSurface::Cast(brep.m_S[si]);
    if (revolution == nullptr) continue;
    double u_min = 0.0;
    double u_max = 0.0;
    bool has_range = false;
    for (int fi = 0; fi < brep.m_F.Count(); ++fi) {
      const ON_BrepFace& face = brep.m_F[fi];
      if (face.m_si != si) continue;
      for (int fli = 0; fli < face.m_li.Count(); ++fli) {
        const ON_BrepLoop& loop = brep.m_L[face.m_li[fli]];
        for (int lti = 0; lti < loop.m_ti.Count(); ++lti) {
          const ON_BrepTrim& trim = brep.m_T[loop.m_ti[lti]];
          if (trim.m_c2i < 0) continue;
          const ON_Curve* curve = brep.m_C2[trim.m_c2i];
          if (curve == nullptr) continue;
          ON_BoundingBox box;
          if (!curve->GetBoundingBox(box) || !box.IsValid()) continue;
          if (!has_range) {
            u_min = box.m_min.x;
            u_max = box.m_max.x;
            has_range = true;
          } else {
            u_min = std::min(u_min, box.m_min.x);
            u_max = std::max(u_max, box.m_max.x);
          }
        }
      }
    }
    if (!has_range) continue;
    if (u_max - u_min > kTwoPi + 1e-9) {
      warnings.push_back("旋转曲面 #" + std::to_string(si) +
                         " 的 trim u 范围超过 2π（" + std::to_string(u_max - u_min) +
                         "），参数域保持 [0, 2π]");
      revolution->m_angle.Set(0.0, kTwoPi);
      revolution->m_t.Set(0.0, kTwoPi);
      continue;
    }
    // 把 trim 范围居中放在整周域里，留出数值余量。
    const double start = u_min - 0.5 * (kTwoPi - (u_max - u_min));
    revolution->m_angle.Set(start, start + kTwoPi);
    revolution->m_t.Set(start, start + kTwoPi);
  }
}

/**
 * 平面曲面参数域恢复。
 *
 * sidecar/geom-core 的 plane surface 只带 origin/normal/xAxis，不带
 * extents/domain；但 2D trim 曲线与 3D 顶点是同时给出的，二者通过
 * `PointAt(u,v) = origin + extents(domain(u,v))` 关联。这里用“trim 的 2D
 * 起点 vs 对应顶点在平面轴上的投影”拟合 s = a·u + b、t = c·v + d，
 * 再把 domain/extents 设成同一仿射映射，保证写出的 Brep 几何与输入一致。
 * 真实模型里约 20% 的平面面不是恒等映射，必须恢复，不能直接用 identity。
 *
 * 用已构建的 ON_Brep 对象做样本（会包含合成的顶点/反向 trim），不重复解析
 * JSON；平面域在解析阶段只给了占位 [-1,1]。
 */
bool FitPlaneParameterization(ON_Brep& brep, double tolerance,
                              std::vector<std::string>& warnings, std::string& error) {
  struct FitSamples {
    std::vector<std::pair<double, double>> u;
    std::vector<std::pair<double, double>> v;
    double u_min = 0.0;
    double u_max = 0.0;
    double v_min = 0.0;
    double v_max = 0.0;
    bool has_range = false;
  };
  std::vector<FitSamples> samples(static_cast<std::size_t>(brep.m_S.Count()));

  for (int si = 0; si < brep.m_S.Count(); ++si) {
    const ON_PlaneSurface* plane = ON_PlaneSurface::Cast(brep.m_S[si]);
    if (plane == nullptr) continue;
    FitSamples& fit = samples[static_cast<std::size_t>(si)];
    for (int fi = 0; fi < brep.m_F.Count(); ++fi) {
      const ON_BrepFace& face = brep.m_F[fi];
      if (face.m_si != si) continue;
      for (int fli = 0; fli < face.m_li.Count(); ++fli) {
        const ON_BrepLoop& loop = brep.m_L[face.m_li[fli]];
        for (int lti = 0; lti < loop.m_ti.Count(); ++lti) {
          const ON_BrepTrim& trim = brep.m_T[loop.m_ti[lti]];
          if (trim.m_c2i < 0 || trim.m_vi[0] < 0 ||
              trim.m_vi[0] >= brep.m_V.Count()) {
            continue;
          }
          const ON_Interval domain = trim.Domain();
          if (!domain.IsIncreasing()) continue;
          // trim.PointAt 已经考虑 m_bReversed：取的是 loop 方向的 2D 起点。
          const ON_3dPoint uv = trim.PointAt(domain[0]);
          const ON_3dPoint& vertex = brep.m_V[trim.m_vi[0]].point;
          const ON_3dVector delta = vertex - plane->m_plane.origin;
          fit.u.emplace_back(uv.x, delta * plane->m_plane.xaxis);
          fit.v.emplace_back(uv.y, delta * plane->m_plane.yaxis);

          const ON_Curve* curve2d = brep.m_C2[trim.m_c2i];
          if (curve2d != nullptr) {
            ON_BoundingBox box;
            if (curve2d->GetBoundingBox(box) && box.IsValid()) {
              if (!fit.has_range) {
                fit.u_min = box.m_min.x;
                fit.u_max = box.m_max.x;
                fit.v_min = box.m_min.y;
                fit.v_max = box.m_max.y;
                fit.has_range = true;
              } else {
                fit.u_min = std::min(fit.u_min, box.m_min.x);
                fit.u_max = std::max(fit.u_max, box.m_max.x);
                fit.v_min = std::min(fit.v_min, box.m_min.y);
                fit.v_max = std::max(fit.v_max, box.m_max.y);
              }
            }
          }
        }
      }
    }
  }

  auto fit_line = [](const std::vector<std::pair<double, double>>& points, double& a,
                     double& b, double& residual) -> bool {
    if (points.size() < 2) return false;
    double sum_x = 0.0;
    double sum_y = 0.0;
    double sum_xx = 0.0;
    double sum_xy = 0.0;
    for (const auto& point : points) {
      sum_x += point.first;
      sum_y += point.second;
      sum_xx += point.first * point.first;
      sum_xy += point.first * point.second;
    }
    const double count = static_cast<double>(points.size());
    const double denominator = count * sum_xx - sum_x * sum_x;
    if (std::abs(denominator) <= 1e-18) return false;
    a = (count * sum_xy - sum_x * sum_y) / denominator;
    b = (sum_y - a * sum_x) / count;
    residual = 0.0;
    for (const auto& point : points) {
      residual = std::max(residual, std::abs(point.second - (a * point.first + b)));
    }
    return true;
  };

  for (int si = 0; si < brep.m_S.Count(); ++si) {
    ON_PlaneSurface* plane = ON_PlaneSurface::Cast(brep.m_S[si]);
    if (plane == nullptr) continue;
    FitSamples& fit = samples[static_cast<std::size_t>(si)];
    if (!fit.has_range) continue;
    double ua = 1.0;
    double ub = 0.0;
    double va = 1.0;
    double vb = 0.0;
    double u_residual = 0.0;
    double v_residual = 0.0;
    const bool u_ok = fit_line(fit.u, ua, ub, u_residual);
    const bool v_ok = fit_line(fit.v, va, vb, v_residual);
    const double scale = std::max(
        {1.0, std::abs(fit.u_min), std::abs(fit.u_max), std::abs(fit.v_min),
         std::abs(fit.v_max), std::abs(ub), std::abs(vb)});
    const double residual_limit = std::max(tolerance * 100.0, 1e-9 * scale);
    if ((u_ok && u_residual > residual_limit) || (v_ok && v_residual > residual_limit)) {
      return SetError(error, "平面参数域恢复失败：2D trim 与 3D 顶点的仿射映射残差过大"
                             "（u=" + std::to_string(u_residual) +
                             "，v=" + std::to_string(v_residual) + "，阈值 " +
                             std::to_string(residual_limit) +
                             "），2D 曲线缺少可信的 parameterization 信息"
                             "（曲面 #" + std::to_string(si) + "）");
    }
    if (!u_ok) {
      ua = 1.0;
      ub = 0.0;
    }
    if (!v_ok) {
      va = 1.0;
      vb = 0.0;
    }
    double u0 = fit.u_min;
    double u1 = fit.u_max;
    double v0 = fit.v_min;
    double v1 = fit.v_max;
    if (!(u1 > u0)) {
      u0 -= 1.0;
      u1 += 1.0;
    }
    if (!(v1 > v0)) {
      v0 -= 1.0;
      v1 += 1.0;
    }
    if (!plane->SetExtents(0, ON_Interval(ua * u0 + ub, ua * u1 + ub)) ||
        !plane->SetExtents(1, ON_Interval(va * v0 + vb, va * v1 + vb)) ||
        !plane->SetDomain(0, u0, u1) || !plane->SetDomain(1, v0, v1)) {
      return SetError(error, "平面曲面 #" + std::to_string(si) +
                                  " 的参数域恢复结果非法（extents/domain 长度为 0）");
    }
    if (!u_ok || !v_ok) {
      warnings.push_back("平面曲面 #" + std::to_string(si) +
                         " 的 2D/3D 样本不足以恢复某一方向的参数域，已按恒等映射处理");
    }
  }
  return true;
}

bool BuildBrep(const BrepSpec& spec, const WriteOptions& options, BuiltBrep& built,
               std::string& error) {
  const double default_tolerance = DefaultToleranceFor(spec, options);
  built = BuiltBrep();
  built.brep = std::make_unique<ON_Brep>();
  ON_Brep& brep = *built.brep;

  // 1) 曲面（m_S）
  std::vector<int> surface_index(spec.surfaces.size(), -1);
  for (std::size_t index = 0; index < spec.surfaces.size(); ++index) {
    ON_Surface* surface = nullptr;
    if (!BuildSurface(spec.surfaces[index],
                      "surfaces[" + std::to_string(index) + "]", surface, error)) {
      return false;
    }
    const int si = brep.AddSurface(surface);
    if (si < 0) {
      delete surface;
      return SetError(error, "surfaces[" + std::to_string(index) +
                                  "]：ON_Brep::AddSurface 失败");
    }
    surface_index[index] = si;
    ++built.stats.surfaces;
  }

  // 2) 3D 曲线（m_C3）
  std::vector<int> curve3d_index(spec.curves3d.size(), -1);
  for (std::size_t index = 0; index < spec.curves3d.size(); ++index) {
    ON_NurbsCurve* curve = nullptr;
    if (!BuildNurbsCurve(spec.curves3d[index],
                         "curves3d[" + std::to_string(index) + "]", curve, error)) {
      return false;
    }
    if (curve->Dimension() != 3) {
      delete curve;
      return SetError(error, "curves3d[" + std::to_string(index) + "]：不是 3D 曲线");
    }
    const int c3i = brep.AddEdgeCurve(curve);
    if (c3i < 0) {
      delete curve;
      return SetError(error, "curves3d[" + std::to_string(index) +
                                  "]：ON_Brep::AddEdgeCurve 失败");
    }
    curve3d_index[index] = c3i;
    ++built.stats.curves3d;
  }

  // 3) 顶点（m_V）。原始顶点先建，缺失的边端点稍后补。
  std::vector<int> vertex_index(spec.vertices.size(), -1);
  for (std::size_t index = 0; index < spec.vertices.size(); ++index) {
    const VertexSpec& vertex = spec.vertices[index];
    const double tolerance = vertex.has_tolerance ? vertex.tolerance : default_tolerance;
    ON_BrepVertex& created = brep.NewVertex(vertex.point, tolerance);
    vertex_index[index] = created.m_vertex_index;
    ++built.stats.vertices;
  }

  // 4) 边（m_E）。缺顶点时用曲线端点补一个顶点（明确写 warning，不静默）。
  std::vector<int> edge_index(spec.edges.size(), -1);
  for (std::size_t index = 0; index < spec.edges.size(); ++index) {
    const EdgeSpec& edge = spec.edges[index];
    const int c3i = curve3d_index[static_cast<std::size_t>(edge.curve)];
    const CurveSpec& curve = spec.curves3d[static_cast<std::size_t>(edge.curve)];
    const double tolerance = edge.has_tolerance ? edge.tolerance : default_tolerance;
    double start_parameter =0.0;
    double end_parameter = 0.0;
    if (edge.has_domain) {
      start_parameter = edge.subdomain[0];
      end_parameter = edge.subdomain[1];
    } else {
      start_parameter = curve.knots[static_cast<std::size_t>(curve.degree)];
      end_parameter = curve.knots[curve.points.size()];
    }
    if (!(end_parameter > start_parameter)) {
      return SetError(error, "edges[" + std::to_string(index) +
                                  "]：曲线子区间长度必须为正");
    }
    const double curve_domain_start = curve.knots[static_cast<std::size_t>(curve.degree)];
    const double curve_domain_end = curve.knots[curve.points.size()];
    const double domain_scale =
        std::max({1.0, std::abs(curve_domain_start), std::abs(curve_domain_end)});
    const double domain_epsilon = 1e-9 * domain_scale;
    if (start_parameter < curve_domain_start - domain_epsilon ||
        end_parameter > curve_domain_end + domain_epsilon) {
      return SetError(error, "edges[" + std::to_string(index) +
                                  "]：domain 超出曲线参数域 [" +
                                  std::to_string(curve_domain_start) + ", " +
                                  std::to_string(curve_domain_end) + "]");
    }
    int start_vertex = edge.vertex_start;
    int end_vertex = edge.vertex_end;
    if (start_vertex < 0 || end_vertex < 0) {
      // 从曲线求值补顶点；注意 domain 递减时 edge 起点对应大参数。
      ON_NurbsCurve* curve_object = nullptr;
      std::string why;
      if (!BuildNurbsCurve(curve, "edges[" + std::to_string(index) + "].curve",
                           curve_object, why)) {
        return SetError(error, why);
      }
      if (start_vertex < 0) {
        const double parameter = edge.reversed ? end_parameter : start_parameter;
        ON_BrepVertex& vertex = brep.NewVertex(curve_object->PointAt(parameter),
                                               default_tolerance);
        start_vertex = vertex.m_vertex_index;
        ++built.stats.synthesized_vertices;
        built.warnings.push_back("edge[" + std::to_string(index) +
                                 "] 缺少 vertexStart，已用曲线端点生成顶点");
      }
      if (end_vertex < 0) {
        const double parameter = edge.reversed ? start_parameter : end_parameter;
        ON_BrepVertex& vertex = brep.NewVertex(curve_object->PointAt(parameter),
                                               default_tolerance);
        end_vertex = vertex.m_vertex_index;
        ++built.stats.synthesized_vertices;
        built.warnings.push_back("edge[" + std::to_string(index) +
                                 "] 缺少 vertexEnd，已用曲线端点生成顶点");
      }
      delete curve_object;
    }
    if (start_vertex < 0 || start_vertex >= brep.m_V.Count() ||
        end_vertex < 0 || end_vertex >= brep.m_V.Count()) {
      return SetError(error, "edges[" + std::to_string(index) + "]：顶点索引越界");
    }
    ON_BrepVertex& v0 = brep.m_V[start_vertex];
    ON_BrepVertex& v1 = brep.m_V[end_vertex];
    ON_Interval subdomain(start_parameter, end_parameter);
    ON_BrepEdge& created = brep.NewEdge(v0, v1, c3i, &subdomain, tolerance);
    if (edge.reversed) {
      // 与 ON_BrepEdge::Read 的状态一致：m_bReversed=true，this-domain 递增。
      created.ON_CurveProxy::Reverse();
      created.SetDomain(subdomain);
    }
    edge_index[index] = created.m_edge_index;
    ++built.stats.edges;
  }

  // 5) 2D 曲线（m_C2）
  std::vector<int> curve2d_index(spec.curves2d.size(), -1);
  for (std::size_t index = 0; index < spec.curves2d.size(); ++index) {
    ON_NurbsCurve* curve = nullptr;
    if (!BuildNurbsCurve(spec.curves2d[index],
                         "curves2d[" + std::to_string(index) + "]", curve, error)) {
      return false;
    }
    if (curve->Dimension() != 2) {
      delete curve;
      return SetError(error, "curves2d[" + std::to_string(index) + "]：不是 2D 曲线");
    }
    const int c2i = brep.AddTrimCurve(curve);
    if (c2i < 0) {
      delete curve;
      return SetError(error, "curves2d[" + std::to_string(index) +
                                  "]：ON_Brep::AddTrimCurve 失败");
    }
    curve2d_index[index] = c2i;
    ++built.stats.curves2d;
  }

  // 6) loop / trim / face。face.loops 已校验 outer 在 [0]。
  for (std::size_t face_index = 0; face_index < spec.faces.size(); ++face_index) {
    const FaceSpec& face = spec.faces[face_index];
    const int si = surface_index[static_cast<std::size_t>(face.surface)];
    ON_BrepFace& created_face = brep.NewFace(si);
    created_face.m_bRev = face.reversed;
    for (std::size_t position = 0; position < face.loops.size(); ++position) {
      const LoopSpec& loop_spec = spec.loops[static_cast<std::size_t>(face.loops[position])];
      ON_BrepLoop& loop = brep.NewLoop(loop_spec.outer ? ON_BrepLoop::outer
                                                       : ON_BrepLoop::inner);
      loop.m_fi = created_face.m_face_index;
      created_face.m_li.Append(loop.m_loop_index);
      ++built.stats.loops;
      for (const int trim_index : loop_spec.trims) {
        const TrimSpec& trim_spec = spec.trims[static_cast<std::size_t>(trim_index)];
        const int c2i = curve2d_index[static_cast<std::size_t>(trim_spec.curve2d)];
        const int ei = edge_index[static_cast<std::size_t>(trim_spec.edge)];
        if (c2i < 0 || ei < 0) {
          return SetError(error, "trims[" + std::to_string(trim_index) +
                                      "]：2D 曲线或 edge 索引无效");
        }
        ON_BrepTrim& trim =
            brep.NewTrim(brep.m_E[ei], trim_spec.m_b_rev3d, loop, c2i);
        trim.m_tolerance[0] = trim_spec.has_tolerance ? trim_spec.tolerance
                                                      : default_tolerance;
        trim.m_tolerance[1] = trim.m_tolerance[0];
        if (trim_spec.has_curve2d_domain) {
          ON_Interval trim_domain(trim_spec.curve2d_domain[0],
                                  trim_spec.curve2d_domain[1]);
          if (!brep.SetTrimCurve(trim, c2i, &trim_domain)) {
            return SetError(error, "trims[" + std::to_string(trim_index) +
                                        "]：设置 2D 曲线子区间失败");
          }
          if (trim_spec.curve2d_reversed) {
            trim.ON_CurveProxy::Reverse();
            trim.SetDomain(trim_domain);
          }
        } else if (trim_spec.curve2d_reversed) {
          ON_Interval trim_domain = brep.m_C2[c2i]->Domain();
          trim.ON_CurveProxy::Reverse();
          trim.SetDomain(trim_domain);
        }
        ++built.stats.trims;
      }
    }
    ++built.stats.faces;
  }

  if (built.stats.trims != static_cast<int>(spec.trims.size())) {
    return SetError(error, "内部错误：有 trim 没有被任何 loop 引用");
  }
  if (built.stats.faces != static_cast<int>(spec.faces.size())) {
    return SetError(error, "内部错误：面数不一致");
  }

  // 7) 平面曲面的参数域恢复（必须在 trim 建好之后、iso 标志计算之前）。
  if (!FitPlaneParameterization(brep, default_tolerance, built.warnings, error)) {
    return false;
  }
  FitRevolutionParameterization(brep, built.warnings);

  // 8) 补 trim type / iso 标志（NewTrim 已尽量设置，这里统一重算）。
  if (!brep.SetTrimTypeFlags(false)) {
    return SetError(error, "ON_Brep::SetTrimTypeFlags 失败（拓扑可能自相矛盾）");
  }
  if (!brep.SetTrimIsoFlags()) {
    return SetError(error, "ON_Brep::SetTrimIsoFlags 失败（2D 曲线与曲面参数域不匹配）");
  }

  // 9) 自检：计数、IsValid、trim 2D→曲面→3D 顶点残差、IsSolid。
  if (brep.m_S.Count() != built.stats.surfaces ||
      brep.m_C3.Count() != built.stats.curves3d ||
      brep.m_C2.Count() != built.stats.curves2d ||
      brep.m_V.Count() != built.stats.vertices + built.stats.synthesized_vertices ||
      brep.m_E.Count() != built.stats.edges ||
      brep.m_T.Count() != built.stats.trims || brep.m_L.Count() != built.stats.loops ||
      brep.m_F.Count() != built.stats.faces) {
    return SetError(error, "写后自检失败：ON_Brep 表长度与输入计数不一致");
  }

  ON_wString validity_log_text;
  ON_TextLog validity_log(validity_log_text);
  validity_log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  const bool valid = brep.IsValid(&validity_log);
  built.is_valid = valid;
  if (!valid) {
    const ON_String validity_utf8 = validity_log_text;
    std::string detail = Truncate(static_cast<const char*>(validity_utf8), kMessageMaxChars);
    if (detail.empty()) detail = "（ON_TextLog 无更多信息）";
    return SetError(error, "ON_Brep::IsValid 失败：\n" + detail);
  }

  // trim 的 2D 起点 → 曲面求值 → 对应 3D 顶点；检查参数化是否一致。
  double max_error = 0.0;
  double limit_at_worst = 0.0;
  bool over_limit = false;
  std::string worst;
  for (std::size_t trim_index = 0; trim_index < spec.trims.size(); ++trim_index) {
    const TrimSpec& trim_spec = spec.trims[trim_index];
    if (trim_spec.curve2d < 0 || trim_spec.edge < 0) continue;
    const ON_BrepTrim& trim = brep.m_T[static_cast<int>(trim_index)];
    if (trim.m_li < 0 || trim.m_c2i < 0) continue;
    const ON_BrepLoop& loop = brep.m_L[trim.m_li];
    if (loop.m_fi < 0) continue;
    const ON_BrepFace& face = brep.m_F[loop.m_fi];
    const ON_Surface* surface = face.SurfaceOf();
    if (surface == nullptr) continue;
    const ON_Curve* curve2d = brep.m_C2[trim.m_c2i];
    if (curve2d == nullptr) continue;
    const ON_Interval domain = trim.Domain();
    // 用 trim 自己的 proxy 求值：m_bReversed 时它会取 2D 曲线的另一端，
    // 正对应用户看到的 loop 起点。直接求 m_C2 会把反向 trim 的端点取错。
    const ON_3dPoint uv = trim.PointAt(domain[0]);
    const ON_3dPoint surface_point = surface->PointAt(uv.x, uv.y);
    const int vertex_index = trim.m_vi[0];
    if (vertex_index < 0 || vertex_index >= brep.m_V.Count()) continue;
    const ON_3dPoint vertex_point = brep.m_V[vertex_index].point;
    const double distance = surface_point.DistanceTo(vertex_point);
    // 源 Brep 的顶点本身只保证在曲面容差内（真实模型里常见 1e-4–1e-3），
    // 所以阈值按 trim/edge/vertex 三个容差的量级给，而不是绝对 1e-6。
    const EdgeSpec& edge_spec = spec.edges[static_cast<std::size_t>(trim_spec.edge)];
    const double trim_tolerance =
        trim_spec.has_tolerance ? trim_spec.tolerance : default_tolerance;
    const double edge_tolerance =
        edge_spec.has_tolerance ? edge_spec.tolerance : default_tolerance;
    const double vertex_tolerance =
        (vertex_index >= 0 && vertex_index < brep.m_V.Count())
            ? std::max(0.0, brep.m_V[vertex_index].m_tolerance)
            : default_tolerance;
    const double scale =
        std::max({1.0, std::abs(vertex_point.x), std::abs(vertex_point.y),
                  std::abs(vertex_point.z)});
    const double allowed = std::max(1e-9 * scale,
                                    2.0 * (trim_tolerance + edge_tolerance +
                                           vertex_tolerance + default_tolerance));
    if (distance > allowed && distance > max_error) {
      over_limit = true;
      limit_at_worst = allowed;
    }
    if (distance > max_error) {
      max_error = distance;
      worst = "trims[" + std::to_string(trim_index) + "]";
      if (limit_at_worst <= 0.0) limit_at_worst = allowed;
    }
  }
  built.max_trim_surface_error = max_error;
  built.has_trim_surface_error = true;
  if (over_limit) {
    return SetError(error, "写后自检失败：trim 的 2D 参数经曲面求值与 3D 顶点不一致"
                           "（最大距离 " + std::to_string(max_error) + "，出现在 " +
                           worst + "，阈值 " + std::to_string(limit_at_worst) +
                           "）；曲面参数化无法从输入精确恢复");
  }

  built.is_solid = brep.IsSolid();
  if (spec.has_flags && spec.flag_solid != built.is_solid) {
    built.warnings.push_back(
        std::string("flags.solid 与重建后的 ON_Brep::IsSolid() 不一致（输入 ") +
        (spec.flag_solid ? "true" : "false") + "，重建后 " +
        (built.is_solid ? "true" : "false") + "）；以 IsSolid() 为准");
  }

  // shell 连通性比较（只做诊断，不阻塞写回）。
  if (!spec.shells.empty()) {
    std::vector<int> parent(spec.faces.size());
    for (std::size_t index = 0; index < parent.size(); ++index) {
      parent[index] = static_cast<int>(index);
    }
    std::function<int(int)> find = [&](int value) -> int {
      while (parent[static_cast<std::size_t>(value)] != value) {
        parent[static_cast<std::size_t>(value)] =
            parent[static_cast<std::size_t>(parent[static_cast<std::size_t>(value)])];
        value = parent[static_cast<std::size_t>(value)];
      }
      return value;
    };
    auto unite = [&](int a, int b) {
      a = find(a);
      b = find(b);
      if (a != b) parent[static_cast<std::size_t>(b)] = a;
    };
    for (int edge = 0; edge < brep.m_E.Count(); ++edge) {
      const ON_BrepEdge& brep_edge = brep.m_E[edge];
      if (brep_edge.m_ti.Count() < 2) continue;
      const ON_BrepTrim& first = brep.m_T[brep_edge.m_ti[0]];
      for (int position = 1; position < brep_edge.m_ti.Count(); ++position) {
        const ON_BrepTrim& other = brep.m_T[brep_edge.m_ti[position]];
        if (first.m_li >= 0 && other.m_li >= 0) {
          const int face_a = brep.m_L[first.m_li].m_fi;
          const int face_b = brep.m_L[other.m_li].m_fi;
          if (face_a >= 0 && face_b >= 0) unite(face_a, face_b);
        }
      }
    }
    std::vector<int> computed;
    for (std::size_t index = 0; index < spec.faces.size(); ++index) {
      computed.push_back(find(static_cast<int>(index)));
    }
    bool matched = true;
    for (const ShellSpec& shell : spec.shells) {
      if (shell.faces.empty()) continue;
      const int root = computed[static_cast<std::size_t>(shell.faces[0])];
      for (const int face_index : shell.faces) {
        if (computed[static_cast<std::size_t>(face_index)] != root) matched = false;
      }
    }
    if (!matched) {
      built.warnings.push_back("输入 shells 的分组与重建后的面连通性不一致（3dm 不存 shell，"
                               "以共享边推导为准）");
    }
  }

  return true;
}

/* ─────────────────────── 输入 / 输出 ─────────────────────── */

bool ReadWholeFile(const std::string& path, std::string& content, std::string& error) {
  std::ifstream stream(path, std::ios::binary);
  if (!stream) {
    return SetError(error, "无法打开输入文件：" + path);
  }
  stream.seekg(0, std::ios::end);
  const std::streamoff size = stream.tellg();
  if (size < 0) {
    return SetError(error, "无法读取输入文件大小：" + path);
  }
  stream.seekg(0, std::ios::beg);
  content.resize(static_cast<std::size_t>(size));
  if (size > 0 && !stream.read(&content[0], size)) {
    return SetError(error, "读取输入文件失败：" + path);
  }
  return true;
}

bool ReadStdin(std::string& content, std::string& error) {
  char buffer[65536];
  std::size_t read = 0;
  while ((read = std::fread(buffer, 1, sizeof(buffer), stdin)) > 0) {
    content.append(buffer, read);
  }
  if (std::ferror(stdin)) {
    return SetError(error, "读取 stdin 失败");
  }
  return true;
}

std::string TrimWhitespace(const std::string& value) {
  std::size_t start = 0;
  while (start < value.size() &&
         (value[start] == ' ' || value[start] == '\t' || value[start] == '\r' ||
          value[start] == '\n')) {
    ++start;
  }
  std::size_t end = value.size();
  while (end > start &&
         (value[end - 1] == ' ' || value[end - 1] == '\t' || value[end - 1] == '\r' ||
          value[end - 1] == '\n')) {
    --end;
  }
  return value.substr(start, end - start);
}

/** 把整份输入拆成“单 JSON 文档”或 NDJSON。 */
bool SplitInput(const std::string& content, bool& single_document,
                std::vector<std::string>& lines, std::string& error) {
  lines.clear();
  std::size_t start = 0;
  while (start <= content.size()) {
    const std::size_t end = content.find('\n', start);
    const std::string line =
        TrimWhitespace(content.substr(start, end == std::string::npos ? std::string::npos
                                                                       : end - start));
    lines.push_back(line);
    if (end == std::string::npos) break;
    start = end + 1;
  }
  // 找到第一行非空内容，先尝试按“单个完整 JSON”解析；若失败则按 NDJSON 逐行。
  std::string first;
  for (const std::string& line : lines) {
    if (!line.empty()) {
      first = line;
      break;
    }
  }
  if (first.empty()) {
    return SetError(error, "输入为空");
  }
  JsonValue probe;
  std::string probe_error;
  if (ParseJson(first, probe, probe_error)) {
    single_document = false;
    return true;
  }
  JsonValue whole;
  std::string whole_error;
  if (!ParseJson(content, whole, whole_error)) {
    return SetError(error, "第一行不是完整 JSON（" + probe_error +
                                "），整份输入也不能解析为单个 JSON（" + whole_error + "）");
  }
  single_document = true;
  lines.clear();
  lines.push_back(TrimWhitespace(content));
  return true;
}

bool WriteFileAtomically(const std::string& output, const ONX_Model& model,
                         std::string& error) {
  const std::string temporary =
      output + ".tmp-" + std::to_string(ProcessId()) + "-" +
      std::to_string(static_cast<long long>(
          std::chrono::steady_clock::now().time_since_epoch().count()));
  // 先自己探测一次目标目录/权限：ONX_Model::Write 打开文件失败时不一定写
  // ON_TextLog，只返回 false，调用方会看到“无线索”的错误。
  {
    std::FILE* probe = std::fopen(temporary.c_str(), "wb");
    if (probe == nullptr) {
      const int saved = errno;
      return SetError(error, "无法创建输出文件 " + output + "（尝试临时文件 " +
                                  temporary + "）：" + std::strerror(saved));
    }
    std::fclose(probe);
    std::remove(temporary.c_str());
  }
  ON_wString write_log_text;
  ON_TextLog write_log(write_log_text);
  write_log.SetLevelOfDetail(ON_TextLog::LevelOfDetail::Minimum);
  const bool written = model.Write(temporary.c_str(), 0, &write_log);
  if (!written) {
    std::remove(temporary.c_str());
    const ON_String write_utf8 = write_log_text;
    std::string detail = Truncate(static_cast<const char*>(write_utf8), kMessageMaxChars);
    if (detail.empty()) {
      detail = "ONX_Model::Write 返回 false（目录/权限/磁盘空间或模型序列化失败）";
    }
    return SetError(error, "写出 3dm 失败：" + detail);
  }
  // 确认临时文件非空，避免把 0 字节文件 rename 成“成功”。
  std::FILE* file = std::fopen(temporary.c_str(), "rb");
  if (file == nullptr) {
    std::remove(temporary.c_str());
    return SetError(error, "写出的临时文件不存在：" + temporary);
  }
  std::fseek(file, 0, SEEK_END);
  const long size = std::ftell(file);
  std::fclose(file);
  if (size <= 0) {
    std::remove(temporary.c_str());
    return SetError(error, "写出的 3dm 文件为空：" + temporary);
  }
  if (std::rename(temporary.c_str(), output.c_str()) != 0) {
    const int saved = errno;
    std::remove(temporary.c_str());
    return SetError(error, "无法把临时文件重命名为 " + output + "：" +
                                std::strerror(saved));
  }
  return true;
}

long long FileSize(const std::string& path) {
  std::FILE* file = std::fopen(path.c_str(), "rb");
  if (file == nullptr) return 0;
  std::fseek(file, 0, SEEK_END);
  const long size = std::ftell(file);
  std::fclose(file);
  return size < 0 ? 0 : static_cast<long long>(size);
}

struct WriteSummary {
  std::string output;
  int breps = 0;
  int skipped_lines = 0;
  int surfaces = 0;
  int curves3d = 0;
  int curves2d = 0;
  int vertices = 0;
  int edges = 0;
  int trims = 0;
  int loops = 0;
  int faces = 0;
  int synthesized_vertices = 0;
  bool is_valid = true;
  bool is_solid = false;
  int solid_breps = 0;
  double tolerance = kDefaultTolerance;
  double max_trim_surface_error = 0.0;
  std::vector<std::string> warnings;
  long long elapsed_ms = 0;
  long long file_bytes = 0;
  std::string units;
};

void EmitSummary(const WriteSummary& summary) {
  std::string line = "{";
  AppendStringField(line, "type", "write-done");
  AppendStringField(line, "out", summary.output);
  AppendStringField(line, "units", summary.units);
  AppendIntegerField(line, "breps", summary.breps);
  AppendIntegerField(line, "skippedLines", summary.skipped_lines);
  AppendIntegerField(line, "surfaces", summary.surfaces);
  AppendIntegerField(line, "curves3d", summary.curves3d);
  AppendIntegerField(line, "curves2d", summary.curves2d);
  AppendIntegerField(line, "vertices", summary.vertices);
  AppendIntegerField(line, "edges", summary.edges);
  AppendIntegerField(line, "trims", summary.trims);
  AppendIntegerField(line, "loops", summary.loops);
  AppendIntegerField(line, "faces", summary.faces);
  AppendIntegerField(line, "synthesizedVertices", summary.synthesized_vertices);
  AppendBoolField(line, "isValid", summary.is_valid);
  AppendBoolField(line, "isSolid", summary.is_solid);
  AppendIntegerField(line, "solidBreps", summary.solid_breps);
  AppendNumberField(line, "tolerance", summary.tolerance);
  AppendNumberField(line, "maxTrimSurfaceError", summary.max_trim_surface_error);
  AppendKey(line, "warnings");
  line += '[';
  for (std::size_t index = 0; index < summary.warnings.size(); ++index) {
    if (index != 0) line += ',';
    AppendString(line, summary.warnings[index]);
  }
  line += ']';
  AppendIntegerField(line, "elapsedMs", summary.elapsed_ms);
  AppendIntegerField(line, "fileBytes", summary.file_bytes);
  line += '}';
  std::fwrite(line.data(), 1, line.size(), stdout);
  std::fputc('\n', stdout);
  std::fflush(stdout);
}

/** 从 sidecar 行里取 name（无则返回空）。 */
bool ParseSidecarLineMetadata(const JsonValue& value, std::string& name, std::string& id) {
  if (!value.IsObject()) return false;
  if (const JsonValue* name_value = value.Find("name")) {
    if (name_value->IsString()) name = name_value->text;
  }
  if (const JsonValue* id_value = value.Find("id")) {
    if (id_value->IsString()) id = id_value->text;
  }
  return true;
}

}  // namespace

int RunWriteBrepCli(int argc, char** argv) {
  WriteOptions options;
  std::string error;
  if (!ParseWriteOptions(argc, argv, options, error)) {
    LogError("参数错误：" + error);
    std::fputs(WriteUsage(), stderr);
    return kExitHardFailure;
  }

  const auto started = std::chrono::steady_clock::now();

  std::string content;
  if (options.input == "-") {
    if (!ReadStdin(content, error)) {
      LogError(error);
      return kExitHardFailure;
    }
  } else if (!ReadWholeFile(options.input, content, error)) {
    LogError(error);
    return kExitHardFailure;
  }

  bool single_document = false;
  std::vector<std::string> lines;
  if (!SplitInput(content, single_document, lines, error)) {
    LogError("解析输入失败：" + error);
    return kExitHardFailure;
  }

  struct ParsedBrep {
    BrepSpec spec;
    std::string name;
  };
  std::vector<ParsedBrep> parsed;
  std::string header_units;
  bool has_header_units = false;
  int skipped_lines = 0;
  std::vector<std::string> skipped_kinds;
  for (std::size_t line_index = 0; line_index < lines.size(); ++line_index) {
    const std::string& line = lines[line_index];
    if (line.empty()) continue;
    JsonValue value;
    std::string parse_error;
    if (!ParseJson(line, value, parse_error)) {
      LogError("第 " + std::to_string(line_index + 1) + " 行 JSON 解析失败：" + parse_error);
      return kExitHardFailure;
    }
    if (!value.IsObject()) {
      skipped_lines += 1;
      continue;
    }
    // sidecar 的控制行：header/done 跳过；error 直接失败。
    std::string record_type;
    if (const JsonValue* type_value = value.Find("type")) {
      if (type_value->IsString()) record_type = type_value->text;
    }
    if (record_type == "header") {
      // 输入如果来自完整 sidecar 输出，header 带源文件单位；没有显式
      // --units 时沿用它，避免把 mm 模型当 m 写出 1000 倍尺度。
      if (const JsonValue* units_value = value.Find("units")) {
        if (units_value->IsString() && !units_value->text.empty()) {
          header_units = units_value->text;
          has_header_units = true;
        }
      }
      ++skipped_lines;
      continue;
    }
    if (record_type == "done") {
      ++skipped_lines;
      continue;
    }
    if (record_type == "error") {
      std::string code;
      std::string message;
      if (const JsonValue* code_value = value.Find("code")) {
        if (code_value->IsString()) code = code_value->text;
      }
      if (const JsonValue* message_value = value.Find("message")) {
        if (message_value->IsString()) message = message_value->text;
      }
      LogError("输入包含 sidecar error 行（code=" + code + "）：" + message);
      return kExitHardFailure;
    }
    const bool is_bio_geom = value.Find("format") != nullptr;
    std::string kind;
    if (const JsonValue* kind_value = value.Find("kind")) {
      if (kind_value->IsString()) kind = kind_value->text;
    }
    if (!is_bio_geom && kind != "brep") {
      ++skipped_lines;
      if (!kind.empty()) skipped_kinds.push_back(kind);
      continue;
    }
    BrepSpec spec;
    if (!ParseBrepValue(value, "第 " + std::to_string(line_index + 1) + " 行", spec,
                        error)) {
      LogError(error);
      return kExitHardFailure;
    }
    ParsedBrep item;
    item.spec = std::move(spec);
    ParseSidecarLineMetadata(value, item.name, item.spec.id);
    if (!item.name.empty()) item.spec.name = item.name;
    parsed.push_back(std::move(item));
  }

  if (parsed.empty()) {
    LogError("输入里没有可写回的 Brep（只接受 bio-geom 文档或带 topology 的 "
             "kind=\"brep\" 行；旧 faces-only 行需要先加 --breps-topology 重新导出）");
    return kExitHardFailure;
  }
  if (!options.has_units && has_header_units) {
    ON::LengthUnitSystem inferred;
    if (ParseUnitName(header_units, inferred)) {
      options.units = inferred;
    } else {
      LogWarning("输入 header.units=\"" + header_units +
                 "\" 无法识别，模型单位按默认 m 写出");
    }
  }

  // 模型绝对容差：--tolerance 优先；否则取第一个 Brep 的 tolerance；否则 1e-6。
  double model_tolerance = kDefaultTolerance;
  if (options.has_tolerance) {
    model_tolerance = options.tolerance;
  } else {
    for (const auto& item : parsed) {
      if (item.spec.has_tolerance) {
        model_tolerance = item.spec.tolerance;
        break;
      }
    }
  }
  if (!std::isfinite(model_tolerance) || model_tolerance <= 0.0) {
    LogError("模型绝对容差非法");
    return kExitHardFailure;
  }

  ONX_Model model;
  model.m_settings.m_ModelUnitsAndTolerances.m_unit_system = ON_UnitSystem(options.units);
  model.m_settings.m_ModelUnitsAndTolerances.SetAbsoluteTolerance(model_tolerance);
  model.m_settings.m_PageUnitsAndTolerances =
      model.m_settings.m_ModelUnitsAndTolerances;
  const int layer_index = model.AddDefaultLayer(L"Default", ON_Color::Black);
  if (layer_index < 0) {
    LogError("无法向 3dm 模型添加默认图层");
    return kExitHardFailure;
  }

  WriteSummary summary;
  summary.output = options.output;
  summary.tolerance = model_tolerance;
  summary.units = "m";
  if (options.units == ON::LengthUnitSystem::Millimeters) summary.units = "mm";
  else if (options.units == ON::LengthUnitSystem::Centimeters) summary.units = "cm";
  else if (options.units == ON::LengthUnitSystem::Decimeters) summary.units = "dm";
  else if (options.units == ON::LengthUnitSystem::Kilometers) summary.units = "km";
  else if (options.units == ON::LengthUnitSystem::Inches) summary.units = "in";
  else if (options.units == ON::LengthUnitSystem::Feet) summary.units = "ft";
  else if (options.units == ON::LengthUnitSystem::Yards) summary.units = "yd";
  else if (options.units == ON::LengthUnitSystem::Miles) summary.units = "mi";
  else if (options.units == ON::LengthUnitSystem::Microns) summary.units = "μm";
  else if (options.units == ON::LengthUnitSystem::Nanometers) summary.units = "nm";

  int brep_number = 0;
  for (const auto& item : parsed) {
    ++brep_number;
    BuiltBrep built;
    if (!BuildBrep(item.spec, options, built, error)) {
      LogError("第 " + std::to_string(brep_number) + " 个 Brep 重建失败：" + error);
      return kExitHardFailure;
    }
    for (const std::string& warning : built.warnings) {
      LogWarning("brep[" + std::to_string(brep_number) + "] " + warning);
      summary.warnings.push_back("brep[" + std::to_string(brep_number) + "] " + warning);
    }
    summary.surfaces += built.stats.surfaces;
    summary.curves3d += built.stats.curves3d;
    summary.curves2d += built.stats.curves2d;
    summary.vertices += built.stats.vertices;
    summary.edges += built.stats.edges;
    summary.trims += built.stats.trims;
    summary.loops += built.stats.loops;
    summary.faces += built.stats.faces;
    summary.synthesized_vertices += built.stats.synthesized_vertices;
    summary.is_solid = summary.is_solid || built.is_solid;
    if (built.is_solid) ++summary.solid_breps;
    summary.max_trim_surface_error =
        std::max(summary.max_trim_surface_error, built.max_trim_surface_error);

    std::string name = item.spec.name;
    if (name.empty()) name = "Brep " + std::to_string(brep_number);
    ON_3dmObjectAttributes* attributes = new ON_3dmObjectAttributes();
    attributes->m_name = ON_wString(name.c_str());
    attributes->m_layer_index = layer_index;
    if (!item.spec.id.empty()) {
      const ON_UUID id = ON_UuidFromString(item.spec.id.c_str());
      if (!ON_UuidIsNil(id)) attributes->m_uuid = id;
    }
    ON_Brep* raw = built.brep.release();
    const ON_ModelComponentReference reference =
        model.AddManagedModelGeometryComponent(raw, attributes, true);
    if (reference.IsEmpty()) {
      delete raw;
      delete attributes;
      LogError("无法把第 " + std::to_string(brep_number) +
               " 个 Brep 加入 3dm 模型（AddManagedModelGeometryComponent 失败）");
      return kExitHardFailure;
    }
    ++summary.breps;
  }

  if (!WriteFileAtomically(options.output, model, error)) {
    LogError(error);
    return kExitHardFailure;
  }

  summary.skipped_lines = skipped_lines;
  if (!skipped_kinds.empty()) {
    std::map<std::string, int> counts;
    for (const std::string& kind : skipped_kinds) ++counts[kind];
    for (const auto& entry : counts) {
      summary.warnings.push_back("跳过非 Brep 对象 kind=\"" + entry.first + "\" × " +
                                 std::to_string(entry.second) + "（只写回 Brep）");
    }
  }
  summary.elapsed_ms = static_cast<long long>(
      std::chrono::duration_cast<std::chrono::milliseconds>(
          std::chrono::steady_clock::now() - started)
          .count());
  summary.file_bytes = FileSize(options.output);
  EmitSummary(summary);
  return 0;
}

}  // namespace bio3dm
