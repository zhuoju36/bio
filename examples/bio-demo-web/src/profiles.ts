import { ARCH_MASS_ADDON } from '@building-in-one/bio-bundle-addon-arch-mass'
import { composeBundles } from '@building-in-one/bio-bundle'
import { METRICS_ADDON } from '@building-in-one/bio-bundle-addon-metrics'
import { SITE_ADDON } from '@building-in-one/bio-bundle-addon-site'
import { SUNLIGHT_ADDON } from '@building-in-one/bio-bundle-addon-sunlight'
import { ARCH_SCHEME_BUNDLE } from '@building-in-one/bio-bundle-arch-scheme'
import type { BioProfile } from '@building-in-one/bio-core'

/**
 * 演示用的专业 profile。
 *
 * 按 [ADR-0012](../../../docs/adr/0012-discipline-profiles.md)：
 * **同一二进制，不同 profile 得到不同工作环境。**
 *
 * CAD 基线 bundle **不再是每个 profile 的公共底座**：struct 只装结构工作台
 * 与 AI 助手（没有图纸视口、`cad.*` 工具、`/api/draft/*`），需要图纸编辑时
 * 切到 `cad-only`；`arch-scheme` 装三维 CAD 与 AI 助手，同样没有 2D 图纸。
 * 三个 profile 是**并列的**工作环境，不是"基线 + 专业"再分层。
 */

/** CAD 基线：只被 `cad-only` 装配（ADR-0011 的"零号专业"）。 */
const CAD_BASELINE = {
  bundle: '@building-in-one/bio-bundle-cad',
  manifests: [
    {
      id: 'bio-plugin-cad',
      entry: '@building-in-one/bio-plugin-cad',
      name: '图纸',
      trustLevel: 'official' as const,
      provides: ['cad'],
      capabilities: ['cad.read', 'cad.write'],
      client: './client/index.js',
    },
  ],
}

/**
 * 命令运行时（P342 / ADR-0070 M2）：**cad-only / modeling / struct 显式装配**。
 *
 * 薄插件只负责 capability + 「命令」dock 标签的生命周期；命令语义在
 * `@building-in-one/bio-command`，执行在各专业的 `CommandProvider`。放在
 * 专业层之前，客户端模块先装出 `api.commands` 的消费方，专业插件后装时注册
 * provider 即出现标签——顺序反过来也能工作（服务在 app.js 建立），但先装
 * 命令插件让「没有 provider 就没有空 tab」在首屏最直观。
 *
 * **不放进 arch-scheme / bim**：arch-scheme 的 3D 命令栏仍由
 * `bio-plugin-cad3d` 自己的 provider 提供（base bundle 里已含 command 层，
 * 由 `bio-bundle-arch-scheme` 管，不在本文件重复）；bim 没有命令 provider。
 *
 * struct 从 ADR-0070 M2 起装配：`bio-plugin-struct` 注册 `id:'struct'` 的
 * provider（AX/AXP/AXA/AXD/AXLS），因此不会再得到空命令坞。
 */
const COMMAND_LAYER = {
  bundle: '@building-in-one/bio-bundle-command',
  manifests: [
    {
      id: 'bio-plugin-command',
      entry: '@building-in-one/bio-plugin-command',
      name: '命令运行时',
      trustLevel: 'official' as const,
      capabilities: ['bio.command.dock'],
      client: './client/index.js',
    },
  ],
}

/**
 * 三维视口薄插件（Phase 6）：**需要三维视口的 profile 显式声明**。
 *
 * 它只声明 `viewport3d` 能力并提供 `ctx.viewport3d`（默认 DPR/循环策略、
 * host 工厂、provider 注册入口）；不注册 Ribbon/面板，视口实现仍在
 * `@building-in-one/bio-viewport` 库。
 *
 * 为什么是可选层而不是专业插件的硬依赖：struct / CAD3D 继续直接 import
 * 内核库，薄插件缺席时视口照常工作（"库可用即可"的回退）。禁用本插件时，
 * 装配不失败，只是 `viewport3d` 能力变为 false，专业客户端会给降级提示。
 *
 * 不放进 `cad-only`：二维图纸不需要三维视口；能力表应如实反映装配。
 */
const VIEWPORT_LAYER = {
  bundle: '@building-in-one/bio-bundle-viewport',
  manifests: [
    {
      id: 'bio-plugin-viewport',
      entry: '@building-in-one/bio-plugin-viewport',
      name: '三维视口',
      trustLevel: 'official' as const,
      provides: ['viewport3d'],
      capabilities: ['viewport3d'],
      client: './client/index.js',
    },
  ],
}

/**
 * AI 助手：与 CAD / 结构平行的一层插件。
 *
 * 对 CAD 只有**软依赖**（ADR-0016 §六）：没有图纸能力时 AI 插件照常加载，
 * 只是会说"当前没有图纸能力"，而不是消失或给假按钮。
 *
 * 因此这里**不写** `recommends: ['bio-plugin-cad']`：软依赖缺失本来就不阻止
 * 装配，写进清单只会让 struct profile 的装配报告多一条"缺 bio-plugin-cad"
 * 降级噪声，而 struct **故意**不装 CAD。AI 面板自己按客户端注册表 / 服务端
 * 工具表合并可用工具，CAD 缺席时自然只剩服务端结构工具。
 *
 * 注意：`arch-scheme` **不再复用**这个常量——它的 AI 层来自官方 base bundle
 * （P230）。两处内容必须一致，由 `profile-bundle.test.ts` 钉住。
 */
const AI_LAYER = {
  bundle: '@building-in-one/bio-bundle-ai',
  manifests: [
    {
      id: 'bio-plugin-ai',
      entry: '@building-in-one/bio-plugin-ai',
      name: 'AI 助手',
      trustLevel: 'official' as const,
      provides: ['ai'],
      capabilities: ['ai.chat'],
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-speech',
      entry: '@building-in-one/bio-plugin-speech',
      name: '语音识别',
      trustLevel: 'official' as const,
      provides: ['speech'],
      capabilities: ['ai.speech'],
    },
  ],
}

/** 文件管理器清单：struct 与 bim 都装它，抽出来避免两处字段漂移。 */
const FILES_MANIFEST = {
  id: 'bio-plugin-files',
  entry: '@building-in-one/bio-plugin-files',
  name: '文件管理器',
  trustLevel: 'official' as const,
  // 纯客户端面板插件：服务端不注册任何能力，数据来自 server.ts 的只读
  // `/api/workspace/files`。不声明 provides/capabilities——它不向其它插件
  // 承诺服务面，也不改变任何文档/求解行为。
  client: './client/index.js',
}

/**
 * 结构专业的装配层（ADR-0017 §四 / §十）。
 *
 * 求解链路已经迁到工作台：**装配根（workbench）+ 求解器（femrs）**
 * 并列，各自只登记自己的能力。装载顺序不是部署方的隐式责任——
 * 求解器 `inject` workbench 提供的注册表，由 cordis 等注册表就绪；
 * 清单里的 `requires` 只让装配报告在缺根时如实失败，而不是装出一个算不了的组合。
 *
 * 多高层特化（`bio-plugin-struct-multistory`）**不在默认 struct profile 里**：
 * 它是可选官方 Addon（`@building-in-one/bio-bundle-addon-struct-multistory`），
 * 由 `BIO_SUITES_DIR` 叠加到内置 struct base；卸载后恢复纯净结构工作台（ADR-0085）。
 *
 * 旧 `bio-plugin-struct` **没有消失**，但只剩提取（以及它自带的客户端面板）：
 * 按 ADR-0017 §四，提取规则属于特化能力，其契约（`extractor`）尚未落地，
 * 所以暂时留在旧插件里。它**曾经**还挂着 `derive` / `solve`，
 * 那两个方法已在 T7c 删除——派生归 `StructModelStore`，求解归 `ctx.structAnalysis`。
 */
const STRUCT_LAYER = {
  bundle: '@building-in-one/bio-bundle-struct',
  manifests: [
    {
      id: 'bio-plugin-struct-workbench',
      entry: '@building-in-one/bio-plugin-struct-workbench',
      name: '结构工作台',
      trustLevel: 'official' as const,
      // 装配根一次提供四张表/编排服务；能力插件只 inject + register。
      provides: ['structSolvers', 'structSpecializations', 'structMetrics', 'structAnalysis'],
      capabilities: ['struct.analysis'],
      // 只读工作台面板（模型树 / 属性 / 工况树 / 结果）。数据由应用宿主经
      // `/api/struct/state` + `/api/struct/events` 桥接，见 server.ts 与
      // public/struct-workbench-bridge.js。
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-library-cn',
      entry: '@building-in-one/bio-plugin-library-cn',
      name: 'GB 常用材料/截面库',
      trustLevel: 'official' as const,
      // 默认装配：材料/截面定义对话框可直接“从库导入”GB 常用条目。
      requires: ['bio-plugin-struct-workbench'],
    },
    {
      id: 'bio-plugin-struct-solver-femrs',
      // 求解器包没有默认导出，清单 entry 统一要求默认导出组件，
      // 所以经应用侧的一行适配入口装配（见 src/femrs-plugin.ts）。
      entry: import.meta.url.endsWith('.ts')
        ? './src/femrs-plugin.ts'
        : './dist/src/femrs-plugin.js',
      name: 'femrs 求解器',
      trustLevel: 'official' as const,
      provides: ['structSolvers'],
      capabilities: ['struct.solve'],
      requires: ['bio-plugin-struct-workbench'],
    },
    {
      id: 'bio-plugin-struct',
      entry: '@building-in-one/bio-plugin-struct',
      name: '结构（提取）',
      trustLevel: 'official' as const,
      provides: ['struct'],
      // 求解能力已迁走；这里只保留图纸提取，避免能力标签继续暗示"它负责求解"。
      capabilities: ['struct.extract'],
      client: './client/index.js',
      // 提取规则只消费 `DraftDocument`（bio-struct-from-draft 是纯函数），
      // 不依赖 CAD 插件本身；struct profile 故意不装 CAD，所以**不声明**
      // `recommends: ['bio-plugin-cad']`，否则装配报告会长期挂一条降级噪声。
      // 需要从图纸开始建模时切到 cad-only / 带 CAD 的 profile，`/api/draft/extract`
      // 在 struct 下会明确回 503（缺图纸能力），手工建模不受影响。
    },
    {
      id: 'bio-plugin-struct-tools',
      entry: '@building-in-one/bio-plugin-struct-tools',
      name: '结构工具表',
      trustLevel: 'official' as const,
      // 只登记工具（ADR-0016），不提供业务服务：依赖编排服务，不依赖求解器。
      // 前端经 `/api/tools` 看到它登记的工具，不直接 import 这个包。
      requires: ['bio-plugin-struct-workbench'],
      capabilities: ['struct.tools'],
    },
    {
      id: 'bio-plugin-norm-cn',
      entry: '@building-in-one/bio-plugin-norm-cn',
      name: '中国建筑规范验算',
      trustLevel: 'official' as const,
      // 整体指标（层间位移角等）与 GB 组合生成器（gb50068-auto）；只登记进
      // workbench 的注册表，不写文档（ADR-0018）。
      capabilities: ['struct.norm-cn'],
      requires: ['bio-plugin-struct-workbench'],
    },
    {
      id: 'bio-plugin-norm-cn-combinations',
      // norm-cn 的组合生成器与验算插件同包、以命名导出提供；应用侧 adapter 补
      // 默认导出（与 femrs 求解器同一模式）。只依赖 workbench 的
      // `structCombinationGenerators` 槽位（ADR-0020）。
      entry: import.meta.url.endsWith('.ts')
        ? './src/norm-cn-combinations-plugin.ts'
        : './dist/src/norm-cn-combinations-plugin.js',
      name: '规范荷载组合生成器',
      trustLevel: 'official' as const,
      capabilities: ['struct.norm-cn.combinations'],
      requires: ['bio-plugin-struct-workbench'],
    },
    {
      id: 'bio-plugin-steel-design',
      entry: '@building-in-one/bio-plugin-steel-design',
      name: '钢结构设计',
      trustLevel: 'official' as const,
      // 只提供设计参数/验算服务（sidecar 不写基础文档）；读 workbench 的只读结果。
      provides: ['steelDesign'],
      capabilities: ['struct.steel-design'],
      requires: ['bio-plugin-struct-workbench'],
      // 共享 Ribbon「构件设计」页签的钢结构分组 + 结果对话框（不注册右栏面板）；禁用后客户端模块不加载。
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-concrete-design',
      entry: '@building-in-one/bio-plugin-concrete-design',
      name: '混凝土设计',
      trustLevel: 'official' as const,
      // 只提供设计参数/验算服务（sidecar 不写基础文档）；读 workbench 的只读结果。
      provides: ['concreteDesign'],
      capabilities: ['struct.concrete-design'],
      requires: ['bio-plugin-struct-workbench'],
      // 共享 Ribbon「构件设计」页签的混凝土分组 + 结果对话框（不注册右栏面板）；禁用后客户端模块不加载。
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-aluminum-design',
      entry: '@building-in-one/bio-plugin-aluminum-design',
      name: '铝合金设计',
      trustLevel: 'official' as const,
      // 只提供设计参数/验算服务（sidecar 不写基础文档）；读 workbench 的只读结果。
      provides: ['aluminumDesign'],
      capabilities: ['struct.aluminum-design'],
      requires: ['bio-plugin-struct-workbench'],
      // 共享 Ribbon「构件设计」页签的铝合金分组 + 结果对话框（不注册右栏面板）；禁用后客户端模块不加载。
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-timber-design',
      entry: '@building-in-one/bio-plugin-timber-design',
      name: '木结构设计',
      trustLevel: 'official' as const,
      // 只提供设计参数/验算服务（sidecar 不写基础文档）；读 workbench 的只读结果。
      provides: ['timberDesign'],
      capabilities: ['struct.timber-design'],
      requires: ['bio-plugin-struct-workbench'],
      // 共享 Ribbon「构件设计」页签的木结构分组 + 结果对话框（不注册右栏面板）；禁用后客户端模块不加载。
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-struct-drawings',
      entry: '@building-in-one/bio-plugin-struct-drawings',
      name: '结构制图',
      trustLevel: 'official' as const,
      // 导出型工具：Ribbon「绘图」页签 +「结构体系构成图」/「结构三视图」
      // 对话框。只读 `/api/struct/document.json` 并在浏览器内生成/下载 A3
      // SVG/DXF/PNG，不注册服务端能力、不写项目文档。缺工作台时没有文档可读，
      // 因此声明硬依赖（装配报告可读，而不是点了才 409）。
      requires: ['bio-plugin-struct-workbench'],
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-struct-material-takeoff',
      entry: '@building-in-one/bio-plugin-struct-material-takeoff',
      name: '结构材料统计',
      trustLevel: 'official' as const,
      // 只读派生当前项目文档的材料汇总/明细：Ribbon「构件设计 → 材料」+
      // 非模态对话框 + `/api/struct/material-takeoff` + 三类 AI 工具。不写
      // 文档、不要求求解（因此不放按结果状态禁用的「结果」页）；缺工作台时
      // 没有文档可读，因此声明硬依赖。
      requires: ['bio-plugin-struct-workbench'],
      client: './client/index.js',
    },
    {
      id: 'bio-plugin-struct-quantity-takeoff',
      entry: '@building-in-one/bio-plugin-struct-quantity-takeoff',
      name: '结构工程量统计',
      trustLevel: 'official' as const,
      // 独立 Ribbon「工程量」页签：按编组统计构件内/外表面积、体积、重量与质量；
      // 非模态对话框 + `/api/struct/quantity-takeoff` + 三类 AI 工具。只读派生，
      // 不写文档、不要求求解；缺工作台时没有文档可读，因此声明硬依赖。
      requires: ['bio-plugin-struct-workbench'],
      client: './client/index.js',
    },
    FILES_MANIFEST,
  ],
}

/**
 * 结构专业：**不装 CAD 插件**。
 *
 * 结构工作台有自己的 3D 视口与 `/api/struct/*` 服务，求解 / 验算 / 工况树
 * 都不经过 CAD。装 CAD 只会额外带来 15 个 `cad.*` 工具、图纸视口面板与
 * `/api/draft/*` 能力，对结构设计是噪声。需要图纸编辑或从图纸提取时切到
 * cad-only（或将来按需加载 CAD 的 profile）。
 */
export const STRUCT_PROFILE: BioProfile = {
  id: 'struct',
  name: '结构设计',
  description: '结构工作台（femrs 求解）+ AI 助手 + 三维视口；不含 CAD / 图纸插件；多高层可选 Addon 按需叠加',
  // 层顺序与 `modeling` 一致：AI → 命令运行时 → 三维视口 → 专业层。
  // 命令薄插件先装，`bio-plugin-struct` 后装时 `registerProvider` 触发
  // 「命令」标签出现（没有 provider 就不留空 tab）；视口薄插件在结构层之前
  // 让能力声明可审计，顺序本身不是硬依赖。
  layers: [AI_LAYER, COMMAND_LAYER, VIEWPORT_LAYER, STRUCT_LAYER],
}

/**
 * IFC 查看（ADR-0058）：**宿主解析 + 浏览器渲染**的只读套件。
 *
 * `bio-plugin-ifc` 提供 `/api/ifc/*` 会话（Node 侧 web-ifc），
 * `bio-plugin-bim` 提供客户端面板与 `SceneProvider`。两者必须一起装：
 * 只有解析器时没有界面，只有界面时所有请求都 503。`requires` 让它成为
 * 装配报告里可读的硬依赖，而不是运行时才发现。
 *
 * 不含 CAD / 结构 / 图纸：IFC 是外部文件的交换视图，不是项目文档（ADR-0003）。
 * 也不含命令运行时：BIM 没有 2D 命令坞，装了只会多一个空标签。
 */
const IFC_LAYER = {
  bundle: '@building-in-one/bio-bundle-bim',
  manifests: [
    {
      id: 'bio-plugin-ifc',
      entry: '@building-in-one/bio-plugin-ifc',
      name: 'IFC 解析',
      trustLevel: 'official' as const,
      // 服务端槽位：`ctx.ifc`（一次一个会话）。客户端不直接用它。
      provides: ['ifc'],
      capabilities: ['ifc.read', 'ifc.geometry'],
    },
  ],
}

const BIM_LAYER = {
  bundle: '@building-in-one/bio-bundle-bim',
  manifests: [
    {
      id: 'bio-plugin-bim',
      entry: '@building-in-one/bio-plugin-bim',
      name: 'BIM 查看',
      trustLevel: 'official' as const,
      // 客户端能力：树/属性/视口/功能区。宿主侧没有服务，provides 只用于
      // 装配报告与依赖表达（客户端模块从 `/plugins/<id>/` 静态下发）。
      provides: ['bim'],
      capabilities: ['bim.view'],
      client: './client/index.js',
      requires: ['bio-plugin-ifc'],
    },
  ],
}

/**
 * BIM 查看 profile：AI（可选）+ 三维视口 + IFC 解析 + BIM 界面 + 文件面板。
 *
 * 层顺序：先声明视口能力，再装解析器，最后装消费它的客户端插件。
 * AI 对具体专业只有软依赖，没有 BIM 工具时也能如实说明（M3 才接只读工具）。
 */
export const BIM_PROFILE: BioProfile = {
  id: 'bim',
  name: 'BIM 查看',
  description: '只读查看 IFC：模型树 / 属性 / 三维视口；不做建模、荷载与求解',
  layers: [
    AI_LAYER,
    VIEWPORT_LAYER,
    IFC_LAYER,
    BIM_LAYER,
    { bundle: '@building-in-one/bio-bundle-files', manifests: [FILES_MANIFEST] },
  ],
}

/** 只装 CAD，不装任何专业。 */
/** 只装 CAD、命令运行时与 AI。 */
export const CAD_ONLY_PROFILE: BioProfile = {
  id: 'cad-only',
  name: '二维绘图',
  description: '不装专业插件时的 2D 图纸编辑器',
  // 工作区（文件管理器）是跨套件共用工具：2D 绘图也装，左栏与图层并列。
  layers: [
    COMMAND_LAYER,
    CAD_BASELINE,
    { bundle: '@building-in-one/bio-bundle-files', manifests: [FILES_MANIFEST] },
    AI_LAYER,
  ],
}

/**
 * 建筑方案：**由官方 base bundle 组合**（P230）。
 *
 * `@building-in-one/bio-bundle-arch-scheme` 是清单的单一事实来源：层顺序（AI →
 * 三维 CAD）、manifest 字段、描述都在包里；这里只调用通用组合器，不再手写
 * `CAD3D_LAYER` / `ARCH_SCHEME_PROFILE`。官方 profile 与第三方 addon 因此走
 * **同一条组合路径**——官方身份不构成隐式特权。
 *
 * 为什么纳入 AI：方案阶段需要自然语言入口（提问、整理设计意图、后续工具面），
 * 而 AI 插件对具体专业只有软依赖，没有工具时也能如实说明，不会消失或给假按钮。
 *
 * 但 AI **目前没有建筑专用工具**：P8.0 的三维内核虽已合并，`bio-plugin-cad3d`
 * 还没有 AI 工具面（P168 另立）。因此面板只做对话 / 计划，工具为空时如实显示
 * 「没有可调用的工具」，不伪造建模或计算能力。
 *
 * 结构 / CAD2D 仍然不装：方案阶段不做求解与二维图纸。将来若需要「结构反算 /
 * 从实体提取轴网」，会作为 **addon 层**叠到这个 base 上，而不是把结构插件
 * 塞进 base。
 *
 * ADR-0064 M1 起，日照分析 `bio-plugin-sunlight` 作为**官方 addon**
 * （`@building-in-one/bio-bundle-addon-sunlight`）叠在 base 之后；ADR-0065 M0
 * 起，场地规划 `bio-plugin-site` 作为第二个官方 addon
 * （`@building-in-one/bio-bundle-addon-site`）叠在日照之后；ADR-0067 M1
 * 起，经济技术指标 `bio-plugin-metrics` 作为第三个官方 addon
 * （`@building-in-one/bio-bundle-addon-metrics`）叠在场地之后；ADR-0066 M1
 * 起，体块语义 `bio-plugin-arch-mass` 作为第四个官方 addon
 * （`@building-in-one/bio-bundle-addon-arch-mass`）叠在指标之后。为什么不是
 * 塞进 base：`modeling`（纯三维建模）是独立装配，base 里的东西会随
 * `composeBundles({ base: ARCH_SCHEME_BUNDLE })` 自动出现在每个组合里；
 * addon 让"建筑专业能力"显式、可整体卸载，也让第三方 addon 走同一条路径。
 */
const archSchemeComposition = composeBundles({
  base: ARCH_SCHEME_BUNDLE,
  addons: [SUNLIGHT_ADDON, SITE_ADDON, METRICS_ADDON, ARCH_MASS_ADDON],
})
const archSchemeProfile = archSchemeComposition.profile

if (archSchemeProfile === null) {
  // base 组合失败是包数据坏了，不是用户输入问题：启动即失败，日志给出完整诊断。
  throw new Error(
    `arch-scheme base bundle 组合失败：${archSchemeComposition.diagnostics
      .map((diagnostic) => diagnostic.message)
      .join('；')}`,
  )
}

export const ARCH_SCHEME_PROFILE: BioProfile = archSchemeProfile

/**
 * 三维 CAD 层（`arch-scheme` base bundle 的第四层）。
 *
 * 为什么在 demo 里再写一份（而不是读 `ARCH_SCHEME_BUNDLE.layers[3]`）：
 * `modeling` 是**独立的装配**，它的插件组合必须能脱离 `arch-scheme` 的清单
 * 单独演进。这里显式列出 `arch-scheme` base 的第 4 层（三维 CAD），字段与它
 * 逐项相同，由 `profile-bundle.test.ts` 钉住"base 内容一致"这一事实。
 */
const CAD3D_LAYER = {
  bundle: '@building-in-one/bio-bundle-arch',
  manifests: [
    {
      id: 'bio-plugin-cad3d',
      entry: '@building-in-one/bio-plugin-cad3d',
      name: '三维 CAD',
      trustLevel: 'official' as const,
      provides: ['cad3d'],
      capabilities: ['cad3d'],
      client: './client/index.js',
    },
  ],
}

/**
 * 三维建模：与 `arch-scheme` **当前**插件组合相同的 **独立装配**。
 *
 * 为什么不再 `...ARCH_SCHEME_PROFILE` 浅拷贝：`arch-scheme` 是"建筑方案"专业，
 * 它的 addon 层（ADR-0064 M1 起的日照分析 `bio-plugin-sunlight`、ADR-0065 M0
 * 起的场地规划 `bio-plugin-site`、ADR-0067 M1 起的经济技术指标
 * `bio-plugin-metrics`、ADR-0066 M1 起的体块语义 `bio-plugin-arch-mass`，以及
 * 后续的建筑专用能力）会挂在 **arch-scheme
 * 的装配**上。如果 `modeling` 继续浅拷贝它，每加一个建筑专业 addon 都会
 * **自动泄漏**到纯三维建模工作台——用户只是想要一个建模器，却多出日照页签/
 * 气象城市库/建筑规范判定/场地经纬度与真北。
 *
 * 因此这里显式列出层：AI → 命令运行时 → 三维视口 → 三维 CAD。插件/能力
 * 与 `arch-scheme` 的 **base** 逐字段一致，但**组合来源不同**：arch-scheme 的
 * addon（日照分析、场地规划、经济技术指标、体块语义）不会自动进入这里；将来建模工作台
 * 需要什么，必须在本数组里显式加一行。`profile-bundle.test.ts` 用真实 addon
 * 钉住"addon 不泄漏到 modeling"。
 *
 * 若以后需要独立版本节奏，再抽成 `bio-bundle-modeling`（本轮不做，避免为
 * 一个空 bundle 改装配契约）。
 */
export const MODELING_PROFILE: BioProfile = {
  id: 'modeling',
  name: '三维建模',
  description:
    '纯三维建模：AI + 三维 CAD；与建筑方案的 base 一致，不含日照/场地/指标/体块等建筑专业 addon',
  layers: [AI_LAYER, COMMAND_LAYER, VIEWPORT_LAYER, CAD3D_LAYER],
}

/** 全部内置 profile。 */
export const PROFILES: readonly BioProfile[] = [
  CAD_ONLY_PROFILE,
  MODELING_PROFILE,
  ARCH_SCHEME_PROFILE,
  STRUCT_PROFILE,
  BIM_PROFILE,
]

/** 按 id 找 profile。 */
export function findProfile(id: string): BioProfile {
  const profile = PROFILES.find((candidate) => candidate.id === id)
  if (profile === undefined) {
    throw new Error(
      `未知 profile：${id}。可用：${PROFILES.map((p) => p.id).join(' / ')}`,
    )
  }
  return profile
}
