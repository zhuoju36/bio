import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructSpecializationRegistry } from './specialization.ts'
import type { GroupKindSpec, StructSpecialization } from './specialization.ts'

function kind(name: string): GroupKindSpec {
  return {
    kind: name,
    label: name,
    attributes: {},
    resolve: () => [],
  }
}

function specialization(id: string, kinds: readonly string[]): StructSpecialization {
  return { id, label: id, groupKinds: kinds.map(kind) }
}

test('登记后可按 id 查到，并出现在 list 中', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', ['storey']))

  assert.equal(registry.has('multistory'), true)
  assert.equal(registry.get('multistory')?.label, 'multistory')
  assert.equal(registry.list().length, 1)
})

test('重复 id 登记失败（两个定义共用一个 id 会互相静默接管）', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', []))

  assert.throws(() => registry.register(specialization('multistory', [])), /特化已登记/)
  assert.equal(registry.list().length, 1)
})

test('同一特化内重复声明分组种类失败，且失败不留下半登记状态', () => {
  const registry = new StructSpecializationRegistry()

  assert.throws(
    () => registry.register(specialization('multistory', ['storey', 'storey'])),
    /重复声明分组种类/,
  )
  assert.equal(registry.has('multistory'), false)
  assert.equal(registry.findGroupKind('storey'), undefined)
})

test('两个特化声明同一种分组种类失败（解释权不能取决于加载顺序）', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', ['storey']))

  assert.throws(
    () => registry.register(specialization('bridge', ['storey'])),
    /分组种类已登记/,
  )
  assert.equal(registry.has('bridge'), false)
  assert.equal(registry.list().length, 1)
  assert.equal(registry.findGroupKind('storey')?.label, 'storey')
})

test('部分种类冲突时不写入任何种类（先查完再写，不留半登记）', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', ['storey']))

  // span 可登记，storey 冲突：整次登记必须原子失败，span 也不能留下。
  assert.throws(
    () => registry.register(specialization('bridge', ['span', 'storey'])),
    /分组种类已登记/,
  )
  assert.equal(registry.has('bridge'), false)
  assert.equal(registry.findGroupKind('span'), undefined)
})

test('查询未注册的分组种类返回 undefined，不抛错', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', ['storey']))

  assert.equal(registry.findGroupKind('span'), undefined)
})

test('分组种类可跨特化查找，并带出 attributes 定义', () => {
  const registry = new StructSpecializationRegistry()
  registry.register({
    id: 'multistory',
    label: '多高层',
    groupKinds: [
      {
        kind: 'storey',
        label: '楼层',
        attributes: {
          elevation: { type: 'number', description: '层标高（米）' },
        },
        resolve: () => [],
      },
    ],
  })

  const spec = registry.findGroupKind('storey')
  assert.equal(spec?.label, '楼层')
  assert.deepEqual(spec?.attributes.elevation, { type: 'number', description: '层标高（米）' })
})

test('groupKinds 汇总所有特化的分组种类', () => {
  const registry = new StructSpecializationRegistry()
  registry.register(specialization('multistory', ['storey']))
  registry.register(specialization('bridge', ['span', 'pier']))

  assert.deepEqual(
    registry.groupKinds().map((spec) => spec.kind),
    ['storey', 'span', 'pier'],
  )
})

test('注销后特化与分组种类都消失，可重新登记同一 id', () => {
  const registry = new StructSpecializationRegistry()
  const handle = registry.register(specialization('multistory', ['storey']))

  handle.dispose()
  assert.equal(registry.has('multistory'), false)
  assert.equal(registry.findGroupKind('storey'), undefined)

  registry.register(specialization('multistory', ['storey']))
  assert.equal(registry.findGroupKind('storey')?.kind, 'storey')
})
