# Ribbon 小按钮多列并排（feat-ui-ribbon-grid）验收证据

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5299，本分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。控制台错误见
> [`p40-console-errors-before.txt`](p40-console-errors-before.txt) /
> [`p40-console-errors-after.txt`](p40-console-errors-after.txt)（本次均为 **0**）。
> 同一次会话读到的几何数据落盘在
> [`p40-measure-before.json`](p40-measure-before.json) /
> [`p40-measure-after.json`](p40-measure-after.json)，原始日志是
> [`p40-verify-before.txt`](p40-verify-before.txt) /
> [`p40-verify-after.txt`](p40-verify-after.txt)，截图脚本是
> [`p40-acceptance.mjs`](p40-acceptance.mjs)。

## 改了什么

`packages/bio-ui/src/ribbon.ts` 的 `RIBBON_STYLES`：

```css
.bio-shell-ribbon-items {
  flex-direction: column;   /* 列优先：主轴改为纵向 */
  flex-wrap: wrap;          /* 一列放不下 → 向右换列（不是折到第二行） */
  align-content: flex-start;/* column 方向 = 水平分列，列靠左 */
  gap: 2px;
  height: 70px;             /* 列布局只发生在 70px 内部，122px 总高不变 */
}

.bio-shell-ribbon-button.is-small { height: 22px; }  /* 22×3 + 2×2 = 70 */
.bio-shell-ribbon-button.is-large { flex: 0 0 70px; width: 56px; height: 70px; }
```

- **22px 的推导**：小按钮 22 + 间距 2，`22 × 3 + 2 × 2 = 70`，恰好 3 个一列。
  原来 24px 时三个要 76px，一列只能放两个，省不下多少宽度。
- **大按钮的坑**：column 方向 `flex-basis` 作用在**高度**上，原来的
  `flex: 0 0 56px` 会把大按钮压成 56 高、多出 12px 空列；改成 `0 0 70px`，
  宽度仍由 `width: 56px` 决定。
- **含边框高度**：给 `.bio-shell-ribbon-button` 补了 `box-sizing: border-box`，
  保证 22 / 70 是外沿高度（Chromium 表单控件本来就是，写死为了别的引擎一致）。

## 内容区宽度：改前 → 改后

视口 1600×1000，量的是**当前选项卡面板的真实宽度**（`panel.scrollWidth` /
`getBoundingClientRect().width`）。`body.scrollWidth` 会被视口钳住（内容比视口
窄时等于 clientWidth），只作为「是否出现横滚」的判据。

| 页面 | 改前内容宽 | 改后内容宽 | 变化 |
|---|---:|---:|---:|
| 结果 | 1051 px | **556 px** | −47 % |
| 建模 | 654 px | **558 px** | −15 % |
| 文件 | 562 px | **402 px** | −28 % |

结果页各组（改前一行铺开 → 改后列优先）：

| 分组 | 改前宽 / 命令数 | 改后宽 / 列数 |
|---|---:|---:|
| 变形与模态 | 204.8 px / 3 | 94.3 px / 1 列（3 个） |
| 内力 | 501.7 px / 6 | 189 px / 2 列（3 + 3） |
| 应力 | 79 px / 1 | 79 px / 1 列（不变） |
| 输出 | 163 px / 2 | 91 px / 1 列（2 个） |
| 工况（下拉） | 102.5 px / 1 | 102.5 px / 1 列（不变） |

建模页「生成」组（混排）：268 → **172**，`轴网生成` 大按钮独占一列、
`标准层复制 / 参数化生成` 两个小按钮在右侧一列——顺序与注册顺序一致。
「构件与板」「节点与支座」两组各 3 个大按钮，宽度 193 与改前完全相同。

文件页：「文件」组 3 个大按钮仍在同一行（193 不变）；「导入」「导出」各 2 个
小按钮收成一列（175 → 103、194 → 106）。

## 验收 5 条 + 高度契约

1. **结果页四组都变成多列**：变形与模态 1 列、内力 **2 列（3 + 3）**、应力 1 列、
   输出 1 列；整页内容宽 1051 → 556。见
   [`p40-before-result-1600.png`](p40-before-result-1600.png) /
   [`p40-after-result-1600.png`](p40-after-result-1600.png)。
2. **建模页大按钮组不变形、小按钮组变列**：「构件与板」「节点与支座」193 不变，
   「生成」混排 268 → 172。见
   [`p40-before-model-1600.png`](p40-before-model-1600.png) /
   [`p40-after-model-1600.png`](p40-after-model-1600.png)。
3. **文件页大小按钮混排顺序不乱**：「文件」组大按钮一行，「导入 / 导出」两组
   小按钮各收一列。见 [`p40-before-file-1600.png`](p40-before-file-1600.png) /
   [`p40-after-file-1600.png`](p40-after-file-1600.png)。
4. **窄窗口不折行**：1200 宽下所有组仍是列布局、功能区仍是 122px；因为内容
   只有 556px，**没有出现横滚**（改前 1051px 在 1200 下也没有横滚，见下节）。
   横滚能力在 480 宽下验证：`body.scrollWidth 572 > clientWidth 480`，出现横滚、
   不折到第二行、组高仍 70。见
   [`p40-after-narrow-1200.png`](p40-after-narrow-1200.png) /
   [`p40-after-narrow-480.png`](p40-after-narrow-480.png)。
5. **截图**：上面 8 张（改前/改后 × 文件/建模/结果 + 1200/480 窄窗），控制台
   0 错误。
6. **122px 总高契约**：脚本在 1600 / 1200 / 480 三种宽度、三个页面上都量了
   `.bio-shell-ribbon` 的实际高度，全部是 **122px**；每个
   `.bio-shell-ribbon-items` 都是 70px，小按钮/下拉 22px、大按钮 70px。

脚本还按注册顺序模拟「小按钮 3 个一列、大按钮独占一列」，逐节点断言
**实际列号（x 名次）= 模拟列号**，所以「混排时顺序保持注册顺序」不是看截图
猜的，而是每个节点都钉住了。

**另外 5 个选项卡也逐组验过**（定义 / 荷载 / 分析 / 视图 / 工具，不截屏）：
列数分别为 材料 2、截面 2、分组 1、工况与组合 2；荷载定义 4、施加 2；
求解 4、检查 2；显示 2、视图 2；外部 3 —— 全部与「22 × 3 + 2 × 2」的模拟一致，
没有压扁、裁切或顺序错位，控制台仍 0 错误。其余页面内容宽：定义 507、
荷载 411、分析 423、视图 515、工具 192（改前这些页面本来就放得下，所以没在
上面的对比表里重复列）。

## 两件需要如实说明的事

1. **1200 宽不会出现横滚，这是正确的**：任务原文预期「1200px 下出现横滚」，
   但实测改前结果页内容只有 1051px（不是 ~1600px；那是别的构建/含更多命令的
   估算），1200 宽本来就放得下。改后 556px 更放得下。横滚能力本身没有退化，
   在 480 宽下验证仍然生效（`scrollWidth 572 > clientWidth 480`）。
2. **测试替身量不到真实列数**：`ribbon.test.ts` 的 DOM 替身没有布局引擎，
   所以单元测试只钉「样式规则 + 22×3+2×2=70 的算术 + 5 个按钮同容器按注册
   顺序排列」；真实列数、列内顺序、大按钮独占一列由本目录的 Chromium 脚本
   逐节点断言。两边合起来才覆盖「列优先布局」这个决策点。

另注：截图中右下角 `插件装配失败 bio-plugin-cad…` 的 toast 在**改前**截图里
同样存在（fiber 未进入 ACTIVE），与本改动无关；控制台错误两个阶段都是 `[]`。

## 复现

```bash
cd /home/zhuoju36/software-automation/bio-wt/grid

# 1) 构建（客户端由示例服务从 packages/*/dist 下发）
./node_modules/.bin/tsc -b

# 2) 起演示服务（端口与脚本一致）
PORT=5299 \
FEMRS_MODULE=/home/zhuoju36/software-automation/fem-rs/crates/fem-wasm/pkg/femrs.js \
node examples/bio-demo-web/server.ts

# 3) 另一个终端：改前 / 改后分别跑（脚本只切选项卡，不改文档）
BIO_RIBBON_PHASE=before node docs/ui-mockups/real/p40-acceptance.mjs
# 改 CSS → tsc -b → 重启服务
BIO_RIBBON_PHASE=after  node docs/ui-mockups/real/p40-acceptance.mjs
```

环境里没有系统 Chrome，用的是 `/home/zhuoju36/.cache/ms-playwright/` 下的
Chromium（脚本里 `executablePath` 显式指定）。
