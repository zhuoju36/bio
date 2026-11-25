# 截面对话框：默认尺寸预填 + 形状图形预览（P55 / feat-section-preview）

> 这些截图是**真实浏览器**（Playwright + 本机缓存里的 Chromium）打开
> `examples/bio-demo-web`（端口 **5194**，本 worktree `feat-section-preview` 代码）
> 后逐条点击截下来的，不是手绘或拼贴。脚本是
> [`p55-acceptance.mjs`](p55-acceptance.mjs)，实测输出在
> [`p55-verify-log.txt`](p55-verify-log.txt)（断言 **37 条全过**，控制台 **0 错误**）。

## 改了什么

### A. 切换形状后自动填好默认尺寸

旧行为：`reshapeDraftParams` 只保留同名参数的旧值，其余填**空串**——切到
H 型钢后 6 个输入框全空，用户得自己猜 tw/tf/bb/tb。

现在：

1. `SectionParamSpec` 增加可选 `defaultValue`（米），语义是**界面预填建议**：
   - 不是规格表默认值，写进文档的仍是用户确认过的值；
   - **不参与** `compute()` 的缺省逻辑（`required:false` 的派生默认仍由形状
     公式算，例如 `h` 的 `bb` 缺省 = `b`、`tb` 缺省 = `tf`）；
   - `polygon`（轮廓必须用户给）与 `composite`（分区必须用户给）不填。
2. 十个单材料形状的必填参数都给了工程常用量级（H 的 bb/tb 也给了，且与
   `compute()` 派生默认一致：清空后结果不变）：

   | 形状 | 预填（m） |
   |---|---|
   | `rect` | b=0.30，h=0.60 |
   | `circle` | d=0.30 |
   | `ring` | d=0.30，t=0.010 |
   | `h` | h=0.30，b=0.30，tw=0.010，tf=0.015，bb=0.30，tb=0.015 |
   | `box` | b=0.30，h=0.30，t=0.010 |
   | `tee` | bf=0.20，tf=0.015，h=0.30，tw=0.010 |
   | `channel` | h=0.30，b=0.10，tw=0.010，tf=0.015 |
   | `angle` | a=0.10，b=0.10，t=0.010 |
   | `zed` | h=0.30，b=0.10，tw=0.008，tf=0.012 |

3. `blankSectionDraft` 用 `defaultValue` 预填字符串；`reshapeDraftParams`
   **保留同名参数的非空用户值**，空/缺失才回填 `defaultValue`。
4. 校验语义**没有放宽**：预填只是输入框初值；用户改成 0 / 负数仍红框、仍禁用
   提交，服务端校验照旧。

### B. 形状图形预览（SVG）

新增纯模块
[`section-outline.js`](../../../packages/bio-plugin-struct-workbench/client/section-outline.js)：

- 坐标与 `section-shapes.ts` 文件头一致：`x` 沿 b、`y` 沿 h、右手系、米、
  **形心在原点**；空腔返回外轮廓 + 内轮廓（调用方 `fill-rule="evenodd"`）；
- 覆盖 `rect/circle/ring/h/box/tee/channel/angle/zed/polygon`，`composite` 读
  `SectionDef.parts`；参数非法/缺必填/空腔退化返回 `null`，**不抛异常**；
- 圆/圆管用 **64 边形**近似（注释与验收都写明这是预览近似，不是精确几何）。

对话框在参数行下方加预览面板：主题中性色填充 + 描边、evenodd 空腔、
`b`/`h`（或 `d`）细线标注（单位 **mm**，数值复用 `units.js` 的 `formatNumber`）、
形心轴 `u`/`v` 虚线；随输入实时刷新（复用现有 `refresh()` → `renderPreview()`
同一条路径，没有第二套订阅）；参数不全显示 i18n 占位「参数不全，暂不预览」。

## 轮廓面积 vs `registry.compute(params).A`

参数用上表的 `defaultValue`；面积用 shoelace 外轮廓**减空腔**。要求相对误差
< 0.5%，实测：

| 形状 | 轮廓面积（m²） | compute().A（m²） | 相对误差 |
|---|---|---|---|
| rect | 1.800000e-1 | 1.800000e-1 | **0.0000%** |
| circle | 7.057234e-2 | 7.068583e-2 | **0.1606%** |
| ring | 9.095991e-3 | 9.110619e-3 | **0.1606%** |
| h | 1.170000e-2 | 1.170000e-2 | **0.0000%** |
| box | 1.160000e-2 | 1.160000e-2 | **0.0000%** |
| tee | 5.850000e-3 | 5.850000e-3 | **0.0000%** |
| channel | 5.700000e-3 | 5.700000e-3 | **0.0000%** |
| angle | 1.900000e-3 | 1.900000e-3 | **0.0000%** |
| zed | 4.608000e-3 | 4.608000e-3 | **0.0000%** |

圆/圆管的 0.1606% 全部来自 64 边形近似；直线边形状与 `compute()` 逐位一致。
包围盒宽高断言 < 1e-9（`h` 用 `max(b,bb)`；`zed` 用 `2b−tw`，因为 b 是自腹板
外表面量起的翼缘宽）；ring/box 各 2 条 contour、每条 ≥3 点；形心到原点 < 1e-9。

## 截图（p55-01 … p55-04）

| 文件 | 场景 | 断言 |
|---|---|---|
| [`p55-01-rect-defaults.png`](p55-01-rect-defaults.png) | 新建矩形 | b=0.3、h=0.6 已预填；SVG 轮廓；`b = 300 mm`、`h = 600 mm`；u/v 轴 |
| [`p55-02-h-defaults.png`](p55-02-h-defaults.png) | 矩形→实心圆→H 型钢 | h/b=0.3、tw=0.01、tf=0.015、bb=0.3、tb=0.015；轮廓；`b = 300 mm`、`h = 300 mm` |
| [`p55-03-ring.png`](p55-03-ring.png) | H→圆管 | d=0.3、t=0.01；外轮廓 + 内轮廓（path 里 2 个 `Z`）；`d = 300 mm` 标宽与高 |
| [`p55-04-incomplete.png`](p55-04-incomplete.png) | 清空圆管 d | 显示「参数不全，暂不预览」，SVG 消失；填回 d 后恢复 |

> 为什么 H 截图要经过"实心圆"再切：矩形→H 时 `h` 是同名参数，按"保留用户
> 已填值"会保留矩形的 0.6（正确行为）。验收想展示 H **自己的**默认值，所以先切
> 到只有 `d` 的实心圆（H 的 h/b 在草稿里不存在），再切 H，全部走 `defaultValue`。

## 实测命令与数字

```bash
# 全仓构建
./node_modules/.bin/tsc -b                                  # exit 0

# 客户端套件（基线 618，本次 +21）
node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
# ℹ tests 639  ℹ pass 639  ℹ fail 0

# 形状契约测试（新增默认值白名单/非法默认值拒绝）
node --test packages/bio-struct-analysis/src/section-shapes.test.ts
# ℹ tests 56  ℹ pass 56  ℹ fail 0

# 全仓类型检查（后台）
pnpm run typecheck                                           # exit 0（含 20 个 tsconfig.test.json）

# i18n 覆盖率（不得低于 59.1%）
node scripts/i18n-coverage.mjs
# 文件 118 个，中文字符串字面量 2574 条
# 已收录 1522 条（59.1%）                         # 与基线持平（新增界面文案走 catalog）

# 真实浏览器验收
cd examples/bio-demo-web && PORT=5194 node server.ts &       # 本 worktree 代码
node docs/ui-mockups/real/p55-acceptance.mjs
# 断言 37 条，失败 0 条；控制台错误 0 条
```

## composite / polygon 的处理与边界

- **polygon**：轮廓从 `SectionDef.outline` 取（第三个参数），先按 shoelace 面积
  统一成逆时针、去掉重复收尾点；没有 outline、点数 < 3、点含 NaN、面积 0 →
  返回 `null`（原因码 `polygon-needs-3-points` 等）。壁厚 `t` 不影响轮廓（轮廓
  始终按点列画）；但给了非法 `t` 时预览也返回 `null`，避免"画得出来、算不出来"。
  对话框不编辑 polygon，所以实际界面里显示的是"需要轮廓/分区数据，不能在本
  对话框里编辑" + 预览占位。
- **composite**：第三个参数传 `SectionDef.parts`（也可直接传整个 `SectionDef`，
  本模块按形状取 `outline`/`parts`）；每个分区递归画自己的轮廓并按 `offset`
  （分区**形心**相对参考点）摆放——矩形分区就是要求的矩形轮廓，圆/环等保留
  真实形状，比统一外包矩形更接近实际截面；不足 2 块、分区形状未知/嵌套
  composite、`params`/`offset` 非法 → `null`，原因码如 `composite-needs-2-parts`、
  `composite-nested`。
- **形心口径**：单材料形状的形心用轮廓带符号面积精确求；`composite` 因为纯模块
  拿不到材料表，按**几何面积**加权，而 `compute()` 的复合形心按模量比 `n` 加权，
  两者在材料 E 不等时可能不同——预览只负责"看形状"，不假装知道 E。
- **近似边界**：圆/圆管 64 边形（面积误差 0.16%）；h/tee/channel/angle/zed 忽略
  圆角（与 `compute()` 同口径）；polygon 的 `t` 不画薄壁双线；`composite` 的各
  分区按各自形状画（不是统一的"矩形阴影"），重叠分区按各自轮廓叠加，不做布尔
  并集裁剪。
- **不做的事**：预览不参与 `compute()`、不写文档、不影响服务端校验；对话框只
  编辑单材料形状，`polygon`/`composite` 仍走文档层接口。
