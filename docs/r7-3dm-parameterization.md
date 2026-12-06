# R7：3dm 参数化补齐（bio 文档契约 + 导入导出）

> 关联：[geom-rs R7 报告](../../geom-rs/docs/r7-parameterization.md)（该仓库与 bio 同级）。
> 范围：`bio-geo` 文档契约（v6 加法）、`bio-3dm-native` 导入、`bio-3dm`（wasm）导入/导出。
> 约束：不 commit/push；不改 mesh/求解算法；不能保域时显式 warning/skip，不伪造。

## 1. 文档契约（v6 加法）

新增可选字段 `parameterization?: GeoParameterization`，可挂在**任意曲线 shape** 与
**任意曲面对象**上：

```ts
interface GeoParameterization {
  domain?: readonly [number, number]   // 曲线 t 域 / 曲面 u 域
  domainV?: readonly [number, number]  // 曲面 v 域（曲线禁用）
  periodic?: boolean                   // 曲面 u 周期
  periodicV?: boolean                  // 曲面 v 周期
  seam?: number                        // u 接缝；periodic=true 时有效
  seamV?: number                       // v 接缝；periodicV=true 时有效
}
```

规则（`validateArchDocument`，错误码 `geo-parameterization-invalid`）：

- `domain`/`domainV` 必须是**有限且 to > from** 的区间；
- `periodic`/`periodicV` 必须是布尔；
- `seam`/`seamV` 必须是有限数，且对应方向 `periodic=true`；给了域时还要求落在域内；
- 曲线只接受 `domain`；出现 `domainV/periodicV/seamV` 直接报错（曲面专用）。

序列化：字段按原样 `JSON.stringify` 落盘；**缺省不落键**（旧文档/普通导入字节不变）。
`cloneArchDocument` 深拷贝 domain 数组，避免撤销快照/块复制共享可变数组。

## 2. 导入

### 2.1 `bio-3dm-native`（C++/Python sidecar NDJSON）

sidecar 曲线行新增可选 `sourceDomain`（`kind:line/polyline/arc/circle/ellipse/spline`
都可能有；值是该曲线在 3dm 里的 NURBS/类型源参数域）。

- `line` / `polyline`：当 `sourceDomain` 与“3dm 自然域”不同才写
  `parameterization.domain`。自然域口径：line `[0,1]`；polyline `[0, 段数]`
  （闭合多一段）。相同则不落键；
- `arc` / `circle` / `ellipse`：**不写** `parameterization`——三点弧的 bio 角度
  参考轴与 OpenNURBS 弧平面可能差一个旋转偏移，直接抄 `sourceDomain` 会得到
  “域值的含义与文档角度不一致”的假域。整圆 `[0,2π]` 与 bio 自然域一致，本来就无需
  记录；这条限制在文档里显式写明（不猜、不硬转）；
- `spline` → `nurbs-curve`：参数化由文档 knots 表达，不再重复存
  `parameterization`（避免两套真值）；
- 曲线来自 Brep（`brep` 行）仍走 `bio-geo` 的中性 Brep，不进本文档曲线形状。

### 2.2 `bio-3dm`（wasm 直读 3dm）

`importNurbsCurve` 读到 rhino3dm 的曲线参数域后：

- line / polyline / circle / ellipse 的源域与类型自然域比较，不同时写入
  `parameterization`（line/polyline 已覆盖）；
- 圆弧（`tryGetArc` / `ArcCurve`）同样跳过：文档角度参考轴由 `planeBasis` 归一，
  与 3dm 弧平面的 xaxis 可能不同，抄域会错位；
- 无法精确表示的周期 NURBS 继续走既有采样兜底 + warning。

## 3. 导出（`bio-3dm` wasm）

文档记录了 `parameterization.domain` 时：

1. 先算该曲线**在 3dm 里**的自然域（line `[0,1]`、polyline `[0,段数]`、arc/ellipse
   角度、nurbs 结点域；polycurve 无单一域）；
2. 与自然域相同 → 保持原类型化导出路径（与 R2/R3 字节一致）；
3. 不同 → `curveShapeToNurbs` 精确转 NURBS，结点仿射到目标域后写
   `NurbsCurve`，并 warning“类型降级、几何不变、域已保留”；几何精确（线/折线/
   圆弧/椭圆都是精确有理表示）；
4. 无法换域（polycurve、周期曲线、退化结点）→ 按类型自然域写出并 warning
   “域信息丢失”，绝不静默。

`bio-3dm-native` 的导出仍委托 `bio-3dm` 的 wasm 导出写非 Brep 曲线，因此上述规则
对 native 路径同样生效。

## 4. 回归测试

```bash
./node_modules/.bin/tsc -b
./node_modules/.bin/tsc --noEmit -p packages/bio-geo/tsconfig.test.json
./node_modules/.bin/tsc --noEmit -p packages/bio-3dm/tsconfig.test.json
./node_modules/.bin/tsc --noEmit -p packages/bio-3dm-native/tsconfig.test.json

node --test packages/bio-geo/src/parameterization.test.ts       # 3 pass
node --test packages/bio-geo/src/*.test.ts                      # 147 pass
node --test packages/bio-3dm/src/io.test.ts                     # 27 pass（含 R7 3 项）
node --test packages/bio-3dm-native/src/import.test.ts          # 15 pass（含 R7 1 项）
```

R7 用例如下：

- `bio-geo/parameterization.test.ts`：缺省不落键、给出时保留；非法域/曲线误用曲面
  字段/seam 越界都报 `geo-parameterization-invalid`；
- `bio-3dm/io.test.ts`：line 源域 = 自然域不降级；line 源域 `[2,5]` → 精确 NURBS
  写域、重导入仍识别为 line 且 `parameterization.domain=[2,5]`；开放 polyline 源域
  `[0,2]` 保留；
- `bio-3dm-native/import.test.ts`：`sourceDomain [2,5]` → `parameterization.domain`；
  自然域相同则不落键。

## 5. 限制（如实）

1. **圆弧/椭圆的域**不从 3dm 复制（角度参考轴可能差一个旋转），因此“圆弧的 3dm
   源参数域”在文档层不单独记录；几何与类型仍精确。
2. **曲面 `parameterization`** 目前只做契约/校验/序列化与克隆；wasm 导出对
   planar/extrude/revolve 等参数曲面仍按文档曲面参数（引用曲线 + 生成参数）重建，
   不按 `parameterization` 重参数化曲面。3dm 域保持由 geom-rs 中性 B-rep 层负责
   （见 geom-rs R7 报告 §4）。
3. **闭合 Polyline**：非自然域的换域需要周期结点窗口换算，本轮未做；导出给 warning。
4. **`bio-3dm-native` 集成测试既有失败**：`native.integration.test.ts` 的
   “小 3dm 与 Python 后端逐值对拍”在本机环境（rhino3dm 版本差异）中 wasm 把
   Arc/圆读成 `nurbs-curve`、native/Python 读成 `arc`；用 **HEAD 版
   `packages/bio-3dm/src/import.ts`** 复跑仍然失败，确认与 R7 改动无关，是既有
   环境差异。R7 新增用例全部通过；该失败未被 R7 引入或掩盖。
5. 未重测 206 MiB 真实 3dm 的体积/RSS（本轮只跑单测与 sidecar 夹具）。
