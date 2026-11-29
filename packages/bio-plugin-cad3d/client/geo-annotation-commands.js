/**
 * 注释功能区的 7 条命令（P217）：尺寸 / 文字 / 引线 / 标高 + 距离/角度/面积测量。
 *
 * 与 `geo-commands.js` 一样是**纯描述符**：`enabled`/`disabledReason` 只看会话
 * 快照，真正的点选/对话框/HTTP 由 `index.js` 注入。命令 id 必须与
 * `ribbon-layout.js` 的「注释」页四组一一对应，否则注册时抛异常。
 *
 * 可用性口径：创建/测量都需要文档里已有足够的**点对象**（注释全部按点引用），
 * 不足时禁用并给出“还差几个点、先用点…创建”的原因，而不是点下去才报错。
 */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  dimension:
    svg('<path d="M3 17l18-8"/><path d="M3 20v-6M21 12V6"/><path d="M3 15l-2 2 2 2M21 10l2-2-2-2"/>'),
  text: svg('<path d="M4 6V4h16v2M12 4v16M8 20h8"/>'),
  leader:
    svg('<path d="M3 19l6-8 5 3 7-9"/><circle cx="3" cy="19" r="1.6"/><path d="M14 14h7v4h-7z"/>'),
  level:
    svg('<path d="M12 4v12"/><path d="M8 16l4 4 4-4"/><path d="M4 7h4M16 7h4"/>'),
  'measure-distance': svg('<path d="M3 16l18-8"/><path d="M3 16v-4M21 8V4"/><path d="M7 13l10-4"/>'),
  'measure-angle': svg('<path d="M4 19l7-12 9 12"/><path d="M8 19a5 5 0 0 1 6 0"/>'),
  'measure-area':
    svg('<path d="M4 6h12l4 4v8H8l-4-4V6z"/><path d="M4 6l4 4h12M8 18v-8"/>'),
}

/** 每条命令需要的最少点对象数（创建/测量都只吃点引用）。 */
export const ANNOTATION_POINT_REQUIREMENTS = Object.freeze({
  'cad3d.annotate.dimension': 2,
  'cad3d.annotate.text': 1,
  'cad3d.annotate.leader': 2,
  'cad3d.annotate.level': 1,
  'cad3d.annotate.measure-distance': 2,
  'cad3d.annotate.measure-angle': 3,
  'cad3d.annotate.measure-area': 3,
})

/** 命令中文名（禁用原因/提示共用）。 */
export const ANNOTATION_COMMAND_LABELS = Object.freeze({
  'cad3d.annotate.dimension': '线性尺寸',
  'cad3d.annotate.text': '文字',
  'cad3d.annotate.leader': '引线',
  'cad3d.annotate.level': '标高',
  'cad3d.annotate.measure-distance': '距离',
  'cad3d.annotate.measure-angle': '角度',
  'cad3d.annotate.measure-area': '面积',
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 文档里的点对象数量（命令可用性只看它；坏文档返回 0）。 */
export function geoAnnotationPointCount(state) {
  const objects = state?.document?.objects
  if (!Array.isArray(objects)) return 0
  return objects.filter((object) => isRecord(object) && object.kind === 'point').length
}

/** 会话基础门槛：忙 / 未加载。 */
export function annotationBaseReason(state) {
  if (state?.busy === true) return '正在执行几何操作，请稍候。'
  if (state?.loaded !== true) {
    if (typeof state?.lastError === 'string' && state.lastError !== '') return state.lastError
    return '几何文档尚未加载。'
  }
  return ''
}

/**
 * 某条注释/测量命令为什么不可用；可用时返回 null。
 *
 * 返回文案里带当前点数，用户不用先点一次才知道差多少。
 */
export function annotationCommandReason(state, commandId) {
  const base = annotationBaseReason(state)
  if (base !== '') return base
  const needed = ANNOTATION_POINT_REQUIREMENTS[commandId]
  if (needed === undefined) return `未知的标注命令：${String(commandId)}。`
  const available = geoAnnotationPointCount(state)
  if (available < needed) {
    const label = ANNOTATION_COMMAND_LABELS[commandId] ?? '标注'
    const verb = commandId.includes('.measure-') ? '测量' : '创建'
    return `${verb}${label}至少需要 ${needed} 个点对象，当前只有 ${available} 个；先用「点…」创建点。`
  }
  return null
}

/**
 * 构造注释命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话快照
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   startDimension:()=>unknown,
 *   startText:()=>unknown,
 *   startLeader:()=>unknown,
 *   startLevel:()=>unknown,
 *   measureDistance:()=>unknown,
 *   measureAngle:()=>unknown,
 *   measureArea:()=>unknown,
 * }} options.actions
 */
export function createGeoAnnotationCommands({ getState, notify, refreshRibbon, actions } = {}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '标注操作失败。'
        report(message, 'error')
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function command(id, title, order, icon, action, hint, group, groupLabel) {
    return {
      id,
      title,
      tab: 'annotate',
      group,
      groupLabel,
      order,
      size: 'small',
      icon: ICONS[icon],
      enabled: () => annotationCommandReason(getState(), id) === null,
      disabledReason: () => annotationCommandReason(getState(), id) ?? '',
      hint,
      run: () => run(action),
    }
  }

  return [
    command(
      'cad3d.annotate.dimension',
      '线性尺寸…',
      10,
      'dimension',
      () => actions.startDimension?.(),
      '点选两个已有点，输入尺寸线偏移/精度/覆盖文字（一条撤销）',
      'cad3d-annotate-dimension',
      '尺寸',
    ),
    command(
      'cad3d.annotate.text',
      '文字…',
      20,
      'text',
      () => actions.startText?.(),
      '点选一个已有点作锚点，输入文字/字高/旋转角',
      'cad3d-annotate-text',
      '文字',
    ),
    command(
      'cad3d.annotate.leader',
      '引线…',
      30,
      'leader',
      () => actions.startLeader?.(),
      '连续点选 ≥2 个点，Enter / 双击结束后输入文字/字高',
      'cad3d-annotate-symbol',
      '符号',
    ),
    command(
      'cad3d.annotate.level',
      '标高…',
      40,
      'level',
      () => actions.startLevel?.(),
      '点选一个已有点，自动取该点 Z 坐标作标高',
      'cad3d-annotate-symbol',
      '符号',
    ),
    command(
      'cad3d.annotate.measure-distance',
      '距离',
      50,
      'measure-distance',
      () => actions.measureDistance?.(),
      '只读测量：点选两个点显示距离（m），不写文档',
      'cad3d-annotate-measure',
      '测量',
    ),
    command(
      'cad3d.annotate.measure-angle',
      '角度',
      60,
      'measure-angle',
      () => actions.measureAngle?.(),
      '只读测量：点选三个点（第二点为顶点）显示夹角（°），不写文档',
      'cad3d-annotate-measure',
      '测量',
    ),
    command(
      'cad3d.annotate.measure-area',
      '面积',
      70,
      'measure-area',
      () => actions.measureArea?.(),
      '只读测量：连续点选 ≥3 个点，Enter / 双击结束显示面积（m²），不写文档',
      'cad3d-annotate-measure',
      '测量',
    ),
  ]
}
