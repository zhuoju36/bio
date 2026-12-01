/**
 * 严格的 semver 与包名白名单校验（防止 UI 触发更新时出现参数注入或越权安装包）。
 */

const OFFICIAL_PKG_RE = /^@building-in-one\/[a-z0-9][a-z0-9._-]{0,63}$/
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

export interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: string | undefined
}

export function isAllowedPackageName(name: string): boolean {
  return OFFICIAL_PKG_RE.test(name)
}

export function parseSemver(raw: string): ParsedSemver | null {
  const m = SEMVER_RE.exec(raw.trim())
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4],
  }
}

/**
 * 比较两个 semver：a > b 返回 1，a < b 返回 -1，相等返回 0。
 * 规则：正式版 > 同版本号的预发布版。
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return 0
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1
  if (pa.prerelease === pb.prerelease) return 0
  if (pa.prerelease === undefined) return 1
  if (pb.prerelease === undefined) return -1
  return pa.prerelease > pb.prerelease ? 1 : -1
}

/** 判断从 current 升级到 latest 是否可能包含破坏性变更（主版本变化或 0.x 次版本变化）。 */
export function isBreakingUpgrade(current: string, latest: string): boolean {
  const pc = parseSemver(current)
  const pl = parseSemver(latest)
  if (!pc || !pl) return false
  if (pl.major > pc.major) return true
  if (pc.major === 0 && pl.major === 0 && pl.minor > pc.minor) return true
  return false
}
