/**
 * 三维 CAD 的 **Ribbon 布局**（P213）：标签页 / 分组 / 组内顺序的**唯一权威**。
 *
 * 为什么把布局从各命令表里抽出来：
 *
 *  - 命令表（`commands.js` / `geo-*-commands.js`）关心的是"这条命令做什么、
 *    什么时候能点"，它们最初都挂在「建模 → 几何」一页里，布局只是顺带的字段；
 *  - 页面重排一次就要改十几个文件里的 `tab`/`group`/`order`，而且没有任何
 *    地方能回答"一张表里到底有多少条命令、每条在哪一页"——漏一条、重复一条
 *    都不会被立刻发现。
 *
 * 所以这里用一张**声明式**表描述整个 CAD 功能区（228 条命令 = 225 条 CAD 命令
 * + 3 条宿主命令），`index.js` 在注册前用 {@link applyCadRibbonLayout} 覆盖
 * 命令描述符上的布局字段。命令对象本身（enabled / run / hint）不变，旧命令表
 * 的单测也就不受布局调整影响。
 *
 * **不变量**（`test/ribbon-layout.test.js` 钉住）：
 *  1. 命令 id 全局唯一，每条只属于一个组；
 *  2. 页签顺序固定：文件 → 编辑 → 管理 → 视图 → 曲线 → 曲面 → 实体 → 网格 →
 *     SDF → 注释 → 变换 → 工具；
 *  3. 组标题/组顺序按产品定义；组内顺序尽量沿用命令表原有 order。
 *
 * 宿主命令（`bio.*`）由 `examples/bio-demo-web/public/app.js` 注册，不经过
 * CAD 插件；它们列在这里是为了让命令总数可核对，`host: true` 的条目
 * 只参与校验，不会被 {@link applyCadRibbonLayout} 覆盖。
 */

import { t } from './i18n.js'

/**
 * 新页签（平台自带 文件/视图/工具，其余由 CAD 插件注册）。
 *
 * `order` 与 `bio-ui` 平台页签的 order 一起决定显示顺序：
 * 文件(10) → 编辑(15) → 视图(80) → 曲线(85) → 曲面(86) → 实体(87) →
 * 网格(88) → SDF(88.5) → 注释(89) → 变换(90) → 工具(1000)。数值留出空隙，
 * 以后插入新页签不必重排既有页签；SDF 排在网格之后是产品顺序要求。
 *
 * 「注释」页（P217）已有 4 组/7 条命令，不再声明 `empty`；`bio-ui` 的空态
 * 能力仍保留给其它 profile 的页签。
 */
export const CAD_RIBBON_TABS = [
  { id: 'edit', title: () => t('cad3d.ribbon.tab.edit'), order: 15 },
  { id: 'manage', title: () => t('cad3d.ribbon.tab.manage'), order: 16 },
  { id: 'curve', title: () => t('cad3d.ribbon.tab.curve'), order: 85 },
  { id: 'surface', title: () => t('cad3d.ribbon.tab.surface'), order: 86 },
  { id: 'solid', title: () => t('cad3d.ribbon.tab.solid'), order: 87 },
  { id: 'mesh', title: () => t('cad3d.ribbon.tab.mesh'), order: 88 },
  { id: 'sdf', title: 'SDF', order: 88.5 },
  { id: 'annotate', title: () => t('cad3d.ribbon.tab.annotate'), order: 89 },
  { id: 'transform', title: () => t('cad3d.ribbon.tab.transform'), order: 90 },
]

/**
 * 布局表：按**页签 → 组 → 命令**的阅读顺序声明，`order` 在组内递增。
 *
 * 组顺序由 `bio-ui` 的"组内最小 order"决定，因此每组给一个 100 起步的
 * 基址、组内每命令 +10，就能同时表达"组顺序"和"组内顺序"。
 * 文件页与宿主共用组：`file` 组的「新建」是宿主命令（order 5），
 * `system` 组是宿主的两条系统命令（设置 80 / 切换 Bundle 90），这里只列
 * CAD 命令；主题也是宿主注册的系统组小按钮。
 */
const LAYOUT = [
  /* ── 文件 ─────────────────────────────────────────────────── */
  {
    tab: 'file',
    group: 'file',
    groupLabel: () => t('cad3d.ribbon.group.file'),
    // 与宿主「新建」(order 5) 同组：CAD 的新建/打开/保存排在它后面。
    base: 0,
    commands: [
      'cad3d.geo.open',
      'cad3d.geo.save',
      'cad3d.geo.save-as',
      // 小「新建」按钮（P302 用户要求）：命令保留给命令行，功能区不再显示。
      'cad3d.geo.new',
    ],
  },
  {
    tab: 'file',
    group: 'cad3d-exchange',
    groupLabel: () => t('cad3d.ribbon.group.exchange'),
    // 宿主「系统」组从 order 80 起，交换组基址（40）仍落在它之前。
    base: 40,
    commands: [
      'cad3d.import.step',
      'cad3d.export.step',
      'cad3d.geo.import-3dm',
      'cad3d.geo.export-3dm',
      'cad3d.geo.import-dxf',
      'cad3d.geo.export-dxf',
    ],
  },

  /* ── 编辑 ─────────────────────────────────────────────────── */
  {
    tab: 'edit',
    group: 'cad3d-select',
    groupLabel: () => t('cad3d.ribbon.group.select'),
    commands: [
      'cad3d.edit.select-all',
      'cad3d.edit.select-invert',
      'cad3d.edit.select-none',
      'cad3d.select.filter',
      'cad3d.select.by-layer',
      'cad3d.select.by-type',
      'cad3d.select.subobject',
    ],
  },
  {
    tab: 'edit',
    group: 'cad3d-clipboard',
    groupLabel: () => t('cad3d.ribbon.group.clipboard'),
    commands: [
      'cad3d.edit.copy-clipboard',
      'cad3d.edit.cut-clipboard',
      'cad3d.edit.paste-clipboard',
      'cad3d.edit.clipboard-clear',
    ],
  },
  {
    tab: 'edit',
    group: 'cad3d-modify',
    groupLabel: () => t('cad3d.ribbon.group.modify'),
    commands: ['cad3d.geo.delete'],
  },
  {
    tab: 'edit',
    group: 'cad3d-history',
    groupLabel: () => t('cad3d.ribbon.group.history'),
    commands: ['cad3d.geo.undo', 'cad3d.geo.redo'],
  },
  {
    tab: 'edit',
    group: 'cad3d-controlpoints',
    groupLabel: () => t('cad3d.ribbon.group.controlpoints'),
    commands: [
      'cad3d.controlpoints.on',
      'cad3d.controlpoints.off',
      'cad3d.controlpoints.toggle',
      'cad3d.controlpoints.move',
      'cad3d.controlpoints.insert',
      'cad3d.controlpoints.delete',
    ],
  },
  {
    tab: 'edit',
    group: 'cad3d-snap',
    groupLabel: () => t('cad3d.ribbon.group.snap'),
    commands: [
      'cad3d.snap.toggle',
      'cad3d.snap.settings',
      'cad3d.snap.oneshot',
      'cad3d.snap.grid',
    ],
  },

  /* ── 管理（P302）：图层 / 编组 / 块 ─────────────────────────
   *
   * 为什么单独成页：这三组都是"对文档结构做管理"的动作，散在编辑页时
   * 与"改几何"混在一起；拆出来以后编辑页只剩选择/剪贴板/修改/历史/
   * 控制点/捕捉，管理页按对象类型排列。命令 id 与语义都不变。
   */
  {
    tab: 'manage',
    group: 'cad3d-group',
    groupLabel: () => t('cad3d.ribbon.group.group'),
    commands: ['cad3d.edit.group', 'cad3d.edit.ungroup', 'cad3d.edit.select-group'],
  },
  {
    tab: 'manage',
    group: 'cad3d-selection-set',
    groupLabel: () => t('cad3d.ribbon.group.selection-set'),
    commands: [
      'cad3d.edit.selection-set-save',
      'cad3d.edit.selection-set-restore',
      'cad3d.edit.selection-set-manager',
    ],
  },
  {
    tab: 'manage',
    group: 'cad3d-block',
    groupLabel: () => t('cad3d.ribbon.group.block'),
    commands: [
      'cad3d.block.create',
      'cad3d.block.insert',
      'cad3d.block.explode',
      'cad3d.block.edit',
      // P251/B3：块定义编辑（打开临时文档/保存回定义/取消）。
      'cad3d.block.editDefinition',
      'cad3d.block.saveEdit',
      'cad3d.block.cancelEdit',
    ],
  },
  {
    tab: 'manage',
    group: 'cad3d-layer',
    groupLabel: () => t('cad3d.ribbon.group.layer'),
    commands: [
      'cad3d.geo.layer-new',
      'cad3d.geo.layer-rename',
      'cad3d.geo.layer-color',
      'cad3d.geo.layer-current',
      'cad3d.geo.layer-delete',
      'cad3d.geo.assign-layer',
    ],
  },

  /* ── 视图 ─────────────────────────────────────────────────── */
  {
    tab: 'view',
    group: 'cad3d-view',
    groupLabel: () => t('cad3d.ribbon.group.view'),
    commands: [
      'cad3d.view.zoom-extents',
      'cad3d.view.fit',
      'cad3d.view.top',
      'cad3d.view.front',
      'cad3d.view.right',
      'cad3d.view.screenshot',
    ],
  },
  {
    tab: 'view',
    group: 'cad3d-view-named',
    groupLabel: () => t('cad3d.ribbon.group.view-named'),
    commands: ['cad3d.view.save', 'cad3d.view.manage', 'cad3d.view.list'],
  },
  {
    tab: 'view',
    group: 'cad3d-view-display',
    groupLabel: () => t('cad3d.ribbon.group.view-display'),
    commands: ['cad3d.view.display', 'cad3d.view.section', 'cad3d.view.zebra'],
  },
  {
    tab: 'view',
    group: 'cad3d-visibility',
    groupLabel: () => t('cad3d.ribbon.group.visibility'),
    // P302：隐藏/隔离/显示全部/显示选中从编辑页移到视图页，单独一组。
    commands: [
      'cad3d.edit.hide',
      'cad3d.edit.isolate',
      'cad3d.edit.show-all',
      'cad3d.edit.show-selected',
    ],
  },
  {
    tab: 'view',
    group: 'cad3d-cplane',
    groupLabel: () => t('cad3d.ribbon.group.cplane'),
    commands: [
      'cad3d.cplane.world',
      'cad3d.cplane.top',
      'cad3d.cplane.front',
      'cad3d.cplane.right',
      'cad3d.cplane.reset',
      'cad3d.cplane.set',
      'cad3d.cplane.save',
      'cad3d.cplane.manage',
      'cad3d.cplane.list',
    ],
  },

  /* ── 曲线 ─────────────────────────────────────────────────── */
  {
    tab: 'curve',
    group: 'cad3d-curve-create',
    groupLabel: () => t('cad3d.ribbon.group.curve-create'),
    commands: [
      // P267：曲线创建全部改为交互式（点击/坐标取点，不要求先建点对象）；
      // “先建点再选点”的旧 line/polyline 命令已从命令表移除。
      'cad3d.draw.line',
      'cad3d.draw.polyline',
      'cad3d.geo.point',
      'cad3d.geo.circle',
      'cad3d.geo.arc',
      'cad3d.geo.ellipse',
      'cad3d.geo.spline',
      'cad3d.geo.nurbs',
    ],
  },
  {
    tab: 'curve',
    group: 'cad3d-curve-edit',
    groupLabel: () => t('cad3d.ribbon.group.curve-edit'),
    commands: [
      'cad3d.geo.curve-offset',
      'cad3d.geo.curve-trim',
      'cad3d.geo.curve-split',
      'cad3d.geo.curve-intersect',
      'cad3d.geo.curve-divide',
      'cad3d.geo.curve-divide-distance',
      'cad3d.geo.curve-extend',
      'cad3d.geo.join',
      'cad3d.geo.project-to-curve',
      'cad3d.geo.nurbs-weight',
      'cad3d.geo.nurbs-info',
      'cad3d.nurbs.insert-knot',
      'cad3d.nurbs.remove-knot',
    ],
  },

  /* ── 曲面（P238/Rhino 对齐：4 个可见分组 + 隐藏兼容/内部命令）── */
  {
    tab: 'surface',
    group: 'cad3d-surface-create',
    groupLabel: () => t('cad3d.ribbon.group.surface-create'),
    commands: [
      'cad3d.surface.planar',
      'cad3d.surface.extrude',
      'cad3d.surface.revolve',
      'cad3d.surface.loft',
      'cad3d.surface.sweep',
      'cad3d.surface.sweep2',
      'cad3d.surface.patch',
      'cad3d.surface.edge-srf',
      'cad3d.surface.nurbs',
      'cad3d.surface.network',
      'cad3d.surface.network-srf',
    ],
    hiddenCommands: ['cad3d.surface.network-srf'],
  },
  {
    tab: 'surface',
    group: 'cad3d-surface-legacy',
    groupLabel: () => t('cad3d.ribbon.group.surface-legacy'),
    // 旧的点选建面命令仅保留命令行/兼容注册，不再占 Ribbon 空间。
    hidden: true,
    commands: [
      'cad3d.geo.surface',
      'cad3d.geo.extrude-surface',
      'cad3d.geo.revolve-surface',
      'cad3d.geo.loft-surface',
      'cad3d.geo.sweep-surface',
      'cad3d.geo.patch-surface',
    ],
  },
  {
    tab: 'surface',
    group: 'cad3d-surface-edit',
    groupLabel: () => t('cad3d.ribbon.group.surface-edit'),
    commands: [
      'cad3d.surface.join',
      'cad3d.surface.trim-curve',
      'cad3d.surface.split',
      'cad3d.surface.extend',
      'cad3d.surface.untrim',
      'cad3d.surface.extract-face',
      'cad3d.surface.explode',
      'cad3d.surface.offset-srf',
      'cad3d.surface.shell',
      'cad3d.surface.flip',
      'cad3d.surface.seam',
      'cad3d.surface.rebuild',
      // 内部临时内核态 / 缓存刷新 / 颜色清理命令保留注册但不在 Ribbon 干扰主流程。
      'cad3d.surface.sew',
      'cad3d.surface.trim',
      'cad3d.surface.polysurface',
      'cad3d.surface.polysurface-rebuild',
      'cad3d.surface.face-color-clear',
    ],
    hiddenCommands: [
      'cad3d.surface.sew',
      'cad3d.surface.trim',
      'cad3d.surface.polysurface',
      'cad3d.surface.polysurface-rebuild',
      'cad3d.surface.face-color-clear',
    ],
  },
  {
    tab: 'surface',
    group: 'cad3d-surface-advanced',
    groupLabel: () => t('cad3d.ribbon.group.surface-advanced'),
    commands: [
      'cad3d.surface.blend',
      'cad3d.surface.match',
      'cad3d.surface.control-pole-edit',
      // 尚未在内核绑定或已被新入口替代的占位命令隐藏，避免功能区铺满灰显。
      'cad3d.surface.fillet-srf',
      'cad3d.surface.match-srf',
      'cad3d.surface.fillet-edge',
      'cad3d.surface.blend-edge',
      'cad3d.surface.untrim-face',
    ],
    hiddenCommands: [
      'cad3d.surface.fillet-srf',
      'cad3d.surface.match-srf',
      'cad3d.surface.fillet-edge',
      'cad3d.surface.blend-edge',
      'cad3d.surface.untrim-face',
    ],
  },
  {
    tab: 'surface',
    group: 'cad3d-surface-net',
    groupLabel: () => t('cad3d.ribbon.group.surface-net'),
    // 原生临时控制网会话保留给命令行/兼容测试，避免与「控制点编辑」双套分组冲突。
    hidden: true,
    commands: [
      'cad3d.surface.control-net',
      'cad3d.surface.control-pole',
      'cad3d.surface.control-net-rebuild',
      'cad3d.surface.control-net-off',
    ],
  },
  {
    tab: 'surface',
    group: 'cad3d-surface-analysis',
    groupLabel: () => t('cad3d.ribbon.group.surface-analysis'),
    // S5：只读分析（曲率/拔模角/断面/面积体积）+ 关闭覆盖层；不写文档、不占 undo。
    commands: [
      'cad3d.surface.zebra',
      'cad3d.surface.analysis-curvature',
      'cad3d.surface.analysis-draft',
      'cad3d.surface.analysis-section',
      'cad3d.surface.analysis-stats',
      'cad3d.surface.analysis-off',
    ],
  },

  /* ── 实体 ─────────────────────────────────────────────────── */
  {
    tab: 'solid',
    group: 'cad3d-solid-create',
    groupLabel: () => t('cad3d.ribbon.group.solid-create'),
    commands: ['cad3d.create.box', 'cad3d.create.cylinder'],
  },
  {
    tab: 'solid',
    group: 'cad3d-brep',
    groupLabel: () => t('cad3d.ribbon.group.brep'),
    commands: [
      'cad3d.brep.fillet',
      'cad3d.brep.chamfer',
      'cad3d.brep.shell',
      'cad3d.brep.offset',
      'cad3d.brep.thicken',
      'cad3d.brep.section',
    ],
  },
  {
    tab: 'solid',
    group: 'cad3d-brep-result',
    groupLabel: () => t('cad3d.ribbon.group.brep-result'),
    commands: ['cad3d.brep.toggle', 'cad3d.brep.clear'],
  },
  {
    tab: 'solid',
    group: 'cad3d-solid-cleanup',
    groupLabel: () => t('cad3d.ribbon.group.solid-cleanup'),
    commands: ['cad3d.delete.all'],
  },

  /* ── 网格 ─────────────────────────────────────────────────── */
  {
    tab: 'mesh',
    group: 'cad3d-mesh-exchange',
    groupLabel: () => t('cad3d.ribbon.group.mesh-exchange'),
    // P312 用户要求：网格页不再提供「导入网格 / 导出网格」Ribbon 入口。
    // 命令本身保留给命令行/AI（不改变既有命令语义），只是不渲染按钮。
    hidden: true,
    commands: ['cad3d.geo.mesh-import', 'cad3d.geo.mesh-export'],
  },
  {
    tab: 'mesh',
    group: 'cad3d-mesh-edit',
    groupLabel: () => t('cad3d.ribbon.group.mesh-edit'),
    commands: [
      'cad3d.geo.mesh-boolean',
      // M3/P250：切割 / 修剪 / 合并与布尔同属「编辑」组，参数走命令行的
      // 动词选项（先预览再应用），所以只占一个按钮位。
      'cad3d.geo.mesh-split',
      'cad3d.geo.mesh-trim',
      'cad3d.geo.mesh-join',
      'cad3d.geo.mesh-simplify',
      'cad3d.geo.mesh-remesh',
      'cad3d.geo.mesh-quadremesh',
      'cad3d.geo.mesh-repair',
    ],
  },
  {
    tab: 'mesh',
    group: 'cad3d-mesh-poly',
    groupLabel: () => t('cad3d.ribbon.group.mesh-poly'),
    commands: [
      'cad3d.geo.mesh-extrude-face',
      'cad3d.geo.mesh-merge-faces',
      'cad3d.geo.mesh-split-face',
      'cad3d.geo.mesh-loop-cut',
      'cad3d.geo.mesh-collapse-edge',
      'cad3d.geo.mesh-explode',
    ],
  },
  {
    tab: 'mesh',
    group: 'cad3d-mesh-cleanup',
    groupLabel: () => t('cad3d.ribbon.group.mesh-cleanup'),
    commands: [
      'cad3d.geo.mesh-weld',
      'cad3d.geo.mesh-unweld',
      'cad3d.geo.mesh-cleanup',
      'cad3d.geo.mesh-normals',
      'cad3d.geo.mesh-fill-holes',
      'cad3d.geo.mesh-boundary',
      'cad3d.geo.mesh-extract-edges',
    ],
  },
  {
    tab: 'mesh',
    group: 'cad3d-mesh-inspect',
    groupLabel: () => t('cad3d.ribbon.group.mesh-inspect'),
    commands: [
      'cad3d.geo.mesh-measure',
      // P253/M5：只读分析/显示入口（曲率、拔模、边界/非流形边、统计、显示开关）。
      'cad3d.geo.mesh-curvature',
      'cad3d.geo.mesh-draft',
      'cad3d.geo.mesh-analysis-edges',
      'cad3d.geo.mesh-stats',
      'cad3d.geo.mesh-display',
    ],
  },

  /* ── SDF（P245）：客户端 SDF 树 + 服务端内核提网格 ─────────── */
  {
    tab: 'sdf',
    group: 'cad3d-sdf-create',
    groupLabel: () => t('cad3d.ribbon.group.sdf-create'),
    base: 5800,
    commands: [
      'cad3d.sdf.sphere',
      'cad3d.sdf.box',
      'cad3d.sdf.cylinder',
      'cad3d.sdf.cone',
      'cad3d.sdf.torus',
      'cad3d.sdf.plane',
    ],
  },
  {
    tab: 'sdf',
    group: 'cad3d-sdf-combine',
    groupLabel: () => t('cad3d.ribbon.group.sdf-combine'),
    base: 5900,
    commands: [
      'cad3d.sdf.union',
      'cad3d.sdf.smooth-union',
      'cad3d.sdf.subtract',
      'cad3d.sdf.intersect',
    ],
  },
  {
    tab: 'sdf',
    group: 'cad3d-sdf-transform',
    groupLabel: () => t('cad3d.ribbon.group.sdf-transform'),
    base: 6000,
    commands: [
      'cad3d.sdf.translate',
      'cad3d.sdf.rotate',
      'cad3d.sdf.scale',
      'cad3d.sdf.offset',
    ],
  },
  {
    tab: 'sdf',
    group: 'cad3d-sdf-mesh',
    groupLabel: () => t('cad3d.ribbon.group.sdf-mesh'),
    base: 6100,
    commands: ['cad3d.sdf.mesh-preview', 'cad3d.sdf.to-mesh'],
  },
  {
    tab: 'sdf',
    group: 'cad3d-sdf-settings',
    groupLabel: () => t('cad3d.ribbon.group.sdf-settings'),
    base: 6200,
    commands: [
      'cad3d.sdf.resolution',
      'cad3d.sdf.select-object',
      'cad3d.sdf.delete-object',
    ],
  },

  /* ── 注释（P217）：尺寸 / 文字 / 符号 / 测量 4 组 7 命令 ───── */
  {
    tab: 'annotate',
    group: 'cad3d-annotate-dimension',
    groupLabel: () => t('cad3d.ribbon.group.annotate-dimension'),
    commands: ['cad3d.annotate.dimension'],
  },
  {
    tab: 'annotate',
    group: 'cad3d-annotate-text',
    groupLabel: () => t('cad3d.ribbon.group.annotate-text'),
    commands: ['cad3d.annotate.text'],
  },
  {
    tab: 'annotate',
    group: 'cad3d-annotate-symbol',
    groupLabel: () => t('cad3d.ribbon.group.annotate-symbol'),
    commands: ['cad3d.annotate.leader', 'cad3d.annotate.level'],
  },
  {
    tab: 'annotate',
    group: 'cad3d-annotate-measure',
    groupLabel: () => t('cad3d.ribbon.group.annotate-measure'),
    commands: [
      'cad3d.annotate.measure-distance',
      'cad3d.annotate.measure-angle',
      'cad3d.annotate.measure-area',
    ],
  },

  /* ── 变换 ─────────────────────────────────────────────────── */
  {
    tab: 'transform',
    group: 'cad3d-transform',
    groupLabel: () => t('cad3d.ribbon.group.transform'),
    commands: [
      'cad3d.edit.move',
      'cad3d.edit.rotate',
      'cad3d.edit.scale',
      'cad3d.edit.copy',
    ],
  },
  {
    tab: 'transform',
    group: 'cad3d-mirror-array',
    groupLabel: () => t('cad3d.ribbon.group.mirror-array'),
    commands: ['cad3d.edit.mirror', 'cad3d.edit.array'],
  },

  /* ── 管理 · 自动化（P313：平台「工具」页已删除，脚本 / AI 工具并入管理页）── */
  {
    tab: 'manage',
    group: 'cad3d-automation',
    groupLabel: () => t('cad3d.ribbon.group.automation'),
    commands: ['cad3d.geo.script', 'cad3d.geo.ai-tools'],
  },
]

/** 宿主（演示应用 `app.js`）注册的三条命令：只参与总量/归属校验。 */
const HOST_COMMANDS = [
  { id: 'bio.file.new-project', tab: 'file', group: 'file', groupLabel: '文件', order: 5 },
  { id: 'bio.file.settings', tab: 'file', group: 'system', groupLabel: '系统', order: 80 },
  { id: 'bio.profile.switch', tab: 'file', group: 'system', groupLabel: '系统', order: 90 },
]

/**
 * 每条命令的布局：`id → { tab, group, groupLabel, order, host? }`。
 *
 * @type {Map<string, {tab:string, group:string, groupLabel:string, order:number, host?:boolean}>}
 */
export const RIBBON_LAYOUT = (() => {
  const layout = new Map()
  // 组基址默认按声明顺序递推（每组 100，组内 +10）：同一页里声明靠前的组
  // 最小 order 更小，`bio-ui` 的 orderedGroups() 因此按声明顺序排列。
  // 与宿主共用组/与宿主 order 相邻的页（文件页）用 `base` 显式给出基址。
  LAYOUT.forEach((group, groupIndex) => {
    const base = group.base ?? (groupIndex + 1) * 100
    const hiddenSet = Array.isArray(group.hiddenCommands) ? new Set(group.hiddenCommands) : null
    group.commands.forEach((id, index) => {
      if (layout.has(id)) {
        throw new Error(`Ribbon 布局重复声明命令：${id}`)
      }
      const isHidden = group.hidden === true || (hiddenSet !== null && hiddenSet.has(id))
      layout.set(id, {
        tab: group.tab,
        group: group.group,
        groupLabel: group.groupLabel,
        order: base + (index + 1) * 10,
        ...(isHidden ? { hidden: true } : {}),
      })
    })
  })
  for (const command of HOST_COMMANDS) {
    layout.set(command.id, { ...command, host: true })
  }
  return layout
})()

/** 布局覆盖的命令总数（228 = 225 条 CAD + 3 条宿主）。 */
export const RIBBON_COMMAND_COUNT = RIBBON_LAYOUT.size

/**
 * 把布局覆盖到命令描述符上，返回**新数组**（不修改入参）。
 *
 * 校验比覆盖更重要：漏一条、多一条、把宿主命令交给插件注册都会直接抛错，
 * 让问题在单测/启动时暴露，而不是变成"某个按钮凭空消失"。
 *
 * @param {readonly object[]} commands 命令表（`id` 必填）
 * @returns {object[]} 带 `tab`/`group`/`groupLabel`/`order` 的新描述符
 */
export function applyCadRibbonLayout(commands) {
  if (!Array.isArray(commands)) {
    throw new Error('Ribbon 布局：命令表必须是数组。')
  }
  const seen = new Set()
  const mapped = commands.map((command) => {
    const id = command?.id
    if (typeof id !== 'string' || id === '') {
      throw new Error('Ribbon 布局：命令缺少 id。')
    }
    const entry = RIBBON_LAYOUT.get(id)
    if (entry === undefined) {
      throw new Error(`Ribbon 布局缺少命令：${id}`)
    }
    if (entry.host === true) {
      throw new Error(`宿主命令不能由 CAD 插件注册：${id}`)
    }
    if (seen.has(id)) {
      throw new Error(`Ribbon 命令重复注册：${id}`)
    }
    seen.add(id)
    return {
      ...command,
      tab: entry.tab,
      group: entry.group,
      groupLabel: entry.groupLabel,
      order: entry.order,
      ...(entry.hidden === true ? { hidden: true } : {}),
    }
  })
  for (const [id, entry] of RIBBON_LAYOUT) {
    if (entry.host === true) continue
    if (!seen.has(id)) {
      throw new Error(`Ribbon 布局声明了命令但未注册：${id}`)
    }
  }
  return mapped
}
