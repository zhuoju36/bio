/**
 * **受控 profile 切换**（方案 A）：服务端 dispose / apply + 客户端整页重载。
 *
 * ## 为什么不是"原地热切换"
 *
 * profile 换的是**整套服务面**：结构工作台、求解器、特化、AI 各自持有连接、
 * 缓存与定时器（loader 的 `entry.remove` 会 dispose 它们）。原地热切换需要
 * 每个插件都实现"把自己从界面与依赖图里干净摘掉"，而当前客户端插件没有
 * 卸载编排（`loadClientPlugins` 只有加载）。因此产品行为定为：
 *
 * ```
 * 服务端：POST /api/profile/switch → 预检目标 profile（如 CAD 的 DRAFT_MODULE）
 *        → runtime.dispose() → runtime.apply(target)
 * 客户端：收到 200 后 location.replace('/')（整页重载，旧界面/旧状态全部丢弃）
 * ```
 *
 * 重载不是偷懒：它把"旧 profile 的客户端状态必须消失"变成一条**结构性保证**
 * （新页面只按新 profile 的 `clientModules` 装配），而不是指望每个面板都写对
 * 卸载逻辑。
 *
 * ## 三条硬约束
 *
 * 1. **不能访问已销毁的服务**：切换期间 `active = null`，HTTP 层据此对
 *    所有 `/api/*` 返回 503（`profile-switching`），而不是让某个 handler
 *    在 dispose 之后去读 `ctx.structAnalysis` 得到 500。
 * 2. **失败不能停在半切换**：apply 目标失败（抛错或装配报告里有 failed）
 *    时，先 dispose 残留、再重新 apply 原 profile；回滚也失败就进入
 *    `profile-unavailable`（所有 `/api/*` 503 + 重启指引），绝不发布旧能力。
 * 3. **选择要跨重启保留**：成功切换后原子写 `DATA_DIR/active-profile.json`。
 *    启动优先级是 **`BIO_PROFILE` > 持久化选择 > `struct`**——显式环境变量
 *    是部署方的意图，不能被上一次的界面选择悄悄绕过；反过来（持久化优先）
 *    会让运维"设了 env 却还是旧 profile"，更难排查。
 * 4. **装配前预检**：目标 profile 需要的外部资源（当前是 CAD 的
 *    `DRAFT_MODULE`）在 dispose **之前**检查；缺了直接 4xx 并保持原环境，
 *    而不是先卸掉旧 profile 再发现装不上、再回滚。
 *
 * 插件开关（设置页的"启用/禁用"）复用同一套状态机：`reconfigure(target)` 用
 * **同一 profile id 的过滤版本**做 dispose/apply，但不写 `active-profile.json`。
 * 见 {@link ProfileSwitchController.reconfigure}。
 *
 * 本模块只做状态机与契约，不碰 HTTP（`server.ts` 只做请求体解析与状态码映射）；
 * 所有协作者都可注入，因此可以在 Node 测试里钉住顺序、回滚与持久化语义。
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import type { BioProfile, PluginManifest } from '@building-in-one/bio-core'
import type { ApplyReport } from '@building-in-one/bio-host'

import { PROFILES } from './profiles.ts'

/** 没有任何持久化选择、也没有 `BIO_PROFILE` 时的默认 profile。 */
export const DEFAULT_PROFILE_ID = 'struct'

/** 持久化文件名（在 `DATA_DIR` 下；与 workspace-roots.json 同一套"实例数据"约定）。 */
export const ACTIVE_PROFILE_FILE = 'active-profile.json'

/** 装配能力：由**装配报告**（而不是访问 `host.ctx`）推导，避免读已销毁的服务。 */
export interface ProfileCapabilities {
  readonly cad: boolean
  readonly cad3d: boolean
  readonly struct: boolean
  readonly structAnalysis: boolean
  readonly ai: boolean
  /**
   * Phase 6：当前 profile 是否显式装配了三维视口薄插件
   * （`bio-plugin-viewport`，capability `viewport3d`）。
   *
   * 这是**能力声明**，不是"视口真的可用"——专业插件直接依赖内核库，
   * 薄插件禁用时视口仍工作；此字段只回答"装配报告里有没有这一项"。
   */
  readonly viewport3d: boolean
  /**
   * 是否装配了中国建筑规范验算插件（`bio-plugin-norm-cn`，B-10）。
   *
   * 供脚本 / 界面在调用 `struct.check` 之前判断"规范插件装了没有"：
   * 没装时 `struct.check` 会返回 `verdict:'none'` 并提示缺插件，而不是
   * 把它们混成"验算不通过"。
   */
  readonly normCn: boolean
}

/** 全部能力为 false：`active = null` 期间 HTTP 层的兜底值。 */
export const NO_CAPABILITIES: ProfileCapabilities = {
  cad: false,
  cad3d: false,
  struct: false,
  structAnalysis: false,
  ai: false,
  viewport3d: false,
  normCn: false,
}

/**
 * 能力 key → 提供它的插件 id。
 *
 * 与 `profiles.ts` 的清单一一对应；单独列在这里而不是扫 `provides`，是为了
 * 让"哪个插件代表哪种能力"在代码里可检索——`provides` 里还有
 * `structSolvers` / `structSpecializations` 这类装配根的表，不是应用层能力。
 */
const CAPABILITY_PLUGIN: Readonly<Record<keyof ProfileCapabilities, string>> = {
  cad: 'bio-plugin-cad',
  cad3d: 'bio-plugin-cad3d',
  struct: 'bio-plugin-struct',
  structAnalysis: 'bio-plugin-struct-workbench',
  ai: 'bio-plugin-ai',
  viewport3d: 'bio-plugin-viewport',
  normCn: 'bio-plugin-norm-cn',
}

/** 一个客户端模块：`id` 是插件 id，`client` 是浏览器侧入口 URL。 */
export interface ClientModuleRef {
  readonly id: string
  readonly client: string
}

/** 当前激活的 profile（不可变快照；切换时整体替换，不做字段级修改）。 */
export interface ActiveProfile {
  readonly profile: BioProfile
  readonly bootReport: ApplyReport
  readonly capabilities: ProfileCapabilities
  readonly clientModules: readonly ClientModuleRef[]
}

/** 一次装配的完整环境：HTTP 层读它，避免各处分别推导。 */
export interface ProfileEnvironment {
  readonly active: ActiveProfile
  /** 插件 id → 客户端模块目录（静态服务 `/plugins/<id>/…` 用）。 */
  readonly clientDirs: ReadonlyMap<string, string>
}

/** 由装配报告推导能力。 */
export function capabilitiesOf(report: ApplyReport): ProfileCapabilities {
  const applied = new Set(report.applied.map((entry) => entry.pluginId))
  const has = (key: keyof ProfileCapabilities): boolean => applied.has(CAPABILITY_PLUGIN[key])
  return {
    cad: has('cad'),
    cad3d: has('cad3d'),
    struct: has('struct'),
    structAnalysis: has('structAnalysis'),
    ai: has('ai'),
    viewport3d: has('viewport3d'),
    normCn: has('normCn'),
  }
}

/**
 * 由 profile 清单 + 装配报告构造客户端模块表。
 *
 * 只给**真正装配成功**的插件下发客户端模块：清单里有、但构造失败的插件如果
 * 也下发，浏览器会在一个坏掉的服务面之上装配面板，表现为"界面在、数据永远
 * 读不到"——比少一块界面更难诊断。
 */
export function clientModulesOf(
  profile: BioProfile,
  report: ApplyReport,
): readonly ClientModuleRef[] {
  const applied = new Set(report.applied.map((entry) => entry.pluginId))
  const modules: ClientModuleRef[] = []
  for (const layer of profile.layers) {
    for (const manifest of layer.manifests) {
      if (manifest.client === undefined) continue
      if (!applied.has(manifest.id)) continue
      // URL 必须用**真实文件名**：入口可能是 `client/index.js`，写死
      // `/plugins/<id>/client.js` 会让浏览器 404（动态 import 的 404 表现为
      // "模块加载失败" + 空界面）。
      modules.push({
        id: manifest.id,
        client: `/plugins/${manifest.id}/${basename(manifest.client)}`,
      })
    }
  }
  return modules
}

/** 构造一次装配环境（不改变任何状态；切换成功/回滚后各自调用一次）。 */
export function buildProfileEnvironment(
  profile: BioProfile,
  report: ApplyReport,
  resolveClientDir: (manifest: PluginManifest) => string | undefined,
): ProfileEnvironment {
  const clientDirs = new Map<string, string>()
  for (const layer of profile.layers) {
    for (const manifest of layer.manifests) {
      if (manifest.client === undefined) continue
      const dir = resolveClientDir(manifest)
      if (dir !== undefined) clientDirs.set(manifest.id, dir)
    }
  }
  return {
    active: {
      profile,
      bootReport: report,
      capabilities: capabilitiesOf(report),
      clientModules: clientModulesOf(profile, report),
    },
    clientDirs,
  }
}

/**
 * 持久化的"上次选择的 profile"。
 *
 * 只存一个 id（不存整个 profile）：profile 是代码里的命名组合，把清单写进
 * 数据文件会让"改了 profile 定义、重启后还是旧组合"。读到的 id 不在当前
 * 清单里时由 {@link resolveStartupProfile} 报告并退回默认，不静默使用。
 */
export interface ActiveProfileStore {
  read(): string | undefined
  write(profileId: string): void
}

/** `DATA_DIR/active-profile.json` 的读写（原子写：临时文件 + rename）。 */
export function createActiveProfileStore(
  dataDir: string,
  options: { readonly warn?: (message: string) => void } = {},
): ActiveProfileStore {
  const path = join(dataDir, ACTIVE_PROFILE_FILE)
  const warn = options.warn ?? (() => {})
  return {
    read() {
      let text: string
      try {
        text = readFileSync(path, 'utf8')
      } catch (error) {
        // 文件不存在是正常启动路径；其它读失败（权限等）要报告，不能当成"没选过"。
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        warn(
          `读取 ${path} 失败（${error instanceof Error ? error.message : String(error)}）；` +
            `改用默认 profile ${DEFAULT_PROFILE_ID}。`,
        )
        return undefined
      }
      let parsed: unknown
      try {
        parsed = JSON.parse(text)
      } catch {
        warn(
          `${path} 不是合法 JSON；改用默认 profile ${DEFAULT_PROFILE_ID}。` +
            '（下次成功切换会覆盖它。）',
        )
        return undefined
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        warn(`${path} 缺少 profileId 字段；改用默认 profile ${DEFAULT_PROFILE_ID}。`)
        return undefined
      }
      const profileId = (parsed as { profileId?: unknown }).profileId
      if (typeof profileId !== 'string' || profileId.trim() === '') {
        warn(`${path} 的 profileId 不是非空字符串；改用默认 profile ${DEFAULT_PROFILE_ID}。`)
        return undefined
      }
      return profileId.trim()
    },
    write(profileId) {
      mkdirSync(dataDir, { recursive: true })
      // 原子写：先写同目录临时文件再 rename。进程在写一半时被杀，旧文件仍完整。
      const temporary = `${path}.${process.pid}.tmp`
      writeFileSync(temporary, `${JSON.stringify({ profileId }, null, 2)}\n`, 'utf8')
      renameSync(temporary, path)
    },
  }
}

/** 启动时实际用的是哪一层选择（写进启动日志，避免"为什么是这个 profile"靠猜）。 */
export type ProfileStartupSource = 'env' | 'persisted' | 'default'

export interface StartupProfileChoice {
  readonly profile: BioProfile
  readonly source: ProfileStartupSource
}

/**
 * 启动优先级：**`BIO_PROFILE` > 持久化选择 > 默认 `struct`**。
 *
 * - env 给了未知 id → **抛错**（沿用既有行为：部署配置写错要在启动时暴露，
 *   不能悄悄退回默认，否则"设了 env 却还是 struct"会被当成 bug 排查半天）；
 * - 持久化 id 未知（profile 被删除/改名）→ 报告并退回默认（这是可恢复的
 *   用户数据，不该阻塞整个服务启动）。
 */
export function resolveStartupProfile(options: {
  readonly envProfile?: string | undefined
  readonly store: ActiveProfileStore
  readonly profiles?: readonly BioProfile[]
  readonly warn?: (message: string) => void
}): StartupProfileChoice {
  const profiles = options.profiles ?? PROFILES
  const warn = options.warn ?? (() => {})
  const findOrThrow = (id: string): BioProfile => {
    const profile = profiles.find((candidate) => candidate.id === id)
    if (profile === undefined) {
      throw new Error(
        `未知 profile：${id}。可用：${profiles.map((item) => item.id).join(' / ')}`,
      )
    }
    return profile
  }

  const envProfile =
    typeof options.envProfile === 'string' && options.envProfile.trim() !== ''
      ? options.envProfile.trim()
      : undefined
  if (envProfile !== undefined) {
    return { profile: findOrThrow(envProfile), source: 'env' }
  }

  const persisted = options.store.read()
  if (persisted !== undefined) {
    const profile = profiles.find((candidate) => candidate.id === persisted)
    if (profile !== undefined) return { profile, source: 'persisted' }
    warn(
      `持久化的 profile「${persisted}」不在当前清单（` +
        `${profiles.map((item) => item.id).join(' / ')}）中；` +
        `将回退到默认可用工作台。`,
    )
  }
  const defaultProfile =
    profiles.find((candidate) => candidate.id === DEFAULT_PROFILE_ID) ??
    profiles.find((candidate) => candidate.id === 'modeling') ??
    profiles[0]
  if (defaultProfile === undefined) {
    return { profile: findOrThrow(DEFAULT_PROFILE_ID), source: 'default' }
  }
  return { profile: defaultProfile, source: 'default' }
}

/** 服务端不可用（切换中 / 切换彻底失败）的原因。 */
export type ProfileUnavailableReason = 'profile-switching' | 'profile-unavailable'

/**
 * `/api/*` 的兜底 503 响应。
 *
 * 切换期间（`active = null`）**所有** `/api/*` 都走这里：旧端点不能因为
 * "能力检查恰好读到旧缓存"就去访问已 dispose 的服务。`reason` 为 null 时
 * 返回 null（服务可用）。
 */
export function profileUnavailableResponse(
  reason: ProfileUnavailableReason | null,
  detail?: string,
): { readonly status: 503; readonly body: { readonly error: { code: string; message: string } } } | null {
  if (reason === null) return null
  if (reason === 'profile-switching') {
    return {
      status: 503,
      body: {
        error: {
          code: 'profile-switching',
          message:
            '正在切换专业：服务端正在卸载旧 profile 并装配新 profile。' +
            '页面会在切换完成后自动重载；若长时间没有重载，请刷新页面' +
            '（切换失败会自动回滚到原 profile）。',
        },
      },
    }
  }
  return {
    status: 503,
    body: {
      error: {
        code: 'profile-unavailable',
        message:
          '当前没有可用的 profile：上一次切换失败，且回滚到原 profile 也失败了' +
          (detail === undefined || detail === '' ? '' : `（${detail}）`) +
          '。请重启演示服务；上次成功保存的 profile 选择仍会生效。',
      },
    },
  }
}

/** 能力缺失时统一追加的"怎么换专业"指引。 */
export const PROFILE_SWITCH_HINT = '可在「文件 → 系统 → 切换专业」换到包含该能力的 profile。'

/**
 * 给"能力缺失"类 503 追加可操作指引。
 *
 * 既有端点已经写明"缺哪个插件"，但用户真正需要的是**下一步怎么做**。
 * 集中在这里改而不是逐个路由拼一遍：路由只负责能力判定，文案不重复维护。
 * 只匹配 `没有装配` / `capability-missing`，不碰求解器缺内核等其它 503。
 */
export function appendProfileSwitchHint(payload: unknown): unknown {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return payload
  const record = payload as { error?: unknown }
  const error = record.error
  if (typeof error === 'string') {
    if (!error.includes('没有装配') || error.includes('切换专业')) return payload
    return { ...record, error: `${error}${PROFILE_SWITCH_HINT}` }
  }
  if (error === null || typeof error !== 'object') return payload
  const detail = error as { code?: unknown; message?: unknown }
  if (detail.code !== 'capability-missing') return payload
  if (typeof detail.message !== 'string') return payload
  if (!detail.message.includes('没有装配') || detail.message.includes('切换专业')) return payload
  return { ...record, error: { ...detail, message: `${detail.message}${PROFILE_SWITCH_HINT}` } }
}

/** 装配报告是否"可发布"：没有任何失败项，且至少装上一个插件。 */
export function applyProblem(report: ApplyReport): string | undefined {
  if (report.failed.length > 0) {
    return (
      '装配失败：' +
      report.failed.map((failure) => `${failure.id}（${failure.reason}）`).join('；')
    )
  }
  if (report.applied.length === 0) return '没有任何插件装配成功'
  return undefined
}

/** 切换成功响应（200）。 */
export interface ProfileSwitchSuccess {
  readonly ok: true
  readonly status: 200
  readonly body: {
    readonly ok: true
    readonly profile: { readonly id: string; readonly name: string; readonly description?: string }
    readonly clientModules: readonly ClientModuleRef[]
    readonly availableProfiles: readonly { readonly id: string; readonly name: string }[]
    readonly persisted: boolean
    readonly unchanged?: boolean
    readonly warning?: string
  }
}

/**
 * 重建成功响应（200）。
 *
 * "重建"= 同一个 profile id、**过滤后的插件组合**（插件开关）重新 dispose/apply；
 * 与 `switchTo` 的差别是：不写 `active-profile.json`（专业没变）、没有
 * `availableProfiles`（导航不需要重画）、`unchanged` 恒为 false（同 id 也必须
 * 真的重建，否则过滤后的清单不会生效）。
 */
export interface ProfileReconfigureSuccess {
  readonly ok: true
  readonly status: 200
  readonly body: {
    readonly ok: true
    readonly profile: { readonly id: string; readonly name: string; readonly description?: string }
    readonly plugins: readonly string[]
    readonly clientModules: readonly ClientModuleRef[]
    readonly unchanged: false
  }
}

export type ProfileReconfigureResult = ProfileReconfigureSuccess | ProfileSwitchFailure

/** 切换失败响应（400 / 409 / 500 / 503）。 */
export interface ProfileSwitchFailure {
  readonly ok: false
  readonly status: 400 | 409 | 500 | 503
  readonly body: {
    readonly error: {
      readonly code: string
      readonly message: string
      readonly field?: string
    }
  }
}

export type ProfileSwitchResult = ProfileSwitchSuccess | ProfileSwitchFailure

/**
 * 装配前预检的失败（如目标 profile 需要 CAD、但 `DRAFT_MODULE` 不可用）。
 *
 * 预检由调用方注入（本模块不读环境变量：测试要能钉住"失败时不 dispose"，
 * 真实解析与文案见 `src/draft-module.ts`）。返回失败时状态机**原地不动**：
 * 不 publish null、不 dispose、不写盘。
 */
export interface ProfilePreflightFailure {
  readonly status: 400 | 409
  readonly code: string
  readonly message: string
}

/** 切换依赖的 runtime 子集（测试可注入，不需要真 cordis）。 */
export interface ProfileSwitchRuntime {
  apply(profile: BioProfile): Promise<ApplyReport>
  dispose(): Promise<void>
}

/** 控制器选项。全部副作用都由调用方注入，便于单测钉住顺序与回滚。 */
export interface ProfileSwitchControllerOptions {
  readonly runtime: ProfileSwitchRuntime
  readonly store: ActiveProfileStore
  /** 解析插件的客户端模块目录；返回 undefined / 抛错都只表示"不可静态下发"。 */
  readonly resolveClientDir: (manifest: PluginManifest) => string | undefined
  /** 当前是否打开了文档（切换会关闭它 → 需要 confirm）。 */
  readonly hasActiveDocument: () => boolean
  /** 是否有进行中的求解 / 请求（切换会 dispose，必须等它结束）。 */
  readonly isBusy: () => boolean
  /**
   * 重建运行时（启用/禁用插件、安装/卸载 Bundle）的独立忙碌判定。
   *
   * 缺省沿用 `isBusy`。服务端把「只读 GET 在飞」排除在重建保护之外：这类
   * 查询不该让插件开关/Bundle 安装被 409 误伤，而真正的求解与写请求仍会拦住重建。
   */
  readonly isReconfigureBusy?: () => boolean
  /** 清空文档会话、求解缓存、工作区内存缓存（切换成功后旧状态一律不能留）。 */
  readonly resetSession: () => void
  /** 每次 active 变化（含切换中的 null）都会同步回调，HTTP 层据此刷新镜像。 */
  readonly onChange?: (environment: ProfileEnvironment | null) => void
  /**
   * 目标 profile 的**装配前预检**（必须是纯检查或只做幂等的环境注入）。
   * 返回失败则本次切换在 dispose 之前结束；缺省 = 不预检（测试/无外部资源的装配）。
   */
  readonly preflight?: (target: BioProfile) => ProfilePreflightFailure | undefined
  /**
   * 把**基础 profile**（`profiles.ts` 里的命名组合）过滤成实际装配版本。
   *
   * 插件开关（看不到的插件）是 profile 之外的实例数据：`switchTo` 按目标
   * profile id 取它的禁用集合再过滤，**不能**在已过滤的 profile 上再过滤
   * （重新启用时拿不到被删掉的 manifest）。缺省 = 不过滤（测试/无插件开关）。
   *
   * 契约：返回的 profile 必须保留原 `id`（持久化/导航按 id 工作）。
   */
  readonly resolveProfile?: (profile: BioProfile) => BioProfile
  readonly profiles?: readonly BioProfile[]
  readonly getProfiles?: () => readonly BioProfile[]
  readonly warn?: (message: string) => void
}

/** 切换成功的日志字段（不含敏感信息；给 server 打印一行用）。 */
export interface ProfileSwitchTransition {
  readonly from: string
  readonly to: string
  readonly unchanged: boolean
  readonly elapsedMs: number
}

/**
 * profile 切换状态机。
 *
 * 状态只有三种：`active`（可用）、`switching`（`active = null`，期间全部
 * `/api/*` 503）、`unavailable`（回滚也失败，需要重启）。切换是**串行**的：
 * 第二次请求在第一次结束前进入直接 409，不会并发 dispose 同一个 runtime。
 */
export class ProfileSwitchController {
  readonly #options: ProfileSwitchControllerOptions
  readonly #profiles: readonly BioProfile[]
  #active: ProfileEnvironment | null = null
  #switching = false

  constructor(options: ProfileSwitchControllerOptions) {
    this.#options = options
    this.#profiles = options.profiles ?? PROFILES
  }

  #resolveProfiles(): readonly BioProfile[] {
    return this.#options.getProfiles?.() ?? this.#profiles
  }

  /** 当前装配环境；切换中 / 彻底失败时为 null。 */
  get active(): ProfileEnvironment | null {
    return this.#active
  }

  /** 当前不可用原因；可用时为 null。 */
  unavailableReason(): ProfileUnavailableReason | null {
    if (this.#switching) return 'profile-switching'
    if (this.#active === null) return 'profile-unavailable'
    return null
  }

  /** 全部可用 profile（`/api/profile.availableProfiles` 的唯一来源）。 */
  availableProfiles(): readonly { readonly id: string; readonly name: string }[] {
    return this.#resolveProfiles().map((profile) => ({ id: profile.id, name: profile.name }))
  }

  /** 启动装配完成后登记初始环境（只调用一次）。 */
  initialize(profile: BioProfile, report: ApplyReport): ProfileEnvironment {
    const environment = buildProfileEnvironment(
      profile,
      report,
      this.#options.resolveClientDir,
    )
    this.#publish(environment)
    return environment
  }

  /**
   * 切换到目标 profile。
   *
   * 顺序（也是测试钉住的契约）：
   * `active = null` → `dispose()` → `resetSession()` → `apply(target)` →
   * 构造并发布新环境 → 持久化。失败则 `dispose()` 残留 → `apply(原 profile)`
   * → 发布回滚环境；回滚也失败则保持 `active = null`。
   */
  async switchTo(
    profileId: string,
    options: { readonly confirm?: boolean } = {},
  ): Promise<ProfileSwitchResult> {
    if (this.#switching) {
      return failure(
        409,
        'profile-switch-in-progress',
        '已有一个 profile 切换正在进行；请等待它完成（页面会自动重载）。',
      )
    }
    const available = this.#resolveProfiles()
    const baseTarget = available.find((profile) => profile.id === profileId)
    if (baseTarget === undefined) {
      return failure(
        400,
        'profile-unknown',
        `未知 profile：${profileId}；可用：${available.map((profile) => profile.id).join(' / ')}。`,
        'profileId',
      )
    }
    // 目标也要套用**它自己的**插件开关：从 cad-only 切回 struct 时，struct 上次
    // 关掉的插件不能因为换了一次专业就悄悄复活（按 profile id 隔离）。
    const target = this.#options.resolveProfile?.(baseTarget) ?? baseTarget

    // 切到同一个 profile 不销毁任何东西：幂等返回，不触发 dispose/apply。
    const previous = this.#active
    if (previous !== null && previous.active.profile.id === target.id) {
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          profile: profileSummary(target),
          clientModules: previous.active.clientModules,
          availableProfiles: this.availableProfiles(),
          persisted: true,
          unchanged: true,
        },
      }
    }

    // 装配前预检放在忙/确认保护之前：缺外部资源是**配置问题**，再确认关闭
    // 文档、再等求解结束都不会变好；先告诉用户要补什么。此时 active 仍是原
    // profile，dispose/apply 都没有发生，界面与服务面完整。
    const preflightFailure = this.#options.preflight?.(target)
    if (preflightFailure !== undefined) {
      return failure(preflightFailure.status, preflightFailure.code, preflightFailure.message)
    }

    if (this.#options.isBusy()) {
      return failure(
        409,
        'profile-switch-busy',
        '正在求解或有其它请求进行中；切换会销毁当前运行时，请等它们结束后重试。',
      )
    }
    if (this.#options.hasActiveDocument() && options.confirm !== true) {
      return failure(
        409,
        'profile-switch-needs-confirm',
        '切换专业会关闭当前打开的项目，未保存的修改会丢失。' +
          '确认切换请带 `confirm: true` 重试；不切换则保持当前项目。',
      )
    }

    const started = performance.now()
    this.#switching = true
    // 先发布 null 再 dispose：切换的第一步起，任何并发请求都必须被 503 拦住，
    // 不能出现"dispose 已经开始、路由还读到 active"的窗口。
    this.#publish(null)
    try {
      await this.#options.runtime.dispose()
      // 会话属于旧 profile：清空要赶在 apply 之前，避免新 profile 的第一次
      // apply 期间旧文档被当成"当前文档"（apply 可能持续数秒）。
      this.#options.resetSession()
      const report = await this.#options.runtime.apply(target)
      const problem = applyProblem(report)
      if (problem !== undefined) throw new Error(problem)

      const environment = buildProfileEnvironment(
        target,
        report,
        this.#options.resolveClientDir,
      )
      this.#publish(environment)
      const persisted = this.#persist(target.id)

      const unchanged = false
      this.#logTransition({ from: previous?.active.profile.id ?? '（无）', to: target.id, unchanged, elapsedMs: performance.now() - started })
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          profile: profileSummary(target),
          clientModules: environment.active.clientModules,
          availableProfiles: this.availableProfiles(),
          ...persisted,
        },
      }
    } catch (error) {
      const targetMessage = error instanceof Error ? error.message : String(error)
      return await this.#rollback(previous, target, targetMessage, started, 'switch')
    } finally {
      this.#switching = false
    }
  }

  /**
   * 用**同一 profile id 的过滤版本**重建运行时（插件启用/禁用的落地动作）。
   *
   * 与 {@link switchTo} 的区别（也是不能复用它做插件开关的原因）：
   *
   *  - 目标 profile 的 id 与当前**相同**是正常路径，不能走 same-id 幂等短路，
   *    否则过滤后的清单永远不会生效；
   *  - **不写** `active-profile.json`（专业没变，只是插件组合变了）；
   *  - 不做"目标是否在 `profiles` 清单里"的校验：`target` 是调用方从基础
   *    profile 过滤出来的版本，不是命名组合；
   *  - 预检复用 `preflight`：重新启用 CAD 仍可能缺 `DRAFT_MODULE`，在 dispose
   *    之前拒绝比"先拆掉旧环境再装配失败回滚"体验好得多。
   *
   * 失败回滚到**变更前实际装配的 profile**（`previous.active.profile`，可能
   * 本身就是一个过滤版本），而不是基础 profile——否则一次失败的开关会把用户
   * 之前关掉的插件全部复活。
   */
  async reconfigure(
    target: BioProfile,
    options: { readonly confirm?: boolean } = {},
  ): Promise<ProfileReconfigureResult> {
    if (this.#switching) {
      return failure(
        409,
        'profile-reconfigure-in-progress',
        '已有一个环境重建（切换专业或插件开关）正在进行；请等待它完成（页面会自动重载）。',
      )
    }

    // 预检在忙/确认之前：缺外部资源是配置问题，再确认/再等也不会变好。
    const preflightFailure = this.#options.preflight?.(target)
    if (preflightFailure !== undefined) {
      return failure(preflightFailure.status, preflightFailure.code, preflightFailure.message)
    }

    if ((this.#options.isReconfigureBusy ?? this.#options.isBusy)()) {
      return failure(
        409,
        'profile-reconfigure-busy',
        '正在求解或有其它请求进行中；启用/禁用插件会重建运行时，请等它们结束后重试。',
      )
    }
    if (this.#options.hasActiveDocument() && options.confirm !== true) {
      return failure(
        409,
        'profile-reconfigure-needs-confirm',
        '启用/禁用插件会重建运行时并关闭当前打开的项目，未保存的修改会丢失。' +
          '确认请带 `confirm: true` 重试；不改插件则保持当前项目。',
      )
    }

    const previous = this.#active
    const started = performance.now()
    this.#switching = true
    this.#publish(null)
    try {
      await this.#options.runtime.dispose()
      this.#options.resetSession()
      const report = await this.#options.runtime.apply(target)
      const problem = applyProblem(report)
      if (problem !== undefined) throw new Error(problem)

      const environment = buildProfileEnvironment(
        target,
        report,
        this.#options.resolveClientDir,
      )
      this.#publish(environment)
      this.#logTransition(
        {
          from: previous?.active.profile.id ?? '（无）',
          to: target.id,
          unchanged: false,
          elapsedMs: performance.now() - started,
        },
        '重建',
      )
      return {
        ok: true,
        status: 200,
        body: {
          ok: true,
          profile: profileSummary(target),
          plugins: report.applied.map((entry) => entry.pluginId),
          clientModules: environment.active.clientModules,
          unchanged: false,
        },
      }
    } catch (error) {
      const targetMessage = error instanceof Error ? error.message : String(error)
      return await this.#rollback(previous, target, targetMessage, started, 'reconfigure')
    } finally {
      this.#switching = false
    }
  }

  /**
   * 目标 apply 失败后的回滚。
   *
   * "先 dispose 残留再 apply 原 profile"：目标 apply 可能只装了一半就抛错，
   * loader 里仍留着条目；不清理直接 apply 会与残留条目共存，能力表就不可信了。
   *
   * `mode` 只影响文案：一次"切换专业"和一次"插件开关导致的重建"失败，给用户
   * 的下一步不一样，但回滚动作与状态机完全相同。
   */
  async #rollback(
    previous: ProfileEnvironment | null,
    target: BioProfile,
    targetMessage: string,
    started: number,
    mode: 'switch' | 'reconfigure',
  ): Promise<ProfileSwitchFailure> {
    const failedText =
      mode === 'switch'
        ? `切换到 ${target.id} 失败`
        : `重建 ${target.id} 的插件环境失败`
    const beforeText = mode === 'switch' ? '切换前' : '重建前'
    if (previous === null) {
      return failure(
        500,
        'profile-switch-failed',
        `${failedText}：${targetMessage}。${beforeText}没有可用 profile，` +
          '无法回滚；请重启演示服务。',
      )
    }
    try {
      await this.#options.runtime.dispose()
      const report = await this.#options.runtime.apply(previous.active.profile)
      const problem = applyProblem(report)
      if (problem !== undefined) throw new Error(problem)
      const restored = buildProfileEnvironment(
        previous.active.profile,
        report,
        this.#options.resolveClientDir,
      )
      this.#publish(restored)
      this.#logTransition(
        {
          from: target.id,
          to: previous.active.profile.id,
          unchanged: false,
          elapsedMs: performance.now() - started,
        },
        mode === 'switch' ? '切换' : '重建',
      )
      return failure(
        500,
        'profile-switch-failed',
        `${failedText}：${targetMessage}。` +
          `已回滚到原 profile（${previous.active.profile.name}）；` +
          '当前界面仍可用，请检查装配失败原因后重试。',
      )
    } catch (rollbackError) {
      const rollbackMessage =
        rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
      this.#publish(null)
      this.#options.warn?.(
        `profile 回滚失败：${rollbackMessage}（目标 ${target.id} 的失败原因：${targetMessage}）`,
      )
      return failure(
        500,
        'profile-switch-rollback-failed',
        `${failedText}（${targetMessage}），回滚到原 profile 也失败` +
          `（${rollbackMessage}）。服务当前没有可用 profile；请重启演示服务。`,
      )
    }
  }

  /** 原子写选择；写失败不推翻已经成功的切换，但必须在响应里如实报告。 */
  #persist(profileId: string): { readonly persisted: boolean; readonly warning?: string } {
    try {
      this.#options.store.write(profileId)
      return { persisted: true }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.#options.warn?.(`写入 active-profile.json 失败：${message}`)
      return {
        persisted: false,
        warning: `profile 已切换，但选择未能持久化（${message}）；重启后会回到上一次成功保存的选择。`,
      }
    }
  }

  #publish(environment: ProfileEnvironment | null): void {
    this.#active = environment
    this.#options.onChange?.(environment)
  }

  #logTransition(
    transition: ProfileSwitchTransition,
    action: '切换' | '重建' = '切换',
  ): void {
    const done = transition.unchanged ? '保持' : action
    this.#options.warn?.(
      `profile ${done}：${transition.from} → ${transition.to}（${Math.round(transition.elapsedMs)} ms）`,
    )
  }
}

function profileSummary(profile: BioProfile): {
  readonly id: string
  readonly name: string
  readonly description?: string
} {
  return {
    id: profile.id,
    name: profile.name,
    ...(profile.description === undefined ? {} : { description: profile.description }),
  }
}

function failure(
  status: ProfileSwitchFailure['status'],
  code: string,
  message: string,
  field?: string,
): ProfileSwitchFailure {
  return {
    ok: false,
    status,
    body: {
      error: {
        code,
        message,
        ...(field === undefined ? {} : { field }),
      },
    },
  }
}
