/**
 * GB 常用截面库 —— 按**名义尺寸**计算的截面特性，不是型钢规格表。
 *
 * ## 尺寸来源与口径
 *
 * - H 型钢 `HW200×200 / HW300×300 / HM294×200` 取 GB/T 11263-2017 的
 *   **名义尺寸**（`h / b / tw / tf`，单位米）；
 * - 箱形 `200×200×12` 为焊接箱形截面的常见名义尺寸（外廓 200、壁厚 12）。
 *
 * 截面特性**按名义尺寸直接计算**，公式写在下面的辅助函数注释里。
 * ⚠️ 与规格表的两点差异必须知道：
 *
 * 1. 计算**不含圆角（r）**，所以 `A / Iu / Iv` 比规格表值略小（约 1%–3%）；
 *    规格表含圆角，若项目必须与规范表逐位对照，请以规格表值为准并自建库。
 * 2. `J` 是**薄壁近似**：开口截面用 `Σ(b·t³)/3`，闭口截面用
 *    `4·Am²·t/sm`，都不计圆角与翘曲约束。扭转常数在工程上本就按近似值用，
 *    但不要把它当成精确解。
 *
 * 本库只含**几何**：不含材料、更不含强度（强度归规范插件，ADR-0019 §四）。
 * 库版本 `2024-11` 只用于回答"这份数据从哪版库来"（导入时写进 `origin`）。
 *
 * 条目的 `name`（`'HW300×300 H 型钢'`）只给库选择列表显示；导入到文档后
 * `SectionDef.name` 取 `entryId`（`'HW300x300'`，工程上的型号写法），
 * 与材料库同一口径：文档实体名是稳定标识，不是可编辑的显示字符串。
 */

import type {
  LibrarySpec,
  SectionLibraryEntry,
  SectionProperties,
} from '@zhuoju36/bio-struct-analysis'

/**
 * H 型钢截面特性（全部单位：米、m²、m⁴）。
 *
 * 轴约定与 `document.ts` 的 `SectionProperties` 一致：
 * `u` 沿翼缘宽度 `b` 方向（**强轴**），`v` 沿截面高度 `h` 方向（弱轴）。
 *
 * 推导（名义尺寸、忽略圆角）：
 *
 * - 腹板净高 `hw = h − 2·tf`
 * - `A  = 2·b·tf + hw·tw`
 * - `Iu = [b·h³ − (b − tw)·hw³] / 12`（绕 u 轴，强轴）
 * - `Iv = [2·tf·b³ + hw·tw³] / 12`（绕 v 轴，弱轴）
 * - `J  ≈ [2·b·tf³ + hw·tw³] / 3`（开口薄壁自由扭转近似，不计圆角与翘曲）
 */
function hSectionProperties(h: number, b: number, tw: number, tf: number): SectionProperties {
  const webHeight = h - 2 * tf
  return {
    A: 2 * b * tf + webHeight * tw,
    Iu: (b * h ** 3 - (b - tw) * webHeight ** 3) / 12,
    Iv: (2 * tf * b ** 3 + webHeight * tw ** 3) / 12,
    J: (2 * b * tf ** 3 + webHeight * tw ** 3) / 3,
  }
}

/**
 * 矩形箱形（闭口）截面特性（单位：米、m²、m⁴）。
 *
 * 轴约定同 {@link hSectionProperties}：`u` 沿宽度 `b`、`v` 沿高度 `h`。
 *
 * 推导（外廓 `b × h`、壁厚 `t`、忽略圆角）：
 *
 * - 内净尺寸 `bi = b − 2t`、`hi = h − 2t`
 * - `A  = b·h − bi·hi`
 * - `Iu = [b·h³ − bi·hi³] / 12`
 * - `Iv = [h·b³ − hi·bi³] / 12`
 * - `J  = 4·Am²·t / sm`（闭口薄壁扭转；`Am` 为中线围成面积，
 *   `sm` 为中线周长：`Am = (b − t)(h − t)`、`sm = 2[(b − t) + (h − t)]`）。
 *   `t` 相比于外廓不算很薄，所以这是**近似值**；更精确的闭口截面扭转需要
 *   计入角部与壁厚效应，不属于本库范围。
 */
function boxSectionProperties(b: number, h: number, t: number): SectionProperties {
  const innerB = b - 2 * t
  const innerH = h - 2 * t
  const meanB = b - t
  const meanH = h - t
  const meanArea = meanB * meanH
  const meanPerimeter = 2 * (meanB + meanH)
  return {
    A: b * h - innerB * innerH,
    Iu: (b * h ** 3 - innerB * innerH ** 3) / 12,
    Iv: (h * b ** 3 - innerH * innerB ** 3) / 12,
    J: (4 * meanArea ** 2 * t) / meanPerimeter,
  }
}

/**
 * 本库全部截面条目（**顺序即选择器展示顺序**）。
 *
 * 尺寸一律**米**：`params` 与 `SectionDef` 同形，界面显示 mm 是 UI 的换算，
 * 文档层若混进 mm，一处定义会让二十根梁的刚度差 1000 倍且不会报错。
 */
export const GB_CN_SECTION_ENTRIES: readonly SectionLibraryEntry[] = [
  {
    entryId: 'HW200x200',
    name: 'HW200×200 H 型钢',
    shape: 'H',
    params: { h: 0.2, b: 0.2, tw: 0.008, tf: 0.012 },
    properties: hSectionProperties(0.2, 0.2, 0.008, 0.012),
  },
  {
    entryId: 'HW300x300',
    name: 'HW300×300 H 型钢',
    shape: 'H',
    params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
    properties: hSectionProperties(0.3, 0.3, 0.01, 0.015),
  },
  {
    entryId: 'HM294x200',
    name: 'HM294×200 H 型钢',
    shape: 'H',
    params: { h: 0.294, b: 0.2, tw: 0.008, tf: 0.012 },
    properties: hSectionProperties(0.294, 0.2, 0.008, 0.012),
  },
  {
    entryId: 'BOX200x200x12',
    name: '箱形 200×200×12',
    shape: 'box',
    params: { b: 0.2, h: 0.2, t: 0.012 },
    properties: boxSectionProperties(0.2, 0.2, 0.012),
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
