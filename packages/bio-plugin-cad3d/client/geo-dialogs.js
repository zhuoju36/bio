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
 * 说明行 11.5px / 1.5。窗口壳（标题、说明、错误、状态、底部按钮）由
 * bio-ui 的 DIALOG_STYLES 渲染，这里用 openDialogShell 挂上的
 * .bio-geo-dialog 作用域覆盖，**只改 CAD 自己的窗口**，不影响其它插件。
 */
.bio-dialog.bio-geo-dialog .bio-dialog-title,
.bio-dialog.bio-geo-dialog .bio-dialog-description,
.bio-dialog.bio-geo-dialog .bio-dialog-error,
.bio-dialog.bio-geo-dialog .bio-dialog-status {
  font-size: var(--bio-font-ui);
}
.bio-dialog.bio-geo-dialog .bio-dialog-description,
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
    const message = `当前宿主没有对话框能力（openDialog），无法${config.actionText}。`
    api?.notify?.(message, 'error')
    return { failure: { ok: false, message } }
  }
  // B-rep 参数对话框不直接持有会话（提交动作由 `index.js` 注入），只做
  // 参数收集；没有 requireMethod 时跳过会话检查，不伪造一个假会话。
  if (
    config.requireMethod !== undefined &&
    !isSessionReady(config.session, config.requireMethod)
  ) {
    const message = `几何会话尚未就绪，无法${config.actionText}。`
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
    const message = `无法打开${config.actionText}对话框：${error instanceof Error ? error.message : String(error)}`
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
  cancelButton.textContent = '取消'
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
          : `${config.actionText}失败。`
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
    title: '创建点',
    description: '按 X / Y / Z 坐标创建点对象，单位米（m）。',
    dialogKind: 'point',
    actionText: '创建点',
    hintText: '允许小数；坐标会原样提交给服务端，非法输入不会产生对象。',
    fields: AXES.map((axis) => ({
      key: axis.key,
      label: axis.label,
      axis: axis.key,
      value: '0',
    })),
    submitText: '创建',
    busyText: '创建中…',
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
      api.notify?.(`已创建点${created}。`, 'info')
    },
    actionText: '创建点',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = '创建圆需要先拾取一个点作为圆心。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_CIRCLE_DIALOG_ID,
    title: '创建圆',
    description: `圆心 ${centerId}，半径单位米（m）。`,
    dialogKind: 'circle',
    actionText: '创建圆',
    hintText: `圆心：${centerId}；单位 m。M2a 的圆固定在 XY 平面（法向 [0,0,1]）。`,
    fields: [{ key: 'radius', label: '半径（m）', param: 'radius', value: '1' }],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [{ key: 'radius', label: '半径（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' }],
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
      api.notify?.(`已创建圆${created}。`, 'info')
    },
    actionText: '创建圆',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = '创建椭圆需要先拾取一个点作为中心。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_ELLIPSE_DIALOG_ID,
    title: '创建椭圆',
    description: `中心 ${centerId}，长短半轴单位米（m），旋转角单位度（°）。`,
    dialogKind: 'ellipse',
    actionText: '创建椭圆',
    hintText: `中心：${centerId}；单位 m。旋转角以度输入，M2a 的椭圆固定在 XY 平面（法向 [0,0,1]）。`,
    fields: [
      { key: 'major', label: '长半轴（m）', param: 'major', value: '2' },
      { key: 'minor', label: '短半轴（m）', param: 'minor', value: '1' },
      { key: 'rotation', label: '旋转角（°）', param: 'rotation', value: '0' },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'major', label: '长半轴（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
      { key: 'minor', label: '短半轴（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
      { key: 'rotation', label: '旋转角（°）' },
    ],
    // 服务端契约要求 majorRadius ≥ minorRadius，写反了在客户端先拦下，
    // 避免一次注定 400 的请求；文案直接说怎么改。
    validate: (values) =>
      values.major < values.minor
        ? { message: '长半轴必须大于等于短半轴（长短轴写反了）。', index: 0 }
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
      api.notify?.(`已创建椭圆${created}。`, 'info')
    },
    actionText: '创建椭圆',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = '编辑曲线参数需要对象 id。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const state = session?.getState?.()
  const object = findObject(state?.document, objectId)
  const shape = curveShapeOf(object)
  if (shape === undefined || shape.kind === 'nurbs-curve' || shape.kind === 'polycurve') {
    const message =
      shape === undefined
        ? `对象 ${objectId} 不是可编辑的曲线。`
        : `对象 ${objectId} 是 ${shape.kind}，请用控制点模式/split/join 编辑。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const fields = []
  let title = '曲线参数'
  let hintText = '坐标单位 m，角度单位度；提交一条 undo。'
  if (shape.kind === 'line') {
    title = '直线参数'
    fields.push(...vecFields('s', '起点', shape.start), ...vecFields('e', '终点', shape.end))
  } else if (shape.kind === 'arc') {
    title = '圆弧参数'
    fields.push(...vecFields('c', '圆心', shape.center))
    fields.push(
      { key: 'radius', label: '半径（m）', param: 'radius', value: String(shape.radius) },
      {
        key: 'start',
        label: '起始角（°）',
        param: 'start',
        value: String(Number(((shape.startAngle / DEG) % 360).toFixed(6))),
      },
      {
        key: 'end',
        label: '终止角（°）',
        param: 'end',
        value: String(Number(((shape.endAngle / DEG) % 360).toFixed(6))),
      },
    )
    hintText = '半径必须 > 0；绕法向逆时针，终止角需大于起始角（整圆 0 → 360）。'
  } else if (shape.kind === 'ellipse') {
    title = '椭圆参数'
    fields.push(...vecFields('c', '中心', shape.center))
    fields.push(
      {
        key: 'major',
        label: '长半轴（m）',
        param: 'major',
        value: String(shape.majorRadius),
      },
      {
        key: 'minor',
        label: '短半轴（m）',
        param: 'minor',
        value: String(shape.minorRadius),
      },
      {
        key: 'start',
        label: '起始角（°）',
        param: 'start',
        value: String(Number(((shape.startAngle / DEG) % 360).toFixed(6))),
      },
      {
        key: 'end',
        label: '终止角（°）',
        param: 'end',
        value: String(Number(((shape.endAngle / DEG) % 360).toFixed(6))),
      },
    )
    hintText = '长半轴 ≥ 短半轴 > 0；角度从 xAxis（长轴）量起。'
  } else {
    title = '多段线参数'
    fields.push({
      key: 'vertices',
      label: '顶点（x,y,z; x,y,z; …）',
      param: 'vertices',
      control: 'textarea',
      rows: 6,
      value: formatVerticesText(shape.vertices),
    })
    fields.push({
      key: 'closed',
      label: '闭合',
      param: 'closed',
      control: 'checkbox',
      value: shape.closed === true,
    })
    hintText = '每行（或分号）一个顶点，逗号/空格分隔 x y z；至少 2 点（闭合 3 点）。'
    // checkbox 在 wireForm 里走 Boolean 解析，不需要坐标解析。
  }

  const shell = openDialogShell(api, {
    id: GEO_TYPED_CURVE_EDIT_DIALOG_ID,
    title,
    description: `编辑 ${objectId} 的${GEO_KIND_LABELS?.[shape.kind] ?? shape.kind}参数。`,
    dialogKind: 'typed-curve-edit',
    actionText: '编辑曲线参数',
    hintText,
    fields,
    submitText: '应用',
    busyText: '提交中…',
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
        return { ...field, parse: parsePositiveLength, hint: '大于 0 的米制小数' }
      }
      return field
    }),
    validate: (values) => {
      if (shape.kind === 'line') {
        const start = pointFromValues(values, 's')
        const end = pointFromValues(values, 'e')
        const gap = Math.hypot(end[0] - start[0], end[1] - start[1], end[2] - start[2])
        return gap <= 1e-12 ? { message: '直线起点与终点重合。', index: 3 } : null
      }
      if (shape.kind === 'arc' || shape.kind === 'ellipse') {
        if (values.end <= values.start) {
          return { message: '终止角必须大于起始角（整圆请输入 0 → 360）。', index: fields.length - 1 }
        }
        if (shape.kind === 'ellipse' && values.major < values.minor) {
          return { message: '长半轴必须大于等于短半轴。', index: fields.length - 4 }
        }
      }
      if (shape.kind === 'polyline') {
        if (values.vertices === undefined) {
          return { message: '顶点格式应为 x,y,z; x,y,z; …（至少 2 点）。', index: 0 }
        }
        if (values.closed === true && values.vertices.length < 3) {
          return { message: '闭合多段线至少需要 3 个顶点。', index: 0 }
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
      api.notify?.(`已更新曲线${updated} 的参数。`, 'info')
    },
    actionText: '编辑曲线参数',
    submitText: '应用',
    busyText: '提交中…',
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
    const message = '创建 NURBS 曲线至少需要 2 个点对象。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const limit = nurbsDegreeLimit(pointIds.length)
  const defaultDegree = Math.min(NURBS_DEFAULT_DEGREE, limit)
  const shell = openDialogShell(api, {
    id: GEO_NURBS_DIALOG_ID,
    title: '创建 NURBS 曲线',
    description: `极点：${pointIds.join('、')}（${pointIds.length} 个），次数 1..${limit}。`,
    dialogKind: 'nurbs',
    actionText: '创建 NURBS 曲线',
    hintText:
      `极点：${pointIds.join('、')}；次数范围 1..${limit}（默认 ${defaultDegree}）。` +
      'knots/mults 自动按 clamped uniform 生成；本阶段只支持开放曲线。',
    fields: [
      { key: 'degree', label: `次数（1..${limit}）`, param: 'degree', value: String(defaultDegree) },
      { key: 'periodic', label: '周期闭合（暂不支持）', param: 'periodic', control: 'checkbox', value: false },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'degree',
        label: '次数',
        parse: (text) => {
          const value = parseCoordinate(text)
          return value !== undefined && Number.isInteger(value) ? value : undefined
        },
        hint: `1..${limit} 的整数`,
      },
      { key: 'periodic', label: '周期闭合', parse: (value) => value === true },
    ],
    validate: (values) => {
      if (!(values.degree >= 1 && values.degree <= limit)) {
        return { message: `次数必须在 1..${limit}（极点 ${pointIds.length} 个）。`, index: 0 }
      }
      if (values.periodic === true) {
        return {
          message: '本阶段只支持开放 NURBS 曲线；周期闭合需要闭合节点与权重编辑，暂不提供。',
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
          message: `无法为次数 ${values.degree}、极点 ${pointIds.length} 生成 clamped 节点。`,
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
      api.notify?.(`已创建 NURBS 曲线${created}。`, 'info')
    },
    actionText: '创建 NURBS 曲线',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = `权重编辑需要一条 NURBS 曲线（当前 ${objectId === '' ? '未选择' : objectId}）。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  if (pointIndex < 0 || pointIndex >= poleCount) {
    const message = `权重编辑需要指定一个极点（0..${Math.max(poleCount - 1, 0)}）。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const weights = nurbsWeightsOf(object, poleCount)
  const currentWeight = weights?.[pointIndex] ?? 1
  const poleId = object.controlPoints[pointIndex]
  const shell = openDialogShell(api, {
    id: GEO_NURBS_WEIGHT_DIALOG_ID,
    title: '编辑 NURBS 权重',
    description:
      `曲线 ${objectId} 的第 ${pointIndex + 1} 个极点 ${poleId}，当前权重 ` +
      `${formatPlainNumber(currentWeight)}（${weights === undefined ? '非有理' : '有理'}）。`,
    dialogKind: 'nurbs-weight',
    actionText: '编辑权重',
    hintText:
      `曲线 ${objectId} · 极点 ${pointIndex + 1}/${poleCount}（${poleId}）；` +
      `权重必须 > 0。${weights === undefined ? '非有理曲线提交后转为有理（其余权重补 1）。' : ''}`,
    fields: [
      {
        key: 'weight',
        label: '权重（> 0）',
        param: 'weight',
        value: formatPlainNumber(currentWeight),
      },
    ],
    submitText: '应用',
    busyText: '应用中…',
    session: options.session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'weight', label: '权重', parse: parseNurbsWeight, hint: '大于 0 的有限数' },
    ],
    perform: (values) => {
      const state = options.session?.getState?.() ?? {}
      const current = findObjectInDocument(state.document, objectId)
      if (current === null || current.kind !== 'nurbs-curve') {
        return Promise.resolve({ ok: false, message: `NURBS 曲线 ${objectId} 已不存在。` })
      }
      const next = weightsWithEdit(current, pointIndex, values.weight)
      if (next === null) {
        return Promise.resolve({ ok: false, message: '权重或极点序号无效；未写入文档。' })
      }
      return options.session.update(objectId, { weights: next })
    },
    onSuccess: (result) => {
      const saved = findObjectInDocument(result?.document, objectId)
      const savedWeights =
        saved === null ? undefined : nurbsWeightsOf(saved, saved.controlPoints?.length ?? 0)
      api.notify?.(
        `已更新 ${objectId} 第 ${pointIndex + 1} 个极点的权重为 ` +
          `${formatPlainNumber(savedWeights?.[pointIndex] ?? currentWeight)}。`,
        'info',
      )
    },
    actionText: '编辑权重',
    submitText: '应用',
    busyText: '应用中…',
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
    const message = '插入节点需要先选中 1 条 NURBS 曲线。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const degree = Number.isInteger(object.degree) ? object.degree : 0
  const knots = Array.isArray(object.knots) ? object.knots : []
  const start = knots[0]
  const end = knots[knots.length - 1]
  if (degree < 1 || !Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
    const message = `曲线 ${String(object.id)} 的节点数据不完整，无法插入节点。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const poleCount = Array.isArray(object.controlPoints) ? object.controlPoints.length : 0
  const defaultU = start + (end - start) / 2

  const shell = openDialogShell(api, {
    id: GEO_NURBS_KNOT_INSERT_DIALOG_ID,
    title: '插入 NURBS 节点',
    description:
      `曲线 ${String(object.id)}（次数 ${degree}、极点 ${poleCount} 个），` +
      `参数范围 [${formatPlainNumber(start)}, ${formatPlainNumber(end)}]。`,
    dialogKind: 'nurbs-knot-insert',
    actionText: '插入节点',
    hintText:
      `曲线 ${String(object.id)}：u 是 OCCT 曲线参数，不是归一化 0..1；` +
      `必须严格落在 (${formatPlainNumber(start)}, ${formatPlainNumber(end)}) 内，` +
      `times 为 1..${degree} 的整数。插入不改变曲线几何，只增加极点与节点重数；提交后一条 undo。`,
    fields: [
      {
        key: 'u',
        label: `参数 u（${formatPlainNumber(start)}..${formatPlainNumber(end)}，不含端点）`,
        param: 'u',
        value: formatPlainNumber(defaultU),
      },
      {
        key: 'times',
        label: `插入次数 times（1..${degree}）`,
        param: 'times',
        value: '1',
      },
    ],
    submitText: '插入',
    busyText: '插入中…',
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'u',
        label: '参数 u',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: `严格在 (${formatPlainNumber(start)}, ${formatPlainNumber(end)}) 内的曲线参数`,
      },
      {
        key: 'times',
        label: '插入次数',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: `1..${degree} 的整数`,
      },
    ],
    validate: (values) => {
      if (!(values.u > start && values.u < end)) {
        return {
          message:
            `u 必须严格落在曲线参数范围 (${formatPlainNumber(start)}, ` +
            `${formatPlainNumber(end)}) 内；端点不能插入。`,
          index: 0,
        }
      }
      if (!(values.times >= 1 && values.times <= degree)) {
        return { message: `插入次数 times 必须在 1..${degree}。`, index: 1 }
      }
      return null
    },
    perform: (values) => options.perform({ u: values.u, times: values.times }),
    actionText: '插入节点',
    submitText: '插入',
    busyText: '插入中…',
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
    const message = '删除节点需要先选中 1 条 NURBS 曲线。'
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
    const message = `曲线 ${String(object.id)} 的节点数据不完整，无法删除节点。`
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
    title: '删除 NURBS 节点',
    description:
      `曲线 ${String(object.id)}（次数 ${degree}、极点 ${poleCount} 个），` +
      `knots [${knots.map((knot) => formatPlainNumber(knot)).join(',')}]、` +
      `mults [${multiplicities.join(',')}]。`,
    dialogKind: 'nurbs-knot-remove',
    actionText: '删除节点',
    hintText:
      `曲线 ${String(object.id)}：序号是 distinct 节点下标（1 基，与 knots 数组一致），` +
      `首尾节点不能删除；times 不超过该节点的重数与次数。删除必须保持曲线几何，` +
      `不能保形时内核会拒绝（文档零写入）。`,
    fields: [
      {
        key: 'index',
        label: `节点序号（1..${knots.length}）`,
        param: 'index',
        value: String(defaultIndex),
      },
      {
        key: 'times',
        label: `删除次数 times（1..min(次数, 重数)）`,
        param: 'times',
        value: String(defaultMultiplicity),
      },
    ],
    submitText: '删除',
    busyText: '删除中…',
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'index',
        label: '节点序号',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: `1..${knots.length} 的整数（1 基）`,
      },
      {
        key: 'times',
        label: '删除次数',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isInteger(value) ? value : undefined
        },
        hint: '正整数',
      },
    ],
    validate: (values) => {
      if (!(values.index >= 1 && values.index <= knots.length)) {
        return { message: `节点序号必须在 1..${knots.length}。`, index: 0 }
      }
      if (values.index === 1 || values.index === knots.length) {
        return {
          message: `首尾节点（序号 1 与 ${knots.length}）不能删除，请选择内部节点。`,
          index: 0,
        }
      }
      const multiplicity = multiplicities[values.index - 1]
      const limit = Math.min(degree, multiplicity)
      if (!(values.times >= 1 && values.times <= limit)) {
        return {
          message:
            `删除次数 times 必须在 1..${limit}（节点重数 ${multiplicity}、次数 ${degree}）。`,
          index: 1,
        }
      }
      return null
    },
    perform: (values) => options.perform({ index: values.index, times: values.times }),
    actionText: '删除节点',
    submitText: '删除',
    busyText: '删除中…',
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
    const message = `${actionText}需要先选中一条曲线。`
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
  const source = requireCurveSource(api, options, '偏移曲线')
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_OFFSET_DIALOG_ID,
    title: '偏移曲线',
    description: `源曲线 ${sourceId}，偏移距离单位米（m）。`,
    dialogKind: 'curve-offset',
    actionText: '偏移曲线',
    hintText: `源曲线：${sourceId}；正 = 外扩、负 = 内缩，单位 m（不能为 0）。`,
    fields: [{ key: 'distance', label: '距离（m）', param: 'distance', value: '0.5' }],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [{ key: 'distance', label: '距离（m）', hint: '非零米制小数' }],
    validate: (values) =>
      values.distance === 0
        ? { message: '偏移距离不能为 0（零偏移就是源曲线）；请输入非零距离。', index: 0 }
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
          if (spec === undefined) return { ok: false, message: '偏移结果构造失败。' }
          return options.session.create(spec)
        }
        if (offset.approximate === true) {
          api.notify?.(
            `${offset.message}：已回落 offset-curve（内核近似，非保型）。`,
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
      api.notify?.(`已创建偏移曲线${created}。`, 'info')
    },
    actionText: '偏移曲线',
    submitText: '创建',
    busyText: '创建中…',
  })
  return { ok: true, opened: true }
}

/**
 * 打开「修剪曲线」对话框：归一化参数 start/end（0..1，start<end）。
 *
 * 与内核 `trimGeoCurve` 同口径；区间外的值在客户端先报错，不发注定 422 的请求。
 */
export function openCurveTrimDialog(api, options = {}) {
  const source = requireCurveSource(api, options, '修剪曲线')
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_TRIM_DIALOG_ID,
    title: '修剪曲线',
    description: `源曲线 ${sourceId}，区间是归一化参数（0..1）。`,
    dialogKind: 'curve-trim',
    actionText: '修剪曲线',
    hintText: `源曲线：${sourceId}；start/end 是归一化参数，0 与 1 是曲线两端，要求 start < end。`,
    fields: [
      { key: 'start', label: 'start（0..1）', param: 'start', value: '0' },
      { key: 'end', label: 'end（0..1）', param: 'end', value: '0.5' },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'start', label: 'start（0..1）', hint: '0 到 1 的小数' },
      { key: 'end', label: 'end（0..1）', hint: '0 到 1 的小数' },
    ],
    validate: (values) => {
      if (values.start < 0 || values.start > 1) {
        return { message: 'start 必须落在 0..1（0 是曲线起点）。', index: 0 }
      }
      if (values.end < 0 || values.end > 1) {
        return { message: 'end 必须落在 0..1（1 是曲线终点）。', index: 1 }
      }
      if (!(values.end > values.start)) {
        return { message: 'end 必须大于 start（区间是归一化参数）。', index: 1 }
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
      api.notify?.(`已创建修剪曲线${created}。`, 'info')
    },
    actionText: '修剪曲线',
    submitText: '创建',
    busyText: '创建中…',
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
  const source = requireCurveSource(api, options, '分割曲线')
  if (source.failure !== undefined) return source.failure
  const sourceId = source.sourceId

  const shell = openDialogShell(api, {
    id: GEO_CURVE_SPLIT_DIALOG_ID,
    title: '分割曲线',
    description: `源曲线 ${sourceId}，输入内部分割点（逗号分隔）。`,
    dialogKind: 'curve-split',
    actionText: '分割曲线',
    hintText:
      `源曲线：${sourceId}；内部分割点归一化到 0..1（不含端点），升序、重复值自动去重。` +
      '例如 0.25,0.5 会切成 3 段。',
    fields: [
      {
        key: 'parameters',
        label: '分割点（逗号分隔）',
        param: 'parameters',
        value: '0.25,0.5',
        inputMode: 'text',
      },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'createBatch',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'parameters',
        label: '分割点（逗号分隔）',
        hint: '逗号分隔的小数（0 与 1 之间）',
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
      api.notify?.(`已创建 ${count} 段修剪曲线（一条撤销）。`, 'info')
    },
    actionText: '分割曲线',
    submitText: '创建',
    busyText: '创建中…',
  })
  return { ok: true, opened: true }
}

/* ─────────────────────── 网格对话框（P176/M5b） ─────────────────────── */

/** 网格对话框的公共前置检查：对象 id 与网格会话能力。 */
function requireMeshTarget(api, options, actionText) {
  const objectId = typeof options.objectId === 'string' ? options.objectId : ''
  if (objectId === '') {
    const message = `${actionText}需要先选中一个网格对象。`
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
    const message = `网格布尔需要恰好 2 个网格（当前 ${meshes.length} 个）。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const [first, second] = meshes
  const labelOf = (mesh) =>
    typeof mesh.label === 'string' && mesh.label !== '' ? `${mesh.id}（${mesh.label}）` : mesh.id

  const shell = openDialogShell(api, {
    id: GEO_MESH_BOOLEAN_DIALOG_ID,
    title: '网格布尔',
    description: `a = ${labelOf(first)}，b = ${labelOf(second)}；顺序按选择（第一组 = a、第二组 = b）。`,
    dialogKind: 'mesh-boolean',
    actionText: '网格布尔',
    hintText:
      `a：${labelOf(first)}；b：${labelOf(second)}。` +
      '并集 union / 差集 difference（a − b）/ 交集 intersection；输入对象保留，结果创建为新网格。',
    fields: [
      {
        key: 'op',
        label: '布尔运算',
        param: 'op',
        control: 'select',
        value: 'union',
        options: [
          { value: 'union', label: '并集 union' },
          { value: 'difference', label: '差集 difference（a − b）' },
          { value: 'intersection', label: '交集 intersection' },
        ],
      },
    ],
    submitText: '执行',
    busyText: '计算中…',
    session: options.meshSession,
    requireMethod: 'booleanToDocument',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'op',
        label: '布尔运算',
        parse: (text) => parseMeshBooleanOp(text),
        hint: 'union / difference / intersection',
      },
    ],
    validate: (values) =>
      parseMeshBooleanOp(values.op) === undefined
        ? { message: '请选择有效的布尔运算。', index: 0 }
        : null,
    perform: (values) =>
      options.meshSession.booleanToDocument(first.id, second.id, values.op),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      const triangles = Number.isFinite(result.info?.triangleCount)
        ? `（${result.info.triangleCount} 三角）`
        : ''
      api.notify?.(`已创建网格布尔结果${created}${triangles}。`, 'info')
    },
    actionText: '网格布尔',
    submitText: '执行',
    busyText: '计算中…',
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
  const target = requireMeshTarget(api, options, '减面')
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? `当前 ${options.triangleCount} 个三角。`
    : ''

  const shell = openDialogShell(api, {
    id: GEO_MESH_SIMPLIFY_DIALOG_ID,
    title: '减面',
    description: `对象 ${objectId}：把三角数减到目标比例。${triangleText}`,
    dialogKind: 'mesh-simplify',
    actionText: '减面',
    hintText:
      `对象：${objectId}。${triangleText}` +
      '比例 0.05–0.95（0.5 = 三角数减半）；结果直接替换原对象，可用一次撤销恢复。',
    fields: [
      {
        key: 'ratio',
        label: '目标比例（0.05–0.95）',
        param: 'ratio',
        value: '0.5',
      },
    ],
    submitText: '减面',
    busyText: '减面中…',
    session: options.meshSession,
    requireMethod: 'simplifyToDocument',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'ratio',
        label: '目标比例（0.05–0.95）',
        // parse 返回数字或 undefined；范围/空值文案由 validate 统一给，避免
        // 通用解析器先报一句“不是有效数字”把真正的范围原因盖掉。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '0.05–0.95 之间的小数',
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
        ? `${result.triangleCount} 三角`
        : '完成'
      api.notify?.(`已减面：${before}${after}。`, 'info')
    },
    actionText: '减面',
    submitText: '减面',
    busyText: '减面中…',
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
  const target = requireMeshTarget(api, options, '重网格')
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? `当前 ${options.triangleCount} 个三角。`
    : ''
  const averageEdgeLength =
    Number.isFinite(options.averageEdgeLength) && options.averageEdgeLength > 0
      ? options.averageEdgeLength
      : undefined
  const averageText =
    averageEdgeLength === undefined
      ? ''
      : `当前平均边长 ${Number(averageEdgeLength.toFixed(3))} m。`
  const defaultTarget =
    averageEdgeLength === undefined ? '' : String(Number(averageEdgeLength.toFixed(4)))
  const targetLabel = '目标边长（m，0/留空=自动）'

  const shell = openDialogShell(api, {
    id: GEO_MESH_REMESH_DIALOG_ID,
    title: '重网格',
    description: `对象 ${objectId}：按目标边长重新均匀三角化。`,
    dialogKind: 'mesh-remesh',
    actionText: '重网格',
    hintText:
      `对象：${objectId}。${triangleText}${averageText}` +
      '目标边长按米输入；填 0 或留空 = 自动（内核取当前网格平均边长）。' +
      '迭代 1–100；保持边界让边界顶点只沿边界折线滑动；投影回曲面减少形状漂移。' +
      '结果直接替换原对象，可用一次撤销恢复。',
    fields: [
      {
        key: 'targetEdgeLength',
        label: targetLabel,
        param: 'targetEdgeLength',
        value: defaultTarget,
        placeholder: '自动（当前网格平均边长）',
      },
      {
        key: 'iterations',
        label: '迭代次数（1–100）',
        param: 'iterations',
        value: '5',
      },
      {
        key: 'preserveBoundary',
        label: '保持边界',
        param: 'preserveBoundary',
        control: 'checkbox',
        value: true,
      },
      {
        key: 'projectToSurface',
        label: '投影回曲面',
        param: 'projectToSurface',
        control: 'checkbox',
        value: true,
      },
    ],
    submitText: '重网格',
    busyText: '重网格中…',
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
        hint: '正数（m）；0 或留空 = 自动',
      },
      {
        key: 'iterations',
        label: '迭代次数（1–100）',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '1–100 的整数',
      },
      { key: 'preserveBoundary', label: '保持边界' },
      { key: 'projectToSurface', label: '投影回曲面' },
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
    actionText: '重网格',
    submitText: '重网格',
    busyText: '重网格中…',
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
  const target = requireMeshTarget(api, options, '四边重网格')
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId
  const triangleText = Number.isFinite(options.triangleCount)
    ? `当前 ${options.triangleCount} 个三角。`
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
    title: '四边重网格',
    description: `对象 ${objectId}：按目标边长生成 quad-dominant 网格（保留 3–6 边面）。`,
    dialogKind: 'mesh-quadremesh',
    actionText: '四边重网格',
    hintText:
      `对象：${objectId}。${triangleText}` +
      '目标边长是主参数（米，必填）；默认按表面积估算约 1000 个四边形。' +
      '目标面数只是对照提示，不承诺、不参与规划。' +
      '提交先预览质量报告（不写文档），确认后点「应用」写入（一条 undo）。',
    fields: [
      {
        key: 'targetEdgeLength',
        label: '目标边长（m，必填）',
        param: 'targetEdgeLength',
        value: defaultEdge,
        placeholder: '例如 0.05',
      },
      {
        key: 'targetQuadCount',
        label: '目标面数（提示，可留空）',
        param: 'targetQuadCount',
        value: '',
        placeholder: '例如 1000（只用于对照）',
      },
    ],
    submitText: '预览',
    busyText: '四边重网格中…',
    session: options.meshSession,
    requireMethod: 'previewEdit',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'targetEdgeLength',
        label: '目标边长（m，必填）',
        parse: (text) => {
          if (typeof text !== 'string') return undefined
          const trimmed = text.trim()
          if (trimmed === '') return null
          const value = Number(trimmed)
          return Number.isFinite(value) ? value : undefined
        },
        hint: '正数（m）',
      },
      {
        key: 'targetQuadCount',
        label: '目标面数（提示）',
        parse: (text) => {
          if (typeof text !== 'string') return undefined
          const trimmed = text.trim()
          if (trimmed === '') return null
          const value = Number(trimmed)
          return Number.isInteger(value) ? value : undefined
        },
        hint: '≥1 的整数（可留空）',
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
        ? `四边 ${quality.quadCount}/${quality.faceCount}`
        : '四边网格已生成'
      const elapsed = Number.isFinite(quality?.elapsedMs)
        ? `，耗时 ${Math.round(quality.elapsedMs)} ms`
        : ''
      api.notify?.(`四边重网格预览：${quads}${elapsed}；点「应用」写入文档（一条 undo）。`, 'info')
      options.onPreview?.(result, {
        targetEdgeLength: Number.isFinite(quality?.targetEdgeLength)
          ? quality.targetEdgeLength
          : undefined,
      })
    },
    inlineFailure: true,
    actionText: '四边重网格',
    submitText: '预览',
    busyText: '四边重网格中…',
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
  const target = requireMeshTarget(api, options, '导出网格')
  if (target.failure !== undefined) return target.failure
  const objectId = target.objectId

  const shell = openDialogShell(api, {
    id: GEO_MESH_EXPORT_DIALOG_ID,
    title: '导出网格',
    description: `对象 ${objectId}：选择交换格式后下载（文件名由内核返回）。`,
    dialogKind: 'mesh-export',
    actionText: '导出网格',
    hintText: `对象：${objectId}。OBJ / STL / PLY 都是三角网格；STL 不含拓扑。`,
    fields: [
      {
        key: 'format',
        label: '格式',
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
    submitText: '导出',
    busyText: '导出中…',
    session: options.meshSession,
    requireMethod: 'exportObject',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'format',
        label: '格式',
        parse: (text) => parseMeshExportFormat(text),
        hint: 'obj / stl / ply',
      },
    ],
    validate: (values) =>
      parseMeshExportFormat(values.format) === undefined
        ? { message: '请选择有效的网格格式。', index: 0 }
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
            message: `下载网格失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      }
      return result
    },
    onSuccess: (result) => {
      api.notify?.(`已导出网格：${result.filename}`, 'info')
    },
    actionText: '导出网格',
    submitText: '导出',
    busyText: '导出中…',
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
    const message = `未知的 B-rep 对话框类型「${String(kind)}」。`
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
  const actionText = options.title ?? 'B-rep 编辑'
  const submitText = options.submitText ?? '执行'

  const shell = openDialogShell(api, {
    id: dialogId,
    title: actionText,
    description: options.description,
    dialogKind: `brep-${kind}`,
    actionText,
    hintText: options.hintText,
    fields: [field],
    submitText,
    busyText: options.busyText ?? '计算中…',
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
        hint: '米制小数',
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: `${paramLabel}必须是有效数字（米）。`, index: 0 }
      }
      if (options.allowNegative === true) {
        return value === 0
          ? { message: `${paramLabel}不能为 0。`, index: 0 }
          : null
      }
      return value > 0 ? null : { message: `${paramLabel}必须大于 0。`, index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText,
    submitText,
    busyText: options.busyText ?? '计算中…',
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
    const message = `截面需要恰好 2 个实体（当前 ${bodies.length} 个）。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const [first, second] = bodies
  const labelOf = (body) =>
    typeof body?.label === 'string' && body.label !== '' ? `${body.id}（${body.label}）` : body.id

  const shell = openDialogShell(api, {
    id: GEO_BREP_DIALOG_IDS.section,
    title: '截面',
    description: `a = ${labelOf(first)}，b = ${labelOf(second)}。`,
    dialogKind: 'brep-section',
    actionText: '截面',
    hintText:
      `a：${labelOf(first)}；b：${labelOf(second)}。` +
      '求两个实体的交线/网格；结果是纯边时不产生新实体，源实体保留。',
    fields: [],
    submitText: '求截面',
    busyText: '计算中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [],
    perform: () =>
      options.perform({ bodyId: first.id, otherBodyId: second.id }),
    actionText: '截面',
    submitText: '求截面',
    busyText: '计算中…',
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
  const actionText = options.title ?? '曲面编辑'
  const paramLabel = options.paramLabel ?? '数值'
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
    submitText: options.submitText ?? '执行',
    busyText: '预览中…',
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
        hint: '米制小数',
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: `${paramLabel}必须是有效数字（米）。`, index: 0 }
      }
      if (options.allowNegative === true) {
        return value === 0 ? { message: `${paramLabel}不能为 0。`, index: 0 } : null
      }
      return value > 0 ? null : { message: `${paramLabel}必须大于 0。`, index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText,
    submitText: options.submitText ?? '执行',
    busyText: '预览中…',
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
      : '多重曲面'
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_FILLET_EDGE_DIALOG_ID,
    title: '边圆角',
    description: `${objectLabel}：为选中的 ${String(edgeCount)} 条边倒圆角。`,
    dialogKind: 'surface-fillet-edge',
    actionText: '边圆角',
    hintText:
      options.hintText ??
      '半径必须大于 0 且小于相邻面的可用宽度；确定后先由原生 sidecar 计算' +
      '（预览），成功才写回同一个多重曲面（一条 undo）。失败保留原对象。',
    fields: [
      {
        key: 'value',
        label: '圆角半径（m）',
        param: 'radius',
        value: options.defaultValue ?? '0.1',
      },
    ],
    submitText: '预览并应用',
    busyText: '预览中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'value',
        label: '圆角半径（m）',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '米制小数，> 0',
      },
    ],
    validate: (values) => {
      const value = values.value
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return { message: '圆角半径必须是有效数字（米）。', index: 0 }
      }
      return value > 0 ? null : { message: '圆角半径必须大于 0。', index: 0 }
    },
    perform: (values) => options.perform(values.value),
    actionText: '边圆角',
    submitText: '预览并应用',
    busyText: '预览中…',
  })
  return { ok: true, opened: true }
}

/** BlendEdge 的半径规律选项（P305）。 */
export const SURFACE_BLEND_RADIUS_MODES = Object.freeze(['constant', 'two-radii', 'variable'])
export const SURFACE_BLEND_RADIUS_MODE_LABELS = Object.freeze({
  constant: '常量半径',
  'two-radii': '两端不同半径',
  variable: '沿边变半径（控制点）',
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
      : '多重曲面'
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_BLEND_EDGE_DIALOG_ID,
    title: '边混接',
    description: `${objectLabel}：为选中的 ${String(edgeCount)} 条边做混接。`,
    dialogKind: 'surface-blend-edge',
    actionText: '边混接',
    hintText:
      'BlendEdge 使用 OCCT BRepFilletAPI_MakeFillet：连续性 G1/G2 映射为该算法的'
      + '曲面内部连续性（G2 不承诺与支撑面曲率连续）；半径可常量、两端不同或沿边'
      + '变半径。闭合边不能用“两端不同”，请改用常量或变半径。失败保留原对象。',
    fields: [
      {
        label: '连续性',
        param: 'continuity',
        control: 'select',
        value: 'G1',
        options: [
          { value: 'G1', label: 'G1（相切）' },
          { value: 'G2', label: 'G2（曲面内部 C2，不承诺支撑面曲率）' },
        ],
      },
      {
        label: '半径规律',
        param: 'radiusMode',
        control: 'select',
        value: 'constant',
        options: SURFACE_BLEND_RADIUS_MODES.map((mode) => ({
          value: mode,
          label: SURFACE_BLEND_RADIUS_MODE_LABELS[mode] ?? mode,
        })),
      },
      { label: '起点半径（m）', param: 'radius', value: options.defaultValue ?? '0.1' },
      { label: '终点半径（m，两端不同时用）', param: 'endRadius', value: '0.05' },
      {
        label: '变半径控制点（t:半径，逗号分隔）',
        param: 'radiusLaw',
        control: 'textarea',
        value: '0:0.02, 0.5:0.05, 1:0.02',
      },
    ],
    submitText: '预览并应用',
    busyText: '预览中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: '连续性',
        parse: (text) => (text === 'G1' || text === 'G2' ? text : undefined),
      },
      {
        key: 'radiusMode',
        label: '半径规律',
        parse: (text) => (SURFACE_BLEND_RADIUS_MODES.includes(text) ? text : undefined),
      },
      {
        key: 'radius',
        label: '起点半径',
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
        label: '终点半径',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return 0
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
      },
      {
        key: 'radiusLaw',
        label: '变半径控制点',
        parse: (text) => (typeof text === 'string' ? text : undefined),
      },
    ],
    validate: (values) => {
      if (values.continuity !== 'G1' && values.continuity !== 'G2') {
        return { message: '连续性只支持 G1 / G2。', index: 0 }
      }
      if (!SURFACE_BLEND_RADIUS_MODES.includes(values.radiusMode)) {
        return { message: '半径规律只支持常量 / 两端不同 / 沿边变半径。', index: 1 }
      }
      if (values.radiusMode === 'constant') {
        if (typeof values.radius !== 'number' || !(values.radius > 0)) {
          return { message: '常量半径必须大于 0（米）。', index: 2 }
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
          return { message: '两端不同半径需要起点/终点半径都大于 0（米）。', index: 2 }
        }
        return null
      }
      const points = parseBlendRadiusPoints(values.radiusLaw)
      if (points === null) {
        return {
          message: '变半径控制点格式应为“t:半径, t:半径”（至少 2 个，t ∈ [0,1]）。',
          index: 4,
        }
      }
      let previous = -1
      for (const point of points) {
        if (point.t < 0 || point.t > 1 || point.t <= previous || !(point.radius > 0)) {
          return {
            message: '变半径控制点的 t 必须严格递增且在 [0,1]，半径必须大于 0。',
            index: 4,
          }
        }
        previous = point.t
      }
      if (points[0].t !== 0 || points[points.length - 1].t !== 1) {
        return {
          message: '变半径控制点必须覆盖整条边：首点 t=0、末点 t=1。',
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
    actionText: '边混接',
    submitText: '预览并应用',
    busyText: '预览中…',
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
      : '多重曲面'
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_BLEND_SURFACE_DIALOG_ID,
    title: '混接曲面',
    description: `${objectLabel}：在选中的 ${String(edgeCount)} 条开放边界边之间生成过渡面。`,
    dialogKind: 'surface-blend',
    actionText: '混接曲面',
    hintText:
      'Surface Blend 使用 OCCT BRepOffsetAPI_MakeFilling：两条边必须是同一个自由'
      + '边界环上的开放边界边（相邻面恰好 1 张）。G1 由支撑面相切约束计算，实测'
      + '法向角误差超阈值时明确失败（不把“接近”说成“相切”）；G2 本批不支持。'
      + '输出“壳”会与输入形状缝合，闭合时成为实体；输出“面”只保留混接面。',
    fields: [
      {
        label: '连续性',
        param: 'continuity',
        control: 'select',
        value: 'G1',
        options: [
          { value: 'G0', label: 'G0（只贴合边界）' },
          { value: 'G1', label: 'G1（与支撑面相切）' },
        ],
      },
      {
        label: '输出',
        param: 'output',
        control: 'select',
        value: 'shell',
        options: [
          { value: 'shell', label: '壳/实体（与输入缝合）' },
          { value: 'face', label: '只有混接面' },
        ],
      },
    ],
    submitText: '预览并应用',
    busyText: '预览中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: '连续性',
        parse: (text) => (text === 'G0' || text === 'G1' ? text : undefined),
      },
      {
        key: 'output',
        label: '输出',
        parse: (text) => (text === 'face' || text === 'shell' ? text : undefined),
      },
    ],
    validate: (values) => {
      if (values.continuity !== 'G0' && values.continuity !== 'G1') {
        return { message: '连续性只支持 G0 / G1（G2 明确不支持）。', index: 0 }
      }
      if (values.output !== 'face' && values.output !== 'shell') {
        return { message: '输出只支持壳/实体或混接面。', index: 1 }
      }
      return null
    },
    perform: (values) => options.perform(values),
    actionText: '混接曲面',
    submitText: '预览并应用',
    busyText: '预览中…',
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
    title: '边缘曲面',
    description: `按选择顺序用 ${boundaries.length} 条边界建面。`,
    dialogKind: 'surface-edge-srf',
    actionText: '边缘曲面',
    hintText:
      options.hintText ??
      '2 条边界建直纹面，3–4 条边界建边界约束填充面；来源曲线保留，一条 undo。',
    fields: [],
    submitText: '建面',
    busyText: '预览中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [],
    perform: () => options.perform(),
    actionText: '边缘曲面',
    submitText: '建面',
    busyText: '预览中…',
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
      : '源面'
  const targetLabel =
    typeof options.targetLabel === 'string' && options.targetLabel !== ''
      ? options.targetLabel
      : '目标面'
  const defaults = options.defaultValue ?? {}
  const shell = openDialogShell(api, {
    id: GEO_SURFACE_MATCH_DIALOG_ID,
    title: '匹配曲面',
    description: `把 ${sourceLabel} 的边界匹配到 ${targetLabel} 的边界。`,
    dialogKind: 'surface-match',
    actionText: '匹配曲面',
    hintText:
      options.hintText ??
      '只支持非有理 NURBS 控制网面，且两侧沿边次数/极点数目相同（G1/G2 还需跨边界' +
      '方向同规格）：匹配直接复制目标边界整行极点，结果由原生 OCCT 实测缝隙/法向夹角/' +
      '主曲率差，做不到就明确拒绝，不做近似。成功后只改源面极点（一条 undo）。',
    fields: [
      {
        key: 'continuity',
        control: 'select',
        label: '连续级别',
        param: 'continuity',
        value: defaults.continuity ?? 'G1',
        options: [
          { value: 'G0', label: 'G0 位置（只对齐边界）' },
          { value: 'G1', label: 'G1 切向（同规格时可精确）' },
          { value: 'G2', label: 'G2 曲率（两侧跨边界同规格时可精确）' },
        ],
      },
      {
        key: 'sourceSide',
        control: 'select',
        label: '源面边',
        param: 'sourceSide',
        value: defaults.sourceSide ?? 'v0',
        options: [
          { value: 'v0', label: 'V=0 边' },
          { value: 'v1', label: 'V=1 边' },
          { value: 'u0', label: 'U=0 边' },
          { value: 'u1', label: 'U=1 边' },
        ],
      },
      {
        key: 'targetSide',
        control: 'select',
        label: '目标面边',
        param: 'targetSide',
        value: defaults.targetSide ?? 'v0',
        options: [
          { value: 'v0', label: 'V=0 边' },
          { value: 'v1', label: 'V=1 边' },
          { value: 'u0', label: 'U=0 边' },
          { value: 'u1', label: 'U=1 边' },
        ],
      },
      {
        key: 'keepTarget',
        control: 'checkbox',
        label: '保留目标面（取消 = 同一条 undo 里删除目标对象）',
        param: 'keepTarget',
        value: defaults.keepTarget !== false,
      },
    ],
    submitText: '匹配',
    busyText: '匹配中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'continuity',
        label: '连续级别',
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'sourceSide',
        label: '源面边',
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'targetSide',
        label: '目标面边',
        parse: (value) => (typeof value === 'string' && value !== '' ? value : undefined),
      },
      {
        key: 'keepTarget',
        label: '保留目标面',
        parse: (value) => value === true,
      },
    ],
    validate: (values) => {
      for (const [key, label] of [
        ['continuity', '连续级别'],
        ['sourceSide', '源面边'],
        ['targetSide', '目标面边'],
      ]) {
        if (typeof values[key] !== 'string' || values[key] === '') {
          return { message: `${label}必须是有效选项。` }
        }
      }
      return null
    },
    perform: (values) => options.perform(values),
    actionText: '匹配曲面',
    submitText: '匹配',
    busyText: '匹配中…',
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
      : '选中曲面'
  const cplaneLabel =
    typeof options.cplaneLabel === 'string' && options.cplaneLabel !== ''
      ? options.cplaneLabel
      : '当前工作平面'
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : `曲面：${surfaceLabel}。平面 = ${cplaneLabel} 沿法向偏移 offset（米，` +
        `−${limit}..${limit}）；保留侧决定留法向一侧还是反向一侧。` +
        '结果作为新的 B-rep 结果，源曲面保留。'

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_TRIM_DIALOG_ID,
    title: '修剪曲面',
    description: `按 ${cplaneLabel} 修剪 ${surfaceLabel}，单位米（m）。`,
    dialogKind: 'surface-trim',
    actionText: '修剪曲面',
    hintText,
    fields: [
      {
        label: `平面偏移（m，−${limit}..${limit}）`,
        param: 'offset',
        value: '0',
      },
      {
        label: '保留侧',
        param: 'keepSide',
        control: 'select',
        value: 'positive',
        options: SURFACE_TRIM_KEEP_SIDES.map((side) => ({
          value: side,
          label: SURFACE_TRIM_KEEP_SIDE_LABELS[side] ?? side,
        })),
      },
    ],
    submitText: '修剪',
    busyText: '计算中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'offset',
        label: `平面偏移（m，−${limit}..${limit}）`,
        // 空值/非数字统一在 validate 里报范围原因，避免通用解析器先给一句
        // "不是有效数字"把真正可操作的范围提示盖掉。
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '米制小数',
      },
      {
        key: 'keepSide',
        label: '保留侧',
        parse: (text) =>
          SURFACE_TRIM_KEEP_SIDES.includes(text) ? text : undefined,
      },
    ],
    validate: (values) => {
      if (typeof values.offset !== 'number' || !Number.isFinite(values.offset)) {
        return { message: '平面偏移必须是有效数字（米）。', index: 0 }
      }
      if (Math.abs(values.offset) > limit) {
        return { message: `平面偏移必须在 ±${limit} m 以内。`, index: 0 }
      }
      return null
    },
    perform: (values) =>
      options.perform({ offset: values.offset, keepSide: values.keepSide }),
    actionText: '修剪曲面',
    submitText: '修剪',
    busyText: '计算中…',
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
      : '选中曲面'
  const cutters = Array.isArray(options.cutterLabels)
    ? options.cutterLabels.filter((label) => typeof label === 'string' && label !== '')
    : []
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : `曲面：${surfaceLabel}；边界：${cutters.length > 0 ? cutters.join('、') : '（未选）'}。` +
        '保留侧 inside = 每一条边界圈出的区域内部（多条边界取交集）；outside = 同时避开这些区域。' +
        '结果写成 trimmed-surface 文档对象（source + cutters 历史，一条 undo）；来源曲面不改动。'
  const capabilityText =
    typeof options.capabilityText === 'string' && options.capabilityText !== ''
      ? options.capabilityText
      : '内核能力：按曲线修剪要求边界闭合且共面（wasm 与 native 同一限制）；' +
        '内核级 trimHistory / untrim 是 native-only 能力，wasm 恒不可用——' +
        '本命令的历史与恢复由文档对象提供，不依赖内核反修剪。'

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_TRIM_CURVE_DIALOG_ID,
    title: '按曲线修剪',
    description: `用 ${cutters.length > 0 ? cutters.length : '选中'} 条闭合边界修剪 ${surfaceLabel}。`,
    dialogKind: 'surface-trim-curve',
    actionText: '按曲线修剪',
    hintText: `${hintText} ${capabilityText}`,
    fields: [
      {
        label: '保留侧',
        param: 'keep',
        control: 'select',
        value: 'inside',
        options: SURFACE_TRIM_CURVE_KEEPS.map((keep) => ({
          value: keep,
          label: SURFACE_TRIM_CURVE_KEEP_LABELS[keep] ?? keep,
        })),
      },
    ],
    submitText: '修剪',
    busyText: '修剪中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'keep',
        label: '保留侧',
        parse: (text) => (SURFACE_TRIM_CURVE_KEEPS.includes(text) ? text : undefined),
      },
    ],
    perform: (values) => options.perform({ keep: values.keep }),
    actionText: '按曲线修剪',
    submitText: '修剪',
    busyText: '修剪中…',
    // 预览/内核失败留在表单里（零写入）：用户改保留侧/边界可以直接重试。
    inlineFailure: true,
    onSuccess: () => {
      api.notify?.('已按曲线修剪：来源曲面保留，trimmed-surface 已写入（一条 undo）。', 'info')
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
    const message = `连接曲面至少需要 2 个曲面（当前 ${sources.length} 个）。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const labelOf = (source) =>
    typeof source.label === 'string' && source.label !== '' ? `${source.id}（${source.label}）` : source.id
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : `来源：${sources.map(labelOf).join('、')}。` +
        '结果写成 joined-surface 文档对象（保留 sources 历史，一条 undo）；' +
        '与「缝合曲面…」不同——缝合只产生内核 B-rep 结果，不写文档。'

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_JOIN_DIALOG_ID,
    title: '连接曲面（保留历史）',
    description: `把 ${sources.length} 个曲面连接成一个文档对象。`,
    dialogKind: 'surface-join',
    actionText: '连接曲面',
    hintText,
    fields: [],
    submitText: '连接',
    busyText: '连接中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [],
    perform: () => options.perform(),
    actionText: '连接曲面',
    submitText: '连接',
    busyText: '连接中…',
    inlineFailure: true,
    onSuccess: () => {
      api.notify?.('已连接曲面：来源保留，joined-surface 已写入（一条 undo）。', 'info')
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
    const message = '创建拉伸面需要先拾取至少 3 个不重复的点作为闭合轮廓。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const shell = openDialogShell(api, {
    id: GEO_EXTRUDE_SURFACE_DIALOG_ID,
    title: '拉伸面',
    description: `轮廓 ${profile.length} 个点，输入拉伸向量，单位米（m）。`,
    dialogKind: 'extrude-surface',
    actionText: '创建拉伸面',
    hintText: `轮廓：${profile.join('、')}（按点选顺序闭合）。向量长度必须大于 0。`,
    fields: [
      { key: 'dx', label: 'X 分量（m）', param: 'dx', value: '0' },
      { key: 'dy', label: 'Y 分量（m）', param: 'dy', value: '0' },
      { key: 'dz', label: 'Z 分量（m）', param: 'dz', value: '1' },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'dx', label: 'X 分量（m）' },
      { key: 'dy', label: 'Y 分量（m）' },
      { key: 'dz', label: 'Z 分量（m）' },
    ],
    validate: (values) =>
      Math.hypot(values.dx, values.dy, values.dz) > 0
        ? null
        : { message: '拉伸向量长度必须大于 0（dx/dy/dz 不能全为 0）。', index: 2 },
    perform: (values) =>
      options.session.create({
        kind: 'extrude-surface',
        profile: [...profile],
        vector: [values.dx, values.dy, values.dz],
      }),
    onSuccess: (result) => {
      const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
      api.notify?.(`已创建拉伸面${created}。`, 'info')
    },
    actionText: '创建拉伸面',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = '创建旋转面需要先拾取至少 3 个不重复的点作为闭合轮廓。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const shell = openDialogShell(api, {
    id: GEO_REVOLVE_SURFACE_DIALOG_ID,
    title: '旋转面',
    description: `轮廓 ${profile.length} 个点，输入旋转轴与角度（°）。`,
    dialogKind: 'revolve-surface',
    actionText: '创建旋转面',
    hintText: `轮廓：${profile.join('、')}（按点选顺序闭合）。方向向量不能为零，角度在 (0, 360]。`,
    fields: [
      { key: 'ox', label: '轴原点 X（m）', param: 'ox', value: '0' },
      { key: 'oy', label: '轴原点 Y（m）', param: 'oy', value: '0' },
      { key: 'oz', label: '轴原点 Z（m）', param: 'oz', value: '0' },
      { key: 'dx', label: '方向 X', param: 'dx', value: '0' },
      { key: 'dy', label: '方向 Y', param: 'dy', value: '0' },
      { key: 'dz', label: '方向 Z', param: 'dz', value: '1' },
      { key: 'angle', label: '角度（°）', param: 'angle', value: '360' },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'ox', label: '轴原点 X（m）' },
      { key: 'oy', label: '轴原点 Y（m）' },
      { key: 'oz', label: '轴原点 Z（m）' },
      { key: 'dx', label: '方向 X' },
      { key: 'dy', label: '方向 Y' },
      { key: 'dz', label: '方向 Z' },
      { key: 'angle', label: '角度（°）' },
    ],
    validate: (values) => {
      if (!(Math.hypot(values.dx, values.dy, values.dz) > 0)) {
        return { message: '旋转轴方向向量不能为零（dx/dy/dz 不能全为 0）。', index: 3 }
      }
      if (!(values.angle > 0) || values.angle > 360) {
        return { message: '旋转角必须在 (0, 360] 度之间（360 表示整圈）。', index: 6 }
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
      api.notify?.(`已创建旋转面${created}。`, 'info')
    },
    actionText: '创建旋转面',
    submitText: '创建',
    busyText: '创建中…',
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
    { key: 'dx', label: '方向 X', param: 'dx', value: '0' },
    { key: 'dy', label: '方向 Y', param: 'dy', value: '0' },
    { key: 'dz', label: '方向 Z', param: 'dz', value: '1' },
    { key: 'distance', label: '距离（m）', param: 'distance', value: '1' },
  ],
  revolve: [
    { key: 'ox', label: '轴原点 X（m）', param: 'ox', value: '0' },
    { key: 'oy', label: '轴原点 Y（m）', param: 'oy', value: '0' },
    { key: 'oz', label: '轴原点 Z（m）', param: 'oz', value: '0' },
    { key: 'dx', label: '方向 X', param: 'dx', value: '0' },
    { key: 'dy', label: '方向 Y', param: 'dy', value: '0' },
    { key: 'dz', label: '方向 Z', param: 'dz', value: '1' },
    { key: 'angle', label: '角度（°）', param: 'angle', value: '360' },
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
    label: '生成选项：闭合 closed（透传）',
    param: 'closed',
    control: 'checkbox',
    value: false,
  },
  {
    key: 'solid',
    label: '生成选项：实体 solid（透传）',
    param: 'solid',
    control: 'checkbox',
    value: false,
  },
  {
    key: 'extraOptions',
    label: '额外选项（JSON 扁平标量，可留空）',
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
    '平面面 = 1 条闭合平面曲线（外边界）。内核 planar 只支持单环；多选会内联报错、零写入。',
  extrude: '方向向量会先归一化再乘距离；距离必须大于 0。',
  revolve: '轴方向不能为零；角度在 (0, 360] 度之间，360 表示整圈。',
  loft: '各截面顶点数必须一致；顺序 = 当前选择的顺序（第 1 条是第 1 截面）。',
  sweep: '按闭合性自动识别：闭合的那条是轮廓，开放的那条是轨道；顺序不限。',
  patch: '按环顺序选 4 条边界曲线；2–3 条会内联报错并零写入（v4 只支持四边）。',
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
    const message = `未知的曲面创建类型：${String(kind)}。`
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
      : '按当前选择创建。'
  const hintText =
    typeof options.hintText === 'string' && options.hintText !== ''
      ? options.hintText
      : kind === 'planar'
        ? `${SURFACE_CREATE_HINTS[kind]} 平面面 v4 schema 没有 options 字段，因此不提供生成选项。`
        : SURFACE_CREATE_HINTS[kind]

  const shell = openDialogShell(api, {
    id: GEO_SURFACE_CREATE_DIALOG_IDS[kind],
    title: `创建${label}`,
    description: `${selectionText}；提交时按当前选择复核，失败不写文档。`,
    dialogKind: `surface-${kind}`,
    actionText: `创建${label}`,
    hintText:
      `${selectionText}。${hintText}` +
      (kind === 'planar'
        ? ''
        : ' 生成选项（closed/solid/额外 JSON）先随对象保存，内核按已知键读取。'),
    fields,
    submitText: '创建',
    busyText: '创建中…',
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
            { key: 'closed', label: '闭合 closed', parse: (value) => value === true },
            { key: 'solid', label: '实体 solid', parse: (value) => value === true },
            {
              key: 'extraOptions',
              label: '额外选项',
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
      api.notify?.(`已创建${label}${created}。`, 'info')
    },
    actionText: `创建${label}`,
    submitText: '创建',
    busyText: '创建中…',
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
    const message = `未知的变换类型：${String(options.kind)}。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = Array.isArray(options.fields) ? options.fields : []
  if (fields.length === 0) {
    const message = '变换对话框缺少参数字段。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  if (typeof options.perform !== 'function') {
    const message = '变换对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const submitText = typeof options.submitText === 'string' ? options.submitText : '应用'
  const busyText = typeof options.busyText === 'string' ? options.busyText : `${submitText}中…`
  const shell = openDialogShell(api, {
    id: GEO_TRANSFORM_DIALOG_IDS[kind],
    title: options.title,
    description: options.description,
    dialogKind: `transform-${kind}`,
    actionText: options.actionText ?? '变换',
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
    actionText: options.actionText ?? '变换',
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
  { value: 'cplane', label: '当前 CPlane' },
  { value: 'world-xy', label: '世界 XY（法向 +Z）' },
  { value: 'world-yz', label: '世界 YZ（法向 +X）' },
  { value: 'world-zx', label: '世界 ZX（法向 +Y）' },
])

const MIRROR_MODE_OPTIONS = Object.freeze([
  { value: 'copy', label: '复制（保留源对象）' },
  { value: 'move', label: '移动（反射原对象）' },
])

const ARRAY_MODE_OPTIONS = Object.freeze([
  { value: 'rect', label: '矩形阵列' },
  { value: 'ring', label: '环形阵列' },
])

const ARRAY_AXIS_OPTIONS = Object.freeze([
  { value: 'cplane', label: '当前 CPlane 法向' },
  { value: 'x', label: '世界 X 轴' },
  { value: 'y', label: '世界 Y 轴' },
  { value: 'z', label: '世界 Z 轴' },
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
    const message = '镜像对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const cplaneName =
    typeof options.cplaneLabel === 'string' && options.cplaneLabel !== ''
      ? options.cplaneLabel
      : '当前工作平面'
  const fields = [
    {
      key: 'plane',
      label: '镜像平面',
      control: 'select',
      param: 'plane',
      value: 'cplane',
      parse: parseSelectValue,
      options: MIRROR_PLANE_OPTIONS.map((option) =>
        option.value === 'cplane' ? { ...option, label: `当前 CPlane（${cplaneName}）` } : option,
      ),
    },
    {
      key: 'mode',
      label: '模式',
      control: 'select',
      param: 'mode',
      value: 'copy',
      parse: parseSelectValue,
      options: MIRROR_MODE_OPTIONS,
    },
  ]
  const shell = openDialogShell(api, {
    id: GEO_MIRROR_DIALOG_ID,
    title: '镜像',
    description: `${options.selectionText ?? '当前选择'}：关于平面反射，复制保留源对象，移动直接反射原对象。`,
    dialogKind: 'mirror',
    actionText: '镜像',
    hintText:
      '复制 = 用剪贴板克隆选中对象及依赖点后反射（一条 undo，源保留、副本选中）；' +
      '移动 = 反射点坐标与圆/椭圆法向、拉伸向量、旋转轴、网格顶点（一条 undo）。',
    fields,
    submitText: '镜像',
    busyText: '镜像中…',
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
        return { message: '请选择一个镜像平面。', index: 0 }
      }
      if (!MIRROR_MODE_OPTIONS.some((option) => option.value === values.mode)) {
        return { message: '请选择复制或移动模式。', index: 1 }
      }
      return null
    },
    perform: options.perform,
    onSuccess: options.onSuccess,
    actionText: '镜像',
    submitText: '镜像',
    busyText: '镜像中…',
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
    const message = '阵列对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const fields = [
    {
      key: 'mode',
      label: '阵列模式',
      control: 'select',
      param: 'mode',
      value: 'rect',
      parse: parseSelectValue,
      options: ARRAY_MODE_OPTIONS,
    },
    { key: 'countX', label: 'X 数量', param: 'countX', value: '2', parse: parseArrayCount },
    { key: 'countY', label: 'Y 数量', param: 'countY', value: '2', parse: parseArrayCount },
    { key: 'countZ', label: 'Z 数量', param: 'countZ', value: '1', parse: parseArrayCount },
    { key: 'spacingX', label: 'X 间距（m）', param: 'spacingX', value: '1' },
    { key: 'spacingY', label: 'Y 间距（m）', param: 'spacingY', value: '1' },
    { key: 'spacingZ', label: 'Z 间距（m）', param: 'spacingZ', value: '0' },
    { key: 'count', label: '环形数量', param: 'count', value: '4', parse: parseArrayCount },
    { key: 'angle', label: '角度（°）', param: 'angle', value: '360' },
    { key: 'centerX', label: '中心 X（m）', param: 'centerX', value: '0' },
    { key: 'centerY', label: '中心 Y（m）', param: 'centerY', value: '0' },
    { key: 'centerZ', label: '中心 Z（m）', param: 'centerZ', value: '0' },
    {
      key: 'axis',
      label: '旋转轴',
      control: 'select',
      param: 'axis',
      value: 'cplane',
      parse: parseSelectValue,
      options: ARRAY_AXIS_OPTIONS,
    },
  ]
  const shell = openDialogShell(api, {
    id: GEO_ARRAY_DIALOG_ID,
    title: '阵列',
    description: `${options.selectionText ?? '当前选择'}：复制模式，源对象保留；一次批量创建 = 一条 undo。`,
    dialogKind: 'array',
    actionText: '阵列',
    hintText:
      '矩形：数量 1–50/向，总数 ≤500；零位移那一份也在副本里。' +
      '环形：数量 2–200；360° 闭合环步长 360/N，小于 360° 时首尾落在角度边界。' +
      '所有副本进入当前图层并被选中。',
    fields,
    submitText: '阵列',
    busyText: '阵列中…',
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
        return { message: '请选择矩形或环形阵列。', index: fieldIndexOf.get('mode') }
      }
      if (values.mode === 'rect') {
        for (const key of ['countX', 'countY', 'countZ']) {
          const value = values[key]
          if (!Number.isInteger(value) || value < 1 || value > 50) {
            return {
              message: `${fields[fieldIndexOf.get(key)].label}须为 1–50 的整数。`,
              index: fieldIndexOf.get(key),
            }
          }
        }
        const total = values.countX * values.countY * values.countZ
        if (total > 500) {
          return {
            message: `阵列总数 ${total} 超过上限 500；请减少某一方向的数量。`,
            index: fieldIndexOf.get('countX'),
          }
        }
        return null
      }
      if (!Number.isInteger(values.count) || values.count < 2 || values.count > 200) {
        return {
          message: '环形数量须为 2–200 的整数。',
          index: fieldIndexOf.get('count'),
        }
      }
      if (values.angle < 0 || values.angle > 360) {
        return {
          message: '环形角度须在 0–360 度之间。',
          index: fieldIndexOf.get('angle'),
        }
      }
      if (!ARRAY_AXIS_OPTIONS.some((option) => option.value === values.axis)) {
        return { message: '请选择旋转轴。', index: fieldIndexOf.get('axis') }
      }
      return null
    },
    perform: options.perform,
    onSuccess: options.onSuccess,
    actionText: '阵列',
    submitText: '阵列',
    busyText: '阵列中…',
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
    title: '新建图层',
    description: '输入图层名称与颜色（可选），新建对象会进入当前图层。',
    dialogKind: 'layer-new',
    actionText: '新建图层',
    hintText: '名称 1–64 字符、不区分大小写唯一；颜色留空表示继承主题色。',
    fields: [
      { key: 'name', label: '名称', param: 'name', value: '', inputMode: 'text' },
      {
        key: 'color',
        label: '颜色（#RRGGBB）',
        param: 'color',
        value: '',
        inputMode: 'text',
        placeholder: '留空 = 继承主题',
      },
    ],
    submitText: '新建',
    busyText: '新建中…',
    session: options.session,
    requireMethod: 'createLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'name', label: '名称', parse: parseLayerText, hint: '1–64 字符' },
      { key: 'color', label: '颜色', parse: parseLayerText, hint: '#RRGGBB 或留空' },
    ],
    validate: (values) => {
      if (!isValidLayerName(values.name)) {
        return { message: '图层名称必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      if (values.color !== '' && !isValidLayerColor(values.color)) {
        return { message: '颜色必须是 #RRGGBB（6 位十六进制），或留空继承主题。', index: 1 }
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
      api.notify?.(`已创建图层${created}。`, 'info')
    },
    actionText: '新建图层',
    submitText: '新建',
    busyText: '新建中…',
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
    const message = `图层 ${layerId === '' ? '（未指定）' : layerId} 不存在，无法编辑。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const mode = options.mode === 'color' ? 'color' : 'rename'

  const shell = openDialogShell(api, {
    id: GEO_LAYER_EDIT_DIALOG_ID,
    title: mode === 'color' ? '图层颜色' : '重命名图层',
    description: `图层 ${layer.id}：修改名称与颜色（颜色 #RRGGBB，留空表示保持不变）。`,
    dialogKind: 'layer-edit',
    actionText: mode === 'color' ? '修改图层颜色' : '重命名图层',
    hintText: `当前名称：${layer.name}；颜色：${layer.color ?? '继承主题'}。名称 1–64 字符。`,
    fields: [
      { key: 'name', label: '名称', param: 'name', value: layer.name, inputMode: 'text' },
      {
        key: 'color',
        label: '颜色（#RRGGBB）',
        param: 'color',
        value: layer.color ?? '',
        inputMode: 'text',
        placeholder: '留空 = 保持不变',
      },
    ],
    submitText: '保存',
    busyText: '保存中…',
    session,
    requireMethod: 'updateLayer',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'name', label: '名称', parse: parseLayerText, hint: '1–64 字符' },
      { key: 'color', label: '颜色', parse: parseLayerText, hint: '#RRGGBB 或留空' },
    ],
    validate: (values) => {
      if (!isValidLayerName(values.name)) {
        return { message: '图层名称必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      if (values.color !== '' && !isValidLayerColor(values.color)) {
        return { message: '颜色必须是 #RRGGBB（6 位十六进制），或留空保持不变。', index: 1 }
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
        api.notify?.('图层没有改动，未发送请求。', 'info')
        return
      }
      api.notify?.(`已更新图层 ${layer.id}。`, 'info')
    },
    actionText: mode === 'color' ? '修改图层颜色' : '重命名图层',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '先选择要移到图层的几何对象。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  if (layersOf(document).length === 0) {
    const message = '当前文档没有图层信息，无法移动对象。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const rows = layerRows(document)
  if (rows.length === 0) {
    const message = '当前文档没有可用的目标图层。'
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
    title: '移到图层',
    description: `把选中的 ${ids.length} 个对象移到一个目标图层。`,
    dialogKind: 'assign-layer',
    actionText: '移到图层',
    hintText: `已选 ${ids.length} 个对象（${ids.join('、')}）。`,
    fields: [
      {
        key: 'layer',
        label: '目标图层',
        param: 'layer',
        control: 'select',
        value: preferred,
        options: rows.map((row) => ({
          value: row.id,
          label: `${row.name}（${row.count} 个对象）`,
        })),
      },
    ],
    submitText: '移动',
    busyText: '移动中…',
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
        label: '目标图层',
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
    ],
    validate: (values) =>
      rows.some((row) => row.id === values.layer)
        ? null
        : { message: '请选择目标图层。', index: 0 },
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
        api.notify?.('选中对象已经在目标图层上，未发送请求。', 'info')
        return
      }
      const movedCount = Array.isArray(result.ids) ? result.ids.length : ids.length
      const targetName = layerNameOfId(result.layerId ?? preferred)
      api.notify?.(`已把 ${movedCount} 个对象移到图层 ${targetName}。`, 'info')
    },
    actionText: '移到图层',
    submitText: '移动',
    busyText: '移动中…',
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
    const message = '删除图层需要指定图层 id。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const knownLayer = findLayer(document, layerId)
  if (knownLayer === undefined && options.layer === undefined) {
    const message = `图层 ${layerId} 不存在，无法删除。`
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
    const message = `图层 ${name} 上有 ${count} 个对象，但没有其它图层可以作为迁移目标。`
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }

  const needsMoveTo = count > 0
  const submitText = needsMoveTo ? '迁移并删除' : '删除'
  const shell = openDialogShell(api, {
    id: GEO_LAYER_DELETE_DIALOG_ID,
    title: '删除图层',
    description: needsMoveTo
      ? `图层「${name}」上有 ${count} 个对象，删除前请选择迁移目标图层。`
      : `图层「${name}」为空，直接删除。`,
    dialogKind: 'layer-delete',
    actionText: '删除图层',
    hintText: needsMoveTo
      ? `对象会迁移到目标图层；被删除的是图层「${name}」（${layerId}）。`
      : '图层为空，直接删除；此操作不可撤销。',
    fields: needsMoveTo
      ? [
          {
            key: 'moveTo',
            label: '迁移目标图层',
            param: 'moveTo',
            control: 'select',
            value: targets[0]?.id ?? '',
            options: targets.map((target) => ({
              value: target.id,
              label: `${target.name}（${target.count} 个对象）`,
            })),
          },
        ]
      : [],
    submitText,
    busyText: '删除中…',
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
            label: '迁移目标图层',
            parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
          },
        ]
      : [],
    validate: (values) => {
      if (!needsMoveTo) return null
      return targets.some((target) => target.id === values.moveTo)
        ? null
        : { message: '请选择有效的迁移目标图层。', index: 0 }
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
        api.notify?.(`已删除图层 ${deleted}，迁移 ${moved} 个对象。`, 'info')
        return
      }
      api.notify?.(`已删除图层 ${deleted}。`, 'info')
    },
    actionText: '删除图层',
    submitText,
    busyText: '删除中…',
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
    return { ok: false, message: '脚本不能为空；请填入 JSON actions 或点击“填入示例”。' }
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    return {
      ok: false,
      message: `脚本不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  const actions = Array.isArray(parsed)
    ? parsed
    : isRecordValue(parsed)
      ? parsed.actions
      : undefined
  if (!Array.isArray(actions)) {
    return { ok: false, message: '脚本必须是 actions 数组，或带 actions 数组的对象。' }
  }
  if (actions.length === 0) {
    return { ok: false, message: '脚本至少需要一个动作（create/update/delete）。' }
  }
  for (let index = 0; index < actions.length; index += 1) {
    const action = actions[index]
    if (!isRecordValue(action)) {
      return { ok: false, message: `actions[${index}] 必须是对象 {op,...}。` }
    }
    if (action.op !== 'create' && action.op !== 'update' && action.op !== 'delete') {
      return {
        ok: false,
        message: `actions[${index}].op 必须是 create/update/delete。`,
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
      message: `参数不是合法 JSON：${error instanceof Error ? error.message : String(error)}`,
    }
  }
  if (!isRecordValue(parsed)) {
    return { ok: false, message: '参数必须是 JSON 对象 {...}（不能是数组/null）。' }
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
  const name = typeof tool === 'string' && tool !== '' ? tool : 'AI 工具'
  if (Array.isArray(result?.ids) && result.ids.length > 0) {
    return `${name} 完成：${result.ids.length} 个对象（${result.ids.join('、')}）。`
  }
  if (typeof result?.count === 'number') {
    return `${name} 完成：${result.count} 个对象。`
  }
  if (Array.isArray(result?.objects)) {
    return `${name} 完成：${result.objects.length} 个对象。`
  }
  if (isRecordValue(result?.summary) && typeof result.summary.objectCount === 'number') {
    return `${name} 完成：文档共 ${result.summary.objectCount} 个对象。`
  }
  if (Array.isArray(result?.results)) {
    const touched = result.results.reduce(
      (total, entry) => total + (Array.isArray(entry?.ids) ? entry.ids.length : 0),
      0,
    )
    return `${name} 完成：${result.results.length} 个动作、${touched} 个对象。`
  }
  return `${name} 完成。`
}

/** 影响面中文名（对话框 select 里显示）。 */
const AI_IMPACT_LABELS = Object.freeze({
  read: '只读',
  create: '创建',
  destructive: '删除（需确认）',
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
    title: '运行几何脚本',
    description:
      '一次提交 create / update / delete 动作：原子执行，任一失败零写入，整次只产生一条撤销。',
    dialogKind: 'geo-script',
    actionText: '运行脚本',
    hintText:
      'JSON 形如 {"actions":[{"op":"create","objects":[...]}, {"op":"update","patches":[...]}, {"op":"delete","ids":[...]}]}；' +
      '同一脚本里的 create 按顺序生效，后一个动作用新 id 时请先确认计数器。',
    // 脚本动辄多行：wide 档（720×600）比 compact 更适合看 JSON；过低时
    // 正文仍可滚动，但关键按钮/确认框必须落在首屏。
    size: 'wide',
    fields: [
      {
        key: 'script',
        label: '脚本 JSON',
        control: 'textarea',
        param: 'script',
        value: GEO_SCRIPT_SAMPLE,
        rows: 12,
        placeholder: GEO_SCRIPT_SAMPLE,
      },
    ],
    submitText: '运行',
    busyText: '执行中…',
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
  exampleButton.textContent = '填入示例'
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
        label: '脚本 JSON',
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
          : '运行几何脚本'
      if (ids.length === 0) {
        api.notify?.(`脚本已执行（一条撤销：${label}）。`, 'info')
        return
      }
      api.notify?.(
        `脚本已执行：新建 ${ids.length} 个对象（${ids.join('、')}）；一条撤销（${label}）。`,
        'info',
      )
    },
    actionText: '运行脚本',
    submitText: '运行',
    busyText: '执行中…',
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
    const message = '当前宿主没有 AI 工具能力，无法打开工具对话框。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const listed = await session.aiTools()
  if (listed?.ok !== true) {
    const message =
      typeof listed?.message === 'string' && listed.message !== ''
        ? listed.message
        : '读取 AI 工具表失败。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const tools = Array.isArray(listed.tools) ? listed.tools : []
  if (tools.length === 0) {
    const message = 'AI 工具表为空，无法调用。'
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
    const message = 'AI 工具表没有可用的工具名。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_AI_TOOLS_DIALOG_ID,
    title: 'AI 工具调用',
    description:
      '按工具表构造一次调用：read 返回状态/对象摘要，create 走批量创建（一条撤销），destructive 必须勾选确认。',
    dialogKind: 'geo-ai-tools',
    actionText: '调用 AI 工具',
    hintText: '参数是 JSON 对象；删除工具未勾选确认时服务端返回 409 geo-confirm-required。',
    fields: [
      {
        key: 'tool',
        label: '工具',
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
        label: '参数 JSON',
        control: 'textarea',
        param: 'args',
        value: defaultAiArgs(names[0]),
        rows: 6,
        placeholder: '{}',
      },
      {
        key: 'confirm',
        label: '确认执行删除（destructive 必勾）',
        control: 'checkbox',
        param: 'confirm',
        value: false,
      },
    ],
    // standard（520×440）：select + 6 行参数 + confirm 勾选都在首屏。
    size: 'standard',
    submitText: '调用',
    busyText: '调用中…',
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
        label: '工具',
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
      { key: 'args', label: '参数 JSON', parse: (text) => (typeof text === 'string' ? text : '') },
      { key: 'confirm', label: '确认' },
    ],
    validate: (values) => {
      if (!toolByName.has(values.tool)) {
        return { message: '请选择 AI 工具。', index: 0 }
      }
      const parsed = parseAiArgsText(values.args)
      if (!parsed.ok) return { message: parsed.message, index: 1 }
      return null
    },
    perform: async (values) => {
      const tool = toolByName.get(values.tool)
      if (tool === undefined) return { ok: false, message: '请选择 AI 工具。' }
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
      const tool = typeof result.tool === 'string' ? result.tool : 'AI 工具'
      api.notify?.(formatAiCallSummary(tool, result), 'info')
    },
    actionText: '调用 AI 工具',
    submitText: '调用',
    busyText: '调用中…',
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
      label: '启用剖切',
      param: 'enabled',
      control: 'checkbox',
      value: current.enabled === true,
    },
    {
      key: 'offset',
      label: '偏移（m）',
      param: 'offset',
      value: String(offset),
    },
    {
      key: 'flip',
      label: '翻转保留侧',
      param: 'flip',
      control: 'checkbox',
      value: current.flipped === true,
    },
  ]

  const shell = openDialogShell(api, {
    id: GEO_VIEW_SECTION_DIALOG_ID,
    title: '剖切平面',
    description: `以当前工作平面（${cplaneLabel}）为剖切面，隐藏剖切面负侧的部分。`,
    dialogKind: 'view-section',
    actionText: '应用剖切',
    hintText:
      `offset 沿工作平面法向平移（−${SECTION_OFFSET_LIMIT}..${SECTION_OFFSET_LIMIT} m）；` +
      `flip 反转保留侧。当前模型有效范围参考 ±${limit.toFixed(2)} m。`,
    fields,
    submitText: '应用',
    busyText: '应用中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'enabled', label: '启用剖切' },
      { key: 'offset', label: '偏移（m）' },
      { key: 'flip', label: '翻转保留侧' },
    ],
    validate: (values) => {
      if (!Number.isFinite(values.offset)) {
        return { message: '偏移必须是有限数字（米）。', index: 1 }
      }
      if (values.offset < -SECTION_OFFSET_LIMIT || values.offset > SECTION_OFFSET_LIMIT) {
        return {
          message: `偏移必须在 −${SECTION_OFFSET_LIMIT}..${SECTION_OFFSET_LIMIT} m 之间。`,
          index: 1,
        }
      }
      return null
    },
    perform: async (values) => options.apply(values),
    onSuccess: (result) => {
      if (result?.enabled === true) {
        const text = Number.isFinite(result.offset) ? result.offset.toFixed(2) : '0.00'
        api.notify?.(`剖切已开启（offset ${text} m）。`, 'info')
      } else {
        api.notify?.('剖切已关闭。', 'info')
      }
    },
    actionText: '应用剖切',
    submitText: '应用',
    busyText: '应用中…',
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
    const message = '捕捉状态尚未就绪，无法打开捕捉设置。'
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
    label: '捕捉半径（像素）',
    param: 'radius',
    value: String(Number.isFinite(current.radiusPx) ? current.radiusPx : SNAP_RADIUS_MIN),
    hint: `${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} 像素`,
    inputMode: 'numeric',
  }
  const fields = [...typeFields, radiusField]
  const radiusIndex = fields.length - 1

  const shell = openDialogShell(api, {
    id: GEO_SNAP_SETTINGS_DIALOG_ID,
    title: '捕捉设置',
    description:
      `逐类型开关对象捕捉，并设置捕捉半径（${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px）。` +
      '保存后立即生效。',
    dialogKind: 'snap-settings',
    actionText: '保存捕捉设置',
    hintText: '取消勾选的类型不再参与捕捉；半径越大越容易吸附（Rhino 默认约 10 px）。',
    fields,
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: fields.map((field) => ({ key: field.key, label: field.label })),
    validate: (values) => {
      const radius = values.radius
      if (!Number.isFinite(radius)) {
        return { message: `捕捉半径需在 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px 之间。`, index: radiusIndex }
      }
      if (radius < SNAP_RADIUS_MIN || radius > SNAP_RADIUS_MAX) {
        return {
          message: `捕捉半径需在 ${SNAP_RADIUS_MIN}–${SNAP_RADIUS_MAX} px 之间。`,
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
      api.notify?.(`捕捉设置已更新：半径 ${updated.radiusPx} px。`, 'info')
      return { ok: true, radiusPx: updated.radiusPx, types: updated.types }
    },
    actionText: '保存捕捉设置',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '工作平面存储尚未就绪，无法保存工作平面。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const currentName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : ''
  const shell = openDialogShell(api, {
    id: GEO_CPLANE_SAVE_DIALOG_ID,
    title: '保存工作平面',
    description:
      '把当前工作平面保存为命名平面；只写本机浏览器（localStorage），不写模型文档、不上传服务端。',
    dialogKind: 'cplane-save',
    actionText: '保存工作平面',
    hintText: `当前平面：${cplaneDetailText(options.plane)}。名称 1–64 字符；重名会先提示确认覆盖。`,
    fields: [
      {
        key: 'name',
        label: '名称',
        param: 'name',
        value: currentName,
        inputMode: 'text',
        placeholder: '例如：斜屋面',
      },
    ],
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let overwriteArmed = false
  // 改名后必须重新确认：否则用户第一次确认了 A，改成 B 再提交会“顺手”覆盖 B。
  shell.inputs[0]?.addEventListener('input', () => {
    overwriteArmed = false
    shell.submitButton.textContent = '保存'
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '名称',
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidCPlaneName(values.name)) {
        return {
          message: '工作平面名称必须是 1–64 字符、非空且不含控制字符。',
          index: 0,
        }
      }
      const existing = store.find(values.name)
      if (existing?.ok === true && existing.found === true && overwriteArmed !== true) {
        overwriteArmed = true
        shell.submitButton.textContent = '覆盖保存'
        return {
          message: `已存在同名工作平面「${existing.entry.name}」；再点一次「覆盖保存」将覆盖旧平面。`,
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
          ? `已覆盖保存工作平面「${name}」。`
          : `已保存工作平面「${name}」。`,
        'info',
      )
    },
    actionText: '保存工作平面',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '工作平面存储尚未就绪，无法管理工作平面。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const activeName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : null
  const shell = openDialogShell(api, {
    id: GEO_CPLANE_MANAGE_DIALOG_ID,
    title: '管理工作平面',
    description: '加载或删除本机保存的工作平面（localStorage）。',
    dialogKind: 'cplane-manage',
    actionText: '管理工作平面',
    hintText: '加载会立即切换当前工作平面；删除只影响本机保存，不改变当前视图。',
    fields: [],
    submitText: '关闭',
    busyText: '处理中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // 这个窗口只有列表与行内按钮，没有表单要提交：去掉主按钮，关闭走取消键。
  shell.submitButton.remove()
  shell.cancelButton.textContent = '关闭'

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
      badge.textContent = '当前'
      name.append(badge)
    }

    const actions = shell.doc.createElement('div')
    actions.className = 'bio-geo-cplane-actions'

    const loadButton = shell.doc.createElement('button')
    loadButton.type = 'button'
    loadButton.className = 'bio-geo-btn'
    loadButton.textContent = '加载'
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
    deleteButton.textContent = '删除'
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
      empty.textContent = '还没有保存的工作平面。用「保存工作平面…」把当前平面存起来。'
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
    title: '编组',
    description: '把选中的对象命名为一个组；组只是用户命名集合，不改变图层归属。',
    dialogKind: 'group',
    actionText: '编组',
    hintText:
      `${options.selectionText ?? '当前选择'}。名称 1–64 字符；` +
      '与已有组同名会并入该组；一次批量更新 = 一条 undo，选择保留。',
    fields: [
      {
        key: 'name',
        label: '组名',
        param: 'name',
        value: suggestGroupName(document),
        inputMode: 'text',
        placeholder: '例如：组A',
      },
    ],
    submitText: '编组',
    busyText: '编组中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let mergeArmed = false
  // 改名后必须重新确认：否则确认了 A、再改成 B 提交会“顺手”并进 B。
  shell.inputs[0]?.addEventListener('input', () => {
    mergeArmed = false
    shell.submitButton.textContent = '编组'
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '组名',
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: '组名必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      const normalized = values.name.trim().toLowerCase()
      const existing = existingGroups.find((name) => name.toLowerCase() === normalized)
      if (existing !== undefined && mergeArmed !== true) {
        mergeArmed = true
        shell.submitButton.textContent = '并入该组'
        return {
          message: `已存在同名组「${existing}」；再点一次「并入该组」会把选中对象并进去。`,
          index: 0,
        }
      }
      return null
    },
    perform: (values) => options.perform(values.name.trim()),
    onSuccess: (result) => {
      options.onSaved?.(result)
      const name = result?.name ?? ''
      api.notify?.(`已编组「${name}」：${result?.count ?? 0} 个对象（一条 undo）。`, 'info')
    },
    actionText: '编组',
    submitText: '编组',
    busyText: '编组中…',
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
    const message = '先选择一个文档组。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = options.document
  const shell = openDialogShell(api, {
    id: GEO_GROUP_RENAME_DIALOG_ID,
    title: '重命名组',
    description: `文档组 ${group.id}：修改组名（成员不变）。`,
    dialogKind: 'group-rename',
    actionText: '重命名组',
    hintText: `当前名称：${group.name}。名称 1–64 字符、文档内不区分大小写唯一；不会与其它组合并。`,
    fields: [
      { key: 'name', label: '组名', param: 'name', value: group.name, inputMode: 'text' },
    ],
    submitText: '保存',
    busyText: '保存中…',
    ...(options.session === undefined ? {} : { session: options.session }),
    requireMethod: undefined,
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '组名',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: '组名必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      if (values.name === group.name) return null
      const wanted = values.name.toLowerCase()
      const duplicate = groupNamesInDocument(document).find(
        (name) => name.toLowerCase() === wanted && name !== group.name,
      )
      if (duplicate !== undefined) {
        return { message: `已经存在同名组「${duplicate}」；重命名不能把两个组合并。`, index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === group.name ? { ok: true, unchanged: true } : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.('组名没有改动，未发送请求。', 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(`已重命名文档组「${group.name}」→「${result?.name ?? ''}」。`, 'info')
    },
    actionText: '重命名组',
    submitText: '保存',
    busyText: '保存中…',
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
    title: '保存选择集',
    description: '把当前选择存成命名选择集；选择集只记录对象 id，不改变图层/样式/分组。',
    dialogKind: 'selection-set-save',
    actionText: '保存选择集',
    hintText:
      `${options.selectionText ?? '当前选择'}。名称 1–64 字符；同名选择集会**覆盖成员**` +
      '（命名选择是当前选择的快照）。一次写入 = 一条 undo。',
    fields: [
      {
        key: 'name',
        label: '选择集名称',
        param: 'name',
        value: suggestSelectionSetName(document),
        inputMode: 'text',
        placeholder: '例如：屋面构件',
      },
    ],
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '选择集名称',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: '选择集名称必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      return null
    },
    perform: (values) => options.perform(values.name),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.name ?? ''
      api.notify?.(
        `${result?.replaced === true ? '已覆盖' : '已保存'}选择集「${name}」：${result?.count ?? 0} 个对象（一条 undo）。`,
        'info',
      )
    },
    actionText: '保存选择集',
    submitText: '保存',
    busyText: '保存中…',
  })
  return { ok: true, opened: true }
}

/** 重命名选择集（R6）：成员不变，重名拒绝（避免两个选择集在恢复列表里混淆）。 */
export function openSelectionSetRenameDialog(api, options = {}) {
  const set = options.set
  if (set === null || typeof set !== 'object') {
    const message = '先选择一个选择集。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const document = options.document
  const shell = openDialogShell(api, {
    id: GEO_SELECTION_SET_RENAME_DIALOG_ID,
    title: '重命名选择集',
    description: `选择集 ${set.id}：修改名称（成员不变）。`,
    dialogKind: 'selection-set-rename',
    actionText: '重命名选择集',
    hintText: `当前名称：${set.name}。名称 1–64 字符、文档内不区分大小写唯一。`,
    fields: [
      { key: 'name', label: '选择集名称', param: 'name', value: set.name, inputMode: 'text' },
    ],
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '选择集名称',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (!isValidGroupName(values.name)) {
        return { message: '选择集名称必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      if (values.name === set.name) return null
      const duplicate = selectionSetNamesInDocument(document).find(
        (name) => name.toLowerCase() === values.name.toLowerCase() && name !== set.name,
      )
      if (duplicate !== undefined) {
        return { message: `已经存在同名选择集「${duplicate}」。`, index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === set.name ? { ok: true, unchanged: true } : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.('选择集名称没有改动，未发送请求。', 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(`已重命名选择集「${set.name}」→「${result?.name ?? ''}」。`, 'info')
    },
    actionText: '重命名选择集',
    submitText: '保存',
    busyText: '保存中…',
  })
  return { ok: true, opened: true }
}

/** 恢复选择集（R6）：从命名选择恢复选中对象（不改变文档）。 */
export function openSelectionSetRestoreDialog(api, options = {}) {
  const sets = Array.isArray(options.sets) ? options.sets : []
  if (sets.length === 0) {
    const message = '当前文档还没有选择集；先选中对象并「保存选择集…」。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const optionsList = sets.map((set) => ({
    value: set.id,
    label: `${set.name}（${set.count} 个对象）`,
  }))
  const shell = openDialogShell(api, {
    id: GEO_SELECTION_SET_RESTORE_DIALOG_ID,
    title: '恢复选择集',
    description: '从命名选择集恢复选择；没有改动文档，不产生 undo。',
    dialogKind: 'selection-set-restore',
    actionText: '恢复选择集',
    hintText: '隐藏/锁定/被选择过滤器排除的成员不会进入选择，动作层会说明数量。',
    fields: [
      {
        key: 'id',
        label: '选择集',
        param: 'id',
        control: 'select',
        value: optionsList[0]?.value ?? '',
        options: optionsList,
      },
    ],
    submitText: '恢复',
    busyText: '恢复中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'id',
        label: '选择集',
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
    ],
    validate: (values) =>
      findSelectionSet(options.document, values.id) === undefined
        ? { message: '选择集不存在（可能已被删除）。', index: 0 }
        : null,
    perform: (values) => options.perform(values.id),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.name ?? ''
      const excluded = Number.isFinite(result?.excluded) ? result.excluded : 0
      api.notify?.(
        `已恢复选择集「${name}」：${result?.count ?? 0} 个对象` +
          `${excluded > 0 ? `（${excluded} 个被隐藏/锁定/过滤器排除）` : ''}。`,
        'info',
      )
    },
    actionText: '恢复选择集',
    submitText: '恢复',
    busyText: '恢复中…',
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
    const message = '命名视图存储尚未就绪，无法保存视图。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const currentName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : ''
  const shell = openDialogShell(api, {
    id: GEO_VIEW_SAVE_DIALOG_ID,
    title: '保存视图',
    description:
      '把当前相机（位置/目标/up/视场角/缩放）与显示模式保存为命名视图；' +
      '只写本机浏览器（localStorage），不写模型文档、不占 undo。',
    dialogKind: 'view-save',
    actionText: '保存视图',
    hintText:
      '名称 1–64 字符；重名会先提示覆盖。加载后状态栏显示「视图：<name>」，' +
      '预设顶/前/右视图不会覆盖命名视图。',
    fields: [
      {
        key: 'name',
        label: '名称',
        param: 'name',
        value: currentName,
        inputMode: 'text',
        placeholder: '例如：视角1',
      },
    ],
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  let overwriteArmed = false
  shell.inputs[0]?.addEventListener('input', () => {
    overwriteArmed = false
    shell.submitButton.textContent = '保存'
  })

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '名称',
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      if (!isValidViewName(values.name)) {
        return { message: '视图名称必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      const existing = store.find(values.name)
      if (existing?.ok === true && existing.found === true && overwriteArmed !== true) {
        overwriteArmed = true
        shell.submitButton.textContent = '覆盖保存'
        return {
          message: `已存在同名视图「${existing.entry.name}」；再点一次「覆盖保存」将覆盖旧视图。`,
          index: 0,
        }
      }
      return null
    },
    perform: (values) => {
      const camera = typeof options.getCamera === 'function' ? options.getCamera() : null
      if (camera === null || camera === undefined) {
        return { ok: false, message: '三维视口尚未就绪，无法保存视图。' }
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
          ? `已覆盖保存视图「${name}」。`
          : `已保存视图「${name}」。`,
        'info',
      )
    },
    actionText: '保存视图',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '命名视图存储尚未就绪，无法管理视图。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const activeName =
    typeof options.activeName === 'string' && options.activeName !== ''
      ? options.activeName
      : null
  const shell = openDialogShell(api, {
    id: GEO_VIEW_MANAGE_DIALOG_ID,
    title: '管理视图',
    description: '加载或删除本机保存的命名视图（localStorage）。',
    dialogKind: 'view-manage',
    actionText: '管理视图',
    hintText: '加载会立即恢复相机与显示模式；删除只影响本机保存，不改变当前视图。',
    fields: [],
    submitText: '关闭',
    busyText: '处理中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  // 这个窗口只有列表与行内按钮，没有表单要提交：去掉主按钮，关闭走取消键。
  shell.submitButton.remove()
  shell.cancelButton.textContent = '关闭'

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
      badge.textContent = '当前'
      name.append(badge)
    }

    const actions = shell.doc.createElement('div')
    actions.className = 'bio-geo-view-actions'

    const loadButton = shell.doc.createElement('button')
    loadButton.type = 'button'
    loadButton.className = 'bio-geo-btn'
    loadButton.textContent = '加载'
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
    deleteButton.textContent = '删除'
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
      empty.textContent = '还没有保存的命名视图。用「保存视图…」把当前相机存起来。'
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
    const message = '选择过滤器状态尚未就绪，无法打开过滤器。'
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
      label: '图层',
      param: 'layer',
      control: 'select',
      value: current.layerId ?? '',
      options: [
        { value: '', label: `全部图层（${rows.length} 层）` },
        ...rows.map((row) => ({
          value: row.id,
          label: `${row.name}（${row.count} 个对象）`,
        })),
      ],
    },
  ]
  const layerIndex = GEO_FILTER_TYPES.length

  const shell = openDialogShell(api, {
    id: GEO_SELECT_FILTER_DIALOG_ID,
    title: '选择过滤器',
    description: '只让匹配类型与图层的对象参与选择；保存后立即生效。',
    dialogKind: 'select-filter',
    actionText: '保存选择过滤器',
    // 12 个类型 + 图层下拉比 compact 高：用 wide 档，避免用户以为只有 8 类。
    size: 'wide',
    hintText:
      '单击/框选/全选/反选都遵守过滤器；被排除的对象仍会显示，只是选不中。' +
      '「生成曲面」覆盖拉伸/旋转/放样/扫掠/补面五种。',
    fields: formFields,
    submitText: '保存',
    busyText: '保存中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      ...GEO_FILTER_TYPES.map((type) => ({ key: `type-${type.key}`, label: type.label })),
      {
        key: 'layer',
        label: '图层',
        parse: (text) => (typeof text === 'string' ? text : ''),
      },
    ],
    validate: (values) => {
      const enabled = GEO_FILTER_TYPES.filter((type) => values[`type-${type.key}`] === true)
      if (enabled.length === 0) {
        return { message: '至少勾选一种类型（全不勾 = 什么都选不中）。', index: 0 }
      }
      if (values.layer !== '' && findLayer(document, values.layer) === undefined) {
        return { message: '所选图层已不存在，请重新打开过滤器。', index: layerIndex }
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
          ? '全部'
          : `${findLayer(document, next.layerId)?.name ?? next.layerId}`
      const typeText =
        next.types.length === GEO_FILTER_TYPES.length
          ? '全部'
          : next.types.map((key) => filterTypeLabel(key)).join('、')
      api.notify?.(
        `选择过滤器已生效：类型 ${typeText} · 图层 ${layerName}（可选 ${matched} 个对象）。`,
        'info',
      )
      return { ok: true, types: next.types, layerId: next.layerId, matched }
    },
    actionText: '保存选择过滤器',
    submitText: '保存',
    busyText: '保存中…',
  })
  return { ok: true, opened: true }
}

/* ────────────────── 标注对话框（P217：创建 + 编辑） ────────────────── */

/** 点击注释对话框的“编辑”模式目标：必须是同 kind 的注释对象。 */
function annotationTarget(api, session, id, kind, actionText) {
  const object = findObject(session?.getState?.().document, id)
  if (object === undefined || object.kind !== kind || !isAnnotationKind(object.kind)) {
    const message = `找不到要编辑的${kind === 'linear-dimension' ? '线性尺寸' : actionText}对象（${String(id)}）。`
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
    return { message: `文字不能超过 ${MAX_TEXT} 个字符（当前 ${text.length} 个）。`, index: textIndex }
  }
  if (precisionKey !== undefined) {
    const precision = values[precisionKey]
    if (!Number.isInteger(precision) || precision < 0 || precision > MAX_PRECISION) {
      return { message: `精度必须是 0..${MAX_PRECISION} 的整数。`, index: precisionIndex }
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
    const checked = annotationTarget(api, session, target.id, 'linear-dimension', '线性尺寸')
    if (checked === null) return { ok: false, message: '找不到要编辑的线性尺寸。' }
  }
  const startId = editing ? String(target.start) : String(options.startId ?? '')
  const endId = editing ? String(target.end) : String(options.endId ?? '')
  if (startId === '' || endId === '') {
    const message = '标注线性尺寸需要先点选两个点。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const offset = editing && Array.isArray(target.offset) ? target.offset : [0, 0, 0.5]
  const precision = editing ? annotationPrecision(target) : 3
  const override =
    editing && typeof target.textOverride === 'string' ? target.textOverride : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.dimension,
    title: editing ? '编辑线性尺寸' : '标注线性尺寸',
    description: `测量点 ${startId} → ${endId}；偏移是尺寸线的米制位移向量。`,
    dialogKind: 'annotation-dimension',
    actionText: editing ? '更新线性尺寸' : '创建线性尺寸',
    hintText:
      '偏移单位 m（尺寸线相对测量线平移）；精度 0..6；覆盖文字留空 = 自动显示测量值。',
    fields: [
      { key: 'dx', label: '偏移 dx（m）', param: 'dx', value: String(offset[0] ?? 0) },
      { key: 'dy', label: '偏移 dy（m）', param: 'dy', value: String(offset[1] ?? 0) },
      { key: 'dz', label: '偏移 dz（m）', param: 'dz', value: String(offset[2] ?? 0.5) },
      { key: 'precision', label: '精度（0..6）', param: 'precision', value: String(precision) },
      {
        key: 'textOverride',
        label: '覆盖文字（可选）',
        param: 'textOverride',
        value: override,
        inputMode: 'text',
      },
    ],
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'dx', label: '偏移 dx（m）' },
      { key: 'dy', label: '偏移 dy（m）' },
      { key: 'dz', label: '偏移 dz（m）' },
      { key: 'precision', label: '精度（0..6）', parse: parsePrecisionInput },
      { key: 'textOverride', label: '覆盖文字（可选）', parse: parseAnnotationText },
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
        return { message: '尺寸的两个测量点不能是同一个点。', index: 0 }
      }
      if (
        editing &&
        typeof target.textOverride === 'string' &&
        target.textOverride !== '' &&
        values.textOverride === ''
      ) {
        return {
          message: '编辑时不能清空覆盖文字（补丁不支持删除字段）；请保留或输入新值。',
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
      api.notify?.(`${editing ? '已更新' : '已创建'}线性尺寸${created}。`, 'info')
    },
    actionText: editing ? '更新线性尺寸' : '创建线性尺寸',
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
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
    const checked = annotationTarget(api, session, target.id, 'text', '文字')
    if (checked === null) return { ok: false, message: '找不到要编辑的文字。' }
  }
  const positionId = editing ? String(target.position) : String(options.pointId ?? '')
  if (positionId === '') {
    const message = '创建文字需要先点选一个点作为锚点。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const height = editing && Number.isFinite(target.height) ? target.height : 0.25
  const rotation = editing && Number.isFinite(target.rotation) ? target.rotation : 0
  const text = editing && typeof target.text === 'string' ? target.text : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.text,
    title: editing ? '编辑文字' : '创建文字',
    description: `锚点 ${positionId}；字高单位 m，旋转角单位度（°）。`,
    dialogKind: 'annotation-text',
    actionText: editing ? '更新文字' : '创建文字',
    hintText: '文字 1..512 字符；字高 > 0 m；旋转角按度输入，文档存弧度。',
    fields: [
      { key: 'text', label: '文字', param: 'text', value: text, inputMode: 'text' },
      { key: 'height', label: '字高（m）', param: 'height', value: String(height) },
      {
        key: 'rotation',
        label: '旋转角（°）',
        param: 'rotation',
        value: String((rotation * 180) / Math.PI),
      },
    ],
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'text', label: '文字', parse: parseAnnotationText },
      { key: 'height', label: '字高（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
      { key: 'rotation', label: '旋转角（°）' },
    ],
    validate: (values) => {
      if (values.text === '') {
        return { message: '文字不能为空（1..512 字符）。', index: 0 }
      }
      if (values.text.length > MAX_TEXT) {
        return { message: `文字不能超过 ${MAX_TEXT} 个字符。`, index: 0 }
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
      api.notify?.(`${editing ? '已更新' : '已创建'}文字${created}。`, 'info')
    },
    actionText: editing ? '更新文字' : '创建文字',
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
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
    const checked = annotationTarget(api, session, target.id, 'leader', '引线')
    if (checked === null) return { ok: false, message: '找不到要编辑的引线。' }
  }
  const pointIds = editing
    ? Array.isArray(target.points)
      ? [...target.points]
      : []
    : Array.isArray(options.pointIds)
      ? [...options.pointIds]
      : []
  if (pointIds.length < 2) {
    const message = '创建引线至少需要点选 2 个点。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const text = editing && typeof target.text === 'string' ? target.text : ''
  const height = editing && Number.isFinite(target.height) ? target.height : 0.25
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.leader,
    title: editing ? '编辑引线' : '创建引线',
    description: `引线 ${pointIds.length} 个顶点；文字显示在末端，字高单位 m。`,
    dialogKind: 'annotation-leader',
    actionText: editing ? '更新引线' : '创建引线',
    hintText: '文字 1..512 字符；字高 > 0 m；折线顶点已由点选确定，编辑这里只改文字/字高。',
    fields: [
      { key: 'text', label: '文字', param: 'text', value: text, inputMode: 'text' },
      { key: 'height', label: '字高（m）', param: 'height', value: String(height) },
    ],
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'text', label: '文字', parse: parseAnnotationText },
      { key: 'height', label: '字高（m）', parse: parsePositiveLength, hint: '大于 0 的米制小数' },
    ],
    validate: (values) => {
      if (values.text === '') return { message: '引线文字不能为空（1..512 字符）。', index: 0 }
      if (values.text.length > MAX_TEXT) {
        return { message: `文字不能超过 ${MAX_TEXT} 个字符。`, index: 0 }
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
      api.notify?.(`${editing ? '已更新' : '已创建'}引线${created}。`, 'info')
    },
    actionText: editing ? '更新引线' : '创建引线',
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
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
    const checked = annotationTarget(api, session, target.id, 'level', '标高')
    if (checked === null) return { ok: false, message: '找不到要编辑的标高。' }
  }
  const pointId = editing ? String(target.point) : String(options.pointId ?? '')
  if (pointId === '') {
    const message = '创建标高需要先点选一个点。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const precision = editing ? annotationPrecision(target) : 3
  const override =
    editing && typeof target.textOverride === 'string' ? target.textOverride : ''
  const shell = openDialogShell(api, {
    id: GEO_ANNOTATION_DIALOG_IDS.level,
    title: editing ? '编辑标高' : '创建标高',
    description: `锚点 ${pointId}；标高值自动取该点 Z 坐标，精度 0..6。`,
    dialogKind: 'annotation-level',
    actionText: editing ? '更新标高' : '创建标高',
    hintText: '覆盖文字留空 = 自动显示 Z=... m；覆盖文字用于 ±0.000 这类本地写法。',
    fields: [
      {
        key: 'textOverride',
        label: '覆盖文字（可选）',
        param: 'textOverride',
        value: override,
        inputMode: 'text',
      },
      { key: 'precision', label: '精度（0..6）', param: 'precision', value: String(precision) },
    ],
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
    session,
    requireMethod: editing ? 'update' : 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'textOverride', label: '覆盖文字（可选）', parse: parseAnnotationText },
      { key: 'precision', label: '精度（0..6）', parse: parsePrecisionInput },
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
          message: '编辑时不能清空覆盖文字（补丁不支持删除字段）；请保留或输入新值。',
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
      api.notify?.(`${editing ? '已更新' : '已创建'}标高${created}。`, 'info')
    },
    actionText: editing ? '更新标高' : '创建标高',
    submitText: editing ? '保存' : '创建',
    busyText: editing ? '保存中…' : '创建中…',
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
    const message = '创建块对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const objectCount = Number.isFinite(options.objectCount) ? options.objectCount : 0
  if (objectCount <= 0) {
    const message = '先选择要做成块的几何对象。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const suggestedName =
    typeof options.suggestedName === 'string' && options.suggestedName.trim() !== ''
      ? options.suggestedName.trim()
      : '块1'
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_CREATE_DIALOG_ID,
    title: '创建块',
    description: `把选中的 ${objectCount} 个对象复制成块定义；定义不占模型空间，插入实例后才显示。`,
    dialogKind: 'block-create',
    actionText: '创建块',
    hintText: `${options.selectionText ?? `当前选择 ${objectCount} 个对象`}。名称 1–64 字符；替换会删除原对象但保留当前画面。`,
    fields: [
      { key: 'name', label: '块名', param: 'name', value: suggestedName, inputMode: 'text' },
      {
        key: 'mode',
        label: '原对象',
        param: 'mode',
        control: 'select',
        value: 'keep',
        options: [
          { value: 'keep', label: '保留原对象' },
          { value: 'replace', label: '替换为块实例（删除原对象）' },
        ],
      },
    ],
    submitText: '创建',
    busyText: '创建中…',
    session: options.session,
    requireMethod: 'script',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '块名',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
        hint: '1–64 字符',
      },
      { key: 'mode', label: '原对象', parse: parseBlockSelect },
    ],
    validate: (values) => {
      if (!isValidBlockName(values.name)) {
        return { message: '块名必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      if (values.mode !== 'keep' && values.mode !== 'replace') {
        return { message: '请选择保留原对象或替换为块实例。', index: 1 }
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
          ? `已创建块「${name}」并替换为实例 ${result?.instanceId ?? ''}（一条 undo）。`
          : `已创建块「${name}」${result?.definitionId === undefined ? '' : `（${result.definitionId}）`}，原对象保留。`,
        'info',
      )
    },
    actionText: '创建块',
    submitText: '创建',
    busyText: '创建中…',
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
    const message = '插入块对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const definitions = Array.isArray(options.definitions) ? options.definitions : []
  if (definitions.length === 0) {
    const message = '文档里还没有块定义；先用「创建块…」建立一个。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const wanted = typeof options.initialDefinitionId === 'string' ? options.initialDefinitionId : ''
  const initial = definitions.find((definition) => definition.id === wanted) ?? definitions[0]
  const insert = Array.isArray(options.insert) ? options.insert : [0, 0, 0]
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_INSERT_DIALOG_ID,
    title: '插入块',
    description: '选择块定义并给出插入点/旋转角/缩放；一次插入 = 一条 undo。',
    dialogKind: 'block-insert',
    actionText: '插入块',
    hintText: '插入点单位 m；旋转角单位为度（文档存弧度）；缩放必须 > 0，等比缩放才能炸开。',
    fields: [
      {
        key: 'definitionId',
        label: '块定义',
        param: 'definitionId',
        control: 'select',
        value: initial?.id,
        options: definitions.map((definition) => ({
          value: definition.id,
          label: definition.label ?? `${definition.name}（${definition.id}）`,
        })),
      },
      { key: 'x', label: '插入点 X', param: 'insertX', value: formatPlainNumber(insert[0]) },
      { key: 'y', label: '插入点 Y', param: 'insertY', value: formatPlainNumber(insert[1]) },
      { key: 'z', label: '插入点 Z', param: 'insertZ', value: formatPlainNumber(insert[2]) },
      { key: 'rotation', label: '旋转角（°）', param: 'rotation', value: '0' },
      { key: 'scale', label: '缩放', param: 'scale', value: '1' },
    ],
    submitText: '插入',
    busyText: '插入中…',
    session: options.session,
    requireMethod: 'create',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'definitionId', label: '块定义', parse: parseBlockSelect },
      { key: 'x', label: '插入点 X', parse: parseCoordinate, hint: '米' },
      { key: 'y', label: '插入点 Y', parse: parseCoordinate, hint: '米' },
      { key: 'z', label: '插入点 Z', parse: parseCoordinate, hint: '米' },
      { key: 'rotation', label: '旋转角', parse: parseCoordinate, hint: '度' },
      { key: 'scale', label: '缩放', parse: parsePositiveLength, hint: '> 0' },
    ],
    validate: (values) => {
      if (!definitions.some((definition) => definition.id === values.definitionId)) {
        return { message: '请选择一个存在的块定义。', index: 0 }
      }
      if (!(values.scale > 0)) {
        return { message: '缩放必须是大于 0 的有限数。', index: 5 }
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
      api.notify?.(`已插入块实例 ${result?.id ?? ''}。`, 'info')
    },
    actionText: '插入块',
    submitText: '插入',
    busyText: '插入中…',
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
    const message = '块实例变换对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const instance = options.instance
  if (instance === null || typeof instance !== 'object') {
    const message = '先选择一个块实例。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const insert = Array.isArray(instance.insert) ? instance.insert : [0, 0, 0]
  const scale = Array.isArray(instance.scale) ? instance.scale : [1, 1, 1]
  const rotation = Number.isFinite(instance.rotation) ? instance.rotation : 0
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_EDIT_DIALOG_ID,
    title: '块实例变换',
    description: `编辑 ${instance.id}${options.definitionName === undefined ? '' : `（${options.definitionName}）`} 的插入点/旋转/缩放。`,
    dialogKind: 'block-edit',
    actionText: '变换块实例',
    hintText: '只改实例变换，定义内部几何不变；旋转绕世界 Z 轴，倾斜/剪切没有文档字段。',
    fields: [
      { key: 'x', label: '插入点 X', param: 'insertX', value: formatPlainNumber(insert[0]) },
      { key: 'y', label: '插入点 Y', param: 'insertY', value: formatPlainNumber(insert[1]) },
      { key: 'z', label: '插入点 Z', param: 'insertZ', value: formatPlainNumber(insert[2]) },
      {
        key: 'rotation',
        label: '旋转角（°）',
        param: 'rotation',
        value: radiansToDegreesText(rotation),
      },
      { key: 'scaleX', label: '缩放 X', param: 'scaleX', value: formatPlainNumber(scale[0]) },
      { key: 'scaleY', label: '缩放 Y', param: 'scaleY', value: formatPlainNumber(scale[1]) },
      { key: 'scaleZ', label: '缩放 Z', param: 'scaleZ', value: formatPlainNumber(scale[2]) },
    ],
    submitText: '保存',
    busyText: '保存中…',
    session: options.session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      { key: 'x', label: '插入点 X', parse: parseCoordinate, hint: '米' },
      { key: 'y', label: '插入点 Y', parse: parseCoordinate, hint: '米' },
      { key: 'z', label: '插入点 Z', parse: parseCoordinate, hint: '米' },
      { key: 'rotation', label: '旋转角', parse: parseCoordinate, hint: '度' },
      { key: 'scaleX', label: '缩放 X', parse: parsePositiveLength, hint: '> 0' },
      { key: 'scaleY', label: '缩放 Y', parse: parsePositiveLength, hint: '> 0' },
      { key: 'scaleZ', label: '缩放 Z', parse: parsePositiveLength, hint: '> 0' },
    ],
    validate: (values) => {
      if (!(values.scaleX > 0 && values.scaleY > 0 && values.scaleZ > 0)) {
        return { message: '缩放三个分量都必须大于 0。', index: 4 }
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
      api.notify?.(`已更新块实例 ${instance.id} 的变换。`, 'info')
    },
    actionText: '变换块实例',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '编辑块定义对话框缺少提交动作。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const definitions = Array.isArray(options.definitions) ? options.definitions : []
  if (definitions.length === 0) {
    const message = '文档里还没有块定义；先用「创建块…」建立一个。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const wanted = typeof options.initialDefinitionId === 'string' ? options.initialDefinitionId : ''
  const initial = definitions.find((definition) => definition.id === wanted) ?? definitions[0]
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_OPEN_DIALOG_ID,
    title: '编辑块定义',
    description: '打开定义后，内部几何会成为临时文档；保存写回定义（一条 undo），取消丢弃改动。',
    dialogKind: 'block-open',
    actionText: '编辑块定义',
    hintText:
      '嵌套定义只读：含嵌套实例的定义暂不支持在块编辑器中编辑，请先编辑内层或炸开嵌套实例。',
    fields: [
      {
        key: 'definitionId',
        label: '块定义',
        param: 'definitionId',
        control: 'select',
        value: initial?.id,
        options: definitions.map((definition) => ({
          value: definition.id,
          label: definition.label ?? `${definition.name}（${definition.id}）`,
        })),
      },
    ],
    submitText: '打开编辑',
    busyText: '打开中…',
    session: options.session,
    requireMethod: 'openBlockDefinition',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [{ key: 'definitionId', label: '块定义', parse: parseBlockSelect }],
    validate: (values) => {
      if (!definitions.some((definition) => definition.id === values.definitionId)) {
        return { message: '请选择一个存在的块定义。', index: 0 }
      }
      return null
    },
    perform: (values) => options.perform(values.definitionId),
    onSuccess: (result) => {
      options.onSuccess?.(result)
      const name = result?.blockEdit?.name ?? ''
      api.notify?.(
        `已进入块编辑${name === '' ? '' : `「${name}」`}；保存后所有实例随动（一条 undo）。`,
        'info',
      )
    },
    actionText: '编辑块定义',
    submitText: '打开编辑',
    busyText: '打开中…',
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
    const message = '先选择一个块定义。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_RENAME_DIALOG_ID,
    title: '重命名块定义',
    description: `块定义 ${definition.id}：修改显示名称（不改变内部几何与实例）。`,
    dialogKind: 'block-rename',
    actionText: '重命名块定义',
    hintText: `当前名称：${definition.name}。名称 1–64 字符、文档内不区分大小写唯一。`,
    fields: [
      { key: 'name', label: '块名', param: 'name', value: definition.name, inputMode: 'text' },
    ],
    submitText: '保存',
    busyText: '保存中…',
    session,
    requireMethod: 'update',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '块名',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
        hint: '1–64 字符',
      },
    ],
    validate: (values) => {
      if (!isValidBlockName(values.name)) {
        return { message: '块名必须是 1–64 字符、非空且不含控制字符。', index: 0 }
      }
      return null
    },
    perform: (values) =>
      values.name === definition.name
        ? { ok: true, unchanged: true }
        : options.perform(values.name),
    onSuccess: (result) => {
      if (result?.unchanged === true) {
        api.notify?.('块名没有改动，未发送请求。', 'info')
        return
      }
      options.onSuccess?.(result)
      api.notify?.(`已重命名块定义 ${definition.id}。`, 'info')
    },
    actionText: '重命名块定义',
    submitText: '保存',
    busyText: '保存中…',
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
    const message = '先选择一个块定义。'
    api?.notify?.(message, 'error')
    return { ok: false, message }
  }
  const instanceCount = Number.isFinite(options.instanceCount) ? options.instanceCount : 0
  const shell = openDialogShell(api, {
    id: GEO_BLOCK_DELETE_DIALOG_ID,
    title: '删除块定义',
    description: `删除块定义「${definition.name}」（${definition.id}）。`,
    dialogKind: 'block-delete',
    actionText: '删除块定义',
    hintText:
      instanceCount > 0
        ? `该定义被 ${instanceCount} 个实例引用：服务端会拒绝删除并列出引用者。先炸开/删除实例后再删定义。`
        : '定义没有被任何实例引用，可以删除；一次删除 = 一条 undo。',
    fields: [],
    submitText: '删除',
    busyText: '删除中…',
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
      api.notify?.(`已删除块定义 ${definition.id}（一条 undo）。`, 'info')
    },
    actionText: '删除块定义',
    submitText: '删除',
    busyText: '删除中…',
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
    title: '曲面拔模角',
    description: options.description ?? '按拉拔方向计算逐面拔模角（只读，不写文档）。',
    dialogKind: 'surface-analysis-draft',
    actionText: '曲面拔模角',
    hintText:
      options.hintText ??
      '拔模角 = 面法向与拉拔方向的夹角：竖直面 0°、同向水平面 +90°、背向 −90°（负值 = 倒扣）。',
    fields: [
      {
        key: 'direction',
        label: '拉拔方向',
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
        label: '竖直/水平容差（°）',
        param: 'toleranceDeg',
        value: options.toleranceDeg ?? '0.5',
      },
    ],
    submitText: '分析',
    busyText: '分析中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'direction',
        label: '拉拔方向',
        parse: (text) => (typeof text === 'string' && text !== '' ? text : undefined),
      },
      {
        key: 'tolerance',
        label: '竖直/水平容差（°）',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '0..90 的度数',
      },
    ],
    validate: (values) => {
      const tolerance = values.tolerance
      if (typeof tolerance !== 'number' || !Number.isFinite(tolerance) || tolerance < 0 || tolerance > 90) {
        return { message: '容差必须是 0..90° 的有限数。', index: 1 }
      }
      return null
    },
    perform: (values) =>
      options.perform({ direction: values.direction, toleranceDeg: values.tolerance }),
    actionText: '曲面拔模角',
    submitText: '分析',
    busyText: '分析中…',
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
    title: '曲面断面',
    description: options.description ?? '按当前工作平面切一刀，求曲面网格的断面（只读）。',
    dialogKind: 'surface-analysis-section',
    actionText: '曲面断面',
    hintText:
      options.hintText ??
      '断面平面 = 当前工作平面沿法向平移 offset（米）；翻转只改法向、不移动平面。' +
      '结果给线段数/总长/闭合环，不写文档。',
    fields: [
      {
        key: 'offset',
        label: '偏移（m）',
        param: 'offset',
        value: String(options.offset ?? 0),
      },
      {
        key: 'flipped',
        label: '翻转保留侧',
        param: 'flipped',
        control: 'select',
        value: options.flipped === true ? 'on' : 'off',
        options: [
          { value: 'off', label: '否（法向一侧）' },
          { value: 'on', label: '是（反向）' },
        ],
      },
    ],
    submitText: '切一刀',
    busyText: '分析中…',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused
  wireForm(api, shell, {
    fields: [
      {
        key: 'offset',
        label: '偏移（m）',
        parse: (text) => {
          if (typeof text !== 'string' || text.trim() === '') return undefined
          const value = Number(text.trim())
          return Number.isFinite(value) ? value : undefined
        },
        hint: '米制小数（±50）',
      },
      {
        key: 'flipped',
        label: '翻转保留侧',
        parse: (text) => text === 'on',
      },
    ],
    validate: (values) => {
      const offset = values.offset
      if (typeof offset !== 'number' || !Number.isFinite(offset)) {
        return { message: '偏移必须是有限数（米）。', index: 0 }
      }
      if (Math.abs(offset) > 50) {
        return { message: '偏移必须在 ±50 m 以内。', index: 0 }
      }
      return null
    },
    perform: (values) => options.perform({ offset: values.offset, flipped: values.flipped === true }),
    actionText: '曲面断面',
    submitText: '切一刀',
    busyText: '分析中…',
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
    title: '移动极点',
    description:
      options.description ??
      `原生控制网 ${String(options.surfaceId ?? '')}：改一个极点并重建未修剪面（SetPole）。`,
    dialogKind: 'surface-control-pole',
    actionText: '移动极点',
    hintText:
      options.hintText ??
      `极点 (u,v) 是 0 基下标；当前范围 u 0..${maxU}、v 0..${maxV}。` +
      '改极点后由原生 sidecar 重建未修剪面，控制网与网格一起更新；不写文档。',
    fields: [
      { key: 'u', label: '极点行 u', param: 'u', value: String(initial.u ?? 0) },
      { key: 'v', label: '极点列 v', param: 'v', value: String(initial.v ?? 0) },
      { key: 'x', label: 'X（m）', param: 'x', value: String(point[0] ?? 0) },
      { key: 'y', label: 'Y（m）', param: 'y', value: String(point[1] ?? 0) },
      { key: 'z', label: 'Z（m）', param: 'z', value: String(point[2] ?? 0) },
    ],
    submitText: '移动',
    busyText: '提交中…',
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
      { key: 'u', label: '极点行 u', parse: parseNumber, hint: '0 基整数' },
      { key: 'v', label: '极点列 v', parse: parseNumber, hint: '0 基整数' },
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
          return { message: `${field} 必须是 0..${max} 的整数。`, index }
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
    actionText: '移动极点',
    submitText: '移动',
    busyText: '提交中…',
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
    title: '另存为',
    description:
      '把当前几何文档另存为服务端数据目录下的 JSON 文件；不改当前文档、不占 undo。',
    dialogKind: 'geo-save-as',
    actionText: '另存为',
    hintText:
      '文件名 1–80 字符，不能包含路径分隔符；没有 .json 后缀会自动补上。' +
      '文件写到服务端数据目录，成功后显示真实绝对路径。',
    fields: [
      {
        key: 'name',
        label: '文件名',
        param: 'name',
        value: typeof options.suggestName === 'string' ? options.suggestName : 'arch-geo',
        inputMode: 'text',
        placeholder: '例如：方案A',
      },
    ],
    submitText: '另存为',
    busyText: '保存中…',
    session: options.session,
    requireMethod: 'saveAs',
  })
  if (shell.failure !== undefined) return shell.failure
  if (shell.focused !== undefined) return shell.focused

  wireForm(api, shell, {
    fields: [
      {
        key: 'name',
        label: '文件名',
        parse: (text) => (typeof text === 'string' ? text.trim() : ''),
      },
    ],
    validate: (values) => {
      if (values.name === '') return { message: '文件名不能为空。', index: 0 }
      if (values.name.length > 80) {
        return { message: '文件名最长 80 个字符。', index: 0 }
      }
      if (values.name === '.' || values.name === '..' || /[\u0000-\u001f\u007f/\\]/.test(values.name)) {
        return { message: '文件名不能包含路径分隔符或控制字符。', index: 0 }
      }
      return null
    },
    perform: (values) => options.session.saveAs(values.name),
    onSuccess: (result) => {
      const path = typeof result?.path === 'string' && result.path !== '' ? result.path : ''
      api.notify?.(
        path === '' ? '几何文档已另存为。' : `几何文档已另存为：${path}`,
        'info',
      )
    },
    actionText: '另存为',
    submitText: '另存为',
    busyText: '保存中…',
  })
  return { ok: true, opened: true }
}
