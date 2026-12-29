/**
 * `@building-in-one/bio-viewport` —— 三维视口内核（Phase 4：宿主 + 拾取/选择 +
 * 相机预设/网格/剖切/手柄 + 色条/浮层）。
 *
 * 主入口导出：
 *  - `createViewportHost` 与真实宿主类型（renderer / camera / controls /
 *    loop / resize / DPR / dispose / fit / zoomExtents）；
 *  - 基线契约类型（`ViewportHost` / `SceneProvider` / `PickProvider` /
 *    `OverlayProvider` / `SelectionChange`）；
 *  - Phase 2 拾取内核（`Picker` / 屏幕空间索引 / 框选几何）；
 *  - Phase 2 选择集与可见/锁定过滤（`SelectionStore` / `SelectionGate`）；
 *  - Phase 3 相机预设/方向/fit（`camera-presets.ts`）、投影换算
 *    （`camera-projection.ts`：透视 ⇄ 轴测）、网格/坐标轴
 *    （`grid.ts`）、剖切/裁剪（`section.ts`）、变换手柄（`gizmo.ts`）；
 *  - Phase 4 色条布局/刻度/渐变（`legend.ts`）、色条 DOM 渲染
 *    （`colorbar.ts`）、HUD/toast/右键菜单浮层宿主（`overlay.ts`）；
 *  - 对象捕捉（osnap）通用内核（`snap.ts`）：候选契约、屏幕最近命中、
 *    类型开关/半径、网格吸附与中文类型名；
 *  - M0（ADR-0064）：只读三角网格快照契约与多来源注册表（`scene-mesh.ts`，
 *    零 three 依赖）、先注册后 attach 的视口服务（`viewport-service.ts`）；
 *  - 契约错误类（重复 provider id、已销毁、非法交互模式）。
 *
 * 边界：本包是内核，不 import `bio-ui`、任何 `bio-plugin-*` 或领域模型；
 * three 是 peerDependency，只在宿主实现里使用。契约测试用的假宿主仍在
 * `@building-in-one/bio-viewport/testing`。
 */

export type {
  OverlayProvider,
  OverlayProviderContext,
  OverlayRenderContext,
  PickBound,
  PickHit,
  PickProvider,
  ProviderKind,
  SceneChange,
  SceneProvider,
  SceneProviderContext,
  SelectionChange,
  SelectionMode,
  SelectionSource,
  ViewportCamera,
  ViewportControls,
  ViewportHost,
  ViewportHostOptionBase,
  ViewportHostOptions,
  ViewportInteractionMode,
  ViewportObject,
  ViewportScene,
  ViewportSelectionItem,
  ViewportUnits,
} from './contracts.ts'

export {
  INTERACTION_MODES,
  ProviderRegistrationError,
  SELECTION_MODES,
  SELECTION_SOURCES,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from './contracts.ts'

/**
 * Phase 5：provider 的对象所有权作用域。
 *
 * 领域 provider 在 `build(ctx)` / `attach(ctx)` 里把自有资源登记到
 * `ctx.ownership`，宿主在移除/销毁时按倒序兜底释放；`DisposableResource`
 * 只要求 `dispose()`，所以 three 对象与 DOM 包装都能登记。
 */
export type {
  DisposableResource,
  ProviderOwnership,
} from './provider-ownership.ts'

export { createProviderOwnership } from './provider-ownership.ts'

export type {
  CreateViewportHostOptions,
  RealViewportHost,
  ViewportCameraOptions,
  ViewportControlsOptions,
  ViewportFitOptions,
  ViewportFrameEvent,
  ViewportFrameHandler,
  ViewportFrameResult,
  ViewportFrameState,
  ViewportHostEventMap,
  ViewportHostState,
  ViewportResizeEvent,
  ViewportVector3,
} from './host/types.ts'

export { createViewportHost, fitDistance } from './host/viewport-host.ts'
export type { ViewportHostInternals } from './host/viewport-host.ts'

/* ── 视口截图（浏览器 DOM + WebGL 合成） ─────────────────────────────── */

export type {
  ViewportScreenshot,
  ViewportScreenshotOptions,
} from './screenshot.ts'

export {
  captureViewportScreenshot,
  sanitizeScreenshotPrefix,
  saveViewportScreenshot,
  viewportScreenshotFilename,
} from './screenshot.ts'

/* ── Phase 2：picker / selection / hidden filter ───────────────────────── */

export type {
  BoxSelectFilter,
  PickerOptions,
  PickerProviderHit,
  PickerSegmentHitOptions,
  PickerVector3,
  ScreenActorHit,
  ScreenActorPickOptions,
  ScreenPickPoint,
  ScreenPickSegment,
} from './picker.ts'

export {
  Picker,
  cameraProjectionKey,
  createPicker,
  createScreenPointIndex,
  createScreenSegmentIndex,
  nearestScreenPoint,
  nearestScreenSegment,
  pickScreenBox,
} from './picker.ts'

export type {
  BoxActorNode,
  BoxActorSegment,
  BoxActors,
  BoxSelectMode,
  BoxSelection,
  ScreenBox,
  ScreenPoint2,
} from './box-select.ts'

export {
  BOX_SELECT_MODES,
  DEFAULT_BOX_SELECT_MODE,
  isBoxSelectMode,
  normalizeBox,
  pointInBox,
  segmentInsideBox,
  segmentIntersectsBox,
  selectInBox,
} from './box-select.ts'

export type {
  BruteForceHit,
  BruteForceKind,
  ScreenPointHit,
  ScreenPointIndex,
  ScreenPointInput,
  ScreenProject,
  ScreenProjected,
  ScreenSegmentHit,
  ScreenSegmentIndex,
  ScreenSegmentInput,
} from './screen-index.ts'

export {
  SPATIAL_EPSILON,
  bruteForceNearest,
  buildScreenPointIndex,
  buildScreenSegmentIndex,
} from './screen-index.ts'

export type {
  FilterSelectionItem,
  SelectionGateSnapshot,
} from './hidden-filter.ts'

export {
  SelectionGate,
  combineIdSets,
  createSelectionGate,
  isSelectionHidden,
  normalizeIdSet,
  selectionFilterKey,
} from './hidden-filter.ts'

export type {
  SelectionApplyOptions,
  SelectionState,
  SelectionStoreOptions,
} from './selection.ts'

export {
  SelectionStore,
  createSelectionStore,
  isSelectionItem,
  mergeSelectionIds,
  normalizeSelectionIds,
  normalizeSelectionMode,
  normalizeSelectionSource,
  normalizeSelectionItems,
  sameIdList,
  selectionItemKey,
} from './selection.ts'

/* ── Phase 3：camera presets / grid / section / gizmo ──────────────────── */

export type {
  ApplyCameraOptions,
  CameraFitOptions,
  CameraFitPose,
  CameraPose,
  CameraPreset,
  CameraPresetName,
  CameraPresetPoseOptions,
  CameraPresetRef,
  CameraRig,
  CameraView,
} from './camera-presets.ts'

export {
  CAMERA_PRESETS,
  CAMERA_PRESET_BY_INDEX,
  CAMERA_PRESET_DISTANCE_FACTOR,
  CAMERA_PRESET_NAMES,
  applyCameraFit,
  applyCameraPreset,
  cameraPresetDirection,
  cameraPresetPose,
  cameraPresetUp,
  fitCameraPose,
  normalizeCameraPreset,
  resolveCameraPreset,
} from './camera-presets.ts'

/* ── 投影换算：透视 ⇄ 轴测（正交）────────────────────────────────────── */

export type {
  OrthographicFrustum,
  ProjectionMode,
} from './camera-projection.ts'

export {
  DEFAULT_PROJECTION,
  PROJECTION_MODES,
  distanceForFrustumHeight,
  isProjectionMode,
  normalizeProjectionMode,
  orthographicFrustum,
  projectionFrustumHeight,
  toggleProjectionMode,
} from './camera-projection.ts'

export type {
  AxesBuildOptions,
  AxesColors,
  GridBuildOptions,
  GridBuildResult,
  GridColors,
  GridLayout,
  GridQuaternion,
  GridVector3,
  ViewportGrid,
  ViewportGridInfo,
  ViewportGridOptions,
} from './grid.ts'

export {
  DEFAULT_AXES_COLORS,
  DEFAULT_GRID_COLORS,
  buildAxes,
  buildGrid,
  createGrid,
  gridLayout,
} from './grid.ts'

export type {
  SectionColors,
  SectionInfo,
  SectionOptions,
  SectionPlaneSource,
  SectionState,
  SectionVector3,
  ViewportSection,
} from './section.ts'

export {
  DEFAULT_SECTION_COLORS,
  SECTION_OFFSET_LIMIT,
  createSection,
  createSectionState,
  normalizeSectionState,
  sectionOffsetLimits,
  sectionPlaneDescriptor,
  sectionPlaneFromDirection,
  sectionPlaneFromPlane,
  sectionPlanes,
} from './section.ts'

export type {
  GizmoAxis,
  GizmoColors,
  GizmoGeometryScale,
  GizmoHandle,
  GizmoHandleAxis,
  GizmoHandleHit,
  GizmoInfo,
  GizmoKind,
  GizmoMode,
  GizmoOptions,
  GizmoOrientation,
  GizmoOrientationMode,
  GizmoPickHit,
  GizmoQuaternion,
  GizmoVector3,
  ViewportGizmo,
  WorldPerPixelInput,
} from './gizmo.ts'

export {
  DEFAULT_GIZMO_COLORS,
  DEFAULT_GIZMO_GEOMETRY,
  GIZMO_AXES,
  GIZMO_DEFAULT_SIZE_PX,
  GIZMO_HANDLE_PRIORITY,
  GIZMO_KINDS,
  GIZMO_MODES,
  GIZMO_ORIENTATION_MODES,
  chooseGizmoHandle,
  createGizmo,
  gizmoAxisVector,
  gizmoHandlePriority,
  gizmoWorldSize,
  worldPerPixel,
} from './gizmo.ts'

/* ── Phase 4：legend / colorbar / overlay ──────────────────────────────── */

export type {
  LegendColor,
  LegendGradientOptions,
  LegendLayout,
  LegendLayoutInput,
  LegendRange,
  LegendTicksOptions,
  LegendValueFormat,
} from './legend.ts'

export {
  LEGEND_BAR_HEIGHT,
  LEGEND_BAR_HEIGHT_NARROW,
  LEGEND_BAR_WIDTH,
  LEGEND_BAR_WIDTH_NARROW,
  LEGEND_LABEL_MAX_WIDTH,
  LEGEND_MIN_HEIGHT,
  LEGEND_MIN_WIDTH,
  LEGEND_NARROW_WIDTH,
  LEGEND_TOKEN_VARS,
  formatLegendValue,
  legendGradientCss,
  legendLayout,
  legendTicks,
} from './legend.ts'

export type {
  Colorbar,
  ColorbarOptions,
  ColorbarSpec,
} from './colorbar.ts'

export { COLORBAR_CLASS, createColorbar } from './colorbar.ts'

export type {
  HudSlot,
  MenuSlot,
  OverlayHost,
  OverlayHostOptions,
  OverlaySlotOptions,
  ToastController,
  ToastOptions,
  ToastSlot,
  ToastTimers,
  ToastTone,
} from './overlay.ts'

export {
  HUD_CLASS,
  MENU_CLASS,
  OVERLAY_ROOT_CLASS,
  OVERLAY_TOKEN_VARS,
  TOAST_CLASS,
  TOAST_FADE_MS,
  TOAST_HOLD_MS,
  TOAST_TONES,
  createHudSlot,
  createMenuSlot,
  createOverlayHost,
  createResultToast,
  createToast,
  createToastSlot,
  normalizeTone,
} from './overlay.ts'

/* ── 三维视口背景偏好（用户级） + 应用 helper ─────────────────────────── */

/**
 * 背景偏好是**用户级**的：存 `localStorage` 的
 * `bio-ui.viewport-background.v1`，不写项目文档。设置 UI 只用本节的
 * read/write/subscribe 与类型；三个视口用应用 helper 把偏好落到
 * `scene.background` / renderer / 容器 / 浮层 tone 上。
 */
export type {
  ViewportBackgroundListener,
  ViewportBackgroundPreference,
  ViewportBackgroundStore,
  ViewportBackgroundTone,
  ViewportBackgroundWritableStore,
} from './viewport-background-preference.ts'

export {
  VIEWPORT_BACKGROUND_EVENT,
  VIEWPORT_BACKGROUND_STORAGE_KEY,
  VIEWPORT_BACKGROUND_TONE_ATTRIBUTE,
  isViewportBackgroundHex,
  normalizeViewportBackgroundPreference,
  readViewportBackgroundPreference,
  subscribeViewportBackgroundPreference,
  viewportBackgroundTone,
  writeViewportBackgroundPreference,
} from './viewport-background-preference.ts'

export type {
  ViewportBackgroundContainerPort,
  ViewportBackgroundController,
  ViewportBackgroundControllerOptions,
  ViewportBackgroundDefaults,
  ViewportBackgroundRendererPort,
  ViewportBackgroundRootPort,
  ViewportBackgroundScenePort,
} from './viewport-background.ts'

export { createViewportBackgroundController } from './viewport-background.ts'

/* ── M0：只读三角网格快照 + 视口服务（ADR-0064）────────────────────────── */

/**
 * 日照/声学这类**分析插件**要拿"当前视口真实渲染的三角网格"，但不能反向
 * import 几何生产方（`bio-plugin-cad3d`）。于是把这条跨插件通道抽成纯数据
 * 契约（`scene-mesh.ts`，零 three 依赖）与生命周期桥
 * （`viewport-service.ts`，只转发 provider 增删）。
 *
 * M0 只有"一个来源（CAD3D 实体）→ 一个消费者（未来的日照插件）"，但注册表
 * 与视口服务从一开始就按"先注册后 attach / 多来源合并"设计，M1 不需要改契约。
 */
export type {
  SceneMeshChange,
  SceneMeshChangeKind,
  SceneMeshEntry,
  SceneMeshRegistry,
  SceneMeshSnapshot,
  SceneMeshSource,
} from './scene-mesh.ts'

export { SCENE_MESH_CHANGE_KINDS, createSceneMeshRegistry } from './scene-mesh.ts'

export type { ViewportHostPort, ViewportService } from './viewport-service.ts'

export { createViewportService } from './viewport-service.ts'

/* ── 对象捕捉（osnap）通用内核 ─────────────────────────────────────────── */

export type {
  SnapCandidate,
  SnapCandidateSource,
  SnapHit,
  SnapKind,
  SnapPickOptions,
  SnapPoint,
  SnapPointer,
  SnapProject,
  SnapScreenPoint,
  SnapSettings,
  SnapViewportSize,
} from './snap.ts'

export {
  SNAP_DISTANCE_BAND_PX,
  SNAP_KINDS,
  SNAP_KIND_LABELS,
  SNAP_KIND_PRIORITY,
  SNAP_RADIUS_DEFAULT,
  SNAP_RADIUS_MAX,
  SNAP_RADIUS_MIN,
  createSnapSettings,
  isSnapKind,
  pickSnapCandidate,
  snapKindLabel,
  snapPointToGrid,
  snapRadius,
} from './snap.ts'

/** 包版本锚点；`src/boundary.test.ts` 钉住它与 `package.json` 一致。 */
export const BIO_VIEWPORT_VERSION = '0.1.11'
