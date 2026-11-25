# 点线模式内力图填充三角带（P56 / feat-force-fill）

> 截图是**真实浏览器**（Playwright + 本机 Playwright 缓存里的 Chromium）打开
> 本 worktree 的 `examples/bio-demo-web`（端口 5193）逐条操作截下来的。
> 脚本 [`p56-acceptance.mjs`](p56-acceptance.mjs)，断言日志
> [`p56-verify-log.txt`](p56-verify-log.txt)，控制台错误
> [`p56-console-errors.txt`](p56-console-errors.txt)（本次 **0** 条）。

## 验收对象

1. **两种显示模式都填充**：点线模式不再只画曲线，全部构件的旗面三角带压成
   **一个** `Mesh`（非索引、顶点色、1 个 draw call），不再按构件建 Group；
2. **不遮住线框与选中高亮**：新材质 `palette.wireFlag` 半透明 0.45、
   `depthWrite:false`、`side:DoubleSide`、`transparent:true`、
   `polygonOffset(1,1)`，`renderOrder 5` 低于曲线批次（999/1000）；
3. **几何纯函数** `geometry.js#forceFlagQuads(flag)`：非索引，每个四边形摊成
   6 个顶点，每构件 `6×(n−1)`；颜色逐点沿用 `internalForceFlag` 的顶点点色
   （基线淡、偏移端饱和）；`zero` 仍返回退化四边形，不跳过；
4. **批次复用** `result-reuse.js` 增加第三个对象 `mesh`（`createMesh` 工厂 +
   `fillPositions/fillColors` 通道，只写 position/color，无 index）；
5. **视口接线** `viewport.js` 点线分支同时收 `flag.curve` 与
   `forceFlagQuads(flag)`，HUD 两种模式统一为「正/负两色填充带」；「原始模型
   （none）」清空填充带；
6. **附加需求**：删除变形云图 HUD 长说明（色标与数据异常提示保留）。

实体模式路径未改：仍是每构件一个 Group（Mesh + Line），材质 `palette.flag`
的 0.72 透明度与颜色保持原样。

## 实测流程（5193）

门式刚架（4 构件 / 5 结点）→ 求解 → 结果页「弯矩 M_z」（显示模式默认点线）：

| 操作 | 实测 |
|---|---|
| 弯矩 M_z（点线） | HUD「弯矩 M_z：4 根构件（受拉侧，正/负两色填充带，最大偏移 0.72 m）」；旗面填充可见 |
| 双击梁 | 相机缩放到选中（HUD「已选 1 个构件」）；构件轴线与青色选中结点压在填充带之上 |
| 切实体 + 缩放到全部 | 门架实体截面 + 0.72 透明填充，与改造前路径一致（`buildForceFlag` / `palette.flag` 未改） |
| 切「变形」 | 右侧色标仍在（1.074 / 0.537 / 0.000 mm）；HUD **没有**「变形云图：5 个结点按 \|u\| 着色…」长说明 |
| 切「原始模型」 | 色标 `display:none`，结果说明为空，填充带无残留 |
| 选中梁 #2 → Delete | 删除确认框仍弹出（「删除构件 #2（B1），会一并删除 1 处引用」），取消后未删除 |

## 截图

| 文件 | 内容 |
|---|---|
| `p56-01-wire-force-filled.png` | 点线模式弯矩 M_z：正/负两色填充带可见 |
| `p56-02-zoom-wire-visible.png` | 放大到选中梁：构件轴线、青色选中结点与填充带的层叠关系 |
| `p56-03-solid-unchanged.png` | 实体模式弯矩 M_z：外观与改造前一致（实体路径未改） |
| `p56-04-no-deformation-note.png` | 变形视图：无 HUD 长说明，右侧色标仍在 |
| `p56-05-bench-medium.png` | `bench.html?preset=medium`（2250 构件）性能页 |
| `p56-06-none-cleared.png` | 点线模式下切「原始模型」：填充带/曲线无残留 |

## 性能（bench.html?preset=medium，2250 构件）

`bench.html` 是**不装配产品外壳**的独立基准页，本身没有内力视图。验收脚本在
该页上重新导入**产品同一份** `geometry.js` / `result-reuse.js` / `wire.js` /
`scene.js`（含真实 `palette.wireFlag`），用 2250 根构件 × 11 桩号的合成端力
采样复跑「切换内力视图」的完整路径：逐构件重算 flag → 收曲线（旧）
/ 追加 `forceFlagQuads` 填充（新）→ 写回可复用批次 → 渲染一帧（含 GPU 上传）。

前后**交替**测量（同一时段各 30 次，避免宿主机 loadavg 漂移全算进差值）：

| 指标 | 改造前（只收曲线） | 改造后（曲线 + 填充） |
|---|---|---|
| CPU 侧每次切换（30 次中位） | **124.50 ms** | **163.70 ms** |
| CPU 侧范围 | 40.90–255.70 ms | 64.80–577.20 ms |
| CPU 侧最小值（最空载样本） | 40.90 ms | 64.80 ms |
| 含一帧渲染（30 次中位） | 125.00 ms | 167.90 ms |
| draw calls（填充可见 / 隐藏） | — | **5 / 4（+1）** |
| 填充带顶点 | — | 2250 × 6×(11−1) = **135 000** |
| position/color 缓冲 | — | 各 405 000 float ≈ **1.62 MB** |

环境：16 核，测量时 loadavg **25.04**（其它代理并行），渲染器 **SwiftShader**
（软件光栅）。CPU 侧中位差约 **39 ms**（最空载样本差约 24 ms），来源是 13.5 万
顶点的逐点展开、3.24 MB 属性写入与 JS 分配；渲染只占约 2–4 ms。该数值只用于
同机前后比对，不代表真实 GPU。填充缓冲只在结果视图/工况变化时 `apply` 一次，
**旋转 / 帧循环不重复上传**。

实测还发现：three 对「透明 + DoubleSide」默认拆成两次 draw call，所以材质加了
`forceSinglePass:true` 后 draw calls 才是 4→5（未加时是 4→6）。

10 万构件量级：`6×(n−1)×构件数 = 6×10×100 000 = 6 000 000` 顶点，position/
color 各约 72 MB。`forceFlagQuads` 与批次本身不逐构件建对象，但这个上传量已
超出「切一次视图传一次」的舒适区；真要开 10 万构件填充，应先做桩号抽稀/LOD
（不在本任务范围，已写在函数注释里）。

## 颜色 / 透明度最终取值

| 项 | 值 |
|---|---|
| 正号暖色 | `FLAG_POSITIVE_COLOR = [0.96, 0.55, 0.32]`（线性 RGB） |
| 负号冷色 | `FLAG_NEGATIVE_COLOR = [0.30, 0.76, 1.0]`（线性 RGB） |
| 基线顶点 | 同色 ×0.45（压在轴上，区分填充边与构件轴） |
| 点线填充材质 | `opacity 0.45`、`transparent`、`depthWrite:false`、`DoubleSide`、`polygonOffset(1,1)`、`forceSinglePass:true` |
| 实体旗面材质 | `opacity 0.72`（未改） |

`forceSinglePass:true` 是实测补的：three 对「透明 + DoubleSide」默认拆成
背面/正面两次 draw call，不加它填充带会变成 **+2** 而不是 +1（2250 构件基准
第一次跑出 4→6）。加上后实测 4→5。

## 验证命令

```text
./node_modules/.bin/tsc -b                                  → exit 0
node --test packages/bio-plugin-struct/client/*.test.js     → 398 pass / 0 fail
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js → 618 pass / 0 fail
node scripts/i18n-coverage.mjs                              → 59.1%（1520 / 2571）
node docs/ui-mockups/real/p56-acceptance.mjs                → 26/26 断言通过，控制台 0 错误
```

新增测试：`geometry.test.js` 的 `forceFlagQuads`（n=2/3/5、正负两色、zero
退化相对误差 1e-12、畸形输入）1 条；`result-reuse.test.js` 的填充带复用/空帧
隐藏 1 条。删除变形 HUD 长说明时只删了断言该长文案的内容，色标标题/刻度/颜色
用例与断言一条未动。

## 遗留项

1. 实体验收截图是**改造后**的同一路径截图，没有从基线 commit 再起一份服务
   做像素级 A/B；实体分支的源码（`buildForceFlag`、`palette.flag`）本次 diff
   为零，测试与截图用于确认外观没有变化。
2. 历史验收脚本 `p53-acceptance.mjs` 里仍断言变形视图 HUD 有「变形」长说明；
   该行为已按用户要求删除，若重跑 p53 脚本会失败。历史验收文档是当时快照，
   没有随本次改动回填。
3. 10 万构件填充需要 LOD/桩号抽稀；本次只保证 2250 构件量级的切换与 1 个
   draw call。
4. 基准页在 SwiftShader + 高 loadavg 下抖动大（范围 55–318 ms），绝对值仅供
   同机前后比对；拿到真实 GPU 后应复测。
