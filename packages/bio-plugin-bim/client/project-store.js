/**
 * `bim-project` **项目文档状态**（多 IFC 链接 + 视图状态）。
 *
 * 这是 M1 客户端的面板数据源：左栏树、右栏属性、主视口与功能区的「文件」组
 * 都读它。它**不**自己解析 IFC：每个链接交给一个 `bim-store.js` 的链接会话
 * store（树/几何/选择/楼层过滤都是现成的、有测试的），项目 store 负责
 * "哪些链接在项目里、链接级可见性、项目级选择主选中、脏标记、文档序列化"。
 *
 * ## 文档形状（version 1，与宿主 `bio-plugin-ifc/src/project.ts` 对齐）
 *
 * ```json
 * {
 *   "kind": "bim-project",
 *   "version": 1,
 *   "name": "示例项目",
 *   "links": [{ "id": "lnk-1", "path": "/abs/建筑.ifc", "displayName": "建筑",
 *               "discipline": "arch", "size": 123, "mtimeMs": 1700000000000,
 *               "transform": { "translate": [x,y,z], "rotateZ": 30, "scale": 1 },
 *               "unitScale": 1 }],
 *   "view": {
 *     "hiddenElements": [{ "linkId": "lnk-1", "elementId": "40" }],
 *     "isolatedElement": { "linkId": "lnk-1", "elementId": "40" } | null,
 *     "storeyFilters": { "lnk-1": { "hiddenStoreys": ["22"], "soloStoreyId": null } },
 *     "colorByProperty": { "lnk-1": { "propertySet": "Pset_WallCommon",
 *                                     "propertyName": "IsExternal" } },
 *     "camera": { "position": [x,y,z], "target": [x,y,z] } | null,
 *     "linkTransforms": { "lnk-1": { "translate": [x,y,z], "rotateZ": 30,
 *                                     "scale": 1, "unitScale": 1 } },
 *     "clashes": [{ "id": "clash-1", "linkA": "lnk-1", "elementA": "40",
 *                   "linkB": "lnk-2", "elementB": "41", "kind": "hard",
 *                   "point": [x,y,z], "severity": "high" }],
 *     "section": { "enabled": false, "axis": "y", "offset": 0, "flipped": false }
 *   }
 * }
 * ```
 *
 * **只存链接与视图状态**：IFC 字节/几何永远不进文档（一份项目 JSON 只有
 * 几 KB，可以进 Git）。链接的 `size`/`mtimeMs` 是探测快照：打开项目时宿主
 * 用它判断"文件变了/没了"，重链与重载都据此提示。
 *
 * ## 坐标对齐（M2）：版本 1 + 可选字段，而不是升 version 2
 *
 * 宿主 `project.ts` 当前只接受 `version === 1`，升 2 会让保存/打开直接失败
 * （本任务边界不能改宿主）。因此字段按"可选、缺省 = 单位变换"扩展：
 *
 * - `links[i].transform`：`{ translate:[x,y,z](米), rotateZ(度), scale }`，
 *   `scale > 0`；`links[i].unitScale`：文件单位 → 米，缺省 1（bio-ifc 已把
 *   几何换算成米，所以通常保持 1）；
 * - 项目坐标 = `T · Rz · S(scale × unitScale)` × 文件世界坐标；
 * - 老文档没有这些字段，按单位变换加载，v1 仍能打开。
 *
 * **`view.linkTransforms` 镜像不是冗余**：宿主 v1 的 `readLinks()` 会按固定
 * 字段重建链接记录，`links[i].transform` 这类未知字段在保存时被丢掉。`view`
 * 是宿主原样透传的不透明 JSON（见 `project.ts` 的 `BimProjectDoc.view`），
 * 所以客户端在保存时把同一份变换镜像进 `view.linkTransforms`；打开时优先
 * 用 link 字段，缺失才回退镜像。没有这个镜像，"保存 → 新建 → 打开"会丢
 * 对齐（M2 真机验收专门覆盖这条路径）。
 *
 * ## 版本容错
 *
 * `normalizeProjectDoc()` 不抛异常：畸形文档返回问题清单（字段路径 + 说明），
 * 由调用方决定提示还是拒绝。`view` 里的未知链接 id / 未知构件 id 在恢复时
 * 静默忽略（文件可能被换过，视图只是提示，不该让项目打不开）。
 *
 * **剖切（M2）**：`view.section` 按当前 view 状态惯例随项目文档保存/恢复
 * （与 hidden/camera/clashes 一致；ADR-0058 §4 已在 2026-12-15 裁决视图配置
 * 随项目持久化）。字段损坏时回退“关闭 + 默认轴”，不阻塞项目打开；`axis`
 * 为 `y`（BIM/IFC 是 Y-up，水平剖切即 Y 向）/ `x` / `z`，`offset` 单位米。
 *
 * **按属性着色**：`view.colorByProperty` 只存规则（linkId → 属性集/属性名），
 * 运行时的颜色映射（按属性值计算出的 Map）不是真相、不落盘。打开项目时
 * 按规则重新读取属性值并计算颜色；旧文档缺少该字段时按“没有规则、不着色”
 * 处理。当前选择、悬停等交互状态仍是会话态，不进文档。
 *
 * ## 脏标记
 *
 * 导入/卸载链接、隐藏/隔离/楼层过滤/链接显隐、按属性着色规则变化（应用或
 * 清除）都会 `dirty = true`；保存成功清零；新建清零。**旋转相机不算脏**
 * ——相机只在保存时快照，否则用户随便拖一下视口就出现"未保存"提示，脏标记
 * 会失去意义。当前选择、悬停等会话状态同样不置脏。
 */

import { t } from './i18n.js'
import { createBimClashClient, createBimProjectClient, createIfcClient } from './bim-api.js'
import { createBimStore } from './bim-store.js'
import { normalizeTriangleBudget } from './performance-policy.js'
import {
  IDENTITY_LINK_TRANSFORM,
  cloneLinkTransform,
  composeLinkMatrix,
  isIdentityLinkTransform,
  linkTransformDocFields,
  normalizeLinkTransform,
  transformAabbByMatrix,
} from './link-transform.js'
import { normalizePropertyColorRule, visibleElementCount } from '@building-in-one/bio-bim-view'
import {
  applySectionCutPatch,
  cloneSectionCut,
  createSectionCut,
  normalizeSectionCut,
  sameSectionCut,
} from './section-cut.js'

/** 项目文档的 kind 标识（写死在文件里，作为"这是 bim-project"的凭证）。 */
export const BIM_PROJECT_KIND = 'bim-project'

/** 当前文档版本；结构变化时递增（与宿主 `BIM_PROJECT_VERSION` 一致）。 */
export const BIM_PROJECT_VERSION = 1

/** 未命名项目的显示名。 */
export const DEFAULT_PROJECT_NAME = t("bim.untitled-project")

/** 链接专业枚举（与宿主 `IFC_LINK_DISCIPLINES` 一致）。 */
export const BIM_DISCIPLINES = Object.freeze(['arch', 'struct', 'mep', 'site', 'other'])

/**
 * 同时拉几何的链接数上限。
 *
 * 一个 148 MiB IFC 的会话峰值 RSS 约 2.4 GB（`bio-plugin-ifc/src/service.ts`
 * 实测），三份同时三角化会把整机拖进交换区。默认 **1（串行）**：树全部
 * 立刻出现，几何按导入顺序一份一份到位——用户先看到结构，画面慢慢长出来。
 * 想更快可以在构造时传 `maxConcurrentGeometry: 2`，但不要默认并发。
 */
export const MAX_CONCURRENT_GEOMETRY = 1

/** 空视图状态（新建项目用）。 */
export function emptyProjectView() {
  return {
    hiddenElements: [],
    /** 链接级显隐（树根的"眼睛"）；链接本身仍在项目里，只是视口不画。 */
    hiddenLinks: [],
    isolatedElement: null,
    storeyFilters: {},
    /**
     * 按属性着色规则（linkId → `{ propertySet, propertyName }`）。这里只存
     * 规则：颜色映射由属性值在打开项目时重新计算，不写进文档。
     */
    colorByProperty: {},
    camera: null,
    /**
     * 链接坐标对齐镜像（linkId → 完整变换）：宿主 v1 会丢弃
     * `links[i].transform` 未知字段，这里借 `view` 的不透明透传能力保住
     * 保存 → 打开的对齐（见文件头「坐标对齐」）。
     */
    linkTransforms: {},
    /**
     * 碰撞检查结果（M3）：纯派生数据，随项目文档保存/恢复，避免"每次打开
     * 都要重跑一遍几十秒的碰撞检查"。点击一条会选中两个构件并把相机移到
     * `point`；链接/构件已经不存在时点击静默跳过。
     */
    clashes: [],
    /**
     * 剖切（M2）：随项目文档保存/恢复（`view.section`），关闭时保留
     * offset/axis/flipped，再次开启接着用。
     */
    section: createSectionCut(),
  }
}

/** 新建项目文档（纯数据；store 另负责挂链接）。 */
export function newProject() {
  return {
    kind: BIM_PROJECT_KIND,
    version: BIM_PROJECT_VERSION,
    name: DEFAULT_PROJECT_NAME,
    links: [],
    view: emptyProjectView(),
  }
}

/** 从路径里取文件名（纯字符串，浏览器里没有 node:path）。 */
export function basenameOf(path) {
  const text = typeof path === 'string' ? path.replace(/[\\/]+$/, '') : ''
  const index = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return index >= 0 ? text.slice(index + 1) : text
}

/**
 * 串行/限并发闸门。
 *
 * `acquire()` 返回一个 `release`；调用方 **必须** 在 finally 里释放（链接
 * 会话 store 的几何循环已经这么做）。排队按先来后到，不设超时——几何加载
 * 本身可能几十秒，超时反而会把"还在排队"误报成失败。
 */
export function createSerialGate(limit = MAX_CONCURRENT_GEOMETRY) {
  const max = Number.isInteger(limit) && limit >= 1 ? limit : 1
  let active = 0
  const waiters = []
  const next = () => {
    if (active >= max) return
    const waiter = waiters.shift()
    if (waiter === undefined) return
    active += 1
    waiter()
  }
  return {
    acquire() {
      return new Promise((resolve) => {
        const grant = () => {
          let done = false
          resolve(() => {
            if (done) return
            done = true
            active = Math.max(0, active - 1)
            next()
          })
        }
        if (active < max) {
          active += 1
          grant()
        } else {
          waiters.push(grant)
        }
      })
    },
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function problem(list, path, message) {
  list.push({ path, message })
}

/** 三维坐标点（`[x,y,z]`，有限数）；非法返回 null。 */
function readVector3(value) {
  if (!Array.isArray(value) || value.length < 3) return null
  const result = value.slice(0, 3).map(Number)
  return result.every(Number.isFinite) ? result : null
}

/**
 * 读取/规范化一条碰撞结果（`view.clashes` 与宿主响应用同一套）。
 *
 * 结果只是**派生的缓存**：字段不合法时返回 null 由调用方丢弃，而不是让
 * 整个项目文档打不开（用户手改坏一行 JSON 不该锁住项目）。`problems` 只在
 * 调用方想收集诊断时传入。
 */
function readClash(value, index, problems = null) {
  const at = `view.clashes[${index}]`
  if (!isPlainObject(value)) {
    if (problems !== null) problem(problems, at, t("bim.a-clash-result-must-be-a-json-object"))
    return null
  }
  const readId = (key) => {
    const raw = value[key]
    return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null
  }
  const linkA = readId('linkA')
  const linkB = readId('linkB')
  const elementA = readId('elementA')
  const elementB = readId('elementB')
  const kind = value.kind === 'hard' || value.kind === 'clearance' ? value.kind : null
  const point = readVector3(value.point)
  if (
    linkA === null || linkB === null || elementA === null || elementB === null ||
    kind === null || point === null
  ) {
    if (problems !== null) {
      problem(problems, at, t("bim.a-clash-result-requires-linka-linkb-elementa"))
    }
    return null
  }
  const rawId = readId('id')
  const distance = Number.isFinite(value.distance) && value.distance >= 0
    ? Number(value.distance)
    : undefined
  const severity = typeof value.severity === 'string' && value.severity !== ''
    ? value.severity
    : undefined
  return {
    id: rawId ?? `clash-${index + 1}`,
    linkA,
    elementA,
    linkB,
    elementB,
    kind,
    point,
    ...(distance === undefined ? {} : { distance }),
    ...(severity === undefined ? {} : { severity }),
  }
}

/** 宿主响应的 `clashes` → 规范化数组；非法条目静默丢弃（见 readClash）。 */
function normalizeClashResults(raw) {
  if (!Array.isArray(raw)) return []
  const results = []
  raw.forEach((item, index) => {
    const clash = readClash(item, index)
    if (clash !== null) results.push(clash)
  })
  return results
}

/** 复制一条碰撞结果（快照/文档序列化时不能被调用方改到内部状态）。 */
function cloneClash(clash) {
  return {
    ...clash,
    point: [clash.point[0], clash.point[1], clash.point[2]],
  }
}

/** 宿主响应的 `stats` → 稳定形状（缺字段补 0/false，不让 UI 到处判空）。 */
function normalizeClashStats(raw) {
  if (!isPlainObject(raw)) return null
  const count = (key) => (Number.isFinite(raw[key]) ? Math.max(0, Math.trunc(raw[key])) : 0)
  return {
    links: count('links'),
    elementsA: count('elementsA'),
    elementsB: count('elementsB'),
    pairCandidates: count('pairCandidates'),
    pairsTested: count('pairsTested'),
    trianglesTested: count('trianglesTested'),
    elapsedMs: count('elapsedMs'),
    coordinateSpace: raw.coordinateSpace === 'aligned' ? 'aligned' : 'file',
    truncated: raw.truncated === true,
    truncationReasons: Array.isArray(raw.truncationReasons)
      ? raw.truncationReasons.filter((item) => typeof item === 'string' && item !== '')
      : [],
  }
}

function readLink(value, index, problems) {
  const at = `links[${index}]`
  if (!isPlainObject(value)) {
    problem(problems, at, t("bim.a-link-must-be-a-json-object"))
    return null
  }
  const readString = (key, required = true) => {
    const raw = value[key]
    if (typeof raw !== 'string' || raw.trim() === '') {
      if (required) problem(problems, `${at}.${key}`, t("bim.0-must-be-a-non-empty-string", { 0: key }))
      return undefined
    }
    return raw.trim()
  }
  const id = readString('id')
  const path = readString('path')
  const displayName = readString('displayName')
  const discipline = typeof value.discipline === 'string' ? value.discipline.trim() : ''
  if (discipline !== '' && !BIM_DISCIPLINES.includes(discipline)) {
    problem(problems, `${at}.discipline`, t("bim.the-discipline-must-be-one-of-0-got-1", { 0: BIM_DISCIPLINES.join(' / '), 1: discipline }))
  }
  const optionalNumber = (key) => {
    if (value[key] === undefined) return undefined
    const number = Number(value[key])
    if (!Number.isFinite(number) || number < 0) {
      problem(problems, `${at}.${key}`, t("bim.0-must-be-a-non-negative-number", { 0: key }))
      return undefined
    }
    return number
  }
  const size = optionalNumber('size')
  const mtimeMs = optionalNumber('mtimeMs')
  let sha256
  if (value.sha256 !== undefined) {
    if (typeof value.sha256 !== 'string' || !/^[0-9a-f]{64}$/i.test(value.sha256)) {
      problem(problems, `${at}.sha256`, t("bim.sha256-must-be-a-64-character-hexadecimal-string"))
    } else {
      sha256 = value.sha256.toLowerCase()
    }
  }
  // 坐标对齐：缺省 = 单位变换（老文档无字段）；给了就必须合法。
  const parsedTransform = normalizeLinkTransform(value.transform, value.unitScale)
  if (!parsedTransform.ok) {
    for (const item of parsedTransform.problems) {
      problem(problems, `${at}.${item.field}`, item.message)
    }
  }
  if (id === undefined || path === undefined || displayName === undefined) return null
  return {
    id,
    path,
    displayName,
    discipline: discipline === '' ? 'other' : discipline,
    ...(size === undefined ? {} : { size }),
    ...(mtimeMs === undefined ? {} : { mtimeMs }),
    ...(sha256 === undefined ? {} : { sha256 }),
    // 只有文档确实写了（或写了单位缩放）才带字段；单位变换不落盘。
    ...(parsedTransform.ok && parsedTransform.present
      ? { transform: parsedTransform.transform }
      : {}),
  }
}

function readView(raw, problems) {
  if (raw === undefined || raw === null) return emptyProjectView()
  if (!isPlainObject(raw)) {
    problem(problems, 'view', t("bim.view-must-be-a-json-object"))
    return emptyProjectView()
  }
  const hiddenLinks = []
  if (raw.hiddenLinks !== undefined) {
    if (!Array.isArray(raw.hiddenLinks)) {
      problem(problems, 'view.hiddenLinks', t("bim.hiddenlinks-must-be-an-array"))
    } else {
      for (const id of raw.hiddenLinks) {
        if (typeof id === 'string' && id !== '') hiddenLinks.push(id)
        else problem(problems, 'view.hiddenLinks', t("bim.a-link-id-must-be-a-string"))
      }
    }
  }

  const hiddenElements = []
  if (raw.hiddenElements !== undefined) {
    if (!Array.isArray(raw.hiddenElements)) {
      problem(problems, 'view.hiddenElements', t("bim.hiddenelements-must-be-an-array"))
    } else {
      raw.hiddenElements.forEach((item, index) => {
        if (
          isPlainObject(item) &&
          typeof item.linkId === 'string' &&
          item.linkId !== '' &&
          typeof item.elementId === 'string' &&
          item.elementId !== ''
        ) {
          hiddenElements.push({ linkId: item.linkId, elementId: item.elementId })
        } else {
          problem(
            problems,
            `view.hiddenElements[${index}]`,
            t("bim.a-hidden-item-needs-non-empty-linkid-elementid"),
          )
        }
      })
    }
  }

  let isolatedElement = null
  if (raw.isolatedElement !== undefined && raw.isolatedElement !== null) {
    const item = raw.isolatedElement
    if (
      isPlainObject(item) &&
      typeof item.linkId === 'string' &&
      item.linkId !== '' &&
      typeof item.elementId === 'string' &&
      item.elementId !== ''
    ) {
      isolatedElement = { linkId: item.linkId, elementId: item.elementId }
    } else {
      problem(problems, 'view.isolatedElement', t("bim.an-isolated-item-needs-non-empty-linkid"))
    }
  }

  const storeyFilters = {}
  if (raw.storeyFilters !== undefined) {
    if (!isPlainObject(raw.storeyFilters)) {
      problem(problems, 'view.storeyFilters', t("bim.storeyfilters-must-be-an-object-linkid-filter"))
    } else {
      for (const [linkId, filter] of Object.entries(raw.storeyFilters)) {
        if (!isPlainObject(filter)) {
          problem(problems, `view.storeyFilters.${linkId}`, t("bim.a-storey-filter-must-be-a-json-object"))
          continue
        }
        const hiddenStoreys = []
        if (filter.hiddenStoreys !== undefined) {
          if (!Array.isArray(filter.hiddenStoreys)) {
            problem(
              problems,
              `view.storeyFilters.${linkId}.hiddenStoreys`,
              t("bim.hiddenstoreys-must-be-an-array"),
            )
          } else {
            for (const id of filter.hiddenStoreys) {
              if (typeof id === 'string' && id !== '') hiddenStoreys.push(id)
              else problem(problems, `view.storeyFilters.${linkId}.hiddenStoreys`, t("bim.a-storey-id-must-be-a-string"))
            }
          }
        }
        const soloStoreyId = typeof filter.soloStoreyId === 'string' && filter.soloStoreyId !== ''
          ? filter.soloStoreyId
          : null
        storeyFilters[linkId] = { hiddenStoreys, soloStoreyId }
      }
    }
  }

  // 按属性着色规则：只恢复 (属性集, 属性名)，颜色由打开项目时重新计算。
  // 畸形条目直接丢弃（与剖切一致）：损坏的展示状态不该让项目打不开。
  const colorByProperty = {}
  if (raw.colorByProperty !== undefined && raw.colorByProperty !== null) {
    if (isPlainObject(raw.colorByProperty)) {
      for (const [linkId, value] of Object.entries(raw.colorByProperty)) {
        if (typeof linkId !== 'string' || linkId === '') continue
        const rule = normalizePropertyColorRule(value)
        if (rule !== null) colorByProperty[linkId] = rule
      }
    }
  }

  let camera = null
  if (raw.camera !== undefined && raw.camera !== null) {
    const position = readVector3(raw.camera?.position)
    const target = readVector3(raw.camera?.target)
    if (position === null || target === null) {
      problem(problems, 'view.camera', t("bim.camera-needs-position-and-target-each-three"))
    } else {
      camera = { position, target }
    }
  }

  // 链接坐标对齐镜像：与 links[i].transform 同一套校验；畸形条目记问题，
  // 合法条目在 normalizeProjectDoc 里回填到缺少 link 字段的链接上。
  const linkTransforms = {}
  if (raw.linkTransforms !== undefined) {
    if (!isPlainObject(raw.linkTransforms)) {
      problem(problems, 'view.linkTransforms', t("bim.linktransforms-must-be-an-object-linkid"))
    } else {
      for (const [linkId, value] of Object.entries(raw.linkTransforms)) {
        if (typeof linkId !== 'string' || linkId === '') {
          problem(problems, 'view.linkTransforms', t("bim.a-link-id-must-be-a-non-empty-string"))
          continue
        }
        const parsed = normalizeLinkTransform(value)
        if (!parsed.ok) {
          for (const item of parsed.problems) {
            problem(problems, `view.linkTransforms.${linkId}.${item.field}`, item.message)
          }
          continue
        }
        if (parsed.present) linkTransforms[linkId] = parsed.transform
      }
    }
  }

  // 碰撞结果（M3）：派生缓存，逐条容错；非法条目丢弃但不阻塞项目打开。
  const clashes = []
  if (raw.clashes !== undefined) {
    if (!Array.isArray(raw.clashes)) {
      problem(problems, 'view.clashes', t("bim.clashes-must-be-an-array"))
    } else {
      raw.clashes.forEach((item, index) => {
        const clash = readClash(item, index)
        if (clash !== null) clashes.push(clash)
      })
    }
  }

  // 剖切（M2）：显示状态，按现有 view 惯例持久化；损坏时回退默认（不阻塞打开）。
  const section = normalizeSectionCut(raw.section)

  return {
    hiddenElements,
    hiddenLinks,
    isolatedElement,
    storeyFilters,
    colorByProperty,
    camera,
    linkTransforms,
    clashes,
    section,
  }
}

/**
 * 校验并规范化项目文档。
 *
 * @returns {{ok:true, doc:object}|{ok:false, problems:Array<{path:string,message:string}>}}
 */
export function normalizeProjectDoc(value) {
  const problems = []
  if (!isPlainObject(value)) {
    return { ok: false, problems: [{ path: '', message: t("bim.a-project-file-must-be-a-json-object") }] }
  }
  if (value.kind !== BIM_PROJECT_KIND) {
    problems.push({ path: 'kind', message: t("bim.kind-must-be-0", { 0: BIM_PROJECT_KIND }) })
  }
  if (value.version !== BIM_PROJECT_VERSION) {
    problems.push({ path: 'version', message: t("bim.version-must-be-0", { 0: BIM_PROJECT_VERSION }) })
  }
  let name = DEFAULT_PROJECT_NAME
  if (value.name !== undefined) {
    if (typeof value.name !== 'string') problem(problems, 'name', t("bim.name-must-be-a-string"))
    else if (value.name.trim() !== '') name = value.name.trim()
  }
  const links = []
  if (!Array.isArray(value.links)) {
    problem(problems, 'links', t("bim.links-must-be-an-array"))
  } else {
    value.links.forEach((item, index) => {
      const link = readLink(item, index, problems)
      if (link !== null) links.push(link)
    })
    const seenPaths = new Set()
    for (const link of links) {
      if (seenPaths.has(link.path)) {
        problem(problems, 'links', t("bim.duplicate-path-not-allowed-0", { 0: link.path }))
      }
      seenPaths.add(link.path)
    }
  }
  const view = readView(value.view, problems)
  // 宿主保存时会丢弃 links[i].transform（未知字段），所以打开时允许从 view
  // 镜像回填；link 字段优先（未来宿主若透传，镜像就不会被用到）。
  for (const link of links) {
    if (link.transform !== undefined) continue
    const mirrored = view.linkTransforms[link.id]
    if (mirrored !== undefined) link.transform = cloneLinkTransform(mirrored)
  }
  if (problems.length > 0) return { ok: false, problems }
  return {
    ok: true,
    doc: {
      kind: BIM_PROJECT_KIND,
      version: BIM_PROJECT_VERSION,
      name,
      links,
      view,
    },
  }
}

function sameIds(left, right) {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false
  return true
}

function projectInitialState() {
  return {
    status: 'idle',
    error: null,
    projectPath: null,
    hasOpenedProject: false,
    name: DEFAULT_PROJECT_NAME,
    dirty: false,
    links: [],
    selection: {
      entries: [],
      primaryLinkId: null,
      primaryElementId: null,
      primaryElement: null,
    },
    query: '',
    collapsedLinks: new Set(),
    visibleCount: 0,
    /** 「导入 IFC」进行中：功能区据此禁用按钮，避免重复提交。 */
    importing: false,
    /** 碰撞结果（M3；随项目文档 view.clashes 持久化）。 */
    clashes: [],
    /** 碰撞计算状态：idle / running / error（功能区与结果面板共用）。 */
    clashStatus: 'idle',
    clashError: null,
    /** 最近一次碰撞统计（宿主 ClashStats 的稳定子集）。 */
    clashStats: null,
    /** 剖切（M2；随项目文档 view.section 持久化）。 */
    section: createSectionCut(),
    revision: 0,
  }
}

/**
 * 创建项目 store。
 *
 * @param {{
 *   notify?: (message: string, kind?: string) => void,
 *   fetchImpl?: Function,
 *   ifcClient?: ReturnType<import('./bim-api.js').createIfcClient>,
 *   projectClient?: ReturnType<import('./bim-api.js').createBimProjectClient>,
 *   createLinkClient?: (linkId: string) => ReturnType<import('./bim-api.js').createIfcClient>,
 *   createSessionStore?: (options: object) => ReturnType<import('./bim-store.js').createBimStore>,
 *   clashClient?: { run: (request: object) => Promise<object> },
 *   maxConcurrentGeometry?: number,
 * }} options
 */
export function createProjectStore(options = {}) {
  const notify = options.notify ?? (() => {})
  const ifcClient = options.ifcClient ?? createIfcClient({ fetchImpl: options.fetchImpl })
  const projectClient =
    options.projectClient ?? createBimProjectClient({ fetchImpl: options.fetchImpl })
  const createLinkClient =
    options.createLinkClient ??
    ((linkId) => ifcClient.withLink(linkId))
  const createSessionStore = options.createSessionStore ?? createBimStore
  const clashClient = options.clashClient ?? createBimClashClient({ fetchImpl: options.fetchImpl })
  const geometryGate = createSerialGate(options.maxConcurrentGeometry ?? MAX_CONCURRENT_GEOMETRY)
  /** 传给每个链接会话的大模型性能配置（三角预算 / 不可见楼层缓存上限 / 重试节奏）。 */
  const sessionGeometryOptions = {
    ...(options.geometryTriangleBudget === undefined
      ? {}
      : { triangleBudget: normalizeTriangleBudget(options.geometryTriangleBudget) }),
    ...(options.geometryStoreyCacheLimit === undefined
      ? {}
      : { maxCachedStoreys: options.geometryStoreyCacheLimit }),
    ...(options.geometryRetryDelayMs === undefined
      ? {}
      : { geometryRetryDelayMs: options.geometryRetryDelayMs }),
    ...(options.geometryRetryMaxDelayMs === undefined
      ? {}
      : { geometryRetryMaxDelayMs: options.geometryRetryMaxDelayMs }),
  }
  /** 项目级三角预算（供视口同步给 provider；缺省用客户端默认值）。 */
  const triangleBudget = normalizeTriangleBudget(options.geometryTriangleBudget)

  const listeners = new Set()
  /** linkId → { meta, visible, store, unsubscribe, lastSelection } } */
  const links = new Map()
  let state = projectInitialState()
  let primaryRef = null
  let viewport = null
  let pendingCamera = null
  let projectError = null
  let openingProject = false

  function getState() {
    return state
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {}
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function errorOf(error) {
    return {
      code: typeof error?.code === 'string' ? error.code : 'unknown-error',
      message: error instanceof Error ? error.message : String(error),
    }
  }

  function capture(entry) {
    const session = entry.store.getState()
    return {
      id: entry.meta.id,
      path: entry.meta.path,
      displayName: entry.meta.displayName,
      discipline: entry.meta.discipline,
      size: entry.meta.size,
      mtimeMs: entry.meta.mtimeMs,
      ...(entry.meta.sha256 === undefined ? {} : { sha256: entry.meta.sha256 }),
      summary: session.summary ?? entry.meta.summary ?? null,
      visible: entry.visible !== false,
      status: session.status,
      error: session.error,
      tree: session.tree,
      index: session.index,
      chunks: session.chunks,
      pages: session.pages,
      geometry: session.geometry,
      collapsed: session.collapsed,
      hiddenStoreys: session.hiddenStoreys,
      hiddenElements: session.hiddenElements,
      soloStoreyId: session.soloStoreyId,
      isolatedId: session.isolatedId,
      selectedIds: session.selectedIds,
      selectedElement: session.selectedElement,
      selectedElements: session.selectedElements,
      propertySets: session.propertySets,
      propertiesLoading: session.propertiesLoading,
      propertiesError: session.propertiesError,
      /** 按属性着色：目录 + 当前规则/颜色映射（规则落盘，颜色映射是派生）。 */
      propertyCatalog: session.propertyCatalog,
      propertyCatalogLoading: session.propertyCatalogLoading,
      propertyCatalogError: session.propertyCatalogError,
      colorByProperty: session.colorByProperty,
      colorByPropertyLoading: session.colorByPropertyLoading,
      colorByPropertyError: session.colorByPropertyError,
      /** 链接坐标对齐（完整变换；视口 provider 直接消费）。 */
      transform: cloneLinkTransform(entry.transform),
    }
  }

  function deriveSelection() {
    const entries = []
    for (const [linkId, entry] of links) {
      const session = entry.store.getState()
      for (const element of session.selectedElements) {
        entries.push({
          linkId,
          elementId: element.id,
          element,
          displayName: entry.meta.displayName,
          discipline: entry.meta.discipline,
        })
      }
    }
    const primary = primaryRef === null
      ? null
      : entries.find(
          (item) => item.linkId === primaryRef.linkId && item.elementId === primaryRef.elementId,
        ) ?? null
    return {
      entries,
      primaryLinkId: primary === null ? null : primary.linkId,
      primaryElementId: primary === null ? null : primary.elementId,
      primaryElement: primary === null ? null : primary.element,
    }
  }

  function countVisible() {
    let count = 0
    for (const entry of links.values()) {
      if (entry.visible === false) continue
      const session = entry.store.getState()
      if (session.index === null) continue
      count += visibleElementCount(session.index, session)
    }
    return count
  }

  /** 重算派生状态并通知订阅者。所有项目级修改都必须从这里出去。 */
  function commit(patch = undefined) {
    if (patch !== undefined) state = { ...state, ...patch }
    const snapshots = []
    let opening = false
    for (const [linkId, entry] of links) {
      snapshots.push(capture(entry))
      if (entry.store.getState().status === 'opening') opening = true
    }
    const status = openingProject
      ? 'opening'
      : links.size === 0
        ? projectError === null ? 'idle' : 'error'
        : opening ? 'loading' : 'open'
    state = {
      ...state,
      status,
      error: projectError,
      links: snapshots,
      selection: deriveSelection(),
      visibleCount: countVisible(),
      revision: state.revision + 1,
    }
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch (error) {
        console.error('[bio-plugin-bim] 项目订阅者刷新失败', error)
      }
    }
  }

  function markDirty() {
    if (state.dirty) return
    commit({ dirty: true })
  }

  function entryOf(linkId) {
    return typeof linkId === 'string' ? links.get(linkId) ?? null : null
  }

  /** 子 store 变化：更新主选中指针 + 重算项目状态。 */
  let batchingChildUpdates = false

  function onChildChange(linkId) {
    const entry = links.get(linkId)
    if (entry === undefined) return
    const session = entry.store.getState()
    if (!sameIds(entry.lastSelection.ids, session.selectedIds)) {
      if (session.selectedIds.length > 0 && session.selectedId !== null) {
        primaryRef = { linkId, elementId: session.selectedId }
      } else if (primaryRef !== null && primaryRef.linkId === linkId) {
        primaryRef = null
      }
      entry.lastSelection = {
        ids: [...session.selectedIds],
        primary: session.selectedId,
      }
    }
    if (!batchingChildUpdates) commit()
  }

  function releaseEntry(entry) {
    entry.unsubscribe?.()
    entry.store.detach()
    entry.store.dispose()
    links.delete(entry.meta.id)
    if (primaryRef !== null && primaryRef.linkId === entry.meta.id) primaryRef = null
  }

  /** 清空客户端链接（宿主注册表是否保留由调用方决定，见 newProject 注释）。 */
  function clearLinks() {
    for (const entry of [...links.values()]) releaseEntry(entry)
    primaryRef = null
    pendingCamera = null
  }

  // ── 链接 ─────────────────────────────────────────────────────

  /**
   * 把一个宿主链接记录挂进项目并开始读树/几何。
   *
   * `storedView` 是项目文档里属于这条链接的视图状态（楼层过滤/隐藏/隔离），
   * 树读完后立刻恢复；未知 id 静默忽略。`storedTransform` 是项目文档里的
   * 坐标对齐（缺省 = 单位变换），在首次 commit 前就写好，视口 provider 不会
   * 先按单位变换画一帧再跳。
   */
  async function attachRecord(record, storedView = null, storedTransform = null) {
    const linkId = record.id
    const existing = links.get(linkId)
    if (existing !== undefined) return existing
    const meta = {
      id: linkId,
      path: typeof record.path === 'string' ? record.path : '',
      displayName:
        typeof record.displayName === 'string' && record.displayName !== ''
          ? record.displayName
          : basenameOf(record.path),
      discipline: typeof record.discipline === 'string' ? record.discipline : 'other',
      ...(Number.isFinite(record.size) ? { size: record.size } : {}),
      ...(Number.isFinite(record.mtimeMs) ? { mtimeMs: record.mtimeMs } : {}),
      ...(typeof record.sha256 === 'string' ? { sha256: record.sha256 } : {}),
      summary: record.summary ?? null,
    }
    const store = createSessionStore({
      link: meta,
      client: createLinkClient(linkId),
      notify,
      geometryGate,
      ...sessionGeometryOptions,
    })
    const entry = {
      meta,
      visible: true,
      store,
      unsubscribe: null,
      lastSelection: { ids: [], primary: null },
      transform: storedTransform === null
        ? cloneLinkTransform(IDENTITY_LINK_TRANSFORM)
        : cloneLinkTransform(storedTransform),
    }
    links.set(linkId, entry)
    entry.unsubscribe = store.subscribe(() => onChildChange(linkId))
    commit()
    await store.attach({ ...meta, summary: meta.summary })
    if (storedView !== null) await applyLinkView(store, storedView)
    if (links.get(linkId) === entry) commit()
    return entry
  }

  async function applyLinkView(store, view) {
    if (view === null || typeof view !== 'object') return
    if (view.storeyFilters !== undefined && view.storeyFilters !== null) {
      store.restoreStoreyFilter(view.storeyFilters)
    }
    if (Array.isArray(view.hiddenElements) && view.hiddenElements.length > 0) {
      store.restoreHiddenElements(view.hiddenElements)
    }
    if (typeof view.isolatedElement === 'string' && view.isolatedElement !== '') {
      store.setIsolatedElement(view.isolatedElement)
    }
    // 按属性着色：文档只存规则，这里重新读取属性值计算颜色（失败不阻塞打开）。
    if (view.colorByProperty !== null && view.colorByProperty !== undefined) {
      const result = await store.applyPropertyColor(view.colorByProperty)
      if (result?.ok === false && result.error?.code !== 'cancelled') {
        notify(t("bim.failed-to-restore-coloring-by-ifc-type-0", { 0: result.error?.message ?? t('bim.unknown-reason') }), 'warn')
      }
    }
  }

  /**
   * 导入一个 IFC 链接（「文件」组的「导入 IFC」）。
   *
   * 同路径去重：宿主返回已有记录（同一个 id）时视为"已在项目中"，不重复
   * 追加；新链接追加到末尾，成功后 dirty = true。
   */
  /**
   * 宿主注册表里按路径找链接记录；找不到返回 null。
   *
   * 导入前先查一次列表，而不是直接 POST：宿主对"同路径、不同显示名/专业"
   * 回 409 `ifc-link-duplicate`（它不会静默改已有记录）。用户在新建项目后
   * 重新导入同一路径时，注册表里可能还留着上一轮的默认显示名——直接 POST
   * 会失败，先按路径复用才是幂等的。
   */
  async function findHostLinkByPath(path) {
    try {
      const listed = await ifcClient.listLinks()
      const records = Array.isArray(listed?.links) ? listed.links : []
      return records.find((item) => item?.path === path) ?? null
    } catch (error) {
      console.warn('[bio-plugin-bim] 读取链接列表失败', error)
      return null
    }
  }

  async function importLink(path, meta = {}) {
    const text = typeof path === 'string' ? path.trim() : ''
    if (text === '') {
      notify(t("bim.importing-an-ifc-needs-a-file-path"), 'warn')
      return { added: false, link: null }
    }
    commit({ importing: true })
    try {
      return await importLinkInner(text, meta)
    } finally {
      commit({ importing: false })
    }
  }

  /**
   * 导入上传的 IFC（M4：Web 端浏览器文件选择）。
   *
   * `source` 是统一文件 IO 的 upload 载荷；宿主把内容寻址落到数据目录再按
   * 真实路径进注册表，所以同内容重复上传仍命中"已经在项目里"。其余流程
   * （显示名/专业覆盖、挂几何、dirty、提示）与路径导入共用 `finishImport`。
   *
   * @param {object} source 上传来源
   * @param {{ displayName?: string, discipline?: string }} [meta]
   */
  async function importLinkSource(source, meta = {}) {
    if (source === null || typeof source !== 'object') {
      notify(t("bim.importing-an-ifc-needs-a-file"), 'warn')
      return { added: false, link: null }
    }
    commit({ importing: true })
    try {
      let link
      try {
        const record = await ifcClient.addLinkSource(source, {
          ...(meta.discipline === undefined ? {} : { discipline: meta.discipline }),
          ...(meta.displayName === undefined ? {} : { displayName: meta.displayName }),
        })
        link = record?.link ?? record
      } catch (error) {
        const info = errorOf(error)
        notify(t("bim.ifc-import-failed-0", { 0: info.message }), 'error')
        return { added: false, link: null, error: info }
      }
      return finishImport(link, meta)
    } finally {
      commit({ importing: false })
    }
  }

  async function importLinkInner(text, meta) {
    let link
    try {
      const existing = await findHostLinkByPath(text)
      if (existing !== null) {
        link = existing
      } else {
        const record = await ifcClient.addLink(text, {
          ...(meta.discipline === undefined ? {} : { discipline: meta.discipline }),
          ...(meta.displayName === undefined ? {} : { displayName: meta.displayName }),
        })
        link = record?.link ?? record
      }
    } catch (error) {
      const info = errorOf(error)
      notify(t("bim.ifc-import-failed-0", { 0: info.message }), 'error')
      return { added: false, link: null, error: info }
    }
    return finishImport(link, meta)
  }

  /** 导入后半段：校验记录、按本次填写的显示名/专业覆盖、挂到项目。 */
  async function finishImport(link, meta) {
    if (link === null || typeof link !== 'object' || typeof link.id !== 'string') {
      notify(t("bim.ifc-import-failed-the-server-returned-no-link"), 'error')
      return { added: false, link: null }
    }
    // 显示名/专业以用户这次填写的为准（宿主记录只有默认 basename）。
    const displayName =
      typeof meta.displayName === 'string' && meta.displayName.trim() !== ''
        ? meta.displayName.trim()
        : link.displayName
    const discipline =
      typeof meta.discipline === 'string' && meta.discipline !== ''
        ? meta.discipline
        : link.discipline
    const existing = links.get(link.id)
    if (existing !== undefined) {
      notify(t("bim.0-is-already-in-the-project-and-was-not", { 0: existing.meta.displayName }), 'info')
      return { added: false, link: existing.meta }
    }
    const entry = await attachRecord({ ...link, displayName, discipline })
    markDirty()
    commit()
    notify(t("bim.imported-0", { 0: entry.meta.displayName }), 'info')
    return { added: true, link: entry.meta }
  }

  /**
   * 卸载一个链接（「卸载 IFC」）。
   *
   * 先 DELETE 再动本地状态：删除失败时链接、树、几何全部保留，错误 toast 由
   * 调用方/商店显示——用户不会看到"列表没了但服务端还开着会话"的半截状态。
   */
  async function unloadLink(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) return false
    try {
      await ifcClient.removeLink(linkId)
    } catch (error) {
      const info = errorOf(error)
      notify(t("bim.failed-to-unload-0-1", { 0: entry.meta.displayName, 1: info.message }), 'error')
      return false
    }
    const name = entry.meta.displayName
    releaseEntry(entry)
    markDirty()
    commit()
    notify(t("bim.unloaded-0", { 0: name }), 'info')
    return true
  }

  // ── 项目文档 ─────────────────────────────────────────────────

  /** 收集当前视图状态（保存用；相机取视口当前姿态）。 */
  function collectView() {
    const hiddenElements = []
    const hiddenLinks = []
    const storeyFilters = {}
    const colorByProperty = {}
    const linkTransforms = {}
    let isolatedElement = null
    for (const [linkId, entry] of links) {
      if (entry.visible === false) hiddenLinks.push(linkId)
      const session = entry.store.getState()
      for (const elementId of session.hiddenElements) hiddenElements.push({ linkId, elementId })
      if (
        session.hiddenStoreys.size > 0 ||
        session.soloStoreyId !== null
      ) {
        storeyFilters[linkId] = {
          hiddenStoreys: [...session.hiddenStoreys],
          soloStoreyId: session.soloStoreyId,
        }
      }
      if (session.isolatedId !== null) isolatedElement = { linkId, elementId: session.isolatedId }
      // 只写规则（属性集/属性名）；颜色的运行时结果由打开项目时重算。
      if (session.colorByProperty !== null) {
        colorByProperty[linkId] = {
          propertySet: session.colorByProperty.propertySet,
          propertyName: session.colorByProperty.propertyName,
        }
      }
      // 镜像一份到 view：宿主 v1 会丢弃 links[i].transform（见文件头）。
      if (!isIdentityLinkTransform(entry.transform)) {
        linkTransforms[linkId] = cloneLinkTransform(entry.transform)
      }
    }
    const camera = getCamera() ?? pendingCamera
    return {
      hiddenElements,
      hiddenLinks,
      isolatedElement,
      storeyFilters,
      colorByProperty,
      camera: camera ?? null,
      linkTransforms,
      // 碰撞结果是派生缓存：随项目文档走，打开时直接恢复（见文件头）。
      clashes: state.clashes.map(cloneClash),
      // 剖切状态按现有 view 惯例持久化（见文件头“剖切”）。
      section: cloneSectionCut(state.section),
    }
  }

  /** 当前项目文档（`bim-project` version 1）。 */
  function toDoc() {
    return {
      kind: BIM_PROJECT_KIND,
      version: BIM_PROJECT_VERSION,
      name: state.name,
      links: [...links.values()].map((entry) => ({
        id: entry.meta.id,
        path: entry.meta.path,
        displayName: entry.meta.displayName,
        discipline: entry.meta.discipline,
        ...(entry.meta.size === undefined ? {} : { size: entry.meta.size }),
        ...(entry.meta.mtimeMs === undefined ? {} : { mtimeMs: entry.meta.mtimeMs }),
        ...(entry.meta.sha256 === undefined ? {} : { sha256: entry.meta.sha256 }),
        ...linkTransformDocFields(entry.transform),
      })),
      view: collectView(),
    }
  }

  /**
   * 新建项目：清空链接/选择/视图，dirty = false（不删磁盘文件）。
   *
   * 这里**不**调用 DELETE 关闭宿主注册表里的链接：用户可以立刻重新导入同一
   * 路径（按路径复用记录，不重复解析），宿主自己的 LRU（默认 3 个会话）会
   * 回收多余会话。真正释放某个链接走 `unloadLink()`（DELETE + 关会话）。
   */
  function resetProject() {
    clearLinks()
    projectError = null
    state = { ...projectInitialState(), revision: state.revision + 1 }
    commit({ projectPath: null, name: DEFAULT_PROJECT_NAME, dirty: false, query: '', importing: false })
    notify(t("bim.created-a-new-project"), 'info')
  }

  /** 路径 → 文件名（去扩展名）作为项目名。 */
  function nameFromPath(path) {
    const base = basenameOf(path)
    return base.replace(/\.(biobim\.)?json$/i, '') || DEFAULT_PROJECT_NAME
  }

  /** Web 端通过浏览器下载完成「另存为」后清除脏状态（仍保持 projectPath=null，ADR-0083 P2-6）。 */
  function markDownloaded() {
    if (!state.dirty) return
    commit({ dirty: false })
  }

  /** 保存/另存为：`path` 为空时用当前路径。成功后 dirty = false。 */
  async function saveProject(path) {
    const target = typeof path === 'string' && path.trim() !== '' ? path.trim() : state.projectPath
    if (target === null || target === '') {
      notify(t("bim.use-save-as-first-to-choose-a-project-file-path"), 'warn')
      return false
    }
    try {
      const result = await projectClient.saveProject(target, toDoc())
      const savedPath = typeof result?.path === 'string' ? result.path : target
      projectError = null
      commit({
        projectPath: savedPath,
        name: state.name === DEFAULT_PROJECT_NAME ? nameFromPath(savedPath) : state.name,
        dirty: false,
      })
      notify(t("bim.project-saved-0", { 0: savedPath }), 'info')
      return true
    } catch (error) {
      const info = errorOf(error)
      projectError = info
      notify(t("bim.failed-to-save-the-project-0", { 0: info.message }), 'error')
      commit()
      return false
    }
  }

  /**
   * 打开项目文档的公共流程。
   *
   * 宿主读文档（或解析上传文本）+ 逐链接 stat 探测（不打开 IFC）→ 客户端按
   * 探测结果处理缺失（`reconnect` 回调让用户改路径）/内容变化（toast 提示
   * 重读）→ 按路径挂链接（复用在注册表里的同路径记录，避免重复解析）→
   * 恢复视图。
   */
  async function openProjectFlow({ request, label, path, reconnect }) {
    openingProject = true
    projectError = null
    commit()
    try {
      const result = await request()
      const rawDoc = result?.doc
      const normalized = normalizeProjectDoc(rawDoc)
      if (!normalized.ok) {
        throw Object.assign(new Error(formatDocProblems(normalized.problems)), {
          code: 'bim-project-invalid',
        })
      }
      const doc = normalized.doc
      clearLinks()
      const probes = Array.isArray(result?.links) ? result.links : []
      let hostLinks = []
      try {
        const listed = await ifcClient.listLinks()
        hostLinks = Array.isArray(listed?.links) ? listed.links : []
      } catch (error) {
        // 列表失败不阻塞：下面按路径逐个 add（宿主同路径去重是幂等的）。
        console.warn('[bio-plugin-bim] 读取链接列表失败', error)
      }
      for (const docLink of doc.links) {
        const probe = probes.find((item) => item?.id === docLink.id) ?? null
        // 优先使用服务端按 workspaceRoot 解析出的绝对路径，避免相对路径在 cwd != workspaceRoot 时打开失败（ADR-0083 P2-5）。
        let pathForLink =
          typeof probe?.resolvedPath === 'string' && probe.resolvedPath !== ''
            ? probe.resolvedPath
            : docLink.path
        if (probe !== null && probe.status === 'missing') {
          if (reconnect === null) {
            notify(t("bim.skipped-link-0-file-not-found-1", { 0: docLink.displayName, 1: docLink.path }), 'warn')
            continue
          }
          const replacement = await reconnect({ link: docLink, probe })
          if (typeof replacement !== 'string' || replacement.trim() === '') {
            notify(t("bim.skipped-missing-link-0", { 0: docLink.displayName }), 'warn')
            continue
          }
          pathForLink = replacement.trim()
        } else if (probe !== null && probe.status === 'changed') {
          notify(t("bim.the-file-for-0-has-changed-reloading", { 0: docLink.displayName }), 'info')
        }
        try {
          const record = await resolveHostLink(hostLinks, pathForLink, docLink)
          await attachRecord(record, viewForLink(doc.view, docLink.id), docLink.transform ?? null)
        } catch (error) {
          notify(t("bim.failed-to-open-link-0-1", { 0: docLink.displayName, 1: errorOf(error).message }), 'error')
        }
      }
      applyProjectView(doc.view)
      projectError = null
      state = {
        ...state,
        // 上传来源没有磁盘路径：projectPath 为 null，保存时先走「另存为」；hasOpenedProject 允许保存空项目（ADR-0083 P2-6）。
        projectPath: typeof result?.path === 'string' ? result.path : path,
        hasOpenedProject: true,
        name: doc.name,
        dirty: false,
        query: '',
        collapsedLinks: new Set(),
      }
      commit()
      notify(t("bim.project-opened-0", { 0: state.projectPath ?? label }), 'info')
      return true
    } catch (error) {
      const info = errorOf(error)
      projectError = info
      notify(t("bim.failed-to-open-the-project-0", { 0: info.message }), 'error')
      commit()
      return false
    } finally {
      openingProject = false
      commit()
    }
  }

  /**
   * 打开项目文档（按宿主本机路径）。
   *
   * @param {string} path 项目文档路径
   * @param {{ reconnect?: (context: {link: object, probe: object}) => Promise<string|null> }} [openOptions]
   */
  async function openProject(path, openOptions = {}) {
    const target = typeof path === 'string' ? path.trim() : ''
    if (target === '') {
      notify(t("bim.specify-a-project-file-path"), 'warn')
      return false
    }
    return openProjectFlow({
      request: () => projectClient.openProject(target),
      label: target,
      path: target,
      reconnect: typeof openOptions.reconnect === 'function' ? openOptions.reconnect : null,
    })
  }

  /**
   * 打开上传的项目文档（M4：Web 端浏览器文件选择）。
   *
   * `source` 是统一文件 IO 的 upload 载荷（`{kind:'upload', name, bytesBase64}`）；
   * 宿主校验并解析文本后返回 `{doc, links}`，没有磁盘路径。保存时会先要求
   * 「另存为」。文档里链接的缺失/变化处理与按路径打开完全一致。
   *
   * @param {object} source 上传来源
   * @param {{ name?: string, reconnect?: (context: {link: object, probe: object}) => Promise<string|null> }} [openOptions]
   */
  async function openProjectSource(source, openOptions = {}) {
    const name =
      typeof openOptions.name === 'string' && openOptions.name.trim() !== ''
        ? openOptions.name.trim()
        : t("bim.uploaded-project-file")
    return openProjectFlow({
      request: () => projectClient.openProjectSource(source),
      label: name,
      path: null,
      reconnect: typeof openOptions.reconnect === 'function' ? openOptions.reconnect : null,
    })
  }

  /**
   * 按路径找宿主注册表里的链接记录；没有就导入。
   *
   * 不能在"已存在但显示名不同"时再 POST：宿主对同路径不同显示名回 409
   * `ifc-link-duplicate`，那会让打开项目直接失败。所以先按路径匹配记录，
   * 显示名/专业用项目文档里的那份（树里显示的是项目意图，不是宿主默认值）。
   */
  async function resolveHostLink(hostLinks, path, docLink) {
    const absolute = typeof path === 'string' ? path.trim() : ''
    const found = hostLinks.find((item) => item?.path === absolute)
    if (found !== undefined) {
      return { ...found, displayName: docLink.displayName, discipline: docLink.discipline }
    }
    const added = await ifcClient.addLink(absolute, {
      discipline: docLink.discipline,
      displayName: docLink.displayName,
    })
    const record = added?.link ?? added
    hostLinks.push(record)
    return record
  }

  function viewForLink(view, docLinkId) {
    if (view === null || typeof view !== 'object') return null
    const hiddenElements = []
    for (const item of Array.isArray(view.hiddenElements) ? view.hiddenElements : []) {
      if (item?.linkId === docLinkId) hiddenElements.push(item.elementId)
    }
    const storeyFilters = view.storeyFilters?.[docLinkId] ?? null
    const isolated = view.isolatedElement?.linkId === docLinkId
      ? view.isolatedElement.elementId
      : null
    const colorByProperty = view.colorByProperty?.[docLinkId] ?? null
    if (
      hiddenElements.length === 0 &&
      storeyFilters === null &&
      isolated === null &&
      colorByProperty === null
    ) {
      return null
    }
    return { hiddenElements, storeyFilters, isolatedElement: isolated, colorByProperty }
  }

  function applyProjectView(view) {
    if (view === null || typeof view !== 'object') return
    if (Array.isArray(view.hiddenLinks)) {
      for (const linkId of view.hiddenLinks) {
        const entry = entryOf(linkId)
        if (entry !== null) entry.visible = false
      }
    }
    if (view.isolatedElement !== null && view.isolatedElement !== undefined) {
      const entry = entryOf(view.isolatedElement.linkId)
      if (entry !== null) entry.store.setIsolatedElement(view.isolatedElement.elementId)
    }
    if (view.camera !== null && view.camera !== undefined) {
      pendingCamera = view.camera
      tryApplyCamera()
    }
    // 结果随项目恢复；统计/错误/运行态属于"本会话的上一次计算"，不能跟着
    // 另一份项目文档串台，所以一起重置。
    state = {
      ...state,
      clashes: Array.isArray(view.clashes) ? view.clashes.map(cloneClash) : [],
      clashStats: null,
      clashError: null,
      clashStatus: 'idle',
      section: normalizeSectionCut(view.section),
    }
  }

  function formatDocProblems(problems) {
    return problems
      .map((item) => (item.path === '' ? item.message : `${item.path}：${item.message}`))
      .join('；')
  }

  // ── 链接级视图（隐藏 / 隔离 / 楼层过滤 / 显隐） ─────────────

  function toggleStoreyHidden(linkId, storeyId) {
    const entry = entryOf(linkId)
    if (entry === null) return
    entry.store.toggleStoreyHidden(storeyId)
    markDirty()
  }

  function setStoreyHidden(linkId, storeyId, hidden) {
    const entry = entryOf(linkId)
    if (entry === null) return
    entry.store.setStoreyHidden(storeyId, hidden)
    markDirty()
  }

  function setSoloStorey(linkId, storeyId) {
    const entry = entryOf(linkId)
    if (entry === null) return
    entry.store.setSoloStorey(storeyId)
    markDirty()
  }

  function setLinkVisible(linkId, visible) {
    const entry = entryOf(linkId)
    if (entry === null) return
    const next = visible !== false
    if (entry.visible === next) return
    entry.visible = next
    markDirty()
    commit()
  }

  function toggleLinkVisible(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) return
    setLinkVisible(linkId, entry.visible === false)
  }

  // ── 按属性着色（M2） ─────────────────────────────────────────
  //
  // 视图配置按 ADR-0058 §4（2026-12-15 用户裁决）**随项目持久化**：项目
  // 文档的 `view.colorByProperty` 只存规则（属性集/属性名），每条链接各自
  // 持有；打开项目时按规则重新计算颜色。规则变化会置脏，保存在保存项目
  // 时写入。同一份接口也供 M3 的 `bim.color_by_property` AI 工具调用。
  //
  // 颜色映射是派生数据：只保存每个构件的最终颜色，不保留原始属性集/属性
  // 值，也不是持久化的真相；属性目录与属性值分页的请求边界由子 store
  // （`bim-store.js`）统一控制。

  /**
   * 读取（并缓存）某链接的属性目录。
   *
   * @returns {Promise<object>} 目录（entries/totalElements）
   */
  async function loadPropertyCatalog(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) {
      throw Object.assign(new Error(t("bim.ifc-link-0-was-not-found-cannot-read-the", { 0: String(linkId) })), {
        code: 'ifc-link-not-found',
      })
    }
    return entry.store.loadPropertyCatalog()
  }

  /** 已缓存的属性目录（不触发请求）；没有缓存返回 null。 */
  function getPropertyCatalog(linkId) {
    const entry = entryOf(linkId)
    return entry === null ? null : entry.store.getState().propertyCatalog
  }

  /**
   * 按属性着色：选择链接与 `(属性集, 属性名)`。
   *
   * 失败时保留该链接上一次成功的着色；成功且规则发生变化时置脏（视图配置
   * 随项目持久化），重复应用同一规则不重复置脏。
   *
   * @returns {Promise<{ok:boolean, rule?:object, counts?:object, linkId?:string,
   *   error?:{code:string,message:string}}>}
   */
  async function applyPropertyColor(linkId, rule) {
    const entry = entryOf(linkId)
    if (entry === null) {
      const error = {
        code: 'ifc-link-not-found',
        message: t("bim.ifc-link-0-was-not-found-cannot-color-by", { 0: String(linkId) }),
      }
      notify(t("bim.coloring-by-property-failed-0", { 0: error.message }), 'error')
      return { ok: false, error }
    }
    const before = getPropertyColorRule(linkId)
    const result = await entry.store.applyPropertyColor(rule)
    if (result.ok === false && result.error?.code !== 'cancelled') {
      notify(t("bim.coloring-by-property-failed-0", { 0: result.error?.message ?? t('bim.unknown-reason') }), 'error')
    } else if (result.ok === true) {
      const next = result.rule ?? null
      if (
        before === null ||
        next === null ||
        before.propertySet !== next.propertySet ||
        before.propertyName !== next.propertyName
      ) {
        markDirty()
      }
    }
    return result
  }

  /** 恢复某链接的按 IFC 类型着色；返回是否清掉了规则/在途请求。 */
  function clearPropertyColor(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) return false
    const hadRule = getPropertyColorRule(linkId) !== null
    const cleared = entry.store.clearPropertyColor()
    if (cleared && hadRule) markDirty()
    return cleared
  }

  /** 某链接当前按属性着色状态；没有规则返回 null。 */
  function getPropertyColor(linkId) {
    const entry = entryOf(linkId)
    return entry === null ? null : entry.store.getPropertyColor() ?? null
  }

  /** 某链接当前按属性着色规则（只含属性集/属性名）；没有规则返回 null。 */
  function getPropertyColorRule(linkId) {
    const mode = getPropertyColor(linkId)
    return mode === null
      ? null
      : { propertySet: mode.propertySet, propertyName: mode.propertyName }
  }

  // ── 链接坐标对齐（M2） ───────────────────────────────────────
  //
  // 文档字段见文件头。变换只写项目状态并置脏，视口 provider 由快照里的
  // `transform` 自行应用（不烘焙顶点）；保存时同时写 links[i].transform 与
  // view.linkTransforms 镜像。

  /**
   * 设置一条链接的坐标对齐。
   *
   * @param {string} linkId
   * @param {{translate:number[],rotateZ:number,scale:number,unitScale?:number}
   *   | {transform:object, unitScale?:number}} value
   * @returns {boolean} 参数非法/链接不存在返回 false（保留原变换）
   */
  function setLinkTransform(linkId, value) {
    const entry = entryOf(linkId)
    if (entry === null) return false
    const raw = value !== null && typeof value === 'object' && value.transform !== undefined
      ? value.transform
      : value
    const unitScale = value !== null && typeof value === 'object' ? value.unitScale : undefined
    const parsed = normalizeLinkTransform(raw, unitScale)
    if (!parsed.ok) {
      notify(
        t("bim.invalid-coordinate-alignment-0", { 0: parsed.problems.map((item) => item.message).join('；') }),
        'warn',
      )
      return false
    }
    entry.transform = parsed.transform
    markDirty()
    commit()
    return true
  }

  /** 重置一条链接为项目坐标（单位变换），与「对齐」对话框的「重置」一致。 */
  function resetLinkTransform(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) return false
    if (isIdentityLinkTransform(entry.transform)) return true
    entry.transform = cloneLinkTransform(IDENTITY_LINK_TRANSFORM)
    markDirty()
    commit()
    return true
  }

  /** 一条链接的坐标对齐（完整变换的副本）；链接不存在返回 null。 */
  function getLinkTransform(linkId) {
    const entry = entryOf(linkId)
    return entry === null ? null : cloneLinkTransform(entry.transform)
  }

  /* ──────────────────────── 只读查询（M3 AI 工具） ────────────────────────
   *
   * 下面的方法只读：不写选择/视图/项目文档、不置脏、不发通知。几何查询复用
   * 每个链接会话 store 的已加载 chunk；链接对齐变换只在读结果上应用，不改
   * 模型、也不另存一份变换后的几何。
   */

  function linkNotFoundError(linkId, action) {
    return {
      code: 'ifc-link-not-found',
      message: t("bim.ifc-link-0-was-not-found-cannot-1", { 0: String(linkId), 1: action }),
    }
  }

  /**
   * 只读读取某条链接里一个构件的属性集（不改变当前选择）。
   *
   * @param {string} linkId
   * @param {string} ref 构件 id 或 GUID
   */
  async function readElementProperties(linkId, ref) {
    const entry = entryOf(linkId)
    if (entry === null) {
      return { ok: false, error: linkNotFoundError(linkId, t("bim.read-element-properties")) }
    }
    if (typeof entry.store.readProperties !== 'function') {
      return {
        ok: false,
        error: {
          code: 'properties-unavailable',
          message: t("bim.the-current-link-session-does-not-support-read"),
        },
      }
    }
    const result = await entry.store.readProperties(ref)
    if (result.ok !== true) return result
    return {
      ...result,
      linkId: entry.meta.id,
      linkName: entry.meta.displayName,
    }
  }

  /** 把链接会话的局部 AABB 按当前对齐变换成项目坐标 AABB。 */
  function worldBoundsOf(entry, local) {
    return transformAabbByMatrix(
      composeLinkMatrix(entry.transform),
      local.min,
      local.max,
    )
  }

  /**
   * 一个构件在当前项目坐标下的 AABB（已应用链接对齐变换，单位米）。
   *
   * @param {string} linkId
   * @param {string} ref 构件 id 或 GUID
   */
  function getElementBounds(linkId, ref) {
    const entry = entryOf(linkId)
    if (entry === null) {
      return { ok: false, error: linkNotFoundError(linkId, t("bim.read-element-bounding-boxes")) }
    }
    if (typeof entry.store.elementBounds !== 'function') {
      return {
        ok: false,
        error: {
          code: 'geometry-unavailable',
          message: t("bim.the-current-link-session-does-not-support-read-2"),
        },
      }
    }
    const local = entry.store.elementBounds(ref)
    if (local.ok !== true) return local
    const world = worldBoundsOf(entry, local)
    if (world === null) {
      return {
        ok: false,
        error: {
          code: 'link-transform-invalid',
          message: t("bim.the-link-s-coordinate-alignment-transform"),
        },
      }
    }
    return {
      ok: true,
      linkId: entry.meta.id,
      linkName: entry.meta.displayName,
      element: local.element,
      min: world.min,
      max: world.max,
      chunkCount: local.chunkCount,
    }
  }

  /** 一条链接当前已加载几何的项目坐标 AABB（单位米；含对齐变换）。 */
  function getLinkBounds(linkId) {
    const entry = entryOf(linkId)
    if (entry === null) {
      return { ok: false, error: linkNotFoundError(linkId, t("bim.read-link-bounding-boxes")) }
    }
    if (typeof entry.store.linkBounds !== 'function') {
      return {
        ok: false,
        error: {
          code: 'geometry-unavailable',
          message: t("bim.the-current-link-session-does-not-support-read-2"),
        },
      }
    }
    const local = entry.store.linkBounds()
    if (local.ok !== true) return local
    const world = worldBoundsOf(entry, local)
    if (world === null) {
      return {
        ok: false,
        error: {
          code: 'link-transform-invalid',
          message: t("bim.the-link-s-coordinate-alignment-transform-2"),
        },
      }
    }
    return {
      ok: true,
      linkId: entry.meta.id,
      linkName: entry.meta.displayName,
      min: world.min,
      max: world.max,
      chunkCount: local.chunkCount,
      geometry: local.geometry,
    }
  }

  function entryHasHiddenOrIsolated(entry) {
    if (entry.visible === false) return true
    const s = entry.store.getState()
    return (
      s.isolatedId !== null ||
      s.soloStoreyId !== null ||
      (s.hiddenStoreys?.size ?? 0) > 0 ||
      (s.hiddenElements?.size ?? 0) > 0
    )
  }

  function showAll() {
    if (links.size === 0) return
    const toRestore = [...links.values()].filter(entryHasHiddenOrIsolated)
    // 无任何隐藏/隔离项时短路，避免无谓重建 Set 与把干净项目标脏（ADR-0083 P3-4）。
    if (toRestore.length === 0) return
    batchingChildUpdates = true
    try {
      for (const entry of toRestore) {
        entry.visible = true
        entry.store.showAll()
      }
    } finally {
      batchingChildUpdates = false
    }
    markDirty()
    commit()
  }

  function hideSelected() {
    if (state.selection.entries.length === 0) {
      notify(t("bim.select-elements-in-the-model-tree-or-viewport"), 'warn')
      return false
    }
    let hidden = 0
    for (const entry of links.values()) {
      if (entry.store.getState().selectedIds.length === 0) continue
      if (entry.store.hideSelected()) hidden += 1
    }
    if (hidden > 0) markDirty()
    return hidden > 0
  }

  function isolateSelected() {
    if (primaryRef === null) {
      notify(t("bim.select-an-element-first-then-use-isolate"), 'warn')
      return false
    }
    const entry = entryOf(primaryRef.linkId)
    if (entry === null) return false
    const ok = entry.store.isolateSelected()
    if (ok) markDirty()
    return ok
  }

  // ── 剖切（M2） ───────────────────────────────────────────────

  /**
   * 设置剖切状态（部分更新：enabled / axis / offset / flipped）。
   *
   * `offset` 单位米（项目坐标下沿剖切轴的位置；`axis='y'` 即剖切高度）。
   * 非法参数**整体拒绝**并给出可读原因，不改当前状态；合法但无变化时返回
   * true 且不 commit。剖切属于持久化视图状态，改变时置脏。
   *
   * @param {{enabled?:boolean, axis?:'x'|'y'|'z', offset?:number, flipped?:boolean}} patch
   * @returns {boolean}
   */
  function setSection(patch) {
    const parsed = applySectionCutPatch(state.section, patch)
    if (!parsed.ok) {
      notify(t("bim.invalid-section-cut-parameters-0", { 0: parsed.problems.join('；') }), 'warn')
      return false
    }
    if (sameSectionCut(state.section, parsed.state)) return true
    state = { ...state, section: parsed.state }
    markDirty()
    commit()
    return true
  }

  /** 当前剖切状态副本。 */
  function getSection() {
    return cloneSectionCut(state.section)
  }

  // ── 选择（按链接） ───────────────────────────────────────────

  function selectElement(linkId, elementId) {
    const entry = entryOf(linkId)
    if (entry === null) return null
    for (const [id, other] of links) {
      if (id === linkId) continue
      if (other.store.getState().selectedIds.length > 0) other.store.clearSelection()
    }
    primaryRef = { linkId, elementId }
    return entry.store.selectElement(elementId)
  }

  /**
   * 多选入口：`items` 是 `{linkId, elementId}` 列表。
   *
   * 模式与单链接一致：`replace` 替换（其它链接清空）、`add` 追加、`toggle`
   * 翻转。按链接分组后各调用子 store，选择集因此天然按链接隔离。
   */
  function selectElements(items, options = {}) {
    const mode = options?.mode === 'add' || options?.mode === 'toggle' ? options.mode : 'replace'
    const grouped = new Map()
    for (const item of Array.isArray(items) ? items : []) {
      if (item === null || typeof item !== 'object') continue
      const linkId = item.linkId
      const elementId = item.elementId
      if (typeof linkId !== 'string' || typeof elementId !== 'string') continue
      if (!links.has(linkId)) continue
      let list = grouped.get(linkId)
      if (list === undefined) {
        list = []
        grouped.set(linkId, list)
      }
      list.push(elementId)
    }
    if (mode === 'replace') {
      for (const [linkId, entry] of links) {
        if (grouped.has(linkId)) continue
        if (entry.store.getState().selectedIds.length > 0) entry.store.clearSelection()
      }
    }
    let count = 0
    for (const [linkId, ids] of grouped) {
      const entry = links.get(linkId)
      entry.store.selectElements(ids, { mode })
      count += entry.store.getState().selectedIds.length
      if (mode === 'replace' || mode === 'add') {
        const selectedId = entry.store.getState().selectedId
        if (selectedId !== null && ids.length > 0) primaryRef = { linkId, elementId: selectedId }
      }
    }
    // 子 store 的 emit 已经各自触发过 commit；这里再提交一次，确保主选中
    // 指针（在子 store 回调之后才更新）也被面板看到。
    commit()
    return count
  }

  function clearSelection() {
    primaryRef = null
    for (const entry of links.values()) {
      if (entry.store.getState().selectedIds.length > 0) entry.store.clearSelection()
    }
  }

  /** 当前可见构件（跨链接），供「全选/反选」与状态栏。 */
  function getVisibleElements() {
    const result = []
    for (const [linkId, entry] of links) {
      if (entry.visible === false) continue
      for (const elementId of entry.store.getVisibleIds()) result.push({ linkId, elementId })
    }
    return result
  }

  function selectAllVisible() {
    let total = 0
    for (const [linkId, entry] of links) {
      const ids = entry.visible === false ? [] : entry.store.getVisibleIds()
      if (ids.length === 0) {
        if (entry.store.getState().selectedIds.length > 0) entry.store.clearSelection()
        continue
      }
      entry.store.selectElements(ids, { mode: 'replace' })
      total += ids.length
      primaryRef = { linkId, elementId: ids[ids.length - 1] }
    }
    commit()
    return total
  }

  function invertVisibleSelection() {
    let total = 0
    for (const [linkId, entry] of links) {
      if (entry.visible === false) continue
      const ids = entry.store.getVisibleIds()
      if (ids.length === 0) continue
      total += entry.store.invertVisibleSelection()
      const selected = entry.store.getState()
      if (selected.selectedIds.length > 0) {
        primaryRef = { linkId, elementId: selected.selectedIds[selected.selectedIds.length - 1] }
      }
    }
    commit()
    return total
  }

  // ── 折叠 / 搜索 ──────────────────────────────────────────────

  function toggleCollapsed(linkId, nodeId) {
    const entry = entryOf(linkId)
    if (entry === null) return
    entry.store.toggleCollapsed(nodeId)
    commit()
  }

  function setCollapsed(linkId, nodeId, collapsed) {
    const entry = entryOf(linkId)
    if (entry === null) return
    entry.store.setCollapsed(nodeId, collapsed)
    commit()
  }

  /** 链接根行的展开/收起（纯界面状态，不进项目文档）。 */
  function toggleLinkCollapsed(linkId) {
    const next = new Set(state.collapsedLinks)
    if (next.has(linkId)) next.delete(linkId)
    else next.add(linkId)
    commit({ collapsedLinks: next })
  }

  function setQuery(query) {
    commit({ query: typeof query === 'string' ? query : '' })
  }

  // ── 碰撞检查（M3） ───────────────────────────────────────────
  //
  // 计算在宿主（`POST /api/bim/clash`）；客户端只负责三件事：
  //  - 把两条链接**当前**的 M2 对齐变换放进请求体（宿主按项目坐标计算）；
  //  - 结果进 `state.clashes`，随项目文档 `view.clashes` 保存/恢复；
  //  - 点击一条结果时跨链接选中两个构件，并把相机移到碰撞点。

  /**
   * 运行一次碰撞检查。
   *
   * @param {{linkA:string, linkB:string, clearance?:number, maxResults?:number}} input
   *   `clearance` 单位**米**（对话框负责把 mm 换算成 m）。
   * @returns {Promise<Array<object>|null>} 成功返回结果数组；校验失败/请求失败返回 null
   */
  async function runClashCheck(input = {}) {
    const linkA = typeof input.linkA === 'string' ? input.linkA.trim() : ''
    const linkB = typeof input.linkB === 'string' ? input.linkB.trim() : ''
    if (state.clashStatus === 'running') {
      notify(t("bim.a-clash-check-is-already-running-wait-for-it-to"), 'warn')
      return null
    }
    if (linkA === '' || linkB === '' || linkA === linkB) {
      notify(t("bim.choose-two-different-links-before-running-a"), 'warn')
      return null
    }
    const entryA = entryOf(linkA)
    const entryB = entryOf(linkB)
    if (entryA === null || entryB === null) {
      notify(t("bim.a-clash-check-needs-two-current-links-one-may"), 'warn')
      return null
    }
    const clearanceValue = Number(input.clearance)
    const clearance = Number.isFinite(clearanceValue) && clearanceValue > 0 ? clearanceValue : 0
    const maxResults = Number.isFinite(input.maxResults)
      ? Math.max(1, Math.trunc(input.maxResults))
      : undefined
    commit({ clashStatus: 'running', clashError: null })
    try {
      const response = await clashClient.run({
        linkA,
        linkB,
        clearance,
        transformA: cloneLinkTransform(entryA.transform),
        transformB: cloneLinkTransform(entryB.transform),
        ...(maxResults === undefined ? {} : { maxResults }),
      })
      const clashes = normalizeClashResults(response?.clashes)
      const stats = normalizeClashStats(response?.stats)
      commit({ clashStatus: 'idle', clashError: null, clashes, clashStats: stats })
      markDirty()
      if (stats !== null && stats.truncated) {
        const reasons = stats.truncationReasons.length > 0
          ? stats.truncationReasons.join('、')
          : t("bim.budget")
        notify(t("bim.clash-check-finished-0-items-but-the-budget-ran", { 0: clashes.length, 1: reasons }), 'warn')
      } else if (clashes.length === 0) {
        notify(t("bim.clash-check-finished-no-clashes-found"), 'info')
      } else {
        notify(t("bim.clash-check-finished-0-items-1-ms", { 0: clashes.length, 1: stats?.elapsedMs ?? 0 }), 'info')
      }
      return clashes
    } catch (error) {
      const info = errorOf(error)
      commit({ clashStatus: 'error', clashError: info })
      notify(t("bim.clash-check-failed-0", { 0: info.message }), 'error')
      return null
    }
  }

  /** 清除结果（项目视图的一部分，置脏；不取消正在进行的计算）。 */
  function clearClashes() {
    if (
      state.clashes.length === 0 &&
      state.clashStats === null &&
      state.clashError === null
    ) {
      return false
    }
    commit({ clashes: [], clashStats: null, clashError: null, clashStatus: 'idle' })
    markDirty()
    return true
  }

  /**
   * 定位一条碰撞结果：跨链接选中两个构件 + 相机飞向碰撞点。
   *
   * 构件已不存在（链接被卸载/换了文件）时 `selectElements` 会静默跳过该链接，
   * 相机仍然飞向点；视口没挂载时只选中并提示。
   */
  function focusClash(clashId) {
    const clash = state.clashes.find((item) => item.id === clashId)
    if (clash === undefined) return false
    selectElements(
      [
        { linkId: clash.linkA, elementId: clash.elementA },
        { linkId: clash.linkB, elementId: clash.elementB },
      ],
      { mode: 'replace' },
    )
    if (viewport !== null && typeof viewport.focusPoint === 'function') {
      if (viewport.focusPoint(clash.point) !== false) return true
    }
    if (viewport !== null && typeof viewport.fitElement === 'function') {
      return viewport.fitElement(clash.linkA, clash.elementA) !== false
    }
    notify(t("bim.the-viewport-is-not-mounted-the-two-clashing"), 'warn')
    return false
  }

  // ── 视口 ─────────────────────────────────────────────────────

  function registerViewport(handle) {
    viewport = handle ?? null
    if (viewport !== null && pendingCamera !== null) tryApplyCamera()
    return () => {
      if (viewport === handle) viewport = null
    }
  }

  function tryApplyCamera() {
    if (pendingCamera === null || viewport === null) return
    if (typeof viewport.applyCamera === 'function') {
      try {
        viewport.applyCamera(pendingCamera)
        pendingCamera = null
      } catch (error) {
        console.warn('[bio-plugin-bim] 恢复相机失败', error)
      }
    }
  }

  function getCamera() {
    return viewport !== null && typeof viewport.getCamera === 'function'
      ? viewport.getCamera()
      : null
  }

  /** 主视口根节点（插件功能区截图用）；视口未挂载时为 null。 */
  function getViewportRoot() {
    return viewport !== null && viewport.root !== undefined ? viewport.root : null
  }

  /** 某个链接的过滤视图（供该链接的 provider 使用）。 */
  function getLinkView(linkId) {
    const entry = entryOf(linkId)
    return entry === null ? {} : entry.store.getView()
  }

  function fitAll() {
    if (viewport === null || typeof viewport.fitAll !== 'function') {
      notify(t("bim.the-viewport-is-not-mounted-cannot-zoom-to-all"), 'warn')
      return false
    }
    return viewport.fitAll() !== false
  }

  function fitSelected() {
    if (primaryRef === null) {
      notify(t("bim.select-an-element-first-then-use-zoom-to"), 'warn')
      return false
    }
    if (viewport === null || typeof viewport.fitElement !== 'function') {
      notify(t("bim.the-viewport-is-not-mounted-cannot-zoom-to-the"), 'warn')
      return false
    }
    return viewport.fitElement(primaryRef.linkId, primaryRef.elementId) !== false
  }

  function getViewportDebug() {
    return viewport !== null && typeof viewport.debug === 'function' ? viewport.debug() : null
  }

  function getElementScreenPoint(linkId, elementId) {
    if (viewport === null || typeof viewport.elementScreenPoint !== 'function') return null
    return viewport.elementScreenPoint(linkId, elementId)
  }

  function dispose() {
    listeners.clear()
    clearLinks()
    viewport = null
  }

  return {
    getState,
    subscribe,
    getProjectDoc: toDoc,
    toDoc,
    newProject: resetProject,
    loadDoc: async (doc) => {
      const normalized = normalizeProjectDoc(doc)
      if (!normalized.ok) {
        notify(t("bim.invalid-project-file-0", { 0: formatDocProblems(normalized.problems) }), 'error')
        return false
      }
      clearLinks()
      const value = normalized.doc
      let hostLinks = []
      try {
        const listed = await ifcClient.listLinks()
        hostLinks = Array.isArray(listed?.links) ? listed.links : []
      } catch (error) {
        console.warn('[bio-plugin-bim] 读取链接列表失败', error)
      }
      for (const docLink of value.links) {
        try {
          const record = await resolveHostLink(hostLinks, docLink.path, docLink)
          await attachRecord(record, viewForLink(value.view, docLink.id), docLink.transform ?? null)
        } catch (error) {
          notify(t("bim.failed-to-load-link-0-1", { 0: docLink.displayName, 1: errorOf(error).message }), 'error')
        }
      }
      applyProjectView(value.view)
      state = { ...state, name: value.name, hasOpenedProject: true, dirty: false }
      commit()
      notify(t("bim.loaded-project-0", { 0: value.name }), 'info')
      return true
    },
    importLink,
    importLinkSource,
    unloadLink,
    openProject,
    openProjectSource,
    saveProject,
    markDownloaded,
    getLinkView,
    setLinkVisible,
    toggleLinkVisible,
    linkVisible: (linkId) => entryOf(linkId)?.visible !== false,
    // 按属性着色（M2；规则随项目 view.colorByProperty 持久化，颜色是派生）
    loadPropertyCatalog,
    getPropertyCatalog,
    applyPropertyColor,
    clearPropertyColor,
    getPropertyColor,
    getPropertyColorRule,
    // 只读查询（M3 AI 工具；不改选择/视图/文档）
    readElementProperties,
    getElementBounds,
    getLinkBounds,
    // 坐标对齐（M2）
    setLinkTransform,
    resetLinkTransform,
    getLinkTransform,
    // 碰撞检查（M3）
    runClashCheck,
    clearClashes,
    focusClash,
    getClashes: () => state.clashes,
    getLinks: () => [...links.values()].map((entry) => ({
      ...entry.meta,
      visible: entry.visible,
      transform: cloneLinkTransform(entry.transform),
    })),
    // 选择
    selectElement,
    selectElements,
    clearSelection,
    selectAllVisible,
    invertVisibleSelection,
    getVisibleElements,
    getSelection: () => state.selection,
    // 视图
    toggleStoreyHidden,
    setStoreyHidden,
    setSoloStorey,
    showAll,
    hideSelected,
    isolateSelected,
    toggleCollapsed,
    setCollapsed,
    toggleLinkCollapsed,
    setQuery,
    // 剖切（M2）
    getSection,
    setSection,
    // 视口
    registerViewport,
    fitAll,
    fitSelected,
    getViewportRoot,
    getCamera,
    getViewportDebug,
    getElementScreenPoint,
    /** 大模型性能：项目级三角预算（视口把它传给每个链接 provider）。 */
    getGeometryTriangleBudget: () => triangleBudget,
    dispose,
  }
}
