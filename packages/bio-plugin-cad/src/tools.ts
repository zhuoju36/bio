/**
 * CAD 提供给**工具调用方**的能力表（ADR-0016）。
 *
 * 三件事决定了这里的写法：
 *
 * 1. **工具是能力，不是按钮。** `cad.trim` 回答"对这批 id 做修剪"，
 *    不回答"按下修剪键之后该点哪里"。后者属于客户端交互，不属于能力表。
 * 2. **一切以 id 说话。** 模型看不见画布，只能引用 id；因此每个查找失败
 *    都要在错误里附上"当前可用什么"，否则它没法自我修正。
 * 3. **返回值是规范值 + 一句人话。** 规范值给脚本/程序看，`render` 给模型看。
 *
 * 这里**不含几何**：修剪、打断、延伸的语义全在 `draft-geom`。
 * 这份表只做参数整形、id 解析与结果归纳。
 */

import { defineTool } from '@building-in-one/bio-sdk'
import type { ToolContent, ToolDescriptor } from '@building-in-one/bio-sdk'
import type {
  DraftBreakResult,
  DraftDocument,
  DraftEntity,
  DraftGeometryEntity,
  DraftIntersectionResult,
  DraftSaveInput,
  DraftSplitResult,
  EntityKind,
} from '@building-in-one/bio-draft'

import { entityBBox } from './drawings.ts'
import type { DrawingEntityInput, DrawingRecord, DrawingStore } from './drawings.ts'

/* ────────────────────────────── 依赖 ────────────────────────────── */

/**
 * 几何内核的最小子集。
 *
 * 刻意写成结构类型而不是 `CadService`：测试可以给替身，
 * 也防止工具层顺手用上"编辑器才有"的能力。
 */
export interface CadGeometry {
  intersections(entities: readonly DraftGeometryEntity[]): DraftIntersectionResult
  breakAtIntersections(entities: readonly DraftGeometryEntity[]): DraftBreakResult
  trimOuter(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
  extendEnds(
    targets: readonly DraftGeometryEntity[],
    boundaries: readonly DraftGeometryEntity[],
  ): DraftSplitResult
}

/**
 * 文件进出。
 *
 * **路径策略不在这里。** 这里只按给的路径读写；是否允许这个路径
 * 属于策略层（ADR-0016 §二）。接入模型前，宿主必须先加目录白名单。
 */
export interface CadFiles {
  open(bytes: Uint8Array, format?: 'auto' | 'dxf' | 'dwg'): Promise<DraftDocument>
  save(input: DraftSaveInput): Promise<Uint8Array>
  read(path: string): Promise<Uint8Array>
  write(path: string, bytes: Uint8Array): Promise<void>
}

/** 组装 CAD 工具表的依赖。 */
export interface CadToolDeps {
  readonly store: DrawingStore
  readonly geometry: CadGeometry
  /**
   * 文件进出。**缺省时 `open_dxf` / `save_dxf` 不注册**——
   * 如实报告能力，而不是注册了再在调用时报错。
   */
  readonly files?: CadFiles
}

/* ────────────────────────────── 常量 ────────────────────────────── */

/** 可创建的图元种类（不含 `other`：那种图元参与不了任何几何运算）。 */
const CREATABLE_KINDS = ['line', 'circle', 'arc', 'polyline', 'point', 'text'] as const

/**
 * 可查询的图元种类。
 *
 * 含 `other`（读进来的图纸里会有它），也含 P6.2 的三种**面来源**
 * （`polyline3d` / `face3d` / `hatch`）、P317 的块/标注/视口
 * （`insert` / `dimension` / `viewport`）与 P326 的曲线（`ellipse` / `spline`）：
 * 它们不能由 `create_entity` 造出来（`CREATABLE_KINDS` 只有带二维 `points`
 * 的六种），但打开真实图纸后**确实存在**——查询工具不能对一个契约里已登记的
 * kind 报"未知种类"。
 */
const ALL_KINDS = [
  ...CREATABLE_KINDS,
  'mtext',
  'polyline3d',
  'face3d',
  'hatch',
  'insert',
  'dimension',
  'viewport',
  'ellipse',
  'spline',
  'other',
] as const

/** `query` 默认与上限。上限存在的意义是保护上下文，不是性能。 */
const DEFAULT_LIMIT = 50
const MAX_LIMIT = 200

/** 单次结果里最多列出的交点 / id 数。 */
const LIST_CAP = 200

const DRAWING_ID = {
  type: 'string',
  required: true,
  description: '图纸 id（由 create_drawing / open_dxf 返回，如 d1）',
} as const

const ENTITY_IDS = {
  type: 'array',
  items: { type: 'number', integer: true },
  description: '图元 id 列表；省略表示整张图。id 不存在的图元会让调用直接失败并列出可用范围',
} as const

const DRY_RUN = {
  type: 'boolean',
  description: '只算不提交：返回会删几个、会新增几段，但不改动图纸，也不分配新 id',
} as const

/** 新建图元的形状。 */
const ENTITY_SPEC = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', required: true, enum: CREATABLE_KINDS, description: '图元种类' },
    layer: { type: 'string', required: true, description: '图层名' },
    points: {
      type: 'array',
      required: true,
      items: { type: 'number' },
      description:
        '扁平世界坐标：line=[x0,y0,x1,y1]；circle=[cx,cy,r]；arc=[cx,cy,r,起始弧度,结束弧度]；polyline=[x0,y0,…]；point/text=[x,y]',
    },
    text: { type: 'string', description: '文字内容（仅 text 有意义）' },
  },
} as const

/**
 * 改动类工具共有的输出字段。
 *
 * 写成 `as const` 的常量而不是返回 `ValueSpec` 的工厂函数：
 * 一旦标注成 `ValueSpec`，`InferOutput` 只能看到那个联合类型，
 * `render` 里的 `value` 就退化成"字符串 | 数字 | 数组…"的大联合。
 * 保字面量，才能保住 `value.changed` 这种字段访问。
 */
const CHANGE_FIELDS = {
  changed: { type: 'boolean', required: true, description: '图纸是否真的被改动' },
  removed: { type: 'number', integer: true, required: true, description: '被替换掉的源图元数' },
  created: {
    type: 'number',
    integer: true,
    required: true,
    description: '新增的段数（第一段沿用原 id，不计入）',
  },
  skipped: { type: 'number', integer: true, required: true, description: '没被处理的图元数' },
  version: { type: 'number', integer: true, required: true, description: '改动后的图纸版本号' },
  newIds: {
    type: 'array',
    items: { type: 'number' },
    description: `新增段的 id（dryRun 或未新增时省略，最多列 ${LIST_CAP} 个）`,
  },
} as const

/** 改动结果 → 一句人话。 */
function describeChange(
  verb: string,
  value: {
    changed: boolean
    removed: number
    created: number
    skipped: number
    version: number
  },
): readonly ToolContent[] {
  if (!value.changed) {
    return [
      {
        type: 'text',
        text:
          value.skipped > 0
            ? `没有可${verb}的图元（跳过 ${value.skipped} 个）`
            : `没有可${verb}的图元`,
      },
    ]
  }
  const skipped = value.skipped > 0 ? `，跳过 ${value.skipped} 个` : ''
  return [{ type: 'text', text: `已${verb} ${value.removed} 个，新增 ${value.created} 段${skipped}` }]
}

/* ────────────────────────────── 解析 ────────────────────────────── */

/** 取图元；id 不存在时抛错并给出可用范围（模型据此自我修正）。 */
function pickEntities(
  record: DrawingRecord,
  ids: readonly number[] | undefined,
): DraftGeometryEntity[] {
  if (ids === undefined || ids.length === 0) return [...record.entities]

  const byId = new Map(record.entities.map((entity) => [entity.id, entity]))
  const picked: DraftGeometryEntity[] = []
  const missing: number[] = []
  for (const id of ids) {
    const entity = byId.get(id)
    if (entity === undefined) missing.push(id)
    else picked.push(entity)
  }
  if (missing.length > 0) {
    const known = record.entities.map((entity) => entity.id)
    const range =
      known.length === 0
        ? '这张图目前没有图元'
        : `现有 id 范围 ${Math.min(...known)}–${Math.max(...known)}（共 ${known.length} 个）`
    throw new Error(`图元不存在：${missing.join('、')}。图纸 ${record.id} ${range}`)
  }
  return picked
}

/** 边界 = 图纸里除目标之外的全部图元（与客户端"没选边界就用全部"一致）。 */
function boundariesOf(
  record: DrawingRecord,
  targets: readonly DraftGeometryEntity[],
): DraftGeometryEntity[] {
  const targetIds = new Set(targets.map((entity) => entity.id))
  return record.entities.filter((entity) => !targetIds.has(entity.id))
}

/** 是否落在查询包围盒内（与 `DraftQuery.bbox` 同一套粗筛语义）。 */
function inBBox(entity: DraftGeometryEntity, bbox: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  const box = entityBBox(entity)
  if (box === null) return false
  return box.minX <= bbox.maxX && box.maxX >= bbox.minX && box.minY <= bbox.maxY && box.maxY >= bbox.minY
}

function toEntityInput(entity: DraftEntity): DrawingEntityInput {
  return {
    kind: entity.kind,
    rawType: entity.rawType,
    layer: entity.layer,
    points: entity.points,
    ...(entity.text === undefined ? {} : { text: entity.text }),
  }
}

/* ────────────────────────────── 各工具 ────────────────────────────── */

function createDrawingTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.create_drawing',
    impact: 'reversible',
    description:
      '新建一张无头图纸，可同时填入图元。返回的 drawingId 是后续所有工具引用这张图的唯一凭据。' +
      '坐标为世界坐标（与你的图纸单位一致）。省略 entities 得到空图。',
    parameters: {
      name: { type: 'string', description: '图纸名，便于人识别；省略则自动编号' },
      layers: {
        type: 'array',
        items: { type: 'string' },
        description: '图层名列表；省略时由图元图层推断，并自动包含 "0"',
      },
      entities: { type: 'array', items: ENTITY_SPEC, description: '初始图元；省略则是空图' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          drawingId: { type: 'string', required: true },
          entities: { type: 'number', integer: true, required: true },
          layers: { type: 'number', integer: true, required: true },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `已建图纸 ${value.drawingId}：${value.entities} 个图元、${value.layers} 个图层` },
      ],
    },
    execute(args) {
      const record = deps.store.create({
        ...(args.name === undefined ? {} : { name: args.name }),
        ...(args.layers === undefined ? {} : { layers: args.layers }),
        entities: (args.entities ?? []).map((entity) => ({
          kind: entity.kind as EntityKind,
          layer: entity.layer,
          points: entity.points,
          ...(entity.text === undefined ? {} : { text: entity.text }),
        })),
      })
      return {
        drawingId: record.id,
        entities: record.entities.length,
        layers: record.layers.length,
      }
    },
  })
}

function listDrawingsTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.list_drawings',
    impact: 'read',
    description: '列出当前打开的所有无头图纸（id、名称、图元数、版本号）。不知道 drawingId 时先调这个。',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        properties: {
          drawings: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', required: true },
                name: { type: 'string', required: true },
                entities: { type: 'number', integer: true, required: true },
                version: { type: 'number', integer: true, required: true },
              },
            },
          },
        },
      },
      render: (_args, value) =>
        value.drawings.length === 0
          ? [{ type: 'text', text: '当前没有打开任何图纸' }]
          : [
              {
                type: 'text',
                text: value.drawings
                  .map((drawing) => `${drawing.id}「${drawing.name}」${drawing.entities} 个图元`)
                  .join('；'),
              },
            ],
    },
    execute() {
      return {
        drawings: deps.store.list().map((drawing) => ({
          id: drawing.id,
          name: drawing.name,
          entities: drawing.entities,
          version: drawing.version,
        })),
      }
    },
  })
}

function describeDrawingTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.describe_drawing',
    impact: 'read',
    description:
      '看一张图的全貌：图元总数、包围盒、各图层与各图元种类的数量。' +
      '比 query 便宜得多，**先用它决定要不要继续查具体图元**。',
    parameters: {
      drawingId: DRAWING_ID,
      topLayers: { type: 'number', integer: true, minimum: 1, maximum: 100, description: '最多列出几个图层，按图元数降序；缺省 20' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          id: { type: 'string', required: true },
          name: { type: 'string', required: true },
          version: { type: 'number', integer: true, required: true },
          entities: { type: 'number', integer: true, required: true },
          bbox: {
            type: 'object',
            description: '整张图的包围盒；空图为省略',
            properties: {
              minX: { type: 'number', required: true },
              minY: { type: 'number', required: true },
              maxX: { type: 'number', required: true },
              maxY: { type: 'number', required: true },
            },
          },
          layers: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                layer: { type: 'string', required: true },
                count: { type: 'number', integer: true, required: true },
              },
            },
          },
          layersTotal: {
            type: 'number',
            integer: true,
            required: true,
            description: '图层表里的图层总数（含没有图元的空图层）',
          },
          kinds: {
            type: 'array',
            required: true,
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', required: true },
                count: { type: 'number', integer: true, required: true },
              },
            },
          },
        },
      },
      render: (_args, value) => {
        const layers = value.layers.map((item) => `${item.layer}(${item.count})`).join('、')
        const kinds = value.kinds.map((item) => `${item.kind}(${item.count})`).join('、')
        return [
          {
            type: 'text',
            text: `${value.id}「${value.name}」v${value.version}：${value.entities} 个图元；图层 ${layers || '（无）'}；种类 ${kinds || '（无）'}`,
          },
        ]
      },
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const limit = args.topLayers ?? 20

      const layerCount = new Map<string, number>()
      const kindCount = new Map<string, number>()
      for (const entity of record.entities) {
        layerCount.set(entity.layer, (layerCount.get(entity.layer) ?? 0) + 1)
        kindCount.set(entity.kind, (kindCount.get(entity.kind) ?? 0) + 1)
      }

      const layers = [...layerCount.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([layer, count]) => ({ layer, count }))
      const kinds = [...kindCount.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([kind, count]) => ({ kind, count }))

      return {
        id: record.id,
        name: record.name,
        version: record.version,
        entities: record.entities.length,
        ...(record.bbox === null ? {} : { bbox: record.bbox }),
        layers: layers.slice(0, limit),
        layersTotal: record.layers.length,
        kinds,
      }
    },
  })
}

function queryTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.query',
    impact: 'read',
    description:
      '按图层 / 种类 / 包围盒筛选图元，分页返回 id 与坐标。' +
      '返回 total 与 returned：两者不等说明还有下一页，用 offset 继续。' +
      '想拿全部图元时先看 describe_drawing，别一次拉整张图。',
    parameters: {
      drawingId: DRAWING_ID,
      layers: { type: 'array', items: { type: 'string' }, description: '限定图层（精确匹配）' },
      kinds: { type: 'array', items: { type: 'string', enum: ALL_KINDS }, description: '限定图元种类' },
      bbox: {
        type: 'object',
        additionalProperties: false,
        description: '限定矩形范围（粗筛：图元自身的包围盒与之相交即算命中）',
        properties: {
          minX: { type: 'number', required: true },
          minY: { type: 'number', required: true },
          maxX: { type: 'number', required: true },
          maxY: { type: 'number', required: true },
        },
      },
      limit: { type: 'number', integer: true, minimum: 1, maximum: MAX_LIMIT, description: `本页最多返回几个，缺省 ${DEFAULT_LIMIT}，上限 ${MAX_LIMIT}` },
      offset: { type: 'number', integer: true, minimum: 0, description: '跳过前几个，缺省 0' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          total: { type: 'number', integer: true, required: true, description: '命中总数' },
          returned: { type: 'number', integer: true, required: true, description: '本页返回数' },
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
                text: `命中 ${value.total} 个，本页 ${value.returned} 个（offset ${value.offset}），图纸版本 v${value.version}`,
              },
            ],
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const layers = args.layers === undefined ? undefined : new Set(args.layers)
      const kinds = args.kinds === undefined ? undefined : new Set(args.kinds)
      const bbox = args.bbox

      const matched = record.entities.filter((entity) => {
        if (layers !== undefined && !layers.has(entity.layer)) return false
        if (kinds !== undefined && !kinds.has(entity.kind)) return false
        if (bbox !== undefined && !inBBox(entity, bbox)) return false
        return true
      })

      const limit = Math.min(args.limit ?? DEFAULT_LIMIT, MAX_LIMIT)
      const offset = args.offset ?? 0
      const page = matched.slice(offset, offset + limit)

      return {
        total: matched.length,
        returned: page.length,
        offset,
        version: record.version,
        entities: page.map((entity) => ({
          id: entity.id,
          kind: entity.kind,
          layer: entity.layer,
          points: entity.points,
        })),
      }
    },
  })
}

function intersectionsTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.intersections',
    impact: 'read',
    description:
      '只求交、不改图：返回交点坐标以及参与的两个图元 id。' +
      '想知道"这些线在哪里交叉"或"交叉几次"用它；要真的在交点处断开用 cad.break_at_intersections。',
    parameters: {
      drawingId: DRAWING_ID,
      ids: ENTITY_IDS,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          count: { type: 'number', integer: true, required: true, description: '去重后的交点数' },
          returned: { type: 'number', integer: true, required: true },
          truncated: { type: 'boolean', required: true, description: '是否因上限被截断' },
          testedPairs: { type: 'number', integer: true, required: true, description: '剪枝后实际精确求交的图元对数' },
          skipped: { type: 'number', integer: true, required: true, description: '没有可求交几何的图元数' },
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
          ? [{ type: 'text', text: `没有交点（跳过 ${value.skipped} 个无几何图元）` }]
          : [
              {
                type: 'text',
                text: `找到 ${value.count} 个交点${value.truncated ? `（只列前 ${value.returned} 个）` : ''}`,
              },
            ],
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const entities = pickEntities(record, args.ids)
      const result = deps.geometry.intersections(entities)
      const points = result.points.slice(0, LIST_CAP)
      return {
        count: result.points.length,
        returned: points.length,
        truncated: result.points.length > points.length,
        testedPairs: result.testedPairs,
        skipped: result.skipped,
        points: points.map((point) => ({ x: point.x, y: point.y, a: point.a, b: point.b })),
      }
    },
  })
}

/** 打断 / 修剪 / 延伸共用的收尾：dryRun 只报数，否则落盘。 */
function commitSplits(
  deps: CadToolDeps,
  drawingId: string,
  splits: DraftSplitResult['splits'],
  skipped: number,
  dryRun: boolean,
) {
  const record = deps.store.require(drawingId)
  const removed = splits.length
  const created = splits.reduce((sum, split) => sum + Math.max(0, split.pieces.length - 1), 0)

  if (dryRun) {
    return {
      changed: false,
      removed,
      created,
      skipped,
      version: record.version,
    }
  }

  const applied = deps.store.applySplits(drawingId, splits)
  return {
    changed: applied.removed > 0,
    removed: applied.removed,
    created: applied.created,
    skipped,
    version: applied.version,
    ...(applied.newIds.length === 0 ? {} : { newIds: applied.newIds.slice(0, LIST_CAP) }),
  }
}

function breakAtIntersectionsTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.break_at_intersections',
    impact: 'reversible',
    description:
      '在交点处把图元切断（批量打断）。给 ids 时只在这些图元之间求交并切断，省略则整张图两两求交。' +
      '第一段沿用原 id，其余段分配新 id 并在 newIds 里返回。' +
      '**先用 dryRun 看一眼会切成几段**，再决定是否提交。',
    parameters: {
      drawingId: DRAWING_ID,
      ids: ENTITY_IDS,
      dryRun: DRY_RUN,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ...CHANGE_FIELDS,
          intersections: {
            type: 'number',
            integer: true,
            required: true,
            description: '去重后的交点数',
          },
        },
      },
      render: (_args, value) =>
        value.changed || value.created > 0
          ? [
              {
                type: 'text',
                text: `在 ${value.intersections} 个交点处打断，替换 ${value.removed} 个、新增 ${value.created} 段${value.skipped > 0 ? `，跳过 ${value.skipped} 个` : ''}`,
              },
            ]
          : describeChange('打断', value),
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const entities = pickEntities(record, args.ids)
      const result = deps.geometry.breakAtIntersections(entities)
      const base = commitSplits(
        deps,
        args.drawingId,
        result.splits,
        result.skipped,
        args.dryRun ?? false,
      )
      return { ...base, intersections: result.intersections }
    },
  })
}

function trimTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.trim',
    impact: 'reversible',
    description:
      '批量修剪：剪掉每个目标图元两端伸出边界的部分，只保留最外侧两个交点之间的一段。' +
      'targets 必填（要剪的图元）；boundaries 省略时用整张图里除目标之外的全部图元。' +
      '交点少于两个的目标会被跳过（只切一刀时该留哪边没有唯一答案）。',
    parameters: {
      drawingId: DRAWING_ID,
      targets: {
        type: 'array',
        items: { type: 'number', integer: true },
        required: true,
        description: '要修剪的图元 id',
      },
      boundaries: {
        type: 'array',
        items: { type: 'number', integer: true },
        description: '边界图元 id；省略表示用除目标外的全部图元',
      },
      dryRun: DRY_RUN,
    },
    output: {
      schema: { type: 'object', properties: { ...CHANGE_FIELDS } },
      render: (_args, value) => describeChange('修剪', value),
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const targets = pickEntities(record, args.targets)
      const boundaries =
        args.boundaries === undefined
          ? boundariesOf(record, targets)
          : pickEntities(record, args.boundaries)
      const result = deps.geometry.trimOuter(targets, boundaries)
      return commitSplits(
        deps,
        args.drawingId,
        result.splits,
        result.skipped,
        args.dryRun ?? false,
      )
    },
  })
}

function extendTool(deps: CadToolDeps): ToolDescriptor {
  return defineTool({
    name: 'cad.extend',
    impact: 'reversible',
    description:
      '批量延伸：把每个目标图元的两端延伸到最近的边界上。' +
      '两条边界之间足够近时两端会同时延伸，把目标"接"到两边。' +
      '圆没有端点会被跳过；没有边界的端保持不动。',
    parameters: {
      drawingId: DRAWING_ID,
      targets: {
        type: 'array',
        items: { type: 'number', integer: true },
        required: true,
        description: '要延伸的图元 id',
      },
      boundaries: {
        type: 'array',
        items: { type: 'number', integer: true },
        description: '边界图元 id；省略表示用除目标外的全部图元',
      },
      dryRun: DRY_RUN,
    },
    output: {
      schema: { type: 'object', properties: { ...CHANGE_FIELDS } },
      render: (_args, value) => describeChange('延伸', value),
    },
    execute(args) {
      const record = deps.store.require(args.drawingId)
      const targets = pickEntities(record, args.targets)
      const boundaries =
        args.boundaries === undefined
          ? boundariesOf(record, targets)
          : pickEntities(record, args.boundaries)
      const result = deps.geometry.extendEnds(targets, boundaries)
      return commitSplits(
        deps,
        args.drawingId,
        result.splits,
        result.skipped,
        args.dryRun ?? false,
      )
    },
  })
}

function openDxfTool(deps: CadToolDeps & { readonly files: CadFiles }): ToolDescriptor {
  return defineTool({
    name: 'cad.open_dxf',
    impact: 'reversible',
    description:
      '读取磁盘上的 DXF/DWG，成为一张无头图纸。返回值里的 skipped 是后端无法解析的图元数——' +
      '**它不为零时必须如实告诉用户**，否则会被误认为"图读全了"。',
    parameters: {
      path: { type: 'string', required: true, description: '图纸文件路径' },
      format: {
        type: 'string',
        enum: ['auto', 'dxf', 'dwg'] as const,
        description: '文件格式；缺省 auto（按内容判断）',
      },
      name: { type: 'string', description: '图纸名；缺省用路径' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          drawingId: { type: 'string', required: true },
          format: { type: 'string', required: true },
          layers: { type: 'number', integer: true, required: true },
          entities: { type: 'number', integer: true, required: true },
          skipped: { type: 'number', integer: true, required: true },
        },
      },
      render: (_args, value) => [
        {
          type: 'text',
          text: `已打开 ${value.drawingId}（${value.format}）：${value.entities} 个图元、${value.layers} 个图层${value.skipped > 0 ? `；**有 ${value.skipped} 个图元无法解析，已被跳过**` : ''}`,
        },
      ],
    },
    execute(args) {
      const { files, store } = deps
      return (async () => {
        const bytes = await files.read(args.path)
        const document = await files.open(bytes, args.format ?? 'auto')
        const record = store.create({
          name: args.name ?? args.path,
          layers: document.layers,
          // P325：图层颜色是图纸数据，无头打开也不能丢（save_dxf 会写回）。
          layerColors: document.layerColors,
          // 阶段 2：图纸单位同样随 open → save 保留，不能把用户的 $INSUNITS 丢掉。
          ...(document.insunits === undefined ? {} : { insunits: document.insunits }),
          entities: document.entities().map(toEntityInput),
        })
        return {
          drawingId: record.id,
          format: document.format,
          layers: record.layers.length,
          entities: record.entities.length,
          skipped: document.skipped,
        }
      })()
    },
  })
}

function saveDxfTool(deps: CadToolDeps & { readonly files: CadFiles }): ToolDescriptor {
  return defineTool({
    name: 'cad.save_dxf',
    impact: 'irreversible',
    description:
      '把一张无头图纸写成 DXF 文件。写出前请确认用户要写到哪个路径——' +
      '覆盖同名文件不会征求第二次确认。',
    parameters: {
      drawingId: DRAWING_ID,
      path: { type: 'string', required: true, description: '输出文件路径（建议 .dxf）' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          path: { type: 'string', required: true },
          bytes: { type: 'number', integer: true, required: true },
          entities: { type: 'number', integer: true, required: true },
          version: { type: 'number', integer: true, required: true },
        },
      },
      render: (_args, value) => [
        { type: 'text', text: `已写出 ${value.entities} 个图元到 ${value.path}（${value.bytes} 字节）` },
      ],
    },
    execute(args) {
      const { files, store } = deps
      return (async () => {
        const record = store.require(args.drawingId)
        const bytes = await files.save({
          layers: record.layers,
          layerColors: record.layerColors,
          ...(record.insunits === undefined ? {} : { insunits: record.insunits }),
          entities: record.entities,
        })
        await files.write(args.path, bytes)
        return {
          path: args.path,
          bytes: bytes.length,
          entities: record.entities.length,
          version: record.version,
        }
      })()
    },
  })
}

/* ────────────────────────────── 组装 ────────────────────────────── */

/**
 * 组装 CAD 的工具表。
 *
 * 顺序是**稳定**的：模型侧的 KV 缓存从第一个变化的 schema token 起失效，
 * 因此同一组依赖每次必须给出同样的顺序。没有 `files` 时末尾两个工具缺席——
 * 这是能力差异，不是随机差异。
 */
export function cadTools(deps: CadToolDeps): readonly ToolDescriptor[] {
  const tools: ToolDescriptor[] = [
    createDrawingTool(deps),
    listDrawingsTool(deps),
    describeDrawingTool(deps),
    queryTool(deps),
    intersectionsTool(deps),
    breakAtIntersectionsTool(deps),
    trimTool(deps),
    extendTool(deps),
  ]
  const files = deps.files
  if (files !== undefined) {
    tools.push(openDxfTool({ ...deps, files }), saveDxfTool({ ...deps, files }))
  }
  return tools
}
