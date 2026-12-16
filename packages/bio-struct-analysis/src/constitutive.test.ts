/**
 * 单轴本构模型（`constitutive.ts`）的数值对拍。
 *
 * 断言口径：
 *  - 手算式写在注释里（`εy = fy/E`、`x = ecu/eps0` 等），只写数字不写来源的
 *    断言无法判断是公式错了还是抄错了；
 *  - 浮点比较用相对容差，容差写明；
 *  - "加卸载"锁的是包络的对称性 / 回零 / 无隐藏状态（本层是单调包络，
 *    不做滞回，见 `constitutive.ts` 文件头）；
 *  - 参数错误一律要求**消息提到参数名**，不能只抛 `Error`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CONSTITUTIVE_KINDS,
  DEFAULT_CONCRETE_PEAK_STRAIN,
  DEFAULT_CONCRETE_RESIDUAL_RATIO,
  DEFAULT_CONCRETE_ULTIMATE_STRAIN,
  constitutiveFromMaterial,
  createConcreteConfinedModel,
  createConstitutive,
  createElasticModel,
  createSteelPlasticModel,
  defaultConstitutiveKindForMaterial,
  normalizeConstitutiveKind,
} from './constitutive.ts'
import type { ConstitutiveKind } from './constitutive.ts'
import type { StructMaterial } from './document.ts'

/** 相对误差断言：`|actual − expected| / max(|expected|, 1)` 小于容差。 */
function close(actual: number, expected: number, tolerance: number, what: string): void {
  const error = Math.abs(actual - expected) / Math.max(Math.abs(expected), 1)
  assert.ok(error <= tolerance, `${what}: 实际 ${actual}，期望 ${expected}，相对误差 ${error}`)
}

/** 断言抛错且消息包含全部关键字（参数错误必须能定位到参数名）。 */
function throwsWith(run: () => unknown, keywords: readonly string[]): void {
  assert.throws(run, (error) => {
    const message = error instanceof Error ? error.message : String(error)
    for (const keyword of keywords) {
      assert.ok(
        message.includes(keyword),
        `错误消息应包含「${keyword}」，实际「${message}」`,
      )
    }
    return true
  })
}

/* ═══════════════════════════════ elastic ═══════════════════════════════ */

test('elastic：σ = E·ε，切线恒为 E，任意有限应变都可求值', () => {
  const model = createElasticModel({ E: 30_000_000 })
  assert.equal(model.kind, 'elastic')
  assert.equal(model.E, 30_000_000)
  close(model.stress(0.002), 60_000, 1e-12, 'σ(0.002) = 30 GPa × 0.002 = 60 MPa')
  close(model.stress(-0.001), -30_000, 1e-12, '压应变同式（拉正压负）')
  assert.equal(model.tangent(0.5), 30_000_000)
  assert.equal(model.yieldStrain, undefined, '线弹性没有屈服点')
  assert.equal(model.compressiveStrength, undefined, '线弹性没有强度（PM 不能拿它凑轴压上界）')
})

test('elastic：非法应变 / 非正 E 显式报错', () => {
  const model = createElasticModel({ E: 30_000_000 })
  throwsWith(() => model.stress(Number.NaN), ['应变', 'NaN'])
  throwsWith(() => model.stress(Number.POSITIVE_INFINITY), ['应变'])
  throwsWith(() => createElasticModel({ E: 0 }), ['E', '正数'])
  throwsWith(() => createElasticModel({ E: -1 }), ['E'])
})

/* ═══════════════════════════ steel-plastic ═══════════════════════════ */

/** 常用钢材：E = 206 GPa = 206e6 kPa，fy = 235 MPa = 235e3 kPa，η = 0.01。 */
function steel(overrides: Record<string, number> = {}) {
  return createSteelPlasticModel({ E: 206e6, fy: 235e3, hardeningRatio: 0.01, ...overrides })
}

test('steel-plastic：屈服点 σ(εy) = fy，εy = fy/E', () => {
  const model = steel()
  const epsY = 235e3 / 206e6
  close(model.yieldStrain ?? Number.NaN, epsY, 1e-12, 'εy = fy/E')
  close(model.stress(epsY), 235e3, 1e-12, '屈服点应力 = fy')
  close(model.stress(epsY * 0.5), 235e3 * 0.5, 1e-12, '屈服前是线弹性：σ = E·(εy/2) = fy/2')
  close(model.stress(-epsY), -235e3, 1e-12, '受压屈服点对称')
  close(model.tangent(epsY * 0.5), 206e6, 1e-12, '屈服前切线 = E')
  close(model.tangent(epsY * 2), 0.01 * 206e6, 1e-12, '屈服后切线 = η·E')
})

test('steel-plastic：塑性段 σ = fy + ηE(|ε| − εy)，η 缺省 0.01', () => {
  const model = steel()
  const epsY = 235e3 / 206e6
  const strain = epsY + 0.002
  const expected = 235e3 + 0.01 * 206e6 * 0.002
  close(model.stress(strain), expected, 1e-12, '硬化段手算 fy + ηE·Δε')
  close(model.stress(-strain), -expected, 1e-12, '受压硬化段对称')

  // η = 0 ⇒ 理想弹塑性：过屈服后应力恒等于 fy。
  const ideal = steel({ hardeningRatio: 0 })
  close(ideal.stress(epsY * 10), 235e3, 1e-12, 'η=0 时 σ 恒为 fy')
  assert.equal(ideal.tangent(epsY * 10), 0)

  // 缺省 η = 0.01。
  const defaulted = createSteelPlasticModel({ E: 206e6, fy: 235e3 })
  close(defaulted.params['hardeningRatio'] ?? Number.NaN, 0.01, 1e-12, 'η 缺省 0.01')
})

test('steel-plastic：fu 截断应力，截断后切线为 0', () => {
  const model = steel({ fu: 400e3 })
  const epsY = 235e3 / 206e6
  const strainAtFu = epsY + (400e3 - 235e3) / (0.01 * 206e6)
  close(model.stress(strainAtFu), 400e3, 1e-12, '刚好到 fu')
  close(model.stress(strainAtFu * 2), 400e3, 1e-12, '超过后截断在 fu')
  assert.equal(model.tangent(strainAtFu * 2), 0, '平台段切线为 0')
  close(model.tensileStrength ?? Number.NaN, 400e3, 1e-12, '抗拉强度 = fu')
  // 未给 fu 时无限外推，抗拉强度退化为 fy。
  close(steel().tensileStrength ?? Number.NaN, 235e3, 1e-12, '无 fu 时抗拉强度按 fy')
})

test('steel-plastic：加卸载 = 单调包络（对称、回零、无隐藏状态）', () => {
  const model = steel()
  const epsY = 235e3 / 206e6
  const path = [0, epsY * 0.5, epsY, epsY * 3, epsY, 0, -epsY, -epsY * 3]
  const stresses = path.map((strain) => model.stress(strain))
  // 卸载沿同一包络返回：应变回 0 时应力回 0、回 ±εy 时回到 ±fy。
  close(stresses[0] ?? Number.NaN, 0, 1e-12, 'ε=0 ⇒ σ=0')
  close(stresses[4] ?? Number.NaN, stresses[2] ?? Number.NaN, 1e-12, '同一应变 ⇒ 同一应力')
  close(stresses[5] ?? Number.NaN, 0, 1e-12, '卸载回零')
  close(stresses[7] ?? Number.NaN, -(stresses[3] ?? Number.NaN), 1e-12, '受压对称')
  // 直接再求一次：状态函数不允许记住上一路径。
  close(model.stress(epsY * 3), stresses[3] ?? Number.NaN, 1e-12, '重复求值逐位相同')
})

test('steel-plastic：缺 fy/E、fu<fy、η 非法、εy≥epsU 都显式报错', () => {
  throwsWith(() => createSteelPlasticModel({ E: 206e6, fy: Number.NaN }), ['fy'])
  throwsWith(() => createSteelPlasticModel({ E: 0, fy: 235e3 }), ['E'])
  throwsWith(() => createConstitutive({ kind: 'steel-plastic', E: 206e6 }), ['fy', '缺少'])
  throwsWith(() => createSteelPlasticModel({ E: 206e6, fy: 235e3, fu: 200e3 }), ['fu', 'fy'])
  throwsWith(
    () => createSteelPlasticModel({ E: 206e6, fy: 235e3, hardeningRatio: -0.1 }),
    ['hardeningRatio'],
  )
  // fy/E = 235e3/206e6 ≈ 0.00114；把 epsU 压到 0.001 就应在构造期拒绝。
  throwsWith(() => createSteelPlasticModel({ E: 206e6, fy: 235e3, epsU: 0.001 }), ['epsU'])
})

/* ═══════════════════════ concrete-confined ═══════════════════════ */

/** C30 量级：fc = 30 MPa = 30e3 kPa；Ec = 2fc/eps0 = 30 GPa。 */
function concrete(overrides: Record<string, number> = {}) {
  return createConcreteConfinedModel({ fc: 30e3, ...overrides })
}

test('concrete-confined：峰值点 σ(eps0) = −fc（压为负），Ec = 2fc/eps0', () => {
  const model = concrete()
  const eps0 = DEFAULT_CONCRETE_PEAK_STRAIN
  close(model.E, (2 * 30e3) / eps0, 1e-12, 'Ec = 2fc/eps0 = 30 GPa')
  close(model.stress(-eps0), -30e3, 1e-12, '峰值应变处 σ = −fc')
  close(model.peakCompressionStrain ?? Number.NaN, eps0, 1e-12, '峰值应变 = eps0')
  close(model.tangent(-eps0 * 0.5), (2 * 30e3) / eps0 * 0.5, 1e-12, '上升段切线 = Ec·(1−x)')
  // 峰值处切线为 0（抛物线顶点）——这是"Mander 双曲线在 x=1 处 C¹ 连续"的一半。
  close(model.tangent(-eps0), 0, 1e-12, '峰值切线为 0')
})

test('concrete-confined：下降段 Mander 双曲线，大应变渐近 residualRatio·fc', () => {
  const model = concrete()
  const eps0 = DEFAULT_CONCRETE_PEAK_STRAIN
  // x = ecu/eps0 = 0.0035/0.002 = 1.75：
  // σ/fc = r + (1−r)·2x/(1+x²) = 0.2 + 0.8·3.5/4.0625 = 0.889230…
  const x = DEFAULT_CONCRETE_ULTIMATE_STRAIN / eps0
  const ratio = DEFAULT_CONCRETE_RESIDUAL_RATIO + (0.8 * 2 * x) / (1 + x * x)
  close(model.stress(-DEFAULT_CONCRETE_ULTIMATE_STRAIN), -30e3 * ratio, 1e-12, 'ecu 处强度')
  // x = 1e6 时 σ/fc = r + (1−r)·2e6/(1+1e12) = r + 1.6e-6 → 与 r 之差 < 1e-5。
  close(
    model.stress(-eps0 * 1e6) / -30e3,
    DEFAULT_CONCRETE_RESIDUAL_RATIO,
    1e-5,
    '大应变残余强度比 r',
  )
  assert.equal(model.tensileUltimateStrain, undefined, '混凝土受拉不是硬极限')
  close(model.compressiveStrength ?? Number.NaN, 30e3, 1e-12, '抗压强度 = fc')
  close(
    model.compressiveUltimateStrain ?? Number.NaN,
    DEFAULT_CONCRETE_ULTIMATE_STRAIN,
    1e-12,
    '极限压应变 = ecu',
  )
})

test('concrete-confined：受拉线弹性 → 线性软化 → 0（开裂应变 ft/Ec）', () => {
  const model = concrete()
  const Ec = (2 * 30e3) / DEFAULT_CONCRETE_PEAK_STRAIN
  const ft = 0.1 * 30e3
  const epsCr = ft / Ec
  close(model.stress(epsCr * 0.5), ft * 0.5, 1e-12, '开裂前线弹性：σ = ft/2')
  close(model.tensileCrackStrain ?? Number.NaN, epsCr, 1e-12, '开裂应变 = ft/Ec')
  const epsTu = model.tensileSofteningEndStrain ?? Number.NaN
  close(model.stress(epsTu), 0, 1e-12, '软化终点应力为 0')
  assert.equal(model.stress(epsTu * 2), 0, '开裂后不传力')
  // 软化段中点：σ = ft·(epsTu − t)/(epsTu − epsCr)。
  const middle = (epsCr + epsTu) / 2
  close(model.stress(middle), (ft * (epsTu - middle)) / (epsTu - epsCr), 1e-12, '软化段线性')
})

test('concrete-confined：ecu ≤ eps0、residualRatio 越界、epsTu 过小都显式报错', () => {
  throwsWith(() => createConcreteConfinedModel({ fc: 30e3, ecu: 0.001 }), ['ecu', 'eps0'])
  throwsWith(() => createConcreteConfinedModel({ fc: 30e3, residualRatio: 1.2 }), [
    'residualRatio',
  ])
  throwsWith(() => createConcreteConfinedModel({ fc: 30e3, residualRatio: -0.1 }), [
    'residualRatio',
  ])
  throwsWith(() => createConcreteConfinedModel({ fc: 0 }), ['fc'])
  // ft/Ec = 30000/30e6 = 0.001；把 epsTu 压到 0.0005 就短于软化段。
  throwsWith(
    () => createConcreteConfinedModel({ fc: 30e3, ft: 30e3, epsTu: 0.0005 }),
    ['epsTu', '开裂应变'],
  )
})

/* ═══════════════════════ 工厂 / 种类 / 材料映射 ═══════════════════════ */

test('kind：规范名 + 文档别名都接受，未知 kind 与 damage 显式拒绝', () => {
  assert.deepEqual([...CONSTITUTIVE_KINDS], [
    'elastic',
    'steel-plastic',
    'concrete-confined',
  ])
  const aliases: readonly [string, ConstitutiveKind][] = [
    ['elastic', 'elastic'],
    ['steel-plastic', 'steel-plastic'],
    ['plastic', 'steel-plastic'],
    ['concrete-confined', 'concrete-confined'],
    ['confined-concrete', 'concrete-confined'],
  ]
  for (const [alias, expected] of aliases) {
    assert.equal(normalizeConstitutiveKind(alias), expected, `别名 ${alias}`)
  }
  throwsWith(() => normalizeConstitutiveKind('damage'), ['damage', '尚未实现'])
  throwsWith(() => normalizeConstitutiveKind('elastic-perfectly-plastic'), ['未知本构'])
  throwsWith(() => normalizeConstitutiveKind(''), ['非空字符串'])
  throwsWith(() => normalizeConstitutiveKind(3), ['非空字符串'])
})

test('createConstitutive：按 kind 分派，缺参数时报出缺哪个', () => {
  const elastic = createConstitutive({ kind: 'elastic', E: 1e6 })
  assert.equal(elastic.kind, 'elastic')
  const steelModel = createConstitutive({ kind: 'plastic', E: 206e6, fy: 235e3 })
  assert.equal(steelModel.kind, 'steel-plastic', '文档名 plastic 映射到 steel-plastic')
  const concreteModel = createConstitutive({ kind: 'confined-concrete', fc: 30e3 })
  assert.equal(concreteModel.kind, 'concrete-confined')
  throwsWith(() => createConstitutive({ kind: 'elastic' }), ['E', '缺少'])
  throwsWith(() => createConstitutive({ kind: 'concrete-confined' }), ['fc', '缺少'])
  throwsWith(() => createConstitutive({ kind: 'damage' }), ['damage'])
})

/** 一个最小 v8 材料对象（混凝土）。 */
function material(overrides: Partial<StructMaterial> = {}): StructMaterial {
  return {
    id: 'mat-1',
    name: 'C30',
    kind: 'concrete',
    elastic: { E: 30e6, nu: 0.2, density: 25 },
    design: { fc: 30e3 },
    ...overrides,
  }
}

test('constitutiveFromMaterial：按文档 kind 取参数（E / design.fy / design.fc）', () => {
  const steelMaterial: StructMaterial = {
    id: 'mat-2',
    name: 'Q355',
    kind: 'steel',
    elastic: { E: 206e6, nu: 0.3, density: 78.5 },
    design: { fy: 355e3, fu: 470e3 },
    constitutive: { kind: 'plastic', params: { hardeningRatio: 0.02 } },
  }
  const model = constitutiveFromMaterial(steelMaterial)
  assert.equal(model.kind, 'steel-plastic')
  close(model.params['fy'] ?? Number.NaN, 355e3, 1e-12, 'fy 取自 design.fy')
  close(model.params['hardeningRatio'] ?? Number.NaN, 0.02, 1e-12, 'η 取自 params')
  close(model.tensileStrength ?? Number.NaN, 470e3, 1e-12, 'fu 取自 design.fu')
  assert.equal(model.E, 206e6)

  const concreteModel = constitutiveFromMaterial(
    material({ constitutive: { kind: 'confined-concrete', params: { eps0: 0.0022 } } }),
  )
  assert.equal(concreteModel.kind, 'concrete-confined')
  close(concreteModel.params['fc'] ?? Number.NaN, 30e3, 1e-12, 'fc 取自 design.fc')
  close(concreteModel.params['eps0'] ?? Number.NaN, 0.0022, 1e-12, 'eps0 取自 params')
})

test('constitutiveFromMaterial：缺 constitutive 时按材料种类给缺省', () => {
  assert.equal(defaultConstitutiveKindForMaterial(material()), 'concrete-confined')
  assert.equal(
    defaultConstitutiveKindForMaterial({ ...material(), kind: 'rebar' }),
    'steel-plastic',
  )
  assert.equal(
    defaultConstitutiveKindForMaterial({ ...material(), kind: 'timber' }),
    'elastic',
    '木材按等效各向同性弹性材料，不默认进入钢材塑性本构',
  )
  assert.equal(defaultConstitutiveKindForMaterial({ ...material(), kind: 'other' }), 'elastic')
  // 混凝土旧材料没有 constitutive：直接可用（fc 来自 design）。
  assert.equal(constitutiveFromMaterial(material()).kind, 'concrete-confined')
  // 钢材旧材料没有 design.fy：显式报错并指出是哪个材料。
  throwsWith(
    () => constitutiveFromMaterial({ ...material(), name: 'Q235', kind: 'steel' }),
    ['Q235', 'fy', '缺少'],
  )
  // damage 未实现：不静默按弹性算。
  throwsWith(
    () =>
      constitutiveFromMaterial(
        material({ constitutive: { kind: 'damage', params: {} } } as Partial<StructMaterial>),
      ),
    ['damage', '尚未实现'],
  )
  // options.kind 覆盖文档 kind（界面里临时换本构用）。
  const overridden = constitutiveFromMaterial(material(), { kind: 'elastic' })
  assert.equal(overridden.kind, 'elastic')
})
