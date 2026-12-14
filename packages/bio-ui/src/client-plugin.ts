import type { ViewportService } from '@building-in-one/bio-viewport'

import type { ClientToolRegistry } from './client-tools.ts'
import type { CommandService } from './command-service.ts'
import type { MessageDialogApi } from './message-dialogs.ts'
import type { PluginServices } from './plugin-services.ts'
import type { UiPrimitives } from './primitives.ts'
import type {
  DockTab,
  PanelDescriptor,
  RegionContribution,
  SettingsSection,
  Shell,
  WorkspaceInfo,
} from './types.ts'

/**
 * 客户端插件契约。
 *
 * 服务端插件（`ctx.cad` / `ctx.struct`）提供**能力**；
 * 客户端插件提供**界面**：面板、设置分区、工作区来源。
 *
 * 一个包可以同时提供两者——见 `bio-plugin-cad` 与 `bio-plugin-struct`。
 *
 * 之所以要客户端插件：**换 profile 应当换掉界面，而不只是换掉接口**。
 * 如果面板由应用硬编码注册，那"从 profile 装配"只做了一半。
 */

import { t } from './i18n.ts'

/** 统一文件 IO 的能力快照（`GET /api/file-io` 的 `capabilities`）。 */
export interface FileCapabilities {
  readonly upload: true
  readonly localFiles: boolean
  readonly serverFiles: boolean
  readonly maxUploadBytes: number
  readonly roots: readonly string[]
}

/** 浏览器里选好的来源（`bytes` 只存在于宿主内存，发请求前转 base64）。 */
export type PickedFileSource =
  | { readonly kind: 'upload'; readonly name: string; readonly bytes: Uint8Array }
  | { readonly kind: 'path'; readonly path: string; readonly name?: string }

/** 统一 IO 边界的线上载荷（`{source}` 请求体的值）。 */
export type FileSourcePayload =
  | { readonly kind: 'upload'; readonly name: string; readonly bytesBase64: string }
  | { readonly kind: 'path'; readonly path: string; readonly name?: string }

/**
 * 导出目标（M1）：`download` 由客户端下载，`path` 由服务端写盘。
 *
 * 线上载荷直接放进导出请求：GET 用 `?sink=path&path=`，POST 用 `{ sink }`。
 */
export type FileSinkPayload =
  | { readonly kind: 'download' }
  | { readonly kind: 'path'; readonly path: string; readonly overwrite?: boolean }

/** `api.fileIO.save` 的结果；`null` = 用户取消。 */
export type SaveTarget =
  | { readonly kind: 'path'; readonly path: string; readonly name: string }
  | {
      readonly kind: 'download'
      readonly name: string
      /** 是否已由宿主按传入的 `bytes` 触发下载（未传 `bytes` 时为 false）。 */
      readonly wrote: boolean
      readonly reason?: string
    }

/** M3：最近打开的一条本机文件记录。 */
export interface RecentFileEntry {
  readonly kind: 'path'
  readonly path: string
  readonly name: string
  readonly at: number
}

/** M3：宿主最近文件能力（可选；旧宿主没有它时插件静默降级）。 */
export interface RecentFilesApi {
  list(): RecentFileEntry[]
  add(entry: { readonly kind: 'path'; readonly path: string; readonly name?: string }): RecentFileEntry[]
  remove(pathOrKey: string): RecentFileEntry[]
  clear(): RecentFileEntry[]
  check(
    paths: readonly string[],
  ): Promise<{
    readonly ok: true
    readonly results: readonly {
      readonly path: string
      readonly valid: boolean
      readonly realPath?: string
      readonly code?: string
      readonly message?: string
    }[]
  }>
}

/**
 * 宿主文件 IO facade（M0 读 / M1 写）。
 *
 * **可选契约**：旧宿主没有 `api.fileIO`，插件必须按
 * `typeof api.fileIO?.pick === 'function'` 判断并退回自己的 `<input type=file>`。
 * `pick` 在 `allowPath && capabilities.localFiles` 时走本机路径（原生壳对话框
 * 或宿主路径输入框），否则走上传；取消返回 `null`。
 *
 * `save`（M1）选导出目标：`allowPath && localFiles` 时先问"本机路径 / 下载"
 * （原生壳 `window.__BIO_HOST__.fileDialog.save` 优先，否则宿主对话框）；
 * `path` 只回路径、**客户端不写盘**，由调用方把 `sink` 传给服务端导出端点。
 * 没有 `save` 的旧宿主按"下载"处理。
 */
export interface FileIOApi {
  capabilities(options?: { readonly refresh?: boolean }): Promise<FileCapabilities>
  pick(options?: {
    readonly accept?: string | readonly string[]
    readonly title?: string
    readonly allowPath?: boolean
  }): Promise<PickedFileSource | null>
  /**
   * 选保存目标（M1）。
   *
   * `bytes` 给了就在下载分支立即写盘（Blob + `<a download>`）；导出端点建议
   * 不传 `bytes`，先拿 `{kind:'path'|'download'}` 再决定 `sink` / 取字节下载。
   */
  save(options?: {
    readonly name?: string
    readonly bytes?: Uint8Array | ArrayBuffer
    readonly mime?: string
    readonly allowPath?: boolean
  }): Promise<SaveTarget | null>
  readSourceAsBase64(source: unknown): string | null
  toSourcePayload(source: unknown): FileSourcePayload | null
  formatCapabilitiesHint(capabilities: unknown): string
  sourceDisplayName(source: unknown): string
  /** M3：最近打开（localStorage + 失效校验）。 */
  readonly recent?: RecentFilesApi
  /** M3：选择本机目录（原生目录框 / 宿主路径输入）。 */
  openDirectory?(options?: { readonly title?: string }): Promise<{ readonly path: string } | null>
}

/**
 * 应用提供给客户端插件的服务面。
 *
 * 插件**只依赖这个 facade**，不依赖应用的内部模块（store、路由、DOM 布局）。
 * 这样同一个插件可以被不同的应用加载。
 */
export interface ClientPluginApi {
  /** 外壳：注册面板、开关槽位、提示。 */
  readonly shell: Shell
  /**
   * 平台原语 + 统一消息对话框（P155）。
   *
   * 插件**不 import `bio-ui`**：宿主把原语（Button/Field/…）和
   * `confirm/prompt/alert` 一起放在 facade 上（见 `examples/bio-demo-web/public/app.js`）。
   * 消息对话框替代浏览器原生 `confirm/prompt/alert`：原生弹窗是浏览器 chrome，
   * 跟随不了主题、按钮顺序随系统变、还会阻塞渲染线程。
   */
  readonly ui: UiPrimitives & MessageDialogApi
  /**
   * 注册一个面板，返回注销函数。
   *
   * 面板 `id` 约定 `<plugin-id>.<name>`（例如 `struct-workbench.model-tree`）；
   * 不带点的老 id 由外壳自动加 `legacy.` 前缀并告警，不阻断加载。
   */
  registerPanel(panel: PanelDescriptor): () => void
  /**
   * 注册一块区域贡献，返回注销函数。
   *
   * 贡献的 `id` 必须带命名空间（`<plugin-id>.<name>`），`to` 写宿主面板声明的
   * 区域名；宿主还没声明时可以先生册，声明那一刻立刻挂载。
   */
  /**
   * 注册一个底部共享 dock 标签（P235），返回注销函数。
   *
   * 旧宿主可以没有这个方法：命令插件退回视口命令行，AI 插件退回 `ai`
   * 38px 输入条。插件应按 `typeof api.registerDockTab === 'function'`
   * 选择能力，而不是假设它一定存在。
   */
  readonly registerDockTab?: (tab: DockTab) => () => void
  registerRegionContribution(contribution: RegionContribution): () => void
  /** 注册一块设置分区，返回注销函数。 */
  registerSettingsSection(section: SettingsSection): () => void
  /**
   * 声明本插件管理的工作区列表。
   *
   * 交给插件的 loader 之后，外壳左栏会出现工作区选择；
   * 切换时的处理由 `onWorkspaceChange` 决定。
   */
  setWorkspaces(workspaces: readonly WorkspaceInfo[]): void
  /** 订阅工作区切换，返回注销函数。 */
  onWorkspaceChange(handler: (workspace: WorkspaceInfo) => void): () => void
  /** 弹一条提示。 */
  notify(message: string, kind?: 'info' | 'warn' | 'error'): void
  /** 设置状态栏文本。 */
  setStatus(text: string): void
  /** URL 查询参数（演示与分享用）。 */
  readonly params: URLSearchParams
  /**
   * 客户端工具注册表。
   *
   * 为什么放在 facade 而不是各插件互相 import：工具是**跨插件能力**
   * （AI 助手要调用 CAD 的工具），而客户端插件之间没有依赖注入图；
   * facade 是唯一由应用保证存在的契约。服务端工具仍走 `/api/tools`，
   * 两者在 AI 侧合并。
   */
  readonly tools: ClientToolRegistry
  /**
   * 命令运行时服务（P342）。
   *
   * 由宿主在装配前建立并挂到 facade 上；`bio-plugin-command` 注册 dock 标签，
   * 专业插件注册自己的 `CommandProvider`。旧宿主可以没有它——命令插件应
   * 按 `api.commands !== undefined` 判断并给出可诊断的降级，而不是假装可用。
   */
  readonly commands?: CommandService
  /**
   * 主三维视口服务（M0，[ADR-0064](../../../docs/adr/0064-arch-scheme-sunlight-analysis.md) §3）。
   *
   * 由应用装配层创建（`createViewportService()`）并挂到 facade 上，真实宿主由
   * `bio-plugin-cad3d` 在 `createViewportHost()` 成功后 `attachHost()`。
   *
   * 为什么是**可选**字段：旧宿主没有它。插件必须按 `api.viewport !== undefined`
   * 判断并给出可诊断的降级（例如日照插件：没有主视口时不注册「日照」页签，
   * 而不是装出一个点不动的按钮）。这也是本 facade 一贯的口径——类型上有、
   * 运行时没有会变成假契约，所以宁可让缺失在类型上可见。
   *
   * 边界：视口服务只转发 provider 注册与只读网格快照，不把 renderer/camera
   * 暴露出去；插件不得通过它 import 宿主或其它插件的实现。
   */
  readonly viewport?: ViewportService
  /**
   * 跨插件只读服务注册表（M0，[ADR-0065](../../../docs/adr/0065-arch-scheme-site-planning.md) §2）。
   *
   * 由宿主创建（`createPluginServices()`）并挂到 facade 上；插件用它发布/消费
   * **只读**快照，例如场地插件发布 `site.context.v1`，日照/指标插件订阅同一份
   * `SiteContext`，彼此不 import 实现。
   *
   * **旧宿主可以没有 `services`**（这个字段是加法契约）。插件必须按
   * `api.services !== undefined` 判断：缺失时给出可诊断的降级（例如场地插件
   * `api.notify` 一次并如实说明服务未发布），**不能假装可用**，也不能因为
   * 宿主旧就抛错让整个 profile 装配失败。
   *
   * 服务 id 必须带命名空间与主版本：`<plugin>.<name>.v<major>`（如
   * `site.context.v1`）；同 id 重复发布默认抛错，撤销幂等。
   */
  readonly services?: PluginServices
  /**
   * 统一文件 IO 边界（M0）：能力检测 + 上传 / 本机路径双模来源选择。
   *
   * **旧宿主可以没有 `fileIO`**（加法契约）。插件必须按
   * `typeof api.fileIO?.pick === 'function'` 判断；缺失时退回自己的
   * `<input type=file>`（上传仍可用，只是没有本机路径入口）。
   *
   * M0 只覆盖「打开 / 导入」；导出与保存（M1 / M2）另行扩展，本字段不含保存。
   */
  readonly fileIO?: FileIOApi
}

/**
 * 客户端插件模块的默认导出形状。
 *
 * ```js
 * export default {
 *   id: 'bio-plugin-cad',
 *   apply(api) {
 *     const off = api.registerPanel({ ... })
 *     return () => off()   // 可选：卸载
 *   },
 * }
 * ```
 */
export interface ClientPlugin {
  /** 与插件清单的 id 一致。 */
  readonly id: string
  /** 装载：注册面板、分区、工作区。可返回卸载函数。 */
  apply(api: ClientPluginApi): void | (() => void)
}

/** 加载失败的一条。 */
export interface ClientPluginFailure {
  readonly id: string
  readonly url: string
  readonly reason: string
}

/** 加载结果。 */
export interface LoadClientPluginsResult {
  readonly loaded: readonly string[]
  readonly failed: readonly ClientPluginFailure[]
}

/** 服务端给的插件条目（`/api/profile` 里的一项）。 */
export interface ClientPluginDescriptor {
  readonly id: string
  /** 客户端模块 URL；没有界面贡献的插件可以省略。 */
  readonly client?: string
}

/**
 * 动态加载并装载客户端插件。
 *
 * 每个模块的失败**互不影响**：一个插件加载失败，其余照常装载，
 * 失败项如实返回——不能因为一个插件炸了就让整个应用白屏。
 */
export async function loadClientPlugins(
  api: ClientPluginApi,
  descriptors: readonly ClientPluginDescriptor[],
): Promise<LoadClientPluginsResult> {
  const loaded: string[] = []
  const failed: ClientPluginFailure[] = []

  for (const descriptor of descriptors) {
    if (descriptor.client === undefined) continue
    try {
      const module = (await import(/* @vite-ignore */ descriptor.client)) as {
        default?: ClientPlugin
      }
      const plugin = module.default
      if (plugin === undefined || typeof plugin.apply !== 'function') {
        throw new Error(t('bio-ui.client-plugin.1'))
      }
      plugin.apply(api)
      loaded.push(descriptor.id)
    } catch (error) {
      failed.push({
        id: descriptor.id,
        url: descriptor.client,
        reason: error instanceof Error ? error.message : String(error),
      })
    }
  }

  return { loaded, failed }
}
