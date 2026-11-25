# 坐标读数定宽 + 结果视图黄框移除（P59 / feat-cursor-readout-fixed）

> 真机截图由 Playwright + 本机 Playwright 缓存里的 Chromium 1234 打开本 worktree
> 的 `examples/bio-demo-web`（端口 **5188**，`BIO_DATA_DIR=/tmp/bio-p59`）实测；
> 脚本 [`p59-acceptance.mjs`](p59-acceptance.mjs)，断言日志
> [`p59-verify-log.txt`](p59-verify-log.txt)。**28/28 条断言通过，控制台 0 错误。**

## 问题

左下角 `.bio-vcursor` 的 X/Y/Z 读数原来用
`String(Math.round(mm * 10) / 10)`：`12.3` / `9999.9` / `12345.6` 长度不同，
浮层宽度随鼠标位置跳变；平行提示（「视线与工作平面平行，旋转视角」）与读数
挤在同一行，出现时也会把外框撑宽。

## 格式化规则（`display-number.js` 的 `formatCoordinate`）

输入单位 **mm**（视口在 `pointerOnPlane()` 里已把 SI 米 × 1000）。

| 输入 | 输出 | 规则 |
|---|---|---|
| `0`、`-0` | `0.0` | 固定 1 位小数 |
| `0.04`、`2.9e-8` | `0.0` | 四舍五入到 0 / `isNegligible` 残差，不出现 `-0.0` |
| `12.34` | `12.3` | `|v| < 1e4` 固定 1 位小数 |
| `-12.34` | `-12.3` | 同上 |
| `9999.9` / `-9999.9` | `9999.9` / `-9999.9` | 固定小数的长度上限（6/7 字符） |
| `10000` | `1.00e+4` | `|v| ≥ 1e4` 科学计数法，尾数固定 2 位 |
| `-100000` | `-1.00e+5` | 同上 |
| `-235000` | `-2.35e+5` | 同上 |
| `1e12` | `1.00e+12` | 指数变长，尾数位数不变 |
| `NaN` / `Infinity` / `undefined` / 字符串 | `—` | 与现有读数约定一致（坏数据不伪装成 0） |

阈值常量：`COORDINATE_SCIENTIFIC_THRESHOLD = 1e4`（mm，即 10 m）、
`COORDINATE_DECIMALS = 1`、`COORDINATE_SCIENTIFIC_DECIMALS = 2`。

## 视口定宽

```text
.bio-vcursor           flex-direction: column（X/Y/Z 第一行 + hint 第二行）
  第一行                display:flex; gap:14px
    每个轴 group        inline-flex; gap:4px（轴名 + 数值）
    数值 span           inline-block; min-width:9ch; text-align:right;
                        font-variant-numeric:tabular-nums; white-space:nowrap
  hint（第二行）        display:block; max-width:190px; overflow:hidden;
                        text-overflow:ellipsis; white-space:nowrap
```

- `—`、`0.0`、`9999.9`、`-2.35e+5` 都落在同一个 `9ch` 宽度里；
- hint 的 `max-width:190px` 小于第一行宽度（250.78 px），且是 block 第二行，
  出现/消失不改变外框宽度，只把高度从 30.5 px 增加到 45.89 px；
- 暗色浮层底色/边框/`pointer-events:none` 保持原样。

### 与任务书的一处有意偏差：`7ch` → `9ch`

任务书建议 `min-width:7ch`。实测本机 11px `ui-sans-serif`：

| 内容 | 实测宽度 |
|---|---|
| `7ch` | **48.98 px** |
| `-2.35e+5`（8 字符，请求里的示例） | **51.45 px** |
| `1.00e+12` | 54.48 px |
| `9ch` | **62.98 px** |

也就是说按 7ch 预留时，科学计数法读数会把 span 撑到 51.45 px，外框极差
约 2.47 px，**直接违反「max−min ≤ 0.5 px」的验收条件**。所以改用 `9ch`：
同一宽度覆盖到两位指数（`|v| < 1e100 mm` 的负数科学计数法，实测
`-1.00e+12` 为 58.45 px < 62.98 px），代价是每个轴多约 14 px、整行多约 42 px。

## 真机验收（5188）

脚本在画布内按 8×8 网格扫 **64 个位置**（每个位置 3 个读数，共 192 个值）：

| 指标 | 实测 |
|---|---|
| `.bio-vcursor` 外框宽度 | **min 270.781 / max 270.781，极差 0.000 px** |
| 第一行宽度 | **min 250.781 / max 250.781，极差 0.000 px** |
| X/Y/Z 数值 span 宽度 | **全部 62.984 px，极差 0.000 px** |
| 读数类型 | 科学计数法 33 个、固定小数 159 个、负数 51 个 |
| 样例 | `-5.52e+4 / 1.72e+4 / 0.0`、`-8996.4 / 5225.9 / 0.0` |
| 负零 | 未出现 `-0.0` |
| hint 出现时 | 外框 270.781 px（与扫描一致）；hint 自身 154.0 px（ellipsis 上限内）；hint.top 747.61 > 第一行 bottom 745.61 |

hint 复现方式：点画布后按 `2`（立面预设）再按 `W` 切工作平面，使视线与
当前工作平面平行，`intersectRay` 返回 undefined → 三个 `—` + 第二行提示。
这是视口已有的真实状态，不是脚本伪造 DOM。

## 追加需求 ①：左下角不再渲染结果视图黄框

`notes` 从 `{ model, loads, results }` 收敛为 `{ model, loads }`：所有
`notes.results.push(...)`（变形图不可用/云图无值/跳过/退化、内力图不可用/
跳过、振型不可用/归一化说明、应力云图说明、屈曲说明、暂无结果、工况不在
结果里、重建失败）全部删除，`renderNotes()` 只渲染 `documentError` +
`notes.model` + `notes.loads` 这些**真实数据问题**。只被这些提示使用的
i18n 词条（`struct.viewport.results.*`、`deformation.unavailable/skipped/
empty/degenerate/magnitude/range.*`、`stress.no-values/cloud/range`、
`rebuild-failed`）中英一并删除；`deformation.no-values` 仍被控制台
`warnOnce` 使用，保留。屈曲/振型仍会 `warnOnce` 到控制台，不再上画布。

真机逐视图实测（`notices` = `.bio-viewport-notices` 子节点数）：

| 结果视图 | notices | HUD |
|---|---|---|
| 原始模型 `none` | **0** | 「原始构架」 |
| 变形 `deformation` | **0** | 「原始构架」+「变形（放大 150×，按 \|u\| 着色）」 |
| 振型 `mode` | **0** | 「原始构架」 |
| 弯矩 M_z | **0** | 「原始构架」 |
| 轴力 N | **0** | 「原始构架」 |
| 应力 | **0** | 「原始构架」 |

## 追加需求 ②：按要求回退，未删「原始构架」

用户中途改主意：左上角蓝点 +「原始构架」**保留**。本轮曾按初版需求删过
`addDot('#8fb8d8', t('struct.viewport.legend.original'))` 与中英词条，现已
**全部恢复**到删除前状态（HUD 的 display 逻辑也一并回退，不做"空 HUD 隐藏"）。
因此 `p59-05` / `p59-06` 的预期是 HUD **仍含**「原始构架」，不是空 HUD。

## 截图

| 文件 | 内容 |
|---|---|
| `p59-01-cursor-fixed.png` | 正常坐标：`X -8996.4 / Y 5225.9 / Z 0.0`（固定小数、右对齐） |
| `p59-02-cursor-scientific.png` | 科学计数法：`X -5.52e+4 / Y 1.72e+4 / Z 0.0` |
| `p59-03-cursor-hint.png` | 三个 `—` + 第二行「视线与工作平面平行，旋转视角」，外框宽度不变 |
| `p59-04-no-result-notices.png` | 内力视图（弯矩 M_z）：左下角只有坐标读数，没有黄框 |
| `p59-05-hud-with-original.png` | 变形视图：HUD 仍含「原始构架」+ 变形图例 |
| `p59-06-raw-hud-original.png` | 原始模型视图：HUD 仍含「原始构架」（② 未改） |

## 验证命令与结果

```text
./node_modules/.bin/tsc -b                                              → exit 0
node --test packages/bio-plugin-struct/client/*.test.js                 → 421 pass / 0 fail（基线 418，+3）
pnpm run typecheck                                                      → exit 0
node scripts/i18n-coverage.mjs                                          → 59.7%（1534 / 2571）
node docs/ui-mockups/real/p59-acceptance.mjs                            → 28/28 断言通过，控制台 0 错误
```

新增 3 条单测（`display-number.test.js`）：

- `formatCoordinate`：`|v| < 1e4` 固定 1 位小数，`-0.0` / 残差归零写 `0.0`；
- `formatCoordinate`：`|v| ≥ 1e4` 科学计数法固定 2 位小数（含 8 个量级样例的长度上限）；
- `formatCoordinate`：`NaN` / `Infinity` / 非数字 → `—`。

## 遗留项

1. **极端量级仍会超宽**：9ch 覆盖两位指数；`|v| ≥ 1e100 mm`（三位指数，
   如 `-1.00e+100` 实测 65.45 px > 62.98 px）会重新撑宽。毫米坐标到这个量级
   已超出工程意义，未继续加宽；如将来需要，可改成按 `font-size` 缩放的
   固定 `width` 或改为指数上限 2 位的自定义格式。
2. **hint 出现时外框变高**（30.5 → 45.89 px，向上长），宽度不变。左下角问题
   清单在 `bottom:46px`，当前画布高度下两者仍不重叠；极端矮画布未复测。
3. 本次没有改三轴箭头（`axes-ui` worktree 所有）、结果视图的绘图/色标算法、
   功能区、求解器、schema，也没有动主工作副本
   `/home/zhuoju36/software-automation/bio`。
4. `notes.model` / `notes.loads` 的数据问题仍可能产生黄框（例如荷载/截面
   读取失败、构件几何无效）；这是有意的，本次没有删。演示模型在这些视图下
   没有此类问题，所以 `notices=0`。
