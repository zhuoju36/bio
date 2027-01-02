#!/usr/bin/env node
/**
 * 生成 / 校验 **AI 工具使用手册索引**（P7.6，ADR-0044）。
 *
 * ## 它做什么
 *
 * - 默认：读工具注册表 + `docs/ai-tools/*.md`，生成 `docs/ai-tools/index.md`
 *   （主题清单 + 工具 → 主题映射 + 未覆盖工具标 `internal` / `待补`）。
 * - `--check`：CI 用。不写文件，只校验并 exit 1：
 *   ① 每个已注册工具必须在手册里有归属（主题或显式 `internal`）；
 *   ② 手册里引用的工具真实名必须存在于注册表；
 *   ③ 必需主题文件存在且非空，标题 / 一句话 / “相关工具” 段落齐全；
 *   ④ `index.md` 与生成结果逐字一致（漂移就失败）。
 *
 * ## 工具表来源：import 纯函数注册表，不读 `/api/tools`
 *
 * 起服务读 `/api/tools` 需要端口、profile 与装配环境，CI 里又慢又不稳；工具工厂
 * 是**纯函数**（`execute` 不被调用），直接 import 就能拿到同一份 name/impact/
 * description。为此注册表模块经 `@building-in-one/bio-sdk` 的 dist 解析，所以本脚本
 * **要求先 `pnpm run build`**（`pnpm test` 本来就先 build）。缺构建时给出明确提示，
 * 不让错误看起来像“手册漂移”。
 *
 * ## 单一真相源边界
 *
 * 工具名 / 影响面来自**工具注册表**；主题正文来自**手写 markdown**；本脚本只生成
 * index，不改手写内容。手册不复制参数表（参数以 schema 为准），因此这里也不生成
 * 参数——两份参数表必然漂移。
 *
 * 用法：
 *   pnpm docs:ai-tools              # 生成 index.md
 *   pnpm check:ai-tools             # CI 校验（不写文件）
 *   node scripts/gen-ai-tools-manual.mjs --check --docs-dir /tmp/xxx   # 测试用
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_DOCS_DIR = join(ROOT, 'docs', 'ai-tools')
export const DEFAULT_SKILLS_DIR = join(ROOT, 'skills')

/**
 * 必需主题（任务书口径）。缺一篇就是手册覆盖不全，检查失败。
 *
 * 顺序 = index 的展示顺序，也是“读手册”的推荐顺序（先总览，再工作流）。
 */
export const REQUIRED_TOPICS = [
  'overview',
  'modeling-workflow',
  'geometry-move',
  'members-sections-materials',
  // 结构材料统计（ADR-0086）：默认内置插件，按材料汇总/构件明细只读派生体积与质量。
  'material-takeoff',
  // 结构工程量统计（ADR-0105）：默认内置插件，按组派生内外表面积、体积、重量与质量。
  'quantity-takeoff',
  'loads-cases-combinations',
  'supports-links-rigidlinks',
  'analysis-results',
  // 多高层结构（ADR-0085）：可选官方 Addon，默认 struct 不含；手册必须覆盖。
  'multistory',
  'groups-stages',
  'import-export',
  'errors-troubleshooting',
  // 三维 CAD（P281）：几何对象/曲线/曲面/实体 → 网格 → SDF，各自独立成篇。
  'cad-geometry',
  'cad-mesh',
  'cad-sdf',
  // 二维图纸（P314）：绘图/修改/图层/标注/布局/外部参照/文件。
  'cad-2d',
  // 钢结构设计（P296）：独立插件，首选项/设计组/覆盖项/查结果；运行验算只能用户触发。
  'steel-design',
  // 混凝土设计（P327）：独立插件，首选项/设计组/覆盖项/查结果；运行验算只能用户触发。
  'concrete-design',
  // 铝合金设计：独立插件（GB 50429-2007），首选项/设计组/覆盖项/查结果；运行验算只能用户触发。
  'aluminum-design',
  // 木结构设计：独立插件（GB 50005-2017），首选项/设计组/覆盖项/查结果；运行验算只能用户触发。
  'timber-design',
  // 建筑日照分析（ADR-0064 M3）：GB 50180 判定、报告导出与 sunlight.* 客户端工具。
  'sunlight-analysis',
  // 建筑方案场地规划（ADR-0065 M2）：真北/红线/退距/控高包络与 site.* 客户端工具。
  'site-planning',
  // 经济技术指标（ADR-0067 M2）：实时核算、快照比选、报表导出与 metrics.* 客户端工具。
  'metrics-analysis',
  // 建筑体块（ADR-0066 M2）：楼层表、业态、窗墙比、逐层面积、体形系数与 arch_mass.* 客户端工具。
  'arch-mass',
  // BIM 查看（ADR-0058 M3）：只读 IFC 查询、楼层隔离、按属性着色与包围盒测量（bim.*）。
  'bim-viewer',
]

/**
 * 明确“不面向模型、不需要手册”的工具。
 *
 * 求解工具登记为 internal：`struct.run` / `struct.run_staged` 仍注册在工具表里
 * 供宿主 / 用户路径使用，但**不暴露给 AI**（求解只能由用户点击/命令触发）。
 * 手册不再教模型“先调用求解”，所以它们没有可归属的主题；在 index 里显示
 * `internal（理由）`，`--check` 不会把它们当成“漏写手册”。
 *
 * 将来的诊断/内部工具同样在这里登记并写理由。
 */
export const INTERNAL_TOOLS = new Map([
  [
    'struct.run',
    '求解只能由用户点击/命令触发；AI 不调用，用户求解后只读已有结果',
  ],
  [
    'struct.run_staged',
    '施工阶段求解只能由用户点击/命令触发；AI 不调用，用户求解后只读已有结果',
  ],
])

/**
 * 需要额外安装官方 Addon 后才可用的工具（ADR-0085）。
 *
 * 默认 `struct` profile **不包含**这些工具；生成默认 Headless 工具统计与
 * `bio-struct` Skill 时必须把它们排除，否则会谎报“当前可用工具数”。但它们
 * 仍保留在手册与工具索引里，并明确标注可用条件。
 */
export const OPTIONAL_ADDON_TOOLS = new Map([
  [
    'struct.list_storeys',
    '需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用',
  ],
  [
    'struct.set_storey_groups',
    '需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用',
  ],
  [
    'struct.propose_storeys',
    '需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用',
  ],
  [
    'struct.storey_metrics',
    '需安装多高层结构 Addon（@building-in-one/bio-bundle-addon-struct-multistory）后可用',
  ],
])

/** 工具名引用（文档里出现的真实名形态；`struct.*` / `help.*` / `cad.*` / `sunlight.*` / `site.*` / `metrics.*` / `arch_mass.*` / `bim.*`）。 */
const TOOL_REFERENCE = /\b(?:struct|help|cad|steel|concrete|aluminum|timber|sunlight|site|metrics|arch_mass|bim)\.[a-z][a-z0-9_]*(?![\w.])/g

/* ────────────────────────────── 工具注册表 ────────────────────────────── */

/**
 * 读全部已注册工具（只取生成需要的字段）。
 *
 * 顺序 = 装配顺序（结构工具插件 → 编辑 → 项目 → 手册），保持稳定以便 index diff
 * 只反映真实变更。重复名直接报错：注册表本身也不允许重名。
 */
export async function loadToolRegistry(docsDir = DEFAULT_DOCS_DIR) {
  let modules
  try {
    modules = await Promise.all([
      import('../packages/bio-plugin-struct-tools/src/tools.ts'),
      import('../examples/bio-demo-web/src/struct-tools-edit.ts'),
      import('../examples/bio-demo-web/src/struct-tools-definitions.ts'),
      import('../examples/bio-demo-web/src/struct-tools-groups.ts'),
      import('../examples/bio-demo-web/src/struct-tools-project.ts'),
      import('../examples/bio-demo-web/src/struct-tools-session.ts'),
      import('../examples/bio-demo-web/src/struct-tools-help.ts'),
      // 三维 CAD 的客户端工具表（纯函数；只读 name/impact/description，不执行）。
      import('../packages/bio-plugin-cad3d/client/geo-ai-client-tools.js'),
      // 二维图纸的客户端工具表（P314）。与三维是**并列 profile**（cad-only vs
      // arch-scheme），所以两边同名的 `cad.get_state` / `cad.create_line` 是
      // 同一份能力的两种实现；下面的并集按名字去重，不视为注册表撞名。
      import('../packages/bio-plugin-cad/client/tool-table.js'),
      // 钢结构设计（P296）：工具工厂只做闭包，execute 不在这里调用。
      import('../packages/bio-plugin-steel-design/src/tools.ts'),
      // 混凝土设计（P327）：同上。
      import('../packages/bio-plugin-concrete-design/src/tools.ts'),
      // 铝合金设计：同上（GB 50429-2007）。
      import('../packages/bio-plugin-aluminum-design/src/tools.ts'),
      // 木结构设计：同上（GB 50005-2017）。
      import('../packages/bio-plugin-timber-design/src/tools.ts'),
      // 建筑日照分析（ADR-0064 M3）：客户端工具表（纯逻辑；只读 name/impact/description）。
      import('../packages/bio-plugin-sunlight/client/tools.js'),
      // 建筑方案场地规划（ADR-0065 M2）：客户端工具表（同上，不执行 handler）。
      import('../packages/bio-plugin-site/client/tools.js'),
      // 经济技术指标（ADR-0067 M2）：客户端工具表（同上；快照存储给内存替身）。
      import('../packages/bio-plugin-metrics/client/tools.js'),
      // 建筑体块（ADR-0066 M2）：客户端工具表（同上；store/viewport 只满足工厂前置）。
      import('../packages/bio-plugin-arch-mass/client/tools.js'),
      // 结构轴线（ADR-0070 M3）：客户端工具表（handler 不执行，只读 name/impact/description）。
      import('../packages/bio-plugin-struct/client/axes-ai-tools.js'),
      // 结构选择集：客户端工具表（handler 不执行，只读 name/impact/description）。
      import('../packages/bio-plugin-struct/client/selection-ai-tools.js'),
      // BIM 查看（ADR-0058 M3）：客户端只读工具表（handler 不执行；假 store 只满足工厂前置）。
      import('../packages/bio-plugin-bim/client/tools.js'),
      // 多高层结构（ADR-0085）：可选 Addon 的服务端工具表（只读 name/impact/description）。
      import('../packages/bio-plugin-struct-multistory/src/tools.ts'),
      // 结构材料统计（ADR-0086）：默认内置插件服务端工具表。
      import('../packages/bio-plugin-struct-material-takeoff/src/tools.ts'),
      // 结构工程量统计（ADR-0105）：默认内置插件服务端工具表。
      import('../packages/bio-plugin-struct-quantity-takeoff/src/tools.ts'),
    ])
  } catch (error) {
    throw new Error(
      `加载工具注册表失败（${error instanceof Error ? error.message : String(error)}）。` +
        '本脚本通过 workspace dist 解析 @building-in-one/*，请先运行 pnpm run build 再试；' +
        '构建缺失不是手册漂移。',
    )
  }
  const [
    structToolsModule,
    editModule,
    definitionsModule,
    groupsModule,
    projectModule,
    sessionModule,
    helpModule,
    cadModule,
    cad2dModule,
    steelToolsModule,
    concreteToolsModule,
    aluminumToolsModule,
    timberToolsModule,
    sunlightModule,
    siteModule,
    metricsModule,
    archMassModule,
    structAxesModule,
    structSelectionModule,
    bimToolsModule,
    multistoryToolsModule,
    materialTakeoffToolsModule,
    quantityTakeoffToolsModule,
  ] = modules
  const noAnalysis = () => undefined
  const noSession = () => ({})
  const tagExecution = (list, execution) =>
    list.map((tool) => ({
      name: tool.name,
      impact: tool.impact,
      description: tool.description,
      execution: tool.execution ?? execution,
    }))
  const tools = [
    ...tagExecution(structToolsModule.structTools({ analysis: noAnalysis }), 'server'),
    ...tagExecution(editModule.structEditTools({ analysis: noAnalysis, session: noSession }), 'server'),
    ...tagExecution(definitionsModule.structDefinitionTools({ analysis: noAnalysis, session: noSession }), 'server'),
    ...tagExecution(groupsModule.structGroupStageTools({ analysis: noAnalysis, session: noSession }), 'server'),
    ...tagExecution(
      projectModule.structProjectTools({
        analysis: noAnalysis,
        session: noSession,
        projects: () => ({}),
        roots: () => undefined,
      }),
      'server',
    ),
    ...tagExecution(
      sessionModule.structSessionTools({
        analysis: noAnalysis,
        session: noSession,
        setLock: () => false,
        clearResults: async () => ({ ok: true, cleared: 0 }),
        isSolving: () => false,
      }),
      'server',
    ),
    ...tagExecution(helpModule.helpTools({ docsDir }), 'server'),
    // 客户端工具工厂的 execute 不会在这里被调用；空 options 只影响工具表本身，
    // 不影响 name/impact/description（手册校验只读这三个字段）。
    ...tagExecution(cadModule.createCadClientTools({}), 'client'),
    // 二维：`cadClientTools({})` 的 execute 不会被调用（只读 name/impact/description）。
    ...tagExecution(cad2dModule.cadClientTools({}), 'client'),
    ...tagExecution(steelToolsModule.steelTools({ service: {} }), 'server'),
    ...tagExecution(concreteToolsModule.concreteTools({ service: {} }), 'server'),
    ...tagExecution(aluminumToolsModule.aluminumTools({ service: {} }), 'server'),
    ...tagExecution(timberToolsModule.timberTools({ service: {} }), 'server'),
    // 日照（ADR-0064 M3）：handler 不会被执行——这里只读 name/impact/description。
    // 工厂要求 viewer-state 实例，给一个"只实现 get()"的替身即可（不会被读）。
    ...tagExecution(sunlightModule.createSunlightClientTools({ state: { get: () => ({}) } }), 'client'),
    // 场地（ADR-0065 M2）：handler 不执行；假 session/state/viewport 只满足工厂前置。
    ...tagExecution(
      siteModule.createSiteClientTools({
        session: { get: () => null, readContext: async () => ({ ok: false }) },
        state: { get: () => ({}), set: () => false },
        viewport: null,
      }),
      'client',
    ),
    // 指标（ADR-0067 M2）：handler 不执行；假 live/快照存储只满足工厂前置。
    ...tagExecution(
      metricsModule.createMetricsClientTools({
        live: { getState: () => ({ status: 'idle', result: null, reason: null }), recompute: () => ({ status: 'idle', result: null, reason: null }) },
        snapshots: {
          max: 10,
          list: () => [],
          get: () => null,
          save: () => ({ ok: false, reason: '手册生成时不会真的保存快照。' }),
        },
      }),
      'client',
    ),
    // 体块（ADR-0066 M2）：handler 不执行；假 store 只满足工厂的 `get` 前置。
    ...tagExecution(
      archMassModule.createArchMassClientTools({
        store: { get: () => null, readDocStore: async () => ({ ok: false }) },
        viewport: null,
      }),
      'client',
    ),
    // 轴线（ADR-0070 M3）：客户端工具表（handler 不执行，只读 name/impact/description）。
    ...tagExecution(
      structAxesModule.createAxesAiTools({
        store: { workspaceId: 'manual', document: {}, refreshDocument: async () => {} },
      }),
      'client',
    ),
    // 选择集：客户端工具表（handler 不执行，只读 name/impact/description）。
    ...tagExecution(
      structSelectionModule.createSelectionAiTools({
        store: { selectedMembers: [], selectedNodes: [], selectedLink: null, selectedAxisIds: [] },
      }),
      'client',
    ),
    // BIM 查看（ADR-0058 M3）：客户端只读工具表（handler 不执行；假 store 只满足 `getState` 前置）。
    ...tagExecution(
      bimToolsModule.createBimClientTools({
        store: { getState: () => ({ links: [] }) },
      }),
      'client',
    ),
    // 多高层结构（ADR-0085）：可选官方 Addon。工具只在插件装载时登记；手册生成
    // 不启动 profile，因此直接取工具工厂（不执行 handler）。
    ...tagExecution(multistoryToolsModule.multistoryTools({ analysis: noAnalysis }), 'server'),
    // 材料统计（ADR-0086）：默认内置；工具只在插件装载时登记，这里只取工厂定义。
    ...tagExecution(materialTakeoffToolsModule.materialTakeoffTools({ analysis: noAnalysis }), 'server'),
    // 工程量统计（ADR-0105）：默认内置；同上只取工厂定义。
    ...tagExecution(quantityTakeoffToolsModule.quantityTakeoffTools({ analysis: noAnalysis }), 'server'),
  ]
  // 二维/三维 CAD 是并列 profile，同名的两条是同一能力的两种实现；
  // 手册按名字覆盖一次即可，因此这里按名字去重（同 profile 内的重名仍由
  // 注册表自己拦，不归本脚本管）。
  const seen = new Map()
  const unique = []
  for (const tool of tools) {
    if (!seen.has(tool.name)) {
      seen.set(tool.name, tool)
      unique.push(tool)
    }
  }
  return unique
}

/* ────────────────────────────── 主题文件 ────────────────────────────── */

/**
 * 读主题文件（不含生成的 `index.md`）。
 *
 * 目录不可读直接抛错（缺目录不是“没有主题”）；非法文件名忽略（与 help 工具同口径）。
 */
export function readTopics(docsDir = DEFAULT_DOCS_DIR) {
  if (!existsSync(docsDir)) {
    throw new Error(`手册目录不存在：${docsDir}。请确认仓库里有 docs/ai-tools/*.md。`)
  }
  const topics = []
  for (const entry of readdirSync(docsDir, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.md')) continue
    const id = entry.name.slice(0, -'.md'.length)
    if (id === 'index' || !/^[a-z][a-z0-9-]*$/.test(id)) continue
    const raw = readFileSync(join(docsDir, entry.name), 'utf8')
    topics.push({ id, raw, ...parseTopic(id, raw) })
  }
  return topics.sort((left, right) => left.id.localeCompare(right.id))
}

/**
 * 解析标题 / 一句话 / 行数：与 `src/struct-tools-help.ts` 的 `parseManualTopic`
 * 同一约定（`# 标题` + 下一行 `> 一句话`）。这里重写一份而不是 import，是为了
 * 让**检查脚本**不依赖工具实现；两处规则都很短，且都有测试钉住。
 */
export function parseTopic(id, raw) {
  const lines = raw.split('\n')
  let title = ''
  let summary = ''
  let seenTitle = false
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (line === '') continue
    if (!seenTitle && line.startsWith('# ')) {
      title = line.slice(2).trim()
      seenTitle = true
      continue
    }
    if (!seenTitle) continue
    if (line.startsWith('> ')) {
      summary = line.slice(2).trim()
      break
    }
    if (summary === '' && !line.startsWith('#') && !line.startsWith('>')) {
      summary = line
      break
    }
  }
  return { title, summary, lines: lines.length }
}

/** 一篇主题里出现的真实工具名（去重、按注册表顺序稍后排序）。 */
export function toolReferences(raw) {
  return new Set(raw.match(TOOL_REFERENCE) ?? [])
}

/* ────────────────────────────── 校验 ────────────────────────────── */

/**
 * 校验手册与工具表是否一致（不读写 index）。
 *
 * @returns {{ issues: string[] }}
 */
export function checkManual({ topics, tools }) {
  const issues = []
  const topicIds = new Set(topics.map((topic) => topic.id))
  const toolNames = new Set(tools.map((tool) => tool.name))

  // ③ 必需主题存在且非空；标题 / 一句话 / 相关工具段落齐全。
  for (const id of REQUIRED_TOPICS) {
    if (!topicIds.has(id)) issues.push(`缺少必需主题文件：docs/ai-tools/${id}.md`)
  }
  for (const topic of topics) {
    const where = `docs/ai-tools/${topic.id}.md`
    if (topic.raw.trim() === '') {
      issues.push(`${where}：主题文件为空`)
      continue
    }
    if (topic.title === '') issues.push(`${where}：缺一级标题（# …）`)
    if (topic.summary === '') issues.push(`${where}：缺一句话摘要（标题下一行 > …）`)
    const related = topic.raw.split(/^## 相关工具/m)[1]
    if (related === undefined) {
      issues.push(`${where}：缺“## 相关工具（真实名）”段落`)
    } else if (toolReferences(related).size === 0) {
      issues.push(`${where}： “相关工具”段落里没有真实工具名`)
    }
  }

  // ② 手册引用的工具名必须存在。
  const referencedByTopic = new Map()
  for (const topic of topics) {
    const refs = toolReferences(topic.raw)
    referencedByTopic.set(topic.id, refs)
    for (const name of [...refs].sort()) {
      if (!toolNames.has(name)) {
        issues.push(`docs/ai-tools/${topic.id}.md：引用了未注册工具 ${name}`)
      }
    }
  }

  // ① 每个已注册工具必须有归属（至少一篇主题提到，或显式 internal）。
  for (const tool of tools) {
    const mentioned = topics.some((topic) => referencedByTopic.get(topic.id)?.has(tool.name) === true)
    if (mentioned) continue
    if (INTERNAL_TOOLS.has(tool.name)) continue
    issues.push(
      `工具 ${tool.name} 没有手册归属：在某个主题里说明它，或在 gen-ai-tools-manual.mjs 的 INTERNAL_TOOLS 里登记 internal 理由`,
    )
  }

  return { issues }
}

/* ────────────────────────────── index 生成 ────────────────────────────── */

/** description → 一句话（取第一个句号；过长截断，避免 index 变成参数表）。 */
export function summarizeDescription(description, max = 88) {
  const clean = typeof description === 'string' ? description.replace(/\s+/g, ' ').trim() : ''
  const first = clean.split('。')[0] || clean
  if (first.length <= max) return first
  return `${first.slice(0, max - 1)}…`
}

/** 生成 index.md 的完整文本（确定性：只依赖 tools + topics 的内容）。 */
export function renderIndex({ topics, tools }) {
  const topicById = new Map(topics.map((topic) => [topic.id, topic]))
  const toolNames = new Set(tools.map((tool) => tool.name))
  const orderedTopics = [
    ...REQUIRED_TOPICS.filter((id) => topicById.has(id)),
    ...topics.map((topic) => topic.id).filter((id) => !REQUIRED_TOPICS.includes(id)),
  ]
  const mentionedBy = new Map(orderedTopics.map((id) => [id, toolReferences(topicById.get(id)?.raw ?? '')]))
  const topicsOfTool = new Map()
  for (const id of orderedTopics) {
    for (const name of mentionedBy.get(id) ?? []) {
      if (!toolNames.has(name)) continue
      const list = topicsOfTool.get(name) ?? []
      list.push(id)
      topicsOfTool.set(name, list)
    }
  }

  const lines = []
  lines.push('# AI 工具手册索引（自动生成，请勿手改）')
  lines.push('')
  lines.push(
    '> 由 `scripts/gen-ai-tools-manual.mjs` 生成；正文在 `docs/ai-tools/*.md`。',
    '> 手册只回答“何时用哪个工具、怎么组合、坑在哪、失败怎么修”；**参数与必填项以工具 schema 为准**，这里不复制参数表。',
    '> 工具变更必须同步手册并跑 `pnpm check:ai-tools`（`--check` 会校验工具名、主题覆盖与 index 漂移）。',
  )
  lines.push('')
  lines.push(`## 主题（${orderedTopics.length} 篇）`)
  lines.push('')
  lines.push('| 主题 | 一句话 | 覆盖工具 |')
  lines.push('| --- | --- | --- |')
  for (const id of orderedTopics) {
    const topic = topicById.get(id)
    const covered = [...(mentionedBy.get(id) ?? [])].filter((name) => toolNames.has(name))
    const title = topic?.title === undefined || topic.title === '' ? id : topic.title
    const summary = topic?.summary === undefined || topic.summary === '' ? '（缺摘要）' : topic.summary
    lines.push(`| [${title}](${id}.md) | ${cell(summary)} | ${covered.length} |`)
  }
  lines.push('')
  lines.push(`## 工具 → 主题（${tools.length} 个）`)
  lines.push('')
  lines.push('| 工具 | 影响面 | 说明摘要（摘自工具 description） | 手册主题 |')
  lines.push('| --- | --- | --- | --- |')
  for (const tool of tools) {
    const mapped = topicsOfTool.get(tool.name) ?? []
    const target =
      mapped.length > 0
        ? mapped.map((id) => `[${id}](${id}.md)`).join('、')
        : INTERNAL_TOOLS.has(tool.name)
          ? `internal（${cell(INTERNAL_TOOLS.get(tool.name))}）`
          : '**待补**'
    lines.push(`| \`${tool.name}\` | ${tool.impact} | ${cell(summarizeDescription(tool.description))} | ${target} |`)
  }
  lines.push('')
  lines.push(
    '> `待补` = 已注册但手册没写到；`--check` 会把它当失败。`internal` = 明确不面向模型（理由见生成脚本）。',
  )
  lines.push('')
  return lines.join('\n')
}

/** 表格单元格：竖线会破坏 Markdown 表格，换行由调用方压平。 */
function cell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

/* ────────────────────────────── Skills 生成（ADR-0078 M2） ────────────────────────────── */

const HEADLESS_STRUCT_NAMESPACES = new Set([
  'struct',
  'help',
  'steel',
  'concrete',
  'aluminum',
  'timber',
])

const STRUCT_SKILL_TOPIC_GROUPS = {
  workflow: {
    title: 'BiO 结构无头工作流与排错参考',
    topics: ['overview', 'modeling-workflow', 'errors-troubleshooting'],
  },
  modeling: {
    title: 'BiO 结构建模、荷载、支座、阶段与导入导出参考',
    topics: [
      'members-sections-materials',
      'loads-cases-combinations',
      'supports-links-rigidlinks',
      'groups-stages',
      'import-export',
      'material-takeoff',
      'quantity-takeoff',
    ],
  },
  'analysis-design': {
    title: 'BiO 结构分析结果与钢/混/铝/木规范设计参考',
    topics: [
      'analysis-results',
      'multistory',
      'steel-design',
      'concrete-design',
      'aluminum-design',
      'timber-design',
    ],
  },
}

function namespaceOfTool(name) {
  const idx = name.indexOf('.')
  return idx > 0 ? name.slice(0, idx) : ''
}

function filterHeadlessStructTools(tools) {
  return tools.filter((tool) => {
    if (tool.execution === 'client') return false
    if (OPTIONAL_ADDON_TOOLS.has(tool.name)) return false
    return HEADLESS_STRUCT_NAMESPACES.has(namespaceOfTool(tool.name))
  })
}

/** 可选 Addon 服务端工具（默认 profile 不含；单列进 Skill 但不算默认可用数）。 */
function filterOptionalAddonStructTools(tools) {
  return tools.filter((tool) => {
    if (tool.execution === 'client') return false
    if (!OPTIONAL_ADDON_TOOLS.has(tool.name)) return false
    return HEADLESS_STRUCT_NAMESPACES.has(namespaceOfTool(tool.name))
  })
}

function renderTopicBundle(title, topicIds, topicById) {
  const lines = [
    `# ${title}（自动生成，请勿手改）`,
    '',
    `> 由 \`scripts/gen-ai-tools-manual.mjs --emit-skills\` 从 \`docs/ai-tools/{${topicIds.join(',')}}.md\` 合并生成。`,
    '> 修改领域说明请直接编辑 `docs/ai-tools/*.md` 后运行 `pnpm docs:ai-tools`。',
    '',
  ]
  for (const id of topicIds) {
    const topic = topicById.get(id)
    if (!topic) continue
    lines.push('---', '', `<!-- source: docs/ai-tools/${id}.md -->`, '', topic.raw.trim(), '')
  }
  return `${lines.join('\n').trimEnd()}\n`
}

function renderHeadlessSkillMd(structToolCount, optionalAddonToolCount = 0) {
  return [
    '---',
    'name: bio-headless',
    'description: Use BiO (Building in One) in native HTTP headless mode without UI or built-in AI assistant — start the server, authenticate, dynamically switch discipline suites/profiles, inspect OpenAPI/tools, and invoke server tools safely.',
    '---',
    '',
    '# BiO Headless HTTP API（自动生成，请勿手改）',
    '',
    '> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 生成（ADR-0078）。',
    '> Headless 模式仅暴露纯服务端 HTTP API，**不托管前端静态页面（`/` → 404）**，也**不装载内置 AI 助手（`/api/ai/*` → 404）**，避免外部 Agent 嵌套/递归调用。',
    '',
    '## 1. 启动无头服务端',
    '',
    '```bash',
    '# 本机回环启动（默认 127.0.0.1:5199，允许动态切换已装套件、允许求解、内存修改自动放行）',
    'bio serve --headless --profile struct --allow-solve --confirm-policy reversible-auto',
    '',
    '# 绑定非回环地址（如容器/局域网）时必须配置 Bearer Token',
    'bio serve --headless --host 0.0.0.0 --port 5199 --token "$BIO_HEADLESS_TOKEN" --workspace-root /workspace',
    '```',
    '',
    '常用启动策略开关：',
    '- `--allow-solve`（`BIO_ALLOW_AGENT_SOLVE=1`）：放行 `struct.run` / `struct.run_staged` 经正式求解后端执行（默认关闭，返回 403）。',
    '- `--confirm-policy require|reversible-auto|all-auto`：变更确认策略（默认 `require`；`reversible-auto` 自动放行内存建模，写盘仍需顶层 `confirmed: true`）。',
    '- `--no-profile-switch`：禁止运行时 `POST /api/profile/switch`（默认允许在已安装套件间动态切换）。',
    '- `--allow-suite-manage`：允许 HTTP 触发 `POST /api/suites/{install,update,remove}`（默认关闭，建议先用 `bio suite install` 预装）。',
    '',
    '## 2. 核心 HTTP 接口',
    '',
    '| 接口 | 说明 |',
    '| --- | --- |',
    '| `GET /api/health` | 探活与脱敏策略自省（无需 Token，返回 `headless: true` 与 `headlessPolicy`） |',
    '| `GET /api/profile` | 查询当前激活的 profile、已装配插件与 `capabilities` |',
    '| `GET /api/suites` | 列出内置与已安装套件（可切换目标） |',
    '| `POST /api/profile/switch` | 动态切换套件 `{"profileId":"struct","confirm":true}`；响应带新 `toolCount`，切换后必须重拉 `/api/tools` |',
    '| `GET /api/tools` | 获取当前激活 profile 暴露的服务端工具清单 |',
    '| `GET /api/openapi.json` | 获取当前激活 profile 的 OpenAPI 3.1.0 Schema（切换套件后实时更新） |',
    '| `POST /api/tools/call` | 执行服务端工具：`{"name":"...","arguments":{},"confirmed":true}` |',
    '| `GET / POST /api/sessions`、`DELETE /api/sessions/:id` | 多会话隔离管理；在请求头带 `X-Bio-Session-Id: <id>` 切换独立文档与历史 |',
    '| `POST / GET /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/cancel` | 异步长任务（`kind: "solve" \\| "tool"`，立即返回 202，避免长求解超时断开） |',
    '',
    '## 3. 调用约定与错误处理',
    '',
    '- 启用了 `--token` 时，除 `GET /api/health` 外所有 `/api/*` 请求均需携带请求头 `Authorization: Bearer <token>`。',
    '- **领域失败返回 HTTP 200 `{ ok: false, error: { code: "tool-failed", message, issues } }`**，请读取 `issues` 自修正参数重试。',
    '- **权限/边界拒绝返回 4xx**：`401 headless-unauthorized`、`403 tool-confirmation-required`（需顶层 `confirmed: true`，不能放进 `arguments`）、`403 tool-solve-user-only`、`403 tool-requires-viewport`（依赖浏览器的视口工具在 headless 不可用）、`404 headless-ai-disabled` / `headless-ui-disabled`。',
    '',
    '## 4. 零依赖辅助脚本（`scripts/bio_call.py`）',
    '',
    '```bash',
    'export BIO_URL=http://127.0.0.1:5199',
    'export BIO_HEADLESS_TOKEN=your-secret   # 未设 token 时可省略',
    'python3 skills/bio-headless/scripts/bio_call.py health',
    'python3 skills/bio-headless/scripts/bio_call.py switch struct --confirm',
    'python3 skills/bio-headless/scripts/bio_call.py session-new agent-1',
    'python3 skills/bio-headless/scripts/bio_call.py --session agent-1 tools',
    'python3 skills/bio-headless/scripts/bio_call.py --session agent-1 call struct.validate "{}"',
    'python3 skills/bio-headless/scripts/bio_call.py --session agent-1 job-solve',
    'python3 skills/bio-headless/scripts/bio_call.py job <job_id>',
    '```',
    '',
    '## 5. 专业领域 Skill 索引',
    '',
    `- **结构工程（默认 ${structToolCount} 个无头服务端工具）**：见 [\`../bio-struct/SKILL.md\`](../bio-struct/SKILL.md)（按需读取 \`references/\`，不要一次性注入全部工具）。`,
    `- **多高层结构 Addon（可选，另有 ${optionalAddonToolCount} 个工具）**：默认 \`struct\` profile 不包含；安装 \`@building-in-one/bio-bundle-addon-struct-multistory\` 后才会出现在 \`GET /api/tools\`。`,
    '',
  ].join('\n')
}

function renderBioCallPy() {
  return [
    '#!/usr/bin/env python3',
    '"""Zero-dependency HTTP helper for BiO Headless mode (ADR-0078)."""',
    '',
    'import json',
    'import os',
    'import sys',
    'import urllib.error',
    'import urllib.request',
    '',
    'BASE_URL = os.environ.get("BIO_URL", "http://127.0.0.1:5199").rstrip("/")',
    'TOKEN = os.environ.get("BIO_HEADLESS_TOKEN", "").strip()',
    '',
    '',
    'def request(method: str, path: str, body=None, session_id: str = ""):',
    '    headers = {"Accept": "application/json"}',
    '    if TOKEN:',
    '        headers["Authorization"] = f"Bearer {TOKEN}"',
    '    if session_id:',
    '        headers["X-Bio-Session-Id"] = session_id',
    '    data = None',
    '    if body is not None:',
    '        data = json.dumps(body).encode("utf-8")',
    '        headers["Content-Type"] = "application/json"',
    '    req = urllib.request.Request(f"{BASE_URL}{path}", data=data, headers=headers, method=method)',
    '    try:',
    '        with urllib.request.urlopen(req, timeout=300) as resp:',
    '            payload = json.loads(resp.read().decode("utf-8"))',
    '            return resp.status, payload',
    '    except urllib.error.HTTPError as exc:',
    '        raw = exc.read().decode("utf-8", errors="replace")',
    '        try:',
    '            payload = json.loads(raw)',
    '        except Exception:',
    '            payload = {"error": {"code": f"http-{exc.code}", "message": raw}}',
    '        return exc.code, payload',
    '',
    '',
    'def usage() -> int:',
    '    print(',
    '        "Usage:\\n"',
    '        "  bio_call.py [--session <id>] health\\n"',
    '        "  bio_call.py [--session <id>] profile\\n"',
    '        "  bio_call.py [--session <id>] suites\\n"',
    '        "  bio_call.py [--session <id>] switch <profileId> [--confirm]\\n"',
    '        "  bio_call.py [--session <id>] tools [--owner <namespace>]\\n"',
    '        "  bio_call.py [--session <id>] openapi\\n"',
    '        "  bio_call.py [--session <id>] call <toolName> [jsonArgs] [--confirm]\\n"',
    '        "  bio_call.py sessions | session-new [id] | session-del <id>\\n"',
    '        "  bio_call.py [--session <id>] job-solve [jsonPayload] | jobs | job <id> | job-cancel <id>",',
    '        file=sys.stderr,',
    '    )',
    '    return 2',
    '',
    '',
    'def main(argv: list[str]) -> int:',
    '    session_id = os.environ.get("BIO_SESSION_ID", "").strip()',
    '    args_in = list(argv)',
    '    if len(args_in) >= 2 and args_in[0] == "--session":',
    '        session_id = args_in[1]',
    '        args_in = args_in[2:]',
    '    if not args_in or args_in[0] in ("-h", "--help"):',
    '        return usage()',
    '    cmd = args_in[0]',
    '    rest = args_in[1:]',
    '    if cmd == "health":',
    '        status, body = request("GET", "/api/health")',
    '    elif cmd == "profile":',
    '        status, body = request("GET", "/api/profile", session_id=session_id)',
    '    elif cmd == "suites":',
    '        status, body = request("GET", "/api/suites", session_id=session_id)',
    '    elif cmd == "openapi":',
    '        status, body = request("GET", "/api/openapi.json", session_id=session_id)',
    '    elif cmd == "tools":',
    '        status, body = request("GET", "/api/tools", session_id=session_id)',
    '        if status == 200 and "--owner" in rest:',
    '            idx = rest.index("--owner")',
    '            owner = rest[idx + 1] if idx + 1 < len(rest) else ""',
    '            body["tools"] = [t for t in body.get("tools", []) if t.get("owner") == owner]',
    '    elif cmd == "switch":',
    '        if not rest:',
    '            return usage()',
    '        payload = {"profileId": rest[0]}',
    '        if "--confirm" in rest:',
    '            payload["confirm"] = True',
    '        status, body = request("POST", "/api/profile/switch", payload, session_id=session_id)',
    '    elif cmd == "call":',
    '        if not rest:',
    '            return usage()',
    '        name = rest[0]',
    '        confirm = "--confirm" in rest[1:]',
    '        arg_tokens = [a for a in rest[1:] if a != "--confirm"]',
    '        args = json.loads(arg_tokens[0]) if arg_tokens else {}',
    '        payload = {"name": name, "arguments": args}',
    '        if confirm:',
    '            payload["confirmed"] = True',
    '        status, body = request("POST", "/api/tools/call", payload, session_id=session_id)',
    '    elif cmd == "sessions":',
    '        status, body = request("GET", "/api/sessions")',
    '    elif cmd == "session-new":',
    '        payload = {"id": rest[0]} if rest else {}',
    '        status, body = request("POST", "/api/sessions", payload)',
    '    elif cmd == "session-del":',
    '        if not rest:',
    '            return usage()',
    '        status, body = request("DELETE", f"/api/sessions/{rest[0]}")',
    '    elif cmd == "jobs":',
    '        status, body = request("GET", "/api/jobs")',
    '    elif cmd == "job":',
    '        if not rest:',
    '            return usage()',
    '        status, body = request("GET", f"/api/jobs/{rest[0]}")',
    '    elif cmd == "job-cancel":',
    '        if not rest:',
    '            return usage()',
    '        status, body = request("POST", f"/api/jobs/{rest[0]}/cancel", {})',
    '    elif cmd == "job-solve":',
    '        extra = json.loads(rest[0]) if rest else {}',
    '        extra["kind"] = "solve"',
    '        status, body = request("POST", "/api/jobs", extra, session_id=session_id)',
    '    else:',
    '        return usage()',
    '',
    '    print(json.dumps(body, ensure_ascii=False, indent=2))',
    '    if status >= 400:',
    '        return 1',
    '    if isinstance(body, dict) and body.get("ok") is False:',
    '        return 1',
    '    return 0',
    '',
    '',
    'if __name__ == "__main__":',
    '    sys.exit(main(sys.argv[1:]))',
    '',
  ].join('\n')
}

function renderStructSkillMd(structTools, optionalAddonTools = []) {
  const byNs = new Map()
  for (const t of structTools) {
    const ns = namespaceOfTool(t.name)
    byNs.set(ns, (byNs.get(ns) ?? 0) + 1)
  }
  const nsSummary = [...byNs.entries()].map(([ns, count]) => `\`${ns}.*\` (${count})`).join('、')
  return [
    '---',
    'name: bio-struct',
    'description: Structural engineering modeling, validation, finite-element solving (femrs native sidecar / optional WASM), result querying, GB code design checks (steel/concrete/aluminum/timber), and S2K/DXF/CSV export via BiO Headless HTTP API.',
    '---',
    '',
    '# BiO 结构工程无头 Skill（自动生成，请勿手改）',
    '',
    '> 由 `scripts/gen-ai-tools-manual.mjs --emit-skills` 从工具注册表与 `docs/ai-tools/*.md` 生成（单一真相源）。',
    '> 连接方式与鉴权请先阅读 [`../bio-headless/SKILL.md`](../bio-headless/SKILL.md)。',
    '',
    '## 1. 适用前提与命名空间',
    '',
    '- 确保目标 BiO Headless 实例已激活 `struct` profile（必要时先 `POST /api/profile/switch {"profileId":"struct","confirm":true}`）。',
    `- 当前默认无头可用结构服务端工具共 **${structTools.length}** 个：${nsSummary}（另有 \`python.*\` 沙箱按运行态暴露；依赖浏览器视口的工具已自动剔除）。`,
    `- 多高层结构 Addon（可选，另有 **${optionalAddonTools.length}** 个工具）：默认 \`struct\` profile 不包含；安装 \`@building-in-one/bio-bundle-addon-struct-multistory\` 后，\`struct.list_storeys\` / \`struct.set_storey_groups\` / \`struct.propose_storeys\` / \`struct.storey_metrics\` 才会出现在 \`GET /api/tools\`。手册见 [docs/ai-tools/multistory.md](../../docs/ai-tools/multistory.md)。`,
    '- **精确参数与必填项永远以运行期 `GET /api/tools` 或 `GET /api/openapi.json` 为准**，本 Skill 只负责工作流、物理口径与避坑指南。',
    '',
    '## 2. 不可违背的工程红线',
    '',
    '1. **SI 基准单位**：长度 `m`、力 `N`、应力 `Pa`、质量 `kg`、转角 `rad`（勿将 mm / kN / MPa 数值直接写入）。',
    '2. **结果不入文档**：编辑模型后旧结果立即过期（`stale: true`），必须重新求解后才能读取内力、反力或运行规范验算。',
    '3. **求解闸门**：`struct.run` / `struct.run_staged` 仅在服务端开启 `--allow-solve`（`BIO_ALLOW_AGENT_SOLVE=1`）时经 `/api/tools/call` 可用；否则走 `POST /api/solve` 或提示用户求解。',
    '4. **确认闸门**：`reversible`（改内存文档）与 `irreversible`（写盘/导出）工具的确认取决于 `--confirm-policy`；`require` 模式下必须在请求体顶层传 `"confirmed": true`。',
    '5. **RSA 包络口径**：含反应谱工况的 `linear-add` 组合结果在 `envelopes` 中以逐分量 `min/max/governing` 表达，绝不能当普通静力叠加解读。',
    '',
    '## 3. 标准闭环工作流',
    '',
    '1. **建/开项目**：通过 `struct.new_project` / `struct.open` 建立或打开工程，或先 `struct.get_document_stats` 摸清现状。',
    '2. **建模与定义**：按「材料 → 截面 → 构件/节点 → 支座/连接 → 荷载工况/荷载/组合」顺序调用写工具。',
    '3. **只读自检**：调用 `struct.validate` 确认 0 条 error（有 `issues` 按提示自修正）。',
    '4. **有限元求解**：调用 `struct.run`（需 `--allow-solve`）或 `POST /api/solve`（底层优先走 ADR-0080 原生 `femrs --sidecar-v2`）。',
    '5. **查结果与验算**：调用 `struct.query_result`、组合重算与 `steel.*` / `concrete.*` / `aluminum.*` / `timber.*` 规范设计工具。',
    '6. **保存与导出**：按需调用 `struct.save` / `struct.export_s2k` / `struct.export_dxf` / `struct.export_csv`（均受 `--workspace-root` 约束）。',
    '',
    '## 4. 渐进式参考文档（按需读取）',
    '',
    '- [references/topics-index.md](references/topics-index.md) — 全部无头结构工具速查表（按影响面与主题索引）',
    '- [references/workflow.md](references/workflow.md) — 总览、标准建模工作流与常见错误排错',
    '- [references/modeling.md](references/modeling.md) — 构件/截面/材料、荷载/工况/组合、支座/连接、分组/阶段与导入导出',
    '- [references/analysis-design.md](references/analysis-design.md) — 求解结果口径与钢/混/铝/木规范设计插件说明',
    '',
  ].join('\n')
}

function renderStructTopicsIndex({ topics, structTools, optionalAddonTools = [] }) {
  const topicById = new Map(topics.map((topic) => [topic.id, topic]))
  const allTools = [...structTools, ...optionalAddonTools]
  const toolNames = new Set(allTools.map((t) => t.name))
  const structTopicIds = [
    'overview',
    'modeling-workflow',
    'geometry-move',
    'members-sections-materials',
    'loads-cases-combinations',
    'supports-links-rigidlinks',
    'analysis-results',
    'multistory',
    'groups-stages',
    'import-export',
    'material-takeoff',
    'quantity-takeoff',
    'errors-troubleshooting',
    'steel-design',
    'concrete-design',
    'aluminum-design',
    'timber-design',
  ].filter((id) => topicById.has(id))

  const topicsOfTool = new Map()
  for (const id of structTopicIds) {
    for (const name of toolReferences(topicById.get(id)?.raw ?? '')) {
      if (!toolNames.has(name)) continue
      const list = topicsOfTool.get(name) ?? []
      list.push(id)
      topicsOfTool.set(name, list)
    }
  }

  const lines = [
    '# BiO 结构无头工具索引（自动生成，请勿手改）',
    '',
    `> 共收录 **${structTools.length}** 个**默认可用**的可在 Headless HTTP 模式下经 \`/api/tools/call\` 调用的结构与设计服务端工具（已排除所有浏览器视口/客户端工具）。`,
    `> 另有 **${optionalAddonTools.length}** 个可选 Addon 工具（下表“可用性”列标注）：默认 \`struct\` profile 不包含，需安装 \`@building-in-one/bio-bundle-addon-struct-multistory\` 后才会出现在 \`GET /api/tools\`。`,
    '> 精确参数 Schema 请实时查询 `GET /api/tools` 或 `GET /api/openapi.json`。',
    '',
    '| 工具名 | 影响面 | 可用性 | 一句话说明 | 关联手册主题 |',
    '| --- | --- | --- | --- | --- |',
  ]
  for (const tool of allTools) {
    const mapped = topicsOfTool.get(tool.name) ?? []
    const topicText =
      mapped.length > 0
        ? mapped.join('、')
        : INTERNAL_TOOLS.has(tool.name)
          ? '需 `--allow-solve` 开启'
          : '—'
    const availability = OPTIONAL_ADDON_TOOLS.get(tool.name) ?? '默认'
    lines.push(
      `| \`${tool.name}\` | ${tool.impact} | ${cell(availability)} | ${cell(summarizeDescription(tool.description))} | ${cell(topicText)} |`,
    )
  }
  lines.push('')
  return lines.join('\n')
}

/** 生成全部 Skills 产物（相对路径 → 确定性 UTF-8 LF 文本）。 */
export function renderSkillsFiles({ topics, tools }) {
  const topicById = new Map(topics.map((topic) => [topic.id, topic]))
  const structTools = filterHeadlessStructTools(tools)
  const optionalAddonTools = filterOptionalAddonStructTools(tools)
  const files = new Map()
  files.set(
    'bio-headless/SKILL.md',
    renderHeadlessSkillMd(structTools.length, optionalAddonTools.length),
  )
  files.set('bio-headless/scripts/bio_call.py', renderBioCallPy())
  files.set('bio-struct/SKILL.md', renderStructSkillMd(structTools, optionalAddonTools))
  files.set(
    'bio-struct/references/topics-index.md',
    renderStructTopicsIndex({ topics, structTools, optionalAddonTools }),
  )
  for (const [slug, group] of Object.entries(STRUCT_SKILL_TOPIC_GROUPS)) {
    files.set(
      `bio-struct/references/${slug}.md`,
      renderTopicBundle(group.title, group.topics, topicById),
    )
  }
  return files
}

/* ────────────────────────────── CLI ────────────────────────────── */

function parseArgs(argv) {
  let check = false
  let emitSkills = false
  let docsDir = DEFAULT_DOCS_DIR
  let skillsDir = DEFAULT_SKILLS_DIR
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') {
      check = true
      continue
    }
    if (arg === '--emit-skills') {
      emitSkills = true
      continue
    }
    if (arg === '--docs-dir') {
      const value = argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new Error('--docs-dir 需要一个目录路径')
      }
      docsDir = resolve(value)
      index += 1
      continue
    }
    if (arg === '--skills-dir') {
      const value = argv[index + 1]
      if (value === undefined || value === '' || value.startsWith('--')) {
        throw new Error('--skills-dir 需要一个目录路径')
      }
      skillsDir = resolve(value)
      index += 1
      continue
    }
    throw new Error(
      `未知参数：${arg}。用法：node scripts/gen-ai-tools-manual.mjs [--check] [--emit-skills] [--docs-dir <dir>] [--skills-dir <dir>]`,
    )
  }
  return { check, emitSkills, docsDir, skillsDir }
}

async function main() {
  const { check, emitSkills, docsDir, skillsDir } = parseArgs(process.argv.slice(2))
  let tools
  let topics
  try {
    tools = await loadToolRegistry(docsDir)
    topics = readTopics(docsDir)
  } catch (error) {
    console.error(`[ai-tools-manual] ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
    return
  }

  const { issues } = checkManual({ topics, tools })
  const expected = renderIndex({ topics, tools })
  const indexPath = join(docsDir, 'index.md')
  if (!check) {
    writeFileSync(indexPath, expected, 'utf8')
  } else {
    let actual = ''
    try {
      actual = readFileSync(indexPath, 'utf8')
    } catch {
      issues.push(`缺少生成物 docs/ai-tools/index.md；请运行 pnpm docs:ai-tools`)
    }
    // Windows checkout 默认可能把文件转成 CRLF，而生成物恒为 LF；不归一化会
    // 让 check 在 windows runner 上必然漂移（nightly 跨平台红的主因之一）。
    const normalized = actual.replace(/\r\n/g, '\n')
    if (normalized !== '' && normalized !== expected) {
      issues.push('docs/ai-tools/index.md 与生成结果不一致（漂移）；请运行 pnpm docs:ai-tools 后提交')
    }
  }

  let skillFileCount = 0
  if (emitSkills) {
    const skillFiles = renderSkillsFiles({ topics, tools })
    skillFileCount = skillFiles.size
    for (const [relPath, expectedContent] of skillFiles.entries()) {
      const targetPath = join(skillsDir, relPath)
      if (!check) {
        mkdirSync(dirname(targetPath), { recursive: true })
        writeFileSync(targetPath, expectedContent, 'utf8')
      } else {
        let actual = ''
        try {
          actual = readFileSync(targetPath, 'utf8')
        } catch {
          issues.push(`缺少生成物 skills/${relPath}；请运行 pnpm docs:ai-tools`)
          continue
        }
        const normalized = actual.replace(/\r\n/g, '\n')
        if (normalized !== expectedContent) {
          issues.push(`skills/${relPath} 与生成结果不一致（漂移）；请运行 pnpm docs:ai-tools 后提交`)
        }
      }
    }
  }

  if (issues.length > 0) {
    console.error(`[ai-tools-manual] 发现 ${issues.length} 个问题：`)
    for (const issue of issues) console.error(`  - ${issue}`)
    process.exitCode = 1
    return
  }
  const mode = check ? '校验通过' : `已生成 ${indexPath}`
  const skillSummary = emitSkills ? ` / ${skillFileCount} 个 Skill 文件` : ''
  console.log(`[ai-tools-manual] ${mode}：${tools.length} 个工具 / ${topics.length} 个主题${skillSummary}`)
}

// 作为脚本直接运行时才执行；被测试 import 时只暴露函数。
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  await main()
}
