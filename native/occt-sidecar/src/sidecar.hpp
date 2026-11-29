/**
 * sidecar 会话与协议分发（K2）。
 *
 * 句柄（session / surface / shape）留在进程内；JSON 只传几何结果。资源上限
 * 在进入 OCCT 之前检查，避免一个坏请求把 sidecar 内存吃满——它是"另一个
 * 进程"，但仍然和主进程共享机器。
 */

#pragma once

#include "geometry.hpp"

#include <chrono>
#include <map>
#include <memory>
#include <string>
#include <vector>

namespace bio::occt {

/** 资源上限（与握手 limits 一致；客户端据此给出可读错误）。 */
constexpr int kMaxSessions = 16;
constexpr int kMaxShapesPerSession = 256;
constexpr int kMaxSurfacesPerSession = 256;
constexpr int kMaxTriangles = 5'000'000;
constexpr std::size_t kMaxLineChars = 64U * 1024U * 1024U;

/** 一个会话里的句柄表；句柄 id 只在本次进程生命周期内有效。 */
struct Session {
  std::map<std::string, TopoDS_Shape> shapes;
  std::map<std::string, Handle(Geom_BSplineSurface)> surfaces;
  int shapeSequence = 0;
  int surfaceSequence = 0;
  int faceSequence = 0;
};

/** 协议分发器（一个进程一个实例；单线程调用）。 */
class Sidecar {
 public:
  Sidecar();

  /** 执行一个已解析的方法。错误通过 `SidecarError` 抛出。 */
  json handle(const std::string& method, const json& params);

 private:
  json handshakeJson() const;
  json statusJson(const json& params) const;
  json createSession();
  json disposeSession(const json& params);
  json tessellateBox(const json& params);
  json tessellateSphere(const json& params);
  json filletBox(const json& params);
  json createBsplineSurface(const json& params);
  json readSurfaceControlNet(const json& params);
  json setSurfacePole(const json& params);
  json rebuildFace(const json& params);

  Session& requireSession(const json& params);
  const Session& requireSession(const json& params) const;

  std::map<std::string, std::unique_ptr<Session>> sessions_;
  int sessionSequence_ = 0;
  bool handshaked_ = false;
  std::chrono::steady_clock::time_point startedAt_;
};

/** sidecar 主循环：读 stdin NDJSON、写 stdout NDJSON。返回进程退出码。 */
int runSidecar();

}  // namespace bio::occt
