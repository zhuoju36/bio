# ADR-0063：geom-rs 数据格式与 sidecar 协议两阶段演进

状态：已实施（阶段一 + 阶段二路线 A BIOF 二进制帧；2026-12-15 回写）
日期：2026-12-11  
影响：`geom-rs`（`geom-core`、`geom-mesh`、`geom-ops`、`geom-sidecar`、`docs/schema.md`）、`bio`（`bio-geom`、`bio-geom-kernel`、`bio-solid`）

## 背景

在完成 M0–M6 与协议 §9/§10/§11 接线后，当前 `geom-rs` 与 `bio` 之间的几何数据格式与 `geom-sidecar` 协议因历史兼容性（3dm 旧行、不修改 `Face`/`Curve` 结构体字面量、渐进接入子内核）形成了明显的不优雅与性能浪费：

1. **快照与链式载荷双重编码、口径分裂**：
   - `geom-ops::snapshot`（`geom-brep@1`）把 `Brep` 序列化成 JSON 字符串后塞进外层 JSON 的字符串字段 `data`（JSON 内嵌转义 JSON 文本）；
   - `brep.restore` 读取 `data` 文本，而 `brep.chain` 的 `brep` 底步骤却要求 `dataBase64`（JSON → UTF-8 → Base64）；
   - `capture` 默认附带 `edges` 折线采样与 `faceTriangleCounts` 逐面三角化统计，而渲染网格还要在 `bio` 侧再发起一次 `tessellate`。
2. **`Brep` 平行补丁表与冗余字段**：
   - `Brep` 中存在 `face_attributes`（平行于 `faces`）和 `curve_attributes`（平行于 `curves`）两张平行表，带来同步校验负担；
   - `TrimHistory` 内冗余保存 `natural_domain`，`Trim` 同时保留旧 3dm 行字段（`start`/`end`）与完整拓扑字段。
3. **网格输出按面克隆且为嵌套 JSON 数组**：
   - `geom-sidecar` 的 `tessellate` 为得到 `faceOfTriangle`，对每个面 `body.clone()` 后单独调用 `geom_mesh::tessellate` 再拼装，造成无谓内存拷贝、跨面顶点未焊接与体积膨胀；
   - `positions` / `normals` / `indices` 以嵌套二维 JSON 数组传输。
4. **`--model` 会话五套命名空间与重复 op**：
   - `Session` 分离维护 `bodies` / `breps` / `surfaces` / `shapes` / `curves` 五套表，使 `bio-geom-kernel` 不得不按 ID 前缀分发 `tessellate` / `surface.tessellate` / `shape.tessellate` / `brep.tessellate` 及 `body.raycast` / `shape.raycast`，且 `body` 响应缺 `faceCount` 与 `edges`。

直接一次性推翻重写并切换二进制 IPC / 原生绑定会同时改动数据模型、协议解析、Node 适配层与测试夹具，风险过高。

## 决策

采用**两阶段演进**路线，先理顺模型与协议语义，再替换传输载体：

### 阶段一：轻量整理（保留 NDJSON 通信壳，统一内部模型与协议口径）

1. **`Brep` 核心结构内聚（`v2` schema，向后兼容读取 v1）**
   - 将 `FaceAttributes` 字段（`natural_domain` / `trim_history`）内聚进 `Face`，将 `CurveAttributes` 字段（`source_domain`）内聚进 `Curve`（均 `#[serde(default, skip_serializing_if)]`），消除 `face_attributes` / `curve_attributes` 平行表；
   - 去除 `TrimHistory.natural_domain` 重复字段；
   - 3dm 旧无拓扑行的兜底归一化收敛在 `geom_core::io::three_dm` 导入边界；反序列化提供 v1 平行表兼容迁移读入，写出使用内聚结构。
2. **快照格式收敛（`geom-brep@2`，过渡期兼容 `geom-brep@1`）**
   - `brep.capture` / `brep.restore` / `brep.chain` 统一使用单一结构化载荷格式，消除 `data` 转义 JSON 字符串与 `dataBase64` 的口径分裂；
   - 拓扑摘要（`edges` 折线、`faceTriangleCounts`）改为按需开关（`includeSummary`），解耦“几何状态快照”与“渲染/摘要采样”。
3. **`geom-mesh` 原生输出 `faceOfTriangle` 与扁平网格协议**
   - 在 `geom-mesh` 单次三角化管线内直接记录并输出每个三角形的所属面索引（`face_of_triangle`），消除 `geom-sidecar` 中“逐面 `body.clone()` + 拼接”的浪费；
   - 统一 `tessellate` 响应结构（补齐 `faceCount` 与一致的 `edges` 口径），支持一维扁平数组传输以压缩文本体积与解析开销。
4. **`--model` 会话统一对象句柄与算子入口**
   - 内部将五张分离表收敛为统一几何对象表（`Handle -> GeometryObject`），提供统一的 `tessellate` / `raycast` / `dispose` 入口（按对象自身类型分发，不再用字符串前缀猜测）；旧 `surface.*` / `shape.*` / `brep.*` / `body.*` 特定变体名称作薄兼容别名逐步退场。

### 阶段二：高性能演进（基于阶段一干净契约，按性能瓶颈二选一或并行演进）

在阶段一完成后，跨边界已收敛为“统一句柄 + 扁平 TypedArray 友好数组 + 结构化快照”，阶段二只替换传输层：

- **路线 A（二进制流式 IPC，保持进程隔离）**：`geom-sidecar` 增加长度前缀二进制帧协议（如 MessagePack / `bincode` 请求头 + 原始 `f32`/`u32` 网格二进制块），快照落盘使用紧凑二进制序列 + 单次 Base64，彻底消除文本浮点格式化/解析瓶颈。
- **路线 B（`napi-rs` 进程内原生绑定）**：将阶段一整理后的统一句柄与算子直接编译为 Node N-API 模块，网格直接返回零序列化 `Float32Array` / `Uint32Array`，绕开 stdio 管道拷贝；`geom-sidecar` 退化为纯 CLI/批处理工具。

## 理由

1. **关注点分离，风险可控**：阶段一不改变进程部署模型与外部 CLI 运行方式，改动集中在模型内聚、去除按面克隆和统一协议字段；阶段二只改传输壳，不返工业务语义。
2. **消除立即瓶颈**：去掉 `tessellate` 的按面 `body.clone()` 与重复顶点构建，在保留 NDJSON 调试可读性的同时即可带来立竿见影的性能与内存收益。
3. **适配层天然隔离**：`bio` 侧已有 `bio-geom` 与 `bio-geom-kernel` 封装协议细节，阶段一先清理胶水代码，阶段二可对上层业务透明切换。

## 被否方案

- **一次性重做并直接切换为二进制/N-API**：同时引入 schema 变更、内存管理与构建链复杂度，难以定位回归问题，否。
- **永久维持现状，只在外层打补丁**：`Brep` 平行表、按面克隆三角化以及五套命名空间前缀猜测会持续增加后续功能与维护成本，否。

## 后果

- `geom-rs` 进入阶段一改造：`geom-core`、`geom-mesh`、`geom-ops`、`geom-sidecar` 与 `docs/schema.md` 陆续更新并保持现有测试通过；
- `bio` 侧 `bio-geom-kernel` / `bio-solid` 随之平滑简化胶水路由与编码适配，并保留对 `geom-brep@1` 的过渡读取支持；
- 阶段二启动时机由大网格与高频交互的实测 profile 决定，不再受制于历史文本格式包袱。

## 关联

- [ADR-0060](0060-brep-kernel-openNURBS-storage.md)（几何内核总体架构）
- [ADR-0061](0061-typed-curve-storage.md)（类型化曲线存储）
- `geom-rs/docs/schema.md`
- `geom-rs/docs/adr/0001-format-and-protocol-two-stage-evolution.md`
