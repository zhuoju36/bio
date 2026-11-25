# 「原始模型」结果视图（P53 / feat-no-result-view）

> 截图是**真实浏览器**（Playwright + 本机 Playwright 缓存里的 Chromium）打开
> `examples/bio-demo-web`（端口 5196，本 worktree `feat-no-result-view` 代码）后
> 逐条操作截下来的，不是手绘或拼贴。脚本是
> [`p53-acceptance.mjs`](p53-acceptance.mjs)，断言日志
> [`p53-verify-log.txt`](p53-verify-log.txt)，控制台错误
> [`p53-console-errors.txt`](p53-console-errors.txt)（本次为 **0**）。

## 验收对象

`RESULT_VIEWS` 新增 `none`（原始模型），语义对应 SAP2000 的
Display → Show Undeformed Shape：**求解之后可以完全不显示任何结果**，只显示
未变形的结构。它是正式视图，不是「暂无结果」的别名。

## 实测流程

门式刚架（4 构件 / 5 结点）→ 分析 → 求解 → 结果页：

| 操作 | 实测 |
|---|---|
| 点「变形」 | 色标显示（0.000–1.074 mm），HUD 结果说明「变形云图：5 个结点按 \|u\| 着色…」 |
| 点「原始模型」 | 标题变 `✓ 原始模型`；色标 `display:none`；结果说明为空（**无「暂无结果」**）；画面只剩原始构架（直线门式刚架），HUD 仅「原始构架」 |
| 点「变形」 | 恢复变形曲线、色标与结果说明，标题 `✓ 变形` |

## 截图

| 文件 | 内容 |
|---|---|
| `p53-01-raw-model.png` | 原始模型：只有未变形门式刚架，无变形线/云图/色标/结果文字 |
| `p53-02-back-to-deformation.png` | 切回变形：变形曲线 + 右侧竖色标 + HUD 结果说明恢复 |

## 结论

脚本 `p53-acceptance.mjs` 本次跑 **13 条断言全过、控制台 0 错误**。
