/**
 * 内联 SVG 图标净化（P324）。
 *
 * 功能区的 command.icon 是宿主/插件给的 HTML 字符串，原来直接
 * icon.innerHTML = command.icon：插件来源不可全信，一个 <script>、
 * onload= 或 <foreignObject> 就能在宿主页面执行脚本（P324 审计 A6）。
 *
 * 这里采用**失败即关闭**的白名单重建：
 *
 *  1. 只允许有限的 SVG 元素（svg/path/g/circle/...），出现未知标签直接
 *     返回空串；
 *  2. 属性白名单（几何/描边/填充/无障碍），on*、href、style 一律不
 *     输出；
 *  3. 值里出现 javascript: / data: / vbscript: 或非 url(#id) 的
 *     url(...) 直接拒绝整个图标；
 *  4. 标签必须正确嵌套闭合；根元素必须是 <svg>。
 *
 * 净化结果是"重新拼出来的字符串"而不是对输入的修剪——即使解析器被异常
 * 输入绕过，输出里也只可能出现白名单元素与属性。
 */

/** 允许的 SVG 元素（全部小写）。 */
const ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'title',
  'desc',
])

/** 允许的属性（全部小写）。 */
const ALLOWED_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'x',
  'y',
  'x1',
  'x2',
  'y1',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-dashoffset',
  'opacity',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'clip-path',
  'mask',
  'id',
  'class',
  'role',
  'aria-hidden',
  'focusable',
  'preserveaspectratio',
])

/** 值里不允许出现的协议/构造（url(#id) 另行放行）。 */
const UNSAFE_VALUE = /(?:javascript|data|vbscript)\s*:/i
const URL_VALUE = /url\(\s*#([A-Za-z0-9_:-]+)\s*\)/gi
const BARE_URL = /url\s*\(/i

function sanitizeAttributeValue(name: string, value: string): string | null {
  if (value.length > 4096) return null
  // 控制字符（含换行）在属性里没有合法用途，反而能被用来拆 payload。
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F]/.test(value)) return null
  if (/[<>"'\u0060]/.test(value)) return null
  if (UNSAFE_VALUE.test(value)) return null
  if (BARE_URL.test(value)) {
    // 只允许 `url(#local-id)`：引用同文档的渐变/裁剪，不加载外部资源。
    const stripped = value.replace(URL_VALUE, '')
    if (/url\s*\(/i.test(stripped)) return null
  }
  if (name === 'id' && !/^[A-Za-z0-9_:-]{1,128}$/.test(value)) return null
  if (name === 'class' && !/^[A-Za-z0-9 _:-]{0,256}$/.test(value)) return null
  return value
}

/**
 * 净化一段内联 SVG。
 *
 * @returns 可安全赋给 innerHTML 的字符串；非法输入返回 ''（调用方应
 *   退化为首字/占位，而不是把原文写进 DOM）。
 */
export function sanitizeSvgIcon(markup: string | null | undefined): string {
  if (typeof markup !== 'string') return ''
  const source = markup.trim()
  if (source === '') return ''
  if (source.length > 20_000) return ''

  const tagPattern = /<\/?([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^<>]*?)?)\s*(\/?)>/g
  const stack: string[] = []
  let result = ''
  let lastIndex = 0
  let sawRoot = false
  let match: RegExpExecArray | null = tagPattern.exec(source)
  while (match !== null) {
    const raw = match[0]
    const name = (match[1] ?? '').toLowerCase()
    const body = match[2] ?? ''
    const selfClosing = match[3] === '/'
    const closing = raw.startsWith('</')
    if (!ALLOWED_TAGS.has(name)) return ''
    // 标签之间的内容只允许空白：图标不该夹文本/注释/其他标记。
    if (source.slice(lastIndex, match.index).trim() !== '') return ''
    lastIndex = tagPattern.lastIndex

    if (closing) {
      const expected = stack.pop()
      if (expected !== name) return ''
      result += `</${name}>`
      match = tagPattern.exec(source)
      continue
    }

    if (stack.length === 0) {
      if (name !== 'svg' || sawRoot) return ''
      sawRoot = true
    }
    let rebuilt = `<${name}`
    let consumed = 0
    const attrPattern = /([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    let attr: RegExpExecArray | null = attrPattern.exec(body)
    while (attr !== null) {
      consumed += attr[0].length
      const attrName = (attr[1] ?? '').toLowerCase()
      const attrValue = attr[2] ?? attr[3] ?? ''
      if (!ALLOWED_ATTRS.has(attrName)) return ''
      const clean = sanitizeAttributeValue(attrName, attrValue)
      if (clean === null) return ''
      rebuilt += ` ${attrName}="${clean}"`
      attr = attrPattern.exec(body)
    }
    // 属性区只允许被匹配掉的属性 + 空白；未加引号/杂项一律拒绝。
    const leftover = body.replace(
      /([a-zA-Z_:][a-zA-Z0-9_:.-]*)\s*=\s*(?:"[^"]*"|'[^']*')/g,
      '',
    )
    if (leftover.trim() !== '') return ''
    void consumed
    rebuilt += selfClosing ? ' />' : '>'
    if (!selfClosing) stack.push(name)
    result += rebuilt
    match = tagPattern.exec(source)
  }
  if (!sawRoot) return ''
  if (source.slice(lastIndex).trim() !== '') return ''
  if (stack.length !== 0) return ''
  return result
}

/**
 * 把图标写进功能区槽位；非法图标退化为首字文本。
 *
 * icon.innerHTML 只接收净化后的字符串（不是原输入）。
 */
export function applySvgIcon(
  icon: HTMLElement,
  markup: string | null | undefined,
  fallbackText: string,
): boolean {
  const clean = sanitizeSvgIcon(markup)
  if (clean === '') {
    icon.textContent = fallbackText
    icon.classList.remove('bio-shell-ribbon-icon-svg')
    icon.classList.add('bio-shell-ribbon-icon-text')
    icon.setAttribute('aria-hidden', 'true')
    return false
  }
  icon.innerHTML = clean
  icon.classList.remove('bio-shell-ribbon-icon-text')
  icon.classList.add('bio-shell-ribbon-icon-svg')
  icon.removeAttribute('aria-hidden')
  return true
}
