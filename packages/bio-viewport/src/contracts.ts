/**
 * 三维视口内核的**公开契约**（Phase 0 只有类型与骨架，不含 three 实现）。
 *
 * 边界（见包 README 与 `docs/viewport-core-migration.md`）：
 *  - 本包运行时不 import `three`、`bio-ui`、任何 `bio-plugin-*` 或领域模型；
 *  - three 对象在契约里一律是 `unknown` 不透明句柄，避免把 three 的类型
 *    泄漏进公开 API，也避免现在就把 three 变成 peerDependency；
 *  - 唯一例外是拾取粗筛的 `PickBound.object`：它必须是 `Object3D` 句柄
 *    （调用方要保证 `matrixWorld` 新鲜），用 `import type` 引入、运行时不带 three；
 *  - 领域层（结构 / CAD3D）只实现 provider 契约，不反向依赖内核实现。
 *
 * 这些类型是 Phase 1 抽取 `ViewportHost` 时的**靶子**：先钉语义，再写实现。
 * 现在任何字段改名都还没有真实消费方，但契约测试（`src/fake-host.test.ts`）
 * 已经按这里的语义跑通，Phase 1 只替换实现、不重写测试口径。
 */

import type * as THREE from 'three'

import type { ProviderOwnership } from './provider-ownership.ts'

/** 不透明句柄：Phase 0 不把 three 类型带进公开 API。 */
export type ViewportScene = unknown
export type ViewportCamera = unknown
export type ViewportControls = unknown
export type ViewportObject = unknown

/** 单位适配入口：内核自己不换算，只把部署方声明的单位传给 provider。 */
export interface ViewportUnits {
  /** 长度单位（如 `m`、`mm`）。由宿主/领域层声明，内核不做单位推断。 */
  readonly length: string
  /** 可选：力/荷载单位（如 `kN`）。只做透传，内核不解释。 */
  readonly force?: string
}

/** 交互模式：Phase 1 起由 host 落成具体控制器；Phase 0 只钉取值。 */
export type ViewportInteractionMode = 'select' | 'gumball' | 'draw'

/** `INTERACTION_MODES` 的运行时镜像，给假 host / 契约测试做穷举校验。 */
export const INTERACTION_MODES: readonly ViewportInteractionMode[] = [
  'select',
  'gumball',
  'draw',
]

/** 拾取解析结果：领域层决定 `kind` 的取值，内核只当作不透明标签。 */
export interface ViewportSelectionItem {
  readonly kind: string
  readonly id: string | number
  /** 子对象 id（CAD 的面/边/控制点）；结构对象级拾取时省略。 */
  readonly subId?: string | number
}

/** 一次命中：位置/距离可选，因为 Phase 0 尚未定义射线口径。 */
export interface PickHit {
  readonly object: ViewportObject
  readonly point?: readonly [number, number, number]
  readonly distance?: number
  /**
   * 三角面索引（Phase 2 扩展，CAD 子对象拾取用）。
   *
   * 结构视口的构件是对象级命中，用不到它；CAD 的 B-rep 面 =
   * tessellate 的 `faceOfTriangle[faceIndex]`，没有这个字段时
   * `PickProvider.resolve()` 只能返回对象、拿不到面号。只有命中 `Mesh`
   * 且 three 给出 `faceIndex` 时存在。
   */
  readonly faceIndex?: number
}

/**
 * 选择集合并方式（Phase 2）：与结构/ CAD 现有修饰键语义一一对应。
 *
 *  - `replace`：无修饰键——新集合就是本次候选；
 *  - `add`：Shift——保留旧集合并追加；
 *  - `toggle`：Ctrl/Meta——逐项翻转。
 */
export type SelectionMode = 'replace' | 'add' | 'toggle'

/** `SELECTION_MODES` 的运行时镜像（假 host / 契约测试做穷举校验）。 */
export const SELECTION_MODES: readonly SelectionMode[] = ['replace', 'add', 'toggle']

/**
 * 选择变化的**来源**（Phase 2）：内核只做标签，不解释语义。
 *
 * 诊断/验收据此证明"点选、框选、模型树、命令、清空"走的是同一条选择管线。
 */
export type SelectionSource =
  | 'pointer'
  | 'box'
  | 'tree'
  | 'command'
  | 'keyboard'
  | 'api'
  | 'store'

/** `SELECTION_SOURCES` 的运行时镜像。 */
export const SELECTION_SOURCES: readonly SelectionSource[] = [
  'pointer',
  'box',
  'tree',
  'command',
  'keyboard',
  'api',
  'store',
]

/**
 * 一次选择变化（Phase 2 契约）。
 *
 * `selected` 是变化后的完整集合（顺序 = 加入顺序，主选中见 `primary`）；
 * `added` / `removed` 是相对上一次的差集；`filtered` 是因隐藏/不可用被丢弃的
 * 候选数量（>0 时说明"点了但选不上"，验收据此证明隐藏过滤真的生效）。
 */
export interface SelectionChange {
  readonly selected: readonly ViewportSelectionItem[]
  readonly added: readonly ViewportSelectionItem[]
  readonly removed: readonly ViewportSelectionItem[]
  readonly primary: ViewportSelectionItem | null
  readonly mode: SelectionMode
  readonly source: SelectionSource
  /** 被可选性过滤丢弃的候选数量。 */
  readonly filtered: number
  /** 单调递增；只有集合真的变了才 +1。 */
  readonly revision: number
}

/** 场景 provider 每次 build 拿到的上下文。 */
export interface SceneProviderContext {
  readonly scene: ViewportScene
  readonly units: ViewportUnits
  /**
   * **对象所有权作用域**（Phase 5）：provider 把自己建的组/几何/材质/贴图
   * 登记进来，宿主在移除该 provider 或销毁时按登记倒序统一释放。
   *
   * 与 `provider.dispose()` 的分工：`dispose()` 负责领域语义上的清理
   * （摘组、停观察者、清缓存），`ownership` 负责"释放资源"的兜底。
   * 同一对象重复登记只算一次，避免宿主与 provider 双释放同一份几何。
   */
  readonly ownership: ProviderOwnership
  /** 声明下一帧需要绘制（幂等；与 `RealViewportHost.requestRender()` 同语义）。 */
  requestRender(): void
}

/** 场景变更通知：`kind` 由内核定义，`detail` 由领域层解释。 */
export interface SceneChange {
  readonly kind: string
  readonly detail?: unknown
}

/**
 * 场景 provider：把自己那部分三维对象建进宿主场景。
 *
 * 生命周期：`build()` 在注册后由宿主调用一次；`update()` 可选；`dispose()`
 * 在移除或宿主销毁时调用一次（宿主保证不重复调用）。
 */
export interface SceneProvider {
  readonly id: string
  build(context: SceneProviderContext): void
  update?(change: SceneChange): void
  dispose(): void
}

/**
 * 拾取 AABB 粗筛：一个可拾取对象的**世界坐标**包围盒。
 *
 * 为什么需要（P 拾取性能）：BIM 63 个合并 mesh / 242 万三角形一次点选要
 * 230 ms，CAD 上千体同样全量 raycast。内核先用射线 × AABB（`Ray.intersectBox`）
 * 把候选压到"射线真的穿过包围盒"的少数对象，再只对它们做三角形求交。
 *
 * 口径（provider 负责）：
 *  - `min` / `max` 是世界坐标，且 `min ≤ max`；`object.matrixWorld` 必须已由
 *    调用方（渲染循环 / 领域层）更新到当前帧；
 *  - **隐藏对象不返回**（与 `pickables()` 同一可见性口径）；
 *  - `bounds()` 覆盖的对象集合必须是 `pickables()` 的子集；两者顺序一致，
 *    这样粗筛不会改变"同距离时先到先得"的命中顺序。
 *
 * 边界例外：这是契约里唯一出现 three 类型的地方（`Object3D` 句柄）；
 * 仍然是 `import type`，不会把 three 带进运行时依赖。
 */
export interface PickBound {
  readonly object: THREE.Object3D
  readonly min: readonly [number, number, number]
  readonly max: readonly [number, number, number]
}

/**
 * 拾取 provider：只声明自己的可拾取对象与命中解析，**不共享** resolve 实现。
 *
 * 结构（对象级）与 CAD（对象 + 子对象）语义不同，所以内核逐个 provider
 * 询问，而不是做一个跨专业的通用 resolve。
 *
 * 生命周期（Phase 5）：`pickables()` 每次拾取时实时调用，provider 不应缓存
 * 失效引用；`update()` 是可选的变更通知（避免 provider 自己订阅领域 store）；
 * `dispose()` 可选，宿主移除/销毁时调用一次（内核不假设拾取没有资源）。
 */
export interface PickProvider {
  readonly id: string
  pickables(): readonly ViewportObject[]
  resolve(hit: PickHit): ViewportSelectionItem | null
  /**
   * 可选：拾取 AABB 粗筛（见 `PickBound`）。
   *
   * 不提供时内核保持旧路径（对 `pickables()` 全量 `intersectObjects`），
   * 完全向后兼容；提供时内核**只**对射线穿过的包围盒对象求交，
   * `pickables()` 不再参与该 provider 的这次拾取。
   */
  bounds?(): readonly PickBound[]
  /** 场景变更广播（与 `SceneProvider.update` 同一个 `SceneChange`）。 */
  update?(change: SceneChange): void
  /** 可选释放；宿主保证最多调用一次。 */
  dispose?(): void
}

/** Overlay provider 每次渲染拿到的只读上下文。 */
export interface OverlayRenderContext {
  readonly camera: ViewportCamera
  readonly width: number
  readonly height: number
  readonly pixelRatio: number
  readonly units: ViewportUnits
  readonly interactionMode: ViewportInteractionMode
}

/** Overlay provider 注册（attach）时拿到的上下文。 */
export interface OverlayProviderContext {
  readonly scene: ViewportScene
  readonly camera: ViewportCamera
  readonly units: ViewportUnits
  /** 与 `SceneProviderContext.ownership` 同一语义：自有 DOM/资源的兜底释放。 */
  readonly ownership: ProviderOwnership
  /** 声明下一帧需要绘制。 */
  requestRender(): void
}

/**
 * 覆盖层 provider（色条 / HUD / 绘制预览 / 捕捉提示）。
 *
 * 生命周期：`attach()`（可选）在注册时调用一次，用来建 DOM/资源并登记到
 * `ownership`；`render()` 在**真正 draw 之后**按帧调用；`update()`（可选）
 * 接收场景变更（例如结果数据变了 → 让色条下次 render 重画）；`dispose()`
 * 在移除或宿主销毁时调用一次（宿主保证不重复调用）。
 */
export interface OverlayProvider {
  readonly id: string
  attach?(context: OverlayProviderContext): void
  update?(change: SceneChange): void
  render(context: OverlayRenderContext): void
  dispose(): void
}

/**
 * 宿主选项里与**领域回调 / 渲染器参数**相关的公共部分（真实 host 与假 host 共用）。
 *
 * Phase 1 的真实 host 只保存这些回调，拾取（Phase 2）才会真正调用；
 * 把它们留在契约里是为了让两代宿主对同一个配置对象有相同理解。
 */
export interface ViewportHostOptionBase {
  /** DOM 容器；契约层用 `unknown`，真实 host 会解析成 `HTMLElement`。 */
  readonly container: unknown
  readonly rendererOptions?: Readonly<Record<string, unknown>>
  /** 点选/取消点选回调；`selection` 为解析结果，未命中为 `null`。 */
  readonly onPick?: (
    hit: PickHit | null,
    selection: ViewportSelectionItem | null,
  ) => void
  readonly onHover?: (hit: PickHit | null) => void
  readonly onSelectionChange?: (
    selection: readonly ViewportSelectionItem[],
  ) => void
}

/** 创建视口宿主的选项（Phase 1 的实现入口；Phase 0 只用于假 host）。 */
export interface ViewportHostOptions extends ViewportHostOptionBase {
  readonly units: ViewportUnits
}

/**
 * 视口宿主：renderer / scene / camera / controls / 渲染循环 / dispose 的唯一
 * 拥有者。领域层只通过 provider 注册与这个接口交互。
 *
 * Phase 5 起宿主还负责：
 *  - 为每个 provider 建独立的**所有权作用域**，移除/销毁时按倒序释放；
 *  - `dispatchSceneChange()` 按**注册顺序**把一次场景变更广播给所有 provider
 *    （同一 change 只广播一次，provider 自己决定要不要合并重建）；
 *  - 暴露三类 provider 的 id 快照，供诊断/验收证明"领域内容真的注册进来了"。
 */
export interface ViewportHost {
  readonly scene: ViewportScene
  readonly camera: ViewportCamera
  readonly controls: ViewportControls
  readonly interactionMode: ViewportInteractionMode
  /** 已注册场景 provider 的 id，按注册顺序。 */
  readonly sceneProviderIds: readonly string[]
  /** 已注册拾取 provider 的 id，按注册顺序。 */
  readonly pickProviderIds: readonly string[]
  /** 已注册覆盖层 provider 的 id，按注册顺序。 */
  readonly overlayProviderIds: readonly string[]
  addSceneProvider(provider: SceneProvider): void
  /** 未注册过的 id 是 no-op（与"重复注册抛错"不对称，见 README）。 */
  removeSceneProvider(id: string): void
  addPickProvider(provider: PickProvider): void
  removePickProvider(id: string): void
  addOverlayProvider(provider: OverlayProvider): void
  removeOverlayProvider(id: string): void
  /**
   * 广播一次场景变更：按注册顺序调用 scene/overlay/pick provider 的 `update?()`，
   * 然后请求下一帧。没有 `update` 的 provider 不会被调用。
   */
  dispatchSceneChange(change: SceneChange): void
  setInteractionMode(mode: ViewportInteractionMode): void
  /** 缩放到全部可见对象（Phase 1 由 camera/fit 实现）。 */
  fit(): void
  /** 幂等：第二次及以后调用不重复释放 provider。 */
  dispose(): void
}

/** provider 种类（错误信息与测试口径用）。 */
export type ProviderKind = 'scene' | 'pick' | 'overlay'

/** 同一种 provider 注册了重复 id。 */
export class ProviderRegistrationError extends Error {
  readonly providerKind: ProviderKind
  readonly providerId: string

  constructor(providerKind: ProviderKind, providerId: string, message: string) {
    super(message)
    this.name = 'ProviderRegistrationError'
    this.providerKind = providerKind
    this.providerId = providerId
  }
}

/** 宿主已销毁后仍尝试注册 provider / 切换交互模式。 */
export class ViewportDisposedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ViewportDisposedError'
  }
}

/** 交互模式不是 `ViewportInteractionMode` 的合法取值。 */
export class ViewportInteractionModeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ViewportInteractionModeError'
  }
}
