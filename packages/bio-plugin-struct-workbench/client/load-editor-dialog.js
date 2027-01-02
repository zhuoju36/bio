/**
 * **荷载编辑对话框**：施加/编辑一条荷载，以及样式 / 工况 / 组合的简表编辑。
 *
 * 这一层补的是"手动建模的最后一个缺口"：此前用户只能靠轴网生成时勾"楼板 + 恒载"
 * 造荷载，给已有模型补一条风荷载必须重跑生成器。现在从功能区「荷载」页的三个
 * 独立入口进入（**节点荷载 / 框架荷载 / 面荷载**）；旧右栏「分析 → 荷载」面板
 * 已按用户裁决移除。
 *
 * ## 五个入口、一个对话框
 *
 * 荷载页的五条命令（节点 / 框架 / 温度 / 应变 / 面）都打开本文件这一个编辑器，
 * 但各自传入 `initialType` + `lockType: true`：
 *
 *  - 类型行变成**只读展示**（不再有单选按钮）——从「节点荷载」点进来却在下拉里
 *    换成面荷载，是用户最容易犯的错，而且保存后才发现类型不对；
 *  - 对话框标题就是该类型的名字，平台按**类型各一个稳定 id** 保证单实例；
 *  - 目标从 store 的选中对象预填：选中框架 → 框架 / 温度 / 应变荷载；
 *    选中面 → 面荷载 / 温度荷载 / 面应变（壳 / 膜的面内三分量 eps 已接通内核；
 *    纯弯板的应变入口会置灰并给出原因）；选中节点 → 节点荷载 / 强制位移
 *    （目标就是 **joint id**，ADR-0057）。
 *
 * ## 混选时静默过滤
 *
 * 选中对象里混有非目标类型时，对话框**不提示**"跳过 N 个不兼容"：只对目标
 * 类型生效（框架荷载只作用于框架、节点荷载只作用于 joint、面荷载只作用于
 * 面 / 体块、温度只作用于框架 / 面 / 体块）。过滤计数仍保留在
 * `resolveSelectionTargets()` 的返回值里供诊断，但界面不播报。
 * 只有"一个目标都没有"（`compatible === 0`）才给可操作原因——否则用户会
 * 以为按钮坏了。
 *
 * 从底栏荷载表「编辑」既有荷载时不锁定类型：那条荷载的类型已经由文档决定，
 * 编辑器要允许用户看到并修正它。
 *
 * ## 对话框分工
 *
 * | 对话框 | 字段 | 调用端点 |
 * |---|---|---|
 * | 施加荷载 | 目标（构件 / 结点）/ 样式 / 类型 / 分量 / 数值 / 坐标系 / 温差 / 初应变 | `POST /api/struct/loads` |
 * | 样式 | 名称 / 种类 / 自重系数（荷载条目在底栏荷载表查看/删除） | `POST /api/struct/patterns` |
 * | 工况 | 名称 + 样式引用清单（勾选 + 系数） | `POST /api/struct/load-cases` |
 * | 组合 | 名称 / 种类 + 工况引用清单（勾选 + 系数） | `POST /api/struct/load-combinations` |
 *
 * ## 为什么荷载表单要按类型切换字段
 *
 * 三类荷载的字段不是"同一张表的可选列"，而是**不同的物理量**：框架荷载是 N/m、
 * 节点荷载是 N 的六个分量、面荷载是 N/m²。把三套字段同时摆出来，用户会在
 * "框架荷载"下填 `q`、在"节点荷载"下也填 `q`——填错了不会报错，只会算出一个
 * 看起来正常的错误结果。所以类型一变就重建相关行（只显示该类型真实的字段）。
 *
 * ## 单位换算只在 `units.js`
 *
 * 界面按工程习惯收 `kN` / `kN·m` / `kN/m` / `kN/m²`，提交前统一转 SI（N / N·m /
 * N/m / N/m²）。本文件**不出现** `* 1000`：换算函数都在 `units.js`，
 * 与显示侧共用同一份，避免"输入 10 变成 10000"这类只在一个方向错的 bug。
 *
 * ## 校验与错误
 *
 * - 客户端即时校验（目标/样式必选、数值有限、构件类型兼容）→ 红框 + 一行中文 +
 *   禁用提交；
 * - 服务端错误（构件不存在、样式被工况引用不能删…）→ footer 原样显示，**不关窗**；
 * - 「应用」不关窗（连续施加多条），「确定」保存后关闭。
 *
 * ## 节点荷载没有"位置"
 *
 * ADR-0057：节点荷载 / 强制节点位移只锚 **joint**，没有"构件 + 端部 i/j"的位置
 * 概念。界面上**不再有位置行**，目标只按结点选择；分量按该结点的局部坐标系
 * （`joint.csys`）解释，`direction: 'gravity'` 恒全局。把结点映射到"某根构件
 * 的哪一端"会让用户以为荷载落在杆端某处，而实际身份是结点——所以那条路径
 * 整段删除，而不是保留成兼容入口。
 *
 * **没有构件引用的 joint（孤立节点）不进分析 IR**，本对话框明确说"不能施加
 * 节点荷载"，不给假入口（见 `load-target.js`）。
 */

import {
  DEFINITION_DIALOG_HEIGHT,
  canOpenDialog,
  openWorkbenchDialog,
} from './dialog-open.js'
import { t } from './i18n.js'
import { uniqueDefinitionName } from './definition-defaults.js'
import {
  bindLockedButton,
  dialogLockReason,
  dialogLocked,
  watchModelLock,
} from './lock-rules.js'
import { memberMaterials } from './section-summary.js'
import { requireConfirm, resolveConfirm } from './dialog-confirm.js'

import { memberKindLabel, sectionLabel } from './labels.js'
import {
  jointIdAtPoint,
  memberEndpointPoints,
  membersById,
  nodeKey,
} from './nodes.js'
import {
  LOAD_TYPE_LABELS,
  LOAD_TYPE_VALUES,
  SPAN_POINT_TYPE,
  compatibleMembers,
  countSelection,
  endpointAnchorsAt,
  loadApplyTitle,
  loadTypeLabel,
  memberAcceptsLoad,
  membersOfSelection,
  noCompatibleSelectionText,
  normalizeLoadType,
  resolveLoadTarget,
  resolveNodeTarget,
  resolveSelectionTargets,
} from './load-target.js'
import {
  toSIForce,
  toSILineLoad,
  toSISurfaceLoad,
} from './units.js'
import {
  SURFACE_TRANSFER_DISTRIBUTIONS,
  SURFACE_TRANSFER_TARGETS,
  isSurfaceLoadOnlyMember,
  resolveSurfaceTransfer,
  surfaceTransferDistributionLabel,
  surfaceTransferTargetLabel,
} from './surface-transfer.js'

// `memberAcceptsLoad` / `compatibleMembers` 由本文件导出至今（其它客户端模块
// 与测试按旧路径引用）。实现已挪到 `load-target.js`，这里转出保持单一来源。
export { compatibleMembers, memberAcceptsLoad }

/**
 * 对话框稳定 id（平台按 id 保证单实例 + 记忆位置）。
 *
 * 五个施加入口各用一个 id：同一 id 重复 `openDialog` 只会把旧窗口提到最前，
 * 不会按新命令重建类型（否则"点节点荷载却看到上次的框架荷载对话框"）。
 * 通用 id 留给「编辑荷载…」选择器进入的既有荷载编辑入口。
 */
export const LOAD_DIALOG_IDS = {
  apply: 'struct-workbench.loads.apply',
  applyNodal: 'struct-workbench.loads.apply.nodal',
  applyFrame: 'struct-workbench.loads.apply.frame',
  applyTemperature: 'struct-workbench.loads.apply.temperature',
  applyStrain: 'struct-workbench.loads.apply.strain',
  applySurface: 'struct-workbench.loads.apply.surface',
  applyFacePressure: 'struct-workbench.loads.apply.face-pressure',
  applyDisplacement: 'struct-workbench.loads.apply.displacement',
  applySpanPoint: 'struct-workbench.loads.apply.span-point',
  pick: 'struct-workbench.loads.pick',
  pattern: 'struct-workbench.loads.pattern',
  case: 'struct-workbench.loads.case',
  combination: 'struct-workbench.loads.combination',
}

/** 荷载类型 → 施加入口对话框 id；未知类型退回通用 id。 */
export function applyDialogIdFor(type) {
  if (type === 'nodal') return LOAD_DIALOG_IDS.applyNodal
  if (type === 'line') return LOAD_DIALOG_IDS.applyFrame
  if (type === 'temperature') return LOAD_DIALOG_IDS.applyTemperature
  if (type === 'strain') return LOAD_DIALOG_IDS.applyStrain
  if (type === 'surface') return LOAD_DIALOG_IDS.applySurface
  if (type === 'face-pressure') return LOAD_DIALOG_IDS.applyFacePressure
  if (type === 'displacement') return LOAD_DIALOG_IDS.applyDisplacement
  if (type === 'span-point') return LOAD_DIALOG_IDS.applySpanPoint
  return LOAD_DIALOG_IDS.apply
}

/** 施加荷载窗口尺寸（任务书要求 560×420）。 */
const APPLY_DIALOG_SIZE = { size: 'wide', height: 560 }
const SIMPLE_DIALOG_SIZE = { size: 'standard' }

/**
 * 荷载类型（与文档层 `Load['kind']` 一一对应）。
 *
 * 名称存 i18n key：语言切换后重开窗口要显示对应语言；`label` 只在渲染时
 * 由 `loadTypeLabel()` 求值，避免模块顶层把语言拍死。
 *
 * 五种类型的字段互不相同（节点分量 / 框架集度 / 温度 / 初始应变 / 面集度），
 * 所以类型一变就重建相关行——把五套字段同时摆出来，填错一格不会报错、
 * 只会保存出另一种物理量。
 */
export const LOAD_TYPE_OPTIONS = LOAD_TYPE_VALUES.map((value) => ({
  value,
  labelKey: LOAD_TYPE_LABELS[value],
  // 用 getter 而不是模块顶层 t()：语言切换后重新打开对话框要显示对应语言
  // （顶层求值会把启动时的语言写死，和 labels.js 的 labelFor 同一理由）。
  get label() {
    return loadTypeLabel(value)
  },
}))

/** 样式种类（与 `LOAD_CASE_KINDS` 同一套中文名）。 */
export const LOAD_CASE_KIND_OPTIONS = [
  { value: 'dead', get label() { return t('workbench.dead') } },
  { value: 'live', get label() { return t('workbench.live') } },
  { value: 'wind', get label() { return t('workbench.wind') } },
  { value: 'snow', get label() { return t('workbench.snow') } },
  { value: 'seismic', get label() { return t('workbench.seismic') } },
  { value: 'temperature', get label() { return t('workbench.temperature') } },
  { value: 'prestress', get label() { return t('workbench.loads.kind.prestress-disabled') } },
  { value: 'moving', get label() { return t('workbench.loads.kind.moving-disabled') } },
]

/** 组合种类。 */
export const LOAD_COMBINATION_KIND_OPTIONS = [
  { value: 'fundamental', get label() { return t('workbench.fundamental') } },
  { value: 'characteristic', get label() { return t('workbench.characteristic') } },
  { value: 'frequent', get label() { return t('workbench.frequent') } },
  { value: 'quasi-permanent', get label() { return t('workbench.quasi-permanent') } },
  { value: 'accidental', get label() { return t('workbench.accidental') } },
]

/**
 * 面荷载 / 线荷载的轴。
 *
 * 线荷载的**局部**轴只给 v/w（局部 u 是轴向均布，femrs frame3d 未声明 qu）；
 * **整体**轴给 X/Y/Z（P339：派生层按构件局部轴完整投影，轴向分量折算成
 * 等效端节点力）。两条选项表分开，避免"选局部却看到 X"的假选项。
 *
 * ADR-0021：局部方向字段值与显示名统一为 `u/v/w`（`local-u/v/w`）；全局仍是 `X/Y/Z`（`global-X/Y/Z`）。
 */
const SURFACE_GLOBAL_AXIS_OPTIONS = [
  { value: 'z', get label() { return t('workbench.loads.axis.surface-global-z') } },
  { value: 'y', label: 'Y' },
  { value: 'x', label: 'X' },
]
const SURFACE_LOCAL_AXIS_OPTIONS = [
  { value: 'w', get label() { return t('workbench.loads.axis.surface-local-w') } },
  { value: 'v', get label() { return t('workbench.local-v') } },
  { value: 'u', get label() { return t('workbench.local-u') } },
]
const LINE_AXIS_OPTIONS = [
  { value: 'v', get label() { return t('workbench.loads.axis.line-local-v') } },
  { value: 'w', get label() { return t('workbench.loads.axis.line-local-w') } },
]
const LINE_GLOBAL_AXIS_OPTIONS = [
  { value: 'z', get label() { return t('workbench.loads.axis.line-global-z') } },
  { value: 'y', get label() { return t('workbench.global-y') } },
  { value: 'x', get label() { return t('workbench.global-x') } },
]

/** 线荷载的轴选项按坐标系分支：局部只有 v/w，整体有 X/Y/Z。 */
function lineAxisOptions(coordinate) {
  return coordinate === 'global' ? LINE_GLOBAL_AXIS_OPTIONS : LINE_AXIS_OPTIONS
}

/** 面荷载的轴选项：局部显示 u/v/w（法向 = w），整体仍是 X/Y/Z。 */
function surfaceAxisOptions(coordinate) {
  return coordinate === 'local' ? SURFACE_LOCAL_AXIS_OPTIONS : SURFACE_GLOBAL_AXIS_OPTIONS
}

/**
 * 方向下拉的"坐标系"选项：按荷载类型给出**能真正施加**的组合。
 *
 *  - 线荷载：局部（qy/qz）、整体（X/Y/Z）与重力；P339 起派生层把整体方向
 *    投影到构件局部轴（横向进 ElementLoad，轴向按等效端节点力），不再拒绝；
 *  - 面荷载：整体六个方向、局部三个轴与重力都接通；
 *  - 结点荷载：分量形式（global）与重力。结点力本来就是三个全局分量，
 *    不需要局部轴。
 */
const GRAVITY_COORDINATE_OPTION = {
  value: 'gravity',
  get label() {
    return t('workbench.loads.coordinate-gravity')
  },
  get title() {
    return t('workbench.loads.sign-hint-gravity')
  },
}

function coordinateOptionsFor(type) {
  const global = {
    value: 'global',
    get label() {
      return t('workbench.loads.coordinate-global')
    },
  }
  const local = {
    value: 'local',
    get label() {
      return t('workbench.loads.coordinate-local')
    },
  }
  if (type === 'nodal') {
    // 节点荷载没有"局部 / 全局"二选一：分量永远按**结点局部坐标系**解释
    // （若结点定义了 `csys`），否则全局。重力方向仍然恒全局。
    const jointLocal = {
      value: 'global',
      get label() {
        return t('workbench.loads.coordinate-joint-local')
      },
    }
    return [jointLocal, GRAVITY_COORDINATE_OPTION]
  }
  if (type === 'line') return [local, global, GRAVITY_COORDINATE_OPTION]
  return [global, local, GRAVITY_COORDINATE_OPTION]
}

const NODAL_COMPONENT_OPTIONS = [
  { value: 'fz', get label() { return t('workbench.loads.axis.nodal-fz') } },
  { value: 'fy', label: 'fy' },
  { value: 'fx', label: 'fx' },
]

/**
 * 强制节点位移的六个分量（键名与文档层 `DisplacementLoad.components` 一致）。
 *
 * 前三个平动（m）、后三个转动（rad）。与结点荷载的 `fx…` 分开命名：位移与力
 * 是两种物理量，共用键名会让"0.01 m 当成 0.01 N"在类型层面看不出来。
 */
export const DISPLACEMENT_DRAFT_KEYS = ['ux', 'uy', 'uz', 'rx', 'ry', 'rz']

/** 位移分量的单位标签（平动 m、转动 rad）。 */
export function displacementUnitOf(key) {
  return key.startsWith('r') ? 'rad' : 'm'
}

/**
 * 面应变荷载的三个分量（键名与草稿字段一致）。
 *
 * 文档层是数组 `eps: [εx, εy, γxy]`；界面上拆成三格（而不是一个数组输入），
 * 错误提示才能指回具体分量。分量在**壳单元局部轴**、无量纲。
 */
export const STRAIN_SURFACE_DRAFT_KEYS = ['epsX', 'epsY', 'epsGamma']

/** 面应变分量的可读符号（错误提示用）。 */
export const STRAIN_SURFACE_LABELS = { epsX: 'εx', epsY: 'εy', epsGamma: 'γxy' }

/** 跨内集中力的六个分量（与结点荷载 / 文档 `components` 同序）。 */
export const SPAN_COMPONENT_KEYS = ['fx', 'fy', 'fz', 'mx', 'my', 'mz']

/** 分量的单位（平动 N、转动 N·m；界面按 kN / kN·m 收，提交前 ×1000）。 */
export function spanComponentUnit(key) {
  return key.startsWith('m') ? 'kN·m' : 'kN'
}

/**
 * 解析跨内集中力的位置：`at`（0–1）优先，否则用距 i 端距离 ÷ 杆长。
 *
 * 多个目标构件时距离含义不同（每根杆长可能不同），所以距离输入只在**第一根**
 * 目标构件上换算成比例；预览会按各杆分别显示坐标。返回 `undefined` 表示
 * 读不出（由校验行给出可操作原因）。
 */
export function spanPositionOf(document, draft, member) {
  const atText = String(draft.at ?? '').trim()
  if (atText !== '') {
    const at = parseOptionalNumber(atText)
    return at === undefined ? undefined : at
  }
  const distanceText = String(draft.spanDistance ?? '').trim()
  if (distanceText === '') return undefined
  const distance = parseOptionalNumber(distanceText)
  if (distance === undefined) return undefined
  const length = memberLength(document, member)
  if (length === undefined || length <= 0) return undefined
  return distance / length
}

/** 比例位置 → 构件上的坐标（线性插值；端点外不裁剪，由校验负责）。 */
export function spanPointOf(document, member, at) {
  const anchors = memberEndpointPoints(document, member)
  if (anchors === undefined) return undefined
  const [start, finish] = anchors
  if (start === undefined || finish === undefined) return undefined
  return [
    start[0] + (finish[0] - start[0]) * at,
    start[1] + (finish[1] - start[1]) * at,
    start[2] + (finish[2] - start[2]) * at,
  ]
}

/** 一条荷载草稿；数值保留**用户键入的原文**，校验时才转数。 */
export function blankLoadDraft(overrides = {}) {
  return {
    memberId: '',
    /**
     * v7 结点荷载 / 强制位移的锚定 joint id（编辑既有荷载时回填）。
     *
     * 新建（apply）时为空：目标来自当前选择解析出的 `targets.jointIds`，
     * 由服务端逐目标填入；这里只用于"编辑既有条目"这一条路径。
     */
    jointId: undefined,
    patternId: '',
    type: 'line',
    axis: 'z',
    coordinate: 'local',
    component: 'fz',
    value: '',
    /** 实体面压力：面编号（1–6 / 1–4），保留用户键入原文；从 1 开始。 */
    face: '',
    /** 温度荷载：均匀升温（K）与梯度（K），保留用户键入原文。 */
    dtUniform: '',
    dtGradient: '',
    /** 温度荷载：线膨胀系数（1/K）；留空 = 取构件材料 alphaT。 */
    alpha: '',
    /** 应变荷载：均匀初始应变（无量纲），保留用户键入原文（支持科学计数法）。 */
    eps0: '',
    /**
     * 面应变荷载的三个分量（无量纲，壳单元局部轴），保留用户键入原文。
     *
     * 与 `eps0` 二选一：形态由 `strainForm` 决定（目标全是面 → surface）。
     */
    epsX: '',
    epsY: '',
    epsGamma: '',
    /**
     * 应变荷载的形态：`'frame'`（标量 ε0）/ `'surface'`（面内三分量）/
     * `'mixed'`（选择同时含框架与面，无法用一条荷载表达）。
     *
     * 由 `refresh` 按当前目标 / 编辑对象现算，不缓存——选择会在对话框开着时
     * 被视口 / 模型树改动（施加模式下每次 refresh 都重新解析）。
     */
    strainForm: undefined,
    /**
     * 线荷载 **j 端集度**的界面原文；留空 = 均布（= q1）。
     *
     * 与 `value`（i 端集度）分开存而不是拼成 `q1`/`q2` 两个数字：用户键入的
     * "1e3" / "1,000" 这类文本要能在校验前原样保留，错误提示才能指回那一格。
     */
    value2: '',
    /**
     * 面荷载导荷（ADR-0077）：目标 / 分布是**按荷载指派**的字段。
     *
     * `transferOrigin` 区分三种来源：`'new'`（新建，保存时写显式 transfer）、
     * `'legacy'`（旧文档没有 transfer，显示派生默认；不改就不写）、
     * `'explicit'`（旧文档已有 transfer，不改就原样保留）。
     * `transferDirty` 是用户是否动过目标 / 分布：只有动过才把 auto 视为
     * "新写入"并拒绝（auto 仅旧文档兼容，见 ADR-0077 §1）。
     */
    transferTarget: '',
    transferDistribution: '',
    transferOrigin: 'new',
    transferOriginalHadDistribution: false,
    transferDirty: false,
    transferMalformed: false,
    /** 施加模式（P6.5）：`append` 叠加（默认） / `replace` 覆盖。 */
    mode: 'append',
    /** 跨内集中力（P6.6）：位置 a/L 的界面原文（0–1）。 */
    at: '',
    /** 跨内集中力：距 i 端距离（m，界面原文；与 `at` 互相换算）。 */
    spanDistance: '',
    /**
     * 跨内集中力：六个分量（N / N·m，全局坐标），保留用户键入原文。
     *
     * 与结点荷载的"分量下拉 + 一个数值"不同：跨内集中力允许同时给平动与转动，
     * 下拉只能表达一个分量。
     */
    spanComponents: { fx: '', fy: '', fz: '', mx: '', my: '', mz: '' },
    /**
     * 强制节点位移：六个分量，保留用户键入原文。
     *
     * 空串 = 0（未指定）；单位见各行（平动 m、转动 rad）。与结点荷载的
     * `components`（N / N·m）分开命名，避免把 0.01 m 当成 0.01 N。
     */
    ux: '',
    uy: '',
    uz: '',
    rx: '',
    ry: '',
    rz: '',
    loadIndex: undefined,
    ...overrides,
  }
}

/**
 * 构件长度（v7 由两端 joint 坐标量得；无法计算返回 undefined）。
 *
 * 体块没有"杆长"：它的端部 joint 是两个对角顶点，量出来的是对角线。这里显式
 * 返回 `undefined`（目标描述会显示 `L=?`，而不是一个错误长度）。
 */
export function memberLength(document, member) {
  if (member?.kind === 'solid') return undefined
  const points = memberEndpointPoints(document, member)
  if (points === undefined) return undefined
  const [start, finish] = points
  if (start === undefined || finish === undefined) return undefined
  return Math.hypot(finish[0] - start[0], finish[1] - start[1], finish[2] - start[2])
}

/** 目标描述：`构件 #12（梁 300×600，L=6.000 m）`；体块给顶点数（没有杆长 / 截面）。 */
export function describeTarget(document, member) {
  if (member === undefined || member === null) return t('workbench.auto.2375105f2f')
  const id = member.id
  const kind = memberKindLabel(member)
  if (member.kind === 'solid') {
    // v7 的顶点个数 = `member.joints` 长度。
    const vertices = Array.isArray(member.joints) ? member.joints.length : 0
    return t('workbench.auto.9632d35b14', { p0: String(id), p1: kind, p2: String(vertices) })
  }
  const section = sectionLabel(document, member)
  const length = memberLength(document, member)
  const lengthText =
    length === undefined ? 'L=?' : `L=${Number(length.toPrecision(4)).toFixed(3)} m`
  return t('workbench.auto.211ee5dc5c', { p0: String(id), p1: kind, p2: section, p3: lengthText })
}

/**
 * 新建荷载的默认坐标系。
 *
 * 用户裁决（P16）：面荷载与框架荷载默认按**重力方向**施加，不再默认某个坐标轴。
 * 重力方向不需要用户再选轴（方向由世界重力唯一确定），这也是工程上最常见的
 * 恒 / 活载输入方式；要沿整体坐标轴施加时再在「坐标系」里切到整体。
 *
 * 结点荷载的默认仍是全局分量：它的"方向"只有 `分量 / 重力` 两种取值，而分量
 * 形式（fx / fy / fz）需要先看到分量下拉才填得对；强制位移 / 温度 / 应变没有
 * 方向字段，默认值只用于满足表单契约。
 */
export function defaultCoordinateFor(type) {
  return type === 'line' || type === 'surface' ? 'gravity' : 'global'
}

/**
 * 方向字段：坐标系 + 轴 → 文档层 `LoadDirection`。
 *
 * `gravity` **不需要轴**：方向由世界重力唯一确定（`(0,0,-1)`，q > 0 向下），
 * 再让用户选 X/Y/Z 只会造出"重力 + 轴"这种没有含义的组合。
 */
export function directionOf(coordinate, axis) {
  if (coordinate === 'gravity') return 'gravity'
  if (coordinate === 'local') {
    if (axis !== 'u' && axis !== 'v' && axis !== 'w') return undefined
    return `local-${axis}`
  }
  if (coordinate === 'global') {
    if (axis !== 'x' && axis !== 'y' && axis !== 'z') return undefined
    return `global-${axis.toUpperCase()}`
  }
  return undefined
}

/** 数值单位（界面显示与提交换算共用这一组口径）。 */
export function unitOf(type) {
  if (type === 'line') return 'kN/m'
  if (type === 'surface') return 'kN/m²'
  if (type === 'face-pressure') return 'kN/m²'
  if (type === 'temperature') return '°C'
  if (type === 'strain') return '—'
  if (type === 'displacement') return 'm'
  return 'kN'
}

/**
 * 温度 / 应变字段的数值解析：空串返回 undefined（缺省语义由调用方决定），
 * 非法输入也返回 undefined；调用方用 `parseOptionalNumber` 的返回值区分
 * "空"与"非法"时需自己先判空。
 */
export function parseOptionalNumber(text) {
  if (text === undefined || text === null) return undefined
  const trimmed = String(text).trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 界面数值 → SI；非法输入返回 undefined（由调用方标红，不折成 0）。 */
export function toSIValue(type, text) {
  if (type === 'line') return toSILineLoad(text)
  if (type === 'surface' || type === 'face-pressure') return toSISurfaceLoad(text)
  // 温度 / 应变 / 强制位移没有工程单位换算（K / 无量纲 / m）；调用方对它们
  // 单独校验，这里仍给一个可用的纯数值解析，避免其它模块误用时静默折成 0。
  if (type === 'temperature' || type === 'strain' || type === 'displacement') {
    return parseOptionalNumber(text)
  }
  return toSIForce(text)
}

/** SI → 界面数值文本（编辑既有荷载时回填）。 */
export function fromSIValue(type, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  // 面压力与面荷载同一工程单位（kN/m² → N/m² 差 1000）。
  const display = value / 1000
  return String(Number(display.toPrecision(10)))
}

/**
 * 从文档里的一条既有荷载生成草稿（右栏「编辑」按钮用）。
 *
 * 无法解释的字段原样留空：编辑一条坏荷载时用户至少能看到"它坏了"，
 * 而不是被替换成一条看起来正常的默认荷载。
 */
export function draftFromLoad(document, patternId, loadIndex, load) {
  if (load === null || typeof load !== 'object') return blankLoadDraft({ patternId, loadIndex })
  // v7 的结点荷载 / 强制位移锚 joint：编辑既有条目时直接回填 joint id。
  const jointIdOf = () => (typeof load.joint === 'number' ? load.joint : undefined)
  if (load.kind === 'nodal') {
    // 重力形式：方向与 q 一起回填，编辑时能直接看到"正值向下"，不要把 q 丢掉。
    if (load.direction === 'gravity') {
      return blankLoadDraft({
        patternId,
        loadIndex,
        type: 'nodal',
        jointId: jointIdOf(),
        coordinate: 'gravity',
        component: 'fz',
        value:
          typeof load.q === 'number' && Number.isFinite(load.q) ? fromSIValue('nodal', load.q) : '',
      })
    }
    const components = load.components ?? {}
    const key = ['fz', 'fy', 'fx'].find(
      (candidate) => typeof components[candidate] === 'number' && Number.isFinite(components[candidate]),
    )
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: 'nodal',
      jointId: jointIdOf(),
      coordinate: 'global',
      component: key ?? 'fz',
      value: key === undefined ? '' : fromSIValue('nodal', components[key]),
    })
  }
  if (load.kind === 'face-pressure') {
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: 'face-pressure',
      memberId: load.member ?? '',
      face:
        typeof load.face === 'number' && Number.isInteger(load.face) ? String(load.face) : '',
      value: fromSIValue('face-pressure', load.q),
    })
  }
  if (load.kind === 'temperature') {
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: 'temperature',
      memberId: load.member ?? '',
      ...(load.ignored === true ? { ignored: true } : {}),
      dtUniform:
        typeof load.dtUniform === 'number' && Number.isFinite(load.dtUniform)
          ? String(load.dtUniform)
          : '',
      dtGradient:
        typeof load.dtGradient === 'number' && Number.isFinite(load.dtGradient)
          ? String(load.dtGradient)
          : '0',
      alpha:
        typeof load.alpha === 'number' && Number.isFinite(load.alpha) ? String(load.alpha) : '',
    })
  }
  if (load.kind === 'strain') {
    // 两种形态二选一：`eps` 数组 = 面内三分量，否则是 frame 标量 `eps0`。
    if (Array.isArray(load.eps)) {
      const componentText = (value) =>
        typeof value === 'number' && Number.isFinite(value) ? String(value) : ''
      return blankLoadDraft({
        patternId,
        loadIndex,
        type: 'strain',
        memberId: load.member ?? '',
        ...(load.ignored === true ? { ignored: true } : {}),
        strainForm: 'surface',
        epsX: componentText(load.eps[0]),
        epsY: componentText(load.eps[1]),
        epsGamma: componentText(load.eps[2]),
      })
    }
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: 'strain',
      memberId: load.member ?? '',
      ...(load.ignored === true ? { ignored: true } : {}),
      strainForm: 'frame',
      eps0:
        typeof load.eps0 === 'number' && Number.isFinite(load.eps0) ? String(load.eps0) : '',
    })
  }
  if (load.kind === 'displacement') {
    const components = load.components ?? {}
    /** 编辑既有位移：只回填**有值**的分量，空串保持"未指定 = 0"。 */
    const componentText = (key) =>
      typeof components[key] === 'number' && Number.isFinite(components[key])
        ? String(components[key])
        : ''
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: 'displacement',
      jointId: jointIdOf(),
      ux: componentText('ux'),
      uy: componentText('uy'),
      uz: componentText('uz'),
      rx: componentText('rx'),
      ry: componentText('ry'),
      rz: componentText('rz'),
    })
  }
  if (load.kind === 'line' || load.kind === 'surface') {
    const direction = typeof load.direction === 'string' ? load.direction : ''
    const isLocal = direction.startsWith('local-')
    const axis = isLocal
      ? (direction === 'local-u' ? 'u' : direction === 'local-v' ? 'v' : 'w')
      : direction === 'global-X'
        ? 'x'
        : direction === 'global-Y'
          ? 'y'
          : 'z'
    const member = membersById(document).get(load.member)
    const transfer =
      load.kind === 'surface'
        ? resolveSurfaceTransfer(load, member)
        : { target: '', distribution: undefined, legacy: false, explicit: false }
    return blankLoadDraft({
      patternId,
      loadIndex,
      type: load.kind,
      memberId: load.member ?? '',
      axis,
      coordinate: direction === 'gravity' ? 'gravity' : isLocal ? 'local' : 'global',
      value: fromSIValue(load.kind, load.q),
      // 只有线荷载有 q2；面荷载是均布压力，读不到也不该伪造一个值。
      value2:
        load.kind === 'line' && typeof load.q2 === 'number' && Number.isFinite(load.q2)
          ? fromSIValue('line', load.q2)
          : '',
      transferTarget: transfer.target,
      transferDistribution: transfer.distribution ?? '',
      transferOrigin: transfer.legacy ? 'legacy' : transfer.explicit ? 'explicit' : 'new',
      transferOriginalHadDistribution: transfer.originalHadDistribution === true,
      transferMalformed: transfer.malformed === true,
    })
  }
  return blankLoadDraft({ patternId, loadIndex })
}

/**
 * 草稿校验：返回 `{ field, message }[]`（空数组 = 可提交）。
 *
 * 纯函数：测试与界面共用同一套判定；`field` 用于标红对应控件。
 *
 * `options.editing` 为 `true` 时按"编辑一条既有荷载"校验（必须有 memberId）；
 * 缺省 / `false` 时是 P6.5 的"按当前选择施加"：目标来自选择快照，草稿里没有
 * 构件，也不该要求用户在下拉里选一个。
 */
export function loadDraftErrors(draft, document, options = {}) {
  const errors = []
  const editing = options.editing === true
  const patterns = Array.isArray(document?.patterns) ? document.patterns : []
  // 显式忽略的温度 / 应变荷载不再要求目标种类 / 单元能力；字段本身仍照常校验。
  const ignored =
    draft.ignored === true && (draft.type === 'temperature' || draft.type === 'strain')

  // 跨内集中力（P6.6）没有"文档层荷载 kind"，字段与其它类型完全不同：
  // 位置 + 六分量。目标来自选择（界面另算兼容数），这里只校验可提交性。
  if (draft.type === SPAN_POINT_TYPE) {
    const atText = String(draft.at ?? '').trim()
    const distanceText = String(draft.spanDistance ?? '').trim()
    if (atText === '' && distanceText === '') {
      errors.push({ field: 'load.at', message: t('workbench.loads.span.no-position') })
    } else {
      const at = atText === '' ? undefined : parseOptionalNumber(atText)
      const distance = distanceText === '' ? undefined : parseOptionalNumber(distanceText)
      if (atText !== '' && (at === undefined || at < 0 || at > 1)) {
        errors.push({ field: 'load.at', message: t('workbench.loads.span.position-invalid') })
      }
      if (distanceText !== '' && (distance === undefined || distance < 0)) {
        errors.push({ field: 'load.spanDistance', message: t('workbench.loads.span.distance-invalid') })
      }
    }
    let hasNonZero = false
    for (const key of SPAN_COMPONENT_KEYS) {
      const text = String(draft.spanComponents?.[key] ?? '')
      if (text.trim() === '') continue
      const value = parseOptionalNumber(text)
      if (value === undefined) {
        errors.push({
          field: `load.spanComponents.${key}`,
          message: t('workbench.loads.span.components-invalid', { key }),
        })
        continue
      }
      if (value !== 0) hasNonZero = true
    }
    if (errors.length === 0 && !hasNonZero) {
      errors.push({ field: 'load.spanComponents', message: t('workbench.loads.span.components-empty') })
    }
    if (draft.patternId === '' || draft.patternId === undefined) {
      errors.push({ field: 'patternId', message: t('workbench.auto.3a50577d8b') })
    } else if (!patterns.some((candidate) => candidate?.id === draft.patternId)) {
      errors.push({
        field: 'patternId',
        message: t('workbench.auto.02a51ad0fe', { p0: String(draft.patternId) }),
      })
    }
    return errors
  }

  const member = membersById(document).get(draft.memberId)
  // v7：结点荷载 / 强制位移的目标是 joint id（`draft.jointId`），不是构件 id。
  const jointAnchored = draft.type === 'nodal' || draft.type === 'displacement'
  if (editing && !jointAnchored) {
    if (draft.memberId === '' || draft.memberId === undefined) {
      errors.push({ field: 'load.member', message: t('workbench.auto.546844ae28') })
    } else if (member === undefined) {
      errors.push({
        field: 'load.member',
        message: t('workbench.auto.1fa99aee24', { p0: String(draft.memberId) }),
      })
    }
  }
  if (
    !ignored &&
    !jointAnchored &&
    member !== undefined &&
    !memberAcceptsLoad(member.kind, draft.type, member)
  ) {
    const kind = memberKindLabel(member)
    const id = String(member.id)
    // 面构件的温度被拒只有一种"种类对、单元能力不对"的原因：只导荷面不派生
    // 单元。三角壳的线性温度已接通，不再按角点数拒绝。
    const surfaceBehavior = member.surface?.behavior
    const temperatureUnsupportedDetail =
      surfaceBehavior === 'none'
        ? t('workbench.auto.b790440d35', { p0: id }) +
          t('workbench.auto.4c56cec613')
        : surfaceBehavior === 'tension-membrane'
          ? t('workbench.auto.8cd5ab0a6a', { p0: id }) +
            t('workbench.auto.77f9645a44')
        : undefined
    const strainUnsupportedDetail =
      member.kind === 'surface' && surfaceBehavior === 'plate'
        ? t('workbench.auto.9d24f13c03', { p0: id }) +
          t('workbench.auto.6e85eab5ef')
        : member.kind === 'surface' && surfaceBehavior === 'none'
          ? t('workbench.auto.b790440d35', { p0: id }) +
            t('workbench.auto.6e85eab5ef')
          : member.kind === 'surface' && surfaceBehavior === 'tension-membrane'
            ? t('workbench.auto.8cd5ab0a6a', { p0: id }) +
              t('workbench.auto.ea159b1e7c') +
              t('workbench.auto.ab77150c65')
            : undefined
    errors.push({
      field: 'load.member',
      message:
        draft.type === 'surface'
          ? t('workbench.auto.1fe71b9d99', { p0: id, p1: kind })
          : draft.type === 'line'
            ? t('workbench.auto.7bc6b99150', { p0: id, p1: kind })
            : draft.type === 'temperature'
              ? temperatureUnsupportedDetail ??
                t('workbench.auto.74c3fc9cf8') +
                  t('workbench.auto.9e5bc61d22', { p0: id, p1: kind })
              : draft.type === 'strain'
                ? strainUnsupportedDetail ??
                  t('workbench.auto.fef0886998', { p0: id, p1: kind }) +
                  t('workbench.auto.f3eab02362')
                : draft.type === 'displacement'
                  ? t('workbench.auto.e27ec7a104', { p0: id, p1: kind }) +
                    t('workbench.auto.607fb27d6c')
                  : t('workbench.auto.869ce7a8ca', { p0: id, p1: kind }),
    })
  }

  // 目标结点校验（节点荷载 / 强制位移）：编辑既有条目时目标已定（joint id），
  // 校验该结点是否存在、且是该荷载类型可施加的构件端点。新建施加的目标来自
  // 当前选择（`targets.jointIds`），不在这里要求草稿先有值。
  if (jointAnchored && draft.loadIndex !== undefined) {
    if (!Number.isInteger(draft.jointId) || draft.jointId <= 0) {
      errors.push({
        field: 'load.joint',
        message:
          t('workbench.auto.f70c4e4da4') +
          t('workbench.auto.4053934bfa'),
      })
    } else {
      const resolved = resolveNodeTarget(document, draft.jointId, draft.type)
      if (!resolved.ok) {
        errors.push({
          field: 'load.joint',
          message:
            t('workbench.loads.error.joint-endpoint', {
              id: draft.jointId,
              type: t(
                draft.type === 'displacement'
                  ? 'workbench.load.type.displacement'
                  : 'workbench.load.type.nodal',
              ),
            }) +
            t('workbench.auto.8d575410df') +
            t('workbench.auto.9f0e6b9d1b') +
            t('workbench.auto.3c54c8a562'),
        })
      }
    }
  }

  if (draft.patternId === '' || draft.patternId === undefined) {
    errors.push({ field: 'patternId', message: t('workbench.auto.3a50577d8b') })
  } else if (!patterns.some((candidate) => candidate?.id === draft.patternId)) {
    errors.push({
      field: 'patternId',
      message: t('workbench.auto.02a51ad0fe', { p0: String(draft.patternId) }),
    })
  }

  if (draft.type === 'face-pressure') {
    // 面编号范围由**体块顶点数**决定（8 → hex8 6 面、4 → tet4 4 面）；与
    // 服务端 `checkFacePressureLoad` 同一套判据，但这里是即时反馈。
    if (member !== undefined && member.kind === 'solid') {
      // v7：体块顶点个数 = `member.joints` 长度。
      const vertices = Array.isArray(member.joints) ? member.joints : []
      const faceCount = vertices.length === 8 ? 6 : vertices.length === 4 ? 4 : undefined
      const face = parseOptionalNumber(String(draft.face ?? ''))
      if (faceCount === undefined) {
        errors.push({
          field: 'load.face',
          message:
            t('workbench.auto.6a2d93902d', { p0: String(member.id) }) +
            t('workbench.auto.4d4a4d15fa'),
        })
      } else if (face === undefined || !Number.isInteger(face) || face < 1 || face > faceCount) {
        errors.push({
          field: 'load.face',
          message:
            t('workbench.auto.d7a78bca62', { p0: String(faceCount) }) +
            t('workbench.auto.a741004d65', { p0: vertices.length === 8 ? 'hex8' : 'tet4' }) +
            t('workbench.auto.9daefdc763', { p0: JSON.stringify(draft.face) }),
        })
      }
    }
    const q = toSIValue('face-pressure', draft.value)
    if (q === undefined) {
      errors.push({
        field: 'load.q',
        message:
          t('workbench.auto.e6eef029d4') +
          t('workbench.auto.c2aa3caa87', { p0: JSON.stringify(draft.value) }),
      })
    } else if (q === 0) {
      errors.push({
        field: 'load.q',
        message: t('workbench.auto.db5321420c'),
      })
    }
    return errors
  }

  if (draft.type === 'temperature') {
    const uniformText = String(draft.dtUniform ?? '')
    const uniform = parseOptionalNumber(uniformText)
    if (uniformText.trim() === '') {
      errors.push({
        field: 'load.dtUniform',
        message: t('workbench.loads.temperature-required'),
      })
    } else if (uniform === undefined) {
      errors.push({
        field: 'load.dtUniform',
        message: t('workbench.auto.793fa6f38d', { p0: JSON.stringify(draft.dtUniform) }),
      })
    }
    const gradientText = String(draft.dtGradient ?? '')
    const gradient = gradientText.trim() === '' ? 0 : parseOptionalNumber(gradientText)
    if (gradient === undefined) {
      errors.push({
        field: 'load.dtGradient',
        message: t('workbench.auto.823b4b3558', { p0: JSON.stringify(draft.dtGradient) }),
      })
    }
    const alphaText = String(draft.alpha ?? '')
    const alpha = alphaText.trim() === '' ? undefined : parseOptionalNumber(alphaText)
    if (alphaText.trim() !== '' && (alpha === undefined || alpha <= 0)) {
      errors.push({
        field: 'load.alpha',
        message:
          t('workbench.auto.bdeabdf201', { p0: JSON.stringify(draft.alpha) }) +
          t('workbench.loads.temperature-alpha-rule'),
      })
    }
    // α 缺省链：留空 = 取构件材料 alphaT。材料也没有 alphaT 时，保存会造出
    // 一份**无法派生**的文档（temperature-alpha-missing 是 error）；而派生失败
    // 会让画布/求解不可用。编辑期就要拦住，别让用户先保存再发现打不开。
    if (alpha === undefined && member !== undefined) {
      // v8：材料在截面的 parts 里（构件没有 materialId）。温度荷载缺省取
      // 构件截面所有材料的 α（elastic.alpha，1/℃）；都缺时保存会造出一份
      // **无法派生**的文档，编辑期就拦住。
      const materials = memberMaterials(document, member)
      const usable = materials.filter(
        (material) =>
          typeof material?.elastic?.alpha === 'number' &&
          Number.isFinite(material.elastic.alpha) &&
          material.elastic.alpha > 0,
      )
      if (usable.length === 0) {
        const names =
          materials.length === 0
            ? t('workbench.loads.error.section-no-material', {
                section: String(
                  member.sectionId ?? t('workbench.loads.error.section-unspecified'),
                ),
              })
            : materials
                .map((material) => `${String(material.name ?? '')}（${String(material.id)}）`)
                .join('、')
        errors.push({
          field: 'load.alpha',
          message:
            t('workbench.auto.4413ddc1d5', { p0: String(member.id) }) +
            t('workbench.auto.32f7cf2677', { p0: names }) +
            t('workbench.auto.0b2e87b131') +
            t('workbench.auto.bef8e8af18'),
        })
      }
    }
    if (uniform === 0 && (gradient === undefined || gradient === 0)) {
      errors.push({
        field: 'load.dtUniform',
        message:
          t('workbench.auto.7cc0b98b6b') +
          t('workbench.auto.3d273a2c58'),
      })
    }
    // 体块只支持均匀升温：非零梯度在派生 / 内核都会失败，这里即时拦住。
    if (member !== undefined && member.kind === 'solid' && gradient !== undefined && gradient !== 0) {
      errors.push({
        field: 'load.dtGradient',
        message:
          t('workbench.auto.a03cf2a785', { p0: JSON.stringify(draft.dtGradient) }) +
          t('workbench.auto.5eb8ec2aa3'),
      })
    }
    return errors
  }

  if (draft.type === 'strain') {
    // 两种形态二选一：frame 标量 ε0 / 面内三分量。形态由 refresh 按目标给出
    // （`draft.strainForm`）；混合选择无法用一条荷载表达，直接拒绝。
    if (draft.strainForm === 'mixed') {
      errors.push({ field: 'targets', message: t('workbench.loads.strain-mixed-targets') })
      return errors
    }
    if (draft.strainForm === 'surface') {
      let hasNonZero = false
      let hasInvalid = false
      for (const key of STRAIN_SURFACE_DRAFT_KEYS) {
        const text = String(draft[key] ?? '')
        const value = parseOptionalNumber(text)
        if (text.trim() === '') {
          errors.push({
            field: `load.${key}`,
            message: t('workbench.loads.strain-required-surface'),
          })
          hasInvalid = true
          continue
        }
        if (value === undefined) {
          errors.push({
            field: `load.${key}`,
            message: t('workbench.auto.ee726710ca', { p0: STRAIN_SURFACE_LABELS[key], p1: JSON.stringify(text) }),
          })
          hasInvalid = true
          continue
        }
        if (value !== 0) hasNonZero = true
      }
      if (!hasInvalid && !hasNonZero) {
        errors.push({ field: 'load.epsX', message: t('workbench.loads.strain-empty-surface') })
      }
      return errors
    }
    const eps0Text = String(draft.eps0 ?? '')
    const eps0 = parseOptionalNumber(eps0Text)
    if (eps0Text.trim() === '') {
      errors.push({
        field: 'load.eps0',
        message: t('workbench.loads.strain-required'),
      })
    } else if (eps0 === undefined) {
      errors.push({
        field: 'load.eps0',
        message: t('workbench.auto.2019f930a3', { p0: JSON.stringify(draft.eps0) }),
      })
    } else if (eps0 === 0) {
      errors.push({
        field: 'load.eps0',
        message: t('workbench.loads.strain-empty'),
      })
    }
    return errors
  }

  if (draft.type === 'displacement') {
    // 六个分量可选：空串 = 0（未指定），非空必须是有限数；至少一个非零。
    // 单位固定为 m / rad，不做工程单位换算（位移不是力，换算会让 0.01 m 变成 10）。
    let hasNonZero = false
    for (const key of DISPLACEMENT_DRAFT_KEYS) {
      const text = String(draft[key] ?? '')
      if (text.trim() === '') continue
      const value = parseOptionalNumber(text)
      if (value === undefined) {
        errors.push({
          field: `load.${key}`,
          message: t('workbench.auto.5dac8ec437', { p0: key, p1: JSON.stringify(draft[key]) }),
        })
        continue
      }
      if (value !== 0) hasNonZero = true
    }
    if (errors.length === 0 && !hasNonZero) {
      errors.push({
        field: 'load.ux',
        message:
          t('workbench.auto.ce9a85a21f') +
          t('workbench.auto.d56963d0b1'),
      })
    }
    return errors
  }

  const si = toSIValue(draft.type, draft.value)
  if (si === undefined) {
    errors.push({
      field: draft.type === 'nodal' ? 'load.components' : 'load.q',
      message:
        t('workbench.auto.bc060a7dbc', { p0: unitOf(draft.type) }) +
        t('workbench.auto.c2aa3caa87', { p0: JSON.stringify(draft.value) }),
    })
  } else if (draft.type === 'nodal' && si === 0) {
    errors.push({
      field: 'load.components',
      message: t('workbench.auto.cb9d50f736'),
    })
  }

  if (draft.type === 'line') {
    // P339：整体 X/Y/Z 已接通（派生层投影到局部轴；轴向分量折算等效端力）。
    // 仍然拒绝**局部 u**：femrs frame3d 只声明 qv/qw，局部 u 是轴向均布，
    // 内核没有分布荷载入口。
    if (draft.coordinate === 'local' && draft.axis === 'u') {
      errors.push({
        field: 'load.direction',
        message: t('workbench.auto.f7aabdb5c1'),
      })
    }
    // j 端集度：留空 = 均布（= q1）；给了必须是有限数，且两端不能同时为 0
    // （派生层 line-load-empty 会让整条工况失败，入口就拦住）。
    const q2Text = String(draft.value2 ?? '')
    if (q2Text.trim() !== '') {
      const q2 = parseOptionalNumber(q2Text)
      if (q2 === undefined) {
        errors.push({ field: 'load.q2', message: t('workbench.loads.line.q2-invalid') })
      } else {
        const q1 = toSIValue('line', draft.value)
        if (q1 !== undefined && q1 === 0 && q2 === 0) {
          errors.push({ field: 'load.q2', message: t('workbench.loads.line.q1-q2-zero') })
        }
      }
    }
  } else if (draft.type === 'nodal' || draft.type === 'displacement') {
    // 节点荷载 / 强制位移**没有方向 / 位置字段**：分量按结点局部系解释，
    // 目标结点校验已在类型分支之前完成（见上）。
  } else {
    if (directionOf(draft.coordinate, draft.axis) === undefined) {
      errors.push({ field: 'load.direction', message: t('workbench.auto.161e749c50') })
    }
  }
  if (draft.type === 'surface') {
    const target = draft.transferTarget
    const distribution = draft.transferDistribution
    const targetSurfaceIds = Array.isArray(options.surfaceIds)
      ? options.surfaceIds
      : draft.memberId === '' || draft.memberId === undefined
        ? []
        : [draft.memberId]
    if (!SURFACE_TRANSFER_TARGETS.includes(target)) {
      errors.push({
        field: 'load.transfer.target',
        message: t('workbench.loads.transfer.error-target-required'),
      })
    } else {
      const shellLoadOnly =
        target === 'shell' &&
        targetSurfaceIds.some((id) => isSurfaceLoadOnlyMember(membersById(document).get(id)))
      if (shellLoadOnly) {
        errors.push({
          field: 'load.transfer.target',
          message: t('workbench.loads.transfer.error-shell-load-only'),
        })
      }
      // 旧文档（没有 transfer，或显式 transfer 但没动过）允许继续沿用 auto；
      // 新建 / 改动过导荷设置属于"新写入"，必须显式选单向或双向。
      const legacyAutoAllowed = draft.transferOrigin !== 'new' && draft.transferDirty !== true
      if (target === 'frames') {
        if (distribution === '' || distribution === undefined) {
          errors.push({
            field: 'load.transfer.distribution',
            message: t('workbench.loads.transfer.error-distribution-required'),
          })
        } else if (!SURFACE_TRANSFER_DISTRIBUTIONS.includes(distribution)) {
          errors.push({
            field: 'load.transfer.distribution',
            message: t('workbench.loads.transfer.error-distribution-required'),
          })
        } else if (distribution === 'auto' && !legacyAutoAllowed) {
          errors.push({
            field: 'load.transfer.distribution',
            message: t('workbench.loads.transfer.error-distribution-auto'),
          })
        }
      } else if (distribution !== '' && distribution !== undefined) {
        errors.push({
          field: 'load.transfer.distribution',
          message: t('workbench.loads.transfer.error-distribution-unexpected', {
            target,
          }),
        })
      }
      if (draft.transferMalformed === true) {
        errors.push({
          field: 'load.transfer',
          message: t('workbench.loads.transfer.error-malformed'),
        })
      }
    }
  }
  return errors
}

/**
 * 草稿 → 面荷载的 `transfer` 字段（假定已通过 `loadDraftErrors`）。
 *
 * 返回 `undefined` 表示**不写 transfer**：只有"旧文档本来没有 transfer，且
 * 用户没有改动导荷设置"才这样——旧文档默认语义逐位保留。新建荷载、改动过
 * 目标 / 分布的荷载都写显式字段；新写入的到框架必须显式 one-way / two-way，
 * 旧文档的 auto 只有在"没动过导荷设置"时才会原样保留。
 */
export function buildSurfaceTransferPayload(draft) {
  const target = draft.transferTarget
  if (!SURFACE_TRANSFER_TARGETS.includes(target)) {
    throw new Error('buildSurfaceTransferPayload：导荷目标非法，调用方必须先跑 loadDraftErrors。')
  }
  if (draft.transferOrigin === 'legacy' && draft.transferDirty !== true) return undefined
  const distribution = draft.transferDistribution
  if (draft.transferOrigin === 'explicit' && draft.transferDirty !== true) {
    // 旧文档已有 transfer：没动过就按原形状回去（原字段没有 distribution 时
    // 也不要凭空补一个 auto，避免把"旧默认"改写成显式值）。
    return target === 'frames' && draft.transferOriginalHadDistribution === true
      ? { target, distribution }
      : { target }
  }
  if (target === 'frames') {
    if (distribution !== 'one-way' && distribution !== 'two-way') {
      throw new Error(
        'buildSurfaceTransferPayload：到框架必须显式 one-way / two-way，调用方必须先跑 loadDraftErrors。',
      )
    }
    return { target, distribution }
  }
  return { target }
}

/** 草稿 → 提交给 `POST /api/struct/loads` 的 `load`（假定已通过校验）。 */
export function buildLoadPayload(draft) {
  const member = draft.memberId
  if (draft.type === 'face-pressure') {
    const face = Number(String(draft.face ?? '').trim())
    const q = toSIValue('face-pressure', draft.value)
    if (!Number.isInteger(face) || q === undefined) {
      throw new Error('buildLoadPayload：面压力面编号 / 集度非法，调用方必须先跑 loadDraftErrors。')
    }
    return { kind: 'face-pressure', member, face, q }
  }
  if (draft.type === 'temperature') {
    const dtUniform = parseOptionalNumber(draft.dtUniform)
    if (dtUniform === undefined) {
      throw new Error('buildLoadPayload：温度 dtUniform 非法，调用方必须先跑 loadDraftErrors。')
    }
    const gradientText = String(draft.dtGradient ?? '')
    const dtGradient = gradientText.trim() === '' ? 0 : parseOptionalNumber(gradientText)
    if (dtGradient === undefined) {
      throw new Error('buildLoadPayload：温度 dtGradient 非法，调用方必须先跑 loadDraftErrors。')
    }
    const alphaText = String(draft.alpha ?? '')
    const alpha = alphaText.trim() === '' ? undefined : parseOptionalNumber(alphaText)
    if (alphaText.trim() !== '' && alpha === undefined) {
      throw new Error('buildLoadPayload：温度 alpha 非法，调用方必须先跑 loadDraftErrors。')
    }
    // 省略为 0 的可选字段：IR 的"没有梯度"就是缺省，写 0 会让文档多一个
    // 不携带任何信息的键（也让编辑前后形状不一致）。
    return {
      kind: 'temperature',
      member,
      ...(draft.ignored === true ? { ignored: true } : {}),
      dtUniform,
      ...(dtGradient === 0 ? {} : { dtGradient }),
      ...(alpha === undefined ? {} : { alpha }),
    }
  }
  if (draft.type === 'strain') {
    if (draft.strainForm === 'surface') {
      const eps = STRAIN_SURFACE_DRAFT_KEYS.map((key) => parseOptionalNumber(draft[key]))
      if (eps.some((value) => value === undefined)) {
        throw new Error(
          'buildLoadPayload：面应变 εx / εy / γxy 非法，调用方必须先跑 loadDraftErrors。',
        )
      }
      // 断言说明：上面的 undefined 检查已保证三分量都是 number；元组长度由
      // STRAIN_SURFACE_DRAFT_KEYS 固定为 3，形状与文档层 `eps` 完全一致。
      return {
        kind: 'strain',
        member,
        ...(draft.ignored === true ? { ignored: true } : {}),
        eps: /** @type {[number, number, number]} */ (eps),
      }
    }
    if (draft.strainForm === 'mixed') {
      throw new Error(
        'buildLoadPayload：选择同时含框架与面，无法用一条应变荷载表达；调用方必须先跑 loadDraftErrors。',
      )
    }
    const eps0 = parseOptionalNumber(draft.eps0)
    if (eps0 === undefined) {
      throw new Error('buildLoadPayload：应变 eps0 非法，调用方必须先跑 loadDraftErrors。')
    }
    return {
      kind: 'strain',
      member,
      ...(draft.ignored === true ? { ignored: true } : {}),
      eps0,
    }
  }
  if (draft.type === 'displacement') {
    const components = {}
    let hasNonZero = false
    for (const key of DISPLACEMENT_DRAFT_KEYS) {
      const text = String(draft[key] ?? '')
      if (text.trim() === '') continue
      const value = parseOptionalNumber(text)
      if (value === undefined) {
        throw new Error(
          `buildLoadPayload：强制位移 ${key} 非法，调用方必须先跑 loadDraftErrors。`,
        )
      }
      // 0 分量不写：文档层"至少一个非零"，0 与缺省同义；写 0 只会让文档
      // 多一个不携带任何信息的键。
      if (value === 0) continue
      components[key] = value
      hasNonZero = true
    }
    if (!hasNonZero) {
      throw new Error(
        'buildLoadPayload：强制位移六个分量全为零，调用方必须先跑 loadDraftErrors。',
      )
    }
    return {
      kind: 'displacement',
      ...(draft.jointId === undefined ? {} : { joint: draft.jointId }),
      components,
    }
  }
  const si = toSIValue(draft.type, draft.value)
  if (si === undefined) {
    throw new Error('buildLoadPayload：数值非法，调用方必须先跑 loadDraftErrors。')
  }
  if (draft.type === 'nodal') {
    // 重力形式不写 components：文档层两种形式互斥，写空对象会变成
    // `nodal-load-form-conflict`。
    if (draft.coordinate === 'gravity') {
      return {
        kind: 'nodal',
        ...(draft.jointId === undefined ? {} : { joint: draft.jointId }),
        direction: 'gravity',
        q: si,
      }
    }
    return {
      kind: 'nodal',
      ...(draft.jointId === undefined ? {} : { joint: draft.jointId }),
      components: { [draft.component]: si },
    }
  }
  const direction = directionOf(draft.coordinate, draft.axis)
  if (direction === undefined) {
    throw new Error('buildLoadPayload：方向非法，调用方必须先跑 loadDraftErrors。')
  }
  // 线荷载的 j 端集度：留空 = 均布（不写 q2，旧文档逐位不变）；与 q1 相同也
  // 不写（语义等价，少一个文档键）。只有真正不同的两端集度才落文档。
  if (draft.type === 'line') {
    const q2Text = String(draft.value2 ?? '')
    if (q2Text.trim() === '') return { kind: 'line', member, direction, q: si }
    const q2SI = toSILineLoad(q2Text)
    if (q2SI === undefined) {
      throw new Error('buildLoadPayload：线荷载 q2 非法，调用方必须先跑 loadDraftErrors。')
    }
    return q2SI === si
      ? { kind: 'line', member, direction, q: si }
      : { kind: 'line', member, direction, q: si, q2: q2SI }
  }
  if (draft.type === 'surface') {
    const transfer = buildSurfaceTransferPayload(draft)
    return {
      kind: 'surface',
      member,
      direction,
      q: si,
      ...(transfer === undefined ? {} : { transfer }),
    }
  }
  return { kind: draft.type, member, direction, q: si }
}

/**
 * `apply` 请求的 `load`：把草稿里的 `member` 去掉——目标由 `targets` 决定，
 * 服务端逐目标填入 member / end。带上草稿的 member（施加模式下是空串）
 * 除了让请求体自相矛盾没有别的作用。
 */
export function buildApplyLoadPayload(draft) {
  const payload = buildLoadPayload(draft)
  // 目标由 `targets` 决定：构件 / 面荷载由服务端填 member；结点荷载 / 强制位移
  // 由服务端逐目标填 **joint**（v7 的持久身份）。草稿里的目标字段一律去掉。
  const { member: _member, joint: _joint, end: _end, ...rest } = payload
  void _member
  void _joint
  void _end
  return rest
}

/**
 * 跨内集中力（P6.6）的请求体：位置 + 六分量。
 *
 * 位置只送比例 `at`：距离（m）在不同杆长上含义不同，多目标时必须由服务端
 * 按各自杆长定位——界面输入的距离在第一根目标构件上换算成比例（见
 * {@link spanPositionOf}）。
 */
export function buildSpanPointPayload(draft, at) {
  const components = {}
  for (const key of SPAN_COMPONENT_KEYS) {
    const text = String(draft.spanComponents?.[key] ?? '')
    if (text.trim() === '') continue
    const value = parseOptionalNumber(text)
    if (value === undefined || value === 0) continue
    components[key] = value * 1000
  }
  return { at, components }
}

/* ─────────────────────────── DOM 小工具 ─────────────────────────── */

/*
 * 这一组导出给**同一客户端插件的其它对话框**复用（`case-dialog.js` /
 * `combination-dialog.js`）：三个窗口的输入行、标红与 footer 行为必须一致，
 * 各写一份迟早出现"一个窗口有红框、另一个只弹一句"。这里只做 DOM 构造，
 * 不含任何荷载 / 工况语义。
 */

export function el(doc, tag, className, text) {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export function textInput(doc, className, value) {
  const input = el(doc, 'input', className)
  input.type = 'text'
  input.value = value === undefined || value === null ? '' : String(value)
  return input
}

export function numberInput(doc, className, value) {
  const input = el(doc, 'input', className)
  input.type = 'number'
  input.step = 'any'
  input.value = value === undefined || value === null ? '' : String(value)
  return input
}

export function select(doc, className, choices, initial) {
  const control = el(doc, 'select', className)
  for (const choice of choices) {
    const option = el(doc, 'option', '', choice.label)
    option.value = choice.value
    if (choice.value === initial) option.selected = true
    // 「可见但禁用」的选项（未实现的工况类型 / 非线性策略）：用户需要看到它存在
    // 以及为什么不能选，而不是从列表里凭空消失（那会被读成"程序不知道它"）。
    if (choice.disabled === true) option.disabled = true
    if (typeof choice.title === 'string') option.title = choice.title
    control.append(option)
  }
  control.value = initial
  return control
}

/** 一行"标签 + 控件（+ 单位 / 说明）"。 */
export function fieldRow(doc, labelText, control, unitText) {
  const row = el(doc, 'div', 'load-field')
  row.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:26px'
  const label = el(doc, 'span', 'load-label', labelText)
  label.style.cssText = 'flex:0 0 84px;color:#9fb3c6;font:12px system-ui,sans-serif'
  control.style.cssText = `${control.style.cssText ?? ''};min-width:120px`
  row.append(label, control)
  if (unitText !== undefined) {
    // 允许传现成节点：数值行的单位文字要随类型变化，调用方需要保留引用去改它。
    if (typeof unitText === 'object' && unitText !== null) {
      row.append(unitText)
    } else {
      const unit = el(doc, 'span', 'load-unit', unitText)
      unit.style.cssText = 'color:#7c8b9a;font:11px system-ui,sans-serif'
      row.append(unit)
    }
  }
  return row
}

export function noteLine(doc, className, text) {
  const note = el(doc, 'div', className, text)
  note.style.cssText = 'color:#6f8093;font:11px/1.5 system-ui,sans-serif;min-height:16px'
  return note
}

export function button(doc, className, text, onClick) {
  const node = el(doc, 'button', className, text)
  node.type = 'button'
  node.style.cssText =
    'height:24px;padding:0 10px;border:1px solid #26313d;border-radius:var(--bio-radius-md);' +
    'background:#121922;color:#d8e2ec;font:inherit;font-size:12px;cursor:pointer'
  node.addEventListener('click', onClick)
  return node
}

export function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 确认能力（P155 起统一走平台消息对话框，不再退回浏览器原生 confirm）。
 *
 * 保留这个转发导出：combination / rigid-link 等对话框从这里拿 helper，
 * 直接 re-export `dialog-confirm.js` 的实现，避免两份语义。
 */
export { resolveConfirm }

/** 从 api / options 里找一个数据源（与 definitions-dialog 同一约定）。 */
export function resolveSource(api, options) {
  if (options?.source !== undefined && options.source !== null) return options.source
  return api?.structWorkbench
}

/**
 * 订阅"文档已变"事件，返回解除函数。
 *
 * 为什么对话框要自己订阅：AI 工具 / 脚本 / 另一个窗口都会写同一份文档，而
 * 对话框只在打开时读一次数据源。不订阅就会出现"树里已经有 AI 新建的材料/
 * 截面，Ribbon「定义」对话框的列表还是空的"——同一份文档，两块界面不同源。
 *
 * 数据源是可选能力：`source.on` 不存在（旧宿主/单测替身）时返回空解除函数，
 * 对话框照常工作，只是少了自动刷新。
 *
 * @param {object|undefined} source
 * @param {(payload?: unknown) => void} handler
 * @returns {() => void}
 */
export function onDocumentChanged(source, handler) {
  if (
    source === null ||
    source === undefined ||
    typeof source !== 'object' ||
    typeof source.on !== 'function' ||
    typeof handler !== 'function'
  ) {
    return () => {}
  }
  try {
    const off = source.on('struct/document-changed', handler)
    return typeof off === 'function' ? off : () => {}
  } catch (error) {
    console.warn('[bio-workbench-client] 订阅文档变更失败', error)
    return () => {}
  }
}

/** 给输入框标红 / 清除红框。 */
export function setInvalid(element, invalid) {
  if (element === undefined || element === null) return
  element.className = String(element.className ?? '').replace(/\s*is-invalid/g, '')
  element.style.borderColor = ''
  element.style.outline = ''
  if (!invalid) return
  element.className = `${element.className} is-invalid`
  element.style.borderColor = '#e05c5c'
  element.style.outline = '1px solid rgba(224, 92, 92, 0.35)'
}

/* ───────────────────── 表单原语工具箱（P2c1） ─────────────────────
 *
 * 四个对话框（工况 / 荷载 / 时程函数 / 质量源）共用同一套表单外观：
 *  - 有 `api.ui` 时用 bio-ui 的 Field/FormRow/TextInput/Select/Checkbox/Button/
 *    Card/Section/StatusChip/Toolbar 原语；
 *  - 旧宿主没有 `api.ui` 时退回同构的原生控件（token 类名 + 注入的少量布局
 *    CSS），行为一致、不半装配。
 *
 * 工具函数**不写内联样式**：所有布局/颜色走 `DIALOG_FORM_STYLES`（经宿主
 * `injectStylesOnce` 注入一次）或原语自带 token 样式。这样 check:styles 的
 * `inlineStyle` / `color` 计数只降不升。
 */

const DIALOG_FORM_STYLES_ID = 'bio-workbench.dialog-forms'

/** 对话框正文的布局类；只使用 `--bio-*` token。 */
export const DIALOG_FORM_STYLES = `
.bio-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  min-width: 0;
  min-height: 0;
}
.bio-dialog-form--scroll {
  overflow: auto;
  padding-right: 2px;
}
.bio-dialog-form--padded {
  box-sizing: border-box;
  width: 100%;
  padding: 10px 12px;
}
.bio-dialog-split > .bio-dialog-form {
  flex: 1 1 auto;
  min-width: 0;
}
.bio-form-field { min-width: 0; }
.bio-form-field--row .bio-ui-form-row-control {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
}
.load-root .bio-ui-form-row {
  min-height: 26px;
  padding: 0;
}
.bio-form-field--row .bio-ui-form-row-text {
  /* 缺省 96px 保持既有对话框观感；调用方给 FormRow 传 labelWidth 时，
     原语会在行元素上写 --bio-form-label-width。这里读同一个变量，避免
     这条旧规则（与 .bio-ui-form-row--fixed-label 同优先级、但通常后注入）
     把新能力静默盖掉。 */
  flex: 0 0 var(--bio-form-label-width, 96px);
}
.bio-form-field--row .bio-ui-form-row-control {
  flex: 1 1 auto;
  justify-content: flex-start;
  min-width: 0;
}
/* P155：行式字段里的下拉/输入必须先能收缩，否则 <select> 的 min-content（最长
   选项文本）会把整行撑出对话框，出现正文横向滚动条。 */
.bio-form-field--row .bio-ui-form-row-control > .bio-ui-select,
.bio-form-field--row .bio-form-control > .bio-ui-select,
.bio-form-field > .bio-ui-field-control > .bio-ui-select {
  min-width: 0;
  max-width: 100%;
}
.bio-form-field .bio-ui-select,
.bio-form-field .bio-ui-input {
  min-width: 0;
}
.bio-form-field--row .bio-ui-form-row-control > .bio-ui-select {
  flex: 1 1 180px;
  width: auto;
}
/* 显式宽度（kit.select({width}) / kit.text({width})）：
   行式字段的 flex-basis 非 auto 时，原语写在元素上的 width 会被忽略；
   带这个标记类时改回 flex:0 0 auto，让"按内容宽度"真正生效。
   没给宽度的下拉/输入不受影响，继续按原规则自适应。 */
.bio-form-field--row .bio-ui-form-row-control > .bio-ui-select.bio-form-fixed-width,
.bio-form-field--row .bio-ui-form-row-control > .bio-ui-input.bio-form-fixed-width {
  flex: 0 0 auto;
  /* 窄屏/窄栏兜底：按内容给的宽度不能把参数行顶出对话框。 */
  max-width: 100%;
}
.bio-form-field--row .bio-form-control {
  flex-wrap: nowrap;
}
.bio-form-field--row .bio-form-control > .bio-ui-select,
.bio-form-field--row .bio-form-control > .bio-ui-input {
  flex: 0 1 150px;
  width: auto;
  min-width: 0;
}
.bio-form-field--row .bio-form-control > .bio-form-unit {
  flex: 0 0 auto;
}
.bio-form-field > .bio-ui-field-control {
  display: flex;
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
}
.bio-form-field > .bio-ui-field-control > .bio-ui-input,
.bio-form-field > .bio-ui-field-control > .bio-ui-select {
  flex: 1 1 160px;
}
.bio-form-control {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
}
.bio-form-unit {
  color: var(--bio-muted);
  font: var(--bio-font-xs) system-ui, sans-serif;
  white-space: nowrap;
}
.bio-dialog-form > .bio-ui-chip,
.bio-dialog-form .bio-ui-section-body > .bio-ui-btn,
.bio-dialog-form .bio-ui-card-body > .bio-ui-btn,
.bio-dialog-form .bio-ui-section-body > .bio-ui-input,
.bio-dialog-form .bio-ui-section-body > .bio-ui-select {
  align-self: flex-start;
}
.bio-form-hint,
.bio-form-note {
  margin: 0;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
  white-space: pre-wrap;
}
.bio-form-note[data-tone="error"] { color: var(--bio-error-text); }
.bio-form-note[data-tone="warn"] { color: var(--bio-warn); }
.bio-form-note[data-tone="muted"] { color: var(--bio-muted); }
.bio-form-note[hidden] { display: none; }
.bio-form-error {
  margin: 0;
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
  white-space: pre-wrap;
}
.bio-form-error[hidden] { display: none; }
.bio-form-field.is-invalid .bio-ui-field-label,
.bio-form-field.is-invalid .bio-ui-form-row-label { color: var(--bio-error-text); }
.bio-form-input-number { width: 120px; }
.bio-form-input-short { width: 84px; }
.bio-form-input-long { width: 100%; }
.bio-form-textarea {
  width: 100%;
  min-height: 60px;
  box-sizing: border-box;
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: var(--bio-font-sm) / 1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.bio-form-textarea.is-invalid { border-color: var(--bio-error); }
.bio-form-file { display: none; }
.bio-form-radio-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-2) var(--bio-space-3);
  min-height: 24px;
}
.bio-form-radio {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--bio-text);
  font: var(--bio-font-sm) system-ui, sans-serif;
  cursor: pointer;
}
.bio-form-radio-input { accent-color: var(--bio-accent); }
.bio-form-radio.is-disabled { color: var(--bio-muted); cursor: default; }
.bio-form-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: var(--bio-space-1);
}
.bio-form-block {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-width: 0;
}
.bio-form-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
}
.bio-form-card-row {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-bg);
}
.bio-form-card-row.is-invalid { border-color: var(--bio-error); }
.bio-form-card-row--inline {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: center;
}
.bio-form-card-row--inline > .bio-ui-select {
  flex: 1 1 180px;
  width: auto;
  min-width: 0;
}
.bio-form-card-row--inline > .bio-ui-input {
  flex: 0 1 140px;
  width: auto;
}
.bio-form-card-row--inline > .bio-ui-input.bio-form-input-number,
.bio-form-card-row--inline > .bio-ui-input .bio-ui-input-control {
  width: 100%;
}
.case-th-scale { flex: 0 1 90px; }
.ms-pattern-factor { flex: 0 1 100px; }
.bio-form-inline-title {
  color: var(--bio-muted);
  font: var(--bio-font-xs) system-ui, sans-serif;
}
.bio-form-spacer { flex: 1 1 auto; }
.bio-ui-field[hidden],
.bio-ui-form-row[hidden],
.bio-ui-input[hidden],
.bio-ui-select[hidden],
.bio-ui-checkbox[hidden],
.bio-form-block[hidden],
.bio-form-field[hidden] { display: none !important; }
.bio-form-hidden { display: none !important; }
.bio-form-preview {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.bio-form-preview svg {
  width: 100%;
  height: 120px;
  background: var(--bio-bg);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.bio-form-preview .bio-form-preview-caption {
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
}
.bio-form-preview .bio-form-preview-error {
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.5 system-ui, sans-serif;
}
.bio-form-table {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 6px;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
}
.bio-form-table-caption {
  color: var(--bio-muted);
  font: var(--bio-font-xs) system-ui, sans-serif;
}
.bio-form-table-rows {
  display: flex;
  flex-direction: column;
  gap: 2px;
  max-height: 180px;
  overflow: auto;
}
.bio-form-table-row {
  display: flex;
  align-items: center;
  gap: 4px;
}
.bio-form-table-row.is-invalid { outline: 1px solid var(--bio-error); border-radius: var(--bio-radius-md); }
.bio-form-table-index {
  min-width: 32px;
  color: var(--bio-muted);
  font: var(--bio-font-xs) ui-monospace, monospace;
}
.bio-form-table-status {
  color: var(--bio-muted);
  font: var(--bio-font-xs) ui-monospace, monospace;
}
.bio-form-table-status[data-tone="error"] { color: var(--bio-error-text); }
.bio-form-table-message {
  min-height: 16px;
  color: var(--bio-text-dim);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
}
.bio-form-table-message[data-tone="error"] { color: var(--bio-error-text); }
.bio-form-table-paste { min-height: 44px; }
.bio-form-table-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.bio-form-table-import {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--bio-muted);
  font: var(--bio-font-xs) system-ui, sans-serif;
  cursor: pointer;
}
.bio-form-table-import-caption {
  display: inline-flex;
  align-items: center;
  height: var(--bio-control-sm);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-md);
  background: var(--bio-control-bg);
  color: var(--bio-text);
  font: var(--bio-font-xs) system-ui, sans-serif;
}
.bio-dialog-list-actions { display: flex; flex-wrap: wrap; gap: var(--bio-space-1); }
.bio-dialog-footer-error {
  flex: 1 1 auto;
  color: var(--bio-error-text);
  font: var(--bio-font-xs) / 1.4 system-ui, sans-serif;
  white-space: pre-wrap;
}
.bio-dialog-footer-error[hidden] { display: none; }
.bio-dialog-footer-actions {
  display: flex;
  align-items: center;
  gap: var(--bio-space-2);
}

/* ───────────────────── P2c2：轴网生成 / 组合 / 定义对话框 ─────────────────────
 *
 * 这三个对话框在 P2c2 迁到原语后，只保留各自的**布局类**（旧 DOM 类名不变，
 * 测试与验收脚本按类名定位）；颜色/间距/字号/圆角一律 --bio-* token，
 * 结构性数值（固定宽度、viewBox 内的 stroke-width）才写 px。
 * 选择器统一加一层父类（如 .defs-list .defs-list-item）提高优先级：原语样式
 * 在首次创建原语时注入，与本文件同源，靠"后注入覆盖"并不可靠。
 */

/* 轴网生成 */
.gen-root {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  box-sizing: border-box;
  padding: var(--bio-space-2) var(--bio-space-3) 0;
}
.gen-columns {
  display: flex;
  gap: var(--bio-space-3);
  flex: 1 1 auto;
  min-height: 0;
}
.gen-form {
  flex: 0 0 360px;
  width: 360px;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  overflow: auto;
  padding-right: var(--bio-space-1);
}
.gen-preview {
  flex: 0 0 300px;
  width: 300px;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  border-left: 1px solid var(--bio-line);
  padding-left: var(--bio-space-3);
}
.gen-preview-title {
  margin: 0;
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}
.gen-preview-note {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  min-height: 32px;
}
.gen-svg {
  display: block;
  background: var(--bio-bg);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
}
.gen-svg-placeholder { fill: var(--bio-muted); font-family: system-ui, sans-serif; font-size: var(--bio-font-sm); }
.gen-svg-label { fill: var(--bio-muted); font-family: system-ui, sans-serif; font-size: var(--bio-font-xs); }
.gen-svg-outline { fill: var(--bio-accent-dim); fill-opacity: 0.35; stroke: var(--bio-accent-border); stroke-width: 1; }
.gen-svg-grid { stroke: var(--bio-accent); stroke-width: 1; stroke-dasharray: 3 3; }
.gen-svg-dot { fill: var(--bio-accent-text); }
.gen-svg-floor { fill: var(--bio-accent-dim); fill-opacity: 0.5; stroke: var(--bio-accent-border); stroke-width: 0.8; }
.gen-svg-column { stroke: var(--bio-accent-border); stroke-width: 0.8; }
.gen-section-title {
  margin-top: var(--bio-space-1);
  padding-top: var(--bio-space-1);
  border-top: 1px solid var(--bio-line);
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  letter-spacing: 0.04em;
}
.gen-checks { display: flex; flex-wrap: wrap; gap: var(--bio-space-3); }
.gen-definitions { display: flex; gap: var(--bio-space-2); align-items: center; flex-wrap: wrap; }
.gen-load { display: flex; align-items: center; gap: var(--bio-space-2); flex-wrap: wrap; }
.gen-load-hint { color: var(--bio-muted); font-size: var(--bio-font-xs); }
.gen-spans,
.gen-heights {
  display: flex;
  flex-wrap: wrap;
  gap: var(--bio-space-1);
}
.gen-span,
.gen-height {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  white-space: nowrap;
}
.gen-count { width: 64px; }
.gen-span-input,
.gen-height-input { width: 58px; }
.gen-base { width: 96px; }
.gen-floor-dead { width: 72px; }
.gen-client-hint {
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  min-height: 16px;
}
.gen-summary {
  border-top: 1px solid var(--bio-line);
  margin-top: var(--bio-space-2);
  padding: var(--bio-space-1) 0;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  line-height: 1.6;
}
.gen-summary-creates { color: var(--bio-text-dim); font-size: var(--bio-font-xs); }
.gen-footer-error {
  flex: 1 1 auto;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.4;
}
.gen-form .bio-ui-form-row { min-height: 26px; padding: 0; gap: var(--bio-space-2); }
.gen-form .bio-ui-card-body { gap: var(--bio-space-2); }

/* 荷载组合 */
.combination-dialog-root {
  display: flex;
  flex-direction: column;
  /* 右栏必须吃掉左栏之外的全部宽度；否则分项行只按内容宽排版，长选项会
     把删除按钮压成细条。 */
  flex: 1 1 auto;
  min-width: 0;
  gap: var(--bio-space-2);
  overflow: auto;
  max-height: 100%;
  box-sizing: border-box;
}
.combination-factors-header { display: flex; align-items: center; gap: var(--bio-space-2); }
.combination-factors-title { color: var(--bio-text-dim); font-size: var(--bio-font-sm); }
.combination-factor-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--bio-space-1);
}
.combination-factor-row .bio-ui-select {
  flex: 1 1 200px;
  width: auto;
  min-width: 200px;
  max-width: 100%;
}
.combination-factor-row .bio-ui-input {
  flex: 0 0 80px;
  width: 80px;
}
.combination-factor-remove { flex: none; }
.combination-factor-value { width: 80px; }
.combination-error {
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  min-height: 16px;
  margin: 0;
}
.combination-footer-error {
  flex: 1 1 auto;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.4;
}
.combination-dialog-root .bio-ui-form-row { min-height: 26px; padding: 0; gap: var(--bio-space-2); }

/* 荷载施加对话框：选择摘要作为行动栏左侧说明（与指定类对话框同一条阅读顺序）。 */
.load-selection-summary {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0 var(--bio-space-2) 0 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.load-selection-summary:empty { display: none; }

/* 指定类对话框的行动栏：选择摘要靠左，按钮靠右（摘要可省略尾字，不挤按钮）。 */
.assign-dialog-lead {
  flex: 1 1 auto;
  min-width: 0;
  margin: 0 var(--bio-space-2) 0 0;
  color: var(--bio-muted);
  font-size: var(--bio-font-sm);
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 定义对话框（材料 / 截面） */
.defs-root {
  width: 100%;
  /* 对话框 body 现在统一有 --bio-dialog-padding（12px）内边距，这里不再
     叠加自己的留白——定义窗口是"左列表 + 右表单"的全出血布局，双份
     padding 会白吃掉 20px 且让两栏的边框离窗口边更远。留白由 body 一份
     提供；不要为这个对话框全局改 dialog 样式。 */
  padding: 0;
  box-sizing: border-box;
}
.defs-icon-btn.is-danger { color: var(--bio-error-text); }
.defs-icon-btn.is-danger:hover:not(:disabled) { color: var(--bio-error-text); }
.defs-form-pane {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  min-height: 0;
  overflow: auto;
  padding-right: 2px;
}
.defs-form-pane > .bio-ui-form-row,
.defs-form-pane > .bio-ui-card,
.defs-form-pane > .bio-ui-section,
.defs-form-pane > .defs-form-columns,
.defs-form-pane .bio-ui-form-row {
  /* 长表单靠滚动，不靠压缩子项：否则 32px 控件会被 26px 行高裁掉，
     连续两行控件实测会重叠 2px。 */
  flex: none;
}
.defs-form-pane > .bio-ui-card,
.defs-form-pane > .bio-ui-section {
  /* 组间 16px = 容器 gap 4px + 本 margin 12px；字段行之间仍保持 4px。 */
  margin-top: var(--bio-space-3);
}
.defs-form-pane .bio-ui-form-row { min-height: 26px; padding: 0; gap: var(--bio-space-2); }
.defs-fields-error,
.defs-params-error,
.defs-preview-error {
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  min-height: 16px;
  margin: 0;
}
.defs-usage,
.defs-material,
.defs-norm-note {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  margin: 0;
}
.defs-outline {
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  padding: var(--bio-space-1) var(--bio-space-2);
  height: 180px;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.defs-outline-title { color: var(--bio-muted); font-size: var(--bio-font-xs); }
.defs-outline-body {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.defs-outline-placeholder {
  color: var(--bio-muted);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
  text-align: center;
  padding: 0 var(--bio-space-2);
}
.defs-outline-svg { display: block; width: 100%; height: 100%; }
.defs-outline-shape {
  fill: var(--bio-text-dim);
  fill-opacity: 0.22;
  stroke: var(--bio-text-dim);
  stroke-width: 1.3;
  stroke-linejoin: round;
}
.defs-outline-axis { stroke: var(--bio-line-hover); stroke-width: 0.8; stroke-dasharray: 4 4; }
.defs-outline-axis-label { fill: var(--bio-muted); font-family: system-ui, sans-serif; font-size: 9px; }
.defs-outline-dimension { stroke: var(--bio-muted); stroke-width: 0.8; }
.defs-outline-dimension-label { fill: var(--bio-muted); font-family: system-ui, sans-serif; font-size: 9px; }
.defs-preview {
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-bg);
  padding: var(--bio-space-1) var(--bio-space-2);
  min-height: 56px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.defs-preview-title { color: var(--bio-muted); font-size: var(--bio-font-xs); }
.defs-preview-body { display: flex; flex-wrap: wrap; gap: 4px 14px; font-size: var(--bio-font-sm); }
.defs-preview-row { color: var(--bio-text); }
.defs-import-area { display: flex; flex-direction: column; gap: var(--bio-space-1); }
.defs-import-row { display: flex; align-items: center; gap: var(--bio-space-1); }
.defs-list-empty,
.defs-list-loading,
.defs-list-error {
  padding: 6px var(--bio-space-2);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-xs);
  line-height: 1.5;
}
.defs-list-error { color: var(--bio-error-text); }
.defs-dirty { color: var(--bio-warn); font-size: var(--bio-font-xs); }
.defs-footer-error {
  flex: 1 1 auto;
  color: var(--bio-error-text);
  font-size: var(--bio-font-xs);
  line-height: 1.4;
}
.load-picker-root { display: flex; flex-direction: column; gap: var(--bio-space-2); }
.load-picker-group { display: flex; flex-direction: column; gap: var(--bio-space-1); }
.load-picker-group-title {
  margin: 0;
  color: var(--bio-muted);
  font: var(--bio-font-sm) system-ui, sans-serif;
  font-weight: 600;
}
.load-picker-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-bg);
}
.load-picker-info { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; min-width: 0; }
.load-picker-kind { color: var(--bio-text); font: var(--bio-font-sm) system-ui, sans-serif; font-weight: 600; }
.load-picker-target { color: var(--bio-muted); font: var(--bio-font-xs) system-ui, sans-serif; }
.load-picker-empty { margin: 0; color: var(--bio-muted); font: var(--bio-font-sm) system-ui, sans-serif; }

/* Link 属性：3 个转动惯量 / 4 个 P-Delta 分量并排，不把标签挤成竖排。 */
.lp-rotInertia-row,
.lp-pDelta-row {
  display: flex;
  flex: 1 1 auto;
  gap: var(--bio-space-1);
  min-width: 0;
}
.lp-rotInertia-row > *,
.lp-pDelta-row > * { flex: 1 1 0; min-width: 0; }

.lp-fields-error { white-space: pre-line; }
.lp-directions-title {
  margin-top: var(--bio-space-2);
  color: var(--bio-text-dim);
  font-size: var(--bio-font-sm);
  font-weight: 600;
}
.lp-direction-card,
.lp-advanced {
  margin-top: var(--bio-space-1);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-bg);
}
.lp-direction-summary,
.lp-advanced-summary {
  padding: 6px 8px;
  color: var(--bio-text);
  font-size: var(--bio-font-sm);
  font-weight: 600;
  cursor: pointer;
  user-select: none;
}
.lp-direction-summary:hover,
.lp-advanced-summary:hover { background: var(--bio-row); }
.lp-direction-body,
.lp-advanced-body {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding: 0 var(--bio-space-2) var(--bio-space-2);
}
`

const dialogStyledDocuments = new WeakSet()

/** 懒注入表单布局样式；旧宿主没有 `injectStylesOnce` 时只失去观感，行为不变。 */
export function ensureDialogFormStyles(api, doc) {
  if (doc === null || doc === undefined || dialogStyledDocuments.has(doc)) return
  const inject = api?.injectStylesOnce
  if (typeof inject !== 'function') return
  try {
    inject(DIALOG_FORM_STYLES_ID, DIALOG_FORM_STYLES, { doc })
    dialogStyledDocuments.add(doc)
  } catch (error) {
    console.warn('[bio-workbench-client] dialog form style injection failed', error)
  }
}

function addClass(element, className) {
  if (className === undefined || className === '') return
  const current = new Set(String(element.className ?? '').split(/\s+/).filter(Boolean))
  for (const token of String(className).split(/\s+/).filter(Boolean)) current.add(token)
  element.className = [...current].join(' ')
}

function removeClass(element, className) {
  const remove = new Set(String(className).split(/\s+/).filter(Boolean))
  element.className = String(element.className ?? '')
    .split(/\s+/)
    .filter((token) => token !== '' && !remove.has(token))
    .join(' ')
}

/**
 * 原生控件兜底：元素/句柄形状与用到的原语子集保持一致。
 *
 * 旧宿主看不到 `FormRow/Field/TextInput/Select` 的新能力（`help` /
 * `labelWidth` / `width`）：这里的实现**接受并忽略**这些字段，不抛错、也
 * 不伪造「?」按钮（没有 tooltip 机制时，凭空放一个按钮反而让用户点了没反应）。
 * 业务侧因此可以无条件透传新参数，不必在每个调用点写能力判断。
 */
function createNativeUi(doc) {
  const button = (props = {}) => {
    const element = el(doc, 'button', 'bio-ui-btn')
    element.type = props.type ?? 'button'
    const label = el(doc, 'span', 'bio-ui-btn-label', props.label ?? '')
    element.append(label)
    if (props.className !== undefined) addClass(element, props.className)
    if (props.title !== undefined) element.title = props.title
    element.disabled = props.disabled === true
    let onClick = props.onClick ?? null
    const listener = () => {
      if (element.disabled) return
      onClick?.()
    }
    element.addEventListener('click', listener)
    return {
      element,
      update(patch = {}) {
        if (patch.label !== undefined) label.textContent = patch.label
        if (patch.disabled !== undefined) element.disabled = patch.disabled
        if (patch.title !== undefined) element.title = patch.title ?? ''
        if (patch.onClick !== undefined) onClick = patch.onClick
        if (patch.className !== undefined) {
          removeClass(element, element.dataset.bioExtraClass ?? '')
          addClass(element, patch.className)
          element.dataset.bioExtraClass = patch.className
        }
      },
      destroy() {
        element.removeEventListener('click', listener)
        element.remove()
      },
    }
  }
  const field = (props = {}, row = false) => {
    const element = el(doc, 'div', row ? 'bio-ui-form-row' : 'bio-ui-field')
    if (props.className !== undefined) addClass(element, props.className)
    const label = el(doc, row ? 'label' : 'label', row ? 'bio-ui-form-row-label' : 'bio-ui-field-label', props.label ?? '')
    const hint = el(doc, 'span', row ? 'bio-ui-form-row-hint' : 'bio-ui-field-hint', props.hint ?? '')
    hint.hidden = props.hint === undefined || props.hint === ''
    const controlSlot = el(doc, 'div', row ? 'bio-ui-form-row-control' : 'bio-ui-field-control')
    const error = el(doc, 'p', 'bio-ui-field-error', props.error ?? '')
    error.hidden = props.error === undefined || props.error === ''
    if (props.control !== undefined && props.control !== null) controlSlot.append(props.control)
    for (const child of props.children ?? []) controlSlot.append(child)
    element.append(label, controlSlot, hint, error)
    return {
      element,
      controlSlot,
      update(patch = {}) {
        if (patch.label !== undefined) label.textContent = patch.label
        if (patch.hint !== undefined) {
          hint.textContent = patch.hint ?? ''
          hint.hidden = patch.hint === undefined || patch.hint === ''
        }
        if (patch.error !== undefined) {
          error.textContent = patch.error ?? ''
          error.hidden = patch.error === undefined || patch.error === ''
        }
        if (patch.className !== undefined) addClass(element, patch.className)
      },
      destroy() { element.remove() },
    }
  }
  return {
    Button: button,
    IconButton: (props = {}) => {
      const handle = button({ ...props, label: props.icon ?? '' })
      handle.element.classList.add('bio-ui-btn--icon')
      return handle
    },
    Field: (props = {}) => field(props, false),
    FormRow: (props = {}) => field(props, true),
    TextInput: (props = {}) => {
      const element = el(doc, 'div', 'bio-ui-input')
      const input = el(doc, 'input', 'bio-ui-input-control')
      input.type = props.type ?? 'text'
      input.value = props.value ?? ''
      if (props.placeholder !== undefined) input.placeholder = props.placeholder
      if (props.id !== undefined) input.id = props.id
      if (props.name !== undefined) input.name = props.name
      if (props.ariaLabel !== undefined) input.setAttribute('aria-label', props.ariaLabel)
      input.addEventListener('input', () => props.onInput?.(input.value))
      input.addEventListener('change', () => props.onChange?.(input.value))
      element.append(input)
      return {
        element,
        input,
        update(patch = {}) {
          if (patch.value !== undefined) input.value = patch.value ?? ''
          if (patch.placeholder !== undefined) input.placeholder = patch.placeholder ?? ''
          if (patch.disabled !== undefined) input.disabled = patch.disabled
          if (patch.invalid !== undefined) input.setAttribute('aria-invalid', patch.invalid ? 'true' : 'false')
          if (patch.onInput !== undefined) input.oninput = patch.onInput
        },
        destroy() { element.remove() },
      }
    },
    Select: (props = {}) => {
      const element = el(doc, 'select', 'bio-ui-select')
      if (props.className !== undefined) addClass(element, props.className)
      let onChange = props.onChange ?? null
      const applyOptions = (items = []) => {
        element.replaceChildren()
        for (const item of items) {
          const option = el(doc, 'option', '', item.label)
          option.value = item.value
          if (item.disabled === true) option.disabled = true
          element.append(option)
        }
      }
      applyOptions(props.options ?? [])
      if (props.value !== undefined) element.value = props.value
      element.disabled = props.disabled === true
      element.addEventListener('change', () => onChange?.(element.value))
      return {
        element,
        update(patch = {}) {
          if (patch.options !== undefined) applyOptions(patch.options)
          if (patch.value !== undefined) element.value = patch.value ?? ''
          if (patch.disabled !== undefined) element.disabled = patch.disabled
          if (patch.invalid !== undefined) element.setAttribute('aria-invalid', patch.invalid ? 'true' : 'false')
          if (patch.onChange !== undefined) onChange = patch.onChange
        },
        destroy() { element.remove() },
      }
    },
    Checkbox: (props = {}) => {
      const element = el(doc, 'label', 'bio-ui-checkbox')
      const input = el(doc, 'input', 'bio-ui-checkbox-input')
      input.type = 'checkbox'
      input.checked = props.checked === true
      if (props.id !== undefined) input.id = props.id
      const text = el(doc, 'span', 'bio-ui-checkbox-text', props.label ?? '')
      element.append(input, text)
      input.addEventListener('change', () => props.onChange?.(input.checked))
      return {
        element,
        input,
        update(patch = {}) {
          if (patch.checked !== undefined) input.checked = patch.checked
          if (patch.disabled !== undefined) input.disabled = patch.disabled
          if (patch.label !== undefined) text.textContent = patch.label
        },
        destroy() { element.remove() },
      }
    },
    Card: (props = {}) => {
      const element = el(doc, 'div', 'bio-ui-card')
      if (props.className !== undefined) addClass(element, props.className)
      const title = el(doc, 'h3', 'bio-ui-card-title', props.title ?? '')
      title.hidden = props.title === undefined || props.title === ''
      const desc = el(doc, 'p', 'bio-ui-card-desc', props.description ?? '')
      desc.hidden = props.description === undefined || props.description === ''
      const head = el(doc, 'div', 'bio-ui-card-head')
      head.append(title, desc)
      head.hidden = title.hidden && desc.hidden
      const body = el(doc, 'div', 'bio-ui-card-body')
      for (const child of props.children ?? []) body.append(child)
      element.append(head, body)
      return {
        element,
        body,
        update() {},
        destroy() { element.remove() },
      }
    },
    Section: (props = {}) => {
      const element = el(doc, 'section', 'bio-ui-section')
      if (props.className !== undefined) addClass(element, props.className)
      const title = el(doc, 'h2', 'bio-ui-section-title', props.title ?? '')
      const desc = el(doc, 'p', 'bio-ui-section-desc', props.description ?? '')
      desc.hidden = props.description === undefined || props.description === ''
      const head = el(doc, 'div', 'bio-ui-section-head')
      head.append(title, desc)
      const body = el(doc, 'div', 'bio-ui-section-body')
      for (const child of props.children ?? []) body.append(child)
      element.append(head, body)
      return {
        element,
        body,
        update(patch = {}) {
          if (patch.title !== undefined) title.textContent = patch.title
          if (patch.description !== undefined) {
            desc.textContent = patch.description ?? ''
            desc.hidden = patch.description === undefined || patch.description === ''
          }
        },
        destroy() { element.remove() },
      }
    },
    StatusChip: (props = {}) => {
      const element = el(doc, 'span', `bio-ui-chip bio-ui-chip--${props.tone ?? 'muted'}`)
      if (props.className !== undefined) addClass(element, props.className)
      const text = el(doc, 'span', 'bio-ui-chip-text', props.text ?? '')
      element.append(text)
      return {
        element,
        update(patch = {}) {
          if (patch.text !== undefined) text.textContent = patch.text
          if (patch.tone !== undefined) {
            element.className = `bio-ui-chip bio-ui-chip--${patch.tone}`
            if (props.className !== undefined) addClass(element, props.className)
          }
        },
        destroy() { element.remove() },
      }
    },
    Toolbar: (props = {}) => {
      const element = el(doc, 'div', 'bio-ui-toolbar')
      element.setAttribute('role', 'toolbar')
      if (props.className !== undefined) addClass(element, props.className)
      for (const child of props.children ?? []) element.append(child)
      return {
        element,
        update(patch = {}) {
          if (patch.children !== undefined) {
            element.replaceChildren()
            for (const child of patch.children ?? []) element.append(child)
          }
        },
        destroy() { element.remove() },
      }
    },
    Spacer: () => {
      const element = el(doc, 'span', 'bio-ui-spacer')
      return { element, update() {}, destroy() { element.remove() } }
    },
    Switch: () => {
      const element = el(doc, 'button', 'bio-ui-switch')
      return { element, update() {}, destroy() { element.remove() } }
    },
  }
}

/**
 * 原生兜底：与 bio-ui 的 DialogListPane 保持同一份 DOM 结构与类名。
 * 旧宿主没有 `api.ui.DialogListPane` 时，组件行为与观感仍由共享样式承接。
 */
function createNativeDialogListPane(doc, opts = {}) {
  const pane = el(doc, 'section', 'bio-dialog-list-pane')
  if (opts.wide === true) addClass(pane, 'bio-dialog-list-pane--wide')
  if (opts.className !== undefined) addClass(pane, opts.className)
  const header = el(doc, 'div', 'bio-dialog-list-header')
  const title = el(doc, 'div', 'bio-dialog-list-title', opts.title ?? '')
  const actionsElement = el(doc, 'div', 'bio-dialog-list-actions')
  header.append(title, actionsElement)
  const list = el(doc, 'div', 'bio-dialog-list')
  if (opts.listClassName !== undefined) addClass(list, opts.listClassName)
  const empty = el(doc, 'p', 'bio-dialog-list-empty')
  if (opts.emptyClassName !== undefined) addClass(empty, opts.emptyClassName)
  empty.hidden = true
  pane.append(header, list)

  let actionNodes = opts.actions ?? []
  let items = opts.children ?? []
  let emptyText = opts.emptyText ?? null

  const syncActions = () => {
    actionsElement.replaceChildren(...actionNodes)
    actionsElement.hidden = actionNodes.length === 0
  }
  const syncItems = () => {
    list.replaceChildren()
    if (items.length === 0) {
      if (emptyText !== null && emptyText !== '') {
        empty.textContent = emptyText
        empty.hidden = false
        list.append(empty)
      } else {
        empty.hidden = true
      }
      return
    }
    for (const item of items) {
      addClass(item, 'bio-dialog-list-item')
      list.append(item)
    }
  }
  syncActions()
  syncItems()

  return {
    element: pane,
    header,
    titleElement: title,
    actions: actionsElement,
    list,
    empty,
    setTitle(value) { title.textContent = value },
    setActions(next) {
      actionNodes = next ?? []
      syncActions()
    },
    setItems(next) {
      items = next ?? []
      syncItems()
    },
    setEmpty(value) {
      emptyText = value
      if (items.length === 0) syncItems()
    },
    update(patch = {}) {
      if (patch.title !== undefined) title.textContent = patch.title
      if (patch.actions !== undefined) actionNodes = patch.actions ?? []
      if (patch.children !== undefined) items = patch.children ?? []
      if (patch.emptyText !== undefined) emptyText = patch.emptyText
      if (patch.wide !== undefined) {
        if (patch.wide) addClass(pane, 'bio-dialog-list-pane--wide')
        else removeClass(pane, 'bio-dialog-list-pane--wide')
      }
      syncActions()
      syncItems()
    },
    destroy() { pane.remove() },
  }
}

/** 原生兜底：与 bio-ui 的 FormGrid 保持同一套 CSS 变量与类名。 */
function createNativeFormGrid(doc, opts = {}) {
  const element = el(doc, 'div', 'bio-ui-form-grid')
  if (opts.density === 'compact') addClass(element, 'bio-ui-form-grid--compact')
  if (opts.className !== undefined) addClass(element, opts.className)
  if (opts.columns !== undefined) {
    element.style.setProperty('--bio-form-grid-columns', String(opts.columns))
  }
  if (opts.labelWidth !== undefined) {
    element.style.setProperty('--bio-form-grid-label-width', `${opts.labelWidth}px`)
  }
  for (const child of opts.children ?? []) element.append(child)
  return {
    element,
    update(patch = {}) {
      if (patch.children !== undefined) {
        element.replaceChildren(...(patch.children ?? []))
      }
      if (patch.columns !== undefined) {
        element.style.setProperty('--bio-form-grid-columns', String(patch.columns))
      }
      if (patch.labelWidth !== undefined) {
        if (patch.labelWidth === null) element.style.removeProperty('--bio-form-grid-label-width')
        else element.style.setProperty('--bio-form-grid-label-width', `${patch.labelWidth}px`)
      }
      if (patch.density !== undefined) {
        if (patch.density === 'compact') addClass(element, 'bio-ui-form-grid--compact')
        else removeClass(element, 'bio-ui-form-grid--compact')
      }
    },
    destroy() { element.remove() },
  }
}

/**
 * 建一个对话框表单工具箱。
 *
 * 返回的控件包装统一暴露 `{ element, native, value, setValue, setInvalid,
 * setDisabled, setVisible, destroy }`；调用方只依赖这层契约，不直接碰
 * `bio-ui-*` 内部类名。
 */
export function createDialogKit(api, doc) {
  ensureDialogFormStyles(api, doc)
  const ui = api?.ui
  const has = (name) => ui !== null && typeof ui === 'object' && typeof ui[name] === 'function'
  const primitives = has('TextInput') && has('Select') && has('Button') && has('Field') && has('FormRow')
  const kit = primitives ? ui : createNativeUi(doc)

  /**
   * 字段包装。
   *
   * `help` / `labelWidth` / `width` 是 2026-12 新增的原语能力：说明文字收进
   * 标签后的「?」（长解释不占参数行高）、同一列表单用同一个 `labelWidth`
   * 对齐控件左边缘、控件按内容宽度而不是撑满整列。旧宿主没有这些能力时，
   * 下面的 `createNativeUi` 兜底会**接受并忽略**它们（观感降级，行为不变），
   * 所以这里无条件透传，不做能力探测——分支越少，迁移越不容易漏字段。
   *
   * 为什么 `row:true` 时不把 `error` 交给 FormRow：FormRow 原语目前只有
   * hint/help，没有错误行；既有调用方用 `setError()` 写入 controlSlot 里的
   * `.bio-form-error`，这条路径继续保留。
   */
  const wrapField = (opts) => {
    const controlElement = opts.control.element
    const unitElement = opts.unit === undefined || opts.unit === ''
      ? null
      : el(doc, 'span', 'bio-form-unit', opts.unit)
    const controlSlotNodes = [controlElement, ...(unitElement === null ? [] : [unitElement])]
    const row = opts.row === true
    let handle
    if (row) {
      handle = kit.FormRow(
        {
          label: opts.label,
          hint: opts.hint,
          help: opts.help,
          labelWidth: opts.labelWidth,
          width: opts.width,
          children: controlSlotNodes,
          className: `bio-form-field bio-form-field--row${opts.className === undefined ? '' : ` ${opts.className}`}`,
        },
        { doc },
      )
    } else {
      handle = kit.Field(
        {
          label: opts.label,
          hint: opts.hint,
          error: opts.error,
          help: opts.help,
          labelWidth: opts.labelWidth,
          width: opts.width,
          control: controlElement,
          children: unitElement === null ? [] : [unitElement],
          className: `bio-form-field${opts.className === undefined ? '' : ` ${opts.className}`}`,
        },
        { doc },
      )
    }
    const errorElement = row
      ? el(doc, 'p', 'bio-form-error')
      : null
    if (errorElement !== null) {
      errorElement.hidden = true
      handle.controlSlot.append(errorElement)
    }
    return {
      element: handle.element,
      controlSlot: handle.controlSlot,
      setError(message) {
        const text = message === undefined || message === null ? '' : String(message)
        if (row) {
          errorElement.textContent = text
          errorElement.hidden = text === ''
        } else {
          handle.update({ error: text })
        }
        handle.element.dataset.invalid = text === '' ? 'false' : 'true'
      },
      setHint(message) {
        handle.update({ hint: message === undefined || message === null ? '' : String(message) })
      },
      setVisible(visible) {
        handle.element.hidden = visible !== true
      },
      destroy() { handle.destroy?.() },
    }
  }

  const field = (opts) => wrapField({ ...opts, row: opts.row === true })

  const text = (opts = {}) => {
    if (has('TextInput')) {
      const handle = kit.TextInput(
        {
          type: opts.type ?? 'text',
          value: opts.value ?? '',
          placeholder: opts.placeholder,
          id: opts.id,
          name: opts.name,
          ariaLabel: opts.ariaLabel,
          // 宽度按内容给（如 5 位数字约 72px）：行内/定义类表单里让输入框
          // 撑满整列会把单位后缀挤到下一行，也让同列输入框右边缘参差。
          width: opts.width,
          // 不要用 `bio-form-input`：钢结构/混凝土设计插件的 form-kit 在全局
          // 样式里定义了 `.bio-form-input { border: 1px ... }`，而 bio-ui 的
          // TextInput 外壳已经包含带边框的 `.bio-ui-input-control`，两者叠加
          // 会在输入框左右出现"双框"。这里用结构工作台自己的命名空间。
          className: 'struct-form-input',
          onInput: opts.onInput,
          onChange: opts.onChange,
        },
        { doc },
      )
      if (opts.width !== undefined) addClass(handle.element, 'bio-form-fixed-width')
      if (opts.className !== undefined) addClass(handle.input, opts.className)
      const native = handle.input
      return {
        element: handle.element,
        native,
        get value() { return native.value },
        setValue(value) { handle.update({ value: value === undefined || value === null ? '' : String(value) }) },
        setInvalid(invalid) {
          handle.update({ invalid: invalid === true })
          native.setAttribute('aria-invalid', invalid === true ? 'true' : 'false')
          native.dataset.invalid = invalid === true ? 'true' : 'false'
          if (invalid === true) addClass(native, 'is-invalid')
          else removeClass(native, 'is-invalid')
        },
        setDisabled(disabled) { handle.update({ disabled: disabled === true }) },
        setVisible(visible) { handle.element.hidden = visible !== true },
        focus() { native.focus?.() },
        destroy() { handle.destroy?.() },
      }
    }
    const input = el(doc, 'input', `bio-ui-input-control${opts.className === undefined ? '' : ` ${opts.className}`}`)
    input.type = opts.type ?? 'text'
    input.value = opts.value ?? ''
    if (opts.placeholder !== undefined) input.placeholder = opts.placeholder
    if (opts.id !== undefined) input.id = opts.id
    if (opts.name !== undefined) input.name = opts.name
    input.addEventListener('input', () => opts.onInput?.(input.value))
    input.addEventListener('change', () => opts.onChange?.(input.value))
    return {
      element: input,
      native: input,
      get value() { return input.value },
      setValue(value) { input.value = value === undefined || value === null ? '' : String(value) },
      setInvalid(invalid) {
        input.setAttribute('aria-invalid', invalid === true ? 'true' : 'false')
        if (invalid === true) addClass(input, 'is-invalid')
        else removeClass(input, 'is-invalid')
      },
      setDisabled(disabled) { input.disabled = disabled === true },
      setVisible(visible) { input.hidden = visible !== true },
      focus() { input.focus?.() },
      destroy() { input.remove() },
    }
  }

  /**
   * 数字输入：仍走 `TextInput({type:'number'})`，而不是 `NumberInput` 原语。
   *
   * 为什么不在这一批换成 NumberInput：全仓 20 多个对话框用 `kit.number`
   * 建控件、再由 `kit.field` 追加 `unit` 后缀；NumberInput 会自己渲染单位与
   * 步进按钮，直接替换会出现两份单位并改变 `onInput` 回调签名。这一批只做
   * **宽度透传**，`width` 经 `text()` 落到 `TextInput` 上；等后续批次统一
   * 数值控件时再迁移，避免同一次改动里叠两种行为变化。
   */
  const number = (opts = {}) => text({ ...opts, type: 'number' })

  const select = (opts = {}) => {
    if (has('Select')) {
      const handle = kit.Select(
        {
          options: opts.options ?? [],
          value: opts.value,
          disabled: opts.disabled,
          id: opts.id,
          name: opts.name,
          ariaLabel: opts.ariaLabel,
          // 宽度只透传原语的 `width`；行式字段的旧 flex 规则会用 flex-basis
          // 盖掉元素自身的 width，所以同时打一个标记类（见 DIALOG_FORM_STYLES
          // 里的 `.bio-form-fixed-width`），让"给了宽度"时真正按内容宽排版。
          width: opts.width,
          onChange: opts.onChange,
        },
        { doc },
      )
      if (opts.width !== undefined) addClass(handle.element, 'bio-form-fixed-width')
      if (opts.className !== undefined) addClass(handle.element, opts.className)
      const native = handle.element
      return {
        element: native,
        native,
        get value() { return native.value },
        setValue(value) { handle.update({ value: value === undefined || value === null ? '' : String(value) }) },
        setOptions(options, value) {
          handle.update({ options })
          if (value !== undefined) handle.update({ value: value === undefined || value === null ? '' : String(value) })
        },
        setInvalid(invalid) {
          handle.update({ invalid: invalid === true })
          native.setAttribute('aria-invalid', invalid === true ? 'true' : 'false')
          if (invalid === true) addClass(native, 'is-invalid')
          else removeClass(native, 'is-invalid')
        },
        setDisabled(disabled) { handle.update({ disabled: disabled === true }) },
        setVisible(visible) { native.hidden = visible !== true },
        destroy() { handle.destroy?.() },
      }
    }
    const control = el(doc, 'select', `bio-ui-select${opts.className === undefined ? '' : ` ${opts.className}`}`)
    const applyOptions = (options = []) => {
      control.replaceChildren()
      for (const item of options) {
        const option = el(doc, 'option', '', item.label)
        option.value = item.value
        if (item.disabled === true) option.disabled = true
        control.append(option)
      }
    }
    applyOptions(opts.options ?? [])
    if (opts.value !== undefined) control.value = opts.value
    control.disabled = opts.disabled === true
    control.addEventListener('change', () => opts.onChange?.(control.value))
    return {
      element: control,
      native: control,
      get value() { return control.value },
      setValue(value) { control.value = value === undefined || value === null ? '' : String(value) },
      setOptions(options, value) {
        applyOptions(options)
        if (value !== undefined) control.value = value
      },
      setInvalid(invalid) {
        control.setAttribute('aria-invalid', invalid === true ? 'true' : 'false')
        if (invalid === true) addClass(control, 'is-invalid')
        else removeClass(control, 'is-invalid')
      },
      setDisabled(disabled) { control.disabled = disabled === true },
      setVisible(visible) { control.hidden = visible !== true },
      destroy() { control.remove() },
    }
  }

  const checkbox = (opts = {}) => {
    if (has('Checkbox')) {
      const handle = kit.Checkbox(
        {
          checked: opts.checked === true,
          label: opts.label,
          id: opts.id,
          disabled: opts.disabled,
          onChange: opts.onChange,
        },
        { doc },
      )
      if (opts.className !== undefined) {
        addClass(handle.input, opts.className)
        addClass(handle.element, `${opts.className}-wrapper`)
      }
      const native = handle.input
      return {
        element: handle.element,
        native,
        get checked() { return native.checked },
        setChecked(checked) { handle.update({ checked: checked === true }) },
        setDisabled(disabled) { handle.update({ disabled: disabled === true }) },
        setVisible(visible) { handle.element.hidden = visible !== true },
        setInvalid(invalid) {
          if (invalid === true) addClass(native, 'is-invalid')
          else removeClass(native, 'is-invalid')
        },
        destroy() { handle.destroy?.() },
      }
    }
    const wrapper = el(doc, 'label', 'bio-ui-checkbox')
    const input = el(doc, 'input', `bio-ui-checkbox-input${opts.className === undefined ? '' : ` ${opts.className}`}`)
    input.type = 'checkbox'
    input.checked = opts.checked === true
    const caption = el(doc, 'span', 'bio-ui-checkbox-text', opts.label ?? '')
    wrapper.append(input, caption)
    input.addEventListener('change', () => opts.onChange?.(input.checked))
    return {
      element: wrapper,
      native: input,
      get checked() { return input.checked },
      setChecked(checked) { input.checked = checked === true },
      setDisabled(disabled) { input.disabled = disabled === true },
      setVisible(visible) { wrapper.hidden = visible !== true },
      setInvalid(invalid) {
        if (invalid === true) addClass(input, 'is-invalid')
        else removeClass(input, 'is-invalid')
      },
      destroy() { wrapper.remove() },
    }
  }

  const actionButton = (opts = {}) => {
    if (has('Button')) {
      const handle = kit.Button(
        {
          label: opts.label ?? '',
          variant: opts.variant ?? 'secondary',
          size: opts.size ?? 'sm',
          title: opts.title,
          disabled: opts.disabled,
          onClick: opts.onClick,
        },
        { doc },
      )
      if (opts.className !== undefined) addClass(handle.element, opts.className)
      if (opts.action !== undefined) handle.element.dataset.action = opts.action
      return {
        element: handle.element,
        handle,
        get disabled() { return handle.element.disabled },
        setLabel(label) { handle.update({ label }) },
        setDisabled(disabled) { handle.update({ disabled: disabled === true }) },
        setLoading(loading) { handle.update({ loading: loading === true }) },
        setTitle(title) { handle.update({ title }) },
        focus() { handle.element.focus?.() },
        destroy() { handle.destroy?.() },
      }
    }
    const node = el(doc, 'button', `bio-ui-btn${opts.className === undefined ? '' : ` ${opts.className}`}`)
    node.type = 'button'
    node.textContent = opts.label ?? ''
    if (opts.title !== undefined) node.title = opts.title
    if (opts.action !== undefined) node.dataset.action = opts.action
    node.disabled = opts.disabled === true
    node.addEventListener('click', () => {
      if (!node.disabled) opts.onClick?.()
    })
    return {
      element: node,
      handle: null,
      get disabled() { return node.disabled },
      setLabel(label) { node.textContent = label },
      setDisabled(disabled) { node.disabled = disabled === true },
      setLoading(loading) { node.disabled = loading === true || node.disabled },
      setTitle(title) { node.title = title ?? '' },
      focus() { node.focus?.() },
      destroy() { node.remove() },
    }
  }

  /**
   * 纯图标按钮：删除行内「×」这类没有可见文字的动作。
   *
   * `ariaLabel` 必填（原语契约），旧宿主退回带 aria-label 的原生按钮；
   * 图标字形由调用方给（`×` / `＋`），与 Button 的 `icon` 语义一致。
   */
  const iconButton = (opts = {}) => {
    if (has('IconButton')) {
      const handle = kit.IconButton(
        {
          icon: opts.icon,
          ariaLabel: opts.ariaLabel ?? opts.icon,
          variant: opts.variant ?? 'ghost',
          size: opts.size ?? 'sm',
          title: opts.title,
          disabled: opts.disabled,
          onClick: opts.onClick,
        },
        { doc },
      )
      if (opts.className !== undefined) addClass(handle.element, opts.className)
      if (opts.action !== undefined) handle.element.dataset.action = opts.action
      return {
        element: handle.element,
        handle,
        setDisabled(disabled) { handle.update({ disabled: disabled === true }) },
        setTitle(title) { handle.update({ title }) },
        destroy() { handle.destroy?.() },
      }
    }
    const node = el(
      doc,
      'button',
      `bio-ui-btn bio-ui-btn--icon bio-ui-btn--ghost bio-ui-btn--sm${opts.className === undefined ? '' : ` ${opts.className}`}`,
    )
    node.type = 'button'
    node.textContent = opts.icon ?? '×'
    node.setAttribute('aria-label', String(opts.ariaLabel ?? opts.icon ?? '×'))
    if (opts.title !== undefined) node.title = opts.title
    if (opts.action !== undefined) node.dataset.action = opts.action
    node.disabled = opts.disabled === true
    node.addEventListener('click', () => {
      if (!node.disabled) opts.onClick?.()
    })
    return {
      element: node,
      handle: null,
      setDisabled(disabled) { node.disabled = disabled === true },
      setTitle(title) { node.title = title ?? '' },
      destroy() { node.remove() },
    }
  }

  const status = (opts = {}) => {
    if (has('StatusChip')) {
      const handle = kit.StatusChip(
        { text: opts.text ?? '', tone: opts.tone ?? 'muted', className: opts.className },
        { doc },
      )
      return {
        element: handle.element,
        update(text, tone) { handle.update({ text, tone }) },
        destroy() { handle.destroy?.() },
      }
    }
    const node = el(doc, 'span', `bio-ui-chip bio-ui-chip--${opts.tone ?? 'muted'}${opts.className === undefined ? '' : ` ${opts.className}`}`)
    node.textContent = opts.text ?? ''
    return {
      element: node,
      update(text) { node.textContent = text },
      destroy() { node.remove() },
    }
  }

  const section = (opts = {}) => {
    const handle = has('Section')
      ? kit.Section({ title: opts.title, description: opts.description, children: opts.children ?? [], className: opts.className, density: opts.density }, { doc })
      : createNativeUi(doc).Section(opts)
    return {
      element: handle.element,
      body: handle.body,
      setBody(children) { handle.update({ children }) },
      destroy() { handle.destroy?.() },
    }
  }

  const card = (opts = {}) => {
    const handle = has('Card')
      ? kit.Card({ title: opts.title, description: opts.description, children: opts.children ?? [], padding: 'sm', className: opts.className }, { doc })
      : createNativeUi(doc).Card(opts)
    return {
      element: handle.element,
      body: handle.body,
      setBody(children) { handle.update({ children }) },
      destroy() { handle.destroy?.() },
    }
  }

  const toolbar = (opts = {}) => {
    const handle = has('Toolbar')
      ? kit.Toolbar({ children: opts.children ?? [], align: opts.align, className: opts.className }, { doc })
      : createNativeUi(doc).Toolbar(opts)
    return {
      element: handle.element,
      setChildren(children) { handle.update({ children }) },
      destroy() { handle.destroy?.() },
    }
  }

  /**
   * 对话框左侧列表：统一「标题 + 操作按钮 / 可滚动列表」结构。
   * 旧宿主退回原生实现，但 DOM 结构与类名保持一致。
   */
  const dialogListPane = (opts = {}) => {
    if (typeof kit.DialogListPane === 'function') {
      return kit.DialogListPane({
        title: opts.title ?? '',
        actions: opts.actions,
        children: opts.children,
        emptyText: opts.emptyText,
        className: opts.className,
        listClassName: opts.listClassName,
        emptyClassName: opts.emptyClassName,
        wide: opts.wide,
      }, { doc })
    }
    return createNativeDialogListPane(doc, opts)
  }

  /** 表单网格：旧宿主退回同构 div + CSS 变量。 */
  const formGrid = (opts = {}) => {
    if (typeof kit.FormGrid === 'function') {
      return kit.FormGrid({
        children: opts.children,
        columns: opts.columns,
        density: opts.density,
        labelWidth: opts.labelWidth,
        className: opts.className,
      }, { doc })
    }
    return createNativeFormGrid(doc, opts)
  }

  const note = (className, textValue, tone = '') => {
    const node = el(doc, 'p', `bio-form-note${className === undefined ? '' : ` ${className}`}`, textValue ?? '')
    if (tone !== '') node.dataset.tone = tone
    return node
  }

  return {
    doc,
    primitive: primitives,
    field,
    text,
    number,
    select,
    checkbox,
    button: actionButton,
    iconButton,
    status,
    section,
    card,
    toolbar,
    dialogListPane,
    formGrid,
    note,
    textarea(opts = {}) {
      const node = el(doc, 'textarea', `bio-form-textarea${opts.className === undefined ? '' : ` ${opts.className}`}`)
      node.value = opts.value ?? ''
      node.rows = opts.rows ?? 4
      if (opts.placeholder !== undefined) node.placeholder = opts.placeholder
      node.addEventListener('input', () => opts.onInput?.(node.value))
      return {
        element: node,
        native: node,
        get value() { return node.value },
        setValue(value) { node.value = value ?? '' },
        setInvalid(invalid) {
          if (invalid === true) addClass(node, 'is-invalid')
          else removeClass(node, 'is-invalid')
        },
        setVisible(visible) { node.hidden = visible !== true },
        destroy() { node.remove() },
      }
    },
    element: (tag, className, textValue) => el(doc, tag, className, textValue),
    row(className, ...children) {
      const node = el(doc, 'div', `bio-form-row${className === undefined ? '' : ` ${className}`}`)
      node.append(...children)
      return node
    },
    block(className, ...children) {
      const node = el(doc, 'div', `bio-form-block${className === undefined ? '' : ` ${className}`}`)
      node.append(...children)
      return node
    },
  }
}

/**
 * 打开「施加荷载」对话框。
 *
 * @param {object} api 客户端插件 facade（必须有 `openDialog`；`notify` / `setStatus` 可选）
 * @param {{
 *   source?: object,
 *   target?: { kind?: string, id?: number },
 *   initialType?: 'nodal' | 'line' | 'temperature' | 'strain' | 'surface' | 'displacement',
 *   lockType?: boolean,
 *   targetScope?: 'frame' | 'surface' | 'solid',
 *   surfaceTransferMode?: 'shell' | 'frames-or-joints',
 *   dialogId?: string,
 *   dialogTitle?: string,
 *   store?: object,
 *   initial?: { patternId: number, loadIndex: number, load: object },
 *   displayMode?: () => string,
 *   onChanged?: () => void,
 *   confirm?: (message: string) => boolean,
 * }} [options]
 */
export function openLoadEditorDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.auto.7d87661ad2'))
  }
  const source = resolveSource(api, options)
  const store = options.store
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.saveLoad !== 'function'
  ) {
    api.notify?.(
      t('workbench.auto.e7f32cdae9') +
        t('workbench.auto.9f8205eb26'),
      'error',
    )
    return undefined
  }

  let document_ = null
  try {
    document_ = source.document()
  } catch (error) {
    api.notify?.(t('workbench.auto.d14fc9bfd5', { p0: messageOf(error) }), 'error')
    return undefined
  }

  const confirm = resolveConfirm(api, options.confirm)
  const initialPatternId =
    options.initial?.patternId ??
    (Array.isArray(document_.patterns) ? document_.patterns[0]?.id : undefined) ??
    ''
  /**
   * `initialType` 只影响**新建**；编辑既有荷载时类型由那条荷载决定，锁定类型
   * 也不适用（用户需要看到真实类型并可选地改正它）。
   */
  const editingInitial = options.initial !== undefined
  const requestedType =
    options.initialType === SPAN_POINT_TYPE
      ? SPAN_POINT_TYPE
      : normalizeLoadType(options.initialType)
  const initialType = editingInitial
    ? normalizeLoadType(options.initial.load?.kind) ?? 'line'
    : requestedType ?? 'line'
  const lockType = !editingInitial && options.lockType === true
  // Ribbon 的每个入口是一个独立命令：对话框标题 / id 不能只按荷载 kind 推导
  // （否则温度在框架和面两个入口会复用同一个对话框、互相抢焦点）。
  const dialogId =
    editingInitial
      ? LOAD_DIALOG_IDS.apply
      : lockType
        ? options.dialogId ?? applyDialogIdFor(initialType)
        : LOAD_DIALOG_IDS.apply
  const dialogTitle =
    editingInitial
      ? t('workbench.loads.edit-load')
      : typeof options.dialogTitle === 'string' && options.dialogTitle.trim() !== ''
        ? options.dialogTitle
        : requestedType !== undefined
          ? loadApplyTitle(requestedType)
          : t('workbench.load.apply')
  const targetScope = editingInitial ? undefined : options.targetScope
  const surfaceTransferMode = editingInitial ? undefined : options.surfaceTransferMode
  /**
   * 选择快照（P6.5）：**打开对话框这一刻**的选中对象。之后用户改选择不影响本次，
   * 否则"填表期间点了一下画布"就会把目标换掉。`options.selectionSet` 由命令层
   * 传入；旧调用点只有单对象 `target`，这里降级成等价集合。
   */
  const selectionSnapshot =
    options.selectionSet !== undefined && options.selectionSet !== null
      ? {
          members: Array.isArray(options.selectionSet.members)
            ? [...options.selectionSet.members]
            : [],
          nodes: Array.isArray(options.selectionSet.nodes) ? [...options.selectionSet.nodes] : [],
        }
      : options.target !== undefined && options.target !== null
        ? {
            members:
              options.target.kind === 'member' && typeof options.target.id === 'number'
                ? [options.target.id]
                : [],
            nodes:
              options.target.kind === 'node' && typeof options.target.id === 'number'
                ? [options.target.id]
                : [],
          }
        : { members: [], nodes: [] }
  // 编辑既有荷载：目标就是那条荷载引用的构件，与当前选择无关。
  const targetResolution = editingInitial
    ? { memberId: '', jointId: '', note: '', problem: '' }
    : { memberId: '', jointId: '', note: '', problem: '' }
  let draft = editingInitial
    ? draftFromLoad(document_, options.initial.patternId, options.initial.loadIndex, options.initial.load)
    : blankLoadDraft({
        patternId: initialPatternId,
        type: initialType,
        coordinate: defaultCoordinateFor(initialType),
      })
  /** 选择解析的说明（锚点规范化 / 跳过原因）；施加模式下每次 refresh 现算。 */
  let editing = editingInitial
    ? { patternId: options.initial.patternId, loadIndex: options.initial.loadIndex }
    : null
  let saving = false
  let closed = false
  let dirty = false
  let stopApplyLock = () => {}
  let stopConfirmLock = () => {}

  const handle = openWorkbenchDialog(api, {
    // 五个施加入口各一个 id：同一 id 的 `openDialog` 只会把旧窗口提到最前，
    // 不会按新命令重建类型。通用 id 留给底栏荷载表的「编辑」入口。
    id: dialogId,
    title: dialogTitle,
    ...APPLY_DIALOG_SIZE,
    onBeforeClose: () => {
      if (!dirty || closed) return true
      // P155：确认对话框是异步的；onBeforeClose 接受 boolean | Promise<boolean>。
      if (confirm === undefined) return true
      return confirm(t('workbench.loads.confirm-close'))
    },
    onClose: () => {
      stopApplyLock()
      stopConfirmLock()
      closed = true
    },
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = el(doc, 'div', 'bio-dialog-form bio-dialog-form--scroll bio-dialog-form--padded load-root')

  /* ── 目标（来自当前选择，只读） / 样式 / 施加模式 ───────────── */
  const selectionSummary = kit.note('load-selection-summary', '')
  const selectionDetail = kit.note('load-selection-detail', '')
  const styleSelect = kit.select({ className: 'load-pattern' })
  const openNewPattern = () => {
    openPatternDialog(api, {
      source,
      store,
      confirm,
      onSaved: (createdId) => {
        reloadDocument()
        if (typeof createdId === 'number') draft.patternId = createdId
        renderPatterns()
        refresh()
      },
    })
  }
  const newPatternButton = kit.button({
    label: t('workbench.loads.new-pattern'),
    className: 'load-new-pattern',
    variant: 'secondary',
    onClick: openNewPattern,
  })
  const styleField = kit.field({
    label: t('workbench.auto.be77739ce3'),
    row: true,
    control: styleSelect,
    className: 'load-style-field',
  })
  styleField.controlSlot.append(newPatternButton.element)

  /*
   * 施加模式（P6.5 §2）：默认叠加。覆盖只删"本样式 / 同 load kind / 同目标"
   * 的既有条目——别的样式与别的类型不动，这一点由服务端保证、预览如实说
   * "将覆盖 N 条"。
   */
  const modeInputs = new Map()
  const modeRow = el(doc, 'div', 'bio-form-radio-row load-mode-row')
  for (const mode of [
    { value: 'append', labelKey: 'workbench.loads.mode.append' },
    { value: 'replace', labelKey: 'workbench.loads.mode.replace' },
  ]) {
    const label = el(doc, 'label', 'bio-form-radio load-mode-option')
    const input = el(doc, 'input', `bio-form-radio-input load-mode-input load-mode-${mode.value}`)
    input.type = 'radio'
    input.name = 'load-mode'
    input.value = mode.value
    input.checked = draft.mode === mode.value
    input.addEventListener('change', () => {
      if (!input.checked) return
      draft.mode = mode.value
      dirty = true
      refresh()
    })
    label.append(input, el(doc, 'span', 'load-mode-option-label', t(mode.labelKey)))
    modeInputs.set(mode.value, input)
    modeRow.append(label)
  }
  const modeField = kit.field({
    label: t('workbench.loads.mode'),
    row: true,
    control: { element: modeRow },
    className: 'load-mode-field',
  })
  const modeNote = kit.note('load-mode-note', '')

  /* ── 类型（锁定入口只读；通用入口用单选） ─────────────────── */
  const typeInputs = new Map()
  const typeRow = el(doc, 'div', 'bio-form-radio-row load-type-row')
  if (lockType) {
    const locked = el(doc, 'span', 'load-type-locked', loadTypeLabel(draft.type))
    const lockedNote = el(doc, 'span', 'load-type-locked-hint', t('workbench.loads.type-locked'))
    lockedNote.title = t('workbench.loads.type-locked-hint')
    typeRow.append(locked, lockedNote)
  } else {
    for (const type of LOAD_TYPE_OPTIONS) {
      const label = el(doc, 'label', 'bio-form-radio load-type-option')
      const input = el(doc, 'input', `bio-form-radio-input load-type-input load-type-${type.value}`)
      input.type = 'radio'
      input.name = 'load-type'
      input.value = type.value
      input.checked = draft.type === type.value
      input.addEventListener('change', () => {
        if (!input.checked || lockType) return
        draft.type = type.value
        switchType()
      })
      label.append(input, el(doc, 'span', 'load-type-option-label', type.label))
      typeInputs.set(type.value, input)
      typeRow.append(label)
    }
  }
  const typeField = kit.field({
    label: t('workbench.auto.064c623d55'),
    row: true,
    control: { element: typeRow },
    className: 'load-type-field',
  })

  /*
   * 显式忽略（只对温度 / 应变荷载显示）：把它从阻断性的"目标 / 分析类型
   * 不支持"错误降级为文档里可见、可恢复的忽略状态。派生层跳过该条荷载，
   * 文档校验给出 warning；设计验算不再因忽略荷载 warning 被禁用。
   */
  const ignoredCheckbox = kit.checkbox({
    className: 'load-ignored-checkbox',
    label: t('workbench.loads.ignored-option'),
    checked: draft.ignored === true,
    onChange: (checked) => {
      draft.ignored = checked === true
      dirty = true
      refresh()
    },
  })
  const ignoredBlock = kit.block(
    'load-ignored-block',
    ignoredCheckbox.element,
    kit.note('load-ignored-note', t('workbench.loads.ignored-note')),
  )
  ignoredBlock.hidden = true

  /* ── 分量 / 坐标 ─────────────────────────────────────────── */
  const directionSelect = kit.select({ className: 'load-direction' })
  const coordinateSelect = kit.select({
    className: 'load-coordinate',
    options: coordinateOptionsFor(draft.type),
    value: draft.coordinate,
  })
  const directionControls = el(doc, 'div', 'bio-form-control')
  directionControls.append(
    directionSelect.element,
    el(doc, 'span', 'bio-form-unit', t('workbench.loads.coordinate')),
    coordinateSelect.element,
  )
  const directionRow = kit.field({
    label: t('workbench.auto.07005677a2'),
    row: true,
    control: { element: directionControls },
    className: 'load-direction-row',
  })

  /* ── 节点荷载：分量 + 端点位置 ────────────────────────────── */
  const componentSelect = kit.select({
    className: 'load-component',
    options: NODAL_COMPONENT_OPTIONS,
    value: draft.component,
  })
  // 节点荷载 / 强制位移**没有位置行**（ADR-0057）：目标只按结点选择，
  // 这里只剩分量（或重力方向下的 q）。
  const nodalControls = el(doc, 'div', 'bio-form-control')
  nodalControls.append(componentSelect.element)
  const nodalRow = kit.field({
    label: t('workbench.auto.97b19b581b'),
    row: true,
    control: { element: nodalControls },
    className: 'load-nodal-row',
  })
  const nodalNote = kit.note(
    'load-nodal-note',
    t('workbench.auto.ca26a8116a') +
      t('workbench.auto.58aff0c820'),
  )

  /* ── 实体面压力：面编号 ───────────────────────────────────── */
  const faceInput = kit.number({ className: 'load-face', value: draft.face })
  const faceRow = kit.field({
    label: t('workbench.auto.6cf272108d'),
    control: faceInput,
    unit: '1–6 / 1–4',
    className: 'load-face-row',
  })
  const faceNote = kit.note(
    'load-face-note',
    t('workbench.auto.e07298b0c1') +
      t('workbench.auto.da14873b31'),
  )

  /* ── 数值 / 温度 / 应变 / 强制位移 ────────────────────────── */
  const valueInput = kit.number({ className: 'load-value', value: draft.value })
  const valueUnit = el(doc, 'span', 'bio-form-unit load-value-unit', unitOf(draft.type))
  const valueControls = el(doc, 'div', 'bio-form-control')
  valueControls.append(valueInput.element, valueUnit)
  const signHint = el(
    doc,
    'span',
    'bio-form-hint load-sign-hint',
    draft.type === 'nodal'
      ? t('workbench.loads.sign-hint-nodal')
      : draft.type === 'face-pressure'
        ? t('workbench.auto.40d8bc5e66')
        : t('workbench.loads.sign-hint-axis'),
  )
  valueControls.append(signHint)
  const valueRow = kit.field({
    label: t('workbench.auto.80ad2848c2'),
    control: { element: valueControls },
    className: 'load-value-row',
  })

  /* ── 面荷载导荷（ADR-0077）：按荷载指派的目标 / 分布 ─────────────── */
  const transferTargetSelect = kit.select({ className: 'load-transfer-target' })
  const transferTargetRow = kit.field({
    label: t('workbench.loads.transfer.target'),
    row: true,
    control: transferTargetSelect,
    help: t('workbench.loads.transfer.help'),
    className: 'load-transfer-target-row',
  })
  const transferDistributionSelect = kit.select({ className: 'load-transfer-distribution' })
  const transferDistributionRow = kit.field({
    label: t('workbench.loads.transfer.distribution'),
    row: true,
    control: transferDistributionSelect,
    className: 'load-transfer-distribution-row',
  })
  const transferNote = kit.note('load-transfer-note', '')

  /* ── 线荷载分布形式（P6.5 §7.3）：i / j 两端集度 + 快捷形状 + 合力预览 ── */
  const lineQ2Input = kit.number({ className: 'load-value2', value: draft.value2 })
  const lineQ2Row = kit.field({
    label: t('workbench.loads.line.q2'),
    control: lineQ2Input,
    unit: 'kN/m',
    hint: t('workbench.loads.line.q2-hint'),
    className: 'load-value2-row',
  })
  const lineShapeRow = el(doc, 'div', 'bio-form-control load-line-shape-row')
  const lineShapeButtons = new Map()
  for (const shape of [
    { value: 'uniform', labelKey: 'workbench.loads.line.shape-uniform' },
    { value: 'triangle', labelKey: 'workbench.loads.line.shape-triangle' },
    { value: 'trapezoid', labelKey: 'workbench.loads.line.shape-trapezoid' },
  ]) {
    const shapeButton = kit.button({
      label: t(shape.labelKey),
      className: `load-line-shape load-line-shape-${shape.value}`,
      variant: 'secondary',
      onClick: () => applyLineShape(shape.value),
    })
    lineShapeButtons.set(shape.value, shapeButton)
    lineShapeRow.append(shapeButton.element)
  }
  const lineShapeField = kit.field({
    label: t('workbench.auto.7ede5e90be'),
    row: true,
    control: { element: lineShapeRow },
    className: 'load-line-shape-field',
  })
  const lineResultant = kit.note('load-line-resultant', t('workbench.loads.line.resultant-unknown'))

  /* ── 跨内集中力（P6.6）：位置 + 六分量 ────────────────────── */
  const spanAtInput = kit.number({ className: 'load-span-at', value: draft.at })
  const spanDistanceInput = kit.number({
    className: 'load-span-distance',
    value: draft.spanDistance,
  })
  const spanAtControls = el(doc, 'div', 'bio-form-control')
  spanAtControls.append(
    spanAtInput.element,
    el(doc, 'span', 'bio-form-unit', 'a/L'),
    spanDistanceInput.element,
    el(doc, 'span', 'bio-form-unit', 'm'),
  )
  const spanPositionRow = kit.field({
    label: t('workbench.loads.span.position'),
    row: true,
    control: { element: spanAtControls },
    hint: t('workbench.loads.span.position-hint'),
    className: 'load-span-position-row',
  })
  const spanComponentInputs = new Map()
  const spanComponentRows = []
  const spanComponentRowByKey = new Map()
  for (const key of SPAN_COMPONENT_KEYS) {
    const input = kit.number({
      className: `load-span-component load-span-${key}`,
      value: draft.spanComponents?.[key] ?? '',
    })
    input.native.addEventListener('input', () => {
      draft.spanComponents[key] = input.value
      dirty = true
      refresh()
    })
    const row = kit.field({
      label: key.toUpperCase(),
      control: input,
      unit: spanComponentUnit(key),
      className: `load-span-component-${key}-row`,
    })
    spanComponentInputs.set(key, input)
    spanComponentRows.push(row)
    spanComponentRowByKey.set(key, row)
  }
  const spanComponentsNote = kit.note('load-span-components-note', t('workbench.loads.span.components'))
  const spanPreview = kit.note('load-span-preview', '')
  spanAtInput.native.addEventListener('input', () => {
    draft.at = spanAtInput.value
    // 位置与距离互斥：改了 a/L 就清掉距离，避免两个输入各说一套。
    if (spanAtInput.value.trim() !== '') {
      draft.spanDistance = ''
      spanDistanceInput.setValue('')
    }
    dirty = true
    refresh()
  })
  spanDistanceInput.native.addEventListener('input', () => {
    draft.spanDistance = spanDistanceInput.value
    if (spanDistanceInput.value.trim() !== '') {
      draft.at = ''
      spanAtInput.setValue('')
    }
    dirty = true
    refresh()
  })

  const dtUniformInput = kit.number({ className: 'load-dt-uniform', value: draft.dtUniform })
  const dtGradientInput = kit.number({ className: 'load-dt-gradient', value: draft.dtGradient })
  const alphaInput = kit.number({ className: 'load-alpha', value: draft.alpha })
  const dtUniformRow = kit.field({
    label: t('workbench.loads.field.dt-uniform'),
    control: dtUniformInput,
    unit: '°C',
    className: 'load-dt-uniform-row',
  })
  const dtGradientRow = kit.field({
    label: t('workbench.loads.field.dt-gradient'),
    control: dtGradientInput,
    unit: '°C',
    className: 'load-dt-gradient-row',
  })
  const alphaRow = kit.field({
    label: t('workbench.loads.field.alpha'),
    control: alphaInput,
    unit: '1/℃',
    className: 'load-alpha-row',
  })
  const temperatureNote = kit.note(
    'load-temperature-note',
    t('workbench.loads.temperature-note'),
  )
  const eps0Input = kit.number({ className: 'load-eps0', value: draft.eps0 })
  const eps0Row = kit.field({
    label: t('workbench.loads.field.eps0'),
    control: eps0Input,
    unit: '—',
    className: 'load-eps0-row',
  })
  /*
   * 面应变荷载的三分量：εx / εy / γxy，无量纲、壳单元局部轴。
   *
   * 三行各自独立（不是一个数组输入）：错误提示要能指回具体分量，用户也要能
   * 看到"γxy 是工程剪应变"这一条。形态（frame / surface）由 refresh 按目标决定，
   * 两套行互斥显示——同时摆出来会让用户以为可以都填。
   */
  const strainSurfaceInputs = new Map()
  const strainSurfaceRows = []
  const strainSurfaceRowByKey = new Map()
  for (const key of STRAIN_SURFACE_DRAFT_KEYS) {
    const input = kit.number({ className: `load-${key}`, value: draft[key] })
    const labelKey =
      key === 'epsX'
        ? 'workbench.loads.field.eps-x'
        : key === 'epsY'
          ? 'workbench.loads.field.eps-y'
          : 'workbench.loads.field.eps-gamma'
    const row = kit.field({
      label: t(labelKey),
      control: input,
      unit: '—',
      className: `load-${key}-row`,
    })
    strainSurfaceInputs.set(key, input)
    strainSurfaceRows.push(row)
    strainSurfaceRowByKey.set(key, row)
    input.native.addEventListener('input', () => {
      draft[key] = input.value
      dirty = true
      refresh()
    })
  }
  const strainNote = kit.note('load-strain-note', t('workbench.loads.strain-note'))

  /*
   * 强制节点位移的六个分量：平动 m、转动 rad。
   *
   * 六行各自独立（不是"分量下拉 + 一个数值"）：指定位移允许同时给平动与转动，
   * 下拉只能表达一个分量；而且位移单位是 m / rad，与结点荷载的 N / N·m 不同，
   * 共用"数值"行会让用户把 0.01 m 当 0.01 N 填。
   */
  const displacementInputs = new Map()
  const displacementRows = []
  const documentRows = new Map()
  for (const key of DISPLACEMENT_DRAFT_KEYS) {
    const input = kit.number({ className: `load-displacement-${key}`, value: draft[key] })
    const field = kit.field({
      label: t(`workbench.loads.field.${key}`),
      control: input,
      unit: displacementUnitOf(key),
      className: `load-displacement-${key}-row`,
    })
    displacementRows.push(field)
    displacementInputs.set(key, input)
    documentRows.set(key, field)
    input.native.addEventListener('input', () => {
      draft[key] = input.value
      dirty = true
      refresh()
    })
  }
  const displacementNote = kit.note(
    'load-displacement-note',
    t('workbench.loads.displacement-note'),
  )

  const errorLine = kit.status({ text: '', tone: 'error', className: 'load-error' })
  errorLine.element.hidden = true
  const statusLine = kit.note('load-status', '')

  // 选择摘要放行动栏最左侧（与"指定"类对话框一致）：左侧"这次作用在哪"、
  // 右侧"应用/确定"，标题栏只留标题。
  root.append(
    selectionDetail,
    styleField.element,
    typeField.element,
    ignoredBlock,
    modeField.element,
    modeNote,
    directionRow.element,
    nodalRow.element,
    nodalNote,
    faceRow.element,
    faceNote,
    valueRow.element,
    transferTargetRow.element,
    transferDistributionRow.element,
    transferNote,
    lineQ2Row.element,
    lineShapeField.element,
    lineResultant,
    spanPositionRow.element,
    spanComponentsNote,
    ...spanComponentRows.map((field) => field.element),
    spanPreview,
    dtUniformRow.element,
    dtGradientRow.element,
    alphaRow.element,
    temperatureNote,
    eps0Row.element,
    ...strainSurfaceRows.map((row) => row.element),
    strainNote,
    ...displacementRows.map((field) => field.element),
    displacementNote,
    errorLine.element,
    statusLine,
  )
  handle.body.append(root)

  const footerError = el(doc, 'span', 'bio-dialog-footer-error load-footer-error')
  footerError.hidden = true
  const footerActions = el(doc, 'div', 'bio-dialog-footer-actions')
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'load-cancel',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('dialog.apply'),
    className: 'load-apply',
    onClick: () => {
      void save(false)
    },
  })
  const confirmButton = kit.button({
    label: t('dialog.ok'),
    className: 'load-confirm',
    variant: 'primary',
    onClick: () => {
      void save(true)
    },
  })
  // 锁定 / 求解中只禁用写文档的提交按钮；字段与预览仍可查看。
  stopApplyLock = bindLockedButton(applyButton, store).stop
  stopConfirmLock = bindLockedButton(confirmButton, store).stop
  footerActions.append(cancelButton.element, applyButton.element, confirmButton.element)
  handle.footer.append(selectionSummary, footerError, footerActions)

  styleSelect.native.addEventListener('change', () => {
    if (styleSelect.value === '__new__') {
      styleSelect.setValue(String(draft.patternId ?? ''))
      openNewPattern()
      return
    }
    const id = Number(styleSelect.value)
    draft.patternId = Number.isFinite(id) ? id : ''
    dirty = true
    refresh()
  })
  directionSelect.native.addEventListener('change', () => {
    draft.axis = directionSelect.value
    dirty = true
    refresh()
  })
  coordinateSelect.native.addEventListener('change', () => {
    draft.coordinate = coordinateSelect.value
    dirty = true
    // 坐标系决定轴下拉是否可见：切到重力后"轴"没有意义，必须立刻收起，
    // 否则用户会以为还要选一个方向。
    renderDirectionControls()
    refresh()
  })
  componentSelect.native.addEventListener('change', () => {
    draft.component = componentSelect.value
    dirty = true
    refresh()
  })
  transferTargetSelect.native.addEventListener('change', () => {
    draft.transferTarget = transferTargetSelect.value
    draft.transferDirty = true
    draft.transferMalformed = false
    // 换目标后旧的 distribution 不再有意义：到壳 / 到角点不接受它；到框架
    // 也要让用户重新明确选单向 / 双向（auto 仅旧文档兼容）。
    if (draft.transferTarget !== 'frames') draft.transferDistribution = ''
    dirty = true
    refresh()
  })
  transferDistributionSelect.native.addEventListener('change', () => {
    draft.transferDistribution = transferDistributionSelect.value
    draft.transferDirty = true
    draft.transferMalformed = false
    dirty = true
    refresh()
  })
  faceInput.native.addEventListener('input', () => {
    draft.face = faceInput.value
    dirty = true
    refresh()
  })
  valueInput.native.addEventListener('input', () => {
    draft.value = valueInput.value
    dirty = true
    refresh()
  })
  lineQ2Input.native.addEventListener('input', () => {
    draft.value2 = lineQ2Input.value
    dirty = true
    refresh()
  })
  dtUniformInput.native.addEventListener('input', () => {
    draft.dtUniform = dtUniformInput.value
    dirty = true
    refresh()
  })
  dtGradientInput.native.addEventListener('input', () => {
    draft.dtGradient = dtGradientInput.value
    dirty = true
    refresh()
  })
  alphaInput.native.addEventListener('input', () => {
    draft.alpha = alphaInput.value
    dirty = true
    refresh()
  })
  eps0Input.native.addEventListener('input', () => {
    draft.eps0 = eps0Input.value
    dirty = true
    refresh()
  })

  function reloadDocument() {
    try {
      document_ = source.document()
    } catch {
      // 读不到文档时保留上一份：保存成功后仍要能画表单，下一次 refresh 会再读。
    }
  }

  function renderDirectionControls() {
    const line = draft.type === 'line'
    const nodal = draft.type === 'nodal'

    // 坐标系选项按类型给出可施加的组合；切类型时把旧值收敛到合法值。
    // 面 / 框架荷载的默认是重力方向（用户裁决 P16），只有从其它类型切过来、
    // 或旧草稿带着不适用于新类型的方向时才回落到这个默认。
    const coordinateOptions = coordinateOptionsFor(draft.type)
    if (!coordinateOptions.some((option) => option.value === draft.coordinate)) {
      draft.coordinate = defaultCoordinateFor(draft.type)
    }
    coordinateSelect.setOptions(coordinateOptions, draft.coordinate)
    coordinateSelect.native.title = ''

    // 轴下拉：重力方向不需要轴；结点荷载没有"轴"（结点力是三个全局分量，
    // 分量本身在下面的「分量 / 位置」行选）。
    if (nodal || draft.coordinate === 'gravity') {
      directionSelect.setVisible(false)
      draft.axis = 'z'
      return
    }
    directionSelect.setVisible(true)
    const choices = line
      ? lineAxisOptions(draft.coordinate)
      : surfaceAxisOptions(draft.coordinate)
    if (!choices.some((choice) => choice.value === draft.axis)) {
      draft.axis = choices[0]?.value ?? 'z'
    }
    directionSelect.setOptions(choices, draft.axis)
  }

  function switchType() {
    if (lockType) return
    // ignored 只对温度 / 应变荷载有意义：切到其它类型时清掉，避免"隐藏的
    // ignored 标志"随换类型一起带进别的荷载。
    if (draft.type !== 'temperature' && draft.type !== 'strain') draft.ignored = false
    // 换类型就是换一种物理量：方向也回到该类型的默认（面 / 框架 → 重力，
    // 结点 → 全局分量）。保留上一类型的"重力"会让结点荷载悄悄变成 `q` 形状。
    draft.coordinate = defaultCoordinateFor(draft.type)
    draft.axis = 'z'
    valueUnit.textContent = unitOf(draft.type)
    signHint.textContent =
      draft.coordinate === 'gravity'
        ? t('workbench.loads.sign-hint-gravity')
        : draft.type === 'nodal'
          ? t('workbench.loads.sign-hint-nodal')
          : draft.type === 'face-pressure'
            ? t('workbench.auto.40d8bc5e66')
            : t('workbench.loads.sign-hint-axis')
    for (const [value, input] of typeInputs) input.checked = value === draft.type
    dirty = true
    renderDirectionControls()
    refresh()
  }

  /**
   * 选择快照 → `apply` 目标（每次 refresh 现算一次）。
   *
   * 快照固定、文档可能刚变（上一次施加写了荷载），所以"目标"要按**当前文档**
   * 重新解析 id → 构件；但选中的 id 集合不再跟随视口变化。
   */
  let resolvedSelection = null
  const targetResolutionOptions = {
    ...(targetScope === undefined ? {} : { targetScope }),
    ...(surfaceTransferMode === undefined ? {} : { surfaceTransferMode }),
  }
  function resolveTargetsNow() {
    if (editing !== null) {
      resolvedSelection = null
      return null
    }
    resolvedSelection = resolveSelectionTargets(
      document_,
      selectionSnapshot,
      draft.type,
      targetResolutionOptions,
    )
    return resolvedSelection
  }

  /** 本次编辑 / 施加涉及的面构件 id（用于判断能否选到壳）。 */
  function targetSurfaceIdsNow() {
    if (editing !== null || draft.memberId !== '' && draft.memberId !== undefined) {
      return draft.memberId === '' || draft.memberId === undefined ? [] : [draft.memberId]
    }
    const ids = resolvedSelection?.targets?.surfaceIds
    return Array.isArray(ids) ? [...ids] : []
  }

  /**
   * 新建面荷载时的默认导荷目标。
   *
   * 全部目标都能参与刚度 → 到壳（传统行为）；只要含只导荷虚面就不能选到壳，
   * 统一落到框架（virtual 面本来就是为把面荷载传给周边框架而存在）。分布方式
   * 不在这里默认：新写入的到框架必须由用户明确选单向 / 双向。
   */
  function defaultTransferTargetNow() {
    if (surfaceTransferMode === 'shell') return 'shell'
    if (surfaceTransferMode === 'frames-or-joints') return 'frames'
    const ids = targetSurfaceIdsNow()
    if (ids.length === 0) return 'shell'
    return ids.some((id) => isSurfaceLoadOnlyMember(membersById(document_).get(id)))
      ? 'frames'
      : 'shell'
  }

  /** 当前是否允许选到壳：选中的面里不能有只导荷虚面。 */
  function shellTransferAllowedNow() {
    return !targetSurfaceIdsNow().some((id) =>
      isSurfaceLoadOnlyMember(membersById(document_).get(id)),
    )
  }

  /** 导荷目标下拉：到壳只因目标含只导荷虚面而禁用（不是藏起来，便于说明原因）。 */
  function transferTargetOptionsNow() {
    if (surfaceTransferMode === 'shell') {
      return [{ value: 'shell', label: surfaceTransferTargetLabel('shell') }]
    }
    if (surfaceTransferMode === 'frames-or-joints') {
      return [
        { value: 'frames', label: surfaceTransferTargetLabel('frames') },
        { value: 'joints', label: surfaceTransferTargetLabel('joints') },
      ]
    }
    return [
      {
        value: 'shell',
        label: surfaceTransferTargetLabel('shell'),
        disabled: !shellTransferAllowedNow(),
      },
      { value: 'frames', label: surfaceTransferTargetLabel('frames') },
      { value: 'joints', label: surfaceTransferTargetLabel('joints') },
    ]
  }

  /** 分布方式：新写入只给 one-way / two-way；auto 只在旧文档本来就是 auto 时保留。 */
  function transferDistributionOptionsNow() {
    const options = [
      {
        value: '',
        label: t('workbench.loads.transfer.distribution-placeholder'),
        disabled: true,
      },
      { value: 'one-way', label: surfaceTransferDistributionLabel('one-way') },
      { value: 'two-way', label: surfaceTransferDistributionLabel('two-way') },
    ]
    if (draft.transferDistribution === 'auto') {
      options.push({ value: 'auto', label: surfaceTransferDistributionLabel('auto') })
    }
    return options
  }

  /** 线荷载快捷形状：均布 / 三角形（i 端 0）/ 梯形（只提示填 q2）。 */
  function applyLineShape(shape) {
    const q1 = String(draft.value ?? '')
    const q2 = String(draft.value2 ?? '')
    if (shape === 'uniform') {
      draft.value2 = ''
      lineQ2Input.setValue('')
    } else if (shape === 'triangle') {
      const base = q2.trim() === '' ? q1 : q2
      draft.value = '0'
      draft.value2 = base
      valueInput.setValue('0')
      lineQ2Input.setValue(base)
    }
    dirty = true
    refresh()
  }

  /**
   * 只读摘要：`已选：框架 3、面 1、体块 0、节点 2 → 本次将施加 3 个框架荷载`。
   *
   * 混选时**不提示**被过滤掉的对象（P16 用户裁决）：用户选中一批对象、点一种
   * 荷载，就只应看到"这次作用在哪几个目标上"，"跳过 N 个不兼容"只是噪音。
   * 过滤计数仍在 `resolveSelectionTargets()` 的返回值里（供测试 / 诊断用），
   * 只是不往界面上写。`compatible === 0` 是另一回事——那代表这次施加**什么
   * 都不会发生**，必须给出可操作原因，否则用户会以为按钮坏了。
   */
  function renderSelectionSummary() {
    if (editing !== null) {
      if (draft.type === 'nodal' || draft.type === 'displacement') {
        selectionSummary.textContent =
          Number.isInteger(draft.jointId) && draft.jointId > 0
            ? t('workbench.auto.2c92458f87', { p0: String(draft.jointId) })
            : t('workbench.auto.ea5b6040b5')
      } else {
        const member = membersById(document_).get(draft.memberId)
        selectionSummary.textContent =
          member === undefined
            ? t('workbench.auto.ed450f909e', { p0: String(draft.memberId) })
            : t('workbench.auto.675c542e4e', { p0: describeTarget(document_, member) })
      }
      selectionDetail.textContent = ''
      selectionDetail.dataset.tone = ''
      return
    }
    const resolved = resolvedSelection
    if (resolved === null) return
    const counts = resolved.counts
    const countsText = t('workbench.loads.selection.counts', {
      frames: String(counts.frames),
      surfaces: String(counts.surfaces),
      solids: String(counts.solids),
      nodes: String(counts.nodes),
    })
    if (resolved.compatible === 0) {
      selectionSummary.textContent = `${t('workbench.loads.selection.title')}：${countsText} → ${resolved.reason}`
      selectionDetail.textContent = resolved.skippedReasons.join(' ')
      selectionDetail.dataset.tone = 'error'
      return
    }
    const appliedText =
      draft.type === SPAN_POINT_TYPE
        ? t('workbench.auto.927ab8a317', { p0: String(resolved.compatible) })
        : t('workbench.loads.selection.applied', {
            count: String(resolved.compatible),
            type: loadTypeLabel(draft.type),
          })
    selectionSummary.textContent =
      `${t('workbench.loads.selection.title')}：${countsText} ${appliedText}`
    // notes 只解释"多目标里锚点怎么规范化"，不是过滤提示；跳过原因不再显示。
    selectionDetail.textContent = resolved.notes.join(' ')
    selectionDetail.dataset.tone = ''
  }

  /** 当前 pattern 中会被 `replace` 删掉的既有条目数（与服务端同一判据）。 */
  function replaceableCount(resolved) {
    if (resolved === null || draft.mode !== 'replace' || editing !== null) return 0
    const patterns = Array.isArray(document_?.patterns) ? document_.patterns : []
    const pattern = patterns.find((candidate) => candidate?.id === draft.patternId)
    if (pattern === undefined) return 0
    const keys = new Set()
    const loadKind = draft.type === SPAN_POINT_TYPE ? 'nodal' : draft.type
    for (const memberId of resolved.targets.memberIds) keys.add(`member:${String(memberId)}`)
    for (const memberId of resolved.targets.surfaceIds) keys.add(`member:${String(memberId)}`)
    // v7：结点荷载按 joint id 判重，不再换算成"构件 + 端"。
    for (const jointId of resolved.targets.jointIds) keys.add(`joint:${String(jointId)}`)
    let count = 0
    for (const load of Array.isArray(pattern.loads) ? pattern.loads : []) {
      if (load?.kind !== loadKind) continue
      const key =
        load.kind === 'nodal' || load.kind === 'displacement'
          ? typeof load.joint === 'number'
            ? `joint:${String(load.joint)}`
            : undefined
          : `member:${String(load.member)}`
      if (key !== undefined && keys.has(key)) count += 1
    }
    return count
  }

  /** 线荷载合力预览 `L(q1+q2)/2`（杆长取第一根目标构件；编辑时取荷载的构件）。 */
  function renderLinePreview() {
    if (draft.type !== 'line') {
      lineResultant.textContent = ''
      return
    }
    const firstId =
      draft.memberId !== ''
        ? draft.memberId
        : resolvedSelection !== null && resolvedSelection.targets.memberIds.length > 0
          ? resolvedSelection.targets.memberIds[0]
          : resolvedSelection !== null && resolvedSelection.targets.surfaceIds.length > 0
            ? resolvedSelection.targets.surfaceIds[0]
            : ''
    const member = membersById(document_).get(firstId)
    const length = memberLength(document_, member)
    const q1 = toSILineLoad(draft.value)
    const q2Text = String(draft.value2 ?? '')
    const q2 = q2Text.trim() === '' ? q1 : toSILineLoad(q2Text)
    if (length === undefined || length <= 0 || q1 === undefined || q2 === undefined) {
      lineResultant.textContent = t('workbench.loads.line.resultant-unknown')
      return
    }
    const resultant = ((q1 + q2) / 2) * length
    lineResultant.textContent = t('workbench.loads.line.resultant', {
      value: String(Number((resultant / 1000).toPrecision(6))),
      length: String(Number(length.toPrecision(6))),
    })
  }

  /** 跨内集中力预览：每个目标一行"打断哪根 / 新 id / 是否复用"，以及不可打断的原因。 */
  function renderSpanPreview() {
    if (draft.type !== SPAN_POINT_TYPE) {
      spanPreview.textContent = ''
      return
    }
    const resolved = resolvedSelection
    if (resolved === null || resolved.compatible === 0) {
      spanPreview.textContent = ''
      return
    }
    const lines = []
    for (const memberId of resolved.targets.memberIds) {
      const member = membersById(document_).get(memberId)
      if (member === undefined) continue
      if (member.taper !== undefined) {
        lines.push(
          t('workbench.loads.span.preview-blocked', {
            member: String(memberId),
            reason: t('workbench.auto.3c6fec6c49'),
          }),
        )
        continue
      }
      if (member.segments !== undefined && member.segments > 1) {
        lines.push(
          t('workbench.loads.span.preview-blocked', {
            member: String(memberId),
            reason: t('workbench.auto.ed356c9237', { p0: String(member.segments) }),
          }),
        )
        continue
      }
      const at = spanPositionOf(document_, draft, member)
      if (at === undefined) {
        lines.push(t('workbench.loads.span.no-position'))
        continue
      }
      const point = spanPointOf(document_, member, at)
      if (point === undefined) continue
      const anchors = memberEndpointPoints(document_, member)
      const start = anchors?.[0]
      const finish = anchors?.[1]
      const atStart = start !== undefined && nodeKey(point) === nodeKey(start)
      const atFinish = finish !== undefined && nodeKey(point) === nodeKey(finish)
      const componentsText = spanComponentsText()
      const pointText = point.map((value) => String(Number(value.toPrecision(6)))).join(', ')
      if (atStart || atFinish) {
        lines.push(
          t('workbench.loads.span.preview-endpoint', {
            member: String(memberId),
            end: atStart ? 'i' : 'j',
            components: componentsText,
          }),
        )
        continue
      }
      const existingJoint = jointIdAtPoint(document_, point)
      const existing =
        existingJoint === undefined ? [] : endpointAnchorsAt(document_, existingJoint)
      if (existing.length > 0) {
        lines.push(
          t('workbench.loads.span.preview-reuse', {
            point: `(${pointText})`,
            components: componentsText,
          }),
        )
        continue
      }
      // 新 id 由服务端发号；客户端只显示"将新建一段"，避免伪造一个可能与实际
      // 分配不一致的编号（预览说 #17、实际 #18 是最难解释的一类不一致）。
      lines.push(
        t('workbench.loads.span.preview', {
          point: `(${pointText})`,
          member: String(memberId),
          components: componentsText,
        }),
      )
    }
    spanPreview.textContent = lines.join('\n')
    spanPreview.dataset.tone = ''
  }

  /** 六分量的可读文本（kN / kN·m）。 */
  function spanComponentsText() {
    const parts = []
    for (const key of SPAN_COMPONENT_KEYS) {
      const text = String(draft.spanComponents?.[key] ?? '')
      if (text.trim() === '') continue
      const value = parseOptionalNumber(text)
      if (value === undefined || value === 0) continue
      parts.push(`${key}=${text} ${spanComponentUnit(key) === 'kN·m' ? 'kN·m' : 'kN'}`)
    }
    return parts.length === 0 ? t('workbench.auto.178f084560') : parts.join(', ')
  }

  function renderPatterns() {
    const patterns = Array.isArray(document_.patterns) ? document_.patterns : []
    const options = patterns.map((pattern) => ({
      value: String(pattern.id),
      label: `${String(pattern.name ?? t('workbench.auto.da3d29ba55'))} #${String(pattern.id)}`,
    }))
    options.push({ value: '__new__', label: t('workbench.loads.new-pattern') })
    styleSelect.setOptions(options, String(draft.patternId ?? ''))
    styleSelect.setDisabled(editing !== null)
    styleSelect.native.title =
      editing === null ? '' : t('workbench.auto.2ce232cca4')
  }

  function currentErrors() {
    return loadDraftErrors(draft, document_, {
      editing: editing !== null,
      surfaceIds: resolvedSelection?.targets?.surfaceIds ?? [],
    })
  }

  /**
   * 应变荷载的形态：按目标（编辑时按目标构件）现算。
   *
   *  - 全是框架 → `'frame'`（标量 ε0）；
   *  - 全是面 → `'surface'`（面内三分量）；
   *  - 混合 → `'mixed'`：一条荷载表达不了两种形态，`loadDraftErrors` 会拦住。
   *
   * 没有目标时按 `'frame'`（对话框刚打开、还没解析出目标）：显示标量行，
   * 选择解析出来后再切；这比"先显示三行面应变再突然换掉"更稳定。
   */
  function strainFormNow() {
    if (draft.type !== 'strain') return undefined
    if (editing !== null) {
      const member = membersById(document_).get(draft.memberId)
      return member?.kind === 'surface' ? 'surface' : 'frame'
    }
    const targets = resolvedSelection?.targets
    const frames = Array.isArray(targets?.memberIds) ? targets.memberIds.length : 0
    const surfaces = Array.isArray(targets?.surfaceIds) ? targets.surfaceIds.length : 0
    if (frames > 0 && surfaces > 0) return 'mixed'
    return surfaces > 0 ? 'surface' : 'frame'
  }

  function refresh() {
    resolveTargetsNow()
    draft.strainForm = strainFormNow()
    const ignored =
      draft.ignored === true && (draft.type === 'temperature' || draft.type === 'strain')
    if (draft.type === 'surface' && draft.transferOrigin === 'new' && draft.transferDirty !== true) {
      draft.transferTarget = defaultTransferTargetNow()
      if (draft.transferTarget !== 'frames') draft.transferDistribution = ''
    }
    const targetProblem =
      !ignored &&
      editing === null &&
      resolvedSelection !== null &&
      resolvedSelection.compatible === 0
        ? resolvedSelection.reason
        : ''
    const errors = [
      ...(targetProblem === '' ? [] : [{ field: 'targets', message: targetProblem }]),
      ...currentErrors(),
    ]
    const fields = new Map([
      ['patternId', styleSelect],
      ['load.direction', directionSelect],
      ['load.dtUniform', dtUniformInput],
      ['load.dtGradient', dtGradientInput],
      ['load.alpha', alphaInput],
      ['load.eps0', eps0Input],
      ['load.face', faceInput],
      ['load.q2', lineQ2Input],
      ['load.at', spanAtInput],
      ['load.spanDistance', spanDistanceInput],
      ['load.transfer.distribution', transferDistributionSelect],
    ])
    for (const [key, input] of strainSurfaceInputs) {
      fields.set(`load.${key}`, input)
    }
    for (const [key, input] of displacementInputs) {
      fields.set(`load.${key}`, input)
    }
    for (const [key, input] of spanComponentInputs) {
      fields.set(`load.spanComponents.${key}`, input)
    }
    const firstByField = new Map()
    for (const error of errors) {
      if (!firstByField.has(error.field)) firstByField.set(error.field, error.message)
    }
    for (const [field, control] of fields) {
      control.setInvalid(firstByField.has(field))
    }
    // 数值框同时承载框架/面荷载的 `q` 与节点荷载的 `components`：两个字段名
    // 不能各标一次（后一次会清掉前一次的红框），必须合并判断。
    const valueError =
      firstByField.get('load.q') ?? firstByField.get('load.components') ?? ''
    valueInput.setInvalid(valueError !== '')
    valueRow.setError(valueError)
    const transferTargetError =
      firstByField.get('load.transfer.target') ?? firstByField.get('load.transfer') ?? ''
    transferTargetSelect.setInvalid(transferTargetError !== '')
    styleField.setError(firstByField.get('patternId') ?? '')
    directionRow.setError(firstByField.get('load.direction') ?? '')
    dtUniformRow.setError(firstByField.get('load.dtUniform') ?? '')
    dtGradientRow.setError(firstByField.get('load.dtGradient') ?? '')
    alphaRow.setError(firstByField.get('load.alpha') ?? '')
    eps0Row.setError(firstByField.get('load.eps0') ?? '')
    for (const [key] of strainSurfaceInputs) {
      const row = strainSurfaceRowByKey.get(key)
      if (row !== undefined) row.setError(firstByField.get(`load.${key}`) ?? '')
    }
    faceRow.setError(firstByField.get('load.face') ?? '')
    lineQ2Row.setError(firstByField.get('load.q2') ?? '')
    spanPositionRow.setError(
      firstByField.get('load.at') ?? firstByField.get('load.spanDistance') ?? '',
    )
    transferTargetRow.setError(
      firstByField.get('load.transfer.target') ?? firstByField.get('load.transfer') ?? '',
    )
    transferDistributionRow.setError(
      firstByField.get('load.transfer.distribution') ?? '',
    )
    for (const [key] of displacementInputs) {
      const row = documentRows.get(key)
      if (row !== undefined) row.setError(firstByField.get(`load.${key}`) ?? '')
    }
    for (const [key] of spanComponentInputs) {
      const row = spanComponentRowByKey.get(key)
      if (row !== undefined) row.setError(firstByField.get(`load.spanComponents.${key}`) ?? '')
    }
    // P155：字段错误只就地显示一次。这里按**已经显示出来的文案**去重，而不是
    // 按 field 名——同一句校验可能落在 `load.components` 也可能是逐分量键，
    // 按 field 白名单判断会漏掉一种，导致"数值必须是有限数"出现两次。
    const paintedMessages = new Set(valueError === '' ? [] : [valueError])
    for (const field of fields.keys()) {
      const message = firstByField.get(field)
      if (typeof message === 'string') paintedMessages.add(message)
    }
    for (const rowMessage of [
      styleField === null ? '' : firstByField.get('patternId') ?? '',
      firstByField.get('load.q') ?? '',
      firstByField.get('load.components') ?? '',
      firstByField.get('load.at') ?? '',
      firstByField.get('load.spanDistance') ?? '',
      firstByField.get('load.transfer.target') ?? '',
      firstByField.get('load.transfer') ?? '',
    ]) {
      if (rowMessage !== '') paintedMessages.add(rowMessage)
    }
    const summaryError = errors.find((error) => !paintedMessages.has(error.message))
    errorLine.element.hidden = summaryError === undefined
    errorLine.update(summaryError?.message ?? '', 'error')
    errorLine.element.title = errors.map((error) => error.message).join('\n')
    const enabled = !saving && errors.length === 0
    applyButton.setDisabled(!enabled)
    confirmButton.setDisabled(!enabled)
    applyButton.setLabel(saving ? t('workbench.dialog.submitting') : t('dialog.apply'))
    confirmButton.setLabel(saving ? t('workbench.dialog.submitting') : t('dialog.ok'))
    // 字段按类型互斥显示：框架荷载给分量/坐标系、节点荷载与强制位移给位置、
    // 温度给温差、应变给 ε0。把无关行藏起来而不是禁用，避免用户以为"填了就会生效"。
    const line = draft.type === 'line'
    // 显式忽略只对温度 / 应变荷载开放；对象类型切换时检查框随类型一起收起 / 回填。
    ignoredBlock.hidden = draft.type !== 'temperature' && draft.type !== 'strain'
    ignoredCheckbox.setChecked(draft.ignored === true)
    // 方向行对点 / 线 / 面荷载都可见：重力方向对三类都成立（结点荷载的
    // 「方向」只有 分量 / 重力 两种取值）。温度 / 应变 / 位移没有方向字段。
    directionRow.setVisible(line || draft.type === 'surface' || draft.type === 'nodal')
    const surface = draft.type === 'surface'
    if (surface) {
      transferTargetSelect.setOptions(transferTargetOptionsNow(), draft.transferTarget)
      transferDistributionSelect.setOptions(
        transferDistributionOptionsNow(),
        draft.transferDistribution,
      )
    }
    // 「面荷载」入口只施加到面自身（target=shell），目标无需再让用户选；
    // 「面导荷载」入口在 frames / joints 之间选择；编辑既有荷载时显示全部。
    transferTargetRow.setVisible(
      surface && (surfaceTransferMode === undefined || surfaceTransferMode === 'frames-or-joints'),
    )
    transferDistributionRow.setVisible(surface && draft.transferTarget === 'frames')
    transferNote.hidden = !surface
    // 结点荷载选了重力方向后就不再有"分量"可选：q 是竖向力的大小。
    if (draft.type === 'nodal') componentSelect.setVisible(draft.coordinate !== 'gravity')
    const anchorsAtEndpoint = draft.type === 'nodal' || draft.type === 'displacement'
    nodalRow.setVisible(anchorsAtEndpoint)
    nodalNote.hidden = draft.type !== 'nodal'
    const facePressure = draft.type === 'face-pressure'
    faceRow.setVisible(facePressure)
    faceNote.hidden = !facePressure
    valueRow.setVisible(
      draft.type === 'nodal' || line || draft.type === 'surface' || facePressure,
    )
    lineQ2Row.setVisible(line)
    lineShapeField.setVisible(line)
    lineResultant.hidden = !line
    const span = draft.type === SPAN_POINT_TYPE
    spanPositionRow.setVisible(span)
    spanComponentsNote.hidden = !span
    for (const row of spanComponentRows) row.setVisible(span)
    spanPreview.hidden = !span
    // 施加模式只对"文档层荷载"有意义：跨内集中力只支持叠加（见设计文档），
    // 编辑既有荷载时更没有"模式"可言。
    const modeVisible = editing === null && !span
    modeField.setVisible(modeVisible)
    modeNote.hidden = !modeVisible
    if (modeVisible) {
      const replaced = replaceableCount(resolvedSelection)
      modeNote.textContent =
        draft.mode === 'replace'
          ? replaced > 0
            ? t('workbench.loads.mode.replace-preview', { count: String(replaced) })
            : t('workbench.loads.mode.replace-none')
          : ''
      modeNote.dataset.tone = draft.mode === 'replace' ? 'warn' : ''
    } else if (span) {
      modeNote.hidden = false
      modeNote.textContent = t('workbench.loads.mode.span-append-only')
      modeNote.dataset.tone = ''
    }
    const temperature = draft.type === 'temperature'
    // P5.2：体块只支持**均匀升温**（梯度对三维体没有定义）。目标全是体块时
    // 立刻把梯度归零并禁用该行——留着上一任目标的梯度会让用户以为它会生效，
    // 而派生 / 内核会直接拒绝。
    // 多选目标走 id 索引：逐 id 的 `members.find` 在"选中上千构件"时是
    // O(选中 × 构件)，这里是对话框每次 refresh 都跑的热路径。
    const selectedTemperatureMembers =
      editing === null
        ? membersOfSelection(document_, selectionSnapshot.members ?? [])
        : membersOfSelection(document_, [draft.memberId])
    const solidTemperature =
      temperature &&
      selectedTemperatureMembers.length > 0 &&
      selectedTemperatureMembers.every((candidate) => candidate?.kind === 'solid')
    // 面构件（壳 / 板 / 膜）的温度语义与杆件不同：均匀升温是面内约束应变，
    // 梯度沿板厚 / 壳法向。目标**全是面**时给一段专门说明，避免用户按杆件的
    // "截面高度"理解梯度方向。
    const surfaceTemperature =
      temperature &&
      selectedTemperatureMembers.length > 0 &&
      selectedTemperatureMembers.every((candidate) => candidate?.kind === 'surface')
    if (solidTemperature && String(draft.dtGradient ?? '').trim() !== '0') {
      draft.dtGradient = '0'
      dtGradientInput.setValue('0')
    }
    dtUniformRow.setVisible(temperature)
    dtGradientRow.setVisible(temperature && !solidTemperature)
    alphaRow.setVisible(temperature)
    dtGradientInput.setDisabled(solidTemperature)
    temperatureNote.hidden = !temperature
    temperatureNote.textContent = solidTemperature
      ? t('workbench.auto.8bdacd65fa') +
        t('workbench.auto.0d583d0e6f')
      : surfaceTemperature
        ? t('workbench.loads.temperature-note-surface')
        : t('workbench.loads.temperature-note')
    const strain = draft.type === 'strain'
    const strainSurface = strain && draft.strainForm === 'surface'
    eps0Row.setVisible(strain && !strainSurface)
    for (const row of strainSurfaceRows) row.setVisible(strainSurface)
    strainNote.hidden = !strain
    strainNote.textContent = strainSurface
      ? t('workbench.loads.strain-note-surface')
      : t('workbench.loads.strain-note')
    const displacement = draft.type === 'displacement'
    for (const row of displacementRows) row.setVisible(displacement)
    displacementNote.hidden = !displacement
    valueUnit.textContent = unitOf(draft.type)
    signHint.textContent =
      draft.coordinate === 'gravity'
        ? t('workbench.loads.sign-hint-gravity')
        : draft.type === 'nodal'
          ? t('workbench.loads.sign-hint-nodal')
          : draft.type === 'face-pressure'
            ? t('workbench.auto.40d8bc5e66')
            : t('workbench.loads.sign-hint-axis')
    if (surface) {
      const notes = []
      if (draft.transferOrigin === 'legacy' && draft.transferDirty !== true) {
        notes.push(t('workbench.loads.transfer.note-legacy'))
      }
      if (draft.transferTarget === 'shell') {
        notes.push(t('workbench.loads.transfer.note-shell'))
      } else if (draft.transferTarget === 'frames') {
        notes.push(t('workbench.loads.transfer.note-frames'))
        if (draft.transferDistribution === 'auto') {
          notes.push(t('workbench.loads.transfer.note-auto-legacy'))
        }
      } else if (draft.transferTarget === 'joints') {
        notes.push(t('workbench.loads.transfer.note-joints'))
      }
      if (!shellTransferAllowedNow()) {
        notes.push(t('workbench.loads.transfer.note-shell-blocked'))
      }
      transferNote.textContent = notes.join(' ')
      transferNote.dataset.tone = draft.transferMalformed === true ? 'warn' : ''
    } else {
      transferNote.textContent = ''
      transferNote.dataset.tone = ''
    }
    renderSelectionSummary()
    renderLinePreview()
    renderSpanPreview()
    handle.setTitleSuffix?.(editing === null ? null : doc.createTextNode(t('workbench.auto.1d8e559875')))
  }

  /**
   * 保存成功后的收尾：刷新文档 / 面板；编辑既有荷载时回到"新建"语义。
   *
   * 施加模式**不关窗**（可以连续施加多条），所以这里不重置选择快照——
   * 用户还能对同一批目标继续施加另一种类型（换命令会开另一个对话框）。
   */
  async function afterSave(savedPatternId) {
    const wasEditing = editing !== null
    dirty = false
    editing = null
    draft.loadIndex = undefined
    if (wasEditing) {
      // 编辑保存后回到"新建"语义：导荷字段不能继续带着旧荷载的 origin /
      // "用户改过"标记，否则下一次施加会被当成旧文档编辑而不写显式 transfer。
      draft.transferTarget = ''
      draft.transferDistribution = ''
      draft.transferOrigin = 'new'
      draft.transferOriginalHadDistribution = false
      draft.transferDirty = false
      draft.transferMalformed = false
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 刷新失败不掩盖"保存成功"：面板会由 SSE 再刷新一次，错误在状态栏提示。
      }
    }
    reloadDocument()
    if (typeof options.onChanged === 'function') options.onChanged()
    renderPatterns()
    if (typeof savedPatternId === 'number' && savedPatternId > 0) {
      draft.patternId = savedPatternId
      styleSelect.setValue(String(savedPatternId))
    }
    refresh()
  }

  /**
   * `apply` 成功提示：施加 / 覆盖 / 锚点说明。
   *
   * 不再播报"跳过 N 个不兼容目标"（P16 用户裁决）：混选时客户端已只把目标
   * 类型送进 `targets`，服务端 skipped 只可能是畸形输入，噪音大于信息量。
   */
  function applyResultText(result) {
    let text = t('workbench.loads.apply.result', { applied: String(result.applied ?? 0) })
    if ((result.replaced ?? 0) > 0) {
      text += t('workbench.loads.apply.result-replaced', { replaced: String(result.replaced) })
    }
    const notes = Array.isArray(result.notes) ? result.notes : []
    if (notes.length > 0) text += t('workbench.loads.apply.notes', { notes: notes.join('；') })
    return text
  }

  /** `apply-span-point` 成功提示：打断 / 新建 / 荷载 / 复用。 */
  function spanResultText(result) {
    const counts = result.counts ?? {}
    let text = t('workbench.loads.span.applied', {
      split: String(counts.split ?? 0),
      created: String(counts.created ?? 0),
      loads: String(counts.loads ?? result.applied ?? 0),
    })
    const notes = Array.isArray(result.notes) ? result.notes : []
    if (notes.length > 0) text += `（${notes.join('；')}）`
    return text
  }

  async function save(closeAfter) {
    if (saving) return false
    if (dialogLocked(store)) {
      footerError.hidden = false
      footerError.textContent = dialogLockReason(store)
      return false
    }
    const errors = currentErrors()
    const compatible = editing !== null ? 1 : resolvedSelection?.compatible ?? 0
    if (errors.length > 0 || (editing === null && compatible === 0)) {
      refresh()
      return false
    }
    saving = true
    footerError.hidden = true
    footerError.textContent = ''
    refresh()
    const patternId = draft.patternId
    let result
    try {
      if (editing !== null) {
        result = await source.saveLoad({
          action: 'update',
          patternId: editing.patternId,
          loadIndex: editing.loadIndex,
          load: buildLoadPayload(draft),
        })
      } else if (draft.type === SPAN_POINT_TYPE) {
        if (typeof source.applySpanPointLoad !== 'function') {
          result = {
            ok: false,
            error: {
              code: 'bridge-missing',
              message: t('workbench.auto.1f28b42eb8'),
              field: 'span-point',
            },
          }
        } else {
          const memberIds = Array.isArray(resolvedSelection?.targets.memberIds)
            ? [...resolvedSelection.targets.memberIds]
            : []
          const firstMember = membersById(document_).get(memberIds[0])
          const at = spanPositionOf(document_, draft, firstMember)
          if (at === undefined || memberIds.length === 0) {
            result = {
              ok: false,
              error: {
                code: 'position-invalid',
                message: t('workbench.loads.span.no-position'),
                field: 'at',
              },
            }
          } else {
            result = await source.applySpanPointLoad({
              patternId,
              memberIds,
              at,
              components: buildSpanPointPayload(draft, at).components,
            })
          }
        }
      } else if (typeof source.applyLoad !== 'function') {
        result = {
          ok: false,
          error: {
            code: 'bridge-missing',
            message: t('workbench.auto.e6cc147b99'),
            field: 'targets',
          },
        }
      } else {
        result = await source.applyLoad({
          patternId,
          load: buildApplyLoadPayload(draft),
          targets: {
            memberIds: [...(resolvedSelection?.targets.memberIds ?? [])],
            surfaceIds: [...(resolvedSelection?.targets.surfaceIds ?? [])],
            jointIds: [...(resolvedSelection?.targets.jointIds ?? [])],
          },
          mode: draft.mode,
        })
      }
    } catch (error) {
      result = { ok: false, error: { code: 'save-failed', message: messageOf(error), field: 'load' } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      footerError.textContent =
        result?.error?.message ?? t('workbench.auto.2884b41fca')
      footerError.hidden = false
      refresh()
      return false
    }
    const hint =
      editing !== null
        ? t('workbench.auto.ddd61f0f47')
        : draft.type === SPAN_POINT_TYPE
          ? spanResultText(result)
          : applyResultText(result)
    statusLine.textContent = hint
    api.setStatus?.(hint)
    await afterSave(patternId)
    if (closeAfter) handle.close()
    return true
  }

  renderDirectionControls()
  renderPatterns()
  refresh()
  return handle
}

/**
 * 打开「编辑荷载」选择器：列出现有荷载，选中后进入既有荷载编辑器。
 *
 * 底栏「荷载表」移除后，`openLoadEditorDialog({ initial })` 没有稳定的 UI 入口；
 * 荷载行又按只读属性展示（用户要求属性面板只读）。本选择器补回"逐条编辑既有
 * 荷载"的入口，同时不改变属性面板只读的约束。选中后调用方可以写
 * `store.selectLoad()`，让「删除荷载」等按选中条目工作的命令也有一条入口。
 */
export function openLoadPickerDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.auto.3c438205bd'))
  }
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.document !== 'function') {
    api?.notify?.(
      t('workbench.auto.0afa7142d0') +
        t('workbench.auto.e74e3c7e6b'),
      'error',
    )
    return undefined
  }
  let document_
  try {
    document_ = source.document()
  } catch (error) {
    api?.notify?.(t('workbench.auto.813e159085', { p0: messageOf(error) }), 'error')
    return undefined
  }

  const handle = openWorkbenchDialog(api, {
    id: LOAD_DIALOG_IDS.pick,
    title: t('workbench.loads.pick-title'),
    size: 'wide',
    height: 580,
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)
  const root = el(doc, 'div', 'bio-dialog-form bio-dialog-form--scroll load-picker-root')
  root.append(kit.note('load-picker-note', t('workbench.loads.pick-note')))

  const patterns = Array.isArray(document_.patterns) ? document_.patterns : []
  let count = 0
  for (const pattern of patterns) {
    const loads = Array.isArray(pattern?.loads) ? pattern.loads : []
    if (loads.length === 0) continue
    const group = el(doc, 'section', 'load-picker-group')
    group.append(
      el(
        doc,
        'h3',
        'load-picker-group-title',
        `${String(pattern.name ?? t('workbench.loads.unnamed-pattern'))} #${String(pattern.id ?? '?')}` +
          ` · ${String(loads.length)} ${t('workbench.loads.pick-count')}`,
      ),
    )
    for (const [loadIndex, load] of loads.entries()) {
      if (load === null || typeof load !== 'object') continue
      count += 1
      const row = el(doc, 'div', 'load-picker-row')
      const info = el(doc, 'div', 'load-picker-info')
      const target =
        load.kind === 'nodal' || load.kind === 'displacement'
          ? `${t('workbench.loads.pick-joint')} ${String(load.joint ?? '—')}`
          : `${t('workbench.loads.pick-member')} ${String(load.member ?? '—')}`
      info.append(
        el(doc, 'span', 'load-picker-kind', loadTypeLabel(load.kind)),
        el(
          doc,
          'span',
          'load-picker-target',
          ` · ${target}${load.ignored === true ? ` · ${t('workbench.loads.pick-ignored')}` : ''}`,
        ),
      )
      const edit = kit.button({
        label: t('workbench.loads.pick-edit'),
        className: 'load-picker-edit',
        variant: 'secondary',
        size: 'sm',
        onClick: () => {
          if (typeof options.onSelect === 'function') {
            options.onSelect({ patternId: pattern.id, loadIndex, load })
          }
          handle.close()
          openLoadEditorDialog(api, {
            source,
            store: options.store,
            initial: { patternId: pattern.id, loadIndex, load },
            ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
            ...(options.onChanged === undefined ? {} : { onChanged: options.onChanged }),
          })
        },
      })
      row.append(info, edit.element)
      group.append(row)
    }
    root.append(group)
  }
  if (count === 0) {
    root.append(el(doc, 'p', 'load-picker-empty', t('workbench.loads.pick-empty')))
  }
  handle.body.append(root)
  const actions = el(doc, 'div', 'bio-dialog-footer-actions')
  actions.append(
    kit.button({
      label: t('dialog.cancel'),
      className: 'load-picker-close',
      variant: 'secondary',
      size: 'sm',
      onClick: () => handle.close(),
    }).element,
  )
  handle.footer.append(actions)
  handle.focusInitial?.()
  return handle
}

/* ─────────────────────────── 样式 / 工况 / 组合 ─────────────────────────── */

/**
 * 打开「荷载样式」对话框：左列表 + 右参数，与材料 / 截面 / 工况定义同构。
 *
 * ## 为什么不是一张"新建样式"小表单
 *
 * 样式是成组出现的（恒载 / 活载 / 风载…），用户要做的经常是"改一个、再建一个、
 * 再删一个"。小表单只能一次建一个，改已有样式还得先从别处打开；与材料/截面
 * 对话框的"左列表 + 右表单 + 新建/删除"不一致，也是用户报告"定义入口各长各的"
 * 的一部分。本对话框把列表、参数、增删改和行内校验放在同一个窗口里。
 *
 * ## 荷载条目仍不在这里加
 *
 * 条目挂在样式下、按数组下标寻址，逐条编辑从荷载页「编辑荷载…」选择器进入
 * 施加对话框（`initial` 路径，改一条立即看到结果）。这里只改样式本身；`loads`
 * 原样保留，复制由 `copyOf` 传入的原数组带过去。
 *
 * @param {object} api
 * @param {{source?: object, store?: object, pattern?: object, copyOf?: object,
 *   onSaved?: (id: number) => void, confirm?: (message: string) => boolean}} [options]
 */
export function openPatternDialog(api, options = {}) {
  if (!canOpenDialog(api)) {
    throw new Error(t('workbench.auto.dee10ddc29'))
  }
  const source = resolveSource(api, options)
  const store = options.store
  if (
    source === undefined ||
    typeof source.document !== 'function' ||
    typeof source.savePattern !== 'function'
  ) {
    api.notify?.(
      t('workbench.auto.83f1cc84b6'),
      'error',
    )
    return undefined
  }
  const confirm = resolveConfirm(api, options.confirm)
  const existing = options.pattern
  const copy = options.copyOf

  /** 当前文档快照里可编辑的样式（畸形条目在读取时过滤掉）。 */
  let patterns = []
  let editingId = typeof existing?.id === 'number' ? existing.id : null
  let draft = blankPatternDraft(existing ?? copy)
  if (copy !== undefined && copy !== null) draft = { ...draft, name: t('workbench.auto.e8b4e25332', { p0: String(draft.name) }) }
  let dirty = false
  let saving = false
  let closed = false
  let stopLockWatch = () => {}
  let loadToken = 0
  // 每次用户编辑或程序切换当前样式都前进一步；异步 reload 回来时据此判断
  // 自己是否已经过期，过期就只更新列表，不能覆盖右侧正在编辑的草稿。
  let formEpoch = 0
  let listRows = []
  let disposeDocumentChanged = () => {}

  // 先同步读一次文档：对话框一打开就要看到列表与当前样式，不能等异步 reload。
  syncPatterns()
  if (existing === undefined || existing === null) {
    if (copy === undefined || copy === null) {
      const first = patterns[0]
      if (first !== undefined) {
        editingId = first.id
        draft = draftOf(first)
      }
    }
  }

  const handle = openWorkbenchDialog(api, {
    id: LOAD_DIALOG_IDS.pattern,
    title: t('workbench.auto.adb64475d8'),
    size: 'wide',
    height: DEFINITION_DIALOG_HEIGHT,
    onBeforeClose: () => {
      if (saving) return false
      if (!dirty || closed) return true
      if (confirm === undefined) return true
      return confirm(t('workbench.auto.bedd13b079'))
    },
    onClose: () => {
      stopLockWatch()
      closed = true
      disposeDocumentChanged()
      disposeDocumentChanged = () => {}
    },
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const kit = createDialogKit(api, doc)

  // 与材料 / 截面 / 工况对话框同一套两栏骨架：左侧全量列表，右侧当前一条。
  const layout = kit.element('div', 'bio-dialog-split load-pattern-layout')
  const loadPatternNewButton = kit.button({
    label: t('workbench.auto.1c512ee64a'),
    className: 'load-pattern-new',
    size: 'sm',
    variant: 'secondary',
    onClick: () => {
      void startNew()
    },
  })
  const listPane = kit.dialogListPane({
    title: '',
    actions: [loadPatternNewButton.element],
    className: 'load-pattern-list-pane',
    listClassName: 'load-pattern-list',
    emptyClassName: 'load-pattern-list-empty',
  })
  const root = kit.element('div', 'bio-dialog-form bio-dialog-form--scroll load-pattern-root')
  layout.append(listPane.element, root)
  handle.body.append(layout)

  const nameInput = kit.text({ className: 'load-pattern-name', value: draft.name })
  const kindSelect = kit.select({
    className: 'load-pattern-kind',
    options: LOAD_CASE_KIND_OPTIONS,
    value: draft.kind,
  })
  const multiplierInput = kit.number({
    className: 'load-pattern-multiplier',
    value: draft.selfWeightMultiplier === undefined ? '' : String(draft.selfWeightMultiplier),
  })
  const note = kit.note('load-pattern-note', '', 'muted')
  const errorLine = kit.note('load-pattern-error', '', 'error')
  const fields = kit.formGrid({
    columns: 1,
    density: 'compact',
    labelWidth: 88,
    className: 'load-pattern-fields',
    children: [
      kit.field({
        label: t('workbench.auto.39eabc09a8'),
        row: true,
        control: nameInput,
        className: 'load-pattern-row',
      }).element,
      kit.field({
        label: t('workbench.auto.c30e3dcff0'),
        row: true,
        control: kindSelect,
        className: 'load-pattern-row',
      }).element,
      kit.field({
        label: t('workbench.auto.d11722fe29'),
        row: true,
        control: multiplierInput,
        unit: t('workbench.auto.618a03393d'),
        className: 'load-pattern-row',
      }).element,
    ],
  })
  root.append(fields.element, note, errorLine)
  handle.focusInitial?.()
  const footerError = kit.element(
    'span',
    'bio-dialog-footer-error load-footer-error load-pattern-footer-error',
  )
  const footerActions = kit.element('div', 'bio-dialog-footer-actions')
  const deleteButton = kit.button({
    label: t('workbench.loads.delete-pattern'),
    className: 'load-pattern-delete',
    variant: 'danger',
    onClick: () => {
      void remove()
    },
  })
  const cancelButton = kit.button({
    label: t('dialog.cancel'),
    className: 'load-pattern-cancel',
    onClick: () => handle.close(),
  })
  const applyButton = kit.button({
    label: t('dialog.apply'),
    className: 'load-pattern-apply',
    onClick: () => {
      void save(false)
    },
  })
  const saveButton = kit.button({
    label: t('dialog.ok'),
    className: 'load-pattern-save',
    variant: 'primary',
    onClick: () => {
      void save(true)
    },
  })
  footerActions.append(
    deleteButton.element,
    cancelButton.element,
    applyButton.element,
    saveButton.element,
  )
  handle.footer.append(footerError, footerActions)

  function readDocument() {
    try {
      const document_ = source.document()
      return document_ !== null && typeof document_ === 'object' ? document_ : null
    } catch {
      return null
    }
  }

  function syncPatterns() {
    const document_ = readDocument()
    patterns = Array.isArray(document_?.patterns)
      ? document_.patterns.filter(
          (item) => item !== null && typeof item === 'object' && typeof item.id === 'number',
        )
      : []
  }

  /** 重新读文档（先 `source.reload()` 让桥接快照跟上，再取 `document()`）。 */
  async function reloadDocument() {
    const token = ++loadToken
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 读失败不挡对话框：下面按旧快照/空列表继续，用户可再点保存重试。
      }
    }
    if (closed || token !== loadToken) return false
    syncPatterns()
    return true
  }

  function draftOf(pattern) {
    const hasPattern = pattern !== undefined && pattern !== null
    return {
      name: typeof pattern?.name === 'string' ? pattern.name : '',
      // 新建默认 dead；已有文档的未知 / 缺失种类原样保留，不能静默改成 dead。
      kind: hasPattern ? (typeof pattern?.kind === 'string' ? pattern.kind : '') : 'dead',
      ...(typeof pattern?.selfWeightMultiplier === 'number'
        ? { selfWeightMultiplier: pattern.selfWeightMultiplier }
        : {}),
      // 已存在样式的畸形 loads 也原样留着；更新只提交元数据，删除 / 新建由服务端报错。
      loads: !hasPattern
        ? []
        : Array.isArray(pattern?.loads)
          ? [...pattern.loads]
          : pattern?.loads,
    }
  }

  function blankPatternDraft(sourcePattern = undefined) {
    const base = draftOf(sourcePattern)
    return {
      name:
        sourcePattern === undefined
          ? uniqueDefinitionName(
              t('workbench.default-name.pattern'),
              patterns.map((pattern) => pattern?.name),
            )
          : base.name,
      kind: base.kind,
      ...(base.selfWeightMultiplier === undefined
        ? {}
        : { selfWeightMultiplier: base.selfWeightMultiplier }),
      loads: base.loads,
    }
  }

  function loadDraftIntoForm() {
    nameInput.setValue(draft.name)
    // 当前文档里的未知 kind（新版本 / AI 写入）必须保留为可见的禁用选项；
    // 旧实现回落到 dead，用户只改名称保存就会把种类静默改错。
    const knownKind = LOAD_CASE_KIND_OPTIONS.some((option) => option.value === draft.kind)
    const kindOptions = knownKind
      ? LOAD_CASE_KIND_OPTIONS
      : [
          ...LOAD_CASE_KIND_OPTIONS,
          {
            value: draft.kind,
            label: draft.kind === '' ? '—' : String(draft.kind),
            disabled: true,
          },
        ]
    kindSelect.setOptions(kindOptions, draft.kind)
    multiplierInput.setValue(
      draft.selfWeightMultiplier === undefined ? '' : String(draft.selfWeightMultiplier),
    )
    const count = Array.isArray(draft.loads) ? draft.loads.length : 0
    note.textContent =
      count === 0
        ? t('workbench.loads.pattern-empty')
        : t('workbench.loads.pattern-has-loads', { count })
  }

  function renderList() {
    listPane.setTitle(t('workbench.auto.e3ddb4e105', { p0: patterns.length }))
    listPane.setEmpty(t('workbench.auto.f31708a765'))
    listRows = []
    if (patterns.length === 0) {
      listPane.setItems([])
      return
    }
    const items = []
    for (const pattern of patterns) {
      const label = `${String(pattern.name ?? t('workbench.auto.da3d29ba55'))} #${String(pattern.id)}`
      const row = kit.button({
        label,
        className: `load-pattern-list-item bio-dialog-list-item${pattern.id === editingId ? ' is-active' : ''}`,
        variant: 'ghost',
        size: 'sm',
        onClick: () => {
          if (pattern.id === editingId) return
          void selectPattern(pattern.id)
        },
      })
      row.element.dataset.patternId = String(pattern.id)
      const meta = kit.element(
        'span',
        'bio-dialog-list-item-type load-pattern-list-meta',
        t('workbench.auto.b53139e217', { p0: LOAD_CASE_KIND_OPTIONS.find((option) => option.value === pattern.kind)?.label ?? String(pattern.kind ?? '?'), p1: String(Array.isArray(pattern.loads) ? pattern.loads.length : 0) }),
      )
      row.element.append(meta)
      listRows.push(row)
      items.push(row.element)
    }
    listPane.setItems(items)
    for (const row of listRows) row.setDisabled(saving)
  }

  async function startNew() {
    if (saving) return
    if (
      dirty &&
      confirm !== undefined &&
      (await confirm(t('workbench.auto.f5a9efbce5'))) !== true
    ) {
      return
    }
    if (saving || closed) return
    formEpoch += 1
    editingId = null
    draft = blankPatternDraft()
    dirty = false
    footerError.textContent = ''
    loadDraftIntoForm()
    renderList()
    refresh()
  }

  async function selectPattern(id) {
    if (saving) return
    if (
      dirty &&
      confirm !== undefined &&
      !(await confirm(t('workbench.auto.ab5b3a8a13')))
    ) {
      return
    }
    if (saving || closed) return
    const pattern = patterns.find((item) => item.id === id)
    if (pattern === undefined) return
    formEpoch += 1
    editingId = pattern.id
    draft = draftOf(pattern)
    dirty = false
    footerError.textContent = ''
    loadDraftIntoForm()
    renderList()
    refresh()
  }

  function definition(withLoads = true) {
    const name = String(nameInput.value ?? '').trim()
    const multiplierText = String(multiplierInput.value ?? '').trim()
    return {
      name,
      kind: kindSelect.value,
      ...(multiplierText === '' ? {} : { selfWeightMultiplier: Number(multiplierText) }),
      ...(withLoads ? { loads: draft.loads } : {}),
    }
  }

  function validationErrors() {
    const errors = []
    const def = definition(false)
    if (def.name === '') {
      errors.push({ field: 'name', message: t('workbench.auto.826f17d59e') })
    } else if (
      patterns.some(
        (pattern) => pattern.id !== editingId && String(pattern.name ?? '').trim() === def.name,
      )
    ) {
      errors.push({ field: 'name', message: t('workbench.auto.613ef7e69a', { p0: def.name }) })
    }
    if (
      def.selfWeightMultiplier !== undefined &&
      (!Number.isFinite(def.selfWeightMultiplier) || def.selfWeightMultiplier < 0)
    ) {
      errors.push({
        field: 'multiplier',
        message: t('workbench.auto.d82ecdb448'),
      })
    }
    return errors
  }

  function refresh() {
    const errors = validationErrors()
    const locked = dialogLocked(store)
    const nameInvalid = errors.some((error) => error.field === 'name')
    const multiplierInvalid = errors.some((error) => error.field === 'multiplier')
    nameInput.setInvalid(nameInvalid)
    multiplierInput.setInvalid(multiplierInvalid)
    errorLine.textContent = errors[0]?.message ?? ''
    saveButton.setDisabled(locked || saving || errors.length > 0)
    applyButton.setDisabled(locked || saving || errors.length > 0)
    deleteButton.setDisabled(locked || saving || editingId === null)
    const lockTitle = locked ? dialogLockReason(store) : ''
    saveButton.setTitle(lockTitle)
    applyButton.setTitle(lockTitle)
    deleteButton.setTitle(lockTitle)
    saveButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.ok'))
    applyButton.setLabel(saving ? t('workbench.dialog.saving') : t('dialog.apply'))
    deleteButton.element.hidden = editingId === null
    nameInput.setDisabled(saving)
    kindSelect.setDisabled(saving)
    multiplierInput.setDisabled(saving)
    cancelButton.setDisabled(saving)
    loadPatternNewButton.setDisabled(saving)
    for (const row of listRows) row.setDisabled(saving)
  }
  if (store !== undefined && store !== null) {
    stopLockWatch = watchModelLock(store, refresh)
  }

  for (const control of [nameInput, multiplierInput]) {
    control.native.addEventListener('input', () => {
      dirty = true
      formEpoch += 1
      refresh()
    })
    control.native.addEventListener('change', () => {
      dirty = true
      formEpoch += 1
      refresh()
    })
  }
  kindSelect.native.addEventListener('change', () => {
    dirty = true
    formEpoch += 1
    refresh()
  })

  async function save(closeAfter) {
    if (saving) return false
    if (dialogLocked(store)) {
      footerError.textContent = dialogLockReason(store)
      refresh()
      return false
    }
    const errors = validationErrors()
    if (errors.length > 0) {
      refresh()
      return false
    }
    saving = true
    footerError.textContent = ''
    refresh()
    const targetId = editingId
    // 更新只提交样式元数据；loads 由服务端在编辑锁内取当前值，避免把打开
    // 对话框时拿到的旧数组覆盖外部新增 / 修改的荷载。
    const def = definition(targetId === null)
    const body =
      targetId === null
        ? { action: 'create', pattern: def }
        : { action: 'update', patternId: targetId, pattern: def }
    let result
    try {
      result = await source.savePattern(body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      saving = false
      footerError.textContent = result?.error?.message ?? t('workbench.auto.2884b41fca')
      refresh()
      return false
    }
    await reloadDocument()
    saving = false
    dirty = false
    formEpoch += 1
    const savedId = typeof result.patternId === 'number' ? result.patternId : targetId
    options.onSaved?.(savedId)
    api.setStatus?.(t('workbench.auto.0f0946d9b5', { p0: def.name }))
    if (closeAfter) {
      handle.close()
      return true
    }
    const saved = patterns.find((pattern) => pattern.id === savedId)
    if (saved !== undefined) {
      editingId = saved.id
      draft = draftOf(saved)
      loadDraftIntoForm()
    } else {
      void startNew()
      return true
    }
    renderList()
    refresh()
    return true
  }

  async function remove() {
    if (editingId === null || saving) return
    if (dialogLocked(store)) {
      footerError.textContent = dialogLockReason(store)
      refresh()
      return
    }
    const targetId = editingId
    const current = patterns.find((pattern) => pattern.id === targetId)
    // 删除确认必须说文档里当前存在的样式名；用户改了名称但没保存时，
    // 不能拿草稿名去描述即将被删掉的对象。
    const removalName =
      typeof current?.name === 'string' ? current.name : definition(false).name
    const confirmed = await requireConfirm(
      api,
      options.confirm,
      t('workbench.auto.a566105141', { p0: removalName }),
      {
        title: t('workbench.auto.55cafc8aa2'),
        tone: 'danger',
        confirmLabel: t('workbench.auto.8b640daf84'),
        detail: t('workbench.auto.7a758a8667'),
      },
    )
    if (!confirmed) return
    if (saving || closed) return
    saving = true
    footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source.savePattern({ action: 'remove', patternId: targetId })
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      saving = false
      footerError.textContent = result?.error?.message ?? t('workbench.auto.14a763979b')
      refresh()
      return
    }
    await reloadDocument()
    saving = false
    dirty = false
    formEpoch += 1
    options.onSaved?.(undefined)
    api.setStatus?.(t('workbench.auto.8fc55d4c15', { p0: removalName }))
    const first = patterns[0]
    if (first === undefined) void startNew()
    else {
      editingId = first.id
      draft = draftOf(first)
      loadDraftIntoForm()
      renderList()
      refresh()
    }
  }

  /* ── 初始化 ───────────────────────────────────────────── */

  // 外部写入（AI 工具 / 脚本 / 另一个窗口）后必须刷新列表：这是"树里有、对话框
  // 里没有"的根因。有未保存草稿时只换列表，不覆盖右侧输入。
  disposeDocumentChanged = onDocumentChanged(source, () => {
    if (closed || saving) return
    const epoch = formEpoch
    void (async () => {
      const applied = await reloadDocument()
      if (closed || saving || !applied) return
      renderList()
      if (dirty || epoch !== formEpoch) {
        // 草稿保留；但当前编辑项被外部删掉时，标题/来源要如实提示。
        if (editingId !== null && !patterns.some((pattern) => pattern.id === editingId)) {
          // 提示说“可继续保存为新建”，状态也必须真的切到新建；否则保存仍发
          // update，只会得到 pattern-missing。
          editingId = null
          footerError.textContent = t('workbench.auto.9d07c8b640')
          renderList()
          refresh()
        }
        return
      }
      formEpoch += 1
      const current = patterns.find((pattern) => pattern.id === editingId)
      if (current !== undefined) {
        editingId = current.id
        draft = draftOf(current)
        loadDraftIntoForm()
      } else if (patterns.length > 0) {
        editingId = patterns[0].id
        draft = draftOf(patterns[0])
        loadDraftIntoForm()
      } else {
        editingId = null
        draft = blankPatternDraft()
        loadDraftIntoForm()
      }
      renderList()
      refresh()
    })()
  })

  // 同步先画一次：列表与当前草稿在 openDialog 返回时就要可见。
  loadDraftIntoForm()
  renderList()
  refresh()

  const initialEpoch = formEpoch
  void (async () => {
    const applied = await reloadDocument()
    if (closed || saving) return
    if (!applied) return
    if (dirty || formEpoch !== initialEpoch) {
      // 用户在首次 reload 完成前已经输入 / 新建 / 切换：只更新列表；若正在编辑的
      // 样式已在服务端被删除，立即切回新建并提示，避免继续提交 update 触发 pattern-missing。
      if (editingId !== null && !patterns.some((pattern) => pattern.id === editingId)) {
        editingId = null
        footerError.textContent = t('workbench.auto.9d07c8b640')
      }
      renderList()
      refresh()
      return
    }
    formEpoch += 1
    const preferred =
      typeof existing?.id === 'number'
        ? patterns.find((pattern) => pattern.id === existing.id)
        : undefined
    const selected = preferred ?? patterns[0]
    if (copy !== undefined && copy !== null) {
      editingId = null
      draft = blankPatternDraft(copy)
      draft.name = t('workbench.auto.e8b4e25332', { p0: String(draft.name) })
    } else if (existing !== undefined && existing !== null) {
      if (preferred !== undefined) {
        editingId = preferred.id
        draft = draftOf(preferred)
      } else {
        editingId = null
        draft = draftOf(existing)
        if (typeof existing.id === 'number') {
          footerError.textContent = t('workbench.auto.9d07c8b640')
        }
      }
    } else if (selected !== undefined) {
      editingId = selected.id
      draft = draftOf(selected)
    } else {
      editingId = null
      draft = blankPatternDraft()
    }
    loadDraftIntoForm()
    renderList()
    refresh()
  })()

  return handle
}

/**
 * 一个"名称 + 引用清单（勾选 + 系数）"的简表编辑窗口。
 *
 * 工况与组合只差三件事：引用对象（样式 / 工况）、有无「种类」、调用哪个端点。
 * 所以共用同一个编辑器，避免两份几乎相同的表单各自漂移。
 */
function openReferenceDialog(api, options) {
  const source = options.source
  const confirm = resolveConfirm(api, options.confirm)
  const existing = options.existing
  let editingId = typeof existing?.id === 'number' ? existing.id : null
  let saving = false

  const handle = openWorkbenchDialog(api, {
    id: options.dialogId,
    title: editingId === null ? options.createTitle : options.editTitle,
    ...SIMPLE_DIALOG_SIZE,
    onClose: () => {},
  })
  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const root = el(doc, 'div', 'load-ref-root')
  root.style.cssText =
    'display:flex;flex-direction:column;gap:4px;padding:10px 12px;overflow:auto;max-height:100%'

  const nameInput = textInput(doc, 'load-ref-name', existing?.name ?? '')
  root.append(fieldRow(doc, t('workbench.auto.39eabc09a8'), nameInput))
  let kindSelect = null
  if (options.kindOptions !== undefined) {
    kindSelect = select(
      doc,
      'load-ref-kind',
      options.kindOptions,
      existing?.kind ?? options.kindOptions[0]?.value ?? '',
    )
    root.append(fieldRow(doc, t('workbench.auto.c30e3dcff0'), kindSelect))
  }

  const items = options.items
  /** 当前引用：id → factor（文档顺序）。 */
  const selected = new Map()
  for (const ref of Array.isArray(existing?.[options.refKey]) ? existing[options.refKey] : []) {
    const id = typeof ref?.[options.idKey] === 'number' ? ref[options.idKey] : undefined
    if (id === undefined) continue
    selected.set(id, typeof ref.factor === 'number' ? ref.factor : 1)
  }

  const list = el(doc, 'div', 'load-ref-list')
  list.style.cssText =
    'display:flex;flex-direction:column;gap:2px;border:1px solid #26313d;border-radius:var(--bio-radius-md);' +
    'padding:4px;max-height:170px;overflow:auto'
  root.append(noteLine(doc, 'load-ref-title', options.listTitle))
  root.append(list)

  const checks = new Map()
  const factorInputs = new Map()
  function renderList() {
    list.replaceChildren()
    checks.clear()
    factorInputs.clear()
    if (items.length === 0) {
      list.append(
        noteLine(doc, 'load-ref-empty', options.emptyHint ?? t('workbench.auto.fe085c4591')),
      )
      return
    }
    for (const item of items) {
      const row = el(doc, 'label', 'load-ref-row')
      row.style.cssText = 'display:flex;align-items:center;gap:8px;min-height:24px'
      const check = el(doc, 'input', 'load-ref-check')
      check.type = 'checkbox'
      check.value = String(item.id)
      check.checked = selected.has(item.id)
      check.addEventListener('change', () => {
        if (check.checked) selected.set(item.id, 1)
        else selected.delete(item.id)
        refresh()
      })
      const text = el(doc, 'span', 'load-ref-label', item.label)
      text.style.cssText = 'flex:1 1 auto;color:#d8e2ec;font:12px system-ui,sans-serif'
      const factor = numberInput(
        doc,
        'load-ref-factor',
        selected.has(item.id) ? String(selected.get(item.id)) : '1',
      )
      factor.style.width = '64px'
      factor.addEventListener('input', () => {
        const value = Number(factor.value)
        if (Number.isFinite(value)) selected.set(item.id, value)
      })
      checks.set(item.id, check)
      factorInputs.set(item.id, factor)
      row.append(check, text, factor)
      list.append(row)
    }
  }
  renderList()

  const errorLine = noteLine(doc, 'load-ref-error', '')
  errorLine.style.color = '#ff9d9d'
  root.append(errorLine)
  handle.body.append(root)

  const footerError = el(doc, 'span', 'load-footer-error')
  footerError.style.cssText = 'flex:1 1 auto;color:#ff9d9d;font:11px/1.4 system-ui,sans-serif'
  const deleteButton = el(doc, 'button', 'load-ref-delete', t('workbench.auto.8b640daf84'))
  deleteButton.type = 'button'
  deleteButton.style.color = '#ff9d9d'
  const cancelButton = el(doc, 'button', 'load-ref-cancel', t('dialog.cancel'))
  cancelButton.type = 'button'
  const saveButton = el(doc, 'button', 'load-ref-save is-primary', t('dialog.ok'))
  saveButton.type = 'button'
  handle.footer.append(footerError, deleteButton, cancelButton, saveButton)

  function references() {
    const refs = []
    for (const item of items) {
      if (!selected.has(item.id)) continue
      const factor = selected.get(item.id)
      if (!Number.isFinite(factor)) continue
      refs.push({ [options.idKey]: item.id, factor })
    }
    return refs
  }

  function validate() {
    const errors = []
    if (nameInput.value.trim() === '') {
      errors.push({ message: t('workbench.auto.d4c06657e9') })
    }
    if (references().length === 0) {
      errors.push({ message: t('workbench.auto.16e44eae0b', { p0: options.refLabel }) })
    }
    return errors
  }

  function refresh() {
    const errors = validate()
    errorLine.textContent = errors[0]?.message ?? ''
    saveButton.disabled = saving || errors.length > 0
    deleteButton.disabled = saving || editingId === null
    saveButton.textContent = saving ? t('workbench.dialog.saving') : t('dialog.ok')
  }
  nameInput.addEventListener('input', () => refresh())
  kindSelect?.addEventListener('change', () => refresh())
  cancelButton.addEventListener('click', () => handle.close())

  async function save() {
    if (saving) return
    if (validate().length > 0) {
      refresh()
      return
    }
    saving = true
    footerError.textContent = ''
    refresh()
    const refs = references()
    const body = {
      action: editingId === null ? 'create' : 'update',
      ...(editingId === null ? {} : { [options.idField]: editingId }),
      [options.bodyKey]: {
        name: nameInput.value.trim(),
        ...(kindSelect === null ? {} : { kind: kindSelect.value }),
        [options.refKey]: refs,
      },
    }
    let result
    try {
      result = await source[options.saveMethod](body)
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      footerError.textContent = result?.error?.message ?? t('workbench.auto.2884b41fca')
      refresh()
      return
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 保存已成功；面板由事件再刷新。
      }
    }
    options.onSaved?.(result[options.idField])
    api.setStatus?.(t('workbench.auto.9545d1812b', { p0: options.noun, p1: nameInput.value.trim() }))
    handle.close()
  }

  async function remove() {
    if (editingId === null || saving) return
    if (
      confirm !== undefined &&
      (await confirm(t('workbench.auto.40cd6166b6', { p0: options.noun, p1: nameInput.value.trim() }), {
        title: t('workbench.auto.e483908db6', { p0: options.noun }),
        tone: 'danger',
        confirmLabel: t('workbench.auto.8b640daf84'),
        detail: t('workbench.auto.ce5b82e67d'),
      })) !== true
    ) {
      return
    }
    saving = true
    footerError.textContent = ''
    refresh()
    let result
    try {
      result = await source[options.saveMethod]({
        action: 'remove',
        [options.idField]: editingId,
      })
    } catch (error) {
      result = { ok: false, error: { message: messageOf(error) } }
    }
    saving = false
    if (result === null || typeof result !== 'object' || result.ok !== true) {
      footerError.textContent = result?.error?.message ?? t('workbench.auto.14a763979b')
      refresh()
      return
    }
    if (typeof source.reload === 'function') {
      try {
        await source.reload()
      } catch {
        // 删除已成功。
      }
    }
    options.onSaved?.(editingId)
    api.setStatus?.(t('workbench.auto.1cc68dd570', { p0: options.noun, p1: nameInput.value.trim() }))
    handle.close()
  }

  saveButton.addEventListener('click', () => {
    void save()
  })
  deleteButton.addEventListener('click', () => {
    void remove()
  })

  refresh()
  return handle
}

/** 打开「荷载工况」对话框（名称 + 样式引用与系数）。 */
export function openCaseDialog(api, options = {}) {
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.saveCase !== 'function') {
    api.notify?.(
      t('workbench.auto.8a54bb4b2a'),
      'error',
    )
    return undefined
  }
  let document_ = null
  try {
    document_ = source.document()
  } catch (error) {
    api.notify?.(t('workbench.auto.357d454866', { p0: messageOf(error) }), 'error')
    return undefined
  }
  const patterns = Array.isArray(document_.patterns) ? document_.patterns : []
  return openReferenceDialog(api, {
    source,
    dialogId: LOAD_DIALOG_IDS.case,
    createTitle: t('workbench.auto.ed95abe63e'),
    editTitle: t('workbench.auto.c7a9ffc8ca'),
    existing: options.loadCase,
    items: patterns.map((pattern) => ({
      id: pattern.id,
      label: `${String(pattern.name ?? t('workbench.auto.da3d29ba55'))} #${String(pattern.id)}`,
    })),
    listTitle: t('workbench.auto.915f95fd1c'),
    refLabel: t('workbench.auto.be77739ce3'),
    refKey: 'patterns',
    idKey: 'patternId',
    idField: 'caseId',
    bodyKey: 'loadCase',
    saveMethod: 'saveCase',
    noun: t('workbench.auto.790315bd36'),
    emptyHint: t('workbench.loads.no-patterns'),
    confirm: options.confirm,
    onSaved: options.onSaved,
  })
}

/** 打开「荷载组合」对话框（名称 + 种类 + 工况分项系数）。 */
export function openCombinationDialog(api, options = {}) {
  const source = resolveSource(api, options)
  if (source === undefined || typeof source.saveCombination !== 'function') {
    api.notify?.(
      t('workbench.auto.b5e9abf05e'),
      'error',
    )
    return undefined
  }
  let document_ = null
  try {
    document_ = source.document()
  } catch (error) {
    api.notify?.(t('workbench.auto.5c880f9310', { p0: messageOf(error) }), 'error')
    return undefined
  }
  const cases = Array.isArray(document_.loadCases) ? document_.loadCases : []
  return openReferenceDialog(api, {
    source,
    dialogId: LOAD_DIALOG_IDS.combination,
    createTitle: t('workbench.auto.11fc3cdcc2'),
    editTitle: t('workbench.auto.ce686d26f8'),
    existing: options.combination,
    items: cases.map((loadCase) => ({
      id: loadCase.id,
      label: `${String(loadCase.name ?? t('workbench.auto.acf551dcc4'))} #${String(loadCase.id)}`,
    })),
    kindOptions: LOAD_COMBINATION_KIND_OPTIONS,
    listTitle: t('workbench.auto.c581574512'),
    refLabel: t('workbench.auto.790315bd36'),
    refKey: 'factors',
    idKey: 'caseId',
    idField: 'combinationId',
    bodyKey: 'combination',
    saveMethod: 'saveCombination',
    noun: t('workbench.auto.87fa650266'),
    emptyHint: t('workbench.auto.68fd9bda7c'),
    confirm: options.confirm,
    onSaved: options.onSaved,
  })
}
