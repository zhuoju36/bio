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

/**
 * STL 导出的三角形上限（P322：受**协议单行**约束，而不是 kMaxTriangles）。
 *
 * 二进制 STL 每个三角形固定 50 B（12 个 float + 2 B 属性），整份文件再经
 * base64 的 4/3 展开后放进一行 JSON：
 *
 *   84 + 50·N 字节  →  ceil((84+50·N)/3)·4 字符
 *
 * 900,000 三角 ≈ 45.0 MB / 60.0 M 字符，给 64 Mi 单行（约 67.1 M 字符）留下
 * 7 M 字符的 JSON 信封余量。kMaxTriangles（5M）留给网格化响应——它按顶点
 * 数组返回、不经过 50 B/三角的 STL 膨胀。超过本上限明确报
 * `sidecar-limit-exceeded`，不生成"肯定写不完一行"的 300+ MB base64。
 */
constexpr int kMaxStlExportTriangles = 900'000;

/**
 * MeshToNURBS 输入三角形上限（P262）。
 *
 * 逐三角建面时 BRep 文本随三角数近似线性增长（实测约 1.0 KB/三角 + 0.3 KB/边，
 * 见 `docs/p262-mesh-to-nurbs.md`）：8,000 三角约 8.5 MB 文本 / 13 s，20,000 三角
 * 约 21 MB / 41 s。上限取 10,000：单次调用能在客户端 30 s 超时内完成，且响应
 * 不会接近协议单行 64 M 字符。**不等于可落库上限**——P259 的 `brepBase64` 上限
 * 是 8 MB，不合并共面的网格大约 5,500 三角就到顶；大网格必须先合并共面/分块。
 */
constexpr int kMaxMeshToBrepTriangles = 10'000;

/**
 * 边圆角（P269）输入的 BRep 文本字节上限：16 MiB。
 *
 * 文档层 `polysurface.brepBase64` 解码后上限是 8 MiB；这里放宽一倍给
 * "导入一个已有 BRep 后直接圆角"的调用方，但仍低于协议单行 64 M 字符
 * （base64 后约 21 MiB 字符）。超过上限报 `sidecar-limit-exceeded`，不进 OCCT。
 */
constexpr std::size_t kMaxBrepEditBytes = 16U * 1024U * 1024U;

/** 一个会话里的句柄表；句柄 id 只在本次进程生命周期内有效。 */
struct Session {
  std::map<std::string, TopoDS_Shape> shapes;
  /** K3 body：与 shapes 分开命名空间（`body-N`），dispose 只释放这里。 */
  std::map<std::string, TopoDS_Shape> bodies;
  std::map<std::string, Handle(Geom_BSplineSurface)> surfaces;
  int shapeSequence = 0;
  int bodySequence = 0;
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
  json meshToBrep(const json& params);
  /** P269：任意 B-Rep 的选定边倒圆角（FilletEdge）。 */
  json filletBrepEdges(const json& params);
  /** P307：B-Rep 单张面的反修剪（Untrim 面，自然参数域重建）。 */
  json untrimBrepFace(const json& params);
  /** P305：任意 B-Rep 的选定边混接（BlendEdge：变半径/两端不同/G1·G2）。 */
  json blendBrepEdges(const json& params);
  /** P305：两条边界边之间的面混接（Surface Blend，G0/G1，输出面/壳）。 */
  json blendBrepSurfaces(const json& params);
  /** P274：2–4 条曲线的曲线网建面（NetworkSrf）。 */
  json networkSurface(const json& params);
  /** P306：两张非有理 B 样条面的边界匹配（MatchSrf，G0/G1/G2）。 */
  json matchSurface(const json& params);

  /* K3：完整 SolidKernel 核心方法（body 句柄与 shapes 分开）。 */
  json createBody(const json& params);
  json booleanBody(const json& params);
  json transformBody(const json& params);
  json tessellateBody(const json& params);
  json queryBody(const json& params);
  json disposeBody(const json& params);
  json importBody(const json& params);
  /** P362：3dm Brep 描述 → 精确 B-Rep 快照（importBrepJson / import-brep-json）。 */
  json importBrepJson(const json& params);
  json exportBody(const json& params);
  /** P322：释放单个曲面/形状句柄，避免长编辑会话只能靠 disposeSession 回收。 */
  json disposeSurface(const json& params);
  json disposeShape(const json& params);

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
