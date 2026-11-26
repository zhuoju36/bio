import type { BioProfile } from '@zhuoju36/bio-core'

/**
 * 演示用的专业 profile。
 *
 * 按 [ADR-0012](../../../docs/adr/0012-discipline-profiles.md)：
 * **同一二进制，不同 profile 得到不同工作环境。**
 * CAD 基线 bundle 进入每个 profile，专业 bundle 叠在它上面。
 */

/** CAD 基线：每个 profile 都含（ADR-0011 的"零号专业"）。 */
const CAD_BASELINE = {
  bundle: '@zhuoju36/bio-bundle-cad',
  manifests: [
    {
      id: 'bio-plugin-cad',
      entry: '@zhuoju36/bio-plugin-cad',
      name: '图纸',
      trustLevel: 'official' as const,
      provides: ['cad'],
      capabilities: ['cad.read', 'cad.write'],
      client: './client/index.js',
    },
  ],
}

/**
 * AI 助手：与 CAD 平行的一层插件。
 *
 * 对 CAD 只有**软依赖**（ADR-0016 §六）：没有图纸能力时 AI 插件照常加载，
 * 只是会说"当前没有图纸能力"，而不是消失或给假按钮。
 */
const AI_LAYER = {
  bundle: '@zhuoju36/bio-bundle-ai',
  manifests: [
    {
      id: 'bio-plugin-ai',
      entry: '@zhuoju36/bio-plugin-ai',
      name: 'AI 助手',
      trustLevel: 'official' as const,
      provides: ['ai'],
      capabilities: ['ai.chat'],
      client: './client/index.js',
      recommends: ['bio-plugin-cad'],
    },
  ],
}

/**
 * 结构专业的装配层（ADR-0017 §四 / §十）。
 *
 * 求解链路已经迁到工作台：**装配根（workbench）+ 求解器（femrs）+ 特化（multistory）**
 * 三者并列，各自只登记自己的能力。装载顺序不是部署方的隐式责任——
 * 求解器与特化都 `inject` workbench 提供的注册表，由 cordis 等注册表就绪；
 * 清单里的 `requires` 只让装配报告在缺根时如实失败，而不是装出一个算不了的组合。
 *
 * 旧 `bio-plugin-struct` **没有消失**，但只剩提取（以及它自带的客户端面板）：
 * 按 ADR-0017 §四，提取规则属于特化能力，其契约（`extractor`）尚未落地，
 * 所以暂时留在旧插件里。它**曾经**还挂着 `derive` / `solve`，
 * 那两个方法已在 T7c 删除——派生归 `StructModelStore`，求解归 `ctx.structAnalysis`。
 */
const STRUCT_LAYER = {
  bundle: '@zhuoju36/bio-bundle-struct',
  manifests: [
    {
      id: 'bio-plugin-struct-workbench',
      entry: '@zhuoju36/bio-plugin-struct-workbench',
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
      id: 'bio-plugin-struct-solver-femrs',
      // 求解器包没有默认导出，清单 entry 统一要求默认导出组件，
      // 所以经应用侧的一行适配入口装配（见 src/femrs-plugin.ts）。
      entry: './src/femrs-plugin.ts',
      name: 'femrs 求解器',
      trustLevel: 'official' as const,
      provides: ['structSolvers'],
      capabilities: ['struct.solve'],
      requires: ['bio-plugin-struct-workbench'],
      config: {
        // femrsModule 刻意留空：插件约定回退到 FEMRS_MODULE 环境变量，
        // 由部署环境（或应用启动时探测到的产物路径）给出，平台不硬编码 femrs 仓库位置。
        // 规范引用会进 provenance，是计算书要引用的东西；这里只写不会随机器变的值。
        standards: 'GB50009-2012, GB50010-2010',
      },
    },
    {
      id: 'bio-plugin-struct-multistory',
      entry: '@zhuoju36/bio-plugin-struct-multistory',
      name: '多高层特化',
      trustLevel: 'official' as const,
      // 特化只登记分组种类与体系指标，不参与派生（ADR-0017 §一§四）。
      provides: ['structSpecializations', 'structMetrics'],
      capabilities: ['struct.specialization.multistory'],
      requires: ['bio-plugin-struct-workbench'],
    },
    {
      id: 'bio-plugin-struct',
      entry: '@zhuoju36/bio-plugin-struct',
      name: '结构（提取）',
      trustLevel: 'official' as const,
      provides: ['struct'],
      // 求解能力已迁走；这里只保留图纸提取，避免能力标签继续暗示"它负责求解"。
      capabilities: ['struct.extract'],
      client: './client/index.js',
      // 软依赖：有 CAD 就从图纸提取，没装也能手工建模
      recommends: ['bio-plugin-cad'],
    },
    {
      id: 'bio-plugin-struct-tools',
      entry: '@zhuoju36/bio-plugin-struct-tools',
      name: '结构工具表',
      trustLevel: 'official' as const,
      // 只登记工具（ADR-0016），不提供业务服务：依赖编排服务，不依赖求解器。
      // 前端经 `/api/tools` 看到它登记的工具，不直接 import 这个包。
      requires: ['bio-plugin-struct-workbench'],
      capabilities: ['struct.tools'],
    },
    {
      id: 'bio-plugin-files',
      entry: '@zhuoju36/bio-plugin-files',
      name: '文件管理器',
      trustLevel: 'official' as const,
      // 纯客户端面板插件：服务端不注册任何能力，数据来自 server.ts 的只读
      // `/api/workspace/files`。不声明 provides/capabilities——它不向其它插件
      // 承诺服务面，也不改变任何文档/求解行为。
      client: './client/index.js',
    },
  ],
}

/** 结构专业。 */
export const STRUCT_PROFILE: BioProfile = {
  id: 'struct',
  name: '结构设计',
  description: 'CAD 基线 + 结构工作台（femrs 求解、多高层特化）+ 图纸提取',
  layers: [CAD_BASELINE, AI_LAYER, STRUCT_LAYER],
}

/** 只装 CAD，不装任何专业。 */
export const CAD_ONLY_PROFILE: BioProfile = {
  id: 'cad-only',
  name: '仅 CAD',
  description: '不装专业插件时的 2D 图纸编辑器',
  layers: [CAD_BASELINE, AI_LAYER],
}

/** 全部内置 profile。 */
export const PROFILES: readonly BioProfile[] = [STRUCT_PROFILE, CAD_ONLY_PROFILE]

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
