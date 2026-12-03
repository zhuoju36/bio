/**
 * **只读**兼容投影：v7 → v6 形状，供尚未迁移的分析 / 设计消费者使用。
 *
 * ## 这不是编辑换算
 *
 * v6 编辑视图与 `v6 → v7` 换算已在 P21 删除：编辑入口只接受 v7 形状，仓库内部
 * 只有 v7 一种文档。仍有一批**只读**消费者（设计验算插件、S2K / Python 导出、
 * 验算上下文）按 v6 的 `members[].points / corners / vertices` 读几何；它们
 * 的接口形状尚未迁移，所以这里保留**一份**投影，作为唯一兼容边界。
 *
 * 纪律：
 *  - 只读：调用方拿到的是新对象，不得写回文档；
 *  - 只给"读几何"的消费者用：编辑 / 派生 / 显示路径一律用 v7（`documentV7()`）；
 *  - 迁移完成后删除：每减少一个消费者，这个文件的用途就少一分。
 *
 * @deprecated 只读兼容投影；新代码一律消费 v7。产品导出不含 `toV6View`。
 * @internal
 */
import { toV6View } from './migrate-document.ts'
import type { ProjectDocument, ProjectDocumentV7 } from './document.ts'
import type { DocumentIssue } from './validate-document.ts'

/**
 * 把 v7 文档投影成 v6 形状（只读消费者用）。
 *
 * @param document v7 文档
 * @param onIssue 投影能力缺口（`view-*` 问题）的回调；缺省丢弃。
 */
export function projectLegacyV6Document(
  document: ProjectDocumentV7,
  onIssue?: (issue: DocumentIssue) => void,
): ProjectDocument {
  return toV6View(document, onIssue === undefined ? undefined : { onIssue })
}
