/**
 * 「建模」页四条**真命令**：构件 / 节点 / 支座 / 连接（3D 点画入口）。
 *
 * 之前构件 / 节点 / 支座三条在 `examples/bio-demo-web/public/ribbon-skeleton.js`
 * 里是 `planned` 占位（禁用、tooltip "规划中"）。本模块用**同一个 id** 注册真命令；
 * 合并到主分支时删掉骨架里对应占位即可（同 id 会抛错，注册器已按 id 去重告警）。
 * 连接（`struct.model.link`）没有骨架占位，是新增命令。
 *
 * ## 为什么和 `view-commands.js` 分成两个模块
 *
 * 视图/结果命令是**纯显示状态**（store 里的布尔值），注册器可以在 store 变化后
 * 重跑；点画命令有**会话态**（绘制模式在视口实例里），标题必须现读
 * `viewport.drawState()`，模式变化由视口通过 `onDrawModeChange` 通知重注册。
 * 两者状态源不同，混在一个 `commands()` 里会让"重注册条件"变得不可解释。
 *
 * ## 绘制态：纯标题 + `checked()` 勾选槽
 *
 * 与「显示荷载」等勾选命令同一套约定：`enabled` 表示"能不能点"，不是"当前是否
 * 激活"。绘制态由 bio-ui 的 `checked()` 契约表达——按钮标题始终是工具名
 * （构件/节点/支座/连接），激活时功能区在恒定 1em 的勾选槽里画 ✓。
 *
 * 为什么不再把 `✓ 绘制中` 写进标题：标题参与按钮尺寸计算（大按钮 56px 固定宽、
 * 标签 max-width 52px），切绘制态时改标题要么截断、要么整组按钮位移。勾选态
 * 只换槽内文字，按钮宽度恒定；"正在画什么/下一步怎么做"的操作说明仍放在画布
 * 顶部提示条里（进入绘制态后由视口写入），这是用户裁决的"命令下一步只放提示条"。
 *
 * ## tooltip
 *
 * `bio-ui` 的按钮 tooltip 对普通命令取**标题**（没有单独的 tooltip 字段），
 * 所以 tooltip 是纯工具名，不带 ✓。
 */

import { DRAW_MODES, drawCommandTitle } from './draw.js'
import { t } from './i18n.js'
import { createRibbonCommandRegistrar } from './view-commands.js'

/** 点画命令挂在「建模」选项卡。 */
export const MODEL_TAB = 'model'

/** 24×24 Inline SVG（与骨架占位同形，删占位后按钮外观不跳变）。 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

export const MODEL_ICONS = Object.freeze({
  member: svg('<path d="M3 18h18M6 18V9m12 9V9M6 9h12"/>'),
  node: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v7M12 15v7M2 12h7M15 12h7"/>'),
  support: svg('<path d="M12 4v8M5 20l7-8 7 8M4 20h16"/>'),
  link: svg('<circle cx="5" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>'
    + '<path d="M7 12l2-3 2 6 2-6 2 6 2-3"/>'),
  surfaceTriangle: svg('<path d="M12 3L21 19H3z"/>'),
  surfaceQuad: svg('<path d="M4 4h16v16H4z"/>'),
})

/** 四条命令的静态描述（标题是**函数**，现读绘制态）。 */
export const MODEL_COMMAND_SPECS = Object.freeze([
  {
    id: 'struct.model.member',
    mode: DRAW_MODES.member,
    label: '框架',
    tab: MODEL_TAB,
    group: 'members',
    groupLabel: () => t('struct.group.members'),
    // P313 建模页组序：编辑 5 → 工作平面 10 → 轴网 20 → 节点与支座 30 →
    // 框架构件 40 → 面构件 41 → 变换 50 → 编组 60。
    order: 40,
    icon: MODEL_ICONS.member,
  },
  {
    // 面构件独立成组（用户裁决：框架与面是两类对象；新组「面构件」）。
    // 三角面 / 四角面是两个命令：同一个状态机按"最多几个角点"区分。
    id: 'struct.model.surface-triangle',
    mode: DRAW_MODES.surface3,
    label: '三角形面',
    tab: MODEL_TAB,
    group: 'surface-members',
    groupLabel: () => t('struct.group.surface-members'),
    order: 41,
    icon: MODEL_ICONS.surfaceTriangle,
  },
  {
    id: 'struct.model.surface-quad',
    mode: DRAW_MODES.surface4,
    label: '四边形面',
    tab: MODEL_TAB,
    group: 'surface-members',
    groupLabel: () => t('struct.group.surface-members'),
    order: 42,
    icon: MODEL_ICONS.surfaceQuad,
  },
  {
    id: 'struct.model.node',
    mode: DRAW_MODES.node,
    label: '节点',
    tab: MODEL_TAB,
    group: 'nodes-supports',
    groupLabel: () => t('struct.group.nodes-supports'),
    order: 30,
    icon: MODEL_ICONS.node,
  },
  {
    id: 'struct.model.support',
    mode: DRAW_MODES.support,
    label: '支座',
    tab: MODEL_TAB,
    group: 'nodes-supports',
    groupLabel: () => t('struct.group.nodes-supports'),
    order: 31,
    icon: MODEL_ICONS.support,
  },
  {
    // 紧随支座（order 22）：连接与支座同属"结点上的约束"，放在同一组里。
    id: 'struct.model.link',
    mode: DRAW_MODES.link,
    label: '连接',
    tab: MODEL_TAB,
    group: 'nodes-supports',
    groupLabel: () => t('struct.group.nodes-supports'),
    order: 32,
    icon: MODEL_ICONS.link,
  },
])

/**
 * 生成四条建模命令。
 *
 * @param {{
 *   viewport: {
 *     toggleDraw: (mode: string) => {changed: boolean, active: boolean, message: string},
 *     drawState: () => object,
 *   },
 *   report?: (message: string) => void,
 * }} options
 * @returns {object[]} `bio-ui` 的 `RibbonCommand` 数组
 */
export function createModelCommands({ viewport, report = () => {} } = {}) {
  if (viewport === null || typeof viewport !== 'object') {
    throw new Error('createModelCommands 需要视口命令（viewportCommands）')
  }
  if (typeof viewport.toggleDraw !== 'function' || typeof viewport.drawState !== 'function') {
    throw new Error('createModelCommands 需要 viewport.toggleDraw() 与 viewport.drawState()')
  }

  return MODEL_COMMAND_SPECS.map((spec) => ({
    id: spec.id,
    // 纯标签：`state = null` 让 drawCommandTitle 走"未激活"分支，只给工具名。
    // 绘制态不再改标题（改标题会重注册按钮/截断大按钮标签），由 checked 表达。
    title: () => drawCommandTitle(spec.mode, null),
    // 勾选态现读视口会话态：当前绘制模式 === 本命令的模式。
    checked: () => {
      const state = viewport.drawState()
      return state !== null && typeof state === 'object' && state.mode === spec.mode
    },
    tab: spec.tab,
    group: spec.group,
    // 分组标题是函数：不在模块加载/注册时求值，切语言后 refresh() 现算。
    groupLabel: spec.groupLabel,
    order: spec.order,
    size: 'large',
    icon: spec.icon,
    run() {
      const result = viewport.toggleDraw(spec.mode)
      // 进入绘制态时**不**调 report：提示条内容由视口自己维护（下一步/长度），
      // 命令回声会把它覆盖成一句"已进入绘制态"，反而丢掉操作指引。
      if (result === null || typeof result !== 'object' || result.changed !== true) {
        if (typeof result?.message === 'string' && result.message !== '') report(result.message)
      }
      return result?.message ?? ''
    },
  }))
}

/**
 * 「建模」页注册器（与视图/结果同一套"标题变了才重注册"逻辑）。
 *
 * @param {{
 *   api: {registerRibbonCommand: Function},
 *   viewport: object,
 *   report?: (message: string) => void,
 *   warn?: (message: string) => void,
 * }} options
 */
export function createModelCommandRegistrar({ api, viewport, report = () => {}, warn } = {}) {
  return createRibbonCommandRegistrar({
    api,
    commands: () => createModelCommands({ viewport, report }),
    label: '「建模」',
    ...(warn === undefined ? {} : { warn }),
  })
}
