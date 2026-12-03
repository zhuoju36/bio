/**
 * 刚性连接对话框的**请求体契约**（v7）。
 *
 * 对话框本体依赖 DOM；这里钉住纯函数决策点：两端按 **joint id** 提交
 * （`masterJoint` / `slaveJoint`），不再把坐标写进 `positions`；编辑时空名称 /
 * 自动掩码要显式发 `null`（`undefined` 会被 JSON 丢掉，等于"不修改"）。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buildRigidLinkSaveBody, rigidLinkAnchors } from '../rigid-link-dialog.js'
import { sampleDocument } from './fixtures.js'

test('rigidLinkAnchors：锚点值就是 joint id，显示坐标来自 document.joints', () => {
  const document = sampleDocument()
  const anchors = rigidLinkAnchors(document)
  assert.ok(anchors.length >= 3)
  for (const anchor of anchors) {
    assert.equal(anchor.key, String(anchor.id))
    assert.equal(anchor.label, `节点 #${String(anchor.id)}`)
    assert.ok(Array.isArray(anchor.point) && anchor.point.length === 3)
  }
  // 同一坐标只对应一个 joint（v7 身份），不会出现两个不同 key 的同坐标锚点。
  const keys = new Set(anchors.map((anchor) => anchor.key))
  assert.equal(keys.size, anchors.length)
})

test('buildRigidLinkSaveBody：新建只发 {masterJoint,slaveJoint}，不发 positions', () => {
  const body = buildRigidLinkSaveBody({
    editing: false,
    master: 1,
    slave: 3,
    name: '刚接',
    dofs: 63,
  })
  assert.deepEqual(body, {
    action: 'create',
    rigidLink: { masterJoint: 1, slaveJoint: 3, name: '刚接', dofs: 63 },
  })
  assert.equal('positions' in body.rigidLink, false)
})

test('buildRigidLinkSaveBody：编辑时空名称 / 自动掩码显式发 null', () => {
  const body = buildRigidLinkSaveBody({
    editing: true,
    id: 9,
    master: 2,
    slave: 4,
    name: '',
  })
  assert.deepEqual(body, {
    action: 'update',
    id: 9,
    patch: { name: null, masterJoint: 2, slaveJoint: 4, dofs: null },
  })
})
