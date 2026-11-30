/**
 * OCCT 版本号解析与比较（K4）。
 *
 * 为什么单独一个模块：发布包清单（`packaging.ts`）与运行时发现
 * （`discovery.ts`）都要判断"这个 sidecar 是不是基于我们期望的 OCCT 构建的"。
 * 两处各写一套比较只会漂移，还会让错误信息里的版本口径（`7.9` vs `7.9.1`）
 * 不一致。
 *
 * 规则刻意保守：
 *  - OCCT 的版本形如 `7.9.1`（版本头里的 `OCC_VERSION_COMPLETE`）；补丁位
 *    可以缺省；
 *  - 比较只按数字段，忽略 `-rc` / `+build` 之类后缀（上游正式 tag 没有这些，
 *    真出现时按主版本比较，错误信息里仍显示原始字符串）；
 *  - **期望值写成 `7.9` 时接受任意 `7.9.x`**，写成 `7.9.1` 时要求补丁位也相等。
 *    这样"跟随次版本"和"钉死补丁版本"两种意图都能表达。
 */

/** 解析后的 OCCT 版本。 */
export interface OcctVersion {
  readonly major: number
  readonly minor: number
  /** 缺省为 `null`：例如期望值只写到 `7.9`。 */
  readonly patch: number | null
  /** 原始字符串（错误信息用，不做归一化）。 */
  readonly raw: string
}

const VERSION_PATTERN = /^(\d+)\.(\d+)(?:\.(\d+))?(?:[-+][0-9A-Za-z.+-]+)?$/

/**
 * 解析 OCCT 版本；不是 `major.minor[.patch][-suffix]` 时返回 `null`。
 *
 * 不抛异常：版本来自另一个程序（握手）或发布包清单，坏值是**运行时事实**，
 * 调用方要把"无法解析"翻译成可读错误，而不是让解析器先炸。
 */
export function parseOcctVersion(value: unknown): OcctVersion | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  const match = VERSION_PATTERN.exec(text)
  if (match === null) return null
  const major = Number(match[1])
  const minor = Number(match[2])
  const patchText = match[3]
  const patch = patchText === undefined ? null : Number(patchText)
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor)) return null
  if (patch !== null && !Number.isSafeInteger(patch)) return null
  return { major, minor, patch, raw: text }
}

/** 把解析结果格式化成 `7.9.1` / `7.9`（不保留后缀）。 */
export function formatOcctVersion(version: OcctVersion): string {
  return version.patch === null
    ? `${version.major}.${version.minor}`
    : `${version.major}.${version.minor}.${version.patch}`
}

/**
 * 比较两个版本的数字段：`a < b` 返回负数，相等返回 0，`a > b` 正数。
 *
 * 缺补丁位按 0 参与排序（`7.9` 与 `7.9.0` 视为同一排序位置），但
 * {@link occtVersionMatches} 会保留"期望值是否钉死补丁位"的语义。
 */
export function compareOcctVersions(a: OcctVersion, b: OcctVersion): number {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  return (a.patch ?? 0) - (b.patch ?? 0)
}

/**
 * 实际版本是否满足期望版本。
 *
 * 期望值没有补丁位（`7.9`）时只看主/次版本；有补丁位时必须完全相等。
 */
export function occtVersionMatches(expected: OcctVersion, actual: OcctVersion): boolean {
  if (expected.major !== actual.major) return false
  if (expected.minor !== actual.minor) return false
  if (expected.patch === null) return true
  return expected.patch === actual.patch
}
