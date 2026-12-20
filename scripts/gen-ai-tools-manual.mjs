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

import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const DEFAULT_DOCS_DIR = join(ROOT, 'docs', 'ai-tools')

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
  'loads-cases-combinations',
  'supports-links-rigidlinks',
  'analysis-results',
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
  ] = modules
  const noAnalysis = () => undefined
  const noSession = () => ({})
  const tools = [
    ...structToolsModule.structTools({ analysis: noAnalysis }),
    ...editModule.structEditTools({ analysis: noAnalysis, session: noSession }),
    ...definitionsModule.structDefinitionTools({ analysis: noAnalysis, session: noSession }),
    ...groupsModule.structGroupStageTools({ analysis: noAnalysis, session: noSession }),
    ...projectModule.structProjectTools({
      analysis: noAnalysis,
      session: noSession,
      projects: () => ({}),
      roots: () => undefined,
    }),
    ...sessionModule.structSessionTools({
      analysis: noAnalysis,
      session: noSession,
      setLock: () => false,
      clearResults: async () => ({ ok: true, cleared: 0 }),
      isSolving: () => false,
    }),
    ...helpModule.helpTools({ docsDir }),
    // 客户端工具工厂的 execute 不会在这里被调用；空 options 只影响工具表本身，
    // 不影响 name/impact/description（手册校验只读这三个字段）。
    ...cadModule.createCadClientTools({}),
    // 二维：`cadClientTools({})` 的 execute 不会被调用（只读 name/impact/description）。
    ...cad2dModule.cadClientTools({}),
    ...steelToolsModule.steelTools({ service: {} }),
    ...concreteToolsModule.concreteTools({ service: {} }),
    ...aluminumToolsModule.aluminumTools({ service: {} }),
    ...timberToolsModule.timberTools({ service: {} }),
    // 日照（ADR-0064 M3）：handler 不会被执行——这里只读 name/impact/description。
    // 工厂要求 viewer-state 实例，给一个"只实现 get()"的替身即可（不会被读）。
    ...sunlightModule.createSunlightClientTools({ state: { get: () => ({}) } }),
    // 场地（ADR-0065 M2）：handler 不执行；假 session/state/viewport 只满足工厂前置。
    ...siteModule.createSiteClientTools({
      session: { get: () => null, readContext: async () => ({ ok: false }) },
      state: { get: () => ({}), set: () => false },
      viewport: null,
    }),
    // 指标（ADR-0067 M2）：handler 不执行；假 live/快照存储只满足工厂前置。
    ...metricsModule.createMetricsClientTools({
      live: { getState: () => ({ status: 'idle', result: null, reason: null }), recompute: () => ({ status: 'idle', result: null, reason: null }) },
      snapshots: {
        max: 10,
        list: () => [],
        get: () => null,
        save: () => ({ ok: false, reason: '手册生成时不会真的保存快照。' }),
      },
    }),
    // 体块（ADR-0066 M2）：handler 不执行；假 store 只满足工厂的 `get` 前置。
    ...archMassModule.createArchMassClientTools({
      store: { get: () => null, readDocStore: async () => ({ ok: false }) },
      viewport: null,
    }),
    // 轴线（ADR-0070 M3）：handler 不执行；假 store 只满足工厂前置。
    ...structAxesModule.createAxesAiTools({
      store: { workspaceId: 'manual', document: {}, refreshDocument: async () => {} },
    }),
    // 选择集：handler 不执行；假 store 只满足工厂前置。
    ...structSelectionModule.createSelectionAiTools({
      store: { selectedMembers: [], selectedNodes: [], selectedLink: null, selectedAxisIds: [] },
    }),
    // BIM 查看（ADR-0058 M3）：handler 不执行；假 store 只满足 `getState` 前置。
    ...bimToolsModule.createBimClientTools({
      store: { getState: () => ({ links: [] }) },
    }),
  ].map((tool) => ({
    name: tool.name,
    impact: tool.impact,
    description: tool.description,
  }))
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

/* ────────────────────────────── CLI ────────────────────────────── */

function parseArgs(argv) {
  let check = false
  let docsDir = DEFAULT_DOCS_DIR
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--check') {
      check = true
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
    throw new Error(`未知参数：${arg}。用法：node scripts/gen-ai-tools-manual.mjs [--check] [--docs-dir <dir>]`)
  }
  return { check, docsDir }
}

async function main() {
  const { check, docsDir } = parseArgs(process.argv.slice(2))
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

  if (issues.length > 0) {
    console.error(`[ai-tools-manual] 发现 ${issues.length} 个问题：`)
    for (const issue of issues) console.error(`  - ${issue}`)
    process.exitCode = 1
    return
  }
  const mode = check ? '校验通过' : `已生成 ${indexPath}`
  console.log(`[ai-tools-manual] ${mode}：${tools.length} 个工具 / ${topics.length} 个主题`)
}

// 作为脚本直接运行时才执行；被测试 import 时只暴露函数。
const invokedDirectly =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  await main()
}
