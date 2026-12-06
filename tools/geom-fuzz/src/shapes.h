// 随机数据集生成：曲线 / 曲面 / B-Rep。
//
// 每个条目同时产出：
//   1) 一个 ON_* 几何对象（写进 .3dm，供 3dm-sidecar 读成 NDJSON）；
//   2) 一段 geom-core 口径的几何 JSON（expected-metrics.json，供 geom-rs 直接
//      重建精确几何；NURBS 曲线/曲面的结点与权重都在这）；
//   3) 参考指标（长度/面积/体积）与（可算时）解析值。
//
// 为什么曲线/曲面要额外带几何 JSON：3dm-sidecar 的默认曲线输出会把 NURBS
// 降级成"控制点样条"（协议 1 里 `kind:"spline"` 不带结点/权重），无法还原
// 精确弧长；曲面对象则根本不在 sidecar 的默认输出里。B-Rep 走
// `--breps-topology` 能拿到精确 NURBS，所以 B-Rep 不需要额外几何 JSON。

#pragma once

#include <string>
#include <vector>

#include "model_io.h"
#include "rng.h"

namespace gf {

struct Dataset {
  std::vector<ModelObject> curve_objects;    // curves.3dm
  std::vector<ModelObject> surface_objects;  // surfaces.3dm（曲面 + 单面 B-Rep）
  std::vector<ModelObject> brep_objects;     // breps.3dm

  std::string curves_json;    // expected-metrics.json 的 "curves" 数组内容
  std::string surfaces_json;  // "surfaces" 数组内容
  std::string breps_json;     // "breps" 数组内容

  int curve_count = 0;
  int surface_count = 0;
  int trimmed_surface_count = 0;
  int brep_count = 0;
  int generation_failures = 0;

  // 解析值 vs 数值积分的自检（防止"参考本身算错"）。
  double curve_analytic_max_rel = 0.0;
  int curve_analytic_checked = 0;
  double surface_analytic_max_rel = 0.0;
  int surface_analytic_checked = 0;

  std::vector<std::string> warnings;
};

struct GenerateOptions {
  int curves = 240;
  int surfaces = 132;  // 108 未裁剪 + 24 裁剪
  int trimmed_surfaces = 24;
  int breps = 68;
};

/// 生成整个数据集；失败返回 false 并填 error（不产生半成品文件）。
bool GenerateDataset(Rng& rng, const GenerateOptions& options, Dataset& dataset,
                     std::string& error);

}  // namespace gf
