/**
 * Link 属性库（v10 / ADR-0100）纯数据层测试。
 *
 * 锁的是契约字段名与校验口径：方向属性（6 DOF × effective/fixed/nonlinear/
 * 非线性参数）、6×6 耦合矩阵、类型必填字段、草稿往返与属性面板摘要。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { setLocale } from '../i18n.js'
import {
  LINK_DOFS,
  LINK_PROPERTY_TYPES,
  blankLinkPropertyDraft,
  directionFieldKeysOfType,
  linkDirectionSummary,
  linkMatrixFromText,
  linkMatrixSummary,
  linkMatrixText,
  linkPropertyBrief,
  linkPropertyDraftOf,
  linkPropertyPayload,
  linkPropertySummaryRows,
  linkPropertyTypeLabel,
  linkCurveFromText,
  newLinkPropertyDraft,
  validateLinkPropertyDraft,
} from '../link-property-model.js'

setLocale('zh-CN')

function linearDraft() {
  const draft = blankLinkPropertyDraft('linear')
  draft.name = '线性弹簧'
  draft.directions.U1.effectiveStiffness = '1000'
  draft.directions.U3.effectiveStiffness = '1e6'
  return draft
}

test('Link 属性类型 / 自由度与契约一致；12 种类型都有显示名', () => {
  assert.deepEqual(LINK_PROPERTY_TYPES, [
    'linear',
    'coupled-linear',
    'multi-linear-elastic',
    'multi-linear-plastic',
    'gap',
    'hook',
    'damper',
    'plastic-wen',
    'rubber-isolator',
    'high-damping-rubber-isolator',
    'friction-isolator',
    'tc-friction-isolator',
  ])
  assert.deepEqual(LINK_DOFS, ['U1', 'U2', 'U3', 'R1', 'R2', 'R3'])
  for (const type of LINK_PROPERTY_TYPES) {
    assert.ok(linkPropertyTypeLabel(type).length > 0, `${type} 应有显示名`)
  }
  assert.ok(directionFieldKeysOfType('gap').includes('stiffness'))
  assert.ok(directionFieldKeysOfType('gap').includes('opening'))
  assert.ok(directionFieldKeysOfType('damper').includes('damping'))
  assert.ok(directionFieldKeysOfType('plastic-wen').includes('yieldStrength'))
  assert.ok(directionFieldKeysOfType('friction-isolator').includes('radius'))
})

test('linear 草稿：六个方向写 effectiveStiffness；全 0 拒绝，非零通过', () => {
  const empty = blankLinkPropertyDraft('linear')
  empty.name = '全 0'
  const zero = validateLinkPropertyDraft(empty)
  assert.ok(
    zero.errors.some(
      (error) => error.field === 'linkProperty.directions' && /全为 0/.test(error.message),
    ),
  )
  const valid = validateLinkPropertyDraft(linearDraft())
  assert.deepEqual(valid.errors, [])
  assert.equal(valid.values.name, '线性弹簧')
  assert.equal(valid.values.type, 'linear')
  assert.equal(valid.values.directions.U1.effectiveStiffness, 1000)
  assert.equal(valid.values.directions.U2.effectiveStiffness, 0)
  assert.equal(valid.values.directions.U1.fixed, undefined, '未勾选 fixed 不写 false')
  // 被禁用方向不写进 values。
  const partial = blankLinkPropertyDraft('linear')
  partial.name = '单向'
  partial.directions.U2.enabled = false
  partial.directions.U3.enabled = false
  partial.directions.R1.enabled = false
  partial.directions.R2.enabled = false
  partial.directions.R3.enabled = false
  partial.directions.U1.effectiveStiffness = '5e5'
  const partialResult = validateLinkPropertyDraft(partial)
  assert.deepEqual(partialResult.errors, [])
  assert.deepEqual(Object.keys(partialResult.values.directions), ['U1'])
})

test('linear fixed 方向即使 effectiveStiffness=0 也算连接；负 / 非有限报字段错误', () => {
  const fixed = blankLinkPropertyDraft('linear')
  fixed.name = '固定'
  fixed.directions.U2.fixed = true
  const ok = validateLinkPropertyDraft(fixed)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.values.directions.U2.fixed, true)
  assert.equal(ok.values.directions.U2.effectiveStiffness, 0)

  const bad = blankLinkPropertyDraft('linear')
  bad.name = '坏'
  bad.directions.U1.effectiveStiffness = '-1'
  bad.directions.U3.effectiveStiffness = 'abc'
  const result = validateLinkPropertyDraft(bad)
  assert.ok(result.errors.some((error) => error.field === 'linkProperty.directions.U1.effectiveStiffness'))
  assert.ok(result.errors.some((error) => error.field === 'linkProperty.directions.U3.effectiveStiffness'))
})

test('gap / hook：需要非线性刚度与初始开口；合法值写入 directions', () => {
  const gap = blankLinkPropertyDraft('gap')
  gap.name = '间隙'
  gap.directions.U1.effectiveStiffness = '0'
  const missing = validateLinkPropertyDraft(gap)
  assert.ok(missing.errors.some((error) => /缺少 非线性刚度/.test(error.message)))
  assert.ok(missing.errors.some((error) => /缺少 初始开口/.test(error.message)))
  for (const dof of LINK_DOFS) {
    gap.directions[dof].stiffness = '1e5'
    gap.directions[dof].opening = dof.startsWith('U') ? '0.002' : '0.001'
  }
  const ok = validateLinkPropertyDraft(gap)
  assert.deepEqual(ok.errors, [])
  assert.equal(ok.values.directions.U1.stiffness, 1e5)
  assert.equal(ok.values.directions.U1.opening, 0.002)
})

test('damper / plastic-wen / 多线性 / 摩擦摆：类型必填字段与曲线解析', () => {
  const damper = blankLinkPropertyDraft('damper')
  damper.name = '阻尼器'
  const missingDamper = validateLinkPropertyDraft(damper)
  assert.ok(missingDamper.errors.some((error) => /缺少 黏滞系数/.test(error.message)))
  for (const dof of LINK_DOFS) {
    damper.directions[dof].damping = '1e4'
    damper.directions[dof].dampingExponent = '0.7'
  }
  const damperOk = validateLinkPropertyDraft(damper)
  assert.deepEqual(damperOk.errors, [])
  assert.equal(damperOk.values.directions.U1.damping, 1e4)
  assert.equal(damperOk.values.directions.U1.dampingExponent, 0.7)

  const wen = blankLinkPropertyDraft('plastic-wen')
  wen.name = 'Wen'
  const missingWen = validateLinkPropertyDraft(wen)
  assert.ok(missingWen.errors.some((error) => /缺少 屈服强度/.test(error.message)))
  for (const dof of LINK_DOFS) {
    wen.directions[dof].yieldStrength = '5000'
    wen.directions[dof].yieldExponent = '2'
  }
  const wenOk = validateLinkPropertyDraft(wen)
  assert.deepEqual(wenOk.errors, [])
  assert.equal(wenOk.values.directions.U1.yieldStrength, 5000)

  const multi = blankLinkPropertyDraft('multi-linear-elastic')
  multi.name = '多线性'
  multi.directions.U1.effectiveStiffness = '0'
  multi.directions.U2.enabled = false
  multi.directions.U3.enabled = false
  multi.directions.R1.enabled = false
  multi.directions.R2.enabled = false
  multi.directions.R3.enabled = false
  multi.directions.U1.curve = '0, 100\n0.01, 1000'
  const multiOk = validateLinkPropertyDraft(multi)
  assert.deepEqual(multiOk.errors, [])
  assert.deepEqual(multiOk.values.directions.U1.curve, [
    { displacement: 0, force: 100 },
    { displacement: 0.01, force: 1000 },
  ])
  const badCurve = linkCurveFromText('0, 100\n0, 200')
  assert.equal(badCurve.ok, false)
  assert.match(badCurve.message, /严格大于/)
  const shortCurve = {
    ...multi,
    directions: { ...multi.directions, U1: { ...multi.directions.U1, curve: '0, 100' } },
  }
  assert.ok(
    validateLinkPropertyDraft(shortCurve).errors.some((error) => /至少需要 2 个/.test(error.message)),
  )

  const friction = blankLinkPropertyDraft('friction-isolator')
  friction.name = '摩擦摆'
  const missingFriction = validateLinkPropertyDraft(friction)
  assert.ok(missingFriction.errors.some((error) => /缺少 摩擦摆半径/.test(error.message)))
  assert.ok(missingFriction.errors.some((error) => /缺少摩擦系数/.test(error.message)))
  for (const dof of LINK_DOFS) {
    friction.directions[dof].radius = '2'
    friction.directions[dof].frictionCoefficientSlow = '0.05'
  }
  const frictionOk = validateLinkPropertyDraft(friction)
  assert.deepEqual(frictionOk.errors, [])
  assert.equal(frictionOk.values.directions.U1.radius, 2)
  assert.equal(frictionOk.values.directions.U1.frictionCoefficientSlow, 0.05)
})

test('默认刚性连接切到多线性弹性：固结方向不要求曲线，取消固结后才报缺失', () => {
  const draft = newLinkPropertyDraft()
  draft.name = '默认刚性切多线性'
  draft.type = 'multi-linear-elastic'

  // 默认六个方向都固结：与内核校验一致，不应强制填写不起作用的曲线。
  const fixedResult = validateLinkPropertyDraft(draft)
  assert.deepEqual(fixedResult.errors, [])
  assert.equal(fixedResult.values.directions.U1.fixed, true)
  assert.equal(fixedResult.values.directions.R3.fixed, true)

  // 只放开 U1：它需要曲线；其它仍固结的方向不跟着报错。
  draft.directions.U1.fixed = false
  const unfixedResult = validateLinkPropertyDraft(draft)
  assert.deepEqual(
    unfixedResult.errors.map((error) => error.field),
    ['linkProperty.directions.U1.curve'],
  )

  // 一旦给了曲线，未固结方向即可通过；默认固结的其它方向仍无需补参数。
  draft.directions.U1.curve = '0, 0\n0.01, 1000'
  assert.deepEqual(validateLinkPropertyDraft(draft).errors, [])
})

test('coupled-linear：36 个行主序数 / 对称检查；可选阻尼矩阵', () => {
  const draft = blankLinkPropertyDraft('coupled-linear')
  draft.name = '耦合'
  const missing = validateLinkPropertyDraft(draft)
  assert.ok(missing.errors.some((error) => /需要 6×6/.test(error.message)))
  const matrix = Array.from({ length: 36 }, (_, index) => (index % 7 === 0 ? 1e6 : 0))
  draft.coupledStiffness = linkMatrixText(matrix)
  const ok = validateLinkPropertyDraft(draft)
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.values.coupledStiffness, matrix)
  assert.equal(ok.errors.length, 0)
  // 不对称：第 (1,2) 项与 (2,1) 不同。
  const asymmetric = matrix.slice()
  asymmetric[1] = 10
  const parsed = linkMatrixFromText(asymmetric.join(' '))
  assert.equal(parsed.ok, false)
  assert.match(parsed.message, /必须对称/)
  const short = linkMatrixFromText('1 2 3')
  assert.equal(short.ok, false)
  assert.match(short.message, /36 个数/)
})

test('草稿往返：values → 草稿 → values 保持字段；摘要显示类型 / 方向 / 6×6', () => {
  const draft = linearDraft()
  draft.directions.U2.fixed = true
  draft.directions.U2.effectiveDamping = '25'
  draft.directions.R1.effectiveStiffness = '1e5'
  const validated = validateLinkPropertyDraft(draft)
  assert.deepEqual(validated.errors, [])
  const property = { id: 'linkprop-1', ...validated.values }
  const round = linkPropertyDraftOf(property)
  const again = validateLinkPropertyDraft(round, { selfId: 'linkprop-1', properties: [property] })
  assert.deepEqual(again.errors, [])
  assert.deepEqual(again.values, validated.values)

  const rows = linkPropertySummaryRows({
    id: 'linkprop-2',
    name: '耦合',
    type: 'coupled-linear',
    directions: { U1: { effectiveStiffness: 1e6, fixed: true } },
    coupledStiffness: Array.from({ length: 36 }, (_, index) => (index === 0 ? 1e6 : index === 7 ? 1e6 : 0)),
  })
  const labels = rows.map((row) => row.label)
  assert.ok(labels.includes('类型'))
  assert.ok(labels.includes('方向 U1'))
  assert.ok(labels.includes('耦合刚度矩阵'))
  assert.match(rows.find((row) => row.label === '方向 U1').value, /固结/)
  assert.match(rows.find((row) => row.label === '耦合刚度矩阵').value, /K11=1e6/)
  assert.equal(
    linkMatrixSummary([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    '6×6 矩阵全 0',
  )

  const doc = { linkProperties: [property] }
  assert.equal(linkPropertyBrief(doc, { linkPropertyId: 'linkprop-1' }).missing, false)
  assert.match(linkPropertyBrief(doc, { linkPropertyId: 'linkprop-1' }).text, /线性弹簧/)
  assert.equal(linkPropertyBrief(doc, { linkPropertyId: 'nope' }).missing, true)
  assert.equal(linkPropertyBrief(doc, {}), undefined)
  assert.match(linkDirectionSummary('U1', { effectiveStiffness: 1e6, effectiveDamping: 10 }), /ke=1e6 N\/m/)
  assert.match(linkDirectionSummary('R1', { effectiveStiffness: 1e5 }), /N·m\/rad/)
})

test('payload：create / update / delete 形状与 saveLinkProperty 约定一致', () => {
  const draft = linearDraft()
  const values = validateLinkPropertyDraft(draft).values
  assert.deepEqual(linkPropertyPayload(draft, values, { action: 'create' }), {
    action: 'create',
    linkProperty: values,
  })
  assert.deepEqual(linkPropertyPayload(draft, values, { action: 'update', id: 'linkprop-1' }), {
    action: 'update',
    id: 'linkprop-1',
    linkProperty: values,
  })
  assert.deepEqual(linkPropertyPayload(draft, values, { action: 'delete', id: 'linkprop-1' }), {
    action: 'delete',
    id: 'linkprop-1',
  })
})

test('校验消息使用本地化字段名与类型名，不暴露内部键', () => {
  const linear = linearDraft()
  linear.mass = '-1'
  linear.rotInertia = ['1', 'abc', '']
  linear.directions.U1.effectiveStiffness = 'abc'
  const linearText = validateLinkPropertyDraft(linear).errors
    .map((error) => error.message)
    .join('\n')
  assert.match(linearText, /质量 必须是非负的有限数/u)
  assert.match(linearText, /转动惯量 必须是 3 个有限数/u)
  assert.match(linearText, /U1：有效刚度 ke 必填/u)
  assert.doesNotMatch(
    linearText,
    /\b(?:mass|rotInertia|effectiveStiffness|frequencyDependent|stiffness|opening|yieldStrength)\b/u,
  )

  const gap = blankLinkPropertyDraft('gap')
  gap.name = '间隙'
  gap.directions.U1.effectiveStiffness = '0'
  const gapText = validateLinkPropertyDraft(gap).errors
    .map((error) => error.message)
    .join('\n')
  assert.match(gapText, /缺少 非线性刚度 k/u)
  assert.match(gapText, /缺少 初始开口/u)
  assert.doesNotMatch(gapText, /stiffness|opening|gap/u)

  const invalidType = linearDraft()
  invalidType.type = 'not-a-type'
  const typeText = validateLinkPropertyDraft(invalidType).errors
    .map((error) => error.message)
    .join('\n')
  assert.match(typeText, /线性 \/ 耦合线性/u)
  assert.doesNotMatch(typeText, /linear|coupled-linear/u)
})
