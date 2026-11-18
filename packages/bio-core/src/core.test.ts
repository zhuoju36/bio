import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  decodeIfcGuid,
  encodeIfcGuid,
  isIfcGuid,
  newGuid,
} from './identity.ts'
import { SpatialIndexImpl } from './spatial.ts'
import type { SpatialNode } from './spatial.ts'
import { CoordinationServiceImpl, makeIssueId } from './coordination.ts'
import type { Checker, Contributor, Issue } from './coordination.ts'
import { IfcIfcProfileRegistryImpl } from './ifc-profile.ts'
import type { DisciplineModel, ElementQuery, ElementRecord } from './model.ts'

const GUID_A = encodeIfcGuid('00000000-0000-4000-8000-000000000001')
const GUID_B = encodeIfcGuid('00000000-0000-4000-8000-000000000002')
const GUID_C = encodeIfcGuid('00000000-0000-4000-8000-000000000003')
const GUID_STOREY = encodeIfcGuid('00000000-0000-4000-8000-0000000000a1')
const GUID_ROOM = encodeIfcGuid('00000000-0000-4000-8000-0000000000a2')

test('IFC GUID 与 UUID 双向无损转换', () => {
  const uuid = '3fa85f64-5717-4562-b3fc-2c963f66afa6'
  const guid = encodeIfcGuid(uuid)
  assert.equal(guid.length, 22)
  assert.equal(decodeIfcGuid(guid), uuid)
  // 编码结果首字符只可能落在 0-3
  assert.match(guid[0]!, /^[0-3]$/)
})

test('IFC GUID 编解码互为逆运算', () => {
  for (let i = 0; i < 64; i++) {
    const guid = newGuid()
    assert.equal(encodeIfcGuid(decodeIfcGuid(guid)), guid)
  }
})

test('isIfcGuid 拒绝非法输入', () => {
  assert.equal(isIfcGuid(GUID_A), true)
  assert.equal(isIfcGuid('too-short'), false)
  assert.equal(isIfcGuid(`${GUID_A.slice(0, 21)}!`), false)
  assert.equal(isIfcGuid(42), false)
})

test('空间索引支持路径定位与楼层查询', () => {
  const nodes: SpatialNode[] = [
    { guid: GUID_A, kind: 'project', name: '示例项目', children: [GUID_STOREY] },
    { guid: GUID_STOREY, kind: 'storey', name: 'S-3', parent: GUID_A, children: [GUID_ROOM] },
    { guid: GUID_ROOM, kind: 'space', name: 'ROOM-101', parent: GUID_STOREY, children: [] },
  ]
  const index = new SpatialIndexImpl(nodes)

  assert.equal(index.byPath('示例项目/S-3')?.guid, GUID_STOREY)
  assert.equal(index.byPath('示例项目/S-3/ROOM-101')?.guid, GUID_ROOM)
  assert.equal(index.byPath('示例项目/NOPE'), undefined)
  assert.equal(index.storeys().length, 1)
  assert.equal(index.spacesIn(GUID_STOREY)[0]?.guid, GUID_ROOM)
  assert.equal(index.ancestors(GUID_ROOM).map((n) => n.kind).join(','), 'storey,project')
  assert.equal(index.descendants(GUID_A).length, 2)
})

test('问题 id 对同一规则与对象集合是确定的', () => {
  const a = makeIssueId('mep.pipe.beam-clash', [
    { discipline: 'mep', guid: GUID_B },
    { discipline: 'struct', guid: GUID_C },
  ])
  const b = makeIssueId('mep.pipe.beam-clash', [
    { discipline: 'struct', guid: GUID_C },
    { discipline: 'mep', guid: GUID_B },
  ])
  assert.equal(a, b, '对象顺序不应影响问题 id')
})

/** 构造一个最小的专业模型实现，供协调测试使用。 */
function makeModel(discipline: string, elements: readonly ElementRecord[]): DisciplineModel {
  return {
    discipline,
    version: '0.1.0',
    elements: () => elements,
    get: (guid) => elements.find((e) => e.guid === guid),
    query: (q: ElementQuery) =>
      elements.filter(
        (e) =>
          (!q.kinds || q.kinds.includes(e.kind)) &&
          (!q.storeys || (e.storey !== undefined && q.storeys.includes(e.storey))) &&
          (!q.property ||
            Object.entries(q.property).every(([k, v]) => e.properties[k] === v)),
      ),
  }
}

function makeContributor(discipline: string, elements: readonly ElementRecord[]): Contributor {
  const model = makeModel(discipline, elements)
  return {
    discipline,
    model,
    candidates: (_rule, _scope) => elements,
    geometry: (guid) => elements.find((e) => e.guid === guid)?.geometry,
  }
}

test('协调服务：重复运行保持已确认状态，消失的问题标记为已解决', () => {
  const service = new CoordinationServiceImpl()
  service.registerContributor(
    makeContributor('mep', [{ guid: GUID_B, kind: 'mep.pipe', properties: {} }]),
  )
  service.registerContributor(
    makeContributor('struct', [{ guid: GUID_C, kind: 'struct.beam', properties: {} }]),
  )

  let detected = true
  const checker: Checker = {
    rule: 'mep.pipe.beam-clash',
    severity: 'major',
    description: '管道与梁碰撞',
    check: () =>
      detected
        ? [
            {
              id: makeIssueId('mep.pipe.beam-clash', [
                { discipline: 'mep', guid: GUID_B },
                { discipline: 'struct', guid: GUID_C },
              ]),
              rule: 'mep.pipe.beam-clash',
              severity: 'major',
              status: 'open',
              subjects: [
                { discipline: 'mep', guid: GUID_B },
                { discipline: 'struct', guid: GUID_C },
              ],
              detail: '碰撞于 S-3',
              detectedAt: '',
              detectedBy: 'test/1.0',
            } satisfies Issue
          ]
        : [],
  }
  service.registerChecker(checker)

  const first = service.run({})
  assert.equal(first.length, 1)
  const id = first[0]!.id

  service.setStatus(id, 'acknowledged')

  const second = service.run({})
  assert.equal(second.length, 1)
  assert.equal(service.list()[0]!.status, 'acknowledged', '重复运行不应重置人工处置状态')

  detected = false
  service.run({})
  assert.equal(service.list()[0]!.status, 'resolved', '不再检出的问题应标记为已解决')
})

test('profile 注册表：未注册校验器时给出明确失败原因', () => {
  const registry = new IfcIfcProfileRegistryImpl()
  const handle = registry.register({
    id: 'struct',
    discipline: 'struct',
    ids: 'schemas/ids/struct.ids',
    ifcSchema: 'IFC4',
    version: '1.0.0',
  })

  assert.equal(registry.find('struct')?.discipline, 'struct')
  assert.equal(registry.list().length, 1)

  const report = registry.validate(new Uint8Array([1, 2, 3]), 'struct')
  assert.equal(report.ok, false)
  assert.match(report.errors[0]!, /未注册校验器/)

  handle.dispose()
  assert.equal(registry.list().length, 0)
  assert.equal(registry.validate(new Uint8Array(), 'struct').errors[0], '未注册的 profile: struct')
})

test('空间索引支持轴网（跨专业共享的定位轴）', () => {
  const nodes: SpatialNode[] = [
    { guid: GUID_A, kind: 'building', name: '1#楼', children: [GUID_STOREY, GUID_ROOM] },
    { guid: GUID_STOREY, kind: 'storey', name: 'S-3', parent: GUID_A, children: [] },
    { guid: GUID_ROOM, kind: 'space', name: 'ROOM-101', parent: GUID_A, children: [] },
    { guid: GUID_C, kind: 'grid', name: '①', parent: GUID_A, children: [] },
  ]
  const index = new SpatialIndexImpl(nodes)

  const axis = index.byPath('1#楼/①')
  assert.equal(axis?.guid, GUID_C)
  assert.equal(axis?.kind, 'grid')
  // 轴网是建筑的孩子，因此建筑的后代里应包含它
  assert.ok(index.descendants(GUID_A).some((n) => n.kind === 'grid'))
})
