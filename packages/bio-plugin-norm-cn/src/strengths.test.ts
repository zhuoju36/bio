import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONCRETE_STRENGTH_TABLE_SOURCE,
  concreteStrength,
  listConcreteGrades,
  listSteelGrades,
  normalizeSteelGrade,
  STEEL_STRENGTH_TABLE_SOURCE,
  steelStrength,
  steelStrengthConservative,
} from './strengths.ts'

/**
 * 强度表的**独立参照**：下面的数值是照规范原表逐格抄进来的（N/mm²），
 * 不从被测实现推导。表号：
 *
 *  - 钢：GB 50017-2017 表 4.4.1（Q355 行按 2019-07 勘误：Q345→Q355、fy +10 MPa，
 *    f/fv/fce/fu 不变）；
 *  - 混凝土：GB 50010-2010 表 4.1.4-1（fc）/ 表 4.1.4-2（ft）。
 *
 * 断言写成 `值 × 1e6`，既核对数值也核对单位（文档层一律 Pa）。
 */

const MPA = 1e6

function steel(grade: string, thicknessMm?: number) {
  const value = thicknessMm === undefined ? steelStrength(grade) : steelStrength(grade, thicknessMm)
  assert.ok(value !== undefined, `钢牌号 ${grade} 应该有表值`)
  return value
}

/* ─────────────────────────── 钢：逐牌号抽查 ─────────────────────────── */

test('钢 Q235（≤16 mm）：f=215、fy=235、fv=125 MPa，逐位一致', () => {
  const row = steel('Q235')
  assert.equal(row.grade, 'Q235')
  assert.equal(row.f, 215 * MPA)
  assert.equal(row.fy, 235 * MPA)
  assert.equal(row.fv, 125 * MPA)
  assert.deepEqual(row.thicknessRange, [0, 16])
})

test('钢 Q355（≤16 mm）：f=305、fy=355、fv=175 MPa（2019 勘误后的行）', () => {
  const row = steel('Q355')
  assert.equal(row.f, 305 * MPA)
  assert.equal(row.fy, 355 * MPA)
  assert.equal(row.fv, 175 * MPA)
})

test('钢 Q390（≤16 mm）：f=345、fy=390、fv=200 MPa', () => {
  const row = steel('Q390')
  assert.equal(row.f, 345 * MPA)
  assert.equal(row.fy, 390 * MPA)
  assert.equal(row.fv, 200 * MPA)
})

test('钢 Q420（≤16 mm）：f=375、fy=420、fv=215 MPa', () => {
  const row = steel('Q420')
  assert.equal(row.f, 375 * MPA)
  assert.equal(row.fy, 420 * MPA)
  assert.equal(row.fv, 215 * MPA)
})

/* ─────────────────────────── 钢：厚度分组 ─────────────────────────── */

test('钢 Q355 的厚度分组：>16~40、>40~63、>63~80、>80~100 逐档查表', () => {
  assert.deepEqual(steel('Q355', 20).thicknessRange, [16, 40])
  assert.equal(steel('Q355', 20).fy, 345 * MPA)
  assert.equal(steel('Q355', 20).f, 295 * MPA)
  assert.equal(steel('Q355', 20).fv, 170 * MPA)

  assert.deepEqual(steel('Q355', 50).thicknessRange, [40, 63])
  assert.equal(steel('Q355', 50).fy, 335 * MPA)
  assert.equal(steel('Q355', 50).f, 290 * MPA)

  assert.deepEqual(steel('Q355', 70).thicknessRange, [63, 80])
  assert.equal(steel('Q355', 70).fy, 325 * MPA)
  assert.equal(steel('Q355', 70).f, 280 * MPA)

  assert.deepEqual(steel('Q355', 100).thicknessRange, [80, 100])
  assert.equal(steel('Q355', 100).fy, 315 * MPA)
  assert.equal(steel('Q355', 100).f, 270 * MPA)
  assert.equal(steel('Q355', 100).fv, 155 * MPA)
})

test('厚度的分档是左开右闭：16 落在 ≤16 档、40 落在 >16~40 档', () => {
  assert.deepEqual(steel('Q355', 16).thicknessRange, [0, 16])
  assert.deepEqual(steel('Q355', 40).thicknessRange, [16, 40])
  assert.deepEqual(steel('Q355', 63).thicknessRange, [40, 63])
  assert.deepEqual(steel('Q355', 80).thicknessRange, [63, 80])
})

test('Q235 只有三档（≤16 / >16~40 / >40~100），与表一致', () => {
  assert.equal(steel('Q235', 16).f, 215 * MPA)
  assert.equal(steel('Q235', 40).f, 205 * MPA)
  assert.equal(steel('Q235', 40).fy, 225 * MPA)
  assert.equal(steel('Q235', 100).f, 200 * MPA)
  assert.equal(steel('Q235', 100).fy, 215 * MPA)
})

test('默认不传厚度：按 ≤16 mm 档取值，并显式标记 thicknessAssumed=true', () => {
  const row = steel('Q355')
  assert.equal(row.thicknessAssumed, true, '默认档必须被标记，不能伪装成"已区分厚度"')
  assert.deepEqual(row.thicknessRange, [0, 16])
  // 显式给 16 时同一行，但不再是"假定"。
  const explicit = steel('Q355', 16)
  assert.equal(explicit.thicknessAssumed, false)
  assert.equal(explicit.fy, row.fy)
})

test('保守档取最厚分组（强度最低），供截面推不出厚度时使用', () => {
  const q355 = steelStrengthConservative('Q355')
  assert.ok(q355)
  assert.deepEqual(q355.thicknessRange, [80, 100])
  assert.equal(q355.fy, 315 * MPA)
  assert.equal(q355.f, 270 * MPA)
  assert.equal(q355.fv, 155 * MPA)
  assert.equal(q355.thicknessAssumed, true)

  const q235 = steelStrengthConservative('Q235')
  assert.ok(q235)
  assert.deepEqual(q235.thicknessRange, [40, 100])
  assert.equal(q235.fy, 215 * MPA)
})

test('牌号规范化：小写、质量等级后缀都识别；Q355B 与 Q355 同一行', () => {
  assert.equal(steel('q355').fy, 355 * MPA)
  assert.equal(steel('Q355B').fy, 355 * MPA)
  assert.equal(steel(' Q355D ').f, 305 * MPA)
})

test('normalizeSteelGrade 是唯一解析规则：六个基牌号 + A–E 后缀 / 大小写 / 空格', () => {
  // 这张表就是"单一解析规则"本身：strength-checks（材料名）与
  // capacity-proposals（显式 gradeByMaterial）都从它取值。
  for (const base of ['Q235', 'Q345', 'Q355', 'Q390', 'Q420', 'Q460']) {
    assert.equal(normalizeSteelGrade(base), base)
    assert.equal(normalizeSteelGrade(base.toLowerCase()), base)
    for (const suffix of ['A', 'B', 'C', 'D', 'E']) {
      assert.equal(normalizeSteelGrade(`${base}${suffix}`), base, `${base}${suffix}`)
    }
  }
  // 大小写混合 / 前后与中间空格都按同一规则折叠。
  assert.equal(normalizeSteelGrade(' q355b '), 'Q355')
  assert.equal(normalizeSteelGrade('Q 355 C'), 'Q355')
  // 不做近似：拼错、表外牌号、其它体系一律 undefined。
  for (const invalid of ['Q356', 'Q999', 'Q460GJ', 'Q235F', 'S355', 'A992', 'C30', '', '   ']) {
    assert.equal(normalizeSteelGrade(invalid), undefined, JSON.stringify(invalid))
  }
})

/* ─────────────────────────── 查不到 → undefined ─────────────────────────── */

test('未知钢牌号 → undefined（不按最接近牌号猜）', () => {
  assert.equal(steelStrength('Q356'), undefined)
  assert.equal(steelStrength('Q999'), undefined)
  assert.equal(steelStrength('C30'), undefined, '混凝土等级不能当钢牌号查')
  assert.equal(steelStrength(''), undefined)
  assert.equal(steelStrength('Q235X'), undefined)
})

test('厚度非法或超出表范围 → undefined（不做内插/外推）', () => {
  assert.equal(steelStrength('Q355', 0), undefined)
  assert.equal(steelStrength('Q355', -1), undefined)
  assert.equal(steelStrength('Q355', Number.NaN), undefined)
  assert.equal(steelStrength('Q355', Number.POSITIVE_INFINITY), undefined)
  assert.equal(steelStrength('Q355', 101), undefined)
})

/* ─────────────────────────── 混凝土 ─────────────────────────── */

test('混凝土 C30：fc=14.3、ft=1.43 MPa（表 4.1.4-1/-2）', () => {
  const row = concreteStrength('C30')
  assert.ok(row)
  assert.equal(row.grade, 'C30')
  assert.equal(row.fc, 14.3 * MPA)
  assert.equal(row.ft, 1.43 * MPA)
})

test('混凝土 C20 与 C60：两端逐位一致', () => {
  assert.equal(concreteStrength('C20')?.fc, 9.6 * MPA)
  assert.equal(concreteStrength('C20')?.ft, 1.1 * MPA)
  assert.equal(concreteStrength('C60')?.fc, 27.5 * MPA)
  assert.equal(concreteStrength('C60')?.ft, 2.04 * MPA)
})

test('混凝土等级大小写不敏感；表外等级 → undefined', () => {
  assert.equal(concreteStrength('c35')?.fc, 16.7 * MPA)
  assert.equal(concreteStrength('C15'), undefined, '本表覆盖 C20–C60（2015 版起已删 C15）')
  assert.equal(concreteStrength('C65'), undefined)
  assert.equal(concreteStrength('Q355'), undefined, '钢牌号不能当混凝土等级查')
})

/* ─────────────────────────── 清单与出处 ─────────────────────────── */

test('listSteelGrades / listConcreteGrades 是稳定、可查询的事实', () => {
  assert.deepEqual(listSteelGrades(), ['Q235', 'Q345', 'Q355', 'Q390', 'Q420', 'Q460'])
  assert.deepEqual(listConcreteGrades(), ['C20', 'C25', 'C30', 'C35', 'C40', 'C45', 'C50', 'C55', 'C60'])
})

test('出处在文件里是可 import 的常量，避免判据/计算书各写一份', () => {
  assert.match(STEEL_STRENGTH_TABLE_SOURCE, /GB 50017-2017/)
  assert.match(STEEL_STRENGTH_TABLE_SOURCE, /表 4\.4\.1/)
  assert.match(CONCRETE_STRENGTH_TABLE_SOURCE, /GB 50010-2010/)
  assert.match(CONCRETE_STRENGTH_TABLE_SOURCE, /表 4\.1\.4-1/)
  assert.match(CONCRETE_STRENGTH_TABLE_SOURCE, /表 4\.1\.4-2/)
})
