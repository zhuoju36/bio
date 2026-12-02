/**
 * 语义化版本与版本范围。
 *
 * 只实现插件兼容性检查真正需要的那部分：
 * `^`、`~`、`>=`、`>`、`<=`、`<`、`=`、裸版本、`*`，以及空格（AND）与 `||`（OR）。
 *
 * 范围语义遵循 semver 的常规约定，包括**预发布版本规则**：
 * 带预发布标记的版本（如 `0.2.0-rc.1`）只有在比较集中存在
 * **主次修订号完全相同**且同样带预发布标记的比较项时才匹配。
 * 这条规则让 `^0.1.0` 不会意外地接受 `0.2.0-rc.1`。
 */

/** 解析后的版本号。 */
export interface ParsedVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (string | number)[]
}

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** 解析版本号；格式非法时返回 `undefined`。 */
export function parseVersion(version: string): ParsedVersion | undefined {
  const match = VERSION_RE.exec(version.trim())
  if (!match) return undefined
  const rawPrerelease = match[4]
  const prerelease: (string | number)[] = rawPrerelease
    ? rawPrerelease.split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : []
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  }
}

/** 比较两个版本号：`-1` 表示 a 小于 b，`0` 表示相等，`1` 表示 a 大于 b。 */
export function compareVersions(a: ParsedVersion, b: ParsedVersion): number {
  if (a.major !== b.major) return a.major < b.major ? -1 : 1
  if (a.minor !== b.minor) return a.minor < b.minor ? -1 : 1
  if (a.patch !== b.patch) return a.patch < b.patch ? -1 : 1

  // 无预发布 > 有预发布
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1

  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let i = 0; i < length; i++) {
    const x = a.prerelease[i]
    const y = b.prerelease[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x < y ? -1 : 1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x < y ? -1 : 1
  }
  return 0
}

interface Comparator {
  readonly operator: '>' | '>=' | '<' | '<=' | '=' | '^' | '~'
  readonly version: ParsedVersion
}

function parseComparator(text: string): Comparator | 'any' | undefined {
  const trimmed = text.trim()
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'X') return 'any'

  const match = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(trimmed)
  if (!match) return undefined
  const operator = (match[1] ?? '=') as Comparator['operator']
  const version = parseVersion(match[2]!)
  if (!version) return undefined
  return { operator, version }
}

/** 比较项是否命中。 */
function testComparator(comparator: Comparator | 'any', version: ParsedVersion): boolean {
  if (comparator === 'any') return true
  const cmp = compareVersions(version, comparator.version)
  switch (comparator.operator) {
    case '>':
      return cmp > 0
    case '>=':
      return cmp >= 0
    case '<':
      return cmp < 0
    case '<=':
      return cmp <= 0
    case '=':
      return cmp === 0
    case '^': {
      if (cmp < 0) return false
      const { major, minor, patch } = comparator.version
      const upper =
        major > 0
          ? { major: major + 1, minor: 0, patch: 0, prerelease: [] }
          : minor > 0
            ? { major: 0, minor: minor + 1, patch: 0, prerelease: [] }
            : { major: 0, minor: 0, patch: patch + 1, prerelease: [] }
      return compareVersions(version, upper) < 0
    }
    case '~': {
      if (cmp < 0) return false
      const upper = {
        major: comparator.version.major,
        minor: comparator.version.minor + 1,
        patch: 0,
        prerelease: [],
      }
      return compareVersions(version, upper) < 0
    }
  }
}

/**
 * 判断版本是否落在范围内。
 *
 * 范围为空或非法时返回 `false`——**空范围与非法范围都不当作"全部匹配"**，
 * 因为那会让一份写错的清单静默通过兼容性检查。只有显式的通配符
 * `*` / `x` / `X` 才匹配任意版本。
 */
export function satisfies(version: string, range: string): boolean {
  const parsed = parseVersion(version)
  if (!parsed) return false
  // 空 / 只含空白的范围没有声明任何约束，是"写漏了"而不是"全通过"。
  // 注意不能用 `if (!trimmed)` 顺手把 `*` 也放进来：通配符是显式声明。
  const trimmedRange = range.trim()
  if (trimmedRange === '') return false
  if (trimmedRange === '*') return true

  const alternatives = range.split('||')
  for (const alternative of alternatives) {
    const parts = alternative.trim().split(/\s+/).filter((p) => p.length > 0)
    if (parts.length === 0) continue

    const comparators: (Comparator | 'any')[] = []
    let invalid = false
    for (const part of parts) {
      const parsedComparator = parseComparator(part)
      if (parsedComparator === undefined) {
        invalid = true
        break
      }
      comparators.push(parsedComparator)
    }
    if (invalid) continue

    // 预发布规则：版本带预发布标记时，比较集中必须存在主次修订号相同且带预发布标记的比较项
    if (parsed.prerelease.length > 0) {
      const allowed = comparators.some(
        (c) =>
          c !== 'any' &&
          c.version.prerelease.length > 0 &&
          c.version.major === parsed.major &&
          c.version.minor === parsed.minor &&
          c.version.patch === parsed.patch,
      )
      if (!allowed) continue
    }

    if (comparators.every((c) => testComparator(c, parsed))) return true
  }
  return false
}
