/**
 * 安全的 Markdown 渲染器（浏览器端，零依赖）。
 *
 * 设计取舍：
 *
 * 1. **只用 DOM 节点，绝不拼 HTML**。所有用户/模型文本都经 createTextNode
 *    落成文本节点；<script>、<iframe>、on* 属性因此天然只是普通字符。
 *    这也让面板的 DOM 替身（client/test/dom-stub.js 刻意不实现 innerHTML）
 *    能跑同一份渲染代码。
 * 2. **链接白名单**：只允许 http: / https: / mailto:，统一加
 *    target="_blank" 与 rel="noopener noreferrer nofollow"；javascript:、
 *    data:、相对路径一律退化为纯文本，不生成 <a>。
 * 3. **解析与渲染分离**：parseMarkdown() 返回可断言的 AST，renderMarkdown()
 *    才碰 DOM。语法测试不用依赖 DOM 替身的具体实现。
 *
 * 支持的语法（P332）：
 *
 * - ATX 标题 #–######；
 * - 段落与换行（段内单换行渲染成 <br>，符合聊天里“一行就是一行”的直觉）；
 * - 粗体（双星号 / 双下划线）、斜体（单星号 / 单下划线）、删除线（双波浪线）；
 * - 行内代码（反引号数量可不同）；
 * - 围栏代码块（三个反引号或三个波浪线；语言标签、复制按钮、保留空白与横向滚动）；
 * - 有序 / 无序 / 任务列表（可嵌套）；
 * - 引用、分隔线；
 * - 表格（表头 + 列对齐）；
 * - 链接与 <https://…> 自动链接、裸 URL 识别。
 *
 * 刻意**不做**（安全性/范围原因，见 P332 交付说明）：
 *
 * - 原始 HTML 渲染：源码里的 HTML 一律当字面文本；
 * - 图片 ![]()：不加载任何外部资源，按字面文本显示；
 * - 缩进代码块、脚注、数学公式、HTML 实体解码。
 */

import { t } from './i18n.js'

/* ────────────────────────────── 语法常量 ────────────────────────────── */

/**
 * 反引号本身用 String.fromCharCode 取：源码里不出现裸反引号字符，
 * 设计 token 检查器（按模板字面量配对扫描 CSS）不会把本文件的注释/字符串
 * 误认成样式表。
 */
const BACKTICK = String.fromCharCode(96)

const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/
const HR_RE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/
const FENCE_RE = new RegExp('^ {0,3}(' + BACKTICK + '{3,}|~{3,})([^\\n]*)$')
const BLOCKQUOTE_RE = /^ {0,3}> ?(.*)$/
const LIST_ITEM_RE = /^([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+)([\s\S]*)$/
const TABLE_DELIMITER_CELL_RE = /^:?-+:?$/
const ESCAPABLE = new Set([
  '\\', BACKTICK, '*', '_', '{', '}', '[', ']', '(', ')', '#', '+', '-', '.', '!', '|', '<', '>', '~',
])

const isWordChar = (char) => char !== undefined && /[A-Za-z0-9_]/.test(char)
const countChar = (text, char) => text.split(char).length - 1

/* ────────────────────────────── 块级解析 ────────────────────────────── */

/** 行首缩进（tab 按 4 空格计）。 */
function indentOf(line) {
  let width = 0
  for (const char of line) {
    if (char === ' ') width += 1
    else if (char === '\t') width += 4
    else break
  }
  return width
}

/** 去掉行首最多 width 列的缩进。 */
function stripIndent(line, width) {
  let removed = 0
  let index = 0
  while (index < line.length && removed < width) {
    if (line[index] === ' ') {
      removed += 1
      index += 1
    } else if (line[index] === '\t') {
      removed += 4
      index += 1
    } else {
      break
    }
  }
  return line.slice(index)
}

/** 列表项：缩进 ≥ 4 的 -/1. 视为缩进代码（本渲染器不支持），不认作列表。 */
function matchListItem(line) {
  const match = LIST_ITEM_RE.exec(line)
  if (match === null) return null
  const indent = indentOf(match[1] ?? '')
  if (indent >= 4) return null
  const marker = match[2]
  return {
    indent,
    marker,
    ordered: /^\d/.test(marker),
    number: /^\d/.test(marker) ? Number.parseInt(marker, 10) : 1,
    spacing: (match[3] ?? '').length,
    rest: match[4] ?? '',
  }
}

/** 围栏结束行：同字符、不少于起始长度、只允许尾随空白。 */
function isFenceClose(line, char, length) {
  const trimmed = line.replace(/^ {0,3}/, '').replace(/[ \t]+$/, '')
  if (trimmed.length < length) return false
  for (const item of trimmed) if (item !== char) return false
  return true
}

function hasUnescapedPipe(line) {
  let escaped = false
  for (const char of line) {
    if (escaped) {
      escaped = false
      continue
    }
    if (char === '\\') {
      escaped = true
      continue
    }
    if (char === '|') return true
  }
  return false
}

/**
 * 切表格行：去掉首尾管道，按未转义、且不在行内代码里的 | 切分。
 * 单元格里的 \| 保留给行内解析器还原成 |。
 */
function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '')
  const cells = []
  let current = ''
  let escaped = false
  let inCode = false
  for (const char of trimmed) {
    if (escaped) {
      current += char
      escaped = false
      continue
    }
    if (char === '\\') {
      current += char
      escaped = true
      continue
    }
    if (char === BACKTICK) {
      inCode = !inCode
      current += char
      continue
    }
    if (char === '|' && !inCode) {
      cells.push(current)
      current = ''
      continue
    }
    current += char
  }
  cells.push(current)
  return cells
}

function isTableDelimiterRow(line) {
  if (!line.includes('-')) return false
  const cells = splitTableRow(line)
  return cells.length > 0 && cells.every((cell) => TABLE_DELIMITER_CELL_RE.test(cell.trim()))
}

function tableStarts(lines, index) {
  if (index + 1 >= lines.length) return false
  const header = lines[index]
  if (!hasUnescapedPipe(header)) return false
  const delimiter = lines[index + 1]
  const headerCells = splitTableRow(header)
  const delimiterCells = splitTableRow(delimiter)
  if (delimiterCells.length !== headerCells.length) return false
  return isTableDelimiterRow(delimiter)
}

function startsBlock(lines, index) {
  const line = lines[index]
  if (FENCE_RE.test(line)) return true
  if (HEADING_RE.test(line)) return true
  if (HR_RE.test(line)) return true
  if (BLOCKQUOTE_RE.test(line)) return true
  if (matchListItem(line) !== null) return true
  return tableStarts(lines, index)
}

function parseHeading(match) {
  const level = match[1].length
  let content = (match[2] ?? '').trim()
  // 结尾的 ### 是可选闭合标记：# 标题 ## → 标题。
  content = content.replace(/[ \t]+#+[ \t]*$/, '')
  return { type: 'heading', level, inline: parseInline(content) }
}

function parseFence(lines, start, match) {
  const marker = match[1]
  const info = (match[2] ?? '').trim()
  const code = []
  let index = start + 1
  while (index < lines.length) {
    if (isFenceClose(lines[index], marker[0], marker.length)) {
      index += 1
      break
    }
    code.push(lines[index])
    index += 1
  }
  const language = info.split(/[ \t]+/)[0] ?? ''
  return {
    block: { type: 'code', lang: language, text: code.join('\n') },
    next: index,
  }
}

function parseBlockquote(lines, start) {
  const inner = []
  let index = start
  while (index < lines.length) {
    const match = BLOCKQUOTE_RE.exec(lines[index])
    if (match !== null) {
      inner.push(match[1])
      index += 1
      continue
    }
    // 引用里的空行：后面仍接着 > 才继续，否则引用结束。
    if (lines[index].trim() === '' && index + 1 < lines.length && BLOCKQUOTE_RE.test(lines[index + 1])) {
      inner.push('')
      index += 1
      continue
    }
    break
  }
  return { block: { type: 'blockquote', blocks: parseBlocks(inner) }, next: index }
}

function parseList(lines, start) {
  const first = matchListItem(lines[start])
  const baseIndent = first.indent
  const ordered = first.ordered
  const items = []
  let loose = false
  let index = start

  while (index < lines.length) {
    const item = matchListItem(lines[index])
    if (item === null || item.indent !== baseIndent || item.ordered !== ordered) break
    const contentIndent = item.indent + item.marker.length + item.spacing
    const itemLines = [item.rest]
    index += 1

    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '') {
        // 空行：看下一个非空行的缩进/标记，决定是“项内的松散段落”还是“列表结束”。
        let lookahead = index + 1
        while (lookahead < lines.length && lines[lookahead].trim() === '') lookahead += 1
        if (lookahead >= lines.length) {
          index = lookahead
          break
        }
        const nextItem = matchListItem(lines[lookahead])
        if (nextItem !== null && nextItem.indent === baseIndent) {
          index = lookahead
          break
        }
        if (indentOf(lines[lookahead]) < contentIndent) {
          index = lookahead
          break
        }
        itemLines.push('')
        loose = true
        index += 1
        continue
      }
      const nextItem = matchListItem(line)
      if (nextItem !== null && nextItem.indent === baseIndent) break
      if (indentOf(line) >= contentIndent) {
        itemLines.push(stripIndent(line, contentIndent))
        index += 1
        continue
      }
      // 比标记还靠左的行：只有明确的块起始才交给列表外，否则按懒惰续行并入。
      if (startsBlock(lines, index)) break
      itemLines.push(line.trim())
      index += 1
    }

    while (itemLines.length > 0 && itemLines[itemLines.length - 1] === '') itemLines.pop()

    let task = null
    if (itemLines.length > 0) {
      const marker = /^\[([ xX])\][ \t]+/.exec(itemLines[0])
      if (marker !== null) {
        task = marker[1].toLowerCase() === 'x'
        itemLines[0] = itemLines[0].slice(marker[0].length)
      }
    }

    items.push({ task, blocks: parseBlocks(itemLines) })
  }

  return {
    block: {
      type: 'list',
      ordered,
      start: ordered ? first.number : 1,
      tight: !loose,
      items,
    },
    next: index,
  }
}

function parseTable(lines, start) {
  const header = splitTableRow(lines[start]).map((cell) => parseInline(cell.trim()))
  const align = splitTableRow(lines[start + 1]).map((cell) => {
    const value = cell.trim()
    const left = value.startsWith(':')
    const right = value.endsWith(':')
    if (left && right) return 'center'
    if (right) return 'right'
    if (left) return 'left'
    return null
  })
  const width = align.length
  const rows = []
  let index = start + 2
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '' || !hasUnescapedPipe(line)) break
    const cells = splitTableRow(line)
    // 列数明显超过表头：更可能是后面的普通段落，不当表格行吞掉。
    if (cells.length > width) break
    const row = []
    for (let column = 0; column < width; column += 1) {
      row.push(parseInline((cells[column] ?? '').trim()))
    }
    rows.push(row)
    index += 1
  }
  return { block: { type: 'table', align, header, rows }, next: index }
}

function parseParagraph(lines, start) {
  const parts = []
  let index = start
  while (index < lines.length) {
    if (lines[index].trim() === '') break
    if (index > start && startsBlock(lines, index)) break
    parts.push(lines[index])
    index += 1
  }
  return { block: { type: 'paragraph', inline: parseInline(parts.join('\n')) }, next: index }
}

function parseBlocks(lines) {
  const blocks = []
  let index = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line.trim() === '') {
      index += 1
      continue
    }
    const fence = FENCE_RE.exec(line)
    if (fence !== null) {
      const parsed = parseFence(lines, index, fence)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }
    const heading = HEADING_RE.exec(line)
    if (heading !== null) {
      blocks.push(parseHeading(heading))
      index += 1
      continue
    }
    if (HR_RE.test(line)) {
      blocks.push({ type: 'hr' })
      index += 1
      continue
    }
    if (BLOCKQUOTE_RE.test(line)) {
      const parsed = parseBlockquote(lines, index)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }
    if (matchListItem(line) !== null) {
      const parsed = parseList(lines, index)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }
    if (tableStarts(lines, index)) {
      const parsed = parseTable(lines, index)
      blocks.push(parsed.block)
      index = parsed.next
      continue
    }
    const parsed = parseParagraph(lines, index)
    blocks.push(parsed.block)
    index = parsed.next
  }
  return blocks
}

/* ────────────────────────────── 行内解析 ────────────────────────────── */

/**
 * 找闭合分隔符，跳过被反斜杠转义的那种。
 * **_粗_** 里第一个未转义的 ** 就是闭合。
 */
function findDelimiter(source, from, delimiter) {
  let index = from
  while (index < source.length) {
    const found = source.indexOf(delimiter, index)
    if (found < 0) return -1
    let backslashes = 0
    for (let cursor = found - 1; cursor >= 0 && source[cursor] === '\\'; cursor -= 1) backslashes += 1
    if (backslashes % 2 === 0) return found
    index = found + delimiter.length
  }
  return -1
}

function findCodeClose(source, from, runLength) {
  let index = from
  while (index < source.length) {
    if (source[index] !== BACKTICK) {
      index += 1
      continue
    }
    let run = 0
    while (source[index + run] === BACKTICK) run += 1
    if (run === runLength) return index
    index += run
  }
  return -1
}

/**
 * 解析 [text](url "title")。返回 { text, url, title, end } 或 null。
 * 支持文本里的嵌套方括号、URL 里的括号，以及 <…> 包裹的 URL。
 */
function matchLink(source, start) {
  if (source[start] !== '[') return null
  let depth = 0
  let textEnd = -1
  for (let index = start; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') {
      index += 1
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) {
        textEnd = index
        break
      }
    }
  }
  if (textEnd < 0) return null
  if (source[textEnd + 1] !== '(') return null

  let parentheses = 0
  let index = textEnd + 2
  let content = ''
  for (; index < source.length; index += 1) {
    const char = source[index]
    if (char === '\\') {
      content += char + (source[index + 1] ?? '')
      index += 1
      continue
    }
    if (char === '(') {
      parentheses += 1
      content += char
      continue
    }
    if (char === ')') {
      if (parentheses === 0) break
      parentheses -= 1
      content += char
      continue
    }
    content += char
  }
  if (index >= source.length) return null

  const inner = content.trim()
  if (inner === '') return null
  let url = inner
  let rest = ''
  if (inner.startsWith('<')) {
    const close = inner.indexOf('>')
    if (close < 0) return null
    url = inner.slice(1, close)
    rest = inner.slice(close + 1).trim()
  } else {
    const whitespace = inner.search(/[ \t]/)
    if (whitespace >= 0) {
      url = inner.slice(0, whitespace)
      rest = inner.slice(whitespace).trim()
    }
  }
  let title = ''
  if (rest !== '') {
    const quoted = /^"([^"]*)"$/.exec(rest) ?? /^'([^']*)'$/.exec(rest) ?? /^\(([^)]*)\)$/.exec(rest)
    if (quoted === null) return null
    title = quoted[1] ?? ''
  }
  if (url === '') return null
  return { text: source.slice(start + 1, textEnd), url, title, end: index + 1 }
}

/**
 * 链接协议白名单。
 *
 * 校验前把控制字符和空白全部去掉：java\nscript:、java\tscript: 这类
 * 绕过写法在浏览器解析 href 时仍可能被归一化，所以这里按“去掉控制字符后的
 * 小写前缀”判断，只放行 http/https/mailto。
 */
export function isSafeHref(href) {
  if (typeof href !== 'string') return false
  const normalized = href.replace(/[\u0000-\u0020\u007f-\u009f]/g, '').toLowerCase()
  if (normalized.startsWith('http://')) return normalized.length > 'http://'.length
  if (normalized.startsWith('https://')) return normalized.length > 'https://'.length
  if (normalized.startsWith('mailto:')) return normalized.length > 'mailto:'.length
  return false
}

function sanitizeHref(href) {
  return isSafeHref(href) ? href.trim() : null
}

/** 裸 URL 末尾的标点/未配对括号归正文，不并进 href。 */
function trimBareUrl(raw) {
  let url = raw
  for (;;) {
    const last = url.at(-1)
    if (last === undefined) return null
    if ('.,;:!?。，、；：！？'.includes(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')' && countChar(url, '(') < countChar(url, ')')) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ']' && countChar(url, '[') < countChar(url, ']')) {
      url = url.slice(0, -1)
      continue
    }
    if (last === '}' && countChar(url, '{') < countChar(url, '}')) {
      url = url.slice(0, -1)
      continue
    }
    break
  }
  const host = url.replace(/^https?:\/\//i, '')
  return host === '' ? null : url
}

function matchBareUrl(source, index) {
  if (!/^https?:\/\//i.test(source.slice(index, index + 8))) return null
  const previous = source[index - 1]
  if (previous !== undefined && (isWordChar(previous) || previous === '/' || previous === ':')) return null
  const match = /^https?:\/\/[^\s<>"'。，、；：！？（）【】《》「」『』\u3000]+/i.exec(source.slice(index))
  if (match === null) return null
  const url = trimBareUrl(match[0])
  if (url === null) return null
  return { url, end: index + url.length }
}

/** 合并相邻文本节点，避免 AST 里一堆碎片。 */
function mergeTextNodes(nodes) {
  const merged = []
  for (const node of nodes) {
    if (node.type === 'text' && node.text === '') continue
    const previous = merged[merged.length - 1]
    if (node.type === 'text' && previous?.type === 'text') {
      previous.text += node.text
    } else {
      merged.push({ ...node })
    }
  }
  return merged
}

/** 行内语法 → AST。导出的 parseInline 便于单测直接断言。 */
export function parseInline(source) {
  const nodes = []
  let text = ''
  let index = 0
  const flush = () => {
    if (text !== '') {
      nodes.push({ type: 'text', text })
      text = ''
    }
  }

  while (index < source.length) {
    const char = source[index]

    if (char === '\\' && index + 1 < source.length && ESCAPABLE.has(source[index + 1])) {
      text += source[index + 1]
      index += 2
      continue
    }

    if (char === '\n') {
      text = text.replace(/[ \t]+$/, '')
      flush()
      nodes.push({ type: 'br' })
      index += 1
      continue
    }

    if (char === BACKTICK) {
      let run = 1
      while (source[index + run] === BACKTICK) run += 1
      const close = findCodeClose(source, index + run, run)
      if (close >= 0) {
        flush()
        let value = source.slice(index + run, close).replace(/\n/g, ' ')
        if (
          value.length >= 2 &&
          value.startsWith(' ') &&
          value.endsWith(' ') &&
          value.trim() !== ''
        ) {
          value = value.slice(1, -1)
        }
        nodes.push({ type: 'code', text: value })
        index = close + run
        continue
      }
      text += BACKTICK.repeat(run)
      index += run
      continue
    }

    if (char === '!' && source[index + 1] === '[') {
      // 图片不渲染：整段按字面文本保留，避免加载外部资源。
      const image = matchLink(source, index + 1)
      if (image !== null) {
        flush()
        nodes.push({ type: 'text', text: source.slice(index, image.end) })
        index = image.end
        continue
      }
    }

    if (char === '[') {
      const link = matchLink(source, index)
      if (link !== null) {
        flush()
        const href = sanitizeHref(link.url)
        if (href === null) {
          // 不安全的协议：退化为字面文本，绝不生成 <a>。
          nodes.push({ type: 'text', text: source.slice(index, link.end) })
        } else {
          nodes.push({
            type: 'link',
            href,
            title: link.title,
            children: parseInline(link.text),
          })
        }
        index = link.end
        continue
      }
    }

    if (char === '<') {
      const autolink = /^<(https?:\/\/[^\s<>]+|mailto:[^\s<>]+)>/i.exec(source.slice(index))
      if (autolink !== null) {
        const href = sanitizeHref(autolink[1])
        if (href !== null) {
          flush()
          nodes.push({ type: 'link', href, title: '', children: [{ type: 'text', text: autolink[1] }] })
          index += autolink[0].length
          continue
        }
      }
      text += char
      index += 1
      continue
    }

    if ((char === '*' || char === '_') && source[index + 1] === char) {
      const delimiter = char + char
      const intraword = char === '_' && isWordChar(source[index - 1]) && isWordChar(source[index + 2])
      if (!intraword) {
        const close = findDelimiter(source, index + 2, delimiter)
        if (close > index + 2) {
          flush()
          nodes.push({ type: 'strong', children: parseInline(source.slice(index + 2, close)) })
          index = close + 2
          continue
        }
      }
    }

    if (char === '~' && source[index + 1] === '~') {
      const close = findDelimiter(source, index + 2, '~~')
      if (close > index + 2) {
        flush()
        nodes.push({ type: 'del', children: parseInline(source.slice(index + 2, close)) })
        index = close + 2
        continue
      }
    }

    if (char === '*' || char === '_') {
      const intraword = char === '_' && isWordChar(source[index - 1]) && isWordChar(source[index + 1])
      if (!intraword) {
        const close = findDelimiter(source, index + 1, char)
        if (close > index + 1) {
          flush()
          nodes.push({ type: 'em', children: parseInline(source.slice(index + 1, close)) })
          index = close + 1
          continue
        }
      }
    }

    if (char === 'h' || char === 'H') {
      const bare = matchBareUrl(source, index)
      if (bare !== null) {
        const href = sanitizeHref(bare.url)
        if (href !== null) {
          flush()
          nodes.push({ type: 'link', href, title: '', children: [{ type: 'text', text: bare.url }] })
          index = bare.end
          continue
        }
      }
    }

    text += char
    index += 1
  }

  flush()
  return mergeTextNodes(nodes)
}

/* ────────────────────────────── 公开解析入口 ────────────────────────────── */

/**
 * Markdown 源码 → 块级 AST。
 *
 * @param {string} source
 * @returns {Array<object>}
 */
export function parseMarkdown(source) {
  const text = typeof source === 'string' ? source : source === null || source === undefined ? '' : String(source)
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  return parseBlocks(lines)
}

/* ────────────────────────────── DOM 渲染 ────────────────────────────── */

const createElement = (doc, tag, className) => {
  const node = doc.createElement(tag)
  if (className) node.className = className
  return node
}

function renderInline(nodes, parent, doc) {
  for (const node of nodes) {
    switch (node.type) {
      case 'text':
        parent.append(doc.createTextNode(node.text))
        break
      case 'br':
        parent.append(doc.createElement('br'))
        break
      case 'code': {
        const code = createElement(doc, 'code', 'bio-ai-md-inline-code')
        code.textContent = node.text
        parent.append(code)
        break
      }
      case 'strong': {
        const strong = createElement(doc, 'strong', 'bio-ai-md-strong')
        renderInline(node.children, strong, doc)
        parent.append(strong)
        break
      }
      case 'em': {
        const em = createElement(doc, 'em', 'bio-ai-md-em')
        renderInline(node.children, em, doc)
        parent.append(em)
        break
      }
      case 'del': {
        const del = createElement(doc, 'del', 'bio-ai-md-del')
        renderInline(node.children, del, doc)
        parent.append(del)
        break
      }
      case 'link': {
        const anchor = createElement(doc, 'a', 'bio-ai-md-link')
        anchor.setAttribute('href', node.href)
        anchor.setAttribute('target', '_blank')
        anchor.setAttribute('rel', 'noopener noreferrer nofollow')
        if (typeof node.title === 'string' && node.title !== '') anchor.setAttribute('title', node.title)
        renderInline(node.children, anchor, doc)
        parent.append(anchor)
        break
      }
      default:
        break
    }
  }
}

/**
 * 复制按钮。默认走 navigator.clipboard；测试/宿主可通过 options.copyText
 * 注入（返回 true/false/Promise）。
 */
function defaultCopyText(text) {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  if (clipboard === undefined || clipboard === null || typeof clipboard.writeText !== 'function') {
    return Promise.resolve(false)
  }
  return Promise.resolve(clipboard.writeText(text)).then(() => true, () => false)
}

function renderCodeBlock(block, doc, options) {
  const wrapper = createElement(doc, 'div', 'bio-ai-md-code')
  const head = createElement(doc, 'div', 'bio-ai-md-code-head')
  const language = String(block.lang ?? '').trim()
  if (language !== '') {
    const label = createElement(doc, 'span', 'bio-ai-md-code-lang')
    label.textContent = /^[A-Za-z0-9_+#.-]{1,24}$/.test(language) ? language : 'code'
    label.title = language.slice(0, 80)
    head.append(label)
  }

  const button = createElement(doc, 'button', 'bio-ai-md-copy')
  button.type = 'button'
  button.textContent = t('ai.markdown.copy')
  button.title = t('ai.markdown.copy-code')
  button.setAttribute('aria-label', t('ai.markdown.copy-code'))
  button.addEventListener('click', () => {
    const copy = typeof options.copyText === 'function' ? options.copyText : defaultCopyText
    let result
    try {
      result = copy(block.text)
    } catch {
      result = false
    }
    Promise.resolve(result).then((ok) => {
      if (ok === false) {
        button.textContent = t('ai.markdown.copy-failed')
        button.title = t('ai.markdown.copy-failed-hint')
        return
      }
      button.textContent = t('ai.markdown.copied')
      button.title = t('ai.markdown.copied-hint')
      const delay = options.copyFeedbackMs === undefined ? 1200 : options.copyFeedbackMs
      if (delay > 0 && typeof setTimeout === 'function') {
        const timer = setTimeout(() => {
          button.textContent = t('ai.markdown.copy')
          button.title = t('ai.markdown.copy-code')
        }, delay)
        if (typeof timer?.unref === 'function') timer.unref()
      }
    }).catch(() => {
      button.textContent = t('ai.markdown.copy-failed')
    })
  })
  head.append(button)
  wrapper.append(head)

  const pre = createElement(doc, 'pre', 'bio-ai-md-pre')
  const code = doc.createElement('code')
  code.textContent = block.text
  pre.append(code)
  wrapper.append(pre)
  return wrapper
}

function renderBlockquote(block, parent, doc, options) {
  const quote = createElement(doc, 'blockquote', 'bio-ai-md-quote')
  renderBlocks(block.blocks, quote, doc, options)
  parent.append(quote)
}

function renderItemContent(blocks, parent, doc, options, tight) {
  let remaining = blocks
  if (tight && blocks.length > 0 && blocks[0].type === 'paragraph') {
    renderInline(blocks[0].inline, parent, doc)
    remaining = blocks.slice(1)
  }
  renderBlocks(remaining, parent, doc, options)
}

function renderList(block, parent, doc, options) {
  const list = createElement(doc, block.ordered ? 'ol' : 'ul', 'bio-ai-md-list')
  if (!block.tight) list.className = 'bio-ai-md-list is-loose'
  if (block.ordered && Number.isInteger(block.start) && block.start !== 1) {
    list.setAttribute('start', String(block.start))
  }
  for (const item of block.items) {
    const li = createElement(doc, 'li', 'bio-ai-md-item')
    if (item.task !== null) {
      li.className = 'bio-ai-md-item is-task'
      const checkbox = doc.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.checked = item.task === true
      checkbox.disabled = true
      checkbox.className = 'bio-ai-md-task'
      checkbox.setAttribute(
        'aria-label',
        item.task === true ? t('ai.markdown.task-done') : t('ai.markdown.task-todo'),
      )
      li.append(checkbox)
      const body = createElement(doc, 'span', 'bio-ai-md-task-body')
      renderItemContent(item.blocks, body, doc, options, block.tight)
      li.append(body)
    } else {
      renderItemContent(item.blocks, li, doc, options, block.tight)
    }
    list.append(li)
  }
  parent.append(list)
}

function renderTable(block, parent, doc) {
  const wrapper = createElement(doc, 'div', 'bio-ai-md-table-wrap')
  const table = createElement(doc, 'table', 'bio-ai-md-table')
  const thead = doc.createElement('thead')
  const headRow = doc.createElement('tr')
  for (let column = 0; column < block.header.length; column += 1) {
    const th = createElement(doc, 'th', 'bio-ai-md-th')
    const align = block.align[column]
    if (align !== null && align !== undefined) th.className = `bio-ai-md-th is-${align}`
    renderInline(block.header[column], th, doc)
    headRow.append(th)
  }
  thead.append(headRow)
  table.append(thead)

  if (block.rows.length > 0) {
    const tbody = doc.createElement('tbody')
    for (const row of block.rows) {
      const tr = doc.createElement('tr')
      for (let column = 0; column < block.align.length; column += 1) {
        const td = createElement(doc, 'td', 'bio-ai-md-td')
        const align = block.align[column]
        if (align !== null && align !== undefined) td.className = `bio-ai-md-td is-${align}`
        renderInline(row[column] ?? [], td, doc)
        tr.append(td)
      }
      tbody.append(tr)
    }
    table.append(tbody)
  }

  wrapper.append(table)
  parent.append(wrapper)
}

function renderBlocks(blocks, parent, doc, options) {
  for (const block of blocks) {
    switch (block.type) {
      case 'heading': {
        const heading = createElement(doc, `h${block.level}`, 'bio-ai-md-heading')
        renderInline(block.inline, heading, doc)
        parent.append(heading)
        break
      }
      case 'paragraph': {
        const paragraph = createElement(doc, 'p', 'bio-ai-md-p')
        renderInline(block.inline, paragraph, doc)
        parent.append(paragraph)
        break
      }
      case 'code':
        parent.append(renderCodeBlock(block, doc, options))
        break
      case 'blockquote':
        renderBlockquote(block, parent, doc, options)
        break
      case 'list':
        renderList(block, parent, doc, options)
        break
      case 'table':
        renderTable(block, parent, doc)
        break
      case 'hr':
        parent.append(createElement(doc, 'hr', 'bio-ai-md-hr'))
        break
      default:
        break
    }
  }
}

/**
 * 渲染成独立容器（不挂到文档里）。
 *
 * @param {string} source Markdown 源码
 * @param {Document} doc 目标文档（浏览器 document 或测试替身）
 * @param {{ copyText?: (text: string) => boolean|Promise<boolean>, copyFeedbackMs?: number }} [options]
 * @returns {HTMLElement} .bio-ai-md 容器
 */
export function renderMarkdown(source, doc, options = {}) {
  if (doc === null || doc === undefined || typeof doc.createElement !== 'function') {
    throw new TypeError('renderMarkdown 需要一个 document（或同形的 DOM 实现）')
  }
  const container = createElement(doc, 'div', 'bio-ai-md')
  renderBlocks(parseMarkdown(source), container, doc, options)
  return container
}

/**
 * 原地替换容器内容为 Markdown 渲染结果。
 *
 * 面板用它把流式期间还是纯文本的气泡在轮末重画成富文本。
 *
 * @returns {HTMLElement} 传入的 container（便于链式断言）
 */
export function renderMarkdownInto(container, source, doc, options = {}) {
  container.replaceChildren()
  container.append(renderMarkdown(source, doc, options))
  return container
}
