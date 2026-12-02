/**
 * 严格的 semver 与包名白名单校验（防止 UI 触发更新时出现参数注入或越权安装包）。
 */

const OFFICIAL_PKG_RE = /^@building-in-one\/[a-z0-9][a-z0-9._-]{0,63}$/
const NPM_PKG_NAME_RE =
  /^(?:@[a-z0-9][a-z0-9._-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,127}$/
const NPM_DIST_OR_VER_RE = /^[0-9A-Za-z._~-]{1,64}$/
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

/**
 * 校验第三方 npm 插件包名是否合法（支持 scoped 与非 scoped，拒绝路径穿越与选项注入）。
 */
export function isValidNpmPackageName(name: string): boolean {
  if (!NPM_PKG_NAME_RE.test(name)) return false
  return !name.includes('..')
}

/**
 * 校验第三方 npm 插件安装说明（`<pkg>` 或 `<pkg>@<version|tag>`），
 * 禁止 shell/cmd.exe 元字符及 `-` 开头选项注入。
 */
export function isValidNpmPackageSpec(spec: string): boolean {
  if (spec === '' || spec.startsWith('-')) return false
  const atIndex = spec.startsWith('@') ? spec.indexOf('@', 1) : spec.indexOf('@')
  if (atIndex === -1) {
    return isValidNpmPackageName(spec)
  }
  const name = spec.slice(0, atIndex)
  const tagOrVer = spec.slice(atIndex + 1)
  if (!isValidNpmPackageName(name)) return false
  if (!NPM_DIST_OR_VER_RE.test(tagOrVer) || tagOrVer.includes('..')) return false
  return true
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
