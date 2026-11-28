# 结果视图 / 工况切换（P156）

三维视口的视图切换走**增量重建**：只有在文档/几何/显示模式变化时才重建模型；
纯视图变化（原始 / 变形 / 内力 / 框架应力）只重建结果层。

## 回归的 bug

`viewport.js` 的快速路径里，`rebuildResults()` 的条件包含
`solutionChanged / caseChanged / scaleChanged / ...`，但**漏了 `viewChanged`**。
后果：

- 同一工况下切「原始 → 位移 → 弯矩 → 框架应力」时，同步视图（位移/内力）
  不会重建，画面停在上一张图（框架应力因为另有异步 `frameStressChanged`
  才碰巧正常）；
- 跨工况切变形/内力时，若视图本身没变，只有 `caseChanged` 会触发重建，
  但“先切工况、再切视图”的常见操作顺序仍会留下上一张图。

修复：把 `viewChanged` 纳入结果层重建条件（不触发模型重建，10 万构件仍只重建
结果图元）。验收 `docs/ui-mockups/real/p156-acceptance.mjs` 用 canvas 截图哈希
钉住画面确实变化。

## 验收口径

- 同工况：原始/位移/弯矩/框架应力四张图哈希两两不同；
- 同视图：恒载 ↔ 活载画面哈希不同；框架应力数据的 `caseName` 与当前工况一致；
- 切回原工况：同一视图哈希恢复；
- 浏览器控制台 0 非预期 error。

p156：**15/15 PASS**（端口 5217，夹具 `examples/three-story-frame.project.json`）。
