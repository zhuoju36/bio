/**
 * `@building-in-one/bio-viewport` —— 三维视口内核（Phase 0 契约骨架）。
 *
 * 当前入口**只导出类型与版本号**：
 *  - 还没有 `createViewportHost` 实现（Phase 1 才抽取 renderer/camera/loop）；
 *  - 不 import `three`，也没有 three peerDependency；
 *  - 不 import `bio-ui`、任何 `bio-plugin-*` 或领域模型。
 *
 * 契约测试用的假宿主在 `@building-in-one/bio-viewport/testing`。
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
  ViewportHostOptions,
  ViewportInteractionMode,
  ViewportObject,
  ViewportScene,
  ViewportSelectionItem,
  ViewportUnits,
} from './contracts.ts'

/** 包版本锚点；`src/boundary.test.ts` 钉住它与 `package.json` 一致。 */
export const BIO_VIEWPORT_VERSION = '0.1.1'
