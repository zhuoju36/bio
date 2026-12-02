/**
 * Phase 5 provider 适配层单测（Node，不碰 three/WebGL）。
 *
 * 三个模块都是纯 JS：SceneProvider 只做生命周期/批次，PickProvider 只做结构
 * 语义，OverlayProvider 只做 DOM 生命周期与增量渲染。真机行为由
 * `docs/ui-mockups/real/p351-acceptance.mjs` 覆盖。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  createStructPickProvider,
  filterPickableObjects,
  memberSelectionOf,
  resolveMemberAtNode,
  STRUCT_PICK_PROVIDER_ID,
} from './viewport-pick-provider.js'
import {
  createStructSceneProvider,
  STRUCT_MODEL_PROVIDER_ID,
  STRUCT_RESULTS_PROVIDER_ID,
} from './viewport-scene-provider.js'
import {
  createStructOverlayProvider,
  STRUCT_OVERLAY_PROVIDER_ID,
} from './viewport-overlay-provider.js'

/* ───────────────────── SceneProvider 适配层 ───────────────────── */

test('SceneProvider：build 挂载一次、update 按 kind 过滤、dispose 摘除一次', () => {
  const log = []
  const provider = createStructSceneProvider({
    id: STRUCT_MODEL_PROVIDER_ID,
    owns: ['members', 'plates'],
    mount: ({ scene, ownership, requestRender }) => {
      log.push(`mount:${scene.kind}`)
      assert.equal(typeof ownership.add, 'function')
      assert.equal(typeof requestRender, 'function')
    },
    rebuild: (detail) => log.push(`rebuild:${detail.reason}`),
    unmount: () => log.push('unmount'),
  })
  provider.build({ scene: { kind: 'host-scene' }, ownership: { add() {} }, requestRender() {} })
  provider.build({ scene: { kind: 'host-scene' }, ownership: { add() {} }, requestRender() {} })
  provider.update({ kind: 'results', detail: { reason: 'ignored' } })
  provider.update({ kind: 'rebuild', detail: { reason: 'model' } })
  provider.update({ kind: 'rebuild', detail: { reason: 'second' } })
  provider.dispose()
  provider.dispose()
  assert.deepEqual(log, ['mount:host-scene', 'rebuild:model', 'rebuild:second', 'unmount'])
  const stats = provider.stats()
  assert.equal(stats.id, STRUCT_MODEL_PROVIDER_ID)
  assert.deepEqual(stats.owns, ['members', 'plates'])
  assert.equal(stats.buildCount, 1)
  assert.equal(stats.updateCount, 2)
  assert.equal(stats.skippedUpdates, 1)
  assert.equal(stats.disposed, true)
})

test('SceneProvider：id 缺失/回调非法时明确报错（注册前就能发现）', () => {
  assert.throws(() => createStructSceneProvider({ mount() {}, rebuild() {} }), /非空 id/)
  assert.throws(
    () => createStructSceneProvider({ id: 'x', rebuild() {} }),
    /mount 必须是函数/,
  )
  assert.throws(
    () => createStructSceneProvider({ id: 'x', mount() {} }),
    /rebuild 必须是函数/,
  )
  // 结果 provider 也是一个独立 id，两个 provider 可以在同一 host 并存。
  assert.notEqual(STRUCT_MODEL_PROVIDER_ID, STRUCT_RESULTS_PROVIDER_ID)
})

/* ───────────────────── PickProvider 适配层 ───────────────────── */

function mesh(memberId, extra = {}) {
  return { userData: { memberId }, visible: true, parent: { visible: true }, ...extra }
}

test('PickProvider：pickables 过滤可见/父级/闸门，resolve 解析成结构选中项', () => {
  const hidden = mesh(2, { visible: false })
  const parentHidden = mesh(3, { parent: { visible: false } })
  const unavailable = mesh(4)
  const visible = mesh(5)
  const provider = createStructPickProvider({
    getObjects: () => [hidden, parentHidden, unavailable, visible],
    isSelectable: (id) => id !== 4,
  })
  assert.deepEqual(provider.pickables(), [visible])
  assert.deepEqual(provider.resolve({ object: visible }), { kind: 'member', id: 5 })
  assert.equal(provider.resolve({ object: unavailable }), null, '隐藏/未激活→不可选')
  assert.equal(provider.resolve({ object: mesh(0) }), null, '非正整数不是构件')
  assert.equal(provider.id, STRUCT_PICK_PROVIDER_ID)
  const stats = provider.stats()
  assert.equal(stats.pickablesCalls, 1)
  assert.equal(stats.resolveCalls, 3)
  assert.equal(stats.resolveMisses, 2)
})

test('PickProvider：pickables 每次实时读取（模型换批次后立即生效）', () => {
  let objects = []
  const provider = createStructPickProvider({ getObjects: () => objects })
  assert.deepEqual(provider.pickables(), [])
  objects = [mesh(9)]
  assert.deepEqual(provider.pickables(), objects)
})

test('filterPickableObjects：没有 memberId 的对象保留给 resolve 判定（与旧口径一致）', () => {
  const proxy = { userData: {}, visible: true, parent: null }
  assert.deepEqual(filterPickableObjects([proxy], () => false), [proxy])
})

test('memberSelectionOf：只接受正整数', () => {
  assert.deepEqual(memberSelectionOf(7), { kind: 'member', id: 7 })
  assert.equal(memberSelectionOf('7'), null)
  assert.equal(memberSelectionOf(0), null)
  assert.equal(memberSelectionOf(Number.NaN), null)
})

test('resolveMemberAtNode：单根直选；多根取射线最近；闸门过滤未激活构件', () => {
  const members = [
    { id: 1, nodeIds: [10, 11], from: [0, 0, 0], to: [1, 0, 0] },
    { id: 2, nodeIds: [10, 12], from: [0, 0, 0], to: [0, 1, 0] },
    { id: 3, nodeIds: [10, 13], from: [0, 0, 0], to: [0, 0, 1] },
    { id: 4, nodeIds: [20, 21], from: [0, 0, 0], to: [2, 0, 0] },
  ]
  const base = {
    members,
    isFrameMember: () => true,
    isSelectable: () => true,
    // 构件 3 最近（1），构件 2 次之（5），构件 1 最远（9）。
    rayDistanceSqToSegment: (_from, to) => (to[0] === 1 ? 9 : to[1] === 1 ? 5 : 1),
  }
  assert.equal(resolveMemberAtNode({ nodeId: 20, ...base }), 4)
  assert.equal(resolveMemberAtNode({ nodeId: 10, ...base }), 3, '多条入射取最近')
  assert.equal(
    resolveMemberAtNode({ nodeId: 10, ...base, isSelectable: (id) => id !== 3 }),
    2,
    '未激活/隐藏构件被闸门排除',
  )
  assert.equal(resolveMemberAtNode({ nodeId: 99, ...base }), null)
  assert.equal(resolveMemberAtNode({ nodeId: 0, ...base }), null)
  // 面构件（isFrameMember=false）不参与结点→构件解析。
  assert.equal(
    resolveMemberAtNode({ nodeId: 10, ...base, isFrameMember: (member) => member.id !== 1 }),
    3,
  )
})

/* ───────────────────── OverlayProvider 适配层 ───────────────────── */

function fakeColorbar() {
  const state = { renders: [], hidden: 0, destroyed: 0, visible: false, element: null }
  return {
    state,
    get visible() {
      return state.visible
    },
    get element() {
      return {
        dataset: { tickSide: 'left', barHeight: '328', barWidth: '20' },
        innerText: state.renders.length === 0 ? '' : state.renders.at(-1).title,
      }
    },
    render(spec, layout) {
      state.renders.push({ ...spec, layout })
      state.visible = true
    },
    hide() {
      state.hidden += 1
      state.visible = false
    },
    destroy() {
      state.destroyed += 1
    },
  }
}

function fakeNotesElement() {
  return {
    textContent: '',
    removed: false,
    append() {},
    remove() {
      this.removed = true
    },
  }
}

function ownershipScope() {
  const resources = []
  return {
    resources,
    add(resource) {
      resources.push(resource)
      return resource
    },
    dispose() {
      for (const resource of [...resources].reverse()) resource.dispose()
      resources.length = 0
    },
  }
}

test('OverlayProvider：attach 建色条/问题清单并登记所有权；render 只在标脏后写 DOM', () => {
  const colorbar = fakeColorbar()
  const notes = fakeNotesElement()
  const parent = { append() {} }
  let legend = null
  let lines = []
  let renders = 0
  const provider = createStructOverlayProvider({
    id: STRUCT_OVERLAY_PROVIDER_ID,
    parent,
    createColorbar: () => colorbar,
    createNotesElement: () => notes,
    getLegend: () => legend,
    getNotes: () => lines,
    layoutInput: () => ({ width: 1200, height: 800, windowWidth: 1500 }),
  })
  const ownership = ownershipScope()
  provider.attach({ ownership, requestRender: () => (renders += 1) })
  provider.render()
  assert.equal(colorbar.state.renders.length, 0, '没有内容时不制造空色条')
  assert.equal(colorbar.state.hidden, 1)

  legend = {
    title: '位移 (mm)',
    ticks: ['2.000', '1.000', '0.000'],
    gradient: 'linear-gradient(to top, rgb(0,0,0))',
    note: '',
  }
  provider.invalidateLegend()
  assert.equal(renders, 1, '标脏后请求下一帧')
  provider.render()
  assert.equal(colorbar.state.renders.length, 1)
  assert.equal(colorbar.state.renders[0].title, '位移 (mm)')
  assert.equal(colorbar.state.renders[0].layout.width, 1200)

  // 内容相同：重新标脏后仍短路（相机转动不会重排色条）。
  provider.invalidateLegend()
  provider.render()
  assert.equal(colorbar.state.renders.length, 1)
  // 内容变化：再画一次。
  legend = { ...legend, title: '弯矩 M_z' }
  provider.invalidateLegend()
  provider.render()
  assert.equal(colorbar.state.renders.length, 2)

  lines = ['缺少构件利用率']
  provider.invalidateNotes()
  provider.render()
  assert.match(notes.textContent, /缺少构件利用率/)

  const stats = provider.stats()
  assert.equal(stats.legendRenders, 2)
  assert.equal(stats.legendHides, 1)
  assert.equal(stats.legendSkips, 1)
  assert.equal(stats.notesUpdates, 2, 'attach 时清空一次 + 新内容一次')

  // 释放：provider.dispose 之后 ownership 兜底释放 DOM（色条 destroy / 节点移除）。
  provider.dispose()
  provider.dispose()
  ownership.dispose()
  assert.equal(colorbar.state.destroyed, 1)
  assert.equal(notes.removed, true)
  assert.equal(provider.colorbarInfo(), null)
})

test('OverlayProvider：update(change) 标脏并可请求下一帧；attach 幂等', () => {
  const colorbar = fakeColorbar()
  let renders = 0
  let legend = { title: 'a', ticks: ['1'], gradient: 'x' }
  const provider = createStructOverlayProvider({
    parent: { append() {} },
    createColorbar: () => colorbar,
    createNotesElement: fakeNotesElement,
    getLegend: () => legend,
    getNotes: () => [],
    layoutInput: () => ({ width: 800, height: 600, windowWidth: 1000 }),
  })
  const ownership = ownershipScope()
  provider.attach({ ownership, requestRender: () => (renders += 1) })
  provider.attach({ ownership, requestRender: () => (renders += 1) })
  provider.update({ kind: 'rebuild', detail: {} })
  assert.equal(renders, 1)
  provider.render()
  assert.equal(colorbar.state.renders.length, 1)
  provider.update({ kind: 'rebuild', detail: {} })
  provider.render()
  assert.equal(colorbar.state.renders.length, 1, '内容签名没变 → 短路')
})
