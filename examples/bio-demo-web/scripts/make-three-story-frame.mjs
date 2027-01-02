#!/usr/bin/env node
/**
 * 生成「三层框架示例」家族——把平台当前**已实现**的工况类型放进三个演示工程，
 * 供用户在工作区里切换查看效果。
 *
 * ## 为什么是**三个**文档，而不是一个"全都有"的模型
 *
 * 平台的**一份文档只有一张单元表**（派生是 `(doc) => IR`，单元类型由文档里
 * 声明的分析类型决定）。由此有三条硬约束，决定了"7 类工况"必须拆开演示：
 *
 *  1. **施工阶段不能与其它分析主体共存**（`stage-analysis-type-unsupported`）：
 *     staged-construction 不能与 nonlinear-static / modal / buckling /
 *     time-history / response-spectrum 同文档（没有"先施工再模态"这种可解释的
 *     结果归属，ADR-0022 / ADR-0024）。
 *  2. **非线性派生会换掉整张单元表**：文档里只要有 nonlinear-static 工况，
 *     框架 / 面就派生共旋单元；同一份 IR 里的线性静力 / 模态 / 时程工况会被
 *     求解器**显式拒绝**（"共旋单元但本次分析不是 nonlinear-static"）。
 *     所以 nonlinear-static 只能单独成文档。
 *  3. **壳的阶段化只支持第 1 阶段**（`stage-shell-member`）：真实 120mm 壳板
 *     放进 3 阶段计划时，2F/3F 楼板必须在第 1 阶段激活，而它们的柱还没施工 →
 *     阶段子模型里的上层楼板无约束（机构）。所以三阶段样本改用只导荷虚面。
 *
 * 这不是缺陷，而是当前"一份文档一个分析主体"的有意裁决；示例按分析能力拆成
 * 三个工作区，每个都在自己的文档里**真的能算**：
 *
 * | 工作区 | 样本文件 | 工况 |
 * |---|---|---|
 * | 三层框架示例 | `three-story-frame.project.json` | linear-static 6 条 + modal + response-spectrum + buckling + time-history（5 类） |
 * | 三层框架示例（几何非线性） | `three-story-frame-nonlinear.project.json` | nonlinear-static（1 类） |
 * | 三层框架示例（三阶段施工） | `three-story-frame-staged.project.json` | linear-static 恒载 + staged-construction（3 阶段） |
 *
 * 三份文档共享同一套几何 / 截面 / 材料 / 编组参数，但**独立建模**：
 * 主样本用真实的 120mm 壳板（shell4）；三阶段样本用**只导荷虚面**
 * （`surface.behavior = 'none'`）——既有能力，不需要新求解能力。
 *
 * ## 为什么是脚本而不是仓库里手写一份 JSON
 *
 * 手写 JSON 的三个问题，这个脚本一次解决：
 *
 *  1. **id 漂移**：构件 / 支座 / 编组 / 样式的 id 由 store 的 `nextId` 分配。
 *     手写一份后，任何人往模型里加一根梁都要重排一堆引用；脚本按几何查 id，
 *     改参数不会让引用悄悄指错对象。
 *  2. **校验失真**：示例必须能被 `validateProjectDocumentV8` 与 `derive` 接受。
 *     脚本在写盘前**真的**跑这两道门，失败就不产出文件——而不是生成一份
 *     "看起来完整、打开才发现坏"的 JSON。
 *  3. **口径分叉**：工作区实例与仓库样本必须同源。脚本一次生成两份样本与
 *     两个工作区实例（工作区不入库，样本入库）。
 *
 * ## 模型参数
 *
 * 3 层 × 2×2 跨（6m + 6m 两个方向），层高 3.6m，总高 10.8m；
 * 柱 500×500、梁 300×600、C30；首层柱脚固定（9 个支座）；
 * 每层一个显式编组（1F/2F/3F）。构件由 `generateFrame` 生成（规则框架的唯一
 * 真相源），再通过 store API 追加编组、荷载样式、工况与组合。
 *
 * ## 几条来自内核能力的建模折衷（文档里逐条标注）
 *
 * - 屈曲：内核 `solveBuckling` 不施加重力，参考工况带 `gravity ≠ 0` 会被显式
 *   拒绝；因此主样本用单独的无自重「屈曲参考」工况，而不是带自重的「恒载」。
 * - 非线性：内核非线性 / 弧长入口没有重力项（`loadcase-gravity-in-nonlinear`），
 *   所以非线性工况引用单独的无自重「非线性荷载」（恒 + 活折算 7 kN/m²）。
 * - 时程：地面运动是演示正弦波（1 m/s²、0.5 s 周期、UX），**不是**规范地震波。
 * - 反应谱：内联点列是**演示谱**，不是任何规范谱。
 *
 * **不写入** NOT_IMPLEMENTED 的 moving-load / steady-state / psd / hyperstatic：
 * 声明了也只会被求解器拒绝，装成"可算"是最危险的一类错误。
 *
 * ## 用法
 *
 * ```bash
 * pnpm run build                      # 脚本 import 的是各包的 dist
 * node examples/bio-demo-web/scripts/make-three-story-frame.mjs
 * ```
 *
 * 行为：
 *  - 写出仓库样本 `examples/bio-demo-web/examples/three-story-frame{,-nonlinear,-staged}.project.json`；
 *  - 安装到工作区根目录
 *    `<BIO_WORKSPACES_DIR || BIO_WORKSPACE_DIR || <repo>/bio-workspaces>/<项目名>/project.json`；
 *  - 目录里已有同名项目且内容不同时，先把旧文件备份成 `project.json.bak-<时间戳>`
 *    再写（绝不静默覆盖用户文件）；内容完全相同时跳过。
 *
 * 选项：
 *  - `--sample <path>`：改**主样本**输出路径（另两份用同名 `-nonlinear` / `-staged`）；
 *  - `--workspace-root <dir>`：改工作区根目录（优先于环境变量）；
 *  - `--skip-workspace`：只写样本，不安装工作区；
 *  - `--dry-run`：只生成与校验，不写任何文件。
 *
 * 退出码：0 = 三份都成功；1 = 任一份生成 / 校验失败（此时不写任何文件）。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { encodeIfcGuid } from '@building-in-one/bio-core'
import {
  StructSpecializationRegistry,
  validateProjectDocumentV8,
} from '@building-in-one/bio-struct-analysis'
import { StructModelStore, generateFrame } from '@building-in-one/bio-struct-model'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = resolve(HERE, '../../..')

/** 主样本输出（入库；供复现与审查）。 */
const DEFAULT_SAMPLE = resolve(REPO, 'examples/bio-demo-web/examples/three-story-frame.project.json')

/** 工作区实例的默认根（**不入库**，见 .gitignore 的 bio-workspaces/）。 */
const DEFAULT_WORKSPACE_ROOT = resolve(REPO, 'bio-workspaces')

/** 主工作区名。 */
const WORKSPACE_NAME = '三层框架示例'
/** 几何非线性工作区名。 */
const NONLINEAR_WORKSPACE_NAME = '三层框架示例（几何非线性）'
/** 三阶段工作区名。 */
const STAGED_WORKSPACE_NAME = '三层框架示例（三阶段施工）'

/**
 * 固定 GUID：同一份参数每次生成同一份文档。
 *
 * 若让 `normalizeDocument` 生成随机 GUID，脚本每跑一次样本 JSON 就变一次，
 * 审查 / 对拍 / git diff 会把"内容没变"看成"改了很多"。
 */
const MAIN_GUID = encodeIfcGuid('7c9e6679-7425-40de-944b-e07fc1f90ae7')
const NONLINEAR_GUID = encodeIfcGuid('2f1d3c4b-5a69-4788-9b0c-1d2e3f4a5b6c')
const STAGED_GUID = encodeIfcGuid('8d0f778a-8536-41ef-a55c-f180d2a1bf18')

/* ─────────────────────────── 模型参数 ─────────────────────────── */

/** 两方向各 2 跨，每跨 6m（总平面 12m × 12m）。 */
const SPANS = [6, 6]
/** 层高 3.6m × 3 层，总高 10.8m。 */
const STORY_HEIGHTS = [3.6, 3.6, 3.6]
/** 柱 500×500。 */
const COLUMN_SECTION = { name: '竖向框架 500×500', width: 0.5, height: 0.5 }
/** 梁 300×600。 */
const BEAM_SECTION = { name: '水平框架 300×600', width: 0.3, height: 0.6 }
/** 楼板厚 120mm（仅主样本的壳板用；只导荷虚面不需要厚度）。 */
const SLAB_THICKNESS = 0.12
/** C30：E = 30 GPa、ν = 0.2、ρ = 2500 kg/m³、α = 1.0e-5 /K。 */
const MATERIAL = {
  name: 'C30',
  kind: 'concrete',
  elastic: {
    E: 3.0e7,
    nu: 0.2,
    density: 24.516625,
    alpha: 1.0e-5,
  },
}
/** 恒载楼面（N/m²，向下为正）。 */
const FLOOR_DEAD = 5000
/** 活载楼面（N/m²）。 */
const FLOOR_LIVE = 2000
/** 每层风合力 36 kN，均分到该层 9 个节点（每节点 4 kN）。 */
const WIND_STORY_FORCE = 36_000
/** 均匀升温 20K。 */
const TEMPERATURE_RISE = 20
/** 非线性工况的「恒+活折算」面荷载：5 + 2 = 7 kN/m²（不含构件自重）。 */
const NONLINEAR_FLOOR_LOAD = 7000

/* ─────────────────────────── 小工具 ─────────────────────────── */

/** 数值键：几何比较用固定精度，避免浮点加法尾差把同一坐标当成两个点。 */
const coord = (value) => value.toFixed(6)
const columnKey = (x, y, bottomZ) => `${coord(x)}|${coord(y)}|${coord(bottomZ)}`

/** 轴线坐标：跨度累加（与 generateFrame 同一算法，只用于脚本查几何）。 */
function axisCoordinates(spans) {
  const coordinates = [0]
  let total = 0
  for (const span of spans) {
    total += span
    coordinates.push(total)
  }
  return coordinates
}

/** 水平标高：层高累加。 */
function storyLevels(heights) {
  const levels = [0]
  let total = 0
  for (const height of heights) {
    total += height
    levels.push(total)
  }
  return levels
}

/**
 * 按几何找构件：文档层没有"柱 / 梁 / 板"类型（只有 frame / surface），
 * 柱 / 梁是**生成器的内部角色**。脚本按几何把 frame 分成竖向（柱）与水平（梁），
 * 不靠 id 顺序——id 随 store 的 nextId 变化，写死在脚本里迟早错位。
 */
function classifyMembers(document) {
  // v7 的几何唯一来源是 `document.joints`：构件只存 joint id，没有 points。
  // 分类（柱 / 梁 / 面）按构件两端 joint 的坐标判断，不靠 id 顺序。
  const jointById = new Map(document.joints.map((joint) => [joint.id, joint.coords]))
  const columns = []
  const beams = []
  const slabs = []
  for (const member of document.members) {
    if (member.kind === 'surface') {
      slabs.push(member)
      continue
    }
    if (member.kind !== 'frame') continue
    const coords = member.joints.map((id) => {
      const point = jointById.get(id)
      if (point === undefined) {
        throw new Error(`构件 ${member.id} 引用的 joint ${id} 不在 document.joints 里`)
      }
      return point
    })
    const [a, b] = coords
    if (Math.abs(a[2] - b[2]) > 1e-9) columns.push({ ...member, points: coords })
    else beams.push({ ...member, points: coords })
  }
  return { columns, beams, slabs }
}

/** 面荷载数组（作用在板 / 只导荷虚面上；q 沿 global-Z 正向为正，向下写负值）。 */
const surfaceLoads = (slabIds, q) =>
  slabIds.map((member) => ({ kind: 'surface', member, direction: 'global-Z', q }))

/** 写成原子文件：先写临时文件再 rename，避免中途失败留下半份 JSON。 */
function writeJsonAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}`
  writeFileSync(temp, text, 'utf8')
  renameSync(temp, path)
}

/**
 * 安装到工作区：目录已存在且内容不同时先备份。
 *
 * 演示工作区是**用户数据**，脚本不能把用户改过的项目静默覆盖掉；备份名带时间戳，
 * 用户随时可以改回来。内容完全相同时跳过，避免每次跑脚本都多一份备份。
 */
function installWorkspace(root, name, text) {
  const projectDir = join(root, name)
  const projectFile = join(projectDir, 'project.json')
  if (existsSync(projectFile)) {
    const existing = readFileSync(projectFile, 'utf8')
    if (existing === text) return { file: projectFile, action: 'unchanged' }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')
    const backup = `${projectFile}.bak-${stamp}`
    renameSync(projectFile, backup)
    writeJsonAtomic(projectFile, text)
    return { file: projectFile, action: 'backed-up', backup }
  }
  writeJsonAtomic(projectFile, text)
  return { file: projectFile, action: 'created' }
}

/** 校验 + 派生：两份文档都过同一道门；失败直接退出（不写任何文件）。 */
function checkDocument(label, store, document) {
  // 入参是 v7 文档：v7 校验器只覆盖引用层与拓扑（v6 校验器的几何检查读不到
  // joints），所以这里必须用 v7 入口而不是 `validateProjectDocument`。
  const validation = validateProjectDocumentV8(document)
  const errors = validation.issues.filter((issue) => issue.severity === 'error')
  const warnings = validation.issues.filter((issue) => issue.severity === 'warning')
  if (errors.length > 0) {
    console.error(`✗ ${label}：validateProjectDocumentV8 失败（${errors.length} 条 error）：`)
    for (const issue of errors) console.error(`  - [${issue.code}] ${issue.message}`)
    process.exit(1)
  }
  let derivation
  try {
    derivation = store.derive()
  } catch (error) {
    console.error(`✗ ${label}：derive 失败：`, error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
  // 严格打开往返：样本存盘后再打开必须等价（否则"样本能看、工作区打不开"）。
  StructModelStore.from(structuredClone(document))
  return { derivation, warnings }
}

/* ─────────────────────────── 命令行 ─────────────────────────── */

function parseArgs(argv) {
  const options = {
    sample: DEFAULT_SAMPLE,
    workspaceRoot:
      process.env.BIO_WORKSPACES_DIR ??
      process.env.BIO_WORKSPACE_DIR ??
      DEFAULT_WORKSPACE_ROOT,
    install: true,
    dryRun: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--sample') {
      const value = argv[++index]
      if (value === undefined) throw new Error('--sample 需要一个路径')
      options.sample = resolve(value)
    } else if (arg === '--workspace-root') {
      const value = argv[++index]
      if (value === undefined) throw new Error('--workspace-root 需要一个目录')
      options.workspaceRoot = resolve(value)
    } else if (arg === '--skip-workspace') {
      options.install = false
    } else if (arg === '--dry-run') {
      options.dryRun = true
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        '用法：node examples/bio-demo-web/scripts/make-three-story-frame.mjs ' +
          '[--sample <path>] [--workspace-root <dir>] [--skip-workspace] [--dry-run]',
      )
      process.exit(0)
    } else {
      throw new Error(`未知参数：${arg}（--help 查看用法）`)
    }
  }
  return options
}

/* ─────────────────────────── 公共模型部分 ─────────────────────────── */

/**
 * 建一个空仓库并生成 3 层 × 2×2 跨的规则框架。
 *
 * @param {{ guid: string, name: string, slabs: boolean, floorDead?: number }} config
 */
function buildFrame(config) {
  const store = new StructModelStore({ name: config.name, guid: config.guid, members: [] })

  // 自定义截面必须**先存在**再交给 generateFrame：生成器不从名字解析尺寸
  //（"竖向框架 500×500"改个名字就改刚度、且没有任何提示，那是隐式约定）。
  const materialId = store.addMaterial({ ...MATERIAL })
  const addSection = (definition) =>
    store.addFrameSection({
      name: definition.name,
      family: 'frame',
      kind: 'uniform',
      parts: [
        {
          id: 'part-1',
          role: 'concrete',
          materialId,
          shape: 'rect',
          width: definition.width,
          height: definition.height,
        },
      ],
    })
  addSection(COLUMN_SECTION)
  addSection(BEAM_SECTION)

  const report = generateFrame(store, {
    name: config.name,
    axisX: { spans: SPANS },
    axisY: { spans: SPANS },
    stories: { heights: STORY_HEIGHTS },
    defaults: {
      materialName: MATERIAL.name,
      columnSection: COLUMN_SECTION.name,
      beamSection: BEAM_SECTION.name,
      slabThickness: SLAB_THICKNESS,
    },
    want: { columns: true, beams: true, slabs: config.slabs, supports: true },
    ...(config.floorDead === undefined
      ? {}
      : {
          load: {
            floorDead: config.floorDead,
            patternName: '恒载',
            caseName: '恒载',
            // generateFrame 会顺手建一条 1.0×恒载 的包装组合；主样本会删掉它、
            // 换成真正的四项组合，所以这里先给它一个明确的临时名。
            combinationName: '基本组合',
          },
        }),
  })

  const xs = axisCoordinates(SPANS)
  const ys = [...xs]
  const zs = storyLevels(STORY_HEIGHTS)
  // v7 的唯一文档出口（`snapshot()` 的 v6 编辑视图已删除）。
  const document = store.documentV8()
  const { columns, beams, slabs } = classifyMembers(document)
  const columnByKey = new Map()
  // 风荷载锚在**柱顶** joint 上（v7 的结点荷载直接引用 joint，不再写 member-end）。
  const columnTopJointByKey = new Map()
  for (const column of columns) {
    const [a] = column.points
    const topJoint = column.joints[column.joints.length - 1]
    columnByKey.set(columnKey(a[0], a[1], a[2]), column.id)
    columnTopJointByKey.set(columnKey(a[0], a[1], a[2]), topJoint)
  }
  return {
    store,
    report,
    document,
    xs,
    ys,
    zs,
    columns,
    beams,
    slabs,
    columnByKey,
    columnTopJointByKey,
  }
}

/** 每层一个显式编组（1F/2F/3F）：成员是柱 + 该层梁（2 结点单元）。 */
function addStoryGroups(editable, frame, out) {
  const storyGroups = []
  for (let story = 0; story < STORY_HEIGHTS.length; story++) {
    const groupId = editable.addGroupV8({
      kind: 'storey',
      name: `${story + 1}F`,
      membership: 'explicit',
      attributes: {},
    })
    storyGroups.push(groupId)
    const bottom = frame.zs[story]
    const top = frame.zs[story + 1]
    const memberIds = [
      ...frame.columns
        .filter((column) => Math.abs(column.points[0][2] - bottom) < 1e-9)
        .map((column) => column.id),
      ...frame.beams
        .filter((beam) => Math.abs(beam.points[0][2] - top) < 1e-9)
        .map((beam) => beam.id),
    ]
    for (const memberId of memberIds) {
      editable.updateMemberV8(memberId, { groupIds: [groupId] }, 'patch')
    }
    out.push({ name: `${story + 1}F`, id: groupId, members: memberIds.length })
  }
  return storyGroups
}

/** 把「活载 / 风X / 风Y / 温度」这几条常规样式加到主样本。 */
function addCommonPatterns(editable, frame, slabIds, frameIds, out) {
  const addPattern = (definition) => {
    const id = editable.addPattern(definition)
    out.push({ name: definition.name, kind: definition.kind, id })
    return id
  }

  addPattern({ name: '活载', kind: 'live', loads: surfaceLoads(slabIds, -FLOOR_LIVE) })

  // 风：每层 36 kN 均分到该层 9 个节点。v7 的结点荷载直接锚 **joint**
  //（几何唯一来源），这里取该层下方柱的柱顶 joint。
  const windLoad = (component) => {
    const loads = []
    for (let level = 1; level < frame.zs.length; level++) {
      for (const x of frame.xs) {
        for (const y of frame.ys) {
          const key = columnKey(x, y, frame.zs[level - 1])
          const topJoint = frame.columnTopJointByKey.get(key)
          if (topJoint === undefined) {
            throw new Error(
              `找不到 ${x},${y} 处第 ${level} 层的柱：几何分类与 generateFrame 不一致`,
            )
          }
          loads.push({
            kind: 'nodal',
            joint: topJoint,
            components: { [component]: WIND_STORY_FORCE / (frame.xs.length * frame.ys.length) },
          })
        }
      }
    }
    return loads
  }
  addPattern({ name: '风X', kind: 'wind', loads: windLoad('fx') })
  addPattern({ name: '风Y', kind: 'wind', loads: windLoad('fy') })

  // 温度：全部梁柱均匀升温 20K，alpha 取自材料 C30 的 alphaT。
  addPattern({
    name: '温度',
    kind: 'temperature',
    loads: frameIds.map((member) => ({ kind: 'temperature', member, dtUniform: TEMPERATURE_RISE })),
  })
}

/* ─────────────────────────── 主样本 ─────────────────────────── */

/**
 * 主样本：真实 120mm 壳板 + 6 类可共存的工况（不含施工阶段，见文件头）。
 *
 * @returns {{ store: import('@building-in-one/bio-struct-model').StructModelStore, document: object, summary: object }}
 */
function buildMainDocument() {
  const frame = buildFrame({
    guid: MAIN_GUID,
    name: WORKSPACE_NAME,
    slabs: true,
    floorDead: FLOOR_DEAD,
  })
  const { store } = frame
  const materialId = frame.document.materials.find((material) => material.name === MATERIAL.name)?.id
  if (materialId === undefined) throw new Error('generateFrame 没有生成 C30 材料：契约被破坏')
  const deadPattern = frame.document.patterns.find((pattern) => pattern.name === '恒载')
  if (deadPattern === undefined) throw new Error('generateFrame 没有生成「恒载」样式：契约被破坏')
  const slabIds = frame.slabs.map((slab) => slab.id)
  const frameIds = [...frame.columns, ...frame.beams].map((member) => member.id)

  const summary = {
    members: 0,
    supports: 0,
    slabs: 0,
    groups: [],
    patterns: [],
    cases: [],
    combinations: [],
  }

  store.transaction('三层框架示例：编组 / 荷载 / 工况 / 组合', (editable) => {
    // 材料：补温度线膨胀系数。generateFrame 的缺省材料不含 alphaT，
    // 没有它温度荷载只能在每条荷载里重复写 alpha；写进材料是单一真相源。
    editable.updateMaterial(materialId, { ...MATERIAL })

    // 恒载样式开启自重系数 1：generateFrame 有意不设（它只负责楼面恒载），
    // 本示例要演示"自重 + 楼面恒载"，所以在生成后显式打开。
    editable.updatePattern(deadPattern.id, {
      name: deadPattern.name,
      kind: deadPattern.kind,
      selfWeightMultiplier: 1,
      loads: deadPattern.loads,
    })

    addStoryGroups(editable, frame, summary.groups)
    addCommonPatterns(editable, frame, slabIds, frameIds, summary.patterns)

    // 屈曲参考：内核 solveBuckling 不施加重力，参考工况带重力会被显式拒绝，
    // 所以单独给一条无自重的恒载面荷载（仅 5 kN/m²）。
    editable.addPattern({
      name: '屈曲参考荷载',
      kind: 'dead',
      selfWeightMultiplier: 0,
      loads: surfaceLoads(slabIds, -FLOOR_DEAD),
    })
    summary.patterns.push({ name: '屈曲参考荷载', kind: 'dead' })

    // ── 工况 ──────────────────────────────────────────────────────
    const addCase = (definition) => {
      editable.addCase(definition)
      summary.cases.push({ name: definition.name, type: definition.type })
    }
    const linear = (name, pattern) =>
      addCase({
        name,
        type: 'linear-static',
        loads: [{ pattern, factor: 1 }],
        spec: { type: 'linear-static' },
      })

    // 恒载工况已由 generateFrame 建好（引用「恒载」样式、1.0 系数）。
    linear('活载', '活载')
    linear('风X', '风X')
    linear('风Y', '风Y')
    linear('温度', '温度')
    linear('屈曲参考', '屈曲参考荷载')

    // 模态：6 阶，质量源 = 材料密度（省略 massSource 即材料密度质量）。
    addCase({
      name: '模态',
      type: 'modal',
      spec: { type: 'modal', numModes: 6, method: 'eigen' },
    })

    // 反应谱：以模态为前置，引用命名**演示谱**（不是规范谱），CQC、ζ=0.05。
    const spectrumId = editable.addResponseSpectrum({
      name: '反应谱',
      points: [
        { period: 0, value: 1.5 },
        { period: 0.1, value: 3.0 },
        { period: 0.2, value: 3.2 },
        { period: 0.3, value: 3.0 },
        { period: 0.5, value: 2.2 },
        { period: 0.75, value: 1.5 },
        { period: 1.0, value: 1.1 },
        { period: 1.5, value: 0.7 },
        { period: 2.0, value: 0.5 },
        { period: 3.0, value: 0.3 },
        { period: 4.0, value: 0.2 },
      ],
      damping: 0.05,
      unit: 'm/s²',
      interpolation: 'linear',
    })
    addCase({
      name: '反应谱',
      type: 'response-spectrum',
      spec: {
        type: 'response-spectrum',
        modalCase: '模态',
        // 周期 (s) → 伪加速度 (m/s²)。平台段 + 下降段的手写量级，
        // 只用于演示"能算、能看形状"，不代表任何规范。
        spectrumId,
        combination: 'cqc',
        damping: 0.05,
      },
    })

    // 屈曲：1 阶，参考「屈曲参考」（无自重，内核屈曲入口没有重力项）。
    addCase({
      name: '屈曲',
      type: 'buckling',
      spec: { type: 'buckling', numModes: 1, referenceCase: '屈曲参考' },
    })

    // 时程：直接积分、线性，dt=0.01 s、500 步（5 s）。
    // legacy groundMotion 内联**演示波**：UX 向、幅值 1 m/s²、周期 0.5 s 的正弦。
    addCase({
      name: '时程',
      type: 'time-history',
      spec: {
        type: 'time-history',
        linearity: 'linear',
        method: 'direct',
        dt: 0.01,
        steps: 500,
        groundMotion: { dof: 'UX', kind: 'trig', a: 1.0, b: 0.5, c: 0 },
      },
    })

    // ── 组合 ──────────────────────────────────────────────────────
    // generateFrame 建的「基本组合」（1.0×恒载）只是包装，不是规范组合；
    // 删掉它，换成需求里的四条（全部只引用线性静力工况，可叠加）。
    if (editable.getCombination('基本组合') !== undefined) {
      editable.removeCombination('基本组合')
    }
    const combinations = [
      {
        name: '组合1：1.2恒+1.4活',
        kind: 'linear-add',
        category: 'fundamental',
        factors: { 恒载: 1.2, 活载: 1.4 },
      },
      {
        name: '组合2：1.0恒+1.0风X',
        kind: 'linear-add',
        category: 'fundamental',
        factors: { 恒载: 1.0, 风X: 1.0 },
      },
      {
        name: '组合3：1.0恒+1.0风Y',
        kind: 'linear-add',
        category: 'fundamental',
        factors: { 恒载: 1.0, 风Y: 1.0 },
      },
      {
        name: '组合4：1.2恒+1.4活+0.84风X',
        kind: 'linear-add',
        category: 'fundamental',
        factors: { 恒载: 1.2, 活载: 1.4, 风X: 0.6 * 1.4 },
      },
    ]
    editable.addCombinations(combinations)
    summary.combinations = combinations.map((combination) => combination.name)
  })

  const document = store.documentV8()
  // 汇总从**最终文档**读，而不是手工 push：generateFrame 建的「恒载」样式 /
  // 工况不在本函数里，手工记会漏（报告里的数字必须与文档一致）。
  summary.members = document.members.length
  summary.supports = document.joints.filter((joint) => joint.support !== undefined).length
  summary.slabs = slabIds.length
  summary.patterns = document.patterns.map((pattern) => ({ name: pattern.name, kind: pattern.kind }))
  summary.cases = document.loadCases.map((loadCase) => ({ name: loadCase.name, type: loadCase.type }))
  return { store, document, summary, frame }
}

/* ─────────────────────────── 几何非线性样本 ─────────────────────────── */

/**
 * 几何非线性样本：真实 120mm 壳板 + 一条 nonlinear-static 工况。
 *
 * 为什么必须单独成文档：文档里只要声明 nonlinear-static，派生就把整张单元表换成
 * 共旋单元（框架 `frame3d-corotational`、壳 `shell4-corotational`）；同一份 IR 里的
 * 线性静力 / 模态 / 时程工况会被求解器显式拒绝（"共旋单元但本次分析不是
 * nonlinear-static"）。示例把非线性单独放，用户点开就能真的算出结果。
 *
 * 荷载是「恒 + 活折算」7 kN/m² 的面荷载（不含构件自重）：内核非线性入口没有
 * 重力项（`loadcase-gravity-in-nonlinear`），带自重的工况会被显式拒绝。
 *
 * @returns {{ store: import('@building-in-one/bio-struct-model').StructModelStore, document: object, summary: object }}
 */
function buildNonlinearDocument() {
  // 不传 floorDead：避免 generateFrame 顺手建一条线性静力「恒载」工况——
  // 非线性文档里的线性工况会被共旋单元拒绝，宁可不建。
  const frame = buildFrame({ guid: NONLINEAR_GUID, name: NONLINEAR_WORKSPACE_NAME, slabs: true })
  const { store } = frame
  const slabIds = frame.slabs.map((slab) => slab.id)
  const summary = {
    members: 0,
    supports: 0,
    slabs: 0,
    groups: [],
    patterns: [],
    cases: [],
    combinations: [],
  }

  store.transaction('三层框架示例（几何非线性）：荷载 / 工况', (editable) => {
    editable.addPattern({
      name: '恒活折算',
      kind: 'dead',
      selfWeightMultiplier: 0,
      loads: surfaceLoads(slabIds, -NONLINEAR_FLOOR_LOAD),
    })
    summary.patterns.push({ name: '恒活折算', kind: 'dead' })

    editable.addCase({
      name: '几何非线性',
      type: 'nonlinear-static',
      loads: [{ pattern: '恒活折算', factor: 1 }],
      spec: {
        type: 'nonlinear-static',
        numSteps: 10,
        tolerance: 1e-4,
        maxIterations: 20,
        loadApplication: 'full',
        solution: 'standard',
        nonlinearity: 'geometric',
      },
    })
    summary.cases.push({ name: '几何非线性', type: 'nonlinear-static' })
  })

  const document = store.documentV8()
  summary.members = document.members.length
  summary.supports = document.joints.filter((joint) => joint.support !== undefined).length
  summary.slabs = slabIds.length
  summary.patterns = document.patterns.map((pattern) => ({ name: pattern.name, kind: pattern.kind }))
  summary.cases = document.loadCases.map((loadCase) => ({ name: loadCase.name, type: loadCase.type }))
  return { store, document, summary, frame }
}

/* ─────────────────────────── 三阶段样本 ─────────────────────────── */

/**
 * 三阶段样本：只导荷虚面 + staged-construction（3 阶段）。
 *
 * 为什么楼板用 `surface.behavior = 'none'`：
 *  - 内核当前只支持壳在第 1 阶段激活（`stage-shell-member`），真实壳板放进
 *    3 阶段计划时，2F/3F 楼板必须在第 1 阶段激活、而它们的柱还没施工 →
 *    阶段子模型里的上层楼板无约束（机构），线性阶段求解必然奇异；
 *  - 只导荷虚面不派生单元、不参与阶段激活（`isLoadOnlyMember` 跳过），
 *    却仍把楼面荷载按 45° 屈服线传到周边梁上。于是 1F/2F/3F 三阶段
 *    都能得到真实可解的结构，荷载也真实传递。
 *  - 代价：虚面没有壳刚度 / 质量，三阶段样本的楼面是"荷载板"而不是"结构板"；
 *    真实 120mm 壳板由主样本演示。两者分工在文档里写明。
 *
 * @returns {{ store: import('@building-in-one/bio-struct-model').StructModelStore, document: object, summary: object }}
 */
function buildStagedDocument() {
  // generateFrame 不生成板（want.slabs=false），框架仍然由生成器负责；
  // 虚面在下面手工加，避免生成器按 shell 派生。
  const frame = buildFrame({ guid: STAGED_GUID, name: STAGED_WORKSPACE_NAME, slabs: false })
  const { store } = frame
  const summary = {
    members: 0,
    supports: 0,
    slabs: 0,
    groups: [],
    patterns: [],
    cases: [],
    combinations: [],
  }

  store.transaction('三层框架示例（三阶段施工）：虚面 / 编组 / 荷载 / 阶段', (editable) => {
    // ── 只导荷虚面：每层每跨一块四角面（behavior: none）──────────────
    // 不引用截面 / 材料：虚面不派生单元，没有厚度与刚度可言。
    const surfaceDefinitions = []
    for (let level = 1; level < frame.zs.length; level++) {
      const z = frame.zs[level]
      for (let j = 0; j < frame.ys.length - 1; j++) {
        for (let i = 0; i < frame.xs.length - 1; i++) {
          const c0 = [frame.xs[i], frame.ys[j], z]
          const c1 = [frame.xs[i + 1], frame.ys[j], z]
          const c2 = [frame.xs[i + 1], frame.ys[j + 1], z]
          const c3 = [frame.xs[i], frame.ys[j + 1], z]
          surfaceDefinitions.push({
            kind: 'surface',
            corners: [c0, c1, c2, c3],
            surface: { behavior: 'none' },
          })
        }
      }
    }
    // v6 的 `addMembers(points/corners)` 已删除：先把角点落成 joint（按容差
    // 复用柱梁已有的结点），再用 joint 引用建 v7 构件。
    const surfaceMembers = surfaceDefinitions.map((definition) => {
      // `corners` 是脚本的中间量：v7 构件定义只接受 joints（未知字段会被拒）。
      const { corners, ...rest } = definition
      return { ...rest, joints: editable.addJoints(corners).map((joint) => joint.id) }
    })
    const surfaceIds = editable.addMembersV8(surfaceMembers, { refresh: false })
    summary.slabs = surfaceIds.length
    const slabByLevel = new Map()
    for (const [index, id] of surfaceIds.entries()) {
      const z = surfaceDefinitions[index].corners[0][2]
      const key = coord(z)
      const list = slabByLevel.get(key) ?? []
      list.push(id)
      slabByLevel.set(key, list)
    }

    const storyGroups = addStoryGroups(editable, frame, summary.groups)

    const addPattern = (definition) => {
      const id = editable.addPattern(definition)
      summary.patterns.push({ name: definition.name, kind: definition.kind, id })
      return id
    }

    // 一次成型对照：全部楼面恒载 + 自重。与三阶段结果对照"分阶段是否算对"。
    addPattern({
      name: '恒载',
      kind: 'dead',
      selfWeightMultiplier: 1,
      loads: surfaceLoads(surfaceIds, -FLOOR_DEAD),
    })

    // 每阶段自己的恒载：只作用于该层虚面（→ 该层周边梁）。
    // 若一条样式同时含上层楼面，第 1 阶段会把荷载加到尚未施工的梁上，
    // 派生报 stage-load-inactive-member；分层样式让每个阶段只装自己的荷载。
    for (let story = 0; story < STORY_HEIGHTS.length; story++) {
      const levelSlabs = slabByLevel.get(coord(frame.zs[story + 1])) ?? []
      addPattern({
        name: `施工恒载-${story + 1}F`,
        kind: 'dead',
        selfWeightMultiplier: 1,
        loads: surfaceLoads(levelSlabs, -FLOOR_DEAD),
      })
    }

    const addCase = (definition) => {
      editable.addCase(definition)
      summary.cases.push({ name: definition.name, type: definition.type })
    }
    addCase({
      name: '恒载',
      type: 'linear-static',
      loads: [{ pattern: '恒载', factor: 1 }],
      spec: { type: 'linear-static' },
    })
    addCase({
      name: '三阶段施工',
      type: 'staged-construction',
      spec: {
        type: 'staged-construction',
        stages: [
          {
            name: '第 1 阶段：1F',
            activateGroups: [storyGroups[0]],
            loads: [{ pattern: '施工恒载-1F', factor: 1 }],
          },
          {
            name: '第 2 阶段：2F',
            activateGroups: [storyGroups[1]],
            loads: [{ pattern: '施工恒载-2F', factor: 1 }],
          },
          {
            name: '第 3 阶段：3F',
            activateGroups: [storyGroups[2]],
            loads: [{ pattern: '施工恒载-3F', factor: 1 }],
          },
        ],
      },
    })
  })

  const document = store.documentV8()
  summary.members = document.members.length
  summary.supports = document.joints.filter((joint) => joint.support !== undefined).length
  summary.patterns = document.patterns.map((pattern) => ({ name: pattern.name, kind: pattern.kind }))
  summary.cases = document.loadCases.map((loadCase) => ({ name: loadCase.name, type: loadCase.type }))
  return { store, document, summary, frame }
}

/* ─────────────────────────── 主流程 ─────────────────────────── */

function describe(label, store, document, summary, frame) {
  const { derivation, warnings } = checkDocument(label, store, document)
  const text = `${JSON.stringify(document, null, 2)}\n`
  const bytes = Buffer.byteLength(text, 'utf8')
  console.log(`✓ ${label}：生成并通过校验`)
  console.log(
    `  构件 ${summary.members}（柱 ${frame.columns.length} / 梁 ${frame.beams.length} / 面 ${summary.slabs}）` +
      ` / 支座 ${summary.supports}`,
  )
  console.log(
    `  编组：${summary.groups.map((group) => `${group.name}(#${group.id})`).join('、') || '（无）'}`,
  )
  console.log(
    `  荷载样式（${summary.patterns.length}）：` +
      summary.patterns.map((pattern) => `${pattern.name}[${pattern.kind}]`).join('、'),
  )
  console.log(
    `  工况（${summary.cases.length}）：` +
      summary.cases.map((item) => `${item.name}[${item.type}]`).join('、'),
  )
  console.log(`  组合（${summary.combinations.length}）：${summary.combinations.join('、') || '（无）'}`)
  console.log(
    `  派生：单元 ${derivation.model.elements.length}、结点 ${derivation.model.nodes.length}、` +
      `工况 ${derivation.model.cases.length}、阶段 ${derivation.stages?.length ?? 0}`,
  )
  console.log(`  校验：0 error / ${warnings.length} warning；严格打开往返通过`)
  console.log(`  JSON：${(bytes / 1024).toFixed(1)} KB`)
  return text
}

function main() {
  const options = parseArgs(process.argv.slice(2))

  const mainBuilt = buildMainDocument()
  const nonlinearBuilt = buildNonlinearDocument()
  const stagedBuilt = buildStagedDocument()

  const mainText = describe(
    '三层框架示例',
    mainBuilt.store,
    mainBuilt.document,
    mainBuilt.summary,
    mainBuilt.frame,
  )
  const nonlinearText = describe(
    '三层框架示例（几何非线性）',
    nonlinearBuilt.store,
    nonlinearBuilt.document,
    nonlinearBuilt.summary,
    nonlinearBuilt.frame,
  )
  const stagedText = describe(
    '三层框架示例（三阶段施工）',
    stagedBuilt.store,
    stagedBuilt.document,
    stagedBuilt.summary,
    stagedBuilt.frame,
  )

  if (options.dryRun) {
    console.log('--dry-run：未写文件')
    return
  }

  const withSuffix = (suffix) => options.sample.replace(/\.project\.json$/, `${suffix}.project.json`)
  const nonlinearSample = withSuffix('-nonlinear')
  const stagedSample = withSuffix('-staged')
  if (nonlinearSample === options.sample) {
    throw new Error(
      `--sample 必须以 .project.json 结尾（实际 ${options.sample}）；` +
        '另外两份按同名 -nonlinear / -staged 后缀写出。',
    )
  }
  writeJsonAtomic(options.sample, mainText)
  writeJsonAtomic(nonlinearSample, nonlinearText)
  writeJsonAtomic(stagedSample, stagedText)
  console.log(`  样本 → ${options.sample}`)
  console.log(`  样本 → ${nonlinearSample}`)
  console.log(`  样本 → ${stagedSample}`)

  if (options.install) {
    for (const [name, text] of [
      [WORKSPACE_NAME, mainText],
      [NONLINEAR_WORKSPACE_NAME, nonlinearText],
      [STAGED_WORKSPACE_NAME, stagedText],
    ]) {
      const installed = installWorkspace(options.workspaceRoot, name, text)
      if (installed.action === 'created') console.log(`  工作区 → ${installed.file}（新建）`)
      else if (installed.action === 'unchanged') {
        console.log(`  工作区 → ${installed.file}（内容相同，未改）`)
      } else {
        console.log(`  工作区 → ${installed.file}（已备份旧文件到 ${installed.backup}）`)
      }
    }
  } else {
    console.log('  --skip-workspace：未安装工作区实例')
  }
}

try {
  main()
} catch (error) {
  console.error(`✗ 生成失败：${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
