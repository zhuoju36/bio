/**
 * `@building-in-one/bio-plugin-ifc` —— IFC 只读查看的**宿主插件**。
 *
 * ## 职责边界（ADR-0058 §2）
 *
 *  - 在 `ctx.ifc` 上提供 {@link IfcViewerService}：一次一个会话、打开/读取/关闭；
 *  - 在 `ctx.ifcLinks` 上提供 {@link IfcLinkRegistry}：多 IFC 链接（M1，懒打开
 *    + LRU 上限），HTTP 侧由 `?link=<lnk-N>` 选择会话；
 *  - `bim-project` 项目文档的保存 / 打开 / 探测（`project.ts`，M1）；
 *  - 解析在 Node 侧的 `bio-ifc-webifc`（WASM），浏览器只拿几何 chunk 与属性；
 *  - **不优化模型**：不做编辑、不写文档（项目文档只存链接清单，不存模型）、
 *    不派生分析模型；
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
 * 本包只导出纯函数 `handleBimApi()` / `handleIfcApi()`（`http.ts`），由 demo
 * server 在 `/api/ifc/*` 与 `/api/bim/project/*` 分派。这样插件本身不耦合
 * Node HTTP 实现，路由契约也能在单测里直接跑（见 `src/http.test.ts`、
 * `src/http-links.test.ts`、`src/project.test.ts`）。
 */

import type { Context, Disposable, HttpRouteRegistry } from '@building-in-one/bio-sdk'

import { IFC_OPEN_BODY_LIMIT_BYTES, handleBimApi } from './http.ts'
import { IfcLinkRegistry } from './links.ts'
import { IfcViewerService } from './service.ts'
import type { IfcViewerServiceOptions } from './service.ts'

export * from './service.ts'
export * from './http.ts'
export * from './links.ts'
export * from './project.ts'
export * from './geometry.ts'
export * from './geometry-workers.ts'
export * from './merged-geometry.ts'
export * from './clash.ts'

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

/**
 * 多链接注册表槽位名（M1）。
 *
 * 与 `ctx.ifc` 分开而不是塞进服务对象：`IfcViewerService` 只承诺"一个会话"，
 * 多链接是宿主层的编排（链接 → 懒打开会话），两者的生命周期也不同。
 */
export const IFC_LINKS_SERVICE_NAME = 'ifcLinks'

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
  /**
   * 多链接同时保持的活跃 IFC 会话上限（缺省 3）。
   *
   * 一个 148 MiB 的 IFC 会话峰值 RSS 约 2.4 GB；超过上限时按 LRU 关闭
   * 最久未用的会话（记录保留，下次读取时重新打开）。
   */
  readonly maxActiveLinks?: number
}

export interface IfcPluginComponent {
  readonly id: string
  readonly provides: readonly string[]
  readonly capabilities: readonly string[]
  apply(ctx: Context, config?: IfcPluginConfig): void
}

/**
 * 最小 cordis 组件：提供默认会话服务 + 多链接注册表。
 *
 * `apply` 不 await 任何东西（解析器的 WASM 在第一次 open 时才初始化），
 * 因此插件装配本身不会拖慢首屏；WASM 环境坏了会在第一次打开时以可读错误
 * 返回，而不是让整个 profile 起不来。
 */
const plugin: IfcPluginComponent = {
  id: IFC_PLUGIN_ID,
  provides: [IFC_SERVICE_NAME, IFC_LINKS_SERVICE_NAME],
  capabilities: IFC_PLUGIN_CAPABILITIES,
  apply(ctx: Context, config: IfcPluginConfig = {}): void {
    const options: IfcViewerServiceOptions = {
      ...(config.maxFileBytes === undefined ? {} : { maxFileBytes: config.maxFileBytes }),
      ...(config.cacheDir === undefined ? {} : { cacheDir: config.cacheDir }),
      ...(config.geometryWorkers === undefined ? {} : { geometryWorkers: config.geometryWorkers }),
    }
    const service = new IfcViewerService(options)
    // 注册表用同一份会话选项创建每个链接的 IfcViewerService（缓存目录、Worker
    // 数、文件上限必须和默认会话一致，否则"同一个文件在链接里打不开"很难解释）。
    const links = new IfcLinkRegistry({
      ...(config.maxActiveLinks === undefined ? {} : { maxActiveSessions: config.maxActiveLinks }),
      serviceOptions: options,
    })
    ctx.provide(IFC_SERVICE_NAME, service)
    ctx.provide(IFC_LINKS_SERVICE_NAME, links)
    const disposables: Disposable[] = []
    const bio = ctx.get('bio') as { readonly http?: HttpRouteRegistry } | undefined
    if (bio?.http !== undefined) {
      const resolveBimHost = (req: {
        readonly workspaceRoot?: string
        readonly allowedReadRoots?: readonly string[]
      }) => ({
        service,
        links,
        ...(req.workspaceRoot === undefined ? {} : { workspaceRoot: req.workspaceRoot }),
        ...(req.allowedReadRoots === undefined ? {} : { allowedReadRoots: req.allowedReadRoots }),
      })
      disposables.push(
        bio.http.register({
          prefixes: ['/api/bim/project', '/api/bim/clash'],
          invalidJsonError: { code: 'ifc-invalid-json', message: '请求体不是合法 JSON。' },
          handle: (req) => handleBimApi(resolveBimHost(req), req),
        }),
        bio.http.register({
          prefixes: ['/api/ifc'],
          maxBodyBytes: IFC_OPEN_BODY_LIMIT_BYTES,
          invalidJsonError: { code: 'ifc-invalid-json', message: '请求体不是合法 JSON。' },
          handle: (req) => handleBimApi(resolveBimHost(req), req),
        }),
      )
    }
    // 切换 profile / 热重载时释放全部 WASM 模型（默认会话 + 每个活跃链接）与 HTTP 路由。
    ctx.effect(() => () => {
      for (const handle of disposables) handle.dispose()
      links.closeAll()
      service.dispose()
    })
  },
}

export default plugin

declare module 'cordis' {
  interface Context {
    /** IFC 只读会话服务（由 bio-plugin-ifc 提供）。 */
    ifc: IfcViewerService
    /** 多 IFC 链接注册表（由 bio-plugin-ifc 提供；M1 起）。 */
    ifcLinks: IfcLinkRegistry
  }
}
