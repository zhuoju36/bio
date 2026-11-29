/**
 * SDF 标签页的命令表（P245）。
 *
 * 命令层只回答"这条命令现在能不能点、点了做什么"；所有状态都在
 * `geo-sdf-session.js`，几何/文档写入仍在会话里串行执行。布局（页签/分组/
 * 顺序）由 `ribbon-layout.js` 统一覆盖，这里保留的 `tab/group/order` 只是
 * 历史默认值，不参与最终渲染。
 *
 * 文案口径：SDF 输出是 **Dual Contouring 近似网格**，不是 B-rep；命令提示里
 * 必须说清楚，避免用户把"转成网格"理解成"变成实体"。
 */

const svg = (body) =>
  `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

const ICONS = {
  sphere: svg('<circle cx="12" cy="12" r="8"/><ellipse cx="12" cy="12" rx="8" ry="3.2"/>'),
  box: svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/>'),
  cylinder: svg('<ellipse cx="12" cy="6" rx="6" ry="2.4"/><path d="M6 6v12c0 1.3 2.7 2.4 6 2.4s6-1.1 6-2.4V6"/>'),
  cone: svg('<path d="M12 3l6 16M12 3L6 19"/><ellipse cx="12" cy="19" rx="6" ry="2.2"/>'),
  torus: svg('<ellipse cx="12" cy="12" rx="9" ry="6"/><ellipse cx="12" cy="12" rx="4" ry="2.2"/>'),
  plane: svg('<path d="M3 15l7-4 11 3-7 4-11-3z"/><path d="M10 11V4" stroke-dasharray="2 2"/>'),
  union: svg('<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/>'),
  'smooth-union': svg('<path d="M3 15c2-6 5-6 9 0s7-6 9 0" stroke-width="2"/><path d="M3 9h18" stroke-dasharray="2 2"/>'),
  subtract: svg('<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5" stroke-dasharray="2 2"/><path d="M9 7a5 5 0 0 0 0 10"/>'),
  intersect: svg('<circle cx="9" cy="12" r="5"/><circle cx="15" cy="12" r="5"/><path d="M12 8.2v7.6"/>'),
  translate: svg('<path d="M12 3v18M3 12h18"/><path d="M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3"/>'),
  rotate: svg('<path d="M19 12a7 7 0 1 1-2-4.9"/><path d="M19 4v4h-4"/>'),
  scale: svg('<path d="M4 20L20 4"/><path d="M4 14v6h6M20 10V4h-6"/>'),
  offset: svg('<circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="8" stroke-dasharray="2 2"/>'),
  'mesh-preview': svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/><path d="M16 15l2 2 2-2"/>'),
  'to-mesh': svg('<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3z"/><path d="M4 7.5l8 4.5 8-4.5M12 12v9"/><path d="M9 14l3 3 3-3"/>'),
  resolution: svg('<path d="M4 6h16M4 12h16M4 18h16"/><path d="M8 4v4M14 4v4M11 10v4M17 10v4M7 16v4M15 16v4"/>'),
  'select-object': svg('<path d="M4 7h7l2 2h7v10H4V7z"/><path d="M9 13l2 2 4-4"/>'),
  'delete-object': svg('<path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13"/><path d="M10 11v6M14 11v6"/>'),
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 创建 SDF 命令表。
 *
 * @param {object} options
 * @param {() => object} options.getState 几何会话状态（只用于"文档是否已加载"）
 * @param {() => object} options.getSdfState SDF 会话状态
 * @param {(message:string, kind?:string)=>void} [options.notify]
 * @param {() => void} [options.refreshRibbon]
 * @param {object} options.actions SDF 动作（对话框/预览/转网格）
 */
export function createGeoSdfCommands({ getState, getSdfState, notify, refreshRibbon, actions }) {
  const report = typeof notify === 'function' ? notify : () => {}
  const refresh = typeof refreshRibbon === 'function' ? refreshRibbon : () => {}
  const readGeo = typeof getState === 'function' ? getState : () => ({})
  const readSdf = typeof getSdfState === 'function' ? getSdfState : () => ({})

  async function run(action) {
    try {
      const result = await action()
      if (isRecord(result) && result.ok === false) {
        report(
          typeof result.message === 'string' && result.message !== ''
            ? result.message
            : 'SDF 操作失败。',
          'error',
        )
      }
    } catch (error) {
      report(error instanceof Error ? error.message : String(error), 'error')
    } finally {
      refresh()
    }
  }

  function sdfState() {
    const state = readSdf()
    return isRecord(state) ? state : {}
  }

  function busyReason(state) {
    if (state.previewBusy === true) return 'SDF 预览生成中，请稍候。'
    if (state.converting === true) return '正在写入网格对象，请稍候。'
    return null
  }

  function objectCount(state) {
    return Array.isArray(state.objects) ? state.objects.length : 0
  }

  function command(id, title, order, icon, action, options = {}) {
    return {
      id,
      title,
      tab: 'model',
      group: 'cad3d-geo-sdf',
      groupLabel: 'SDF',
      order,
      size: options.size ?? 'small',
      icon: ICONS[icon],
      enabled: () => {
        const state = sdfState()
        if (busyReason(state) !== null) return false
        if (options.enabled === undefined) return true
        return options.enabled(state, readGeo())
      },
      disabledReason: () => {
        const state = sdfState()
        const busy = busyReason(state)
        if (busy !== null) return busy
        if (options.disabledReason === undefined) return ''
        return options.disabledReason(state, readGeo()) ?? ''
      },
      hint: options.hint,
      run: () => run(action),
    }
  }

  /** 选中对象（预览/转网格/删除的前提）。 */
  function selected(state) {
    if (typeof state.selectedId !== 'string' || state.selectedId === '') return null
    return (state.objects ?? []).find((object) => object?.id === state.selectedId) ?? null
  }

  return [
    /* ── 创建 ─────────────────────────────────────────────────── */
    command('cad3d.sdf.sphere', '球…', 100, 'sphere', () => actions.sphere(), {
      hint: '输入半径（米），创建一个独立的 SDF 球对象；可在「组合」组与其它对象做并/差/交。',
    }),
    command('cad3d.sdf.box', '盒…', 110, 'box', () => actions.box(), {
      hint: '输入长/宽/高（全尺寸，米），创建一个 SDF 盒对象。',
    }),
    command('cad3d.sdf.cylinder', '圆柱…', 120, 'cylinder', () => actions.cylinder(), {
      hint: '输入半径与高（米），轴向为 Z，中心在原点。',
    }),
    command('cad3d.sdf.cone', '圆锥…', 130, 'cone', () => actions.cone(), {
      hint: '输入底/顶半径与高（米），轴向为 Z；顶半径可为 0（尖锥）。',
    }),
    command('cad3d.sdf.torus', '圆环…', 140, 'torus', () => actions.torus(), {
      hint: '输入大半径 R 与管半径 r（米），绕 Z 轴。',
    }),
    command('cad3d.sdf.plane', '平面…', 150, 'plane', () => actions.plane(), {
      hint: '输入法向与偏移（米）。无限半空间不能单独出网格；请与盒求交后再预览。',
    }),

    /* ── 组合 ─────────────────────────────────────────────────── */
    command('cad3d.sdf.union', '并集…', 200, 'union', () => actions.union(), {
      enabled: (state) => objectCount(state) >= 2,
      disabledReason: () => '至少需要 2 个 SDF 对象（先在「创建」组建基元）。',
      hint: '选两个 SDF 对象做并集；源对象保留，结果是一个新的 SDF 对象。',
    }),
    command('cad3d.sdf.smooth-union', '平滑并集…', 210, 'smooth-union', () => actions.smoothUnion(), {
      enabled: (state) => objectCount(state) >= 2,
      disabledReason: () => '至少需要 2 个 SDF 对象（先在「创建」组建基元）。',
      hint: '选两个 SDF 对象并输入过渡带宽 k（米），得到多项式 smin 平滑并集。',
    }),
    command('cad3d.sdf.subtract', '差集…', 220, 'subtract', () => actions.subtract(), {
      enabled: (state) => objectCount(state) >= 2,
      disabledReason: () => '至少需要 2 个 SDF 对象（先在「创建」组建基元）。',
      hint: '选两个 SDF 对象做 max(a, -b)：a 保留、b 挖掉。',
    }),
    command('cad3d.sdf.intersect', '交集…', 230, 'intersect', () => actions.intersect(), {
      enabled: (state) => objectCount(state) >= 2,
      disabledReason: () => '至少需要 2 个 SDF 对象（先在「创建」组建基元）。',
      hint: '选两个 SDF 对象做交集；无限平面与盒求交后才能出有限网格。',
    }),

    /* ── 变换 ─────────────────────────────────────────────────── */
    command('cad3d.sdf.translate', '平移…', 300, 'translate', () => actions.translate(), {
      enabled: (state) => objectCount(state) >= 1,
      disabledReason: () => '至少需要 1 个 SDF 对象。',
      hint: '对选中的 SDF 对象包一层平移（米）；替换根节点，不新建对象。',
    }),
    command('cad3d.sdf.rotate', '旋转…', 310, 'rotate', () => actions.rotate(), {
      enabled: (state) => objectCount(state) >= 1,
      disabledReason: () => '至少需要 1 个 SDF 对象。',
      hint: '输入 X/Y/Z 欧拉角（度），按 Rz·Ry·Rx 旋转；替换根节点。',
    }),
    command('cad3d.sdf.scale', '缩放…', 320, 'scale', () => actions.scale(), {
      enabled: (state) => objectCount(state) >= 1,
      disabledReason: () => '至少需要 1 个 SDF 对象。',
      hint: '输入 X/Y/Z 缩放系数（>0）；非均匀缩放的 SDF 是近似距离，符号与体积仍正确。',
    }),
    command('cad3d.sdf.offset', '偏移…', 330, 'offset', () => actions.offset(), {
      enabled: (state) => objectCount(state) >= 1,
      disabledReason: () => '至少需要 1 个 SDF 对象。',
      hint: '输入偏移量（米）：正数外扩、负数内缩；替换根节点。',
    }),

    /* ── 网格 ─────────────────────────────────────────────────── */
    command('cad3d.sdf.mesh-preview', '预览网格', 400, 'mesh-preview', () => actions.preview(), {
      enabled: (state) => selected(state) !== null,
      disabledReason: () => '先选中一个 SDF 对象。',
      hint: '用当前分辨率对选中对象做 Dual Contouring，显示近似网格预览（不是 B-rep）。',
    }),
    command('cad3d.sdf.to-mesh', '转为网格对象', 410, 'to-mesh', () => actions.toMesh(), {
      enabled: (state, geo) =>
        selected(state) !== null && isRecord(geo) && geo.loaded === true && geo.busy !== true,
      disabledReason: (state, geo) => {
        if (selected(state) === null) return '先选中一个 SDF 对象。'
        if (!isRecord(geo) || geo.loaded !== true) return '几何文档尚未加载，无法创建网格对象。'
        if (geo.busy === true) return '几何文档正忙，请稍候。'
        return ''
      },
      hint: '把预览网格写成一个文档网格对象（一条 undo）；SDF 树保留，可再次转换。',
    }),

    /* ── 设置 / 树 ───────────────────────────────────────────── */
    command('cad3d.sdf.resolution', '分辨率…', 500, 'resolution', () => actions.resolution(), {
      hint: '设置目标最长轴 cell 数（64–256）与无界树的求解范围；交互预览建议 64–96。',
    }),
    command('cad3d.sdf.select-object', '选择 SDF 对象…', 510, 'select-object', () => actions.selectObject(), {
      enabled: (state) => objectCount(state) >= 1,
      disabledReason: () => '当前没有 SDF 对象。',
      hint: '在会话里的 SDF 对象之间切换；预览/转网格作用在当前选中对象。',
    }),
    command('cad3d.sdf.delete-object', '删除 SDF 对象', 520, 'delete-object', () => actions.deleteObject(), {
      enabled: (state) => selected(state) !== null,
      disabledReason: () => '先选中一个 SDF 对象。',
      hint: '删除当前 SDF 对象（只动客户端会话；已转换的文档网格保留）。',
    }),
  ]
}
