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

test('只读：文档层的纯读工具直接执行（不修改文档）', () => {
  assert.deepEqual(classifyToolAccess('cad.get_state', 'read'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('struct.query_result', 'read'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('cad.list_layers', 'read'), { access: 'read' })
})

test('只读不是绕过闸门：声明 read 的导出 / 导入 / 会话态工具仍必须拒绝', () => {
  for (const name of [
    // 导出：P273 之后最容易漏的一类——它们声明 read，但会把整份文档带走。
    'cad.export_dxf',
    'cad.export_3dm',
    'cad.mesh_export',
    'struct.export_s2k',
    // 导入 / 存盘 / 脚本名字黑名单。
    'cad.import_dxf',
    'cad.save_dxf',
    'files.read',
    'cad.run_script',
    // 会话态工具：没有 undo。
    'cad.mesh_measure',
    'cad.list_bodies',
    'cad.sdf_select',
  ]) {
    const decision = classifyToolAccess(name, 'read')
    assert.equal(decision.access, 'reject', `${name}/read 必须被拒绝`)
    assert.ok(decision.reason.length > 0)
  }
})

test('选择集写入：显式选择工具按 read 放行，但必须声明 reversible', () => {
  assert.deepEqual(classifyToolAccess('struct.select_objects', 'reversible'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('cad.select_objects', 'reversible'), { access: 'read' })
  // 选择不是文档写，不能靠声明 read 混成只读查询，也不能伪装成不可恢复写。
  for (const impact of ['read', 'irreversible']) {
    assert.equal(
      classifyToolAccess('struct.select_objects', impact).access,
      'reject',
      `struct.select_objects/${impact}`,
    )
  }
})

test('影响面缺失 / 未知：fail-closed，不按可写放行', () => {
  for (const impact of [undefined, null, '', 'unknown', 'READ', 'write', 0]) {
    for (const name of ['cad.create_line', 'struct.update_member', 'cad.delete_objects']) {
      const decision = classifyToolAccess(name, impact)
      assert.equal(decision.access, 'reject', `${name}/${String(impact)} 必须被拒绝`)
      assert.match(decision.reason, /影响面/)
    }
  }
})

test('会话态：SDF 编辑与块编辑模式不写文档 store → 拒绝', () => {
  for (const name of [
    'cad.sdf_create_primitive',
    'cad.sdf_combine',
    'cad.sdf_transform',
    'cad.sdf_set_resolution',
    'cad.sdf_set_bounds',
    'cad.sdf_select',
    'cad.sdf_delete',
    'cad.open_block_definition',
    'cad.cancel_block_edit',
  ]) {
    assert.equal(classifyToolAccess(name, 'reversible').access, 'reject', name)
  }
  // sdf_to_mesh 真正写文档（一条 undo），仍按文档写放行。
  assert.deepEqual(classifyToolAccess('cad.sdf_to_mesh', 'reversible'), { access: 'write' })
})

test('块就地编辑（二维）：enter/cancel 按 read 放行、save 按一条 undo 的文档写放行', () => {
  // 进入/取消只切换会话编辑态：不写文档，取消后图元与进入前逐位相同。
  assert.deepEqual(classifyToolAccess('cad.enter_block_edit', 'read'), { access: 'read' })
  assert.deepEqual(classifyToolAccess('cad.cancel_block_edit', 'read'), { access: 'read' })
  // 保存是写回块定义的一条 undo。
  assert.deepEqual(classifyToolAccess('cad.save_block_edit', 'reversible'), { access: 'write' })
  // impact 声明错仍然拒绝：enter/cancel 不能声明可写（没有 undo 可对账），
  // save 不能声明只读或不可恢复（文件存盘闸门不受影响）。
  assert.equal(classifyToolAccess('cad.enter_block_edit', 'reversible').access, 'reject')
  assert.equal(classifyToolAccess('cad.cancel_block_edit', 'reversible').access, 'reject')
  assert.equal(classifyToolAccess('cad.save_block_edit', 'read').access, 'reject')
  assert.equal(classifyToolAccess('cad.save_block_edit', 'irreversible').access, 'reject')
  // 例外只限这三个名字：同前缀的文件存盘/导出仍被名字黑名单拦住。
  assert.equal(classifyToolAccess('cad.save_dxf', 'irreversible').access, 'reject')
  assert.equal(classifyToolAccess('cad.export_dxf', 'read').access, 'reject')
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
    ['cad.sew_surfaces', 'reversible'],
    ['cad.mesh_measure', 'read'],
    ['cad.export_dxf', 'read'],
    ['file.write', 'reversible'],
    ['workspace.save', 'reversible'],
    ['settings.update', 'reversible'],
    ['cad.undo', 'reversible'],
    ['cad.redo', 'reversible'],
  ]
  for (const [name, impact] of rejected) {
    const decision = classifyToolAccess(name, impact)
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

test('M3 Python 沙箱策略：仅放行 reversible 的 python.run_batch_ops 与 read 的 python.run_analysis', () => {
  assert.deepEqual(classifyToolAccess('python.run_batch_ops', 'reversible'), { access: 'write' })
  assert.equal(classifyToolAccess('python.run_batch_ops', 'read').access, 'reject')
  assert.equal(classifyToolAccess('python.run_batch_ops', 'irreversible').access, 'reject')
  assert.equal(classifyToolAccess('python.run_batch_ops', undefined).access, 'reject')
  assert.equal(classifyToolAccess('python.arbitrary_write', 'reversible').access, 'reject')
  assert.equal(classifyToolAccess('python.mutate_model', 'reversible').access, 'reject')
  assert.deepEqual(classifyToolAccess('python.run_analysis', 'read'), { access: 'read' })
})
