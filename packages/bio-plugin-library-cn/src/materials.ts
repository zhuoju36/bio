/**
 * GB 常用材料库 —— **常用值，不是规范表**。
 *
 * ## v8 单位（ADR-0059 §1）
 *
 * 库条目与 `StructMaterial` 同单位：`E` **kPa**、`density` **kN/m³**、
 * `design` **kPa**、`alpha` 1/℃。界面显示 MPa 是 UI 的换算，不进库契约。
 *
 * 本库只含**物理量**（`E / ν / ρ / α`）与规范**牌号**（`grade`），不含
 * `design`（规范强度）：强度是规范对材料的解读（同一个 `C30` 在 GB/EN 下
 * 强度不同），归规范验算插件，由它在验算时按 `grade` 查表（ADR-0019 §二/§四）。
 * 材料对象允许显式 `design` 覆盖，但本库不提供——避免把某一版规范表钉进数据。
 *
 * ## 取值来源（都是工程常用值，不是逐条抄规范表）
 *
 * | 量 | 取值 | 说明 |
 * |---|---|---|
 * | 混凝土 `E` | C20 2.55e7 … C50 3.45e7 kPa | GB 50010-2010（2015 年版）表 4.1.5 弹性模量 Ec 的常用值 |
 * | 钢材 `E` | 2.06e8 kPa | GB 50017-2017 常用取值（2.06×10⁵ N/mm²） |
 * | 混凝土 `ν` | 0.2 | 常用值 |
 * | 钢材 `ν` | 0.3 | 常用值 |
 * | 混凝土 `ρ` | 25 kN/m³ | GB 50009 附录 A 钢筋混凝土常用容重 |
 * | 钢材 `ρ` | 78.5 kN/m³ | 常用值（7850 kg/m³） |
 * | 混凝土 `α` | 1.0e-5 /℃ | 常用值 |
 * | 钢材 `α` | 1.2e-5 /℃ | 常用值 |
 *
 * ⚠️ **这是"常用值"不是规范表**：正式计算书里的材料参数应以项目采用的规范
 * 版本与设计说明为准；本库的价值是"不用每次手填"，而不是替代核对。
 * 库版本 `2024-11` 只用于回答"这份数据从哪版库来"（导入时写进 `origin`）。
 *
 * ## 条目名 vs 文档实体名
 *
 * 条目的 `name`（`'C30 混凝土'`）只给**库选择列表**做显示；导入到文档后
 * `StructMaterial.name` 取 `entryId`（`'C30'`）。文档实体名是计算书 / 材料表
 * 的稳定标识；规范插件按 `grade` 认牌号，不按显示名猜。
 */

import type { LibrarySpec, MaterialLibraryEntry } from '@building-in-one/bio-struct-analysis'

/** 混凝土常用物理量（v8：E kPa、ρ kN/m³）。 */
const CONCRETE: readonly MaterialLibraryEntry[] = [
  { entryId: 'C20', name: 'C20 混凝土', kind: 'concrete', grade: 'C20', elastic: { E: 2.55e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C25', name: 'C25 混凝土', kind: 'concrete', grade: 'C25', elastic: { E: 2.8e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C30', name: 'C30 混凝土', kind: 'concrete', grade: 'C30', elastic: { E: 3.0e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C35', name: 'C35 混凝土', kind: 'concrete', grade: 'C35', elastic: { E: 3.15e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C40', name: 'C40 混凝土', kind: 'concrete', grade: 'C40', elastic: { E: 3.25e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C45', name: 'C45 混凝土', kind: 'concrete', grade: 'C45', elastic: { E: 3.35e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
  { entryId: 'C50', name: 'C50 混凝土', kind: 'concrete', grade: 'C50', elastic: { E: 3.45e7, nu: 0.2, density: 25, alpha: 1.0e-5 } },
]

/** 结构钢材常用物理量与牌号；`E/ν/ρ/α` 与牌号无关，牌号差异只在强度（归规范插件）。 */
const STEEL: readonly MaterialLibraryEntry[] = [
  { entryId: 'Q235', name: 'Q235 钢材', kind: 'steel', grade: 'Q235', elastic: { E: 2.06e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 } },
  { entryId: 'Q355', name: 'Q355 钢材', kind: 'steel', grade: 'Q355', elastic: { E: 2.06e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 } },
]

/**
 * 本库全部材料条目（**顺序即选择器展示顺序**）：混凝土 C20–C50、钢材 Q235/Q355。
 *
 * 导出不可变数组：库数据是只读资产，调用方要改用 `materialFromLibrary` 复制，
 * 而不是原地改库（改了库会悄悄影响所有后续导入）。
 */
export const GB_CN_MATERIAL_ENTRIES: readonly MaterialLibraryEntry[] = [...CONCRETE, ...STEEL]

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
