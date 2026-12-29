# ADR-0092：批量编辑合并通知，并让纯荷载变更跳过三维几何重拉

- **状态**：已实施
- **日期**：2026-12-29
- **影响**：
  - 结构工作台新增一次通知批次 API；AI 的 `python.run_batch_ops` 走该批次，整批只发一个
    `struct/document-changed`，批次中间不再逐条校验 / 逐条通知；
  - `document-changed` 新增可选 `geometryChanged`：服务端确定只改了荷载 / 工况 / 组合等
    非几何字段时给 `false`；几何可能变化时省略，旧宿主 / 旧事件按“需要刷新几何”处理；
  - 宿主只有在事件要求时才广播 `bio:struct-geometry-changed`，视口相应跳过 `/api/state`
    的全量重拉；工作台文档快照仍通过原事件刷新；
  - 温度荷载的视口提示按一次重建去重，不再为每条温度荷载各存一条相同文案。

## 背景

AI 用 `python.run_batch_ops` 一次调 74 个 `struct.add_member` 或 148 个
`struct.add_load` 时，`DocumentSession.runBatchTransaction` 已把撤销合并成一步，
但内部每个工具仍会调用一次 `StructWorkbench.edit()`，每次 `edit()` 都会：

1. 校验整份文档；
2. 发一条 `struct/document-changed`；
3. 宿主据此广播 `bio:struct-geometry-changed`；
4. 3D 视口重拉 `/api/state` 并重建整场景。

2026-12-29 的“深圳歌剧院北区”项目中，一次结构 AI 调整在最后一个 turn 内
新增 74 根连接段 + 148 条温度荷载，当前 5199 进程累计出现约 170 次
`/api/state` 构建（单次响应约 3.47 MB），用户看到的“三维视图变卡”就发生在这段
连续重建期间。模型几何实际只增加 74 个单元，问题不在模型规模。

不能只看 `invalidated` 是否含 `member:*` 来跳几何刷新：依赖图的失效集合是
“自上次求解 / 打开以来累积”的，前面改过构件后，后面只加荷载的事件也会继续带着
那些构件名。

## 决策

1. **一次批次只通知一次**：`StructAnalysisService.runEditBatch(fn)` 期间，
   内部 `edit()` 照常写 store、让派生 / 结果缓存失效，但不逐次校验、不发事件；
   最外层 `fn` 结束时按最终文档校验一次，并只发一个 `document-changed`。
   嵌套批次只由最外层发事件；批次内读取 `documentIssues()` 时按需补算，不返回
   批次前的旧结论。
2. **不改变撤销语义**：一步撤销仍由 `DocumentSession.runBatchTransaction` 负责；
   批次 API 只合并校验与通知，不另立命令栈或撤销步。
3. **新增 `geometryChanged` 信号**：判断方式是比对文档顶层非荷载字段的引用 / 标量
   （排除 `patterns` / `loadCases` / `loadCombinations` 以及只影响编号水位线的
   `nextId` / `nextJointId` / `nextAxisId`）。依赖 store 的不可变写入约定，
   O(顶层字段数)，不序列化整份文档。
   - 仅当确定非荷载字段都没有变化时，事件才带 `geometryChanged: false`；
   - 换文档、几何变化、旧宿主、缺字段或非布尔一律保守按“需要刷新几何”；
   - 普通单条编辑也走同一判定；打开 / 换文档事件不带该字段（保守刷新）。
4. **宿主跳过无效几何重拉**：`struct-workbench-bridge.js` 的
   `documentChangeEffects(payload, signatureChanged)` 统一给出
   `{ dirty, needsGeometryRefresh }`；宿主仍标未保存、刷新文档快照，但只有
   `geometryChanged !== false` 时才广播 `bio:struct-geometry-changed`。
5. **AI 批量脚本接入批次**：`python.run_batch_ops` 用 JSON 工具时仍由
   `DocumentSession.runBatchTransaction` 包撤销事务，外层再包一次
   `analysis.runEditBatch`；未实现该可选方法的测试替身退回原路径。
6. **温度提示去重**：`rebuildLoads` 每次重建最多 push 一条
   “温度荷载以约束应变参与求解，不绘制箭头”，不随荷载条数增长。

## 被否方案

1. **只在前端加防抖 / 延长合并窗口**：AI 每 1–2 秒才完成一条工具写入，
   24 ms 窗口无法合并；而每个事件仍在到达时被单独消费。
2. **只改 `invalidated` 判定**：失效集合累计，且会漏掉“同一构件在求解前重复编辑”
   这类情况；用请求负载或文档引用比较更可靠。
3. **只靠 AI 自觉改用整表更新接口**：这次 `T+` / `T-` 确实用了
   `struct.update_load_pattern`，但连接段补荷载、新增构件仍必须逐条调用；
   把正确性建立在提示词上不可靠，必须在事务边界合并通知。
4. **把 `/api/state` 改成只返回几何、拆开 `projectDocument`**：涉及端点契约、首屏
   预取和多个消费方，远超本次性能修复的范围。

## 边界与代价

- 依赖 store 的不可变写入约定做引用比较：未改动集合保持同一引用。若未来某个命令
  改成原地修改顶层集合，必须同时调整 `sameGeometryDocument()` 或显式标 `geometryChanged`；
  workbench 测试已覆盖“只加荷载 → false”“移动节点 / 改材料 → 保守刷新”。
- `runEditBatch` 跨越异步工具调用：若批次进行中恰好有其它 HTTP 编辑并发进入，
  其通知会并入当前批次，最晚在批次结束时统一发出（最终状态仍以 store 为准）；
  当前批量脚本执行器已串行化，人工编辑与长批次并发属于已有竞争边界。
- 批次回滚会换一份 store 并触发一次最终通知；这是为了不让订阅方停在半回滚状态。
  它不改变撤销栈，也不改变失败结果。
- 不提升文档格式版本；不改荷载 / 工况 / 组合的派生与求解语义。

## 验证

- 工作台：`workbench.test.ts` 覆盖单次荷载编辑 `geometryChanged:false`、批次一次事件、
  批次中读取 `documentIssues()` 补算、几何改动不误标 `false`。
- 批量脚本：`python-batch.test.ts` 断言 3 次 `add_member` 只发 1 个事件、2 次
  `add_load` 只发 1 个事件且 `geometryChanged:false`。
- 事件传输：`struct-events.test.ts` 断言新字段可经 JSON 往返、缺省 / 非布尔不伪造；
  `struct-bridge.test.ts` 断言旧载荷保守刷新几何、`false` 时只标脏文档。
