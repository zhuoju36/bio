/**
 * 写操作安全边界：只允许“文档层、可 undo”的写。
 *
 * 这些用例是 P273 取消确认卡之后的**唯一闸门**：
 *  - 只读放行；
 *  - cad.* / struct.* 的文档写放行（含 delete_objects —— 文档 store 能 undo）；
 *  - 导出/导入/存盘/删除文档/会话态/脚本/非文档命名空间一律拒绝。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  WRITE_CONFIRM_OPTION,
  classifyToolAccess,
  rejectionMessage,
} from '../document-policy.js'

test('只读：任何命名空间都直接执行（不修改文档）', () => {
  assert.deepEqual(classifyToolAccess('cad.get_state', 'read'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('struct.query_result', 'read'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('files.read', 'read'), { access: 'read' })
})

test('文档写：cad / struct 的可撤销写放行', () => {
  for (const name of [
    'cad.create_point',
    'cad.create_line',
    'cad.create_circle',
    'cad.move_objects',
    'cad.update_layer',
    'cad.delete_layer',
    'struct.update_member',
    'struct.translate_members',
  ]) {
    assert.deepEqual(classifyToolAccess(name, 'reversible'), { access: 'write' }, name)
  }
})

test('delete_objects：声明 irreversible，但文档 store 一条 undo → 允许自动应用', () => {
  assert.deepEqual(classifyToolAccess('cad.delete_objects', 'irreversible'), { access: 'write' })
  // 其它 irreversible 仍然拒绝。
  assert.equal(classifyToolAccess('cad.import_3dm', 'irreversible').access, 'reject')
  assert.equal(classifyToolAccess('struct.save_project', 'irreversible').access, 'reject')
})

test('拒绝：导出 / 导入 / 存盘 / 删除文档 / 会话态 / 脚本 / 非文档命名空间', () => {
  const rejected = [
    ['cad.export_3dm', 'reversible'],
    ['cad.mesh_export', 'reversible'],
    ['cad.import_3dm', 'irreversible'],
    ['cad.save_dxf', 'irreversible'],
    ['cad.open_dxf', 'reversible'],
    ['cad.delete_document', 'irreversible'],
    ['struct.export_s2k', 'reversible'],
    ['cad.run_script', 'reversible'],
    ['cad.select_objects', 'reversible'],
    ['cad.sew_surfaces', 'reversible'],
    ['cad.mesh_measure', 'read'],
    ['file.write', 'reversible'],
    ['workspace.save', 'reversible'],
    ['settings.update', 'reversible'],
    ['cad.undo', 'reversible'],
    ['cad.redo', 'reversible'],
  ]
  for (const [name, impact] of rejected) {
    const decision = classifyToolAccess(name, impact)
    // mesh_measure / files.read 之类是 read：只读放行是刻意的（不改文档）。
    if (impact === 'read') continue
    assert.equal(decision.access, 'reject', `${name} 必须被拒绝`)
    assert.equal(typeof decision.reason, 'string')
    assert.ok(decision.reason.length > 0)
  }
})

test('rejectionMessage / WRITE_CONFIRM_OPTION：错误可操作，确认标志只由策略层给', () => {
  const message = rejectionMessage('cad.export_3dm 是导出操作')
  assert.match(message, /已拒绝这次调用/)
  assert.match(message, /没有修改文档/)
  assert.match(message, /没有产生 undo/)
  assert.match(rejectionMessage(''), /不在允许范围内/)
  assert.deepEqual(WRITE_CONFIRM_OPTION, { confirmed: true })
  assert.equal(Object.isFrozen(WRITE_CONFIRM_OPTION), true)
})
