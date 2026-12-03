/**
 * P353：CAD3D 视口 **provider 适配层**的单元测试（Node，无 three/DOM）。
 *
 * 覆盖：
 *  - SceneProvider：build 一次 / update 只处理自己的 kind / dispose 一次；
 *  - 实体拾取：可见性过滤、`faceIndex → 面号`、`lastHit` 的领域命中形状；
 *  - OverlayProvider：attach / 每帧 render / dispose 一次（含 gizmo 释放）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  CAD3D_BODIES_PROVIDER_ID,
  CAD3D_GIZMO_PROVIDER_ID,
  CAD3D_PICK_PROVIDER_ID,
  CAD3D_RESULTS_PROVIDER_ID,
  bodyPickableObjects,
  createCad3dBodyPickProvider,
  createCad3dGizmoOverlayProvider,
  createCad3dSceneProvider,
} from '../viewport-providers.js'

function fakeScene() {
  const children = []
  return {
    children,
    add(object) {
      children.push(object)
      return this
    },
    remove(object) {
      const index = children.indexOf(object)
      if (index !== -1) children.splice(index, 1)
      return this
    },
  }
}

test('provider id 常量稳定（验收/诊断按它断言）', () => {
  assert.equal(CAD3D_BODIES_PROVIDER_ID, 'cad3d-bodies')
  assert.equal(CAD3D_RESULTS_PROVIDER_ID, 'cad3d-results')
  assert.equal(CAD3D_PICK_PROVIDER_ID, 'cad3d-body')
  assert.equal(CAD3D_GIZMO_PROVIDER_ID, 'cad3d-gizmo')
})

test('SceneProvider：build 一次、update 只处理自己的 kind、dispose 一次', () => {
  const scene = fakeScene()
  const group = { name: 'bodies' }
  const rebuilds = []
  const provider = createCad3dSceneProvider({
    id: 'cad3d-test',
    owns: ['bodies'],
    mount: ({ scene: target }) => target.add(group),
    unmount: () => scene.remove(group),
    rebuild: (detail) => rebuilds.push(detail),
  })

  assert.equal(provider.stats().built, false)
  provider.update({ kind: 'rebuild', detail: { solid: 1 } })
  assert.deepEqual(rebuilds, [], 'build 之前的 update 是 no-op')
  assert.equal(provider.stats().buildCount, 0)

  provider.build({ scene, units: {}, ownership: {}, requestRender: () => {} })
  provider.build({ scene, units: {}, ownership: {}, requestRender: () => {} })
  assert.equal(provider.stats().buildCount, 1, '重复 build 幂等')
  assert.deepEqual(scene.children, [group], 'mount 把组挂进场景')

  provider.update({ kind: 'rebuild', detail: { solid: 2 } })
  provider.update({ kind: 'other', detail: { solid: 3 } })
  assert.deepEqual(rebuilds, [{ solid: 2 }], '不关心的 kind 被跳过')
  assert.equal(provider.stats().updateCount, 1)
  assert.equal(provider.stats().skippedUpdates, 1)
  assert.equal(provider.stats().lastChangeKind, 'rebuild')

  provider.dispose()
  provider.dispose()
  assert.equal(provider.stats().disposed, true)
  assert.deepEqual(scene.children, [], 'dispose 只摘对象（几何由视口释放）')
})

test('SceneProvider：缺 id / mount 时抛错', () => {
  assert.throws(() => createCad3dSceneProvider({ mount: () => {} }), TypeError)
  assert.throws(() => createCad3dSceneProvider({ id: 'x' }), TypeError)
})

test('bodyPickableObjects：隐藏的体不参与拾取（P312 口径）', () => {
  const entries = [
    { object: { visible: true }, meshObject: { id: 'a' } },
    { object: { visible: false }, meshObject: { id: 'b' } },
    { object: { visible: true }, meshObject: { visible: false, id: 'c' } },
    { object: {}, meshObject: { id: 'd' } },
    { object: { visible: true } },
    null,
  ]
  const objects = bodyPickableObjects(entries)
  assert.deepEqual(objects.map((object) => object.id), ['a', 'd'])
  assert.deepEqual(bodyPickableObjects(null), [])
})

test('PickProvider：faceIndex → 面号，返回 {kind:body,id,subId} 与 lastHit', () => {
  const meshA = { id: 'mesh-a' }
  const meshB = { id: 'mesh-b' }
  const entries = [
    {
      bodyId: 'body-1',
      object: { visible: true },
      meshObject: meshA,
      faceOfTriangle: [7, 7, 9, 9],
    },
    {
      bodyId: 'body-2',
      object: { visible: false },
      meshObject: meshB,
      faceOfTriangle: [1, 1, 1, 1],
    },
  ]
  const provider = createCad3dBodyPickProvider({
    getEntries: () => entries,
    // 与 geo-brep-session.faceIdOfTriangle 同语义的桩：按下标取值。
    resolveFaceId: (faceOfTriangle, index) => faceOfTriangle?.[index] ?? null,
  })

  assert.deepEqual(
    provider.pickables(),
    [meshA],
    'pickables 只给可见体的网格',
  )
  assert.equal(provider.lastHit(), null)

  const selection = provider.resolve({
    object: meshA,
    faceIndex: 2,
    distance: 3.5,
  })
  assert.deepEqual(selection, { kind: 'body', id: 'body-1', subId: 9 })
  assert.deepEqual(provider.lastHit(), {
    bodyId: 'body-1',
    faceId: 9,
    triangleIndex: 2,
    distance: 3.5,
  })

  // 没有 faceIndex（打到体但没打到面 / Points/Line）：subId 省略，faceId null。
  const noFace = provider.resolve({ object: meshA, distance: 1 })
  assert.deepEqual(noFace, { kind: 'body', id: 'body-1' })
  assert.equal(provider.lastHit().faceId, null)
  assert.equal(provider.lastHit().triangleIndex, null)

  // 未知对象：null 让内核继续看下一个命中。
  assert.equal(provider.resolve({ object: { id: 'other' } }), null)
  assert.equal(provider.stats().resolveMisses, 1)
})

test('PickProvider：面号解析返回非法值时当作"没点中面"', () => {
  const mesh = { id: 'mesh' }
  const provider = createCad3dBodyPickProvider({
    getEntries: () => [
      { bodyId: 4, object: { visible: true }, meshObject: mesh, faceOfTriangle: [1] },
    ],
    resolveFaceId: () => Number.NaN,
  })
  assert.deepEqual(provider.resolve({ object: mesh, faceIndex: 0 }), {
    kind: 'body',
    id: 4,
  })
  assert.equal(provider.lastHit().faceId, null)
})

test('PickProvider：缺 getEntries 时抛错', () => {
  assert.throws(() => createCad3dBodyPickProvider({}), TypeError)
})

test('OverlayProvider：attach / render 计数 / dispose 只调一次', () => {
  const frames = []
  let disposed = 0
  const provider = createCad3dGizmoOverlayProvider({
    id: 'cad3d-test-gizmo',
    renderFrame: (context) => frames.push(context),
    disposeGizmo: () => {
      disposed += 1
    },
  })

  provider.attach()
  assert.equal(provider.stats().attached, true)
  provider.render({ width: 640, height: 480, pixelRatio: 2 })
  provider.render({ width: 0, height: 0 })
  assert.equal(frames.length, 2)
  assert.equal(provider.stats().renderCalls, 2)
  assert.deepEqual(provider.stats().lastContext, {
    width: 0,
    height: 0,
    pixelRatio: null,
  })

  provider.dispose()
  provider.dispose()
  assert.equal(disposed, 1, 'gizmo 只释放一次')
  provider.render({ width: 10, height: 10 })
  assert.equal(frames.length, 2, 'dispose 之后 render 是 no-op')
})

test('OverlayProvider：缺 renderFrame 时抛错', () => {
  assert.throws(() => createCad3dGizmoOverlayProvider({}), TypeError)
})
