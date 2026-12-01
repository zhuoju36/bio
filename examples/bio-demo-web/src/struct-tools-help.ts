/**
 * **使用手册只读工具**：`help.list` / `help.get`（P7.6，ADR-0044）。
 *
 * ## 为什么是工具，而不是把手册塞进系统提示词
 *
 * 结构 AI 工具已有 20+ 个。把每个工具的工作流、选型与陷阱都写进静态提示词，
 * 既会烧掉大量输入 token，又必然与工具表漂移（工具一变，提示词没人改）。
 * 手册的价值只在“真正需要时查一篇”，所以做成**只读、服务端执行**的按需工具：
 *
 *  - `help.list`：列主题（id/标题/一句话），可选 `query` 过滤；
 *  - `help.get`：按主题 id 取 markdown，过长时截断并明确告知。
 *
 * **参数契约仍以各工具的 schema 为准**：手册只写“何时用/怎么组合/坑在哪/失败
 * 怎么修”，不复制参数表（两份真相必然漂移）。
 *
 * ## 内容来源是仓库里的 markdown，不是打包进客户端的字符串
 *
 * 手册由 `docs/ai-tools/*.md` 维护，`scripts/gen-ai-tools-manual.mjs --check`
 * 校验主题覆盖与工具名。服务端每次调用现读（主题只有十来个、单篇几 KB），
 * 这样改文档不需要重新构建客户端，也不会出现“前端一份、仓库一份”。
 *
 * ## 失败必须是错误，不是空字符串
 *
 * 文档目录不可读、主题文件缺失、文件为空：都返回可操作错误（列出目录/相近主题）。
 * 返回空 markdown 会让模型以为“这个主题没有内容”，并继续凭记忆编流程。
 *
 * ## 不受模型锁影响
 *
 * 只读工具不查 `DocumentSession.locked`，也不写文档；锁定/求解进行中照样可查。
 * 工具网关按 `impact: 'read'` 直接执行（不要求 confirmed），角色过滤也只读。
 */

import { readFileSync, readdirSync } from 'node:fs'
import { resolve, sep } from 'node:path'

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'

import { resolveBundledOrDocsDir, resolvePackageRoot } from './runtime-paths.ts'

/* ────────────────────────────── 常量与依赖 ────────────────────────────── */

/**
 * 手册目录的默认位置：优先 `BIO_AI_TOOLS_DIR` 与包内 `assets/ai-tools`，
 * 仓库开发态回落到 `docs/ai-tools`（兼容源码运行与 `dist/` 构建产物）。
 */
export const DEFAULT_MANUAL_DIR = resolveBundledOrDocsDir(
  resolvePackageRoot(import.meta.url),
  'ai-tools',
  'BIO_AI_TOOLS_DIR',
)

/**
 * 单篇手册返回给模型的最大字符数。
 *
 * 主题正文按 30–80 行维护（约 3–6 KB），正常情况下不会触发；上限只防“有人把
 * 整本规范贴进一篇”。截断时保留开头并在末尾明确写“已截断”，不静默丢内容。
 */
export const MANUAL_TOPIC_MAX_CHARS = 16000

/** 手册工具依赖：测试可注入临时目录，生产走默认仓库路径。 */
export interface HelpToolDeps {
  /** 手册目录（含 `*.md`）；缺省 {@link DEFAULT_MANUAL_DIR}。 */
  readonly docsDir?: string
}

/** 一个主题的元数据（`help.list` 的一条）。 */
export interface ManualTopic {
  /** 主题 id = 文件名去掉 `.md`（`geometry-move`）。 */
  readonly id: string
  /** 一级标题。 */
  readonly title: string
  /** 标题下一行的 `> 一句话`（没有时退化为首段）。 */
  readonly summary: string
  /** 原始 markdown 行数（含空行）。 */
  readonly lines: number
}

/** `help.get` 的完整结果。 */
export interface ManualTopicContent extends ManualTopic {
  /** 主题 markdown（可能已截断）。 */
  readonly markdown: string
  /** 截断前的原始字符数。 */
  readonly chars: number
  /** 是否发生截断。 */
  readonly truncated: boolean
}

/* ────────────────────────────── 解析与读取 ────────────────────────────── */

function docsDirOf(deps: HelpToolDeps): string {
  const configured = deps.docsDir
  return configured === undefined || configured.trim() === '' ? DEFAULT_MANUAL_DIR : configured
}

/** 文件名（不含扩展名）是否像主题 id：小写、数字、连字符。 */
function isTopicId(value: string): boolean {
  return /^[a-z][a-z0-9-]*$/.test(value)
}

/**
 * 从 markdown 里取标题与一句话。
 *
 * 约定：一级标题 `# …`；紧随其后的一行 `> …` 是一句话摘要。摘要缺失时退化为
 * 第一个非空、非标题、非引用行——生成脚本会把“缺摘要”报成问题，所以退化只是
 * 让手写中的文档仍可读，不是长期口径。
 */
export function parseManualTopic(id: string, markdown: string): { title: string; summary: string; lines: number } {
  const lines = markdown.split('\n')
  let title = id
  let summary = ''
  let seenTitle = false
  for (const raw of lines) {
    const line = raw.trim()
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

/** 列出全部主题（按 id 升序；`index.md` 是生成的索引，不算主题）。 */
export function listManualTopics(docsDir: string = DEFAULT_MANUAL_DIR): readonly ManualTopic[] {
  let names: readonly string[]
  try {
    names = readdirSync(docsDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
  } catch (error) {
    throw new Error(
      `读不到 AI 工具手册目录：${docsDir}（${error instanceof Error ? error.message : String(error)}）。` +
        '请确认仓库里有 docs/ai-tools/*.md，或运行 pnpm docs:ai-tools 生成索引。',
    )
  }
  const topics: ManualTopic[] = []
  for (const name of names) {
    const id = name.slice(0, -'.md'.length)
    if (id === 'index' || !isTopicId(id)) continue
    const markdown = readManualFile(docsDir, id)
    topics.push({ id, ...parseManualTopic(id, markdown) })
  }
  return topics.sort((left, right) => left.id.localeCompare(right.id))
}

/** 读单个主题文件；缺失 / 为空都抛可操作错误（绝不返回空串）。 */
function readManualFile(docsDir: string, id: string): string {
  const path = resolve(docsDir, `${id}.md`)
  // 主题 id 已限制为小写+数字+连字符，这里再挡一层路径穿越（不允许跳出 docsDir）。
  if (!path.startsWith(resolve(docsDir) + sep)) {
    throw new Error(`手册主题 id 非法：${id}（不允许路径分隔符或上级目录）。`)
  }
  let markdown: string
  try {
    markdown = readFileSync(path, 'utf8')
  } catch (error) {
    throw new Error(
      `读不到手册主题 ${id} 的文件 ${path}（${error instanceof Error ? error.message : String(error)}）。` +
        '请先用 help.list 确认主题 id；文件缺失时不要凭记忆编流程。',
    )
  }
  if (markdown.trim() === '') {
    throw new Error(`手册主题 ${id} 的文件是空的：${path}。请补内容（或运行 pnpm docs:ai-tools 检查主题覆盖）。`)
  }
  return markdown
}

/** 两个主题 id 的编辑距离（只用于“未知主题”时给相近建议）。 */
function editDistance(left: string, right: string): number {
  const rows = left.length + 1
  const cols = right.length + 1
  let previous = Array.from({ length: cols }, (_, index) => index)
  for (let row = 1; row < rows; row += 1) {
    const current = [row]
    for (let col = 1; col < cols; col += 1) {
      const cost = left[row - 1] === right[col - 1] ? 0 : 1
      current[col] = Math.min(
        (previous[col] ?? 0) + 1,
        (current[col - 1] ?? 0) + 1,
        (previous[col - 1] ?? 0) + cost,
      )
    }
    previous = current
  }
  return previous[cols - 1] ?? left.length
}

/** 未知主题时挑相近 id；没有相近的就给全部（最多 8 个）。 */
export function suggestTopics(wanted: string, topics: readonly ManualTopic[]): readonly string[] {
  const ranked = topics
    .map((topic) => ({ id: topic.id, distance: editDistance(wanted, topic.id) }))
    .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id))
  const threshold = Math.max(3, Math.ceil(wanted.length / 2))
  const near = ranked.filter((entry) => entry.distance <= threshold).map((entry) => entry.id)
  return (near.length > 0 ? near : ranked.map((entry) => entry.id)).slice(0, 8)
}

/** 取一篇主题（可能截断）；未知 / 缺失都抛可操作错误。 */
export function readManualTopic(
  topic: string,
  docsDir: string = DEFAULT_MANUAL_DIR,
): ManualTopicContent {
  const id = topic.trim()
  if (id === '') {
    throw new Error('缺少 topic：需要手册主题 id（例如 geometry-move）；先用 help.list 查看可用主题。')
  }
  if (!isTopicId(id)) {
    throw new Error(
      `手册主题 id 非法：${id}（只接受小写字母/数字/连字符，例如 geometry-move）。` +
        '先用 help.list 查看可用主题。',
    )
  }
  const topics = listManualTopics(docsDir)
  if (!topics.some((candidate) => candidate.id === id)) {
    const near = suggestTopics(id, topics)
    throw new Error(
      `未知手册主题：${id}。可用主题：${topics.map((candidate) => candidate.id).join('、') || '（无）'}。` +
        (near.length > 0 ? `相近主题：${near.join('、')}。` : '') +
        '先用 help.list 查看主题清单（可带 query 过滤），再用 help.get 读取。',
    )
  }
  const markdown = readManualFile(docsDir, id)
  const meta = parseManualTopic(id, markdown)
  const truncated = markdown.length > MANUAL_TOPIC_MAX_CHARS
  const body = truncated
    ? `${markdown.slice(0, MANUAL_TOPIC_MAX_CHARS)}\n\n（已截断：本主题共 ${markdown.length} 字符，` +
      `只返回前 ${MANUAL_TOPIC_MAX_CHARS} 字符；完整内容见仓库 docs/ai-tools/${id}.md。）`
    : markdown
  return { id, ...meta, markdown: body, chars: markdown.length, truncated }
}

/* ────────────────────────────── 工具 ────────────────────────────── */

/** 手册工具共用的提醒：手册不替代 schema。 */
const SCHEMA_REMINDER = '参数以工具 schema 为准；手册只写选型、组合、陷阱与失败修法。'

/** 组装两个手册工具。 */
export function helpTools(deps: HelpToolDeps = {}): readonly ToolDescriptor[] {
  const docsDir = docsDirOf(deps)

  const listTool = defineTool({
    name: 'help.list',
    impact: 'read',
    execution: 'server',
    description:
      '列出可用的 AI 工具使用手册主题（id / 标题 / 一句话）。' +
      '工具选型、跨工具流程或失败修法不确定时先查手册；可用 query 过滤。' +
      '参数与必填项仍以各工具 schema 为准。只读，不改文档。',
    parameters: {
      query: {
        type: 'string',
        description: '可选：按主题 id / 标题 / 摘要做不区分大小写的包含过滤',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          total: { type: 'number', required: true, description: '全部主题数' },
          topics: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                title: { type: 'string', required: true },
                summary: { type: 'string', required: true },
                lines: { type: 'number', required: true },
              },
            },
          },
          note: { type: 'string', required: true },
        },
      },
      render: (args, value) => {
        const lines = value.topics.map(
          (topic) => `- ${topic.id} — ${topic.title}${topic.summary === '' ? '' : `：${topic.summary}`}`,
        )
        const head =
          value.topics.length === 0
            ? `没有匹配「${args.query ?? ''}」的手册主题（共 ${value.total} 篇）。`
            : `可用手册主题 ${value.topics.length}/${value.total} 篇：`
        return [{ type: 'text', text: [head, ...lines, value.note].join('\n') }]
      },
    },
    execute(args) {
      const all = listManualTopics(docsDir)
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      const topics =
        query === ''
          ? all
          : all.filter((topic) =>
              `${topic.id} ${topic.title} ${topic.summary}`.toLowerCase().includes(query),
            )
      return {
        total: all.length,
        topics,
        note: `${SCHEMA_REMINDER} 用 help.get（topic=上列 id）读全文。`,
      }
    },
  })

  const getTool = defineTool({
    name: 'help.get',
    impact: 'read',
    execution: 'server',
    description:
      '读取一篇 AI 工具使用手册（markdown）：何时用哪个工具、怎么组合、坑在哪、失败怎么修。' +
      '工具选型/参数用法/跨工具流程不确定时先查；参数与必填项仍以工具 schema 为准。' +
      '未知主题会列出相近主题，不会返回空字符串。只读，不改文档、不受模型锁影响。',
    parameters: {
      topic: {
        type: 'string',
        required: true,
        description: '手册主题 id（见 help.list，例如 geometry-move、analysis-results）',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          topic: { type: 'string', required: true },
          title: { type: 'string', required: true },
          summary: { type: 'string', required: true },
          markdown: { type: 'string', required: true, description: '主题正文（可能截断）' },
          chars: { type: 'number', required: true, description: '截断前字符数' },
          lines: { type: 'number', required: true },
          truncated: { type: 'boolean', required: true },
          note: { type: 'string', required: true, description: '“参数以 schema 为准”提醒' },
        },
      },
      // 面板工具行只显示一句人话；模型拿到的是规范值里的完整 markdown。
      render: (_args, value) => [
        {
          type: 'text',
          text:
            `已加载手册「${value.title}」（${value.lines} 行 / ${value.chars} 字符` +
            `${value.truncated ? '，已截断' : ''}）。${SCHEMA_REMINDER}`,
        },
      ],
    },
    execute(args) {
      const content = readManualTopic(args.topic, docsDir)
      return {
        topic: content.id,
        title: content.title,
        summary: content.summary,
        markdown: content.markdown,
        chars: content.chars,
        lines: content.lines,
        truncated: content.truncated,
        note: `${SCHEMA_REMINDER} 不要把手册当参数表；调用前按工具 schema 核对必填项。`,
      }
    },
  })

  return [listTool, getTool]
}

/** 工具名清单（宿主登记、生成脚本与验收脚本对账用；顺序与 {@link helpTools} 相同）。 */
export const HELP_TOOL_NAMES = ['help.list', 'help.get'] as const
