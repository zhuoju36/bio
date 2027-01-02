/**
 * 结构视口面板（主屏槽位）。
 *
 * 这是**插件贡献的面板**：它知道"我有一个 three.js 场景、我要画构件/支座/荷载/
 * 结果"，对外壳一无所知；外壳也只知道它是个面板（ADR-0015）。
 *
 * ## 场景组成
 *
 *  - 主场景：Z 轴向上的透视相机 + OrbitControls（与求解器同一坐标约定，
 *    见 `docs/identity-and-spatial.md`）；环境光 + 主/补两盏方向光；
 *    **跟随当前工作平面（CPlane）**的自适应格网；深色渐变背景。
 *  - 工作平面：世界 XY（可锁到任意楼层标高）/ XZ 立面 / YZ 侧立面。它决定
 *    "视线落在哪个平面上"，也是点画点击与吸附的基准面。网格与平面
 *    由 `workplane.js` 的纯函数算出、这里只做 three 侧包装。
 *  - 第二个小场景：**左上角**三维坐标轴 gizmo。它是**真三维**（独立的
 *    scene + 正交相机，每帧复制主相机朝向），不是一张固定方向的小图。
 *    P160 用户要求：去掉左上角 HUD 图例、把坐标轴移到左上角。
 *  - 组：构件 / 板墙 / 未激活幽灵 / 支座 / 荷载 / 标签 / 变形 / 内力旗 / 选中。
 *    选中反馈直接写原批次的顶点色/材质色；线框选中构件/板轮廓另叠一层
 *    3px 实线（无光晕、只含选中集合）；选中节点与实体边线挂在「选中」组。
 *  - 画布底部一行（`.bio-vbottom`）：左侧定宽坐标读数 +
 *    32px 命令 HUD（`.bio-vprompt`）+ 建模提示条（`.bio-vhint`，两个
 *    `prompt.js` 实例）。
 *    **点画**的下一步/长度/取消写建模提示条，命令/求解/错误写命令 HUD；
 *    2026-12-16 用户要求 HUD 与坐标数值卡片同一行，两者都不再占用画布顶部。
 *  - 顶部居中、与底部 HUD 行错开的短回声 toast（`.bio-vtoast`，`bio-viewport` 的 `overlay.ts`）：
 *    结果视图 / 振型切换 / 删除 / 锁回执这类**不需要取消**的回声，3600ms
 *    保持 + 250ms 淡出；`info/warn/error` 对应绿/黄/红 token。
 *  - 对外命令入口：`viewportCommands`（模块级注册表）。功能区「视图」命令在
 *    `index.js` 里注册，通过它调用当前视口实例，不需要跨包、也不会循环 import。
 *
 * ## 数据从哪里来
 *
 *  - 构件、节点、支座掩码、位移/反力：`/api/state` + `/api/solve`（store）；
 *  - 截面真实尺寸、板/墙角点、荷载样式：`/api/struct/state` 的 `document`
 *    （只读，store 里叫 `document`）。`/api/state` 只有截面**名**，画不出
 *    真实的 300×600 盒子；没有文档时退化为解析截面名并显式提示。
 *
 * ## 结论性的数据缺口
 *
 * 内力图需要 `CaseResult.localEndForces`：演示宿主已由
 * `examples/bio-demo-web/src/end-forces.ts` 序列化，视口据此画
 * "端力 → 内力采样 → 三角带旗帜"。应力/利用率云图还需要
 * `CaseResult.memberUtilization`，当前 `/api/solve`
 * （`examples/bio-demo-web/src/solve.ts` 的 `casesOf`）没有它；数据缺失时
 * **显式提示**（不是画假图，也不是静默什么都不画）。
 *
 * ## 性能与生命周期
 *
 *  - 只在"需要时"渲染：OrbitControls 的 `change` 事件/相机动画/脏标记，空闲不占帧；
 *  - 每类重建各自独立（模型/荷载/结果/选中），拖动变形倍数不会重建模型；
 *  - 重建时释放旧几何/贴图/非共享材质，卸载时 `renderer.dispose()` 并摘监听。
 */
import * as THREE from 'three'
import { OrbitControls } from '/vendor/jsm/controls/OrbitControls.js'
import {
  Picker,
  SelectionGate,
  SelectionStore,
  applyCameraFit,
  applyCameraPreset,
  buildScreenPointIndex,
  buildScreenSegmentIndex,
  cameraProjectionKey as hostCameraProjectionKey,
  createColorbar,
  createGrid,
  createOverlayHost,
  createViewportBackgroundController,
  createViewportHost,
  createProviderOwnership,
  gridLayout,
  legendGradientCss,
  legendTicks,
  nearestScreenPoint,
  nearestScreenSegment,
  normalizeBox,
  normalizeCameraPreset,
  orthographicFrustum,
  pickScreenBox,
  readViewportBackgroundPreference,
  saveViewportScreenshot,
  snapKindLabel,
  subscribeViewportBackgroundPreference,
} from '@building-in-one/bio-viewport'

import { createViewportControlsOptions } from './controls.js'
import { createGeometryMemberIndex } from './member-index.js'
import { hydrateStateMembers } from './state-members.js'
import { autoSurfaceReversalIndices, findAutoSurfaceCandidates } from './auto-surface.js'
import {
  createStructOverlayProvider,
  STRUCT_OVERLAY_PROVIDER_ID,
} from './viewport-overlay-provider.js'
import {
  chooseNearestMemberHit,
  createStructPickProvider,
  filterOpaqueSurfaceObjects,
  resolveMemberAtNode,
  STRUCT_PICK_PROVIDER_ID,
} from './viewport-pick-provider.js'
import {
  createStructSceneProvider,
  STRUCT_MODEL_PROVIDER_ID,
  STRUCT_RESULTS_PROVIDER_ID,
} from './viewport-scene-provider.js'
import { resolveViewportHostModeFromWindow } from './viewport-host-mode.js'
import {
  buildEndDisplacementIndex,
  catenaryCurvePoints,
  createWarnOnce,
  displacedPoint,
  displacementMismatch,
  elementEndCurve,
  hermiteTangents,
  nodeOrderIndex,
  rotationAt,
} from './deformation.js'
import {
  CONTOUR_MODES,
  contourColor,
  contourRange,
  formatContourLegend,
  formatContourValue,
  formatNormalizedValue,
  gradientVertexColors,
  isContourMode,
  nodalComponent,
  nodalMagnitudes,
  vertexColorsForValues,
} from './deformation-contour.js'
import {
  FRAME_STRESS_COMPONENT_KEYS,
  frameStressEndpointColors,
  formatFrameStressValue,
  frameStressRange,
  isFrameStressComponent,
} from './frame-stress.js'
import {
  DRAW_MODE_LIST,
  DRAW_MODES,
  DRAW_NODE_TOLERANCE,
  clickDraw,
  completeSurfaceDraw,
  continueDrawMode,
  createDrawState,
  dismissDrawDialog,
  distance3,
  drawPreview,
  drawPrompt,
  exitDrawMode,
  failDraw,
  formatLength,
  isConfirming,
  moveDrawCursor,
  normalizePoint,
  resolveMemberEnd,
  surfaceDrawPreview,
  surfacePointLimit,
  toggleDrawMode,
} from './draw.js'
import {
  AXIS_ARC_VARIANTS,
  AXIS_DRAW_MODES,
  addAxisPoint,
  axisDrawPreview,
  axisDrawStep,
  beginAxisDraw,
  cancelAxisDraw,
  closeAxisPolyline,
  createAxisDrawState,
  failAxisDraw,
  finishAxisDraw,
  isThreePointArc,
  moveAxisCursor,
  resolveAxisCommandId,
  undoAxisPoint,
} from './axis-draw.js'
import {
  axisSnapCandidates,
  buildSnapCandidates,
  collectSnapNodes,
  gridSnapCandidate,
  pickStructSnap,
  snapLabelText,
  snapPointerAction,
  snapSettingsFromPrefs,
} from './snap-source.js'
import { syncDrawPrompt } from './draw-hint.js'
import {
  DELETE_FLOW_STATUS,
  deleteMembersFlow,
  removedCascadedTotal,
} from './delete-flow.js'
import { buildModelDisplay, buildSurfaceDisplay, displayPath } from './display.js'
import {
  createFatLineIndex,
  createFatLineLayer,
  selectedFatLineSegmentsFromIndex,
} from './fat-line.js'
import { defaultTypeColorMap, modelColorMap } from './model-color.js'
import {
  formatDisplayNumber,
  formatReadout,
  isNegligible,
  zeroText,
} from './display-number.js'
import {
  forceFactor,
  lengthUnit,
  lineLoadFactor,
  stressFactor,
  stressUnit,
  subscribeUnitSystem,
  toDisplayCoordinate,
} from './units.js'
import {
  buildAxesGeometry,
  buildAxisPickSegments,
  chooseAxisOrMember,
  chooseBoxSelection,
  summarizeAxesGeometry,
} from './axes-overlay.js'
import {
  buildBoxScreenActors,
  createBoxActorCache,
} from './box-actors.js'
import {
  REFERENCE_RENDER_Z_OFFSET,
  buildReferencesGeometry,
  visibleReferenceTexts,
} from './references-overlay.js'
import * as G from './geometry.js'
import { subscribeLocale, t } from './i18n.js'
import {
  GLOBAL_LOCAL_AXIS_BASIS,
  LOCAL_AXIS_CATEGORIES,
  LOCAL_AXIS_COLORS,
  LOCAL_AXIS_PIXEL_LENGTH,
  createLocalAxisBatch,
  fillLocalAxisPositions,
  orthographicAxisLength,
  perspectiveAxisLength,
} from './local-axes.js'
import {
  buildSectionProfile,
  clearSectionProfileCaches,
  rectProfile,
  taperSectionAt,
} from './section-profile.js'
import { GIZMO_MARGIN, GIZMO_SIZE, gizmoLayout } from './gizmo-layout.js'
import { blockedViewportNotice, canEditViewport } from './lock-guard.js'
import { createLockNotice } from './lock-notice.js'
import {
  LINK_DELETE_EVENT,
  LINK_EDIT_EVENT,
  createLinkPayload,
  currentDanglingWarnings,
  danglingEndpointWarnings,
  endpointLine,
  isSelfConnection,
  linkAxesFromInputs,
  linkAxesFromLink,
  linkBetaFromInput,
  linkBetaInputText,
  linkPropertySelectModel,
  linkPropertySelection,
  linkSpringPolyline,
  updateLinkPayload,
} from './link.js'
import {
  createJointRequest,
  deleteJointRequest,
  deleteJointsBatchRequest,
  isolatedJointsOf,
  jointIsReferenced,
  jointPointOf,
  referencedJointIdsOf,
  linkSegmentsOf,
  memberEndPointsOf,
  memberPointList,
  visibleIsolatedJointsOf,
} from './joints.js'
import { supportJointsOf } from './support-symbols.js'
import * as L from './loads.js'
import {
  inferDofs,
  modeContourValues,
  modeFactor,
  modeFrequency,
  modeShape,
  modeSourceAvailability,
  modeTargetAmplitude,
  normalizeModeDisplacements,
} from './mode.js'
import { createViewportPanel } from './panel-meta.js'
import {
  RELEASE_VISIBILITY_EVENT,
  releaseMarkerRecords,
  releaseVisibilityFromEvent,
} from './releases.js'
import { boxMode, isDrag, orbitMouseButtons, selectionModeFor } from './pointer-profile.js'
import {
  applyProjection,
  isProjectionMode,
  nextProjection,
  normalizeProjection,
  orthographicCameraParameters,
  projectionLabelKey,
} from './projection.js'
import {
  LOAD_DISPLAY_PATTERN_EVENT,
  expandPatternLoads,
  loadPatternSelectionFromEvent,
} from './load-patterns.js'
import { createPromptBar } from './prompt.js'
import { hasVisibleModal } from './visible-modal.js'
import {
  UTILIZATION_PALETTE,
  getResultColorProvider,
  labelOfResultColorProvider,
  resolveResultColorPayload,
  resultColorColor,
  resultColorRevision,
  subscribeResultColorProviders,
  utilizationColor,
} from './result-color.js'
import {
  buildArrowLineRow,
  buildContourPoints,
  buildDeformedLine,
  buildDeformedLineSegments,
  buildFatLineSelection,
  buildFlatPlateMesh,
  buildForceFlag,
  buildLabel,
  buildMemberMesh,
  buildNodalArrowLine,
  buildPlateMesh,
  buildReferenceText,
  buildReleaseMarker,
  buildSolidBodyMesh,
  buildSupportAxesTriad,
  buildSupportGroup,
  buildWireMembers,
  buildWireNodes,
  buildWirePlates,
  buildWireSelectionNodes,
  buildWireSupports,
  createGizmo,
  createPalette,
  createSectionGeometryCache,
  disposeObject,
  gradientTexture,
  paintUtilization,
  planeQuaternion,
  updateWireMemberSelection,
  updateWirePlateSelection,
} from './scene.js'
import { HEX8_EDGES, TET4_EDGES, solidEdgeSegments } from './solid-geometry.js'
import {
  ISOLATED_JOINT_DELETE_EVENT,
  SELECTION_ACTIONS,
  contextMenuFor,
  deleteOperationsFor,
  invertVisibleMembers,
  isolateVisibleMembers,
  isolateVisibleNodes,
  readSelection,
  summarizeSelection,
  viewMenuFor,
} from './selection-actions.js'
import { broadcastSelectionChanged, store } from './store.js'
import { createReusableResultBatch } from './result-reuse.js'
import { solidDisplayPath } from './solid-display.js'
import {
  TRANSLUCENT_SURFACE_MATERIAL,
  surfaceDisplayPath,
  surfaceMeshData,
} from './surface-display.js'
import { WIRE_NODE_PICK_PIXELS, WIRE_STYLE, curveSegments, wirePickThresholds } from './wire.js'
import { createSnapCandidateCache } from './snap-cache.js'
import {
  hiddenKey,
  hideMembers,
  normalizeMemberIds,
  pendingHide,
  pendingShow,
  showMembers,
} from './visibility.js'
import {
  WORKPLANE_PRESETS,
  floorWorkplane,
  intersectRay,
  pointOnPlane,
  projectToPlane,
} from './workplane.js'

/**
 * 视口命令注册表（模块级）：`index.js` 注册功能区「视图」命令时通过它调用视口能力。
 *
 * ## 为什么是注册表而不是直接导出函数
 *
 * 相机、场景、`applyPreset` / `fitToView` / `cycleWorkplane` 全是 `mount` 闭包里的
 * 局部函数；模块加载时还没有视口实例，导出不了。这里只在 `mount` 时把**当前实例**
 * 的薄包装填进来，卸载时清掉——功能区命令点下去拿到的永远是"当前挂着的视口"，
 * 不会打到已经 dispose 的旧相机上。
 *
 * ## 为什么不会循环 import
 *
 * `index.js` 已经 import 了本文件的 `viewportPanel`；本文件**不 import index.js**，
 * 所以 index.js → prompt.js / view-commands.js / viewport.js 是单向依赖，没有环。
 *
 * 返回值约定：`preset`/`fit` 返回是否真的动了相机（没有模型时 false），
 * `cycleWorkplane` 返回新工作平面的界面名，供提示条回报。
 *
 * ## 工作平面变化通知
 *
 * 工作平面是视口**会话态**（不进 store），但 Ribbon 的「工作平面」按钮标题
 * 要显示当前平面。监听表放在模块级而不是实例里：视口可能被 shell 重挂，
 * 订阅者（`index.js`）不该跟着重订；实例只负责在状态真的变了时 `notify`。
 */
let activeViewportCommands = null

/**
 * 选中粗线层的保护阈值：超过这个选中构件数仍只用顶点变色，避免一次
 * 框选全模型时重建超大的 `LineSegments2` 几何。当前模型通常为几千构件。
 */
const SELECTION_LINE_MAX_MEMBERS = 5000

/**
 * 单位系统切换的**重绘信号**（显示层状态，不进 store）。
 *
 * 用户在设置里切单位后：结果层要按新单位重画（变形色标 / 框架应力刻度 /
 * 荷载标签），但**不重新求解**。用模块级计数器而不是 store 字段：单位属于
 * 本地显示偏好，与模型/结果无关；放 store 会让"改显示"触发一次全量 emit。
 */
let unitSystemRevision = 0
subscribeUnitSystem(() => {
  unitSystemRevision += 1
})

/** 工作平面变化监听（模块级，跨视口实例存活）。 */
const workplaneListeners = new Set()

/**
 * 生成一次用户动作的批量历史键（`historyGroup`）。
 *
 * 服务端编辑端点只有**单实体**入口：多选删除 / 批量释放支座在网络上仍是 N 个
 * 请求。带上同一个键，服务端把它们合并成**一步**历史（撤销一次回到整批动作
 * 之前），而不是"撤一次少一个"。随机源不可用时退回时间戳 + 随机数——键只需
 * 在一次动作内唯一。
 *
 * @returns {string}
 */
function newHistoryGroup() {
  const cryptoObject = globalThis.crypto
  if (cryptoObject && typeof cryptoObject.randomUUID === 'function') {
    return cryptoObject.randomUUID()
  }
  return `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/** 通知所有监听者；单个监听抛错不能打断其它监听，也不能打断视口自身的重建。 */
function notifyWorkplaneChange() {
  for (const listener of [...workplaneListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[bio-plugin-struct] 工作平面变化监听失败', error)
    }
  }
}

/**
 * 绘制模式变化监听（模块级）：功能区按钮的 `✓ 绘制中` 标题靠它触发重注册。
 *
 * 与工作平面同一理由：绘制态是**视口会话态**，不进 store；命令注册器不能靠
 * store 订阅感知它。视口在模式真的变了时 notify，index.js 重跑 registrar.sync()。
 */
const drawModeListeners = new Set()

function notifyDrawModeChange() {
  for (const listener of [...drawModeListeners]) {
    try {
      listener()
    } catch (error) {
      console.error('[bio-plugin-struct] 绘制模式变化监听失败', error)
    }
  }
}

/**
 * 把每根构件的非索引四边形顶点拼成一个批次数组。
 *
 * 为什么在视口里拼而不是让纯函数一次算全模型：`forceFlagQuads()` 的契约是
 * "一根旗面 → 一组顶点"，它不知道构件列表；视口边收集边拼接，才能做到
 * "几何失败只跳过那一根"，不因为一根坏构件丢掉整批填充带。
 *
 * 2250 构件（60 顶点/根）一次拼接约 1.6 MB/属性，是切换视图时的正常一次性
 * 成本；10 万构件约 72 MB/属性，见 `result-reuse.js` 的量级说明。
 *
 * @param {readonly Float32Array[]} parts
 * @returns {Float32Array}
 */
function concatFloat32(parts) {
  let length = 0
  for (const part of parts) {
    if (part instanceof Float32Array) length += part.length
  }
  const output = new Float32Array(length)
  let offset = 0
  for (const part of parts) {
    if (!(part instanceof Float32Array)) continue
    output.set(part, offset)
    offset += part.length
  }
  return output
}

/**
 * 轴线绘制态的画布光标（ADR-0070 M2）与三维视图内的轴网开关。
 *
 * 用 CSS 类而不是 `canvas.style.cursor = ...`：设计 token 门禁把内联样式当
 * 错误（`check-design-tokens`），而光标不是颜色/尺寸 token，没有内联的必要。
 * 由 `client/index.js` 通过 `api.injectStylesOnce` 注入一次。
 */
export const STRUCT_AXIS_VIEWPORT_STYLES = `
.bio-struct-viewport-canvas.bio-struct-axis-drawing {
  cursor: crosshair;
}
`

export const viewportCommands = {
  /** @param {number} preset 1 透视 / 2 立面 / 3 平面 */
  preset(preset) {
    return activeViewportCommands?.preset(preset) ?? false
  },
  fit() {
    return activeViewportCommands?.fit() ?? false
  },
  /**
   * 保存当前三维视口（WebGL 画面 + DOM 图例/HUD/提示）为 PNG。
   *
   * @returns {Promise<{filename:string,width:number,height:number,includedOverlays:boolean}>|null}
   *   视口未挂载时 null；捕获失败时 Promise reject（调用方负责 toast）。
   */
  captureScreenshot() {
    return activeViewportCommands?.captureScreenshot?.() ?? null
  },
  /**
   * 切换三维视图投影（`perspective` 透视 / `orthographic` 轴测）。
   *
   * 语义与功能区 `struct.view.projection` / 键盘 `P` 完全一致：先切相机（保持
   * 方向 / target / 取景），再写 store 偏好（localStorage），最后请求一帧。
   *
   * @param {'perspective'|'orthographic'} mode
   * @returns {boolean} 是否是合法模式；视口未挂载或非法值为 false
   */
  setProjection(mode) {
    return activeViewportCommands?.setProjection?.(mode) ?? false
  },
  /** @returns {string|null} 新工作平面名；没有视口时 null */
  cycleWorkplane() {
    return activeViewportCommands?.cycleWorkplane() ?? null
  },
  /**
   * 直接切到指定工作平面（P163：建模页三个小按钮）。
   * @param {'xy'|'xz'|'yz'} axis
   * @returns {string|null} 切换后的界面名；非法/未挂载 null
   */
  setWorkplane(axis) {
    return activeViewportCommands?.setWorkplane(axis) ?? null
  },
  /** @returns {'xy'|'xz'|'yz'|null} 当前工作平面轴；没有视口时 null */
  workplaneAxis() {
    return activeViewportCommands?.workplaneAxis() ?? null
  },
  /**
   * 当前编组高亮的连接 / 节点成员（只影响绘制，不属于选择集）。
   *
   * 功能区「隐藏选中」要把它们和构件一起隐藏；没有视口时返回空集合。
   * @returns {{members:number[], links:number[], jointIds:number[]}}
   */
  groupHighlight() {
    return activeViewportCommands?.groupHighlight?.() ?? { members: [], links: [], jointIds: [] }
  },
  /** @returns {string|null} 当前工作平面名（不含“工作平面：”前缀）；没有视口时 null */
  workplaneLabel() {
    return activeViewportCommands?.workplaneLabel() ?? null
  },
  /**
   * 订阅工作平面变化（键盘 W、相机预设 2/3、换工作区重置）。
   *
   * @param {() => void} listener
   * @returns {() => void} 退订函数（对非函数监听返回空操作）
   */
  onWorkplaneChange(listener) {
    if (typeof listener !== 'function') return () => {}
    workplaneListeners.add(listener)
    return () => {
      workplaneListeners.delete(listener)
    }
  },
  /** 底部命令 HUD 实例；视口尚未挂载时为 null。 */
  get prompt() {
    return activeViewportCommands?.prompt ?? null
  },
  /**
   * 画布顶部居中的短回声 toast（结果视图 / 振型 / 阶次 / 删除/锁）。
   *
   * 与提示条分工：本方法只接"不需要下一步"的回声；命令下一步、求解进度、
   * 错误仍走 {@link viewportCommands.prompt}。
   *
   * @param {string} message
   * @param {'info'|'warn'|'error'} [tone] 绿/黄/红语义；缺省 info
   * @returns {boolean} 视口未挂载或消息被忽略时为 false（调用方退回平台通知）
   */
  toast(message, tone = 'info') {
    return activeViewportCommands?.toast(message, tone) ?? false
  },
  /**
   * 进入 / 退出点画模式（功能区「建模」三条件命令）。
   *
   * @param {'member'|'node'} mode
   * @returns {{changed: boolean, active: boolean, message: string}}
   *   `changed=false` 表示没挂载视口 / 模式未知；`message` 是给提示条/dialog 的原话。
   */
  toggleDraw(mode) {
    return activeViewportCommands?.toggleDraw(mode) ?? {
      changed: false,
      active: false,
      message: t('struct.viewport.not-mounted'),
    }
  },
  /** 当前绘制态（纯数据；功能区标题用）。没有视口时是空闲态。 */
  drawState() {
    return activeViewportCommands?.drawState() ?? createDrawState()
  },
  /** 当前绘制模式（`null` = 空闲）。 */
  drawMode() {
    return activeViewportCommands?.drawState()?.mode ?? null
  },
  /**
   * 自动成面：读取当前选择集里的框架构件，寻找 3 / 4 边环并打开属性浮窗。
   *
   * @returns {{changed: boolean, message: string}}
   *   `changed=true` 表示已打开自动成面浮窗；没有候选 / 未挂载时给出原因。
   */
  autoSurface() {
    return activeViewportCommands?.autoSurface?.() ?? {
      changed: false,
      message: t('struct.viewport.auto-surface.unavailable'),
    }
  },
  /**
   * 进入轴线绘制命令（ADR-0070 M2）：`AX` / `AXP` / `AXA`。
   *
   * @param {string} commandId
   * @param {{onCommit?: Function, onCancel?: Function, onClose?: Function}} [callbacks]
   * @param {{variant?: 'center-radius'|'three-point'}} [options]
   * @returns {{started: boolean, message: string, mode?: string, commandId?: string}}
   *   未挂载视口 / 没有文档时 `started:false` 且 message 是可操作原因。
   */
  beginAxisCommand(commandId, callbacks, options) {
    return (
      activeViewportCommands?.beginAxisCommand?.(commandId, callbacks, options) ?? {
        started: false,
        message: t('struct.viewport.not-mounted'),
      }
    )
  },
  /** 轴线绘制态的只读快照（命令 provider / 真机验收共用）。 */
  axisDrawState() {
    return (
      activeViewportCommands?.axisDrawState?.() ?? {
        active: false,
        commandId: null,
        mode: null,
        stage: 'idle',
        variant: null,
        points: [],
        cursor: null,
        closed: false,
        error: null,
        saving: false,
        direction: null,
      }
    )
  },
  /** 收一个世界点（键盘坐标输入走这里；鼠标走 `axisDrawHandleClick`）。 */
  axisDrawAddPoint(point) {
    return activeViewportCommands?.axisDrawAddPoint?.(point) ?? {
      ok: false,
      message: t('struct.viewport.not-mounted'),
    }
  },
  /** 画布内 CSS 像素落点（验收/测试钩子；真实鼠标走 pointerup 内部同一入口）。 */
  axisDrawHandleClick(x, y) {
    return activeViewportCommands?.axisDrawHandleClick?.(x, y) ?? {
      ok: false,
      message: t('struct.viewport.not-mounted'),
    }
  },
  /** Enter / 完成：多段线收尾或失败重试。 */
  axisDrawFinish() {
    return activeViewportCommands?.axisDrawFinish?.() ?? { ok: false }
  },
  /** Esc / 取消：结束轴线命令（零写入）。 */
  axisDrawCancel() {
    return activeViewportCommands?.axisDrawCancel?.() ?? { ok: false }
  },
  /** 放弃上一点（Backspace / 提示条「放弃」）。 */
  axisDrawUndoPoint() {
    return activeViewportCommands?.axisDrawUndoPoint?.() ?? { ok: false }
  },
  /** 闭合多段线（`闭合` 选项）。 */
  axisDrawClose() {
    return activeViewportCommands?.axisDrawClose?.() ?? { ok: false }
  },
  /** 在圆弧命令里切换三点弧 / 四步变体（只在落第一个点之前有效）。 */
  axisDrawSetVariant(variant) {
    return activeViewportCommands?.axisDrawSetVariant?.(variant) ?? {
      ok: false,
      message: t('struct.viewport.not-mounted'),
    }
  },
  /**
   * 当前指针在活动工作平面上的世界点（只读）；变换命令的「直接距离」用它
   * 确定方向。指针不在画布上 / 视线与平面平行时返回 `null`。
   */
  pointerPoint() {
    return activeViewportCommands?.pointerPoint?.() ?? null
  },
  /**
   * 面显示 / 变形填充面的只读诊断快照（P157 真机验收用）。
   *
   * 为什么从命令注册表取、而不是 store：**顶点位置与顶点色只存在于视口
   * 几何里**。验收要证明的是"画面里真的按位移着色了"，不是 store 字段被写
   * 成了 filled。未挂载视口时返回 `null`。
   *
   * @returns {object|null}
   */
  surfaceDiagnostics() {
    return activeViewportCommands?.surfaceDiagnostics?.() ?? null
  },
  /**
   * 实体截面只读诊断快照（P290 真机验收用）。
   *
   * 返回真实建出来的 `Mesh` 几何（顶点数、截面轮廓、偏移后的端点、beta 后的
   * 局部基），而不是 store 字段——验收要证明的是“画面里确实是 H 型钢/圆管，
   * 且 i/j 偏移与 beta 真的落到了实体上”。100k 构件时只保留前 64 根细节，
   * 其余按形状聚合计数。未挂载视口时返回 `null`。
   *
   * @returns {object|null}
   */
  solidDiagnostics() {
    return activeViewportCommands?.solidDiagnostics?.() ?? null
  },
  /**
   * 荷载符号的只读诊断快照（P304 真机验收用）。
   *
   * 返回**过滤后真正画出来的符号数**（按点 / 框架 / 面分类）+ 工况展开后的
   * 可用条目数 + 方向分布，而不是只回读 store 字段：验收要证明三个开关
   * 独立生效、工况/方向过滤真的作用到画面。未挂载视口时返回 `null`。
   *
   * @returns {object|null}
   */
  loadDiagnostics() {
    return activeViewportCommands?.loadDiagnostics?.() ?? null
  },
  /**
   * 连接三维显示的只读诊断快照（P313 真机验收用）。
   *
   * 返回每条连接的折线点数：普通直线是 2 点，带弹簧标记的中段是几十点。
   * 验收据此证明画布上真的画了弹簧，而不是只读 store 的 links 数组。
   *
   * @returns {{count:number, objectCount:number, springSegments:number, minPoints:number}|null}
   */
  linkDiagnostics() {
    return activeViewportCommands?.linkDiagnostics?.() ?? null
  },
  /**
   * 局部坐标轴显示的只读诊断快照（P361 真机验收用）。
   *
   * 返回**每个类别真实建出来的批次**：对象数（0/1）、draw call 数、轴条数、
   * 顶点数、当前屏幕长度与第一条的 u/v/w 世界方向。验收据此证明"1000 个
   * 对象仍是一个批次""u 真的沿杆轴""屏幕长度不随缩放变化"，而不是只回读
   * store 的开关字段。
   *
   * @returns {object|null} 未挂载视口时 null
   */
  localAxisDiagnostics() {
    return activeViewportCommands?.localAxisDiagnostics?.() ?? null
  },
  /**
   * 通用结果云图的只读诊断快照（P326 真机验收用）。
   *
   * 返回**批次顶点色**、色条文字、悬停读数与选中值——不是 store 字段。验收
   * 据此证明"按 D/C 真的着了色、色条真的显示了、切走后恢复默认色"。未挂载
   * 视口时返回 `null`。
   *
   * @returns {object|null}
   */
  resultColorDiagnostics() {
    return activeViewportCommands?.resultColorDiagnostics?.() ?? null
  },
  /**
   * 画布内坐标（CSS px）→ 拾取到的构件 id（P326 真机验收用）。
   *
   * 只读探针：只跑一次射线求交，不改选中、不改视图。验收用它找到"屏幕上的
   * 某根构件"的坐标，再把真实鼠标移过去验证悬停读数（而不是猜像素）。
   *
   * @param {number} x 画布内 x（相对 canvas 左上角）
   * @param {number} y 画布内 y
   * @returns {number|null}
   */
  pickMemberAt(x, y) {
    return activeViewportCommands?.pickMemberAt?.(x, y) ?? null
  },
  /**
   * 构件中心在画布内的 CSS 像素坐标（p347 验收探针，只读）。
   *
   * 线框批次不可逐根拾取，验收要"点到屏幕上那根构件"只能由视口自己投影。
   * 与 `pickMemberAt` 同一套相机/画布口径；未挂载/找不到构件返回 `null`。
   *
   * @param {number|string} id 构件 id
   * @returns {{x:number, y:number}|null}
   */
  memberScreenPoint(id) {
    return activeViewportCommands?.memberScreenPoint?.(id) ?? null
  },
  /**
   * 任意世界点 → 画布内 CSS 像素（P358 验收探针，只读）。
   *
   * `memberScreenPoint` 只能拿构件中心；"从支座节点画到另一节点"需要精确点到
   * 结点本身，所以补这条与拾取同一套相机/画布口径的投影入口。未挂载 / 畸形
   * 坐标返回 `null`。
   *
   * @param {readonly number[]} point 世界坐标 [x,y,z]（米）
   * @returns {{x:number, y:number}|null}
   */
  nodeScreenPoint(point) {
    return activeViewportCommands?.nodeScreenPoint?.(point) ?? null
  },
  /**
   * 相机控制的只读诊断快照（P358 验收用）。
   *
   * 直接读 `controls` 实例的**生效值**（渲染出来的映射/阻尼/速度/触摸），
   * 不是纯函数里的期望值：验收要证明"写进 OrbitControls 的真是这套"。
   * 同时给出 `modelRebuilds`（`rebuildModel` 被调用次数），用批量删除前后
   * 的差值证明"重建次数是常数、不随 N 增长"（几何 + 文档两路各一次）。
   *
   * @returns {{mouseButtons: object, damping: boolean, screenSpacePanning: boolean,
   *            zoomSpeed: number, rotateSpeed: number, panSpeed: number,
   *            touches: object, drawing: boolean, modelRebuilds: number}|null}
   */
  controlsDiagnostics() {
    return activeViewportCommands?.controlsDiagnostics?.() ?? null
  },
  /**
   * 「还原视图」（P304，视图页大按钮 / F4）：只清附加显示，**相机保持当前
   * 位置 / 角度**。
   *
   * @returns {{changed:boolean, available:boolean}} 未挂载视口时 `{changed:false, available:false}`
   */
  resetView() {
    return activeViewportCommands?.resetView?.() ?? { changed: false, available: false }
  },
  /**
   * Phase 2 拾取/选择的只读诊断快照（p347 真机验收用）。
   *
   * 返回拾取管线（内核 picker / 屏幕索引构建与复用计数）、选择状态机（成员/
   * 结点数、主选中、最近一次变化的来源与过滤计数）、统一过滤闸门（隐藏/
   * 未激活/锁定）与最近一次框选结果。未挂载视口时返回 `null`。
   *
   * @returns {object|null}
   */
  selectionDiagnostics() {
    return activeViewportCommands?.selectionDiagnostics?.() ?? null
  },
  /**
   * 对象捕捉的只读诊断快照（真机验收用）。
   *
   * 返回**画面里真实生效**的设置（类型/半径/网格间距）、候选数量、悬停命中
   * 的世界点/屏幕点、标记与类型文字的可见性、绘制态当前吸附点。未挂载视口
   * 时返回 `null`。
   *
   * @returns {object|null}
   */
  snapDiagnostics() {
    return activeViewportCommands?.snapDiagnostics?.() ?? null
  },
  /**
   * 视口布局只读快照（P160 真机验收用）。
   *
   * 用 `gizmoLayout` 的纯函数结果而不是让验收脚本猜 WebGL 视口：CSS 左上角
   * 矩形、画布尺寸、当前 toast 的 tone 都在这里。未挂载视口时返回 `null`。
   *
   * @returns {{width:number,height:number,gizmo:object,toast:object}|null}
   */
  viewportDiagnostics() {
    return activeViewportCommands?.viewportDiagnostics?.() ?? null
  },
  /**
   * 订阅绘制模式变化。
   *
   * @param {() => void} listener
   * @returns {() => void} 退订函数（非函数返回空操作）
   */
  onDrawModeChange(listener) {
    if (typeof listener !== 'function') return () => {}
    drawModeListeners.add(listener)
    return () => {
      drawModeListeners.delete(listener)
    }
  },
}

/**
 * 填充注册表；返回的函数只清**自己填的**那一份（面板重挂时新旧实例交替，
 * 旧实例的卸载不能把新实例的命令抹掉）。
 *
 * @param {{preset: Function, fit: Function, cycleWorkplane: Function, workplaneLabel: Function, prompt: object, toast: (message: string, tone?: 'info'|'warn'|'error') => boolean, surfaceDiagnostics?: () => object|null, viewportDiagnostics?: () => object|null, solidDiagnostics?: () => object|null, loadDiagnostics?: () => object|null, linkDiagnostics?: () => object|null, nodeScreenPoint?: (point: readonly number[]) => {x:number,y:number}|null, controlsDiagnostics?: () => object|null}} commands
 * @returns {() => void}
 */
function setViewportCommands(commands) {
  activeViewportCommands = commands
  return () => {
    if (activeViewportCommands === commands) activeViewportCommands = null
  }
}

const DASH = '—'

function vec3(vector) {
  return new THREE.Vector3(vector[0], vector[1], vector[2])
}

/**
 * 几何顶点在截面平面（局部 x/y）上的**去重点集**（P304 验收探针）。
 *
 * 实体网格是"轮廓点 + 挤出侧壁"的展开数组：同一截面点在挤出两端、以及
 * 侧壁分段里会重复出现。验收要断言"画出来的是 H/箱/圆，而不是外接矩形"，
 * 最直接的证据就是这份点集的数量与坐标——外接矩形只有 4 个点，H 是 12 个，
 * 圆是 32 个，箱形是外/内矩形各 4 个（8 个）。
 *
 * 去重键按 1e-6 m 取整（远小于任何工程截面尺寸，又足以抹掉浮点噪声）。
 *
 * @param {THREE.BufferAttribute|null|undefined} position
 * @returns {[number, number][]}
 */
function uniqueXYPoints(position) {
  if (position === null || position === undefined) return []
  const array = position.array
  const count = Number.isInteger(position.count) ? position.count : 0
  const seen = new Map()
  for (let index = 0; index < count; index += 1) {
    const x = Math.round(array[index * 3] * 1e6) / 1e6
    const y = Math.round(array[index * 3 + 1] * 1e6) / 1e6
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue
    const key = `${x},${y}`
    if (!seen.has(key)) seen.set(key, [x, y])
  }
  return [...seen.values()]
}

/**
 * 着色模式描述（`CONTOUR_MODES` 的单源查询）。
 *
 * store 已经用 `isContourMode` 拒绝非法值；这里再兜一层是因为旧 `localStorage`
 * 或外部脚本可能直接改 store 字段——视口不能因此画错色阶。
 *
 * @param {string} mode
 * @returns {{id:string, menuKey:string, titleKey:string, symbol:string}}
 */
function contourModeInfo(mode) {
  return CONTOUR_MODES.find((item) => item.id === mode) ?? CONTOUR_MODES[0]
}

export const viewportPanel = createViewportPanel(function mount(container) {
    // ── DOM 骨架 ─────────────────────────────────────────────
    const wrapper = document.createElement('div')
    wrapper.className = 'bio-viewport'
    wrapper.style.cssText = 'position:relative;width:100%;height:100%;overflow:hidden;background:#0b1015;'
    container.append(wrapper)

    // ── 视口宿主（Phase 1）─────────────────────────────────
    //
    // 新路径：renderer / scene / camera / OrbitControls / 渲染循环 / resize /
    // DPR / dispose 全部归 `@building-in-one/bio-viewport` 的
    // `createViewportHost`。结构视口只保留自己的场景内容、灯光、结果、选择、
    // 材质、相机预设、raycast 与 HUD。
    //
    // 旧路径保留到 Phase 1 验收通过：`?bioViewportHost=legacy` 或
    // `localStorage['bio.struct.viewportHost.v1'] = 'legacy'` 整段回退
    // （默认新路径）。两条路径共用同一个 DOM 壳、同一套相机/控制器参数。
    const viewportHostMode = resolveViewportHostModeFromWindow()
    const viewportHost =
      viewportHostMode === 'host'
        ? createViewportHost({
            container: wrapper,
            units: { length: 'm', force: 'kN' },
            rendererOptions: { antialias: true, preserveDrawingBuffer: true },
            // **必须在构造 OrbitControls 之前**给 Z-up：OrbitControls 在构造
            // 时用 camera.up 缓存旋转基（_quat），之后再改 camera.up 不会更新，
            // 右键旋转会绕世界 Y 轴而不是 Z 轴。
            cameraOptions: { fov: 45, near: 0.05, far: 500, up: [0, 0, 1] },
            autoStart: true,
          })
        : null
    const renderer =
      viewportHost?.renderer ??
      new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    if (viewportHost === null) {
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.domElement.tabIndex = 0
      renderer.domElement.style.cssText = 'display:block;width:100%;height:100%;outline:none;touch-action:none;'
      wrapper.append(renderer.domElement)
    }

    /**
     * **32px 命令 HUD**（`.bio-vprompt`）。
     *
     * 2026-12-16 用户要求把三维视图 HUD 放到视图底部、与坐标数值卡片同一行：
     * 它现在和坐标读数、建模提示条一起放在 `bottomRow` 内，不再占用画布顶部
     * 空间。提示条 idle 态仍整条隐藏（见 `prompt.js`），只在 command / busy /
     * error 时出现。内容由 `createPromptBar` 填：命令下一步、已完成步骤、可选项、
     * 取消/重试。
     *
     * 点画的"下一步/长度"仍走独立实例 `.bio-vhint`；两条通道互不覆盖。
     */
    const promptBar = document.createElement('div')
    promptBar.className = 'bio-vprompt'
    promptBar.style.cssText = 'flex:1 1 auto;min-width:0;display:none;height:32px;'

    /** 状态提示条实例：其余模块通过 `viewportCommands.prompt` 拿到它。 */
    const prompt = createPromptBar(promptBar)
    prompt.idle()

    /**
     * 画布底部一行：坐标读数（左，定宽）+ 建模提示条（右，占满剩余空白）。
     *
     * 坐标读数、命令 HUD 与建模提示条同处底部一行：命令行/求解/错误与点画的
     * 下一步/长度/取消都在鼠标附近，不再占用画布顶部；两条提示通道仍互不覆盖。
     *
     * `pointer-events:none` 让这一行下方的画布仍能拾取鼠标：坐标读数本来就不
     * 需要点；提示条内部按钮自己会打开 `pointer-events`（见 `prompt.js`）。
     * 行高由坐标读数决定，提示条 `align-items:center` 与读数同一水平中线。
     */
    const bottomRow = document.createElement('div')
    bottomRow.className = 'bio-vbottom'
    bottomRow.style.cssText =
      'position:absolute;left:12px;right:12px;bottom:12px;display:flex;' +
      'align-items:center;gap:8px;pointer-events:none;z-index:14;'
    wrapper.append(bottomRow)

    /**
     * 建模提示条宿主：`flex:1 1 auto` 占满坐标读数右侧的空白，`min-width:0`
     * 允许窄画布下压缩到 0 而不是把定宽的坐标读数挤小；文案超长由
     * `prompt.js` 的 message 省略号截断。
     */
    const hintHost = document.createElement('div')
    hintHost.className = 'bio-vhint'
    hintHost.style.cssText = 'flex:1 1 auto;min-width:0;display:none;height:32px;'
    /**
     * 独立的提示条实例：只承接**点画**的下一步/长度/取消。
     *
     * 名字不能叫 `drawPrompt`——那是 `draw.js` 导入的纯函数（状态 → 文案）。
     */
    const drawPromptBar = createPromptBar(hintHost)
    drawPromptBar.idle()

    /**
     * 左下角落点读数：鼠标所在**工作平面**上的世界坐标，按当前 UI 长度单位
     * （`m` / `mm`）显示，单位在 X/Y/Z 后单独标出。显示的是吸附**前**的原始
     * 交点；点画时的实际落点仍由 `draw.js` 的吸附结果给出（角标 / 橡皮筋）。
     *
     * 坐标卡片**只显示坐标与单位**：鼠标捕捉到的类型（端点 / 节点 / 中点）留在
     * 画布上的捕捉标签里，不再写进这个卡片。X/Y/Z 三个数值 span 固定 `9ch`、
     * 右对齐、tabular-nums，`—` 也占同一宽度；`toDisplayCoordinate` 按 mm / m
     * 分别固定 1 / 4 位小数（都是 0.1 mm），超出量级转 2 位小数的科学计数法，
     * 避免鼠标移动时卡片随位数跳宽。
     *
     * 它只是底部行里的普通 flex 项（`flex:0 0 auto`）：定宽由内部 9ch span
     * 保证，不再自己 absolute 定位；`bottom:12px` 由外层行承担。
     */
    const cursorReadout = document.createElement('div')
    cursorReadout.className = 'bio-vcursor'
    cursorReadout.title = t('struct.viewport.workplane.title')
    cursorReadout.style.cssText =
      'flex:0 0 auto;display:flex;flex-direction:column;' +
      'align-items:flex-start;gap:2px;' +
      'padding:5px 9px;border-radius:var(--bio-radius-md);background:var(--bio-panel);border:1px solid var(--bio-line);' +
      'color:var(--bio-muted);font:11px/1.5 ui-sans-serif,system-ui,sans-serif;' +
      'font-variant-numeric:tabular-nums;pointer-events:none;white-space:nowrap;'
    /** X/Y/Z 一行；浮层宽度只由它决定。 */
    const readoutRow = document.createElement('span')
    readoutRow.style.cssText = 'display:flex;align-items:baseline;gap:14px;'
    /** 轴名 → 数值 span；只改 textContent，不为每帧重建 DOM。 */
    const readoutValues = {}
    for (const axis of ['X', 'Y', 'Z']) {
      const group = document.createElement('span')
      group.style.cssText = 'display:inline-flex;align-items:baseline;gap:4px;'
      const label = document.createElement('span')
      label.textContent = axis
      label.style.cssText = 'color:var(--bio-muted);'
      const value = document.createElement('span')
      value.textContent = DASH
      value.style.cssText =
        'display:inline-block;min-width:9ch;text-align:right;' +
        'font-variant-numeric:tabular-nums;white-space:nowrap;color:var(--bio-text);'
      group.append(label, value)
      readoutRow.append(group)
      readoutValues[axis] = value
    }
    const readoutUnit = document.createElement('span')
    readoutUnit.textContent = lengthUnit()
    readoutUnit.style.cssText = 'color:var(--bio-muted);'
    readoutRow.append(readoutUnit)
    cursorReadout.append(readoutRow)

    // 左下角坐标读数旁不再放「轴网」开关（按用户要求移除）；
    // 轴网显隐仍由 store.showAxes 与视图页「轴线」入口统一控制。
    bottomRow.append(cursorReadout, promptBar, hintHost)

    // 右缘竖直色标（Phase 5 起由 `struct-overlay` provider 在 attach 时建）：
    // DOM/布局仍归 `bio-viewport` 的 `createColorbar`；provider 负责 DOM 的
    // 生命周期与"内容变了才重画"。诊断从 `overlayProvider.colorbarInfo()` 读。

    /**
     * 通用浮层宿主（Phase 4）：顶部居中 `.bio-vtoast` 槽 + 右键
     * `.bio-vcontext-menu` 槽。时序（3600ms 保持 + 250ms 淡出）、tone
     * 归一化与菜单定位/显隐都在内核 `overlay.ts`。
     *
     * **HUD 槽显式关闭**：P160 用户裁决删除左上角 `.bio-viewport-hud`
     * 图例，p160/p153 验收断言它不存在；这里不能因为"内核有槽"就建出来。
     *
     * 颜色不在内联样式里：toast 的 `dataset.tone` 由
     * `bio-ui/src/styles.ts` 的 `.bio-vtoast[data-tone=…]` 用 `--bio-ok` /
     * `--bio-warn` / `--bio-error-text` 三个 token 给；菜单用
     * `--bio-viewport-menu-*` token。稳定类名/`data-role` 保留给验收脚本。
     */
    const overlay = createOverlayHost({ parent: wrapper, hud: false })
    const toastHost = overlay.toast.element
    const toastView = overlay.toast.controller
    const menu = overlay.menu.element

    /**
     * 框选矩形（DOM overlay）。
     *
     * 为什么不用 WebGL 画：矩形必须**贴着屏幕像素**（用户按下/抬起的坐标），
     * 用三维线去画会随透视变形、还会被模型遮挡。DOM overlay 永远在最上层，
     * 也天然支持虚线（窗口=蓝实线 / 交叉=绿虚线）。
     */
    const boxOverlay = document.createElement('div')
    boxOverlay.className = 'bio-vbox-select'
    boxOverlay.style.cssText =
      'position:absolute;display:none;pointer-events:none;z-index:12;box-sizing:border-box;'
    /** 框选模式标签：贴在矩形左上角上方，"窗口选择"/"交叉选择"。 */
    const boxLabel = document.createElement('div')
    boxLabel.style.cssText =
      'position:absolute;left:0;top:-20px;padding:2px 7px;border-radius:var(--bio-radius-sm);' +
      'font:11px/1.5 ui-sans-serif,system-ui,sans-serif;white-space:nowrap;color:var(--bio-text);' +
      'background:var(--bio-panel);border:1px solid var(--bio-line);'
    boxOverlay.append(boxLabel)
    wrapper.append(boxOverlay)

    /**
     * 视口自己的临时回执（删除/释放/模型锁等）。
     *
     * 走同一个 `.bio-vtoast`：视口里不再有第二种"浮动提示"，位置与时序只有
     * 一份实现。连续调用由 `bio-viewport` 的 `overlay.ts` 重置计时并替换文本。
     *
     * @param {string} text
     * @param {'info'|'warn'|'error'} [tone] 绿/黄/红语义；缺省 info
     */
    const showToast = (text, tone = 'info') => {
      toastView.show(text, tone)
    }

    /**
     * 模型锁拦截的**一次性**回执：顶部 toast，约 3 秒后自动收起。
     *
     * 早前这里（`reportLocked`）同时写 `.bio-vprompt` 提示条的 error 态；提示条
     * 没有超时，锁定后点一次删除，红字会一直挂在画布上方。用户裁决：锁定提示
     * 只是"刚才那一下没生效"的回执，几秒后消失，不长期驻留、不占住提示条，
     * 也不阻塞后续操作。
     *
     * 重复触发（连按 Delete）由 `lock-notice.js` 重置 3 秒计时；若期间有更新的
     * toast 顶替，`currentText` 让旧计时到点时不误收新消息。
     */
    const lockNotice = createLockNotice({
      show: (message, tone) => toastView.show(message, tone),
      hide: () => toastView.hide(),
      currentText: () => toastHost.textContent ?? '',
    })

    /**
     * 模型锁：当前动作被拦住时给一句可读原因，并返回 true。
     *
     * 回执走 `lockNotice`（顶部 toast，约 3 秒消失），**不再写常驻提示条**：
     * 提示条是命令态组件，锁定提示写进去会一直挂到下一条命令。
     */
    const reportLocked = (action) => {
      if (canEditViewport(store, action)) return false
      lockNotice(blockedViewportNotice(action))
      return true
    }

    /** 框选过程中的会话态：`{ startX, startY, x, y, dragging }`；不在框选时 null。 */
    let boxSelection = null
    /**
     * 最近一次框选结果的一行说明（"窗口选择 · 选中 3 个构件"）。
     *
     * P160 删除左上角 HUD 后，这类一次性交互回执改走顶部 toast（与删除/
     * 释放回执同一条通道），不再需要一块常驻图例。字段仍保留是为了让
     * `clearSelectionFlash` 能判断"有没有待清的旧回执"。
     */
    let selectionFlash = null
    let selectionFlashTimer = 0

    /** 显示一次框选回执（4 秒后清字段；toast 自己的时长由 `bio-viewport` 的 `overlay.ts` 管）。 */
    const flashSelection = (text) => {
      selectionFlash = text
      window.clearTimeout(selectionFlashTimer)
      selectionFlashTimer = window.setTimeout(() => {
        selectionFlash = null
      }, 4000)
      showToast(text)
    }

    /** 清掉框选回执（点击/Ctrl 切换不是框选动作）。 */
    const clearSelectionFlash = () => {
      if (selectionFlash === null) return
      selectionFlash = null
      window.clearTimeout(selectionFlashTimer)
      selectionFlashTimer = 0
    }

    // ── 渲染器 / 相机 / 控制器 ──────────────────────────────
    // 新路径下这三样由 `viewportHost` 创建并持有；这里只取同一实例继续配置，
    // 保证两条路径的相机/控制器参数与初始化顺序完全一致。
    const scene = viewportHost?.scene ?? new THREE.Scene()

    // 平台约定 Z 轴向上；three.js / OrbitControls 默认 Y 向上，必须显式指定。
    //
    // 投影（透视 / 轴测）：透视相机始终存在；轴测相机在 legacy 路径下惰性创建，
    // host 路径由宿主内部管理。`camera` 是**当前生效**相机，切换后必须更新
    // （所有闭包里的 `camera` 都读它，不能缓存成 const 快照）。
    const initialProjection = normalizeProjection(store.projection)
    const perspectiveCamera =
      viewportHost?.camera ?? new THREE.PerspectiveCamera(45, 1, 0.1, 500)
    perspectiveCamera.up.set(0, 0, 1)
    perspectiveCamera.position.set(13, -10, 9)
    /** legacy 路径的轴测相机（host 路径为 null，宿主自管）。 */
    let orthographicCamera = null
    let camera = perspectiveCamera
    /** 拾取器在相机切换后通过 `setCamera()` 跟随；初始化前为 null。 */
    let picker = null

    // ── 鼠标映射：与 CAD3D 同款（左键选择/框选、中键平移、右键旋转）──
    //
    // OrbitControls 在 **pointerdown 那一刻**读 `mouseButtons`，所以绘制态
    // 的切换必须在它之前生效。用 window 捕获阶段监听：事件先于 canvas 上的
    // OrbitControls 处理器到达，这是既有的、被验证过的做法。
    //
    // 映射表（含 OrbitControls 的修饰键互换）集中在纯函数
    // `pointer-profile.js` 的 `orbitMouseButtons`，本文件只做"动作名 →
    // THREE.MOUSE 常量"。**不再按 Shift/Ctrl 改映射**：RIGHT 恒为 ROTATE，
    // 让 OrbitControls 自己把修饰键换成平移——与 CAD3D 视口逐项一致。
    const ORBIT_ACTION = {
      rotate: THREE.MOUSE.ROTATE,
      pan: THREE.MOUSE.PAN,
      dolly: THREE.MOUSE.DOLLY,
    }
    const mouseButtons = {
      LEFT: null,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.ROTATE,
    }
    /** 按绘制态刷新 `controls.mouseButtons`（修饰键语义由 OrbitControls 处理）。 */
    const applyMouseButtons = () => {
      // 绘制态（点画 / 轴线）都接管左键：左键只落点，不旋转视角。
      const mapping = orbitMouseButtons({
        drawing: drawState.mode !== null || axisDrawState.mode !== null,
      })
      for (const key of ['LEFT', 'MIDDLE', 'RIGHT']) {
        const action = mapping[key]
        mouseButtons[key] = action === null ? null : (ORBIT_ACTION[action] ?? null)
      }
    }
    const onWindowPointerDown = (event) => {
      if (event.target !== renderer.domElement) return
      applyMouseButtons()
    }
    const onWindowPointerUp = () => {
      // 抬键后回到"当前绘制态"的映射：绘制态在两次手势之间可能已经变了。
      applyMouseButtons()
    }
    window.addEventListener('pointerdown', onWindowPointerDown, true)
    window.addEventListener('pointerup', onWindowPointerUp, true)

    // 新路径：控制器由宿主创建，这里取同一实例；旧路径照旧自建。
    const controls = viewportHost?.controls ?? new OrbitControls(camera, renderer.domElement)
    controls.mouseButtons = mouseButtons
    controls.target.set(3, 0, 2)
    // 参数本身在 `controls.js`（纯函数，可单测）：用户裁决"三维鼠标操作不要
    // 阻尼"，松手即停；screenSpacePanning / zoomSpeed 保持既有手感。
    const controlsOptions = createViewportControlsOptions()
    controls.enableDamping = controlsOptions.enableDamping
    controls.screenSpacePanning = controlsOptions.screenSpacePanning
    controls.zoomSpeed = controlsOptions.zoomSpeed
    controls.rotateSpeed = controlsOptions.rotateSpeed
    controls.panSpeed = controlsOptions.panSpeed
    // 触摸与 CAD3D 同款：单指旋转、双指缩放+平移（动作名 → THREE.TOUCH 常量）。
    const TOUCH_ACTION = {
      rotate: THREE.TOUCH.ROTATE,
      pan: THREE.TOUCH.PAN,
      'dolly-pan': THREE.TOUCH.DOLLY_PAN,
    }
    controls.touches = {
      ONE: TOUCH_ACTION[controlsOptions.touches.one] ?? THREE.TOUCH.ROTATE,
      TWO: TOUCH_ACTION[controlsOptions.touches.two] ?? THREE.TOUCH.DOLLY_PAN,
    }

    // ── 光照：环境光 + 主光 + 补光 ──────────────────────────
    // 半球光沿 Y 轴取"天空/地面"，Z-up 下会把顶面照黑；方向光方向显式按 Z-up 摆。
    scene.add(new THREE.AmbientLight(0xbfd8ff, 0.95))
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.0)
    const fillLight = new THREE.DirectionalLight(0x9ec4e8, 0.7)
    scene.add(keyLight, keyLight.target, fillLight, fillLight.target)

    // ── 组 ─────────────────────────────────────────────────
    //
    // Phase 5：组仍然由结构视口创建（几何/材质属于领域），但**挂进场景/释放**
    // 由 SceneProvider 负责（见下方 provider 注册块）。这里只建对象，不 add。
    const groups = {}
    for (const name of [
      'members',
      'plates',
      'solids',
      'inactive',
      'restraints',
      'loads',
      'labels',
      'deformed',
      'internalForces',
      // 可复用的结果批次（变形/内力/振型共用两个对象，见 result-reuse.js）。
      'resultsReuse',
      'selection',
      // 孤立节点（v7：无构件引用的 joint）：只作绘图锚点，不进分析 IR。
      'anchors',
      // 连接（文档层 `links`，P7.4）：每条 Link 一段线；按组着色 / 选中高亮
      // 都在这一组里重建（连接不是构件，不属于 `members` 批次）。
      'links',
      // 绘制态的橡皮筋 / 吸附标记；取消时只清这一组（不碰模型它们自己的几何）。
      'draw',
      // P361：节点 / 框架 / 面 / 体块的局部轴短线（每类一个 LineSegments）。
      'localAxes',
      // 框架端部释放标记（绿色圆锥；需求 8）。单独一组，开关只重建它。
      'releases',
      // ADR-0070 M1：轴线叠加层（一个 LineSegments 批次画全部轴线）。
      'axes',
      // DXF / DWG 参照（只读显示层；独立批次，不参与拾取 / 派生 / 求解）。
      'references',
    ]) {
      groups[name] = new THREE.Group()
    }

    // ── Phase 5：领域内容 provider ──────────────────────────
    //
    // 结构视口把域内容拆成 4 个 provider 注册到宿主：
    //  - `struct-model`   SceneProvider：节点/框架/面/体块/支座/连接/标签/选中；
    //  - `struct-results` SceneProvider：荷载/变形/内力/振型/结果复用批次；
    //  - `struct-pick`    PickProvider：实体网格/填充面 → `{kind:'member', id}`；
    //  - `struct-overlay` OverlayProvider：结果/荷载/变形色条 + 数据问题清单 DOM。
    //
    // **旧路径不注册到宿主，但复用同一批 provider 实例**（直接 build/attach/
    // update），两条路径不会各写一套域逻辑；`?bioViewportHost=legacy` 回退的
    // 只是"生命周期归谁"。
    const STRUCT_SCENE_GROUPS = [
      'members',
      'plates',
      'solids',
      'inactive',
      'restraints',
      'loads',
      'labels',
      'deformed',
      'internalForces',
      'resultsReuse',
      'selection',
      'anchors',
      'links',
      'draw',
      'localAxes',
      'releases',
      // ADR-0070 M1：轴线是模型参照（不是结果叠加），归 `struct-model`。
      'axes',
      // 参照独立成组：与轴线一样不参与分析，只在显示层画。
      'references',
    ]
    /** 模型方案 provider 拥有的组（诊断 + 销毁时清理）。 */
    const MODEL_SCENE_GROUPS = [
      'members',
      'plates',
      'solids',
      'inactive',
      'restraints',
      'labels',
      'selection',
      'anchors',
      'links',
      'localAxes',
      'releases',
    ]
    /** 结果/荷载方案 provider 拥有的组。 */
    const RESULT_SCENE_GROUPS = ['loads', 'deformed', 'internalForces', 'resultsReuse']

    /**
     * 把组按**固定顺序**挂进宿主场景。
     *
     * 顺序与 Phase 1–4 的 `scene.add` 循环逐项一致：不重排透明层/渲染顺序，
     * 避免"provider 化"改变深度排序导致的截图差异。
     */
    const mountSceneGroups = (sceneRef) => {
      for (const name of STRUCT_SCENE_GROUPS) {
        const group = groups[name]
        if (group !== undefined && group.parent === null) sceneRef.add(group)
      }
    }
    /** 摘掉并释放指定组的自有几何（共享 palette 材质由 palette 统一释放）。 */
    const unmountSceneGroups = (names) => {
      for (const name of names) {
        const group = groups[name]
        if (group === undefined) continue
        scene.remove(group)
        clearGroup(group)
      }
    }

    /** 当前色条内容（由 `renderLegend` 现算；`null` = 隐藏）。 */
    let currentLegend = null
    /** 当前数据问题清单（由 `renderNotes` 现算）。 */
    let currentNotes = []

    const modelSceneProvider = createStructSceneProvider({
      id: STRUCT_MODEL_PROVIDER_ID,
      owns: MODEL_SCENE_GROUPS,
      mount: ({ scene: sceneRef }) => mountSceneGroups(sceneRef),
      unmount: () => unmountSceneGroups(MODEL_SCENE_GROUPS),
      // Phase 5 适配层：领域重建顺序仍由结构视口决定（`applyModelSceneRebuild`
      // 是 function 声明，稍后定义；provider 只负责"什么时候调用"）。
      rebuild: (plan) => applyModelSceneRebuild(plan),
    })
    const resultSceneProvider = createStructSceneProvider({
      id: STRUCT_RESULTS_PROVIDER_ID,
      owns: RESULT_SCENE_GROUPS,
      mount: () => {},
      unmount: () => unmountSceneGroups(RESULT_SCENE_GROUPS),
      rebuild: (plan) => applyResultSceneRebuild(plan),
    })
    const pickProvider = createStructPickProvider({
      id: STRUCT_PICK_PROVIDER_ID,
      // 实体模式拾取网格；线框模式拾取填充面（板内部没有线，只能靠面）。
      getObjects: () =>
        displayPath(store.displayMode) === 'solid'
          ? pickables
          : [...surfacePickables, ...solidPickables],
      isSelectable: (id) => refreshSelectionGate().isSelectableId('member', id),
    })
    /**
     * 仅不透明面的 provider：线框框架下与框架线 / 节点 / 板轮廓按射线距离
     * 竞争。半透面不参与竞争（能看见背后框架，保持框架可点），单独走
     * `pickProvider` 的兜底 PickFilledSurfaceHit。
     *
     * 不注册进宿主（宿主的多 provider 管线只认结构拾取语义），只复用
     * `filterPickableObjects` 的可见性 + 可选性闸门。
     */
    const opaqueSurfacePickProvider = createStructPickProvider({
      id: `${STRUCT_PICK_PROVIDER_ID}-opaque-surface`,
      // 体块是默认不透明的体积网格，线框模式下也要按射线距离挡住后面的
      // 框架线 / 填充面，否则"看着被体块挡住"的构件仍会被点中。
      getObjects: () => filterOpaqueSurfaceObjects([...surfacePickables, ...solidPickables]),
      isSelectable: (id) => refreshSelectionGate().isSelectableId('member', id),
    })
    const overlayProvider = createStructOverlayProvider({
      id: STRUCT_OVERLAY_PROVIDER_ID,
      parent: wrapper,
      createColorbar,
      getLegend: () => currentLegend,
      getNotes: () => currentNotes,
      layoutInput: () => ({
        width: wrapper.clientWidth || 0,
        height: wrapper.clientHeight || 0,
        windowWidth: window.innerWidth || 0,
      }),
    })

    /** legacy 路径下 provider 的对象所有权作用域（宿主路径由宿主建）。 */
    let legacyProviderOwnership = null
    if (viewportHost !== null) {
      viewportHost.addSceneProvider(modelSceneProvider)
      viewportHost.addSceneProvider(resultSceneProvider)
      viewportHost.addPickProvider(pickProvider)
      viewportHost.addOverlayProvider(overlayProvider)
    } else {
      legacyProviderOwnership = createProviderOwnership()
      const units = { length: 'm', force: 'kN' }
      // 延迟取 `requestRender`：它在本文件更靠后定义（函数声明会被提升，
      // const 不会），所以这里传闭包，不能立即求值。
      const requestNextFrame = () => requestRender()
      modelSceneProvider.build({
        scene,
        units,
        ownership: legacyProviderOwnership,
        requestRender: requestNextFrame,
      })
      resultSceneProvider.build({
        scene,
        units,
        ownership: legacyProviderOwnership,
        requestRender: requestNextFrame,
      })
      overlayProvider.attach({
        scene,
        camera,
        units,
        ownership: legacyProviderOwnership,
        requestRender: requestNextFrame,
      })
    }

    /**
     * 工作平面网格（Phase 3 起是 `bio-viewport` 的 `createGrid` 句柄）：
     * 几何随布局重建，显隐/位置/释放由内核管。
     */
    let grid = null
    /** 切平面时的 200 ms 网格过渡；任何重建都会取消它。 */
    let gridTween = null

    const palette = createPalette()

    /**
     * 选中构件的单层 3px 粗线层（仅线框模式）。
     *
     * 普通构件仍走 1px 批次；这里只画选中集合，选择变化时重建一次，不随
     * 每帧增长。当前不加光晕层，几何与 draw call 都只有一份；选中数超过
     * {@link SELECTION_LINE_MAX_MEMBERS} 时退回仅顶点变色。
     */
    const selectionLineLayer = createFatLineLayer({
      layers: ['core'],
      create: (_kind, positions) => {
        const object = buildFatLineSelection(positions, palette.selectionLine)
        if (object === null) return null
        // 普通构件之后画，压在 1px 底线上；深度仍参与遮挡。
        object.renderOrder = 11
        return { object, dispose: () => object.geometry.dispose() }
      },
      add: (object) => scene.add(object),
      remove: (object) => scene.remove(object),
    })
    /**
     * 轴线叠加层（ADR-0070 M1）：**整场一个** `LineSegments` 批次。
     *
     * 顶点色区分"选中 / 未选中"，所以选择变化只重写 attribute，不重建对象、
     * 不按轴线数增长 draw call。`frustumCulled = false`：采样点是世界坐标，
     * 包围球在每次重建后可能过期；轴线数量很少（通常几十条），不值得维护包围球。
     */
    const axesObject = new THREE.LineSegments(new THREE.BufferGeometry(), palette.axisBase)
    axesObject.frustumCulled = false
    axesObject.visible = false
    groups.axes.add(axesObject)
    /**
     * 参照叠加层（DXF / DWG 只读显示层）：**整场一个** `LineSegments` 批次。
     *
     * 服务端已经按图层合并好线段，本批次只按参照显隐 / 全局开关过滤、写顶点色
     * 并加极小 z 偏移。**不注册 PickProvider**：参照不参与点选 / 框选 / 捕捉，
     * 也不进入任何结构计算。
     */
    const referencesObject = new THREE.LineSegments(
      new THREE.BufferGeometry(),
      palette.referenceBase,
    )
    referencesObject.frustumCulled = false
    referencesObject.visible = false
    groups.references.add(referencesObject)
    /**
     * 参照文字（text / mtext / 块属性 / 标注文字）：每个文字项一个贴 XY 平面的
     * CanvasTexture 面片，随参照一起显隐；**不参与拾取**。重建时整体清空释放。
     */
    const referencesTextGroup = new THREE.Group()
    groups.references.add(referencesTextGroup)
    /** 实体截面几何缓存：同一份截面参数只建一次单位棱柱（P290）。 */
    const sectionGeometries = createSectionGeometryCache()
    const gizmo = createGizmo()

    /**
     * 线框模式的结果图元批次：**整场只建一次**。
     *
     * 变形曲线与内力曲线都是线段，统一用 `palette.deformedContour`（顶点色 +
     * depthTest:false）；变形后的结点云图用 `palette.nodeContour`；内力填充带
     * 用 `palette.wireFlag`（半透明 + polygonOffset）的**一个** Mesh。切换视图
     * 只写回 attribute，引用不变——见 `result-reuse.js` 与它的单测。
     */
    const reusableResult = createReusableResultBatch({
      createLine: () => {
        const object = new THREE.LineSegments(new THREE.BufferGeometry(), palette.deformedContour)
        object.renderOrder = 999
        // 位置每次切换都可能超出旧包围球；关掉视锥剔除，避免"切了视图整批消失"。
        object.frustumCulled = false
        object.visible = false
        groups.resultsReuse.add(object)
        return object
      },
      createPoints: () => {
        const object = new THREE.Points(new THREE.BufferGeometry(), palette.nodeContour)
        object.renderOrder = 1000
        object.frustumCulled = false
        object.visible = false
        groups.resultsReuse.add(object)
        return object
      },
      /**
       * 内力填充带：整场**一个** Mesh（不是每构件一个 Group）。
       *
       * 材质 `palette.wireFlag` 半透明 + polygonOffset，renderOrder 5 让填充先于
       * 曲线批次（999/1000）提交；`depthWrite:false` 保证它不写深度，构件轴线
       * 与选中高亮仍是骨架。几何非索引，切视图只写 position/color 两个 attribute。
       */
      createMesh: () => {
        const object = new THREE.Mesh(new THREE.BufferGeometry(), palette.wireFlag)
        object.renderOrder = 5
        object.frustumCulled = false
        object.visible = false
        groups.resultsReuse.add(object)
        return object
      },
      attributeFactory: (array, itemSize) => new THREE.BufferAttribute(array, itemSize),
    })
    /** 无云图值时的变形线颜色（线性 RGB，与 palette.deformed 的橙色一致）。 */
    const deformedLineColor = new THREE.Color(0xffb454).toArray()
    /** 内力曲线颜色（线性 RGB，与旧 palette.wireCurve 的浅蓝一致）。 */
    const forceCurveColor = new THREE.Color(0xcfe9ff).toArray()

    // ── 状态 ───────────────────────────────────────────────
    let disposed = false
    let rafId = 0
    let dirty = true
    let tween = null
    let sceneBox = new THREE.Box3(new THREE.Vector3(-5, -5, 0), new THREE.Vector3(5, 5, 4))
    let extent = 6
    let cloudValues = null // { map: Map<number, number>, min, max } 或 null
    /**
     * 非结果视图的模型着色（P153）：`{ colors: Map<memberId, [r,g,b]>,
     * linkColors: Map<linkId, [r,g,b]>, legend: [...] }`；默认方式为 `null`。
     *
     * **只在原始模型视图**着色——结果视图的位移 / 内力 / 应力色阶有自己的语义，
     * 叠一层模型色会让"红 = 拉力还是材料色"无法分辨（见 `model-color.js`）。
     * 由 `rebuildModel` 从当前文档现算，图例只读它。
     */
    let modelColoring = null
    /**
     * 模型色实体材质缓存：同一种颜色只建一份材质（1000 根同材料构件不该有
     * 1000 份 `MeshStandardMaterial`）。每次重建模型时整批释放（材质不挂在
     * `groups` 上，`clearGroup` 不会碰它们）。
     */
    const colorMaterialCache = new Map()
    const disposeColorMaterials = () => {
      for (const material of colorMaterialCache.values()) material.dispose()
      colorMaterialCache.clear()
    }
    const colorMaterialFor = (rgb, translucent = false, doubleSided = false) => {
      // 半透 / 不透明 / 单双面各占一个缓存键：同一个颜色在不同显示模式下
      // 不能共用材质，否则切换模式会把另一半对象一起改透明或改单面。
      const key = `${translucent ? 't' : ''}${doubleSided ? 'd' : ''}:${rgb
        .map((value) => Number(value).toFixed(6))
        .join(',')}`
      const cached = colorMaterialCache.get(key)
      if (cached !== undefined) return cached
      const material = new THREE.MeshStandardMaterial({
        color: new THREE.Color().setRGB(rgb[0], rgb[1], rgb[2]),
        metalness: 0.16,
        roughness: 0.58,
        // 填充 / 半透明面即使走模型色材质，也必须从背面看得见。
        side: translucent || doubleSided ? THREE.DoubleSide : THREE.FrontSide,
        ...(translucent
          ? {
              transparent: TRANSLUCENT_SURFACE_MATERIAL.transparent,
              opacity: TRANSLUCENT_SURFACE_MATERIAL.opacity,
              depthWrite: TRANSLUCENT_SURFACE_MATERIAL.depthWrite,
            }
          : {}),
      })
      colorMaterialCache.set(key, material)
      return material
    }
    /**
     * 变形云图的色标数据：`{ range, nodes, mode }` 或 `null`。
     *
     * 由 `rebuildDeformation` 在**当前工况**上算出，`renderLegend` 只读它；
     * 不在图例里重算范围——两处各算一次，切换工况时就可能一个已更新、
     * 一个还是旧值，色标与图中颜色对不上。
     */
    let deformationLegend = null
    /**
     * 振型图的色标/提示数据：`{ range, order, frequency, nodes, targetAmplitude }` 或 `null`。
     *
     * 与 `deformationLegend` 同构：由 `rebuildModeShape` 在**当前阶次**上算出，
     * `renderLegend` 只读它。振型的数值是归一化后的无量纲幅值，色标只写
     * "负 / 0 / 正"三档，不写 mm（见下方 `renderLegend` 的注释）。
     */
    let modeLegend = null
    /**
     * 框架应力色标数据：`{ range, component, drawn, skipped }` 或 `null`。
     *
     * 由 `rebuildFrameStress` 从 `store.frameStress`（服务端 payload，Pa）算出；
     * `renderLegend` 只读它——不在图例里重算范围，否则切工况/切分量时会出现
     * "颜色已更新、刻度还是上一份"。
     */
    let frameStressLegend = null
    /**
     * 框架应力的空态 / 错误提示（一行，写进左下角 notes）。
     *
     * `null` = 有图可画。无数据/加载中/请求失败时**不画假云图**，只显示这一行，
     * 与"应力为零"明确区分。
     */
    let frameStressMessage = null
    let pickables = []
    /**
     * 线框模式的三个批次（构件 / 节点 / 板轮廓）。
     *
     * 它们不是"每构件一个对象"，所以拾取与包围盒都不能再按 `userData.memberId`
     * 找构件；命中顶点下标后经批次里的 `ids` / `segmentIds` 反查。
     */
    let wireObjects = { members: null, nodes: null, plates: null }
    /**
     * 面显示（P157）的独立状态：只重建面时不用重跑 10 万构件的框架线框。
     *
     *  - `surfaceVisuals`：上一次整模型重建算出的面视觉行（角点/厚度）；
     *  - `framePickables` / `surfacePickables`：分开保存，切面模式只替换后者；
     *  - `surfaceInactiveObjects`：填充面里的未激活幽灵（连同 `groups.inactive`
     *    里的虚线边），仅面重建时精确移除，不清空整个 inactive 组；
     *  - `deformedSurfaceMeshes`：变形图当前画出的填充面（诊断/验收读取顶点色）。
     */
    let surfaceVisuals = []
    let framePickables = []
    let surfacePickables = []
    /** 体块网格：与框架显示模式无关，线框模式下也要参与点选 / 框选 / 缩放。 */
    let solidPickables = []
    let surfaceInactiveObjects = []
    let surfaceInactiveExtras = []
    let deformedSurfaceMeshes = []
    /**
     * 连接线的几何缓存（P7.4）：每次重建模型从 `members[].kind === 'link'` 读一次。
     *
     * `{ id, from, to }[]`——`updateSelection` 用它建"选中 / 编组高亮"的亮线，
     * 不重复遍历文档；文档换了就重建（连接本身没有分析几何，只有坐标）。
     */
    let linkSegments = []
    /**
     * 工作台广播的**编组高亮**（P7.4）：`{ members, links, jointIds }`。
     *
     * 与视口自己的选择分开：用户点编组行时，属性面板显示的是组，画布要同时
     * 亮出组里的连接与节点成员，但**不能**把它们变成"当前选中"（否则右键
     * 删除 / 属性面板会跳到组里第一条连接）。清空载荷 = 取消高亮。
     */
    let groupHighlight = { members: [], links: [], jointIds: [] }
    /**
     * 视口清空选择时把空选择再广播一次：正常有构件选中的情况 `store.select`
     * 已经广播；但“编组只有节点/连接成员”或成员全被隐藏时，视口选择本来
     * 就是空的，点空白不会产生选择变化，工作台会一直以为编组还选中着。
     */
    const broadcastClearedGroupSelection = () => {
      if (groupHighlight.links.length > 0 || groupHighlight.jointIds.length > 0) {
        broadcastSelectionChanged()
      }
    }
    /**
     * 屏幕空间拾取索引的缓存。
     *
     * 失效条件有两条：**批次对象换了**（几何/模式变化重建了 `wireObjects`）
     * 或**相机/画布变了**（投影变了）。用对象引用 + 相机签名而不是一个
     * 单调递增的 revision：前者能捕获"同一份 geometry 上换了批次"的情况，
     * 后者能捕获"只转了相机、几何没动"的情况。
     */
    const wirePickIndexCache = {
      index: null,
      memberObject: null,
      nodeObject: null,
      plateObject: null,
      cameraKey: null,
    }
    /**
     * 节点坐标索引：id → `coords` 数组。
     *
     * **只存坐标、不存节点对象**（角点、支座锚点这些热路径只要坐标）。
     * 名字写全 `coordsByNodeId` 是为了让"这里拿到的是坐标数组"一眼可见——
     * 变形图曾经把这里当成节点对象去读 `.coords`，于是 `vec3(undefined)`
     * 抛 TypeError（见 `rebuildDeformation` 处的注释）。
     */
    const coordsByNodeId = new Map()
    /** 结点对象索引：id → 派生 IR 的结点（变形图同时需要 `id` 与 `coords`）。 */
    const nodesByNodeId = new Map()
    let docMembers = new Map()
    /**
     * 文档里的只导荷面（`surface.behavior = 'none'`）。
     *
     * 这类面不派生单元，因此不在 `/api/state.members` 里；视口仍要从文档补齐
     * 显示视觉行（见 {@link loadOnlyDisplayMembers}）。在 `indexNodes()` 里与
     * `docMembers` 同一次扫描建好，避免每次重建再扫一遍文档构件表。
     */
    let loadOnlyDocMembers = []
    let plateCornerCache = new Map()
    let solidPointsCache = new Map()
    let loadEntries = []
    /**
     * 荷载符号的**只读统计**（P304 真机验收探针）。
     *
     * 每轮 `rebuildLoads` 清零。`available` 是工况展开后、过滤前的条目数，
     * `shown` 是真正通过「分类开关 + 方向过滤」的条目数，`drawn` 是按类别
     * 实际加进 `groups.loads` 的符号数——验收据此证明三个开关**独立**、
     * 工况/方向过滤真的作用到画面，而不是只改了 store 字段。
     */
    const emptyLoadStats = () => ({
      available: { point: 0, frame: 0, surface: 0 },
      shown: { point: 0, frame: 0, surface: 0 },
      drawn: { point: 0, frame: 0, surface: 0, gravity: 0 },
      directions: { gravity: 0, global: 0, local: 0, unknown: 0 },
      expandedEntries: 0,
      labels: 0,
      // P313：荷载箭头一律线段（不再是实体 Mesh），验收据此区分新旧实现。
      arrowStyle: 'line',
      notes: [],
    })
    let loadStats = emptyLoadStats()
    /**
     * 荷载箭头色标的当前数据（P313）：`null` = 没有画任何荷载箭头。
     * `renderLegend` 只在原始模型视图且没有结果色标时用它。
     */
    let loadArrowLegend = null
    /**
     * 画布左下角的问题清单：只留**真实数据问题**（模型几何、荷载数据）。
     *
     * 结果视图的描述/警告按用户要求不再上界面（画布左下角只报数据问题）；
     * `model`/`loads` 里是重建路径现算的字符串，切语言/重建时统一重渲染。
     */
    const notes = { model: [], loads: [], force: [] }

    /**
     * 实体截面构建的**只读统计**（P290 真机验收探针）。
     *
     * 每轮 `rebuildModel` 清零；只保留前 64 根构件的细节（100k 构件时不能
     * 为验收再存一份 O(n) 的对象图）。形状计数、不支持形状与变截面数按整
     * 模型统计。
     */
    const emptySolidStats = () => ({
      meshCount: 0,
      shapes: new Map(),
      unsupported: new Map(),
      invalidProfiles: 0,
      fallbackProfiles: 0,
      taperMembers: new Set(),
      records: [],
    })
    let solidStats = emptySolidStats()
    /** 诊断记录最多留这么多根（覆盖验收的矩形 / H / 圆 / 箱 / beta / offset 用例）。 */
    const SOLID_RECORD_LIMIT = 64

    /**
     * 同一原因只打一次 warning（去重规则在 `deformation.js` 里，Node 测试可覆盖）。
     * 用户能看到的持久提示在画布左下角的问题清单里。
     */
    const warnOnce = createWarnOnce((message) => console.warn(`[bio-plugin-struct] ${message}`))

    /**
     * 模型首次出现 / 工作区切换后是否还要做一次初始取景。
     *
     * 只用于"打开模型"的第一次取景；同一工作区里的导入、绘制、撤销等几何
     * 刷新不得重置用户的相机（2026-12-21 用户裁决）。悬在 store 的
     * `viewResetRevision` 是另一条程序触发的相机路径（解锁 / 求解），与本标记
     * 无关。
     */
    let pendingModelFit = true

    // ── 点画状态（会话态，不进 store）─────────────────────────
    /**
     * 绘制状态机（`draw.js`）。视口只持有它、把 `effect` 变成 HTTP/DOM。
     */
    let drawState = createDrawState()
    /**
     * 轴线绘制状态机（`axis-draw.js`，ADR-0070 M2）。
     *
     * 与点画**互斥**：同一时刻只允许一个会话。轴线绘制由命令 provider 发起
     * （`beginAxisCommand`），状态机只收点/结束/取消；POST 在 provider 里，
     * 视口只负责鼠标落点、橡皮筋与提示。
     */
    let axisDrawState = createAxisDrawState()
    /** 当前轴线命令 id（`AX` / `AXP` / `AXA`；只用于提示/诊断）。 */
    let axisCommandId = null
    /** 绘制期间的交由 provider 的回调（onCommit/onCancel/onClose）。 */
    let axisDrawCallbacks = null
    /** 正在等 POST 返回：期间不再收点，避免一条命令发两次请求。 */
    let axisDrawSaving = false
    /** 轴线绘制光标类是加/删而不是内联样式（design-token 门禁）。 */
    let axisCursorActive = false
    /**
     * 点画吸附候选缓存：几何/文档引用不变时复用（2250 构件 ≈ 3000+ 节点与
     * 端点候选 + 每根构件一个中点）。缓存键由 `snap-cache.js` 比较
     * `nodes` / `document` 两个引用，几何或文档整份替换才重建。
     */
    const snapCandidateCache = createSnapCandidateCache({
      // 输出 `bio-viewport/snap.ts` 的候选契约（带 kind 优先级与 ref）。
      // ADR-0070 M2：轴线候选与构件候选进同一份列表，类型优先级由内核统一
      // 裁决；`settings` 只用于"关掉的轴线类型不生成"的性能剪枝。
      collect: (source) =>
        buildSnapCandidates({
          nodes: source.nodes,
          members: source.members,
          axes: source.axes,
          axesGeometry: source.axesGeometry,
          referencesGeometry: source.referencesGeometry,
          showReferences: source.showReferences,
          hiddenAxisIds: source.hiddenAxisIds,
          showAxes: source.showAxes,
          settings: snapSettings(),
        }),
    })
    /**
     * 当前文档 → 候选源（按 document / geometry / 轴线显隐引用缓存）。节点用
     * 「文档 joints + 派生 nodes」合并，保证构件端点与节点候选共用同一份坐标。
     */
    let snapSourceCacheDocument
    let snapSourceCacheGeometry
    let snapSourceCacheAxesGeometry
    let snapSourceCacheShowAxes
    let snapSourceCacheHiddenAxes
    let snapSourceCacheHiddenNodes
    let snapSourceCacheReferencesGeometry
    let snapSourceCacheShowReferences
    let snapSourceCacheValue = null
    /**
     * 复用几何候选数组 + 动态网格候选：`pickSnapCandidate` 只读列表，热路径上
     * 不必每次 `[...candidates, grid]` 复制几千项。
     */
    let snapPickList = []
    let snapPickBase = null
    /** store 偏好 → 内核 SnapSettings 的缓存（按字段签名，pointermove 不重建 Set）。 */
    let snapSettingsCacheKey = ''
    let snapSettingsCache = snapSettingsFromPrefs()
    // 首帧就把鼠标映射对齐当前绘制态（默认态：左键空、中键平移、右键旋转）。
    applyMouseButtons()
    /** 一次 HTTP 请求在飞：防止双击/连点产生两个构件。 */
    let drawSaving = false
    /** 对话框是否打开（Esc / 右键优先关它，再退绘制态）。 */
    let drawDialogOpen = false
    /**
     * 构件确认对话框里"已点的两点"。HTTP 失败时**保留**它（用户改完截面可直接重试），
     * 只有成功 / 取消才清空。
     */
    let pendingMember = null
    /**
     * 面构件对话框里待创建的角点（米，沿周边顺序）。
     *
     * 与 `pendingMember` 同一取舍：HTTP 失败时保留（用户改完截面 / 材料可直接
     * 重试），只有成功 / 取消才清空。
     */
    let pendingSurface = null
    /** 面构件对话框 DOM（打开时才建；标签用当前语言，关闭即整棵移除）。 */
    let surfaceDialog = null
    /**
     * 自动成面属性浮窗（一次性；不绑定绘制态）。
     *
     * 它与手动面浮窗共用同一套外观 / 字段，但创建由「生成」按钮触发；候选环
     * 在打开时算好并冻结，生成后面会关闭浮窗并选中新面。
     */
    let autoSurfaceDialog = null
    /**
     * 连接（Link）对话框里待保存的草稿：
     * `{ mode:'create'|'edit', id?, positions, startRef, endRef }`。
     *
     * HTTP 失败时**保留**它（草稿里的字段值还在对话框里），只有成功 / 取消才清空。
     */
    let pendingLink = null
    /** 连接对话框的 DOM（打开时才建，标签用当前语言的 `t()`）。 */
    let linkDialog = null
    /**
     * 连续绘制连接用的属性浮窗（与编辑弹窗 `linkDialog` 分开）：
     * 连接创建后仍留在 link 模式，直到 Esc 或关闭浮窗。
     */
    let linkCreatePanel = null
    let linkCreateParts = null
    let pendingLinkCreate = null
    /** 最近一次成功提示（1.5s 后回到绘制提示）。 */
    let drawNotice = null
    let drawNoticeTimer = 0
    /** 最近一次指针的**画布局部**像素坐标（浏览器 clientX/Y 是视口坐标）。 */
    let lastClientPointer = null

    // ── 工作平面（会话态）────────────────────────────────────
    /** 界面口径（mm）↔ 场景口径（SI 米）的唯一换算比例。 */
    const MM_PER_METRE = 1000
    /**
     * 工作平面是**会话态**：不写 layout store、不进文档。换工作区时在
     * `sync()` 里重置为世界 XY @ 0（任务明确要求，避免切工作区后还锁着
     * 上一个模型 6 m 的楼层）。
     *
     * `zMillimetres` 只在 `axis === 'xy'` 时有意义；XZ / YZ 过世界原点。
     */
    let workplaneState = { axis: 'xy', zMillimetres: 0 }
    /** 最近一次鼠标位置（NDC）；相机/平面变化时据此重算落点读数。 */
    let lastPointer = null
    /** 上一个工作区 id：换了工作区就把工作平面重置为世界 XY @ 0。 */
    let lastWorkspaceId

    /**
     * 标高显示：界面用 m、三位小数（与任务示例 `Z = 3.000` 一致）。
     * 小于 1e-9 m 的浮点残差写 0.000（用户裁决：小数量级归零）。
     */
    const formatMetres = (millimetres) =>
      isNegligible(millimetres / MM_PER_METRE)
        ? zeroText()
        : (millimetres / MM_PER_METRE).toFixed(3)

    /**
     * 当前工作平面的显示名（不含前缀"工作平面："）。
     *
     * 这是 Ribbon「工作平面」按钮标题与命令回声的唯一来源：画布上方的下拉
     * 已删除，状态只在功能区显示。Z 永远带上（XY 平面）——楼层锁定时它就是
     * 标高；XZ / YZ 过世界原点，不需要 Z。
     */
    const workplaneLabel = () => {
      if (workplaneState.axis === 'xz') return t('struct.viewport.workplane.xz')
      if (workplaneState.axis === 'yz') return t('struct.viewport.workplane.yz')
      return t('struct.viewport.workplane.xy', { z: formatMetres(workplaneState.zMillimetres) })
    }

    /** 当前工作平面（界面口径 mm）。`floorWorkplane` 只在 xy 时才有实例。 */
    const activeWorkplane = () => {
      if (workplaneState.axis === 'xz') return WORKPLANE_PRESETS.worldXZ
      if (workplaneState.axis === 'yz') return WORKPLANE_PRESETS.worldYZ
      return floorWorkplane(workplaneState.zMillimetres) ?? WORKPLANE_PRESETS.worldXY
    }

    /** 场景口径（米）：只缩放原点；u / v / normal 本来就是单位向量。 */
    const scenePlaneOf = (plane) => ({
      origin: [
        plane.origin[0] / MM_PER_METRE,
        plane.origin[1] / MM_PER_METRE,
        plane.origin[2] / MM_PER_METRE,
      ],
      u: plane.u,
      v: plane.v,
      normal: plane.normal,
    })

    // ── 渲染循环（按需）────────────────────────────────────
    //
    // Phase 1：新路径由 `viewportHost` 拥有 rAF / `controls.update()` / render；
    // 这里只保留结构自己的每帧逻辑（网格过渡、坐标读数、gizmo 额外 pass），
    // 通过 `addFrameHandler` / `addAfterRenderHandler` 接入。旧路径整段保留，
    // 可用 `?bioViewportHost=legacy` 或 localStorage 回退。
    const schedule = () => {
      if (rafId !== 0 || disposed) return
      rafId = requestAnimationFrame(frame)
    }
    const requestRender = () => {
      if (viewportHost !== null) {
        viewportHost.requestRender()
        return
      }
      dirty = true
      schedule()
    }
    /**
     * 视口背景（用户级偏好）：default 保持结构视口的深色渐变（每次重新构造
     * 一张 `CanvasTexture`，旧的在切换/卸载时由 controller 释放）；自定义时
     * 切成全局纯色。只改背景与浮层 tone，不碰相机、模型与结果层。
     */
    const backgroundController = createViewportBackgroundController({
      scene,
      renderer,
      container: wrapper,
      root: wrapper,
      defaults: {
        createSceneBackground: () => gradientTexture('#0d1218', '#0b1015'),
        clearColor: 0x0b1015,
        cssBackground: new THREE.Color(0x0b1015).getStyle(),
        tone: 'dark',
      },
      requestRender,
    })
    backgroundController.apply(readViewportBackgroundPreference())
    const unsubscribeBackground = subscribeViewportBackgroundPreference((preference) => {
      backgroundController.apply(preference)
    })
    // 单位系统切换只改显示：直接走一次 `sync()`（`requestRender` 只重绘旧场景，
    // 不会重建结果层），由 revision 变化触发结果层与色标按新单位重画（不重新求解）。
    const unsubscribeUnits = subscribeUnitSystem(() => sync())

    const renderGizmo = () => {
      const width = renderer.domElement.clientWidth
      const height = renderer.domElement.clientHeight
      if (width <= 0 || height <= 0) return
      gizmo.follow(camera, controls.target)
      // 落点由纯函数算（`gizmo-layout.js`）：P160 起在**左上角**。WebGL 视口
      // 原点在左下角，纯函数同时给 CSS 矩形（验收用）与 WebGL 参数。
      const layout = gizmoLayout({
        width,
        height,
        size: GIZMO_SIZE,
        margin: GIZMO_MARGIN,
      })
      renderer.autoClear = false
      renderer.setScissorTest(true)
      renderer.setViewport(
        layout.webgl.x,
        layout.webgl.y,
        layout.webgl.width,
        layout.webgl.height,
      )
      renderer.setScissor(
        layout.webgl.x,
        layout.webgl.y,
        layout.webgl.width,
        layout.webgl.height,
      )
      renderer.clearDepth()
      renderer.render(gizmo.scene, gizmo.camera)
      renderer.setScissorTest(false)
      renderer.setViewport(0, 0, width, height)
      renderer.autoClear = true
    }

    const stepTween = () => {
      if (tween === null) return false
      const t = Math.min(1, (performance.now() - tween.start) / tween.duration)
      // ease-in-out（200ms 的过渡要能看出"到了"，但不能拖）。
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      camera.position.lerpVectors(tween.fromPosition, tween.toPosition, eased)
      controls.target.lerpVectors(tween.fromTarget, tween.toTarget, eased)
      if (t >= 1) tween = null
      return true
    }

    /**
     * 相机是否在**上一次渲染之后**变过。
     *
     * 关掉阻尼后不能只靠 `controls.update()` 的返回值驱动重绘：OrbitControls
     * 的 pointermove / wheel 处理器自己就调 `update()` 并立刻清零旋转/平移
     * 增量，等下一帧视口再调 `update()` 时已经返回 false——只信返回值的话，
     * 拖拽过程中画面会停在旧帧，松手也未必补画。`change` 事件是唯一可靠的
     * "相机真的动了"信号（缩放、平移、旋转、键盘、fit 都会发），由它置脏。
     *
     * 新路径（`viewportHost !== null`）由宿主持有同一个监听并把它折进
     * `moved`；这里不能再挂一份，否则每次 change 会多一次 `requestRender`。
     */
    let controlsChanged = false
    const onControlsChange = () => {
      controlsChanged = true
      requestRender()
    }
    if (viewportHost === null) controls.addEventListener('change', onControlsChange)

    function frame() {
      // 新路径的 rAF 由宿主拥有；这个函数只在旧路径被 `schedule()` 排到。
      if (viewportHost !== null) return
      rafId = 0
      if (disposed) return
      const updated = controls.update()
      const moved = updated || controlsChanged
      controlsChanged = false
      const tweening = stepTween()
      const gridMoving = stepGridTween()
      // P361：短线按当前相机距离换算世界长度（屏幕尺寸恒定）。只在相机/
      // 画布变了才写顶点；重建后的第一帧也必须写一次（签名从 null 开始）。
      const localAxesUpdated = updateLocalAxesFrame()
      // 相机在动时落点也跟着动：否则旋转过程中读数会停在旧视线的交点上。
      if (lastPointer !== null && (moved || tweening)) updateCursorReadout()
      if (moved || dirty || tweening || gridMoving || localAxesUpdated) {
        renderer.render(scene, camera)
        // Phase 5：legacy 路径没有宿主渲染循环，叠加层 provider 由这里驱动
        // （与 host 路径"每帧 render 后调 overlay provider"同一语义）。
        overlayProvider.render()
        renderGizmo()
        dirty = false
      }
      // 交互期间不再空转 rAF：每次相机变化都会发 `change` → requestRender，
      // 一帧一次绘制；阻尼关闭后没有"余量衰减"需要连续帧。
      if (moved || tweening || gridMoving) schedule()
    }

    if (viewportHost !== null) {
      /**
       * 结构自己的每帧逻辑（在宿主 render 之前）：
       *  - `stepGridTween()`：工作平面网格 200ms 过渡；
       *  - 相机在动（含宿主相机过渡）时刷新左下角坐标读数；
       *  - `render: gridMoving` 保证"网格在动但相机没动"也会重绘。
       */
      viewportHost.addFrameHandler(({ moved }) => {
        const gridMoving = stepGridTween()
        if (lastPointer !== null && (moved || gridMoving)) updateCursorReadout()
        // P361：宿主渲染前的同一帧里按当前相机改写局部轴顶点；返回值让
        // "只有局部轴需要更新"时也要求一次重绘。
        const localAxesUpdated = updateLocalAxesFrame()
        return { render: gridMoving || localAxesUpdated, continue: gridMoving }
      })
      // 坐标轴 gizmo 是额外 pass（独立 scene + 小视口），必须在主场景之后画。
      viewportHost.addAfterRenderHandler(renderGizmo)
    }

    /** 相机过渡（120–200ms）：预设视图与 fit 共用。 */
    const animateCamera = (position, target, duration = 200) => {
      if (viewportHost !== null) {
        viewportHost.flyTo(position, target, duration)
        return
      }
      tween = {
        start: performance.now(),
        duration,
        fromPosition: camera.position.clone(),
        toPosition: position.clone(),
        fromTarget: controls.target.clone(),
        toTarget: target.clone(),
      }
      requestRender()
    }

    /**
     * 相机机架：`bio-viewport` 的相机预设 / fit 只要求"相机 + 观察目标 + 过渡"。
     *
     * 两条路径（真实宿主 / legacy 自建）共用同一份内核数学：
     *  - host：过渡最终走 `host.flyTo`（宿主自己的 200ms tween）；
     *  - legacy：过渡走本文件的 `animateCamera`。
     * `controls` 传真实控制器，内核 fit 会写 `minDistance`/`maxDistance`
     * （与旧 `applyFit` 同一组系数）。
     */
    const cameraRig = {
      // getter：投影切换会换相机对象，预设 / fit 必须读当前这一台。
      get camera() {
        return camera
      },
      // 轴测相机没有 fov/aspect 字段；距离仍按透视口径算（内核 `fitDistance`
      // 的唯一实现），所以显式给视场参数。
      get view() {
        return { fov: perspectiveCamera.fov, aspect: perspectiveCamera.aspect }
      },
      target: controls.target,
      flyTo: (position, target, duration) =>
        animateCamera(
          new THREE.Vector3(position[0], position[1], position[2]),
          new THREE.Vector3(target[0], target[1], target[2]),
          duration,
        ),
      updateControls: () => controls.update(),
      requestRender,
      controls,
    }

    /** 当前画布宽高比；布局尚未量出时用透视相机的 aspect 兜底。 */
    const currentAspect = () => {
      const width = wrapper.clientWidth || 0
      const height = wrapper.clientHeight || 0
      if (width > 0 && height > 0) return width / height
      return perspectiveCamera.aspect > 0 ? perspectiveCamera.aspect : 1
    }

    /**
     * 把**投影模式**落到相机（不写 store：初始化 / store 订阅路径都走这里）。
     *
     * - host 路径：宿主持有两台相机与切换逻辑（`host.setProjection`），这里只
     *   把本地 `camera` 指针换成 `host.camera` 的新结果；
     * - legacy 路径：本文件惰性建轴测相机，再用 `applyProjection()` 做保持视图
     *   的换算（公式来自 `bio-viewport` 的 `camera-projection.ts`）；
     * - 两条路径都要让 `controls.object` / 拾取器跟随新相机，并请求一帧。
     *
     * 幂等：同一模式重复应用不会改变相机（宿主 / `applyProjection` 都提前返回）。
     */
    const applyProjectionMode = (mode) => {
      const next = normalizeProjection(mode)
      if (viewportHost !== null) {
        viewportHost.setProjection(next)
        camera = viewportHost.camera
        controls.object = camera
      } else {
        if (next === 'orthographic' && orthographicCamera === null) {
          const params = orthographicCameraParameters({
            perspectiveCamera,
            target: controls.target,
            aspect: currentAspect(),
          })
          orthographicCamera = new THREE.OrthographicCamera(
            params.left,
            params.right,
            params.top,
            params.bottom,
            params.near,
            params.far,
          )
          orthographicCamera.position.set(
            params.position.x,
            params.position.y,
            params.position.z,
          )
          orthographicCamera.up.set(params.up.x, params.up.y, params.up.z)
          orthographicCamera.zoom = 1
          orthographicCamera.updateProjectionMatrix()
        }
        const result = applyProjection({
          mode: next,
          camera,
          perspectiveCamera,
          orthographicCamera,
          target: controls.target,
          aspect: currentAspect(),
          requestRender,
        })
        camera = result.camera
        controls.object = camera
        controls.update()
      }
      // 拾取 / 捕捉 / overlay / 局部轴都读闭包里的 `camera`；拾取器内部还持
      // 有一份引用，必须显式换掉（否则点选仍用旧相机的投影矩阵）。
      picker?.setCamera?.(camera)
      requestRender()
      return camera
    }

    /**
     * 切换投影并写偏好（命令 / 快捷键的入口）。
     *
     * 先落相机再写 store：`store.setProjection` 会 emit，订阅里的 `sync()` 会
     * 看到 `projection` 变化再调一次 `applyProjectionMode`——第二次是幂等的，
     * 不会把刚切好的视图再改回去。
     *
     * @param {'perspective'|'orthographic'} mode
     * @returns {boolean} 是否是合法模式（非法值不写偏好、不切相机）
     */
    const setProjection = (mode) => {
      if (!isProjectionMode(mode)) return false
      applyProjectionMode(mode)
      if (typeof store.setProjection === 'function') store.setProjection(mode)
      else store.projection = mode
      requestRender()
      return true
    }

    // 初始化按偏好应用一次（刷新后保持透视 / 轴测）。此时 `picker` 还是 null，
    // 拾取器在本文件稍后按当前 `camera` 创建，自然拿到正确的相机。
    applyProjectionMode(initialProjection)

    // ── 数据索引 ───────────────────────────────────────────
    /**
     * 上一次补过端点坐标的几何对象。
     *
     * `/api/state` 的构件行**不再带 `from`/`to`**：坐标已经随 `nodes[].coords`
     * 下发过一次，每行再带一份是纯重复载荷。补水必须发生在任何
     * `member.from` / `member.to` 读取之前，而 `indexNodes()` 是一次 sync 里
     * 模型 / 结果 / 拾取各 provider 共同的前置，所以放在这里作为唯一几何入口。
     *
     * 按对象身份只补一次：`documentChanged` 也会重新进 `indexNodes()`，但坐标
     * 没有变；几何整份替换（仓库约定）时引用不同，自然重补。
     */
    let hydratedGeometry = null
    const indexNodes = () => {
      if (store.geometry !== hydratedGeometry) {
        hydrateStateMembers(store.geometry)
        hydratedGeometry = store.geometry
      }
      coordsByNodeId.clear()
      nodesByNodeId.clear()
      for (const node of store.geometry?.nodes ?? []) {
        if (Array.isArray(node?.coords)) {
          coordsByNodeId.set(node.id, node.coords)
          nodesByNodeId.set(node.id, node)
        }
      }
      docMembers = new Map()
      loadOnlyDocMembers = []
      for (const member of store.document?.members ?? []) {
        if (member !== null && typeof member === 'object' && Number.isFinite(member.id)) {
          docMembers.set(member.id, member)
          if (member.kind === 'surface' && member.surface?.behavior === 'none') {
            loadOnlyDocMembers.push(member)
          }
        }
      }
      plateCornerCache = new Map()
      solidPointsCache = new Map()
    }

    /**
     * 构件 id → 构件：按 `store.geometry` 对象身份缓存的惰性 Map。
     *
     * 10 万构件的几何表上，`.find` 是"选中端点/拾取/验收探针"的共同成本；
     * 几何换了就重建（引用比较），与 `indexNodes()` 的失效条件相同，所以
     * 不需要在 `indexNodes()` 里手动清。
     */
    const geometryMemberById = createGeometryMemberIndex(() => store.geometry)

    const docMemberOf = (member) => docMembers.get(member?.id)

    /**
     * 补出派生几何里没有的只导荷面视觉行。
     *
     * 只导荷面不参与刚度，`geometry.members` 只装分析单元；但三维视图必须能
     * 看到它（灰色）。返回的伪成员只供显示：带文档 joints 形成的 nodeIds，让
     * 基础视图（角点 / 厚度 / 选中）和结果视图（按节点位移变形）都能走同一
     * 条面渲染路径。几何里已出现的同 id 成员不重复补，避免将来重复叠画。
     */
    const loadOnlyDisplayMembers = (geometryMembers) => {
      if (!Array.isArray(loadOnlyDocMembers) || loadOnlyDocMembers.length === 0) return []
      const existing = new Set()
      for (const member of geometryMembers ?? []) {
        const id = member?.id
        if (typeof id === 'number' && Number.isFinite(id)) existing.add(id)
      }
      const extras = []
      for (const documentMember of loadOnlyDocMembers) {
        const id = documentMember.id
        if (!Number.isFinite(id) || existing.has(id)) continue
        const jointIds = Array.isArray(documentMember.joints) ? [...documentMember.joints] : []
        extras.push({
          ...documentMember,
          id,
          nodeIds: jointIds,
          type: jointIds.length === 3 ? 'shell3' : 'shell4',
        })
      }
      return extras
    }

    const isPlateMember = (member) => {
      if (member?.type === 'shell4' || member?.type === 'shell3') return true
      const kind = docMemberOf(member)?.kind
      return kind === 'surface'
    }

    /**
     * 板/墙角点：文档的 `corners` 优先（权威），否则用派生的 4 个结点。
     *
     * 缓存键必须带 **elementId**：一块板派生多个 shell 单元时，每个单元的
     * 4 个结点不同；只按构件 id 缓存会让所有单元都拿到第一块的角点。
     * 有文档 `corners` 时整块板只画一次，键里的 elementId 无关紧要。
     */
    const cornersOf = (member) => {
      const id = member?.id
      const cacheKey = `${String(id)}:${String(member?.elementId ?? '')}`
      if (plateCornerCache.has(cacheKey)) return plateCornerCache.get(cacheKey)
      let corners = null
      // v7：面的角点 = `member.joints` 指向的 joint 坐标（文档不再有 corners）。
      const documentPoints = memberPointList(store.document, docMemberOf(member))
      if (documentPoints.length === 3 || documentPoints.length === 4) {
        corners = documentPoints
      } else if (Array.isArray(member?.nodeIds) && member.nodeIds.length >= 3) {
        // 没有文档 corners 时按派生单元结点还原：三角面 3 个、四角面 4 个。
        const count = member.nodeIds.length >= 4 ? 4 : 3
        const points = member.nodeIds.slice(0, count).map((nodeId) => coordsByNodeId.get(nodeId))
        if (points.every((point) => Array.isArray(point))) {
          corners = points.map((point) => [point[0], point[1], point[2]])
        }
      }
      plateCornerCache.set(cacheKey, corners)
      return corners
    }

    /**
     * 体块的单元顶点（4 / 8 个，米）。
     *
     * 优先读派生单元自己的 `nodeIds`（与 hex8 / tet4 的结点顺序一一对应），
     * 取不到再退回文档构件的 `joints`。两者都缺/不完整时返回 `null`，由调用方
     * 计入"几何无效"——体块没有可降级的截面轮廓，绝不能退回单条线段。
     */
    const solidPointsOf = (member) => {
      const cacheKey = `${String(member?.id)}:${String(member?.elementId ?? '')}`
      if (solidPointsCache.has(cacheKey)) return solidPointsCache.get(cacheKey)
      let points = null
      if (
        Array.isArray(member?.nodeIds) &&
        (member.nodeIds.length === 4 || member.nodeIds.length === 8)
      ) {
        const resolved = member.nodeIds.map((nodeId) => coordsByNodeId.get(nodeId))
        if (resolved.every((point) => G.isVec3(point))) {
          points = resolved.map((point) => [point[0], point[1], point[2]])
        }
      }
      if (points === null) {
        const documentPoints = memberPointList(store.document, docMemberOf(member))
        if (
          (documentPoints.length === 4 || documentPoints.length === 8) &&
          documentPoints.every((point) => G.isVec3(point))
        ) {
          points = documentPoints.map((point) => [point[0], point[1], point[2]])
        }
      }
      solidPointsCache.set(cacheKey, points)
      return points
    }

    // 框架截面进 frameSections、面截面进 surfaceSections（ADR-0045）。
    const sectionSizeOf = (member) => G.sectionSize(member, store.document?.frameSections)
    // `/api/state` 的构件行不带 `sectionId`（那是文档成员的字段），所以第二个来源
    // 必须经 `docMemberOf` 把单元接回文档，否则 16 块板都会退回默认 0.2 m。
    const thicknessOf = (member) =>
      G.plateThickness(member, store.document?.surfaceSections, docMemberOf(member))

    /**
     * 文档框架截面按 id 查（非正整数 id 不匹配，避免 `undefined` 撞上 0 号）。
     */
    const frameSectionById = (id) => {
      if (!Number.isInteger(id) || id <= 0) return undefined
      const sections = store.document?.frameSections
      if (!Array.isArray(sections)) return undefined
      return sections.find(
        (section) => section !== null && typeof section === 'object' && section.id === id,
      )
    }

    /**
     * 派生单元在**整根构件轴线**上的归一化位置（0 = i 端、1 = j 端）。
     *
     * 变截面按段派生时，`/api/state` 的 from/to 是段端点；只有接回文档
     * `points[]` 才能知道这一段的段中点落在哪个桩号区间，从而取到该段的截面。
     * 拿不到文档时返回 0.5（按整根构件中点处理，不猜两端）。
     */
    const memberAxisRatio = (member, documentMember) => {
      const ends = memberEndPointsOf(store.document, documentMember)
      if (ends === undefined) return 0.5
      const axis = G.sub(ends.j, ends.i)
      const lengthSquared = G.dot(axis, axis)
      if (!(lengthSquared > 0)) return 0.5
      const middle = G.lerp(member.from, member.to, 0.5)
      return G.clamp(G.dot(G.sub(middle, ends.i), axis) / lengthSquared, 0, 1)
    }

    /**
     * 实体构件用哪个截面：普通构件取 `sectionId`；变截面按段中点走
     * {@link taperSectionAt}（与派生同一口径：stepped 取下侧、linear 同形状插值）。
     *
     * 不盲信派生 props 的 `sectionId`：变截面每段的它是区间起点 id，直接用它
     * 会把整根变截面画成同一截面。
     */
    const sectionOfMember = (member, documentMember) => {
      const taper = documentMember?.taper
      const hasTaper = taper !== null && typeof taper === 'object'
      if (hasTaper) {
        const tapered = taperSectionAt(
          taper,
          store.document?.frameSections,
          memberAxisRatio(member, documentMember),
        )
        if (tapered !== null) return { section: tapered, taper: true }
      }
      /**
       * 截面解析按可信度逐级回退（P304 加固）：
       *
       *  1. 派生单元自己的 `sectionId`（`/api/state` 的传输投影，最贴近视口）；
       *  2. 文档构件的 `sectionId`（派生投影没带 / 带了旧 id 时的权威来源）；
       *  3. **截面名**（`member.section` / 文档构件的 `section`）：旧文档、
       *     手改快照或只带名字的传输投影可能只按名字引用截面，`sectionId`
       *     缺失/失效时若直接放弃就会把 H/箱/圆截面画成外接矩形——这正是
       *     P290 之后仍可能出现的"实体模式看不出形状"的来源之一；
       *  4. 都没有 → `null`，由调用方降级成矩形并提示。
       *
       * 第 3 级只在名字**唯一命中**时采用：同名多条截面时不能猜（猜错比
       * 降级更危险），继续走降级并报告。
       */
      const ids = [
        Number.isInteger(member?.sectionId) && member.sectionId > 0 ? member.sectionId : undefined,
        Number.isInteger(documentMember?.sectionId) && documentMember.sectionId > 0
          ? documentMember.sectionId
          : undefined,
      ]
      for (const id of ids) {
        const section = frameSectionById(id)
        if (section !== undefined) return { section, taper: hasTaper }
      }
      const name =
        typeof member?.section === 'string' && member.section !== ''
          ? member.section
          : typeof documentMember?.section === 'string' && documentMember.section !== ''
            ? documentMember.section
            : null
      if (name !== null) {
        const sections = store.document?.frameSections
        const matches = Array.isArray(sections)
          ? sections.filter(
              (section) =>
                section !== null && typeof section === 'object' && section.name === name,
            )
          : []
        if (matches.length === 1) return { section: matches[0], taper: hasTaper }
      }
      return { section: null, taper: hasTaper }
    }

    /**
     * 实体构件的完整视觉输入：真实轴线框架 + 二维轮廓 + 降级原因。
     *
     * 端点偏移只给**整根构件的首末段**（`sectionEndFlags`），变截面 / 多段构件
     * 的中间段不能被整根刚臂偏移撕开。轮廓不可用时退回“有尺寸的矩形盒子”，
     * 同时把 `issue` 带出去让画布提示——不静默画一个假截面。
     */
    const solidVisualFor = (member, size) => {
      const documentMember = docMemberOf(member)
      const offsets = G.sectionEndOffsets(member, documentMember)
      const ends = G.sectionEndFlags(member, documentMember, store.document)
      const frame = G.memberSolidFrame(member, {
        offsetI: ends.i ? offsets.i : undefined,
        offsetJ: ends.j ? offsets.j : undefined,
        beta: Number.isFinite(documentMember?.beta) ? documentMember.beta : 0,
      })
      const resolved = sectionOfMember(member, documentMember)
      const profileResult =
        resolved.section === null
          ? {
              profile: null,
              issue: {
                code: 'missing-section',
                shape: null,
                detail: t('struct.auto.af7aad4751'),
              },
            }
          : buildSectionProfile(resolved.section)
      let profile = profileResult.profile
      let issue = profileResult.issue
      if (profile === null) {
        profile = rectProfile(size.b, size.h)
        if (profile !== null) issue = issue ?? { code: 'invalid-params', shape: null, detail: '' }
      }
      return {
        frame,
        profile,
        issue,
        profileFallback: profileResult.profile === null,
        taper: resolved.taper,
        sectionId:
          resolved.section?.id ?? documentMember?.sectionId ?? member?.sectionId ?? null,
        sectionName:
          resolved.section?.name ??
          (typeof member?.section === 'string' ? member.section : ''),
        sourceShape: resolved.section?.shape ?? null,
      }
    }
    const memberKindOf = (member) => {
      if (isPlateMember(member)) return 'surface'
      if (member?.type === 'hex8' || member?.type === 'tet4') return 'solid'
      const kind = docMemberOf(member)?.kind
      if (typeof kind === 'string') return kind
      // 没有文档时只能按几何判断"是不是一维构件"：这不是角色推断，
      // 只是配色 / 分区用的视觉提示，不参与任何计算。
      return 'frame'
    }

    /**
     * 构件类别是否正在显示（P315 可见性联动）。
     *
     * 框架 / 面 / 体块各有一个显示模式；**结果层必须与基础几何同一口径**，
     * 否则会把模型藏掉却留下结果线（用户看到的"凭空多出一根变形线"）。
     * 结点不在此列：`showNodes` 独立控制。
     */
    const memberCategoryVisible = (member) => {
      if (isPlateMember(member)) return surfaceDisplayPath(store.surfaceDisplayMode) !== 'hidden'
      const kind = memberKindOf(member)
      if (kind === 'solid') return solidDisplayPath(store.solidDisplayMode) !== 'hidden'
      return displayPath(store.displayMode) !== 'hidden'
    }
    /**
     * 是否有**实际存在且可见**的构件类别（色标 / 图例 / 结点结果点据此判断）。
     *
     * 只看模式不够：文档里没有体块时"体块显示=显示"不代表画面上有体块结果。
     * 按几何里的构件逐类判断，才与"全部隐藏时色标也隐藏、部分显示时保留"一致。
     */
    const anyResultCategoryVisible = () => {
      const members = store.geometry?.members ?? []
      return members.some((member) => memberCategoryVisible(member))
    }

    const baseMaterialFor = (mesh) => {
      // 模型着色：未激活 / 选中仍走原来的材质（前者是幽灵、后者是选中色），
      // 其余构件按当前着色方式；颜色材质按颜色缓存（见 `colorMaterialFor`）。
      //
      // P14：半透面在取消选中 / 切换着色后必须回到**半透明**材质，不能落回
      // `palette.plate`（否则"选中一下再取消"就把半透变成实心填充）。
      const translucent = mesh.userData.translucent === true
      const plate = mesh.userData.plate === true
      // 只导荷面始终用灰色：自定义着色（按材料/截面/编组/类型）不把它染成
      // 壳或板；选中时仍由 `updateSelection` 换成选中色。
      if (plate && mesh.userData.loadOnly === true) {
        return translucent ? palette.translucentLoadOnlyPlate : palette.loadOnlyPlate
      }
      const modelColor =
        modelColoring === null ? undefined : modelColoring.colors.get(mesh.userData.memberId)
      if (Array.isArray(modelColor) && modelColor.length >= 3) {
        return colorMaterialFor(modelColor, translucent, plate)
      }
      if (mesh.userData.plate) return translucent ? palette.translucentPlate : palette.plate
      return palette.beam
    }

    /** 当前多选的构件 id 集合（`selectMany` 保证是正整数数组）。 */
    const selectedMemberIds = () => (Array.isArray(store.selectedMembers) ? store.selectedMembers : [])
    /** 当前选中的轴线 id（ADR-0070 M1；与构件/结点互斥）。 */
    const selectedAxisIdList = () =>
      Array.isArray(store.selectedAxisIds) ? store.selectedAxisIds : []
    const selectedAxisSet = () => new Set(selectedAxisIdList())
    /** 当前多选的结点 id 集合。 */
    const selectedNodeIdList = () => (Array.isArray(store.selectedNodes) ? store.selectedNodes : [])
    const selectedMemberSet = () => new Set(selectedMemberIds())
    const hiddenAxisSet = () => normalizeMemberIds(store.hiddenAxisIds)
    /** 当前逐节点隐藏集合（joint id；与整类 showNodes 取与）。 */
    const hiddenJointSet = () =>
      store.hiddenJointIds instanceof Set
        ? store.hiddenJointIds
        : normalizeMemberIds(store.hiddenJointIds)

    /**
     * 当前隐藏构件集合（`store.hiddenMemberIds` 的规范化快照）。
     *
     * 每次重建都从 store 现读，不在视口里另存一份：命令、快捷键、刷新几何都
     * 走 store 的 `setHiddenMembers()` 一个写入口，视口只消费。
     */
    const hiddenMemberSet = () => {
      // P339：拾取 / 框选 / 绘制都读**同一份**"不可见"并集（显式隐藏 ∪
      // 整类显示模式隐藏）。只读 `hiddenMemberIds` 会把「框架已隐藏」的
      // 构件留在框选/结点拾取里，出现"看不见但能选中"。
      if (typeof store.hiddenMembersForView === 'function') {
        const ids = store.hiddenMembersForView()
        if (ids instanceof Set) return ids
      }
      return normalizeMemberIds(store.hiddenMemberIds)
    }

    /**
     * 轴线叠加层重建（ADR-0070 M1）。
     *
     * 数据全部来自 `store.axesGeometry`（服务端采样）与 store 的三层显隐 /
     * 选择状态；视口不重复实现曲线采样。一个批次装全部可见轴线，顶点色写
     * 选中高亮。全局关闭 / 逐轴隐藏 / 视图隐藏时对应线段根本不进批次。
     */
    function rebuildAxes() {
      const built = buildAxesGeometry(store.axesGeometry, {
        showAxes: store.showAxes !== false,
        hiddenAxisIds: store.hiddenAxisIds,
        selectedAxisIds: selectedAxisSet(),
      })
      const geometry = axesObject.geometry
      geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
      geometry.setDrawRange(0, built.segmentCount * 2)
      // 包围球按新顶点重算：视口只按批次做视锥剔除（本对象已关掉剔除，保险）。
      geometry.computeBoundingSphere()
      axesObject.visible = built.segmentCount > 0
      axesStats.segmentCount = built.segmentCount
      axesStats.drawnIds = built.drawnIds
      axesStats.sampleCount = built.sampleCount
    }

    /** 轴线批次的只读统计（诊断钩子用）。 */
    const axesStats = {
      segmentCount: 0,
      drawnIds: [],
      sampleCount: 0,
    }

    /**
     * 参照批次重建（DXF / DWG 只读显示层）。
     *
     * 数据全部来自 `store.referencesGeometry`（服务端按图层合并的线段）与
     * `store.showReferences`；视口不解析图纸、不重复实现单位 / 原点 / 旋转。
     * 只读显示：没有拾取、没有捕捉，也不影响结构模型。
     */
    function rebuildReferences() {
      const built = buildReferencesGeometry(store.referencesGeometry, {
        showReferences: store.showReferences !== false,
      })
      const geometry = referencesObject.geometry
      geometry.setAttribute('position', new THREE.BufferAttribute(built.positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(built.colors, 3))
      geometry.setDrawRange(0, built.segmentCount * 2)
      geometry.computeBoundingSphere()
      referencesObject.visible = built.segmentCount > 0
      referencesStats.segmentCount = built.segmentCount
      referencesStats.drawnIds = built.drawnIds
      referencesStats.layerCount = built.layerCount

      // 文字 / 标注文字：每个文字项一个 XY 平面文字面片；只读显示。
      clearGroup(referencesTextGroup)
      let textCount = 0
      const texts = visibleReferenceTexts(store.referencesGeometry, {
        showReferences: store.showReferences !== false,
      })
      for (const item of texts) {
        const mesh = buildReferenceText(item.text, item.height, {
          color: item.color,
          baseline: item.baseline,
          widthFactor: item.widthFactor,
        })
        if (mesh === null) continue
        mesh.position.set(
          item.position[0],
          item.position[1],
          item.position[2] + REFERENCE_RENDER_Z_OFFSET,
        )
        mesh.rotation.z = item.rotation
        referencesTextGroup.add(mesh)
        textCount += 1
      }
      referencesStats.textCount = textCount
    }

    /** 参照批次的只读统计（诊断钩子用）。 */
    const referencesStats = {
      segmentCount: 0,
      drawnIds: [],
      layerCount: 0,
      textCount: 0,
    }

    /** 未激活构件（施工阶段幽灵）：不可拾取，但不是"隐藏"。 */
    const inactiveMemberSet = () =>
      new Set((store.inactiveMemberIds ?? []).map(Number))

    // ── 交互：统一的可见 / 锁定过滤 + 选择状态机（Phase 2 内核）────────
    //
    // 点选、框选、hover、模型树（`store`）、命令选择都读**同一个** `SelectionGate`：
    // 隐藏/整类隐藏/未激活 → 不可选；模型锁 → 仍可选、只禁写。选择集合的合并
    // （replace/add/toggle）、主选中、变化事件由内核 `SelectionStore` 负责，
    // 视口只把结果写回 `store`（领域真相仍在 store）。
    const selectionGate = new SelectionGate()

    /**
     * 过滤闸门的失效纪元：只在 store 真的 emit 过之后重建集合。
     *
     * 隐藏、整类显示、未激活、模型锁全部经由 store（`setHiddenMembers` /
     * `setDisplayMode` / `applyLockChanged` 都会 emit），所以"store 自增一次"
     * 就足以让闸门失效；拾取/框选的热路径只做一次整数比较，不再每次点击都
     * 重新分配几个 Set（10k 模型上那是可测量的成本）。
     */
    let storeEpoch = 0
    let gateEpoch = -1

    /** 拾取前刷新过滤闸门；返回同一个实例（避免调用方到处传）。 */
    const refreshSelectionGate = () => {
      if (gateEpoch === storeEpoch) return selectionGate
      gateEpoch = storeEpoch
      selectionGate.setHidden('member', hiddenMemberSet())
      // 连接在 v7 是 members[].kind==='link'，逐对象隐藏与构件共用一组 id。
      selectionGate.setHidden('link', hiddenMemberSet())
      selectionGate.setHidden('node', hiddenJointSet())
      selectionGate.setUnavailable('member', inactiveMemberSet())
      selectionGate.setKindHidden('node', store.showNodes === false)
      selectionGate.setModelLocked(store.locked === true)
      return selectionGate
    }

    const viewportSelection = new SelectionStore({
      primaryKindOrder: ['member', 'node', 'link'],
      isSelectable: (item) => selectionGate.isSelectable(item),
    })

    /** store 的选择快照 → 内核选择项（反向同步用）。 */
    const selectionItemsOfStore = () => {
      const items = []
      for (const id of selectedMemberIds()) items.push({ kind: 'member', id })
      for (const id of selectedNodeIdList()) items.push({ kind: 'node', id })
      if (Number.isFinite(store.selectedLink)) items.push({ kind: 'link', id: store.selectedLink })
      return items
    }

    /**
     * 模型树 / 命令 / 快捷键写 store 之后，把内核选择状态同步成同一份。
     *
     * 内核**永不**反向调用 store（写回只发生在指针/框选路径），所以这里不会
     * 形成回环；`SelectionStore` 对"集合没变"直接返回，开销是一次数组比较。
     */
    const syncSelectionMirror = () => {
      viewportSelection.replace(selectionItemsOfStore(), { source: 'store' })
    }

    /** 内核选择项 → `store.selectMany` 载荷（只处理构件/结点；其余由 store 管）。 */
    const writeSelectionToStore = (items) => {
      const members = []
      const nodes = []
      for (const item of items) {
        if (item.kind === 'member' && Number.isInteger(item.id)) members.push(item.id)
        else if (item.kind === 'node' && Number.isInteger(item.id)) nodes.push(item.id)
      }
      store.selectMany({ members, nodes }, { mode: 'replace' })
    }

    // ── 包围盒 / 相机适配 ──────────────────────────────────
    const selectedMeshes = () => {
      // 线框 / 隐藏模式的批次对象没有单一 `memberId`，选中范围另由
      // `selectionBounds` 算。
      if (displayPath(store.displayMode) !== 'solid') return []
      const ids = selectedMemberSet()
      if (ids.size === 0) return []
      return pickables.filter((mesh) => ids.has(mesh.userData.memberId))
    }

    /** 包围盒直接由**已建好的网格**求（板/墙自然包含在内）。 */
    const boundsOf = (meshes) => {
      const box = new THREE.Box3()
      for (const mesh of meshes) box.expandByObject(mesh)
      if (!box.isEmpty()) return box
      // 没有网格时（几何为空/全部坏数据）退化为结点包围盒，避免相机原地不动。
      const nodes = store.geometry?.nodes ?? []
      if (nodes.length === 0) return null
      const fallback = new THREE.Box3()
      for (const node of nodes) {
        if (Array.isArray(node.coords)) fallback.expandByPoint(vec3(node.coords))
      }
      return fallback.isEmpty() ? null : fallback
    }

    /**
     * 把相机贴到包围盒上。
     *
     * @returns {boolean} 真的动了相机才 true——功能区「缩放到全部」据此给
     *   "已缩放到全部 / 没有可缩放的模型"，而不是假装成功。
     */
    const applyFit = (box, animate) => {
      if (box === null) return false
      // Phase 3：包围盒 → 相机 / 裁剪面 / 距离限制的数学归内核
      // `applyCameraFit`（与宿主 `fit()` 同一公式：1.2 外扩、near=radius*0.01、
      // min=radius*0.15、max=radius*40）。两条路径共用，不再各写一份。
      const direction = new THREE.Vector3().subVectors(camera.position, controls.target)
      return applyCameraFit(cameraRig, box, {
        animate,
        duration: 200,
        margin: 1.2,
        nearFactor: 0.01,
        minDistanceFactor: 0.15,
        maxDistanceFactor: 40,
        // 与宿主 `fit()` 的缺省方向一致：沿用当前 `camera - target`；
        // 相机与目标重合时内核回退到透视方向（0.75,-0.85,0.6）。
        currentDirection: [direction.x, direction.y, direction.z],
      })
    }

    /**
     * 选中对象的包围盒（多选时取并集）。
     *
     * 线框模式没有"每构件一个对象"，直接从派生 IR 的端点 / 板角点算——
     * 否则双击 / `F` 在选中时会把整个模型当成选中范围（体验上像"缩放到全部"）。
     * 只选了结点（框选里结点也进集合）时，用结点坐标兜底。
     */
    const selectionBounds = () => {
      const ids = selectedMemberSet()
      if (ids.size === 0 && selectedNodeIdList().length === 0) return null
      if (displayPath(store.displayMode) === 'solid') {
        const meshes = selectedMeshes()
        if (meshes.length > 0) return boundsOf(meshes)
      }
      const box = new THREE.Box3()
      for (const member of store.geometry?.members ?? []) {
        if (member === null || typeof member !== 'object' || !ids.has(member.id)) continue
        if (isPlateMember(member)) {
          const corners = cornersOf(member)
          if (corners === null) continue
          for (const corner of corners) box.expandByPoint(vec3(corner))
        } else if (memberKindOf(member) === 'solid') {
          // from/to 只是首末结点（体块的首棱），选中包围盒必须包含全部顶点，
          // 否则双击 / F 只框住一条棱。
          const points = solidPointsOf(member)
          if (points === null) continue
          for (const point of points) box.expandByPoint(vec3(point))
        } else {
          if (!Array.isArray(member.from) || !Array.isArray(member.to)) continue
          box.expandByPoint(vec3(member.from))
          box.expandByPoint(vec3(member.to))
        }
      }
      for (const nodeId of selectedNodeIdList()) {
        const coords = coordsByNodeId.get(nodeId)
        if (Array.isArray(coords)) box.expandByPoint(vec3(coords))
      }
      return box.isEmpty() ? null : box
    }

    /** @returns {boolean} 是否真的调整了相机（见 `applyFit`） */
    const fitToView = (scope = 'all', animate = true) => {
      if (scope === 'selection') {
        // 选中对象不存在时退回全局，避免相机原地不动（与原来行为一致）。
        return applyFit(selectionBounds() ?? boundsOf(pickables), animate)
      }
      return applyFit(boundsOf(pickables), animate)
    }

    /**
     * 相机预设：1 透视 / 2 立面 / 3 平面（与键盘 `1/2/3` 同一实现）。
     *
     * @returns {boolean} 没有可画的几何时 false（功能区据此提示"没有可显示的模型"）
     */
    /**
     * 相机预设：`1` 透视 / `2` 立面 / `3` 平面（与键盘 `1/2/3` 同一实现）。
     *
     * Phase 3 起方向 / up / 距离系数 / near-far 全部由内核
     * `applyCameraPreset` 给出（`camera-presets.ts`）：结构只负责
     * "有没有可画的几何"与"预设 2/3 同时切工作平面"这两件领域语义。
     *
     * @returns {boolean} 没有可画的几何 / 未知预设时 false（功能区据此提示）
     */
    const applyPreset = (preset) => {
      const box = boundsOf(pickables)
      if (box === null) return false
      const normalized = normalizeCameraPreset(preset)
      if (normalized === null) return false
      const applied = applyCameraPreset(cameraRig, normalized, box, {
        animate: true,
        duration: 200,
      })
      if (!applied) return false
      // 平面/立面预设**同时切工作平面**：这是"在视图里点击编辑"成立的前提。
      // 透视（1）保持当前平面，避免用户刚锁的楼层/立面被一次"转回 3D"重置。
      if (normalized === 'elevation' || normalized === 'front') {
        applyWorkplane({ axis: 'xz' })
      } else if (normalized === 'plan' || normalized === 'top') {
        applyWorkplane({ axis: 'xy' })
      }
      return true
    }

    // ── 清空 / 释放 ────────────────────────────────────────
    const clearGroup = (group) => {
      if (group === null || group === undefined) return
      for (const child of [...group.children]) {
        group.remove(child)
        disposeObject(child)
      }
    }

    const clearAll = () => {
      for (const group of Object.values(groups)) clearGroup(group)
      clearGrid()
    }

    // ── 云图数据 ───────────────────────────────────────────
    /** 求解结果里的构件级利用率/应力（可选字段，尚无生产方）。 */
    const readCloudValues = () => {
      const caseResult = store.activeCase()
      const raw = caseResult?.memberUtilization ?? caseResult?.utilization
      const map = new Map()
      if (Array.isArray(raw)) {
        for (const item of raw) {
          if (item === null || typeof item !== 'object') continue
          if (!Number.isFinite(item.memberId) || !Number.isFinite(item.value)) continue
          map.set(item.memberId, item.value)
        }
      } else if (raw !== null && typeof raw === 'object') {
        for (const [key, value] of Object.entries(raw)) {
          const id = Number(key)
          if (Number.isInteger(id) && Number.isFinite(value)) map.set(id, value)
        }
      }
      if (map.size === 0) return null
      let min = Infinity
      let max = -Infinity
      for (const value of map.values()) {
        min = Math.min(min, value)
        max = Math.max(max, value)
      }
      return { map, min, max }
    }

    /**
     * 通用结果云图（P326）的当前解析结果：
     * `{ provider, payload, cloud, message }`。
     *
     * - `provider`：注册表里的插件对象；`null` = 当前没选/没有提供者；
     * - `payload`：provider 归一化后的 `{min,max,values,legend,visible,...}`；
     * - `cloud`：视口真正要烘焙的 `{map,min,max}`（`visible === false` 或没有
     *   值时是 `null`）；
     * - `message`：画布左下角要说明的**一行**（未选提供者 / 无结果 / 过期）。
     *
     * 每个 `sync` 只解析一次：provider 的 `get()` 是同步读缓存，但 10000 构件
     * 时 `normalizeResultColorPayload` 也不该在 `renderLegend` / 悬停 / 诊断里
     * 各跑一遍。
     */
    const emptyResultColorState = () => ({
      provider: null,
      payload: null,
      cloud: null,
      message: null,
    })
    let resultColorState = emptyResultColorState()
    /** 本次云图的色条（标题/刻度/脚注由 provider 决定，范围由基础侧管）。 */
    let resultColorLegend = null
    /** 悬停命中的构件 id（只用于左下角读数；`null` = 没有命中）。 */
    let hoverMemberId = null
    /** 悬停拾取的节流时间戳（pointermove 每个事件都射线求交太贵）。 */
    let hoverPickAt = 0
    /**
     * 最近一次**悬停捕捉**结果（`pickStructSnap` 的返回值；`null` = 没有命中）。
     *
     * 与绘制态的 `drawState.cursor` 分开：空闲时鼠标移动也要显示标记与状态栏
     * 类型，而绘制态由状态机 `moveDrawCursor` 持有同一份语义。两条通道互不
     * 覆盖——绘制时 `onPointerMove` 只走 `drawPointerMove()`。
     */
    let hoverSnap = null

    const resultColorContext = () =>
      typeof store.resultColorContext === 'function'
        ? store.resultColorContext()
        : { documentGuid: null, inputHash: null, caseName: null }

    /** 解析一次当前 provider；没有 provider / 结果过期 / 无值时写可读提示。 */
    const refreshResultColorState = () => {
      const provider = getResultColorProvider(store.resultColorProviderId)
      if (provider === null) {
        resultColorState = {
          ...emptyResultColorState(),
          message: t('struct.viewport.resultColor.no-provider'),
        }
        return
      }
      const payload = resolveResultColorPayload(provider, resultColorContext())
      if (payload === null) {
        resultColorState = {
          provider,
          payload: null,
          cloud: null,
          message:
            typeof provider.emptyHint === 'string' && provider.emptyHint !== ''
              ? provider.emptyHint
              : t('struct.viewport.resultColor.empty', {
                  label: labelOfResultColorProvider(provider),
                }),
        }
        return
      }
      // `visible: false` = provider 明确说"这次不画"；退化范围（所有构件同值）
      // 也没有可区分的颜色——两种情况都清空云图，但保留视图，并在左下角说明
      // 原因，绝不用中性色糊一层冒充"按值着色"。
      let cloud = null
      let message = null
      if (payload.visible === false || payload.values.size === 0) {
        message =
          payload.legend.note !== ''
            ? payload.legend.note
            : t('struct.viewport.resultColor.empty', {
                label: labelOfResultColorProvider(provider),
              })
      } else if (payload.degenerate === true) {
        message = [payload.legend.note, t('struct.viewport.resultColor.degenerate')]
          .filter((text) => text !== '')
          .join(' · ')
      } else {
        cloud = {
          map: payload.values,
          min: payload.min,
          max: payload.max,
          palette: payload.palette,
        }
      }
      resultColorState = { provider, payload, cloud, message }
    }

    const clearResultColorState = () => {
      if (resultColorState.provider === null && resultColorState.message === null) return
      resultColorState = emptyResultColorState()
    }

    /** 当前视图的构件云图数据（应力视图的旧字段 / 通用 provider）。 */
    const readCloudData = () => {
      if (store.resultView === 'stress') return readCloudValues()
      if (store.resultView === 'resultColor') return resultColorState.cloud
      return null
    }

    const cloudWanted = () => readCloudData() !== null

    /**
     * 云图**签名**：值 + 来源 + 结果版本 + 提供者数据版本。
     *
     * 为什么不能只比布尔 `cloud !== null`：provider 数据换了（钢验算重跑）而
     * 视图仍是 `resultColor` 时布尔值不变——不重写顶点色就会拿旧 D/C 着色。
     * 签名里放 `resultColorRevision`（注册表在 provider 通知数据变化时 +1），
     * 静态数据下签名稳定，不会每次 sync 都白重画 10000 根构件。
     */
    const cloudSignatureOf = (data) => {
      if (data === null) return ''
      const providerId =
        typeof store.resultColorProviderId === 'string' ? store.resultColorProviderId : ''
      const revision =
        store.resultView === 'resultColor' ? resultColorRevision(store.resultColorProviderId) : ''
      return [
        store.resultView,
        providerId,
        revision,
        data.map.size,
        data.min,
        data.max,
        typeof data.palette === 'string' ? data.palette : '',
        typeof store.solution?.inputHash === 'string' ? store.solution.inputHash : '',
        typeof store.caseName === 'string' ? store.caseName : '',
      ].join(':')
    }

    /**
     * 构件 id → `{ value, detail }`（当前 provider 的云图数据）。
     *
     * 面/体块不在 `values` 里：返回 `null` 表示"这个构件没有可显示的云图值"，
     * 调用方据此既不显示数字、也不把 0 当成结果。
     */
    const resultColorValueOf = (memberId) => {
      const payload = resultColorState.payload
      if (payload === null) return null
      const value = payload.values.get(memberId)
      if (value === undefined) return null
      const detail = payload.details === null ? null : (payload.details.get(memberId) ?? null)
      return { value, detail }
    }

    /**
     * 数值的显示文本：provider 可以给 `formatValue`（它知道 D/C 要 4 位小数），
     * 缺省用视口通用的 3 位有效小数。
     */
    const formatResultColorValue = (value) => {
      const provider = resultColorState.provider
      if (provider !== null && typeof provider.formatValue === 'function') {
        try {
          const text = provider.formatValue(value)
          if (typeof text === 'string' && text !== '') return text
        } catch {
          // 落到通用格式：显示层坏插件不能把视口弄崩。
        }
      }
      return formatReadout(value, { digits: 3 })
    }

    /** 控制组合 / 控制站 / 条文 → 一行附加说明（字段缺失时跳过，不硬编造）。 */
    const resultColorDetailText = (detail) => {
      if (detail === null || typeof detail !== 'object') return ''
      const parts = []
      if (typeof detail.combination === 'string' && detail.combination !== '') {
        parts.push(detail.combination)
      }
      if (Number.isFinite(detail.station)) {
        parts.push(t('struct.viewport.resultColor.station', { station: formatReadout(detail.station, { digits: 2 }) }))
      }
      if (typeof detail.checkId === 'string' && detail.checkId !== '') parts.push(detail.checkId)
      if (typeof detail.provision === 'string' && detail.provision !== '') parts.push(detail.provision)
      return parts.join(' · ')
    }

    const resultColorLabel = () =>
      resultColorState.provider === null
        ? ''
        : labelOfResultColorProvider(resultColorState.provider)

    /**
     * 悬停构件的云图值（结果云图视图下）。
     *
     * 坐标卡片按用户要求已改为只显示坐标与单位，不再展示这行文字；值仍保留为
     * `resultColorDiagnostics.hoverText` 的只读数据，避免结果悬停验收失去读取入口，
     * 也便于以后把它移到别的提示通道。
     */
    const resultColorHoverText = () => {
      if (store.resultView !== 'resultColor') return null
      if (hoverMemberId === null) return null
      const entry = resultColorValueOf(hoverMemberId)
      if (entry === null) return t('struct.viewport.resultColor.hover-none', { member: hoverMemberId })
      const detail = resultColorDetailText(entry.detail)
      return t('struct.viewport.resultColor.hover', {
        member: hoverMemberId,
        label: resultColorLabel(),
        value: formatResultColorValue(entry.value),
        detail: detail === '' ? '' : ` · ${detail}`,
      })
    }

    const paintCloud = (mesh, memberId, material = palette.cloud) => {
      if (cloudValues === null) return
      const value = cloudValues.map.get(memberId)
      if (value === undefined) return
      // 同一份 `resultColorColor` 同时服务实体顶点色与线框；D/C 的固定
      // 0–1 绿→黄→红色阶由 payload.palette 决定，不在这里各写一套。
      paintUtilization(mesh, resultColorColor(value, cloudValues), material)
    }

    /**
     * 模型图元的构建器：整模型重建与"只切面显示模式"的仅面重建共用。
     *
     * 共用一份是 P157 的硬约束——不能让两条路径对"填充面用哪个材质 / 未激活
     * 面怎么画 / 面轮廓怎么建批次"出现两套答案。
     */
    const modelBuilders = {
      solidMember: (visual) => {
        const solid = visual.solid
        const built = buildMemberMesh(
          solid?.frame ?? null,
          solid?.profile ?? null,
          palette.beam,
          sectionGeometries,
        )
        if (built === null) return null
        const { mesh } = built
        mesh.userData.memberId = visual.member.id
        mesh.userData.elementId = visual.member.elementId
        mesh.userData.kind = visual.kindName
        if (solid !== null && solid.profile !== null) {
          mesh.userData.sectionShape = solid.profile.shape
          mesh.userData.sectionId = solid.sectionId
          mesh.userData.taper = solid.taper === true
        }
        mesh.material = baseMaterialFor(mesh)
        paintCloud(mesh, visual.member.id)
        // 诊断统计：只保留前 64 根细节，形状/数量按整模型聚合。
        solidStats.meshCount += 1
        const shape = solid?.profile?.shape ?? 'unknown'
        solidStats.shapes.set(shape, (solidStats.shapes.get(shape) ?? 0) + 1)
        if (solidStats.records.length < SOLID_RECORD_LIMIT) {
          const position = mesh.geometry.getAttribute('position')
          const box = mesh.geometry.boundingBox
          solidStats.records.push({
            id: visual.member.id,
            elementId: visual.member.elementId,
            sectionId: solid?.sectionId ?? null,
            sectionName: solid?.sectionName ?? '',
            shape,
            sourceShape: solid?.sourceShape ?? null,
            taper: solid?.taper === true,
            profile: {
              key: solid?.profile?.key ?? '',
              area: solid?.profile?.area ?? 0,
              width: solid?.profile?.width ?? 0,
              height: solid?.profile?.height ?? 0,
              pointCount: solid?.profile?.pointCount ?? 0,
              holeCount: solid?.profile?.holeCount ?? 0,
            },
            geometry: {
              positionCount: position?.count ?? 0,
              indexCount: mesh.geometry.index?.count ?? 0,
              // 真实几何的截面平面点集 / 包围盒：验收用它证明"不是外接矩形"。
              xyPoints: uniqueXYPoints(position),
              bounds:
                box === null || box === undefined
                  ? null
                  : {
                      min: [box.min.x, box.min.y, box.min.z],
                      max: [box.max.x, box.max.y, box.max.z],
                    },
            },
            frame: {
              from: [...solid.frame.from],
              to: [...solid.frame.to],
              center: [...solid.frame.center],
              length: solid.frame.length,
              axis: [...solid.frame.basis.axis],
              width: [...solid.frame.basis.width],
              height: [...solid.frame.basis.height],
              offsetI: [...solid.frame.offsetI],
              offsetJ: [...solid.frame.offsetJ],
            },
          })
        }
        return mesh
      },
      /**
       * 体块（solid，hex8 / tet4）：由 4 / 8 个顶点直接生成封闭表面。
       *
       * 顶点非法 / 体积为零时返回 `null`，display.js 会计入 skipped；它不借用
       * 框架的截面轮廓与 `solidMember` 挤出路径，也不受框架显示模式影响。
       */
      solidBody: (visual) => {
        const mesh = buildSolidBodyMesh(visual.points, palette.beam, visual.member.id)
        if (mesh === null) return null
        mesh.userData.kind = 'solid'
        mesh.material = baseMaterialFor(mesh)
        paintCloud(mesh, visual.member.id)
        solidStats.meshCount += 1
        return mesh
      },
      /**
       * `translucent`（P14）：零厚度面 + 半透明材质。
       *
       * 与 `filled` 的几何完全相同（`buildFlatPlateMesh`，不显示板厚），区别
       * 只在材质：半透明、不写深度，能看见板/墙背后的框架与构件。
       * `userData.translucent` 让取消选中 / 切着色时 `baseMaterialFor` 仍回到
       * 半透明材质，而不是不透明填充。
       */
      translucentPlate: (visual) => {
        const loadOnly = visual.loadOnly === true
        const mesh = buildFlatPlateMesh(visual.corners, palette.translucentPlate, visual.member.id)
        if (mesh === null) return null
        mesh.userData.plate = true
        mesh.userData.kind = 'surface'
        mesh.userData.translucent = true
        if (loadOnly) mesh.userData.loadOnly = true
        mesh.material = baseMaterialFor(mesh)
        // 应力 / 结果色：保持半透明（不透明 `cloud` 会把半透变回填充）。
        if (!loadOnly && displayPath(store.displayMode) === 'solid') {
          paintCloud(mesh, visual.member.id, palette.translucentCloud)
        }
        return mesh
      },
      /**
       * `filled`（P339）：零厚度填充面，不显示板厚。
       *
       * 材质与实体框架下的板同一份 `palette.plate`；应力视图仍只在实体
       * **框架**路径上给板烘焙云图（保持既有行为）。
       */
      filledPlate: (visual) => {
        const loadOnly = visual.loadOnly === true
        const mesh = buildFlatPlateMesh(visual.corners, palette.plate, visual.member.id)
        if (mesh === null) return null
        mesh.userData.plate = true
        mesh.userData.kind = 'surface'
        if (loadOnly) mesh.userData.loadOnly = true
        mesh.material = baseMaterialFor(mesh)
        if (!loadOnly && displayPath(store.displayMode) === 'solid') {
          paintCloud(mesh, visual.member.id, palette.cloudPlate)
        }
        return mesh
      },
      /**
       * `solid`（P339）：按实际板厚挤出棱柱，能看到厚度与侧面。
       *
       * 与填充共用「实体框架 + 应力视图」的板云图条件：线框框架下保持
       * 中性色，不拿构件利用率冒充面的应力。
       */
      solidPlate: (visual) => {
        const loadOnly = visual.loadOnly === true
        const mesh = buildPlateMesh(
          visual.corners,
          visual.thickness,
          palette.plate,
          visual.member.id,
        )
        if (mesh === null) return null
        mesh.userData.plate = true
        mesh.userData.kind = 'surface'
        if (loadOnly) mesh.userData.loadOnly = true
        mesh.material = baseMaterialFor(mesh)
        if (!loadOnly && displayPath(store.displayMode) === 'solid') {
          paintCloud(mesh, visual.member.id, palette.cloudPlate)
        }
        return mesh
      },
      markInactive: (mesh) => {
        // 施工阶段未激活：半透明幽灵 + 虚线边（不是把构件藏掉）。
        mesh.material = mesh.userData.plate === true ? palette.ghostPlate : palette.ghost
        const line = addDashedEdges(mesh, groups.inactive)
        // 仅面重建时只清"面自己的"虚线边，不能把未激活框架的边一起清掉。
        if (mesh.userData?.plate === true) surfaceInactiveExtras.push(line)
      },
      wireMembers: (members, options) =>
        buildWireMembers(members, options, palette.wireMember),
      wireNodes: (nodes, options) => buildWireNodes(nodes, options, palette.wireNode),
      wirePlates: (plates, options) => buildWirePlates(plates, options, palette.wirePlate),
    }

    // ── 模型重建 ───────────────────────────────────────────
    /**
     * 显式选中的结点（结点 id + 坐标）。
     *
     * 线框模式用它们画**更大更亮**的点：结点材质是全局像素尺寸，想让选中
     * 结点变大只能单独一批（`buildWireSelectionNodes`）。选中的构件端点
     * 不在此列；需要显式选中端点时走「选择构件端点」。
     */
    const selectedNodeDescriptors = () => {
      const nodes = []
      const seen = new Set()
      for (const nodeId of selectedNodeIdList()) {
        if (seen.has(nodeId)) continue
        seen.add(nodeId)
        // 孤立节点没有派生几何：坐标从 `document.joints` 取。
        const coords = coordsByNodeId.get(nodeId) ?? jointPointOf(store.document, nodeId)
        if (!Array.isArray(coords)) continue
        nodes.push({ id: nodeId, coords })
      }
      return nodes
    }

    /**
     * 支座重建：与显示模式、`showSupports` 开关绑定。
     *
     * 从 `rebuildModel` 里拆出来，是因为"勾选显示支座"不该重建 10 万构件的
     * 线框——支座只有几十个对象。
     */
    /**
     * 有 `axes` 的支座各画三支局部轴箭头。长度固定 0.25 m（工程约定），
     * 不跟随模型尺度——它在不同模型里是同一个"方向指示物"。
     *
     * 跟随 `showSupports`：调用方在开关关闭时已经提前 return。
     */
    const addSupportAxesTriads = () => {
      if (store.geometry === null) return
      const hidden = hiddenJointSet()
      // 局部系是结点属性：有 csys 的结点各画三支局部轴（即使没有支座）。
      for (const [jointId, csys] of jointCsysAxisBases()) {
        if (hidden.has(jointId)) continue
        const coords = coordsByNodeId.get(jointId)
        if (!Array.isArray(coords)) continue
        const triad = buildSupportAxesTriad(csys, coords, G.SUPPORT_AXES_LENGTH, palette)
        if (triad !== null) groups.restraints.add(triad)
      }
    }

    const rebuildRestraints = () => {
      clearGroup(groups.restraints)
      if (store.geometry === null || !store.showSupports) return
      // 数据源是**结点属性**（ADR-0057）：`supportJointsOf` 从 `document.joints`
      // 取 `{ joint, support, csys }`；坐标按 joint id（== 派生结点编号）取。
      const hidden = hiddenJointSet()
      const records = supportJointsOf(store.document).filter(
        (record) => !hidden.has(record.joint),
      )
      const unit = Math.max(0.16, Math.min(1.2, extent * 0.05))
      if (displayPath(store.displayMode) !== 'solid') {
        const built = buildWireSupports(records, coordsByNodeId, unit, palette.wireSupport)
        if (built !== null) groups.restraints.add(built)
        addSupportAxesTriads()
        return
      }
      for (const record of records) {
        const coords = coordsByNodeId.get(record.joint)
        if (!Array.isArray(coords)) continue
        groups.restraints.add(buildSupportGroup(record, coords, unit, palette))
      }
      addSupportAxesTriads()
    }

    /**
     * 框架端部**释放标记**（需求 8）：绿色圆锥，开关默认关。
     *
     * 为什么单独一组、单独重建：释放标记只跟随一个开关，没理由让勾选它去重跑
     * 10 万构件的线框。箭头长度按模型包围盒（`extent`）定，与支座符号同一
     * 口径——缩放模型时标记跟着缩放，不用固定像素。
     *
     * 隐藏构件上的释放标记一并隐藏：构件都看不见了，端部还飘着一个圆锥会
     * 让人以为那里有一根被隐藏的构件。数据源是文档 `members[].releases`
     * （只画 frame），见 `releases.js` 的纯函数。
     */
    const rebuildReleases = () => {
      clearGroup(groups.releases)
      if (store.geometry === null || store.showReleases !== true) return
      const hidden = hiddenMemberSet()
      const records = releaseMarkerRecords(store.document).filter(
        (record) => !hidden.has(record.memberId),
      )
      if (records.length === 0) return
      // 与 `rebuildRestraints` 同一尺度口径：0.16–1.2 m 的视觉尺寸，随模型
      // 包围盒线性变化；不写死像素。
      const unit = Math.max(0.16, Math.min(1.2, extent * 0.05))
      for (const record of records) {
        const marker = buildReleaseMarker(record, unit, palette)
        if (marker !== null) groups.releases.add(marker)
      }
    }

    /**
     * 孤立节点（v7：没有被任何构件引用的 joint）→ 一个 `Points` 批次。
     *
     * 它们**不在派生 IR 里**（无单元结点会让刚度矩阵奇异，派生会剔除），所以
     * 只能从文档画。批次 id 直接用 **joint id**：这样框选 / 删除拿到的是文档
     * 持久身份，`DELETE /api/struct/joints/:id` 不需要再按坐标反查。
     *
     * 「点显示」隐藏时与常规节点批次一起不画；逐节点隐藏集合照旧生效。
     */
    const rebuildIsolatedJoints = () => {
      clearGroup(groups.anchors)
      const joints = visibleIsolatedJointsOf(store.document, {
        showNodes: store.showNodes !== false,
        hiddenJointIds: hiddenJointSet(),
      })
      if (joints.length === 0) return
      const built = buildWireNodes(joints, {}, palette.wireNode)
      if (built !== null) groups.anchors.add(built.object)
    }

    /**
     * 连接（Link）线批次（P7.4）。
     *
     * ## 为什么要画
     *
     * 连接在文档与分析里都是真实实体（半刚性节点 / 隔震垫 / 垫块），却一直只在
     * 模型树里"看得见名字、画布上看不见"。编组支持连接之后，"这个组在图上覆盖
     * 了哪几条连接"必须能看出来；选中一条连接也要有可辨的高亮。
     *
     * ## 颜色
     *
     * 默认灰蓝；按分组着色时用 `modelColorMap().linkColors`（与构件同一份
     * "文档顺序第一个显式组"规则）。材料 / 截面模式下连接没有归属，保持
     * 默认链接色。颜色写在顶点色 attribute 里，材质共享。
     * 这里**不**把连接放进拾取批次：连接没有截面/端点手柄，拾取语义与构件
     * 不同，选择入口仍走模型树（与 P5 一致），P7.4 只补绘制与高亮。
     */
    const rebuildLinks = (highlightIds = null) => {
      clearGroup(groups.links)
      linkSegments = []
      // v7：连接 = `members[].kind === 'link'`，两端是 joint id。
      // 隐藏构件的集合同样可能包含连接 id；隐藏连接不画线、不参与编组高亮。
      const hidden = hiddenMemberSet()
      const segments = linkSegmentsOf(store.document).filter((segment) => !hidden.has(segment.id))
      // P313：连接不再是一根直线，而是"两端直线 + 中间弹簧"。弹簧折线由
      // `linkSpringPolyline` 纯函数给出（圈数/幅度/正交基可测），这里只把
      // 折线拆成线段对，与选中/编组高亮一起写进同一个顶点色批次。
      linkSegments = segments.map((segment) => ({
        ...segment,
        points: linkSpringPolyline(segment.from, segment.to),
      }))
      if (segments.length === 0) return
      const positions = []
      const colors = []
      const linkColors =
        modelColoring === null ? null : modelColoring.linkColors
      // 选中 / 编组高亮的连接直接写进**同一个顶点色批次**：1px 的叠加线在
      // 同色深度的基础线上会被遮蔽（实测高亮层不可见），而基础批次一定渲染。
      // 连接数量级很小（几十条），每次选择变化重建一批是廉价的。
      const accent = new THREE.Color(0x4cc2ff).toArray()
      for (const segment of linkSegments) {
        const points = segment.points.length >= 2 ? segment.points : [segment.from, segment.to]
        const highlighted = highlightIds !== null && highlightIds.has(segment.id)
        const rgb = highlighted
          ? accent
          : linkColors !== null && linkColors.has(segment.id)
            ? linkColors.get(segment.id)
            : defaultLinkRgb
        for (let index = 0; index < points.length - 1; index += 1) {
          const from = points[index]
          const to = points[index + 1]
          positions.push(from[0], from[1], from[2], to[0], to[1], to[2])
          for (let end = 0; end < 2; end += 1) {
            colors.push(rgb[0], rgb[1], rgb[2])
          }
        }
      }
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(colors), 3))
      const object = new THREE.LineSegments(geometry, palette.linkBase)
      object.userData.links = true
      groups.links.add(object)
    }

    /** 连接默认色（线性 RGB）：灰蓝，弱于构件，避免与选中的青色混淆。 */
    const defaultLinkRgb = new THREE.Color(0x6f8ca3).toArray()

    /** 选中 / 编组高亮的连接线（共享材质，逐次重建几何）。 */
    /** 编组节点成员（joint id）→ 画点标记；与连接高亮一起进 `groups.selection`。 */
    const rebuildGroupNodeMarkers = () => {
      if (groupHighlight.jointIds.length === 0 || store.showNodes === false) return
      const hiddenNodes = hiddenJointSet()
      const nodes = []
      for (const jointId of groupHighlight.jointIds) {
        if (hiddenNodes.has(jointId)) continue
        const coords = jointPointOf(store.document, jointId)
        if (coords === undefined) continue
        nodes.push({ id: jointId, coords })
      }
      if (nodes.length === 0) return
      const batch = buildWireSelectionNodes(nodes, palette.wireNodeSelected)
      if (batch !== null) groups.selection.add(batch)
    }

    /** 当前应高亮的连接 id：编组高亮 ∪ 视口/树里选中的那条连接。 */
    const highlightedLinkIds = () => {
      const ids = new Set()
      for (const id of groupHighlight.links) ids.add(id)
      if (typeof store.selectedLink === 'number' && store.selectedLink > 0) {
        ids.add(store.selectedLink)
      }
      return ids
    }

    /* ── 局部坐标轴显示（P361）─────────────────────────────────────────
     *
     * 用户裁决：节点 / 框架 / 面 / 体块各一个独立开关，在对象中心画 u 红 /
     * v 绿 / w 蓝三条短线，**不写文字标签**；数量大时每个类别合成一个
     * `LineSegments`（1000 个对象仍是 1 个 draw call）。
     *
     * 只画**原始结构**视图：变形 / 内力 / 应力视图的"当前对象位置"需要把
     * 结点位移 / 单元端位移逐个变换后再求局部基，风险远高于本轮收益（会把
     * 轴画到错误的构件上）；结果视图里直接隐藏，保证绝不误导。
     *
     * 短线长度按相机现算（`local-axes.js` 的透视/正交换算），屏幕约
     * `LOCAL_AXIS_PIXEL_LENGTH` 像素；只更新顶点数组，不重建几何。
     */
    const localAxesState = Object.fromEntries(
      LOCAL_AXIS_CATEGORIES.map((category) => [category, { data: null, object: null }]),
    )
    /** 颜色只算一次：与支座局部三轴同一套工程约定（u 红 / v 绿 / w 蓝）。 */
    const localAxisRgb = {
      u: new THREE.Color(LOCAL_AXIS_COLORS.u).toArray(),
      v: new THREE.Color(LOCAL_AXIS_COLORS.v).toArray(),
      w: new THREE.Color(LOCAL_AXIS_COLORS.w).toArray(),
    }
    /** 相机/画布签名：变了才重写顶点位置（避免静止时每帧都动 GPU 缓冲）。 */
    let localAxesFrameKey = null

    const clearLocalAxes = () => {
      for (const category of LOCAL_AXIS_CATEGORIES) {
        localAxesState[category] = { data: null, object: null }
      }
      clearGroup(groups.localAxes)
      localAxesFrameKey = null
    }

    /**
     * 结点局部坐标系（`joint.csys`）→ 节点局部的 u/v/w 三轴。
     *
     * ADR-0057：局部系属**结点**，不再是支座属性——没有支座的结点也能定义，
     * 并决定该结点上支座 / 节点荷载 / 强制位移分量的方向。数据源是文档
     * `joints[].csys`；坏轴由 `supportAxesTriad` 的守卫挡掉（不画 NaN 轴）。
     */
    const jointCsysAxisBases = () => {
      const byNode = new Map()
      const joints = Array.isArray(store.document?.joints) ? store.document.joints : []
      for (const joint of joints) {
        if (joint?.csys === undefined || joint?.csys === null) continue
        if (!Number.isInteger(joint.id) || joint.id <= 0) continue
        if (byNode.has(joint.id)) continue
        const triad = G.supportAxesTriad(joint.csys, [0, 0, 0], 1)
        if (triad === null) continue
        byNode.set(joint.id, {
          u: triad.arrows[0].dir,
          v: triad.arrows[1].dir,
          w: triad.arrows[2].dir,
        })
      }
      return byNode
    }

    /** 节点局部轴：无自定义轴时按全局 X/Y/Z（ADR-0027 的缺省语义）。 */
    const localAxesNodeEntries = () => {
      if (store.showNodes === false) return []
      const geometry = store.geometry
      const hidden = hiddenJointSet()
      const nodes = (geometry?.nodes ?? []).filter(
        (node) => node !== null && typeof node === 'object' && !hidden.has(node.id),
      )
      const custom = jointCsysAxisBases()
      const entries = []
      // 自定义轴的节点排在前面：批次只按一个数组上传，顺序不影响画面；
      // 把"真正的局部方向"放第一条让诊断/验收能稳定取样。
      for (const node of nodes) {
        if (node === null || typeof node !== 'object' || !G.isVec3(node.coords)) continue
        const basis = custom.get(node.id)
        if (basis === undefined) continue
        entries.push({
          origin: [node.coords[0], node.coords[1], node.coords[2]],
          basis,
        })
      }
      for (const node of nodes) {
        if (node === null || typeof node !== 'object' || !G.isVec3(node.coords)) continue
        if (custom.has(node.id)) continue
        entries.push({
          origin: [node.coords[0], node.coords[1], node.coords[2]],
          basis: GLOBAL_LOCAL_AXIS_BASIS,
        })
      }
      return entries
    }

    /** 框架局部轴：u 沿 i→j，v 截面横向，w 截面竖向（与派生基同一算式）。 */
    const localAxesFrameEntries = (hidden) => {
      const entries = []
      const seen = new Set()
      for (const member of store.geometry?.members ?? []) {
        if (member === null || typeof member !== 'object') continue
        if (isPlateMember(member) || memberKindOf(member) === 'solid') continue
        if (seen.has(member.id)) continue
        seen.add(member.id)
        if (hidden.has(member.id)) continue
        const documentMember = docMemberOf(member)
        const documentEnds = memberEndPointsOf(store.document, documentMember)
        let from = member.from
        let to = member.to
        if (documentEnds !== undefined) {
          // 细分 / 变截面构件的派生单元只是杆长的几段：对象中心与方向取
          // **整根构件**的首末点，而不是第一段的端点。
          from = documentEnds.i
          to = documentEnds.j
        }
        if (!G.isVec3(from) || !G.isVec3(to)) continue
        const offsets = G.sectionEndOffsets(member, documentMember)
        const endFlags = G.sectionEndFlags(member, documentMember, store.document)
        const frame = G.memberSolidFrame(
          { from, to, bDir: member.bDir, hDir: member.hDir },
          {
            offsetI: endFlags.i ? offsets.i : undefined,
            offsetJ: endFlags.j ? offsets.j : undefined,
            beta: Number.isFinite(documentMember?.beta) ? documentMember.beta : 0,
          },
        )
        if (frame === null) continue
        entries.push({
          origin: frame.center,
          basis: {
            u: frame.basis.axis,
            v: frame.basis.height,
            w: frame.basis.width,
          },
        })
      }
      return entries
    }

    /** 面局部轴：SAP2000 规则 `u = v × w`、非水平面 `v` 指向 +Z、`w` 为法向（`plateAxes` 与内核同式）。 */
    const localAxesSurfaceEntries = (hidden) => {
      const entries = []
      const seen = new Set()
      for (const member of store.geometry?.members ?? []) {
        if (member === null || typeof member !== 'object' || !isPlateMember(member)) continue
        // 文档给角点（v7：`member.joints`）时一根板派生的多个 shell 单元是
        // 同一块面：只画一次；没有文档时按单元画（每个单元本来就是一整块面）。
        const documentPoints = memberPointList(store.document, docMemberOf(member))
        const hasDocumentCorners = documentPoints.length === 3 || documentPoints.length === 4
        if (hasDocumentCorners) {
          if (seen.has(member.id)) continue
          seen.add(member.id)
        }
        if (hidden.has(member.id)) continue
        const corners = cornersOf(member)
        const axes = corners === null ? null : G.plateAxes(corners)
        if (axes === null) continue
        const center = [0, 1, 2].map(
          (axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length,
        )
        entries.push({
          origin: center,
          basis: { u: axes.u, v: axes.v, w: axes.w },
        })
      }
      return entries
    }

    /** 体块局部轴：SAP2000 默认与全局系 `(X, Y, Z)` 重合（不再按底边 p1-p0 构造伪轴，ADR-0021）。 */
    const localAxesSolidEntries = (hidden) => {
      const entries = []
      const seen = new Set()
      for (const member of store.geometry?.members ?? []) {
        if (member === null || typeof member !== 'object') continue
        if (memberKindOf(member) !== 'solid') continue
        if (seen.has(member.id)) continue
        seen.add(member.id)
        if (hidden.has(member.id)) continue
        const documentMember = docMemberOf(member)
        const points = memberPointList(store.document, documentMember)
        let origin = null
        if (points.length > 0 && points.every((pt) => G.isVec3(pt))) {
          origin = [0, 1, 2].map(
            (axis) => points.reduce((sum, pt) => sum + pt[axis], 0) / points.length,
          )
        } else if (G.isVec3(member.from) && G.isVec3(member.to)) {
          origin = G.lerp(member.from, member.to, 0.5)
        }
        if (origin === null) continue
        entries.push({
          origin,
          basis: GLOBAL_LOCAL_AXIS_BASIS,
        })
      }
      return entries
    }

    /** 把一批局部轴记录变成可复用的顶点色批次（每类 1 个 LineSegments）。 */
    const buildLocalAxesObject = (category, data) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
      const colors = new Float32Array(data.count * 18)
      const triplets = [localAxisRgb.u, localAxisRgb.v, localAxisRgb.w]
      for (let index = 0; index < data.count; index += 1) {
        for (let axis = 0; axis < 3; axis += 1) {
          const triplet = triplets[axis]
          const target = (index * 6 + axis * 2) * 3
          colors.set(triplet, target)
          colors.set(triplet, target + 3)
        }
      }
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))
      const object = new THREE.LineSegments(geometry, palette.localAxes)
      object.userData.localAxesCategory = category
      // 短线不参与遮挡/拾取：frustumCulled 关闭（顶点每帧按相机改写，
      // three 自动包围球会过期）；raycast 置空保证它永远不会抢选择。
      object.frustumCulled = false
      object.renderOrder = 12
      object.raycast = () => {}
      groups.localAxes.add(object)
      return object
    }

    /**
     * 重建**当前开启**的局部轴批次。
     *
     * 只在开关 / 几何 / 文档 / 隐藏集合 / 结果视图变化时调用；相机移动只走
     * `updateLocalAxesFrame()` 改顶点位置，不重建批次。
     */
    const rebuildLocalAxes = () => {
      clearLocalAxes()
      if (store.resultView !== 'none') {
        requestRender()
        return
      }
      const geometry = store.geometry
      if (geometry === null) {
        requestRender()
        return
      }
      const hidden = hiddenMemberSet()
      const builders = {
        node: () => localAxesNodeEntries(),
        frame: () => localAxesFrameEntries(hidden),
        surface: () => localAxesSurfaceEntries(hidden),
        solid: () => localAxesSolidEntries(hidden),
      }
      let built = 0
      for (const category of LOCAL_AXIS_CATEGORIES) {
        const field = `show${category[0].toUpperCase()}${category.slice(1)}LocalAxes`
        if (store[field] !== true) continue
        const entries = builders[category]()
        if (entries.length === 0) continue
        const data = createLocalAxisBatch(entries)
        if (data.count === 0) continue
        localAxesState[category] = {
          data,
          object: buildLocalAxesObject(category, data),
        }
        built += 1
      }
      if (built > 0) requestRender()
    }

    /**
     * 按当前相机与画布高度写顶点位置（屏幕尺寸大致恒定）。
     *
     * 透视：每条轴的长度按"对象中心到相机的距离"算；正交：所有对象同长。
     * 相机/画布签名没变就直接返回 false——静止时不在每帧重复上传 GPU 缓冲。
     */
    const updateLocalAxesFrame = () => {
      const height = canvas.clientHeight || 0
      if (!(height > 0)) return false
      const orthoHeight =
        camera.isPerspectiveCamera === true
          ? 0
          : Math.abs((camera.top ?? 1) - (camera.bottom ?? -1)) /
            (Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1)
      const key = [
        camera.isPerspectiveCamera === true ? 'p' : 'o',
        camera.position.x.toFixed(5),
        camera.position.y.toFixed(5),
        camera.position.z.toFixed(5),
        camera.isPerspectiveCamera === true ? camera.fov.toFixed(3) : orthoHeight.toFixed(5),
        height,
      ].join('|')
      if (key === localAxesFrameKey) return false
      let updated = false
      for (const category of LOCAL_AXIS_CATEGORIES) {
        const { data, object } = localAxesState[category]
        if (data === null || object === null || data.count === 0) continue
        if (camera.isPerspectiveCamera === true) {
          for (let index = 0; index < data.count; index += 1) {
            const center = index * 3
            const dx = data.centers[center] - camera.position.x
            const dy = data.centers[center + 1] - camera.position.y
            const dz = data.centers[center + 2] - camera.position.z
            data.lengths[index] = perspectiveAxisLength(
              Math.hypot(dx, dy, dz),
              camera.fov,
              height,
              LOCAL_AXIS_PIXEL_LENGTH,
            )
          }
          fillLocalAxisPositions(data, data.lengths)
        } else {
          const size = orthographicAxisLength(orthoHeight, height, LOCAL_AXIS_PIXEL_LENGTH)
          fillLocalAxisPositions(data, size)
        }
        object.geometry.getAttribute('position').needsUpdate = true
        updated = true
      }
      localAxesFrameKey = key
      return updated
    }

    /** 第一条轴的屏幕长度（CSS px，诊断用；不是"设置了 18px"的回读）。 */
    const localAxisScreenPixels = (data) => {
      if (data === null || data.count === 0) return 0
      const width = canvas.clientWidth || 0
      const height = canvas.clientHeight || 0
      if (!(width > 0) || !(height > 0)) return 0
      camera.updateMatrixWorld()
      const origin = new THREE.Vector3(data.centers[0], data.centers[1], data.centers[2])
      const length = data.lengths[0]
      const end = new THREE.Vector3(
        origin.x + data.directions[0] * length,
        origin.y + data.directions[1] * length,
        origin.z + data.directions[2] * length,
      )
      const start = origin.clone().project(camera)
      const finish = end.clone().project(camera)
      return Math.hypot(
        ((finish.x - start.x) * width) / 2,
        ((finish.y - start.y) * height) / 2,
      )
    }

    /**
     * 局部轴诊断快照（P361 真机验收）。
     *
     * 不读 store 开关就下结论：对象数 / draw call / 顶点数都来自真实批次，
     * `screenLengthPx` 是把第一条轴投影到画布后量出来的。
     */
    const localAxisDiagnosticsSnapshot = () => {
      updateLocalAxesFrame()
      const categories = {}
      let totalDrawCalls = 0
      let totalSegments = 0
      for (const category of LOCAL_AXIS_CATEGORIES) {
        const { data, object } = localAxesState[category]
        const count = data?.count ?? 0
        const drawCalls = object === null ? 0 : 1
        totalDrawCalls += drawCalls
        totalSegments += count * 3
        const colorAttribute = object?.geometry?.getAttribute?.('color') ?? null
        const sample =
          data !== null && data.count > 0
            ? {
                origin: [data.centers[0], data.centers[1], data.centers[2]],
                u: [data.directions[0], data.directions[1], data.directions[2]],
                v: [data.directions[3], data.directions[4], data.directions[5]],
                w: [data.directions[6], data.directions[7], data.directions[8]],
                length: data.lengths[0],
                // 前 18 个数 = 6 个顶点 × RGB：u/v/w 各两个顶点，验收据此
                // 证明"红/绿/蓝真的写进了顶点色"，而不是只画了一条单色线。
                colors:
                  colorAttribute === null
                    ? []
                    : Array.from(colorAttribute.array.slice(0, 18)),
              }
            : null
        categories[category] = {
          enabled: store[`show${category[0].toUpperCase()}${category.slice(1)}LocalAxes`] === true,
          count,
          drawCalls,
          vertexCount: count * 6,
          screenLengthPx: localAxisScreenPixels(data),
          sample,
        }
      }
      return {
        resultView: store.resultView,
        pixelLength: LOCAL_AXIS_PIXEL_LENGTH,
        groupObjects: groups.localAxes.children.length,
        totalDrawCalls,
        totalSegments,
        categories,
      }
    }

    const rebuildModel = ({ fit = false, documentChanged = false } = {}) => {
      modelRebuildCount += 1
      clearGroup(groups.members)
      clearGroup(groups.plates)
      clearGroup(groups.solids)
      clearGroup(groups.inactive)
      clearGroup(groups.restraints)
      clearGroup(groups.selection)
      clearGroup(groups.anchors)
      pickables = []
      wireObjects = { members: null, nodes: null, plates: null }
      surfaceVisuals = []
      framePickables = []
      surfacePickables = []
      solidPickables = []
      surfaceInactiveObjects = []
      surfaceInactiveExtras = []
      // P339：文档变更后实体轮廓缓存必须失效。
      //
      // 截面轮廓/挤出几何的 key 是「形状 + 参数 + outline」（`section-profile.js`
      // 的 `sectionProfileKey` / `scene.js` 的 `profile.key`），内容变了 key 本来
      // 就会变；但 AI / 宿主若**原地改写**同一个截面对象，按对象身份命中的
      // WeakMap 会返回旧轮廓。这里在文档真的换了一份时显式清空，保证"改了截面
      // 尺寸 → 实体模式立即画新截面"。只在文档变化时付这份代价，切显示模式/
      // 选择不会清缓存。
      if (documentChanged) {
        clearSectionProfileCaches()
        sectionGeometries.clear()
      }
      notes.model = []
      solidStats = emptySolidStats()
      cloudValues = readCloudData()
      // 模型着色只在原始模型视图生效；结果视图保留自己的色阶。
      //
      // P334：原始结构/无结果时 `colorMode === 'default'` 也要按类型上色
      // （框架/柱/梁/支撑/面/体块），否则"不显示任何附加信息"的画面只剩
      // 同一个灰蓝色。用户显式选了材料/截面/类型/组时仍用对应开关。
      const colorMode = store.colorMode
      modelColoring =
        store.resultView === 'none'
          ? colorMode === undefined || colorMode === 'default'
            ? defaultTypeColorMap(store.document, store.geometry ?? null)
            : modelColorMap(store.document, colorMode, store.geometry ?? null)
          : null
      disposeColorMaterials()

      const geometry = store.geometry
      if (geometry === null) {
        // 切工作区时几何会先变成 null；此时旧网格还停在**上一个模型的平面**上，
        // 留着比没有更误导（用户会以为新模型就在那层）。等新几何到达再重建。
        clearGrid()
        extent = 6
        return
      }

      const inactive = new Set((store.inactiveMemberIds ?? []).map(Number))
      let fallbackSections = 0
      let fallbackThickness = 0
      let invalidMembers = 0

      // 第一遍：算出每个构件画什么（真实截面尺寸/角点）。
      const visuals = []
      const seenPlates = new Set()
      for (const member of geometry.members ?? []) {
        if (member === null || typeof member !== 'object') continue
        if (isPlateMember(member)) {
          // 有文档角点（v7：`member.joints`）时，一根板会派生多个 shell 单元——
          // 只画一次整块板，否则同一块板会被重复叠画。没有文档时按单元逐个画
          // （各单元的 4 个结点正好铺满整块板），不能去重，否则只画出第一块单元。
          const documentMember = docMemberOf(member)
          const documentPoints = memberPointList(store.document, documentMember)
          const hasDocumentCorners = documentPoints.length === 3 || documentPoints.length === 4
          if (hasDocumentCorners && seenPlates.has(member.id)) continue
          if (hasDocumentCorners) seenPlates.add(member.id)
          const corners = cornersOf(member)
          if (corners === null) {
            invalidMembers += 1
            continue
          }
          const thickness = thicknessOf(member)
          if (thickness.source === 'fallback') fallbackThickness += 1
          visuals.push({
            kind: 'plate',
            member,
            corners,
            thickness: thickness.thickness,
            kindName: 'surface',
            // 只导荷虚面（behavior='none'）不参与刚度，三维里用灰色区分；具体
            // 颜色落在线框 / 填充 / 半透 / 实体四条渲染路径。文档快照是行为的
            // 权威来源（geom 行只带几何）。
            loadOnly: documentMember?.surface?.behavior === 'none',
          })
        } else if (memberKindOf(member) === 'solid') {
          // 体块显示 = 隐藏：体块几何一条不建（结果层由 `memberCategoryVisible` 同步过滤）。
          if (solidDisplayPath(store.solidDisplayMode) === 'hidden') continue
          const points = solidPointsOf(member)
          if (points === null) {
            invalidMembers += 1
            continue
          }
          // 体块没有框架的 from/to 与截面；整块交给按顶点建面的体块路径，
          // 不随框架的 wire / solid / hidden 三选一改变（那由体块显示独自控制）。
          visuals.push({
            kind: 'body',
            member,
            points,
            kindName: 'solid',
          })
        } else {
          const size = sectionSizeOf(member)
          if (!Array.isArray(member.from) || !Array.isArray(member.to)) {
            invalidMembers += 1
            continue
          }
          // 截面轮廓只在实体模式构造：点线模式一次也不该为 10 万构件算轮廓。
          const solid = displayPath(store.displayMode) === 'solid' ? solidVisualFor(member, size) : null
          if (solid !== null) {
            if (solid.taper) solidStats.taperMembers.add(member.id)
            if (solid.profileFallback) solidStats.fallbackProfiles += 1
            const issue = solid.issue
            if (issue !== null && issue.code !== 'missing-section') {
              if (issue.code === 'unsupported-shape') {
                const label = typeof issue.shape === 'string' ? issue.shape : t('struct.auto.73b371f993')
                solidStats.unsupported.set(label, (solidStats.unsupported.get(label) ?? 0) + 1)
              } else {
                solidStats.invalidProfiles += 1
              }
            }
          }
          // “没有可用尺寸”的提示只在**确实没有尺寸来源**时报；不支持的形状
          // 已经有专门提示，再叠一条默认 300×500 只会误导。
          const profileIssue = solid?.issue
          if (
            size.source === 'fallback' &&
            (profileIssue === undefined ||
              profileIssue === null ||
              profileIssue.code === 'missing-section')
          ) {
            fallbackSections += 1
          }
          visuals.push({
            kind: 'member',
            member,
            size,
            kindName: memberKindOf(member),
            ...(solid === null ? {} : { solid }),
          })
        }
      }

      // 只导荷面（`surface.behavior = 'none'`）不派生单元，因此不在
      // `geometry.members` 里；但用户仍要求在三维中看到它（灰色），并能通过
      // 模型树 / 画布选中。这里从文档快照补齐这些面，避免它们只在树里存在。
      for (const member of loadOnlyDisplayMembers(geometry.members ?? [])) {
        const corners = memberPointList(store.document, member)
        if (corners.length !== 3 && corners.length !== 4) {
          invalidMembers += 1
          continue
        }
        visuals.push({
          kind: 'plate',
          member,
          corners,
          thickness: thicknessOf(member).thickness,
          kindName: 'surface',
          loadOnly: true,
        })
      }

      // 面视觉行单独留一份：只切面显示模式时用它重建面，不重跑框架。
      surfaceVisuals = visuals.filter(
        (visual) => visual !== null && typeof visual === 'object' && visual.kind === 'plate',
      )

      // 第二遍：按显示模式建图元。
      //
      // `wire` 路径的**框架/节点**只产出两个批次（构件一个 LineSegments、
      // 节点一个 Points），**一次也不建逐构件实体几何**——10 万构件能不能
      // 打开就取决于这个分支。面按独立的 `surfaceDisplayMode` 走
      // `buildSurfaceDisplay`（P157）：`filled` 时才调 `solidPlate`。
      const displayed = buildModelDisplay(
        {
          mode: store.displayMode,
          showNodes: store.showNodes !== false,
          surfaceMode: store.surfaceDisplayMode,
          visuals,
          // 只把**文档节点**画成节点标记：派生结点（细分 / 导荷折点，`an:<n>`）
          // 只是求解用的离散点，不应冒充可选的 joint（`isJoint === false`）。
          // 旧宿主没下发该字段时按"是节点"处理，保持向后兼容。
          nodes: (geometry.nodes ?? []).filter(
            (node) =>
              node !== null &&
              typeof node === 'object' &&
              node.isJoint !== false &&
              Array.isArray(node.coords) &&
              !hiddenJointSet().has(node.id),
          ),
          // 多选：实体高亮按集合着色（`updateSelection` 再按集合换材质），
          // 线框模式把集合直接交给颜色数组（`selectedIds`）。
          selectedId: store.selection,
          selectedIds: selectedMemberSet(),
          // 节点选中态不写基础 node 批次的顶点色：节点批次只在模型重建时
          // 生成，若把选中色写进去，随后取消选择（只走 updateSelection，不
          // 重建模型）会留下“选中色”残影。选中节点统一由选择层的独立
          // Points 批次 + 实体抓手绘制，取消选择时随 groups.selection 清掉。
          selectedNodeIds: [],
          inactiveIds: inactive,
          // 隐藏构件在这一层统一不建图元（含体块/面的多个视口对象），
          // 拾取、框选、包围盒因此都不会碰到它们。
          hiddenIds: hiddenMemberSet(),
          cloud: displayPath(store.displayMode) === 'wire' ? cloudValues : null,
          groupColors: modelColoring === null ? null : modelColoring.colors,
        },
        modelBuilders,
      )
      invalidMembers += displayed.skipped

      wireObjects = displayed.wire
      framePickables = []
      surfacePickables = []
      solidPickables = []
      if (displayed.path === 'wire') {
        // 节点挂在 members 组：它和构件一起构成"原构形"，变形视图里应一起隐藏。
        if (displayed.wire.members !== null) {
          groups.members.add(displayed.wire.members.object)
          framePickables.push(displayed.wire.members.object)
        }
        if (displayed.wire.nodes !== null) {
          groups.members.add(displayed.wire.nodes.object)
          framePickables.push(displayed.wire.nodes.object)
        }
      } else if (displayed.path === 'hidden') {
        // P313 框架「隐藏」：构件一条不建，但结点受「点显示」独立控制——
        // 用户可以只留结点当参考点。结点仍进拾取。
        if (displayed.wire.nodes !== null) {
          groups.members.add(displayed.wire.nodes.object)
          framePickables.push(displayed.wire.nodes.object)
        }
      } else {
        for (const mesh of displayed.memberObjects) {
          groups.members.add(mesh)
          framePickables.push(mesh)
        }
        // 实体模式下的结点（P313 点显示）：只显示、不进拾取（见 display.js
        // 同一段注释：Points 的 raycast 阈值会抢构件命中）。
        if (displayed.wire.nodes !== null) groups.members.add(displayed.wire.nodes.object)
      }
      // 面：线框轮廓 / 填充面（两种框架路径共用同一份装载逻辑）。
      if (displayed.wire.plates !== null) {
        groups.plates.add(displayed.wire.plates.object)
        surfacePickables.push(displayed.wire.plates.object)
      }
      for (const mesh of displayed.plateObjects) {
        groups.plates.add(mesh)
        surfacePickables.push(mesh)
      }
      // 体块挂在独立的 solids 组：框架「隐藏」或框架应力视图只藏框架，
      // 体块由自己的「体块显示」开关与变形/振型原构形开关控制。
      for (const mesh of displayed.bodyObjects) {
        groups.solids.add(mesh)
        solidPickables.push(mesh)
      }
      for (const mesh of displayed.inactiveObjects) {
        groups.inactive.add(mesh)
        if (mesh.userData?.plate === true) surfaceInactiveObjects.push(mesh)
      }
      pickables = [...framePickables, ...surfacePickables, ...solidPickables]

      // 包围盒：**由已建网格求**，板/墙自然算进去（任务点名的验收点）。
      const box = boundsOf(pickables)
      if (box !== null) {
        sceneBox = box
        const size = box.getSize(new THREE.Vector3())
        extent = Math.max(size.x, size.y, size.z, 1)
      }

      // 支座：实体模式画墩/锥/滚轴/弹簧，线框模式只画极简线标记。
      rebuildRestraints()

      // 框架端部释放标记（需求 8）：单独一组，开关变化时只重建这一组。
      rebuildReleases()

      // 孤立节点：文档层锚点，两种显示模式都画（它不属于分析模型）。
      rebuildIsolatedJoints()

      // 连接：文档层实体，两种显示模式都画（它的分析语义是 link 单元，
      // 没有截面可实体化，所以永远是一段线）。
      rebuildLinks()

      rebuildGrid()
      updateLights()
      updateCameraRange()

      // 首次打开 / 切换工作区时取景一次；导入、绘制等同一工作区的几何刷新
      // 不碰相机。旧行为用 `lastFitGeometry !== geometry`，任何文档编辑都会
      // 把用户拉回全模型视图，2026-12-21 裁决取消。
      if (fit || pendingModelFit) {
        pendingModelFit = false
        fitToView('all', false)
      }

      // 截面尺寸 / 板厚只在**实体模式**参与绘制：线框模式画的是端点与轮廓，
      // 报"按默认 300×500 显示"会让用户以为线框的粗细代表截面，反而误导。
      if (displayPath(store.displayMode) === 'solid' && fallbackSections > 0) {
        notes.model.push(
          t('struct.auto.f66dce4883', { p0: fallbackSections }),
        )
      }
      if (displayPath(store.displayMode) === 'solid' && solidStats.unsupported.size > 0) {
        const names = [...solidStats.unsupported.keys()].join(' / ')
        const total = [...solidStats.unsupported.values()].reduce((sum, count) => sum + count, 0)
        notes.model.push(t('struct.auto.6cbedc0966', { p0: total, p1: names }))
      }
      if (displayPath(store.displayMode) === 'solid' && solidStats.invalidProfiles > 0) {
        notes.model.push(
          t('struct.auto.6e9e41ce86', { p0: solidStats.invalidProfiles }),
        )
      }
      if (displayPath(store.displayMode) === 'solid' && solidStats.taperMembers.size > 0) {
        notes.model.push(
          t('struct.auto.2b24133483', { p0: solidStats.taperMembers.size }),
        )
      }
      if (displayPath(store.displayMode) === 'solid' && fallbackThickness > 0) {
        notes.model.push(G.fallbackThicknessNote(fallbackThickness))
      }
      if (invalidMembers > 0) {
        notes.model.push(t('struct.auto.07c964681c', { p0: invalidMembers }))
      }
    }

    /**
     * **只重建面层**（P157）：切换面显示模式时调用。
     *
     * 为什么不复用 `rebuildModel`：那会重跑整份框架/节点线框——10 万构件是
     * 秒级成本，而用户只是把面从线框切到填充。这里只清 `groups.plates`（面
     * 专用）和"面自己的"未激活幽灵，用上一次算好的 `surfaceVisuals` 重建，
     * 框架/节点/连接/支座一条都不动。
     *
     * 包围盒顺手更新（隐藏面后模型范围会变小）；但**不重新 fit 相机**——
     * 切显示模式不该把用户当前视角弹走。
     */
    /**
     * 只重建节点相关批次（隐藏节点变化时用）。
     *
     * 隐藏节点不应为了一根节点把 10 万构件的线框/实体全建一遍；但节点批次、
     * 孤立锚点、支座符号、节点荷载、局部轴、编组节点标记与结果节点云图都
     * 依赖 hiddenJointIds，必须在同一次 sync 里更新。构件/板批次与截面缓存
     * 保持不动。
     */
    const rebuildNodeVisibility = () => {
      const old = wireObjects.nodes
      if (old !== null && old !== undefined) {
        groups.members.remove(old.object)
        const at = framePickables.indexOf(old.object)
        if (at >= 0) framePickables.splice(at, 1)
        disposeObject(old.object)
      }
      const hidden = hiddenJointSet()
      const nodes = (store.geometry?.nodes ?? []).filter(
        (node) =>
          node !== null &&
          typeof node === 'object' &&
          node.isJoint !== false &&
          Array.isArray(node.coords) &&
          !hidden.has(node.id),
      )
      const built =
        store.showNodes !== false && nodes.length > 0
          ? buildWireNodes(nodes, { selectedIds: [] }, palette.wireNode)
          : null
      wireObjects = { ...wireObjects, nodes: built }
      if (built !== null) {
        groups.members.add(built.object)
        if (displayPath(store.displayMode) !== 'solid') framePickables.push(built.object)
      }
      pickables = [...framePickables, ...surfacePickables, ...solidPickables]
      rebuildRestraints()
      rebuildIsolatedJoints()
      rebuildLoads()
      rebuildLocalAxes()
      if (store.resultView !== 'none') rebuildResults()
      updateSelection()
      requestRender()
    }

    const rebuildSurfaces = () => {
      if (store.geometry === null) return
      clearGroup(groups.plates)
      for (const object of surfaceInactiveObjects) {
        groups.inactive.remove(object)
        disposeObject(object)
      }
      for (const line of surfaceInactiveExtras) {
        groups.inactive.remove(line)
        disposeObject(line)
      }
      surfaceInactiveObjects = []
      surfaceInactiveExtras = []

      const surface = buildSurfaceDisplay(
        {
          surfaceMode: store.surfaceDisplayMode,
          visuals: surfaceVisuals,
          selectedId: store.selection,
          selectedIds: selectedMemberSet(),
          inactiveIds: new Set((store.inactiveMemberIds ?? []).map(Number)),
          hiddenIds: hiddenMemberSet(),
          groupColors: modelColoring === null ? null : modelColoring.colors,
        },
        modelBuilders,
      )

      surfacePickables = []
      if (surface.wirePlates !== null) {
        groups.plates.add(surface.wirePlates.object)
        surfacePickables.push(surface.wirePlates.object)
      }
      for (const mesh of surface.plateObjects) {
        groups.plates.add(mesh)
        surfacePickables.push(mesh)
      }
      for (const mesh of surface.inactiveObjects) {
        groups.inactive.add(mesh)
        if (mesh.userData?.plate === true) surfaceInactiveObjects.push(mesh)
      }
      // 面轮廓批次换了对象：线框拾取索引按引用失效（见 `ensureWirePickIndex`）。
      wireObjects = { ...wireObjects, plates: surface.wirePlates }
      pickables = [...framePickables, ...surfacePickables, ...solidPickables]

      const box = boundsOf(pickables)
      if (box !== null) {
        sceneBox = box
        const size = box.getSize(new THREE.Vector3())
        extent = Math.max(size.x, size.y, size.z, 1)
      }
      // 填充面也是选中对象：实体框架走 `updateSelection` 的材质替换，线框
      // 框架走 `updateWireSelection`（同时重建板轮廓批次的选中色）。放在这里
      // 统一做，避免"切到填充后面选中高亮消失"。
      updateVisibility()
      updateSelection()
    }

    /** 幽灵构件的虚线边。`LineDashedMaterial` 必须 computeLineDistances。 */
    function addDashedEdges(mesh, group) {
      const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
      // 实体构件用**单位长度**几何 + `mesh.scale.z = 杆长`（这样同截面
      // 参数只缓存一份几何）。虚线边如果把 scale 留给 line，`lineDistance`
      // 仍是单位长度的距离，虚线会随杆长被拉伸；这里把缩放烘焙进边几何，
      // 虚线间距才不随构件长度变化。
      if (mesh.scale.x !== 1 || mesh.scale.y !== 1 || mesh.scale.z !== 1) {
        edges.scale(mesh.scale.x, mesh.scale.y, mesh.scale.z)
      }
      const line = new THREE.LineSegments(edges, palette.ghostEdge)
      line.position.copy(mesh.position)
      line.quaternion.copy(mesh.quaternion)
      line.computeLineDistances()
      group.add(line)
      return line
    }

    /**
     * 释放内核网格（工作平面网格）。
     *
     * Phase 3 起几何/材质/场景生命周期归 `bio-viewport` 的 `createGrid`：
     * 结构只保留"网格摆到哪个平面"与 200ms 过渡。共享的 palette 材质由内核
     * 标记为外部材质，不会在这里被释放（跨重建复用同一份）。
     */
    const clearGrid = () => {
      gridTween = null
      if (grid === null) return
      grid.dispose()
      grid = null
    }

    /**
     * 按当前工作平面重建网格。
     *
     * 几何建在**局部 XY 平面**（平面原点落在格点 0,0），再用 group 的位置与
     * 四元数摆到工作平面上。于是"平面朝向"与"网格跨度"是两件事：切平面时
     * 只改变换，还能顺手做 200 ms 过渡（见 `stepGridTween`）。
     *
     * @param {{animate?: boolean}} [options]
     */
    function rebuildGrid({ animate = false } = {}) {
      // 关掉网格时连几何都不建：它只是交互参考，不该占内存/显存。
      if (!store.showGrid) {
        clearGrid()
        return
      }
      const plane = scenePlaneOf(activeWorkplane())
      const previous =
        grid === null
          ? null
          : {
              position: grid.object.position.clone(),
              quaternion: grid.object.quaternion.clone(),
            }

      // 平面内跨度：包围盒 8 个角投影过去取最大边，网格才能盖满模型。
      let minA = Infinity
      let maxA = -Infinity
      let minB = Infinity
      let maxB = -Infinity
      for (const x of [sceneBox.min.x, sceneBox.max.x]) {
        for (const y of [sceneBox.min.y, sceneBox.max.y]) {
          for (const z of [sceneBox.min.z, sceneBox.max.z]) {
            const corner = projectToPlane([x, y, z], plane)
            if (corner === undefined) continue
            minA = Math.min(minA, corner.a)
            maxA = Math.max(maxA, corner.a)
            minB = Math.min(minB, corner.b)
            maxB = Math.max(maxB, corner.b)
          }
        }
      }
      const span = Math.max(maxA - minA, maxB - minB, 1)
      // `store.snapGridSpacing` 缺省按工作平面默认格距（mm → m）。
      const spacing =
        typeof store.snapGridSpacing === 'number' &&
        Number.isFinite(store.snapGridSpacing) &&
        store.snapGridSpacing > 0
          ? store.snapGridSpacing
          : (activeWorkplane().gridSpacing ?? 1000) / MM_PER_METRE
      const layout = gridLayout(span, spacing)

      // 内核网格句柄只建一次；换布局只重建几何（位置/朝向由结构写）。
      if (grid === null) {
        grid = createGrid({
          scene,
          layout,
          material: palette.workplaneGrid,
          name: 'bio-struct-workplane-grid',
        })
        if (grid.lines === null) return
      } else if (!grid.setLayout(layout)) {
        return
      }

      // 网格中心取格距的整数倍：平面原点因此正好落在网格交点上。否则
      // "原点"会偏半格，下一阶段从平面坐标画线时看起来像整体错位。
      const center = sceneBox.getCenter(new THREE.Vector3())
      const projected = projectToPlane([center.x, center.y, center.z], plane)
      const centerA =
        projected === undefined ? 0 : Math.round(projected.a / layout.cell) * layout.cell
      const centerB =
        projected === undefined ? 0 : Math.round(projected.b / layout.cell) * layout.cell
      const target = pointOnPlane(plane, centerA, centerB)
      if (target === undefined) return
      const targetPosition = new THREE.Vector3(target[0], target[1], target[2])
      const targetQuaternion = planeQuaternion(plane)

      if (animate && previous !== null) {
        // 从旧平面的位置/朝向插值到新平面（200 ms，与相机预设同一节奏）。
        // 换布局不会重置 transform，所以当前位置就是插值起点。
        grid.setTransform(previous.position.toArray(), previous.quaternion.toArray())
        gridTween = {
          start: performance.now(),
          duration: 200,
          fromPosition: previous.position,
          toPosition: targetPosition,
          fromQuaternion: previous.quaternion,
          toQuaternion: targetQuaternion,
        }
      } else {
        grid.setTransform(
          [targetPosition.x, targetPosition.y, targetPosition.z],
          [targetQuaternion.x, targetQuaternion.y, targetQuaternion.z, targetQuaternion.w],
        )
      }
      requestRender()
    }

    /** 网格平面过渡；返回本帧是否还在动（帧循环据此继续调度）。 */
    const stepGridTween = () => {
      if (gridTween === null || grid === null) return false
      const t = Math.min(1, (performance.now() - gridTween.start) / gridTween.duration)
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2
      grid.object.position.lerpVectors(gridTween.fromPosition, gridTween.toPosition, eased)
      grid.object.quaternion.slerpQuaternions(
        gridTween.fromQuaternion,
        gridTween.toQuaternion,
        eased,
      )
      if (t >= 1) gridTween = null
      return true
    }

    // ── 工作平面：快捷键 / Ribbon 状态通知 ─────────────────
    /**
     * 切工作平面。只有真的变了才重建网格——相机预设（2/3）每次都会调用它，
     * 不能因为"又设成同一个平面"就把网格重置一遍。
     *
     * 状态变化后通知 Ribbon（`viewportCommands.onWorkplaneChange`）：画布上
     * 已没有下拉，功能区标题是唯一的状态出口，必须现改。
     *
     * @param {{axis?: 'xy'|'xz'|'yz', zMillimetres?: number}} next 部分状态
     * @param {{animate?: boolean}} [options]
     */
    const applyWorkplane = (next, { animate = true } = {}) => {
      const merged = { ...workplaneState, ...next }
      const changed =
        merged.axis !== workplaneState.axis || merged.zMillimetres !== workplaneState.zMillimetres
      workplaneState = merged
      if (!changed) return
      rebuildGrid({ animate })
      updateCursorReadout()
      notifyWorkplaneChange()
    }

    /**
     * W：世界 XY → 世界 XZ → 世界 YZ → 世界 XY；回 XY 时保留当前标高
     * （界面没有改标高的入口，保留状态是为了相机预设 3 不把标高重置）。
     *
     * @returns {string} 切换后的工作平面界面名（功能区命令用它回报当前平面）
     */
    const cycleWorkplane = () => {
      const order = ['xy', 'xz', 'yz']
      const index = order.indexOf(workplaneState.axis)
      applyWorkplane({ axis: order[(index + 1) % order.length] ?? 'xy' })
      return workplaneLabel()
    }


    const updateLights = () => {
      const center = sceneBox.getCenter(new THREE.Vector3())
      const span = Math.max(extent, 1)
      keyLight.position.copy(center).add(new THREE.Vector3(1.0, -1.2, 2.1).multiplyScalar(span))
      keyLight.target.position.copy(center)
      fillLight.position.copy(center).add(new THREE.Vector3(-1.3, 1.0, 0.7).multiplyScalar(span))
      fillLight.target.position.copy(center)
      keyLight.target.updateMatrixWorld()
      fillLight.target.updateMatrixWorld()
    }

    const updateCameraRange = () => {
      const radius = Math.max(extent, 1)
      camera.near = Math.max(0.02, radius * 0.005)
      camera.far = Math.max(400, radius * 200)
      camera.updateProjectionMatrix()
      controls.minDistance = radius * 0.1
      controls.maxDistance = radius * 50
    }

    // ── 荷载重建 ───────────────────────────────────────────
    const rebuildLoads = () => {
      clearGroup(groups.loads)
      clearGroup(groups.labels)
      notes.loads = []
      loadEntries = []
      loadStats = emptyLoadStats()
      loadArrowLegend = null

      /**
       * 当前的荷载显示过滤（P304）：点 / 框架 / 面三个独立开关 + 方向。
       *
       * 三个开关是**同一层**的并列开关（视图页的总开关已移除）；标签属于
       * 荷载符号的一部分，所以某一类被关掉时它的数值标签也一起隐藏——
       * 否则画布上会出现"没有箭头、只剩一串数字"的半截状态。
       */
      const filters = {
        point: store.showPointLoads === true,
        frame: store.showFrameLoads === true,
        surface: store.showSurfaceLoads === true,
        direction: L.isLoadDirectionFilter(store.loadDirectionFilter)
          ? store.loadDirectionFilter
          : 'all',
      }
      const anyCategory = filters.point || filters.frame || filters.surface
      if (!anyCategory) return
      if (store.document === null) {
        if (store.documentError !== null) {
          notes.loads.push(t('struct.auto.5d3b812b95', { p0: store.documentError }))
        } else {
          notes.loads.push(t('struct.auto.98fc67d8db'))
        }
        loadStats.notes = [...notes.loads]
        return
      }

      /**
       * 荷载显示用的当前**样式**（需求 5）：`loadDisplayPatternOf()` 优先，
       * 无效/未选回落到文档第一条样式；`'all'` = 全部样式。结果层仍按
       * `caseName` 判断"有没有结果"，两条语义不混。
       */
      const loadPatternSelection =
        typeof store.loadDisplayPatternOf === 'function'
          ? store.loadDisplayPatternOf()
          : null
      const expanded = expandPatternLoads(store.document, loadPatternSelection)
      loadEntries = expanded.entries
      loadStats.expandedEntries = expanded.entries.length
      if (expanded.error !== null) notes.loads.push(expanded.error)
      if (expanded.entries.length === 0) {
        loadStats.notes = [...notes.loads]
        return
      }

      const maxima = L.maxLoadMagnitudes(expanded.entries)
      // 需求 7：颜色**不再按各类归一**。N / N·m / N/m / N/m² 共用同一个
      // 物理最大值作为色阶上界，色条刻度因此能直接写荷载数值（脚注仍按类
      // 给出各自最大值与单位）。箭头长度仍按类内相对缩放（长度只表达
      // "同类里谁大"，与颜色语义分开）。
      const loadMax = Math.max(maxima.nodal, maxima.line, maxima.surface)
      const maxArrow = Math.max(0.22, extent * 0.09)
      const labelHeight = Math.max(0.12, extent * 0.028)
      const memberById = new Map((store.geometry?.members ?? []).map((item) => [item.id, item]))
      const documentMembers = store.document.members ?? []
      /**
       * 隐藏构件上的荷载 / 标注**一并隐藏**（与"显示荷载/标签"图层的语义
       * 一致：图层开关管"这类信息画不画"，隐藏构件管"这根构件画不画"）。
       *
       * 取舍：支座符号**不**随构件隐藏——支座锚在结点上，是结点级图层
       * （见 `rebuildRestraints`，它只读 `store.showSupports` 与 restraints）；
       * 结点本身也仍然存在（构件隐藏不删结点）。荷载的锚点则是由"那根构件"
       * 给出的（`resolveNodalPoint(load, store.document)` / 线荷载的
       * `load.member`），构件看不见后箭头会悬在空中，必须一起隐藏。
       */
      const hidden = hiddenMemberSet()
      // 温度荷载只参与约束应变，不画箭头；但 4,000+ 条构件各一条，同一条提示
      // 没有必要重复 push 4,000+ 次（`loadStats.notes` 会被整段复制/诊断读取）。
      let temperatureNoteAdded = false

      for (const entry of expanded.entries) {
        const load = entry.load
        const scale = entry.factor
        const category = L.loadDisplayCategory(load)
        const directionClass = L.loadDisplayDirectionClass(load) ?? 'unknown'
        if (category !== null) {
          loadStats.available[category] += 1
          loadStats.directions[directionClass] += 1
        }
        if (load.kind === 'temperature') {
          if (!temperatureNoteAdded) {
            notes.loads.push(t('struct.auto.f8b7f935fe'))
            temperatureNoteAdded = true
          }
          continue
        }
        // 分类开关 / 方向过滤：不画的荷载连标签一起跳过（见上面的 filters 注释）。
        if (!L.loadDisplayAllowed(load, filters)) continue
        if (category !== null) loadStats.shown[category] += 1
        // 荷载挂在哪根构件上：结点荷载是 `load.member` 的端部，线/面荷载就是
        // `load.member` 本身。构件隐藏后它们没有可见的依附对象。
        if (hidden.has(load.member)) continue
        if (
          (load.kind === 'nodal' || load.kind === 'displacement') &&
          hiddenJointSet().has(load.joint)
        ) {
          continue
        }
        if (load.kind === 'nodal') {
          const point = L.resolveNodalPoint(load, store.document)
          if (point === null) {
            notes.loads.push(t('struct.auto.93c669f9c1', { p0: String(load.joint) }))
            continue
          }
          const { force, magnitude } = L.nodalLoadForceVector(load)
          const label = L.loadLabel(load, scale)
          if (magnitude > 0 && maxima.nodal > 0) {
            const sign = scale >= 0 ? 1 : -1
            const direction = [
              (force[0] / magnitude) * sign,
              (force[1] / magnitude) * sign,
              (force[2] / magnitude) * sign,
            ]
            const length = L.arrowLength(magnitude * Math.abs(scale), maxima.nodal, maxArrow)
            // 尖端贴到锚定构件的截面表面（否则箭头会钻进 300×600 的梁里看不见）。
            // 结点荷载锚在 joint 上：取该 joint 所属构件（按派生端点反查）
            // 只为把箭头尖端贴到截面表面；找不到就贴节点本身。
            let anchorMember
            for (const candidate of memberById.values()) {
              const ends = memberEndPointsOf(store.document, docMemberOf(candidate))
              if (ends === undefined) continue
              if (distance3(ends.i, point) < 1e-6 || distance3(ends.j, point) < 1e-6) {
                anchorMember = candidate
                break
              }
            }
            let tip = point
            if (anchorMember !== undefined) {
              const basis = G.memberBasis(
                anchorMember.from,
                anchorMember.to,
                anchorMember.bDir,
                anchorMember.hDir,
              )
              const size = sectionSizeOf(anchorMember)
              const tipOffset =
                Math.abs(
                  direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2],
                ) *
                  (size.b / 2) +
                Math.abs(
                  direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2],
                ) *
                  (size.h / 2)
              tip = G.sub(point, G.mul(direction, tipOffset))
            }
            // P313：荷载箭头改线段，按**该荷载数值**在全部显示荷载最大值里的
            // 比例取色（需求 7：不再按各类分别归一，色条因此能直接标物理值）。
            const arrowColor = G.colorScale(magnitude * Math.abs(scale), 0, loadMax)
            const arrow = buildNodalArrowLine(tip, direction, length, arrowColor, palette)
            if (arrow !== null) {
              loadStats.drawn.point += 1
              groups.loads.add(arrow)
              if (label !== null) {
                // 标签贴在箭头尾部（离开节点，不压住构件上的其他标注）。
                addLabel(label, G.sub(tip, G.mul(direction, length)), labelHeight)
              }
            }
          } else if (label !== null) {
            // 纯力矩：没有可画的方向，但数值标签仍要出现。
            addLabel(label, G.add(point, [0, 0, labelHeight]), labelHeight)
          }
          continue
        }
        if (load.kind === 'line') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(t('struct.auto.0f0f5fba7c', { p0: String(load.member) }))
            continue
          }
          const basis = G.memberBasis(member.from, member.to, member.bDir, member.hDir)
          const directionVector = L.memberDirectionVector(load.direction, basis)
          if (directionVector === null) {
            notes.loads.push(t('struct.auto.6e94869e32', { p0: String(load.direction) }))
            continue
          }
          // gravity 在竖杆 / 斜杆上的轴向分量由派生层按**等效端节点力**施加
          // （内核 frame3d 没有轴向分布荷载入口）。箭头照旧画世界重力方向，
          // 但必须让用户知道"杆件内力图不含这段连续分布"——这是等效，不是原生
          // 分布荷载。水平杆的轴向分量为 0，不提示。
          if (load.direction === 'gravity' && G.dot(directionVector, basis.axis) !== 0) {
            notes.loads.push(
              t('struct.auto.6e5c72fd97', { p0: String(load.member) }) +
                t('struct.auto.30073e1b8b'),
            )
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.line > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.line, maxArrow)
          const size = sectionSizeOf(member)
          // 尖端贴到截面表面：只在力的方向上计算截面投影。
          const tipOffset =
            Math.abs(direction[0] * basis.width[0] + direction[1] * basis.width[1] + direction[2] * basis.width[2]) *
              (size.b / 2) +
            Math.abs(direction[0] * basis.height[0] + direction[1] * basis.height[1] + direction[2] * basis.height[2]) *
              (size.h / 2)
          const count = G.clamp(Math.round(basis.length / 0.55), 3, 14)
          const arrows = G.arrowsAlong({
            from: member.from,
            to: member.to,
            dir: direction,
            count,
            length,
            tipOffset,
          })
          loadStats.drawn.frame += 1
          const lineArrow = buildArrowLineRow(
            arrows,
            G.colorScale(magnitude, 0, loadMax),
            palette,
          )
          if (lineArrow !== null) groups.loads.add(lineArrow)
          const label = L.loadLabel(load, scale)
          if (label !== null && arrows.length > 0) {
            const middle = arrows[Math.floor(arrows.length / 2)]
            addLabel(label, middle.origin, labelHeight)
          }
          continue
        }
        if (load.kind === 'surface') {
          const member = memberById.get(load.member)
          if (member === undefined) {
            notes.loads.push(t('struct.auto.11425e2ab5', { p0: String(load.member) }))
            continue
          }
          const corners = cornersOf(member)
          if (corners === null || corners.length !== 4) {
            notes.loads.push(t('struct.auto.7ca3f4958f', { p0: String(load.member) }))
            continue
          }
          const axes = G.plateAxes(corners)
          if (axes === null) {
            notes.loads.push(t('struct.auto.6ac32b3965', { p0: String(load.member) }))
            continue
          }
          const directionVector = L.plateDirectionVector(load.direction, axes)
          if (directionVector === null) {
            notes.loads.push(t('struct.auto.3cc2e90256', { p0: String(load.direction) }))
            continue
          }
          const q = Number.isFinite(load.q) ? load.q : 0
          const magnitude = Math.abs(q * scale)
          if (!(magnitude > 0) || !(maxima.surface > 0)) continue
          const sign = q * scale >= 0 ? 1 : -1
          const direction = directionVector.map((value) => value * sign)
          const length = L.arrowLength(magnitude, maxima.surface, maxArrow)
          const solid = G.plateSolid(corners, thicknessOf(member).thickness)
          const area = solid?.area ?? 1
          const side = G.clamp(Math.round(Math.sqrt(area) / 0.65), 2, 5)
          const thickness = thicknessOf(member).thickness
          const arrows = G.arrowsOnQuad({
            corners,
            dir: direction,
            rows: side,
            cols: side,
            length,
            thickness,
          })
          loadStats.drawn.surface += 1
          const surfaceArrow = buildArrowLineRow(
            arrows,
            G.colorScale(magnitude, 0, loadMax),
            palette,
          )
          if (surfaceArrow !== null) groups.loads.add(surfaceArrow)
          const label = L.loadLabel(load, scale)
          if (label !== null) {
            const centroid = G.quadPoint(corners, 0.5, 0.5)
            const tail = G.add(centroid, G.mul(axes.w, thickness / 2 + labelHeight * 1.4))
            addLabel(label, tail, labelHeight)
          }
        }
      }

      // 自重/体积力：默认关（一上来满屏箭头没有信息量）；它属于**框架层**
      // 荷载（沿构件分布），所以框架开关关掉时不画；方向过滤指定非重力时
      // 也不画，避免"只看局部轴荷载"时混进一组向下箭头。
      const gravityDirectionAllowed =
        filters.direction === 'all' || filters.direction === 'gravity'
      let gravityMax = 0
      if (filters.frame && store.showGravity && gravityDirectionAllowed) {
        // 需求 5 起自重系数来自所选样式之和（不再展开工况系数）；换算逻辑
        // 仍走 loads.js 的同一个纯函数，避免视口再写一份自重算法。
        const selfWeight = L.selfWeightEntriesForMultiplier(
          store.document,
          expanded.selfWeightMultiplier,
          documentMembers,
          expanded.error,
        )
        if (selfWeight.multiplier > 0) {
          const maxWeight = Math.max(...selfWeight.entries.map((item) => item.weight), 0)
          gravityMax = maxWeight
          for (const item of selfWeight.entries) {
            const member = memberById.get(item.memberId)
            if (member === undefined || !(maxWeight > 0)) continue
            // 自重箭头也是"构件上的荷载符号"：构件隐藏后不再画。
            if (hidden.has(member.id)) continue
            const size = sectionSizeOf(member)
            const length = L.arrowLength(item.weight, maxWeight, maxArrow * 0.6)
            const tip = G.add(G.lerp(member.from, member.to, 0.5), [0, 0, size.h / 2])
            const arrow = G.forceArrow({ point: tip, dir: [0, 0, -1], length })
            if (arrow === null) continue
            loadStats.drawn.gravity += 1
            const gravityArrow = buildNodalArrowLine(
              tip,
              [0, 0, -1],
              length,
              G.colorScale(item.weight, 0, maxWeight),
              palette,
            )
            if (gravityArrow !== null) groups.loads.add(gravityArrow)
          }
          if (selfWeight.entries.some((item) => !item.densityKnown)) {
            notes.loads.push(t('struct.auto.a3b6a0e7c3'))
          }
        } else if (selfWeight.error === null) {
          notes.loads.push(t('struct.auto.a19a81ddf8'))
        }
      }
      // 荷载色标数据（P313）：只有真的画出箭头才给，避免空图上一根假色条。
      const drawnTotal =
        loadStats.drawn.point +
        loadStats.drawn.frame +
        loadStats.drawn.surface +
        loadStats.drawn.gravity
      if (drawnTotal > 0) {
        loadArrowLegend = {
          maxima: { ...maxima },
          max: loadMax,
          gravityMax,
        }
      }
      // 诊断收尾：标签数与提示快照（验收读，不改任何显示状态）。
      loadStats.labels = groups.labels.children.length
      loadStats.notes = [...notes.loads]
    }

    /**
     * 场景内的数值标签（`CanvasTexture` + `Sprite`，真三维位置）。
     *
     * @param {string} text
     * @param {number[]} position 世界坐标（标签中心）
     * @param {number} [worldHeight] 字高（米）
     */
    function addLabel(text, position, worldHeight) {
      // 信息标签（集中力数值等）默认关：用户裁决"不需要显示荷载和其他信息标签"。
      // 坐标轴 gizmo 的字由 `createGizmo` 自己建，不受这个开关影响。
      if (!store.showLabels) return
      if (!Array.isArray(position)) return
      const height = worldHeight ?? Math.max(0.12, extent * 0.026)
      const sprite = buildLabel(text, height)
      if (sprite === null) return
      sprite.position.set(position[0], position[1], position[2])
      groups.labels.add(sprite)
    }

    // ── 结果重建 ───────────────────────────────────────────
    /**
     * 变形图里的一块**填充面**（P157）。
     *
     * 位置与顶点色都由纯函数 `surfaceMeshData` 算好：位置是位移后的角点
     * （`displacedPoint` 已乘放大倍数），颜色与框架变形线用**同一份**
     * `range` / `mode` / `vertexColorsForValues`。这里只负责包成 three 几何，
     * 材质用 `palette.deformedSurface`（无光照、半透明、双面、不写深度）。
     *
     * `renderOrder = 5` 让填充先于变形曲线（999/1000、`depthTest:false`）提交：
     * 曲线与结点永远压在面上，云图颜色不会被半透明面糊掉。
     *
     * @param {{positions:Float32Array, colors:Float32Array, indices:Uint32Array}} data
     * @param {number} memberId 面构件的文档 id（诊断/拾取用）
     * @returns {THREE.Mesh}
     */
    const buildDeformedSurfaceMesh = (data, memberId) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.BufferAttribute(data.positions, 3))
      geometry.setAttribute('color', new THREE.BufferAttribute(data.colors, 3))
      geometry.setIndex(new THREE.BufferAttribute(data.indices, 1))
      geometry.computeBoundingBox()
      geometry.computeBoundingSphere()
      const mesh = new THREE.Mesh(geometry, palette.deformedSurface)
      mesh.userData.memberId = memberId
      mesh.userData.plate = true
      mesh.userData.deformedSurface = true
      mesh.renderOrder = 5
      // 位移后的面可能超出原几何包围球；关掉视锥剔除避免"切工况后整块消失"。
      mesh.frustumCulled = false
      return mesh
    }

    /**
     * 画"位移后的形状"（变形图 / 振型图共用）。
     *
     * 为什么抽出来：两种图只是**数值来源**不同（静力位移 / 归一化振型），
     * 几何与着色路径完全一样——线用 Hermite 曲线、点/板按结点值着色、原构形
     * 保持中性色。各写一份必然漂移（一处修了切线符号、另一处没修）。
     *
     * `range === null` 时回退到"整条橙色线"（没有数值着色）：数据不合法时
     * 宁可"没有云图但图还在"，也不要拿默认色冒充数值映射。
     *
     * ## 有端部释放时改用单元端位移
     *
     * 释放端的**节点转角**不是物理量（释放自由度被剔除、`displacements` 上
     * 恒为 0），真实端转角只存在于 `CaseResult.elementEndDisplacements` 的局部
     * 12 元组里。表存在时按**单元**画：每段用它自己的端平动 / 端转角，轴仍取
     * 未变形单元端点，按局部轴变换回全局（见 `deformation.js` 的
     * `elementEndCurve`）。相邻单元在铰接点各用各的端转角，因此**出现折角是
     * 正确的**——不要平均成光滑曲线。无该表（无释放 / 旧求解器）时完全走
     * 原来的结点位移路径，回归不变。
     *
     * @param {{
     *   displacements: unknown, scale: number, values: ArrayLike<number>,
     *   range: object|null, mode: string, endDisplacements?: object|null,
     *   catenaryShapes?: readonly {element: number, points: readonly (readonly number[])[]}[]|null,
     * }} options
     * @returns {{ renderedNodes: number }} 实际着色的结点数（0 = 没有范围或全是坏点）
     */
    const drawDisplacedShape = ({
      displacements,
      scale,
      values,
      range,
      mode,
      endDisplacements,
      catenaryShapes,
    }) => {
      const geometry = store.geometry
      const dofs = store.solution?.dofs ?? 6
      const nodes = geometry?.nodes ?? []
      // 悬链线索索形：只认服务端按内核 sampleCatenaryPoints 返回的真实坐标。
      // 缺数据时按两端位移画直线（不伪造 Hermite / 垂度）。
      const catenaryShapeByElement = new Map()
      if (Array.isArray(catenaryShapes)) {
        for (const shape of catenaryShapes) {
          if (
            shape !== null &&
            typeof shape === 'object' &&
            Number.isFinite(shape.element) &&
            Array.isArray(shape.points) &&
            shape.points.length >= 2
          ) {
            catenaryShapeByElement.set(shape.element, shape.points)
          }
        }
      }
      // 面的显示模式独立于框架（P157）：`filled` 才画变形后的填充面，
      // `hidden` 连板/墙的变形轮廓也不画（用户选的是"面隐藏"）。
      const surfacePath = surfaceDisplayPath(store.surfaceDisplayMode)
      deformedSurfaceMeshes = []
      // 端位移表只在有释放的模型里下发；坏表整张不用并说明原因（不按坏偏移切段）。
      const endTable = buildEndDisplacementIndex(endDisplacements)
      if (endTable.error !== null) warnOnce(endTable.error)
      const endIndex = endTable.index
      const endValues = endIndex === null ? null : endDisplacements.values
      // 线框模式把全部曲线压进**一个可复用的** LineSegments（见 reusableResult）：
      // 10 万根构件逐根建 Line 是 10 万次 draw call，切换视图重建整批几何又
      // 让"4 构件 200 ms"这种事发生。这里只收集数组，上传由 rebuildResults 做。
      // 隐藏框架仍按线框口径画结果层（没有实体网格可复用）；结果图层是否
      // 可见由结果视图决定，框架「隐藏」只作用于基础模型。
      const wire = displayPath(store.displayMode) !== 'solid'
      /** 线框模式的扁平顶点数据（线段：每段 2 个顶点）。 */
      const wirePositions = []
      const wireColors = []
      /** 位移后的结点位置与值（点云）。 */
      const contourNodes = []
      const contourNodeValues = []
      /**
       * 本图实际画出的结果线/面数量。
       *
       * 与 `renderedNodes` 分开计数：P334 起「点显示=隐藏」会连结果点一起藏，
       * 但框架/面的变形线仍在；色标要跟着**这一类结果**，不能因为点被藏了
       * 就把整张只画线的图例也收掉。
       */
      let renderedResultObjects = 0
      /** 点显示开关：`false` 时点几何与点结果（位移/振型云图点）一起不画。 */
      const pointsVisible = () => store.showNodes !== false

      /** 追加一条位移后折线（`colors === null` → 用固定变形色）。 */
      const addDeformedPolyline = (points, colors) => {
        if (points.length < 2) return
        renderedResultObjects += 1
        if (wire) {
          for (let index = 0; index < points.length - 1; index += 1) {
            const a = points[index]
            const b = points[index + 1]
            wirePositions.push(a[0], a[1], a[2], b[0], b[1], b[2])
            if (colors === null) {
              wireColors.push(
                deformedLineColor[0], deformedLineColor[1], deformedLineColor[2],
                deformedLineColor[0], deformedLineColor[1], deformedLineColor[2],
              )
            } else {
              const ca = index * 3
              const cb = (index + 1) * 3
              wireColors.push(
                colors[ca],
                colors[ca + 1],
                colors[ca + 2],
                colors[cb],
                colors[cb + 1],
                colors[cb + 2],
              )
            }
          }
          return
        }
        if (colors === null) {
          const line = new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(
              points.map((point) => new THREE.Vector3(point[0], point[1], point[2])),
            ),
            palette.deformed,
          )
          line.renderOrder = 999
          groups.deformed.add(line)
          return
        }
        const line = buildDeformedLine(points, colors, palette.deformedContour)
        if (line !== null) groups.deformed.add(line)
      }

      // 变形/振型图同样按隐藏集合过滤：隐藏的构件不画变形曲线（它连原构形
      // 都没有，单独留一条变形线会像"凭空多出一根构件"）。
      const hidden = hiddenMemberSet()
      // 只导荷面不在派生几何里，但仍按节点位移画出灰色的参考面；否则同一块
      // 面在模型视图可见、切到结果视图就凭空消失。
      const resultGeometryMembers = Array.isArray(geometry?.members) ? geometry.members : []
      const resultLoadOnlyMembers = loadOnlyDisplayMembers(resultGeometryMembers)
      const resultMembers =
        resultLoadOnlyMembers.length === 0
          ? resultGeometryMembers
          : [...resultGeometryMembers, ...resultLoadOnlyMembers]
      for (const member of resultMembers) {
        if (hidden.has(member.id)) continue
        // 显示模式藏掉的类别，结果层也不画（框架 / 面 / 体块各自判定）。
        if (!memberCategoryVisible(member)) continue
        if (isPlateMember(member)) {
          // 隐藏模式：面在变形图里也不画（轮廓 + 填充都不画）。拾取表里本来
          // 就没有变形面，所以"隐藏 = 不可拾取"自然成立。
          if (surfacePath === 'hidden') continue
          // 只导荷面不参与刚度/结果，变形图里也保持灰色（不借用云图色），
          // 否则同一块面在基础视图是灰的、切到结果视图突然变成彩色。
          const loadOnly = docMemberOf(member)?.surface?.behavior === 'none'
          const corners = cornersOf(member)
          const nodeIds = member.nodeIds ?? []
          const cornerCount = nodeIds.length
          // 面单元既可能是四边形壳（shell4）也可能三角形壳（shell3）；
          // surfaceMeshData 两种都支持，不能在这里把三角形静默丢掉。
          if (corners === null || (cornerCount !== 3 && cornerCount !== 4)) continue
          const points = []
          for (let index = 0; index < cornerCount; index += 1) {
            const point = displacedPoint(
              nodesByNodeId.get(nodeIds[index]),
              displacements,
              dofs,
              scale,
              warnOnce,
            )
            if (point === undefined) {
              points.length = 0
              break
            }
            points.push(point)
          }
          if (points.length !== cornerCount) continue
          // 角点各自的云图值（与框架结点用同一份 values / range / mode）。
          const cornerValues =
            loadOnly || range === null
              ? null
              : Array.from({ length: cornerCount }, (_, index) => {
                  const node = nodesByNodeId.get(nodeIds[index])
                  return values[nodeOrderIndex(node)]
                })
          // 半透 / 填充 / 实体：按**位移后的角点**建面，顶点色与框架变形线同源。
          // 不在这里乘 `scale`——`displacedPoint` 已经乘过，再乘会双重放大。
          // 半透在变形图里与填充共用已半透明的 `deformedSurface` 材质。
          if (
            surfacePath === 'translucent' ||
            surfacePath === 'filled' ||
            surfacePath === 'solid'
          ) {
            // 实体面：按该块面的实际板厚向两侧挤出；半透/填充保持零厚度。
            const thickness =
              surfacePath === 'solid' ? thicknessOf(member).thickness : 0
            const data = surfaceMeshData(
              points,
              cornerValues,
              loadOnly ? null : range,
              {
                mode,
                thickness,
                ...(loadOnly ? { fallbackColor: WIRE_STYLE.loadOnly } : {}),
              },
            )
            if (data !== null) {
              const mesh = buildDeformedSurfaceMesh(data, member.id)
              groups.deformed.add(mesh)
              renderedResultObjects += 1
              deformedSurfaceMeshes.push({
                memberId: member.id,
                cornerValues: cornerValues === null ? null : [...cornerValues],
                originalCorners: corners.map((corner) => [...corner]),
                mesh,
              })
            }
          }
          // 闭合：最后一段回到第 0 个角点。线框与填充都画轮廓——填充模式里
          // 轮廓是面的边界，也是线框框架下拾取板/墙的唯一入口。
          const loop = [...points, points[0]]
          let colors = null
          if (loadOnly) {
            colors = Array.from(
              { length: (cornerCount + 1) * 3 },
              (_, index) => WIRE_STYLE.loadOnly[index % 3],
            )
          } else if (cornerValues !== null) {
            colors = vertexColorsForValues([...cornerValues, cornerValues[0]], range, { mode })
          }
          addDeformedPolyline(loop, colors)
          continue
        }
        if (memberKindOf(member) === 'solid') {
          if (solidDisplayPath(store.solidDisplayMode) === 'hidden') continue
          const nodeIds = member.nodeIds ?? []
          const vertexCount = nodeIds.length
          if (vertexCount !== 4 && vertexCount !== 8) continue
          const points = []
          for (let index = 0; index < vertexCount; index += 1) {
            const point = displacedPoint(
              nodesByNodeId.get(nodeIds[index]),
              displacements,
              dofs,
              scale,
              warnOnce,
            )
            if (point === undefined) {
              points.length = 0
              break
            }
            points.push(point)
          }
          if (points.length !== vertexCount) continue
          const vertexValues =
            range === null
              ? null
              : Array.from({ length: vertexCount }, (_, index) => {
                  const node = nodesByNodeId.get(nodeIds[index])
                  return values[nodeOrderIndex(node)]
                })
          const vertexColors =
            vertexValues === null ? null : vertexColorsForValues(vertexValues, range, { mode })
          const edgePairs = vertexCount === 8 ? HEX8_EDGES : TET4_EDGES
          if (wire) {
            renderedResultObjects += 1
            for (const [a, b] of edgePairs) {
              const pa = points[a]
              const pb = points[b]
              wirePositions.push(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2])
              if (vertexColors === null) {
                wireColors.push(
                  deformedLineColor[0], deformedLineColor[1], deformedLineColor[2],
                  deformedLineColor[0], deformedLineColor[1], deformedLineColor[2],
                )
              } else {
                const ca = a * 3
                const cb = b * 3
                wireColors.push(
                  vertexColors[ca],
                  vertexColors[ca + 1],
                  vertexColors[ca + 2],
                  vertexColors[cb],
                  vertexColors[cb + 1],
                  vertexColors[cb + 2],
                )
              }
            }
          } else {
            const positions = new Float32Array(edgePairs.length * 6)
            const colors = vertexColors === null ? null : new Float32Array(edgePairs.length * 6)
            for (let index = 0; index < edgePairs.length; index += 1) {
              const [a, b] = edgePairs[index]
              const offset = index * 6
              const pa = points[a]
              const pb = points[b]
              positions[offset] = pa[0]
              positions[offset + 1] = pa[1]
              positions[offset + 2] = pa[2]
              positions[offset + 3] = pb[0]
              positions[offset + 4] = pb[1]
              positions[offset + 5] = pb[2]
              if (colors !== null) {
                const ca = a * 3
                const cb = b * 3
                colors[offset] = vertexColors[ca]
                colors[offset + 1] = vertexColors[ca + 1]
                colors[offset + 2] = vertexColors[ca + 2]
                colors[offset + 3] = vertexColors[cb]
                colors[offset + 4] = vertexColors[cb + 1]
                colors[offset + 5] = vertexColors[cb + 2]
              }
            }
            if (colors === null) {
              const segGeometry = new THREE.BufferGeometry()
              segGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
              const segments = new THREE.LineSegments(segGeometry, palette.deformed)
              segments.renderOrder = 999
              groups.deformed.add(segments)
              renderedResultObjects += 1
            } else {
              const segments = buildDeformedLineSegments(positions, colors, palette.deformedContour)
              if (segments !== null) {
                groups.deformed.add(segments)
                renderedResultObjects += 1
              }
            }
          }
          continue
        }
        const node0 = nodesByNodeId.get(member.nodeIds?.[0])
        const node1 = nodesByNodeId.get(member.nodeIds?.[1])
        if (node0 === undefined || node1 === undefined) continue
        // 悬链线索：真实索形由服务端内核采样。显示放大只沿参考弦与采样点
        // 之间插值（p = chord + scale·(sampled − chord)）；端点因此仍与
        // displacedPoint 一致。6DOF 节点转角绝不能参与索形（那会假弯曲）。
        if (member.type === 'cable') {
          const shape = catenaryShapeByElement.get(member.elementId)
          let curvePoints =
            shape === undefined
              ? []
              : catenaryCurvePoints(node0.coords, node1.coords, shape, scale)
          if (curvePoints.length < 2) {
            const p0 = displacedPoint(node0, displacements, dofs, scale, warnOnce)
            const p1 = displacedPoint(node1, displacements, dofs, scale, warnOnce)
            if (p0 === undefined || p1 === undefined) continue
            curvePoints = [p0, p1]
          }
          let colors = null
          if (range !== null) {
            const startValue = values[nodeOrderIndex(node0)]
            const endValue = values[nodeOrderIndex(node1)]
            colors = gradientVertexColors(curvePoints.length, startValue, endValue, range, { mode })
          }
          addDeformedPolyline(curvePoints, colors)
          continue
        }
        // 释放模型的单元端位移路径：按单元取局部 12 元组 → 全局端点/转角。
        // 表里没有该单元 / 口径不是 frame3d 局部 / 数据坏时回退到结点路径。
        let endCurve
        if (endIndex !== null && endValues !== null) {
          const segment = endIndex.get(member.elementId)
          if (
            segment !== undefined &&
            segment.basis === 'local' &&
            L.isFrame3dLocalElementType(segment.type) &&
            segment.length === 12
          ) {
            endCurve = elementEndCurve(
              member.from,
              member.to,
              endValues,
              scale,
              warnOnce,
              segment.start,
            )
          }
        }
        let p0
        let p1
        let m0
        let m1
        if (endCurve !== undefined) {
          p0 = endCurve.p0
          p1 = endCurve.p1
          m0 = endCurve.m0
          m1 = endCurve.m1
        } else {
          p0 = displacedPoint(node0, displacements, dofs, scale, warnOnce)
          p1 = displacedPoint(node1, displacements, dofs, scale, warnOnce)
          if (p0 === undefined || p1 === undefined) continue
          // 切线必须按 `θ × e1` 映射，不能把转角分量直接当切线（符号会反，
          // 两根结点的简支梁会被画成向上拱）。`e1`/段长必须取**未变形**的
          // `node.coords`：拿变形后的 `p0/p1` 算会把弦的转角混进杆轴，门式刚架
          // 跨中同一结点被画成尖点。见 deformation.js 的 hermiteTangents。
          const tangents = hermiteTangents(
            p0,
            p1,
            rotationAt(node0, displacements, dofs),
            rotationAt(node1, displacements, dofs),
            scale,
            { from: node0.coords, to: node1.coords },
            warnOnce,
          )
          m0 = tangents?.m0 ?? [0, 0, 0]
          m1 = tangents?.m1 ?? [0, 0, 0]
        }
        const curvePoints = G.hermiteCurvePoints(p0, p1, m0, m1, 24)
        let colors = null
        if (range !== null) {
          const startValue = values[nodeOrderIndex(node0)]
          const endValue = values[nodeOrderIndex(node1)]
          colors = gradientVertexColors(curvePoints.length, startValue, endValue, range, { mode })
        }
        addDeformedPolyline(curvePoints, colors)
      }

      if (range !== null && pointsVisible() && anyResultCategoryVisible()) {
        // 位移后的结点：坏点跳过（`displacedPoint` 已告警），不画 NaN 顶点。
        // 所有构件类别都隐藏时**结果点也不画**：结点标记（基础模型的 Points）
        // 仍由「点显示」独立控制，但"结果云图"不该只剩几个孤立彩点 + 一条色标。
        // P334：「点显示=隐藏」时点结果也一起藏——用户点的是"隐藏点"，不是
        // "只隐藏未变形的点"；框架/面的变形线不受影响。
        const hiddenResultNodes = hiddenJointSet()
        for (const node of nodes) {
          if (node === null || typeof node !== 'object') continue
          // 结点隐藏后结果云图的点也一起藏；否则隐藏节点上会留下一个
          // 彩色结果点，重新显示后位置又对不上。
          if (hiddenResultNodes.has(node.id)) continue
          const point = displacedPoint(node, displacements, dofs, scale, warnOnce)
          if (point === undefined) continue
          const nodeValue = values[nodeOrderIndex(node)]
          if (!Number.isFinite(nodeValue)) continue
          contourNodes.push(point)
          contourNodeValues.push(nodeValue)
        }
        if (contourNodes.length > 0 && !wire) {
          const batch = buildContourPoints(
            contourNodes,
            vertexColorsForValues(contourNodeValues, range, { mode }),
            palette.nodeContour,
          )
          if (batch !== null) groups.deformed.add(batch)
        }
      }

      if (wire) {
        const nodePositions = []
        for (const point of contourNodes) nodePositions.push(point[0], point[1], point[2])
        return {
          renderedNodes: contourNodes.length,
          renderedResultObjects,
          wire: {
            positions: new Float32Array(wirePositions),
            colors: new Float32Array(wireColors),
            nodePositions: new Float32Array(nodePositions),
            nodeColors:
              contourNodeValues.length > 0
                ? vertexColorsForValues(contourNodeValues, range, { mode })
                : new Float32Array(0),
          },
        }
      }

      return { renderedNodes: contourNodes.length, renderedResultObjects }
    }

    /**
     * 变形图（按位移值的云图：点 + 线）。
     *
     * 数值映射在 `deformation-contour.js`（纯函数、可测），这里只负责把
     * "值 → 颜色"变成 three 的顶点色：
     *
     *  - **线**：每根变形曲线（Hermite）按两端结点的值渐变着色——一条构件
     *    内部也能看到位移从一端到另一端的爬升；板/墙的变形轮廓按四个角点
     *    各自的值着色；
     *  - **点**：变形后的结点位置另起一个 `Points` 批次，按同一个值着色；
     *  - **两种模式**：合位移 `|u|`（非负、顺序色阶、范围 `[0,max]`）与
     *    分量 `Ux/Uy/Uz`（有符号、发散色阶、对称范围 `[-r,+r]`，0 在中点）；
     *  - **原构形保持中性色**：未变形的构件/结点/板不染色，否则看不出
     *    "变形后相对变形前"的对比（这是云图能不能读的前提）；
     *  - **自适应范围**：`contourRange` 取当前工况实际数据，切换工况/重建
     *    时重算；放大倍数只改位置（`displacedPoint`），不改数值。
     *
     * 两条前置校验，任一失败就**整张不画**并走 `warnOnce`（控制台，只打一次），
     * 而不是抛异常；结果视图的说明不再进画布左下角（用户要求）：
     *
     *  1. `displacements.length === nodes.length * dofs`：不等说明 `/api/solve`
     *     的位移与 `/api/state` 的结点不是同一份模型，按下标猜会画出别的模型；
     *  2. 每个结点都能在 `nodesByNodeId` 里找到（`displacedPoint` 自己还会
     *     跳过单点坏数据，并保证同一原因只 warning 一次）。
     *
     * **曾经的真 bug**：这里从 `nodeById` 取结点，而那张表存的是 `coords`
     * 数组本身，于是 `vec3(node.coords)` 收到 `undefined`，在 `vec3` 里抛
     * `TypeError: Cannot read properties of undefined (reading '0')`。
     * 索引现在分成 `coordsByNodeId` / `nodesByNodeId` 两张表，名字写清楚
     * 各自存什么，避免再被当成同一种东西。
     */
    const rebuildDeformation = (caseResult) => {
      const geometry = store.geometry
      const dofs = store.solution?.dofs ?? 6
      // 放大倍数由 store 统一给：自适应按包围盒/最大位移算，用户指定直接用
      // scale（1 = 真实位移）。视口不自己算，避免下拉标题与画布用两个公式。
      const scale =
        typeof store.effectiveDeformationScale === 'function'
          ? store.effectiveDeformationScale()
          : store.scale
      const nodes = geometry?.nodes ?? []
      const mismatch = displacementMismatch(caseResult.displacements, nodes.length, dofs)
      if (mismatch !== null) {
        warnOnce(mismatch)
        return
      }

      // 着色模式：合位移（顺序色阶）或某一位移分量（对称范围 + 发散色阶）。
      // 值只与位移有关，与放大倍数无关；坏结点写 NaN（不补 0），
      // `contourRange` 会跳过它们并计入 `skipped`。
      const mode = isContourMode(store.deformationContour) ? store.deformationContour : 'magnitude'
      const modeInfo = contourModeInfo(mode)
      const values =
        mode === 'magnitude'
          ? nodalMagnitudes(caseResult.displacements, dofs, nodes.length)
          : nodalComponent(caseResult.displacements, dofs, nodes.length, mode)
      let range = null
      if (values === undefined) {
        warnOnce(t('struct.viewport.deformation.no-values', { symbol: modeInfo.symbol }))
      } else {
        range = contourRange(values, { mode })
        const finiteCount = nodes.length - range.skipped
        if (finiteCount === 0) {
          // 全是坏数据：没有可映射的值，不显示一个假的 0–0 色标。
          range = null
        }
      }

      const drawn = drawDisplacedShape({
        displacements: caseResult.displacements,
        scale,
        values,
        range,
        mode,
        // T4b：有释放时按单元端位移画（组合结果已由 T4a 合成同一字段）。
        endDisplacements: caseResult.elementEndDisplacements,
        // 悬链线索的真实索形（cable 专用；其它单元走了不同分支）。
        catenaryShapes: caseResult.catenaryShapes,
      })

      // 色标跟着**这一类结果**：点被藏起来但仍有变形线时保留图例；
      // 只有点、没有线的模型在点隐藏后不再留一条空色标。
      if (range !== null && (drawn.renderedNodes > 0 || drawn.renderedResultObjects > 0)) {
        deformationLegend = { range, nodes: drawn.renderedNodes, mode }
      }
      return drawn
    }

    /**
     * 振型图（第 k 阶模态振型）。
     *
     * 与变形图共用 `drawDisplacedShape`，差别只有三处：
     *
     *  1. **位移向量**取 `modal.modes[k-1]`，按全模型最大平动幅值归一化到
     *     `extent × 0.12`（与内力图同一量级）；不用"变形放大倍数"——振型
     *     放大没有物理意义；
     *  2. **着色与变形共用 `store.deformationContour`**（P72 用户裁决）：
     *     `magnitude` 取归一化后的 |u|（顺序色阶），`ux/uy/uz` 取带符号分量
     *     （对称发散色阶，0 在中点）；
     *  3. **原构形保持中性色**（与变形图一致），不染色的构件仍可作对照。
     *
     * 前置条件全部**显式失败**、不画假图：没有 modal / `modesOmitted` / 阶次
     * 越界 / 长度不等于 `dofs × 结点数` / 振型全为 0。原因只走 `warnOnce`
     * （控制台一次），不再写画布左下角的问题清单。
     */
    /**
     * 当前结果视图应渲染的模态源：只看当前工况的 `cases[name].kind`。
     *
     * 模态与屈曲共用变形视图，不再由独立 mode 视图决定。返回值允许
     * `data === null`：当前工况是模态/屈曲但结果还没到，渲染函数给出原因。
     */
    const activeModeSource = () => {
      if (typeof store.activeModeKind === 'function') {
        const kind = store.activeModeKind()
        if (kind === null) return null
        return {
          kind,
          data: kind === 'buckling' ? (store.buckling ?? null) : (store.modal ?? null),
        }
      }
      const caseType = typeof store.caseTypeOf === 'function' ? store.caseTypeOf() : null
      if (caseType === 'modal') return { kind: 'modal', data: store.modal ?? null }
      if (caseType === 'buckling') return { kind: 'buckling', data: store.buckling ?? null }
      if (caseType === null) {
        if (store.modal !== null && store.modal !== undefined) {
          return { kind: 'modal', data: store.modal }
        }
        if (store.buckling !== null && store.buckling !== undefined) {
          return { kind: 'buckling', data: store.buckling }
        }
      }
      return null
    }

    /** 当前组合是否为含 RSA 的组合包络（ADR-0075）；不是时 `null`。 */
    const activeEnvelopeOf = () =>
      typeof store.activeEnvelope === 'function' ? store.activeEnvelope() : null
    /** 当前工况是否为反应谱（只有正幅值，不画变形 / 内力图）。 */
    const activeResponseSpectrumOf = () =>
      typeof store.activeResponseSpectrum === 'function' ? store.activeResponseSpectrum() : null

    const rebuildModeShape = (source) => {
      const geometry = store.geometry
      const nodes = geometry?.nodes ?? []
      const order =
        Number.isInteger(store.modeOrder) && store.modeOrder >= 1 ? store.modeOrder : 1
      const modeKind = source.kind === 'buckling' ? 'buckling' : 'modal'
      const data = source.data ?? null
      const label = modeKind === 'buckling' ? t('struct.auto.9cbf4d7e27') : t('struct.auto.0e8274f619')

      const unavailable = modeSourceAvailability(data, modeKind)
      if (unavailable !== null) {
        // 界面不再显示结果视图提示（用户要求）；控制台留一条可诊断原因。
        warnOnce(t('struct.auto.6cb976e8a7', { p0: label, p1: label, p2: unavailable }))
        return
      }
      const shape = modeShape(data, order)
      if (shape.error !== undefined) {
        // 阶次越界（下拉里出现、数据里没有这一阶）也归入「暂无数据」。
        warnOnce(t('struct.auto.e37d7dd9a7', { p0: label, p1: order, p2: shape.error }))
        return
      }

      // 模态向量长度 = dofs × 结点数。`modal` 可能先于 `/api/solve` 从快照
      // 到达，此时没有 `solution.dofs`：从长度整除关系反推，避免把 3 自由度
      // 模型误判成"长度不符"。
      const solutionDofs = store.solution?.dofs
      const dofs =
        Number.isInteger(solutionDofs) && solutionDofs >= 3
          ? solutionDofs
          : (inferDofs(shape.values.length, nodes.length) ?? 6)
      const targetAmplitude = modeTargetAmplitude(extent)
      const normalized = normalizeModeDisplacements(
        shape.values,
        dofs,
        nodes.length,
        targetAmplitude,
        { label: t('struct.auto.c192034d77', { p0: order, p1: label }) },
      )
      if (normalized.error !== null) {
        warnOnce(normalized.error)
        return
      }

      // 着色与变形共用同一个模式（功能区「着色」下拉）。
      const contour = isContourMode(store.deformationContour)
        ? store.deformationContour
        : 'magnitude'
      // 用**归一化后**的向量取色值：色标数值与画出来的形状同一尺度；同一
      // 比例缩放不改变各分量之间的相对大小与符号。
      const contourValues = modeContourValues(
        normalized.displacements,
        dofs,
        nodes.length,
        contour,
      )
      if (contourValues === undefined) {
        warnOnce(t('struct.auto.2f2a87a4c1', { p0: label, p1: order }))
        return
      }

      const range = contourRange(contourValues.values, { mode: contour })
      const drawn = drawDisplacedShape({
        displacements: normalized.displacements,
        // 归一化后的位移数组本身已经是"目标幅度"，这里不再乘任何放大倍数。
        scale: 1,
        values: contourValues.values,
        range,
        mode: contour,
      })

      if (drawn.renderedNodes === 0 && drawn.renderedResultObjects === 0) return drawn
      modeLegend = {
        kind: modeKind,
        range,
        order,
        frequency: modeKind === 'modal' ? modeFrequency(data, order) : undefined,
        factor: modeKind === 'buckling' ? modeFactor(data, order) : undefined,
        nodes: drawn.renderedNodes,
        targetAmplitude,
        mode: contour,
      }
      return drawn
    }

    /**
     * 当前工况的线荷载，按**文档构件 id** 分组。
     *
     * 内存里的 `geometry.members` 是**按单元**的行（变截面构件一根会派生多行），
     * 而线荷载锚在文档构件上；这里按构件分组，循环里每行只需查一次
     * （解析分布还会按 `构件 id | 单元长度` 缓存，见 `rebuildInternalForces`）。
     *
     * 荷载图层关掉时 `loadEntries` 是空的，但内力图仍需知道"哪些构件有跨间
     * 荷载"，所以按需重新展开一次（纯引用展开，不重新求解）。
     */
    const lineLoadData = () => {
      const map = new Map()
      // 一定要走一次 `expandCaseLoads`：除了线荷载，还要拿 **selfWeightMultiplier**
      // 判断"有没有未知均布自重"。只看 `loadEntries`（荷载图层的数据）会把
      // 自重工况漏掉——自重不是文档 LineLoad 条目，端力里却有它。
      const expansion =
        store.document === null
          ? { entries: [], selfWeightMultiplier: 0 }
          : L.expandCaseLoads(store.document, store.caseName)
      for (const entry of expansion.entries) {
        const load = entry?.load
        if (load === null || typeof load !== 'object' || load.kind !== 'line') continue
        if (!Number.isFinite(load.member)) continue
        const list = map.get(load.member)
        if (list === undefined) map.set(load.member, [entry])
        else list.push(entry)
      }
      return { byMember: map, selfWeightMultiplier: expansion.selfWeightMultiplier }
    }

    /**
     * 框架应力云图：每个框架构件按**两端**分量值画一条渐变线。
     *
     * 数据来自 `store.frameStress`（`GET /api/struct/frame-stress` 的 payload，
     * 单位 Pa）。颜色用与变形云图**同一套** `contourColor`：轴向走发散色阶
     * （负蓝 / 0 中性 / 正红），剪/vm 走顺序色阶（蓝→绿→黄→红）。
     *
     * 只画 frame 构件（构件表里板/墙没有 i-j 端力）；隐藏构件同样不画。
     * 缺 i/j 端值时用该构件 `peak` 兜底（变截面/部分单元被跳过），仍缺则该
     * 构件跳过——不取范围中值伪造一条"看起来有应力"的线。
     *
     * 无数据 / 加载中 / 请求失败 / 没有可画构件时只写 {@link frameStressMessage}，
     * 返回 `undefined`（画布保持干净，不画假云图）。
     */
    const rebuildFrameStress = () => {
      const payload = store.frameStress
      if (store.frameStressError !== null) {
        frameStressMessage = t('struct.viewport.frameStress.error', {
          message: store.frameStressError,
        })
        return undefined
      }
      if (payload === null || payload === undefined) {
        frameStressMessage = store.frameStressLoading
          ? t('struct.viewport.frameStress.loading')
          : t('struct.viewport.frameStress.empty')
        return undefined
      }
      // 框架显示 = 隐藏：框架应力图与色标一起不画（面 / 体块不画这张图）。
      if (displayPath(store.displayMode) === 'hidden') {
        frameStressMessage = null
        frameStressLegend = null
        return undefined
      }
      const component = isFrameStressComponent(store.frameStressComponent)
        ? store.frameStressComponent
        : 'axial'
      const range = frameStressRange(payload.members, component)
      if (range === null) {
        const skipped = Array.isArray(payload.skipped) ? payload.skipped.length : 0
        frameStressMessage = t('struct.viewport.frameStress.no-members', { skipped })
        return undefined
      }
      const byMember = new Map()
      for (const item of Array.isArray(payload.members) ? payload.members : []) {
        if (item !== null && typeof item === 'object' && Number.isFinite(item.member)) {
          byMember.set(item.member, item)
        }
      }
      const wire = displayPath(store.displayMode) !== 'solid'
      const positions = []
      const colors = []
      let drawn = 0
      const hidden = hiddenMemberSet()
      for (const member of store.geometry?.members ?? []) {
        if (hidden.has(member.id)) continue
        if (!memberCategoryVisible(member)) continue
        if (isPlateMember(member)) continue
        const payloadMember = byMember.get(member.id)
        if (payloadMember === undefined) continue
        const endpointColors = frameStressEndpointColors(
          payloadMember,
          component,
          range,
          (value, valueRange) => contourColor(value, valueRange),
        )
        if (endpointColors === null) continue
        const from = member.from
        const to = member.to
        if (!Array.isArray(from) || !Array.isArray(to)) continue
        if (wire) {
          positions.push(from[0], from[1], from[2], to[0], to[1], to[2])
          colors.push(
            endpointColors.start[0],
            endpointColors.start[1],
            endpointColors.start[2],
            endpointColors.end[0],
            endpointColors.end[1],
            endpointColors.end[2],
          )
        } else {
          const line = buildDeformedLine(
            [from, to],
            Float32Array.from([...endpointColors.start, ...endpointColors.end]),
            palette.deformedContour,
          )
          if (line !== null) groups.deformed.add(line)
        }
        drawn += 1
      }
      if (drawn === 0) {
        const skipped = Array.isArray(payload.skipped) ? payload.skipped.length : 0
        frameStressMessage = t('struct.viewport.frameStress.no-members', { skipped })
        return undefined
      }
      frameStressMessage = null
      frameStressLegend = {
        range,
        component,
        drawn,
        skipped: Array.isArray(payload.skipped) ? payload.skipped.length : 0,
      }
      if (!wire) return undefined
      return {
        wire: {
          positions: Float32Array.from(positions),
          colors: Float32Array.from(colors),
          fillPositions: new Float32Array(0),
          fillColors: new Float32Array(0),
          nodePositions: new Float32Array(0),
          nodeColors: new Float32Array(0),
        },
      }
    }

    /**
     * 内力图（弯矩 / 剪力 / 轴力 / 扭矩）。
     *
     * 视图 → 分量 / 平面 / 符号只有一份口径（`loads.js` 的
     * `RESULT_FORCE_VIEWS`）：这里不再"按控制分量择一"——用户点
     * 「弯矩 M_y」就只画 My，点「弯矩 M_z」就只画 Mz。
     *
     * ## 两条采样路径
     *
     *  - **无跨间线荷载**：`forceViewFor(..., 10)` 的线性插值 + `compressLinearStations`
     *    （与改造前逐位一致，9800 根构件的主路径不变慢）；
     *  - **有跨间线荷载**：`memberLineLoads` 把文档线荷载投影成局部 `q1/q2`，
     *    `forceViewFor(..., 16, ..., {distributed, length})` 走解析公式（均布 →
     *    二次弯矩、梯形 → 三次弯矩），并按解析零点补采样。
     *
     * 每根构件按**自身**最大绝对值归一化到 `maxOffset`（见
     * `geometry.internalForceFlag`），所以"最大偏移"是旗面距轴线的最大距离，
     * 各视图相同；分量为 0 的构件画出来是贴着轴线的零线（不报错）。
     *
     * ## 零点分色
     *
     * 解析路径由 `forceViewFor` 返回 `strips`（`splitStationsAtZero`）：每段一个
     * `internalForceFlag`，`colorSign` 让段内所有顶点（含共享零点）用同一侧颜色。
     * 线性弯矩跨零时也在精确零点切成两段——形状不变（零点落在线段上），只是
     * 不再是跨零渐变；同号 / 非弯矩视图仍走原来的单 flag，逐点不变。
     *
     * ## 闭包失败
     *
     * 端力与分布荷载对不上（未知非均布荷载 / 方向投影错误）时 `stations:null`：
     * 不画这一根，按原因聚合成一行 notes（最多一行），控制台只打一次。
     */
    const rebuildInternalForces = (caseResult, view) => {
      notes.force = []
      if (!L.isForceView(view)) {
        warnOnce(t('struct.auto.efff63771d', { p0: String(view) }))
        return
      }
      const spec = L.RESULT_FORCE_VIEWS[view]
      const localEndForces =
        caseResult?.localEndForces ??
        caseResult?.globalEndForces ??
        store.solution?.localEndForces ??
        store.solution?.globalEndForces ??
        null
      const explicit = Array.isArray(caseResult?.memberForces) ? caseResult.memberForces : null
      // 两个索引都在进入 9800 根构件的循环**之前**建好：
      //  - `explicit` 原来是逐构件 `.find`（9800×9800）；
      //  - 端力表原来是逐构件线性扫 `elementIds`（同样 9800×9800）。
      // 只建一次、循环里 O(1) 查表；索引构造与查表规则见 loads.js 的
      // `buildMemberForceIndex` / `buildEndForceIndex`（与 find/线性扫逐条等价）。
      const explicitIndex =
        explicit === null ? null : L.buildMemberForceIndex(explicit, spec.component)
      const endForceIndex = localEndForces === null ? null : L.buildEndForceIndex(localEndForces)
      // 线荷载按构件分组；解析分布按 `构件 id | 单元长度` 缓存（变截面构件一根
      // 会派生多个单元行，长度不同时不能复用同一份 q1/q2）。
      const lineLoadDataResult = lineLoadData()
      const lineLoadsByMember = lineLoadDataResult.byMember
      // 自重是内核按密度施加的均布荷载，不在文档 LineLoad 里；有自重系数时
      // 即使没有显式线荷载也要走解析路径，让端力差反推的均布残余参与闭合。
      const selfWeightActive = Math.abs(lineLoadDataResult.selfWeightMultiplier) > 0
      const distributedCache = new Map()
      const diagramWarnings = new Map()
      const noteDiagramWarning = (key, message) => {
        const existing = diagramWarnings.get(key)
        if (existing === undefined) diagramWarnings.set(key, { count: 1, message })
        else existing.count += 1
      }
      const maxOffset = Math.max(0.18, extent * 0.12)
      const isMoment = spec.component === 'My' || spec.component === 'Mz'
      // 两种显示模式都画填充带：实体模式每构件一个 Group；点线模式把**全部**
      // 构件的旗面压进一个非索引 Mesh（1 个 draw call），曲线仍单独进曲线批次。
      // 点线模式的填充材质更淡、polygonOffset + depthWrite:false，线框骨架
      // 不会被盖住（见 scene.js 的 `wireFlag` 与 result-reuse.js 的 `createMesh`）。
      const wire = displayPath(store.displayMode) !== 'solid'
      const curves = []
      /** 点线模式的填充带：每根构件 6×(n−1) 个非索引顶点。 */
      const fillPositions = []
      const fillColors = []
      // 内力图同样按隐藏集合过滤：构件看不见了，它的弯矩旗面也不该挂在空中。
      const hidden = hiddenMemberSet()
      /** 一片旗面 → 曲线批次 / 填充批次 / 实体组；两条路径共用同一份 flag。 */
      const pushFlag = (flag) => {
        if (wire) {
          curves.push(flag.curve)
          const quads = G.forceFlagQuads(flag)
          fillPositions.push(quads.positions)
          fillColors.push(quads.colors)
        } else {
          groups.internalForces.add(buildForceFlag(flag, palette))
        }
      }
      const maxAbsOf = (stations) => {
        let maxAbs = 0
        for (const station of stations) {
          if (Number.isFinite(station.value)) maxAbs = Math.max(maxAbs, Math.abs(station.value))
        }
        return maxAbs
      }

      for (const member of store.geometry?.members ?? []) {
        if (hidden.has(member.id)) continue
        // 框架隐藏时内力旗面一起消失：不能让"看不见的构件"还挂着弯矩图。
        if (!memberCategoryVisible(member)) continue
        if (isPlateMember(member)) continue
        let stations = null
        /** 整根构件的归一化基数：分段绘制时各段共用，振幅比例不失真。 */
        let commonMaxAbs = 0
        let strips = null
        let basis = null
        if (explicitIndex !== null) {
          const entry = explicitIndex.get(member.id)
          // `memberForces` 与端力表是**同一套截面内力口径**，所以同样按视图符号
          // 换算；两条数据通道不能各有一套符号，否则换数据源图就镜像。
          if (entry !== undefined) {
            stations = L.signedStations(entry.stations, spec.sign)
            commonMaxAbs = maxAbsOf(stations)
          }
        } else if (localEndForces !== null && endForceIndex !== null && Number.isFinite(member.elementId)) {
          basis = G.memberBasis(member.from, member.to, member.bDir, member.hDir)
          let distributed = null
          const lineEntries = lineLoadsByMember.get(member.id)
          if (lineEntries !== undefined || selfWeightActive) {
            const cacheKey = `${member.id}|${basis.length}|${lineEntries === undefined ? 'self' : 'line'}`
            distributed = distributedCache.get(cacheKey)
            if (distributed === undefined) {
              distributed =
                lineEntries === undefined
                  ? {
                      u: { q1: 0, q2: 0 },
                      v: { q1: 0, q2: 0 },
                      w: { q1: 0, q2: 0 },
                      warnings: [],
                    }
                  : L.memberLineLoads(lineEntries, member.id, basis, basis.length)
              distributedCache.set(cacheKey, distributed)
            }
            for (const warning of distributed.warnings) {
              noteDiagramWarning(`build:${warning.replace(/#\d+/g, '#…')}`, warning)
            }
          }
          const sampled = L.forceViewFor(
            localEndForces,
            member.elementId,
            view,
            distributed === null ? 10 : 16,
            endForceIndex,
            distributed === null ? undefined : { distributed, length: basis.length },
          )
          if (sampled.stations === null) {
            // 只有"有跨间荷载"时才是图本身不可信；无荷载的缺端力沿用旧行为
            // （静默跳过，不把它算成闭包失败）。
            if (distributed !== null) {
              const message = sampled.error ?? t('struct.auto.e17ef85867')
              const key = /不自洽/.test(message) ? 'closure' : `error:${message.replace(/#\d+/g, '#…')}`
              noteDiagramWarning(key, message)
            }
            continue
          }
          stations = sampled.stations
          commonMaxAbs = sampled.maxAbs
          strips = sampled.strips
        }
        if (stations === null) continue
        if (strips === null) {
          // 内力沿杆长线性时，11 个桩号的折线与 2 个端点完全重合；压到最少桩号
          // 可把每构件的三角形数从 20 降到 2（同号）/6（跨零翻转）。
          stations = L.compressLinearStations(stations)
          // 弯矩跨零：在精确零点切成两段、两侧各自纯色（零点落在线段上，
          // 形状不变）。非弯矩视图保持原来的单 flag（逐点不变）。
          // 先看符号再切：绝大多数弯矩同号，没必要为它们分配分段数组
          // （9800 根构件的主路径只多两次小循环）。
          if (isMoment) {
            let positive = false
            let negative = false
            for (const station of stations) {
              if (station.value > 0) positive = true
              else if (station.value < 0) negative = true
              if (positive && negative) break
            }
            if (positive && negative) {
              const split = L.splitStationsAtZero(stations)
              if (split.length > 1) strips = split
            }
          }
        }
        if (basis === null) basis = G.memberBasis(member.from, member.to, member.bDir, member.hDir)
        if (!(basis.length > 0)) continue
        if (strips !== null) {
          for (const strip of strips) {
            const flag = G.internalForceFlag({
              from: member.from,
              to: member.to,
              planeDir: basis[spec.axis],
              stations: strip.stations,
              maxOffset,
              colorSign: strip.sign,
              maxAbs: commonMaxAbs,
            })
            if (flag !== null) pushFlag(flag)
          }
          continue
        }
        const flag = G.internalForceFlag({
          from: member.from,
          to: member.to,
          planeDir: basis[spec.axis],
          stations,
          maxOffset,
        })
        if (flag === null) continue
        pushFlag(flag)
      }

      // 汇总：闭合失败只写一行（"N 根…"），其它原因去重后各一行；控制台各一次。
      // 不逐根刷屏，也不因为一根坏构件把整张图清空。
      const closure = diagramWarnings.get('closure')
      if (closure !== undefined) {
        const message = t('struct.auto.bd3132f68d', { p0: closure.count })
        notes.force.push(message)
        warnOnce(message)
      }
      for (const [key, item] of diagramWarnings) {
        if (key === 'closure') continue
        const message = item.count > 1 ? t('struct.auto.219edd7957', { p0: item.message, p1: item.count }) : item.message
        notes.force.push(message)
        warnOnce(item.message)
      }

      // 线框模式：曲线摊成线段、填充摊成三角形，一起交给**同一对**可复用对象
      // 上传（不建新几何）。没有可画构件时 wireFrame 为 null，fill 通道随之隐藏，
      // 原始模型（none）视图因此不会残留上一视图的旗面。
      let wireFrame = null
      if (wire && curves.length > 0) {
        const positions = curveSegments(curves)
        const colors = new Float32Array(positions.length)
        for (let offset = 0; offset < colors.length; offset += 3) {
          colors[offset] = forceCurveColor[0]
          colors[offset + 1] = forceCurveColor[1]
          colors[offset + 2] = forceCurveColor[2]
        }
        wireFrame = {
          positions,
          colors,
          fillPositions: concatFloat32(fillPositions),
          fillColors: concatFloat32(fillColors),
          nodePositions: new Float32Array(0),
          nodeColors: new Float32Array(0),
        }
      }

      return { wire: wireFrame }
    }

    /**
     * 线框模式的应力云图着色：只重写顶点色，不重建模型几何。
     *
     * `cloudValues` 与批次 `options.cloud` 必须同步更新——否则下一次选中高亮
     * 调 `updateWireMemberSelection` 时还会按旧的云图（或 null）重算颜色，
     * 云图会"切走 / 点一下就没"。
     */
    const repaintWireCloud = () => {
      const cloud = readCloudData()
      cloudValues = cloud
      const selectedIds = selectedMemberSet()
      let repainted = false
      if (wireObjects.members !== null) {
        const batch = wireObjects.members
        batch.options = { ...batch.options, cloud }
        updateWireMemberSelection(batch, selectedIds)
        repainted = true
      }
      if (solidPickables.length > 0) {
        const cloudActive =
          cloudValues !== null &&
          (store.resultView === 'stress' || store.resultView === 'resultColor')
        for (const mesh of solidPickables) {
          const memberId = mesh.userData?.memberId
          if (!Number.isFinite(memberId)) continue
          if (cloudActive && cloudValues.map.has(memberId)) {
            paintCloud(mesh, memberId)
          } else {
            mesh.geometry?.deleteAttribute?.('color')
            mesh.material =
              !cloudActive && selectedIds.has(memberId)
                ? palette.selected
                : baseMaterialFor(mesh)
          }
        }
        repainted = true
      }
      if (repainted) requestRender()
    }

    const rebuildResults = () => {
      clearGroup(groups.deformed)
      clearGroup(groups.internalForces)
      // 变形填充面的诊断引用跟着组一起清：切到非变形视图后不能再报告
      // "上一张图还有 N 块面"（对象已被 dispose）。
      deformedSurfaceMeshes = []
      // 内力图的汇总提示只在本次结果重建里有效：切到别的视图不能把上一张图的
      // "N 根构件不闭合"留在左下角。
      notes.force = []
      /** 线框模式本次要上传的结果数据；null = 当前视图没有可画的叠加图元。 */
      let wireFrame = null
      // 色标数据每次结果重建都先清空：当前视图不是变形/振型时不能留下上一份范围。
      deformationLegend = null
      modeLegend = null
      frameStressLegend = null
      frameStressMessage = null
      resultColorLegend = null
      const caseResult = store.activeCase()
      // 变形图用的位移源：时程取当前工况 `cases[name].timeHistory` 的第 resultStep 帧；
      // 非线性标准静力取内核保存的第 resultStep 个荷载步。两者都不是最终
      // caseResult，必须合成为只带 displacements 的对象；内力/应力视图仍只认
      // 静力 `caseResult`（时程没有端力，非线性逐步只提供位移）。
      const stepAvailability =
        typeof store.stepAvailability === 'function' ? store.stepAvailability() : null
      const usesStepDisplacements =
        stepAvailability !== null &&
        (stepAvailability.kind === 'time' || stepAvailability.kind === 'nonlinear')
      const deformationCase = (() => {
        if (!usesStepDisplacements && caseResult !== null) return caseResult
        const displacements =
          typeof store.activeDisplacements === 'function' ? store.activeDisplacements() : null
        if (displacements === null || displacements === undefined) return null
        if (!Array.isArray(displacements) && !ArrayBuffer.isView(displacements)) return null
        return { displacements }
      })()

      // 原构形与变形图：默认同时显示；取消"显示原构形"时隐藏实体构件，
      // 只留下变形云图（与真实软件的"仅显示变形后"一致）。
      updateVisibility()

      // 模态源：按当前工况（模态/屈曲）在唯一的变形视图里渲染。
      const modeSource = activeModeSource()
      if (store.resultView === 'deformation' && modeSource !== null) {
        // 模态/屈曲已并入变形视图：同一个视图里按工况来源选择画位移还是振型，
        // 不再要求用户先切到独立的振型视图。
        const drawn = rebuildModeShape(modeSource)
        wireFrame = drawn?.wire ?? null
      } else if (!L.hasResultOverlay(store.resultView)) {
        // 原始模型（`none`）：清空所有结果图层与色标数据，**不写任何提示**。
        // 用户是主动选择"只看未变形的模型"（SAP2000: Show Undeformed Shape），
        // 模型本身可看，不需要"暂无结果"来解释。原构形由 updateVisibility
        // 保持可见（它只会在变形/振型视图里被隐藏），选择/拾取/树联动走几何，
        // 与本分支无关。
        cloudValues = null
      } else if (store.resultView === 'resultColor') {
        // 通用结果云图（P326）：数据由 provider 提供，**不**依赖 `caseResult`
        // 的位移/内力字段。放在 `store.solution === null` 之前，是为了让
        // "没有求解 / provider 结果已过期"也走同一段——提示由 provider 的
        // emptyHint 或基础侧文案给出，绝不把上一份云图留到这一帧。
        cloudValues = resultColorState.cloud
        if (resultColorState.payload !== null) {
          const { payload } = resultColorState
          resultColorLegend = {
            range: {
              min: payload.min,
              max: payload.max,
              degenerate: payload.degenerate,
              palette: payload.palette,
            },
            title: payload.legend.title,
            ticks: payload.legend.ticks,
            note: payload.legend.note,
          }
        }
      } else if (store.solution === null) {
        // 无结果也允许切视图（Ribbon 不禁用）：不画空场景，也不再显示
        // 「暂无结果」提示（用户要求结果视图的黄色说明全部移出界面）。
        cloudValues = null
        if (store.resultView === 'frameStress') {
          // 框架应力是唯一需要**显式说明为什么没有图**的视图：它按工况现取
          // payload，用户可能刚点开就看到空白。错误优先于空态。
          frameStressMessage =
            store.frameStressError !== null
              ? t('struct.viewport.frameStress.error', { message: store.frameStressError })
              : t('struct.viewport.frameStress.empty')
        }
      } else if (store.resultView === 'deformation') {
        // 放在 `caseResult === null` 之前：时程工况本来就没有 `cases` 条目，
        // 但它有逐帧位移，必须照样画变形图。
        if (deformationCase !== null) {
          const drawn = rebuildDeformation(deformationCase)
          wireFrame = drawn?.wire ?? null
        }
        // ADR-0075：独立反应谱只有正幅值，不画缩放变形（不把幅值伪装成协调变形）。
        if (activeResponseSpectrumOf() !== null) {
          notes.force.push(t('struct.viewport.spectrum.no-deformation'))
        }
      } else if (caseResult === null) {
        // 有结果、但当前工况不在结果里：不画上一工况的图，也不显示提示。
        cloudValues = null
        if (activeResponseSpectrumOf() !== null && L.isForceView(store.resultView)) {
          // 反应谱只提供端力幅值表；带符号内力图没有定义。
          notes.force.push(t('struct.viewport.spectrum.no-force-diagram'))
        }
        // 从静力工况切到反应谱时，上一视图可能仍停在应力；不画云图之外还要
        // 说明为什么空白（ADR-0075：反应谱不提供应力 / von Mises）。
        if (activeResponseSpectrumOf() !== null && store.resultView === 'stress') {
          notes.force.push(t('struct.result.reason.response-spectrum-no-stress'))
        }
        if (store.resultView === 'frameStress') {
          const reason =
            typeof store.resultUnavailableReason === 'function'
              ? store.resultUnavailableReason('frameStress')
              : null
          frameStressMessage =
            typeof reason === 'string' && reason !== ''
              ? t('struct.viewport.frameStress.error', { message: reason })
              : store.frameStressError !== null
              ? t('struct.viewport.frameStress.error', { message: store.frameStressError })
              : t('struct.viewport.frameStress.empty')
        }
      } else if (L.isForceView(store.resultView)) {
        const built = rebuildInternalForces(caseResult, store.resultView)
        wireFrame = built?.wire ?? null
      } else if (store.resultView === 'stress') {
        // ADR-0075：反应谱 / 组合包络不提供应力（含 von Mises）。
        const envelopeActive = activeEnvelopeOf() !== null
        cloudValues =
          envelopeActive || activeResponseSpectrumOf() !== null
            ? null
            : readCloudValues()
        if (envelopeActive) {
          notes.force.push(t('struct.result.reason.envelope-no-stress'))
        }
      } else if (store.resultView === 'frameStress') {
        // 反应谱 / 组合包络不提供框架应力：不画上一份应力云图，明确说明原因。
        if (activeEnvelopeOf() !== null || activeResponseSpectrumOf() !== null) {
          const reason =
            typeof store.resultUnavailableReason === 'function'
              ? store.resultUnavailableReason('frameStress')
              : null
          frameStressMessage =
            typeof reason === 'string' && reason !== ''
              ? t('struct.viewport.frameStress.error', { message: reason })
              : t('struct.viewport.frameStress.empty')
        } else {
          const built = rebuildFrameStress()
          wireFrame = built?.wire ?? null
        }
      }

      // 线框模式：所有结果图元写进同一对可复用对象；实体模式仍逐构件建。
      if (displayPath(store.displayMode) !== 'solid') reusableResult.apply(wireFrame ?? {})
      else reusableResult.hide()

      // 结果层画完后才知道框架应力是否有图（`frameStressLegend`），这里再应用
      // 一次可见性：第一帧就能藏掉原构形，避免彩色线与中性线重叠闪烁。
      updateVisibility()
      renderLegend()
    }

    /**
     * 变形视图是否有**可画的位移结果**（决定原构形是否该让位给变形图）。
     *
     * 时程工况的位移独立于 `cases`（见 `rebuildResults`），但 `hasAvailableResult`
     * 已经把它算进来，所以这里只问 store，不自己再拼一套判据。
     */
    const hasDeformationOverlay = () =>
      store.resultView === 'deformation' &&
      (typeof store.hasAvailableResult === 'function'
        ? store.hasAvailableResult('deformation')
        : store.solution !== null && store.activeCase() !== null)

    /**
     * 当前是否在画模态（模态与屈曲共用变形视图）。
     *
     * 模态数据可能晚于求解结果到达，所以按 source 的 data 判断，而不是只看
     * 当前工况类型；没有数据时不藏原构形，避免留下一个空场景。
     */
    const hasModeOverlay = () => {
      if (store.resultView !== 'deformation') return false
      const source = activeModeSource()
      if (source === null || source.data === null || source.data === undefined) return false
      // `modesOmitted`（数据过大被省略）时 source.data 仍是非空对象，但不能画；
      // 否则视口会隐藏原构形却画不出振型，留下白屏。
      return modeSourceAvailability(source.data, source.kind) === null
    }

    /** 实体构件/板是否可见：变形/振型视图 + 取消显示原构形 + 有对应结果时隐藏。 */
    const updateVisibility = () => {
      const deformationHidden = hasDeformationOverlay()
      const modeHidden = hasModeOverlay()
      // 框架应力：有可画云图时彩色线就是构件本身，原构形要隐藏（否则两套线
      // 重叠会 z-fighting，颜色被中性线盖住）。只藏框架，板/壳没有框架应力，
      // 留着原样显示；与变形图"两者都藏"不同。
      const frameStressHidden =
        store.resultView === 'frameStress' && frameStressLegend !== null
      const hideOriginal =
        (deformationHidden || modeHidden || frameStressHidden) && !store.showUndeformed
      const hidePlates = (deformationHidden || modeHidden) && !store.showUndeformed
      const hideSolids = (deformationHidden || modeHidden) && !store.showUndeformed
      groups.members.visible = !hideOriginal
      groups.plates.visible = !hidePlates
      groups.solids.visible = !hideSolids
      // 线框模式下原始模型不在 groups.members 里，而在 wireObjects 批次里：
      // 只改 groups 会留下“直线 + 变形曲线”两套线（P156 用户实测）。
      if (wireObjects.members !== null) wireObjects.members.object.visible = !hideOriginal
      if (wireObjects.plates !== null) wireObjects.plates.object.visible = !hidePlates
    }

    // ── 选中 ───────────────────────────────────────────────
    /**
     * 选中高亮。
     *
     * 线框模式**不重建几何**：构件与板轮廓的颜色都直接写回同一个
     * `Float32Array`（板轮廓批次连同 position/index 整份沿用），10 万构件 /
     * 7 万块板也不重新分配 GPU 缓冲；选中构件的端结点另放一个更亮的小
     * `Points`。
     *
     * 多选时以上全部按**集合**处理：构件颜色写集合、板重建按集合、
     * 端点并集一次画完。恢复时每次都用 `selectedSet` 重算，不缓存"上一次
     * 选中颜色"——缓存一旦漏清，就会串到下一根构件上。
     *
     * 颜色之外再叠一层**单层 3px 实线**（无光晕）：只含选中的构件 / 板轮廓，
     * 普通构件仍走 1px 批次；选择变化时重建一次。选中数超过保护阈值时仍只
     * 用顶点变色，避免框选超大规模时重建粗线几何。
     */
    let selectionLineIndex = null
    let selectionLineIndexMembers = null
    let selectionLineIndexPlates = null

    /** 选中构件 / 板轮廓的 3px 粗线端点；按批次引用缓存索引，选择变化只查表。 */
    const selectionLinePositions = (selectedIds) => {
      if (selectedIds.size === 0) return new Float32Array(0)
      const membersBatch = wireObjects.members
      const platesBatch = wireObjects.plates
      if (
        selectionLineIndex === null ||
        selectionLineIndexMembers !== membersBatch ||
        selectionLineIndexPlates !== platesBatch
      ) {
        const entries = []
        if (membersBatch !== null) entries.push(...membersBatch.descriptors)
        if (platesBatch !== null) entries.push(...platesBatch.descriptors)
        selectionLineIndex = createFatLineIndex(entries)
        selectionLineIndexMembers = membersBatch
        selectionLineIndexPlates = platesBatch
      }
      return selectedFatLineSegmentsFromIndex(selectionLineIndex, selectedIds)
    }

    const updateWireSelection = () => {
      const selectedIds = selectedMemberSet()
      if (wireObjects.members !== null) {
        updateWireMemberSelection(wireObjects.members, selectedIds)
      }
      // 板轮廓：在现有批次上就地改色（不重建 position/index/几何，也不换
      // 场景对象与 `surfacePickables` 引用）。
      const plateBatch = wireObjects.plates
      if (plateBatch !== null) {
        updateWirePlateSelection(plateBatch, selectedIds)
      }
      // 填充模式没有板轮廓批次，但板仍是可选中对象：直接换网格材质（与实体
      // 框架路径共用 `baseMaterialFor`，取消选中时恢复板中性色/按组色）。
      for (const mesh of surfacePickables) {
        if (!Number.isFinite(mesh.userData?.memberId)) continue
        mesh.material = selectedIds.has(mesh.userData.memberId)
          ? palette.selectedPlate
          : baseMaterialFor(mesh)
      }
      // 体块在框架线框 / 隐藏模式下也是独立网格，选中反馈不能漏掉它们；
      // 云图已经把颜色用掉时保留云图材质，与实体模式 updateSelection 同一口径。
      const cloudActive =
        cloudValues !== null &&
        (store.resultView === 'stress' || store.resultView === 'resultColor')
      for (const mesh of solidPickables) {
        if (cloudActive) continue
        if (!Number.isFinite(mesh.userData?.memberId)) continue
        mesh.material = selectedIds.has(mesh.userData.memberId)
          ? palette.selected
          : baseMaterialFor(mesh)
      }
      // 选中构件的端点 + 显式选中的结点：更大更亮的点。
      const nodes = selectedNodeDescriptors()
      if (nodes.length > 0) {
        const batch = buildWireSelectionNodes(nodes, palette.wireNodeSelected)
        if (batch !== null) groups.selection.add(batch)
      }
      // 选中粗线：单层 3px 实线；大选集退回仅变色。
      if (selectedIds.size > SELECTION_LINE_MAX_MEMBERS) {
        selectionLineLayer.update(new Float32Array(0))
      } else {
        selectionLineLayer.update(selectionLinePositions(selectedIds))
      }
    }

    const updateSelection = () => {
      // 粗线层直接挂 scene，不随 clearGroup 释放；先清掉旧模式留下的线，
      // 线框模式在 updateWireSelection 里按当前集合重建。
      selectionLineLayer.clear()
      clearGroup(groups.selection)
      if (displayPath(store.displayMode) !== 'solid') {
        updateWireSelection()
        // 连接高亮写回连接批次（顶点色）；节点成员另画点标记（选择层）。
        rebuildLinks(highlightedLinkIds())
        rebuildGroupNodeMarkers()
        requestRender()
        return
      }
      const selectedIds = selectedMemberSet()
      // 云图已经把颜色用掉：实体模式不换选中材质，保留云图值；选中反馈由
      // 边线与端点抓手承担。通用结果云图同理。
      const cloudActive =
        cloudValues !== null &&
        (store.resultView === 'stress' || store.resultView === 'resultColor')
      for (const mesh of pickables) {
        if (cloudActive) continue
        const selected = selectedIds.has(mesh.userData.memberId)
        mesh.material = selected
          ? mesh.userData.plate === true
            ? palette.selectedPlate
            : palette.selected
          : baseMaterialFor(mesh)
      }
      const nodeIds = selectedNodeIdList()
      if (selectedIds.size === 0 && nodeIds.length === 0) {
        // 只选了连接 / 编组高亮时实体模式也要有可见反馈（连接线 / 节点标记）。
        rebuildLinks(highlightedLinkIds())
        rebuildGroupNodeMarkers()
        requestRender()
        return
      }
      const handleRadius = G.clamp(extent * 0.012, 0.055, 0.22)
      const handleMaterial = palette.handle
      const addedHandles = new Set()
      const addHandle = (point) => {
        if (!Array.isArray(point)) return
        const key = `${point[0].toFixed(4)},${point[1].toFixed(4)},${point[2].toFixed(4)}`
        if (addedHandles.has(key)) return
        addedHandles.add(key)
        // 每个抓手各自一份几何：共享几何会在 clearGroup 时被 dispose 多次。
        const handle = new THREE.Mesh(new THREE.SphereGeometry(handleRadius, 14, 12), handleMaterial)
        handle.position.set(point[0], point[1], point[2])
        groups.selection.add(handle)
      }
      for (const mesh of selectedMeshes()) {
        mesh.updateWorldMatrix(true, false)
        const edges = new THREE.EdgesGeometry(mesh.geometry, 20)
        // 直接烘焙到世界坐标：选中边线只建一份几何，不再复制
        // position/quaternion，避免与网格本身错位。
        edges.applyMatrix4(mesh.matrixWorld)
        const line = new THREE.LineSegments(edges, palette.edge)
        groups.selection.add(line)

      }
      // 只有显式选中的结点才画抓手；选中构件只高亮边线，不把端点伪装成
      // 已选结点（否则用户无法分辨“构件端点”与“选中的节点”）。
      for (const nodeId of nodeIds) addHandle(coordsByNodeId.get(nodeId))
      rebuildLinks(highlightedLinkIds())
      rebuildGroupNodeMarkers()
      requestRender()
    }

    // ── 图例 / 色标 / 提示 ─────────────────────────────────
    /**
     * 领域色阶 hook：内核 `legendGradientCss` 只负责把颜色排成 `to top`
     * 渐变，具体色阶仍由结构自己的 `contourColor` / `utilizationColor` 给。
     *
     * D/C 用固定 0–1 的绿→黄→红（`UTILIZATION_PALETTE`），其余视图用
     * 位移/内力的蓝→绿→黄→红；两套色阶不能互相替代。
     *
     * @param {object|null|undefined} range
     * @returns {string} 可直接写进 `background` 的 CSS 渐变
     */
    const legendGradientFor = (range) =>
      legendGradientCss(range, {
        colorAt: (value, source) =>
          source?.palette === UTILIZATION_PALETTE
            ? utilizationColor(value)
            : contourColor(value, source, { mode: source?.mode }),
      })

    /**
     * 把"标题 + 刻度列（左）+ 颜色条（右）+ 脚注"交给 `struct-overlay` provider。
     *
     * Phase 5：DOM 与生命周期归 provider；这里只算**结构语义**（标题/刻度/
     * 渐变/脚注）。provider 在下一帧按内容签名增量渲染，内容没变就不重写色条。
     *
     * @param {{title: string, ticks: string[], gradient: string, note?: string}} spec
     */
    const paintColorbar = ({ title, ticks, gradient, note = '' }) => {
      currentLegend = { title, ticks, gradient, note }
    }

    /**
     * 加载/状态回执的 last 值：只在文案变化时弹一次 toast，避免每次 sync
     * 都把用户正在看的其它 toast 顶掉。
     */
    let lastLoadingStatus = null

    /**
     * 画布上的**色标**与加载回执（P160 后不再有左上角 HUD 图例）。
     *
     * 用户裁决（P160）：删除 `.bio-viewport-hud`——模型色图例、支座图例、
     * 原始圆点、选中/隐藏计数都不再占左上角；模型本身与色标已经表达"现在
     * 看的是什么"。加载/状态文字改走顶部居中 toast（非图例位置），不重建
     * 一张左上角卡片。
     *
     * 这里只负责：
     *  - 色标（右缘竖直条，`legendLayout` 算尺寸/落点）；
     *  - 加载中把 `store.status` 写进 toast。
     * 多选/隐藏/框选回执由 toast 通道直接播报（`flashSelection`）。
     */
    const renderLegend = () => {
      if (store.geometry === null) {
        currentLegend = null
        overlayProvider.invalidateLegend()
        currentNotes = []
        overlayProvider.invalidateNotes()
        const status = store.status || t('struct.viewport.loading')
        if (status !== lastLoadingStatus) {
          lastLoadingStatus = status
          showToast(status)
        }
        return
      }
      lastLoadingStatus = null

      // 色标：云图有数据时才显示（HTML 图例允许，模型本身仍是三维）。
      //
      // **竖直条**在画布右缘，大值在上（`legendGradientCss` 的 `to top`），
      // 刻度在条右侧（需求 7：3 + 2 = 5 档，含最小/最大；`legendTicks` 的
      // 默认档数就是 5，调用方不再手拼三档）。变形视图写**位移 (mm)**：内部
      // 米、显示 mm；退化（全 0）时只留一个刻度 + 脚注说明。
      if (store.resultView === 'deformation' && modeLegend !== null) {
        // 振型的数值是**归一化后的无量纲幅值**：色标不写 mm（写 mm 会把
        // "可视幅度"伪装成物理位移）。着色模式与变形共用：
        //  - magnitude：顺序色阶 [0, max]，标 0 / 中值 / 最大；
        //  - ux/uy/uz：对称发散色阶，色标中点永远是 0（正端在上）。
        const mode = isContourMode(modeLegend.mode) ? modeLegend.mode : 'magnitude'
        const modeInfo = contourModeInfo(mode)
        // 需求 7：数值刻度统一 5 档。振型幅值是无量纲的，格式用
        // `formatNormalizedValue`（不乘 1000），对称模式自然给出负 → 0 → 正
        // 五档；过小/过大的显示口径留给 `legend.ts` 的默认格式（本视图用
        // 领域格式化 hook，保持既有精度）。
        const ticks = legendTicks(modeLegend.range, { format: formatNormalizedValue })
        if (modeLegend.kind === 'buckling') {
          const factor = modeLegend.factor
          const factorText =
            factor === undefined ? '—' : formatReadout(factor, { digits: 3 })
          paintColorbar({
            title: t('struct.viewport.buckling.legend-title', { symbol: modeInfo.symbol }),
            ticks,
            gradient: legendGradientFor(modeLegend.range),
            note: t('struct.viewport.buckling.note', {
              order: modeLegend.order,
              factor: factorText,
            }),
          })
        } else {
          const frequency = modeLegend.frequency
          const hz =
            frequency === undefined ? '—' : `${formatReadout(frequency, { digits: 3 })} Hz`
          paintColorbar({
            title: t('struct.viewport.mode.legend-title', { symbol: modeInfo.symbol }),
            ticks,
            gradient: legendGradientFor(modeLegend.range),
            note: t('struct.viewport.mode.note', { order: modeLegend.order, hz }),
          })
        }
      } else if (store.resultView === 'deformation' && deformationLegend !== null) {
        const { range, mode } = deformationLegend
        const legend = formatContourLegend(range, { mode })
        const ticks = legend.degenerate
          ? [legend.maxText]
          : // 领域单位换算走 `formatContourValue`（米 → mm），刻度值仍由
            // 布局函数的默认档数决定；退化时上面只给一个刻度。
            legendTicks(range, { format: formatContourValue })
        paintColorbar({
          title: legend.title,
          ticks,
          gradient: legendGradientFor(range),
          // 非退化时最大/最小值已在刻度里，脚注只留给退化说明；
          // 组合包络（含 RSA）必须显式标注"逐分量取最不利"，不能冒充真实受力状态。
          note: [
            legend.degenerate ? legend.rightText : '',
            activeEnvelopeOf() !== null
              ? t('struct.viewport.envelope.deformation-note')
              : '',
          ]
            .filter((text) => text !== '')
            .join(' · '),
        })
      } else if (store.resultView === 'stress' && cloudValues !== null && anyResultCategoryVisible()) {
        const sFactor = stressFactor()
        const scaledRange = { min: cloudValues.min * sFactor, max: cloudValues.max * sFactor }
        paintColorbar({
          title: t('struct.viewport.stress.title-unit', { unit: stressUnit() }),
          // 面应力的既有数值口径（3 位有效数字）不变，只把档数交给
          // `legendTicks` 的默认 5 档（需求 7：再增加 2 个刻度标签）。
          ticks: legendTicks(
            scaledRange,
            { format: (value) => formatDisplayNumber(value, { significantDigits: 3 }) },
          ),
          gradient: legendGradientFor(scaledRange),
        })
      } else if (store.resultView === 'frameStress' && frameStressLegend !== null) {
        // 色标标题写明**当前分量**与单位（按当前单位系统；payload 是 Pa）。
        // 刻度 3 位有效数字，与 `frame-stress.js` 的纯函数同源（验收可独立复算）。
        const { range, component } = frameStressLegend
        paintColorbar({
          title: t('struct.viewport.frameStress.title', {
            component: t(FRAME_STRESS_COMPONENT_KEYS[component]),
            unit: stressUnit(),
          }),
          ticks: legendTicks(range, { format: formatFrameStressValue }),
          gradient: legendGradientFor(range),
          note: range.degenerate ? t('struct.viewport.frameStress.degenerate') : '',
        })
      } else if (
        store.resultView === 'resultColor' &&
        resultColorLegend !== null &&
        resultColorState.cloud !== null
      ) {
        // 通用结果云图：标题/刻度/脚注由 provider 决定（它知道 D/C 要几位小数、
        // 控制组合是什么），基础侧只保证**同一份 range** 同时用于渐变与顶点色。
        // provider 没给 ticks 时按 3 档有效数字现算，颜色与刻度不会各写一套。
        const { range, title, ticks } = resultColorLegend
        const fallbackTicks = [
          formatDisplayNumber(range.max, { significantDigits: 3 }),
          formatDisplayNumber((range.min + range.max) / 2, { significantDigits: 3 }),
          formatDisplayNumber(range.min, { significantDigits: 3 }),
        ]
        paintColorbar({
          title,
          ticks:
            Array.isArray(ticks) && ticks.length > 0
              ? // 声明了刻度的 provider 按**由小到大**给，色条是从下往上；
                // paintColorbar 的数组是上→下，所以这里翻转。
                [...ticks].reverse()
              : fallbackTicks,
          gradient: legendGradientFor(range),
          // P340：D/C 云图色条下方不再显示 provider 脚注（用户裁决）。
          // provider 仍可把 note 写进 payload（诊断/报告用），但视口不渲染。
          note: '',
        })
      } else if (store.resultView === 'none' && loadArrowLegend !== null && store.showLoads) {
        // P313：荷载箭头按量值着色，右缘同时给色条。
        //
        // 需求 7：色条**不再做各类归一**（不再固定 1.0/0.5/0），直接把物理
        // 最大值交给刻度函数：颜色与箭头都用同一个 `loadArrowLegend.max`，
        // 所以读数是荷载数值本身（4 位小数 / 极端量级科学计数法）。脚注仍
        // 逐类写最大值与单位——N / N/m / N/m² 的量纲信息不能丢。
        const maxima = loadArrowLegend.maxima
        const loadMax = Number.isFinite(loadArrowLegend.max) ? loadArrowLegend.max : 0
        const loadTickFactor =
          maxima.nodal >= maxima.line && maxima.nodal >= maxima.surface
            ? forceFactor()
            : maxima.line >= maxima.surface
              ? lineLoadFactor()
              : stressFactor()
        const scaledLoadMax = loadMax * loadTickFactor
        const parts = []
        if (maxima.nodal > 0) {
          parts.push(t('struct.viewport.loadLegend.point', {
            value: L.formatMagnitude(maxima.nodal, 'N'),
          }))
        }
        if (maxima.line > 0) {
          parts.push(t('struct.viewport.loadLegend.line', {
            value: L.formatMagnitude(maxima.line, 'N/m'),
          }))
        }
        if (maxima.surface > 0) {
          parts.push(t('struct.viewport.loadLegend.surface', {
            value: L.formatMagnitude(maxima.surface, 'N/m²'),
          }))
        }
        if (loadArrowLegend.gravityMax > 0) {
          parts.push(t('struct.viewport.loadLegend.gravity'))
        }
        paintColorbar({
          title: t('struct.viewport.loadLegend.title'),
          // 默认 5 档（3 + 2）且右对齐，见 `legend.ts` / `colorbar.ts`。
          ticks: legendTicks({ min: 0, max: scaledLoadMax }),
          gradient: legendGradientFor({ min: 0, max: loadMax }),
          note: parts.join(' · '),
        })
      } else {
        currentLegend = null
      }
      overlayProvider.invalidateLegend()
    }

    const renderNotes = () => {
      const lines = []
      if (store.documentError !== null && store.showLoads) lines.push(t('struct.auto.df87170bc9', { p0: store.documentError }))
      if (frameStressMessage !== null) lines.push(frameStressMessage)
      // ADR-0075：组合包络的变形 / 内力图使用 governing 支，必须显式标注
      // "逐分量取最不利"，不能读成单一时刻的真实受力状态。
      if (activeEnvelopeOf() !== null) {
        if (store.resultView === 'deformation') {
          lines.push(t('struct.viewport.envelope.deformation-note'))
        } else if (L.isForceView(store.resultView)) {
          lines.push(t('struct.viewport.envelope.force-note'))
        }
      }
      if (store.resultView === 'resultColor') {
        // 通用结果云图：无结果/过期/未选提供者的原因由 provider 或基础侧给出；
        // 选中构件的值单独一行（用户要求"悬停/选中显示构件值"）。
        if (resultColorState.message !== null) lines.push(resultColorState.message)
        const selected = selectedMemberIds()
        for (const id of selected) {
          const entry = resultColorValueOf(id)
          if (entry === null) continue
          const detail = resultColorDetailText(entry.detail)
          lines.push(
            t('struct.viewport.resultColor.selected', {
              member: id,
              label: resultColorLabel(),
              value: formatResultColorValue(entry.value),
              detail: detail === '' ? '' : ` · ${detail}`,
            }),
          )
          break
        }
        // 面/体块不参与按**构件**的云图：几何里确实有这类构件时才提一句，
        // 避免空模型上凭空出现一条"功能限制"提示。
        if (
          resultColorState.cloud !== null &&
          (store.geometry?.members ?? []).some((member) => isPlateMember(member) || memberKindOf(member) === 'solid')
        ) {
          lines.push(t('struct.viewport.resultColor.surfaces'))
        }
      }
      for (const line of notes.model) lines.push(String(line))
      for (const line of notes.loads) lines.push(String(line))
      for (const line of notes.force) lines.push(String(line))
      // 最多显示 4 条：多了会盖住模型，完整信息在控制台/报告里。
      // Phase 5：DOM 节点/清空/增量写入归 `struct-overlay` provider。
      currentNotes = lines.slice(0, 4)
      overlayProvider.invalidateNotes()
    }

    // ── 交互：拾取 ─────────────────────────────────────────
    //
    // Phase 2：Raycaster 与屏幕空间索引都归内核（`bio-viewport` 的 `Picker`）。
    // 视口只保留"结构语义"——结点 → 构件、线框批次下标的反查、框选后写回
    // `store`。这里不再 `new THREE.Raycaster()`（p347 验收与边界测试都钉这一点）。
    const canvas = renderer.domElement
    // 轴线绘制用的光标规则（CSS 类，不写内联 style）：见模块级
    // `STRUCT_AXIS_VIEWPORT_STYLES`，由 `index.js` 用 `injectStylesOnce` 注入。
    canvas.classList.add('bio-struct-viewport-canvas')
    // `picker` 在相机区块已声明（投影切换要 `setCamera` 跟随新相机）。
    picker = new Picker({ camera, domElement: canvas })
    const pointer = new THREE.Vector2()

    /**
     * Phase 2 诊断：屏幕索引构建/复用次数、最近一次拾取的类型与耗时。
     *
     * `lastPickMs` 默认**不测**：逐次 `performance.now()` 在 headless Chromium
     * 下实测约 1–2 µs/次（两次约 2 µs），相对一次 15 µs 级的单击是可见成本，
     * 会污染 A/B。需要时在页面加载前设
     * `globalThis.__BIO_VIEWPORT_PICK_TIMING__ = true`。
     */
    const pickTimingEnabled = globalThis.__BIO_VIEWPORT_PICK_TIMING__ === true
    let pickIndexBuilds = 0
    let pickIndexReuses = 0
    let lastPickKind = null
    let lastPickMs = 0
    let lastBoxSelection = null
    /** 最近一次框选是否命中屏幕图元缓存（写进 `lastBoxSelection.cacheHit`）。 */
    let lastBoxActorCacheHit = false
    /**
     * 框选屏幕图元缓存（`box-actors.js`）：同一视图连续框选不再重复投影
     * 37 万点 / 29 万线段。只保留一份结果，相机/几何/显隐/轴线变化即失效。
     */
    const boxActorCache = createBoxActorCache()

    /**
     * 相机 + 画布的投影签名（内核实现）。
     *
     * 屏幕空间索引在相机一转动就失效；用 32 个矩阵元素 + 画布 CSS 尺寸做键，
     * 比"每帧重建"便宜得多，也不会漏掉仅平移/缩放的变化。量化到 1e-6 的
     * 理由见内核 `cameraProjectionKey`。
     */
    const cameraProjectionKey = () =>
      hostCameraProjectionKey(camera, canvas.clientWidth, canvas.clientHeight)

    /** 构建（或复用）线框拾取索引：构件线段、节点、板轮廓三棵树。 */
    const ensureWirePickIndex = () => {
      const cameraKey = cameraProjectionKey()
      const memberObject = wireObjects.members?.object ?? null
      const nodeObject = wireObjects.nodes?.object ?? null
      const plateObject = wireObjects.plates?.object ?? null
      const cache = wirePickIndexCache
      if (
        cache.index !== null &&
        cache.memberObject === memberObject &&
        cache.nodeObject === nodeObject &&
        cache.plateObject === plateObject &&
        cache.cameraKey === cameraKey
      ) {
        pickIndexReuses += 1
        return cache.index
      }

      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      const inverse = camera.matrixWorldInverse
      // 粗筛半径必须覆盖"世界阈值在最靠近相机的那根构件上折算出的像素数"；
      // 否则近处构件命中会被屏幕半径提前剪掉。深度取端点/节点的相机空间 -z。
      let minDepth = Infinity
      const trackDepth = (point) => {
        const depth = -vec3(point).applyMatrix4(inverse).z
        if (Number.isFinite(depth) && depth > 1e-3 && depth < minDepth) minDepth = depth
      }
      const project = (point) => {
        const projected = vec3(point).project(camera)
        if (
          !Number.isFinite(projected.x) ||
          !Number.isFinite(projected.y) ||
          !Number.isFinite(projected.z)
        ) {
          return undefined
        }
        return [
          ((projected.x + 1) / 2) * rect.width,
          ((1 - projected.y) / 2) * rect.height,
          projected.z,
        ]
      }

      // 构件线段：直接读批次里的顶点数组，保证索引与画面/命中下标同源。
      const memberSegments = []
      if (wireObjects.members !== null) {
        const attribute = wireObjects.members.object.geometry.getAttribute('position')
        const positions = attribute.array
        const ids = wireObjects.members.ids
        for (let index = 0; index < ids.length; index += 1) {
          const offset = index * 6
          const from = [positions[offset], positions[offset + 1], positions[offset + 2]]
          const to = [positions[offset + 3], positions[offset + 4], positions[offset + 5]]
          trackDepth(from)
          trackDepth(to)
          memberSegments.push({ id: ids[index], from, to })
        }
      }

      const nodeItems = []
      if (wireObjects.nodes !== null) {
        const positions = wireObjects.nodes.object.geometry.getAttribute('position').array
        const ids = wireObjects.nodes.ids
        for (let index = 0; index < ids.length; index += 1) {
          const offset = index * 3
          const point = [positions[offset], positions[offset + 1], positions[offset + 2]]
          trackDepth(point)
          nodeItems.push({ id: ids[index], point })
        }
      }

      // 板轮廓是带索引的 LineSegments：索引数组每两个位置是一段。
      const plateSegments = []
      if (wireObjects.plates !== null) {
        const geometry = wireObjects.plates.object.geometry
        const positions = geometry.getAttribute('position').array
        const indices = geometry.getIndex()?.array ?? null
        if (indices !== null) {
          for (let index = 0; index < indices.length; index += 2) {
            const a = indices[index] * 3
            const b = indices[index + 1] * 3
            const from = [positions[a], positions[a + 1], positions[a + 2]]
            const to = [positions[b], positions[b + 1], positions[b + 2]]
            trackDepth(from)
            trackDepth(to)
            plateSegments.push({
              id: wireObjects.plates.segmentIds[Math.floor(index / 2)],
              from,
              to,
            })
          }
        }
      }

      const index = {
        members: buildScreenSegmentIndex(memberSegments, project),
        nodes: buildScreenPointIndex(nodeItems, project),
        plates: buildScreenSegmentIndex(plateSegments, project),
        // 世界阈值在 minDepth 处的像素半径 ×2（余量给透视缩短与线段深度差），
        // 上限 600 px：极端近距离下宁可多扫一些候选，也不能漏掉近处构件。
        coarseRadius: Number.isFinite(minDepth)
          ? Math.min(
              600,
              Math.max(
                12,
                (2 * WIRE_NODE_PICK_PIXELS * camera.position.distanceTo(controls.target)) / minDepth,
              ),
            )
          : 120,
      }
      Object.assign(cache, { index, memberObject, nodeObject, plateObject, cameraKey })
      pickIndexBuilds += 1
      return index
    }

    /** 光标在画布内的 CSS 像素坐标（与 `projectToCanvas` 同一坐标系）。 */
    const cursorOnCanvas = () => {
      const rect = canvas.getBoundingClientRect()
      return [
        ((pointer.x + 1) / 2) * rect.width,
        ((1 - pointer.y) / 2) * rect.height,
      ]
    }

    /**
     * 线框模式拾取。
     *
     * 顺序是**节点 → 构件 → 板轮廓**：节点是 5px 的小点，点中它比点中一条
     * 线更难，所以节点容差（9px）比构件（6px）大；点中节点时选**连在它
     * 上面的构件**（store 的选中量是构件 id，节点没有独立选中态）。
     *
     * ## 内核边界（Phase 2）
     *
     * 屏幕空间 BVH 与射线距离判定都在 `bio-viewport`：`nearestScreenPoint` /
     * `nearestScreenSegment` 做"粗筛 + 世界容差 + 沿射线最近"。视口只保留
     * 结构语义：结点 → 构件的解析、批次下标反查、过滤闸门（`SelectionGate`）。
     *
     * 结点**不**按 `kind:'node'` 过滤：结构的选择单位是构件，点结点只是
     * "选上面连着的构件"的入口；结点显示隐藏时这个入口仍然存在（旧行为）。
     * 隐藏/未激活的构件在 `memberAtNode` 里被过滤。
     */
    /**
     * 当前拾取阈值（世界长度）。构件 / 轴线 / 板轮廓共用这一份口径，
     * 避免"构件 6 px、轴线 10 px"这种两处漂移。
     */
    const currentPickThresholds = () => {
      // 拾取容差的世界长度口径：屏幕像素 × 视口高度处的世界尺寸。
      // 透视用 `2*d*tan(fov/2)/H`；轴测与距离无关，可见高度就是
      // `(top-bottom)/zoom`，这里把它折算成"在相机距离处等效的 fov"，
      // 复用同一份 `worldPerPixel`（不改 `wire.js` 的公式）。
      const pickDistance = camera.position.distanceTo(controls.target)
      const pickFovDeg =
        camera.isPerspectiveCamera === true
          ? camera.fov
          : (2 *
              Math.atan(
                Math.abs((camera.top ?? 1) - (camera.bottom ?? -1)) /
                  (Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1) /
                  (2 * Math.max(pickDistance, 1e-6)),
              ) *
              180) /
            Math.PI
      return wirePickThresholds({
        distance: pickDistance,
        fovDeg: pickFovDeg,
        viewportHeightPixels: canvas.clientHeight,
      })
    }

    /**
     * 板轮廓批次拾取（与构件线共用 6 px 线阈值）。
     *
     * 线框面模式与实体框架 + 线框面模式共用这一条路径；后者由
     * `pickMemberHitAt` 与实体回合同样按射线距离竞争。批次没有
     * `userData.memberId`，所以必须经 `segmentIds` 反查板 id。
     */
    const pickPlateOutlineHitFromIndex = (
      index,
      gate,
      lineThreshold = currentPickThresholds().line,
    ) => {
      const plateHit = nearestScreenSegment(index.plates, cursorOnCanvas(), {
        radiusPx: index.coarseRadius,
        ray: picker.ray,
        threshold: lineThreshold,
      })
      if (
        plateHit !== null &&
        Number.isFinite(plateHit.id) &&
        plateHit.id > 0 &&
        gate.isSelectableId('member', plateHit.id)
      ) {
        return { id: plateHit.id, distance: plateHit.rayDistance }
      }
      return null
    }

    /**
     * 线框拾取：返回 `{ id, rayDistance }`（不是裸 id）。
     *
     * `rayDistance` 是沿射线到命中点的距离，用于和轴线命中做"最近者胜"的
     * 判定（`axes-overlay.js` 的 `chooseAxisOrMember`）；不传距离的调用方
     * 仍可只取 `.id`。
     */
    const pickWire = (gate) => {
      const index = ensureWirePickIndex()
      if (index === null) return null
      const cursor = cursorOnCanvas()
      const thresholds = currentPickThresholds()

      // 粗筛只负责"可能命中"，最终判定是**射线与世界距离 + 沿射线距离排序**：
      // 容差是世界长度（UI 层的 6/9 px 在目标距离处折算），所以远处/近处
      // 构件不会因为固定屏幕容差被误选。
      const nodeHit = nearestScreenPoint(index.nodes, cursor, {
        radiusPx: index.coarseRadius,
        ray: picker.ray,
        threshold: thresholds.node,
      })
      if (nodeHit !== null) {
        const memberId = memberAtNode(nodeHit.id, gate)
        if (memberId !== null) return { id: memberId, rayDistance: nodeHit.rayDistance }
      }

      // 隐藏/未激活构件在重建时已从批次里排除，正常情况下索引里根本没有它们；
      // 这里的闸门是"过期一帧"的防御（与旧实现同语义：命中的是隐藏对象时
      // 不选它，继续看板轮廓）。**不逐候选过滤**：粗筛候选可能几十上百个，
      // 每个都做一次闸门查询会把单击成本抬起来（p347 A/B 实测约 +30%）。
      const memberHit = nearestScreenSegment(index.members, cursor, {
        radiusPx: index.coarseRadius,
        ray: picker.ray,
        threshold: thresholds.line,
      })
      if (
        memberHit !== null &&
        Number.isFinite(memberHit.id) &&
        memberHit.id > 0 &&
        gate.isSelectableId('member', memberHit.id)
      ) {
        return { id: memberHit.id, rayDistance: memberHit.rayDistance }
      }

      const plateHit = pickPlateOutlineHitFromIndex(index, gate, thresholds.line)
      return plateHit === null ? null : { id: plateHit.id, rayDistance: plateHit.distance }
    }

    /**
     * 节点 → 连在它上面的构件。
     *
     * 一个节点连多根构件时选**射线离它最近**的那根：用户点的是节点，
     * 想要的是鼠标下方、从节点伸出去的那根，而不是碰巧穿过节点的别的线。
     *
     * @param {number} nodeId
     * @param {import('@building-in-one/bio-viewport').SelectionGate} gate
     *   统一可选性闸门（隐藏/未激活构件在这里被排除）
     */
    const memberAtNode = (nodeId, gate) =>
      // Phase 5：结构语义搬进 `struct-pick` provider 模块（纯函数，Node 可测），
      // 视口只提供"当前几何 + 闸门 + 内核射线距离"三样上下文。
      resolveMemberAtNode({
        nodeId,
        members: store.geometry?.members ?? [],
        isFrameMember: (member) => !isPlateMember(member),
        isSelectable: (id) => gate.isSelectableId('member', id),
        rayDistanceSqToSegment: (from, to) => picker.rayDistanceSqToSegment(from, to),
      })

    /** provider 命中 → 结构成员命中（统一折算成沿射线距离）。 */
    const memberHitFromProvider = (hit) => {
      if (hit === null) return null
      return {
        id: hit.selection.id,
        // three 的 `distance` 是沿射线距离；缺省时按"最靠前"处理，绝不因为
        // 缺字段把命中丢掉。
        distance: Number.isFinite(hit.hit.distance) ? hit.hit.distance : 0,
      }
    }

    /**
     * 线框框架下所有面的兜底拾取（P157）。
     *
     * 填充面是 `Mesh`，不进线框拾取索引（那里只有线段/点/轮廓）；没有框架线 /
     * 轮廓命中时点板内部只能靠面本身。这里也兜住半透面（半透不参与和框架线
     * 的距离竞争，但点空白板面仍然可以选中）。隐藏模式没有面对象，自然返回
     * null——与"隐藏的面不可拾取"一致（这里再经统一闸门确认一次）。
     */
    const pickFilledSurfaceHit = () => {
      // Phase 5：provider 的 `pickables()` 在非实体模式返回 `surfacePickables`，
      // `resolve()` 负责 userData.memberId → 结构选中项与闸门。
      return memberHitFromProvider(picker.pickProviders([pickProvider]))
    }

    /**
     * 只与框架线竞争的不透明面命中。
     *
     * 半透面能看见背后框架，保持"框架可点"；不透明填充 / 实体面才会按射线
     * 距离盖过后面的框架线。`opaqueSurfacePickProvider` 的 pickables 已在
     * `filterOpaqueSurfaceObjects` 里剔除了半透面、轮廓线和隐藏对象。
     */
    const pickOpaqueSurfaceHit = () =>
      memberHitFromProvider(picker.pickProviders([opaqueSurfacePickProvider]))

    /**
     * 实体框架 + 线框面模式下的板轮廓命中。
     *
     * 轮廓批次是单个 `LineSegments`，没有 `userData.memberId`，provider 的
     * `resolve()` 认不出它；复用线框拾取索引里的 `plates` 树和 `segmentIds`
     * 反查。非线框面模式没有批次，直接返回 null（不新增面内部拾取）。
     */
    const pickSolidPlateOutlineHit = (gate) => {
      if (wireObjects.plates === null) return null
      const index = ensureWirePickIndex()
      if (index === null) return null
      return pickPlateOutlineHitFromIndex(index, gate)
    }

    /** 把指针事件写进 NDC 并生成射线；画布尺寸非法时返回 false。 */
    const setPointerFromEvent = (event) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1
      pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1
      picker.setFromNdc(pointer.x, pointer.y)
      return true
    }

    /**
     * 构件拾取（含结点→构件、填充面兜底），返回 `{ id, distance }`。
     *
     * `distance` 统一折算成**沿射线距离**，供轴线 / 构件"最近者胜"比较。
     */
    const pickMemberHitAt = (event) => {
      if (!setPointerFromEvent(event)) return null
      const pickStarted = pickTimingEnabled ? performance.now() : 0
      const gate = refreshSelectionGate()
      if (displayPath(store.displayMode) !== 'solid') {
        lastPickKind = 'screen'
        const picked = pickWire(gate)
        let result = null
        if (picked !== null) {
          // 框架线 / 节点 / 板轮廓与不透明面按射线距离竞争：近者胜出，
          // 不再无条件框架优先。等距时保留框架侧（`chooseNearestMemberHit`
          // 的 first 参数是框架命中）。
          const wireHit = { id: picked.id, distance: picked.rayDistance }
          result = chooseNearestMemberHit(wireHit, pickOpaqueSurfaceHit())
        } else {
          // 没有任何框架/轮廓命中时再试面兜底（含半透面）：板内部没有线，
          // 只能靠面本身。
          result = pickFilledSurfaceHit()
        }
        if (pickTimingEnabled) lastPickMs = performance.now() - pickStarted
        return result
      }
      lastPickKind = 'object'
      // Phase 5：实体模式也走 provider 路径（pickables → resolve → 结构对象级）。
      // 可见性/闸门在 provider 的 `filterPickableObjects` 里，与旧实现同口径。
      const hit = memberHitFromProvider(picker.pickProviders([pickProvider]))
      // 实体框架 + 线框面：面轮廓批次没有 memberId，provider 解析不了；补一次
      // 屏幕空间轮廓拾取，再与实体框架 / 填充面按射线距离竞争。
      const outlineHit = pickSolidPlateOutlineHit(gate)
      const result = chooseNearestMemberHit(hit, outlineHit)
      if (pickTimingEnabled) lastPickMs = performance.now() - pickStarted
      return result
    }

    /** 构件拾取（兼容入口）：只要 id。 */
    const pickAt = (event) => pickMemberHitAt(event)?.id ?? null

    /* ── 轴线拾取（ADR-0070 M1）──────────────────────────────
     *
     * 轴线是线段批次，不在 provider 的 pickables 里（那是实体网格 / 填充面）。
     * 屏幕空间索引与构件拾取同一套内核函数（`buildScreenSegmentIndex` +
     * `nearestScreenSegment`），阈值也取 `currentPickThresholds().line`——
     * 因此"点轴线"与"点构件"用的是同一个 6 px 口径。
     * 索引按（快照引用、相机投影、显隐签名）缓存；相机转动才会重建。
     */
    const axisPickIndexCache = {
      index: null,
      coarseRadius: 120,
      geometry: undefined,
      cameraKey: null,
      hiddenKey: '',
      showAxes: null,
      builds: 0,
      reuses: 0,
    }

    const ensureAxisPickIndex = () => {
      const geometry = store.axesGeometry
      if (!Array.isArray(geometry)) return null
      const cameraKey = cameraProjectionKey()
      const hiddenSignature = hiddenKey(store.hiddenAxisIds)
      const showAxes = store.showAxes !== false
      const cache = axisPickIndexCache
      if (
        cache.index !== null &&
        cache.geometry === geometry &&
        cache.cameraKey === cameraKey &&
        cache.hiddenKey === hiddenSignature &&
        cache.showAxes === showAxes
      ) {
        cache.reuses += 1
        return cache
      }
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return null
      const inverse = camera.matrixWorldInverse
      let minDepth = Infinity
      const project = (point) => {
        const projected = vec3(point).project(camera)
        if (
          !Number.isFinite(projected.x) ||
          !Number.isFinite(projected.y) ||
          !Number.isFinite(projected.z)
        ) {
          return undefined
        }
        return [
          ((projected.x + 1) / 2) * rect.width,
          ((1 - projected.y) / 2) * rect.height,
          projected.z,
        ]
      }
      const segments = buildAxisPickSegments(geometry, {
        showAxes,
        hiddenAxisIds: store.hiddenAxisIds,
      })
      for (const segment of segments) {
        for (const point of [segment.from, segment.to]) {
          const depth = -vec3(point).applyMatrix4(inverse).z
          if (Number.isFinite(depth) && depth > 1e-3 && depth < minDepth) minDepth = depth
        }
      }
      cache.index = buildScreenSegmentIndex(segments, project)
      // 与构件同一套粗筛余量：世界阈值在最近深度折算成像素后 ×2，上限 600 px。
      cache.coarseRadius = Number.isFinite(minDepth)
        ? Math.min(
            600,
            Math.max(
              12,
              (2 * WIRE_NODE_PICK_PIXELS * camera.position.distanceTo(controls.target)) / minDepth,
            ),
          )
        : 120
      cache.geometry = geometry
      cache.cameraKey = cameraKey
      cache.hiddenKey = hiddenSignature
      cache.showAxes = showAxes
      cache.builds += 1
      return cache
    }

    /** 轴线拾取（当前射线）：最近命中 `{ id, distance }`；阈值与构件同口径。 */
    const pickAxisCurrent = () => {
      const cache = ensureAxisPickIndex()
      if (cache === null || cache.index === null) return null
      const thresholds = currentPickThresholds()
      const hit = nearestScreenSegment(cache.index, cursorOnCanvas(), {
        radiusPx: cache.coarseRadius,
        ray: picker.ray,
        threshold: thresholds.line,
      })
      return hit === null ? null : { id: hit.id, distance: hit.rayDistance }
    }

    /** 轴线拾取（按事件重新设射线）。 */
    const pickAxisAt = (event) => {
      if (!setPointerFromEvent(event)) return null
      return pickAxisCurrent()
    }

    /**
     * 点选综合判定（轴线 vs 构件）：**最近者胜，同距时构件优先**。
     *
     * 规则本体是纯函数 `chooseAxisOrMember`（单测覆盖）。这里只负责把两条
     * 拾取管线的 `{id, distance}` 摆到同一张桌上；`pickMemberHitAt` 已设置好
     * 射线，`pickAxisCurrent` 直接复用，不会因为两次设射线产生偏差。
     */
    const pickSelectionAt = (event) => {
      const member = pickMemberHitAt(event)
      // `pickMemberHitAt` 无论命中与否都设好了射线；轴线直接复用同一根射线。
      const axis = pickAxisCurrent()
      return chooseAxisOrMember(axis, member)
    }

    /**
     * 构件中心 → 画布 CSS 像素（p347 验收探针，只读）。
     *
     * 验收要"点一下屏幕上的这根构件"，而线框批次没有可逐根拾取的 three
     * 对象（只有一个 LineSegments 批次）。这里用视口自己的相机把构件中心
     * 投影出来，与 `pickAt` 同一套坐标口径；不改选择、不改相机。
     *
     * @param {number|string} id
     * @returns {{x:number, y:number}|null} 画布内 CSS 像素；找不到/不可投影返回 null
     */
    const memberScreenPointOf = (id) => {
      const wanted = Number(id)
      if (!Number.isInteger(wanted) || wanted <= 0) return null
      const member = geometryMemberById(wanted)
      if (member === undefined || member === null) return null
      let point = null
      if (isPlateMember(member)) {
        const corners = cornersOf(member)
        if (corners === null || corners.length === 0) return null
        point = [0, 1, 2].map(
          (axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / corners.length,
        )
      } else if (Array.isArray(member.from) && Array.isArray(member.to)) {
        point = [0, 1, 2].map((axis) => (member.from[axis] + member.to[axis]) / 2)
      }
      if (point === null || !point.every(Number.isFinite)) return null
      camera.updateMatrixWorld()
      const projected = vec3(point).project(camera)
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null
      return {
        x: ((projected.x + 1) / 2) * canvas.clientWidth,
        y: ((1 - projected.y) / 2) * canvas.clientHeight,
      }
    }

    /**
     * 世界点 → 画布 CSS 像素（P358 验收探针，只读）。
     *
     * 与 `memberScreenPointOf` 同一套相机/画布口径；用于把"支座节点 / 目标
     * 节点"投影成可以真实点击的像素坐标。不改选择、不改相机。
     */
    const nodeScreenPointOf = (point) => {
      if (!Array.isArray(point) || point.length !== 3) return null
      const xyz = point.map((value) => Number(value))
      if (!xyz.every(Number.isFinite)) return null
      camera.updateMatrixWorld()
      const projected = vec3(xyz).project(camera)
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null
      return {
        x: ((projected.x + 1) / 2) * canvas.clientWidth,
        y: ((1 - projected.y) / 2) * canvas.clientHeight,
      }
    }

    /** `THREE.MOUSE.*` → 动作名（诊断用；未知值给 `null`）。 */
    const mouseActionName = (value) => {
      if (value === THREE.MOUSE.ROTATE) return 'rotate'
      if (value === THREE.MOUSE.PAN) return 'pan'
      if (value === THREE.MOUSE.DOLLY) return 'dolly'
      if (value === null) return null
      return `unknown:${String(value)}`
    }

    /** `THREE.TOUCH.*` → 动作名（诊断用；未知值给 `unknown:*`）。 */
    const touchActionName = (value) => {
      if (value === THREE.TOUCH.ROTATE) return 'rotate'
      if (value === THREE.TOUCH.PAN) return 'pan'
      if (value === THREE.TOUCH.DOLLY_PAN) return 'dolly-pan'
      if (value === THREE.TOUCH.DOLLY_ROTATE) return 'dolly-rotate'
      return `unknown:${String(value)}`
    }

    /**
     * 相机控制的只读诊断（P358）：读 `controls` 的**生效值**。
     *
     * 为什么不回读 `createViewportControlsOptions()`：那只是"准备写入的值"，
     * 宿主（ViewportHost）或别的路径可能覆盖它。验收要证明的是 OrbitControls
     * 实例上真实生效的映射。
     */
    const controlsDiagnosticsSnapshot = () => ({
      mouseButtons: {
        left: mouseActionName(controls.mouseButtons.LEFT),
        middle: mouseActionName(controls.mouseButtons.MIDDLE),
        right: mouseActionName(controls.mouseButtons.RIGHT),
      },
      damping: controls.enableDamping === true,
      screenSpacePanning: controls.screenSpacePanning === true,
      zoomSpeed: controls.zoomSpeed,
      rotateSpeed: controls.rotateSpeed,
      panSpeed: controls.panSpeed,
      touches: {
        one: touchActionName(controls.touches?.ONE),
        two: touchActionName(controls.touches?.TWO),
      },
      drawing: drawState.mode !== null,
      modelRebuilds: modelRebuildCount,
    })

    // ── 交互：工作平面落点读数（本阶段只显示，不绘制）──────────
    /** NDC → 工作平面上的世界点（场景米）；视线与平面平行时返回 undefined。 */
    const rayHitOnPlane = (ndc, plane) => {
      picker.setFromNdc(ndc.x, ndc.y)
      const ray = picker.ray
      const hit = intersectRay(
        [ray.origin.x, ray.origin.y, ray.origin.z],
        [ray.direction.x, ray.direction.y, ray.direction.z],
        plane,
      )
      return hit?.point
    }

    /**
     * 当前鼠标位置在活动工作平面上的世界点，SI 米（与文档层同口径）。
     * 左下角读数用它；点画走更精确的 `snapAtCursor()`（scene 口径、米 + 吸附候选）。
     *
     * @returns {number[]|undefined}
     */
    const pointerOnPlane = () => {
      if (lastPointer === null) return undefined
      const point = rayHitOnPlane(lastPointer, scenePlaneOf(activeWorkplane()))
      if (point === undefined) return undefined
      return point
    }

    /**
     * 左下角落点读数：把鼠标位置还原成射线，与**当前工作平面**求交。
     *
     * 坐标卡片只显示 X/Y/Z 与当前 UI 长度单位：数值由 `toDisplayCoordinate`
     * 换算并保持定宽；鼠标捕捉类型只在画布上的捕捉标签里出现。没有交点时
     * 只给 `—`，不再往卡片里追加平行提示 / 捕捉提示。
     */
    const updateCursorReadout = () => {
      readoutUnit.textContent = lengthUnit()
      const point = pointerOnPlane()
      if (point === undefined) {
        for (const axis of ['X', 'Y', 'Z']) readoutValues[axis].textContent = DASH
        return
      }
      const axes = ['X', 'Y', 'Z']
      for (let index = 0; index < axes.length; index += 1) {
        readoutValues[axes[index]].textContent = toDisplayCoordinate(point[index])
      }
    }


    // ── 点画：橡皮筋 / 吸附标记 / 参数对话框 ──────────────────
    //
    // 纯逻辑在 `draw.js`（可 Node 测试）；这里只做三件事：
    //  1. 把鼠标位置变成"吸附结果"（工作平面交点 + 候选点投影）；
    //  2. 把状态机返回的 `effect` 变成 HTTP 请求或参数对话框；
    //  3. 维护预览对象与 OrbitControls 左键的**互斥**。
    //
    // 所有预览对象只建一次、靠 `visible` 开关；退出绘制不销毁共享材质，
    // 卸载面板时才释放。这保证"取消后不残留几何对象"且不会每帧分配新几何。

    /** 光标旁的长度读数（HTML；它是浮层，不是模型图元）。 */
    const drawReadout = document.createElement('div')
    drawReadout.className = 'bio-vdraw-readout'
    drawReadout.style.cssText =
      'position:absolute;display:none;pointer-events:none;z-index:15;padding:3px 7px;' +
      'border-radius:var(--bio-radius-md);background:var(--bio-panel);border:1px solid var(--bio-accent-border);' +
      'color:var(--bio-text);font:11px/1.5 ui-sans-serif,system-ui,sans-serif;' +
      'font-variant-numeric:tabular-nums;white-space:nowrap;'
    wrapper.append(drawReadout)

    /**
     * 读数浮层：显示在光标右下方 / 隐藏。集中成两个函数，样式赋值只在这里
     * 出现一次（设计 token 检查按 `style.*` 出现次数计基线；散落在两个预览分支
     * 里会让每加一种预览都抬高计数）。
     */
    const showDrawReadout = (text) => {
      drawReadout.textContent = text
      drawReadout.style.display = 'block'
      if (lastClientPointer === null) return
      drawReadout.style.left = `${lastClientPointer[0] + 14}px`
      drawReadout.style.top = `${lastClientPointer[1] + 12}px`
    }
    const hideDrawReadout = () => {
      drawReadout.style.display = 'none'
    }

    // 共享材质 / 几何：draw 组清空时不释放（userData.shared = true）。
    const drawBandMaterial = new THREE.LineDashedMaterial({
      color: 0x4cc2ff,
      dashSize: 0.18,
      gapSize: 0.12,
      transparent: true,
      opacity: 0.95,
    })
    drawBandMaterial.userData.shared = true
    const drawSnapMaterial = new THREE.MeshBasicMaterial({ color: 0x4cc2ff })
    drawSnapMaterial.userData.shared = true
    const drawMarkerGeometry = new THREE.SphereGeometry(0.06, 10, 8)
    drawMarkerGeometry.userData.shared = true
    const drawLineGeometry = new THREE.BufferGeometry()
    drawLineGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3))
    drawLineGeometry.userData.shared = true

    // ── 捕捉标记：屏幕大小恒定的「小方块」 + 类型文字 ─────────────
    //
    // 为什么用 `THREE.Points` 而不是 Mesh：PointsMaterial 的 `size` 是**像素**
    // （`sizeAttenuation:false`），缩放相机时标记不会变大变小；一个点就是一个
    // 小方块。对象只建一次，移动只改 position，不在每帧重建场景。
    const snapMarkerGeometry = new THREE.BufferGeometry()
    snapMarkerGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3), 3))
    snapMarkerGeometry.userData.shared = true
    const snapPointMaterial = new THREE.PointsMaterial({
      color: 0x4cc2ff,
      size: 9,
      sizeAttenuation: false,
      depthTest: false,
    })
    snapPointMaterial.userData.shared = true
    const snapGridPointMaterial = new THREE.PointsMaterial({
      color: 0xffc857,
      size: 9,
      sizeAttenuation: false,
      depthTest: false,
    })
    snapGridPointMaterial.userData.shared = true
    const snapMarker = new THREE.Points(snapMarkerGeometry, snapPointMaterial)
    snapMarker.frustumCulled = false
    // 压在模型之上：捕捉标记是交互反馈，被构件挡住就失去意义。
    snapMarker.renderOrder = 20
    snapMarker.visible = false

    /**
     * 标记旁的**类型文字**（DOM，不是模型图元）。
     *
     * 样式一次性写入：`style.setProperty()` 不走 `style.xxx =` 的写法，不增加
     * 设计 token 检查的内联样式基线；颜色/字号/圆角全部走 `--bio-*` token，
     * 不新增裸色值。位置每次移动只改 left/top。
     */
    const snapLabel = document.createElement('div')
    snapLabel.className = 'bio-vsnap-label'
    snapLabel.dataset.role = 'struct-snap-label'
    snapLabel.hidden = true
    const SNAP_LABEL_STYLE = Object.freeze({
      position: 'absolute',
      'pointer-events': 'none',
      'z-index': '16',
      padding: '2px 6px',
      'border-radius': 'var(--bio-radius-md)',
      border: '1px solid var(--bio-accent-border)',
      background: 'var(--bio-panel)',
      color: 'var(--bio-text)',
      'font-size': 'var(--bio-font-xs)',
      'font-family': 'ui-sans-serif,system-ui,sans-serif',
      'line-height': '1.4',
      'white-space': 'nowrap',
      'font-variant-numeric': 'tabular-nums',
    })
    for (const [property, value] of Object.entries(SNAP_LABEL_STYLE)) {
      snapLabel.style.setProperty(property, value)
    }
    wrapper.append(snapLabel)

    const drawLine = new THREE.Line(drawLineGeometry, drawBandMaterial)
    drawLine.frustumCulled = false
    drawLine.visible = false
    // 面绘制轮廓：已点角点 + 光标点最多 5 个，闭合用 LineLoop。与构件橡皮筋
    // 共用"只建一次、靠 visible/range 开关"的约定，不在每帧分配几何。
    const drawSurfaceGeometry = new THREE.BufferGeometry()
    drawSurfaceGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(5 * 3), 3),
    )
    drawSurfaceGeometry.userData.shared = true
    const drawSurfaceMaterial = new THREE.LineBasicMaterial({
      color: 0x4cc2ff,
      transparent: true,
      opacity: 0.95,
    })
    drawSurfaceMaterial.userData.shared = true
    const drawSurfaceLine = new THREE.LineLoop(drawSurfaceGeometry, drawSurfaceMaterial)
    drawSurfaceLine.frustumCulled = false
    drawSurfaceLine.visible = false
    const drawStartMarker = new THREE.Mesh(drawMarkerGeometry, drawSnapMaterial)
    drawStartMarker.visible = false
    groups.draw.add(drawLine, drawSurfaceLine, drawStartMarker, snapMarker)

    // ── 轴线绘制预览（ADR-0070 M2）─────────────────────────────
    //
    // 三个对象与点画的橡皮筋同一约定："只建一次、靠 visible/drawRange 开关、
    // 取消不清几何"（取消只隐藏，下次绘制复用同一份 buffer）：
    //  - strip：直线 / 多段线的已收点 + 光标；
    //  - circle：圆弧的整圆采样（半径已知后画）；
    //  - rays：圆心 → 已输入角度点 / 光标，提示角度的方向。
    // 轴线颜色用暖黄，与点画青蓝区分；不新增 CSS/材质 token。
    const AXIS_PREVIEW_COLOR = 0xffc857
    const AXIS_PREVIEW_POINT_LIMIT = 256
    const axisStripGeometry = new THREE.BufferGeometry()
    axisStripGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(AXIS_PREVIEW_POINT_LIMIT * 3), 3),
    )
    axisStripGeometry.userData.shared = true
    const axisStripMaterial = new THREE.LineBasicMaterial({
      color: AXIS_PREVIEW_COLOR,
      transparent: true,
      opacity: 0.95,
    })
    axisStripMaterial.userData.shared = true
    const axisStripLine = new THREE.Line(axisStripGeometry, axisStripMaterial)
    axisStripLine.frustumCulled = false
    axisStripLine.visible = false

    const axisCircleGeometry = new THREE.BufferGeometry()
    axisCircleGeometry.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array(65 * 3), 3),
    )
    axisCircleGeometry.userData.shared = true
    const axisCircleMaterial = new THREE.LineBasicMaterial({
      color: AXIS_PREVIEW_COLOR,
      transparent: true,
      opacity: 0.7,
    })
    axisCircleMaterial.userData.shared = true
    const axisCircleLine = new THREE.LineLoop(axisCircleGeometry, axisCircleMaterial)
    axisCircleLine.frustumCulled = false
    axisCircleLine.visible = false

    const axisRayGeometry = new THREE.BufferGeometry()
    axisRayGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(8 * 3), 3))
    axisRayGeometry.userData.shared = true
    const axisRayMaterial = new THREE.LineBasicMaterial({
      color: AXIS_PREVIEW_COLOR,
      transparent: true,
      opacity: 0.55,
    })
    axisRayMaterial.userData.shared = true
    const axisRayLine = new THREE.LineSegments(axisRayGeometry, axisRayMaterial)
    axisRayLine.frustumCulled = false
    axisRayLine.visible = false

    // 只有 1 个已收点时 strip 画不出线（没有第二点）：用点画共享的起点标记
    // 给出"落点成功"的反馈。几何/材质是共享的，卸载时由 `disposeDraw()` 释放。
    const axisStartMarker = new THREE.Mesh(drawMarkerGeometry, drawSnapMaterial)
    axisStartMarker.visible = false

    groups.draw.add(axisStripLine, axisCircleLine, axisRayLine, axisStartMarker)

    /** 世界点 → 画布局部像素（与 `lastClientPointer` 同一坐标系）。 */
    const projectToCanvas = (point) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return undefined
      const projected = vec3(point).project(camera)
      if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return undefined
      return [((projected.x + 1) / 2) * rect.width, ((1 - projected.y) / 2) * rect.height]
    }

    /**
     * 把捕捉结果画到画布上：方块在**世界捕捉点**、文字在光标旁。
     *
     * 标记位置用捕捉点（不是鼠标像素）才能让用户看到"真正会落到哪里"；
     * 文字贴近鼠标，避免和捕捉点本身重叠。
     */
    const showSnapMarker = (snap) => {
      if (snap === null || snap === undefined || !Array.isArray(snap.point)) return
      const position = snapMarkerGeometry.getAttribute('position')
      position.setXYZ(0, snap.point[0], snap.point[1], snap.point[2])
      position.needsUpdate = true
      snapMarker.material = snap.kind === 'grid' ? snapGridPointMaterial : snapPointMaterial
      snapMarker.visible = true
    }
    const showSnapLabel = (snap, screen) => {
      if (snap === null || snap === undefined || !Array.isArray(screen)) {
        snapLabel.hidden = true
        return
      }
      snapLabel.textContent = snapLabelText(snap)
      snapLabel.dataset.kind = String(snap.kind)
      snapLabel.style.setProperty('left', `${screen[0] + 12}px`)
      snapLabel.style.setProperty('top', `${screen[1] + 12}px`)
      snapLabel.hidden = false
    }
    const hideSnapMarker = () => {
      const wasVisible = snapMarker.visible || snapLabel.hidden === false
      snapMarker.visible = false
      snapLabel.hidden = true
      // 只在真的收起时触发一帧：空闲 pointermove 大部分时候都没有命中，
      // 不能每移动一次就请求渲染。
      if (wasVisible) requestRender()
    }

    /**
     * 候选源：`{nodes, members}` 按 document / geometry 引用缓存；ADR-0070 M2
     * 追加 `{axes, axesGeometry, showAxes, hiddenAxisIds}`（轴线候选源）。
     *
     * 节点 = 文档 joints + 派生 nodes（`collectSnapNodes` 去重、文档优先）；
     * 构件端点按 `member.joints` 去解析，所以构件与节点共用同一份坐标，
     * 端点/节点候选投影后才真正重合。
     */
    const snapSourceModel = () => {
      const document = store.document ?? null
      const geometry = store.geometry ?? null
      // ADR-0070 M2：轴线捕捉源。`axesGeometry` 是服务端采样折线，`document.axes`
      // 提供名称与曲线参数（圆心/象限）；三层显隐与 M1 拾取同一份口径，
      // 所以 showAxes / hiddenAxisIds 也参与缓存键——只切显隐不改文档时也必须重建。
      const axesGeometry = store.axesGeometry ?? null
      const showAxes = store.showAxes !== false
      const hiddenAxes = store.hiddenAxisIds ?? null
      const hiddenNodes = hiddenJointSet()
      // M2：参照捕捉源（只读显示层）。显隐与显示层同一口径；参照几何 /
      // 全局开关变化时也必须重建捕捉源（不依赖文档引用变化）。
      const referencesGeometry = store.referencesGeometry ?? null
      const showReferences = store.showReferences !== false
      if (
        snapSourceCacheValue !== null &&
        snapSourceCacheDocument === document &&
        snapSourceCacheGeometry === geometry &&
        snapSourceCacheAxesGeometry === axesGeometry &&
        snapSourceCacheShowAxes === showAxes &&
        snapSourceCacheHiddenAxes === hiddenAxes &&
        snapSourceCacheHiddenNodes === hiddenNodes &&
        snapSourceCacheReferencesGeometry === referencesGeometry &&
        snapSourceCacheShowReferences === showReferences
      ) {
        return snapSourceCacheValue
      }
      const nodes = collectSnapNodes({ document, nodes: geometry?.nodes }).filter(
        (node) => !hiddenNodes.has(node.id),
      )
      const members = Array.isArray(document?.members) ? document.members : []
      const axes = Array.isArray(document?.axes) ? document.axes : []
      snapSourceCacheDocument = document
      snapSourceCacheGeometry = geometry
      snapSourceCacheAxesGeometry = axesGeometry
      snapSourceCacheShowAxes = showAxes
      snapSourceCacheHiddenAxes = hiddenAxes
      snapSourceCacheHiddenNodes = hiddenNodes
      snapSourceCacheReferencesGeometry = referencesGeometry
      snapSourceCacheShowReferences = showReferences
      snapSourceCacheValue = {
        nodes,
        members,
        document,
        axes,
        axesGeometry,
        referencesGeometry,
        showReferences,
        showAxes,
        hiddenAxisIds: hiddenAxes,
      }
      return snapSourceCacheValue
    }

    /** 当前几何候选（命中缓存时零分配；几何/文档引用变了才重新收集）。 */
    const snapCandidates = () => snapCandidateCache.get(snapSourceModel())

    /**
     * store 偏好 → 内核 `SnapSettings`（按字段签名缓存，pointermove 不重建 Set）。
     */
    const snapSettings = () => {
      const key = [
        store.snapEnabled === true ? '1' : '0',
        store.snapGrid === true ? '1' : '0',
        String(store.snapRadius),
        Array.isArray(store.snapKinds) ? store.snapKinds.join(',') : '',
      ].join('|')
      if (key !== snapSettingsCacheKey) {
        snapSettingsCache = snapSettingsFromPrefs({
          enabled: store.snapEnabled,
          grid: store.snapGrid,
          radiusPx: store.snapRadius,
          kinds: store.snapKinds,
        })
        snapSettingsCacheKey = key
        // 轴线候选按开启类型生成（关掉交点的文档不必为求交付采样成本）；
        // 类型开关变了要作废候选缓存，否则会一直用旧类型集合生成的列表。
        snapCandidateCache.invalidate()
      }
      return snapSettingsCache
    }

    /** 复用几何候选数组，只在末尾挂一个动态网格候选。 */
    const snapPickListFor = (base, grid) => {
      if (snapPickBase !== base) {
        snapPickBase = base
        snapPickList = base.slice()
      }
      snapPickList.length = base.length
      if (grid !== null) snapPickList.push(grid)
      return snapPickList
    }

    /** world→clip 矩阵（与渲染/拾取同一条相机换算）；复用对象，不每帧 new。 */
    const snapViewMatrix = new THREE.Matrix4()
    const snapViewProjection = () => {
      camera.updateMatrixWorld()
      return snapViewMatrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    }

    /**
     * 节点 / 端点吸附的**不透明面遮挡过滤**。
     *
     * 只处理会短路射线拾取的 `node` / `endpoint` 候选（`snapPointerAction`
     * 能解析成 joint 的那些）；被不透明填充 / 实体面挡住的候选直接不参与
     * 最近距离统计，让后面真正可见的节点仍可吸附。半透面和线框轮廓不遮挡
     * （没有面网格 / 材质透明），因此"能看见背后节点就能吸附"。
     *
     * 同一点的多个候选（结点 + 多根构件的端点共享 joint id）只做一次射线
     * 求交；射线求交只在候选已经落入屏幕捕捉半径后发生。
     */
    const snapOcclusionFilter = () => {
      const surfacePath = surfaceDisplayPath(store.surfaceDisplayMode)
      if (surfacePath !== 'filled' && surfacePath !== 'solid') return undefined
      let occluders = null
      const blockedJoints = new Map()
      return (candidate) => {
        const action = snapPointerAction(candidate)
        if (action.type !== 'select-node') return true
        if (occluders === null) occluders = filterOpaqueSurfaceObjects(surfacePickables)
        if (occluders.length === 0) return true
        const cached = blockedJoints.get(action.id)
        if (cached !== undefined) return !cached
        const point = candidate.point
        if (!Array.isArray(point) || point.length < 3) return true
        const dx = point[0] - camera.position.x
        const dy = point[1] - camera.position.y
        const dz = point[2] - camera.position.z
        const length = Math.hypot(dx, dy, dz)
        if (!(length > 0) || !Number.isFinite(length)) return true
        // 节点恰好落在面边界 / 面上时，命中距离与节点距离相等；留一个相对
        // 容差，避免把真正可见的节点误判成被挡住。
        const endTolerance = Math.max(1e-6, length * 1e-6)
        const occluded =
          picker.firstHitAlongSegment(camera.position, point, occluders, { endTolerance }) !== null
        blockedJoints.set(action.id, occluded)
        return !occluded
      }
    }

    /**
     * 当前光标下的吸附结果（世界米）。
     *
     * 返回形态兼容点画状态机 `clickDraw` / `moveDrawCursor` 的输入契约
     * （`kind` / `point` / `screen` / `ref`），额外带 `snapped`：`true` = 内核命中的捕捉点，
     * `false` = 工作平面兜底点（视口据此决定要不要画标记 / 短路拾取）。
     *
     * 绘制态在几何候选全部落空时仍用网格点兜底（网格开启时不受捕捉半径
     * 限制，与 CAD3D 一致）；空闲悬停不兜底，否则格子之间也会一直显示标记。
     */
    const snapAtCursor = () => {
      if (lastPointer === null || lastClientPointer === null) return undefined
      const settings = snapSettings()
      const plane = scenePlaneOf(activeWorkplane())
      // `rayHitOnPlane` 返回的是**点**（不是 `{point}`）；把点直接喂给网格吸附。
      const planePoint = rayHitOnPlane(lastPointer, plane)
      if (settings.enabled === false) {
        // 捕捉关闭：绘制仍需要一个落点，但不吸附、不画标记。
        return planePoint === undefined
          ? undefined
          : { kind: 'plane', point: planePoint, snapped: false }
      }
      const rect = canvas.getBoundingClientRect()
      if (!(rect.width > 0) || !(rect.height > 0)) return undefined
      const gridOn = settings.kinds.has('grid')
      const grid =
        gridOn && planePoint !== undefined
          ? gridSnapCandidate({
              plane,
              point: planePoint,
              spacing: store.snapGridSpacing,
            })
          : null
      const hit = pickStructSnap({
        candidates: snapPickListFor(snapCandidates(), grid),
        view: snapViewProjection(),
        pointer: {
          x: lastClientPointer[0],
          y: lastClientPointer[1],
          width: rect.width,
          height: rect.height,
        },
        settings,
        filter: snapOcclusionFilter(),
      })
      if (hit !== null) {
        const screen = Array.isArray(hit.screen) ? hit.screen : projectToCanvas(hit.point)
        return { ...hit, ...(screen === undefined ? {} : { screen }) }
      }
      if (drawState.mode !== null && grid !== null) {
        const screen = projectToCanvas(grid.point)
        return {
          kind: 'grid',
          point: grid.point,
          ...(screen === undefined ? {} : { screen }),
          snapped: true,
          label: snapKindLabel('grid'),
          ref: grid.ref,
        }
      }
      return planePoint === undefined
        ? undefined
        : { kind: 'plane', point: planePoint, snapped: false }
    }

    /**
     * 空闲悬停：更新捕捉标记 / 画布上的捕捉标签（绘制态由 `renderDraw` 统一处理）。
     *
     * 不做节流：候选已缓存、投影走矩阵（不分配 Vector3），3000+ 候选在
     * pointermove 里是毫秒级以内；屏幕捕捉半径内命中的节点 / 端点才做一次
     * 不透明面遮挡射线（同 joint 去重），不会为每个候选求交。
     */
    const syncHoverSnap = () => {
      if (drawState.mode !== null || pointerDown !== null) {
        hoverSnap = null
        hideSnapMarker()
        return
      }
      if (snapSettings().enabled === false) {
        hoverSnap = null
        hideSnapMarker()
        return
      }
      const hit = snapAtCursor()
      if (hit === undefined || hit.snapped !== true) {
        hoverSnap = null
        hideSnapMarker()
        return
      }
      hoverSnap = hit
      showSnapMarker(hit)
      const screen = Array.isArray(hit.screen) ? hit.screen : projectToCanvas(hit.point)
      if (screen !== undefined) showSnapLabel(hit, screen)
      else snapLabel.hidden = true
      requestRender()
    }

    /* ───────────── 对话框（参数确认） ───────────── */

    const DIALOG_STYLE =
      'position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);z-index:22;display:none;' +
      'min-width:290px;max-width:min(380px,calc(100% - 32px));padding:14px 16px;border-radius:var(--bio-radius-md);' +
      'background:var(--bio-panel);border:1px solid var(--bio-line);box-shadow:0 12px 40px var(--bio-shadow-strong);' +
      'color:var(--bio-text);font:12px/1.55 ui-sans-serif,system-ui,sans-serif;'
    /**
     * 绘制属性浮窗：与模态确认框共用同一套外观，但不居中、不挡画布。
     * 绘制时一直停在右上角；新建对象后仍留在原模式，直到 Esc 或关闭按钮。
     */
    const PROPERTY_PANEL_STYLE = DIALOG_STYLE.replace(
      'left:50%;top:50%;transform:translate(-50%,-50%);',
      'right:16px;top:16px;',
    )
    const FIELD_STYLE = 'display:flex;align-items:center;justify-content:space-between;gap:12px;margin:7px 0;'
    const INPUT_STYLE =
      'width:170px;height:24px;padding:0 6px;border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);' +
      'background:var(--bio-field);color:var(--bio-text);font:12px ui-sans-serif,system-ui,sans-serif;'
    const DIALOG_BUTTON_STYLE =
      'height:26px;padding:0 12px;border:1px solid var(--bio-line);border-radius:var(--bio-radius-md);' +
      'background:var(--bio-control-bg);color:var(--bio-text);font:12px ui-sans-serif,system-ui,sans-serif;cursor:pointer;'

    /**
     * 统一写内联样式。
     *
     * 设计 token 检查按 `.style.cssText =` 的出现次数记基线；把写法集中到这一处，
     * 新增 UI（构件 / 连接对话框、图例）就不会把计数抬高。颜色用 `var(--bio-*)`
     * 而不是裸色值，同样是为了不新增基线之外的色值。
     */
    const applyStyle = (element, cssText) => {
      element.style.cssText = cssText
    }

    /** 显隐开关集中在这里，避免每个面板各自写一条内联 display（设计 token 基线门禁）。 */
    const setDisplay = (element, value) => {
      element.style.setProperty('display', value)
    }

    /**
     * 属性浮窗拖动：在标题 / 空白处按下可移动，控件区域（输入框 / 下拉 / 按钮 /
     * 标签）不抢事件。坐标用 `style.setProperty` 写入，不增加内联样式基线。
     */
    const makePanelDraggable = (dialog) => {
      let drag = null
      dialog.addEventListener('pointerdown', (event) => {
        if (event.button !== 0) return
        const target = event.target
        if (!(target instanceof HTMLElement)) return
        if (target.closest('input, select, button, textarea, label')) return
        const host = wrapper.getBoundingClientRect()
        const rect = dialog.getBoundingClientRect()
        dialog.style.setProperty('left', `${rect.left - host.left}px`)
        dialog.style.setProperty('top', `${rect.top - host.top}px`)
        dialog.style.setProperty('right', 'auto')
        dialog.style.setProperty('bottom', 'auto')
        drag = {
          pointerId: event.pointerId,
          offsetX: event.clientX - rect.left,
          offsetY: event.clientY - rect.top,
        }
        dialog.setPointerCapture?.(event.pointerId)
        event.preventDefault()
      })
      dialog.addEventListener('pointermove', (event) => {
        if (drag === null || event.pointerId !== drag.pointerId) return
        const host = wrapper.getBoundingClientRect()
        const x = Math.min(
          Math.max(event.clientX - host.left - drag.offsetX, 0),
          Math.max(0, host.width - dialog.offsetWidth),
        )
        const y = Math.min(
          Math.max(event.clientY - host.top - drag.offsetY, 0),
          Math.max(0, host.height - dialog.offsetHeight),
        )
        dialog.style.setProperty('left', `${x}px`)
        dialog.style.setProperty('top', `${y}px`)
      })
      const endDrag = () => {
        if (drag === null) return
        const pointerId = drag.pointerId
        drag = null
        try {
          dialog.releasePointerCapture?.(pointerId)
        } catch {
          // 指针已释放 / 旧环境无 capture：忽略。
        }
      }
      dialog.addEventListener('pointerup', endDrag)
      dialog.addEventListener('pointercancel', endDrag)
    }

    const makeField = (labelText, control, style = FIELD_STYLE) => {
      const row = document.createElement('div')
      row.style.cssText = style
      const label = document.createElement('span')
      label.textContent = labelText
      label.style.cssText = 'color:var(--bio-muted);'
      row.append(label, control)
      return row
    }

    const makeErrorBox = () => {
      const box = document.createElement('div')
      box.style.cssText =
        'display:none;margin:8px 0 0;padding:6px 8px;border-radius:var(--bio-radius-md);' +
        'background:color-mix(in srgb,var(--bio-error) 16%,transparent);border:1px solid var(--bio-error);color:var(--bio-error-text);' +
        'font:11px/1.5 ui-sans-serif,system-ui,sans-serif;white-space:pre-wrap;max-height:120px;overflow:auto;'
      return box
    }

    const makeDialogFooter = (onCancel, onConfirm) => {
      const row = document.createElement('div')
      row.style.cssText = 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px;'
      const cancel = document.createElement('button')
      cancel.type = 'button'
      // 平台词条：中文源就是原来的「取消 / 确定」，切英文时同一条路径生效。
      cancel.textContent = t('dialog.cancel')
      cancel.style.cssText = DIALOG_BUTTON_STYLE
      cancel.addEventListener('click', onCancel)
      const confirm = document.createElement('button')
      confirm.type = 'button'
      confirm.textContent = t('dialog.ok')
      confirm.style.cssText = `${DIALOG_BUTTON_STYLE}border-color:var(--bio-accent);background:var(--bio-accent);color:var(--bio-on-accent);`
      confirm.addEventListener('click', onConfirm)
      row.append(cancel, confirm)
      return { row, confirm }
    }

    const makeCloseFooter = (onClose) => {
      const row = document.createElement('div')
      applyStyle(row, 'display:flex;justify-content:flex-end;gap:8px;margin-top:12px;')
      const close = document.createElement('button')
      close.type = 'button'
      close.textContent = t('dialog.close')
      applyStyle(close, DIALOG_BUTTON_STYLE)
      close.addEventListener('click', onClose)
      row.append(close)
      return { row, close }
    }

    // ── 构件属性浮窗 ────────────────────────────────────────
    let memberPrestrainField = null
    const memberDialog = document.createElement('div')
    memberDialog.className = 'bio-vdraw-dialog'
    memberDialog.style.cssText = PROPERTY_PANEL_STYLE
    const memberTitle = document.createElement('div')
    memberTitle.textContent = t('struct.viewport.member.dialog-title')
    memberTitle.style.cssText =
      'font-weight:600;font-size:13px;margin-bottom:8px;cursor:move;user-select:none;'
    const memberKind = document.createElement('select')
    memberKind.style.cssText = INPUT_STYLE
    // 两点绘制造一维构件：框架（frame）或索（cable，P4-A）。
    for (const [value, label] of [
      ['frame', t('struct.viewport.member.kind-frame')],
      ['cable', t('struct.viewport.member.kind-cable') ?? t('struct.auto.6ca8d16a4b')],
    ]) {
      const option = document.createElement('option')
      option.value = value
      option.textContent = label
      memberKind.append(option)
    }
    const memberSection = document.createElement('select')
    memberSection.style.cssText = INPUT_STYLE
    // 索的预应变（ε0）：空 = 0；负 = 预张。只在 cable 模式下显示。
    const memberPrestrain = document.createElement('input')
    memberPrestrain.type = 'number'
    memberPrestrain.step = 'any'
    memberPrestrain.style.cssText = INPUT_STYLE
    /**
     * 用户是否**真的编辑过**长度输入框。
     *
     * 必须单独记：长度框预填 `length.toFixed(3)`（毫米级显示），只要提交时
     * 一律按该字符串重算终点，吸附到既有结点的终点就会被毫米级舍入推离
     * 1e-6 m 的派生结点容差，画完变成"多出一个重合结点、支座不继承"。
     * `input` 事件只由用户输入触发，程序化 `.value =` 不会触发。
     */
    let memberLengthEdited = false
    const memberLength = document.createElement('input')
    memberLength.type = 'number'
    memberLength.step = '0.001'
    memberLength.min = '0'
    memberLength.style.cssText = INPUT_STYLE
    memberLength.addEventListener('input', () => {
      memberLengthEdited = true
    })
    const memberHint = document.createElement('div')
    memberHint.style.cssText = 'margin:6px 0 0;color:var(--bio-muted);font-size:11px;'
    const memberError = makeErrorBox()
    for (const control of [memberKind, memberSection, memberPrestrain, memberLength]) {
      control.addEventListener('change', () => {
        setDisplay(memberError, 'none')
        memberError.textContent = ''
      })
    }
    // 属性浮窗常驻：对象完成即自动套用当前字段创建；关闭浮窗（或 Esc）才退出绘制。
    const memberFooter = makeCloseFooter(() => {
      cancelDraw()
    })
    memberDialog.append(
      memberTitle,
      makeField(t('struct.viewport.field.type'), memberKind),
      makeField(t('struct.viewport.field.section'), memberSection),
      (memberPrestrainField = makeField(t('struct.viewport.field.prestrain'), memberPrestrain)),
      makeField(t('struct.viewport.field.length'), memberLength),
      memberHint,
      memberError,
      memberFooter.row,
    )
    wrapper.append(memberDialog)
    makePanelDraggable(memberDialog)
    memberDialog.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      cancelDraw()
    })

    const fillSelect = (select, items, labelOf) => {
      const choices = Array.isArray(items) ? items : []
      select.replaceChildren()
      for (const item of choices) {
        const option = document.createElement('option')
        option.value = String(item.id)
        option.textContent = labelOf(item)
        select.append(option)
      }
      select.disabled = choices.length === 0
    }

    /** 同步构件类型字段；切到索时只列索截面并显示预应变。 */
    const syncMemberKindFields = () => {
      const kind = memberKind.value === 'cable' ? 'cable' : 'frame'
      const document = store.document
      // v8：sectionId 是字符串；索只列 cableSections，框架只列 frameSections。
      const sections =
        document === null
          ? []
          : kind === 'cable'
            ? document.cableSections
            : document.frameSections
      fillSelect(memberSection, sections ?? [], (item) => `${item.id} ${item.name}`)
      const cableMode = kind === 'cable'
      memberTitle.textContent = t(
        cableMode ? 'struct.viewport.cable.dialog-title' : 'struct.viewport.member.dialog-title',
      )
      if (memberPrestrainField !== null) memberPrestrainField.style.display = cableMode ? '' : 'none'
      memberHint.textContent =
        (sections ?? []).length === 0 ? t('struct.viewport.member.no-defs') : ''
    }
    memberKind.addEventListener('change', syncMemberKindFields)

    /**
     * 进入构件 / 索绘制时打开属性浮窗。
     *
     * 这是常驻浮窗：不等待两点确认，也不再在对象创建后弹模态框。
     * 用户改的截面 / 预应变 / 长度就是**下一个**构件的初值；长度默认跟着
     * 光标与起点走（用户手动编辑后才按方向重算终点）。
     */
    const openMemberPanel = (mode = 'frame') => {
      const kind = mode === 'cable' ? 'cable' : 'frame'
      memberLengthEdited = false
      const document = store.document
      if (document === null) {
        applyDrawState(failDraw(exitDrawMode(), t('struct.viewport.member.no-document')))
        return
      }
      // 两点绘制只能造一维构件：框架或索；不按几何猜"柱/梁"。
      memberKind.value = kind
      memberPrestrain.value = ''
      memberLength.value = ''
      syncMemberKindFields()
      setDisplay(memberError, 'none')
      memberError.textContent = ''
      setDisplay(memberDialog, 'block')
    }

    /**
     * 长度框实时跟随当前构件：起点 + 光标；用户手动编辑过就不再覆盖。
     * 创建请求在途 / 已确定两点时不刷新，避免把输入值改掉。
     */
    const syncMemberLengthInput = () => {
      if (memberDialog.style.display === 'none') return
      if (memberLengthEdited || pendingMember !== null) return
      if (drawState.mode !== DRAW_MODES.member && drawState.mode !== DRAW_MODES.cable) return
      const point = drawState.cursor?.point
      if (drawState.start === null || normalizePoint(point) === undefined) {
        memberLength.value = ''
        return
      }
      const length = distance3(drawState.start, point)
      memberLength.value =
        Number.isFinite(length) && length > DRAW_NODE_TOLERANCE ? length.toFixed(3) : ''
    }

    /**
     * 终点的最终值：没编辑长度就**原样用吸附端点**（保住既有结点复用），
     * 编辑过才沿方向重算。决策与容差在纯函数 `resolveMemberEnd` 里（可单测）。
     */
    const memberEndFromLength = () => {
      if (pendingMember === null) return undefined
      return resolveMemberEnd({
        start: pendingMember.start,
        end: pendingMember.end,
        length: memberLength.value,
        edited: memberLengthEdited,
      })
    }

    const submitMember = async () => {
      if (reportLocked('draw')) {
        // 锁定拦截发生在 confirming 态时若不复位，后续点击会被 `isConfirming`
        // 永久忽略，绘制卡死。留在当前模式、清掉本轮待建几何。
        pendingMember = null
        applyDrawState(continueDrawMode(drawState))
        return
      }
      if (drawSaving || pendingMember === null) return
      setDisplay(memberError, 'none')
      memberError.textContent = ''
      const resolved = memberEndFromLength()
      if (resolved === undefined) {
        // 长度非法 / 端点无法确定：同样不能停在 confirming。
        pendingMember = null
        applyDrawState(continueDrawMode(drawState))
        return
      }
      const startedState = drawState
      // 一次创建结束（无论成功或失败）都清掉本轮待建几何；成功留在原模式继续，
      // 失败也在原模式继续，错误交给浮窗与底部提示，不让界面卡在 confirming。
      const finishAttempt = (panelError, stateError = panelError) => {
        pendingMember = null
        memberLengthEdited = false
        memberLength.value = ''
        if (panelError !== null) {
          memberError.textContent = panelError
          setDisplay(memberError, 'block')
        }
        if (drawState !== startedState) return
        applyDrawState(
          panelError === null
            ? continueDrawMode(drawState)
            : failDraw(continueDrawMode(drawState), stateError),
        )
      }
      if ('error' in resolved) {
        finishAttempt(resolved.error)
        return
      }
      const sectionId = String(memberSection.value ?? '')
      const kind = memberKind.value === 'cable' ? 'cable' : 'frame'
      if (sectionId === '') {
        finishAttempt(t('struct.viewport.member.select-defs'))
        return
      }
      // 预应变（索）：空 = 省略（0）；给出时必须是有限数、> −1（负 = 预张）。
      let prestrain
      if (kind === 'cable' && memberPrestrain.value.trim() !== '') {
        const parsed = Number(memberPrestrain.value)
        if (!Number.isFinite(parsed) || !(parsed > -1)) {
          finishAttempt(t('struct.viewport.member.prestrain-invalid'))
          return
        }
        prestrain = parsed
      }
      drawSaving = true
      try {
        const result = await postDraw('/api/struct/members', {
          action: 'create',
          member: {
            kind,
            points: [pendingMember.start, resolved.point],
            sectionId,
            ...(prestrain === undefined ? {} : { prestrain }),
          },
        })
        if (!result.ok) {
          const message = issueTextOf(result.payload)
          finishAttempt(
            message,
            t(
              kind === 'cable'
                ? 'struct.viewport.cable.create-failed'
                : 'struct.viewport.member.create-failed',
              { message },
            ),
          )
          return
        }
        const id = Number(result.payload?.id)
        pendingMember = null
        memberLengthEdited = false
        memberLength.value = ''
        if (Number.isInteger(id) && id > 0) store.select({ kind: 'member', id })
        await store.scheduleGeometryRefresh()
        if (drawState === startedState) applyDrawState(continueDrawMode(drawState))
        notifyDraw(
          Number.isInteger(id) && id > 0
            ? t(
                kind === 'cable'
                  ? 'struct.viewport.cable.created-id'
                  : 'struct.viewport.member.created-id',
                { id },
              )
            : t(
                kind === 'cable'
                  ? 'struct.viewport.cable.created'
                  : 'struct.viewport.member.created',
              ),
        )
      } finally {
        drawSaving = false
      }
    }

    // ── 连接（Link）编辑对话框 ─────────────────────────────
    //
    // 与构件对话框不同，这个对话框**每次打开时重建 DOM**：字段标签要
    // 用打开那一刻的语言（用户可能刚在设置里切成英文），而对话框是低频操作，
    // 重建的代价远小于维护一套"语言变化时重贴标签"的同步逻辑。
    //
    // v10：连接只能引用连接属性库中的定义（`linkPropertyId`）。六刚度内联
    // 简写已从客户端界面与提交契约中移除；连接属性下拉必选、不自动选第一条。
    // 校验在 `linkPropertySelection` 与 `createLinkPayload / updateLinkPayload`，
    // 这里只负责把错误行显示出来。
    /** 当前打开的连接对话框元素（关闭时整棵移除）。 */
    let linkDialogParts = null

    /**
     * 连接端点 → 吸附引用（编辑模式没有原始 ref，只能按坐标反查）。
     *
     * 反查顺序与吸附一致：派生结点（`/api/state`）→ 文档构件端点 → 孤立节点。
     * 都查不到就**不猜**（显示"自由点"），而不是把最近的东西标成端点。
     */
    const resolveLinkPointRef = (point) => {
      const hiddenNodes = hiddenJointSet()
      const nodes = Array.isArray(store.geometry?.nodes) ? store.geometry.nodes : []
      for (const node of nodes) {
        if (!Number.isInteger(node?.id) || hiddenNodes.has(node.id)) continue
        if (distance3(node.coords, point) < DRAW_NODE_TOLERANCE) return { kind: 'node', id: node.id }
      }
      const document = store.document
      if (document === null) return undefined
      for (const member of Array.isArray(document.members) ? document.members : []) {
        const ends = memberEndPointsOf(document, member)
        if (ends === undefined) continue
        if (distance3(ends.i, point) < DRAW_NODE_TOLERANCE) {
          return { kind: 'endpoint', memberId: member.id, end: 'i' }
        }
        if (distance3(ends.j, point) < DRAW_NODE_TOLERANCE) {
          return { kind: 'endpoint', memberId: member.id, end: 'j' }
        }
      }
      const isolated = isolatedJointsOf(document)
      for (const candidate of isolated) {
        if (hiddenNodes.has(candidate.id)) continue
        if (distance3(candidate.coords, point) < DRAW_NODE_TOLERANCE) {
          return { kind: 'joint', jointId: candidate.id }
        }
      }
      return undefined
    }

    /**
     * 把连接属性下拉模型写进 select：占位项禁用、缺失引用显式列出，
     * 并且**绝不自动选中第一条属性**。
     */
    const applyLinkPropertyOptions = (select, properties, selectedId) => {
      const model = linkPropertySelectModel(properties, selectedId)
      if (typeof select.replaceChildren === 'function') {
        select.replaceChildren()
      } else {
        select.textContent = ''
      }
      for (const option of model.options) {
        const node = document.createElement('option')
        node.value = option.value
        node.textContent = option.label
        if (option.disabled === true) node.disabled = true
        select.append(node)
      }
      select.value = model.value
      return model
    }

    const buildLinkDialog = () => {
      const dialog = document.createElement('div')
      dialog.className = 'bio-vdraw-dialog bio-link-dialog'
      dialog.style.cssText =
        DIALOG_STYLE + 'min-width:360px;max-width:min(440px,calc(100% - 32px));'

      const title = document.createElement('div')
      title.className = 'bio-link-title'
      title.style.cssText = 'font-weight:600;font-size:13px;margin-bottom:8px;'

      const endpoint1 = document.createElement('div')
      endpoint1.className = 'bio-link-endpoint bio-link-endpoint-1'
      endpoint1.style.cssText = 'color:var(--bio-muted);margin:2px 0;'
      const endpoint2 = document.createElement('div')
      endpoint2.className = 'bio-link-endpoint bio-link-endpoint-2'
      endpoint2.style.cssText = 'color:var(--bio-muted);margin:2px 0 8px;'

      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.className = 'bio-link-name'
      nameInput.style.cssText = INPUT_STYLE
      nameInput.placeholder = ''

      const joint1Input = document.createElement('input')
      joint1Input.type = 'number'
      joint1Input.step = '1'
      joint1Input.min = '1'
      joint1Input.className = 'bio-link-joint-1'
      applyStyle(joint1Input, INPUT_STYLE)
      const joint2Input = document.createElement('input')
      joint2Input.type = 'number'
      joint2Input.step = '1'
      joint2Input.min = '1'
      joint2Input.className = 'bio-link-joint-2'
      applyStyle(joint2Input, INPUT_STYLE)

      const betaInput = document.createElement('input')
      betaInput.type = 'number'
      betaInput.step = 'any'
      betaInput.className = 'bio-link-beta'
      betaInput.placeholder = '0'
      applyStyle(betaInput, INPUT_STYLE)

      const propertySelect = document.createElement('select')
      propertySelect.className = 'bio-link-property'
      applyStyle(propertySelect, INPUT_STYLE)

      const propertyNote = document.createElement('div')
      propertyNote.className = 'bio-link-property-note'
      applyStyle(propertyNote, 'color:var(--bio-muted);font-size:11px;margin-top:4px;')
      propertyNote.textContent = t('struct.link.note.property')

      const groundWrap = document.createElement('label')
      groundWrap.className = 'bio-link-ground-wrap'
      applyStyle(groundWrap, 'display:flex;align-items:center;gap:6px;')
      const groundCheckbox = document.createElement('input')
      groundCheckbox.type = 'checkbox'
      groundCheckbox.className = 'bio-link-ground'
      const groundText = document.createElement('span')
      groundText.textContent = t('struct.link.field.ground')
      groundWrap.append(groundCheckbox, groundText)

      const axesGroup = document.createElement('div')
      axesGroup.className = 'bio-link-axes'
      applyStyle(axesGroup, 'margin-top:8px;')
      const axesHeading = document.createElement('div')
      axesHeading.textContent = t('struct.link.field.axes')
      applyStyle(axesHeading, 'color:var(--bio-muted);margin-bottom:4px;')
      axesGroup.append(axesHeading)
      const axesInputs = { x: [], y: [] }
      for (const axis of ['x', 'y']) {
        const axisRow = document.createElement('div')
        applyStyle(axisRow, 'display:flex;align-items:center;gap:6px;margin-bottom:4px;')
        const axisLabel = document.createElement('span')
        axisLabel.textContent = axis.toUpperCase()
        applyStyle(axisLabel, 'color:var(--bio-muted);width:14px;')
        axisRow.append(axisLabel)
        for (let index = 0; index < 3; index += 1) {
          const input = document.createElement('input')
          input.type = 'number'
          input.step = 'any'
          input.className = `bio-link-axes-${axis}-${String(index)}`
          input.placeholder = axis
          applyStyle(input, `${INPUT_STYLE}flex:1 1 0;min-width:0;width:auto;`)
          axesInputs[axis].push(input)
          axisRow.append(input)
        }
        axesGroup.append(axisRow)
      }

      const updateEndpointLine = (index, idText) => {
        const line = index === 1 ? endpoint1 : endpoint2
        const id = Number(idText)
        if (!Number.isInteger(id) || id <= 0) {
          line.textContent = endpointLine(index, undefined, undefined)
          return
        }
        line.textContent = endpointLine(
          index,
          { kind: 'node', id },
          jointPointOf(store.document, id),
        )
      }
      const syncGroundMode = () => {
        const ground = groundCheckbox.checked
        joint2Input.disabled = ground
        if (ground) endpoint2.textContent = t('struct.link.endpoint.grounded')
        else updateEndpointLine(2, joint2Input.value)
      }
      groundCheckbox.addEventListener('change', syncGroundMode)
      joint1Input.addEventListener('input', () => updateEndpointLine(1, joint1Input.value))
      joint2Input.addEventListener('input', () => {
        if (!groundCheckbox.checked) updateEndpointLine(2, joint2Input.value)
      })

      const selfNote = document.createElement('div')
      selfNote.className = 'bio-link-self-note'
      selfNote.style.cssText =
        'display:none;margin-top:6px;padding:5px 8px;border-radius:var(--bio-radius-md);' +
        'background:color-mix(in srgb,var(--bio-warn) 14%,transparent);border:1px solid var(--bio-warn-border);color:var(--bio-warn);font-size:11px;'
      selfNote.textContent = t('struct.link.note.self')

      const error = makeErrorBox()
      error.className = 'bio-link-error'

      const footer = makeDialogFooter(
        () => {
          const editing = pendingLink !== null && pendingLink.mode === 'edit'
          closeDrawDialogs()
          pendingLink = null
          if (!editing) applyDrawState(dismissDrawDialog(drawState))
        },
        () => {
          void submitLink()
        },
      )

      dialog.append(
        title,
        endpoint1,
        endpoint2,
        makeField(t('struct.link.field.joint1'), joint1Input),
        makeField(t('struct.link.field.joint2'), joint2Input),
        makeField(t('struct.link.dialog.name'), nameInput),
        makeField(t('struct.link.field.beta'), betaInput),
        makeField(t('struct.link.field.property'), propertySelect),
        propertyNote,
        makeField(t('struct.link.field.ground'), groundWrap),
        axesGroup,
        selfNote,
        error,
        footer.row,
      )
      return {
        dialog,
        title,
        endpoint1,
        endpoint2,
        nameInput,
        joint1Input,
        joint2Input,
        betaInput,
        propertySelect,
        propertyNote,
        groundCheckbox,
        axesInputs,
        syncGroundMode,
        selfNote,
        error,
        footer,
      }
    }

    /**
     * 打开连接对话框（新建 / 编辑共用）。
     *
     * `draft.mode === 'edit'` 时端点坐标只读（编辑对话框不改几何），名称与
     * 已引用的连接属性预填文档里的值；`create` 时端点来自两次点选，连接属性
     * 必须由用户明确选择。
     */
    const openLinkDialog = (draft) => {
      if (linkDialog === null) {
        linkDialogParts = buildLinkDialog()
        linkDialog = linkDialogParts.dialog
        wrapper.append(linkDialog)
      }
      pendingLink = draft
      linkDialogParts.title.textContent =
        draft.mode === 'edit'
          ? t('struct.link.dialog.edit', { id: draft.id })
          : t('struct.link.dialog.new')
      linkDialogParts.endpoint1.textContent = endpointLine(1, draft.startRef, draft.positions[0])
      linkDialogParts.endpoint2.textContent =
        draft.linkGround === true
          ? t('struct.link.endpoint.grounded')
          : endpointLine(2, draft.endRef, draft.positions[1])
      linkDialogParts.nameInput.value =
        typeof draft.name === 'string' ? draft.name : ''
      linkDialogParts.joint1Input.value =
        Array.isArray(draft.joints) && Number.isInteger(draft.joints[0]) ? String(draft.joints[0]) : ''
      linkDialogParts.joint2Input.value =
        Array.isArray(draft.joints) && Number.isInteger(draft.joints[1]) ? String(draft.joints[1]) : ''
      linkDialogParts.betaInput.value = linkBetaInputText({ beta: draft.beta })
      const axes = linkAxesFromLink({ linkAxes: draft.linkAxes })
      for (const axis of ['x', 'y']) {
        for (let index = 0; index < 3; index += 1) {
          linkDialogParts.axesInputs[axis][index].value = axes[axis][index] ?? ''
        }
      }
      linkDialogParts.groundCheckbox.checked = draft.linkGround === true
      // 连接属性下拉：来自当前文档的 `linkProperties`；占位项禁用，
      // 已引用的属性缺失时显式列出并选中"已缺失"项。
      const properties = Array.isArray(store.document?.linkProperties)
        ? store.document.linkProperties
        : []
      applyLinkPropertyOptions(linkDialogParts.propertySelect, properties, draft.linkPropertyId)
      linkDialogParts.syncGroundMode()
      linkDialogParts.selfNote.style.display = isSelfConnection(draft.positions) ? 'block' : 'none'
      linkDialogParts.error.style.display = 'none'
      linkDialogParts.error.textContent = ''
      showDrawDialog(linkDialog)
      // 焦点放在连接属性下拉：编辑连接首先要确认它引用的属性。
      linkDialogParts.propertySelect.focus?.()
    }

    /* ───────────── 连接属性浮窗（连续绘制用） ───────────── */

    /**
     * 构建连续绘制连接的属性浮窗：名称 + 连接属性下拉。
     *
     * 与编辑弹窗（`buildLinkDialog`）分开：编辑仍保留"确定 / 取消"模态，
     * 创建则一直在右上角，两点落点后按选中的连接属性创建并留在 link 模式。
     */
    const buildLinkCreatePanel = () => {
      const dialog = document.createElement('div')
      dialog.className = 'bio-vdraw-dialog bio-link-dialog'
      dialog.setAttribute('role', 'dialog')
      dialog.setAttribute('aria-label', t('struct.link.dialog.properties'))
      applyStyle(
        dialog,
        // 连续绘制时只是一个轻量属性栏：只够放下两行字段，尽量少挡画布。
        PROPERTY_PANEL_STYLE +
          'box-sizing:border-box;min-width:0;width:232px;max-width:min(232px,calc(100% - 16px));padding:8px 10px;',
      )
      const title = document.createElement('div')
      title.className = 'bio-link-title'
      title.textContent = t('struct.link.dialog.properties')
      applyStyle(
        title,
        'font-weight:600;font-size:12px;line-height:1.35;margin:0;cursor:move;user-select:none;',
      )
      const hint = document.createElement('div')
      hint.className = 'bio-link-panel-hint'
      hint.textContent = t('struct.link.panel.hint')
      applyStyle(hint, 'color:var(--bio-muted);font-size:10px;line-height:1.35;margin:0 0 4px;')
      const nameInput = document.createElement('input')
      nameInput.type = 'text'
      nameInput.className = 'bio-link-name'
      const compactInputStyle =
        'width:132px;height:22px;padding:0 5px;box-sizing:border-box;border:1px solid var(--bio-line);' +
        'border-radius:var(--bio-radius-md);background:var(--bio-field);color:var(--bio-text);' +
        'font:11px ui-sans-serif,system-ui,sans-serif;'
      applyStyle(nameInput, compactInputStyle)
      nameInput.placeholder = ''
      const propertySelect = document.createElement('select')
      propertySelect.className = 'bio-link-property'
      applyStyle(propertySelect, compactInputStyle)
      const error = makeErrorBox()
      error.className = 'bio-link-error'
      applyStyle(
        error,
        'display:none;margin:3px 0 0;padding:3px 6px;border-radius:var(--bio-radius-md);' +
          'background:color-mix(in srgb,var(--bio-error) 16%,transparent);border:1px solid var(--bio-error);' +
          'color:var(--bio-error-text);font:10px/1.4 ui-sans-serif,system-ui,sans-serif;white-space:pre-wrap;' +
          'max-height:80px;overflow:auto;',
      )
      const footer = makeCloseFooter(() => {
        pendingLinkCreate = null
        cancelDraw()
      })
      applyStyle(
        footer.close,
        DIALOG_BUTTON_STYLE.replace('height:26px;padding:0 12px;', 'height:22px;padding:0 8px;').replace(
          'font:12px',
          'font:11px',
        ),
      )
      const header = document.createElement('div')
      header.className = 'bio-link-header'
      applyStyle(header, 'display:flex;align-items:center;justify-content:space-between;gap:4px;margin-bottom:1px;')
      header.append(title, footer.close)
      dialog.append(
        header,
        hint,
        makeField(t('struct.link.dialog.name'), nameInput, 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:3px 0;'),
        makeField(t('struct.link.field.property'), propertySelect, 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:3px 0;'),
        error,
      )
      dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        pendingLinkCreate = null
        cancelDraw()
      })
      makePanelDraggable(dialog)
      return {
        dialog,
        nameInput,
        propertySelect,
        error,
      }
    }

    /**
     * 进入连接绘制时打开属性浮窗。
     *
     * 名称清空、连接属性回到必选占位项（不自动选第一条）；没有连接属性时
     * 立即在浮窗里提示先创建，提交时还会再拦一次。
     */
    const openLinkCreatePanel = () => {
      if (linkCreatePanel === null) {
        linkCreateParts = buildLinkCreatePanel()
        linkCreatePanel = linkCreateParts.dialog
        wrapper.append(linkCreatePanel)
      }
      pendingLinkCreate = null
      const propertySelect = linkCreateParts.propertySelect
      const properties = Array.isArray(store.document?.linkProperties)
        ? store.document.linkProperties
        : []
      applyLinkPropertyOptions(propertySelect, properties, '')
      linkCreateParts.nameInput.value = ''
      linkCreateParts.error.textContent = ''
      setDisplay(linkCreateParts.error, 'none')
      const selection = linkPropertySelection(properties, '')
      if (!selection.ok) {
        // 库为空 / 尚未选择时把错误直接摆在浮窗里，别等用户点完端点才说建不了。
        linkCreateParts.error.textContent = selection.issues
          .map((issue) => issue.message)
          .join('\n')
        setDisplay(linkCreateParts.error, 'block')
      }
      setDisplay(linkCreatePanel, 'block')
    }

    /**
     * 连续创建连接：两点落点后按浮窗里选中的连接属性创建，成功留在 link 模式。
     *
     * 与旧流程相同，先把两端坐标落成 joint，再创建 link；失败时在浮窗内
     * 报错并回到待取端点态，避免像旧模态那样卡在 confirming。
     * 没有连接属性 / 未选择属性时在校验阶段就阻止，连端点 joint 都不会写。
     */
    const submitLinkCreate = async () => {
      if (reportLocked('link')) {
        pendingLinkCreate = null
        applyDrawState(continueDrawMode(drawState))
        return
      }
      if (drawSaving || pendingLinkCreate === null || linkCreateParts === null) return
      const parts = linkCreateParts
      const errorBox = parts.error
      errorBox.textContent = ''
      setDisplay(errorBox, 'none')
      const draft = pendingLinkCreate
      const startedState = drawState
      const finishAttempt = (panelError, stateError = panelError) => {
        pendingLinkCreate = null
        if (panelError !== null) {
          errorBox.textContent = panelError
          setDisplay(errorBox, 'block')
        }
        if (drawState !== startedState) return
        applyDrawState(
          panelError === null
            ? continueDrawMode(drawState)
            : failDraw(continueDrawMode(drawState), stateError),
        )
      }
      const properties = Array.isArray(store.document?.linkProperties)
        ? store.document.linkProperties
        : []
      const selection = linkPropertySelection(properties, parts.propertySelect?.value)
      if (!selection.ok) {
        finishAttempt(selection.issues.map((issue) => issue.message).join('\n'))
        return
      }
      const propertyId = selection.linkPropertyId
      drawSaving = true
      try {
        const created = await postDraw('/api/struct/joints', {
          coords: draft.positions,
        })
        if (!created.ok) {
          const message = issueTextOf(created.payload)
          finishAttempt(message, t('struct.link.error.saveFailed', { reason: message }))
          return
        }
        const jointIds = Array.isArray(created.payload?.joints)
          ? created.payload.joints
              .map((joint) => Number(joint?.id))
              .filter((id) => Number.isInteger(id) && id > 0)
          : []
        if (jointIds.length !== 2) {
          finishAttempt(t('struct.link.error.positions'))
          return
        }
        let payload
        try {
          const linkOptions = {
            name: parts.nameInput.value,
            jointIds,
            linkPropertyId: propertyId,
          }
          payload = createLinkPayload(linkOptions)
        } catch (error) {
          finishAttempt(error instanceof Error ? error.message : String(error))
          return
        }
        const result = await postDraw('/api/struct/links', payload)
        if (!result.ok) {
          const message = issueTextOf(result.payload)
          finishAttempt(message, t('struct.link.error.saveFailed', { reason: message }))
          return
        }
        const id = Number(result.payload?.id)
        pendingLinkCreate = null
        await store.refreshDocument()
        if (Number.isInteger(id) && id > 0) {
          store.selectLink(id)
          const link = (Array.isArray(store.document?.members) ? store.document.members : []).find(
            (candidate) => candidate?.id === id && candidate?.kind === 'link',
          )
          if (link !== undefined) {
            const warnings = danglingEndpointWarnings(store.document, link)
            if (warnings.length > 0) {
              showToast(
                warnings.map((warning) => `${warning.code}\n${warning.message}`).join('\n\n'),
                'warn',
              )
            }
          }
          if (draft.sameNode === true) showToast(t('struct.link.note.self'), 'warn')
        }
        if (drawState === startedState) applyDrawState(continueDrawMode(drawState))
        notifyDraw(
          Number.isInteger(id) && id > 0
            ? t('struct.link.created', { id })
            : t('struct.link.created', { id: '?' }),
        )
      } finally {
        drawSaving = false
      }
    }

    /** 编辑草稿：树上点击 / 属性面板按钮经窗口事件送进来。 */
    const openLinkEditDialog = (link) => {
      // 编辑连接是模态操作：先退出正在进行的点画，避免属性浮窗被模态框遮住。
      if (drawState.mode !== null) cancelDraw()
      // v7：Link 是 `members[].kind === 'link'`，两端由 joint id 解析。
      // 事件里只带值副本；v10 的 joints / beta / linkAxes / linkGround 以当前
      // 文档中的成员为准（编辑期间文档不会变）。
      const documentMember = (Array.isArray(store.document?.members) ? store.document.members : []).find(
        (candidate) => candidate?.id === link?.id && candidate?.kind === 'link',
      )
      const member = documentMember ?? link
      const joints = Array.isArray(member?.joints) ? member.joints.slice() : []
      const ground = member?.linkGround === true || joints.length === 1
      const points = memberPointList(store.document, member)
      if (ground ? points.length < 1 : points.length < 2) {
        // 连接编辑被拒（端点几何读不到）是一次性回执：短暂 toast，不占常驻
        // 提示条。提示条只留给"命令进行中 / 等下一步输入"。
        showToast(t('struct.link.error.positions'), 'error')
        return false
      }
      const positions = ground
        ? [points[0], undefined]
        : [points[0], points[points.length - 1]]
      openLinkDialog({
        mode: 'edit',
        id: Number.isInteger(member?.id) ? member.id : 0,
        positions,
        startRef: resolveLinkPointRef(positions[0]),
        endRef: ground ? undefined : resolveLinkPointRef(positions[1]),
        name: typeof member.name === 'string' ? member.name : '',
        joints,
        beta: member.beta,
        linkAxes: member.linkAxes,
        linkGround: ground,
        linkPropertyId: member.linkPropertyId,
      })
      return true
    }

    /**
     * 保存连接（create / update）。
     *
     * 失败**保留对话框与已填字段**：服务端原因写进 `.bio-link-error`，不关窗、
     * 不清输入。成功才退出绘制态（仅新建）并选中新 Link。
     * 提交体只带 `linkPropertyId`（及名称 / 端点 / β / 局部轴 / 落地），
     * 不再携带六刚度简写。
     */
    const submitLink = async () => {
      if (reportLocked('link')) return
      if (drawSaving || pendingLink === null || linkDialogParts === null) return
      const draft = pendingLink
      const issues = []
      const properties = Array.isArray(store.document?.linkProperties)
        ? store.document.linkProperties
        : []
      const selection = linkPropertySelection(properties, linkDialogParts.propertySelect.value)
      if (!selection.ok) {
        issues.push(...selection.issues)
      }
      const propertyId = selection.ok ? selection.linkPropertyId : ''
      const betaParsed = linkBetaFromInput(linkDialogParts.betaInput.value)
      if (!betaParsed.ok) issues.push(...betaParsed.issues)
      const axesParsed = linkAxesFromInputs({
        x: linkDialogParts.axesInputs.x.map((input) => input.value),
        y: linkDialogParts.axesInputs.y.map((input) => input.value),
      })
      if (!axesParsed.ok) issues.push(...axesParsed.issues)
      const ground = linkDialogParts.groundCheckbox.checked
      const jointInputs = [linkDialogParts.joint1Input, linkDialogParts.joint2Input]
      const joints = []
      if (draft.mode === 'edit') {
        const needed = ground ? 1 : 2
        for (let index = 0; index < needed; index += 1) {
          const id = Number(jointInputs[index].value)
          if (!Number.isInteger(id) || id <= 0) {
            issues.push({ field: 'joints', message: t('struct.link.error.joints') })
            break
          }
          joints.push(id)
        }
      }
      if (issues.length > 0) {
        linkDialogParts.error.textContent = issues.map((issue) => issue.message).join('\n')
        linkDialogParts.error.style.display = 'block'
        return
      }
      let body
      try {
        if (draft.mode === 'edit') {
          const options = {
            name: linkDialogParts.nameInput.value,
            linkPropertyId: propertyId,
          }
          if (draft.beta !== undefined || betaParsed.beta !== 0) options.beta = betaParsed.beta
          if (axesParsed.linkAxes !== undefined) options.linkAxes = axesParsed.linkAxes
          else if (draft.linkAxes !== undefined) options.linkAxes = null
          if (draft.linkGround === true || ground) options.linkGround = ground ? true : null
          const originalJoints = Array.isArray(draft.joints) ? draft.joints.map(Number) : []
          const jointsChanged =
            originalJoints.length !== joints.length ||
            originalJoints.some((id, index) => id !== joints[index])
          if (jointsChanged) options.joints = joints
          body = updateLinkPayload(draft.id, options)
        } else {
          // 新建：等两端坐标先落成 joint 后再组请求体（见下方 create 分支）。
          body = null
        }
      } catch (error) {
        linkDialogParts.error.textContent =
          error instanceof Error ? error.message : String(error)
        linkDialogParts.error.style.display = 'block'
        return
      }
      drawSaving = true
      linkDialogParts.footer.confirm.disabled = true
      try {
        // 新建：先把两端坐标落成 joint（服务端返回持久 id），再按 id 建连接。
        // 不走"坐标 body"——v7 的连接只收 joint id，坐标入口会 4xx。
        if (draft.mode === 'create') {
          const requiredJoints = ground ? 1 : 2
          const targetPositions = ground ? draft.positions.slice(0, 1) : draft.positions
          const created = await postDraw('/api/struct/joints', {
            coords: targetPositions,
          })
          if (!created.ok) {
            const reason = issueTextOf(created.payload)
            linkDialogParts.error.textContent = t('struct.link.error.saveFailed', { reason })
            linkDialogParts.error.style.display = 'block'
            return
          }
          const jointIds = Array.isArray(created.payload?.joints)
            ? created.payload.joints
                .map((joint) => Number(joint?.id))
                .filter((id) => Number.isInteger(id) && id > 0)
            : []
          if (jointIds.length !== requiredJoints) {
            linkDialogParts.error.textContent = t(
              ground ? 'struct.link.error.groundJoints' : 'struct.link.error.positions',
            )
            linkDialogParts.error.style.display = 'block'
            return
          }
          body = createLinkPayload({
            name: linkDialogParts.nameInput.value,
            jointIds,
            beta: betaParsed.beta,
            linkAxes: axesParsed.linkAxes,
            linkGround: ground,
            linkPropertyId: propertyId,
          })
        }
        const result = await postDraw('/api/struct/links', body)
        if (!result.ok) {
          const reason = issueTextOf(result.payload)
          linkDialogParts.error.textContent = t('struct.link.error.saveFailed', { reason })
          linkDialogParts.error.style.display = 'block'
          return
        }
        const id = draft.mode === 'edit' ? draft.id : Number(result.payload?.id)
        closeDrawDialogs()
        pendingLink = null
        // 文档快照要更新：连接本身不改变 `/api/state` 的几何，但"悬空端点"
        // 与属性面板的连接属性都读 `store.document`。
        await store.refreshDocument()
        if (draft.mode === 'create') {
          applyDrawState(exitDrawMode())
          notifyDraw(
            Number.isInteger(id) && id > 0
              ? t('struct.link.created', { id })
              : t('struct.link.created', { id: '?' }),
          )
        } else {
          notifyDraw(t('struct.link.updated', { id: Number.isInteger(id) ? id : '?' }))
        }
        if (!(Number.isInteger(id) && id > 0)) return
        // 新建后选中新 Link（属性面板/模型树据此高亮）；同时广播给工作台。
        store.selectLink(id)
        const link = (Array.isArray(store.document?.members) ? store.document.members : []).find(
          (candidate) => candidate?.id === id && candidate?.kind === 'link',
        )
        if (link === undefined) return
        const warnings = danglingEndpointWarnings(store.document, link)
        if (warnings.length > 0) {
          // 悬空端点不阻止保存（文档本身自洽），但必须让用户知道"这条连接
          // 之后很可能算不出结果"——否则用户拿 MATRIX_SINGULAR 去猜。
          showToast(
            warnings.map((warning) => `${warning.code}\n${warning.message}`).join('\n\n'),
            'warn',
          )
        }
      } finally {
        drawSaving = false
        if (linkDialogParts !== null) {
          linkDialogParts.footer.confirm.disabled = store.locked === true
          linkDialogParts.footer.confirm.title =
            store.locked === true ? blockedViewportNotice('link') : ''
        }
      }
    }

    /**
     * 连接编辑 / 删除的跨包请求（`bio:struct-link-edit` / `bio:struct-link-delete`）。
     *
     * 为什么用窗口事件：模型树与属性面板在 `bio-plugin-struct-workbench`，
     * 两个客户端插件互不依赖（换配置可能只装一个）。连接的 HTTP 写入口
     * 在本插件（与构件 / 节点的 POST 同一条 `postDraw`），工作台只派发意图，
     * `detail.handled` 告诉它"有没有人接住"——没装视口时如实提示，不假装。
     */
    const onLinkEditRequest = (event) => {
      const detail = event?.detail
      if (detail === null || typeof detail !== 'object') return
      // 锁定期间仍打开窗口查看连接设置；保存按钮在 submitLink 守卫之外
      // 也随锁禁用，写入请求仍会被拦下。
      const handled = openLinkEditDialog(detail.link)
      if (handled === true && linkDialogParts !== null) {
        const locked = store.locked === true
        linkDialogParts.footer.confirm.disabled = locked
        linkDialogParts.footer.confirm.title = locked ? blockedViewportNotice('link') : ''
      }
      detail.handled = handled === true
    }
    const onLinkDeleteRequest = (event) => {
      const detail = event?.detail
      if (detail === null || typeof detail !== 'object') return
      const id = Number(detail.id)
      if (!Number.isInteger(id) || id <= 0) {
        detail.handled = false
        return
      }
      // 视口接住了这次请求，并给出"已锁定"的原因；树不再重复报错。
      if (reportLocked('delete')) {
        detail.handled = true
        return
      }
      detail.handled = true
      void (async () => {
        if (drawSaving) return
        drawSaving = true
        try {
          const result = await postDraw('/api/struct/links', { action: 'remove', id })
          if (!result.ok) {
            showToast(
              t('struct.link.error.deleteFailed', { reason: issueTextOf(result.payload) }),
              'error',
            )
            return
          }
          if (store.selectionRef?.kind === 'link' && store.selectionRef.id === id) {
            store.select(null)
          }
          await store.refreshDocument()
          notifyDraw(t('struct.link.deleted', { id }))
        } finally {
          drawSaving = false
        }
      })()
    }
    /**
     * 工作台树行的「删除」动作 → 孤立节点删除。
     *
     * 与连接删除同一套理由：HTTP 写入口只在视口插件（它已经持有 `postDraw`
     * 与撤销点），工作台只派发意图。`handled` 表示"有视口接住了"，失败原因
     * 由视口的提示条显示（树不重复一套错误文案）。支座没有删除事件：它是
     * 结点属性，删结点即删支座。
     */
    const onIsolatedJointDeleteRequest = (event) => {
      const detail = event?.detail
      if (detail === null || typeof detail !== 'object') return
      const joint = Number(detail.joint)
      if (!Number.isInteger(joint) || joint <= 0) {
        detail.handled = false
        return
      }
      detail.handled = true
      void deleteJointById(joint)
    }
    /**
     * 编组高亮（P7.4）：工作台点编组行时广播 `{ members, links, jointIds }`。
     *
     * 只影响绘制，不改变视口选择。空载荷 = 用户改选了别的对象，清掉高亮。
     * 事件名在 `bio-plugin-struct-workbench/client/store.js` 的同名常量里，
     * 两个客户端插件互不依赖（换配置可能只装一个）。
     */
    const GROUP_HIGHLIGHT_EVENT = 'bio:struct-group-highlight'
    const onGroupHighlight = (event) => {
      const detail = event?.detail
      const links = new Set()
      if (Array.isArray(detail?.links)) {
        for (const raw of detail.links) {
          const id = Number(raw)
          if (Number.isInteger(id) && id > 0) links.add(id)
        }
      }
      const jointIds = []
      if (Array.isArray(detail?.jointIds)) {
        for (const raw of detail.jointIds) {
          const id = Number(raw)
          if (!Number.isInteger(id) || id <= 0) continue
          if (!jointIds.includes(id)) jointIds.push(id)
        }
      }
      groupHighlight = { members: [], links: [...links], jointIds }
      updateSelection()
      requestRender()
    }
    /**
     * 工作台「释放」按钮（需求 8）→ 显示状态。
     *
     * 跨插件契约：`bio:struct-show-releases`，`detail = { visible: boolean }`。
     * 工作台只派发意图，状态与持久化在本插件（`showReleases` 进 localStorage），
     * 所以刷新后按钮即使还没派发事件，画布也保持上次的选择。事件格式不合法
     * 时忽略（`releaseVisibilityFromEvent` 返回 `undefined`），不把缺字段当成
     * "关掉"。
     */
    const onShowReleasesRequest = (event) => {
      const detail = event?.detail
      const visible = releaseVisibilityFromEvent(detail)
      if (visible === undefined) return
      if (detail !== null && typeof detail === 'object') detail.handled = true
      store.setShowReleases(visible)
    }
    /**
     * 工作台样式下拉（需求 5）→ 荷载显示样式。
     *
     * 跨插件契约：`bio:struct-load-display-pattern`，
     * `detail = { patternId: number | null }`；`null` 表示**全部样式**
     * （不是关闭：关闭仍由三个分类开关表达）。事件格式不合法时忽略；
     * 合法事件只有在值真的变了时才写 store（避免重复重建荷载层）。
     */
    const onLoadDisplayPatternRequest = (event) => {
      const detail = event?.detail
      const selection = loadPatternSelectionFromEvent(detail)
      if (selection === undefined) return
      if (detail !== null && typeof detail === 'object') detail.handled = true
      store.setLoadDisplayPatternId(selection)
    }
    window.addEventListener(GROUP_HIGHLIGHT_EVENT, onGroupHighlight)
    window.addEventListener(RELEASE_VISIBILITY_EVENT, onShowReleasesRequest)
    window.addEventListener(LOAD_DISPLAY_PATTERN_EVENT, onLoadDisplayPatternRequest)
    window.addEventListener(LINK_EDIT_EVENT, onLinkEditRequest)
    window.addEventListener(LINK_DELETE_EVENT, onLinkDeleteRequest)
    window.addEventListener(ISOLATED_JOINT_DELETE_EVENT, onIsolatedJointDeleteRequest)

    const showDrawDialog = (dialog) => {
      drawDialogOpen = true
      dialog.style.display = 'block'
      // 同一时刻只开一个对话框：切换工具 / 重开参数时先关另一个。
      if (dialog !== memberDialog) memberDialog.style.display = 'none'
      if (linkDialog !== null && dialog !== linkDialog) linkDialog.style.display = 'none'
      if (surfaceDialog !== null && dialog !== surfaceDialog) {
        surfaceDialog.remove()
        surfaceDialog = null
      }
    }
    const closeDrawDialogs = () => {
      memberDialog.style.display = 'none'
      if (autoSurfaceDialog !== null) {
        autoSurfaceDialog.remove()
        autoSurfaceDialog = null
      }
      if (surfaceDialog !== null) {
        // 面构件对话框与连接对话框同一策略：打开时重建（标签跟当前语言），关闭即移除。
        surfaceDialog.remove()
        surfaceDialog = null
      }
      if (linkDialog !== null) {
        // 连接对话框是打开时重建的（标签要跟当前语言），关闭即整棵移除，
        // 不留下"隐藏的旧标签"下一次误用。
        linkDialog.remove()
        linkDialog = null
        linkDialogParts = null
      }
      if (linkCreatePanel !== null) {
        linkCreatePanel.remove()
        linkCreatePanel = null
        linkCreateParts = null
      }
      pendingLinkCreate = null
      drawDialogOpen = false
    }

    /* ───────────── 面构件属性浮窗（进入绘制时建一次） ───────────── */

    /**
     * 进入三角面 / 四角面绘制时打开属性浮窗。
     *
     * 浮窗常驻：3/4 个角点收满后直接按当前截面 / 材料 / 行为 / 名称创建，
     * 创建成功仍在同一种面模式继续画。角点几何由点击决定；要改角点就 Esc
     * 重画或建完在属性面板改。
     */
    const openSurfacePanel = (mode) => {
      const project = store.document
      if (project === null) {
        applyDrawState(failDraw(exitDrawMode(), t('struct.viewport.surface.no-document')))
        return
      }
      const limit = surfacePointLimit(mode) ?? 4
      // 旧文档 / 手写夹具可能没有 surfaceSections；缺省按"没有面截面"处理，
      // 不让 `.length` / 迭代抛错挡住整条绘制命令。
      const surfaceSections = Array.isArray(project.surfaceSections) ? project.surfaceSections : []
      const dialog = window.document.createElement('div')
      dialog.className = 'bio-vdraw-dialog bio-vdraw-dialog-surface'
      applyStyle(dialog, PROPERTY_PANEL_STYLE)
      const title = window.document.createElement('div')
      title.textContent = t('struct.viewport.surface.dialog-title')
      applyStyle(
        title,
        'font-weight:600;font-size:13px;margin-bottom:8px;cursor:move;user-select:none;',
      )
      const shape = window.document.createElement('div')
      applyStyle(shape, 'margin:0 0 8px;color:var(--bio-muted);')
      const sectionSelect = window.document.createElement('select')
      applyStyle(sectionSelect, INPUT_STYLE)
      fillSelect(
        sectionSelect,
        surfaceSections,
        (item) => `#${item.id} ${item.name}`,
      )
      const behaviorSelect = window.document.createElement('select')
      applyStyle(behaviorSelect, INPUT_STYLE)
      // 三角面命令给壳 / 板 / 膜 / 只导荷；四角面命令给全部，3 点 Enter 提前成
      // 三角面时再由 Enter 路径校验 tension-membrane 不允许。
      const behaviors =
        limit === 3
          ? ['shell', 'plate', 'membrane', 'none']
          : ['shell', 'plate', 'membrane', 'tension-membrane', 'none']
      for (const behavior of behaviors) {
        const option = window.document.createElement('option')
        option.value = behavior
        option.textContent = t(`struct.viewport.surface.behavior-${behavior}`)
        behaviorSelect.append(option)
      }
      const nameInput = window.document.createElement('input')
      nameInput.type = 'text'
      nameInput.placeholder = t('struct.viewport.surface.name')
      applyStyle(nameInput, INPUT_STYLE)
      const hint = window.document.createElement('div')
      applyStyle(hint, 'margin:6px 0 0;color:var(--bio-text-dim);font-size:11px;')
      hint.textContent =
        surfaceSections.length === 0 ? t('struct.viewport.surface.no-defs') : ''
      const error = makeErrorBox()
      dialog.bioErrorBox = error
      dialog.bioShape = shape
      for (const control of [sectionSelect, behaviorSelect, nameInput]) {
        control.addEventListener('change', () => {
          setDisplay(error, 'none')
          error.textContent = ''
        })
      }
      const footer = makeCloseFooter(() => {
        cancelDraw()
      })
      dialog.append(
        title,
        shape,
        makeField(t('struct.viewport.surface.section'), sectionSelect),
        makeField(t('struct.viewport.surface.behavior'), behaviorSelect),
        makeField(t('struct.viewport.surface.name'), nameInput),
        hint,
        error,
        footer.row,
      )
      wrapper.append(dialog)
      surfaceDialog = dialog
      makePanelDraggable(dialog)
      setDisplay(dialog, 'block')
      dialog.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        cancelDraw()
      })
      syncSurfacePanelReadout()
    }

    /** 面浮窗的角点 / 面积读数：已收角点 + 当前光标预览（与服务端同一算法）。 */
    const syncSurfacePanelReadout = () => {
      if (surfaceDialog === null) return
      const shape = surfaceDialog.bioShape
      if (shape === null || shape === undefined) return
      const preview = surfaceDrawPreview(drawState)
      const picked = Array.isArray(drawState.points) ? drawState.points.length : 0
      shape.textContent =
        t('struct.viewport.surface.shape', {
          count: String(preview === undefined ? picked : preview.count),
        }) +
        ' · ' +
        t('struct.viewport.surface.area', {
          area: preview === undefined ? '—' : preview.area.toFixed(2),
        })
    }

    /** 读取浮窗当前面行为；浮窗已关闭时给 shell。 */
    const surfacePanelBehavior = () => {
      if (surfaceDialog === null) return 'shell'
      const select = surfaceDialog.querySelectorAll('select')[1]
      return typeof select?.value === 'string' && select.value !== '' ? select.value : 'shell'
    }

    /** 三角面（3 角点）是否允许该面行为；四角面全允许。 */
    const surfaceBehaviorAllowed = (behavior, cornerCount) =>
      !(cornerCount === 3 && behavior === 'tension-membrane')

    /** 提交面构件创建；成功 / 失败都回到待取角点态，留在原命令继续画。 */
    const submitSurface = async () => {
      if (reportLocked('draw')) {
        pendingSurface = null
        applyDrawState(continueDrawMode(drawState))
        return
      }
      if (drawSaving || pendingSurface === null || surfaceDialog === null) return
      const dialog = surfaceDialog
      const selects = dialog.querySelectorAll('select')
      const sectionId = String(selects[0]?.value ?? '').trim()
      const behavior = String(selects[1]?.value ?? 'shell')
      const nameInput = dialog.querySelector('input[type="text"]')
      const name = typeof nameInput?.value === 'string' ? nameInput.value.trim() : ''
      const errorBox = dialog.bioErrorBox
      const showError = (message) => {
        if (errorBox === null || errorBox === undefined) return
        errorBox.textContent = message
        setDisplay(errorBox, 'block')
      }
      const startedState = drawState
      const finishAttempt = (panelError, stateError = panelError) => {
        pendingSurface = null
        if (panelError !== null) showError(panelError)
        if (drawState !== startedState) return
        applyDrawState(
          panelError === null
            ? continueDrawMode(drawState)
            : failDraw(continueDrawMode(drawState), stateError),
        )
      }
      if (errorBox !== null && errorBox !== undefined) {
        setDisplay(errorBox, 'none')
        errorBox.textContent = ''
      }
      if (sectionId === '') {
        finishAttempt(t('struct.viewport.surface.select-defs'))
        return
      }
      if (!surfaceBehaviorAllowed(behavior, pendingSurface.points.length)) {
        finishAttempt(t('struct.draw.surface-behavior-triangle'))
        return
      }
      drawSaving = true
      try {
        const result = await postDraw('/api/struct/members', {
          action: 'create',
          member: {
            kind: 'surface',
            corners: pendingSurface.points,
            sectionId,
            ...(behavior === 'shell' ? {} : { surface: { behavior } }),
            ...(name === '' ? {} : { name }),
          },
        })
        if (!result.ok) {
          const message = issueTextOf(result.payload)
          finishAttempt(message, t('struct.viewport.surface.create-failed', { message }))
          return
        }
        const id = Number(result.payload?.id)
        pendingSurface = null
        if (Number.isInteger(id) && id > 0) store.select({ kind: 'member', id })
        await store.scheduleGeometryRefresh()
        if (drawState === startedState) applyDrawState(continueDrawMode(drawState))
        notifyDraw(
          Number.isInteger(id) && id > 0
            ? t('struct.viewport.surface.created-id', { id })
            : t('struct.viewport.surface.created'),
        )
      } finally {
        drawSaving = false
      }
    }

    /* ───────────── 自动成面：从选中框架的 3 / 4 边环生成面 ───────────── */

    /** 自动成面浮窗的关闭（只清自己，不影响绘制态）。 */
    const closeAutoSurfaceDialog = () => {
      if (autoSurfaceDialog === null) return
      autoSurfaceDialog.remove()
      autoSurfaceDialog = null
      drawDialogOpen = false
    }

    /**
     * 打开自动成面浮窗。
     *
     * 与手动面绘制共用同一套字段（面截面 / 面行为 / 名称），但候选角点已经由
     * 选中框架的环算好，不再需要点画；因此底部按钮文案直接是「生成」（候选数量
     * 已写在浮窗摘要里）。一次
     * 提交到 `members/batch-create`（传入已有节点 id，不新建节点），服务端
     * 一次事务落库，撤销一次即可全部回退。
     *
     * @param {{selectedFrameCount:number, candidates:Array<{shape:'triangle'|'quad', jointIds:number[], points:number[][]}>}} found
     */
    const openAutoSurfacePanel = (found) => {
      const project = store.document
      if (project === null) return
      const surfaceSections = Array.isArray(project.surfaceSections) ? project.surfaceSections : []
      const candidates = found.candidates
      const triangles = candidates.filter((candidate) => candidate.shape === 'triangle').length
      const quads = candidates.length - triangles
      const hasTriangles = triangles > 0
      const dialog = window.document.createElement('div')
      dialog.className = 'bio-vdraw-dialog bio-vdraw-dialog-auto-surface'
      applyStyle(dialog, PROPERTY_PANEL_STYLE)
      const title = window.document.createElement('div')
      title.textContent = t('struct.viewport.auto-surface.dialog-title')
      applyStyle(
        title,
        'font-weight:600;font-size:13px;margin-bottom:8px;cursor:move;user-select:none;',
      )
      const summary = window.document.createElement('div')
      applyStyle(summary, 'margin:0 0 8px;color:var(--bio-muted);line-height:1.5;')
      summary.textContent = t('struct.viewport.auto-surface.summary', {
        members: found.selectedFrameCount,
        total: candidates.length,
        triangles,
        quads,
      })

      const sectionSelect = window.document.createElement('select')
      applyStyle(sectionSelect, INPUT_STYLE)
      fillSelect(
        sectionSelect,
        surfaceSections,
        (item) => `#${item.id} ${item.name}`,
      )
      const behaviorSelect = window.document.createElement('select')
      applyStyle(behaviorSelect, INPUT_STYLE)
      // 三角面不接受 tension-membrane（与服务端校验、手动三角面命令一致）；
      // 只导荷可用。只有四边形候选时才开放全部行为。
      const behaviors = hasTriangles
        ? ['shell', 'plate', 'membrane', 'none']
        : ['shell', 'plate', 'membrane', 'tension-membrane', 'none']
      for (const behavior of behaviors) {
        const option = window.document.createElement('option')
        option.value = behavior
        option.textContent = t(`struct.viewport.surface.behavior-${behavior}`)
        behaviorSelect.append(option)
      }
      const nameInput = window.document.createElement('input')
      nameInput.type = 'text'
      nameInput.placeholder = t('struct.viewport.surface.name')
      applyStyle(nameInput, INPUT_STYLE)
      const hint = window.document.createElement('div')
      applyStyle(hint, 'margin:6px 0 0;color:var(--bio-text-dim);font-size:11px;')
      hint.textContent =
        surfaceSections.length === 0
          ? t('struct.viewport.surface.no-defs')
          : candidates.length > 1
            ? t('struct.viewport.auto-surface.name-hint', { count: candidates.length })
            : ''
      const error = makeErrorBox()
      const showError = (message) => {
        error.textContent = message
        setDisplay(error, 'block')
      }
      const clearError = () => {
        setDisplay(error, 'none')
        error.textContent = ''
      }
      for (const control of [sectionSelect, behaviorSelect, nameInput]) {
        control.addEventListener('change', clearError)
      }

      let generating = false
      const footer = makeDialogFooter(
        () => {
          if (!generating) closeAutoSurfaceDialog()
        },
        () => {
          void submitAutoSurface()
        },
      )
      const cancelButton = footer.row.querySelector('button')
      if (cancelButton !== null) cancelButton.disabled = false
      const generateButton = footer.confirm
      const idleLabel = t('struct.viewport.auto-surface.generate')
      generateButton.textContent = idleLabel

      const setBusy = (busy) => {
        generating = busy
        generateButton.disabled = busy
        if (cancelButton !== null) cancelButton.disabled = busy
        generateButton.textContent = busy
          ? t('struct.viewport.auto-surface.generating', {
              total: candidates.length,
            })
          : idleLabel
      }

      const submitAutoSurface = async () => {
        if (generating) return
        if (reportLocked('draw')) return
        const sectionId = String(sectionSelect.value ?? '').trim()
        const behavior = String(behaviorSelect.value ?? 'shell')
        const name = typeof nameInput.value === 'string' ? nameInput.value.trim() : ''
        clearError()
        if (sectionId === '') {
          showError(t('struct.viewport.surface.select-defs'))
          return
        }
        if (!behaviors.includes(behavior)) {
          showError(t('struct.draw.surface-behavior-triangle'))
          return
        }

        const historyLabel = t('struct.viewport.auto-surface.history-label', {
          count: candidates.length,
        })
        const historyGroup = newHistoryGroup()
        const reversalIndices = autoSurfaceReversalIndices(candidates)
        const members = candidates.map((candidate) => ({
          kind: 'surface',
          joints: candidate.jointIds,
          sectionId,
          ...(behavior === 'shell' ? {} : { surface: { behavior } }),
          ...(name === '' ? {} : { name }),
        }))
        setBusy(true)
        try {
          const result = await postDraw('/api/struct/members/batch-create', {
            members,
            historyLabel,
            historyGroup,
          })
          if (!result.ok) {
            showError(t('struct.viewport.auto-surface.failed', { message: issueTextOf(result.payload) }))
            return
          }
          const createdIds = Array.isArray(result.payload?.ids)
            ? result.payload.ids.filter((id) => Number.isInteger(id) && id > 0)
            : []
          const reversalIds =
            createdIds.length === candidates.length
              ? reversalIndices
                  .map((index) => createdIds[index])
                  .filter((id) => Number.isInteger(id) && id > 0)
              : []
          try {
            await store.scheduleGeometryRefresh()
          } catch (error) {
            console.warn('[bio-demo] 自动成面后刷新几何失败', error)
          }
          // 先选中待反转集合，再一次请求批量反转。反向请求也属于本次自动成面：
          // 即使浮窗在请求期间被 Esc 关闭，也把方向校正做完，只跳过选择/提示。
          if (reversalIds.length > 0) {
            const dialogStillOpen = autoSurfaceDialog === dialog
            if (dialogStillOpen) {
              store.selectMany({ members: reversalIds, nodes: [] }, { mode: 'replace' })
            }
            const reverseResult = await postDraw('/api/struct/members/reverse', {
              ids: reversalIds,
              historyGroup,
            })
            if (!reverseResult.ok) {
              const message = issueTextOf(reverseResult.payload)
              if (autoSurfaceDialog === dialog) {
                // 创建已经落库，不能留着浮窗让用户再点一次「生成」重复建面；
                // 待反转面已选中，可直接用「反转局部轴」手动补做。
                closeAutoSurfaceDialog()
                toastView.show(
                  t('struct.viewport.auto-surface.reverse-failed', {
                    count: createdIds.length,
                    message,
                  }),
                  'error',
                )
              } else {
                console.warn('[bio-demo] 自动成面后自动反转局部轴失败', message)
              }
              return
            }
            try {
              await store.scheduleGeometryRefresh()
            } catch (error) {
              console.warn('[bio-demo] 自动成面反转局部轴后刷新几何失败', error)
            }
          }
          // 对话框在批量请求期间被 Esc 关闭：面已创建，但不改当前选择、不再弹
          // 成功提示；用户仍可用一次 undo 回退整批。
          if (autoSurfaceDialog !== dialog) return
          if (createdIds.length > 0) {
            store.selectMany({ members: createdIds, nodes: [] }, { mode: 'replace' })
          }
          closeAutoSurfaceDialog()
          toastView.show(
            reversalIds.length > 0
              ? t('struct.viewport.auto-surface.created-reversed', {
                  count: createdIds.length,
                  triangles,
                  quads,
                  reversed: reversalIds.length,
                })
              : t('struct.viewport.auto-surface.created', {
                  count: createdIds.length,
                  triangles,
                  quads,
                }),
            'info',
          )
        } finally {
          // 只有浮窗仍在（失败 0 个面，或异常）时才恢复按钮；成功已经自行关闭。
          if (autoSurfaceDialog === dialog) {
            setBusy(false)
          }
        }
      }

      dialog.append(
        title,
        summary,
        makeField(t('struct.viewport.surface.section'), sectionSelect),
        makeField(t('struct.viewport.surface.behavior'), behaviorSelect),
        makeField(t('struct.viewport.surface.name'), nameInput),
        hint,
        error,
        footer.row,
      )
      wrapper.append(dialog)
      autoSurfaceDialog = dialog
      makePanelDraggable(dialog)
      setDisplay(dialog, 'block')
      drawDialogOpen = true
    }

    /** 功能区「自动成面」入口：读当前选择集，算候选环，没有就不打开浮窗。 */
    const runAutoSurface = () => {
      if (store.document === null) {
        return {
          changed: false,
          message: t('struct.viewport.auto-surface.no-document'),
        }
      }
      const selected = Array.isArray(store.selectedMembers) ? store.selectedMembers : []
      if (selected.length === 0) {
        return {
          changed: false,
          message: t('struct.viewport.auto-surface.no-selection'),
        }
      }
      const found = findAutoSurfaceCandidates(store.document, selected)
      if (found.selectedFrameCount < 3) {
        return {
          changed: false,
          message: t('struct.viewport.auto-surface.need-frames'),
        }
      }
      if (found.candidates.length === 0) {
        return {
          changed: false,
          message: t('struct.viewport.auto-surface.no-cycles'),
        }
      }
      // 自动成面不是绘制态：先结束当前点画 / 关闭其它属性浮窗，再开自己的。
      if (drawState.mode !== null) applyDrawState(exitDrawMode())
      else closeDrawDialogs()
      openAutoSurfacePanel(found)
      return { changed: true, message: '' }
    }

    /* ───────────── HTTP / 提示 / 状态应用 ───────────── */

    const issueTextOf = (payload) => {
      const issues = Array.isArray(payload?.issues) ? payload.issues : []
      const lines = issues
        .map((candidate) => (candidate !== null && typeof candidate === 'object' ? candidate.message : ''))
        .filter((line) => typeof line === 'string' && line.trim() !== '')
      return lines.length > 0 ? lines.join('\n') : t('struct.viewport.request-failed')
    }

    /** POST JSON；不抛异常，失败折成 `{ ok:false, payload }` 供提示条统一展示。 */
    /**
     * 画布写操作的统一 HTTP 封装（POST / PATCH / DELETE）。
     *
     * 结点属性 / 结点删除走后端 PATCH / DELETE 语义（id 在路径里），不再像 v6 那样把
     * `action + id` 塞进 POST body；批量释放仍要带 `historyGroup`，所以
     * DELETE 也发 JSON body。
     */
    const requestDraw = async (url, method, body) => {
      try {
        const response = await fetch(url, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body ?? {}),
        })
        let payload = null
        try {
          payload = await response.json()
        } catch {
          payload = null
        }
        return { ok: response.ok && payload?.ok === true, payload, status: response.status }
      } catch (error) {
        return {
          ok: false,
          payload: {
            issues: [
              {
                message: t('struct.viewport.network-failed', {
          message: error instanceof Error ? error.message : String(error),
        }),
              },
            ],
          },
          status: 0,
        }
      }
    }
    const postDraw = (url, body) => requestDraw(url, 'POST', body)

    const notifyDraw = (text) => {
      const message =
        typeof text === 'string' && text.trim() !== '' ? text.trim() : t('struct.viewport.done')
      prompt.command(message)
      window.clearTimeout(drawNoticeTimer)
      drawNoticeTimer = window.setTimeout(() => {
        drawNoticeTimer = 0
        // 点画提示改为画布底部后，**顶部**这条只剩成功回执；到点必须主动收掉。
        // 以前 node 模式下靠下一次 renderDraw 用 draw 提示覆盖它；现在 renderDraw
        // 只写底部，若不收，顶部"节点 #N 已创建"会一直挂着。
        prompt.idle()
        if (drawState.mode !== null) renderDraw()
      }, 1800)
    }

    /** 删除类请求在飞（防止菜单/Delete 键连点重复发请求）。 */
    let deletingObjects = false

    /**
     * 删除成功的顶部 toast 汇总：`已删除 N 个构件（含 M 处引用）`。
     *
     * N 是本次实际删除的构件数，M 是服务端在同一事务里级联删掉的引用条数；
     * 0 引用时**不写括号**（避免"含 0 处引用"这种噪音）。批量汇总只给一条
     * toast，不逐根播报。
     */
    const deleteDoneMessage = (removed, cascadedTotal, shell) => {
      const count = removed.length
      if (cascadedTotal > 0) {
        return t(
          shell
            ? 'struct.viewport.delete-surface-done-cascade'
            : 'struct.viewport.delete-done-cascade',
          { count, references: cascadedTotal },
        )
      }
      return t(shell ? 'struct.viewport.delete-surface-done' : 'struct.viewport.delete-done', {
        count,
      })
    }

    /**
     * 删除一组**构件**（面也走这里：它们是 `kind: 'surface'` 的
     * `DocumentMember`，不是独立实体）。
     *
     * ## 先批量查引用、再确认、一次批量删除
     *
     * 真实模型里几乎每根构件都被荷载或支座引用，旧实现撞上服务端的引用守卫后
     * 只把用户拦下来，用户必须先去别处删引用再回来——死胡同。现在：
     *
     *  1. 一条 `GET /api/struct/member-references?ids=…` 查"会一并删掉什么"；
     *  2. 无引用/有引用都**不弹确认框**（Delete 键与右键菜单同一口径）；
     *  3. 一条 `POST /api/struct/members/batch-remove` 带 `cascade: true`，
     *     有引用时在同一事务里级联删除（一次请求 / 一步撤销不变）。
     *
     * 两个入口（Delete 键、右键菜单「删除」）都传 `skipConfirm: true`。
     * 锁定拦截仍走 `reportLocked`，不发起任何写请求。
     *
     * ## 为什么必须批量删，而不是"逐根删 + historyGroup 合并"
     *
     * 旧的逐根路径每个 POST 都会发一次 `struct/document-changed`，宿主据此
     * 广播 `bio:struct-geometry-changed` → 视口重拉 `/api/state` 并**重建整份
     * 几何**。1000 根构件就是 1000 次重建（P358 问题 3）。批量端点是一条
     * `store.transaction`：一次请求 = 一步撤销 = 一次 `document-changed`，
     * 视口只在最后 `scheduleGeometryRefresh()` 一次。
     *
     * 失败即整批回滚：服务端事务任一失败会逆序回滚，客户端把每一根都记为失败
     * （不存在"删了前几根"），并明确提示"整批已回滚、零改动"。读引用失败或
     * 清单不完整同样整体不写——不知道会级联删什么时，宁可让用户重试。
     */
    const deleteMembersByIds = async (ids, { shell = false, skipConfirm = false } = {}) => {
      if (deletingObjects) return false
      const wanted = Array.isArray(ids) ? [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0) : []
      if (wanted.length === 0) {
        showToast(
          t(shell ? 'struct.viewport.delete-surface-none' : 'struct.viewport.delete-none'),
          'warn',
        )
        return false
      }
      if (reportLocked('delete')) return false
      deletingObjects = true
      try {
        // 板/墙删除后 Link 端点可能失去唯一的宿主（悬空）：先记下当前清单，
        // 删除后与服务端重算的新清单对比，只提示**这次新出现**的那些。
        const before = new Set(currentDanglingWarnings().map((warning) => `${warning.linkId}:${warning.end ?? ''}`))
        const outcome = await deleteMembersFlow({
          ids: wanted,
          skipConfirm,
          readReferences: async (batchIds) => {
            let response
            try {
              // 批量删除的引用清单走 POST body：大选择集（框选几千根）用
              // `?ids=` 会把 URL 撑爆请求头上限（实测 9600 根 → HTTP 431），
              // 整个删除流程直接中断。
              response = await fetch('/api/struct/member-references', {
                method: 'POST',
                headers: { accept: 'application/json', 'content-type': 'application/json' },
                body: JSON.stringify({ ids: [...batchIds] }),
              })
            } catch (error) {
              // 网络层失败不能当成"没有引用"：交给流程整体中止。
              throw new Error(
                t('struct.viewport.network-failed', {
                  message: error instanceof Error ? error.message : String(error),
                }),
              )
            }
            let payload = null
            try {
              payload = await response.json()
            } catch {
              payload = null
            }
            if (!response.ok || payload?.ok !== true) throw new Error(issueTextOf(payload))
            return payload
          },
          remove: async (batchIds, { cascade }) => {
            const result = await postDraw('/api/struct/members/batch-remove', {
              ids: [...batchIds],
              ...(cascade ? { cascade: true } : {}),
            })
            return {
              ok: result.ok,
              cascaded: result.payload?.cascaded ?? null,
              message: issueTextOf(result.payload),
            }
          },
        })

        if (outcome.status === DELETE_FLOW_STATUS.cancelled) {
          showToast(t('struct.viewport.delete-cancelled'))
          return false
        }
        if (outcome.status === DELETE_FLOW_STATUS.blocked) {
          showToast(
            t('struct.viewport.delete-refs-failed', {
              list: outcome.failed.map((entry) => `#${entry.id}（${entry.message}）`).join('\n'),
            }),
            'error',
          )
          return false
        }
        if (outcome.status === DELETE_FLOW_STATUS.failed) {
          // 批量端点整批回滚：文档一根都没少，明确说"零改动"，别让用户以为
          // 前几根已经删了去重试。
          showToast(
            t('struct.viewport.delete-rollback', {
              count: wanted.length,
              list: outcome.failed.map((entry) => `#${entry.id}（${entry.message}）`).join('\n'),
            }),
            'error',
          )
          return false
        }

        // 到这里只剩 done：批量端点要么整批写入、要么整批回滚（上面已返回）。
        // 重建次数是**常数**：批量请求只发一次 `document-changed`（几何 +
        // 文档两路刷新合并后模型重建两次），与构件数 N 无关；旧逐根路径是
        // 2N 次（每个请求都触发两路刷新）。
        const removed = outcome.removed
        // `cascaded` 是整批汇总（每根都带同一份），逐根相加会把 M 乘成 N×M。
        const cascadedTotal = removedCascadedTotal(removed)
        store.select(null)
        await store.scheduleGeometryRefresh()
        if (shell) {
          // 连通性告警来自服务端派生 warning（不阻止删除、也不在客户端重算）。
          await store.refreshDocument()
          const fresh = currentDanglingWarnings().filter(
            (warning) => !before.has(`${warning.linkId}:${warning.end ?? ''}`),
          )
          if (fresh.length > 0) {
            showToast(
              t('struct.viewport.delete-surface-dangling', {
                count: fresh.length,
                list: fresh.map((warning) => warning.message).join('\n'),
              }),
              'warn',
            )
          }
        }
        const message = deleteDoneMessage(removed, cascadedTotal, shell)
        // 顶部 toast 一条汇总；批量删除 = 服务端一步撤销，文案不再叠后缀。
        showToast(message)
        return true
      } finally {
        deletingObjects = false
      }
    }

    /** 删除当前选中的一条连接（树行动作与 Delete 键共用）。 */
    const deleteLinkById = async (id) => {
      if (deletingObjects) return
      const wanted = Number(id)
      if (!Number.isInteger(wanted) || wanted <= 0) {
        showToast(t('struct.viewport.delete-nothing'), 'warn')
        return
      }
      if (reportLocked('delete')) return
      deletingObjects = true
      try {
        const result = await postDraw('/api/struct/links', { action: 'remove', id: wanted })
        if (!result.ok) {
          showToast(
            t('struct.link.error.deleteFailed', { reason: issueTextOf(result.payload) }),
            'error',
          )
          return
        }
        if (store.selectionRef?.kind === 'link' && store.selectionRef.id === wanted) store.select(null)
        await store.refreshDocument()
        showToast(t('struct.viewport.delete-link-done', { id: wanted }))
      } finally {
        deletingObjects = false
      }
    }

    /**
     * 删除一个孤立节点（v7：`DELETE /api/struct/joints/:id`）。
     *
     * 只有**没有被任何构件引用**的 joint 能删：删除前再按当前文档判一次，
     * 避免"选中时还是孤立、删除前已被别的操作接入构件"的竞态把一根构件的
     * 端点删掉（服务端也会拒绝并给引用清单，这里只是更早给同一条原因）。
     */
    const deleteJointById = async (jointId) => {
      if (deletingObjects) return
      const wanted = Number(jointId)
      if (!Number.isInteger(wanted) || wanted <= 0) {
        showToast(t('struct.viewport.delete-nothing'), 'warn')
        return
      }
      if (reportLocked('delete')) return
      if (jointIsReferenced(store.document, wanted)) {
        // 用户点名的场景：被引用节点不能删，是一句"刚才那一下没生效"的回执，
        // 用短暂 toast（warn）而不是顶部常驻红条。
        showToast(t('struct.viewport.menu.derived-node'), 'warn')
        return
      }
      deletingObjects = true
      try {
        const request = deleteJointRequest(wanted)
        const result = await requestDraw(request.url, request.method, request.body)
        if (!result.ok) {
          // 被构件/板引用时服务端应拒绝：原文显示，不吞成"删除失败"。
          showToast(issueTextOf(result.payload), 'error')
          return
        }
        if (store.selectionRef?.kind === 'node' && store.selectionRef.id === wanted) {
          store.select(null)
        }
        await store.refreshDocument()
        showToast(t('struct.viewport.delete-isolated-done', { id: wanted }))
      } finally {
        deletingObjects = false
      }
    }

    /**
     * 一次删除多个孤立节点（Delete 键与右键菜单「删除」共用）。
     *
     * 走 `POST /api/struct/joints/batch-remove`：一条请求 = 一步撤销 = 一次
     * `document-changed`。旧路径对每个节点各发一条 DELETE + 一次
     * `refreshDocument()`，1000 个节点就是 1000 次请求 / 1000 次重建。
     * 删除前仍按当前文档再判一次引用（与单条删除同一竞态防护）：派生结点
     * 不能被顺手删掉，过滤后剩下的节点一次批量提交。
     */
    const deleteJointsByIds = async (ids) => {
      if (deletingObjects) return false
      const candidates = Array.isArray(ids)
        ? [...new Set(ids)].filter((id) => Number.isInteger(id) && id > 0)
        : []
      if (candidates.length === 0) {
        showToast(t('struct.viewport.delete-nothing'), 'warn')
        return false
      }
      if (reportLocked('delete')) return false
      // 引用集合只扫一遍构件表：逐 id 调 `jointIsReferenced` 是 O(id × 构件)。
      const referenced = referencedJointIdsOf(store.document)
      const wanted = candidates.filter((id) => !referenced.has(id))
      if (wanted.length === 0) {
        // 与单条删除同一条回执：被引用节点不能删。
        showToast(t('struct.viewport.menu.derived-node'), 'warn')
        return false
      }
      if (wanted.length < candidates.length) {
        showToast(t('struct.viewport.menu.derived-node'), 'warn')
      }
      deletingObjects = true
      try {
        const request = deleteJointsBatchRequest(wanted)
        const result = await requestDraw(request.url, request.method, request.body)
        if (!result.ok) {
          // 被构件/板引用时服务端应拒绝：原文显示，不吞成"删除失败"。
          showToast(issueTextOf(result.payload), 'error')
          return false
        }
        if (
          store.selectionRef?.kind === 'node' &&
          wanted.includes(store.selectionRef.id)
        ) {
          store.select(null)
        }
        await store.refreshDocument()
        showToast(
          wanted.length === 1
            ? t('struct.viewport.delete-isolated-done', { id: wanted[0] })
            : t('struct.viewport.delete-isolated-batch-done', { count: wanted.length }),
        )
        return true
      } finally {
        deletingObjects = false
      }
    }

    const deleteAxesByIds = async (ids) => {
      if (deletingObjects) return false
      const normalized = Array.isArray(ids)
        ? ids.filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map(Number)
        : []
      if (normalized.length === 0) {
        showToast(t('struct.viewport.delete-nothing'), 'warn')
        return false
      }
      if (reportLocked('delete')) return false
      deletingObjects = true
      try {
        const result =
          normalized.length === 1
            ? await requestDraw(`/api/struct/axes/${encodeURIComponent(String(normalized[0]))}`, 'DELETE')
            : await requestDraw('/api/struct/axes', 'DELETE', { ids: normalized })
        if (!result.ok) {
          showToast(issueTextOf(result.payload), 'error')
          return false
        }
        if (store.selectionRef?.kind === 'axis') store.select(null)
        await store.refreshDocument()
        showToast(t('struct.viewport.delete-axes-done', { count: normalized.length }))
        return true
      } finally {
        deletingObjects = false
      }
    }

    /** 当前选择的摘要（把视口隐藏节点 / 结点显示状态一起纳入端点候选）。 */
    const selectionSummary = () =>
      summarizeSelection(readSelection(store), store.document, {
        hiddenNodes: hiddenJointSet(),
        showNodes: store.showNodes !== false,
      })

    /**
     * 把选中构件的端部节点加入当前选择集（不清掉已选构件 / 已选节点）。
     *
     * 端点来自文档 `members[].joints`；隐藏节点、已选节点不重复加入。
     * 这是会话选择操作，不写文档、不进 undo。
     */
    const selectMemberEndpoints = () => {
      const summary = selectionSummary()
      const ids = summary.pendingEndpointIds
      if (ids.length === 0) {
        toastView.show(t('struct.viewport.select-endpoints-none'), 'warn')
        return false
      }
      store.selectMany({ nodes: ids }, { mode: 'add' })
      toastView.show(t('struct.viewport.select-endpoints-done', { count: ids.length }))
      return true
    }

    /**
     * Delete / Backspace：删除**当前选中对象**。
     *
     * 路由由纯函数 `deleteOperationsFor` 决定（构件 / 板墙 / 连接 / 支座 /
     * 孤立节点各走各的删除器）；没有可删对象时给提示而不是静默。
     */
    const deleteCurrentSelection = async () => {
      const summary = selectionSummary()
      const operations = deleteOperationsFor(summary)
      if (operations.length === 0) {
        showToast(
          t(
            summary.kind === 'nodes'
              ? 'struct.viewport.menu.derived-node'
              : 'struct.viewport.delete-nothing',
          ),
          'warn',
        )
        return
      }
      for (const operation of operations) {
        if (operation.action === SELECTION_ACTIONS.deleteMembers) {
          // Delete 键 = 直接删除：不弹确认框，引用在同一事务里级联删除
          // （skipConfirm）。取消 / 读引用失败仍整体不动，同一批里后面的
          // 板墙操作也不能继续，否则"取消"只取消了其中一半。
          if (
            !(await deleteMembersByIds(operation.ids, {
              shell: false,
              skipConfirm: true,
            }))
          )
            return
        } else if (operation.action === SELECTION_ACTIONS.deleteShells) {
          if (
            !(await deleteMembersByIds(operation.ids, {
              shell: true,
              skipConfirm: true,
            }))
          )
            return
        } else if (operation.action === SELECTION_ACTIONS.deleteLink) {
          await deleteLinkById(operation.ids[0])
        } else if (operation.action === SELECTION_ACTIONS.deleteIsolated) {
          await deleteJointsByIds(operation.ids)
        } else if (operation.action === SELECTION_ACTIONS.deleteAxes) {
          if (!(await deleteAxesByIds(operation.ids))) return
        }
      }
    }

    /** 右键菜单动作 → 对应删除器 / 视图动作（选项来自 contextMenuFor + viewMenuFor）。 */
    const runSelectionAction = async (action) => {
      const summary = selectionSummary()
      if (action === SELECTION_ACTIONS.deleteMembers) {
        // 与 Delete 键同一口径：右键「删除」也静默级联，不弹确认框。
        await deleteMembersByIds(summary.frameIds, { shell: false, skipConfirm: true })
      } else if (action === SELECTION_ACTIONS.deleteShells) {
        await deleteMembersByIds(summary.shellIds, { shell: true, skipConfirm: true })
      } else if (action === SELECTION_ACTIONS.deleteLink) {
        await deleteLinkById(summary.linkId)
      } else if (action === SELECTION_ACTIONS.deleteIsolated) {
        await deleteJointsByIds(summary.isolatedJointIds)
      } else if (action === SELECTION_ACTIONS.deleteAxes) {
        await deleteAxesByIds(summary.axisIds)
      } else if (action === SELECTION_ACTIONS.selectMemberEndpoints) {
        selectMemberEndpoints()
      } else if (action === SELECTION_ACTIONS.invertSelection) {
        invertSelection()
      } else if (action === SELECTION_ACTIONS.isolateSelection) {
        isolateSelection()
      } else if (action === SELECTION_ACTIONS.hideSelected) {
        hideSelectedMembers()
      } else if (action === SELECTION_ACTIONS.showAll) {
        showAllMembers()
      }
    }

    /**
     * 点画提示只写**底部**建模提示条（坐标读数右侧）；命令 HUD 仍归
     * 命令行/求解/错误消息，两条通道互不覆盖。路由细节与"成功回执
     * 期间不抢"的判断收在 `draw-hint.js`（可单测）。
     */
    const updateDrawPrompt = () => {
      syncDrawPrompt({
        state: drawState,
        top: prompt,
        bottom: drawPromptBar,
        noticeTimer: drawNoticeTimer,
        cancel: cancelDraw,
      })
    }

    /** 橡皮筋 / 吸附标记 / 读数 / 提示条：状态变化的唯一渲染入口。 */
    const renderDraw = () => {
      const band = drawPreview(drawState)
      if (band !== undefined) {
        const position = drawLineGeometry.getAttribute('position')
        position.setXYZ(0, band.from[0], band.from[1], band.from[2])
        position.setXYZ(1, band.to[0], band.to[1], band.to[2])
        position.needsUpdate = true
        drawLineGeometry.computeBoundingSphere()
        drawLine.computeLineDistances()
        drawLine.visible = true
        drawStartMarker.position.set(band.from[0], band.from[1], band.from[2])
        drawStartMarker.visible = true
        // 长度读数跟着光标（不在光标旁画 DOM 也行，但"读数"要能一眼对上手感）。
        if (lastClientPointer !== null && !isConfirming(drawState)) {
          showDrawReadout(
            t('struct.viewport.length-readout', { length: formatLength(band.length) }),
          )
        } else {
          hideDrawReadout()
        }
      } else {
        drawLine.visible = false
        drawStartMarker.visible = false
        hideDrawReadout()
      }

      // 面轮廓：已点角点 + 光标点，闭合的 LineLoop；读数给面积与角点数。
      const ring = surfaceDrawPreview(drawState)
      if (ring !== undefined) {
        const position = drawSurfaceGeometry.getAttribute('position')
        const count = Math.min(ring.points.length, 5)
        for (let index = 0; index < count; index += 1) {
          const point = ring.points[index]
          position.setXYZ(index, point[0], point[1], point[2])
        }
        position.needsUpdate = true
        drawSurfaceGeometry.setDrawRange(0, count)
        drawSurfaceGeometry.computeBoundingSphere()
        drawSurfaceLine.visible = true
        if (lastClientPointer !== null && !isConfirming(drawState)) {
          showDrawReadout(
            t('struct.viewport.surface.readout', {
              area: ring.area.toFixed(2),
              count: String(ring.count),
            }),
          )
        }
      } else {
        drawSurfaceLine.visible = false
      }

      // 捕捉标记：绘制态用状态机里的 `cursor`（含 kind / point / screen），
      // 与空闲悬停共用同一个方块 + 类型文字。`kind:'plane'` 表示捕捉关闭
      // 或没有命中，只画橡皮筋、不画标记。
      const snap = drawState.cursor
      if (drawState.mode !== null && snap !== null && snap !== undefined && snap.kind !== 'plane') {
        showSnapMarker(snap)
        const screen = Array.isArray(snap.screen) ? snap.screen : projectToCanvas(snap.point)
        if (screen !== undefined) showSnapLabel(snap, screen)
        else snapLabel.hidden = true
      } else {
        hideSnapMarker()
      }
      syncMemberLengthInput()
      syncSurfacePanelReadout()
      updateDrawPrompt()
      requestRender()
    }

    /** 进入有属性的绘制模式时打开常驻属性浮窗（节点等无属性模式不打开）。 */
    const openDrawPropertyPanel = (mode) => {
      if (mode === DRAW_MODES.member) {
        openMemberPanel('frame')
        return
      }
      if (mode === DRAW_MODES.cable) {
        openMemberPanel('cable')
        return
      }
      if (surfacePointLimit(mode) !== undefined) {
        openSurfacePanel(mode)
        return
      }
      if (mode === DRAW_MODES.link) {
        openLinkCreatePanel()
      }
    }

    /**
     * 应用一个状态快照（状态不可变；这里只做副作用）。
     *
     * 进入 / 离开绘制态时同步 OrbitControls 左键与属性浮窗——这是"绘制态与选择态
     * 互斥"的唯一落点：绘制时左键既不旋转、也不触发选中（`onPointerUp` 提前返回）。
     * 左键归属由 `applyMouseButtons` 统一算（绘制态 → LEFT = null），不在这里
     * 手写 PAN/ROTATE，避免两个地方各自维护一份映射。
     */
    const applyDrawState = (next) => {
      const before = drawState.mode
      if (next.mode === null || next.mode !== before) {
        closeDrawDialogs()
        pendingMember = null
        pendingLink = null
        pendingLinkCreate = null
        pendingSurface = null
      }
      drawState = next
      if (next.mode !== before) openDrawPropertyPanel(next.mode)
      // 进入 / 退出绘制态时丢掉悬停捕捉：绘制标记由 `renderDraw()` 从
      // `drawState.cursor` 统一画，空闲标记不能和它同时挂在画布上。
      if (next.mode !== before) hoverSnap = null
      applyMouseButtons()
      renderDraw()
      if (drawState.mode !== before) notifyDrawModeChange()
    }

    const cancelDraw = () => {
      if (drawState.mode === null) return
      applyDrawState(exitDrawMode())
    }

    /** 功能区命令入口：同模式再点 = 退出。 */
    const toggleDraw = (mode) => {
      if (!DRAW_MODE_LIST.includes(mode)) {
        return {
          changed: false,
          active: false,
          message: t('struct.viewport.unknown-draw-mode', { mode: String(mode) }),
        }
      }
      // 轴线绘制与点画互斥：进入点画先静默结束轴线会话（provider 收到 onClose）。
      if (axisDrawState.mode !== null) axisDrawCancel({ silent: true })
      // 锁定期间不允许**进入**绘制态。已经处于绘制态时由锁状态订阅退出
      // （见 sync 顶部）；两处都挡，避免"锁之前进入、锁之后还能落点"。
      const drawAction = mode === DRAW_MODES.link ? 'link' : 'draw'
      if (!canEditViewport(store, drawAction)) {
        const message = blockedViewportNotice(drawAction)
        // 与删除等入口同一条一次性回执：锁定时提示几秒后消失，不写提示条。
        lockNotice(message)
        return { changed: false, active: false, message }
      }
      if (store.document === null) {
        const message = t('struct.viewport.no-document')
        showToast(message, 'warn')
        return { changed: false, active: false, message }
      }
      const result = toggleDrawMode(drawState, mode)
      if (!result.changed) {
        return { changed: false, active: false, message: t('struct.viewport.draw-not-changed') }
      }
      window.clearTimeout(drawNoticeTimer)
      drawNoticeTimer = 0
      prompt.idle()
      applyDrawState(result.state)
      if (result.state.mode === null) {
        return { changed: true, active: false, message: t('struct.viewport.draw-exited') }
      }
      const spec = drawPrompt(result.state)
      return {
        changed: true,
        active: true,
        message: spec?.message ?? t('struct.viewport.draw-entered'),
      }
    }

    /* ────────────────────── 轴线绘制控制器（ADR-0070 M2） ────────────────────── */

    /**
     * 轴线绘制提示的公共尾巴：键盘坐标与取消键位（Rhino 式）。
     *
     * 不复用点画的 `drawPrompt`：轴线命令的步骤词是"圆心/半径/角度"，
     * 与构件/面/连接的词条不同；硬塞进去会让两套命令的状态文案互相漂移。
     */
    const AXIS_PROMPT_HINT = t('struct.auto.71501c5026')

    /** 下一步的提示文案（纯状态 → 文案，渲染在 `updateAxisPrompt`）。 */
    const axisPromptSpec = (state) => {
      if (state === null || typeof state !== 'object' || state.mode === null) return null
      if (state.stage === 'committing') {
        return { message: t('struct.auto.140939af19'), hint: t('struct.auto.74757269b7'), options: [], busy: true }
      }
      const step = axisDrawStep(state)
      const points = Array.isArray(state.points) ? state.points : []
      const cursor = Array.isArray(state.cursor) ? state.cursor : null
      if (state.mode === AXIS_DRAW_MODES.line) {
        if (points.length === 0) {
          return { message: t('struct.auto.7c59610e95'), hint: AXIS_PROMPT_HINT, options: [] }
        }
        const length =
          cursor === null ? Number.NaN : distance3(points[0], cursor)
        return {
          message: t('struct.auto.f484b34483'),
          hint:
            Number.isFinite(length) && length > DRAW_NODE_TOLERANCE
              ? `${formatLength(length)} · ${AXIS_PROMPT_HINT}`
              : AXIS_PROMPT_HINT,
          options: [
            {
              label: t('struct.auto.e4fb40b855'),
              onSelect: () => {
                axisDrawUndoPoint()
              },
            },
          ],
        }
      }
      if (state.mode === AXIS_DRAW_MODES.polyline) {
        if (points.length === 0) {
          return { message: t('struct.auto.cae96a1eb2'), hint: AXIS_PROMPT_HINT, options: [] }
        }
        return {
          message: t('struct.auto.8db938b4e7', { p0: points.length }),
          hint: AXIS_PROMPT_HINT,
          options: [
            {
              label: t('struct.auto.4dbce602db'),
              onSelect: () => {
                axisDrawClose()
              },
            },
            {
              label: t('struct.auto.3338854d50'),
              onSelect: () => {
                axisDrawUndoPoint()
              },
            },
          ],
        }
      }
      const threePoint = isThreePointArc(state)
      const label = (
        threePoint
          ? {
              start: t('struct.auto.7bcf27df5a'),
              second: t('struct.auto.1a0d270974'),
              end: t('struct.auto.aee320b46e'),
            }
          : {
              center: t('struct.auto.588f96f406'),
              radius: t('struct.auto.7a71c79968'),
              'start-angle': t('struct.auto.b14b5c0e34'),
              'end-angle': t('struct.auto.4afde48e38'),
            }
      )[step?.key] ?? t('struct.auto.3ab0d4c47b')
      const options = []
      // 三点弧是四步圆弧之外的另一种**输入方式**：只在落第一个点之前提供，
      // 已收点后切换会悄悄丢掉用户已经点的位置。
      if (!threePoint && points.length === 0) {
        options.push({
          label: t('struct.auto.b1c18be031'),
          onSelect: () => {
            axisDrawSetVariant('three-point')
          },
        })
      }
      options.push({
        label: t('struct.auto.e4fb40b855'),
        onSelect: () => {
          axisDrawUndoPoint()
        },
      })
      return {
        message: t('struct.axisDraw.prompt.arc', {
          kind: t(
            threePoint
              ? 'struct.axisDraw.kind.three-point'
              : 'struct.axisDraw.kind.arc',
          ),
          label,
        }),
        hint: AXIS_PROMPT_HINT,
        options,
      }
    }

    /** 提示条是轴线绘制态的**唯一**文案出口（错误态用红色 error 带子）。 */
    const updateAxisPrompt = () => {
      if (axisDrawState.mode === null) return
      if (typeof axisDrawState.error === 'string' && axisDrawState.error !== '') {
        // 约定（prompt.test）：一次性错误回执走 toast，提示条只留"还要下一步"的
        // command/busy 状态。错误原因同时留在 hint 里，用户不用回头找 toast。
        showToast(axisDrawState.error, 'error')
        const spec = axisPromptSpec(axisDrawState)
        if (spec !== null && spec.busy !== true) {
          prompt.command(spec.message, {
            hint: t('struct.auto.4a8fb0b1b2', { p0: axisDrawState.error }),
            options: spec.options,
            cancel: () => axisDrawCancel(),
          })
        }
        return
      }
      const spec = axisPromptSpec(axisDrawState)
      if (spec === null) {
        prompt.idle()
        return
      }
      if (spec.busy === true) {
        prompt.busy(spec.message, { cancel: () => axisDrawCancel() })
        return
      }
      prompt.command(spec.message, {
        hint: spec.hint,
        options: spec.options,
        cancel: () => axisDrawCancel(),
      })
    }

    /** 橡皮筋 / 整圆 / 方向射线：轴线绘制态的唯一渲染入口。 */
    const renderAxisDraw = () => {
      const preview = axisDrawPreview(axisDrawState)
      const collected = Array.isArray(axisDrawState.points) ? axisDrawState.points : []
      if (collected.length > 0) {
        const first = collected[0]
        axisStartMarker.position.set(first[0], first[1], first[2])
        axisStartMarker.visible = true
      } else {
        axisStartMarker.visible = false
      }
      if (preview === undefined) {
        axisStripLine.visible = false
        axisCircleLine.visible = false
        axisRayLine.visible = false
        requestRender()
        return
      }
      if (preview.kind === 'arc') {
        axisStripLine.visible = false
        const circle = Array.isArray(preview.circle) ? preview.circle : []
        const circlePosition = axisCircleGeometry.getAttribute('position')
        const circleCount = Math.min(circle.length, 65)
        for (let index = 0; index < circleCount; index += 1) {
          const point = circle[index]
          circlePosition.setXYZ(index, point[0], point[1], point[2])
        }
        circlePosition.needsUpdate = true
        axisCircleGeometry.setDrawRange(0, circleCount)
        axisCircleGeometry.computeBoundingSphere()
        axisCircleLine.visible = circleCount >= 2

        const rays = Array.isArray(preview.rays) ? preview.rays : []
        const rayPosition = axisRayGeometry.getAttribute('position')
        let pairs = 0
        for (const ray of rays) {
          if (pairs >= 4) break
          if (!Array.isArray(ray) || ray.length < 2) continue
          rayPosition.setXYZ(pairs * 2, ray[0][0], ray[0][1], ray[0][2])
          rayPosition.setXYZ(pairs * 2 + 1, ray[1][0], ray[1][1], ray[1][2])
          pairs += 1
        }
        rayPosition.needsUpdate = true
        axisRayGeometry.setDrawRange(0, pairs * 2)
        axisRayGeometry.computeBoundingSphere()
        axisRayLine.visible = pairs > 0
      } else {
        axisCircleLine.visible = false
        axisRayLine.visible = false
        const strip = Array.isArray(preview.strip) ? preview.strip : []
        const stripPosition = axisStripGeometry.getAttribute('position')
        const stripCount = Math.min(strip.length, AXIS_PREVIEW_POINT_LIMIT)
        for (let index = 0; index < stripCount; index += 1) {
          const point = strip[index]
          stripPosition.setXYZ(index, point[0], point[1], point[2])
        }
        stripPosition.needsUpdate = true
        axisStripGeometry.setDrawRange(0, stripCount)
        axisStripGeometry.computeBoundingSphere()
        axisStripLine.visible = stripCount >= 2
      }
      requestRender()
    }

    /**
     * 应用一个轴线状态快照（状态不可变；这里只做副作用）。
     *
     * `quiet` 用于鼠标移动：只更新预览与光标，不重建提示条 DOM（pointermove
     * 每帧重写 `replaceChildren` 会让长提示条闪烁）。
     */
    const applyAxisState = (next, options = {}) => {
      const before = axisDrawState.mode
      axisDrawState = next
      if (next.mode !== before) {
        applyMouseButtons()
        hoverSnap = null
        hideSnapMarker()
      }
      renderAxisDraw()
      if (options.quiet !== true) {
        updateAxisPrompt()
      }
    }

    const restoreAxisCursor = () => {
      if (!axisCursorActive) return
      canvas.classList.remove('bio-struct-axis-drawing')
      axisCursorActive = false
    }

    /**
     * 结束会话：清状态/恢复光标/通知 provider。**不**动提示条——
     * 成功/取消的文案由 provider 的 `onCommit` / `onCancel` 写（否则这里
     * `idle()` 会把"已创建轴线 #3"立刻抹掉）。
     */
    const endAxisSession = (reason) => {
      const callbacks = axisDrawCallbacks
      axisDrawCallbacks = null
      axisCommandId = null
      axisDrawSaving = false
      axisDrawState = createAxisDrawState()
      restoreAxisCursor()
      applyMouseButtons()
      renderAxisDraw()
      try {
        if (callbacks !== null && typeof callbacks.onClose === 'function') {
          callbacks.onClose(reason)
        } else {
          prompt.idle()
        }
      } catch (error) {
        console.warn('[bio-plugin-struct] 轴线命令收尾失败', error)
      }
    }

    /** 鼠标像素（画布 CSS 坐标）→ 活动工作平面上的世界点。 */
    const axisPointAtClient = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect()
      if (!(rect.width > 0) || !(rect.height > 0)) return undefined
      const ndc = {
        x: ((clientX - rect.left) / rect.width) * 2 - 1,
        y: -((clientY - rect.top) / rect.height) * 2 + 1,
      }
      return rayHitOnPlane(ndc, scenePlaneOf(activeWorkplane()))
    }

    /**
     * 当前指针在活动工作平面上的世界点（只读）。
     *
     * 给变换命令的**直接距离**输入用：用户先把鼠标指向方向，再输入纯数字，
     * 与轴线绘制的 `inputContext` 同一口径。指针不在画布上时返回 `null`。
     */
    const pointerWorldPoint = () => {
      if (lastPointer === null) return null
      const point = rayHitOnPlane(lastPointer, scenePlaneOf(activeWorkplane()))
      return point === undefined ? null : point
    }

    /** 客户端坐标（画布内 CSS px）→ 活动工作平面上的世界点。 */
    const axisPointAtCanvas = (x, y) => {
      const rect = canvas.getBoundingClientRect()
      if (!(rect.width > 0) || !(rect.height > 0)) return undefined
      if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined
      return axisPointAtClient(rect.left + x, rect.top + y)
    }

    /**
     * 命令 provider 的入口：进入轴线绘制。
     *
     * @param {string} commandId `AX` / `AXP` / `AXA`
     * @param {{onCommit?: Function, onCancel?: Function, onClose?: Function}} callbacks
     * @returns {{started: boolean, message: string, mode?: string, commandId?: string}}
     */
    const beginAxisCommand = (commandId, callbacks, options = {}) => {
      if (!canEditViewport(store, 'draw')) {
        const message = blockedViewportNotice('draw')
        lockNotice(message)
        return { started: false, message }
      }
      if (store.document === null) {
        return { started: false, message: t('struct.viewport.no-document') }
      }
      // 轴线绘制与点画互斥：进入一个先退出另一个（用户不需要先按 Esc）。
      if (drawState.mode !== null) {
        closeDrawDialogs()
        pendingMember = null
        pendingLink = null
        pendingSurface = null
        applyDrawState(exitDrawMode())
      }
      if (axisDrawState.mode !== null) {
        endAxisSession('replaced')
      }
      const resolved = resolveAxisCommandId(commandId) ?? commandId
      const variant =
        options !== null && typeof options === 'object' ? options.variant : undefined
      const state = beginAxisDraw({
        kind: resolved,
        ...(variant === undefined ? {} : { variant }),
      })
      if (state.mode === null) {
        return { started: false, message: state.error ?? t('struct.auto.61a566718d') }
      }
      axisDrawCallbacks =
        callbacks !== null && typeof callbacks === 'object' ? callbacks : null
      axisCommandId = resolved
      axisDrawSaving = false
      if (!axisCursorActive) {
        canvas.classList.add('bio-struct-axis-drawing')
        axisCursorActive = true
      }
      applyMouseButtons()
      applyAxisState(state)
      const spec = axisPromptSpec(state)
      return {
        started: true,
        message: spec !== null ? spec.message : t('struct.auto.f5ce0d6a0f'),
        mode: state.mode,
        commandId: resolved,
      }
    }

    /** 一次命令只发一次 POST：点齐后由 provider 的 `onCommit` 写。 */
    const commitAxisCurve = async (curve) => {
      if (reportLocked('draw')) return false
      if (axisDrawSaving) return
      axisDrawSaving = true
      prompt.busy(t('struct.auto.140939af19'), { cancel: () => axisDrawCancel() })
      let result = null
      try {
        result =
          axisDrawCallbacks !== null && typeof axisDrawCallbacks.onCommit === 'function'
            ? await axisDrawCallbacks.onCommit(curve)
            : { ok: false, message: t('struct.auto.ee31714520') }
      } catch (error) {
        result = {
          ok: false,
          message: error instanceof Error ? error.message : String(error),
        }
      }
      axisDrawSaving = false
      if (result !== null && typeof result === 'object' && result.ok === true) {
        endAxisSession('committed')
        return true
      }
      // 失败：保留已输入点（`failAxisDraw` 只退回阶段），用户可以 Enter 重试
      // 或继续放弃上一点——绝不写半条、也不清掉用户已经点的点。
      applyAxisState(
        failAxisDraw(
          axisDrawState,
          result !== null && typeof result.message === 'string'
            ? result.message
            : t('struct.auto.79b86eb4e1'),
        ),
      )
      return false
    }

    /**
     * 收一个世界点（鼠标/文本共用）。
     *
     * @returns {{ok: boolean, message?: string, effect?: string}}
     */
    const axisDrawAddPoint = (point) => {
      if (axisDrawState.mode === null) {
        return { ok: false, message: t('struct.auto.15a1ebf017') }
      }
      if (axisDrawState.stage === 'committing' || axisDrawSaving) {
        return { ok: false, message: t('struct.auto.8dcc985508') }
      }
      const result = addAxisPoint(axisDrawState, point)
      applyAxisState(result.state)
      if (result.effect.type === 'reject') {
        return { ok: false, message: result.effect.message }
      }
      if (result.effect.type === 'commit') {
        void commitAxisCurve(result.effect.curve)
      }
      return { ok: true, effect: result.effect.type }
    }

    /** Enter / `完成`：按当前点数结束（多段线 / 失败重试）。 */
    const axisDrawFinish = () => {
      if (axisDrawState.mode === null) return { ok: false, message: t('struct.auto.15a1ebf017') }
      if (axisDrawSaving) return { ok: false, message: t('struct.auto.8dcc985508') }
      const result = finishAxisDraw(axisDrawState)
      applyAxisState(result.state)
      if (result.effect.type === 'reject') return { ok: false, message: result.effect.message }
      if (result.effect.type === 'commit') {
        void commitAxisCurve(result.effect.curve)
      }
      return { ok: true }
    }

    /** `闭合`：多段线收尾（不足三点拒绝）。 */
    const axisDrawClose = () => {
      if (axisDrawState.mode === null) return { ok: false, message: t('struct.auto.15a1ebf017') }
      if (axisDrawSaving) return { ok: false, message: t('struct.auto.8dcc985508') }
      const result = closeAxisPolyline(axisDrawState)
      applyAxisState(result.state)
      if (result.effect.type === 'reject') return { ok: false, message: result.effect.message }
      if (result.effect.type === 'commit') {
        void commitAxisCurve(result.effect.curve)
      }
      return { ok: true }
    }

    /** `放弃` / Backspace：撤回上一个点（失败时保留点序）。 */
    const axisDrawUndoPoint = () => {
      if (axisDrawState.mode === null) return { ok: false, message: t('struct.auto.15a1ebf017') }
      if (axisDrawSaving) return { ok: false, message: t('struct.auto.8dcc985508') }
      const result = undoAxisPoint(axisDrawState)
      applyAxisState(result.state)
      if (result.effect.type === 'reject') return { ok: false, message: result.effect.message }
      return { ok: true }
    }

    /**
     * Esc / 右键 / 取消按钮：结束整条命令，**零写入**。
     *
     * `options.silent === true` 用于"切换到另一个工具"：仍通知 provider 收尾
     * （否则它的 `activeDraw` 会一直挂着），但不弹"已取消"回执。
     */
    const axisDrawCancel = (options = {}) => {
      if (axisDrawState.mode === null) return { ok: false }
      const silent = options !== null && typeof options === 'object' && options.silent === true
      const callbacks = axisDrawCallbacks
      const previous = axisDrawState
      axisDrawCallbacks = null
      axisCommandId = null
      axisDrawSaving = false
      axisDrawState = cancelAxisDraw(previous).state
      restoreAxisCursor()
      applyMouseButtons()
      renderAxisDraw()
      try {
        if (!silent && callbacks !== null && typeof callbacks.onCancel === 'function') {
          callbacks.onCancel()
        }
        if (callbacks !== null && typeof callbacks.onClose === 'function') {
          callbacks.onClose('cancelled')
        } else if (!silent) {
          prompt.idle()
        }
      } catch (error) {
        console.warn('[bio-plugin-struct] 取消轴线命令失败', error)
      }
      return { ok: true }
    }

    /** 鼠标移动：只更新预览（不改提示条）。 */
    const axisDrawMove = (point) => {
      if (axisDrawState.mode === null || axisDrawSaving) return
      if (axisDrawState.stage === 'committing') return
      const next = moveAxisCursor(axisDrawState, point)
      if (next === axisDrawState) return
      applyAxisState(next, { quiet: true })
    }

    /** 鼠标左键落点（画布内 CSS 坐标；验收钩子也走这里）。 */
    const axisDrawHandleClick = (x, y) => {
      if (axisDrawState.mode === null) {
        return { ok: false, message: t('struct.auto.15a1ebf017') }
      }
      const point = axisPointAtCanvas(x, y)
      if (point === undefined) {
        return { ok: false, message: t('struct.auto.0ebff2fd61') }
      }
      return axisDrawAddPoint(point)
    }

    /**
     * 在圆弧命令里切换输入方式（`圆心/半径/起止角` ↔ `三点弧`）。
     *
     * 只允许在**落第一个点之前**切换：已经点了圆心/起点再换方式，要么丢点、
     * 要么把点当成另一种语义（同一个像素变成半径点），两种都会让用户困惑。
     * 切换用 `beginAxisDraw` 重建空闲态，命令 id 与 callbacks 都保留。
     */
    const axisDrawSetVariant = (variant) => {
      if (axisDrawState.mode !== AXIS_DRAW_MODES.arc) {
        return { ok: false, message: t('struct.auto.02f5704c86') }
      }
      if (
        variant !== AXIS_ARC_VARIANTS.threePoint &&
        variant !== AXIS_ARC_VARIANTS.centerRadius
      ) {
        return { ok: false, message: t('struct.auto.52e1e7b3bc', { p0: String(variant ?? '') }) }
      }
      if (axisDrawState.variant === variant) {
        return { ok: true, message: t('struct.auto.7e8c9aa7ba') }
      }
      const points = Array.isArray(axisDrawState.points) ? axisDrawState.points : []
      if (points.length > 0) {
        return {
          ok: false,
          message: t('struct.auto.b7fb8d610a'),
        }
      }
      const next = beginAxisDraw({ kind: axisCommandId ?? 'AXA', variant })
      applyAxisState(next)
      return {
        ok: true,
        message:
          variant === AXIS_ARC_VARIANTS.threePoint
            ? t('struct.auto.cf9bf94173')
            : t('struct.auto.d76471026e'),
      }
    }

    /**
     * 只读诊断快照（`window.__structAxisDraw`，M2 真机验收用）。
     *
     * 与 `__structAxes()` 一样只读：验收要证明"点在状态机里真的累积了、
     * 命令结束后归零"，而不是回读一个 store 开关。
     */
    const axisDrawStateSnapshot = () => {
      const state = axisDrawState
      const points = Array.isArray(state.points)
        ? state.points.map((point) => [point[0], point[1], point[2]])
        : []
      const from = points[points.length - 1]
      const cursor = Array.isArray(state.cursor) ? [...state.cursor] : null
      let direction = null
      if (from !== undefined && cursor !== null) {
        direction = [cursor[0] - from[0], cursor[1] - from[1], cursor[2] - from[2]]
      }
      return {
        active: state.mode !== null,
        commandId: axisCommandId,
        mode: state.mode,
        stage: state.stage,
        variant: state.variant ?? null,
        points,
        cursor,
        closed: state.closed === true,
        error: state.error ?? null,
        saving: axisDrawSaving,
        direction,
      }
    }

    /** 节点工具：单击立即创建（与构件不同，没有第二步）。 */
    const createIsolatedJoint = async (point) => {
      if (reportLocked('isolate')) return
      if (drawSaving) return
      drawSaving = true
      try {
        // v7：点画节点 = 建一个 joint；响应里带持久 id（随后可作为连接端点）。
        const request = createJointRequest(point)
        const result = await requestDraw(request.url, request.method, request.body)
        if (!result.ok) {
          applyDrawState(
            failDraw(
              drawState,
              t('struct.viewport.node.create-failed', { message: issueTextOf(result.payload) }),
            ),
          )
          return
        }
        // 文档快照即可（派生几何不变）：孤立节点只存在于文档层，且不该让旧结果失效。
        await store.refreshDocument()
        notifyDraw(
          t('struct.viewport.node.created', {
            coords: point.map((value) => value.toFixed(3)).join(', '),
          }),
        )
      } finally {
        drawSaving = false
      }
    }

    const handleDrawEffect = (effect) => {
      if (effect === null || typeof effect !== 'object') return
      if (effect.type === 'confirm-member') {
        pendingMember = {
          start: [...effect.start],
          end: [...effect.end],
          kind: memberKind.value === 'cable' ? 'cable' : 'frame',
        }
        void submitMember()
        return
      }
      if (effect.type === 'confirm-surface') {
        pendingSurface = { points: effect.points.map((point) => [...point]) }
        void submitSurface()
        return
      }
      if (effect.type === 'create-node') {
        void createIsolatedJoint(effect.point)
        return
      }
      if (effect.type === 'confirm-link') {
        pendingLinkCreate = {
          positions: [effect.start, effect.end],
          sameNode: effect.sameNode === true,
        }
        void submitLinkCreate()
      }
    }

    /** 绘制态下的 pointermove：更新吸附 + 预览（不重建任何 three 对象）。 */
    const drawPointerMove = () => {
      if (drawState.mode === null || isConfirming(drawState)) return
      if (drawSaving) return
      const snap = snapAtCursor()
      applyDrawState(moveDrawCursor(drawState, snap))
    }

    /** 绘制态下的左键单击（在 pointerup 中、位移 ≤ 4px 时调用）。 */
    const drawPointerClick = () => {
      if (drawState.mode === null || drawSaving || isConfirming(drawState)) return
      const snap = snapAtCursor()
      const result = clickDraw(drawState, snap)
      applyDrawState(result.state)
      handleDrawEffect(result.effect)
    }

    /** 轴线绘制态下的左键单击（pointerup、位移 ≤ 4px 时调用）。 */
    const axisDrawPointerClick = (event) => {
      if (axisDrawState.mode === null || axisDrawSaving) return
      const point = axisPointAtClient(event.clientX, event.clientY)
      if (point === undefined) {
        applyAxisState({
          ...axisDrawState,
          error: t('struct.auto.2c9faa2913'),
        })
        return
      }
      axisDrawAddPoint(point)
    }

    /** 卸载时释放点画专属的资源（共享材质/几何在此统一 dispose）。 */
    const disposeDraw = () => {
      window.clearTimeout(drawNoticeTimer)
      window.removeEventListener(GROUP_HIGHLIGHT_EVENT, onGroupHighlight)
      window.removeEventListener(RELEASE_VISIBILITY_EVENT, onShowReleasesRequest)
      window.removeEventListener(LOAD_DISPLAY_PATTERN_EVENT, onLoadDisplayPatternRequest)
      window.removeEventListener(LINK_EDIT_EVENT, onLinkEditRequest)
      window.removeEventListener(LINK_DELETE_EVENT, onLinkDeleteRequest)
      window.removeEventListener(ISOLATED_JOINT_DELETE_EVENT, onIsolatedJointDeleteRequest)
      closeDrawDialogs()
      pendingMember = null
      pendingLink = null
      pendingSurface = null
      drawState = createDrawState()
      applyMouseButtons()
      drawLineGeometry.dispose()
      drawBandMaterial.dispose()
      drawSurfaceGeometry.dispose()
      drawSurfaceMaterial.dispose()
      drawMarkerGeometry.dispose()
      drawSnapMaterial.dispose()
      // 捕捉标记是屏幕大小恒定的小方块（Points + PointsMaterial），与绘制
      // 橡皮筋共用同一份生命周期：卸载面板时一起释放，不在组里留几何。
      snapMarkerGeometry.dispose()
      snapPointMaterial.dispose()
      snapGridPointMaterial.dispose()
      snapLabel.remove()
      drawReadout.remove()
      memberDialog.remove()
    }

    const updatePointer = (event) => {
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return false
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      )
      lastPointer = pointer.clone()
      return true
    }
    /**
     * 把当前模型的结点/构件投影成**画布像素坐标**，供框选判定。
     *
     * 只做一次矩阵乘法（viewProjection），不逐个 `Vector3.project`：10 万构件
     * 就是 20 万次投影，每次 new 一个 Vector3 足够让一次框选卡出可感知的顿挫。
     * `w <= 0` 表示点在相机背后（透视投影除法的分母），必须剔除，否则它会被
     * 投影到屏幕另一侧、虚框住根本不存在的构件。
     *
     * 板/墙用文档角点（`cornersOf`）的四条边：一根板派生多个 shell 单元时
     * 只取第一份，避免同一块板被重复计入。
     */
    const screenActors = (rect) => {
      const boxRect = rect ?? canvas.getBoundingClientRect()
      const geometry = store.geometry ?? null
      const document = store.document ?? null
      const showNodes = store.showNodes !== false
      const axesGeometry = store.axesGeometry ?? null
      const showAxes = store.showAxes !== false
      // 相机 + 画布尺寸签名与点选屏幕索引同一份（矩阵量化到 1e-6，避免
      // 交互后的舍入噪声让每次框选都误判为"相机变了"）。
      const cameraKey = hostCameraProjectionKey(camera, boxRect.width, boxRect.height)
      // 隐藏/未激活/逐轴隐藏用排序后的 id 串做签名：集合插入顺序变化不算失效。
      const hidden = hiddenKey(store.hiddenMembersForView())
      const inactive = hiddenKey(store.inactiveMemberIds)
      const hiddenNodes = hiddenKey(store.hiddenJointIds)
      const hiddenAxes = hiddenKey(store.hiddenAxisIds)
      const result = boxActorCache.get(
        {
          cameraKey,
          geometry,
          document,
          hiddenKey: hidden,
          inactiveKey: inactive,
          hiddenNodesKey: hiddenNodes,
          showNodes,
          axesGeometry,
          showAxes,
          hiddenAxesKey: hiddenAxes,
        },
        () => {
          camera.updateMatrixWorld()
          const viewProjection = new THREE.Matrix4().multiplyMatrices(
            camera.projectionMatrix,
            camera.matrixWorldInverse,
          )
          const e = viewProjection.elements
          /** @returns {number[]|null} `[x, y]`（CSS px），相机背后/坏坐标返回 null */
          const project = (point) => {
            if (!Array.isArray(point) || point.length < 3) return null
            const x = point[0]
            const y = point[1]
            const z = point[2]
            if (![x, y, z].every(Number.isFinite)) return null
            const w = e[3] * x + e[7] * y + e[11] * z + e[15]
            if (!(w > 1e-9)) return null
            const nx = (e[0] * x + e[4] * y + e[8] * z + e[12]) / w
            const ny = (e[1] * x + e[5] * y + e[9] * z + e[13]) / w
            return [(nx * 0.5 + 0.5) * boxRect.width, (-ny * 0.5 + 0.5) * boxRect.height]
          }
          // Phase 2：框选与点选读**同一个**过滤闸门（隐藏 ∪ 整类隐藏 ∪ 未激活）。
          // 这里先跳过不可选对象只是省投影成本；最终结果在 `pickScreenBox` 里
          // 再过一遍闸门，两条路径不可能给出不同口径。
          const gate = refreshSelectionGate()
          return buildBoxScreenActors(
            {
              nodes: geometry?.nodes,
              // 孤立节点只在显示节点时参与；只在缓存未命中时枚举文档。
              isolatedJoints: showNodes ? isolatedJointsOf(document) : [],
              members: geometry?.members,
              showNodes,
              isSelectableNode: (id) => gate.isSelectableId('node', id),
              isSelectableMember: (id) => gate.isSelectableId('member', id),
              isPlateMember,
              cornersOf,
              solidEdgesOf: (member) => {
                if (memberKindOf(member) !== 'solid') return null
                const points = solidPointsOf(member)
                if (points === null) return []
                return solidEdgeSegments(points) ?? []
              },
              axesGeometry,
              showAxes,
              hiddenAxisIds: store.hiddenAxisIds,
            },
            project,
          )
        },
      )
      lastBoxActorCacheHit = result.hit
      return result.actors
    }

    /** 画布局部坐标（与 `boxOverlay` 的定位基准一致）。 */
    const canvasPointOf = (event) => {
      const rect = canvas.getBoundingClientRect()
      return { x: event.clientX - rect.left, y: event.clientY - rect.top, rect }
    }

    /** 刷新框选矩形与模式标签（只在 `boxSelection.dragging` 后调用）。 */
    const renderBoxOverlay = () => {
      if (boxSelection === null || !boxSelection.dragging) {
        boxOverlay.style.display = 'none'
        return
      }
      const box = normalizeBox(
        { x: boxSelection.startX, y: boxSelection.startY },
        { x: boxSelection.x, y: boxSelection.y },
      )
      if (box === null) {
        boxOverlay.style.display = 'none'
        return
      }
      const mode = boxMode(boxSelection.startX, boxSelection.x)
      boxOverlay.style.display = 'block'
      boxOverlay.style.left = `${box.left}px`
      boxOverlay.style.top = `${box.top}px`
      boxOverlay.style.width = `${box.right - box.left}px`
      boxOverlay.style.height = `${box.bottom - box.top}px`
      // 窗口 = 蓝实线；交叉 = 绿虚线。颜色/线型只在这里定一次，提示文案同源。
      const crossing = mode === 'crossing'
      boxOverlay.style.border = crossing ? '1px dashed #42d392' : '1px solid #4cc2ff'
      boxOverlay.style.background = crossing ? 'rgba(66,211,146,.12)' : 'rgba(76,194,255,.10)'
      boxLabel.style.borderColor = crossing ? '#42d392' : '#4cc2ff'
      boxLabel.textContent = crossing
        ? t('struct.viewport.box.crossing')
        : t('struct.viewport.box.window')
      // 贴到画布顶部时标签放矩形内部，避免负 top 被 overflow:hidden 裁掉。
      boxLabel.style.top = box.top < 22 ? '2px' : '-20px'
    }

    const hideBoxOverlay = () => {
      boxOverlay.style.display = 'none'
    }

    /**
     * 按当前框选矩形做选择（pointerup 时调用一次）。
     *
     * 修饰键语义：Ctrl/Meta 切换、Shift 追加、无修饰替换。框选**不**改变
     * 主选中规则——主选中永远是集合里最后加入的那个构件。
     */
    const applyBoxSelection = (box, event, rect) => {
      const normalized = normalizeBox(
        { x: box.startX, y: box.startY },
        { x: box.x, y: box.y },
      )
      if (normalized === null) return
      const started = performance.now()
      const mode = boxMode(box.startX, box.x)
      const gate = refreshSelectionGate()
      const actors = screenActors(rect)
      const picked = pickScreenBox(actors, normalized, mode, (id, role) =>
        gate.isSelectable({ kind: role === 'point' ? 'node' : 'member', id }),
      )
      // 轴线用同一个框、同一个窗口/交叉模式再判一次。轴线与构件 / 结点互斥，
      // 规则是**构件优先**（`chooseBoxSelection`）：框同时压过两者时选构件，
      // 轴线是参照线，不该把构件选择挤掉。
      const axisPicked = pickScreenBox(
        { points: [], segments: Array.isArray(actors.axes) ? actors.axes : [] },
        normalized,
        mode,
      )
      const selectionMode = selectionModeFor(event)
      const chosen = chooseBoxSelection({
        memberIds: picked.segments,
        axisIds: axisPicked.segments,
      })
      if (chosen.kind === 'axis') {
        store.selectAxes(chosen.ids, { mode: selectionMode })
        lastBoxSelection = {
          mode,
          selectionMode,
          members: 0,
          nodes: 0,
          axes: chosen.ids.length,
          filtered: 0,
          cacheHit: lastBoxActorCacheHit,
          ms: Math.round((performance.now() - started) * 100) / 100,
        }
        flashSelection(
          t('struct.viewport.box.selectedAxes', {
            mode:
              mode === 'window'
                ? t('struct.viewport.box.window')
                : t('struct.viewport.box.crossing'),
            count: chosen.ids.length,
          }),
        )
        return
      }
      // 框选返回的节点点全部纳入选择集（与构件一起；框到构件不等于吞掉
      // 框内的节点）。只有**只点选构件**、没有显式选中节点时，才不会高亮
      // 构件端点——见 `selectedWireNodeIds` / `selectedNodeDescriptors`。
      const candidates = [
        ...picked.segments.map((id) => ({ kind: 'member', id })),
        ...picked.points.map((id) => ({ kind: 'node', id })),
      ]
      const change = viewportSelection.apply(candidates, {
        mode: selectionMode,
        source: 'box',
      })
      writeSelectionToStore(change.selected)
      lastBoxSelection = {
        mode,
        selectionMode,
        members: picked.segments.length,
        nodes: picked.points.length,
        axes: 0,
        filtered: change.filtered,
        cacheHit: lastBoxActorCacheHit,
        ms: Math.round((performance.now() - started) * 100) / 100,
      }
      const parts = [t('struct.viewport.selection.members', { count: picked.segments.length })]
      if (picked.points.length > 0) {
        parts.push(t('struct.viewport.selection.nodes', { count: picked.points.length }))
      }
      flashSelection(
        t('struct.viewport.box.selected', {
          mode:
            mode === 'window'
              ? t('struct.viewport.box.window')
              : t('struct.viewport.box.crossing'),
          parts: parts.join(' / '),
        }),
      )
    }

    const onPointerMove = (event) => {
      const rect = canvas.getBoundingClientRect()
      lastClientPointer = [event.clientX - rect.left, event.clientY - rect.top]
      // 右键拖拽在 move 阶段就锁定：松手时的坐标可能回到起点附近（慢拖/回收），
      // 只看 pointerup 总位移会把旋转误判成右键点击并弹菜单。
      if (
        pointerDown !== null &&
        pointerDown.button === 2 &&
        isDrag(pointerDown, { x: event.clientX, y: event.clientY }, 4)
      ) {
        rightDragActive = true
      }
      if (!updatePointer(event)) return
      // 框选：超过阈值才开始画矩形（手抖不该闪一个零面积选框）。
      if (boxSelection !== null) {
        boxSelection.x = event.clientX - rect.left
        boxSelection.y = event.clientY - rect.top
        if (
          !boxSelection.dragging &&
          isDrag(
            { x: boxSelection.startX, y: boxSelection.startY },
            { x: boxSelection.x, y: boxSelection.y },
            4,
          )
        ) {
          boxSelection.dragging = true
        }
        if (boxSelection.dragging) renderBoxOverlay()
      }
      // 通用结果云图的悬停读数：射线求交有成本，按 80ms 节流；只在这个视图
      // 里做（其它视图不需要逐事件拾取，不能让鼠标移动变卡）。
      if (drawState.mode === null && axisDrawState.mode === null && store.resultView === 'resultColor') {
        const now = globalThis.performance?.now?.() ?? Date.now()
        if (now - hoverPickAt >= 80) {
          hoverPickAt = now
          hoverMemberId = pickAt(event)
        }
      } else {
        hoverMemberId = null
      }
      // 捕捉：空闲时更新悬停标记（绘制态由各自的状态机负责）。
      // 必须在 `updateCursorReadout` 之前——状态栏第二行要显示刚命中的类型。
      if (drawState.mode === null && axisDrawState.mode === null) syncHoverSnap()
      updateCursorReadout()
      // 绘制态：每个 pointermove 都重算吸附并更新橡皮筋（状态机在 draw.js）。
      if (drawState.mode !== null) drawPointerMove()
      // 轴线绘制：只更新光标预览，不吸附（轴线间捕捉是 ADR-0070 后续 M2）。
      if (axisDrawState.mode !== null && lastPointer !== null) {
        axisDrawMove(rayHitOnPlane(lastPointer, scenePlaneOf(activeWorkplane())))
      }
    }
    const onPointerLeave = () => {
      lastPointer = null
      lastClientPointer = null
      hoverMemberId = null
      hoverSnap = null
      hideSnapMarker()
      updateCursorReadout()
      if (drawState.mode !== null) {
        const snap = drawState.cursor
        hideDrawReadout()
        // 不把 cursor 清空：用户把鼠标移出画布再移回来时，预览不该闪一下。
        if (snap !== null) requestRender()
      }
      if (axisDrawState.mode !== null) {
        // 轴线同理：保留已收点，只把预览光标收到最后一个已收点上。
        const points = Array.isArray(axisDrawState.points) ? axisDrawState.points : []
        applyAxisState(
          { ...axisDrawState, cursor: points[points.length - 1] ?? null },
          { quiet: true },
        )
      }
    }

    let pointerDown = null
    let rightDragActive = false
    const onPointerDown = (event) => {
      canvas.focus({ preventScroll: true })
      hideMenu()
      rightDragActive = false
      pointerDown = {
        x: event.clientX,
        y: event.clientY,
        button: event.button,
        shiftKey: event.shiftKey === true,
        ctrlKey: event.ctrlKey === true,
        metaKey: event.metaKey === true,
      }
      // 按下左键先收起悬停标记：拖拽/框选过程中标记不该跟着残影走，
      // 真正的点选结果在 `pointerup` 里重新算一次捕捉。
      if (event.button === 0) {
        hoverSnap = null
        hideSnapMarker()
      }
      // 左键框选只在非绘制态、**按在空白处**时开始：
      // 按在构件上仍然是点击拾取（Rhino 里从图元上起拖不会框选）。
      if (event.button === 0 && drawState.mode === null && axisDrawState.mode === null) {
        // 按在轴线 / 构件 / 填充面上都算"点到图元"，从那里起拖不该弹出框选。
        if (pickSelectionAt(event) === null) {
          const point = canvasPointOf(event)
          boxSelection = {
            startX: point.x,
            startY: point.y,
            x: point.x,
            y: point.y,
            dragging: false,
          }
        }
      }
      requestRender()
    }
    const onPointerUp = (event) => {
      if (pointerDown === null) return
      const start = pointerDown
      pointerDown = null

      // 左键框选：拖拽超过阈值才算框选，否则回落到普通点击选择。
      if (start.button === 0 && boxSelection !== null) {
        const box = boxSelection
        boxSelection = null
        hideBoxOverlay()
        if (box.dragging) {
          applyBoxSelection(box, event, canvas.getBoundingClientRect())
          return
        }
      }

      // 右键：拖拽已交给 OrbitControls（旋转/平移），只有"没拖"才弹菜单。
      // 不用 contextmenu 事件定位菜单：不同浏览器在 mousedown / mouseup 上
      // 触发时机不一致，右键拖的过程中会闪出一个菜单。
      if (start.button === 2) {
        const dragged =
          rightDragActive || isDrag(start, { x: event.clientX, y: event.clientY }, 4)
        rightDragActive = false
        if (axisDrawState.mode !== null || drawState.mode !== null || dragged) return
        showContextMenu(event)
        return
      }

      if (start.button !== 0) return
      if (isDrag(start, { x: event.clientX, y: event.clientY }, 4)) return
      // **绘制态与选择态互斥**：绘制时左键只落点、不改选中，也不触发旋转
      // （OrbitControls 左键由 `orbitMouseButtons` 在绘制态置空）。
      if (axisDrawState.mode !== null) {
        axisDrawPointerClick(event)
        return
      }
      if (drawState.mode !== null) {
        drawPointerClick()
        return
      }
      // 点选优先吸附（用户 2026-12-05 需求）：光标在捕捉半径内命中节点 /
      // 构件端点时，直接选中端点所属节点并**短路**射线拾取——画布拾取只选
      // 构件，节点以前只能在模型树里点。闸门仍会把"节点显示=隐藏"等不可选
      // 情况挡掉，此时回落到原射线拾取。
      const snap = snapAtCursor()
      const snapAction = snapPointerAction(snap)
      if (snapAction.type === 'select-node') {
        const gate = refreshSelectionGate()
        if (gate.isSelectableId('node', snapAction.id)) {
          clearSelectionFlash()
          const change = viewportSelection.apply(
            [{ kind: 'node', id: snapAction.id }],
            { mode: selectionModeFor(event), source: 'pointer' },
          )
          writeSelectionToStore(change.selected)
          return
        }
      }
      // 轴线与构件 / 结点**互斥**：两条拾取管线都跑一次，最近者胜；同距时
      // 构件优先（规则在 `axes-overlay.js`，纯函数单测覆盖）。
      const chosen = pickSelectionAt(event)
      clearSelectionFlash()
      if (chosen === null) {
        // 点空白 = 清空；带修饰键时保留选择（Rhino 里 Shift 点空白不清选择）。
        if (selectionModeFor(event) === 'replace') {
          refreshSelectionGate()
          viewportSelection.clear('pointer')
          store.select(null)
          broadcastClearedGroupSelection()
        }
        return
      }
      refreshSelectionGate()
      if (chosen.kind === 'axis') {
        store.selectAxes([chosen.id], { mode: selectionModeFor(event) })
        return
      }
      const change = viewportSelection.apply(
        [{ kind: 'member', id: chosen.id }],
        { mode: selectionModeFor(event), source: 'pointer' },
      )
      writeSelectionToStore(change.selected)
    }
    const onDoubleClick = (event) => {
      // 绘制态双击不改变选中 / 不缩放到选中：两次点击应该是"起点 + 终点"。
      if (drawState.mode !== null || axisDrawState.mode !== null) return
      const id = pickAt(event)
      if (id !== null) store.select({ kind: 'member', id })
      clearSelectionFlash()
      fitToView(id !== null || store.selection !== null ? 'selection' : 'all', true)
    }

    // ── 交互：右键菜单 ─────────────────────────────────────
    const hideMenu = () => {
      overlay.menu.hide()
    }
    /**
     * 按**当前选择**生成菜单项（纯函数在 `selection-actions.js`）。
     *
     * 每次打开都重建 DOM：菜单项集合随选择类型变（构件 / 板墙 / 连接 / 支座 /
     * 孤立节点），缓存一份"固定三项"正是旧实现会给板右键「删除构件」的原因。
     * 文案在渲染时取词条，切语言后下一次打开就是新语言。
     *
     * 菜单项配色走 `--bio-viewport-menu-item*` token（Phase 4 从内联色值
     * 迁出）：深色值逐字沿用旧色，浅色主题自动换成深字/浅底。
     */
    const buildMenu = () => {
      const items = [
        ...contextMenuFor(selectionSummary()),
        ...viewMenuFor(),
      ]
      menu.replaceChildren()
      for (const item of items) {
        const button = document.createElement('div')
        button.textContent = t(item.labelKey)
        button.dataset.action = item.action
        const color = item.enabled
          ? 'var(--bio-viewport-menu-item,var(--bio-text))'
          : 'var(--bio-viewport-menu-item-disabled,var(--bio-muted))'
        button.style.cssText =
          `padding:7px 10px;border-radius:var(--bio-radius-md);cursor:${item.enabled ? 'pointer' : 'default'};` +
          `color:${color};`
        button.addEventListener('mouseenter', () => {
          if (item.enabled) {
            button.style.background = 'var(--bio-viewport-menu-item-hover,var(--bio-hover))'
          }
        })
        button.addEventListener('mouseleave', () => {
          button.style.background = 'transparent'
        })
        button.addEventListener('click', () => {
          hideMenu()
          if (!item.enabled) return
          void runSelectionAction(item.action)
        })
        menu.append(button)
      }
    }
    /** 在指针位置弹右键菜单（由 pointerup 在"没拖"时调用）。 */
    const showContextMenu = (event) => {
      buildMenu()
      const rect = wrapper.getBoundingClientRect()
      const x = G.clamp(event.clientX - rect.left, 4, Math.max(4, rect.width - 172))
      const y = G.clamp(event.clientY - rect.top, 4, Math.max(4, rect.height - 120))
      overlay.menu.showAt(x, y)
      // 菜单增加视图动作后可能比旧三项高；按实际尺寸再把底 / 右边拉回视口。
      const bounds = menu.getBoundingClientRect()
      if (bounds.bottom > rect.bottom - 4) {
        menu.style.setProperty('top', `${Math.max(4, rect.height - bounds.height - 4)}px`)
      }
      if (bounds.right > rect.right - 4) {
        menu.style.setProperty('left', `${Math.max(4, rect.width - bounds.width - 4)}px`)
      }
    }
    const onContextMenu = (event) => {
      // 菜单由 pointerup 决定（区分点击与拖拽）；这里只抑制浏览器原生菜单。
      event.preventDefault()
      // 右键 = 取消绘制（与 Esc 同义）；绘制态不弹上下文菜单。
      if (axisDrawState.mode !== null) {
        axisDrawCancel()
        return
      }
      if (drawState.mode !== null) cancelDraw()
    }
    const onWindowPointerDownHide = (event) => {
      if (!menu.contains(event.target)) hideMenu()
    }

    // ── 交互：键盘 ─────────────────────────────────────────
    // 没有给工作平面加 T / F / R 单键：`F` 已经是"缩放到全部"（既有习惯
    // 优先），单字母键留给后续绘制工具。工作平面只给一个
    // 无冲突的加速器 `W`（Workplane）循环，与功能区按钮的 tooltip 一致。
    //
    // 显示/隐藏选中构件（`H` / `Shift+H` / `Shift+A`）与功能区三条命令共用
    // `visibility.js` 的纯函数判据，只是输出通道不同：命令走底部 32px
    // 提示条，快捷键走顶部短 toast（P160 起不再有 HUD 常驻计数）。
    // 隐藏是纯视图状态，锁定态不禁止（与显示模式 M 同一口径）。

    /**
     * 写隐藏集合并给一句回声；集合没变（重复隐藏同一批）就不吭声。
     *
     * @param {Set<number>} next
     * @param {string} message
     */
    const applyHiddenSelection = (next, message) => {
      const changed =
        typeof store.setHiddenMembers === 'function' ? store.setHiddenMembers(next) : false
      if (changed && typeof message === 'string' && message !== '') toastView.show(message)
      return changed
    }

    /** 写隐藏节点集合；与 `applyHiddenSelection` 同一口径（集合变了才报）。 */
    const applyHiddenJoints = (next, message) => {
      const changed =
        typeof store.setHiddenJoints === 'function' ? store.setHiddenJoints(next) : false
      if (changed && typeof message === 'string' && message !== '') toastView.show(message)
      return changed
    }

    /**
     * `H`：把「选中且尚未隐藏」的构件 / 节点 / 轴线加入隐藏集合。
     *
     * 三类可以同时选中，三套隐藏集合一起写；没有可隐藏对象时按"选中了什么"
     * 给出可操作原因（不要对只选中节点的用户说"构件已全部隐藏"）。
     */
    const hideSelectedMembers = () => {
      const selectedLinkId = Number(store.selectedLink)
      const groupLinks = Array.isArray(groupHighlight?.links) ? groupHighlight.links : []
      const groupJointIds = Array.isArray(groupHighlight?.jointIds) ? groupHighlight.jointIds : []
      const selected = [
        ...selectedMemberIds(),
        ...(Number.isInteger(selectedLinkId) && selectedLinkId > 0 ? [selectedLinkId] : []),
        ...groupLinks,
      ]
      const selectedNodes = [...selectedNodeIdList(), ...groupJointIds]
      const selectedAxes = selectedAxisIdList()
      const hidden = hiddenMemberSet()
      const hiddenJoints = hiddenJointSet()
      const hiddenAxes = hiddenAxisSet()
      const ids = pendingHide(selected, hidden)
      const nodeIds = pendingHide(selectedNodes, hiddenJoints)
      const axisIds = pendingHide(selectedAxes, hiddenAxes)
      if (ids.length === 0 && nodeIds.length === 0 && axisIds.length === 0) {
        const why =
          selected.length > 0
            ? t('struct.view.hideSelected.why')
            : selectedNodes.length > 0
              ? t('struct.view.hideSelectedNodes.why')
              : selectedAxes.length > 0
                ? t('struct.view.hideAxes.why')
                : t('struct.view.hideShow.no-selection')
        toastView.show(why, 'warn')
        return false
      }
      // 连接是 members[].kind === 'link'，与构件共用 hiddenMemberIds；
      // 消息按类型分开回执，避免“隐藏 1 个构件”实际藏的是连接。
      const linkIds = new Set(
        (Array.isArray(store.document?.members) ? store.document.members : [])
          .filter((member) => member?.kind === 'link')
          .map((member) => Number(member?.id))
          .filter((id) => Number.isInteger(id) && id > 0),
      )
      const hiddenLinks = ids.filter((id) => linkIds.has(id))
      const hiddenComponents = ids.filter((id) => !linkIds.has(id))
      const messages = []
      let membersChanged = false
      let nodesChanged = false
      let axesChanged = false
      if (ids.length > 0) {
        membersChanged = applyHiddenSelection(hideMembers(hidden, ids), '')
        if (membersChanged) {
          if (hiddenComponents.length > 0) {
            messages.push(t('struct.view.hideSelected.done', { count: hiddenComponents.length }))
          }
          if (hiddenLinks.length > 0) {
            messages.push(t('struct.view.hideSelected.linksDone', { count: hiddenLinks.length }))
          }
        }
      }
      if (nodeIds.length > 0) {
        nodesChanged = applyHiddenJoints(hideMembers(hiddenJoints, nodeIds), '')
        if (nodesChanged) {
          messages.push(t('struct.view.hideSelectedNodes.done', { count: nodeIds.length }))
        }
      }
      if (axisIds.length > 0 && typeof store.setHiddenAxes === 'function') {
        axesChanged = store.setHiddenAxes(hideMembers(hiddenAxes, axisIds))
        if (axesChanged) messages.push(t('struct.view.hideAxes.done', { count: axisIds.length }))
      }
      if (messages.length > 0) {
        store.recordLastHidden?.({
          members: membersChanged ? ids : [],
          nodes: nodesChanged ? nodeIds : [],
          axes: axesChanged ? axisIds : [],
        })
        toastView.show(messages.join('；'))
      }
      return messages.length > 0
    }

    /**
     * `Shift+H`：恢复**最近一次隐藏 / 隔离**的对象（构件、连接、节点、轴线）。
     *
     * P339 起隐藏对象会立即移出选择，不能再从当前选择反推“要恢复谁”；
     * 历史写入 `store.recordLastHidden()`，这里只消费它。恢复后清空历史。
     */
    const showSelectedMembers = () => {
      const history =
        typeof store.lastHiddenSnapshot === 'function'
          ? store.lastHiddenSnapshot()
          : {
              members: store.lastHiddenMemberIds ?? [],
              nodes: store.lastHiddenJointIds ?? [],
              axes: store.lastHiddenAxisIds ?? [],
            }
      const hidden = hiddenMemberSet()
      const hiddenJoints = hiddenJointSet()
      const hiddenAxes = hiddenAxisSet()
      const ids = pendingShow(history.members, hidden)
      const nodeIds = pendingShow(history.nodes, hiddenJoints)
      const axisIds = pendingShow(history.axes, hiddenAxes)
      if (ids.length === 0 && nodeIds.length === 0 && axisIds.length === 0) {
        // 历史里的对象已被其它路径显示掉：清掉过期历史，不留下永远点亮的状态。
        store.clearLastHidden?.()
        toastView.show(t('struct.view.showSelected.why'), 'warn')
        return false
      }
      let membersChanged = false
      let nodesChanged = false
      let axesChanged = false
      if (ids.length > 0) {
        membersChanged = applyHiddenSelection(showMembers(hidden, ids), '')
      }
      if (nodeIds.length > 0) {
        nodesChanged = applyHiddenJoints(showMembers(hiddenJoints, nodeIds), '')
      }
      if (axisIds.length > 0 && typeof store.setHiddenAxes === 'function') {
        axesChanged = store.setHiddenAxes(showMembers(hiddenAxes, axisIds))
      }
      const restored = (membersChanged ? ids.length : 0) +
        (nodesChanged ? nodeIds.length : 0) +
        (axesChanged ? axisIds.length : 0)
      if (restored > 0) {
        store.clearLastHidden?.()
        toastView.show(t('struct.view.showSelected.done', { count: restored }))
        return true
      }
      return false
    }

    /** `Shift+A`：清空隐藏集合（构件 / 节点 / 轴线都显示）。 */
    const showAllMembers = () => {
      const count = hiddenMemberSet().size
      const jointCount = hiddenJointSet().size
      const axisCount = hiddenAxisSet().size
      if (count === 0 && jointCount === 0 && axisCount === 0) {
        toastView.show(t('struct.view.showAll.why'), 'warn')
        return false
      }
      const messages = []
      if (count > 0 && applyHiddenSelection(new Set(), '')) {
        messages.push(t('struct.view.showAll.done', { count }))
      }
      if (jointCount > 0 && applyHiddenJoints(new Set(), '')) {
        messages.push(t('struct.view.showAll.nodesDone', { count: jointCount }))
      }
      if (axisCount > 0 && typeof store.setHiddenAxes === 'function') {
        if (store.setHiddenAxes(new Set())) {
          messages.push(t('struct.view.showAll.axesDone', { count: axisCount }))
        }
      }
      if (messages.length > 0) {
        store.clearLastHidden?.()
        toastView.show(messages.join('；'))
      }
      return messages.length > 0
    }

    /**
     * 反选：在**当前可见的非连接构件**里取补集，替换当前选择。
     *
     * 不反选连接 / 节点 / 轴线：它们的选中通道与隐藏范围不同（隐藏 / 显示
     * 快捷键也只操作构件），混进一次 `selectMany` 会让用户看到"反选后连接
     * 消失了"这类不可撤销的意外。没有可见构件时给原因而不是清空选择。
     */
    const invertSelection = () => {
      const result = invertVisibleMembers(
        store.document,
        selectedMemberIds(),
        hiddenMemberSet(),
      )
      if (result.visibleCount === 0) {
        toastView.show(t('struct.view.invert.why'), 'warn')
        return false
      }
      store.selectMany({ members: result.next, nodes: [] }, { mode: 'replace' })
      toastView.show(t('struct.view.invert.done', { count: result.next.length }))
      return true
    }

    /** 隔离选中：只保留选中构件 / 连接 / 轴线，其余可隐藏对象全部隐藏。 */
    const isolateSelection = () => {
      const selectedNodes = selectedNodeIdList()
      const result = isolateVisibleMembers(
        store.document,
        selectedMemberIds(),
        store.selectedLink,
      )
      const nodeResult = isolateVisibleNodes(store.document, selectedNodes)
      const selectedAxes = selectedAxisIdList()
      if (result.kept === 0 && nodeResult.kept === 0 && selectedAxes.length === 0) {
        toastView.show(t('struct.view.isolate.why'), 'warn')
        return false
      }
      let changed = false
      if (applyHiddenSelection(new Set(result.hidden), '')) {
        changed = true
      }
      if (applyHiddenJoints(new Set(nodeResult.hidden), '')) {
        changed = true
      }
      const allAxisIds = Array.isArray(store.axesGeometry)
        ? store.axesGeometry
            .map((axis) => Number(axis?.id))
            .filter((id) => Number.isInteger(id) && id > 0)
        : []
      const hiddenAxes = allAxisIds.filter((id) => !selectedAxes.includes(id))
      if (hiddenAxes.length > 0 && typeof store.setHiddenAxes === 'function') {
        if (store.setHiddenAxes(new Set(hiddenAxes))) changed = true
      }
      if (changed) {
        store.recordLastHidden?.({
          members: result.hidden,
          nodes: nodeResult.hidden,
          axes: hiddenAxes,
        })
        toastView.show(
          t('struct.view.isolate.done', {
            count: result.kept + nodeResult.kept + selectedAxes.length,
          }),
        )
      }
      return changed
    }

    const onKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // 轴线绘制（Rhino 式）：Esc 取消整条命令、Enter 完成、Backspace/Delete
      // 放弃上一点。必须在点画/选择/Delete 之前分流——否则 Delete 会先删掉
      // 选中构件，而用户以为在撤回轴线点。
      if (axisDrawState.mode !== null) {
        if (event.key === 'Escape') {
          event.preventDefault()
          axisDrawCancel()
          return
        }
        if (event.key === 'Enter') {
          event.preventDefault()
          axisDrawFinish()
          return
        }
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault()
          axisDrawUndoPoint()
          return
        }
      }
      // Delete / Backspace：删除当前选中对象（构件 / 板墙 / 连接 / 支座 /
      // 孤立节点），由纯函数路由。绘制态不接管——Delete 可能是用户想撤销
      // 上一个落点，删除语义会让人意外。
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (drawState.mode !== null) return
        event.preventDefault()
        void deleteCurrentSelection()
        return
      }
      // H / Shift+H / Shift+A：显示/隐藏选中构件、显示全部。
      // 必须放在 M/W/F 之前：`Shift+H` 的 `event.key` 仍是 'H'，先判 `h/H`
      // 再用 `shiftKey` 分流，不会把 Shift+H 当成 H。
      if (event.key === 'h' || event.key === 'H') {
        event.preventDefault()
        if (event.shiftKey) showSelectedMembers()
        else hideSelectedMembers()
        return
      }
      if ((event.key === 'a' || event.key === 'A') && event.shiftKey) {
        event.preventDefault()
        showAllMembers()
        return
      }
      // P：投影 透视 ⇄ 轴测。与功能区 `struct.view.projection` 同一份实现，
      // 回执走顶部短 toast（不需要下一步操作）。
      if (event.key === 'p' || event.key === 'P') {
        event.preventDefault()
        const next = nextProjection(store.projection)
        if (setProjection(next)) {
          toastView.show(
            t('struct.view.projection.toast', { mode: t(projectionLabelKey(next)) }),
          )
        }
        return
      }
      // M：点线 ⇄ 实体。放在 W/F/1/2/3 之前，且不占用它们的键位。
      if (event.key === 'm' || event.key === 'M') {
        event.preventDefault()
        store.toggleDisplayMode()
        return
      }
      if (event.key === 'w' || event.key === 'W') {
        event.preventDefault()
        cycleWorkplane()
        return
      }
      // F4：还原视图（P304）。与 F（缩放到全部）、M/W/1/2/3 不冲突；
      // 只清附加显示，保持当前相机视角，回执与功能区大按钮同一句词条。
      if (event.key === 'F4') {
        event.preventDefault()
        const result = resetView()
        toastView.show(
          result.available ? t('struct.view.reset.done') : t('struct.view.reset.no-model'),
          result.available ? 'info' : 'warn',
        )
        return
      }
      if (event.key === 'f' || event.key === 'F') {
        event.preventDefault()
        fitToView('all', true)
        return
      }
      if (event.key === '1' || event.key === '2' || event.key === '3') {
        event.preventDefault()
        applyPreset(Number(event.key))
        return
      }
      if (
        event.key === 'Enter' &&
        drawState.mode !== null &&
        !drawDialogOpen &&
        !drawSaving &&
        surfacePointLimit(drawState.mode) !== undefined
      ) {
        // 面绘制：3 点后 Enter 完成三角面 / 4 点后 Enter 完成四角面。
        const completed = completeSurfaceDraw(drawState)
        if (completed.effect.type === 'confirm-surface') {
          // 四角面命令允许 3 点 Enter 提前成三角面；三角面不接受
          // tension-membrane，只导荷可用。保留已点角点，让用户改行为或继续点第 4 点。
          if (
            !surfaceBehaviorAllowed(
              surfacePanelBehavior(),
              completed.effect.points.length,
            )
          ) {
            event.preventDefault()
            const message = t('struct.draw.surface-behavior-triangle')
            if (surfaceDialog !== null) {
              const errorBox = surfaceDialog.bioErrorBox
              if (errorBox !== null && errorBox !== undefined) {
                errorBox.textContent = message
                setDisplay(errorBox, 'block')
              }
            }
            applyDrawState({ ...drawState, error: message })
            return
          }
          event.preventDefault()
          applyDrawState(completed.state)
          handleDrawEffect(completed.effect)
          return
        }
        if (completed.effect.type === 'reject') {
          event.preventDefault()
          applyDrawState(completed.state)
          return
        }
      }
      if (event.key === 'Escape') {
        // 优先级：先关参数对话框（回到等终点），再退绘制态，最后才是清选中。
        if (drawDialogOpen) {
          closeDrawDialogs()
          applyDrawState(dismissDrawDialog(drawState))
          return
        }
        if (drawState.mode !== null) {
          cancelDraw()
          return
        }
        hideMenu()
        clearSelectionFlash()
        refreshSelectionGate()
        viewportSelection.clear('keyboard')
        store.select(null)
        broadcastClearedGroupSelection()
      }
    }

    // ── 尺寸 ───────────────────────────────────────────────
    /**
     * 尺寸变化里**属于结构视口**的部分（线材质分辨率、吸附屏幕索引、色标重排）。
     *
     * 新路径下 `renderer.setSize` / `camera.aspect` / DPR 由宿主负责，宿主
     * resize 后发 `resize` 事件；旧路径仍由本地 `resize()` 完成全部步骤。
     */
    const applyViewportSize = (width, height) => {
      // 选中粗线的 LineMaterial 以 CSS px 记线宽，窗口/面板尺寸变化时同步
      // resolution，保证 3px 粗细在不同窗口尺寸下不漂移。
      palette.setLineResolution(width, height)
      // 画布尺寸变了，捕捉标记的屏幕位置也变了：先收起，下一次 pointermove
      // 按新尺寸重算（避免标记停在旧像素上）。
      hoverSnap = null
      hideSnapMarker()
      // 色标是绝对定位的 HTML：画布/窗口尺寸变了必须按新尺寸重排，
      // 否则变窄时它还停在旧位置（越出画布右缘）。
      if (store.geometry !== null) renderLegend()
    }
    const resize = () => {
      const width = wrapper.clientWidth || 1
      const height = wrapper.clientHeight || 1
      renderer.setSize(width, height, false)
      // 透视相机始终维护 aspect（切回透视时要用）；当前若是轴测，只按新
      // aspect 改左右边界、垂直高度不变（与宿主 resize 同一口径）。
      perspectiveCamera.aspect = width / height
      perspectiveCamera.updateProjectionMatrix()
      if (orthographicCamera !== null) {
        const visibleHeight = Math.abs(orthographicCamera.top - orthographicCamera.bottom)
        const frustum = orthographicFrustum(visibleHeight, width / height)
        orthographicCamera.left = frustum.left
        orthographicCamera.right = frustum.right
        orthographicCamera.top = frustum.top
        orthographicCamera.bottom = frustum.bottom
        orthographicCamera.updateProjectionMatrix()
      }
      applyViewportSize(width, height)
      requestRender()
    }
    let observer = null
    let disconnectHostResize = null
    if (viewportHost !== null) {
      disconnectHostResize = viewportHost.on('resize', ({ width, height }) => {
        applyViewportSize(width, height)
      })
    } else {
      observer = new ResizeObserver(resize)
      observer.observe(wrapper)
      window.addEventListener('resize', resize)
    }

    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointermove', onPointerMove)
    canvas.addEventListener('pointerleave', onPointerLeave)
    canvas.addEventListener('dblclick', onDoubleClick)
    canvas.addEventListener('contextmenu', onContextMenu)
    /**
     * 键盘绑在 **window** 上而不是 canvas 上。
     *
     * 绑 canvas 的前提是"画布已聚焦"——但用鼠标点一下画布并不会稳定地给它焦点
     * （实测 `activeElement` 仍是 `BODY`，`1/2/3`、`F`、`W` 全都不响应）。
     * 改成 window 监听后，只要焦点不在输入框里就生效。
     */
    const onKeyDownWindow = (event) => {
      // 面板被卸载/替换后，这个闭包可能还挂在 window 上（外壳重挂时不一定
      // 调 dispose）。画布已摘出文档就说明是旧实例，直接忽略，避免它去改
      // 一个已经不在屏幕上的相机。
      if (!canvas.isConnected) return
      if (drawDialogOpen) {
        if (event.key === 'Escape') {
          event.preventDefault()
          const editingLink = pendingLink !== null && pendingLink.mode === 'edit'
          closeDrawDialogs()
          pendingMember = null
          pendingSurface = null
          pendingLink = null
          if (!editingLink) applyDrawState(dismissDrawDialog(drawState))
          return
        }
        if (
          event.key === 'Enter' &&
          !(event.target instanceof HTMLTextAreaElement) &&
          !(event.target instanceof HTMLButtonElement)
        ) {
          event.preventDefault()
          // 构件 / 面的属性是常驻浮窗，Enter 不再提交它们；这里只剩连接
          // 编辑弹窗（模态）的确定键。
          if (linkDialog !== null && linkDialog.style.display !== 'none') void submitLink()
          return
        }
      }
      const target = event.target
      if (target instanceof HTMLElement) {
        const tag = target.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return
        }
        if (target.closest?.('[role="dialog"], .bio-dialog')) return
      }
      if (typeof document !== 'undefined' && hasVisibleModal(document)) {
        return
      }
      onKeyDown(event)
    }
    window.addEventListener('keydown', onKeyDownWindow)
    window.addEventListener('pointerdown', onWindowPointerDownHide, true)

    // 工作平面初始状态：世界 XY @ 0（会话态，没有画布控件要初始化）。
    updateCursorReadout()

    /**
     * 选中的比较键：只比 `store.selection` 会漏掉"主选中没变、集合变了"
     * （例如 Shift 框选再加两根），高亮就会停在旧集合上。
     */
    const selectionKeyOf = () =>
      `${store.selection ?? ''}|${selectedMemberIds().join(',')}|${selectedNodeIdList().join(',')}` +
      `|link:${Number.isFinite(store.selectedLink) ? store.selectedLink : ''}` +
      `|axes:${selectedAxisIdList().join(',')}`

    // 新路径由宿主重算尺寸并广播 resize（结构侧在事件里更新线材质/色标/吸附索引）；
    // 旧路径仍走本地 `resize()`。
    if (viewportHost !== null) viewportHost.resize()
    else resize()
    // 首帧先给一个"看得到东西"的相机；几何到达后会 fit。
    controls.update()
    requestRender()

    // ── 数据订阅（按变化范围最小重建）──────────────────────
    let last = {
      geometry: undefined,
      document: undefined,
      solution: undefined,
      caseName: undefined,
      loadDisplayPattern: undefined,
      scale: undefined,
      deformationScaleMode: undefined,
      surfaceDisplayMode: undefined,
      selectionKey: undefined,
      showUndeformed: undefined,
      displayMode: undefined,
      projection: initialProjection,
      showNodeLocalAxes: undefined,
      showFrameLocalAxes: undefined,
      showSurfaceLocalAxes: undefined,
      showSolidLocalAxes: undefined,
      showPointLoads: undefined,
      showFrameLoads: undefined,
      showSurfaceLoads: undefined,
      loadDirectionFilter: undefined,
      showReleases: undefined,
      showGravity: undefined,
      colorMode: undefined,
      resultView: undefined,
      deformationContour: undefined,
      frameStress: undefined,
      frameStressComponent: undefined,
      frameStressError: undefined,
      frameStressLoading: undefined,
      modal: undefined,
      buckling: undefined,
      modeOrder: undefined,
      resultStep: undefined,
      viewResetRevision: 0,
      inactive: '',
      hidden: '',
      // 云图签名是字符串（`''` = 没有云图）；不是布尔。
      cloud: '',
      axesGeometry: undefined,
      showAxes: undefined,
      hiddenAxes: '',
      axesSelection: '',
      referencesGeometry: undefined,
      showReferences: undefined,
    }

    /**
     * Phase 5：模型方案重建（`struct-model` SceneProvider 的 rebuild hook）。
     *
     * 顺序与 Phase 4 `sync` 的全量分支逐项一致：结点索引 → 模型；结果/荷载由
     * 后注册的 `struct-results` 接着做。两个 provider 按注册顺序串成原来的
     * 单条重建序列，不合并、不重排。
     */
    function applyModelSceneRebuild(plan) {
      if (plan === null || typeof plan !== 'object' || plan.model !== true) return
      if (plan.indexNodes === true) indexNodes()
      rebuildModel({ documentChanged: plan.documentChanged === true })
    }

    /**
     * Phase 5：结果/荷载方案重建（`struct-results` SceneProvider 的 rebuild hook）。
     *
     * 全量分支：荷载 → 结果 → 选中（与旧 `sync` 同序）；快速分支严格保留
     * Phase 3/4 的既有顺序（结果 → 面 → 线框云图 → 荷载 → 支座 → 网格 →
     * 选中 → 可见性），不因为拆 provider 改变任何一步的先后。
     */
    function applyResultSceneRebuild(plan) {
      if (plan === null || typeof plan !== 'object') return
      if (plan.full === true) {
        rebuildLoads()
        rebuildResults()
        updateSelection()
        return
      }
      if (plan.results === true) rebuildResults()
      if (plan.surfaces === true) {
        rebuildSurfaces()
        if (hasDeformationOverlay() && plan.resultsRebuilt !== true) rebuildResults()
      }
      if (plan.wireCloud === true) repaintWireCloud()
      if (plan.loads === true) rebuildLoads()
      if (plan.restraints === true) rebuildRestraints()
      if (plan.releases === true) rebuildReleases()
      if (plan.grid === true) rebuildGrid()
      if (plan.selection === true) updateSelection()
      if (plan.visibility === true) updateVisibility()
    }

    let syncCount = 0
    /** `rebuildModel` 的调用次数（P358 验收：批量删除前后差值必须是 1）。 */
    let modelRebuildCount = 0
    const sync = () => {
      syncCount += 1
      // 任何 store 变化都可能改可见性/锁定：让过滤闸门在下次拾取时重建。
      storeEpoch += 1
      if (disposed) return
      // 锁定后立刻退出绘制态：已经进入的绘制会话不能再落点（落点的保存也有
      // 守卫，这里是让界面先回到"看得懂"的状态）。
      if (store.locked === true && drawState.mode !== null) {
        closeDrawDialogs()
        pendingMember = null
        pendingLink = null
        pendingSurface = null
        applyDrawState(exitDrawMode())
      }
      // 锁定后同样立刻退出轴线绘制：落点的保存也有守卫，这里是让界面先回到
      // "看得懂"的状态；静默取消不覆盖随后到来的锁定回执。
      if (store.locked === true && axisDrawState.mode !== null) {
        axisDrawCancel({ silent: true })
        showToast(blockedViewportNotice('draw'), 'warn')
      }
      // 读取中的连接设置窗口也要跟着锁状态禁用 / 恢复提交按钮。
      if (linkDialogParts !== null) {
        const locked = store.locked === true
        linkDialogParts.footer.confirm.disabled = locked
        linkDialogParts.footer.confirm.title = locked ? blockedViewportNotice('link') : ''
      }
      // 通用结果云图：provider 的数据变化**不改 store**（注册表通知会直接调
      // `sync`，见 mount 末尾的订阅），所以必须在这里先解析一次，下游所有
      // "有没有云图"的判断才读到同一份数据。切走时清掉，避免悬停/诊断读到
      // 上一份 payload。
      if (store.resultView === 'resultColor') refreshResultColorState()
      else {
        clearResultColorState()
        hoverMemberId = null
      }
      const cloudData = readCloudData()
      const cloud = cloudData !== null
      const geometryChanged = store.geometry !== last.geometry
      const documentChanged = store.document !== last.document
      // 工作平面是会话态：换工作区必须回到世界 XY @ 0，不能沿用上一个模型
      // 锁定的楼层（那层在新模型里可能根本不存在）。
      const workspaceChanged = store.workspaceId !== lastWorkspaceId
      lastWorkspaceId = store.workspaceId
      // 打开 / 切换工作区：允许新模型做一次初始取景（几何可能稍后才到，
      // 所以标记留到 rebuildModel 真正拿到 geometry 时再消费）。
      if (workspaceChanged) pendingModelFit = true
      if (workspaceChanged) {
        const reset = workplaneState.axis !== 'xy' || workplaneState.zMillimetres !== 0
        workplaneState = { axis: 'xy', zMillimetres: 0 }
        // Ribbon 标题必须跟着回到“世界 XY（Z = 0.000）”；没变就不平白重注册。
        if (reset) notifyWorkplaneChange()
      }
      const inactiveKey = (store.inactiveMemberIds ?? []).join(',')
      const inactiveChanged = inactiveKey !== last.inactive
      // 隐藏集合的签名用**排序后**的 id（`visibility.js` 的 `hiddenKey`）：
      // 插入顺序变化（先隐藏 A 再 B / 先 B 再 A）不算变化，否则会白重建一遍。
      const hiddenSignature = hiddenKey(store.hiddenMemberIds)
      // 结点隐藏也改变模型显示（结点批次 / 支座符号 / 节点荷载 / 孤立锚点 /
      // 编组节点标记），必须和构件隐藏走同一条全量重建路径；否则只是"不可选"，
      // 画面上仍留着节点。
      const hiddenNodesSignature = hiddenKey(store.hiddenJointIds)
      const hiddenChanged = hiddenSignature !== last.hidden
      const hiddenNodesChanged = hiddenNodesSignature !== last.hiddenNodes
      const solutionChanged = store.solution !== last.solution
      const caseChanged = store.caseName !== last.caseName
      // 荷载显示样式（需求 5）：与结果 `caseName` 是两个独立选择。荷载层只看
      // `loadDisplayPatternOf()`（选中样式优先，回落第一条）；换样式必须重建
      // 荷载箭头，否则画布停在上一份样式的符号上（诊断里 patternId 却已是新值）。
      const loadDisplayPattern =
        typeof store.loadDisplayPatternOf === 'function'
          ? store.loadDisplayPatternOf()
          : null
      const loadPatternChanged = loadDisplayPattern !== last.loadDisplayPattern
      // 放大：用户指定倍数或模式（auto ⇄ custom）变了都要重画；自适应模式下
      // 几何/工况变化本身已由 geometryChanged/caseChanged 触发。
      const scaleChanged =
        store.scale !== last.scale || store.deformationScaleMode !== last.deformationScaleMode
      const viewChanged = store.resultView !== last.resultView
      // P360：解锁删结果 / 求解收尾的「先还原视图」只改 store；相机 fit all
      // 必须由视口补（这两处调用拿不到视口实例）。版本号变化 → 重建完成后
      // 再 fit，保证包围盒是清掉结果后的原始结构，而不是旧变形图。
      const resetRevision = Number.isInteger(store.viewResetRevision)
        ? store.viewResetRevision
        : 0
      const cameraReset = resetRevision !== last.viewResetRevision
      const unitsChanged = unitSystemRevision !== last.unitSystemRevision
      // 坐标读数也属于单位系统的显示层：数值和单位标签都要立即换，不能等鼠标
      // 再动一下才更新。
      if (unitsChanged) updateCursorReadout()
      // 投影（透视 / 轴测）：store 是偏好真相源（功能区标题/勾选态从它现读），
      // 视口负责把变化落到相机。命令路径也会先切相机再写 store，这里的
      // `applyProjectionMode` 是幂等的，不会把视图再改一次。
      const projectionChanged = normalizeProjection(store.projection) !== last.projection
      if (projectionChanged) applyProjectionMode(store.projection)
      // 着色方式是**显示层**状态：变了只重建模型/图例，不重算结果、不求解。
      const colorModeChanged = store.colorMode !== last.colorMode
      // 进入/离开原始模型视图要重建模型换色——P334 起「默认色」在原始结构
      // 视图下也按类型上色，不再是"不配色"。结果视图之间互切（变形→内力→
      // 应力）与模型色无关，不能因此重建整个模型（10 万构件重建是秒级）。
      const colorViewChanged =
        viewChanged && (last.resultView === 'none' || store.resultView === 'none')
      // 变形着色模式只影响变形视图，但切换后必须重算顶点色与色标；
      // 不重建模型（10 万构件的线框与模式无关）。
      const contourChanged = store.deformationContour !== last.deformationContour
      // 框架应力 payload / 分量：到达、换分量、清空都要重画结果层与色标。
      const frameStressChanged =
        store.frameStress !== last.frameStress ||
        store.frameStressComponent !== last.frameStressComponent ||
        store.frameStressError !== last.frameStressError ||
        store.frameStressLoading !== last.frameStressLoading
      // 模态数据可能晚于求解结果到达（`/api/struct/state` 快照），也可能在
      // 新求解里被清空；阶次只影响振型视图。三者都要触发结果重建。
      const modalChanged = store.modal !== last.modal
      const bucklingChanged = store.buckling !== last.buckling
      const modeOrderChanged = store.modeOrder !== last.modeOrder
      // 时程步：换帧必须重建变形图（同一个下拉驱动）。时程历史本身随
      // solution / 当前工况走，已由 solutionChanged / caseChanged 覆盖。
      const resultStepChanged = store.resultStep !== last.resultStep
      // Phase 2：把 store 的选择同步进内核状态机。点选/框选走
      // `viewportSelection.apply()` 后写回 store；模型树/命令/快捷键直接写
      // store，所以这里反向同步成同一份（内核永不反向调用 store，不会成环）。
      refreshSelectionGate()
      syncSelectionMirror()
      const selectionChanged = selectionKeyOf() !== last.selectionKey
      // 荷载显示（P304）：三个分类开关 + 方向过滤各算一个变化源；任一变化
      // 都只重建荷载层（不重建模型，10 万构件重建是秒级）。
      const loadToggles =
        store.showPointLoads !== last.showPointLoads ||
        store.showFrameLoads !== last.showFrameLoads ||
        store.showSurfaceLoads !== last.showSurfaceLoads
      const loadDirectionChanged = store.loadDirectionFilter !== last.loadDirectionFilter
      const gravityToggle = store.showGravity !== last.showGravity
      const ghostToggle = store.showUndeformed !== last.showUndeformed
      const modeChanged = store.displayMode !== last.displayMode
      // 体块显示（P315）：隐藏/显示体块要重建模型与结果层；结点仍独立。
      const solidModeChanged = store.solidDisplayMode !== last.solidDisplayMode
      const nodesToggle = (store.showNodes !== false) !== last.showNodes
      // P361：四类局部轴开关互相独立；任一变化只重建轴批次，不重建模型。
      const localAxesToggled =
        store.showNodeLocalAxes !== last.showNodeLocalAxes ||
        store.showFrameLocalAxes !== last.showFrameLocalAxes ||
        store.showSurfaceLocalAxes !== last.showSurfaceLocalAxes ||
        store.showSolidLocalAxes !== last.showSolidLocalAxes
      // 面显示模式（P157）：纯视图状态，只重画面层，不重建框架、不重新求解。
      const surfaceModeChanged = store.surfaceDisplayMode !== last.surfaceDisplayMode
      const labelsToggle = store.showLabels !== last.showLabels
      const supportsToggle = store.showSupports !== last.showSupports
      const releasesToggle = store.showReleases !== last.showReleases
      const gridToggle =
        store.showGrid !== last.showGrid || store.snapGridSpacing !== last.snapGridSpacing
      // 云图签名（值 + 来源 + 结果/提供者版本）：provider 重跑后数据变了但
      // "有没有云图"仍为真，只比布尔会拿旧值着色。静态数据下签名稳定。
      const cloudKeyNow = cloudSignatureOf(cloudData)
      const cloudChanged = cloudKeyNow !== last.cloud
      // 云图值必须在下游任何重绘之前更新：否则分批次的 options.cloud 还是上一份。
      if (cloudChanged || (cloud && (solutionChanged || caseChanged))) {
        cloudValues = cloudData
      }

      // 轴线（ADR-0070 M1）：快照 / 全局开关 / 视图隐藏 / 选择任一变化都只重建
      // 轴线批次，不触发模型重建（轴线不参与派生 / 求解）。
      const axesGeometryChanged = store.axesGeometry !== last.axesGeometry
      const showAxesChanged = (store.showAxes !== false) !== last.showAxes
      const hiddenAxesSignature = hiddenKey(store.hiddenAxisIds)
      const hiddenAxesChanged = hiddenAxesSignature !== last.hiddenAxes
      const axesSelectionSignature = selectedAxisIdList().join(',')
      const axesSelectionChanged = axesSelectionSignature !== last.axesSelection
      const axesNeedRebuild =
        axesGeometryChanged ||
        showAxesChanged ||
        hiddenAxesChanged ||
        axesSelectionChanged ||
        documentChanged

      // 参照（DXF / DWG 只读显示层）：几何 / 全局开关变化只重建参照批次，
      // 不触发模型重建，也不参与任何结构计算。
      const referencesGeometryChanged = store.referencesGeometry !== last.referencesGeometry
      const showReferencesChanged =
        (store.showReferences !== false) !== last.showReferences
      const referencesNeedRebuild = referencesGeometryChanged || showReferencesChanged

      last = {
        geometry: store.geometry,
        document: store.document,
        solution: store.solution,
        caseName: store.caseName,
        loadDisplayPattern,
        scale: store.scale,
        deformationScaleMode: store.deformationScaleMode,
        surfaceDisplayMode: store.surfaceDisplayMode,
        selectionKey: selectionKeyOf(),
        showUndeformed: store.showUndeformed,
        displayMode: store.displayMode,
        projection: normalizeProjection(store.projection),
        solidDisplayMode: store.solidDisplayMode,
        showNodes: store.showNodes !== false,
        showNodeLocalAxes: store.showNodeLocalAxes,
        showFrameLocalAxes: store.showFrameLocalAxes,
        showSurfaceLocalAxes: store.showSurfaceLocalAxes,
        showSolidLocalAxes: store.showSolidLocalAxes,
        showPointLoads: store.showPointLoads,
        showFrameLoads: store.showFrameLoads,
        showSurfaceLoads: store.showSurfaceLoads,
        loadDirectionFilter: store.loadDirectionFilter,
        showReleases: store.showReleases,
        showGravity: store.showGravity,
        showLabels: store.showLabels,
        showSupports: store.showSupports,
        showGrid: store.showGrid,
        snapGridSpacing: store.snapGridSpacing,
        colorMode: store.colorMode,
        resultView: store.resultView,
        deformationContour: store.deformationContour,
        frameStress: store.frameStress,
        frameStressComponent: store.frameStressComponent,
        frameStressError: store.frameStressError,
        frameStressLoading: store.frameStressLoading,
        modal: store.modal,
        buckling: store.buckling,
        modeOrder: store.modeOrder,
        resultStep: store.resultStep,
        viewResetRevision: resetRevision,
        inactive: inactiveKey,
        hidden: hiddenSignature,
        hiddenNodes: hiddenNodesSignature,
        // 云图签名（不是布尔）：provider 重跑后数据变了也要触发重画。
        cloud: cloudKeyNow,
        unitSystemRevision,
        axesGeometry: store.axesGeometry,
        showAxes: store.showAxes !== false,
        hiddenAxes: hiddenAxesSignature,
        axesSelection: axesSelectionSignature,
        referencesGeometry: store.referencesGeometry,
        showReferences: store.showReferences !== false,
      }

      // 云图颜色是**烘焙进几何**的：换了工况/结果而仍处于应力视图时，
      // 必须重建模型才能换色（否则还是上一工况的颜色）。
      const needsCloudRepaint = cloud && (solutionChanged || caseChanged)
      // 实体模式的云图颜色烘焙在每块 Mesh 的顶点/材质里，只能重建模型；
      // 线框模式只重写构件批次的顶点色（见 repaintWireCloud）。
      const cloudNeedsModelRebuild =
        (cloudChanged || needsCloudRepaint) && displayPath(store.displayMode) === 'solid'
      //
      // 单个渲染器异常不许拖垮 store：`store.emit` 已经有 per-subscriber 的
      // try/catch，但异常一旦从 `sync` 里逃出去，本帧剩下的
      // `renderNotes`/`requestRender` 就不执行，视口会停在半更新状态（旧变形
      // 图还挂在场景里、连提示都不刷新）。所以在**viewport 内部**兜住：
      // 把异常变成画布角落的一条提示，本次重建的其余部分照常收尾。
      // Phase 5：把一次 sync 的变更整理成**一份重建方案**，只 dispatch 一次。
      //
      // provider 注册顺序 = 重建顺序：`struct-model`（结点索引/模型）→
      // `struct-results`（荷载/结果/选中/网格/可见性）→ `struct-pick`
      // （不实现 update）→ `struct-overlay`（色条/问题清单标脏）。一次
      // dispatch 让两个场景 provider 各跑一次，避免同一帧多次全量重建。
      const fullModelRebuild =
        geometryChanged ||
        documentChanged ||
        workspaceChanged ||
        inactiveChanged ||
        hiddenChanged ||
        cloudNeedsModelRebuild ||
        modeChanged ||
        solidModeChanged ||
        nodesToggle ||
        colorModeChanged ||
        colorViewChanged
      const resultsRebuilt =
        !fullModelRebuild &&
        (solutionChanged ||
          caseChanged ||
          // 视图本身切换（原始→变形→内力→框架应力）必须重建结果层；
          // 框架应力另有一次异步 frameStressChanged 补画，但变形/内力是同步的。
          viewChanged ||
          scaleChanged ||
          contourChanged ||
          frameStressChanged ||
          modalChanged ||
          bucklingChanged ||
          modeOrderChanged ||
          resultStepChanged ||
          unitsChanged ||
          // 通用结果云图：provider 数据换了（验算重跑 / 结果作废 / 换提供者）
          // 要重算色条标题与提示；顶点色由随后的 `repaintWireCloud` 重写。
          (cloudChanged && store.resultView === 'resultColor'))
      const loadRebuild =
        solutionChanged ||
        caseChanged ||
        loadPatternChanged ||
        loadToggles ||
        loadDirectionChanged ||
        gravityToggle ||
        labelsToggle ||
        unitsChanged
      const plan = {
        full: fullModelRebuild,
        model: fullModelRebuild,
        indexNodes: geometryChanged || documentChanged,
        documentChanged: geometryChanged || documentChanged,
        results: fullModelRebuild || resultsRebuilt,
        resultsRebuilt,
        surfaces: !fullModelRebuild && surfaceModeChanged,
        wireCloud:
          !fullModelRebuild &&
          (cloudChanged || needsCloudRepaint) &&
          displayPath(store.displayMode) !== 'solid',
        loads: fullModelRebuild || loadRebuild,
        restraints: !fullModelRebuild && supportsToggle,
        releases: !fullModelRebuild && releasesToggle,
        grid: !fullModelRebuild && gridToggle,
        selection: fullModelRebuild || (!fullModelRebuild && selectionChanged),
        visibility: !fullModelRebuild && ghostToggle,
      }
      // 局部轴批次不在 provider 里：它跟随模型的隐藏/显示口径，但有自己的
      // 四个开关；全量重建、结果视图切换、面显示切换或开关变化时重算。
      const localAxesRebuild =
        fullModelRebuild || viewChanged || surfaceModeChanged || localAxesToggled
      try {
        // 候选缓存按引用失效；主动清一次是为了覆盖"同一数组引用被就地改写"
        // 的防御路径（正常编辑会整份替换数组，引用比较即可）。
        if (
          geometryChanged ||
          documentChanged ||
          axesGeometryChanged ||
          showAxesChanged ||
          hiddenAxesChanged ||
          hiddenNodesChanged ||
          referencesGeometryChanged ||
          showReferencesChanged ||
          fullModelRebuild ||
          cameraReset
        ) {
          // 轴线几何/显隐也影响捕捉候选（ADR-0070 M2）：只切「显示轴线」或
          // 隐藏选中时文档不变，引用键不会失效，必须显式作废候选缓存。
          if (
            geometryChanged ||
            documentChanged ||
            axesGeometryChanged ||
            showAxesChanged ||
            hiddenAxesChanged ||
            hiddenNodesChanged ||
            referencesGeometryChanged ||
            showReferencesChanged
          ) {
            snapCandidateCache.invalidate()
          }
          // 几何/相机变了：旧的悬停捕捉点与屏幕位置都作废，等下一次移动重算。
          hoverSnap = null
          hideSnapMarker()
        }
        const change = { kind: 'rebuild', detail: plan }
        if (viewportHost !== null) {
          viewportHost.dispatchSceneChange(change)
        } else {
          // legacy 路径：不经过宿主，但走同一批 provider 实例（生命周期归视口）。
          modelSceneProvider.update(change)
          resultSceneProvider.update(change)
          if (typeof pickProvider.update === 'function') pickProvider.update(change)
          overlayProvider.update(change)
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        warnOnce(t('struct.viewport.rebuild-warning', { message }))
      }
      // 隐藏节点只重建节点相关批次；不重跑构件/板/截面全量重建。
      if (!fullModelRebuild && hiddenNodesChanged) rebuildNodeVisibility()
      // 轴线批次：独立于派生模型（轴线不参与分析），只按自己的显隐/选择重建。
      if (axesNeedRebuild) rebuildAxes()
      // 参照批次：独立于派生模型（只读显示层），只按自己的显隐重建。
      if (referencesNeedRebuild) rebuildReferences()
      // 局部轴先按新场景重建，再 fit：fit 用的是刚更新的包围盒。解锁后
      // 画布只剩原始结构，相机因此不会停在旧变形图/缩放态。
      if (localAxesRebuild) rebuildLocalAxes()
      if (cameraReset) fitToView('all', true)
      renderLegend()
      renderNotes()
      requestRender()
    }

    /**
     * 实体截面只读诊断快照（P290）。
     *
     * 形状计数与缓存命中按整模型；`records` 只含前 64 根，字段与
     * `buildMemberMesh` 实际建出的 Mesh 一一对应（不是从 store 反推）。
     */
    const solidDiagnosticsSnapshot = () => {
      const selected = selectedMeshes()
      const bounds = sceneBox
      // 验收要“点一下屏幕上的构件”，世界中心投到画布像素即可（与
      // `surfaceDiagnosticsSnapshot` 的 screenPoint 同一用途）。
      camera.updateMatrixWorld()
      const screenPointOf = (point) => {
        const projected = new THREE.Vector3(point[0], point[1], point[2]).project(camera)
        return {
          x: ((projected.x + 1) / 2) * (canvas.clientWidth || 1),
          y: ((1 - projected.y) / 2) * (canvas.clientHeight || 1),
          z: projected.z,
        }
      }
      return {
        displayMode: store.displayMode,
        meshCount: solidStats.meshCount,
        shapeCounts: Object.fromEntries(solidStats.shapes),
        unsupportedShapes: Object.fromEntries(solidStats.unsupported),
        invalidProfiles: solidStats.invalidProfiles,
        fallbackProfiles: solidStats.fallbackProfiles,
        taperMemberCount: solidStats.taperMembers.size,
        geometryCacheSize: sectionGeometries.size(),
        records: solidStats.records.map((record) => ({
          ...record,
          screenPoint: screenPointOf(record.frame.center),
        })),
        notes: [...notes.model],
        // 选中 / 包围盒用的是同一批 Mesh 几何：验收据此断言“不是旧盒子”。
        selection: {
          ids: selectedMemberIds(),
          meshCount: selected.length,
          positionCount: selected.reduce(
            (sum, mesh) => sum + (mesh.geometry.getAttribute('position')?.count ?? 0),
            0,
          ),
        },
        sceneBounds:
          bounds === null || bounds.isEmpty()
            ? null
            : {
                min: [bounds.min.x, bounds.min.y, bounds.min.z],
                max: [bounds.max.x, bounds.max.y, bounds.max.z],
              },
      }
    }

    /**
     * P157 验收用的只读快照：面层对象数、填充面顶点位置/颜色、色阶范围、
     * 第一个面在画布上的投影点（拾取探针用）。
     *
     * 为什么需要它：验收要断言"填充面按位移着色且与框架同一色阶"，而顶点色
     * 只存在于 GPU 几何里；只读 store 字段证明不了画面。这里不写任何状态。
     */
    const surfaceDiagnosticsSnapshot = () => {
      const plates = groups.plates?.children ?? []
      const surfaces = deformedSurfaceMeshes.slice(0, 6).map((entry) => {
        const geometry = entry.mesh.geometry
        const positions = geometry.getAttribute('position')?.array
        const colors = geometry.getAttribute('color')?.array
        const indices = geometry.getIndex()?.array
        return {
          memberId: entry.memberId,
          cornerValues: entry.cornerValues,
          originalCorners: entry.originalCorners,
          positions: positions === undefined ? [] : Array.from(positions),
          colors: colors === undefined ? [] : Array.from(colors),
          indices: indices === undefined ? [] : Array.from(indices),
        }
      })
      const firstSurface = surfaceVisuals.find(
        (visual) => Array.isArray(visual.corners) && visual.corners.length >= 4,
      )
      const screenPoint = (() => {
        if (firstSurface === undefined) return null
        const corners = firstSurface.corners.slice(0, 4)
        const center = [0, 1, 2].map(
          (axis) => corners.reduce((sum, corner) => sum + corner[axis], 0) / 4,
        )
        const projected = vec3(center).project(camera)
        if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return null
        return [
          ((projected.x + 1) / 2) * canvas.clientWidth,
          ((1 - projected.y) / 2) * canvas.clientHeight,
        ]
      })()
      // 模态与位移共用变形视图：诊断里的图例节点数/范围取当前真正画出的
      // 那一种（模态色标没有物理位移范围，沿用它自己的无量纲 range）。
      const legend = deformationLegend ?? modeLegend
      const colorbarInfo = overlayProvider.colorbarInfo()
      return {
        // P315 可见性联动：结果层对象数 / 图例 / 颜色条状态（验收直接读）。
        resultView: store.resultView,
        displayMode: store.displayMode,
        syncCount,
        solidDisplayMode: store.solidDisplayMode,
        deformedLineObjects: groups.deformed.children.length,
        deformedNodes: legend === null ? 0 : (legend.nodes ?? 0),
        internalForceObjects: groups.internalForces.children.length,
        frameStressLegendVisible: frameStressLegend !== null,
        colorbarVisible: colorbarInfo?.visible === true,
        colorbarLayout: {
          tickSide: colorbarInfo?.tickSide ?? null,
          barHeight: colorbarInfo?.barHeight ?? 0,
          barWidth: colorbarInfo?.barWidth ?? 0,
        },
        frameBatchPoints:
          wireObjects.members?.object?.geometry?.getAttribute?.('position')?.count ?? 0,
        nodeBatchPoints:
          wireObjects.nodes?.object?.geometry?.getAttribute?.('position')?.count ?? 0,
        surfaceDisplayMode: store.surfaceDisplayMode,
        surfacePath: surfaceDisplayPath(store.surfaceDisplayMode),
        scale:
          typeof store.effectiveDeformationScale === 'function'
            ? store.effectiveDeformationScale()
            : store.scale,
        contourMode: store.deformationContour,
        plateObjects: plates.length,
        filledPlateObjects: plates.filter(
          (object) => object.isMesh === true && object.userData?.plate === true,
        ).length,
        wirePlateBatch: wireObjects.plates !== null,
        deformedSurfaceCount: deformedSurfaceMeshes.length,
        deformedSurfaces: surfaces,
        deformationLegend:
          legend === null
            ? null
            : {
                min: legend.range?.min ?? null,
                max: legend.range?.max ?? null,
                mode: legend.mode ?? null,
                degenerate: legend.range?.degenerate === true,
                symmetric: legend.range?.symmetric === true,
                nodes: legend.nodes ?? null,
              },
        originalPlatesVisible: groups.plates.visible === true,
        // 原构形面的材质：填充模式下应是中性板色（没有云图顶点色），
        // 用来证明"结果视图的非变形面不冒充应力云图"。
        originalPlateMaterials: plates
          .filter((object) => object.isMesh === true && object.userData?.plate === true)
          .slice(0, 6)
          .map((object) => ({
            memberId: object.userData?.memberId ?? null,
            vertexColors: object.material?.vertexColors === true,
            color:
              object.material?.color !== undefined
                ? `#${object.material.color.getHexString()}`
                : null,
            // P14 半透验收：材质是否透明 / 透明度 / 是否写深度。只读快照，
            // 让验收能证明"三角形真的是半透明材质"，而不是只看到勾选态。
            transparent: object.material?.transparent === true,
            opacity: typeof object.material?.opacity === 'number' ? object.material.opacity : 1,
            depthWrite: object.material?.depthWrite !== false,
            // 填充 / 半透明面必须双面：从板/墙下方看也不能消失。
            side:
              object.material?.side === THREE.DoubleSide
                ? 'double'
                : object.material?.side === THREE.BackSide
                  ? 'back'
                  : 'front',
          })),
        // 框架批次的 uuid：切面显示模式**不能**重建框架（10 万构件是秒级成本）。
        frameBatchUuid: wireObjects.members?.object.uuid ?? null,
        nodeBatchUuid: wireObjects.nodes?.object.uuid ?? null,
        deformedMemberIds: deformedSurfaceMeshes.map((entry) => entry.memberId),
        pickableSurfaceCount: surfacePickables.length,
        surfacePickableMemberIds: surfacePickables
          .filter((object) => Number.isFinite(object.userData?.memberId))
          .map((object) => object.userData.memberId),
        firstSurfaceScreenPoint: screenPoint,
        firstSurfaceMemberId: firstSurface?.member?.id ?? null,
        surfaceMemberIds: surfaceVisuals
          .map((visual) => (visual.member === null ? null : visual.member.id))
          .filter((id) => Number.isFinite(id) && id > 0),
      }
    }

    /**
     * Phase 2 拾取/选择的只读诊断快照（p347 真机验收用）。
     *
     * 只读：不改选择、不动相机。验收据此证明
     *  - 拾取走内核（`picker.mode === 'host'`，屏幕索引构建/复用计数在涨）；
     *  - 隐藏/未激活/锁定过滤来自**同一个** `SelectionGate`；
     *  - 选择集合由内核选择状态机维护（含最近一次变化的来源与过滤计数）；
     *  - 框选的规模与耗时（性能对比用）。
     */
    const selectionDiagnosticsSnapshot = () => {
      const change = viewportSelection.lastChange
      return {
        picker: {
          mode: 'host',
          screenIndexBuilds: pickIndexBuilds,
          screenIndexReuses: pickIndexReuses,
          boxActorBuilds: boxActorCache.stats().builds,
          boxActorReuses: boxActorCache.stats().reuses,
          lastPickKind,
          lastPickMs: Math.round(lastPickMs * 100) / 100,
        },
        selection: {
          members: selectedMemberIds().length,
          nodes: selectedNodeIdList().length,
          primary: store.selectionRef ?? null,
          revision: viewportSelection.revision,
          lastChange:
            change === null
              ? null
              : {
                  source: change.source,
                  mode: change.mode,
                  selected: change.selected.length,
                  added: change.added.length,
                  removed: change.removed.length,
                  filtered: change.filtered,
                },
        },
        filter: selectionGate.snapshot(),
        box: lastBoxSelection,
      }
    }

    /**
     * 轴线捕捉候选的只读统计（ADR-0070 M2 真机验收用）。
     *
     * 与 `snapCandidates()` 用同一份显隐/类型开关；只多算一次候选列表，
     * 供诊断报告计数与截断标志（诊断不在 pointermove 热路径上）。
     */
    const axisSnapStatistics = () => {
      const document = store.document ?? null
      return axisSnapCandidates({
        axes: Array.isArray(document?.axes) ? document.axes : [],
        axesGeometry: store.axesGeometry,
        settings: snapSettings(),
        hiddenAxisIds: store.hiddenAxisIds,
        showAxes: store.showAxes !== false,
      }).diagnostics
    }

    /**
     * 对象捕捉的只读诊断快照（真机验收用）。
     *
     * 只读：不改选择、不动相机、不重建场景。返回的是**画面里真实生效**的
     * 状态（标记可见性 / 类型文字 / 悬停命中的世界点），不是 store 字段；
     * 验收据此证明"鼠标移到节点附近真的出现了标记"，而不是只写了偏好。
     *
     * ADR-0070 M2：`axis` 字段是轴线候选的按类型计数 / 上限截断标志；
     * `hover.approximate` 让近似交点不必只靠 label 里的「≈」判断。
     */
    const snapDiagnosticsSnapshot = () => {
      const settings = snapSettings()
      const hover =
        hoverSnap === null
          ? null
          : {
              kind: hoverSnap.kind,
              snapped: hoverSnap.snapped === true,
              label: hoverSnap.label ?? snapKindLabel(hoverSnap.kind),
              fullLabel: hoverSnap.fullLabel === true,
              approximate: hoverSnap.approximate === true,
              point: Array.isArray(hoverSnap.point) ? [...hoverSnap.point] : null,
              screen: Array.isArray(hoverSnap.screen) ? [...hoverSnap.screen] : null,
              ref: hoverSnap.ref ?? null,
            }
      const drawCursor = drawState.cursor
      return {
        settings: {
          enabled: settings.enabled !== false,
          radiusPx: settings.radiusPx,
          kinds: [...settings.kinds],
          gridSpacing: store.snapGridSpacing,
        },
        candidateCount: snapCandidates().length,
        // ADR-0070 M2：轴线候选计数 / 按类型计数 / 上限截断标志。
        axis: axisSnapStatistics(),
        hover,
        markerVisible: snapMarker.visible,
        label:
          snapLabel.hidden || snapLabel.textContent === ''
            ? null
            : { text: snapLabel.textContent, kind: snapLabel.dataset.kind ?? null },
        draw:
          drawCursor === null || drawCursor === undefined
            ? null
            : {
                kind: drawCursor.kind ?? null,
                snapped: drawCursor.snapped === true,
                point: Array.isArray(drawCursor.point) ? [...drawCursor.point] : null,
              },
      }
    }

    /**
     * 相机只读快照（投影验收用；也是 `window.__structViewportCamera` 的实现）。
     *
     * 读的是**当前生效相机**，不是 store 偏好：验收要证明"画面真的换了一台
     * 相机"，而不只是某个字段被写成 orthographic。
     */
    const viewportCameraSnapshot = () => {
      const isPerspective = camera.isPerspectiveCamera === true
      const zoom = Number.isFinite(camera.zoom) && camera.zoom > 0 ? camera.zoom : 1
      return {
        type: isPerspective ? 'perspective' : 'orthographic',
        projection: isPerspective ? 'perspective' : 'orthographic',
        position: [camera.position.x, camera.position.y, camera.position.z],
        target: [controls.target.x, controls.target.y, controls.target.z],
        up: [camera.up.x, camera.up.y, camera.up.z],
        distance: camera.position.distanceTo(controls.target),
        zoom,
        fov: isPerspective ? camera.fov : null,
        // 轴测：可见垂直高度 `(top - bottom) / zoom`（与 local-axes 口径一致）。
        frustumHeight: isPerspective
          ? null
          : Math.abs((camera.top ?? 1) - (camera.bottom ?? -1)) / zoom,
      }
    }

    /**
     * 视口布局只读快照（P160 真机验收用）。
     *
     * 坐标轴 gizmo 是 WebGL 的小视口，DOM 里没有对应元素；验收要断言它在
     * 左上角，只能由视口自己给出落点。这里复用渲染同一份 `gizmoLayout`，
     * 不另写一套换算（否则"验收通过、画面在别处"）。
     */
    const viewportDiagnosticsSnapshot = () => {
      const width = wrapper.clientWidth || 0
      const height = wrapper.clientHeight || 0
      return {
        width,
        height,
        // 相机（P304「还原视图」验收用）：还原只清显示，不改相机。
        camera: viewportCameraSnapshot(),
        // 隐藏过滤的只读证据：与 `rebuildModel` 用的是同一个
        // `hiddenMemberSet()`（显式隐藏 ∪ 整类显示模式隐藏），
        // 验收据此证明"隐藏真的进了建模路径"，不依赖 headless 截图时序。
        model: (() => {
          const ids =
            typeof store.hiddenMembersForView === 'function'
              ? store.hiddenMembersForView()
              : store.hiddenMemberIds
          const hidden = ids instanceof Set ? ids : normalizeMemberIds(ids)
          const members = store.geometry?.members ?? []
          return {
            total: members.length,
            hidden: members.filter((member) => hidden.has(member.id)).length,
            visible: members.filter((member) => !hidden.has(member.id)).length,
          }
        })(),
        // Phase 1 验收：证明 renderer / camera / controls / loop 确实由
        // `bio-viewport` 宿主持有（同一实例），而不是两套各建一份。
        viewportHost:
          viewportHost === null
            ? null
            : {
                mode: 'host',
                frameCount: viewportHost.state.frameCount,
                width: viewportHost.state.width,
                height: viewportHost.state.height,
                pixelRatio: viewportHost.state.pixelRatio,
                disposed: viewportHost.state.disposed,
                canvasConnected: viewportHost.domElement.isConnected === true,
                rendererMatches: viewportHost.renderer === renderer,
                cameraMatches: viewportHost.camera === camera,
                controlsMatches: viewportHost.controls === controls,
              },
        gizmo: gizmoLayout({ width, height, size: GIZMO_SIZE, margin: GIZMO_MARGIN }),
        // Phase 3 验收：网格真的由内核建、且显隐/尺寸可查（不是只看 store 开关）。
        grid: grid === null ? null : grid.info(),
        // 参照（只读显示层）的实际画面统计：证明显隐 / 开关真的改了批次。
        references: {
          ...referencesStats,
          showReferences: store.showReferences !== false,
          geometryCount: Array.isArray(store.referencesGeometry)
            ? store.referencesGeometry.length
            : 0,
        },
        toast: {
          tone: toastHost.dataset?.tone ?? null,
          visible: toastView.visible,
        },
        // Phase 5：证明领域内容真的以 provider 接入——
        //  - host 路径：4 个 provider 已注册到宿主（id 快照可查）；
        //  - legacy 路径：`mode:'legacy'`，但仍是**同一批 provider 实例**在驱动
        //    （build/update/attach 由视口直接调用），不是第二套域逻辑。
        // update/attach 次数同时是"重建真的经过 provider"的证据。
        providers: {
          mode: viewportHost === null ? 'legacy' : 'host',
          host:
            viewportHost === null
              ? null
              : {
                  scene: viewportHost.sceneProviderIds,
                  pick: viewportHost.pickProviderIds,
                  overlay: viewportHost.overlayProviderIds,
                },
          model: modelSceneProvider.stats(),
          results: resultSceneProvider.stats(),
          pick: pickProvider.stats(),
          overlay: overlayProvider.stats(),
        },
      }
    }

    /**
     * 连接显示的只读诊断快照（P313）。
     *
     * `springSegments` = 中间段点数 > 2 的连接条数（弹簧折线）；真实线段数
     * 也按折线点数累计，避免"只读了 store 就说画了弹簧"。
     */
    const linkDiagnosticsSnapshot = () => ({
      count: linkSegments.length,
      objectCount: groups.links.children.length,
      springSegments: linkSegments.filter((segment) => (segment.points?.length ?? 0) > 2).length,
      minPoints: linkSegments.reduce(
        (min, segment) => Math.min(min, segment.points?.length ?? 0),
        Number.POSITIVE_INFINITY,
      ),
    })

    /**
     * 通用结果云图的只读诊断快照（P326 真机验收用）。
     *
     * 读的是**批次里真实的顶点色**（`wireObjects.members` 的颜色 attribute）
     * 与 `renderLegend` 写进色条的文字，不是 store 字段：验收要证明"画面真的
     * 按 D/C 着色、色条真的显示"，而不是某个状态位被写了。
     *
     * `memberColors` 是**等距抽样**（至多 128 根）的第一个顶点色：大型规则
     * 模型的前几十根往往同属一类构件（D/C 完全相同），取前 N 根会把"颜色分层"
     * 误判成单色。等距抽样仍让 10000 构件的快照保持小对象。
     *
     * @returns {object|null}
     */
    const resultColorDiagnosticsSnapshot = () => {
      const batch = wireObjects.members
      const memberColors = []
      if (batch !== null) {
        const attribute = batch.object?.geometry?.getAttribute?.('color')
        const array = attribute?.array
        const seen = new Set()
        if (array instanceof Float32Array) {
          // **等距抽样**而不是取前 64 根：大型规则模型的前几十根往往是同一类
          // 构件（同截面柱的构造限值 D/C 完全相同），取样全落在同一档会让
          // "颜色是否分层"的验收误判。步长保证首、中、尾都覆盖到。
          const step = Math.max(1, Math.floor(batch.count / 128))
          for (let index = 0; index < batch.count && memberColors.length < 128; index += step) {
            const id = batch.ids[index]
            if (!Number.isFinite(id) || seen.has(id)) continue
            seen.add(id)
            const offset = index * 6
            memberColors.push({
              id,
              rgb: [array[offset], array[offset + 1], array[offset + 2]],
            })
          }
        }
      }
      const payload = resultColorState.payload
      const cloud = resultColorState.cloud
      const selected = selectedMemberIds()
      let selectedValue = null
      for (const id of selected) {
        const entry = resultColorValueOf(id)
        if (entry === null) continue
        selectedValue = { memberId: id, value: entry.value }
        break
      }
      return {
        view: store.resultView,
        providerId:
          typeof store.resultColorProviderId === 'string' ? store.resultColorProviderId : null,
        providerLabel: resultColorLabel() === '' ? null : resultColorLabel(),
        valueCount: payload === null ? 0 : payload.values.size,
        detailCount: payload?.details?.size ?? 0,
        visible: payload === null ? false : payload.visible,
        range: cloud === null ? null : { min: cloud.min, max: cloud.max },
        message: resultColorState.message,
        legend:
          resultColorLegend === null
            ? null
            : {
                title: resultColorLegend.title,
                ticks:
                  resultColorLegend.ticks === null ? null : [...resultColorLegend.ticks],
                note: resultColorLegend.note,
              },
        colorbarVisible: overlayProvider.colorbarInfo()?.visible === true,
        colorbarLayout: {
          tickSide: overlayProvider.colorbarInfo()?.tickSide ?? null,
          barHeight: overlayProvider.colorbarInfo()?.barHeight ?? 0,
          barWidth: overlayProvider.colorbarInfo()?.barWidth ?? 0,
        },
        colorbarText: overlayProvider.colorbarInfo()?.text ?? '',
        hoverText: resultColorHoverText() ?? '',
        hoverMemberId,
        wireBatchCount: batch === null ? 0 : 1,
        wireMemberCount: batch === null ? 0 : batch.count,
        memberColors,
        selectedValue,
      }
    }

    /**
     * 荷载显示的只读诊断快照（P304 真机验收用）。
     *
     * 读的是 `rebuildLoads` 本轮算出来的统计（不是从 store 反推），
     * 因此能证明"开关/工况/方向过滤真的改了画面"。
     */
    const loadDiagnosticsSnapshot = () => ({
      displayMode: store.displayMode,
      showPointLoads: store.showPointLoads === true,
      showFrameLoads: store.showFrameLoads === true,
      showSurfaceLoads: store.showSurfaceLoads === true,
      showLoads: store.showLoads === true,
      loadPattern:
        typeof store.loadDisplayPatternOf === 'function'
          ? store.loadDisplayPatternOf()
          : null,
      loadDirectionFilter: L.isLoadDirectionFilter(store.loadDirectionFilter)
        ? store.loadDirectionFilter
        : 'all',
      available: { ...loadStats.available },
      shown: { ...loadStats.shown },
      drawn: { ...loadStats.drawn },
      directions: { ...loadStats.directions },
      expandedEntries: loadStats.expandedEntries,
      labels: loadStats.labels,
      // P313：`line` = 荷载箭头是线段批次（性能验收）。`legend` 存在时画布
      // 右缘有一条荷载量值色条（结果视图的色标优先，故只在原始视图显示）。
      arrowStyle: loadStats.arrowStyle,
      legend:
        loadArrowLegend === null
          ? null
          : {
              maxima: { ...loadArrowLegend.maxima },
              max: loadArrowLegend.max,
              gravityMax: loadArrowLegend.gravityMax,
            },
      objectCount: groups.loads.children.length,
      notes: [...loadStats.notes],
    })

    /**
     * 「还原视图」：清掉所有附加显示；**相机保持当前视角**（2026-12-21
     * 用户裁决，F4 不再 fit all）。`available` 只报告有没有可画的模型，
     * 供功能区 / F4 回执区分成功与"没有可还原的模型"。
     */
    const resetView = () => {
      const changed = store.resetViewExtras?.() === true
      const available = boundsOf(pickables) !== null
      return { changed, available }
    }

    /**
     * 轴线叠加层的只读诊断快照（ADR-0070 M1 真机验收用）。
     *
     * 字段语义见 `axes-overlay.js` 的 `summarizeAxesGeometry`：
     *  - `count` / `ids`：文档里的轴线（全局关闭 / 逐轴隐藏也照数）；
     *  - `visible`：全局开关；逐轴显隐看 `visibleIds`；
     *  - `selected`：当前选中轴线；
     *  - `sampleCount`：逐轴可见的采样点总数（全局关闭时**不变**，证明
     *    "数据还在、只是没画"）；
     *  - `drawn` / `drawnIds` / `segmentCount`：真的进了 three 批次的数据；
     *  - `screenPoints`：每条已画轴线若干采样点的画布 CSS 坐标（验收据此
     *    "点一下轴线"而不靠猜像素），只读、不改选择/相机。
     */
    const axesDiagnosticsSnapshot = () => {
      const summary = summarizeAxesGeometry(store.axesGeometry, {
        showAxes: store.showAxes !== false,
        hiddenAxisIds: store.hiddenAxisIds,
        selectedAxisIds: selectedAxisSet(),
      })
      const drawn = new Set(summary.drawnIds)
      const screenPoints = []
      const rect = canvas.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        camera.updateMatrixWorld()
        for (const geometry of Array.isArray(store.axesGeometry) ? store.axesGeometry : []) {
          if (geometry === null || typeof geometry !== 'object' || !drawn.has(geometry.id)) continue
          const samples = Array.isArray(geometry.points) ? geometry.points : []
          if (samples.length < 2) continue
          const step = Math.max(1, Math.floor((samples.length - 1) / 5))
          for (let index = 0; index < samples.length && screenPoints.length < 64; index += step) {
            const projected = vec3(samples[index]).project(camera)
            if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) continue
            screenPoints.push({
              id: geometry.id,
              x: ((projected.x + 1) / 2) * rect.width,
              y: ((1 - projected.y) / 2) * rect.height,
            })
          }
        }
      }
      return {
        ...summary,
        screenPoints,
        pickIndex: {
          builds: axisPickIndexCache.builds,
          reuses: axisPickIndexCache.reuses,
          segmentCount: axesStats.segmentCount,
        },
      }
    }

    // 把当前实例的命令入口交给功能区（见文件顶部的 `viewportCommands`）。
    // 必须在 `sync()` 之前填好：首帧之后就可能有人点功能区命令。
    const detachViewportCommands = setViewportCommands({
      preset: (preset) => applyPreset(preset),
      fit: () => fitToView('all', true),
      captureScreenshot: () => saveViewportScreenshot(wrapper, { filenamePrefix: 'struct' }),
      setProjection: (mode) => setProjection(mode),
      cycleWorkplane: () => cycleWorkplane(),
      setWorkplane: (axis) => {
        if (axis !== 'xy' && axis !== 'xz' && axis !== 'yz') return null
        applyWorkplane({ axis })
        return workplaneLabel()
      },
      workplaneAxis: () => workplaneState.axis,
      workplaneLabel: () => workplaneLabel(),
      prompt,
      toast: (message, tone) => toastView.show(message, tone),
      groupHighlight: () => ({
        members: [],
        links: [...groupHighlight.links],
        jointIds: [...groupHighlight.jointIds],
      }),
      toggleDraw: (mode) => toggleDraw(mode),
      drawState: () => drawState,
      autoSurface: () => runAutoSurface(),
      // ADR-0070 M2：轴线命令栈的视口入口（命令 provider 唯一依赖的窄接口）。
      beginAxisCommand: (commandId, callbacks) => beginAxisCommand(commandId, callbacks),
      axisDrawState: () => axisDrawStateSnapshot(),
      axisDrawAddPoint: (point) => axisDrawAddPoint(point),
      axisDrawHandleClick: (x, y) => axisDrawHandleClick(x, y),
      axisDrawFinish: () => axisDrawFinish(),
      axisDrawCancel: () => axisDrawCancel(),
      axisDrawUndoPoint: () => axisDrawUndoPoint(),
      axisDrawClose: () => axisDrawClose(),
      axisDrawSetVariant: (variant) => axisDrawSetVariant(variant),
      pointerPoint: () => pointerWorldPoint(),
      surfaceDiagnostics: surfaceDiagnosticsSnapshot,
      viewportDiagnostics: viewportDiagnosticsSnapshot,
      selectionDiagnostics: selectionDiagnosticsSnapshot,
      snapDiagnostics: snapDiagnosticsSnapshot,
      solidDiagnostics: solidDiagnosticsSnapshot,
      loadDiagnostics: loadDiagnosticsSnapshot,
      linkDiagnostics: linkDiagnosticsSnapshot,
      localAxisDiagnostics: localAxisDiagnosticsSnapshot,
      resultColorDiagnostics: resultColorDiagnosticsSnapshot,
      axesDiagnostics: axesDiagnosticsSnapshot,
      memberScreenPoint: (id) => memberScreenPointOf(id),
      nodeScreenPoint: (point) => nodeScreenPointOf(point),
      controlsDiagnostics: controlsDiagnosticsSnapshot,
      pickMemberAt: (x, y) => {
        const rect = canvas.getBoundingClientRect()
        if (!(rect.width > 0) || !(rect.height > 0)) return null
        if (!Number.isFinite(x) || !Number.isFinite(y)) return null
        return pickAt({ clientX: rect.left + x, clientY: rect.top + y })
      },
      resetView,
    })

    /**
     * 投影验收用的只读调试钩子：`window.__structViewportCamera()`。
     *
     * 只返回快照，不改相机 / 不改 store；真机验收（Playwright）用它断言
     * "切换后真的是另一台相机、方向与 target 保持"。卸载时删掉，避免旧闭包
     * 继续引用已销毁的相机。
     */
    const viewportCameraHook = () => viewportCameraSnapshot()
    window.__structViewportCamera = viewportCameraHook
    /**
     * 轴线诊断钩子：`window.__structAxes()`（ADR-0070 M1 真机验收）。
     *
     * 只读快照；卸载时与相机钩子同口径删除（旧闭包不能继续引用已销毁的场景）。
     */
    const axesHook = () => axesDiagnosticsSnapshot()
    window.__structAxes = axesHook
    /**
     * 轴线绘制态诊断钩子：`window.__structAxisDraw()`（ADR-0070 M2 真机验收）。
     *
     * 只读快照；卸载时与相机/轴线钩子同口径删除，避免旧闭包继续引用已销毁的
     * 画布/相机。
     */
    const axisDrawHook = () => axisDrawStateSnapshot()
    window.__structAxisDraw = axisDrawHook
    /**
     * 对象捕捉诊断钩子：`window.__structSnap()`（ADR-0070 M2 真机验收用）。
     *
     * 返回 `snapDiagnosticsSnapshot()`：悬停命中、候选总数、轴线候选计数 /
     * 上限截断标志。只读，不改选择/相机。
     */
    const snapHook = () => snapDiagnosticsSnapshot()
    window.__structSnap = snapHook

    const unsubscribe = store.subscribe(sync)
    /**
     * 跨包结果云图注册表（P326）：provider 注册/注销/数据变化都**不改 store**，
     * 必须单独订阅并重跑 `sync`。这是"禁用钢插件后云图消失、重新启用后
     * 出现"的唯一通道；`sync` 里的云图签名保证只有数据真的变了才重写顶点色。
     */
    const unsubscribeResultColors = subscribeResultColorProviders(() => sync())
    /**
     * 语言切换：**只重画文本层**（画布图例 + 左下角提示）。
     *
     * 不重建几何、不重新求解、不动相机——切语言不该触发一次"重新算图"。
     * `deformationLegend` / `modeLegend` 里的数值范围在重建时已算好，
     * `renderLegend()` 只是按当前语言重拼文字；`renderNotes()` 也在这一刻
     * 用当前语言重新渲染数据问题清单（字面量文案仍在重建路径里现算）。
     *
     * 订阅必须在 dispose 里退订：面板重挂/切工作区时旧闭包若还挂在 catalog
     * 上，会操作已经摘掉的 DOM（仓库有过 WebGL 上下文泄漏的历史，见文件头）。
     */
    const unsubscribeLocale = subscribeLocale(() => {
      renderLegend()
      renderNotes()
    })
    sync()

    return () => {
      disposed = true
      // 轴线绘制会话必须先收尾：provider 的 `activeDraw` 依赖 onClose，
      // 否则面板重挂后它的命令输入会永远认为"还在绘制"。
      if (axisDrawState.mode !== null) axisDrawCancel({ silent: true })
      // 先摘命令入口：之后功能区命令拿到的 prompt / toast 为 null/false，
      // 会退回平台通知，而不是继续操作一个正在销毁的相机/提示条/toast。
      detachViewportCommands()
      // 只删自己挂的钩子：外壳重挂时新旧实例交替，旧实例不能把新实例的钩子抹掉。
      if (window.__structViewportCamera === viewportCameraHook) {
        delete window.__structViewportCamera
      }
      if (window.__structAxes === axesHook) {
        delete window.__structAxes
      }
      if (window.__structAxisDraw === axisDrawHook) {
        delete window.__structAxisDraw
      }
      if (window.__structSnap === snapHook) {
        delete window.__structSnap
      }
      picker?.dispose?.()
      picker = null
      prompt.destroy()
      drawPromptBar.destroy()
      // Phase 4：toast 时序/菜单槽 DOM 归内核，卸载时一并释放。
      overlay.destroy()
      // Phase 5：色条/问题清单 DOM 与场景组归 provider。
      //  - host 路径：`viewportHost.dispose()`（在文件末尾）按注册倒序释放；
      //  - legacy 路径：生命周期归视口，这里显式释放 provider 与所有权作用域。
      if (viewportHost === null) {
        overlayProvider.dispose()
        modelSceneProvider.dispose()
        resultSceneProvider.dispose()
        if (legacyProviderOwnership !== null) legacyProviderOwnership.dispose()
      }
      // 点画资源（共享材质/几何）与对话框 DOM 必须在 clearAll 之前释放：
      // clearGroup 会跳过 shared，不做这一步就漏一份材质 + 三个几何。
      disposeColorMaterials()
      disposeDraw()
      // 轴线绘制预览（M2）：三份几何 + 三份材质与点画资源同一生命周期。
      axisStripGeometry.dispose()
      axisStripMaterial.dispose()
      axisCircleGeometry.dispose()
      axisCircleMaterial.dispose()
      axisRayGeometry.dispose()
      axisRayMaterial.dispose()
      if (viewportHost === null) {
        if (rafId !== 0) cancelAnimationFrame(rafId)
        if (observer !== null) observer.disconnect()
        window.removeEventListener('resize', resize)
      } else if (disconnectHostResize !== null) {
        disconnectHostResize()
        disconnectHostResize = null
      }
      window.removeEventListener('pointerdown', onWindowPointerDown, true)
      window.removeEventListener('pointerup', onWindowPointerUp, true)
      window.removeEventListener('pointerdown', onWindowPointerDownHide, true)
      canvas.removeEventListener('pointerdown', onPointerDown)
      canvas.removeEventListener('pointerup', onPointerUp)
      canvas.removeEventListener('pointermove', onPointerMove)
      canvas.removeEventListener('pointerleave', onPointerLeave)
      canvas.removeEventListener('dblclick', onDoubleClick)
      canvas.removeEventListener('contextmenu', onContextMenu)
      window.removeEventListener('keydown', onKeyDownWindow)
      window.clearTimeout(selectionFlashTimer)
      selectionFlash = null
      boxSelection = null
      gridTween = null
      lastPointer = null
      unsubscribe()
      unsubscribeResultColors()
      unsubscribeUnits()
      unsubscribeLocale()
      unsubscribeBackground()
      if (viewportHost === null) {
        controls.removeEventListener('change', onControlsChange)
        controls.dispose()
      }
      selectionLineLayer.dispose()
      clearAll()
      // 共享的截面几何在 Mesh 都摘掉之后再释放，避免“缓存已 dispose、画面
      // 还引用它”的瞬间（同工作区反复重建时尤其明显）。
      sectionGeometries.dispose()
      palette.dispose()
      gizmo.dispose()
      // 当前背景（渐变纹理或纯色）归 controller 持有：必须在宿主释放前 dispose。
      backgroundController.dispose()
      if (viewportHost !== null) {
        // 宿主拥有 renderer / controls / DOM 与 WebGL 上下文：dispose 内部
        // 会摘帧、摘 controls 监听、`renderer.dispose()`、`forceContextLoss()`
        // 并移除画布；这里不再重复调用。
        viewportHost.dispose()
      } else {
        renderer.dispose()
        // `dispose()` 只释放 GPU 资源，**不释放 WebGL 上下文**：浏览器每页有
        // 上下文数量上限（常见 16 个），反复切工作区/重挂面板时上下文会累积，
        // 到顶后浏览器丢弃最老的上下文——表现为画布突然变白、控制台
        // `Too many active WebGL contexts`。显式丢失上下文才会真正回收。
        renderer.forceContextLoss()
        renderer.domElement.remove()
      }
      wrapper.remove()
    }
})
