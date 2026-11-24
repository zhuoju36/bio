# P3 界面验收证据（工况系统）

> 这些截图是**真实浏览器**（Playwright + 本机 Chromium）打开
> `examples/bio-demo-web`（端口 5299，P3 分支代码）后逐条操作截下来的，
> 不是手绘或拼贴。控制台错误数见 [`p3-console-errors.txt`](p3-console-errors.txt)
> （本次为 **0**）。
>
> 环境里没有系统 Chrome，用的是 `/home/zhuoju36/.cache/ms-playwright/` 下的
> Chromium（Playwright 1.59 的浏览器版本与缓存版本不一致，脚本用
> `executablePath` 显式指定）。复现命令见文末。

## 操作产生的文档状态

演示工作区的文档里最终有：

| 实体 | 类型 | 说明 |
|---|---|---|
| `恒载` / `风载` | `linear-static` | 夹具原有 |
| `验收恒载` | `linear-static` | 截图流程里**新建** |
| `模态 6 阶` | `modal`（`numModes: 6`） | 截图流程里**新建** |
| `基本组合` | `envelope`（无 category） | 夹具原有 |
| `验收标准组合` | `envelope` + `category: 'characteristic'` | 截图流程里**新建** |

求解后状态表（`/api/struct/state` 原样）：

```json
{
  "恒载": "finished",
  "风载": "finished",
  "验收恒载": "finished",
  "模态 6 阶": "not-finished"
}
```

`模态 6 阶` 是**真实失败**（不是造出来的状态）：演示材料的 `C30` 没有填
`density`，femrs 的模态质量来自密度，所以求解器拒绝并给出可操作原因。
这正好让状态表同时出现**绿（已完成）与红（未完成）**两种徽标。

## 七条验收的对应证据

| # | 验收项 | 截图 / 证据 |
|---|---|---|
| 1 | 定义 → 工况…：看到现有工况列表，能新建线性静力工况，确定后文档多一条 | [`p3-01-define-tab.png`](p3-01-define-tab.png)（定义页有「工况…（2）」「组合…（1）」）、[`p3-02-case-dialog-list.png`](p3-02-case-dialog-list.png)（左列表=恒载/风载）、[`p3-03-new-linear-case.png`](p3-03-new-linear-case.png)（新建 `验收恒载` + 引用恒载样式）。落盘证据：`/api/struct/state` 的 `loadCases` 由 2 条变 4 条（见下方操作日志）。 |
| 2 | 新建模态工况（阶数 6）→ 类型参数正确显示 | [`p3-04-modal-params.png`](p3-04-modal-params.png)：`模态 6 阶` / 类型=模态 / 阶数=6 / 质量源=恒载 / 提取方法=特征值；初始条件提示「模态没有从某工况末态续算的语义」。 |
| 3 | 「继续自」看不到自己；线性静力下禁用或为空并给提示 | [`p3-05a-continue-linear-disabled.png`](p3-05a-continue-linear-disabled.png)：线性静力下单选与下拉均禁用，提示指向 ADR-0024 §3。[`p3-05b-continue-excludes-self.png`](p3-05b-continue-excludes-self.png)：非线性静力下可继承；候选清单见 [`p3-05b-continue-options.txt`](p3-05b-continue-options.txt)（`风载 / 验收恒载 / 模态 6 阶`，**没有「恒载」自己**）。 |
| 4 | 新建组合：envelope + 规范类别「标准组合」→ 文档 `kind`/`category` 都对 | [`p3-06-combination-dialog.png`](p3-06-combination-dialog.png)；保存后 `/api/struct/state` 读到 `{"name":"验收标准组合","kind":"envelope","category":"characteristic","factors":{"恒载":1.2}}`。 |
| 5 | 求解后树里出现状态徽标（finished 绿）；把参考工况改成不存在 → 校验拒绝并给文案 | [`p3-10-case-tree-statuses.png`](p3-10-case-tree-statuses.png)（恒载/风载/验收恒载 绿「已完成」，模态 6 阶 红「未完成」，组合 灰「未运行」，并画出 `↳ 引用：恒载 已完成` 依赖行）；[`p3-09-solved-whole.png`](p3-09-solved-whole.png) / [`p3-11-solved-tree-full.png`](p3-11-solved-tree-full.png) 是整页。校验拒绝： [`p3-07-validation-dangling-reference.png`](p3-07-validation-dangling-reference.png)（屈曲参考工况填 `不存在的工况` → 红框 + 「不在当前文档中；现有工况：…」，确定按钮禁用）。 |
| 6 | 结果选择器只列 finished 工况 | [`p3-13-result-selector-finished-only.png`](p3-13-result-selector-finished-only.png)：下拉只有 `恒载 / 风载 / 验收恒载`，**没有** `模态 6 阶`（`not-finished`）；候选与状态表见 [`p3-13-result-selector-options.txt`](p3-13-result-selector-options.txt)。tooltip 原文：「工况 / 组合（只列**已完成且有结果**的工况：未完成 / 未运行的工况不在这里，请到右栏「工况树」查看状态与原因）」。 |
| 7 | 控制台 0 错误 | [`p3-console-errors.txt`](p3-console-errors.txt)：`控制台错误：0`。 |

其它截图：

- [`p3-08-analysis-tab.png`](p3-08-analysis-tab.png)：分析页命令（求解 / 运行选中工况 / 逐阶段 / 模型检查 / 平衡校核）。
- [`p3-12-case-tree-context-menu.png`](p3-12-case-tree-context-menu.png)：工况树右键展开
  「运行此工况 / 删除结果 / 删除工况」。

## 原生 select 的说明

「继续自」「规范类别」是**原生 `<select>`**：浏览器的弹出列表不在页面截图里，
所以候选清单以同一次会话里 `page.locator('.case-continues-from option').allInnerTexts()`
的输出为准，落盘在 `p3-05b-continue-options.txt`；结果选择器的候选同理
（`p3-13-result-selector-options.txt`）。

## 复现

```bash
cd examples/bio-demo-web && PORT=5299 node server.ts   # 让 5299 用 P3 分支代码
# 另开一个终端执行截图脚本（脚本在本次任务的临时目录，步骤见上表）
```

Playwright 启动参数（本机无系统 Chrome）：

```js
chromium.launch({
  executablePath: '/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome',
  args: ['--no-sandbox'],
})
```

> 注意：端口 5199 上可能还有**别的 worktree** 的演示服务在跑；P3 的截图一律
> 用 5299，避免"截到旧代码"。
