/**
 * 几何创建/编辑对话框（点… / 圆… / 椭圆… / 移动点…）。
 *
 * 使用宿主 facade 的 `api.openDialog`（平台非模态窗口：画布仍可旋转/拾取），
 * 表单用轻量 DOM（不 import bio-ui；宿主原语不经过客户端插件 facade 转发时
 * 也能工作）。颜色/间距全部是 `--bio-*` token，样式由 `index.js` 注入。
 *
 * 行为约束：
 *  - 输入单位统一米（旋转角用度），允许小数；空值/非数字**内联报错**，
 *    不发请求（零写入）；
 *  - 服务端失败原文显示在窗口错误条，**不关窗**，用户可以改值重试；
 *  - 成功由会话选中新对象并关闭窗口，不伪造"已创建"提示；
 *  - 圆心/椭圆中心由命令层先拾取点，再打开对话框——对话框不负责拾取；
 *  - M2a 的圆/椭圆固定在 XY 平面（法向 `[0,0,1]`），对话框里没有法向输入；
 *    M2b 接入 CPlane 后再放开。
 *
 * 矩形面/弧/样条不在对话框里创建：它们是"点选已有点"的交互（见
 * `geo-commands.js` 的拾取控制器），本文件不提供假成功入口。
 */

import {
  buildSplitPayloads,
  formatMeshRemeshNotice,
  parseMeshBooleanOp,
  parseMeshExportFormat,
  parseMeshQuadRemeshEdgeLength,
  parseMeshQuadRemeshHint,
  parseMeshRemeshIterations,
  parseMeshRemeshTargetEdgeLength,
  parseMeshSimplifyRatio,
  parseSplitParameters,
} from './geo-commands.js'
import { cplaneDetailText } from './geo-cplane.js'
import { curveCreateSpec } from './geo-curve-primitive.js'
import {
  curveShapeOf,
  editCurveShape,
  offsetCurveShape,
  typedCurveCreateSpec,
} from './geo-typed-curve.js'
import { isValidCPlaneName } from './geo-cplane-store.js'
import { GEO_KIND_LABELS } from './geo-model.js'
import {
  groupNamesInDocument,
  isValidGroupName,
  suggestGroupName,
  findSelectionSet,
  selectionSetNamesInDocument,
  suggestSelectionSetName,
} from './geo-groups.js'
import { isValidViewName } from './geo-view-store.js'
import {
  NURBS_DEFAULT_DEGREE,
  clampedUniformKnots,
  nurbsDegreeLimit,
  nurbsWeightsOf,
  parseNurbsWeight,
  weightsWithEdit,
} from './geo-nurbs.js'
import {
  GEO_FILTER_TYPES,
  filterIds,
  filterTypeLabel,
} from './geo-filter.js'
import {
  GEO_ANNOTATION_MAX_PRECISION,
  GEO_ANNOTATION_MAX_TEXT_LENGTH,
  annotationPrecision,
  isAnnotationKind,
  resolveAnnotation,
} from './geo-annotation.js'
import {
  buildDeleteLayerPayload,
  findLayer,
  findObject,
  layerDeleteTargets,
  layerObjectCount,
  layerRows,
  layersOf,
} from './geo-model.js'
import { selectableObjectIds } from './geo-select.js'
import {
  SNAP_RADIUS_MAX,
  SNAP_RADIUS_MIN,
  SNAP_TYPE_LABELS,
  SNAP_TYPES_WITH_GRID,
} from './geo-snap.js'
import { SECTION_OFFSET_LIMIT } from './geo-section.js'
import {
  SURFACE_CREATE_LABELS,
  SURFACE_TRIM_CURVE_KEEPS,
  SURFACE_TRIM_CURVE_KEEP_LABELS,
  SURFACE_TRIM_KEEP_SIDES,
  SURFACE_TRIM_KEEP_SIDE_LABELS,
  SURFACE_TRIM_OFFSET_LIMIT,
  buildExtrudeVector,
  buildRevolveAxis,
  surfaceOptionsFromFields,
} from './geo-surface-commands.js'
import { t } from './i18n.js'

/** 点对话框稳定 id（平台按 id 保证单实例）。 */
export const GEO_POINT_DIALOG_ID = 'bio-plugin-cad3d.geo.point'

/** 圆对话框稳定 id。 */
export const GEO_CIRCLE_DIALOG_ID = 'bio-plugin-cad3d.geo.circle'

/** 椭圆对话框稳定 id。 */
export const GEO_ELLIPSE_DIALOG_ID = 'bio-plugin-cad3d.geo.ellipse'

/** 注释四个对话框的稳定 id（P217；创建与编辑共用一个窗口）。 */
/** 块（P241）：创建定义 / 插入实例 / 编辑实例变换；P251：打开定义 / 改名 / 删除。 */
export const GEO_BLOCK_CREATE_DIALOG_ID = 'bio-plugin-cad3d.block.create'
export const GEO_BLOCK_INSERT_DIALOG_ID = 'bio-plugin-cad3d.block.insert'
export const GEO_BLOCK_EDIT_DIALOG_ID = 'bio-plugin-cad3d.block.edit'
export const GEO_BLOCK_OPEN_DIALOG_ID = 'bio-plugin-cad3d.block.open'
export const GEO_BLOCK_RENAME_DIALOG_ID = 'bio-plugin-cad3d.block.rename'
export const GEO_BLOCK_DELETE_DIALOG_ID = 'bio-plugin-cad3d.block.delete'

export const GEO_ANNOTATION_DIALOG_IDS = Object.freeze({
  dimension: 'bio-plugin-cad3d.geo.annotation-dimension',
  text: 'bio-plugin-cad3d.geo.annotation-text',
  leader: 'bio-plugin-cad3d.geo.annotation-leader',
  level: 'bio-plugin-cad3d.geo.annotation-level',
})


/** 偏移曲线对话框稳定 id（P174）。 */
export const GEO_CURVE_OFFSET_DIALOG_ID = 'bio-plugin-cad3d.geo.curve-offset'

/** 修剪曲线对话框稳定 id（P174）。 */
export const GEO_CURVE_TRIM_DIALOG_ID = 'bio-plugin-cad3d.geo.curve-trim'

/** 分割曲线对话框稳定 id（P174）。 */
export const GEO_CURVE_SPLIT_DIALOG_ID = 'bio-plugin-cad3d.geo.curve-split'
export const GEO_TYPED_CURVE_EDIT_DIALOG_ID = 'bio-plugin-cad3d.geo.typed-curve-edit'

/** 创建 NURBS 控制点曲线对话框稳定 id（阶段 B）。 */
export const GEO_NURBS_DIALOG_ID = 'bio-plugin-cad3d.geo.nurbs'

/** 编辑 NURBS 权重对话框稳定 id（阶段 B）。 */
export const GEO_NURBS_WEIGHT_DIALOG_ID = 'bio-plugin-cad3d.geo.nurbs-weight'

/** 插入 NURBS 节点对话框稳定 id（P221）。 */
export const GEO_NURBS_KNOT_INSERT_DIALOG_ID = 'bio-plugin-cad3d.nurbs.insert-knot'

/** 删除 NURBS 节点对话框稳定 id（P221）。 */
export const GEO_NURBS_KNOT_REMOVE_DIALOG_ID = 'bio-plugin-cad3d.nurbs.remove-knot'

/** 拉伸曲面对话框稳定 id（P172/M3）。 */
export const GEO_EXTRUDE_SURFACE_DIALOG_ID = 'bio-plugin-cad3d.geo.extrude-surface'

/** 旋转曲面对话框稳定 id（P172/M3）。 */
export const GEO_REVOLVE_SURFACE_DIALOG_ID = 'bio-plugin-cad3d.geo.revolve-surface'

/** 网格布尔对话框稳定 id（P176/M5b）。 */
export const GEO_MESH_BOOLEAN_DIALOG_ID = 'bio-plugin-cad3d.geo.mesh-boolean'

/** 网格减面对话框稳定 id。 */
export const GEO_MESH_SIMPLIFY_DIALOG_ID = 'bio-plugin-cad3d.geo.mesh-simplify'

/** 网格重网格对话框稳定 id。 */
export const GEO_MESH_REMESH_DIALOG_ID = 'bio-plugin-cad3d.geo.mesh-remesh'

/** 四边重网格对话框稳定 id（P288/M4c）。 */
export const GEO_MESH_QUADREMESH_DIALOG_ID = 'bio-plugin-cad3d.geo.mesh-quadremesh'

/** 网格导出对话框稳定 id。 */
export const GEO_MESH_EXPORT_DIALOG_ID = 'bio-plugin-cad3d.geo.mesh-export'

/** 曲面修剪对话框稳定 id（P192/M3 收尾）。 */
export const GEO_SURFACE_TRIM_DIALOG_ID = 'bio-plugin-cad3d.geo.surface-trim'

/** 按曲线修剪 / 连接曲面（S3）对话框稳定 id。 */
export const GEO_SURFACE_TRIM_CURVE_DIALOG_ID = 'bio-plugin-cad3d.geo.surface-trim-curve'
export const GEO_SURFACE_JOIN_DIALOG_ID = 'bio-plugin-cad3d.geo.surface-join'

/** S4 高级曲面编辑对话框稳定 id：偏移 / 壳 / 边缘曲面。 */
export const GEO_SURFACE_OFFSET_DIALOG_ID = 'bio-plugin-cad3d.surface.offset-srf'
export const GEO_SURFACE_SHELL_DIALOG_ID = 'bio-plugin-cad3d.surface.shell'
/** P269 边圆角（FilletEdge）：先预览（原生计算），成功才写回。 */
export const GEO_SURFACE_FILLET_EDGE_DIALOG_ID = 'bio-plugin-cad3d.surface.fillet-edge'
/** P305 边混接（BlendEdge）：连续性 + 常量/两端/变半径。 */
export const GEO_SURFACE_BLEND_EDGE_DIALOG_ID = 'bio-plugin-cad3d.surface.blend-edge'
/** P305 面混接（Surface Blend）：两条边界边的 G0/G1 过渡面。 */
export const GEO_SURFACE_BLEND_SURFACE_DIALOG_ID = 'bio-plugin-cad3d.surface.blend'
export const GEO_SURFACE_EDGE_DIALOG_ID = 'bio-plugin-cad3d.surface.edge-srf'
/** P306 曲面匹配（MatchSrf）：连续级别 + 两侧边 + 是否保留目标面。 */
export const GEO_SURFACE_MATCH_DIALOG_ID = 'bio-plugin-cad3d.surface.match-srf'

/** S5 曲面分析/原生控制网对话框稳定 id（P258）。 */
export const GEO_SURFACE_ANALYZE_DRAFT_DIALOG_ID = 'bio-plugin-cad3d.surface.analysis-draft'
export const GEO_SURFACE_ANALYZE_SECTION_DIALOG_ID = 'bio-plugin-cad3d.surface.analysis-section'
export const GEO_SURFACE_CONTROL_POLE_DIALOG_ID = 'bio-plugin-cad3d.surface.control-pole'

/**
 * 按曲线创建曲面的六个对话框稳定 id（P238）。
 *
 * 与旧的点选对话框（`bio-plugin-cad3d.geo.extrude-surface` 等）分开：旧命令
 * 保留兼容，新命令是主入口；两套窗口不能互相提层。
 */
export const GEO_SURFACE_CREATE_DIALOG_IDS = Object.freeze({
  planar: 'bio-plugin-cad3d.surface.planar',
  extrude: 'bio-plugin-cad3d.surface.extrude',
  revolve: 'bio-plugin-cad3d.surface.revolve',
  loft: 'bio-plugin-cad3d.surface.loft',
  sweep: 'bio-plugin-cad3d.surface.sweep',
  patch: 'bio-plugin-cad3d.surface.patch',
})

/** B-rep 六种编辑的参数对话框稳定 id（P181/M4）。 */
export const GEO_BREP_DIALOG_IDS = Object.freeze({
  fillet: 'bio-plugin-cad3d.geo.brep-fillet',
  chamfer: 'bio-plugin-cad3d.geo.brep-chamfer',
  shell: 'bio-plugin-cad3d.geo.brep-shell',
  offset: 'bio-plugin-cad3d.geo.brep-offset',
  thicken: 'bio-plugin-cad3d.geo.brep-thicken',
  section: 'bio-plugin-cad3d.geo.brep-section',
})

/** 新建图层对话框稳定 id。 */
export const GEO_LAYER_NEW_DIALOG_ID = 'bio-plugin-cad3d.geo.layer-new'

/** 重命名/改色图层对话框稳定 id（两种模式共用一个窗口）。 */
export const GEO_LAYER_EDIT_DIALOG_ID = 'bio-plugin-cad3d.geo.layer-edit'

/** 移到图层对话框稳定 id。 */
export const GEO_ASSIGN_LAYER_DIALOG_ID = 'bio-plugin-cad3d.geo.assign-layer'

/** M7 变换对话框稳定 id（四种操作各一个窗口，避免互相顶掉已填参数）。 */
export const GEO_TRANSFORM_DIALOG_IDS = Object.freeze({
  move: 'bio-plugin-cad3d.geo.transform-move',
  rotate: 'bio-plugin-cad3d.geo.transform-rotate',
  scale: 'bio-plugin-cad3d.geo.transform-scale',
  copy: 'bio-plugin-cad3d.geo.transform-copy',
})

/** 镜像对话框稳定 id（P211）。 */
export const GEO_MIRROR_DIALOG_ID = 'bio-plugin-cad3d.geo.mirror'

/** 阵列对话框稳定 id（P211）。 */
export const GEO_ARRAY_DIALOG_ID = 'bio-plugin-cad3d.geo.array'

/** 删除图层对话框稳定 id（P171 体验补齐：有对象时先选迁移目标层）。 */
export const GEO_LAYER_DELETE_DIALOG_ID = 'bio-plugin-cad3d.geo.layer-delete'

/** 脚本事务对话框稳定 id（M8/P185）。 */
export const GEO_SCRIPT_DIALOG_ID = 'bio-plugin-cad3d.geo.script'

/** AI 工具调用对话框稳定 id（M8/P185）。 */
export const GEO_AI_TOOLS_DIALOG_ID = 'bio-plugin-cad3d.geo.ai-tools'

/** 剖切平面对话框稳定 id（M7 显示分析）。 */
export const GEO_VIEW_SECTION_DIALOG_ID = 'bio-plugin-cad3d.view.section'

/** 捕捉设置对话框稳定 id（M7/P197：逐类型开关 + 半径）。 */
export const GEO_SNAP_SETTINGS_DIALOG_ID = 'bio-plugin-cad3d.geo.snap-settings'

/** 选择过滤器对话框稳定 id（P200：12 类对象 + 图层）。 */
export const GEO_SELECT_FILTER_DIALOG_ID = 'bio-plugin-cad3d.select-filter'

/** 命名工作平面：保存对话框稳定 id（M7/P198）。 */
export const GEO_CPLANE_SAVE_DIALOG_ID = 'bio-plugin-cad3d.cplane.save'

/** 命名工作平面：管理（加载/删除）对话框稳定 id（M7/P198）。 */
export const GEO_CPLANE_MANAGE_DIALOG_ID = 'bio-plugin-cad3d.cplane.manage'

/** 编组对话框稳定 id（P212）。 */
export const GEO_GROUP_DIALOG_ID = 'bio-plugin-cad3d.geo.group'

/** R6：组重命名 / 选择集保存 / 选择集重命名 / 选择集恢复。 */
export const GEO_GROUP_RENAME_DIALOG_ID = 'bio-plugin-cad3d.geo.group-rename'
export const GEO_SELECTION_SET_SAVE_DIALOG_ID = 'bio-plugin-cad3d.geo.selection-set-save'
export const GEO_SELECTION_SET_RENAME_DIALOG_ID = 'bio-plugin-cad3d.geo.selection-set-rename'
export const GEO_SELECTION_SET_RESTORE_DIALOG_ID = 'bio-plugin-cad3d.geo.selection-set-restore'

/** 命名视图：保存对话框稳定 id（P212）。 */
export const GEO_VIEW_SAVE_DIALOG_ID = 'bio-plugin-cad3d.view.save'

/** 命名视图：管理（加载/删除）对话框稳定 id（P212）。 */
export const GEO_VIEW_MANAGE_DIALOG_ID = 'bio-plugin-cad3d.view.manage'

/** 脚本对话框的“填入示例”：只建 3 个点，不引用任何既有 id，任何文档都能跑通。 */
export const GEO_SCRIPT_SAMPLE = JSON.stringify(
  {
    actions: [
      {
        op: 'create',
        objects: [
          { kind: 'point', point: [0, 0, 0] },
          { kind: 'point', point: [1, 0, 0] },
          { kind: 'point', point: [2, 0, 0] },
        ],
      },
    ],
  },
  null,
  2,
)

/** M2a 的圆/椭圆平面固定为 XY（法向 +Z）。 */
const FIXED_NORMAL = Object.freeze([0, 0, 1])

/** 对话框样式；只使用 token/集中变量。 */
export const GEO_DIALOG_STYLES = `
/*
 * P285：三维 CAD 对话框与 AI 助手 / 命令底栏统一到紧凑字号档——
 * 字号 var(--bio-font-ui)（11.5px）、输入框高 var(--bio-control-ui)（28px），
 * 错误/状态行 11.5px / 1.5。窗口壳（标题、错误、状态、底部按钮）由
 * bio-ui 的 DIALOG_STYLES 渲染，这里用 openDialogShell 挂上的
 * .bio-geo-dialog 作用域覆盖，**只改 CAD 自己的窗口**，不影响其它插件。
 */
.bio-dialog.bio-geo-dialog .bio-dialog-title,
.bio-dialog.bio-geo-dialog .bio-dialog-error,
.bio-dialog.bio-geo-dialog .bio-dialog-status {
  font-size: var(--bio-font-ui);
}
.bio-dialog.bio-geo-dialog .bio-dialog-error,
.bio-dialog.bio-geo-dialog .bio-dialog-status {
  line-height: 1.5;
}
/* 平台对 footer 原生按钮用了 !important，这里同权重作用域也必须 !important
   才能盖住 12px；高度仍沿用平台的 26px（任务只要求输入框 28px）。 */
.bio-dialog.bio-geo-dialog .bio-dialog-footer button:not(.bio-ui-btn) {
  font-size: var(--bio-font-ui) !important;
}
.bio-geo-dialog-form {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-1) 0;
}
.bio-geo-dialog-hint {
  margin: 0 0 var(--bio-space-1);
  color: var(--bio-muted);
  /* 与 AI/命令说明行同一档：11.5px / 1.5（字体族沿用对话框正文）。 */
  font-size: var(--bio-font-ui);
  line-height: 1.5;
}
.bio-geo-field {
  display: grid;
  grid-template-columns: max-content minmax(0, 1fr);
  align-items: center;
  gap: var(--bio-space-2);
}
.bio-geo-field-label {
  color: var(--bio-text-dim);
  font-size: var(--bio-font-ui);
  white-space: nowrap;
}
/* 阵列模式切换时按模式隐藏一组字段；作者样式里的 display:grid 会压过
   UA 的 [hidden]，必须显式写一条，否则“隐藏”只是视觉上没生效。 */
.bio-geo-field[hidden] {
  display: none;
}
.bio-geo-input,
.bio-geo-select {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: var(--bio-control-ui);
  padding: 0 var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-ui);
  font-variant-numeric: tabular-nums;
}
.bio-geo-input:focus,
.bio-geo-select:focus {
  outline: none;
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}
.bio-geo-input[aria-invalid="true"] {
  border-color: var(--bio-error);
}
.bio-geo-field-textarea {
  align-items: start;
}
.bio-geo-textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: calc(var(--bio-control-ui) * 4);
  padding: var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-field);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-ui);
  line-height: 1.5;
  resize: vertical;
}
.bio-geo-textarea:focus {
  outline: none;
  border-color: var(--bio-accent-border);
  box-shadow: 0 0 0 1px var(--bio-focus-ring-soft);
}
.bio-geo-textarea[aria-invalid="true"] {
  border-color: var(--bio-error);
}
.bio-geo-checkbox {
  width: var(--bio-space-4);
  height: var(--bio-space-4);
  accent-color: var(--bio-accent);
}
.bio-geo-dialog-example {
  align-self: start;
  min-width: 0;
  height: var(--bio-control-ui);
  padding: 0 var(--bio-space-2);
  font-size: var(--bio-font-ui);
}
.bio-geo-inline-error {
  margin: 0;
  color: var(--bio-error-text);
  font-size: var(--bio-font-ui);
}
.bio-geo-inline-error[hidden] {
  display: none;
}
.bio-geo-dialog-footer {
  display: flex;
  justify-content: flex-end;
  gap: var(--bio-space-2);
}
.bio-geo-btn {
  min-width: 72px;
  height: var(--bio-control-lg);
  padding: 0 var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  font: inherit;
  font-size: var(--bio-font-ui);
  cursor: pointer;
}
.bio-geo-btn:hover {
  background: var(--bio-hover);
}
.bio-geo-btn:focus-visible {
  outline: none;
  box-shadow: 0 0 0 1px var(--bio-focus-ring);
}
.bio-geo-btn[disabled] {
  opacity: 0.55;
  cursor: default;
}
.bio-geo-btn-primary {
  border-color: var(--bio-accent-border);
  background: var(--bio-accent);
  color: var(--bio-on-accent);
  font-weight: 600;
}
.bio-geo-btn-primary:hover {
  background: var(--bio-accent-text);
}
/* 命名工作平面 / 命名视图：管理列表（行内名称 + 加载/删除）。 */
.bio-geo-cplane-list,
.bio-geo-view-list {
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  max-height: 280px;
  overflow: auto;
}
.bio-geo-cplane-row,
.bio-geo-view-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--bio-space-2);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
}
.bio-geo-cplane-row:hover,
.bio-geo-view-row:hover {
  border-color: var(--bio-line-hover);
}
.bio-geo-cplane-name,
.bio-geo-view-name {
  display: flex;
  align-items: center;
  gap: var(--bio-space-1);
  min-width: 0;
  color: var(--bio-text);
  font-size: var(--bio-font-ui);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 徽标保持非正文小尺寸（P285 明确不机械放大徽标/图标）。 */
.bio-geo-cplane-badge,
.bio-geo-view-badge {
  flex: none;
  padding: 0 var(--bio-space-1);
  border: 1px solid var(--bio-accent-border);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-accent-text);
  font-size: var(--bio-font-xs);
}
.bio-geo-cplane-actions,
.bio-geo-view-actions {
  display: flex;
  flex: none;
  gap: var(--bio-space-1);
}
.bio-geo-cplane-empty,
.bio-geo-view-empty {
  margin: 0;
  padding: var(--bio-space-2);
  border: 1px dashed var(--bio-line);
  border-radius: var(--bio-radius-sm);
  color: var(--bio-muted);
  font-size: var(--bio-font-ui);
  text-align: center;
}
`

const AXES = Object.freeze([
  { key: 'x', label: 'X（m）', index: 0 },
  { key: 'y', label: 'Y（m）', index: 1 },
  { key: 'z', label: 'Z（m）', index: 2 },
])

/**
 * 当前打开的对话框 id。平台按 id 保证单实例；这里的状态只为"重复命令
 * 只把已有窗口提到最前，不再挂第二份表单"服务。
 */
const openDialogIds = new Set()

/** 解析一个数字输入：空/非数字返回 undefined（不把空值当 0）。 */
export function parseCoordinate(text) {
  if (typeof text !== 'string') return undefined
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : undefined
}

/** 解析一个必须 > 0 的长度（半径/半轴）；空、非数字、≤ 0 一律 undefined。 */
export function parsePositiveLength(text) {
  const value = parseCoordinate(text)
  if (value === undefined) return undefined
  return value > 0 ? value : undefined
}

function isSessionReady(session, method) {
  return session !== null && typeof session === 'object' && typeof session[method] === 'function'
}

function formatPlainNumber(value) {
  return Number.isFinite(value) ? String(value) : '0'
}

/**
 * 旧宿主的**内联错误条**（没有平台壳时用）。
 *
 * 保持 `.bio-geo-inline-error` 类名：旧版验收脚本与样式仍按它定位；有平台壳
 * 时根本不会创建这个元素（见 {@link createPlatformErrorStrip}）。
 */
function createInlineError(doc) {
  const node = doc.createElement('p')
  node.className = 'bio-geo-inline-error'
  node.setAttribute('role', 'alert')
  node.hidden = true
  return node
}

/**
 * 平台错误条适配器：把 `error.textContent / error.hidden` 的旧写法映射到
 * `handle.setError()`（平台窗口的 `role="alert"` 条）。
 *
 * 为什么保留旧写法而不是把 20 多个调用点改成 `handle.setError`：错误显示是
 * **呈现**，`textContent`/`hidden` 已经是最小接口；适配器让迁移只发生在壳层，
 * 业务校验/提示文案一行不改，也不会漏掉某个调用点。
 */
function createPlatformErrorStrip(handle) {
  let text = ''
  const apply = () => {
    handle.setError?.(text === '' ? null : text)
  }
  return {
    get textContent() {
      return text
    },
    set textContent(value) {
      text = typeof value === 'string' ? value : value === null || value === undefined ? '' : String(value)
      apply()
    },
    get hidden() {
      return text === ''
    },
    set hidden(value) {
      // `hidden = false` 只是"显示当前文案"，不清空；只有 true 表示收起。
      if (value === true) {
        text = ''
        apply()
      }
    },
    setAttribute() {},
  }
}

/**
 * 打开一个几何对话框的外壳：单实例检查、标题/描述、正文/页脚容器。
 *
 * @returns {{failure:object}|{focused:object}|{
 *   handle:object, doc:Document, form:HTMLFormElement,
 *   error:HTMLElement, footer:HTMLElement, submitButton:HTMLElement,
 *   cancelButton:HTMLElement, inputs:HTMLElement[],
 * }}
 */
export function openDialogShell(api, config) {
  // P318：优先平台统一对话框壳（标题/说明/正文/页脚/错误条/尺寸/关闭/焦点）；
  // 旧宿主退回本文件原来的 openDialog 路径，返回结构完全一致。
  const usePlatformShell =
    api !== null && typeof api === 'object' && typeof api.openDialogShell === 'function'
  if (
    api === null ||
    typeof api !== 'object' ||
    (typeof api.openDialog !== 'function' && !usePlatformShell)
  ) {
    const message = t('cad3d.dialog.cannot-p0-the-current-host-has-no-dialog', { p0: config.actionText })
    api?.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  // B-rep 参数对话框不直接持有会话（提交动作由 `index.js` 注入），只做
  // 参数收集；没有 requireMethod 时跳过会话检查，不伪造一个假会话。
  if (
    config.requireMethod !== undefined &&
    !isSessionReady(config.session, config.requireMethod)
  ) {
    const message = t('cad3d.dialog.cannot-p0-the-geometry-session-is-not-ready-yet', { p0: config.actionText })
    api.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  if (openDialogIds.has(config.id)) {
    try {
      const raise = typeof api.openDialog === 'function' ? api.openDialog : api.openDialogShell
      raise({ id: config.id, title: config.title })
    } catch {
      // 已存在但被宿主拒绝提层：忽略，用户可直接点窗口。
    }
    return { focused: { ok: true, focused: true } }
  }

  let handle
  try {
    const open = usePlatformShell ? api.openDialogShell : api.openDialog
    handle = open({
      id: config.id,
      title: config.title,
      description: config.description,
      size: config.size ?? 'compact',
      initialFocus: 'first-field',
      ...(usePlatformShell ? { className: 'bio-geo-dialog' } : {}),
      onClose: () => {
        openDialogIds.delete(config.id)
      },
    })
  } catch (error) {
    const message = t('cad3d.dialog.could-not-open-the-p0-dialog-p1', { p0: config.actionText, p1: error instanceof Error ? error.message : String(error) })
    api.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  openDialogIds.add(config.id)
  // P285：给 CAD 窗口壳一个作用域类，字体/输入高度的覆盖只作用于本插件
  // 打开的对话框（标题、说明、底部按钮由 bio-ui 统一渲染）。
  handle.root.classList.add('bio-geo-dialog')

  const doc = handle.body.ownerDocument ?? handle.root.ownerDocument
  const form = doc.createElement('form')
  form.className = 'bio-geo-dialog-form'
  form.setAttribute('data-geo-dialog', config.dialogKind)
  form.setAttribute('novalidate', '')
  handle.body.append(form)

  const hint = doc.createElement('p')
  hint.className = 'bio-geo-dialog-hint'
  hint.textContent = config.hintText
  form.append(hint)

  const inputs = []
  for (const field of config.fields) {
    const wrapper = doc.createElement('label')
    wrapper.className = 'bio-geo-field'
    const label = doc.createElement('span')
    label.className = 'bio-geo-field-label'
    label.textContent = field.label

    if (field.control === 'select') {
      // 图层选择：值是图层 id，不需要数字键盘/数字解析；统一交给 wireForm 的
      // parse 逐字段处理，shell 只负责把 DOM 与 data-geo-param 建好。
      const select = doc.createElement('select')
      select.className = 'bio-geo-select'
      if (field.param !== undefined) select.setAttribute('data-geo-param', field.param)
      select.setAttribute('aria-label', field.label)
      for (const option of field.options ?? []) {
        const optionEl = doc.createElement('option')
        optionEl.value = option.value
        optionEl.textContent = option.label
        if (field.value === option.value) optionEl.selected = true
        select.append(optionEl)
      }
      select.addEventListener('change', () => {
        error.hidden = true
      })
      inputs.push(select)
      wrapper.append(label, select)
      form.append(wrapper)
      continue
    }

    if (field.control === 'textarea') {
      // 脚本/参数 JSON 用 textarea：多行、等宽不重要，重要的是可读的换行与
      // 可滚动高度；错误条仍由 wireForm 统一内联。
      const textarea = doc.createElement('textarea')
      textarea.className = 'bio-geo-textarea'
      textarea.rows = field.rows ?? 8
      textarea.autocomplete = 'off'
      textarea.spellcheck = false
      textarea.value = field.value
      if (field.placeholder !== undefined) textarea.placeholder = field.placeholder
      if (field.param !== undefined) textarea.setAttribute('data-geo-param', field.param)
      textarea.setAttribute('aria-label', field.label)
      textarea.addEventListener('input', () => {
        textarea.setAttribute('aria-invalid', 'false')
        error.hidden = true
      })
      wrapper.className = 'bio-geo-field bio-geo-field-textarea'
      inputs.push(textarea)
      wrapper.append(label, textarea)
      form.append(wrapper)
      continue
    }

    if (field.control === 'checkbox') {
      // 布尔字段（AI 的 confirm）：值从 `checked` 读，不写进 value。
      const checkbox = doc.createElement('input')
      checkbox.type = 'checkbox'
      checkbox.className = 'bio-geo-checkbox'
      checkbox.checked = field.value === true
      if (field.param !== undefined) checkbox.setAttribute('data-geo-param', field.param)
      checkbox.setAttribute('aria-label', field.label)
      checkbox.addEventListener('change', () => {
        error.hidden = true
      })
      inputs.push(checkbox)
      wrapper.append(label, checkbox)
      form.append(wrapper)
      continue
    }

    const input = doc.createElement('input')
    input.className = 'bio-geo-input'
    input.type = 'text'
    input.inputMode = field.inputMode ?? 'decimal'
    input.autocomplete = 'off'
    input.spellcheck = false
    input.value = field.value
    if (field.placeholder !== undefined) input.placeholder = field.placeholder
    if (field.param !== undefined) input.setAttribute('data-geo-param', field.param)
    if (field.axis !== undefined) input.setAttribute('data-geo-axis', field.axis)
    input.setAttribute('aria-label', field.label)
    input.addEventListener('input', () => {
      input.setAttribute('aria-invalid', 'false')
      error.hidden = true
    })
    inputs.push(input)
    wrapper.append(label, input)
    form.append(wrapper)
  }

  // P325：错误条走平台窗口的 `role="alert"` 条，CAD3D 不再自建一行内联红字
  // （位置/配色/读屏顺序与其它插件的对话框分叉）。旧宿主没有壳时保留本文件的
  // 内联条——`wireForm` 的写法（`error.textContent` / `error.hidden`）两边一致。
  const error = usePlatformShell ? createPlatformErrorStrip(handle) : createInlineError(doc)
  if (!usePlatformShell) form.append(error)

  const footer = doc.createElement('div')
  footer.className = 'bio-geo-dialog-footer'
  const cancelButton = doc.createElement('button')
  cancelButton.type = 'button'
  cancelButton.className = 'bio-geo-btn'
  cancelButton.textContent = t('cad3d.dialog.cancel')
  cancelButton.setAttribute('data-action', 'cancel')
  cancelButton.addEventListener('click', () => handle.close())
  const submitButton = doc.createElement('button')
  submitButton.type = 'button'
  submitButton.className = 'bio-geo-btn bio-geo-btn-primary'
  submitButton.textContent = config.submitText
  submitButton.setAttribute('data-action', 'submit')
  footer.append(cancelButton, submitButton)
  handle.footer.append(footer)

  return {
    handle,
    doc,
    form,
    error,
    footer,
    submitButton,
    cancelButton,
    inputs,
  }
}

/**
 * 表单通用提交流程：解析输入 → 业务校验 → 发请求 → 成功关窗/失败留窗。
 *
 * @param {object} api
 * @param {object} shell openDialogShell 的返回值
 * @param {object} config
 * @param {Array<{key:string, label:string, parse?:(text:string)=>number|undefined}>} config.fields
 * @param {(values:object)=>string|null} [config.validate] 返回错误文案（null 表示通过）
 * @param {(values:object)=>Promise<object>} config.perform
 * @param {boolean} [config.inlineFailure] 服务端失败原文写进表单错误条
 *   （默认走宿主的窗口错误条；「删除图层」要同时保留用户已选的目标层，用内联。
 *   P325 起有平台壳时两条路径都落到平台的 `role="alert"` 条，差别只是
 *   表单输入框是否标 `aria-invalid`）。
 */
export function wireForm(api, shell, config) {
  const { handle, error, submitButton, cancelButton, inputs } = shell
  const values = {}
  let submitting = false

  function showInlineError(message, invalidIndex) {
    error.textContent = message
    error.hidden = false
    for (const input of inputs) input.setAttribute('aria-invalid', 'true')
    const target = invalidIndex === undefined ? inputs[0] : inputs[invalidIndex]
    target?.focus?.()
  }

  /** 只显示原文、不改输入框状态：409 不是"填错了"，用户只需要换个目标层。 */
  function showInlineMessage(message) {
    error.textContent = message
    error.hidden = false
  }

  async function submit() {
    if (submitting) return
    for (let index = 0; index < config.fields.length; index += 1) {
      const field = config.fields[index]
      const input = inputs[index]
      // checkbox 的值在 checked 上；textarea/select 与数字输入仍从 value 读。
      const isCheckbox = input?.type === 'checkbox'
      const raw = isCheckbox ? input.checked === true : (input?.value ?? '')
      const parse = field.parse ?? (isCheckbox ? (value) => value === true : parseCoordinate)
      const value = parse(raw)
      if (value === undefined) {
        showInlineError(`${field.label} 不是有效数字，请输入${field.hint ?? '米制小数'}。`, index)
        return
      }
      if (input !== undefined) input.setAttribute('aria-invalid', 'false')
      values[field.key] = value
    }
    const customError = config.validate?.(values) ?? null
    if (customError !== null) {
      showInlineError(customError.message, customError.index)
      return
    }
    error.hidden = true
    submitting = true
    submitButton.disabled = true
    cancelButton.disabled = true
    submitButton.textContent = config.busyText
    handle.setBusy?.(true, config.busyText)
    let result
    try {
      result = await config.perform(values)
    } catch (failure) {
      result = { ok: false, message: failure instanceof Error ? failure.message : String(failure) }
    } finally {
      submitting = false
    }
    if (result?.ok !== true) {
      submitButton.disabled = false
      cancelButton.disabled = false
      submitButton.textContent = config.submitText
      handle.setBusy?.(false)
      const message =
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : t('cad3d.dialog.p0-failed', { p0: config.actionText })
      // 内联失败保留在表单里：用户改完 moveTo 可以直接重试，不需要重新打开窗口。
      if (config.inlineFailure === true) showInlineMessage(message)
      else handle.setError?.(message)
      return
    }
    handle.close()
    config.onSuccess?.(result)
  }

  submitButton.addEventListener('click', () => {
    void submit()
  })
  shell.form.addEventListener('submit', (event) => {
    event.preventDefault()
    void submit()
  })
  handle.setOnSubmit?.(() => {
    void submit()
  })
  handle.focusInitial?.()
  return { submit }
}

/**
 * 打开「创建点」对话框。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{ session: object }} options
 * @returns {{ok:boolean, message?:string, opened?:boolean, focused?:boolean}}
 */
export function openPointDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: GEO_POINT_DIALOG_ID,
    title: t('cad3d.dialog.create-point'),
    description: t('cad3d.dialog.create-a-point-object-from-x-y-z-coordinates-in'),
    dialogKind: 'point',
    actionText: t('cad3d.dialog.create-point'),
    hintText: t('cad3d.dialog.decimals-are-allowed-coordinates-are-sent-to'),
    fields: AXES.map((axis) => ({
      key: axis.key,
      label: axis.label,
      axis: axis.key,
      value: '0',
    })),
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: AXES.map((axis) => ({ key: axis.key, label: axis.label })),
    perform: (values) =>
      options.session.create({
        kind: 'point',
        point: [values.x, values.y, values.z],
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-point-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-point'),
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
  })
  // 点对话框的错误文案沿用 P169 的说法（带轴名），由通用流程给出。
  return { ok: true, opened: true }
}

/**
 * 打开「创建圆」对话框（圆心已在命令层拾取）。
 *
 * 圆固定在 XY 平面（法向 `[0,0,1]`），半径单位米。
 *
 * @param {object} api
 * @param {{ session: object, centerId: string }} options
 */
export function openCircleDialog(api, options = {}) {
  const centerId = typeof options.centerId === 'string' ? options.centerId : ''
  if (centerId === '') {
    const message = t('cad3d.dialog.picking-a-point-as-the-circle-center-is')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_CIRCLE_DIALOG_ID,
    title: t('cad3d.dialog.create-circle'),
    description: t('cad3d.dialog.center-p0-radius-in-meters-m', { p0: centerId }),
    dialogKind: 'circle',
    actionText: t('cad3d.dialog.create-circle'),
    hintText: t('cad3d.dialog.center-p0-units-m-m2a-circles-are-fixed-in-the', { p0: centerId }),
    fields: [{ key: 'radius', label: t('cad3d.dialog.radius-m'), param: 'radius', value: '1' }],
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [{ key: 'radius', label: t('cad3d.dialog.radius-m'), parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') }],
    perform: (values) =>
      options.session.create(
        curveCreateSpec({
          kind: 'circle',
          center: centerId,
          normal: [...FIXED_NORMAL],
          radius: values.radius,
        }),
      ),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-circle-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-circle'),
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「创建椭圆」对话框（中心已在命令层拾取）。
 *
 * 长短半轴单位米，旋转角用度（文档里存弧度）；圆/椭圆在 M2a 都固定在
 * XY 平面，normal 恒为 `[0,0,1]`。
 *
 * @param {object} api
 * @param {{ session: object, centerId: string }} options
 */
export function openEllipseDialog(api, options = {}) {
  const centerId = typeof options.centerId === 'string' ? options.centerId : ''
  if (centerId === '') {
    const message = t('cad3d.dialog.picking-a-point-as-the-center-is-required')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_ELLIPSE_DIALOG_ID,
    title: t('cad3d.dialog.create-ellipse'),
    description: t('cad3d.dialog.center-p0-major-minor-semi-axes-in-meters-m', { p0: centerId }),
    dialogKind: 'ellipse',
    actionText: t('cad3d.dialog.create-ellipse'),
    hintText: t('cad3d.dialog.center-p0-units-m-rotation-is-entered-in', { p0: centerId }),
    fields: [
      { key: 'major', label: t('cad3d.dialog.semi-major-axis-m'), param: 'major', value: '2' },
      { key: 'minor', label: t('cad3d.dialog.semi-minor-axis-m'), param: 'minor', value: '1' },
      { key: 'rotation', label: t('cad3d.dialog.rotation'), param: 'rotation', value: '0' },
    ],
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'major', label: t('cad3d.dialog.semi-major-axis-m'), parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') },
      { key: 'minor', label: t('cad3d.dialog.semi-minor-axis-m'), parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') },
      { key: 'rotation', label: t('cad3d.dialog.rotation') },
    ],
    // 服务端契约要求 majorRadius ≥ minorRadius，写反了在客户端先拦下，
    // 避免一次注定 400 的请求；文案直接说怎么改。
    validate: (values) =>
      values.major < values.minor
        ? { message: t('cad3d.dialog.the-semi-major-axis-must-be-greater-than-or'), index: 0 }
        : null,
    perform: (values) =>
      options.session.create(
        curveCreateSpec({
          kind: 'ellipse',
          center: centerId,
          normal: [...FIXED_NORMAL],
          majorRadius: values.major,
          minorRadius: values.minor,
          rotation: (values.rotation * Math.PI) / 180,
        }),
      ),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-ellipse-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-ellipse'),
    submitText: t('cad3d.dialog.create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────── 类型化曲线参数编辑（R4） ─────────────────── */

/** 顶点文本：`x,y,z; x,y,z; …`（分号/换行分隔点，逗号/空白分隔分量）。 */
export function parseVerticesText(text) {
  if (typeof text !== 'string' || text.trim() === '') return undefined
  const rows = text
    .split(/[;\n]/)
    .map((row) => row.trim())
    .filter((row) => row !== '')
  const vertices = []
  for (const row of rows) {
    const parts = row.split(/[,\s]+/).filter((part) => part !== '')
    if (parts.length !== 3) return undefined
    const values = parts.map((part) => Number(part))
    if (!values.every((value) => Number.isFinite(value))) return undefined
    vertices.push(values)
  }
  return vertices.length >= 2 ? vertices : undefined
}

/** 顶点数组 → 文本（与 `parseVerticesText` 互逆，便于预填/验收）。 */
export function formatVerticesText(vertices) {
  if (!Array.isArray(vertices)) return ''
  return vertices
    .map((point) => point.map((value) => String(Number(Number(value).toFixed(9)))).join(','))
    .join('; ')
}

/** 点坐标 → 三个输入框的初值。 */
function vecFields(prefix, label, point) {
  const axes = ['x', 'y', 'z']
  return axes.map((axis, index) => ({
    key: `${prefix}${axis}`,
    label: `${label} ${axis.toUpperCase()}（m）`,
    param: `${prefix}${axis}`,
    value: String(Number(Number(point?.[index] ?? 0).toFixed(9))),
  }))
}

function pointFromValues(values, prefix) {
  return [values[`${prefix}x`], values[`${prefix}y`], values[`${prefix}z`]]
}

const DEG = Math.PI / 180

/**
 * 打开「曲线参数…」对话框（R4）：按类型编辑 line/arc/ellipse/polyline。
 *
 * - line：起点/终点；
 * - arc：圆心/半径/起始角/终止角（度）；
 * - ellipse：中心/长半轴/短半轴/起始角/终止角（度）；
 * - polyline：顶点文本（分号分隔，可增删顶点）+ 闭合；
 * - polycurve/NURBS：不在这里逐参数编辑（段由 split/join 管理，控制点走
 *   控制点模式/权重对话框），调用方应先给可读原因。
 *
 * 提交走 `session.update(id, {shape})`：服务端整条 shape 替换，一条 undo。
 *
 * @returns {{ok:boolean, message?:string, opened?:boolean, focused?:boolean}}
 */
export function openTypedCurveEditDialog(api, options = {}) {
  const session = options.session
  const objectId = typeof options.objectId === 'string' ? options.objectId : ''
  if (objectId === '') {
    const message = t('cad3d.dialog.editing-curve-parameters-requires-an-object-id')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const state = session?.getState?.()
  const object = findObject(state?.document, objectId)
  const shape = curveShapeOf(object)
  if (shape === undefined || shape.kind === 'nurbs-curve' || shape.kind === 'polycurve') {
    const message =
      shape === undefined
        ? t('cad3d.dialog.object-p0-is-not-an-editable-curve', { p0: objectId })
        : t('cad3d.dialog.object-p0-is-a-p1-use-control-point-mode-split', { p0: objectId, p1: shape.kind })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const fields = []
  let title = t('cad3d.dialog.curve-parameters')
  let hintText = t('cad3d.dialog.coordinates-are-in-m-angles-in-degrees')
  if (shape.kind === 'line') {
    title = t('cad3d.dialog.line-parameters')
    fields.push(...vecFields('s', t('cad3d.panel.start'), shape.start), ...vecFields('e', t('cad3d.panel.end'), shape.end))
  } else if (shape.kind === 'arc') {
    title = t('cad3d.dialog.arc-parameters')
    fields.push(...vecFields('c', t('cad3d.panel.center'), shape.center))
    fields.push(
      { key: 'radius', label: t('cad3d.dialog.radius-m'), param: 'radius', value: String(shape.radius) },
      {
        key: 'start',
        label: t('cad3d.dialog.start-angle'),
        param: 'start',
        value: String(Number(((shape.startAngle / DEG) % 360).toFixed(6))),
      },
      {
        key: 'end',
        label: t('cad3d.dialog.end-angle'),
        param: 'end',
        value: String(Number(((shape.endAngle / DEG) % 360).toFixed(6))),
      },
    )
    hintText = t('cad3d.dialog.radius-must-be-0-angles-run-counterclockwise')
  } else if (shape.kind === 'ellipse') {
    title = t('cad3d.dialog.ellipse-parameters')
    fields.push(...vecFields('c', t('cad3d.panel.center-2'), shape.center))
    fields.push(
      {
        key: 'major',
        label: t('cad3d.dialog.semi-major-axis-m'),
        param: 'major',
        value: String(shape.majorRadius),
      },
      {
        key: 'minor',
        label: t('cad3d.dialog.semi-minor-axis-m'),
        param: 'minor',
        value: String(shape.minorRadius),
      },
      {
        key: 'start',
        label: t('cad3d.dialog.start-angle'),
        param: 'start',
        value: String(Number(((shape.startAngle / DEG) % 360).toFixed(6))),
      },
      {
        key: 'end',
        label: t('cad3d.dialog.end-angle'),
        param: 'end',
        value: String(Number(((shape.endAngle / DEG) % 360).toFixed(6))),
      },
    )
    hintText = t('cad3d.dialog.semi-major-semi-minor-0-angles-are-measured')
  } else {
    title = t('cad3d.dialog.polyline-parameters')
    fields.push({
      key: 'vertices',
      label: t('cad3d.dialog.vertices-x-y-z-x-y-z'),
      param: 'vertices',
      control: 'textarea',
      rows: 6,
      value: formatVerticesText(shape.vertices),
    })
    fields.push({
      key: 'closed',
      label: t('cad3d.panel.closed'),
      param: 'closed',
      control: 'checkbox',
      value: shape.closed === true,
    })
    hintText = t('cad3d.dialog.one-vertex-per-line-or-semicolon-with-x-y-z')
    // checkbox 在 wireForm 里走 Boolean 解析，不需要坐标解析。
  }

  const shell = openDialogShell(api, {
    id: GEO_TYPED_CURVE_EDIT_DIALOG_ID,
    title,
    description: t('cad3d.dialog.edit-the-p1-parameters-of-p0', { p0: objectId, p1: GEO_KIND_LABELS?.[shape.kind] ?? shape.kind }),
    dialogKind: 'typed-curve-edit',
    actionText: t('cad3d.dialog.edit-curve-parameters'),
    hintText,
    fields,
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.submitting'),
    session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map((field) => {
      if (field.control === 'checkbox') {
        return { ...field, parse: (value) => value === true }
      }
      if (field.control === 'textarea') {
        return { ...field, parse: (value) => parseVerticesText(value) }
      }
      if (field.key === 'radius' || field.key === 'major' || field.key === 'minor') {
        return { ...field, parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') }
      }
      return field
    }),
    validate: (values) => {
      if (shape.kind === 'line') {
        const start = pointFromValues(values, 's')
        const end = pointFromValues(values, 'e')
        const gap = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
        return gap <= 1e-12 ? { message: t('cad3d.dialog.the-line-start-and-end-points-coincide'), index: 3 } : null
      }
      if (shape.kind === 'arc' || shape.kind === 'ellipse') {
        if (values.end <= values.start) {
          return { message: t('cad3d.dialog.the-end-angle-must-be-greater-than-the-start'), index: fields.length - 1 }
        }
        if (shape.kind === 'ellipse' && values.major < values.minor) {
          return { message: t('cad3d.dialog.the-semi-major-axis-must-be-greater-than-or-2'), index: fields.length - 4 }
        }
      }
      if (shape.kind === 'polyline') {
        if (values.vertices === undefined) {
          return { message: t('cad3d.dialog.vertex-format-must-be-x-y-z-x-y-z-at-least-2'), index: 0 }
        }
        if (values.closed === true && values.vertices.length < 3) {
          return { message: t('cad3d.dialog.a-closed-polyline-needs-at-least-3-vertices'), index: 0 }
        }
      }
      return null
    },
    perform: (values) => {
      let patch
      if (shape.kind === 'line') {
        patch = { start: pointFromValues(values, 's'), end: pointFromValues(values, 'e') }
      } else if (shape.kind === 'arc') {
        patch = {
          center: pointFromValues(values, 'c'),
          radius: values.radius,
          startAngle: values.start * DEG,
          endAngle: values.end * DEG,
        }
      } else if (shape.kind === 'ellipse') {
        patch = {
          center: pointFromValues(values, 'c'),
          majorRadius: values.major,
          minorRadius: values.minor,
          startAngle: values.start * DEG,
          endAngle: values.end * DEG,
        }
      } else {
        patch = { vertices: values.vertices, closed: values.closed === true }
      }
      const edited = editCurveShape(shape, patch)
      if (edited.ok !== true) return { ok: false, message: edited.message }
      return session.update(objectId, { shape: edited.shape })
    },
    onSuccess: (result) => {
      const updated = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.updated-the-parameters-of-curve-p0', { p0: updated }), 'info')
    },
    actionText: t('cad3d.dialog.edit-curve-parameters'),
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.submitting'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── NURBS 曲线对话框（阶段 B） ─────────────────────── */

/**
 * 打开「创建 NURBS 控制点曲线」对话框（极点已在命令层拾取）。
 *
 * 节点是**推导值**：用户只填次数，knots/mults 按 clamped uniform 生成，避免
 * 让人手填一组不满足 `sum(mults)=poles+degree+1` 的数字。周期选项保留在
 * 表单里（文档/内核都支持），但本阶段只接开放曲线，勾选会在发请求前内联报错。
 *
 * @param {object} api
 * @param {{ session: object, pointIds: string[] }} options
 */
export function openNurbsDialog(api, options = {}) {
  const pointIds = Array.isArray(options.pointIds)
    ? options.pointIds.filter((id) => typeof id === 'string' && id !== '')
    : []
  if (pointIds.length < 2) {
    const message = t('cad3d.dialog.creating-a-nurbs-curve-requires-at-least-2')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const limit = nurbsDegreeLimit(pointIds.length)
  const defaultDegree = Math.min(NURBS_DEFAULT_DEGREE, limit)
  const shell = openDialogShell(api, {
    id: GEO_NURBS_DIALOG_ID,
    title: t('cad3d.dialog.create-nurbs-curve'),
    description: t('cad3d.dialog.poles-p0-p1-degree-1-p2', { p0: pointIds.join('、'), p1: pointIds.length, p2: limit }),
    dialogKind: 'nurbs',
    actionText: t('cad3d.dialog.create-nurbs-curve'),
    hintText:
      t('cad3d.dialog.poles-p0-degree-range-1-p1-default-p2', { p0: pointIds.join('、'), p1: limit, p2: defaultDegree }) +
      t('cad3d.dialog.knots-mults-are-generated-automatically-as'),
    fields: [
      { key: 'degree', label: t('cad3d.dialog.degree-1-p0', { p0: limit }), param: 'degree', value: String(defaultDegree) },
      { key: 'periodic', label: t('cad3d.dialog.periodic-closed-not-yet-supported'), param: 'periodic', control: 'checkbox', value: false },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'degree',
        label: t('cad3d.panel.degree'),
        parse: (text) => {
          const value = parseCoordinate(text)
          return value !== undefined && Number.isInteger(value) ? value : undefined
        },
        hint: t('cad3d.dialog.integer-from-1-to-p0', { p0: limit }),
      },
      { key: 'periodic', label: t('cad3d.dialog.periodic-closed'), parse: (value) => value === true },
    ],
    validate: (values) => {
      if (!(values.degree >= 1 && values.degree <= limit)) {
        return { message: t('cad3d.dialog.degree-must-be-between-1-and-p0-p1-poles', { p0: limit, p1: pointIds.length }), index: 0 }
      }
      if (values.periodic === true) {
        return {
          message: t('cad3d.dialog.only-open-nurbs-curves-are-supported-at-this'),
          index: 1,
        }
      }
      return null
    },
    perform: (values) => {
      const knots = clampedUniformKnots(values.degree, pointIds.length)
      if (knots === null) {
        return Promise.resolve({
          ok: false,
          message: t('cad3d.dialog.could-not-generate-clamped-knots-for-degree-p0', { p0: values.degree, p1: pointIds.length }),
        })
      }
      return options.session.create({
        kind: 'nurbs-curve',
        degree: values.degree,
        controlPoints: [...pointIds],
        knots: knots.knots,
        multiplicities: knots.multiplicities,
        periodic: false,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-nurbs-curve-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-nurbs-curve'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「编辑权重」对话框：恰一条 NURBS + 一个极点，把该极点权重改成 >0 的值。
 *
 * 非有理曲线先补成全 1 权重再改目标项（提交后文档带 weights；全 1 在 OCCT 里
 * 仍按非有理处理，是正确的数学语义）。一次提交 = 服务端一条 undo。
 *
 * @param {object} api
 * @param {{ session: object, objectId: string, pointIndex: number }} options
 */
export function openNurbsWeightDialog(api, options = {}) {
  const objectId = typeof options.objectId === 'string' ? options.objectId : ''
  const pointIndex = Number.isInteger(options.pointIndex) ? options.pointIndex : -1
  const document = options.session?.getState?.()?.document ?? null
  const object = findObjectInDocument(document, objectId)
  if (object === null || object.kind !== 'nurbs-curve') {
    const message = t('cad3d.dialog.weight-editing-requires-a-nurbs-curve-current-p0', { p0: objectId === '' ? t('cad3d.dialog.no-selection') : objectId })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  if (pointIndex < 0 || pointIndex >= poleCount) {
    const message = t('cad3d.dialog.weight-editing-requires-a-pole-index-0-p0', { p0: Math.max(poleCount - 1, 0) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const weights = nurbsWeightsOf(object, poleCount)
  const currentWeight = weights?.[pointIndex] ?? 1
  const poleId = object.controlPoints[pointIndex]
  const shell = openDialogShell(api, {
    id: GEO_NURBS_WEIGHT_DIALOG_ID,
    title: t('cad3d.dialog.edit-nurbs-weights'),
    description:
      t('cad3d.dialog.curve-p0-pole-p1-of-p2-current-weight', { p0: objectId, p1: pointIndex + 1, p2: poleId }) +
      `${formatPlainNumber(currentWeight)}（${weights === undefined ? t('cad3d.dialog.non-rational') : t('cad3d.panel.rational')}）。`,
    dialogKind: 'nurbs-weight',
    actionText: t('cad3d.dialog.edit-weight'),
    hintText:
      t('cad3d.dialog.curve-p0-pole-p1-p2-p3', { p0: objectId, p1: pointIndex + 1, p2: poleCount, p3: poleId }) +
      t('cad3d.dialog.weight-must-be-0-p0', { p0: weights === undefined ? t('cad3d.dialog.submitting-a-non-rational-curve-makes-it') : '' }),
    fields: [
      {
        key: 'weight',
        label: t('cad3d.dialog.weight-0'),
        param: 'weight',
        value: formatPlainNumber(currentWeight),
      },
    ],
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.applying'),
    session: options.session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'weight', label: t('cad3d.panel.weights'), parse: parseNurbsWeight, hint: t('cad3d.dialog.finite-number-greater-than-0') },
    ],
    perform: (values) => {
      const state = options.session?.getState?.() ?? {}
      const current = findObjectInDocument(state.document, objectId)
      if (current === null || current.kind !== 'nurbs-curve') {
        return Promise.resolve({ ok: false, message: t('cad3d.dialog.nurbs-curve-p0-no-longer-exists', { p0: objectId }) })
      }
      const next = weightsWithEdit(current, pointIndex, values.weight)
      if (next === null) {
        return Promise.resolve({ ok: false, message: t('cad3d.dialog.invalid-weight-or-pole-index-nothing-was') })
      }
      return options.session.update(objectId, { weights: next })
    },
    onSuccess: (result) => {
      const saved = findObjectInDocument(result?.document, objectId)
      const savedWeights =
        saved === null ? undefined : nurbsWeightsOf(saved, saved.controlPoints?.length ?? 0)
      api.notify?.(
        t('cad3d.dialog.updated-the-weight-of-pole-p1-on-p0-to', { p0: objectId, p1: pointIndex + 1 }) +
          `${formatPlainNumber(savedWeights?.[pointIndex] ?? currentWeight)}。`,
        'info',
      )
    },
    actionText: t('cad3d.dialog.edit-weight'),
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.applying'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「插入节点」对话框（P221）。
 *
 * 参数只有 `u` 与 `times`；`u` 是**内核曲线参数**（OCCT 参数空间），不是归一化
 * 0..1。范围取自文档的 distinct knots 首尾（clamped 曲线就是实际参数区间），
 * 并在表单里说清；端点由客户端先拦下（内核也会拒绝，但一条内联错误更可操作）。
 * 内核与文档写入由 `index.js` 注入的 `perform` 完成——本函数只收参数、显示
 * 失败原文。
 *
 * @param {object} api
 * @param {{object: object, perform: (values:{u:number, times:number})=>Promise<object>}} options
 */
export function openNurbsKnotInsertDialog(api, options = {}) {
  const object = options.object
  if (object === null || typeof object !== 'object' || object.kind !== 'nurbs-curve') {
    const message = t('cad3d.dialog.inserting-a-knot-requires-exactly-1-selected')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const degree = Number.isInteger(object.degree) ? object.degree : 0
  const knots = Array.isArray(object.knots) ? object.knots : []
  const start = knots[0]
  const end = knots[knots.length - 1]
  if (degree < 1 || !Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    const message = t('cad3d.dialog.curve-p0-has-incomplete-knot-data-a-knot-cannot', { p0: String(object.id) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  const defaultU = start + (end - start) / 2

  const shell = openDialogShell(api, {
    id: GEO_NURBS_KNOT_INSERT_DIALOG_ID,
    title: t('cad3d.dialog.insert-nurbs-knot'),
    description:
      t('cad3d.dialog.curve-p0-degree-p1-p2-poles', { p0: String(object.id), p1: degree, p2: poleCount }) +
      t('cad3d.dialog.parameter-range-p0-p1', { p0: formatPlainNumber(start), p1: formatPlainNumber(end) }),
    dialogKind: 'nurbs-knot-insert',
    actionText: t('cad3d.dialog.insert-knot'),
    hintText:
      t('cad3d.dialog.curve-p0-u-is-an-occt-curve-parameter-not', { p0: String(object.id) }) +
      t('cad3d.dialog.it-must-lie-strictly-inside-p0-p1', { p0: formatPlainNumber(start), p1: formatPlainNumber(end) }) +
      t('cad3d.dialog.times-is-an-integer-from-1-to-p0-inserting-does', { p0: degree }),
    fields: [
      {
        key: 'u',
        label: t('cad3d.dialog.parameter-u-p0-p1-excluding-endpoints', { p0: formatPlainNumber(start), p1: formatPlainNumber(end) }),
        param: 'u',
        value: formatPlainNumber(defaultU),
      },
      {
        key: 'times',
        label: t('cad3d.dialog.insert-count-times-1-p0', { p0: degree }),
        param: 'times',
        value: '1',
      },
    ],
    submitText: t('cad3d.dialog.insert'),
    busyText: t('cad3d.dialog.inserting'),
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'u',
        label: t('cad3d.dialog.parameter-u'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.curve-parameter-strictly-inside-p0-p1', { p0: formatPlainNumber(start), p1: formatPlainNumber(end) }),
      },
      {
        key: 'times',
        label: t('cad3d.dialog.insert-count'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: t('cad3d.dialog.integer-from-1-to-p0', { p0: degree }),
      },
    ],
    validate: (values) => {
      if (!(values.u > start && values.u < end)) {
        return {
          message:
            t('cad3d.dialog.u-must-lie-strictly-inside-the-curve-parameter', { p0: formatPlainNumber(start) }) +
            t('cad3d.dialog.p0-endpoints-cannot-be-inserted', { p0: formatPlainNumber(end) }),
          index: 0,
        }
      }
      if (!(values.times >= 1 && values.times <= degree)) {
        return { message: t('cad3d.dialog.insert-count-times-must-be-from-1-to-p0', { p0: degree }), index: 1 }
      }
      return null
    },
    perform: (values) => options.perform({ u: values.u, times: values.times }),
    actionText: t('cad3d.dialog.insert-knot'),
    submitText: t('cad3d.dialog.insert'),
    busyText: t('cad3d.dialog.inserting'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/**
 * 打开「删除节点」对话框（P221）。
 *
 * `index` 是 **1 基 distinct 节点下标**（与文档 `knots` 数组一致），首尾节点
 * 不能删除；`times` 上限取该节点重数与次数中的较小者。几何删除是否真的保形
 * 只有内核知道——不保形时 422 原文显示在表单里，文档零写入。
 *
 * @param {object} api
 * @param {{object: object, perform: (values:{index:number, times:number})=>Promise<object>}} options
 */
export function openNurbsKnotRemoveDialog(api, options = {}) {
  const object = options.object
  if (object === null || typeof object !== 'object' || object.kind !== 'nurbs-curve') {
    const message = t('cad3d.dialog.deleting-a-knot-requires-exactly-1-selected')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const degree = Number.isInteger(object.degree) ? object.degree : 0
  const knots = Array.isArray(object.knots) ? object.knots : []
  const multiplicities = Array.isArray(object.multiplicities) ? object.multiplicities : []
  if (
    degree < 1 ||
    knots.length < 2 ||
    knots.length !== multiplicities.length ||
    !knots.every((knot) => Number.isFinite(knot)) ||
    !multiplicities.every((multiplicity) => Number.isInteger(multiplicity) && multiplicity >= 1)
  ) {
    const message = t('cad3d.dialog.curve-p0-has-incomplete-knot-data-a-knot-cannot-2', { p0: String(object.id) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  const defaultIndex = knots.length > 2 ? 2 : 1
  const defaultMultiplicity = Math.min(
    degree,
    Number.isInteger(multiplicities[defaultIndex - 1]) ? multiplicities[defaultIndex - 1] : 1,
  )

  const shell = openDialogShell(api, {
    id: GEO_NURBS_KNOT_REMOVE_DIALOG_ID,
    title: t('cad3d.dialog.remove-nurbs-knot'),
    description:
      t('cad3d.dialog.curve-p0-degree-p1-p2-poles', { p0: String(object.id), p1: degree, p2: poleCount }) +
      `knots [${knots.map((knot) => formatPlainNumber(knot)).join(',')}]、` +
      `mults [${multiplicities.join(',')}]。`,
    dialogKind: 'nurbs-knot-remove',
    actionText: t('cad3d.dialog.delete-knot'),
    hintText:
      t('cad3d.dialog.curve-p0-the-index-is-the-distinct-knot-index-1', { p0: String(object.id) }) +
      t('cad3d.dialog.the-first-and-last-knots-cannot-be-deleted') +
      t('cad3d.dialog.if-the-shape-cannot-be-preserved-the-kernel'),
    fields: [
      {
        key: 'index',
        label: t('cad3d.dialog.knot-index-1-p0', { p0: knots.length }),
        param: 'index',
        value: String(defaultIndex),
      },
      {
        key: 'times',
        label: t('cad3d.dialog.delete-count-times-1-min-degree-multiplicity'),
        param: 'times',
        value: String(defaultMultiplicity),
      },
    ],
    submitText: t('cad3d.dialog.delete'),
    busyText: t('cad3d.dialog.deleting'),
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'index',
        label: t('cad3d.dialog.knot-index'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: t('cad3d.dialog.integer-from-1-to-p0-1-based', { p0: knots.length }),
      },
      {
        key: 'times',
        label: t('cad3d.dialog.delete-count'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: t('cad3d.dialog.positive-integer'),
      },
    ],
    validate: (values) => {
      if (!(values.index >= 1 && values.index <= knots.length)) {
        return { message: t('cad3d.dialog.knot-index-must-be-from-1-to-p0', { p0: knots.length }), index: 0 }
      }
      if (values.index === 1 || values.index === knots.length) {
        return {
          message: t('cad3d.dialog.the-first-and-last-knots-indices-1-and-p0', { p0: knots.length }),
          index: 0,
        }
      }
      const multiplicity = multiplicities[values.index - 1]
      const limit = Math.min(degree, multiplicity)
      if (!(values.times >= 1 && values.times <= limit)) {
        return {
          message:
            t('cad3d.dialog.delete-count-times-must-be-from-1-to-p0-knot', { p0: limit, p1: multiplicity, p2: degree }),
          index: 1,
        }
      }
      return null
    },
    perform: (values) => options.perform({ index: values.index, times: values.times }),
    actionText: t('cad3d.dialog.delete-knot'),
    submitText: t('cad3d.dialog.delete'),
    busyText: t('cad3d.dialog.deleting'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/** 在文档里按 id 找对象；缺文档/坏数组时返回 null（对话框不抛异常）。 */
function findObjectInDocument(document, objectId) {
  if (document === null || typeof document !== 'object') return null
  if (!Array.isArray(document.objects)) return null
  return document.objects.find((object) => object?.id === objectId && object !== null) ?? null
}

/* ─────────────────────── 曲线编辑对话框（P174/M2b） ─────────────────────── */

/** 曲线编辑对话框的公共前置检查：源 id 必须存在。 */
function requireCurveSource(api, options, actionText) {
  const sourceId = typeof options.sourceId === 'string' ? options.sourceId : ''
  if (sourceId === '') {
    const message = t('cad3d.dialog.p0-requires-selecting-a-curve-first', { p0: actionText })
    api?.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  return { sourceId }
}

/**
 * 打开「偏移曲线」对话框。
 *
 * 距离单位米：正 = 外扩（圆/弧/椭圆半径增大），负 = 内缩；0 是源曲线本身，
 * 在客户端先拦下（零请求）。样条源由命令层禁用——内核 offset 只支持圆/弧/椭圆。
 */
export function openCurveOffsetDialog(api, options = {}) {
  const source = requireCurveSource(api, options, t('cad3d.dialog.offset-curve'))
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_OFFSET_DIALOG_ID,
    title: t('cad3d.dialog.offset-curve'),
    description: t('cad3d.dialog.source-curve-p0-offset-distance-in-meters-m', { p0: sourceId }),
    dialogKind: 'curve-offset',
    actionText: t('cad3d.dialog.offset-curve'),
    hintText: t('cad3d.dialog.source-curve-p0-positive-outward-negative', { p0: sourceId }),
    fields: [{ key: 'distance', label: t('cad3d.dialog.distance-m'), param: 'distance', value: '0.5' }],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [{ key: 'distance', label: t('cad3d.dialog.distance-m'), hint: t('cad3d.dialog.non-zero-decimal-in-meters') }],
    validate: (values) =>
      values.distance === 0
        ? { message: t('cad3d.dialog.the-offset-distance-cannot-be-0-zero-offset-is'), index: 0 }
        : null,
    perform: (values) => {
      // R4：类型化圆弧解析保型（半径 ± 距离，仍是 arc）；非圆椭圆的精确
      // 偏移不是椭圆，显式 warning 后回落内核 offset-curve（近似），不伪装保型。
      const state = options.session.getState?.()
      const sourceObject = findObject(state?.document, sourceId)
      const shape = curveShapeOf(sourceObject)
      if (shape !== undefined && shape.kind !== 'nurbs-curve') {
        const offset = offsetCurveShape(shape, values.distance)
        if (offset.ok === true) {
          if (offset.warning !== undefined) api.notify?.(offset.warning, 'warn')
          const spec = typedCurveCreateSpec(offset.shape)
          if (spec === undefined) return { ok: false, message: t('cad3d.dialog.failed-to-construct-the-offset-result') }
          return options.session.create(spec)
        }
        if (offset.approximate === true) {
          api.notify?.(
            t('cad3d.dialog.p0-fell-back-to-offset-curve-kernel', { p0: offset.message }),
            'warn',
          )
          return options.session.create({
            kind: 'offset-curve',
            source: sourceId,
            distance: values.distance,
          })
        }
        return { ok: false, message: offset.message }
      }
      return options.session.create({
        kind: 'offset-curve',
        source: sourceId,
        distance: values.distance,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-offset-curve-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.offset-curve'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「修剪曲线」对话框：归一化参数 start/end（0..1，start<end）。
 *
 * 与内核 `trimGeoCurve` 同口径；区间外的值在客户端先报错，不发注定 422 的请求。
 */
export function openCurveTrimDialog(api, options = {}) {
  const source = requireCurveSource(api, options, t('cad3d.dialog.trim-curve'))
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_TRIM_DIALOG_ID,
    title: t('cad3d.dialog.trim-curve'),
    description: t('cad3d.dialog.source-curve-p0-the-interval-uses-normalized', { p0: sourceId }),
    dialogKind: 'curve-trim',
    actionText: t('cad3d.dialog.trim-curve'),
    hintText: t('cad3d.dialog.source-curve-p0-start-end-are-normalized', { p0: sourceId }),
    fields: [
      { key: 'start', label: 'start（0..1）', param: 'start', value: '0' },
      { key: 'end', label: 'end（0..1）', param: 'end', value: '0.5' },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'start', label: 'start（0..1）', hint: t('cad3d.dialog.decimal-from-0-to-1') },
      { key: 'end', label: 'end（0..1）', hint: t('cad3d.dialog.decimal-from-0-to-1') },
    ],
    validate: (values) => {
      if (values.start < 0 || values.start > 1) {
        return { message: t('cad3d.dialog.start-must-be-within-0-1-0-is-the-curve-start'), index: 0 }
      }
      if (values.end < 0 || values.end > 1) {
        return { message: t('cad3d.dialog.end-must-be-within-0-1-1-is-the-curve-end'), index: 1 }
      }
      if (!(values.end > values.start)) {
        return { message: t('cad3d.dialog.end-must-be-greater-than-start-the-interval'), index: 1 }
      }
      return null
    },
    perform: (values) =>
      options.session.create({
        kind: 'trimmed-curve',
        source: sourceId,
        start: values.start,
        end: values.end,
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-trimmed-curve-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.trim-curve'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「分割曲线」对话框：逗号分隔的内部分割点，如 `0.25,0.5`。
 *
 * 生成 N+1 个 trimmed-curve 区间，用**批量端点**一次提交（一条 undo），成功后
 * 会话选中第一段。参数在客户端先解析（升序、去重、0..1 内部），避免半批失败。
 */
export function openCurveSplitDialog(api, options = {}) {
  const source = requireCurveSource(api, options, t('cad3d.dialog.split-curve'))
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_SPLIT_DIALOG_ID,
    title: t('cad3d.dialog.split-curve'),
    description: t('cad3d.dialog.source-curve-p0-enter-interior-split-points', { p0: sourceId }),
    dialogKind: 'curve-split',
    actionText: t('cad3d.dialog.split-curve'),
    hintText:
      t('cad3d.dialog.source-curve-p0-interior-split-points-are', { p0: sourceId }) +
      t('cad3d.dialog.for-example-0-25-0-5-splits-it-into-3-segments'),
    fields: [
      {
        key: 'parameters',
        label: t('cad3d.dialog.split-points-comma-separated'),
        param: 'parameters',
        value: '0.25,0.5',
        inputMode: 'text',
      },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'createBatch',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'parameters',
        label: t('cad3d.dialog.split-points-comma-separated'),
        hint: t('cad3d.dialog.comma-separated-decimals-between-0-and-1'),
        // 这里只判“非空文本”，具体参数校验交给 parseSplitParameters，
        // 这样错误文案能指出是哪个值不合法。
        parse: (text) => (typeof text === 'string' && text.trim() !== '' ? text : undefined),
      },
    ],
    validate: (values) => {
      const parsed = parseSplitParameters(values.parameters)
      return parsed.ok ? null : { message: parsed.message, index: 0 }
    },
    perform: (values) => {
      const parsed = parseSplitParameters(values.parameters)
      if (!parsed.ok) return { ok: false, message: parsed.message }
      const built = buildSplitPayloads(sourceId, parsed.parameters)
      if (!built.ok) return { ok: false, message: built.message }
      return options.session.createBatch(built.payloads)
    },
    onSuccess: (result) => {
      const count = Array.isArray(result.ids) ? result.ids.length : 0
      api.notify?.(t('cad3d.dialog.created-p0-trimmed-curve-segments-one-undo', { p0: count }), 'info')
    },
    actionText: t('cad3d.dialog.split-curve'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 网格对话框（P176/M5b） ─────────────────────── */

/** 网格对话框的公共前置检查：对象 id 与网格会话能力。 */
function requireMeshTarget(api, options, actionText) {
  const objectId = typeof options.objectId === 'string' ? options.objectId : ''
  if (objectId === '') {
    const message = t('cad3d.dialog.p0-requires-selecting-a-mesh-object-first', { p0: actionText })
    api?.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  return { objectId }
}

/**
 * 打开「网格布尔」对话框：恰选两个网格，a/b 的顺序由命令层按对象列表排好。
 *
 * 运算结果由内核产出**新**网格并写文档；输入对象保留。成功提示里带结果 id，
 * 对话框不自己选对象（`booleanToDocument` 会选中新对象）。
 *
 * @param {object} api
 * @param {{
 *   meshSession: object,
 *   meshes: Array<{id:string, label?:string}>,
 * }} options
 */
export function openMeshBooleanDialog(api, options = {}) {
  const meshes = Array.isArray(options.meshes)
    ? options.meshes.filter((mesh) => typeof mesh?.id === 'string' && mesh.id !== '')
    : []
  if (meshes.length !== 2) {
    const message = t('cad3d.dialog.mesh-boolean-requires-exactly-2-meshes', { p0: meshes.length })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const [first, second] = meshes
  const labelOf = (mesh) =>
    typeof mesh.label === 'string' && mesh.label !== '' ? `${mesh.id}（${mesh.label}）` : mesh.id

  const shell = openDialogShell(api, {
    id: GEO_MESH_BOOLEAN_DIALOG_ID,
    title: t('cad3d.dialog.mesh-boolean'),
    description: t('cad3d.dialog.a-p0-b-p1-order-follows-selection-first-group-a', { p0: labelOf(first), p1: labelOf(second) }),
    dialogKind: 'mesh-boolean',
    actionText: t('cad3d.dialog.mesh-boolean'),
    hintText:
      `a：${labelOf(first)}；b：${labelOf(second)}。` +
      t('cad3d.dialog.union-difference-a-b-intersection-input-objects'),
    fields: [
      {
        key: 'op',
        label: t('cad3d.dialog.boolean-operation'),
        param: 'op',
        control: 'select',
        value: 'union',
        options: [
          { value: 'union', label: t('cad3d.dialog.union') },
          { value: 'difference', label: t('cad3d.dialog.difference-a-b') },
          { value: 'intersection', label: t('cad3d.dialog.intersection') },
        ],
      },
    ],
    submitText: t('cad3d.dialog.run'),
    busyText: t('cad3d.dialog.computing'),
    session: options.meshSession,
    requireMethod: 'booleanToDocument',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'op',
        label: t('cad3d.dialog.boolean-operation'),
        parse: (text) => parseMeshBooleanOp(text),
        hint: 'union / difference / intersection',
      },
    ],
    validate: (values) =>
      parseMeshBooleanOp(values.op) === undefined
        ? { message: t('cad3d.dialog.choose-a-valid-boolean-operation'), index: 0 }
        : null,
    perform: (values) =>
      options.meshSession.booleanToDocument(first.id, second.id, values.op),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      const triangles = Number.isFinite(result.info?.triangleCount)
        ? t('cad3d.dialog.p0-triangles', { p0: result.info.triangleCount })
        : ''
      api.notify?.(t('cad3d.dialog.created-mesh-boolean-result-p0-p1', { p0: created, p1: triangles }), 'info')
    },
    actionText: t('cad3d.dialog.mesh-boolean'),
    submitText: t('cad3d.dialog.run'),
    busyText: t('cad3d.dialog.computing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「减面」对话框：目标三角数比例 0.05–0.95（0.5 = 减半）。
 *
 * 结果替换原对象（一条 undo）；越界比例在客户端先拦下、零请求。
 *
 * @param {object} api
 * @param {{ meshSession: object, objectId: string, triangleCount?: number }} options
 */
export function openMeshSimplifyDialog(api, options = {}) {
  const target = requireMeshTarget(api, options, t('cad3d.dialog.decimate'))
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? t('cad3d.dialog.currently-p0-triangles', { p0: options.triangleCount })
    : ''

  const shell = openDialogShell(api, {
    id: GEO_MESH_SIMPLIFY_DIALOG_ID,
    title: t('cad3d.dialog.decimate'),
    description: t('cad3d.dialog.object-p0-reduce-the-triangle-count-to-the', { p0: objectId, p1: triangleText }),
    dialogKind: 'mesh-simplify',
    actionText: t('cad3d.dialog.decimate'),
    hintText:
      t('cad3d.dialog.object-p0-p1', { p0: objectId, p1: triangleText }) +
      t('cad3d.dialog.ratio-0-05-0-95-0-5-half-the-triangles-the'),
    fields: [
      {
        key: 'ratio',
        label: t('cad3d.dialog.target-ratio-0-05-0-95'),
        param: 'ratio',
        value: '0.5',
      },
    ],
    submitText: t('cad3d.dialog.decimate'),
    busyText: t('cad3d.dialog.decimating'),
    session: options.meshSession,
    requireMethod: 'simplifyToDocument',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'ratio',
        label: t('cad3d.dialog.target-ratio-0-05-0-95'),
        // parse 返回数字或 undefined；范围/空值文案由 validate 统一给，避免
        // 通用解析器先报一句“不是有效数字”把真正的范围原因盖掉。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-between-0-05-and-0-95'),
      },
    ],
    validate: (values) => {
      const parsed = parseMeshSimplifyRatio(String(values.ratio))
      return parsed.ok ? null : { message: parsed.message, index: 0 }
    },
    perform: (values) => options.meshSession.simplifyToDocument(objectId, values.ratio),
    onSuccess: (result) => {
      const before = Number.isFinite(result.beforeTriangleCount)
        ? `${result.beforeTriangleCount} → `
        : ''
      const after = Number.isFinite(result.triangleCount)
        ? t('cad3d.dialog.p0-triangles-2', { p0: result.triangleCount })
        : t('cad3d.panel.done')
      api.notify?.(t('cad3d.dialog.decimated-p0-p1', { p0: before, p1: after }), 'info')
    },
    actionText: t('cad3d.dialog.decimate'),
    submitText: t('cad3d.dialog.decimate'),
    busyText: t('cad3d.dialog.decimating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「重网格」对话框：目标边长（m，0/留空=自动）、迭代次数 1–100、
 * 保持边界 / 投影回曲面两个开关。
 *
 * 默认目标边长用当前网格的平均边长（`index.js` 从文档几何算好传入）；用户
 * 填 0 或留空就交给内核的缺省行为（同样取输入平均边长）。参数在客户端先
 * 校验（零请求），结果替换原对象（一条 undo），成功提示带三角数/目标/体积。
 *
 * @param {object} api
 * @param {{
 *   meshSession: object,
 *   objectId: string,
 *   triangleCount?: number,
 *   averageEdgeLength?: number,
 * }} options
 */
export function openMeshRemeshDialog(api, options = {}) {
  const target = requireMeshTarget(api, options, t('cad3d.dialog.remesh'))
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? t('cad3d.dialog.currently-p0-triangles', { p0: options.triangleCount })
    : ''
  const averageEdgeLength =
    Number.isFinite(options.averageEdgeLength) && options.averageEdgeLength > 0
      ? options.averageEdgeLength
      : undefined
  const averageText =
    averageEdgeLength === undefined
      ? ''
      : t('cad3d.dialog.current-average-edge-length-p0-m', { p0: Number(averageEdgeLength.toFixed(3)) })
  const defaultTarget =
    averageEdgeLength === undefined ? '' : String(Number(averageEdgeLength.toFixed(4)))
  const targetLabel = t('cad3d.dialog.target-edge-length-m-0-empty-automatic')

  const shell = openDialogShell(api, {
    id: GEO_MESH_REMESH_DIALOG_ID,
    title: t('cad3d.dialog.remesh'),
    description: t('cad3d.dialog.object-p0-retriangulate-uniformly-at-the-target', { p0: objectId }),
    dialogKind: 'mesh-remesh',
    actionText: t('cad3d.dialog.remesh'),
    hintText:
      t('cad3d.dialog.object-p0-p1-p2', { p0: objectId, p1: triangleText, p2: averageText }) +
      t('cad3d.dialog.target-edge-length-is-in-meters-0-or-empty') +
      t('cad3d.dialog.iterations-1-100-keep-boundary-lets-boundary') +
      t('cad3d.dialog.the-result-replaces-the-object-directly-and-can'),
    fields: [
      {
        key: 'targetEdgeLength',
        label: targetLabel,
        param: 'targetEdgeLength',
        value: defaultTarget,
        placeholder: t('cad3d.dialog.automatic-current-average-mesh-edge-length'),
      },
      {
        key: 'iterations',
        label: t('cad3d.dialog.iterations-1-100'),
        param: 'iterations',
        value: '5',
      },
      {
        key: 'preserveBoundary',
        label: t('cad3d.dialog.keep-boundary'),
        param: 'preserveBoundary',
        control: 'checkbox',
        value: true,
      },
      {
        key: 'projectToSurface',
        label: t('cad3d.dialog.project-to-surface'),
        param: 'projectToSurface',
        control: 'checkbox',
        value: true,
      },
    ],
    submitText: t('cad3d.dialog.remesh'),
    busyText: t('cad3d.dialog.remeshing'),
    session: options.meshSession,
    requireMethod: 'remeshObject',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'targetEdgeLength',
        label: targetLabel,
        // 空白交给 validate 解释成「自动」；非数字在这里返回 undefined 走通用
        // 提示，负数/0 先解析成数字再让 validate 给范围文案。
        parse: (text) => {
          if (typeof text !== 'string') return undefined
          const trimmed = text.trim()
          if (trimmed === '') return null
          const value = Number(trimmed)
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.positive-number-m-0-or-empty-automatic'),
      },
      {
        key: 'iterations',
        label: t('cad3d.dialog.iterations-1-100'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.integer-from-1-to-100'),
      },
      { key: 'preserveBoundary', label: t('cad3d.dialog.keep-boundary') },
      { key: 'projectToSurface', label: t('cad3d.dialog.project-to-surface') },
    ],
    validate: (values) => {
      const edgeText =
        values.targetEdgeLength === null ? '' : String(values.targetEdgeLength)
      const edge = parseMeshRemeshTargetEdgeLength(edgeText)
      if (!edge.ok) return { message: edge.message, index: 0 }
      const iterations = parseMeshRemeshIterations(String(values.iterations))
      if (!iterations.ok) return { message: iterations.message, index: 1 }
      return null
    },
    perform: (values) => {
      const edgeText =
        values.targetEdgeLength === null ? '' : String(values.targetEdgeLength)
      const edge = parseMeshRemeshTargetEdgeLength(edgeText)
      const iterations = parseMeshRemeshIterations(String(values.iterations))
      return options.meshSession.remeshObject(objectId, {
        targetEdgeLength: edge.ok ? edge.value : undefined,
        iterations: iterations.ok ? iterations.value : undefined,
        preserveBoundary: values.preserveBoundary === true,
        projectToSurface: values.projectToSurface === true,
      })
    },
    onSuccess: (result) => {
      api.notify?.(formatMeshRemeshNotice(result), 'info')
    },
    inlineFailure: true,
    actionText: t('cad3d.dialog.remesh'),
    submitText: t('cad3d.dialog.remesh'),
    busyText: t('cad3d.dialog.remeshing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「四边重网格」对话框：目标边长（m，**必填**）+ 可选目标面数提示。
 *
 * 提交动作是**预览**（不写文档）：结果的质量报告（四边覆盖率/奇异点/边界/
 * 面积体积偏差/耗时）进 dock 提示行与通知；用户点「应用」才写文档（一条 undo）。
 * 目标面数只是提示——p288 的契约是目标边长，不承诺面数；这里只把它带去对照。
 *
 * @param {object} api
 * @param {{
 *   meshSession: object,
 *   objectId: string,
 *   triangleCount?: number,
 *   averageEdgeLength?: number,
 *   suggestedEdgeLength?: number,
 *   onPreview?: (result: object, options: object) => void,
 * }} options
 */
export function openMeshQuadRemeshDialog(api, options = {}) {
  const target = requireMeshTarget(api, options, t('cad3d.dialog.quad-remesh'))
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? t('cad3d.dialog.currently-p0-triangles', { p0: options.triangleCount })
    : ''
  const suggested =
    Number.isFinite(options.suggestedEdgeLength) && options.suggestedEdgeLength > 0
      ? options.suggestedEdgeLength
      : Number.isFinite(options.averageEdgeLength) && options.averageEdgeLength > 0
        ? options.averageEdgeLength
        : undefined
  const defaultEdge =
    suggested === undefined ? '' : String(Number(suggested.toFixed(4)))

  const shell = openDialogShell(api, {
    id: GEO_MESH_QUADREMESH_DIALOG_ID,
    title: t('cad3d.dialog.quad-remesh'),
    description: t('cad3d.dialog.object-p0-generate-a-quad-dominant-mesh-at-the', { p0: objectId }),
    dialogKind: 'mesh-quadremesh',
    actionText: t('cad3d.dialog.quad-remesh'),
    hintText:
      t('cad3d.dialog.object-p0-p1', { p0: objectId, p1: triangleText }) +
      t('cad3d.dialog.target-edge-length-is-the-primary-parameter') +
      t('cad3d.dialog.target-face-count-is-only-a-reference-hint-it') +
      t('cad3d.dialog.submit-first-previews-a-quality-report-without'),
    fields: [
      {
        key: 'targetEdgeLength',
        label: t('cad3d.dialog.target-edge-length-m-required'),
        param: 'targetEdgeLength',
        value: defaultEdge,
        placeholder: t('cad3d.dialog.e-g-0-05'),
      },
      {
        key: 'targetQuadCount',
        label: t('cad3d.dialog.target-face-count-hint-optional'),
        param: 'targetQuadCount',
        value: '',
        placeholder: t('cad3d.dialog.e-g-1000-for-reference-only'),
      },
    ],
    submitText: t('cad3d.dialog.preview'),
    busyText: t('cad3d.dialog.quad-remeshing'),
    session: options.meshSession,
    requireMethod: 'previewEdit',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'targetEdgeLength',
        label: t('cad3d.dialog.target-edge-length-m-required'),
        parse: (text) => {
          if (typeof text !== 'string') return undefined
          const trimmed = text.trim()
          if (trimmed === '') return null
          const value = Number(trimmed)
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.positive-number-m'),
      },
      {
        key: 'targetQuadCount',
        label: t('cad3d.dialog.target-face-count-hint'),
        parse: (text) => {
          if (typeof text !== 'string') return undefined
          const trimmed = text.trim()
          if (trimmed === '') return null
          const value = Number(trimmed)
          return Number.isInteger(value) ? value : undefined
        },
        hint: t('cad3d.dialog.integer-1-optional'),
      },
    ],
    validate: (values) => {
      const edge = parseMeshQuadRemeshEdgeLength(
        values.targetEdgeLength === null ? '' : String(values.targetEdgeLength),
      )
      if (!edge.ok) return { message: edge.message, index: 0 }
      const hint = parseMeshQuadRemeshHint(
        values.targetQuadCount === null ? '' : String(values.targetQuadCount),
      )
      if (!hint.ok) return { message: hint.message, index: 1 }
      return null
    },
    perform: (values) => {
      const edge = parseMeshQuadRemeshEdgeLength(
        values.targetEdgeLength === null ? '' : String(values.targetEdgeLength),
      )
      const hint = parseMeshQuadRemeshHint(
        values.targetQuadCount === null ? '' : String(values.targetQuadCount),
      )
      const request = {}
      if (edge.ok) request.targetEdgeLength = edge.value
      if (hint.ok && hint.value !== undefined) request.targetQuadCount = hint.value
      return options.meshSession.previewEdit(objectId, 'quadremesh', request)
    },
    onSuccess: (result) => {
      const quality = result?.quality ?? null
      const quads = Number.isFinite(quality?.quadCount)
        ? t('cad3d.dialog.quads-p0-p1', { p0: quality.quadCount, p1: quality.faceCount })
        : t('cad3d.dialog.quad-mesh-generated')
      const elapsed = Number.isFinite(quality?.elapsedMs)
        ? t('cad3d.dialog.took-p0-ms', { p0: Math.round(quality.elapsedMs) })
        : ''
      api.notify?.(t('cad3d.dialog.quad-remesh-preview-p0-p1-click-apply-to-write', { p0: quads, p1: elapsed }), 'info')
      options.onPreview?.(result, {
        targetEdgeLength: Number.isFinite(quality?.targetEdgeLength)
          ? quality.targetEdgeLength
          : undefined,
      })
    },
    inlineFailure: true,
    actionText: t('cad3d.dialog.quad-remesh'),
    submitText: t('cad3d.dialog.preview'),
    busyText: t('cad3d.dialog.quad-remeshing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「导出网格」对话框：选择 obj / stl / ply。
 *
 * 内核返回的文件名与字节都原样使用：下载动作由 `options.download` 注入
 * （`index.js` 负责 Blob/`<a download>`），对话框只做参数与错误显示。
 *
 * @param {object} api
 * @param {{
 *   meshSession: object,
 *   objectId: string,
 *   download?: (result: object) => void,
 * }} options
 */
export function openMeshExportDialog(api, options = {}) {
  const target = requireMeshTarget(api, options, t('cad3d.dialog.export-mesh'))
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId

  const shell = openDialogShell(api, {
    id: GEO_MESH_EXPORT_DIALOG_ID,
    title: t('cad3d.dialog.export-mesh'),
    description: t('cad3d.dialog.object-p0-choose-an-exchange-format-and', { p0: objectId }),
    dialogKind: 'mesh-export',
    actionText: t('cad3d.dialog.export-mesh'),
    hintText: t('cad3d.dialog.object-p0-obj-stl-ply-are-all-triangle-meshes', { p0: objectId }),
    fields: [
      {
        key: 'format',
        label: t('cad3d.dialog.format'),
        param: 'format',
        control: 'select',
        value: 'obj',
        options: [
          { value: 'obj', label: 'OBJ' },
          { value: 'stl', label: 'STL' },
          { value: 'ply', label: 'PLY' },
        ],
      },
    ],
    submitText: t('cad3d.dialog.export'),
    busyText: t('cad3d.dialog.exporting'),
    session: options.meshSession,
    requireMethod: 'exportObject',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'format',
        label: t('cad3d.dialog.format'),
        parse: (text) => parseMeshExportFormat(text),
        hint: 'obj / stl / ply',
      },
    ],
    validate: (values) =>
      parseMeshExportFormat(values.format) === undefined
        ? { message: t('cad3d.dialog.choose-a-valid-mesh-format'), index: 0 }
        : null,
    perform: async (values) => {
      const result = await options.meshSession.exportObject(objectId, values.format)
      if (!result.ok) return result
      if (typeof options.download === 'function') {
        try {
          options.download(result)
        } catch (error) {
          return {
            ok: false,
            message: t('cad3d.dialog.failed-to-download-mesh-p0', { p0: error instanceof Error ? error.message : String(error) }),
          }
        }
      }
      return result
    },
    onSuccess: (result) => {
      api.notify?.(t('cad3d.dialog.exported-mesh-p0', { p0: result.filename }), 'info')
    },
    actionText: t('cad3d.dialog.export-mesh'),
    submitText: t('cad3d.dialog.export'),
    busyText: t('cad3d.dialog.exporting'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── B-rep 编辑对话框（P181/M4） ─────────────────────── */

/**
 * 打开 B-rep 参数对话框（圆角/倒角/抽壳/偏移/加厚共用外壳）。
 *
 * 参数只有一项（radius / distance / thickness）；内核流程由 `index.js` 注入
 * 的 `perform` 执行——本函数只负责"参数解析 + 校验 + 失败原文留窗"。
 * `<form data-geo-dialog="brep-<kind>">` 与 `<input data-geo-param="...">`
 * 是验收脚本的稳定定位点。
 *
 * @param {object} api
 * @param {{
 *   kind: 'fillet'|'chamfer'|'shell'|'offset'|'thicken',
 *   title: string,
 *   description: string,
 *   hintText: string,
 *   param: string,
 *   paramLabel: string,
 *   defaultValue?: string,
 *   allowNegative?: boolean,
 *   submitText?: string,
 *   busyText?: string,
 *   perform: (value:number)=>Promise<object>,
 * }} options
 */
export function openBrepParamDialog(api, options = {}) {
  const kind = options.kind
  const dialogId = GEO_BREP_DIALOG_IDS[kind]
  if (dialogId === undefined) {
    const message = t('cad3d.dialog.unknown-b-rep-dialog-type-p0', { p0: String(kind) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const paramLabel = options.paramLabel
  const field = {
    key: 'value',
    label: paramLabel,
    param: options.param,
    value: options.defaultValue ?? '0.1',
  }
  const actionText = options.title ?? t('cad3d.ribbon.group.brep')
  const submitText = options.submitText ?? t('cad3d.dialog.run')

  const shell = openDialogShell(api, {
    id: dialogId,
    title: actionText,
    description: options.description,
    dialogKind: `brep-${kind}`,
    actionText,
    hintText: options.hintText,
    fields: [field],
    submitText,
    busyText: options.busyText ?? t('cad3d.dialog.computing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'value',
        label: paramLabel,
        // 空值/非数字统一在 validate 里报"必须大于 0"或"不能为 0"，避免
        // 通用解析器先给一句"不是有效数字"把真正的范围原因盖掉。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-in-meters'),
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: t('cad3d.dialog.p0-must-be-a-valid-number-meters', { p0: paramLabel }), index: 0 }
      }
      if (options.allowNegative === true) {
        return value === 0
          ? { message: t('cad3d.dialog.p0-cannot-be-0', { p0: paramLabel }), index: 0 }
          : null
      }
      return value > 0 ? null : { message: t('cad3d.dialog.p0-must-be-greater-than-0', { p0: paramLabel }), index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText,
    submitText,
    busyText: options.busyText ?? t('cad3d.dialog.computing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「截面」对话框：两个实体已由命令层确定，窗口只确认 a/b 顺序。
 *
 * 结果可能是纯边（无面/无体积），成功提示由 `index.js` 的 `perform` 给。
 *
 * @param {object} api
 * @param {{
 *   bodies: Array<{id:string, label?:string}>,
 *   perform: (targets: {bodyId:string, otherBodyId:string})=>Promise<object>,
 * }} options
 */
export function openBrepSectionDialog(api, options = {}) {
  const bodies = Array.isArray(options.bodies) ? options.bodies : []
  if (bodies.length !== 2) {
    const message = t('cad3d.dialog.section-requires-exactly-2-solids-currently-p0', { p0: bodies.length })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const [first, second] = bodies
  const labelOf = (body) =>
    typeof body?.label === 'string' && body.label !== '' ? `${body.id}（${body.label}）` : body.id

  const shell = openDialogShell(api, {
    id: GEO_BREP_DIALOG_IDS.section,
    title: t('cad3d.dialog.section'),
    description: `a = ${labelOf(first)}，b = ${labelOf(second)}。`,
    dialogKind: 'brep-section',
    actionText: t('cad3d.dialog.section'),
    hintText:
      `a：${labelOf(first)}；b：${labelOf(second)}。` +
      t('cad3d.dialog.compute-the-intersection-curves-mesh-of-two'),
    fields: [],
    submitText: t('cad3d.dialog.compute-section'),
    busyText: t('cad3d.dialog.computing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [],
    perform: () =>
      options.perform({ bodyId: first.id, otherBodyId: second.id }),
    actionText: t('cad3d.dialog.section'),
    submitText: t('cad3d.dialog.compute-section'),
    busyText: t('cad3d.dialog.computing'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── S4 高级曲面编辑对话框 ─────────────────────── */

/**
 * 打开「偏移曲面…」/「壳曲面…」对话框：只收一个标量（距离/壁厚）。
 *
 * 与 B-rep 参数对话框分开的稳定 id（`surface-offset` / `surface-shell`）：
 * OffsetSrf/Shell 写的是**文档历史对象**，B-rep 的偏移/抽壳只产生临时
 * `brep-N`；两套窗口不能互相顶掉，验收也按 data-geo-dialog 区分。
 *
 * @param {object} api
 * @param {{
 *   kind: 'offset-srf'|'shell',
 *   title: string,
 *   description: string,
 *   hintText?: string,
 *   param: 'distance'|'thickness',
 *   paramLabel: string,
 *   defaultValue: string,
 *   allowNegative?: boolean,
 *   perform: (value:number)=>Promise<object>,
 * }} options
 */
export function openSurfaceScalarDialog(api, options = {}) {
  const dialogId =
    options.kind === 'offset-srf' ? GEO_SURFACE_OFFSET_DIALOG_ID : GEO_SURFACE_SHELL_DIALOG_ID
  const dialogKind = options.kind === 'offset-srf' ? 'surface-offset' : 'surface-shell'
  const actionText = options.title ?? t('cad3d.dialog.surface-edit')
  const paramLabel = options.paramLabel ?? t('cad3d.dialog.value')
  const field = {
    key: 'value',
    label: paramLabel,
    param: options.param ?? 'value',
    value: options.defaultValue ?? '0.1',
  }
  const shell = openDialogShell(api, {
    id: dialogId,
    title: actionText,
    description: options.description,
    dialogKind,
    actionText,
    hintText: options.hintText,
    fields: [field],
    submitText: options.submitText ?? t('cad3d.dialog.run'),
    busyText: t('cad3d.dialog.previewing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'value',
        label: paramLabel,
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-in-meters'),
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: t('cad3d.dialog.p0-must-be-a-valid-number-meters', { p0: paramLabel }), index: 0 }
      }
      if (options.allowNegative === true) {
        return value === 0 ? { message: t('cad3d.dialog.p0-cannot-be-0', { p0: paramLabel }), index: 0 } : null
      }
      return value > 0 ? null : { message: t('cad3d.dialog.p0-must-be-greater-than-0', { p0: paramLabel }), index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText,
    submitText: options.submitText ?? t('cad3d.dialog.run'),
    busyText: t('cad3d.dialog.previewing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「边圆角…」（FilletEdge，P269）：只收一个圆角半径。
 *
 * 与 OffsetSrf/Shell 对话框同一套表单：`data-geo-dialog="surface-fillet-edge"`、
 * `data-geo-param="radius"` 是验收脚本的稳定定位点。提交后动作层先让原生
 * sidecar 算一遍（预览），成功才 `recapturePolySurface` 写回；任何失败都只
 * toast 原文，**零写入**（原对象/undo 栈都不变）。
 *
 * @param {object} api
 * @param {{
 *   edgeCount: number,
 *   objectLabel: string,
 *   defaultValue?: string,
 *   hintText?: string,
 *   perform: (radius:number)=>Promise<object>,
 * }} options
 */
export function openSurfaceFilletEdgeDialog(api, options = {}) {
  const edgeCount = Number.isInteger(options.edgeCount) ? options.edgeCount : 0
  const objectLabel =
    typeof options.objectLabel === 'string' && options.objectLabel !== ''
      ? options.objectLabel
      : t('cad3d.panel.polysurface')
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_FILLET_EDGE_DIALOG_ID,
    title: t('cad3d.dialog.edge-fillet'),
    description: t('cad3d.dialog.p0-fillet-the-p1-selected-edges', { p0: objectLabel, p1: String(edgeCount) }),
    dialogKind: 'surface-fillet-edge',
    actionText: t('cad3d.dialog.edge-fillet'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.the-radius-must-be-greater-than-0-and-smaller') +
      t('cad3d.dialog.a-preview-and-writes-back-to-the-same'),
    fields: [
      {
        key: 'value',
        label: t('cad3d.dialog.fillet-radius-m'),
        param: 'radius',
        value: options.defaultValue ?? '0.1',
      },
    ],
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'value',
        label: t('cad3d.dialog.fillet-radius-m'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-in-meters-0'),
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: t('cad3d.dialog.fillet-radius-must-be-a-valid-number-meters'), index: 0 }
      }
      return value > 0 ? null : { message: t('cad3d.dialog.fillet-radius-must-be-greater-than-0'), index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText: t('cad3d.dialog.edge-fillet'),
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  return { ok: true, opened: true }
}

/** BlendEdge 的半径规律选项（P305）。 */
export const SURFACE_BLEND_RADIUS_MODES = Object.freeze(['constant', 'two-radii', 'variable'])
export const SURFACE_BLEND_RADIUS_MODE_LABELS = Object.freeze({
  constant: t('cad3d.dialog.constant-radius'),
  'two-radii': t('cad3d.dialog.different-radii-at-both-ends'),
  variable: t('cad3d.dialog.variable-radius-along-the-edge-control-points'),
})

/** 解析 "t:r, t:r" 文本为变半径控制点；格式错返回 null。 */
function parseBlendRadiusPoints(text) {
  if (typeof text !== 'string' || text.trim() === '') return null
  const points = []
  for (const token of text.split(/[,，;；\n]+/)) {
    const trimmed = token.trim()
    if (trimmed === '') continue
    const parts = trimmed.split(':')
    if (parts.length !== 2) return null
    const t = Number(parts[0].trim())
    const radius = Number(parts[1].trim())
    if (!Number.isFinite(t) || !Number.isFinite(radius)) return null
    points.push({ t, radius })
  }
  return points.length >= 2 ? points : null
}

/**
 * 打开「边混接…」（BlendEdge，P305）：连续性 + 半径规律。
 *
 * `data-geo-dialog="surface-blend-edge"`、`data-geo-param="continuity" /
 * "radiusMode" / "radius" / "endRadius" / "radiusLaw"` 是验收脚本的稳定
 * 定位点。动作层在提交时复核选择与原生能力，失败只显示原文、零写入。
 */
export function openSurfaceBlendEdgeDialog(api, options = {}) {
  const edgeCount = Number.isInteger(options.edgeCount) ? options.edgeCount : 0
  const objectLabel =
    typeof options.objectLabel === 'string' && options.objectLabel !== ''
      ? options.objectLabel
      : t('cad3d.panel.polysurface')
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_BLEND_EDGE_DIALOG_ID,
    title: t('cad3d.dialog.edge-blend'),
    description: t('cad3d.dialog.p0-blend-the-p1-selected-edges', { p0: objectLabel, p1: String(edgeCount) }),
    dialogKind: 'surface-blend-edge',
    actionText: t('cad3d.dialog.edge-blend'),
    hintText:
      t('cad3d.dialog.blendedge-uses-occt-brepfilletapi-makefillet-g1')
      + t('cad3d.dialog.internal-surface-continuity-g2-does-not-promise')
      + t('cad3d.dialog.closed-edges-cannot-use-different-radii-at-both'),
    fields: [
      {
        label: t('cad3d.dialog.continuity'),
        param: 'continuity',
        control: 'select',
        value: 'G1',
        options: [
          { value: 'G1', label: t('cad3d.dialog.g1-tangent') },
          { value: 'G2', label: t('cad3d.dialog.g2-c2-inside-the-surface-no-support-face') },
        ],
      },
      {
        label: t('cad3d.dialog.radius-mode'),
        param: 'radiusMode',
        control: 'select',
        value: 'constant',
        options: SURFACE_BLEND_RADIUS_MODES.map((mode) => ({
          value: mode,
          label: SURFACE_BLEND_RADIUS_MODE_LABELS[mode] ?? mode,
        })),
      },
      { label: t('cad3d.dialog.start-radius-m'), param: 'radius', value: options.defaultValue ?? '0.1' },
      { label: t('cad3d.dialog.end-radius-m-used-with-different-ends'), param: 'endRadius', value: '0.05' },
      {
        label: t('cad3d.dialog.variable-radius-control-points-t-radius-comma'),
        param: 'radiusLaw',
        control: 'textarea',
        value: '0:0.02, 0.5:0.05, 1:0.02',
      },
    ],
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: t('cad3d.dialog.continuity'),
        parse: (text) => (text === 'G1' || text === 'G2' ? text : undefined),
      },
      {
        key: 'radiusMode',
        label: t('cad3d.dialog.radius-mode'),
        parse: (text) => (SURFACE_BLEND_RADIUS_MODES.includes(text) ? text : undefined),
      },
      {
        key: 'radius',
        label: t('cad3d.dialog.start-radius'),
        // 空值给 0：只用变半径时这个输入不参与，不能因为它是空就拦住提交；
        // 需要它的半径规律会在 validate 里报"必须大于 0"。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return 0
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
      },
      {
        key: 'endRadius',
        label: t('cad3d.dialog.end-radius'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return 0
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
      },
      {
        key: 'radiusLaw',
        label: t('cad3d.dialog.variable-radius-control-points'),
        parse: (text) => (typeof text === 'string' ? text : undefined),
      },
    ],
    validate: (values) => {
      if (values.continuity !== 'G1' && values.continuity !== 'G2') {
        return { message: t('cad3d.dialog.only-g1-g2-continuity-is-supported'), index: 0 }
      }
      if (!SURFACE_BLEND_RADIUS_MODES.includes(values.radiusMode)) {
        return { message: t('cad3d.dialog.radius-mode-supports-only-constant-different'), index: 1 }
      }
      if (values.radiusMode === 'constant') {
        if (typeof values.radius !== 'number' || !(values.radius > 0)) {
          return { message: t('cad3d.dialog.constant-radius-must-be-greater-than-0-meters'), index: 2 }
        }
        return null
      }
      if (values.radiusMode === 'two-radii') {
        if (
          typeof values.radius !== 'number' ||
          !(values.radius > 0) ||
          typeof values.endRadius !== 'number' ||
          !(values.endRadius > 0)
        ) {
          return { message: t('cad3d.dialog.different-end-radii-require-both-start-and-end'), index: 2 }
        }
        return null
      }
      const points = parseBlendRadiusPoints(values.radiusLaw)
      if (points === null) {
        return {
          message: t('cad3d.dialog.variable-radius-control-points-must-use-the'),
          index: 4,
        }
      }
      let previous = -1
      for (const point of points) {
        if (point.t < 0 || point.t > 1 || point.t <= previous || !(point.radius > 0)) {
          return {
            message: t('cad3d.dialog.variable-radius-control-point-t-values-must'),
            index: 4,
          }
        }
        previous = point.t
      }
      if (points[0].t !== 0 || points[points.length - 1].t !== 1) {
        return {
          message: t('cad3d.dialog.variable-radius-control-points-must-cover-the'),
          index: 4,
        }
      }
      return null
    },
    perform: (values) =>
      options.perform({
        continuity: values.continuity,
        ...(values.radiusMode === 'constant'
          ? { radius: values.radius }
          : values.radiusMode === 'two-radii'
            ? {
                radiusLaw: {
                  type: 'two-radii',
                  startRadius: values.radius,
                  endRadius: values.endRadius,
                },
              }
            : { radiusLaw: { type: 'variable', points: parseBlendRadiusPoints(values.radiusLaw) } }),
      }),
    actionText: t('cad3d.dialog.edge-blend'),
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「混接曲面…」（Surface Blend，P305）：G0/G1 + 输出面/壳。
 *
 * `data-geo-dialog="surface-blend"`、`data-geo-param="continuity" / "output"`
 * 是验收脚本的稳定定位点。G2 在窗口里就不给选项（能力本身就明确拒绝）。
 */
export function openSurfaceBlendSurfaceDialog(api, options = {}) {
  const edgeCount = Number.isInteger(options.edgeCount) ? options.edgeCount : 0
  const objectLabel =
    typeof options.objectLabel === 'string' && options.objectLabel !== ''
      ? options.objectLabel
      : t('cad3d.panel.polysurface')
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_BLEND_SURFACE_DIALOG_ID,
    title: t('cad3d.dialog.blend-surface'),
    description: t('cad3d.dialog.p0-create-a-transition-surface-between-the-p1', { p0: objectLabel, p1: String(edgeCount) }),
    dialogKind: 'surface-blend',
    actionText: t('cad3d.dialog.blend-surface'),
    hintText:
      t('cad3d.dialog.surface-blend-uses-occt-brepoffsetapi')
      + t('cad3d.dialog.boundary-loop-each-with-exactly-1-adjacent-face')
      + t('cad3d.dialog.normal-angle-error-exceeding-the-threshold')
      + t('cad3d.dialog.output-shell-stitches-onto-the-input-shapes-and'),
    fields: [
      {
        label: t('cad3d.dialog.continuity'),
        param: 'continuity',
        control: 'select',
        value: 'G1',
        options: [
          { value: 'G0', label: t('cad3d.dialog.g0-boundary-fit-only') },
          { value: 'G1', label: t('cad3d.dialog.g1-tangent-to-support-faces') },
        ],
      },
      {
        label: t('cad3d.dialog.output'),
        param: 'output',
        control: 'select',
        value: 'shell',
        options: [
          { value: 'shell', label: t('cad3d.dialog.shell-solid-stitched-to-inputs') },
          { value: 'face', label: t('cad3d.dialog.blend-surface-only') },
        ],
      },
    ],
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: t('cad3d.dialog.continuity'),
        parse: (text) => (text === 'G0' || text === 'G1' ? text : undefined),
      },
      {
        key: 'output',
        label: t('cad3d.dialog.output'),
        parse: (text) => (text === 'face' || text === 'shell' ? text : undefined),
      },
    ],
    validate: (values) => {
      if (values.continuity !== 'G0' && values.continuity !== 'G1') {
        return { message: t('cad3d.dialog.only-g0-g1-continuity-is-supported-g2-is'), index: 0 }
      }
      if (values.output !== 'face' && values.output !== 'shell') {
        return { message: t('cad3d.dialog.output-supports-only-shell-solid-or-blend'), index: 1 }
      }
      return null
    },
    perform: (values) => options.perform(values),
    actionText: t('cad3d.dialog.blend-surface'),
    submitText: t('cad3d.dialog.preview-and-apply'),
    busyText: t('cad3d.dialog.previewing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「边缘曲面…」（EdgeSrf）确认框：边界已由选择确定，窗口只展示顺序。
 *
 * 2–4 条边界会走内核 `patch` spec（2 直纹 / 3–4 填充）；几何可行性由内核
 * 预览判定，失败时零写入、来源曲线不动。
 */
export function openSurfaceEdgeDialog(api, options = {}) {
  const boundaries = Array.isArray(options.boundaries) ? options.boundaries : []
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_EDGE_DIALOG_ID,
    title: t('cad3d.dialog.edge-surface'),
    description: t('cad3d.dialog.build-a-surface-from-p0-boundary-curves-in', { p0: boundaries.length }),
    dialogKind: 'surface-edge-srf',
    actionText: t('cad3d.dialog.edge-surface'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.n-2-boundaries-build-a-ruled-surface-3-4-build'),
    fields: [],
    submitText: t('cad3d.dialog.build-surface'),
    busyText: t('cad3d.dialog.previewing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [],
    perform: () => options.perform(),
    actionText: t('cad3d.dialog.edge-surface'),
    submitText: t('cad3d.dialog.build-surface'),
    busyText: t('cad3d.dialog.previewing'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「匹配曲面…」对话框（P306 MatchSrf）。
 *
 * 选择已经确定（2 个 NURBS 控制网面：第一个 = 被修改的源面，第二个 = 目标面），
 * 这里只收四个参数：连续级别、源边、目标边、是否保留目标面。
 *
 * 为什么边是「V=0/V=1/U=0/U=1」而不是任意 B-rep 边：本命令只支持**非有理
 * 未修剪** B 样条面，它的边界就是四条自然等参边；任意裁剪边没有整行控制点可
 * 复制，属于另一套能力（明确不在本期）。
 *
 * `data-geo-dialog="surface-match"`、`data-geo-param="continuity|sourceSide|
 * targetSide|keepTarget"` 是验收脚本的稳定定位点。参数非法内联报错、零请求；
 * 几何上不能精确匹配时保留服务端原文，不写文档。
 *
 * @param {object} api
 * @param {{
 *   sourceLabel: string,
 *   targetLabel: string,
 *   hintText?: string,
 *   defaultValue?: {continuity?: string, sourceSide?: string, targetSide?: string, keepTarget?: boolean},
 *   perform: (values: {continuity:string, sourceSide:string, targetSide:string, keepTarget:boolean})=>Promise<object>,
 * }} options
 */
export function openSurfaceMatchDialog(api, options = {}) {
  const sourceLabel =
    typeof options.sourceLabel === 'string' && options.sourceLabel !== ''
      ? options.sourceLabel
      : t('cad3d.dialog.source-surface')
  const targetLabel =
    typeof options.targetLabel === 'string' && options.targetLabel !== ''
      ? options.targetLabel
      : t('cad3d.dialog.target-surface')
  const defaults = options.defaultValue ?? {}
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_MATCH_DIALOG_ID,
    title: t('cad3d.dialog.match-surface'),
    description: t('cad3d.dialog.match-the-boundary-of-p0-to-the-boundary-of-p1', { p0: sourceLabel, p1: targetLabel }),
    dialogKind: 'surface-match',
    actionText: t('cad3d.dialog.match-surface'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.only-non-rational-nurbs-control-net-surfaces') +
      t('cad3d.dialog.across-boundary-specifications-matching') +
      t('cad3d.dialog.principal-curvature-difference-and-rejects'),
    fields: [
      {
        key: 'continuity',
        control: 'select',
        label: t('cad3d.dialog.continuity-level'),
        param: 'continuity',
        value: defaults.continuity ?? 'G1',
        options: [
          { value: 'G0', label: t('cad3d.dialog.g0-position-align-boundary-only') },
          { value: 'G1', label: t('cad3d.dialog.g1-tangent-exact-when-specifications-match') },
          { value: 'G2', label: t('cad3d.dialog.g2-curvature-exact-when-both-sides-match-across') },
        ],
      },
      {
        key: 'sourceSide',
        control: 'select',
        label: t('cad3d.dialog.source-edge'),
        param: 'sourceSide',
        value: defaults.sourceSide ?? 'v0',
        options: [
          { value: 'v0', label: t('cad3d.dialog.v-0-edge') },
          { value: 'v1', label: t('cad3d.dialog.v-1-edge') },
          { value: 'u0', label: t('cad3d.dialog.u-0-edge') },
          { value: 'u1', label: t('cad3d.dialog.u-1-edge') },
        ],
      },
      {
        key: 'targetSide',
        control: 'select',
        label: t('cad3d.dialog.target-edge'),
        param: 'targetSide',
        value: defaults.targetSide ?? 'v0',
        options: [
          { value: 'v0', label: t('cad3d.dialog.v-0-edge') },
          { value: 'v1', label: t('cad3d.dialog.v-1-edge') },
          { value: 'u0', label: t('cad3d.dialog.u-0-edge') },
          { value: 'u1', label: t('cad3d.dialog.u-1-edge') },
        ],
      },
      {
        key: 'keepTarget',
        control: 'checkbox',
        label: t('cad3d.dialog.keep-target-surface-unchecked-delete-the-target'),
        param: 'keepTarget',
        value: defaults.keepTarget !== false,
      },
    ],
    submitText: t('cad3d.dialog.match'),
    busyText: t('cad3d.dialog.matching'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: t('cad3d.dialog.continuity-level'),
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'sourceSide',
        label: t('cad3d.dialog.source-edge'),
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'targetSide',
        label: t('cad3d.dialog.target-edge'),
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'keepTarget',
        label: t('cad3d.dialog.keep-target-surface'),
        parse: (value) => value === true,
      },
    ],
    validate: (values) => {
      for (const [key, label] of [
        ['continuity', t('cad3d.dialog.continuity-level')],
        ['sourceSide', t('cad3d.dialog.source-edge')],
        ['targetSide', t('cad3d.dialog.target-edge')],
      ]) {
        if (typeof values[key] !== 'string' || values[key] === '') {
          return { message: t('cad3d.dialog.p0-must-be-a-valid-option', { p0: label }) }
        }
      }
      return null
    },
    perform: (values) => options.perform(values),
    actionText: t('cad3d.dialog.match-surface'),
    submitText: t('cad3d.dialog.match'),
    busyText: t('cad3d.dialog.matching'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 曲面修剪对话框（P192/M3 收尾） ─────────────────────── */

/**
 * 打开「修剪曲面…」对话框（P192）：只收**平面偏移**与**保留侧**。
 *
 * 修剪平面由命令层从当前 CPlane 推导：`origin = CPlane.origin + normal*offset`、
 * `normal = CPlane.normal`。对话框不提供任意平面输入——M3 的契约就是"按当前
 * 工作平面修剪"，多一套自由平面输入会让工作平面状态与结果脱节。
 *
 * `<form data-geo-dialog="surface-trim">`、`data-geo-param="offset"` /
 * `"keepSide"` 是验收脚本的稳定定位点。偏移越界/空值内联报错、零请求。
 *
 * @param {object} api
 * @param {{
 *   surfaceLabel?: string,
 *   cplaneLabel?: string,
 *   hintText?: string,
 *   offsetLimit?: number,
 *   perform: (values: {offset:number, keepSide:'positive'|'negative'})=>Promise<object>,
 * }} options
 */
export function openSurfaceTrimDialog(api, options = {}) {
  const limit = Number.isFinite(options.offsetLimit)
    ? options.offsetLimit
    : SURFACE_TRIM_OFFSET_LIMIT
  const surfaceLabel =
    typeof options.surfaceLabel === 'string' && options.surfaceLabel !== ''
      ? options.surfaceLabel
      : t('cad3d.dialog.selected-surface')
  const cplaneLabel =
    typeof options.cplaneLabel === 'string' && options.cplaneLabel !== ''
      ? options.cplaneLabel
      : t('cad3d.dialog.current-cplane')
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : t('cad3d.dialog.surface-p0-plane-p1-offset-along-its-normal-by', { p0: surfaceLabel, p1: cplaneLabel }) +
        t('cad3d.dialog.p0-p1-keep-side-chooses-the-normal-side-or-the', { p0: limit, p1: limit }) +
        t('cad3d.dialog.the-result-is-a-new-b-rep-result-the-source')

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_TRIM_DIALOG_ID,
    title: t('cad3d.dialog.trim-surface'),
    description: t('cad3d.dialog.trim-p1-by-p0-in-meters-m', { p0: cplaneLabel, p1: surfaceLabel }),
    dialogKind: 'surface-trim',
    actionText: t('cad3d.dialog.trim-surface'),
    hintText,
    fields: [
      {
        label: t('cad3d.dialog.plane-offset-m-p0-p1', { p0: limit, p1: limit }),
        param: 'offset',
        value: '0',
      },
      {
        label: t('cad3d.dialog.keep-side'),
        param: 'keepSide',
        control: 'select',
        value: 'positive',
        options: SURFACE_TRIM_KEEP_SIDES.map((side) => ({
          value: side,
          label: SURFACE_TRIM_KEEP_SIDE_LABELS[side] ?? side,
        })),
      },
    ],
    submitText: t('cad3d.dialog.trim'),
    busyText: t('cad3d.dialog.computing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'offset',
        label: t('cad3d.dialog.plane-offset-m-p0-p1', { p0: limit, p1: limit }),
        // 空值/非数字统一在 validate 里报范围原因，避免通用解析器先给一句
        // "不是有效数字"把真正可操作的范围提示盖掉。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-in-meters'),
      },
      {
        key: 'keepSide',
        label: t('cad3d.dialog.keep-side'),
        parse: (text) =>
          SURFACE_TRIM_KEEP_SIDES.includes(text) ? text : undefined,
      },
    ],
    validate: (values) => {
      if (typeof values.offset !== 'number' || !Number.isFinite(values.offset)) {
        return { message: t('cad3d.dialog.plane-offset-must-be-a-valid-number-meters'), index: 0 }
      }
      if (Math.abs(values.offset) > limit) {
        return { message: t('cad3d.dialog.plane-offset-must-be-within-p0-m', { p0: limit }), index: 0 }
      }
      return null
    },
    perform: (values) =>
      options.perform({ offset: values.offset, keepSide: values.keepSide }),
    actionText: t('cad3d.dialog.trim-surface'),
    submitText: t('cad3d.dialog.trim'),
    busyText: t('cad3d.dialog.computing'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 按曲线修剪 / 连接曲面（S3） ─────────────────────── */

/**
 * 打开「按曲线修剪…」对话框（S3）：只确认**保留侧**，边界已在命令层选定。
 *
 * 结果写**文档对象** `trimmed-surface`（source + cutters + keep，一条 undo），
 * 不是内核临时结果；来源曲面不改动，`恢复修剪` 可回退。
 *
 * `<form data-geo-dialog="surface-trim-curve">`、`data-geo-param="keep"` 是验收
 * 脚本的稳定定位点。
 *
 * 能力明示：内核级 `trimHistory` / `untrim` 是 **native-only**（wasm 后端恒不可用），
 * 所以"历史/恢复"由文档对象提供；内核按曲线修剪要求边界闭合且共面。
 *
 * @param {object} api
 * @param {{
 *   surfaceLabel?: string,
 *   cutterLabels?: string[],
 *   hintText?: string,
 *   perform: (values: {keep:'inside'|'outside'})=>Promise<object>,
 * }} options
 */
export function openSurfaceTrimCurveDialog(api, options = {}) {
  const surfaceLabel =
    typeof options.surfaceLabel === 'string' && options.surfaceLabel !== ''
      ? options.surfaceLabel
      : t('cad3d.dialog.selected-surface')
  const cutters = Array.isArray(options.cutterLabels)
    ? options.cutterLabels.filter((label) => typeof label === 'string' && label !== '')
    : []
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : t('cad3d.dialog.surface-p0-boundary-p1', { p0: surfaceLabel, p1: cutters.length > 0 ? cutters.join('、') : t('cad3d.dialog.none-selected') }) +
        t('cad3d.dialog.keep-side-inside-inside-every-region-enclosed') +
        t('cad3d.dialog.the-result-is-written-as-a-trimmed-surface')
  const capabilityText =
    typeof options.capabilityText === 'string' && options.capabilityText !== ''
      ? options.capabilityText
      : t('cad3d.dialog.kernel-capability-trim-by-curve-requires-closed') +
        t('cad3d.dialog.kernel-level-trimhistory-untrim-are-native-only') +
        t('cad3d.dialog.this-command-s-history-and-restoration-are')

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_TRIM_CURVE_DIALOG_ID,
    title: t('cad3d.dialog.trim-by-curve'),
    description: t('cad3d.dialog.trim-p1-with-p0-closed-boundaries', { p0: cutters.length > 0 ? cutters.length : t('cad3d.dialog.selected'), p1: surfaceLabel }),
    dialogKind: 'surface-trim-curve',
    actionText: t('cad3d.dialog.trim-by-curve'),
    hintText: `${hintText} ${capabilityText}`,
    fields: [
      {
        label: t('cad3d.dialog.keep-side'),
        param: 'keep',
        control: 'select',
        value: 'inside',
        options: SURFACE_TRIM_CURVE_KEEPS.map((keep) => ({
          value: keep,
          label: SURFACE_TRIM_CURVE_KEEP_LABELS[keep] ?? keep,
        })),
      },
    ],
    submitText: t('cad3d.dialog.trim'),
    busyText: t('cad3d.dialog.trimming'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'keep',
        label: t('cad3d.dialog.keep-side'),
        parse: (text) => (SURFACE_TRIM_CURVE_KEEPS.includes(text) ? text : undefined),
      },
    ],
    perform: (values) => options.perform({ keep: values.keep }),
    actionText: t('cad3d.dialog.trim-by-curve'),
    submitText: t('cad3d.dialog.trim'),
    busyText: t('cad3d.dialog.trimming'),
    // 预览/内核失败留在表单里（零写入）：用户改保留侧/边界可以直接重试。
    inlineFailure: true,
    onSuccess: () => {
      api.notify?.(t('cad3d.dialog.trimmed-by-curve-the-source-surface-is-kept-and'), 'info')
    },
  })
  return { ok: true, opened: true }
}

/**
 * 打开「连接曲面…」对话框（S3 Join）：确认来源集合，不输入数值。
 *
 * 与「缝合曲面…」明确区分：Join 写 `joined-surface` 文档对象（`sources` 历史、
 * 一条 undo、可恢复）；Sew 只产生内核 `brep-N` 结果（用于检查/测量，不写文档）。
 *
 * @param {object} api
 * @param {{
 *   sources?: Array<{id:string, label?:string}>,
 *   hintText?: string,
 *   perform: ()=>Promise<object>,
 * }} options
 */
export function openSurfaceJoinDialog(api, options = {}) {
  const sources = Array.isArray(options.sources) ? options.sources.filter((entry) => entry?.id) : []
  if (sources.length < 2) {
    const message = t('cad3d.dialog.joining-surfaces-requires-at-least-2-surfaces', { p0: sources.length })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const labelOf = (source) =>
    typeof source.label === 'string' && source.label !== '' ? `${source.id}（${source.label}）` : source.id
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : t('cad3d.dialog.sources-p0', { p0: sources.map(labelOf).join('、') }) +
        t('cad3d.dialog.the-result-is-written-as-a-joined-surface') +
        t('cad3d.dialog.unlike-sew-surfaces-sewing-produces-only-a')

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_JOIN_DIALOG_ID,
    title: t('cad3d.dialog.join-surfaces-keep-history'),
    description: t('cad3d.dialog.join-p0-surfaces-into-one-document-object', { p0: sources.length }),
    dialogKind: 'surface-join',
    actionText: t('cad3d.dialog.join-surfaces'),
    hintText,
    fields: [],
    submitText: t('cad3d.command.geo.join.title'),
    busyText: t('cad3d.dialog.joining'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [],
    perform: () => options.perform(),
    actionText: t('cad3d.dialog.join-surfaces'),
    submitText: t('cad3d.command.geo.join.title'),
    busyText: t('cad3d.dialog.joining'),
    inlineFailure: true,
    onSuccess: () => {
      api.notify?.(t('cad3d.dialog.joined-surfaces-sources-kept-joined-surface'), 'info')
    },
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 曲面创建对话框（P172/M3） ─────────────────────── */

/** 轮廓点 id 列表校验：至少 3 个、去重、非空字符串。 */
function normalizeProfile(profile) {
  if (!Array.isArray(profile)) return null
  const ids = []
  for (const id of profile) {
    if (typeof id !== 'string' || id === '' || ids.includes(id)) return null
    ids.push(id)
  }
  return ids.length >= 3 ? ids : null
}

/**
 * 打开「拉伸面」对话框：轮廓已在命令层连续点选（≥3 点），这里只输入
 * 拉伸向量 dx/dy/dz（米）。
 *
 * 向量长度为 0 时内联报错、**零请求**；服务端还有自己的容差校验，
 * 客户端这一条只是把注定失败的 400 提前成一句可改的提示。
 *
 * @param {object} api
 * @param {{ session: object, profile: string[] }} options
 */
export function openExtrudeSurfaceDialog(api, options = {}) {
  const profile = normalizeProfile(options.profile)
  if (profile === null) {
    const message = t('cad3d.dialog.creating-an-extruded-surface-requires-picking')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const shell = openDialogShell(api, {
    id: GEO_EXTRUDE_SURFACE_DIALOG_ID,
    title: t('cad3d.dialog.extrude-surface'),
    description: t('cad3d.dialog.profile-has-p0-points-enter-the-extrusion', { p0: profile.length }),
    dialogKind: 'extrude-surface',
    actionText: t('cad3d.dialog.create-extrude-surface'),
    hintText: t('cad3d.dialog.profile-p0-closed-in-pick-order-the-vector', { p0: profile.join('、') }),
    fields: [
      { key: 'dx', label: t('cad3d.dialog.x-component-m'), param: 'dx', value: '0' },
      { key: 'dy', label: t('cad3d.dialog.y-component-m'), param: 'dy', value: '0' },
      { key: 'dz', label: t('cad3d.dialog.z-component-m'), param: 'dz', value: '1' },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'dx', label: t('cad3d.dialog.x-component-m') },
      { key: 'dy', label: t('cad3d.dialog.y-component-m') },
      { key: 'dz', label: t('cad3d.dialog.z-component-m') },
    ],
    validate: (values) =>
      Math.hypot(values.dx, values.dy, values.dz) > 0
        ? null
        : { message: t('cad3d.dialog.extrusion-vector-length-must-be-greater-than-0'), index: 2 },
    perform: (values) =>
      options.session.create({
        kind: 'extrude-surface',
        profile: [...profile],
        vector: [values.dx, values.dy, values.dz],
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-extrude-surface-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-extrude-surface'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「旋转面」对话框：轮廓已在命令层连续点选（≥3 点），这里输入
 * 旋转轴 origin/方向与角度（度）。文档存弧度，对话框按建筑习惯用度。
 *
 * @param {object} api
 * @param {{ session: object, profile: string[] }} options
 */
export function openRevolveSurfaceDialog(api, options = {}) {
  const profile = normalizeProfile(options.profile)
  if (profile === null) {
    const message = t('cad3d.dialog.creating-a-revolved-surface-requires-picking-at')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const shell = openDialogShell(api, {
    id: GEO_REVOLVE_SURFACE_DIALOG_ID,
    title: t('cad3d.dialog.revolve-surface'),
    description: t('cad3d.dialog.profile-has-p0-points-enter-the-rotation-axis', { p0: profile.length }),
    dialogKind: 'revolve-surface',
    actionText: t('cad3d.dialog.create-revolve-surface'),
    hintText: t('cad3d.dialog.profile-p0-closed-in-pick-order-the-direction', { p0: profile.join('、') }),
    fields: [
      { key: 'ox', label: t('cad3d.dialog.axis-origin-x-m'), param: 'ox', value: '0' },
      { key: 'oy', label: t('cad3d.dialog.axis-origin-y-m'), param: 'oy', value: '0' },
      { key: 'oz', label: t('cad3d.dialog.axis-origin-z-m'), param: 'oz', value: '0' },
      { key: 'dx', label: t('cad3d.dialog.direction-x'), param: 'dx', value: '0' },
      { key: 'dy', label: t('cad3d.dialog.direction-y'), param: 'dy', value: '0' },
      { key: 'dz', label: t('cad3d.dialog.direction-z'), param: 'dz', value: '1' },
      { key: 'angle', label: t('cad3d.dialog.angle'), param: 'angle', value: '360' },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'ox', label: t('cad3d.dialog.axis-origin-x-m') },
      { key: 'oy', label: t('cad3d.dialog.axis-origin-y-m') },
      { key: 'oz', label: t('cad3d.dialog.axis-origin-z-m') },
      { key: 'dx', label: t('cad3d.dialog.direction-x') },
      { key: 'dy', label: t('cad3d.dialog.direction-y') },
      { key: 'dz', label: t('cad3d.dialog.direction-z') },
      { key: 'angle', label: t('cad3d.dialog.angle') },
    ],
    validate: (values) => {
      if (!(Math.hypot(values.dx, values.dy, values.dz) > 0)) {
        return { message: t('cad3d.dialog.the-rotation-axis-direction-vector-cannot-be'), index: 3 }
      }
      if (!(values.angle > 0) || values.angle > 360) {
        return { message: t('cad3d.dialog.the-rotation-angle-must-be-in-0-360-degrees-360'), index: 6 }
      }
      return null
    },
    perform: (values) =>
      options.session.create({
        kind: 'revolve-surface',
        profile: [...profile],
        axisOrigin: [values.ox, values.oy, values.oz],
        axisDirection: [values.dx, values.dy, values.dz],
        angle: (values.angle * Math.PI) / 180,
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-revolve-surface-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-revolve-surface'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────── 按曲线创建曲面对话框（P238） ─────────────────── */

/**
 * 各 kind 的数值参数（单位：米 / 度）。
 *
 * planar/loft/sweep/patch 的参数就是"选中的曲线"，没有额外数值；extrude 用
 * 方向 + 距离（比直接填 dx/dy/dz 更接近"沿法向拉 3 米"的建模意图），revolve
 * 用轴原点/方向 + 角度（建筑习惯用度，文档存弧度）。
 */
const SURFACE_CREATE_NUMERIC_FIELDS = Object.freeze({
  planar: [],
  extrude: [
    { key: 'dx', label: t('cad3d.dialog.direction-x'), param: 'dx', value: '0' },
    { key: 'dy', label: t('cad3d.dialog.direction-y'), param: 'dy', value: '0' },
    { key: 'dz', label: t('cad3d.dialog.direction-z'), param: 'dz', value: '1' },
    { key: 'distance', label: t('cad3d.dialog.distance-m'), param: 'distance', value: '1' },
  ],
  revolve: [
    { key: 'ox', label: t('cad3d.dialog.axis-origin-x-m'), param: 'ox', value: '0' },
    { key: 'oy', label: t('cad3d.dialog.axis-origin-y-m'), param: 'oy', value: '0' },
    { key: 'oz', label: t('cad3d.dialog.axis-origin-z-m'), param: 'oz', value: '0' },
    { key: 'dx', label: t('cad3d.dialog.direction-x'), param: 'dx', value: '0' },
    { key: 'dy', label: t('cad3d.dialog.direction-y'), param: 'dy', value: '0' },
    { key: 'dz', label: t('cad3d.dialog.direction-z'), param: 'dz', value: '1' },
    { key: 'angle', label: t('cad3d.dialog.angle'), param: 'angle', value: '360' },
  ],
  loft: [],
  sweep: [],
  patch: [],
})

/**
 * 三个通用生成选项（P238 先**透传**）。
 *
 * `closed` / `solid` 目前只作为 options 的布尔键保存并随 surface-spec 透出，
 * 内核还没有对应语义；额外 JSON 给未来的封口/缝合容差留口子。三者都写进
 * `options`，文档层不解释——避免"UI 上设了、一存就丢"。
 */
const SURFACE_CREATE_OPTION_FIELDS = Object.freeze([
  {
    key: 'closed',
    label: t('cad3d.dialog.generation-option-closed-passed-through'),
    param: 'closed',
    control: 'checkbox',
    value: false,
  },
  {
    key: 'solid',
    label: t('cad3d.dialog.generation-option-solid-passed-through'),
    param: 'solid',
    control: 'checkbox',
    value: false,
  },
  {
    key: 'extraOptions',
    label: t('cad3d.dialog.extra-options-flat-json-scalars-optional'),
    param: 'extraOptions',
    control: 'textarea',
    rows: 2,
    value: '',
    placeholder: '{"cap":true}',
    parse: (text) => (typeof text === 'string' ? text : ''),
  },
])

const SURFACE_CREATE_HINTS = Object.freeze({
  planar:
    t('cad3d.dialog.planar-surface-1-closed-planar-curve-outer'),
  extrude: t('cad3d.dialog.the-direction-vector-is-normalized-before'),
  revolve: t('cad3d.dialog.the-axis-direction-cannot-be-zero-the-angle-is'),
  loft: t('cad3d.dialog.all-profiles-must-have-the-same-vertex-count'),
  sweep: t('cad3d.dialog.detected-automatically-by-closure-the-closed'),
  patch: t('cad3d.dialog.select-4-boundary-curves-in-loop-order-2-3'),
})

function surfaceCreateFieldIndex(fields, key) {
  const index = fields.findIndex((field) => field.key === key)
  return index < 0 ? 0 : index
}

/**
 * 打开「按曲线创建曲面」对话框（P238）：六种曲面共用一套表单外壳。
 *
 * 与旧的点选对话框的分工：轮廓/截面/边界**已经由当前选择给出**，对话框只收
 * 数值参数与生成选项。提交时 `perform` 会重新读当前选择（对话框非模态，用户
 * 可能刚改选），选择非法则内联报错、**零请求**；服务端失败原文也留在表单里。
 *
 * `<form data-geo-dialog="surface-planar|surface-extrude|…">` 是验收脚本的稳定
 * 定位点；数值参数带 `data-geo-param`，选项用 `closed`/`solid`/`extraOptions`。
 *
 * @param {object} api 客户端插件 facade（需要 openDialog）
 * @param {{
 *   kind: 'planar'|'extrude'|'revolve'|'loft'|'sweep'|'patch',
 *   selectionText?: string,
 *   initialError?: string|null,
 *   hintText?: string,
 *   perform: (values:object)=>Promise<object>,
 * }} options
 */
export function openSurfaceCreateDialog(api, options = {}) {
  const kind = options.kind
  const label = SURFACE_CREATE_LABELS[kind]
  if (label === undefined) {
    const message = t('cad3d.dialog.unknown-surface-creation-type-p0', { p0: String(kind) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const numericFields = (SURFACE_CREATE_NUMERIC_FIELDS[kind] ?? []).map((field) => ({
    ...field,
  }))
  // 平面面的 v4 schema 没有 options 字段：不显示三个生成选项，避免"设了但发不出"。
  const optionFields = kind === 'planar' ? [] : SURFACE_CREATE_OPTION_FIELDS
  const fields = [...numericFields, ...optionFields]
  const selectionText =
    typeof options.selectionText === 'string' && options.selectionText !== ''
      ? options.selectionText
      : t('cad3d.dialog.create-from-the-current-selection')
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : kind === 'planar'
        ? t('cad3d.dialog.the-p0-planar-surface-v4-schema-has-no-options', { p0: SURFACE_CREATE_HINTS[kind] })
        : SURFACE_CREATE_HINTS[kind]

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_CREATE_DIALOG_IDS[kind],
    title: t('cad3d.dialog.create-p0', { p0: label }),
    description: t('cad3d.dialog.p0-the-current-selection-is-rechecked-on-submit', { p0: selectionText }),
    dialogKind: `surface-${kind}`,
    actionText: t('cad3d.dialog.create-p0', { p0: label }),
    hintText:
      `${selectionText}。${hintText}` +
      (kind === 'planar'
        ? ''
        : t('cad3d.dialog.generation-options-closed-solid-extra-json-are')),
    fields,
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // 打开时选择已非法：先把原因写在表单里（仍是可修改的窗口，不是假成功）。
  if (typeof options.initialError === 'string' && options.initialError !== '') {
    shell.error.textContent = options.initialError
    shell.error.hidden = false
  }

  wireForm(api, shell, {
    fields: [
      ...numericFields.map((field) => ({ key: field.key, label: field.label })),
      ...(kind === 'planar'
        ? []
        : [
            { key: 'closed', label: t('cad3d.dialog.closed'), parse: (value) => value === true },
            { key: 'solid', label: t('cad3d.dialog.solid'), parse: (value) => value === true },
            {
              key: 'extraOptions',
              label: t('cad3d.dialog.extra-options'),
              parse: (text) => (typeof text === 'string' ? text : ''),
            },
          ]),
    ],
    validate: (values) => {
      const extra = surfaceOptionsFromFields(values)
      if (!extra.ok) {
        return { message: extra.message, index: fields.length - 1 }
      }
      if (kind === 'extrude') {
        const vector = buildExtrudeVector(values)
        if (!vector.ok) {
          return {
            message: vector.message,
            index: surfaceCreateFieldIndex(fields, vector.field ?? 'distance'),
          }
        }
      }
      if (kind === 'revolve') {
        const axis = buildRevolveAxis({ ...values, angleDegrees: values.angle })
        if (!axis.ok) {
          return {
            message: axis.message,
            index: surfaceCreateFieldIndex(fields, axis.field ?? 'angle'),
          }
        }
      }
      return null
    },
    perform: (values) => {
      const extra = surfaceOptionsFromFields(values)
      if (!extra.ok) return extra
      return options.perform({
        ...values,
        // revolve 对话框字段叫 angle（度），纯 builder 的契约是 angleDegrees。
        ...(kind === 'revolve' ? { angleDegrees: values.angle } : {}),
        options: extra.options,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-p0-p1', { p0: label, p1: created }), 'info')
    },
    actionText: t('cad3d.dialog.create-p0', { p0: label }),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/* ─────────────────────────── 变换对话框（M7） ─────────────────────────── */

/**
 * 打开「移动 / 旋转 / 缩放 / 复制」对话框。
 *
 * 四个命令共用这套外壳：字段、校验与提交动作由 `index.js` 注入（它才知道
 * 选中集与批量写入口），这里只负责参数收集、内联报错与“失败不关窗”。
 *
 * 提交成功才关窗；服务端 422（例如移动后曲线退化）原文留在窗口错误条，用户
 * 改个值就能重试。真正的写操作是**一次批量 update / 批量 create**（一条 undo），
 * 对话框不自己拼 HTTP 请求。
 *
 * @param {object} api
 * @param {{
 *   kind: 'move'|'rotate'|'scale'|'copy',
 *   title: string,
 *   description: string,
 *   hintText: string,
 *   fields: Array<{key:string,label:string,param?:string,value:string,inputMode?:string,parse?:Function,hint?:string}>,
 *   validate?: (values:object)=>({message:string,index?:number}|null),
 *   perform: (values:object)=>Promise<object>,
 *   onSuccess?: (result:object)=>void,
 *   submitText?: string,
 *   busyText?: string,
 *   actionText?: string,
 *   session: object,
 * }} options
 */
export function openTransformDialog(api, options = {}) {
  const kind = Object.keys(GEO_TRANSFORM_DIALOG_IDS).includes(options.kind) ? options.kind : ''
  if (kind === '') {
    const message = t('cad3d.dialog.unknown-transform-type-p0', { p0: String(options.kind) })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = Array.isArray(options.fields) ? options.fields : []
  if (fields.length === 0) {
    const message = t('cad3d.dialog.the-transform-dialog-has-no-parameter-fields')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-transform-dialog-has-no-submit-action')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const submitText = typeof options.submitText === 'string' ? options.submitText : t('cad3d.dialog.apply')
  const busyText = typeof options.busyText === 'string' ? options.busyText : t('cad3d.dialog.p0', { p0: submitText })
  const shell = openDialogShell(api, {
    id: GEO_TRANSFORM_DIALOG_IDS[kind],
    title: options.title,
    description: options.description,
    dialogKind: `transform-${kind}`,
    actionText: options.actionText ?? t('cad3d.dialog.transform'),
    hintText: options.hintText ?? '',
    fields,
    submitText,
    busyText,
    session: options.session,
    // 复制是批量 create，其余是批量 update；会话缺方法时直接给可读原因。
    requireMethod: kind === 'copy' ? 'createBatch' : 'updateBatch',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map((field) => ({
      key: field.key,
      label: field.label,
      ...(field.parse === undefined ? {} : { parse: field.parse }),
      ...(field.hint === undefined ? {} : { hint: field.hint }),
    })),
    validate: options.validate,
    perform: options.perform,
    onSuccess: options.onSuccess,
    actionText: options.actionText ?? t('cad3d.dialog.transform'),
    submitText,
    busyText,
  })
  return { ok: true, opened: true }
}


/* ─────────────────────────── 镜像 / 阵列对话框（P211） ─────────────────────────── */

/** select 的值本来就是字符串：不要走默认的 `parseCoordinate`。 */
function parseSelectValue(text) {
  return typeof text === 'string' ? text : undefined
}

/** 阵列数量：必须是正整数（2.5 这种要内联报错，不能悄悄取整）。 */
function parseArrayCount(text) {
  const value = parseCoordinate(text)
  if (value === undefined || !Number.isInteger(value)) return undefined
  return value
}

const MIRROR_PLANE_OPTIONS = Object.freeze([
  { value: 'cplane', get label() { return t('cad3d.dialog.option.plane.cplane') } },
  { value: 'world-xy', get label() { return t('cad3d.dialog.option.plane.world-xy') } },
  { value: 'world-yz', get label() { return t('cad3d.dialog.option.plane.world-yz') } },
  { value: 'world-zx', get label() { return t('cad3d.dialog.option.plane.world-zx') } },
])

const MIRROR_MODE_OPTIONS = Object.freeze([
  { value: 'copy', get label() { return t('cad3d.dialog.option.mode.copy') } },
  { value: 'move', get label() { return t('cad3d.dialog.option.mode.move') } },
])

const ARRAY_MODE_OPTIONS = Object.freeze([
  { value: 'rect', get label() { return t('cad3d.dialog.option.array.rect') } },
  { value: 'ring', get label() { return t('cad3d.dialog.option.array.ring') } },
])

const ARRAY_AXIS_OPTIONS = Object.freeze([
  { value: 'cplane', get label() { return t('cad3d.dialog.option.axis.cplane') } },
  { value: 'x', get label() { return t('cad3d.dialog.option.axis.x') } },
  { value: 'y', get label() { return t('cad3d.dialog.option.axis.y') } },
  { value: 'z', get label() { return t('cad3d.dialog.option.axis.z') } },
])

/** 阵列矩形/环形两组字段的归属：隐藏时仍参与解析，但只校验当前模式。 */
const ARRAY_FIELD_MODES = Object.freeze({
  countX: 'rect',
  countY: 'rect',
  countZ: 'rect',
  spacingX: 'rect',
  spacingY: 'rect',
  spacingZ: 'rect',
  count: 'ring',
  angle: 'ring',
  centerX: 'ring',
  centerY: 'ring',
  centerZ: 'ring',
  axis: 'ring',
})

/**
 * 打开「镜像」对话框：平面（当前 CPlane / 世界 XY/YZ/ZX）+ 模式（复制/移动）。
 *
 * 对话框只收集参数；平面解析、镜像纯函数与批量写入由 `index.js` 注入的
 * `perform` 完成（它才知道当前 CPlane 与会话）。复制与移动共用同一个窗口，
 * `data-geo-param="plane"` / `data-geo-param="mode"` 是验收的稳定选择器。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   cplaneLabel?: string,
 *   selectionText?: string,
 *   perform: (values:{plane:string, mode:string})=>Promise<object>,
 *   onSuccess?: (result:object)=>void,
 * }} options
 */
export function openMirrorDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-mirror-dialog-has-no-submit-action')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const cplaneName =
    typeof options.cplaneLabel === 'string' && options.cplaneLabel !== ''
      ? options.cplaneLabel
      : t('cad3d.dialog.current-cplane')
  const fields = [
    {
      key: 'plane',
      label: t('cad3d.dialog.mirror-plane'),
      control: 'select',
      param: 'plane',
      value: 'cplane',
      parse: parseSelectValue,
      options: MIRROR_PLANE_OPTIONS.map((option) =>
        option.value === 'cplane' ? { ...option, label: t('cad3d.dialog.current-cplane-p0', { p0: cplaneName }) } : option,
      ),
    },
    {
      key: 'mode',
      label: t('cad3d.dialog.mode'),
      control: 'select',
      param: 'mode',
      value: 'copy',
      parse: parseSelectValue,
      options: MIRROR_MODE_OPTIONS,
    },
  ]
  const shell = openDialogShell(api, {
    id: GEO_MIRROR_DIALOG_ID,
    title: t('cad3d.dialog.mirror'),
    description: t('cad3d.dialog.p0-reflects-about-a-plane-copy-keeps-the-source', { p0: options.selectionText ?? t('cad3d.dialog.current-selection') }),
    dialogKind: 'mirror',
    actionText: t('cad3d.dialog.mirror'),
    hintText:
      t('cad3d.dialog.copy-clone-the-selected-objects-and-their') +
      t('cad3d.dialog.move-reflect-point-coordinates-circle-ellipse'),
    fields,
    submitText: t('cad3d.dialog.mirror'),
    busyText: t('cad3d.dialog.mirroring'),
    session: options.session,
    requireMethod: 'updateBatch',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map((field) => ({
      key: field.key,
      label: field.label,
      parse: parseSelectValue,
    })),
    validate: (values) => {
      if (!MIRROR_PLANE_OPTIONS.some((option) => option.value === values.plane)) {
        return { message: t('cad3d.dialog.select-a-mirror-plane'), index: 0 }
      }
      if (!MIRROR_MODE_OPTIONS.some((option) => option.value === values.mode)) {
        return { message: t('cad3d.dialog.choose-copy-or-move-mode'), index: 1 }
      }
      return null
    },
    perform: options.perform,
    onSuccess: options.onSuccess,
    actionText: t('cad3d.dialog.mirror'),
    submitText: t('cad3d.dialog.mirror'),
    busyText: t('cad3d.dialog.mirroring'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「阵列」对话框：矩形（X/Y/Z 数量 + 间距）或环形（数量/角度/中心/轴）。
 *
 * 两组字段同表提交，按 `mode` 只校验/只使用当前模式的一组——隐藏字段仍会
 * 被 `wireForm` 解析（默认值合法），因此切换模式不会把表单卡死。数量校验在
 * 客户端就拦住（内联报错、零请求），服务端上限不重复实现。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   selectionText?: string,
 *   perform: (values:object)=>Promise<object>,
 *   onSuccess?: (result:object)=>void,
 * }} options
 */
export function openArrayDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-array-dialog-has-no-submit-action')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = [
    {
      key: 'mode',
      label: t('cad3d.dialog.array-mode'),
      control: 'select',
      param: 'mode',
      value: 'rect',
      parse: parseSelectValue,
      options: ARRAY_MODE_OPTIONS,
    },
    { key: 'countX', label: t('cad3d.dialog.x-count'), param: 'countX', value: '2', parse: parseArrayCount },
    { key: 'countY', label: t('cad3d.dialog.y-count'), param: 'countY', value: '2', parse: parseArrayCount },
    { key: 'countZ', label: t('cad3d.dialog.z-count'), param: 'countZ', value: '1', parse: parseArrayCount },
    { key: 'spacingX', label: t('cad3d.dialog.x-spacing-m'), param: 'spacingX', value: '1' },
    { key: 'spacingY', label: t('cad3d.dialog.y-spacing-m'), param: 'spacingY', value: '1' },
    { key: 'spacingZ', label: t('cad3d.dialog.z-spacing-m'), param: 'spacingZ', value: '0' },
    { key: 'count', label: t('cad3d.dialog.polar-count'), param: 'count', value: '4', parse: parseArrayCount },
    { key: 'angle', label: t('cad3d.dialog.angle'), param: 'angle', value: '360' },
    { key: 'centerX', label: t('cad3d.dialog.center-x-m'), param: 'centerX', value: '0' },
    { key: 'centerY', label: t('cad3d.dialog.center-y-m'), param: 'centerY', value: '0' },
    { key: 'centerZ', label: t('cad3d.dialog.center-z-m'), param: 'centerZ', value: '0' },
    {
      key: 'axis',
      label: t('cad3d.dialog.rotation-axis'),
      control: 'select',
      param: 'axis',
      value: 'cplane',
      parse: parseSelectValue,
      options: ARRAY_AXIS_OPTIONS,
    },
  ]
  const shell = openDialogShell(api, {
    id: GEO_ARRAY_DIALOG_ID,
    title: t('cad3d.dialog.array'),
    description: t('cad3d.dialog.p0-copy-mode-keeps-the-source-object-a-single', { p0: options.selectionText ?? t('cad3d.dialog.current-selection') }),
    dialogKind: 'array',
    actionText: t('cad3d.dialog.array'),
    hintText:
      t('cad3d.dialog.rectangular-1-50-per-direction-total-500-the') +
      t('cad3d.dialog.polar-2-200-a-360-closed-ring-uses-a-360-n-step') +
      t('cad3d.dialog.all-copies-go-on-the-current-layer-and-are'),
    fields,
    submitText: t('cad3d.dialog.array'),
    busyText: t('cad3d.dialog.arraying'),
    session: options.session,
    requireMethod: 'createBatch',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  const fieldIndexOf = new Map(fields.map((field, index) => [field.key, index]))
  const modeInputIndex = fieldIndexOf.get('mode')
  const modeInput = shell.inputs[modeInputIndex]
  const applyMode = (mode) => {
    for (const field of fields) {
      const group = ARRAY_FIELD_MODES[field.key]
      if (group === undefined) continue
      const input = shell.inputs[fieldIndexOf.get(field.key)]
      const wrapper = input?.parentElement
      if (wrapper !== null && wrapper !== undefined) wrapper.hidden = mode !== group
    }
  }
  applyMode(modeInput?.value ?? 'rect')
  modeInput?.addEventListener('change', () => {
    applyMode(modeInput.value)
    shell.error.hidden = true
  })

  wireForm(api, shell, {
    fields: fields.map((field) => ({
      key: field.key,
      label: field.label,
      parse: field.parse ?? parseCoordinate,
    })),
    validate: (values) => {
      if (!ARRAY_MODE_OPTIONS.some((option) => option.value === values.mode)) {
        return { message: t('cad3d.dialog.choose-a-rectangular-or-polar-array'), index: fieldIndexOf.get('mode') }
      }
      if (values.mode === 'rect') {
        for (const key of ['countX', 'countY', 'countZ']) {
          const value = values[key]
          if (!Number.isInteger(value) || value < 1 || value > 50) {
            return {
              message: t('cad3d.dialog.p0-must-be-an-integer-from-1-to-50', { p0: fields[fieldIndexOf.get(key)].label }),
              index: fieldIndexOf.get(key),
            }
          }
        }
        const total = values.countX * values.countY * values.countZ
        if (total > 500) {
          return {
            message: t('cad3d.dialog.the-total-array-count-p0-exceeds-the-limit-of', { p0: total }),
            index: fieldIndexOf.get('countX'),
          }
        }
        return null
      }
      if (!Number.isInteger(values.count) || values.count < 2 || values.count > 200) {
        return {
          message: t('cad3d.dialog.the-polar-count-must-be-an-integer-from-2-to-200'),
          index: fieldIndexOf.get('count'),
        }
      }
      if (values.angle < 0 || values.angle > 360) {
        return {
          message: t('cad3d.dialog.the-polar-angle-must-be-between-0-and-360'),
          index: fieldIndexOf.get('angle'),
        }
      }
      if (!ARRAY_AXIS_OPTIONS.some((option) => option.value === values.axis)) {
        return { message: t('cad3d.dialog.select-a-rotation-axis'), index: fieldIndexOf.get('axis') }
      }
      return null
    },
    perform: options.perform,
    onSuccess: options.onSuccess,
    actionText: t('cad3d.dialog.array'),
    submitText: t('cad3d.dialog.array'),
    busyText: t('cad3d.dialog.arraying'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────────── 图层对话框（P171） ─────────────────────────── */

const LAYER_NAME_MAX_LENGTH = 64
/** 与 bio-geo 校验器同一格式；只用于客户端内联报错，服务端仍是权威。 */
const LAYER_COLOR_PATTERN = /^#[0-9a-f]{6}$/i
const LAYER_CONTROL_PATTERN = /[\u0000-\u001f\u007f]/

/** 文本输入解析：去掉首尾空白；非字符串才算非法（空串交给 validate 报错）。 */
export function parseLayerText(text) {
  return typeof text === 'string' ? text.trim() : undefined
}

/** 图层名称是否合法（1–64 字符、非空、无控制字符）；与服务端规则一致。 */
export function isValidLayerName(name) {
  if (typeof name !== 'string') return false
  const trimmed = name.trim()
  if (trimmed === '' || trimmed.length > LAYER_NAME_MAX_LENGTH) return false
  return !LAYER_CONTROL_PATTERN.test(trimmed)
}

/** 图层颜色 `#RRGGBB`；空串表示“不指定”（新建=继承主题，编辑=保持不变）。 */
export function isValidLayerColor(color) {
  return typeof color === 'string' && LAYER_COLOR_PATTERN.test(color)
}

/** `#RRGGBB` 统一大写，服务端两种都接受，这里只为面板显示稳定。 */
function normalizeLayerColor(color) {
  return color.toUpperCase()
}

/**
 * 打开「新建图层」对话框。
 *
 * 字段：名称（必填、1–64 字符）+ 颜色（可选 `#RRGGBB`，留空继承主题）。
 * 非法输入只做内联报错、**零请求**；服务端 400（重名等）原文留在窗口错误条。
 *
 * @param {object} api
 * @param {{ session: object }} options
 */
export function openLayerNewDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: GEO_LAYER_NEW_DIALOG_ID,
    title: t('cad3d.dialog.new-layer'),
    description: t('cad3d.dialog.enter-a-layer-name-and-optional-color-new'),
    dialogKind: 'layer-new',
    actionText: t('cad3d.dialog.new-layer'),
    hintText: t('cad3d.dialog.names-are-1-64-characters-and-unique-case'),
    fields: [
      { key: 'name', label: t('cad3d.dialog.name'), param: 'name', value: '', inputMode: 'text' },
      {
        key: 'color',
        label: t('cad3d.dialog.color-rrggbb'),
        param: 'color',
        value: '',
        inputMode: 'text',
        placeholder: t('cad3d.dialog.empty-inherit-theme'),
      },
    ],
    submitText: t('cad3d.dialog.create-2'),
    busyText: t('cad3d.dialog.creating-2'),
    session: options.session,
    requireMethod: 'createLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'name', label: t('cad3d.dialog.name'), parse: parseLayerText, hint: t('cad3d.dialog.n-1-64-characters') },
      { key: 'color', label: t('cad3d.dialog.color'), parse: parseLayerText, hint: t('cad3d.dialog.rrggbb-or-empty') },
    ],
    validate: (values) => {
      if (!isValidLayerName(values.name)) {
        return { message: t('cad3d.dialog.the-layer-name-must-be-1-64-characters-non'), index: 0 }
      }
      if (values.color !== '' && !isValidLayerColor(values.color)) {
        return { message: t('cad3d.dialog.the-color-must-be-rrggbb-6-hex-digits-or-empty'), index: 1 }
      }
      return null
    },
    perform: (values) => {
      const payload = { name: values.name }
      if (values.color !== '') payload.color = normalizeLayerColor(values.color)
      return options.session.createLayer(payload)
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.created-layer-p0', { p0: created }), 'info')
    },
    actionText: t('cad3d.dialog.new-layer'),
    submitText: t('cad3d.dialog.create-2'),
    busyText: t('cad3d.dialog.creating-2'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「重命名 / 图层颜色」对话框（同一个 `layer-edit` 窗口）。
 *
 * 名称与颜色都预填当前值；没有改动的字段不进 patch。输入没变时零请求。
 *
 * @param {object} api
 * @param {{ session: object, layerId: string, mode?: 'rename'|'color' }} options
 */
export function openLayerEditDialog(api, options = {}) {
  const session = options.session
  const layerId = typeof options.layerId === 'string' ? options.layerId : ''
  const document = session?.getState?.()?.document
  const layer = findLayer(document, layerId)
  if (layer === undefined) {
    const message = t('cad3d.dialog.layer-p0-does-not-exist-and-cannot-be-edited', { p0: layerId === '' ? t('cad3d.dialog.unspecified') : layerId })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const mode = options.mode === 'color' ? 'color' : 'rename'

  const shell = openDialogShell(api, {
    id: GEO_LAYER_EDIT_DIALOG_ID,
    title: mode === 'color' ? t('cad3d.dialog.layer-color') : t('cad3d.dialog.rename-layer'),
    description: t('cad3d.dialog.layer-p0-change-its-name-and-color-color-as', { p0: layer.id }),
    dialogKind: 'layer-edit',
    actionText: mode === 'color' ? t('cad3d.dialog.change-layer-color') : t('cad3d.dialog.rename-layer'),
    hintText: t('cad3d.dialog.current-name-p0-color-p1-name-length-1-64', { p0: layer.name, p1: layer.color ?? t('cad3d.dialog.inherit-theme') }),
    fields: [
      { key: 'name', label: t('cad3d.dialog.name'), param: 'name', value: layer.name, inputMode: 'text' },
      {
        key: 'color',
        label: t('cad3d.dialog.color-rrggbb'),
        param: 'color',
        value: layer.color ?? '',
        inputMode: 'text',
        placeholder: t('cad3d.dialog.empty-unchanged'),
      },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
    session,
    requireMethod: 'updateLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'name', label: t('cad3d.dialog.name'), parse: parseLayerText, hint: t('cad3d.dialog.n-1-64-characters') },
      { key: 'color', label: t('cad3d.dialog.color'), parse: parseLayerText, hint: t('cad3d.dialog.rrggbb-or-empty') },
    ],
    validate: (values) => {
      if (!isValidLayerName(values.name)) {
        return { message: t('cad3d.dialog.the-layer-name-must-be-1-64-characters-non'), index: 0 }
      }
      if (values.color !== '' && !isValidLayerColor(values.color)) {
        return { message: t('cad3d.dialog.the-color-must-be-rrggbb-6-hex-digits-or-empty-2'), index: 1 }
      }
      return null
    },
    perform: (values) => {
      const patch = {}
      if (values.name !== layer.name) patch.name = values.name
      const nextColor = values.color === '' ? undefined : normalizeLayerColor(values.color)
      if (nextColor !== undefined && nextColor !== (layer.color ?? '').toUpperCase()) {
        patch.color = nextColor
      }
      if (Object.keys(patch).length === 0) return { ok: true, unchanged: true }
      return session.updateLayer(layer.id, patch)
    },
    onSuccess: (result) => {
      if (result.unchanged === true) {
        api.notify?.(t('cad3d.dialog.no-layer-changes-nothing-was-sent'), 'info')
        return
      }
      api.notify?.(t('cad3d.dialog.updated-layer-p0', { p0: layer.id }), 'info')
    },
    actionText: mode === 'color' ? t('cad3d.dialog.change-layer-color') : t('cad3d.dialog.rename-layer'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「移到图层」对话框：选中对象 → 目标层 → `POST /api/geo/layers/assign`。
 *
 * 支持多选；选中对象如果已经全部在目标层上，直接零请求关闭并提示。
 *
 * @param {object} api
 * @param {{ session: object, ids?: string[] }} options
 */
export function openAssignLayerDialog(api, options = {}) {
  const session = options.session
  const state = session?.getState?.() ?? {}
  const document = state.document
  const ids = (Array.isArray(options.ids) ? options.ids : session?.getSelectedIds?.() ?? []).filter(
    (id) => typeof id === 'string' && id !== '',
  )
  if (ids.length === 0) {
    const message = t('cad3d.dialog.select-the-geometry-objects-to-move-to-a-layer')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  if (layersOf(document).length === 0) {
    const message = t('cad3d.dialog.the-current-document-has-no-layer-information')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const rows = layerRows(document)
  if (rows.length === 0) {
    const message = t('cad3d.dialog.the-current-document-has-no-target-layer')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const firstObject = Array.isArray(document?.objects)
    ? document.objects.find((object) => object?.id === ids[0])
    : undefined
  const preferred =
    typeof firstObject?.layerId === 'string' ? firstObject.layerId : rows[0].id

  const shell = openDialogShell(api, {
    id: GEO_ASSIGN_LAYER_DIALOG_ID,
    title: t('cad3d.dialog.move-to-layer'),
    description: t('cad3d.dialog.move-the-p0-selected-objects-to-a-target-layer', { p0: ids.length }),
    dialogKind: 'assign-layer',
    actionText: t('cad3d.dialog.move-to-layer'),
    hintText: t('cad3d.dialog.p0-objects-selected-p1', { p0: ids.length, p1: ids.join('、') }),
    fields: [
      {
        key: 'layer',
        label: t('cad3d.dialog.target-layer'),
        param: 'layer',
        control: 'select',
        value: preferred,
        options: rows.map((row) => ({
          value: row.id,
          label: t('cad3d.dialog.p0-p1-objects', { p0: row.name, p1: row.count }),
        })),
      },
    ],
    submitText: t('cad3d.dialog.move'),
    busyText: t('cad3d.dialog.moving'),
    session,
    requireMethod: 'assignLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  const layerNameOfId = (id) => rows.find((row) => row.id === id)?.name ?? id

  wireForm(api, shell, {
    fields: [
      {
        key: 'layer',
        label: t('cad3d.dialog.target-layer'),
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
    ],
    validate: (values) =>
      rows.some((row) => row.id === values.layer)
        ? null
        : { message: t('cad3d.dialog.select-a-target-layer'), index: 0 },
    perform: async (values) => {
      const objects = Array.isArray(document?.objects) ? document.objects : []
      const already = ids.every(
        (id) => objects.find((object) => object?.id === id)?.layerId === values.layer,
      )
      if (already) return { ok: true, unchanged: true, ids }
      const result = await session.assignLayer(ids, values.layer)
      return result.ok ? { ...result, layerId: values.layer } : result
    },
    onSuccess: (result) => {
      if (result.unchanged === true) {
        api.notify?.(t('cad3d.dialog.the-selected-objects-are-already-on-the-target'), 'info')
        return
      }
      const movedCount = Array.isArray(result.ids) ? result.ids.length : ids.length
      const targetName = layerNameOfId(result.layerId ?? preferred)
      api.notify?.(t('cad3d.dialog.moved-p0-objects-to-layer-p1', { p0: movedCount, p1: targetName }), 'info')
    },
    actionText: t('cad3d.dialog.move-to-layer'),
    submitText: t('cad3d.dialog.move'),
    busyText: t('cad3d.dialog.moving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「删除图层」对话框（P171 体验补齐）。
 *
 * 层上有对象时**必须**由用户选迁移目标层（排除被删层自身），空层直接删：
 * 客户端不替用户猜"迁到哪层"。非法目标层与服务端 409/400 原文都留在窗口内联
 * 错误条，不关窗——用户可以改选目标层重试，而不是重新走一遍命令。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   layer: {id:string, name?:string, count?:number},
 *   layers?: Array<{id:string, name:string, count:number, order?:number}>,
 * }} options `layer`/`layers` 来自 `layerRows`（面板行已带对象数）
 */
export function openDeleteLayerDialog(api, options = {}) {
  const session = options.session
  const document = session?.getState?.()?.document
  const layerId = typeof options.layer?.id === 'string' ? options.layer.id : ''
  if (layerId === '') {
    const message = t('cad3d.dialog.deleting-a-layer-requires-a-layer-id')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const knownLayer = findLayer(document, layerId)
  if (knownLayer === undefined && options.layer === undefined) {
    const message = t('cad3d.dialog.layer-p0-does-not-exist-and-cannot-be-deleted', { p0: layerId })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const rows = Array.isArray(options.layers) ? options.layers : layerRows(document)
  const row = rows.find((item) => item?.id === layerId)
  const rawCount = row?.count ?? options.layer?.count
  const count =
    Number.isFinite(rawCount) && rawCount > 0
      ? Math.floor(rawCount)
      : layerObjectCount(document, layerId)
  const name =
    typeof row?.name === 'string' && row.name !== ''
      ? row.name
      : typeof knownLayer?.name === 'string' && knownLayer.name !== ''
        ? knownLayer.name
        : typeof options.layer?.name === 'string' && options.layer.name !== ''
          ? options.layer.name
          : layerId
  const targets = layerDeleteTargets(rows, layerId)
  if (count > 0 && targets.length === 0) {
    const message = t('cad3d.dialog.layer-p0-has-p1-objects-but-no-other-layer-is', { p0: name, p1: count })
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const needsMoveTo = count > 0
  const submitText = needsMoveTo ? t('cad3d.dialog.migrate-and-delete') : t('cad3d.dialog.delete')
  const shell = openDialogShell(api, {
    id: GEO_LAYER_DELETE_DIALOG_ID,
    title: t('cad3d.dialog.delete-layer'),
    description: needsMoveTo
      ? t('cad3d.dialog.layer-p0-has-p1-objects-choose-a-target-layer', { p0: name, p1: count })
      : t('cad3d.dialog.layer-p0-is-empty-and-will-be-deleted-directly', { p0: name }),
    dialogKind: 'layer-delete',
    actionText: t('cad3d.dialog.delete-layer'),
    hintText: needsMoveTo
      ? t('cad3d.dialog.objects-will-move-to-the-target-layer-layer-p0', { p0: name, p1: layerId })
      : t('cad3d.dialog.the-layer-is-empty-and-will-be-deleted-directly'),
    fields: needsMoveTo
      ? [
          {
            key: 'moveTo',
            label: t('cad3d.dialog.migration-target-layer'),
            param: 'moveTo',
            control: 'select',
            value: targets[0]?.id ?? '',
            options: targets.map((target) => ({
              value: target.id,
              label: t('cad3d.dialog.p0-p1-objects', { p0: target.name, p1: target.count }),
            })),
          },
        ]
      : [],
    submitText,
    busyText: t('cad3d.dialog.deleting'),
    session,
    requireMethod: 'deleteLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: needsMoveTo
      ? [
          {
            key: 'moveTo',
            label: t('cad3d.dialog.migration-target-layer'),
            parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
          },
        ]
      : [],
    validate: (values) => {
      if (!needsMoveTo) return null
      return targets.some((target) => target.id === values.moveTo)
        ? null
        : { message: t('cad3d.dialog.select-a-valid-migration-target-layer'), index: 0 }
    },
    perform: (values) => {
      const built = buildDeleteLayerPayload(
        { id: layerId, count },
        needsMoveTo ? values.moveTo : undefined,
      )
      if (built.ok !== true) return built
      return built.payload.moveTo === undefined
        ? session.deleteLayer(layerId)
        : session.deleteLayer(layerId, { moveTo: built.payload.moveTo })
    },
    onSuccess: (result) => {
      const deleted =
        typeof result.deleted === 'string' && result.deleted !== '' ? result.deleted : layerId
      const moved = Array.isArray(result.moved) ? result.moved.length : 0
      if (moved > 0) {
        api.notify?.(t('cad3d.dialog.deleted-layer-p0-and-migrated-p1-objects', { p0: deleted, p1: moved }), 'info')
        return
      }
      api.notify?.(t('cad3d.dialog.deleted-layer-p0', { p0: deleted }), 'info')
    },
    actionText: t('cad3d.dialog.delete-layer'),
    submitText,
    busyText: t('cad3d.dialog.deleting'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 脚本事务 / AI 工具（M8/P185） ───────────────────────
 *
 * 两个对话框都只做“收集 JSON → 交给会话发请求”，不在这里解释 create/update/
 * delete 的语义：脚本动作的字段白名单、引用保护与错误码全在服务端；客户端再判
 * 一遍只会漂移。这里保留的纯函数（parse*）只负责“文本是不是能解析成 JSON 对象/
 * 动作数组”，可被 Node 单测直接覆盖。
 */

function isRecordValue(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 脚本 textarea → actions 数组。
 *
 * 接受两种写法（与提示文案一致）：
 *  - `{"actions":[...]}`：与 `POST /api/geo/script` 的请求体同形；
 *  - `[...]`：只写动作数组的简写。
 *
 * 空文本、坏 JSON、缺少 actions、空 actions 都在这里内联报错（零请求）。
 *
 * @param {string} text
 * @returns {{ok:true, actions:object[]}|{ok:false, message:string}}
 */
export function parseScriptText(text) {
  if (typeof text !== 'string' || text.trim() === '') {
    return { ok: false, message: t('cad3d.dialog.the-script-cannot-be-empty-enter-json-actions') }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      message: t('cad3d.dialog.the-script-is-not-valid-json-p0', { p0: error instanceof Error ? error.message : String(error) }),
    }
  }
  const actions = Array.isArray(parsed)
    ? parsed
    : isRecordValue(parsed)
      ? parsed.actions
      : undefined
  if (!Array.isArray(actions)) {
    return { ok: false, message: t('cad3d.dialog.the-script-must-be-an-actions-array-or-an') }
  }
  if (actions.length === 0) {
    return { ok: false, message: t('cad3d.dialog.the-script-needs-at-least-one-action-create') }
  }
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index]
    if (!isRecordValue(action)) {
      return { ok: false, message: t('cad3d.dialog.actions-p0-must-be-an-object-op', { p0: index }) }
    }
    if (action.op !== 'create' && action.op !== 'update' && action.op !== 'delete') {
      return {
        ok: false,
        message: t('cad3d.dialog.actions-p0-op-must-be-create-update-delete', { p0: index }),
      }
    }
  }
  return { ok: true, actions }
}

/**
 * AI 参数 textarea → JSON 对象。空文本按 `{}` 处理（read 工具确实没有参数）。
 *
 * @param {string} text
 * @returns {{ok:true, args:object}|{ok:false, message:string}}
 */
export function parseAiArgsText(text) {
  if (typeof text !== 'string' || text.trim() === '') return { ok: true, args: {} }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      message: t('cad3d.dialog.arguments-are-not-valid-json-p0', { p0: error instanceof Error ? error.message : String(error) }),
    }
  }
  if (!isRecordValue(parsed)) {
    return { ok: false, message: t('cad3d.dialog.arguments-must-be-a-json-object-not-an-array-or') }
  }
  return { ok: true, args: parsed }
}

/**
 * AI 调用结果 → 一条可读的 toast。
 *
 * 顺序按“信息密度”排：ids（新建/删除的具体对象）> count/objects（列表/摘要）
 * > summary.objectCount（状态）> 兜底。只做展示，不参与任何判定。
 *
 * @param {string} tool
 * @param {object} result
 */
export function formatAiCallSummary(tool, result) {
  const name = typeof tool === 'string' && tool !== '' ? tool : t('cad3d.dialog.ai-tools')
  if (Array.isArray(result?.ids) && result.ids.length > 0) {
    return t('cad3d.dialog.p0-completed-p1-objects-p2', { p0: name, p1: result.ids.length, p2: result.ids.join('、') })
  }
  if (typeof result?.count === 'number') {
    return t('cad3d.dialog.p0-completed-p1-objects', { p0: name, p1: result.count })
  }
  if (Array.isArray(result?.objects)) {
    return t('cad3d.dialog.p0-completed-p1-objects', { p0: name, p1: result.objects.length })
  }
  if (isRecordValue(result?.summary) && typeof result.summary.objectCount === 'number') {
    return t('cad3d.dialog.p0-completed-the-document-now-has-p1-objects', { p0: name, p1: result.summary.objectCount })
  }
  if (Array.isArray(result?.results)) {
    const touched = result.results.reduce(
      (total, entry) => total + (Array.isArray(entry?.ids) ? entry.ids.length : 0),
      0,
    )
    return t('cad3d.dialog.p0-completed-p1-actions-p2-objects', { p0: name, p1: result.results.length, p2: touched })
  }
  return t('cad3d.dialog.p0-completed', { p0: name })
}

/** 影响面中文名（对话框 select 里显示）。 */
const AI_IMPACT_LABELS = Object.freeze({
  read: t('cad3d.dialog.read-only'),
  create: t('cad3d.ribbon.group.curve-create'),
  destructive: t('cad3d.dialog.delete-confirmation-required'),
})

/** 各工具的参数示例：切换工具时只改描述，不覆盖用户已改的参数。 */
function defaultAiArgs(toolName) {
  switch (toolName) {
    case 'cad.create_point':
      return '{\n  "point": [0, 0, 0]\n}'
    case 'cad.create_line':
      return '{\n  "start": [0, 0, 0],\n  "end": [3, 4, 0]\n}'
    case 'cad.create_circle':
      return '{\n  "center": [10, 0, 0],\n  "radius": 2\n}'
    case 'cad.create_spline':
      return '{\n  "fitPoints": [[0, 0, 0], [1, 2, 0], [3, 0, 0]]\n}'
    case 'cad.create_planar_surface':
      return '{\n  "origin": [0, 0, 0],\n  "u": [2, 0, 0],\n  "v": [0, 3, 0]\n}'
    case 'cad.create_extrude_surface':
      return '{\n  "profile": ["pt-1", "pt-2", "pt-3"],\n  "vector": [0, 0, 4]\n}'
    case 'cad.delete_objects':
      return '{\n  "ids": ["pt-1"]\n}'
    case 'cad.run_script':
      return GEO_SCRIPT_SAMPLE
    default:
      return '{}'
  }
}

/**
 * 打开「运行脚本」对话框。
 *
 * textarea 里是 JSON actions；提交走 `session.script(actions)`，成功后提示新建
 * ids 与撤销标签，失败原文内联保留（用户改 JSON 可直接重试）。
 *
 * @param {object} api
 * @param {{ session: object }} options
 */
export function openGeoScriptDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: GEO_SCRIPT_DIALOG_ID,
    title: t('cad3d.dialog.run-geometry-script'),
    description:
      t('cad3d.dialog.submit-create-update-delete-actions-at-once'),
    dialogKind: 'geo-script',
    actionText: t('cad3d.dialog.run-script'),
    hintText:
      t('cad3d.dialog.json-looks-like-actions-op-create-objects-op') +
      t('cad3d.dialog.create-actions-in-one-script-apply-in-order-if'),
    // 脚本动辄多行：wide 档（720×600）比 compact 更适合看 JSON；过低时
    // 正文仍可滚动，但关键按钮/确认框必须落在首屏。
    size: 'wide',
    fields: [
      {
        key: 'script',
        label: t('cad3d.dialog.script-json'),
        control: 'textarea',
        param: 'script',
        value: GEO_SCRIPT_SAMPLE,
        rows: 12,
        placeholder: GEO_SCRIPT_SAMPLE,
      },
    ],
    submitText: t('cad3d.dialog.run-2'),
    busyText: t('cad3d.dialog.running'),
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // “导入示例占位”：示例已预填；按钮让用户改乱后一键恢复，比 empty state 好排查。
  const textarea = shell.inputs[0]
  const exampleButton = shell.doc.createElement('button')
  exampleButton.type = 'button'
  exampleButton.className = 'bio-geo-btn bio-geo-dialog-example'
  exampleButton.textContent = t('cad3d.dialog.fill-example')
  exampleButton.setAttribute('data-geo-action', 'script-example')
  exampleButton.addEventListener('click', () => {
    if (textarea !== undefined) {
      textarea.value = GEO_SCRIPT_SAMPLE
      textarea.setAttribute('aria-invalid', 'false')
      textarea.scrollTop = 0
      textarea.focus?.()
    }
    shell.error.hidden = true
  })
  shell.form.insertBefore(exampleButton, shell.error)

  wireForm(api, shell, {
    fields: [
      {
        key: 'script',
        label: t('cad3d.dialog.script-json'),
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      const parsed = parseScriptText(values.script)
      return parsed.ok ? null : { message: parsed.message, index: 0 }
    },
    perform: (values) => {
      const parsed = parseScriptText(values.script)
      if (!parsed.ok) return { ok: false, message: parsed.message }
      return options.session.script(parsed.actions)
    },
    onSuccess: (result) => {
      const ids = Array.isArray(result.ids) ? result.ids : []
      const label =
        typeof result.history?.undoLabel === 'string' && result.history.undoLabel !== ''
          ? result.history.undoLabel
          : t('cad3d.dialog.run-geometry-script')
      if (ids.length === 0) {
        api.notify?.(t('cad3d.dialog.script-executed-one-undo-p0', { p0: label }), 'info')
        return
      }
      api.notify?.(
        t('cad3d.dialog.script-executed-created-p0-objects-p1-one-undo', { p0: ids.length, p1: ids.join('、'), p2: label }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.run-script'),
    submitText: t('cad3d.dialog.run-2'),
    busyText: t('cad3d.dialog.running'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/**
 * 打开「AI 工具」对话框（M8/P185）。
 *
 * 工具 select 来自 `GET /api/geo/ai/tools`（服务端唯一事实来源）；args 是 JSON
 * textarea，confirm 勾选框只在 destructive 工具上必要。删除未勾选时**不在客户端
 * 拦截**：请求照发，服务端回 409 `geo-confirm-required`，窗口里显示原文——确认
 * 闸门必须由服务端把住，客户端“看起来禁用了”不算数。
 *
 * @param {object} api
 * @param {{ session: object }} options
 * @returns {Promise<object>}
 */
export async function openGeoAiToolsDialog(api, options = {}) {
  const session = options.session
  if (session === null || typeof session !== 'object' || typeof session.aiTools !== 'function') {
    const message = t('cad3d.dialog.the-current-host-has-no-ai-tools-capability-the')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const listed = await session.aiTools()
  if (listed?.ok !== true) {
    const message =
      typeof listed?.message === 'string' && listed.message !== ''
        ? listed.message
        : t('cad3d.dialog.failed-to-read-the-ai-tool-table')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const tools = Array.isArray(listed.tools) ? listed.tools : []
  if (tools.length === 0) {
    const message = t('cad3d.dialog.the-ai-tool-table-is-empty-nothing-can-be-called')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const toolByName = new Map()
  for (const tool of tools) {
    if (isRecordValue(tool) && typeof tool.name === 'string' && tool.name !== '') {
      toolByName.set(tool.name, tool)
    }
  }
  const names = [...toolByName.keys()]
  if (names.length === 0) {
    const message = t('cad3d.dialog.the-ai-tool-table-has-no-usable-tool-names')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_AI_TOOLS_DIALOG_ID,
    title: t('cad3d.dialog.ai-tool-call'),
    description:
      t('cad3d.dialog.build-one-call-from-the-tool-table-read-returns'),
    dialogKind: 'geo-ai-tools',
    actionText: t('cad3d.dialog.call-ai-tool'),
    hintText: t('cad3d.dialog.arguments-are-a-json-object-if-a-delete-tool-is'),
    fields: [
      {
        key: 'tool',
        label: t('cad3d.dialog.tool'),
        control: 'select',
        param: 'tool',
        value: names[0],
        options: names.map((name) => {
          const impact = toolByName.get(name)?.impact
          const label = AI_IMPACT_LABELS[impact] ?? impact ?? ''
          return { value: name, label: label === '' ? name : `${name}（${label}）` }
        }),
      },
      {
        key: 'args',
        label: t('cad3d.dialog.arguments-json'),
        control: 'textarea',
        param: 'args',
        value: defaultAiArgs(names[0]),
        rows: 6,
        placeholder: '{}',
      },
      {
        key: 'confirm',
        label: t('cad3d.dialog.confirm-deletion-required-for-destructive-tools'),
        control: 'checkbox',
        param: 'confirm',
        value: false,
      },
    ],
    // standard（520×440）：select + 6 行参数 + confirm 勾选都在首屏。
    size: 'standard',
    submitText: t('cad3d.dialog.call'),
    busyText: t('cad3d.dialog.calling'),
    session,
    requireMethod: 'aiCall',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  const [toolSelect] = shell.inputs
  const description = shell.doc.createElement('p')
  description.className = 'bio-geo-dialog-hint'
  description.setAttribute('data-geo-tool-description', '')
  const describeTool = () => {
    const selected = toolByName.get(toolSelect?.value)
    description.textContent =
      selected === undefined
        ? ''
        : `${selected.impact}：${selected.description ?? ''}`
  }
  describeTool()
  shell.form.insertBefore(description, shell.error)
  toolSelect?.addEventListener('change', () => {
    describeTool()
    shell.error.hidden = true
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'tool',
        label: t('cad3d.dialog.tool'),
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
      { key: 'args', label: t('cad3d.dialog.arguments-json'), parse: (text) => (typeof text === 'string' ? text : '') },
      { key: 'confirm', label: t('cad3d.dialog.confirm') },
    ],
    validate: (values) => {
      if (!toolByName.has(values.tool)) {
        return { message: t('cad3d.dialog.select-an-ai-tool'), index: 0 }
      }
      const parsed = parseAiArgsText(values.args)
      if (!parsed.ok) return { message: parsed.message, index: 1 }
      return null
    },
    perform: async (values) => {
      const tool = toolByName.get(values.tool)
      if (tool === undefined) return { ok: false, message: t('cad3d.dialog.select-an-ai-tool') }
      const parsed = parseAiArgsText(values.args)
      if (!parsed.ok) return { ok: false, message: parsed.message }
      const result = await options.session.aiCall(
        tool.name,
        parsed.args,
        values.confirm === true,
      )
      return result.ok ? { ...result, tool: tool.name } : result
    },
    onSuccess: (result) => {
      const tool = typeof result.tool === 'string' ? result.tool : t('cad3d.dialog.ai-tools')
      api.notify?.(formatAiCallSummary(tool, result), 'info')
    },
    actionText: t('cad3d.dialog.call-ai-tool'),
    submitText: t('cad3d.dialog.call'),
    busyText: t('cad3d.dialog.calling'),
    inlineFailure: true,
  })
  return { ok: true, opened: true }
}

/**
 * 打开「剖切平面」对话框（M7 显示分析）。
 *
 * 一个窗口同时承担“开/关”：checkbox 勾上即启用，取消勾选提交后清除 clipping。
 * offset 沿当前工作平面法向平移；flip 只反转保留侧，不移动切口。
 * 本文件不 import three：真正的材质/渲染由 `index.js` 注入的 `apply` 落下去。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{
 *   section?: {enabled?:boolean, offset?:number, flipped?:boolean},
 *   cplaneLabel?: string,
 *   limits?: {min:number, max:number},
 *   apply: (values:{enabled:boolean, offset:number, flip:boolean}) => {ok:boolean, message?:string},
 * }} options
 * @returns {{ok:boolean, opened?:boolean, focused?:boolean, message?:string}}
 */
export function openSectionDialog(api, options = {}) {
  const current = options.section ?? {}
  const cplaneLabel =
    typeof options.cplaneLabel === 'string' && options.cplaneLabel !== ''
      ? options.cplaneLabel
      : 'World XY'
  const limit =
    options.limits !== undefined && Number.isFinite(options.limits.max)
      ? Math.abs(options.limits.max)
      : SECTION_OFFSET_LIMIT
  const offset = Number.isFinite(current.offset) ? current.offset : 0

  const fields = [
    {
      key: 'enabled',
      label: t('cad3d.dialog.enable-section'),
      param: 'enabled',
      control: 'checkbox',
      value: current.enabled === true,
    },
    {
      key: 'offset',
      label: t('cad3d.dialog.offset-m'),
      param: 'offset',
      value: String(offset),
    },
    {
      key: 'flip',
      label: t('cad3d.dialog.flip-kept-side'),
      param: 'flip',
      control: 'checkbox',
      value: current.flipped === true,
    },
  ]

  const shell = openDialogShell(api, {
    id: GEO_VIEW_SECTION_DIALOG_ID,
    title: t('cad3d.dialog.section-plane'),
    description: t('cad3d.dialog.use-the-current-cplane-p0-as-the-section-plane', { p0: cplaneLabel }),
    dialogKind: 'view-section',
    actionText: t('cad3d.dialog.apply-section'),
    hintText:
      t('cad3d.dialog.offset-moves-along-the-cplane-normal-p0-p1-m', { p0: SECTION_OFFSET_LIMIT, p1: SECTION_OFFSET_LIMIT }) +
      t('cad3d.dialog.flip-reverses-the-kept-side-current-model', { p0: limit.toFixed(2) }),
    fields,
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.applying'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'enabled', label: t('cad3d.dialog.enable-section') },
      { key: 'offset', label: t('cad3d.dialog.offset-m') },
      { key: 'flip', label: t('cad3d.dialog.flip-kept-side') },
    ],
    validate: (values) => {
      if (!Number.isFinite(values.offset)) {
        return { message: t('cad3d.dialog.offset-must-be-a-finite-number-meters'), index: 1 }
      }
      if (values.offset < -SECTION_OFFSET_LIMIT || values.offset > SECTION_OFFSET_LIMIT) {
        return {
          message: t('cad3d.dialog.offset-must-be-between-p0-and-p1-m', { p0: SECTION_OFFSET_LIMIT, p1: SECTION_OFFSET_LIMIT }),
          index: 1,
        }
      }
      return null
    },
    perform: async (values) => options.apply(values),
    onSuccess: (result) => {
      if (result?.enabled === true) {
        const text = Number.isFinite(result.offset) ? result.offset.toFixed(2) : '0.00'
        api.notify?.(t('cad3d.dialog.section-enabled-offset-p0-m', { p0: text }), 'info')
      } else {
        api.notify?.(t('cad3d.dialog.section-disabled'), 'info')
      }
    },
    actionText: t('cad3d.dialog.apply-section'),
    submitText: t('cad3d.dialog.apply'),
    busyText: t('cad3d.dialog.applying'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「捕捉设置」对话框（M7/P197）：逐类型开关 + 捕捉半径（5–30 px）。
 *
 * 表单直接读写 `createSnapSettings` 的实例；保存即生效（状态变化会通知状态栏
 * 与视口，视口在下一次指针移动时按新类型/半径重算候选）。勾选框参数名固定为
 * `type-<type>`，半径参数名为 `radius`，验收脚本按 data-geo-param 操作。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{ settings: object }} options settings = createSnapSettings() 实例
 */
export function openSnapSettingsDialog(api, options = {}) {
  const settings = options.settings
  if (
    settings === null ||
    typeof settings !== 'object' ||
    typeof settings.get !== 'function' ||
    typeof settings.setType !== 'function' ||
    typeof settings.setRadiusPx !== 'function'
  ) {
    const message = t('cad3d.dialog.snap-state-is-not-ready-snap-settings-cannot-be')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const current = settings.get()
  const typeFields = SNAP_TYPES_WITH_GRID.map((type) => ({
    key: `type-${type}`,
    label: SNAP_TYPE_LABELS[type] ?? type,
    param: `type-${type}`,
    control: 'checkbox',
    value: current.types?.[type] !== false,
  }))
  const radiusField = {
    key: 'radius',
    label: t('cad3d.dialog.snap-radius-pixels'),
    param: 'radius',
    value: String(Number.isFinite(current.radiusPx) ? current.radiusPx : SNAP_RADIUS_MIN),
    hint: t('cad3d.dialog.p0-p1-pixels', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }),
    inputMode: 'numeric',
  }
  const fields = [...typeFields, radiusField]
  const radiusIndex = fields.length - 1

  const shell = openDialogShell(api, {
    id: GEO_SNAP_SETTINGS_DIALOG_ID,
    title: t('cad3d.dialog.snap-settings'),
    description:
      t('cad3d.dialog.toggle-object-snap-types-and-set-the-snap', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }) +
      t('cad3d.dialog.takes-effect-immediately-after-saving'),
    dialogKind: 'snap-settings',
    actionText: t('cad3d.dialog.save-snap-settings'),
    hintText: t('cad3d.dialog.unchecked-types-no-longer-snap-a-larger-radius'),
    fields,
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map((field) => ({ key: field.key, label: field.label })),
    validate: (values) => {
      const radius = values.radius
      if (!Number.isFinite(radius)) {
        return { message: t('cad3d.dialog.snap-radius-must-be-between-p0-and-p1-px', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }), index: radiusIndex }
      }
      if (radius < SNAP_RADIUS_MIN || radius > SNAP_RADIUS_MAX) {
        return {
          message: t('cad3d.dialog.snap-radius-must-be-between-p0-and-p1-px', { p0: SNAP_RADIUS_MIN, p1: SNAP_RADIUS_MAX }),
          index: radiusIndex,
        }
      }
      return null
    },
    perform: (values) => {
      for (const type of SNAP_TYPES_WITH_GRID) {
        settings.setType(type, values[`type-${type}`] === true)
      }
      settings.setRadiusPx(values.radius)
      const updated = settings.get()
      api.notify?.(t('cad3d.dialog.snap-settings-updated-radius-p0-px', { p0: updated.radiusPx }), 'info')
      return { ok: true, radiusPx: updated.radiusPx, types: updated.types }
    },
    actionText: t('cad3d.dialog.save-snap-settings'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 命名工作平面（M7/P198） ─────────────────────── */

/**
 * 打开「保存工作平面」对话框。
 *
 * 名称 1–64 字符；重名**不弹原生 confirm**：第一次提交只把按钮改成「覆盖保存」
 * 并在表单内联提示，再点一次才真正覆盖——这样一次误点不会丢掉旧平面，也不需要
 * 让浏览器把焦点抢到 confirm 上。
 *
 * 保存动作由 index 注入的 store 完成（localStorage 适配在
 * `geo-cplane-store.js`，测试可注入内存 storage）。当前平面在提交时现取，
 * 避免对话框打开后平面又被命令切走时存下旧值。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{
 *   plane: object,
 *   activeName?: string|null,
 *   store: { find:Function, save:Function },
 *   getPlane?: () => object,
 *   onSaved?: (result:object) => void,
 * }} options
 * @returns {{ok:boolean, opened?:boolean, focused?:boolean, message?:string}}
 */
export function openCPlaneSaveDialog(api, options = {}) {
  const store = options.store
  if (
    store === null ||
    typeof store !== 'object' ||
    typeof store.find !== 'function' ||
    typeof store.save !== 'function'
  ) {
    const message = t('cad3d.dialog.cplane-storage-is-not-ready-the-cplane-cannot')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const currentName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : ''
  const shell = openDialogShell(api, {
    id: GEO_CPLANE_SAVE_DIALOG_ID,
    title: t('cad3d.dialog.save-cplane'),
    description:
      t('cad3d.dialog.save-the-current-cplane-as-a-named-plane-it-is'),
    dialogKind: 'cplane-save',
    actionText: t('cad3d.dialog.save-cplane'),
    hintText: t('cad3d.dialog.current-plane-p0-name-length-1-64-a-duplicate', { p0: cplaneDetailText(options.plane) }),
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.name'),
        param: 'name',
        value: currentName,
        inputMode: 'text',
        placeholder: t('cad3d.dialog.e-g-sloped-roof'),
      },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let overwriteArmed = false
  // 改名后必须重新确认：否则用户第一次确认了 A，改成 B 再提交会“顺手”覆盖 B。
  shell.inputs[0]?.addEventListener('input', () => {
    overwriteArmed = false
    shell.submitButton.textContent = t('cad3d.dialog.save')
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.name'),
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidCPlaneName(values.name)) {
        return {
          message: t('cad3d.dialog.the-cplane-name-must-be-1-64-characters-non'),
          index: 0,
        }
      }
      const existing = store.find(values.name)
      if (existing?.ok === true && existing.found === true && overwriteArmed !== true) {
        overwriteArmed = true
        shell.submitButton.textContent = t('cad3d.dialog.overwrite')
        return {
          message: t('cad3d.dialog.a-cplane-named-p0-already-exists-click', { p0: existing.entry.name }),
          index: 0,
        }
      }
      return null
    },
    perform: (values) => {
      const plane = typeof options.getPlane === 'function' ? options.getPlane() : options.plane
      return store.save(values.name, plane)
    },
    onSuccess: (result) => {
      const name = result?.entry?.name ?? ''
      options.onSaved?.(result)
      api.notify?.(
        result?.overwritten === true
          ? t('cad3d.dialog.overwrote-cplane-p0', { p0: name })
          : t('cad3d.dialog.saved-cplane-p0', { p0: name }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.save-cplane'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「管理工作平面」对话框：本机已保存平面列表 + 加载/删除。
 *
 * 列表每次操作后**就地重绘**（不关窗），空列表给空状态而不是空白面板。
 * 加载成功即关闭窗口（用户已经看到状态栏切换）；删除留在窗口里继续管理。
 *
 * @param {object} api
 * @param {{
 *   store: { list:Function, load:Function, remove:Function },
 *   activeName?: string|null,
 *   onLoad?: (name:string) => object,
 *   onDelete?: (name:string) => object,
 * }} options
 * @returns {{ok:boolean, opened?:boolean, focused?:boolean, message?:string}}
 */
export function openCPlaneManageDialog(api, options = {}) {
  const store = options.store
  if (
    store === null ||
    typeof store !== 'object' ||
    typeof store.list !== 'function' ||
    typeof store.load !== 'function' ||
    typeof store.remove !== 'function'
  ) {
    const message = t('cad3d.dialog.cplane-storage-is-not-ready-cplanes-cannot-be')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const activeName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : null
  const shell = openDialogShell(api, {
    id: GEO_CPLANE_MANAGE_DIALOG_ID,
    title: t('cad3d.dialog.manage-cplanes'),
    description: t('cad3d.dialog.load-or-delete-cplanes-saved-on-this-machine'),
    dialogKind: 'cplane-manage',
    actionText: t('cad3d.dialog.manage-cplanes'),
    hintText: t('cad3d.dialog.loading-switches-the-current-cplane-immediately'),
    fields: [],
    submitText: t('cad3d.index.disabled'),
    busyText: t('cad3d.dialog.working'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // 这个窗口只有列表与行内按钮，没有表单要提交：去掉主按钮，关闭走取消键。
  shell.submitButton.remove()
  shell.cancelButton.textContent = t('cad3d.index.disabled')

  const list = shell.doc.createElement('div')
  list.className = 'bio-geo-cplane-list'
  list.setAttribute('data-role', 'cplane-list')
  shell.form.insertBefore(list, shell.error)

  function showError(message) {
    shell.error.textContent = message
    shell.error.hidden = false
  }

  function addRow(entry) {
    const row = shell.doc.createElement('div')
    row.className = 'bio-geo-cplane-row'
    row.setAttribute('data-cplane-name', entry.name)

    const name = shell.doc.createElement('span')
    name.className = 'bio-geo-cplane-name'
    const nameText = shell.doc.createElement('span')
    nameText.textContent = entry.name
    name.append(nameText)
    if (activeName !== null && entry.name.toLowerCase() === activeName.toLowerCase()) {
      const badge = shell.doc.createElement('span')
      badge.className = 'bio-geo-cplane-badge'
      badge.textContent = t('cad3d.dialog.current')
      name.append(badge)
    }

    const actions = shell.doc.createElement('div')
    actions.className = 'bio-geo-cplane-actions'

    const loadButton = shell.doc.createElement('button')
    loadButton.type = 'button'
    loadButton.className = 'bio-geo-btn'
    loadButton.textContent = t('cad3d.dialog.load')
    loadButton.setAttribute('data-action', 'cplane-load')
    loadButton.setAttribute('data-cplane-name', entry.name)
    loadButton.addEventListener('click', () => {
      const result = options.onLoad?.(entry.name) ?? store.load(entry.name)
      if (result?.ok !== true) {
        showError(
          typeof result?.message === 'string' && result.message !== ''
            ? result.message
            : `加载工作平面「${entry.name}」失败。`,
        )
        return
      }
      shell.handle.close()
    })

    const deleteButton = shell.doc.createElement('button')
    deleteButton.type = 'button'
    deleteButton.className = 'bio-geo-btn'
    deleteButton.textContent = t('cad3d.dialog.delete')
    deleteButton.setAttribute('data-action', 'cplane-delete')
    deleteButton.setAttribute('data-cplane-name', entry.name)
    deleteButton.addEventListener('click', () => {
      const result = options.onDelete?.(entry.name) ?? store.remove(entry.name)
      if (result?.ok !== true) {
        showError(
          typeof result?.message === 'string' && result.message !== ''
            ? result.message
            : `删除工作平面「${entry.name}」失败。`,
        )
        return
      }
      render()
    })

    actions.append(loadButton, deleteButton)
    row.append(name, actions)
    list.append(row)
  }

  function render() {
    list.textContent = ''
    shell.error.hidden = true
    const result = store.list()
    if (result?.ok !== true) {
      showError(
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '读取本机工作平面失败。',
      )
      return
    }
    const planes = Array.isArray(result.planes) ? result.planes : []
    if (planes.length === 0) {
      const empty = shell.doc.createElement('p')
      empty.className = 'bio-geo-cplane-empty'
      empty.setAttribute('data-role', 'cplane-empty')
      empty.textContent = t('cad3d.dialog.no-saved-cplanes-yet-use-save-cplane-to-store')
      list.append(empty)
      return
    }
    for (const entry of planes) addRow(entry)
  }

  render()
  return { ok: true, opened: true }
}

/* ─────────────────────── 编组（P212） ─────────────────────── */

/**
 * 打开「编组」对话框：给当前选择命名一个组。
 *
 * 名称默认取第一个未占用的「组 N」；与已有组同名时会先提示“并入该组”，
 * 用户再点一次才提交——避免手快点确定就把两批对象悄悄并成一组。
 *
 * @param {object} api
 * @param {{
 *   document: object,
 *   selectionText?: string,
 *   perform: (name:string) => Promise<object>|object,
 *   onSaved?: (result:object) => void,
 * }} options
 */
export function openGroupDialog(api, options = {}) {
  const document = options.document
  const existingGroups = groupNamesInDocument(document)
  const shell = openDialogShell(api, {
    id: GEO_GROUP_DIALOG_ID,
    title: t('cad3d.ribbon.group.group'),
    description: t('cad3d.dialog.name-the-selected-objects-as-a-group-groups-are'),
    dialogKind: 'group',
    actionText: t('cad3d.ribbon.group.group'),
    hintText:
      t('cad3d.dialog.p0-name-length-1-64', { p0: options.selectionText ?? t('cad3d.dialog.current-selection') }) +
      t('cad3d.dialog.a-name-matching-an-existing-group-joins-that'),
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.group-name'),
        param: 'name',
        value: suggestGroupName(document),
        inputMode: 'text',
        placeholder: t('cad3d.dialog.e-g-groupa'),
      },
    ],
    submitText: t('cad3d.ribbon.group.group'),
    busyText: t('cad3d.dialog.grouping'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let mergeArmed = false
  // 改名后必须重新确认：否则确认了 A、再改成 B 提交会“顺手”并进 B。
  shell.inputs[0]?.addEventListener('input', () => {
    mergeArmed = false
    shell.submitButton.textContent = t('cad3d.ribbon.group.group')
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.group-name'),
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: t('cad3d.dialog.group-name-must-be-1-64-characters-non-empty'), index: 0 }
      }
      const normalized = values.name.trim().toLowerCase()
      const existing = existingGroups.find((name) => name.toLowerCase() === normalized)
      if (existing !== undefined && mergeArmed !== true) {
        mergeArmed = true
        shell.submitButton.textContent = t('cad3d.dialog.add-to-group')
        return {
          message: t('cad3d.dialog.a-group-named-p0-already-exists-click-add-to', { p0: existing }),
          index: 0,
        }
      }
      return null
    },
    perform: (values) => options.perform(values.name.trim()),
    onSuccess: (result) => {
      options.onSaved?.(result)
      const name = result?.name ?? ''
      api.notify?.(t('cad3d.dialog.grouped-p0-p1-objects-one-undo', { p0: name, p1: result?.count ?? 0 }), 'info')
    },
    actionText: t('cad3d.ribbon.group.group'),
    submitText: t('cad3d.ribbon.group.group'),
    busyText: t('cad3d.dialog.grouping'),
  })
  return { ok: true, opened: true }
}

/**
 * 重命名文档组（R6）：只改名称，不改变成员。
 *
 * 与旧编组对话框分开：创建允许“同名并入”，重命名必须拒绝重名（否则会把两个
 * 组意外合并）。重名由这里预检 + 服务端校验双保险。
 */
export function openGroupRenameDialog(api, options = {}) {
  const group = options.group
  if (group === null || typeof group !== 'object') {
    const message = t('cad3d.dialog.select-a-document-group-first')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = options.document
  const shell = openDialogShell(api, {
    id: GEO_GROUP_RENAME_DIALOG_ID,
    title: t('cad3d.dialog.rename-group'),
    description: t('cad3d.dialog.document-group-p0-change-its-name-members-stay', { p0: group.id }),
    dialogKind: 'group-rename',
    actionText: t('cad3d.dialog.rename-group'),
    hintText: t('cad3d.dialog.current-name-p0-name-length-1-64-case', { p0: group.name }),
    fields: [
      { key: 'name', label: t('cad3d.dialog.group-name'), param: 'name', value: group.name, inputMode: 'text' },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
    ...(options.session === undefined ? {} : { session: options.session }),
    requireMethod: undefined,
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.group-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: t('cad3d.dialog.group-name-must-be-1-64-characters-non-empty'), index: 0 }
      }
      if (values.name === group.name) return null
      const wanted = values.name.toLowerCase()
      const duplicate = groupNamesInDocument(document).find(
        (name) => name.toLowerCase() === wanted && name !== group.name,
      )
      if (duplicate !== undefined) {
        return { message: t('cad3d.dialog.a-group-named-p0-already-exists-renaming-cannot', { p0: duplicate }), index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === group.name ? { ok: true, unchanged: true } : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.(t('cad3d.dialog.group-name-unchanged-nothing-was-sent'), 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.renamed-document-group-p0-p1', { p0: group.name, p1: result?.name ?? '' }), 'info')
    },
    actionText: t('cad3d.dialog.rename-group'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 保存选择集（R6）：把当前选择存成命名选择；同名时覆盖成员。
 */
export function openSelectionSetSaveDialog(api, options = {}) {
  const document = options.document
  const shell = openDialogShell(api, {
    id: GEO_SELECTION_SET_SAVE_DIALOG_ID,
    title: t('cad3d.dialog.save-selection-set'),
    description: t('cad3d.dialog.save-the-current-selection-as-a-named-selection'),
    dialogKind: 'selection-set-save',
    actionText: t('cad3d.dialog.save-selection-set'),
    hintText:
      t('cad3d.dialog.p0-name-length-1-64-a-same-named-selection-set', { p0: options.selectionText ?? t('cad3d.dialog.current-selection') }) +
      t('cad3d.dialog.a-named-selection-is-a-snapshot-of-the-current'),
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.selection-set-name'),
        param: 'name',
        value: suggestSelectionSetName(document),
        inputMode: 'text',
        placeholder: t('cad3d.dialog.e-g-roof-members'),
      },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.selection-set-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: t('cad3d.dialog.selection-set-name-must-be-1-64-characters-non'), index: 0 }
      }
      return null
    },
    perform: (values) => options.perform(values.name),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.name ?? ''
      api.notify?.(
        t('cad3d.dialog.p0-selection-set-p1-p2-objects-one-undo', { p0: result?.replaced === true ? t('cad3d.dialog.overwrote') : t('cad3d.dialog.saved'), p1: name, p2: result?.count ?? 0 }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.save-selection-set'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/** 重命名选择集（R6）：成员不变，重名拒绝（避免两个选择集在恢复列表里混淆）。 */
export function openSelectionSetRenameDialog(api, options = {}) {
  const set = options.set
  if (set === null || typeof set !== 'object') {
    const message = t('cad3d.dialog.select-a-selection-set-first')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = options.document
  const shell = openDialogShell(api, {
    id: GEO_SELECTION_SET_RENAME_DIALOG_ID,
    title: t('cad3d.dialog.rename-selection-set'),
    description: t('cad3d.dialog.selection-set-p0-change-its-name-members-stay', { p0: set.id }),
    dialogKind: 'selection-set-rename',
    actionText: t('cad3d.dialog.rename-selection-set'),
    hintText: t('cad3d.dialog.current-name-p0-name-length-1-64-case-2', { p0: set.name }),
    fields: [
      { key: 'name', label: t('cad3d.dialog.selection-set-name'), param: 'name', value: set.name, inputMode: 'text' },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.selection-set-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: t('cad3d.dialog.selection-set-name-must-be-1-64-characters-non'), index: 0 }
      }
      if (values.name === set.name) return null
      const duplicate = selectionSetNamesInDocument(document).find(
        (name) => name.toLowerCase() === values.name.toLowerCase() && name !== set.name,
      )
      if (duplicate !== undefined) {
        return { message: t('cad3d.dialog.a-selection-set-named-p0-already-exists', { p0: duplicate }), index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === set.name ? { ok: true, unchanged: true } : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.(t('cad3d.dialog.selection-set-name-unchanged-nothing-was-sent'), 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.renamed-selection-set-p0-p1', { p0: set.name, p1: result?.name ?? '' }), 'info')
    },
    actionText: t('cad3d.dialog.rename-selection-set'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/** 恢复选择集（R6）：从命名选择恢复选中对象（不改变文档）。 */
export function openSelectionSetRestoreDialog(api, options = {}) {
  const sets = Array.isArray(options.sets) ? options.sets : []
  if (sets.length === 0) {
    const message = t('cad3d.dialog.the-current-document-has-no-selection-sets-yet')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const optionsList = sets.map((set) => ({
    value: set.id,
    label: t('cad3d.dialog.p0-p1-objects', { p0: set.name, p1: set.count }),
  }))
  const shell = openDialogShell(api, {
    id: GEO_SELECTION_SET_RESTORE_DIALOG_ID,
    title: t('cad3d.dialog.restore-selection-set'),
    description: t('cad3d.dialog.restore-the-selection-from-a-named-selection'),
    dialogKind: 'selection-set-restore',
    actionText: t('cad3d.dialog.restore-selection-set'),
    hintText: t('cad3d.dialog.members-that-are-hidden-locked-excluded-by-the'),
    fields: [
      {
        key: 'id',
        label: t('cad3d.ribbon.group.selection-set'),
        param: 'id',
        control: 'select',
        value: optionsList[0]?.value ?? '',
        options: optionsList,
      },
    ],
    submitText: t('cad3d.dialog.restore'),
    busyText: t('cad3d.dialog.restoring'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'id',
        label: t('cad3d.ribbon.group.selection-set'),
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
    ],
    validate: (values) =>
      findSelectionSet(options.document, values.id) === undefined
        ? { message: t('cad3d.dialog.the-selection-set-does-not-exist-it-may-have'), index: 0 }
        : null,
    perform: (values) => options.perform(values.id),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.name ?? ''
      const excluded = Number.isFinite(result?.excluded) ? result.excluded : 0
      api.notify?.(
        t('cad3d.dialog.restored-selection-set-p0-p1-objects', { p0: name, p1: result?.count ?? 0 }) +
          `${excluded > 0 ? t('cad3d.dialog.p0-hidden-locked-excluded-by-filter', { p0: excluded }) : ''}。`,
        'info',
      )
    },
    actionText: t('cad3d.dialog.restore-selection-set'),
    submitText: t('cad3d.dialog.restore'),
    busyText: t('cad3d.dialog.restoring'),
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 命名视图（P212） ─────────────────────── */

/**
 * 打开「保存视图」对话框：把当前相机 + 显示模式存到本机 localStorage。
 *
 * @param {object} api
 * @param {{
 *   store: {find:Function, save:Function},
 *   activeName?: string|null,
 *   getCamera: () => object|null,
 *   getDisplayMode?: () => string,
 *   onSaved?: (result:object) => void,
 * }} options
 */
export function openNamedViewSaveDialog(api, options = {}) {
  const store = options.store
  if (
    store === null ||
    typeof store !== 'object' ||
    typeof store.find !== 'function' ||
    typeof store.save !== 'function'
  ) {
    const message = t('cad3d.dialog.named-view-storage-is-not-ready-the-view-cannot')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const currentName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : ''
  const shell = openDialogShell(api, {
    id: GEO_VIEW_SAVE_DIALOG_ID,
    title: t('cad3d.dialog.save-view'),
    description:
      t('cad3d.dialog.save-the-current-camera-position-target-up-fov') +
      t('cad3d.dialog.it-is-written-only-to-this-browser-localstorage'),
    dialogKind: 'view-save',
    actionText: t('cad3d.dialog.save-view'),
    hintText:
      t('cad3d.dialog.name-length-1-64-a-duplicate-name-first-asks') +
      t('cad3d.dialog.and-the-preset-top-front-right-views-do-not'),
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.name'),
        param: 'name',
        value: currentName,
        inputMode: 'text',
        placeholder: t('cad3d.dialog.e-g-view1'),
      },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let overwriteArmed = false
  shell.inputs[0]?.addEventListener('input', () => {
    overwriteArmed = false
    shell.submitButton.textContent = t('cad3d.dialog.save')
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.name'),
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidViewName(values.name)) {
        return { message: t('cad3d.dialog.view-name-must-be-1-64-characters-non-empty-and'), index: 0 }
      }
      const existing = store.find(values.name)
      if (existing?.ok === true && existing.found === true && overwriteArmed !== true) {
        overwriteArmed = true
        shell.submitButton.textContent = t('cad3d.dialog.overwrite')
        return {
          message: t('cad3d.dialog.a-view-named-p0-already-exists-click-overwrite', { p0: existing.entry.name }),
          index: 0,
        }
      }
      return null
    },
    perform: (values) => {
      const camera = typeof options.getCamera === 'function' ? options.getCamera() : null
      if (camera === null || camera === undefined) {
        return { ok: false, message: t('cad3d.dialog.the-3d-viewport-is-not-ready-the-view-cannot-be') }
      }
      const displayMode =
        typeof options.getDisplayMode === 'function' ? options.getDisplayMode() : undefined
      return store.save(values.name, camera, displayMode)
    },
    onSuccess: (result) => {
      options.onSaved?.(result)
      const name = result?.entry?.name ?? ''
      api.notify?.(
        result?.overwritten === true
          ? t('cad3d.dialog.overwrote-view-p0', { p0: name })
          : t('cad3d.dialog.saved-view-p0', { p0: name }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.save-view'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「管理视图」对话框：本机已保存视图列表 + 加载/删除。
 *
 * 列表每次操作后**就地重绘**（不关窗），空列表给空状态而不是空白面板。
 * 加载成功即关闭窗口（用户已经看到相机与状态栏变化）；删除留在窗口里继续管理。
 *
 * @param {object} api
 * @param {{
 *   store: { list:Function, load:Function, remove:Function },
 *   activeName?: string|null,
 *   onLoad?: (name:string) => object,
 *   onDelete?: (name:string) => object,
 * }} options
 */
export function openNamedViewManageDialog(api, options = {}) {
  const store = options.store
  if (
    store === null ||
    typeof store !== 'object' ||
    typeof store.list !== 'function' ||
    typeof store.load !== 'function' ||
    typeof store.remove !== 'function'
  ) {
    const message = t('cad3d.dialog.named-view-storage-is-not-ready-views-cannot-be')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const activeName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : null
  const shell = openDialogShell(api, {
    id: GEO_VIEW_MANAGE_DIALOG_ID,
    title: t('cad3d.dialog.manage-views'),
    description: t('cad3d.dialog.load-or-delete-named-views-saved-on-this'),
    dialogKind: 'view-manage',
    actionText: t('cad3d.dialog.manage-views'),
    hintText: t('cad3d.dialog.loading-restores-the-camera-and-display-mode'),
    fields: [],
    submitText: t('cad3d.index.disabled'),
    busyText: t('cad3d.dialog.working'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // 这个窗口只有列表与行内按钮，没有表单要提交：去掉主按钮，关闭走取消键。
  shell.submitButton.remove()
  shell.cancelButton.textContent = t('cad3d.index.disabled')

  const list = shell.doc.createElement('div')
  list.className = 'bio-geo-view-list'
  list.setAttribute('data-role', 'view-list')
  shell.form.insertBefore(list, shell.error)

  function showError(message) {
    shell.error.textContent = message
    shell.error.hidden = false
  }

  function addRow(entry) {
    const row = shell.doc.createElement('div')
    row.className = 'bio-geo-view-row'
    row.setAttribute('data-view-name', entry.name)

    const name = shell.doc.createElement('span')
    name.className = 'bio-geo-view-name'
    const nameText = shell.doc.createElement('span')
    nameText.textContent = entry.name
    name.append(nameText)
    if (activeName !== null && entry.name.toLowerCase() === activeName.toLowerCase()) {
      const badge = shell.doc.createElement('span')
      badge.className = 'bio-geo-view-badge'
      badge.setAttribute('data-role', 'view-current')
      badge.textContent = t('cad3d.dialog.current')
      name.append(badge)
    }

    const actions = shell.doc.createElement('div')
    actions.className = 'bio-geo-view-actions'

    const loadButton = shell.doc.createElement('button')
    loadButton.type = 'button'
    loadButton.className = 'bio-geo-btn'
    loadButton.textContent = t('cad3d.dialog.load')
    loadButton.setAttribute('data-action', 'view-load')
    loadButton.setAttribute('data-view-name', entry.name)
    loadButton.addEventListener('click', () => {
      const result = options.onLoad?.(entry.name) ?? store.load(entry.name)
      if (result?.ok !== true) {
        showError(
          typeof result?.message === 'string' && result.message !== ''
            ? result.message
            : `加载视图「${entry.name}」失败。`,
        )
        return
      }
      shell.handle.close()
    })

    const deleteButton = shell.doc.createElement('button')
    deleteButton.type = 'button'
    deleteButton.className = 'bio-geo-btn'
    deleteButton.textContent = t('cad3d.dialog.delete')
    deleteButton.setAttribute('data-action', 'view-delete')
    deleteButton.setAttribute('data-view-name', entry.name)
    deleteButton.addEventListener('click', () => {
      const result = options.onDelete?.(entry.name) ?? store.remove(entry.name)
      if (result?.ok !== true) {
        showError(
          typeof result?.message === 'string' && result.message !== ''
            ? result.message
            : `删除视图「${entry.name}」失败。`,
        )
        return
      }
      render()
    })

    actions.append(loadButton, deleteButton)
    row.append(name, actions)
    list.append(row)
  }

  function render() {
    list.textContent = ''
    shell.error.hidden = true
    const result = store.list()
    if (result?.ok !== true) {
      showError(
        typeof result?.message === 'string' && result.message !== ''
          ? result.message
          : '读取本机命名视图失败。',
      )
      return
    }
    const views = Array.isArray(result.views) ? result.views : []
    if (views.length === 0) {
      const empty = shell.doc.createElement('p')
      empty.className = 'bio-geo-view-empty'
      empty.setAttribute('data-role', 'view-empty')
      empty.textContent = t('cad3d.dialog.no-saved-named-views-yet-use-save-view-to-store')
      list.append(empty)
      return
    }
    for (const entry of views) addRow(entry)
  }

  render()
  return { ok: true, opened: true }
}

/* ─────────────────────── 选择过滤器（P200） ─────────────────────── */

/**
 * 打开「选择过滤器」对话框：12 类对象勾选框 + 图层下拉。
 *
 * 保存**立即生效**（写 `createSelectionFilters` 实例，状态栏/面板订阅同一份
 * 状态），不需要再跑第二条命令。至少保留一个类型：全不勾的过滤器语义上
 * “什么都选不中”，与其让用户以为界面坏了，不如内联提示。
 *
 * 图层下拉的“全部”用空字符串作值——`wireForm` 的默认数字解析会把 '' 当成
 * 非法数字，所以这里显式给 `layer` 一个字符串 parse。
 *
 * @param {object} api 客户端插件 facade（需要 `openDialog`）
 * @param {{ filters: object, session?: object, document?: object }} options
 *   filters = `createSelectionFilters()` 实例（命令层注入）
 */
export function openSelectFilterDialog(api, options = {}) {
  const filters = options.filters
  if (
    filters === null ||
    typeof filters !== 'object' ||
    typeof filters.get !== 'function' ||
    typeof filters.set !== 'function'
  ) {
    const message = t('cad3d.dialog.selection-filter-state-is-not-ready-the-filter')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = options.session?.getState?.()?.document ?? options.document ?? null
  const current = filters.get()
  const rows = layerRows(document)
  const formFields = [
    ...GEO_FILTER_TYPES.map((type) => ({
      key: `type-${type.key}`,
      label: type.label,
      param: `type-${type.key}`,
      control: 'checkbox',
      value: current.types.includes(type.key),
    })),
    {
      key: 'layer',
      label: t('cad3d.panel.layer'),
      param: 'layer',
      control: 'select',
      value: current.layerId ?? '',
      options: [
        { value: '', label: t('cad3d.dialog.all-layers-p0-layers', { p0: rows.length }) },
        ...rows.map((row) => ({
          value: row.id,
          label: t('cad3d.dialog.p0-p1-objects', { p0: row.name, p1: row.count }),
        })),
      ],
    },
  ]
  const layerIndex = GEO_FILTER_TYPES.length

  const shell = openDialogShell(api, {
    id: GEO_SELECT_FILTER_DIALOG_ID,
    title: t('cad3d.dialog.selection-filter'),
    description: t('cad3d.dialog.only-objects-matching-the-types-and-layer-can'),
    dialogKind: 'select-filter',
    actionText: t('cad3d.dialog.save-selection-filter'),
    // 12 个类型 + 图层下拉比 compact 高：用 wide 档，避免用户以为只有 8 类。
    size: 'wide',
    hintText:
      t('cad3d.dialog.click-window-select-all-invert-all-follow-the') +
      t('cad3d.dialog.generated-surface-covers-extrude-revolve-loft'),
    fields: formFields,
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      ...GEO_FILTER_TYPES.map((type) => ({ key: `type-${type.key}`, label: type.label })),
      {
        key: 'layer',
        label: t('cad3d.panel.layer'),
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      const enabled = GEO_FILTER_TYPES.filter((type) => values[`type-${type.key}`] === true)
      if (enabled.length === 0) {
        return { message: t('cad3d.dialog.check-at-least-one-type-none-checked-nothing'), index: 0 }
      }
      if (values.layer !== '' && findLayer(document, values.layer) === undefined) {
        return { message: t('cad3d.dialog.the-selected-layer-no-longer-exists-reopen-the'), index: layerIndex }
      }
      return null
    },
    perform: (values) => {
      const types = GEO_FILTER_TYPES.filter((type) => values[`type-${type.key}`] === true).map(
        (type) => type.key,
      )
      const layerId = values.layer === '' ? null : values.layer
      const next = filters.set({ types, layerId })
      const matched = filterIds(document, selectableObjectIds(document), next).length
      const layerName =
        next.layerId === null
          ? t('cad3d.dialog.all')
          : `${findLayer(document, next.layerId)?.name ?? next.layerId}`
      const typeText =
        next.types.length === GEO_FILTER_TYPES.length
          ? t('cad3d.dialog.all')
          : next.types.map((key) => filterTypeLabel(key)).join('、')
      api.notify?.(
        t('cad3d.dialog.selection-filter-active-types-p0-layer-p1-p2', { p0: typeText, p1: layerName, p2: matched }),
        'info',
      )
      return { ok: true, types: next.types, layerId: next.layerId, matched }
    },
    actionText: t('cad3d.dialog.save-selection-filter'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/* ────────────────── 标注对话框（P217：创建 + 编辑） ────────────────── */

/** 点击注释对话框的“编辑”模式目标：必须是同 kind 的注释对象。 */
function annotationTarget(api, session, id, kind, actionText) {
  const object = findObject(session?.getState?.().document, id)
  if (object === undefined || object.kind !== kind || !isAnnotationKind(object.kind)) {
    const message = t('cad3d.dialog.could-not-find-the-p0-object-to-edit-p1', { p0: kind === 'linear-dimension' ? t('cad3d.dialog.linear-dimension') : actionText, p1: String(id) })
    api?.notify?.(message, 'error')
    return null
  }
  return object
}

/** 文本输入解析：标题/引线文字允许首尾空格被裁掉，内部空格保留。 */
function parseAnnotationText(text) {
  return typeof text === 'string' ? text.trim() : ''
}

/** 精度输入解析：先收有限数，整数/范围交给 validate 给逐字段原因。 */
function parsePrecisionInput(text) {
  return parseCoordinate(text)
}

const MAX_TEXT = GEO_ANNOTATION_MAX_TEXT_LENGTH
const MAX_PRECISION = GEO_ANNOTATION_MAX_PRECISION

/** 维度字段的公共校验：覆盖文字长度 + 精度整数/范围。 */
function annotationTextValidation(values, textKey, precisionKey, textIndex, precisionIndex) {
  const text = values[textKey]
  if (typeof text === 'string' && text.length > MAX_TEXT) {
    return { message: t('cad3d.dialog.text-cannot-exceed-p0-characters-currently-p1', { p0: MAX_TEXT, p1: text.length }), index: textIndex }
  }
  if (precisionKey !== undefined) {
    const precision = values[precisionKey]
    if (!Number.isInteger(precision) || precision < 0 || precision > MAX_PRECISION) {
      return { message: t('cad3d.dialog.precision-must-be-an-integer-from-0-to-p0', { p0: MAX_PRECISION }), index: precisionIndex }
    }
  }
  return null
}

/**
 * 打开「线性尺寸」对话框：创建时由命令层先点选两个点；编辑时从文档读取
 * 当前 offset/precision/textOverride 预填。
 *
 * 创建请求由本对话框发一次（`session.create`），编辑走 `session.update`
 * ——两者都是服务端一次公开写 = 一条 undo，失败原文留在窗口错误条，零写入。
 */
export function openAnnotationDimensionDialog(api, options = {}) {
  const session = options.session
  const editing = options.annotation !== undefined && options.annotation !== null
  const target = editing ? options.annotation : null
  if (editing) {
    const checked = annotationTarget(api, session, target.id, 'linear-dimension', t('cad3d.dialog.linear-dimension'))
    if (checked === null) return { ok: false, message: t('cad3d.dialog.could-not-find-the-linear-dimension-to-edit') }
  }
  const startId = editing ? String(target.start) : String(options.startId ?? '')
  const endId = editing ? String(target.end) : String(options.endId ?? '')
  if (startId === '' || endId === '') {
    const message = t('cad3d.dialog.creating-a-linear-dimension-requires-picking')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const offset = editing && Array.isArray(target.offset) ? target.offset : [0, 0, 0.5]
  const precision = editing ? annotationPrecision(target) : 3
  const override =
    editing && typeof target.textOverride === 'string' ? target.textOverride : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.dimension,
    title: editing ? t('cad3d.dialog.edit-linear-dimension') : t('cad3d.dialog.annotate-linear-dimension'),
    description: t('cad3d.dialog.measurement-points-p0-p1-offset-is-the', { p0: startId, p1: endId }),
    dialogKind: 'annotation-dimension',
    actionText: editing ? t('cad3d.dialog.update-linear-dimension') : t('cad3d.dialog.create-linear-dimension'),
    hintText:
      t('cad3d.dialog.offset-in-m-the-dimension-line-translates'),
    fields: [
      { key: 'dx', label: t('cad3d.dialog.offset-dx-m'), param: 'dx', value: String(offset[0] ?? 0) },
      { key: 'dy', label: t('cad3d.dialog.offset-dy-m'), param: 'dy', value: String(offset[1] ?? 0) },
      { key: 'dz', label: t('cad3d.dialog.offset-dz-m'), param: 'dz', value: String(offset[2] ?? 0.5) },
      { key: 'precision', label: t('cad3d.dialog.precision-0-6'), param: 'precision', value: String(precision) },
      {
        key: 'textOverride',
        label: t('cad3d.dialog.override-text-optional'),
        param: 'textOverride',
        value: override,
        inputMode: 'text',
      },
    ],
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'dx', label: t('cad3d.dialog.offset-dx-m') },
      { key: 'dy', label: t('cad3d.dialog.offset-dy-m') },
      { key: 'dz', label: t('cad3d.dialog.offset-dz-m') },
      { key: 'precision', label: t('cad3d.dialog.precision-0-6'), parse: parsePrecisionInput },
      { key: 'textOverride', label: t('cad3d.dialog.override-text-optional'), parse: parseAnnotationText },
    ],
    validate: (values) => {
      const common = annotationTextValidation(
        values,
        'textOverride',
        'precision',
        4,
        3,
      )
      if (common !== null) return common
      if (!editing && startId === endId) {
        return { message: t('cad3d.dialog.the-two-measurement-points-of-a-dimension'), index: 0 }
      }
      if (
        editing &&
        typeof target.textOverride === 'string' &&
        target.textOverride !== '' &&
        values.textOverride === ''
      ) {
        return {
          message: t('cad3d.dialog.override-text-cannot-be-cleared-while-editing'),
          index: 4,
        }
      }
      return null
    },
    perform: (values) => {
      const patch = {
        offset: [values.dx, values.dy, values.dz],
        precision: values.precision,
      }
      if (values.textOverride !== '') patch.textOverride = values.textOverride
      if (editing) return session.update(target.id, patch)
      return session.create({
        kind: 'linear-dimension',
        start: startId,
        end: endId,
        ...patch,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.p0-linear-dimension-p1', { p0: editing ? t('cad3d.dialog.updated') : t('cad3d.dialog.created'), p1: created }), 'info')
    },
    actionText: editing ? t('cad3d.dialog.update-linear-dimension') : t('cad3d.dialog.create-linear-dimension'),
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「文字」对话框：锚点由命令层点选（创建）或文档读取（编辑）。
 * 旋转角以度输入、文档里存弧度（与椭圆对话框同一口径）。
 */
export function openAnnotationTextDialog(api, options = {}) {
  const session = options.session
  const editing = options.annotation !== undefined && options.annotation !== null
  const target = editing ? options.annotation : null
  if (editing) {
    const checked = annotationTarget(api, session, target.id, 'text', t('cad3d.ribbon.group.annotate-text'))
    if (checked === null) return { ok: false, message: t('cad3d.dialog.could-not-find-the-text-to-edit') }
  }
  const positionId = editing ? String(target.position) : String(options.pointId ?? '')
  if (positionId === '') {
    const message = t('cad3d.dialog.creating-text-requires-picking-a-point-as-the')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const height = editing && Number.isFinite(target.height) ? target.height : 0.25
  const rotation = editing && Number.isFinite(target.rotation) ? target.rotation : 0
  const text = editing && typeof target.text === 'string' ? target.text : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.text,
    title: editing ? t('cad3d.dialog.edit-text') : t('cad3d.dialog.create-text'),
    description: t('cad3d.dialog.anchor-p0-text-height-in-m-rotation-in-degrees', { p0: positionId }),
    dialogKind: 'annotation-text',
    actionText: editing ? t('cad3d.dialog.update-text') : t('cad3d.dialog.create-text'),
    hintText: t('cad3d.dialog.text-1-512-characters-text-height-0-m-rotation'),
    fields: [
      { key: 'text', label: t('cad3d.ribbon.group.annotate-text'), param: 'text', value: text, inputMode: 'text' },
      { key: 'height', label: t('cad3d.dialog.text-height-m'), param: 'height', value: String(height) },
      {
        key: 'rotation',
        label: t('cad3d.dialog.rotation'),
        param: 'rotation',
        value: String((rotation * 180) / Math.PI),
      },
    ],
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'text', label: t('cad3d.ribbon.group.annotate-text'), parse: parseAnnotationText },
      { key: 'height', label: t('cad3d.dialog.text-height-m'), parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') },
      { key: 'rotation', label: t('cad3d.dialog.rotation') },
    ],
    validate: (values) => {
      if (values.text === '') {
        return { message: t('cad3d.dialog.text-cannot-be-empty-1-512-characters'), index: 0 }
      }
      if (values.text.length > MAX_TEXT) {
        return { message: t('cad3d.dialog.text-cannot-exceed-p0-characters', { p0: MAX_TEXT }), index: 0 }
      }
      return null
    },
    perform: (values) => {
      const rotationRadians = (values.rotation * Math.PI) / 180
      const patch = {
        text: values.text,
        height: values.height,
        rotation: rotationRadians,
      }
      if (editing) return session.update(target.id, patch)
      return session.create({
        kind: 'text',
        position: positionId,
        ...patch,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.p0-text-p1', { p0: editing ? t('cad3d.dialog.updated') : t('cad3d.dialog.created'), p1: created }), 'info')
    },
    actionText: editing ? t('cad3d.dialog.update-text') : t('cad3d.dialog.create-text'),
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「引线」对话框：创建时由命令层连续点选 ≥2 个点；编辑时只改文字/字高
 * （折线顶点要重新点选才能改，P217 不做“编辑时重新拾取”）。
 */
export function openAnnotationLeaderDialog(api, options = {}) {
  const session = options.session
  const editing = options.annotation !== undefined && options.annotation !== null
  const target = editing ? options.annotation : null
  if (editing) {
    const checked = annotationTarget(api, session, target.id, 'leader', t('cad3d.dialog.leader'))
    if (checked === null) return { ok: false, message: t('cad3d.dialog.could-not-find-the-leader-to-edit') }
  }
  const pointIds = editing
    ? Array.isArray(target.points)
      ? [...target.points]
      : []
    : Array.isArray(options.pointIds)
      ? [...options.pointIds]
      : []
  if (pointIds.length < 2) {
    const message = t('cad3d.dialog.creating-a-leader-requires-picking-at-least-2')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const text = editing && typeof target.text === 'string' ? target.text : ''
  const height = editing && Number.isFinite(target.height) ? target.height : 0.25
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.leader,
    title: editing ? t('cad3d.dialog.edit-leader') : t('cad3d.dialog.create-leader'),
    description: t('cad3d.dialog.leader-has-p0-vertices-text-appears-at-the-end', { p0: pointIds.length }),
    dialogKind: 'annotation-leader',
    actionText: editing ? t('cad3d.dialog.update-leader') : t('cad3d.dialog.create-leader'),
    hintText: t('cad3d.dialog.text-1-512-characters-text-height-0-m-the'),
    fields: [
      { key: 'text', label: t('cad3d.ribbon.group.annotate-text'), param: 'text', value: text, inputMode: 'text' },
      { key: 'height', label: t('cad3d.dialog.text-height-m'), param: 'height', value: String(height) },
    ],
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'text', label: t('cad3d.ribbon.group.annotate-text'), parse: parseAnnotationText },
      { key: 'height', label: t('cad3d.dialog.text-height-m'), parse: parsePositiveLength, hint: t('cad3d.dialog.decimal-in-meters-greater-than-0') },
    ],
    validate: (values) => {
      if (values.text === '') return { message: t('cad3d.dialog.leader-text-cannot-be-empty-1-512-characters'), index: 0 }
      if (values.text.length > MAX_TEXT) {
        return { message: t('cad3d.dialog.text-cannot-exceed-p0-characters', { p0: MAX_TEXT }), index: 0 }
      }
      return null
    },
    perform: (values) => {
      if (editing) return session.update(target.id, { text: values.text, height: values.height })
      return session.create({
        kind: 'leader',
        points: pointIds,
        text: values.text,
        height: values.height,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.p0-leader-p1', { p0: editing ? t('cad3d.dialog.updated') : t('cad3d.dialog.created'), p1: created }), 'info')
    },
    actionText: editing ? t('cad3d.dialog.update-leader') : t('cad3d.dialog.create-leader'),
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「标高」对话框：锚点由命令层点选；标高值自动取该点 Z 坐标，精度/覆盖
 * 文字可改。创建与编辑共用同一个窗口。
 */
export function openAnnotationLevelDialog(api, options = {}) {
  const session = options.session
  const editing = options.annotation !== undefined && options.annotation !== null
  const target = editing ? options.annotation : null
  if (editing) {
    const checked = annotationTarget(api, session, target.id, 'level', t('cad3d.dialog.elevation'))
    if (checked === null) return { ok: false, message: t('cad3d.dialog.could-not-find-the-elevation-to-edit') }
  }
  const pointId = editing ? String(target.point) : String(options.pointId ?? '')
  if (pointId === '') {
    const message = t('cad3d.dialog.creating-an-elevation-requires-picking-a-point')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const precision = editing ? annotationPrecision(target) : 3
  const override =
    editing && typeof target.textOverride === 'string' ? target.textOverride : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.level,
    title: editing ? t('cad3d.dialog.edit-elevation') : t('cad3d.dialog.create-elevation'),
    description: t('cad3d.dialog.anchor-p0-the-elevation-value-is-taken', { p0: pointId }),
    dialogKind: 'annotation-level',
    actionText: editing ? t('cad3d.dialog.update-elevation') : t('cad3d.dialog.create-elevation'),
    hintText: t('cad3d.dialog.leave-override-text-empty-to-show-z-m'),
    fields: [
      {
        key: 'textOverride',
        label: t('cad3d.dialog.override-text-optional'),
        param: 'textOverride',
        value: override,
        inputMode: 'text',
      },
      { key: 'precision', label: t('cad3d.dialog.precision-0-6'), param: 'precision', value: String(precision) },
    ],
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'textOverride', label: t('cad3d.dialog.override-text-optional'), parse: parseAnnotationText },
      { key: 'precision', label: t('cad3d.dialog.precision-0-6'), parse: parsePrecisionInput },
    ],
    validate: (values) => {
      const common = annotationTextValidation(values, 'textOverride', 'precision', 0, 1)
      if (common !== null) return common
      if (
        editing &&
        typeof target.textOverride === 'string' &&
        target.textOverride !== '' &&
        values.textOverride === ''
      ) {
        return {
          message: t('cad3d.dialog.override-text-cannot-be-cleared-while-editing'),
          index: 0,
        }
      }
      return null
    },
    perform: (values) => {
      const patch = { precision: values.precision }
      if (values.textOverride !== '') patch.textOverride = values.textOverride
      if (editing) return session.update(target.id, patch)
      return session.create({
        kind: 'level',
        point: pointId,
        ...patch,
      })
    },
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(t('cad3d.dialog.p0-elevation-p1', { p0: editing ? t('cad3d.dialog.updated') : t('cad3d.dialog.created'), p1: created }), 'info')
    },
    actionText: editing ? t('cad3d.dialog.update-elevation') : t('cad3d.dialog.create-elevation'),
    submitText: editing ? t('cad3d.dialog.save') : t('cad3d.ribbon.group.curve-create'),
    busyText: editing ? t('cad3d.dialog.saving') : t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}


/* ─────────────────────────── 块（P241） ─────────────────────────── */

/** 块名：与文档契约一致（1–64 字符、无控制字符）。 */
function isValidBlockName(name) {
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    name.trim().length <= 64 &&
    !/[\u0000-\u001f\u007f]/.test(name)
  )
}

/** 弧度 ← 角度；对话框给工程角度，文档层统一存弧度。 */
function degreesToRadians(degrees) {
  return (degrees * Math.PI) / 180
}

/** 角度 → 弧度字符串（预填用，避免 90 变成 1.570796…）。 */
function radiansToDegreesText(radians) {
  const degrees = (radians * 180) / Math.PI
  return String(Number(degrees.toFixed(6)))
}

/** 单选下拉：值本身就是字符串，不要走数字解析。 */
function parseBlockSelect(text) {
  return typeof text === 'string' && text !== '' ? text : undefined
}

/**
 * 打开「创建块」对话框：选中几何 → 命名 → 保留原对象 / 替换为实例。
 *
 * 替换语义：同一脚本事务里创建定义 + 实例并删除原对象（一条 undo），
 * 实例插入点取 [0,0,0]、局部坐标与模型坐标重合，因此替换前后画面不跳。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   objectCount: number,
 *   selectionText?: string,
 *   suggestedName?: string,
 *   perform: (values:{name:string, replace:boolean}) => Promise<object>,
 *   onSuccess?: (result:object) => void,
 * }} options
 */
export function openBlockCreateDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-create-block-dialog-has-no-submit-action')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const objectCount = Number.isFinite(options.objectCount) ? options.objectCount : 0
  if (objectCount <= 0) {
    const message = t('cad3d.dialog.select-the-geometry-objects-to-make-into-a')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const suggestedName =
    typeof options.suggestedName === 'string' && options.suggestedName.trim() !== ''
      ? options.suggestedName.trim()
      : t('cad3d.dialog.block1')
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_CREATE_DIALOG_ID,
    title: t('cad3d.dialog.create-block'),
    description: t('cad3d.dialog.copy-the-p0-selected-objects-into-a-block', { p0: objectCount }),
    dialogKind: 'block-create',
    actionText: t('cad3d.dialog.create-block'),
    hintText: t('cad3d.dialog.p0-name-length-1-64-replacing-deletes-the', { p0: options.selectionText ?? t('cad3d.dialog.current-selection-p0-objects', { p0: objectCount }) }),
    fields: [
      { key: 'name', label: t('cad3d.panel.block-name'), param: 'name', value: suggestedName, inputMode: 'text' },
      {
        key: 'mode',
        label: t('cad3d.dialog.original-objects'),
        param: 'mode',
        control: 'select',
        value: 'keep',
        options: [
          { value: 'keep', label: t('cad3d.dialog.keep-original-objects') },
          { value: 'replace', label: t('cad3d.dialog.replace-with-block-instance-delete-originals') },
        ],
      },
    ],
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.block-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
        hint: t('cad3d.dialog.n-1-64-characters'),
      },
      { key: 'mode', label: t('cad3d.dialog.original-objects'), parse: parseBlockSelect },
    ],
    validate: (values) => {
      if (!isValidBlockName(values.name)) {
        return { message: t('cad3d.dialog.block-name-must-be-1-64-characters-non-empty'), index: 0 }
      }
      if (values.mode !== 'keep' && values.mode !== 'replace') {
        return { message: t('cad3d.dialog.choose-whether-to-keep-the-original-objects-or'), index: 1 }
      }
      return null
    },
    perform: (values) =>
      options.perform({
        name: values.name.trim(),
        replace: values.mode === 'replace',
      }),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.name ?? ''
      api.notify?.(
        result?.replaced === true
          ? t('cad3d.dialog.created-block-p0-and-replaced-with-instance-p1', { p0: name, p1: result?.instanceId ?? '' })
          : t('cad3d.dialog.created-block-p0-p1-original-objects-kept', { p0: name, p1: result?.definitionId === undefined ? '' : `（${result.definitionId}）` }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.create-block'),
    submitText: t('cad3d.ribbon.group.curve-create'),
    busyText: t('cad3d.dialog.creating'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「插入块」对话框：选定义、插入点、旋转角（度）、等比缩放。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   definitions: Array<{id:string,name:string,label?:string}>,
 *   initialDefinitionId?: string,
 *   insert?: number[],
 *   perform: (values:{definitionId:string,insert:number[],rotation:number,scale:number[]}) => Promise<object>,
 *   onSuccess?: (result:object) => void,
 * }} options
 */
export function openBlockInsertDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-insert-block-dialog-has-no-submit-action')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const definitions = Array.isArray(options.definitions) ? options.definitions : []
  if (definitions.length === 0) {
    const message = t('cad3d.dialog.the-document-has-no-block-definitions-yet')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const wanted = typeof options.initialDefinitionId === 'string' ? options.initialDefinitionId : ''
  const initial = definitions.find((definition) => definition.id === wanted) ?? definitions[0]
  const insert = Array.isArray(options.insert) ? options.insert : [0, 0, 0]
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_INSERT_DIALOG_ID,
    title: t('cad3d.dialog.insert-block'),
    description: t('cad3d.dialog.choose-a-block-definition-and-provide-the'),
    dialogKind: 'block-insert',
    actionText: t('cad3d.dialog.insert-block'),
    hintText: t('cad3d.dialog.insertion-point-in-m-rotation-in-degrees-stored'),
    fields: [
      {
        key: 'definitionId',
        label: t('cad3d.dialog.block-definition'),
        param: 'definitionId',
        control: 'select',
        value: initial?.id,
        options: definitions.map((definition) => ({
          value: definition.id,
          label: definition.label ?? `${definition.name}（${definition.id}）`,
        })),
      },
      { key: 'x', label: t('cad3d.dialog.insertion-point-x'), param: 'insertX', value: formatPlainNumber(insert[0]) },
      { key: 'y', label: t('cad3d.dialog.insertion-point-y'), param: 'insertY', value: formatPlainNumber(insert[1]) },
      { key: 'z', label: t('cad3d.dialog.insertion-point-z'), param: 'insertZ', value: formatPlainNumber(insert[2]) },
      { key: 'rotation', label: t('cad3d.dialog.rotation'), param: 'rotation', value: '0' },
      { key: 'scale', label: t('cad3d.panel.scale'), param: 'scale', value: '1' },
    ],
    submitText: t('cad3d.dialog.insert'),
    busyText: t('cad3d.dialog.inserting'),
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'definitionId', label: t('cad3d.dialog.block-definition'), parse: parseBlockSelect },
      { key: 'x', label: t('cad3d.dialog.insertion-point-x'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'y', label: t('cad3d.dialog.insertion-point-y'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'z', label: t('cad3d.dialog.insertion-point-z'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'rotation', label: t('cad3d.panel.rotation-angle'), parse: parseCoordinate, hint: t('cad3d.dialog.degrees') },
      { key: 'scale', label: t('cad3d.panel.scale'), parse: parsePositiveLength, hint: '> 0' },
    ],
    validate: (values) => {
      if (!definitions.some((definition) => definition.id === values.definitionId)) {
        return { message: t('cad3d.dialog.select-an-existing-block-definition'), index: 0 }
      }
      if (!(values.scale > 0)) {
        return { message: t('cad3d.dialog.scale-must-be-a-finite-number-greater-than-0'), index: 5 }
      }
      return null
    },
    perform: (values) =>
      options.perform({
        definitionId: values.definitionId,
        insert: [values.x, values.y, values.z],
        rotation: degreesToRadians(values.rotation),
        scale: [values.scale, values.scale, values.scale],
      }),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.inserted-block-instance-p0', { p0: result?.id ?? '' }), 'info')
    },
    actionText: t('cad3d.dialog.insert-block'),
    submitText: t('cad3d.dialog.insert'),
    busyText: t('cad3d.dialog.inserting'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「块实例变换」对话框：编辑插入点 / 旋转角 / 局部三轴缩放。
 *
 * 内部几何只读：这里只写实例的 `insert/rotation/scale`，一条 update = 一条 undo。
 *
 * @param {object} api
 * @param {{
 *   session: object,
 *   instance: object,
 *   definitionName?: string,
 *   perform: (values:{insert:number[],rotation:number,scale:number[]}) => Promise<object>,
 *   onSuccess?: (result:object)=>void,
 * }} options
 */
export function openBlockEditDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-block-instance-transform-dialog-has-no')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const instance = options.instance
  if (instance === null || typeof instance !== 'object') {
    const message = t('cad3d.dialog.select-a-block-instance-first')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const insert = Array.isArray(instance.insert) ? instance.insert : [0, 0, 0]
  const scale = Array.isArray(instance.scale) ? instance.scale : [1, 1, 1]
  const rotation = Number.isFinite(instance.rotation) ? instance.rotation : 0
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_EDIT_DIALOG_ID,
    title: t('cad3d.dialog.block-instance-transform'),
    description: t('cad3d.dialog.edit-the-insertion-point-rotation-scale-of-p0-p1', { p0: instance.id, p1: options.definitionName === undefined ? '' : `（${options.definitionName}）` }),
    dialogKind: 'block-edit',
    actionText: t('cad3d.dialog.transform-block-instance'),
    hintText: t('cad3d.dialog.changes-only-the-instance-transform-the'),
    fields: [
      { key: 'x', label: t('cad3d.dialog.insertion-point-x'), param: 'insertX', value: formatPlainNumber(insert[0]) },
      { key: 'y', label: t('cad3d.dialog.insertion-point-y'), param: 'insertY', value: formatPlainNumber(insert[1]) },
      { key: 'z', label: t('cad3d.dialog.insertion-point-z'), param: 'insertZ', value: formatPlainNumber(insert[2]) },
      {
        key: 'rotation',
        label: t('cad3d.dialog.rotation'),
        param: 'rotation',
        value: radiansToDegreesText(rotation),
      },
      { key: 'scaleX', label: t('cad3d.dialog.scale-x'), param: 'scaleX', value: formatPlainNumber(scale[0]) },
      { key: 'scaleY', label: t('cad3d.dialog.scale-y'), param: 'scaleY', value: formatPlainNumber(scale[1]) },
      { key: 'scaleZ', label: t('cad3d.dialog.scale-z'), param: 'scaleZ', value: formatPlainNumber(scale[2]) },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
    session: options.session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'x', label: t('cad3d.dialog.insertion-point-x'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'y', label: t('cad3d.dialog.insertion-point-y'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'z', label: t('cad3d.dialog.insertion-point-z'), parse: parseCoordinate, hint: t('cad3d.dialog.m') },
      { key: 'rotation', label: t('cad3d.panel.rotation-angle'), parse: parseCoordinate, hint: t('cad3d.dialog.degrees') },
      { key: 'scaleX', label: t('cad3d.dialog.scale-x'), parse: parsePositiveLength, hint: '> 0' },
      { key: 'scaleY', label: t('cad3d.dialog.scale-y'), parse: parsePositiveLength, hint: '> 0' },
      { key: 'scaleZ', label: t('cad3d.dialog.scale-z'), parse: parsePositiveLength, hint: '> 0' },
    ],
    validate: (values) => {
      if (!(values.scaleX > 0 && values.scaleY > 0 && values.scaleZ > 0)) {
        return { message: t('cad3d.dialog.all-three-scale-components-must-be-greater-than'), index: 4 }
      }
      return null
    },
    perform: (values) =>
      options.perform({
        insert: [values.x, values.y, values.z],
        rotation: degreesToRadians(values.rotation),
        scale: [values.scaleX, values.scaleY, values.scaleZ],
      }),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.updated-the-transform-of-block-instance-p0', { p0: instance.id }), 'info')
    },
    actionText: t('cad3d.dialog.transform-block-instance'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「编辑块定义」对话框：选定义 → 进入块编辑模式（P251/B3）。
 *
 * 定义行内「✎」直接带 id 进入；功能区命令没有选中定义时用这个选择框。
 * 含嵌套实例的定义在服务端会被 422 拒绝，错误原文内联显示，不做前端猜测。
 */
export function openBlockDefinitionEditDialog(api, options = {}) {
  if (typeof options.perform !== 'function') {
    const message = t('cad3d.dialog.the-edit-block-definition-dialog-has-no-submit')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const definitions = Array.isArray(options.definitions) ? options.definitions : []
  if (definitions.length === 0) {
    const message = t('cad3d.dialog.the-document-has-no-block-definitions-yet')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const wanted = typeof options.initialDefinitionId === 'string' ? options.initialDefinitionId : ''
  const initial = definitions.find((definition) => definition.id === wanted) ?? definitions[0]
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_OPEN_DIALOG_ID,
    title: t('cad3d.dialog.edit-block-definition'),
    description: t('cad3d.dialog.after-opening-a-definition-its-internal'),
    dialogKind: 'block-open',
    actionText: t('cad3d.dialog.edit-block-definition'),
    hintText:
      t('cad3d.dialog.nested-definitions-are-read-only-definitions'),
    fields: [
      {
        key: 'definitionId',
        label: t('cad3d.dialog.block-definition'),
        param: 'definitionId',
        control: 'select',
        value: initial?.id,
        options: definitions.map((definition) => ({
          value: definition.id,
          label: definition.label ?? `${definition.name}（${definition.id}）`,
        })),
      },
    ],
    submitText: t('cad3d.dialog.open-for-editing'),
    busyText: t('cad3d.dialog.opening'),
    session: options.session,
    requireMethod: 'openBlockDefinition',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [{ key: 'definitionId', label: t('cad3d.dialog.block-definition'), parse: parseBlockSelect }],
    validate: (values) => {
      if (!definitions.some((definition) => definition.id === values.definitionId)) {
        return { message: t('cad3d.dialog.select-an-existing-block-definition'), index: 0 }
      }
      return null
    },
    perform: (values) => options.perform(values.definitionId),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.blockEdit?.name ?? ''
      api.notify?.(
        t('cad3d.dialog.entered-block-editing-p0-after-saving-all', { p0: name === '' ? '' : `「${name}」` }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.edit-block-definition'),
    submitText: t('cad3d.dialog.open-for-editing'),
    busyText: t('cad3d.dialog.opening'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「重命名块定义」对话框：走既有 `update`（一条 undo），重名由服务端 422 拒绝。
 */
export function openBlockRenameDialog(api, options = {}) {
  const session = options.session
  const definition = options.definition
  if (definition === null || typeof definition !== 'object') {
    const message = t('cad3d.dialog.select-a-block-definition-first')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_RENAME_DIALOG_ID,
    title: t('cad3d.dialog.rename-block-definition'),
    description: t('cad3d.dialog.block-definition-p0-change-its-display-name', { p0: definition.id }),
    dialogKind: 'block-rename',
    actionText: t('cad3d.dialog.rename-block-definition'),
    hintText: t('cad3d.dialog.current-name-p0-name-length-1-64-case-2', { p0: definition.name }),
    fields: [
      { key: 'name', label: t('cad3d.panel.block-name'), param: 'name', value: definition.name, inputMode: 'text' },
    ],
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
    session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.panel.block-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
        hint: t('cad3d.dialog.n-1-64-characters'),
      },
    ],
    validate: (values) => {
      if (!isValidBlockName(values.name)) {
        return { message: t('cad3d.dialog.block-name-must-be-1-64-characters-non-empty'), index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === definition.name
        ? { ok: true, unchanged: true }
        : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.(t('cad3d.dialog.block-name-unchanged-nothing-was-sent'), 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.renamed-block-definition-p0', { p0: definition.id }), 'info')
    },
    actionText: t('cad3d.dialog.rename-block-definition'),
    submitText: t('cad3d.dialog.save'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}

/**
 * 打开「删除块定义」确认框。
 *
 * 删除保护仍是服务端闸门：定义被实例/外层定义引用时返回 409 `geo-in-use`
 * （带 referrers），对话框留开并显示原文，不提供“强制删除”这个绕过口。
 */
export function openBlockDeleteDialog(api, options = {}) {
  const definition = options.definition
  if (definition === null || typeof definition !== 'object') {
    const message = t('cad3d.dialog.select-a-block-definition-first')
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const instanceCount = Number.isFinite(options.instanceCount) ? options.instanceCount : 0
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_DELETE_DIALOG_ID,
    title: t('cad3d.dialog.delete-block-definition'),
    description: t('cad3d.dialog.delete-block-definition-p0-p1', { p0: definition.name, p1: definition.id }),
    dialogKind: 'block-delete',
    actionText: t('cad3d.dialog.delete-block-definition'),
    hintText:
      instanceCount > 0
        ? t('cad3d.dialog.the-definition-is-referenced-by-p0-instances', { p0: instanceCount })
        : t('cad3d.dialog.the-definition-is-not-referenced-by-any'),
    fields: [],
    submitText: t('cad3d.dialog.delete'),
    busyText: t('cad3d.dialog.deleting'),
    session: options.session,
    requireMethod: 'remove',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [],
    perform: () => options.perform(),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      api.notify?.(t('cad3d.dialog.deleted-block-definition-p0-one-undo', { p0: definition.id }), 'info')
    },
    actionText: t('cad3d.dialog.delete-block-definition'),
    submitText: t('cad3d.dialog.delete'),
    busyText: t('cad3d.dialog.deleting'),
  })
  return { ok: true, opened: true }
}

/* ─────────────── S5/P258：曲面分析 / 原生控制网极点对话框 ─────────────── */

/**
 * 「拔模角…」：拉拔方向 + 容差。
 *
 * 方向用 select（值仍是契约 token `z/-z/x/-x/y/-y`），容差是 0..90° 的数字；
 * 分析本身只读，提交只跑一次请求，不写文档。
 */
export function openSurfaceDraftDialog(api, options = {}) {
  const tokens = Array.isArray(options.tokens) && options.tokens.length > 0
    ? options.tokens
    : ['z', '-z', 'x', '-x', 'y', '-y']
  const labels = options.labels ?? {}
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_ANALYZE_DRAFT_DIALOG_ID,
    title: t('cad3d.dialog.surface-draft-angle'),
    description: options.description ?? t('cad3d.dialog.compute-per-face-draft-angles-along-the-pull'),
    dialogKind: 'surface-analysis-draft',
    actionText: t('cad3d.dialog.surface-draft-angle'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.draft-angle-angle-between-face-normal-and-pull'),
    fields: [
      {
        key: 'direction',
        label: t('cad3d.dialog.pull-direction'),
        param: 'direction',
        control: 'select',
        value: options.direction ?? 'z',
        options: tokens.map((token) => ({
          value: token,
          label: labels[token] ?? token.toUpperCase(),
        })),
      },
      {
        key: 'tolerance',
        label: t('cad3d.dialog.vertical-horizontal-tolerance'),
        param: 'toleranceDeg',
        value: options.toleranceDeg ?? '0.5',
      },
    ],
    submitText: t('cad3d.ribbon.group.surface-analysis'),
    busyText: t('cad3d.dialog.analyzing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'direction',
        label: t('cad3d.dialog.pull-direction'),
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
      {
        key: 'tolerance',
        label: t('cad3d.dialog.vertical-horizontal-tolerance'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.degrees-from-0-to-90'),
      },
    ],
    validate: (values) => {
      const tolerance = values.tolerance
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 90) {
        return { message: t('cad3d.dialog.tolerance-must-be-a-finite-number-from-0-to-90'), index: 1 }
      }
      return null
    },
    perform: (values) =>
      options.perform({ direction: values.direction, toleranceDeg: values.tolerance }),
    actionText: t('cad3d.dialog.surface-draft-angle'),
    submitText: t('cad3d.ribbon.group.surface-analysis'),
    busyText: t('cad3d.dialog.analyzing'),
  })
  return { ok: true, opened: true }
}

/**
 * 「曲面断面…」：沿当前工作平面法向偏移 + 翻转。
 *
 * 断面平面始终来自当前工作平面（与「剖切」同一口径）；这里只收 offset 与
 * 是否翻转，草稿值来自上次使用。
 */
export function openSurfaceSectionDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_ANALYZE_SECTION_DIALOG_ID,
    title: t('cad3d.dialog.surface-section'),
    description: options.description ?? t('cad3d.dialog.cut-once-with-the-current-cplane-to-get-the'),
    dialogKind: 'surface-analysis-section',
    actionText: t('cad3d.dialog.surface-section'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.section-plane-current-cplane-translated-along') +
      t('cad3d.dialog.results-give-segment-count-total-length-closed'),
    fields: [
      {
        key: 'offset',
        label: t('cad3d.dialog.offset-m'),
        param: 'offset',
        value: String(options.offset ?? 0),
      },
      {
        key: 'flipped',
        label: t('cad3d.dialog.flip-kept-side'),
        param: 'flipped',
        control: 'select',
        value: options.flipped === true ? 'on' : 'off',
        options: [
          { value: 'off', label: t('cad3d.dialog.no-normal-side') },
          { value: 'on', label: t('cad3d.dialog.yes-reversed') },
        ],
      },
    ],
    submitText: t('cad3d.dialog.cut-once'),
    busyText: t('cad3d.dialog.analyzing'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'offset',
        label: t('cad3d.dialog.offset-m'),
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: t('cad3d.dialog.decimal-in-meters-50'),
      },
      {
        key: 'flipped',
        label: t('cad3d.dialog.flip-kept-side'),
        parse: (text) => text === 'on',
      },
    ],
    validate: (values) => {
      const offset = values.offset
      if (typeof offset !== 'number' || !Number.isFinite(offset)) {
        return { message: t('cad3d.dialog.offset-must-be-a-finite-number-meters-2'), index: 0 }
      }
      if (Math.abs(offset) > 50) {
        return { message: t('cad3d.dialog.offset-must-be-within-50-m'), index: 0 }
      }
      return null
    },
    perform: (values) => options.perform({ offset: values.offset, flipped: values.flipped === true }),
    actionText: t('cad3d.dialog.surface-section'),
    submitText: t('cad3d.dialog.cut-once'),
    busyText: t('cad3d.dialog.analyzing'),
  })
  return { ok: true, opened: true }
}

/**
 * 「移动极点…」（SetPole）：输入极点 (u,v) 与目标坐标。
 *
 * 一个极点一次请求：原生 sidecar 的 `setSurfacePole` 是单极点语义，批量编辑
 * 无法在该协议上做到"全成或全不改"，所以窗口只收一个极点。u/v 必须落在当前
 * 控制网范围内；越界由内联错误在**发请求前**拦下（服务端仍会再判一次）。
 */
export function openControlPoleDialog(api, options = {}) {
  const poles = Array.isArray(options.poles) ? options.poles : []
  const rows = Array.isArray(options.rows) ? options.rows : []
  const columns = Array.isArray(options.columns) ? options.columns : []
  const initial = options.initial ?? { u: 0, v: 0, point: [0, 0, 0] }
  const maxU = rows.length > 0 ? rows.length - 1 : 0
  const maxV = columns.length > 0 ? columns.length - 1 : 0
  const point = Array.isArray(initial.point) ? initial.point : [0, 0, 0]
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_CONTROL_POLE_DIALOG_ID,
    title: t('cad3d.dialog.move-pole'),
    description:
      options.description ??
      t('cad3d.dialog.native-control-net-p0-change-one-pole-and', { p0: String(options.surfaceId ?? '') }),
    dialogKind: 'surface-control-pole',
    actionText: t('cad3d.dialog.move-pole'),
    hintText:
      options.hintText ??
      t('cad3d.dialog.pole-u-v-uses-0-based-indices-current-ranges', { p0: maxU, p1: maxV }) +
      t('cad3d.dialog.after-changing-the-pole-the-native-sidecar'),
    fields: [
      { key: 'u', label: t('cad3d.dialog.pole-row-u'), param: 'u', value: String(initial.u ?? 0) },
      { key: 'v', label: t('cad3d.dialog.pole-column-v'), param: 'v', value: String(initial.v ?? 0) },
      { key: 'x', label: 'X（m）', param: 'x', value: String(point[0] ?? 0) },
      { key: 'y', label: 'Y（m）', param: 'y', value: String(point[1] ?? 0) },
      { key: 'z', label: 'Z（m）', param: 'z', value: String(point[2] ?? 0) },
    ],
    submitText: t('cad3d.dialog.move'),
    busyText: t('cad3d.dialog.submitting'),
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  const parseNumber = (text) => {
    if (typeof text !== 'string' || text.trim() === '') return undefined
    const value = Number(text.trim())
    return Number.isFinite(value) ? value : undefined
  }
  wireForm(api, shell, {
    fields: [
      { key: 'u', label: t('cad3d.dialog.pole-row-u'), parse: parseNumber, hint: t('cad3d.dialog.n-0-based-integer') },
      { key: 'v', label: t('cad3d.dialog.pole-column-v'), parse: parseNumber, hint: t('cad3d.dialog.n-0-based-integer') },
      { key: 'x', label: 'X（m）', parse: parseNumber },
      { key: 'y', label: 'Y（m）', parse: parseNumber },
      { key: 'z', label: 'Z（m）', parse: parseNumber },
    ],
    validate: (values) => {
      for (const [index, field, max] of [
        [0, 'u', maxU],
        [1, 'v', maxV],
      ]) {
        const value = values[field]
        if (!Number.isInteger(value) || value < 0 || value > max) {
          return { message: t('cad3d.dialog.p0-must-be-an-integer-from-0-to-p1', { p0: field, p1: max }), index }
        }
      }
      return null
    },
    perform: (values) =>
      options.perform({
        u: values.u,
        v: values.v,
        point: [values.x, values.y, values.z],
      }),
    actionText: t('cad3d.dialog.move-pole'),
    submitText: t('cad3d.dialog.move'),
    busyText: t('cad3d.dialog.submitting'),
  })
  return { ok: true, opened: true }
}

/**
 * 「另存为」对话框（P302）：把当前几何文档写到服务端数据目录下的用户文件。
 *
 * 与「保存」的区别是**文件名由用户给**，响应里的绝对路径会原样显示；因此
 * 成功提示能让人去磁盘上核对，失败也显示服务端原文（非法文件名/磁盘满），
 * 不把“请求发出去了”说成“已保存”。
 */
export function openSaveAsDialog(api, options = {}) {
  const shell = openDialogShell(api, {
    id: 'cad3d.geo.save-as',
    title: t('cad3d.dialog.save-as'),
    description:
      t('cad3d.dialog.save-the-current-geometry-document-as-a-json'),
    dialogKind: 'geo-save-as',
    actionText: t('cad3d.dialog.save-as'),
    hintText:
      t('cad3d.dialog.file-names-are-1-80-characters-and-cannot') +
      t('cad3d.dialog.the-file-is-written-to-the-server-data'),
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.file-name'),
        param: 'name',
        value: typeof options.suggestName === 'string' ? options.suggestName : 'arch-geo',
        inputMode: 'text',
        placeholder: t('cad3d.dialog.e-g-plana'),
      },
    ],
    submitText: t('cad3d.dialog.save-as'),
    busyText: t('cad3d.dialog.saving'),
    session: options.session,
    requireMethod: 'saveAs',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: t('cad3d.dialog.file-name'),
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (values.name === '') return { message: t('cad3d.dialog.file-name-cannot-be-empty'), index: 0 }
      if (values.name.length > 80) {
        return { message: t('cad3d.dialog.file-name-can-be-at-most-80-characters'), index: 0 }
      }
      if (values.name === '.' || values.name === '..' || /[\u0000-\u001f\u007f/\\]/.test(values.name)) {
        return { message: t('cad3d.dialog.file-name-cannot-contain-path-separators-or'), index: 0 }
      }
      return null
    },
    perform: (values) => options.session.saveAs(values.name),
    onSuccess: (result) => {
      const path = typeof result?.path === 'string' && result.path !== '' ? result.path : ''
      api.notify?.(
        path === '' ? t('cad3d.dialog.geometry-document-saved') : t('cad3d.dialog.geometry-document-saved-as-p0', { p0: path }),
        'info',
      )
    },
    actionText: t('cad3d.dialog.save-as'),
    submitText: t('cad3d.dialog.save-as'),
    busyText: t('cad3d.dialog.saving'),
  })
  return { ok: true, opened: true }
}
