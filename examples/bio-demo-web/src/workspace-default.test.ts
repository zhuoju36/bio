/**
 * 默认工作区回退（B-12④）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  activeDiskWorkspaceOf,
  defaultStateWorkspace,
  prioritizeActiveWorkspace,
} from './workspace-default.ts'

test('默认工作区：无 ?workspace= 时优先当前打开的磁盘工作区，否则 portal-frame', () => {
  assert.equal(activeDiskWorkspaceOf({ workspaceId: 'default:项目', origin: 'workspace' }), 'default:项目')
  assert.equal(activeDiskWorkspaceOf({ workspaceId: 'portal-frame', origin: 'fixture' }), undefined)
  assert.equal(activeDiskWorkspaceOf(undefined), undefined)

  assert.equal(defaultStateWorkspace(null, { workspaceId: 'default:项目', origin: 'workspace' }), 'default:项目')
  assert.equal(defaultStateWorkspace(null, { workspaceId: 'portal-frame', origin: 'fixture' }), 'portal-frame')
  assert.equal(defaultStateWorkspace(null, undefined), 'portal-frame')
  // 显式请求永远优先（即使与服务端当前打开的不同）。
  assert.equal(defaultStateWorkspace('plate', { workspaceId: 'default:项目', origin: 'workspace' }), 'plate')
})

test('列表排序：当前磁盘工作区排最前，其它顺序不变；找不到时原样返回', () => {
  const items = [{ id: 'portal-frame' }, { id: 'plate' }, { id: 'default:项目' }, { id: 'default:另一个' }]
  assert.deepEqual(
    prioritizeActiveWorkspace(items, (item) => item.id, 'default:项目').map((item) => item.id),
    ['default:项目', 'portal-frame', 'plate', 'default:另一个'],
  )
  assert.deepEqual(
    prioritizeActiveWorkspace(items, (item) => item.id, undefined).map((item) => item.id),
    ['portal-frame', 'plate', 'default:项目', 'default:另一个'],
  )
  assert.deepEqual(
    prioritizeActiveWorkspace(items, (item) => item.id, '不存在').map((item) => item.id),
    ['portal-frame', 'plate', 'default:项目', 'default:另一个'],
  )
  // 已经是第一项时不重复插入。
  assert.deepEqual(
    prioritizeActiveWorkspace(items, (item) => item.id, 'portal-frame').map((item) => item.id),
    ['portal-frame', 'plate', 'default:项目', 'default:另一个'],
  )
})
