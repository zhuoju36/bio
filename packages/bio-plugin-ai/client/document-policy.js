/**
 * 模型写操作的**安全边界**：只允许“文档层、可 undo”的写。
 *
 * P273 改变了交互契约：写工具不再生成提案/确认卡，模型调完就落文档。既然
 * 没有“用户点应用”这道人工闸门，闸门必须换成**可判定的策略**：
 *
 * | 判定 | 行为 | 例子 |
 * |---|---|---|
 * | `read` | 直接执行，把结果回给模型 | `cad.get_state` · `cad.list_layers` |
 * | `write` | 直接执行（自动应用），每条写必须让文档 store 多一条 undo | `cad.create_line` · `cad.update_layer` · `cad.delete_objects` |
 * | `reject` | **不执行**，把可操作错误回给模型 | `cad.export_3dm` · `cad.import_3dm` · `cad.run_script` · `file.write` |
 *
 * 三条判据，全部宁可拒绝：
 *
 * 1. **不可恢复的一律拒绝。** 导出、导入（整份替换文档、清空历史）、删除
 *    文档/工程、写盘——这些操作即使由人来做也不一定能拿回来，模型没有资格
 *    替用户做。`cad.delete_objects` 是唯一例外：它声明的 `impact` 是
 *    `irreversible`（对通用调用方要求确认），但它走的是**文档 store 的删除
 *    事务**，`undo` 能完整恢复；P273 把它归入“可 undo 的文档写”，并把
 *    `confirmed:true` 由本层显式带给注册表（模型不能自己放行）。
 * 2. **只接受文档命名空间的写。** `cad.*`（几何文档）与 `struct.*`（结构
 *    文档）修改的是用户当前打开的文档；`file.*` / `workspace.*` /
 *    `settings.*` 改的是宿主环境，拒绝。
 * 3. **会话态 / 逃逸口不算文档写。** 选择、视图、B-rep/网格会话结果
 *    （不落文档）以及 `run_script`（可表达任意脚本事务、绕过逐工具参数
 *    校验）都拒绝；需要它们时由人在界面上做。
 * 4. **求解是用户动作。** `struct.run` / `struct.run_staged` 即使声明
 *    `read`（不改文档）也一律拒绝：求解必须由用户点击/命令触发，AI 只做
 *    求解前建模与求解后数据处理。名单见 `bio-core` 的 `ai-policy`。
 *
 * 这不是“权限系统”（ADR-0016 §二：权限由装载方判定），而是本插件作为
 * **调用方**给自己划的边界：模型能做的事必须能一句话解释、能一步撤销。
 */

import { AI_SOLVE_BLOCKED_REASON, isAiSolveTool } from '@building-in-one/bio-core'

/** 允许修改文档的命名空间。 */
const DOCUMENT_NAMESPACES = ['cad', 'struct']

/**
 * 名字里出现这些动词就拒绝：导出/导入/存盘/打开/写盘/工程与环境。
 *
 * 用 `(^|[._])` 锚定名字分段，避免 `exports`、`updated` 这类误伤。
 */
const REJECT_NAME_PATTERNS = [
  /(?:^|[._])(?:export|download|upload)(?:$|[._])/,
  /(?:^|[._])(?:save|open|new|close|write|write_file)(?:$|[._])/,
  /(?:^|[._])(?:import|import_3dm|import_dxf|import_s2k)(?:$|[._])/,
  /(?:^|[._])(?:file|files|workspace|project|projects|settings|plugin|plugins)(?:$|[._])/,
  /(?:^|[._])(?:undo|redo)(?:$|[._])/,
  /(?:^|[._])(?:select|selection|fit_view|zoom)(?:$|[._])/,
  /(?:^|[._])run_script(?:$|[._])/,
  /(?:^|[._])(?:delete_document|delete_drawing|delete_project|new_project|open_project)(?:$|[._])/,
]

/**
 * 只活在会话里的 cad 工具：它们不写文档（或结果不落 store），所以没有
 * “一条 undo”可对账。宁可拒绝，也不让模型以为自己改了文档。
 */
const SESSION_ONLY_TOOLS = new Set([
  'cad.sew_surfaces',
  'cad.trim_surface',
  'cad.fillet_body',
  'cad.chamfer_body',
  'cad.shell_body',
  'cad.offset_body',
  'cad.thicken_body',
  'cad.section_bodies',
  'cad.list_bodies',
  'cad.mesh_measure',
  'cad.mesh_remesh',
  'cad.mesh_quadremesh',
  'cad.mesh_export',
  'cad.mesh_import',
  'cad.export_3dm',
  'cad.import_3dm',
  'cad.run_script',
  'cad.select_objects',
])

/**
 * 声明为 `irreversible`、但实际由文档 store 一条 undo 兜底的写工具。
 *
 * 只放 `cad.delete_objects`：删除对象要求用户确认的旧语义是给通用调用方的；
 * AI 侧用 undo 兜底后可以自动应用，且删除计数会进轮末摘要。
 */
const UNDOABLE_IRREVERSIBLE = new Set(['cad.delete_objects'])

/** 工具名 → 命名空间（`cad.create_line` → `cad`）。 */
function namespaceOf(name) {
  const text = typeof name === 'string' ? name : ''
  const dot = text.indexOf('.')
  return dot > 0 ? text.slice(0, dot) : text
}

/** 是否是文档写工具（名字层面的正面清单：只认 cad./struct.）。 */
function isDocumentNamespace(name) {
  return DOCUMENT_NAMESPACES.includes(namespaceOf(name))
}

/** 拒绝：带可操作原因，模型能据此改用别的工具或如实告诉用户。 */
function reject(name, reason) {
  return { access: 'reject', name, reason }
}

/**
 * 判定一次工具调用允不允许执行。
 *
 * @param {string} name 真实工具名
 * @param {'read'|'reversible'|'irreversible'|undefined} impact 声明的影响面
 * @returns {{access:'read'}|{access:'write'}|{access:'reject',reason:string}}
 */
export function classifyToolAccess(name, impact) {
  const toolName = typeof name === 'string' ? name : ''
  if (toolName === '') return reject(toolName, '工具名为空')
  // 求解是**用户动作**，不是 AI 动作：即使工具声明成 read（不改文档），
  // 也必须在这里拒绝，且要排在 `impact === 'read'` 之前——否则最常见的
  // `struct.run`（read）会直接放行。工具表里已经不暴露它，这一层是
  // defense in depth：旧对话 / 脚本 / 被改过的客户端拿真实名直调也过不去。
  if (isAiSolveTool(toolName)) return reject(toolName, AI_SOLVE_BLOCKED_REASON)
  if (impact === 'read') return { access: 'read' }
  for (const pattern of REJECT_NAME_PATTERNS) {
    if (pattern.test(toolName)) {
      return reject(toolName, `${toolName} 是导出/导入/存盘/会话态操作，不属于可撤销的文档层写；请改用文档编辑工具`)
    }
  }
  if (SESSION_ONLY_TOOLS.has(toolName)) {
    return reject(toolName, `${toolName} 只改会话内核/选择/视图，不写文档 store，没有可对账的 undo；请改用文档编辑工具`)
  }
  if (impact === 'irreversible' && !UNDOABLE_IRREVERSIBLE.has(toolName)) {
    return reject(toolName, `${toolName} 声明为不可恢复操作；模型只能修改可 undo 的文档层`)
  }
  if (!isDocumentNamespace(toolName)) {
    return reject(toolName, `${toolName} 修改的不是文档层（只接受 cad.* / struct.* 的文档编辑）`)
  }
  return { access: 'write' }
}

/**
 * 拒绝原因 → 回给模型的一句话（带“怎么办”，不是泛泛的失败）。
 *
 * @param {string} reason
 */
export function rejectionMessage(reason) {
  const detail = typeof reason === 'string' && reason.trim() !== '' ? reason.trim() : '该操作不在允许范围内'
  return `已拒绝这次调用：${detail}。没有修改文档，也没有产生 undo。`
}

/**
 * 写工具需要带 `confirmed:true` 才执行（`runTool` 对 irreversible 的闸门）。
 *
 * 模型不能自己放行：这个标志只由本层在**策略判定为 write 之后**注入。
 */
export const WRITE_CONFIRM_OPTION = Object.freeze({ confirmed: true })
