# P187 glTF/GLB 导入导出（M6 第二批）

> 状态：**完成（2026-11-29）**
> 关联：[p182-3dm.md](p182-3dm.md)、[roadmap-rhino-parity.md](../../roadmap-rhino-parity.md) M6。
> 验收：`packages/bio-gltf/src/gltf.test.ts`（9 tests，110 处断言；无第三方依赖）。

## 1. 契约

```ts
importGltf(bytes): { document: ArchDocument; warnings: string[] }
exportGltf(document): { bytes: Uint8Array; mimeType: 'model/gltf-binary'; warnings: string[] } // GLB
```
- 新包 `@building-in-one/bio-gltf`；无新增第三方依赖（仅 workspace bio-geo）；
- 坏字节/截断 GLB/坏 base64/外部 .bin → `bio-gltf-invalid`；不支持 primitive/扩展 warning 跳过。

## 2. 映射

| 方向 | 内容 |
|---|---|
| 导出 mesh | TRIANGLES（POSITION/indices，可选 NORMAL，Uint32 索引） |
| 导出 point/曲线 | POINTS / LINES（圆 64、弧 32 段采样） |
| 导出 extras | `bio.layers`/`currentLayerId`/`units`/`tolerance`；对象 `layerId/objectId/kind` |
| 导入 TRIANGLES | `ms-N` MeshDef（base64） |
| 导入 POINTS/LINES | point / polyline / line（LINES 还原单链；闭合环不重复首点） |
| 图层 | extras 恢复，否则默认 ly-1；单位默认 m |

## 3. 实测

- 测试文档（立方体 mesh + 2 点 + 3 点折线 + 2 层）→ GLB **3484 B** → 导入 **7 对象**（point 5/polyline1/mesh1）、bbox [0,0,0]–[3,1,1]、mesh 体积 **1 m³**、图层/currentLayerId/颜色往返；
- 空文档 → GLB **236 B**，导入 1 默认层/0 对象；
- 圆 64 段 → 65 点/128 索引；弧 32 段 → 33 点/64 索引；
- glTF JSON+base64 与 GLB 等价；外部 .bin/坏字节 抛错；
- 9 tests / 110 assert 全过；build/typecheck/styles 0。

## 4. 限制

- 曲线为**有损采样**：导入后是 polyline，不还原 circle/arc/ellipse/spline；
- 只支持 primitive mode 0/1/4；Draco/meshopt/KHR 扩展/外部 .bin 不支持；
- 样式只保留颜色；name/visible/locked 不写 glTF（图层级 extras 保留）；
- DWG 3D 仍无许可库（外部阻塞）；3MF 未做。
