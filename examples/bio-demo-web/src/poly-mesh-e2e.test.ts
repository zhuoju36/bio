/**
 * ADR-0069 M4 脚本化端到端真机验收：
 *
 * 导入（OBJ / .3dm） → 文档 schema v2 `poly` 面表 → 多边形线框/子对象拾取 →
 * 面挤出（Extrude）→ 环切边（LoopCut）→ 按角拆痕（Unweld，保留拓扑连通）→
 * AI 可读摘要（cad.mesh_poly_info）→ 导出（OBJ / .3dm）往返数值零偏差验证
 * + Rust `geom-sidecar` 二进制真实 RPC 往返（本地已编译产物存在时执行）。
 */

import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { describe, test } from 'node:test'

import { export3dm, import3dm } from '@building-in-one/bio-3dm'
import {
  buildMeshData,
  computeArea,
  computeVolume,
  parseObj,
  writeObj,
} from '@building-in-one/bio-mesh'
import { polyMeshUnweldPatch } from '../../../packages/bio-plugin-cad3d/client/geo-mesh-poly-edit.js'
import {
  buildPolyMeshData as buildPolyEdgesData,
  decodeMeshPolyTopology,
} from '../../../packages/bio-plugin-cad3d/client/geo-mesh-poly.js'
import {
  decodeMeshGeometry,
  describeObject,
  encodeMeshGeometry,
  encodeMeshPolyGeometry,
  meshStatsOf,
} from '../../../packages/bio-plugin-cad3d/client/geo-model.js'
import { createCadClientTools } from '../../../packages/bio-plugin-cad3d/client/geo-ai-client-tools.js'

const QUAD_UNIT_CUBE_OBJ = [
  'v 0 0 0',
  'v 1 0 0',
  'v 1 1 0',
  'v 0 1 0',
  'v 0 0 1',
  'v 1 0 1',
  'v 1 1 1',
  'v 0 1 1',
  'f 1 4 3 2',
  'f 5 6 7 8',
  'f 1 2 6 5',
  'f 2 3 7 6',
  'f 3 4 8 7',
  'f 4 1 5 8',
].join('\n')

function docFromMesh(meshObject) {
  return {
    format: 'bio-arch',
    version: 6,
    units: 'm',
    tolerance: 1e-6,
    layers: [{ id: 'ly-1', name: '默认图层', visible: true, locked: false, order: 0 }],
    currentLayerId: 'ly-1',
    counters: { point: 0, curve: 0, surface: 0, mesh: 1, annotation: 0, block: 0, layer: 1 },
    objects: [meshObject],
  }
}

function makeInMemorySession(initialDoc) {
  let document = structuredClone(initialDoc)
  const history = []
  return {
    getState: () => ({ document, loaded: true, selectedIds: ['ms-1'], selectedId: 'ms-1', history: { canUndo: history.length > 0, canRedo: false, depth: history.length } }),
    async updateBatch(patches) {
      history.push(structuredClone(document))
      document = {
        ...document,
        objects: document.objects.map((obj) => {
          const hit = patches.find((entry) => entry.id === obj.id)
          return hit ? { ...obj, ...hit.patch } : obj
        }),
      }
      return { ok: true, ids: patches.map((p) => p.id), document, history: { canUndo: true, depth: history.length } }
    },
    undoDepth: () => history.length,
    getObject: (id) => document.objects.find((obj) => obj.id === id),
    getDocument: () => document,
  }
}

describe('ADR-0069 M4 多边形网格端到端往返验收', () => {
  test('OBJ 导入 → 选面挤出/环切/拆痕 → 面板/AI 面表摘要 → OBJ 导出往返不丢面', async () => {
    // 1. OBJ 导入（真实 bio-mesh parseObj）→ 构建 schema v2 文档对象
    const imported = parseObj(QUAD_UNIT_CUBE_OBJ)
    assert.ok(imported.poly !== undefined)
    assert.equal(imported.poly.faceOffsets.length - 1, 6)

    const docMesh = {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      name: '立方体四边网',
      vertexCount: imported.positions.length / 3,
      triangleCount: imported.indices.length / 3,
      ...encodeMeshGeometry(imported.positions, imported.indices),
      poly: encodeMeshPolyGeometry(
        imported.poly.faceOffsets,
        imported.poly.faceVertices,
        imported.indices,
      ),
    }

    const statsBefore = meshStatsOf(docMesh)
    assert.equal(statsBefore.poly.faceCount, 6)
    assert.equal(statsBefore.poly.quadCount, 6)
    assert.equal(statsBefore.poly.polyEdgeCount, 12)
    assert.ok(Math.abs(statsBefore.volume - 1) < 1e-6)
    assert.ok(Math.abs(statsBefore.area - 6) < 1e-6)

    // 2. 通过多边形拓扑（faceOfTriangle）选中顶面 [4,5,6,7]（面序号 1）
    const decodedPoly = decodeMeshPolyTopology(docMesh)
    const polyData = buildPolyEdgesData(imported.positions, imported.indices, decodedPoly)
    assert.equal(polyData.polyEdges.length, 12, '真四边网不含三角对角线（应为 12 条边而非 18 条）')

    const session = makeInMemorySession(docFromMesh(docMesh))
    const aiTools = new Map(createCadClientTools({ session }).map((t) => [t.name, t]))

    // AI 可读摘要：能读出面表结构与能力摘要
    const info1 = await aiTools.get('cad.mesh_poly_info').handler({
      objectId: 'ms-1',
      includeFaces: true,
    })
    assert.equal(info1.ok, true)
    assert.equal(info1.value.hasPoly, true)
    assert.equal(info1.value.poly.quadCount, 6)
    assert.equal(info1.value.faces.length, 6)
    assert.match(info1.value.capabilitySummary, /3\.\.=N/)

    // 3. AI 工具执行选面挤出（顶面 face=1 沿法向 +Z 挤出 1m → 总高 2m，总四边面 10，体积 2，表面积 10）
    const extrudeRes = await aiTools.get('cad.mesh_extrude_face').handler({
      objectId: 'ms-1',
      faceIndices: [1],
      distance: 1,
    })
    assert.equal(extrudeRes.ok, true, JSON.stringify(extrudeRes))
    assert.equal(extrudeRes.value.quadCount, 10)
    assert.equal(session.undoDepth(), 1, '整次挤出只记 1 条 undo')

    // 4. 在侧面执行环切（edge [0,1]），6 个前后环带四边面各一分为二（10 + 6 = 16 个四边面），体积/表面积仍恒定 2 / 10
    const loopRes = await aiTools.get('cad.mesh_loop_cut').handler({
      objectId: 'ms-1',
      edge: [0, 1],
      factor: 0.5,
    })
    assert.equal(loopRes.ok, true, JSON.stringify(loopRes))
    assert.equal(loopRes.value.quadCount, 16)

    // 5. 按 30° 角执行原生 Unweld：只写 cornerNormalsBase64，不撕裂拓扑索引/边界边仍为 0
    const unweldPatch = polyMeshUnweldPatch(session.getObject('ms-1'), { angleDeg: 30 })
    assert.equal(unweldPatch.ok, true)
    await session.updateBatch([{ id: 'ms-1', patch: unweldPatch.patch }])

    const editedObj = session.getObject('ms-1')
    const editedSummary = describeObject(session.getDocument(), 'ms-1')
    assert.equal(editedSummary.poly.faceCount, 16)
    assert.equal(editedSummary.poly.quadCount, 16)
    assert.equal(editedSummary.poly.hasCornerNormals, true)
    assert.equal(editedSummary.boundaryEdgeCount, 0, 'Unweld 不撕裂拓扑边，边界边数必须仍为 0')
    assert.equal(editedSummary.watertight, true)
    assert.ok(Math.abs(editedSummary.meshBounds.max[2] - 2) < 1e-5, '顶面挤出应向 +Z 延伸到 z=2')
    assert.ok(Math.abs(editedSummary.volume - 2) < 1e-5, `体积应为 2 m³，实际 ${editedSummary.volume}`)
    assert.ok(Math.abs(editedSummary.meshArea - 10) < 1e-5, `面积应为 10 m²，实际 ${editedSummary.meshArea}`)

    // 6. 导出 OBJ 并重新 parseObj 往返验证
    const editedGeo = decodeMeshGeometry(editedObj)
    const editedPoly = decodeMeshPolyTopology(editedObj)
    const exportedObj = writeObj(
      buildMeshData(editedGeo.positions, editedGeo.indices, undefined, {
        faceOffsets: editedPoly.faceOffsets,
        faceVertices: editedPoly.faceVertices,
      }),
    )
    const roundTripped = parseObj(exportedObj)
    assert.equal(roundTripped.poly.faceOffsets.length - 1, 16)
    assert.equal(roundTripped.positions.length / 3, editedObj.vertexCount)
    assert.ok(Math.abs(computeVolume(roundTripped) - 2) < 1e-5)
    assert.ok(Math.abs(computeArea(roundTripped) - 10) < 1e-5)

    // 7. 导出 .3dm 并 import3dm 往返验证（M0a 三/四边保真）
    const exported3dm = export3dm(session.getDocument())
    assert.ok(exported3dm.bytes.byteLength > 0)
    const reimported3dm = import3dm(exported3dm.bytes)
    assert.equal(reimported3dm.document.objects.length, 1)
    const reimportedStats = meshStatsOf(reimported3dm.document.objects[0])
    assert.equal(reimportedStats.poly.faceCount, 16)
    assert.equal(reimportedStats.poly.quadCount, 16)
    assert.ok(Math.abs(reimportedStats.volume - 2) < 1e-5)
    assert.ok(Math.abs(reimportedStats.area - 10) < 1e-5)
  })

  test('Rust geom-sidecar 二进制 RPC：poly 创建 → 选面挤出 → 统计/导出真机验证', () => {
    const sidecarPath = '/home/ubuntu/workspace/geom-rs/target/debug/geom-sidecar'
    if (!existsSync(sidecarPath)) return

    const req = (op, params) => JSON.stringify({ op, ...params })
    const script =
      [
        req('mesh.create', {
          positions: [
            [0, 0, 0],
            [1, 0, 0],
            [1, 1, 0],
            [0, 1, 0],
            [0, 0, 1],
            [1, 0, 1],
            [1, 1, 1],
            [0, 1, 1],
          ],
          faces: [
            [0, 3, 2, 1],
            [4, 5, 6, 7],
            [0, 1, 5, 4],
            [1, 2, 6, 5],
            [2, 3, 7, 6],
            [3, 0, 4, 7],
          ],
        }),
        req('mesh.edit.extrude_face', {
          id: 'mesh-1',
          faces: [1],
          distance: 1,
        }),
        req('mesh.query', { id: 'mesh-2' }),
        req('mesh.export', { id: 'mesh-2', format: 'obj' }),
        req('close', {}),
      ].join('\n') + '\n'

    const stdout = execFileSync(sidecarPath, ['--model'], { input: script, encoding: 'utf8' })
    const lines = stdout
      .trim()
      .split(/\r?\n/)
      .filter((l) => l.trim().startsWith('{'))
      .map((l) => JSON.parse(l))

    assert.equal(lines.length, 5)
    assert.equal(lines[0].ok, true, JSON.stringify(lines[0]))
    assert.equal(lines[1].ok, true, JSON.stringify(lines[1]))
    assert.equal(lines[2].ok, true, JSON.stringify(lines[2]))
    assert.equal(lines[2].faceCount, 10)
    assert.equal(lines[2].quadCount, 10)
    assert.ok(Math.abs(lines[2].signedVolume - 2) < 1e-5)
    assert.ok(Math.abs(lines[2].area - 10) < 1e-5)
    assert.equal(lines[3].ok, true, JSON.stringify(lines[3]))
    const reParsed = parseObj(lines[3].content)
    assert.equal(reParsed.poly.faceOffsets.length - 1, 10)
  })
})
