/**
 * Phase 5 **provider 契约测试**：跨专业共用的语义，不接业务、不碰 WebGL。
 *
 * 覆盖：
 *  1. `PickProvider.pickables()` + `resolve()` 经内核 `Picker` 真正落地：
 *     命中解析return 的是**领域标签**，内核不解释 kind；
 *  2. `resolve()` 返回 null 表示"这个命中不是可选项"，继续下一个命中/provider；
 *  3. `pickables()` 每次拾取实时读取（provider 不缓存失效对象）；
 *  4. `SceneProvider` / `OverlayProvider` / `PickProvider` 的 `update()` 收到
 *     同一个 `SceneChange`（含 detail 引用），这是"一次 sync 合并重建"的契约；
 *  5. `SceneProviderContext` / `OverlayProviderContext` 的所有权作用域与
 *     `requestRender()` 由宿主提供，provider 不需要反向 import 宿主。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import * as THREE from 'three'

import type {
  OverlayProvider,
  PickProvider,
  SceneChange,
  SceneProvider,
  ViewportSelectionItem,
} from './contracts.ts'
import { Picker } from './picker.ts'
import { createProviderOwnership } from './provider-ownership.ts'
import { createFakeViewportHost } from './testing/fake-host.ts'

function pickerWithCamera(target = new THREE.Vector3(0, 0, 0)): {
  picker: Picker
  camera: THREE.PerspectiveCamera
} {
  const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  camera.up.set(0, 0, 1)
  camera.position.set(0, 0, 10)
  camera.lookAt(target)
  camera.updateMatrixWorld(true)
  return { picker: new Picker({ camera }), camera }
}

function boxMesh(memberId: number): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshBasicMaterial(),
  )
  mesh.userData.memberId = memberId
  mesh.updateMatrixWorld(true)
  return mesh
}

test('PickProvider：pickables 求交后由领域 resolve 出 {kind,id}，内核只当不透明标签', () => {
  const { picker } = pickerWithCamera()
  const mesh = boxMesh(42)
  const provider: PickProvider = {
    id: 'struct-pick',
    pickables: () => [mesh],
    resolve: (hit) => {
      const memberId = (hit.object as THREE.Mesh).userData.memberId
      assert.ok(Array.isArray(hit.point), 'PickHit 应带命中点')
      assert.ok(typeof hit.distance === 'number', 'PickHit 应带距离')
      return { kind: 'member', id: memberId }
    },
  }
  picker.setFromNdc(0, 0)
  const hit = picker.pickProviders([provider])
  assert.ok(hit !== null)
  assert.equal(hit.providerId, 'struct-pick')
  assert.deepEqual(hit.selection, { kind: 'member', id: 42 })
  assert.equal(hit.hit.object, mesh)
})

test('PickProvider：resolve 返回 null 时继续看下一个命中/provider（拾取代理不选）', () => {
  const { picker } = pickerWithCamera()
  const proxy = boxMesh(-1)
  proxy.position.set(0, 0, 2)
  proxy.updateMatrixWorld(true)
  const real = boxMesh(7)
  const proxyProvider: PickProvider = {
    id: 'proxy',
    pickables: () => [proxy, real],
    resolve: (hit) =>
      (hit.object as THREE.Mesh).userData.memberId === -1
        ? null
        : { kind: 'member', id: (hit.object as THREE.Mesh).userData.memberId },
  }
  picker.setFromNdc(0, 0)
  const hit = picker.pickProviders([proxyProvider])
  assert.ok(hit !== null)
  assert.deepEqual(hit.selection, { kind: 'member', id: 7 })
})

test('PickProvider：pickables 每次实时读取，模型换对象后下一次拾取立即命中新对象', () => {
  const { picker } = pickerWithCamera()
  let current: THREE.Object3D[] = []
  const provider: PickProvider = {
    id: 'live',
    pickables: () => current,
    resolve: () => ({ kind: 'member', id: 9 }),
  }
  picker.setFromNdc(0, 0)
  assert.equal(picker.pickProviders([provider]), null, '模型未建时无可拾取对象')
  current = [boxMesh(9)]
  const hit = picker.pickProviders([provider])
  assert.ok(hit !== null)
  assert.deepEqual(hit.selection, { kind: 'member', id: 9 })
})

test('Scene/Pick/Overlay provider 的 update 收到同一个 SceneChange 引用（含 detail）', () => {
  const viewport = createFakeViewportHost({
    container: Object.freeze({}),
    units: { length: 'm' },
  })
  const seen: Array<{ kind: string; detail: unknown }> = []
  const detail = { reason: 'solve' }
  const change: SceneChange = { kind: 'results', detail }
  const record = (source: string) => (value: SceneChange) => {
    assert.equal(value, change, '所有 provider 应拿到同一个 change 对象')
    seen.push({ kind: `${source}:${value.kind}`, detail: value.detail })
  }
  const scene: SceneProvider = {
    id: 'scene',
    build: () => {},
    update: record('scene'),
    dispose: () => {},
  }
  const pick: PickProvider = {
    id: 'pick',
    pickables: () => [],
    resolve: () => null,
    update: record('pick'),
  }
  const overlay: OverlayProvider = {
    id: 'overlay',
    render: () => {},
    update: record('overlay'),
    dispose: () => {},
  }
  viewport.addSceneProvider(scene)
  viewport.addPickProvider(pick)
  viewport.addOverlayProvider(overlay)
  viewport.dispatchSceneChange(change)
  assert.deepEqual(
    seen.map((entry) => entry.kind),
    ['scene:results', 'pick:results', 'overlay:results'],
  )
  for (const entry of seen) assert.equal(entry.detail, detail)
})

test('所有权作用域：同一对象重复登记只释放一次，销毁后登记立即释放', () => {
  const ownership = createProviderOwnership()
  let disposals = 0
  const resource = { dispose: () => (disposals += 1) }
  ownership.add(resource)
  ownership.add(resource)
  assert.equal(ownership.size, 1)
  assert.equal(ownership.has(resource), true)
  ownership.dispose()
  assert.equal(disposals, 1)
  assert.equal(ownership.disposed, true)
  // 宿主销毁后的迟到登记：立即释放，不制造泄漏。
  ownership.add({ dispose: () => (disposals += 1) })
  assert.equal(disposals, 2)
  ownership.dispose()
  assert.equal(disposals, 2)
})

test('PickProvider 契约允许子对象 subId（CAD 用），结构对象级可省略', () => {
  const item: ViewportSelectionItem = { kind: 'face', id: 3, subId: 12 }
  assert.equal(item.subId, 12)
  const structural: ViewportSelectionItem = { kind: 'member', id: 5 }
  assert.equal('subId' in structural, false)
})
