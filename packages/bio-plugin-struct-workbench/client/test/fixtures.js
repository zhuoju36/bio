/**
 * 测试夹具：一份**刻意覆盖决策点**的文档与结果。
 *
 * 覆盖：两个楼层（乱序写入，验证排序）、按标高能归层的柱/梁、
 * 落在所有楼层带之外的构件（验证"未分组"）、样式被多个工况复用、
 * 组合引用工况、dofs=6 的平动/转动分量。
 *
 * 数值都取工程上可读的量级，测试里同时断言**显示字符串**——
 * 只断言"渲染成功"测不出单位换算错 1000 倍。
 */

export const MATERIAL_C30 = {
  id: 20,
  name: 'C30',
  kind: 'concrete',
  E: 3e10,
  nu: 0.2,
  density: 2500,
  alphaT: 1e-5,
}

export const SECTION_RECT = {
  id: 10,
  name: 'KL-1 300×600',
  shape: 'rect',
  params: { b: 0.3, h: 0.6 },
  origin: { kind: 'manual', note: '结构平面图' },
}

export const SECTION_LIBRARY = {
  id: 11,
  name: 'HW300×300',
  shape: 'H',
  params: { h: 0.3, b: 0.3, tw: 0.01, tf: 0.015 },
  origin: {
    kind: 'library',
    libraryId: 'gb-cn',
    libraryVersion: '2024-11',
    entryId: 'HW300x300',
  },
}

/**
 * 测试夹具的 **v6 形状 → v8 定义适配**（与 P1-E `struct-v8.ts` 同一套映射）。
 *
 * 客户端面板已经按 v8 读文档（材料对象 + 截面 parts、构件只有 sectionId 字符串），
 * 但大量测试仍用"v6 形状 + joints"的顺手写法。这里在夹具边界做一次显式换算，
 * 测试作者不用每个用例手写 parts；**产品代码不依赖本函数**。
 */
function v8MaterialOf(material) {
  const E = typeof material.E === 'number' ? material.E : 3e10
  const density = typeof material.density === 'number' ? material.density : 2500
  const design = {}
  if (typeof material.fy === 'number') design.fy = material.fy / 1000
  return {
    id: `mat-${String(material.id)}`,
    name: String(material.name ?? `材料 ${String(material.id)}`),
    kind: material.kind === 'steel' || material.kind === 'rebar' || material.kind === 'aluminum' || material.kind === 'timber' || material.kind === 'other'
      ? material.kind
      : 'concrete',
    ...(typeof material.grade === 'string' ? { grade: material.grade } : {}),
    elastic: {
      // v8：E kPa、density kN/m³、alpha 1/℃。
      E: E / 1000,
      nu: typeof material.nu === 'number' ? material.nu : 0.2,
      density: (density * 9.80665) / 1000,
      ...(typeof material.alphaT === 'number' ? { alpha: material.alphaT } : {}),
    },
    ...(Object.keys(design).length === 0 ? {} : { design }),
    ...(material.origin === undefined ? {} : { origin: material.origin }),
  }
}

/** v6 shape + params → v8 part（不支持的形状返回 undefined，由调用方跳过）。 */
function v8PartOf(shape, params, materialId, role) {
  const p = params ?? {}
  const base = { id: 'part-1', role, materialId }
  switch (shape) {
    case 'rect':
      return { ...base, shape: 'rect', width: p.b, height: p.h }
    case 'circle':
      return { ...base, shape: 'circle', diameter: p.d }
    case 'ring':
      return { ...base, shape: 'circle-tube', outer: p.d, thickness: p.t }
    case 'box':
      return { ...base, shape: 'box', width: p.b, height: p.h, wallThickness: p.t }
    case 'h':
    case 'H':
      return {
        ...base,
        shape: 'I',
        height: p.h,
        flangeWidth: p.b,
        webThickness: p.tw,
        flangeThickness: p.tf,
        // v10：下翼缘显式必填；旧 v6 形状没有 bb/tb 时按等翼缘补齐。
        bottomFlangeWidth: p.bb ?? p.b,
        bottomFlangeThickness: p.tb ?? p.tf,
      }
    case 'tee':
      return {
        ...base,
        shape: 'tee',
        height: p.h,
        flangeWidth: p.bf,
        webThickness: p.tw,
        flangeThickness: p.tf,
      }
    case 'channel':
      return {
        ...base,
        shape: 'channel',
        height: p.h,
        flangeWidth: p.b,
        webThickness: p.tw,
        flangeThickness: p.tf,
      }
    case 'angle':
      return { ...base, shape: 'angle', legA: p.a, legB: p.b, thickness: p.t }
    case 'zed':
      return {
        ...base,
        shape: 'zed',
        height: p.h,
        flangeWidth: p.b,
        webThickness: p.tw,
        flangeThickness: p.tf,
      }
    default:
      return undefined
  }
}

/**
 * 测试内的 **v6 → v7 夹具构造器**（直接构造 v7，不依赖迁移函数）。
 *
 * 为什么不 import 产品里的坐标形状构造器：那是产品代码（带报告 / 容差合并规则），
 * 测试夹具若依赖它，"构造改了行为"与"面板读了错的形状"会一起红，定位不了。
 * 这里只做测试需要的最小换算：坐标按首次出现顺序发 joint id（与迁移同序），
 * 构件只留 `joints`，支座 / 结点荷载 / 编组 / 刚性连接换成 id 引用。
 *
 * @param {object} v6 仍按旧形状写的夹具文档
 * @returns {object} v7 文档
 */
export function v7Fixture(v6) {
  const joints = []
  const jointByKey = new Map()
  const jointOf = (point) => {
    if (!Array.isArray(point) || point.length !== 3) {
      throw new Error(`测试夹具：无法读成三维点（${JSON.stringify(point)}）`)
    }
    const key = point.map((value) => Math.round(value / 1e-6)).join(',')
    const existing = jointByKey.get(key)
    if (existing !== undefined) return existing
    const id = joints.length + 1
    jointByKey.set(key, id)
    joints.push({ id, coords: [point[0], point[1], point[2]] })
    return id
  }
  const memberById = new Map()
  const members = []
  for (const member of Array.isArray(v6.members) ? v6.members : []) {
    const geometry =
      member.kind === 'surface'
        ? member.corners
        : member.kind === 'solid'
          ? member.vertices
          : member.points
    const ids = (Array.isArray(geometry) ? geometry : []).map(jointOf)
    const { points: _points, corners: _corners, vertices: _vertices, ...rest } = member
    void _points
    void _corners
    void _vertices
    const next = { ...rest, joints: ids }
    members.push(next)
    if (Number.isInteger(member.id)) memberById.set(member.id, next)
  }
  for (const link of Array.isArray(v6.links) ? v6.links : []) {
    const ids = (Array.isArray(link.positions) ? link.positions : []).map(jointOf)
    const { positions: _positions, ...rest } = link
    void _positions
    const next = { ...rest, kind: 'link', joints: ids }
    members.push(next)
    if (Number.isInteger(link.id)) memberById.set(link.id, next)
  }
  /**
   * 构件端部（v6 锚点口径）→ joint id；引用不到时返回 `undefined`。
   *
   * 测试常常只覆盖一部分 `members`（例如"空文档"用例），而父夹具里的
   * 荷载 / 支座仍指向被覆盖掉的构件。这种输入本来就不是合法 v7 文档；测试
   * 夹具按"该条引用丢掉"处理（不猜一个 joint），不因为夹具不完整而让整份
   * 文档构造失败。
   */
  const anchorJoint = (memberId, end) => {
    const member = memberById.get(memberId)
    if (member === undefined) return undefined
    const ids = member.joints
    return member.kind === 'surface'
      ? ids[end === 'j' ? 2 : 0]
      : ids[end === 'j' ? ids.length - 1 : 0]
  }
  /**
   * v6 支座 → **结点属性**（ADR-0057）：`support` 挂到目标 joint 上，
   * `axes` 上移成该 joint 的 `csys`。文档里不再有 `supports[]`。
   * 同一 joint 出现多条（v6 允许的重复锚点）时取第一条并在夹具里忽略其余：
   * 夹具只构造"合法 v7 形状"，重复约束由专门的用例构造。
   */
  const jointById = new Map(joints.map((joint) => [joint.id, joint]))
  for (const support of Array.isArray(v6.supports) ? v6.supports : []) {
    const jointId = anchorJoint(support?.target?.member, support?.target?.end)
    if (jointId === undefined) continue
    const joint = jointById.get(jointId)
    if (joint === undefined || joint.support !== undefined) continue
    const { target: _target, axes, ...rest } = support
    void _target
    joint.support = rest
    if (axes !== undefined && joint.csys === undefined) joint.csys = axes
  }
  const patterns = (Array.isArray(v6.patterns) ? v6.patterns : []).map((pattern) => ({
    ...pattern,
    loads: (Array.isArray(pattern.loads) ? pattern.loads : [])
      .map((load) => {
        if (load?.kind === 'nodal' || load?.kind === 'displacement') {
          const { member, end, ...rest } = load
          const joint = anchorJoint(member, end)
          return joint === undefined ? undefined : { ...rest, joint }
        }
        return load
      })
      .filter((load) => load !== undefined),
  }))
  const groups = (Array.isArray(v6.groups) ? v6.groups : []).map((group) => {
    const { nodeRefs, ...rest } = group
    const jointIds = (Array.isArray(nodeRefs) ? nodeRefs : []).map(jointOf)
    return { ...rest, ...(jointIds.length === 0 ? {} : { jointIds }) }
  })
  const rigidLinks = (Array.isArray(v6.rigidLinks) ? v6.rigidLinks : []).map((link) => {
    const { positions, ...rest } = link
    const master = jointOf(positions?.[0])
    const slave = jointOf(positions?.[1])
    return { ...rest, master, slave }
  })
  // 孤立节点：没有构件引用，最后追加（与迁移一致，派生不建结点）。
  for (const point of Array.isArray(v6.isolatedNodes) ? v6.isolatedNodes : []) jointOf(point)
  const {
    links: _links,
    isolatedNodes: _isolated,
    nextJointId: _nextJointId,
    ...rest
  } = v6
  void _links
  void _isolated
  void _nextJointId
  // v6 形状的定义 / 构件引用 → v8（材料对象 + 截面 parts + member.sectionId）。
  const legacyMaterials = Array.isArray(rest.materials) ? rest.materials : []
  const materials = legacyMaterials.map(v8MaterialOf)
  const materialKindById = new Map(
    legacyMaterials.map((material) => [material.id, material.kind]),
  )
  const materialForSection = (sectionId) => {
    for (const member of Array.isArray(v6.members) ? v6.members : []) {
      if (member?.sectionId === sectionId && member?.materialId !== undefined) {
        return v8MaterialOf(legacyMaterials.find((material) => material.id === member.materialId) ?? { id: member.materialId })
      }
    }
    return materials[0]
  }
  const toMaterialId = (legacyId) =>
    legacyMaterials.some((material) => material.id === legacyId) ? `mat-${String(legacyId)}` : undefined
  const roleOfMaterial = (legacyId) => {
    const kind = materialKindById.get(legacyId)
    return kind === 'steel' ? 'steel' : kind === 'rebar' ? 'rebar' : kind === 'concrete' ? 'concrete' : 'other'
  }
  const frameSections = []
  const surfaceSections = []
  const solidSections = []
  const sectionIdByLegacy = new Map()
  for (const section of Array.isArray(rest.frameSections) ? rest.frameSections : []) {
    const material = materialForSection(section.id)
    const part = v8PartOf(
      section.shape,
      section.params,
      material.id,
      roleOfMaterial(legacyMaterials.find((item) => `mat-${String(item.id)}` === material.id)?.id),
    )
    if (part === undefined) continue
    const next = {
      id: `sec-${String(section.id)}`,
      name: String(section.name ?? ''),
      family: 'frame',
      kind: 'uniform',
      parts: [part],
      ...(section.origin === undefined ? {} : { origin: section.origin }),
    }
    frameSections.push(next)
    sectionIdByLegacy.set(section.id, next.id)
  }
  for (const section of Array.isArray(rest.surfaceSections) ? rest.surfaceSections : []) {
    const material = materialForSection(section.id)
    const thickness = Number(section?.params?.thickness)
    if (!Number.isFinite(thickness) || thickness <= 0) continue
    const next = {
      id: `sec-${String(section.id)}`,
      name: String(section.name ?? ''),
      family: 'surface',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: roleOfMaterial(legacyMaterials.find((item) => `mat-${String(item.id)}` === material.id)?.id),
          materialId: material.id,
          shape: 'rect',
          width: thickness,
          height: thickness,
        },
      ],
      thickness,
    }
    surfaceSections.push(next)
    sectionIdByLegacy.set(section.id, next.id)
  }
  const solidSectionByMaterial = new Map()
  const v8Members = members.map((member) => {
    const next = { ...member }
    if (typeof member?.sectionId === 'number') {
      const mapped = sectionIdByLegacy.get(member.sectionId)
      if (mapped !== undefined) next.sectionId = mapped
      else delete next.sectionId
    }
    if (typeof member?.materialId === 'number') {
      if (member.kind === 'solid') {
        let solid = solidSectionByMaterial.get(member.materialId)
        if (solid === undefined) {
          const materialId = toMaterialId(member.materialId) ?? materials[0]?.id ?? 'mat-1'
          const solidMaterialName =
            legacyMaterials.find((item) => `mat-${String(item.id)}` === materialId)?.name ?? materialId
          solid = {
            id: `sec-${String(member.materialId)}`,
            name: `体块 ${String(solidMaterialName)}`,
            family: 'solid',
            materialId,
          }
          solidSectionByMaterial.set(member.materialId, solid)
          solidSections.push(solid)
        }
        next.sectionId = solid.id
      }
      delete next.materialId
    }
    return next
  })
  return {
    ...rest,
    formatVersion: 8,
    nextJointId: joints.length + 1,
    joints,
    members: v8Members,
    materials,
    frameSections,
    surfaceSections,
    solidSections,
    patterns,
    groups,
    ...(rigidLinks.length === 0 ? {} : { rigidLinks }),
  }
}

/** 一份两层的演示文档（v7：joints 一等实体）。 */
export function sampleDocument(overrides = {}) {
  return v7Fixture(sampleDocumentV6(overrides))
}

/** 旧形状的原始夹具（只给 {@link v7Fixture} 与需要 v6 形状的用例用）。 */
export function sampleDocumentV6(overrides = {}) {
  return {
    formatVersion: 2,
    guid: 'test-guid',
    name: '两层框架',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: ['multistory'],
    codes: ['GB50011'],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
      {
        id: 2,
        kind: 'frame',
        name: 'C2',
        sectionId: 10,
        materialId: 20,
        points: [
          [6, 0, 0],
          [6, 0, 4],
        ],
      },
      {
        id: 3,
        kind: 'frame',
        name: 'B1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 4],
          [6, 0, 4],
        ],
      },
      {
        id: 4,
        kind: 'frame',
        name: 'B2 悬空',
        sectionId: 11,
        materialId: 20,
        points: [
          [0, 0, 9],
          [6, 0, 9],
        ],
      },
    ],
    frameSections: [SECTION_RECT, SECTION_LIBRARY],
    materials: [MATERIAL_C30],
    groups: [
      // 通用分组的夹具：`kind` 与 `attributes` 由声明它的特化解释，通用层只当容器。
      // 刻意把 order=2 写在前面：排序错误的实现会让它排到 order=1 之前。
      { id: 30, kind: 'zone', name: '北区', order: 2, attributes: { note: 'B' } },
      { id: 31, kind: 'zone', name: '南区', order: 1, attributes: {} },
    ],
    supports: [],
    patterns: [
      {
        id: 40,
        name: '恒载样式',
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: [{ kind: 'nodal', member: 3, end: 'i', components: { fz: -60000 } }],
      },
      {
        id: 41,
        name: '风载样式',
        kind: 'wind',
        loads: [{ kind: 'nodal', member: 1, end: 'j', components: { fx: 30000 } }],
      },
    ],
    loadCases: [
      { id: 50, name: '恒载', patterns: [{ patternId: 40, factor: 1 }] },
      { id: 51, name: '风载', patterns: [{ patternId: 41, factor: 1 }] },
      {
        id: 52,
        name: '恒载+风载',
        patterns: [
          { patternId: 40, factor: 1 },
          { patternId: 41, factor: 0.6 },
        ],
      },
    ],
    loadCombinations: [
      {
        id: 60,
        name: '基本组合',
        kind: 'fundamental',
        factors: [
          { caseId: 50, factor: 1.2 },
          { caseId: 51, factor: 1.4 },
        ],
      },
      {
        id: 61,
        name: '标准组合',
        kind: 'characteristic',
        factors: [
          { caseId: 50, factor: 1 },
          { caseId: 52, factor: 0.8 },
        ],
      },
    ],
    analysisConfig: {
      type: 'linear',
      discretization: {},
      assumptions: { rigidDiaphragm: false, planeSection: true, slabInplaneStiffness: false },
    },
    ...overrides,
  }
}

/** 24 个数的扁平数组（4 结点 × 6 自由度），按分量下标赋值。 */
function flat(values) {
  const array = new Array(24).fill(0)
  for (const [index, value] of Object.entries(values)) array[Number(index)] = value
  return array
}

/**
 * 一次成功的求解结果。
 *
 * 恒载：平动最大 |uz| = 7.5e-5 m（0.075 mm，分量 2），
 *       转动最大 |rz| = 7.6e-4 rad（分量 5）；
 * 风载：平动最大 |ux| = 0.0021 m（2.1 mm，分量 0），
 *       转动最大 |rz| = 1.2e-3 rad（分量 5）。
 */
export function sampleRun(overrides = {}) {
  return {
    solverId: 'femrs',
    inputHash: 'hash-abc',
    dofs: 6,
    derivedFingerprint: 'rules/1',
    result: {
      cases: {
        恒载: {
          kind: 'static',
          displacements: flat({ 2: -7.5e-5, 5: 7.6e-4 }),
          reactions: flat({ 2: 90000, 5: 12000 }),
        },
        风载: {
          kind: 'static',
          displacements: flat({ 0: 0.0021, 5: 1.2e-3 }),
          reactions: flat({ 0: 30000, 4: 6000 }),
        },
      },
      combinations: {},
      provenance: {
        solverId: 'femrs',
        solverVersion: '0.1.0',
        inputHash: 'hash-abc',
        elementTypes: ['frame3d'],
        timestamp: '2026-11-20T12:00:00.000Z',
      },
    },
    elapsedMs: 12,
    ranAt: '2026-11-20T12:00:00.000Z',
    ...overrides,
  }
}

/** 三条判据：一条通过、一条不通过、一条跳过（覆盖三态与 target 名称）。 */
export function sampleChecks() {
  return [
    {
      checkId: 'gb50011-2010.5.5.1',
      verdict: 'pass',
      criterion: '框架结构层间位移角 ≤ 1/550',
      demand: 0.0008,
      capacity: 0.0018181818,
      unit: 'rad',
      target: { kind: 'group', id: 31 },
      caseName: '恒载',
      inputs: { inputHash: 'hash-abc' },
      codeVersion: 'GB 50011-2010（2016 修订版）',
    },
    {
      checkId: 'gb50011-2010.5.5.1',
      verdict: 'fail',
      criterion: '框架结构层间位移角 ≤ 1/550',
      demand: 0.0032,
      capacity: 0.0018181818,
      unit: 'rad',
      target: { kind: 'group', id: 30 },
      caseName: '风载',
      inputs: { inputHash: 'hash-abc' },
      codeVersion: 'GB 50011-2010（2016 修订版）',
    },
    {
      checkId: 'gb50011-2010.5.5.1',
      verdict: 'skipped',
      criterion: '框架结构层间位移角 ≤ 1/550',
      skipReason: '缺少指标提供者 storey.drift-ratio，请装配 bio-plugin-multistory',
      target: { kind: 'group', id: 31 },
      caseName: '基本组合',
      inputs: { inputHash: 'hash-abc' },
      codeVersion: 'GB 50011-2010（2016 修订版）',
    },
  ]
}

/** 已登记的一条验算规格（用来区分"没装规范插件"与"全部跳过"）。 */
export function sampleSpecs() {
  return [
    {
      id: 'gb50011-2010.5.5.1',
      label: '多高层层间位移角限值',
      code: 'GB 50011-2010',
      codeVersion: 'GB 50011-2010（2016 修订版）',
      requiresMetrics: ['storey.drift-ratio'],
    },
  ]
}

/**
 * 可变的替身数据源：模拟宿主桥接的 `ctx.structAnalysis` + 两条事件订阅。
 *
 * 测试通过 `emit()` 走**真实的事件处理路径**（store.connect 里注册的监听器），
 * 而不是直接调用 store 的内部方法——否则"订阅事件"这件事根本没被测到。
 */
export function createFakeSource(options = {}) {
  let document = options.document ?? null
  let run = options.run
  let stale = options.stale === true
  let checks = options.checks
  let checkSpecs = options.checkSpecs
  let checksError = options.checksError ?? null
  let shouldThrowOnChecks = options.throwOnChecks === true
  let documentIssues = options.documentIssues
  let memberToElements = options.memberToElements
  // 定义使用计数快照（`GET /api/struct/definitions` 的 usage）。只有显式
  // 提供 `definitions:true` / `usage` 时才挂 `definitions()`——默认不挂，
  // 这样既有用例仍是"宿主没升级定义端点"的形状。
  let usage = options.usage
  const handlers = new Map()

  return {
    document: () => document,
    ...(options.definitions === true || options.usage !== undefined
      ? {
          async definitions() {
            return {
              ok: true,
              definitions: {
                materials: Array.isArray(document?.materials) ? document.materials : [],
                frameSections: Array.isArray(document?.frameSections) ? document.frameSections : [],
                surfaceSections: Array.isArray(document?.surfaceSections)
                  ? document.surfaceSections
                  : [],
                usage: usage ?? { materials: {}, frameSections: {}, surfaceSections: {} },
              },
            }
          },
        }
      : {}),
    result: () => run,
    get stale() {
      return stale
    },
    checkSpecs: () => checkSpecs,
    documentIssues: () => documentIssues,
    memberToElements: () => memberToElements,
    runChecks: () => {
      if (shouldThrowOnChecks) throw new Error(checksError ?? '验算执行失败')
      return checks ?? []
    },
    setDocumentIssues(next) {
      documentIssues = next
    },
    setMemberToElements(next) {
      memberToElements = next
    },
    setUsage(next) {
      usage = next
    },
    on(event, handler) {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return () => {
        const current = handlers.get(event) ?? []
        handlers.set(
          event,
          current.filter((item) => item !== handler),
        )
      }
    },
    emit(event, payload) {
      for (const handler of [...(handlers.get(event) ?? [])]) handler(payload)
    },
    listenerCount(event) {
      return (handlers.get(event) ?? []).length
    },
    setDocument(next) {
      document = next
    },
    setResult(nextRun, nextStale = false) {
      run = nextRun
      stale = nextStale
    },
    setChecks(nextChecks, nextSpecs, nextError = null) {
      checks = nextChecks
      checkSpecs = nextSpecs
      checksError = nextError
    },
    setThrowOnChecks(value) {
      shouldThrowOnChecks = value
    },
  }
}

/** 三段施工阶段（ADR-0022：每阶段只写增量激活）。 */
export function sampleStages() {
  return [
    { id: 70, name: '柱施工', activates: [1, 2], loads: [] },
    { id: 71, name: '梁施工', activates: [3], loads: [] },
    { id: 72, name: '悬空梁安装', activates: [4], loads: [] },
  ]
}

/** 带施工阶段的文档：阶段 1 激活两根柱、阶段 2 激活梁 3、阶段 3 激活梁 4。 */
export function sampleDocumentWithStages(overrides = {}) {
  return sampleDocument({ documentStages: sampleStages(), ...overrides })
}

/**
 * 文档校验问题（`/api/struct/state` 的 issues）。
 *
 * 覆盖两种级别与两种可关联对象（构件 / 截面），以及一条没有可关联对象的问题。
 */
export function sampleIssues() {
  return [
    {
      code: 'member-corners-missing',
      severity: 'error',
      subject: 4,
      message: '构件 4（beam）派生为 shell4 的角点缺失；请补 corners 或改 behavior。',
    },
    {
      code: 'member-corners-non-planar',
      severity: 'warning',
      subject: 1,
      message: '构件 1 的四个 corners 不共面（容差内可接受，翘曲会被抹平）。',
    },
    {
      code: 'section-params-missing',
      severity: 'error',
      subject: 10,
      message: '截面 10 缺少必需参数 h；请补上尺寸（米）。',
    },
    {
      code: 'analysis-rigid-diaphragm',
      severity: 'warning',
      message: '刚性楼板假定未启用；层间变形按柔性楼板计算。',
    },
  ]
}

/**
 * 逐单元端力表（`localEndForces` 的 JSON 形状：数组而不是 TypedArray）。
 *
 * 单元 101/102 属柱、103/104 属梁；每个单元是 12 元组局部坐标：
 * `[N_i, Vy_i, Vz_i, T_i, My_i, Mz_i, N_j, …]`。
 */
export function sampleEndForces() {
  const column = [-90000, 17900, 0, 0, 0, 48190, 90000, -17900, 0, 0, 0, -48190]
  const column2 = [-90000, -17900, 0, 0, 0, -48190, 90000, 17900, 0, 0, 0, 48190]
  const beam = [-12400, 15000, 0, 0, 0, 33750, 12400, -15000, 0, 0, 0, -33750]
  const beam2 = [-12400, -15000, 0, 0, 0, -33750, 12400, 15000, 0, 0, 0, 33750]
  return {
    values: [...column, ...column2, ...beam, ...beam2],
    offsets: [0, 12, 24, 36, 48],
    elementIds: [101, 102, 103, 104],
    bases: ['local', 'local', 'local', 'local'],
    types: ['frame3d', 'frame3d', 'frame3d', 'frame3d'],
  }
}

/** 构件 → 派生单元映射（宿主桥接的 `memberToElements`）。 */
export function sampleMemberToElements() {
  return new Map([
    [1, [101]],
    [2, [102]],
    [3, [103]],
    [4, [104]],
  ])
}

/** 带端力的求解结果：构件表/结果表的内力列需要它。 */
export function sampleRunWithEndForces(overrides = {}) {
  const base = sampleRun()
  const cases = {}
  for (const [name, caseResult] of Object.entries(base.result.cases)) {
    cases[name] = { ...caseResult, localEndForces: sampleEndForces() }
  }
  return { ...base, result: { ...base.result, cases }, ...overrides }
}

/** 消息表用的固定事件序列（时间戳固定，断言不依赖运行时刻）。 */
export function sampleEvents() {
  return [
    { event: 'struct/document-changed', at: Date.UTC(2026, 10, 20, 4, 0, 0), invalidatedCount: 2 },
    { event: 'struct/result-changed', at: Date.UTC(2026, 10, 20, 4, 1, 30) },
  ]
}

/**
 * 造一份"10 万构件"量级的文档（只造 id/kind/name，points 为空）。
 *
 * 为什么 points 为空：树测试要走 `deriveNodes`，每根构件两个控制点会在
 * 10 万构件上派生 20 万个结点——那是**数据侧**成本，会掩盖本任务要测的
 * DOM 侧成本。构件表/树的虚拟化只关心 `members.length` 与行内容。
 */
export function sampleLargeDocument(count = 100000, overrides = {}) {
  const members = new Array(count)
  for (let index = 0; index < count; index += 1) {
    const id = index + 1
    members[index] = {
      id,
      kind: index % 2 === 0 ? 'frame' : 'frame',
      name: `M${id}`,
      sectionId: 10,
      materialId: 20,
      points: [],
    }
  }
  return sampleDocument({ members, ...overrides })
}

/**
 * 一份 **v4** 文档（工况自带类型 / spec，按名字引用样式与工况）。
 *
 * `sampleDocument` 是 v2/v3 形状的夹具（`loadCases[].patterns[]` + 数字 id），
 * 留给既有面板测试；P3 的工况对话框 / 组合对话框 / 工况树只认 v4，所以单独一份。
 * 三条工况 + 两条组合覆盖了决策点：
 *
 *  - `恒载` / `风载`：线性静力，各引用一个样式；
 *  - `模态`：自带 `spec.numModes`，用来测类型参数随类型切换；
 *  - `基本组合`：`envelope` + 规范类别 `fundamental`（有 category）；
 *  - `标准组合`：`linear-add` + `characteristic`（用来测 linear-add 的跨类型规则）。
 */
export function v4Document(overrides = {}) {
  return {
    formatVersion: 4,
    guid: 'v4-test-guid',
    name: 'P3 工况树夹具',
    units: 'SI',
    conventions: 'bio/v1',
    specializations: [],
    codes: [],
    nextId: 100,
    members: [
      {
        id: 1,
        kind: 'frame',
        name: 'C1',
        sectionId: 10,
        materialId: 20,
        points: [
          [0, 0, 0],
          [0, 0, 4],
        ],
      },
    ],
    frameSections: [SECTION_RECT],
    materials: [MATERIAL_C30],
    groups: [],
    supports: [],
    patterns: [
      { id: 40, name: '恒载样式', kind: 'dead', selfWeightMultiplier: 0, loads: [] },
      { id: 41, name: '风载样式', kind: 'wind', loads: [] },
    ],
    loadCases: [
      {
        name: '恒载',
        type: 'linear-static',
        loads: [{ pattern: '恒载样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
      {
        name: '风载',
        type: 'linear-static',
        loads: [{ pattern: '风载样式', factor: 1 }],
        spec: { type: 'linear-static' },
      },
      {
        name: '模态',
        type: 'modal',
        spec: { type: 'modal', numModes: 6, massSource: 'dead', method: 'eigen' },
      },
    ],
    loadCombinations: [
      {
        name: '基本组合',
        kind: 'envelope',
        category: 'fundamental',
        factors: { 恒载: 1.2, 风载: 1.4 },
      },
      {
        name: '标准组合',
        kind: 'linear-add',
        category: 'characteristic',
        factors: { 恒载: 1, 风载: 1 },
      },
    ],
    analysisConfig: {
      discretization: {},
      assumptions: {
        rigidDiaphragm: false,
        planeSection: true,
        slabInplaneStiffness: false,
      },
    },
    ...overrides,
  }
}

/** 一次求解结果（v4：有状态表与问题表，供工况树 / 结果选择器用）。 */
export function v4Run(overrides = {}) {
  return {
    solverId: 'femrs',
    inputHash: 'hash-v4',
    dofs: 6,
    result: {
      cases: {
        恒载: { kind: 'static', displacements: [0], reactions: [0] },
        风载: { kind: 'static', displacements: [0], reactions: [0] },
      },
      combinations: {
        基本组合: { displacements: [0], reactions: [0] },
      },
      statuses: {
        恒载: 'finished',
        风载: 'finished',
        模态: 'could-not-start',
      },
      problems: {
        模态: {
          status: 'could-not-start',
          code: 'predecessor-not-finished',
          message: '模态工况的前置没有完成（测试夹具）。',
        },
      },
    },
    ...overrides,
  }
}

/* ───────────────── ADR-0075：反应谱（正幅值）与组合包络 ───────────────── */

/** 反应谱端力幅值表：局部 12 元组，值全部为正幅值（bases/types 与静力同口径）。 */
export function sampleAmplitudeEndForces() {
  return {
    values: [100e3, 20e3, 0, 0, 30e3, 40e3, 90e3, 15e3, 0, 0, 25e3, 35e3],
    offsets: [0, 12],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
}

/** 一条反应谱工况结果（`cases[name].responseSpectrum`）。 */
export function sampleResponseSpectrumCase(overrides = {}) {
  return {
    method: 'SRSS',
    dampingRatio: 0.05,
    modesUsed: 3,
    massRatioByDir: [0.92, 0.88, 0.1],
    targetMassRatio: 0.9,
    periodRange: { min: 0.1, max: 1.2 },
    byDirection: [],
    combined: flat({ 6: 0.003, 8: 0.002 }),
    directionalFactors: [
      { dir: 0, factor: 1 },
      { dir: 1, factor: 0.3 },
    ],
    warnings: ['累计质量参与比未达目标'],
    amplitude: {
      endForces: sampleAmplitudeEndForces(),
      reactions: flat({ 2: 90e3, 6: 12e3, 8: 0 }),
      reactionDofs: [6, 8],
      omittedReactionDofs: [8],
      omissions: [],
    },
    ...overrides,
  }
}

/** 含 RSA 的 `linear-add` 组合包络（`combinations[name]`）。 */
export function sampleEnvelopeCombination(overrides = {}) {
  const minForces = {
    values: [-100e3, -20e3, 0, 0, -40e3, -50e3, -90e3, -15e3, 0, 0, -30e3, -35e3],
    offsets: [0, 12],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
  const maxForces = {
    values: [50e3, 10e3, 0, 0, 20e3, 30e3, 40e3, 5e3, 0, 0, 10e3, 15e3],
    offsets: [0, 12],
    elementIds: [101],
    bases: ['local'],
    types: ['frame3d'],
  }
  return {
    kind: 'envelope',
    min: {
      displacements: flat({ 6: -0.001, 7: 0.001, 8: -0.002 }),
      reactions: flat({ 6: -10e3, 8: -5e3 }),
      localEndForces: minForces,
    },
    max: {
      displacements: flat({ 6: 0.002, 7: -0.003, 8: 0.001 }),
      reactions: flat({ 6: 20e3, 8: 7e3 }),
      localEndForces: maxForces,
    },
    governing: {
      displacements: flat({ 6: 0.002, 7: -0.003, 8: -0.002 }),
      reactions: flat({ 6: 20e3, 8: 7e3 }),
      localEndForces: maxForces,
    },
    sources: [
      { name: '恒载', factor: 1, kind: 'static' },
      { name: '反应谱', factor: 1, kind: 'response-spectrum' },
    ],
    omissions: [],
    ...overrides,
  }
}

/** 带反应谱工况与含 RSA 组合包络的求解结果。 */
export function sampleRunWithResponseSpectrum(overrides = {}) {
  const base = sampleRun()
  return {
    ...base,
    result: {
      ...base.result,
      cases: {
        ...base.result.cases,
        反应谱: { kind: 'response-spectrum', responseSpectrum: sampleResponseSpectrumCase() },
      },
      combinations: {
        恒载加反应谱: sampleEnvelopeCombination(),
      },
    },
    ...overrides,
  }
}
