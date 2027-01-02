/**
 * Link 属性库（v10 / ADR-0100）端点契约测试。
 *
 * 锁住：create 自动分配唯一 `linkprop-N`、name/id 唯一、update 保持 id 且整体
 * 替换、delete 被 Link 引用时拒绝并点名引用构件、失败不写文档不占撤销步、
 * 未打开文档 / 畸形请求给可操作错误而不是 TypeError。
 *
 * 服务面替身用真 `StructModelStore`（撤销就是生产那份）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { StructModelStore } from '@building-in-one/bio-struct-model'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'

import { definitionsSnapshot } from './definitions.ts'
import type { DefinitionService } from './definitions.ts'
import { linkPropertiesSnapshot, linkPropertyRequest } from './link-properties.ts'
import type { LinkPropertyService } from './link-properties.ts'
import { buildWorkspace } from './model.ts'
import { addJointsFromCoords } from './test-support.ts'

const LINEAR_PROPERTY = {
  name: '隔震垫',
  type: 'linear',
  directions: {
    U1: { effectiveStiffness: 1e6 },
    U2: { effectiveStiffness: 1e6 },
  },
}

interface Harness {
  readonly service: LinkPropertyService
  readonly store: StructModelStore
}

function createHarness(document: ProjectDocumentV8 = buildWorkspace('portal-frame').document): Harness {
  const store = StructModelStore.from(document)
  const service: LinkPropertyService = {
    document: () => store.documentV8(),
    edit: (mutate) => {
      mutate(store)
    },
  }
  return { service, store }
}

function okResult(result: ReturnType<typeof linkPropertyRequest>) {
  assert.equal(result.ok, true, result.ok ? '' : JSON.stringify(result.error))
  if (!result.ok) throw new Error('unreachable')
  return result
}

function errorOf(result: ReturnType<typeof linkPropertyRequest>) {
  assert.equal(result.ok, false, '应当被拒绝，实际成功')
  if (result.ok) throw new Error('unreachable')
  return result.error
}

test('Link 属性 create：自动分配 linkprop-N、写进文档、快照可见、一次 undo 消失', () => {
  const { service, store } = createHarness()
  const created = okResult(
    linkPropertyRequest(service, { action: 'create', linkProperty: LINEAR_PROPERTY }),
  )
  assert.equal(created.action, 'create')
  assert.equal(created.id, 'linkprop-1')
  assert.equal(created.linkProperty.name, '隔震垫')
  assert.equal(created.linkProperty.type, 'linear')
  assert.deepEqual(created.linkProperty.directions, LINEAR_PROPERTY.directions)
  assert.ok(Array.isArray(created.issues), '成功响应必须带 issues')

  assert.equal(linkPropertiesSnapshot(service).length, 1)
  assert.equal(definitionsSnapshot(service as unknown as DefinitionService).linkProperties.length, 1)
  assert.equal(store.getLinkProperty('linkprop-1')?.name, '隔震垫')

  store.undo()
  assert.equal(linkPropertiesSnapshot(service).length, 0)
  assert.equal(store.getLinkProperty('linkprop-1'), undefined)

  // 已占用 linkprop-2 时新 id 要避开它（不按数组长度猜）。
  store.redo()
  const second = okResult(
    linkPropertyRequest(service, {
      action: 'create',
      property: { ...LINEAR_PROPERTY, name: '第二个属性' },
    }),
  )
  assert.equal(second.id, 'linkprop-2')
})

test('Link 属性 create：name 重名 / 非法类型 / 畸形 payload 都拒绝且文档不变', () => {
  const { service, store } = createHarness()
  okResult(linkPropertyRequest(service, { action: 'create', linkProperty: LINEAR_PROPERTY }))
  const before = JSON.stringify(store.documentV8())

  const duplicate = errorOf(
    linkPropertyRequest(service, {
      action: 'create',
      linkProperty: { ...LINEAR_PROPERTY, directions: { U1: { effectiveStiffness: 2e6 } } },
    }),
  )
  assert.equal(duplicate.code, 'link-property-name-duplicate')
  assert.equal(duplicate.field, 'linkProperty.name')

  const badType = errorOf(
    linkPropertyRequest(service, {
      action: 'create',
      linkProperty: { ...LINEAR_PROPERTY, name: '坏类型', type: 'not-a-type' },
    }),
  )
  assert.equal(badType.code, 'link-property-type-invalid')
  assert.equal(badType.field, 'linkProperty.type')

  // 方向属性规则由 v10 校验器兜底，字段路径迁到 linkProperty.*。
  const invalidDirection = errorOf(
    linkPropertyRequest(service, {
      action: 'create',
      linkProperty: { name: '缺刚度', type: 'linear', directions: { U1: {} } },
    }),
  )
  assert.match(invalidDirection.code, /link-property/)
  assert.match(invalidDirection.field, /^linkProperty\.directions\.U1/)

  for (const payload of [null, [], 'x', { action: 'create' }, { action: 'create', linkProperty: [] }]) {
    const result = linkPropertyRequest(service, payload)
    assert.equal(result.ok, false, `payload ${JSON.stringify(payload)} 应当被拒绝`)
  }
  const notObject = errorOf(linkPropertyRequest(service, { action: 'create', linkProperty: [] }))
  assert.equal(notObject.code, 'link-property-invalid')
  assert.equal(notObject.field, 'linkProperty')

  const withId = errorOf(
    linkPropertyRequest(service, {
      action: 'create',
      linkProperty: { ...LINEAR_PROPERTY, name: '带 id', id: 'linkprop-9' },
    }),
  )
  assert.equal(withId.code, 'link-property-id-not-allowed')
  assert.equal(JSON.stringify(store.documentV8()), before, '失败请求不得改文档')
})

test('Link 属性 update：按 id / name 定位、保持 id、可撤销；重名与改 id 被拒绝', () => {
  const { service, store } = createHarness()
  const created = okResult(
    linkPropertyRequest(service, { action: 'create', linkProperty: LINEAR_PROPERTY }),
  )
  const updated = okResult(
    linkPropertyRequest(service, {
      action: 'update',
      id: created.id,
      linkProperty: {
        name: '改名的垫',
        type: 'linear',
        directions: { U3: { effectiveStiffness: 5e6 } },
      },
    }),
  )
  assert.equal(updated.action, 'update')
  assert.equal(updated.id, created.id)
  assert.equal(updated.linkProperty.name, '改名的垫')
  assert.deepEqual(updated.linkProperty.directions, { U3: { effectiveStiffness: 5e6 } })
  assert.equal(store.getLinkProperty(created.id)?.name, '改名的垫')

  // 按 name 定位（name 是别名，主键仍写回 id）。
  const byName = okResult(
    linkPropertyRequest(service, {
      action: 'update',
      name: '改名的垫',
      linkProperty: { ...LINEAR_PROPERTY, name: '再改名' },
    }),
  )
  assert.equal(byName.id, created.id)
  assert.equal(store.getLinkProperty(created.id)?.name, '再改名')

  store.undo()
  assert.equal(store.getLinkProperty(created.id)?.name, '改名的垫')

  const changedId = errorOf(
    linkPropertyRequest(service, {
      action: 'update',
      id: created.id,
      linkProperty: { ...LINEAR_PROPERTY, name: '改名的垫', id: 'linkprop-99' },
    }),
  )
  assert.equal(changedId.code, 'link-property-id-immutable')

  okResult(
    linkPropertyRequest(service, {
      action: 'create',
      linkProperty: { ...LINEAR_PROPERTY, name: '另一条' },
    }),
  )
  const duplicate = errorOf(
    linkPropertyRequest(service, {
      action: 'update',
      id: created.id,
      linkProperty: { ...LINEAR_PROPERTY, name: '另一条' },
    }),
  )
  assert.equal(duplicate.code, 'link-property-name-duplicate')
  assert.equal(duplicate.field, 'linkProperty.name')

  const missing = errorOf(
    linkPropertyRequest(service, {
      action: 'update',
      id: 'linkprop-999',
      linkProperty: LINEAR_PROPERTY,
    }),
  )
  assert.equal(missing.code, 'link-property-not-found')
  assert.equal(missing.field, 'id')
})

test('Link 属性 delete：被 Link 引用时拒绝并点名构件；解除后可删且可撤销', () => {
  const { service, store } = createHarness()
  const created = okResult(
    linkPropertyRequest(service, { action: 'create', linkProperty: LINEAR_PROPERTY }),
  )
  const joints = addJointsFromCoords(store, [
    [20, 0, 0],
    [21, 0, 0],
  ])
  const memberId = store.addMemberV8({
    kind: 'link',
    joints,
    linkPropertyId: created.id,
  } as never)

  const inUse = errorOf(linkPropertyRequest(service, { action: 'delete', id: created.id }))
  assert.equal(inUse.code, 'link-property-in-use')
  assert.equal(inUse.field, 'id')
  assert.match(inUse.message, new RegExp(`#${String(memberId)}`))
  assert.equal(store.getLinkProperty(created.id)?.name, '隔震垫', '被拒绝时属性仍在')

  // 先把 Link 改引用到另一条属性，再删原属性（v10 Link 不能清掉 linkPropertyId）。
  const replacement = store.addLinkProperty({
    id: '',
    name: '备用弹簧',
    type: 'linear',
    directions: { U2: { effectiveStiffness: 2e6 } },
  })
  store.updateMemberV8(memberId, {
    linkPropertyId: replacement,
  })
  const removed = okResult(linkPropertyRequest(service, { action: 'remove', name: '隔震垫' }))
  assert.equal(removed.action, 'delete')
  assert.equal(removed.id, created.id)
  assert.equal(store.getLinkProperty(created.id), undefined)

  store.undo()
  assert.equal(store.getLinkProperty(created.id)?.name, '隔震垫', '撤销删除必须恢复属性')

  const missing = errorOf(linkPropertyRequest(service, { action: 'delete', name: '不存在' }))
  assert.equal(missing.code, 'link-property-not-found')
  assert.equal(missing.field, 'name')
})

test('Link 属性：未打开文档 / 非对象 / 非法 action —— 可操作错误而非 TypeError', () => {
  const closed: LinkPropertyService = {
    document: () => {
      throw new Error('没有打开文档')
    },
    edit: () => {
      throw new Error('不应调用')
    },
  }
  const missing = errorOf(
    linkPropertyRequest(closed, { action: 'create', linkProperty: LINEAR_PROPERTY }),
  )
  assert.equal(missing.code, 'document-missing')
  assert.equal(missing.field, 'document')
  assert.match(missing.message, /没有打开文档/)

  const { service } = createHarness()
  const notObject = errorOf(linkPropertyRequest(service, []))
  assert.equal(notObject.code, 'invalid-request')
  assert.equal(notObject.field, 'body')
  const badAction = errorOf(linkPropertyRequest(service, { action: 'upsert' }))
  assert.equal(badAction.code, 'action-invalid')
  assert.equal(badAction.field, 'action')
  const missingTarget = errorOf(linkPropertyRequest(service, { action: 'update' }))
  assert.equal(missingTarget.code, 'id-invalid')
  assert.equal(missingTarget.field, 'id')
})
