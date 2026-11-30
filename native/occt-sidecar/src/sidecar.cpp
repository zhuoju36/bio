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

void requireShapeCapacity(const Session& session) {
  if (static_cast<int>(session.shapes.size()) >= kMaxShapesPerSession) {
    fail("sidecar-limit-exceeded",
         "会话内形状数达到上限 " + std::to_string(kMaxShapesPerSession) + "；请新建会话。");
  }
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
      {"brepImport", false},
      // K2 只绑最小几何；完整 SolidKernel（曲线/曲面/布尔/IO）在 K3。
      {"solidKernel", false},
  };
  const json limits = {
      {"maxSessions", kMaxSessions},
      {"maxShapesPerSession", kMaxShapesPerSession},
      {"maxLineChars", kMaxLineChars},
      {"maxTriangles", kMaxTriangles},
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
  fail("sidecar-invalid-parameter", "未知方法 " + method + "。");
}

/* ─────────────────────────── 协议主循环 ─────────────────────────── */

namespace {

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
  std::string line;
  while (std::getline(std::cin, line)) {
    if (line.size() > kMaxLineChars) {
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
