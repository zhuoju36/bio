# ADR-0058：BIM 查看套件（`bim` profile）——本地宿主的只读 IFC 视图

- **状态**：实施中（M0–M2 主体及项目/碰撞已落地；M2 剖切、M3 AI 只读工具/IDS 待做；2026-12-15 回写）
- **日期**：2026-12-04
- **影响**：新增 profile、新增 5 个包、新增依赖 `web-ifc`、AI 工具面、许可证表

---

## 背景

用户需要一个新的专业套件：**只做 IFC 文件的渲染与查看**，不做建模、不做求解。
现有的 `modeling` / `arch-scheme` 套件是"原生几何建模"，数据真相是平台自己的
几何文档；IFC 查看的真相是**外部文件**，两者不能共用文档模型。

`docs/adr/0003-ifc-as-exchange-view.md` 已定：IFC 是**交换视图**，不是项目真相。
因此本套件**不把 IFC 写进 `ProjectDocumentV7`**，不派生、不求解、不撤销。

**范围决定（2026-12-04 用户裁决）**：先做**完整版本地宿主**形态；浏览器纯静态
形态（无 Node 宿主）暂不做。将来若要做，只需新增一个解析适配器，不改本文其余决策。

---

## 决策

### 1. 新增 profile `bim`

- `examples/bio-demo-web/src/profiles.ts` 增加 `BIM_PROFILE`；
- `packages/bio-cli/src/args.ts` 的 `SUPPORTED_PROFILES` 增加 `bim`；
- 插件集合：`bio-plugin-command`（可选）、`bio-plugin-viewport`、`bio-plugin-ifc`、
  `bio-plugin-bim`、`bio-plugin-files`、`bio-plugin-ai`；
- **不装** `bio-plugin-cad3d`、`bio-plugin-struct*`、`bio-draft`。

### 2. 包边界

| 包 | 层 | 职责 | 禁止依赖 |
|---|---|---|---|
| `bio-ifc` | 契约 | IFC 只读模型类型、`IfcParser` 接口、诊断、几何 chunk 形状 | three / DOM / Node fs |
| `bio-ifc-webifc` | 适配器 | `web-ifc`（WASM）→ `bio-ifc` 类型；单位/georef 归一；Worker 无关 | three / DOM |
| `bio-bim-view` | 纯逻辑 | 空间树构建、可见性/隔离/楼层过滤、按属性着色规则、选择集 | three / DOM |
| `bio-plugin-ifc` | host 插件 | `/api/ifc/*`：open / summary / tree / element / properties / geometry | three |
| `bio-plugin-bim` | client 插件 | 树 + 属性 + 显示控制 + `SceneProvider` | —— |
| `bio-bundle-bim` | base bundle | profile 清单（单一事实来源） | —— |

### 3. 解析与传输

- 解析在 **host（Node）侧**用 `web-ifc`：可流式、可落盘缓存、可无痛替换
  `ifcopenshell` sidecar（LGPL）；
- 客户端通过 `GET /api/ifc/geometry?offset&limit` 拉**二进制 chunk**，
  不把 IFC 实体表塞给浏览器；
- **不做** `IfcSource` 抽象（YAGNI）：解析入口收敛在 `bio-ifc-webifc` 一个模块，
  将来要浏览器形态时只新增一个适配器实现，`bio-plugin-bim` 不用改。

### 4. 只读约束

- 无编辑命令、无撤销、不写文档、不派生分析模型；
- 视图状态（可见性、着色、剖切、选择）是**会话状态**，不落盘；
- AI 只提供只读工具：`bim.list_elements` / `bim.get_element` /
  `bim.isolate_storey` / `bim.color_by_property` / `bim.measure`。

### 5. 许可证

- `web-ifc` 为 **MPL-2.0**（ADR-0004 已核实）：**不修改其源码**即可商用；
- 新增依赖必须同步 `docs/adr/0004-license-constraints.md` 的表格；
- **禁止** `xeokit`（AGPL）。

### 6. 大模型策略

- 按楼层惰性拉几何；
- 重复构件用 `InstancedMesh`，静态部分按楼层合并；
- 客户端 LRU 释放不可见楼层；三角预算超限时降级为包围盒并如实报告；
- 大坐标：读取 `IfcMapConversion` / 场地坐标后**原点重定**，避免 float32 抖动。

---

## 里程碑

| 阶段 | 交付 | 验收 |
|---|---|---|
| M0 | `bio-ifc` 契约、`web-ifc` 适配器、最小 IFC fixture、解析测试 | 打开 IFC4 fixture：schema/单位/楼层/构件数正确，几何 chunk 非空 |
| M1 | `bio-plugin-ifc` 路由 + `bio-plugin-bim` 最小 UI（树/属性/视口） | 网页打开 fixture：树正确、可选中、属性可读 |
| M2 | 大模型：流式、实例化、LRU、楼层隔离、剖切、搜索 | 50 MB 文件可交互；显存峰值有上限 |
| M3 | profile/bundle/CLI 接入、AI 只读工具、IDS 校验（复用 `bio-core/ifc-profile`） | `npx bio --profile bim` 启动；AI 手册覆盖新工具 |

---

## 后果

- 新增一条与结构/建模并列的专业线，但**不共享文档模型**——这是 IFC 的本质决定的；
- 平台多一个 `--profile bim` 入口，AI 工具面增加 5 个只读工具；
- 若将来做浏览器静态形态，只需加 `bio-ifc-browser` 适配器与静态 boot，不推翻本 ADR。
