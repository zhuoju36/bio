/**
 * 最小几何操作的 C++ 接口（K2）。
 *
 * 与协议/会话解耦：这里只接 OCCT，输入是已校验/半校验的参数，输出是
 * 协议 JSON。会话分配 id、资源上限、错误码映射都在 `sidecar.cpp`。
 */

#pragma once

#include <nlohmann/json.hpp>

#include <array>
#include <string>
#include <vector>

#include <Geom_BSplineSurface.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>

namespace bio::occt {

using json = nlohmann::json;

/** 默认弦高（米）：SI 单位下取 1 cm，视觉/面积都够用。 */
constexpr double kDefaultDeflection = 0.01;

/** 曲线网单条曲线点数上限（P274）：插值是稠密求解，5000 点已远超建筑边界。 */
constexpr int kMaxNetworkCurvePoints = 5000;

/** 网格化结果：形状句柄留在会话里，payload 返回给客户端。 */
struct ShapeTessellation {
  TopoDS_Shape shape;
  json payload;
};

/** 长方体网格化（含精确面积/体积/包围盒）。 */
ShapeTessellation tessellateBox(const std::array<double, 3>& size,
                   const std::array<double, 3>& origin,
                   double deflection,
                   int maxTriangles,
                   const std::string& shapeId);

/** 球体网格化（含精确面积/体积/包围盒）。 */
ShapeTessellation tessellateSphere(double radius,
                      const std::array<double, 3>& center,
                      double deflection,
                      int maxTriangles,
                      const std::string& shapeId);

/** 长方体 12 条棱统一倒圆角后网格化。 */
ShapeTessellation tessellateFilletBox(const std::array<double, 3>& size,
                         const std::array<double, 3>& origin,
                         double radius,
                         double deflection,
                         int maxTriangles,
                         const std::string& shapeId);

/**
 * 任意 B-Rep 的**选定边**倒圆角（P269，FilletEdge）。
 *
 * `edgeIndices` 是 0 基边号，顺序与 `TopExp::MapShapes(TopAbs_EDGE)` 一致
 * （`topology.edges` 同口径）；`selectAllEdges=true` 时改为全部唯一边。两者
 * 只能给一个。真正调用 `BRepFilletAPI_MakeFillet`（与 `tessellateFilletBox`
 * 同一条 OCCT 能力，只是边由调用方指定、结果按完整快照返回）。
 *
 * 不支持的方向**明确报错**，不做近似：
 *  - 开放边界边（相邻面 != 2）与接缝/非流形边（唯一相邻面 != 2）拒绝；
 *  - 变半径、混接（BlendEdge）、同一次调用里多个不同半径都不在本方法范围；
 *  - 半径过大 / 相邻圆角在角点相互吞并时由 OCCT 判定失败，返回带失败轮廓
 *    与失败顶点数的可操作错误，不返回半成品。
 */
struct BrepFilletResult {
  TopoDS_Shape shape;
  json payload;
};

BrepFilletResult filletBrepEdges(const TopoDS_Shape& shape,
                                 const std::vector<int>& edgeIndices,
                                 bool selectAllEdges,
                                 double radius,
                                 double deflection,
                                 int maxTriangles,
                                 const std::string& shapeId);

/**
 * `import-brep-json`（P362）：把 3dm sidecar 抽出的 Brep 描述重建为 OCCT 形状。
 *
 * 输入 `spec` 是 `{ faces: [{surface, orientation, tolerance?, loops:[...] }],
 * unitScale? }`（协议见 docs/native-occt-sidecar.md）。只接受能精确表达的
 * 曲面（plane/cylinder/cone/sphere/torus/revolution/extrusion/bspline）；
 * 逐面失败记 warnings 并继续，全部失败才抛 `sidecar-import-failed`。
 *
 * 输出 payload 可直接落成文档 `polysurface`：`brepBase64` + `topology`
 * （逐面面积/三角数、逐边折线/相邻面）+ `mesh` + `area`/`bounds`/`valid`。
 */
struct BrepImportResult {
  TopoDS_Shape shape;
  json payload;
};

BrepImportResult importBrepJson(const json& spec,
                                double deflection,
                                double angle,
                                int maxTriangles,
                                const std::string& shapeId);

/**
 * 面级反修剪（P307，Untrim 单张面）：把 B-Rep 的第 `faceId` 张面换成它底层
 * B 样条曲面的**自然参数域**面（`BRep_Tool::Surface` →
 * `BRepBuilderAPI_MakeFace` → `BRepTools_ReShape` 单面替换 → 尽量 `Sewing`）。
 *
 * 明确拒绝（不伪造"已恢复"）：
 *  - 面号越界；
 *  - 底层曲面不是 `Geom_BSplineSurface`（解析面自然域无界，无法按自然域重建）；
 *  - 原面已经是自然参数域（空操作）；
 *  - 重建面/结果未通过 `BRepCheck_Analyzer`。
 *
 * 自然域超出原修剪边界时，无法缝合的边会成为自由边（`closed=false`），这是
 * 反修剪的几何事实；结果仍如实返回，由调用方决定是否接受。其它面保持原
 * TShape 不变（面序不变，逐面颜色不会串）。
 */
struct UntrimFaceResult {
  TopoDS_Shape shape;
  json payload;
};

UntrimFaceResult untrimBrepFace(const TopoDS_Shape& shape,
                                int faceId,
                                double sewTolerance,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId);

/**
 * BlendEdge（P305）的半径规律：常量 / 两端不同 / 沿边多点变半径。
 *
 * 三条规律都映射到 `BRepFilletAPI_MakeFillet` 的真实重载，不做近似：
 *  - Constant → `Add(radius, edge)`；
 *  - TwoRadii → `Add(R1, R2, edge)`（线性变化，只对有两个不同端点的边有效）；
 *  - Variable → `Add(TColgp_Array1OfPnt2d{ (t, radius) … }, edge)`（t∈[0,1]，
 *    首尾必须是 0/1；OCCT 用这些点插值半径规律）。
 */
struct BlendRadiusSpec {
  enum class Kind { Constant, TwoRadii, Variable };
  Kind kind = Kind::Constant;
  double radius = 0.0;
  double startRadius = 0.0;
  double endRadius = 0.0;
  /** (t, radius)，仅 Variable 使用；t 严格递增且在 [0,1]。 */
  std::vector<std::pair<double, double>> points;
};

/**
 * 边混接（BlendEdge，P305）。
 *
 * 与 `filletBrepEdges` 的区别不是"换一个名字"：本方法把
 * `BRepFilletAPI_MakeFillet` 的 `SetContinuity`、两端不同半径、沿边变半径
 * 三条真实能力接出来。`continuity` 是 `"G1"` / `"G2"`：
 *  - `G1` → `SetContinuity(GeomAbs_C1, angularTolerance)`；
 *  - `G2` → `SetContinuity(GeomAbs_C2, angularTolerance)`；
 *  - 其它（C0/G3/CN）**明确拒绝**：圆角横截面本身只保证与支撑面相切，
 *    OCCT 的 C2 指 fillet 曲面**内部**连续，不承诺到支撑面的曲率连续。
 *
 * 失败（闭合边给两端半径、半径过大、相邻圆角吞并、结果无效）一律可操作
 * 错误原文，不返回半成品。
 */
BrepFilletResult blendBrepEdges(const TopoDS_Shape& shape,
                                const std::vector<int>& edgeIndices,
                                bool selectAllEdges,
                                const BlendRadiusSpec& radii,
                                const std::string& continuity,
                                double angularTolerance,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId);

/**
 * 面混接（Surface Blend，P305）：两条边界边之间的 G0/G1 过渡面。
 *
 * 真正调用 `BRepOffsetAPI_MakeFilling`：每条边作为一条边界约束，G1 时把
 * 该边唯一相邻面的相切约束一起加进去；两条边不连通的部分由 OCCT 自动补
 * 自由边界。`output`：
 *  - `"face"` → 只返回混接面（compound/face）；
 *  - `"shell"` → 把混接面与输入形状缝合成一个壳/实体（默认）。
 *
 * `G1` 只接受**开放边界边**（相邻面恰好 1 张）：相邻面 2 张时"切到哪张面"
 * 没有唯一解，明确拒绝，不静默挑一张；`G2` 明确拒绝（MakeFilling 虽然能加
 * G2 约束，但本批没有对任意边界验证过误差，不承诺）。
 */
BrepFilletResult blendBrepSurfaces(const TopoDS_Shape& shape,
                                   const std::vector<int>& edgeIndices,
                                   const std::string& continuity,
                                   const std::string& output,
                                   double tolerance,
                                   double deflection,
                                   int maxTriangles,
                                   const std::string& shapeId);

/**
 * 把**几何边选择器**解析成 0 基边号（P269）。
 *
 * 文档里的 `topology.edges` 可能按"逐面导出"重复（一条几何边出现两次，
 * wasm 快照常见），而 sidecar 的 `TopExp::MapShapes` 是唯一边。直接用文档
 * 边号会错位，所以客户端可以改传选择器：
 *
 * ```json
 * [{ "points": [[x0,y0,z0], [x1,y1,z1], ...], "tolerance": 0.002 }]
 * ```
 *
 * `points` 至少 2 个世界坐标点（首/尾），建议再带一个中点；sidecar 用
 * 首/尾/中点与本地每条边比较（首尾可反向），匹配**恰好一条**才接受。
 * 无匹配/歧义/重复都会明确失败，不静默挑一条。重复选择同一条几何边会
 * 去重（文档的重复拓扑边指向同一几何边是正常情况）。
 */
std::vector<int> resolveEdgeSelectors(const TopoDS_Shape& shape, const json& selectors);

/** 由极点/权值构造 clamped B 样条曲面（节点由本函数生成）。 */
Handle(Geom_BSplineSurface) makeBsplineSurface(const json& poles,
                                               const json* weights,
                                               int degreeU,
                                               int degreeV);

/** 曲面 → 控制网 JSON（`readSurfaceControlNet` / `setSurfacePole` 的返回）。 */
json controlNetJson(const std::string& surfaceId,
                    const Handle(Geom_BSplineSurface)& surface);

/** 改一个极点（0 基 u/v）；越界由 OCCT 抛异常，上层映射为参数错误。 */
void setSurfacePole(const Handle(Geom_BSplineSurface)& surface,
                    int u,
                    int v,
                    const std::array<double, 3>& point);

/** 从未修剪曲面建面（自然参数范围）。 */
TopoDS_Face makeFaceFromSurface(const Handle(Geom_BSplineSurface)& surface,
                                double tolerance);

/** 面网格化结果（`rebuildFace`）。 */
ShapeTessellation tessellateFace(const TopoDS_Face& face,
                    double deflection,
                    int maxTriangles,
                    const std::string& shapeId,
                    const std::string& faceId);

/**
 * 三角网格 → 多面 B-Rep（MeshToNURBS 的最小路径）。
 *
 * 每个三角形建一张平面 face（`BRepBuilderAPI_MakePolygon` +
 * `BRepBuilderAPI_MakeFace`），再按容差 `BRepBuilderAPI_Sewing` 缝成一张
 * shell；`mergeCoplanar=true` 时用 `ShapeUpgrade_UnifySameDomain` 把同一
 * 平面上的相邻三角形并成一张面。闭合 shell 提升为 Solid（可算体积）。
 *
 * 结果包含 OCCT BREP 字节（base64）、面/边/顶点计数、逐面面积、边折线、
 * 显示网格与 `valid`（`BRepCheck_Analyzer`）。写出的字节在返回前会用
 * `BRepTools::Read` 读回并比对，保证调用方拿到的快照可被 OCCT 重新打开。
 */
struct MeshBrepResult {
  TopoDS_Shape shape;
  json payload;
};

MeshBrepResult meshToBrep(const json& mesh,
                          bool mergeCoplanar,
                          double tolerance,
                          double deflection,
                          int maxTriangles,
                          const std::string& shapeId);

/* ─────────────────────── body（K3 完整 SolidKernel 核心） ─────────────────────── */

/**
 * 基本体构造：`box` / `cylinder` / `cone` / `sphere`。
 *
 * `size` 的含义与 `SolidKernel` 契约一致（见 `packages/bio-solid/src/types.ts`
 * 的 `CreateBodySpec`）：箱 `[dx,dy,dz]`、柱 `[r,h]`、锥 `[r1,r2,h]`、球 `[r]`。
 * `position` 是建体后的平移（契约把它定义成"建完再移动"，不是构造原点）。
 */
TopoDS_Shape makePrimitive(const std::string& kind,
                           const std::vector<double>& size,
                           const std::array<double, 3>& position);

/** 质量属性 JSON：精确 volume/area/centroid/bounds，`withInertia` 时附 3×3。 */
json massJson(const TopoDS_Shape& shape, bool withInertia);

/** body 建/布尔/变换的返回：`{bodyId, mass, faceCount}`。 */
json bodyInfoJson(const std::string& bodyId, const TopoDS_Shape& shape);

/** 布尔运算：`union` / `cut` / `common`；空结果明确失败（不返回空 body）。 */
TopoDS_Shape booleanShapes(const std::string& op,
                           const TopoDS_Shape& a,
                           const TopoDS_Shape& b);

/**
 * 变换：缩放 → 旋转 → 平移（契约固定顺序）。
 *
 * `spec` 是协议参数对象，读取 `translate` / `rotate{axis,angle,center?}` /
 * `scale`；至少给一项，否则报参数错误。
 */
TopoDS_Shape transformShape(const TopoDS_Shape& shape, const json& spec);

/** body 网格化：显示网格 + 边折线 + 精确面积/包围盒。 */
json tessellateBodyJson(const TopoDS_Shape& shape,
                        const std::string& bodyId,
                        double deflection,
                        double angle,
                        int maxTriangles);

/** body 查询：`mass`（可带惯性）/`bbox`/`valid`/`ray`。 */
json queryBodyJson(const TopoDS_Shape& shape, const json& query);

/** BREP 文本导入（`BRepTools::Read`，不依赖 DataExchange 模块）。 */
TopoDS_Shape importBrepText(const std::string& text);

/** BREP 文本导出（VERSION_1：与 wasm 侧的旧 OCCT 可互读）。 */
std::string exportBrepText(const TopoDS_Shape& shape);

/* ─────────────────────── 曲线网建面（P274 NetworkSrf） ─────────────────────── */

/**
 * 曲线网建面结果：一张未修剪的 B 样条面 + 完整快照（BRep 字节/面积/valid/网格）。
 *
 * 与 `filletBrepEdges` 一样不登记到会话：结果由调用方持久化，登记一份只会
 * 白占形状配额。
 */
struct NetworkSurfaceResult {
  TopoDS_Shape shape;
  json payload;
};

/**
 * 由 2–4 条曲线建一张 B 样条面（Rhino `NetworkSrf` 的最小语义）。
 *
 * 算法按曲线数/分组选择，**不伪造**：
 *  - 2 条（`mode=loft-2`）：`GeomFill_NSections` 两张截面 → 规则曲面（2 条截面
 *    的放样）；调用方负责给出不扭转的方向；
 *  - 3 条（`mode=boundary-3`）：`GeomFill_ConstrainedFilling` 三条边界 → 三角填充面；
 *  - 4 条（`mode=boundary-4` / `network-2x2`）：`GeomFill_ConstrainedFilling` 四条
 *    边界 → Coons 填充面。2×2 曲线网（两条 U + 两条 V）的四条边界正是这张 Coons
 *    面，和 `boundary-4` 是同一条 OCCT 路径；`mode` 只记录输入分组。
 *
 * 3/4 条边界必须是**单闭环**：每个端点恰好与另一条曲线的一个端点相接（距离
 * 不超过 `tolerance`），否则返回可操作错误（不返回近似面）。2 条截面不做闭环
 * 要求，但每条曲线自身必须开放（首尾不重合）。
 *
 * `uCount`/`vCount` 只用于结果中的分组统计，不改变几何算法。
 */
NetworkSurfaceResult buildNetworkSurface(
    const std::vector<std::vector<std::array<double, 3>>>& curves,
    const std::string& mode,
    int uCount,
    int vCount,
    double tolerance,
    double deflection,
    int maxTriangles,
    const std::string& shapeId);

/**
 * 二进制 STL 导出。
 *
 * 不用 `StlAPI_Writer`：那属于 DataExchange，最小构建没有编。直接从
 * `BRepMesh` 的三角化写 80 B 头 + uint32 三角形数 + 每三角 50 B。
 */
std::string exportStlBinary(const TopoDS_Shape& shape,
                            double deflection,
                            double angle,
                            int maxTriangles);

/* ─────────────────────── 曲面匹配（P306 MatchSrf） ─────────────────────── */

/**
 * 曲面匹配结果：匹配后的曲面 + 完整快照。
 *
 * 匹配**只改控制网极点**（文档级 NURBS 曲面可直接用它的一条 update 写回），
 * 不重建节点/次数，因此结果曲面与源曲面同规格。
 */
struct MatchSurfaceResult {
  TopoDS_Shape shape;
  json payload;
};

/**
 * 把 `sourceSide` 这条边界与 `targetSide` 这条边界做 G0/G1/G2 匹配。
 *
 * 两侧都是**非有理** clamped B 样条曲面（控制网 + 双次数，与
 * `createBsplineSurface` 同口径）；`side` 取 `u0`/`u1`/`v0`/`v1`，即四张
 * 自然边界等参曲线之一。
 *
 * ## 为什么能"精确"而不是拟合
 *
 * 沿边方向的极点数组本身就是那条边界等参曲线的控制点：两侧沿边次数与极点
 * 数相同时，clamped 均匀节点向量逐项相同，**直接复制目标边界整行极点**就让
 * 源边界曲线与目标边界曲线逐点重合（G0 精确，残差只来自浮点）。
 *
 * - G1：再复制目标"跨边界方向的第二行"极点，源曲面的跨边界一阶导数与目标
 *   的完全相同 ⇒ 切平面逐点一致；
 * - G2：再复制第三行，二阶导数一致 ⇒ 法曲率一致。
 *
 * 后两项要求跨边界方向的次数与极点数也相同（否则导数函数不在同一空间里，
 * 无法精确复制）。达不到时**明确拒绝**，不做最小二乘近似——那会是"看起来
 * 匹配、实际有缝"的假结果。
 *
 * 沿边方向反向时按端点距离自动选同向/反向映射（复制第二/三行时使用同一
 * 映射），并把选择写进结果的 `orientation`。
 *
 * 结果里带**实测**偏差（`deviation`）：匹配边界到目标曲面的最大投影距离
 * （`GeomAPI_ProjectPointOnSurf`）、法向夹角（`GeomLProp_SLProps`）、主曲率
 * 差；超过内部容差即报 `sidecar-operation-failed`，不返回"匹配了但有缝"的面。
 */
MatchSurfaceResult matchSurface(const json& sourceNet,
                                const json& targetNet,
                                const std::string& sourceSide,
                                const std::string& targetSide,
                                const std::string& continuity,
                                int samples,
                                double deflection,
                                int maxTriangles,
                                const std::string& shapeId);

}  // namespace bio::occt
