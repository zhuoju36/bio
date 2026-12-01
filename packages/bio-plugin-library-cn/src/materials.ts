/**
 * GB 常用材料库 —— **常用值，不是规范表**。
 *
 * 本库只含**物理量**（`E / ν / ρ / αT`），不含 `fck/fcd/ftk/ftd/fy/fyd` 等强度：
 * 强度是规范对材料的解读（同一个 `C30` 在 GB/EN 下强度不同），归规范验算插件，
 * 由它在验算时提供并写进结果（ADR-0019 §二/§四）。
 *
 * ## 取值来源（都是工程常用值，不是逐条抄规范表）
 *
 * | 量 | 取值 | 说明 |
 * |---|---|---|
 * | 混凝土 `E` | C20 2.55e10 … C50 3.45e10 Pa | GB 50010-2010（2015 年版）表 4.1.5 弹性模量 Ec 的常用值 |
 * | 钢材 `E` | 2.06e11 Pa | GB 50017-2017 常用取值（2.06×10⁵ N/mm²） |
 * | 混凝土 `ν` | 0.2 | 常用值 |
 * | 钢材 `ν` | 0.3 | 常用值 |
 * | 混凝土 `ρ` | 2500 kg/m³ | GB 50009 附录 A 钢筋混凝土常用容重（按 25 kN/m³ 折算） |
 * | 钢材 `ρ` | 7850 kg/m³ | 常用值 |
 * | 混凝土 `αT` | 1.0e-5 /K | 常用值 |
 * | 钢材 `αT` | 1.2e-5 /K | 常用值 |
 *
 * ⚠️ **这是"常用值"不是规范表**：正式计算书里的材料参数应以项目采用的规范
 * 版本与设计说明为准；本库的价值是"不用每次手填"，而不是替代核对。
 * 库版本 `2024-11` 只用于回答"这份数据从哪版库来"（导入时写进 `origin`）。
 *
 * 强度另有一层提醒：`Q235` / `Q355` 在 GB 50017 里的 `fy` 随**板厚分组**变化，
 * 更说明强度不能挂在材料库里——那需要"材料 × 板厚"的二维表，不属于本契约。
 *
 * ## 条目名 vs 文档实体名
 *
 * 条目的 `name`（`'C30 混凝土'`）只给**库选择列表**做显示；导入到文档后
 * `MaterialDef.name` 取 `entryId`（`'C30'`）。原因：文档实体名要能进计算书、
 * 材料表，并且短期规范插件按名字认牌号——名字一旦可被库作者随手改，
 * 语义匹配就会静默失效。将来需要"显示名 ≠ 牌号"时加 `grade` 字段，
 * 而不是把两者揉进 `name`。
 */

import type { LibrarySpec, MaterialLibraryEntry } from '@building-in-one/bio-struct-analysis'

/**
 * 混凝土常用物理量。
 *
 * 只列到 C50：更高强度混凝土（C55–C80）的 `Ec` 与线膨胀系数在工程上另有取值，
 * 且不是大多数项目的常用项；加条目的成本很低（改这个数组即可），
 * 但在没有核对取值来源前不擅自扩张。
 */
const CONCRETE: readonly MaterialLibraryEntry[] = [
  {
    entryId: 'C20',
    name: 'C20 混凝土',
    kind: 'concrete',
    E: 2.55e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C25',
    name: 'C25 混凝土',
    kind: 'concrete',
    E: 2.8e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C30',
    name: 'C30 混凝土',
    kind: 'concrete',
    E: 3.0e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C35',
    name: 'C35 混凝土',
    kind: 'concrete',
    E: 3.15e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C40',
    name: 'C40 混凝土',
    kind: 'concrete',
    E: 3.25e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C45',
    name: 'C45 混凝土',
    kind: 'concrete',
    E: 3.35e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
  {
    entryId: 'C50',
    name: 'C50 混凝土',
    kind: 'concrete',
    E: 3.45e10,
    nu: 0.2,
    density: 2500,
    alphaT: 1.0e-5,
  },
]

/** 结构钢材常用物理量。`E/ν/ρ/αT` 与牌号无关，牌号差异只在强度（归规范插件）。 */
const STEEL: readonly MaterialLibraryEntry[] = [
  {
    entryId: 'Q235',
    name: 'Q235 钢材',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
    alphaT: 1.2e-5,
  },
  {
    entryId: 'Q355',
    name: 'Q355 钢材',
    kind: 'steel',
    E: 2.06e11,
    nu: 0.3,
    density: 7850,
    alphaT: 1.2e-5,
  },
]

/**
 * 本库全部材料条目（**顺序即选择器展示顺序**）：混凝土 C20–C50、钢材 Q235/Q355。
 *
 * 导出不可变数组：库数据是只读资产，调用方要改用 `materialFromLibrary` 复制，
 * 而不是原地改库（改了库会悄悄影响所有后续导入）。
 */
export const GB_CN_MATERIAL_ENTRIES: readonly MaterialLibraryEntry[] = [
  ...CONCRETE,
  ...STEEL,
]

/**
 * GB 常用材料库。
 *
 * `id: 'gb-cn'` 与截面库同 id 是刻意的：它们**各自命名空间**
 * （`ctx.structLibraries` 按 `kind + id` 区分），一个插件同时提供两类库很正常。
 */
export const GB_CN_MATERIALS: LibrarySpec<'material'> = {
  id: 'gb-cn',
  label: 'GB 常用材料',
  kind: 'material',
  version: '2024-11',
  list: () => GB_CN_MATERIAL_ENTRIES,
  get: (entryId) => GB_CN_MATERIAL_ENTRIES.find((entry) => entry.entryId === entryId),
}
