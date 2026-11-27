/**
 * 定义对话框的**纯函数层**：草稿 ↔ 校验 ↔ 请求体 ↔ 预览行。
 *
 * 与 DOM 分开（`definitions-dialog.js` 只负责把这里的结果摆成输入框），
 * 这样"哪一格非法、错误文案是什么、形状参数表长什么样"可以不用 DOM 直接断言，
 * 也保证**校验只有一份**：对话框的红框、禁用按钮与服务端 400 用的是同一套规则
 * 与措辞（服务端在 `examples/bio-demo-web/src/definitions.ts`）。
 *
 * ## 单位约定
 *
 * 文档层一律 SI（`MaterialDef.E` 是 Pa、`SectionDef.params` 是米），界面按工程
 * 习惯显示：弹性模量用 **GPa**、截面参数按 `SectionShapeSpec.params[*].unit`
 * 原样（米 / 弧度）。换算是本文件的职责，对话框不许自己乘 1e9。
 *
 * ## 为什么截面参数行必须由 spec 生成
 *
 * `SectionShapeSpec.params` 是"界面上能填什么"与"公式真正用到的参数"的
 * **唯一同源**（见 `section-shapes.ts` 文件头）：手写十套表单必然与公式漂移，
 * 新增形状时两边各改一半。因此 `paramRows()` 只遍历 spec.params，一个形状分支
 * 都没有；切换形状时保留同名参数值，靠的也是"同名键"而不是形状知识。
 *
 * ## 预览就是派生用的同一份公式
 *
 * `previewRows()` 调 `shapeSpec.compute(params)`（与派生层、库校验同一函数）。
 * 前端**不**另写一份解析式：一旦两份公式漂移，对话框会预览 0.16、实际算 0.14，
 * 而用户无从判断哪个是真的。
 */

import { isSurfaceSectionDefinition, surfaceSectionThickness } from './labels.js'
import { formatNumber } from './units.js'

/** 材料种类（与 `MATERIAL_KINDS` 对应；顺序即下拉顺序）。 */
export const MATERIAL_KIND_OPTIONS = [
  { value: 'concrete', label: '混凝土' },
  { value: 'steel', label: '钢' },
  { value: 'composite', label: '组合' },
]

/**
 * 截面类型（存进 `SectionDef.kind`）。
 *
 * 顺序即对话框顶部下拉的顺序：**框架截面是缺省**（绝大多数截面是梁柱截面），
 * 面截面是后加的第二种用途。框架截面保存时**不写** `kind`——旧文档因此保持
 * 逐位不变；面截面保存时写 `kind: 'surface'`（见 `validateSectionDraft`）。
 */
export const SECTION_KIND_OPTIONS = [
  { value: 'frame', label: '框架截面' },
  { value: 'surface', label: '面截面' },
]

/** 面截面的厚度参数键（文档层米；界面按 mm 输入）。 */
export const SURFACE_THICKNESS_PARAM = 'thickness'

/** 拾取草稿的截面类型；未知值按框架截面（旧草稿没有这个字段）。 */
export function draftSectionKind(draft) {
  return draft?.kind === 'surface' ? 'surface' : 'frame'
}

/** 面截面厚度的**界面值**（mm）；草稿里存米。 */
export function surfaceThicknessMmText(draft) {
  const thickness = parseNumberText(draft?.params?.[SURFACE_THICKNESS_PARAM])
  return Number.isFinite(thickness) && thickness > 0 ? formatNumber(thickness * 1000) : ''
}

/** 自动名：`面 200`（与生成器 `slabSectionName` 同一写法）。 */
export function surfaceSectionAutoName(thicknessMm) {
  const value = Number(thicknessMm)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `面 ${formatNumber(value)}`
}

/** GPa → Pa：文档层存 Pa，界面按 GPa 输入（工程习惯）。 */
export const E_GPA_TO_PA = 1e9

/** 应力的界面单位换算：界面输入/显示 MPa，文档层存 Pa（本构 fy / 硬化模量）。 */
export const STRESS_MPA_TO_PA = 1e6

/** 不可在本对话框编辑的形状：需要形状参数之外的几何数据。 */
export const SHAPE_NEEDS_EXTRA_DATA = {
  polygon: '轮廓点列（outline）',
  composite: '分区（parts）',
}

/**
 * 形状参数表**之外**、但必须原样保留的 `params` 键。
 *
 * `thickness` 是板/墙截面用的壳厚（见 `SectionDef.params` 的说明）：它不是任何
 * 形状的尺寸参数。框架截面形态下对话框不编辑它，但一次"改 b×h"不能把它丢掉
 * ——否则被板/墙引用的截面立刻缺壳厚、派生直接失败。所以草稿会带着它、校验
 * 放行它、原样写回请求体（服务端也接受这个键）。
 *
 * 面截面形态下它反过来是**唯一可编辑**的字段（单位换算：界面 mm、草稿/文档米）。
 */


/* ────────────────────────────── 数值 ────────────────────────────── */

/**
 * 把输入框文本转成数字；空串 / 非数一律 `NaN`。
 *
 * **不把空串当 0**：`''` 转 `Number('')` 是 0，那会让"没填 E"通过"E ≥ 0"的
 * 校验，再把一份 E=0 的材料写进文档。
 */
export function parseNumberText(text) {
  if (typeof text !== 'string') return Number.NaN
  const trimmed = text.trim()
  if (trimmed === '') return Number.NaN
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : Number.NaN
}

function isPositiveFinite(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/** 科学计数法的紧凑写法：`2.133e-3`（去掉尾随零与 `e+` 的加号）。 */
function trimExponential(text) {
  const [mantissa, exponent] = text.split('e')
  if (exponent === undefined) return text
  const trimmed = mantissa.includes('.') ? mantissa.replace(/0+$/, '').replace(/\.$/, '') : mantissa
  const normalisedExponent = exponent.startsWith('+') ? exponent.slice(1) : exponent
  return `${trimmed}e${normalisedExponent}`
}

/**
 * 截面特性的显示格式：小量级用科学计数法（`2.133e-3`），常规量级用 6 位有效数字。
 *
 * 截面特性横跨 1e-6～1e1 几个量级（惯性矩常有 1e-3、面积 1e-1），固定小数位
 * 会让前者变成一串 0；抄进计算书时多数或少一个零都要命。
 */
export function formatSectionValue(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (Object.is(value, -0) || value === 0) return '0'
  const abs = Math.abs(value)
  if (abs < 0.1 || abs >= 1e5) return trimExponential(value.toExponential(3))
  return formatNumber(value, 6)
}

/* ─────────────────────────── 草稿 ─────────────────────────── */

/** 新建材料时的初始草稿（E 给一个混凝土量级，避免空地一开始就满屏红）。 */
export function blankMaterialDraft(kind = 'concrete') {
  return { name: '', kind, E: '', nu: '', density: '', alphaT: '', fy: '', hardening: '' }
}

/** 材料定义 → 草稿（E 换算成 GPa；可选字段为空串表示"未给"）。 */
export function materialDraftOf(material) {
  const source = material ?? {}
  const E = typeof source.E === 'number' && Number.isFinite(source.E) ? source.E / E_GPA_TO_PA : ''
  return {
    name: typeof source.name === 'string' ? source.name : '',
    kind:
      typeof source.kind === 'string' && MATERIAL_KIND_OPTIONS.some((item) => item.value === source.kind)
        ? source.kind
        : 'concrete',
    E: E === '' ? '' : formatSectionValue(E),
    nu: typeof source.nu === 'number' ? String(source.nu) : '',
    density: typeof source.density === 'number' ? String(source.density) : '',
    alphaT: typeof source.alphaT === 'number' ? String(source.alphaT) : '',
    // J2 本构参数（P5.2b）：文档层 Pa → 界面 MPa；未填 = 空串（不强制）。
    fy: typeof source.fy === 'number' && Number.isFinite(source.fy) ? formatSectionValue(source.fy / STRESS_MPA_TO_PA) : '',
    hardening:
      typeof source.hardening === 'number' && Number.isFinite(source.hardening)
        ? formatSectionValue(source.hardening / STRESS_MPA_TO_PA)
        : '',
  }
}

/** `[复制]`：以当前草稿为模板新建（名字加 `-副本`，不复制 id）。 */
export function copyMaterialDraft(draft) {
  const base = typeof draft.name === 'string' ? draft.name.trim() : ''
  return { ...draft, name: base === '' ? '新材料-副本' : `${base}-副本` }
}

/**
 * 新建截面时的初始草稿：第一个可编辑形状，参数按 `defaultValue` 预填。
 *
 * 预填只是**界面建议值**（见 `SectionParamSpec.defaultValue`）：没有建议值的
 * 必填参数仍是空串（让校验报"必填"），没有建议值的可选参数不出现（让
 * `compute()` 的派生默认生效）。预填值不会绕过 `validateSectionDraft`——
 * 用户改坏它照样红框。
 *
 * `kind` 取 `'frame'` / `'surface'`：面截面的草稿只有厚度一个参数，形状固定
 * 写 `rect`（契约要求 `shape` 必填，而面截面不看形状尺寸；保存时也按这个
 * 规范形态写回）。
 */
export function blankSectionDraft(shapes, kind = 'frame') {
  if (kind === 'surface') {
    return { name: '', kind: 'surface', shape: 'rect', params: { [SURFACE_THICKNESS_PARAM]: '' } }
  }
  const spec = editableShapes(shapes)[0]
  const params = {}
  if (spec !== undefined) {
    for (const [key, meta] of Object.entries(spec.params ?? {})) {
      const defaultValue = typeof meta.defaultValue === 'number' ? meta.defaultValue : undefined
      if (defaultValue !== undefined) {
        params[key] = String(defaultValue)
      } else if (meta.required === true) {
        params[key] = ''
      }
    }
  }
  return { name: '', kind: 'frame', shape: spec?.kind ?? '', params }
}

/**
 * 截面定义 → 草稿（参数值转字符串；未知形状原样保留，由校验给出可操作错误）。
 *
 * **旧文档的"只带 thickness 的截面"自动进入面截面形态**（见
 * `isSurfaceSectionDefinition`）：它没有 `kind`，但只被面构件引用、参数里只有
 * 厚度；不这样推断的话，打开它就会走框架截面形态、因为缺 b/h 而无法保存。
 * 面截面草稿只保留 thickness——形状尺寸不参与计算，保存时按规范形态写回
 * `shape: 'rect'`。
 */
export function sectionDraftOf(section, category) {
  const source = section ?? {}
  // 对话框按类别打开（框架 / 面两个入口），类别由调用方给定；只在不给类别时
  // 才退回"按 thickness 推断"（测试与旧调用点）。
  const surface =
    category === 'surface' ||
    (category !== 'frame' && isSurfaceSectionDefinition(source))
  if (surface) {
    const thickness = surfaceSectionThickness(source)
    return {
      name: typeof source.name === 'string' ? source.name : '',
      kind: 'surface',
      shape: 'rect',
      params: {
        [SURFACE_THICKNESS_PARAM]:
          thickness === undefined ? '' : String(thickness),
      },
    }
  }
  const params = {}
  if (source.params !== null && typeof source.params === 'object') {
    for (const [key, value] of Object.entries(source.params)) {
      // thickness 属于面截面集合；框架截面草稿不带它（服务端也会拒绝）。
      if (key === SURFACE_THICKNESS_PARAM) continue
      if (typeof value === 'number' && Number.isFinite(value)) params[key] = String(value)
    }
  }
  return {
    name: typeof source.name === 'string' ? source.name : '',
    kind: 'frame',
    shape: typeof source.shape === 'string' ? source.shape : '',
    params,
  }
}

/** `[复制]`：以当前截面为模板新建（名字加 `-副本`）。 */
export function copySectionDraft(draft) {
  const base = typeof draft.name === 'string' ? draft.name.trim() : ''
  return {
    ...draft,
    name: base === '' ? '新截面-副本' : `${base}-副本`,
    params: { ...draft.params },
  }
}

/* ─────────────────────────── 形状与参数行 ─────────────────────────── */

/** 形状来源归一：数组 / 注册表（有 `list()`）/ 其它 → 数组。 */
export function normalizeShapes(shapes) {
  if (Array.isArray(shapes)) return shapes
  if (shapes !== null && typeof shapes === 'object' && typeof shapes.list === 'function') {
    try {
      const list = shapes.list()
      return Array.isArray(list) ? list : []
    } catch {
      return []
    }
  }
  return []
}

/**
 * 可在本对话框里编辑的形状：排除 `polygon` / `composite`。
 *
 * 它们需要 `outline` / `parts`（放不进参数表），本对话框不编辑那些字段；
 * 放进下拉框只会让用户选到一个"参数填了但算不出来"的项。
 */
export function editableShapes(shapes) {
  return normalizeShapes(shapes).filter(
    (spec) => spec !== null && typeof spec === 'object' && SHAPE_NEEDS_EXTRA_DATA[spec.kind] === undefined,
  )
}

/** 形状下拉的选项（`{ value, label }`）。 */
export function shapeChoices(shapes) {
  return editableShapes(shapes).map((spec) => ({
    value: spec.kind,
    label: typeof spec.label === 'string' ? spec.label : String(spec.kind),
  }))
}

/** 按 kind 取形状；找不到返回 undefined（查询不是断言）。 */
export function findShapeSpec(shapes, kind) {
  return normalizeShapes(shapes).find((spec) => spec?.kind === kind)
}

/**
 * 参数行：**完全由 `SectionShapeSpec.params` 生成**。
 *
 * 返回 `[{ key, label, unit, required, description, value }]`；`value` 是草稿里
 * 同名字符串（没有就是空串）。顺序即 spec 里的键顺序（形状公式的书写顺序）。
 */
export function paramRows(shapeSpec, params = {}) {
  const meta = shapeSpec?.params
  if (meta === null || meta === undefined || typeof meta !== 'object') return []
  return Object.entries(meta).map(([key, spec]) => ({
    key,
    label: typeof spec?.label === 'string' ? spec.label : key,
    unit: typeof spec?.unit === 'string' ? spec.unit : 'm',
    required: spec?.required === true,
    description: typeof spec?.description === 'string' ? spec.description : '',
    value: typeof params[key] === 'string' ? params[key] : '',
  }))
}

/**
 * 切换形状时重建草稿参数：**保留用户已填的同名参数值**，其余用
 * `defaultValue` 预填（再没有就空串）。
 *
 * 保留同名（矩形 `b/h` → 箱形 `b/h`）是高频操作：不保留的话，切一次形状就要
 * 重填所有尺寸。空串/缺失才算"没填"——用户主动清空再切形状会重新拿到建议值，
 * 而不是把清空意图带到另一种形状上（同名键在两种形状里往往含义不同）。
 *
 * 不删旧形状独有的键——它们不参与新形状的 compute，服务端也会
 * 按新形状的参数表忽略/拒绝它们；由 `validateSectionDraft` 明确报出来。
 */
export function reshapeDraftParams(draft, shapeSpec) {
  const params = {}
  const keys = shapeSpec === undefined ? [] : Object.keys(shapeSpec.params ?? {})
  const meta = shapeSpec?.params ?? {}
  for (const key of keys) {
    const existing = draft.params?.[key]
    if (typeof existing === 'string' && existing.trim() !== '') {
      params[key] = existing
      continue
    }
    const defaultValue = typeof meta[key]?.defaultValue === 'number' ? meta[key].defaultValue : undefined
    params[key] = defaultValue === undefined ? '' : String(defaultValue)
  }
  // 框架截面的参数只有形状尺寸；thickness 属于面截面集合（ADR-0045），
  // 切形状时不需要、也不该把它带过来。
  return params
}

/* ─────────────────────────── 校验：材料 ─────────────────────────── */

/**
 * 校验材料草稿。
 *
 * @param {{name:string,kind:string,E:string,nu:string,density:string,alphaT:string}} draft
 * @param {{materials?: readonly object[], selfId?: number}} options
 * @returns {{errors: {field:string,message:string}[], values?: object}}
 *
 * `values` 只在**没有错误**时给出，形状与 `MaterialDef`（去掉 id）一致，
 * 可直接作为请求体的 `material`。
 */
export function validateMaterialDraft(draft, options = {}) {
  const errors = []
  const materials = Array.isArray(options.materials) ? options.materials : []
  const selfId = options.selfId

  const name = typeof draft.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    errors.push({ field: 'name', message: '材料名称不能为空。' })
  } else if (materials.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: `材料名称「${name}」已存在，请换一个名字。` })
  }

  const kind = draft.kind
  if (!MATERIAL_KIND_OPTIONS.some((item) => item.value === kind)) {
    errors.push({ field: 'kind', message: '材料种类必须是混凝土 / 钢 / 组合之一。' })
  }

  // E 输入是 GPa：空串 → NaN → "必填"；填 0/负数 → "必须为正"。
  const eGpa = parseNumberText(draft.E)
  if (typeof draft.E !== 'string' || draft.E.trim() === '') {
    errors.push({ field: 'E', message: '弹性模量 E 必填（GPa，必须为正）。' })
  } else if (!isPositiveFinite(eGpa)) {
    errors.push({ field: 'E', message: `弹性模量 E 必须为正（GPa），当前 ${draft.E.trim()}。` })
  }

  // ν 是唯一有**区间**的可选项：0 与 0.5 都是物理上不成立的端点值。
  const nu = optionalNu(draft.nu)
  if (nu.state === 'invalid') {
    errors.push({ field: 'nu', message: `泊松比 ν 必须在 (0, 0.5) 之间，当前 ${draft.nu.trim()}。` })
  }

  const density = optionalNumber(draft.density)
  if (density.state === 'invalid') {
    errors.push({ field: 'density', message: `密度 ρ 必须为正（kg/m³），当前 ${draft.density.trim()}。` })
  }

  const alphaT = optionalNumber(draft.alphaT)
  if (alphaT.state === 'invalid') {
    errors.push({ field: 'alphaT', message: `线膨胀系数 αT 必须为正（1/K），当前 ${draft.alphaT.trim()}。` })
  }

  // J2 本构参数（P5.2b）：都可留空（普通弹性材料不强制），但填了就必须合法。
  // 界面单位是 MPa，保存进文档时换算成 Pa。
  const fy = optionalNumber(draft.fy)
  if (fy.state === 'invalid') {
    errors.push({
      field: 'fy',
      message: `屈服强度 fy 必须为正（MPa），当前 ${draft.fy.trim()}；材料非线性（J2 实体）需要它。`,
    })
  }
  const hardening = optionalNonNegativeNumber(draft.hardening)
  if (hardening.state === 'invalid') {
    errors.push({
      field: 'hardening',
      message: `等向硬化模量 H 必须是有限的非负数（MPa，0 = 理想塑性），当前 ${draft.hardening.trim()}。`,
    })
  }

  if (errors.length > 0) return { errors }

  return {
    errors,
    values: {
      name,
      kind,
      E: eGpa * E_GPA_TO_PA,
      ...(nu.state === 'value' ? { nu: nu.value } : {}),
      ...(density.state === 'value' ? { density: density.value } : {}),
      ...(alphaT.state === 'value' ? { alphaT: alphaT.value } : {}),
      ...(fy.state === 'value' ? { fy: fy.value * STRESS_MPA_TO_PA } : {}),
      ...(hardening.state === 'value' ? { hardening: hardening.value * STRESS_MPA_TO_PA } : {}),
    },
  }
}

/**
 * 可选项：空 → 未给；合法正数 → 值；其余 → invalid。
 */
function optionalNumber(text) {
  if (typeof text !== 'string' || text.trim() === '') return { state: 'empty' }
  const value = parseNumberText(text)
  if (!Number.isFinite(value) || value <= 0) return { state: 'invalid' }
  return { state: 'value', value }
}

/**
 * 可选项：空 → 未给；合法**非负**数 → 值；其余 → invalid。
 *
 * 只给硬化模量 H 用：`0` 是合法且有意义的（理想塑性），不能套
 * {@link optionalNumber} 的正数约束。
 */
function optionalNonNegativeNumber(text) {
  if (typeof text !== 'string' || text.trim() === '') return { state: 'empty' }
  const value = parseNumberText(text)
  if (!Number.isFinite(value) || value < 0) return { state: 'invalid' }
  return { state: 'value', value }
}

/** 泊松比：空 → 未给；否则必须在开区间 `(0, 0.5)` 内。 */
function optionalNu(text) {
  if (typeof text !== 'string' || text.trim() === '') return { state: 'empty' }
  const value = parseNumberText(text)
  if (!Number.isFinite(value) || value <= 0 || value >= 0.5) return { state: 'invalid' }
  return { state: 'value', value }
}

/* ─────────────────────────── 校验：截面 ─────────────────────────── */

/**
 * 校验截面草稿并算一遍特性预览。
 *
 * @param {{name:string,shape:string,params:Record<string,string>}} draft
 * @param {{shapes?: readonly object[], sections?: readonly object[], selfId?: number}} options
 * @returns {{
 *   errors: {field:string,message:string}[],
 *   values?: object,
 *   preview: {ok:true, rows: object[]} | {ok:false, message: string},
 * }}
 *
 * **参数非法时禁用提交是刻意的**：写进一份算不出特性的截面，会让派生在下一根
 * 构件上失败，而那时界面上已经没有"刚才那次编辑"的因果线索。预览区显示
 * compute() 抛出的原始中文消息（形状公式已经指出是哪个参数、为什么）。
 */
export function validateSectionDraft(draft, options = {}) {
  const errors = []
  const shapes = options.shapes ?? []
  const sections = Array.isArray(options.sections) ? options.sections : []
  const selfId = options.selfId

  const name = typeof draft.name === 'string' ? draft.name.trim() : ''
  if (name === '') {
    errors.push({ field: 'name', message: '截面名称不能为空。' })
  } else if (sections.some((item) => item?.id !== selfId && item?.name?.trim() === name)) {
    errors.push({ field: 'name', message: `截面名称「${name}」已存在，请换一个名字。` })
  }

  // 面截面是另一套口径：只用厚度，形状固定写 rect、不要求 b/h，也不调
  // compute()（面不按形状算 A/Iu/Iv/J）。与框架截面分支完全分开，避免
  // "形状参数表有必填项"的规则漏进面截面。
  if (draftSectionKind(draft) === 'surface') {
    // 名称错误不阻断厚度校验：两格都错时用户应该一次看到两条，而不是补完
    // 名称才发现厚度没填。
    return validateSurfaceSectionDraft(draft, name, errors)
  }

  const spec = findShapeSpec(shapes, draft.shape)
  if (spec === undefined) {
    const needs = SHAPE_NEEDS_EXTRA_DATA[draft.shape]
    errors.push({
      field: 'shape',
      message:
        needs === undefined
          ? `截面形状「${String(draft.shape)}」没有可用的参数表，请从列表里选择。`
          : `截面形状「${spec?.label ?? draft.shape}」需要${needs}，不能在本对话框里编辑。`,
    })
    return { errors, preview: { ok: false, message: errors[0].message } }
  }
  if (SHAPE_NEEDS_EXTRA_DATA[spec.kind] !== undefined) {
    const message =
      `截面形状 ${spec.label ?? spec.kind} 需要${SHAPE_NEEDS_EXTRA_DATA[spec.kind]}，` +
      '不能在本对话框里编辑。'
    errors.push({ field: 'shape', message })
    return { errors, preview: { ok: false, message } }
  }

  const params = {}
  for (const [key, meta] of Object.entries(spec.params ?? {})) {
    const raw = typeof draft.params?.[key] === 'string' ? draft.params[key] : ''
    if (raw.trim() === '') {
      if (meta.required === true) {
        errors.push({
          field: `params.${key}`,
          message: `参数「${meta.label ?? key}」必填（${meta.unit ?? 'm'}）。`,
        })
      }
      continue
    }
    const value = parseNumberText(raw)
    if (!isPositiveFinite(value)) {
      errors.push({
        field: `params.${key}`,
        message: `参数「${meta.label ?? key}」必须为正（${meta.unit ?? 'm'}），当前 ${raw.trim()}。`,
      })
      continue
    }
    params[key] = value
  }


  // 未知参数（切换形状后旧形状遗留的键）不参与 compute，但静默忽略会让用户
  // 以为它还生效；明确报出来，指向具体键。
  // 框架截面只认形状参数表：`thickness` 属于面截面集合（ADR-0045），
  // 出现在这里说明用户把面截面数据填到了框架截面，报未知参数并指路。
  const known = new Set(Object.keys(spec.params ?? {}))
  for (const key of Object.keys(draft.params ?? {})) {
    if (known.has(key)) continue
    errors.push({
      field: `params.${key}`,
      message:
        key === SURFACE_THICKNESS_PARAM
          ? `框架截面不接受厚度（t）：面厚度请用「面截面」入口新建 / 编辑。`
          : `当前形状「${spec.label ?? spec.kind}」没有参数「${key}」。`,
    })
  }

  let preview
  if (errors.length > 0) {
    preview = { ok: false, message: errors[0].message }
  } else {
    try {
      const computed = spec.compute(params)
      preview = { ok: true, rows: previewRows(computed) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      // compute() 的报错已经是可操作中文（哪个参数、为什么），原样放进预览区；
      // 同时作为一条校验错误禁用提交——参数不成立时不该允许写入。
      errors.push({ field: 'params', message: `截面参数不成立：${message}` })
      preview = { ok: false, message }
    }
  }

  return {
    errors,
    ...(errors.length === 0 ? { values: { name, shape: spec.kind, params } } : {}),
    preview,
  }
}

/**
 * 面截面草稿的校验（与框架截面分支完全独立）。
 *
 * 只认一个参数：`params.thickness`（草稿里存**米**，界面输入 mm）。形状固定
 * 写 `rect`——契约要求 `SectionDef.shape` 必填，而面截面不看形状尺寸，所以
 * 这里不查形状注册表、不要求 b/h。除厚度之外的参数（从框架形态切过来时遗留
 * 的 b/h…）明确报错：它们不参与计算，静默丢弃会让人以为"这两项生效了"。
 */
function validateSurfaceSectionDraft(draft, name, errors) {
  const raw =
    typeof draft.params?.[SURFACE_THICKNESS_PARAM] === 'string'
      ? draft.params[SURFACE_THICKNESS_PARAM]
      : ''
  let thickness
  if (raw.trim() === '') {
    errors.push({
      field: `params.${SURFACE_THICKNESS_PARAM}`,
      message: '面截面厚度必填（mm，必须为正）。',
    })
  } else {
    thickness = parseNumberText(raw)
    if (!isPositiveFinite(thickness)) {
      errors.push({
        field: `params.${SURFACE_THICKNESS_PARAM}`,
        message: `面截面厚度必须为正（mm），当前 ${raw.trim()}。`,
      })
    }
  }
  for (const key of Object.keys(draft.params ?? {})) {
    if (key === SURFACE_THICKNESS_PARAM) continue
    errors.push({
      field: `params.${key}`,
      message: `面截面只用厚度（t），不编辑形状参数「${key}」。`,
    })
  }

  const preview =
    errors.length > 0
      ? { ok: false, message: errors[0].message }
      : { ok: true, rows: surfacePreviewRows(thickness) }

  return {
    errors,
    ...(errors.length === 0
      ? {
          // 用途由端点资源表达（frame-section / surface-section），请求体
          // 只留面截面真正拥有的字段：名称 + 厚度（米）。
          values: {
            name,
            params: { [SURFACE_THICKNESS_PARAM]: thickness },
          },
        }
      : {}),
    preview,
  }
}

/** 面截面的预览行：只显示厚度（单位 mm，界面口径）。 */
export function surfacePreviewRows(thickness) {
  if (!isPositiveFinite(thickness)) return []
  const mm = thickness * 1000
  return [{ key: SURFACE_THICKNESS_PARAM, label: '厚度 t', unit: 'mm', value: mm, text: formatNumber(mm) }]
}

/**
 * 切换到面截面形态时重建参数：只保留厚度（米），形状固定 rect。
 *
 * 厚度**保留**（框架截面的 `thickness` 是给引用它的面用的，切到面截面后
 * 同一份厚度正是要编辑的值）；b/h 等形状尺寸不参与面截面计算，丢弃。
 */
export function reshapeSurfaceDraftParams(draft) {
  const existing =
    typeof draft?.params?.[SURFACE_THICKNESS_PARAM] === 'string'
      ? draft.params[SURFACE_THICKNESS_PARAM]
      : ''
  return { [SURFACE_THICKNESS_PARAM]: existing }
}

/** 把 `ComputedSection` 折成预览行；只列算出来的字段（算不出的省略，不填 0）。 */
export function previewRows(computed) {
  const rows = []
  const definitions = [
    ['A', '面积 A', 'm²'],
    ['Iu', '惯性矩 Iu', 'm⁴'],
    ['Iv', '惯性矩 Iv', 'm⁴'],
    ['J', '扭转常数 J', 'm⁴'],
    ['Wu', '截面模量 Wu', 'm³'],
    ['Wv', '截面模量 Wv', 'm³'],
    ['WplU', '塑性模量 WplU', 'm³'],
    ['WplV', '塑性模量 WplV', 'm³'],
    ['Asu', '剪切面积 Asu', 'm²'],
    ['Asv', '剪切面积 Asv', 'm²'],
  ]
  for (const [key, label, unit] of definitions) {
    const value = computed?.[key]
    if (typeof value !== 'number' || !Number.isFinite(value)) continue
    rows.push({ key, label, unit, value, text: formatSectionValue(value) })
  }
  return rows
}

/* ─────────────────────────── 使用计数 / 库选择 ─────────────────────────── */

/** 从 `usage` 快照读某个定义被多少根构件引用；读不到按 0（新建的定义）。 */
export function usageCount(usage, kind, id) {
  // 截面按类别查各自的计数表（`frameSections` / `surfaceSections`）：
  // 两个集合独立计数，界面上两组的"被 N 根引用"不能混用（ADR-0045）。
  const table =
    usage?.[
      kind === 'material'
        ? 'materials'
        : kind === 'frame-section'
          ? 'frameSections'
          : kind === 'surface-section'
            ? 'surfaceSections'
            : kind === 'time-function'
              ? 'functions'
              : kind === 'mass-source'
                ? 'massSources'
                : 'sections'
    ]
  if (table === null || typeof table !== 'object') return 0
  const count = table[String(id)]
  return typeof count === 'number' && Number.isFinite(count) ? count : 0
}

/** 左列表里一行定义的名字与引用数：`C30（4）`。 */
export function definitionRowLabel(definition, usage, kind) {
  const name =
    typeof definition?.name === 'string' && definition.name.trim() !== ''
      ? definition.name
      : `#${String(definition?.id ?? '?')}`
  const count = usageCount(usage, kind, definition?.id)
  return `${name}（${count}）`
}

/**
 * 把库清单摊平成"可导入条目"列表（选择框用）。
 *
 * `kind` 过滤材料库 / 截面库；没有条目的库不出现（避免选了才发现是空库）。
 * 选择值用 `libraryId\u0000entryId`：库 id 与条目 id 各自可能含 `|`、`/` 等
 * 字符，用 NUL 分隔不会拼歧义；NUL 也不会出现在用户输入里。
 */
export function libraryChoices(libraries, kind) {
  const list = Array.isArray(libraries) ? libraries : []
  const choices = []
  for (const library of list) {
    if (library?.kind !== kind) continue
    const entries = Array.isArray(library.entries) ? library.entries : []
    for (const entry of entries) {
      if (typeof entry?.entryId !== 'string') continue
      choices.push({
        value: `${library.id}\u0000${entry.entryId}`,
        label: `${library.label ?? library.id} · ${entry.name ?? entry.entryId}`,
        libraryId: library.id,
        entryId: entry.entryId,
      })
    }
  }
  return choices
}

/** 解析 {@link libraryChoices} 的选择值；畸形值返回 undefined（不猜）。 */
export function parseLibraryChoice(value) {
  if (typeof value !== 'string') return undefined
  const [libraryId, entryId] = value.split('\u0000')
  if (typeof libraryId !== 'string' || libraryId === '') return undefined
  if (typeof entryId !== 'string' || entryId === '') return undefined
  return { libraryId, entryId }
}
