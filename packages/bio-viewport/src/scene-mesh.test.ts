/**
 * M0（ADR-0064）**只读三角网格快照注册表**契约测试。
 *
 * 这个文件钉的是"分析插件能拿到几何"的最小语义，不碰 three / DOM：
 *  1. 没有来源 → `null`（不许假装空快照）；
 *  2. 注册/退订幂等，重复 id **抛错**（不静默覆盖）；
 *  3. 多来源合并：`meshes` 按注册顺序拼接、`revision` 取最大值；
 *  4. 来源的变更原样转发给订阅方；退订后不再收到、监听方抛错不互相阻断；
 *  5. 交不出快照（返回 null / 抛错）的来源被跳过，全部交不出时整体为 null。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import type {
  SceneMeshChange,
  SceneMeshEntry,
  SceneMeshSnapshot,
  SceneMeshSource,
} from './scene-mesh.ts'
import { SCENE_MESH_CHANGE_KINDS, createSceneMeshRegistry } from './scene-mesh.ts'

/** 一条最小三角形（世界坐标；只有几何语义，没有 three）。 */
function triangleEntry(bodyId: string): SceneMeshEntry {
  return {
    bodyId,
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
}

function snapshotOf(revision: number, bodies: readonly string[], note?: string): SceneMeshSnapshot {
  return {
    revision,
    lengthUnit: 'm',
    meshes: bodies.map(triangleEntry),
    ...(note === undefined ? {} : { note }),
  }
}

interface FakeSource extends SceneMeshSource {
  emit(change: SceneMeshChange): void
  readonly subscribed: boolean
  readonly subscribeCalls: number
  readonly unsubscribeCalls: number
}

/** 假来源：记录订阅/退订次数，允许测试主动 emit。 */
function fakeSource(id: string, current: () => SceneMeshSnapshot | null): FakeSource {
  const listeners = new Set<(change: SceneMeshChange) => void>()
  let subscribeCalls = 0
  let unsubscribeCalls = 0
  return {
    id,
    snapshot: current,
    subscribe(listener) {
      subscribeCalls += 1
      listeners.add(listener)
      return () => {
        if (!listeners.delete(listener)) return
        unsubscribeCalls += 1
      }
    },
    emit(change) {
      for (const listener of [...listeners]) listener(change)
    },
    get subscribed() {
      return listeners.size > 0
    },
    get subscribeCalls() {
      return subscribeCalls
    },
    get unsubscribeCalls() {
      return unsubscribeCalls
    },
  }
}

test('场景网格注册表：没有来源时 snapshot 返回 null（不假装空快照）', () => {
  const registry = createSceneMeshRegistry()
  assert.equal(registry.snapshot(), null)
  assert.deepEqual(registry.sourceIds, [])
})

test('场景网格注册表：注册/退订幂等，退订后不再出现在 sourceIds / snapshot', () => {
  const registry = createSceneMeshRegistry()
  const source = fakeSource('cad3d-bodies', () => snapshotOf(3, ['body-1']))
  const off = registry.register(source)
  assert.deepEqual(registry.sourceIds, ['cad3d-bodies'])
  assert.equal(source.subscribed, true)
  assert.deepEqual(registry.snapshot()?.meshes.map((mesh) => mesh.bodyId), ['body-1'])

  off()
  // 幂等：第二次退订不重复退订、不抛错。
  off()
  assert.equal(source.unsubscribeCalls, 1)
  assert.equal(source.subscribed, false)
  assert.deepEqual(registry.sourceIds, [])
  assert.equal(registry.snapshot(), null)
})

test('场景网格注册表：重复 id 抛错（不静默覆盖已有来源）', () => {
  const registry = createSceneMeshRegistry()
  const first = fakeSource('dup', () => snapshotOf(1, ['a']))
  const second = fakeSource('dup', () => snapshotOf(2, ['b']))
  registry.register(first)
  assert.throws(() => registry.register(second), /场景网格来源 id 重复：dup/)
  // 失败注册不能留下半截状态：来源仍是第一个、第二个没被订阅。
  assert.deepEqual(registry.sourceIds, ['dup'])
  assert.equal(first.subscribed, true)
  assert.equal(second.subscribeCalls, 0)
  assert.deepEqual(registry.snapshot()?.meshes.map((mesh) => mesh.bodyId), ['a'])
})

test('场景网格注册表：非法来源抛 TypeError', () => {
  const registry = createSceneMeshRegistry()
  assert.throws(() => registry.register(null as unknown as SceneMeshSource), TypeError)
  assert.throws(
    () => registry.register({ id: '', snapshot: () => null, subscribe: () => () => {} }),
    /id 必须是非空字符串/,
  )
  assert.throws(
    () =>
      registry.register({
        id: 'no-snapshot',
        subscribe: () => () => {},
      } as unknown as SceneMeshSource),
    /缺少 snapshot/,
  )
  assert.throws(
    () =>
      registry.register({
        id: 'no-subscribe',
        snapshot: () => null,
      } as unknown as SceneMeshSource),
    /缺少 subscribe/,
  )
})

test('场景网格注册表：多来源合并——meshes 按注册顺序拼接，revision 取最大值', () => {
  const registry = createSceneMeshRegistry()
  registry.register(fakeSource('a', () => snapshotOf(2, ['a-1', 'a-2'])))
  registry.register(fakeSource('b', () => snapshotOf(9, ['b-1'])))

  const merged = registry.snapshot()
  assert.ok(merged !== null)
  assert.equal(merged.revision, 9, 'revision 取各来源最大值')
  assert.equal(merged.lengthUnit, 'm')
  assert.deepEqual(
    merged.meshes.map((mesh) => mesh.bodyId),
    ['a-1', 'a-2', 'b-1'],
    '合并顺序 = 注册顺序（内核不替业务挑赢家）',
  )
  assert.equal(merged.note, undefined, '没有来源自述说明时省略 note')
})

test('场景网格注册表：来源 note 合并，长度单位不一致时如实标注', () => {
  const registry = createSceneMeshRegistry()
  registry.register(fakeSource('a', () => snapshotOf(1, ['a-1'], '仅导出可见对象')))
  registry.register(
    fakeSource('b', () => ({
      revision: 4,
      lengthUnit: 'mm',
      meshes: [triangleEntry('b-1')],
    })),
  )
  const merged = registry.snapshot()
  assert.ok(merged !== null)
  assert.equal(merged.lengthUnit, 'm', 'lengthUnit 取第一个交得出快照的来源')
  assert.match(merged.note ?? '', /仅导出可见对象/)
  assert.match(merged.note ?? '', /长度单位不一致（mm ≠ m）/)
})

test('场景网格注册表：交不出快照的来源被跳过，全部交不出时为 null', () => {
  const registry = createSceneMeshRegistry()
  const broken = fakeSource('broken', () => {
    throw new Error('boom')
  })
  const empty = fakeSource('empty', () => null)
  const throwing = console.error
  const errors: unknown[] = []
  // 来源抛错要留诊断但**不中断**合并（与"一个插件坏不拖垮整条链路"同口径）。
  console.error = (...args: unknown[]) => {
    errors.push(args)
  }
  try {
    registry.register(broken)
    assert.equal(registry.snapshot(), null, '唯一来源抛错 = 交不出快照 = null')
    assert.equal(errors.length, 1)

    registry.register(empty)
    assert.equal(registry.snapshot(), null, '两个来源都交不出 = null')

    registry.register(fakeSource('ok', () => snapshotOf(5, ['ok-1'])))
    const merged = registry.snapshot()
    assert.ok(merged !== null)
    assert.deepEqual(merged.meshes.map((mesh) => mesh.bodyId), ['ok-1'])
    assert.equal(merged.revision, 5)
  } finally {
    console.error = throwing
  }
})

test('场景网格注册表：订阅转发来源变更，退订幂等且不再收到', () => {
  const registry = createSceneMeshRegistry()
  const source = fakeSource('cad3d-bodies', () => snapshotOf(1, ['body-1']))
  registry.register(source)
  const received: SceneMeshChange[] = []
  const off = registry.subscribe((change) => {
    received.push(change)
  })
  source.emit({ revision: 2, kinds: ['visibility'] })
  assert.deepEqual(received, [{ revision: 2, kinds: ['visibility'] }])
  off()
  off()
  source.emit({ revision: 3, kinds: ['geometry'] })
  assert.equal(received.length, 1, '退订后不再收到变更')
})

test('场景网格注册表：一个监听方抛错不影响其它监听方（不阻断生产方）', () => {
  const registry = createSceneMeshRegistry()
  const source = fakeSource('cad3d-bodies', () => snapshotOf(1, ['body-1']))
  registry.register(source)
  const seen: string[] = []
  const throwing = console.error
  console.error = () => {}
  try {
    registry.subscribe(() => {
      throw new Error('bad listener')
    })
    registry.subscribe(() => {
      seen.push('second')
    })
    assert.doesNotThrow(() => source.emit({ revision: 2, kinds: ['added'] }))
  } finally {
    console.error = throwing
  }
  assert.deepEqual(seen, ['second'])
})

test('场景网格变更种类：运行时镜像与契约取值一致（穷举，防漏 kind）', () => {
  assert.deepEqual(SCENE_MESH_CHANGE_KINDS, [
    'added',
    'removed',
    'geometry',
    'visibility',
    'units',
  ])
})
