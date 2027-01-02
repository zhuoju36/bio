/** 工程量插件服务端测试夹具（只用于 *.test.ts，不进入运行时）。 */
import { newGuid } from '@building-in-one/bio-sdk'
import { CONVENTIONS, documentV8FromCoordinates } from '@building-in-one/bio-struct-analysis'
import type {
  DocumentMemberV8,
  DocumentV8CoordinateSource,
  FrameSection,
  GroupV7,
  Joint,
  ProjectDocumentV8,
  SectionPart,
  StructMaterial,
} from '@building-in-one/bio-struct-analysis'

export const NOW = '2027-01-02T00:00:00.000Z'

function blankDoc(): ProjectDocumentV8 {
  const source: DocumentV8CoordinateSource = {
    guid: newGuid(),
    name: '工程量 HTTP / 工具测试',
    units: 'SI',
    conventions: CONVENTIONS,
    specializations: [],
    codes: [],
    nextId: 100,
    frameSections: [],
    surfaceSections: [],
    solidSections: [],
    cableSections: [],
    materials: [],
    members: [],
    groups: [],
    patterns: [],
    loadCases: [],
    loadCombinations: [],
    analysisConfig: {
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
  }
  return documentV8FromCoordinates(source).document
}

function joint(id: number, x: number, y: number, z: number): Joint {
  return { id, coords: [x, y, z] }
}

function material(id: string, name: string, kind: StructMaterial['kind'], density: number): StructMaterial {
  return { id, name, kind, elastic: { E: 30_000_000, nu: 0.2, density } }
}

function rectPart(id: string, materialId: string, width: number, height: number): SectionPart {
  return { id, role: 'concrete', materialId, shape: 'rect', width, height }
}

function frameSection(
  id: string,
  name: string,
  parts: readonly SectionPart[],
  kind: FrameSection['kind'] = 'uniform',
): FrameSection {
  return {
    id,
    name,
    family: 'frame',
    kind,
    parts,
    ...(kind === 'composite' ? { composite: { type: 'SRC' as const } } : {}),
  }
}

function member(
  id: number,
  kind: DocumentMemberV8['kind'],
  joints: readonly number[],
  extra: Partial<Omit<DocumentMemberV8, 'id' | 'kind' | 'joints'>> = {},
): DocumentMemberV8 {
  return { id, kind, joints, ...extra }
}

function group(id: number, name: string): GroupV7 {
  return { id, kind: 'zone', name, membership: 'explicit', attributes: {} }
}

export function fixtureDoc(): ProjectDocumentV8 {
  const concrete = material('mat-c', 'C30 混凝土', 'concrete', 25)
  const steel = material('mat-s', 'Q355 钢材', 'steel', 78.5)
  const rect = frameSection('sec-rect', '矩形 400×600', [rectPart('p1', concrete.id, 0.4, 0.6)])
  const tube = frameSection('sec-tube', '圆管 200×10', [
    {
      id: 'p1',
      role: 'steel',
      materialId: steel.id,
      shape: 'circle-tube',
      outer: 0.2,
      thickness: 0.01,
    },
  ])
  const composite = frameSection(
    'sec-composite',
    '组合截面',
    [rectPart('p-c', concrete.id, 0.4, 0.4), rectPart('p-s', steel.id, 0.1, 0.1)],
    'composite',
  )
  const joints: Joint[] = [
    joint(1, 0, 0, 0),
    joint(2, 5, 0, 0),
    joint(3, 0, 2, 0),
    joint(4, 2, 2, 0),
    joint(5, 0, 4, 0),
    joint(6, 2, 4, 0),
    joint(7, 0, 6, 0),
    joint(8, 3, 6, 0),
  ]
  const members: DocumentMemberV8[] = [
    member(1, 'frame', [1, 2], { sectionId: rect.id, groupIds: [1] }),
    member(2, 'frame', [3, 4], { sectionId: tube.id, groupIds: [1] }),
    member(3, 'frame', [5, 6], { sectionId: composite.id, groupIds: [2] }),
    member(4, 'frame', [7, 8], { sectionId: 'sec-missing', groupIds: [1] }),
  ]
  const base = blankDoc()
  return {
    ...base,
    joints,
    members,
    groups: [group(1, '首层'), group(2, '二层')],
    materials: [concrete, steel],
    frameSections: [rect, tube, composite],
    nextJointId: 9,
    nextId: 5,
  }
}
