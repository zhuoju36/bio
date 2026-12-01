/**
 * DRAFT 内核（draft-rs 的 `draft_io.js`）的**配置解析**与启动/切换**预检**。
 *
 * ## 为什么需要预检
 *
 * `bio-plugin-cad` 的构造函数需要 `draft_io.js` 的路径（配置 `draftModule` 或
 * 环境变量 `DRAFT_MODULE`）。缺失时 loader 只会在装配报告里记一条
 * 「插件已装载但构造失败（fiber 未进入 ACTIVE）」，而 `struct` profile **不装
 * CAD**，于是：
 *
 * - `BIO_PROFILE=struct` 启动一切正常；
 * - 界面上切到 `cad-only` 时 `runtime.dispose()` 之后 `apply(target)` 才失败，
 *   用户只看到泛化的「装配失败」，且已经被迫离开了原 profile（再回滚）。
 *
 * 这里把「需要 CAD 的 profile 是否拿得到可用内核」提前成**装配前检查**：
 * 启动时失败 → 明确诊断 + 非 0 退出；切换时失败 → dispose 之前 4xx。
 *
 * ## 只做路径解析，不 import
 *
 * 预检**不加载、不执行** `draft_io.js`（那是插件构造后的懒加载行为）。
 * 它只回答「配置指向的是一个存在、绝对、普通、可读的 `.js` 文件吗」。
 * 真正加载失败（wasm 损坏、产物不对）仍由插件在使用时报告。
 *
 * ## 路径从哪来
 *
 * 优先级：显式 `DRAFT_MODULE` → 兼容别名 `BIO_DRAFT_MODULE` → 没有。
 * **没有任何默认/自动探测路径**：平台不硬编码对 draft-rs 仓库位置的依赖，
 * 开发环境路径只出现在文档与启动错误示例里，不进产品代码。
 */

import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { extname, isAbsolute } from 'node:path'

import { composeProfile } from '@building-in-one/bio-core'
import type { BioProfile } from '@building-in-one/bio-core'

/** 主环境变量：与 `bio-plugin-cad` 的约定一致（配置留空时读它）。 */
export const DRAFT_MODULE_ENV = 'DRAFT_MODULE'

/** 兼容别名：只读它就能让 CAD 插件工作（不要求同时设置主变量）。 */
export const DRAFT_MODULE_ALIAS_ENV = 'BIO_DRAFT_MODULE'

/** 启动/切换错误里的示例（开发环境真实路径只写文档，不进代码）。 */
export const DRAFT_MODULE_EXAMPLE = `${DRAFT_MODULE_ENV}=/path/to/draft-rs/pkg/draft_io.js`

/** CAD 插件 id：profile 里出现它就要求 DRAFT 内核。 */
export const CAD_PLUGIN_ID = 'bio-plugin-cad'

/**
 * 预检失败的两类原因（HTTP `error.code` / 启动诊断共用）：
 *
 * - `draft-module-missing`：没配置，或配置的路径不存在；
 * - `draft-module-unreadable`：路径存在层面的配置问题（相对路径、不是普通
 *   文件、不是 `.js`、无读权限、realpath 解析失败）。
 */
export type DraftModuleFailureCode = 'draft-module-missing' | 'draft-module-unreadable'

/** 成功解析到的内核路径（`path` 是 realpath，符号链接已解开）。 */
export interface DraftModuleResolved {
  readonly ok: true
  readonly path: string
  readonly source: typeof DRAFT_MODULE_ENV | typeof DRAFT_MODULE_ALIAS_ENV
}

/** 解析失败：`reason` 是可操作的中文说明，`searched` 是查过的配置来源（按优先级）。 */
export interface DraftModuleFailure {
  readonly ok: false
  readonly code: DraftModuleFailureCode
  readonly reason: string
  readonly searched: readonly string[]
}

export type DraftModuleResolution = DraftModuleResolved | DraftModuleFailure

/**
 * 按优先级读取**显式配置**并校验路径。
 *
 * 不读插件配置（manifest 的 `config.draftModule`）：那是 profile 定义的一部分，
 * 由 CAD 插件自己优先使用；这里只处理部署方的环境变量。如果主变量设置了但
 * 无效，**不会**回退到别名——部署方写了主变量就是明确意图，静默用另一份配置
 * 只会让「设了却还是不对」更难查。
 *
 * @param env 环境变量表（测试可注入；默认 `process.env`）
 */
export function resolveDraftModule(
  env: Readonly<Record<string, string | undefined>> = process.env,
): DraftModuleResolution {
  const primary = normalize(env[DRAFT_MODULE_ENV])
  const alias = normalize(env[DRAFT_MODULE_ALIAS_ENV])

  const chosen:
    | { readonly name: typeof DRAFT_MODULE_ENV; readonly value: string }
    | { readonly name: typeof DRAFT_MODULE_ALIAS_ENV; readonly value: string }
    | undefined =
    primary !== undefined
      ? { name: DRAFT_MODULE_ENV, value: primary }
      : alias !== undefined
        ? { name: DRAFT_MODULE_ALIAS_ENV, value: alias }
        : undefined

  if (chosen === undefined) {
    return {
      ok: false,
      code: 'draft-module-missing',
      reason: `未设置 ${DRAFT_MODULE_ENV}（也没有设置兼容别名 ${DRAFT_MODULE_ALIAS_ENV}）。`,
      searched: [DRAFT_MODULE_ENV, DRAFT_MODULE_ALIAS_ENV],
    }
  }
  // 主变量赢时别名不在查找链里；从别名回退时两个来源都算查过。
  const searched =
    chosen.name === DRAFT_MODULE_ENV
      ? [DRAFT_MODULE_ENV]
      : [DRAFT_MODULE_ENV, DRAFT_MODULE_ALIAS_ENV]

  const raw = chosen.value
  if (!isAbsolute(raw)) {
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason:
        `${chosen.name}=${raw} 不是绝对路径；相对路径会按进程工作目录解析，` +
        '启动与运行时切换可能落到不同文件。请改成绝对路径。',
      searched,
    }
  }

  let realPath: string
  try {
    realPath = realpathSync(raw)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT') {
      return {
        ok: false,
        code: 'draft-module-missing',
        reason: `${chosen.name}=${raw} 指向的文件不存在。`,
        searched,
      }
    }
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason: `${chosen.name}=${raw} 无法解析为真实路径（${messageOf(error)}）。`,
      searched,
    }
  }

  let stats: Stats
  try {
    stats = statSync(realPath)
  } catch (error) {
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason: `${chosen.name}=${raw} 无法读取文件属性（${messageOf(error)}）。`,
      searched,
    }
  }
  if (!stats.isFile()) {
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason:
        `${chosen.name}=${raw} 指向的${stats.isDirectory() ? '是目录' : '不是普通文件'}：` +
        `${realPath}。请指向 draft-rs 的 draft_io.js 文件本身。`,
      searched,
    }
  }

  // `.js` 是 draft-rs 的 Node 产物扩展名；`createRequire` 不能加载 `.mjs`，
  // 早早拒绝比等第一次读图时抛「不是 draft-io 的 WASM 产物」更好定位。
  const extension = extname(realPath)
  if (extension !== '.js') {
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason:
        `${chosen.name}=${raw} 的扩展名是「${extension === '' ? '无扩展名' : extension}」，` +
        '不是 draft-rs 的 Node 产物 .js（例如 draft_io.js）。',
      searched,
    }
  }

  try {
    accessSync(realPath, constants.R_OK)
  } catch (error) {
    return {
      ok: false,
      code: 'draft-module-unreadable',
      reason: `${chosen.name}=${raw} 不可读（${messageOf(error)}）。`,
      searched,
    }
  }

  return { ok: true, path: realPath, source: chosen.name }
}

/**
 * profile 是否需要 CAD 插件（`bio-plugin-cad` 出现在任一装配层）。
 *
 * 用 `composeProfile` 而不是直接扫 layer：同 id 的后层覆盖、`disabled: true`
 * 都在组合阶段处理；预检必须与真正交给 loader 的清单一致，否则会误报/漏报。
 */
export function profileNeedsCad(profile: BioProfile): boolean {
  return composeProfile(profile).manifests.some((manifest) => manifest.id === CAD_PLUGIN_ID)
}

/** 预检发生的位置：只影响错误文案（「当前 profile」 vs 「目标 profile」）。 */
export type DraftModulePreflightPhase = 'startup' | 'switch'

/** 启动预检成功：`required:false` 表示 profile 不需要 CAD，没有解析任何路径。 */
export type DraftModulePreflight =
  | { readonly ok: true; readonly required: false }
  | ({ readonly ok: true; readonly required: true } & DraftModuleResolved)
  | {
      readonly ok: false
      readonly status: 409
      readonly code: DraftModuleFailureCode
      readonly reason: string
      readonly searched: readonly string[]
      readonly message: string
    }

/**
 * 「当前 profile / 目标 profile 是否拿得到可用的 DRAFT 内核」。
 *
 * 不需要 CAD 的 profile（如 `struct`）直接返回 `required:false`，**不要求**
 * `DRAFT_MODULE` 存在；需要 CAD 时解析失败返回带完整可操作文案的失败。
 */
export function preflightDraftModule(options: {
  readonly profile: BioProfile
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly phase: DraftModulePreflightPhase
}): DraftModulePreflight {
  if (!profileNeedsCad(options.profile)) return { ok: true, required: false }

  const resolved = resolveDraftModule(options.env ?? process.env)
  if (resolved.ok) return { ...resolved, required: true }

  const subject =
    options.phase === 'startup'
      ? `当前 profile（${options.profile.id}）`
      : `目标 profile（${options.profile.id}）`
  const next =
    options.phase === 'startup'
      ? `请设置 ${DRAFT_MODULE_EXAMPLE} 后重启服务；不需要图纸时改用 BIO_PROFILE=struct 启动。`
      : `请设置 ${DRAFT_MODULE_EXAMPLE} 后重启服务，或先切回 struct。`
  return {
    ok: false,
    // 请求本身合法，只是**当前部署环境**装不出目标 profile：与
    // profile-switch-busy / needs-confirm 同属 409（不是请求格式错误）。
    status: 409,
    code: resolved.code,
    reason: resolved.reason,
    searched: resolved.searched,
    message:
      `${subject}需要 CAD 插件（${CAD_PLUGIN_ID}），但 DRAFT_MODULE 不可用：` +
      `${resolved.reason}${next}`,
  }
}

/**
 * 把预检解析到的路径交给 CAD 插件（写回 `DRAFT_MODULE`）。
 *
 * 只在变量**原本未设置**时写：显式 `DRAFT_MODULE`（以及插件 manifest 的
 * `config.draftModule`）永远优先于预检结果。`BIO_DRAFT_MODULE` 别名只是输入，
 * CAD 插件只认 `DRAFT_MODULE`，所以别名命中时必须写回，否则预览通过、装配仍失败。
 */
export function adoptDraftModulePath(
  preflight: DraftModulePreflight,
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!preflight.ok || !preflight.required) return
  if (normalize(env[DRAFT_MODULE_ENV]) !== undefined) return
  env[DRAFT_MODULE_ENV] = preflight.path
}

/** 空串与纯空白都视为「未设置」（与 CAD 插件 `config.draftModule || env` 同口径）。 */
function normalize(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const trimmed = value.trim()
  return trimmed === '' ? undefined : trimmed
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
