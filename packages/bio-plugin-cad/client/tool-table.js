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
import { t } from './i18n.js'

/** 单次结果里最多列出的 id 数（保护上下文，不是性能）。 */
const ID_CAP = 100

/** 目标图元：省略 = 当前选中。 */
const IDS = {
  type: 'array',
  items: { type: 'number', integer: true },
  description: t("cad.tooltable.target-entity-id-omitting-means-currently-select"),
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
  t("cad.tooltable.unitless"),
  t("cad.tooltable.inches"),
  t("cad.tooltable.feet"),
  t("cad.tooltable.miles"),
  t("cad.tooltable.millimeters"),
  t("cad.tooltable.centimeters"),
  t("cad.tooltable.meters"),
  t("cad.tooltable.kilometers"),
  t("cad.tooltable.microinches"),
  t("cad.tooltable.mils"),
  t("cad.tooltable.yards"),
  t("cad.tooltable.angstroms"),
  t("cad.tooltable.nanometers"),
  t("cad.tooltable.micrometers"),
  t("cad.tooltable.decimeters"),
  t("cad.tooltable.decameters"),
  t("cad.tooltable.hectometers"),
  t("cad.tooltable.gigameters"),
  t("cad.tooltable.astronomical-units"),
  t("cad.tooltable.light-years"),
  t("cad.tooltable.parsecs"),
]
const INSUNITS_VALUES = INSUNITS_LABELS.map((_label, code) => code)
const INSUNITS_ALLOWED_TEXT = INSUNITS_LABELS.map((label, code) => t('cad.list.unit-code', { code, label })).join(t('cad.list.separator'))
const insunitsLabel = (units) =>
  Number.isInteger(units) && INSUNITS_LABELS[units] !== undefined
    ? INSUNITS_LABELS[units]
    : String(units)

/** 改动类工具共有的输出字段。 */
function changeSchema(extra = {}) {
  return {
    type: 'object',
    properties: {
      changed: { type: 'boolean', required: true, description: t("cad.tooltable.have-the-drawings-really-been-altered") },
      touched: { type: 'number', integer: true, required: true, description: t("cad.tooltable.entities-processed") },
      created: { type: 'number', integer: true, required: true, description: t("cad.tooltable.new-entities") },
      removed: { type: 'number', integer: true, required: true, description: t("cad.tooltable.entities-deleted") },
      selected: {
        type: 'number',
        integer: true,
        required: true,
        description: t("cad.tooltable.the-number-of-entities-selected-after-the-operat"),
      },
      version: {
        type: 'number',
        integer: true,
        required: true,
        description: t("cad.tooltable.drawing-version-number-does-not-match-the-beginn"),
      },
      newIds: {
        type: 'array',
        items: { type: 'number' },
        description: t("cad.tooltable.the-id-of-the-new-entity-up-to-p0-columns", { p0: String(ID_CAP) }),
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
  if (!value.changed) return [{ type: 'text', text: t("cad.tooltable.no-entities-to-p0", { p0: String(verb) }) }]
  const parts = [t("cad.commands.p0-p1-entities", { p0: String(verb), p1: String(value.touched) })]
  if (value.created > 0) parts.push(t("cad.tooltable.add-p0-new", { p0: String(value.created) }))
  if (value.removed > 0) parts.push(t("cad.tooltable.delete-p0-items", { p0: String(value.removed) }))
  return [{ type: 'text', text: parts.join(t('cad.list.comma')) }]
}

/** 取编辑模型；没有视口时给出可读原因。 */
function requireEditor(api) {
  const editor = api.editor
  if (editor === undefined || editor === null) {
    throw new Error(t("cad.tooltable.there-is-currently-no-open-drawing-viewport-and"))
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
        ? t("cad.tooltable.the-current-drawing-has-no-entities")
        : t("cad.tooltable.existing-id-range-p0-p1-p2-in-total", { p0: String(Math.min(...known)), p1: String(Math.max(...known)), p2: String(known.length) })
    throw new Error(t("cad.tooltable.primitive-does-not-exist-p0-p1", { p0: String(missing.join(t('cad.list.separator'))), p1: String(range) }))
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
        t("cad.tooltable.no-ids-are-given-and-no-entities-are-currently-s"),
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
      ok: { type: 'boolean', required: true, description: t("cad.tooltable.operation-succeeded") },
      message: { type: 'string', required: true, description: t("cad.tooltable.one-sentence-of-readable-result-reason") },
      ...extra,
    },
  }
}

/** 动作结果 → 一句人话。 */
const renderAction = (_args, value) => [{ type: 'text', text: String(value.message ?? '') }]

/** 视口 api 的 `{ok,message}` 结果 → 抛错（工具失败让调用方看到可操作原因）。 */
function requireOk(result) {
  if (result === null || result === undefined) {
    throw new Error(t("cad.tooltable.the-drawing-viewport-is-not-ready-yet-please-ope"))
  }
  if (result.ok !== true) throw new Error(result.message ?? t("cad.tooltable.operation-failed"))
  return result
}

/** 视口 api 的 `{ok,message}` 结果 → 动作输出（成功路径）。 */
function actionValue(result, fallback = t("cad.commands.completed")) {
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
        t("cad.tooltable.look-at-the-picture-in-front-of-the-user-current") +
        t("cad.tooltable.ortho-snap-grid-switch-adjust-it-before-changing"),
      execution: 'client',
      parameters: {
        selectionLimit: {
          type: 'number',
          integer: true,
          minimum: 1,
          maximum: 500,
          description: t("cad.tooltable.list-at-most-several-selected-ids-default-50"),
        },
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            tool: { type: 'string', required: true, description: t("cad.tooltable.currently-activated-tool-id") },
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
              description: t("cad.tooltable.number-of-entities-hidden-at-the-object-level-vi"),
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
              description: t("cad.tooltable.drawing-units-0-no-units-4-millimeters-6-meters"),
            },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) => [
          {
            type: 'text',
            text:
              t("cad.tooltable.p0-entities-object-level-hidden-p1", { p0: String(value.entities), p1: String(value.hiddenObjectCount) }) +
              t("cad.tooltable.p0-selected-current-tool-p1-version-vp2", { p0: String(value.selected), p1: String(value.tool), p2: String(value.version) }),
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
        t("cad.tooltable.filter-entities-by-layer-type-bounding-box-and-r") +
        t("cad.tooltable.primitives-hidden-at-the-layer-level-will-not-ap") +
        t("cad.tooltable.use-cad-show-all-to-restore-after-easy-identific") +
        t("cad.tooltable.use-it-to-get-the-id-first-and-then-give-it-to-t"),
      execution: 'client',
      parameters: {
        layers: { type: 'array', items: { type: 'string' }, description: t("cad.tooltable.limit-layer-exact-match") },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: t("cad.tooltable.restrict-entity-types") },
        bbox: {
          type: 'object',
          additionalProperties: false,
          description: t("cad.tooltable.limiting-rectangle-if-the-bounding-box-of-the-en"),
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
          description: t("cad.tooltable.this-page-can-return-at-most-a-few-the-default-i"),
        },
        offset: { type: 'number', integer: true, minimum: 0, description: t("cad.tooltable.skip-the-first-few-default-0") },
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
                    description: t("cad.tooltable.object-level-hiding-view-state-entities-hidden-a"),
                  },
                },
              },
            },
          },
        },
        render: (_args, value) =>
          value.total === 0
            ? [{ type: 'text', text: t("cad.tooltable.no-entities-matching-the-criteria") }]
            : [
                {
                  type: 'text',
                  text: t("cad.tooltable.p0-hits-p1-hits-on-this-page-offset-p2", { p0: String(value.total), p1: String(value.returned), p2: String(value.offset) }),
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
        t("cad.tooltable.select-entities-select-by-ids-or-filter-by-layer") +
        t("cad.tooltable.clear-clears-the-selection-at-least-one-conditio") +
        t("cad.tooltable.does-not-silently-select-everything"),
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: t("cad.tooltable.the-id-of-the-entity-to-be-selected"),
        },
        layers: { type: 'array', items: { type: 'string' }, description: t("cad.tooltable.select-by-layer") },
        kinds: { type: 'array', items: { type: 'string', enum: KINDS }, description: t("cad.tooltable.select-by-type") },
        all: { type: 'boolean', description: t("cad.tooltable.select-all-currently-visible-entities") },
        clear: { type: 'boolean', description: t("cad.tooltable.clear-selection-takes-precedence-over-other-cond") },
        additive: { type: 'boolean', description: t("cad.tooltable.append-to-existing-selection-rather-than-replace") },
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
        render: (_args, value) => [{ type: 'text', text: t("cad.tooltable.p0-entities-selected", { p0: String(value.selected) }) }],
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
            t("cad.tooltable.cad-select-requires-at-least-one-condition-ids-l") +
              t("cad.tooltable.it-will-not-select-all-by-default-when-no-condit"),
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
      description: t("cad.tooltable.translate-entities-relative-displacement-no-new"),
      execution: 'client',
      parameters: {
        ids: IDS,
        dx: { type: 'number', required: true, description: t("cad.tooltable.x-direction-displacement-consistent-with-the-dra") },
        dy: { type: 'number', required: true, description: t("cad.tooltable.y-direction-displacement") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.pan")) },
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
        t("cad.tooltable.copy-entities-by-displacement-original-objects-r"),
      execution: 'client',
      parameters: {
        ids: IDS,
        dx: { type: 'number', required: true, description: t("cad.tooltable.x-direction-displacement") },
        dy: { type: 'number', required: true, description: t("cad.tooltable.y-direction-displacement") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.copy")) },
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
        t("cad.tooltable.rotate-the-entity-around-the-base-point-rotate-i"),
      execution: 'client',
      parameters: {
        ids: IDS,
        angle: { type: 'number', required: true, description: t("cad.tooltable.rotation-angle-degrees-counterclockwise-is-posit") },
        cx: { type: 'number', required: true, description: t("cad.tooltable.x-coordinate-of-base-point") },
        cy: { type: 'number', required: true, description: t("cad.tooltable.y-coordinate-of-base-point") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.rotate")) },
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
      description: t("cad.tooltable.scale-the-entity-with-the-base-point-as-the-cent"),
      execution: 'client',
      parameters: {
        ids: IDS,
        factor: {
          type: 'number',
          minimum: 0.0001,
          required: true,
          description: t("cad.tooltable.zoom-factor-must-be-positive"),
        },
        cx: { type: 'number', required: true, description: t("cad.tooltable.x-coordinate-of-base-point") },
        cy: { type: 'number', required: true, description: t("cad.tooltable.y-coordinate-of-base-point") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.scale")) },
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
        t("cad.tooltable.a-mirror-copy-is-generated-with-the-line-connect") +
        t("cad.tooltable.to-mirror-and-delete-the-original-mirror-first-a"),
      execution: 'client',
      parameters: {
        ids: IDS,
        x1: { type: 'number', required: true, description: t("cad.tooltable.mirror-axis-first-point-x") },
        y1: { type: 'number', required: true, description: t("cad.tooltable.mirror-axis-first-point-y") },
        x2: { type: 'number', required: true, description: t("cad.tooltable.mirror-axis-second-point-x") },
        y2: { type: 'number', required: true, description: t("cad.tooltable.mirror-axis-second-point-y") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.mirror")) },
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
      description: t("cad.tooltable.delete-entities-can-be-undone-when-ids-is-omitte"),
      execution: 'client',
      parameters: { ids: IDS },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.delete")) },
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
        t("cad.tooltable.rectangular-array-create-a-copy-according-to-row") +
        t("cad.tooltable.so-the-number-of-copies-is-rows-cols-1"),
      execution: 'client',
      parameters: {
        ids: IDS,
        rows: { type: 'number', integer: true, minimum: 1, maximum: 200, required: true },
        cols: { type: 'number', integer: true, minimum: 1, maximum: 200, required: true },
        stepX: { type: 'number', required: true, description: t("cad.tooltable.x-direction-spacing") },
        stepY: { type: 'number', required: true, description: t("cad.tooltable.y-direction-spacing") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.array")) },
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
        t("cad.tooltable.circular-array-generate-copies-uniformly-around") +
        t("cad.tooltable.angle-is-the-total-opening-angle-degrees-360-rep"),
      execution: 'client',
      parameters: {
        ids: IDS,
        cx: { type: 'number', required: true, description: t("cad.tooltable.x-coordinate-of-array-center") },
        cy: { type: 'number', required: true, description: t("cad.tooltable.y-coordinate-of-array-center") },
        count: { type: 'number', integer: true, minimum: 2, maximum: 200, required: true },
        angle: {
          type: 'number',
          minimum: 0.0001,
          maximum: 360,
          description: t("cad.tooltable.total-opening-angle-degrees-default-360"),
        },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.polar-array")) },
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
        t("cad.tooltable.draw-a-line-directly-according-to-the-coordinate") +
        t("cad.tooltable.for-circles-arcs-polylines-please-use-the-interf"),
      execution: 'client',
      parameters: {
        x1: { type: 'number', required: true },
        y1: { type: 'number', required: true },
        x2: { type: 'number', required: true },
        y2: { type: 'number', required: true },
        layer: { type: 'string', description: t("cad.tooltable.target-layer-omit-and-use-current-drawing-layer") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.draw-line")) },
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
      description: t("cad.tooltable.undo-a-step-each-tool-call-is-an-undo-step-so-yo"),
      execution: 'client',
      parameters: {},
      output: {
        schema: {
          type: 'object',
          properties: {
            undone: { type: 'boolean', required: true, description: t("cad.tooltable.is-it-really-undone") },
            entities: { type: 'number', integer: true, required: true },
            version: { type: 'number', integer: true, required: true },
          },
        },
        render: (_args, value) =>
          value.undone
            ? [{ type: 'text', text: t("cad.tooltable.undone-p0-entities-available", { p0: String(value.entities) }) }]
            : [{ type: 'text', text: t("cad.commands.nothing-to-undo") }],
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
      description: t("cad.tooltable.redo-a-step-the-reverse-of-undo"),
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
            ? [{ type: 'text', text: t("cad.tooltable.reworked-existing-p0-entities", { p0: String(value.entities) }) }]
            : [{ type: 'text', text: t("cad.commands.nothing-to-redo") }],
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
      description: t("cad.tooltable.zoom-all-visible-entities-into-the-viewport-equi"),
      execution: 'client',
      parameters: {},
      output: {
        schema: { type: 'object', properties: { fitted: { type: 'boolean', required: true } } },
        render: () => [{ type: 'text', text: t("cad.tooltable.zoomed-to-extents") }],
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
        t("cad.tooltable.object-level-hiding-set-ids-omitted-currently-se") +
        t("cad.tooltable.cad-undo-will-not-restore-hiding-after-hiding-yo") +
        t("cad.tooltable.only-the-object-level-is-hidden-layer-level-hidi"),
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: t("cad.tooltable.the-id-of-the-entity-to-be-hidden-omitting-it-me"),
        },
      },
      output: {
        schema: actionSchema({
          hiddenObjectCount: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.the-total-number-of-entities-that-are-still-hidd"),
          },
          selected: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.the-number-of-selected-entities-after-the-operat"),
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
              ? t("cad.tooltable.these-p0-entities-are-already-hidden-a-total-of", { p0: String(picked.length), p1: String(hiddenObjectCount) })
              : t("cad.tooltable.p0-entities-have-been-hidden-view-state-no-undo", { p0: String(added), p1: String(hiddenObjectCount) }),
          hiddenObjectCount,
          selected: editor.selection.size,
        }
      },
    }),

    defineTool({
      name: 'cad.isolate_objects',
      impact: 'read',
      description:
        t("cad.tooltable.isolation-only-display-ids-omitted-currently-sel") +
        t("cad.tooltable.no-disk-writing-no-undo-stack-entry-hidden-objec") +
        t("cad.tooltable.use-cad-show-all-to-exit-isolation-layer-level-h"),
      execution: 'client',
      parameters: {
        ids: {
          type: 'array',
          items: { type: 'number', integer: true },
          description: t("cad.tooltable.the-entity-id-to-be-displayed-omitting-means-the"),
        },
      },
      output: {
        schema: actionSchema({
          isolated: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.the-number-of-graphics-entities-reserved-for-dis"),
          },
          hiddenObjectCount: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.the-total-number-of-entities-that-are-still-hidd-2"),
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
            t("cad.tooltable.p0-entities-isolated-remaining-p1-object-level-h", { p0: String(picked.length), p1: String(hiddenObjectCount) }) +
            t("cad.tooltable.view-state-no-undo"),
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
        t("cad.tooltable.clear-the-object-level-hiding-and-restore-the-di") +
        t("cad.tooltable.do-not-hide-the-graph-level-layer-display-hide-i"),
      execution: 'client',
      parameters: {},
      output: {
        schema: actionSchema({
          restored: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.the-number-of-graphics-entities-displayed-this-t"),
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
              ? t("cad.tooltable.there-are-no-object-level-hidden-entities-layer")
              : t("cad.tooltable.restored-display-of-p0-object-level-hidden-entit", { p0: String(restored) }),
          restored,
        }
      },
    }),

    /* ────────────────────── P314：绘图能力补齐 ────────────────────── */
    defineTool({
      name: 'cad.create_entities',
      impact: 'reversible',
      description:
        t("cad.tooltable.create-entities-according-to-world-coordinates-l") +
        t("cad.tooltable.polyline-vertex-sequence-point-text-x-y-rectangl") +
        t("cad.tooltable.text-must-also-be-given-to-text-one-call-one-und"),
      execution: 'client',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: ['line', 'circle', 'arc', 'polyline', 'point', 'text', 'rectangle'],
          description: t("cad.tooltable.entity-type"),
        },
        points: {
          type: 'array',
          required: true,
          items: { type: 'number' },
          description: t("cad.tooltable.flat-world-coordinates-see-the-description-for-t"),
        },
        layer: { type: 'string', description: t("cad.tooltable.target-layer-omit-and-use-current-drawing-layer") },
        text: { type: 'string', description: t("cad.tooltable.text-content-required-when-kind-text") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.create")) },
      execute(args) {
        const editor = requireEditor(api)
        const layer = args.layer ?? editor.inkLayer
        const points = [...args.points]
        const need = (count, shape) => {
          if (points.length < count) {
            throw new Error(t("cad.tooltable.p0-requires-p1-actual-p2-components", { p0: String(args.kind), p1: String(shape), p2: String(points.length) }))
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
          if (!(points[2] > 0)) throw new Error(t("cad.tooltable.the-radius-of-the-circle-must-be-greater-than-0"))
          inputs = [{ kind: 'circle', layer, points: points.slice(0, 3) }]
        } else if (args.kind === 'arc') {
          need(5, '[cx,cy,r,start,end]')
          if (!(points[2] > 0)) throw new Error(t("cad.tooltable.the-radius-of-the-arc-must-be-greater-than-0"))
          inputs = [{ kind: 'arc', layer, points: points.slice(0, 5) }]
        } else if (args.kind === 'polyline') {
          need(4, t("cad.tooltable.at-least-two-vertices"))
          inputs = [{ kind: 'polyline', layer, points }]
        } else if (args.kind === 'point') {
          need(2, '[x,y]')
          inputs = [{ kind: 'point', layer, points: points.slice(0, 2) }]
        } else {
          need(2, '[x,y]')
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error(t("cad.tooltable.when-kind-text-non-empty-text-must-be-given"))
          }
          inputs = [{ kind: 'text', layer, points: points.slice(0, 2), text: args.text }]
        }
        const ids = editor.addEntities(inputs, t("cad.tooltable.create-entities"))
        api.refresh()
        return report(editor, { created: ids.length, newIds: ids })
      },
    }),

    /* ────────────────────── 修改 ────────────────────── */
    defineTool({
      name: 'cad.break',
      impact: 'reversible',
      description:
        t("cad.tooltable.break-a-entity-give-at-x-y-to-break-at-a-point-t") +
        t("cad.tooltable.give-between-x1-y1-x2-y2-to-delete-the-part-betw"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true, description: t("cad.tooltable.target-entity-id") },
        at: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.x-y-single-point-interruption") },
        between: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: t("cad.tooltable.x1-y1-x2-y2-break-at-two-points-same-point-only"),
        },
      },
      output: {
        schema: changeSchema({
          pieces: { type: 'number', integer: true, required: true, description: t("cad.tooltable.remaining-segments") },
        }),
        render: (_args, value) =>
          value.pieces > 0
            ? [{ type: 'text', text: t("cad.commands.interrupted-segment-p0-retained", { p0: String(value.pieces) }) }]
            : [{ type: 'text', text: t("cad.commands.cannot-break-here") }],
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
          throw new Error(t("cad.tooltable.requires-at-x-y-or-between-x-y-x-y"))
        }
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.commands.cannot-break-here"))
        api.refresh()
        return report(editor, { touched: 1, created: result.pieces > 1 ? result.pieces - 1 : 0, pieces: result.pieces })
      },
    }),

    defineTool({
      name: 'cad.trim',
      impact: 'reversible',
      description:
        t("cad.tooltable.trim-delete-the-segment-containing-x-y-on-the-id"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        x: { type: 'number', required: true },
        y: { type: 'number', required: true },
        boundaryIds: { type: 'array', items: { type: 'number', integer: true }, description: t("cad.tooltable.boundary-entity-id-omitted-remaining-visible-ent") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.trim")) },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const boundaries =
          args.boundaryIds === undefined
            ? editor.visibleEntities().filter((candidate) => candidate.id !== entity.id)
            : knownEntities(editor, args.boundaryIds)
        const result = editor.trim(entity.id, args.x, args.y, boundaries)
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.tooltable.cannot-trim-here"))
        api.refresh()
        return report(editor, { touched: 1, created: Math.max(result.pieces - 1, 0) })
      },
    }),

    defineTool({
      name: 'cad.extend',
      impact: 'reversible',
      description: t("cad.tooltable.extend-extend-the-end-of-the-id-entity-close-to"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        x: { type: 'number', required: true },
        y: { type: 'number', required: true },
        boundaryIds: { type: 'array', items: { type: 'number', integer: true } },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.extend")) },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const boundaries =
          args.boundaryIds === undefined
            ? editor.visibleEntities().filter((candidate) => candidate.id !== entity.id)
            : knownEntities(editor, args.boundaryIds)
        const result = editor.extend(entity.id, args.x, args.y, boundaries)
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.tooltable.cannot-extend-here"))
        api.refresh()
        return report(editor, { touched: 1 })
      },
    }),

    defineTool({
      name: 'cad.fillet',
      impact: 'reversible',
      description: t("cad.tooltable.fillet-of-two-lines-radius-takes-parameter-0-cor"),
      execution: 'client',
      parameters: {
        firstId: { type: 'number', required: true, integer: true },
        secondId: { type: 'number', required: true, integer: true },
        radius: { type: 'number', required: true, description: t("cad.tooltable.fillet-radius-drawing-unit-0") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.fillet")) },
      execute(args) {
        const editor = requireEditor(api)
        const [first, second] = knownEntities(editor, [args.firstId, args.secondId])
        const result = editor.fillet(first.id, second.id, args.radius)
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.tooltable.cannot-fillet"))
        api.refresh()
        return report(editor, { touched: 2 })
      },
    }),

    defineTool({
      name: 'cad.chamfer',
      impact: 'reversible',
      description: t("cad.tooltable.the-chamfer-of-two-lines-the-distance-is-taken-a"),
      execution: 'client',
      parameters: {
        firstId: { type: 'number', required: true, integer: true },
        secondId: { type: 'number', required: true, integer: true },
        distance: { type: 'number', required: true, description: t("cad.tooltable.chamfer-distance-drawing-unit-0") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.chamfer")) },
      execute(args) {
        const editor = requireEditor(api)
        const [first, second] = knownEntities(editor, [args.firstId, args.secondId])
        const result = editor.chamfer(first.id, second.id, args.distance)
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.tooltable.cannot-chamfer"))
        api.refresh()
        return report(editor, { touched: 2 })
      },
    }),

    defineTool({
      name: 'cad.explode',
      impact: 'reversible',
      description: t("cad.tooltable.explode-the-selected-or-specified-by-ids-polylin"),
      execution: 'client',
      parameters: {
        ids: { type: 'array', items: { type: 'number', integer: true }, description: t("cad.tooltable.target-polyline-id-omitted-currently-selected") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.explode")) },
      execute(args) {
        const editor = requireEditor(api)
        const scope = scopedEntities(editor, args.ids).filter((entity) => entity.kind === 'polyline')
        if (scope.length === 0) throw new Error(t("cad.tooltable.no-polyline-in-the-target"))
        let segments = 0
        for (const entity of scope) segments += editor.explode(entity.id)
        api.refresh()
        return report(editor, { touched: scope.length, created: segments })
      },
    }),

    defineTool({
      name: 'cad.divide',
      impact: 'reversible',
      description: t("cad.tooltable.fixed-number-equal-division-place-equal-division"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        segments: { type: 'number', required: true, integer: true, minimum: 2, description: t("cad.tooltable.number-of-segments-2") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.divide")) },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const ids = editor.divideEntity(entity.id, args.segments)
        if (ids.length === 0) throw new Error(t("cad.tooltable.this-entity-has-no-equally-divisible-length"))
        api.refresh()
        return report(editor, { touched: 1, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.measure',
      impact: 'reversible',
      description: t("cad.tooltable.fixed-distance-equal-division-place-equal-divisi"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        distance: { type: 'number', required: true, description: t("cad.tooltable.spacing-drawing-units-0") },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.divide")) },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        const ids = editor.measureEntity(entity.id, args.distance)
        if (ids.length === 0) throw new Error(t("cad.tooltable.this-entity-has-no-equally-divisible-length"))
        api.refresh()
        return report(editor, { touched: 1, created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.intersections',
      impact: 'read',
      description: t("cad.tooltable.find-the-intersection-point-between-the-selected"),
      execution: 'client',
      parameters: {
        ids: { type: 'array', items: { type: 'number', integer: true } },
        limit: { type: 'number', integer: true, minimum: 1, maximum: 200, description: t("cad.tooltable.maximum-number-of-intersection-points-returned-d") },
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
            ? [{ type: 'text', text: t("cad.tooltable.no-intersection") }]
            : [{ type: 'text', text: t("cad.tooltable.p0-intersection-points", { p0: String(value.count) }) + value.points.map((point) => `(${point.x}, ${point.y})`).join(t('cad.list.separator')) }],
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
      description: t("cad.tooltable.break-at-all-intersections-using-the-draft-geom"),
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
            ? [{ type: 'text', text: t("cad.tooltable.no-intersection") }]
            : [{ type: 'text', text: t("cad.commands.p0-intersection-points-break-p1-entities-into-p2", { p0: String(value.intersections), p1: String(value.touched), p2: String(value.pieces) }) }],
      },
      async execute(args) {
        const editor = requireEditor(api)
        const scope = scopedEntities(editor, args.ids)
        if (scope.length < 2) throw new Error(t("cad.commands.at-least-two-entities-are-required"))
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
            t("cad.commands.batch-request-is-not-available-p0", { p0: String(failure instanceof Error ? failure.message : String(failure)) }),
          )
        }
        const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
        const replaced = editor.applyReplacements(result.splits, t("cad.commands.break-at-intersections"))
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
      description: t("cad.tooltable.batch-pruning-the-selection-or-ids-is-the-target"),
      execution: 'client',
      parameters: { ids: { type: 'array', items: { type: 'number', integer: true } } },
      output: { schema: changeSchema({ skipped: { type: 'number', integer: true, required: true } }), render: renderChange(t("cad.commands.batch-trim")) },
      async execute(args) {
        return runBatchEdit(api, args.ids, 'trim')
      },
    }),

    defineTool({
      name: 'cad.batch_extend',
      impact: 'reversible',
      description: t("cad.tooltable.batch-extension-extend-both-ends-of-the-selected"),
      execution: 'client',
      parameters: { ids: { type: 'array', items: { type: 'number', integer: true } } },
      output: { schema: changeSchema({ skipped: { type: 'number', integer: true, required: true } }), render: renderChange(t("cad.commands.batch-extend")) },
      async execute(args) {
        return runBatchEdit(api, args.ids, 'extend')
      },
    }),

    /* ────────────────────── 图层 ────────────────────── */
    defineTool({
      name: 'cad.layers',
      impact: 'read',
      description: t("cad.tooltable.read-layer-name-number-of-entities-visibility-cu"),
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
                    description: t("cad.tooltable.layer-color-rrggbb-default-if-not-set-use-the-de"),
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
              t("cad.tooltable.current-layer-p0", { p0: String(value.currentLayer) }) +
              value.layers
                .map(
                  (layer) =>
                    `${layer.name}(${layer.count}${layer.visible ? '' : t("cad.tooltable.hide")}${
                      typeof layer.color === 'string' && layer.color !== '' ? `,${layer.color}` : ''
                    })`,
                )
                .join(t('cad.list.separator')),
          },
        ],
      },
      execute() {
        const state = api.layers?.()
        if (state === null || state === undefined) throw new Error(t("cad.tooltable.layer-state-unavailable"))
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
      description: t("cad.tooltable.create-a-new-layer-and-set-it-as-the-current-lay"),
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
      description: t("cad.tooltable.switch-the-current-layer-the-newly-created-entit"),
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
      description: t("cad.tooltable.change-the-selected-or-ids-entities-to-the-speci"),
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
      description: t("cad.tooltable.show-hide-a-layer-hidden-layers-are-not-involved"),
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
        t("cad.tooltable.set-layer-color-rrggbb-the-starting-color-of-p32") +
        t("cad.tooltable.dxf-layer-table-colleagues-who-reopen-the-same-p"),
      execution: 'client',
      parameters: {
        layer: { type: 'string', required: true, description: t("cad.commands.layer-name") },
        color: {
          type: 'string',
          required: true,
          description: t("cad.tooltable.color-rrggbb-case-insensitive-6-digit-hex"),
        },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (typeof api.setLayerColor !== 'function') {
          throw new Error(t("cad.tooltable.layer-color-not-available-drawing-viewport-not-r"))
        }
        return actionValue(api.setLayerColor(args.layer, args.color))
      },
    }),

    defineTool({
      name: 'cad.set_units',
      title: t("cad.tooltable.set-drawing-units"),
      impact: 'reversible',
      description:
        t("cad.tooltable.set-the-current-drawing-units-0-no-units-1-inche") +
        t("cad.tooltable.4-mm-5-cm-6-meter-7-kilometer-the-unit-is-drawin") +
        t("cad.tooltable.to-actually-change-units-please-redraw-explicitl"),
      execution: 'client',
      parameters: {
        units: {
          type: 'number',
          required: true,
          description: t("cad.tooltable.drawing-units-allow-p0", { p0: String(INSUNITS_ALLOWED_TEXT) }),
        },
      },
      output: {
        schema: actionSchema({
          units: {
            type: 'number',
            integer: true,
            required: true,
            description: t("cad.tooltable.drawing-unit-code-after-setting"),
          },
        }),
        render: renderAction,
      },
      execute(args) {
        const units = args.units
        if (!Number.isInteger(units)) {
          throw new Error(
            t("cad.tooltable.cad-invalid-units-units-must-be-an-integer") +
              t("cad.tooltable.received-p0-allow-p1", { p0: String(JSON.stringify(units)), p1: String(INSUNITS_ALLOWED_TEXT) }),
          )
        }
        if (!INSUNITS_VALUES.includes(units)) {
          throw new Error(
            t("cad.tooltable.cad-invalid-units-units-p0-is-not-in-the-allowed", { p0: String(units) }) +
              t("cad.tooltable.allow-p0", { p0: String(INSUNITS_ALLOWED_TEXT) }),
          )
        }
        const editor = requireEditor(api)
        const changed = editor.setUnits(units)
        if (changed) api.refresh()
        return {
          ok: true,
          message: changed
            ? t("cad.tooltable.drawing-units-have-been-set-to-p0-p1", { p0: String(units), p1: String(insunitsLabel(units)) })
            : t("cad.tooltable.the-drawing-unit-is-already-p0-p1-and-has-not-be", { p0: String(units), p1: String(insunitsLabel(units)) }),
          units,
        }
      },
    }),

    /* ────────────────────── 捕捉 / 正交 / 栅格 ────────────────────── */
    defineTool({
      name: 'cad.set_snap',
      impact: 'reversible',
      description:
        t("cad.tooltable.set-object-snapping-enabled-is-the-main-switch-t") +
        t("cad.tooltable.perpendicular-tangent-nearest-are-set-individual"),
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
          changed.push(`${key}=${args[key] ? t("cad.tooltable.on") : t("cad.tooltable.off")}`)
        }
        if (args.enabled === undefined && changed.length === 0) {
          throw new Error(t("cad.tooltable.there-are-no-snaps-to-set-give-at-least-enabled"))
        }
        return {
          ok: true,
          message: t('cad.tooltable.capture-updated-p0', {
            p0: String(
              changed.join(t('cad.list.separator')) ||
                t('cad.tooltable.master-switch-p0', {
                  p0: String(args.enabled ? t('cad.tooltable.on') : t('cad.tooltable.off')),
                }),
            ),
          }),
        }
      },
    }),

    defineTool({
      name: 'cad.set_ortho',
      impact: 'reversible',
      description: t("cad.tooltable.orthogonal-mode-f8-after-turning-on-only-move-ho"),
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
      description: t("cad.tooltable.grid-display-f7"),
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
        t("cad.tooltable.create-labels-text-linear-aligned-radius-diamete") +
        t("cad.tooltable.angular-angle-leader-lead-linear-aligned-complet") +
        t("cad.tooltable.radius-diameter-angular-currently-has-no-dxf-sub"),
      execution: 'client',
      parameters: {
        kind: {
          type: 'string',
          required: true,
          enum: ['text', 'linear', 'aligned', 'radius', 'diameter', 'angular', 'leader'],
        },
        layer: { type: 'string', description: t("cad.tooltable.label-layer-omit-and-use-the-label-layer-if-not") },
        text: { type: 'string', description: t("cad.tooltable.text-leader-text-content") },
        p1: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.linear-aligned-origin-of-first-extension-line") },
        p2: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.linear-aligned-second-extension-line-origin") },
        linePoint: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.linear-aligned-dimension-line-position") },
        center: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.radius-diameter-center") },
        radius: { type: 'number', description: t("cad.tooltable.radius-diameter-radius") },
        point: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.radius-diameter-point-on-the-circle-determines-t") },
        vertex: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.angular-vertex") },
        legA: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.angular-direction-point-of-the-first-edge") },
        legB: { type: 'array', items: { type: 'number' }, description: t("cad.tooltable.angular-direction-point-of-the-second-edge") },
        points: {
          type: 'array',
          items: { type: 'array', items: { type: 'number' } },
          description: t("cad.tooltable.leader-s-lead-point-2"),
        },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.commands.dimension")) },
      execute(args) {
        const editor = requireEditor(api)
        const layer = args.layer ?? (api.layers?.()?.layers?.some((item) => item.name === ANNOTATION_LAYER) ? ANNOTATION_LAYER : editor.inkLayer)
        const needPoint = (name, value) => {
          if (!Array.isArray(value) || value.length < 2 || !Number.isFinite(value[0]) || !Number.isFinite(value[1])) {
            throw new Error(t("cad.tooltable.p0-requires-x-y", { p0: String(name) }))
          }
          return [value[0], value[1]]
        }
        let entities
        if (args.kind === 'text') {
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error(t("cad.tooltable.when-kind-text-non-empty-text-must-be-given"))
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
          if (!(args.radius > 0)) throw new Error(t("cad.tooltable.radius-must-be-greater-than-0"))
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
            throw new Error(t("cad.tooltable.leader-requires-at-least-two-leader-points-point"))
          }
          if (typeof args.text !== 'string' || args.text.trim() === '') {
            throw new Error(t("cad.tooltable.leader-requires-non-empty-text"))
          }
          entities = buildLeader({ points: args.points, label: args.text, layer })
        }
        if (entities.length === 0) throw new Error(t("cad.tooltable.these-parameters-do-not-constitute-valid-annotat"))
        const ids = editor.addEntities(entities, t("cad.commands.dimension"))
        api.refresh()
        return report(editor, { created: ids.length, newIds: ids })
      },
    }),

    defineTool({
      name: 'cad.update_text',
      impact: 'reversible',
      description: t("cad.tooltable.modify-the-content-of-a-text-entity-can-be-undon"),
      execution: 'client',
      parameters: {
        id: { type: 'number', required: true, integer: true },
        text: { type: 'string', required: true },
      },
      output: { schema: changeSchema(), render: renderChange(t("cad.tooltable.modify-text")) },
      execute(args) {
        const editor = requireEditor(api)
        const entity = knownEntities(editor, [args.id])[0]
        if (entity.kind !== 'text') throw new Error(t("cad.tooltable.element-p0-is-not-text", { p0: String(args.id) }))
        const result = editor.setTextContent(args.id, args.text)
        if (result.changed !== true) throw new Error(result.reason ?? t("cad.tooltable.failed-to-modify-text"))
        api.refresh()
        return report(editor, { touched: 1 })
      },
    }),

    /* ────────────────────── 剪贴板 / 编组 ────────────────────── */
    defineTool({
      name: 'cad.clipboard',
      impact: 'reversible',
      description: t("cad.tooltable.clipboard-copy-to-copy-the-selection-cut-to-cut"),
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
        t("cad.tooltable.group-dxf-acad-group-create-creates-from-selecti") +
        t("cad.tooltable.the-group-is-written-to-the-dxf-dictionary-as-it"),
      execution: 'client',
      parameters: {
        action: { type: 'string', required: true, enum: ['create', 'select', 'ungroup'] },
        name: { type: 'string', description: t("cad.tooltable.group-name-automatic-numbering-when-create-is-om") },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        if (args.action === 'create') return actionValue(api.createGroup(args.name))
        if (typeof args.name !== 'string' || args.name === '') {
          throw new Error(t("cad.tooltable.select-ungroup-requires-name"))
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
        t("cad.tooltable.read-layouts-and-viewports-current-space-layout"),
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
              t("cad.tooltable.current-space-p0-layout", { p0: String(value.spaceName) }) +
              (value.layouts.length === 0
                ? t("cad.tooltable.none")
                : value.layouts
                    .map((layout) => t("cad.tooltable.p0-p1-viewport", { p0: String(layout.name), p1: String(layout.viewports.length) }))
                    .join(t('cad.list.separator'))),
          },
        ],
      },
      execute() {
        const state = api.layoutState?.()
        if (state === null || state === undefined) throw new Error(t("cad.tooltable.layout-status-is-unavailable"))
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
      description: t("cad.tooltable.create-a-new-layout-page-automatically-with-a-vi"),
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
      description: t("cad.tooltable.rename-the-layout-change-the-current-layout-when"),
      execution: 'client',
      parameters: {
        name: { type: 'string', required: true },
        layoutId: { type: 'string' },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const state = api.layoutState?.()
        const id = args.layoutId ?? state?.layout?.id
        if (typeof id !== 'string') throw new Error(t("cad.tooltable.currently-not-in-layout-space-layoutid-needs-to"))
        return actionValue(api.renameLayout?.(id, args.name))
      },
    }),

    defineTool({
      name: 'cad.delete_layout',
      impact: 'reversible',
      description: t("cad.tooltable.deletes-the-layout-not-recoverable-the-layout-is"),
      execution: 'client',
      parameters: { layoutId: { type: 'string' } },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const state = api.layoutState?.()
        const id = args.layoutId ?? state?.layout?.id
        if (typeof id !== 'string') throw new Error(t("cad.tooltable.currently-not-in-layout-space-layoutid-needs-to"))
        return actionValue(api.deleteLayout?.(id))
      },
    }),

    defineTool({
      name: 'cad.create_viewport',
      impact: 'reversible',
      description: t("cad.tooltable.create-a-new-viewport-in-the-current-layout-defa"),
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
        t("cad.tooltable.change-the-viewport-rectangle-scale-drawing-unit"),
      execution: 'client',
      parameters: {
        id: { type: 'number', integer: true },
        x: { type: 'number' },
        y: { type: 'number' },
        width: { type: 'number' },
        height: { type: 'number' },
        scale: { type: 'string', description: t("cad.tooltable.1-100-or-0-01") },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const patch = {}
        for (const key of ['x', 'y', 'width', 'height']) {
          if (args[key] !== undefined) patch[key] = args[key]
        }
        if (args.scale !== undefined) patch.scaleText = args.scale
        if (Object.keys(patch).length === 0) throw new Error(t("cad.tooltable.there-are-no-fields-to-modify"))
        return actionValue(api.updateViewport?.(args.id, patch))
      },
    }),

    defineTool({
      name: 'cad.delete_viewport',
      impact: 'reversible',
      description: t("cad.tooltable.delete-the-viewport-delete-the-selected-viewport"),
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
      description: t("cad.tooltable.switch-model-space-layout-space-when-space-layou"),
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
        return actionValue(api.createLayout?.(t("cad.tooltable.layout1")))
      },
    }),

    /* ────────────────────── 块（BLOCK / INSERT） ────────────────────── */
    defineTool({
      name: 'cad.blocks',
      impact: 'read',
      description:
        t("cad.tooltable.read-block-definition-dxf-blocks-name-number-of") +
        t("cad.tooltable.anonymous-blocks-marked-filled-products-such-as"),
      execution: 'client',
      parameters: {
        includeAnonymous: { type: 'boolean', description: t("cad.tooltable.whether-to-include-anonymous-blocks-default-fals") },
        query: { type: 'string', description: t("cad.tooltable.filter-by-name-description-substring-case-insens") },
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
                ? t("cad.tooltable.no-matching-block-definition-yet")
                : t("cad.tooltable.block-definitions-p0", { p0: String(value.blocks.length) }) +
                  value.blocks
                    .map(
                      (block) =>
                        t("cad.tooltable.p0-p1-entity-p2-insertions", { p0: String(block.name), p1: String(block.entityCount), p2: String(block.insertCount) }) +
                        `${block.referenced ? t("cad.tooltable.referenced") : t("cad.tooltable.not-referenced")}${block.anonymous ? t("cad.tooltable.anonymous") : ''}${t('cad.list.close-paren')}`,
                    )
                    .join(t('cad.list.separator')),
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
        t("cad.tooltable.block-management-actions-one-call-one-undo-step") +
        t("cad.tooltable.gives-readable-rejection-when-referenced-redefin") +
        t("cad.tooltable.clean-up-unreferenced-anonymous-blocks-select-in") +
        t("cad.tooltable.save-edit-saves-the-definition-and-refreshes-all"),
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
          description: t("cad.tooltable.block-management-action-to-perform"),
        },
        name: { type: 'string', description: t("cad.tooltable.block-name-for-rename-delete-redefine-select-ins") },
        nextName: { type: 'string', description: t("cad.tooltable.new-block-name-for-rename") },
        insertId: {
          type: 'number',
          integer: true,
          description: t("cad.tooltable.block-insertion-entity-id-used-by-set-attribute"),
        },
        tag: { type: 'string', description: t("cad.tooltable.attribute-tag-for-set-attribute") },
        value: { type: 'string', description: t("cad.tooltable.new-value-of-attribute-used-for-set-attribute-em") },
      },
      output: { schema: actionSchema(), render: renderAction },
      execute(args) {
        const need = (field, label) => {
          if (typeof args[field] !== 'string' || args[field] === '') {
            throw new Error(t("cad.tooltable.p0-requires-p1-p2", { p0: String(args.action), p1: String(field), p2: String(label) }))
          }
          return args[field]
        }
        let result
        switch (args.action) {
          case 'rename':
            result = api.renameBlock?.(need('name', t("cad.commands.block-name")), need('nextName', t("cad.tooltable.new-block-name")))
            break
          case 'delete':
            result = api.deleteBlock?.(need('name', t("cad.commands.block-name")))
            break
          case 'redefine':
            result = api.redefineBlock?.(need('name', t("cad.commands.block-name")))
            break
          case 'purge_anonymous':
            result = api.purgeAnonymousBlocks?.()
            break
          case 'select_inserts':
            result = api.selectBlockInserts?.(need('name', t("cad.commands.block-name")))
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
                throw new Error(t("cad.tooltable.set-attribute-requires-insertid-or-only-one-bloc"))
              }
              insertId = selected[0].id
            }
            result = api.setInsertAttributeValue?.(
              insertId,
              need('tag', t("cad.tooltable.attribute-tag")),
              typeof args.value === 'string' ? args.value : '',
            )
            break
          }
          default:
            throw new Error(t("cad.tooltable.unknown-block-management-action-p0", { p0: String(String(args.action)) }))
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
        t("cad.tooltable.enter-block-editing-the-block-definition-is-disp") +
        t("cad.tooltable.when-block-is-omitted-the-currently-selected-blo") +
        t("cad.tooltable.enter-without-writing-the-document-use-cad-save"),
      execution: 'client',
      parameters: {
        block: { type: 'string', description: t("cad.tooltable.name-of-block-to-edit-omitted-currently-selected") },
      },
      output: {
        schema: actionSchema({
          editingBlock: { type: 'string', description: t("cad.tooltable.the-name-of-the-block-being-edited") },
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
          message: checked.message ?? t("cad.tooltable.entered-block-editing"),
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
        t("cad.tooltable.save-the-current-block-edit-write-the-isolated-e") +
        t("cad.tooltable.reject-when-not-currently-in-block-editing-mode"),
      execution: 'client',
      parameters: {},
      output: {
        schema: actionSchema({
          entityCount: { type: 'number', integer: true, description: t("cad.tooltable.the-number-of-entities-in-the-block-definition-a") },
        }),
        render: renderAction,
      },
      execute() {
        const checked = requireOk(api.saveBlockEdit?.())
        api.refresh?.()
        return {
          ok: true,
          message: checked.message ?? t("cad.tooltable.saved-block-edit"),
          ...(Number.isInteger(checked.entityCount) ? { entityCount: checked.entityCount } : {}),
        }
      },
    }),

    defineTool({
      name: 'cad.cancel_block_edit',
      impact: 'read',
      description:
        t("cad.tooltable.cancel-current-block-editing-discard-the-changes") +
        t("cad.tooltable.reject-when-not-currently-in-block-editing-mode"),
      execution: 'client',
      parameters: {},
      output: { schema: actionSchema(), render: renderAction },
      execute() {
        const checked = requireOk(api.cancelBlockEdit?.())
        api.refresh?.()
        return { ok: true, message: checked.message ?? t("cad.tooltable.block-edit-cancelled") }
      },
    }),

    defineTool({
      name: 'cad.block_create',
      impact: 'reversible',
      description:
        t("cad.tooltable.define-the-selected-entities-into-blocks-dxf-blo") +
        t("cad.tooltable.automatically-number-when-the-block-name-is-omit"),
      execution: 'client',
      parameters: { name: { type: 'string', description: t("cad.tooltable.block-name-omit-automatic-numbering") } },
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
        t("cad.tooltable.insert-a-block-definition-real-dxf-insert-with-b") +
        t("cad.tooltable.if-the-block-does-not-exist-a-list-of-existing-b"),
      execution: 'client',
      parameters: {
        name: { type: 'string', required: true, description: t("cad.tooltable.block-definition-name") },
        x: { type: 'number', required: true, description: t("cad.tooltable.insertion-point-x-model-coordinates") },
        y: { type: 'number', required: true, description: t("cad.tooltable.insertion-point-y-model-coordinates") },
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
      description: t("cad.tooltable.explode-selected-block-insertion-expand-the-enti"),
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
        t("cad.tooltable.export-layout-write-the-current-drawing-includin") +
        t("cad.tooltable.layouts-and-viewports-are-real-dxf-objects-not-s"),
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
        t("cad.tooltable.attach-external-references-read-a-real-dxf-from"),
      execution: 'client',
      parameters: { name: { type: 'string', required: true, description: t("cad.tooltable.dxf-file-name-in-drawing-directory") } },
      output: { schema: actionSchema(), render: renderAction },
      async execute(args) {
        return actionValue(await api.attachXref?.(args.name))
      },
    }),

    defineTool({
      name: 'cad.xref_list',
      impact: 'read',
      description: t("cad.tooltable.lists-attached-external-references-path-number-o"),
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
            ? [{ type: 'text', text: t("cad.tooltable.no-external-references-yet") }]
            : [
                {
                  type: 'text',
                  text: value.xrefs
                    .map((ref) => `${ref.name}(${ref.entityCount}${ref.missing ? t("cad.tooltable.missing") : ref.visible ? '' : t("cad.tooltable.unload")})`)
                    .join(t('cad.list.separator')),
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
      description: t("cad.tooltable.reload-external-references-reread-disk-files-rel"),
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
      description: t("cad.tooltable.unload-external-references-session-level-only-hi"),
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
      description: t("cad.tooltable.removes-xref-records-does-not-delete-disk-files"),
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
        t("cad.tooltable.bind-external-references-turn-the-reference-enti"),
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
        t("cad.tooltable.open-a-dxf-from-the-drawing-catalog-and-replace") +
        t("cad.tooltable.the-file-name-is-relative-to-the-drawing-directo"),
      execution: 'client',
      parameters: { name: { type: 'string', required: true } },
      output: {
        schema: actionSchema({ path: { type: 'string', description: t("cad.tooltable.true-absolute-path") } }),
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
        t("cad.tooltable.save-to-current-file-real-dxf-path-the-current-d"),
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
      description: t("cad.tooltable.save-as-write-to-the-drawing-directory-real-abso"),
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
  if (scope.length === 0) throw new Error(t("cad.tooltable.please-select-the-entities-to-be-processed-first"))
  if (boundaries.length === 0) throw new Error(t("cad.commands.there-are-no-entities-outside-the-selection-that"))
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
      t("cad.tooltable.p0-is-not-available", { p0: String(kind === 'trim' ? t("cad.commands.batch-trim") : t("cad.commands.batch-extend")) }) +
        `${failure instanceof Error ? failure.message : String(failure)}`,
    )
  }
  const pieces = result.splits.reduce((sum, split) => sum + split.pieces.length, 0)
  const replaced = editor.applyReplacements(result.splits, kind === 'trim' ? t("cad.commands.batch-trim") : t("cad.commands.batch-extend"))
  api.refresh()
  return report(editor, {
    touched: replaced,
    created: Math.max(pieces - replaced, 0),
    skipped: result.skipped ?? 0,
  })
}
