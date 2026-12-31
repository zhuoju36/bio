/**
 * GB 常用截面库（v8）—— 只给**几何 part**，截面特性由形状公式计算。
 *
 * ## v8 契约（ADR-0059 P1-F）
 *
 * 库条目不再有 `shape / params / properties`，而是 `parts`：
 *
 *  - 每个 part 是该截面的一块几何 + `role` + 材料**名**（如 `Q355`）；
 *  - 导入时由 workbench / `sectionFromLibrary` 按文档材料名解析成 `materialId`；
 *  - `properties` 不再是库字段：`A/Iu/Iv/J/W/Wpl/As` 由 part 形状公式现场计算，
 *    公式修正后全库自动跟随，库里不会多出第二套真相。
 *
 * ## 尺寸来源与口径
 *
 * - H 型钢 `HW200×200 / HW300×300 / HM294×200` 取 GB/T 11263-2017 的
 *   **名义尺寸**（`h / b / tw / tf`，单位米），**不含圆角（r）**；
 * - 箱形 `200×200×12` 为焊接箱形截面的常见名义尺寸（外廓 200、壁厚 12）；
 * - 槽钢 `[20a`、等边角钢 `L100×10` 取 GB/T 706-2016 的名义尺寸，不含圆角；
 * - 圆管 `Φ400×12`、T 形 `T200×200` 与冷弯 Z 形 `Z200×70×2.5` 标注为**示例值**：
 *   它们是常见做法的取值，不承诺对应某一版规格表。
 *
 * ## 与规格表（含圆角）的偏差
 *
 * 忽略圆角会系统性低估面积与强轴惯性矩（圆角把材料加在翼缘与腹板交界处，
 * 离形心远）。本库（名义尺寸、无圆角）的 A / Iu 相对规格表偏小 2%–5%，
 * 偏差**全部来自圆角**，不是公式写错；需要与规范表逐位对照的项目请自建
 * "规格表库"（导入的 `FrameSection` 可手工改尺寸，或另给显式特性），
 * 或者接受这个偏小的保守偏差。
 *
 * ## 其它口径
 *
 * - `J` 是薄壁近似（开口 `Σ(b·t³)/3`、闭口 `4·Am²·t/s_m`），不计圆角与翘曲；
 * - 全部尺寸**米**：界面显示 mm 是 UI 的换算，文档层混进 mm 会让刚度差 1000 倍；
 * - 本库只含**几何**：材料用名字引用（`Q355`），导入前需先在文档里导入该材料；
 * - 库版本 `2024-11` 只用于回答"这份数据从哪版库来"（导入时写进 `origin`）。
 */

import type { LibrarySpec, SectionLibraryEntry } from '@building-in-one/bio-struct-analysis'

/**
 * 本库全部截面条目（**顺序即选择器展示顺序**）。
 *
 * 尺寸一律**米**；part 的字段名按 v8 `SectionPart` 的工程叫法
 * （`height / flangeWidth / webThickness / flangeThickness / legA / legB / thickness`）。
 */
export const GB_CN_SECTION_ENTRIES: readonly SectionLibraryEntry[] = [
  // ── H 型钢（GB/T 11263-2017 名义尺寸，忽略圆角） ──────────────────
  {
    entryId: 'HW200x200',
    name: 'HW200×200 H 型钢',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'I',
        height: 0.2,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.012,
      },
    ],
  },
  {
    entryId: 'HW300x300',
    name: 'HW300×300 H 型钢',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'I',
        height: 0.3,
        flangeWidth: 0.3,
        webThickness: 0.01,
        flangeThickness: 0.015,
        bottomFlangeWidth: 0.3,
        bottomFlangeThickness: 0.015,
      },
    ],
  },
  {
    entryId: 'HM294x200',
    name: 'HM294×200 H 型钢',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'I',
        height: 0.294,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
        bottomFlangeWidth: 0.2,
        bottomFlangeThickness: 0.012,
      },
    ],
  },
  // ── 焊接箱形（常见名义尺寸） ────────────────────────────────────
  {
    entryId: 'BOX200x200x12',
    name: '箱形 200×200×12',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'box',
        width: 0.2,
        height: 0.2,
        wallThickness: 0.012,
      },
    ],
  },
  // ── 圆管（**示例值**：常见做法，不对应特定规格表） ─────────────────
  {
    entryId: 'CHS400x12',
    name: '圆管 Φ400×12（示例值）',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'circle-tube',
        outer: 0.4,
        thickness: 0.012,
      },
    ],
  },
  // ── 槽钢（GB/T 706-2016 [20a 名义尺寸，忽略圆角） ──────────────────
  {
    entryId: 'C20a',
    name: '槽钢 [20a',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'channel',
        height: 0.2,
        flangeWidth: 0.073,
        webThickness: 0.007,
        flangeThickness: 0.011,
      },
    ],
  },
  // ── 等边角钢（GB/T 706-2016 L100×10 名义尺寸，忽略圆角） ────────────
  {
    entryId: 'L100x10',
    name: '角钢 L100×10',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'angle',
        legA: 0.1,
        legB: 0.1,
        thickness: 0.01,
      },
    ],
  },
  // ── T 形（**示例值**：常见焊接 T 形） ─────────────────────────────
  {
    entryId: 'T200x200',
    name: 'T 形 T200×200（示例值）',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'tee',
        height: 0.2,
        flangeWidth: 0.2,
        webThickness: 0.008,
        flangeThickness: 0.012,
      },
    ],
  },
  // ── 冷弯 Z 形（**示例值**：不含卷边的简化几何） ─────────────────────
  {
    entryId: 'Z200x70x2.5',
    name: 'Z 型檩条 Z200×70×2.5（示例值，不含卷边）',
    kind: 'uniform',
    parts: [
      {
        id: 'part-1',
        role: 'steel',
        material: 'Q355',
        shape: 'zed',
        height: 0.2,
        flangeWidth: 0.07,
        webThickness: 0.0025,
        flangeThickness: 0.0025,
      },
    ],
  },
]

/**
 * GB 常用截面库。
 *
 * 与材料库同 `id` `'gb-cn'`、不同命名空间（`kind + id` 区分）。
 */
export const GB_CN_SECTIONS: LibrarySpec<'section'> = {
  id: 'gb-cn',
  label: 'GB 常用截面',
  kind: 'section',
  version: '2024-11',
  list: () => GB_CN_SECTION_ENTRIES,
  get: (entryId) => GB_CN_SECTION_ENTRIES.find((entry) => entry.entryId === entryId),
}
