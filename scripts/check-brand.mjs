#!/usr/bin/env node
/**
 * 品牌回归检查（P275）：对外名称统一为 **BiO**（B 大写、i 小写、O 大写）。
 *
 * 只钉**人类可读的品牌出现处**，不碰技术标识。允许保留小写 `bio` 的形态：
 *   - npm 包名 / 目录名 / import specifier：`@building-in-one/bio-*`、`packages/bio-*`；
 *   - 文件名 / URL / API 路由 / localStorage key / CSS 类 / data 属性 / 命令 id
 *     （`bio.legal.notice`）/ 事件名（`bio:*`）/ 文件后缀（`.bio.json`）；
 *   - 环境变量 `BIO_*`、代码标识符（`bioUi`、`createBio...`）；
 *   - 数据契约里的键与值：bundle `publisher.id = 'bio'`、`engines.bio`、
 *     glTF `extras.bio`、config `vendor: 'bio'`、插件槽位 `inject: ['bio']`。
 *
 * 为什么需要这条检查：品牌名只差三个字母的大小写，改动不会产生任何类型或构建
 * 信号；页面 title / README 首标题 / package description / 启动 banner / AI 系统
 * 提示词这五处一旦写回小写，只能靠文本回归发现。
 *
 * 用法：node scripts/check-brand.mjs
 * 退出码：0 = 通过；1 = 品牌字段不合法（逐项打印原因）。
 */

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

/** 独立小写产品名的判定：前后不能是标识符/路径/URL/扩展名/键名的邻接字符。 */
const TOKEN = /(?<![A-Za-z0-9_@$\/.-])bio(?![A-Za-z0-9_\-\/.$:])/g

const problems = []
const notes = []

function read(relative) {
  try {
    return readFileSync(join(ROOT, relative), 'utf8')
  } catch {
    problems.push(`${relative}: 文件不存在`)
    return null
  }
}

/** 逐行扫描独立小写 `bio`；Markdown 跳过围栏与行内代码。 */
function scanBrandText(relative, text, { markdown = false } = {}) {
  const hits = []
  const lines = text.split('\n')
  let inFence = false
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (markdown) {
      if (/^\s*```/.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      const parts = line.split(/(`[^`]*`)/)
      parts.forEach((part, partIndex) => {
        if (partIndex % 2 === 1) return
        TOKEN.lastIndex = 0
        if (TOKEN.test(part)) hits.push({ line: index + 1, text: line.trim() })
      })
      continue
    }
    TOKEN.lastIndex = 0
    if (TOKEN.test(line)) hits.push({ line: index + 1, text: line.trim() })
  }
  if (hits.length > 0) {
    problems.push(
      `${relative}: 品牌文案里还有独立小写 bio（应写 BiO）\n` +
        hits.map((hit) => `    ${relative}:${hit.line}  ${hit.text}`).join('\n'),
    )
  }
  return hits.length === 0
}

function expectInclude(relative, needle, label) {
  const text = read(relative)
  if (text === null) return
  if (!text.includes(needle)) problems.push(`${relative}: ${label}（找不到 ${JSON.stringify(needle)}）`)
}

function expectExclude(relative, needle, label) {
  const text = read(relative)
  if (text === null) return
  if (text.includes(needle)) problems.push(`${relative}: ${label}（仍含 ${JSON.stringify(needle)}）`)
}

// ── 1. 页面 title / 应用标题 ───────────────────────────────────
{
  const html = read('examples/bio-demo-web/public/index.html')
  if (html !== null) {
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? ''
    if (title !== 'BiO · Building-in-One') {
      problems.push(`examples/bio-demo-web/public/index.html: 页面 title 应为「BiO · Building-in-One」，实际「${title}」`)
    }
  }
  const bench = read('examples/bio-demo-web/public/bench.html')
  if (bench !== null) {
    const title = /<title>([^<]*)<\/title>/.exec(bench)?.[1] ?? ''
    if (!title.startsWith('BiO · ')) problems.push(`examples/bio-demo-web/public/bench.html: 页面 title 应以 BiO 开头，实际「${title}」`)
  }
  expectInclude('examples/bio-demo-web/public/app.js', "  title: 'BiO',", '应用标题（品牌字标）应为 BiO')
  expectInclude('examples/bio-demo-web/public/app.js', 'document.title = `BiO · ', '运行期 document.title 应为 BiO · <profile>')
  expectExclude('examples/bio-demo-web/public/app.js', "  title: 'bio',", '应用标题不得退回小写 bio')
}

// ── 2. README / 架构文档首标题 ────────────────────────────────
{
  const readme = read('README.md')
  if (readme !== null) {
    const first = readme.split('\n').find((line) => line.trim() !== '') ?? ''
    if (!first.startsWith('# BiO')) problems.push(`README.md: 首标题应以「# BiO」开头，实际「${first}」`)
  }
  const arch = read('docs/ARCHITECTURE.md')
  if (arch !== null) {
    const first = arch.split('\n').find((line) => line.trim() !== '') ?? ''
    if (!first.startsWith('# BiO')) problems.push(`docs/ARCHITECTURE.md: 首标题应以「# BiO」开头，实际「${first}」`)
  }
}

// ── 3. package.json 的 description / displayName ──────────────
{
  const packages = [
    'package.json',
    'packages/bio-core/package.json',
    'packages/bio-host/package.json',
    'packages/bio-sdk/package.json',
  ]
  for (const relative of packages) {
    const text = read(relative)
    if (text === null) continue
    let json
    try {
      json = JSON.parse(text)
    } catch (error) {
      problems.push(`${relative}: JSON 解析失败（${error.message}）`)
      continue
    }
    if (typeof json.description !== 'string' || !json.description.startsWith('BiO')) {
      problems.push(`${relative}: description 应以「BiO」开头，实际「${String(json.description)}」`)
    }
    if (json.displayName !== undefined && !String(json.displayName).startsWith('BiO')) {
      problems.push(`${relative}: displayName 应以「BiO」开头，实际「${String(json.displayName)}」`)
    }
  }
  notes.push('package.json 目前没有 displayName 字段；有则必须是 BiO 开头（本条已覆盖）')
}

// ── 4. 启动 banner / CLI 输出 ────────────────────────────────
{
  expectInclude(
    'examples/bio-demo-web/server.ts',
    'console.log(`BiO 最小 UI 已启动: http://127.0.0.1:${PORT}`)',
    '演示服务启动 banner 应为 BiO',
  )
  expectExclude('examples/bio-demo-web/server.ts', '`bio 最小 UI 已启动', '启动 banner 不得退回小写 bio')
  // 最小插件示例的 CLI 输出：`插件服务： 你好，BiO（契约版本 0.1.0）`
  expectInclude('examples/bio-example-hello-plugin/src/demo.ts', "hello.greet('BiO')", '示例 CLI 的品牌参数应为 BiO')
}

// ── 5. AI 系统提示词 ─────────────────────────────────────────
{
  const prompts = [
    'packages/bio-plugin-ai/client/agent.js',
    'packages/bio-plugin-ai/client/prompts/struct-domain.js',
    'packages/bio-plugin-ai/client/prompts/arch-domain.js',
    'packages/bio-plugin-ai/client/prompts/modeling-domain.js',
    'packages/bio-plugin-ai/client/roles.js',
  ]
  for (const relative of prompts) {
    expectInclude(relative, '你是 BiO', 'AI 系统提示词应以 BiO 称呼产品')
    expectExclude(relative, '你是 bio', 'AI 系统提示词不得退回小写 bio')
  }
}

// ── 6. 品牌文案里不得出现独立小写 bio ────────────────────────
{
  const readme = read('README.md')
  if (readme !== null) scanBrandText('README.md', readme, { markdown: true })
  const indexHtml = read('examples/bio-demo-web/public/index.html')
  if (indexHtml !== null) scanBrandText('examples/bio-demo-web/public/index.html', indexHtml)
  const license = read('LICENSE')
  if (license !== null) scanBrandText('LICENSE', license)
  const notice = read('NOTICE')
  if (notice !== null) scanBrandText('NOTICE', notice)
  const arch = read('docs/ARCHITECTURE.md')
  if (arch !== null) scanBrandText('docs/ARCHITECTURE.md', arch, { markdown: true })
}

// ── 输出 ─────────────────────────────────────────────────────
for (const note of notes) console.log(`提示：${note}`)
if (problems.length > 0) {
  console.error(`\n[check-brand] 品牌检查失败（${problems.length} 项）：`)
  for (const problem of problems) console.error(`- ${problem}`)
  console.error(
    '\n判断方法：面向人读的品牌文案写 **BiO**；包名/路径/URL/键/命令 id/代码标识符/环境变量保持小写 bio。',
  )
  process.exit(1)
}
console.log('[check-brand] 通过：页面 title / README 首标题 / package description / 启动 banner / AI 提示词均为 BiO，且品牌文案无独立小写 bio。')
