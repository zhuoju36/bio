# P171 三维图层（ArchDocument v2）

> 状态：**完成（2026-11-28）**
> 关联：[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) 的“基础”与 M2/M3 前置；
> [p169-geo-foundation.md](p169-geo-foundation.md)、[p170-curves.md](p170-curves.md)。
> 验收：`docs/ui-mockups/real/p171-acceptance.mjs`（41/41）。

## 1. 为什么先做图层

图层是对象/端点/面板的公共分母：M2b 曲线编辑、M3 曲面、M6 3dm 都要对象归属与可见/锁定。
本批把 `ArchDocument` 从 v1 升到 **v2**，一次性迁移，后续不再改文档根结构。

## 2. 文档 v2

```ts
interface LayerDef {
  id: GeoLayerId        // ly-N
  name: string          // 1–64，非空、去重（不区分大小写）
  color?: string        // #RRGGBB；undef = 继承主题
  visible: boolean
  locked: boolean
  order: number
  parentId?: GeoLayerId // 预留嵌套；v2 校验引用/环，UI 平级
}
ArchDocument {
  version: 2
  layers: LayerDef[]
  currentLayerId: GeoLayerId
  counters: { point; curve; surface; layer }
  objects: GeoObjectDef[]   // 每个对象必填 layerId
}
```

- **迁移**：`parseArchDocument` 接受 v1/v2；v1 自动创建 `ly-1 默认图层`、所有对象归它、
  `counters.layer=1`；写出永远 v2；其他 version 报 `geo-version-unsupported`。
- **ByLayer 语义**（`effectiveGeoStyle`）：
  - visible = `layer.visible && object.visible !== false`；
  - locked = `layer.locked || object.locked === true`；
  - color = `object.color ?? layer.color`。
- 对象 `style.group` 标 deprecated，不参与图层（组/块以后另做）。

## 3. Store / HTTP

- 新对象一律进 `currentLayerId`（Rhino 语义）；
- `createLayer/updateLayer/setCurrentLayer/deleteLayer({moveTo?})/assignLayer(ids, layerId)`；
- 一次图层写 = 一条 undo；失败零写入；
- 删除：最后一层 → `geo-layer-last`；当前层 → `geo-layer-current`；
  有对象且无 moveTo → `geo-layer-in-use`（带 objectIds）；moveTo 先迁移再删，一条 undo；
- HTTP：`/api/geo/layers`、`/layers/update`、`/layers/delete`、`/layers/current`、`/layers/assign`；
  `POST /api/geo/objects` 带 layerId → 400（新对象跟当前层），`/update` 拒绝 layerId（用 assign）。

## 4. UI

- 右栏几何面板顶部图层区：行 `[data-geo-layer][data-geo-layer-id]`，色块/名称/对象数/当前徽标；
  眼睛 `[data-layer-toggle="visible"]`、锁 `=lock`、`[data-layer-action="current|rename|color|delete|assign|new]`；
- 隐藏层：不渲染、不拾取；锁定层：可见但不可选，点击提示「图层已锁定」；隐藏/锁定后清选择；
- 对象行/属性显示图层名；支持 Ctrl/⌘ 多选与「移到图层…」；
- 6 条命令：`cad3d.geo.layer-new/rename/color/delete/current/assign-layer`；
- 状态栏只读项 `bio-plugin-cad3d.geo-layer`「图层：<当前层名>」。

## 5. 验收数字

- p171 真机 **41/41**：默认层 ly-1、新建层/颜色、切当前层后新点归属、
  隐藏层不可拾取、锁定层不可选且提示、移到图层、删除当前层 409、
  删在用层 409 objectIds、moveTo 删除、保存 v2、v1 文件打开迁移；
- 单元/HTTP：bio-geo 25 + bio-geo-model 24 + geo-api 24 + 客户端 108，全部 0 fail；
- typecheck 0、check:styles 新增 0。

## 6. 未做 / 已知偏差

- 删除层 UI 未接 moveTo 对话框（先展示 409 原文；`session.deleteLayer(id,{moveTo})` 已就绪）；
- 锁定对象未置灰（只做拾取过滤 + 提示）；
- 图层嵌套 `parentId` 仅校验/预留，UI 平级；
- 线型/线宽/打印色/材质/图层状态不做；
- STEP 不保证图层；3dm/DWG 映射在 M6；
- 客户端仍接受 v1 只读文档（为兼容旧测试夹具），服务端只发 v2。
