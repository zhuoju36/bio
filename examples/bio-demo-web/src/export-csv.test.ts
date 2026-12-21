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
