/**
 * 客户端工具表：改**用户正在看的那张图**。
 *
 * 与服务端的 `src/tools.ts` 分工不同：
 *
 * | | 服务端工具 | 客户端工具（这里） |
 * |---|---|---|
 * | 图纸 | 无头容器，工具自己建 | 用户眼前这一张 |
 * | 句柄 | `drawingId` | **选择集** + 图元 id |
 * | 撤销 | 容器版本号 | `CommandStack`，一次调用一个撤销步 |
 * | 几何 | draft-geom（Rust） | `editor` 的纯 JS 几何 |
 *
 * 三条硬约定：
 *
 * 1. **改图前先看状态。** 模型看不见画布，"选中"对它没有意义，
 *    所以 `cad.get_state` 是入口工具；而每个改动都会更新选中集——
 *    用户能看见模型动到哪，后续省略 ids 的调用也才有一致含义。
 * 2. **一次调用 = 一个撤销步。** 全部走 `editor.*`，撤销由 `CommandStack` 保证；
 *    因此客户端工具不做 `dryRun`，安全网是 `cad.undo`。
 * 3. **只碰 `editor` 与 `api.refresh()`。** 不碰绘制、不碰 DOM，所以可以在 Node
 *    里用一个假 api 完整测（见 `test/tool-bridge.test.js`）。
 *
 * 影响面（`impact`）在这里全是 `read` 或 `reversible`：改的都是内存，
 * 撤销或重新读入就能恢复，因此**不该打扰用户**。会写盘的操作在服务端那半边
 * （`save_dxf`），那里才需要确认。
 *
 * 契约本身来自 `bio-core` 的 `defineTool`——与服务端同一份，不是平行实现。
 */

import { defineTool } from '@building-in-one/bio-core'

import { filterBlockRows } from './block-manager.js'

import {
  ANNOTATION_LAYER,
  buildAngularDimension,
  buildDiameterDimension,
  buildLeader,
  buildLinearDimension,
  buildRadiusDimension,
  buildText,
} from './annotate.js'
import { entityBounds } from './geometry.js'
import { intersectionsAmong } from './intersect.js'

/** 单次结果里最多列出的 id 数（保护上下文，不是性能）。 */
const ID_CAP = 100

/** 目标图元：省略 = 当前选中。 */
const IDS = {
  type: 'array',
  items: { type: 'number', integer: true },
  description: '目标图元 id；省略表示"当前选中的图元"。给了 ids 会把它们设为选中',
}

/** 图元种类。 */
const KINDS = ['line', 'circle', 'arc', 'polyline', 'point', 'text', 'other']

/**
 * 图纸单位（DXF `$INSUNITS`）的已定义代码 0..20。
 *
 * 0 = 无单位、4 = 毫米、5 = 厘米、6 = 米……这是**解释语义**：改单位不缩放
 * 已有几何；要真正换单位请重画/显式缩放。
 */
const INSUNITS_LABELS = [
  '无单位',
  '英寸',
  '英尺',
  '英里',
  '毫米',
  '厘米',
  '米',
  '千米',
  '微英寸',
  '密耳',
  '码',
  '埃',
  '纳米',
  '微米',
  '分米',
  '十米',
  '百米',
  '十亿米',
  '天文单位',
  '光年',
  '秒差距',
]
const INSUNITS_VALUES = INSUNITS_LABELS.map((_label, code) => code)
const INSUNITS_ALLOWED_TEXT = INSUNITS_LABELS.map((label, code) => `${code}（${label}）`).join('、')
const insunitsLabel = (units) =>
  Number.isInteger(units) && INSUNITS_LABELS[units] !== undefined
    ? INSUNITS_LABELS[units]
    : String(units)

/** 改动类工具共有的输出字段。 */
function changeSchema(extra = {}) {
  return {
    type: 'object',
    properties: {
      changed: { type: 'boolean', required: true, description: '图纸是否真的被改动' },
      touched: { type: 'number', integer: true, required: true, description: '被处理的图元数' },
      created: { type: 'number', integer: true, required: true, description: '新建的图元数' },
      removed: { type: 'number', integer: true, required: true, description: '删除的图元数' },
      selected: {
        type: 'number',
        integer: true,
        required: true,
        description: '操作之后选中的图元数',
      },
      version: {
        type: 'number',
        integer: true,
        required: true,
        description: '图纸版本号：与本轮开始时不符，说明用户中途改过图',
      },
      newIds: {
        type: 'array',
        items: { type: 'number' },
        description: `新建图元的 id（最多列 ${ID_CAP} 个）`,
      },
      ...extra,
    },
  }
}

/** 一次改动 → 规范值。 */
function report(editor, { touched = 0, created = 0, removed = 0, newIds = [], changed }) {
  const didChange = changed ?? touched + created + removed > 0
  return {
    changed: didChange,
    touched,
    created,
    removed,
    selected: editor.selection.size,
    version: editor.version,
    ...(newIds.length === 0 ? {} : { newIds: newIds.slice(0, ID_CAP) }),
  }
}

/** 规范值 → 一句人话。 */
const renderChange = (verb) => (_args, value) => {
  if (!value.changed) return [{ type: 'text', text: `没有可${verb}的图元` }]
  const parts = [`${verb} ${value.touched} 个图元`]
  if (value.created > 0) parts.push(`新增 ${value.created} 个`)
  if (value.removed > 0) parts.push(`删除 ${value.removed} 个`)
  return [{ type: 'text', text: parts.join('，') }]
}

/** 取编辑模型；没有视口时给出可读原因。 */
function requireEditor(api) {
  const editor = api.editor
  if (editor === undefined || editor === null) {
    throw new Error('当前没有打开的图纸视口，无法操作图元')
  }
  return editor
}

/**
 * 按 id 取图元；有不存在的就抛错并给出 id 范围。
 *
 * **不改选择集**——`cad.select` 的 additive 语义要求先解析再合并，
 * 这里要是顺手改了选择，追加就会变成替换。
 */
function knownEntities(editor, ids) {
  const byId = new Map(editor.entities.map((entity) => [entity.id, entity]))
  const missing = ids.filter((id) => !byId.has(id))
  if (missing.length > 0) {
    const known = editor.entities.map((entity) => entity.id)
    const range =
      known.length === 0
        ? '当前图纸没有图元'
        : `现有 id 范围 ${Math.min(...known)}–${Math.max(...known)}（共 ${known.length} 个）`
    throw new Error(`图元不存在：${missing.join('、')}。${range}`)
  }
  return ids.map((id) => byId.get(id))
}

/**
 * 解析改图的目标图元。
 *
 * 省略 ids 时用当前选中；给了 ids 就**顺便把它们设为选中**——
 * 一步之内让画面与语义对齐，也避免"模型以为自己在改 A，用户看到的是 B"。
 */
function targets(api, ids) {
  const editor = requireEditor(api)
  if (ids === undefined || ids.length === 0) {
    const selected = editor.selectedEntities()
    if (selected.length === 0) {
      throw new Error(
        '没有给 ids，当前也没有选中任何图元。先用 cad.select 选中要处理的对象，或在 ids 里点名。',
      )
    }
    return selected
  }
  const picked = knownEntities(editor, ids)
  editor.setSelection(ids)
  return picked
}

/** 按图层 / 种类 / 包围盒筛图元（全部为 AND 语义）。 */
function filterEntities(entities, { layers, kinds, bbox }) {
  return entities.filter((entity) => {
    if (layers !== undefined && !layers.includes(entity.layer)) return false
    if (kinds !== undefined && !kinds.includes(entity.kind)) return false
    if (bbox !== undefined) {
      const bounds = entityBounds(entity)
      if (bounds === null) return false
      const hit =
        bounds.minX <= bbox.maxX &&
        bounds.maxX >= bbox.minX &&
        bounds.minY <= bbox.maxY &&
        bounds.maxY >= bbox.minY
      if (!hit) return false
    }
    return true
  })
}

/**
 * 动作类输出（图层/布局/参照/剪贴板…）：一句人话 + 是否成功。
 *
 * 与 `changeSchema()` 的区别：这些操作不一定改图元（例如切空间、卸载参照），
 * 用 `touched/created` 描述会逼着实现编数字。
 */
function actionSchema(extra = {}) {
  return {
    type: 'object',
    properties: {
      ok: { type: 'boolean', required: true, description: '操作是否成功' },
      message: { type: 'string', required: true, description: '一句可读的结果/原因' },
      ...extra,
    },
  }
}

/** 动作结果 → 一句人话。 */
const renderAction = (_args, value) => [{ type: 'text', text: String(value.message ?? '') }]

/** 视口 api 的 `{ok,message}` 结果 → 抛错（工具失败让调用方看到可操作原因）。 */
function requireOk(result) {
  if (result === null || result === undefined) {
    throw new Error('图纸视口尚未就绪：请先打开一张图纸')
  }
  if (result.ok !== true) throw new Error(result.message ?? '操作失败')
  return result
}

/** 视口 api 的 `{ok,message}` 结果 → 动作输出（成功路径）。 */
function actionValue(result, fallback = '已完成') {
  const checked = requireOk(result)
  return { ok: true, message: checked.message ?? fallback }
}

/** 图元 → 几何内核输入。 */
const geometryOf = (entity) => ({
  id: entity.id,
  kind: entity.kind,
  layer: entity.layer,
  points: entity.points,
})

/** 目标图元：显式 ids 优先，否则当前选中；两者都空时给可操作错误。 */
function scopedEntities(editor, ids) {
  return targets({ editor }, ids)
}

/**
 * 组装客户端工具表。
 *
 * @param api 视口 api（`window.__draftViewportApi`）：只需要 `editor`、`refresh()`、
 *   `fit()`、`state()` 四样，所以测试可以给一个假对象。
 */
export function cadClientTools(api) {
  return [
    /* ────────────────────────── 看 ────────────────────────── */
    defineTool({
      name: 'cad.get_state',
      impact: 'read',
      description:
        '看用户眼前这张图：当前工具、选中的图元 id、图元总数、图层隐藏、对象级隐藏数、' +
        '正交/捕捉/网格开关。**改图前先调它**——之后省略 ids 的工具都作用在"选中"上。只读，不改图。',
      execution: 'client',
      parameters: {
        selectionLimit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: 500,
          description: '最多列出几个选中 id，缺省 50',
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            tool: { type: 'string', required: true, description: '当前激活的工具 id' },
            entities: { type: 'number', integer: true, required: true },
            selected: { type: 'number', integer: true, required: true },
            selection: {
              type: 'array',
              required: true,
              items: { type: 'number', integer: true },
            },
            hiddenObjectCount: {
              type: 'number',
              integer: true,
              required: true,
              description: '被对象级隐藏的图元数（视图状态；图层级隐藏单独在 layers[].hidden）',
            },
            layers: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', required: true },
                  count: { type: 'number', integer: true, required: true },
                  hidden: { type: 'boolean', required: true },
                },
              },
            },
            ortho: { type: 'boolean', required: true },
            snap: { type: 'boolean', required: true },
            grid: { type: 'boolean', required: true },
            units: {
              type: 'number',
              integer: true,
              required: true,
              description: '图纸单位（DXF INSUNITS 代码，0 = 无单位、4 = 毫米、6 = 米）',
            },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              `${value.entities} 个图元（对象级隐藏 ${value.hiddenObjectCount}），` +
              `选中 ${value.selected} 个，当前工具 ${value.tool}，版本 v${value.version}`,
          },
        ],
      },
      execute(args) {
        const editor = requireEditor(api)
        const state = api.state()
        const limit = args.selectionLimit ?? 50
        const selection = [...editor.selection].sort((a, b) => a - b).slice(0, limit)

        const counts = new Map()
        for (const entity of editor.entities) {
          counts.set(entity.layer, (counts.get(entity.layer) ?? 0) + 1)
        }
        const layers = (editor.layers ?? []).map((name) => ({
          name,
          count: counts.get(name) ?? 0,
          hidden: editor.hiddenLayers.has(name),
        }))

        return {
          tool: state.tool,
          entities: editor.entities.length,
          selected: editor.selection.size,
          selection,
          hiddenObjectCount: editor.hiddenObjectCount(),
          layers,
          ortho: state.orthoEnabled,
          snap: state.snapEnabled,
          grid: state.gridEnabled,
          // 图纸单位：编辑器里的文档字段；旧视口没有该字段时按 0（无单位）报告。
          units: Number.isInteger(editor.insunits) ? editor.insunits : 0,
          version: editor.version,
        }
      },
    }),

    defineTool({
      name: 'cad.query_entities',
      impact: 'read',
      description:
        '按图层 / 种类 / 包围盒筛图元，分页返回 id、坐标与 hidden（对象级隐藏）。' +
        '图层级隐藏的图元不出现在结果里；对象级隐藏的图元会出现并标 hidden=true，' +
        '便于识别后用 cad.show_all 恢复。total 与 returned 不等说明还有下一页（用 offset）。' +
        '**先用它拿到 id，再交给改动类工具**，比"全选再改"安全得多。只读。',
      execution: 'client',
      parameters: {
        layers: { type: 'array', items: { type: 'string' }, description: '限定图层（精确匹配）' },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: '限定图元种类' },
        bbox: {
          type: 'object',
          additionalProperties: false,
          description: '限定矩形：图元自身的包围盒与之相交即算命中（粗筛）',
          properties: {
            minX: { type: 'number', required: true },
            minY: { type: 'number', required: true },
            maxX: { type: 'number', required: true },
            maxY: { type: 'number', required: true },
          },
        },
        limit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: 200,
          description: '本页最多返回几个，缺省 50',
        },
        offset: { type: 'number', integer: true, minimum: 0, description: '跳过前几个，缺省 0' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            total: { type: 'number', integer: true, required: true },
            returned: { type: 'number', integer: true, required: true },
            offset: { type: 'number', integer: true, required: true },
            version: { type: 'number', integer: true, required: true },
            entities: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'number', integer: true, required: true },
                  kind: { type: 'string', required: true },
                  layer: { type: 'string', required: true },
                  points: { type: 'array', required: true, items: { type: 'number' } },
                  hidden: {
                    type: 'boolean',
                    required: true,
                    description: '对象级隐藏（视图状态；图层级隐藏的图元不会返回）',
                  },
                },
              },
            },
          },
        },
        render: (_args, value) =>
          value.total === 0
            ? [{ type: 'text', text: '没有符合条件的图元' }]
            : [
                {
                  type: 'text',
                  text: `命中 ${value.total} 个，本页 ${value.returned} 个（offset ${value.offset}）`,
                },
              ],
      },
      execute(args) {
        const editor = requireEditor(api)
        // 只按图层排除：对象级隐藏仍要能被读侧看到（hidden=true），否则模型
        // 无法知道哪些 id 被隐藏，`cad.show_all` 也失去可解释的前因。
        const matched = filterEntities(
          editor.entities.filter((entity) => !editor.hiddenLayers.has(entity.layer)),
          {
            layers: args.layers,
            kinds: args.kinds,
            bbox: args.bbox,
          },
        )
        const limit = Math.min(args.limit ?? 50, 200)
        const offset = args.offset ?? 0
        const page = matched.slice(offset, offset + limit)
        return {
          total: matched.length,
          returned: page.length,
          offset,
          version: editor.version,
          entities: page.map((entity) => ({
            id: entity.id,
            kind: entity.kind,
            layer: entity.layer,
            points: entity.points,
            hidden: editor.hiddenEntities.has(entity.id),
          })),
        }
      },
    }),

    /* ────────────────────────── 选 ────────────────────────── */
    defineTool({
      name: 'cad.select',
      impact: 'reversible',
      description:
        '选中图元：按 ids 选，或按图层 / 种类筛，或 all 全选；additive 表示追加。' +
        'clear 清空选择。**必须至少给一个条件**（ids / layers / kinds / all / clear），' +
        '不会默默全选。',
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: '要选中的图元 id',
        },
        layers: { type: 'array', items: { type: 'string' }, description: '按图层选' },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: '按种类选' },
        all: { type: 'boolean', description: '选中当前可见的全部图元' },
        clear: { type: 'boolean', description: '清空选择（优先于其他条件）' },
        additive: { type: 'boolean', description: '追加到现有选择，而不是替换' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            selected: { type: 'number', integer: true, required: true },
            ids: { type: 'array', required: true, items: { type: 'number', integer: true } },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) => [{ type: 'text', text: `已选中 ${value.selected} 个图元` }],
      },
      execute(args) {
        const editor = requireEditor(api)
        const additive = args.additive === true

        if (args.clear === true) {
          editor.clearSelection()
          api.refresh()
          return { selected: 0, ids: [], version: editor.version }
        }

        const hasFilter = args.layers !== undefined || args.kinds !== undefined || args.all === true
        if (args.ids === undefined && !hasFilter) {
          throw new Error(
            'cad.select 需要至少一个条件：ids / layers / kinds / all（或 clear 清空）。' +
              '不给定条件时不会默认全选——那通常是误操作。',
          )
        }

        let ids
        if (args.ids !== undefined && args.ids.length > 0) {
          // 先解析再合并：additive 时不能顺手把选择集替换掉
          ids = knownEntities(editor, args.ids).map((entity) => entity.id)
        } else {
          ids = filterEntities(editor.visibleEntities(), {
            layers: args.layers,
            kinds: args.kinds,
          }).map((entity) => entity.id)
        }

        if (additive) editor.addSelection(ids)
        else editor.setSelection(ids)
        api.refresh()
        return {
          selected: editor.selection.size,
          ids: [...editor.selection].sort((a, b) => a - b).slice(0, ID_CAP),
          version: editor.version,
        }
      },
    }),

    /* ────────────────────────── 改 ────────────────────────── */
    defineTool({
      name: 'cad.move',
      impact: 'reversible',
      description: '平移图元（相对位移，不新建对象）。省略 ids 时移动当前选中的图元。',
      execution: 'client',
      parameters: {
        ids: IDS,
        dx: { type: 'number', required: true, description: 'X 方向位移（与图纸单位一致）' },
        dy: { type: 'number', required: true, description: 'Y 方向位移' },
      },
      output: { schema: changeSchema(), render: renderChange('平移') },
      execute(args) {
        const editor = requireEditor(api)
        targets(api, args.ids)
        const moved = editor.moveSelected(args.dx, args.dy)
        api.refresh()
        return report(editor, { touched: moved })
      },
    }),

    defineTool({
      name: 'cad.copy',
      impact: 'reversible',
      description:
        '按位移复制图元（原对象保留）。副本会成为新的选中集，副本 id 在 newIds 里返回。',
      execution: 'client',
      parameters: {
        ids: IDS,
        dx: { type: 'number', required: true, description: 'X 方向位移' },
        dy: { type: 'number', required: true, description: 'Y 方向位移' },
      },
      output: { schema: changeSchema(), render: renderChange('复制') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const ids = editor.copySelected(args.dx, args.dy)
        api.refresh()
        return report(editor, { touched: picked.length, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.rotate',
      impact: 'reversible',
      description:
        '绕基点旋转图元（原地旋转，不新建对象）。角度用**度**、逆时针为正；要顺时针给负数。',
      execution: 'client',
      parameters: {
        ids: IDS,
        angle: { type: 'number', required: true, description: '旋转角度（度），逆时针为正' },
        cx: { type: 'number', required: true, description: '基点的 X 坐标' },
        cy: { type: 'number', required: true, description: '基点的 Y 坐标' },
      },
      output: { schema: changeSchema(), render: renderChange('旋转') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const rotated = editor.rotateSelected(args.cx, args.cy, (args.angle * Math.PI) / 180)
        api.refresh()
        return report(editor, { touched: rotated === 0 ? 0 : picked.length })
      },
    }),

    defineTool({
      name: 'cad.scale',
      impact: 'reversible',
      description: '以基点为心缩放图元（原地缩放）。factor 必须为正：2 放大一倍，0.5 缩小一半。',
      execution: 'client',
      parameters: {
        ids: IDS,
        factor: {
          type: 'number',
          minimum: 0.0001,
          required: true,
          description: '缩放倍数，必须为正',
        },
        cx: { type: 'number', required: true, description: '基点的 X 坐标' },
        cy: { type: 'number', required: true, description: '基点的 Y 坐标' },
      },
      output: { schema: changeSchema(), render: renderChange('缩放') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const scaled = editor.scaleSelected(args.cx, args.cy, args.factor)
        api.refresh()
        return report(editor, { touched: scaled === 0 ? 0 : picked.length })
      },
    }),

    defineTool({
      name: 'cad.mirror',
      impact: 'reversible',
      description:
        '以两点连线为轴生成**镜像副本**，原对象保留。' +
        '要"镜像并删原件"，就先镜像再删除原 id。',
      execution: 'client',
      parameters: {
        ids: IDS,
        x1: { type: 'number', required: true, description: '镜像轴第一点 X' },
        y1: { type: 'number', required: true, description: '镜像轴第一点 Y' },
        x2: { type: 'number', required: true, description: '镜像轴第二点 X' },
        y2: { type: 'number', required: true, description: '镜像轴第二点 Y' },
      },
      output: { schema: changeSchema(), render: renderChange('镜像') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const ids = editor.mirrorSelected(args.x1, args.y1, args.x2, args.y2)
        api.refresh()
        return report(editor, { touched: picked.length, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.delete',
      impact: 'reversible',
      description: '删除图元（可撤销）。省略 ids 时删除当前选中的图元。',
      execution: 'client',
      parameters: { ids: IDS },
      output: { schema: changeSchema(), render: renderChange('删除') },
      execute(args) {
        const editor = requireEditor(api)
        targets(api, args.ids)
        const removed = editor.deleteSelected()
        api.refresh()
        return report(editor, { removed })
      },
    }),

    defineTool({
      name: 'cad.array_rect',
      impact: 'reversible',
      description:
        '矩形阵列：按行列与间距生成副本（原对象保留；第 1 行第 1 列就是原对象本身，' +
        '所以副本数是 rows×cols−1）。',
      execution: 'client',
      parameters: {
        ids: IDS,
        rows: { type: 'number', integer: true, minimum: 1, maximum: 200, required: true },
        cols: { type: 'number', integer: true, minimum: 1, maximum: 200, required: true },
        stepX: { type: 'number', required: true, description: 'X 方向间距' },
        stepY: { type: 'number', required: true, description: 'Y 方向间距' },
      },
      output: { schema: changeSchema(), render: renderChange('阵列') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const ids = editor.arraySelected(args.rows, args.cols, args.stepX, args.stepY)
        api.refresh()
        return report(editor, { touched: picked.length, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.array_polar',
      impact: 'reversible',
      description:
        '环形阵列：绕 (cx,cy) 均布生成副本（原对象保留）。count 是**含原对象**的总个数；' +
        'angle 是总张角（度），360 表示整圈。',
      execution: 'client',
      parameters: {
        ids: IDS,
        cx: { type: 'number', required: true, description: '阵列中心的 X 坐标' },
        cy: { type: 'number', required: true, description: '阵列中心的 Y 坐标' },
        count: { type: 'number', integer: true, minimum: 2, maximum: 200, required: true },
        angle: {
          type: 'number',
          minimum: 0.0001,
          maximum: 360,
          description: '总张角（度），缺省 360',
        },
      },
      output: { schema: changeSchema(), render: renderChange('环形阵列') },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const ids = editor.arrayPolarSelected(args.cx, args.cy, args.count, args.angle ?? 360)
        api.refresh()
        return report(editor, { touched: picked.length, created: ids.length, newIds: ids })
      },
    }),

    /* ────────────────────────── 画 ────────────────────────── */
    defineTool({
      name: 'cad.create_line',
      impact: 'reversible',
      description:
        '直接按坐标画一条线段（世界坐标）。省略 layer 时画到当前绘图层。' +
        '圆 / 弧 / 多段线请用界面工具——顶点一多，让模型拼参数反而更容易错。',
      execution: 'client',
      parameters: {
        x1: { type: 'number', required: true },
        y1: { type: 'number', required: true },
        x2: { type: 'number', required: true },
        y2: { type: 'number', required: true },
        layer: { type: 'string', description: '目标图层；省略用当前绘图层' },
      },
      output: { schema: changeSchema(), render: renderChange('画线') },
      execute(args) {
        const editor = requireEditor(api)
        const id = editor.addLine(args.x1, args.y1, args.x2, args.y2, args.layer)
        api.refresh()
        return report(editor, {
          created: id === undefined ? 0 : 1,
          newIds: id === undefined ? [] : [id],
        })
      },
    }),

    /* ────────────────────────── 历史与视图 ────────────────────────── */
    defineTool({
      name: 'cad.undo',
      impact: 'reversible',
      description: '撤销一步。每次工具调用都是**一个**撤销步，所以"刚才那次改错了"就撤销一次。',
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            undone: { type: 'boolean', required: true, description: '是否真的撤销了' },
            entities: { type: 'number', integer: true, required: true },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) =>
          value.undone
            ? [{ type: 'text', text: `已撤销，现有 ${value.entities} 个图元` }]
            : [{ type: 'text', text: '没有可撤销的操作' }],
      },
      execute() {
        const editor = requireEditor(api)
        const undone = editor.undo()
        api.refresh()
        return { undone, entities: editor.entities.length, version: editor.version }
      },
    }),

    defineTool({
      name: 'cad.redo',
      impact: 'reversible',
      description: '重做一步（撤销的反向操作）。',
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            redone: { type: 'boolean', required: true },
            entities: { type: 'number', integer: true, required: true },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) =>
          value.redone
            ? [{ type: 'text', text: `已重做，现有 ${value.entities} 个图元` }]
            : [{ type: 'text', text: '没有可重做的操作' }],
      },
      execute() {
        const editor = requireEditor(api)
        const redone = editor.redo()
        api.refresh()
        return { redone, entities: editor.entities.length, version: editor.version }
      },
    }),

    defineTool({
      name: 'cad.fit_view',
      impact: 'reversible',
      description: '把所有可见图元缩放到视口里（相当于"缩放到全图"）。改完图后可调一次。',
      execution: 'client',
      parameters: {},
      output: {
        schema: { type: 'object', properties: { fitted: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: '已缩放到全图' }],
      },
      execute() {
        api.fit()
        return { fitted: true }
      },
    }),

    /* ────────────────────── 可见性（二维：视图状态） ────────────────────── */
    /*
     * 对象级隐藏 / 隔离 / 全显改的是**视图状态**，不是文档数据：
     *  - 不写 transaction（`cad.undo` 不能恢复隐藏，历史深度也不变）；
     *  - 不写 DXF（保存再打开没有残留）——与图层隐藏（`setLayerVisible`）同口径；
     *  - 只影响绘制、命中测试、框选、捕捉与选中集。
     *
     * 因此三者都声明 `impact: 'read'`，**不能**声明 `reversible`：本文件头把
     * reversible 定义为"撤销或重新读入可恢复"，而隐藏状态既不在撤销栈、也不落盘，
     * 声明 reversible 会让调用方误以为 `cad.undo` 能把它还原。
     * 三维的 `style.visible` 是持久化文档数据，同名工具在三维是 `reversible`
     * （见 docs/ai-tools 的能力矩阵），两边语义故意不统一。
     */
    defineTool({
      name: 'cad.hide_objects',
      impact: 'read',
      description:
        '对象级隐藏：把 ids（省略 = 当前选中）设为隐藏。**视图状态**：不写盘、不进撤销栈，' +
        '`cad.undo` 不会恢复隐藏；隐藏后不可点选/框选/捕捉，选中项会被清掉。' +
        '只隐藏对象级，图层级隐藏不受影响。要恢复用 `cad.show_all`。',
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: '要隐藏的图元 id；省略表示"当前选中的图元"',
        },
      },
      output: {
        schema: actionSchema({
          hiddenObjectCount: {
            type: 'number',
            integer: true,
            required: true,
            description: '隐藏后仍被对象级隐藏的图元总数',
          },
          selected: {
            type: 'number',
            integer: true,
            required: true,
            description: '操作后的选中图元数（被隐藏对象已从选中集移除）',
          },
        }),
        render: renderAction,
      },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const added = editor.hideEntities(picked.map((entity) => entity.id))
        api.refresh()
        const hiddenObjectCount = editor.hiddenObjectCount()
        return {
          ok: true,
          message:
            added === 0
              ? `这 ${picked.length} 个图元已经是隐藏状态（对象级隐藏共 ${hiddenObjectCount} 个）`
              : `已隐藏 ${added} 个图元（视图状态，不进撤销；对象级隐藏共 ${hiddenObjectCount} 个）`,
          hiddenObjectCount,
          selected: editor.selection.size,
        }
      },
    }),

    defineTool({
      name: 'cad.isolate_objects',
      impact: 'read',
      description:
        '隔离：只显示 ids（省略 = 当前选中）这些图元，其余全部对象级隐藏（视图状态：' +
        '不写盘、不进撤销栈）。隐藏对象不可点选/框选/捕捉，选中项会随之清理；' +
        '用 `cad.show_all` 退出隔离。图层级隐藏不受影响。',
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: '要保留显示的图元 id；省略表示"当前选中的图元"',
        },
      },
      output: {
        schema: actionSchema({
          isolated: {
            type: 'number',
            integer: true,
            required: true,
            description: '本次保留显示的图元数',
          },
          hiddenObjectCount: {
            type: 'number',
            integer: true,
            required: true,
            description: '隔离后仍被对象级隐藏的图元总数',
          },
          selected: { type: 'number', integer: true, required: true },
        }),
        render: renderAction,
      },
      execute(args) {
        const editor = requireEditor(api)
        const picked = targets(api, args.ids)
        const hiddenObjectCount = editor.isolateEntities(picked.map((entity) => entity.id))
        api.refresh()
        return {
          ok: true,
          message:
            `已隔离 ${picked.length} 个图元：其余 ${hiddenObjectCount} 个对象级隐藏` +
            '（视图状态，不进撤销）',
          isolated: picked.length,
          hiddenObjectCount,
          selected: editor.selection.size,
        }
      },
    }),

    defineTool({
      name: 'cad.show_all',
      impact: 'read',
      description:
        '清空**对象级**隐藏，恢复显示全部图元（视图状态：不写盘、不进撤销栈）。' +
        '**不动图层级隐藏**——图层显示/隐藏是另一条真相，用 `cad.set_layer_visibility` 管。',
      execution: 'client',
      parameters: {},
      output: {
        schema: actionSchema({
          restored: {
            type: 'number',
            integer: true,
            required: true,
            description: '本次恢复显示的图元数',
          },
        }),
        render: renderAction,
      },
      execute() {
        const editor = requireEditor(api)
        const restored = editor.showAllHiddenEntities()
        api.refresh()
        return {
          ok: true,
          message:
            restored === 0
              ? '没有对象级隐藏的图元（图层级隐藏保持不变）'
              : `已恢复显示 ${restored} 个对象级隐藏图元（图层级隐藏保持不变）`,
          restored,
        }
      },
    }),

    /* ────────────────────── P314：绘图能力补齐 ────────────────────── */
    defineTool({
      name: 'cad.create_entities',
      impact: 'reversible',
      description:
        '按世界坐标创建图元：line=[x0,y0,x1,y1]；circle=[cx,cy,r]；arc=[cx,cy,r,起始弧度,结束弧度]；' +
        'polyline=顶点序列；point/text=[x,y]；rectangle=[x1,y1,x2,y2]（落成四条线）。' +
        'text 必须同时给 text。一次调用 = 一条撤销。',
      execution: 'client',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: ['line', 'circle', 'arc', 'polyline', 'point', 'text', 'rectangle'],
          description: '图元种类',
        },
        points: {
          type: 'array',
          required: true,
          items: { type: 'number' },
          description: '扁平世界坐标（各 kind 的分量约定见描述）',
        },
        layer: { type: 'string', description: '目标图层；省略用当前绘图层' },
        text: { type: 'string', description: '文字内容（kind=text 时必填）' },
      },
      output: { schema: changeSchema(), render: renderChange('创建') },
      execute(args) {
        const editor = requireEditor(api)
        const layer = args.layer ?? editor.inkLayer
        const points = [...args.points]
        const need = (count, shape) => {
          if (points.length < count) {
            throw new Error(`${args.kind} 需要 ${shape}，实际 ${points.length} 个分量`)
          }
        }
        let inputs
        if (args.kind === 'rectangle') {
          need(4, '[x1,y1,x2,y2]')
          const [x1, y1, x2, y2] = points
          const corners = [
            [x1, y1],
            [x2, y1],
            [x2, y2],
            [x1, y2],
          ]
          inputs = corners.map((corner, index) => {
            const next = corners[(index + 1) % 4]
            return { kind: 'line', layer, points: [corner[0], corner[1], next[0], next[1]] }
          })
        } else if (args.kind === 'line') {
          need(4, '[x0,y0,x1,y1]')
          inputs = [{ kind: 'line', layer, points: points.slice(0, 4) }]
        } else if (args.kind === 'circle') {
          need(3, '[cx,cy,r]')
          if (!(points[2] > 0)) throw new Error('圆的半径必须大于 0')
          inputs = [{ kind: 'circle', layer, points: points.slice(0, 3) }]
        } else if (args.kind === 'arc') {
          need(5, '[cx,cy,r,start,end]')
          if (!(points[2] > 0)) throw new Error('圆弧的半径必须大于 0')
          inputs = [{ kind: 'arc', layer, points: points.slice(0, 5) }]
        } else if (args.kind === 'polyline') {
          need(4, '至少两个顶点')
          inputs = [{ kind: 'polyline', layer, points }]
        } else if (args.kind === 'point') {
          need(2, '[x,y]')
          inputs = [{ kind: 'point', layer, points: points.slice(0, 2) }]
        } else {
          need(2, '[x,y]')
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error('kind=text 时必须给非空 text')
          }
          inputs = [{ kind: 'text', layer, points: points.slice(0, 2), text: args.text }]
        }
        const ids = editor.addEntities(inputs, '创建图元')
        api.refresh()
        return report(editor, { created: ids.length, newIds: ids })
      },
    }),

    /* ────────────────────── 修改 ────────────────────── */
    defineTool({
      name: 'cad.break',
      impact: 'reversible',
      description:
        '打断一个图元：给 at=[x,y] 在点处打断（含该点的那一段被切开）；' +
        '给 between=[[x1,y1],[x2,y2]] 删掉两点之间的部分。id 必须显式给。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true, description: '目标图元 id' },
        at: { type: 'array', items: { type: 'number' }, description: '[x,y] 单点打断' },
        between: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: '[[x1,y1],[x2,y2]] 两点打断（同一点 = 只断不删）',
        },
      },
      output: {
        schema: changeSchema({
          pieces: { type: 'number', integer: true, required: true, description: '保留段数' },
        }),
        render: (_args, value) =>
          value.pieces > 0
            ? [{ type: 'text', text: `已打断，保留 ${value.pieces} 段` }]
            : [{ type: 'text', text: '此位置无法打断' }],
      },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        let result
        if (Array.isArray(args.between) && args.between.length === 2) {
          const [[ax, ay], [bx, by]] = args.between
          result = editor.breakBetween(entity.id, ax, ay, bx, by)
        } else if (Array.isArray(args.at) && args.at.length === 2) {
          result = editor.breakAt(entity.id, args.at[0], args.at[1])
        } else {
          throw new Error('需要 at=[x,y] 或 between=[[x,y],[x,y]]')
        }
        if (result.changed !== true) throw new Error(result.reason ?? '此位置无法打断')
        api.refresh()
        return report(editor, { touched: 1, created: result.pieces > 1 ? result.pieces - 1 : 0, pieces: result.pieces })
      },
    }),

    defineTool({
      name: 'cad.trim',
      impact: 'reversible',
      description:
        '修剪：删除 id 图元上包含 [x,y] 的那一段；边界默认取其余可见图元，也可用 boundaryIds 指定。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        x: { type: 'number', required: true },
        y: { type: 'number', required: true },
        boundaryIds: { type: 'array', items: { type: 'number', integer: true }, description: '边界图元 id；省略 = 其余可见图元' },
      },
      output: { schema: changeSchema(), render: renderChange('修剪') },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const boundaries =
          args.boundaryIds === undefined
            ? editor.visibleEntities().filter((candidate) => candidate.id !== entity.id)
            : knownEntities(editor, args.boundaryIds)
        const result = editor.trim(entity.id, args.x, args.y, boundaries)
        if (result.changed !== true) throw new Error(result.reason ?? '此位置无法修剪')
        api.refresh()
        return report(editor, { touched: 1, created: Math.max(result.pieces - 1, 0) })
      },
    }),

    defineTool({
      name: 'cad.extend',
      impact: 'reversible',
      description: '延伸：把 id 图元靠近 [x,y] 的那一端延伸到最近的边界；边界规则同 cad.trim。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        x: { type: 'number', required: true },
        y: { type: 'number', required: true },
        boundaryIds: { type: 'array', items: { type: 'number', integer: true } },
      },
      output: { schema: changeSchema(), render: renderChange('延伸') },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const boundaries =
          args.boundaryIds === undefined
            ? editor.visibleEntities().filter((candidate) => candidate.id !== entity.id)
            : knownEntities(editor, args.boundaryIds)
        const result = editor.extend(entity.id, args.x, args.y, boundaries)
        if (result.changed !== true) throw new Error(result.reason ?? '此位置无法延伸')
        api.refresh()
        return report(editor, { touched: 1 })
      },
    }),

    defineTool({
      name: 'cad.fillet',
      impact: 'reversible',
      description: '两条线的圆角；半径取参数（0 = 只收角）。',
      execution: 'client',
      parameters: {
        firstId: { type: 'number', required: true, integer: true },
        secondId: { type: 'number', required: true, integer: true },
        radius: { type: 'number', required: true, description: '圆角半径（图纸单位，≥0）' },
      },
      output: { schema: changeSchema(), render: renderChange('圆角') },
      execute(args) {
        const editor = requireEditor(api)
        const [first, second] = knownEntities(editor, [args.firstId, args.secondId])
        const result = editor.fillet(first.id, second.id, args.radius)
        if (result.changed !== true) throw new Error(result.reason ?? '无法圆角')
        api.refresh()
        return report(editor, { touched: 2 })
      },
    }),

    defineTool({
      name: 'cad.chamfer',
      impact: 'reversible',
      description: '两条线的倒角；距离取参数。',
      execution: 'client',
      parameters: {
        firstId: { type: 'number', required: true, integer: true },
        secondId: { type: 'number', required: true, integer: true },
        distance: { type: 'number', required: true, description: '倒角距离（图纸单位，>0）' },
      },
      output: { schema: changeSchema(), render: renderChange('倒角') },
      execute(args) {
        const editor = requireEditor(api)
        const [first, second] = knownEntities(editor, [args.firstId, args.secondId])
        const result = editor.chamfer(first.id, second.id, args.distance)
        if (result.changed !== true) throw new Error(result.reason ?? '无法倒角')
        api.refresh()
        return report(editor, { touched: 2 })
      },
    }),

    defineTool({
      name: 'cad.explode',
      impact: 'reversible',
      description: '把选中（或 ids 指定）的多段线炸成线段；返回生成的段数。',
      execution: 'client',
      parameters: {
        ids: { type: 'array', items: { type: 'number', integer: true }, description: '目标多段线 id；省略 = 当前选中' },
      },
      output: { schema: changeSchema(), render: renderChange('炸开') },
      execute(args) {
        const editor = requireEditor(api)
        const scope = scopedEntities(editor, args.ids).filter((entity) => entity.kind === 'polyline')
        if (scope.length === 0) throw new Error('目标里没有多段线')
        let segments = 0
        for (const entity of scope) segments += editor.explode(entity.id)
        api.refresh()
        return report(editor, { touched: scope.length, created: segments })
      },
    }),

    defineTool({
      name: 'cad.divide',
      impact: 'reversible',
      description: '定数等分：在 id 图元上按 segments 段放等分点。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        segments: { type: 'number', required: true, integer: true, minimum: 2, description: '段数（≥2）' },
      },
      output: { schema: changeSchema(), render: renderChange('等分') },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const ids = editor.divideEntity(entity.id, args.segments)
        if (ids.length === 0) throw new Error('这个图元没有可等分的长度')
        api.refresh()
        return report(editor, { touched: 1, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.measure',
      impact: 'reversible',
      description: '定距等分：在 id 图元上按 distance 放等分点。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        distance: { type: 'number', required: true, description: '间距（图纸单位，>0）' },
      },
      output: { schema: changeSchema(), render: renderChange('等分') },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const ids = editor.measureEntity(entity.id, args.distance)
        if (ids.length === 0) throw new Error('这个图元没有可等分的长度')
        api.refresh()
        return report(editor, { touched: 1, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.intersections',
      impact: 'read',
      description: '求选中（或 ids 指定）图元两两之间的交点；只读，不改图。',
      execution: 'client',
      parameters: {
        ids: { type: 'array', items: { type: 'number', integer: true } },
        limit: { type: 'number', integer: true, minimum: 1, maximum: 200, description: '最多返回几个交点，缺省 50' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            count: { type: 'number', integer: true, required: true },
            points: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  x: { type: 'number', required: true },
                  y: { type: 'number', required: true },
                  a: { type: 'number', integer: true, required: true },
                  b: { type: 'number', integer: true, required: true },
                },
              },
            },
          },
        },
        render: (_args, value) =>
          value.count === 0
            ? [{ type: 'text', text: '没有交点' }]
            : [{ type: 'text', text: `${value.count} 个交点：` + value.points.map((point) => `(${point.x}, ${point.y})`).join('、') }],
      },
      execute(args) {
        const editor = requireEditor(api)
        const scope = args.ids === undefined && editor.selection.size === 0
          ? editor.visibleEntities()
          : scopedEntities(editor, args.ids)
        const found = intersectionsAmong(scope)
        const limit = Math.min(args.limit ?? 50, 200)
        return {
          count: found.length,
          points: found.slice(0, limit).map((point) => ({
            x: Math.round(point.x * 1000) / 1000,
            y: Math.round(point.y * 1000) / 1000,
            a: point.a,
            b: point.b,
          })),
        }
      },
    }),

    defineTool({
      name: 'cad.break_at_intersections',
      impact: 'reversible',
      description: '在全部交点处打断（走 draft-geom 内核）；不给 ids 时处理可见图元，给了就只处理这些。',
      execution: 'client',
      parameters: {
        ids: { type: 'array', items: { type: 'number', integer: true } },
      },
      output: {
        schema: changeSchema({
          intersections: { type: 'number', integer: true, required: true },
          pieces: { type: 'number', integer: true, required: true },
        }),
        render: (_args, value) =>
          value.intersections === 0
            ? [{ type: 'text', text: '没有交点' }]
            : [{ type: 'text', text: `${value.intersections} 个交点 · 打断 ${value.touched} 个图元成 ${value.pieces} 段` }],
      },
      async execute(args) {
        const editor = requireEditor(api)
        const scope = scopedEntities(editor, args.ids)
        if (scope.length < 2) throw new Error('至少需要两个图元')
        const entities = scope.map(geometryOf)
        let result
        try {
          const response = await fetch('/api/draft/break-at-intersections', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ entities }),
          })
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          result = await response.json()
        } catch (failure) {
          throw new Error(
            `批量求交不可用：${failure instanceof Error ? failure.message : String(failure)}`,
          )
        }
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = editor.applyReplacements(result.splits, '交点打断')
        api.refresh()
        return report(editor, {
          touched: replaced,
          created: Math.max(pieces - replaced, 0),
          intersections: result.intersections,
          pieces,
        })
      },
    }),

    defineTool({
      name: 'cad.batch_trim',
      impact: 'reversible',
      description: '批量修剪：选中（或 ids）是目标，其余可见图元是边界；走 draft-geom 内核。',
      execution: 'client',
      parameters: { ids: { type: 'array', items: { type: 'number', integer: true } } },
      output: { schema: changeSchema({ skipped: { type: 'number', integer: true, required: true } }), render: renderChange('批量修剪') },
      async execute(args) {
        return runBatchEdit(api, args.ids, 'trim')
      },
    }),

    defineTool({
      name: 'cad.batch_extend',
      impact: 'reversible',
      description: '批量延伸：把选中（或 ids）图元的两端延伸到最近边界；走 draft-geom 内核。',
      execution: 'client',
      parameters: { ids: { type: 'array', items: { type: 'number', integer: true } } },
      output: { schema: changeSchema({ skipped: { type: 'number', integer: true, required: true } }), render: renderChange('批量延伸') },
      async execute(args) {
        return runBatchEdit(api, args.ids, 'extend')
      },
    }),

    /* ────────────────────── 图层 ────────────────────── */
    defineTool({
      name: 'cad.layers',
      impact: 'read',
      description: '读图层：名称、图元数、可见性、当前图层。只读。',
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            currentLayer: { type: 'string', required: true },
            layers: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', required: true },
                  visible: { type: 'boolean', required: true },
                  count: { type: 'number', integer: true, required: true },
                  current: { type: 'boolean', required: true },
                  color: {
                    type: 'string',
                    description: '图层颜色 #rrggbb；没有设置时缺省（用默认色板）',
                  },
                },
              },
            },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              `当前图层：${value.currentLayer}；` +
              value.layers
                .map(
                  (layer) =>
                    `${layer.name}(${layer.count}${layer.visible ? '' : ',隐藏'}${
                      typeof layer.color === 'string' && layer.color !== '' ? `,${layer.color}` : ''
                    })`,
                )
                .join('、'),
          },
        ],
      },
      execute() {
        const state = api.layers?.()
        if (state === null || state === undefined) throw new Error('图层状态不可用')
        return {
          currentLayer: state.currentLayer,
          layers: state.layers.map((layer) => ({
            name: layer.name,
            visible: layer.visible,
            count: layer.count,
            current: layer.name === state.currentLayer,
            // P325：颜色是文档数据；没有设置时给空串，由默认色板兜底。
            ...(typeof layer.color === 'string' && layer.color !== ''
              ? { color: layer.color }
              : {}),
          })),
        }
      },
    }),

    defineTool({
      name: 'cad.create_layer',
      impact: 'reversible',
      description: '新建图层并设为当前图层。重名/空名会失败并给原因。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.createLayer(args.name))
      },
    }),

    defineTool({
      name: 'cad.set_current_layer',
      impact: 'reversible',
      description: '切换当前图层：之后新建的图元落到该层。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.setCurrentLayer(args.name))
      },
    }),

    defineTool({
      name: 'cad.set_layer',
      impact: 'reversible',
      description: '把选中（或 ids）图元改到指定图层；一次撤销可还原。',
      execution: 'client',
      parameters: {
        layer: { type: 'string', required: true },
        ids: { type: 'array', items: { type: 'number', integer: true } },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const editor = requireEditor(api)
        if (args.ids !== undefined) targets({ editor }, args.ids)
        return actionValue(api.setSelectedLayer(args.layer))
      },
    }),

    defineTool({
      name: 'cad.set_layer_visibility',
      impact: 'reversible',
      description: '显示/隐藏一个图层（隐藏的层不参与绘制、选择与捕捉）。',
      execution: 'client',
      parameters: {
        layer: { type: 'string', required: true },
        visible: { type: 'boolean', required: true },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.setLayerVisible(args.layer, args.visible))
      },
    }),

    defineTool({
      name: 'cad.set_layer_color',
      impact: 'reversible',
      description:
        '设置图层颜色（`#rrggbb`）。P325 起颜色是**图纸数据**：随「保存」写进 ' +
        'DXF 图层表，重开同一张图的同事看到同样的颜色；不想保留时把颜色设回即可。',
      execution: 'client',
      parameters: {
        layer: { type: 'string', required: true, description: '图层名' },
        color: {
          type: 'string',
          required: true,
          description: '颜色 `#rrggbb`（大小写不敏感；6 位十六进制）',
        },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (typeof api.setLayerColor !== 'function') {
          throw new Error('图层颜色不可用：图纸视口尚未就绪')
        }
        return actionValue(api.setLayerColor(args.layer, args.color))
      },
    }),

    defineTool({
      name: 'cad.set_units',
      title: '设置图纸单位',
      impact: 'reversible',
      description:
        '设置当前图纸单位（DXF `$INSUNITS` 代码 0..20：0=无单位、1=英寸、2=英尺、3=英里、' +
        '4=毫米、5=厘米、6=米、7=千米……）。单位是**图纸解释语义**：改它不会缩放已有几何；' +
        '要真正换单位请重画/显式缩放。一次调用 = 一个撤销步，保存后写回 DXF 头部。',
      execution: 'client',
      parameters: {
        units: {
          type: 'number',
          required: true,
          description: `DXF INSUNITS 代码；允许 ${INSUNITS_ALLOWED_TEXT}`,
        },
      },
      output: {
        schema: actionSchema({
          units: {
            type: 'number',
            integer: true,
            required: true,
            description: '设置后的图纸单位代码',
          },
        }),
        render: renderAction,
      },
      execute(args) {
        const units = args.units
        if (!Number.isInteger(units)) {
          throw new Error(
            `cad-invalid-units：units 必须是整数（DXF INSUNITS 代码），` +
              `收到 ${JSON.stringify(units)}。允许 ${INSUNITS_ALLOWED_TEXT}。`,
          )
        }
        if (!INSUNITS_VALUES.includes(units)) {
          throw new Error(
            `cad-invalid-units：units=${units} 不在允许集；` +
              `允许 ${INSUNITS_ALLOWED_TEXT}。`,
          )
        }
        const editor = requireEditor(api)
        const changed = editor.setUnits(units)
        if (changed) api.refresh()
        return {
          ok: true,
          message: changed
            ? `图纸单位已设为 ${units}（${insunitsLabel(units)}）`
            : `图纸单位已经是 ${units}（${insunitsLabel(units)}），未改动`,
          units,
        }
      },
    }),

    /* ────────────────────── 捕捉 / 正交 / 栅格 ────────────────────── */
    defineTool({
      name: 'cad.set_snap',
      impact: 'reversible',
      description:
        '设置对象捕捉：enabled 是总开关；其余键（endpoint/midpoint/intersection/center/quadrant/' +
        'perpendicular/tangent/nearest）按传入值单独设置，没传的保持原样。',
      execution: 'client',
      parameters: {
        enabled: { type: 'boolean' },
        endpoint: { type: 'boolean' },
        midpoint: { type: 'boolean' },
        intersection: { type: 'boolean' },
        center: { type: 'boolean' },
        quadrant: { type: 'boolean' },
        perpendicular: { type: 'boolean' },
        tangent: { type: 'boolean' },
        nearest: { type: 'boolean' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (args.enabled !== undefined) api.setSnapEnabled?.(args.enabled)
        const keys = ['endpoint', 'midpoint', 'intersection', 'center', 'quadrant', 'perpendicular', 'tangent', 'nearest']
        const changed = []
        for (const key of keys) {
          if (args[key] === undefined) continue
          requireOk(api.setSnapOption?.(key, args[key]))
          changed.push(`${key}=${args[key] ? '开' : '关'}`)
        }
        if (args.enabled === undefined && changed.length === 0) {
          throw new Error('没有要设置的捕捉项；至少给 enabled 或一个捕捉项')
        }
        return { ok: true, message: `捕捉已更新：${changed.join('、') || `总开关 ${args.enabled ? '开' : '关'}`}` }
      },
    }),

    defineTool({
      name: 'cad.set_ortho',
      impact: 'reversible',
      description: '正交模式（F8）：打开后从上一个点起只走水平/垂直。',
      execution: 'client',
      parameters: { enabled: { type: 'boolean', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.setOrtho?.(args.enabled))
      },
    }),

    defineTool({
      name: 'cad.set_grid',
      impact: 'reversible',
      description: '栅格显示（F7）。',
      execution: 'client',
      parameters: { enabled: { type: 'boolean', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.setGrid?.(args.enabled))
      },
    }),

    /* ────────────────────── 注释 / 标注 ────────────────────── */
    defineTool({
      name: 'cad.annotate',
      impact: 'reversible',
      description:
        '创建标注：text(文字)、linear(线性)、aligned(对齐)、radius(半径)、diameter(直径)、' +
        'angular(角度)、leader(引线)。linear/aligned 落成**真实 DXF DIMENSION**（往返不丢）；' +
        'radius/diameter/angular 暂无 DXF 子类型支持，落成线段/圆弧/文字图元。不与几何关联（DIMASSOC=0）。',
      execution: 'client',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: ['text', 'linear', 'aligned', 'radius', 'diameter', 'angular', 'leader'],
        },
        layer: { type: 'string', description: '标注图层；省略用「标注」层（没有就用当前层）' },
        text: { type: 'string', description: 'text / leader 的文字内容' },
        p1: { type: 'array', items: { type: 'number' }, description: 'linear/aligned 第一条尺寸界线原点' },
        p2: { type: 'array', items: { type: 'number' }, description: 'linear/aligned 第二条尺寸界线原点' },
        linePoint: { type: 'array', items: { type: 'number' }, description: 'linear/aligned 尺寸线位置' },
        center: { type: 'array', items: { type: 'number' }, description: 'radius/diameter 圆心' },
        radius: { type: 'number', description: 'radius/diameter 半径' },
        point: { type: 'array', items: { type: 'number' }, description: 'radius/diameter 圆周上的点（决定引线方向）；text 的插入点' },
        vertex: { type: 'array', items: { type: 'number' }, description: 'angular 顶点' },
        legA: { type: 'array', items: { type: 'number' }, description: 'angular 第一条边的方向点' },
        legB: { type: 'array', items: { type: 'number' }, description: 'angular 第二条边的方向点' },
        points: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: 'leader 的引线点（≥2）',
        },
      },
      output: { schema: changeSchema(), render: renderChange('标注') },
      execute(args) {
        const editor = requireEditor(api)
        const layer = args.layer ?? (api.layers?.()?.layers?.some((item) => item.name === ANNOTATION_LAYER) ? ANNOTATION_LAYER : editor.inkLayer)
        const needPoint = (name, value) => {
          if (!Array.isArray(value) || value.length < 2 || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
            throw new Error(`${name} 需要 [x,y]`)
          }
          return [value[0], value[1]]
        }
        let entities
        if (args.kind === 'text') {
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error('kind=text 时必须给非空 text')
          }
          entities = buildText({ point: needPoint('point', args.point), text: args.text, layer })
        } else if (args.kind === 'linear' || args.kind === 'aligned') {
          entities = buildLinearDimension({
            p1: needPoint('p1', args.p1),
            p2: needPoint('p2', args.p2),
            linePoint: needPoint('linePoint', args.linePoint),
            aligned: args.kind === 'aligned',
            layer,
            ...(typeof args.text === 'string' ? { text: args.text } : {}),
          })
        } else if (args.kind === 'radius' || args.kind === 'diameter') {
          const center = needPoint('center', args.center)
          if (!(args.radius > 0)) throw new Error('radius 必须大于 0')
          const point = needPoint('point', args.point)
          entities =
            args.kind === 'radius'
              ? buildRadiusDimension({ center, radius: args.radius, point, layer })
              : buildDiameterDimension({ center, radius: args.radius, point, layer })
        } else if (args.kind === 'angular') {
          entities = buildAngularDimension({
            vertex: needPoint('vertex', args.vertex),
            legA: needPoint('legA', args.legA),
            legB: needPoint('legB', args.legB),
            layer,
          })
        } else {
          if (!Array.isArray(args.points) || args.points.length < 2) {
            throw new Error('leader 需要至少两个引线点 points=[[x,y],…]')
          }
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error('leader 需要非空 text')
          }
          entities = buildLeader({ points: args.points, label: args.text, layer })
        }
        if (entities.length === 0) throw new Error('这些参数构不成有效标注')
        const ids = editor.addEntities(entities, '标注')
        api.refresh()
        return report(editor, { created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.update_text',
      impact: 'reversible',
      description: '修改一个文字图元的内容（一次撤销可还原）。',
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        text: { type: 'string', required: true },
      },
      output: { schema: changeSchema(), render: renderChange('修改文字') },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        if (entity.kind !== 'text') throw new Error(`图元 ${args.id} 不是文字`)
        const result = editor.setTextContent(args.id, args.text)
        if (result.changed !== true) throw new Error(result.reason ?? '修改文字失败')
        api.refresh()
        return report(editor, { touched: 1 })
      },
    }),

    /* ────────────────────── 剪贴板 / 编组 ────────────────────── */
    defineTool({
      name: 'cad.clipboard',
      impact: 'reversible',
      description: '剪贴板：copy 复制选中、cut 剪切选中、paste 偏移粘贴。剪贴板是当前会话内存。',
      execution: 'client',
      parameters: {
        action: { type: 'string', required: true, enum: ['copy', 'cut', 'paste'] },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const method =
          args.action === 'copy'
            ? api.clipboardCopy
            : args.action === 'cut'
              ? api.clipboardCut
              : api.clipboardPaste
        const result = actionValue(method?.())
        api.refresh()
        return result
      },
    }),

    defineTool({
      name: 'cad.group',
      impact: 'reversible',
      description:
        '编组（DXF ACAD_GROUP）：create 从选中创建、select 选中整组、ungroup 解除。' +
        '编组随保存写入 DXF 字典（成员是图元下标），几何照常保存。',
      execution: 'client',
      parameters: {
        action: { type: 'string', required: true, enum: ['create', 'select', 'ungroup'] },
        name: { type: 'string', description: '编组名；create 省略时自动编号' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (args.action === 'create') return actionValue(api.createGroup(args.name))
        if (typeof args.name !== 'string' || args.name === '') {
          throw new Error('select/ungroup 需要 name')
        }
        if (args.action === 'select') {
          const result = actionValue(api.selectGroup(args.name))
          api.refresh()
          return result
        }
        return actionValue(api.ungroup(args.name))
      },
    }),

    /* ────────────────────── 布局 / 视口 / 空间 ────────────────────── */
    defineTool({
      name: 'cad.layouts',
      impact: 'read',
      description:
        '读布局与视口：当前空间、布局页、每个视口的矩形/比例/选中项。布局与视口随保存写入 DXF 的 LAYOUT / VIEWPORT。',
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            space: { type: 'string', required: true },
            spaceName: { type: 'string', required: true },
            layouts: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string', required: true },
                  name: { type: 'string', required: true },
                  viewports: {
                    type: 'array',
                    required: true,
                    items: {
                      type: 'object',
                      properties: {
                        id: { type: 'number', integer: true, required: true },
                        width: { type: 'number', required: true },
                        height: { type: 'number', required: true },
                        scaleLabel: { type: 'string', required: true },
                      },
                    },
                  },
                },
              },
            },
            selectedViewport: { type: 'number', integer: true },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              `当前空间：${value.spaceName}；布局 ` +
              (value.layouts.length === 0
                ? '（无）'
                : value.layouts
                    .map((layout) => `${layout.name}[${layout.viewports.length} 视口]`)
                    .join('、')),
          },
        ],
      },
      execute() {
        const state = api.layoutState?.()
        if (state === null || state === undefined) throw new Error('布局状态不可用')
        return {
          space: state.space,
          spaceName: state.spaceName,
          layouts: state.layouts.map((layout) => ({
            id: layout.id,
            name: layout.name,
            viewports: layout.viewports.map((viewport) => ({
              id: viewport.id,
              width: viewport.width,
              height: viewport.height,
              scaleLabel: viewport.scaleLabel,
            })),
          })),
          ...(state.selectedViewport === null ? {} : { selectedViewport: state.selectedViewport.id }),
        }
      },
    }),

    defineTool({
      name: 'cad.create_layout',
      impact: 'reversible',
      description: '新建布局页（自动带一个铺满纸面的视口）并切换过去。布局不写 DXF。',
      execution: 'client',
      parameters: { name: { type: 'string' } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.createLayout?.(args.name))
      },
    }),

    defineTool({
      name: 'cad.rename_layout',
      impact: 'reversible',
      description: '重命名布局；id 省略时改当前布局。',
      execution: 'client',
      parameters: {
        name: { type: 'string', required: true },
        layoutId: { type: 'string' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const state = api.layoutState?.()
        const id = args.layoutId ?? state?.layout?.id
        if (typeof id !== 'string') throw new Error('当前不在布局空间，需要给 layoutId')
        return actionValue(api.renameLayout?.(id, args.name))
      },
    }),

    defineTool({
      name: 'cad.delete_layout',
      impact: 'reversible',
      description: '删除布局（不可恢复；布局随保存写入 DXF LAYOUT）。id 省略时删当前布局。',
      execution: 'client',
      parameters: { layoutId: { type: 'string' } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const state = api.layoutState?.()
        const id = args.layoutId ?? state?.layout?.id
        if (typeof id !== 'string') throw new Error('当前不在布局空间，需要给 layoutId')
        return actionValue(api.deleteLayout?.(id))
      },
    }),

    defineTool({
      name: 'cad.create_viewport',
      impact: 'reversible',
      description: '在当前布局新建视口（默认铺满纸面、按模型范围自动定比例）。',
      execution: 'client',
      parameters: {},
      output: { schema: actionSchema(), render: renderAction },
      execute() {
        return actionValue(api.createViewport?.())
      },
    }),

    defineTool({
      name: 'cad.update_viewport',
      impact: 'reversible',
      description:
        '改视口矩形/比例（图纸单位）：x/y/width/height/scale（如 "1:100" 或 0.01）。id 省略时改选中视口。',
      execution: 'client',
      parameters: {
        id: { type: 'number', integer: true },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        scale: { type: 'string', description: '1:100 或 0.01' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const patch = {}
        for (const key of ['x', 'y', 'width', 'height']) {
          if (args[key] !== undefined) patch[key] = args[key]
        }
        if (args.scale !== undefined) patch.scaleText = args.scale
        if (Object.keys(patch).length === 0) throw new Error('没有要修改的字段')
        return actionValue(api.updateViewport?.(args.id, patch))
      },
    }),

    defineTool({
      name: 'cad.delete_viewport',
      impact: 'reversible',
      description: '删除视口；id 省略时删选中视口。',
      execution: 'client',
      parameters: { id: { type: 'number', integer: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.deleteViewport?.(args.id))
      },
    }),

    defineTool({
      name: 'cad.set_space',
      impact: 'reversible',
      description: '切换模型空间 / 布局空间。space=layout 时可给 layoutId；不给就用当前/第一个布局。',
      execution: 'client',
      parameters: {
        space: { type: 'string', required: true, enum: ['model', 'layout'] },
        layoutId: { type: 'string' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (args.space === 'model') return actionValue(api.setSpace?.('model'))
        if (args.layoutId !== undefined) return actionValue(api.setSpace?.(args.layoutId))
        const state = api.layoutState?.()
        if (state?.layout !== null && state?.layout !== undefined) {
          return actionValue(api.setSpace?.(state.layout.id))
        }
        return actionValue(api.createLayout?.('布局1'))
      },
    }),

    /* ────────────────────── 块（BLOCK / INSERT） ────────────────────── */
    defineTool({
      name: 'cad.blocks',
      impact: 'read',
      description:
        '读块定义（DXF BLOCKS）：名称、图元数、顶层插入次数、嵌套引用、是否被引用、匿名标记。' +
        '默认不列匿名块（*D1 等标注/填充产物），可 includeAnonymous=true 查看；query 按名称/说明过滤。',
      execution: 'client',
      parameters: {
        includeAnonymous: { type: 'boolean', description: '是否包含匿名块；缺省 false' },
        query: { type: 'string', description: '按名称/说明子串过滤（不区分大小写）' },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            blocks: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', required: true },
                  entityCount: { type: 'number', integer: true, required: true },
                  insertCount: { type: 'number', integer: true, required: true },
                  nestedCount: { type: 'number', integer: true, required: true },
                  referenced: { type: 'boolean', required: true },
                  anonymous: { type: 'boolean', required: true },
                  description: { type: 'string' },
                },
              },
            },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              value.blocks.length === 0
                ? '还没有匹配的块定义'
                : `块定义 ${value.blocks.length} 个：` +
                  value.blocks
                    .map(
                      (block) =>
                        `${block.name}（${block.entityCount} 图元 · ${block.insertCount} 次插入 · ` +
                        `${block.referenced ? '已引用' : '未引用'}${block.anonymous ? ' · 匿名' : ''}）`,
                    )
                    .join('、'),
          },
        ],
      },
      execute(args) {
        const rows = api.blockRows?.()
        if (Array.isArray(rows)) {
          return {
            blocks: filterBlockRows(rows, {
              includeAnonymous: args.includeAnonymous === true,
              query: args.query,
            }),
          }
        }
        return {
          blocks: (api.blocks?.() ?? []).map((block) => ({
            ...block,
            insertCount: 0,
            nestedCount: 0,
            referenced: false,
            anonymous: false,
          })),
        }
      },
    }),

    defineTool({
      name: 'cad.block_manage',
      impact: 'reversible',
      description:
        '块管理动作（一次调用 = 一个撤销步）：rename 重命名并同步全部引用；delete 删除（仅未引用，' +
        '被引用时给出可读拒绝）；redefine 用当前选中图元重建定义并替换成一个插入；purge_anonymous ' +
        '清理未引用的匿名块；select_inserts 选中某块全部插入；edit 隔离编辑块定义（只支持一层）；' +
        'save_edit 保存定义并联动刷新全部插入；cancel_edit 取消；set_attribute 写回 INSERT 的属性值。',
      execution: 'client',
      parameters: {
        action: {
          type: 'string',
          required: true,
          enum: [
            'rename',
            'delete',
            'redefine',
            'purge_anonymous',
            'select_inserts',
            'edit',
            'save_edit',
            'cancel_edit',
            'set_attribute',
          ],
          description: '要执行的块管理动作',
        },
        name: { type: 'string', description: '块名（rename/delete/redefine/select_inserts/edit 用）' },
        nextName: { type: 'string', description: '新块名（rename 用）' },
        insertId: {
          type: 'number',
          integer: true,
          description: '块插入图元 id（set_attribute 用；省略则要求当前只选中一个插入）',
        },
        tag: { type: 'string', description: '属性 tag（set_attribute 用）' },
        value: { type: 'string', description: '属性新值（set_attribute 用；空串表示清空值）' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const need = (field, label) => {
          if (typeof args[field] !== 'string' || args[field] === '') {
            throw new Error(`${args.action} 需要 ${field}（${label}）`)
          }
          return args[field]
        }
        let result
        switch (args.action) {
          case 'rename':
            result = api.renameBlock?.(need('name', '块名'), need('nextName', '新块名'))
            break
          case 'delete':
            result = api.deleteBlock?.(need('name', '块名'))
            break
          case 'redefine':
            result = api.redefineBlock?.(need('name', '块名'))
            break
          case 'purge_anonymous':
            result = api.purgeAnonymousBlocks?.()
            break
          case 'select_inserts':
            result = api.selectBlockInserts?.(need('name', '块名'))
            break
          case 'edit':
            result =
              typeof args.name === 'string' && args.name !== ''
                ? api.enterBlockEdit?.(args.name)
                : api.editSelectedBlock?.()
            break
          case 'save_edit':
            result = api.saveBlockEdit?.()
            break
          case 'cancel_edit':
            result = api.cancelBlockEdit?.()
            break
          case 'set_attribute': {
            let insertId = args.insertId
            if (!Number.isInteger(insertId)) {
              const selected = api.editor?.selectedEntities?.() ?? []
              if (selected.length !== 1 || selected[0]?.kind !== 'insert') {
                throw new Error('set_attribute 需要 insertId，或当前只选中一个块插入')
              }
              insertId = selected[0].id
            }
            result = api.setInsertAttributeValue?.(
              insertId,
              need('tag', '属性 tag'),
              typeof args.value === 'string' ? args.value : '',
            )
            break
          }
          default:
            throw new Error(`未知块管理动作：${String(args.action)}`)
        }
        api.refresh?.()
        return actionValue(result)
      },
    }),

    /*
     * 块就地编辑的**三条专用工具**（阶段 5 收尾）。
     *
     * `cad.block_manage` 也支持 edit/save_edit/cancel_edit，但那是“块管理动作”
     * 的总入口；这里把编辑闭环拆成三个语义单一的工具，模型不必先理解 action
     * 枚举就能表达“进入 → 改 → 保存/放弃”。
     *
     * **impact 取舍**（任务书要求说明）：
     *  - `enter` / `cancel` 声明 `read`：它们只切换/放弃会话编辑态，**不写文档**
     *    （取消后图元与进入前逐位相同）。若声明 `reversible`，AI 运行时的
     *    “写后 undo 必须恰好 +1”对账会报 `write_undo_missing`，把一次无害的
     *    模式切换记成坏写。
     *  - `save` 声明 `reversible`：保存把定义写回文档并联动全部插入，恰好一条
     *    undo，符合“可撤销的文档写”。
     */
    defineTool({
      name: 'cad.enter_block_edit',
      impact: 'read',
      description:
        '进入块编辑：隔离显示块定义，后续 cad.create_entities / cad.move 等工具作用于块定义而不是图纸。' +
        'block 省略时用当前选中的块插入（与「编辑块」命令同语义）。只支持一层；已在块编辑中会拒绝。' +
        '进入不写文档；用 cad.save_block_edit 保存（一次撤销）或 cad.cancel_block_edit 放弃。',
      execution: 'client',
      parameters: {
        block: { type: 'string', description: '要编辑的块名；省略 = 当前选中的块插入' },
      },
      output: {
        schema: actionSchema({
          editingBlock: { type: 'string', description: '正在编辑的块名' },
        }),
        render: renderAction,
      },
      execute(args) {
        const result =
          typeof args.block === 'string' && args.block !== ''
            ? api.enterBlockEdit?.(args.block)
            : api.editSelectedBlock?.()
        const checked = requireOk(result)
        api.refresh?.()
        return {
          ok: true,
          message: checked.message ?? '已进入块编辑',
          ...(typeof checked.editingBlock === 'string' && checked.editingBlock !== ''
            ? { editingBlock: checked.editingBlock }
            : {}),
        }
      },
    }),

    defineTool({
      name: 'cad.save_block_edit',
      impact: 'reversible',
      description:
        '保存当前块编辑：把隔离编辑后的图元写成新的块定义，并联动刷新全部插入；整次编辑 = 一次撤销（cad.undo 可回退）。' +
        '当前不在块编辑模式时拒绝。',
      execution: 'client',
      parameters: {},
      output: {
        schema: actionSchema({
          entityCount: { type: 'number', integer: true, description: '保存后块定义里的图元数' },
        }),
        render: renderAction,
      },
      execute() {
        const checked = requireOk(api.saveBlockEdit?.())
        api.refresh?.()
        return {
          ok: true,
          message: checked.message ?? '已保存块编辑',
          ...(Number.isInteger(checked.entityCount) ? { entityCount: checked.entityCount } : {}),
        }
      },
    }),

    defineTool({
      name: 'cad.cancel_block_edit',
      impact: 'read',
      description:
        '取消当前块编辑：丢弃隔离编辑期间的改动并回到图纸，文档与进入前**逐位相同**；不产生 undo。' +
        '当前不在块编辑模式时拒绝。',
      execution: 'client',
      parameters: {},
      output: { schema: actionSchema(), render: renderAction },
      execute() {
        const checked = requireOk(api.cancelBlockEdit?.())
        api.refresh?.()
        return { ok: true, message: checked.message ?? '已取消块编辑' }
      },
    }),

    defineTool({
      name: 'cad.block_create',
      impact: 'reversible',
      description:
        '把选中图元定义成块（DXF BLOCK），并用一个真实 INSERT 替换选中集。' +
        '块名省略时自动编号；重名/空选中会被拒绝。',
      execution: 'client',
      parameters: { name: { type: 'string', description: '块名；省略自动编号' } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const result = actionValue(api.createBlock?.(args.name))
        api.refresh()
        return result
      },
    }),

    defineTool({
      name: 'cad.block_insert',
      impact: 'reversible',
      description:
        '在 (x, y) 插入一个块定义（真实 DXF INSERT，带块名/比例/旋转）。' +
        '块不存在时给出已有块名清单。',
      execution: 'client',
      parameters: {
        name: { type: 'string', required: true, description: '块定义名' },
        x: { type: 'number', required: true, description: '插入点 X（模型坐标）' },
        y: { type: 'number', required: true, description: '插入点 Y（模型坐标）' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const result = actionValue(api.insertBlock?.(args.name, args.x, args.y))
        api.refresh()
        return result
      },
    }),

    defineTool({
      name: 'cad.block_explode',
      impact: 'reversible',
      description: '炸开选中的块插入：按插入变换展开块定义里的图元，INSERT 被替换成普通图元。',
      execution: 'client',
      parameters: {},
      output: { schema: actionSchema(), render: renderAction },
      execute() {
        const result = actionValue(api.explodeBlockSelection?.())
        api.refresh()
        return result
      },
    }),

    defineTool({
      name: 'cad.export_layout',
      impact: 'reversible',
      description:
        '导出布局：把当前图纸（含 LAYOUT / VIEWPORT）写成 DXF 并触发下载。' +
        '布局与视口是真实 DXF 对象，不是会话数据。',
      execution: 'client',
      parameters: {},
      output: { schema: actionSchema(), render: renderAction },
      async execute() {
        return actionValue(await api.exportLayout?.())
      },
    }),

    /* ────────────────────── 外部参照（真实文件） ────────────────────── */
    defineTool({
      name: 'cad.xref_attach',
      impact: 'reversible',
      description:
        '附着外部参照：从图纸目录读一张真实 DXF，只读显示并参与捕捉；参照表（路径/插入点/比例/旋转）随保存写入 DXF。文件缺失会给出可操作错误。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true, description: '图纸目录里的 DXF 文件名' } },
      output: { schema: actionSchema(), render: renderAction },
      async execute(args) {
        return actionValue(await api.attachXref?.(args.name))
      },
    }),

    defineTool({
      name: 'cad.xref_list',
      impact: 'read',
      description: '列出已附着的外部参照（路径/图元数/是否缺失/是否卸载）。只读。',
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            xrefs: {
              type: 'array',
              required: true,
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string', required: true },
                  path: { type: 'string', required: true },
                  entityCount: { type: 'number', integer: true, required: true },
                  missing: { type: 'boolean', required: true },
                  visible: { type: 'boolean', required: true },
                },
              },
            },
          },
        },
        render: (_args, value) =>
          value.xrefs.length === 0
            ? [{ type: 'text', text: '还没有外部参照' }]
            : [
                {
                  type: 'text',
                  text: value.xrefs
                    .map((ref) => `${ref.name}(${ref.entityCount}${ref.missing ? ',缺失' : ref.visible ? '' : ',卸载'})`)
                    .join('、'),
                },
              ],
      },
      execute() {
        return {
          xrefs: (api.xrefs?.() ?? []).map((ref) => ({
            name: ref.name,
            path: ref.path,
            entityCount: ref.entityCount,
            missing: ref.missing,
            visible: ref.visible,
          })),
        }
      },
    }),

    defineTool({
      name: 'cad.xref_reload',
      impact: 'read',
      description: '重载外部参照（重新读磁盘文件）；name 省略时重载全部。缺失会标记并给出文件路径。',
      execution: 'client',
      parameters: { name: { type: 'string' } },
      output: { schema: actionSchema(), render: renderAction },
      async execute(args) {
        return actionValue(
          args.name === undefined ? await api.reloadAllXrefs?.() : await api.reloadXref?.(args.name),
        )
      },
    }),

    defineTool({
      name: 'cad.xref_unload',
      impact: 'reversible',
      description: '卸载外部参照（会话级：只隐藏，不删记录；DXF 不携带 xref 卸载位，重开后自动加载）；name 省略时卸载全部。',
      execution: 'client',
      parameters: { name: { type: 'string' } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(
          args.name === undefined
            ? api.setAllXrefsVisible?.(false)
            : api.setXrefVisible?.(args.name, false),
        )
      },
    }),

    defineTool({
      name: 'cad.xref_detach',
      impact: 'reversible',
      description: '移除外部参照记录（不删磁盘文件）。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.detachXref?.(args.name))
      },
    }),

    defineTool({
      name: 'cad.xref_bind',
      impact: 'reversible',
      description:
        '绑定外部参照：把参照图元变成普通图元（可编辑、可保存），参照记录移除；一次撤销可还原。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        return actionValue(api.bindXref?.(args.name))
      },
    }),

    /* ────────────────────── 文件（真实路径） ────────────────────── */
    defineTool({
      name: 'cad.file_open',
      impact: 'irreversible',
      description:
        '从图纸目录打开一张 DXF，替换当前图纸（未保存改动会丢失，没有撤销）。' +
        '文件名相对图纸目录，不接受路径。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: {
        schema: actionSchema({ path: { type: 'string', description: '真实绝对路径' } }),
        render: renderAction,
      },
      async execute(args) {
        const result = await api.openFile?.(args.name)
        const value = actionValue(result)
        return { ...value, ...(result?.path === null || result?.path === undefined ? {} : { path: result.path }) }
      },
    }),

    defineTool({
      name: 'cad.file_save',
      impact: 'irreversible',
      description:
        '保存到当前文件（真实 DXF 路径）。当前图纸来自夹具/未另存过时失败，提示先另存为。',
      execution: 'client',
      parameters: {},
      output: {
        schema: actionSchema({ path: { type: 'string' } }),
        render: renderAction,
      },
      async execute() {
        const result = await api.saveFile?.()
        const value = actionValue(result)
        return { ...value, ...(result?.path === null || result?.path === undefined ? {} : { path: result.path }) }
      },
    }),

    defineTool({
      name: 'cad.file_save_as',
      impact: 'irreversible',
      description: '另存为：写入图纸目录（真实绝对路径），同名覆盖。扩展名缺省补 .dxf。',
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: {
        schema: actionSchema({ path: { type: 'string' } }),
        render: renderAction,
      },
      async execute(args) {
        const result = await api.saveFileAs?.(args.name)
        const value = actionValue(result)
        return { ...value, ...(result?.path === null || result?.path === undefined ? {} : { path: result.path }) }
      },
    }),
  ]
}

/**
 * 批量修剪 / 延伸（走服务端 draft-geom；目标与边界都由图元决定）。
 *
 * 与界面命令使用同一个端点与同一条 `applyReplacements`，因此 AI 与按钮
 * 的结果一致（不会出现"AI 剪出来跟点按钮不一样"）。
 */
async function runBatchEdit(api, ids, kind) {
  const editor = requireEditor(api)
  const scope = scopedEntities(editor, ids)
  const boundaries = editor
    .visibleEntities()
    .filter((entity) => !scope.some((target) => target.id === entity.id))
  if (scope.length === 0) throw new Error('请先选中要处理的图元（其余可见图元作为边界）')
  if (boundaries.length === 0) throw new Error('选中之外没有可作边界的图元')
  let result
  try {
    const response = await fetch(kind === 'trim' ? '/api/draft/trim' : '/api/draft/extend', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        targets: scope.map(geometryOf),
        boundaries: boundaries.map(geometryOf),
      }),
    })
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`)
    result = payload
  } catch (failure) {
    throw new Error(
      `${kind === 'trim' ? '批量修剪' : '批量延伸'}不可用：` +
        `${failure instanceof Error ? failure.message : String(failure)}`,
    )
  }
  const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
  const replaced = editor.applyReplacements(result.splits, kind === 'trim' ? '批量修剪' : '批量延伸')
  api.refresh()
  return report(editor, {
    touched: replaced,
    created: Math.max(pieces - replaced, 0),
    skipped: result.skipped ?? 0,
  })
}
