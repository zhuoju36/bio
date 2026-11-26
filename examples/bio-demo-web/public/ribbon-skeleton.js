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
 * **当前未启用（P90 起）**：`app.js` 不再无条件调用 `registerRibbonSkeleton(api)`。
 *
 * 原因有两层：
 *
 *  - 结构工作台/结构插件已经把建模、定义、荷载…的真实命令注册到同一批 tab，
 *    骨架只剩下"还没有真实宿主"的 9 条占位；无条件注册会在 cad-only 下把
 *    结构命令（哪怕只是占位）塞进当前专业界面，正是 P90 要消除的"结构页签
 *    出现在 cad-only"。
 *  - 即便将来再启用，也必须**按 profile 判断**（例如
 *    `profile.clientModules.some((m) => m.id === 'bio-plugin-struct-workbench')`
 *    或 `profile.capabilities.struct === true`），不能回到无条件注册。
 *
 * 接真实命令时怎么改：
 *
 *  - 某条命令由插件实现后，删掉这里对应的占位对象，由插件在 `apply(api)` 里
 *    用 `api.registerRibbonCommand({ id, run, enabled, ... })` 注册**同一个 id**
 *    （`struct.model.member` 等）。id 撞车会直接抛错，正好提醒删占位；
 *  - 全部命令都有真实宿主后，整个文件删除。
 *
 * 这个文件是**浏览器原生 ES 模块**（和 `app.js` 一样不经 TS 编译），所以只
 * 依赖 facade 传进来的 `api`，不 import `bio-ui`。词条从 importmap 里的
 * `@zhuoju36/bio-i18n` 取：分组标题必须在切换语言后能重新求值，字符串在
 * 模块加载时写死会把语言冻结在启动那一刻。
 */

import { registerCatalog, t } from '@zhuoju36/bio-i18n'

/**
 * 骨架占位自己的词条（命名空间 `demo-skeleton`）。
 *
 * 分组键是稳定 id（`group`），这里只提供显示文本；与真实插件共用同一套 id
 * （`members` / `generate`）时，两边会落在**同一个分组**里，标签文字一致。
 * 英文是机翻，逐条 `needs-review`。
 */
export const SKELETON_MESSAGES = {
  'zh-CN': {
    'demo.model.plate': '板',
    'demo.model.wall': '墙',
    'demo.model.copy-story': '标准层复制',
    'demo.model.parametric': '参数化生成',
    'demo.define.floor-group': '楼层分组',
    'demo.define.member-group': '构件组',
    'demo.tools.import-dxf': '导入 DXF…',
    'demo.tools.export': '导出…',
    'demo.tools.ai': 'AI 助手',
    'demo.planned.plate': '框选闭合轮廓生成板单元，支持开洞与板厚编辑（A2 阶段）',
    'demo.planned.wall': '沿轴网或两点绘制剪力墙，自动关联洞口与边缘构件（A2 阶段）',
    'demo.planned.copy-story': '把当前层构件批量复制到指定楼层，保持竖向对齐（A2 阶段）',
    'demo.planned.parametric': '按参数化规则批量生成框架/桁架/网架（后续阶段）',
    'demo.planned.floor-group': '按标高划分楼层分组，供荷载生成与结果统计使用（A3 阶段）',
    'demo.planned.member-group': '创建构件组，供批量选择与生成器（如标准层复制）使用（A3 阶段）',
    'demo.planned.import-dxf': '从 DXF 读取轴网与构件线，作为建模起点（A7 阶段）',
    'demo.planned.export': '导出模型为 DXF/IFC 或文本格式，供其它软件复核（A7 阶段）',
    'demo.planned.ai': '唤起自然语言助手执行建模/查询/解释结果（A7 阶段）',
    'demo.group.members': '构件与板',
    'demo.group.generate': '生成',
    'demo.group.groups': '分组',
    'demo.group.external': '外部',
  },
  'en-US': {
    'demo.model.plate': 'Slab', // needs-review
    'demo.model.wall': 'Wall', // needs-review
    'demo.model.copy-story': 'Copy typical storey', // needs-review
    'demo.model.parametric': 'Parametric generation', // needs-review
    'demo.define.floor-group': 'Storey groups', // needs-review
    'demo.define.member-group': 'Member groups', // needs-review
    'demo.tools.import-dxf': 'Import DXF…', // needs-review
    'demo.tools.export': 'Export…', // needs-review
    'demo.tools.ai': 'AI assistant', // needs-review
    'demo.planned.plate': 'Box-select a closed outline to create slab elements; openings and thickness editing are planned (stage A2)', // needs-review
    'demo.planned.wall': 'Draw shear walls along grids or between two points; openings and boundary elements are linked automatically (stage A2)', // needs-review
    'demo.planned.copy-story': 'Copy the current storey members to a target storey, keeping vertical alignment (stage A2)', // needs-review
    'demo.planned.parametric': 'Generate frames/trusses/space grids from parametric rules (later stage)', // needs-review
    'demo.planned.floor-group': 'Split storey groups by elevation for load generation and result summaries (stage A3)', // needs-review
    'demo.planned.member-group': 'Create member groups for batch selection and generators such as typical-storey copy (stage A3)', // needs-review
    'demo.planned.import-dxf': 'Read grids and member lines from DXF as a modelling start point (stage A7)', // needs-review
    'demo.planned.export': 'Export the model as DXF/IFC or text for review in other software (stage A7)', // needs-review
    'demo.planned.ai': 'Open the natural-language assistant for modelling, queries and result explanations (stage A7)', // needs-review
    'demo.group.members': 'Members & Slabs', // needs-review
    'demo.group.generate': 'Generate', // needs-review
    'demo.group.groups': 'Groups', // needs-review
    'demo.group.external': 'External', // needs-review
  },
}

registerCatalog('demo-skeleton', SKELETON_MESSAGES)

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
    id: 'struct.model.plate',
    title: () => t('demo.model.plate'),
    tab: 'model',
    group: 'members',
    groupLabel: () => t('demo.group.members'),
    order: 11,
    icon: ICONS.plate,
    planned: () => t('demo.planned.plate'),
  },
  {
    id: 'struct.model.wall',
    title: () => t('demo.model.wall'),
    tab: 'model',
    group: 'members',
    groupLabel: () => t('demo.group.members'),
    order: 12,
    icon: ICONS.wall,
    planned: () => t('demo.planned.wall'),
  },
  {
    id: 'struct.model.copy-story',
    title: () => t('demo.model.copy-story'),
    tab: 'model',
    group: 'generate',
    groupLabel: () => t('demo.group.generate'),
    order: 31,
    size: 'small',
    icon: ICONS.copy,
    planned: () => t('demo.planned.copy-story'),
  },
  {
    id: 'struct.model.parametric',
    title: () => t('demo.model.parametric'),
    tab: 'model',
    group: 'generate',
    groupLabel: () => t('demo.group.generate'),
    order: 32,
    size: 'small',
    icon: ICONS.parametric,
    planned: () => t('demo.planned.parametric'),
  },

  // ── 定义 ──────────────────────────────────────────────────
  {
    id: 'struct.define.floor-group',
    title: () => t('demo.define.floor-group'),
    tab: 'define',
    group: 'groups',
    groupLabel: () => t('demo.group.groups'),
    order: 30,
    size: 'small',
    icon: ICONS.groups,
    planned: () => t('demo.planned.floor-group'),
  },
  {
    id: 'struct.define.member-group',
    title: () => t('demo.define.member-group'),
    tab: 'define',
    group: 'groups',
    groupLabel: () => t('demo.group.groups'),
    order: 31,
    size: 'small',
    icon: ICONS.groups,
    planned: () => t('demo.planned.member-group'),
  },

  // ── 荷载 ──────────────────────────────────────────────────

  // ── 分析 ──────────────────────────────────────────────────

  // ── 结果 ──────────────────────────────────────────────────

  // ── 工具 ──────────────────────────────────────────────────
  {
    id: 'struct.tools.import-dxf',
    title: () => t('demo.tools.import-dxf'),
    tab: 'tools',
    group: 'external',
    groupLabel: () => t('demo.group.external'),
    order: 10,
    icon: ICONS.import,
    planned: () => t('demo.planned.import-dxf'),
  },
  {
    id: 'struct.tools.export',
    title: () => t('demo.tools.export'),
    tab: 'tools',
    group: 'external',
    groupLabel: () => t('demo.group.external'),
    order: 11,
    icon: ICONS.export,
    planned: () => t('demo.planned.export'),
  },
  {
    id: 'struct.tools.ai',
    title: () => t('demo.tools.ai'),
    tab: 'tools',
    group: 'external',
    groupLabel: () => t('demo.group.external'),
    order: 21,
    icon: ICONS.ai,
    planned: () => t('demo.planned.ai'),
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
