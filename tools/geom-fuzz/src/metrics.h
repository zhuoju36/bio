// 参考指标（长度/面积/体积）的独立数值积分。
//
// 重要背景：**开源 OpenNURBS 公共 API 不提供 `ON_Curve::Length()`、
// `ON_Surface::Area()`、`ON_Brep::Area()/Volume()` 或 `ON_MassProperties`**——
// 这些属于 Rhino 的商业内核。`opennurbs` 头文件与静态库里只有几何求值
// （`EvPoint`/`Ev1Der`/`GetNurbForm` 等）和拓扑（`IsValid`/`IsSolid`）。
//
// 因此本文件的参考值口径是：
//   - 用 OpenNURBS 构造/求值几何（这是"用 OpenNURBS 生成"的部分）；
//   - 指标由本工具独立做自适应 Gauss-Legendre 积分（弧长/面积/散度定理体积），
//     与 geom-rs 的实现是两套独立代码，不共享算法；
//   - 对解析可算的形体（直线/圆/矩形/长方体/棱柱/旋转壳）另给解析值，并在
//     生成日志里核对"数值参考 vs 解析值"，防止参考本身出错。
//
// 误差控制：每段用 8 点 Gauss 与"两个半段 8 点 Gauss"比较，差超过容差就二分。

#pragma once

#include <string>

#include "opennurbs.h"

namespace gf {

/// 积分结果（value + 是否触到递归深度上限）。
struct Integral {
  double value = 0.0;
  bool depth_limited = false;
};

/// 曲线弧长（按 SpanVector 切分后逐段自适应积分 |C'(t)|）。
Integral CurveLength(const ON_Curve& curve, double absolute_tolerance);

/// 曲面在参数矩形上的面积 ∬|S_u × S_v| du dv。
Integral SurfaceArea(const ON_Surface& surface, const ON_Interval& u_range,
                     const ON_Interval& v_range, double absolute_tolerance);

/// 平面闭合曲线围成的面积（Green 公式，假设曲线在 z=const 平面；取绝对值）。
Integral ClosedPlanarCurveArea(const ON_Curve& curve, double absolute_tolerance);

/// 所有面都按**整张曲面参数域**积分得到的面积和。
///
/// 只对"面本身就是整张曲面"的 B-Rep（如 ON_BrepQuadSphere 的 6 张无裁剪
/// 有理二次曲面片）成立；有裁剪的 B-Rep 不能用它，调用方要自己保证。
Integral UntrimmedFaceAreaSum(const ON_Brep& brep, double absolute_tolerance);

/// 星形闭合实体的体积（散度定理，逐面采样后按"外法向背离参考点"定号）。
///
/// 仅用于无裁剪面的星形实体（四边形球）；有裁剪面/空腔的实体走解析参考值。
Integral StarShapedBrepVolume(const ON_Brep& brep, double absolute_tolerance);

}  // namespace gf
