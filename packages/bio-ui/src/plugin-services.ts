/**
 * 客户端插件的**跨插件只读服务注册表**（[ADR-0065](../../../docs/adr/0065-arch-scheme-site-planning.md) §2）。
 *
 * 为什么需要这一层：`ClientPluginApi` 一直是宿主 → 插件的**单向** facade
 * （面板、功能区、工具、视口），插件之间没有依赖注入图。场地插件要把它持有的
 * `SiteContext` 交给日照 / 指标插件，而消费者又不能 `import` 场地插件的实现
 * （ADR-0065 §理由 3），所以需要一个两侧都只依赖字符串 id 的发布/订阅面。
 *
 * 口径：
 *
 *  - **id 必须带命名空间与主版本**：`<plugin>.<name>.v<major>`，例如
 *    `site.context.v1`。主版本变化表示做了不兼容修改，消费者应当自己决定
 *    回退（`get` 返回 `undefined`），而不是被静默喂一个不兼容对象；
 *  - **重复发布默认抛错**：同一 id 同时只能有一个提供方。跨插件静默覆盖会让
 *    "到底是谁的值"变成不可诊断的运行时问题；要换提供方必须先撤销；
 *  - **撤销幂等**：同一个撤销函数调用多次只有第一次生效，订阅方只收到一次
 *    `undefined`；
 *  - **监听方抛错隔离**：一个监听方炸掉不影响其它监听方，也不影响发布方。
 *
 * 纯 TS：不依赖 DOM、three、宿主实现。宿主在 `app.js` 里建一个实例挂到
 * `ClientPluginApi.services` 上；旧宿主可以没有该字段，插件必须按可选处理。
 */

/** 一个已发布服务的订阅回调；撤销后用 `undefined` 通知。 */
export type PluginServiceListener<T> = (value: T | undefined) => void

/**
 * 跨插件只读服务注册表。
 *
 * 由宿主创建（`createPluginServices()`）并挂到 `ClientPluginApi.services`；
 * 插件只拿这个接口，不感知宿主实现。
 */
export interface PluginServices {
  /**
   * 发布一个只读服务；同 id 重复发布会**抛错**（不静默覆盖）。返回撤销（幂等）。
   *
   * `id` 必须匹配 `<plugin>.<name>.v<major>`，否则抛错——格式校验在入口做，
   * 而不是等消费者 `get` 不到时才发现拼错。
   */
  provide<T>(id: string, value: T): () => void
  /** 取服务；没有返回 `undefined`。 */
  get<T>(id: string): T | undefined
  /**
   * 订阅某 id 的发布/撤销；返回退订。订阅时若已存在，**立即回调一次**当前值。
   */
  subscribe<T>(id: string, listener: PluginServiceListener<T>): () => void
  /** 当前已发布的 id（诊断用，排序后）。 */
  ids(): readonly string[]
}

/**
 * 服务 id：`<plugin>.<name>.v<major>`。
 *
 * 段只允许小写字母开头的小写字母/数字/连字符：id 会出现在日志、验收脚本与
 * 未来的工具名里，大小写混用会让"同一个服务"出现两种写法。主版本不接受前导
 * 零（`v01` 与 `v1` 不是同一个 id 的两种写法，而是拼写错误）。
 */
const SERVICE_ID_PATTERN = /^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*\.v(?:0|[1-9][0-9]*)$/

/** id 是否满足 `<plugin>.<name>.v<major>`。 */
export function isPluginServiceId(id: string): boolean {
  return typeof id === 'string' && SERVICE_ID_PATTERN.test(id)
}

/** 校验 id；不合法直接抛，消息里带上正确形状（便于开发期定位）。 */
function assertServiceId(id: string): void {
  if (!isPluginServiceId(id)) {
    throw new TypeError(
      `插件服务 id 非法：${String(id)}。` +
        '要求 <plugin>.<name>.v<major>（小写字母/数字/连字符），例如 site.context.v1。',
    )
  }
}

/**
 * 建一个服务注册表。宿主只需建一次并挂在 facade 上（与视口服务同口径）。
 */
export function createPluginServices(): PluginServices {
  /** 当前发布值。`undefined` 不是合法发布值，所以存在性只看 key。 */
  const values = new Map<string, unknown>()
  /** id → 监听方集合；退订与撤销都从这里摘。 */
  const listeners = new Map<string, Set<PluginServiceListener<unknown>>>()

  function notify(id: string, value: unknown): void {
    const set = listeners.get(id)
    if (set === undefined || set.size === 0) return
    // 快照遍历：监听方在回调里退订/订阅不能影响本轮派发。
    for (const listener of [...set]) {
      try {
        listener(value)
      } catch (error) {
        // 一个监听方抛错不能打断其它监听方，也不能让 provide/撤销把异常
        // 抛回发布方（发布方无法处理别人的 bug）。
        console.error(`[bio-ui] 插件服务 ${id} 的监听方抛错：`, error)
      }
    }
  }

  return {
    provide<T>(id: string, value: T): () => void {
      assertServiceId(id)
      if (value === undefined) {
        throw new TypeError(`插件服务 ${id} 的发布值不能是 undefined；撤销请用返回的函数。`)
      }
      if (values.has(id)) {
        throw new Error(
          `插件服务 id 已被占用：${id}。` +
            '同一 id 不能重复发布（跨插件不静默覆盖）；要替换请先撤销旧服务。',
        )
      }
      values.set(id, value)
      notify(id, value)

      let revoked = false
      return () => {
        if (revoked) return
        revoked = true
        // 只有"当前这个值仍是本提供方发布的"才删除：撤销旧服务不能误删
        // 之后由别的插件用同一 id 重新发布的值。
        if (values.get(id) === value) {
          values.delete(id)
          notify(id, undefined)
        }
      }
    },

    get<T>(id: string): T | undefined {
      return values.get(id) as T | undefined
    },

    subscribe<T>(id: string, listener: PluginServiceListener<T>): () => void {
      assertServiceId(id)
      if (typeof listener !== 'function') {
        throw new TypeError(`插件服务 ${id} 的订阅回调必须是函数。`)
      }
      let set = listeners.get(id)
      if (set === undefined) {
        set = new Set()
        listeners.set(id, set)
      }
      set.add(listener as PluginServiceListener<unknown>)
      // 订阅时已存在 → 立即回调一次当前值（消费者不用"先 get 再 subscribe"
      // 两段式，避免在两步之间错过一次发布）。
      if (values.has(id)) {
        try {
          listener(values.get(id) as T)
        } catch (error) {
          console.error(`[bio-ui] 插件服务 ${id} 的监听方抛错：`, error)
        }
      }
      let closed = false
      return () => {
        if (closed) return
        closed = true
        const current = listeners.get(id)
        if (current === undefined) return
        current.delete(listener as PluginServiceListener<unknown>)
        if (current.size === 0) listeners.delete(id)
      }
    },

    ids(): readonly string[] {
      return [...values.keys()].sort()
    },
  }
}
