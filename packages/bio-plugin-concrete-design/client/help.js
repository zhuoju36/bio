/**
 * 混凝土设计首选项 / 覆盖项的**参数说明**（P334）。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；公式实现仍在 `src/`，说明与实现不一致时以条文与
 * `checks.ts` 的 `provision` 为准。
 *
 * 条文号只引用仓库里已经在用、且能核对的条款：
 *  - GB 50010-2010（2015 年版）：表 4.1.4、表 4.2.3-1、6.2.10、6.3.4、
 *    8.2.1、8.5.1、9.2 / 9.3；
 *  - GB 55008-2021：4.4.2 / 4.4.6 / 4.4.8 / 4.4.9；
 *  - GB/T 50011-2010（2024 年版）：6.3.3 / 6.3.6 / 6.3.7 / 6.3.9、表 5.4.2；
 *  - JGJ 3-2010：6.3.2 / 6.4.2 / 6.4.3 / 6.4.4；
 *  - GB 50011-2010 3.1.1（按 GB 50223 确定抗震设防类别）。
 *
 * 「默认纵筋/箍筋配筋率」不是规范值，是 D/C 的假定实配；说明里明确写出来，
 * 避免用户把它当成规范限值。
 */

export const CONCRETE_HELP = Object.freeze({
  codeVersion: Object.freeze({
    clause: 'GB 50010-2010（2015年版）；GB 55008-2021；GB/T 50011-2010（2024年版）；JGJ 3-2010',
    meaning: '首版固定使用的混凝土结构规范组。',
    impact:
      '承载力、最小配筋率、构造限值与抗震调整都按这组规范；换版本不在首版范围内。',
  }),
  structuralSystem: Object.freeze({
    clause: 'GB/T 50011-2010 6.3.6 / 6.3.7；JGJ 3-2010 6.4.2 / 6.4.3',
    meaning: '结构体系（框架 / 框架-剪力墙 / 部分框支等），决定柱轴压比与柱最小配筋率的取值。',
    impact: '框架与框架-剪力墙的柱轴压比限值、柱最小配筋率不同；选错会让构造判据偏松或偏严。',
  }),
  seismicCategory: Object.freeze({
    clause: 'GB 50011-2010 3.1.1（按 GB 50223 确定抗震设防类别）',
    meaning: '抗震设防类别（甲 / 乙 / 丙 / 丁）。',
    impact: '首版只记录并写入报告；构件是否抗震由「抗震等级」控制。',
  }),
  seismicGrade: Object.freeze({
    clause:
      'GB/T 50011-2010 6.3.3 / 6.3.6 / 6.3.7 / 6.3.9；JGJ 3-2010 6.3.2 / 6.4.2 / 6.4.3',
    meaning: '构件抗震等级（一～四级 / 非抗震）。',
    impact:
      '非抗震不套抗震构造；选等级后影响梁最小配筋率、梁端受压区高度、柱最小配筋率、轴压比、箍筋直径/间距与体积配箍率，超限会 fail。',
  }),
  concreteGrade: Object.freeze({
    clause: 'GB 50010-2010 表 4.1.4',
    meaning: '混凝土强度等级 C20–C60；首版查表取 fc / ft / fcu,k。',
    impact: 'fc 提高 → 正截面/受剪承载力提高、D/C 降低；最小配筋率公式中的 ft/fy 同时变化。',
  }),
  longitudinalGrade: Object.freeze({
    clause: 'GB 50010-2010 表 4.2.3-1',
    meaning: '纵筋牌号（HPB300 / HRB400 / HRB500）。',
    impact: 'fy 提高 → 所需 As 减小、正截面 D/C 降低；最小配筋率 max(0.20, 45·ft/fy) 随 fy 变化。',
  }),
  stirrupGrade: Object.freeze({
    clause: 'GB 50010-2010 表 4.2.3-1 / 6.3.4',
    meaning: '箍筋牌号（HPB300 / HRB400 / HRB500）。',
    impact: 'fyv 提高 → 受剪承载力提高、所需 Asv/s 减小；抗震体积配箍率按 fyv 计算。',
  }),
  coverMm: Object.freeze({
    clause: 'GB 50010-2010 8.2.1',
    meaning: '默认保护层厚度（mm），用于纵筋/箍筋建议与构造净距；不改变 h0（h0 由默认 as 决定）。',
    impact: '保护层越大，钢筋越靠内、建议单排能放下的根数越少；小于规范最小值时构造不满足，需按实际环境类别复核。',
  }),
  defaultAsMm: Object.freeze({
    clause: 'GB 50010-2010 6.2.10（h0 = h − as）',
    meaning: '受拉钢筋合力点至受拉边缘的距离 as（mm），默认 40mm。',
    impact: 'as 越大 → h0 越小 → 抗弯、抗剪承载力越低、D/C 越大；as 过大会使 h0 ≤ 0 并整根跳过。',
  }),
  defaultLongitudinalRatio: Object.freeze({
    clause:
      '非规范值：只作为 D/C 的假定实配；最小配筋率另按 GB 50010-2010 8.5.1 / GB/T 50011-2010 6.3.7',
    meaning: '假定纵筋配筋率（%），把「需求 As」换算成假定实配承载力。',
    impact:
      '该假定值直接进入正截面 D/C；不是最终配筋结果，实际配筋以结果表所需 As 为准。',
  }),
  defaultStirrupRatio: Object.freeze({
    clause:
      '非规范值：ρsv = Asv/(b·s)，受剪公式见 GB 50010-2010 6.3.4；柱另见 6.3.12',
    meaning: '假定箍筋面积配筋率（%），用于 D/C 的假定实配。',
    impact: '直接进入斜截面受剪 D/C；实际箍筋以结果表所需 Asv/s 为准。',
  }),
  dcLimit: Object.freeze({
    clause: 'GB 50010-2010 / GB 55008-2021 承载力极限（D/C ≤ 1.0）',
    meaning: '判定 pass/fail 的 D/C 阈值；允许 0.5–1.0。',
    impact: '阈值越低越严；结果表控制项、D/C 云图与报告结论都按它判定；不能大于 1.0（不能比规范更松）。',
  }),
  considerSeismic: Object.freeze({
    clause: 'GB/T 50011-2010 表 5.4.2 / GB 55002-2021 4.0.5',
    meaning: '地震组合是否乘承载力抗震调整系数 γRE。',
    impact:
      '打开且组合含地震作用时：梁受弯 0.75、柱偏压 0.75/0.80、受剪 0.85；R 折减 → D/C 增大。非地震组合或关闭时 γRE = 1。',
  }),
  highRise: Object.freeze({
    clause: 'JGJ 3-2010 6.4.2 / 6.4.3 / 6.4.4',
    meaning: '高层混凝土结构开关；追加 JGJ 3 的柱构造限值。',
    impact:
      '打开后柱轴压比、柱最小/最大配筋率按 GB/T 50011-2010 与 JGJ 3-2010 取较严者，可能新增 fail。',
  }),
})

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function concreteHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(CONCRETE_HELP, key)
    ? CONCRETE_HELP[key]
    : undefined
}
