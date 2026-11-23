/**
 * 功能区**骨架占位命令**——只描述"将来会有什么"，不实现任何建模/定义/荷载逻辑。
 *
 * 为什么单独一个文件（而不是塞进 app.js 或平台包）：
 *
 *  - 这些是**演示/占位**内容，不是平台机制。平台的 `bio-ui` 只提供
 *    `createRibbon` 与 `shell.registerRibbonCommand`，一行业务命令都不该有；
 *  - 用户裁决是"先把界面框架做好、功能陆续补充"。占位按钮让路线图可见：
 *    每个 `planned` 文案就是后续任务的验收目标（阶段编号 A2–A7 与
 *    `docs/adr/` 的路线一致）。
 *
 * 接真实命令时怎么改：
 *
 *  - 某条命令由插件实现后，删掉这里对应的占位对象，由插件在 `apply(api)` 里
 *    用 `api.registerRibbonCommand({ id, run, enabled, ... })` 注册**同一个 id**
 *    （`struct.model.member` 等）。id 撞车会直接抛错，正好提醒删占位；
 *  - 全部命令都有真实宿主后，整个文件连同 `app.js` 里的
 *    `registerRibbonSkeleton(api)` 一起删除。
 *
 * 这个文件是**浏览器原生 ES 模块**（和 `app.js` 一样不经 TS 编译），所以只
 * 依赖 facade 传进来的 `api`，不 import `bio-ui`。
 */

/**
 * 24×24 的 Inline SVG：`currentColor` 描边，颜色跟着按钮态（正常/悬停/禁用）走。
 *
 * @param {string} body SVG 内部路径（不能带 `<svg>` 外壳）。
 * @returns {string} 完整的 Inline SVG 字符串（`RibbonCommand.icon` 的形态）。
 */
const svg = (body) =>
  '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" ' +
  'stroke="currentColor" stroke-width="1.6" stroke-linecap="round" ' +
  `stroke-linejoin="round" aria-hidden="true">${body}</svg>`

/** 图标库：按"操作语义"取，而不是每个按钮画一张独一无二的图。 */
const ICONS = {
  member: svg('<path d="M3 18h18M6 18V9m12 9V9M6 9h12"/>'),
  plate: svg('<path d="M4 5h16v14H4zM4 5l16 14M4 19L20 5"/>'),
  wall: svg('<path d="M4 20V5h16v15M4 10h16M4 15h16M8 5v5m4-5v5m4-5v5"/>'),
  node: svg('<circle cx="12" cy="12" r="3"/><path d="M12 2v7M12 15v7M2 12h7M15 12h7"/>'),
  support: svg('<path d="M12 4v8M5 20l7-8 7 8M4 20h16"/>'),
  grid: svg('<path d="M4 4h16v16H4zM4 9h16M4 14h16M9 4v16M14 4v16"/>'),
  copy: svg('<rect x="8" y="8" width="12" height="12"/><path d="M4 16V4h12"/>'),
  parametric: svg(
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="9" cy="6" r="2"/>' +
      '<circle cx="15" cy="12" r="2"/><circle cx="7" cy="18" r="2"/>',
  ),
  material: svg('<path d="M12 3l8 5v8l-8 5-8-5V8z"/><path d="M4 8l8 5 8-5M12 13v8"/>'),
  library: svg('<path d="M5 4h4v16H5zM11 4h4v16h-4zM17 5l3 14"/>'),
  section: svg('<path d="M4 6h16v12H4zM4 12h16M8 6v6"/>'),
  groups: svg('<path d="M4 20h16M4 15h16M4 10h16M4 5h16"/>'),
  load: svg('<path d="M12 3v14M7 12l5 5 5-5M4 21h16"/>'),
  unload: svg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
  solve: svg('<path d="M8 5l11 7-11 7z"/>'),
  staged: svg('<path d="M5 5l8 7-8 7z"/><path d="M14 5l8 7-8 7z"/>'),
  settings: svg(
    '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3' +
      'M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>',
  ),
  check: svg('<path d="M4 12l5 6L20 5"/>'),
  balance: svg('<path d="M12 3v18M4 7h16M7 7l-3 7h6zM17 7l-3 7h6z"/>'),
  deformation: svg('<path d="M3 17c4-10 14-10 18 0"/>'),
  moment: svg('<path d="M3 12c2-7 5-7 7 0s5 7 7 0 4 0 4 0"/>'),
  shear: svg('<path d="M4 8h16M4 16h16M12 8v8M9 11l3 3 3-3"/>'),
  axial: svg('<path d="M12 4v16M7 9l5-5 5 5M7 15l5 5 5-5"/>'),
  stress: svg(
    '<path d="M4 6h16M4 12h16M4 18h16"/><circle cx="8" cy="6" r="1.6"/>' +
      '<circle cx="12" cy="12" r="1.6"/><circle cx="16" cy="18" r="1.6"/>',
  ),
  table: svg('<path d="M4 5h16v14H4zM4 10h16M4 15h16M10 5v14"/>'),
  report: svg('<path d="M6 3h9l3 3v15H6zM9 12h6M9 16h6M9 8h3"/>'),
  display: svg('<path d="M12 5l8 7-8 7-8-7zM4 12h16"/>'),
  loadShow: svg('<path d="M4 18h16M6 4h12M9 6l3 3 3-3"/>'),
  label: svg('<path d="M4 6h10l6 6-6 6H4z"/><circle cx="8" cy="12" r="1"/>'),
  plane: svg('<path d="M3 9l9-5 9 5-9 5zM3 9v6l9 5 9-5V9"/>'),
  perspective: svg('<path d="M4 20h16L15 4H9zM8 20l2-16M16 20l-2-16"/>'),
  elevation: svg('<path d="M4 20V6h16v14M4 12h16"/>'),
  plan: svg('<path d="M4 4h16v16H4zM9 9h6v6H9z"/>'),
  zoom: svg('<circle cx="10" cy="10" r="5"/><path d="M14 14l6 6M8 10h4M10 8v4"/>'),
  import: svg('<path d="M12 3v12M7 10l5 5 5-5M4 21h16"/>'),
  export: svg('<path d="M12 15V3M7 8l5-5 5 5M4 21h16"/>'),
  ai: svg('<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>'),
}

/**
 * 骨架命令清单（全部是占位）。
 *
 * 字段与 `packages/bio-ui/src/ribbon.ts` 的 `RibbonCommand` 一一对应；没有
 * `run` 的条目就是占位按钮：禁用、显示在界面上、tooltip 是 `规划中：<planned>`。
 *
 * 选项卡：model 建模 / define 定义 / load 荷载 / analysis 分析 /
 *         result 结果 / view 视图 / tools 工具。
 */
export const RIBBON_SKELETON_COMMANDS = [
  // ── 建模 ──────────────────────────────────────────────────
  {
    id: 'struct.model.member',
    title: '构件',
    tab: 'model',
    group: '构件与板',
    order: 10,
    icon: ICONS.member,
    planned: '在 3D 中点击两点创建梁/柱，并指定截面与材料（A2 阶段）',
  },
  {
    id: 'struct.model.plate',
    title: '板',
    tab: 'model',
    group: '构件与板',
    order: 11,
    icon: ICONS.plate,
    planned: '框选闭合轮廓生成板单元，支持开洞与板厚编辑（A2 阶段）',
  },
  {
    id: 'struct.model.wall',
    title: '墙',
    tab: 'model',
    group: '构件与板',
    order: 12,
    icon: ICONS.wall,
    planned: '沿轴网或两点绘制剪力墙，自动关联洞口与边缘构件（A2 阶段）',
  },
  {
    id: 'struct.model.node',
    title: '结点',
    tab: 'model',
    group: '结点与支座',
    order: 20,
    icon: ICONS.node,
    planned: '在 3D 中放置结点，作为支座或集中荷载的作用点（A2 阶段）',
  },
  {
    id: 'struct.model.support',
    title: '支座',
    tab: 'model',
    group: '结点与支座',
    order: 21,
    icon: ICONS.support,
    planned: '为选中结点施加固定/铰接/弹簧支座，并显示约束符号（A2 阶段）',
  },
  {
    id: 'struct.model.grid',
    title: '轴网生成',
    tab: 'model',
    group: '生成',
    order: 30,
    icon: ICONS.grid,
    planned: '按开间/进深参数生成正交轴网，作为建模与出图的基准（A2 阶段）',
  },
  {
    id: 'struct.model.copy-story',
    title: '标准层复制',
    tab: 'model',
    group: '生成',
    order: 31,
    size: 'small',
    icon: ICONS.copy,
    planned: '把当前层构件批量复制到指定楼层，保持竖向对齐（A2 阶段）',
  },
  {
    id: 'struct.model.parametric',
    title: '参数化生成',
    tab: 'model',
    group: '生成',
    order: 32,
    size: 'small',
    icon: ICONS.parametric,
    planned: '按参数化规则批量生成框架/桁架/网架（后续阶段）',
  },

  // ── 定义 ──────────────────────────────────────────────────
  {
    id: 'struct.define.material',
    title: '材料…',
    tab: 'define',
    group: '材料',
    order: 10,
    icon: ICONS.material,
    planned: '编辑选中构件的材料与强度等级，对话框沿用非模态窗口（A3 阶段）',
  },
  {
    id: 'struct.define.material-library',
    title: '材料库…',
    tab: 'define',
    group: '材料',
    order: 11,
    icon: ICONS.library,
    planned: '浏览并引用规范材料库（混凝土/钢材/砌体）（A3 阶段）',
  },
  {
    id: 'struct.define.section',
    title: '截面…',
    tab: 'define',
    group: '截面',
    order: 20,
    icon: ICONS.section,
    planned: '编辑截面尺寸与截面特性（面积/惯性矩/扭转常数）（A3 阶段）',
  },
  {
    id: 'struct.define.section-library',
    title: '截面库…',
    tab: 'define',
    group: '截面',
    order: 21,
    icon: ICONS.library,
    planned: '从型钢/混凝土/钢管库中选择截面并建立引用（A3 阶段）',
  },
  {
    id: 'struct.define.floor-group',
    title: '楼层分组',
    tab: 'define',
    group: '分组',
    order: 30,
    size: 'small',
    icon: ICONS.groups,
    planned: '按标高划分楼层分组，供荷载生成与结果统计使用（A3 阶段）',
  },
  {
    id: 'struct.define.member-group',
    title: '构件组',
    tab: 'define',
    group: '分组',
    order: 31,
    size: 'small',
    icon: ICONS.groups,
    planned: '创建构件组，供批量选择与生成器（如标准层复制）使用（A3 阶段）',
  },

  // ── 荷载 ──────────────────────────────────────────────────
  {
    id: 'struct.load.style',
    title: '荷载样式…',
    tab: 'load',
    group: '荷载定义',
    order: 10,
    icon: ICONS.load,
    planned: '定义恒/活/风/地震等荷载样式及其分项系数（A4 阶段）',
  },
  {
    id: 'struct.load.case',
    title: '工况…',
    tab: 'load',
    group: '荷载定义',
    order: 11,
    icon: ICONS.load,
    planned: '定义荷载工况（自重/活载/风/地震）及组合系数（A4 阶段）',
  },
  {
    id: 'struct.load.combination',
    title: '组合…',
    tab: 'load',
    group: '荷载定义',
    order: 12,
    icon: ICONS.groups,
    planned: '手动编辑荷载组合（基本组合/标准组合/准永久组合）（A4 阶段）',
  },
  {
    id: 'struct.load.generate-combinations',
    title: '生成组合',
    tab: 'load',
    group: '荷载定义',
    order: 13,
    size: 'small',
    icon: ICONS.settings,
    planned: '按《荷载规范》自动生成荷载组合（A4 阶段）',
  },
  {
    id: 'struct.load.apply',
    title: '施加荷载',
    tab: 'load',
    group: '施加',
    order: 20,
    icon: ICONS.load,
    planned: '在构件/板/结点上施加分布或集中荷载（A4 阶段）',
  },
  {
    id: 'struct.load.remove',
    title: '删除荷载',
    tab: 'load',
    group: '施加',
    order: 21,
    icon: ICONS.unload,
    planned: '删除选中对象上的荷载，并同步更新荷载统计（A4 阶段）',
  },

  // ── 分析 ──────────────────────────────────────────────────
  {
    id: 'struct.analysis.solve',
    title: '求解',
    tab: 'analysis',
    group: '求解',
    order: 10,
    icon: ICONS.solve,
    planned: '运行线弹性/二阶分析（快捷入口，保留 F5）（A5 阶段）',
    shortcut: 'F5',
  },
  {
    id: 'struct.analysis.solve-staged',
    title: '逐阶段求解',
    tab: 'analysis',
    group: '求解',
    order: 11,
    icon: ICONS.staged,
    planned: '按施工阶段逐步求解，输出各阶段内力（A5 阶段）',
  },
  {
    id: 'struct.analysis.settings',
    title: '求解设置…',
    tab: 'analysis',
    group: '求解',
    order: 12,
    size: 'small',
    icon: ICONS.settings,
    planned: '设置求解器类型、收敛准则与并行度（A5 阶段）',
  },
  {
    id: 'struct.analysis.model-check',
    title: '模型检查',
    tab: 'analysis',
    group: '检查',
    order: 20,
    icon: ICONS.check,
    planned: '检查悬空结点、重复构件、零长度单元与材料缺失（A5 阶段）',
  },
  {
    id: 'struct.analysis.balance-check',
    title: '平衡校核',
    tab: 'analysis',
    group: '检查',
    order: 21,
    icon: ICONS.balance,
    planned: '核对总荷载与支座反力的平衡，作为结果可信度的第一道闸（A5 阶段）',
  },

  // ── 结果 ──────────────────────────────────────────────────
  {
    id: 'struct.result.deformation',
    title: '变形',
    tab: 'result',
    group: '显示',
    order: 10,
    icon: ICONS.deformation,
    planned: '在画布上显示变形图（含最大位移与所在位置）（A6 阶段）',
  },
  {
    id: 'struct.result.moment',
    title: '弯矩',
    tab: 'result',
    group: '显示',
    order: 11,
    icon: ICONS.moment,
    planned: '在画布上显示弯矩图，支持逐构件/逐荷载工况（A6 阶段）',
  },
  {
    id: 'struct.result.shear',
    title: '剪力',
    tab: 'result',
    group: '显示',
    order: 12,
    icon: ICONS.shear,
    planned: '在画布上显示剪力图（A6 阶段）',
  },
  {
    id: 'struct.result.axial',
    title: '轴力',
    tab: 'result',
    group: '显示',
    order: 13,
    icon: ICONS.axial,
    planned: '在画布上显示轴力图（A6 阶段）',
  },
  {
    id: 'struct.result.stress',
    title: '应力',
    tab: 'result',
    group: '显示',
    order: 14,
    icon: ICONS.stress,
    planned: '在画布上显示应力云图/等值线（A6 阶段）',
  },
  {
    id: 'struct.result.table',
    title: '结果表',
    tab: 'result',
    group: '输出',
    order: 20,
    icon: ICONS.table,
    planned: '在底栏打开当前分析结果的表格视图（A6 阶段）',
  },
  {
    id: 'struct.result.report',
    title: '报告…',
    tab: 'result',
    group: '输出',
    order: 21,
    icon: ICONS.report,
    planned: '按模板生成计算书/超限报告初稿（A7 阶段）',
  },

  // ── 视图 ──────────────────────────────────────────────────
  {
    id: 'struct.view.display-mode',
    title: '显示模式',
    tab: 'view',
    group: '显示',
    order: 10,
    size: 'small',
    icon: ICONS.display,
    planned: '在点线/实体显示之间切换（视口已具备，待挂到功能区按钮）',
  },
  {
    id: 'struct.view.loads',
    title: '显示荷载',
    tab: 'view',
    group: '显示',
    order: 11,
    size: 'small',
    icon: ICONS.loadShow,
    planned: '切换荷载箭头/数值的显示（后续阶段）',
  },
  {
    id: 'struct.view.labels',
    title: '显示标签',
    tab: 'view',
    group: '显示',
    order: 12,
    size: 'small',
    icon: ICONS.label,
    planned: '切换构件编号与截面标签（后续阶段）',
  },
  {
    id: 'struct.view.supports',
    title: '显示支座',
    tab: 'view',
    group: '显示',
    order: 13,
    size: 'small',
    icon: ICONS.support,
    planned: '切换支座约束符号的显示（后续阶段）',
  },
  {
    id: 'struct.view.grid',
    title: '网格',
    tab: 'view',
    group: '显示',
    order: 14,
    size: 'small',
    icon: ICONS.grid,
    planned: '显示/隐藏工作平面网格（后续阶段）',
  },
  {
    id: 'struct.view.perspective',
    title: '透视',
    tab: 'view',
    group: '视图',
    order: 20,
    size: 'small',
    icon: ICONS.perspective,
    planned: '切换到透视投影，便于观察空间关系（后续阶段）',
  },
  {
    id: 'struct.view.elevation',
    title: '立面',
    tab: 'view',
    group: '视图',
    order: 21,
    size: 'small',
    icon: ICONS.elevation,
    planned: '切换到正立面投影，配合轴网出图（后续阶段）',
  },
  {
    id: 'struct.view.plan',
    title: '平面',
    tab: 'view',
    group: '视图',
    order: 22,
    size: 'small',
    icon: ICONS.plan,
    planned: '切换到平面投影（后续阶段）',
  },
  {
    id: 'struct.view.zoom-fit',
    title: '缩放到全部',
    tab: 'view',
    group: '视图',
    order: 23,
    size: 'small',
    icon: ICONS.zoom,
    planned: '缩放视图以显示整个模型（视口已有能力，待接入）',
  },
  {
    id: 'struct.view.work-plane',
    title: '工作平面',
    tab: 'view',
    group: '视图',
    order: 24,
    size: 'small',
    icon: ICONS.plane,
    planned: '显示/切换工作平面，约束 3D 中的绘制方向（后续阶段）',
  },

  // ── 工具 ──────────────────────────────────────────────────
  {
    id: 'struct.tools.import-dxf',
    title: '导入 DXF…',
    tab: 'tools',
    group: '外部',
    order: 10,
    icon: ICONS.import,
    planned: '从 DXF 读取轴网与构件线，作为建模起点（A7 阶段）',
  },
  {
    id: 'struct.tools.export',
    title: '导出…',
    tab: 'tools',
    group: '外部',
    order: 11,
    icon: ICONS.export,
    planned: '导出模型为 DXF/IFC 或文本格式，供其它软件复核（A7 阶段）',
  },
  {
    id: 'struct.tools.ai',
    title: 'AI 助手',
    tab: 'tools',
    group: '外部',
    order: 21,
    icon: ICONS.ai,
    planned: '唤起自然语言助手执行建模/查询/解释结果（A7 阶段）',
  },
]

/**
 * 把骨架占位命令注册到宿主的功能区。
 *
 * @param {{ registerRibbonCommand: (command: object) => () => void }} api
 *        应用传给客户端插件的 facade（与 app.js 里的一致）。
 * @returns {() => void} 注销全部占位命令（演示页里不需要调用，留作测试/切换用）。
 */
export function registerRibbonSkeleton(api) {
  if (!api || typeof api.registerRibbonCommand !== 'function') {
    // 老宿主没有功能区：不抛错，只说明跳过了什么（不静默降级）
    console.warn('[bio] 当前宿主没有功能区（registerRibbonCommand），已跳过骨架占位命令')
    return () => {}
  }
  const offs = RIBBON_SKELETON_COMMANDS.map((command) => api.registerRibbonCommand(command))
  return () => {
    for (const off of offs) {
      try {
        off()
      } catch (error) {
        console.error('[bio] 注销骨架占位命令失败', error)
      }
    }
  }
}
