# `@building-in-one/bio-geom`

中性 B-Rep 的 TS 包：类型、校验、序列化、与 3dm sidecar JSON 互转。零依赖，
Node 与浏览器都能用。schema 以 geom-rs 的
[`geom-core` v1](https://github.com/zhuoju36/geom-rs/blob/main/docs/schema.md)
为准，字段 / 错误码逐项对齐。

## 对外 API

| 能力 | 入口 |
|---|---|
| 类型 | `BioGeomBrep` / `BioGeomSurface` / `BioGeomCurve` / `BioGeomTrim` / … |
| 校验 | `validateBrep(value)`、`validateBrepDocument(value)`（**不抛异常**，返回问题清单） |
| 序列化 | `serializeBrepDocument(brep)`、`parseBrepDocument(value)` / `parseBrepDocumentJson(text)` |
| 3dm 互转 | `brepFromThreeDmRecord(record)`、`brepToThreeDmRecord(brep)` |
| 摘要 | `brepCounts(brep)`、`brepBounds(brep)`（顶点 + 控制点保守包围盒） |

## 3dm 互转的两条路径

- **完整拓扑**（`--breps-topology`）：`topology` 索引表 → `edges/vertices/shells`
  齐全、`flags.topologyComplete=true`；
- **旧 faces-only**：嵌套 face → loops → trims，曲线内联；`edges/vertices/shells`
  为空、`topologyComplete=false`。写回时同样走两条路径（完整拓扑同时输出旧
  `faces` 与新 `topology`）。

方向约定与 geom-core 一致：`topology.edges[].domain` 按 edge 方向排列（递减 =
相对曲线反向），`topology.trims[].reversed` 是 `m_bRev3d`；中性层 `Trim.reversed`
统一成“相对曲线参数方向”，导入时异或 edge 递减方向、回写时再异或回去。

**有理曲线/曲面**：3dm sidecar 的 `poles` 是 OpenNURBS 齐次坐标（含权），中性层
`controlPoints` 是欧氏坐标；导入除以权、回写乘以权。这是本包与 geom-core 现有
Rust 导入器的一个已知差异（Rust 侧当前直接取 `poles`，在 rational 夹具上会偏；
本包按 OpenNURBS 语义处理，并用往返测试锁住）。

## 与文档层（`bio-geo`）的边界

本包只描述几何（无 id / layer / style / 文档版本）。`bio-geo` 的
`GeoBrepDef` 把本包 `BioGeomBrep` 嵌进文档对象：

```ts
interface GeoBrepDef {
  kind: 'brep'
  id: string
  layerId: string
  brep: BioGeomBrep
  mesh?: { positions: number[]; indices: number[] }
  bounds: { min: Vec3; max: Vec3 }
  topologyComplete: boolean
  style?: GeoStyle
}
```

文档版本**不升版**：`brep` 是加法式新 kind，复用 `sf-` 前缀与 `surface`
计数器；不含 brep 的旧 v5 文档完全不受影响。旧客户端读到含 brep 的新文档会
报未知 kind——项目未上线，按“客户端与服务端同版本发布”处理，不做版本迁移。
`polysurface` 保留原样（OCCT BRep 字节 + 拓扑 + 网格），与 `brep` 并存：
- 3dm 导入（M1-B2 起默认）→ 中性 `brep`；
- 旧 OCCT 重建路径（`brepFallback:'occt'`）与既有多重曲面编辑 → `polysurface`；
- 3dm 导出时 `brep` 走原生 `--write-brep-json`，`polysurface` 仍按三角网格导出。

## 校验

`validateBrep` 覆盖：索引范围、NURBS 次数/结点数/权、容差正数、trim→edge
曲线一致、环非空/不重复、面 outer 唯一、shell 覆盖与 `flags.closed/solid`
一致性、环闭合（端点来源优先级与 geom-core 相同）。不做几何求值（trim 是否
真在曲面上、自交等）。畸形输入（`null`/`NaN`/未知 kind/非数组）**报问题并
继续**，不抛 `TypeError`。

## 测试

```bash
node --test packages/bio-geom/src/*.test.ts
tsc --noEmit -p packages/bio-geom/tsconfig.test.json
```

夹具 `test/fixtures/brep-topology.json` 与 `brep-faces-only.json` 来自 geom-rs
的 golden fixture（同一个真实 3dm Brep），覆盖两条导入路径与回写往返。
