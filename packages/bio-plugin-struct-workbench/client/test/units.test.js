import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  DEFAULT_UNIT_SYSTEM_ID,
  UNIT_SYSTEMS,
  UNIT_SYSTEM_STORAGE_KEY,
  formatNumber,
  isUnitSystemId,
  momentUnit,
  parseDisplayNumber,
  setUnitSystem,
  stressUnit,
  toDisplayDensity,
  toDisplayCoordinate,
  toDisplayForce,
  toDisplayLength,
  toDisplayLineLoad,
  toDisplayMeasure,
  toDisplayModulus,
  toDisplayMoment,
  toDisplayRotation,
  toDisplaySurfaceLoad,
  toSIForce,
  toSILineLoad,
  toSIMoment,
  toSISurfaceLoad,
  unitSystem,
  unitSystemId,
} from '../units.js'

/**
 * 单位系统组合（P315 用户裁决：SAP2000 式）。
 *
 * 这里钉住**派生关系**而不是只钉几个字符串：应力 = 力/长度²、弯矩 = 力×长度、
 * 线荷载 = 力/长度、面荷载 = 力/长度²。任何一个量单独配置就会漂移成
 * "结果表按 kN、色标按 N"。
 */

/** 在指定单位系统下跑一段断言，结束后回到缺省（不给后续用例留状态）。 */
function withSystem(id, run) {
  setUnitSystem(id)
  assert.equal(unitSystemId(), id)
  try {
    run(unitSystem())
  } finally {
    setUnitSystem(DEFAULT_UNIT_SYSTEM_ID)
  }
}

test('四套单位系统：力 / 长度 / 温度一起选，应力按力÷长度² 派生', () => {
  assert.deepEqual(
    UNIT_SYSTEMS.map((system) => [system.id, system.force, system.length, system.stress]),
    [
      ['kN-m', 'kN', 'm', 'kPa'],
      ['kN-mm', 'kN', 'mm', 'GPa'],
      ['N-m', 'N', 'm', 'Pa'],
      ['N-mm', 'N', 'mm', 'MPa'],
    ],
  )
  assert.equal(DEFAULT_UNIT_SYSTEM_ID, 'kN-m')
  assert.equal(isUnitSystemId('N-mm'), true)
  assert.equal(isUnitSystemId('kN-cm'), false)
})

test('缺省 kN-m：长度 m、力 kN、弯矩 kN·m、应力 kPa', () => {
  withSystem('kN-m', () => {
    assert.equal(toDisplayLength(0.3), '0.3 m')
    assert.equal(toDisplayForce(60_000), '60 kN')
    assert.equal(toDisplayMoment(12_000), '12 kN·m')
    assert.equal(toDisplayLineLoad(5_000), '5 kN/m')
    assert.equal(toDisplaySurfaceLoad(2_000), '2 kN/m²')
    assert.equal(toDisplayModulus(3e10), '3e+7 kPa')
    assert.equal(momentUnit(), 'kN·m')
    assert.equal(stressUnit(), 'kPa')
  })
})

test('N-mm：长度 mm、力 N、弯矩 N·mm、应力 MPa（全部由组合派生）', () => {
  withSystem('N-mm', () => {
    assert.equal(toDisplayLength(0.3), '300 mm')
    assert.equal(toDisplayLength(4), '4000 mm')
    assert.equal(toDisplayLength(7.5e-5), '0.075 mm')
    assert.equal(toDisplayForce(60_000), '60000 N')
    assert.equal(toDisplayMoment(12_000), '1.2e+7 N·mm')
    assert.equal(toDisplayLineLoad(5_000), '5 N/mm')
    assert.equal(toDisplaySurfaceLoad(2_000), '0.002 N/mm²')
    assert.equal(toDisplayModulus(3e10), '30000 MPa')
    assert.equal(toDisplayMeasure(0.3, 'm'), '300 mm')
    assert.equal(toDisplayMeasure(60000, 'N'), '60000 N')
    assert.equal(toDisplayMeasure(12000, 'N·m'), '1.2e+7 N·mm')
  })
})

test('kN-mm：弯矩 kN·mm、应力 GPa；N-m：力 N、应力 Pa', () => {
  withSystem('kN-mm', () => {
    assert.equal(toDisplayForce(60_000), '60 kN')
    assert.equal(toDisplayLength(0.3), '300 mm')
    // kN·mm = N·m：数值不变，单位符号变。
    assert.equal(toDisplayMoment(12_000), '12000 kN·mm')
    assert.equal(toDisplayModulus(3e10), '30 GPa')
  })
  withSystem('N-m', () => {
    assert.equal(toDisplayForce(60_000), '60000 N')
    assert.equal(toDisplayLength(0.3), '0.3 m')
    assert.equal(toDisplayMoment(12_000), '12000 N·m')
    assert.equal(toDisplayModulus(3e10), '3e+10 Pa')
  })
})

test('派生关系：同一 SI 值在任意组合下换算后的物理量一致（差一个换算因子，不差符号/量纲）', () => {
  for (const system of UNIT_SYSTEMS) {
    setUnitSystem(system.id)
    try {
      const length = Number(toDisplayLength(1).split(' ')[0])
      const force = Number(toDisplayForce(1000).split(' ')[0])
      const moment = Number(toDisplayMoment(1000).split(' ')[0])
      const stress = Number(toDisplayModulus(1000).split(' ')[0])
      assert.ok(length > 0 && force > 0 && moment > 0 && stress > 0, `${system.id} 的换算因子必须为正`)
      // 弯矩 = 力 × 长度（显示数值层面）。
      assert.ok(
        Math.abs(moment - force * length) < Math.abs(moment) * 1e-9 + 1e-9,
        `${system.id}：弯矩数值应等于力×长度数值`,
      )
      // 应力 = 力 / 长度²。
      assert.ok(
        Math.abs(stress - force / (length * length)) < Math.abs(stress) * 1e-9 + 1e-12,
        `${system.id}：应力数值应等于力÷长度²`,
      )
    } finally {
      setUnitSystem(DEFAULT_UNIT_SYSTEM_ID)
    }
  }
})

test('非法单位系统被忽略（不写坏偏好），同一值重复设置不重复生效', () => {
  assert.equal(setUnitSystem('kN-cm'), false)
  assert.equal(unitSystemId(), DEFAULT_UNIT_SYSTEM_ID)
  assert.equal(setUnitSystem(DEFAULT_UNIT_SYSTEM_ID), false)
  assert.equal(setUnitSystem('N-mm'), true)
  assert.equal(unitSystemId(), 'N-mm')
  setUnitSystem(DEFAULT_UNIT_SYSTEM_ID)
})

test('持久化：切换写入 localStorage', () => {
  const writes = []
  const previous = globalThis.localStorage
  globalThis.localStorage = {
    getItem: () => null,
    setItem: (key, value) => writes.push([key, value]),
  }
  try {
    assert.equal(setUnitSystem('kN-mm'), true)
    assert.deepEqual(writes, [[UNIT_SYSTEM_STORAGE_KEY, 'kN-mm']])
  } finally {
    setUnitSystem(DEFAULT_UNIT_SYSTEM_ID)
    globalThis.localStorage = previous
  }
})

test('长度：非有限值显示破折号，不显示 NaN/Infinity', () => {
  assert.equal(toDisplayLength(Number.NaN), '—')
  assert.equal(toDisplayLength(Number.POSITIVE_INFINITY), '—')
  assert.equal(toDisplayLength(undefined), '—')
  assert.equal(toDisplayLength(null), '—')
})

test('坐标卡片：跟随当前长度单位（m 4 位 / mm 1 位小数），大值用科学计数法', () => {
  withSystem('kN-m', () => {
    assert.equal(toDisplayCoordinate(1.2345), '1.2345')
    assert.equal(toDisplayCoordinate(-0.00004), '0.0000')
    assert.equal(toDisplayCoordinate(1000), '1.00e+3')
    assert.equal(toDisplayCoordinate(0), '0.0000')
  })
  withSystem('N-mm', () => {
    assert.equal(toDisplayCoordinate(1.2345), '1234.5')
    assert.equal(toDisplayCoordinate(10), '1.00e+4')
    assert.equal(toDisplayCoordinate(0), '0.0')
  })
  assert.equal(toDisplayCoordinate(Number.NaN), '—')
  assert.equal(toDisplayCoordinate(Number.POSITIVE_INFINITY), '—')
  assert.equal(toDisplayCoordinate(undefined), '—')
})

test('转角：统一走全局位数规则，< 1e-4 才用科学计数法', () => {
  assert.equal(toDisplayRotation(7.6e-4), '0.00076 rad')
  assert.equal(toDisplayRotation(0.0012), '0.0012 rad')
  assert.equal(toDisplayRotation(1e-5), '1e-5 rad')
  assert.equal(toDisplayRotation(0), '0 rad')
  assert.equal(toDisplayRotation(undefined), '—')
})

test('密度保持 kg/m³，不做单位换算', () => {
  assert.equal(toDisplayDensity(2500), '2500 kg/m³')
  assert.equal(toDisplayDensity(0), '0 kg/m³')
})

test('toDisplayMeasure 按结果自带单位选择换算，不假定一定是长度', () => {
  assert.equal(toDisplayMeasure(0.0008, 'rad'), '0.0008 rad')
  assert.equal(toDisplayMeasure(1.5, undefined), '1.5')
  assert.equal(toDisplayMeasure(1.5, 'kN'), '1.5 kN')
  assert.equal(toDisplayMeasure(Number.NaN, 'rad'), '—')
})

test('formatNumber：大数/小数用指数、常规区间的整数不带小数尾巴', () => {
  assert.equal(formatNumber(300), '300')
  assert.equal(formatNumber(0.075), '0.075')
  assert.equal(formatNumber(1234567), '1.23457e+6')
  assert.equal(formatNumber(0.0001234567), '0.000123457')
  assert.equal(formatNumber(0), '0')
})

/* ─────────────────── 反向换算：界面输入 → 文档 SI ─────────────────── */

test('toSIForce / toSILineLoad / toSISurfaceLoad / toSIMoment：kN 系列 → N 系列', () => {
  assert.equal(toSIForce('-10'), -10_000)
  assert.equal(toSILineLoad('-10'), -10_000)
  assert.equal(toSISurfaceLoad('2.5'), 2_500)
  assert.equal(toSIMoment('30'), 30_000)
  assert.equal(toSIForce(10), 10_000)
})

test('反向换算：空串 / NaN / Infinity / 非数一律 undefined，不折成 0', () => {
  for (const bad of ['', '   ', 'abc', 'NaN', 'Infinity', '-Infinity', Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(parseDisplayNumber(bad), undefined, `${String(bad)} 不是可提交的数值`)
    assert.equal(toSIForce(bad), undefined)
  }
  assert.equal(parseDisplayNumber('0'), 0)
  assert.equal(toSIForce('0'), 0)
})

test('反向换算与显示换算互逆（kN-m 缺省口径）', () => {
  assert.equal(toSIForce(toDisplayForce(12_000).replace(' kN', '')), 12_000)
  assert.equal(toSILineLoad(toDisplayLineLoad(-30_000).replace(' kN/m', '')), -30_000)
  assert.equal(toSISurfaceLoad(toDisplaySurfaceLoad(2_000).replace(' kN/m²', '')), 2_000)
})
