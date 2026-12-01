/**
 * 使用手册只读工具 `help.list` / `help.get` 的契约测试（P7.6，ADR-0044）。
 *
 * 钉住的决策点：
 *  - 主题来自**真实文件**：标题 / 一句话 / 行数解析一致，`index.md` 不算主题；
 *  - `help.list` 的 query 过滤只影响返回集合，`total` 仍是全部主题数；
 *  - `help.get` 返回完整 markdown；过长会截断并明确标注，不是静默丢内容；
 *  - 未知主题 / 空 topic / 目录不可读 / 空文件都是**可操作错误**，不返回空串；
 *  - 两个工具都是 `impact:'read'`、服务端执行、`topic` 必填（写工具校验口径）。
 *
 * 目录用真实临时目录：读取路径与截断行为只能靠真文件系统验证。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { runTool } from '@building-in-one/bio-sdk'
import type { ToolDescriptor } from '@building-in-one/bio-sdk'

import {
  HELP_TOOL_NAMES,
  MANUAL_TOPIC_MAX_CHARS,
  helpTools,
  listManualTopics,
  readManualTopic,
} from './struct-tools-help.ts'

/* ────────────────────────────── 夹具 ────────────────────────────── */

function tempDocs(files: Readonly<Record<string, string>>): string {
  const dir = mkdtempSync(join(tmpdir(), 'bio-ai-manual-'))
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, 'utf8')
  }
  return dir
}

function cleanup(dir: string): void {
  rmSync(dir, { recursive: true, force: true })
}

const GEOMETRY = [
  '# 几何移动',
  '',
  '> 整体平移用 translate_members，移动节点用 move_joint。',
  '',
  '## 选择矩阵',
  '',
  '整体平移、节点移动、逐根修改三选一。',
].join('\n')

const ANALYSIS = [
  '# 分析与结果',
  '',
  '> 先查结果是否过期，再决定要不要重新求解。',
  '',
  '## 读取顺序',
  '',
  '先 query_result，再 run。',
].join('\n')

function toolNamed(tools: readonly ToolDescriptor[], name: string): ToolDescriptor {
  const tool = tools.find((candidate) => candidate.name === name)
  assert.ok(tool !== undefined, `缺少工具 ${name}`)
  return tool
}

const EXECUTION = { callId: 'test', caller: 'agent' } as const

/* ────────────────────────────── 主题解析 ────────────────────────────── */

test('help.list：按 id 升序列出真实主题，index.md 与非法文件名不算主题', async () => {
  const dir = tempDocs({
    'geometry-move.md': GEOMETRY,
    'analysis-results.md': ANALYSIS,
    'index.md': '# 自动生成索引\n',
    'Bad_Name.md': '# 非法文件名\n',
  })
  try {
    const tools = helpTools({ docsDir: dir })
    const outcome = await runTool(toolNamed(tools, 'help.list'), {}, EXECUTION)
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    const value = outcome.value as {
      total: number
      topics: readonly { id: string; title: string; summary: string; lines: number }[]
    }
    assert.equal(value.total, 2)
    assert.deepEqual(
      value.topics.map((topic) => topic.id),
      ['analysis-results', 'geometry-move'],
    )
    const geometry = value.topics.find((topic) => topic.id === 'geometry-move')
    assert.equal(geometry?.title, '几何移动')
    assert.equal(geometry?.summary, '整体平移用 translate_members，移动节点用 move_joint。')
    assert.equal(geometry?.lines, GEOMETRY.split('\n').length)
    // 面板工具行是人话，不是整篇 markdown。
    assert.ok(!(outcome.content[0]?.text ?? '').includes('## 选择矩阵'))
  } finally {
    cleanup(dir)
  }
})

test('help.list：query 过滤大小写不敏感，total 仍是全部主题数；空结果给出可操作提示', async () => {
  const dir = tempDocs({
    'geometry-move.md': GEOMETRY,
    'analysis-results.md': ANALYSIS,
  })
  try {
    const list = toolNamed(helpTools({ docsDir: dir }), 'help.list')
    const filtered = await runTool(list, { query: 'GEOM' }, EXECUTION)
    assert.equal(filtered.ok, true)
    if (filtered.ok) {
      const value = filtered.value as { total: number; topics: readonly { id: string }[] }
      assert.equal(value.total, 2)
      assert.deepEqual(value.topics.map((topic) => topic.id), ['geometry-move'])
    }

    const empty = await runTool(list, { query: '不存在的主题' }, EXECUTION)
    assert.equal(empty.ok, true)
    if (empty.ok) {
      const value = empty.value as { total: number; topics: readonly unknown[] }
      assert.equal(value.total, 2)
      assert.equal(value.topics.length, 0)
      assert.match(empty.content[0]?.text ?? '', /没有匹配/)
      assert.match(empty.content[0]?.text ?? '', /help\.get/)
    }
  } finally {
    cleanup(dir)
  }
})

/* ────────────────────────────── 读取 ────────────────────────────── */

test('help.get：返回完整 markdown，并提醒“参数以 schema 为准”', async () => {
  const dir = tempDocs({ 'geometry-move.md': GEOMETRY })
  try {
    const tool = toolNamed(helpTools({ docsDir: dir }), 'help.get')
    const outcome = await runTool(tool, { topic: 'geometry-move' }, EXECUTION)
    assert.equal(outcome.ok, true)
    if (!outcome.ok) return
    const value = outcome.value as {
      topic: string
      title: string
      markdown: string
      chars: number
      truncated: boolean
      note: string
    }
    assert.equal(value.topic, 'geometry-move')
    assert.equal(value.title, '几何移动')
    assert.equal(value.markdown, GEOMETRY)
    assert.equal(value.chars, GEOMETRY.length)
    assert.equal(value.truncated, false)
    assert.match(value.note, /参数以工具 schema 为准/)
    // 面板只显示一句人话，不把整篇 markdown 塞进工具行。
    const shown = outcome.content[0]?.text ?? ''
    assert.match(shown, /已加载手册「几何移动」/)
    assert.ok(!shown.includes('## 选择矩阵'))
  } finally {
    cleanup(dir)
  }
})

test('help.get：超长主题截断到上限，并明确告知截断（不静默丢内容）', async () => {
  const long = ['# 超长主题', '', '> 截断测试。', '', ...Array.from({ length: 2000 }, (_, index) => `第 ${index} 行内容`)]
  const dir = tempDocs({ 'long-topic.md': long.join('\n') })
  try {
    const content = readManualTopic('long-topic', dir)
    assert.equal(content.truncated, true)
    assert.ok(content.chars > MANUAL_TOPIC_MAX_CHARS)
    assert.ok(content.markdown.length <= MANUAL_TOPIC_MAX_CHARS + 200, '截断后长度不应超过上限太多')
    assert.match(content.markdown, /已截断/)
    assert.match(content.markdown, /docs\/ai-tools\/long-topic\.md/)
    // 开头内容保留：截断是“保留前 N 字符”，不是丢整篇。
    assert.match(content.markdown, /# 超长主题/)
  } finally {
    cleanup(dir)
  }
})

test('help.get：未知主题是可操作错误，列出可用与相近主题（不返回空串）', async () => {
  const dir = tempDocs({
    'geometry-move.md': GEOMETRY,
    'analysis-results.md': ANALYSIS,
  })
  try {
    const tool = toolNamed(helpTools({ docsDir: dir }), 'help.get')
    const outcome = await runTool(tool, { topic: 'geometry-mov' }, EXECUTION)
    assert.equal(outcome.ok, false)
    if (outcome.ok) return
    assert.match(outcome.error, /未知手册主题：geometry-mov/)
    assert.match(outcome.error, /可用主题：analysis-results、geometry-move/)
    assert.match(outcome.error, /相近主题：geometry-move/)
    assert.match(outcome.error, /help\.list/)
  } finally {
    cleanup(dir)
  }
})

test('help.get：空 topic 与非法 id 都给可操作错误', async () => {
  const dir = tempDocs({ 'geometry-move.md': GEOMETRY })
  try {
    const tool = toolNamed(helpTools({ docsDir: dir }), 'help.get')
    const empty = await runTool(tool, { topic: '   ' }, EXECUTION)
    assert.equal(empty.ok, false)
    if (!empty.ok) assert.match(empty.error, /缺少 topic/)

    const traversal = await runTool(tool, { topic: '../secret' }, EXECUTION)
    assert.equal(traversal.ok, false)
    if (!traversal.ok) assert.match(traversal.error, /主题 id 非法/)
  } finally {
    cleanup(dir)
  }
})

test('help.get / help.list：目录不可读或主题文件为空时报错，而不是空字符串', async () => {
  const missingDir = join(tmpdir(), `bio-ai-manual-missing-${process.pid}`)
  rmSync(missingDir, { recursive: true, force: true })
  const list = toolNamed(helpTools({ docsDir: missingDir }), 'help.list')
  const missing = await runTool(list, {}, EXECUTION)
  assert.equal(missing.ok, false)
  if (!missing.ok) assert.match(missing.error, /读不到 AI 工具手册目录/)

  const dir = tempDocs({ 'empty-topic.md': '   \n\n' })
  try {
    const get = toolNamed(helpTools({ docsDir: dir }), 'help.get')
    const empty = await runTool(get, { topic: 'empty-topic' }, EXECUTION)
    assert.equal(empty.ok, false)
    if (!empty.ok) {
      assert.match(empty.error, /文件是空的/)
      assert.match(empty.error, /pnpm docs:ai-tools/)
    }
  } finally {
    cleanup(dir)
  }
})

/* ────────────────────────────── 契约 ────────────────────────────── */

test('工具契约：help.list / help.get 都是只读服务端工具，help.get 的 topic 必填', () => {
  const tools = helpTools()
  assert.deepEqual(
    tools.map((tool) => tool.name),
    [...HELP_TOOL_NAMES],
  )
  for (const tool of tools) {
    assert.equal(tool.impact, 'read', `${tool.name} 必须是只读`)
    assert.equal(tool.execution, 'server', `${tool.name} 必须服务端执行`)
  }
  const get = toolNamed(tools, 'help.get')
  assert.equal(get.parameters['topic']?.required, true)
  const list = toolNamed(tools, 'help.list')
  assert.notEqual(list.parameters['query']?.required, true)
})

test('默认目录指向仓库 docs/ai-tools：真实主题可列且非空', () => {
  const topics = listManualTopics()
  assert.ok(topics.length >= 10, `至少 10 个主题，实际 ${topics.length}`)
  for (const topic of topics) {
    assert.ok(topic.title !== topic.id, `${topic.id} 缺一级标题`)
    assert.ok(topic.summary !== '', `${topic.id} 缺一句话摘要`)
  }
})
