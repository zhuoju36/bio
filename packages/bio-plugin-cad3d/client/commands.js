/**
 * 三维 CAD 的 Ribbon 命令表（**纯描述符**，不碰 DOM）。
 *
 * **页签 / 分组 / 顺序不在这里定**：P213 之后由 `ribbon-layout.js` 的布局表
 * 统一覆盖（文件 → 编辑 → 视图 → 曲线 → 曲面 → 实体 → 网格 → 注释 → 变换 →
 * 工具）。下面的 `tab`/`group`/`order` 是历史默认值，只用于本文件单独测试；
 * 新增命令要同时登记到布局表，否则注册时会因"布局缺少命令"而报错。
 *
 * | 页 | 组 | 命令 |
 * |---|---|---|
 * | 实体 | 创建 | 立方体 1m / 圆柱 ⌀1m×1m |
 * | 实体 | 清理 | 清空三维模型 |
 * | 视图 | 视图 | 适应窗口 |
 * | 文件 | 三维交换 | 导入 STEP… / 导出 STEP / 导入 STL… / 导出 STL… |
 *
 * `enabled` 只在**内核就绪且不在忙**时为真；`disabledReason` 用状态里的
 * 服务端原文（503 时就是"内核未就绪"的原因），所以内核没起来时用户看到的是
 * "为什么点不了"，而不是一排灰按钮。
 *
 * 具体动作由 `apply` 注入（创建/清空/视口 fit/文件选择/下载都在 DOM 半边），
 * 这里只负责：调用、把失败原文交给 `notify`、让功能区重算 enabled。
 */

function svg(body) {
  return (
    '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
    `stroke-linejoin="round" aria-hidden="true">${body}</svg>`
  )
}

const ICONS = {
  box: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  cylinder: svg('<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>'),
  clear: svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
  fit: svg('<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>'),
  import: svg('<path d="M12 3v12M8 11l4 4 4-4"/><path d="M4 17v3h16v-3"/>'),
  export: svg('<path d="M12 21V9M8 13l4-4 4 4"/><path d="M4 4v3h16V4"/>'),
}

/**
 * 构造命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 会话快照（必须有 `kernel` / `busy` / `bodies`）
 * @param {(message:string, kind?:string)=>void} options.notify
 * @param {() => void} [options.refreshRibbon]
 * @param {{
 *   createBox: () => Promise<object>,
 *   createCylinder: () => Promise<object>,
 *   deleteAll: () => Promise<object>,
 *   fit: () => object,
 *   importStep: () => Promise<object>,
 *   exportStep: () => Promise<object>,
 * }} options.actions
 */
export function createCad3dCommands({ getState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}

  const kernelReady = () => {
    const state = getState()
    return state?.kernel?.ready === true && state.busy !== true
  }
  const reason = () => {
    const state = getState()
    if (state?.busy === true) return '正在执行三维操作，请稍候。'
    if (state?.kernel?.ready !== true) {
      const message = state?.kernel?.message
      return typeof message === 'string' && message !== '' ? message : '三维内核未就绪。'
    }
    return ''
  }

  /**
   * 统一的动作包装：失败**原样**显示服务端/网络原因；无论成败都让功能区
   * 重算一次（busy 与体数会影响 enabled 与 tooltip）。
   */
  async function run(action) {
    try {
      const result = await action()
      if (result !== null && typeof result === 'object' && result.ok === false) {
        const message =
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : '三维操作失败。'
        report(message, 'error')
        return
      }
      // 用户取消文件选择不是失败，也不弹提示。
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  const command = (id, title, tab, group, groupLabel, order, icon, action, options = {}) => ({
    id,
    title,
    tab,
    group,
    groupLabel,
    order,
    size: options.size ?? 'large',
    icon: ICONS[icon],
    // 网格交换（STL）不经过三维实体内核：只要当前没有实体内核操作在忙即可，
    // 网格提示会话会自己检查几何文档是否加载。
    enabled: () => {
      if (options.requiresKernel === false) return getState()?.busy !== true
      return (options.extraEnabled?.(getState()) ?? true) && kernelReady()
    },
    disabledReason: () => {
      if (options.requiresKernel === false) {
        return getState()?.busy === true ? '正在执行三维操作，请稍候。' : ''
      }
      return reason() || options.extraReason?.() || ''
    },
    run: () => run(action),
  })

  return [
    command(
      'cad3d.create.box',
      '立方体 1m',
      'model',
      'cad3d-model',
      '三维建模',
      10,
      'box',
      () => actions.createBox(),
      { hint: '在内核创建一个 1 m × 1 m × 1 m 的实体，并网格化到视口' },
    ),
    command(
      'cad3d.create.cylinder',
      '圆柱 ⌀1m×1m',
      'model',
      'cad3d-model',
      '三维建模',
      20,
      'cylinder',
      () => actions.createCylinder(),
      { hint: '在内核创建一个 ⌀1 m、高 1 m 的圆柱，并网格化到视口' },
    ),
    command(
      'cad3d.delete.all',
      '清空三维模型',
      'model',
      'cad3d-model',
      '三维建模',
      30,
      'clear',
      () => actions.deleteAll(),
      {
        size: 'small',
        extraEnabled: (state) => Array.isArray(state?.bodies) && state.bodies.length > 0,
        extraReason: () => '还没有三维模型。',
      },
    ),
    command(
      'cad3d.view.fit',
      '适应窗口',
      'view',
      'cad3d-view',
      '三维视图',
      10,
      'fit',
      () => actions.fit(),
      { hint: '把相机对准全部三维实体' },
    ),
    command(
      'cad3d.import.step',
      '导入 STEP…',
      'file',
      'cad3d-exchange',
      '三维交换',
      40,
      'import',
      () => actions.importStep(),
      { hint: '把 STEP 文件交给内核，导入为三维实体' },
    ),
    command(
      'cad3d.export.step',
      '导出 STEP',
      'file',
      'cad3d-exchange',
      '三维交换',
      50,
      'export',
      () => actions.exportStep(),
      {
        extraEnabled: (state) => Array.isArray(state?.bodies) && state.bodies.length > 0,
        extraReason: () => '还没有可导出的三维模型。',
        hint: '把当前三维模型导出为 STEP 文件',
      },
    ),
    // P302：三维交换组里的 STL 用小按钮；复用网格导入/导出提示会话，
    // 只是把 format 预置为 stl（导入仍按扩展名兜底，导出可直接 Enter）。
    command(
      'cad3d.import.stl',
      '导入 STL…',
      'file',
      'cad3d-exchange',
      '三维交换',
      60,
      'import',
      () => actions.importStl(),
      {
        size: 'small',
        requiresKernel: false,
        hint: '选择 .stl 文件，导入为网格文档对象（一条 undo）',
      },
    ),
    command(
      'cad3d.export.stl',
      '导出 STL…',
      'file',
      'cad3d-exchange',
      '三维交换',
      70,
      'export',
      () => actions.exportStl(),
      {
        size: 'small',
        requiresKernel: false,
        hint: '选中 1 个网格，导出为 STL（文件名用内核返回名）',
      },
    ),
  ]
}
