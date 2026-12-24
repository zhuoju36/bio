#!/usr/bin/env node
/**
 * 设计 token / 样式治理检查（P0）。
 *
 * 目标不是"一次清完历史违规"，而是**建立机制与基线**：P0 之前没有 CSS 管线，
 * 颜色与内联样式散落在各包的 JS/TS 字符串里——任何"全仓禁用"的门禁都会在
 * 第一次运行就红一片。所以脚本分两步：
 *
 *  1. `--update-baseline` 把**当前已有**违规按 `文件 + 规则 + 指纹` 记进
 *     `scripts/design-token-baseline.json`；
 *  2. 默认运行只报告**基线之外的新增违规**，让 `pnpm run check:styles` 能
 *     进 CI 而不阻塞历史清理。
 *
 * ## 规则
 *
 * | 规则 | 级别 | 查什么 |
 * |---|---|---|
 * | `color` | error | 非 token 文件里的裸 `#rrggbb` / `rgb()` / `hsl()` |
 * | `inlineStyle` | error | 非白名单文件里的 `.style.cssText =` / `.style.xxx =` |
 * | `globalSelector` | warn | CSS 里没有 `bio-` 前缀的裸元素/`*` 选择器 |
 * | `styleTag` | error | 裸 `createElement('style')` / `el('style')` |
 *
 * 白名单（`COLOR_WHITELIST` / `INLINE_STYLE_WHITELIST` / `STYLE_TAG_WHITELIST`）
 * 只放**职责本身就是几何/注入器**的文件，理由写在下方的常量旁。白名单内的
 * 违规不进基线，也不会在新增时报警——所以加白名单必须给理由。
 *
 * ## 指纹为什么不是行号
 *
 * 行号在每次重构/加注释时都会变，按行号存基线会把"文件顶部加一行注释"变成
 * 十几条新增违规。这里按 `规则 + 归一化文本` 计数（例如同一个文件里
 * `style.display` 出现 12 次就记 12），行号只用于报告。代价是同指纹的旧违规
 * 被删、又新增同指纹时不算新增——这正是"同类写法没有恶化"的口径。
 *
 * ## 扫描口径
 *
 *  - `packages/<包>/src/**`、`packages/<包>/client/**`；
 *  - `examples/bio-demo-web/public/**`；
 *  - 扩展名 `.ts/.tsx/.js/.jsx/.mjs/.cjs/.css/.html`；
 *  - 跳过 `dist/`、`node_modules/`、`test/`、`*.test.*`、`*.spec.*`。
 */

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs'
import { dirname, extname, join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = join(SCRIPT_DIR, '..')
export const BASELINE_PATH = join(SCRIPT_DIR, 'design-token-baseline.json')
export const BASELINE_RELATIVE = 'scripts/design-token-baseline.json'

const SCAN_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.css',
  '.html',
])

const SKIP_DIRECTORIES = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'coverage',
  'test',
  'tests',
  '__tests__',
])

/** 规则定义：级别决定退出码（warn 默认只提示，`--strict` 才失败）。 */
export const RULES = Object.freeze({
  color: { level: 'error', label: '裸颜色' },
  inlineStyle: { level: 'error', label: '内联样式' },
  globalSelector: { level: 'warn', label: '无前缀全局选择器' },
  styleTag: { level: 'error', label: '裸 <style> 注入' },
})

/**
 * 颜色白名单：这两个文件是 token 的**定义处**，本来就该出现色值。
 *
 * `styles.ts` 虽然 P0 后已不再直接写色值，仍保留白名单：它承载外壳样式，
 * 未来若确实需要写一个 token 之外的实验色，应当先讨论，而不是让脚本逼着
 * 把色值藏进别处。
 */
const COLOR_WHITELIST = new Set([
  'packages/bio-ui/src/tokens.ts',
  'packages/bio-ui/src/styles.ts',
  // 钢结构设计报告是**独立可打印 HTML**（导出到用户磁盘、脱离应用主题），
  // 不能依赖 --bio-* 变量；颜色只用于报告自身的通过/失败语义，不影响应用界面。
  'packages/bio-plugin-steel-design/src/report.ts',
  // 铝合金设计报告同理：独立可打印 HTML，颜色只用于报告自身的通过/失败语义。
  'packages/bio-plugin-aluminum-design/src/report.ts',
  // 木结构设计报告同理：独立可打印 HTML，颜色只用于报告自身的通过/失败语义。
  'packages/bio-plugin-timber-design/src/report.ts',
  // 日照热力色阶是**数据编码**（0 → 蓝、满窗 → 红），与图表色板同类：
  // 它必须跨深浅色主题保持一致（同一分钟数不能换主题就变颜色），
  // 所以不能走 --bio-* 变量；图例外壳的标题/刻度/边框仍全部走变量。
  'packages/bio-plugin-sunlight/client/analysis/color-scale.js',
  // 3D 视图背景预设是**用户选择的数据色**（写入偏好的业务值），不是 UI
  // 主题色：它必须保持用户挑的那个颜色，不能随浅色/深色主题变化；设置
  // 分区的其余配色（色块边框、按钮、错误文字）仍全部走 --bio-* 变量。
  // 该文件只允许放预设色数据，UI 代码文件不得加入白名单。
  'packages/bio-plugin-viewport/client/background-presets.js',
])

/**
 * 内联样式白名单：**只放几何/画布/虚拟列表/拖拽尺寸**。
 *
 * 这些值依赖运行时测量（canvas 像素、滚动位置、行高、弹层坐标），
 * 用 CSS 类表达反而要每帧写 CSS 变量，P0 不迁。带调色值的内联样式
 * **不**在这里——它们进基线，由 P1 原语清理。
 */
const INLINE_STYLE_WHITELIST = new Map([
  [
    'packages/bio-viewport/src/host/viewport-host.ts',
    'WebGL 画布元素本身的 display/尺寸/触控行为（renderer 挂载，不是主题样式）',
  ],
  [
    'packages/bio-viewport/src/colorbar.ts',
    '色条绝对定位/宽高来自 legendLayout 的运行时尺寸（不是主题样式）；颜色/描边全部走 CSS 变量',
  ],
  [
    'packages/bio-viewport/src/overlay.ts',
    '浮层槽位的显隐/坐标/toast 透明度是运行时生命周期（不是主题样式）；颜色全部走 CSS 变量',
  ],
  [
    'packages/bio-viewport/src/screenshot.ts',
    '截图克隆节点的宽高/定位与隐藏下载链接来自运行时视口测量；不含调色值，颜色仍由被克隆的 CSS 变量提供',
  ],
  ['packages/bio-plugin-cad/client/viewport.js', 'CAD 画布/HUD 的尺寸与绝对定位'],
  ['packages/bio-plugin-cad/client/context-menu.js', '右键菜单弹层坐标'],
  [
    'packages/bio-plugin-struct-workbench/client/virtual-list.js',
    '虚拟列表行高/偏移（随滚动每帧变化）',
  ],
  ['examples/bio-demo-web/public/bench.js', 'bench 画布 renderer 尺寸'],
])

/**
 * 样式注入白名单：只有注入器本身可以 `createElement('style')`。
 *
 * 插件面板的 fallback（宿主没提供 `injectStylesOnce` 时）进基线：它属于
 * P0 之前的兼容路径，新代码必须走注入器。
 */
const STYLE_TAG_WHITELIST = new Set([
  'packages/bio-ui/src/inject-styles.ts',
  // 钢结构对话框：宿主提供 injectStylesOnce 时走它；没有时退化为 <style>（旧宿主/测试）。
  'packages/bio-plugin-steel-design/client/ui.js',
  // 铝合金对话框同理：优先 injectStylesOnce，旧宿主/测试才退化为 <style>。
  'packages/bio-plugin-aluminum-design/client/ui.js',
  // 木结构对话框同理：优先 injectStylesOnce，旧宿主/测试才退化为 <style>。
  'packages/bio-plugin-timber-design/client/ui.js',
  // 结构制图对话框同理：优先 injectStylesOnce，旧宿主/测试才退化为 <style>。
  'packages/bio-plugin-struct-drawings/client/ui.js',
])

/** 扫描目录（相对仓库根）；packages 只取每个包的 src/client。 */
const SCAN_LABEL =
  'packages/<包>/{src,client} + examples/bio-demo-web/public'

/* ────────────────────────────── 扫描 ────────────────────────────── */

function toPosix(path) {
  return path.split(sep).join('/')
}

function isTestFile(name) {
  return /\.(test|spec)\.[^.]+$/.test(name)
}

function shouldScanFile(name) {
  if (isTestFile(name)) return false
  return SCAN_EXTENSIONS.has(extname(name).toLowerCase())
}

function walk(directory, files) {
  let entries
  try {
    entries = readdirSync(directory, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const absolute = join(directory, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRECTORIES.has(entry.name)) walk(absolute, files)
    } else if (entry.isFile() && shouldScanFile(entry.name)) {
      files.push(absolute)
    }
  }
}

/**
 * 收集扫描文件（相对仓库根、POSIX 分隔符、排序）。
 *
 * 排序是为了让基线文件 diff 稳定：目录遍历顺序不保证跨平台一致。
 */
export function collectScanFiles(repoRoot = REPO_ROOT) {
  const absoluteFiles = []

  const packagesDir = join(repoRoot, 'packages')
  let packages = []
  try {
    packages = readdirSync(packagesDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort()
  } catch {
    packages = []
  }
  for (const name of packages) {
    for (const sub of ['src', 'client']) {
      const directory = join(packagesDir, name, sub)
      if (existsSync(directory)) walk(directory, absoluteFiles)
    }
  }

  const publicDir = join(repoRoot, 'examples', 'bio-demo-web', 'public')
  if (existsSync(publicDir)) walk(publicDir, absoluteFiles)

  return [...new Set(absoluteFiles)]
    .map((absolute) => toPosix(absolute.slice(repoRoot.length + 1)))
    .sort()
}

/* ────────────────────────────── 文本处理 ────────────────────────── */

function isScript(ext) {
  return ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'].includes(ext)
}

/**
 * 把注释替换成等长空白（保留换行）。
 *
 * 为什么不直接删：删掉会让所有行号前移，报告定位就错了；等长替换能保证
 * 索引与原始文件一一对应。
 */
function maskComments(source, ext) {
  let text = source.replace(/\/\*[\s\S]*?\*\//g, (match) =>
    match.replace(/[^\n]/g, ' '),
  )
  if (isScript(ext)) {
    // `//` 行注释；排除 `://`（URL）与转义斜杠，避免把链接后半行当注释。
    text = text.replace(/(^|[^:\\/])\/\/[^\n]*/gm, (match, lead) =>
      lead + ' '.repeat(match.length - lead.length),
    )
  }
  if (ext === '.html') {
    text = text.replace(/<!--[\s\S]*?-->/g, (match) =>
      match.replace(/[^\n]/g, ' '),
    )
  }
  return text
}

/** 预计算行首偏移，供 `lineAt` 做二分。 */
function lineStarts(source) {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source[index] === '\n') starts.push(index + 1)
  }
  return starts
}

function lineAt(starts, index) {
  let low = 0
  let high = starts.length - 1
  while (low <= high) {
    const middle = (low + high) >> 1
    if (starts[middle] <= index) low = middle + 1
    else high = middle - 1
  }
  return Math.max(1, low)
}

/* ────────────────────────────── 规则实现 ────────────────────────── */

const COLOR_PATTERNS = [
  /#[0-9a-fA-F]{3,8}\b/g,
  /\brgba?\([^)\n]*\)/g,
  /\bhsla?\([^)\n]*\)/g,
]

function normalizeColor(value) {
  return value.toLowerCase().replace(/\s+/g, '')
}

function scanColors(file, text, starts, violations) {
  for (const pattern of COLOR_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      const raw = match[0]
      violations.push({
        file,
        line: lineAt(starts, match.index),
        rule: 'color',
        fingerprint: normalizeColor(raw),
        match: raw,
        message: `裸颜色 ${raw}`,
      })
    }
  }
}

const INLINE_STYLE_PATTERN = /\.style\.([A-Za-z][A-Za-z0-9_]*)\s*=(?!=)/g

function scanInlineStyles(file, text, starts, violations) {
  INLINE_STYLE_PATTERN.lastIndex = 0
  let match
  while ((match = INLINE_STYLE_PATTERN.exec(text)) !== null) {
    const property = match[1]
    violations.push({
      file,
      line: lineAt(starts, match.index),
      rule: 'inlineStyle',
      fingerprint: `style.${property}`,
      match: match[0],
      message: `内联样式 style.${property} =`,
    })
  }
}

const STYLE_TAG_PATTERNS = [
  {
    pattern: /\bcreateElement\(\s*['"]style['"]\s*\)/g,
    fingerprint: "createElement('style')",
  },
  {
    pattern: /\bel\(\s*['"]style['"]\s*\)/g,
    fingerprint: "el('style')",
  },
]

function scanStyleTags(file, text, starts, violations) {
  for (const { pattern, fingerprint } of STYLE_TAG_PATTERNS) {
    pattern.lastIndex = 0
    let match
    while ((match = pattern.exec(text)) !== null) {
      violations.push({
        file,
        line: lineAt(starts, match.index),
        rule: 'styleTag',
        fingerprint,
        match: match[0],
        message: `裸样式注入 ${fingerprint}；请改用 injectStylesOnce()`,
      })
    }
  }
}

/** 从 JS/CSS/HTML 源里取出可能含 CSS 选择器的文本块（记录块在源里的偏移）。 */
function extractCssTexts(file, source) {
  const ext = extname(file).toLowerCase()
  if (ext === '.css') return [{ text: source, index: 0 }]
  if (ext === '.html') {
    const blocks = []
    const pattern = /<style[^>]*>([\s\S]*?)<\/style>/gi
    let match
    while ((match = pattern.exec(source)) !== null) {
      const text = match[1]
      const index = match.index + match[0].indexOf(text)
      blocks.push({ text, index })
    }
    return blocks
  }
  if (!isScript(ext)) return []

  const blocks = []
  // 样式字符串在本仓库里都是模板字面量；普通字符串只放声明（cssText），
  // 没有选择器，不需要参与第三条规则。
  const pattern = /`((?:[^`\\]|\\.)*)`/g
  let match
  while ((match = pattern.exec(source)) !== null) {
    const text = match[1]
    if (!text.includes('{') || !text.includes('}') || !text.includes(':')) continue
    // 排除明显不是 CSS 的模板串（例如 SQL/JSON 片段）。
    if (!/(^|\n)\s*(?:[.#*@a-zA-Z][^\n{]*)\{/.test(text)) continue
    blocks.push({ text, index: match.index + 1 })
  }
  return blocks
}

/**
 * JS 代码片段里的关键字：模板字面量装的是文档/示例代码时（AI 工具说明、
 * 帮助文本），`const { … } = …` / `return { … }` 会被误当成"无前缀全局选择器"。
 *
 * 判据只收**头部第一个词**：CSS 元素选择器里不存在这些词（`input`/`div` 等
 * 都合法），所以按词排除不会漏掉真实违规（`input[type=text] {` 的首词是
 * `input[type=text]`，不在表里）。
 */
const JS_HEADER_WORDS = new Set([
  'const', 'let', 'var', 'return', 'if', 'else', 'for', 'while', 'switch',
  'do', 'try', 'catch', 'finally', 'function', 'class', 'new', 'typeof',
  'await', 'yield', 'true', 'false', 'null', 'undefined', 'this', 'import',
  'export', 'super', 'async',
])

/**
 * 从一个选择器里取"裸元素名"：`div` / `button` / `*`；带 `.bio-` 前缀、
 * 类/ID/属性/伪类开头的选择器返回 null（不算全局裸选择器）。
 */
function selectorBase(selector) {
  let value = selector.trim()
  if (value === '' || value.startsWith('@')) return null
  // 模板字面量里的 JS 代码（`const { … }` / `return { … }`）不是选择器。
  const firstWord = value.split(/[\s>+~{]/, 1)[0]?.toLowerCase() ?? ''
  if (JS_HEADER_WORDS.has(firstWord)) return null
  // 带 bio- 的约定前缀一律放行：`.bio-root *`、`.bio-settings input` 都算
  // 已被外壳命名空间圈住，不是"无前缀全局选择器"。
  if (value.includes('bio-')) return null

  value = value
    .replace(/::?[A-Za-z-]+(?:\([^)]*\))?/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .trim()
  if (value === '') return null

  const last = value.split(/[\s>+~]+/).filter(Boolean).pop()
  if (last === undefined) return null
  // 头部可能不是从关键字开头（`= b\nreturn {`），基名照样可能是 JS 词。
  if (JS_HEADER_WORDS.has(last.toLowerCase())) return null
  if (last === '*') return '*'
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(last)) return last.toLowerCase()
  return null
}

/**
 * 解析 CSS 文本里的规则头，返回裸元素选择器。
 *
 * 用花括号栈而不是逐行正则：`html,\nbody {` 这种多行选择器列表、以及
 * `@keyframes { from { … } }` 里的 `from/to` 都需要上下文才能区分。
 */
function findGlobalSelectors(cssText) {
  const text = cssText.replace(/\/\*[\s\S]*?\*\//g, '')
  const results = []
  const stack = []
  let buffer = ''

  const processHeader = (header, index) => {
    const parent = stack[stack.length - 1]
    if (parent?.skip === true) return
    if (header === '' || header.startsWith('@')) return
    for (const part of header.split(',')) {
      const base = selectorBase(part)
      if (base !== null) results.push({ selector: base, index })
    }
  }

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (char === '{') {
      const header = buffer.trim()
      processHeader(header, index)
      const isKeyframes = /^@(?:-[a-z]+-)?keyframes\b/i.test(header)
      stack.push({ skip: isKeyframes })
      buffer = ''
    } else if (char === '}') {
      stack.pop()
      buffer = ''
    } else if (char === ';') {
      buffer = ''
    } else {
      buffer += char
    }
  }
  return results
}

function scanGlobalSelectors(file, source, text, starts, violations) {
  for (const block of extractCssTexts(file, text)) {
    for (const { selector, index } of findGlobalSelectors(block.text)) {
      violations.push({
        file,
        line: lineAt(starts, block.index + index),
        rule: 'globalSelector',
        fingerprint: selector,
        match: selector,
        message: `全局选择器 ${selector} {（建议加 .bio- 前缀或类名）`,
      })
    }
  }
}

/* ────────────────────────────── 扫描入口 ────────────────────────── */

/**
 * 扫描一段文本。导出给单测与后续报告脚本复用。
 *
 * @param {string} file 仓库相对路径（POSIX）。
 * @param {string} source 文件原文。
 */
export function scanText(file, source) {
  const ext = extname(file).toLowerCase()
  const text = maskComments(source, ext)
  const starts = lineStarts(source)
  const violations = []

  if (!COLOR_WHITELIST.has(file)) {
    scanColors(file, text, starts, violations)
  }
  if (!INLINE_STYLE_WHITELIST.has(file)) {
    scanInlineStyles(file, text, starts, violations)
  }
  if (!STYLE_TAG_WHITELIST.has(file)) {
    scanStyleTags(file, text, starts, violations)
  }
  scanGlobalSelectors(file, source, text, starts, violations)

  return violations
}

/** 扫描整个仓库（默认范围见文件头）。 */
export function scanRepository(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const files = collectScanFiles(repoRoot)
  const violations = []
  for (const file of files) {
    let source
    try {
      source = readFileSync(join(repoRoot, file), 'utf8')
    } catch {
      // 读不了的文件（权限/竞态删除）跳过：检查脚本不应因为一个坏文件崩掉。
      continue
    }
    violations.push(...scanText(file, source))
  }
  return { files, violations }
}

/* ────────────────────────────── 基线 ────────────────────────────── */

function sortedObject(object) {
  return Object.fromEntries(
    Object.keys(object)
      .sort()
      .map((key) => [key, object[key]]),
  )
}

/** 按 `文件 → 规则 → { total, fingerprints }` 汇总。 */
export function buildBaseline(violations, files) {
  const byFile = {}
  const totals = { color: 0, inlineStyle: 0, globalSelector: 0, styleTag: 0 }
  for (const violation of violations) {
    const file = (byFile[violation.file] ??= {})
    const rule = (file[violation.rule] ??= { total: 0, fingerprints: {} })
    rule.total += 1
    rule.fingerprints[violation.fingerprint] =
      (rule.fingerprints[violation.fingerprint] ?? 0) + 1
    totals[violation.rule] = (totals[violation.rule] ?? 0) + 1
  }

  const normalizedFiles = {}
  for (const fileName of Object.keys(byFile).sort()) {
    const rules = {}
    for (const ruleName of Object.keys(byFile[fileName]).sort()) {
      const entry = byFile[fileName][ruleName]
      rules[ruleName] = {
        total: entry.total,
        fingerprints: sortedObject(entry.fingerprints),
      }
    }
    normalizedFiles[fileName] = rules
  }

  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    scannedFiles: files.length,
    totals,
    files: normalizedFiles,
  }
}

/** 读基线；不存在或结构不合法时返回 null（调用方决定是报错还是重建）。 */
export function loadBaseline(path = BASELINE_PATH) {
  if (!existsSync(path)) return null
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    if (parsed.files === null || typeof parsed.files !== 'object') return null
    return parsed
  } catch {
    return null
  }
}

/**
 * 与基线比较：同一 `文件+规则+指纹` 的前 N 条算历史，第 N+1 条起算新增。
 */
export function diffAgainstBaseline(violations, baseline) {
  const seen = new Map()
  const newViolations = []
  for (const violation of violations) {
    const key = `${violation.file}\u0000${violation.rule}\u0000${violation.fingerprint}`
    const count = (seen.get(key) ?? 0) + 1
    seen.set(key, count)
    const baselineCount =
      baseline?.files?.[violation.file]?.[violation.rule]?.fingerprints?.[
        violation.fingerprint
      ] ?? 0
    if (count > baselineCount) newViolations.push(violation)
  }
  return newViolations
}

/* ────────────────────────────── 报告 ────────────────────────────── */

function packageOf(file) {
  const parts = file.split('/')
  if (parts[0] === 'packages' && parts[1] !== undefined) return parts[1]
  if (parts[0] === 'examples' && parts[1] !== undefined) return parts[1]
  return 'other'
}

/** 汇总：规则计数、按包、按文件（按数量降序）。 */
export function summarize(violations) {
  const byRule = { color: 0, inlineStyle: 0, globalSelector: 0, styleTag: 0 }
  const byPackage = {}
  const byFile = {}
  for (const violation of violations) {
    byRule[violation.rule] = (byRule[violation.rule] ?? 0) + 1
    const pkg = packageOf(violation.file)
    byPackage[pkg] = (byPackage[pkg] ?? 0) + 1
    byFile[violation.file] = (byFile[violation.file] ?? 0) + 1
  }
  return {
    total: violations.length,
    byRule,
    byPackage: sortedObject(byPackage),
    topFiles: Object.entries(byFile)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([file, count]) => ({ file, count })),
  }
}

function formatCounts(counts) {
  return Object.keys(RULES)
    .map((rule) => `${rule} ${counts[rule] ?? 0}`)
    .join(' / ')
}

function newErrorsOf(newViolations) {
  return newViolations.filter((violation) => RULES[violation.rule]?.level === 'error')
}

function newWarningsOf(newViolations) {
  return newViolations.filter((violation) => RULES[violation.rule]?.level === 'warn')
}

/* ────────────────────────────── CLI ────────────────────────────── */

function parseArgs(argv) {
  return {
    updateBaseline: argv.includes('--update-baseline'),
    strict: argv.includes('--strict'),
    json: argv.includes('--json'),
    selfTest: argv.includes('--self-test'),
  }
}

function printNewViolations(violations, limit = 40) {
  for (const violation of violations.slice(0, limit)) {
    console.log(`  ✗ ${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`)
  }
  if (violations.length > limit) {
    console.log(`  … 另有 ${violations.length - limit} 条新增，见 --json 输出`)
  }
}

/**
 * 脚本自检：用一段固定的坏文本跑纯函数，防止"规则被改到永远不命中"。
 * 不依赖仓库文件，所以 CI 里可以先自检再扫描。
 */
function runSelfTest() {
  // CSS 必须放在模板字面量里：JavaScript 里的样式注入本来就是模板串，
  // 普通字符串里的 `div {` 是数据而不是样式表，不应被第三条规则命中。
  const sample = [
    'const css = `',
    '.bio-root { color: #10151c; }',
    'div { padding: 0; }',
    '`',
    '.x { border: 1px solid rgba(1, 2, 3, 0.5); }',
    "const style = doc.createElement('style')",
    "node.style.display = 'block'",
  ].join('\n')
  // 模板字面量里的 JS 代码不能被当成选择器（`const { … }` / `return { … }`）：
  // AI 工具说明里常有代码示例，误报会把基线越抬越高。
  const jsSample = ['const doc = `', 'const { a } = b', 'return { ok: true }', '`'].join('\n')
  const jsGlobal = scanText('sample-js.ts', jsSample).filter((item) => item.rule === 'globalSelector')
  if (jsGlobal.length > 0) {
    console.error(
      `[design-tokens] 自检失败：JS 代码被误判为全局选择器 ${jsGlobal.map((item) => item.selector).join(', ')}`,
    )
    return false
  }

  const rules = new Set(scanText('sample.ts', sample).map((item) => item.rule))
  const expected = ['color', 'globalSelector', 'inlineStyle', 'styleTag']
  const missing = expected.filter((rule) => !rules.has(rule))
  if (missing.length === 0) return true
  console.error(`[design-tokens] 自检失败：规则没有命中 ${missing.join(', ')}`)
  return false
}

function main() {
  const options = parseArgs(process.argv.slice(2))

  if (!options.json) {
    console.log(`[design-tokens] 扫描范围：${SCAN_LABEL}`)
  }

  const { files, violations } = scanRepository()
  const current = summarize(violations)
  const baseline = loadBaseline()

  if (options.selfTest && !runSelfTest()) process.exitCode = 1

  if (options.updateBaseline) {
    const next = buildBaseline(violations, files)
    mkdirSync(dirname(BASELINE_PATH), { recursive: true })
    writeFileSync(`${BASELINE_PATH}`, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    if (options.json) {
      console.log(
        JSON.stringify(
          {
            updatedBaseline: BASELINE_RELATIVE,
            scannedFiles: files.length,
            totals: next.totals,
          },
          null,
          2,
        ),
      )
    } else {
      console.log(
        `[design-tokens] 已更新基线 ${BASELINE_RELATIVE}：${files.length} 个文件 / ${current.total} 条历史违规`,
      )
      console.log(`[design-tokens] 分规则：${formatCounts(next.totals)}`)
    }
    return
  }

  const newViolations = baseline === null ? violations : diffAgainstBaseline(violations, baseline)
  const errors = newErrorsOf(newViolations)
  const warnings = newWarningsOf(newViolations)
  const summary = {
    scan: { roots: SCAN_LABEL, files: files.length },
    totals: current,
    baseline: baseline === null ? null : { path: BASELINE_RELATIVE, totals: baseline.totals },
    newViolations,
    newErrorCount: errors.length,
    newWarningCount: warnings.length,
  }

  if (options.json) {
    console.log(JSON.stringify(summary, null, 2))
  } else {
    if (baseline === null) {
      console.error(
        `[design-tokens] 找不到基线 ${BASELINE_RELATIVE}；先运行 \`pnpm run check:styles:update-baseline\`。`,
      )
      process.exitCode = 1
      return
    }
    console.log(
      `[design-tokens] 扫描 ${files.length} 个文件；现状（含基线）：${formatCounts(current.byRule)}`,
    )
    console.log(
      `[design-tokens] 基线 ${BASELINE_RELATIVE}（${baseline.scannedFiles ?? '?'} 个文件）：${formatCounts(baseline.totals)}`,
    )
    console.log(
      `[design-tokens] 按包：${Object.entries(current.byPackage)
        .map(([pkg, count]) => `${pkg} ${count}`)
        .join(' / ')}`,
    )
    if (newViolations.length === 0) {
      console.log('[design-tokens] 新增违规：0 ✅（基线之外没有恶化）')
    } else {
      console.log(`[design-tokens] 新增违规：${newViolations.length} 条（错误 ${errors.length} / 警告 ${warnings.length}）`)
      printNewViolations(newViolations)
    }
    console.log(
      `[design-tokens] 提示：历史违规由基线承接；清理后运行 \`pnpm run check:styles:update-baseline\` 收紧基线。`,
    )
  }

  if (errors.length > 0) process.exitCode = 1
  if (options.strict && warnings.length > 0) process.exitCode = 1
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) main()
