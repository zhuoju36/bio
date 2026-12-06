/**
 * P314 新增 AI 工具的契约测试。
 *
 * 用假视口把"图层 / 标注 / 布局 / 外部参照 / 文件 / 剪贴板"这些能力表跑完：
 * 工具真的调用视口 API、真的改 editor、返回可渲染的一句话。
 *
 * 影响面单独钉住：文件打开/保存/另存为是 irreversible（未确认必须被拦下），
 * 其余是 read/reversible。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { DraftEditor } from '../client/editor.js'
import { createToolBridge } from '../client/tool-bridge.js'

import { DRAWING } from './helpers.js'

/** 带 P314 能力的假视口：每个方法记录调用并返回可读结果。 */
function fakeViewport() {
  const editor = new DraftEditor()
  editor.load({ ...DRAWING, layers: [...DRAWING.layers, '标注'] })
  const calls = []
  const state = {
    layers: [
      { name: '0', visible: true, count: 0 },
      { name: '梁', visible: true, count: 2 },
      { name: '标注', visible: true, count: 0 },
    ],
    currentLayer: '梁',
  }
  const layoutState = {
    space: 'model',
    spaceName: '模型空间',
    layouts: [],
    layout: null,
    selectedViewport: null,
  }
  const xrefs = []
  return {
    editor,
    calls,
    refresh() {
      calls.push('refresh')
    },
    fit() {},
    state: () => ({ tool: 'select' }),
    layers() {
      return { drawing: DRAWING, currentLayer: state.currentLayer, entityCount: editor.entities.length, layers: state.layers }
    },
    createLayer(name) {
      calls.push(`createLayer:${name}`)
      if (!name || name.trim() === '') return { ok: false, message: '图层名不能为空' }
      state.layers.push({ name, visible: true, count: 0 })
      state.currentLayer = name
      return { ok: true, message: `已新建图层「${name}」并设为当前层` }
    },
    setCurrentLayer(name) {
      state.currentLayer = name
      return { ok: true, message: `当前图层：${name}` }
    },
    setSelectedLayer(layer) {
      const result = editor.setLayerForSelected(layer)
      return result.changed === true
        ? { ok: true, message: `已把 ${result.touched} 个图元改到图层「${layer}」` }
        : { ok: false, message: result.reason ?? '更改图层失败' }
    },
    setLayerVisible(name, visible) {
      const layer = state.layers.find((item) => item.name === name)
      if (layer === undefined) return { ok: false, message: `图层「${name}」不存在` }
      layer.visible = visible
      return { ok: true, message: `图层「${name}」已${visible ? '显示' : '隐藏'}` }
    },
    setLayerColor(name, color) {
      calls.push(`setLayerColor:${name}=${color}`)
      const layer = state.layers.find((item) => item.name === name)
      if (layer === undefined) return { ok: false, message: `图层「${name}」不存在` }
      if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
        return { ok: false, message: '图层颜色需要 #rrggbb 格式' }
      }
      layer.color = color.toLowerCase()
      return { ok: true, message: `图层「${name}」颜色：${color.toLowerCase()}` }
    },
    setSnapOption(key, value) {
      calls.push(`snap:${key}=${value}`)
      return { ok: true, message: `捕捉项 ${key} 已${value ? '打开' : '关闭'}` }
    },
    setSnapEnabled(value) {
      calls.push(`snap-enabled:${value}`)
    },
    setOrtho(value) {
      calls.push(`ortho:${value}`)
      return { ok: true, message: `正交已${value ? '打开' : '关闭'}` }
    },
    setGrid(value) {
      calls.push(`grid:${value}`)
      return { ok: true, message: `栅格已${value ? '打开' : '关闭'}` }
    },
    layoutState() {
      return layoutState
    },
    createLayout(name) {
      const layout = { id: `layout-${layoutState.layouts.length + 1}`, name: name ?? '布局1', viewports: [] }
      layoutState.layouts.push(layout)
      layoutState.layout = layout
      layoutState.space = layout.id
      return { ok: true, message: `已新建布局「${layout.name}」` }
    },
    createViewport() {
      layoutState.layout?.viewports.push({
        id: 1,
        x: 10,
        y: 10,
        width: 200,
        height: 100,
        scale: 1,
        scaleLabel: '1:1',
      })
      return { ok: true, message: '已新建视口 #1' }
    },
    updateViewport(id, patch) {
      calls.push(`updateViewport:${id}:${JSON.stringify(patch)}`)
      return { ok: true, message: `已更新视口 #${id}` }
    },
    deleteViewport(id) {
      return { ok: true, message: `已删除视口 #${id}` }
    },
    setSpace(id) {
      layoutState.space = id
      return { ok: true, message: id === 'model' ? '已切换到模型空间' : `已切换到布局 ${id}` }
    },
    xrefs() {
      return xrefs
    },
    attachXref(name) {
      if (name === 'missing.dxf') {
        return Promise.resolve({ ok: false, message: `外部参照不存在：/tmp/drafts/${name}。请重新附着。` })
      }
      xrefs.push({ name, path: `/tmp/drafts/${name}`, entityCount: 1, missing: false, visible: true })
      return Promise.resolve({ ok: true, message: `已附着外部参照「${name}」` })
    },
    reloadXref(name) {
      return Promise.resolve({ ok: true, message: `已重载外部参照「${name}」` })
    },
    reloadAllXrefs() {
      return Promise.resolve({ ok: true, message: `已重载 ${xrefs.length} 个外部参照` })
    },
    setXrefVisible(name, visible) {
      const ref = xrefs.find((item) => item.name === name)
      if (ref !== undefined) ref.visible = visible
      return { ok: true, message: `外部参照「${name}」已${visible ? '启用' : '卸载'}` }
    },
    setAllXrefsVisible(visible) {
      for (const ref of xrefs) ref.visible = visible
      return { ok: true, message: `参照已${visible ? '启用' : '卸载'}` }
    },
    detachXref(name) {
      const index = xrefs.findIndex((item) => item.name === name)
      if (index >= 0) xrefs.splice(index, 1)
      return { ok: true, message: `已移除外部参照「${name}」` }
    },
    bindXref(name) {
      calls.push(`bind:${name}`)
      return { ok: true, message: `已绑定「${name}」` }
    },
    clipboardCopy() {
      return { ok: true, message: '已复制 2 个图元到剪贴板' }
    },
    clipboardCut() {
      return { ok: true, message: '已剪切 2 个图元' }
    },
    clipboardPaste() {
      return { ok: true, message: '已粘贴 2 个图元（偏移 300）' }
    },
    createGroup(name) {
      return { ok: true, message: `已创建编组「${name}」` }
    },
    selectGroup(name) {
      return { ok: true, message: `已选择编组「${name}」` }
    },
    ungroup(name) {
      return { ok: true, message: `已解除编组「${name}」` }
    },
    openFile(name) {
      if (name === 'missing.dxf') {
        return Promise.resolve({ ok: false, message: '图纸不存在：/tmp/drafts/missing.dxf。请放进图纸目录。' })
      }
      return Promise.resolve({ ok: true, message: `已打开：/tmp/drafts/${name}`, path: `/tmp/drafts/${name}` })
    },
    saveFile() {
      return Promise.resolve({ ok: true, message: '已保存：/tmp/drafts/drawing.dxf', path: '/tmp/drafts/drawing.dxf' })
    },
    saveFileAs(name) {
      return Promise.resolve({ ok: true, message: `已另存为：/tmp/drafts/${name}`, path: `/tmp/drafts/${name}` })
    },
  }
}

function bridgeOver() {
  const viewport = fakeViewport()
  return { viewport, bridge: createToolBridge(viewport) }
}

async function ok(bridge, name, args = {}, options = undefined) {
  const outcome = await bridge.call(name, args, options)
  assert.equal(
    outcome.ok,
    true,
    outcome.ok === false ? `${outcome.error} ${JSON.stringify(outcome.issues ?? [])}` : '',
  )
  return outcome
}

test('图层：读、建、改当前层、改选中层、可见性', async () => {
  const { bridge, viewport } = bridgeOver()
  const read = await ok(bridge, 'cad.layers')
  assert.equal(read.value.currentLayer, '梁')
  assert.ok(read.value.layers.some((layer) => layer.name === '标注'))

  const created = await ok(bridge, 'cad.create_layer', { name: '墙' })
  assert.match(created.content[0].text, /墙/)
  assert.equal(viewport.calls.includes('createLayer:墙'), true)

  viewport.editor.setSelection([1])
  const changed = await ok(bridge, 'cad.set_layer', { layer: '标注' })
  assert.match(changed.content[0].text, /1 个图元改到图层/)
  assert.equal(viewport.editor.entities[0].layer, '标注')

  const hidden = await ok(bridge, 'cad.set_layer_visibility', { layer: '标注', visible: false })
  assert.match(hidden.content[0].text, /隐藏/)
})

test('图层颜色：cad.set_layer_color 写文档，cad.layers 读回（P325）', async () => {
  const { bridge, viewport } = bridgeOver()
  const colored = await ok(bridge, 'cad.set_layer_color', { layer: '梁', color: '#FF0000' })
  assert.match(colored.content[0].text, /#ff0000/, '结果里给规范化的颜色')
  assert.equal(viewport.calls.includes('setLayerColor:梁=#FF0000'), true)

  const read = await ok(bridge, 'cad.layers')
  const beam = read.value.layers.find((layer) => layer.name === '梁')
  assert.equal(beam.color, '#ff0000', 'cad.layers 应带图层颜色')

  // 颜色格式不对 → 工具失败并给可操作原因（不是静默忽略）
  const failed = await bridge.call('cad.set_layer_color', { layer: '梁', color: 'red' })
  assert.equal(failed.ok, false)
  assert.match(String(failed.error ?? ''), /#rrggbb/)
})

test('标注：AI 创建的线性标注是真实 DIMENSION（dimType/定义点/文字）', async () => {
  const { bridge, viewport } = bridgeOver()
  const before = viewport.editor.entities.length
  const outcome = await ok(bridge, 'cad.annotate', {
    kind: 'linear',
    p1: [0, 0],
    p2: [100, 0],
    linePoint: [50, 40],
  })
  assert.match(outcome.content[0].text, /新增 1 个/)
  assert.equal(viewport.editor.entities.length, before + 1)
  const dimension = viewport.editor.entities.find((entity) => entity.kind === 'dimension')
  assert.ok(dimension, '线性标注应落成真实 dimension 图元')
  assert.equal(dimension.dimType, 'linear')
  assert.deepEqual(dimension.points3d, [0, 0, 0, 100, 0, 0, 50, 40, 0])
  assert.equal(dimension.text, undefined, '无文字替代，渲染时按样式精度现算')
  assert.equal(dimension.measurement, 100)
  assert.equal(dimension.layer, '标注', '标注落到「标注」层')
})

test('标注：半径/直径/角度/文字都可用；参数缺失给可操作错误', async () => {
  const { bridge } = bridgeOver()
  const radius = await ok(bridge, 'cad.annotate', {
    kind: 'radius',
    center: [0, 0],
    radius: 30,
    point: [30, 0],
  })
  assert.ok(radius.value.created >= 2)
  const diameter = await ok(bridge, 'cad.annotate', {
    kind: 'diameter',
    center: [0, 0],
    radius: 30,
    point: [30, 0],
  })
  assert.ok(diameter.value.created >= 2)
  const angular = await ok(bridge, 'cad.annotate', {
    kind: 'angular',
    vertex: [0, 0],
    legA: [50, 0],
    legB: [0, 50],
  })
  assert.ok(angular.value.created >= 3)
  const text = await ok(bridge, 'cad.annotate', { kind: 'text', point: [5, 5], text: '注释' })
  assert.ok(text.value.created >= 1)

  const invalid = await bridge.call('cad.annotate', { kind: 'text', point: [1, 1] })
  assert.equal(invalid.ok, false)
  assert.match(invalid.error, /text/)
})

test('捕捉/正交/栅格：显式设值而不是"再切一次"', async () => {
  const { bridge, viewport } = bridgeOver()
  await ok(bridge, 'cad.set_snap', { enabled: false, endpoint: false, nearest: true })
  assert.ok(viewport.calls.includes('snap-enabled:false'))
  assert.ok(viewport.calls.includes('snap:endpoint=false'))
  assert.ok(viewport.calls.includes('snap:nearest=true'))
  await ok(bridge, 'cad.set_ortho', { enabled: true })
  await ok(bridge, 'cad.set_grid', { enabled: false })
  assert.ok(viewport.calls.includes('ortho:true'))
  assert.ok(viewport.calls.includes('grid:false'))

  const none = await bridge.call('cad.set_snap', {})
  assert.equal(none.ok, false)
  assert.match(none.error, /至少给 enabled/)
})

test('布局：读、新建、视口增改删、切空间', async () => {
  const { bridge } = bridgeOver()
  const empty = await ok(bridge, 'cad.layouts')
  assert.equal(empty.value.space, 'model')
  assert.deepEqual(empty.value.layouts, [])

  await ok(bridge, 'cad.create_layout', { name: '布局A' })
  const after = await ok(bridge, 'cad.layouts')
  assert.equal(after.value.layouts.length, 1)
  assert.equal(after.value.layouts[0].name, '布局A')

  await ok(bridge, 'cad.create_viewport')
  await ok(bridge, 'cad.update_viewport', { id: 1, width: 200, scale: '1:100' })
  await ok(bridge, 'cad.delete_viewport', { id: 1 })
  await ok(bridge, 'cad.set_space', { space: 'model' })
  const state = await ok(bridge, 'cad.layouts')
  assert.equal(state.value.space, 'model')
})

test('编组/剪贴板：动作枚举与结果文案', async () => {
  const { bridge } = bridgeOver()
  const copy = await ok(bridge, 'cad.clipboard', { action: 'copy' })
  assert.match(copy.content[0].text, /复制/)
  await ok(bridge, 'cad.clipboard', { action: 'paste' })
  const group = await ok(bridge, 'cad.group', { action: 'create', name: 'G1' })
  assert.match(group.content[0].text, /编组/)
  const select = await ok(bridge, 'cad.group', { action: 'select', name: 'G1' })
  assert.match(select.content[0].text, /选择编组/)
})

test('外部参照：真实读取；列表/重载/卸载/绑定；缺失给可操作错误', async () => {
  const { bridge } = bridgeOver()
  const attached = await ok(bridge, 'cad.xref_attach', { name: 'xref.dxf' })
  assert.match(attached.content[0].text, /已附着/)
  const listed = await ok(bridge, 'cad.xref_list')
  assert.equal(listed.value.xrefs.length, 1)
  await ok(bridge, 'cad.xref_reload', { name: 'xref.dxf' })
  await ok(bridge, 'cad.xref_unload', { name: 'xref.dxf' })
  await ok(bridge, 'cad.xref_detach', { name: 'xref.dxf' })
  const after = await ok(bridge, 'cad.xref_list')
  assert.equal(after.value.xrefs.length, 0)

  const missing = await bridge.call('cad.xref_attach', { name: 'missing.dxf' })
  assert.equal(missing.ok, false)
  assert.match(missing.error, /外部参照不存在.*重新附着/s)
})

test('文件：打开/保存/另存为是 irreversible，未确认被拦下、确认后才执行', async () => {
  const { bridge } = bridgeOver()
  for (const [name, args] of [
    ['cad.file_open', { name: 'drawing.dxf' }],
    ['cad.file_save', {}],
    ['cad.file_save_as', { name: 'copy.dxf' }],
  ]) {
    const gated = await bridge.call(name, args)
    assert.equal(gated.ok, false, `${name} 未确认时必须被拦下`)
    assert.equal(gated.requiresConfirmation, true)
    const confirmed = await bridge.call(name, args, { confirmed: true })
    assert.equal(confirmed.ok, true, confirmed.ok === false ? confirmed.error : '')
  }
  const open = await bridge.call('cad.file_open', { name: 'drawing.dxf' }, { confirmed: true })
  assert.match(open.value.path, /drawing\.dxf$/)
})
