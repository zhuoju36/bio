/**
 * sidecar 协议分发与会话管理（K2）。
 *
 * 设计取舍：
 *  - **会话内句柄**：session / surface / shape 都由本进程分配并持有；客户端
 *    只拿到不透明 id。进程重启后旧 id 全部失效（真实语义，不假装恢复）。
 *  - **先校验后进 OCCT**：类型、范围、上限在调用几何函数之前判掉，异常不
 *    会带着半构造的句柄污染会话。
 *  - **单线程**：stdin 一行一行处理，OCCT 调用串行；客户端也串行发送，
 *    不引入线程池/TBB（与 wasm 后端的单线程预算一致）。
 */

#include "sidecar.hpp"

#include "base64.hpp"
#include "errors.hpp"

#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>

#include <nlohmann/json.hpp>

#include <unistd.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <iostream>
#include <string>
#include <utility>

namespace bio::occt {
namespace {

std::string requireString(const json& params, const char* key, const std::string& what) {
  if (!params.contains(key) || !params[key].is_string()) {
    fail("sidecar-invalid-parameter", what + " 必须是非空字符串。");
  }
  const std::string value = params[key].get<std::string>();
  if (value.empty()) {
    fail("sidecar-invalid-parameter", what + " 必须是非空字符串。");
  }
  return value;
}

double requireNumber(const json& value, const std::string& what) {
  if (!value.is_number()) {
    fail("sidecar-invalid-parameter", what + " 必须是数值。");
  }
  const double number = value.get<double>();
  if (!std::isfinite(number)) {
    fail("sidecar-invalid-parameter", what + " 必须是有限数值。");
  }
  return number;
}

double optionalNumber(const json& params, const char* key, double fallback) {
  if (!params.contains(key) || params[key].is_null()) return fallback;
  return requireNumber(params[key], std::string(key));
}

std::array<double, 3> requireVec3(const json& value, const std::string& what) {
  if (!value.is_array() || value.size() != 3) {
    fail("sidecar-invalid-parameter", what + " 必须是 3 个数值的数组。");
  }
  std::array<double, 3> point{};
  for (std::size_t index = 0; index < 3; ++index) {
    point[index] = requireNumber(value[index], what);
  }
  return point;
}

std::array<double, 3> optionalVec3(const json& params,
                                   const char* key,
                                   const std::array<double, 3>& fallback) {
  if (!params.contains(key) || params[key].is_null()) return fallback;
  return requireVec3(params[key], std::string(key));
}

std::array<double, 3> requireSize(const json& params) {
  if (!params.contains("size")) {
    fail("sidecar-invalid-parameter", "缺少 size（3 个正数，单位米）。");
  }
  const std::array<double, 3> size = requireVec3(params["size"], "size");
  for (const double value : size) {
    if (value <= 0) {
      fail("sidecar-invalid-parameter", "size 的三个分量都必须 > 0。");
    }
  }
  return size;
}

int optionalInt(const json& params, const char* key, int fallback) {
  if (!params.contains(key) || params[key].is_null()) return fallback;
  if (!params[key].is_number_integer()) {
    fail("sidecar-invalid-parameter", std::string(key) + " 必须是整数。");
  }
  return params[key].get<int>();
}

int requireIndex(const json& params, const char* key) {
  if (!params.contains(key) || !params[key].is_number_integer()) {
    fail("sidecar-invalid-parameter", std::string(key) + " 必须是 >= 0 的整数（0 基）。");
  }
  const int value = params[key].get<int>();
  if (value < 0) {
    fail("sidecar-invalid-parameter", std::string(key) + " 必须 >= 0（0 基）。");
  }
  return value;
}

/**
 * 解析"边号 / 几何选择器 / 全选"三种选择方式（P269/P305 共用）。
 *
 * P269 的 `filletBrepEdges` 与 P305 的 `blendBrepEdges` 都接受三种输入；
 * 面混接（`blendBrepSurfaces`）只接受恰好 2 条边，所以 `allowSelectAll` 为
 * false 时全选会被明确拒绝。
 */
struct EdgeSelectionInput {
  std::vector<int> edgeIndices;
  bool selectAll = false;
  bool hasSelectors = false;
  json selectors;
};

EdgeSelectionInput parseEdgeSelectionInput(const json& params, bool allowSelectAll) {
  EdgeSelectionInput input;
  if (params.contains("edgeIndices") && !params["edgeIndices"].is_null()) {
    if (!params["edgeIndices"].is_array()) {
      fail("sidecar-invalid-parameter", "edgeIndices 必须是 0 基边号数组。");
    }
    for (std::size_t index = 0; index < params["edgeIndices"].size(); ++index) {
      const json& value = params["edgeIndices"][index];
      if (!value.is_number_integer()) {
        fail("sidecar-invalid-parameter",
             "edgeIndices[" + std::to_string(index) + "] 必须是整数（0 基）。");
      }
      const int edgeIndex = value.get<int>();
      if (edgeIndex < 0) {
        fail("sidecar-invalid-parameter",
             "edgeIndices[" + std::to_string(index) + "] 必须 >= 0（0 基）。");
      }
      input.edgeIndices.push_back(edgeIndex);
    }
  }
  if (params.contains("selectAll") && !params["selectAll"].is_null()) {
    if (!params["selectAll"].is_boolean()) {
      fail("sidecar-invalid-parameter", "selectAll 必须是布尔值。");
    }
    input.selectAll = params["selectAll"].get<bool>();
  }
  input.hasSelectors =
      params.contains("edgeSelectors") && !params["edgeSelectors"].is_null();
  if (input.hasSelectors) input.selectors = params["edgeSelectors"];
  const int selectionModes = (input.edgeIndices.empty() ? 0 : 1) + (input.hasSelectors ? 1 : 0) +
                             (input.selectAll ? 1 : 0);
  if (selectionModes != 1) {
    fail("sidecar-invalid-parameter",
         "edgeIndices（非空）、edgeSelectors（非空）、selectAll=true 必须恰好给一个。");
  }
  if (input.selectAll && !allowSelectAll) {
    fail("sidecar-invalid-parameter",
         "该操作需要恰好 2 条边，不接受 selectAll=true；请明确给 edgeIndices 或 edgeSelectors。");
  }
  return input;
}

/**
 * 解析 BlendEdge 的半径规律（P305）：`radius` 与 `radiusLaw` 恰好给一个。
 *
 * ```jsonc
 * { "radius": 0.05 }                                       // 常量
 * { "radiusLaw": { "type": "two-radii", "startRadius": 0.02, "endRadius": 0.05 } }
 * { "radiusLaw": { "type": "variable",
 *                  "points": [{ "t": 0, "radius": 0.02 }, { "t": 0.5, "radius": 0.05 },
 *                             { "t": 1, "radius": 0.02 }] } }
 * ```
 *
 * 范围/单调性由几何层再校验一次（它才是 OCCT 参数的权威）。
 */
BlendRadiusSpec parseBlendRadiusSpec(const json& params) {
  const bool hasRadius = params.contains("radius") && !params["radius"].is_null();
  const bool hasLaw = params.contains("radiusLaw") && !params["radiusLaw"].is_null();
  if (hasRadius == hasLaw) {
    fail("sidecar-invalid-parameter",
         "radius（常量）与 radiusLaw（两端不同/沿边变半径）必须恰好给一个。");
  }
  BlendRadiusSpec spec;
  if (hasRadius) {
    spec.kind = BlendRadiusSpec::Kind::Constant;
    spec.radius = requireNumber(params["radius"], "radius");
    return spec;
  }
  const json& law = params["radiusLaw"];
  if (!law.is_object()) {
    fail("sidecar-invalid-parameter",
         "radiusLaw 必须是 {type: \"two-radii\"|\"variable\", …} 对象。");
  }
  const std::string type = requireString(law, "type", "radiusLaw.type");
  if (type == "two-radii") {
    if (!law.contains("startRadius") || !law.contains("endRadius")) {
      fail("sidecar-invalid-parameter",
           "radiusLaw.type=\"two-radii\" 需要 startRadius 与 endRadius（米）。");
    }
    spec.kind = BlendRadiusSpec::Kind::TwoRadii;
    spec.startRadius = requireNumber(law["startRadius"], "radiusLaw.startRadius");
    spec.endRadius = requireNumber(law["endRadius"], "radiusLaw.endRadius");
    return spec;
  }
  if (type == "variable") {
    if (!law.contains("points") || !law["points"].is_array()) {
      fail("sidecar-invalid-parameter",
           "radiusLaw.type=\"variable\" 需要 points 数组 [{t, radius}, …]。");
    }
    spec.kind = BlendRadiusSpec::Kind::Variable;
    const json& points = law["points"];
    for (std::size_t index = 0; index < points.size(); ++index) {
      const json& point = points[index];
      const std::string label = "radiusLaw.points[" + std::to_string(index) + "]";
      if (!point.is_object() || !point.contains("t") || !point.contains("radius")) {
        fail("sidecar-invalid-parameter", label + " 必须是 {t, radius} 对象。");
      }
      spec.points.emplace_back(requireNumber(point["t"], label + ".t"),
                               requireNumber(point["radius"], label + ".radius"));
    }
    return spec;
  }
  fail("sidecar-invalid-parameter",
       "radiusLaw.type 只支持 \"two-radii\" / \"variable\"（收到 \"" + type + "\"）。");
  return spec;
}

void requireShapeCapacity(const Session& session) {
  if (static_cast<int>(session.shapes.size()) >= kMaxShapesPerSession) {
    fail("sidecar-limit-exceeded",
         "会话内形状数达到上限 " + std::to_string(kMaxShapesPerSession) + "；请新建会话。");
  }
}

void requireBodyCapacity(const Session& session) {
  if (static_cast<int>(session.bodies.size()) >= kMaxShapesPerSession) {
    fail("sidecar-limit-exceeded",
         "会话内 body 数达到上限 " + std::to_string(kMaxShapesPerSession) +
             "；请先 dispose 不再需要的 body。");
  }
}

TopoDS_Shape& requireBodyShape(Session& session, const std::string& bodyId) {
  const auto found = session.bodies.find(bodyId);
  if (found == session.bodies.end()) {
    fail("sidecar-shape-not-found",
         "body " + bodyId + " 不存在或已 dispose。");
  }
  return found->second;
}

/**
 * 解码 BRep 的 base64 文本，并在**解码前**先按编码长度判上限（P322）。
 *
 * base64 的 4→3 展开意味着先解码再判上限已经付过最多 3/4 编码长度的内存；
 * 这里用 `(len + 3) / 4 * 3` 的上界提前拒绝，解码后再复核一次真实长度（防止
 * 调用方/客户端估算分歧）。所有 BRep 入参共用同一口径（kMaxBrepEditBytes）。
 */
std::string decodeBrepBase64(const std::string& bytesBase64, const std::string& what) {
  const std::size_t encodedUpper = (bytesBase64.size() + 3U) / 4U * 3U;
  if (encodedUpper > kMaxBrepEditBytes) {
    fail("sidecar-limit-exceeded",
         what + " 的 base64 有 " + std::to_string(bytesBase64.size()) + " 字符（解码上界 " +
             std::to_string(encodedUpper) + " B），超过上限 " + std::to_string(kMaxBrepEditBytes) +
             " B；请在发送前先简化/分块形状。");
  }
  std::string text = base64Decode(bytesBase64);
  if (text.size() > kMaxBrepEditBytes) {
    fail("sidecar-limit-exceeded",
         what + " 解码后 " + std::to_string(text.size()) + " B 超过上限 " +
             std::to_string(kMaxBrepEditBytes) + " B；请在发送前先简化/分块形状。");
  }
  return text;
}

std::vector<double> requireSizeArray(const json& params) {
  if (!params.contains("size") || !params["size"].is_array()) {
    fail("sidecar-invalid-parameter", "缺少 size（数值数组，单位米）。");
  }
  const json& raw = params["size"];
  if (raw.empty()) {
    fail("sidecar-invalid-parameter", "size 不能为空。");
  }
  std::vector<double> values;
  values.reserve(raw.size());
  for (std::size_t index = 0; index < raw.size(); ++index) {
    values.push_back(requireNumber(raw[index], "size[" + std::to_string(index) + "]"));
  }
  return values;
}

}  // namespace

Sidecar::Sidecar() : startedAt_(std::chrono::steady_clock::now()) {}

json Sidecar::handshakeJson() const {
  const json capabilities = {
      {"status", true},
      {"tessellateBox", true},
      {"tessellateSphere", true},
      {"filletBox", true},
      {"createBsplineSurface", true},
      {"readSurfaceControlNet", true},
      {"setSurfacePole", true},
      {"rebuildFace", true},
      {"meshToBrep", true},
      // P269：任意 B-Rep 的选定边倒圆角（FilletEdge）。与 K2 的 `filletBox`
      // 是两件事：filletBox 只接受尺寸、对 12 条箱棱统一切；本项接受 BRep
      // 字节 + 边号/全选，是 polysurface 面级编辑要用的能力。
      {"filletBrepEdges", true},
      // P307：B-Rep 单张面的反修剪（Untrim 面）。与 K3 的 `rebuildFace`（控制网
      // 语义"从未修剪曲面重建面"）是两件事：本项接受 BRep 字节 + 面号，取该面
      // 底层 B 样条曲面按自然参数域重建并替换，结果返回完整新快照。
      {"untrimBrepFace", true},
      // P305：边混接（BlendEdge）与面混接（Surface Blend）。前者是
      // BRepFilletAPI_MakeFillet 的变半径/两端不同/G1·G2 能力；后者是
      // BRepOffsetAPI_MakeFilling 的两边界 G0/G1 过渡面。两项都是真实 OCCT
      // 调用，能力项缺失时客户端按 false 禁用，不会静默降级。
      {"blendBrepEdges", true},
      {"blendBrepSurfaces", true},
      // P274：2–4 条曲线的曲线网建面（NetworkSrf）。wasm 内核没有这条能力；
      // 只有 sidecar 声明 `networkSurface` 时，`surfaceNetwork` 才在能力表为 true。
      {"networkSurface", true},
      // P306：两张非有理 clamped B 样条面的边界匹配（MatchSrf）。只做可精确
      // 匹配的范围（沿边/跨边界同规格）；能力表 `surfaceMatch` 由它推导。
      {"matchSurface", true},
      // BREP/STL 不依赖 DataExchange：BRepTools 在 ModelingData、STL 由
      // BRepMesh 三角化直接写。STEP/IGES 属于 DataExchange，最小构建没编，
      // 这里明确报 false，不让调用方按参数错误排查。
      {"brepImport", true},
      // P362：3dm Brep 描述 → 精确 B-Rep（import-brep-json）。与 brepImport
      // （BRep 文本字节）不同：输入是曲面/trim 的 JSON，不需要调用方先有 BREP。
      {"importBrepJson", true},
      {"brepExport", true},
      {"stlExport", true},
      {"stepImport", false},
      {"igesImport", false},
      {"stepExport", false},
      {"igesExport", false},
      // K3：完整 SolidKernel 核心方法（body 构造/布尔/变换/网格/查询/IO/dispose）。
      {"bodyCreate", true},
      {"bodyBoolean", true},
      {"bodyTransform", true},
      {"bodyTessellate", true},
      {"bodyQuery", true},
      {"bodyDispose", true},
      // P322：单句柄回收。旧 sidecar 不报这两项时客户端只把 dispose 当可选
      // housekeeping（缺失不阻塞编辑），因此仍是加法能力项。
      {"disposeSurface", true},
      {"disposeShape", true},
      {"solidKernel", true},
  };
  const json limits = {
      {"maxSessions", kMaxSessions},
      {"maxShapesPerSession", kMaxShapesPerSession},
      {"maxLineChars", kMaxLineChars},
      {"maxTriangles", kMaxTriangles},
      // P322：STL 导出受单行 64 MiB（base64 4/3）约束，比网格化上限更小。
      {"maxStlExportTriangles", kMaxStlExportTriangles},
  };
  return {
      {"protocolVersion", 1},
      {"occtVersion", OCC_VERSION_COMPLETE},
      {"pid", static_cast<int>(::getpid())},
      {"build", std::string("C++17; compiler ") + __VERSION__},
      {"capabilities", capabilities},
      {"limits", limits},
  };
}

Session& Sidecar::requireSession(const json& params) {
  const std::string sessionId = requireString(params, "sessionId", "sessionId");
  const auto found = sessions_.find(sessionId);
  if (found == sessions_.end()) {
    fail("sidecar-session-not-found",
         "session " + sessionId + " 不存在（或已随进程重启失效）。");
  }
  return *found->second;
}

const Session& Sidecar::requireSession(const json& params) const {
  const std::string sessionId = requireString(params, "sessionId", "sessionId");
  const auto found = sessions_.find(sessionId);
  if (found == sessions_.end()) {
    fail("sidecar-session-not-found",
         "session " + sessionId + " 不存在（或已随进程重启失效）。");
  }
  return *found->second;
}

json Sidecar::createSession() {
  if (static_cast<int>(sessions_.size()) >= kMaxSessions) {
    fail("sidecar-limit-exceeded",
         "会话数达到上限 " + std::to_string(kMaxSessions) + "；请先 disposeSession。");
  }
  ++sessionSequence_;
  const std::string sessionId = "session-" + std::to_string(sessionSequence_);
  sessions_[sessionId] = std::make_unique<Session>();
  return {{"sessionId", sessionId}};
}

json Sidecar::disposeSession(const json& params) {
  const std::string sessionId = requireString(params, "sessionId", "sessionId");
  return {{"disposed", sessions_.erase(sessionId) > 0}};
}

json Sidecar::statusJson(const json& params) const {
  long long uptimeMs = std::chrono::duration_cast<std::chrono::milliseconds>(
                           std::chrono::steady_clock::now() - startedAt_)
                           .count();
  int sessionCount = 0;
  int shapeCount = 0;
  if (params.contains("sessionId")) {
    const Session& session = requireSession(params);
    sessionCount = 1;
    shapeCount = static_cast<int>(session.shapes.size());
  } else {
    sessionCount = static_cast<int>(sessions_.size());
    for (const auto& entry : sessions_) {
      shapeCount += static_cast<int>(entry.second->shapes.size());
    }
  }
  return {
      {"occtVersion", OCC_VERSION_COMPLETE},
      {"uptimeMs", static_cast<double>(uptimeMs)},
      {"sessions", sessionCount},
      {"shapes", shapeCount},
  };
}

json Sidecar::tessellateBox(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  const std::array<double, 3> size = requireSize(params);
  const std::array<double, 3> origin = optionalVec3(params, "origin", {0.0, 0.0, 0.0});
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  ShapeTessellation result =
      bio::occt::tessellateBox(size, origin, deflection, kMaxTriangles, shapeId);
  session.shapes[shapeId] = result.shape;
  return std::move(result.payload);
}

json Sidecar::tessellateSphere(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  if (!params.contains("radius")) {
    fail("sidecar-invalid-parameter", "缺少 radius（正数，单位米）。");
  }
  const double radius = requireNumber(params["radius"], "radius");
  if (radius <= 0) fail("sidecar-invalid-parameter", "radius 必须 > 0。");
  const std::array<double, 3> center = optionalVec3(params, "center", {0.0, 0.0, 0.0});
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  ShapeTessellation result =
      bio::occt::tessellateSphere(radius, center, deflection, kMaxTriangles, shapeId);
  session.shapes[shapeId] = result.shape;
  return std::move(result.payload);
}

json Sidecar::filletBox(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  const std::array<double, 3> size = requireSize(params);
  if (!params.contains("radius")) {
    fail("sidecar-invalid-parameter", "缺少 radius（正数，单位米）。");
  }
  const double radius = requireNumber(params["radius"], "radius");
  const std::array<double, 3> origin = optionalVec3(params, "origin", {0.0, 0.0, 0.0});
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  ShapeTessellation result =
      bio::occt::tessellateFilletBox(size, origin, radius, deflection, kMaxTriangles, shapeId);
  session.shapes[shapeId] = result.shape;
  return std::move(result.payload);
}

json Sidecar::createBsplineSurface(const json& params) {
  Session& session = requireSession(params);
  if (static_cast<int>(session.surfaces.size()) >= kMaxSurfacesPerSession) {
    fail("sidecar-limit-exceeded",
         "会话内曲面数达到上限 " + std::to_string(kMaxSurfacesPerSession) + "；请新建会话。");
  }
  if (!params.contains("poles") || !params["poles"].is_array()) {
    fail("sidecar-invalid-parameter", "缺少 poles（二维 Vec3 数组，poles[u][v]）。");
  }
  const json& poles = params["poles"];
  const int rows = static_cast<int>(poles.size());
  if (rows < 2 || !poles[0].is_array() || poles[0].empty()) {
    fail("sidecar-invalid-parameter", "poles 至少 2 行 × 2 列。");
  }
  const int cols = static_cast<int>(poles[0].size());
  const int degreeU = optionalInt(params, "degreeU", std::min(3, rows - 1));
  const int degreeV = optionalInt(params, "degreeV", std::min(3, cols - 1));

  const json* weights = nullptr;
  if (params.contains("weights") && !params["weights"].is_null()) {
    weights = &params["weights"];
  }
  const Handle(Geom_BSplineSurface) surface = makeBsplineSurface(poles, weights, degreeU, degreeV);
  ++session.surfaceSequence;
  const std::string surfaceId = "surface-" + std::to_string(session.surfaceSequence);
  session.surfaces[surfaceId] = surface;
  return {{"surfaceId", surfaceId}, {"controlNet", controlNetJson(surfaceId, surface)}};
}

json Sidecar::readSurfaceControlNet(const json& params) {
  const Session& session = requireSession(params);
  const std::string surfaceId = requireString(params, "surfaceId", "surfaceId");
  const auto found = session.surfaces.find(surfaceId);
  if (found == session.surfaces.end()) {
    fail("sidecar-shape-not-found", "曲面 " + surfaceId + " 不存在。");
  }
  return controlNetJson(surfaceId, found->second);
}

json Sidecar::setSurfacePole(const json& params) {
  Session& session = requireSession(params);
  const std::string surfaceId = requireString(params, "surfaceId", "surfaceId");
  const auto found = session.surfaces.find(surfaceId);
  if (found == session.surfaces.end()) {
    fail("sidecar-shape-not-found", "曲面 " + surfaceId + " 不存在。");
  }
  const int u = requireIndex(params, "u");
  const int v = requireIndex(params, "v");
  if (!params.contains("point")) {
    fail("sidecar-invalid-parameter", "缺少 point（3 个数值）。");
  }
  const std::array<double, 3> point = requireVec3(params["point"], "point");
  bio::occt::setSurfacePole(found->second, u, v, point);
  return controlNetJson(surfaceId, found->second);
}

json Sidecar::rebuildFace(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  const std::string surfaceId = requireString(params, "surfaceId", "surfaceId");
  const auto found = session.surfaces.find(surfaceId);
  if (found == session.surfaces.end()) {
    fail("sidecar-shape-not-found", "曲面 " + surfaceId + " 不存在。");
  }
  const double tolerance = optionalNumber(params, "tolerance", 1.0e-7);
  const TopoDS_Face face = bio::occt::makeFaceFromSurface(found->second, tolerance);
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  ++session.faceSequence;
  const std::string faceId = "face-" + std::to_string(session.faceSequence);
  ShapeTessellation result = bio::occt::tessellateFace(face, deflection, kMaxTriangles, faceId, faceId);
  session.shapes[faceId] = result.shape;
  return std::move(result.payload);
}

json Sidecar::meshToBrep(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  if (!params.contains("mesh")) {
    fail("sidecar-invalid-parameter", "缺少 mesh（{positions, indices}）。");
  }
  bool mergeCoplanar = true;
  if (params.contains("mergeCoplanar") && !params["mergeCoplanar"].is_null()) {
    if (!params["mergeCoplanar"].is_boolean()) {
      fail("sidecar-invalid-parameter", "mergeCoplanar 必须是布尔值。");
    }
    mergeCoplanar = params["mergeCoplanar"].get<bool>();
  }
  const double tolerance = optionalNumber(params, "tolerance", 1.0e-6);
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  // 先按输入三角形数做上限判定，避免 "先建 20 万个面再报错" 的整段内存峰值。
  if (params["mesh"].is_object() && params["mesh"].contains("indices") &&
      params["mesh"]["indices"].is_array()) {
    const std::size_t triangleCount = params["mesh"]["indices"].size() / 3;
    if (triangleCount > static_cast<std::size_t>(kMaxMeshToBrepTriangles)) {
      fail("sidecar-limit-exceeded",
           "输入三角形数 " + std::to_string(triangleCount) + " 超过 MeshToNURBS 上限 " +
               std::to_string(kMaxMeshToBrepTriangles) +
               "；请先抽稀/分块（逐三角建面会让 BRep 体积按三角数线性增长）。");
    }
  }
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  MeshBrepResult result = bio::occt::meshToBrep(params["mesh"], mergeCoplanar, tolerance,
                                                deflection, kMaxMeshToBrepTriangles, shapeId);
  session.shapes[shapeId] = result.shape;
  return std::move(result.payload);
}

json Sidecar::filletBrepEdges(const json& params) {
  Session& session = requireSession(params);
  const std::string bytesBase64 = requireString(params, "bytesBase64", "bytesBase64");
  const std::string text = decodeBrepBase64(bytesBase64, "边圆角 BRep");
  if (!params.contains("radius")) {
    fail("sidecar-invalid-parameter", "缺少 radius（正数，单位米）。");
  }
  const double radius = requireNumber(params["radius"], "radius");
  if (!(radius > 0)) {
    fail("sidecar-invalid-parameter", "radius 必须 > 0（单位米）。");
  }

  std::vector<int> edgeIndices;
  if (params.contains("edgeIndices") && !params["edgeIndices"].is_null()) {
    if (!params["edgeIndices"].is_array()) {
      fail("sidecar-invalid-parameter", "edgeIndices 必须是 0 基边号数组。");
    }
    for (std::size_t index = 0; index < params["edgeIndices"].size(); ++index) {
      const json& value = params["edgeIndices"][index];
      if (!value.is_number_integer()) {
        fail("sidecar-invalid-parameter",
             "edgeIndices[" + std::to_string(index) + "] 必须是整数（0 基）。");
      }
      const int edgeIndex = value.get<int>();
      if (edgeIndex < 0) {
        fail("sidecar-invalid-parameter",
             "edgeIndices[" + std::to_string(index) + "] 必须 >= 0（0 基）。");
      }
      edgeIndices.push_back(edgeIndex);
    }
  }
  bool selectAll = false;
  if (params.contains("selectAll") && !params["selectAll"].is_null()) {
    if (!params["selectAll"].is_boolean()) {
      fail("sidecar-invalid-parameter", "selectAll 必须是布尔值。");
    }
    selectAll = params["selectAll"].get<bool>();
  }
  const bool hasSelectors =
      params.contains("edgeSelectors") && !params["edgeSelectors"].is_null();
  const int selectionModes = (edgeIndices.empty() ? 0 : 1) + (hasSelectors ? 1 : 0) +
                             (selectAll ? 1 : 0);
  if (selectionModes != 1) {
    fail("sidecar-invalid-parameter",
         "edgeIndices（非空）、edgeSelectors（非空）、selectAll=true 必须恰好给一个。");
  }

  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  const TopoDS_Shape shape = importBrepText(text);
  // 几何选择器在本地形状上解析成唯一边号：文档拓扑可能按面重复导出边，
  // 直接拿文档边号在 sidecar 的唯一边表里会错位（P269）。
  if (hasSelectors) {
    edgeIndices = resolveEdgeSelectors(shape, params["edgeSelectors"]);
  }
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  // 不登记结果到 shapes：本方法返回完整 BRep 字节，结果由调用方持久化；
  // 登记一份只会白占会话形状配额（polysurface 编辑是"每次一个新快照"）。
  BrepFilletResult result = bio::occt::filletBrepEdges(shape, edgeIndices, selectAll, radius,
                                                       deflection, kMaxTriangles, shapeId);
  return std::move(result.payload);
}

/* ─────────────── 面级反修剪（P307：B-Rep 单面 Untrim） ─────────────── */

json Sidecar::untrimBrepFace(const json& params) {
  Session& session = requireSession(params);
  const std::string bytesBase64 = requireString(params, "bytesBase64", "bytesBase64");
  const std::string text = decodeBrepBase64(bytesBase64, "面级反修剪 BRep");
  const int faceId = requireIndex(params, "faceId");
  const double tolerance = optionalNumber(params, "tolerance", 1.0e-4);
  if (!(tolerance > 0) || tolerance > 1.0) {
    fail("sidecar-invalid-parameter", "tolerance 必须在 (0, 1] 米内（缝合容差）。");
  }
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);

  const TopoDS_Shape shape = importBrepText(text);
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  // 不登记结果到 shapes：本方法返回完整 BRep 字节，结果由调用方持久化；
  // 登记一份只会白占会话形状配额（与 filletBrepEdges 同口径）。
  UntrimFaceResult result = bio::occt::untrimBrepFace(shape, faceId, tolerance, deflection,
                                                      kMaxTriangles, shapeId);
  return std::move(result.payload);
}

/* ───────────── P305：边混接（BlendEdge）与面混接（Surface Blend） ───────────── */

json Sidecar::blendBrepEdges(const json& params) {
  Session& session = requireSession(params);
  const std::string bytesBase64 = requireString(params, "bytesBase64", "bytesBase64");
  const std::string text = decodeBrepBase64(bytesBase64, "边混接 BRep");
  const BlendRadiusSpec radii = parseBlendRadiusSpec(params);
  std::string continuity = "G1";
  if (params.contains("continuity") && !params["continuity"].is_null()) {
    continuity = requireString(params, "continuity", "continuity");
  }
  const double angularTolerance = optionalNumber(params, "angularTolerance", 0.01);
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  EdgeSelectionInput selection = parseEdgeSelectionInput(params, true);

  const TopoDS_Shape shape = importBrepText(text);
  // 几何选择器在本地形状上解析成唯一边号（与 P269 同口径）。
  if (selection.hasSelectors) {
    selection.edgeIndices = resolveEdgeSelectors(shape, selection.selectors);
  }
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  // 结果由调用方持久化，不登记到会话（避免白占形状配额）。
  BrepFilletResult result =
      bio::occt::blendBrepEdges(shape, selection.edgeIndices, selection.selectAll, radii, continuity,
                                angularTolerance, deflection, kMaxTriangles, shapeId);
  return std::move(result.payload);
}

json Sidecar::blendBrepSurfaces(const json& params) {
  Session& session = requireSession(params);
  const std::string bytesBase64 = requireString(params, "bytesBase64", "bytesBase64");
  const std::string text = decodeBrepBase64(bytesBase64, "面混接 BRep");
  std::string continuity = "G0";
  if (params.contains("continuity") && !params["continuity"].is_null()) {
    continuity = requireString(params, "continuity", "continuity");
  }
  std::string output = "shell";
  if (params.contains("output") && !params["output"].is_null()) {
    output = requireString(params, "output", "output");
  }
  const double tolerance = optionalNumber(params, "tolerance", 1.0e-4);
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  EdgeSelectionInput selection = parseEdgeSelectionInput(params, false);
  if (selection.edgeIndices.size() != 2 && !selection.hasSelectors) {
    fail("sidecar-invalid-parameter",
         "面混接需要恰好 2 条边界边（收到 " + std::to_string(selection.edgeIndices.size()) +
             " 条）。");
  }

  const TopoDS_Shape shape = importBrepText(text);
  if (selection.hasSelectors) {
    selection.edgeIndices = resolveEdgeSelectors(shape, selection.selectors);
  }
  if (selection.edgeIndices.size() != 2) {
    fail("sidecar-invalid-parameter",
         "面混接需要恰好 2 条**不同**的边界边（选择器解析后为 " +
             std::to_string(selection.edgeIndices.size()) + " 条）。");
  }
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  BrepFilletResult result = bio::occt::blendBrepSurfaces(
      shape, selection.edgeIndices, continuity, output, tolerance, deflection, kMaxTriangles,
      shapeId);
  return std::move(result.payload);
}

/* ─────────────────────── 曲线网建面（P274 NetworkSrf） ─────────────────────── */

json Sidecar::networkSurface(const json& params) {
  Session& session = requireSession(params);
  requireShapeCapacity(session);
  if (!params.contains("curves") || !params["curves"].is_array()) {
    fail("sidecar-invalid-parameter", "缺少 curves（2–4 条折线的数组，每条至少 2 个点）。");
  }
  const json& rawCurves = params["curves"];
  const int curveCount = static_cast<int>(rawCurves.size());
  if (curveCount < 2 || curveCount > 4) {
    fail("sidecar-invalid-parameter",
         "curves 必须是 2–4 条（收到 " + std::to_string(curveCount) + " 条）。");
  }
  std::vector<std::vector<std::array<double, 3>>> curves;
  curves.reserve(static_cast<std::size_t>(curveCount));
  for (int index = 0; index < curveCount; ++index) {
    const json& raw = rawCurves[static_cast<std::size_t>(index)];
    const std::string label = "curves[" + std::to_string(index) + "]";
    if (!raw.is_array() || raw.size() < 2) {
      fail("sidecar-invalid-parameter", label + " 至少需要 2 个点。");
    }
    if (static_cast<int>(raw.size()) > kMaxNetworkCurvePoints) {
      fail("sidecar-limit-exceeded",
           label + " 有 " + std::to_string(raw.size()) + " 个点，超过单条曲线上限 " +
               std::to_string(kMaxNetworkCurvePoints) + "；请先抽稀。");
    }
    std::vector<std::array<double, 3>> points;
    points.reserve(raw.size());
    for (std::size_t pointIndex = 0; pointIndex < raw.size(); ++pointIndex) {
      points.push_back(requireVec3(
          raw[pointIndex], label + "[" + std::to_string(pointIndex) + "]"));
    }
    curves.push_back(std::move(points));
  }

  bool hasGroups = false;
  int uCount = -1;
  if (params.contains("uCount") && !params["uCount"].is_null()) {
    if (!params["uCount"].is_number_integer()) {
      fail("sidecar-invalid-parameter", "uCount 必须是整数（U 方向曲线数）。");
    }
    hasGroups = true;
    uCount = params["uCount"].get<int>();
  }

  std::string mode;
  int uCurveCount = 2;
  int vCurveCount = 0;
  if (curveCount == 2) {
    if (hasGroups && uCount != 2) {
      fail("sidecar-invalid-parameter",
           "2 条曲线按两张截面放样（U=2 / V=0）；uCount 只能省略或为 2。");
    }
    mode = "loft-2";
    uCurveCount = 2;
    vCurveCount = 0;
  } else if (curveCount == 3) {
    if (hasGroups && (uCount < 1 || uCount > 2)) {
      fail("sidecar-invalid-parameter", "3 条曲线时 uCount 必须是 1 或 2。");
    }
    mode = "boundary-3";
    uCurveCount = hasGroups ? uCount : 2;
    vCurveCount = 3 - uCurveCount;
  } else {
    if (hasGroups && (uCount < 1 || uCount > 3)) {
      fail("sidecar-invalid-parameter", "4 条曲线时 uCount 必须是 1..3。");
    }
    uCurveCount = hasGroups ? uCount : 2;
    vCurveCount = 4 - uCurveCount;
    mode = hasGroups && uCount == 2 ? "network-2x2" : "boundary-4";
  }

  const double tolerance = optionalNumber(params, "tolerance", 1.0e-3);
  if (!std::isfinite(tolerance) || tolerance <= 0.0 || tolerance > 1.0) {
    fail("sidecar-invalid-parameter", "tolerance 必须在 (0, 1] 米内。");
  }
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);

  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  // 不登记结果到 shapes：本方法返回完整 BRep 字节，结果由调用方持久化；
  // 登记一份只会白占会话形状配额（与 filletBrepEdges 同口径）。
  NetworkSurfaceResult result = bio::occt::buildNetworkSurface(
      curves, mode, uCurveCount, vCurveCount, tolerance, deflection, kMaxTriangles, shapeId);
  return std::move(result.payload);
}

/* ─────────────────────── 曲面匹配（P306 MatchSrf） ─────────────────────── */

json Sidecar::matchSurface(const json& params) {
  Session& session = requireSession(params);
  if (!params.contains("source") || !params["source"].is_object()) {
    fail("sidecar-invalid-parameter",
         "缺少 source（待匹配曲面的控制网 {poles, degreeU, degreeV}）。");
  }
  if (!params.contains("target") || !params["target"].is_object()) {
    fail("sidecar-invalid-parameter",
         "缺少 target（目标曲面的控制网 {poles, degreeU, degreeV}）。");
  }
  const std::string sourceSide = requireString(params, "sourceSide", "sourceSide");
  const std::string targetSide = requireString(params, "targetSide", "targetSide");
  const std::string continuity = requireString(params, "continuity", "continuity");
  const int samples = optionalInt(params, "samples", 33);
  if (samples < 5 || samples > 201) {
    fail("sidecar-invalid-parameter", "samples 必须在 5..201（匹配边的实测采样数）。");
  }
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  ++session.shapeSequence;
  const std::string shapeId = "shape-" + std::to_string(session.shapeSequence);
  // 不登记结果到 shapes：本方法返回完整 BRep 快照，结果由调用方持久化
  // （与 filletBrepEdges / networkSurface 同口径）。
  MatchSurfaceResult result = bio::occt::matchSurface(params["source"], params["target"],
                                                      sourceSide, targetSide, continuity, samples,
                                                      deflection, kMaxTriangles, shapeId);
  return std::move(result.payload);
}

/* ─────────────────── K3：body（完整 SolidKernel 核心） ─────────────────── */

json Sidecar::createBody(const json& params) {
  Session& session = requireSession(params);
  requireBodyCapacity(session);
  const std::string kind = requireString(params, "kind", "kind");
  const std::vector<double> size = requireSizeArray(params);
  const std::array<double, 3> position = optionalVec3(params, "position", {0.0, 0.0, 0.0});
  const TopoDS_Shape shape = makePrimitive(kind, size, position);
  ++session.bodySequence;
  const std::string bodyId = "body-" + std::to_string(session.bodySequence);
  session.bodies[bodyId] = shape;
  return bodyInfoJson(bodyId, shape);
}

json Sidecar::booleanBody(const json& params) {
  Session& session = requireSession(params);
  requireBodyCapacity(session);
  const std::string op = requireString(params, "op", "op");
  const std::string a = requireString(params, "a", "a");
  const std::string b = requireString(params, "b", "b");
  if (a == b) {
    fail("sidecar-invalid-parameter", "布尔运算的两个 body 不能相同（a === b）。");
  }
  const TopoDS_Shape result = booleanShapes(op, requireBodyShape(session, a),
                                            requireBodyShape(session, b));
  ++session.bodySequence;
  const std::string bodyId = "body-" + std::to_string(session.bodySequence);
  session.bodies[bodyId] = result;
  return bodyInfoJson(bodyId, result);
}

json Sidecar::transformBody(const json& params) {
  Session& session = requireSession(params);
  const std::string bodyId = requireString(params, "bodyId", "bodyId");
  const TopoDS_Shape transformed = transformShape(requireBodyShape(session, bodyId), params);
  session.bodies[bodyId] = transformed;
  return bodyInfoJson(bodyId, transformed);
}

json Sidecar::tessellateBody(const json& params) {
  const Session& session = requireSession(params);
  const std::string bodyId = requireString(params, "bodyId", "bodyId");
  const auto found = session.bodies.find(bodyId);
  if (found == session.bodies.end()) {
    fail("sidecar-shape-not-found", "body " + bodyId + " 不存在或已 dispose。");
  }
  const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
  const double angle = optionalNumber(params, "angle", 0.5);
  return tessellateBodyJson(found->second, bodyId, deflection, angle, kMaxTriangles);
}

json Sidecar::queryBody(const json& params) {
  const Session& session = requireSession(params);
  const std::string bodyId = requireString(params, "bodyId", "bodyId");
  const auto found = session.bodies.find(bodyId);
  if (found == session.bodies.end()) {
    fail("sidecar-shape-not-found", "body " + bodyId + " 不存在或已 dispose。");
  }
  if (!params.contains("query")) {
    fail("sidecar-invalid-parameter", "缺少 query（{kind: mass|bbox|valid|ray}）。");
  }
  return queryBodyJson(found->second, params["query"]);
}

json Sidecar::disposeBody(const json& params) {
  Session& session = requireSession(params);
  const std::string bodyId = requireString(params, "bodyId", "bodyId");
  return {{"disposed", session.bodies.erase(bodyId) > 0}};
}

/*
 * P322：单句柄回收。
 *
 * 形状/曲面在 session 内各有 kMaxShapesPerSession / kMaxSurfacesPerSession
 * 上限；此前只有 disposeSession 能释放，长编辑会话（每次 rebuildFace 都新增
 * 一个 face-N shape）会在 256 次后永久拒绝，只能整会话丢弃。这里补上按句柄
 * 释放：不存在的句柄返回 false（幂等，与 disposeBody 同口径）。
 */
json Sidecar::disposeSurface(const json& params) {
  Session& session = requireSession(params);
  const std::string surfaceId = requireString(params, "surfaceId", "surfaceId");
  return {{"disposed", session.surfaces.erase(surfaceId) > 0}};
}

json Sidecar::disposeShape(const json& params) {
  Session& session = requireSession(params);
  const std::string shapeId = requireString(params, "shapeId", "shapeId");
  return {{"disposed", session.shapes.erase(shapeId) > 0}};
}

json Sidecar::importBody(const json& params) {
  Session& session = requireSession(params);
  requireBodyCapacity(session);
  const std::string format = requireString(params, "format", "format");
  if (format != "brep") {
    // STEP/IGES 需要 DataExchange 模块；最小构建没编它们。明确报"格式不支持"
    // 比让调用方以为文件坏了更可操作。
    fail("sidecar-unsupported-format",
         "该 sidecar 构建未编译 DataExchange，不支持 " + format +
             " 导入；只支持 brep（BRepTools 文本）。");
  }
  const std::string bytesBase64 = requireString(params, "bytesBase64", "bytesBase64");
  const std::string text = decodeBrepBase64(bytesBase64, "导入 BRep");
  const TopoDS_Shape shape = importBrepText(text);
  ++session.bodySequence;
  const std::string bodyId = "body-" + std::to_string(session.bodySequence);
  session.bodies[bodyId] = shape;
  return bodyInfoJson(bodyId, shape);
}

/**
 * P362：3dm Brep JSON → 精确 B-Rep。
 *
 * 不登记 session 句柄：结果是调用方要持久化的快照（与 filletBrepEdges 等
 * 面级编辑一致），登记一份只会让长会话内存随导入对象数线性增长。
 * `params` 既接受 `{spec, deflection?, angle?, shapeId?}`，也接受把 faces 直接
 * 放在顶层（`{faces:[...]}`）的简写。
 */
json Sidecar::importBrepJson(const json& params) {
  json spec;
  if (params.contains("spec")) {
    if (!params["spec"].is_object()) {
      fail("sidecar-invalid-parameter", "importBrepJson.spec 必须是对象。");
    }
    spec = params["spec"];
  } else {
    spec = params;
    // 把不属于 spec 的调用参数剔除，避免 faces 解析时被误认为几何字段。
    for (const char* key : {"deflection", "angle", "maxTriangles", "shapeId"}) {
      spec.erase(key);
    }
  }
  const double deflection = optionalNumber(params, "deflection", 0.5);
  const double angle = optionalNumber(params, "angle", 0.5);
  const int maxTriangles = optionalInt(params, "maxTriangles", kMaxTriangles);
  if (maxTriangles < 1 || maxTriangles > kMaxTriangles) {
    fail("sidecar-invalid-parameter",
         "importBrepJson.maxTriangles 必须在 1.." + std::to_string(kMaxTriangles) + "。");
  }
  const std::string shapeId =
      params.contains("shapeId") && params["shapeId"].is_string()
          ? params["shapeId"].get<std::string>()
          : std::string("brep-import");
  BrepImportResult result =
      bio::occt::importBrepJson(spec, deflection, angle, maxTriangles, shapeId);
  return std::move(result.payload);
}

json Sidecar::exportBody(const json& params) {
  Session& session = requireSession(params);
  const std::string bodyId = requireString(params, "bodyId", "bodyId");
  const std::string format = requireString(params, "format", "format");
  const TopoDS_Shape& shape = requireBodyShape(session, bodyId);
  std::string bytes;
  std::string extension;
  if (format == "brep") {
    bytes = exportBrepText(shape);
    extension = "brep";
  } else if (format == "stl") {
    const double deflection = optionalNumber(params, "deflection", kDefaultDeflection);
    const double angle = optionalNumber(params, "angle", 0.5);
    // 调用方可以要求**更低**的三角预算（例如 UI 想先把过大的导出挡在
    // 30 s/64 Mi 单行之前）；不能高于协议上限，否则会绕过单行预算。
    const int maxTriangles = optionalInt(params, "maxTriangles", kMaxStlExportTriangles);
    if (maxTriangles < 1 || maxTriangles > kMaxStlExportTriangles) {
      fail("sidecar-invalid-parameter",
           "exportBody.maxTriangles 必须在 1.." + std::to_string(kMaxStlExportTriangles) +
               "（协议单行上限）；收到 " + std::to_string(maxTriangles) + "。");
    }
    bytes = exportStlBinary(shape, deflection, angle, maxTriangles);
    extension = "stl";
  } else if (format == "step" || format == "iges") {
    fail("sidecar-unsupported-format",
         "该 sidecar 构建未编译 DataExchange，不支持 " + format +
             " 导出；只支持 brep / stl。");
  } else {
    fail("sidecar-invalid-parameter",
         "未知导出格式：" + format + "（可选 brep / stl；step / iges 本构建不支持）。");
  }
  return {
      {"bytesBase64", base64Encode(bytes)},
      {"byteLength", bytes.size()},
      {"filename", bodyId + "." + extension},
  };
}

json Sidecar::handle(const std::string& method, const json& params) {
  if (method == "handshake") {
    handshaked_ = true;
    return handshakeJson();
  }
  if (!handshaked_) {
    fail("sidecar-handshake-required", "必须先调用 handshake（客户端启动流程有 bug）。");
  }
  if (!params.is_object()) {
    fail("sidecar-invalid-parameter", "params 必须是 JSON 对象。");
  }
  if (method == "createSession") return createSession();
  if (method == "disposeSession") return disposeSession(params);
  if (method == "status") return statusJson(params);
  if (method == "tessellateBox") return tessellateBox(params);
  if (method == "tessellateSphere") return tessellateSphere(params);
  if (method == "filletBox") return filletBox(params);
  if (method == "createBsplineSurface") return createBsplineSurface(params);
  if (method == "readSurfaceControlNet") return readSurfaceControlNet(params);
  if (method == "setSurfacePole") return setSurfacePole(params);
  if (method == "rebuildFace") return rebuildFace(params);
  if (method == "meshToBrep") return meshToBrep(params);
  if (method == "filletBrepEdges") return filletBrepEdges(params);
  if (method == "untrimBrepFace") return untrimBrepFace(params);
  if (method == "blendBrepEdges") return blendBrepEdges(params);
  if (method == "blendBrepSurfaces") return blendBrepSurfaces(params);
  if (method == "networkSurface") return networkSurface(params);
  if (method == "matchSurface") return matchSurface(params);
  if (method == "createBody") return createBody(params);
  if (method == "booleanBody") return booleanBody(params);
  if (method == "transformBody") return transformBody(params);
  if (method == "tessellateBody") return tessellateBody(params);
  if (method == "queryBody") return queryBody(params);
  if (method == "disposeBody") return disposeBody(params);
  if (method == "disposeSurface") return disposeSurface(params);
  if (method == "disposeShape") return disposeShape(params);
  if (method == "importBody") return importBody(params);
  if (method == "importBrepJson" || method == "import-brep-json") {
    return importBrepJson(params);
  }
  if (method == "exportBody") return exportBody(params);
  fail("sidecar-invalid-parameter", "未知方法 " + method + "。");
}

/* ─────────────────────────── 协议主循环 ─────────────────────────── */

namespace {

/**
 * 有界行读取器（P322）。
 *
 * `std::getline` 在遇到换行前会把整行读进 `std::string`：客户端只要发一条
 * "没有换行的 100 GB"，进程就会在事后判 64 Mi 上限之前先被读爆。这里逐字节
 * 从 `std::cin` 取（`sync_with_stdio(false)` 之后底层 filebuf 自带缓冲），
 * 只在 `kMaxLineChars` 以内累积；超限后把剩余字节丢弃到行尾再报错，单行内存
 * 占用有硬上界。
 *
 * 不能用 `std::istream::read(buf, 64K)`：那是**阻塞**读满或 EOF，管道里不足
 * 64K 时握手会一直等下去（会表现为真机 handshake 超时）。
 */
class BoundedLineReader {
 public:
  enum class Result { Line, TooLong, End };

  explicit BoundedLineReader(std::istream& input) : input_(input) {}

  Result next(std::string& line) {
    line.clear();
    bool tooLong = false;
    bool consumed = false;
    int ch = 0;
    while ((ch = input_.get()) != std::char_traits<char>::eof()) {
      if (ch == '\n') return tooLong ? Result::TooLong : Result::Line;
      consumed = true;
      if (tooLong) continue;
      if (line.size() >= kMaxLineChars) {
        // 丢弃当前行余下字节；清空已读部分，内存回到常量级。
        tooLong = true;
        line.clear();
        line.shrink_to_fit();
        continue;
      }
      line.push_back(static_cast<char>(ch));
    }
    if (tooLong) return Result::TooLong;
    return consumed ? Result::Line : Result::End;
  }

 private:
  std::istream& input_;
};

void writeLine(const json& value) {
  std::cout << value.dump() << '\n' << std::flush;
}

void writeOk(int id, const json& result) {
  writeLine({{"id", id}, {"ok", true}, {"result", result}});
}

void writeError(int id, const std::string& code, const std::string& message) {
  writeLine({{"id", id}, {"ok", false}, {"error", {{"code", code}, {"message", message}}}});
}

std::string messageOf(const std::exception& error) {
  const std::string message = error.what();
  return message.empty() ? "sidecar 内部错误（无异常文本）" : message;
}

}  // namespace

int runSidecar() {
  std::ios::sync_with_stdio(false);
  std::cin.tie(nullptr);

  Sidecar sidecar;
  BoundedLineReader reader(std::cin);
  std::string line;
  while (true) {
    const BoundedLineReader::Result read = reader.next(line);
    if (read == BoundedLineReader::Result::End) break;
    if (read == BoundedLineReader::Result::TooLong) {
      writeError(0, "sidecar-limit-exceeded",
                 "请求行超过 " + std::to_string(kMaxLineChars) + " 字符上限。");
      continue;
    }
    if (!line.empty() && line.back() == '\r') line.pop_back();
    if (line.empty()) continue;

    json request;
    try {
      request = json::parse(line);
    } catch (const std::exception& error) {
      writeError(0, "sidecar-protocol-invalid",
                 std::string("请求不是合法 JSON：") + error.what());
      continue;
    }
    if (!request.is_object()) {
      writeError(0, "sidecar-protocol-invalid", "请求必须是 JSON 对象。");
      continue;
    }

    const int id = request.contains("id") && request["id"].is_number_integer()
                       ? request["id"].get<int>()
                       : 0;
    if (id <= 0) {
      writeError(0, "sidecar-protocol-invalid", "请求 id 必须是正整数。");
      continue;
    }
    if (!request.contains("method") || !request["method"].is_string()) {
      writeError(id, "sidecar-protocol-invalid", "请求 method 必须是字符串。");
      continue;
    }
    const std::string method = request["method"].get<std::string>();
    const json params =
        request.contains("params") && !request["params"].is_null() ? request["params"] : json::object();

    if (method == "shutdown") {
      writeOk(id, {{"ok", true}});
      return 0;
    }

    try {
      writeOk(id, sidecar.handle(method, params));
    } catch (const SidecarError& error) {
      writeError(id, error.code, error.message);
    } catch (const Standard_Failure& error) {
      writeError(id, "sidecar-operation-failed",
                 std::string("OCCT 异常：") + error.GetMessageString());
    } catch (const std::exception& error) {
      writeError(id, "sidecar-internal-error", messageOf(error));
    } catch (...) {
      writeError(id, "sidecar-internal-error", "sidecar 捕获到未知异常。");
    }
  }
  return 0;
}

}  // namespace bio::occt
