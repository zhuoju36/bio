/**
 * v8 文档校验码 → 一句可读中文（`workbench.issue.code.<code>`）。
 *
 * 底栏「校验问题」表的 code 列保留**机器可读原文**（可搜索、可引用），title
 * 补一句人话名：用户不必知道 `part-role-material-mismatch` 是什么意思，也能
 * 从悬停里读到"SRC 的钢 part 引用了混凝土"。服务端 `message` 始终逐字显示，
 * 映射只做补充，不替换原因。
 *
 * 未知 code 返回 `undefined`（调用方回退原文），不硬猜。
 */

import { t } from './i18n.js'

/** v8 材料 / 截面 / part / 构件引用相关校验码（与 validate-document.ts 逐字一致）。 */
export const V8_DEFINITION_ISSUE_CODES = Object.freeze([
  // 材料
  'material-id-invalid',
  'material-name-invalid',
  'material-kind-invalid',
  'material-kind-unknown',
  'material-elastic-invalid',
  'material-poisson-invalid',
  'material-density-invalid',
  'material-design-invalid',
  'material-fy-invalid',
  'material-hardening-invalid',
  'material-hardening-without-fy',
  'material-grade-invalid',
  'material-constitutive-invalid',
  'material-color-invalid',
  'material-duplicate',
  'material-missing',
  // part
  'part-id-invalid',
  'part-shape-invalid',
  'part-polygon-unsupported',
  'part-role-invalid',
  'part-role-material-mismatch',
  'part-material-missing',
  'part-geometry-invalid',
  'part-offset-invalid',
  'part-duplicate',
  'part-malformed',
  'part-fiber-invalid',
  'part-rebar-positions-invalid',
  // 截面
  'section-id-invalid',
  'section-name-invalid',
  'section-family-invalid',
  'section-kind-invalid',
  'section-kind-mismatch',
  'section-duplicate',
  'section-parts-invalid',
  'section-parts-missing',
  'section-parts-count-invalid',
  'section-parts-too-few',
  'section-parts-unexpected',
  'section-part-shape-unknown',
  'section-part-role-invalid',
  'section-part-material-missing',
  'section-part-material-invalid',
  'section-part-params-invalid',
  'section-part-params-missing',
  'section-part-params-unknown',
  'section-part-offset-invalid',
  'section-part-outline-invalid',
  'section-part-invalid',
  'section-part-nested-composite',
  'section-composite-meta-missing',
  'section-composite-meta-invalid',
  'section-composite-meta-not-applicable',
  'section-composite-composition-invalid',
  'section-composite-params-ignored',
  'section-composite-principal-angle',
  'section-reference-material-missing',
  'section-thickness-missing',
  'section-thickness-invalid',
  'section-outline-invalid',
  'section-principal-angle-invalid',
  'section-properties-invalid',
  'section-properties-h-invalid',
  'section-params-missing',
  'section-params-invalid',
  'section-params-unknown',
  'section-shape-unknown',
  // 构件 → 截面引用
  'member-section-id-invalid',
  'member-section-missing',
  'member-section-ignored',
  'frame-section-missing',
])

const V8_DEFINITION_ISSUE_CODE_SET = new Set(V8_DEFINITION_ISSUE_CODES)

/** code 是否在已登记映射里（没有映射的码不硬猜）。 */
export function isV8DefinitionIssueCode(code) {
  return typeof code === 'string' && V8_DEFINITION_ISSUE_CODE_SET.has(code)
}

/** 校验码的人话名；未知 / 畸形 code 返回 `undefined`。 */
export function issueCodeLabel(code) {
  if (!isV8DefinitionIssueCode(code)) return undefined
  const key = `workbench.issue.code.${code}`
  const text = t(key)
  return text === key ? undefined : text
}

/** 一条诊断的显示文本：`code · 人话名`；没有映射时只给 code。 */
export function issueCodeText(code) {
  const label = issueCodeLabel(code)
  return label === undefined ? String(code ?? '') : `${String(code)} · ${label}`
}
