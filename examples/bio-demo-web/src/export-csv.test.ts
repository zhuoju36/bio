/**
 * 文件页导出的**纯逻辑**契约测试：转义 / 数值格式 / 文件名 / 四张表。
 *
 * 这里刻意不启 HTTP、不求解（不需要 femrs）：导出是只读旁路，它要证明的是
 * "同一份快照写进 CSV 后，列名、行序、转义与精度都可复现"，而不是再算一遍结构。
 * 端点层的状态码与响应头在 `document-api.test.ts`。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CONVENTIONS, FORMAT_VERSION } from '@building-in-one/bio-struct-analysis'
import { encodeIfcGuid } from '@building-in-one/bio-sdk'

import {
  contentDisposition,
  csvCell,
  exportableCasesOf,
  formatNumber,
  modelCsv,
  resultsCsv,
  safeFileName,
} from './export-csv.ts'
import type { StructSnapshotLike } from './export-csv.ts'
import type { ProjectDocumentV8 } from '@building-in-one/bio-struct-analysis'
import type { SerializedCaseOutcome } from './serialized-result.ts'
import { buildWorkspace } from './model.ts'

type StaticLikeCase = Extract<
  SerializedCaseOutcome,
  { readonly kind: 'static' | 'nonlinear' | 'p-delta' | 'arc-length' }
>

function staticCaseOf(
  cases: Readonly<Record<string, SerializedCaseOutcome>>,
  name: string,
): StaticLikeCase {
  const entry = cases[name]
  assert.ok(entry !== undefined, `结果里没有工况「${name}」`)
  assert.ok(
    entry.kind === 'static' ||
      entry.kind === 'nonlinear' ||
      entry.kind === 'p-delta' ||
      entry.kind === 'arc-length',
    `工况「${name}」不是静力类结果：${entry.kind}`,
  )
  return entry as StaticLikeCase
}

/* ────────────────────────────── 夹具 ────────────────────────────── */

/** 门式刚架：5 个结点、4 个单元、1 个材料、2 个截面、2 个荷载样式。 */
function portalFrame(): ProjectDocumentV8 {
  return buildWorkspace('portal-frame').document
}

/** 把 joint id 整体平移成稀疏值，验证导出按 model.nodes 顺序而不是 id-1 取 DOF。 */
function sparsePortalFrame(): ProjectDocumentV8 {
  const document = portalFrame()
  const idMap = new Map(document.joints.map((joint, index) => [joint.id, 900 + index]))
  const remap = (id: number): number => idMap.get(id) ?? id
  const joints = document.joints.map((joint) => ({ ...joint, id: remap(joint.id) }))
  return {
    ...document,
    nextJointId: Math.max(...joints.map((joint) => joint.id)) + 1,
    joints,
    members: document.members.map((member) => {
      const joints = (member as { readonly joints?: readonly number[] }).joints
      return joints === undefined
        ? member
        : { ...member, joints: joints.map((id) => remap(id)) }
    }),
    patterns: document.patterns.map((pattern) => ({
      ...pattern,
      loads: pattern.loads.map((load) =>
        load.kind === 'nodal' ? { ...load, joint: remap(load.joint) } : load,
      ),
    })),
  }
}

/** 空文档：三张模型表都只有表头（"空表头"场景）。 */
function emptyDocument(): ProjectDocumentV8 {
  return {
    formatVersion: FORMAT_VERSION,
    guid: encodeIfcGuid('00000000-0000-4000-8000-0000000000e1'),
    name: '',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 1,
    nextJointId: 1,
    joints: [],
    members: [],
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
}

/** 门式刚架 + 手写的位移/反力/端力：不依赖求解器即可验表。 */
function solvedSnapshot(): StructSnapshotLike {
  const document = portalFrame()
  const displacements = new Array<number>(5 * 6).fill(0)
  // 结点 1 的 RZ（第 6 个自由度）与结点 2 的 UX（第 7 个）。
  displacements[5] = -0.001065667
  // 故意写成浮点尾差：导出必须落到 0.3，而不是 0.30000000000000004。
  displacements[6] = 0.1 + 0.2
  const reactions = new Array<number>(5 * 6).fill(0)
  reactions[2] = -10_000 // 结点 1 的 RZ
  reactions[3] = 500 // 结点 1 的 MX
  reactions[26] = -20_000 // 结点 5 的 RZ（(5-1)*6 + 2）
  reactions[28] = 1_000 // 结点 5 的 MY
  const localEndForces = {
    values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
    offsets: [0, 12],
    elementIds: [1],
    bases: ['local'],
    types: ['frame3d'],
  }
  return {
    document,
    stale: false,
    run: {
      result: {
        cases: {
          恒载: { kind: 'static', displacements, reactions, localEndForces },
          风载: { kind: 'static', displacements, reactions },
        },
      },
    },
  }
}

/** 门式刚架 5 结点 × 6 自由度 = 30 个自由度。 */
const PORTAL_DOF_COUNT = 5 * 6

function zeros(length: number): number[] {
  return new Array<number>(length).fill(0)
}

/** 两个局部 frame3d 单元的 CSR 端力表（每段 12 元组）。 */
function twoFrameEndForces(values: number[]) {
  return {
    values,
    offsets: [0, 12, 24],
    elementIds: [1, 2],
    bases: ['local', 'local'],
    types: ['frame3d', 'frame3d'],
  }
}

/** 一份完整的 RSA 结果（30 自由度；幅值端力 / 反力齐全）。 */
function spectrumOutcome() {
  return {
    method: 'CQC' as const,
    dampingRatio: 0.05,
    modesUsed: 3,
    massRatioByDir: [0.93, 0.91, 0.4],
    targetMassRatio: 0.9,
    periodRange: { min: 0.05, max: 1.2 },
    byDirection: [
      {
        dir: 0 as const,
        factor: 1,
        modesUsed: 3,
        massRatio: 0.93,
        spectrumMax: 2.1,
        modalResponses: [0.01, -0.004, 0.002],
        combinedScalar: 0.011,
        combos: zeros(PORTAL_DOF_COUNT),
        maxDisplacement: 0.005,
        amplitude: {
          endForces: twoFrameEndForces(zeros(24)),
          reactions: zeros(PORTAL_DOF_COUNT),
          omissions: [],
        },
      },
    ],
    combined: zeros(PORTAL_DOF_COUNT),
    directionalFactors: [{ dir: 0 as const, factor: 1 }],
    warnings: [] as string[],
    amplitude: {
      endForces: twoFrameEndForces(zeros(24)),
      reactions: zeros(PORTAL_DOF_COUNT),
      omissions: [] as { quantity: 'end-forces' | 'reactions'; reason: string }[],
    },
  }
}

/**
 * 一份完整的三支包络：min/max/governing 的位移、反力、端力都在。
 *
 * 故意给几个能验证语义的分量：
 *  - 结点 1 UX：S=0.001、R=0.003 → min=-0.002 / max=0.004 / governing=0.004；
 *  - 结点 2 UY：±0.001（tie）→ governing 取 max=0.001；
 *  - 结点 1 RZ：S=100、R=200 → min=-100 / max=300 / governing=300；
 *  - 结点 5 RZ：S=-125、R=175 → min=-300 / max=50 / governing=-300；
 *  - 单元 1 i 端轴力：S=10、R=20 → min=-10 / max=30 / governing=30；
 *  - 单元 1 j 端轴力：S=-20、R=30 → min=-50 / max=10 / governing=-50。
 */
function completeEnvelopeFixture() {
  const minDisplacements = zeros(PORTAL_DOF_COUNT)
  const maxDisplacements = zeros(PORTAL_DOF_COUNT)
  const governingDisplacements = zeros(PORTAL_DOF_COUNT)
  minDisplacements[0] = -0.002
  maxDisplacements[0] = 0.004
  governingDisplacements[0] = 0.004
  minDisplacements[7] = -0.001
  maxDisplacements[7] = 0.001
  governingDisplacements[7] = 0.001

  const minReactions = zeros(PORTAL_DOF_COUNT)
  const maxReactions = zeros(PORTAL_DOF_COUNT)
  const governingReactions = zeros(PORTAL_DOF_COUNT)
  minReactions[5] = -100
  maxReactions[5] = 300
  governingReactions[5] = 300
  minReactions[29] = -300
  maxReactions[29] = 50
  governingReactions[29] = -300

  const minEnd = zeros(24)
  const maxEnd = zeros(24)
  const governingEnd = zeros(24)
  minEnd[0] = -10
  maxEnd[0] = 30
  governingEnd[0] = 30
  minEnd[6] = -50
  maxEnd[6] = 10
  governingEnd[6] = -50

  const branch = (
    displacements: number[],
    reactions: number[],
    endValues: number[],
  ) => ({
    displacements,
    reactions,
    localEndForces: twoFrameEndForces(endValues),
  })
  return {
    kind: 'envelope' as const,
    min: branch(minDisplacements, minReactions, minEnd),
    max: branch(maxDisplacements, maxReactions, maxEnd),
    governing: branch(governingDisplacements, governingReactions, governingEnd),
    sources: [
      { name: '恒载', factor: 1.2, kind: 'static' as const },
      { name: 'RSA-X', factor: 1, kind: 'response-spectrum' as const },
    ],
    omissions: [] as { quantity: string; reason: string; source?: string }[],
  }
}

/** 只含一个含 RSA 包络组合的快照。 */
function envelopeSnapshot(envelope = completeEnvelopeFixture()): StructSnapshotLike {
  return {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {},
        combinations: { '包络': envelope as never },
      },
    },
  }
}

/** 按 "空行 + # 表名" 切段，返回 `表名 → 行数组`（第一行是表头）。 */
function sectionsOf(csv: string): Map<string, string[]> {
  const result = new Map<string, string[]>()
  const normalized = csv.startsWith('\uFEFF') ? csv.slice(1) : csv
  for (const block of normalized.split('\r\n\r\n')) {
    const lines = block.split('\r\n').filter((line) => line !== '')
    if (lines.length === 0) continue
    const title = lines[0]?.replace(/^# /u, '') ?? ''
    result.set(title, lines.slice(1))
  }
  return result
}

/* ─────────────────────────── csvCell / 数值 ─────────────────────────── */

test('csvCell：逗号 / 双引号 / 换行按 RFC 4180 转义', () => {
  assert.equal(csvCell('普通文本'), '普通文本')
  assert.equal(csvCell('a,b'), '"a,b"')
  assert.equal(csvCell('a"b'), '"a""b"')
  assert.equal(csvCell('a\nb'), '"a\nb"')
  assert.equal(csvCell('a\r\nb'), '"a\r\nb"')
  assert.equal(csvCell('a,b"c\nd'), '"a,b""c\nd"')
})

test('csvCell：null/undefined/空串 → 空单元格，布尔 → true/false', () => {
  assert.equal(csvCell(null), '')
  assert.equal(csvCell(undefined), '')
  assert.equal(csvCell(''), '')
  assert.equal(csvCell(true), 'true')
  assert.equal(csvCell(false), 'false')
})

test('csvCell：NaN / Infinity 写成空串，不写 "NaN"（Excel 会当文本）', () => {
  assert.equal(csvCell(Number.NaN), '')
  assert.equal(csvCell(Number.POSITIVE_INFINITY), '')
  assert.equal(csvCell(Number.NEGATIVE_INFINITY), '')
  // 空串不是 "0"：没有数值与数值为零是两件事。
  assert.notEqual(csvCell(Number.NaN), '0')
})

test('formatNumber：12 位有效数字，去掉浮点尾差与 -0', () => {
  assert.equal(formatNumber(0.1 + 0.2), '0.3')
  assert.equal(formatNumber(1 / 3), '0.333333333333')
  assert.equal(formatNumber(-0), '0')
  assert.equal(formatNumber(0.001065667), '0.001065667')
  // 12 位有效数字后末尾的 0 不写成 `1.23456789012e+12` 这种长尾。
  assert.equal(formatNumber(1_234_567_890_123), '1234567890120')
  // 极小值走科学计数（Excel 可解析），不写成 0.0000001 的一串 0。
  assert.equal(formatNumber(1e-7), '1e-7')
})

/* ─────────────────────────── 安全文件名 ─────────────────────────── */

test('safeFileName：非法字符 → _，中文保留', () => {
  assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), 'a_b_c_d_e_f_g_h_i_j')
  assert.equal(safeFileName('门式刚架'), '门式刚架')
  // 控制字符同样要清：HTTP 头/文件系统都不接受它。
  assert.equal(safeFileName('a\u0000b'), 'a_b')
})

test('safeFileName：空名回落 fallback（默认 model），末尾点/空格清理', () => {
  assert.equal(safeFileName(''), 'model')
  assert.equal(safeFileName('   '), 'model')
  assert.equal(safeFileName('', 'doc'), 'doc')
  assert.equal(safeFileName('   ', '  '), 'model', 'fallback 也空时再回落 model')
  assert.equal(safeFileName('name. '), 'name')
  assert.equal(safeFileName('normal.csv'), 'normal.csv')
})

test('contentDisposition：中文名走 RFC 5987 filename*，ASCII 兜底不含中文', () => {
  assert.equal(
    contentDisposition('portal.bio.json'),
    'attachment; filename="portal.bio.json"',
  )
  const header = contentDisposition('门式刚架.bio.json')
  assert.match(header, /^attachment; filename="[^"]*\.bio\.json"; filename\*=UTF-8''/)
  // ASCII 兜底里不能出现中文（否则 Node 会抛 ERR_INVALID_CHAR）。
  const fallback = /filename="([^"]*)"/.exec(header)?.[1] ?? ''
  assert.match(fallback, /^[\u0020-\u007e]+$/u)
  // filename* 解出来必须是原中文名。
  const encoded = /filename\*=UTF-8''([^;]+)$/u.exec(header)?.[1] ?? ''
  assert.equal(decodeURIComponent(encoded), '门式刚架.bio.json')
})

/* ─────────────────────────── model.csv ─────────────────────────── */

test('modelCsv：BOM + CRLF，三张表的表头逐字对齐契约', () => {
  const csv = modelCsv(portalFrame())
  assert.ok(csv.startsWith('\uFEFF'), '必须以 UTF-8 BOM 开头（Excel 中文不乱码）')
  // 只允许 CRLF：裸 \n 会让部分 CSV 工具把一行拆成两行。
  assert.equal(csv.replaceAll('\r\n', '').includes('\n'), false)
  const sections = sectionsOf(csv)
  assert.deepEqual([...sections.keys()], ['节点', '构件', '荷载'])
  assert.deepEqual(sections.get('节点')?.[0], '编号,X(m),Y(m),Z(m),名称')
  assert.deepEqual(
    sections.get('构件')?.[0],
    '编号,类型,截面类别,截面,材料,β,L(m),起点,终点',
  )
  assert.deepEqual(sections.get('荷载')?.[0], '样式,构件,类型,分量,数值,单位')
})

test('modelCsv：结点数/构件数/荷载行与文档一致，截面与材料按引用解析', () => {
  const document = portalFrame()
  const sections = sectionsOf(modelCsv(document))
  const nodes = (sections.get('节点')?.length ?? 1) - 1
  const members = (sections.get('构件')?.length ?? 1) - 1
  assert.equal(nodes, 5)
  assert.equal(members, document.members.length)

  const memberRows = sections.get('构件')?.slice(1) ?? []
  assert.deepEqual(memberRows[0], '1,frame,框架,截面 400×400,C30,0,4,"0,0,0","0,0,4"')
  assert.deepEqual(memberRows[1], '2,frame,框架,截面 300×600,C30,0,3,"0,0,4","3,0,4"')

  // 两条结点荷载各拆成一行：分量单独列出来，Excel 才能筛选/求和。
  // v7 结点荷载锚 joint id（不再是 v6 的 `member(end)`）。
  const loadRows = sections.get('荷载')?.slice(1) ?? []
  assert.equal(loadRows.length, 2)
  assert.match(loadRows[0] ?? '', /^恒载样式,joint \d+,结点荷载,fz,-60000,N$/u)
  assert.match(loadRows[1] ?? '', /^风载样式,joint \d+,结点荷载,fx,30000,N$/u)
})

test('modelCsv：gravity 点 / 线 / 面荷载按 direction 原样输出（不伪装 global-Z）', () => {
  const base = portalFrame()
  const frame = base.members.find((member) => member.kind === 'frame')
  assert.ok(frame !== undefined)
  const frameId = frame.id
  const frameJointId = frame.joints[0]
  assert.ok(frameJointId !== undefined)
  // v7：新面构件自带 4 个 joint（坐标只在 joints[] 里，构件只存 joint id）。
  const firstJointId = base.nextJointId
  const surfaceCoords = [
    [0, 0, 0],
    [6, 0, 0],
    [6, 4, 0],
    [0, 4, 0],
  ] as const
  const surfaceJoints = surfaceCoords.map((coords, index) => ({
    id: firstJointId + index,
    coords,
  }))
  const withGravity: ProjectDocumentV8 = {
    ...base,
    nextJointId: firstJointId + surfaceJoints.length,
    joints: [...base.joints, ...surfaceJoints],
    members: [
      ...base.members,
      {
        id: 99,
        kind: 'surface',
        joints: surfaceJoints.map((joint) => joint.id),
      },
    ],
    patterns: [
      {
        id: 900,
        name: 'G',
        kind: 'dead',
        loads: [
          { kind: 'nodal', joint: frameJointId, direction: 'gravity', q: 1000 },
          { kind: 'line', member: frameId, direction: 'gravity', q: 12_000 },
          { kind: 'surface', member: 99, direction: 'gravity', q: 3000 },
        ],
      },
    ],
  }
  const rows = sectionsOf(modelCsv(withGravity)).get('荷载')?.slice(1) ?? []
  // 三种 gravity 荷载都保留 `gravity` 方向名与正集度（q > 0 向下），
  // 不在 CSV 层改写成 global-Z 或负值。
  assert.deepEqual(rows, [
    `G,joint ${frameJointId},结点荷载,gravity,1000,N`,
    `G,${frameId},线荷载,gravity,12000,N/m`,
    'G,99,面荷载,gravity,3000,N/m²',
  ])
})

test('modelCsv：名称里的逗号/引号被转义，不会把列数撑开', () => {
  const document = portalFrame()
  const frameSections = document.frameSections.map((section, index) =>
    index === 0 ? { ...section, name: '截面, "特" 400' } : section,
  )
  const changed = { ...document, frameSections }
  const rows = sectionsOf(modelCsv(changed)).get('构件')?.slice(1) ?? []
  assert.equal(rows[0]?.includes('"截面, ""特"" 400"'), true)
  // 表头 9 列：转义后第一行仍是 8 个字段（用 CSV 解析器数，不是 split(',')）。
  assert.equal(splitCsvLine(rows[0] ?? '').length, 9)
})

test('modelCsv：空文档也有三张表的表头（空表头不是截断）', () => {
  const sections = sectionsOf(modelCsv(emptyDocument()))
  assert.deepEqual([...sections.keys()], ['节点', '构件', '荷载'])
  for (const [title, lines] of sections) {
    assert.equal(lines.length, 1, `${title} 表应只有表头`)
  }
})

/* ─────────────────────────── results.csv ─────────────────────────── */

test('resultsCsv：四张表的表头、行序与数值格式', () => {
  const result = resultsCsv(solvedSnapshot(), '恒载')
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.ok(result.csv.startsWith('\uFEFF'))
  const sections = sectionsOf(result.csv)
  assert.deepEqual([...sections.keys()], ['结点位移', '单元端力（局部坐标）', '支座反力', '平衡'])
  assert.deepEqual(
    sections.get('结点位移')?.[0],
    '结点,X(m),Y(m),Z(m),UX(m),UY(m),UZ(m),RX(rad),RY(rad),RZ(rad)',
  )
  assert.deepEqual(
    sections.get('单元端力（局部坐标）')?.[0],
    '单元,类型,端,轴力N,剪力Vv,剪力Vw,扭矩T,弯矩Mv,弯矩Mw,基准',
  )
  assert.deepEqual(sections.get('支座反力')?.[0], '结点,工况,RX,RY,RZ,MX,MY,MZ')
  assert.deepEqual(sections.get('平衡')?.[0], '项,值')

  // 5 个结点各一行；结点 2 的 UX 是 0.3（不是 0.30000000000000004）。
  const displacementRows = sections.get('结点位移')?.slice(1) ?? []
  assert.equal(displacementRows.length, 5)
  assert.equal(displacementRows[1], '2,0,0,4,0.3,0,0,0,0,0')
  assert.equal(displacementRows[0], '1,0,0,0,0,0,0,0,0,-0.001065667')

  // 端力：一个 frame3d 单元拆成 i / j 两行。
  assert.deepEqual(sections.get('单元端力（局部坐标）')?.slice(1), [
    '1,frame3d,i,1,2,3,4,5,6,local',
    '1,frame3d,j,7,8,9,10,11,12,local',
  ])

  // 反力只列支座结点（1 与 5），工况名写在每行。
  assert.deepEqual(sections.get('支座反力')?.slice(1), [
    '1,恒载,0,0,-10000,500,0,0',
    '5,恒载,0,0,-20000,0,1000,0',
  ])

  // 平衡：ΣFz = -30000；ΣMx = 500；ΣMy = 1000 + (6 m × 20000 N) = 121000。
  assert.deepEqual(sections.get('平衡')?.slice(1), [
    'ΣFx,0',
    'ΣFy,0',
    'ΣFz,-30000',
    'ΣMx,500',
    'ΣMy,121000',
    'ΣMz,0',
  ])
})

test('resultsCsv：NaN / Infinity 写成空单元格，不写 NaN', () => {
  const snapshot = solvedSnapshot()
  const theCase = staticCaseOf(snapshot.run!.result.cases, '恒载')
  assert.ok(theCase.displacements)
  const displacements = [...theCase.displacements]
  displacements[0] = Number.NaN
  displacements[1] = Number.POSITIVE_INFINITY
  const changed: StructSnapshotLike = {
    ...snapshot,
    run: {
      result: {
        cases: {
          ...snapshot.run?.result.cases,
          恒载: { ...theCase, displacements },
        },
      },
    },
  }
  const csv = resultsCsv(changed, '恒载')
  assert.equal(csv.ok, true)
  if (!csv.ok) return
  assert.equal(csv.csv.includes('NaN'), false)
  assert.equal(csv.csv.includes('Infinity'), false)
  // 结点 1 的 UX/UY 两格为空，后面照常。
  const node1 = sectionsOf(csv.csv).get('结点位移')?.slice(1)[0]
  assert.equal(node1, '1,0,0,0,,,0,0,0,-0.001065667')
})

test('resultsCsv：工况不存在时列出可用工况（顺序 = 求解顺序）', () => {
  const result = resultsCsv(solvedSnapshot(), '恒载x')
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.error.code, 'case-not-found')
  assert.equal(result.error.field, 'case')
  assert.equal(result.error.message, '工况 "恒载x" 不存在；可用：恒载、风载')
})

test('resultsCsv：多个工况却不指定 case → case-required；唯一工况自动选', () => {
  const multiple = resultsCsv(solvedSnapshot(), '')
  assert.equal(multiple.ok, false)
  if (!multiple.ok) {
    assert.equal(multiple.error.code, 'case-required')
    assert.match(multiple.error.message, /可用：恒载、风载/)
  }

  const snapshot = solvedSnapshot()
  const only = {
    ...snapshot,
    run: { result: { cases: { 恒载: snapshot.run?.result.cases['恒载']! } } },
  }
  const auto = resultsCsv(only, '')
  assert.equal(auto.ok, true)
})

test('resultsCsv：没文档 / 没结果 / 结果过期 → 三种可操作错误', () => {
  assert.deepEqual(resultsCsv({ document: null }, '恒载'), {
    ok: false,
    error: {
      code: 'no-document',
      message:
        '还没有打开文档，无法导出结果：请先打开一个工作区或调用 POST /api/struct/document/open，再求解一次。',
      field: 'document',
    },
  })

  const noResult = resultsCsv({ document: portalFrame(), stale: false }, '恒载')
  assert.equal(noResult.ok, false)
  if (!noResult.ok) assert.equal(noResult.error.code, 'no-result')

  const stale = resultsCsv({ document: portalFrame(), stale: true }, '恒载')
  assert.equal(stale.ok, false)
  if (!stale.ok) assert.equal(stale.error.code, 'result-stale')
})

test('resultsCsv：缺端力 / 缺反力时只有表头，并追加 # 说明（不补 0）', () => {
  const snapshot = solvedSnapshot()
  const reloaded = {
    ...snapshot,
    run: {
      result: {
        cases: {
          恒载: {
            kind: 'static' as const,
            displacements: staticCaseOf(snapshot.run!.result.cases, '恒载').displacements ?? [],
          },
        },
      },
    },
  }
  const result = resultsCsv(reloaded, '恒载')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  assert.deepEqual(sections.get('单元端力（局部坐标）'), [
    '单元,类型,端,轴力N,剪力Vv,剪力Vw,扭矩T,弯矩Mv,弯矩Mw,基准',
  ])
  assert.deepEqual(sections.get('支座反力'), ['结点,工况,RX,RY,RZ,MX,MY,MZ'])
  assert.deepEqual(sections.get('平衡'), ['项,值'])
  assert.ok(sections.has('说明'), '缺数据必须写清楚缺什么')
  const notes = sections.get('说明')?.slice(1) ?? []
  assert.ok(notes.some((line) => line.includes('localEndForces')))
  assert.ok(notes.some((line) => line.includes('reactions')))
})

test('resultsCsv：壳单元等非局部 frame3d 端力不硬写成六分量，而是报告跳过', () => {
  const snapshot = solvedSnapshot()
  const withShell = {
    ...snapshot,
    run: {
      result: {
        cases: {
          恒载: {
            ...staticCaseOf(snapshot.run!.result.cases, '恒载'),
            kind: 'static' as const,
            localEndForces: {
              values: new Array<number>(24).fill(1),
              offsets: [0, 24],
              elementIds: [9],
              bases: ['global'],
              types: ['shell4'],
            },
          },
        },
      },
    },
  }
  const result = resultsCsv(withShell, '恒载')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  assert.deepEqual(sections.get('单元端力（局部坐标）'), [
    '单元,类型,端,轴力N,剪力Vv,剪力Vw,扭矩T,弯矩Mv,弯矩Mw,基准',
  ])
  const notes = sections.get('说明')?.slice(1) ?? []
  assert.ok(notes.some((line) => line.includes('shell4/global') && line.includes('跳过了 1 段')))
})

test('exportableCasesOf：静力工况、独立 RSA 与包络组合都进入导出选择器', () => {
  const envelope = completeEnvelopeFixture()
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          恒载: { kind: 'static', displacements: zeros(PORTAL_DOF_COUNT) },
          'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrumOutcome() },
        },
        combinations: { 包络: envelope as never },
      },
    },
  }
  assert.deepEqual(
    Object.keys(exportableCasesOf(snapshot.run?.result)),
    ['恒载', 'RSA-X', '包络'],
  )
})

test('resultsCsv：含 RSA 组合包络导出逐分量 min/max/governing，不套静力四表', () => {
  const result = resultsCsv(envelopeSnapshot(), '包络')
  assert.equal(result.ok, true)
  if (!result.ok) return

  assert.ok(result.csv.startsWith('\uFEFF'))
  const sections = sectionsOf(result.csv)
  assert.deepEqual([...sections.keys()], [
    '组合包络信息',
    '组合来源',
    '结点位移包络（逐分量 min/max/governing）',
    '单元端力包络（局部坐标，逐分量 min/max/governing）',
    '支座反力包络（逐分量 min/max/governing）',
    '说明',
  ])
  // 绝不沿用普通静力组合的四表口径；平衡对逐分量极值没有物理意义。
  assert.equal(sections.has('平衡'), false)
  assert.equal(sections.has('结点位移'), false)
  assert.equal(sections.has('支座反力'), false)

  const info = sections.get('组合包络信息')?.slice(1) ?? []
  assert.ok(info.some((line) => line.includes('min = S − R') && line.includes('max = S + R')))
  assert.ok(info.some((line) => line.includes('逐分量') && line.includes('governing')))

  // 逐分量位移：min/max/governing 三支各自成列；结点 1 的 UX 与结点 2 的 UY。
  const displacementRows = sections.get('结点位移包络（逐分量 min/max/governing）')?.slice(1) ?? []
  assert.equal(
    displacementRows.find((line) => line.startsWith('包络,1,') && line.includes(',UX,')),
    '包络,1,0,0,0,UX,-0.002,0.004,0.004,m',
  )
  assert.equal(
    displacementRows.find((line) => line.startsWith('包络,2,') && line.includes(',UY,')),
    '包络,2,0,0,4,UY,-0.001,0.001,0.001,m',
  )

  // 逐分量端力：i/j 两端、六类分量都给出 min/max/governing；tie 保留 max。
  const endForceRows =
    sections.get('单元端力包络（局部坐标，逐分量 min/max/governing）')?.slice(1) ?? []
  assert.equal(
    endForceRows.find(
      (line) => line.startsWith('包络,1,frame3d,i,轴力,') ,
    ),
    '包络,1,frame3d,i,轴力,-10,30,30,N,local',
  )
  assert.equal(
    endForceRows.find((line) => line.startsWith('包络,1,frame3d,j,轴力,')),
    '包络,1,frame3d,j,轴力,-50,10,-50,N,local',
  )
  // 每个 frame3d 单元 × 每端 × 六分量 = 12 行/单元，共 24 行。
  assert.equal(endForceRows.length, 24)

  // 逐分量反力：结点 5 MZ 的 governing 取负支（|-300| > |50|）。
  const reactionRows =
    sections.get('支座反力包络（逐分量 min/max/governing）')?.slice(1) ?? []
  assert.equal(
    reactionRows.find((line) => line.startsWith('包络,5,MZ,')),
    '包络,5,MZ,-300,50,-300,N·m',
  )
})

test('resultsCsv：包络有缺项 / 缺支 / 缺量时返回可操作错误，不截断不补零', () => {
  const withOmission = completeEnvelopeFixture()
  withOmission.omissions = [
    {
      quantity: 'end-forces',
      reason: '内核未提供逐模端力恢复',
      source: 'RSA-X',
    },
  ]
  const omitted = resultsCsv(envelopeSnapshot(withOmission), '包络')
  assert.equal(omitted.ok, false)
  if (!omitted.ok) {
    assert.equal(omitted.error.code, 'envelope-incomplete')
    assert.match(omitted.error.message, /end-forces/)
    assert.match(omitted.error.message, /内核未提供逐模端力恢复/)
    assert.match(omitted.error.message, /不会截断缺项或按 0 补齐/)
  }

  const missingReactions = completeEnvelopeFixture()
  delete (missingReactions.max as { reactions?: unknown }).reactions
  const missing = resultsCsv(envelopeSnapshot(missingReactions), '包络')
  assert.equal(missing.ok, false)
  if (!missing.ok) {
    assert.equal(missing.error.code, 'envelope-incomplete')
    assert.match(missing.error.message, /max 支缺少支座反力/)
  }

  const mismatchedLayout = completeEnvelopeFixture()
  ;(mismatchedLayout.min.localEndForces as { bases: string[] }).bases = ['global', 'local']
  const layout = resultsCsv(envelopeSnapshot(mismatchedLayout), '包络')
  assert.equal(layout.ok, false)
  if (!layout.ok) {
    assert.equal(layout.error.code, 'envelope-incomplete')
    assert.match(layout.error.message, /布局不一致/)
  }
})

test('resultsCsv：独立 RSA 工况导出位移 / 端力 / 反力幅值，标明幅值、无符号与省略原因', () => {
  const spectrum = spectrumOutcome()
  spectrum.combined[0] = 0.005
  spectrum.combined[7] = 0.003
  spectrum.amplitude.endForces.values[0] = 123
  spectrum.amplitude.endForces.values[6] = 456
  spectrum.amplitude.reactions[0] = 10
  // 结点 1 MZ（dof 5）未恢复：必须留空，不能写成 0。
  ;(spectrum.amplitude as { omittedReactionDofs?: number[] }).omittedReactionDofs = [5]
  spectrum.amplitude.omissions = [
    {
      quantity: 'reactions',
      reason: '部分支座反力自由度（如弹簧支座）未纳入逐模反力恢复',
    },
  ]
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrum },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, 'RSA-X')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  assert.deepEqual([...sections.keys()], [
    '反应谱信息',
    '方向摘要',
    '结点位移幅值（无符号）',
    '单元端力幅值（局部坐标，无符号）',
    '支座反力幅值（无符号）',
    '说明',
  ])
  assert.equal(sections.has('平衡'), false, '幅值结果不计算平衡')

  const info = sections.get('反应谱信息')?.slice(1) ?? []
  assert.ok(info.some((line) => line.includes('幅值、无符号')))
  assert.ok(info.some((line) => line.includes('独立反应谱工况')))

  const displacementRows = sections.get('结点位移幅值（无符号）')?.slice(1) ?? []
  assert.equal(displacementRows[0], '1,0,0,0,0.005,0,0,0,0,0')
  assert.equal(displacementRows[1], '2,0,0,4,0,0.003,0,0,0,0')

  const endForceRows = sections.get('单元端力幅值（局部坐标，无符号）')?.slice(1) ?? []
  assert.equal(
    endForceRows.find((line) => line.startsWith('1,frame3d,i,轴力,')),
    '1,frame3d,i,轴力,123,N,local',
  )
  assert.equal(
    endForceRows.find((line) => line.startsWith('1,frame3d,j,轴力,')),
    '1,frame3d,j,轴力,456,N,local',
  )
  assert.equal(endForceRows.length, 24)

  const reactionRows = sections.get('支座反力幅值（无符号）')?.slice(1) ?? []
  assert.equal(
    reactionRows.find((line) => line.startsWith('1,MZ,')),
    '1,MZ,,N·m,未恢复（不代表 0）',
  )
  const notes = sections.get('说明')?.slice(1) ?? []
  assert.ok(notes.some((line) => line.includes('未纳入逐模反力恢复')))
  assert.ok(notes.some((line) => line.includes('未恢复') && line.includes('不代表反力为 0')))
})

test('resultsCsv：RSA 缺端力 / 反力能力时仍给位移幅值并写明省略原因（不补 0）', () => {
  const spectrum = spectrumOutcome()
  spectrum.combined[0] = 0.005
  ;(spectrum.amplitude as { endForces?: unknown }).endForces = undefined
  ;(spectrum.amplitude as { reactions?: unknown }).reactions = undefined
  spectrum.amplitude.omissions = [
    {
      quantity: 'end-forces',
      reason: '内核未提供逐模端力恢复：不能由位移幅值反推端力幅值',
    },
    {
      quantity: 'reactions',
      reason: '内核未提供逐模支座反力恢复：不能由位移幅值反推支座反力幅值',
    },
  ]
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrum },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, 'RSA-X')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  assert.equal(
    sections.get('结点位移幅值（无符号）')?.slice(1)[0],
    '1,0,0,0,0.005,0,0,0,0,0',
  )
  assert.deepEqual(sections.get('单元端力幅值（局部坐标，无符号）'), [
    '单元,类型,端,分量,幅值,单位,基准',
  ])
  assert.deepEqual(sections.get('支座反力幅值（无符号）'), [
    '结点,分量,幅值,单位,状态',
  ])
  const notes = sections.get('说明')?.slice(1) ?? []
  assert.ok(notes.some((line) => line.includes('内核未提供逐模端力恢复')))
  assert.ok(notes.some((line) => line.includes('内核未提供逐模支座反力恢复')))
})

test('resultsCsv：结点 id 稀疏时按 model.nodes 顺序取 DOF，不按 id-1 错位', () => {
  const snapshot: StructSnapshotLike = {
    ...solvedSnapshot(),
    document: sparsePortalFrame(),
  }
  const result = resultsCsv(snapshot, '恒载')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  const displacementRows = sections.get('结点位移')?.slice(1) ?? []
  const node900 = displacementRows.find((line) => line.startsWith('900,'))
  assert.equal(node900, '900,0,0,0,0,0,0,0,0,-0.001065667')
  const node901 = displacementRows.find((line) => line.startsWith('901,'))
  assert.equal(node901, '901,0,0,4,0.3,0,0,0,0,0')
  const reactionRows = sections.get('支座反力')?.slice(1) ?? []
  const reaction900 = reactionRows.find((line) => line.startsWith('900,'))
  assert.equal(reaction900, '900,恒载,0,0,-10000,500,0,0')
})

test('resultsCsv：RSA 反力表纳入弹簧支座节点，只列实际约束自由度', () => {
  const spectrum = spectrumOutcome()
  spectrum.amplitude.reactions[24] = 7
  spectrum.amplitude.reactions[26] = 9
  const document = portalFrame()
  const snapshot: StructSnapshotLike = {
    document: {
      ...document,
      joints: document.joints.map((joint) =>
        joint.id === 5
          ? {
              ...joint,
              support: {
                preset: 'spring' as const,
                springs: [1000, 1000, 1000, 0, 0, 0] as const,
              },
            }
          : joint,
      ),
    },
    stale: false,
    run: {
      result: {
        cases: {
          'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrum },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, 'RSA-X')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const reactionRows =
    sectionsOf(result.csv).get('支座反力幅值（无符号）')?.slice(1) ?? []
  assert.ok(reactionRows.includes('5,RZ,9,N,有效'), '弹簧支座的平动自由度要列出')
  assert.equal(
    reactionRows.some((line) => /^5,M[XYZ],/.test(line)),
    false,
    '弹簧支座未约束的转动自由度不能标成"未恢复"',
  )
  assert.ok(reactionRows.some((line) => line.startsWith('1,MZ,')), '固定结点仍列全部分量')
})

test('resultsCsv：结果存在但 stale=true 时仍拒绝导出旧数值', () => {
  const result = resultsCsv({ ...solvedSnapshot(), stale: true }, '恒载')
  assert.equal(result.ok, false)
  if (!result.ok) assert.equal(result.error.code, 'result-stale')
})

test('resultsCsv：反应谱元数据缺项/非有限时返回 spectrum-incomplete', () => {
  const spectrum = spectrumOutcome()
  ;(spectrum as { dampingRatio: number }).dampingRatio = Number.NaN
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          'RSA-X': { kind: 'response-spectrum', responseSpectrum: spectrum },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, 'RSA-X')
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.error.code, 'spectrum-incomplete')
    assert.match(result.error.message, /dampingRatio/)
  }
})

test('resultsCsv：frame3d-plastic 端力从 globalEndForces 回退并保持局部 12 元组', () => {
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          非线性: {
            kind: 'nonlinear',
            displacements: zeros(PORTAL_DOF_COUNT),
            globalEndForces: {
              values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
              offsets: [0, 12],
              elementIds: [1],
              bases: ['local'],
              types: ['frame3d-plastic'],
            },
          },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, '非线性')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const endForceRows =
    sectionsOf(result.csv).get('单元端力（局部坐标）')?.slice(1) ?? []
  assert.ok(
    endForceRows.includes('1,frame3d-plastic,i,1,2,3,4,5,6,local'),
    'globalEndForces 里的 frame3d-plastic 局部段要能拆成两端六分量',
  )
})

test('resultsCsv（B3-H5）：frame3d-corotational 局部 12 元组从 globalEndForces 导出并标注变形后局部系', () => {
  const snapshot: StructSnapshotLike = {
    document: portalFrame(),
    stale: false,
    run: {
      result: {
        cases: {
          共旋非线性: {
            kind: 'nonlinear',
            displacements: zeros(PORTAL_DOF_COUNT),
            globalEndForces: {
              values: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12],
              offsets: [0, 12],
              elementIds: [1],
              bases: ['local'],
              types: ['frame3d-corotational'],
            },
          },
        },
      },
    },
  }
  const result = resultsCsv(snapshot, '共旋非线性')
  assert.equal(result.ok, true)
  if (!result.ok) return
  const sections = sectionsOf(result.csv)
  const endForceRows = sections.get('单元端力（局部坐标）')?.slice(1) ?? []
  assert.deepEqual(endForceRows, [
    '1,frame3d-corotational,i,1,2,3,4,5,6,local',
    '1,frame3d-corotational,j,7,8,9,10,11,12,local',
  ])
  const notes = sections.get('说明')?.slice(1) ?? []
  assert.ok(
    notes.some((line) => line.includes('frame3d-corotational') && line.includes('变形后局部坐标系')),
    '共旋单元 CSV 导出应在说明中标注变形后局部坐标系',
  )
})

test('modelCsv：温度 / 应变 ignored 荷载导出 ignored 标记，不静默消失', () => {
  const base = portalFrame()
  const memberId = base.members[0]?.id ?? 1
  const ignoredPattern: ProjectDocumentV8['patterns'][number] = {
    id: 999,
    name: '忽略荷载',
    kind: 'temperature',
    loads: [
      { kind: 'temperature', member: memberId, dtUniform: 20, alpha: 1.2e-5, ignored: true },
      { kind: 'strain', member: memberId, eps0: -1e-4, ignored: true },
    ],
  }
  const document = { ...base, patterns: [...base.patterns, ignoredPattern] }
  const rows = sectionsOf(modelCsv(document)).get('荷载') ?? []
  assert.ok(
    rows.includes(`忽略荷载,${memberId},温度荷载,ignored,true,—`),
    '温度忽略标记应出现在荷载表',
  )
  assert.ok(
    rows.includes(`忽略荷载,${memberId},应变荷载,ignored,true,—`),
    '应变忽略标记应出现在荷载表',
  )
  assert.ok(rows.some((row) => row.startsWith(`忽略荷载,${memberId},温度荷载,dtUniform,`)))
  assert.ok(rows.some((row) => row.startsWith(`忽略荷载,${memberId},应变荷载,eps0,`)))
})

/** 最小 CSV 行解析器：只为断言"转义后列数不变"，不追求通用。 */
function splitCsvLine(line: string): string[] {
  const fields: string[] = []
  let field = ''
  let quoted = false
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index]
    if (quoted) {
      if (char === '"' && line[index + 1] === '"') {
        field += '"'
        index += 1
      } else if (char === '"') {
        quoted = false
      } else {
        field += char
      }
    } else if (char === '"') {
      quoted = true
    } else if (char === ',') {
      fields.push(field)
      field = ''
    } else {
      field += char
    }
  }
  fields.push(field)
  return fields
}
