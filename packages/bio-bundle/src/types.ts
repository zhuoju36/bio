/**
 * bundle 契约：**一个可组合的装配单元**。
 *
 * 定位与边界（见 `docs/bundle.md`）：
 *
 *  - profile 是"这次装哪些插件"的命名组合；
 *  - **bundle 是这个组合的可分发单位**：带版本、发布者、权限声明的清单，
 *    可以整体安装、锁版本、被 addon 扩展。
 *  - 本包**只做契约与组合**：不解析文件系统、不联网、不安装、不做 UI。
 *    安装器（读 registry、校验签名、写锁文件）是后续独立一层。
 *
 * 为什么 bundle 复用 `ProfileLayer` 而不是自造插件清单：装配的最终产物仍然
 * 是 `BioProfile`，复用 bio-core 的层/manifest 类型让"组合"只需拼接层，
 * 不需要在两套条目模型之间转换。
 */

import type { BioProfile, PluginManifest, ProfileLayer } from '@building-in-one/bio-core'

export type { BioProfile, PluginManifest, ProfileLayer }

/** base 是装配的起点；addon 只能叠在 base 之上。 */
export type BioBundleKind = 'base' | 'addon'

/**
 * 发布者元数据。
 *
 * `official` / `verified` **只是展示与信任提示**：不参与排序、不授予权限、
 * 不自动允许覆盖。官方与第三方 bundle 走完全相同的组合规则——这是本契约的
 * 核心不变量，否则"官方"就等于一个隐式特权层，用户无法从 lock 里看出来。
 */
export interface BioBundlePublisher {
  readonly id: string
  readonly name?: string
  /** 仅展示/信任元数据；不参与排序、不授予权限。 */
  readonly official?: boolean
  /** 仅展示/信任元数据；不参与排序、不授予权限。 */
  readonly verified?: boolean
}

/** addon 声明自己扩展哪个 base（可带版本区间）。 */
export interface BioBundleExtends {
  readonly bundle: string
  readonly range?: string
}

/** 一个 bundle 的清单。 */
export interface BioBundleManifest {
  readonly schemaVersion: 1
  readonly kind: BioBundleKind
  /** bundle id，全局唯一（小写字母/数字/`.-_`）。 */
  readonly id: string
  readonly name: string
  readonly description?: string
  /** bundle 自身版本，必须是合法 semver。 */
  readonly version: string
  readonly publisher: BioBundlePublisher
  /**
   * addon 必填：声明扩展的 base。字符串形式等价于 `{ bundle: '...' }`。
   * base 忽略该字段。
   */
  readonly extends?: string | BioBundleExtends
  /** **有序**的清单层；顺序即装配顺序（见 composeBundles）。 */
  readonly layers: readonly ProfileLayer[]
  /** 合并后去重；只进 lock 供 UI/审计展示，不改变装配。 */
  readonly capabilities?: readonly string[]
  /**
   * 声明的权限，如 `ui.ribbon` / `cad.write` / `ai.tools` / `profile.override`。
   * 第一版由组合器校验（overrides 需要 `profile.override`），不实现运行时授权。
   */
  readonly permissions?: readonly string[]
  /**
   * 要**显式替换**的 layer id。必须同时满足：
   *  1. `permissions` 含 `profile.override`；
   *  2. 目标 layer 在 base 或更早的 addon 中已存在；
   *  3. 本 addon 提供一个**同 id** 的 layer。
   */
  readonly overrides?: readonly string[]
  /** 声明互斥的 bundle id；命中任一已装配 bundle 即整体失败。 */
  readonly conflicts?: readonly string[]
  /** 兼容范围。第一版只校验 `bio`；缺省视为兼容。 */
  readonly engines?: { readonly bio?: string }
  /**
   * addon 的叠加顺序（默认 0，升序，稳定排序）。
   *
   * 只有显式的 `order` 才改变顺序；**publisher 不参与排序**。
   */
  readonly order?: number
}

/** composeBundles 的输入。 */
export interface BioBundleComposeInput {
  readonly base: BioBundleManifest
  readonly addons?: readonly BioBundleManifest[]
  /** 宿主 BiO 版本；给了才校验 `engines.bio`。 */
  readonly bioVersion?: string
}

/**
 * 一条可读诊断。
 *
 * 第一版**只有错误级**：diagnostics 非空即表示组合失败、不产出 profile
 * （见 {@link BioBundleComposition.ok}）。code 供测试/UI 稳定判断，
 * message 是给用户看的中文。
 */
export interface BioBundleDiagnostic {
  readonly code: string
  readonly message: string
  /** 出问题的 bundle id。 */
  readonly bundle?: string
  /** 出问题的 layer id。 */
  readonly layer?: string
  /** 出问题的 manifest id 或校验路径（如 `layers[0].bundle`）。 */
  readonly manifest?: string
}

/** lock 里记录的 bundle。 */
export interface BioBundleLockBundle {
  readonly id: string
  readonly version: string
  readonly publisherId: string
  readonly kind: BioBundleKind
}

/**
 * lock 里记录的层：`id` 是 layer id（`ProfileLayer.bundle`），
 * `bundle` 是**提供该层的 bundle id**（覆盖后记录替换者）。
 */
export interface BioBundleLockLayer {
  readonly id: string
  readonly bundle: string
  readonly manifests: readonly string[]
}

/**
 * 解析结果。**确定性**：同一组输入产生逐字节相同的 lock
 * （`generatedAt` 不写入，因此不存在时间戳噪声）。
 */
export interface BioBundleLock {
  readonly schemaVersion: 1
  readonly profileId: string
  readonly bundles: readonly BioBundleLockBundle[]
  readonly layers: readonly BioBundleLockLayer[]
  /** 合并去重后**排序**的能力集合（与 addon 输入顺序无关）。 */
  readonly capabilities: readonly string[]
  readonly generatedAt?: string
}

/** 组合结果。 */
export interface BioBundleComposition {
  /** 组合是否成功；等价于 `profile !== null`。 */
  readonly ok: boolean
  /** 全有或全无：失败时为 null，绝不返回半装配的 profile。 */
  readonly profile: BioProfile | null
  readonly lock: BioBundleLock | null
  readonly diagnostics: readonly BioBundleDiagnostic[]
  /** 实际应用的 bundle id（base 在前，addons 按装配顺序）；失败时为空。 */
  readonly applied: readonly string[]
}

/** 一条清单校验问题（路径 + 中文说明）。 */
export interface BioBundleIssue {
  /** 问题字段路径，如 `layers[0].manifests[1].id`。 */
  readonly path: string
  readonly message: string
  /**
   * 可选的稳定问题码，供 compose/UI 区分语义（如 `override.permission`）。
   * 契约字段仍是 path/message；没有 code 的问题统一归为 `bundle.invalid`。
   */
  readonly code?: string
}
