/**
 * `@building-in-one/bio-viewport` —— 三维视口内核（Phase 2：宿主 + 拾取/选择）。
 *
 * 主入口导出：
 *  - `createViewportHost` 与真实宿主类型（renderer / camera / controls /
 *    loop / resize / DPR / dispose / fit / zoomExtents）；
 *  - 基线契约类型（`ViewportHost` / `SceneProvider` / `PickProvider` /
 *    `OverlayProvider` / `SelectionChange`）；
 *  - Phase 2 拾取内核（`Picker` / 屏幕空间索引 / 框选几何）；
 *  - Phase 2 选择集与可见/锁定过滤（`SelectionStore` / `SelectionGate`）；
 *  - 契约错误类（重复 provider id、已销毁、非法交互模式）。
 *
 * 边界：本包是内核，不 import `bio-ui`、任何 `bio-plugin-*` 或领域模型；
 * three 是 peerDependency，只在宿主实现里使用。契约测试用的假宿主仍在
 * `@building-in-one/bio-viewport/testing`。
 */

export type {
  OverlayProvider,
  OverlayRenderContext,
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

/* ── Phase 2：picker / selection / hidden filter ───────────────────────── */

export type {
  BoxSelectFilter,
  PickerOptions,
  PickerProviderHit,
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

/** 包版本锚点；`src/boundary.test.ts` 钉住它与 `package.json` 一致。 */
export const BIO_VIEWPORT_VERSION = '0.1.1'
