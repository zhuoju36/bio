/**
 * Ribbon 布局测试（Node，不加载 DOM / three）。
 *
 * 钉住 P213/P245 的核心契约：
 *  - 12 个标签页的顺序（文件 → 编辑 → 管理 → 视图 → 曲线 → 曲面 → 实体 → 网格 →
 *    SDF → 注释 → 变换 → 工具），「注释」页（P217）有 4 组 7 条命令、
 *    「SDF」页（P245）有 5 组 19 条命令；
 *  - 218 条命令（215 条 CAD + 3 条宿主）全局唯一，每条只出现在一个组；
 *  - 每个页签的分组标题与组顺序；
 *  - 布局覆盖后命令表不再有 `model` 页；
 *  - 漏命令/多命令/宿主命令误注册都会抛错（不会静默丢按钮）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createCad3dCommands } from '../commands.js'
import { createGeoAnnotationCommands } from '../geo-annotation-commands.js'
import { createGeoBlockCommands } from '../geo-block-commands.js'
import {
  createGeoCommands,
  createGeoLayerCommands,
  createGeoMeshCommands,
} from '../geo-commands.js'
import { createGeoBrepCommands } from '../geo-brep-commands.js'
import { createGeoClipboardCommands } from '../geo-clipboard-commands.js'
import { createGeoControlPointCommands } from '../geo-controlpoint-commands.js'
import { createGeoCPlaneCommands } from '../geo-cplane-commands.js'
import { createGeoDrawCommands } from '../geo-draw-commands.js'
import { createGeoEditCommands } from '../geo-edit-commands.js'
import { createGeoGroupCommands, createGeoSelectionSetCommands } from '../geo-groups.js'
import { createGeoMirrorArrayCommands } from '../geo-mirror-array-commands.js'
import { createGeoSelectCommands } from '../geo-select-commands.js'
import { createGeoSdfCommands } from '../geo-sdf-commands.js'
import {
  SURFACE_CREATE_COMMAND_IDS,
  SURFACE_CREATE_KINDS,
  createGeoSurfaceCommands,
  createGeoSurfaceCreateCommands,
} from '../geo-surface-commands.js'
import { createGeoSurfaceAnalysisCommands } from '../geo-surface-analysis.js'
import { createGeoControlNetCommands } from '../geo-control-net-commands.js'
import { createGeoNurbsSurfaceCommands } from '../geo-nurbs-surface-commands.js'
import {
  createGeoNamedViewCommands,
  createGeoViewCommands,
} from '../geo-view-commands.js'
import {
  CAD_RIBBON_TABS,
  RIBBON_COMMAND_COUNT,
  RIBBON_LAYOUT,
  applyCadRibbonLayout,
} from '../ribbon-layout.js'

/** 命令工厂只读元数据，不执行动作；给一组最小桩即可。 */
const actions = new Proxy({}, { get: () => () => ({ ok: true }) })
const getState = () => ({
  loaded: true,
  busy: false,
  document: { objects: [], layers: [] },
  history: {},
  selection: null,
  selectedIds: [],
})
const base = { getState, notify: () => {}, refreshRibbon: () => {}, actions }

/** 与 `index.js` 相同的 18 个命令表、同一顺序，用来覆盖"196 条"这个总数。 */
function cadCommands() {
  return [
    ...createCad3dCommands({
      ...base,
      getState: () => ({ kernel: { ready: true }, busy: false, bodies: [] }),
    }),
    ...createGeoCommands(base),
    ...createGeoDrawCommands({ ...base, actions: { startDrawLine: () => ({}), startDrawPolyline: () => ({}) } }),
    ...createGeoCPlaneCommands({ notify: () => {}, actions }).filter(
      (command) => !command.id.startsWith('cad3d.cplane.grid.'),
    ),
    ...createGeoViewCommands(base),
    ...createGeoNamedViewCommands(base),
    ...createGeoLayerCommands(base),
    ...createGeoMeshCommands(base),
    ...createGeoSdfCommands({ ...base, getSdfState: () => ({ objects: [] }) }),
    ...createGeoBrepCommands(base),
    ...createGeoSurfaceCreateCommands({ ...base, getGeoState: getState }),
    ...createGeoSurfaceCommands(base),
    ...createGeoSurfaceAnalysisCommands({
      ...base,
      getSurfaceInfo: () => undefined,
    }),
    ...createGeoControlNetCommands({
      ...base,
      getControlState: () => ({ status: null, net: null, busy: false }),
    }),
    ...createGeoNurbsSurfaceCommands({
      ...base,
      getControlState: () => ({ status: null, net: null, busy: false }),
      getEditTarget: () => null,
    }),
    ...createGeoEditCommands(base),
    ...createGeoGroupCommands(base),
    ...createGeoSelectionSetCommands(base),
    ...createGeoClipboardCommands(base),
    ...createGeoMirrorArrayCommands(base),
    ...createGeoSelectCommands(base),
    ...createGeoControlPointCommands({
      ...base,
      getControlPoints: () => ({}),
    }),
    ...createGeoAnnotationCommands(base),
    ...createGeoBlockCommands(base),
  ]
}

/** 词条接入后 title/groupLabel 可能是函数（语言切换时重新求值）。 */
function labelOf(value) {
  return typeof value === 'function' ? value() : value
}

/** 布局里某页的组（按组内最小 order 排序，与 `bio-ui` 的 orderedGroups 同口径）。 */
function groupsOf(tab) {
  const groups = new Map()
  for (const entry of RIBBON_LAYOUT.values()) {
    if (entry.tab !== tab) continue
    const group = groups.get(entry.group)
    if (group === undefined) {
      groups.set(entry.group, {
        id: entry.group,
        label: labelOf(entry.groupLabel),
        rank: entry.order,
        ids: [entry.id],
      })
      continue
    }
    group.rank = Math.min(group.rank, entry.order)
    group.ids.push(entry.id)
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank)
}

test('布局：11 个页签，顺序固定，SDF 在网格之后、注释页 4 组 7 命令且无空态', () => {
  const platform = ['file', 'view']
  const cadTabs = CAD_RIBBON_TABS.map((tab) => tab.id)
  assert.deepEqual(cadTabs, [
    'edit',
    'manage',
    'curve',
    'surface',
    'solid',
    'mesh',
    'sdf',
    'annotate',
    'transform',
  ])

  // 页签顺序由 order 决定；平台页签的 order 在 bio-ui（文件 10 / 视图 80），
  // 插件页签在空隙里插入。P313 删除平台「工具」页后，CAD 的自动化命令并入
  // 「管理」页，页签总数从 12 降到 11。
  const orderById = new Map([
    ['file', 10],
    ['view', 80],
    ...CAD_RIBBON_TABS.map((tab) => [tab.id, tab.order]),
  ])
  const ordered = [...orderById.entries()].sort((a, b) => a[1] - b[1]).map(([id]) => id)
  assert.deepEqual(ordered, [
    'file',
    'edit',
    'manage',
    'view',
    'curve',
    'surface',
    'solid',
    'mesh',
    'sdf',
    'annotate',
    'transform',
  ])
  assert.deepEqual(platform, ['file', 'view'])

  const sdf = CAD_RIBBON_TABS.find((tab) => tab.id === 'sdf')
  assert.equal(sdf?.title, 'SDF')
  assert.equal(sdf?.order, 88.5)
  const sdfIndex = CAD_RIBBON_TABS.findIndex((tab) => tab.id === 'sdf')
  const meshIndex = CAD_RIBBON_TABS.findIndex((tab) => tab.id === 'mesh')
  const annotateIndex = CAD_RIBBON_TABS.findIndex((tab) => tab.id === 'annotate')
  assert.ok(meshIndex < sdfIndex && sdfIndex < annotateIndex)

  const annotate = CAD_RIBBON_TABS.find((tab) => tab.id === 'annotate')
  assert.equal(labelOf(annotate?.title), '注释')
  // P217：注释页不再声明 empty（真实命令页），0 条时也不该显示空态。
  assert.equal(annotate?.empty, undefined)
  assert.deepEqual(
    [...RIBBON_LAYOUT.entries()].filter(([, entry]) => entry.tab === 'annotate').map(([id]) => id),
    [
      'cad3d.annotate.dimension',
      'cad3d.annotate.text',
      'cad3d.annotate.leader',
      'cad3d.annotate.level',
      'cad3d.annotate.measure-distance',
      'cad3d.annotate.measure-angle',
      'cad3d.annotate.measure-area',
    ],
  )
})

test('布局：全部命令全局唯一，每条只属于一个组', () => {
  assert.equal(RIBBON_COMMAND_COUNT, 228)
  const ids = [...RIBBON_LAYOUT.keys()]
  assert.equal(new Set(ids).size, 228)
  for (const [id, entry] of RIBBON_LAYOUT) {
    assert.equal(typeof entry.tab, 'string', id)
    assert.equal(typeof entry.group, 'string', id)
    assert.ok(typeof entry.groupLabel === 'string' || typeof entry.groupLabel === 'function', id)
    assert.ok(Number.isFinite(entry.order), id)
  }
  // CAD 插件实际注册 225 条；其余 3 条是宿主（文件/系统组）命令。
  const host = ids.filter((id) => RIBBON_LAYOUT.get(id)?.host === true)
  assert.deepEqual(host.sort(), [
    'bio.file.new-project',
    'bio.file.settings',
    'bio.profile.switch',
  ])
  assert.equal(ids.length - host.length, 225)
})

test('布局：每页分组标题与顺序符合产品定义', () => {
  const expected = {
    file: [
      ['文件', 'file'],
      ['三维交换', 'cad3d-exchange'],
      ['系统', 'system'],
    ],
    edit: [
      ['选择', 'cad3d-select'],
      ['剪贴板', 'cad3d-clipboard'],
      ['修改', 'cad3d-modify'],
      ['历史', 'cad3d-history'],
      ['控制点', 'cad3d-controlpoints'],
      ['捕捉', 'cad3d-snap'],
    ],
    view: [
      ['视图', 'cad3d-view'],
      ['命名视图', 'cad3d-view-named'],
      ['显示分析', 'cad3d-view-display'],
      ['可见性', 'cad3d-visibility'],
      ['工作平面', 'cad3d-cplane'],
    ],
    curve: [
      ['创建', 'cad3d-curve-create'],
      ['编辑', 'cad3d-curve-edit'],
    ],
    surface: [
      ['创建', 'cad3d-surface-create'],
      ['按点选创建', 'cad3d-surface-legacy'],
      ['编辑', 'cad3d-surface-edit'],
      ['过渡与控制', 'cad3d-surface-advanced'],
      ['控制网', 'cad3d-surface-net'],
      ['分析', 'cad3d-surface-analysis'],
    ],
    solid: [
      ['创建', 'cad3d-solid-create'],
      ['B-rep 编辑', 'cad3d-brep'],
      ['结果', 'cad3d-brep-result'],
      ['清理', 'cad3d-solid-cleanup'],
    ],
    mesh: [
      ['交换', 'cad3d-mesh-exchange'],
      ['编辑', 'cad3d-mesh-edit'],
      ['多边形', 'cad3d-mesh-poly'],
      ['清理', 'cad3d-mesh-cleanup'],
      ['查看', 'cad3d-mesh-inspect'],
    ],
    sdf: [
      ['创建', 'cad3d-sdf-create'],
      ['组合', 'cad3d-sdf-combine'],
      ['变换', 'cad3d-sdf-transform'],
      ['网格', 'cad3d-sdf-mesh'],
      ['设置', 'cad3d-sdf-settings'],
    ],
    annotate: [
      ['尺寸', 'cad3d-annotate-dimension'],
      ['文字', 'cad3d-annotate-text'],
      ['符号', 'cad3d-annotate-symbol'],
      ['测量', 'cad3d-annotate-measure'],
    ],
    transform: [
      ['变换', 'cad3d-transform'],
      ['镜像/阵列', 'cad3d-mirror-array'],
    ],
    manage: [
      ['编组', 'cad3d-group'],
      ['选择集', 'cad3d-selection-set'],
      ['块', 'cad3d-block'],
      ['图层', 'cad3d-layer'],
      ['自动化', 'cad3d-automation'],
    ],
  }
  for (const [tab, groups] of Object.entries(expected)) {
    // groupsOf 的顺序 = bio-ui orderedGroups 的组顺序；每项同时核对
    // 稳定组 id（切语言不变）与显示标题。
    assert.deepEqual(
      groupsOf(tab).map((group) => [group.id, group.label]),
      groups.map(([label, id]) => [id, label]),
      tab,
    )
  }
})

test('布局：每组命令集合精确、无重复、无遗漏', () => {
  // 页签 → 组 id → 命令 id（组内顺序即显示顺序）。
  const expected = {
    'file/file': [
      'bio.file.new-project',
      'cad3d.geo.open',
      'cad3d.geo.save',
      'cad3d.geo.save-as',
      'cad3d.geo.new',
    ],
    'file/cad3d-exchange': [
      'cad3d.import.step',
      'cad3d.export.step',
      'cad3d.geo.import-3dm',
      'cad3d.geo.export-3dm',
      'cad3d.geo.import-dxf',
      'cad3d.geo.export-dxf',
    ],
    'file/system': ['bio.file.settings', 'bio.profile.switch'],
    'edit/cad3d-select': [
      'cad3d.edit.select-all',
      'cad3d.edit.select-invert',
      'cad3d.edit.select-none',
      'cad3d.select.filter',
      'cad3d.select.by-layer',
      'cad3d.select.by-type',
      'cad3d.select.subobject',
    ],
    'edit/cad3d-clipboard': [
      'cad3d.edit.copy-clipboard',
      'cad3d.edit.cut-clipboard',
      'cad3d.edit.paste-clipboard',
      'cad3d.edit.clipboard-clear',
    ],
    'edit/cad3d-modify': ['cad3d.geo.delete'],
    'edit/cad3d-history': ['cad3d.geo.undo', 'cad3d.geo.redo'],
    'edit/cad3d-controlpoints': [
      'cad3d.controlpoints.on',
      'cad3d.controlpoints.off',
      'cad3d.controlpoints.toggle',
      'cad3d.controlpoints.move',
      'cad3d.controlpoints.insert',
      'cad3d.controlpoints.delete',
    ],
    'edit/cad3d-snap': [
      'cad3d.snap.toggle',
      'cad3d.snap.settings',
      'cad3d.snap.oneshot',
      'cad3d.snap.grid',
    ],
    'manage/cad3d-group': [
      'cad3d.edit.group',
      'cad3d.edit.ungroup',
      'cad3d.edit.select-group',
    ],
    'manage/cad3d-selection-set': [
      'cad3d.edit.selection-set-save',
      'cad3d.edit.selection-set-restore',
      'cad3d.edit.selection-set-manager',
    ],
    'manage/cad3d-block': [
      'cad3d.block.create',
      'cad3d.block.insert',
      'cad3d.block.explode',
      'cad3d.block.edit',
      'cad3d.block.editDefinition',
      'cad3d.block.saveEdit',
      'cad3d.block.cancelEdit',
    ],
    'manage/cad3d-layer': [
      'cad3d.geo.layer-new',
      'cad3d.geo.layer-rename',
      'cad3d.geo.layer-color',
      'cad3d.geo.layer-current',
      'cad3d.geo.layer-delete',
      'cad3d.geo.assign-layer',
    ],
    'view/cad3d-view': [
      'cad3d.view.zoom-extents',
      'cad3d.view.fit',
      'cad3d.view.top',
      'cad3d.view.front',
      'cad3d.view.right',
      'cad3d.view.screenshot',
    ],
    'view/cad3d-view-named': [
      'cad3d.view.save',
      'cad3d.view.manage',
      'cad3d.view.list',
    ],
    'view/cad3d-view-display': [
      'cad3d.view.display',
      'cad3d.view.section',
      'cad3d.view.zebra',
    ],
    'view/cad3d-visibility': [
      'cad3d.edit.hide',
      'cad3d.edit.isolate',
      'cad3d.edit.show-all',
      'cad3d.edit.show-selected',
    ],
    'view/cad3d-cplane': [
      'cad3d.cplane.world',
      'cad3d.cplane.top',
      'cad3d.cplane.front',
      'cad3d.cplane.right',
      'cad3d.cplane.reset',
      'cad3d.cplane.set',
      'cad3d.cplane.save',
      'cad3d.cplane.manage',
      'cad3d.cplane.list',
    ],
    'curve/cad3d-curve-create': [
      'cad3d.draw.line',
      'cad3d.draw.polyline',
      'cad3d.geo.point',
      'cad3d.geo.circle',
      'cad3d.geo.arc',
      'cad3d.geo.ellipse',
      'cad3d.geo.spline',
      'cad3d.geo.nurbs',
    ],
    'curve/cad3d-curve-edit': [
      'cad3d.geo.curve-offset',
      'cad3d.geo.curve-trim',
      'cad3d.geo.curve-split',
      'cad3d.geo.curve-intersect',
      'cad3d.geo.curve-divide',
      'cad3d.geo.curve-divide-distance',
      'cad3d.geo.curve-extend',
      'cad3d.geo.join',
      'cad3d.geo.project-to-curve',
      'cad3d.geo.nurbs-weight',
      'cad3d.geo.nurbs-info',
      'cad3d.nurbs.insert-knot',
      'cad3d.nurbs.remove-knot',
    ],
    'surface/cad3d-surface-create': [
      'cad3d.surface.planar',
      'cad3d.surface.extrude',
      'cad3d.surface.revolve',
      'cad3d.surface.loft',
      'cad3d.surface.sweep',
      'cad3d.surface.sweep2',
      'cad3d.surface.patch',
      'cad3d.surface.edge-srf',
      'cad3d.surface.nurbs',
      'cad3d.surface.network',
      'cad3d.surface.network-srf',
    ],
    'surface/cad3d-surface-legacy': [
      'cad3d.geo.surface',
      'cad3d.geo.extrude-surface',
      'cad3d.geo.revolve-surface',
      'cad3d.geo.loft-surface',
      'cad3d.geo.sweep-surface',
      'cad3d.geo.patch-surface',
    ],
    'surface/cad3d-surface-edit': [
      'cad3d.surface.join',
      'cad3d.surface.trim-curve',
      'cad3d.surface.split',
      'cad3d.surface.extend',
      'cad3d.surface.untrim',
      'cad3d.surface.extract-face',
      'cad3d.surface.explode',
      'cad3d.surface.offset-srf',
      'cad3d.surface.shell',
      'cad3d.surface.flip',
      'cad3d.surface.seam',
      'cad3d.surface.rebuild',
      'cad3d.surface.sew',
      'cad3d.surface.trim',
      'cad3d.surface.polysurface',
      'cad3d.surface.polysurface-rebuild',
      'cad3d.surface.face-color-clear',
    ],
    'surface/cad3d-surface-advanced': [
      'cad3d.surface.blend',
      'cad3d.surface.match',
      'cad3d.surface.control-pole-edit',
      'cad3d.surface.fillet-srf',
      'cad3d.surface.match-srf',
      'cad3d.surface.fillet-edge',
      'cad3d.surface.blend-edge',
      'cad3d.surface.untrim-face',
    ],
    'surface/cad3d-surface-net': [
      'cad3d.surface.control-net',
      'cad3d.surface.control-pole',
      'cad3d.surface.control-net-rebuild',
      'cad3d.surface.control-net-off',
    ],
    'surface/cad3d-surface-analysis': [
      'cad3d.surface.zebra',
      'cad3d.surface.analysis-curvature',
      'cad3d.surface.analysis-draft',
      'cad3d.surface.analysis-section',
      'cad3d.surface.analysis-stats',
      'cad3d.surface.analysis-off',
    ],
    'solid/cad3d-solid-create': ['cad3d.create.box', 'cad3d.create.cylinder'],
    'solid/cad3d-brep': [
      'cad3d.brep.fillet',
      'cad3d.brep.chamfer',
      'cad3d.brep.shell',
      'cad3d.brep.offset',
      'cad3d.brep.thicken',
      'cad3d.brep.section',
    ],
    'solid/cad3d-brep-result': ['cad3d.brep.toggle', 'cad3d.brep.clear'],
    'solid/cad3d-solid-cleanup': ['cad3d.delete.all'],
    'mesh/cad3d-mesh-exchange': ['cad3d.geo.mesh-import', 'cad3d.geo.mesh-export'],
    'mesh/cad3d-mesh-edit': [
      'cad3d.geo.mesh-boolean',
      'cad3d.geo.mesh-split',
      'cad3d.geo.mesh-trim',
      'cad3d.geo.mesh-join',
      'cad3d.geo.mesh-simplify',
      'cad3d.geo.mesh-remesh',
      'cad3d.geo.mesh-quadremesh',
      'cad3d.geo.mesh-repair',
    ],
    'mesh/cad3d-mesh-poly': [
      'cad3d.geo.mesh-extrude-face',
      'cad3d.geo.mesh-merge-faces',
      'cad3d.geo.mesh-split-face',
      'cad3d.geo.mesh-loop-cut',
      'cad3d.geo.mesh-collapse-edge',
      'cad3d.geo.mesh-explode',
    ],
    'mesh/cad3d-mesh-cleanup': [
      'cad3d.geo.mesh-weld',
      'cad3d.geo.mesh-unweld',
      'cad3d.geo.mesh-cleanup',
      'cad3d.geo.mesh-normals',
      'cad3d.geo.mesh-fill-holes',
      'cad3d.geo.mesh-boundary',
      'cad3d.geo.mesh-extract-edges',
    ],
    'mesh/cad3d-mesh-inspect': [
      'cad3d.geo.mesh-measure',
      'cad3d.geo.mesh-curvature',
      'cad3d.geo.mesh-draft',
      'cad3d.geo.mesh-analysis-edges',
      'cad3d.geo.mesh-stats',
      'cad3d.geo.mesh-display',
    ],
    'sdf/cad3d-sdf-create': [
      'cad3d.sdf.sphere',
      'cad3d.sdf.box',
      'cad3d.sdf.cylinder',
      'cad3d.sdf.cone',
      'cad3d.sdf.torus',
      'cad3d.sdf.plane',
    ],
    'sdf/cad3d-sdf-combine': [
      'cad3d.sdf.union',
      'cad3d.sdf.smooth-union',
      'cad3d.sdf.subtract',
      'cad3d.sdf.intersect',
    ],
    'sdf/cad3d-sdf-transform': [
      'cad3d.sdf.translate',
      'cad3d.sdf.rotate',
      'cad3d.sdf.scale',
      'cad3d.sdf.offset',
    ],
    'sdf/cad3d-sdf-mesh': ['cad3d.sdf.mesh-preview', 'cad3d.sdf.to-mesh'],
    'sdf/cad3d-sdf-settings': [
      'cad3d.sdf.resolution',
      'cad3d.sdf.select-object',
      'cad3d.sdf.delete-object',
    ],
    'annotate/cad3d-annotate-dimension': ['cad3d.annotate.dimension'],
    'annotate/cad3d-annotate-text': ['cad3d.annotate.text'],
    'annotate/cad3d-annotate-symbol': ['cad3d.annotate.leader', 'cad3d.annotate.level'],
    'annotate/cad3d-annotate-measure': [
      'cad3d.annotate.measure-distance',
      'cad3d.annotate.measure-angle',
      'cad3d.annotate.measure-area',
    ],
    'transform/cad3d-transform': [
      'cad3d.edit.move',
      'cad3d.edit.rotate',
      'cad3d.edit.scale',
      'cad3d.edit.copy',
    ],
    'transform/cad3d-mirror-array': ['cad3d.edit.mirror', 'cad3d.edit.array'],
    'manage/cad3d-automation': ['cad3d.geo.script', 'cad3d.geo.ai-tools'],
  }
  const actual = new Map()
  for (const [id, entry] of RIBBON_LAYOUT) {
    const key = `${entry.tab}/${entry.group}`
    const list = actual.get(key)
    if (list === undefined) actual.set(key, [{ id, order: entry.order }])
    else list.push({ id, order: entry.order })
  }
  for (const [key, list] of actual) {
    list.sort((a, b) => a.order - b.order)
    actual.set(
      key,
      list.map((item) => item.id),
    )
  }
  assert.deepEqual(Object.fromEntries(actual), expected)

  // 所有命令恰好一次：按组值求和 = 全部 CAD 命令。
  const all = Object.values(expected).flat()
  assert.equal(all.length, 228)
  assert.equal(new Set(all).size, 228)
})

test('布局覆盖：全部 CAD 命令换到新页签，model 页不再出现', () => {
  const commands = cadCommands()
  assert.equal(commands.length, 225)
  assert.equal(new Set(commands.map((command) => command.id)).size, 225)

  const laidOut = applyCadRibbonLayout(commands)
  assert.equal(laidOut.length, 225)
  assert.deepEqual(
    laidOut.map((command) => command.id),
    commands.map((command) => command.id),
  )
  assert.ok(laidOut.every((command) => command.tab !== 'model'))
  assert.deepEqual([...new Set(laidOut.map((command) => command.tab))].sort(), [
    'annotate',
    'curve',
    'edit',
    'file',
    'manage',
    'mesh',
    'sdf',
    'solid',
    'surface',
    'transform',
    'view',
  ])

  // 覆盖只改布局字段，命令行为字段原样保留。
  for (let index = 0; index < commands.length; index += 1) {
    const before = commands[index]
    const after = laidOut[index]
    assert.equal(after.title, before.title)
    assert.equal(after.icon, before.icon)
    assert.equal(after.run, before.run)
    assert.equal(after.enabled, before.enabled)
    assert.equal(after.hint, before.hint)
  }

  // 每条命令的页签/分组/order 与布局表一致。
  for (const command of laidOut) {
    const entry = RIBBON_LAYOUT.get(command.id)
    assert.equal(command.tab, entry?.tab, command.id)
    assert.equal(command.group, entry?.group, command.id)
    assert.equal(command.groupLabel, entry?.groupLabel, command.id)
    assert.equal(command.order, entry?.order, command.id)
  }
  // 同一组内的 order 互不相同（否则组内顺序会退化成注册顺序）。
  const perGroupOrders = new Map()
  for (const command of laidOut) {
    const key = `${command.tab}/${command.group}`
    const bucket = perGroupOrders.get(key) ?? { count: 0, orders: new Set() }
    bucket.count += 1
    bucket.orders.add(command.order)
    perGroupOrders.set(key, bucket)
  }
  for (const [key, bucket] of perGroupOrders) {
    assert.equal(bucket.orders.size, bucket.count, `${key} 的组内 order 重复`)
  }
})

test('布局覆盖：漏命令 / 多命令 / 宿主命令 / 重复 id 都抛错', () => {
  const commands = cadCommands()
  assert.throws(
    () => applyCadRibbonLayout(commands.filter((command) => command.id !== 'cad3d.geo.point')),
    /Ribbon 布局声明了命令但未注册：cad3d.geo.point/,
  )
  assert.throws(
    () => applyCadRibbonLayout([...commands, { id: 'cad3d.geo.unknown', title: '未知' }]),
    /Ribbon 布局缺少命令：cad3d.geo.unknown/,
  )
  assert.throws(
    () => applyCadRibbonLayout([...commands, commands[0]]),
    /Ribbon 命令重复注册/,
  )
  assert.throws(
    () => applyCadRibbonLayout([...commands, { id: 'bio.file.settings', title: '设置' }]),
    /宿主命令不能由 CAD 插件注册：bio.file.settings/,
  )
})

test('图标：可见普通 Ribbon 命令都是非空 24×24 内联 SVG，曲面创建每种 kind 都有图标', () => {
  const laidOut = applyCadRibbonLayout(cadCommands())
  const buttons = laidOut.filter((command) => command.hidden !== true && command.kind !== 'dropdown')
  assert.ok(buttons.length > 0, '应至少有一条可见的普通 Ribbon 命令')
  for (const command of buttons) {
    assert.equal(typeof command.icon, 'string', `${command.id} 缺 icon（会退化成标题首字）`)
    assert.ok(command.icon.length > 0, `${command.id} 的 icon 不能为空`)
    assert.match(command.icon, /^<svg /, `${command.id} 的 icon 必须是内联 SVG`)
    assert.match(command.icon, /viewBox="0 0 24 24"/, `${command.id} 的 icon 应为 24×24`)
    assert.match(command.icon, /stroke="currentColor"/, `${command.id} 的 icon 只能用 currentColor`)
    assert.match(command.icon, /fill="none"/, `${command.id} 的 icon 应为线稿（fill=none）`)
  }
  // 曲面创建命令由 SURFACE_CREATE_KINDS 动态 map 生成：每个 kind 都要解析出图标，
  // 防止 createIcons() 漏键时命令静默拿到 undefined（宿主退化成标题首字）。
  const byId = new Map(laidOut.map((command) => [command.id, command]))
  for (const kind of SURFACE_CREATE_KINDS) {
    const id = SURFACE_CREATE_COMMAND_IDS[kind]
    const command = byId.get(id)
    assert.ok(command !== undefined, `缺少曲面创建命令 ${id}`)
    assert.equal(typeof command.icon, 'string', `${id}（${kind}）缺 icon`)
    assert.match(command.icon, /^<svg /, `${id}（${kind}）的 icon 必须是内联 SVG`)
    assert.match(command.icon, /viewBox="0 0 24 24"/, `${id}（${kind}）的 icon 应为 24×24`)
  }
})

test('曲面页 Ribbon 收口：冗余旧入口与未绑定占位默认 hidden，仅保留 4 个可见 Rhino 对齐分组', () => {
  const laidOut = applyCadRibbonLayout(cadCommands())
  const visibleSurface = laidOut
    .filter((c) => c.tab === 'surface' && c.hidden !== true)
    .sort((a, b) => a.order - b.order)
  const visibleGroups = [...new Set(visibleSurface.map((c) => labelOf(c.groupLabel)))]
  assert.deepEqual(visibleGroups, ['创建', '编辑', '过渡与控制', '分析'])

  const visibleIds = new Set(visibleSurface.map((c) => c.id))
  for (const hiddenId of [
    'cad3d.geo.surface',
    'cad3d.surface.network-srf',
    'cad3d.surface.match-srf',
    'cad3d.surface.sew',
    'cad3d.surface.trim',
    'cad3d.surface.polysurface',
    'cad3d.surface.polysurface-rebuild',
    'cad3d.surface.face-color-clear',
    'cad3d.surface.fillet-srf',
    'cad3d.surface.fillet-edge',
    'cad3d.surface.blend-edge',
    'cad3d.surface.untrim-face',
    'cad3d.surface.control-net',
  ]) {
    assert.equal(visibleIds.has(hiddenId), false, `${hiddenId} 应在 Ribbon 上隐藏`)
    assert.equal(laidOut.some((c) => c.id === hiddenId), true, `${hiddenId} 仍在命令注册表保留`)
  }
  for (const visibleId of [
    'cad3d.surface.sweep2',
    'cad3d.surface.extend',
    'cad3d.surface.zebra',
  ]) {
    assert.equal(visibleIds.has(visibleId), true, `${visibleId} 应在曲面 Ribbon 可见`)
  }
})
