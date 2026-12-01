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

import { entityBounds } from './geometry.js'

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
        '看用户眼前这张图：当前工具、选中的图元 id、图元总数、图层与隐藏状态、正交/捕捉/网格开关。' +
        '**改图前先调它**——之后省略 ids 的工具都作用在"选中"上。只读，不改图。',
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
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text: `${value.entities} 个图元，选中 ${value.selected} 个，当前工具 ${value.tool}，版本 v${value.version}`,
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
          layers,
          ortho: state.orthoEnabled,
          snap: state.snapEnabled,
          grid: state.gridEnabled,
          version: editor.version,
        }
      },
    }),

    defineTool({
      name: 'cad.query_entities',
      impact: 'read',
      description:
        '按图层 / 种类 / 包围盒筛图元，分页返回 id 与坐标。' +
        'total 与 returned 不等说明还有下一页（用 offset）。' +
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
        const matched = filterEntities(editor.visibleEntities(), {
          layers: args.layers,
          kinds: args.kinds,
          bbox: args.bbox,
        })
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
  ]
}
