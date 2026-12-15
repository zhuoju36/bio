/**
 * ADR-0069 M4 脚本化端到端真机验收：
 *
 * 导入（OBJ / .3dm） → 文档 schema v2 `poly` 面表 → 多边形线框/子对象拾取 →
 * 面挤出（Extrude）→ 环切边（LoopCut）→ 按角拆痕（Unweld，保留拓扑连通）→
 * AI 可读摘要（cad.mesh_poly_info）→ 导出（OBJ / .3dm）往返数值零偏差验证
 * + Rust `geom-sidecar` 二进制真实 RPC 往返（按 `GEOM_SIDECAR_BIN` / 仓库构建产物
 *   发现，找不到二进制时显式 skip，不伪造通过）。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { describe, test } from 'node:test'

import { export3dm, import3dm } from '@building-in-one/bio-3dm'
import type { ArchDocument, GeoMeshDef, GeoObjectDef } from '@building-in-one/bio-geo'
import { resolveGeomSidecarBin } from '@building-in-one/bio-geom/node'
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

type UnknownRecord = Record<string, unknown>

interface CadClientTool {
  readonly name: string
  readonly handler: (args: UnknownRecord) => unknown
}

interface MeshSummary {
  readonly poly: {
    readonly faceCount: number
    readonly quadCount: number
    readonly hasCornerNormals: boolean
  }
  readonly boundaryEdgeCount: number
  readonly watertight: boolean
  readonly meshBounds: { readonly max: readonly [number, number, number] }
  readonly volume: number
  readonly meshArea: number
}

interface SessionPatch {
  readonly id: string
  readonly patch: Partial<GeoMeshDef>
}

interface SessionDocumentState {
  readonly document: ArchDocument
  readonly loaded: true
  readonly selectedIds: readonly string[]
  readonly selectedId: string
  readonly history: {
    readonly canUndo: boolean
    readonly canRedo: boolean
    readonly depth: number
  }
}

interface UpdateBatchResult {
  readonly ok: true
  readonly ids: readonly string[]
  readonly document: ArchDocument
  readonly history: { readonly canUndo: boolean; readonly depth: number }
}

interface InMemorySession {
  getState(): SessionDocumentState
  updateBatch(patches: readonly SessionPatch[]): Promise<UpdateBatchResult>
  undoDepth(): number
  getObject(id: string): GeoObjectDef | undefined
  getDocument(): ArchDocument
}

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === 'object' && value !== null
}

function isCadClientTool(value: unknown): value is CadClientTool {
  return (
    isRecord(value) &&
    typeof value['name'] === 'string' &&
    typeof value['handler'] === 'function'
  )
}

function isMeshSummary(value: unknown): value is MeshSummary {
  if (!isRecord(value)) return false
  const poly = value['poly']
  const bounds = value['meshBounds']
  if (!isRecord(poly) || !isRecord(bounds)) return false
  const max = bounds['max']
  return (
    typeof poly['faceCount'] === 'number' &&
    typeof poly['quadCount'] === 'number' &&
    typeof poly['hasCornerNormals'] === 'boolean' &&
    typeof value['boundaryEdgeCount'] === 'number' &&
    typeof value['watertight'] === 'boolean' &&
    Array.isArray(max) &&
    max.length >= 3 &&
    typeof max[0] === 'number' &&
    typeof max[1] === 'number' &&
    typeof max[2] === 'number' &&
    typeof value['volume'] === 'number' &&
    typeof value['meshArea'] === 'number'
  )
}

function docFromMesh(meshObject: GeoMeshDef): ArchDocument {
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

function makeInMemorySession(initialDoc: ArchDocument): InMemorySession {
  let document = structuredClone(initialDoc)
  const history: ArchDocument[] = []
  return {
    getState: () => ({ document, loaded: true, selectedIds: ['ms-1'], selectedId: 'ms-1', history: { canUndo: history.length > 0, canRedo: false, depth: history.length } }),
    async updateBatch(patches) {
      history.push(structuredClone(document))
      document = {
        ...document,
        objects: document.objects.map((obj) => {
          const hit = patches.find((entry) => entry.id === obj.id)
          if (hit === undefined) return obj
          if (obj.kind !== 'mesh') return obj
          return { ...obj, ...hit.patch }
        }),
      }
      return { ok: true, ids: patches.map((p) => p.id), document, history: { canUndo: true, depth: history.length } }
    },
    undoDepth: () => history.length,
    getObject: (id) => document.objects.find((obj) => obj.id === id),
    getDocument: () => document,
  }
}

async function callCadTool(
  tools: ReadonlyMap<string, CadClientTool>,
  name: string,
  args: UnknownRecord,
): Promise<UnknownRecord> {
  const tool = tools.get(name)
  assert.ok(tool !== undefined, `未找到客户端工具：${name}`)
  const result: unknown = await tool.handler(args)
  assert.ok(isRecord(result), `${name} 返回结果不是对象：${JSON.stringify(result)}`)
  assert.equal(result['ok'], true, `${name} 调用失败：${JSON.stringify(result)}`)
  const value = result['value']
  assert.ok(isRecord(value), `${name} 成功结果缺少 value`)
  return value
}

/** 探测发现的二进制是否支持 `--model`（旧构建可能只支持三角化）。 */
function sidecarSupportsModel(binPath: string): boolean {
  try {
    const stdout = execFileSync(binPath, ['--model'], {
      input: '{"op":"status"}\n{"op":"close"}\n',
      encoding: 'utf8',
      timeout: 5_000,
    })
    return stdout.split(/\r?\n/).some((line) => {
      if (!line.trim().startsWith('{')) return false
      try {
        const message: unknown = JSON.parse(line)
        return isRecord(message) && message['op'] === 'status' && message['ok'] === true
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

// 走仓库统一的发现顺序：`GEOM_SIDECAR_BIN` > 仓库/兄弟目录 target/{release,debug} >
// PATH。找不到二进制（或旧构建不支持 --model）时显式 skip，不把跳过伪装成通过。
const sidecarResolution = resolveGeomSidecarBin()
const sidecarPath = sidecarResolution.binPath
const sidecarSkip =
  sidecarPath === undefined
    ? `未发现 geom-sidecar（${sidecarResolution.reason ?? '未找到构建产物'}）；` +
      '请构建 geom-rs/target/release/geom-sidecar 或设置 GEOM_SIDECAR_BIN 后重跑'
    : sidecarSupportsModel(sidecarPath)
      ? undefined
      : `geom-sidecar 不支持 --model：${sidecarPath}；请重建或设置 GEOM_SIDECAR_BIN`
const sidecarTestOptions = sidecarSkip === undefined ? {} : { skip: sidecarSkip }

describe('ADR-0069 M4 多边形网格端到端往返验收', () => {
  test('OBJ 导入 → 选面挤出/环切/拆痕 → 面板/AI 面表摘要 → OBJ 导出往返不丢面', async () => {
    // 1. OBJ 导入（真实 bio-mesh parseObj）→ 构建 schema v2 文档对象
    const imported = parseObj(QUAD_UNIT_CUBE_OBJ)
    assert.ok(imported.poly !== undefined)
    assert.equal(imported.poly.faceOffsets.length - 1, 6)

    const encodedGeo = encodeMeshGeometry(imported.positions, imported.indices)
    assert.ok(encodedGeo !== null, '网格几何编码失败')
    const encodedPoly = encodeMeshPolyGeometry(
      imported.poly.faceOffsets,
      imported.poly.faceVertices,
      imported.indices,
    )
    assert.ok(encodedPoly !== null, '多边形面表编码失败')

    const docMesh: GeoMeshDef & { readonly name: string } = {
      kind: 'mesh',
      id: 'ms-1',
      layerId: 'ly-1',
      ...encodedGeo,
      poly: encodedPoly,
      name: '立方体四边网',
    }

    const statsBefore = meshStatsOf(docMesh)
    assert.ok(statsBefore !== undefined, '无法读取导入网格统计')
    assert.ok(statsBefore.poly !== undefined, '导入网格缺少多边形面表')
    assert.ok(statsBefore.volume !== undefined, '导入网格缺少体积统计')
    assert.ok(statsBefore.area !== undefined, '导入网格缺少面积统计')
    assert.equal(statsBefore.poly.faceCount, 6)
    assert.equal(statsBefore.poly.quadCount, 6)
    assert.equal(statsBefore.poly.polyEdgeCount, 12)
    assert.ok(Math.abs(statsBefore.volume - 1) < 1e-6)
    assert.ok(Math.abs(statsBefore.area - 6) < 1e-6)

    // 2. 通过多边形拓扑（faceOfTriangle）选中顶面 [4,5,6,7]（面序号 1）
    const decodedPoly = decodeMeshPolyTopology(docMesh)
    const polyData = buildPolyEdgesData(imported.positions, imported.indices, decodedPoly)
    assert.ok(polyData !== null, '无法构建多边形边表')
    assert.equal(polyData.polyEdges.length, 12, '真四边网不含三角对角线（应为 12 条边而非 18 条）')

    const session = makeInMemorySession(docFromMesh(docMesh))
    const aiTools = new Map<string, CadClientTool>()
    for (const tool of createCadClientTools({ session })) {
      assert.ok(isCadClientTool(tool), '客户端工具描述缺少 name/handler')
      aiTools.set(tool.name, tool)
    }

    // AI 可读摘要：能读出面表结构与能力摘要
    const infoValue = await callCadTool(aiTools, 'cad.mesh_poly_info', {
      objectId: 'ms-1',
      includeFaces: true,
    })
    assert.equal(infoValue['hasPoly'], true)
    const infoPoly = infoValue['poly']
    assert.ok(isRecord(infoPoly), '面表摘要缺少 poly')
    assert.equal(infoPoly['quadCount'], 6)
    const infoFaces = infoValue['faces']
    assert.ok(Array.isArray(infoFaces), '面表摘要缺少 faces')
    assert.equal(infoFaces.length, 6)
    const capabilitySummary = infoValue['capabilitySummary']
    assert.ok(typeof capabilitySummary === 'string', '面表摘要缺少 capabilitySummary')
    assert.match(capabilitySummary, /3\.\.=N/)

    // 3. AI 工具执行选面挤出（顶面 face=1 沿法向 +Z 挤出 1m → 总高 2m，总四边面 10，体积 2，表面积 10）
    const extrudeValue = await callCadTool(aiTools, 'cad.mesh_extrude_face', {
      objectId: 'ms-1',
      faceIndices: [1],
      distance: 1,
    })
    assert.equal(extrudeValue['quadCount'], 10)
    assert.equal(session.undoDepth(), 1, '整次挤出只记 1 条 undo')

    // 4. 在侧面执行环切（edge [0,1]），6 个前后环带四边面各一分为二（10 + 6 = 16 个四边面），体积/表面积仍恒定 2 / 10
    const loopValue = await callCadTool(aiTools, 'cad.mesh_loop_cut', {
      objectId: 'ms-1',
      edge: [0, 1],
      factor: 0.5,
    })
    assert.equal(loopValue['quadCount'], 16)

    // 5. 按 30° 角执行原生 Unweld：只写 cornerNormalsBase64，不撕裂拓扑索引/边界边仍为 0
    const unweldPatch = polyMeshUnweldPatch(session.getObject('ms-1'), { angleDeg: 30 })
    assert.equal(unweldPatch.ok, true, '按 30° 角执行 Unweld 失败')
    assert.ok('patch' in unweldPatch, 'Unweld 成功结果必须带 patch')
    await session.updateBatch([{ id: 'ms-1', patch: unweldPatch.patch }])

    const editedObj = session.getObject('ms-1')
    assert.ok(editedObj !== undefined, '更新后应仍存在 ms-1')
    assert.ok(editedObj.kind === 'mesh', 'ms-1 应为网格对象')
    const editedSummary = describeObject(session.getDocument(), 'ms-1')
    assert.ok(isMeshSummary(editedSummary), 'describeObject 应返回网格摘要')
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
    assert.ok(editedGeo !== null, '编辑后网格几何无法解码')
    const editedPoly = decodeMeshPolyTopology(editedObj)
    assert.ok(editedPoly !== null, '编辑后多边形面表无法解码')
    const exportedObj = writeObj(
      buildMeshData(editedGeo.positions, editedGeo.indices, undefined, {
        faceOffsets: editedPoly.faceOffsets,
        faceVertices: editedPoly.faceVertices,
      }),
    )
    const roundTripped = parseObj(exportedObj)
    assert.ok(roundTripped.poly !== undefined, 'OBJ 回读缺少多边形面表')
    assert.equal(roundTripped.poly.faceOffsets.length - 1, 16)
    assert.equal(roundTripped.positions.length / 3, editedObj.vertexCount)
    assert.ok(Math.abs(computeVolume(roundTripped) - 2) < 1e-5)
    assert.ok(Math.abs(computeArea(roundTripped) - 10) < 1e-5)

    // 7. 导出 .3dm 并 import3dm 往返验证（M0a 三/四边保真）
    const exported3dm = export3dm(session.getDocument())
    assert.ok(exported3dm.bytes.byteLength > 0)
    const reimported3dm = import3dm(exported3dm.bytes)
    assert.equal(reimported3dm.document.objects.length, 1)
    const reimportedObj = reimported3dm.document.objects[0]
    assert.ok(reimportedObj !== undefined, '3dm 回读应得到 1 个对象')
    const reimportedStats = meshStatsOf(reimportedObj)
    assert.ok(reimportedStats !== undefined, '3dm 回读后无法读取网格统计')
    assert.ok(reimportedStats.poly !== undefined, '3dm 回读后缺少多边形面表')
    assert.ok(reimportedStats.volume !== undefined, '3dm 回读后缺少体积统计')
    assert.ok(reimportedStats.area !== undefined, '3dm 回读后缺少面积统计')
    assert.equal(reimportedStats.poly.faceCount, 16)
    assert.equal(reimportedStats.poly.quadCount, 16)
    assert.ok(Math.abs(reimportedStats.volume - 2) < 1e-5)
    assert.ok(Math.abs(reimportedStats.area - 10) < 1e-5)
  })

  test(
    'Rust geom-sidecar 二进制 RPC：poly 创建 → 选面挤出 → 统计/导出真机验证',
    sidecarTestOptions,
    () => {
      assert.ok(sidecarPath !== undefined, 'sidecar 用例不应在未发现二进制时执行')

      const req = (op: string, params: UnknownRecord): string =>
        JSON.stringify({ op, ...params })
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
      const messages = stdout
        .trim()
        .split(/\r?\n/)
        .filter((l) => l.trim().startsWith('{'))
        .map((l) => {
          const parsed: unknown = JSON.parse(l)
          assert.ok(isRecord(parsed), `sidecar 响应不是对象：${l}`)
          return parsed
        })

      assert.equal(messages.length, 5)
      const [created, extruded, queried, exported] = messages
      assert.ok(
        created !== undefined &&
          extruded !== undefined &&
          queried !== undefined &&
          exported !== undefined,
        'sidecar 应依次回报创建/挤出/查询/导出结果',
      )
      assert.equal(created['ok'], true, JSON.stringify(created))
      assert.equal(extruded['ok'], true, JSON.stringify(extruded))
      assert.equal(queried['ok'], true, JSON.stringify(queried))
      assert.equal(queried['faceCount'], 10)
      assert.equal(queried['quadCount'], 10)
      const signedVolume = queried['signedVolume']
      assert.ok(typeof signedVolume === 'number', 'mesh.query 缺少 signedVolume')
      assert.ok(Math.abs(signedVolume - 2) < 1e-5)
      const queriedArea = queried['area']
      assert.ok(typeof queriedArea === 'number', 'mesh.query 缺少 area')
      assert.ok(Math.abs(queriedArea - 10) < 1e-5)
      assert.equal(exported['ok'], true, JSON.stringify(exported))
      const exportedContent = exported['content']
      assert.ok(typeof exportedContent === 'string', 'mesh.export 应返回 OBJ 文本')
      const reParsed = parseObj(exportedContent)
      assert.ok(reParsed.poly !== undefined, 'sidecar 导出的 OBJ 缺少多边形面表')
      assert.equal(reParsed.poly.faceOffsets.length - 1, 10)
    },
  )
})
