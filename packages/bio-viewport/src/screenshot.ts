/**
 * 三维视口截图：把视口根节点里的 **WebGL 画布 + DOM 叠加层** 合成一张 PNG。
 *
 * 为什么不能只 `canvas.toBlob()`：
 *  - 视口里的结果色标、坐标读数、加载提示、选择框等是 DOM 叠加层，不在
 *    WebGL 画布里；只截画布会丢掉图例，截图不能表达结果颜色；
 *  - 视口画布是 WebGL，默认 `preserveDrawingBuffer: false`，异步 `toBlob`
 *    时缓冲可能已被清空。启用截图的视口须在创建 renderer 时显式打开
 *    `preserveDrawingBuffer`（结构 / CAD3D / BIM 已按此配置）。
 *
 * 做法：
 *  1. 把当前画布像素读成 data URL，克隆视口根节点，将克隆里的 canvas
 *     原位替换为等尺寸 `<img>`；
 *  2. 把页面样式表与克隆的 XHTML 一起塞进 SVG `foreignObject`，用 data URL
 *     载入 SVG 后栅格化（blob URL 在 Chromium 里会污染 canvas，data URL 不会）；
 *  3. 栅格化失败时退回「仅 WebGL 画布」，保证截图功能仍有可用降级，并返回
 *     `includedOverlays: false` 让调用方可以告知用户。
 *
 * 这是浏览器侧的呈现工具，不依赖 DOM 时（Node）仍可 import；只有真正调用
 * 捕获函数才需要 DOM。不写项目文档、不改变视口状态。
 */

/** 一次截图的结果。 */
export interface ViewportScreenshot {
  /** PNG 数据，调用方可继续上传/保存。 */
  readonly blob: Blob
  /** 建议文件名（已含时间戳与扩展名）。 */
  readonly filename: string
  /** 输出 PNG 的像素宽。 */
  readonly width: number
  /** 输出 PNG 的像素高。 */
  readonly height: number
  /**
   * DOM 叠加层是否成功进入截图。
   *
   * `false` 表示走了「仅 WebGL 画布」降级路径（例如浏览器不支持 SVG
   * foreignObject，或页面资源污染了栅格化 canvas）；此时图例/提示等不在图里。
   */
  readonly includedOverlays: boolean
}

/** 截图选项。 */
export interface ViewportScreenshotOptions {
  /**
   * 文件名前缀（例如 `struct`），最终形如
   * `BiO-struct-20261224-080509.png`。省略时为 `BiO-20261224-080509.png`。
   */
  readonly filenamePrefix?: string
  /**
   * 输出像素倍率；缺省取 `min(devicePixelRatio, 2)`。
   *
   * 视口宿主自身也以 `min(dpr, 2)` 渲染；超大画布会自动降倍率，避免一次
   * 生成过万像素的图片。
   */
  readonly scale?: number
  /** 固定时间（测试/验收用）；缺省为当前本地时间。 */
  readonly now?: Date
}

const SVG_NS = 'http://www.w3.org/2000/svg'
const XHTML_NS = 'http://www.w3.org/1999/xhtml'

/** 单边最大输出像素；超过时自动降低倍率。 */
const MAX_OUTPUT_DIMENSION = 8192

/** 文件名前缀清洗：保留 Unicode 字母/数字与 `._-`，其余转 `-`。 */
export function sanitizeScreenshotPrefix(value: string): string {
  const normalized = String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
  return normalized.slice(0, 64)
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** 生成截图文件名；时间戳使用本地时间。 */
export function viewportScreenshotFilename(
  prefix: string,
  date: Date = new Date(),
): string {
  const stem = sanitizeScreenshotPrefix(prefix)
  const stamp =
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  return `BiO-${stem === '' ? '' : `${stem}-`}${stamp}.png`
}

/** 浏览器窗口；Node 测试只调用上面的纯函数。 */
function windowOf(doc: Document): Window {
  const view = doc.defaultView
  if (view === null) throw new Error('当前环境没有浏览器窗口，无法生成截图。')
  return view
}

function collectCssText(doc: Document): string {
  const parts: string[] = []
  for (const sheet of Array.from(doc.styleSheets)) {
    if (sheet.disabled === true) continue
    let rules: CSSRuleList | null = null
    try {
      rules = sheet.cssRules
    } catch {
      // 跨域样式表不可读；视口样式都来自同源注入，跳过即可。
      continue
    }
    if (rules === null) continue
    for (const rule of Array.from(rules)) {
      const text = rule.cssText
      // 远端字体/背景图既可能加载失败，也可能污染 SVG 栅格化后的 canvas。
      // 视口叠加层不依赖外链资源；需要时可在后续扩展 data: URL 白名单。
      if (
        text.includes('url(') ||
        text.startsWith('@font-face') ||
        text.startsWith('@import')
      ) {
        continue
      }
      parts.push(text)
    }
  }
  return parts.join('\n')
}

function isCanvasZero(canvas: HTMLCanvasElement): boolean {
  return canvas.width === 0 || canvas.height === 0
}

function readCanvasPixels(canvas: HTMLCanvasElement): string | null {
  if (isCanvasZero(canvas)) return null
  try {
    return canvas.toDataURL('image/png')
  } catch {
    return null
  }
}

/** 把克隆节点的 canvas 原位替换为等尺寸 img（保留位置/层级/可见性）。 */
function replaceCloneCanvases(
  source: Element,
  clone: Element,
  window: Window,
  document: Document,
  pixels: readonly (string | null)[],
): boolean {
  const sources = Array.from(source.querySelectorAll('canvas'))
  const clones = Array.from(clone.querySelectorAll('canvas'))
  if (sources.length !== clones.length) return false
  let replaced = 0
  for (let index = 0; index < clones.length; index += 1) {
    const sourceCanvas = sources[index]
    const cloneCanvas = clones[index]
    if (sourceCanvas === undefined || cloneCanvas === undefined) return false
    const data = pixels[index] ?? null
    if (data === null) {
      // 零尺寸或无法读取像素的画布：截图中不保留空画布。
      cloneCanvas.remove()
      continue
    }
    const computed = window.getComputedStyle(sourceCanvas)
    const img = document.createElement('img')
    img.alt = ''
    img.src = data
    if (typeof sourceCanvas.className === 'string') img.className = sourceCanvas.className
    const style = [
      sourceCanvas.getAttribute('style') ?? '',
      `display:${computed.display}`,
      `position:${computed.position}`,
      `top:${computed.top}`,
      `right:${computed.right}`,
      `bottom:${computed.bottom}`,
      `left:${computed.left}`,
      `width:${computed.width}`,
      `height:${computed.height}`,
      `z-index:${computed.zIndex}`,
      `opacity:${computed.opacity}`,
      'object-fit:fill',
      'pointer-events:none',
    ]
      .filter((part) => part !== '' && part !== ';')
      .join(';')
    img.setAttribute('style', style)
    cloneCanvas.replaceWith(img)
    replaced += 1
  }
  return replaced > 0
}

function blobFromCanvas(canvas: HTMLCanvasElement, window: Window): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob === null) {
          reject(new Error('浏览器未能生成 PNG 数据。'))
          return
        }
        resolve(blob)
      }, 'image/png')
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)))
    }
  })
}

async function fallbackCanvasPng(
  doc: Document,
  window: Window,
  canvases: readonly HTMLCanvasElement[],
): Promise<{ blob: Blob; width: number; height: number } | null> {
  const main = [...canvases]
    .filter((canvas) => !isCanvasZero(canvas))
    .sort((left, right) => right.width * right.height - left.width * left.height)[0]
  if (main === undefined) return null
  return {
    blob: await blobFromCanvas(main, window),
    width: main.width,
    height: main.height,
  }
}

async function rasterizeSvg(
  doc: Document,
  window: Window,
  svgText: string,
  width: number,
  height: number,
): Promise<HTMLCanvasElement> {
  const ImageCtor = (window as Window & typeof globalThis).Image ?? Image
  const image = new ImageCtor()
  const url = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('视口叠加层无法栅格化。'))
      image.src = url
    })
    const out = doc.createElement('canvas')
    out.width = width
    out.height = height
    const context = out.getContext('2d')
    if (context === null) throw new Error('浏览器没有可用的 2D 画布上下文。')
    context.drawImage(image, 0, 0, width, height)
    return out
  } finally {
    image.onload = null
    image.onerror = null
  }
}

/**
 * 捕获当前视口为 PNG。
 *
 * **不下载文件**；需要保存时用 {@link saveViewportScreenshot}。这样测试或
 * 其它调用方（例如上传、剪贴板）可以复用同一份像素。
 */
export async function captureViewportScreenshot(
  root: HTMLElement,
  options: ViewportScreenshotOptions = {},
): Promise<ViewportScreenshot> {
  const doc = root.ownerDocument
  const window = windowOf(doc)
  const rect = root.getBoundingClientRect()
  const cssWidth = Math.max(0, Math.ceil(rect.width))
  const cssHeight = Math.max(0, Math.ceil(rect.height))
  if (cssWidth === 0 || cssHeight === 0) {
    throw new Error('当前三维视图尚未显示（宽高为 0）。')
  }

  const canvases = Array.from(root.querySelectorAll('canvas'))
  if (canvases.length === 0) {
    throw new Error('当前三维视图没有可截图的画布。')
  }

  const dpr = Number(window.devicePixelRatio)
  const defaultScale = Number.isFinite(dpr) && dpr > 0 ? Math.min(Math.max(dpr, 1), 2) : 1
  const requestedScale =
    options.scale !== undefined && Number.isFinite(options.scale) && options.scale > 0
      ? options.scale
      : defaultScale
  const scale = Math.min(
    Math.max(requestedScale, 1),
    MAX_OUTPUT_DIMENSION / Math.max(cssWidth, cssHeight),
  )
  const width = Math.max(1, Math.round(cssWidth * scale))
  const height = Math.max(1, Math.round(cssHeight * scale))
  const filename = viewportScreenshotFilename(options.filenamePrefix ?? '', options.now)
  const pixels = canvases.map(readCanvasPixels)
  let mainError: unknown = null
  try {
    if (pixels.every((pixel) => pixel === null)) {
      throw new Error('当前三维画布没有可读取的像素。')
    }
    const clone = root.cloneNode(true) as HTMLElement
    if (!replaceCloneCanvases(root, clone, window, doc, pixels)) {
      throw new Error('当前三维视图没有可合成的画布。')
    }
    const wrapper = doc.createElementNS(XHTML_NS, 'div')
    wrapper.setAttribute('xmlns', XHTML_NS)
    wrapper.setAttribute('class', 'bio-root')
    const themeHost = root.closest('[data-theme]') ?? doc.documentElement
    const theme = themeHost?.getAttribute('data-theme') ?? 'dark'
    wrapper.setAttribute('data-theme', theme)
    wrapper.style.cssText =
      `width:${cssWidth}px;height:${cssHeight}px;position:relative;overflow:hidden;`
    const style = doc.createElementNS(XHTML_NS, 'style')
    style.textContent = collectCssText(doc)
    wrapper.appendChild(style)
    const holder = doc.createElementNS(XHTML_NS, 'div')
    holder.style.cssText =
      `width:${cssWidth}px;height:${cssHeight}px;position:relative;overflow:hidden;`
    holder.appendChild(clone)
    wrapper.appendChild(holder)
    const svg = doc.createElementNS(SVG_NS, 'svg')
    svg.setAttribute('xmlns', SVG_NS)
    svg.setAttribute('width', String(width))
    svg.setAttribute('height', String(height))
    svg.setAttribute('viewBox', `0 0 ${cssWidth} ${cssHeight}`)
    const foreign = doc.createElementNS(SVG_NS, 'foreignObject')
    foreign.setAttribute('x', '0')
    foreign.setAttribute('y', '0')
    foreign.setAttribute('width', String(cssWidth))
    foreign.setAttribute('height', String(cssHeight))
    foreign.appendChild(wrapper)
    svg.appendChild(foreign)
    const svgText = new XMLSerializer().serializeToString(svg)
    const raster = await rasterizeSvg(doc, window, svgText, width, height)
    try {
      const blob = await blobFromCanvas(raster, window)
      return { blob, filename, width, height, includedOverlays: true }
    } finally {
      raster.width = 0
      raster.height = 0
    }
  } catch (error) {
    mainError = error
    // 降级不能把错误吞掉：若画布也读不出（WebGL 被清空/污染），finally 抛主错误。
  }

  const fallback = await fallbackCanvasPng(doc, window, canvases)
  if (fallback === null) {
    throw mainError instanceof Error
      ? mainError
      : new Error('当前三维视图截图失败。')
  }
  return {
    blob: fallback.blob,
    filename,
    width: fallback.width,
    height: fallback.height,
    includedOverlays: false,
  }
}

function triggerDownload(doc: Document, window: Window, blob: Blob, filename: string): void {
  const url = typeof URL.createObjectURL === 'function'
    ? URL.createObjectURL(blob)
    : null
  if (url === null) throw new Error('当前浏览器不支持文件下载。')
  const link = doc.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  link.style.display = 'none'
  ;(doc.body ?? doc.documentElement).appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    // 给浏览器留出读取 blob 的时间，再回收 URL。
    window.setTimeout(() => {
      try {
        URL.revokeObjectURL(url)
      } catch {
        // 页面销毁或 URL 已回收：忽略。
      }
    }, 1000)
  }
}

/**
 * 捕获当前视口并立即触发浏览器下载。
 *
 * 返回结果里的 `includedOverlays` 若为 false，调用方应告知用户只保存了
 * WebGL 画面（DOM 叠加层栅格化失败）——不要让降级静默发生。
 */
export async function saveViewportScreenshot(
  root: HTMLElement,
  options: ViewportScreenshotOptions = {},
): Promise<ViewportScreenshot> {
  const result = await captureViewportScreenshot(root, options)
  const doc = root.ownerDocument
  triggerDownload(doc, windowOf(doc), result.blob, result.filename)
  return result
}
