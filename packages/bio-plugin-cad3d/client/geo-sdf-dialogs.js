/**
 * SDF 对话框（P245）：基元参数 / 组合 / 变换 / 分辨率 / 选择对象。
 *
 * 复用 `geo-dialogs.js` 的 `openDialogShell` + `wireForm`：
 *  - 平台非模态窗口（打开后仍可转视角），同一 id 只开一个；
 *  - 非法输入**内联报错、零请求**；会话失败原文留在表单里，不关窗；
 *  - 单位统一米，旋转角在对话框里用度、提交前换成弧度（与内核契约一致）。
 *
 * 为什么这些对话框不直接调 `/api/sdf/mesh`：创建/组合/变换只改客户端 SDF 树，
 * 不触网；只有「预览网格」和「转为网格对象」才走会话的串行 + HTTP。这样
 * 搭树是即时的，用户把树改坏了也不会留下半次请求。
 */

import { openDialogShell, wireForm } from './geo-dialogs.js'
import {
  SDF_COMBINE_LABELS,
  SDF_PRIMITIVE_LABELS,
  SDF_TRANSFORM_LABELS,
  formatSdfNumber,
  sdfPrimitiveDefaults,
  sdfTransformDefaults,
} from './geo-sdf-model.js'

/** 对话框稳定 id（平台按 id 保证单实例）。 */
export const SDF_DIALOG_IDS = Object.freeze({
  sphere: 'bio-plugin-cad3d.sdf.sphere',
  box: 'bio-plugin-cad3d.sdf.box',
  cylinder: 'bio-plugin-cad3d.sdf.cylinder',
  cone: 'bio-plugin-cad3d.sdf.cone',
  torus: 'bio-plugin-cad3d.sdf.torus',
  plane: 'bio-plugin-cad3d.sdf.plane',
  union: 'bio-plugin-cad3d.sdf.union',
  smoothUnion: 'bio-plugin-cad3d.sdf.smooth-union',
  subtract: 'bio-plugin-cad3d.sdf.subtract',
  intersect: 'bio-plugin-cad3d.sdf.intersect',
  translate: 'bio-plugin-cad3d.sdf.translate',
  rotate: 'bio-plugin-cad3d.sdf.rotate',
  scale: 'bio-plugin-cad3d.sdf.scale',
  offset: 'bio-plugin-cad3d.sdf.offset',
  resolution: 'bio-plugin-cad3d.sdf.resolution',
  selectObject: 'bio-plugin-cad3d.sdf.select-object',
})

/** 米制字段的初始值是字符串（输入框 value 只能是字符串）。 */
function numberField(key, label, value, options = {}) {
  return {
    key,
    label,
    value: formatSdfNumber(value),
    ...(options.axis === undefined ? {} : { axis: options.axis }),
    ...(options.hint === undefined ? {} : { hint: options.hint }),
  }
}

function fieldOf(entry) {
  return {
    key: entry.key,
    label: entry.label,
    value: entry.value,
    param: entry.key,
    ...(entry.axis === undefined ? {} : { axis: entry.axis }),
    ...(entry.control === undefined ? {} : { control: entry.control }),
    ...(entry.options === undefined ? {} : { options: entry.options }),
  }
}

function wireFieldOf(entry) {
  if (entry.control === 'select') return { key: entry.key, label: entry.label, parse: (value) => value }
  return { key: entry.key, label: entry.label }
}

function withSdfNotice(hintText) {
  return `${hintText} SDF 输出是 Dual Contouring 近似网格，不是 B-rep。`
}

/** 对象下拉：值用 SDF 对象 id，显示名带一行摘要。 */
function objectOptions(state, selectedId) {
  const objects = Array.isArray(state.objects) ? state.objects : []
  return objects.map((object) => ({
    value: object.id,
    label: `${object.name} — ${object.summary ?? ''}`,
    ...(object.id === selectedId ? { selected: true } : {}),
  }))
}

/** 基元的字段表；box 拆成三个全尺寸输入。 */
function primitiveFields(kind) {
  const defaults = sdfPrimitiveDefaults(kind)
  switch (kind) {
    case 'sphere':
      return [numberField('r', '半径 r（m）', defaults.r)]
    case 'box':
      return [
        numberField('x', '全尺寸 X（m）', defaults.size[0]),
        numberField('y', '全尺寸 Y（m）', defaults.size[1]),
        numberField('z', '全尺寸 Z（m）', defaults.size[2]),
      ]
    case 'cylinder':
      return [
        numberField('r', '半径 r（m）', defaults.r),
        numberField('h', '高 h（m）', defaults.h),
      ]
    case 'cone':
      return [
        numberField('r1', '底半径 r1（m）', defaults.r1),
        numberField('r2', '顶半径 r2（m，可为 0）', defaults.r2),
        numberField('h', '高 h（m）', defaults.h),
      ]
    case 'torus':
      return [
        numberField('R', '大半径 R（m）', defaults.R),
        numberField('r', '管半径 r（m）', defaults.r),
      ]
    case 'plane':
      return [
        numberField('nx', '法向 X', defaults.normal[0], { axis: 'x' }),
        numberField('ny', '法向 Y', defaults.normal[1], { axis: 'y' }),
        numberField('nz', '法向 Z', defaults.normal[2], { axis: 'z' }),
        numberField('offset', '偏移 offset（m）', defaults.offset),
      ]
    default:
      return []
  }
}

/** 对话框字段值 → 会话参数。 */
function primitiveParams(kind, values) {
  switch (kind) {
    case 'sphere':
      return { r: values.r }
    case 'box':
      return { size: [values.x, values.y, values.z] }
    case 'cylinder':
      return { r: values.r, h: values.h }
    case 'cone':
      return { r1: values.r1, r2: values.r2, h: values.h }
    case 'torus':
      return { R: values.R, r: values.r }
    case 'plane':
      return { normal: [values.nx, values.ny, values.nz], offset: values.offset }
    default:
      return {}
  }
}

/**
 * 自动预览（P301）：建/改 SDF 树后立刻把网格画到视口。
 *
 * 不 await：对话框的成功提示不能被一次较慢的内核网格阻塞。失败时把内核
 * 原文（`sdf-mesh-empty` / 单独平面 422 等）用 warn 提示，状态栏/预览状态仍
 * 保留 `previewError`，用户知道“为什么没显示”。
 */
function autoPreview(api, session) {
  if (typeof session?.preview !== 'function') return
  void session
    .preview()
    .then((result) => {
      if (result?.ok === false) {
        api?.notify?.(`SDF 预览失败：${String(result.message ?? '未知原因')}`, 'warn')
      }
    })
    .catch((error) => {
      api?.notify?.(
        `SDF 预览失败：${error instanceof Error ? error.message : String(error)}`,
        'warn',
      )
    })
}

/**
 * 打开基元创建对话框。
 *
 * @param {object} api
 * @param {{kind:string, session:object}} options
 */
export function openSdfPrimitiveDialog(api, options = {}) {
  const kind = options.kind
  const session = options.session
  const label = SDF_PRIMITIVE_LABELS[kind]
  if (label === undefined) {
    const message = `未知的 SDF 基元类型：${String(kind)}。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = primitiveFields(kind)
  if (fields.length === 0) {
    const message = `SDF 基元 ${kind} 缺少参数定义。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: SDF_DIALOG_IDS[kind],
    title: `创建 SDF ${label}`,
    description: `参数单位米（m）。创建的是客户端 SDF 对象，不写入几何文档。`,
    dialogKind: `sdf-${kind}`,
    actionText: `创建 SDF ${label}`,
    hintText: withSdfNotice(
      kind === 'plane'
        ? '无限平面（半空间）不能单独出网格；之后与盒做「交集」，或直接修改求解范围再预览。'
        : `创建后可在「组合」组与其它 SDF 对象做并/差/交，再预览或转为网格对象。`,
    ),
    fields: fields.map(fieldOf),
    submitText: '创建',
    busyText: '创建中…',
    session,
    requireMethod: 'addPrimitive',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map(wireFieldOf),
    perform: (values) =>
      session.addPrimitive(kind, primitiveParams(kind, values)),
    onSuccess: (result) => {
      const name = typeof result?.object?.name === 'string' ? result.object.name : result?.id
      api.notify?.(`已创建 SDF 对象 ${name}（仅客户端会话，未写入文档）。`, 'info')
      // P301：建完就预览。原来要再点「预览网格」才在视口出现，用户会以为
      // “SDF 对象没有显示”；失败把内核原文提示出来（例如单独平面不能出网格），
      // 不伪造几何。
      autoPreview(api, session)
    },
    actionText: `创建 SDF ${label}`,
    submitText: '创建',
    busyText: '创建中…',
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/**
 * 打开组合对话框：A / B 两个 SDF 对象 + 平滑并集的 k。
 *
 * 源对象保留，结果是新的 SDF 对象；用户可以先组合再分别调整源对象，
 * 避免"组合以后源对象被吃掉"。
 */
export function openSdfCombineDialog(api, options = {}) {
  const op = options.op
  const session = options.session
  const label = SDF_COMBINE_LABELS[op]
  if (label === undefined) {
    const message = `未知的 SDF 组合类型：${String(op)}。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const state = typeof session?.getState === 'function' ? session.getState() : null
  const objects = Array.isArray(state?.objects) ? state.objects : []
  if (objects.length < 2) {
    const message = '至少需要 2 个 SDF 对象才能组合（先在「创建」组建基元）。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const optionsList = objectOptions(state, state.selectedId)
  const firstId =
    typeof state.selectedId === 'string' &&
    objects.some((object) => object.id === state.selectedId)
      ? state.selectedId
      : objects[0].id
  const second = objects.find((object) => object.id !== firstId) ?? objects[0]
  const fields = [
    {
      key: 'a',
      label: '对象 A',
      control: 'select',
      options: optionsList.map((entry) => ({ ...entry, selected: entry.value === firstId })),
      value: firstId,
    },
    {
      key: 'b',
      label: '对象 B',
      control: 'select',
      options: optionsList.map((entry) => ({ ...entry, selected: entry.value === second.id })),
      value: second.id,
    },
    ...(op === 'smoothUnion' ? [numberField('k', '过渡带宽 k（m）', 0.2)] : []),
  ]

  const shell = openDialogShell(api, {
    id: SDF_DIALOG_IDS[op],
    title: `SDF ${label}`,
    description: '用两个已有 SDF 对象生成新对象；A 与 B 的原树都会保留。',
    dialogKind: `sdf-${op === 'smoothUnion' ? 'smooth-union' : op}`,
    actionText: `创建 SDF ${label}`,
    hintText: withSdfNotice(
      op === 'subtract'
        ? '差集 = max(A, -B)：A 保留、B 挖掉。'
        : op === 'intersect'
          ? '交集 = max(A, B)；与无限平面求交可把半空间截成有限网格。'
          : op === 'smoothUnion'
            ? '平滑并集用多项式 smin，k 越大过渡带越宽。'
            : '并集 = min(A, B)。',
    ),
    fields: fields.map(fieldOf),
    submitText: '创建',
    busyText: '创建中…',
    session,
    requireMethod: 'addCombine',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  const fieldIndex = new Map(fields.map((field, index) => [field.key, index]))
  wireForm(api, shell, {
    fields: fields.map(wireFieldOf),
    validate: (values) => {
      if (values.a === values.b) {
        return { message: '对象 A 与 B 不能是同一个 SDF 对象。', index: fieldIndex.get('b') }
      }
      if (op === 'smoothUnion') {
        if (!Number.isFinite(values.k) || values.k <= 0) {
          return { message: '过渡带宽 k 必须是大于 0 的有限数字（米）。', index: fieldIndex.get('k') }
        }
      }
      return null
    },
    perform: (values) =>
      session.addCombine(op, values.a, values.b, op === 'smoothUnion' ? { k: values.k } : {}),
    onSuccess: (result) => {
      const name = typeof result?.object?.name === 'string' ? result.object.name : result?.id
      api.notify?.(`已创建 SDF ${label} ${name}（源对象保留）。`, 'info')
      autoPreview(api, session)
    },
    actionText: `创建 SDF ${label}`,
    submitText: '创建',
    busyText: '创建中…',
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/** 变换字段表：旋转用度，提交前换弧度。 */
function transformFields(op, defaults) {
  switch (op) {
    case 'translate':
      return [
        numberField('dx', 'ΔX（m）', defaults.by[0], { axis: 'x' }),
        numberField('dy', 'ΔY（m）', defaults.by[1], { axis: 'y' }),
        numberField('dz', 'ΔZ（m）', defaults.by[2], { axis: 'z' }),
      ]
    case 'rotate':
      return [
        numberField('rx', '绕 X（度）', (defaults.euler[0] * 180) / Math.PI, { axis: 'x' }),
        numberField('ry', '绕 Y（度）', (defaults.euler[1] * 180) / Math.PI, { axis: 'y' }),
        numberField('rz', '绕 Z（度）', (defaults.euler[2] * 180) / Math.PI, { axis: 'z' }),
      ]
    case 'scale':
      return [
        numberField('sx', 'X 系数', defaults.by[0], { axis: 'x' }),
        numberField('sy', 'Y 系数', defaults.by[1], { axis: 'y' }),
        numberField('sz', 'Z 系数', defaults.by[2], { axis: 'z' }),
      ]
    case 'offset':
      return [numberField('amount', '偏移量（m，正数外扩）', defaults.amount)]
    default:
      return []
  }
}

/** 变换字段值 → 会话参数。 */
function transformParams(op, values) {
  switch (op) {
    case 'translate':
      return { by: [values.dx, values.dy, values.dz] }
    case 'rotate': {
      const toRadians = (degrees) => (degrees * Math.PI) / 180
      return { euler: [toRadians(values.rx), toRadians(values.ry), toRadians(values.rz)] }
    }
    case 'scale':
      return { by: [values.sx, values.sy, values.sz] }
    case 'offset':
      return { amount: values.amount }
    default:
      return {}
  }
}

/** 打开一元变换对话框（目标对象可切换，默认当前选中）。 */
export function openSdfTransformDialog(api, options = {}) {
  const op = options.op
  const session = options.session
  const label = SDF_TRANSFORM_LABELS[op]
  if (label === undefined) {
    const message = `未知的 SDF 变换类型：${String(op)}。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const state = typeof session?.getState === 'function' ? session.getState() : null
  const objects = Array.isArray(state?.objects) ? state.objects : []
  if (objects.length === 0) {
    const message = '至少需要 1 个 SDF 对象才能变换。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const targetId =
    typeof state.selectedId === 'string' &&
    objects.some((object) => object.id === state.selectedId)
      ? state.selectedId
      : objects[0].id
  const numericFields = transformFields(op, sdfTransformDefaults(op))
  const fields = [
    {
      key: 'target',
      label: '目标 SDF 对象',
      control: 'select',
      options: objectOptions(state, targetId),
      value: targetId,
    },
    ...numericFields,
  ]
  const shell = openDialogShell(api, {
    id: SDF_DIALOG_IDS[op],
    title: `SDF ${label}`,
    description: '对选中 SDF 对象的根节点包一层变换；对象 id 与名称不变。',
    dialogKind: `sdf-${op}`,
    actionText: `应用 SDF ${label}`,
    hintText: withSdfNotice(
      op === 'scale'
        ? '非均匀缩放的 SDF 是近似距离（符号/体积正确）；依赖精确距离的偏移请用均匀缩放。'
        : op === 'rotate'
          ? '旋转按 Rz·Ry·Rx 组合；角度单位为度。'
          : '变换只改客户端 SDF 树，不会写文档；转网格后才进入文档。',
    ),
    fields: fields.map(fieldOf),
    submitText: '应用',
    busyText: '应用中…',
    session,
    requireMethod: 'applyTransform',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map(wireFieldOf),
    perform: (values) =>
      session.applyTransform(op, values.target, transformParams(op, values)),
    onSuccess: (result) => {
      const name = typeof result?.object?.name === 'string' ? result.object.name : result?.id
      api.notify?.(`已对 ${name} 应用 SDF ${label}。`, 'info')
      autoPreview(api, session)
    },
    actionText: `应用 SDF ${label}`,
    submitText: '应用',
    busyText: '应用中…',
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/** 打开分辨率/求解范围对话框。 */
export function openSdfResolutionDialog(api, options = {}) {
  const session = options.session
  const state = typeof session?.getState === 'function' ? session.getState() : null
  if (state === null) {
    const message = 'SDF 会话尚未就绪，无法设置分辨率。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const bounds = state.bounds ?? { min: [-5, -5, -5], max: [5, 5, 5] }
  const fields = [
    numberField('resolution', '分辨率（64–256，最长轴 cell 数）', state.resolution ?? 96),
    numberField('minX', '求解范围 min X（m）', bounds.min?.[0] ?? -5, { axis: 'x' }),
    numberField('minY', '求解范围 min Y（m）', bounds.min?.[1] ?? -5, { axis: 'y' }),
    numberField('minZ', '求解范围 min Z（m）', bounds.min?.[2] ?? -5, { axis: 'z' }),
    numberField('maxX', '求解范围 max X（m）', bounds.max?.[0] ?? 5, { axis: 'x' }),
    numberField('maxY', '求解范围 max Y（m）', bounds.max?.[1] ?? 5, { axis: 'y' }),
    numberField('maxZ', '求解范围 max Z（m）', bounds.max?.[2] ?? 5, { axis: 'z' }),
  ]
  const shell = openDialogShell(api, {
    id: SDF_DIALOG_IDS.resolution,
    title: 'SDF 分辨率与求解范围',
    description: '分辨率决定预览精度与耗时；求解范围只用于无界树（单独平面等）。',
    dialogKind: 'sdf-resolution',
    actionText: '设置 SDF 分辨率',
    hintText: withSdfNotice(
      '有限树会自动推导内容包围盒，求解范围不生效；无限平面/含平面的并集才使用这里的范围。' +
        '交互预览建议 64–96，转网格可调到 128–192（越高越慢）。',
    ),
    fields: fields.map(fieldOf),
    submitText: '应用',
    busyText: '应用中…',
    size: 'standard',
    session,
    requireMethod: 'setResolution',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map(wireFieldOf),
    validate: (values) => {
      const resolution = values.resolution
      if (!Number.isInteger(resolution) || resolution < 64 || resolution > 256) {
        return { message: '分辨率必须是 64–256 的整数。', index: 0 }
      }
      const min = [values.minX, values.minY, values.minZ]
      const max = [values.maxX, values.maxY, values.maxZ]
      for (let axis = 0; axis < 3; axis += 1) {
        if (!(max[axis] > min[axis])) {
          return {
            message: `求解范围第 ${axis + 1} 轴要求 max > min。`,
            index: 4 + axis,
          }
        }
      }
      return null
    },
    perform: (values) => {
      const resolution = session.setResolution(values.resolution)
      if (resolution.ok !== true) return resolution
      const bounds = session.setBounds({
        min: [values.minX, values.minY, values.minZ],
        max: [values.maxX, values.maxY, values.maxZ],
      })
      if (bounds.ok !== true) return bounds
      return { ok: true, resolution: values.resolution, bounds: bounds.bounds }
    },
    onSuccess: () => {
      api.notify?.('SDF 分辨率/求解范围已更新（只影响预览与转网格，不写文档）。', 'info')
    },
    actionText: '设置 SDF 分辨率',
    submitText: '应用',
    busyText: '应用中…',
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/** 打开「选择 SDF 对象」对话框；预览/转网格/删除都作用于这个选择。 */
export function openSdfSelectDialog(api, options = {}) {
  const session = options.session
  const state = typeof session?.getState === 'function' ? session.getState() : null
  const objects = Array.isArray(state?.objects) ? state.objects : []
  if (objects.length === 0) {
    const message = '当前没有 SDF 对象；先在「创建」组建基元。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = [
    {
      key: 'target',
      label: 'SDF 对象',
      control: 'select',
      options: objectOptions(state, state.selectedId),
      value: state.selectedId ?? objects[0].id,
    },
  ]
  const shell = openDialogShell(api, {
    id: SDF_DIALOG_IDS.selectObject,
    title: '选择 SDF 对象',
    description: 'SDF 对象树只存在当前页面会话；预览与转网格作用于选中的对象。',
    dialogKind: 'sdf-select-object',
    actionText: '选择 SDF 对象',
    hintText: withSdfNotice('切换对象会清掉旧预览，避免画面和当前树不一致。'),
    fields: fields.map(fieldOf),
    submitText: '选择',
    busyText: '应用中…',
    session,
    requireMethod: 'select',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map(wireFieldOf),
    perform: (values) => session.select(values.target),
    onSuccess: (result) => {
      api.notify?.(`当前 SDF 对象：${String(result?.selectedId ?? '')}。`, 'info')
    },
    actionText: '选择 SDF 对象',
    submitText: '选择',
    busyText: '应用中…',
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}
