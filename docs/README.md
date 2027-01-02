# BiO 文档导航

本目录区分 **活文档**（当前口径、契约、指南）、**架构决策（ADR）** 与 **历史归档（`archive/`）**。

> **查阅建议**：了解当前系统设计请优先看本页与 [`adr/`](adr/README.md)；阶段交付与早期设计系统记录已迁入 [`archive/`](archive/README.md)，默认仅作历史留痕。

## 一、全局总览与规范

- [ARCHITECTURE.md](ARCHITECTURE.md) — 平台整体分层与核心设计
- [terminology.md](terminology.md) — 统一术语口径（含「结点 / 节点」约定，受 `scripts/check-joint-node-wording.mjs` 校验）
- [adr/](adr/README.md) — 架构决策记录（ADR-0001 ~ ADR-0102）
- [architecture/](architecture/) — 架构专题文档
- [legal/](legal/) — 许可决策、标准数据与发布清单（受 `scripts/check-legal.mjs` 校验）

## 二、结构专业（Struct）

- [struct-model-layers.md](struct-model-layers.md) — 工程文档 / 派生 / 分析 IR 分层
- [struct-data-inventory.md](struct-data-inventory.md) — 结构数据清单
- [struct-persistence-schema.md](struct-persistence-schema.md) — 结构持久化存储 Schema
- [struct-rest-api.md](struct-rest-api.md) — 结构服务端 REST API
- [struct-plugins.md](struct-plugins.md) — 结构插件体系
- [struct-roadmap.md](struct-roadmap.md) — 结构路线图
- [sap2000-parity.md](sap2000-parity.md) — SAP2000 对标口径
- [analytic-internal-forces.md](analytic-internal-forces.md) — 解析内力与跨内荷载
- [frame-stress.md](frame-stress.md) — 框架应力云图
- [result-persistence.md](result-persistence.md) — 求解结果持久化
- [result-view-switching.md](result-view-switching.md) — 结果视图切换
- [time-history-result-retention.md](time-history-result-retention.md) — 时程结果保留策略
- [modal-end-state-stiffness.md](modal-end-state-stiffness.md) — 非线性末态切线模态（下一版本需求）
- [solid-elements.md](solid-elements.md) — 实体单元
- [solve-sidecar.md](solve-sidecar.md) — 求解器 sidecar 协议与运行
- [roadmap-solve-backends.md](roadmap-solve-backends.md) — 求解后端路线图
- [node-coords-taper.md](node-coords-taper.md) — 节点坐标与变截面口径

## 三、CAD / 几何 / BIM

- [cad-base-plugin.md](cad-base-plugin.md) — CAD 基础插件
- [cad-autocad-parity.md](cad-autocad-parity.md) — AutoCAD 命令行对齐
- [cad-refactor.md](cad-refactor.md) — CAD 重构说明
- [geom-kernel-plan.md](geom-kernel-plan.md) — 几何内核计划
- [poly-mesh-rhino-comparison.md](poly-mesh-rhino-comparison.md) — 多边形网格与 Rhino 对照
- [roadmap-rhino-parity.md](roadmap-rhino-parity.md) — Rhino 对标路线图
- [dwg-integration.md](dwg-integration.md) — DWG / DXF 集成
- [native-occt-packaging.md](native-occt-packaging.md) — OCCT 原生打包（受 `scripts/check-native-packaging.mjs` 校验）
- [native-occt-sidecar.md](native-occt-sidecar.md) / [native-occt-k3.md](native-occt-k3.md) — OCCT sidecar
- [ids-profile-guide.md](ids-profile-guide.md) — IFC / IDS Profile 指南

## 四、平台、AI 与工程指南

- [terminology.md](terminology.md) — 术语约定（节点/结点、安装包 / 基础包 / 扩展包 / 配置 / 设置）
- [bundle.md](bundle.md) — 安装包与配置约定
- [plugin-management.md](plugin-management.md) — 插件管理
- [profiles/](profiles/) — Profile（配置）与评估说明
- [coordination-spi.md](coordination-spi.md) — 协同 SPI
- [identity-and-spatial.md](identity-and-spatial.md) — 身份与空间引用
- [file-io-contract.md](file-io-contract.md) — 文件 IO 契约
- [demo-startup.md](demo-startup.md) — Demo 启动说明
- [release-checklist.md](release-checklist.md) — 发布检查清单
- [coverage.md](coverage.md) — 测试覆盖率说明
- [ai-tools/](ai-tools/index.md) — 自动生成 AI 工具手册（`pnpm docs:ai-tools` / `pnpm check:ai-tools`）
- [ai-rules/](ai-rules/) — AI 规则包
- [design-ai-provider-presets.md](design-ai-provider-presets.md) — AI 服务商预设设计
- [design-python-sandbox-pyodide.md](design-python-sandbox-pyodide.md) — Python 沙箱（Pyodide）设计
- [plans/](plans/) — 进行中的专项计划（含 [结构文档 v10：工字型不等翼缘保真](plans/struct-v10-asymmetric-i-section.md)、[结构文档 v10 + Link 能力套件实施契约](plans/struct-link-suite-v10-implementation.md)）

## 五、UI 与视口

- [ui-layer.md](ui-layer.md) / [ui-design-spec.md](ui-design-spec.md) / [ui-shared-components.md](ui-shared-components.md) / [ui-plan.md](ui-plan.md)
- [viewport-provider-architecture.md](viewport-provider-architecture.md) / [viewport-core-migration.md](viewport-core-migration.md) / [viewport-screenshot.md](viewport-screenshot.md)
- [assign-tab.md](assign-tab.md) / [ribbon-assign-tab.md](ribbon-assign-tab.md) / [properties-tabs.md](properties-tabs.md) / [bottom-tables.md](bottom-tables.md) / [selected-results-panel.md](selected-results-panel.md)
- [selection-service.md](selection-service.md) / [model-color-modes.md](model-color-modes.md) / [surface-display.md](surface-display.md)
- [dialog-ux.md](dialog-ux.md) / [dialog-audit.md](dialog-audit.md) / [ui-toast-axes.md](ui-toast-axes.md) / [right-stack-height.md](right-stack-height.md)

## 六、验收与归档

- [acceptance/](acceptance/) — 当前有效的验收清单
- [ui-mockups/real/](ui-mockups/real/README.md) — 界面验收脚本、说明与运行日志（历史留痕较重，按需清理）
- [archive/](archive/README.md) — 历史阶段交付记录（`p*` / `r*` / `delivery-*`）与早期 `design-system-*` 文档

## 新增文档约定

1. **架构决策**写入 `adr/NNNN-*.md` 并更新 `adr/README.md`。
2. **长期有效的契约/指南**放在对应专题目录或根目录，并补充到本页。
3. **阶段性交付/调研记录**请放入 `archive/deliveries/`，不再平铺到 `docs/` 根目录。
