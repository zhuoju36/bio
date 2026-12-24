/**
 * 钢结构设计首选项 / 覆盖项的**参数说明**（P334）。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；不在这里写任何公式实现，公式仍在 `src/` 的服务端
 * 验算里，说明与实现不一致时以条文与 `checks.ts` 的 `provision` 为准。
 *
 * 条文号只引用仓库里已经在用、且能核对的条款：
 *  - GB 50017-2017：表 3.5.1、表 4.4.1、第 8 章（8.1.1 / 8.2.1 / 8.2.5）、
 *    8.3.1 / 8.3.5、附录 C / 附录 D / 附录 E、表 7.2.1；
 *  - GB 50011-2010：3.1.1、8.3.2、表 5.4.2；
 *  - GB 55002-2021：表 4.0.7；
 *  - GB 55006-2021：4.1.1 / 4.1.2 / 4.1.5 / 4.1.6；
 *  - JGJ 99-2015：7.3.9 / 7.4.1。
 *
 * `Kz` / `Lz` 首版只记录、不参与验算，说明里如实写"无对应验算条文"，
 * 不拿一条不相干的条文充数。
 */

export const STEEL_HELP = Object.freeze({
  codeVersion: Object.freeze({
    clause: 'GB 50017-2017（含 2019-07 勘误）',
    meaning: '首版固定使用的钢结构设计标准版本。',
    impact:
      '强度按表 4.4.1、压弯/拉弯按第 8 章、稳定按附录 C/D；换版本不在首版范围内。',
  }),
  structuralSystem: Object.freeze({
    clause: 'GB 50017-2017 第 3 章（基本设计规定）',
    meaning: '结构体系（框架 / 框架-支撑等），写入设计参数与结果报告。',
    impact:
      '首版只记录，不进入构件承载力公式；体系级层间位移限值按 JGJ 99-2015 另行提示（首版显式 skipped）。',
  }),
  seismicCategory: Object.freeze({
    clause: 'GB 50011-2010 3.1.1（按 GB 50223 确定抗震设防类别）',
    meaning: '抗震设防类别（甲 / 乙 / 丙 / 丁）。',
    impact:
      '首版只记录并写入报告；构件是否套抗震构造由「抗震等级」决定，不由设防类别直接决定。',
  }),
  seismicGrade: Object.freeze({
    clause: 'GB 50011-2010 8.3.2 / JGJ 99-2015 7.4.1',
    meaning: '构件抗震等级（一～四级 / 非抗震）。',
    impact:
      '非抗震不套抗震构造；选等级后只在**含地震作用的组合**里追加 H 柱翼缘/腹板、箱形壁板、圆管 D/t 的抗震宽厚比检查，超限判 fail；' +
      '梁腹板限值随轴压比降到 ≤0 时已超出表 8.3.2 公式适用范围，按 skipped 并记越界；桁架弦杆/支撑不套梁柱 8.3.2。',
  }),
  Kx: Object.freeze({
    clause: 'GB 50017-2017 8.3.1 / 附录 E',
    meaning: '强轴（弯矩作用平面内）计算长度系数 K；计算长度 l0x = Kx ×（Lx 或几何长度）。',
    impact: 'Kx 越大 → λx 越大 → 稳定系数 φ 越小 → 稳定 D/C 越大；对轴压/压弯构件影响显著。',
  }),
  Ky: Object.freeze({
    clause: 'GB 50017-2017 8.3.5 / 附录 E',
    meaning: '弱轴（弯矩作用平面外）计算长度系数 K；计算长度 l0y = Ky ×（Ly 或几何长度）。',
    impact: 'Ky 越大 → λy 越大 → 平面外稳定 φ 与整体稳定 φb 越小 → D/C 越大。',
  }),
  Kz: Object.freeze({
    clause: '首版无对应验算条文（仅记录）',
    meaning: '扭转计算长度系数，写入设计参数与报告。',
    impact: '首版不参与任何承载力/稳定验算；扭转与弯扭屈曲未实现。',
  }),
  Lx: Object.freeze({
    clause: 'GB 50017-2017 8.3.1',
    meaning: '强轴计算长度（m）；留空 = 取构件几何长度。',
    impact: 'l0x = Kx·Lx，λx = l0x / ix；Lx 越大，稳定承载力越低、D/C 越大。',
  }),
  Ly: Object.freeze({
    clause: 'GB 50017-2017 8.3.5',
    meaning: '弱轴计算长度（m）；留空 = 取构件几何长度。',
    impact: '影响 λy、平面外稳定与 φb；Lx/Ly 填反会把控制方向算错。',
  }),
  Lz: Object.freeze({
    clause: '首版无对应验算条文（仅记录）',
    meaning: '扭转计算长度（m）；留空 = 取构件几何长度。',
    impact: '首版不参与验算。',
  }),
  Cb: Object.freeze({
    clause: 'GB 50017-2017 附录 C（C.0.5 均匀弯曲）/ 8.2.1',
    meaning: '乘在整体稳定系数 φb 上的等效弯矩系数，默认 1.0（均匀弯曲）。',
    impact:
      'φb = min(1, φb0·Cb)；Cb 越大，受弯整体稳定承载力越高、D/C 越小。Cb>1 应有端弯矩或侧向支承依据。',
  }),
  betaMx: Object.freeze({
    clause: 'GB 50017-2017 8.2.1（8.2.1-5 / 8.2.1-7）',
    meaning:
      '压弯构件平面内等效弯矩系数；留空 = 按端弯矩自动 0.6+0.4·M2/M1；无端弯矩但有跨间均布线荷载时按 8.2.1-7。',
    impact: 'βmx 越大，平面内稳定公式中的弯矩项越大，稳定 D/C 越大。',
  }),
  betaMy: Object.freeze({
    clause: 'GB 50017-2017 8.2.1（8.2.1-5）',
    meaning: '弱轴平面内等效弯矩系数；留空 = 按端弯矩自动 0.6+0.4·M2/M1。',
    impact: 'βmy 越大，弱轴方向的稳定弯矩项越大，稳定 D/C 越大。',
  }),
  betaT: Object.freeze({
    clause: 'GB 50017-2017 8.2.1（8.2.1-12）',
    meaning: '平面外等效弯矩系数；留空 = 按端弯矩自动 0.65+0.35·M2/M1。',
    impact: 'βt 越大，平面外稳定公式中的弯矩项越大，稳定 D/C 越大。',
  }),
  sectionClass: Object.freeze({
    clause: 'GB 50017-2017 表 3.5.1 / 8.4.1',
    meaning: '截面板件宽厚比等级 S1–S5；auto = 按表 3.5.1 自动判定。',
    impact:
      'S1–S3 的截面塑性发展系数取 1.15、S4 取 1.0，影响强度 D/C；S5 在压弯/受弯下首版拒绝（需按 8.4.2 有效截面法）。' +
      '轴心角色（chord/brace）不因表 3.5.1 的 S5 分类跳过 7.1.1/7.2.1/7.3.1/7.4.6，仍按轴心构件验算。',
  }),
  stabilityCurveX: Object.freeze({
    clause: 'GB 50017-2017 表 7.2.1 / 附录 D.0.5',
    meaning:
      '强轴轴压稳定曲线 a/b/c/d；auto = 按截面形式给保守默认（H 强轴 b、弱轴 c，箱形按宽厚比 b/c，圆管 a）。',
    impact: '曲线越靠后（a→d），同一 λn 的 φ 越小、稳定 D/C 越大；应按实际焊接/轧制与翼缘切边核对。',
  }),
  stabilityCurveY: Object.freeze({
    clause: 'GB 50017-2017 表 7.2.1 / 附录 D.0.5',
    meaning: '弱轴轴压稳定曲线 a/b/c/d；auto = 按截面形式给保守默认。',
    impact: '曲线越靠后，弱轴稳定 φ 越小、平面外稳定 D/C 越大。',
  }),
  dcLimit: Object.freeze({
    clause: 'GB 50017-2017 / GB 55006-2021 承载力极限（D/C ≤ 1.0）',
    meaning: '判定 pass/fail 的 D/C 阈值；允许 0.5–1.0。',
    impact: '阈值越低越严；结果表控制项、D/C 云图与报告结论都按它判定；不能大于 1.0（不能比规范更松）。',
  }),
  considerSeismic: Object.freeze({
    clause: 'GB 50011-2010 表 5.4.2 / GB 55002-2021 表 4.0.7',
    meaning: '地震组合是否乘承载力抗震调整系数 γRE。',
    impact:
      '打开且组合含地震作用时：强度 γRE = 0.75、稳定 γRE = 0.80；R 折减 → D/C 增大。非地震组合或关闭时 γRE = 1。',
  }),
  memberRole: Object.freeze({
    clause: 'GB 50017-2017 第 7 章（轴心受力） / 第 8 章（压弯/拉弯）',
    meaning:
      '受力角色：column/beam 按压弯/拉弯（第 8 章）；chord/brace 按轴心受力构件（7.1.1 / 7.2.1 / 7.3.1 / 7.4.6）；auto 按几何与**逐站/组合**轴力/弯矩占比判定。',
    impact:
      '纯轴心站（弯矩 ≤ 轴向应力 5%）按第 7 章验算，不套第 8 章压弯/拉弯（8.1.1 / 8.2.x）与 8.3.2 梁柱抗震宽厚比；' +
      '弯矩不可忽略时仍补第 8 章验算（截面 S5 时保留 8.4.x 处理，不按全截面通过）。自动判定会在结果 warnings 里写明。' +
      '改错角色会漏算弯矩，请按实际受力确认。7.4.6 中跨度≥60m 桁架受压弦杆/端压杆/动力腹杆的 120 限值首版未覆盖（无跨度/桁架类型数据），需另行复核。',
  }),
  highRise: Object.freeze({
    clause: 'JGJ 99-2015 7.3.9 / 7.4.1',
    meaning: '高层钢结构开关；写入报告并追加高层构造检查。',
    impact:
      '打开后对柱追加 7.3.9 长细比与 7.4.1 抗震构造检查；层间位移只给体系级提示（首版 skipped），不改变构件强度公式。',
  }),
})

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function steelHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(STEEL_HELP, key) ? STEEL_HELP[key] : undefined
}
