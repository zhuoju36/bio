/**
 * 「框架应力」视图的**纯数据层**：分量白名单、范围、图例刻度。
 *
 * 不 import three / DOM，Node 测试可以直接跑——这里恰好是必须被测试钉住的
 * 决策点：
 *
 *  - 分量只有四个（轴向 / y 向剪 / z 向剪 / 冯米斯），拼错的名字不能悄悄
 *    变成"某个默认分量"；
 *  - 范围按**服务端 payload** 的 i/j/peak 取：轴向保留符号（min…max），
 *    剪/vm 固定 0…max（它们是绝对值/非负数，用单边色阶）；
 *  - 色标文字按当前单位系统把 Pa 换算成应力单位，3 位有效数字
 *    （服务端/文档一律 Pa；换算只在 `units.js`）。
 *
 * 数据来源：`GET /api/struct/frame-stress?case=…` 的 200 响应
 * `{ ok, caseName, units:'Pa', members:[{member,i,j,peak}], skipped, notes }`。
 * 视口只认 store 里落地的那份 payload，本模块不请求、不缓存。
 */

import { stressValue } from './units.js'

/** 四个应力分量的**唯一**白名单（功能区按钮、视口、store 校验共用）。 */
export const FRAME_STRESS_COMPONENTS = Object.freeze([
  'axial',
  'shearY',
  'shearZ',
  'vonMises',
])

/** 分量 → 词条 key（功能区按钮与图例标题同源）。 */
export const FRAME_STRESS_COMPONENT_KEYS = Object.freeze({
  axial: 'struct.frameStress.component.axial',
  shearY: 'struct.frameStress.component.shearY',
  shearZ: 'struct.frameStress.component.shearZ',
  vonMises: 'struct.frameStress.component.vonMises',
})

/**
 * 是否是合法的应力分量。
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function isFrameStressComponent(value) {
  return typeof value === 'string' && FRAME_STRESS_COMPONENTS.includes(value)
}

/** 默认分量（轴向）：轴向应力是工程师最先核对的量。 */
export const DEFAULT_FRAME_STRESS_COMPONENT = 'axial'


function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value)
}

const ENDS = Object.freeze(['i', 'j', 'peak'])

/**
 * 从 payload 的一个构件里取某端（i / j / peak）的某分量。
 *
 * 非有限数返回 `null`（不是 0）：坏值必须被跳过，不能画成"没有应力"。
 *
 * @param {unknown} member payload.members 的一项
 * @param {'i'|'j'|'peak'} end
 * @param {string} component
 * @returns {number|null}
 */
export function frameStressEndValue(member, end, component) {
  if (member === null || typeof member !== 'object') return null
  if (!ENDS.includes(end) || !isFrameStressComponent(component)) return null
  const values = member[end]
  if (values === null || typeof values !== 'object') return null
  const value = values[component]
  return isFiniteNumber(value) ? value : null
}

/**
 * 构件级范围：所有 `members[*].i/j/peak` 里该分量的 min/max。
 *
 *  - `axial`（有符号）：`[min, max]` **保留符号**，走发散色阶（负蓝 / 0 中性 /
 *    正红）——换个工况时"拉/压"不会被读反；
 *  - `shearY` / `shearZ` / `vonMises`（非负绝对值）：固定 `[0, max]`，走顺序
 *    色阶（蓝→绿→黄→红）。
 *
 * 没有任何有限值（没有构件 / 全是坏值）时返回 `null`：调用方显示可读提示，
 * 不画假云图。全为 0 时 `degenerate: true`（色标只留一个 0 刻度）。
 *
 * @param {unknown} members payload.members
 * @param {string} component
 * @returns {{
 *   min:number, max:number, degenerate:boolean, symmetric:boolean, mode:string,
 * } | null}
 */
export function frameStressRange(members, component) {
  if (!Array.isArray(members) || !isFrameStressComponent(component)) return null
  let min = Infinity
  let max = -Infinity
  let count = 0
  for (const member of members) {
    for (const end of ENDS) {
      const value = frameStressEndValue(member, end, component)
      if (value === null) continue
      count += 1
      if (value < min) min = value
      if (value > max) max = value
    }
  }
  if (count === 0) return null
  if (component === 'axial') {
    return {
      min,
      max,
      degenerate: !(max > min),
      symmetric: true,
      // 复用变形分量的发散色阶（负蓝 / 0 中性灰 / 正红）。
      mode: 'ux',
    }
  }
  return {
    min: 0,
    max: Math.max(0, max),
    degenerate: !(max > 0),
    symmetric: false,
    mode: 'magnitude',
  }
}

/**
 * 色标刻度文字（**上→下**传入 `paintColorbar`：最大值在首位）。
 *
 * 轴向三档 `max / 中点 / min`（都带符号）；非负分量三档 `max / max/2 / 0`；
 * 退化为单个 0 刻度。数值单位 MPa、3 位有效数字。
 *
 * @param {{min:number,max:number,degenerate:boolean,symmetric:boolean}|null} range
 * @param {string} component
 * @returns {string[]}
 */
export function frameStressLegendTicks(range, component) {
  if (range === null || range === undefined) return []
  if (!isFrameStressComponent(component)) return []
  if (range.degenerate === true) return [formatFrameStressValue(range.max)]
  if (range.symmetric === true || component === 'axial') {
    return [
      formatFrameStressValue(range.max),
      formatFrameStressValue((range.min + range.max) / 2),
      formatFrameStressValue(range.min),
    ]
  }
  return [
    formatFrameStressValue(range.max),
    formatFrameStressValue(range.max / 2),
    formatFrameStressValue(0),
  ]
}

/**
 * Pa → MPa 的色标文字，**3 位有效数字**。
 *
 * 为什么不是 `toFixed(3)`：应力常是 1.23e6 Pa 这种量级，固定 3 位小数会
 * 把 1 位数写成 `1.235` 却把 1e-3 量级写成 `0.000`；有效数字才在宽量级里
 * 保持可读。非有限数写 `—`（色标上不能出现 NaN）。
 *
 * @param {number} value Pa
 * @returns {string}
 */
export function formatFrameStressValue(value) {
  if (!isFiniteNumber(value)) return '—'
  const shown = stressValue(value)
  if (shown === 0) return `0.000`
  return String(Number(shown.toPrecision(3)))
}

/**
 * 构件 i→j 两个端值 → 渐变顶点色（只两个端点，GPU 在线上线性插值）。
 *
 * 缺值回退到 `peak`（"peak 用于范围 / 无 i-j 时"）：变截面/部分单元被跳过
 * 时，至少用该构件自己的峰值着色，而不是凭空取范围的中间色。
 *
 * @param {unknown} member payload.members 的一项
 * @param {string} component
 * @param {{min:number,max:number,degenerate:boolean,symmetric:boolean,mode:string}} range
 * @param {(value:number, range:object) => [number,number,number]} contourColor
 *   由调用方注入 `deformation-contour.js` 的同一套色阶（纯函数也可注入测试替身）。
 * @returns {{start:[number,number,number], end:[number,number,number]}|null}
 */
export function frameStressEndpointColors(member, component, range, contourColor) {
  if (typeof contourColor !== 'function') return null
  const peak = frameStressEndValue(member, 'peak', component)
  const startValue = frameStressEndValue(member, 'i', component) ?? peak
  const endValue = frameStressEndValue(member, 'j', component) ?? peak
  if (startValue === null || endValue === null) return null
  return {
    start: contourColor(startValue, range),
    end: contourColor(endValue, range),
  }
}
