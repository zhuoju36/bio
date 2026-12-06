# geom-fuzz：OpenNURBS 随机几何指标对拍数据生成器

用 **OpenNURBS** 生成固定随机种子的曲线/曲面/B-Rep，独立计算长度/面积/体积，
写出 3dm + `expected-metrics.json`，并用现有 `3dm-sidecar` 抽 NDJSON，交给
`geom-rs` 的自研内核（`geom_nurbs` / `geom_ops`）对拍。

> 约束：本工具**只读** geom-rs 的指标 API，不修改
> `geom-core/geom-nurbs/geom-ops/geom-adv` 的几何算法。数据由固定种子重放，
> 不入库；`out/` 与 `build/` 在 `.gitignore` 里。

## 1. 参考指标的口径（重要）

**开源 OpenNURBS 的公共 API 不提供 `ON_Curve::Length()`、`ON_Surface::Area()`、
`ON_Brep::Area()/Volume()` 或 `ON_MassProperties`**——这些质量属性属于 Rhino
商业内核。`opennurbs` 头文件与静态库里只有几何求值（`EvPoint`/`Ev1Der`/
`GetNurbForm`）与拓扑（`IsValid`/`IsSolid`）。

因此本工具的口径是：

1. 用 OpenNURBS **构造/求值**几何（曲线/曲面/B-Rep 都是真的 OpenNURBS 对象）；
2. 参考指标由本工具**独立**计算：
   - 曲线弧长：按 `SpanVector` 切分 + 自适应 8 点 Gauss 积分 `|C'(t)|`；
   - 曲面面积：自适应 8×8 Gauss 积分 `∬|S_u×S_v|`；
   - B-Rep 面积/体积：解析公式（长方体/棱柱/旋转壳/NURBS 棱柱）或散度定理
     数值积分（四边形球）；
3. 能解析算的形体另存 `lengthAnalytic` / `areaAnalytic` / `volumeAnalytic`，
   生成时自检"数值参考 vs 解析值"（本轮最大相对差：曲线 6.2e-16、
   曲面 7.9e-16），防止参考本身算错。

报告不把"独立积分"说成"调用 `ON_Brep::Volume()`"。

## 2. 生成规则

固定种子默认 `20261206`；所有尺寸从同一个确定性 RNG（`std::mt19937_64`）流
按固定顺序取，重放逐字节一致。

| 类别 | 数量 | 类型 | 说明 |
|---|---:|---|---|
| 曲线 | 240 | line ×40 / polyline ×40 / arc ×40 / circle ×40 / ellipse ×40 / nurbs ×40 | 随机平面/半径/角度、开/闭、有理/非有理；椭圆与随机 NURBS 以精确 NURBS 形式写出 |
| 曲面（未裁剪） | 108 | plane ×27 / extrusion ×27 / revolution ×27 / nurbs ×27 | 平面矩形、直线轮廓拉伸、母线整周旋转、随机有理/非有理张量积 NURBS |
| 曲面（裁剪） | 24 | 矩形+圆孔 ×8 / 矩形+矩形孔 ×8 / 旋转圆管侧面 ×8 | 单面 B-Rep，经 `3dm-sidecar --breps-topology` 读回 |
| B-Rep | 68 | box ×14 / prism ×14 / washer ×14 / nurbs-prism ×13 / quad-sphere ×13 | 长方体、正 n 边形（3–8 边）拉伸棱柱、矩形截面整周旋转壳（垫圈）、NURBS 闭合轮廓拉伸、6 片有理二次曲面四边形球 |

- 尺寸范围：曲线/曲面多为 `0.3–12 m`，B-Rep 边长为 `0.5–10 m`；
- `prism` / `nurbs-prism` 用 `ON_Extrusion` + `BrepForm(cap=true)`；垫圈用
  `ON_BrepRevSurface`；四边形球用 `ON_BrepQuadSphere`；
- 所有 B-Rep 在写出前把 `ON_UNSET_VALUE` 容差补成 `1e-9` 并记录
  `valid/closed/solid`（closed = 每条 edge 恰好被 2 条 trim 使用）；
- 3dm 单位固定为米，模型绝对容差 `1e-9`；对象 UUID 是确定性的
  `b10f0000-0000-4000-8000-<12 位十六进制序号>`，`expected-metrics.json` 的
  `id` 与 sidecar NDJSON 的 `id` 对得上。

## 3. 输出

```
out/
  curves.3dm / surfaces.3dm / breps.3dm   OpenNURBS 模型
  expected-metrics.json                   每条记录：id/类型/尺寸参数/几何/参考指标/valid
  curves.ndjson                           3dm-sidecar 默认输出（曲线）
  surfaces.ndjson                         3dm-sidecar --breps-topology（裁剪单面 B-Rep）
  breps.ndjson                            3dm-sidecar --breps-topology（B-Rep）
  *.sidecar.log                           sidecar stderr（warnings）
  report.json                             geom-rs 对拍结果（由对拍器写）
```

`expected-metrics.json` 每条记录带 `params`（随机尺寸参数，如半径/长宽高/边数）、`kind`、`id` 与参考指标；
曲线/未裁剪曲面还内嵌 **geom-core 口径的精确几何**
（NURBS 的完整结点向量、控制点、权重），因为 sidecar 默认曲线输出会把 NURBS
降级成只带控制点的 `kind:"spline"`，无法还原精确弧长。B-Rep 与裁剪曲面则
复用 sidecar `--breps-topology` 的精确 NURBS 拓扑。

## 4. 构建与复现

```sh
# 构建（复用 3dm-sidecar 的 OpenNURBS 源码；没有时会 FetchContent 拉固定 tag）
tools/geom-fuzz/build.sh

# 一键：生成 → sidecar 抽 NDJSON → geom-rs 对拍 → 写报告
tools/geom-fuzz/run.sh
# 产物：tools/geom-fuzz/out/report.json
#       geom-rs/docs/openurbs-validation.md
```

也可分开跑：

```sh
tools/geom-fuzz/build/geom-fuzz --out /tmp/fuzz-out --seed 20261206
3dm-sidecar /tmp/fuzz-out/curves.3dm > /tmp/fuzz-out/curves.ndjson
3dm-sidecar /tmp/fuzz-out/surfaces.3dm --breps-topology > /tmp/fuzz-out/surfaces.ndjson
3dm-sidecar /tmp/fuzz-out/breps.3dm --breps-topology > /tmp/fuzz-out/breps.ndjson
cd ../geom-rs
cargo run --release -p opennurbs-validate -- \
  --data /tmp/fuzz-out --report /tmp/fuzz-out/report.json \
  --doc docs/openurbs-validation.md
```

## 5. 本轮结果（seed 20261206）

详见 `geom-rs/docs/openurbs-validation.md` 与 `out/report.json`。

| 指标 | 通过 | 最大相对误差 |
|---|---:|---:|
| 曲线弧长（240） | 240/240 | 1.9e-14 |
| 未裁剪曲面面积（108） | 108/108 | 2.4e-11 |
| 裁剪曲面面积（24） | 24/24 | 1.3e-15 |
| B-Rep 面积（68） | 55/68 | 1.2e-3 |
| B-Rep 体积（68） | 41/68 | 3.3e-1 |

失败项均不是"数据问题"，而是真实的内核缺口：

1. **`prism` / `nurbs-prism` 体积恒为参考值的 2/3**（27 项）：底面在 ON_Brep
   里是 `m_bRev=true`（sidecar `orientation:"reversed"`），而
   `geom_ops::solid_volume` 的 `face_orientation_sign` 只按 UV 环方向定号，
   没有合并 `Face.reversed`，两块端盖的贡献相互抵消。诊断实验中对该符号再
   取反后体积 68/68 通过（最大 1.4e-10）。
2. **`quad-sphere` 面积偏大 1.206e-3**（13 项）：`geom_ops::face_area` 对
   非平面曲面用固定 7 点 Dunavant 的 UV 三角形求积、无自适应，高曲率有理
   二次曲面误差在 1e-3 量级；`nurbs-prism` 的 7.7e-5 同源。

## 6. 已知限制

- 开源 OpenNURBS 没有质量属性 API，参考值是"OpenNURBS 求值 + 独立积分"，
  不是 Rhino 的 `ON_MassProperties`；
- 3dm 里没有写裁剪曲面的独立 `ON_Surface` 对象：裁剪曲面统一落成"单面
  B-Rep"，这样 sidecar `--breps-topology` 才能给出精确 trim；
- `ON_BrepQuadSphere` 的 6 个面是高曲率有理二次曲面，本轮用它暴露了
  geom-rs 曲面积分精度问题；
- 数据集不入库（3dm/NDJSON/expected JSON 约 3.5 MB），靠固定种子 + `run.sh`
  复现。
