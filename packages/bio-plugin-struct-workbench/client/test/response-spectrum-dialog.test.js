/**
 * 命名反应谱库对话框的**纯函数层**决策点。
 *
 * 这里锁三件事（UI 只做即时反馈，服务端才是权威；但反馈错了会把用户引到错方向）：
 *  - 草稿 ↔ 文档定义的往返：数值存字符串、非法值不编造；
 *  - 点列校验：周期严格升序、谱值非负、log-log 全正、阻尼 0 ≤ ζ < 1；
 *  - 单位只接受 m/s² / m——量纲写错会让响应差一个 ω² 因子。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  blankResponseSpectrumDraft,
  copyResponseSpectrumDraft,
  responseSpectrumDraftErrors,
  responseSpectrumDraftOf,
  responseSpectrumFromDraft,
  responseSpectrumSummary,
} from '../response-spectrum-dialog.js'

function definition(overrides = {}) {
  return {
    id: 7,
    name: '规范谱',
    points: [
      { period: 0.1, value: 2.5 },
      { period: 1, value: 0.6 },
    ],
    damping: 0.05,
    unit: 'm/s²',
    ...overrides,
  }
}

test('草稿往返：定义 → 草稿 → 定义，点列与阻尼逐位保留', () => {
  const draft = responseSpectrumDraftOf(definition())
  assert.equal(draft.name, '规范谱')
  assert.equal(draft.unit, 'm/s²')
  assert.equal(draft.damping, '0.05')
  assert.deepEqual(draft.points, [
    { period: '0.1', value: '2.5' },
    { period: '1', value: '0.6' },
  ])
  const back = responseSpectrumFromDraft(draft)
  assert.deepEqual(back.points, [
    { period: 0.1, value: 2.5 },
    { period: 1, value: 0.6 },
  ])
  assert.equal(back.damping, 0.05)
  assert.equal(back.unit, 'm/s²')
})

test('草稿：畸形定义按"未给"处理，不编造 0 / NaN', () => {
  const draft = responseSpectrumDraftOf({
    name: 3,
    points: 'bad',
    damping: Number.NaN,
    unit: 'N',
  })
  assert.equal(draft.name, '')
  assert.equal(draft.unit, 'm/s²')
  assert.equal(draft.damping, '0.05')
  assert.deepEqual(draft.points, [{ period: '0', value: '' }])
  assert.deepEqual(responseSpectrumDraftOf(null), blankResponseSpectrumDraft())
})

test('校验：空名 / 重名 / 坏单位 / 坏阻尼 / 点列非升序 / 负值逐项报错', () => {
  const errorsOf = (draft, options = {}) =>
    responseSpectrumDraftErrors(draft, options).map((error) => error.field)

  assert.deepEqual(errorsOf(responseSpectrumDraftOf(definition())), [])

  const blank = blankResponseSpectrumDraft()
  assert.ok(errorsOf(blank).includes('responseSpectrum.name'))
  assert.ok(errorsOf(blank).includes('responseSpectrum.points.0.value'))

  assert.ok(
    errorsOf(responseSpectrumDraftOf(definition()), { spectra: [definition()] }).includes(
      'responseSpectrum.name',
    ),
  )
  assert.ok(
    errorsOf({ ...responseSpectrumDraftOf(definition()), damping: '1' }).includes(
      'responseSpectrum.damping',
    ),
  )
  assert.ok(
    errorsOf({ ...responseSpectrumDraftOf(definition()), unit: 'N' }).includes(
      'responseSpectrum.unit',
    ),
  )

  const unordered = responseSpectrumDraftOf(
    definition({
      points: [
        { period: 1, value: 1 },
        { period: 0.5, value: 2 },
      ],
    }),
  )
  assert.ok(
    errorsOf(unordered).includes('responseSpectrum.points.1.period'),
  )

  const negative = responseSpectrumDraftOf(
    definition({ points: [{ period: 0.1, value: -1 }] }),
  )
  assert.ok(errorsOf(negative).includes('responseSpectrum.points.0.value'))

  const logLog = responseSpectrumDraftOf(
    definition({ interpolation: 'log-log', points: [{ period: 0, value: 1 }] }),
  )
  // log-log 的周期必须 > 0：第 0 点的 period 有专门错误。
  assert.ok(errorsOf(logLog).includes('responseSpectrum.points.0.period'))
})

test('复制与摘要：副本带后缀、摘要写清单位 / 点数 / 引用数', () => {
  const draft = responseSpectrumDraftOf(definition())
  const copy = copyResponseSpectrumDraft(draft)
  assert.equal(copy.name, '规范谱 副本')
  assert.notEqual(copy.points, draft.points)
  assert.equal(responseSpectrumSummary(definition(), 2), 'm/s² · 2 点 · ζ=0.05 · 被 2 个工况引用')
  assert.equal(responseSpectrumSummary(definition(), 0), 'm/s² · 2 点 · ζ=0.05')
})
