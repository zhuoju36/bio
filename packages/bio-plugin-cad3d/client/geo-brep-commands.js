/**
 * B-rep 编辑命令（建模页「B-rep 编辑」组，P181/M4）。
 *
 * | 命令 id | 作用 | 选择要求 |
 * |---|---|---|
 * | `cad3d.brep.fillet` | 圆角… | 1 个实体 |
 * | `cad3d.brep.chamfer` | 倒角… | 1 个实体 |
 * | `cad3d.brep.shell` | 抽壳… | 1 个实体（可选已拾取面） |
 * | `cad3d.brep.offset` | 偏移体… | 1 个实体 |
 * | `cad3d.brep.thicken` | 加厚… | 1 个实体，或 1 个已建内核曲面 |
 * | `cad3d.brep.section` | 截面… | 2 个实体 |
 * | `cad3d.brep.toggle` | 切换显示源/结果 | 有 B-rep 结果 |
 * | `cad3d.brep.clear` | 清空 B-rep 结果 | 有 B-rep 结果 |
 *
 * 本文件是**纯描述符**：不碰 DOM、不发请求。启用规则与失败文案在这里
 * 单测（"为什么点不了"和"内核说了什么"是用户可见的两类决策）。真正的
 * 参数对话框与内核流程由 `index.js` 注入；失败原文由 `notify` 原样显示。
 */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  fillet: svg('<path d="M4 20V11a7 7 0 0 1 7-7h9"/><path d="M4 20h4a6 6 0 0 0 6-6V8"/>'),
  chamfer: svg('<path d="M4 20V9l5-5h11"/><path d="M4 20h5l5-5V4"/>'),
  shell: svg('<path d="M4 5h16v14H4z"/><path d="M8 9h8v6H8z"/>'),
  offset: svg('<path d="M6 18V8l6-4 6 4v10"/><path d="M3 21V6l9-5 9 5v15" opacity="0.55"/>'),
  thicken: svg('<path d="M4 8h16M4 16h16M8 4v16M16 4v16"/>'),
  section: svg('<path d="M4 5h10v14H4z"/><path d="M14 9h6v10h-6"/><path d="M4 12h16"/>'),
  toggle: svg('<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/>'),
  clear: svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
}

/** 内核未就绪/忙的统一原因；就绪且空闲时为 null。 */
export function brepKernelReason(state) {
  if (state?.busy === true) return '正在执行三维操作，请稍候。'
  if (state?.kernel?.ready !== true) {
    const message = state?.kernel?.message
    return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
  }
  return null
}

/**
 * 选中体规则（纯函数，命令与测试共用）。
 *
 * @param {object} state `session.getState()` 快照
 * @param {{bodyIds?: Array<string|number>}} selection
 * @param {number} required 需要的实体数（1 或 2）
 * @returns {string|null} null 表示可用；否则是禁用原因
 */
export function brepSelectionReason(state, selection, required) {
  const kernelReason = brepKernelReason(state)
  if (kernelReason !== null) return kernelReason
  const bodies = Array.isArray(state?.bodies) ? state.bodies : []
  if (bodies.length === 0) {
    return '还没有三维实体：先用「立方体 1m」创建或导入 STEP。'
  }
  const bodyIds = Array.isArray(selection?.bodyIds) ? selection.bodyIds : []
  const known = new Set(bodies.map((body) => String(body.bodyId)))
  const existing = bodyIds.filter((id) => known.has(String(id)))
  if (existing.length !== bodyIds.length) {
    return '选中的三维实体已不存在，请重新选择。'
  }
  if (existing.length === 0) {
    return required === 1 ? '先选中一个三维实体。' : '截面需要选中两个三维实体。'
  }
  if (existing.length !== required) {
    return required === 1
      ? `需要恰好 1 个三维实体（当前选中 ${existing.length} 个）。`
      : `截面需要恰好 2 个三维实体（当前选中 ${existing.length} 个）。`
  }
  return null
}

/**
 * 加厚规则：实体与"已建内核曲面"共用同一条入口。
 *
 * 内核 v1 的加厚主要面向面/壳；对实体可能返回 422，这是**明确错误**，
 * 不是客户端该提前拦下的情况（源对象类型由内核判定，客户端不猜）。
 */
export function thickenSelectionReason(state, selection) {
  const kernelReason = brepKernelReason(state)
  if (kernelReason !== null) return kernelReason
  const bodies = Array.isArray(state?.bodies) ? state.bodies : []
  const bodyIds = Array.isArray(selection?.bodyIds) ? selection.bodyIds : []
  if (bodies.length === 0 && selection?.thickenTarget === null) {
    return '还没有可加厚的对象：先创建三维实体，或选中一个已建内核曲面。'
  }
  if (selection?.thickenTarget !== null && selection?.thickenTarget !== undefined) return null
  if (
    bodyIds.length === 0 &&
    typeof selection?.thickenUnavailableReason === 'string' &&
    selection.thickenUnavailableReason !== ''
  ) {
    return selection.thickenUnavailableReason
  }
  // 没有曲面目标时退回实体规则（数量/存在性原因与其它命令一致）。
  return brepSelectionReason(state, selection, 1)
}

/**
 * 构造 B-rep 命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 实体会话快照
 * @param {() => {bodyIds: Array<string|number>, faceIds: number[], thickenTarget: {id:string,label:string}|null, thickenUnavailableReason?: string|null}} options.getSelection
 * @param {() => object} options.getBrepState B-rep 会话状态（结果列表/显示模式）
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   fillet: () => Promise<object>,
 *   chamfer: () => Promise<object>,
 *   shell: () => Promise<object>,
 *   offset: () => Promise<object>,
 *   thicken: () => Promise<object>,
 *   section: () => Promise<object>,
 *   toggleDisplay: () => object,
 *   clearResults: () => Promise<object>,
 * }} options.actions
 */
export function createGeoBrepCommands({
  getState,
  getSelection,
  getBrepState,
  notify,
  refreshRibbon,
  actions,
}) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const selection = () =>
    typeof getSelection === 'function'
      ? getSelection()
      : { bodyIds: [], faceIds: [], thickenTarget: null }
  const brepState = () =>
    typeof getBrepState === 'function' ? getBrepState() : { results: [], displayMode: 'both' }

  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : 'B-rep 操作失败。'
        report(message, 'error')
        return
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  const command = (id, title, order, icon, action, options = {}) => ({
    id,
    title,
    tab: 'model',
    group: 'cad3d-brep',
    groupLabel: 'B-rep 编辑',
    order,
    size: options.size ?? 'small',
    icon: ICONS[icon],
    enabled: () => (options.extraEnabled?.() ?? true),
    disabledReason: () => options.disabledReason?.() ?? '',
    run: () => run(action),
    ...(options.hint === undefined ? {} : { hint: options.hint }),
  })

  /** 六种编辑共用的启用/禁用规则：内核就绪且存在足够实体即允许启动（未预选时由命令行进入拾取）。 */
  const editCommand = (id, title, order, icon, action, options = {}) => {
    const required = options.required ?? 1
    const reasonFor = () => {
      const kernelReason = brepKernelReason(getState())
      if (kernelReason !== null) return kernelReason
      const bodies = Array.isArray(getState()?.bodies) ? getState().bodies : []
      if (required === 'thicken') {
        if (bodies.length === 0 && selection()?.thickenTarget == null) {
          return '还没有可加厚的对象：先创建三维实体，或选中一个已建内核曲面。'
        }
        return null
      }
      if (bodies.length === 0) {
        return '还没有三维实体：先用「立方体 1m」创建或导入 STEP。'
      }
      if (required === 2 && bodies.length < 2) {
        return '截面需要至少 2 个三维实体。'
      }
      return null
    }
    return command(id, title, order, icon, action, {
      hint: options.hint,
      extraEnabled: () => reasonFor() === null,
      disabledReason: reasonFor,
    })
  }

  const hasResults = () => {
    const results = brepState()?.results
    return Array.isArray(results) && results.length > 0
  }

  return [
    editCommand(
      'cad3d.brep.fillet',
      '圆角…',
      400,
      'fillet',
      () => actions.fillet(),
      { required: 1, hint: '对选中实体的全部边倒圆角（内核 v1 不支持单边选择）' },
    ),
    editCommand(
      'cad3d.brep.chamfer',
      '倒角…',
      410,
      'chamfer',
      () => actions.chamfer(),
      { required: 1, hint: '对选中实体的全部边倒角（内核 v1 不支持单边选择）' },
    ),
    editCommand(
      'cad3d.brep.shell',
      '抽壳…',
      420,
      'shell',
      () => actions.shell(),
      {
        required: 1,
        hint: '按壁厚抽壳；Alt+点击实体拾取的开口面作为 faceIds，未拾取面时生成封闭空腔',
      },
    ),
    editCommand(
      'cad3d.brep.offset',
      '偏移体…',
      430,
      'offset',
      () => actions.offset(),
      { required: 1, hint: '把选中实体的表面沿法向偏移，生成新的 B-rep 结果' },
    ),
    editCommand(
      'cad3d.brep.thicken',
      '加厚…',
      440,
      'thicken',
      () => actions.thicken(),
      {
        required: 'thicken',
        hint: '加厚面/壳；对实体可能返回内核明确错误（不伪造结果）',
      },
    ),
    editCommand(
      'cad3d.brep.section',
      '截面…',
      450,
      'section',
      () => actions.section(),
      { required: 2, hint: '求两个实体的交线/网格；Ctrl+点击加选第二个实体' },
    ),
    command(
      'cad3d.brep.toggle',
      '切换显示源/结果',
      460,
      'toggle',
      () => actions.toggleDisplay(),
      {
        extraEnabled: () => hasResults(),
        disabledReason: () => (hasResults() ? '' : '还没有 B-rep 结果。'),
      },
    ),
    command(
      'cad3d.brep.clear',
      '清空 B-rep 结果',
      470,
      'clear',
      () => actions.clearResults(),
      {
        extraEnabled: () => hasResults(),
        disabledReason: () => (hasResults() ? '' : '还没有 B-rep 结果。'),
      },
    ),
  ]
}
