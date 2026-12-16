/**
 * 木结构设计首选项 / 覆盖项的**参数说明**。
 *
 * 每个参数三项：来源条文、参数含义、对设计结果的影响。界面只把这里的
 * 文案渲染进 `?` 提示；不在这里写任何公式实现，公式仍在 `src/` 的服务端
 * 验算里，说明与实现不一致时以条文与 `checks.ts` 的 `provision` 为准。
 *
 * 条文号均来自 GB 50005-2017《木结构设计标准》：4.3.1 / 4.3.2 / 4.3.9 /
 * 4.3.15 / 4.3.17 / 5.1.1 / 5.1.2 / 5.1.4 / 5.2.1 / 5.2.2 / 5.2.3 / 5.2.4 /
 * 5.2.9 / 5.2.10 / 5.3.1 / 5.3.2 / 5.3.3 / 表 4.2.10。
 */

export const TIMBER_HELP = Object.freeze({
  codeVersion: Object.freeze({
    clause: 'GB 50005-2017',
    meaning: '首版固定使用的木结构设计标准版本。',
    impact: '强度按表 4.3.1-3、构件验算按第 5 章；换版本不在首版范围内。',
  }),
  gradeGroup: Object.freeze({
    clause: 'GB 50005-2017 表 4.3.1-1 / 表 4.3.1-3',
    meaning: '同强度等级按树种分 A/B 组，两组的设计强度不同（TC13 B 的 E 也降为 9000 N/mm²）。',
    impact: '组别越低（B）→ 顺纹抗压/抗拉/抗剪（部分抗弯）越低 → D/C 越大；应与实际树种组别一致。',
  }),
  serviceCondition: Object.freeze({
    clause: 'GB 50005-2017 表 4.3.9-1 / 4.1.6',
    meaning: '使用条件（正常室内 / 露天 / 高温 / 按恒荷载验算 / 木构筑物 / 施工短暂情况）。',
    impact: '强度与 E 按对应系数折减或提高；«按恒荷载验算时» 0.8 对应 4.1.6 荷载持续作用时间。',
  }),
  workingLife: Object.freeze({
    clause: 'GB 50005-2017 表 4.3.9-2',
    meaning: '设计使用年限档位（5 / 25 / 50 / 100 年）。',
    impact: '强度与 E 乘以对应系数（如 100 年 ×0.90，5 年 ×1.10）。',
  }),
  moisture: Object.freeze({
    clause: 'GB 50005-2017 4.3.2-3',
    meaning: '含水率条件：气干材 / 湿材（含水率 >25%）。',
    impact: '湿材的弹性模量 ×0.90（挠度增大）；未按落叶松折减 fm（树种未知，不猜）。',
  }),
  applySizeAdjustment: Object.freeze({
    clause: 'GB 50005-2017 4.3.2-2',
    meaning: '矩形截面短边 ≥150mm 时，强度设计值可提高 10%。',
    impact: '打开时仅对短边 ≥150mm 的构件乘 1.10；关闭时一律不提高（更保守）。',
  }),
  memberCategory: Object.freeze({
    clause: 'GB 50005-2017 表 4.3.17',
    meaning: '受压构件类别：主要构件（120）/ 一般构件（150）/ 支撑（200）。',
    impact: '仅影响受压构件长细比限值；长细比超限会作为独立判据 fail。',
  }),
  deflectionCategory: Object.freeze({
    clause: 'GB 50005-2017 表 4.3.15',
    meaning: '挠度限值类别（檩条/椽条/吊顶梁/楼盖梁/墙骨柱/屋盖大梁）。',
    impact: '决定 [ω]=l/分母；仅 standard（标准）组合按 5.2.9 验算。',
  }),
  Kx: Object.freeze({
    clause: 'GB 50005-2017 5.1.5',
    meaning: '强轴（绕宽轴 w）计算长度系数 K；l0x = Kx ×（Lx 或几何长度）。',
    impact: 'Kx 越大 → λx 越大 → 轴压稳定 φx 越小 → 轴压/压弯 D/C 越大。',
  }),
  Ky: Object.freeze({
    clause: 'GB 50005-2017 5.1.5',
    meaning: '弱轴（绕高轴 v）计算长度系数 K；l0y = Ky ×（Ly 或几何长度）。',
    impact: 'Ky 越大 → λy 越大 → 稳定 φy 越小 → 平面外稳定 D/C 越大。',
  }),
  Lx: Object.freeze({
    clause: 'GB 50005-2017 5.1.5',
    meaning: '强轴计算长度（m）；留空 = 取构件几何长度。',
    impact: 'l0x = Kx·Lx，λx = l0x/ix；Lx 越大，稳定承载力越低。',
  }),
  Ly: Object.freeze({
    clause: 'GB 50005-2017 5.1.5',
    meaning: '弱轴计算长度（m）；留空 = 取构件几何长度。',
    impact: '影响 λy 与弱轴稳定；Lx/Ly 填反会把控制方向算错。',
  }),
  leFactor: Object.freeze({
    clause: 'GB 50005-2017 表 5.2.2-2',
    meaning: '受弯侧向计算长度系数 le/lu（缺省 1.0：简支等端弯矩、荷载在梁顶）；lu 取构件几何长度。',
    impact: 'le 越大 → λB = √(le·h/b²) 越大 → φl 越小 → 侧向稳定 D/C 越大。',
  }),
  lateralBracing: Object.freeze({
    clause: 'GB 50005-2017 5.2.3',
    meaning: '受弯构件侧向支承条件（无 / 檩条 / 密铺板 / 密铺板+横隔板 / 上下边缘连续约束）。',
    impact: '满足对应 h/b 条件时取 φl=1；否则按 5.2.2 计算 φl。',
  }),
  initialEccentricityRatio: Object.freeze({
    clause: 'GB 50005-2017 5.3.2',
    meaning: '压弯构件初始偏心距 e0/h（规范缺省 0.05h）。',
    impact: 'e0 越大 → N·e0 项与 k/k0 越大 → φm 越小 → 压弯稳定 D/C 越大。',
  }),
  dcLimit: Object.freeze({
    clause: 'GB 50005-2017 承载力极限 / 正常使用极限',
    meaning: '判定 pass/fail 的 D/C 阈值；允许 0.5–1.0。',
    impact: '阈值越低越严；结果表控制项、D/C 云图与报告结论都按它判定；不能大于 1.0。',
  }),
  considerSeismic: Object.freeze({
    clause: 'GB 50005-2017 表 4.2.10',
    meaning: '地震组合是否乘承载力抗震调整系数 γRE。',
    impact:
      '打开且组合含地震作用时：柱、梁 γRE=0.80；偏拉、受剪 γRE=0.85。非地震组合或关闭时 γRE=1。',
  }),
  designSection: Object.freeze({
    clause: '—（设计工具参数）',
    meaning: '设计截面覆盖：只支持矩形 {shape:"rect", params:{b,h}}，单位米。',
    impact: '覆盖建模截面的 b/h，用于施工图改截面而不改模型；分析结果仍绑定原模型。',
  }),
})

/** 取一条参数说明；未知键返回 undefined（调用方不渲染 `?`）。 */
export function timberHelpOf(key) {
  return typeof key === 'string' && Object.hasOwn(TIMBER_HELP, key) ? TIMBER_HELP[key] : undefined
}
