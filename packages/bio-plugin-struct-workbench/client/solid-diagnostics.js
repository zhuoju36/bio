/**
 * 体块相关诊断码的**界面映射**（P5.1 UI）。
 *
 * 派生层 / 校验器对体块失败一律 fail-closed，并给出 `solid-*` /
 * `member-vertices-*` 前缀的机器可读 code 与**可操作**的中文原文。界面要做的
 * 不是再写一套判定，而是：
 *
 *  - 把已知 code 映射成一句人话（`workbench.issue.code.<code>`），让属性面板 /
 *    校验问题表在只有 code 的地方也能读；
 *  - 识别这些前缀属于**构件级**问题，从而支持"点一行跳到构件"；
 *  - 服务端原文（`message`）始终逐字透出，映射只做补充，不替换原因。
 *
 * 为什么单独一个模块：属性面板与底栏校验表都要回答"这条问题是不是体块的、
 * 属于哪个构件"，两处各写一份前缀表必然漂移（同 `labels.js` 的理由）。
 *
 * 所有函数对畸形输入（非字符串 / null / 未知 code）不抛异常：诊断界面本身
 * 不能成为新的崩溃源。
 */

import { t } from './i18n.js'

/**
 * 体块诊断码前缀（按"哪个集合"分组，顺序即 issueTarget 的匹配顺序）。
 *
 * `member-vertices-*` 也以 `member-` 开头，所以构件归属的匹配结果不变；
 * 单独列出来是为了让"哪些码是体块专属"在一处可读。
 */
export const SOLID_ISSUE_CODE_PREFIXES = Object.freeze(['solid-', 'member-vertices-'])

/** 已知的体块诊断码（与派生层 / 校验器逐字一致）。 */
export const SOLID_ISSUE_CODES = Object.freeze([
  'solid-analysis-unsupported',
  'solid-element-analysis-unsupported',
  'solid-element-load-unsupported',
  'solid-initial-strain-unsupported',
  'solid-prescribed-displacement-unsupported',
  'solid-restraint-axes-unsupported',
  'solid-rotational-load-unsupported',
  'solid-temperature-unsupported',
  'solid-thermal-unsupported',
  'solid-line-load-unsupported',
  'solid-node-axes-unsupported',
  'solid-settlement-unsupported',
  'solid-density-missing',
  'solid-rotational-dof-auto-constrained',
  'solid-frame-connection-hinged',
  // ── P5.2b 材料非线性（hex8-j2）────────────────────────────────
  'solid-tet4-material-nonlinear-unsupported',
  'solid-material-nonlinear-requires-solid',
  'solid-material-nonlinear-member-kind-unsupported',
  'solid-material-nonlinear-mixed-analysis',
  'solid-material-nonlinear-path-unsupported',
  'solid-material-nonlinear-fy-missing',
  'solid-material-geometric-mixed',
  'solid-tl-j2-mixed',
  'solid-j2-in-linear',
  'member-vertices-required',
  'member-vertices-count-invalid',
  'member-vertices-invalid',
  'member-vertices-duplicate',
  'member-vertices-degenerate',
  'member-vertices-ignored',
])

const SOLID_ISSUE_CODE_SET = new Set(SOLID_ISSUE_CODES)

/** 这个 code 是否属于体块（`solid-*` / `member-vertices-*`）；未知字符串返回 false。 */
export function isSolidIssueCode(code) {
  return typeof code === 'string' && SOLID_ISSUE_CODE_PREFIXES.some((prefix) => code.startsWith(prefix))
}

/** code 是否在已知清单里（决定有没有人话映射）。 */
export function isKnownSolidIssueCode(code) {
  return typeof code === 'string' && SOLID_ISSUE_CODE_SET.has(code)
}

/**
 * 诊断码的人话名；未知 / 畸形 code 返回 `undefined`（调用方回退到原始 code）。
 *
 * 为什么查 i18n 表而不是 `if/else`：文案要随语言切换重新求值，映射只存 key。
 */
export function solidIssueCodeLabel(code) {
  if (!isSolidIssueCode(code)) return undefined
  const key = `workbench.issue.code.${code}`
  const text = t(key)
  return text === key ? undefined : text
}

/**
 * 一条诊断的显示文本：`code · 人话名`，没有人话名时只给 code。
 *
 * 服务端原文不在这里拼：它属于 `message`，由调用方逐字显示，避免把"原因"
 * 和"分类"混成一段无法引用的文字。
 */
export function solidIssueCodeText(code) {
  const label = solidIssueCodeLabel(code)
  return label === undefined ? String(code ?? '') : `${String(code)} · ${label}`
}

/**
 * 模型级 solid-* 诊断：派生 warning 只说"整个模型里有实体单元"，没有 `member`
 * 字段（例如自动约束转动自由度、实体-框架共结点铰接）。选中任何体块都应能看到
 * ——它们改变的是"怎么读这份结果"，不是某一根构件独有的问题。
 */
const MODEL_LEVEL_SOLID_CODES = new Set([
  'solid-rotational-dof-auto-constrained',
  'solid-frame-connection-hinged',
])

/** 诊断归属的构件 id：文档校验问题用 `subject`，派生 warning 用 `member`。 */
function ownerMemberId(issue) {
  if (typeof issue?.subject === 'number' && Number.isFinite(issue.subject)) return issue.subject
  if (typeof issue?.member === 'number' && Number.isFinite(issue.member)) return issue.member
  return undefined
}

/**
 * 从问题清单里筛出**与某个体块构件相关**的诊断。
 *
 * 两类来源都要收（同一份界面读两处字段）：
 *  - `documentIssues`：文档校验问题，归属字段是 `subject`；
 *  - `warnings`：派生 warning，归属字段是 `member`。
 *
 * 归属规则：
 *  - 有归属 → 必须等于 `memberId`；
 *  - 没有归属 → 只有 {@link MODEL_LEVEL_SOLID_CODES} 里的模型级 solid-* 才收。
 *
 * 读取时对非数组 / 非对象条目直接跳过（只读打开坏文档时，问题清单本身可能
 * 残缺）；畸形输入返回空数组而不是抛异常。
 *
 * @param {unknown} issues `view.documentIssues` 或 `view.warnings`
 * @param {unknown} memberId 构件 id
 * @returns {readonly {code: string, severity: string, message: string}[]}
 */
export function solidIssuesOf(issues, memberId) {
  if (!Array.isArray(issues)) return []
  if (typeof memberId !== 'number' || !Number.isFinite(memberId)) return []
  const found = []
  for (const issue of issues) {
    if (issue === null || typeof issue !== 'object') continue
    const code = issue.code
    if (!isSolidIssueCode(code)) continue
    const owner = ownerMemberId(issue)
    if (owner === undefined) {
      if (!MODEL_LEVEL_SOLID_CODES.has(code)) continue
    } else if (owner !== memberId) {
      continue
    }
    found.push({
      code: String(code),
      severity: issue.severity === 'error' ? 'error' : 'warning',
      message: typeof issue.message === 'string' ? issue.message : '',
    })
  }
  return found
}

/**
 * 合并两处来源的体块诊断并去重（同一 code + message 只显示一次）。
 *
 * `documentIssues` 与 `warnings` 在服务端是两个口径，偶有同一条问题同时出现；
 * 界面不去重就会把同一句话写两遍。
 */
export function solidIssuesFrom(documentIssues, warnings, memberId) {
  const merged = []
  const seen = new Set()
  for (const issue of [
    ...solidIssuesOf(documentIssues, memberId),
    ...solidIssuesOf(warnings, memberId),
  ]) {
    const key = `${issue.code}\u0000${issue.message}`
    if (seen.has(key)) continue
    seen.add(key)
    merged.push(issue)
  }
  return merged
}
