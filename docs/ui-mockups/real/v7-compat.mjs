/**
 * 验收脚本的 **v7 → v6 只读投影**。
 *
 * P21/P23 之后产品里只有 v7 文档（`joints` 一等实体，见 ADR-0061 /
 * `ProjectDocumentV7`）：构件只存 `joints`（joint id），支座存 `joint`，
 * 编组存 `jointIds`，刚性连接存 `master` / `slave`。本目录的一批历史验收
 * 脚本仍在断言里按 v6 的 `members[].points / corners / vertices`、
 * `groups[].nodeRefs`、`supports[].target` 读几何。
 *
 * 本模块只做**展示层**兼容：用契约包自己的 `toV6View` 把 v7 投影回 v6
 * （与界面 / 导出读 v6 视图时同一条实现，不是验收脚本另造一套），不写回
 * 文档、不参与产品路径。凡是需要**写回**（POST open / 编辑端点）的地方，
 * 脚本必须显式按 v7 构造（`joints` / `joint` / `jointIds`）：v7 校验器会忽略
 * `points` 之类未知字段，几何不会变。
 */
import { migrateV6ToV7, toV6View } from '../../../packages/bio-struct-analysis/dist/migrate-document.js'

/** joint id → 坐标。 */
export function jointCoordsOf(document) {
  const map = new Map()
  for (const joint of document?.joints ?? []) {
    if (joint !== null && typeof joint === 'object' && Number.isInteger(joint.id) && Array.isArray(joint.coords)) {
      map.set(joint.id, joint.coords)
    }
  }
  return map
}

/** 构件的结点坐标序列（顺序即 v6 的 points / corners / vertices 顺序）。 */
export function memberCoordsOf(document, member, coordsById = jointCoordsOf(document)) {
  return (member?.joints ?? []).map((id) => coordsById.get(id)).filter((coords) => Array.isArray(coords))
}

/** 框架 / 连接构件：`[i, j]` 两端坐标；缺失时返回 `[]`。 */
export function memberPointsOf(document, member, coordsById = jointCoordsOf(document)) {
  return memberCoordsOf(document, member, coordsById)
}

/**
 * v7 文档 → v6 只读视图（`points` / `corners` / `vertices`、`links`、
 * `supports[].target`、`groups[].nodeRefs`、`isolatedNodes` 全部还原）。
 *
 * 注意：返回的是 v6 文档，`members` 里不再有 `joints`；**不能**拿它去 POST
 * 写接口（写接口只收 v7，几何字段会被忽略）。
 */
export function withV6Geometry(document) {
  if (document === null || typeof document !== 'object') return document
  if (!Array.isArray(document.joints)) return document
  return toV6View(document)
}


/** 把 v7 文档投影成 v6 文档（写夹具时按 v6 形状改字段）。 */
export function v6BaseOf(document) {
  return toV6View(document)
}

/**
 * v6 夹具 → v7 文档（走产品自己的迁移，保留 v6 语义：网点按坐标去重、
 * member-end / nodeRefs / isolatedNodes 都在这条路径上规范化）。
 */
export function v7FromV6(document) {
  return migrateV6ToV7(document).document
}
