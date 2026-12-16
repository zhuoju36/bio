/**
 * 铝合金设计首选项 / 覆盖项的参数说明。
 * 条文引用 GB 50429-2007；公式实现以服务端 checks.ts 的 provision 为准。
 */

export const ALUMINUM_HELP = Object.freeze({
  codeVersion: Object.freeze({
    clause: 'GB 50429-2007《铝合金结构设计规范》（现行）',
    meaning: '首版固定使用的规范版本。',
    impact:
      '强度按表 4.3.4 / 附录 A；受弯按第 6 章与附录 C；轴心受力按第 7 章与附录 B；拉弯与压弯按第 8 章；受压板件全截面有效按 5.2.1。',
  }),
  Kx: Object.freeze({
    clause: 'GB 50429-2007 4.5.2 / 式 7.2.2-2',
    meaning: '强轴（弯矩作用平面内）计算长度系数 K；计算长度 l0x = Kx ×（Lx 或几何长度）。',
    impact: 'Kx 越大 → λx 越大 → 附录 B 稳定系数 φ 越小 → 轴压/压弯稳定 D/C 越大。',
  }),
  Ky: Object.freeze({
    clause: 'GB 50429-2007 4.5.2 / 式 7.2.2-2',
    meaning: '弱轴（弯矩作用平面外）计算长度系数 K；计算长度 l0y = Ky ×（Ly 或几何长度）。',
    impact: 'Ky 越大 → λy 越大 → 平面外稳定 φ 与整体稳定 φb 越小 → D/C 越大。',
  }),
  Lx: Object.freeze({
    clause: 'GB 50429-2007 4.5.2',
    meaning: '强轴计算长度（m）；留空 = 取构件几何长度。',
    impact: 'l0x = Kx·Lx，λx = l0x / ix；Lx 越大，稳定承载力越低、D/C 越大。',
  }),
  Ly: Object.freeze({
    clause: 'GB 50429-2007 4.5.2',
    meaning: '弱轴计算长度（m）；留空 = 取构件几何长度。',
    impact: '影响 λy、平面外稳定与 φb；Lx/Ly 填反会把控制方向算错。',
  }),
  beta1: Object.freeze({
    clause: 'GB 50429-2007 附录 C 表 C-2',
    meaning: '梁整体稳定临界弯矩修正系数 β1（取决于荷载作用形式），缺省 1.0。',
    impact:
      'β1 乘在 Mcr 上；β1 越大 → Mcr 越大 → λ̄ 越小 → φb 越大 → 受弯整体稳定 D/C 越小。缺省 1.0 为均匀弯曲保守值。',
  }),
  betaMx: Object.freeze({
    clause: 'GB 50429-2007 8.2.1-2',
    meaning: '压弯构件平面内等效弯矩系数；留空 = 按端弯矩自动 0.65+0.35·M2/M1；无端弯矩但有横向荷载时取 1.0。',
    impact: 'βmx 越大，平面内稳定公式中的弯矩项越大，稳定 D/C 越大。',
  }),
  betaMy: Object.freeze({
    clause: 'GB 50429-2007 8.2.1-2',
    meaning: '弱轴平面内等效弯矩系数；留空 = 按端弯矩自动 0.65+0.35·M2/M1。',
    impact: 'βmy 越大，弱轴方向稳定弯矩项越大，稳定 D/C 越大。',
  }),
  dcLimit: Object.freeze({
    clause: 'GB 50429-2007 4.1.3 承载能力极限状态（D/C ≤ 1.0）',
    meaning: '判定 pass/fail 的 D/C 阈值；允许 0.5–1.0。',
    impact: '阈值越低越严；结果表控制项、D/C 云图与报告结论都按它判定；不能大于 1.0（不能比规范更松）。',
  }),
})

/** 取一条参数说明；未知键返回 undefined。 */
export function aluminumHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(ALUMINUM_HELP, key) ? ALUMINUM_HELP[key] : undefined
}
