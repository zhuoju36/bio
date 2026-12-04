/**
 * bio-ifc 契约包的冒烟测试。
 *
 * 这是纯类型/错误类型包，没有算法可测；但 `node --test packages/bio-ifc/src/*.test.ts`
 * 是 M0 的验收命令之一，而且下面两点值得被锁住：
 *  - `IfcParseError` 是可 `instanceof` 的真实类（不是被擦除的 interface），
 *    适配器和调用方都靠它区分"文件坏了"与"代码坏了"；
 *  - 契约的数据形状能在 strict + exactOptionalPropertyTypes 下被正常构造，
 *    避免以后有人把可选字段改成必填却只测适配器。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { IfcParseError, type IfcMeshChunk, type IfcSummary } from './index.ts'

test('IfcParseError 带稳定 code，可被 instanceof 识别', () => {
  const error = new IfcParseError('IFC 文件头不是 STEP', 'not-step-ifc')
  assert.ok(error instanceof Error)
  assert.ok(error instanceof IfcParseError)
  assert.equal(error.name, 'IfcParseError')
  assert.equal(error.code, 'not-step-ifc')
  assert.equal(error.message, 'IFC 文件头不是 STEP')
})

test('契约形状允许构造：摘要、几何 chunk（可选字段省略而不是 undefined）', () => {
  const summary: IfcSummary = {
    schema: 'IFC4',
    units: { length: 'm' },
    storeys: [{ id: '22', name: 'Level 1' }],
    elementCount: 1,
  }
  const chunk: IfcMeshChunk = {
    elementId: '40',
    positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
    indices: new Uint32Array([0, 1, 2]),
  }
  assert.equal(summary.units.length, 'm')
  assert.equal(chunk.positions.length % 3, 0)
  assert.equal(chunk.indices.length % 3, 0)
})
