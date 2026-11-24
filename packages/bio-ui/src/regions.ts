import { normalizeNamespacedId } from './namespace.ts'
import type { RegionContribution } from './types.ts'

/**
 * 区域（region）注册表：**组合点**的时序与卸载。
 *
 * 组合点的难点不在渲染，在**次序**：宿主面板与贡献插件谁先加载是没有保证的。
 * 本注册表把这件事收成三条规则：
 *
 *  1. 贡献先注册 → 进待挂队列；宿主调用 `region(name)` 声明区域时立刻挂载；
 *  2. 宿主先声明 → 贡献注册时立刻挂进去（按 order 插到正确位置）；
 *  3. 宿主卸载 → 区域内贡献全部卸载并清空容器，但**贡献本身仍注册着**，
 *     宿主再挂回来时它们会重新出现。
 *
 * 此外，宿主通过 `setData()` 通知数据变化时，注册表会**重挂**该区域内的贡献：
 * `RegionContribution.render` 只拿到一次 `RegionContext`，没有"更新"回调，
 * 重挂是唯一能把新数据送进去的方式（契约写在 `types.ts` 的
 * `RegionContribution` 注释里，贡献者不要依赖内部 DOM 状态）。
 *
 * 注册表不碰全局 `document`：容器由 `createContainer` 注入，所以可以在
 * Node 里用替身测试完整的挂载时序。
 */

import { t } from './i18n.ts'

/** 区域宿主的状态（由外壳面板在 `mount` 时提供）。 */
export interface RegionHostState {
  readonly workspaceId: string | null
  readonly data: unknown
}

/** 已挂载的一条贡献。 */
interface MountedContribution {
  readonly element: HTMLElement
  unmount: () => void
}

/** 一个正在被某个面板使用的区域。 */
interface LiveRegion {
  readonly name: string
  readonly owner: string
  readonly container: HTMLElement
  readonly mounted: Map<string, MountedContribution>
  workspaceId: string | null
  data: unknown
}

/** 构造选项。 */
export interface RegionRegistryOptions {
  /** 创建容器元素（浏览器里是 `document.createElement('div')`）。 */
  readonly createContainer: () => HTMLElement
  /** 告警回调（默认 `console.warn`）。 */
  readonly warn?: (message: string) => void
  /** 贡献渲染/卸载失败时的回调（默认 `console.error`）。 */
  readonly onError?: (message: string, error: unknown) => void
}

/** 缺省排序权重；与面板排序一致。 */
const DEFAULT_ORDER = 100
const NOOP = (): void => {}

/** 贡献排序：order 小的在前，同 order 按 id 字典序（保证可复现）。 */
function compareContributions(a: RegionContribution, b: RegionContribution): number {
  return (a.order ?? DEFAULT_ORDER) - (b.order ?? DEFAULT_ORDER) || a.id.localeCompare(b.id)
}

/** 区域注册表。 */
export class RegionRegistry {
  private readonly options: RegionRegistryOptions
  private readonly contributions = new Map<string, RegionContribution>()
  private readonly live = new Map<string, LiveRegion>()

  constructor(options: RegionRegistryOptions) {
    this.options = options
  }

  /**
   * 注册贡献。
   *
   * @throws id 非法/重复、`to` 为空时抛错（都是插件代码写错，越早暴露越好）。
   */
  register(contribution: RegionContribution): () => void {
    const id = normalizeNamespacedId(contribution.id, {
      kind: t('bio-ui.regions.1'),
      warn: this.warn,
    })
    if (typeof contribution.to !== 'string' || contribution.to.trim() === '') {
      throw new Error(t('bio-ui.regions.2', { p0: String(id) }))
    }
    if (this.contributions.has(id)) {
      throw new Error(t('bio-ui.regions.3', { p0: String(id) }))
    }

    const normalized: RegionContribution =
      id === contribution.id ? contribution : { ...contribution, id }
    this.contributions.set(id, normalized)

    // 宿主可能已经先声明了区域：立刻挂进去（含 order 插入）
    for (const region of this.live.values()) {
      if (region.name === normalized.to) this.attach(region, normalized)
    }

    return () => {
      if (!this.contributions.has(id)) return
      this.contributions.delete(id)
      for (const region of this.live.values()) this.detach(region, id)
    }
  }

  /**
   * 宿主面板声明/获取区域容器。
   *
   * 同一区域重复声明（同一个宿主）返回同一个容器；被另一个宿主重复声明抛错——
   * 区域名冲突会让贡献挂到错误的面板上，必须显式失败。
   */
  declare(name: string, owner: string, state: RegionHostState): HTMLElement {
    if (typeof name !== 'string' || name.trim() === '') {
      throw new Error(t('bio-ui.regions.4', { p0: String(owner) }))
    }
    const existing = this.live.get(name)
    if (existing !== undefined) {
      if (existing.owner !== owner) {
        throw new Error(t('bio-ui.regions.5', { p0: String(name), p1: String(existing.owner), p2: String(owner) }))
      }
      return existing.container
    }

    const container = this.options.createContainer()
    container.className = 'bio-region'
    container.dataset['region'] = name
    const region: LiveRegion = {
      name,
      owner,
      container,
      mounted: new Map(),
      workspaceId: state.workspaceId,
      data: state.data,
    }
    this.live.set(name, region)
    for (const contribution of this.sorted(name)) this.attach(region, contribution)
    return container
  }

  /**
   * 宿主数据变化：重挂该宿主所有区域的贡献，把新 data 送进 `render`。
   *
   * 宿主没有区域、或已经卸载时是空操作。
   */
  setData(owner: string, data: unknown): void {
    for (const region of this.live.values()) {
      if (region.owner !== owner) continue
      region.data = data
      this.remount(region)
    }
  }

  /**
   * 卸载某宿主声明的全部区域（宿主面板被切走/注销时调用）。
   *
   * 贡献注册**不受影响**：宿主再挂回来时它们会被重新挂载。
   */
  releaseOwner(owner: string): void {
    for (const [name, region] of [...this.live.entries()]) {
      if (region.owner !== owner) continue
      for (const mounted of region.mounted.values()) {
        this.safeUnmount(mounted)
        mounted.element.remove()
      }
      region.mounted.clear()
      region.container.remove()
      this.live.delete(name)
    }
  }

  /** 某区域是否正被宿主使用。 */
  isLive(name: string): boolean {
    return this.live.has(name)
  }

  /** 当前被声明的区域名（用于诊断/测试）。 */
  liveRegionNames(): readonly string[] {
    return [...this.live.keys()]
  }

  /**
   * 某区域里已挂载的贡献 id（按 **DOM 顺序**，用于测试与诊断）。
   *
   * 不能直接读 `region.mounted.keys()`：Map 的插入顺序不等于视觉顺序
   * （后注册的低 order 贡献是 insertBefore 插进去的）。
   */
  mountedIds(name: string): readonly string[] {
    const region = this.live.get(name)
    if (region === undefined) return []
    // 容器的子元素都是本注册表创建的 div，断言为 HTMLElement 是安全的（dataset 只在 HTMLElement 上）
    return [...region.container.children].map(
      (element) => (element as HTMLElement).dataset['contribution'] ?? '',
    )
  }

  /** 已注册（不区分是否挂载）的贡献 id。 */
  registeredIds(): readonly string[] {
    return [...this.contributions.keys()]
  }

  // ── 内部 ────────────────────────────────────────────────────

  private warn = (message: string): void => {
    ;(this.options.warn ?? ((text: string) => console.warn(text)))(message)
  }

  private reportError = (message: string, error: unknown): void => {
    ;(this.options.onError ?? ((text: string, cause: unknown) => console.error(text, cause)))(
      message,
      error,
    )
  }

  /** 目标区域的全部贡献，已排序。 */
  private sorted(name: string): RegionContribution[] {
    return [...this.contributions.values()]
      .filter((contribution) => contribution.to === name)
      .sort(compareContributions)
  }

  private attach(region: LiveRegion, contribution: RegionContribution): void {
    if (region.mounted.has(contribution.id)) return

    const element = this.options.createContainer()
    element.className = 'bio-region-item'
    element.dataset['contribution'] = contribution.id

    // 插到第一个"应排在我后面"的已挂载贡献之前，保持 order 稳定
    const next = this.sorted(region.name).find(
      (candidate) =>
        candidate.id !== contribution.id &&
        region.mounted.has(candidate.id) &&
        compareContributions(candidate, contribution) > 0,
    )
    const nextElement = next === undefined ? undefined : region.mounted.get(next.id)?.element
    if (nextElement === undefined) region.container.append(element)
    else region.container.insertBefore(element, nextElement)

    const mounted: MountedContribution = { element, unmount: NOOP }
    region.mounted.set(contribution.id, mounted)

    try {
      const unmount = contribution.render(element, {
        workspaceId: region.workspaceId,
        data: region.data,
      })
      // 插件是 JS：返回值可能不是函数。契约要求返回卸载函数，这里兜底成 no-op，
      // 而不是让宿主面板因为一个漏写 return 的贡献而挂载失败。
      mounted.unmount = typeof unmount === 'function' ? unmount : NOOP
    } catch (error) {
      // 单个贡献渲染失败不该拖垮宿主面板：留一条可见的错误占位，继续挂其余贡献
      element.textContent = t('bio-ui.regions.6', { p0: String(contribution.id), p1: String(String(error)) })
      this.reportError(t('bio-ui.regions.7', { p0: String(contribution.id) }), error)
    }
  }

  /** 卸载并重挂：把新 data 送进贡献的 render。 */
  private remount(region: LiveRegion): void {
    for (const mounted of region.mounted.values()) {
      this.safeUnmount(mounted)
      mounted.element.remove()
    }
    region.mounted.clear()
    for (const contribution of this.sorted(region.name)) this.attach(region, contribution)
  }

  private detach(region: LiveRegion, contributionId: string): void {
    const mounted = region.mounted.get(contributionId)
    if (mounted === undefined) return
    region.mounted.delete(contributionId)
    this.safeUnmount(mounted)
    mounted.element.remove()
  }

  private safeUnmount(mounted: MountedContribution): void {
    try {
      mounted.unmount()
    } catch (error) {
      this.reportError(t('bio-ui.regions.8'), error)
    }
  }
}
