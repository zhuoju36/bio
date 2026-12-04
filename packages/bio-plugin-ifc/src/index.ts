/**
 * `@building-in-one/bio-plugin-ifc` —— IFC 只读查看的**宿主插件**。
 *
 * ## 职责边界（ADR-0058 §2）
 *
 *  - 在 `ctx.ifc` 上提供 {@link IfcViewerService}：一次一个会话、打开/读取/关闭；
 *  - 解析在 Node 侧的 `bio-ifc-webifc`（WASM），浏览器只拿几何 chunk 与属性；
 *  - **不优化模型**：不做编辑、不写文档、不派生分析模型；
 *  - 不注册面板/Ribbon（那是 `bio-plugin-bim` 客户端的事），也不 import three。
 *
 * ## 为什么服务不是 cordis `Service` 子类
 *
 * 它没有依赖注入需求（解析器在构造时确定），包装成 `Service` 只会让类在
 * cordis 代理下多一层 `this` 语义。用 `ctx.provide('ifc', service)` 把生命周期
 * 挂在插件 fiber 上（与 `bio-plugin-viewport` 的 `ctx.provide('viewport3d', …)`
 * 同一写法），`ctx.effect` 保证切换 profile 时释放 WASM 模型。
 *
 * ## HTTP 路由在哪
 *
 * 本包只导出纯函数 `handleIfcApi()`（`http.ts`），由 demo server 在
 * `/api/ifc/*` 分派。这样插件本身不耦合 Node HTTP 实现，路由契约也能在
 * 单测里直接跑（见 `src/http.test.ts`）。
 */

import type { Context } from '@building-in-one/bio-sdk'

import { IfcViewerService } from './service.ts'
import type { IfcViewerServiceOptions } from './service.ts'

export * from './service.ts'
export * from './http.ts'
export * from './geometry.ts'
export * from './geometry-workers.ts'
export * from './merged-geometry.ts'

/** 插件 id，与 profile 清单、客户端静态目录 `/plugins/<id>/` 一致。 */
export const IFC_PLUGIN_ID = 'bio-plugin-ifc'

/** 本插件对宿主声明的 capability 清单（只读）。 */
export const IFC_PLUGIN_CAPABILITIES: readonly string[] = Object.freeze([
  /** 读摘要/树/构件/属性。 */
  'ifc.read',
  /** 读几何 chunk（与 read 分开是因为它是大载荷、可独立限流/禁用）。 */
  'ifc.geometry',
])

/** `provides` 槽位名：其它插件通过 `inject: ['ifc']` 使用。 */
export const IFC_SERVICE_NAME = 'ifc'

/** 插件配置（来自 profile manifest 的 `config`，必须是可序列化值）。 */
export interface IfcPluginConfig {
  /**
   * 单文件字节上限；缺省 512 MiB。
   *
   * 放在配置里而不是硬编码：部署方可能只允许查看小于某个尺寸的模型，
   * 或者反过来为大型项目放大上限。超限返回 400，不会先去分配内存。
   */
  readonly maxFileBytes?: number
  /**
   * 磁盘几何缓存目录（M3-P）；缺省 `${BIO_DATA_DIR:-<tmp>}/ifc-cache`。
   *
   * 命中缓存时二次打开不再启动 web-ifc（148.5 MiB 实测 <3 s）。默认目录
   * 刻意不落在仓库里：缓存是由内容派生的可再生成数据，不属于源代码。
   */
  readonly cacheDir?: string
  /**
   * 几何 Worker 数（M3-L）；缺省自适应。
   *
   * 缺省规则（`geometry-workers.ts`）：50 MiB 以下恒为 1；否则
   * `min(4, max(1, floor(cpus / 4)))`，可用内存不足时再自动降级。
   * `0`/`1` = 单 Worker（与 M2 行为完全一致）；`n > 1` = `min(n, 4)`
   * （实测 N=6 比 N=4 更慢，所以硬上限是 4）。
   */
  readonly geometryWorkers?: number
}

export interface IfcPluginComponent {
  readonly id: string
  readonly provides: readonly string[]
  readonly capabilities: readonly string[]
  apply(ctx: Context, config?: IfcPluginConfig): void
}

/**
 * 最小 cordis 组件：只 provide 一个服务。
 *
 * `apply` 不 await 任何东西（解析器的 WASM 在第一次 open 时才初始化），
 * 因此插件装配本身不会拖慢首屏；WASM 环境坏了会在第一次打开时以可读错误
 * 返回，而不是让整个 profile 起不来。
 */
const plugin: IfcPluginComponent = {
  id: IFC_PLUGIN_ID,
  provides: [IFC_SERVICE_NAME],
  capabilities: IFC_PLUGIN_CAPABILITIES,
  apply(ctx: Context, config: IfcPluginConfig = {}): void {
    const options: IfcViewerServiceOptions = {
      ...(config.maxFileBytes === undefined ? {} : { maxFileBytes: config.maxFileBytes }),
      ...(config.cacheDir === undefined ? {} : { cacheDir: config.cacheDir }),
      ...(config.geometryWorkers === undefined ? {} : { geometryWorkers: config.geometryWorkers }),
    }
    const service = new IfcViewerService(options)
    ctx.provide(IFC_SERVICE_NAME, service)
    // 切换 profile / 热重载时释放 WASM 模型槽位；否则反复切换会累积模型。
    ctx.effect(() => () => service.dispose())
  },
}

export default plugin

declare module 'cordis' {
  interface Context {
    /** IFC 只读会话服务（由 bio-plugin-ifc 提供）。 */
    ifc: IfcViewerService
  }
}
