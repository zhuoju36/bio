/**
 * sRGB `#RRGGBB`（ArchDocument 的图层/对象颜色）与 glTF 线性 `baseColorFactor`
 * 的互转。
 *
 * glTF 的 `baseColorFactor` 是**线性**空间颜色，文档里的十六进制颜色是 sRGB。
 * 直接抄数值会让导出的颜色在 glTF 查看器里显得偏亮，因此导出做 sRGB→线性、
 * 导入做反向转换。
 */

/** 与 `bio-geo` 校验器一致：只接受 `#RRGGBB`（alpha 由渲染层决定）。 */
const HEX_COLOR_PATTERN = /^#[0-9A-Fa-f]{6}$/

/** `#RRGGBB` → 三个 0–1 的 sRGB 分量；格式不对返回 `undefined`。 */
export function parseHexColor(value: string): readonly [number, number, number] | undefined {
  if (!HEX_COLOR_PATTERN.test(value)) return undefined
  const red = Number.parseInt(value.slice(1, 3), 16)
  const green = Number.parseInt(value.slice(3, 5), 16)
  const blue = Number.parseInt(value.slice(5, 7), 16)
  if (!Number.isFinite(red) || !Number.isFinite(green) || !Number.isFinite(blue)) return undefined
  return [red / 255, green / 255, blue / 255]
}

/** sRGB 分量（0–1）→ 线性分量；glTF baseColorFactor 用。 */
function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
}

/** 线性分量（0–1）→ sRGB 分量；clamp 防止浮点越界后再取整。 */
function linearToSrgb(channel: number): number {
  const clamped = Math.min(1, Math.max(0, channel))
  return clamped <= 0.0031308 ? clamped * 12.92 : 1.055 * clamped ** (1 / 2.4) - 0.055
}

/** 文档十六进制颜色 → glTF `baseColorFactor`（RGBA，线性）；非法颜色返回 `undefined`。 */
export function hexToLinearRgba(value: string): readonly [number, number, number, number] | undefined {
  const srgb = parseHexColor(value)
  if (srgb === undefined) return undefined
  return [srgbToLinear(srgb[0]), srgbToLinear(srgb[1]), srgbToLinear(srgb[2]), 1]
}

/** glTF `baseColorFactor`（RGBA，线性）→ 文档十六进制颜色；非法输入返回 `undefined`。 */
export function linearRgbaToHex(value: unknown): string | undefined {
  if (!Array.isArray(value) || value.length < 3) return undefined
  const channels: number[] = []
  for (let index = 0; index < 3; index += 1) {
    const channel = value[index]
    if (typeof channel !== 'number' || !Number.isFinite(channel)) return undefined
    channels.push(Math.round(linearToSrgb(channel) * 255))
  }
  const hex = channels
    .map((channel) => Math.min(255, Math.max(0, channel)).toString(16).padStart(2, '0'))
    .join('')
  return `#${hex}`
}
