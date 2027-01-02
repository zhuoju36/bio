/**
 * 三维 CAD 插件的**客户端装配**。
 *
 * 三件事：
 *  1. 主屏 one panel（`bio-plugin-cad3d.viewport`）；
 *  2. 功能区的 129 条 CAD 命令（各 `*-commands.js` + `commands.js`）：
 *     布局（10 个标签页 / 分组 / 顺序）由 `ribbon-layout.js` 统一覆盖，
 *     「注释」页（P217）有尺寸/文字/符号/测量 4 组 7 条命令；
 *     「曲面 → 创建」页（P238）的 6 条按曲线建面命令是主入口；
 *  3. 状态栏常驻项「三维内核 · N 体 · X MB」与「几何 · N 对象」。
 *
 * 另加右栏几何对象面板（`geo-panel.js`）与视口几何覆盖层
 * （`geo-viewport.js`）；几何文档的读写全部经 `geo-session.js` 走
 * `/api/geo/*`（P169 M1a 契约），本插件不碰服务端实现。
 *
 * 内核未就绪（503 / 端点缺失）时：视口仍显示网格背景，命令禁用并给出
 * 原文原因，状态项提供重试入口；**不伪造几何**，也不阻塞整个 profile。
 * 几何文档不可用时同样只禁用几何命令，三维内核状态不受影响。
 */

import { createCad3dCommands } from './commands.js'
import { createGeoBrepCommands } from './geo-brep-commands.js'
import {
  BLOCK_COMMAND_IDS,
  blockCancelEditReason,
  blockCreateReason,
  blockEditDefinitionReason,
  blockEditReason,
  blockExplodeReason,
  blockInsertReason,
  blockSaveEditReason,
  createGeoBlockCommands,
} from './geo-block-commands.js'
import { BREP_DISPLAY_LABELS, createGeoBrepSession } from './geo-brep-session.js'
import { createGeoAnnotationCommands } from './geo-annotation-commands.js'
import {
  annotationStatusText,
  createAnnotationMeasurementState,
  isAnnotationKind,
  measurementFromPointRefs,
  resolveAnnotation,
} from './geo-annotation.js'
import { createGeoCommands } from './geo-commands.js'
import {
  createGeoCommandSelection,
  selectionPlanCandidateReason,
} from './geo-command-session.js'
import { createGeoDrawCommands } from './geo-draw-commands.js'
import { createGeoDrawController } from './geo-draw.js'
import {
  buildIntersectionPointPayloads,
  buildJoinScriptActions,
  buildProjectPointPayload,
  createGeoLayerCommands,
  createGeoMeshCommands,
  createGeoPickController,
  curveEditUnavailableReason,
  findCoincidentPoint,
  joinPolylines,
  joinUnavailableReason,
  meshJoinSelectionReason,
  meshSelectionReason,
  meshTrimSelectionReason,
  nurbsInfoTarget,
  nurbsKnotEditTarget,
  nurbsWeightTarget,
  projectToCurveTarget,
  selectedCurveObjects,
  selectedMeshObjects,
  selectedMeshesInDocumentOrder,
  selectedObject,
  selectedObjectIds,
  selectedObjects,
} from './geo-commands.js'
import { createGeoControlPointCommands } from './geo-controlpoint-commands.js'
import {
  controlNetSegments,
  controlPointDragSpec,
  controlPointFocus,
  controlPointFocusObjectIds,
  controlPointGroups,
  controlPointPanelInfoFromState,
  createControlPointState,
  deleteControlPointSpec,
  formatControlPointFocusText,
  formatControlPointState,
  insertControlPointSpec,
  groupPositions,
} from './geo-controlpoints.js'
import {
  CONTROL_POINT_NUDGE_STEP,
  controlPointCentroid,
  controlPointMoveSpec,
  controlPointNudgeDelta,
  controlPointSelectionKey,
  controlPointSelectionText,
  controlPointTransformSpec,
  deleteControlPointsSpec,
  looksLikeControlPointCoordinates,
  normalizeControlPointSelectionSet,
  parseControlPointMoveInput,
  parseControlPointNudgeStep,
  resolveControlPointEntry,
} from './geo-controlpoint-edit.js'
import {
  CPLANE_PRESETS,
  WORLD_CPLANE,
  cplaneDetailText,
  cplaneLabel,
  cplaneStatusText,
  normalizeCPlane,
} from './geo-cplane.js'
import { createGeoCPlaneCommands } from './geo-cplane-commands.js'
import {
  cplaneGridStatusText,
  readCPlaneGridEnabled,
  writeCPlaneGridEnabled,
} from './geo-cplane-grid.js'
import { createCPlanePointPicker, cplanePickHint } from './geo-cplane-pick.js'
import {
  deleteCPlane,
  findCPlane,
  listCPlanes,
  loadCPlane,
  renameCPlane,
  resolveCPlaneStorage,
  saveCPlane,
} from './geo-cplane-store.js'
import {
  COMMANDLINE_ALIASES,
  COMMANDLINE_COMPLETION_LIMIT,
  commandLineRepeatEmptyHint,
  createCommandHistory,
  createCompletionState,
  createRepeatState,
  formatCommandHelp,
  rankCommandCandidates,
} from './geo-commandline.js'
import { COMMAND_DOCK_STYLES } from './geo-commandline-dock.js'
import {
  CAD3D_COMMAND_PROVIDER_ID,
  createCad3dCommandProvider,
} from './command-provider.js'
import {
  deleteCommandAlias,
  listCommandAliases,
  mergeCommandAliases,
  resolveCommandAliasStorage,
  setCommandAlias,
} from './geo-commandaliases.js'
import {
  CLIPBOARD_SHORTCUT_COMMAND_IDS,
  clipboardShortcutAction,
  createGeoClipboardCommands,
  shortcutBlockedReason,
} from './geo-clipboard-commands.js'
import {
  clipboardCreateSpecs,
  collectClipboard,
  createClipboardStore,
  remapClipboard,
} from './geo-clipboard.js'
import {
  commandFamilyOf,
  formatOptionFamilyHelp,
  formatOptionsIndex,
  parseCommandInput,
} from './geo-commandoptions.js'
import { createGeoEditCommands, transformSelectionReason } from './geo-edit-commands.js'
import {
  createGeoGroupCommands,
  createGeoSelectionSetCommands,
  documentGroupList,
  expandSelectionByGroup,
  findSelectionSet,
  groupActionForSelection,
  groupMembers,
  groupNamesInDocument,
  groupNamesOf,
  groupOf,
  groupSelectionReason,
  migrateLegacyGroupsPlan,
  renameGroupStylesForCopy,
  selectGroupReason,
  selectionSetActionForSelection,
  selectionSetRows,
  ungroupPlan,
  ungroupSelectionReason,
} from './geo-groups.js'
import { createGeoMirrorArrayCommands } from './geo-mirror-array-commands.js'
import {
  buildArrayCopy,
  buildMirrorCopy,
  buildMirrorPatches,
  rectangularArrayTransforms,
  resolveMirrorPlane,
  ringArrayTransforms,
} from './geo-mirror-array.js'
import {
  GEO_DIALOG_STYLES,
  openAnnotationDimensionDialog,
  openAnnotationLeaderDialog,
  openAnnotationLevelDialog,
  openAnnotationTextDialog,
  openAssignLayerDialog,
  openBlockCreateDialog,
  openBlockDefinitionEditDialog,
  openBlockDeleteDialog,
  openBlockEditDialog,
  openBlockInsertDialog,
  openBlockRenameDialog,
  openCircleDialog,
  openCPlaneManageDialog,
  openCPlaneSaveDialog,
  openCurveSplitDialog,
  openCurveTrimDialog,
  openTypedCurveEditDialog,
  openDeleteLayerDialog,
  openEllipseDialog,
  openExtrudeSurfaceDialog,
  openGeoAiToolsDialog,
  openGroupDialog,
  openGeoScriptDialog,
  openGroupRenameDialog,
  openLayerEditDialog,
  openLayerNewDialog,
  openMeshBooleanDialog,
  openMeshExportDialog,
  openMeshQuadRemeshDialog,
  openMeshRemeshDialog,
  openMeshSimplifyDialog,
  openNamedViewManageDialog,
  openNamedViewSaveDialog,
  openNurbsDialog,
  openNurbsKnotInsertDialog,
  openNurbsKnotRemoveDialog,
  openNurbsWeightDialog,
  openRevolveSurfaceDialog,
  openSaveAsDialog,
  openSectionDialog,
  openSelectFilterDialog,
  openSelectionSetRenameDialog,
  openSelectionSetRestoreDialog,
  openSelectionSetSaveDialog,
  openSnapSettingsDialog,
  openControlPoleDialog,
  openSurfaceDraftDialog,
  openSurfaceSectionDialog,
  openSurfaceEdgeDialog,
  openSurfaceBlendEdgeDialog,
  openSurfaceBlendSurfaceDialog,
  openSurfaceFilletEdgeDialog,
  openSurfaceJoinDialog,
  openSurfaceMatchDialog,
  openSurfaceTrimCurveDialog,
  openSurfaceTrimDialog,
} from './geo-dialogs.js'
import {
  createSelectionFilters,
  filterIds,
  formatFilterDetail,
  formatFilterState,
  isFilterDefault,
  objectMatchesFilter,
} from './geo-filter.js'
import { createGeoSelectCommands } from './geo-select-commands.js'
import {
  createVisibilityState,
  hiddenObjectIds,
  hidePatches,
  isolatePatches,
  showAllPatches,
  showSelectedPatches,
} from './geo-visibility.js'
import {
  MESH_SUB_MODES,
  MESH_SUB_MODE_LABELS,
  collectMeshEditTarget,
  createSubSelection,
  formatSubSelectionState,
  meshFaceFromTriangle,
  normalizeSubMode,
  subSelectionObjectKinds,
} from './geo-subobject.js'
import {
  applyFaceColors,
  buildExtractedPolySurfacePayload,
  buildSplitPolySurfacePayload,
  buildPolyEdgeSelectors,
  checkPolySurfaceRebuild,
  collectPolySurfaceSelectionTarget,
  splitFaceGroupsByEdges,
  splitFaceGroupsByFace,
} from './geo-polysurface-subobject.js'
import {
  blockDefinitionInstanceCount,
  blockDefinitionsIn,
  blockInstanceTransform,
  blockInstancesIn,
  buildDrawData,
  collectBounds,
  currentLayer,
  describeObject,
  decodeMeshGeometry,
  findBlockDefinition,
  findObject,
  formatArea,
  formatNumber,
  formatVolume,
  isArchDocument,
  isBlockDefinition,
  isBlockInstance,
  layerRows,
  meshAreaOf,
  meshAverageEdgeLength,
  meshBoundsOf,
  meshVolumeOf,
  sampleCurveObject,
  selectionSummary,
} from './geo-model.js'
import { curvePrimitive } from './geo-curve-primitive.js'
import { polyTopologyFromMesh } from './geo-mesh-poly.js'
import {
  extractPolyMeshState,
  polyMeshExplodePlan,
  polyMeshExtrudePatch,
  polyMeshJoinPlan,
  polyMeshMergeFacesPatch,
  polyMeshTransformPatch,
  polyMeshUnweldPatch,
  polyMeshWeldPatch,
} from './geo-mesh-poly-edit.js'
import {
  polyMeshCollapseEdgePatch,
  polyMeshKnifeCutPatch,
  polyMeshLoopCutPatch,
  polyMeshSplitFacePatch,
} from './geo-mesh-poly-m3.js'
import { GEO_BROWSER_STYLES, createGeoBrowserPanel } from './geo-browser.js'
import { GEO_PANEL_STYLES, createGeoObjectsPanel } from './geo-panel.js'
import { threeDmImportSummary, threeDmWarningMessage } from './geo-3dm.js'
import { createCadClientTools } from './geo-ai-client-tools.js'
import { formatNurbsCurveInfo } from './geo-nurbs.js'
import { nurbsKnotCounts, nurbsKnotSignature, planNurbsKnotEdit } from './geo-knot.js'
import { createGeoCurveSession } from './geo-curve-session.js'
import {
  analyticDivision,
  buildTypedJoinScriptActions,
  isAnalyticCurveObject,
  isKernelCurveObject,
  joinTypedCurves,
  nearestOnAnalyticCurve,
} from './geo-curve-edit.js'
import { curveShapeOf, reverseCurveShape } from './geo-typed-curve.js'
import {
  CURVE_PROMPT_KINDS,
  CURVE_PROMPT_LABELS,
  createGeoCurvePromptSession,
} from './geo-curve-prompt.js'
import {
  MESH_CURVATURE_LABELS,
  MESH_EDIT_LABELS,
  createGeoMeshSession,
} from './geo-mesh-session.js'
import { meshSubObjectDeletionPlan } from './geo-mesh-subobject-edit.js'
import {
  MESH_PROMPT_LABELS,
  createGeoMeshPromptSession,
  normalizeMeshExportName,
} from './geo-mesh-prompt.js'
import { createGeoSdfCommands } from './geo-sdf-commands.js'
import { openSdfSelectDialog } from './geo-sdf-dialogs.js'
import { formatSdfPreviewInfo } from './geo-sdf-model.js'
import { createGeoSdfSession } from './geo-sdf-session.js'
import {
  displayModeLabel,
  formatDisplayState,
  nextDisplayMode,
  normalizeDisplayMode,
} from './geo-display.js'
import {
  createSectionState,
  formatSectionState,
  sectionOffsetLimits,
  sectionPlaneFromCPlane,
} from './geo-section.js'
import { selectableObjectIds } from './geo-select.js'
import { createSnapSettings, snapLabel } from './geo-snap.js'
import { createGeoSession } from './geo-session.js'
import {
  SURFACE_EDIT_LABELS,
  SURFACE_EDGE_MAX,
  SURFACE_EDGE_MIN,
  SURFACE_EDGE_SRF_COMMAND_ID,
  SURFACE_EXTEND_COMMAND_ID,
  SURFACE_OFFSET_SRF_COMMAND_ID,
  SURFACE_SHELL_COMMAND_ID,
  SURFACE_SWEEP2_COMMAND_ID,
  buildEdgeSurfacePayload,
  buildFlipPatch,
  buildJoinPayload,
  buildMatchSurfacePatch,
  buildNetworkSurfacePayload,
  buildOffsetSurfacePayload,
  buildPolySurfacePayload,
  buildSewPayload,
  buildShellSurfacePayload,
  buildTrimCurvePayload,
  createGeoSurfaceCommands,
  createGeoSurfaceCreateCommands,
  extendExtrudeSurfacePatch,
  extendNurbsSurfacePatch,
  matchSurfaceReport,
  resolveEdgeSurfaceSpec,
  resolveNetworkSurfaceSpec,
  resolveSurfaceMatchSpec,
  resolveSweep2Spec,
  suggestMatchSides,
  resolveTrimCutterPolygons,
  selectedSurfaceObjects,
  SURFACE_CREATE_COMMAND_IDS,
  surfaceEditReason,
  surfaceEdgeReason,
  surfaceEdgeSelection,
  surfaceHistoryReason,
  surfaceHistorySelection,
  surfaceBlendReason,
  surfaceMatchReason,
  surfaceMatchSelection,
  surfaceNetworkReason,
  surfacePolyBlendReason,
  surfacePolyFilletReason,
  surfacePolySurfaceReason,
  surfacePolyUntrimReason,
  trimPlaneOf,
} from './geo-surface-commands.js'
import { createGeoSurfaceSession } from './geo-surface-session.js'
import { createGeoSurfacePromptSession } from './geo-surface-prompt.js'
import { createGeoTransformPromptSession } from './geo-transform-prompt.js'
import { createGeoBrepPromptSession } from './geo-brep-prompt.js'
import { createGeoAnnotationPromptSession } from './geo-annotation-prompt.js'
import { createGeoExtraPromptSession } from './geo-extra-prompt.js'
import {
  SURFACE_ANALYSIS_LABELS,
  SURFACE_DRAFT_DIRECTION_LABELS,
  SURFACE_DRAFT_DIRECTION_TOKENS,
  buildSurfaceAnalysisRequest,
  createGeoSurfaceAnalysisCommands,
  describeSurfaceAnalysis,
  surfaceAnalysisOverlay,
  surfaceAnalysisReason,
  surfaceAnalysisTarget,
  surfaceSectionPlane,
} from './geo-surface-analysis.js'
import {
  buildDefaultControlNetSpec,
  controlNetReason,
  controlNetSummary,
  createControlNetSession,
  describeControlNetState,
  untrimmedFaceSummary,
} from './geo-control-net.js'
import {
  createGeoControlNetCommands,
  resolveControlNetSpec,
} from './geo-control-net-commands.js'
import {
  DEFAULT_NURBS_SURFACE_POLES,
  NURBS_SURFACE_COMMAND_IDS,
  buildDefaultNurbsSurfaceFields,
  isNurbsSurfaceObject,
  movedPoles,
  nurbsSurfaceEditReason,
  nurbsSurfaceNativeSpec,
  nurbsSurfacePoles,
  nurbsSurfaceSummary,
  normalizePoleSelection,
  poleSelectionText,
  selectPole,
} from './geo-nurbs-surface.js'
import { createGeoNurbsSurfaceCommands } from './geo-nurbs-surface-commands.js'
import { createGeoGumballCommands } from './geo-gumball-commands.js'
import {
  createGumballState,
  formatGumballState,
  readGumballEnabled,
  resolveGumballStorage,
  writeGumballEnabled,
} from './geo-gumball-state.js'
import { createGeoNamedViewCommands, createGeoViewCommands } from './geo-view-commands.js'
import {
  camerasMatch,
  deleteView,
  findView,
  listViews,
  loadView,
  renameView,
  resolveViewStorage,
  saveView,
} from './geo-view-store.js'
import { GEO_VIEWPORT_STYLES, createGeoViewportOverlay } from './geo-viewport.js'
import {
  BREP_TESSELLATE_DEFAULTS,
  createBrepTessellationScheduler,
} from './geo-brep-tessellation.js'
import { formatZebraState } from './geo-zebra.js'
import { CAD_RIBBON_TABS, applyCadRibbonLayout } from './ribbon-layout.js'
import {
  BIO_SELECTION_SERVICE_ID,
  createSelectionService,
} from './selection-service.js'
import { createSolidSession } from './session.js'
import {
  buildCopyPayload,
  buildTransformPatches,
  describeTransform,
  normalizeTransformOp,
  selectionCenter,
} from './geo-transform.js'
import {
  formatKernelStatusText,
  kernelCapabilitySummary,
  kernelStatusTone,
} from './solid-api.js'
import { createSolidViewportPanel } from './viewport.js'
import { localizeCommandTitle, t } from './i18n.js'

/** 只使用 token 的样式；经宿主 `api.injectStylesOnce` 注入一次。 */
const STYLES = `
.bio-cad3d-viewport {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bio-bg);
}
.bio-cad3d-canvas {
  display: block;
  width: 100%;
  height: 100%;
  outline: none;
  touch-action: none;
}
.bio-cad3d-notice {
  position: absolute;
  /* 左上角 14px 起是 92px 的坐标轴 gizmo（P294）：提示条从它右边开始，
     避免两个浮层叠在一起；没有内核时这里是唯一的文字说明。 */
  left: 118px;
  top: 14px;
  max-width: calc(100% - 132px);
  padding: var(--bio-space-2) var(--bio-space-3);
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-muted);
  font: 11px/1.6 ui-sans-serif, system-ui, sans-serif;
  pointer-events: none;
  z-index: 2;
}
.bio-cad3d-notice[hidden] {
  display: none;
}
.bio-cad3d-file {
  display: none;
}
/* 命令行（M7）：键盘唤起后贴视口底部，等宽字体让问号列表的别名列对齐。 */
.bio-cad3d-commandline {
  position: absolute;
  left: var(--bio-space-3);
  right: var(--bio-space-3);
  bottom: var(--bio-space-3);
  z-index: 6;
  display: flex;
  flex-direction: column;
  gap: var(--bio-space-1);
  padding: var(--bio-space-1) var(--bio-space-2);
  border: 1px solid var(--bio-accent);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  color: var(--bio-text);
  box-shadow: 0 4px 18px var(--bio-shadow);
}
.bio-cad3d-commandline[hidden] {
  display: none;
}
.bio-cad3d-commandline-output {
  max-height: 40vh;
  overflow: auto;
  margin: 0;
  color: var(--bio-muted);
  font: var(--bio-font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
  white-space: pre;
}
.bio-cad3d-commandline-output[hidden] {
  display: none;
}
.bio-cad3d-commandline-input {
  width: 100%;
  border: none;
  outline: none;
  background: transparent;
  color: var(--bio-text);
  font: var(--bio-font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
/* 补全下拉（P199）：绝对定位在输入条**上方**，不参与文档流，视口画布不位移。
   8 条上限由纯状态机保证，这里只兜底高度；颜色/间距全部走 token。 */
.bio-cad3d-commandline-completion {
  position: absolute;
  left: 0;
  right: 0;
  bottom: calc(100% + var(--bio-space-1));
  z-index: 7;
  max-height: 40vh;
  overflow: auto;
  padding: var(--bio-space-0) 0;
  border: 1px solid var(--bio-line);
  border-radius: var(--bio-radius-sm);
  background: var(--bio-panel);
  box-shadow: 0 4px 18px var(--bio-shadow);
  font: var(--bio-font-xs) / 1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
}
.bio-cad3d-commandline-completion[hidden] {
  display: none;
}
.bio-cad3d-commandline-choice {
  display: flex;
  align-items: baseline;
  gap: var(--bio-space-2);
  padding: var(--bio-space-0) var(--bio-space-2);
  cursor: pointer;
  white-space: nowrap;
}
.bio-cad3d-commandline-choice:hover {
  background: var(--bio-hover);
}
.bio-cad3d-commandline-choice[aria-selected="true"] {
  background: var(--bio-sel);
}
.bio-cad3d-commandline-choice-alias {
  color: var(--bio-accent-text);
}
.bio-cad3d-commandline-choice-id {
  color: var(--bio-muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
.bio-cad3d-commandline-choice-title {
  color: var(--bio-text);
  overflow: hidden;
  text-overflow: ellipsis;
}
`

/** 读当前已选中的文件；没有文件时返回 null（不弹选择框）。 */
async function readSelectedFile(input) {
  if (input === null || input === undefined || !input.files) return null
  const file = input.files[0] ? input.files[0] : null
  if (file === null) return null
  try {
    const dataBase64 = await readFileAsBase64(file)
    return { name: file.name, dataBase64 }
  } catch (error) {
    return { name: file.name, error }
  } finally {
    // 清空 value：否则下一次选同一个文件不会触发 change。
    input.value = ''
  }
}

/**
 * 选一个 STEP 文件。
 *
 * `<input type=file>` 是**常驻**的隐藏元素（不是每次命令临时创建）：
 *  - 真机上命令触发系统文件选择框；
 *  - 真机验收可以先 `setInputFiles` 再点命令：已有文件时**直接导入**，
 *    不依赖 headless 下 file chooser 的 cancel 行为。若没有预先选文件，
 *    才 `click()` 打开选择框并等 change/cancel。
 */
function pickFile(doc, input) {
  if (doc === null || input === null) {
    return Promise.resolve({ error: new Error('当前环境没有文件选择能力') })
  }
  return new Promise((resolve) => {
    const finish = (value) => resolve(value)
    const onChange = () => {
      input.removeEventListener('cancel', onCancel)
      void readSelectedFile(input).then(finish)
    }
    const onCancel = () => {
      input.removeEventListener('change', onChange)
      finish(null)
    }
    input.addEventListener('change', onChange, { once: true })
    input.addEventListener('cancel', onCancel, { once: true })
    input.click()
  })
}

/** `File` → 纯 base64（去掉 data URL 前缀）。 */
function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : ''
      const comma = result.indexOf(',')
      resolve(comma >= 0 ? result.slice(comma + 1) : result)
    }
    reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

/**
 * 导出成功提示的合规后缀（P224）。
 *
 * 只往**成功**提示追加：失败提示必须保留服务端/网络原文，不能混进一句
 * "仅供参考"让用户分不清文件到底有没有生成。导出行为与文件字节不受影响。
 */
/** 导出提示的法律声明；函数以便语言切换后现算（不在模块加载时冻结）。 */
function exportLegalNotice() {
  return t('cad3d.index.exported-files-are-for-design-reference-only')
}

/** 浏览器下载（base64 或纯文本）；调用方负责把失败原文显示出来。 */
function downloadFile(doc, fileName, { dataBase64, text, mime }) {
  let blob
  if (typeof dataBase64 === 'string' && dataBase64 !== '') {
    const binary = atob(dataBase64)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
    blob = new Blob([bytes], { type: typeof mime === 'string' && mime !== '' ? mime : 'application/step' })
  } else {
    blob = new Blob([typeof text === 'string' ? text : ''], { type: 'text/plain' })
  }
  const url = URL.createObjectURL(blob)
  const anchor = doc.createElement('a')
  anchor.href = url
  anchor.download = fileName
  anchor.rel = 'noopener'
  doc.body.append(anchor)
  anchor.click()
  anchor.remove()
  // 立刻 revoke 会让部分浏览器来不及开始下载；1 s 足够且不留泄漏。
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/**
 * 命令行输入条（M7/P199）。
 *
 * 为什么是视口内的浮层而不是独立面板：命令行的价值是“随时唤出、不抢空间”，
 * 挂在视口 root 里让位置随视口面板走，不需要在宿主布局里加一个 slot。
 *
 * 交互口径与 Rhino 一致：
 *  - 反引号 / 冒号唤起，Esc 关闭，Enter 执行；
 *  - 输入时在输入框上方显示补全下拉（最多 8 条）：↑/↓ 选择、Tab 补全、
 *    Enter 执行选中项、鼠标点击执行；Esc 先关下拉、再按一次才关命令行；
 *  - 输入框为空时 Enter 重复上一次**成功执行**的命令（Rhino 的空格/Enter 习惯）；
 *  - ↑/↓ 在下拉关闭时翻历史（只翻本次会话，不落盘）；
 *  - `?` 列命令、`?co` 按前缀过滤；选项解析在 `geo-commandoptions.js`；
 *  - 执行成功即关闭，把键盘还给视口；未知/禁用/列表留在打开状态让用户改。
 *
 * `run` / `complete` 由 `index.js` 注入（执行已注册命令、按注册表算候选），
 * 本函数不 import 命令层，补全状态机与重复状态都是纯函数。
 *
 * @param {Document} doc
 * @param {{
 *   run?: (text:string) => {ok:boolean, output?:string, close?:boolean, executed?:boolean},
 *   complete?: (text:string) => Array<{id:string, title:string, aliases:string[], label:string}>,
 * }} [options]
 */
function createGeoCommandLine(doc, options = {}) {
  const run =
    typeof options.run === 'function'
      ? options.run
      : () => ({ ok: true, output: '', close: true, executed: true })
  const complete = typeof options.complete === 'function' ? options.complete : () => []
  const history = createCommandHistory()
  const repeat = createRepeatState()
  const completion = createCompletionState({ limit: COMMANDLINE_COMPLETION_LIMIT })
  /** 用户是否用 ↑/↓/Tab 明确选过候选：Enter 时优先执行它而不是按文本解析。 */
  let choicePending = false
  /** 中文输入法组合期间：不更新下拉、不把 Enter 当成执行。 */
  let composing = false

  const element = doc.createElement('div')
  element.className = 'bio-cad3d-commandline'
  // 容器与输入框分开标记：验收脚本按 `cad3d-commandline` 找的是**可输入**元素。
  element.setAttribute('data-role', 'cad3d-commandline-bar')
  element.hidden = true

  const output = doc.createElement('div')
  output.className = 'bio-cad3d-commandline-output'
  output.setAttribute('role', 'status')
  output.hidden = true

  // 下拉绝对定位在输入条上方：加/删候选不会让输入框或画布位移。
  const list = doc.createElement('div')
  list.className = 'bio-cad3d-commandline-completion'
  list.setAttribute('data-role', 'cad3d-commandline-completion')
  list.setAttribute('role', 'listbox')
  list.setAttribute('aria-label', t('cad3d.index.command-candidates'))
  list.hidden = true

  const input = doc.createElement('input')
  input.type = 'text'
  input.className = 'bio-cad3d-commandline-input'
  input.setAttribute('data-role', 'cad3d-commandline')
  input.setAttribute('aria-label', t('cad3d.index.command-line'))
  input.placeholder = t('cad3d.index.type-a-command-for-the-list')
  input.autocomplete = 'off'
  input.spellcheck = false
  element.append(output, list, input)

  function setOutput(text) {
    const value = typeof text === 'string' ? text : ''
    output.textContent = value
    output.hidden = value === ''
  }

  function isOpen() {
    return element.hidden !== true
  }

  function dropdownState() {
    const snapshot = completion.snapshot()
    return {
      open: isOpen() && snapshot.active,
      active: snapshot.active,
      count: snapshot.rows.length,
      index: snapshot.index,
      selected: snapshot.active ? snapshot.rows[snapshot.index] ?? null : null,
      items: snapshot.rows,
    }
  }

  function renderCompletion() {
    const snapshot = completion.snapshot()
    list.replaceChildren()
    if (!snapshot.active) {
      list.hidden = true
      list.dataset.count = '0'
      return
    }
    snapshot.rows.forEach((row, index) => {
      const choice = doc.createElement('div')
      choice.className = 'bio-cad3d-commandline-choice'
      choice.setAttribute('data-role', 'cad3d-commandline-choice')
      choice.setAttribute('data-command-id', row.id)
      choice.setAttribute('data-alias', row.label)
      choice.setAttribute('role', 'option')
      choice.setAttribute('aria-selected', index === snapshot.index ? 'true' : 'false')
      const alias = doc.createElement('span')
      alias.className = 'bio-cad3d-commandline-choice-alias'
      // 没有别名时留一个占位符：三列对齐，用户能一眼看出“这条只能打 id”。
      alias.textContent = row.aliases.length > 0 ? row.label : '—'
      const id = doc.createElement('span')
      id.className = 'bio-cad3d-commandline-choice-id'
      id.textContent = row.id
      const title = doc.createElement('span')
      title.className = 'bio-cad3d-commandline-choice-title'
      title.textContent = row.title
      choice.append(alias, id, title)
      choice.addEventListener('mousedown', (event) => {
        event.preventDefault()
        executeRow(row)
      })
      list.append(choice)
    })
    list.hidden = false
    list.dataset.count = String(snapshot.rows.length)
  }

  function clearCompletion() {
    completion.clear()
    choicePending = false
    renderCompletion()
  }

  /** 按当前输入重算候选；输入为空或已经在写选项（有空格/`?`）时收起下拉。 */
  function refreshCompletion() {
    if (composing) return
    const value = input.value
    const trimmed = value.trim()
    if (trimmed === '' || trimmed.startsWith('?')) {
      clearCompletion()
      return
    }
    let rows = []
    try {
      rows = complete(value)
    } catch {
      // 候选算错不应该让输入框失效：退化成没有下拉，用户仍可手打命令。
      rows = []
    }
    completion.set(Array.isArray(rows) ? rows : [])
    choicePending = false
    renderCompletion()
  }

  function open() {
    element.hidden = false
    setOutput('')
    input.value = ''
    history.reset()
    clearCompletion()
    try {
      input.focus({ preventScroll: true })
    } catch {
      input.focus()
    }
    return true
  }

  function close() {
    element.hidden = true
    setOutput('')
    input.value = ''
    clearCompletion()
    input.blur()
    return true
  }

  /**
   * 执行一条结果并收尾：成功且真正执行过才记入“重复上一命令”，未知/帮助/
   * 解析失败不覆盖上一条（Rhino 同样不会把失败命令当成上一条）。
   */
  function finish(result, text) {
    const outcome = result ?? { ok: true, output: '', close: true, executed: true }
    if (outcome.ok === true && outcome.executed === true) repeat.mark(text)
    input.value = ''
    clearCompletion()
    setOutput(outcome.output)
    if (outcome.close === true) {
      close()
    } else {
      input.focus()
    }
    return outcome
  }

  function executeRow(row) {
    const text = typeof row.label === 'string' && row.label !== '' ? row.label : row.id
    const result = run(row.id)
    history.push(text)
    return finish(result, text)
  }

  /** 执行当前输入；空输入重复上一命令，选中的候选优先于文本解析。 */
  function submit() {
    const raw = input.value
    const value = raw.trim()
    if (value === '') {
      const last = repeat.resolve('')
      if (last === null) {
        setOutput(commandLineRepeatEmptyHint())
        input.focus()
        return {
          ok: false,
          output: commandLineRepeatEmptyHint(),
          close: false,
          executed: false,
        }
      }
      history.push(last)
      return finish(run(last), last)
    }
    if (choicePending && completion.current() !== null) {
      return executeRow(completion.current())
    }
    history.push(value)
    return finish(run(value), value)
  }

  function onInput() {
    if (composing) return
    choicePending = false
    refreshCompletion()
  }

  function onCompositionStart() {
    composing = true
    clearCompletion()
  }

  function onCompositionEnd() {
    composing = false
    refreshCompletion()
  }

  function onInputKeyDown(event) {
    // 中文输入法组合中：Enter 是选词，不是执行；Esc 交给输入法取消候选。
    if (event.isComposing === true || composing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      event.stopPropagation()
      submit()
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      // 先关下拉、命令行保持打开；下拉已经收起时 Esc 才关命令行。
      if (completion.isActive()) {
        clearCompletion()
        return
      }
      close()
      return
    }
    if (event.key === 'Tab') {
      if (!completion.isActive()) {
        event.preventDefault()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const row = completion.current()
      if (row === null) return
      input.value = row.label !== '' ? row.label : row.id
      refreshCompletion()
      choicePending = true
      try {
        input.setSelectionRange(input.value.length, input.value.length)
      } catch {
        // 某些环境不支持 setSelectionRange；光标位置不影响补全。
      }
      return
    }
    if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      event.stopPropagation()
      if (completion.isActive()) {
        completion.move(event.key === 'ArrowUp' ? -1 : 1)
        choicePending = true
        renderCompletion()
        return
      }
      const value = event.key === 'ArrowUp' ? history.previous() : history.next()
      input.value = value ?? ''
      clearCompletion()
    }
  }

  /** 焦点在输入框/下拉/contenteditable 时不抢快捷键（对话框里的冒号是正文）。 */
  function isEditableTarget(target) {
    if (target === null || typeof target !== 'object') return false
    const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return true
    return target.isContentEditable === true
  }

  function onDocumentKeyDown(event) {
    if (event.defaultPrevented === true) return
    if (event.ctrlKey === true || event.metaKey === true || event.altKey === true) return
    if (event.key !== '\u0060' && event.key !== ':') return
    if (element.contains(event.target)) return
    if (isEditableTarget(event.target)) return
    event.preventDefault()
    event.stopPropagation()
    open()
  }

  input.addEventListener('keydown', onInputKeyDown)
  input.addEventListener('input', onInput)
  input.addEventListener('compositionstart', onCompositionStart)
  input.addEventListener('compositionend', onCompositionEnd)
  // 点画布/面板时只收起下拉，命令行本身保持打开（Rhino 也不因失焦关命令栏）。
  input.addEventListener('blur', () => {
    if (completion.isActive()) clearCompletion()
  })
  doc.addEventListener('keydown', onDocumentKeyDown)

  return {
    element,
    input,
    /** 挂到当前视口 root；面板重挂时重复调用即可（不重建 DOM）。 */
    attach(parent) {
      if (parent === null || parent === undefined) return false
      if (element.parentElement === parent) return true
      parent.append(element)
      return true
    },
    open,
    close,
    isOpen,
    submit,
    history: () => history.entries(),
    /** 验收/调试：当前下拉的行、选中项与显隐（P199）。 */
    dropdown: dropdownState,
    /** 验收/调试：上一次成功执行、空 Enter 会重复的命令文本。 */
    lastCommand: () => repeat.last(),
    /** C4：功能区按钮不经过命令栏，index 在每个命令 run 前把 id 记成“上一命令”。 */
    markLastCommand: (text) => repeat.mark(typeof text === 'string' ? text : ''),
    /** C4：视口 Space 重复上一命令（旧宿主的浮层命令行也能重复）。 */
    repeatLastCommand() {
      const last = repeat.last()
      if (last === null || last === '') {
        setOutput(commandLineRepeatEmptyHint())
        return {
          ok: false,
          output: commandLineRepeatEmptyHint(),
          close: false,
          executed: false,
        }
      }
      history.push(last)
      return finish(run(last), last)
    },
    dispose() {
      doc.removeEventListener('keydown', onDocumentKeyDown)
      input.removeEventListener('keydown', onInputKeyDown)
      input.removeEventListener('input', onInput)
      input.removeEventListener('compositionstart', onCompositionStart)
      input.removeEventListener('compositionend', onCompositionEnd)
      element.remove()
    },
  }
}

export default {
  id: 'bio-plugin-cad3d',
  apply(api) {
    // Phase 6：三维视口薄插件是**可选**能力声明。CAD3D 本轮仍自建视口并直接
    // import 内核库（见 docs/viewport-provider-architecture.md §6），所以薄插件
    // 缺席不影响视口；只明确提示 profile 没有声明 viewport3d，不静默降级。
    if (Array.isArray(api?.profile?.plugins) && !api.profile.plugins.includes('bio-plugin-viewport')) {
      const message =
        '未装配三维视口薄插件（bio-plugin-viewport）：CAD3D 视口使用库直连回退，viewport3d 能力未声明。'
      console.warn(`[bio-plugin-cad3d] ${message}`)
      api.notify?.(message, 'warn')
    }
    // 客户端模块只在浏览器里装载；`document` 仍用 typeof 判一次，避免 SSR /
    // 单测误 import 时在顶层ReferenceError。
    const doc = typeof globalThis.document === 'undefined' ? null : globalThis.document
    const notify = (message, kind = 'error') => api.notify?.(message, kind)

    const session = createSolidSession({ notify })
    /** 几何文档会话：/api/geo/* 的客户端状态 + 选择（面板/视口/命令共享）。 */
    const geoSession = createGeoSession({ notify })

    /* ── 选择服务 `bio.selection.v1`（生产者侧）───────────────────
     *
     * 三维有两条选择通道：几何对象（geoSession.selectedIds）与实体/B-Rep 面
     * （solidSession.selectedBodyIds / selectedFaceIds）。服务只读两份会话，
     * 由两个 subscribe 驱动；服务内部把通知合并到一次微任务，避免"先清几何
     * 选择、再写实体选择"时向 AI 推一帧中间状态。
     *
     * 旧宿主没有 `api.services`：notify 一次可读降级，不发布空壳，也不订阅
     * 两个会话（没有消费者，订阅只是白跑）。
     */
    const selectionService = createSelectionService({
      getGeoState: () => geoSession.getState(),
      getSolidState: () => session.getState(),
    })
    let revokeSelectionService = null
    let unsubscribeSelectionGeo = () => {}
    let unsubscribeSelectionSolid = () => {}
    const selectionServices = api.services
    const canProvideSelection =
      selectionServices !== undefined &&
      selectionServices !== null &&
      typeof selectionServices.provide === 'function'
    if (canProvideSelection) {
      try {
        revokeSelectionService = selectionServices.provide(
          BIO_SELECTION_SERVICE_ID,
          selectionService,
        )
      } catch (error) {
        // 同 id 被别的插件占用 / 注册表坏了：如实告警，不假装已发布。
        notify(
          t('cad3d.index.failed-to-publish-the-3d-selection-service-p0-p1', { p0: BIO_SELECTION_SERVICE_ID, p1: error instanceof Error ? error.message : String(error) }),
          'error',
        )
      }
      if (typeof revokeSelectionService === 'function') {
        unsubscribeSelectionGeo = geoSession.subscribe(() => selectionService.notifyChanged())
        unsubscribeSelectionSolid = session.subscribe(() => selectionService.notifyChanged())
      } else {
        selectionService.dispose()
      }
    } else {
      notify(
        t('cad3d.index.the-host-has-no-api-services-legacy-host-the-3d') +
          t('cad3d.index.modeling-selection-still-work-but-the-ai'),
        'warn',
      )
      selectionService.dispose()
    }

    /**
     * 中性 Brep 显示三角化调度（M2-B 起步，M3 两档 LOD + 磁盘缓存）：内存缓存 +
     * 并发 2–8 的请求队列 + 预算；粗档先出形，选中/近处再补细档。
     *
     * 所有网格只在这里（内存）与视口（three）里出现，**不写文档**；文档写回/
     * 撤销换几何时 `syncDocument` 会让失效缓存退出。`onMesh` 到达后按 50 ms
     * 一批合并替换视觉：大文档里「曲面合批」每次 update 会重建一个分块，逐个
     * 网格立即重建 200 次远慢于每批一次（实测暖缓存就绪 31 s → 批次化后更短）。
     */
    /** 三角化状态栏句柄（注册在状态栏段；调度进度变化时 update）。 */
    let tessellationStatusHandle = null
    const brepTessellation = createBrepTessellationScheduler({
      fetchImpl: (path, init) => globalThis.fetch(path, init),
      // M3：粗档要 <30 s 出形；按硬件线程数给 2–8 个 sidecar 并发
      // （16 核机器 = 8，8 核 = 4，4 核 = 2；服务端也有同样的并发上限）。
      concurrency: Math.min(
        8,
        Math.max(
          2,
          Math.floor(
            (typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
              ? navigator.hardwareConcurrency
              : 4) / 2,
          ),
        ),
      ),
      budget: BREP_TESSELLATE_DEFAULTS.budget,
      // M3：一次 HTTP 最多合并 8 个同档 Brep（服务端上限 16），把 200 次
      // 进程启动/往返压到 ~25 次；取消时同批其它条目会重新排队。
      batchSize: 8,
      onChange: () => {
        tessellationStatusHandle?.update?.()
      },
      onMesh: (id) => {
        // M3：网格到达先攒批（100 ms），一批只重建一次合批分块/只请求一帧。
        pendingBrepMeshIds.add(id)
        scheduleBrepMeshFlush()
      },
      onError: () => {
        // 失败保留 bbox；属性面板/状态栏给原因，不弹 toast（避免坏对象刷屏）。
      },
    })
    /**
     * 左栏项目浏览器的外部刷新钩子：命名视图/工作平面不在几何文档里，
     * 加载/删除后不会触发 `geoSession` 的订阅；这里给浏览器一个显式刷新入口。
     */
    const browserRefreshHandlers = new Set()
    /** 三角化调度去抖定时器（文档变化 / 网格到达 / 相机变化各一条）。 */
    let brepTessellationTimer = null
    let brepTessellationCameraTimer = null
    /** M3：待替换视觉的网格 id（50 ms 攒批，避免大文档每个网格重建一次合批分块）。 */
    const pendingBrepMeshIds = new Set()
    let brepMeshFlushTimer = null

    function scheduleBrepMeshFlush() {
      if (brepMeshFlushTimer !== null || geoOverlay === null) return
      brepMeshFlushTimer = setTimeout(() => {
        brepMeshFlushTimer = null
        if (geoOverlay === null) {
          pendingBrepMeshIds.clear()
          return
        }
        const ids = [...pendingBrepMeshIds]
        pendingBrepMeshIds.clear()
        for (const id of ids) geoOverlay.updateBrepMesh?.(id)
        // 一批完成后再扫下一批可见 brep；这里只做去抖，不重复扫描。
        requestBrepTessellationPass()
      }, 100)
    }

    /**
     * 请求跑一次“可见 brep 入队”。多个触发源（文档加载、网格到达、相机变化）
     * 合并成一次尾沿，避免一次加载里反复扫视锥。
     */
    function requestBrepTessellationPass(delayMs = 150, passOptions = undefined) {
      if (brepTessellationTimer !== null) return
      brepTessellationTimer = setTimeout(() => {
        brepTessellationTimer = null
        runBrepTessellationPass(passOptions)
      }, Math.max(0, delayMs))
    }

    /**
     * 相机停下 300 ms 后再按新的可见集调度（拖动过程中不扫整份文档）。
     *
     * M3：这次调度会**取消不再可见**的排队/在飞请求（`retain`），让拖动/缩放
     * 后不再为已经离开视锥的对象继续三角化；已完成的粗档网格保留。
     */
    function handleBrepTessellationCameraChange() {
      if (brepTessellationCameraTimer !== null) clearTimeout(brepTessellationCameraTimer)
      brepTessellationCameraTimer = setTimeout(() => {
        brepTessellationCameraTimer = null
        requestBrepTessellationPass(0, { prune: true })
      }, 300)
    }

    /**
     * 一次调度：粗档先出形，之后按可见/选中补细档；入队最多 `maxPerPass` 个。
     *
     * 不在每次网格到达时重扫（3 万 brep 的视锥/距离计算代价远高于一次
     * sidecar 三角化）；一批 24 个全部处理完后自然进入下一批。
     *
     * `passOptions.prune === true`（相机移动）：先取消不在本次可见候选里的
     * 排队/在飞请求，再按新可见集入队。
     */
    function runBrepTessellationPass(passOptions = undefined) {
      if (geoOverlay === null) return
      // 队列目标：始终留足够批次在飞（每批最多 8 个 Brep），不要等整队清空
      // 才补下一批——真机 200 Brep 的粗档有 9 个 24 个一波的"空档"，每波
      // 尾部都要等最后一个请求 + 150 ms 去抖，累计拖慢 10 s 以上。
      const targetInFlight = 64
      const candidates =
        geoOverlay.collectBrepTessellationCandidates?.({
          limit: 128,
          selectedIds: geoSession.getSelectedIds(),
        }) ?? []
      if (passOptions?.prune === true) {
        // 只保留本次可见候选：拖动相机后不再为旧视锥里的对象排队。
        brepTessellation.retain(candidates.map((candidate) => candidate.id))
      }
      const state = brepTessellation.state()
      const active = state.queued + state.running
      let capacity = Math.max(0, targetInFlight - active)
      if (capacity <= 0) return
      for (const candidate of candidates) {
        if (capacity <= 0) break
        if (
          brepTessellation.enqueue({
            id: candidate.id,
            brep: candidate.brep,
            priority: candidate.priority,
            tier: candidate.tier ?? 'coarse',
          })
        ) {
          capacity -= 1
        }
      }
    }

    function refreshProjectBrowser() {
      for (const handler of [...browserRefreshHandlers]) {
        try {
          handler()
        } catch (error) {
          console.warn('[bio-plugin-cad3d] 项目浏览器刷新失败', error)
        }
      }
    }
    /**
     * 客户端 AI 工具注册（M8/P189）。
     *
     * 几何文档的读写入口登记进应用级注册表 `api.tools`，AI 助手
     * （`bio-plugin-ai`）会把这张表与服务端 `/api/tools` 合成一张表。工具定义在
     * `geo-ai-client-tools.js`（纯逻辑），这里只负责注册与释放：
     *  - 旧宿主没有 `api.tools` 时**不静默失败**：跳过注册并 warn，
     *    几何面板与命令照常工作；
     *  - 顺序稳定（模块按固定数组返回），AI 侧 KV 缓存不会每轮失效；
     *  - 卸载时逐个注销——换 profile / 热重载后不会留下悬空的工具实现。
     */
    /**
     * 曲线内核会话（P174/M2b）：文档曲线 → curve-spec → 内核 curveId 的缓存。
     * 求交按需 ensure；文档变化/删除对象/卸载时 dispose 旧内核曲线。
     *
     * 先于 AI 工具表创建：`cad.project_point` / `cad.intersect_curves` 的 handler
     * 在注册时就捕获这个实例（注册表只保存描述符，不支持事后补依赖）。
     */
    const curveSession = createGeoCurveSession()
    /**
     * 曲面内核会话（P172/M3）：文档曲面 → /api/geo/surface* 的 mesh/面积缓存。
     * 视口与面板共享同一份状态；内核 503 只进状态，不伪造几何。
     *
     * 先于 AI 工具表创建：`cad.sew_surfaces` / `cad.trim_surface` 的 handler 在
     * 注册时捕获这个实例，把文档 `sf-N` ensure 成内核 `surface-N`。
     */
    const surfaceSession = createGeoSurfaceSession()
    /**
     * 原生控制网会话（S5/P258）：独立于文档几何后端（wasm/native）。它只连
     * `/api/native/surface/*`（BIO_OCCT_NATIVE_BIN 指向的 sidecar），能力不可用
     * 时只报原因、不发请求。控制网/未修剪面画在独立覆盖层上，不写文档。
     */
    const controlNetSession = createControlNetSession()
    /**
     * P293 文档级 NURBS 曲面：当前控制点编辑的对象与极点选择。
     *
     * 与 `controlNetSession`（S5 原生临时会话）并存但互不干扰：这里的 net 来自
     * **文档对象**，拖极点先写文档（一条 undo），再由 `surfaceSession` 按新定义
     * 让 native sidecar 重建面；`controlNetSession` 仍负责命令「控制网曲面…」
     * 的临时会话。
     */
    let nurbsSurfaceEditTarget = null
    let nurbsSurfaceSelection = []
    /**
     * B-rep 编辑会话（P181/M4）：实体 → /api/solid/brep 的圆角/倒角/抽壳/偏移/
     * 加厚/截面结果。结果独立于源 body（不替换），视口按显示模式叠加。
     *
     * 同样先于 AI 工具表创建：B-rep 结果（含阶段 2 的缝合/修剪）都登记在它
     * 里面，AI 工具只负责按 id 调参。
     */
    const brepSession = createGeoBrepSession()
    /**
     * 网格内核会话（P176/M5b）：文档网格 → /api/mesh 的内核对象；
     * 布尔/减面/修复/测量/导出都经它串行执行，换文档/删除对象时 dispose。
     *
     * 先于 AI 工具表创建（P203）：阶段 3 的 7 条网格工具在注册时捕获它。
     */
    const meshSession = createGeoMeshSession({ geoSession })
    /**
     * SDF 客户端会话（P245）：SDF 树只在当前页面里，不写文档 schema。
     * 预览/转网格走 `/api/sdf/mesh`（服务端 libfive worker），转网格才落文档。
     */
    const sdfSession = createGeoSdfSession({ geoSession })
    const aiToolDisposers = []
    if (api.tools !== undefined && api.tools !== null && typeof api.tools.register === 'function') {
      const tools = createCadClientTools({
        session: geoSession,
        curveSession,
        surfaceSession,
        brepSession,
        meshSession,
        // P281：SDF 工具操作的是页面会话里的树（不进文档）；toMesh 才写一条 undo。
        sdfSession,
        // B-rep 工具的 bodyId 来自实体会话（不是文档对象）；list_bodies 读同一快照。
        getBodies: () => session.getState(),
        // 曲面历史命令（Join/按曲线修剪/偏移/壳/多重曲面）与按钮共用同一份内核判定。
        getKernelState: () => session.getState(),
        // 曲线网建面走原生 sidecar：能力握手状态从控制网会话读。
        nativeSurfaceSession: controlNetSession,
        getNativeSurfaceState: () => controlNetSession.getState(),
        // 修剪平面 = 当前工作平面 + offset；activeCPlane 在下方声明，handler 调用时已就绪。
        getCPlane: () => activeCPlane,
        getSelection: () => geoSession.getSelectedIds(),
        /**
         * 导出下载出口（网格 / 3dm）：工具只回 {filename, bytes}，字节与命令层
         * 共用同一个 `downloadFile` 落成 Blob + anchor 下载。宿主没有 document
         * （无头/旧宿主）时抛错，由工具折成可操作中文，不假装写出文件。
         */
        download: (result) => {
          if (doc === null) throw new Error('当前宿主没有 document，无法创建下载链接')
          downloadFile(doc, result.filename, {
            dataBase64: result.bytesBase64,
            mime: typeof result.mime === 'string' ? result.mime : 'application/octet-stream',
          })
          // 下载已开始才提示：这里抛错会被工具折成失败，不会走到这一行。
          notify(exportLegalNotice(), 'info')
        },
        notify,
      })
      for (const tool of tools) aiToolDisposers.push(api.tools.register(tool))
    } else {
      console.warn(
        '[bio-plugin-cad3d] 宿主没有 api.tools（旧宿主），几何 AI 工具未注册；三维视口、几何面板与命令不受影响。',
      )
    }
    /**
     * 捕捉开关（M7）：端点/中点/中心 + 网格吸附。纯客户端偏好，不进 /api/geo；
     * 状态栏、命令与视口共用这一个实例（`geo-snap.js` 的 createSnapSettings）。
     */
    const snapSettings = createSnapSettings()

    /** 常驻隐藏文件框（STEP）；面板/插件卸载时移除。见 pickFile 注释。 */
    let stepFileInput = null
    if (doc !== null && typeof doc.createElement === 'function') {
      stepFileInput = doc.createElement('input')
      stepFileInput.type = 'file'
      stepFileInput.accept = '.step,.stp,.STEP,.STP'
      stepFileInput.className = 'bio-cad3d-file'
      stepFileInput.setAttribute('data-role', 'cad3d-step-file')
      doc.body.append(stepFileInput)
    }

    /** 网格导入的常驻隐藏文件框（.obj/.stl/.ply）；与 STEP 分开，互不抢文件。 */
    let meshFileInput = null
    if (doc !== null && typeof doc.createElement === 'function') {
      meshFileInput = doc.createElement('input')
      meshFileInput.type = 'file'
      meshFileInput.accept = '.obj,.stl,.ply,.OBJ,.STL,.PLY'
      meshFileInput.className = 'bio-cad3d-file'
      meshFileInput.setAttribute('data-role', 'cad3d-mesh-file')
      doc.body.append(meshFileInput)
    }

    /**
     * 3dm 导入的常驻隐藏文件框（M6/P183）。
     *
     * 单独一个 input 而不是复用网格/STEP：三者的 `accept` 与“导入后做什么”
     * 都不同（3dm 是整份文档替换，网格是追加对象），共用一个框会让用户刚
     * 选完 OBJ 又出现在 3dm 命令的文件选择框里。
     */
    let threeDmFileInput = null
    if (doc !== null && typeof doc.createElement === 'function') {
      threeDmFileInput = doc.createElement('input')
      threeDmFileInput.type = 'file'
      threeDmFileInput.accept = '.3dm,.3DM'
      threeDmFileInput.className = 'bio-cad3d-file'
      threeDmFileInput.setAttribute('data-role', 'cad3d-3dm-file')
      doc.body.append(threeDmFileInput)
    }

    /**
     * DXF 曲线导入的常驻隐藏文件框（P294）。
     *
     * 与 3dm 分开：DXF 导入是**追加曲线**（一条 undo、保留旧对象），3dm 是
     * 整份替换；两者语义不同，共用一个 input 会让用户选错文件后无法判断
     * 刚才到底做了什么。
     */
    let dxfFileInput = null
    if (doc !== null && typeof doc.createElement === 'function') {
      dxfFileInput = doc.createElement('input')
      dxfFileInput.type = 'file'
      dxfFileInput.accept = '.dxf,.DXF'
      dxfFileInput.className = 'bio-cad3d-file'
      dxfFileInput.setAttribute('data-role', 'cad3d-dxf-file')
      doc.body.append(dxfFileInput)
    }

    /**
     * 导入命令的来源选择（M0 统一文件 IO）。
     *
     * 顺序：
     *  1. 常驻隐藏 input 里**预先选好**的文件（真机验收 `setInputFiles` 的路径，
     *     保持 P183/P294/P301 验收脚本可用）；
     *  2. 新宿主 `api.fileIO.pick({allowPath:true})`（上传 / 本机路径双模）；
     *  3. 旧宿主：`pickFile()` 打开常驻 input（上传）。
     *
     * 返回 `{kind:'upload'|'path'}` 来源、`{error}` 或 `null`（取消）。
     */
    const pickImportFile = async (inputElement, options, label) => {
      const preselected = await readSelectedFile(inputElement ?? undefined)
      if (preselected !== null) {
        if (preselected.error !== undefined) return preselected
        return {
          kind: 'upload',
          name: preselected.name,
          bytesBase64: preselected.dataBase64,
        }
      }
      const fileIO = api?.fileIO
      if (fileIO !== null && typeof fileIO === 'object' && typeof fileIO.pick === 'function') {
        try {
          const source = await fileIO.pick(options)
          if (source === null) return null
          if (source.kind === 'path') {
            if (typeof source.path !== 'string' || source.path.trim() === '') {
              return { error: new Error(`${label}失败：本机路径是空的。`) }
            }
            return source
          }
          if (source.kind === 'upload') {
            if (
              !(source.bytes instanceof Uint8Array) &&
              !(typeof source.bytesBase64 === 'string' && source.bytesBase64 !== '')
            ) {
              return { error: new Error(`${label}失败：内容为空。`) }
            }
            return source
          }
          return { error: new Error(`${label}失败：不认识的来源形态。`) }
        } catch (error) {
          return { error: error instanceof Error ? error : new Error(String(error)) }
        }
      }
      const legacy = await pickFile(doc, inputElement)
      if (legacy === null) return null
      if (legacy.error !== undefined) return legacy
      return {
        kind: 'upload',
        name: legacy.name,
        bytesBase64: legacy.dataBase64,
      }
    }

    /** 当前主屏视口（面板重挂时替换）；命令只拿这个惰性取值器。 */
    let view = null
    /** 几何覆盖层（挂在当前视口上；视口重挂时先释放再重建）。 */
    let geoOverlay = null
    /**
     * 交互式绘制会话（P236）：命令表、视口与 dock 共用这一个状态机。
     *
     * 先声明为 null：面板创建（overlay 回调）与命令行入口都在它赋值之前注册，
     * 回调只在用户操作时读到它，不会命中暂时性死区。
     */
    let drawController = null
    /**
     * 命令选择会话（P242）：命令进入 `awaitSelection` 后由它接管点选/框选与
     * dock 提示（P235 prompt API）。与绘制会话一样先声明、后赋值：命令包装与
     * 视口回调都在赋值前注册，回调只在用户操作时读到它。
     */
    let selectionController = null
    /** 挂了相机漂移监听的那个视口（重挂时先摘掉，避免旧 controls 继续回调）。 */
    let viewControlsCleanupView = null
    /**
     * 工作平面（M7）：命令/状态栏/视口共用一份状态。
     *
     * 视口重挂（面板换位置/DOM 重建）时 overlay 会重新创建，所以平面不能只存在
     * overlay 里——先用 `activeCPlane` 记住，创建时再传进去。
     */
    let activeCPlane = normalizeCPlane(WORLD_CPLANE)
    /**
     * 当前平面来自哪个「命名保存」（P198）。
     *
     * 与 `activeCPlane` 分开存：平面的 `name` 字段是几何层缺省名（自定义），
     * 而状态栏要显示用户保存的名字；预设/三点切换时清空，加载命名平面时写入。
     */
    let activeCPlaneName = null
    /** 「工作平面：…」状态项句柄（只读展示）。 */
    let cplaneStatusHandle = null
    /**
     * 命名工作平面的本机存储（P198）。
     *
     * 只注入一次、命令/对话框共用；浏览器禁用 localStorage 时为 null，
     * 保存/管理会给出可读错误而不是抛异常。
     */
    const cplaneStorage = resolveCPlaneStorage()
    const cplaneStore = {
      list: () => listCPlanes(cplaneStorage),
      find: (name) => findCPlane(cplaneStorage, name),
      save: (name, plane) => saveCPlane(cplaneStorage, name, plane),
      load: (name) => loadCPlane(cplaneStorage, name),
      remove: (name) => deleteCPlane(cplaneStorage, name),
      rename: (oldName, newName) => renameCPlane(cplaneStorage, oldName, newName),
    }
    /**
     * 工作平面网格显隐（P271）：默认开，偏好存本机 `bio.cplane.grid.enabled`。
     *
     * 只影响网格绘制：关掉不移除网格几何、不影响 CPlane 拾取/三点设置/捕捉。
     * 视口重挂时创建覆盖层会带着当前 `gridEnabled`，因此存在这里而不在
     * overlay 内部。
     */
    let gridEnabled = readCPlaneGridEnabled(cplaneStorage)
    /** 「网格：开/关」状态项句柄（可点击切换）。 */
    let gridStatusHandle = null
    /**
     * 命名视图（P212）：相机快照 + 显示模式，存本机 localStorage。
     *
     * `activeViewName` 是“当前加载的命名视图”；`activeViewSnapshot` 是加载时的
     * 相机快照——相机动过（手动旋转/缩放/切标准视图）后两者不再一致，状态栏
     * 不再显示旧名字，避免把一个自由视角说成已保存的视图。
     */
    let activeViewName = null
    let activeViewSnapshot = null
    /** 「视图：…」状态项句柄。 */
    let viewStatusHandle = null
    /** 比较相机漂移时抑制一次状态栏更新（加载过程中 controls 会触发 change）。 */
    let applyingNamedView = false
    const viewStorage = resolveViewStorage()
    const viewStore = {
      list: () => listViews(viewStorage),
      find: (name) => findView(viewStorage, name),
      save: (name, camera, displayMode) => saveView(viewStorage, name, camera, displayMode),
      load: (name) => loadView(viewStorage, name),
      remove: (name) => deleteView(viewStorage, name),
      rename: (oldName, newName) => renameView(viewStorage, oldName, newName),
    }
    /**
     * 自定义命令别名的本机存储（P199）。
     *
     * `aliasStorage` 只解析一次；`customAliases` 是“名称 → 命令 id”的运行期映射，
     * 在命令注册表建好后用 {@link loadCustomAliases} 填充一次，`alias` 增删后刷新。
     * 损坏 JSON 不在这里抛：读失败时先按空表跑（补全少几条），`alias list`
     * 会把可读原因显示出来，重新添加即重建。
     */
    const aliasStorage = resolveCommandAliasStorage()
    let customAliases = {}
    /**
     * 应用内剪贴板（P210）：localStorage 单 key，跨文档/跨刷新保留。
     *
     * `hasClipboard` 是命令启用态用的**运行期缓存**：功能区刷新很频繁，不能每次
     * 都把 4 MB 的 JSON 读一遍。启动时读一次（损坏就 warn 一次并按空处理），
     * 之后只在复制/剪切/清空/粘贴成功时更新。
     */
    const clipboardStore = createClipboardStore()
    let clipboardHasContent = false
    const initialClipboard = clipboardStore.read()
    if (initialClipboard.ok) {
      clipboardHasContent = initialClipboard.payload !== null
    } else {
      console.warn(`[bio-plugin-cad3d] 应用内剪贴板不可用：${initialClipboard.message}`)
    }
    /** 三点拾取状态机（P198）：进度与退化重试规则在纯函数层。 */
    const cplanePointPicker = createCPlanePointPicker()
    let cplanePickActive = false
    /** 三点设置成功后的详情提示定时器（视口窄条，几秒后清掉）。 */
    let cplaneHintTimer = null

    /**
     * 显示分析（M7）：剖切 / 斑马线 / 显示模式。
     *
     * 三者都是**纯客户端显示状态**，不进 `/api/geo`，也不因文档/内核变化重置；
     * 视口重挂时由 `onViewChange` 重新灌进新覆盖层，因此状态保存在这里而不是
     * overlay 内部。新对象继承当前状态靠覆盖层在创建材质时读取这三份值。
     */
    let sectionState = createSectionState()
    let zebraEnabled = false
    let displayMode = 'shaded'
    /** 三个状态栏句柄：命令/对话框改状态后主动 update。 */
    let sectionStatusHandle = null
    let zebraStatusHandle = null
    let displayStatusHandle = null

    /**
     * Gumball 开关（P270）：默认开，纯客户端偏好，存本机 localStorage。
     *
     * 只决定“选中对象时是否画三轴手柄”；选择高亮与移动/旋转/缩放命令不受
     * 影响。状态由命令/状态栏/调试钩子共用这一份，视口重挂时按它初始化。
     */
    const gumballStorage = resolveGumballStorage()
    const gumballState = createGumballState(readGumballEnabled(gumballStorage))
    /** Gumball 状态栏句柄（可点击切换）。 */
    let gumballStatusHandle = null

    /**
     * 选择过滤器（P200）：纯客户端偏好，不进 `/api/geo`。
     *
     * 单击/框选/全选/反选共用同一个 `filterIds` 闸门；默认全部类型 + 全部图层，
     * 因此不打开过滤器时行为与引入前完全一致。
     */
    const selectionFilters = createSelectionFilters()
    /**
     * 子对象选择（P200）：模式 + 当前网格面（`{objectId, faceIndex, kind}`）。
     *
     * 高亮由视口 `setSubSelection` 负责；这里只保存“选中哪一面”，
     * 不写文档、不入 undo（本批只选择/高亮，子对象编辑后续再做）。
     */
    const subSelection = createSubSelection()
    /**
     * 隐藏/隔离状态（P200）：隔离标记 + 最近一次隐藏集合。
     *
     * 文档里只有对象级 `style.visible`，看不出“这些隐藏是隔离造成的”还是手隐藏；
     * `show-selected` 也需要记住上一次隐藏了哪些对象（隐藏对象不可选中）。
     * 状态栏/面板/命令/验收钩子共用这一份状态。
     */
    const visibilityState = createVisibilityState()
    /** 三个选择类状态栏句柄（过滤器 / 隐藏隔离 / 子对象）。 */
    let filterStatusHandle = null
    let visibilityStatusHandle = null
    let subObjectStatusHandle = null

    /**
     * 控制点模式（阶段 A）：纯客户端开关，不进文档、不进 undo。
     *
     * 视口订阅它重画控制网，状态栏/面板订阅它刷新文案；选中对象与文档仍是
     * `geoSession` 的唯一事实来源。真 NURBS 控制点/节点/权重留阶段 B。
     */
    const controlPoints = createControlPointState()
    /** 控制点状态栏句柄 + 文档/选择变化后主动刷新。 */
    let controlPointStatusHandle = null
    /** 方向键微调步长（米，P292）：默认与网格最小格 0.1 m 对齐。 */
    let controlPointNudgeStep = CONTROL_POINT_NUDGE_STEP
    /** 命令行「移动控制点」输入会话（非 null = 正在等坐标输入）。 */
    let controlPointMovePrompt = null

    /**
     * 只读测量状态（P217）：距离/角度/面积命令完成后写一份结果；面板与视口
     * 提示显示“最近一次测量”。纯客户端状态，不写文档、不进 undo。
     */
    const annotationMeasurements = createAnnotationMeasurementState()

    const pickController = createGeoPickController({
      session: geoSession,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      getViewport: () => geoOverlay,
      // 圆/椭圆拾取 1 个中心点后打开参数对话框；对话框直接拿同一份会话发请求。
      dialogs: {
        circle: (centerId) => openCircleDialog(api, { session: geoSession, centerId }),
        ellipse: (centerId) => openEllipseDialog(api, { session: geoSession, centerId }),
        // 曲面轮廓点齐后打开向量/轴参数对话框（P172）。
        extrudeSurface: (profile) =>
          openExtrudeSurfaceDialog(api, { session: geoSession, profile }),
        revolveSurface: (profile) =>
          openRevolveSurfaceDialog(api, { session: geoSession, profile }),
        // NURBS 极点拾取结束后才输入次数；节点由对话框按 clamped uniform 推导。
        nurbs: (pointIds) => openNurbsDialog(api, { session: geoSession, pointIds }),
        // 注释创建（P217）：点选完成后打开对应参数对话框；创建/编辑共用窗口。
        annotationDimension: (pointIds) =>
          openAnnotationDimensionDialog(api, {
            session: geoSession,
            startId: pointIds[0],
            endId: pointIds[1],
          }),
        annotationText: (pointIds) =>
          openAnnotationTextDialog(api, { session: geoSession, pointId: pointIds[0] }),
        annotationLeader: (pointIds) =>
          openAnnotationLeaderDialog(api, { session: geoSession, pointIds }),
        annotationLevel: (pointIds) =>
          openAnnotationLevelDialog(api, { session: geoSession, pointId: pointIds[0] }),
        // 只读测量（P217）：点选完成后直接计算并写客户端测量状态。
        measureDistance: (pointIds) => finishAnnotationMeasurement('distance', pointIds),
        measureAngle: (pointIds) => finishAnnotationMeasurement('angle', pointIds),
        measureArea: (pointIds) => finishAnnotationMeasurement('area', pointIds),
      },
    })

    /**
     * 只读测量完成：解析点坐标 → 计算 → 写测量状态 + 视口提示 + toast。
     *
     * 不做任何 `geoSession` 写入；失败（重合点/点被删）原文交给命令层显示。
     */
    function finishAnnotationMeasurement(kind, pointIds) {
      const state = geoSession.getState()
      const result = measurementFromPointRefs(state.document, kind, pointIds)
      if (result.ok !== true) return result
      annotationMeasurements.set(result)
      geoOverlay?.setHint?.(result.text)
      notify(result.text, 'info')
      return result
    }

    /**
     * 编辑选中注释：面板「编辑标注…」按 kind 打开对应对话框（预填文档值，
     * 提交走 `session.update` = 一条 undo）。注释类型不匹配时给可读原因。
     */
    function openAnnotationEditor(id) {
      const object = findObject(geoSession.getState().document, id)
      if (object === undefined || !isAnnotationKind(object.kind)) {
        notify(t('cad3d.index.object-p0-is-not-an-annotation-and-cannot-be', { p0: String(id) }), 'error')
        return { ok: false, message: `对象 ${String(id)} 不是标注对象。` }
      }
      if (object.kind === 'linear-dimension') {
        return openAnnotationDimensionDialog(api, { session: geoSession, annotation: object })
      }
      if (object.kind === 'text') {
        return openAnnotationTextDialog(api, { session: geoSession, annotation: object })
      }
      if (object.kind === 'leader') {
        return openAnnotationLeaderDialog(api, { session: geoSession, annotation: object })
      }
      return openAnnotationLevelDialog(api, { session: geoSession, annotation: object })
    }

    /** 编辑类型化曲线参数（R4）：面板「编辑参数…」入口，提交整条 shape。 */
    function openTypedCurveEditor(id) {
      const object = findObject(geoSession.getState().document, id)
      const shape = curveShapeOf(object)
      if (shape === undefined || shape.kind === 'nurbs-curve' || shape.kind === 'polycurve') {
        notify(
          shape === undefined
            ? t('cad3d.index.object-p0-is-not-an-editable-curve', { p0: String(id) })
            : t('cad3d.index.object-p0-p1-edit-it-with-control-point-mode', { p0: String(id), p1: shape.kind }),
          'error',
        )
        return { ok: false, message: '该曲线没有可逐参数编辑的类型。' }
      }
      return openTypedCurveEditDialog(api, { session: geoSession, objectId: id })
    }

    /**
     * 反转曲线方向（R4）：保持类型，一条 update（shape 替换）= 一条 undo。
     * line 交换端点、polyline 倒序、arc/ellipse 翻法向并取负角度、polycurve 段倒序。
     */
    async function reverseTypedCurve(id) {
      const object = findObject(geoSession.getState().document, id)
      const shape = curveShapeOf(object)
      if (shape === undefined) {
        notify(t('cad3d.index.object-p0-is-not-a-reversible-curve', { p0: String(id) }), 'error')
        return { ok: false, message: '对象不是曲线。' }
      }
      const reversed = reverseCurveShape(shape)
      if (reversed === undefined) {
        notify(t('cad3d.index.curve-p0-p1-does-not-support-reversal-yet', { p0: String(id), p1: shape.kind }), 'error')
        return { ok: false, message: '该类型暂不支持反转。' }
      }
      const result = await geoSession.update(id, { shape: reversed })
      if (result.ok === true) notify(t('cad3d.index.reversed-the-direction-of-curve-p0', { p0: String(id) }), 'info')
      return result
    }

    function detachGeoOverlay() {
      geoOverlay?.dispose()
      geoOverlay = null
    }

    /**
     * 命令层的捕捉参考点（M7/P197）：当前拾取命令最后一个已选点（命令起点/上一
     * 拾取）。视口拿它算垂足/切点；没有命令拾取时返回 null，视口退回“最近一次
     * 点击捕捉到的点”。
     *
     * P236 起交互绘制优先：绘制中的“上一点”是**坐标**（文档里没有点对象），
     * 不把它接进这里的话，垂足/切点会退到最近一次点击，参考点就漂了。
     */
    function commandSnapReference() {
      const drawPoint = drawController?.getLastPoint?.()
      if (Array.isArray(drawPoint)) return [...drawPoint]
      const picked = pickController.getPicked()
      if (picked.length === 0) return null
      const point = findObject(geoSession.getState().document, picked[picked.length - 1])
      return point !== undefined && point !== null && point.kind === 'point' && Array.isArray(point.point)
        ? [...point.point]
        : null
    }

    /* ── 工作平面（M7） ─────────────────────────────────────── */

    /**
     * 应用工作平面：状态先落 `activeCPlane`，再交给已挂载的视口重建网格。
     *
     * `savedName` 只在“加载命名平面”时传入：状态栏用它显示
     * `自定义（斜屋面）`；预设/三点切换传 null，避免旧名字跟着新平面跑。
     * 视口未就绪时仍返回 ok——平面是客户端状态，面板重挂后创建 overlay 会带着
     * `activeCPlane` 一起生效；这里不把“暂时没有视口”说成失败。
     */
    function applyCPlane(plane, savedName = null) {
      const normalized = normalizeCPlane(plane)
      activeCPlane = normalized
      activeCPlaneName =
        typeof savedName === 'string' && savedName.trim() !== '' ? savedName.trim() : null
      geoOverlay?.setCPlane?.(normalized)
      // 剖切面来自工作平面：切平面时同一次动作里把切口也移到新平面上，
      // 否则状态栏说 Front、裁切却还停在旧朝向（两处口径漂移）。
      if (sectionState.enabled) {
        applySectionState({
          ...sectionPlaneFromCPlane(normalized, sectionState.offset, sectionState.flipped),
          enabled: true,
        })
      }
      cplaneStatusHandle?.update?.()
      api.refreshRibbon?.()
      refreshProjectBrowser()
      return {
        ok: true,
        cplane: { ...normalized, label: cplaneLabel(normalized, activeCPlaneName) },
      }
    }

    /**
     * 显示/隐藏工作平面网格（P271）。
     *
     * 只改视口里网格组的 `visible`，不切平面、不重建几何、不动拾取/捕捉；
     * 偏好写本机 localStorage 后刷新仍保留。写入失败只 warn：显示开关本身已经
     * 生效，不能因为存储不可用把操作回滚。
     */
    function setCPlaneGridEnabled(enabled) {
      const next = enabled !== false
      if (next === gridEnabled) {
        // 幂等调用也走一次视口/状态栏同步：重挂后首次 on/off 不应被旧状态吞掉。
        geoOverlay?.setGridVisible?.(next)
        gridStatusHandle?.update?.()
        return next
      }
      gridEnabled = next
      const written = writeCPlaneGridEnabled(cplaneStorage, next)
      if (!written.ok) console.warn(`[bio-plugin-cad3d] ${written.message}`)
      geoOverlay?.setGridVisible?.(next)
      gridStatusHandle?.update?.()
      api.refreshRibbon?.()
      return next
    }

    function toggleCPlaneGrid() {
      return setCPlaneGridEnabled(!gridEnabled)
    }

    /** 三点设置成功后：在视口窄条留几秒 origin/X/Y/法向，随后清掉。 */
    function showCPlaneDetailHint(text) {
      if (cplaneHintTimer !== null) clearTimeout(cplaneHintTimer)
      geoOverlay?.setHint?.(text)
      cplaneHintTimer = setTimeout(() => {
        cplaneHintTimer = null
        geoOverlay?.setHint?.('')
      }, 5000)
    }

    function clearCPlaneDetailHint() {
      if (cplaneHintTimer !== null) {
        clearTimeout(cplaneHintTimer)
        cplaneHintTimer = null
      }
    }

    /** 全局 Esc：拾取模式可能不持有画布焦点（点完对话框回来），必须监听 window。 */
    function onCPlanePickKeyDown(event) {
      if (cplanePickActive !== true) return
      if (event?.defaultPrevented === true) return
      const target = event?.target
      const tag = typeof target?.tagName === 'string' ? target.tagName.toLowerCase() : ''
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return
      if (target?.isContentEditable === true) return
      if (event.key !== 'Escape') return
      event.preventDefault?.()
      event.stopPropagation?.()
      cancelCPlanePick()
    }

    /** 结束三点拾取（成功/取消共用）：恢复指针、清提示、摘 Esc。 */
    function stopCPlanePick() {
      cplanePickActive = false
      cplanePointPicker.reset()
      globalThis.removeEventListener?.('keydown', onCPlanePickKeyDown)
      geoOverlay?.setPicking?.(false)
      geoOverlay?.setHint?.('')
    }

    function cancelCPlanePick() {
      if (cplanePickActive !== true) return { ok: true, cancelled: false }
      stopCPlanePick()
      clearCPlaneDetailHint()
      notify(t('cad3d.index.canceled-cplane-three-point-picking'), 'info')
      return { ok: true, cancelled: true }
    }

    /**
     * 命令「设置工作平面…」：进入三点拾取。
     *
     * 与已有的「点选对象」拾取控制器互斥：两者都会改 `setPicking` 与 Esc 语义，
     * 同时开会让点击归属不清，这里直接拒绝并让用户先结束当前命令。
     */
    function beginCPlaneSet() {
      if (geoOverlay === null) {
        return { ok: false, message: '三维视口尚未就绪，无法拾取工作平面三点。' }
      }
      if (pickController.isActive()) {
        return { ok: false, message: '正在拾取点对象，请先按 Esc 取消当前命令。' }
      }
      const restart = cplanePickActive === true
      cplanePointPicker.reset()
      cplanePickActive = true
      clearCPlaneDetailHint()
      geoOverlay.setPicking?.(true)
      // 重复执行命令时监听器已在，不重复挂（否则 Esc 会被取消两次）。
      if (!restart) globalThis.addEventListener?.('keydown', onCPlanePickKeyDown)
      const hint = cplanePickHint(0)
      geoOverlay.setHint?.(hint)
      notify(
        restart
          ? t('cad3d.index.restarted-three-point-cplane-setup-esc-cancels')
          : t('cad3d.index.three-point-cplane-setup-pick-the-origin-an-x'),
        'info',
      )
      return { ok: true, active: true, stage: 0, hint }
    }

    /** 命中已有“点对象”时取其坐标；点对象缺失/类型不符返回 null。 */
    function cplanePickObjectPoint(id) {
      const object = findObject(geoSession.getState().document, id)
      if (
        object === undefined ||
        object === null ||
        object.kind !== 'point' ||
        !Array.isArray(object.point) ||
        object.point.length < 3
      ) {
        return null
      }
      return [...object.point]
    }

    /**
     * 视口一次点击 → 工作平面拾取点。
     *
     * 优先级按任务契约：命中已有点对象用它的坐标；否则用光标射线与**当前**
     * 工作平面的交点（任意点，不建构造点）。线/面/网格上的普通命中不参与，
     * 避免用户以为“点到了曲线端点”其实平面用的是一个屏幕投影近似。
     */
    function resolveCPlanePickPoint(hit, pointer) {
      if (
        hit !== null &&
        typeof hit === 'object' &&
        hit.kind === 'point' &&
        typeof hit.id === 'string'
      ) {
        const point = cplanePickObjectPoint(hit.id)
        if (point !== null) return point
      }
      if (
        pointer !== null &&
        typeof pointer === 'object' &&
        Number.isFinite(pointer.clientX) &&
        Number.isFinite(pointer.clientY)
      ) {
        const planeHit = geoOverlay?.pickCPlanePoint?.(pointer.clientX, pointer.clientY)
        if (planeHit !== null && planeHit !== undefined && Array.isArray(planeHit.point)) {
          return [...planeHit.point]
        }
      }
      return null
    }

    /**
     * 三点拾取中的点击处理。
     *
     * 退化点（重合/共线）时状态机不收下这个点，这里只提示并重发对应步骤的
     * hint——用户已经点过的原点/X 点保留，不用从头再点。
     */
    function handleCPlanePick(hit, pointer) {
      if (hit !== null && hit !== undefined && hit.locked === true) {
        const message = `对象 ${hit.id} 所在图层已锁定，无法取坐标。`
        notify(message, 'warn')
        return { ok: false, locked: true, message }
      }
      const point = resolveCPlanePickPoint(hit, pointer)
      if (point === null) {
        const message =
          '无法在该位置取点：光标射线与当前工作平面平行或在相机后方。请换一个位置。'
        notify(message, 'error')
        return { ok: false, message }
      }
      const result = cplanePointPicker.add(point)
      if (result.ok !== true) {
        notify(result.message, 'error')
        geoOverlay?.setHint?.(result.hint)
        return result
      }
      if (result.complete === true) {
        const applied = applyCPlane(result.cplane, null)
        stopCPlanePick()
        const detail = cplaneDetailText(result.cplane)
        showCPlaneDetailHint(`工作平面：自定义；${detail}`)
        notify(t('cad3d.index.custom-cplane-set-p0', { p0: detail }), 'info')
        return { ok: true, complete: true, cplane: result.cplane, applied }
      }
      geoOverlay?.setHint?.(result.hint)
      return result
    }

    /** 按名称加载命名平面（对话框/调试钩子共用）：失败原文原样返回。 */
    function loadNamedCPlane(name) {
      const result = cplaneStore.load(name)
      if (result.ok !== true) return result
      // 三点拾取进行中加载另一平面：旧点已无意义，先结束拾取再切换。
      if (cplanePickActive) stopCPlanePick()
      const applied = applyCPlane(result.plane, result.name)
      refreshProjectBrowser()
      notify(t('cad3d.index.loaded-cplane-p0', { p0: result.name }), 'info')
      return { ...result, cplane: applied.cplane }
    }

    /** 删除命名平面；删的是当前平面对应名字时，状态栏退回「自定义」。 */
    function removeNamedCPlane(name) {
      const result = cplaneStore.remove(name)
      if (result.ok !== true) return result
      if (
        activeCPlaneName !== null &&
        activeCPlaneName.toLowerCase() === result.name.toLowerCase()
      ) {
        activeCPlaneName = null
        cplaneStatusHandle?.update?.()
        api.refreshRibbon?.()
        refreshProjectBrowser()
      }
      notify(t('cad3d.index.deleted-cplane-p0', { p0: result.name }), 'info')
      return result
    }

    /** 保存当前平面并把它记为“当前命名平面”（调试钩子/命令共用）。 */
    function saveCurrentCPlane(name) {
      const result = cplaneStore.save(name, activeCPlane)
      if (result.ok !== true) return result
      activeCPlaneName = result.entry.name
      cplaneStatusHandle?.update?.()
      api.refreshRibbon?.()
      refreshProjectBrowser()
      return result
    }

    /** 只读列表命令：有数据/空列表都给一句可读回执。 */
    function listNamedCPlanes() {
      const result = cplaneStore.list()
      if (result.ok !== true) return result
      const names = result.planes.map((entry) => entry.name)
      notify(
        names.length === 0
          ? t('cad3d.index.no-saved-cplanes-on-this-machine-yet-use-save')
          : t('cad3d.index.saved-cplanes-on-this-machine-p0-p1', { p0: names.length, p1: names.join('、') }),
        'info',
      )
      return result
    }

    /* ── 显示分析（M7）：剖切 / 斑马线 / 显示模式 ─────────────── */

    /**
     * 应用剖切状态：一份状态同时落三处——几何覆盖层材质、视口 B-rep 材质、
     * 状态栏。关闭时传 `enabled:false`，两边都会清掉 clippingPlanes。
     */
    function applySectionState(next) {
      sectionState = next
      geoOverlay?.setSection?.(next)
      view?.setClippingPlanes?.(
        next.enabled === true
          ? [{ normal: [...next.normal], constant: next.constant }]
          : [],
      )
      sectionStatusHandle?.update?.()
      api.refreshRibbon?.()
      return sectionState
    }

    /**
     * 对话框值 → 剖切状态。剖切面始终由**当前工作平面**推导；关闭时保留
     * offset/flip，用户再次打开能接着上次参数改。
     */
    function applySectionValues(values) {
      const offset = Number.isFinite(values?.offset) ? values.offset : 0
      const next = {
        ...sectionPlaneFromCPlane(activeCPlane, offset, values?.flip === true),
        enabled: values?.enabled === true,
      }
      applySectionState(next)
      return { ok: true, section: next, enabled: next.enabled, offset: next.offset }
    }

    /** 切换显示模式（未知值按着色）；落到几何覆盖层与视口 B-rep 材质。 */
    function setDisplayMode(mode) {
      displayMode = normalizeDisplayMode(mode)
      geoOverlay?.setDisplayMode?.(displayMode)
      view?.setDisplayMode?.(displayMode)
      displayStatusHandle?.update?.()
      api.refreshRibbon?.()
      return displayMode
    }

    /** 显示模式命令：着色 → 线框 → 半透明 → 着色。 */
    function cycleDisplayMode() {
      const next = setDisplayMode(nextDisplayMode(displayMode))
      notify(t('cad3d.index.display-mode-p0', { p0: displayModeLabel(next) }), 'info')
      return { ok: true, mode: next }
    }

    /** 开关斑马线分析；只影响面/曲面/网格材质。 */
    function setZebraEnabled(enabled) {
      zebraEnabled = enabled === true
      geoOverlay?.setZebra?.(zebraEnabled)
      zebraStatusHandle?.update?.()
      api.refreshRibbon?.()
      return zebraEnabled
    }

    function toggleZebra() {
      const next = setZebraEnabled(!zebraEnabled)
      notify(t('cad3d.index.zebra-analysis-p0', { p0: next ? t('cad3d.index.enabled') : t('cad3d.index.disabled') }), 'info')
      return { ok: true, enabled: next }
    }

    /**
     * 设置 Gumball 开关：写本机偏好 + 让视口立即隐藏/重建手柄。
     *
     * 这里**不**改选择、不调 `geoSession`：关闭只是覆盖层少一层辅助物。持久化
     * 失败（隐私模式/配额）不阻止本次开关生效，但给出可读警告，避免用户以为
     * “下次打开还会是关的”。
     */
    function setGumballEnabled(enabled, options = {}) {
      const next = gumballState.setEnabled(enabled === true)
      const saved = writeGumballEnabled(gumballStorage, next.enabled)
      geoOverlay?.setGumballEnabled?.(next.enabled)
      gumballStatusHandle?.update?.()
      api.refreshRibbon?.()
      if (options.silent !== true) {
        if (saved.ok !== true) notify(saved.message, 'warn')
        else notify(t('cad3d.index.gumball-p0', { p0: next.enabled ? t('cad3d.index.enabled') : t('cad3d.index.disabled') }), 'info')
      }
      return { ok: true, enabled: next.enabled, persisted: saved.ok === true }
    }

    function toggleGumball() {
      return setGumballEnabled(gumballState.get().enabled !== true)
    }

    /** 剖切对话框的入口动作：带上当前状态与“切得到模型”的 offset 参考范围。 */
    function openSectionDialogAction() {
      const limits = sectionOffsetLimits(collectBounds(geoSession.getState().document))
      return openSectionDialog(api, {
        section: sectionState,
        cplaneLabel: cplaneLabel(activeCPlane, activeCPlaneName),
        limits,
        apply: applySectionValues,
      })
    }

    /** 切到预设平面（命令入口）；成功提示与状态项更新都在这里统一做。 */
    function setCPlanePreset(key) {
      const preset = CPLANE_PRESETS[key]
      if (preset === undefined) {
        return { ok: false, message: `未知的工作平面：${key}。` }
      }
      // 预设切换清空命名：从「斜屋面」点回 World 后，状态栏不能还带着旧名字。
      const applied = applyCPlane(preset, null)
      notify(t('cad3d.index.cplane-switched-p0', { p0: cplaneLabel(activeCPlane) }), 'info')
      return applied
    }

    /** 保存对话框：当前平面提交时现取；重名确认由对话框内联完成。 */
    function openCPlaneSaveDialogAction() {
      return openCPlaneSaveDialog(api, {
        plane: activeCPlane,
        activeName: activeCPlaneName,
        store: cplaneStore,
        getPlane: () => activeCPlane,
        // 保存成功才把当前平面记成“有名字”；失败时对话框留窗显示原文。
        onSaved: (result) => {
          if (result?.ok !== true || !result.entry) return
          activeCPlaneName = result.entry.name
          cplaneStatusHandle?.update?.()
          api.refreshRibbon?.()
        },
      })
    }

    /** 管理对话框：加载成功即切换并在状态栏显示保存名；删除只动本机存储。 */
    function openCPlaneManageDialogAction() {
      return openCPlaneManageDialog(api, {
        store: cplaneStore,
        activeName: activeCPlaneName,
        onLoad: (name) => loadNamedCPlane(name),
        onDelete: (name) => removeNamedCPlane(name),
      })
    }

    const cplaneActions = {
      world: () => setCPlanePreset('world'),
      top: () => setCPlanePreset('top'),
      front: () => setCPlanePreset('front'),
      right: () => setCPlanePreset('right'),
      // 重置 = 回到默认 World XY（与 Rhino 的「重设工作平面」同一语义）。
      reset: () => setCPlanePreset('world'),
      set: () => beginCPlaneSet(),
      save: () => openCPlaneSaveDialogAction(),
      manage: () => openCPlaneManageDialogAction(),
      list: () => listNamedCPlanes(),
      // P271：网格只控制显示；on/off 幂等，toggle 返回切换后的状态。
      gridToggle: () => {
        const enabled = toggleCPlaneGrid()
        notify(t('cad3d.index.cplane-grid-p0', { p0: enabled ? t('cad3d.index.shown-2') : t('cad3d.index.hidden-2') }), 'info')
        return { ok: true, enabled }
      },
      gridOn: () => {
        const enabled = setCPlaneGridEnabled(true)
        notify(t('cad3d.index.cplane-grid-shown'), 'info')
        return { ok: true, enabled }
      },
      gridOff: () => {
        const enabled = setCPlaneGridEnabled(false)
        notify(t('cad3d.index.cplane-grid-hidden-picking-snapping-are'), 'info')
        return { ok: true, enabled }
      },
    }

    /** 显示分析命令的动作（M7）：对话框/开关/循环，全部落到上面的状态函数。 */
    const viewActions = {
      sectionDialog: () => openSectionDialogAction(),
      toggleZebra: () => toggleZebra(),
      cycleDisplay: () => cycleDisplayMode(),
    }
    const viewCommands = createGeoViewCommands({
      getDisplayMode: () => displayMode,
      isZebraEnabled: () => zebraEnabled,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: viewActions,
    })

    /** Gumball 开关的命令动作（P270）：功能区/命令行/状态栏走同一条路径。 */
    const gumballActions = {
      toggle: () => toggleGumball(),
      on: () => setGumballEnabled(true),
      off: () => setGumballEnabled(false),
    }
    const gumballCommands = createGeoGumballCommands({
      isGumballEnabled: () => gumballState.get().enabled,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: gumballActions,
    })

    /* ──────────────── 编组（P212） ──────────────── */

    /** 命中组内任一对象 → 整组展开（未过过滤器，框选提示需要原始数量）。 */
    function expandGroupSelectionRaw(ids) {
      return expandSelectionByGroup(geoSession.getState().document, ids)
    }

    /** 单击/框选命中组内任一对象时，把整组并入选择（再过滤类型/图层过滤器）。 */
    function expandedGroupSelection(ids) {
      return applySelectionFilters(expandGroupSelectionRaw(ids))
    }

    /** 编组命令：提交时用“打开时的选择”创建/并入文档组（一条 undo）。 */
    function openGroupDialogFor() {
      const state = geoSession.getState()
      const reason = groupSelectionReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const ids = [...selectedObjectIds(state)]
      return openGroupDialog(api, {
        document: state.document,
        selectionText: selectionText(ids),
        perform: async (name) => {
          // 对话框是非模态的：提交时重读文档，但目标仍是打开时那批 id。
          const current = geoSession.getState()
          const built = groupActionForSelection(current.document, ids, name)
          if (built.ok !== true) return built
          const result = await geoSession.applyGroups([built.action])
          if (!result.ok) return result
          return {
            ok: true,
            id: result.id,
            name: built.name,
            count: built.ids.length,
            ids: built.ids,
          }
        },
        onSaved: () => {
          // 文档/选择变化已由会话订阅刷新状态栏；这里只让功能区重算启用态。
          api.refreshRibbon?.()
          refreshProjectBrowser()
        },
      })
    }

    /**
     * 取消编组：把选中对象从所有文档组里摘掉，同一条 undo 清理旧
     * `style.group`；组空了就删除。文档组 + 旧编组混合也仍是一条 undo。
     */
    async function ungroupSelection() {
      const state = geoSession.getState()
      const reason = ungroupSelectionReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const plan = ungroupPlan(state.document, selectedObjectIds(state))
      if (plan.ok !== true) return plan
      const result = await geoSession.applyGroups(plan.actions, plan.clearLegacyObjectIds)
      if (result.ok !== true) return result
      const count = plan.actions.reduce(
        (sum, action) => sum + (action.op === 'update' ? action.objectIds.length : 0),
        0,
      )
      notify(
        t('cad3d.index.ungrouped-group-p0', { p0: plan.names.length > 0 ? plan.names.join('、') : t('cad3d.index.legacy-group') }) +
          t('cad3d.index.p0-one-undo', { p0: count > 0 ? t('cad3d.index.kept-p0-other-members', { p0: count }) : '' }),
        'info',
      )
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return { ok: true, actions: plan.actions.length, names: plan.names }
    }

    /** 选择同组：选中对象涉及的每个组都展开为全体成员（过隐藏/锁定/过滤器）。 */
    function selectSameGroup() {
      const state = geoSession.getState()
      const reason = selectGroupReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const names = groupNamesOf(selectedObjects(state), state.document)
      const candidates = []
      const seen = new Set()
      for (const name of names) {
        for (const id of groupMembers(state.document, name)) {
          if (seen.has(id)) continue
          seen.add(id)
          candidates.push(id)
        }
      }
      const filtered = applySelectionFilters(candidates)
      geoSession.selectMany(filtered)
      const selected = geoSession.getSelectedIds()
      const excluded = candidates.length - selected.length
      notify(
        t('cad3d.index.selected-group-p0-p1-objects', { p0: names.join('、'), p1: selected.length }) +
          `${excluded > 0 ? t('cad3d.index.p0-in-the-group-are-hidden-locked-excluded-by', { p0: excluded }) : ''}。`,
        'info',
      )
      return { ok: true, ids: selected, groups: names, excluded }
    }

    /** 重命名文档组：只改名称，成员不变；重名拒绝（不合并）。 */
    function renameGroupAction(groupId) {
      const state = geoSession.getState()
      const group = documentGroupList(state.document).find((candidate) => candidate.id === groupId)
      if (group === undefined) {
        return { ok: false, message: `文档组 ${groupId} 不存在。` }
      }
      return openGroupRenameDialog(api, {
        document: state.document,
        group: { id: group.id, name: group.name, objectIds: group.objectIds },
        perform: async (name) => {
          const result = await geoSession.applyGroups([{ op: 'update', id: group.id, name }])
          if (!result.ok) return result
          return { ...result, name }
        },
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 删除文档组成员关系：组本身删除，不改对象几何/图层。 */
    async function deleteGroupAction(groupId) {
      const state = geoSession.getState()
      const group = documentGroupList(state.document).find((candidate) => candidate.id === groupId)
      if (group === undefined) {
        return { ok: false, message: `文档组 ${groupId} 不存在。` }
      }
      const result = await geoSession.applyGroups([{ op: 'delete', id: group.id }])
      if (!result.ok) return result
      notify(t('cad3d.index.deleted-document-group-p0-p1-members-one-undo', { p0: group.name, p1: group.objectIds.length }), 'info')
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    /** 迁移旧 `style.group` 编组 → 文档组（创建 + 清旧字段同一条 undo）。 */
    async function migrateLegacyGroupsAction() {
      const state = geoSession.getState()
      const plan = migrateLegacyGroupsPlan(state.document)
      if (plan.ok !== true) return plan
      const result = await geoSession.applyGroups(plan.actions, plan.clearLegacyObjectIds)
      if (!result.ok) return result
      notify(
        t('cad3d.index.migrated-p0-legacy-groups-to-document-groups-p1', { p0: plan.names.length, p1: plan.names.join('、') }),
        'info',
      )
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    const groupActions = {
      dialog: () => openGroupDialogFor(),
      ungroup: () => ungroupSelection(),
      selectGroup: () => selectSameGroup(),
      rename: (groupId) => renameGroupAction(groupId),
      delete: (groupId) => deleteGroupAction(groupId),
      migrate: () => migrateLegacyGroupsAction(),
    }

    /* ──────────────── 选择集（R6） ──────────────── */

    /** 当前选择里出现块定义/未加载时给可操作原因（选择集成员必须是模型对象）。 */
    function selectionSetSaveReason(state) {
      if (!state.loaded || !isArchDocument(state.document)) return t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet')
      if (state.busy) return t('cad3d.session.another-geometry-operation-is-running-please')
      if (selectedObjectIds(state).length === 0) return '先选择对象再保存选择集。'
      for (const object of selectedObjects(state)) {
        if (isBlockDefinition(object)) {
          return `选中的 ${object.id} 是块定义（库对象），不能作为选择集成员；请选择实例或普通几何。`
        }
      }
      return null
    }

    /** 保存当前选择集（R6）：命名选择是当前选择的快照，同名覆盖成员。 */
    function saveSelectionSetAction() {
      const state = geoSession.getState()
      const reason = selectionSetSaveReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const ids = [...selectedObjectIds(state)]
      return openSelectionSetSaveDialog(api, {
        document: state.document,
        selectionText: selectionText(ids),
        perform: async (name) => {
          const current = geoSession.getState()
          const built = selectionSetActionForSelection(current.document, ids, name)
          if (built.ok !== true) return built
          const result = await geoSession.applySelectionSets([built.action])
          if (!result.ok) return result
          return {
            ok: true,
            id: result.id,
            name: built.name,
            count: built.count,
            replaced: built.replaced,
          }
        },
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 恢复选择集：按 id 把成员并回当前选择并过隐藏/锁定/过滤器。 */
    function restoreSelectionSetAction(selectionSetId) {
      const state = geoSession.getState()
      const rows =
        typeof selectionSetId === 'string' && selectionSetId !== ''
          ? selectionSetRows(state.document).filter((row) => row.id === selectionSetId)
          : selectionSetRows(state.document)
      if (typeof selectionSetId === 'string' && selectionSetId !== '' && rows.length === 0) {
        return { ok: false, message: `选择集 ${selectionSetId} 不存在。` }
      }
      const restore = (id) => {
        const current = geoSession.getState()
        const row = selectionSetRows(current.document).find((candidate) => candidate.id === id)
        if (row === undefined) return { ok: false, message: `选择集 ${id} 不存在。` }
        const existing = row.ids.filter((member) => findObject(current.document, member) !== undefined)
        const allowed = applySelectionFilters(existing)
        if (allowed.length === 0) {
          return {
            ok: false,
            message: `选择集「${row.name}」没有可恢复的对象（已删除或被隐藏/锁定/过滤器排除）。`,
          }
        }
        geoSession.selectMany(allowed)
        return {
          ok: true,
          name: row.name,
          count: allowed.length,
          excluded: existing.length - allowed.length,
        }
      }
      if (rows.length === 1 && typeof selectionSetId === 'string' && selectionSetId !== '') {
        return restore(rows[0].id)
      }
      return openSelectionSetRestoreDialog(api, {
        document: state.document,
        sets: rows,
        perform: (id) => restore(id),
        onSuccess: () => api.refreshRibbon?.(),
      })
    }

    /** 重命名选择集：成员不变；重名拒绝。 */
    function renameSelectionSetAction(selectionSetId) {
      const state = geoSession.getState()
      const set = selectionSetRows(state.document).find((row) => row.id === selectionSetId)
      if (set === undefined) return { ok: false, message: `选择集 ${selectionSetId} 不存在。` }
      return openSelectionSetRenameDialog(api, {
        document: state.document,
        set,
        perform: async (name) => {
          const result = await geoSession.applySelectionSets([{ op: 'update', id: set.id, name }])
          if (!result.ok) return result
          return { ...result, name }
        },
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 删除选择集：只删命名选择，不动文档对象。 */
    async function deleteSelectionSetAction(selectionSetId) {
      const state = geoSession.getState()
      const set = selectionSetRows(state.document).find((row) => row.id === selectionSetId)
      if (set === undefined) return { ok: false, message: `选择集 ${selectionSetId} 不存在。` }
      const result = await geoSession.applySelectionSets([{ op: 'delete', id: set.id }])
      if (!result.ok) return result
      notify(t('cad3d.index.deleted-selection-set-p0-one-undo', { p0: set.name }), 'info')
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    const selectionSetActions = {
      save: () => saveSelectionSetAction(),
      restore: (id) => restoreSelectionSetAction(id),
      rename: (id) => renameSelectionSetAction(id),
      delete: (id) => deleteSelectionSetAction(id),
    }

    /* ──────────────── 块（P241） ──────────────── */

    function selectedBlockObjects(state) {
      const document = state?.document
      if (!Array.isArray(document?.objects)) return []
      return (Array.isArray(state?.selectedIds) ? state.selectedIds : [])
        .map((id) => findObject(document, id))
        .filter((object) => object !== undefined)
    }

    /** 建议块名：避开已有定义（不区分大小写），给「块1、块2…」。 */
    function suggestBlockName(document) {
      const used = new Set(
        blockDefinitionsIn(document).map((definition) =>
          typeof definition.name === 'string' ? definition.name.trim().toLowerCase() : '',
        ),
      )
      for (let index = 1; index < 10000; index += 1) {
        const candidate = `块${index}`
        if (!used.has(candidate.toLowerCase())) return candidate
      }
      return `块${Date.now()}`
    }

    /**
     * 创建块：选中对象 → 命名 → 保留 / 替换。
     *
     * 保留：`session.create` 只建定义，一条 undo。
     * 替换：同一脚本事务里 create（定义 + 实例）再 delete 原对象，一条 undo；
     * 定义与实例 id 按共享的 `counters.block` 预测，响应回来逐项核对，不一致
     * 说明期间有并发写入——undo 并报错，而不是留下引用错定义的实例。
     */
    async function createBlockFromSelectionAction() {
      const state = geoSession.getState()
      const reason = blockCreateReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const selected = selectedBlockObjects(state)
      const ids = selected.map((object) => object.id)
      const selectionText = `当前选择 ${ids.length} 个对象（${selected
        .map((object) => (object.id === undefined ? '' : object.id))
        .join('、')}）`
      return openBlockCreateDialog(api, {
        session: geoSession,
        objectCount: ids.length,
        selectionText,
        suggestedName: suggestBlockName(state.document),
        perform: async (values) => {
          if (values.replace !== true) {
            const result = await geoSession.create({
              kind: 'block-definition',
              name: values.name,
              objects: ids,
            })
            if (!result.ok) return result
            // 保留模式下原对象还在模型空间，选择回到它们；定义只在左栏可见。
            geoSession.selectMany(ids)
            return {
              ok: true,
              name: values.name,
              definitionId: result.id,
              instanceId: null,
              replaced: false,
            }
          }
          const counters = state.document?.counters ?? {}
          const base = Number.isFinite(counters.block) ? counters.block : 0
          const definitionId = `blk-${base + 1}`
          const instanceId = `bin-${base + 2}`
          const result = await geoSession.script([
            {
              op: 'create',
              objects: [
                { kind: 'block-definition', name: values.name, objects: ids },
                { kind: 'block-instance', definitionId, insert: [0, 0, 0] },
              ],
            },
            { op: 'delete', ids },
          ])
          if (!result.ok) return result
          const created = Array.isArray(result.ids) ? result.ids : []
          if (!created.includes(definitionId) || !created.includes(instanceId)) {
            await geoSession.undo()
            return {
              ok: false,
              message: `创建块时文档被其它操作改动（预测 ${definitionId}/${instanceId}，实际 ${created.join('、') || t('cad3d.commandsession.none')}）；已撤销，请重试。`,
            }
          }
          geoSession.select(instanceId)
          return {
            ok: true,
            name: values.name,
            definitionId,
            instanceId,
            replaced: true,
          }
        },
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 插入块：选定义 / 插入点 / 旋转（度）/ 等比缩放；写入一条 create。 */
    function insertBlockAction(initialDefinitionId) {
      const state = geoSession.getState()
      const reason = blockInsertReason(state)
      if (reason !== null) return { ok: false, message: reason }
      const definitions = blockDefinitionsIn(state.document).map((definition) => ({
        id: definition.id,
        name: typeof definition.name === 'string' ? definition.name : '',
        label:
          typeof definition.name === 'string' && definition.name !== ''
            ? `${definition.name}（${definition.id}）`
            : definition.id,
      }))
      const selected = selectedBlockObjects(state)
      const preferred =
        typeof initialDefinitionId === 'string' && initialDefinitionId !== ''
          ? initialDefinitionId
          : selected.length === 1 && isBlockDefinition(selected[0])
            ? selected[0].id
            : undefined
      return openBlockInsertDialog(api, {
        session: geoSession,
        definitions,
        ...(preferred === undefined ? {} : { initialDefinitionId: preferred }),
        perform: (values) =>
          geoSession.create({
            kind: 'block-instance',
            definitionId: values.definitionId,
            insert: values.insert,
            rotation: values.rotation,
            scale: values.scale,
          }),
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 编辑块实例变换：只写 insert/rotation/scale，一条 update。 */
    function editBlockAction(explicitId) {
      const state = geoSession.getState()
      const id =
        typeof explicitId === 'string' && explicitId !== ''
          ? explicitId
          : state.selectedIds.length === 1
            ? state.selectedIds[0]
            : ''
      const instance = id === '' ? undefined : findObject(state.document, id)
      if (!isBlockInstance(instance)) {
        return { ok: false, message: '块实例变换需要恰好选中一个块实例。' }
      }
      const reason = blockEditReason(state)
      if (reason !== null && !(state.selectedIds.length === 1 && state.selectedIds[0] === id)) {
        return { ok: false, message: reason }
      }
      // 左栏行内「✎」可能直接点未选中的实例：先把它设为主选择，命令层与
      // 行内按钮因此共用同一条变换入口（面板/视口高亮也跟着切）。
      if (geoSession.getState().selectedIds.length !== 1 || geoSession.getState().selectedIds[0] !== instance.id) {
        geoSession.select(instance.id)
      }
      const definition = findBlockDefinition(state.document, instance.definitionId)
      return openBlockEditDialog(api, {
        session: geoSession,
        instance,
        ...(typeof definition?.name === 'string' ? { definitionName: definition.name } : {}),
        perform: (values) =>
          geoSession.update(instance.id, {
            insert: values.insert,
            rotation: values.rotation,
            scale: values.scale,
          }),
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /** 炸开选中/指定的块实例；成功后选择集切到展开出的普通对象。 */
    async function explodeBlockAction(explicitId) {
      const state = geoSession.getState()
      const id =
        typeof explicitId === 'string' && explicitId !== ''
          ? explicitId
          : state.selectedIds.length === 1
            ? state.selectedIds[0]
            : ''
      const object = id === '' ? undefined : findObject(state.document, id)
      if (!isBlockInstance(object)) {
        return { ok: false, message: '炸开块实例需要恰好选中一个块实例。' }
      }
      const result = await geoSession.explodeBlock(id)
      if (!result.ok) return result
      const warning =
        result.warnings.length > 0 ? `（${result.warnings.length} 条告警：${result.warnings.join('；')}）` : ''
      notify(t('cad3d.index.exploded-block-instance-p0-created-p1-objects-p2', { p0: id, p1: result.created.length, p2: warning }), 'info')
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    /** 块名（未命名定义回退 id），用于提示/对话框标题。 */
    function blockNameOf(definition) {
      return typeof definition?.name === 'string' && definition.name.trim() !== ''
        ? definition.name
        : typeof definition?.id === 'string'
          ? definition.id
          : ''
    }

    /** 当前块编辑会话的提示文案（命令禁用原因与状态栏共用一份）。 */
    function blockEditActiveMessage() {
      const editing = geoSession.getState().blockEdit
      if (editing === null || editing === undefined) return null
      return `正在编辑块定义「${blockNameOf(editing)}」；先保存或取消块编辑，再执行该操作。`
    }

    /**
     * 打开块定义编辑（P251/B3）。
     *
     * 行内「✎」带 id 直接进；功能区命令没有目标时弹选择框。进入后会话文档换成
     * 定义内部几何，后续创建/移动/删除命令都作用在这份临时文档上。
     */
    async function editBlockDefinitionAction(explicitId) {
      const state = geoSession.getState()
      const active = blockEditActiveMessage()
      if (active !== null) return { ok: false, message: active }
      const definitions = blockDefinitionsIn(state.document).map((definition) => ({
        id: definition.id,
        name: typeof definition.name === 'string' ? definition.name : '',
        label:
          typeof definition.name === 'string' && definition.name !== ''
            ? `${definition.name}（${definition.id}）`
            : definition.id,
      }))
      if (definitions.length === 0) {
        return { ok: false, message: t('cad3d.dialog.the-document-has-no-block-definitions-yet') }
      }
      const wanted =
        typeof explicitId === 'string' && explicitId !== ''
          ? definitions.find((definition) => definition.id === explicitId)
          : undefined
      if (wanted === undefined) {
        return openBlockDefinitionEditDialog(api, {
          session: geoSession,
          definitions,
          perform: (definitionId) => enterBlockEdit(definitionId),
        })
      }
      return enterBlockEdit(wanted.id)
    }

    /** 真正进入块编辑并刷新 UI；保存/取消入口与浏览器横幅共用这一条路径。 */
    async function enterBlockEdit(definitionId) {
      const result = await geoSession.openBlockDefinition(definitionId)
      if (!result.ok) return result
      const editing = result.blockEdit
      notify(
        t('cad3d.index.editing-block-definition-p0-p1-local-objects', { p0: blockNameOf(editing), p1: editing?.objectCount ?? 0 }) +
          t('cad3d.index.save-writes-back-to-the-definition-one-undo'),
        'info',
      )
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return { ok: true, blockEdit: editing }
    }

    /** 保存块编辑：名称可选；成功后回到真实文档并提示实例已随动。 */
    async function saveBlockEditAction(name) {
      const active = geoSession.getState().blockEdit
      if (active === null) return { ok: false, message: t('cad3d.session.not-currently-in-block-edit-mode') }
      const result = await geoSession.saveBlockEdit(name)
      if (!result.ok) return result
      notify(
        t('cad3d.index.saved-block-definition-p0', { p0: result.name === '' ? active.id ?? result.definitionId : result.name }) +
          t('cad3d.index.p0-local-objects-one-undo-instances-updated', { p0: result.objectCount }),
        'info',
      )
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    /** 取消块编辑：丢弃临时文档；真实文档与历史不变。 */
    async function cancelBlockEditAction() {
      const active = geoSession.getState().blockEdit
      if (active === null) return { ok: false, message: t('cad3d.session.not-currently-in-block-edit-mode') }
      const result = await geoSession.cancelBlockEdit()
      if (!result.ok) return result
      notify(t('cad3d.index.canceled-block-editing-p0-the-document-is', { p0: active.name === '' ? '' : `「${active.name}」` }), 'info')
      refreshProjectBrowser()
      api.refreshRibbon?.()
      return result
    }

    /** 重命名块定义：一条 update，实例通过 definitionId 自动跟随新名字。 */
    function renameBlockDefinitionAction(definitionId) {
      const document = geoSession.getState().document
      const definition = findBlockDefinition(document, definitionId)
      if (definition === undefined) {
        return { ok: false, message: `块定义 ${definitionId} 不存在。` }
      }
      return openBlockRenameDialog(api, {
        session: geoSession,
        definition: {
          id: definition.id,
          name: typeof definition.name === 'string' ? definition.name : '',
        },
        perform: (name) => geoSession.update(definition.id, { name }),
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    /**
     * 删除块定义：确认框只负责确认；引用保护是服务端 409（带 referrers），
     * 对话框会把原文留在错误条里，用户据此先处理实例。
     */
    function deleteBlockDefinitionAction(definitionId) {
      const document = geoSession.getState().document
      const definition = findBlockDefinition(document, definitionId)
      if (definition === undefined) {
        return { ok: false, message: `块定义 ${definitionId} 不存在。` }
      }
      const instanceCount = blockDefinitionInstanceCount(document, definition.id)
      return openBlockDeleteDialog(api, {
        session: geoSession,
        definition: {
          id: definition.id,
          name: blockNameOf(definition),
        },
        instanceCount,
        perform: () => geoSession.remove(definition.id),
        onSuccess: () => {
          refreshProjectBrowser()
          api.refreshRibbon?.()
        },
      })
    }

    const blockActions = {
      create: () => createBlockFromSelectionAction(),
      insert: (definitionId) => insertBlockAction(definitionId),
      explode: (id) => explodeBlockAction(id),
      edit: (id) => editBlockAction(id),
      // P251/B3：打开定义（编辑内部几何）/保存回定义/取消。
      editDefinition: (definitionId) => editBlockDefinitionAction(definitionId),
      saveEdit: (name) => saveBlockEditAction(name),
      cancelEdit: () => cancelBlockEditAction(),
      renameDefinition: (definitionId) => renameBlockDefinitionAction(definitionId),
      deleteDefinition: (definitionId) => deleteBlockDefinitionAction(definitionId),
    }

    /* ──────────────── 命名视图（P212） ──────────────── */

    /** 当前相机快照：覆盖层是主入口（它拿得到控制器的 target）；视口兜底。 */
    function currentCameraState() {
      const overlayState = geoOverlay?.cameraState?.()
      if (overlayState !== null && overlayState !== undefined) return overlayState
      return view?.cameraState?.() ?? null
    }

    function refreshViewStatus() {
      viewStatusHandle?.update?.()
      api.refreshRibbon?.()
      refreshProjectBrowser()
    }

    /**
     * 手动旋转/缩放/切标准视图后，当前相机不再是“已加载的命名视图”：
     * 清掉名字，状态栏不撒谎。加载过程中的 controls change 由 `applyingNamedView`
     * 抑制（那时 activeViewName 还没写入，本身也不会误清）。
     */
    function handleViewCameraChanged() {
      if (applyingNamedView) return
      if (activeViewName === null) return
      if (camerasMatch(currentCameraState(), activeViewSnapshot)) return
      activeViewName = null
      activeViewSnapshot = null
      refreshViewStatus()
    }

    /** 保存当前视图：相机缺失时给可操作错误，不写存储。 */
    function saveCurrentNamedView(name) {
      const camera = currentCameraState()
      if (camera === null) {
        return { ok: false, message: t('cad3d.dialog.the-3d-viewport-is-not-ready-the-view-cannot-be') }
      }
      const result = viewStore.save(name, camera, displayMode)
      if (result.ok !== true) return result
      activeViewName = result.entry.name
      activeViewSnapshot = camera
      refreshViewStatus()
      return result
    }

    /** 按名称加载命名视图：恢复相机（可选显示模式），状态栏显示名字。 */
    function loadNamedView(name) {
      const result = viewStore.load(name)
      if (result.ok !== true) return result
      const overlay = geoOverlay
      if (overlay === null || typeof overlay.setCameraState !== 'function') {
        return { ok: false, message: '三维视口尚未就绪，无法加载视图。' }
      }
      let applied
      applyingNamedView = true
      try {
        applied = overlay.setCameraState(result.camera)
      } finally {
        applyingNamedView = false
      }
      if (applied?.ok !== true) {
        return {
          ok: false,
          message:
            typeof applied?.message === 'string' && applied.message !== ''
              ? applied.message
              : `加载视图「${result.name}」失败。`,
        }
      }
      // 显示模式是视图状态的一部分；老数据没有该字段时保持当前模式。
      if (result.displayMode !== undefined) setDisplayMode(result.displayMode)
      activeViewName = result.name
      activeViewSnapshot = currentCameraState()
      refreshViewStatus()
      notify(t('cad3d.index.loaded-view-p0', { p0: result.name }), 'info')
      return result
    }

    /** 删除命名视图；删的是当前视图时状态栏退回「自由」。 */
    function removeNamedView(name) {
      const result = viewStore.remove(name)
      if (result.ok !== true) return result
      if (
        activeViewName !== null &&
        activeViewName.toLowerCase() === result.name.toLowerCase()
      ) {
        activeViewName = null
        activeViewSnapshot = null
        refreshViewStatus()
      }
      notify(t('cad3d.index.deleted-view-p0', { p0: result.name }), 'info')
      return result
    }

    /** 只读列表：有数据/空列表都给一句可读回执。 */
    function listNamedViews() {
      const result = viewStore.list()
      if (result.ok !== true) return result
      const names = result.views.map((entry) => entry.name)
      notify(
        names.length === 0
          ? t('cad3d.index.no-saved-named-views-on-this-machine-yet-use')
          : t('cad3d.index.named-views-saved-on-this-machine-p0-p1', { p0: names.length, p1: names.join('、') }),
        'info',
      )
      return result
    }

    /** 保存对话框：提交时现取相机；重名确认由对话框内联完成。 */
    function openNamedViewSaveDialogAction() {
      return openNamedViewSaveDialog(api, {
        store: viewStore,
        activeName: activeViewName,
        getCamera: () => currentCameraState(),
        getDisplayMode: () => displayMode,
        onSaved: (result) => {
          // 保存后当前相机就是该视图：状态栏直接显示名字；手动旋转后由
          // handleViewCameraChanged 清掉。
          if (result?.ok === true && result.entry) {
            activeViewName = result.entry.name
            activeViewSnapshot = currentCameraState()
          }
          refreshViewStatus()
        },
      })
    }

    /** 管理对话框：加载成功即恢复相机并显示名字；删除只动本机存储。 */
    function openNamedViewManageDialogAction() {
      return openNamedViewManageDialog(api, {
        store: viewStore,
        activeName: activeViewName,
        onLoad: (name) => loadNamedView(name),
        onDelete: (name) => removeNamedView(name),
      })
    }

    const namedViewActions = {
      save: () => openNamedViewSaveDialogAction(),
      manage: () => openNamedViewManageDialogAction(),
      list: () => listNamedViews(),
    }

    const groupCommands = createGeoGroupCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: groupActions,
    })

    /** R6：选择集命令（保存/恢复/管理器）与组命令并列在「编辑」分组。 */
    const selectionSetCommands = createGeoSelectionSetCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        save: () => selectionSetActions.save(),
        restore: (id) => {
          const result = selectionSetActions.restore(id)
          // 管理器/命令都要能看到恢复结果；对话框路径由 onSuccess 通知。
          if (result !== null && typeof result === 'object' && result.ok === true) {
            notify(
              t('cad3d.dialog.restored-selection-set-p0-p1-objects', { p0: result.name ?? '', p1: result.count ?? 0 }) +
                `${(result.excluded ?? 0) > 0 ? t('cad3d.dialog.p0-hidden-locked-excluded-by-filter', { p0: result.excluded }) : ''}。`,
              'info',
            )
          }
          return result
        },
        manager: () => {
          projectBrowser?.showTab?.('groups')
          return { ok: true }
        },
      },
    })

    const namedViewCommands = createGeoNamedViewCommands({
      canSave: () => view !== null && geoOverlay !== null,
      storageAvailable: () => viewStorage !== null,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: namedViewActions,
    })

    /**
     * 图层命令/面板共用的动作。目标层 = 面板选中的层，其次当前层：
     * 点名传入 `layerId`（面板行按钮）时优先用它，命令未传参数时走同一套回退。
     */
    function resolveLayerId(explicit) {
      if (typeof explicit === 'string' && explicit !== '') return explicit
      const state = geoSession.getState()
      if (state.selectedLayerId !== null) return state.selectedLayerId
      return currentLayer(state.document)?.id ?? null
    }

    function layerNameById(id) {
      const layers = geoSession.getState().document?.layers
      const layer = Array.isArray(layers) ? layers.find((item) => item?.id === id) : undefined
      return typeof layer?.name === 'string' && layer.name !== '' ? layer.name : id
    }

    const layerActions = {
      newLayer: () => openLayerNewDialog(api, { session: geoSession }),
      renameLayer: (layerId) => {
        const id = resolveLayerId(layerId)
        if (id === null) return { ok: false, message: '先在图层面板选择一个图层。' }
        return openLayerEditDialog(api, { session: geoSession, layerId: id, mode: 'rename' })
      },
      colorLayer: (layerId) => {
        const id = resolveLayerId(layerId)
        if (id === null) return { ok: false, message: '先在图层面板选择一个图层。' }
        return openLayerEditDialog(api, { session: geoSession, layerId: id, mode: 'color' })
      },
      deleteLayer: (layerId) => {
        const id = resolveLayerId(layerId)
        if (id === null) return { ok: false, message: '先在图层面板选择一个图层。' }
        const rows = layerRows(geoSession.getState().document)
        const layer = rows.find((row) => row.id === id)
        if (layer === undefined) {
          return { ok: false, message: t('cad3d.dialog.layer-p0-does-not-exist-and-cannot-be-deleted', { p0: id }) }
        }
        // 面板行按钮与功能区命令共用这一条入口：层上有对象时先选迁移目标层。
        return openDeleteLayerDialog(api, { session: geoSession, layer, layers: rows })
      },
      setCurrentLayer: async () => {
        const id = resolveLayerId()
        if (id === null) return { ok: false, message: '先在图层面板选择一个图层。' }
        const result = await geoSession.setCurrentLayer(id)
        if (!result.ok) return result
        notify(t('cad3d.index.current-layer-switched-to-p0', { p0: layerNameById(id) }), 'info')
        return result
      },
      assignLayer: () => openAssignLayerDialog(api, { session: geoSession }),
    }

    /**
     * 视口实体拾取的语义（视口只报"命中什么"，命令层决定怎么选）：
     *  - 单击：替换选中体，并清空面选择（整个体＝抽壳的封闭空腔口径）；
     *  - Ctrl/⌘+单击：加选/取消（截面要两个体）；
     *  - Alt+单击：在主选中体上拾取一个 B-Rep 面（再点同一个面取消）。
     */
    function handleBodyPick(hit, modifiers = {}) {
      if (hit !== null && brepPromptSession?.isActive?.() === true) {
        if (
          brepPromptSession.pickBody({
            bodyId: hit.bodyId,
            faceId: hit.faceId ?? null,
          }) === true
        ) {
          return
        }
      }
      if (hit === null) {
        session.selectBody(null)
        return
      }
      // P312：SDF 预览画在实体前面且半透明；同一像素两者都命中时优先 SDF，
      // 否则点 SDF 会选中它背后的实体并把 SDF 选择清掉（P301 回归实测）。
      if (Number.isFinite(modifiers.clientX) && Number.isFinite(modifiers.clientY)) {
        const front = geoOverlay?.pickAt?.(modifiers.clientX, modifiers.clientY) ?? null
        if (front?.kind === 'sdf') return
      }
      if (modifiers.facePick === true) {
        const state = session.getState()
        if (String(state.selectedBodyId) !== String(hit.bodyId)) {
          const selected = session.selectBody(hit.bodyId)
          if (!selected.ok) {
            notify(selected.message, 'error')
            return
          }
        }
        if (hit.faceId === null) {
          notify(
            t('cad3d.index.the-face-number-of-body-p0-cannot-be-determined', { p0: hit.bodyId }) +
              t('cad3d.index.this-click-selected-only-the-body'),
            'error',
          )
          return
        }
        const result = session.selectFace(hit.faceId)
        if (!result.ok) notify(result.message, 'error')
        return
      }
      const result =
        modifiers.additive === true
          ? session.toggleBodySelection(hit.bodyId)
          : session.selectBody(hit.bodyId)
      if (!result.ok) {
        notify(result.message, 'error')
        return
      }
      // 实体是独立选择：清掉文档对象与 SDF，避免右栏同时显示两类对象。
      if (geoSession.getState().selectedIds.length > 0) geoSession.select(null)
      if (selectedSdfObject() !== null) sdfSession.select(null)
    }

    /* ── P312：实体 / SDF 的 Gumball 与框选（文档对象之外的两种选择） ── */

    /** 当前实体选择（solid 会话）。 */
    function selectedSolidBodyIds() {
      const state = session.getState()
      return Array.isArray(state.selectedBodyIds) ? state.selectedBodyIds : []
    }

    /** 当前 SDF 选择对象；没有选中返回 null。 */
    function selectedSdfObject() {
      const state = sdfSession.getState()
      if (typeof state.selectedId !== 'string' || state.selectedId === '') return null
      return (Array.isArray(state.objects) ? state.objects : []).find(
        (object) => object.id === state.selectedId,
      ) ?? null
    }

    /** 选中实体/文档对象/SDF 是互斥的三套选择：换到其中一类就清掉另外两类。 */
    function clearExternalSelection() {
      if (selectedSolidBodyIds().length > 0) session.selectBody(null)
      if (selectedSdfObject() !== null) sdfSession.select(null)
    }

    /** 外部目标的 world AABB 并集中心（实体多选时合并；SDF 用预览 bounds）。 */
    function externalCenterOf(boxes) {
      if (!Array.isArray(boxes) || boxes.length === 0) return null
      const min = [Infinity, Infinity, Infinity]
      const max = [-Infinity, -Infinity, -Infinity]
      for (const box of boxes) {
        if (!box || !Array.isArray(box.min) || !Array.isArray(box.max)) return null
        for (let axis = 0; axis < 3; axis += 1) {
          if (box.min[axis] < min[axis]) min[axis] = box.min[axis]
          if (box.max[axis] > max[axis]) max[axis] = box.max[axis]
        }
      }
      if (![...min, ...max].every((value) => Number.isFinite(value))) return null
      return [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2]
    }

    /**
     * 视口 Gumball 的**外部目标**（P312）。
     *
     * 文档对象选择优先：有曲线/点/面被选中时不显示外部手柄，避免同一个
     * Gumball 同时代表两类目标。没有文档选择时，依次看实体、SDF：
     *  - 实体：任意一个被隐藏就不显示（“看不见的东西不能拖”）；
     *  - SDF：只有当前对象的预览网格在视口里才显示；没有预览是明确不可用，
     *    不画一个拖不动的假手柄。
     */
    function externalGumballInfo() {
      if (geoSession.getState().selectedIds.length > 0) return null
      // SDF 创建/组合对话框会在已有实体选择时选中新 SDF；SDF 优先，避免
      // “刚建的 SDF 却显示实体的 Gumball”。反过来点实体时已经清掉 SDF 选择。
      const sdfObject = selectedSdfObject()
      if (sdfObject !== null) {
        const preview = geoOverlay?.sdfPreviewInfo?.() ?? null
        if (preview?.visible === true && preview.objectId === sdfObject.id) {
          const center = externalCenterOf([preview.bounds])
          if (center !== null) {
            return {
              kind: 'sdf',
              ids: [sdfObject.id],
              center,
              objects: geoOverlay?.sdfPreviewObjects?.() ?? [],
            }
          }
        }
      }
      const bodyIds = selectedSolidBodyIds()
      if (bodyIds.length > 0) {
        const infos = bodyIds
          .map((id) => geoOverlay?.bodyInfo?.(id) ?? null)
          .filter((info) => info !== null)
        if (infos.length === 0 || infos.some((info) => info.visible !== true)) return null
        const center = externalCenterOf(infos)
        if (center === null) return null
        return {
          kind: 'solid',
          ids: bodyIds.map(String),
          center,
          objects: geoOverlay?.bodyObjects?.(bodyIds) ?? [],
        }
      }
      return null
    }

    /** Gumball op → `/api/solid/transform` 请求体（单轴/均匀缩放）。 */
    function solidTransformSpec(op) {
      if (op?.kind === 'move') return { translate: [...op.delta] }
      if (op?.kind === 'rotate') {
        return {
          rotate: {
            axis: [...op.axis],
            angle: op.angle,
            ...(Array.isArray(op.center) ? { center: [...op.center] } : {}),
          },
        }
      }
      if (op?.kind === 'scale') {
        // 内核的 scale 绕原点；Gumball 绕选中中心 → 用等效平移补回中心。
        const center = Array.isArray(op.center) ? op.center : [0, 0, 0]
        const factor = op.factor
        return {
          scale: factor,
          translate: [
            (1 - factor) * center[0],
            (1 - factor) * center[1],
            (1 - factor) * center[2],
          ],
        }
      }
      return null
    }

    /** SDF 变换：绕中心旋转/缩放用 translate(-c) → 变换 → translate(c) 表示。 */
    async function applySdfGumballTransform(id, op, center) {
      const pivot = Array.isArray(center) ? center : [0, 0, 0]
      if (op?.kind === 'move') {
        return sdfSession.applyTransform('translate', id, { by: [...op.delta] })
      }
      const toOrigin = await sdfSession.applyTransform('translate', id, {
        by: [-pivot[0], -pivot[1], -pivot[2]],
      })
      if (toOrigin.ok !== true) return toOrigin
      let result
      if (op?.kind === 'rotate') {
        const angle = op.angle
        result = await sdfSession.applyTransform('rotate', id, {
          euler: [op.axis[0] * angle, op.axis[1] * angle, op.axis[2] * angle],
        })
      } else if (op?.kind === 'scale') {
        result = await sdfSession.applyTransform('scale', id, { by: op.factor })
      } else {
        return { ok: false, message: '未知的 Gumball 变换类型。' }
      }
      if (result.ok !== true) return result
      return sdfSession.applyTransform('translate', id, { by: [...pivot] })
    }

    /**
     * 实体/SDF 的 Gumball 松手提交。每次提交只写一个动作用户选择的目标：
     * 实体逐体 `transform`（内核 bodyId 不变），SDF 包一层节点后重新预览。
     * 失败时保留服务端原文，不用“已变换”盖过去。
     */
    async function handleExternalTransformCommit(request) {
      const op = request?.op
      const ids = Array.isArray(request?.ids) ? request.ids.filter((id) => typeof id === 'string') : []
      if (op === null || op === undefined || ids.length === 0) return
      if (request.target === 'solid') {
        const spec = solidTransformSpec(op)
        if (spec === null) return
        for (const id of ids) {
          const result = await session.transformBody(id, spec)
          if (result.ok !== true) {
            notify(result.message ?? t('cad3d.index.body-p0-transform-failed', { p0: id }), 'error')
            return
          }
        }
        return
      }
      if (request.target === 'sdf') {
        for (const id of ids) {
          const result = await applySdfGumballTransform(id, op, request.center)
          if (result.ok !== true) {
            notify(result.message ?? t('cad3d.index.sdf-object-p0-transform-failed', { p0: id }), 'error')
            return
          }
        }
        const preview = await sdfSession.preview()
        if (preview.ok !== true) {
          notify(t('cad3d.index.sdf-transform-applied-but-preview-failed-p0', { p0: preview.message ?? t('cad3d.index.the-kernel-returned-no-reason') }), 'warn')
        }
        return
      }
      notify(t('cad3d.index.the-current-selection-does-not-support-gumball'), 'warn')
    }

    /**
     * 视口几何拾取：命令拾取优先；否则按修饰键决定选择语义。
     *
     *  - 单击：替换选择；
     *  - Ctrl/⌘：切换该对象（多选）；
     *  - Shift：追加（已选中则保持）；
     *  - 空白：清空（框选由视口的拖拽路径自己处理，不走这里）。
     */
    /** 捕捉命中点没有对应点对象时（中点/中心/网格）：在该坐标建一个构造点。 */
    let snapCreating = false
    async function createSnapPointAndPick(hit) {
      if (snapCreating) return
      const point = hit?.snap?.point
      if (!Array.isArray(point) || point.length < 3) {
        notify(t('cad3d.index.invalid-snap-point-coordinates-construction'), 'error')
        return
      }
      snapCreating = true
      try {
        const created = await geoSession.create({ kind: 'point', point })
        if (!created.ok) {
          notify(created.message, 'error')
          return
        }
        notify(t('cad3d.index.created-construction-point-p1-at-p0', { p0: snapLabel(hit.snap.type), p1: created.id }), 'info')
        pickController.handlePick({ id: created.id, kind: 'point' })
      } finally {
        snapCreating = false
      }
    }

    /** 当前过滤器闸门：返回通过类型/图层的 id 列表（默认过滤器原样放行）。 */
    function applySelectionFilters(ids) {
      return filterIds(geoSession.getState().document, ids, selectionFilters.get())
    }

    /**
     * 网格子对象拾取（P200/P240/P255）：屏幕坐标 → 当前档位的子选择。
     *
     * 对象选择与命令选择阶段共用这一份解析，避免两处对“顶点/边/面怎么命中”
     * 出现第二套口径。`object` 只用于面的 `faceOfTriangle` 映射。
     */
    function meshSubSelectionForHit(hit, pointer, subMode, object) {
      if (hit === null || hit === undefined || hit.kind !== 'mesh' || typeof hit.id !== 'string') {
        return null
      }
      const pick =
        geoOverlay?.pickMeshSubObjectAt?.(
          pointer?.clientX ?? Number.NaN,
          pointer?.clientY ?? Number.NaN,
          subMode,
          hit.id,
        ) ?? null
      if (pick === null) return null
      if (subMode === 'vertex') {
        return { objectId: hit.id, kind: 'mesh-vertex', vertexIndex: pick.vertexIndex }
      }
      if (subMode === 'edge') {
        return {
          objectId: hit.id,
          kind: 'mesh-edge',
          edgeIndex: pick.edgeIndex,
          vertexA: pick.vertexA,
          vertexB: pick.vertexB,
        }
      }
      const geometry = decodeMeshGeometry(object)
      const polyFaceOfTriangle =
        geometry === null
          ? null
          : polyTopologyFromMesh(object, geometry.positions, geometry.indices)?.faceOfTriangle
      const faceMap = polyFaceOfTriangle ?? object?.faceOfTriangle
      const mapped = Number.isInteger(pick.faceIndex)
        ? { faceIndex: pick.faceIndex, mapped: true }
        : meshFaceFromTriangle(faceMap, pick.triangleIndex)
      return {
        objectId: hit.id,
        kind: 'mesh-face',
        faceIndex: mapped === null ? pick.triangleIndex : mapped.faceIndex,
        triangleIndex: pick.triangleIndex,
      }
    }

    /**
     * 多重曲面子对象拾取（P261）：面 = 三角形 → B-Rep 面号（文档逐面
     * triangleCount）；边 = 内核边折线的屏幕最近点。顶点不在 P2 能力内。
     */
    function polySurfaceSubSelectionForHit(hit, pointer, subMode, object) {
      if (hit === null || hit === undefined || hit.kind !== 'polysurface') return null
      if (typeof hit.id !== 'string') return null
      const pick =
        geoOverlay?.pickPolySurfaceSubObjectAt?.(
          pointer?.clientX ?? Number.NaN,
          pointer?.clientY ?? Number.NaN,
          subMode,
          hit.id,
        ) ?? null
      if (pick === null) return null
      if (subMode === 'face') {
        return { objectId: hit.id, kind: 'poly-face', faceIndex: pick.faceIndex }
      }
      if (subMode === 'edge') {
        return { objectId: hit.id, kind: 'poly-edge', edgeIndex: pick.edgeIndex }
      }
      return null
    }

    /** 子对象拾取统一入口：按命中对象的家族分派到网格 / 多重曲面解析。 */
    function subSelectionForHit(hit, pointer, subMode, object) {
      if (hit?.kind === 'polysurface') {
        return polySurfaceSubSelectionForHit(hit, pointer, subMode, object)
      }
      return meshSubSelectionForHit(hit, pointer, subMode, object)
    }

    /**
     * 子对象模式单击（P200/P240）：按当前档位命中顶点/边/三角面，返回 true
     * 表示这次点击已被消费。
     *
     * 规则：
     *  - 网格：按过滤器/锁定闸门后，视口用 Raycaster + 几何最近点拾取；面再经
     *    `meshFaceFromTriangle` 映射面号；
     *  - 无修饰点击替换选择；Ctrl/⌘ 切换该子对象；Shift 追加；
     *  - 非网格/空白：清空子选择并返回 false，交回普通选择路径（“点其它对象
     *    退出该子选择”——曲线/曲面选择不受子对象模式影响）；
     *  - 命中被过滤器排除的对象：清空选择 + 提示，不进入子选择。
     */
    function handleSubObjectPick(hit, modifiers = {}, pointer = null) {
      const state = geoSession.getState()
      const additive = modifiers.additive === true
      const append = modifiers.append === true
      // 多重曲面边在剪影/面外沿时射线打不到三角面（pickAt=null），但边折线
      // 仍在屏幕上；边档位先按“屏幕最近折线”兜底，不要求先命中面。
      if (
        subSelection.snapshot().subMode === 'edge' &&
        pointer !== null &&
        (hit === null || hit === undefined)
      ) {
        const edgePick =
          geoOverlay?.pickPolySurfaceSubObjectAt?.(
            pointer?.clientX ?? Number.NaN,
            pointer?.clientY ?? Number.NaN,
            'edge',
          ) ?? null
        if (edgePick !== null && typeof edgePick.id === 'string') {
          hit = { id: edgePick.id, kind: 'polysurface' }
        }
      }
      if (
        hit === null ||
        hit === undefined ||
        (hit.kind !== 'mesh' && hit.kind !== 'polysurface') ||
        typeof hit.id !== 'string'
      ) {
        // Ctrl/Shift 点空白不应把已有子选择清掉（与对象选择一致）。
        if (!additive && !append) subSelection.clearSelection()
        return false
      }
      const objectId = hit.id
      const object = findObject(state.document, objectId)
      if (object === undefined) {
        subSelection.clearSelection()
        return false
      }
      if (!objectMatchesFilter(object, selectionFilters.get())) {
        geoSession.select(null)
        subSelection.clearSelection()
        notify(t('cad3d.index.excluded-by-the-selection-filter'), 'warn')
        return true
      }
      const subMode = subSelection.snapshot().subMode
      const label = MESH_SUB_MODE_LABELS[subMode] ?? t('cad3d.index.sub-object')
      // P261：多重曲面没有“顶点子对象”可展示（B-Rep 顶点不是显示网格顶点），
      // 明说能力边界而不是悄悄退化成对象选择。
      if (hit.kind === 'polysurface' && subMode === 'vertex') {
        geoSession.select(objectId)
        subSelection.clearSelection()
        notify(t('cad3d.index.polysurface-sub-objects-support-faces-and-edges'), 'warn')
        return true
      }
      const selection = subSelectionForHit(hit, pointer, subMode, object)
      if (selection === null) {
        // 射线命中了对象却没落在可拾取的子对象上（面片很薄/指针在内部）：
        // 退化成对象选择，并明说“没有点中”，不伪造一个子对象。
        geoSession.select(objectId)
        subSelection.clearSelection()
        notify(
          hit.kind === 'polysurface' && subMode === 'face'
            ? t('cad3d.index.no-face-was-hit-this-polysurface-lacks-per-face') +
                t('cad3d.index.regenerate-the-polysurface-the-object-was')
            : t('cad3d.index.no-p0-was-hit-only-the-object-was-selected', { p0: label }),
          'warn',
        )
        return true
      }
      const applied = subSelection.applySubSelection(selection, modifiers)
      // 对象也在选择里：Gumball/属性面板仍然工作，只是额外高亮子对象。
      geoSession.select(objectId)
      if (applied.toggledOff) {
        notify(t('cad3d.index.deselected-p1-on-p0-p2-remaining', { p0: objectId, p1: label, p2: applied.count }), 'info')
      } else {
        const geometry = decodeMeshGeometry(object)
        const polyFaceOfTriangle =
          geometry === null
            ? null
            : polyTopologyFromMesh(object, geometry.positions, geometry.indices)?.faceOfTriangle
        const isMappedPoly =
          selection.kind === 'mesh-face' &&
          (polyFaceOfTriangle !== undefined && polyFaceOfTriangle !== null
            ? true
            : meshFaceFromTriangle(object.faceOfTriangle, selection.triangleIndex)?.mapped === true)
        const suffix =
          selection.kind === 'mesh-face' && !isMappedPoly ? '（三角形序号）' : ''
        notify(
          t('cad3d.index.sub-object-p0-p1-p2-p3-currently', { p0: objectId, p1: label, p2: suffix, p3: applied.count }) +
            t('cad3d.index.ctrl-toggles-shift-adds-esc-clears'),
          'info',
        )
      }
      return true
    }

    /**
     * 命令选择阶段的**子对象穿透拾取**（P310）。
     *
     * 子对象通道只接受特定对象 kind（`poly-face` / `poly-edge` → `polysurface`，
     * `mesh-*` → `mesh`）。鼠标底下最近的对象可能是提供不了该子对象的历史曲面
     * （P266 的删除保护会保留 `offset-surface` 引用者，它正好盖住基准面），
     * 默认 `pickAt` 会把它判给用户，命令只能按对象候选拒绝、`subCount = 0`。
     * 这里用命令声明的 kind 重取一次：不允许的命中被穿透，落到后面真正能提供
     * 子对象的对象上；没有允许对象时返回 null（与点空白同义：清空候选）。
     *
     * 只在**命令选择阶段 + 子对象模式 + 命令“只接受子对象”（`required`）**时
     * 过滤：`required` 命令（Split / Untrim 面 / ExtractSrf / 网格拆分…）的对象
     * 候选本来就会被拒绝，过滤只会把“点不中的对象”换成“能提供子对象的对象”。
     * 双通道命令（例如删除：对象或网格子对象都行）不过滤，仍保留“点其它对象
     * 切回对象候选”的既有语义；普通对象选择不传过滤参数，“最近者优先”不变。
     *
     * @returns {object|null} 过滤后的命中（可能为 null = 鼠标下没有允许对象）
     */
    function filteredSubObjectPick(hit, pointer, sessionState) {
      const subSnapshot = subSelection.snapshot()
      if (subSnapshot.mode !== true) return hit
      if (sessionState?.subRequired !== true) return hit
      const kinds = subSelectionObjectKinds(sessionState?.subKinds ?? null, subSnapshot.subMode)
      if (kinds.length === 0) return hit
      // 命中已经是允许对象：不用重取（保留 snap/locked 等命中附带信息）。
      if (hit !== null && hit !== undefined && kinds.includes(hit.kind)) return hit
      if (pointer === null || pointer === undefined) return hit
      // 空白点击（hit=null/undefined）不用重取：视口这次射线没有命中任何对象，
      // 重取也是空。
      if (hit === null || hit === undefined) return hit
      return (
        geoOverlay?.pickAt?.(
          pointer?.clientX ?? Number.NaN,
          pointer?.clientY ?? Number.NaN,
          { kinds },
        ) ?? null
      )
    }

    /**
     * 命令选择阶段（P242/C3）的单击：与普通选择共用“编组展开 + 过滤器 + 只让
     * 可见未锁定对象进入候选”的口径；命令声明了子对象能力且当前在子对象模式时，
     * 网格命中先走子对象通道（顶点/边/面），否则仍按对象候选。
     *
     * P310：子对象通道按命令允许的对象 kind 过滤射线命中并穿透（见
     * {@link filteredSubObjectPick}），被 offset/shell 引用者遮挡时能直接点中
     * 底下的多重曲面，不再要求用户先隐藏引用者。
     *
     * 所有失败都只更新提示行，不改文档、不清空已有候选——用户重选即可。
     */
    function handleCommandSelectionPick(hit, modifiers = {}, pointer = null) {
      const state = geoSession.getState()
      const sessionState = selectionController.state()
      const subEnabled = sessionState?.active === true && sessionState.subLabel !== null
      if (subEnabled) hit = filteredSubObjectPick(hit, pointer, sessionState)
      if (hit !== null && hit !== undefined && hit.locked === true) {
        selectionController.handlePick(hit, modifiers, [])
        return
      }
      // P261：边档位允许“射线没命中面、但屏幕落在边折线上”的选取（剪影边）。
      const subSnapshot = subSelection.snapshot()
      if (
        subSnapshot.mode === true &&
        subSnapshot.subMode === 'edge' &&
        pointer !== null &&
        (hit === null || hit === undefined)
      ) {
        const edgePick =
          geoOverlay?.pickPolySurfaceSubObjectAt?.(
            pointer?.clientX ?? Number.NaN,
            pointer?.clientY ?? Number.NaN,
            'edge',
          ) ?? null
        if (edgePick !== null && typeof edgePick.id === 'string') {
          hit = { id: edgePick.id, kind: 'polysurface' }
        }
      }
      if (hit === null || hit === undefined || typeof hit.id !== 'string') {
        selectionController.handlePick(hit ?? null, modifiers, [])
        return
      }
      const picked = findObject(state.document, hit.id)
      const subModeState = subSelection.snapshot()
      if (picked !== undefined && !objectMatchesFilter(picked, selectionFilters.get())) {
        notify(t('cad3d.index.excluded-by-the-selection-filter'), 'warn')
        return
      }
      if (
        subEnabled &&
        subModeState.mode === true &&
        (hit.kind === 'mesh' || hit.kind === 'polysurface')
      ) {
        const label = MESH_SUB_MODE_LABELS[subModeState.subMode] ?? t('cad3d.index.sub-object')
        const selection = subSelectionForHit(hit, pointer, subModeState.subMode, picked)
        if (selection === null) {
          notify(
            hit.kind === 'polysurface' && subModeState.subMode === 'face'
              ? t('cad3d.index.no-face-was-hit-this-polysurface-lacks-per-face-2')
              : t('cad3d.index.no-p0-was-hit-click-the-surface-again', { p0: label }),
            'warn',
          )
          return
        }
        selectionController.handleSubPick(selection, modifiers)
        return
      }
      // Ctrl/⌘ 只对当前命中对象做减选（不展开整组），Shift/无修饰按整组。
      const selectable = new Set(selectableObjectIds(state.document))
      const candidates =
        modifiers.additive === true
          ? [hit.id].filter((id) => selectable.has(id))
          : expandedGroupSelection([hit.id]).filter((id) => selectable.has(id))
      selectionController.handlePick(hit, modifiers, candidates)
    }

    function handleGeoPick(hit, modifiers = {}, pointer = null) {
      // 三点设置工作平面（P198）：有自己的“任意点”规则与 Esc 语义，先于选择/
      // 构造点拾取处理；否则空白处点击会走“建构造点再重放”的旧路径。
      if (cplanePickActive) {
        handleCPlanePick(hit, pointer)
        return
      }
      // P298：曲线提示会话在“点选目标段/曲线端部”阶段接管单击。命中点带
      // 世界坐标（pickAt 新增），修剪/延伸用它求目标参数；空白点击不清选择，
      // 避免把已选好的切割边/边界误清掉。
      if (curvePromptSession?.isActive?.() === true) {
        const promptState = curvePromptSession.state?.()
        const pickStage = promptState?.stage === 'pick'
        if (pickStage) {
          if (hit === null || hit === undefined || typeof hit.id !== 'string') {
            notify(t('cad3d.index.click-the-curve-itself-clicking-empty-space'), 'info')
            return
          }
          const point = Array.isArray(hit.point) ? hit.point : null
          if (point === null) {
            notify(t('cad3d.index.no-point-coordinates-were-returned-from-this'), 'warn')
            return
          }
          void curvePromptSession.pickAt(hit.id, point).then((result) => {
            if (result?.ok === false) notify(result.message ?? result.output ?? t('cad3d.index.pick-failed'), 'warn')
          })
          return
        }
      }
      // P242：命令进入选择阶段后，单击只改会话候选，不直接改文档选择。
      if (selectionController?.isActive?.() === true) {
        handleCommandSelectionPick(hit, modifiers, pointer)
        return
      }
      // 单次捕捉：这次拾取之后（无论命中与否）自动关闭。视口在 onPointerUp 里
      // 已经用“单次”状态算过捕捉命中，这里只负责消费状态。
      if (snapSettings.get().oneShot === true) snapSettings.consumeOneShot()
      // P301：SDF 预览网格可点选。SDF 树不在几何文档里，不能交给
      // `geoSession.select`（那会把命中 id 当成文档对象过滤掉），这里直接
      // 选中 SDF 会话对象；面板/状态栏由 sdf 订阅刷新。
      if (hit !== null && hit.kind === 'sdf') {
        if (extraPromptSession?.isActive?.() === true && extraPromptSession.pickSdf(hit.id) === true) {
          return
        }
        const selected = sdfSession.select(hit.id)
        if (selected.ok !== true) {
          notify(selected.message, 'error')
        } else {
          // 实体/SDF 与文档对象是两套选择：清掉旧的文档/实体选择，属性面板
          // 才不会同时显示“上一条曲线 + 这个 SDF”。
          if (geoSession.getState().selectedIds.length > 0) geoSession.select(null)
          if (selectedSolidBodyIds().length > 0) session.selectBody(null)
          notify(t('cad3d.index.selected-sdf-object-p0-client-session-not', { p0: hit.id }), 'info')
        }
        return
      }
      // 拾取模式下点选的是“构造点”，选择语义交给控制器；锁定对象的提示也由它给出。
      if (pickController.isActive() || (hit !== null && hit.locked === true)) {
        // 捕捉命中但没有点对象：先建构造点再重放这次拾取（不伪造“已选中”）。
        if (hit !== null && hit.kind === 'snap' && typeof hit.id !== 'string') {
          void createSnapPointAndPick(hit)
          return
        }
        pickController.handlePick(hit)
        return
      }
      // 子对象模式（P200/P240）：先处理“点在网格子对象上”，非网格再走普通选择。
      if (subSelection.get().mode === true && handleSubObjectPick(hit, modifiers, pointer)) return
      if (hit === null || hit === undefined || typeof hit.id !== 'string') {
        // 指针下真有实体时，这次点击已经由实体拾取处理；几何层的“空白”
        // 判断不能反过来把刚选中的实体清掉。
        const bodyHit =
          pointer !== null && typeof view?.pickBody === 'function'
            ? view.pickBody(pointer.clientX, pointer.clientY)
            : null
        if (bodyHit !== null) return
        geoSession.select(null)
        clearExternalSelection()
        return
      }
      // 文档对象与实体/SDF 互斥：选中曲线/点时清掉另外两类。
      clearExternalSelection()
      // 选择过滤器：被排除的对象不进入选择（提示后清空，和“点空白”一致）。
      const picked = findObject(geoSession.getState().document, hit.id)
      if (picked !== undefined && !objectMatchesFilter(picked, selectionFilters.get())) {
        geoSession.select(null)
        notify(t('cad3d.index.excluded-by-the-selection-filter'), 'warn')
        return
      }
      if (modifiers.additive === true) {
        // Ctrl/⌘ 点击 = 只切换这个成员，不展开整组（用户要单独编辑组内一个对象）。
        const inGroup = picked !== undefined && groupNamesOf([picked], state.document).length > 0
        geoSession.toggleSelect(hit.id)
        if (inGroup) {
          notify(t('cad3d.index.ctrl-click-select-only-group-member-p0-clicking', { p0: hit.id }), 'info')
        }
        return
      }
      if (modifiers.append === true) {
        // Shift 追加仍按“默认整组”处理：追加的是一整组，不是单个成员。
        const groupIds = expandedGroupSelection([hit.id])
        const current = geoSession.getSelectedIds()
        geoSession.selectMany([...current, ...groupIds.filter((id) => !current.includes(id))])
        return
      }
      // 默认单击：命中组内任一对象 → 选中整组（隐藏/锁定/过滤器成员被排除）。
      const expanded = expandedGroupSelection([hit.id])
      geoSession.selectMany(expanded)
    }

    /**
     * 框选结果（视口只负责“命中哪些 id”）：无修饰键 = 替换选择；
     * Ctrl/⌘ 或 Shift = 追加到当前选择。提示里带模式与数量（Rhino 命令行的口径）。
     *
     * P200 起先过选择过滤器：被排除的对象不进入选择，提示里给出排除数量。
     */
    /** 框选一次性提示的定时器（视口窄条，不堆 toast）。 */
    let boxHintTimer = null
    /**
     * 命令选择阶段（P242）的框选：命中 id 先按普通框选的口径编组展开、过过滤器、
     * 只留可见未锁定对象，再交给选择会话；类型不符的对象由会话逐个排除并报数。
     */
    function handleCommandSelectionBox(ids, modifiers = {}, mode = 'window') {
      const raw = Array.isArray(ids)
        ? ids.filter((id) => typeof id === 'string' && id !== '')
        : []
      const expandedRaw = expandGroupSelectionRaw(raw)
      const filtered = applySelectionFilters(expandedRaw)
      const state = geoSession.getState()
      const selectable = new Set(selectableObjectIds(state.document))
      const list = filtered.filter((id) => selectable.has(id))
      const handled = selectionController.handleBox(list, modifiers, mode)
      return {
        ok: handled?.ok !== false,
        ids: Array.isArray(handled?.ids) ? handled.ids : [],
        selected: Array.isArray(handled?.ids) ? handled.ids : [],
        excluded:
          filtered.length - list.length + (Number.isInteger(handled?.excluded) ? handled.excluded : 0),
      }
    }

    function handleBoxSelect(ids, modifiers = {}, mode = 'window', external = null) {
      if (selectionController?.isActive?.() === true) {
        return handleCommandSelectionBox(ids, modifiers, mode)
      }
      const raw = Array.isArray(ids)
        ? ids.filter((id) => typeof id === 'string' && id !== '')
        : []
      const bodyHits = Array.isArray(external?.bodies)
        ? external.bodies.filter((id) => typeof id === 'string' && id !== '')
        : []
      const sdfHits = Array.isArray(external?.sdfs)
        ? external.sdfs.filter((id) => typeof id === 'string' && id !== '')
        : []
      // P212：命中组内任一对象就整组选中；展开后再过过滤器。
      const expandedRaw = expandGroupSelectionRaw(raw)
      const list = applySelectionFilters(expandedRaw)
      const excluded = expandedRaw.length - list.length
      const current = geoSession.getSelectedIds()
      const additive = modifiers.additive === true || modifiers.append === true
      const next = additive ? [...current, ...list.filter((id) => !current.includes(id))] : list
      geoSession.selectMany(next)
      // P312：实体/SDF 与文档对象一起参与框选。替换语义下没命中的种类要清空，
      // 否则“框空白取消选择”只清掉曲线，实体还亮着。
      const bodyIds = additive ? [...new Set([...selectedSolidBodyIds().map(String), ...bodyHits])] : bodyHits
      const bodyResult = session.selectBodies(bodyIds)
      if (bodyResult.ok !== true && bodyIds.length > 0) notify(bodyResult.message, 'error')
      if (sdfHits.length > 0) sdfSession.select(sdfHits[0])
      else if (!additive) sdfSession.select(null)
      const label = mode === 'crossing' ? '交叉选择' : '窗口选择'
      const groupCount = expandedRaw.length - raw.length
      const groupText = groupCount > 0 ? `，编组展开 +${groupCount} 个` : ''
      const excludedText = excluded > 0 ? `，过滤器排除 ${excluded} 个` : ''
      const externalCount = bodyHits.length + sdfHits.length
      const externalText = externalCount > 0 ? `，实体/SDF ${externalCount} 个` : ''
      // 选择数量已经有状态栏/面板两处常驻显示；框选提示只进视口窄条，避免
      // 每次拖拽都堆一条 toast 把右栏盖住（真人复核时很挡视线）。
      geoOverlay?.setHint?.(
        `${label}：${raw.length} 个对象${externalText}${groupText}${excludedText}` +
          `（当前选中 ${next.length} 个）`,
      )
      if (boxHintTimer !== null) clearTimeout(boxHintTimer)
      boxHintTimer = setTimeout(() => {
        boxHintTimer = null
        geoOverlay?.setHint?.('')
      }, 1600)
      return {
        ok: true,
        ids: list,
        selected: next,
        excluded,
        bodies: bodyHits,
        sdfs: sdfHits,
      }
    }

    /**
     * 子对象框选（P240）：视口给出屏幕矩形内命中的顶点/边/面；这里只负责
     * 写入子对象状态（替换/追加），**不改对象选择**。
     *
     * - 无修饰键 = 替换当前子选择；Ctrl/⌘ 或 Shift = 追加；
     * - 0 命中：替换语义下清空（与对象框选一致），追加语义下保持原选择；
     * - 返回生效后的选择列表给视口调试钩子/验收读。
     */
    function handleSubObjectBoxSelect(selections, modifiers = {}, mode = 'window') {
      const raw = Array.isArray(selections) ? selections : []
      const additive = modifiers.additive === true || modifiers.append === true
      // C3：命令选择阶段且命令声明了子对象能力 → 框选结果交给选择会话，由它
      // 按命令的档位/数量/可见性闸门逐个筛，并在提示行报“已选 N 个”。
      const sessionState = selectionController?.state?.()
      if (sessionState?.active === true && sessionState.subLabel !== null) {
        const state = geoSession.getState()
        const filtered = raw.filter((selection) => {
          const object = findObject(state.document, selection?.objectId)
          return object !== undefined && objectMatchesFilter(object, selectionFilters.get())
        })
        if (filtered.length < raw.length) {
          notify(t('cad3d.index.window-selection-excluded-p0-sub-objects-by-the', { p0: raw.length - filtered.length }), 'warn')
        }
        const handled = selectionController.handleSubBox(filtered, modifiers, mode)
        const applied = Array.isArray(handled?.subSelections) ? handled.subSelections : []
        const label = MESH_SUB_MODE_LABELS[sessionState.subMode] ?? t('cad3d.index.sub-object')
        const modeLabel = mode === 'crossing' ? '交叉选择' : '窗口选择'
        geoOverlay?.setHint?.(
          `${modeLabel}：${raw.length} 个子对象${label}（当前 ${applied.length} 个）`,
        )
        if (boxHintTimer !== null) clearTimeout(boxHintTimer)
        boxHintTimer = setTimeout(() => {
          boxHintTimer = null
          geoOverlay?.setHint?.('')
        }, 1600)
        return {
          ok: handled?.ok !== false,
          selections: applied,
          count: applied.length,
          subMode: sessionState.subMode,
        }
      }
      const next = subSelection.setSelections(raw, { append: additive })
      // 子对象模式也把“拥有这些子对象的网格”放进对象选择：属性面板/Gumball/
      // 状态栏与单击路径一致；曲线/曲面仍在非子对象模式下正常选择。
      const objectIds = [...new Set(next.selections.map((selection) => selection.objectId))]
      const current = geoSession.getSelectedIds()
      geoSession.selectMany(
        additive ? [...new Set([...current, ...objectIds])] : objectIds,
      )
      const subMode = next.subMode
      const label = MESH_SUB_MODE_LABELS[subMode] ?? t('cad3d.index.sub-object')
      const modeLabel = mode === 'crossing' ? '交叉选择' : '窗口选择'
      geoOverlay?.setHint?.(
        `${modeLabel}：${raw.length} 个子对象${label}（当前 ${next.count} 个）`,
      )
      if (boxHintTimer !== null) clearTimeout(boxHintTimer)
      boxHintTimer = setTimeout(() => {
        boxHintTimer = null
        geoOverlay?.setHint?.('')
      }, 1600)
      return { ok: true, selections: next.selections, count: next.count, subMode }
    }

    /**
     * Gumball 松手：移动/旋转/缩放都翻译成一次批量 update（一条 undo）。
     *
     * 视口传来的 op 可能省略 center（用当前选中包围盒中心兜底）、
     * axis 也可能是 'x'/'y'/'z' 字符串；这里统一成 geo-transform 的契约。
     * 提交失败把原文 notify，纯函数在校验阶段就拒绝，文档零写入。
     */
    function gumballAxisValue(axis) {
      if (axis === 'x') return [1, 0, 0]
      if (axis === 'y') return [0, 1, 0]
      if (axis === 'z') return [0, 0, 1]
      return undefined
    }

    function normalizeGumballOp(op, ids) {
      if (op === null || typeof op !== 'object') return op
      const next = { ...op }
      if (next.kind === 'scale') {
        if (!Number.isFinite(next.factor) && Number.isFinite(next.scale)) {
          next.factor = next.scale
        }
        delete next.scale
      }
      if (next.kind === 'rotate' || next.kind === 'scale') {
        const axis = gumballAxisValue(next.axis)
        if (axis !== undefined) next.axis = axis
        else if (next.axis !== undefined && !Array.isArray(next.axis)) {
          return { ok: false, message: '变换轴需要 x/y/z 或三维向量 [x, y, z]。' }
        }
        if (
          !Array.isArray(next.center) ||
          next.center.length < 3 ||
          next.center.some((value) => !Number.isFinite(value))
        ) {
          const center = selectionCenter(geoSession.getState().document, ids)
          if (center === null) {
            return { ok: false, message: '选中的对象已不存在，无法确定变换中心。' }
          }
          next.center = center
        }
      }
      return next
    }

    async function handleGumballCommit(request) {
      const ids =
        request !== null && typeof request === 'object' && Array.isArray(request.ids) && request.ids.length > 0
          ? request.ids
          : geoSession.getSelectedIds()
      const normalized = normalizeGumballOp(request?.op, ids)
      if (normalized?.ok === false) {
        notify(normalized.message, 'error')
        return normalized
      }
      const result = await applyTransformOp(ids, normalized)
      if (result.ok !== true) notify(result.message, 'error')
      return result
    }

    /**
     * 命令行（M7）：DOM 只建一次，视口重挂时 attach 到新 root。
     *
     * `submitCommandLine` 在下方（命令注册之后）声明；这里只是把输入回调接上，
     * 用户真正敲命令时注册表已经就绪。
     */
    /**
     * P235：新宿主提供 `registerDockTab` 时，命令栏搬到底部共享 dock 的
     * 「命令」标签；旧宿主没有 dock API，仍退回视口内浮层命令行。
     */
    /**
     * P289 曲面命令行提示会话。先声明、后赋值：命令栏的 beforeSubmit/beforeEscape
     * 在下面创建，但用户输入只会在 apply() 结束后到达——用 `let` + 空值兜底比
     * 依赖“const 后置声明”更不容易在重构时踩 TDZ。
     */
    let surfacePromptSession = null
    /** P297：网格命令行提示会话（先声明、后赋值，原因同曲面提示）。 */
    let meshPromptSession = null
    /** P298：曲线编辑命令行提示会话（定数/定距等分、相交、打断、修剪、延伸）。 */
    let curvePromptSession = null
    /** P360–P363：变换 / B-rep / 注释测量 / SDF 与扩展曲线曲面命令行提示会话。 */
    let transformPromptSession = null
    let brepPromptSession = null
    let annotationPromptSession = null
    let extraPromptSession = null

    function promptSessions() {
      return [
        surfacePromptSession,
        meshPromptSession,
        curvePromptSession,
        transformPromptSession,
        brepPromptSession,
        annotationPromptSession,
        extraPromptSession,
      ]
    }
    /** P297：最近一次网格导出的结果（验收/调试确认字节真的来自内核）。 */
    let lastMeshExport = null
    /**
     * P344：命令坞的注册权归 `bio-plugin-command`。本插件**不再**注册
     * `bio-plugin-cad3d.commandline` dock 标签，只注册一个 `CommandProvider`；
     * 薄插件按 provider 的 dock 声明画 split 骨架（壳 + 右侧执行器栏）。
     *
     * 执行/取消/会话拦截仍由本文件负责：provider 的 `execute` 复刻旧 dock 的
     * `submitCore` 顺序，`beforeSubmit`/`beforeEscape`/`onBackspace`/`onInput`
     * 原样接回既有绘制/选择/曲面/网格/曲线提示会话、写事务闸门与徽标。
     */
    const commandSupported =
      api.commands !== undefined &&
      api.commands !== null &&
      typeof api.commands.registerProvider === 'function'
    const { provider: commandProvider, controller: commandDock } = createCad3dCommandProvider({
      getCatalog: () => commandLineCatalog(),
      getAliases: () => commandLineAliases(),
      // P346：帮助走宿主命令服务（内容来自注册表）；旧宿主没有时 provider 退回
      // `submitCommandLine` 的既有帮助实现。执行/取消仍沿用既有入口。
      help: (query) => {
        try {
          return typeof api.commands?.help === 'function'
            ? api.commands.help('bio-plugin-cad3d', query)
            : null
        } catch (error) {
          console.warn('[bio-plugin-cad3d] 命令帮助失败', error)
          return null
        }
      },
      keymapText:
        typeof api.commands?.keymap === 'function' ? api.commands.keymap() : '',
      run: (text) => submitCommandLine(text),
      cancel: () => cancelActiveCommand(),
      // P236/P242：绘制与命令选择会话接管输入/空 Enter/Backspace/Esc；
      // 都未激活时回调返回 null/false，继续走普通命令语义。
      // P242 的选择阶段优先：Enter 完成选择、Esc 取消且零写入。
      beforeSubmit: (text) => {
        const selected = selectionController?.submitInput?.(text)
        if (selected !== null && selected !== undefined) return selected
        const drawn = drawController?.submitInput?.(text)
        if (drawn !== null && drawn !== undefined) return drawn
        for (const promptSession of promptSessions()) {
          const prompted = promptSession?.submitInput?.(text)
          if (prompted !== null && prompted !== undefined) return prompted
        }
        // P292：控制点「移动」命令的坐标输入（dx,dy,dz / @dx,dy / w x,y,z）。
        return submitControlPointMoveInput(text)
      },
      beforeEscape: () =>
        selectionController?.cancel?.({ silent: true }) === true ||
        drawController?.cancel?.({ silent: true }) === true ||
        promptSessions().some((sessionItem) => sessionItem?.cancel?.({ silent: true }) === true) ||
        cancelControlPointMovePrompt(),
      // P256/C4：选择阶段空输入 Backspace = 撤回最后一个候选（对象/子对象
      // 通道各自 LIFO），零写入；没有候选时交回绘制会话的“撤上一点”，
      // 提示会话则回退一个参数步骤。
      onBackspace: () =>
        selectionController?.backspace?.() === true ||
        drawController?.backspace?.() === true ||
        promptSessions().some((sessionItem) => sessionItem?.backspace?.() === true),
      // P289/P297/P298/P360+：输入框逐字符预览。
      onInput: (text) =>
        promptSessions().some((sessionItem) => sessionItem?.inputPreview?.(text) === true),
    })
    /**
     * provider 的注册推迟到 apply() 末尾：`commands()` 要读本文件后段才建立的
     * 命令表/别名表，在这里注册会踩 `const commands` 的 TDZ。
     */
    let disposeCommandProvider = null
    if (!commandSupported) {
      // 缺少宿主命令服务时**不**偷偷回退到自注册标签：那会重新引入重复 tab
      // 的所有权问题。明确说明缺哪个插件；旧宿主仍可用视口浮层命令行。
      console.warn(
        '[bio-plugin-cad3d] 宿主没有 api.commands（bio-plugin-command 未装配）：' +
          '三维命令坞不可用；命令仍可用视口浮层命令行/功能区。',
      )
    }

    const commandLine =
      doc === null || commandSupported
        ? null
        : createGeoCommandLine(doc, {
            run: (text) => submitCommandLine(text),
            complete: (text) => commandLineCompletion(text),
          })

    const panel = createSolidViewportPanel(session, {
      brepSession,
      /**
       * M0（ADR-0064 §3）：主三维视口交给宿主 facade 上的视口服务。
       *
       * 视口在 `createViewportHost()` 成功后 `attachHost()`，面板销毁时 detach；
       * 旧宿主没有 `api.viewport` 时传 null——视口照常工作（不假装有跨插件桥）。
       * 只传 facade 上的服务，不 import 任何消费方插件（日照 M1）的源码。
       */
      viewportService: api?.viewport ?? null,
      onBodyPick: handleBodyPick,
      onViewChange: (next) => {
        // 面板换位置/DOM 重建：旧 controls 的 change 监听必须摘掉，否则旧视口
        // 的相机事件还会来清状态栏的命名视图徽标。
        if (viewControlsCleanupView !== null) {
          viewControlsCleanupView.controls?.removeEventListener?.(
            'change',
            handleViewCameraChanged,
          )
          viewControlsCleanupView = null
        }
        view = next
        detachGeoOverlay()
        if (next === null) return
        // 新视口 = 新相机：旧的「视图：<name>」不再成立，清掉徽标（存储不动）。
        if (activeViewName !== null) {
          activeViewName = null
          activeViewSnapshot = null
          viewStatusHandle?.update?.()
        }
        if (typeof next.controls?.addEventListener === 'function') {
          next.controls.addEventListener('change', handleViewCameraChanged)
          viewControlsCleanupView = next
        }
        geoOverlay = createGeoViewportOverlay(geoSession, next, {
          // 内核曲面网格（P172）：视口订阅它的就绪/更新事件重绘。
          surfaceSession,
          // M2-B：中性 Brep 的显示网格缓存（内存，不写文档）。视口每次重建
          // 按 id 取；网格到达时只替换该对象，不重建全场景。
          brepMesh: (id, brep) => brepTessellation.meshOf(id, brep),
          // M3：视口按粗/细档决定是否补细档（粗档已画上、近处/选中才排队）。
          brepMeshTier: (id) => brepTessellation.info(id).tier,
          // 相机变化（视口监听 controls change 后回调）→ 去抖后按新可见集调度。
          onCameraChange: handleBrepTessellationCameraChange,
          // 拾取控制器统一决定"选择"还是"命令拾取"；视口不判断命令语义。
          // P200：pointer 透传给子对象模式（网格面要按页面坐标重新射线取三角形）。
          onPick: (hit, modifiers, pointer) => handleGeoPick(hit, modifiers, pointer),
          // v3 虚拟控制点：点选只记独立选中态，拖动松手提交一次曲线 update。
          onPickControlPoint: (point, modifiers) => handleControlPointPick(point, modifiers),
          onPickControlPointSet: (entries, modifiers) =>
            handleControlPointSetPick(entries, modifiers),
          onDragControlPoint: (point, position) => commitControlPointDrag(point, position),
          onDragControlPoints: (moves) => commitControlPointsDrag(moves),
          onControlPointTransformCommit: (request) => commitControlPointTransform(request),
          onSubObjectTransformCommit: (request) => commitSubObjectTransform(request),
          onControlPointNudge: (direction, nudgeOptions) =>
            nudgeControlPoints(direction, nudgeOptions),
          // S5：原生控制网极点拖动松手 → SetPole（一次请求 + 重建未修剪面）。
          onSetControlNetPole: (entry, position) => commitControlNetPoleDrag(entry, position),
          // P293：文档级 NURBS 曲面极点拖动 → 写文档（一条 undo）+ native 重建面。
          // 不在文档编辑模式时退回 S5 临时控制网会话（同一覆盖层，两种来源）。
          onSetControlNetPoles: (entries) => {
            if (nurbsSurfaceEditTarget !== null) {
              return commitNurbsSurfacePoleDrag(entries)
            }
            const primary = Array.isArray(entries) ? entries[0] : null
            if (primary === undefined) return { ok: false }
            return commitControlNetPoleDrag(
              { u: primary.u, v: primary.v, position: [...primary.position] },
              [...primary.position],
            )
          },
          onSelectControlNetPole: (entry, modifiers) => {
            if (nurbsSurfaceEditTarget === null) return undefined
            return nurbsSurfaceActions.selectPole(entry, modifiers)
          },
          onBoxSelectControlNetPoles: (hits, modifiers) => {
            if (nurbsSurfaceEditTarget === null) return undefined
            return nurbsSurfaceActions.boxSelect(hits, modifiers)
          },
          onDoubleClick: () => pickController.handleDoubleClick(),
          // P236 交互式绘制：视口只负责把“光标点/取点”交上来，预览与状态机
          // 在命令层（绘制不改变文档选择，也不要求命中已有点对象）。
          onDrawMove: (move) => {
            if (drawController?.isActive?.() === true) return drawController.handleMove?.(move)
            if (transformPromptSession?.isActive?.() === true) {
              return transformPromptSession.pickMove(move?.point ?? null)
            }
            if (annotationPromptSession?.isActive?.() === true) {
              return annotationPromptSession.pickMove(move?.point ?? null)
            }
            return undefined
          },
          onDrawPick: (pick) => {
            if (transformPromptSession?.isActive?.() === true) {
              return transformPromptSession.pickPoint(pick?.point ?? null)
            }
            if (annotationPromptSession?.isActive?.() === true) {
              const pointId =
                pick?.snap?.kind === 'endpoint' && typeof pick?.snap?.objectId === 'string'
                  ? pick.snap.objectId
                  : null
              return annotationPromptSession.pickPoint(pick?.point ?? null, { pointId })
            }
            return drawController?.handlePick?.(pick?.point ?? null, {
              shiftKey: pick?.shiftKey === true,
              snap: pick?.snap ?? null,
            })
          },
          // 框选：视口在空白拖拽结束时给出命中的 id 与窗口/交叉模式。
          onBoxSelect: (ids, modifiers, mode, external) =>
            handleBoxSelect(ids, modifiers, mode, external),
          // 子对象框选（P240）：子对象模式下命中顶点/边/面，不改对象选择。
          onSubObjectBoxSelect: (selections, modifiers, mode) =>
            handleSubObjectBoxSelect(selections, modifiers, mode),
          // Gumball 轴拖拽松手：实时预览已结束，这里提交一次批量更新。
          onTransformCommit: (request) => handleGumballCommit(request),
          // P312：文档对象没有选择时，Gumball 可落在实体 / SDF 上；变换写入
          // 回到各自会话（实体 transform / SDF 重新包节点 + 预览）。
          externalGumballProvider: () => externalGumballInfo(),
          onExternalTransformCommit: (request) => void handleExternalTransformCommit(request),
          // P312：实体拾取和文档拾取共用画布。空白点击时先看指针下有没有
          // 实体：实体已经由视图自己的 pointerup 选中，几何层不能再把它清掉。
          bodyPickAt: (clientX, clientY) => next.pickBody?.(clientX, clientY) ?? null,
          solidBoxTargets: () =>
            session
              .getState()
              .bodies.filter((body) => body.visible !== false)
              .map((body) => {
                const info = next.bodyInfo?.(body.bodyId)
                return info === null || info === undefined
                  ? null
                  : { id: String(body.bodyId), visible: true, min: info.min, max: info.max }
              })
              .filter((entry) => entry !== null),
          // 捕捉状态：视口只读（开关/类型/半径由命令切换）。
          snap: snapSettings,
          // 垂足/切点参考点：命令起点/上一拾取（没有命令时视口用最近点击点）。
          snapReference: () => commandSnapReference(),
          // 工作平面：带着当前状态创建，视口重挂不丢 CPlane。
          cplane: activeCPlane,
          // P271：网格显隐也随覆盖层重建恢复（关着不会被重挂画出来）。
          gridEnabled,
          // 控制点（阶段 A）：视口订阅开关重画控制网；选中对象/控制点仍看会话。
          controlPoints,
          // Gumball 开关（P270）：建视口时按本机偏好初始化，重挂不丢。
          gumballEnabled: gumballState.get().enabled,
          onKeyDown: (event) => {
            // P242：选择阶段 Esc = 取消命令（零写入、恢复进入前的选择），
            // 不能落到底下的“清空选择”。
            if (event.key === 'Escape' && selectionController?.isActive?.() === true) {
              event.preventDefault?.()
              event.stopPropagation?.()
              selectionController.cancel()
              return
            }
            // P236：绘制中的 Esc 只取消绘制（零写入），不顺手清空选择。
            if (drawController?.isActive?.() === true) {
              event.preventDefault?.()
              drawController.cancel()
              return
            }
            // P360+：其它命令行逐步提示会话（变换/B-rep/注释测量/SDF/曲线曲面）同样 Esc 零写入取消。
            if (event.key === 'Escape') {
              for (const promptSession of promptSessions()) {
                if (promptSession?.isActive?.() === true) {
                  event.preventDefault?.()
                  event.stopPropagation?.()
                  promptSession.cancel()
                  return
                }
              }
            }
            // P246：网格编辑预览也是“等待确认”的会话；Esc 先丢弃预览（零写入）。
            if (event.key === 'Escape' && meshSession.pendingEdit() !== null) {
              event.stopPropagation?.()
              event.preventDefault?.()
              clearMeshEditPreview()
              return
            }
            // 未在拾取模式时，Esc 先清空子对象选择、再清空主选择；拾取模式的 Esc
            // 由控制器取消命令，三点工作平面的 Esc 由 index 的全局监听统一取消。
            if (
              event.key === 'Escape' &&
              !pickController.isActive() &&
              !cplanePickActive
            ) {
              // 视口已经消费了这次 Esc：不要再冒泡到 AI 面板的“Esc 收起 dock”
              // 监听，否则清空子对象会把整条底栏收起来（P240 实测）。
              event.stopPropagation?.()
              event.preventDefault?.()
              const snapshot = subSelection.snapshot()
              if (snapshot.selections.length > 0) {
                subSelection.clearSelection()
                return
              }
              geoSession.select(null)
            }
          },
        })
        // M7 显示分析：视口重挂时把三份显示状态灌进新覆盖层/视口，重建不丢。
        geoOverlay.setSection?.(sectionState)
        geoOverlay.setDisplayMode?.(displayMode)
        // P245：视口重挂后把当前 SDF 预览重新挂上（预览在会话里，不在文档里）。
        geoOverlay.setSdfPreview?.(
          sdfSession.getState().preview,
          sdfSession.getState().selectedId,
        )
        geoOverlay.setZebra?.(zebraEnabled)
        // P200/P240：子对象高亮不存视口里，重挂后按命令层状态重贴。
        geoOverlay.setSubSelection?.(subSelection.snapshot())
        // 控制点开关在建视口时已由 options.controlPoints 带入，这里只补一次重绘。
        geoOverlay.setControlPoints?.(controlPoints.get().enabled)
        // Gumball 开关同理：options 传入后仍补一次，保证热重载/换位置即时一致。
        geoOverlay.setGumballEnabled?.(gumballState.get().enabled)
        next.setClippingPlanes?.(
          sectionState.enabled === true
            ? [{ normal: [...sectionState.normal], constant: sectionState.constant }]
            : [],
        )
        next.setDisplayMode?.(displayMode)
        // 三点拾取进行中视口重挂（面板换位置/热重载）：十字光标与步骤提示也
        // 要回到新覆盖层，否则拾取逻辑还在等点击、画面却看不到命令状态。
        if (cplanePickActive) {
          geoOverlay.setPicking?.(true)
          geoOverlay.setHint?.(cplanePickHint(cplanePointPicker.state().stage))
        }
        // P236：绘制进行中视口重挂：绘制态、橡皮筋与 dock 提示都要重新挂上。
        if (drawController?.isActive?.() === true) drawController.refreshPreview()
        // 命令行浮层挂在视口 root 上（视口重挂时重新接上，不重建 DOM）。
        commandLine?.attach?.(next.domElement?.parentElement ?? null)
        // M2-B：视口就绪/重挂后按当前相机调度一次可见 brep 三角化。
        requestBrepTessellationPass(0)
      },
    })

    /**
     * 左栏项目浏览器（P227）：模型/图层/组/注释/视图 + 历史。
     *
     * 它只拿 `geoSession` 这一份文档/选择状态；图层对话框、编组对话框与命名
     * 视图/工作平面的存取仍由本文件的既有动作实现（同一套命令语义）。
     */
    const profileName =
      typeof api.profile?.profile?.name === 'string' && api.profile.profile.name !== ''
        ? api.profile.profile.name
        : typeof api.profile?.profile?.id === 'string' && api.profile.profile.id !== ''
          ? api.profile.profile.id
          : t('cad3d.browser.current-workspace')
    const projectBrowser = createGeoBrowserPanel(geoSession, {
      notify,
      // P318：左栏搜索框 / 图层色块用平台原语（旧宿主自动退回原生控件）。
      ui: api.ui,
      prompt: (promptOptions) => api.ui.prompt(promptOptions),
      profileName,
      workspaceName: api.shell?.activeWorkspace?.name ?? '',
      filters: selectionFilters,
      visibility: visibilityState,
      // P312：模型树里的实体 / SDF 分区。
      solidSession: session,
      sdfSession,
      actions: {
        newLayer: layerActions.newLayer,
        renameLayer: layerActions.renameLayer,
        colorLayer: layerActions.colorLayer,
        deleteLayer: layerActions.deleteLayer,
        assignSelected: layerActions.assignLayer,
        groupSelected: groupActions.dialog,
        renameGroup: (id) => groupActions.rename(id),
        deleteGroup: (id) => groupActions.delete(id),
        migrateLegacyGroups: () => groupActions.migrate(),
        saveSelectionSet: () => selectionSetActions.save(),
        renameSelectionSet: (id) => selectionSetActions.rename(id),
        deleteSelectionSet: (id) => selectionSetActions.delete(id),
        zoomExtents: () => {
          view?.fit?.()
        },
        hideObjects: (ids) => applyVisibilityTo('hide', ids),
        isolateObjects: (ids) => applyVisibilityTo('isolate', ids),
        // P241：左栏「块」页签：创建/插入/炸开/实例变换。
        createBlock: () => blockActions.create(),
        insertBlock: (definitionId) => blockActions.insert(definitionId),
        explodeBlock: (id) => blockActions.explode(id),
        editBlock: (id) => blockActions.edit(id),
        // P251/B3：块库管理 + 块定义编辑（打开/保存/取消/改名/删除）。
        editDefinition: (definitionId) => blockActions.editDefinition(definitionId),
        saveBlockEdit: (name) => blockActions.saveEdit(name),
        cancelBlockEdit: () => blockActions.cancelEdit(),
        renameBlockDefinition: (definitionId) => blockActions.renameDefinition(definitionId),
        deleteBlockDefinition: (definitionId) => blockActions.deleteDefinition(definitionId),
      },
      namedViews: {
        list: () => viewStore.list(),
        load: (name) => loadNamedView(name),
        remove: (name) => removeNamedView(name),
        active: () => activeViewName,
      },
      namedCPlanes: {
        list: () => cplaneStore.list(),
        load: (name) => loadNamedCPlane(name),
        remove: (name) => removeNamedCPlane(name),
        active: () => activeCPlaneName,
      },
      cplanePresets: {
        list: () =>
          Object.keys(CPLANE_PRESETS).map((key) => ({
            key,
            label: cplaneLabel(CPLANE_PRESETS[key], null),
          })),
        activeLabel: () => cplaneLabel(activeCPlane, null),
        load: (key) => setCPlanePreset(key),
      },
      subscribeRefresh: (handler) => {
        browserRefreshHandlers.add(handler)
        return () => browserRefreshHandlers.delete(handler)
      },
    })

    const geoPanel = createGeoObjectsPanel(geoSession, {
      notify,
      // 曲面属性区的面积/包围盒/未就绪状态（P172）。
      surfaceSession,
      // 网格属性区的内核测量/流形状态（P176/M5b）。
      meshSession,
      // B-rep 结果区（kind/volume/area/faceCount/valid，P181/M4）。
      brepSession,
      // M2-B：中性 Brep 显示三角化的排队/三角数/失败原因（只读）。
      brepTessellation,
      // P200：过滤器 / 子对象 / 隐藏隔离状态（面板只读展示，与状态栏同口径）。
      filters: selectionFilters,
      subSelection,
      visibility: visibilityState,
      // 控制点（阶段 A）：组数/点数/能否增删与原因（只读，开关在功能区）。
      controlPoints,
      // 只读测量（P217）：面板显示最近一次距离/角度/面积。
      measurements: annotationMeasurements,
      // 原生控制网（S5/P258）：面板只读展示能力/曲面/未修剪面摘要。
      controlNetSession,
      actions: {
        // 注释属性区的「编辑标注…」：按 kind 打开创建时同一个对话框（预填）。
        editAnnotation: (id) => openAnnotationEditor(id),
        // R4 类型化曲线：参数编辑 / 反转方向（都是 session.update，一条 undo）。
        editCurve: (id) => openTypedCurveEditor(id),
        reverseCurve: (id) => reverseTypedCurve(id),
        // P240：面板「边界边 / 非流形边」点击 → 视口高亮（只读）。
        // 高亮动作自己给 toast；这里返回 ok 避免 runAction 把“没有边界边”
        // 再报一次错（那是正常状态，不是图层操作失败）。
        meshEdgeHighlight: (objectId, kind) => {
          selectActions.meshEdgeHighlight(objectId, kind)
          return { ok: true }
        },
        // P253：面板「曲率 / 拔模角 / 网格统计 / 边分析」点击 → 命令层同一分析函数
        // （只读；不写文档、不占 undo）。返回 ok 避免 runAction 把“只读分析成功”当失败。
        meshAnalyze: (objectId, kind) => {
          if (kind === 'curvature') void runMeshCurvatureAnalysis({ objectId })
          else if (kind === 'draft') void runMeshDraftAnalysis({ objectId })
          else if (kind === 'edges') void runMeshEdgeAnalysis({ objectId })
          else void runMeshStatistics({ objectId })
          return { ok: true }
        },
        // S5/P258：面板「曲率 / 拔模角 / 断面 / 面积体积」点击 → 同一只读分析函数。
        surfaceAnalyze: (objectId, kind) => {
          void runSurfaceAnalysisFor(objectId, kind)
          return { ok: true }
        },
        // P261：多重曲面「逐面颜色」输入/清除（faceColors patch，一条 undo）。
        setPolyFaceColor: (color) => applyPolyFaceColor(color),
      },
    })
    const disposers = [
      api.registerPanel(panel),
      api.registerPanel(projectBrowser),
      api.registerPanel(geoPanel),
    ]
    if (typeof api.injectStylesOnce === 'function') {
      const styles = [
        ['bio-plugin-cad3d.viewport', STYLES],
        ['bio-plugin-cad3d.geo-viewport', GEO_VIEWPORT_STYLES],
        ['bio-plugin-cad3d.geo-browser', GEO_BROWSER_STYLES],
        ['bio-plugin-cad3d.geo-panel', GEO_PANEL_STYLES],
        ['bio-plugin-cad3d.geo-dialog', GEO_DIALOG_STYLES],
        ['bio-plugin-cad3d.geo-command-dock', COMMAND_DOCK_STYLES],
      ]
      for (const [id, css] of styles) {
        const offStyles = api.injectStylesOnce(id, css)
        if (typeof offStyles === 'function') disposers.push(offStyles)
      }
    }

    const solidCommands = createCad3dCommands({
      getState: () => session.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        createBox: () => session.create('box'),
        createCylinder: () => session.create('cylinder'),
        deleteAll: () => session.deleteAll(),
        fit: () => {
          if (view === null) return { ok: false, message: '三维视口尚未就绪。' }
          view.fit()
          return { ok: true }
        },
        importStep: async () => {
          // 验收/脚本预先 setInputFiles 的路径：直接读，不再打开系统选择框。
          const preselected = await readSelectedFile(stepFileInput ?? undefined)
          if (preselected !== null) {
            if (preselected.error !== undefined) {
              return {
                ok: false,
                message:
                  preselected.error instanceof Error
                    ? preselected.error.message
                    : String(preselected.error),
              }
            }
            return session.importStep(preselected)
          }
          const file = await pickFile(doc, stepFileInput)
          if (file === null) return { ok: true, cancelled: true }
          if (file.error !== undefined) {
            return { ok: false, message: file.error instanceof Error ? file.error.message : String(file.error) }
          }
          return session.importStep(file)
        },
        exportStep: async () => {
          const result = await session.exportStep()
          if (!result.ok) return result
          try {
            downloadFile(doc, result.fileName, result)
          } catch (error) {
            return {
              ok: false,
              message: `下载 STEP 失败：${error instanceof Error ? error.message : String(error)}`,
            }
          }
          // 下载成功才追加合规提示（P224）：失败路径保留原文，不混入免责声明。
          notify(t('cad3d.index.exported-step-p0-p1', { p0: result.fileName, p1: exportLegalNotice() }), 'info')
          return result
        },
      },
    })

    /**
     * 几何命令（建模页「几何」组）。
     *
     * 删除的 409 引用者文案由 `geoSession.remove` 统一补全；这里只补一条
     * "已删除"成功提示。保存成功后同样提示服务端返回的路径（保存失败原文
     * 由命令包装器 notify）。
     */
    /**
     * 曲线编辑命令的目标：恰好 required 条可编辑曲线；不可用时返回命令层同一句原因。
     * 对话框只负责参数，目标对象由命令层在这里定。
     */
    function curveEditTargets(required, mode) {
      const state = geoSession.getState()
      const reason = curveEditUnavailableReason(state, required, mode)
      if (reason !== null) return { error: reason }
      return { objects: selectedCurveObjects(state) }
    }

    /**
     * 3dm 交换的告警提示（P183）：只弹首条 + 剩余条数。
     *
     * 逐条弹 toast 会让一次导入盖住视口；首条通常已经能说明“哪类对象没进来”
     * （例如“NurbsCurve 以控制点近似导入为样条”），完整清单仍在响应里。
     */
    function notifyThreeDmWarnings(warnings) {
      const message = threeDmWarningMessage(warnings)
      if (message !== null) notify(message, 'warn')
    }

    /** DXF 导入/导出跳过的实体：按原始类型聚合，**不静默丢**（P294）。 */
    function notifyDxfSkipped(skipped) {
      if (!Array.isArray(skipped) || skipped.length === 0) return
      const counts = new Map()
      for (const entry of skipped) {
        const label =
          typeof entry?.rawType === 'string' && entry.rawType !== ''
            ? entry.rawType
            : typeof entry?.kind === 'string'
              ? entry.kind
              : '未知'
        counts.set(label, (counts.get(label) ?? 0) + 1)
      }
      const summary = [...counts.entries()]
        .sort((left, right) => right[1] - left[1])
        .slice(0, 4)
        .map(([label, count]) => `${label}×${count}`)
        .join('、')
      const firstReason =
        typeof skipped[0]?.reason === 'string' && skipped[0].reason !== ''
          ? `；原因：${skipped[0].reason}`
          : ''
      notify(t('cad3d.index.dxf-skipped-p0-entities-p1-p2', { p0: skipped.length, p1: summary, p2: firstReason }), 'warn')
    }

    /** DXF 转换提示（图层未映射/样条按折线/块引用等）：逐条显示，最多 3 条。 */
    function notifyDxfNotes(notes) {
      if (!Array.isArray(notes)) return
      for (const note of notes.slice(0, 3)) {
        if (typeof note === 'string' && note !== '') notify(note, 'warn')
      }
    }

    /**
     * 节点插入/删除的**一条事务**：内核编辑 → 极点增删/更新 + 曲线补丁。
     *
     * 为什么不用 `update`/`createBatch` 分几次发：节点编辑同时改“曲线定义”和
     * “点对象集合”，分开写会出现中间态（曲线已引用新极点但点还没建），也让
     * 一次操作变成多条 undo。这里用 `/api/geo/script` 的 create/update/delete，
     * 服务端原子执行；新点 id 与预测不一致时主动 undo 并报错（与复制/插控制点
     * 同一处理），不留下引用错对象的半成品。
     */
    async function applyNurbsKnotEdit(kind, objectId, values) {
      const state = geoSession.getState()
      const object = findObject(state.document, objectId)
      if (object === undefined || object.kind !== 'nurbs-curve') {
        return { ok: false, message: t('cad3d.dialog.nurbs-curve-p0-no-longer-exists', { p0: objectId }) }
      }
      // 内核编辑可能耗时；完成后再核对定义签名，防止把基于旧几何算出的控制点
      // 写进已经被拖拽/权重编辑过的新文档。
      const signature = nurbsKnotSignature(state.document, object)
      const before = nurbsKnotCounts(object)
      const edit =
        kind === 'insert'
          ? await curveSession.insertKnot(objectId, values.u, values.times)
          : await curveSession.removeKnot(objectId, values.index, values.times)
      if (edit.ok !== true) return edit

      const latest = geoSession.getState()
      const current = findObject(latest.document, objectId)
      if (
        current === undefined ||
        current.kind !== 'nurbs-curve' ||
        nurbsKnotSignature(latest.document, current) !== signature
      ) {
        // 内核曲线已被编辑、文档却不写：释放缓存，别让旧定义命中这条新曲线。
        await curveSession.invalidate(objectId)
        return {
          ok: false,
          message: `曲线 ${objectId} 在节点编辑期间被其它操作修改；未写入文档，请重试。`,
        }
      }

      const plan = planNurbsKnotEdit(latest.document, objectId, edit)
      if (plan.ok !== true) {
        await curveSession.invalidate(objectId)
        return { ok: false, message: plan.reason }
      }
      const actions = []
      if (plan.createPoints.length > 0) actions.push({ op: 'create', objects: plan.createPoints })
      // 先 update 曲线/已有点、再 delete 多余极点：服务端按动作顺序试算引用，
      // 曲线先解除引用，同一事务里的删除保护才不会把待删点判成“仍被引用”。
      actions.push({ op: 'update', patches: plan.patches })
      if (plan.deleteIds.length > 0) actions.push({ op: 'delete', ids: plan.deleteIds })

      const result = await geoSession.script(actions)
      if (result.ok !== true) {
        // 文档没写成，worker 里的曲线已被替换：释放缓存保持“缓存 = 文档”不变量。
        await curveSession.invalidate(objectId)
        return result
      }
      const created = Array.isArray(result.ids) ? result.ids : []
      const expected = plan.expectedPointIds
      const mismatch =
        created.length !== expected.length ||
        created.some((id, index) => id !== expected[index])
      if (mismatch) {
        await geoSession.undo()
        await curveSession.invalidate(objectId)
        return {
          ok: false,
          message:
            '节点编辑期间文档被其它操作修改（新点 id 与预测不一致），' +
            '已撤销本次编辑，请重试。',
        }
      }

      const parameterText =
        kind === 'insert'
          ? `u=${formatNumber(values.u, 4)} ×${values.times}`
          : `序号 ${values.index} ×${values.times}`
      // 插入后保持曲线选中：控制点模式会按新 doc 重画新增极点；
      // 删除后选中相邻极点（任务口径），没有剩余极点时回到曲线。
      if (kind === 'insert') {
        geoSession.select(objectId)
      } else if (plan.virtual === true) {
        // v3 曲线：删除后选中相邻的虚拟极点（没有 point 对象可点）。
        geoSession.clearControlPointSelection()
        geoSession.select(objectId)
        if (Number.isInteger(plan.neighborPointIndex)) {
          geoSession.selectControlPoint(objectId, 0, plan.neighborPointIndex)
        }
      } else if (typeof plan.neighborPointId === 'string' && plan.neighborPointId !== '') {
        geoSession.select(plan.neighborPointId)
      } else {
        geoSession.select(objectId)
      }
      notify(
        t('cad3d.index.p0-knots-p1', { p0: kind === 'insert' ? t('cad3d.dialog.insert') : t('cad3d.dialog.delete'), p1: parameterText }) +
          t('cad3d.index.poles-p0-p1-knots-p2-p3-one-undo', { p0: before.poles, p1: plan.poleCountAfter, p2: before.knots, p3: plan.knotCountAfter }),
        'info',
      )
      return {
        ok: true,
        objectId,
        inserted: kind === 'insert',
        created: plan.expectedPointIds,
        deleted: plan.deleteIds,
        poleCount: plan.poleCountAfter,
        knotCount: plan.knotCountAfter,
      }
    }

    /**
     * 交互式绘制会话（P236）：不建点对象，结束时一次 `create` = 一条 undo。
     * dock 提示 / 视口橡皮筋 / 捕捉 / 工作平面都在这个状态机里串起来；
     * 旧的点选命令（`cad3d.geo.line` / `cad3d.geo.polyline`）保持原样。
     */
    drawController = createGeoDrawController({
      session: geoSession,
      getViewport: () => geoOverlay,
      getCPlane: () => activeCPlane,
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
    })
    /**
     * 命令选择会话（P242）：命令无预选时进入 `awaitSelection`。
     *
     * 只改“选择”这一步：完成时把候选写回会话选择，再调原命令动作，
     * 因此删除/隐藏/移动点的写入路径与“一条 undo”都不变。
     */
    selectionController = createGeoCommandSelection({
      getState: () => geoSession.getState(),
      getSelectedIds: () => geoSession.getSelectedIds(),
      setSelection: (ids) => {
        geoSession.selectMany(ids)
      },
      // C3：子对象通道。写回的是客户端临时状态（子对象选择/高亮），不是文档；
      // Esc 取消时由会话按进入前的快照恢复。
      getSubSelection: () => subSelection.snapshot(),
      setSubSelection: (selections) => {
        subSelection.setSelections(Array.isArray(selections) ? selections : [])
      },
      setSubMode: (mode) => {
        subSelection.setMode(true)
        subSelection.setSubMode(mode)
      },
      setSubObjectMode: (on) => subSelection.setMode(on === true),
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      // P302/P309：选择阶段也把底部 dock 切到「命令」标签——提示/选项/输入都在
      // 里面，否则从功能区启动的选择命令会把提示写进看不见的 AI 标签。与
      // P289 曲面命令启动自动切标签同一口径。
      openDock: () => commandDock?.open?.() ?? false,
      getViewport: () => geoOverlay,
      notify,
      // P256/C4：选择阶段的推进/回退/忽略/重选/撤回都进命令历史（dock 消息区），
      // 状态栏的「选择」项同时刷新成「选择中：<命令>（第 x/y 组，已选 n）」。
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refresh: () => {
        api.refreshRibbon?.()
        selectionStatusHandle?.update?.()
      },
    })
    const drawCommands = createGeoDrawCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        startDrawLine: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('line')
        },
        startDrawPolyline: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('polyline')
        },
        // P267：点/圆/椭圆/弧/样条/控制点曲线与 line/polyline 共用同一个绘制
        // 状态机；命令 id 不变，功能区入口改为交互式。
        startDrawPoint: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('point')
        },
        startDrawCircle: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('circle')
        },
        startDrawArc: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('arc')
        },
        startDrawEllipse: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('ellipse')
        },
        startDrawSpline: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('spline')
        },
        startDrawNurbs: () => {
          if (pickController.isActive()) pickController.cancel()
          return drawController.start('nurbs')
        },
      },
    })

    /**
     * 导出目标（M1）：`api.fileIO.save` 存在时先问"本机路径 / 下载"。
     *
     * - 旧宿主没有 `api.fileIO.save` → 直接下载（与 M0 前一致）；
     * - `localFiles=false` 时宿主 `save` 也直接回 download；
     * - 返回 `null` = 取消（不导出、不下载）。
     */
    const chooseExportTarget = async ({ name, mime }) => {
      const fileIO = api?.fileIO
      if (fileIO === null || typeof fileIO !== 'object' || typeof fileIO.save !== 'function') {
        return { kind: 'download' }
      }
      const target = await fileIO.save({ name, mime, allowPath: true })
      if (target === null || target === undefined) return null
      if (target.kind === 'path' && typeof target.path === 'string' && target.path.trim() !== '') {
        return { kind: 'path', path: target.path.trim() }
      }
      return { kind: 'download' }
    }

    const geoCommands = createGeoCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        // P267：点/直线/多段线/圆/弧/椭圆/样条/控制点曲线的主入口已改为
        // 交互式绘制（`createGeoDrawCommands`）；这里保留的拾取动作只服务
        // 曲面、注释、测量等仍按“点选已有点/网格”工作的命令。
        startSurface: () => pickController.startSurface(),
        startExtrudeSurface: () => pickController.startExtrudeSurface(),
        startRevolveSurface: () => pickController.startRevolveSurface(),
        // 剩余曲面（P172/M3 第二批）：分段拾取，参数全部来自点引用。
        startLoftSurface: () => pickController.startLoftSurface(),
        startSweepSurface: () => pickController.startSweepSurface(),
        startPatchSurface: () => pickController.startPatchSurface(),
        // P363：曲线偏移改为 Rhino 式命令行逐步提示（支持输入距离/R4 保型偏移）。
        curveOffset: () => extraPromptSession.start('curve-offset'),
        // P298：修剪/分割/求交改为 Rhino 式命令行逐步提示；旧对话框入口保留在
        // `legacyCurveDialog(kind)`（验收/调试用），语义与 P298 之前一致。
        curveDivide: () => curvePromptSession.start('divide'),
        curveDivideDistance: () => curvePromptSession.start('divideDistance'),
        curveTrim: () => curvePromptSession.start('trim'),
        curveSplit: () => curvePromptSession.start('split'),
        curveIntersect: () => curvePromptSession.start('intersect'),
        curveExtend: () => curvePromptSession.start('extend'),
        /**
         * 连接（P190/M2b 收尾）：纯函数排链 → 一条脚本事务同时建 polyline 与
         * 删除原线/折线。失败（分叉/断口/引用缺失）在写文档前就返回，零写入。
         */
        join: async () => {
          const state = geoSession.getState()
          const reason = joinUnavailableReason(state)
          if (reason !== null) return { ok: false, message: reason }
          const sources = selectedObjects(state)
          // R4：类型化曲线 → 一条 polycurve（保每段类型）。旧 v5 的
          // `nurbs-curve + primitive` 仍走 joinPolylines（结果 polyline）。
          const typedShapes = sources.map((object) => curveShapeOf(object))
          if (
            typedShapes.length >= 2 &&
            typedShapes.every((shape) => shape !== undefined && shape.kind !== 'nurbs-curve')
          ) {
            const typed = joinTypedCurves(state.document, sources)
            if (!typed.ok) return typed
            const scripted = buildTypedJoinScriptActions(
              typed,
              sources.map((object) => object.id),
            )
            if (!scripted.ok) return scripted
            const result = await geoSession.script(scripted.actions)
            if (!result.ok) return result
            const id = result.ids[0]
            if (typeof id === 'string') geoSession.select(id)
            notify(
              t('cad3d.index.joined-p0-curves-into-1-polycurve-p1-segments', { p0: sources.length, p1: typed.shape.segments.length }) +
                `${typed.shape.closed ? t('cad3d.panel.closed') : t('cad3d.index.open')}）。`,
              'info',
            )
            return { ok: true, id, closed: typed.shape.closed, shape: typed.shape }
          }
          const joined = joinPolylines(sources, state.document?.objects ?? [])
          if (!joined.ok) return joined
          const scripted = buildJoinScriptActions(
            joined,
            sources.map((object) => object.id),
          )
          if (!scripted.ok) return scripted
          // 服务端事务：create 与 delete 同一条 undo；任一步失败零写入。
          const result = await geoSession.script(scripted.actions)
          if (!result.ok) return result
          const id = result.ids[0]
          if (typeof id === 'string') geoSession.select(id)
          notify(
            t('cad3d.index.joined-p0-lines-into-1-polyline-p1-points', { p0: sources.length, p1: joined.pointIds.length }) +
              `${joined.closed ? t('cad3d.panel.closed') : t('cad3d.index.open')}）。`,
            'info',
          )
          return {
            ok: true,
            id,
            closed: joined.closed,
            pointIds: joined.pointIds,
          }
        },
        /**
         * 点到曲线投影（P190/M2b 收尾）：curve-spec 建内核曲线 → 内核最近点 →
         * 批量创建 1 个 point（一条 undo）。与已有点重合（<1e-6）时不重复建，
         * 直接选中已有点；投影失败/无有效结果时不写文档。
         */
        projectToCurve: async () => {
          const target = projectToCurveTarget(geoSession.getState())
          if (!target.ok) return target
          const projected = await curveSession.projectPointToCurve(
            target.curve.id,
            target.point.point,
          )
          if (!projected.ok) return projected
          const built = buildProjectPointPayload(projected.projection)
          if (!built.ok) return built
          const summary =
            `距离 ${formatNumber(built.distance)} m，` +
            `参数 ${formatNumber(built.parameter, 4)}`
          const existing = findCoincidentPoint(
            geoSession.getState().document,
            built.payload.point,
          )
          if (existing !== null) {
            geoSession.select(existing.id)
            notify(t('cad3d.index.the-projected-point-coincides-with-existing', { p0: existing.id, p1: summary }), 'info')
            return {
              ok: true,
              id: existing.id,
              reused: true,
              distance: built.distance,
              parameter: built.parameter,
            }
          }
          const created = await geoSession.createBatch([built.payload])
          if (!created.ok) return created
          const id = created.ids[0]
          if (typeof id === 'string') geoSession.select(id)
          notify(t('cad3d.index.projected-onto-curve-p0-p1-created-point-p2', { p0: target.curve.id, p1: summary, p2: String(id) }), 'info')
          return {
            ok: true,
            id,
            reused: false,
            distance: built.distance,
            parameter: built.parameter,
          }
        },
        /** 权重编辑：命令层先定“哪条曲线 + 第几个极点”，对话框只收权重。 */
        nurbsWeight: () => {
          const target = nurbsWeightTarget(geoSession.getState())
          if (target.ok !== true) return { ok: false, message: target.message }
          return openNurbsWeightDialog(api, {
            session: geoSession,
            objectId: target.curve.id,
            pointIndex: target.pointIndex,
          })
        },
        /** 只读信息：不写文档、不入 undo。 */
        nurbsInfo: () => {
          const target = nurbsInfoTarget(geoSession.getState())
          if (target.ok !== true) return { ok: false, message: target.message }
          notify(formatNurbsCurveInfo(target.curve), 'info')
          return { ok: true, objectId: target.curve.id }
        },
        /** 插入节点（P221）：对话框只收参数，内核 + 文档事务在这里。 */
        nurbsInsertKnot: () => {
          const target = nurbsKnotEditTarget(geoSession.getState(), 'insert')
          if (target.ok !== true) return { ok: false, message: target.message }
          return openNurbsKnotInsertDialog(api, {
            object: target.curve,
            session: geoSession,
            perform: (values) => applyNurbsKnotEdit('insert', target.curve.id, values),
          })
        },
        /** 删除节点（P221）：同上；删除后选中相邻极点由 applyNurbsKnotEdit 处理。 */
        nurbsRemoveKnot: () => {
          const target = nurbsKnotEditTarget(geoSession.getState(), 'remove')
          if (target.ok !== true) return { ok: false, message: target.message }
          return openNurbsKnotRemoveDialog(api, {
            object: target.curve,
            session: geoSession,
            perform: (values) => applyNurbsKnotEdit('remove', target.curve.id, values),
          })
        },
        deleteSelected: async () => {
          // C3：有网格子对象选择时，删除的是子对象（删相邻三角），不是整个网格。
          // 走 `updateBatch`：多对象也只有一个 undo；任一对象校验失败零写入。
          const subSnapshot = subSelection.snapshot()
          if (subSnapshot.mode === true && subSnapshot.selections.length > 0) {
            const plan = meshSubObjectDeletionPlan(
              geoSession.getState().document,
              subSnapshot.selections,
            )
            if (plan.ok !== true) {
              notify(plan.message, 'error')
              return plan
            }
            const result = await geoSession.updateBatch(plan.patches)
            if (result.ok !== true) return result
            subSelection.clearSelection()
            geoSession.select(null)
            const detail = plan.details
              .map(
                (row) =>
                  `${row.objectId} 删 ${row.removedTriangles} 三角` +
                  (row.removedVertices > 0 ? `、${row.removedVertices} 孤立顶点` : ''),
              )
              .join('；')
            notify(
              t('cad3d.index.deleted-mesh-sub-objects-p0-one-undo-use-u-to', { p0: detail }),
              'info',
            )
            return {
              ok: true,
              deletedSubObjects: subSnapshot.selections.length,
              removedTriangles: plan.removedTriangles,
              removedVertices: plan.removedVertices,
              objectIds: plan.objectIds,
            }
          }
          const ids = selectedObjectIds(geoSession.getState())
          if (ids.length === 0) {
            // P312：没有文档对象选择时，Delete 先删实体、再删 SDF。两类目标
            // 都是真实可删的对象，不能报“没有选中对象”把用户挡回去。
            const bodyIds = selectedSolidBodyIds()
            if (bodyIds.length > 0) {
              for (const bodyId of bodyIds) {
                const disposed = await session.disposeBody(bodyId)
                if (disposed.ok !== true) {
                  notify(disposed.message ?? t('cad3d.index.deleting-body-p0-failed', { p0: bodyId }), 'error')
                  return disposed
                }
              }
              notify(t('cad3d.index.deleted-p0-3d-bodies-kernel-dispose', { p0: bodyIds.length }), 'info')
              return { ok: true, deletedBodies: bodyIds.length, bodyIds }
            }
            const sdfObject = selectedSdfObject()
            if (sdfObject !== null) {
              const removed = sdfSession.remove(sdfObject.id)
              if (removed.ok !== true) {
                notify(removed.message ?? t('cad3d.index.deleting-sdf-object-p0-failed', { p0: sdfObject.id }), 'error')
                return removed
              }
              notify(t('cad3d.index.deleted-sdf-object-p0-client-session-not', { p0: sdfObject.id }), 'info')
              return { ok: true, deletedSdf: sdfObject.id }
            }
            return { ok: false, message: '先选择一个几何对象、实体或 SDF 对象。' }
          }
          // P212：编组选择会一次选中整组；多对象删除走一个脚本事务，
          // 组内点/线互相引用不算“仍被引用”，整组删除仍只有一条 undo。
          if (ids.length > 1) {
            const result = await geoSession.script([{ op: 'delete', ids }])
            if (!result.ok) return result
            geoSession.select(null)
            notify(t('cad3d.index.deleted-p0-objects-one-undo', { p0: ids.length }), 'info')
            return { ok: true, deleted: ids.length, ids }
          }
          const id = ids[0]
          const result = await geoSession.remove(id)
          if (!result.ok) return result
          notify(t('cad3d.index.deleted-p0', { p0: result.deleted ?? id }), 'info')
          return result
        },
        undo: () => geoSession.undo(),
        redo: () => geoSession.redo(),
        save: async () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          const result = await geoSession.save()
          if (!result.ok) return result
          const path = result.path === '' ? 'arch-geo.json' : result.path
          notify(t('cad3d.index.geometry-document-saved-p0', { p0: path }), 'info')
          return result
        },
        saveAs: () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          return openSaveAsDialog(api, { session: geoSession })
        },
        open: () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          return geoSession.open()
        },
        newDocument: () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          return geoSession.newDocument()
        },
        /**
         * 3dm 导入（P183）：与 STEP/网格导入一样读隐藏 input。
         *
         * 验收/脚本可以先 `setInputFiles`：已有文件时直接导入，不依赖 headless
         * 下文件选择框的行为。导入成功即整份文档替换（服务端已清历史），
         * 面板/视口由 `geoSession` 的变更事件刷新；这里只补一条摘要 + 首条告警。
         */
        import3dm: async () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          const file = await pickImportFile(
            threeDmFileInput,
            { accept: ['.3dm'], title: '导入 3dm', allowPath: true },
            '读取 3dm 文件',
          )
          if (file === null) return { ok: true, cancelled: true }
          if (file.error !== undefined) {
            return {
              ok: false,
              message:
                file.error instanceof Error ? file.error.message : String(file.error),
            }
          }
          const result = await geoSession.import3dm(file)
          if (!result.ok) return result
          notify(threeDmImportSummary(result.document), 'info')
          notifyThreeDmWarnings(result.warnings)
          return result
        },
        /** 3dm 导出（P183）：字节交给 Blob 下载，文件名用服务端返回的 model.3dm。 */
        export3dm: async () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          const target = await chooseExportTarget({
            name: 'model.3dm',
            mime: 'application/octet-stream',
          })
          if (target === null) return { ok: true, cancelled: true }
          const result = await geoSession.export3dm(
            target.kind === 'path' ? target : undefined,
          )
          if (!result.ok) return result
          if (result.saved === true && typeof result.savedPath === 'string') {
            notify(t('cad3d.index.exported-3dm-saved-to-p0-p1', { p0: result.savedPath, p1: exportLegalNotice() }), 'info')
            notifyThreeDmWarnings(result.warnings)
            return result
          }
          try {
            downloadFile(doc, result.filename, {
              dataBase64: result.bytesBase64,
              mime: 'application/octet-stream',
            })
          } catch (error) {
            return {
              ok: false,
              message: `下载 3dm 文件失败：${error instanceof Error ? error.message : String(error)}`,
            }
          }
          notify(t('cad3d.index.exported-3dm-p0-p1', { p0: result.filename, p1: exportLegalNotice() }), 'info')
          notifyThreeDmWarnings(result.warnings)
          return result
        },
        /**
         * DXF 导入（P294）：上传 .dxf → 服务端转成曲线并**追加**到当前文档
         * （一条 undo）。成功后选中新曲线并 fit，让用户马上看到导入了什么；
         * skipped/notes 逐条提示（不支持的实体不静默丢）。
         */
        importDxf: async () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          const file = await pickImportFile(
            dxfFileInput,
            { accept: ['.dxf'], title: '导入 DXF', allowPath: true },
            '读取 DXF 文件',
          )
          if (file === null) return { ok: true, cancelled: true }
          if (file.error !== undefined) {
            return {
              ok: false,
              message:
                file.error instanceof Error ? file.error.message : String(file.error),
            }
          }
          const result = await geoSession.importDxf(file)
          if (!result.ok) return result
          view?.fit?.()
          notify(t('cad3d.index.imported-p0-dxf-curves-one-undo', { p0: result.count }), 'info')
          notifyDxfNotes(result.notes)
          notifyDxfSkipped(result.skipped)
          return result
        },
        /** DXF 导出（P294）：当前文档曲线 → 下载 model.dxf；只读文档。 */
        exportDxf: async () => {
          const editing = blockEditActiveMessage()
          if (editing !== null) return { ok: false, message: editing }
          const target = await chooseExportTarget({ name: 'model.dxf', mime: 'application/dxf' })
          if (target === null) return { ok: true, cancelled: true }
          const result = await geoSession.exportDxf(
            target.kind === 'path' ? target : undefined,
          )
          if (!result.ok) return result
          if (result.saved === true && typeof result.savedPath === 'string') {
            notify(t('cad3d.index.exported-dxf-saved-to-p0-p1', { p0: result.savedPath, p1: exportLegalNotice() }), 'info')
            notifyDxfNotes(result.notes)
            notifyDxfSkipped(result.skipped)
            return result
          }
          try {
            downloadFile(doc, result.filename, {
              dataBase64: result.bytesBase64,
              mime: 'application/dxf',
            })
          } catch (error) {
            return {
              ok: false,
              message: `下载 DXF 文件失败：${error instanceof Error ? error.message : String(error)}`,
            }
          }
          notify(t('cad3d.index.exported-dxf-p0-p1', { p0: result.filename, p1: exportLegalNotice() }), 'info')
          notifyDxfNotes(result.notes)
          notifyDxfSkipped(result.skipped)
          return result
        },
        // 脚本/AI 工具（M8/P185）：对话框自己发请求并内联错误；这里只负责把
        // 会话递进去（与其它对话框同一模式）。
        scriptDialog: () => openGeoScriptDialog(api, { session: geoSession }),
        aiToolsDialog: () => openGeoAiToolsDialog(api, { session: geoSession }),
      },
    })

    /**
     * 图层命令（建模页「图层」组）：与几何命令分开，既有 15 条几何命令的
     * id/顺序保持不变。失败原文由命令包装器 notify；成功提示在这里补。
     */
    const layerCommands = createGeoLayerCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: layerActions,
    })

    /**
     * 网格命令（建模页「网格」组，P176/M5b）。
     *
     * 命令层只做“选择是否够/类型对不对”，参数由对话框收，内核流程由
     * `meshSession` 串行执行；失败原文由命令包装器 notify，不在这里加工。
     */
    function meshEditTargets(required) {
      const state = geoSession.getState()
      const reason = meshSelectionReason(state, required)
      if (reason !== null) return { error: reason }
      return {
        objects: selectedMeshObjects(state),
        ordered: selectedMeshesInDocumentOrder(state),
      }
    }

    /**
     * 四边重网格的默认目标边长：按表面积估算约 1000 个四边形（≈2 s 量级），
     * 再用包围盒对角线夹住，避免极扁/极小的输入给出离谱默认值。
     *
     * 为什么不用“当前平均边长”：AutoRemesher 对过粗目标会直接返回 0 个面
     * （粗三角网格的 1 m 平均边长就是这种情形），默认值必须落在可用区间。
     */
    function suggestQuadRemeshEdgeLength(object) {
      const area = meshAreaOf(object)
      if (Number.isFinite(area) && area > 0) {
        const estimated = Math.sqrt(area / 1000)
        const bounds = meshBoundsOf(object)
        if (Number.isFinite(estimated) && estimated > 0) {
          if (bounds === undefined) return estimated
          const diagonal = Math.hypot(
            bounds.max[0] - bounds.min[0],
            bounds.max[1] - bounds.min[1],
            bounds.max[2] - bounds.min[2],
          )
          if (Number.isFinite(diagonal) && diagonal > 0) {
            return Math.min(Math.max(estimated, diagonal / 5000), diagonal / 5)
          }
          return estimated
        }
      }
      return meshAverageEdgeLength(object)
    }

    const meshActions = {
      // P297：网格命令主入口改为命令行逐步提示；旧对话框保留为 legacy（见
      // `legacyMeshDialog` 调试入口），不再由功能区直接调用。
      importMesh: () => meshPromptSession.start('import'),
      booleanMeshes: () => meshPromptSession.start('boolean'),
      splitMesh: () => runMeshSplitPreview({}),
      trimMesh: () => runMeshTrimPreview({}),
      joinMeshes: () => runMeshJoinPreview({}),
      extrudePolyMeshFaces: () => extrudePolyMeshFacesAction({ distance: 1 }),
      mergePolyMeshFaces: () => mergePolyMeshFacesAction(),
      explodePolyMesh: () => explodePolyMeshCommandAction(),
      splitPolyMeshFace: () => splitPolyMeshFaceCommandAction(),
      loopCutPolyMesh: () => loopCutPolyMeshCommandAction(),
      collapseEdgePolyMesh: () => collapseEdgePolyMeshCommandAction(),
      extractMeshEdges: () => runMeshExtractEdges({}),
      simplifyMesh: () => meshPromptSession.start('simplify'),
      remeshMesh: () => meshPromptSession.start('remesh'),
      quadRemeshMesh: () => meshPromptSession.start('quadremesh'),
      repairMesh: () => meshPromptSession.start('repair'),
      weldMesh: () => meshPromptSession.start('weld'),
      unweldMesh: () => meshPromptSession.start('unweld'),
      cleanupMesh: () => runMeshEditPreview('cleanup', {}),
      normalsMesh: () => runMeshEditPreview('normals', { mode: 'unify' }),
      fillHolesMesh: () => meshPromptSession.start('fillHoles'),
      boundaryMesh: () => runMeshBoundary(),
      // P253/M5：只读分析与显示开关。分析不写文档；display 只改材质/覆盖层。
      analyzeCurvature: () => runMeshCurvatureAnalysis({}),
      analyzeDraft: () => runMeshDraftAnalysis({}),
      analyzeEdges: () => runMeshEdgeAnalysis({}),
      analyzeStats: () => runMeshStatistics({}),
      showMeshDisplay: () => {
        const text = showMeshDisplayPrompt()
        notify(text, 'info')
        return { ok: true }
      },
      measureMesh: async () => {
        const target = meshEditTargets(1)
        if (target.error !== undefined) return { ok: false, message: target.error }
        const object = target.objects[0]
        const result = await meshSession.measureObject(object.id)
        if (!result.ok) return result
        const measure = result.measure
        notify(
          t('cad3d.index.mesh-measurement-p0-volume-p1', { p0: object.id, p1: formatVolume(measure.volume) }) +
            t('cad3d.index.area-p0-triangles-p1', { p0: formatArea(measure.area), p1: measure.triangleCount }) +
            `${measure.manifold === true ? t('cad3d.panel.manifold') : t('cad3d.index.non-manifold')}。`,
          'info',
        )
        return result
      },
      exportMesh: () => meshPromptSession.start('export'),
    }

    /* ─────────────── 网格命令行提示（P297） ─────────────── */

    /** 网格提示命令 id（功能区/命令栏共用；用于启动时切到「命令」标签）。 */
    const MESH_PROMPT_COMMAND_IDS = Object.freeze({
      boolean: 'cad3d.geo.mesh-boolean',
      simplify: 'cad3d.geo.mesh-simplify',
      remesh: 'cad3d.geo.mesh-remesh',
      quadremesh: 'cad3d.geo.mesh-quadremesh',
      repair: 'cad3d.geo.mesh-repair',
      weld: 'cad3d.geo.mesh-weld',
      unweld: 'cad3d.geo.mesh-unweld',
      fillHoles: 'cad3d.geo.mesh-fill-holes',
      import: 'cad3d.geo.mesh-import',
      export: 'cad3d.geo.mesh-export',
    })

    /**
     * 网格提示的目标对象：优先子选择所在对象，否则唯一选中网格。
     *
     * 与 `meshEditObjectId` 同一口径，但接受外部快照：会话订阅到选择变化时
     * 按**那一刻**的选择复核，而不是再读一次可能已经更新的会话。
     */
    function meshPromptObjectOfState(state) {
      const snapshot = subSelection.snapshot()
      const selections = Array.isArray(snapshot.selections) ? snapshot.selections : []
      const ids = []
      for (const selection of selections) {
        const objectId = selection?.objectId
        if (typeof objectId === 'string' && objectId !== '' && !ids.includes(objectId)) {
          ids.push(objectId)
        }
      }
      if (ids.length > 1) {
        return { error: '一次只能编辑一个网格对象（当前子选择跨了多个对象）。' }
      }
      if (ids.length === 1) return { objectId: ids[0] }
      const meshes = selectedMeshObjects(state ?? geoSession.getState())
      if (meshes.length === 0) {
        return { error: '先选中 1 个网格对象（或进入边子对象模式选边）。' }
      }
      if (meshes.length > 1) return { error: '一次只能编辑一个网格对象。' }
      return { objectId: meshes[0].id }
    }

    /** 解析一次网格命令的目标；布尔要恰 2 个网格（顺序 = a、b）。 */
    function resolveMeshPromptTarget(kind, state) {
      const docState = state ?? geoSession.getState()
      if (kind === 'import') return { ok: true }
      if (kind === 'boolean') {
        const meshes = selectedMeshObjects(docState)
        if (meshes.length !== 2) {
          return {
            ok: false,
            message: `网格布尔需要恰好 2 个网格（当前选中 ${meshes.length} 个）。`,
          }
        }
        return { ok: true, objectIds: [meshes[0].id, meshes[1].id] }
      }
      const target = meshPromptObjectOfState(docState)
      if (target.error !== undefined) return { ok: false, message: target.error }
      return { ok: true, objectId: target.objectId }
    }

    /** 提示会话的上下文：平均边长/四边建议边长/已选边（拆分按边用）。 */
    function meshPromptContext(kind) {
      const state = geoSession.getState()
      const objects = selectedObjects(state)
      let mesh = objects.find((object) => object?.kind === 'mesh')
      if (mesh === undefined) {
        const target = meshPromptObjectOfState(state)
        if (target.error === undefined) {
          const found = findObject(state.document, target.objectId)
          if (found?.kind === 'mesh') mesh = found
        }
      }
      const context = {}
      if (mesh !== undefined) {
        const average = meshAverageEdgeLength(mesh)
        if (Number.isFinite(average) && average > 0) context.averageEdgeLength = average
        context.suggestedEdgeLength = suggestQuadRemeshEdgeLength(mesh)
        if (kind === 'unweld') {
          const edges = meshEditSelectedEdges(mesh.id)
          context.hasSelectedEdges = edges.length > 0
          context.edges = edges
        }
      }
      return context
    }

    /** 网格导入的文件选择：预选文件优先（验收 setInputFiles），否则打开选择框。 */
    async function pickMeshImportFile() {
      const preselected = await readSelectedFile(meshFileInput ?? undefined)
      if (preselected !== null) return preselected
      return pickFile(doc, meshFileInput)
    }

    /** 网格预览 → 视口（与 runMesh*Preview 同一套 setMeshEditPreview 形状）。 */
    function meshPromptSetPreview(preview) {
      if (preview === null || typeof preview !== 'object') {
        geoOverlay?.setMeshEditPreview?.(null)
        return null
      }
      return (
        geoOverlay?.setMeshEditPreview?.({
          objectId: preview.objectId,
          op: preview.op,
          ...(Array.isArray(preview.meshes)
            ? { meshes: preview.meshes }
            : { mesh: preview.mesh }),
        }) ?? null
      )
    }

    /** 应用预览：一条 undo；成功后清掉视口预览。 */
    async function applyMeshPromptEdit(objectId) {
      const result = await meshSession.applyEdit(objectId)
      if (result?.ok === true) geoOverlay?.setMeshEditPreview?.(null)
      return result
    }

    /** 导出：内核出字节 → Blob 下载；`path` 只覆盖下载文件名。 */
    async function exportMeshPrompt(objectId, format, requestedName) {
      const exported = await meshSession.exportObject(objectId, format)
      if (exported.ok !== true) return exported
      const normalized = normalizeMeshExportName(requestedName)
      if (normalized.ok !== true) return normalized
      const filename = normalized.name === '' ? exported.filename : normalized.name
      try {
        downloadFile(doc, filename, {
          dataBase64: exported.bytesBase64,
          mime: 'application/octet-stream',
        })
      } catch (error) {
        return {
          ok: false,
          message: t('cad3d.dialog.failed-to-download-mesh-p0', { p0: error instanceof Error ? error.message : String(error) }),
        }
      }
      notify(exportLegalNotice(), 'info')
      lastMeshExport = {
        objectId,
        format,
        filename,
        defaultFilename: exported.filename,
        byteLength:
          typeof exported.bytesBase64 === 'string'
            ? Math.floor((exported.bytesBase64.length * 3) / 4)
            : 0,
      }
      return { ...exported, filename }
    }

    meshPromptSession = createGeoMeshPromptSession({
      getGeoState: () => geoSession.getState(),
      resolveTarget: (kind, state) => resolveMeshPromptTarget(kind, state),
      getContext: (kind) => meshPromptContext(kind),
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      setPreview: (preview) => meshPromptSetPreview(preview),
      previewEdit: (objectId, op, request) =>
        meshSession.previewEdit(objectId, op, request),
      previewBoolean: (aId, bId, op, request) =>
        meshSession.previewBoolean(aId, bId, op, request),
      previewRepair: (objectId, request) => meshSession.previewRepair(objectId, request),
      applyEdit: (objectId) => applyMeshPromptEdit(objectId),
      clearEdit: () => meshSession.clearEdit(),
      pickImportFile: () => pickMeshImportFile(),
      importFile: (file) => meshSession.importFileToDocument(file),
      exportMesh: (objectId, format, name) =>
        exportMeshPrompt(objectId, format, name),
      refreshRibbon: () => api.refreshRibbon?.(),
      subscribeGeo: (listener) => geoSession.subscribe(listener),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
      // 重新选择：清空选择再触发同一条命令 → 没有预选，自然进入 awaitSelection。
      reselect: (kind) => {
        geoSession.select(null)
        const commandId = kind === null ? null : MESH_PROMPT_COMMAND_IDS[kind]
        const command = commandId === null ? undefined : commandRegistry.get(commandId)
        return command === undefined
          ? { ok: false, message: '重新选择失败：命令未注册。' }
          : command.run()
      },
      resetLegacyPreview: () => {
        if (meshEditPromptActive || meshSession.pendingEdit() !== null) {
          clearMeshEditPreview()
        }
      },
    })

    /* ─────────────── 曲线编辑命令行提示（P298） ─────────────── */

    /** 曲线提示命令 id（功能区/命令栏共用；用于启动时切到「命令」标签与重选）。 */
    const CURVE_PROMPT_COMMAND_IDS = Object.freeze({
      divide: 'cad3d.geo.curve-divide',
      divideDistance: 'cad3d.geo.curve-divide-distance',
      intersect: 'cad3d.geo.curve-intersect',
      split: 'cad3d.geo.curve-split',
      trim: 'cad3d.geo.curve-trim',
      extend: 'cad3d.geo.curve-extend',
    })

    /**
     * 曲线命令的选择校验（按 kind）。
     *
     * 顺序即选择顺序：打断的第 1 条是目标、其余是切割线；相交每两条一组求交；
     * 修剪/延伸先选切割边/边界，目标在视口里再点。
     */
    function resolveCurvePromptTarget(kind, state) {
      const curves = selectedObjects(state).filter((object) =>
        CURVE_PROMPT_KINDS.includes(kind) && isCurveObjectKind(object?.kind),
      )
      const ids = curves.map((object) => object.id)
      if (kind === 'divide' || kind === 'divideDistance') {
        if (ids.length !== 1) {
          return { ok: false, message: `等分需要恰好选择 1 条曲线（当前 ${ids.length} 条）。` }
        }
      } else if (kind === 'intersect') {
        if (ids.length < 2) {
          return { ok: false, message: `相交至少需要 2 条曲线（当前 ${ids.length} 条）。` }
        }
      } else if (ids.length < 1) {
        return {
          ok: false,
          message:
            kind === 'trim'
              ? '先选择至少 1 条切割边，再在视口点选要移除的目标段。'
              : kind === 'extend'
                ? '先选择至少 1 条边界曲线，再点选要延伸的曲线端部。'
                : '先选择 1 条目标曲线（其余选中曲线作为切割线）。',
        }
      }
      return { ok: true, objectIds: ids }
    }

    /** 文档曲线 kind 白名单（含 line/polyline；几何编辑命令都接受）。 */
    function isCurveObjectKind(kind) {
      return (
        typeof kind === 'string' &&
        [
          'line',
          'polyline',
          'circle',
          'arc',
          'ellipse',
          'spline',
          'nurbs-curve',
          'trimmed-curve',
          'offset-curve',
        ].includes(kind)
      )
    }

    /**
     * 点到曲线的精确参数：line/polyline 走解析最近点，其余走内核投影。
     *
     * 返回 `{ok, point, parameter, distance}`（与内核 projection 同字段）。
     */
    async function curvePromptProjectPoint(objectId, point) {
      const state = geoSession.getState()
      const object = findObject(state.document, objectId)
      if (object === undefined) {
        return { ok: false, message: `曲线 ${objectId} 已不存在。` }
      }
      if (isAnalyticCurveObject(object)) {
        const nearest = nearestOnAnalyticCurve(state.document, object, point)
        if (nearest.ok !== true) return nearest
        return {
          ok: true,
          point: nearest.point,
          parameter: nearest.parameter,
          distance: nearest.distance,
        }
      }
      if (!isKernelCurveObject(object)) {
        return { ok: false, message: `曲线 ${object.id} 是 ${object.kind}，不能投影。` }
      }
      const projected = await curveSession.projectPointToCurve(objectId, point)
      if (projected?.ok !== true) return projected
      return {
        ok: true,
        point: projected.projection.point,
        parameter: projected.projection.parameter,
        distance: projected.projection.distance,
      }
    }

    /**
     * 曲线编辑计划的写入：一条脚本事务（create/update/delete 同一条 undo）。
     *
     * 服务端原子执行；失败原文透出，客户端不另写一半。成功后选中新建对象
     * （或计划指定的 id），与对话框入口的“一条 undo + 选中结果”一致。
     */
    async function applyCurveEditPlan(plan) {
      const actions = Array.isArray(plan?.actions) ? plan.actions : []
      if (actions.length === 0) return { ok: true, ids: [] }
      const result = await geoSession.script(actions)
      if (result?.ok !== true) return result
      const ids = Array.isArray(result.ids) ? result.ids : []
      const selectIds = [
        ...new Set([
          ...ids,
          ...(Array.isArray(plan.selectIds) ? plan.selectIds : []),
        ]),
      ].filter((id) => typeof id === 'string' && id !== '')
      if (selectIds.length > 0) geoSession.selectMany(selectIds)
      return { ...result, ids }
    }

    /** 曲线预览 → 视口（点 + 多条折线；与绘制预览同一渲染层）。 */
    function curvePromptSetPreview(preview) {
      const overlay = geoOverlay
      if (preview === null || typeof preview !== 'object') {
        overlay?.setDrawPreview?.(null)
        return null
      }
      const points = Array.isArray(preview.points) ? preview.points : []
      const paths = Array.isArray(preview.paths) ? preview.paths : []
      if (points.length === 0 && paths.length === 0) {
        overlay?.setDrawPreview?.(null)
        return null
      }
      return (
        overlay?.setDrawPreview?.({
          points,
          paths,
          closed: preview.closed === true,
          mode: 'curve-edit',
        }) ?? null
      )
    }

    curvePromptSession = createGeoCurvePromptSession({
      getGeoState: () => geoSession.getState(),
      resolveTarget: (kind, state) => resolveCurvePromptTarget(kind, state ?? geoSession.getState()),
      getCurve: (id) => findObject(geoSession.getState().document, id),
      divide: (objectId, request) => curveSession.divideObject(objectId, request),
      projectPoint: (objectId, point) => curvePromptProjectPoint(objectId, point),
      intersect: (a, b) => curveSession.intersectObjects(a, b),
      intersectWithAnalytic: (objectId, segments) =>
        curveSession.intersectObjectWithSegments(objectId, segments),
      applyPlan: (plan) => applyCurveEditPlan(plan),
      setPreview: (preview) => curvePromptSetPreview(preview),
      clearPreview: () => {
        geoOverlay?.setDrawPreview?.(null)
      },
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refreshRibbon: () => api.refreshRibbon?.(),
      subscribeGeo: (listener) => geoSession.subscribe(listener),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
      reselect: (kind) => {
        geoSession.select(null)
        const commandId = kind === null ? null : CURVE_PROMPT_COMMAND_IDS[kind]
        const command = commandId === null ? undefined : commandRegistry.get(commandId)
        return command === undefined
          ? { ok: false, message: '重新选择失败：命令未注册。' }
          : command.run()
      },
    })

    /**
     * 旧对话框/参数入口（legacy）：功能区默认已改为命令行提示；原对话框与
     * 原来的“直接求交”实现保留，由验收/调试钩子 `legacyCurveDialog(kind)` 调用，
     * 语义与 P298 之前一致。
     */
    function legacyCurveDialog(kind) {
      if (kind === 'trim') {
        const target = curveEditTargets(1, 'trim')
        if (target.error !== undefined) return { ok: false, message: target.error }
        return openCurveTrimDialog(api, { session: geoSession, sourceId: target.objects[0].id })
      }
      if (kind === 'split') {
        const target = curveEditTargets(1, 'split')
        if (target.error !== undefined) return { ok: false, message: target.error }
        return openCurveSplitDialog(api, { session: geoSession, sourceId: target.objects[0].id })
      }
      if (kind === 'intersect') {
        const target = curveEditTargets(2, 'intersect')
        if (target.error !== undefined) return { ok: false, message: target.error }
        const [first, second] = target.objects
        return curveSession.intersectObjects(first.id, second.id).then((intersected) => {
          if (!intersected.ok) return intersected
          const built = buildIntersectionPointPayloads(intersected.intersections)
          if (!built.ok) return built
          if (built.payloads.length === 0) return { ok: true, count: 0 }
          return geoSession.createBatch(built.payloads)
        })
      }
      return { ok: false, message: `没有旧对话框入口：${String(kind)}。` }
    }

    /**
     * 旧对话框入口（legacy）：功能区默认已改为命令行提示；原对话框函数保留，
     * 由调试/验收钩子 `legacyMeshDialog(kind)` 调用，语义与 P297 之前一致。
     */
    function legacyMeshDialog(kind) {
      if (kind === 'boolean') {
        const target = meshEditTargets(2)
        if (target.error !== undefined) return { ok: false, message: target.error }
        const [first, second] = target.objects
        return openMeshBooleanDialog(api, {
          meshSession,
          meshes: [
            { id: first.id, label: t('cad3d.dialog.p0-triangles-2', { p0: first.triangleCount ?? '?' }) },
            { id: second.id, label: t('cad3d.dialog.p0-triangles-2', { p0: second.triangleCount ?? '?' }) },
          ],
        })
      }
      if (
        kind === 'simplify' ||
        kind === 'remesh' ||
        kind === 'quadremesh' ||
        kind === 'export'
      ) {
        const target = meshEditTargets(1)
        if (target.error !== undefined) return { ok: false, message: target.error }
        const object = target.objects[0]
        if (kind === 'simplify') {
          return openMeshSimplifyDialog(api, {
            meshSession,
            objectId: object.id,
            triangleCount: object.triangleCount,
          })
        }
        if (kind === 'remesh') {
          return openMeshRemeshDialog(api, {
            meshSession,
            objectId: object.id,
            triangleCount: object.triangleCount,
            averageEdgeLength: meshAverageEdgeLength(object),
          })
        }
        if (kind === 'quadremesh') {
          return openMeshQuadRemeshDialog(api, {
            meshSession,
            objectId: object.id,
            triangleCount: object.triangleCount,
            averageEdgeLength: meshAverageEdgeLength(object),
            suggestedEdgeLength: suggestQuadRemeshEdgeLength(object),
            onPreview: (result, previewOptions) => {
              geoOverlay?.setMeshEditPreview?.({
                objectId: object.id,
                op: 'quadremesh',
                mesh: result.mesh,
              })
              showMeshEditPrompt('quadremesh', result, previewOptions)
            },
          })
        }
        return openMeshExportDialog(api, {
          meshSession,
          objectId: object.id,
          download: (result) => {
            downloadFile(doc, result.filename, {
              dataBase64: result.bytesBase64,
              mime: 'application/octet-stream',
            })
            notify(exportLegalNotice(), 'info')
          },
        })
      }
      return {
        ok: false,
        message:
          `没有网格对话框「${String(kind)}」；` +
          '可用 boolean / simplify / remesh / quadremesh / export。',
      }
    }

    const meshCommands = createGeoMeshCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: meshActions,
    })

    /**
     * SDF 动作（P245）：创建/组合/变换走客户端会话；预览/转网格才触网。
     *
     * 失败原文由命令包装器 `notify`，这里只在成功时补一条可核对的摘要；
     * 「近似网格、非 B-rep」的说法在提示与通知里都保留，避免用户误解产物。
     */
    const sdfActions = {
      sphere: () => extraPromptSession.start('sdf:sphere'),
      box: () => extraPromptSession.start('sdf:box'),
      cylinder: () => extraPromptSession.start('sdf:cylinder'),
      cone: () => extraPromptSession.start('sdf:cone'),
      torus: () => extraPromptSession.start('sdf:torus'),
      plane: () => extraPromptSession.start('sdf:plane'),
      union: () => extraPromptSession.start('sdf:union'),
      smoothUnion: () => extraPromptSession.start('sdf:smoothUnion'),
      subtract: () => extraPromptSession.start('sdf:subtract'),
      intersect: () => extraPromptSession.start('sdf:intersect'),
      translate: () => extraPromptSession.start('sdf:translate'),
      rotate: () => extraPromptSession.start('sdf:rotate'),
      scale: () => extraPromptSession.start('sdf:scale'),
      offset: () => extraPromptSession.start('sdf:offset'),
      resolution: () => extraPromptSession.start('sdf:resolution'),
      selectObject: () => openSdfSelectDialog(api, { session: sdfSession }),
      preview: async () => {
        const result = await sdfSession.preview()
        if (result.ok === true) {
          const info = result.preview?.info
          notify(t('cad3d.index.sdf-preview-p0-approximate-mesh-not-a-b-rep', { p0: formatSdfPreviewInfo(info) }), 'info')
        }
        return result
      },
      toMesh: async () => {
        const result = await sdfSession.toMesh()
        if (result.ok === true) {
          const triangles = Number.isFinite(result.triangleCount)
            ? t('cad3d.dialog.p0-triangles-2', { p0: result.triangleCount })
            : '三角数未知'
          notify(
            t('cad3d.index.created-mesh-object-p0-p1-sdf-approximate-mesh', { p0: String(result.id ?? ''), p1: triangles }),
            'info',
          )
        }
        return result
      },
      deleteObject: () => {
        const state = sdfSession.getState()
        const id = state.selectedId
        if (typeof id !== 'string' || id === '') {
          return { ok: false, message: '先选中一个 SDF 对象。' }
        }
        const result = sdfSession.remove(id)
        if (result.ok === true) {
          notify(t('cad3d.index.deleted-sdf-object-p0-converted-document-meshes', { p0: id }), 'info')
        }
        return result
      },
    }

    const sdfCommands = createGeoSdfCommands({
      getState: () => geoSession.getState(),
      getSdfState: () => sdfSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: sdfActions,
    })

    /**
     * B-rep 命令（建模页「B-rep 编辑」组，P181/M4）。
     *
     * 选择来自两处：实体视口的选中体（`session`）与几何面板选中的曲面
     * （`geoSession` + `surfaceSession` 的 surfaceId，仅加厚可用）。命令层
     * 判断"选够没有"；参数对话框收完参数后由 `runBrepOperation` 串行跑内核。
     */
    function brepSelection() {
      const state = session.getState()
      const bodyIds = Array.isArray(state.selectedBodyIds) ? state.selectedBodyIds : []
      let thickenTarget = null
      let thickenUnavailableReason = null
      if (bodyIds.length > 0) {
        const primary = bodyIds.at(-1)
        thickenTarget = { id: primary, label: `实体 ${primary}` }
      } else {
        const selectedGeoId = geoSession.getState().selectedId
        if (selectedGeoId !== null) {
          const info = surfaceSession.getInfo?.(selectedGeoId)
          if (typeof info?.surfaceId === 'string' && info.surfaceId !== '') {
            thickenTarget = { id: info.surfaceId, label: `${selectedGeoId}（曲面）` }
          } else {
            thickenUnavailableReason = '选中的曲面尚未在内核中就绪（等曲面网格加载后再试）。'
          }
        }
      }
      return {
        bodyIds,
        faceIds: Array.isArray(state.selectedFaceIds) ? state.selectedFaceIds : [],
        thickenTarget,
        thickenUnavailableReason,
      }
    }

    const BREP_LABELS = Object.freeze({
      fillet: t('cad3d.session.fillet'),
      chamfer: t('cad3d.session.chamfer'),
      shell: '抽壳',
      offset: '偏移体',
      thicken: t('cad3d.session.thicken'),
      section: t('cad3d.dialog.section'),
    })

    /**
     * 跑一次 B-rep 编辑并网格化结果；成功按 kind/volume/area/faceCount/valid
     * 通知，失败原文交给命令包装器。结果已生成但网格化失败时**两者都报告**：
     * 结果确实存在（面板可见），但画面画不出来。
     */
    async function runBrepOperation(op) {
      const label = BREP_LABELS[op.kind] ?? 'B-rep 操作'
      const applied = await brepSession.apply(op)
      if (!applied.ok) return applied
      const tessellated = await brepSession.tessellate(applied.brepId)
      const result = applied.result
      const volumeText = Number.isFinite(result.volume)
        ? `体积 ${formatVolume(result.volume)}、`
        : ''
      const edges =
        tessellated.ok && Number.isFinite(tessellated.edgeCount) && tessellated.edgeCount > 0
          ? `；交线 ${tessellated.edgeCount} 条`
          : ''
      notify(
        t('cad3d.index.p0-p1-p2-area-p3', { p0: label, p1: applied.brepId, p2: volumeText, p3: formatArea(result.area) }) +
          t('cad3d.index.p0-faces-p1-p2', { p0: result.faceCount, p1: result.valid ? t('cad3d.panel.valid') : t('cad3d.index.invalid'), p2: edges }),
        'info',
      )
      if (!tessellated.ok) {
        return {
          ok: false,
          message: `B-rep 结果 ${applied.brepId} 已生成，但网格化失败：${tessellated.message}`,
        }
      }
      return { ok: true, brepId: applied.brepId, result, mesh: tessellated.mesh }
    }

    brepPromptSession = createGeoBrepPromptSession({
      getState: () => session.getState(),
      getSelection: () => brepSelection(),
      runBrepOperation: (request) => runBrepOperation(request),
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refreshRibbon: () => api.refreshRibbon?.(),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
    })

    const brepActions = {
      fillet: () => brepPromptSession.start('fillet'),
      chamfer: () => brepPromptSession.start('chamfer'),
      shell: () => brepPromptSession.start('shell'),
      offset: () => brepPromptSession.start('offset'),
      thicken: () => brepPromptSession.start('thicken'),
      section: () => brepPromptSession.start('section'),
      toggleDisplay: () => {
        const mode = brepSession.cycleDisplayMode()
        notify(t('cad3d.index.b-rep-display-mode-p0', { p0: BREP_DISPLAY_LABELS[mode] }), 'info')
        return { ok: true, displayMode: mode }
      },
      clearResults: async () => {
        const state = brepSession.state()
        const count = Array.isArray(state.results) ? state.results.length : 0
        const cleared = await brepSession.clearAll()
        if (!cleared.ok) return cleared
        notify(t('cad3d.index.cleared-p0-b-rep-results', { p0: cleared.cleared ?? count }), 'info')
        return cleared
      },
    }

    const brepCommands = createGeoBrepCommands({
      getState: () => session.getState(),
      getSelection: brepSelection,
      getBrepState: () => brepSession.state(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: brepActions,
    })

    /* ──────────────── 曲面编辑：缝合 / 按平面修剪（P192/M3 收尾） ──────────────── */

    /**
     * 动作前重查选择：对话框打开期间用户可能改选/删除对象。
     *
     * 返回 `{error}` 或 `{objects}`；数量/类型/内核状态统一由
     * `surfaceEditReason` 判，命令层不另写一套规则。
     */
    function requiredSurfaceObjects(mode) {
      const geoState = geoSession.getState()
      const reason = surfaceEditReason(geoState, session.getState(), mode)
      if (reason !== null) return { error: reason }
      return { objects: selectedSurfaceObjects(geoState).objects }
    }

    /**
     * 确保每个选中曲面都有内核 `surface-N`（文档定义变化时 surfaceSession
     * 会重建，所以提交前必须再 ensure 一次，不能沿用点击时的 id）。
     */
    async function ensureSurfaceIds(objects) {
      const document = geoSession.getState().document
      const surfaceIds = []
      for (const object of objects) {
        const ensured = await surfaceSession.ensure(object.id, document)
        if (ensured.ok !== true) {
          return { ok: false, message: ensured.message }
        }
        surfaceIds.push(ensured.surfaceId)
      }
      return { ok: true, surfaceIds }
    }

    /**
     * 曲面级 B-rep 操作的结果汇报：采纳在 session 内完成，这里补网格化与通知。
     *
     * 结果已生成但网格化失败时**两者都报告**（结果在面板可见，但画面画不出来），
     * 与 M4 的 `runBrepOperation` 同一口径。
     */
    async function runSurfaceOperation(label, operation) {
      let adopted
      try {
        adopted = await operation()
      } catch (error) {
        return {
          ok: false,
          message: `${label}失败：${error instanceof Error ? error.message : String(error)}`,
        }
      }
      if (adopted === undefined || adopted === null) {
        return { ok: false, message: `${label}失败：内核没有返回结果。` }
      }
      if (adopted.ok !== true) return adopted
      const tessellated = await brepSession.tessellate(adopted.brepId)
      const result = adopted.result
      notify(
        t('cad3d.index.p0-p1-area-p2', { p0: label, p1: adopted.brepId, p2: formatArea(result.area) }) +
          t('cad3d.index.p0-faces-p1', { p0: result.faceCount, p1: result.valid ? t('cad3d.panel.valid') : t('cad3d.index.invalid') }),
        'info',
      )
      if (tessellated.ok !== true) {
        return {
          ok: false,
          message: `B-rep 结果 ${adopted.brepId} 已生成，但网格化失败：${tessellated.message}`,
        }
      }
      return { ok: true, brepId: adopted.brepId, result, mesh: tessellated.mesh }
    }

    /**
     * 写文档之前用内核**预览**一条重建链（预览结果立即释放，不登记为 B-rep 结果）。
     *
     * S3 的 join / trim-curve 是"文档历史"操作：先把"如果写入会得到什么"在内核
     * 里跑一遍，失败时零写入（来源曲面原样保留）；这与 p238 创建曲面的
     * "非法选择零写入"同一口径。
     */
    async function previewSurfaceChain(steps, label) {
      const preview = await brepSession.previewChain(steps)
      if (preview.ok !== true) {
        return {
          ok: false,
          message:
            typeof preview.message === 'string' && preview.message !== ''
              ? `${label}预览失败：${preview.message}`
              : `${label}预览失败。`,
        }
      }
      return { ok: true, result: preview.result }
    }

    /**
     * Phase 2：曲面交互命令的实时视口网格预览（buildChain → tessellate → finally dispose）。
     * 只用于提示会话的半透明预览；任何步骤失败都会如实返回原因并清理临时 B-rep。
     */
    async function previewSurfaceChainMesh(steps, kind) {
      const built = await brepSession.buildChain(steps)
      if (built.ok !== true) {
        return {
          ok: false,
          message:
            typeof built.message === 'string' && built.message !== ''
              ? built.message
              : `${kind} 预览失败。`,
        }
      }
      try {
        const meshRes = await brepSession.tessellate(built.brepId)
        return {
          ok: true,
          kind,
          area: built.result?.area ?? null,
          faceCount: built.result?.faceCount ?? null,
          mesh: meshRes?.ok === true ? (meshRes.mesh ?? null) : null,
        }
      } finally {
        await brepSession.dispose(built.brepId)
      }
    }

    /**
     * 当前子选择里的多重曲面**面**目标（P261 ExtractSrf/逐面颜色共用）。
     *
     * 只看 poly-face；poly-edge 不参与面命令（命令的 selection.kinds 也只允许
     * poly-face，正常的命令选择阶段不会混入边）。
     */
    function polyFaceSelectionTargets() {
      const state = geoSession.getState()
      const selections = subSelection.snapshot().selections
      const target = collectPolySurfaceSelectionTarget(selections)
      if (target.faces.length === 0) {
        return {
          ok: false,
          message: '先选中至少一张多重曲面的面（子对象模式 · 面）。',
        }
      }
      const objects = new Map()
      for (const group of target.byObject) {
        if (group.faceIndices.length === 0) continue
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return { ok: false, message: `选中的子对象 ${group.objectId} 不是多重曲面，请重新选择。` }
        }
        objects.set(group.objectId, object)
      }
      return { ok: true, faces: target.faces, byObject: target.byObject, objects }
    }

    /**
     * 逐面提取内核快照 → polysurface 创建 payload（P261）。
     *
     * `keepSources` 给 ExtractSrf 用：新对象记录来源多重曲面，删除保护仍生效。
     * Explode 必须为 false——它要在**同一事务**里删除原对象，而 `sources` 引用
     * 会被删除保护判成 409（见 P261 文档限制）。
     */
    async function extractFacePayloads(target, keepSources) {
      const payloads = []
      for (const group of target.byObject) {
        if (group.faceIndices.length === 0) continue
        const object = target.objects.get(group.objectId)
        if (object === undefined) continue
        for (const faceIndex of group.faceIndices) {
          const snapshot = await brepSession.extractFace(object.brep, faceIndex)
          if (snapshot.ok !== true) {
            return {
              ok: false,
              message:
                typeof snapshot.message === 'string' && snapshot.message !== ''
                  ? `提取 ${object.id} 第 ${faceIndex} 张面失败：${snapshot.message}`
                  : `提取 ${object.id} 第 ${faceIndex} 张面失败。`,
            }
          }
          const built = buildExtractedPolySurfacePayload(
            keepSources ? object.id : '',
            snapshot,
            {
              // P266：ExtractSrf 记 extract、Explode 记 explode；faces 只有 1 张。
              // `historySourceId` 让 Explode（sources 为空）也能保留溯源。
              op: keepSources ? 'extract' : 'explode',
              faces: [faceIndex],
              historySourceId: object.id,
            },
          )
          if (built.ok !== true) return built
          payloads.push(built.payload)
        }
      }
      return { ok: true, payloads }
    }

    /**
     * 给当前选中的多重曲面面写颜色覆盖（P261）：`null` = 清除覆盖。
     *
     * 每个对象一条 patch（服务端整表替换），整批一条 undo；返回失败原文。
     */
    async function applyPolyFaceColor(color) {
      const target = polyFaceSelectionTargets()
      if (target.ok !== true) return target
      const patches = []
      for (const group of target.byObject) {
        if (group.faceIndices.length === 0) continue
        const object = target.objects.get(group.objectId)
        if (object === undefined) continue
        const applied = applyFaceColors(object.faceColors, group.faceIndices, color)
        if (applied.ok !== true) return applied
        patches.push({ id: object.id, patch: { faceColors: applied.faceColors } })
      }
      if (patches.length === 0) {
        return { ok: false, message: '先选中至少一张多重曲面的面。' }
      }
      const result = await geoSession.updateBatch(patches)
      if (result.ok !== true) return result
      notify(
        color === null
          ? t('cad3d.index.cleared-the-selected-face-colors-of-p0', { p0: patches.length })
          : t('cad3d.index.set-the-selected-face-color-of-p0-polysurfaces', { p0: patches.length, p1: color }),
        'info',
      )
      return { ok: true, patches, faceColors: color }
    }

    /** OffsetSrf / Shell 共享标量执行入口（P363 命令行提示使用）。 */
    async function applySurfaceScalarEdit(scalarKind, objectId, value) {
      const current = geoSession.getState()
      const reason = surfaceEditReason(current, session.getState(), 'scalar')
      if (reason !== null) return { ok: false, message: reason }
      const currentObject = findObject(current.document, objectId)
      if (currentObject === undefined) {
        return { ok: false, message: '目标曲面已失效，请重新选择曲面。' }
      }
      const chain = await surfaceSession.chainSteps(currentObject.id)
      if (chain.ok !== true) return chain
      const isOffset = scalarKind === 'surface-offset'
      const steps = isOffset
        ? [...chain.steps, { type: 'offset', distance: value }]
        : [...chain.steps, { type: 'shell', thickness: value }]
      const labelKey = isOffset ? 'offset-srf' : 'shell'
      const preview = await previewSurfaceChain(steps, SURFACE_EDIT_LABELS[labelKey])
      if (preview.ok !== true) return preview
      const payload = isOffset
        ? buildOffsetSurfacePayload(currentObject.id, value)
        : buildShellSurfacePayload(currentObject.id, value)
      if (payload.ok !== true) return payload
      const created = await geoSession.create(payload.payload)
      if (created.ok !== true) return created
      if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
      const result = preview.result ?? {}
      const detail = isOffset
        ? Number.isFinite(result.area)
          ? `，面积 ${formatArea(result.area)}`
          : ''
        : Number.isFinite(result.volume)
          ? `，体积 ${formatVolume(result.volume)}`
          : ''
      notify(
        t('cad3d.index.p0-p1-p2-p3-p4-source-kept-one-undo', { p0: isOffset ? t('cad3d.index.offset') : t('cad3d.session.thicken'), p1: currentObject.id, p2: isOffset ? 'offset-surface' : 'shell-surface', p3: String(created.id), p4: detail }),
        'info',
      )
      return { ok: true, id: created.id, payload: payload.payload }
    }

    extraPromptSession = createGeoExtraPromptSession({
      getGeoState: () => geoSession.getState(),
      getSdfState: () => sdfSession.getState(),
      getCPlane: () => activeCPlane,
      resolveCurveTarget: () => {
        const target = curveEditTargets(1, 'offset')
        if (target.error !== undefined) return { ok: false, message: target.error }
        return { ok: true, object: target.objects[0] }
      },
      createGeoObject: (spec) => geoSession.create(spec),
      resolveSurfaceTarget: () => {
        const target = requiredSurfaceObjects('scalar')
        if (target.error !== undefined) return { error: target.error }
        const object = target.objects[0]
        if (object === undefined) return { error: '曲面目标已失效，请重新选择曲面。' }
        return { object }
      },
      applySurfaceScalar: (scalarKind, objectId, value) =>
        applySurfaceScalarEdit(scalarKind, objectId, value),
      resolveTrimCurveTarget: () => {
        const current = geoSession.getState()
        const reason = surfaceHistoryReason(current, session.getState(), 'trim-curve')
        if (reason !== null) return { ok: false, message: reason }
        const sel = surfaceHistorySelection(current)
        const target = sel.surfaces[0]
        if (target === undefined) {
          return { ok: false, message: '修剪目标已失效，请重新选择曲面与边界。' }
        }
        const polygons = resolveTrimCutterPolygons(current)
        if (polygons.ok !== true) return polygons
        return {
          ok: true,
          surfaceId: target.id,
          surfaceLabel: `${target.id}（${String(target.kind)}）`,
          cutterIds: polygons.cutterIds,
          cutterLabels: sel.cutters.map((obj) => `${obj.id}（${String(obj.kind)}）`),
          cutterPolygons: polygons.polygons,
        }
      },
      applySurfaceTrimCurve: async ({ keep }) => {
        const current = geoSession.getState()
        const reason = surfaceHistoryReason(current, session.getState(), 'trim-curve')
        if (reason !== null) return { ok: false, message: reason }
        const selection = surfaceHistorySelection(current)
        const target = selection.surfaces[0]
        if (target === undefined) {
          return { ok: false, message: '修剪目标已失效，请重新选择曲面与边界。' }
        }
        const cutterPolygons = resolveTrimCutterPolygons(current)
        if (cutterPolygons.ok !== true) return cutterPolygons
        const chain = await surfaceSession.chainSteps(target.id)
        if (chain.ok !== true) return chain
        const steps = [
          ...chain.steps,
          {
            type: 'trim',
            keep,
            cutters: cutterPolygons.polygons.map((points) => ({ points })),
          },
        ]
        const preview = await previewSurfaceChain(steps, SURFACE_EDIT_LABELS['trim-curve'])
        if (preview.ok !== true) return preview
        const payload = buildTrimCurvePayload(target.id, cutterPolygons.cutterIds, keep)
        if (payload.ok !== true) return payload
        const created = await geoSession.create(payload.payload)
        if (created.ok !== true) return created
        if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
        const result = preview.result ?? {}
        const detail = Number.isFinite(result.area) ? `，面积 ${formatArea(result.area)}` : ''
        notify(
          t('cad3d.index.trimmed-by-curve-p0-trimmed-surface-p1-p2', { p0: target.id, p1: String(created.id), p2: detail }) +
            t('cad3d.index.source-kept-one-undo-revert-with-untrim'),
          'info',
        )
        return { ok: true, id: created.id, payload: payload.payload }
      },
      resolveEdgeSurfaceTarget: () => {
        const current = geoSession.getState()
        const reason = surfaceEdgeReason(current, session.getState())
        if (reason !== null) return { ok: false, message: reason }
        const specResult = resolveEdgeSurfaceSpec(current)
        if (specResult.ok !== true) return specResult
        return {
          ok: true,
          curveIds: specResult.curves.map((curve) => curve.id),
          labels: specResult.curves.map((curve) => `${curve.id}（${String(curve.kind)}）`),
          spec: specResult.spec,
        }
      },
      applyEdgeSurface: async () => {
        const current = geoSession.getState()
        const currentReason = surfaceEdgeReason(current, session.getState())
        if (currentReason !== null) return { ok: false, message: currentReason }
        const currentSpec = resolveEdgeSurfaceSpec(current)
        if (currentSpec.ok !== true) return currentSpec
        const payload = buildEdgeSurfacePayload(
          currentSpec.curves.map((curve) => curve.id),
        )
        if (payload.ok !== true) return payload
        const preview = await previewSurfaceChain(
          [{ type: 'surface', spec: currentSpec.spec }, { type: 'flip' }],
          SURFACE_EDIT_LABELS['edge-srf'],
        )
        if (preview.ok !== true) return preview
        const created = await geoSession.create(payload.payload)
        if (created.ok !== true) return created
        if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
        const result = preview.result ?? {}
        const detail = Number.isFinite(result.area) ? `，面积 ${formatArea(result.area)}` : ''
        notify(
          t('cad3d.index.built-a-surface-from-p0-boundaries-patch', { p0: currentSpec.curves.length, p1: String(created.id) }) +
            t('cad3d.index.p0-source-curves-kept-one-undo', { p0: detail }),
          'info',
        )
        return { ok: true, id: created.id, payload: payload.payload }
      },
      setSurfacePreview: (preview) => geoOverlay?.setSurfacePreview?.(preview) ?? null,
      previewSurfacePrompt: async (promptKind, meta, promptValues) => {
        if (promptKind === 'surface-offset' || promptKind === 'surface-shell') {
          const id = meta?.objectId
          if (typeof id !== 'string' || id === '') return { ok: false, message: '缺少目标曲面。' }
          const chain = await surfaceSession.chainSteps(id)
          if (chain.ok !== true) return chain
          const step =
            promptKind === 'surface-offset'
              ? { type: 'offset', distance: promptValues.distance }
              : { type: 'shell', thickness: promptValues.thickness }
          return previewSurfaceChainMesh([...chain.steps, step], promptKind)
        }
        if (promptKind === 'surface-trim-curve') {
          const id = meta?.surfaceId
          const polygons = Array.isArray(meta?.cutterPolygons) ? meta.cutterPolygons : []
          if (typeof id !== 'string' || id === '' || polygons.length === 0) {
            return { ok: false, message: '缺少修剪曲面或闭合边界。' }
          }
          const chain = await surfaceSession.chainSteps(id)
          if (chain.ok !== true) return chain
          const keep = promptValues?.keep === 'outside' ? 'outside' : 'inside'
          return previewSurfaceChainMesh(
            [...chain.steps, { type: 'trim', keep, cutters: polygons.map((points) => ({ points })) }],
            promptKind,
          )
        }
        if (promptKind === 'surface-edge') {
          if (!meta?.spec) return { ok: false, message: '缺少边缘曲面 spec。' }
          return surfaceSession.preview(meta.spec)
        }
        if (promptKind === 'surface-sweep2') {
          const resolved = resolveSweep2Spec(geoSession.getState(), {
            reverseRail2: promptValues?.reverseRail2 === true,
          })
          if (resolved.ok !== true) return resolved
          return surfaceSession.preview(resolved.spec)
        }
        if (promptKind === 'surface-extend') {
          const obj = meta?.object
          if (!obj) return { ok: false, message: '缺少延伸曲面目标。' }
          if (obj.kind === 'extrude-surface') {
            const patched = extendExtrudeSurfacePatch(obj, promptValues?.distance)
            if (patched.ok !== true) return patched
            const currentState = geoSession.getState()
            const profile = findObject(currentState.document, obj.profile)
            if (profile === undefined) return { ok: true, mesh: null }
            const sampled = sampleCurveObject(currentState.document, profile)
            if (!Array.isArray(sampled?.points) || sampled.points.length < 3) {
              return { ok: true, mesh: null }
            }
            return surfaceSession.preview({
              kind: 'extrude',
              profile: sampled.points,
              vector: patched.patch.vector,
            })
          }
          return { ok: true, mesh: null }
        }
        return { ok: false, message: '不支持预览该命令。' }
      },
      resolveSweep2Target: () => {
        const current = geoSession.getState()
        const resolved = resolveSweep2Spec(current)
        if (resolved.ok !== true) return resolved
        return {
          ok: true,
          railLabels: resolved.rails.map((curve) => String(curve.id)),
          sectionLabels: resolved.sections.map((curve) => String(curve.id)),
        }
      },
      applySurfaceSweep2: async ({ reverseRail2 }) => {
        const current = geoSession.getState()
        const resolved = resolveSweep2Spec(current, { reverseRail2: reverseRail2 === true })
        if (resolved.ok !== true) return resolved
        const steps = [{ type: 'surface', spec: resolved.spec }, { type: 'flip' }, { type: 'flip' }]
        let builtBrepId = null
        try {
          const built = await brepSession.buildChain(steps)
          if (built.ok !== true) return built
          builtBrepId = built.brepId
          const snapshot = await brepSession.snapshot({ brepId: built.brepId })
          if (snapshot.ok !== true) return snapshot
          const payload = buildPolySurfacePayload([], snapshot)
          if (payload.ok !== true) return payload
          const created = await geoSession.create(payload.payload)
          if (created.ok !== true) return created
          if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
          notify(
            t('cad3d.index.swept-two-rails-into-polysurface-p0-area-p1', { p0: String(created.id), p1: formatArea(snapshot.area) }),
            'info',
          )
          return { ok: true, id: created.id }
        } finally {
          if (builtBrepId !== null) await brepSession.dispose(builtBrepId)
        }
      },
      resolveExtendSurfaceTarget: () => {
        const current = geoSession.getState()
        const ids = selectedObjectIds(current)
        if (ids.length !== 1) {
          return { ok: false, message: `延伸曲面需要恰好 1 个曲面（当前选中 ${ids.length} 个）。` }
        }
        const obj = findObject(current.document, ids[0])
        if (obj === undefined) return { ok: false, message: '选中的对象已不存在，请重新选择。' }
        if (obj.kind !== 'extrude-surface' && obj.kind !== 'nurbs-surface') {
          return {
            ok: false,
            message: `延伸曲面支持拉伸面（extrude-surface）与 NURBS 曲面（nurbs-surface）；当前 ${obj.id} 是 ${String(obj.kind)}。`,
          }
        }
        return {
          ok: true,
          object: obj,
          objectKind: obj.kind,
          surfaceLabel: `${obj.id}（${String(obj.kind)}）`,
        }
      },
      applySurfaceExtend: async ({ side, distance }) => {
        const current = geoSession.getState()
        const ids = selectedObjectIds(current)
        const obj = ids.length === 1 ? findObject(current.document, ids[0]) : undefined
        if (obj === undefined) {
          return { ok: false, message: '延伸目标已失效，请重新选择曲面。' }
        }
        const built =
          obj.kind === 'extrude-surface'
            ? extendExtrudeSurfacePatch(obj, distance)
            : extendNurbsSurfacePatch(obj, side, distance)
        if (built.ok !== true) return built
        const updated = await geoSession.update(obj.id, built.patch)
        if (updated.ok !== true) return updated
        notify(
          obj.kind === 'extrude-surface'
            ? t('cad3d.index.extended-extrude-surface-p0-p1-m-total-p2-m-one', { p0: obj.id, p1: formatNumber(distance, 4), p2: formatNumber(built.nextLength, 4) })
            : t('cad3d.index.extended-nurbs-surface-p0-boundary-p1-p2-m-one', { p0: obj.id, p1: String(side).toUpperCase(), p2: formatNumber(distance, 4) }),
          'info',
        )
        return { ok: true, id: obj.id }
      },
      sdfSession,
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refreshRibbon: () => api.refreshRibbon?.(),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
    })

    const surfaceActions = {
      sew: async () => {
        const target = requiredSurfaceObjects('sew')
        if (target.error !== undefined) return { ok: false, message: target.error }
        const ensured = await ensureSurfaceIds(target.objects)
        if (ensured.ok !== true) return ensured
        const payload = buildSewPayload(ensured.surfaceIds)
        if (payload.ok !== true) return payload
        return runSurfaceOperation(SURFACE_EDIT_LABELS.sew, () =>
          brepSession.sew(payload.payload.surfaceIds, payload.payload.tolerance),
        )
      },
      trim: async () => {
        const target = requiredSurfaceObjects('trim')
        if (target.error !== undefined) return { ok: false, message: target.error }
        const object = target.objects[0]
        if (object === undefined) {
          return { ok: false, message: '修剪目标已失效，请重新选择曲面。' }
        }
        // 先确保一次：surfaceId 是对话框「取消不了的内核前置条件」，缺了就不开窗。
        const ensured = await ensureSurfaceIds([object])
        if (ensured.ok !== true) return ensured
        const open = openSurfaceTrimDialog(api, {
          surfaceLabel: `${object.id}（${String(object.kind)}）`,
          cplaneLabel: cplaneLabel(activeCPlane, activeCPlaneName),
          perform: async ({ offset, keepSide }) => {
            // 提交时重读选择与工作平面：对话框是非模态的，用户可能刚改选/切平面。
            const current = requiredSurfaceObjects('trim')
            if (current.error !== undefined) return { ok: false, message: current.error }
            const currentObject = current.objects[0]
            if (currentObject === undefined || currentObject.id !== object.id) {
              return { ok: false, message: '修剪目标已变化；请关闭对话框后重新选择曲面。' }
            }
            const plane = trimPlaneOf(activeCPlane, offset, keepSide)
            if (plane.ok !== true) return plane
            const refreshed = await ensureSurfaceIds([currentObject])
            if (refreshed.ok !== true) return refreshed
            const surfaceId = refreshed.surfaceIds[0]
            if (surfaceId === undefined) {
              return { ok: false, message: '曲面尚未在内核就绪，请稍后重试。' }
            }
            return runSurfaceOperation(SURFACE_EDIT_LABELS.trim, () =>
              brepSession.trim(surfaceId, plane.plane),
            )
          },
        })
        return open
      },
      join: async () => {
        const before = surfaceHistorySelection(geoSession.getState())
        return openSurfaceJoinDialog(api, {
          sources: before.surfaces.map((object) => ({
            id: object.id,
            label: String(object.kind),
          })),
          perform: async () => {
            // 对话框非模态：提交时按当前选择重新复核，不沿用打开窗口时的快照。
            const current = geoSession.getState()
            const reason = surfaceHistoryReason(current, session.getState(), 'join')
            if (reason !== null) return { ok: false, message: reason }
            const selection = surfaceHistorySelection(current)
            const sources = selection.surfaces
            const payload = buildJoinPayload(sources.map((object) => object.id))
            if (payload.ok !== true) return payload

            const steps = []
            for (const object of sources) {
              const chain = await surfaceSession.chainSteps(object.id)
              if (chain.ok !== true) return chain
              steps.push(...chain.steps)
            }
            steps.push({ type: 'sew', sourceCount: sources.length })
            const preview = await previewSurfaceChain(steps, SURFACE_EDIT_LABELS.join)
            if (preview.ok !== true) return preview

            const created = await geoSession.create(payload.payload)
            if (created.ok !== true) return created
            if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
            const result = preview.result ?? {}
            const detail =
              Number.isFinite(result.area) && Number.isFinite(result.faceCount)
                ? `面积 ${formatArea(result.area)}、${result.faceCount} 面`
                : '结果已写入文档'
            notify(
              t('cad3d.index.joined-p0-surfaces-p1-sources-kept-joined', { p0: sources.length, p1: detail, p2: String(created.id) }),
              'info',
            )
            return { ok: true, id: created.id, payload: payload.payload }
          },
        })
      },
      polysurface: async () => {
        const current = geoSession.getState()
        const reason = surfacePolySurfaceReason(current, session.getState())
        if (reason !== null) return { ok: false, message: reason }
        const selection = surfaceHistorySelection(current)
        const sources = selection.surfaces
        if (sources.length === 0) {
          return { ok: false, message: '先选中至少 1 个曲面，再生成多重曲面。' }
        }
        const steps = []
        for (const object of sources) {
          const chain = await surfaceSession.chainSteps(object.id)
          if (chain.ok !== true) return chain
          steps.push(...chain.steps)
        }
        let chainedBrepId = null
        try {
          let snapshotBody
          if (sources.length === 1) {
            // 单张曲面：ensure 后直接捕获 surface-N 或历史面的 brep-N。
            const ensured = await surfaceSession.ensure(sources[0].id, current.document)
            if (ensured.ok !== true) return ensured
            snapshotBody =
              typeof ensured.brepId === 'string'
                ? { brepId: ensured.brepId }
                : { surfaceId: ensured.surfaceId }
          } else {
            // 多张曲面：按 Join 同一条重建链先缝成 brep-N，再整体捕获。
            steps.push({ type: 'sew', sourceCount: sources.length })
            const chained = await brepSession.buildChain(steps)
            if (chained.ok !== true) return chained
            chainedBrepId = chained.brepId
            snapshotBody = { brepId: chained.brepId }
          }
          const snapshot = await brepSession.snapshot(snapshotBody)
          if (snapshot.ok !== true) return snapshot
          const payload = buildPolySurfacePayload(
            sources.map((object) => object.id),
            snapshot,
          )
          if (payload.ok !== true) return payload
          const created = await geoSession.create(payload.payload)
          if (created.ok !== true) return created
          if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
          notify(
            t('cad3d.index.generated-polysurface-p0-p1-faces', { p0: String(created.id), p1: snapshot.faceCount ?? 0 }) +
              t('cad3d.index.p0-edges-area-p1', { p0: snapshot.edgeCount ?? 0, p1: formatArea(snapshot.area) }) +
              t('cad3d.index.the-b-rep-snapshot-topology-and-display-mesh'),
            'info',
          )
          return { ok: true, id: created.id }
        } finally {
          // 临时缝合结果只用于捕获；快照成功与否都不留在 B-rep 结果列表里。
          if (chainedBrepId !== null) await brepSession.dispose(chainedBrepId)
        }
      },
      trimCurve: () => extraPromptSession.start('surface-trim-curve'),
      untrim: async () => {
        const current = geoSession.getState()
        const reason = surfaceHistoryReason(current, session.getState(), 'untrim')
        if (reason !== null) return { ok: false, message: reason }
        const selectedIds = Array.isArray(current.selectedIds) ? current.selectedIds : []
        const trimmed = (current.document?.objects ?? []).find(
          (object) => object?.kind === 'trimmed-surface' && selectedIds.includes(object.id),
        )
        if (trimmed === undefined) {
          return { ok: false, message: '选中的对象已不是 trimmed-surface，请重新选择。' }
        }
        const source = typeof trimmed.source === 'string' ? trimmed.source : null
        const removed = await geoSession.remove(trimmed.id)
        if (removed.ok !== true) return removed
        // 来源曲面从未被修改；删除修剪历史后把它选回来，用户能看到"恢复"的结果。
        if (source !== null) geoSession.select(source)
        notify(
          t('cad3d.index.restored-trim-deleted-p0-source-p1-kept-one-undo', { p0: trimmed.id, p1: source ?? t('cad3d.index.unknown') }),
          'info',
        )
        return { ok: true, id: trimmed.id, source }
      },



      offsetSrf: () => extraPromptSession.start('surface-offset'),

      shell: () => extraPromptSession.start('surface-shell'),

      /** EdgeSrf：2–4 条开放边 → patch-surface（2 直纹 / 3–4 填充）。 */
      edgeSrf: () => extraPromptSession.start('surface-edge'),

      /** Sweep2：2 条开放轨道 + 1–2 条截面 → 实时预览 + polysurface。 */
      sweep2: () => extraPromptSession.start('surface-sweep2'),

      /** ExtendSrf：拉伸面向量延伸 / NURBS 控制网边界外推（1 次 update / undo）。 */
      extendSrf: () => extraPromptSession.start('surface-extend'),

      /**
       * NetworkSrf（P274）：2–4 条开放曲线 → 原生 B 样条面 → polysurface。
       *
       * 完全走原生 sidecar（wasm 没有 networkSurface）；能力未声明时
       * `surfaceNetworkReason` 已经禁用命令，这里再复核一次，避免命令行绕过。
       * 服务端 422 原文直接返回，不建对象（零写入）；成功才 `geoSession.create`
       * 一条 undo。
       */
      networkSrf: async () => {
        const state = geoSession.getState()
        const nativeState = { nativeStatus: controlNetSession.getState().status }
        const reason = surfaceNetworkReason(state, session.getState(), nativeState)
        if (reason !== null) return { ok: false, message: reason }
        const current = geoSession.getState()
        const resolved = resolveNetworkSurfaceSpec(current)
        if (resolved.ok !== true) return resolved
        const result = await controlNetSession.networkSurface(resolved.spec)
        if (result.ok !== true) return result
        const snapshot = result.snapshot
        const payload = buildNetworkSurfacePayload(snapshot)
        if (payload.ok !== true) return payload
        const created = await geoSession.create(payload.payload)
        if (created.ok !== true) return created
        if (typeof created.id === 'string' && created.id !== '') geoSession.select(created.id)
        const areaText = Number.isFinite(snapshot.area) ? t('cad3d.controlpoints.area-p0', { p0: formatArea(snapshot.area) }) : '面积未知'
        const modeText =
          typeof snapshot.mode === 'string'
            ? `${String(snapshot.uCurveCount)}U × ${String(snapshot.vCurveCount)}V（${snapshot.mode}）`
            : `${resolved.curves.length} 条曲线`
        notify(
          t('cad3d.index.built-a-surface-from-p0-polysurface-p1-p2', { p0: modeText, p1: String(created.id), p2: areaText }) +
            t('cad3d.index.valid-p0-one-undo', { p0: snapshot.valid === true ? 'true' : 'false' }),
          'info',
        )
        return { ok: true, id: created.id }
      },

      /**
       * MatchSrf（P306）：源面边界匹配到目标面边界（G0/G1/G2）。
       *
       * 全部走原生 sidecar（wasm 没有 surfaceMatch）；能力未声明时
       * `surfaceMatchReason` 已经禁用命令，这里再复核一次防命令行绕过。
       * 服务端只算新极点/偏差，不写文档；成功才一条 update（keepTarget=false
       * 时用一条脚本事务同时删目标），失败零写入、原文 toast。
       */
      matchSrf: async () => {
        const state = geoSession.getState()
        const reason = surfaceMatchReason(
          state,
          session.getState(),
          { nativeStatus: controlNetSession.getState().status },
        )
        if (reason !== null) return { ok: false, message: reason }
        const current = geoSession.getState()
        const selection = surfaceMatchSelection(current)
        if (selection.missing.length > 0) {
          return { ok: false, message: '选中的对象已不存在，请重新选择。' }
        }
        if (selection.others.length > 0) {
          const other = selection.others[0]
          return {
            ok: false,
            message:
              `曲面匹配只接受 NURBS 控制网面（nurbs-surface）；选中的 ${String(other.id)} 是 ` +
              `${String(other.kind)}。`,
          }
        }
        if (selection.surfaces.length !== 2) {
          return {
            ok: false,
            message:
              `曲面匹配需要恰好 2 个 NURBS 控制网面（当前 ${selection.surfaces.length} 个）：` +
              '先选被匹配/修改的源面，再选目标面。',
          }
        }
        const [source, target] = selection.surfaces
        const suggested = suggestMatchSides(source, target)
        return openSurfaceMatchDialog(api, {
          sourceLabel: `${source.id}（${String(source.kind)}）`,
          targetLabel: `${target.id}（${String(target.kind)}）`,
          ...(suggested === null
            ? {}
            : { defaultValue: { continuity: 'G1', sourceSide: suggested.sourceSide, targetSide: suggested.targetSide } }),
          perform: async (values) => {
            const latest = geoSession.getState()
            const latestReason = surfaceMatchReason(
              latest,
              session.getState(),
              { nativeStatus: controlNetSession.getState().status },
            )
            if (latestReason !== null) return { ok: false, message: latestReason }
            const resolved = resolveSurfaceMatchSpec(latest, values)
            if (resolved.ok !== true) return resolved
            const result = await controlNetSession.matchSurface(resolved.spec)
            if (result.ok !== true) return result
            const snapshot = result.snapshot
            const patch = buildMatchSurfacePatch(resolved.source, snapshot)
            if (patch.ok !== true) return patch
            const report = matchSurfaceReport(snapshot)
            if (snapshot.changed === false) {
              notify(t('cad3d.index.p0-boundaries-on-both-sides-already-matched-the', { p0: report }), 'info')
              return { ok: true, id: resolved.source.id, changed: false }
            }
            const keepTarget = values.keepTarget !== false
            const written = keepTarget
              ? await geoSession.update(resolved.source.id, patch.patch)
              : await geoSession.script([
                  { op: 'update', patches: [{ id: resolved.source.id, patch: patch.patch }] },
                  { op: 'delete', ids: [resolved.target.id] },
                ])
            if (written.ok !== true) return written
            if (keepTarget) geoSession.select(resolved.source.id)
            notify(
              t('cad3d.index.matched-p0-p1-p2', { p0: resolved.source.id, p1: resolved.target.id, p2: report }) +
                (keepTarget ? t('cad3d.index.target-surface-kept') : t('cad3d.index.target-surface-deleted-in-the-same-undo')) +
                t('cad3d.index.one-undo'),
              'info',
            )
            return { ok: true, id: resolved.source.id, changed: true, deviation: snapshot.deviation }
          },
        })
      },

      /** Flip：options.flipped 取反，一条 update/undo。 */
      flip: async () => {
        const target = requiredSurfaceObjects('trim')
        if (target.error !== undefined) return { ok: false, message: target.error }
        const object = target.objects[0]
        if (object === undefined) return { ok: false, message: '翻转目标已失效，请重新选择曲面。' }
        const built = buildFlipPatch(object)
        if (built.ok !== true) return built
        const updated = await geoSession.update(object.id, built.patch)
        if (updated.ok !== true) return updated
        notify(
          t('cad3d.index.p0-the-surface-direction-of-p1-area-coordinates', { p0: built.nextFlipped ? t('cad3d.index.flipped-2') : t('cad3d.dialog.restore'), p1: object.id }),
          'info',
        )
        return { ok: true, id: object.id, flipped: built.nextFlipped }
      },

      /** Rebuild：重放选中曲面的内核 B-Rep/网格，不改文档。 */
      rebuild: async () => {
        const state = geoSession.getState()
        const { objects, missing } = selectedSurfaceObjects(state)
        if (missing.length > 0) return { ok: false, message: '选中的对象已不存在，请重新选择。' }
        if (objects.length === 0) return { ok: false, message: '先选中至少 1 个曲面。' }
        const result = await surfaceSession.rebuild(objects.map((object) => object.id), state.document)
        if (result.ok !== true) return result
        const rebuilt = result.rebuilt ?? 0
        const failed = result.failed ?? 0
        notify(
          failed > 0
            ? t('cad3d.index.rebuilt-p0-surfaces-p1-succeeded-p2-failed-see', { p0: objects.length, p1: rebuilt, p2: failed })
            : t('cad3d.index.rebuilt-kernel-results-for-p0-surfaces-the', { p0: rebuilt }),
          failed > 0 ? 'warn' : 'info',
        )
        return result
      },

      /** Seam：报告接缝边数量（检测，不调整）。 */
      seam: async () => {
        const target = requiredSurfaceObjects('trim')
        if (target.error !== undefined) return { ok: false, message: target.error }
        const object = target.objects[0]
        if (object === undefined) return { ok: false, message: '接缝检查目标已失效，请重新选择曲面。' }
        const ensured = await surfaceSession.ensure(object.id, geoSession.getState().document)
        if (ensured.ok !== true) return ensured
        const info = surfaceSession.getInfo(object.id)
        const seamCount = info?.seamCount
        if (!Number.isFinite(seamCount)) {
          return {
            ok: false,
            message: `曲面 ${object.id} 的内核结果尚未返回接缝数；请等网格加载完成后重试。`,
          }
        }
        notify(
          t('cad3d.index.surface-p0-p1-seam-edges-detected-as-edges', { p0: object.id, p1: seamCount }),
          'info',
        )
        return { ok: true, id: object.id, seamCount }
      },

      /**
       * ExtractSrf（P261）：把选中的多重曲面**面**逐一提取成新的 polysurface
       * 文档对象。每张面 = 一个对象（Rhino 的 ExtractSrf 语义）；来源多重曲面
       * 保留，新对象 sources 记录它（删除保护仍生效）；整批一条 undo。
       */
      extractFace: async () => {
        const target = polyFaceSelectionTargets()
        if (target.ok !== true) return target
        const built = await extractFacePayloads(target, true)
        if (built.ok !== true) return built
        const created = await geoSession.createBatch(built.payloads)
        if (created.ok !== true) return created
        subSelection.clearSelection()
        notify(
          t('cad3d.index.extracted-p0-faces-p1-polysurface-objects', { p0: built.payloads.length, p1: built.payloads.length }) +
            t('cad3d.index.sources-kept-one-undo'),
          'info',
        )
        return { ok: true, ids: created.ids ?? [], count: built.payloads.length }
      },

      /**
       * Explode（P261）：选中的多重曲面按面炸开成多个对象，并在**同一事务**里
       * 删除原对象。逐面结果不带 sources（否则引用保护会拦住同事务删除）；
       * 一条 undo 可整体恢复。
       */
      explode: async () => {
        const state = geoSession.getState()
        const ids = Array.isArray(state.selectedIds) ? state.selectedIds : []
        const objects = []
        for (const id of ids) {
          const object = findObject(state.document, id)
          if (object === undefined || object.kind !== 'polysurface') continue
          objects.push(object)
        }
        if (objects.length === 0) {
          return { ok: false, message: '先选中至少 1 个多重曲面再炸开。' }
        }
        const payloads = []
        for (const object of objects) {
          const faceCount = Array.isArray(object.topology?.faces)
            ? object.topology.faces.length
            : 0
          if (faceCount === 0) {
            return { ok: false, message: `多重曲面 ${object.id} 没有面拓扑，无法炸开。` }
          }
          const target = {
            faces: [],
            byObject: [{ objectId: object.id, faceIndices: [], edgeIndices: [] }],
            objects: new Map([[object.id, object]]),
          }
          for (let faceIndex = 0; faceIndex < faceCount; faceIndex += 1) {
            target.byObject[0].faceIndices.push(faceIndex)
          }
          const built = await extractFacePayloads(target, false)
          if (built.ok !== true) return built
          payloads.push(...built.payloads)
        }
        const result = await geoSession.script([
          { op: 'create', objects: payloads },
          { op: 'delete', ids: objects.map((object) => object.id) },
        ])
        if (result.ok !== true) return result
        subSelection.clearSelection()
        notify(
          t('cad3d.index.exploded-p0-polysurfaces-p1-face-objects', { p0: objects.length, p1: payloads.length }),
          'info',
        )
        return { ok: true, count: payloads.length, sources: objects.map((object) => object.id) }
      },

      /**
       * Split（P266）：按选中的**面**或**边**把 1 个多重曲面拆成多个对象。
       *
       * 语义（Rhino Split 的多重曲面版）：
       *  - 按面：选中面一组 + 其余面一组（选全部面 = 没有分割意义，拒绝）；
       *  - 按边：把选中的边当"剪开"，按面邻接图取连通分量（分不开就拒绝）。
       *
       * 两种输入一次只接受一种（面/边混选无法定义优先级，猜一个会做出用户
       * 没要求的切割）。结果与 P261 Explode 一样在**同一事务**里删除原对象，
       * 因此结果不带 `sources`（引用保护会 409），改用 `editHistory` 溯源。
       * 整批 = 一条 undo；内核失败时零写入。
       */
      splitPolySurface: async () => {
        const state = geoSession.getState()
        const target = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
        if (target.faces.length === 0 && target.edges.length === 0) {
          return { ok: false, message: '先选中多重曲面的面或边再分割。' }
        }
        if (target.faces.length > 0 && target.edges.length > 0) {
          return {
            ok: false,
            message:
              `分割一次只接受一种输入：当前同时选了 ${target.faces.length} 张面和 ` +
              `${target.edges.length} 条边，请只留一种再执行。`,
          }
        }
        if (target.byObject.length !== 1) {
          return {
            ok: false,
            message: `分割一次只处理 1 个多重曲面（当前 ${target.byObject.length} 个）；请一次选一个对象的面/边。`,
          }
        }
        const group = target.byObject[0]
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return {
            ok: false,
            message: `选中的子对象 ${String(group.objectId)} 不是多重曲面（对象可能已被删除）。`,
          }
        }
        const split =
          target.faces.length > 0
            ? splitFaceGroupsByFace(object, group.faceIndices)
            : splitFaceGroupsByEdges(object, group.edgeIndices)
        if (split.ok !== true) return { ok: false, message: split.message }
        if (split.rejected.length > 0) {
          notify(
            t('cad3d.index.ignored-p0-out-of-range-p1-numbers', { p0: split.rejected.length, p1: target.faces.length > 0 ? t('cad3d.commandoptions.face') : t('cad3d.panel.edge') }) +
              t('cad3d.index.p0-confirm-you-selected-the-current-object', { p0: split.rejected.join(', ') }),
            'warn',
          )
        }
        const captured = await brepSession.splitFaces(
          object.brep,
          split.groups.map((entry) => entry.faceIndices),
        )
        if (captured.ok !== true) return captured
        if (captured.parts.length !== split.groups.length) {
          return {
            ok: false,
            message:
              `内核只返回 ${captured.parts.length} 块（请求 ${split.groups.length} 块），` +
              '结果不完整，未写文档。',
          }
        }
        const payloads = []
        for (const part of captured.parts) {
          const built = buildSplitPolySurfacePayload(
            { sourceId: object.id, op: 'split' },
            part.faceIds,
            part,
          )
          if (built.ok !== true) return built
          payloads.push(built.payload)
        }
        // 同一条事务：建结果 + 删原对象（sources 为空，删除保护不拦）。
        const result = await geoSession.script([
          { op: 'create', objects: payloads },
          { op: 'delete', ids: [object.id] },
        ])
        if (result.ok !== true) return result
        subSelection.clearSelection()
        notify(
          t('cad3d.index.split-p0-into-p1-polysurfaces', { p0: object.id, p1: payloads.length }) +
            `${target.faces.length > 0 ? t('cad3d.index.by-face-p0', { p0: group.faceIndices.length }) : t('cad3d.index.by-edge-p0', { p0: group.edgeIndices.length })}）；` +
            t('cad3d.index.the-original-object-was-deleted-results-record'),
          'info',
        )
        return { ok: true, ids: result.ids ?? [], count: payloads.length, sourceId: object.id }
      },

      /**
       * 重建多重曲面（P266）：restore → capture → 写回同一个对象。
       *
       * 只处理**恰好 1 个**多重曲面：每个对象一条 undo，多对象会变成 N 条 undo，
       * 违反"一条命令 = 一条 undo"。面数变了（B-Rep 被别处改过/字节升级）时照常
       * 重建但明确提示——逐面颜色按新面数裁剪由 store 负责。
       */
      rebuildPolySurface: async () => {
        const state = geoSession.getState()
        const ids = Array.isArray(state.selectedIds) ? state.selectedIds : []
        const objects = []
        for (const id of ids) {
          const object = findObject(state.document, id)
          if (object !== undefined && object.kind === 'polysurface') objects.push(object)
        }
        if (objects.length === 0) {
          return { ok: false, message: '先选中 1 个多重曲面再重建。' }
        }
        if (objects.length > 1) {
          return {
            ok: false,
            message: `重建一次只处理 1 个多重曲面（当前选中 ${objects.length} 个）；一次一条 undo。`,
          }
        }
        const object = objects[0]
        const captured = await brepSession.recaptureSnapshot(object.brep)
        if (captured.ok !== true) return captured
        const checked = checkPolySurfaceRebuild(object, captured.snapshot)
        if (checked.ok !== true) return checked
        const rebuilt = await geoSession.recapturePolySurface(object.id, captured.snapshot)
        if (rebuilt.ok !== true) return rebuilt
        const faceText = checked.faceCountChanged
          ? `面数 ${checked.previousFaceCount} → ${checked.nextFaceCount}（逐面颜色按新面数裁剪）`
          : t('cad3d.panel.p0-faces', { p0: checked.nextFaceCount })
        notify(
          t('cad3d.index.rebuilt-polysurface-p0-p1-area-p2', { p0: object.id, p1: faceText, p2: formatArea(checked.nextArea) }) +
            (Math.abs(checked.nextArea - checked.previousArea) > 1e-9
              ? t('cad3d.index.was-p0', { p0: formatArea(checked.previousArea) })
              : '') +
            t('cad3d.index.one-undo'),
          'info',
        )
        return {
          ok: true,
          id: object.id,
          faceCount: checked.nextFaceCount,
          faceCountChanged: checked.faceCountChanged,
          area: checked.nextArea,
        }
      },

      /**
       * 边圆角 FilletEdge（P269）：选中多重曲面的边 → 半径 → 原生预览 → 写回。
       *
       * 语义：
       *  - 只接受**边**（`poly-edge`），一次一个多重曲面；面/对象/多对象混选
       *    都明确拒绝（一次圆一组边，结果边号会重排，混选没有稳定含义）；
       *  - 原生 sidecar 先算（预览）：`/api/native/brep/fillet-edges` 返回完整
       *    新快照；失败（半径过大/开放边/无 binary）只 toast 原文，**零写入**；
       *  - 成功才 `recapturePolySurface` 写回**同一个对象**（一条 undo），保留
       *    样式/来源/逐面颜色（store 按新面数裁剪），不产生新对象；
       *  - 只支持单一半径；变半径/混接（BlendEdge）没有实现，命令层不伪造。
       */
      filletPolySurfaceEdges: async () => {
        const state = geoSession.getState()
        const nativeState = { nativeStatus: brepSession.state().nativeStatus }
        const capabilityReason = surfacePolyFilletReason(
          state,
          session.getState(),
          nativeState,
        )
        if (capabilityReason !== null) return { ok: false, message: capabilityReason }

        const target = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
        if (target.faces.length > 0) {
          return {
            ok: false,
            message:
              `边圆角只接受边；当前还选了 ${target.faces.length} 张面，请只保留边再执行。`,
          }
        }
        if (target.byObject.length === 0 || target.edges.length === 0) {
          return { ok: false, message: '先选中多重曲面的边再倒圆角。' }
        }
        if (target.byObject.length !== 1) {
          return {
            ok: false,
            message:
              `边圆角一次只处理 1 个多重曲面（当前 ${target.byObject.length} 个）；` +
              '请一次选一个对象上的边。',
          }
        }
        const group = target.byObject[0]
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return {
            ok: false,
            message: `选中的子对象 ${String(group.objectId)} 不是多重曲面（对象可能已被删除）。`,
          }
        }
        const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
        if (edgeCount === 0) {
          return { ok: false, message: `多重曲面 ${object.id} 没有边拓扑，无法圆角。` }
        }
        const edgeIndices = [...new Set(group.edgeIndices)].sort((left, right) => left - right)
        const badEdge = edgeIndices.find((edgeIndex) => edgeIndex < 0 || edgeIndex >= edgeCount)
        if (badEdge !== undefined) {
          return {
            ok: false,
            message: `边号 ${badEdge} 越界（${object.id} 共 ${edgeCount} 条边，0 基）；请重新选择。`,
          }
        }
        if (edgeIndices.length === 0) {
          return { ok: false, message: '先选中至少 1 条边再倒圆角。' }
        }
        // 文档 topology.edges 由显示内核导出，可能把一条几何边按相邻面重复成
        // 两条（wasm 快照常见）；sidecar 的唯一边表用文档边号会错位。这里改把
        // 选中边的首/中/尾点打包成几何选择器，由 sidecar 在本地形状上匹配。
        const edgeSelectors = []
        for (const edgeIndex of edgeIndices) {
          const edge = object.topology?.edges?.[edgeIndex]
          const points = Array.isArray(edge?.points) ? edge.points : []
          if (points.length < 2) {
            return {
              ok: false,
              message:
                `边 ${edgeIndex} 缺少折线端点，无法在原生侧定位；请刷新/重建该多重曲面后再试。`,
            }
          }
          const sample = (index) => {
            const point = points[index]
            return [point[0], point[1], point[2]]
          }
          const selectorPoints = [sample(0)]
          if (points.length > 2) selectorPoints.push(sample(Math.floor(points.length / 2)))
          selectorPoints.push(sample(points.length - 1))
          edgeSelectors.push({ points: selectorPoints, tolerance: 0.02 })
        }

        const radiusCapability = () => {
          const current = geoSession.getState()
          const currentNative = { nativeStatus: brepSession.state().nativeStatus }
          const reason = surfacePolyFilletReason(current, session.getState(), currentNative)
          if (reason !== null) return { reason, current, currentNative }
          const currentTarget = collectPolySurfaceSelectionTarget(
            subSelection.snapshot().selections,
          )
          if (currentTarget.faces.length > 0 || currentTarget.byObject.length !== 1) {
            return { reason: '选择已变化；请关闭对话框后重新选择同一个多重曲面的边。' }
          }
          const currentGroup = currentTarget.byObject[0]
          if (currentGroup.objectId !== object.id) {
            return { reason: '目标对象已变化；请关闭对话框后重新选择。' }
          }
          const currentEdges = [...new Set(currentGroup.edgeIndices)].sort(
            (left, right) => left - right,
          )
          if (currentEdges.join(',') !== edgeIndices.join(',')) {
            return { reason: '所选边已变化；请关闭对话框后重新选择。' }
          }
          const currentObject = findObject(current.document, object.id)
          if (currentObject === undefined) {
            return { reason: `多重曲面 ${object.id} 已不存在。` }
          }
          if (currentObject.brep?.dataBase64 !== object.brep?.dataBase64) {
            return {
              reason: `多重曲面 ${object.id} 的几何已变化；请关闭对话框后重新选择边。`,
            }
          }
          return { reason: null, currentObject, object, edgeIndices, edgeSelectors }
        }

        return openSurfaceFilletEdgeDialog(api, {
          edgeCount: edgeIndices.length,
          objectLabel: `${object.id}（${String(object.kind)}，${edgeCount} 条边）`,
          perform: async (radius) => {
            const checked = radiusCapability()
            if (checked.reason !== null) return { ok: false, message: checked.reason }
            const currentObject = checked.currentObject
            const currentEdges = checked.edgeIndices
            // 原生预览：真正跑 BRepFilletAPI，但不写文档（失败零写入）。
            const computed = await brepSession.filletEdges(currentObject.brep, {
              edgeSelectors,
              radius,
            })
            if (computed.ok !== true) return computed
            const snapshot = computed.snapshot
            const rebuiltCheck = checkPolySurfaceRebuild(currentObject, snapshot)
            if (rebuiltCheck.ok !== true) return rebuiltCheck
            // 预览成功后写回同一个对象：一条 undo；store 失败会整体拒绝。
            const rebuilt = await geoSession.recapturePolySurface(currentObject.id, snapshot)
            if (rebuilt.ok !== true) return rebuilt
            subSelection.clearSelection()
            const volumeText = Number.isFinite(snapshot.volume)
              ? `，体积 ${formatVolume(snapshot.volume)}`
              : ''
            const changed =
              rebuiltCheck.faceCountChanged === true
                ? `${String(rebuiltCheck.previousFaceCount)} → ${String(rebuiltCheck.nextFaceCount)}`
                : String(rebuiltCheck.nextFaceCount)
            notify(
              t('cad3d.index.filleted-p1-edges-of-p0', { p0: currentObject.id, p1: currentEdges.length }) +
                t('cad3d.index.radius-p0-m-p1-faces', { p0: formatNumber(radius), p1: changed }) +
                t('cad3d.index.area-p0-p1-one-undo-the-original-is-kept-on', { p0: formatArea(rebuiltCheck.nextArea), p1: volumeText }),
              'info',
            )
            return {
              ok: true,
              id: currentObject.id,
              faceCount: rebuiltCheck.nextFaceCount,
              edgeCount: currentEdges.length,
              radius,
              ...(Number.isFinite(snapshot.volume) ? { volume: snapshot.volume } : {}),
            }
          },
        })
      },

      /**
       * 边混接 BlendEdge（P305）：选中多重曲面的边 → 连续性/半径规律 → 原生预览 → 写回。
       *
       * 与 FilletEdge 的区别是真实能力：G1/G2 走 `SetContinuity`，半径支持常量/
       * 两端不同/沿边变半径。同样只处理 1 个多重曲面；失败零写入，成功一条 undo。
       */
      blendPolySurfaceEdges: async () => {
        const state = geoSession.getState()
        const nativeState = { nativeStatus: brepSession.state().nativeStatus }
        const capabilityReason = surfacePolyBlendReason(state, session.getState(), nativeState)
        if (capabilityReason !== null) return { ok: false, message: capabilityReason }

        const target = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
        if (target.faces.length > 0) {
          return {
            ok: false,
            message: `边混接只接受边；当前还选了 ${target.faces.length} 张面，请只保留边再执行。`,
          }
        }
        if (target.byObject.length === 0 || target.edges.length === 0) {
          return { ok: false, message: '先选中多重曲面的边再混接。' }
        }
        if (target.byObject.length !== 1) {
          return {
            ok: false,
            message:
              `边混接一次只处理 1 个多重曲面（当前 ${target.byObject.length} 个）；` +
              '请一次选一个对象上的边。',
          }
        }
        const group = target.byObject[0]
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return {
            ok: false,
            message: `选中的子对象 ${String(group.objectId)} 不是多重曲面（对象可能已被删除）。`,
          }
        }
        const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
        if (edgeCount === 0) return { ok: false, message: `多重曲面 ${object.id} 没有边拓扑，无法混接。` }
        const edgeIndices = [...new Set(group.edgeIndices)].sort((left, right) => left - right)
        const badEdge = edgeIndices.find((edgeIndex) => edgeIndex < 0 || edgeIndex >= edgeCount)
        if (badEdge !== undefined) {
          return {
            ok: false,
            message: `边号 ${badEdge} 越界（${object.id} 共 ${edgeCount} 条边，0 基）；请重新选择。`,
          }
        }
        if (edgeIndices.length === 0) return { ok: false, message: '先选中至少 1 条边再混接。' }
        const selectorResult = buildPolyEdgeSelectors(object, edgeIndices)
        if (selectorResult.ok !== true) return selectorResult
        const edgeSelectors = selectorResult.selectors

        const recheck = () => {
          const current = geoSession.getState()
          const currentNative = { nativeStatus: brepSession.state().nativeStatus }
          const reason = surfacePolyBlendReason(current, session.getState(), currentNative)
          if (reason !== null) return { reason }
          const currentTarget = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
          if (currentTarget.faces.length > 0 || currentTarget.byObject.length !== 1) {
            return { reason: '选择已变化；请关闭对话框后重新选择同一个多重曲面的边。' }
          }
          const currentGroup = currentTarget.byObject[0]
          if (currentGroup.objectId !== object.id) return { reason: '目标对象已变化；请关闭对话框后重新选择。' }
          const currentEdges = [...new Set(currentGroup.edgeIndices)].sort((a, b) => a - b)
          if (currentEdges.join(',') !== edgeIndices.join(',')) {
            return { reason: '所选边已变化；请关闭对话框后重新选择。' }
          }
          const currentObject = findObject(current.document, object.id)
          if (currentObject === undefined) return { reason: `多重曲面 ${object.id} 已不存在。` }
          if (currentObject.brep?.dataBase64 !== object.brep?.dataBase64) {
            return { reason: `多重曲面 ${object.id} 的几何已变化；请关闭对话框后重新选择边。` }
          }
          return { reason: null, currentObject }
        }

        return openSurfaceBlendEdgeDialog(api, {
          edgeCount: edgeIndices.length,
          objectLabel: `${object.id}（${String(object.kind)}，${edgeCount} 条边）`,
          perform: async (params) => {
            const checked = recheck()
            if (checked.reason !== null) return { ok: false, message: checked.reason }
            const currentObject = checked.currentObject
            const computed = await brepSession.blendEdges(currentObject.brep, {
              edgeSelectors,
              continuity: params.continuity,
              ...(params.radius === undefined ? {} : { radius: params.radius }),
              ...(params.radiusLaw === undefined ? {} : { radiusLaw: params.radiusLaw }),
            })
            if (computed.ok !== true) return computed
            const snapshot = computed.snapshot
            const rebuiltCheck = checkPolySurfaceRebuild(currentObject, snapshot)
            if (rebuiltCheck.ok !== true) return rebuiltCheck
            const rebuilt = await geoSession.recapturePolySurface(currentObject.id, snapshot)
            if (rebuilt.ok !== true) return rebuilt
            subSelection.clearSelection()
            const modeText =
              params.radiusLaw?.type === 'two-radii'
                ? `两端 ${formatNumber(params.radiusLaw.startRadius)}→${formatNumber(params.radiusLaw.endRadius)} m`
                : params.radiusLaw?.type === 'variable'
                  ? `沿边变半径（${String(params.radiusLaw.points.length)} 点）`
                  : `半径 ${formatNumber(params.radius)} m`
            const volumeText = Number.isFinite(snapshot.volume)
              ? `，体积 ${formatVolume(snapshot.volume)}`
              : ''
            notify(
              t('cad3d.index.blended-p1-edges-of-p0-p2', { p0: currentObject.id, p1: edgeIndices.length, p2: params.continuity }) +
                t('cad3d.index.p0-p1-faces', { p0: modeText, p1: String(rebuiltCheck.nextFaceCount) }) +
                t('cad3d.index.area-p0-p1-one-undo', { p0: formatArea(rebuiltCheck.nextArea), p1: volumeText }),
              'info',
            )
            return {
              ok: true,
              id: currentObject.id,
              faceCount: rebuiltCheck.nextFaceCount,
              edgeCount: edgeIndices.length,
              continuity: params.continuity,
              ...(Number.isFinite(snapshot.volume) ? { volume: snapshot.volume } : {}),
            }
          },
        })
      },

      /**
       * 面混接 Surface Blend（P305）：同一个自由边界环上的两条开放边界边 → 过渡面。
       *
       * 只处理恰好 2 条边、1 个多重曲面；输出由对话框选面/壳。G1 相切未达阈值、
       * G2、边不在同一自由边界环等失败都是 sidecar 原文，零写入。
       */
      blendPolySurfaceSurfaces: async () => {
        const state = geoSession.getState()
        const nativeState = { nativeStatus: brepSession.state().nativeStatus }
        const capabilityReason = surfaceBlendReason(state, session.getState(), nativeState)
        if (capabilityReason !== null) return { ok: false, message: capabilityReason }

        const target = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
        if (target.faces.length > 0) {
          return {
            ok: false,
            message: `混接曲面只接受边；当前还选了 ${target.faces.length} 张面，请只保留边再执行。`,
          }
        }
        if (target.byObject.length === 0 || target.edges.length === 0) {
          return { ok: false, message: '先选中同一个多重曲面的两条开放边界边再混接曲面。' }
        }
        if (target.byObject.length !== 1) {
          return {
            ok: false,
            message: `混接曲面一次只处理 1 个多重曲面（当前 ${target.byObject.length} 个）。`,
          }
        }
        const group = target.byObject[0]
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return {
            ok: false,
            message: `选中的子对象 ${String(group.objectId)} 不是多重曲面（对象可能已被删除）。`,
          }
        }
        const edgeIndices = [...new Set(group.edgeIndices)].sort((left, right) => left - right)
        if (edgeIndices.length !== 2) {
          return {
            ok: false,
            message:
              `混接曲面需要恰好 2 条边（当前 ${edgeIndices.length} 条）；` +
              '请选择同一个开口上的两条开放边界边。',
          }
        }
        const edgeCount = Array.isArray(object.topology?.edges) ? object.topology.edges.length : 0
        const badEdge = edgeIndices.find((edgeIndex) => edgeIndex < 0 || edgeIndex >= edgeCount)
        if (badEdge !== undefined) {
          return { ok: false, message: `边号 ${badEdge} 越界（${object.id} 共 ${edgeCount} 条边）。` }
        }
        const selectorResult = buildPolyEdgeSelectors(object, edgeIndices)
        if (selectorResult.ok !== true) return selectorResult
        const edgeSelectors = selectorResult.selectors

        const recheck = () => {
          const current = geoSession.getState()
          const currentNative = { nativeStatus: brepSession.state().nativeStatus }
          const reason = surfaceBlendReason(current, session.getState(), currentNative)
          if (reason !== null) return { reason }
          const currentTarget = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
          if (currentTarget.faces.length > 0 || currentTarget.byObject.length !== 1) {
            return { reason: '选择已变化；请关闭对话框后重新选择同一个多重曲面的两条边。' }
          }
          const currentGroup = currentTarget.byObject[0]
          if (currentGroup.objectId !== object.id) return { reason: '目标对象已变化；请关闭对话框后重新选择。' }
          const currentEdges = [...new Set(currentGroup.edgeIndices)].sort((a, b) => a - b)
          if (currentEdges.join(',') !== edgeIndices.join(',')) {
            return { reason: '所选边已变化；请关闭对话框后重新选择。' }
          }
          const currentObject = findObject(current.document, object.id)
          if (currentObject === undefined) return { reason: `多重曲面 ${object.id} 已不存在。` }
          if (currentObject.brep?.dataBase64 !== object.brep?.dataBase64) {
            return { reason: `多重曲面 ${object.id} 的几何已变化；请关闭对话框后重新选择边。` }
          }
          return { reason: null, currentObject }
        }

        return openSurfaceBlendSurfaceDialog(api, {
          edgeCount: edgeIndices.length,
          objectLabel: `${object.id}（${String(object.kind)}，${edgeCount} 条边）`,
          perform: async (params) => {
            const checked = recheck()
            if (checked.reason !== null) return { ok: false, message: checked.reason }
            const currentObject = checked.currentObject
            const computed = await brepSession.blendSurfaces(currentObject.brep, {
              edgeSelectors,
              continuity: params.continuity,
              output: params.output,
            })
            if (computed.ok !== true) return computed
            const snapshot = computed.snapshot
            const rebuiltCheck = checkPolySurfaceRebuild(currentObject, snapshot)
            if (rebuiltCheck.ok !== true) return rebuiltCheck
            const rebuilt = await geoSession.recapturePolySurface(currentObject.id, snapshot)
            if (rebuilt.ok !== true) return rebuilt
            subSelection.clearSelection()
            const volumeText = Number.isFinite(snapshot.volume)
              ? `，体积 ${formatVolume(snapshot.volume)}`
              : ''
            const errorText =
              params.continuity === 'G1'
                ? `，G1 实测法向角误差 ${formatNumber(snapshot.g1Error)} rad`
                : ''
            notify(
              t('cad3d.index.blended-surfaces-across-2-boundary-edges-of-p0', { p0: currentObject.id, p1: params.continuity }) +
                t('cad3d.index.output-p0', { p0: params.output === 'face' ? t('cad3d.commandoptions.face') : t('cad3d.index.shell-solid') }) +
                t('cad3d.index.p0-faces-area-p1', { p0: String(rebuiltCheck.nextFaceCount), p1: formatArea(rebuiltCheck.nextArea) }) +
                t('cad3d.index.p0-p1-one-undo', { p0: volumeText, p1: errorText }),
              'info',
            )
            return {
              ok: true,
              id: currentObject.id,
              faceCount: rebuiltCheck.nextFaceCount,
              continuity: params.continuity,
              output: params.output,
              ...(Number.isFinite(snapshot.volume) ? { volume: snapshot.volume } : {}),
            }
          },
        })
      },

      /**
       * 面级反修剪 Untrim（P307）：选中多重曲面的 1 张面 → 恢复到底层 B 样条
       * 曲面的自然参数域 → 写回同一个对象。
       *
       * 语义：
       *  - 只接受**面**（`poly-face`），一次一个多重曲面、恰好 1 张面：多面/
       *    多对象都明确拒绝（一条命令 = 一条 undo，且面号在结果里会重排）；
       *  - 原生 sidecar 预览（`/api/native/brep/untrim-face`）成功后才
       *    `recapturePolySurface` 写回同一个对象（一条 undo），保留样式/来源/
       *    逐面颜色；失败原文透出、零写入；
       *  - 只支持 B 样条面：平面/圆柱/球面等解析面的自然域无界，sidecar 明确
       *    拒绝（不透传"已恢复"）；自然域超出相邻面时壳会开放，如实提示
       *    `closed=false` 与自由边数。
       */
      untrimPolySurfaceFace: async () => {
        const state = geoSession.getState()
        const nativeState = { nativeStatus: brepSession.state().nativeStatus }
        const capabilityReason = surfacePolyUntrimReason(
          state,
          session.getState(),
          nativeState,
        )
        if (capabilityReason !== null) return { ok: false, message: capabilityReason }

        const target = collectPolySurfaceSelectionTarget(subSelection.snapshot().selections)
        if (target.edges.length > 0) {
          return {
            ok: false,
            message:
              `面级反修剪只接受面；当前还选了 ${target.edges.length} 条边，请只保留一张面再执行。`,
          }
        }
        if (target.faces.length === 0) {
          return { ok: false, message: '先选中多重曲面的 1 张面（子对象模式 · 面）再反修剪。' }
        }
        if (target.faces.length > 1) {
          return {
            ok: false,
            message:
              `面级反修剪一次只处理 1 张面（当前选了 ${target.faces.length} 张）；` +
              '请只保留一张面再执行（一次一条 undo）。',
          }
        }
        if (target.byObject.length !== 1) {
          return {
            ok: false,
            message:
              `面级反修剪一次只处理 1 个多重曲面（当前 ${target.byObject.length} 个）；` +
              '请一次选一个对象上的一张面。',
          }
        }
        const group = target.byObject[0]
        const object = findObject(state.document, group.objectId)
        if (object === undefined || object.kind !== 'polysurface') {
          return {
            ok: false,
            message: `选中的子对象 ${String(group.objectId)} 不是多重曲面（对象可能已被删除）。`,
          }
        }
        const faceCount = Array.isArray(object.topology?.faces) ? object.topology.faces.length : 0
        if (faceCount === 0) {
          return { ok: false, message: `多重曲面 ${object.id} 没有面拓扑，无法反修剪。` }
        }
        const faceIndex = group.faceIndices[0]
        if (!Number.isInteger(faceIndex) || faceIndex < 0 || faceIndex >= faceCount) {
          return {
            ok: false,
            message: `面号 ${String(faceIndex)} 越界（${object.id} 共 ${faceCount} 张面，0 基）；请重新选择。`,
          }
        }

        const computed = await brepSession.untrimFace(object.brep, faceIndex)
        if (computed.ok !== true) return computed
        const snapshot = computed.snapshot
        const checked = checkPolySurfaceRebuild(object, snapshot)
        if (checked.ok !== true) return checked
        // 预览成功后写回同一个对象：一条 undo；store 失败会整体拒绝。
        const rebuilt = await geoSession.recapturePolySurface(object.id, snapshot)
        if (rebuilt.ok !== true) return rebuilt
        subSelection.clearSelection()
        const previousArea = Number(snapshot.previousFaceArea)
        const nextArea = Number(snapshot.newFaceArea)
        const areaDetail =
          Number.isFinite(previousArea) && Number.isFinite(nextArea)
            ? `目标面面积 ${formatArea(previousArea)} → ${formatArea(nextArea)}`
            : '目标面已恢复自然参数域'
        const closedDetail =
          snapshot.closed === true
            ? '壳保持封闭'
            : `壳开放（${Number.isFinite(snapshot.freeEdgeCount) ? String(snapshot.freeEdgeCount) : '?'} 条自由边）`
        notify(
          t('cad3d.index.untrimmed-face-p1-of-p0-p2', { p0: object.id, p1: faceIndex, p2: areaDetail }) +
            t('cad3d.index.p0-total-area-p1-one-undo-the-original-is-kept', { p0: closedDetail, p1: formatArea(checked.nextArea) }),
          'info',
        )
        return {
          ok: true,
          id: object.id,
          faceIndex,
          faceCount: checked.nextFaceCount,
          area: checked.nextArea,
          previousFaceArea: Number.isFinite(previousArea) ? previousArea : undefined,
          newFaceArea: Number.isFinite(nextArea) ? nextArea : undefined,
          closed: snapshot.closed === true,
          freeEdgeCount: Number.isFinite(snapshot.freeEdgeCount)
            ? snapshot.freeEdgeCount
            : undefined,
        }
      },

      /** 清除选中面的颜色覆盖（P261，只改样式，一条 undo）。 */
      clearFaceColor: () => applyPolyFaceColor(null),
    }

    const surfaceCommands = createGeoSurfaceCommands({
      getGeoState: () => geoSession.getState(),
      getKernelState: () => session.getState(),
      // P269：边圆角的可用性来自原生 sidecar 能力，不是文档内核。
      getNativeBrepState: () => brepSession.state(),
      // P274：曲线网建面的可用性同样来自原生 sidecar 握手（surfaceNetwork）。
      getNativeSurfaceState: () => ({ nativeStatus: controlNetSession.getState().status }),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: surfaceActions,
    })

    /* ─────────── S5/P258 曲面只读分析：曲率 / 拔模角 / 断面 / 面积体积 ─────────── */

    /**
     * 最近一次曲面分析（验收/调试读；也是面板缓存的旁证）。
     *
     * 分析**只读**：不进文档、不占 undo、不产生新曲面；结果由
     * `surfaceSession.analyze` 写进会话记录（面板自动刷新），这里只保留一份
     * "最近一次"快照给调试钩子/验收脚本。
     */
    let surfaceAnalysisLast = null
    /** 对话框草稿（下次打开沿用，不写文档）。 */
    const surfaceAnalysisDialogState = {
      direction: 'z',
      toleranceDeg: 0.5,
      offset: 0,
      flipped: false,
    }

    /** 显式 objectId（面板入口）或当前选择 → 分析目标。 */
    function surfaceAnalysisTargetFor(objectId) {
      const state = geoSession.getState()
      if (typeof objectId === 'string' && objectId !== '') {
        return surfaceAnalysisTarget({ document: state.document, selectedIds: [objectId] })
      }
      return surfaceAnalysisTarget(state)
    }

    /**
     * 跑一次曲面分析的核心（命令与面板共用）。
     *
     * 顺序固定：目标 → 网格就绪 → 请求体校验 → 会话请求 → 归一化 → 覆盖层 +
     * 通知。任何一步失败都只 toast 原因，**不改文档/不动面板缓存**。
     */
    async function runSurfaceAnalysisCore(kind, options = {}, explicitObjectId) {
      const state = geoSession.getState()
      const target = surfaceAnalysisTargetFor(explicitObjectId)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, message: target.error }
      }
      const record = surfaceSession.getInfo(target.objectId)
      const reason = surfaceAnalysisReason(state, record)
      if (reason !== null) {
        notify(reason, 'warn')
        return { ok: false, message: reason }
      }
      const built = buildSurfaceAnalysisRequest(kind, options)
      if (built.ok !== true) {
        notify(built.message, 'warn')
        return { ok: false, message: built.message }
      }
      const result = await surfaceSession.analyze(target.objectId, built.body)
      if (result.ok !== true) {
        const message = `${SURFACE_ANALYSIS_LABELS[kind] ?? '曲面分析'}失败：${result.message}`
        notify(message, 'error')
        return { ok: false, message }
      }
      surfaceAnalysisLast = {
        kind,
        objectId: target.objectId,
        at: Date.now(),
        analysis: result.analysis,
      }
      geoOverlay?.setSurfaceAnalysis?.(
        surfaceAnalysisOverlay(result.analysis, target.objectId),
      )
      notify(describeSurfaceAnalysis(result.analysis), 'info')
      return { ok: true, analysis: result.analysis }
    }

    /** 面板入口：显式 objectId + kind（与命令跑同一函数）。 */
    async function runSurfaceAnalysisFor(objectId, kind) {
      if (kind === 'section') {
        const plane = surfaceSectionPlane(
          activeCPlane,
          0,
          surfaceAnalysisDialogState.flipped,
        )
        if (plane.ok !== true) {
          notify(plane.message, 'warn')
          return { ok: false, message: plane.message }
        }
        return runSurfaceAnalysisCore('section', { plane: plane.plane }, objectId)
      }
      if (kind === 'draft') {
        return runSurfaceAnalysisCore(
          'draft',
          {
            direction: surfaceAnalysisDialogState.direction,
            toleranceDeg: surfaceAnalysisDialogState.toleranceDeg,
          },
          objectId,
        )
      }
      if (kind === 'curvature') return runSurfaceAnalysisCore('curvature', {}, objectId)
      return runSurfaceAnalysisCore('statistics', {}, objectId)
    }

    const surfaceAnalysisActions = {
      curvature: () => runSurfaceAnalysisCore('curvature', { curvature: 'gaussian' }),
      draft: () =>
        openSurfaceDraftDialog(api, {
          type: 'surface-analysis-draft',
          tokens: [...SURFACE_DRAFT_DIRECTION_TOKENS],
          labels: SURFACE_DRAFT_DIRECTION_LABELS,
          direction: surfaceAnalysisDialogState.direction,
          toleranceDeg: surfaceAnalysisDialogState.toleranceDeg,
          perform: async ({ direction, toleranceDeg }) => {
            surfaceAnalysisDialogState.direction = direction
            surfaceAnalysisDialogState.toleranceDeg = toleranceDeg
            return runSurfaceAnalysisCore('draft', { direction, toleranceDeg })
          },
        }),
      section: () =>
        openSurfaceSectionDialog(api, {
          type: 'surface-analysis-section',
          offset: surfaceAnalysisDialogState.offset,
          flipped: surfaceAnalysisDialogState.flipped,
          perform: async ({ offset, flipped }) => {
            surfaceAnalysisDialogState.offset = offset
            surfaceAnalysisDialogState.flipped = flipped
            const plane = surfaceSectionPlane(activeCPlane, offset, flipped)
            if (plane.ok !== true) return { ok: false, message: plane.message }
            return runSurfaceAnalysisCore('section', { plane: plane.plane })
          },
        }),
      statistics: () => runSurfaceAnalysisCore('statistics', {}),
      off: () => {
        geoOverlay?.setSurfaceAnalysis?.(null)
        notify(t('cad3d.index.closed-the-surface-analysis-overlay-the'), 'info')
        return { ok: true }
      },
    }

    const surfaceAnalysisCommands = createGeoSurfaceAnalysisCommands({
      getGeoState: () => geoSession.getState(),
      getSurfaceInfo: (objectId) => surfaceSession.getInfo(objectId),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: surfaceAnalysisActions,
    })

    /* ─────────── S5/P258 原生控制网：显示 / 移动极点 / 重建 / 关闭 ─────────── */

    /**
     * 拖动极点松手 → SetPole → 重建未修剪面。
     *
     * 失败时用**会话里的上一版控制网**回滚画面（视口松手时已清掉本地预览，
     * 若不回滚就会停在"预览位置"而服务端其实没改）。成功时把服务端返回的
     * 控制网与网格一起换掉——两半来自同一次响应，不会出现"网新面旧"。
     */
    async function commitControlNetPoleDrag(entry, position) {
      if (entry === null || entry === undefined) return { ok: false }
      const result = await controlNetSession.setPole(entry.u, entry.v, position)
      if (result.ok !== true) {
        notify(t('cad3d.index.failed-to-move-the-control-net-pole-p0', { p0: result.message ?? t('cad3d.index.unknown-reason') }), 'error')
        const state = controlNetSession.getState()
        geoOverlay?.setControlNet?.(
          state.net === null || state.net === undefined
            ? null
            : { net: state.net, face: state.face },
        )
        return result
      }
      geoOverlay?.setControlNet?.({ net: result.net, face: result.face })
      notify(
        t('cad3d.index.moved-pole-p0-p1', { p0: entry.u, p1: entry.v }) +
          `(${position.map((value) => formatNumber(value, 3)).join(', ')}) m；` +
          t('cad3d.index.p0-native-sidecar-not-written-to-the-document', { p0: untrimmedFaceSummary(result.face) }),
        'info',
      )
      return { ok: true }
    }

    const controlNetActions = {
      show: async () => {
        // 先复核能力/选择，避免点了按钮才开始 spawn sidecar。
        const control = controlNetSession.getState()
        const capability = controlNetReason(control.status)
        if (capability !== null) return { ok: false, message: capability }
        const geo = geoSession.getState()
        if (geo.busy === true) return { ok: false, message: t('cad3d.commandsession.a-geometry-operation-is-running-please-wait') }
        const resolved = resolveControlNetSpec(geo, buildDefaultControlNetSpec)
        if (resolved.ok !== true) return resolved
        const created = await controlNetSession.create(resolved.spec)
        if (created.ok !== true) return created
        geoOverlay?.setControlNet?.({ net: created.net, face: created.face })
        geoOverlay?.setControlNetEditable?.(true)
        const sourceText =
          resolved.source === 'selection'
            ? `由 ${String(resolved.objectId)} 的四个角点建 2×2 控制网（双 1 度双线性面）`
            : '用默认 3×3 控制网（4 m × 2 m，双 3 度）'
        notify(
          `${sourceText}：${controlNetSummary(created.net)}；${untrimmedFaceSummary(created.face)}。` +
            t('cad3d.index.native-temporary-surface-drag-poles-not-written'),
          'info',
        )
        api.refreshRibbon?.()
        return { ok: true }
      },
      pole: async () => {
        const control = controlNetSession.getState()
        const net = control.net
        if (net === null || net === undefined) {
          return { ok: false, message: '还没有控制网曲面：先运行「控制网曲面…」。' }
        }
        const initial =
          control.lastPole ??
          {
            u: 0,
            v: 0,
            point: Array.isArray(net.poles[0]?.[0]) ? [...net.poles[0][0]] : [0, 0, 0],
          }
        return openControlPoleDialog(api, {
          type: 'surface-control-pole',
          surfaceId: net.surfaceId,
          rows: net.poles,
          columns: net.poles[0] ?? [],
          initial,
          perform: async ({ u, v, point }) => {
            const moved = await controlNetSession.setPole(u, v, point)
            if (moved.ok !== true) return moved
            geoOverlay?.setControlNet?.({ net: moved.net, face: moved.face })
            notify(
              t('cad3d.index.moved-pole-p0-p1-p2-native-sidecar-not-written', { p0: u, p1: v, p2: untrimmedFaceSummary(moved.face) }),
              'info',
            )
            return { ok: true }
          },
        })
      },
      rebuild: async () => {
        const result = await controlNetSession.untrim()
        if (result.ok !== true) return result
        geoOverlay?.setControlNet?.({
          net: controlNetSession.getNet(),
          face: result.face,
        })
        notify(t('cad3d.index.rebuilt-the-untrimmed-surface-from-the-current', { p0: untrimmedFaceSummary(result.face) }), 'info')
        return { ok: true }
      },
      off: async () => {
        geoOverlay?.setControlNet?.(null)
        geoOverlay?.setControlNetEditable?.(false)
        const result = await controlNetSession.close()
        notify(
          result.ok === true
            ? t('cad3d.index.closed-the-native-control-net-released-the')
            : t('cad3d.index.error-closing-the-native-control-net-p0', { p0: result.message ?? t('cad3d.index.unknown-reason') }),
          result.ok === true ? 'info' : 'warn',
        )
        api.refreshRibbon?.()
        return { ok: true }
      },
    }

    const controlNetCommands = createGeoControlNetCommands({
      getGeoState: () => geoSession.getState(),
      getControlState: () => controlNetSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: controlNetActions,
    })

    /* ───────────── P293 文档级 NURBS 曲面：创建 / 控制点编辑 / 拖极点写文档 ───────────── */

    /** 文档对象 → 覆盖层用的控制网快照（极点来自文档；面由 surfaceSession 画）。 */
    function nurbsSurfaceControlNetOf(object) {
      const poles = nurbsSurfacePoles(object)
      if (poles === null) return null
      return {
        surfaceId: object.id,
        degreeU: object.degreeU,
        degreeV: object.degreeV,
        poles,
        weights:
          Array.isArray(object.weights) && object.weights.length > 0
            ? object.weights.map((row) => [...row])
            : null,
        rational: Array.isArray(object.weights) && object.weights.length > 0,
        knotsU: Array.isArray(object.knotsU) ? [...object.knotsU] : [],
        knotsV: Array.isArray(object.knotsV) ? [...object.knotsV] : [],
        multiplicitiesU: Array.isArray(object.multiplicitiesU)
          ? [...object.multiplicitiesU]
          : [],
        multiplicitiesV: Array.isArray(object.multiplicitiesV)
          ? [...object.multiplicitiesV]
          : [],
        periodic: false,
      }
    }

    /** 刷新覆盖层：编辑中的对象变了就重画极点网（面由曲面会话负责）。 */
    function refreshNurbsSurfaceEditOverlay(state = geoSession.getState()) {
      if (nurbsSurfaceEditTarget === null) return
      const object = (state.document?.objects ?? []).find(
        (candidate) => candidate?.id === nurbsSurfaceEditTarget,
      )
      if (object === undefined || !isNurbsSurfaceObject(object)) {
        nurbsSurfaceEditTarget = null
        nurbsSurfaceSelection = []
        geoOverlay?.setControlNet?.(null)
        geoOverlay?.setControlNetEditable?.(false)
        geoOverlay?.setControlNetPoleSelectMode?.(false)
        return
      }
      const net = nurbsSurfaceControlNetOf(object)
      if (net === null) return
      geoOverlay?.setControlNet?.({ net, face: null })
      const keys = new Set(net.poles.map((_row, u) => net.poles[u].map((_p, v) => `${u}:${v}`)).flat())
      nurbsSurfaceSelection = nurbsSurfaceSelection.filter((entry) =>
        keys.has(`${entry.u}:${entry.v}`),
      )
      geoOverlay?.setControlNetPoleSelection?.(nurbsSurfaceSelection)
    }

    /** 把极点选择集同步到覆盖层（命令层是唯一事实来源）。 */
    function applyNurbsSurfaceSelection(selection) {
      nurbsSurfaceSelection = normalizePoleSelection(selection)
      geoOverlay?.setControlNetPoleSelection?.(nurbsSurfaceSelection)
      return nurbsSurfaceSelection
    }

    /** 退出控制点编辑（清覆盖层/选择/框选模式；不写文档）。 */
    function exitNurbsSurfaceEdit(silent = false) {
      const had = nurbsSurfaceEditTarget
      nurbsSurfaceEditTarget = null
      nurbsSurfaceSelection = []
      geoOverlay?.setControlNet?.(null)
      geoOverlay?.setControlNetEditable?.(false)
      geoOverlay?.setControlNetPoleSelectMode?.(false)
      if (had !== null && silent !== true) {
        notify(t('cad3d.index.exited-control-point-editing-for-p0', { p0: String(had) }), 'info')
      }
      api.refreshRibbon?.()
      return { ok: true, exited: had !== null }
    }

    /**
     * 拖极点松手：整批极点写进文档（一条 undo）。
     *
     * 顺序：先写文档（唯一事实来源），成功后覆盖层按新极点重画；面由
     * `surfaceSession` 的文档订阅按新定义让 native sidecar 重建（只改坐标时
     * 走 setPole 增量，不新建 sidecar 曲面）。文档写入失败时覆盖层保持旧网，
     * 不会出现"画面动了、文档没动"。
     */
    async function commitNurbsSurfacePoleDrag(entries) {
      const target = nurbsSurfaceEditTarget
      if (target === null) return { ok: false, message: '当前不在 NURBS 控制点编辑模式。' }
      const state = geoSession.getState()
      const object = (state.document?.objects ?? []).find((candidate) => candidate?.id === target)
      if (object === undefined || !isNurbsSurfaceObject(object)) {
        return { ok: false, message: `曲面 ${String(target)} 已不存在，无法写极点。` }
      }
      const poles = movedPoles(
        object.poles,
        (Array.isArray(entries) ? entries : []).map((entry) => ({
          u: entry.u,
          v: entry.v,
          position: entry.position,
        })),
      )
      if (poles === null) {
        return { ok: false, message: '极点更新参数不合法（下标越界或坐标非有限数）。' }
      }
      const result = await geoSession.update(target, { poles })
      if (!result.ok) return result
      const next = geoSession.getState()
      const fresh = (next.document?.objects ?? []).find((candidate) => candidate?.id === target)
      if (fresh !== undefined) {
        const net = nurbsSurfaceControlNetOf(fresh)
        if (net !== null) geoOverlay?.setControlNet?.({ net, face: null })
      }
      const count = Array.isArray(entries) ? entries.length : 0
      notify(
        t('cad3d.index.moved-p0-poles-written-to-the-document-one-undo', { p0: count }),
        'info',
      )
      return { ok: true, objectId: target, moved: count, patch: { poles } }
    }

    const nurbsSurfaceActions = {
      create: async () => {
        const built = buildDefaultNurbsSurfaceFields(DEFAULT_NURBS_SURFACE_POLES)
        if (built.ok !== true) return built
        const result = await geoSession.create({ kind: 'nurbs-surface', ...built.fields })
        if (result.ok !== true) return result
        const id = typeof result.id === 'string' && result.id !== '' ? result.id : null
        if (id !== null) {
          geoSession.selectMany([id])
        }
        const state = geoSession.getState()
        const object = (state.document?.objects ?? []).find((candidate) => candidate?.id === id)
        notify(
          object === undefined
            ? t('cad3d.index.created-nurbs-surface-one-undo')
            : t('cad3d.index.created-nurbs-surface-p0-p1-one-undo', { p0: id, p1: nurbsSurfaceSummary(object) }) +
                t('cad3d.index.drag-poles-with-edit-control-points'),
          'info',
        )
        api.refreshRibbon?.()
        return { ok: true, id }
      },
      edit: async () => {
        // 再点一次 = 退出（切换语义；用户不需要第二条命令）。
        if (nurbsSurfaceEditTarget !== null) return exitNurbsSurfaceEdit()
        const control = controlNetSession.getState()
        const reason = nurbsSurfaceEditReason(geoSession.getState(), control.status)
        if (reason !== null) return { ok: false, message: reason }
        const state = geoSession.getState()
        const selected = Array.isArray(state.selectedIds) ? state.selectedIds : []
        const objectId = selected[0]
        const object = (state.document?.objects ?? []).find(
          (candidate) => candidate?.id === objectId,
        )
        if (object === undefined || !isNurbsSurfaceObject(object)) {
          return { ok: false, message: `选中的对象 ${String(objectId)} 不是 NURBS 曲面。` }
        }
        const net = nurbsSurfaceControlNetOf(object)
        if (net === null) {
          return { ok: false, message: `曲面 ${String(objectId)} 的极点网格无效，无法进入控制点编辑。` }
        }
        if (nurbsSurfaceNativeSpec(object) === null) {
          return {
            ok: false,
            message: `曲面 ${String(objectId)} 的次数/极点不自洽，无法由 native 重建面。`,
          }
        }
        nurbsSurfaceEditTarget = objectId
        nurbsSurfaceSelection = []
        geoOverlay?.setControlNet?.({ net, face: null })
        geoOverlay?.setControlNetEditable?.(true)
        geoOverlay?.setControlNetPoleSelectMode?.(true)
        geoOverlay?.setControlNetPoleSelection?.([])
        notify(
          t('cad3d.index.control-point-editing-p0-p1', { p0: String(objectId), p1: nurbsSurfaceSummary(object) }) +
            t('cad3d.index.click-shift-add-window-select-poles-then-drag'),
          'info',
        )
        api.refreshRibbon?.()
        return { ok: true, objectId }
      },
      off: async () => exitNurbsSurfaceEdit(),
      selectPole: (entry, modifiers = {}) => {
        if (nurbsSurfaceEditTarget === null) return []
        if (entry === null || entry === undefined) return applyNurbsSurfaceSelection([])
        const mode =
          modifiers.append === true || modifiers.additive === true ? 'add' : 'replace'
        return applyNurbsSurfaceSelection(
          selectPole(nurbsSurfaceSelection, entry.u, entry.v, mode),
        )
      },
      boxSelect: (hits, modifiers = {}) => {
        if (nurbsSurfaceEditTarget === null) return []
        const base =
          modifiers.append === true || modifiers.additive === true
            ? nurbsSurfaceSelection
            : []
        const merged = new Map(base.map((entry) => [`${entry.u}:${entry.v}`, entry]))
        for (const hit of Array.isArray(hits) ? hits : []) {
          merged.set(`${hit.u}:${hit.v}`, { u: hit.u, v: hit.v })
        }
        return applyNurbsSurfaceSelection([...merged.values()])
      },
    }

    const nurbsSurfaceCommands = createGeoNurbsSurfaceCommands({
      getGeoState: () => geoSession.getState(),
      getControlState: () => controlNetSession.getState(),
      getEditTarget: () => nurbsSurfaceEditTarget,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        create: () => nurbsSurfaceActions.create(),
        edit: () => nurbsSurfaceActions.edit(),
      },
    })

    /* ──────────────── 按曲线创建曲面（P238 → P289 命令行提示） ──────────────── */

    /**
     * 曲面命令的命令行提示会话（P289）。
     *
     * 旧的 `openSurfaceCreate` 打开非模态对话框收参数；现在六种命令都走
     * `geo-surface-prompt.js` 的状态机：选择交给 C0/C2 的 awaitSelection
     * （预选直接通过），参数/选项在 dock 提示行里逐步问，Enter 接受默认、
     * Esc 零写入取消，参数变化实时刷新内核预览。
     *
     * 为什么这里注入 `surfaceSession.preview`：预览要在**写文档之前**让内核建
     * 一张临时面（create → tessellate → dispose），与文档曲面用的是同一条
     * `/api/geo/surface` 契约；预览失败只写提示行注记，不阻止用户提交。
     */
    surfacePromptSession = createGeoSurfacePromptSession({
      getGeoState: () => geoSession.getState(),
      getCPlane: () => activeCPlane,
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      setPreview: (preview) => geoOverlay?.setSurfacePreview?.(preview) ?? null,
      previewSpec: (spec) => surfaceSession.preview(spec),
      createSurface: async (payload) => {
        const result = await geoSession.create(payload)
        // 创建后选中新曲面：写成命令契约，不依赖会话实现细节。
        if (result?.ok === true && typeof result.id === 'string' && result.id !== '') {
          geoSession.select(result.id)
        }
        return result
      },
      refreshRibbon: () => api.refreshRibbon?.(),
      subscribeGeo: (listener) => geoSession.subscribe(listener),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
      // “重新选择”：清空选择再触发同一条命令 → 没有预选，自然进入
      // awaitSelection（不写文档，只改选择）。kind 由会话在 reset 前传进来。
      reselect: (kind) => {
        // geoSession 只有 select(id|null)，没有 selectNone：清选择就是 select(null)。
        geoSession.select(null)
        const commandId = kind === null ? null : SURFACE_CREATE_COMMAND_IDS[kind]
        const command = commandId === null ? undefined : commandRegistry.get(commandId)
        return command === undefined
          ? { ok: false, message: '重新选择失败：命令未注册。' }
          : command.run()
      },
    })

    const surfaceCreateActions = {
      planar: () => surfacePromptSession.start('planar'),
      extrude: () => surfacePromptSession.start('extrude'),
      revolve: () => surfacePromptSession.start('revolve'),
      loft: () => surfacePromptSession.start('loft'),
      sweep: () => surfacePromptSession.start('sweep'),
      patch: () => surfacePromptSession.start('patch'),
    }

    const surfaceCreateCommands = createGeoSurfaceCreateCommands({
      getGeoState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: surfaceCreateActions,
    })

    /* ──────────────── 选择 / 批量变换 / 复制（M7） ──────────────── */

    /**
     * 一次变换：纯函数把“选中集 + 变换”翻译成整批补丁 → 一次批量 update。
     *
     * 一条 undo 由服务端 `update/batch` 保证；这里只在成功后提示移动/旋转/缩放
     * 了多少对象。选择保留（对象 id 不变），用户可以连续操作。
     */
    async function applyTransformOp(ids, rawOp) {
      const normalized = normalizeTransformOp(rawOp)
      if (!normalized.ok) return normalized
      const state = geoSession.getState()
      const built = buildTransformPatches(state.document, ids, normalized.op)
      if (!built.ok) return built
      const result = await geoSession.updateBatch(built.patches)
      if (!result.ok) return result
      notify(describeTransform(normalized.op, built), 'info')
      return { ok: true, ids: result.ids, patches: built.patches, count: built.selectedCount }
    }

    /**
     * 一次复制：整批 create（一条 undo），副本选中。
     *
     * 副本里的线/圆引用的是**新点**，而 create 契约不接受客户端 id，所以提交前
     * 按计数器预测新 id（`buildCopyPayload`）。响应回来后逐项核对：不一致说明
     * 文档在提交期间被其它写入改过（并发标签页/脚本），此时立刻 undo 并报错，
     * 而不是留下引用错对象的副本。
     */
    async function applyCopy(ids, delta) {
      const state = geoSession.getState()
      const built = buildCopyPayload(state.document, ids, delta)
      if (!built.ok) return built
      // P212：副本组名改成「X（副本）」，避免副本悄悄并回原组。
      const payloads = renameGroupStylesForCopy(state.document, built.payloads)
      const created = await geoSession.createBatch(payloads)
      if (!created.ok) return created
      const mismatch =
        created.ids.length !== built.expectedIds.length ||
        created.ids.some((id, index) => id !== built.expectedIds[index])
      if (mismatch) {
        await geoSession.undo()
        return {
          ok: false,
          message:
            '复制期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次复制，请重试。',
        }
      }
      const copies = built.selectedCopyIds.filter(
        (id) => typeof id === 'string' && id !== '',
      )
      if (copies.length > 0) geoSession.selectMany(copies)
      notify(t('cad3d.index.copied-p0-objects-the-copies-are-selected-on', { p0: copies.length }), 'info')
      return { ok: true, ids: copies, payloadCount: built.payloads.length }
    }

    /* ──────────────── 镜像 / 阵列（P211） ──────────────── */

    const MIRROR_PLANE_LABELS = Object.freeze({
      cplane: t('cad3d.dialog.option.plane.cplane'),
      'world-xy': '世界 XY',
      'world-yz': '世界 YZ',
      'world-zx': '世界 ZX',
    })

    function mirrorPlaneLabel(key) {
      return MIRROR_PLANE_LABELS[key] ?? String(key)
    }

    /**
     * 镜像：复制 = 剪贴板克隆 + 反射 + 一次 createBatch；移动 = 反射现有对象
     * + 一次 updateBatch。两种模式都只有一条 undo，并且都在提交前做完整校验
     * （平面/选择/可表达性），任何一步失败都是零写入。
     */
    async function applyMirror(ids, planeKey, mode) {
      const state = geoSession.getState()
      const customPlane =
        planeKey !== null &&
        typeof planeKey === 'object' &&
        Array.isArray(planeKey.origin) &&
        Array.isArray(planeKey.normal)
      const plane = customPlane ? planeKey : resolveMirrorPlane(planeKey, activeCPlane)
      if (plane === null) {
        return { ok: false, message: '镜像平面无效（需要 origin 与非零 normal）。' }
      }
      const label = customPlane ? (planeKey.label ?? '自定义平面') : mirrorPlaneLabel(planeKey)
      if (mode === 'move') {
        const built = buildMirrorPatches(state.document, ids, plane)
        if (!built.ok) return built
        const result = await geoSession.updateBatch(built.patches)
        if (!result.ok) return result
        notify(t('cad3d.index.mirrored-p0-objects-in-place-about-p1-one-undo', { p0: built.selectedCount, p1: label }), 'info')
        return {
          ok: true,
          mode,
          plane: label,
          count: built.selectedCount,
          patches: built.patches,
        }
      }
      if (mode !== 'copy') {
        return { ok: false, message: `未知的镜像模式：${String(mode)}；只支持复制/移动。` }
      }
      const built = buildMirrorCopy(state.document, ids, plane)
      if (!built.ok) return built
      // P212：镜像副本同样生成新组名，避免与原组合并。
      const specs = renameGroupStylesForCopy(state.document, built.specs)
      const created = await geoSession.createBatch(specs)
      if (!created.ok) return created
      const mismatch =
        created.ids.length !== built.expectedIds.length ||
        created.ids.some((id, index) => id !== built.expectedIds[index])
      if (mismatch) {
        await geoSession.undo()
        return {
          ok: false,
          message:
            '镜像复制期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次镜像，请重试。',
        }
      }
      if (built.selectedCopyIds.length > 0) geoSession.selectMany(built.selectedCopyIds)
      notify(
        t('cad3d.index.mirrored-p0-objects-by-copying-about-p1-p2', { p0: built.selectedCopyIds.length, p1: label, p2: built.specs.length }) +
          t('cad3d.index.one-undo-sources-kept-copies-selected-and'),
        'info',
      )
      if (built.warnings.length > 0) notify(t('cad3d.index.mirror-warnings-p0', { p0: built.warnings.join('；') }), 'warn')
      return {
        ok: true,
        mode,
        plane: label,
        count: built.selectedCopyIds.length,
        objects: built.specs.length,
        ids: built.selectedCopyIds,
      }
    }

    /** 环形阵列轴：当前 CPlane 法向或世界 X/Y/Z。 */
    function arrayAxisOf(key) {
      if (key === 'cplane') {
        return [activeCPlane.normal[0], activeCPlane.normal[1], activeCPlane.normal[2]]
      }
      if (key === 'x') return [1, 0, 0]
      if (key === 'y') return [0, 1, 0]
      if (key === 'z') return [0, 0, 1]
      return null
    }

    /**
     * 阵列：先把对话框参数翻译成 N 个平移/绕轴旋转（纯函数校验上限），
     * 再逐份剪贴板克隆 + 变换，合并成一次 createBatch（一条 undo）。
     * 提交后同样核对预测 id；不一致立刻 undo，绝不留下引用错对象的副本。
     */
    async function applyArray(ids, values) {
      const state = geoSession.getState()
      let builtTransforms
      if (values?.mode === 'ring') {
        const axis = arrayAxisOf(values.axis)
        if (axis === null) {
          return { ok: false, message: `未知的环形阵列轴：${String(values.axis)}。` }
        }
        builtTransforms = ringArrayTransforms(
          values.count,
          values.angle,
          [values.centerX, values.centerY, values.centerZ],
          axis,
        )
      } else if (values?.mode === 'rect') {
        builtTransforms = rectangularArrayTransforms(
          [values.countX, values.countY, values.countZ],
          [values.spacingX, values.spacingY, values.spacingZ],
        )
      } else {
        return { ok: false, message: `未知的阵列模式：${String(values?.mode)}。` }
      }
      if (builtTransforms.ok !== true) return builtTransforms
      const built = buildArrayCopy(state.document, ids, builtTransforms.transforms)
      if (!built.ok) return built
      // P212：阵列的每一份都复用同一张“源组 → 副本组”映射。
      const specs = renameGroupStylesForCopy(state.document, built.specs)
      const created = await geoSession.createBatch(specs)
      if (!created.ok) return created
      const mismatch =
        created.ids.length !== built.expectedIds.length ||
        created.ids.some((id, index) => id !== built.expectedIds[index])
      if (mismatch) {
        await geoSession.undo()
        return {
          ok: false,
          message:
            '阵列期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次阵列，请重试。',
        }
      }
      if (built.selectedCopyIds.length > 0) geoSession.selectMany(built.selectedCopyIds)
      const modeText = values.mode === 'ring' ? `环形 ${built.copies} 份` : `矩形 ${built.copies} 份`
      notify(
        t('cad3d.index.arrayed-copies-p0-p1-including-dependencies-one', { p0: modeText, p1: built.specs.length }),
        'info',
      )
      if (built.warnings.length > 0) notify(t('cad3d.index.array-warnings-p0', { p0: built.warnings.join('；') }), 'warn')
      return {
        ok: true,
        mode: values.mode,
        copies: built.copies,
        objects: built.specs.length,
        ids: built.selectedCopyIds,
      }
    }

    const TRANSFORM_COMMAND_IDS = Object.freeze({
      move: 'cad3d.edit.move',
      copy: 'cad3d.edit.copy',
      rotate: 'cad3d.edit.rotate',
      scale: 'cad3d.edit.scale',
      mirror: 'cad3d.edit.mirror',
      array: 'cad3d.edit.array',
    })

    transformPromptSession = createGeoTransformPromptSession({
      getGeoState: () => geoSession.getState(),
      getCPlane: () => activeCPlane,
      resolveTargets: () => {
        const target = transformTargets()
        if (target.error !== undefined) return { error: target.error }
        const doc = geoSession.getState().document
        const center = selectionCenter(doc, target.ids) ?? [0, 0, 0]
        return { ids: [...target.ids], center }
      },
      applyTransformOp: (ids, op) => applyTransformOp(ids, op),
      applyCopy: (ids, delta) => applyCopy(ids, delta),
      applyMirror: (ids, plane, mode) => applyMirror(ids, plane, mode),
      applyArray: (ids, values) => applyArray(ids, values),
      setDrawActive: (on) => geoOverlay?.setDrawActive?.(on),
      setPreview: (preview) => geoOverlay?.setDrawPreview?.(preview),
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refreshRibbon: () => api.refreshRibbon?.(),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
      reselect: (promptKind) => {
        geoSession.select(null)
        const commandId = TRANSFORM_COMMAND_IDS[promptKind]
        const command = commandId === undefined ? undefined : commandRegistry.get(commandId)
        return command === undefined
          ? { ok: false, message: '重新选择失败：命令未注册。' }
          : command.run()
      },
    })

    const mirrorArrayActions = {
      mirror: () => transformPromptSession.start('mirror'),
      array: () => transformPromptSession.start('array'),
    }

    /** 对话框描述里的选择摘要（数量 + 类型）。 */
    function selectionText(ids) {
      const summary = selectionSummary(geoSession.getState().document, ids)
      return summary.count === 0 ? t('cad3d.dialog.current-selection') : `选中 ${summary.count} 个对象（${summary.text}）`
    }

    /** 变换命令的当前目标；不可用时返回命令层同一句原因。 */
    function transformTargets() {
      const state = geoSession.getState()
      const reason = transformSelectionReason(state)
      if (reason !== null) return { error: reason }
      return { ids: selectedObjectIds(state) }
    }

    const editActions = {
      selectAll: () => {
        const state = geoSession.getState()
        // P200：全选先过选择过滤器；默认过滤器下与旧行为完全一致。
        const candidates = selectableObjectIds(state.document)
        const ids = applySelectionFilters(candidates)
        geoSession.selectMany(ids)
        const excluded = candidates.length - ids.length
        notify(
          excluded > 0
            ? t('cad3d.index.selected-all-p0-objects-p1-excluded-by-the', { p0: ids.length, p1: excluded })
            : t('cad3d.index.selected-all-p0-objects', { p0: ids.length }),
          'info',
        )
        return { ok: true, ids, count: ids.length, excluded }
      },
      selectInvert: () => {
        const state = geoSession.getState()
        // 反选在**过滤器范围内**进行：先取“可选且通过过滤器”的宇宙，再去掉
        // 已选。若先反选再过滤，全选后反选会得到空集（被排除对象又被过滤掉），
        // 用户会以为“反选没反应”。
        const universe = filterIds(
          state.document,
          selectableObjectIds(state.document),
          selectionFilters.get(),
        )
        const selected = new Set(state.selectedIds)
        const ids = universe.filter((id) => !selected.has(id))
        geoSession.selectMany(ids)
        const excluded = selectableObjectIds(state.document).length - universe.length
        notify(
          excluded > 0
            ? t('cad3d.index.inverted-selection-p0-objects-p1-excluded-by', { p0: ids.length, p1: excluded })
            : t('cad3d.index.inverted-selection-p0-objects', { p0: ids.length }),
          'info',
        )
        return { ok: true, ids, count: ids.length, excluded }
      },
      selectNone: () => {
        geoSession.select(null)
        notify(t('cad3d.index.selection-cleared'), 'info')
        return { ok: true }
      },
      move: () => transformPromptSession.start('move'),
      rotate: () => transformPromptSession.start('rotate'),
      scale: () => transformPromptSession.start('scale'),
      copy: () => transformPromptSession.start('copy'),
      toggleSnap: () => {
        const state = snapSettings.toggle()
        notify(
          t('cad3d.index.snap-p0-radius-p1-px-grid-p2-m', { p0: state.enabled ? t('cad3d.index.enabled') : t('cad3d.index.disabled'), p1: state.radiusPx, p2: state.gridSize }),
          'info',
        )
        return { ok: true, ...state }
      },
      // 捕捉设置对话框（P197）：逐类型开关 + 半径；保存即生效。
      snapSettings: () => openSnapSettingsDialog(api, { settings: snapSettings }),
      // 单次捕捉（P197）：下一次拾取只用一次，命中与否都自动关闭。
      snapOneShot: () => {
        const state = snapSettings.armOneShot()
        notify(t('cad3d.index.one-shot-snap-enabled-only-the-next-pick-snaps'), 'info')
        return { ok: true, ...state }
      },
      cycleGridSize: () => {
        const state = snapSettings.cycleGridSize()
        notify(t('cad3d.index.grid-snap-spacing-p0-m', { p0: state.gridSize }), 'info')
        return { ok: true, ...state }
      },
      zoomExtents: () => {
        if (view === null || typeof view.fit !== 'function') {
          return { ok: false, message: '三维视口尚未就绪。' }
        }
        view.fit()
        notify(t('cad3d.index.zoomed-to-all-visible-objects'), 'info')
        return { ok: true }
      },
      screenshot: async () => {
        if (view === null || typeof view.screenshot !== 'function') {
          return { ok: false, message: '三维视口尚未就绪。' }
        }
        try {
          const result = await view.screenshot()
          notify(
            result?.includedOverlays === false
              ? t('cad3d.index.screenshot-saved-3d-view-only-overlays-degraded', { p0: result.filename })
              : t('cad3d.index.screenshot-saved-p0', { p0: result?.filename ?? '' }),
            result?.includedOverlays === false ? 'warn' : 'info',
          )
          return { ok: true, filename: result?.filename ?? '', width: result?.width, height: result?.height }
        } catch (error) {
          return {
            ok: false,
            message: `截图失败：${error instanceof Error ? error.message : String(error)}`,
          }
        }
      },
      viewTop: () => setStandardView('top'),
      viewFront: () => setStandardView('front'),
      viewRight: () => setStandardView('right'),
    }

    /* ──────────────── 应用内剪贴板（P210）：复制/剪切/粘贴 ──────────────── */

    /** 剪贴板体积的人话显示（命令提示用）；未知大小不伪造成 0。 */
    function formatClipboardSize(chars) {
      if (!Number.isFinite(chars)) return '未知大小'
      if (chars < 1024) return `${chars} 字符`
      if (chars < 1024 * 1024) return `${(chars / 1024).toFixed(1)} KB`
      return `${(chars / (1024 * 1024)).toFixed(2)} MB`
    }

    /**
     * 把当前选择写进剪贴板（不改文档）。复制/剪切共用的第一步。
     *
     * 失败一律返回 `{ok:false, message}`：闭包不完整（缺依赖点/来源）或超 4 MB
     * 时宁可不写，也不要留下一份粘贴必然失败的半成品。
     */
    function writeSelectionToClipboard() {
      const state = geoSession.getState()
      const collected = collectClipboard(state.document, state.selectedIds)
      if (collected.ok !== true) return collected
      const written = clipboardStore.write(collected.payload)
      if (written.ok !== true) return written
      clipboardHasContent = true
      return {
        ok: true,
        payload: collected.payload,
        size: written.size,
        warnings: collected.warnings,
      }
    }

    /**
     * 复制到剪贴板：只写剪贴板、不碰文档，因此**不产生 undo**。
     *
     * 提示里同时给根对象数与“含依赖点/来源链”的总数：用户只选中 1 条线时，
     * 剪贴板里其实还躺着它的端点，粘贴后端点会成为新对象——这个数量必须说清。
     */
    function copyToClipboard() {
      const stored = writeSelectionToClipboard()
      if (stored.ok !== true) return stored
      api.refreshRibbon?.()
      const roots = stored.payload.rootIds.length
      const total = stored.payload.objects.length
      notify(
        t('cad3d.index.copied-to-clipboard-p0-objects-p1-including', { p0: roots, p1: total, p2: formatClipboardSize(stored.size) }) +
          t('cad3d.index.ctrl-v-to-paste-the-document-is-unchanged'),
        'info',
      )
      return { ok: true, count: roots, objects: total, size: stored.size }
    }

    /**
     * 剪切：先复制成功，再删选区（一次 `script` = 一条 undo）。
     *
     * 删除失败时**文档零写入、剪贴板保留**——服务端的 `geo-in-use` 原文直接
     * 透出（可能因为有选区外的对象引用被删点），用户可以先删引用者再重试。
     */
    async function cutToClipboard() {
      const stored = writeSelectionToClipboard()
      if (stored.ok !== true) return stored
      const ids = stored.payload.rootIds
      const deleted = await geoSession.script([{ op: 'delete', ids }])
      api.refreshRibbon?.()
      if (deleted.ok !== true) {
        return {
          ok: false,
          message:
            `剪切未完成：${deleted.message}` +
            '（剪贴板已保留，文档未改动；可先处理引用者后重试，或直接粘贴）。',
        }
      }
      notify(
        t('cad3d.index.cut-p0-objects-p1-including-dependencies', { p0: ids.length, p1: stored.payload.objects.length }) +
          t('cad3d.index.ctrl-v-pastes-with-new-ids'),
        'info',
      )
      return { ok: true, count: ids.length, objects: stored.payload.objects.length }
    }

    /**
     * 粘贴：读剪贴板 → 重映射 id/图层 → 一次批量创建（一条 undo）→ 选中新根。
     *
     * 三个必须核对/回滚的点：
     *  1. 服务端分配的新 id 必须与本地预测逐项一致；否则说明文档被并发写入，
     *     立即 undo 本次创建，绝不留下“引用错对象”的副本；
     *  2. `create` 契约只进当前图层，源层与当前层不同时用一次 `assignLayer`
     *     归位（每次归层 = 一条 undo；同层粘贴仍是一条 undo）；
     *  3. 归层失败要回滚（归层 + 创建），保持“粘贴失败零写入”的语义。
     */
    async function pasteFromClipboard() {
      const state = geoSession.getState()
      if (state.loaded !== true) return { ok: false, message: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
      if (state.busy === true) {
        return { ok: false, message: t('cad3d.session.another-geometry-operation-is-running-please') }
      }
      const stored = clipboardStore.read()
      if (stored.ok !== true) {
        // 损坏/不可用：命令启用态改为“空”，避免按钮一直亮着却永远失败。
        clipboardHasContent = false
        api.refreshRibbon?.()
        return { ok: false, message: stored.message }
      }
      if (stored.payload === null) {
        clipboardHasContent = false
        api.refreshRibbon?.()
        return { ok: false, message: '剪贴板为空：先复制或剪切对象（Ctrl+C / Ctrl+X）。' }
      }

      const remapped = remapClipboard(
        stored.payload,
        state.document.counters,
        state.document.layers,
        state.document.currentLayerId,
      )
      if (remapped.ok !== true) return remapped

      // P212：粘贴到目标文档前重命名组，副本不会与原组合并。
      const specs = renameGroupStylesForCopy(
        state.document,
        clipboardCreateSpecs(remapped.objects),
      )
      const created = await geoSession.createBatch(specs)
      if (created.ok !== true) return created

      const expectedIds = remapped.objects.map((object) => object.id)
      const mismatch =
        created.ids.length !== expectedIds.length ||
        created.ids.some((id, index) => id !== expectedIds[index])
      if (mismatch) {
        await geoSession.undo()
        return {
          ok: false,
          message:
            '粘贴期间文档被其它操作修改（新对象 id 与预测不一致），已撤销本次粘贴，请重试。',
        }
      }

      // 源层存在且不是当前层 → 追加一次 assignLayer 归位（每次一条 undo）。
      const layerGroups = new Map()
      for (const object of remapped.objects) {
        const layerId = object.layerId
        if (typeof layerId !== 'string' || layerId === '') continue
        if (layerId === state.document.currentLayerId) continue
        const list = layerGroups.get(layerId) ?? []
        list.push(object.id)
        layerGroups.set(layerId, list)
      }
      const assignedLayers = []
      for (const [layerId, ids] of layerGroups) {
        const assigned = await geoSession.assignLayer(ids, layerId)
        if (assigned.ok !== true) {
          // 先撤已完成的归层，再撤本次创建：失败时文档回到粘贴前。
          for (let index = 0; index < assignedLayers.length; index += 1) {
            await geoSession.undo()
          }
          await geoSession.undo()
          return {
            ok: false,
            message: `粘贴失败：创建后归层失败（${assigned.message}），已回滚本次粘贴。`,
          }
        }
        assignedLayers.push(layerId)
      }

      if (remapped.rootIds.length > 0) geoSession.selectMany(remapped.rootIds)
      const layerNote =
        assignedLayers.length === 0
          ? '一条 undo'
          : `另为保留源图层执行了 ${assignedLayers.length} 次「移动对象到图层」（共 ${assignedLayers.length + 1} 条 undo）`
      notify(
        t('cad3d.index.pasted-p0-objects-p1-including-dependencies', { p0: remapped.rootIds.length, p1: remapped.objects.length }) +
          t('cad3d.index.p0-keeping-original-coordinates-use-move-to', { p0: layerNote }),
        'info',
      )
      if (remapped.warnings.length > 0) {
        notify(t('cad3d.index.paste-warnings-p0', { p0: remapped.warnings.join('；') }), 'warn')
      }
      api.refreshRibbon?.()
      return {
        ok: true,
        count: remapped.rootIds.length,
        objects: remapped.objects.length,
        ids: remapped.rootIds,
        layerWrites: assignedLayers.length,
      }
    }

    /** 清空剪贴板：只清本机存储，不改文档、不清选择。 */
    function clearClipboard() {
      const cleared = clipboardStore.clear()
      if (cleared.ok !== true) return cleared
      clipboardHasContent = false
      api.refreshRibbon?.()
      notify(t('cad3d.index.clipboard-cleared-document-and-selection-are'), 'info')
      return { ok: true }
    }

    const clipboardActions = {
      copy: () => copyToClipboard(),
      cut: () => cutToClipboard(),
      paste: () => pasteFromClipboard(),
      clear: () => clearClipboard(),
    }

    /**
     * Ctrl/⌘ + C/X/V：与命令表走**同一个** `executeCommandById`。
     *
     * 不直接调 actions，是为了让快捷键也受 `enabled()/disabledReason()` 约束
     * （例如剪贴板为空时按 Ctrl+V 只提示“剪贴板为空”，不会偷偷发请求）。
     * 焦点在输入框/对话框时不抢：不 preventDefault，浏览器照常处理自己的复制粘贴。
     */
    function onClipboardKeyDown(event) {
      const action = clipboardShortcutAction(event)
      if (action === null) return
      if (shortcutBlockedReason(event.target) !== null) return
      const commandId = CLIPBOARD_SHORTCUT_COMMAND_IDS[action]
      if (typeof commandId !== 'string' || commandId === '') return
      event.preventDefault?.()
      event.stopPropagation?.()
      executeCommandById(commandId, event.key)
    }

    /**
     * 隐藏 / 隔离 / 显示：一条 `updateBatch` = 一条 undo（P200）。
     *
     * `lastHiddenIds` 记录这次真正隐藏掉的对象：`show-selected` 用它恢复。
     * 隐藏对象会从选择里自动掉出去（会话按 ByLayer 可见性归一化选择），
     * 所以不能让「显示选中」去读当前选择。
     */
    /**
     * 对**显式 id** 执行隐藏/隔离/显示（左栏右键菜单用）。
     *
     * 与命令层 `applyVisibilityAction` 共用同一套补丁与状态更新；差别只在
     * “操作对象”来自传入的 id，而不是当前选择——右键一个未选中的对象时，
     * 不应先改选择再执行（那会污染用户的多选集合）。
     */
    async function applyVisibilityTo(kind, ids) {
      const state = geoSession.getState()
      const targets = Array.isArray(ids)
        ? ids.filter((id) => typeof id === 'string' && id !== '')
        : []
      let patches = []
      if (kind === 'hide') {
        patches = hidePatches(state.document, targets)
      } else if (kind === 'isolate') {
        patches = isolatePatches(state.document, targets)
      } else if (kind === 'show-all') {
        patches = showAllPatches(state.document)
      } else {
        patches = showSelectedPatches(state.document, visibilityState.get().lastHiddenIds)
      }
      if (patches.length === 0) {
        const message =
          kind === 'show-selected'
            ? '最近隐藏的对象已不存在或已经显示。'
            : kind === 'show-all'
              ? '当前没有隐藏的对象。'
              : '没有需要变更可见性的对象。'
        notify(message, 'info')
        return { ok: true, count: 0, ids: [], message }
      }
      const result = await geoSession.updateBatch(patches)
      if (!result.ok) return result
      const hiddenIds = patches
        .filter((entry) => entry.patch?.style?.visible === false)
        .map((entry) => entry.id)
      let message = ''
      if (kind === 'hide') {
        visibilityState.set({ isolate: null, lastHiddenIds: hiddenIds })
        message = `已隐藏 ${hiddenIds.length} 个对象（一条 undo）；「显示选中」可恢复。`
      } else if (kind === 'isolate') {
        visibilityState.set({
          isolate: { active: true, count: targets.length },
          lastHiddenIds: hiddenIds,
        })
        message = `已隔离 ${targets.length} 个对象：其余 ${hiddenIds.length} 个对象已隐藏（一条 undo）。`
      } else if (kind === 'show-all') {
        visibilityState.reset()
        message = `已显示全部 ${patches.length} 个对象（一条 undo）。`
      } else {
        visibilityState.reset()
        message = `已显示最近隐藏的 ${patches.length} 个对象（一条 undo）。`
      }
      notify(message, 'info')
      return { ok: true, count: patches.length, ids: patches.map((entry) => entry.id), message }
    }

    async function applyVisibilityAction(kind) {
      const state = geoSession.getState()
      const selected = Array.isArray(state.selectedIds) ? state.selectedIds : []
      return applyVisibilityTo(kind, selected)
    }

    /**
     * 网格子对象命令会话（P240）：在 dock 里给「顶点/边/面」可点击选项。
     *
     * 为什么用 `setPrompt` 而不是每条档位一个 Ribbon 按钮：三档是**同一条命令**
     * 的参数（`mesh.select-mode vertex|edge|face`），命令会话把当前模式和可选项
     * 放在提示行里，用户点选项 → 写入命令 → 回车执行，与 P199 的
     * `cplane top` 同一套心智；M1 Weld/清理可以继续往这条会话里加参数。
     */
    let meshSelectModePromptActive = false

    function hideMeshSelectModePrompt() {
      if (!meshSelectModePromptActive) return
      meshSelectModePromptActive = false
      commandDock?.clearPrompt?.()
    }

    function showMeshSelectModePrompt() {
      if (commandDock === null) return null
      const snapshot = subSelection.snapshot()
      const current = MESH_SUB_MODE_LABELS[snapshot.subMode] ?? t('cad3d.commandoptions.face')
      meshSelectModePromptActive = true
      commandDock.setPrompt({
        text: `网格子对象模式：${current}（v / e / f 或点选项，Enter 执行；Esc 清空选择）`,
        options: MESH_SUB_MODES.map((mode) => ({
          label: MESH_SUB_MODE_LABELS[mode],
          value: `mesh.select-mode ${mode}`,
          title: `切换到${MESH_SUB_MODE_LABELS[mode]}子对象（单击拾取，Ctrl/⌘ 切换，Shift 追加）`,
          active: snapshot.subMode === mode,
        })),
      })
      return commandDock.prompt()
    }

    /**
     * 设置网格子对象档位：同时打开子对象模式（命令语义是“进入该档位”）。
     * 切档会清空旧档位的子选择（三种高亮混在一起没有意义）。
     */
    function setMeshSubMode(mode) {
      const normalized = normalizeSubMode(mode)
      if (normalized === null) {
        const message = `未知的网格子对象模式：${String(mode)}；可选 vertex / edge / face。`
        notify(message, 'warn')
        return { ok: false, message, subMode: subSelection.snapshot().subMode }
      }
      subSelection.setMode(true)
      const next = subSelection.setSubMode(normalized)
      showMeshSelectModePrompt()
      const label = MESH_SUB_MODE_LABELS[normalized]
      notify(
        t('cad3d.index.mesh-sub-object-mode-p0-click-the-mesh-to-pick', { p0: label, p1: label }) +
          t('cad3d.index.window-select-for-bulk-selection-esc-clears'),
        'info',
      )
      return { ok: true, subMode: normalized, ...next }
    }

    /**
     * 面板点击「边界边 / 非流形边」：让视口高亮这些边（只读，不改几何/选择）。
     *
     * 没有对应边时给出可读提示（闭合网格没有边界边、正常网格没有非流形边），
     * 不把一次“无高亮”伪装成成功。
     */
    function highlightMeshEdges(objectId, kind) {
      const edgeKind = kind === 'nonManifold' ? 'nonManifold' : 'boundary'
      const label = edgeKind === 'nonManifold' ? t('cad3d.panel.non-manifold-edges') : t('cad3d.panel.boundary-edges')
      if (geoOverlay === null || typeof geoOverlay.setMeshEdgeHighlight !== 'function') {
        return { ok: false, message: '三维视口尚未就绪，无法高亮网格边。' }
      }
      const info = geoOverlay.setMeshEdgeHighlight({ objectId, kind: edgeKind })
      if (!info.highlighted) {
        const message =
          `网格 ${String(objectId)} 没有${label}可高亮` +
          (edgeKind === 'boundary' ? '（闭合网格没有边界边）。' : '。')
        notify(message, 'warn')
        return { ok: false, message, ...info }
      }
      notify(t('cad3d.index.highlighted-p1-p2-on-mesh-p0-read-only', { p0: objectId, p1: info.edgeCount, p2: label }), 'info')
      return { ok: true, ...info }
    }

    /* ────────── P246/M1 网格编辑命令会话：预览 → 应用 / 取消 ────────── */

    /**
     * 编辑命令族 → 内核操作。`mesh.boundary` 不在表里（只读，单独入口）。
     */
    const MESH_EDIT_FAMILY = Object.freeze({
      'mesh.weld': 'weld',
      'mesh.unweld': 'unweld',
      'mesh.cleanup': 'cleanup',
      'mesh.normals': 'normals',
      'mesh.fillholes': 'fillHoles',
      // M2/P248：减面 / 平滑 / 重建走同一条"预览 → 应用"通道。
      'mesh.reduce': 'simplify',
      'mesh.smooth': 'smooth',
      'mesh.rebuild': 'remesh',
      // P288：四边重网格，契约是目标边长；目标面数只作对照提示。
      'mesh.quadremesh': 'quadremesh',
    })

    let meshEditPromptActive = false

    /** 找本次编辑的目标网格：优先子对象选择所在的唯一对象，否则唯一选中的网格。 */
    function meshEditObjectId() {
      const snapshot = subSelection.snapshot()
      const selections = Array.isArray(snapshot.selections) ? snapshot.selections : []
      const ids = []
      for (const selection of selections) {
        const objectId = selection?.objectId
        if (typeof objectId === 'string' && objectId !== '' && !ids.includes(objectId)) {
          ids.push(objectId)
        }
      }
      if (ids.length > 1) {
        return { error: '一次只能编辑一个网格对象（当前子选择跨了多个对象）。' }
      }
      if (ids.length === 1) return { objectId: ids[0] }
      const meshes = selectedMeshObjects(geoSession.getState())
      if (meshes.length === 0) {
        return { error: '先选中 1 个网格对象（或进入边子对象模式选边）。' }
      }
      if (meshes.length > 1) return { error: '一次只能编辑一个网格对象。' }
      return { objectId: meshes[0].id }
    }

    /** 当前子选择里属于 `objectId` 的边（顶点下标对），供按选中边拆分。 */
    function meshEditSelectedEdges(objectId) {
      const target = collectMeshEditTarget(subSelection.snapshot().selections)
      const edges = []
      for (const edge of target.edges) {
        if (edge.objectId !== objectId) continue
        if (Number.isInteger(edge.vertexA) && Number.isInteger(edge.vertexB)) {
          edges.push([edge.vertexA, edge.vertexB])
        }
      }
      return edges
    }

    function hideMeshEditPrompt() {
      if (!meshEditPromptActive) return
      meshEditPromptActive = false
      commandDock?.clearPrompt?.()
    }

    /** 编辑预览的可读摘要（dock 提示 / 通知共用一份文案）。 */
    /** 水密文案：布尔/合并/修剪共用（true = 闭合实体）。 */
    function watertightText(check) {
      if (check === null || typeof check !== 'object') return '水密未知'
      return check.watertight === true
        ? t('cad3d.panel.watertight')
        : `不水密（边界边 ${check.boundaryEdges ?? 0}、非流形边 ${check.nonManifoldEdges ?? 0}）`
    }

    function formatMeshBooleanPreview(result, options) {
      const stats = result.stats ?? {}
      return (
        `网格布尔预览（${stats.op ?? options?.op ?? 'union'}）：` +
        `三角 ${Array.isArray(stats.beforeTriangles) ? stats.beforeTriangles.join(' + ') : '?'} → ` +
        `${stats.afterTriangles ?? '?'}；${watertightText(stats.watertight)}；` +
        `${options?.keepInput === false ? '应用时删除两个输入' : '应用时保留两个输入'}。` +
        '点「应用」写入文档（一条 undo），或「取消」。'
      )
    }

    function formatMeshSplitPreview(result, options) {
      const stats = result.stats ?? {}
      const cap = options?.cap === true ? '封口开' : '封口关'
      const positive = stats.positive ?? null
      const negative = stats.negative ?? null
      return (
        `网格切割预览（切边 ${stats.cutEdges ?? 0}、${cap}）：` +
        `正侧 ${stats.positiveTriangles ?? 0} 三角，负侧 ${stats.negativeTriangles ?? 0} 三角；` +
        `正侧${watertightText(positive)}、负侧${watertightText(negative)}。` +
        '点「应用」创建两个新网格并删除原对象（一条 undo），或「取消」。'
      )
    }

    function formatMeshTrimPreview(result, options) {
      const stats = result.stats ?? {}
      const mode = stats.mode === 'boundary' ? '按边界' : '按平面'
      const keep =
        stats.keepSide === 'inside'
          ? '保留内部'
          : stats.keepSide === 'outside'
            ? '保留外部'
            : stats.keepSide === 'negative'
              ? '保留反向侧'
              : '保留正向侧'
      const cap = options?.cap === true ? '、封口' : ''
      return (
        `网格修剪预览（${mode}，${keep}${cap}）：` +
        `三角 ${stats.beforeTriangles ?? '?'} → ${stats.afterTriangles ?? '?'}` +
        `（丢弃 ${stats.removedTriangles ?? 0}），切口边 ${stats.cutEdges ?? 0}、` +
        `封口环 ${stats.cappedLoops ?? 0}；${watertightText(stats.watertight)}。` +
        '点「应用」替换原对象（一条 undo），或「取消」。'
      )
    }

    function formatMeshJoinPreview(result, options) {
      const stats = result.stats ?? {}
      return (
        `网格合并预览（${stats.inputMeshes ?? 0} 个网格，容差 ` +
        `${Number.isFinite(options?.tolerance) ? `${formatNumber(options.tolerance, 3)} m` : '0'}）：` +
        `三角 ${stats.inputTriangles ?? '?'} → ${stats.outputTriangles ?? '?'}，` +
        `焊接 ${stats.weldedVertices ?? 0} 顶点；${watertightText(stats.watertight)}。` +
        '点「应用」创建合并网格并删除输入（一条 undo），或「取消」。'
      )
    }

    /** 四边重网格质量摘要（预览/应用/通知共用一份口径）。 */
    function formatMeshQuadRemeshDetail(result) {
      const quality = result?.quality ?? {}
      const parts = []
      if (Number.isFinite(quality.targetEdgeLength)) {
        parts.push(`目标边长 ${formatNumber(quality.targetEdgeLength, 4)} m`)
      }
      if (Number.isFinite(quality.faceCount)) {
        parts.push(
          `面 ${quality.faceCount}（四边 ${quality.quadCount ?? 0}、` +
            `三角 ${quality.triangleCount ?? 0}、多边 ${quality.nGonCount ?? 0}）`,
        )
      }
      if (Number.isFinite(quality.quadRatio)) {
        parts.push(`四边覆盖率 ${(quality.quadRatio * 100).toFixed(1)}%`)
      }
      if (
        Number.isFinite(quality.irregularInteriorVertices) &&
        Number.isFinite(quality.interiorVertexCount)
      ) {
        parts.push(
          `奇异点 ${quality.irregularInteriorVertices}/${quality.interiorVertexCount}`,
        )
      }
      if (Number.isFinite(quality.boundaryEdges)) parts.push(`边界边 ${quality.boundaryEdges}`)
      if (Number.isFinite(quality.volumeError)) {
        parts.push(`体积偏差 ${(quality.volumeError * 100).toFixed(2)}%`)
      }
      if (Number.isFinite(quality.areaError)) {
        parts.push(`面积偏差 ${(quality.areaError * 100).toFixed(2)}%`)
      }
      if (Number.isFinite(quality.elapsedMs)) {
        parts.push(`耗时 ${Math.round(quality.elapsedMs)} ms`)
      }
      return parts.join('，')
    }

    function formatMeshEditPreview(op, result, options) {
      if (op === 'boolean') return formatMeshBooleanPreview(result, options)
      if (op === 'split') return formatMeshSplitPreview(result, options)
      if (op === 'trim') return formatMeshTrimPreview(result, options)
      if (op === 'join') return formatMeshJoinPreview(result, options)
      const label = MESH_EDIT_LABELS[op] ?? op
      if (op === 'quadremesh') {
        const detail = formatMeshQuadRemeshDetail(result)
        const warnings = Array.isArray(result?.warnings) ? result.warnings : []
        const warningText =
          warnings.length === 0
            ? ''
            : `；质量提示 1/${warnings.length}：${warnings[0]}`
        return (
          `四边重网格预览：${detail}${warningText}。` +
          '点「应用」写入文档（一条 undo，保留四边拓扑元数据），或「取消」。'
        )
      }
      const stats = result.stats ?? {}
      const details = []
      if (op === 'weld') {
        const angle = Number.isFinite(options?.angleDeg) ? `${options.angleDeg}°` : '180°'
        details.push(`角度 ${angle}，焊接 ${stats.weldedVertices ?? 0} 顶点`)
      } else if (op === 'unweld') {
        details.push(`拆分 ${stats.unweldedVertices ?? 0} 顶点`)
      } else if (op === 'cleanup') {
        details.push(
          `删除 ${stats.removedTriangles ?? 0} 三角（重复 ${stats.duplicateTriangles ?? 0}）、` +
            `孤立顶点 ${stats.removedVertices ?? 0}`,
        )
      } else if (op === 'normals') {
        details.push(`翻转 ${stats.flippedTriangles ?? 0} 三角`)
      } else if (op === 'fillHoles') {
        details.push(
          `补 ${stats.filledHoles ?? 0} 洞（+${stats.addedTriangles ?? 0} 三角` +
            `${(stats.skippedHoles ?? 0) > 0 ? `，跳过 ${stats.skippedHoles} 环` : ''}）`,
        )
      } else if (op === 'simplify') {
        details.push(formatMeshReduceDetail(result, stats))
      } else if (op === 'smooth') {
        details.push(formatMeshSmoothDetail(stats))
      } else if (op === 'remesh') {
        details.push(formatMeshRebuildDetail(stats))
      }
      const beforeVertex = Number.isFinite(result.beforeVertexCount)
        ? result.beforeVertexCount
        : undefined
      const beforeTriangle = Number.isFinite(result.beforeTriangleCount)
        ? result.beforeTriangleCount
        : undefined
      const vertexText =
        beforeVertex !== undefined
          ? `顶点 ${beforeVertex} → ${result.vertexCount}`
          : `顶点 ${result.vertexCount}`
      const triangleText =
        beforeTriangle !== undefined
          ? `三角 ${beforeTriangle} → ${result.triangleCount}`
          : `三角 ${result.triangleCount}`
      // 边界边/流形只在有数据时播报：减面/重建的 stats 不带边界边，硬写 0 会
      // 把开口网格说成"闭合"；流形优先用 stats，其次用 info（M2 的 ops 带 info）。
      const manifoldValue =
        typeof stats.manifold === 'boolean' ? stats.manifold : result.info?.manifold
      const manifoldText =
        manifoldValue === true ? t('cad3d.panel.manifold') : manifoldValue === false ? t('cad3d.index.non-manifold') : '流形未知'
      const metrics = Number.isFinite(stats.boundaryEdges)
        ? `边界边 ${stats.boundaryEdges}、${manifoldText}`
        : manifoldText
      return (
        `网格${label}预览（${details.join('；')}）：${vertexText}，${triangleText}；` +
        `${metrics}。点「应用」写入文档（一条 undo），或「取消」。`
      )
    }

    function formatMeshEditApplied(result) {
      const label = MESH_EDIT_LABELS[result.op] ?? result.op
      const stats = result.stats ?? {}
      if (result.op === 'boolean') {
        return (
          `已创建网格布尔结果 ${Array.isArray(result.ids) ? result.ids[0] ?? result.id : result.id}：` +
          `三角 ${result.triangleCount ?? 0}；${watertightText(stats.watertight)}；` +
          '输入对象保留（一条 undo，可用 u 撤销）。'
        )
      }
      if (result.op === 'split' || result.op === 'join') {
        return (
          `已应用网格${label}：${Array.isArray(result.ids) ? result.ids.join('、') : result.id}；` +
          `三角 ${result.triangleCount ?? 0}、顶点 ${result.vertexCount ?? 0}；` +
          `${watertightText(stats.watertight)}（一条 undo，可用 u 撤销）。`
        )
      }
      if (result.op === 'trim') {
        return (
          `已应用网格修剪 ${result.id}：三角 ${result.beforeTriangleCount ?? '?'} → ` +
          `${result.triangleCount ?? 0}；${watertightText(stats.watertight)}` +
          '（一条 undo，可用 u 撤销）。'
        )
      }
      if (result.op === 'quadremesh') {
        return (
          `已应用四边重网格 ${result.id}：${formatMeshQuadRemeshDetail(result)}` +
          '（一条 undo，可用 u 撤销）。'
        )
      }
      const details = []
      if (result.op === 'weld') details.push(`焊接 ${stats.weldedVertices ?? 0} 顶点`)
      if (result.op === 'unweld') details.push(`拆分 ${stats.unweldedVertices ?? 0} 顶点`)
      if (result.op === 'cleanup') {
        details.push(`删除 ${stats.removedTriangles ?? 0} 三角、孤立顶点 ${stats.removedVertices ?? 0}`)
      }
      if (result.op === 'normals') details.push(`翻转 ${stats.flippedTriangles ?? 0} 三角`)
      if (result.op === 'fillHoles') {
        details.push(`补 ${stats.filledHoles ?? 0} 洞（+${stats.addedTriangles ?? 0} 三角）`)
      }
      if (result.op === 'simplify') details.push(formatMeshReduceDetail(result, stats))
      if (result.op === 'smooth') details.push(formatMeshSmoothDetail(stats))
      if (result.op === 'remesh') details.push(formatMeshRebuildDetail(stats))
      const boundaryText = Number.isFinite(stats.boundaryEdges)
        ? `、边界边 ${stats.boundaryEdges}`
        : ''
      return (
        `已应用网格${label} ${result.id}：${details.join('；')}；` +
        `顶点 ${result.vertexCount}、三角 ${result.triangleCount}${boundaryText}` +
        '（一条 undo，可用 u 撤销）。'
      )
    }

    /** dock 提示行的可点击参数：点一项写入对应命令文本，回车执行。 */
    function meshEditPromptOptions(op) {
      const apply = { label: t('cad3d.dialog.apply'), value: `mesh.${familyTokenOf(op)} apply` }
      const cancel = { label: t('cad3d.dialog.cancel'), value: `mesh.${familyTokenOf(op)} cancel` }
      if (op === 'quadremesh') {
        return [
          { label: t('cad3d.dialog.apply'), value: 'mesh.quadremesh apply' },
          { label: t('cad3d.dialog.cancel'), value: 'mesh.quadremesh cancel' },
        ]
      }
      if (op === 'weld') {
        return [
          { label: '30°（保硬边）', value: 'mesh.weld angle 30' },
          { label: '90°', value: 'mesh.weld angle 90' },
          { label: '180°（全部合并）', value: 'mesh.weld angle 180' },
          apply,
          cancel,
        ]
      }
      if (op === 'unweld') {
        return [
          { label: '按角度 30°', value: 'mesh.unweld angle 30' },
          { label: '按选中边', value: 'mesh.unweld edges' },
          apply,
          cancel,
        ]
      }
      if (op === 'normals') {
        return [
          { label: t('cad3d.commandoptions.unify-orientation'), value: 'mesh.normals unify' },
          { label: t('cad3d.commandoptions.flip-all'), value: 'mesh.normals flip' },
          apply,
          cancel,
        ]
      }
      if (op === 'fillHoles') {
        return [
          { label: '上限 8', value: 'mesh.fillholes max 8' },
          { label: '上限 32', value: 'mesh.fillholes max 32' },
          { label: '上限 64', value: 'mesh.fillholes max 64' },
          apply,
          cancel,
        ]
      }
      if (op === 'simplify') {
        return [
          { label: '比例 25%', value: 'mesh.reduce ratio 0.25' },
          { label: '比例 50%', value: 'mesh.reduce ratio 0.5' },
          { label: '目标面数 200', value: 'mesh.reduce faces 200' },
          apply,
          cancel,
        ]
      }
      if (op === 'smooth') {
        return [
          { label: 'Laplacian', value: 'mesh.smooth laplacian' },
          { label: 'Taubin（抗收缩）', value: 'mesh.smooth taubin' },
          { label: '迭代 20', value: 'mesh.smooth iterations 20' },
          { label: '边界可动', value: 'mesh.smooth boundary off' },
          apply,
          cancel,
        ]
      }
      if (op === 'remesh') {
        return [
          { label: '按边长 0.25 m', value: 'mesh.rebuild length 0.25' },
          { label: '按面数 500', value: 'mesh.rebuild faces 500' },
          { label: '迭代 5', value: 'mesh.rebuild iterations 5' },
          apply,
          cancel,
        ]
      }
      if (op === 'boolean') {
        return [
          { label: t('cad3d.dialog.union'), value: 'mesh.boolean union' },
          { label: '差集 difference', value: 'mesh.boolean difference' },
          { label: t('cad3d.dialog.intersection'), value: 'mesh.boolean intersection' },
          apply,
          cancel,
        ]
      }
      if (op === 'split') {
        return [
          { label: '封口 on', value: 'mesh.split cap on' },
          { label: '封口 off', value: 'mesh.split cap off' },
          { label: '偏移 0.5 m', value: 'mesh.split offset 0.5' },
          apply,
          cancel,
        ]
      }
      if (op === 'trim') {
        return [
          { label: '保留正向侧', value: 'mesh.trim positive' },
          { label: '保留反向侧', value: 'mesh.trim negative' },
          { label: '封口 on', value: 'mesh.trim cap on' },
          { label: '按边界（内部）', value: 'mesh.trim boundary' },
          apply,
          cancel,
        ]
      }
      if (op === 'join') {
        return [
          { label: '容差 0.001 m', value: 'mesh.join tolerance 0.001' },
          { label: '容差 0.01 m', value: 'mesh.join tolerance 0.01' },
          apply,
          cancel,
        ]
      }
      return [apply, cancel]
    }

    /** 减面摘要：目标面数 + 实际误差（meshoptimizer 的 resultError）。 */
    function formatMeshReduceDetail(result, stats) {
      const before = Number.isFinite(result?.beforeTriangleCount)
        ? result.beforeTriangleCount
        : undefined
      const after = Number.isFinite(result?.triangleCount)
        ? result.triangleCount
        : Number.isFinite(result?.info?.triangleCount)
          ? result.info.triangleCount
          : undefined
      const target = Number.isFinite(stats?.targetTriangles)
        ? `目标 ${stats.targetTriangles} 三角`
        : '目标自动'
      const error = Number.isFinite(stats?.resultError)
        ? `，误差 ${formatNumber(stats.resultError * 100, 2)}%`
        : ''
      const counts =
        before !== undefined && after !== undefined
          ? `三角 ${before} → ${after}`
          : after !== undefined
            ? `三角 ${after}`
            : t('cad3d.panel.done')
      return `减面（${target}${error}）：${counts}`
    }

    /** 平滑摘要：方法/轮数、移动与钉住数、最大位移、体积变化。 */
    function formatMeshSmoothDetail(stats) {
      const method = stats?.method === 'taubin' ? 'Taubin' : 'Laplacian'
      const iterations = Number.isFinite(stats?.iterations) ? stats.iterations : '?'
      const factor = Number.isFinite(stats?.factor) ? formatNumber(stats.factor, 2) : '0.5'
      const moved = Number.isFinite(stats?.movedVertices) ? stats.movedVertices : 0
      const pinnedBoundary = Number.isFinite(stats?.pinnedBoundaryVertices)
        ? stats.pinnedBoundaryVertices
        : 0
      const pinnedFeature = Number.isFinite(stats?.pinnedFeatureVertices)
        ? stats.pinnedFeatureVertices
        : 0
      const displacement = Number.isFinite(stats?.maxDisplacement)
        ? `${formatNumber(stats.maxDisplacement * 1000, 2)} mm`
        : '—'
      const volume =
        Number.isFinite(stats?.volumeBefore) && Number.isFinite(stats?.volumeAfter)
          ? `，体积 ${formatVolume(stats.volumeBefore)} → ${formatVolume(stats.volumeAfter)}`
          : ''
      return (
        `${method} ${iterations} 轮（步长 ${factor}）：移动 ${moved} 顶点，` +
        `钉住边界 ${pinnedBoundary} / 特征 ${pinnedFeature}，最大位移 ${displacement}${volume}`
      )
    }

    /** 重建摘要：目标边长/面数、实际三角数、警告首条。 */
    function formatMeshRebuildDetail(stats) {
      const targetEdge = Number.isFinite(stats?.targetEdgeLength)
        ? `目标边长 ${formatNumber(stats.targetEdgeLength, 3)} m`
        : '目标边长 自动'
      const targetCount = Number.isFinite(stats?.targetTriangleCount)
        ? `（目标 ${stats.targetTriangleCount} 三角）`
        : ''
      const iterations = Number.isFinite(stats?.iterations) ? `，${stats.iterations} 轮` : ''
      const before = Number.isFinite(stats?.beforeTriangles)
        ? stats.beforeTriangles
        : undefined
      const after = Number.isFinite(stats?.afterTriangles) ? stats.afterTriangles : undefined
      const counts =
        before !== undefined && after !== undefined
          ? `，三角 ${before} → ${after}`
          : after !== undefined
            ? `，三角 ${after}`
            : ''
      const warnings = Array.isArray(stats?.warnings) ? stats.warnings : []
      const warningText =
        warnings.length === 0 ? '' : `；警告 1/${warnings.length}：${warnings[0]}`
      return `${targetEdge}${targetCount}${iterations}${counts}${warningText}`
    }

    /** 操作名 → 命令族 token（`fillHoles` → `fillholes`；M2 的 op 名与族名不同）。 */
    function familyTokenOf(op) {
      if (op === 'fillHoles') return 'fillholes'
      if (op === 'simplify') return 'reduce'
      if (op === 'remesh') return 'rebuild'
      return op
    }

    function showMeshEditPrompt(op, result, options) {
      if (commandDock === null) return
      meshEditPromptActive = true
      commandDock.setPrompt({
        text: formatMeshEditPreview(op, result, options),
        options: meshEditPromptOptions(op).map((option) => ({
          ...option,
          title: `执行 ${option.value}`,
        })),
      })
    }

    /** 清掉预览（视口 + 会话 + dock），供取消/Esc/应用后使用。 */
    function clearMeshEditPreview() {
      geoOverlay?.setMeshEditPreview?.(null)
      hideMeshEditPrompt()
      void meshSession.clearEdit()
    }

    /* ─────────────────── M3/P250：切割 / 修剪 / 合并 / 边线 ─────────────────── */

    /**
     * 上一次切割/修剪用的工作平面偏移（米）。
     *
     * 命令选项一次只能带一个（`mesh.split cap on` 不会同时带 offset），所以记住
     * 上一次 offset：用户先 `offset 0.5` 再 `cap on` 时仍在同一个平面上切。
     * 这是纯 UI 记忆，不进文档/undo；换对象不重置（同一工作平面通常连续用）。
     */
    let meshCutOffset = 0

    /** 当前选择里唯一一条闭合多段线 → 边界修剪的折线；没有/多于一条时给原因。 */
    function meshTrimBoundaryOfSelection() {
      const objects = selectedObjects(geoSession.getState())
      const boundaries = objects.filter((object) => {
        const primitive = curvePrimitive(object)
        return primitive?.kind === 'polyline' && primitive.closed === true
      })
      if (boundaries.length !== 1) {
        return {
          error:
            boundaries.length === 0
              ? '按边界修剪需要再选中 1 条闭合多段线（当前选择里没有）。'
              : `按边界修剪只能选 1 条闭合多段线（当前 ${boundaries.length} 条）。`,
        }
      }
      const polyline = boundaries[0]
      const points = Array.isArray(polyline.points) ? polyline.points : []
      const normalized = []
      for (const point of points) {
        if (
          !Array.isArray(point) ||
          point.length !== 3 ||
          !point.every((value) => typeof value === 'number' && Number.isFinite(value))
        ) {
          return { error: `闭合多段线 ${polyline.id} 的坐标不合法，无法作为修剪边界。` }
        }
        normalized.push([point[0], point[1], point[2]])
      }
      if (normalized.length < 3) {
        return { error: `闭合多段线 ${polyline.id} 少于 3 个点，无法作为修剪边界。` }
      }
      return { boundary: { points: normalized, closed: true }, polylineId: polyline.id }
    }

    /** 当前工作平面 + 偏移 → 切割平面（法线正向由 trimPlaneOf 校验）。 */
    function meshCutPlaneOf(offset) {
      if (Number.isFinite(offset)) meshCutOffset = offset
      const plane = trimPlaneOf(activeCPlane, meshCutOffset, 'positive')
      if (plane.ok !== true) return { error: plane.message }
      return {
        plane: { origin: plane.plane.origin, normal: plane.plane.normal },
      }
    }

    /** 预览实体布尔：两个网格 → 内核结果；输入保留，应用只创建结果对象。 */
    async function runMeshBooleanPreview(options = {}) {
      const target = meshEditTargets(2)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const [first, second] = target.ordered
      if (first === undefined || second === undefined) {
        const message = '网格布尔需要恰好 2 个网格。'
        notify(message, 'warn')
        return { ok: false, output: message, close: false, executed: false }
      }
      const op = options.op ?? 'union'
      const keepInput = options.keepInput !== false
      geoOverlay?.setMeshEditPreview?.(null)
      const result = await meshSession.previewBoolean(first.id, second.id, op, {
        keepInput,
      })
      if (result.ok !== true) {
        hideMeshEditPrompt()
        const message = `网格布尔预览失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.({
        objectId: first.id,
        op: 'boolean',
        meshes: result.parts.map((part) => part.mesh),
      })
      showMeshEditPrompt('boolean', result, { op, keepInput })
      const text = formatMeshEditPreview('boolean', result, { op, keepInput })
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 预览平面切割：内核切两半，视口画两份半透明结果。 */
    async function runMeshSplitPreview(options = {}) {
      const target = meshEditObjectId()
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const cutPlane = meshCutPlaneOf(options.offset)
      if (cutPlane.error !== undefined) {
        notify(cutPlane.error, 'warn')
        return { ok: false, output: cutPlane.error, close: false, executed: false }
      }
      const request = { plane: cutPlane.plane }
      if (options.cap === true) request.cap = true
      geoOverlay?.setMeshEditPreview?.(null)
      const result = await meshSession.previewSplit(target.objectId, request)
      if (result.ok !== true) {
        hideMeshEditPrompt()
        const message = `网格切割预览失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.({
        objectId: target.objectId,
        op: 'split',
        meshes: result.parts.map((part) => part.mesh),
      })
      showMeshEditPrompt('split', result, request)
      const text = formatMeshEditPreview('split', result, request)
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 预览修剪：平面模式用工作平面 + keepSide，边界模式用选中闭合多段线。 */
    async function runMeshTrimPreview(options = {}) {
      const target = meshEditObjectId()
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const mode = options.mode === 'boundary' ? 'boundary' : 'plane'
      let request
      if (mode === 'boundary') {
        const boundary = meshTrimBoundaryOfSelection()
        if (boundary.error !== undefined) {
          notify(boundary.error, 'warn')
          return { ok: false, output: boundary.error, close: false, executed: false }
        }
        request = {
          mode: 'boundary',
          boundary: boundary.boundary,
          keepInside: options.keepInside !== false,
        }
      } else {
        const keepSide = options.keepSide === 'negative' ? 'negative' : 'positive'
        if (Number.isFinite(options.offset)) meshCutOffset = options.offset
        const plane = trimPlaneOf(activeCPlane, meshCutOffset, keepSide)
        if (plane.ok !== true) {
          notify(plane.message, 'warn')
          return { ok: false, output: plane.message, close: false, executed: false }
        }
        request = {
          plane: { origin: plane.plane.origin, normal: plane.plane.normal },
          keepSide,
        }
        if (options.cap === true) request.cap = true
      }
      geoOverlay?.setMeshEditPreview?.(null)
      const result = await meshSession.previewTrim(target.objectId, request)
      if (result.ok !== true) {
        hideMeshEditPrompt()
        const message = `网格修剪预览失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.({
        objectId: target.objectId,
        op: 'trim',
        meshes: result.parts.map((part) => part.mesh),
      })
      showMeshEditPrompt('trim', result, request)
      const text = formatMeshEditPreview('trim', result, request)
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 预览合并：≥2 个网格焊接成 1 份；应用时替换全部输入（一条 undo）。 */
    async function runMeshJoinPreview(options = {}) {
      const state = geoSession.getState()
      const reason = meshJoinSelectionReason(state)
      if (reason !== null) {
        notify(reason, 'warn')
        return { ok: false, output: reason, close: false, executed: false }
      }
      const meshes = selectedMeshesInDocumentOrder(state)
      const ids = meshes.map((object) => object.id)
      const request = {}
      if (Number.isFinite(options.tolerance)) request.tolerance = options.tolerance
      geoOverlay?.setMeshEditPreview?.(null)
      const result = await meshSession.previewJoin(ids, request)
      if (result.ok !== true) {
        hideMeshEditPrompt()
        const message = `网格合并预览失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.({
        objectId: ids[0],
        op: 'join',
        meshes: result.parts.map((part) => part.mesh),
      })
      showMeshEditPrompt('join', result, request)
      const text = formatMeshEditPreview('join', result, request)
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 提取边界/特征线并创建多段线（一条 undo）；只读内核操作本身不写文档。 */
    async function runMeshExtractEdges(options = {}) {
      const target = meshEditObjectId()
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const result = await meshSession.extractEdgesToDocument(target.objectId, options)
      if (result.ok !== true) {
        const message = `网格边线提取失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const text =
        `网格边线 ${target.objectId}：${result.boundaryEdges} 条边界边、` +
        `${result.featureEdges} 条特征边，已创建 ${result.created} 条多段线` +
        `（${result.closed} 条闭合；一条 undo）。`
      notify(text, 'info')
      return {
        ok: true,
        output: text,
        close: false,
        executed: true,
        ids: result.ids,
        created: result.created,
      }
    }

    /**
     * 预览一次编辑：先在内核算一遍（不写文档），把统计写进 dock 提示行，
     * 结果网格交给视口画半透明预览。失败零写入并保留原对象。
     */
    async function runMeshEditPreview(op, options = {}) {
      const target = meshEditObjectId()
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      let request = { ...options }
      if (op === 'unweld') {
        const selectedEdges = meshEditSelectedEdges(target.objectId)
        if (request.mode === 'edges' || (request.mode === undefined && selectedEdges.length > 0)) {
          if (selectedEdges.length === 0) {
            const message = '按选中边拆分需要先在边子对象模式里选中至少一条边。'
            notify(message, 'warn')
            return { ok: false, output: message, close: false, executed: false }
          }
          request = { mode: 'edges', edges: selectedEdges }
        }
      }
      if (op === 'normals' && (request.mode !== 'unify' && request.mode !== 'flip')) {
        request = { ...request, mode: 'unify' }
      }
      geoOverlay?.setMeshEditPreview?.(null)
      const result = await meshSession.previewEdit(target.objectId, op, request)
      if (result.ok !== true) {
        hideMeshEditPrompt()
        const message = `网格${MESH_EDIT_LABELS[op] ?? op}预览失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.({
        objectId: target.objectId,
        op,
        mesh: result.mesh,
      })
      showMeshEditPrompt(op, result, request)
      const text = formatMeshEditPreview(op, result, request)
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 应用当前预览：只写一次文档（一条 undo）；预览已过期时拒绝。 */
    async function runMeshEditApply(op) {
      const pending = meshSession.pendingEdit()
      if (pending === null) {
        const message = '没有待应用的网格编辑预览；先运行预览命令（不带参数）。'
        notify(message, 'warn')
        return { ok: false, output: message, close: false, executed: false }
      }
      const result = await meshSession.applyEdit(pending.objectId)
      if (result.ok !== true) {
        const message = `网格${MESH_EDIT_LABELS[op] ?? op}应用失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      geoOverlay?.setMeshEditPreview?.(null)
      hideMeshEditPrompt()
      const text = formatMeshEditApplied(result)
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    async function runMeshEditCancel() {
      await meshSession.clearEdit()
      geoOverlay?.setMeshEditPreview?.(null)
      hideMeshEditPrompt()
      const message = '已取消网格编辑预览（文档未改动）。'
      notify(message, 'info')
      return { ok: true, output: message, close: false, executed: true }
    }

    /** 只读提取边界边/边界环并高亮（复用 P240 的边界高亮通道）。 */
    async function runMeshBoundary() {
      const target = meshEditObjectId()
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const result = await meshSession.boundaryObject(target.objectId)
      if (result.ok !== true) {
        const message = `网格边界提取失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const boundary = result.boundary
      const highlight =
        boundary.boundaryEdges > 0
          ? geoOverlay?.setMeshEdgeHighlight?.({ objectId: target.objectId, kind: 'boundary' })
          : null
      const detail =
        boundary.boundaryEdges > 0
          ? highlight?.highlighted === true
            ? '；已在视口高亮。'
            : '。'
          : '（闭合网格没有边界边）。'
      const text =
        `网格边界 ${target.objectId}：${boundary.boundaryEdges} 条边界边、` +
        `${boundary.loops.length} 个边界环${detail}`
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /* ─────────── P253/M5 网格只读分析：曲率 / 拔模角 / 统计 / 边 / 显示开关 ─────────── */

    /**
     * 最近一次分析结果（验收/调试读；也是"同一对象同类分析再跑一次"的判据）。
     *
     * 分析**只读**：不进文档、不占 undo、不产生新网格；视口覆盖层与面板缓存
     * （`meshSession.getInfo(id).analysis`）各自消费同一份内核结果。
     */
    let meshAnalysisLast = null
    let meshAnalysisPromptActive = false

    /** 拉拔方向 token → 世界方向向量。 */
    const MESH_DRAFT_DIRECTIONS = Object.freeze({
      z: [0, 0, 1],
      '-z': [0, 0, -1],
      x: [1, 0, 0],
      '-x': [-1, 0, 0],
      y: [0, 1, 0],
      '-y': [0, -1, 0],
    })

    /** 方向向量 → 可读 token（通知里回显）。 */
    function meshDraftDirectionLabel(direction) {
      for (const [token, value] of Object.entries(MESH_DRAFT_DIRECTIONS)) {
        if (value[0] === direction[0] && value[1] === direction[1] && value[2] === direction[2]) {
          return token === 'z' ? '+Z' : token === 'x' ? '+X' : token === 'y' ? '+Y' : token.toUpperCase()
        }
      }
      return `(${direction.join(', ')})`
    }

    /** 分析目标：显式 objectId（面板入口）优先，否则沿用"唯一选中网格"规则。 */
    function meshAnalysisTarget(objectId) {
      if (typeof objectId === 'string' && objectId !== '') {
        const document = geoSession.getState().document
        const object = findObject(document, objectId)
        if (object === undefined) return { error: t('cad3d.controlpoints.geometry-object-p0-not-found', { p0: objectId }) }
        if (object.kind !== 'mesh') return { error: `对象 ${objectId} 不是网格。` }
        return { objectId }
      }
      return meshEditObjectId()
    }

    function hideMeshAnalysisPrompt() {
      if (!meshAnalysisPromptActive) return
      meshAnalysisPromptActive = false
      commandDock?.clearPrompt?.()
    }

    /** dock 提示行：分析摘要 + 可点击的切换项（与编辑预览同一套 dock 契约）。 */
    function showMeshAnalysisPrompt(text, options) {
      if (commandDock === null) return
      meshAnalysisPromptActive = true
      commandDock.setPrompt({
        text,
        options: (options ?? []).map((option) => ({
          ...option,
          title: `执行 ${option.value}`,
        })),
      })
    }

    /** 关闭分析覆盖层（文档/选择均不改动）；面板缓存保留供对照。 */
    function clearMeshAnalysisOverlay() {
      geoOverlay?.setMeshAnalysis?.(null)
      hideMeshAnalysisPrompt()
    }

    /** 分析摘要（通知/面板共用口径；数字全部来自内核）。 */
    function formatMeshAnalysisText(analysis) {
      if (analysis.kind === 'curvature') {
        const label = MESH_CURVATURE_LABELS[analysis.curvature] ?? analysis.curvature
        const unit = analysis.curvature === 'mean' ? '1/m' : '1/m²'
        return (
          `网格曲率（${label}，离散近似）：${formatNumber(analysis.min, 4)} … ` +
          `${formatNumber(analysis.max, 4)} ${unit}，均值 ${formatNumber(analysis.mean, 4)}；` +
          `边界顶点 ${analysis.boundaryVertices ?? 0}/${analysis.vertexCount ?? 0}。` +
          '只读覆盖层，文档未改动（再次运行同类命令可刷新，mesh.analysis off 关闭）。'
        )
      }
      if (analysis.kind === 'draft') {
        return (
          `拔模角（拉拔 ${meshDraftDirectionLabel(analysis.direction)}）：` +
          `${formatNumber(analysis.min, 2)}° … ${formatNumber(analysis.max, 2)}°，` +
          `均值 ${formatNumber(analysis.mean, 2)}°；倒扣 ${analysis.undercutFaces ?? 0} 面、` +
          `竖直 ${analysis.verticalFaces ?? 0} 面、水平 ${analysis.horizontalFaces ?? 0} 面。` +
          '只读覆盖层（红=倒扣、橙=拔模不足、绿=可脱模），文档未改动。'
        )
      }
      if (analysis.kind === 'edges') {
        return (
          `网格边分析 ${analysis.objectId ?? ''}：边界边 ${analysis.boundaryEdges ?? 0} 条、` +
          `非流形边 ${analysis.nonManifoldEdges ?? 0} 条（只读高亮，文档未改动）。`
        )
      }
      const parts = []
      parts.push(`体积 ${formatVolume(analysis.absVolume)}`)
      parts.push(t('cad3d.controlpoints.area-p0', { p0: formatArea(analysis.area) }))
      if (analysis.volume < 0) parts.push('有向体积为负（朝内）')
      const centroid = analysis.massProperties?.centroid ?? analysis.areaCentroid
      if (Array.isArray(centroid)) {
        parts.push(`质心 (${centroid.map((value) => formatNumber(value, 4)).join(', ')}) m`)
      }
      const inertia = analysis.massProperties?.inertia
      if (inertia !== null && inertia !== undefined) {
        parts.push(
          `惯性矩 Ixx=${formatNumber(inertia.xx, 4)}、Iyy=${formatNumber(inertia.yy, 4)}、` +
            `Izz=${formatNumber(inertia.zz, 4)} kg·m²（密度 1）`,
        )
      }
      const warnings = Array.isArray(analysis.warnings) ? analysis.warnings : []
      const warningText = warnings.length === 0 ? '' : `；提示：${warnings[0]}`
      return `网格统计 ${analysis.objectId ?? ''}：${parts.join('，')}${warningText}。只读，文档未改动。`
    }

    /** 分析族的可点击参数：切换曲率种类 / 统计 / 边显示 / 关闭。 */
    function meshAnalysisPromptOptions(kind) {
      const off = { label: '关闭分析', value: 'mesh.analysis off' }
      if (kind === 'curvature') {
        return [
          { label: '高斯曲率', value: 'mesh.curvature gaussian' },
          { label: '平均曲率', value: 'mesh.curvature mean' },
          { label: t('cad3d.panel.mesh-statistics'), value: 'mesh.stats run' },
          { label: '显示边', value: 'mesh.analysis edges' },
          off,
        ]
      }
      if (kind === 'draft') {
        return [
          { label: '拉拔 +Z', value: 'mesh.draft z' },
          { label: '拉拔 +X', value: 'mesh.draft x' },
          { label: '拉拔 +Y', value: 'mesh.draft y' },
          { label: t('cad3d.panel.mesh-statistics'), value: 'mesh.stats run' },
          off,
        ]
      }
      if (kind === 'edges') {
        return [
          { label: '全部边', value: 'mesh.analysis edges' },
          { label: '仅边界边', value: 'mesh.analysis boundary' },
          { label: '仅非流形边', value: 'mesh.analysis nonmanifold' },
          off,
        ]
      }
      return [
        { label: '重新统计', value: 'mesh.stats run' },
        { label: '不含惯性矩', value: 'mesh.stats inertia off' },
        { label: t('cad3d.command.geo.mesh-curvature.title'), value: 'mesh.curvature gaussian' },
        off,
      ]
    }

    function rememberMeshAnalysis(kind, objectId, analysis) {
      meshAnalysisLast = {
        kind,
        objectId,
        at: Date.now(),
        analysis,
      }
    }

    /** 曲率分析（只读）：高斯/平均；结果进视口覆盖层与面板缓存。 */
    async function runMeshCurvatureAnalysis(options = {}) {
      const target = meshAnalysisTarget(options.objectId)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const curvature = options.curvature === 'mean' ? 'mean' : 'gaussian'
      const result = await meshSession.analyzeObject(target.objectId, {
        kind: 'curvature',
        curvature,
      })
      if (result.ok !== true) {
        const message = `网格曲率分析失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const analysis = result.analysis
      geoOverlay?.setMeshAnalysis?.({
        objectId: target.objectId,
        mode: 'curvature',
        curvature: analysis.curvature,
        values: analysis.values,
        min: analysis.min,
        max: analysis.max,
      })
      rememberMeshAnalysis('curvature', target.objectId, analysis)
      const text = formatMeshAnalysisText(analysis)
      showMeshAnalysisPrompt(text, meshAnalysisPromptOptions('curvature'))
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 拔模角分析（只读）：拉拔方向 + 逐面上色。 */
    async function runMeshDraftAnalysis(options = {}) {
      const target = meshAnalysisTarget(options.objectId)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const token = typeof options.direction === 'string' ? options.direction : 'z'
      const direction = MESH_DRAFT_DIRECTIONS[token] ?? MESH_DRAFT_DIRECTIONS.z
      const request = { kind: 'draft', direction }
      if (Number.isFinite(options.toleranceDeg)) request.toleranceDeg = options.toleranceDeg
      const result = await meshSession.analyzeObject(target.objectId, request)
      if (result.ok !== true) {
        const message = `网格拔模角分析失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const analysis = result.analysis
      geoOverlay?.setMeshAnalysis?.({
        objectId: target.objectId,
        mode: 'draft',
        direction: analysis.direction,
        values: analysis.values,
        min: analysis.min,
        max: analysis.max,
      })
      rememberMeshAnalysis('draft', target.objectId, analysis)
      const text = formatMeshAnalysisText(analysis)
      showMeshAnalysisPrompt(text, meshAnalysisPromptOptions('draft'))
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 网格统计（只读）：体积/面积/质心/惯性矩，不画覆盖层。 */
    async function runMeshStatistics(options = {}) {
      const target = meshAnalysisTarget(options.objectId)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const includeInertia = options.includeInertia !== false
      const result = await meshSession.analyzeObject(target.objectId, {
        kind: 'statistics',
        includeInertia,
      })
      if (result.ok !== true) {
        const message = `网格统计失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const analysis = { ...result.analysis, objectId: target.objectId }
      rememberMeshAnalysis('statistics', target.objectId, analysis)
      const text = formatMeshAnalysisText(analysis)
      showMeshAnalysisPrompt(text, meshAnalysisPromptOptions('statistics'))
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 边界/非流形边分析（只读）：视口高亮，两者可分开展示。 */
    async function runMeshEdgeAnalysis(options = {}) {
      const target = meshAnalysisTarget(options.objectId)
      if (target.error !== undefined) {
        notify(target.error, 'warn')
        return { ok: false, output: target.error, close: false, executed: false }
      }
      const result = await meshSession.analyzeObject(target.objectId, { kind: 'edges' })
      if (result.ok !== true) {
        const message = `网格边分析失败：${result.message}`
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      const analysis = { ...result.analysis, objectId: target.objectId }
      const mode = options.mode === 'boundary' || options.mode === 'nonmanifold' ? options.mode : 'edges'
      geoOverlay?.setMeshAnalysis?.({
        objectId: target.objectId,
        mode: 'edges',
        boundaryEdges: analysis.boundaryEdges,
        nonManifoldEdges: analysis.nonManifoldEdges,
        boundary: mode !== 'nonmanifold',
        nonManifold: mode !== 'boundary',
      })
      rememberMeshAnalysis('edges', target.objectId, analysis)
      const text = formatMeshAnalysisText(analysis)
      showMeshAnalysisPrompt(text, meshAnalysisPromptOptions('edges'))
      notify(text, 'info')
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 关闭分析覆盖层（只清显示，文档与面板缓存不变）。 */
    async function runMeshAnalysisOff() {
      clearMeshAnalysisOverlay()
      const message = '已关闭网格分析覆盖层（文档未改动）。'
      notify(message, 'info')
      return { ok: true, output: message, close: false, executed: true }
    }

    /**
     * 网格显示开关（背面/线框/平滑/法向）：只改材质与覆盖层，绝不写文档。
     *
     * 法向覆盖层作用于当前选中的网格；其余三项作用于所有文档网格面。
     */
    async function runMeshDisplayToggle(option, enabled, objectId) {
      const target = meshAnalysisTarget(objectId)
      const targetId = target.error !== undefined ? undefined : target.objectId
      const patch = {}
      patch[option] = enabled
      view?.requestRender?.()
      const info = geoOverlay?.setMeshDisplayOptions?.(patch, targetId)
      const label =
        option === 'normals'
          ? t('cad3d.panel.normal')
          : option === 'backface'
            ? '背面'
            : option === 'wireframe'
              ? t('cad3d.commandoptions.wireframe')
              : '平滑着色'
      const state = enabled ? t('cad3d.panel.on') : t('cad3d.panel.off')
      let detail = ''
      if (option === 'normals' && info?.normals !== undefined) {
        detail = `（${info.normals.segmentCount ?? 0} 条法向线）`
      }
      const text = `网格显示：${label} ${state}${detail}。只读显示开关，文档未改动。`
      notify(text, 'info')
      showMeshDisplayPrompt()
      return { ok: true, output: text, close: false, executed: true }
    }

    /** 显示开关的 dock 提示行（一次列全四个开关的当前状态）。 */
    function showMeshDisplayPrompt() {
      const info = geoOverlay?.meshDisplayInfo?.() ?? {}
      const normals = info.normals?.enabled === true ? t('cad3d.panel.on') : t('cad3d.panel.off')
      const backface = info.backface?.enabled === true ? t('cad3d.panel.on') : t('cad3d.panel.off')
      const wireframe = info.wireframe?.enabled === true ? t('cad3d.panel.on') : t('cad3d.panel.off')
      const smooth = info.smooth?.enabled === true ? t('cad3d.panel.on') : t('cad3d.panel.off')
      const text =
        `网格显示：法向 ${normals}、背面 ${backface}、线框 ${wireframe}、平滑着色 ${smooth}。` +
        '点击选项切换；只影响显示，不写文档。'
      showMeshAnalysisPrompt(text, [
        { label: `法向 ${normals === t('cad3d.panel.on') ? t('cad3d.panel.off') : t('cad3d.panel.on')}`, value: `mesh.display normals ${normals === t('cad3d.panel.on') ? 'off' : 'on'}` },
        { label: `背面 ${backface === t('cad3d.panel.on') ? t('cad3d.panel.off') : t('cad3d.panel.on')}`, value: `mesh.display backface ${backface === t('cad3d.panel.on') ? 'off' : 'on'}` },
        { label: `线框 ${wireframe === t('cad3d.panel.on') ? t('cad3d.panel.off') : t('cad3d.panel.on')}`, value: `mesh.display wireframe ${wireframe === t('cad3d.panel.on') ? 'off' : 'on'}` },
        { label: `平滑 ${smooth === t('cad3d.panel.on') ? t('cad3d.panel.off') : t('cad3d.panel.on')}`, value: `mesh.display smooth ${smooth === t('cad3d.panel.on') ? 'off' : 'on'}` },
      ])
      return text
    }

    /** 分析族选项 → 执行：只读命令统一走上面几个入口。 */
    function executeMeshAnalysisOption(parsed) {
      if (parsed.family === 'mesh.curvature') {
        if (parsed.action === 'off') {
          return { ok: true, output: '关闭曲率分析…', close: false, executed: true, pending: runMeshAnalysisOff() }
        }
        const curvature = parsed.action === 'mean' ? 'mean' : 'gaussian'
        return {
          ok: true,
          output: `网格曲率分析（${curvature === 'mean' ? t('cad3d.panel.mean') : t('cad3d.panel.gaussian')}）…`,
          close: false,
          executed: true,
          pending: runMeshCurvatureAnalysis({ curvature }),
        }
      }
      if (parsed.family === 'mesh.draft') {
        if (parsed.action === 'off') {
          return { ok: true, output: '关闭拔模角分析…', close: false, executed: true, pending: runMeshAnalysisOff() }
        }
        const direction = MESH_DRAFT_DIRECTIONS[parsed.action] === undefined ? 'z' : parsed.action
        return {
          ok: true,
          output: `网格拔模角分析（拉拔 ${meshDraftDirectionLabel(MESH_DRAFT_DIRECTIONS[direction])}）…`,
          close: false,
          executed: true,
          pending: runMeshDraftAnalysis({ direction }),
        }
      }
      if (parsed.family === 'mesh.stats') {
        if (parsed.action === 'inertia') {
          const includeInertia = parsed.values.includeInertia !== false
          return {
            ok: true,
            output: `网格统计（${includeInertia ? '含' : '不含'}惯性矩）…`,
            close: false,
            executed: true,
            pending: runMeshStatistics({ includeInertia }),
          }
        }
        return {
          ok: true,
          output: '网格统计…',
          close: false,
          executed: true,
          pending: runMeshStatistics({}),
        }
      }
      if (parsed.family === 'mesh.analysis') {
        if (parsed.action === 'off') {
          return { ok: true, output: '关闭边分析…', close: false, executed: true, pending: runMeshAnalysisOff() }
        }
        const mode =
          parsed.action === 'boundary'
            ? 'boundary'
            : parsed.action === 'nonmanifold'
              ? 'nonmanifold'
              : 'edges'
        return {
          ok: true,
          output: '网格边分析…',
          close: false,
          executed: true,
          pending: runMeshEdgeAnalysis({ mode }),
        }
      }
      // mesh.display
      if (parsed.action === 'status') {
        const text = showMeshDisplayPrompt()
        return { ok: true, output: text, close: false, executed: true }
      }
      const option = ['normals', 'backface', 'wireframe', 'smooth'].includes(parsed.action)
        ? parsed.action
        : 'normals'
      const enabled = parsed.values.enabled !== false
      return {
        ok: true,
        output: `网格显示：${option} ${enabled ? 'on' : 'off'}…`,
        close: false,
        executed: true,
        pending: runMeshDisplayToggle(option, enabled),
      }
    }

    /** 选项族 → 执行：preview/apply/cancel 与参数设置都落回同一组函数。 */
    function executeMeshEditOption(parsed) {
      const op = MESH_EDIT_FAMILY[parsed.family]
      if (typeof op !== 'string') return commandError(`未知网格编辑命令「${parsed.family}」。`)
      const label = MESH_EDIT_LABELS[op] ?? op
      if (parsed.action === 'prompt') {
        const promptKind =
          op === 'fillHoles' ? 'fillHoles' : op === 'simplify' ? 'simplify' : op
        const started = meshPromptSession.start(promptKind)
        if (started.ok !== true) return commandError(started.message ?? `网格${label}启动失败。`)
        return {
          ok: true,
          output: `网格${label}：命令行逐步提示（Enter 默认，Esc 取消）。`,
          close: false,
          executed: true,
        }
      }
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格编辑预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: `应用网格${label}…`,
          close: false,
          executed: true,
          pending: runMeshEditApply(op),
        }
      }
      const options = {}
      if (parsed.action === 'angle') options.angleDeg = parsed.values.angleDeg
      if (parsed.action === 'max') options.maxBoundaryEdges = parsed.values.maxBoundaryEdges
      if (parsed.action === 'unify' || parsed.action === 'flip') options.mode = parsed.action
      if (parsed.action === 'edges') options.mode = 'edges'
      if (parsed.action === 'ratio') options.targetRatio = parsed.values.targetRatio
      if (parsed.action === 'percent') options.targetRatio = parsed.values.percent / 100
      if (parsed.action === 'faces') options.targetTriangleCount = parsed.values.targetTriangleCount
      if (parsed.action === 'length') options.targetEdgeLength = parsed.values.targetEdgeLength
      if (parsed.action === 'edge') options.targetEdgeLength = parsed.values.targetEdgeLength
      if (parsed.action === 'hint') options.targetQuadCount = parsed.values.targetQuadCount
      if (parsed.action === 'iterations') options.iterations = parsed.values.iterations
      if (parsed.action === 'factor') options.factor = parsed.values.factor
      if (parsed.action === 'laplacian' || parsed.action === 'taubin') {
        options.method = parsed.action
      }
      if (parsed.action === 'boundary') {
        options.preserveBoundary = parsed.values.preserveBoundary
      }
      if (parsed.action === 'features') {
        options.preserveFeatures = parsed.values.preserveFeatures
      }
      return {
        ok: true,
        output: `网格${label}预览…`,
        close: false,
        executed: true,
        pending: runMeshEditPreview(op, options),
      }
    }

    function executeMeshBooleanOption(parsed) {
      if (parsed.action === 'prompt') {
        const started = meshPromptSession.start('boolean')
        if (started.ok !== true) return commandError(started.message ?? '网格布尔启动失败。')
        return {
          ok: true,
          output: '网格布尔：命令行逐步提示（Enter 默认，Esc 取消）。',
          close: false,
          executed: true,
        }
      }
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格布尔预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: '应用网格布尔…',
          close: false,
          executed: true,
          pending: runMeshEditApply('boolean'),
        }
      }
      const op = ['union', 'difference', 'intersection'].includes(parsed.action)
        ? parsed.action
        : 'union'
      const options = { op }
      if (parsed.action === 'keep') options.keepInput = parsed.values.keepInput
      return {
        ok: true,
        output: '网格布尔预览…',
        close: false,
        executed: true,
        pending: runMeshBooleanPreview(options),
      }
    }

    /** P297：修复命令行的 preview/apply/cancel 与三个开关。 */
    function executeMeshRepairOption(parsed) {
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格修复预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: '应用网格修复…',
          close: false,
          executed: true,
          pending: runMeshEditApply('repair'),
        }
      }
      const values = {}
      if (parsed.action === 'weld') values.weld = parsed.values.weld
      if (parsed.action === 'degenerate') values.removeDegenerate = parsed.values.removeDegenerate
      if (parsed.action === 'normals') values.unifyNormals = parsed.values.unifyNormals
      const started = meshPromptSession.start('repair', {
        values,
        skipSteps: Object.keys(values).length > 0,
      })
      if (started.ok !== true) return commandError(started.message ?? '网格修复启动失败。')
      return {
        ok: true,
        output: '网格修复预览…',
        close: false,
        executed: true,
      }
    }

    /** P297：导入命令行。路径在浏览器里不可读，明确拒绝并指向文件选择。 */
    function executeMeshImportOption(parsed) {
      if (parsed.action === 'path') {
        return commandError(
          `浏览器不能按本地路径读取文件（收到「${parsed.values.path}」）；` +
            '请用「导入网格」命令按 Enter 打开文件选择（格式按扩展名，或用 format 指定）。',
        )
      }
      const values = {}
      if (parsed.action === 'format') values.format = parsed.values.format
      const started = meshPromptSession.start('import', {
        values,
        skipSteps: parsed.action === 'format',
      })
      if (started.ok !== true) return commandError(started.message ?? '导入网格启动失败。')
      return {
        ok: true,
        output:
          parsed.action === 'format'
            ? '导入网格：Enter 选择文件，Esc 取消。'
            : '导入网格：先确认格式，Enter 下一步；Esc 取消。',
        close: false,
        executed: true,
      }
    }

    /** P297：导出命令行。path 只覆盖下载文件名（目录由浏览器决定）。 */
    function executeMeshExportOption(parsed) {
      const values = {}
      if (parsed.action === 'format') values.format = parsed.values.format
      if (parsed.action === 'path') {
        const normalized = normalizeMeshExportName(parsed.values.path)
        if (normalized.ok !== true) return commandError(normalized.message)
        values.downloadName = normalized.name
        // 文件名带扩展名时顺手采用它作为格式；扩展名与格式不一致在应用时会拒绝。
        const extension = /\.([a-z0-9]+)$/i.exec(normalized.name)
        if (extension !== null && ['obj', 'stl', 'ply'].includes(extension[1].toLowerCase())) {
          values.format = extension[1].toLowerCase()
        }
      }
      const started = meshPromptSession.start('export', {
        values,
        skipSteps: parsed.action === 'format' || parsed.action === 'path',
      })
      if (started.ok !== true) return commandError(started.message ?? '导出网格启动失败。')
      return {
        ok: true,
        output:
          parsed.action === 'format' || parsed.action === 'path'
            ? '导出网格：Enter 导出并下载，Esc 取消。'
            : '导出网格：先确认格式，Enter 下一步；Esc 取消。',
        close: false,
        executed: true,
      }
    }

    function executeMeshSplitOption(parsed) {
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格切割预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: '应用网格切割…',
          close: false,
          executed: true,
          pending: runMeshEditApply('split'),
        }
      }
      const options = {}
      if (parsed.action === 'offset') options.offset = parsed.values.offset
      if (parsed.action === 'cap') options.cap = parsed.values.cap
      return {
        ok: true,
        output: '网格切割预览…',
        close: false,
        executed: true,
        pending: runMeshSplitPreview(options),
      }
    }

    function executeMeshTrimOption(parsed) {
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格修剪预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: '应用网格修剪…',
          close: false,
          executed: true,
          pending: runMeshEditApply('trim'),
        }
      }
      const options = {}
      if (parsed.action === 'plane') options.mode = 'plane'
      if (parsed.action === 'boundary') options.mode = 'boundary'
      if (parsed.action === 'positive') options.keepSide = 'positive'
      if (parsed.action === 'negative') options.keepSide = 'negative'
      if (parsed.action === 'inside') {
        options.mode = 'boundary'
        options.keepInside = true
      }
      if (parsed.action === 'outside') {
        options.mode = 'boundary'
        options.keepInside = false
      }
      if (parsed.action === 'offset') options.offset = parsed.values.offset
      if (parsed.action === 'cap') options.cap = parsed.values.cap
      return {
        ok: true,
        output: '网格修剪预览…',
        close: false,
        executed: true,
        pending: runMeshTrimPreview(options),
      }
    }

    function executeMeshJoinOption(parsed) {
      if (parsed.action === 'cancel') {
        return {
          ok: true,
          output: '取消网格合并预览…',
          close: false,
          executed: true,
          pending: runMeshEditCancel(),
        }
      }
      if (parsed.action === 'apply') {
        return {
          ok: true,
          output: '应用网格合并…',
          close: false,
          executed: true,
          pending: runMeshEditApply('join'),
        }
      }
      const options = {}
      if (parsed.action === 'tolerance') options.tolerance = parsed.values.tolerance
      return {
        ok: true,
        output: '网格合并预览…',
        close: false,
        executed: true,
        pending: runMeshJoinPreview(options),
      }
    }

    function executeMeshExtractEdgesOption(parsed) {
      const options = {}
      if (parsed.action === 'boundary') options.boundary = true
      if (parsed.action === 'feature') options.feature = true
      if (parsed.action === 'angle') options.angleDeg = parsed.values.angleDeg
      return {
        ok: true,
        output: '提取网格边线…',
        close: false,
        executed: true,
        pending: runMeshExtractEdges(options),
      }
    }

    function executeMeshBoundaryOption() {
      return {
        ok: true,
        output: '提取网格边界边…',
        close: false,
        executed: true,
        pending: runMeshBoundary(),
      }
    }

    /** 选择类命令的动作（P200）：命令表只拿这些函数，不直接碰会话/视口。 */
    const selectActions = {
      filterDialog: () =>
        openSelectFilterDialog(api, { session: geoSession, filters: selectionFilters }),
      byLayer: () => {
        const layerId = selectionFilters.get().layerId
        if (layerId === null) {
          const message = '先在「选择过滤器…」里指定一个图层。'
          notify(message, 'error')
          return { ok: false, message }
        }
        const state = geoSession.getState()
        const ids = applySelectionFilters(selectableObjectIds(state.document))
        geoSession.selectMany(ids)
        const layer = layerRows(state.document).find((row) => row.id === layerId)
        notify(t('cad3d.index.selected-by-layer-p1-objects-on-p0', { p0: layer?.name ?? layerId, p1: ids.length }), 'info')
        return { ok: true, ids, count: ids.length, layerId }
      },
      byType: () => {
        const state = geoSession.getState()
        // 按类型选择只按“类型”这一维：图层过滤器留空，否则用户设了图层后
        // 「按类型选择」会悄悄退化成「按图层 + 类型」，与命令名不符。
        const typeFilters = { types: selectionFilters.get().types, layerId: null }
        const ids = filterIds(state.document, selectableObjectIds(state.document), typeFilters)
        geoSession.selectMany(ids)
        notify(t('cad3d.index.selected-by-type-p0-objects', { p0: ids.length }), 'info')
        return { ok: true, ids, count: ids.length, types: typeFilters.types }
      },
      toggleSubObject: () => {
        const next = subSelection.toggleMode()
        if (next.mode) {
          showMeshSelectModePrompt()
          notify(
            t('cad3d.index.sub-object-mode-enabled-p0', { p0: MESH_SUB_MODE_LABELS[next.subMode] ?? t('cad3d.commandoptions.face') }) +
              t('cad3d.index.click-the-mesh-to-pick-sub-objects-ctrl-toggles'),
            'info',
          )
        } else {
          hideMeshSelectModePrompt()
          notify(t('cad3d.index.sub-object-mode-off'), 'info')
        }
        return { ok: true, ...next }
      },
      meshSelectMode: (mode) => setMeshSubMode(mode),
      meshEdgeHighlight: (objectId, kind) => highlightMeshEdges(objectId, kind),
      hide: () => applyVisibilityAction('hide'),
      isolate: () => applyVisibilityAction('isolate'),
      showAll: () => applyVisibilityAction('show-all'),
      showSelected: () => applyVisibilityAction('show-selected'),
    }

    /** 标准视图：视口按 target（当前取景中心）换观察方向，距离不变。 */
    function setStandardView(name) {
      if (view === null || typeof view.setView !== 'function') {
        return { ok: false, message: '三维视口尚未就绪。' }
      }
      const applied = view.setView(name)
      if (applied === null) return { ok: false, message: `未知的视图：${name}。` }
      notify(t('cad3d.index.switched-to-p0', { p0: STANDARD_VIEW_LABELS[name] }), 'info')
      return { ok: true, view: applied }
    }

    const STANDARD_VIEW_LABELS = Object.freeze({
      top: t('cad3d.command.view.top.title'),
      front: t('cad3d.command.view.front.title'),
      right: t('cad3d.command.view.right.title'),
    })

    const editCommands = createGeoEditCommands({
      getState: () => geoSession.getState(),
      getView: () => view,
      getSnap: () => snapSettings,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: editActions,
    })

    // P210：复制到剪贴板 / 剪切 / 粘贴 / 清空（与「复制…」偏移复制并列，命令 id 不同）。
    const clipboardCommands = createGeoClipboardCommands({
      getState: () => geoSession.getState(),
      hasClipboard: () => clipboardHasContent,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: clipboardActions,
    })

    // P211：镜像… / 阵列…（与移动/旋转/缩放/复制并列；复制模式走剪贴板克隆）。
    const mirrorArrayCommands = createGeoMirrorArrayCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: mirrorArrayActions,
    })

    // P200：选择过滤器 / 按图层·类型选 / 子对象模式 / 隐藏·隔离·显示。
    const selectCommands = createGeoSelectCommands({
      getState: () => geoSession.getState(),
      getFilters: () => selectionFilters.get(),
      isSubObjectMode: () => subSelection.get().mode === true,
      getLastHiddenIds: () => visibilityState.get().lastHiddenIds,
      getView: () => view,
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: selectActions,
    })

    const cplaneCommands = createGeoCPlaneCommands({
      notify,
      isGridEnabled: () => gridEnabled,
      actions: cplaneActions,
    })

    /* ──────────────── 控制点（阶段 A）：模式 + 增删动作 ──────────────── */

    /**
     * 设置控制点模式：只改客户端开关，不写文档；状态栏/面板/视口各自订阅刷新。
     *
     * 关掉模式不清选择：用户可能还要继续移动控制点对应的底层点对象。
     */
    function setControlPointMode(enabled) {
      const next = controlPoints.setEnabled(enabled)
      controlPointStatusHandle?.update?.()
      api.refreshRibbon?.()
      return { ok: true, enabled: next.enabled }
    }

    function controlPointTarget() {
      const state = geoSession.getState()
      if (state.loaded !== true) return { ok: false, reason: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
      if (controlPoints.get().enabled !== true) {
        return { ok: false, reason: '先打开控制点（命令「打开控制点」）。' }
      }
      return controlPointFocus(
        state.document,
        state.selectedIds,
        state.controlPointSelection ?? null,
      )
    }

    /** 当前控制点多选集合（会话快照的副本）。 */
    function controlPointSelectionSet() {
      return geoSession.getControlPointSelectionSet()
    }

    /**
     * 单击控制点：默认覆盖选择；Shift 加选；Ctrl/⌘ 切换（已选则减选）。
     *
     * 只写会话里的独立选中态（不创建 point、不写文档）；曲线/点对象成为对象
     * 选择锚点，控制网、Gumball、面板在会话 emit 后自动重画。
     */
    function handleControlPointPick(point, modifiers = {}) {
      if (point === null || point === undefined) return null
      if (typeof point.curveId !== 'string') return null
      let mode = 'replace'
      if (modifiers.additive === true) mode = 'toggle'
      else if (modifiers.append === true) mode = 'append'
      const selected = geoSession.selectControlPoints(
        [
          {
            curveId: point.curveId,
            groupIndex: point.groupIndex,
            pointIndex: point.pointIndex,
          },
        ],
        { mode },
      )
      controlPointStatusHandle?.update?.()
      return selected.length === 0 ? null : selected[selected.length - 1]
    }

    /** 框选控制点：窗口/交叉结果按 Shift 加选、Ctrl 减选更新集合。 */
    function handleControlPointSetPick(entries, modifiers = {}) {
      if (!Array.isArray(entries) || entries.length === 0) {
        // 框选空区域：覆盖模式下清空控制点选择（Rhino 在空白处框选即取消）。
        if (modifiers.mode === 'replace') {
          geoSession.clearControlPointSelection()
          controlPointStatusHandle?.update?.()
        }
        return []
      }
      const selected = geoSession.selectControlPoints(entries, {
        mode: modifiers.mode ?? 'replace',
      })
      controlPointStatusHandle?.update?.()
      return selected
    }

    /**
     * 拖动控制点松手：纯函数算补丁 → 一次脚本事务（一条 undo）。
     *
     * 拖动中视口只改本地预览坐标，这里才是唯一写文档的入口；取消（Esc）根本
     * 不会调到这里，所以“Esc 取消 = 零写入”。多选时所有点按同一 delta 移动，
     * 补丁按对象合并，跨曲线也仍只有一条 undo。
     */
    async function commitControlPointsDrag(moves) {
      const state = geoSession.getState()
      if (!Array.isArray(moves) || moves.length === 0) {
        return { ok: false, message: '没有可移动的控制点。' }
      }
      const entries = moves.map((move) => ({
        curveId: move.curveId,
        groupIndex: move.groupIndex,
        pointIndex: move.pointIndex,
      }))
      const deltas = []
      for (const move of moves) {
        const resolved = resolveControlPointEntry(state.document, move)
        if (resolved.ok !== true) {
          notify(resolved.reason, 'error')
          return { ok: false, message: resolved.reason }
        }
        deltas.push([
          move.position[0] - resolved.position[0],
          move.position[1] - resolved.position[1],
          move.position[2] - resolved.position[2],
        ])
      }
      const delta = deltas[0]
      const sameDelta = deltas.every(
        (candidate) =>
          Math.abs(candidate[0] - delta[0]) <= 1e-9 &&
          Math.abs(candidate[1] - delta[1]) <= 1e-9 &&
          Math.abs(candidate[2] - delta[2]) <= 1e-9,
      )
      if (!sameDelta) {
        // 多点拖动必须同一 delta；不同 delta 会让预览与提交语义不一致。
        return { ok: false, message: '多点拖动使用了不同位移，已取消本次写入。' }
      }
      return applyControlPointDelta(delta, {
        count: moves.length,
        summary: t('cad3d.index.moved-p0-control-points', { p0: moves.length }),
      })
    }

    /**
     * 应用一个控制点位移（拖拽/方向键/坐标输入共用）：一条脚本事务。
     *
     * @param {number[]} delta 世界坐标增量（米）
     * @param {{count?:number, summary?:string}} [options]
     */
    async function applyControlPointDelta(delta, options = {}) {
      const state = geoSession.getState()
      const entries = state.controlPointSelectionSet
      if (entries.length === 0) {
        return { ok: false, message: t('cad3d.controlpoints.no-control-points-selected') }
      }
      const spec = controlPointMoveSpec(state.document, entries, delta)
      if (spec.ok !== true) {
        notify(spec.reason, 'error')
        return { ok: false, message: spec.reason }
      }
      const result = await geoSession.script([{ op: 'update', patches: spec.patches }])
      if (result.ok !== true) return result
      controlPointStatusHandle?.update?.()
      const count = options.count ?? spec.count
      const deltaText = delta.map((value) => value.toFixed(3)).join(', ')
      notify(
        t('cad3d.index.p0-p1-m-one-undo', { p0: options.summary ?? t('cad3d.index.moved-p0-control-points', { p0: count }), p1: deltaText }),
        'info',
      )
      return {
        ok: true,
        count,
        delta: [...delta],
        patches: spec.patches,
        pointIds: spec.pointIds,
        entries: spec.entries,
      }
    }

    /** 变换选中控制点（Gumball 旋转/缩放/平移与调试 API 共用）。 */
    async function applyControlPointTransform(op, options = {}) {
      const state = geoSession.getState()
      const entries =
        Array.isArray(options.entries) && options.entries.length > 0
          ? normalizeControlPointSelectionSet(state.document, options.entries)
          : state.controlPointSelectionSet
      if (entries.length === 0) {
        return { ok: false, message: t('cad3d.controlpoints.no-control-points-selected') }
      }
      const spec = controlPointTransformSpec(state.document, entries, op)
      if (spec.ok !== true) {
        notify(spec.reason, 'error')
        return { ok: false, message: spec.reason }
      }
      const result = await geoSession.script([{ op: 'update', patches: spec.patches }])
      if (result.ok !== true) return result
      controlPointStatusHandle?.update?.()
      const label =
        op?.kind === 'rotate'
          ? `已旋转 ${spec.count} 个控制点`
          : op?.kind === 'scale'
            ? `已缩放 ${spec.count} 个控制点`
            : t('cad3d.index.moved-p0-control-points', { p0: spec.count })
      notify(t('cad3d.index.p0-one-undo', { p0: label }), 'info')
      return { ok: true, count: spec.count, patches: spec.patches, entries: spec.entries }
    }

    /** Gumball 在网格子对象（顶点/边/面）上的推拉提交（一条 undo）。 */
    async function commitSubObjectTransform(request) {
      const state = geoSession.getState()
      if (state.loaded !== true) return { ok: false, message: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
      const selections = Array.isArray(request?.selections)
        ? request.selections
        : subSelection.snapshot().selections
      if (selections.length === 0) return { ok: false, message: '没有选中的网格子对象。' }
      const byObject = new Map()
      for (const sel of selections) {
        if (typeof sel?.objectId !== 'string') continue
        const list = byObject.get(sel.objectId) ?? []
        list.push(sel)
        byObject.set(sel.objectId, list)
      }
      const updates = []
      for (const [objectId, list] of byObject) {
        const object = findObject(state.document, objectId)
        if (object === undefined) return { ok: false, message: `网格 ${objectId} 已不存在。` }
        const built = polyMeshTransformPatch(object, list, request?.op)
        if (built.ok !== true) {
          notify(built.message, 'error')
          return built
        }
        updates.push({ id: objectId, patch: built.patch })
      }
      if (updates.length === 0) return { ok: false, message: '没有可变换的多边形子对象。' }
      const res = await geoSession.updateBatch(updates)
      if (!res.ok) return res
      notify(t('cad3d.index.transformed-sub-objects-of-p0-meshes-one-undo', { p0: updates.length }), 'info')
      return { ok: true, updated: updates.length }
    }

    /** M2：多边形面挤出（单条 updateBatch / undo）。 */
    async function extrudePolyMeshFacesAction(options = {}) {
      const state = geoSession.getState()
      const target = collectMeshEditTarget(subSelection.snapshot().selections)
      if (target.faces.length === 0) {
        return { ok: false, message: '请先选中至少一个多边形面再挤出。' }
      }
      const updates = []
      for (const objectId of target.objectIds) {
        const object = findObject(state.document, objectId)
        const list = subSelection.snapshot().selections.filter((s) => s.objectId === objectId)
        const built = polyMeshExtrudePatch(object, list, options)
        if (built.ok !== true) return built
        updates.push({ id: objectId, patch: built.patch })
      }
      const res = await geoSession.updateBatch(updates)
      if (!res.ok) return res
      subSelection.clearSelection()
      notify(t('cad3d.index.extruded-the-selected-polygon-faces-one-undo'), 'info')
      return { ok: true, updated: updates.length }
    }

    /** M2：合并相邻多边形面（单条 undo）。 */
    async function mergePolyMeshFacesAction() {
      const state = geoSession.getState()
      const target = collectMeshEditTarget(subSelection.snapshot().selections)
      if (target.objectIds.length !== 1) {
        return { ok: false, message: '合并面需在同一网格上选中至少 2 个相邻面。' }
      }
      const objectId = target.objectIds[0]
      const object = findObject(state.document, objectId)
      const built = polyMeshMergeFacesPatch(object, subSelection.snapshot().selections)
      if (built.ok !== true) return built
      const res = await geoSession.updateBatch([{ id: objectId, patch: built.patch }])
      if (!res.ok) return res
      subSelection.clearSelection()
      notify(t('cad3d.index.merged-polygon-faces-one-undo'), 'info')
      return { ok: true, faceCount: built.stats.faceCount }
    }

    async function joinPolyMeshesAction(objectIds, options = {}) {
      const plan = polyMeshJoinPlan(geoSession.getState().document, objectIds, options)
      if (plan.ok !== true) return plan
      const res = await geoSession.script([
        { op: 'create', object: plan.createPayload },
        { op: 'delete', ids: plan.deleteIds },
      ])
      if (!res.ok) return res
      subSelection.clearSelection()
      notify(t('cad3d.index.merged-p0-polygon-meshes-one-undo', { p0: plan.deleteIds.length }), 'info')
      return { ok: true, stats: plan.stats, ids: res.ids }
    }

    async function explodePolyMeshAction(objectId, options = {}) {
      const object = findObject(geoSession.getState().document, objectId)
      const plan = polyMeshExplodePlan(object, options)
      if (plan.ok !== true) return plan
      const res = await geoSession.script([
        ...plan.createPayloads.map((obj) => ({ op: 'create', object: obj })),
        { op: 'delete', ids: [plan.deleteId] },
      ])
      if (!res.ok) return res
      subSelection.clearSelection()
      notify(t('cad3d.index.exploded-into-p0-polygon-shells-one-undo', { p0: plan.count }), 'info')
      return { ok: true, count: plan.count, ids: res.ids }
    }

    async function weldOrUnweldPolyAction(kind, objectId, options = {}) {
      const object = findObject(geoSession.getState().document, objectId)
      const built =
        kind === 'weld' ? polyMeshWeldPatch(object, options) : polyMeshUnweldPatch(object, options)
      if (built.ok !== true) return built
      const res = await geoSession.updateBatch([{ id: objectId, patch: built.patch }])
      if (!res.ok) return res
      notify(t('cad3d.index.completed-polygon-mesh-p0-one-undo', { p0: kind === 'weld' ? 'Weld' : 'Unweld' }), 'info')
      return { ok: true, stats: built.stats }
    }

    async function runPolyM3PatchAction(kind, objectId, options = {}) {
      const object = findObject(geoSession.getState().document, objectId)
      const built =
        kind === 'splitFace'
          ? polyMeshSplitFacePatch(object, options)
          : kind === 'knifeCut'
            ? polyMeshKnifeCutPatch(object, options)
            : kind === 'loopCut'
              ? polyMeshLoopCutPatch(object, options)
              : polyMeshCollapseEdgePatch(object, options)
      if (built.ok !== true) return built
      const res = await geoSession.updateBatch([{ id: objectId, patch: built.patch }])
      if (!res.ok) return res
      subSelection.clearSelection()
      notify(t('cad3d.index.completed-editing-polygon-mesh-p0-one-undo', { p0: kind }), 'info')
      return { ok: true, stats: built.stats }
    }

    function explodePolyMeshCommandAction() {
      const target = meshEditTargets(1)
      if (target.error !== undefined) return { ok: false, message: target.error }
      return explodePolyMeshAction(target.objects[0].id)
    }

    function splitPolyMeshFaceCommandAction(options = {}) {
      const target = collectMeshEditTarget(subSelection.snapshot().selections)
      if (target.faces.length !== 1) {
        return { ok: false, message: '劈面需恰选中 1 个四边/多边形面。' }
      }
      const faceSel = target.faces[0]
      const object = findObject(geoSession.getState().document, faceSel.objectId)
      let vertices = Array.isArray(options.vertices) ? options.vertices : null
      if (vertices === null) {
        const pickedVerts = target.vertices
          .filter((v) => v.objectId === faceSel.objectId)
          .map((v) => v.vertexIndex)
        if (pickedVerts.length === 2) {
          vertices = pickedVerts
        } else {
          const state = extractPolyMeshState(object)
          const face = state?.faces?.[faceSel.faceIndex]
          if (!Array.isArray(face) || face.length < 4) {
            return { ok: false, message: '三角形面无法自动取对角劈面；请选 4 边及以上面或指定两顶点。' }
          }
          vertices = [face[0], face[Math.floor(face.length / 2)]]
        }
      }
      return runPolyM3PatchAction('splitFace', faceSel.objectId, {
        ...options,
        faceIndex: faceSel.faceIndex,
        vertices,
      })
    }

    function selectedSingleMeshEdge(actionLabel) {
      const target = collectMeshEditTarget(subSelection.snapshot().selections)
      if (target.edges.length !== 1) {
        return { error: `${actionLabel}需恰选中 1 条网格边。` }
      }
      const edgeSel = target.edges[0]
      if (!Number.isInteger(edgeSel.vertexA) || !Number.isInteger(edgeSel.vertexB)) {
        return { error: `${actionLabel}选中的边缺少顶点下标信息。` }
      }
      return { objectId: edgeSel.objectId, edge: [edgeSel.vertexA, edgeSel.vertexB] }
    }

    function loopCutPolyMeshCommandAction(options = {}) {
      const edgeTarget = selectedSingleMeshEdge(t('cad3d.command.geo.mesh-loop-cut.title'))
      if (edgeTarget.error !== undefined) return { ok: false, message: edgeTarget.error }
      return runPolyM3PatchAction('loopCut', edgeTarget.objectId, {
        factor: 0.5,
        ...options,
        edge: edgeTarget.edge,
      })
    }

    function collapseEdgePolyMeshCommandAction(options = {}) {
      const edgeTarget = selectedSingleMeshEdge(t('cad3d.command.geo.mesh-collapse-edge.title'))
      if (edgeTarget.error !== undefined) return { ok: false, message: edgeTarget.error }
      return runPolyM3PatchAction('collapseEdge', edgeTarget.objectId, {
        keepFactor: 0.5,
        ...options,
        edge: edgeTarget.edge,
      })
    }

    /** Gumball 在控制点集合上的提交（视口松手回调）。 */
    function commitControlPointTransform(request) {
      const entries = Array.isArray(request?.entries) ? request.entries : null
      return applyControlPointTransform(request?.op, entries === null ? {} : { entries })
    }

    /**
     * 兼容旧调试入口：单个虚拟控制点直接拖到某个坐标（一次 update）。
     * 新代码走 `commitControlPointsDrag`（多选、跨曲线）。
     */
    async function commitControlPointDrag(point, position) {
      const state = geoSession.getState()
      const spec = controlPointDragSpec(state.document, point?.curveId, point, position)
      if (spec.ok !== true) {
        notify(spec.reason, 'error')
        return { ok: false, message: spec.reason }
      }
      const result = await geoSession.update(spec.curveId, spec.patch)
      if (!result.ok) return result
      geoSession.selectControlPoint(spec.curveId, point.groupIndex, point.pointIndex)
      notify(
        t('cad3d.index.moved-control-point-p0-p1', { p0: spec.curveId, p1: spec.label }) +
          t('cad3d.index.p0-one-undo-2', { p0: spec.position.map((value) => value.toFixed(3)).join(', ') }),
        'info',
      )
      return { ok: true, curveId: spec.curveId, patch: spec.patch, position: spec.position }
    }

    /** 方向键 nudge（沿当前工作平面）；返回 true = 视口应消费该按键。 */
    function nudgeControlPoints(direction, options = {}) {
      if (controlPoints.get().enabled !== true) return false
      if (geoSession.getState().controlPointSelectionSet.length === 0) return false
      const step =
        Number.isFinite(options.step) && options.step > 0
          ? options.step
          : controlPointNudgeStep
      const delta = controlPointNudgeDelta(activeCPlane, direction, step)
      if (delta === null) return false
      void applyControlPointDelta(delta, { summary: `方向键微调 ${step} m` })
      return true
    }

    /** 设置方向键步长（>0 且有限）；非法输入返回 null（不改变当前值）。 */
    function setControlPointNudgeStep(value) {
      const next = parseControlPointNudgeStep(value)
      if (next === null) return null
      controlPointNudgeStep = next
      notify(t('cad3d.index.control-point-nudge-step-p0-m', { p0: next }), 'info')
      return next
    }

    /**
     * 命令行坐标移动控制点：`dx,dy,dz` / `@dx,dy` / `w x,y,z`（绝对世界）。
     *
     * @returns {Promise<{ok:boolean, message?:string, ...}>|{ok:false, message:string}}
     */
    function moveControlPointsInput(text) {
      const state = geoSession.getState()
      if (state.loaded !== true) return { ok: false, message: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
      if (controlPoints.get().enabled !== true) {
        return { ok: false, message: '先打开控制点（命令「打开控制点」）。' }
      }
      const entries = state.controlPointSelectionSet
      if (entries.length === 0) {
        return { ok: false, message: '先选中一个或多个控制点，再输入移动量。' }
      }
      const centroid = controlPointCentroid(state.document, entries)
      if (centroid.ok !== true) return { ok: false, message: centroid.reason }
      const parsed = parseControlPointMoveInput(text, {
        cplane: activeCPlane,
        centroid: centroid.center,
      })
      if (parsed.ok !== true) return { ok: false, message: parsed.reason }
      return applyControlPointDelta(parsed.delta, {
        summary: `已按 ${parsed.text} 移动 ${entries.length} 个控制点`,
      })
    }

    /** 直接按坐标增量移动（调试 API / 命令内部用）。 */
    function moveControlPointsBy(delta) {
      if (!Array.isArray(delta) || delta.length < 3) {
        return { ok: false, message: '移动需要 [dx, dy, dz]（米）。' }
      }
      return applyControlPointDelta([delta[0], delta[1], delta[2]], {
        summary: '已移动控制点',
      })
    }

    /* ── 命令行「移动控制点」输入会话（P292） ── */

    const CONTROL_POINT_MOVE_PROMPT =
      '移动控制点：输入 dx,dy,dz / @dx,dy / w x,y,z（绝对坐标）；Esc 取消'

    function showControlPointMovePrompt(text) {
      commandDock?.setPrompt?.({
        text: typeof text === 'string' && text !== '' ? text : CONTROL_POINT_MOVE_PROMPT,
        options: [],
      })
      commandDock?.focus?.()
    }

    /** 启动移动输入（命令 `cad3d.controlpoints.move`）：零写入，等坐标。 */
    function startControlPointMoveInput() {
      const state = geoSession.getState()
      if (state.loaded !== true) return { ok: false, message: t('cad3d.controlpoints.the-geometry-document-is-not-loaded-yet') }
      if (controlPoints.get().enabled !== true) {
        return { ok: false, message: '先打开控制点（命令「打开控制点」）。' }
      }
      if (state.controlPointSelectionSet.length === 0) {
        return { ok: false, message: '先选中一个或多个控制点，再执行「移动控制点」。' }
      }
      controlPointMovePrompt = { active: true }
      showControlPointMovePrompt()
      notify(
        t('cad3d.index.move-p0-control-points-enter-dx-dy-dz-dx-dy-w-x', { p0: state.controlPointSelectionSet.length }),
        'info',
      )
      return { ok: true, prompt: true, text: CONTROL_POINT_MOVE_PROMPT }
    }

    /** 结束移动输入（成功后清提示；不写文档）。 */
    function endControlPointMovePrompt() {
      if (controlPointMovePrompt === null) return false
      controlPointMovePrompt = null
      commandDock?.clearPrompt?.()
      return true
    }

    /** Esc 取消移动输入：零写入。 */
    function cancelControlPointMovePrompt() {
      if (controlPointMovePrompt === null) return false
      endControlPointMovePrompt()
      notify(t('cad3d.index.canceled-control-point-move-nothing-was-written'), 'info')
      return true
    }

    /**
     * dock/命令行提交时优先解释移动输入；返回 null = 不在移动输入态。
     *
     * 解析错误留在输入态并显示原因；真正写入走 `applyControlPointDelta`
     * （一条 undo），成功后自动结束输入态。
     */
    function submitControlPointMoveInput(raw) {
      if (controlPointMovePrompt === null) return null
      const result = moveControlPointsInput(raw)
      if (typeof result?.then === 'function') {
        const pending = result.then((value) => {
          if (value?.ok === true) endControlPointMovePrompt()
          else {
            showControlPointMovePrompt(
              `${value?.message ?? '移动失败。'}｜${CONTROL_POINT_MOVE_PROMPT}`,
            )
          }
          return value
        })
        return { ok: true, output: '', close: false, executed: true, pending }
      }
      const reason = result?.message ?? '移动失败。'
      showControlPointMovePrompt(`${reason}｜${CONTROL_POINT_MOVE_PROMPT}`)
      return { ok: false, output: reason, close: false, executed: false }
    }

    /**
     * 插入控制点：纯函数算规格 → 一个脚本事务（create 点 + update 对象）。
     *
     * 新点 id 无法由客户端指定，规格按 `counters` 预测；响应回来后逐项核对，
     * 不一致说明期间有其它写入，立刻 undo 并报错，而不是留下引用错点的对象。
     * create 在事务里先执行，update 的补丁再引用这些新 id——服务端按动作顺序
     * 试算，整段仍只有一条 undo。
     */
    async function insertControlPoint() {
      const state = geoSession.getState()
      const target = controlPointTarget()
      if (target.ok !== true) return { ok: false, message: target.reason }
      // 选中了具体控制点就从它后面插；只选对象时默认第 1 组第 1 段。
      const afterIndex = target.pointIndex === null ? 0 : target.pointIndex
      const spec = insertControlPointSpec(
        state.document,
        target.objectId,
        target.groupIndex,
        afterIndex,
      )
      if (spec.ok !== true) return { ok: false, message: spec.reason }
      // v3 曲线：插点只更新曲线坐标数组，不创建 point 对象（一次 update = 一条 undo）。
      if (spec.virtual === true) {
        const result = await geoSession.update(spec.objectId, spec.patches[0].patch)
        if (!result.ok) return result
        const focus = spec.focusPoint
        if (focus !== null && focus !== undefined) {
          geoSession.selectControlPoint(focus.curveId, focus.groupIndex, focus.pointIndex)
        } else {
          geoSession.select(spec.objectId)
        }
        notify(
          t('cad3d.index.inserted-control-point-p0-p1-virtual-control', { p0: target.object.id, p1: target.group.label }),
          'info',
        )
        return {
          ok: true,
          id: spec.objectId,
          ids: [],
          groupIndex: target.groupIndex,
          insertIndex: spec.insertIndex,
          virtual: true,
        }
      }
      const actions = [
        {
          op: 'create',
          objects: spec.createPoints.map((point) => ({ kind: 'point', point })),
        },
        { op: 'update', patches: spec.patches },
      ]
      const result = await geoSession.script(actions)
      if (!result.ok) return result
      const created = Array.isArray(result.ids) ? result.ids : []
      const expected = spec.expectedPointIds
      const mismatch =
        created.length !== expected.length ||
        created.some((id, index) => id !== expected[index])
      if (mismatch) {
        await geoSession.undo()
        return {
          ok: false,
          message:
            '插入控制点期间文档被其它操作修改（新点 id 与预测不一致），已撤销本次插入，请重试。',
        }
      }
      const focusPointId = spec.focusPointId
      if (typeof focusPointId === 'string' && focusPointId !== '') {
        geoSession.select(focusPointId)
      }
      const sync =
        target.object.kind === 'loft-surface'
          ? `（放样 ${spec.createPoints.length} 个截面同序号插点）`
          : ''
      notify(
        t('cad3d.index.inserted-control-point-p0-p1-p2-one-undo', { p0: target.object.id, p1: target.group.label, p2: sync }),
        'info',
      )
      return {
        ok: true,
        id: focusPointId,
        ids: created,
        groupIndex: target.groupIndex,
        insertIndex: spec.insertIndex,
      }
    }

    /**
     * 删除控制点：一个脚本事务（update 对象 + 删除不再被引用的点）。
     *
     * 删除顺序必须是先 update 再 delete：服务端按动作顺序试算，更新移除引用后
     * 删除保护才不会把同一个事务里的点判成“仍被引用”。共享点只解除引用、
     * 不删除点对象（其它对象还在用）。
     */
    /**
     * 批量删除选中控制点（多选、跨曲线）：按对象/组倒序删，一次脚本事务。
     *
     * 删除后清空控制点集合，但保留被编辑曲线/点的对象选择，方便继续操作。
     */
    async function deleteControlPointsSelected(entries) {
      const state = geoSession.getState()
      const spec = deleteControlPointsSpec(state.document, entries)
      if (spec.ok !== true) return { ok: false, message: spec.reason }
      const actions = []
      if (spec.patches.length > 0) actions.push({ op: 'update', patches: spec.patches })
      if (spec.deleteIds.length > 0) actions.push({ op: 'delete', ids: spec.deleteIds })
      if (actions.length === 0) return { ok: false, message: '没有可删除的控制点。' }
      const result = await geoSession.script(actions)
      if (!result.ok) return result
      geoSession.clearControlPointSelection()
      if (spec.objectIds.length > 0) geoSession.selectMany(spec.objectIds)
      controlPointStatusHandle?.update?.()
      notify(
        t('cad3d.index.deleted-p0-control-points-p1-objects', { p0: spec.count, p1: spec.objectIds.length }) +
          t('cad3d.index.p0-one-undo', { p0: spec.deleteIds.length > 0 ? t('cad3d.index.p0-point-objects-also-deleted', { p0: spec.deleteIds.length }) : '' }),
        'info',
      )
      return {
        ok: true,
        removed: spec.removedPointIds,
        deleteIds: spec.deleteIds,
        count: spec.count,
        virtual: spec.virtual,
      }
    }

    async function deleteControlPoint() {
      const state = geoSession.getState()
      // P292：多选（跨曲线/跨组）走批量删除，仍是一条 undo。
      if (state.controlPointSelectionSet.length > 1) {
        return deleteControlPointsSelected(state.controlPointSelectionSet)
      }
      const target = controlPointTarget()
      if (target.ok !== true) return { ok: false, message: target.reason }
      if (target.pointIndex === null) {
        return {
          ok: false,
          message: '先选中一个控制点（控制点模式下单击控制点标记），再执行「删除控制点」。',
        }
      }
      const spec = deleteControlPointSpec(
        state.document,
        target.objectId,
        target.groupIndex,
        target.pointIndex,
      )
      if (spec.ok !== true) return { ok: false, message: spec.reason }
      // v3 曲线：删点只更新曲线坐标数组，不删除 point 对象。
      if (spec.virtual === true) {
        const result = await geoSession.update(spec.objectId, spec.patches[0].patch)
        if (!result.ok) return result
        const neighbor = spec.neighborPoint
        if (neighbor !== null && neighbor !== undefined && neighbor.pointIndex !== null) {
          geoSession.selectControlPoint(neighbor.curveId, neighbor.groupIndex, neighbor.pointIndex)
        } else {
          geoSession.select(spec.objectId)
          geoSession.clearControlPointSelection()
        }
        notify(
          t('cad3d.index.deleted-control-point-p0-p1-virtual-control', { p0: target.object.id, p1: target.group.label }),
          'info',
        )
        return {
          ok: true,
          removed: [],
          deleteIds: [],
          selectedId: spec.objectId,
          groupIndex: target.groupIndex,
          pointIndex: target.pointIndex,
          virtual: true,
        }
      }
      const actions = [{ op: 'update', patches: spec.patches }]
      if (spec.deleteIds.length > 0) actions.push({ op: 'delete', ids: spec.deleteIds })
      const result = await geoSession.script(actions)
      if (!result.ok) return result
      const nextId = spec.neighborPointId
      if (typeof nextId === 'string' && nextId !== '') geoSession.select(nextId)
      else geoSession.select(null)
      notify(
        t('cad3d.index.deleted-control-points-p0-p1-one-undo', { p0: target.pointId, p1: spec.deleteIds.length > 0 ? t('cad3d.index.point-objects-also-deleted') : t('cad3d.index.point-objects-still-referenced-by-other-objects') }),
        'info',
      )
      return {
        ok: true,
        removed: spec.removedPointIds,
        deleteIds: spec.deleteIds,
        selectedId: nextId,
        groupIndex: target.groupIndex,
        pointIndex: target.pointIndex,
      }
    }

    /** 命令表只拿这些函数；视口/面板/状态栏仍读同一份 `controlPoints` 状态。 */
    const controlPointActions = {
      pointsOn: () => setControlPointMode(true),
      pointsOff: () => setControlPointMode(false),
      toggle: () => setControlPointMode(controlPoints.get().enabled !== true),
      setMode: (enabled) => setControlPointMode(enabled === true),
      insert: () => insertControlPoint(),
      delete: () => deleteControlPoint(),
      move: () => startControlPointMoveInput(),
    }

    const controlPointCommands = createGeoControlPointCommands({
      getState: () => geoSession.getState(),
      getControlPoints: () => controlPoints.get(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: controlPointActions,
    })

    /** 注释页 7 条命令（P217）：动作全部复用同一个点选控制器。 */
    annotationPromptSession = createGeoAnnotationPromptSession({
      getGeoState: () => geoSession.getState(),
      getCPlane: () => activeCPlane,
      createBatch: (payloads) => geoSession.createBatch(payloads),
      undo: () => geoSession.undo(),
      selectObject: (id) => geoSession.select(id),
      recordMeasurement: (result) => annotationMeasurements.set(result),
      setDrawActive: (on) => geoOverlay?.setDrawActive?.(on),
      setPreview: (preview) => geoOverlay?.setDrawPreview?.(preview),
      setHint: (text) => geoOverlay?.setHint?.(text),
      setPrompt: (prompt) => commandDock?.setPrompt?.(prompt),
      clearPrompt: () => commandDock?.clearPrompt?.(),
      notify,
      record: (kind, text) => commandDock?.appendMessage?.(kind, text) === true,
      refreshRibbon: () => api.refreshRibbon?.(),
      isCommandToken: (text) => {
        try {
          return parseCommandInput(text, { aliases: commandLineAliases() }).kind === 'command'
        } catch {
          return false
        }
      },
    })

    const annotationCommands = createGeoAnnotationCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: {
        startDimension: () => annotationPromptSession.start('dimension'),
        startText: () => annotationPromptSession.start('text'),
        startLeader: () => annotationPromptSession.start('leader'),
        startLevel: () => annotationPromptSession.start('level'),
        measureDistance: () => annotationPromptSession.start('measure-distance'),
        measureAngle: () => annotationPromptSession.start('measure-angle'),
        measureArea: () => annotationPromptSession.start('measure-area'),
      },
    })

    // P241：块命令（创建/插入/炸开/实例变换）。
    const blockCommands = createGeoBlockCommands({
      getState: () => geoSession.getState(),
      notify,
      refreshRibbon: () => api.refreshRibbon?.(),
      actions: blockActions,
    })

    /**
     * 命令包装（P242）：把“选择”从 `enabled()` 移到命令执行阶段。
     *
     * - 带 `selection` 元数据的命令：当前选择已满足 → 原动作直接跑（预选直接
     *   执行）；不满足 → 进入 `awaitSelection` 选择会话，完成后把候选写回
     *   选择再跑原动作，语义与一条 undo 都不变；
     * - 不带元数据的命令：先静默结束仍在等待的选择会话，避免同一份指针事件
     *   被两个会话消费。
     *
     * 包装放在布局覆盖之后、注册之前：功能区与命令行走的是同一个 `run`。
     */
    function withCommandSelection(command) {
      const originalRun = command.run
      if (typeof originalRun !== 'function') return command
      const spec = command.selection
      return {
        ...command,
        run: () => {
          // P256/C4：不管从功能区、命令栏还是别名进来，都把这条命令记成
          // 「上一命令」——视口 Space / 空 Enter 重复的就是它。
          rememberCommand(command.id)
          // P289：新命令接管交互。曲面提示会话可能正在等参数/画预览，先静默
          // 结束它（零写入），否则两套提示与键盘监听会同时生效。
          if (surfacePromptSession?.isActive?.() === true) {
            surfacePromptSession.cancel({ silent: true })
          }
          // P297：网格提示会话同样先静默结束（零写入），避免两套提示同时抢键盘。
          if (meshPromptSession?.isActive?.() === true) {
            meshPromptSession.cancel({ silent: true })
          }
          // P298：曲线编辑提示会话同理（零写入）。
          if (curvePromptSession?.isActive?.() === true) {
            curvePromptSession.cancel({ silent: true })
          }
          if (extraPromptSession?.isActive?.() === true) {
            extraPromptSession.cancel({ silent: true })
          }
          // P289：曲面命令的提示/选择都写在命令栏里。底部 dock 可能停在 AI
          // 标签（AI 面板会 activate 自己），先把「命令」标签打开再启动，否则
          // 用户点了按钮却看不到提示。
          if (
            Object.values(SURFACE_CREATE_COMMAND_IDS).includes(command.id) ||
            [
              SURFACE_OFFSET_SRF_COMMAND_ID,
              SURFACE_SHELL_COMMAND_ID,
              SURFACE_EDGE_SRF_COMMAND_ID,
              SURFACE_SWEEP2_COMMAND_ID,
              SURFACE_EXTEND_COMMAND_ID,
              'cad3d.surface.trim-curve',
            ].includes(command.id)
          ) {
            commandDock?.open?.()
          }
          // P297：网格命令的提示/选择也写在命令栏里，先切到「命令」标签。
          if (Object.values(MESH_PROMPT_COMMAND_IDS).includes(command.id)) {
            commandDock?.open?.()
          }
          // P298：曲线编辑命令的提示也写在命令栏里。
          if (Object.values(CURVE_PROMPT_COMMAND_IDS).includes(command.id)) {
            commandDock?.open?.()
          }
          if (spec === undefined) {
            if (selectionController?.isActive?.() === true) {
              selectionController.cancel({ silent: true })
            }
            return originalRun()
          }
          // P312：实体/SDF 选择不是文档对象选择。删除命令在“只选中实体或
          // SDF”时直接执行原动作，不能因为文档选择为空就进入等曲线选择的会话。
          if (
            command.id === 'cad3d.geo.delete' &&
            selectedObjectIds(geoSession.getState()).length === 0 &&
            (selectedSolidBodyIds().length > 0 || selectedSdfObject() !== null)
          ) {
            return originalRun()
          }
          const state = geoSession.getState()
          const subSelections = subSelection.snapshot().selections
          // C2 + C3 统一判定：单步计划保留子对象通道，多组计划按组拆/判。
          if (
            selectionPlanCandidateReason(
              state,
              selectedObjectIds(state),
              subSelections,
              spec,
            ) === null
          ) {
            return originalRun()
          }
          // 同一时刻只允许一个交互会话消费指针/键盘。
          if (pickController.isActive()) pickController.cancel()
          if (drawController?.isActive?.() === true) drawController.cancel()
          if (cplanePickActive === true) cancelCPlanePick()
          const title = localizeCommandTitle(command).replace(/…+$/, '')
          return selectionController.start({
            commandId: command.id,
            title,
            plan: spec,
            run: () => originalRun(),
          })
        },
      }
    }

    /**
     * 布局覆盖：命令表只负责"命令是什么"，页签/分组/顺序统一由
     * `ribbon-layout.js` 决定（漏一条/重一条会在这里抛错）。
     */
    const commands = applyCadRibbonLayout([
      ...solidCommands,
      ...geoCommands,
      ...drawCommands,
      ...cplaneCommands.filter((command) => !command.id.startsWith('cad3d.cplane.grid.')),
      ...viewCommands,
      // Gumball / 网格显隐只保留状态栏控制，不再进功能区/命令表。
      ...namedViewCommands,
      ...layerCommands,
      ...meshCommands,
      ...sdfCommands,
      ...brepCommands,
      ...surfaceCreateCommands,
      ...surfaceCommands,
      ...surfaceAnalysisCommands,
      ...controlNetCommands,
      ...nurbsSurfaceCommands,
      ...editCommands,
      ...groupCommands,
      ...selectionSetCommands,
      ...clipboardCommands,
      ...mirrorArrayCommands,
      ...selectCommands,
      ...controlPointCommands,
      ...annotationCommands,
      ...blockCommands,
    ]).map((command) => withCommandSelection(command))

    if (typeof api.registerRibbonTab === 'function') {
      // 新页签必须先于命令注册：命令注册会立刻求值页签可见性。
      // 文件/视图/工具是平台自带页签，这里只加 CAD 自己的 7 个。
      for (const tab of CAD_RIBBON_TABS) disposers.push(api.registerRibbonTab(tab))
    } else {
      // 老宿主没有页签 API：命令仍会注册，但新页签不会出现。
      notify(t('cad3d.index.this-host-has-no-ribbon-tab-api'), 'error')
    }

    if (typeof api.registerRibbonCommand === 'function') {
      for (const command of commands) {
        // 标题用函数：语言切换时功能区 refresh() 重新求值，不冻结启动语言。
        disposers.push(
          api.registerRibbonCommand({ ...command, title: () => localizeCommandTitle(command) }),
        )
      }
    } else {
      // 老宿主没有功能区：视口与状态栏仍可用，但用户看不到建模入口。
      notify(t('cad3d.index.this-host-has-no-ribbon-registerribboncommand'), 'error')
    }

    /* ── 命令行执行（M7/P199） ─────────────────────────────── */

    const commandRegistry = new Map(commands.map((command) => [command.id, command]))

    // P210：Ctrl/⌘ + C/X/V 走命令注册表（不绕过 enabled）；输入框/对话框内不抢。
    if (doc !== null) doc.addEventListener('keydown', onClipboardKeyDown)
    // P312：Ctrl/⌘+A 全选对象，不让浏览器选中页面文字。
    if (doc !== null) doc.addEventListener('keydown', onSelectAllKeyDown)
    // P256/C4：视口 Space = 重复上一命令（命令栏里由 dock 自己处理，不重复触发）。
    if (doc !== null) doc.addEventListener('keydown', onViewportRepeatKeyDown)
    // P267：视口/body 聚焦时 Delete/Backspace 删除选中（与 delete 命令同一条 undo）。
    if (doc !== null) doc.addEventListener('keydown', onViewportDeleteKeyDown)

    /** 命令 id 是否真实存在：注册表 + 只读的状态命令（不在功能区注册）。 */
    function commandExists(commandId) {
      if (typeof commandId !== 'string' || commandId === '') return false
      return commandRegistry.has(commandId) || commandId === 'cad3d.cplane.status'
    }

    function commandTitle(commandId) {
      if (commandId === 'cad3d.cplane.status') return t('cad3d.command.cplane.status.title')
      const command = commandRegistry.get(commandId)
      if (command === undefined) return null
      const title = localizeCommandTitle(command).replace(/…+$/, '')
      return title !== '' ? title : commandId
    }

    /**
     * 从本机存储读自定义别名，并过滤掉“指向未知命令”的旧数据（命令改 id 后
     * 不会让补全/帮助出现打不出来的别名）。损坏 JSON 只 warn 一次，界面继续跑。
     */
    function loadCustomAliases() {
      if (aliasStorage === null) return {}
      const listed = listCommandAliases(aliasStorage)
      if (listed.ok !== true) {
        console.warn(`[bio-plugin-cad3d] 自定义别名暂不可用：${listed.message}`)
        return {}
      }
      const map = {}
      for (const row of listed.aliases) {
        if (commandExists(row.commandId)) map[row.name] = row.commandId
      }
      return map
    }

    customAliases = loadCustomAliases()

    /** 内置 + 自定义合并后的别名表；解析/补全/帮助共用同一份。 */
    function commandLineAliases() {
      return mergeCommandAliases(customAliases)
    }

    /** 补全/帮助的候选源：全部已注册命令 id/标题 + 只读状态命令。 */
    function commandLineCatalog() {
      const rows = commands.map((command) => ({
        id: command.id,
        title: localizeCommandTitle(command).replace(/…+$/, '') || command.id,
        // P346：把既有 enabled/disabledReason 一并交给命令注册表，补全/帮助
        // 的“可用性”与功能区按钮同一份判断；注册表会兜住回调抛错。
        enabled: command.enabled,
        disabledReason: command.disabledReason,
      }))
      rows.push({ id: 'cad3d.cplane.status', title: t('cad3d.ribbon.group.cplane') })
      return rows
    }

    /**
     * 自定义别名是运行期数据（`alias set/del`）：命令注册表在 provider 注册时
     * 抓了一份别名快照，增删后必须刷新，否则补全/`?` 帮助会落后于解析/执行。
     * 旧宿主没有这个服务方法时静默跳过（解析仍读实时别名表）。
     */
    function refreshCommandRegistry() {
      try {
        api.commands?.refreshProvider?.('bio-plugin-cad3d')
      } catch (error) {
        console.warn('[bio-plugin-cad3d] 命令注册表刷新失败', error)
      }
    }

    /** 自动补全候选（最多 8 条）：别名/命令 id/标题按前缀/包含匹配。 */
    function commandLineCompletion(text) {
      return rankCommandCandidates(text, commandLineCatalog(), {
        aliases: commandLineAliases(),
      }).slice(0, COMMANDLINE_COMPLETION_LIMIT)
    }

    /** 可操作的失败回执：命令行输出与 toast 同一句，避免两处口径漂移。 */
    function commandError(message) {
      const text = typeof message === 'string' && message !== '' ? message : '命令执行失败。'
      notify(text, 'warn')
      return { ok: false, output: text, close: false, executed: false }
    }

    /** 异步图层动作的失败原文必须落地（成功由回调 notify）。 */
    function notifyAsync(promise, onSuccess) {
      Promise.resolve(promise)
        .then((result) => {
          if (result === null || result === undefined) return
          if (result.ok === false) {
            notify(
              typeof result.message === 'string' && result.message !== ''
                ? result.message
                : t('cad3d.index.geometry-layer-operation-failed'),
              'error',
            )
            return
          }
          if (typeof onSuccess === 'function') onSuccess(result)
        })
        .catch((error) => {
          notify(error instanceof Error ? error.message : String(error), 'error')
        })
    }

    /**
     * `?` / `?cplane` / `?line` / `?myline` 的输出。
     *
     * 无目标：选项索引 + 全部命令表；目标是命令族：族选项说明；目标解析到命令：
     * 标题 + 命令 id + 别名。自定义别名与内置别名同一口径。
     */
    function formatCommandLineHelp(rawTarget) {
      const target = typeof rawTarget === 'string' ? rawTarget.trim() : ''
      const aliases = commandLineAliases()
      if (target === '') {
        // 空 needle 默认不弹补全下拉，帮助要的是全量表：显式 all。
        const rows = rankCommandCandidates('', commandLineCatalog(), { aliases, all: true })
        return `${formatOptionsIndex()}\n\n${formatCommandHelp(rows)}`
      }
      const family = commandFamilyOf(target)
      if (family !== null) return formatOptionFamilyHelp(family)
      const first = target.split(/\s+/)[0].toLowerCase()
      const commandId = first.startsWith('cad3d.') ? first : aliases[first]
      if (typeof commandId !== 'string' || commandId === '') {
        return `没有命令或选项「${target}」。输入 ? 查看全部命令与选项。`
      }
      const title = commandTitle(commandId)
      if (title === null) return `命令「${target}」未注册，当前宿主不可用。`
      const aliasList = Object.entries(aliases)
        .filter(([, id]) => id === commandId)
        .map(([name]) => name)
      const aliasText = aliasList.length > 0 ? `；别名：${aliasList.join(' / ')}` : ''
      return `${title}（${commandId}）${aliasText}`
    }

    /**
     * 用**已注册命令描述符**执行（功能区同一个 `run`）。
     *
     * `enabled()`/`disabledReason()` 都复用，命令行不会绕过禁用条件；异步命令的
     * 未处理拒绝也兜在这里，失败原文由命令层 notify。
     */
    function executeCommandById(commandId, token) {
      // 只读状态命令：报当前工作平面，不“执行”任何动作。
      if (commandId === 'cad3d.cplane.status') {
        return {
          ok: true,
          output: cplaneStatusText(activeCPlane, activeCPlaneName),
          close: false,
          executed: true,
        }
      }
      const command = commandRegistry.get(commandId)
      if (command === undefined) {
        const message = `命令「${token ?? commandId}」未注册，当前宿主不可用。`
        notify(message, 'warn')
        return { ok: false, output: message, close: false, executed: false }
      }
      if (typeof command.enabled === 'function' && command.enabled() === false) {
        const reason =
          typeof command.disabledReason === 'function' ? command.disabledReason() : ''
        const message =
          typeof reason === 'string' && reason !== ''
            ? reason
            : t('cad3d.index.command-unavailable', { p0: localizeCommandTitle(command) })
        notify(message, 'warn')
        return { ok: false, output: message, close: false, executed: false }
      }
      const title = commandTitle(commandId) ?? commandId
      /**
       * 异步命令的 promise 交给命令标签等它收尾（P235）：dock 的「命令运行中」
       * 徽标/状态栏要覆盖真正的服务端写入，而不是在同步返回时就清掉。
       */
      let pending = null
      let awaitSelection = false
      let selectionPrompt = ''
      try {
        const result = command.run()
        if (result !== null && typeof result === 'object' && result.awaitSelection === true) {
          awaitSelection = true
          selectionPrompt = typeof result.prompt === 'string' ? result.prompt : ''
        }
        // 命令的 `run` 是 async：失败原文由命令层 notify，这里只兜住未处理的拒绝。
        if (result !== null && typeof result === 'object' && typeof result.then === 'function') {
          pending = Promise.resolve(result)
          pending.catch((error) =>
            notify(error instanceof Error ? error.message : String(error), 'error'),
          )
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notify(message, 'error')
        return { ok: false, output: message, close: false, executed: false }
      }
      return {
        ok: true,
        // P312：命令输入后不再回显“已执行：xxx”。成功本身由命令自己的
        // 结果（notify/对话框）表达，命令栏只在**完成后**显示真实结果；
        // 进入选择阶段时仍要显示等待提示，否则用户不知道命令在等点选。
        output: awaitSelection
          ? selectionPrompt !== ''
            ? selectionPrompt
            : `${title}：等待选择…`
          : '',
        // 选择阶段还没结束：命令栏保持打开，让 Enter/Esc 落回会话。
        close: awaitSelection !== true,
        executed: true,
        ...(pending === null ? {} : { pending }),
      }
    }

    /* ── 选项执行：全部落到既有会话/状态入口 ───────────────── */

    function executeSnapOption(parsed) {
      if (parsed.action === 'on' || parsed.action === 'off') {
        const enabled = parsed.action === 'on'
        const state = snapSettings.setEnabled(enabled)
        const message = t('cad3d.index.snap-p0-radius-p1-px', { p0: enabled ? t('cad3d.index.enabled') : t('cad3d.index.disabled'), p1: state.radiusPx })
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'radius') {
        const state = snapSettings.setRadiusPx(parsed.values.radius)
        const message = `捕捉半径：${state.radiusPx} px。`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'status') {
        return { ok: true, output: snapSettings.get().detail, close: false, executed: true }
      }
      return commandError(`不支持的捕捉选项「${parsed.action}」。`)
    }

    function executeDisplayOption(parsed) {
      if (parsed.action === 'mode') {
        // 与功能区「显示：…」循环命令调用同一个 setDisplayMode（材质/状态栏/功能区同步）。
        setDisplayMode(parsed.values.mode)
        const message = t('cad3d.index.display-mode-p0', { p0: displayModeLabel(displayMode) })
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'status') {
        return {
          ok: true,
          output: t('cad3d.index.display-mode-p0', { p0: displayModeLabel(displayMode) }),
          close: false,
          executed: true,
        }
      }
      return commandError(`不支持的显示模式选项「${parsed.action}」。`)
    }

    /** 剖切状态的可读详情（状态栏只报 enabled/offset，这里补 flip）。 */
    function sectionCommandText() {
      const offset = Number.isFinite(sectionState.offset)
        ? sectionState.offset.toFixed(2)
        : '0.00'
      const flipped = sectionState.flipped === true ? '；保留侧已翻转' : ''
      return `${formatSectionState(sectionState)}；offset ${offset} m${flipped}`
    }

    function executeSectionOption(parsed) {
      const current = {
        enabled: sectionState.enabled,
        offset: sectionState.offset,
        flip: sectionState.flipped,
      }
      if (parsed.action === 'on') {
        // 复用剖切对话框的 apply 回调（applySectionValues），不另造剖切状态。
        applySectionValues({ ...current, enabled: true })
        const message = `剖切已开启：${sectionCommandText()}`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'off') {
        applySectionValues({ ...current, enabled: false })
        const message = '剖切已关闭（offset/flip 参数保留，section on 可恢复）。'
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'offset') {
        applySectionValues({ ...current, offset: parsed.values.offset })
        const message = `剖切偏移：${Number(parsed.values.offset).toFixed(2)} m（${sectionState.enabled ? '已开启' : '当前关闭'}）。`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'flip') {
        applySectionValues({ ...current, flip: !current.flip })
        const message = `剖切保留侧：${sectionState.flipped ? t('cad3d.index.flipped-2') : '默认'}（offset ${Number(sectionState.offset).toFixed(2)} m）。`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'status') {
        return { ok: true, output: sectionCommandText(), close: false, executed: true }
      }
      return commandError(`不支持的剖切选项「${parsed.action}」。`)
    }

    function formatLayerList() {
      const state = geoSession.getState()
      if (state.loaded !== true) return '几何文档尚未加载，暂无图层可列。'
      const rows = layerRows(state.document)
      if (rows.length === 0) return '当前文档没有图层。'
      const lines = rows.map(
        (row) => `${row.current ? '*' : ' '} ${row.name}（${row.id}，${row.count} 对象）`,
      )
      return [`图层（共 ${rows.length} 个，* 为当前层）：`, ...lines].join('\n')
    }

    function findLayerRow(target) {
      const wanted = typeof target === 'string' ? target.trim() : ''
      if (wanted === '') return null
      const rows = layerRows(geoSession.getState().document)
      const lower = wanted.toLowerCase()
      return rows.find((row) => row.id === wanted || row.name.toLowerCase() === lower) ?? null
    }

    function executeLayerOption(parsed) {
      const state = geoSession.getState()
      if (parsed.action === 'list') {
        return { ok: true, output: formatLayerList(), close: false, executed: true }
      }
      if (state.loaded !== true) {
        return commandError('几何文档尚未加载，无法执行图层操作。')
      }
      const values = parsed.values
      if (parsed.action === 'new') {
        const name = values.name
        // 与「新建图层…」对话框同一个会话入口；失败原文由 notifyAsync 落地。
        notifyAsync(geoSession.createLayer({ name }), (result) => {
          const created = typeof result.id === 'string' && result.id !== '' ? ` ${result.id}` : ''
          notify(t('cad3d.dialog.created-layer-p0', { p0: created }), 'info')
        })
        return { ok: true, output: `正在新建图层「${name}」…`, close: true, executed: true }
      }
      if (parsed.action === 'current') {
        const row = findLayerRow(values.target)
        if (row === null) {
          return commandError(
            `图层「${values.target}」不存在；用 layer list 查看可选图层 id/名称。`,
          )
        }
        notifyAsync(geoSession.setCurrentLayer(row.id), () =>
          notify(t('cad3d.index.current-layer-switched-to-p0', { p0: row.name }), 'info'),
        )
        return { ok: true, output: `正在切换当前图层：${row.name}…`, close: true, executed: true }
      }
      if (parsed.action === 'delete') {
        const row = findLayerRow(values.target)
        if (row === null) {
          return commandError(
            `图层「${values.target}」不存在；用 layer list 查看可选图层 id/名称。`,
          )
        }
        // 复用图层面板同一个删除入口（有对象时先选迁移目标，错误原文原样返回）。
        const result = layerActions.deleteLayer(row.id)
        if (result !== null && typeof result === 'object' && result.ok === false) {
          return commandError(result.message ?? '删除图层失败。')
        }
        return { ok: true, output: `已打开删除图层「${row.name}」确认…`, close: true, executed: true }
      }
      return commandError(`不支持的图层选项「${parsed.action}」。`)
    }

    function executeAliasOption(parsed) {
      const values = parsed.values ?? {}
      if (parsed.action === 'list') {
        const listed = listCommandAliases(aliasStorage)
        if (listed.ok !== true) {
          notify(listed.message, 'error')
          return { ok: false, output: listed.message, close: false, executed: false }
        }
        if (listed.aliases.length === 0) {
          return {
            ok: true,
            output:
              '还没有自定义别名。用 alias <name> <commandId> 添加，例如 alias myline cad3d.geo.line。',
            close: false,
            executed: true,
          }
        }
        const lines = listed.aliases.map((row) => {
          const title = commandTitle(row.commandId) ?? row.commandId
          return `${row.name} → ${row.commandId}（${title}）`
        })
        return {
          ok: true,
          output: [`自定义别名（共 ${listed.aliases.length} 个，本机保存）：`, ...lines].join('\n'),
          close: false,
          executed: true,
        }
      }
      if (parsed.action === 'set') {
        const result = setCommandAlias(aliasStorage, values.name, values.commandId, {
          commandExists,
        })
        if (result.ok !== true) return commandError(result.message)
        customAliases = loadCustomAliases()
        refreshCommandRegistry()
        const title = commandTitle(result.commandId) ?? result.commandId
        const suffix = result.overwritten ? '，已覆盖旧定义' : ''
        const recovered = result.recovered ? '；损坏的旧数据已重建' : ''
        const message = `已保存别名「${result.name}」→ ${result.commandId}（${title}）${suffix}${recovered}。`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      if (parsed.action === 'del') {
        const result = deleteCommandAlias(aliasStorage, values.name)
        if (result.ok !== true) return commandError(result.message)
        customAliases = loadCustomAliases()
        refreshCommandRegistry()
        const message = result.removed
          ? `已删除别名「${result.name}」。`
          : `没有自定义别名「${result.name}」，无需删除。`
        notify(message, 'info')
        return { ok: true, output: message, close: true, executed: true }
      }
      return commandError(`不支持的别名选项「${parsed.action}」。`)
    }

    /** 网格子对象命令会话（P240）：`mesh.select-mode vertex|edge|face`。 */
    function executeMeshSelectModeOption(parsed) {
      if (parsed.action === 'select-mode') {
        const result = setMeshSubMode(parsed.values.mode)
        const label = MESH_SUB_MODE_LABELS[String(parsed.values.mode)] ?? ''
        return {
          ok: result.ok === true,
          output: result.ok === true ? `网格子对象模式：${label}。` : result.message,
          close: false,
          executed: result.ok === true,
        }
      }
      // 不带参数 = 只显示当前档位并打开提示/选项行。
      const snapshot = subSelection.snapshot()
      showMeshSelectModePrompt()
      const label = MESH_SUB_MODE_LABELS[snapshot.subMode] ?? t('cad3d.commandoptions.face')
      return {
        ok: true,
        output: `网格子对象模式：${label}（可选 vertex / edge / face）。`,
        close: false,
        executed: true,
      }
    }

    function executeOptionCommand(parsed) {
      if (parsed.family === 'cplane' || parsed.family === 'zoom') {
        if (typeof parsed.commandId === 'string') {
          return executeCommandById(parsed.commandId, `${parsed.family} ${parsed.action}`)
        }
        return commandError(`「${parsed.family}」缺少可执行的子命令。`)
      }
      if (parsed.family === 'snap') return executeSnapOption(parsed)
      if (parsed.family === 'display') return executeDisplayOption(parsed)
      if (parsed.family === 'section') return executeSectionOption(parsed)
      if (parsed.family === 'layer') return executeLayerOption(parsed)
      if (parsed.family === 'alias') return executeAliasOption(parsed)
      if (parsed.family === 'mesh.select-mode') return executeMeshSelectModeOption(parsed)
      if (MESH_EDIT_FAMILY[parsed.family] !== undefined) return executeMeshEditOption(parsed)
      if (parsed.family === 'mesh.boolean') return executeMeshBooleanOption(parsed)
      if (parsed.family === 'mesh.repair') return executeMeshRepairOption(parsed)
      if (parsed.family === 'mesh.import') return executeMeshImportOption(parsed)
      if (parsed.family === 'mesh.export') return executeMeshExportOption(parsed)
      if (parsed.family === 'mesh.split') return executeMeshSplitOption(parsed)
      if (parsed.family === 'mesh.trim') return executeMeshTrimOption(parsed)
      if (parsed.family === 'mesh.join') return executeMeshJoinOption(parsed)
      if (parsed.family === 'mesh.extractedges') return executeMeshExtractEdgesOption(parsed)
      if (parsed.family === 'mesh.boundary') return executeMeshBoundaryOption(parsed)
      if (
        parsed.family === 'mesh.curvature' ||
        parsed.family === 'mesh.draft' ||
        parsed.family === 'mesh.stats' ||
        parsed.family === 'mesh.analysis' ||
        parsed.family === 'mesh.display'
      ) {
        return executeMeshAnalysisOption(parsed)
      }
      return commandError(`无法识别的命令族「${parsed.family}」。`)
    }

    /**
     * Esc 取消当前命令（P235）：拾取控制器与三点工作平面都可能正在等输入。
     * 返回是否真的取消了什么；命令标签据此显示"已取消当前命令"。
     */
    function cancelActiveCommand() {
      let cancelled = false
      try {
        // P242：选择阶段先取消（零写入、恢复进入前选择）。
        // P254/C2：多组选择时 Esc 先回退上一组，第 1 组再取消；两者都不写文档。
        if (selectionController?.isActive?.() === true) {
          const handled = selectionController.previous?.()
          cancelled = handled !== false && handled !== null && handled !== undefined
          if (cancelled !== true) selectionController.cancel()
          cancelled = true
        }
      } catch {
        // 选择会话已释放：Esc 仍要能清空输入
      }
      try {
        // P236：绘制会话优先取消（零写入），不能只清选择把橡皮筋留在画面上。
        if (drawController?.isActive?.() === true) {
          drawController.cancel()
          cancelled = true
        }
      } catch {
        // 绘制器已释放：Esc 仍要能清空输入
      }
      for (const promptSession of promptSessions()) {
        try {
          if (promptSession?.isActive?.() === true) {
            promptSession.cancel()
            cancelled = true
          }
        } catch {
          // 会话已释放：Esc 仍要能清空输入
        }
      }
      try {
        // P292：控制点移动输入取消 = 清提示、零写入。
        if (cancelControlPointMovePrompt()) cancelled = true
      } catch {
        // 提示已释放：Esc 仍要能清空输入
      }
      try {
        if (pickController.isActive()) {
          pickController.cancel()
          cancelled = true
        }
      } catch {
        // 拾取器已释放：Esc 仍要能清空输入
      }
      if (cplanePickActive === true) {
        cancelCPlanePick()
        cancelled = true
      }
      // P246：网格编辑预览也属于“等待确认”的会话；Esc 先丢弃预览（零写入）。
      if (meshEditPromptActive || meshSession.pendingEdit() !== null) {
        clearMeshEditPreview()
        cancelled = true
      }
      // P253：分析覆盖层/显示提示同样属于「可关闭的预览」，Esc 只清显示、不改文档。
      if (
        meshAnalysisPromptActive ||
        geoOverlay?.meshAnalysisInfo?.()?.visible === true
      ) {
        clearMeshAnalysisOverlay()
        cancelled = true
      }
      return cancelled
    }

    /**
     * 命令行执行：解析（选项/别名/帮助）→ 找**已注册命令描述符**或既有会话入口。
     *
     * 返回 `executed`：只有真正（尝试）执行了东西才为 true；帮助、未知命令、
     * 解析失败、空输入都为 false。命令行用它维护“重复上一命令”的状态。
     *
     * @returns {{ok:boolean, output:string, close:boolean, executed:boolean}}
     */
    function submitCommandLine(raw) {
      // P242：选择阶段优先解释输入（空 Enter 完成 / x 取消）；返回 null 表示
      // 用户输入的是下一条命令，会话已静默取消，继续走普通解析。
      if (selectionController?.isActive?.() === true) {
        const intercepted = selectionController.submitInput(raw)
        if (intercepted !== null && intercepted !== undefined) {
          return { ...intercepted, close: false }
        }
      }
      // P236：绘制会话优先解释输入（坐标 / 空 Enter 结束 / C 闭合 / Esc 取消）。
      // dock 走自己的 beforeSubmit；这里覆盖浮层命令行与调试钩子 `commandLine.run`。
      if (drawController?.isActive?.() === true) {
        const intercepted = drawController.submitInput(raw)
        if (intercepted !== null && intercepted !== undefined) {
          return { ...intercepted, close: false }
        }
      }
      // 命令行提示会话统一接管输入（enter 默认/选项/取消/新命令穿透）。
      for (const promptSession of promptSessions()) {
        if (promptSession?.isActive?.() === true) {
          const intercepted = promptSession.submitInput(raw)
          if (intercepted !== null && intercepted !== undefined) {
            if (typeof intercepted.then === 'function') {
              return { ok: true, output: '', close: false, executed: true, pending: intercepted }
            }
            return { ...intercepted, close: false }
          }
        }
      }
      // P292：控制点「移动」命令正在等坐标输入。
      if (controlPointMovePrompt !== null) {
        const intercepted = submitControlPointMoveInput(raw)
        if (intercepted !== null && intercepted !== undefined) return intercepted
      }
      // P292：没有活动命令时，控制点选中态下直接输入坐标 = 移动选中控制点
      // （Rhino 习惯：选中对象后直接敲坐标）。命令名不会命中这个正则。
      if (
        controlPoints.get().enabled === true &&
        geoSession.getState().controlPointSelectionSet.length > 0 &&
        looksLikeControlPointCoordinates(raw)
      ) {
        const moved = moveControlPointsInput(raw)
        if (typeof moved?.then === 'function') {
          return {
            ok: true,
            output: '',
            close: false,
            executed: true,
            pending: moved.then((value) => {
              if (value?.ok !== true) notify(value?.message ?? t('cad3d.index.moving-control-points-failed'), 'error')
              return value
            }),
          }
        }
        return commandError(moved?.message ?? '移动控制点失败。')
      }
      const parsed = parseCommandInput(raw, { aliases: commandLineAliases() })
      if (parsed.kind === 'empty') {
        return { ok: true, output: '', close: false, executed: false }
      }
      if (parsed.kind === 'help') {
        return {
          ok: true,
          output: formatCommandLineHelp(parsed.target),
          close: false,
          executed: false,
        }
      }
      if (parsed.kind === 'unknown' || parsed.kind === 'invalid') {
        const hint = typeof parsed.hint === 'string' && parsed.hint !== '' ? ` ${parsed.hint}` : ''
        return commandError(`${parsed.message}${hint}`)
      }
      if (parsed.kind === 'command') return executeCommandById(parsed.commandId, parsed.token)
      if (parsed.kind === 'option') return executeOptionCommand(parsed)
      return commandError('无法解析该命令；输入 ? 查看帮助。')
    }

    /* ── P256/C4：Space 重复上一命令（视口焦点也生效） ───────── */

    /**
     * 把命令 id 记成「上一命令」。
     *
     * 记录点放在 `withCommandSelection` 包装的 run 里，而不是命令栏的 submit：
     * 功能区按钮、状态栏、别名、调试直调都走同一个 `run`，Rhino/AutoCAD 的
     * “重复上一命令”也不区分入口。dock 与旧宿主浮层命令行各维护一份重复态。
     */
    function rememberCommand(commandId) {
      if (typeof commandId !== 'string' || commandId === '') return
      commandDock?.markLastCommand?.(commandId)
      commandLine?.markLastCommand?.(commandId)
    }

    /**
     * 重复上一命令（视口 Space / 空 Enter）。
     *
     * dock 存在时走 `repeatLastCommand()`，让写事务闸门、运行中徽标、命令历史、
     * 重复态与命令栏 Enter 完全同一条路径；没有 dock 或未挂载时退回浮层命令行 /
     * 直接 `submitCommandLine`，宿主再老也能重复。
     */
    function repeatLastCommand() {
      const last = commandDock?.lastCommand?.() ?? commandLine?.lastCommand?.() ?? null
      if (typeof last !== 'string' || last === '') {
        notify(commandLineRepeatEmptyHint(), 'info')
        return {
          ok: false,
          output: commandLineRepeatEmptyHint(),
          close: false,
          executed: false,
        }
      }
      const docked = commandDock?.repeatLastCommand?.()
      if (docked !== undefined && docked !== null && docked.ok !== false) return docked
      const floated = commandLine?.repeatLastCommand?.()
      if (floated !== undefined && floated !== null && floated.ok !== false) return floated
      return submitCommandLine(last)
    }

    /** 焦点在视口/画布/body 上时才吃 Space；按钮/输入框/对话框各自保留原生语义。 */
    function viewportKeyboardTarget(target) {
      if (target === null || target === undefined || typeof target !== 'object') return false
      if (target === doc?.body || target === doc?.documentElement) return true
      const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
      if (tag === 'canvas') return true
      if (typeof target.closest === 'function') {
        return target.closest('.bio-cad3d-viewport') !== null
      }
      return false
    }

    /** 有交互会话在等输入时，Space 属于该会话，不能被我当成“重复命令”。 */
    function interactiveSessionBusy() {
      try {
        if (selectionController?.isActive?.() === true) return true
        if (drawController?.isActive?.() === true) return true
        if (surfacePromptSession?.isActive?.() === true) return true
        if (pickController.isActive()) return true
      } catch {
        return true
      }
      if (cplanePickActive === true) return true
      if (meshEditPromptActive || meshSession.pendingEdit() !== null) return true
      return false
    }

    function onViewportRepeatKeyDown(event) {
      if (event?.defaultPrevented === true) return
      if (event?.key !== ' ') return
      if (event?.ctrlKey === true || event?.metaKey === true || event?.altKey === true) return
      if (shortcutBlockedReason(event.target) !== null) return
      if (!viewportKeyboardTarget(event.target)) return
      if (interactiveSessionBusy()) return
      event.preventDefault?.()
      event.stopPropagation?.()
      repeatLastCommand()
    }

    /**
     * Delete/Backspace 删除选中对象（P267）。
     *
     * 与命令 `cad3d.geo.delete` 走同一个命令描述符/同一个 deleteSelected 动作，
     * 因此是一条 undo、组/子对象/引用保护语义完全一致。守卫顺序：
     *  - 输入框/对话框聚焦时 Backspace 属于文本编辑，不抢；
     *  - 只有视口/body 聚焦时才响应（避免在左栏列表里误删）；
     *  - 绘制/拾取/命令选择阶段由各自会话消费键盘，不并发删除。
     *
     * 无选择时给提示而不是进入“选择阶段”：用户按 Delete 的意图是删除，
     * 不是启动一条等待选择的命令。
     */
    /**
     * Ctrl/⌘+A：全选几何对象（P312）。
     *
     * 浏览器默认会把整页文字选蓝；UI 文字本来就 `user-select:none`，但输入框
     * 以外的 Ctrl+A 仍会改变文档 Selection。这里在非编辑目标上接管快捷键：
     * 阻止默认行为，走与命令「全选」同一个动作（过滤器/可见性/锁定口径一致）。
     */
    function onSelectAllKeyDown(event) {
      if (event?.defaultPrevented === true) return
      if (event?.ctrlKey !== true && event?.metaKey !== true) return
      if (event?.altKey === true || event?.shiftKey === true) return
      if (typeof event?.key !== 'string' || event.key.toLowerCase() !== 'a') return
      if (shortcutBlockedReason(event.target) !== null) return
      event.preventDefault?.()
      event.stopPropagation?.()
      editActions.selectAll()
    }

    function onViewportDeleteKeyDown(event) {
      if (event?.defaultPrevented === true) return
      const key = event?.key
      if (key !== 'Delete' && key !== 'Backspace') return
      if (event?.ctrlKey === true || event?.metaKey === true || event?.altKey === true) return
      if (shortcutBlockedReason(event.target) !== null) return
      if (!viewportKeyboardTarget(event.target)) return
      if (interactiveSessionBusy()) return
      // 正在拖 Gumball / 控制点时，Delete 属于那次拖拽的键位语义，不能顺手
      // 把正在拖的对象删掉。
      if (geoOverlay?.gumballDragInfo?.() != null || geoOverlay?.controlPointDragInfo?.() != null) {
        return
      }
      // P292：控制点模式且有多选时，Delete 删的是控制点而不是曲线/对象。
      if (
        controlPoints.get().enabled === true &&
        geoSession.getState().controlPointSelectionSet.length > 0
      ) {
        const controlCommand = commandRegistry.get('cad3d.controlpoints.delete')
        event.preventDefault?.()
        event.stopPropagation?.()
        if (controlCommand !== undefined) void controlCommand.run()
        return
      }
      const sub = subSelection.snapshot()
      const hasSubObjects = sub.mode === true && sub.selections.length > 0
      if (
        !hasSubObjects &&
        selectedObjectIds(geoSession.getState()).length === 0 &&
        selectedSolidBodyIds().length === 0 &&
        selectedSdfObject() === null
      ) {
        event.preventDefault?.()
        event.stopPropagation?.()
        notify(t('cad3d.index.no-objects-selected-click-objects-in-the'), 'warn')
        return
      }
      const command = commandRegistry.get('cad3d.geo.delete')
      if (command === undefined) return
      event.preventDefault?.()
      event.stopPropagation?.()
      void command.run()
    }

    /** 状态栏常驻项：文案/颜色是函数，会话变化后只需 handle.update()。 */
    let statusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      statusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.kernel-status',
        commandId: 'cad3d.status',
        text: () => formatKernelStatusText(session.getState().kernel),
        title: () => {
          const kernel = session.getState().kernel
          return formatKernelStatusText(kernel) === t('cad3d.kernel.n-3d-kernel-not-ready') && kernel.message !== ''
            ? t('cad3d.index.n-3d-kernel-not-ready-p0-click-to-retry', { p0: kernel.message })
            : t('cad3d.index.p0-click-to-refresh-status', { p0: formatKernelStatusText(kernel) })
        },
        tone: () => kernelStatusTone(session.getState().kernel),
        order: 60,
        enabled: () => true,
        onClick: () => {
          void session.refreshStatus()
        },
      })
    }

    /** 块编辑状态项（P251）：进入/保存/取消后随会话刷新。 */
    let blockEditStatusHandle = null

    const unsubscribe = session.subscribe(() => {
      statusHandle?.update?.()
      blockEditStatusHandle?.update?.()
      api.refreshRibbon?.()
      // P312：实体选择/网格变化 → 外部 Gumball 跟着重建（文档对象选择为空时）。
      geoOverlay?.setGumballEnabled?.(gumballState.get().enabled)
    })

    /**
     * 几何状态项：「几何 · N 对象」。
     *
     * 未加载时显示 muted 的「几何 · 未加载」，点击重试 `/api/geo/state`；
     * 已加载时点击也重新读一次（脚本/多入口改文档后刷新画面），选择保持不变。
     */
    let geoStatusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      geoStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-status',
        commandId: 'cad3d.geo.status',
        text: () => {
          const state = geoSession.getState()
          return state.loaded ? t('cad3d.index.geometry-p0-objects', { p0: state.objectCount }) : t('cad3d.index.geometry-not-loaded')
        },
        title: () => {
          const state = geoSession.getState()
          if (!state.loaded) {
            return state.lastError === null
              ? t('cad3d.index.geometry-document-not-loaded-yet-click-to-load')
              : t('cad3d.index.geometry-document-not-loaded-p0-click-to-retry', { p0: state.lastError })
          }
          return t('cad3d.index.p0-geometry-objects-click-to-refresh-status', { p0: state.objectCount })
        },
        tone: () => (geoSession.getState().loaded ? 'ok' : 'muted'),
        order: 61,
        enabled: () => geoSession.getState().busy !== true,
        onClick: () => {
          void geoSession.load()
        },
      })
    }

    /**
     * 中性 Brep 显示三角化状态项（M2-B）：「三角化中 N/M」/「三角化 · N 个」。
     *
     * 三角化在后台按可见集进行，这个状态项是用户唯一能看到的全局进度；点击
     * 立即按当前相机重新调度一次（相机移动后事件被去抖，用户也可以手动催）。
     * 失败/预算用尽用 warn 色，并与属性面板的逐对象原因同口径。
     */
    if (typeof api.registerStatusItem === 'function') {
      tessellationStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.brep-tessellation',
        commandId: 'cad3d.geo.brepTessellation',
        text: () => brepTessellation.statusText(),
        title: () => {
          const state = brepTessellation.state()
          if (state.queued + state.running > 0) {
            return (
              t('cad3d.index.tessellating-visible-b-reps-p0-done-p1-in-flight', { p0: state.done, p1: state.running }) +
              t('cad3d.index.p0-queued-concurrency-p1', { p0: state.queued, p1: state.concurrency })
            )
          }
          if (state.budgetExhausted) {
            return t('cad3d.index.this-session-s-tessellation-budget-of-p0-is', { p0: state.budget })
          }
          if (state.failed > 0) {
            return t('cad3d.index.p0-b-rep-tessellations-failed-the-properties', { p0: state.failed })
          }
          if (state.done > 0) {
            return t('cad3d.index.tessellated-p0-b-reps-p1-triangles-display', { p0: state.done, p1: state.triangles })
          }
          return t('cad3d.index.visible-b-reps-tessellate-automatically-once')
        },
        tone: () => {
          const state = brepTessellation.state()
          if (state.queued + state.running > 0) return 'ok'
          if (state.budgetExhausted || state.failed > 0) return 'warn'
          return state.done > 0 ? 'ok' : 'muted'
        },
        order: 63,
        enabled: () => geoSession.getState().loaded,
        onClick: () => requestBrepTessellationPass(0),
      })
    }

    /**
     * 图层状态项：「图层：<当前层名>」。
     *
     * 只读展示（没有 onClick）：切层/改名的入口在图层面板与「图层」组，
     * 状态栏不该再复制一套交互。未加载时显示 muted 的「图层：未加载」。
     */
    let layerStatusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      layerStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-layer',
        commandId: 'cad3d.geo.layer-status',
        text: () => {
          const state = geoSession.getState()
          if (!state.loaded) return t('cad3d.index.layer-not-loaded')
          const layer = currentLayer(state.document)
          return t('cad3d.index.layer-p0', { p0: layer?.name ?? '—' })
        },
        title: () => {
          const state = geoSession.getState()
          if (!state.loaded) return t('cad3d.index.geometry-document-not-loaded-yet-click-geometry')
          const layer = currentLayer(state.document)
          if (layer === undefined) return t('cad3d.index.the-current-document-has-no-layer-information')
          const count = layerRows(state.document).length
          return t('cad3d.index.current-layer-p0-p1-p2-layers-in-the-document', { p0: layer.name, p1: layer.id, p2: count })
        },
        tone: () => (geoSession.getState().loaded ? 'ok' : 'muted'),
        order: 62,
        enabled: () => true,
      })
    }

    /**
     * 块编辑状态项（P251/B3）：「块编辑 · 未开启」/「块编辑：窗（3 对象）」。
     *
     * 块编辑是会话态：没有它，用户切到别的命令时不知道文档已经换成定义内部几何。
     * 点击打开「编辑块定义」入口（编辑中点击会得到“先保存/取消”的原文）。
     */
    if (typeof api.registerStatusItem === 'function') {
      blockEditStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-block-edit',
        commandId: 'cad3d.block.editStatus',
        text: () => {
          const editing = geoSession.getState().blockEdit
          if (editing === null || editing === undefined) return t('cad3d.index.block-edit-off')
          const name = editing.name === '' ? editing.definitionId : editing.name
          return t('cad3d.index.block-edit-p0-p1-objects', { p0: name, p1: editing.objectCount })
        },
        title: () => {
          const editing = geoSession.getState().blockEdit
          if (editing === null || editing === undefined) {
            return t('cad3d.index.block-editor-is-off-click-to-open-edit-block')
          }
          return (
            t('cad3d.index.editing-block-definition-p0-p1', { p0: editing.definitionId, p1: editing.name }) +
            t('cad3d.index.the-document-shows-the-definition-s-internal')
          )
        },
        tone: () => (geoSession.getState().blockEdit === null ? 'muted' : 'warn'),
        order: 64,
        enabled: () => geoSession.getState().busy !== true,
        onClick: () => {
          void blockActions.editDefinition()
        },
      })
    }

    /**
     * SDF 状态项：「SDF · N 对象」。
     *
     * SDF 树不在几何文档里，必须有一个地方让用户看到"当前页面上有树"；点击
     * 打开对象选择对话框（同一个入口也负责提示"只存在当前会话"）。
     */
    let sdfStatusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      sdfStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.sdf-status',
        commandId: 'cad3d.sdf.status',
        text: () => {
          const state = sdfSession.getState()
          const count = Array.isArray(state.objects) ? state.objects.length : 0
          if (count === 0) return t('cad3d.index.sdf-not-created')
          const selected = state.objects.find((object) => object.id === state.selectedId)
          return selected === undefined ? t('cad3d.index.sdf-p0-objects', { p0: count }) : `SDF · ${selected.name}`
        },
        title: () => {
          const state = sdfSession.getState()
          const count = Array.isArray(state.objects) ? state.objects.length : 0
          const preview = state.preview
          if (count === 0) {
            return t('cad3d.index.the-sdf-tree-exists-only-in-the-current-page')
          }
          return (
            t('cad3d.index.p0-sdf-objects-the-sdf-tree-exists-only-in-the', { p0: count }) +
            t('cad3d.index.it-is-written-to-the-document-only-after') +
            (preview === null ? '' : t('cad3d.index.current-preview-p0', { p0: formatSdfPreviewInfo(preview.info) }))
          )
        },
        tone: () => {
          const state = sdfSession.getState()
          return Array.isArray(state.objects) && state.objects.length > 0 ? 'ok' : 'muted'
        },
        order: 63,
        enabled: () => sdfSession.getState().previewBusy !== true,
        onClick: () => {
          void sdfActions.selectObject()
        },
      })
    }

    /**
     * 选择状态项：「选中 N（2 点 · 1 圆）」；命令选择阶段切到「选择中：<命令>…」。
     *
     * 数量与类型来自 `selectionSummary`（与右栏面板共用一份统计口径）；未选中时
     * 显示 muted 的「选择：无」，title 里给出鼠标操作提示。只读展示，不挂 onClick。
     *
     * P256/C4：`awaitSelection` 期间候选只是**命令输入**（还没写进用户选择），
     * 状态栏如果仍显示「选中 N」会让人以为命令已经执行；这时改成「选择中：
     * 删除（第 1/2 组，已选 2 个）」并在 title 里复制提示行，Esc/完成后自动回去。
     */
    let selectionStatusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      const summaryNow = () => {
        const state = geoSession.getState()
        return selectionSummary(state.document, state.selectedIds)
      }
      /** 当前命令选择会话快照；没有会话返回 null。 */
      const selectionStageNow = () => {
        const stage = selectionController?.state?.() ?? null
        return stage?.active === true ? stage : null
      }
      /** 选择阶段的状态栏文案：命令名 + 组号 + 通道计数。 */
      const selectionStageText = (stage) => {
        const stepText = stage.stepCount > 1 ? t('cad3d.index.group-p0-p1', { p0: stage.step, p1: stage.stepCount }) : ''
        const countText =
          stage.channel === 'sub'
            ? t('cad3d.index.p0-sub-objects', { p0: stage.subCount ?? 0 })
            : t('cad3d.index.p0-selected', { p0: stage.ids?.length ?? 0 })
        return t('cad3d.index.selecting-p0-p1-p2', { p0: stage.title, p1: stepText, p2: countText })
      }
      /** 同一个非空组的名字；混合组/无组返回 null（P212）。 */
      const groupNow = () => groupOf(selectedObjects(geoSession.getState()), geoSession.getState().document)
      /** 当前唯一选中的注释对象（P217）；不是注释/多选时 null。 */
      const selectedAnnotationNow = () => {
        const state = geoSession.getState()
        if (state.selectedIds.length !== 1) return null
        const object = findObject(state.document, state.selectedIds[0])
        return object !== undefined && isAnnotationKind(object.kind) ? object : null
      }
      selectionStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-selection',
        commandId: 'cad3d.geo.selection-status',
        text: () => {
          const stage = selectionStageNow()
          if (stage !== null) return selectionStageText(stage)
          const summary = summaryNow()
          if (summary.count === 0) return t('cad3d.index.selection-none')
          const annotation = selectedAnnotationNow()
          if (annotation !== null) {
            // 注释选中时状态栏显示类型与值（尺寸/标高带单位），与属性面板同口径。
            return t('cad3d.index.n-1-selected-p0', { p0: annotationStatusText(geoSession.getState().document, annotation) })
          }
          const group = groupNow()
          return group === null
            ? t('cad3d.index.p0-selected-p1', { p0: summary.count, p1: summary.text })
            : t('cad3d.index.p0-selected-p1-group-p2', { p0: summary.count, p1: summary.text, p2: group })
        },
        title: () => {
          const stage = selectionStageNow()
          if (stage !== null) {
            return (
              `${stage.prompt === '' ? t('cad3d.index.p0-is-waiting-for-a-selection', { p0: stage.title }) : stage.prompt}` +
              t('cad3d.index.enter-finishes-confirms-this-group-esc-goes')
            )
          }
          const summary = summaryNow()
          if (summary.count === 0) {
            return t('cad3d.index.click-to-select-ctrl-toggles-shift-adds-drag')
          }
          const annotation = selectedAnnotationNow()
          if (annotation !== null) {
            return t('cad3d.index.p0-annotations-follow-referenced-points-when', { p0: annotationStatusText(geoSession.getState().document, annotation) })
          }
          const group = groupNow()
          const groupText =
            group === null
              ? t('cad3d.index.ctrl-toggles-shift-adds')
              : t('cad3d.index.group-p0-ctrl-click-selects-one-member-clicking', { p0: group })
          return t('cad3d.index.p0-selected-p1-p2-shift-adds-esc-clears', { p0: summary.count, p1: summary.text, p2: groupText })
        },
        tone: () =>
          selectionStageNow() !== null ? 'info' : summaryNow().count > 0 ? 'ok' : 'muted',
        order: 63,
        enabled: () => true,
      })
    }

    /**
     * 捕捉状态项：「捕捉：开 / 关 / 开（单次）」+ 当前半径。
     *
     * 只读展示（切换入口是命令 `cad3d.snap.toggle` 与状态栏点击都行——这里给
     * 点击切换，因为它是全局偏好、不需要选对象）；title 里有类型/半径/网格说明。
     */
    let snapStatusHandle = null
    if (typeof api.registerStatusItem === 'function') {
      snapStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-snap',
        commandId: 'cad3d.snap.toggle',
        text: () => snapSettings.get().text,
        title: () =>
          t('cad3d.index.p0-click-to-toggle-the-snap-settings-command', { p0: snapSettings.get().detail }),
        tone: () => (snapSettings.get().enabled ? 'ok' : 'muted'),
        order: 64,
        enabled: () => true,
        onClick: () => {
          const state = snapSettings.toggle()
          notify(
            t('cad3d.index.snap-p0-radius-p1-px-grid-p2-m', { p0: state.enabled ? t('cad3d.index.enabled') : t('cad3d.index.disabled'), p1: state.radiusPx, p2: state.gridSize }),
            'info',
          )
          api.refreshRibbon?.()
        },
      })
    }
    const unsubscribeSnap = snapSettings.subscribe(() => {
      snapStatusHandle?.update?.()
      api.refreshRibbon?.()
    })

    /**
     * 工作平面状态项：「工作平面：World XY / Top / Front / Right / 自定义」。
     *
     * 只读展示（不挂 onClick）：切换入口是「工作平面」命令组与命令行 `cp`，
     * 状态栏不复制第二套交互。切换时 `applyCPlane` 主动 update 一次。
     */
    if (typeof api.registerStatusItem === 'function') {
      cplaneStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-cplane',
        commandId: 'cad3d.cplane.status',
        text: () => cplaneStatusText(activeCPlane, activeCPlaneName),
        title: () =>
          t('cad3d.index.p0-switch-with-the-world-xy-top-front-right', { p0: cplaneStatusText(activeCPlane, activeCPlaneName) }),
        tone: () => 'muted',
        order: 65,
        enabled: () => true,
      })
    }

    /**
     * 工作平面网格状态项：「网格：开 / 关」（P271）。
     *
     * 可点击切换：网格是全局显示偏好，不需要先选对象；与命令
     * `cad3d.cplane.grid.toggle` 走同一份状态/持久化，点完立即 show/hide，
     * 不重建 CPlane 几何、不影响拾取与网格捕捉。
     */
    if (typeof api.registerStatusItem === 'function') {
      gridStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.cplane-grid',
        commandId: 'cad3d.cplane.grid.toggle',
        text: () => cplaneGridStatusText(gridEnabled),
        title: () =>
          t('cad3d.index.cplane-grid-p0-click-to-toggle-affects-display', { p0: gridEnabled ? t('cad3d.index.shown') : t('cad3d.index.hidden') }),
        tone: () => (gridEnabled ? 'ok' : 'muted'),
        order: 65.5,
        enabled: () => true,
        onClick: () => {
          const enabled = toggleCPlaneGrid()
          notify(t('cad3d.index.cplane-grid-p0', { p0: enabled ? t('cad3d.index.shown-2') : t('cad3d.index.hidden-2') }), 'info')
        },
      })
    }

    /**
     * 命名视图状态项：「视图：<name>」/「视图：自由」（P212）。
     *
     * 只读展示（切换入口是「命名视图」命令组）。手动旋转/缩放后
     * `handleViewCameraChanged` 把名字清掉，状态栏不会把自由视角说成已保存视图。
     */
    if (typeof api.registerStatusItem === 'function') {
      viewStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-view',
        commandId: 'cad3d.view.manage',
        text: () => (activeViewName === null ? t('cad3d.index.view-free') : t('cad3d.index.view-p0', { p0: activeViewName })),
        title: () =>
          activeViewName === null
            ? t('cad3d.index.the-current-view-does-not-match-any-named-view')
            : t('cad3d.index.currently-loading-named-view-p0-rotating', { p0: activeViewName }),
        tone: () => (activeViewName === null ? 'muted' : 'ok'),
        order: 73,
        enabled: () => true,
      })
    }

    /**
     * 剖切 / 斑马线 / 显示模式状态项（M7 显示分析）。
     *
     * 三块都只读展示：切换入口是「显示分析」命令组（剖切走对话框）。状态变化
     * 由 `applySectionState` / `setZebraEnabled` / `setDisplayMode` 主动 update，
     * 不在状态栏里再复制一套交互。
     */
    if (typeof api.registerStatusItem === 'function') {
      sectionStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.view-section',
        commandId: 'cad3d.view.section',
        text: () => formatSectionState(sectionState),
        title: () =>
          sectionState.enabled
            ? t('cad3d.index.section-on-cplane-p0-offset-p1-m-p2-click', { p0: cplaneLabel(activeCPlane, activeCPlaneName), p1: sectionState.offset.toFixed(2), p2: sectionState.flipped ? t('cad3d.index.flipped') : '' })
            : t('cad3d.index.section-off-click-section-to-enable'),
        tone: () => (sectionState.enabled ? 'ok' : 'muted'),
        order: 66,
        enabled: () => true,
      })
      zebraStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.view-zebra',
        commandId: 'cad3d.view.zebra',
        text: () => formatZebraState(zebraEnabled),
        title: () => t('cad3d.index.zebra-analysis-shows-black-and-white-stripes-by'),
        tone: () => (zebraEnabled ? 'ok' : 'muted'),
        order: 67,
        enabled: () => true,
      })
      displayStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.view-display',
        commandId: 'cad3d.view.display',
        text: () => formatDisplayState(displayMode),
        title: () => t('cad3d.index.display-mode-click-to-cycle-shaded-wireframe'),
        tone: () => 'muted',
        order: 68,
        enabled: () => true,
      })
    }

    /**
     * Gumball 状态项（P270）：「Gumball：开 / 关」，点击直接切换。
     *
     * 与显示分析的三个只读项不同：这是一个高频开关，状态栏本身就可以点。
     * 关闭只隐藏三轴手柄——选择高亮、移动/旋转/缩放命令都不受影响，title 里
     * 说明清楚，避免用户误以为“关 Gumball = 不能变换”。
     */
    if (typeof api.registerStatusItem === 'function') {
      gumballStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.view-gumball',
        commandId: 'cad3d.gumball.toggle',
        text: () => formatGumballState(gumballState.get().enabled),
        title: () =>
          t('cad3d.index.gumball-toggle-turning-it-off-hides-only-the'),
        tone: () => (gumballState.get().enabled === true ? 'ok' : 'muted'),
        order: 74,
        enabled: () => true,
        onClick: () => {
          void gumballActions.toggle()
        },
      })
    }

    /**
     * 选择过滤器状态项（P200）：「过滤器：类型 3/12 · 图层 全部」。
     *
     * 点击打开过滤器对话框（它是全局偏好，不需要先选对象）；文案与面板
     * `data-role="geo-filter"` 同一份纯函数。
     */
    if (typeof api.registerStatusItem === 'function') {
      filterStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.select-filter',
        commandId: 'cad3d.select.filter',
        text: () => formatFilterState(geoSession.getState().document, selectionFilters.get()),
        title: () => {
          const detail = formatFilterDetail(
            geoSession.getState().document,
            selectionFilters.get(),
          )
          return t('cad3d.index.p0-click-to-open-selection-filter-click-window', { p0: detail })
        },
        tone: () => (isFilterDefault(selectionFilters.get()) ? 'muted' : 'ok'),
        order: 69,
        enabled: () => true,
        onClick: () => {
          void selectActions.filterDialog()
        },
      })
    }

    /**
     * 隐藏/隔离状态项（P200）：「可见：全部 / 隐藏：N 个 / 隔离：N 个（隐藏 M）」。
     *
     * 只读展示（入口是「隐藏/隔离」命令组）：隔离是命令层临时状态，文档里只有
     * 对象级 `style.visible`；这里用 `visibilityState` 区分手隐藏与隔离。
     */
    if (typeof api.registerStatusItem === 'function') {
      visibilityStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-visibility',
        commandId: 'cad3d.edit.hide',
        text: () => visibilityState.text(geoSession.getState().document),
        title: () => visibilityState.detail(geoSession.getState().document),
        tone: () => (visibilityState.get().isolate !== null ? 'ok' : 'muted'),
        order: 70,
        enabled: () => true,
      })
    }

    /** 子对象状态项（P200）：「子对象：关 / 开 / ms-1 面 12」。 */
    if (typeof api.registerStatusItem === 'function') {
      subObjectStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-subobject',
        commandId: 'cad3d.select.subobject',
        text: () => formatSubSelectionState(subSelection.snapshot()),
        title: () => {
          const snapshot = subSelection.snapshot()
          const label = MESH_SUB_MODE_LABELS[snapshot.subMode] ?? t('cad3d.index.sub-object')
          return (
            t('cad3d.index.sub-object-mode-p0-click-the-mesh-to-pick-p1', { p0: label, p1: label }) +
            t('cad3d.index.drag-to-select-in-bulk-esc-clears-selection')
          )
        },
        tone: () => (subSelection.get().mode === true ? 'ok' : 'muted'),
        order: 71,
        enabled: () => true,
      })
    }

    /**
     * 控制点状态项（阶段 A）：「控制点：关 / 开」。
     *
     * 点击等同于「切换控制点」；组数/点数/可增删原因在面板与属性区，
     * 状态栏只保留 Rhino 式的模式开关状态，避免长文案挤爆底栏。
     */
    if (typeof api.registerStatusItem === 'function') {
      controlPointStatusHandle = api.registerStatusItem({
        id: 'bio-plugin-cad3d.geo-controlpoints',
        commandId: 'cad3d.controlpoints.toggle',
        // 选中具体控制点时显示 `控制点 i/N`；否则只显示模式开关。
        text: () =>
          formatControlPointFocusText(
            controlPointPanelInfoFromState(
              geoSession.getState(),
              controlPoints.get().enabled,
            ),
          ),
        title: () => {
          const info = controlPointPanelInfoFromState(
            geoSession.getState(),
            controlPoints.get().enabled,
          )
          return info.detail === '' ? t('cad3d.index.control-point-mode-click-to-toggle') : t('cad3d.index.p0-click-to-toggle', { p0: info.detail })
        },
        tone: () => (controlPoints.get().enabled === true ? 'ok' : 'muted'),
        order: 72,
        enabled: () => true,
        onClick: () => {
          void controlPointActions.toggle()
        },
      })
    }

    /** B-rep 结果变化（新增/清空/显示模式）后功能区要重算 toggle/clear 的启用态。 */
    const unsubscribeBrep = brepSession.subscribe(() => {
      api.refreshRibbon?.()
    })

    /**
     * SDF 会话变化（建树/选对象/预览就绪）：同步视口预览、状态项与功能区。
     *
     * SDF 树不在文档里，`geoSession` 的订阅不会触发它，必须单独订阅；预览由
     * 会话持有，视口只做 three 包装，不反向读 SDF 状态。
     */
    const unsubscribeSdf = sdfSession.subscribe((state) => {
      // P312：树里眼睛关掉的 SDF 对象不画预览；预览本身保留，重新显示即恢复。
      const previewObject =
        state.preview === null || state.preview === undefined
          ? null
          : (Array.isArray(state.objects) ? state.objects : []).find(
              (object) => object.id === state.preview.objectId,
            )
      const hidden = previewObject !== null && previewObject.visible === false
      geoOverlay?.setSdfPreview?.(hidden ? null : state.preview ?? null, state.selectedId ?? null)
      sdfStatusHandle?.update?.()
      api.refreshRibbon?.()
      geoOverlay?.setGumballEnabled?.(gumballState.get().enabled)
    })

    /** 上一次看到的文档引用：只把"文档对象变了"算一次写，选择变化不算。 */
    let lastDocumentRef = null
    const unsubscribeGeo = geoSession.subscribe(() => {
      const nextDocument = geoSession.getState().document
      if (nextDocument !== lastDocumentRef) {
        const first = lastDocumentRef === null
        lastDocumentRef = nextDocument
        // 首屏加载不算用户写；之后的引用变化（命令 / AI / undo / 外部刷新）
        // 都让 dock 的共享版本 +1，AI 提案应用前据此发现"文档已被改过"。
        if (!first && nextDocument !== null) commandDock?.noteDocumentChange?.()
        // M2-B：文档换版后缓存的显示网格可能已对应旧几何；失效的丢掉，再
        // 按新的可见集调度（首屏同样走这里，不阻塞导入/加载）。
        brepTessellation.syncDocument(nextDocument)
        requestBrepTessellationPass(0)
      }
      // 选择变化也重排一次（选中对象优先）；队列非空时 run 会直接返回。
      requestBrepTessellationPass(200)
      // P293：文档变化（拖极点写入/撤销/重开）→ 编辑中的控制网覆盖层跟随文档。
      if (nurbsSurfaceEditTarget !== null) {
        refreshNurbsSurfaceEditOverlay(geoSession.getState())
      }
      geoStatusHandle?.update?.()
      tessellationStatusHandle?.update?.()
      layerStatusHandle?.update?.()
      blockEditStatusHandle?.update?.()
      selectionStatusHandle?.update?.()
      visibilityStatusHandle?.update?.()
      controlPointStatusHandle?.update?.()
      api.refreshRibbon?.()
      // P200/P240：文档/选择变化后，子对象指向的对象若已删除/被过滤掉，就删掉
      // 对应子选择——状态栏不能显示一个点不中的子对象。
      // P254/C2：命令选择阶段（awaitSelection 多组）会临时改写选择（推进到
      // 下一组时清空/只留本组），这不是用户放弃了子对象；保留子选择，让它仍可
      // 作为正在执行的命令的输入。会话结束/取消后选择恢复，下一次真实选择变化
      // 仍走同一套清理。
      if (selectionController?.isActive?.() !== true) {
        const state = geoSession.getState()
        const snapshot = subSelection.snapshot()
        if (snapshot.selections.length > 0) {
          const objects = state.document?.objects ?? []
          const selected = new Set(state.selectedIds)
          const kept = snapshot.selections.filter((selection) => {
            const object = objects.find((candidate) => candidate?.id === selection.objectId)
            return object !== undefined && selected.has(selection.objectId)
          })
          if (kept.length !== snapshot.selections.length) {
            subSelection.setSelections(kept)
          }
        }
      }
      // P172：文档变化 → 曲面内核对账。签名没变时零请求；删除对象/换文档会
      // dispose 旧内核面，避免 worker 里堆积已删除曲面的网格资源。
      void surfaceSession.sync(geoSession.getState().document)
      // P174：曲线内核只对“被求交用到”的对象建曲线；这里负责删除/定义变化的清理。
      void curveSession.sync(geoSession.getState().document)
      // P176：网格内核只对“做过布尔/减面/修复/测量/导出”的对象建网格；这里负责清理。
      void meshSession.sync(geoSession.getState().document)
    })

    // P200：过滤器/子对象是独立的客户端状态，不经过几何会话，单独订阅。
    const unsubscribeFilters = selectionFilters.subscribe(() => {
      filterStatusHandle?.update?.()
      api.refreshRibbon?.()
    })
    const unsubscribeSubSelection = subSelection.subscribe((value) => {
      geoOverlay?.setSubSelection?.(value)
      subObjectStatusHandle?.update?.()
      api.refreshRibbon?.()
    })
    /**
     * P246：预览可能在会话内部被清掉（文档几何变了、对象删了）。此时视口上的
     * 半透明预览不能再留着，否则用户会以为它还能应用。
     */
    const unsubscribeMeshEdit = meshSession.subscribe(() => {
      if (meshSession.pendingEdit() === null && meshEditPromptActive) {
        geoOverlay?.setMeshEditPreview?.(null)
        hideMeshEditPrompt()
      }
    })
    // 隐藏/隔离状态（隔离标记 + 最近隐藏集合）变化：状态栏与面板同一帧刷新。
    const unsubscribeVisibility = visibilityState.subscribe(() => {
      visibilityStatusHandle?.update?.()
      api.refreshRibbon?.()
    })
    // 控制点开关是独立客户端状态：状态栏与功能区按钮启用态同步刷新。
    const unsubscribeControlPoints = controlPoints.subscribe(() => {
      controlPointStatusHandle?.update?.()
      api.refreshRibbon?.()
    })

    /**
     * 验收/脚本调试钩子（与 `window.__draftTools` 同类，保留在客户端）：
     *  - `state()`   当前几何会话快照（document/history/selectedId/selectedIds）；
     *  - `select(id)` 选中对象（null 清空）；
     *  - `project(id)` 用当前相机把对象中心投到**页面 CSS 坐标**，失败 null；
     *  - `layers()` 图层面板行（id/name/count/current/visible/locked/color，P171）；
     *  - `currentLayer()` 当前图层定义（没有图层时 null）；
     *  - `selectLayer(id)` 在图层面板里选中某层（rename/color/delete 的目标）；
     *  - `surfaceState()` 每个曲面对象的内核会话状态（surfaceId/area/loading/error，P172）；
     *  - `polySurfaceState()` 多重曲面文档自带网格摘要（P259，不依赖内核）；
     *  - `meshState()` 每个已建内核网格对象的状态（meshId/loading/error/measure，P176/M5b）；
     *  - `brepState()` B-rep 结果列表 + 显示模式 + 选中体/选中面（P181/M4）；
     *  - `selectBody(id)` / `selectBodies(ids)` 选中实体（截面要两个）；
     *  - `selectFace(faceId)` / `clearFaces()` 在主选中体上拾取/清空面；
     *  - `pickBodyAt(x, y)` 按页面坐标射线拾取实体（返回 bodyId/faceId/triangleIndex）；
     *  - `projectBody(id)` 实体包围盒中心 → 页面 CSS 坐标（点击定位用）；
     *  - `session`   几何文档会话本体，供验收直接调 load/create/undo/layer-*；
     *  - `solidSession` 实体会话（body/选择/内核状态）；
     *  - `surfaceSession` 曲面内核对账会话（验收可 `await sync(doc)` / `retry()`）；
     *  - `meshSession` 网格内核会话（布尔/减面/修复/测量/导出，验收可直接 await）；
     *  - `brepSession` B-rep 编辑会话（apply/tessellate/dispose/clearAll）；
     *  - `selectAll()/selectInvert()/selectNone()/selectMany(ids)` 选择命令（M7）；
     *  - `selectionSummary()` 选中数量与类型（与状态栏/面板同一份统计）；
     *  - `selectInRect(drag, modifiers)` 用当前相机跑一次框选（验收不必算投影）；
     *  - `filters()/setFilters()/setFilterTypes()/setFilterLayer()/resetFilters()`
     *    选择过滤器状态与改写（P200；默认全部类型 + 全部图层）；
     *  - `selectByLayer()/selectByType()` 按当前过滤器选（P200）；
     *  - `hideSelected()/isolateSelected()/showAll()/showSelected()` 隐藏/隔离/显示
     *    （P200，全部走一条 `updateBatch` = 一条 undo）；
     *  - `visibility()` 隐藏集合、隔离状态与状态栏文案（P200）；
     *  - `subObject()/toggleSubObject()/setSubObjectMode()/clearSubSelection()` /
     *    `pickMeshFaceAt(x,y,objectId)` 子对象（网格面）模式与拾取（P200）；
     *  - `gumball()` 当前 Gumball 状态（中心/三轴箭头端点/旋转环/缩放手柄的
     *    页面 CSS 坐标与屏幕方向，P195）；
     *  - `gumballHitAt(x,y)` 用页面坐标探测手柄命中（`{axis,kind}`，kind 为
     *    translate/rotate/scale，按缩放 > 平移 > 旋转 > 中心优先级）；
     *  - `gumballDrag()` 拖拽中的状态（轴/锁定/数值输入/角度/比例，P195）；
     *  - `gumballEnabled()` / `setGumballEnabled(on)` Gumball 开关状态与直接切换
     *    （P270；与命令/状态栏同一份状态，切换会写本机 localStorage 并立即重建）；
     *  - `transform(op)` / `copySelection(delta)` 直接跑一次批量变换/复制（一条 undo）；
     *  - `mirror(plane, mode)` / `array(options)` 直接跑一次镜像/阵列（P211，各一条 undo）；
     *  - `clipboard()` 应用内剪贴板状态（hasContent/size/payload/corrupt，P210）；
     *  - `copyToClipboard()` / `cutToClipboard()` / `pasteFromClipboard()` /
     *    `clearClipboard()` 直接驱动剪贴板命令（与 Ctrl+C/X/V 同一入口，P210）；
     *  - `snapState()` / `snapInfo()` / `snapProbe(x,y)` 捕捉开关、当前标记与候选屏幕位置；
     *  - `setSnapRadius(px)` / `setSnapType(type, on)` / `armSnapOneShot()` 捕捉设置（P197）；
     *  - `projectPoint([x,y,z])` 世界坐标 → 页面 CSS 坐标（验收定位候选点，P197）；
     *  - `cplane()` / `setCPlane(plane)` / `cplanePreset(name)` 工作平面状态与切换（M7）；
     *  - `gridEnabled()` / `setGridEnabled(enabled)` / `cplaneGrid()` 网格显隐与视口
     *    快照（P271，与命令/状态栏同一份状态并写 localStorage）；
     *  - `cplanePick()` / `cplaneSaved()` / `cplaneSave(name)` / `cplaneLoad(name)` /
     *    `cplaneDelete(name)` / `cplaneRename(from,to)` 三点拾取进度与命名存储（P198）；
     *  - `geoPick()` 点选控制器状态（命令拾取模式/已选 id，排查拾取被谁打断）；
     *  - `viewState()` / `setSection(values)` / `setDisplayMode(mode)` / `toggleZebra()`
     *    剖切、斑马线、显示模式状态与切换（M7 显示分析）；
     *  - `commandLine` 命令行控制（open/close/isOpen/run/history，M7；
     *    P199 增加 `dropdown()` 补全快照、`aliases()` 自定义别名、`lastCommand()`）；
     *  - `zoomExtents()` / `setView(name)` / `cameraState()` / `setCameraState(state)`
     *    取景、标准视图与相机快照（P212）；`viewportDiagnostics()` 读左上角
     *    坐标轴 gizmo 的落点（P294；与渲染共用一份 `gizmoLayout`）；
     *  - `groupNames()` / `groupOfSelection()` / `groupMembers(name)` /
     *    `groupSelection(name)` / `ungroupSelection()` / `selectGroup()` 编组（P212）；
     *  - `namedView()` / `saveView(name)` / `loadView(name)` / `deleteView(name)` /
     *    `renameView(from,to)` / `listViews()` 命名视图（P212，本机存储）；
     *  - `aiTools()` 客户端注册表里 `cad.*` 的摘要（M8/P189，验收与调试用）；
     *  - `callAiTool(name, args, options)` 经注册表调用一条工具——确认闸门、
     *    错误折返与 AI 助手走的是同一条路径。
     */
    /** 命令标签 / 浮层命令行的下拉快照统一形状（P199 验收脚本继续可用）。 */
    function commandLineDropdownSnapshot() {
      if (commandDock !== null) {
        const snapshot = commandDock.dropdown()
        const rows = Array.isArray(snapshot?.rows) ? snapshot.rows : []
        const index = Number.isInteger(snapshot?.index) ? snapshot.index : 0
        return {
          open: snapshot?.active === true,
          active: snapshot?.active === true,
          count: rows.length,
          index,
          selected: rows[index] ?? null,
          items: rows,
        }
      }
      return (
        commandLine?.dropdown?.() ?? {
          open: false,
          active: false,
          count: 0,
          index: 0,
          selected: null,
          items: [],
        }
      )
    }

    const debugHook = {
      state: () => geoSession.getState(),
      /** P227：左栏项目浏览器的只读快照（页签/筛选/历史缓存）。 */
      projectBrowser: () =>
        typeof projectBrowser.getState === 'function' ? projectBrowser.getState() : null,
      select: (id) => {
        geoSession.select(typeof id === 'string' ? id : null)
        return geoSession.getState().selectedId
      },
      project: (id) => (geoOverlay === null ? null : geoOverlay.project(id)),
      layers: () => layerRows(geoSession.getState().document),
      currentLayer: () => currentLayer(geoSession.getState().document) ?? null,
      selectLayer: (id) => geoSession.selectLayer(typeof id === 'string' ? id : null),
      surfaceState: () => surfaceSession.state(),
      /** P289：曲面命令行提示会话（步骤/默认值/选项/预览是否进视口）。 */
      surfacePrompt: () => surfacePromptSession?.state?.() ?? null,
      /** P289：视口里的曲面预览图层（证明预览网格真的进了渲染层）。 */
      surfacePreview: () => geoOverlay?.surfacePreviewInfo?.() ?? null,
      /** P297：网格命令行提示会话（步骤/默认值/预览/选择是否有效）。 */
      meshPrompt: () => meshPromptSession?.state?.() ?? null,
      /** P297：直接驱动提示输入（验收/调试；真实交互走 dock 输入框）。 */
      meshPromptInput: (text) => meshPromptSession?.submitInput?.(text) ?? null,
      meshPromptEnter: () => meshPromptSession?.submitEnter?.() ?? null,
      meshPromptBackspace: () => meshPromptSession?.backspace?.() === true,
      meshPromptCancel: () => meshPromptSession?.cancel?.() === true,
      meshPromptStart: (kind, options) =>
        meshPromptSession?.start?.(kind, options ?? {}) ?? null,
      /** P298：曲线编辑提示会话（步骤/目标/预览/拾取点）。 */
      curvePrompt: () => curvePromptSession?.state?.() ?? null,
      curvePromptInput: (text) => curvePromptSession?.submitInput?.(text) ?? null,
      curvePromptEnter: () => curvePromptSession?.submitEnter?.() ?? null,
      curvePromptBackspace: () => curvePromptSession?.backspace?.() === true,
      curvePromptCancel: () => curvePromptSession?.cancel?.() === true,
      curvePromptStart: (kind, options) =>
        curvePromptSession?.start?.(kind, options ?? {}) ?? null,
      /** P298：直接驱动“视口点选目标段/端部/拾取点”（验收用）。 */
      curvePromptPick: (objectId, point) =>
        curvePromptSession?.pickAt?.(objectId, point) ?? Promise.resolve(null),
      /** P298：旧对话框/参数入口（默认主入口已改为命令行提示）。 */
      legacyCurveDialog: (kind) => legacyCurveDialog(kind),
      /** P298：曲线编辑预览（点 + 多条折线；证明预览真的进了渲染层）。 */
      curvePreview: () => geoOverlay?.drawPreviewInfo?.() ?? null,
      /** P298 调试：直接设一份曲线预览（验收/定位用）。 */
      curvePreviewSet: (preview) => curvePromptSetPreview(preview ?? null),
      /** P297：最近一次网格导出（文件名/格式/字节数，证明字节来自内核）。 */
      meshExport: () => lastMeshExport,
      /** P297：文档网格的几何摘要（验收断言 a/b 顺序、体积/包围盒/三角数）。 */
      meshInfo: (id) => {
        const object = findObject(geoSession.getState().document, id)
        if (object === undefined || object.kind !== 'mesh') return null
        const bounds = meshBoundsOf(object)
        const volume = meshVolumeOf(object)
        const area = meshAreaOf(object)
        return {
          id: object.id,
          triangleCount: Number.isFinite(object.triangleCount)
            ? object.triangleCount
            : undefined,
          vertexCount: Number.isFinite(object.vertexCount) ? object.vertexCount : undefined,
          bounds: bounds ?? null,
          volume: Number.isFinite(volume) ? volume : null,
          area: Number.isFinite(area) ? area : null,
          quad: object.quad ?? null,
        }
      },
      /** P297：旧对话框入口（默认主入口已改为命令行提示）。 */
      legacyMeshDialog: (kind) => legacyMeshDialog(kind),
      /** P259：多重曲面的文档自带显示网格（不依赖内核）。 */
      polySurfaceState: () => {
        const data = buildDrawData(geoSession.getState().document)
        return data.surfaces
          .filter((surface) => surface.kind === 'polysurface')
          .map((surface) => ({
            id: surface.id,
            vertexCount: Math.floor((surface.positions?.length ?? 0) / 3),
            triangleCount: Math.floor((surface.indices?.length ?? 0) / 3),
            edgeCount: Array.isArray(surface.edges) ? surface.edges.length : 0,
            faceCount: surface.faceCount ?? 0,
            area: surface.area ?? null,
            bounds: surface.bounds ?? null,
            visible: surface.visible === true,
            // P261：逐面区间/颜色与边相邻面（验收断言面选择映射与逐面样式）。
            faceRangesMapped: surface.faceRangesMapped === true,
            faces: Array.isArray(surface.faces)
              ? surface.faces.map((face) => ({
                  index: face.index,
                  area: face.area,
                  triangleStart: face.triangleStart,
                  triangleEnd: face.triangleEnd,
                  color: face.color ?? null,
                }))
              : [],
            edges: Array.isArray(surface.edges)
              ? surface.edges.map((edge) => ({
                  pointCount: Array.isArray(edge.points) ? edge.points.length / 3 : 0,
                  faceIndices: Array.isArray(edge.faceIndices) ? [...edge.faceIndices] : [],
                }))
              : [],
            faceColors: describeObject(geoSession.getState().document, surface.id)?.faceColors ?? null,
          }))
      },
      curveState: () => curveSession.state(),
      meshState: () => meshSession.state(),
      /** P245：SDF 客户端会话状态（树/选择/预览/错误）与视口预览摘要。 */
      sdfState: () => sdfSession.getState(),
      sdfPreviewInfo: () => (geoOverlay === null ? null : geoOverlay.sdfPreviewInfo?.() ?? null),
      sdfAddPrimitive: (kind, params) => sdfSession.addPrimitive(kind, params),
      sdfCombine: (op, firstId, secondId, params) =>
        sdfSession.addCombine(op, firstId, secondId, params),
      sdfTransform: (op, id, params) => sdfSession.applyTransform(op, id, params),
      sdfSetResolution: (value) => sdfSession.setResolution(value),
      sdfSetBounds: (bounds) => sdfSession.setBounds(bounds),
      sdfSelect: (id) => sdfSession.select(id),
      sdfPreview: () => sdfSession.preview(),
      sdfToMesh: () => sdfSession.toMesh(),
      brepState: () => {
        const solid = session.getState()
        return {
          ...brepSession.state(),
          selectedBodyId: solid.selectedBodyId,
          selectedBodyIds: [...solid.selectedBodyIds],
          selectedFaceIds: [...solid.selectedFaceIds],
        }
      },
      selectBody: (id) => session.selectBody(id ?? null),
      selectBodies: (ids) => session.selectBodies(ids ?? null),
      selectFace: (faceId) => session.selectFace(faceId),
      clearFaces: () => session.clearFaces(),
      pickBodyAt: (x, y) => (view === null ? null : view.pickBody?.(x, y) ?? null),
      projectBody: (id) => (view === null ? null : view.projectBody?.(id) ?? null),
      brepObjectCount: () => (view === null ? 0 : view.brepObjectCount?.() ?? 0),
      // M2-B：中性 Brep 显示三角化的验收/调试入口。
      //  - state：队列/在飞/完成/失败/预算/三角总数（状态栏同一份）；
      //  - info(id)：该 brep 的排队/失败原因/三角数；
      //  - meshInfo(id)：视口里是否真的拿到了网格（缓存，不代表文档字段）；
      //  - candidates：当前相机下会入队的可见 brep（只读，不排队）；
      //  - pass：立即按当前可见集调度一次；retry：手动重试失败项。
      brepTessellationState: () => brepTessellation.state(),
      setBrepTessellationBudget: (value) => brepTessellation.setBudget(value),
      brepTessellationInfo: (id) => brepTessellation.info(id),
      brepTessellationPass: () => {
        runBrepTessellationPass()
        return brepTessellation.state()
      },
      brepTessellationRetry: (id) => {
        const state = geoSession.getState()
        const object = state.document?.objects?.find((candidate) => candidate?.id === id)
        if (object?.kind !== 'brep') return false
        const retried = brepTessellation.retry(id, { brep: object.brep, priority: -1 })
        if (retried) requestBrepTessellationPass(0)
        return retried
      },
      brepMeshCandidates: (options) =>
        geoOverlay?.collectBrepTessellationCandidates?.({
          ...(options ?? {}),
          selectedIds: geoSession.getSelectedIds(),
        }) ?? [],
      brepMeshInfo: (id) =>
        geoOverlay?.brepMeshInfo?.(id) ?? { cached: false, triangleCount: 0, vertexCount: 0 },
      /** 验收：对某个 brep 再触发一次“网格到达”切换，返回是否画上。 */
      brepUpdateMesh: (id) => geoOverlay?.updateBrepMesh?.(id) ?? false,
      // 视口里真实画了什么（bbox 拾取盒 vs 可见网格 vs 合批条目）——验收用。
      brepVisualInfo: (id) =>
        geoOverlay?.brepVisualInfo?.(id) ?? {
          objects: 0,
          meshObjects: 0,
          bboxPicks: 0,
          batched: false,
          batchedEntry: false,
        },
      /** M3 验收：运行时开关 bbox 合批（同一场景前后对比 draw calls/FPS）。 */
      setBrepBatchEnabled: (enabled) =>
        geoOverlay?.setBrepBatchEnabled?.(enabled) ?? null,
      /** M3 性能诊断：客户端网格处理/flush 累计耗时。 */
      brepMeshUpdateStats: () => geoOverlay?.brepMeshUpdateStats?.() ?? null,
      /** M3：bbox 占位合批摘要（records/分组/draw calls/拾取代理/单元格）。 */
      brepBatchInfo: () =>
        geoOverlay?.brepBatchInfo?.() ?? {
          active: false,
          enabled: false,
          threshold: 0,
          records: 0,
          groups: 0,
          drawObjects: 0,
          pickProxies: 0,
          vertices: 0,
          edgeSegments: 0,
          triangles: 0,
        },
      // M7 选择/变换：验收脚本可直接驱动这些入口（也可用真实鼠标事件）。
      selectedIds: () => geoSession.getSelectedIds(),
      selectionSummary: () => {
        const state = geoSession.getState()
        return selectionSummary(state.document, state.selectedIds)
      },
      selectMany: (ids) => geoSession.selectMany(Array.isArray(ids) ? ids : []),
      // P242：命令选择会话（awaitSelection）状态与直接输入，验收/调试用。
      commandSession: () => selectionController?.state?.() ?? null,
      commandSessionInput: (text) => selectionController?.submitInput?.(text) ?? null,
      commandSessionCancel: (options) => selectionController?.cancel?.(options) === true,
      // P256/C4：选择阶段收尾动作与「重复上一命令」（验收/调试直接驱动）。
      commandSessionBackspace: () => selectionController?.backspace?.() === true,
      commandSessionReselect: (options) => selectionController?.reselect?.(options) ?? null,
      commandSessionIgnoreInvalid: (options) =>
        selectionController?.ignoreInvalid?.(options) ?? null,
      repeatLastCommand: () => repeatLastCommand(),
      lastCommand: () => commandDock?.lastCommand?.() ?? commandLine?.lastCommand?.() ?? null,
      selectAll: () => editActions.selectAll(),
      selectInvert: () => editActions.selectInvert(),
      selectNone: () => editActions.selectNone(),
      // P241 块：定义/实例快照 + 覆盖层渲染摘要 + 直接驱动炸开（验收/调试）。
      blockDefinitions: () => {
        const document = geoSession.getState().document
        return blockDefinitionsIn(document).map((definition) => ({
          id: definition.id,
          name: typeof definition.name === 'string' ? definition.name : '',
          objectCount: Array.isArray(definition.objects) ? definition.objects.length : 0,
          instanceCount: blockDefinitionInstanceCount(document, definition.id),
          nested:
            Array.isArray(definition.objects) &&
            definition.objects.some((inner) => inner?.kind === 'block-instance'),
        }))
      },
      blockInstances: () => {
        const document = geoSession.getState().document
        return blockInstancesIn(document).map((instance) => {
          const definition = findBlockDefinition(document, instance.definitionId)
          const transform = blockInstanceTransform(instance)
          return {
            id: instance.id,
            definitionId: instance.definitionId,
            definitionName: typeof definition?.name === 'string' ? definition.name : '',
            insert: [...transform.insert],
            rotation: transform.rotation,
            scale: [...transform.scale],
          }
        })
      },
      blockInfo: () => (geoOverlay === null ? null : geoOverlay.blockInfo?.() ?? null),
      explodeBlock: (id) => blockActions.explode(id),
      // P251/B3：块定义编辑会话 + 打开/保存/取消（验收/调试）。
      blockEdit: () => geoSession.getState().blockEdit,
      openBlockDefinition: (id) => blockActions.editDefinition(id),
      saveBlockEdit: (name) => blockActions.saveEdit(name),
      cancelBlockEdit: () => blockActions.cancelEdit(),
      renameBlockDefinition: (id) => blockActions.renameDefinition(id),
      deleteBlockDefinition: (id) => blockActions.deleteDefinition(id),
      // P212 编组：组名列表/当前选择的共同组/直接驱动三条命令。
      groupNames: () => groupNamesInDocument(geoSession.getState().document),
      groupOfSelection: () => groupOf(selectedObjects(geoSession.getState()), geoSession.getState().document),
      groupMembers: (name) => groupMembers(geoSession.getState().document, name),
      /** 直接给当前选择编组（验收/脚本；功能区走对话框同一补丁函数）。 */
      groupSelection: async (name) => {
        const state = geoSession.getState()
        const built = groupActionForSelection(state.document, selectedObjectIds(state), name)
        if (built.ok !== true) return built
        const result = await geoSession.applyGroups([built.action])
        if (result.ok !== true) return result
        return { ok: true, id: result.id, name: built.name, count: built.ids.length, ids: built.ids }
      },
      /** 文档组只读快照（R6 验收/调试）：id/name/成员。 */
      groups: () =>
        documentGroupList(geoSession.getState().document).map((group) => ({
          id: group.id,
          name: group.name,
          objectIds: [...group.objectIds],
        })),
      ungroupSelection: () => groupActions.ungroup(),
      selectGroup: () => groupActions.selectGroup(),
      renameGroup: (id) => groupActions.rename(id),
      deleteGroup: (id) => groupActions.delete(id),
      migrateLegacyGroups: () => groupActions.migrate(),
      // R6 选择集：命名选择（文档结构之外），保存/恢复/改名/删除都走批量接口。
      selectionSets: () => selectionSetRows(geoSession.getState().document),
      saveSelectionSet: async (name) => {
        const state = geoSession.getState()
        const built = selectionSetActionForSelection(state.document, selectedObjectIds(state), name)
        if (built.ok !== true) return built
        const result = await geoSession.applySelectionSets([built.action])
        if (result.ok !== true) return result
        return {
          ok: true,
          id: result.id,
          name: built.name,
          count: built.count,
          replaced: built.replaced,
        }
      },
      restoreSelectionSet: (id) => restoreSelectionSetAction(id),
      renameSelectionSet: (id, name) => {
        const set = selectionSetRows(geoSession.getState().document).find((row) => row.id === id)
        return set === undefined
          ? { ok: false, message: `选择集 ${id} 不存在。` }
          : geoSession.applySelectionSets([{ op: 'update', id, name }])
      },
      deleteSelectionSet: (id) => selectionSetActions.delete(id),
      // P200 选择过滤器：状态、直接改值、命令动作与对话框入口。
      filters: () => ({
        ...selectionFilters.get(),
        text: formatFilterState(geoSession.getState().document, selectionFilters.get()),
        detail: formatFilterDetail(geoSession.getState().document, selectionFilters.get()),
        isDefault: isFilterDefault(selectionFilters.get()),
      }),
      setFilters: (next) => selectionFilters.set(next ?? {}),
      setFilterTypes: (types) => selectionFilters.setTypes(types),
      setFilterLayer: (layerId) => selectionFilters.setLayer(layerId ?? null),
      resetFilters: () => selectionFilters.reset(),
      openSelectFilter: () => selectActions.filterDialog(),
      selectByLayer: () => selectActions.byLayer(),
      selectByType: () => selectActions.byType(),
      // P200 隐藏/隔离：命令动作与状态（隐藏集合决定「显示选中」能恢复什么）。
      hideSelected: () => selectActions.hide(),
      isolateSelected: () => selectActions.isolate(),
      showAll: () => selectActions.showAll(),
      showSelected: () => selectActions.showSelected(),
      visibility: () => ({
        ...visibilityState.get(),
        hiddenIds: hiddenObjectIds(geoSession.getState().document),
        text: visibilityState.text(geoSession.getState().document),
        detail: visibilityState.detail(geoSession.getState().document),
      }),
      // P200 子对象：模式/当前面/高亮，以及按页面坐标直接拾取网格面（验收用）。
      subObject: () => ({
        ...subSelection.snapshot(),
        overlay: geoOverlay?.subSelectionInfo?.() ?? null,
        meshEdgeHighlight: geoOverlay?.meshEdgeHighlightInfo?.() ?? null,
      }),
      toggleSubObject: () => selectActions.toggleSubObject(),
      setSubObjectMode: (on) => subSelection.setMode(on === true),
      setSubMode: (mode) => selectActions.meshSelectMode(mode),
      clearSubSelection: () => subSelection.clearSelection(),
      /** 验收/调试：直接写入子选择（真实交互仍走鼠标拾取/框选）。 */
      setMeshSubSelections: (selections) =>
        subSelection.setSelections(Array.isArray(selections) ? selections : []),
      // 子对象拾取/框选/边高亮：验收可以直接驱动，不依赖鼠标；实际交互走同一套函数。
      pickMeshSubObjectAt: (x, y, kind, objectId) =>
        geoOverlay?.pickMeshSubObjectAt?.(x, y, kind, objectId) ?? null,
      // P261：多重曲面面/边拾取（验收直接驱动，与鼠标同一份实现）。
      pickPolySurfaceSubObjectAt: (x, y, kind, objectId) =>
        geoOverlay?.pickPolySurfaceSubObjectAt?.(x, y, kind, objectId) ?? null,
      /**
       * 普通对象拾取（诊断/验收用）：返回 {id,kind,distance,locked?}。
       * P310：可传第三个参数 `{kinds}` 只接受这些对象 kind（子对象命令用，
       * 不允许的命中被穿透）。
       */
      pickAt: (x, y, options) => geoOverlay?.pickAt?.(x, y, options) ?? null,
      subObjectBoxSelect: (drag, kind, modifiers) =>
        geoOverlay?.subObjectBoxSelect?.(drag, kind, modifiers) ?? null,
      highlightMeshEdges: (objectId, kind) => selectActions.meshEdgeHighlight(objectId, kind),
      meshEdgeHighlight: () => geoOverlay?.meshEdgeHighlightInfo?.() ?? null,
      /** M1 Weld/清理预留：当前子选择 → 按对象分组的顶点/边/三角索引。 */
      meshEditSelection: () => collectMeshEditTarget(subSelection.snapshot().selections),
      commitSubObjectTransform: (request) => commitSubObjectTransform(request),
      extrudePolyMeshFaces: (options) => extrudePolyMeshFacesAction(options),
      mergePolyMeshFaces: () => mergePolyMeshFacesAction(),
      polyMeshEdit: {
        join: (objectIds, options) => joinPolyMeshesAction(objectIds, options),
        explode: (objectId, options) => explodePolyMeshAction(objectId, options),
        weld: (objectId, options) => weldOrUnweldPolyAction('weld', objectId, options),
        unweld: (objectId, options) => weldOrUnweldPolyAction('unweld', objectId, options),
        splitFace: (objectId, options) => runPolyM3PatchAction('splitFace', objectId, options),
        knifeCut: (objectId, options) => runPolyM3PatchAction('knifeCut', objectId, options),
        loopCut: (objectId, options) => runPolyM3PatchAction('loopCut', objectId, options),
        collapseEdge: (objectId, options) => runPolyM3PatchAction('collapseEdge', objectId, options),
      },
      // P246/M1 网格编辑：预览/应用/取消/边界提取与视口预览状态（验收/调试）。
      meshEditState: () => ({
        pending: meshSession.pendingEdit(),
        promptActive: meshEditPromptActive,
        preview: geoOverlay?.meshEditPreviewInfo?.() ?? null,
      }),
      meshPreviewEdit: (op, options, objectId) => {
        const run = async () => {
          if (typeof objectId === 'string' && objectId !== '') {
            return meshSession.previewEdit(objectId, op, options)
          }
          return runMeshEditPreview(op, options)
        }
        return run()
      },
      meshApplyEdit: (objectId) => {
        const pending = meshSession.pendingEdit()
        const id = typeof objectId === 'string' && objectId !== '' ? objectId : pending?.objectId
        if (typeof id !== 'string' || id === '') {
          return Promise.resolve({ ok: false, code: 'mesh-no-preview', message: '没有待应用的预览。' })
        }
        return meshSession.applyEdit(id).then((result) => {
          if (result.ok === true) {
            geoOverlay?.setMeshEditPreview?.(null)
            hideMeshEditPrompt()
          }
          return result
        })
      },
      meshPreviewBoolean: (aId, bId, op) => meshSession.previewBoolean(aId, bId, op),
      meshPreviewSplit: (options, objectId) => {
        if (typeof objectId === 'string' && objectId !== '') {
          return meshSession.previewSplit(objectId, options)
        }
        return runMeshSplitPreview(options)
      },
      meshPreviewTrim: (options, objectId) => {
        if (typeof objectId === 'string' && objectId !== '') {
          return meshSession.previewTrim(objectId, options)
        }
        return runMeshTrimPreview(options)
      },
      meshPreviewJoin: (objectIds, options) =>
        Array.isArray(objectIds)
          ? meshSession.previewJoin(objectIds, options)
          : runMeshJoinPreview(options),
      meshExtractEdges: (options, objectId) => {
        if (typeof objectId === 'string' && objectId !== '') {
          return meshSession.extractEdgesToDocument(objectId, options)
        }
        return runMeshExtractEdges(options)
      },
      meshClearEdit: () => meshSession.clearEdit(),
      meshBoundary: (objectId) => {
        const run = async () => {
          if (typeof objectId === 'string' && objectId !== '') {
            return meshSession.boundaryObject(objectId)
          }
          return runMeshBoundary()
        }
        return run()
      },
      // 控制点（阶段 A）：模式/覆盖层计数/面板摘要，以及直接驱动一次增删动作。
      controlPoints: () => {
        const state = geoSession.getState()
        const enabled = controlPoints.get().enabled
        const centroid = controlPointCentroid(
          state.document,
          state.controlPointSelectionSet,
        )
        return {
          enabled,
          text: formatControlPointState(enabled),
          selection: state.controlPointSelection ?? null,
          selectionSet: state.controlPointSelectionSet.map((entry) => ({ ...entry })),
          selectedCount: state.controlPointSelectionSet.length,
          selectedCurveCount: new Set(
            state.controlPointSelectionSet.map((entry) => entry.curveId),
          ).size,
          centroid: centroid.ok === true ? [...centroid.center] : null,
          nudgeStep: controlPointNudgeStep,
          movePrompt: controlPointMovePrompt !== null,
          gumballTarget:
            geoOverlay?.gumballInfo?.()?.target ?? null,
          overlay: geoOverlay?.controlPointInfo?.() ?? null,
          panel: controlPointPanelInfoFromState(state, enabled),
          focus: controlPointFocus(
            state.document,
            state.selectedIds,
            state.controlPointSelection ?? null,
          ),
          focusObjectIds: controlPointFocusObjectIds(
            state.document,
            state.selectedIds,
            state.controlPointSelection ?? null,
            state.controlPointSelectionSet,
          ),
        }
      },
      setControlPoints: (on) => controlPointActions.setMode(on),
      pointsOn: () => controlPointActions.pointsOn(),
      pointsOff: () => controlPointActions.pointsOff(),
      toggleControlPoints: () => controlPointActions.toggle(),
      insertControlPoint: () => controlPointActions.insert(),
      deleteControlPoint: () => controlPointActions.delete(),
      controlPointGroups: (objectId) =>
        controlPointGroups(geoSession.getState().document, objectId),
      controlNetSegments: (objectId) =>
        controlNetSegments(geoSession.getState().document, objectId),
      // 虚拟控制点选中/拖动/屏幕坐标：验收用真实鼠标事件前先拿到标记位置。
      selectControlPoint: (curveId, groupIndex, pointIndex) =>
        geoSession.selectControlPoint(curveId, groupIndex, pointIndex),
      /** P292：多选（mode=replace/append/remove/toggle）。 */
      selectControlPoints: (entries, options) =>
        geoSession.selectControlPoints(entries, options ?? { mode: 'replace' }),
      clearControlPointSelection: () => geoSession.clearControlPointSelection(),
      controlPointSelection: () => geoSession.getControlPointSelection(),
      controlPointSelectionSet: () => geoSession.getControlPointSelectionSet(),
      controlPointCentroid: () => {
        const state = geoSession.getState()
        const centroid = controlPointCentroid(
          state.document,
          state.controlPointSelectionSet,
        )
        return centroid.ok === true
          ? { center: [...centroid.center], count: centroid.count }
          : null
      },
      controlPointMarkers: () => geoOverlay?.controlPointMarkers?.() ?? [],
      controlPointDragInfo: () => geoOverlay?.controlPointDragInfo?.() ?? null,
      /** P292：框选控制点（窗口/交叉），返回命中集合。 */
      controlPointBoxSelect: (drag, modifiers) =>
        geoOverlay?.controlPointBoxSelect?.(drag, modifiers ?? {}) ?? {
          ok: false,
          reason: '三维视口尚未就绪。',
        },
      /** P292：按世界增量移动选中控制点（一条 undo）。 */
      moveControlPoints: (delta) => moveControlPointsBy(delta),
      /** P292：命令行坐标移动（dx,dy,dz / @dx,dy / w x,y,z）。 */
      moveControlPointsInput: (text) => moveControlPointsInput(text),
      /** P292：Gumball 等价变换（调试/验收可绕开真实鼠标）。 */
      transformControlPoints: (op, entries) =>
        applyControlPointTransform(op, Array.isArray(entries) ? { entries } : {}),
      /** P292：方向键微调（direction 同 controlPointNudgeDelta）。 */
      nudgeControlPoints: (direction, options) =>
        nudgeControlPoints(direction, options ?? {}),
      controlPointNudgeStep: () => controlPointNudgeStep,
      setControlPointNudgeStep: (value) => setControlPointNudgeStep(value),
      startControlPointMove: () => startControlPointMoveInput(),
      cancelControlPointMove: () => cancelControlPointMovePrompt(),
      dragControlPoint: (curveId, groupIndex, pointIndex, position) => {
        const point = { curveId, groupIndex, pointIndex }
        return commitControlPointDrag(point, position)
      },
      dragControlPoints: (moves) => commitControlPointsDrag(moves),
      // NURBS（阶段 B）：摘要 + 采样折线 + 控制点组/控制网，验收不必再读内部结构。
      // 实际画出的曲线（非模型数据）：验收确认 NURBS 确实进入绘制层。
      drawnCurves: () => geoOverlay?.curveInfo?.() ?? null,
      // P295：大文档合批快照（分块/段数/拾取代理/是否复用几何/重建次数）。
      batchInfo: () => geoOverlay?.batchInfo?.() ?? null,
      // P2：最近一次场景增量结果（是否增量/回退原因）与渲染摘要（一致性验收）。
      sceneDeltaInfo: () => geoOverlay?.sceneDeltaInfo?.() ?? null,
      sceneDigest: () => geoOverlay?.sceneDigest?.() ?? null,
      /** P301：单个对象在渲染层的真实显示态（高亮/取消是否真的落到材质）。 */
      objectVisual: (id) => geoOverlay?.objectVisual?.(id) ?? null,
      /** P267：视口实际画出的多段线（顶点/线段数），验证据此确认偶数段没丢。 */
      polylineRender: () => geoOverlay?.polylineRenderInfo?.() ?? null,
      // 注释（P217）：实际画出的标签/线段 + 文档摘要 + 只读测量结果。
      annotations: () => geoOverlay?.annotationInfo?.() ?? null,
      annotation: (objectId) => {
        const state = geoSession.getState()
        const id =
          typeof objectId === 'string' && objectId !== '' ? objectId : state.selectedId
        const summary = describeObject(state.document, id)
        if (summary === null || isAnnotationKind(summary.kind) !== true) return null
        return {
          summary,
          resolved: resolveAnnotation(state.document, findObject(state.document, id)),
        }
      },
      annotationMeasurement: () => annotationMeasurements.get(),
      clearAnnotationMeasurement: () => annotationMeasurements.clear(),
      nurbs: (objectId) => {
        const state = geoSession.getState()
        const id =
          typeof objectId === 'string' && objectId !== '' ? objectId : state.selectedId
        const object = findObject(state.document, id)
        if (object === undefined || object.kind !== 'nurbs-curve') return null
        const groupInfo = controlPointGroups(state.document, object.id)
        return {
          objectId: object.id,
          summary: describeObject(state.document, object.id),
          sample: sampleCurveObject(state.document, object),
          groups: groupInfo.groups,
          editable: groupInfo.editable,
          reason: groupInfo.reason,
          netSegments: controlNetSegments(state.document, object.id),
        }
      },
      pickMeshFaceAt: (x, y, objectId) =>
        geoOverlay === null ? null : geoOverlay.pickMeshFaceAt?.(x, y, objectId) ?? null,
      selectInRect: (drag, modifiers) =>
        geoOverlay === null
          ? { ok: false, message: '三维视口尚未就绪。' }
          : geoOverlay.selectByRect?.(drag, modifiers) ?? {
              ok: false,
              message: '当前视口不支持框选。',
            },
      gumball: () => (geoOverlay === null ? null : geoOverlay.gumballInfo?.() ?? null),
      /** P312：命令注册表 id 清单（验收断言“移动点/网格交换入口已移除”）。 */
      commandIds: () => [...commandRegistry.keys()],
      /** P312：命令提示文本（验收断言 Rhino 风格提示）。 */
      commandHint: (commandId) => {
        const command = commandRegistry.get(commandId)
        return typeof command?.hint === 'string' ? command.hint : ''
      },
      /** P312：实体世界包围盒（Gumball 中心/框选验收）。 */
      bodyInfo: (bodyId) => (geoOverlay === null ? null : geoOverlay.bodyInfo?.(bodyId) ?? null),
      gumballHitAt: (x, y) =>
        geoOverlay === null ? null : geoOverlay.gumballHitAt?.(x, y) ?? null,
      gumballDrag: () => (geoOverlay === null ? null : geoOverlay.gumballDragInfo?.() ?? null),
      // P270：开关状态与直接切换（与命令/状态栏同一入口；silent 不弹提示）。
      gumballEnabled: () => gumballState.get().enabled,
      setGumballEnabled: (on) => setGumballEnabled(on, { silent: true }).enabled,
      // M7 捕捉/视图：验收脚本读标记、开关与相机姿态。
      snapState: () => snapSettings.get(),
      snapInfo: () => (geoOverlay === null ? null : geoOverlay.snapInfo?.() ?? null),
      snapProbe: (x, y) => (geoOverlay === null ? null : geoOverlay.snapProbe?.(x, y) ?? null),
      toggleSnap: () => editActions.toggleSnap(),
      // P197 捕捉设置：验收脚本直接改半径/类型/单次（与对话框写的是同一份状态）。
      setSnapRadius: (px) => snapSettings.setRadiusPx(px),
      setSnapType: (type, on) => snapSettings.setType(type, on !== false),
      setSnapTypes: (overrides) => snapSettings.setTypes(overrides),
      armSnapOneShot: () => editActions.snapOneShot(),
      openSnapSettings: () => editActions.snapSettings(),
      projectPoint: (point) =>
        geoOverlay === null ? null : geoOverlay.projectPoint?.(point) ?? null,
      // M7 工作平面：验收脚本可读当前平面，或直接切预设/自定义平面。
      // P198 起带命名状态与本机存储入口（保存/加载/删除/重命名都走真实函数）。
      cplane: () => ({
        ...activeCPlane,
        label: cplaneLabel(activeCPlane, activeCPlaneName),
        text: cplaneStatusText(activeCPlane, activeCPlaneName),
        savedName: activeCPlaneName,
        storageAvailable: cplaneStorage !== null,
        gridEnabled,
        viewport: geoOverlay?.getCPlane?.() ?? null,
      }),
      setCPlane: (plane, name) => applyCPlane(plane, name ?? null),
      cplanePreset: (name) => setCPlanePreset(name),
      /** P271：网格显示开关（与命令/状态栏同一份状态，写 localStorage）。 */
      gridEnabled: () => gridEnabled,
      setGridEnabled: (enabled) => setCPlaneGridEnabled(enabled === true),
      /** P271：视口网格快照（present/visible/generation），验收断言“开关不重建”。 */
      cplaneGrid: () => geoOverlay?.cplaneGridInfo?.() ?? null,
      /** 三点拾取状态（active/stage/points/hint），验收断言 Esc 与退化重拾用。 */
      cplanePick: () => ({ ...cplanePointPicker.state(), active: cplanePickActive }),
      cplaneSaved: () => cplaneStore.list(),
      /** 点选控制器状态（命令拾取模式/已选 id），验收定位拾取被打断的原因用。 */
      geoPick: () => ({
        mode: pickController.getMode(),
        picked: pickController.getPicked(),
        active: pickController.isActive(),
        selectedId: geoSession.getState().selectedId,
      }),
      /**
       * P236 交互式绘制：状态机快照 + 直接入口（验收可绕开鼠标，也可配合
       * `projectPoint` 用真实指针事件断言橡皮筋/捕捉）。
       */
      draw: () => drawController?.state?.() ?? null,
      drawStart: (mode) => drawController?.start?.(mode) ?? null,
      drawInput: (text) => drawController?.submitInput?.(text) ?? null,
      drawBackspace: () => drawController?.backspace?.() === true,
      drawCancel: (options) => drawController?.cancel?.(options) === true,
      drawPreview: () => geoOverlay?.drawPreviewInfo?.() ?? null,
      cplaneSave: (name) => saveCurrentCPlane(name),
      cplaneLoad: (name) => loadNamedCPlane(name),
      cplaneDelete: (name) => removeNamedCPlane(name),
      cplaneRename: (oldName, newName) => {
        const result = cplaneStore.rename(oldName, newName)
        if (
          result.ok === true &&
          activeCPlaneName !== null &&
          activeCPlaneName.toLowerCase() === String(oldName ?? '').trim().toLowerCase()
        ) {
          activeCPlaneName = result.entry.name
          cplaneStatusHandle?.update?.()
          api.refreshRibbon?.()
        }
        return result
      },
      // M7 显示分析：验收脚本读三份状态（含覆盖层/视口材质计数），也可直接驱动。
      viewState: () => ({
        cplane: cplaneLabel(activeCPlane, activeCPlaneName),
        grid: { enabled: gridEnabled, text: cplaneGridStatusText(gridEnabled) },
        section: { ...sectionState, text: formatSectionState(sectionState) },
        zebra: { enabled: zebraEnabled, text: formatZebraState(zebraEnabled) },
        display: { mode: displayMode, text: formatDisplayState(displayMode) },
        gumball: {
          enabled: gumballState.get().enabled,
          text: formatGumballState(gumballState.get().enabled),
        },
        overlay: {
          cplaneGrid: geoOverlay?.cplaneGridInfo?.() ?? null,
          section: geoOverlay?.sectionInfo?.() ?? null,
          zebra: geoOverlay?.zebraInfo?.() ?? null,
          display: geoOverlay?.displayInfo?.() ?? null,
        },
        clipping: view?.clippingInfo?.() ?? null,
      }),
      // P253/M5：网格只读分析/显示开关快照（覆盖层、材质计数、最近一次结果）。
      meshAnalysis: () => ({
        overlay: geoOverlay?.meshAnalysisInfo?.() ?? null,
        display: geoOverlay?.meshDisplayInfo?.() ?? null,
        last: meshAnalysisLast,
        prompt: commandDock?.prompt?.() ?? null,
      }),
      /**
       * S5/P258 曲面只读分析：命令/面板/视口三层状态 + 最近一次结果。
       * 验收用它断言"真的画到了视口"，而不只是命令返回 ok。
       */
      surfaceAnalysis: () => {
        const state = geoSession.getState()
        const target = surfaceAnalysisTargetFor()
        return {
          overlay: geoOverlay?.surfaceAnalysisInfo?.() ?? null,
          last: surfaceAnalysisLast,
          target: target.error === undefined ? target.objectId : null,
          reason: target.error ?? null,
          record:
            target.error === undefined ? surfaceSession.getInfo(target.objectId) ?? null : null,
          dialogs: { ...surfaceAnalysisDialogState },
        }
      },
      /**
       * S5/P258 原生控制网：能力/控制网/未修剪面/极点标记与拖动状态。
       * 无 binary 时 `state.status.available=false` 且 `state.net=null`——
       * 验收拿它断言"明确禁用、不伪造"。
       */
      controlNet: () => ({
        state: controlNetSession.getState(),
        overlay: geoOverlay?.controlNetInfo?.() ?? null,
        markers: geoOverlay?.controlNetMarkers?.() ?? [],
        drag: geoOverlay?.controlNetDragInfo?.() ?? null,
        summary: describeControlNetState(controlNetSession.getState()),
      }),
      /** 原生控制网会话（验收直接驱动；与命令走同一份请求/归一化）。 */
      controlNetSession,
      /**
       * P293 文档级 NURBS 曲面（验收/调试直接驱动；与命令走同一批函数）。
       *
       * - `object(objectId)`：文档对象摘要（极点、次数、闭合）；
       * - `edit`：{target, selection, summary, overlay, poles}；
       * - `enter/exit/create`：与命令 same path；
       * - `selectPole/boxSelectPoles/movePole/movePoles`：与视口指针路径同一批
       *   纯函数 + 写文档入口（一次 undo）。
       */
      nurbsSurface: (objectId) => {
        const state = geoSession.getState()
        const id =
          typeof objectId === 'string' && objectId !== ''
            ? objectId
            : state.selectedId
        const object = findObject(state.document, id)
        if (object === undefined || !isNurbsSurfaceObject(object)) return null
        return {
          objectId: object.id,
          summary: nurbsSurfaceSummary(object),
          poles: nurbsSurfacePoles(object),
          nativeSpec: nurbsSurfaceNativeSpec(object),
          descriptor: describeObject(state.document, object.id),
          surface: surfaceSession.getInfo(object.id) ?? null,
          mesh: surfaceSession.get?.(object.id)?.mesh ?? null,
        }
      },
      nurbsSurfaceEdit: () => ({
        target: nurbsSurfaceEditTarget,
        selection: normalizePoleSelection(nurbsSurfaceSelection),
        text: poleSelectionText(nurbsSurfaceSelection),
        overlay: geoOverlay?.controlNetInfo?.() ?? null,
        markers: geoOverlay?.controlNetMarkers?.() ?? [],
        poles: geoOverlay?.controlNetPoleSelection?.() ?? [],
        drag: geoOverlay?.controlNetDragInfo?.() ?? null,
      }),
      createNurbsSurface: () => nurbsSurfaceActions.create(),
      enterNurbsSurfaceEdit: () => nurbsSurfaceActions.edit(),
      exitNurbsSurfaceEdit: () => nurbsSurfaceActions.off(),
      selectNurbsSurfacePole: (u, v, modifiers) =>
        nurbsSurfaceActions.selectPole({ u, v }, modifiers ?? {}),
      boxSelectNurbsSurfacePoles: (poles, modifiers) =>
        nurbsSurfaceActions.boxSelect(poles ?? [], modifiers ?? {}),
      moveNurbsSurfacePoles: (moves) => commitNurbsSurfacePoleDrag(moves ?? []),
      nurbsSurfacePoleSelection: () => geoOverlay?.controlNetPoleSelection?.() ?? [],
      selectNurbsSurfacePolesByRect: (drag, modifiers) =>
        geoOverlay?.selectByRect?.(drag, modifiers ?? {}) ?? null,
      setSection: (values) => applySectionValues(values ?? {}),
      setDisplayMode: (mode) => setDisplayMode(mode),
      cycleDisplay: () => cycleDisplayMode(),
      setZebra: (enabled) => setZebraEnabled(enabled === true),
      toggleZebra: () => toggleZebra(),
      commandLine: {
        open: () => commandLine?.open?.() ?? commandDock?.open?.() ?? false,
        close: () => commandLine?.close?.() ?? commandDock?.close?.() ?? false,
        isOpen: () => commandLine?.isOpen?.() ?? commandDock?.isOpen?.() ?? false,
        run: (text) => submitCommandLine(text),
        history: () => {
          const service = api.commands
          if (service !== undefined && service !== null && typeof service.history === 'function') {
            try {
              return service.history(CAD3D_COMMAND_PROVIDER_ID)?.texts?.() ?? []
            } catch {
              return []
            }
          }
          return commandLine?.history?.() ?? []
        },
        /** 补全下拉快照（P199）：{open,count,index,selected,items}。 */
        dropdown: () => commandLineDropdownSnapshot(),
        /** 上一次成功执行、空 Enter 会重复的命令文本（P199）。 */
        lastCommand: () => commandLine?.lastCommand?.() ?? commandDock?.lastCommand?.() ?? null,
        /** P236 预留：设置命令标签的当前提示行与可点击选项。 */
        setPrompt: (prompt) => commandDock?.setPrompt?.(prompt) ?? false,
        clearPrompt: () => commandDock?.clearPrompt?.() ?? false,
        /** 当前提示行/选项快照（P236/P240 验收：{custom,text,options}）。 */
        prompt: () => commandDock?.prompt?.() ?? null,
        /** 命令历史消息（验收：命令回显/提示/错误/结果，最近 100 条）。 */
        messages: () => commandDock?.messages?.() ?? [],
        clearMessages: () => commandDock?.clearMessages?.() ?? false,
        /**
         * 自定义别名列表（P199）：`[{name, commandId, title}]`，按名称排序。
         * 损坏/不可用存储返回空数组（命令行 `alias list` 会显示可读原因）。
         */
        aliases: () => {
          const listed = listCommandAliases(aliasStorage)
          if (listed.ok !== true) return []
          return listed.aliases.map((row) => ({
            name: row.name,
            commandId: row.commandId,
            title: commandTitle(row.commandId) ?? row.commandId,
          }))
        },
      },
      zoomExtents: () => editActions.zoomExtents(),
      cameraState: () => currentCameraState(),
      /** 直接应用一份相机状态（验收里可省掉对话框；与加载视图同一覆盖层方法）。 */
      setCameraState: (state) =>
        geoOverlay?.setCameraState?.(state) ?? {
          ok: false,
          message: '三维视口尚未就绪。',
        },
      setView: (name) => (view === null ? null : view.setView?.(name) ?? null),
      /** P294：视口布局只读快照（坐标轴 gizmo 落点/画布尺寸；调试与验收用）。 */
      viewportDiagnostics: () => (view === null ? null : view.viewportDiagnostics?.() ?? null),
      /**
       * P353：宿主 / provider 只读诊断（mode=host|legacy、三类 provider id、
       * 各 provider 调用计数、frameCount/width/height/pixelRatio）。
       * 验收脚本据此断言"CAD3D 真的接进 ViewportHost"，不读内部字段。
       */
      hostDiagnostics: () => (view === null ? null : view.hostDiagnostics?.() ?? null),
      /** 最近一帧的渲染统计（draw calls / 三角形；验收对比合批前后）。 */
      renderInfo: () => {
        const info = view?.renderer?.info?.render
        if (info === undefined || info === null) return null
        return {
          calls: info.calls ?? 0,
          triangles: info.triangles ?? 0,
          lines: info.lines ?? 0,
          points: info.points ?? 0,
          frame: info.frame ?? 0,
        }
      },
      /**
       * 同步渲染一帧并返回本帧统计（M3 验收/性能对比用）。
       * 生产渲染仍走宿主/视口自己的 rAF；这里只给脚本一个可计时入口。
       */
      renderOnce: () => {
        const renderer = view?.renderer
        const scene = view?.scene
        const camera = view?.camera
        if (renderer === undefined || scene === undefined || camera === undefined) return null
        renderer.render(scene, camera)
        const info = renderer.info.render
        return {
          calls: info.calls ?? 0,
          triangles: info.triangles ?? 0,
          lines: info.lines ?? 0,
          points: info.points ?? 0,
          frame: info.frame ?? 0,
        }
      },
      /** P353：请求重绘一帧（验收测按需渲染；与视口内部同一入口）。 */
      requestRender: () => view?.requestRender?.() ?? null,
      // P212 命名视图：本机存储槽 + 当前加载名；三个入口与命令同一函数。
      namedView: () => ({
        activeName: activeViewName,
        storageAvailable: viewStorage !== null,
        text: activeViewName === null ? t('cad3d.index.view-free') : t('cad3d.index.view-p0', { p0: activeViewName }),
        list: viewStore.list(),
      }),
      saveView: (name) => saveCurrentNamedView(name),
      loadView: (name) => loadNamedView(name),
      deleteView: (name) => removeNamedView(name),
      renameView: (oldName, newName) => {
        const result = viewStore.rename(oldName, newName)
        if (
          result.ok === true &&
          activeViewName !== null &&
          activeViewName.toLowerCase() === String(oldName ?? '').trim().toLowerCase()
        ) {
          activeViewName = result.entry.name
          refreshViewStatus()
        }
        return result
      },
      listViews: () => listNamedViews(),
      transform: (op) => applyTransformOp(geoSession.getSelectedIds(), op),
      copySelection: (delta) => applyCopy(geoSession.getSelectedIds(), delta ?? [1, 0, 0]),
      // P211：镜像/阵列直接入口（验收/调试用；与功能区命令走同一 apply 函数）。
      mirror: (plane, mode) =>
        applyMirror(geoSession.getSelectedIds(), plane ?? 'cplane', mode ?? 'copy'),
      array: (options) =>
        applyArray(
          geoSession.getSelectedIds(),
          options ?? {
            mode: 'rect',
            countX: 2,
            countY: 2,
            countZ: 1,
            spacingX: 1,
            spacingY: 1,
            spacingZ: 0,
          },
        ),
      // M8/P189 AI 工具注册：注册表是唯一事实来源，这里只读不另存一份工具表。
      aiTools: () => {
        if (
          api.tools === undefined ||
          api.tools === null ||
          typeof api.tools.list !== 'function'
        ) {
          return []
        }
        try {
          return api.tools
            .list()
            .filter((tool) => tool?.namespace === 'cad')
            .map((tool) => ({
              name: tool.name,
              title: tool.title,
              description: tool.description,
              impact: tool.impact,
              parameters: tool.parameters,
              required: Object.entries(tool.parameters ?? {})
                .filter(([, spec]) => spec?.required === true)
                .map(([key]) => key),
            }))
        } catch {
          // 注册表坏了时验收/脚本读到的就是空表，而不是整块 debugHook 崩掉。
          return []
        }
      },
      callAiTool: (name, args, options) => {
        if (
          api.tools === undefined ||
          api.tools === null ||
          typeof api.tools.call !== 'function'
        ) {
          return Promise.resolve({
            ok: false,
            error: '宿主没有客户端工具注册表（旧宿主），几何 AI 工具不可调用。',
          })
        }
        return api.tools.call(name, args, options)
      },
      // P210：应用内剪贴板（验收可直接读快照/驱动命令，不必反复按快捷键）。
      clipboard: () => {
        const stored = clipboardStore.read()
        return {
          available: clipboardStore.available,
          hasContent: clipboardHasContent,
          corrupt: stored.ok === true ? false : stored.message,
          size: stored.ok === true ? (stored.size ?? 0) : 0,
          payload: stored.ok === true ? stored.payload : null,
        }
      },
      copyToClipboard: () => clipboardActions.copy(),
      cutToClipboard: () => clipboardActions.cut(),
      pasteFromClipboard: () => clipboardActions.paste(),
      clearClipboard: () => clipboardActions.clear(),
      solidState: () => session.getState(),
      session: geoSession,
      solidSession: session,
      surfaceSession,
      curveSession,
      meshSession,
      sdfSession,
      brepSession,
    }
    globalThis.__cad3dGeo = debugHook

    // 首屏：读状态；可用时把内核里已有的 body 拉回网格（刷新页面后恢复画面）。
    void session.refreshStatus().then((result) => {
      if (result.ok) void session.syncExistingBodies()
    })
    // 几何文档首屏读取（失败保留原文，状态项可点击重试）。
    void geoSession.load()
    /**
     * 原生控制网能力查询：一次（不可用是值，不抛）。命令的 disabledReason 与
     * 面板的「原生控制网」区都读这份状态；没查过时命令显示"正在读取…"而不是
     * 假装可用。查询本身不建曲面、不写文档。
     */
    void controlNetSession.refreshStatus()
    /**
     * 原生 B-rep 能力查询（P269）：一次 GET，不可用是值。
     * 「边圆角」按钮的 disabledReason 读这份状态；没查过时显示"正在读取…"，
     * 查询本身不建形状、不写文档。
     */
    void brepSession.refreshNativeStatus()

    // 命令表/别名表/会话已就绪：现在把 3D provider 交给宿主命令服务。
    // 薄插件订阅到 provider 后才会注册「命令」标签（无 provider 不留空 tab）。
    if (commandSupported) {
      try {
        disposeCommandProvider = api.commands.registerProvider(commandProvider)
      } catch (error) {
        console.warn(
          '[bio-plugin-cad3d] 命令 provider 注册失败：' +
            `${error instanceof Error ? error.message : String(error)}`,
        )
      }
    }

    // M3：窗口拖放 → 统一 FileSource。`.dxf` 追加曲线，`.3dm` 整份替换；
    // 同样只消费对应扩展名，其它文件交回宿主提示。
    const onCad3dFileDropped = (event) => {
      const detail = event?.detail
      if (detail === null || typeof detail !== 'object') return
      if (detail.handled === true) return
      const source = detail.source
      const fileName =
        (typeof source?.name === 'string' && source.name) ||
        (typeof detail.name === 'string' ? detail.name : '')
      const lower = fileName.toLowerCase()
      const isDxf = lower.endsWith('.dxf')
      const is3dm = lower.endsWith('.3dm')
      if (!isDxf && !is3dm) return
      detail.handled = true
      void (async () => {
        const editing = blockEditActiveMessage()
        if (editing !== null) {
          notify(editing, 'error')
          return
        }
        if (isDxf) {
          const result = await geoSession.importDxf(source)
          if (result.ok !== true) {
            notify(result.message ?? t('cad3d.index.import-dxf-failed'))
            return
          }
          view?.fit?.()
          notify(t('cad3d.index.imported-p0-dxf-curves-one-undo', { p0: result.count }), 'info')
          notifyDxfNotes(result.notes)
          notifyDxfSkipped(result.skipped)
          return
        }
        const result = await geoSession.import3dm(source)
        if (result.ok !== true) {
          notify(result.message ?? t('cad3d.index.import-3dm-failed'))
          return
        }
        notify(threeDmImportSummary(result.document), 'info')
        notifyThreeDmWarnings(result.warnings)
      })()
    }
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('bio:file-dropped', onCad3dFileDropped)
    }

    return () => {
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        window.removeEventListener('bio:file-dropped', onCad3dFileDropped)
      }
      // 选择服务：先退订两个会话，再撤销发布并释放监听（顺序反了会让
      // 撤销后的服务还收到一帧会话状态，虽然 dispose 后也不会再派发）。
      unsubscribeSelectionGeo()
      unsubscribeSelectionSolid()
      unsubscribeSelectionGeo = () => {}
      unsubscribeSelectionSolid = () => {}
      if (typeof revokeSelectionService === 'function') revokeSelectionService()
      revokeSelectionService = null
      selectionService.dispose()
      unsubscribe()
      unsubscribeGeo()
      unsubscribeBrep()
      unsubscribeSdf()
      unsubscribeSnap()
      unsubscribeFilters()
      unsubscribeSubSelection()
      unsubscribeVisibility()
      unsubscribeMeshEdit()
      unsubscribeControlPoints()
      gumballStatusHandle?.dispose?.()
      pickController.dispose()
      if (boxHintTimer !== null) clearTimeout(boxHintTimer)
      // 三点拾取可能还挂着全局 Esc 监听（卸载/热重载时必须摘掉）。
      globalThis.removeEventListener?.('keydown', onCPlanePickKeyDown)
      // P210：Ctrl/⌘+C/X/V 的文档级监听同样要摘掉。
      doc?.removeEventListener?.('keydown', onClipboardKeyDown)
      doc?.removeEventListener?.('keydown', onSelectAllKeyDown)
      doc?.removeEventListener?.('keydown', onViewportRepeatKeyDown)
      doc?.removeEventListener?.('keydown', onViewportDeleteKeyDown)
      clearCPlaneDetailHint()
      viewControlsCleanupView?.controls?.removeEventListener?.(
        'change',
        handleViewCameraChanged,
      )
      viewControlsCleanupView = null
      detachGeoOverlay()
      drawController?.dispose?.()
      selectionController?.dispose?.()
      commandLine?.dispose?.()
      // P344：先撤 provider（薄插件据此撤「命令」标签），再释放控制器计时器。
      if (typeof disposeCommandProvider === 'function') disposeCommandProvider()
      disposeCommandProvider = null
      commandDock?.dispose?.()
      // 卸载/热重载：先摘工具，避免注册表里留着指向已释放会话的 handler。
      for (const dispose of aiToolDisposers) dispose()
      // 退出/切换 profile：把内核里本会话创建的曲面/曲线/B-rep 结果还回去，再结束会话。
      void controlNetSession.close()
      controlNetSession.release()
      void surfaceSession.disposeAll()
      surfaceSession.release()
      void curveSession.disposeAll()
      curveSession.release()
      void meshSession.disposeAll()
      meshSession.release()
      void brepSession.disposeAll()
      brepSession.release()
      statusHandle?.dispose?.()
      geoStatusHandle?.dispose?.()
      tessellationStatusHandle?.dispose?.()
      if (brepTessellationTimer !== null) clearTimeout(brepTessellationTimer)
      if (brepTessellationCameraTimer !== null) clearTimeout(brepTessellationCameraTimer)
      brepTessellation.dispose()
      sdfStatusHandle?.dispose?.()
      layerStatusHandle?.dispose?.()
      selectionStatusHandle?.dispose?.()
      snapStatusHandle?.dispose?.()
      cplaneStatusHandle?.dispose?.()
      gridStatusHandle?.dispose?.()
      viewStatusHandle?.dispose?.()
      sectionStatusHandle?.dispose?.()
      zebraStatusHandle?.dispose?.()
      displayStatusHandle?.dispose?.()
      filterStatusHandle?.dispose?.()
      visibilityStatusHandle?.dispose?.()
      subObjectStatusHandle?.dispose?.()
      geoSession.release()
      snapSettings.release()
      session.release()
      stepFileInput?.remove()
      meshFileInput?.remove()
      threeDmFileInput?.remove()
      dxfFileInput?.remove()
      if (globalThis.__cad3dGeo === debugHook) delete globalThis.__cad3dGeo
      for (const dispose of disposers) dispose()
    }
  },
}
