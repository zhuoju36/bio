/**
 * `@building-in-one/bio-viewport` —— 三维视口内核（Phase 1：真实 three 宿主）。
 *
 * 主入口导出：
 *  - `createViewportHost` 与真实宿主类型（renderer / camera / controls /
 *    loop / resize / DPR / dispose / fit / zoomExtents）；
 *  - 基线契约类型（`ViewportHost` / `SceneProvider` / `PickProvider` /
 *    `OverlayProvider`）；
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

/** 包版本锚点；`src/boundary.test.ts` 钉住它与 `package.json` 一致。 */
export const BIO_VIEWPORT_VERSION = '0.1.1'
