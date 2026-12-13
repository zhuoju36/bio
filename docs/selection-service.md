# 统一选择服务（`bio.selection.v1`）

> 状态：**已接入**（2026-12-13）。跨插件只读契约：二维制图 / 三维建模 /
> 结构设计各自发布自己的"用户当前选择"，AI 助手统一消费。**不 import 对方插件**，
> 只经 `PluginServices`（`api.services`，见 `packages/bio-ui/src/plugin-services.ts`）。
>
> 生产侧：2D / 3D / 结构三处均已发布（各插件 `client/selection-service.js`）。
> 消费侧：`bio-plugin-ai` 的 `client/selection-source.js` + 动态上下文摘要已接入，
> 旧宿主退回 `__structSelection`；契约一致性见
> `examples/bio-demo-web/src/selection-service-contract.test.ts`。

## 服务 id 与形状

`bio.selection.v1`（符合 `PluginServices` 的 `<plugin>.<name>.v<major>`：`bio` = 平台命名空间，`selection` = 服务名；不能用两段 `selection.v1`，注册表会抛）。

```
id: 'bio.selection.v1'
value: {
  get(): SelectionSnapshot | null
  subscribe(listener: (snapshot: SelectionSnapshot | null) => void): () => void
}
```

`SelectionSnapshot`：

| 字段 | 类型 | 说明 |
|---|---|---|
| `domain` | `'2d' \| '3d' \| 'struct'` | 来源专业 |
| `revision` | `number` | 每次快照变化 +1（单调递增） |
| `count` | `number` | 选中数量（与 `ids.length` 一致） |
| `ids` | `(string \| number)[]` | 选中 id（≤ 500，超出截断并置 `truncated: true`） |
| `items` | `{ id, kind?, label? }[]` | 前 50 条可读摘要（`label` 是"梁#2""矩形#3"这类一句话） |
| `faces` | `{ bodyId, faceIds: number[] }[]` | 仅 3D：B-rep 面级选择；没有则 `[]` |
| `summary` | `string` | 一行中文，AI 可直接引用；无选择时 `'未选中任何对象'` |
| `truncated` | `boolean?` | id 列表被截断时为 true |

## 生产者义务（2D / 3D / 结构）

1. `apply(api)` 里 `api.services?.provide(BIO_SELECTION_SERVICE_ID, service)`；旧宿主没有 `services` 时 `api.notify` 一次可读降级，**不发布空壳**
2. 订阅自己领域的选择变化（2D：`bio:draft-state-change`；3D：`geoSession.subscribe` + `solidSession.subscribe`；结构：`store.subscribe`），变化时向订阅方 `emit` 新快照（同值不重复通知）
3. `get()` 永不抛错；没有选择返回 `{count:0, ids:[], items:[], faces:[], summary:'未选中任何对象'}`，**不返回 null**（null 只表示"服务未就绪"）
4. 插件卸载时退订并 `dispose` 服务
5. 不轮询；`items.label` 只做简短可读，不塞完整几何

## 消费者义务（AI 助手）

1. `getSelection()` 优先读 `api.services?.get('bio.selection.v1')?.get()`；没有服务时退回旧全局 `__structSelection`
2. 动态上下文用 `summary` 与 `items[].label`（数量 > 0 才显示）；不编造选择
3. 工具（`*.get_selection`）与上下文读同一份快照语义

## 验收

- 三个专业各自发布、`get()`/`subscribe` 语义、卸载清理（单测）
- AI 上下文在有选择时出现"当前选择：… "行；无服务时行为与基线一致（单测）
- 真机：2D 选图元 / 3D 选体 / 结构选构件后，AI 上下文能读出对应摘要

## 实施记录（2026-12-13）

- 生产者：`bio-plugin-cad`（`bio:draft-state-change` 驱动）、`bio-plugin-cad3d`
  （`geoSession.subscribe` + `solidSession.subscribe`，microtask 合并；B-rep 面级
  `faces` 取主选中体）、`bio-plugin-struct-workbench`（`store.subscribe`；id 前缀
  `member:` / `node:`）
- 消费侧：`bio-plugin-ai` 的 `createSelectionReader` 先读服务、再退回
  `__structSelection`；`readContext` 输出 `selectionSummary` / `selectedLabels`；动态上下文写
  `当前选择：<summary>`
- 真机验收（`docs/ui-mockups/real/selection-service-acceptance.mjs`，ALL_OK）：
  - 2D：选第 1 个图元 → `{count:1, ids:[1], label:'直线#1', revision:1}`
  - 3D：选 `cv-1` → `{count:1, ids:['cv-1'], label:'多段线#cv-1'}`
  - 结构：广播选择 `member:1` → `{count:1, summary:'已选中 1 个构件'}`
- 限制：3D 面级只覆盖主选中体；结构只统计构件/节点；同值不重复通知；旧宿主
  `notify` 一次降级；`count` 为截断后长度（>500 时 500 + `truncated:true`）
