/**
 * 契约测试入口（只给测试/验收用，不属于运行时代码路径）。
 *
 * `@building-in-one/bio-viewport/testing` 是包 `exports` 里的公开子路径，
 * 不是内部文件路径：Phase 1 之后它仍然保留，用来对真实 host 跑同一套契约。
 */

export { createFakeViewportHost, EMPTY_SELECTION } from './fake-host.ts'
export type { FakeViewportHost } from './fake-host.ts'

/** Phase 4：色条/浮层单测用的最小 DOM 替身（无 jsdom 依赖）。 */
export {
  FakeDocument,
  FakeElement,
  FakeStyle,
  createFakeDocument,
  fakeStyleValue,
} from './fake-dom.ts'

export {
  INTERACTION_MODES,
  ProviderRegistrationError,
  ViewportDisposedError,
  ViewportInteractionModeError,
} from '../contracts.ts'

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
} from '../contracts.ts'
