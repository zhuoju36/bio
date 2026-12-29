/**
 * 整页 SVG → PNG（浏览器 canvas）。
 *
 * `svgToPngBlob()` 把**整页** SVG（含图框、统计表、标题栏、备注）按所选图纸的
 * 实际尺寸和 DPI 画到 canvas，再输出 PNG Blob。像素尺寸按页面毫米尺寸换算；
 * 默认 A3 竖版 200 dpi ≈ 2339 × 3307，300 dpi ≈ 3508 × 4961。
 *
 * 依赖浏览器 DOM / Image / canvas；Node 单测通过注入替身验证尺寸计算与调用
 * 顺序，真实浏览器由对话稿 + Playwright 验证。
 */

import { A3_PAGE, DEFAULT_PNG_DPI } from './composition.js'

/** 合法 PNG DPI（与对话框 150/200/300 三档一致；越界回退默认）。 */
export function normalizeDpi(value) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return DEFAULT_PNG_DPI
  return Math.min(600, Math.max(50, number))
}

/** 指定页面在给定 DPI 下的像素尺寸（缺省 A3；四舍五入）。 */
export function pngPixelSize(dpi, page = A3_PAGE) {
  const resolution = normalizeDpi(dpi)
  const widthMm = Number(page?.widthMm) > 0 ? Number(page.widthMm) : A3_PAGE.widthMm
  const heightMm = Number(page?.heightMm) > 0 ? Number(page.heightMm) : A3_PAGE.heightMm
  return {
    dpi: resolution,
    width: Math.max(1, Math.round((widthMm / 25.4) * resolution)),
    height: Math.max(1, Math.round((heightMm / 25.4) * resolution)),
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 把整页 SVG 渲染成 PNG Blob。
 *
 * @param {string} svg 完整 SVG 字符串
 * @param {{ dpi?: number, documentRef?: object | null, ImageCtor?: Function | null,
 *   BlobCtor?: Function | null, urlApi?: object | null, page?: {widthMm:number,heightMm:number} }} [options]
 * @returns {Promise<Blob>}
 */
export async function svgToPngBlob(svg, options = {}) {
  if (typeof svg !== 'string' || svg.trim() === '') {
    throw new Error('没有可渲染的 SVG 内容。')
  }
  const settings = options !== null && typeof options === 'object' ? options : {}
  const documentRef =
    settings.documentRef === undefined ? globalThis.document : settings.documentRef
  const ImageCtor = settings.ImageCtor === undefined ? globalThis.Image : settings.ImageCtor
  const BlobCtor = settings.BlobCtor === undefined ? globalThis.Blob : settings.BlobCtor
  const urlApi = settings.urlApi === undefined ? globalThis.URL : settings.urlApi
  const { dpi, width, height } = pngPixelSize(settings.dpi, settings.page)

  if (
    documentRef === null ||
    typeof documentRef !== 'object' ||
    typeof documentRef.createElement !== 'function'
  ) {
    throw new Error('当前宿主没有 DOM，无法用 canvas 生成 PNG。')
  }
  if (typeof ImageCtor !== 'function') {
    throw new Error('当前宿主没有 Image，无法把 SVG 画到 canvas。')
  }
  if (typeof BlobCtor !== 'function') {
    throw new Error('当前宿主没有 Blob，无法生成 PNG 文件。')
  }

  const canvas = documentRef.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (context === null || typeof context !== 'object') {
    throw new Error('当前宿主没有 canvas 2D 上下文，无法生成 PNG。')
  }

  let objectUrl = null
  let image = null
  try {
    const svgBlob = new BlobCtor([svg], { type: 'image/svg+xml;charset=utf-8' })
    if (
      urlApi !== null &&
      (typeof urlApi === 'object' || typeof urlApi === 'function') &&
      typeof urlApi.createObjectURL === 'function'
    ) {
      objectUrl = urlApi.createObjectURL(svgBlob)
    }
    const source =
      objectUrl === null
        ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
        : objectUrl

    image = new ImageCtor()
    await new Promise((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () =>
        reject(new Error('浏览器无法解码结构体系构成图 SVG（可能缺少字体或 SVG 过大）。'))
      image.src = source
    })

    context.fillStyle = 'white'
    context.fillRect(0, 0, width, height)
    context.drawImage(image, 0, 0, width, height)

    if (typeof canvas.toBlob !== 'function') {
      throw new Error('当前宿主 canvas 不支持 toBlob，无法生成 PNG。')
    }
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((result) => {
        if (result === null || result === undefined) {
          reject(new Error('canvas 没有生成 PNG 数据。'))
        } else {
          resolve(result)
        }
      }, 'image/png')
    })
    return blob
  } catch (error) {
    throw error instanceof Error ? error : new Error(messageOf(error))
  } finally {
    if (image !== null) {
      try {
        image.onload = null
        image.onerror = null
      } catch {
        // 清理失败不影响已生成/已报错的结果。
      }
    }
    if (objectUrl !== null) {
      try {
        urlApi.revokeObjectURL?.(objectUrl)
      } catch {
        // 只泄漏一个 blob URL。
      }
    }
  }
}

/** 供对话框状态行/测试读取的 PNG 尺寸摘要。 */
export function pngSizeLabel(dpi) {
  const { width, height, dpi: resolution } = pngPixelSize(dpi)
  return `${resolution} dpi · ${width} × ${height} px`
}
