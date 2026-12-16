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
 * | 钢筋 `E` | HPB300 2.1e8、HRB400/HRB500 2.0e8 kPa | GB 50010-2010（2015 年版）表 4.2.5 钢筋弹性模量 Es |
 * | 铝合金 `E` | 7.0e7 kPa | GB 50429-2007 表 4.2.4 铝合金材料的物理性能指标 |
 * | 木材 `E` | TC17/TC15/TC13 1.0e7、TC11 9.0e6 kPa | GB 50005-2017 表 4.3.1-3 木材的强度设计值和弹性模量 |
 * | 钢筋 `ν` | 0.3 | 常用值（GB 50010 未规定） |
 * | 铝合金 `ν` | 0.3 | GB 50429-2007 表 4.2.4 |
 * | 木材 `ν` | 0.3 | 等效各向同性假设（GB 50005 未给泊松比） |
 * | 混凝土 `ρ` | 25 kN/m³ | GB 50009 附录 A 钢筋混凝土常用容重 |
 * | 钢材 `ρ` | 78.5 kN/m³ | 常用值（7850 kg/m³） |
 * | 钢筋 `ρ` | 78.5 kN/m³ | 常用值（7850 kg/m³） |
 * | 铝合金 `ρ` | 27.0 kN/m³ | GB 50429-2007 表 4.2.4（2700 kg/m³） |
 * | 木材 `ρ` | 5.0 kN/m³ | GB 50009 附录 A 木材自重（杉木 4.0，松木 5.0~6.0）；按结构用软木取代表值 |
 * | 混凝土 `α` | 1.0e-5 /℃ | 常用值 |
 * | 钢材 `α` | 1.2e-5 /℃ | 常用值 |
 * | 钢筋 `α` | 1.2e-5 /℃ | 工程常用值（与钢材同，GB 50010 未规定） |
 * | 铝合金 `α` | 2.3e-5 /℃ | GB 50429-2007 表 4.2.4（23×10⁻⁶ /℃） |
 * | 木材 `α` | 5.0e-6 /℃ | 顺纹线膨胀工程常用值；GB 50005 未规定，等效各向同性近似 |
 *
 * ⚠️ **这是"常用值"不是规范表**：正式计算书里的材料参数应以项目采用的规范
 * 版本与设计说明为准；本库的价值是"不用每次手填"，而不是替代核对。
 * 库版本 `2024-11` 只用于回答"这份数据从哪版库来"（导入时写进 `origin`）。
 *
 * 钢筋 / 铝合金 / 木材**只列物理量与牌号**，不写 `design`：GB 50010 的钢筋
 * 强度、GB 50429 的铝合金强度、GB 50005 的木材强度设计值都随牌号（与木材
 * 组别 / 使用条件）变化，归设计插件在验算时按牌号查表（ADR-0019 §二/§四）。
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
 * 钢筋常用物理量与牌号（GB 50010-2010）。
 *
 * E 按表 4.2.5：HPB300 为 2.1×10⁵ N/mm²，HRB400 / HRB500 为 2.0×10⁵ N/mm²。
 * ν / ρ / α 取工程常用值（规范未逐项规定）；`design.fy` / `fu` 归设计插件按牌号查表。
 */
const REBAR: readonly MaterialLibraryEntry[] = [
  { entryId: 'HPB300', name: 'HPB300 钢筋', kind: 'rebar', grade: 'HPB300', elastic: { E: 2.1e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 } },
  { entryId: 'HRB400', name: 'HRB400 钢筋', kind: 'rebar', grade: 'HRB400', elastic: { E: 2.0e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 } },
  { entryId: 'HRB500', name: 'HRB500 钢筋', kind: 'rebar', grade: 'HRB500', elastic: { E: 2.0e8, nu: 0.3, density: 78.5, alpha: 1.2e-5 } },
]

/**
 * 铝合金常用物理量与牌号（GB 50429-2007）。
 *
 * 物理性能指标按表 4.2.4：E = 7.0×10⁴ N/mm²、ν = 0.3、ρ = 2700 kg/m³、
 * α = 23×10⁻⁶ /℃；三种牌号共用同一组物理量，差异在强度（归设计插件）。
 */
const ALUMINUM: readonly MaterialLibraryEntry[] = [
  { entryId: '6061-T6', name: '6061-T6 铝合金', kind: 'aluminum', grade: '6061-T6', elastic: { E: 7.0e7, nu: 0.3, density: 27.0, alpha: 2.3e-5 } },
  { entryId: '6063-T5', name: '6063-T5 铝合金', kind: 'aluminum', grade: '6063-T5', elastic: { E: 7.0e7, nu: 0.3, density: 27.0, alpha: 2.3e-5 } },
  { entryId: '6082-T6', name: '6082-T6 铝合金', kind: 'aluminum', grade: '6082-T6', elastic: { E: 7.0e7, nu: 0.3, density: 27.0, alpha: 2.3e-5 } },
]

/**
 * 木材常用物理量与强度等级（GB 50005-2017）。
 *
 * TC17 / TC15 / TC13 / TC11 的 E 按表 4.3.1-3：前三个为 1.0×10⁴ N/mm²，
 * TC11 为 9.0×10³ N/mm²。本库**不写**顺纹抗拉 / 抗压 / 抗弯 / 抗剪设计值
 * （`design.ft0 / fc0 / fm / fv`）：GB 50005 的设计值还随组别与使用条件调整，
 * 由木结构设计插件按牌号与条件查表；材料对象需要显式覆盖时才填。
 *
 * ν / α 规范未规定：按用户确定的**等效各向同性**口径取 ν = 0.3、顺纹 α = 5e-6 /℃；
 * ρ 取 GB 50009 附录 A 结构用软木的代表值 5.0 kN/m³（杉木 4.0、松木 5.0~6.0）。
 */
const TIMBER: readonly MaterialLibraryEntry[] = [
  { entryId: 'TC17', name: 'TC17 木材', kind: 'timber', grade: 'TC17', elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 } },
  { entryId: 'TC15', name: 'TC15 木材', kind: 'timber', grade: 'TC15', elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 } },
  { entryId: 'TC13', name: 'TC13 木材', kind: 'timber', grade: 'TC13', elastic: { E: 1.0e7, nu: 0.3, density: 5.0, alpha: 5.0e-6 } },
  { entryId: 'TC11', name: 'TC11 木材', kind: 'timber', grade: 'TC11', elastic: { E: 9.0e6, nu: 0.3, density: 5.0, alpha: 5.0e-6 } },
]

/**
 * 本库全部材料条目（**顺序即选择器展示顺序**）：
 * 混凝土 C20–C50、钢材 Q235/Q355、钢筋 HPB300/HRB400/HRB500、
 * 铝合金 6061-T6/6063-T5/6082-T6、木材 TC17/TC15/TC13/TC11。
 *
 * 导出不可变数组：库数据是只读资产，调用方要改用 `materialFromLibrary` 复制，
 * 而不是原地改库（改了库会悄悄影响所有后续导入）。
 */
export const GB_CN_MATERIAL_ENTRIES: readonly MaterialLibraryEntry[] = [
  ...CONCRETE,
  ...STEEL,
  ...REBAR,
  ...ALUMINUM,
  ...TIMBER,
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
