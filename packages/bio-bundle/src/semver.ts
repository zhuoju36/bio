/**
 * 简化 semver：bundle 契约只需要"版本合法 + 区间判定"。
 *
 * 有意**不**引入依赖（AGENTS.md：先看已有依赖；但一个 40 行的判定器比
 * 给契约包加运行时依赖更轻，且行为完全可测）。边界写在这里：
 *
 *  - 支持 `^`、`~`、`>=`、`>`、`<=`、`<`、`=`、精确版本、`*` 与 `||`；
 *  - **不支持** `x` 通配（除裸 `*`）、连字符区间、`npm:` 别名、tag；
 *  - 预发布版本按 semver 排序参与比较，但不实现"默认排除预发布"规则。
 *
 * 后续接安装器/registry 时若要完整 semver 语义，应换成成熟实现并同步
 * `docs/bundle.md` 的说明——这里保持简单是因为 bundle 版本由本仓库自己发。
 */

/** 解析后的 semver。 */
export interface Semver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  /** 预发布标识；空数组表示正式版。 */
  readonly prerelease: readonly string[]
}

type Operator = '>' | '>=' | '<' | '<=' | '='

interface Comparator {
  readonly op: Operator
  readonly version: Semver
}

const NUMERIC = /^(0|[1-9]\d*)$/
const IDENTIFIER = /^[0-9A-Za-z-]+$/

/** 解析 semver；非法返回 null（不抛异常，校验器靠它报问题）。 */
export function parseSemver(input: string): Semver | null {
  if (typeof input !== 'string') return null
  const text = input.trim()
  if (text === '') return null

  const plus = text.indexOf('+')
  const withoutBuild = plus >= 0 ? text.slice(0, plus) : text
  if (plus >= 0) {
    const build = text.slice(plus + 1)
    if (build === '' || !/^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/.test(build)) return null
  }

  const dash = withoutBuild.indexOf('-')
  const core = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild
  const prereleaseText = dash >= 0 ? withoutBuild.slice(dash + 1) : ''

  const parts = core.split('.')
  if (parts.length !== 3) return null
  const numbers: number[] = []
  for (const part of parts) {
    if (!NUMERIC.test(part)) return null
    numbers.push(Number(part))
  }

  let prerelease: string[] = []
  if (dash >= 0) {
    if (prereleaseText === '') return null
    const identifiers = prereleaseText.split('.')
    if (identifiers.some((identifier) => !IDENTIFIER.test(identifier))) return null
    prerelease = identifiers
  }

  const [major, minor, patch] = numbers
  if (major === undefined || minor === undefined || patch === undefined) return null
  return { major, minor, patch, prerelease }
}

/** semver 排序比较；解析失败视为排在最后（仅用于 `>=` 等判定）。 */
export function compareSemver(left: Semver, right: Semver): number {
  if (left.major !== right.major) return left.major < right.major ? -1 : 1
  if (left.minor !== right.minor) return left.minor < right.minor ? -1 : 1
  if (left.patch !== right.patch) return left.patch < right.patch ? -1 : 1
  return comparePrerelease(left.prerelease, right.prerelease)
}

function comparePrerelease(left: readonly string[], right: readonly string[]): number {
  if (left.length === 0 && right.length === 0) return 0
  // 有预发布标识的版本 **小于** 同号正式版。
  if (left.length === 0) return 1
  if (right.length === 0) return -1

  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined || b === undefined) break
    if (a === b) continue
    const aNumeric = NUMERIC.test(a)
    const bNumeric = NUMERIC.test(b)
    if (aNumeric && bNumeric) return Number(a) < Number(b) ? -1 : 1
    // 数字标识 < 字母标识
    if (aNumeric) return -1
    if (bNumeric) return 1
    return a < b ? -1 : 1
  }
  if (left.length === right.length) return 0
  return left.length < right.length ? -1 : 1
}

/** 某个区间表达式是否语法合法。 */
export function isValidSemverRange(range: string): boolean {
  return parseRange(range) !== null
}

/** 版本是否满足区间表达式。参数非法时返回 false（由校验器单独报语法错）。 */
export function satisfiesSemverRange(version: string, range: string): boolean {
  const parsed = parseSemver(version)
  if (parsed === null) return false
  const alternatives = parseRange(range)
  if (alternatives === null) return false
  return alternatives.some((comparators) =>
    comparators.every((comparator) => matchesComparator(parsed, comparator)),
  )
}

function matchesComparator(version: Semver, comparator: Comparator): boolean {
  const order = compareSemver(version, comparator.version)
  switch (comparator.op) {
    case '>':
      return order > 0
    case '>=':
      return order >= 0
    case '<':
      return order < 0
    case '<=':
      return order <= 0
    case '=':
      return order === 0
  }
}

/** `||` 分隔的多个备选；每个备选内空白分隔多个比较符（AND）。 */
function parseRange(range: string): Comparator[][] | null {
  if (typeof range !== 'string') return null
  const text = range.trim()
  if (text === '') return null

  const alternatives: Comparator[][] = []
  for (const alternativeText of text.split('||')) {
    const alternative = alternativeText.trim()
    if (alternative === '') return null
    const comparators: Comparator[] = []
    for (const token of alternative.split(/\s+/)) {
      if (token === '*' || token === 'x' || token === 'X') continue
      const parsed = parseComparator(token)
      if (parsed === null) return null
      comparators.push(...parsed)
    }
    alternatives.push(comparators)
  }
  return alternatives
}

type Prefix = '' | '>=' | '<=' | '>' | '<' | '=' | '^' | '~'

const PREFIXES: readonly Exclude<Prefix, ''>[] = ['>=', '<=', '>', '<', '=', '^', '~']

function parseComparator(token: string): Comparator[] | null {
  let prefix: Prefix = ''
  let rest = token
  for (const candidate of PREFIXES) {
    if (token.startsWith(candidate)) {
      prefix = candidate
      rest = token.slice(candidate.length)
      break
    }
  }
  const version = parseSemver(rest)
  if (version === null) return null

  switch (prefix) {
    case '':
    case '=':
      return [{ op: '=', version }]
    case '^':
      return [
        { op: '>=', version },
        { op: '<', version: caretUpperBound(version) },
      ]
    case '~':
      return [
        { op: '>=', version },
        { op: '<', version: { major: version.major, minor: version.minor + 1, patch: 0, prerelease: [] } },
      ]
    case '>':
      return [{ op: '>', version }]
    case '>=':
      return [{ op: '>=', version }]
    case '<':
      return [{ op: '<', version }]
    case '<=':
      return [{ op: '<=', version }]
  }
}

/**
 * `^` 的上界按 semver 的"最左非零位"规则：
 * `^1.2.3` → `<2.0.0`；`^0.2.3` → `<0.3.0`；`^0.0.3` → `<0.0.4`。
 */
function caretUpperBound(version: Semver): Semver {
  if (version.major > 0) {
    return { major: version.major + 1, minor: 0, patch: 0, prerelease: [] }
  }
  if (version.minor > 0) {
    return { major: 0, minor: version.minor + 1, patch: 0, prerelease: [] }
  }
  return { major: 0, minor: 0, patch: version.patch + 1, prerelease: [] }
}
