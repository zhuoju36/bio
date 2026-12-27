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
 * | `project` | **先由用户逐次确认**，再执行当前项目的 L2 操作 | `struct.save` · `file.write` · `cad.export_dxf` · `struct.run` |
 * | `reject` | **不执行**，把可操作错误回给模型 | `cad.file_save_as` · `struct.open` · `cad.run_script` |
 *
 * 三条判据，全部宁可拒绝：
 *
 * 1. **不可恢复的一律拒绝。** 导出、导入（整份替换文档、清空历史）、删除
 *    文档/工程、写盘——这些操作即使由人来做也不一定能拿回来，模型没有资格
 *    替用户做。`cad.delete_objects` 是唯一例外：它声明的 `impact` 是
 *    `irreversible`（对通用调用方要求确认），但它走的是**文档 store 的删除
 *    事务**，`undo` 能完整恢复；P273 把它归入“可 undo 的文档写”，并把
 *    `confirmed:true` 由本层显式带给注册表（模型不能自己放行）。
 * 2. **L1 只接受文档命名空间的写。** `cad.*`（几何文档）与 `struct.*`（结构
 *    文档）修改的是用户当前打开的文档；`file.*` / `workspace.*` /
 *    `settings.*` 改的是宿主环境，L1 拒绝。L2 只按 `ai-policy.ts` 的正面
 *    清单开放当前项目内的文件、导入导出/保存与求解，并逐次确认。
 * 3. **会话态 / 逃逸口不算文档写。** 视图、B-rep/网格会话结果（不落文档）
 *    以及 `run_script`（可表达任意脚本事务、绕过逐工具参数校验）都拒绝。
 *    **选择集例外**：`cad.select_objects` / `struct.select_objects` 只改会话
 *    选择、不写文档；它们由下面的 `SELECTION_SESSION_TOOLS` 显式放行，
 *    仍不进 write 计数（没有 undo 可对账）。
 * 4. **求解按权限。** L0/L1 下 `struct.run` / `struct.run_staged` 即使声明
 *    `read` 也拒绝：求解必须由用户点击/命令触发。L2 下它们进入项目操作
 *    清单，但每次执行前仍必须得到用户确认；用户拒绝后不得重试。名单见
 *    `bio-core` 的 `ai-policy`。
 *
 * 这不是“权限系统”（ADR-0016 §二：权限由装载方判定），而是本插件作为
 * **调用方**给自己划的边界：模型能做的事必须能一句话解释、能一步撤销。
 */

import {
  AI_PERMISSION_LEVEL_DEFAULT,
  AI_PROJECT_PERMISSION_REQUIRED_REASON,
  AI_READ_ONLY_BLOCKED_REASON,
  AI_SOLVE_BLOCKED_REASON,
  isAiPermissionLevel,
  isAiProjectOperation,
  isAiSolveTool,
} from '@building-in-one/bio-core'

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
  /(?:^|[._])run_script(?:$|[._])/,
  /(?:^|[._])(?:delete_document|delete_drawing|delete_project|new_project|open_project)(?:$|[._])/,
]

/**
 * 只活在会话里的 cad 工具：它们不写文档（或结果不落 store），所以没有
 * “一条 undo”可对账。宁可拒绝，也不让模型以为自己改了文档。
 *
 * SDF 树只活在当前页面会话（不进几何文档、没有 undo），块定义编辑是
 * “进入 / 取消一个会话模式”，同样不产生 undo——这两组必须在这里拦住，
 * 否则 `write_undo_missing` 会在运行时报“写了但没有撤销点”。
 * `cad.sdf_to_mesh` 是例外：它把结果写成文档网格，确实有一条 undo，
 * 因此继续按普通文档写放行。
 */
/**
 * 显式允许的选择写入工具：只改会话选择，不写文档、不产生 undo。
 *
 * 它们必须声明 `impact='reversible'`（表示不是只读查询，且只改变可恢复的
 * 会话状态），但策略层把它们当 read 执行：没有文档写，不能要求/伪造 undo；
 * 只读角色仍会因 impact 不是 read 而看不到它们。
 */
const SELECTION_SESSION_TOOLS = new Set([
  'cad.select_objects',
  'struct.select_objects',
])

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
  // SDF 树：会话态，没有 undo；只有 sdf_to_mesh 落文档（见上）。
  'cad.sdf_create_primitive',
  'cad.sdf_combine',
  'cad.sdf_transform',
  'cad.sdf_set_resolution',
  'cad.sdf_set_bounds',
  'cad.sdf_select',
  'cad.sdf_delete',
  // 块定义编辑：打开 / 取消是会话模式切换，不写文档、不产生 undo。
  // `cad.save_block_edit` 写回真实文档（一条 undo），不在本表。
  'cad.open_block_definition',
  'cad.cancel_block_edit',
  // 二维同名工具（cad-only profile，与三维不会同时装配）：进入块编辑是会话
  // 模式切换；按 `read` 精确放行的规则见下面的 BLOCK_EDIT_READ_TOOLS。
  'cad.enter_block_edit',
])

/**
 * 块就地编辑（二维 cad-only profile）：`enter` / `cancel` 只切换/放弃会话编辑态，
 * **不写文档**（取消后图元与进入前逐位相同），`save` 才是写回定义的一条 undo。
 *
 * 为什么需要这组例外：`cad.save_block_edit` 的名字会命中 `save` 黑名单，
 * `cad.cancel_block_edit` 在上面的会话态集合里；不加区分的话，AI 连“进入块编辑
 * → 改 → 保存/取消”的入口都没有。这里按**名字 + 精确 impact**放行：
 *  - enter/cancel 必须声明 `read`，声明可写仍按会话态拒绝（没有 undo 可对账）；
 *  - save 必须声明 `reversible`，声明 read/irreversible 都拒绝（文件存盘闸门不变）。
 * 导出/导入/存盘/换文档等其它名字黑名单完全不受影响。
 */
const BLOCK_EDIT_READ_TOOLS = new Set(['cad.enter_block_edit', 'cad.cancel_block_edit'])
const BLOCK_EDIT_WRITE_TOOLS = new Set(['cad.save_block_edit'])

/**
 * 声明为 `irreversible`、但实际由文档 store 一条 undo 兜底的写工具。
 *
 * 只放 `cad.delete_objects`：删除对象要求用户确认的旧语义是给通用调用方的；
 * AI 侧用 undo 兜底后可以自动应用，且删除计数会进轮末摘要。
 */
const UNDOABLE_IRREVERSIBLE = new Set(['cad.delete_objects'])

/**
 * 在沙箱内收集批量写操作、并由宿主在单条文档 store undo 事务中原子落库的
 * 批量写工具正清单。
 *
 * 绝不把 `'python'` 加入 `DOCUMENT_NAMESPACES`：其它任意或未知 `python.*`
 * 写工具仍必须被严格拒绝，仅当工具声明 `impact === 'reversible'` 且在
 * 此正面清单内才放行。
 */
const UNDOABLE_BATCH_TOOLS = new Set(['python.run_batch_ops'])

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
 * **顺序是安全边界的一部分，不能调换**：
 * 1. 求解（用户动作）先拒绝；
 * 2. 名字黑名单（导出 / 导入 / 存盘 / 脚本 …）先拒绝——即使声明成 `read`
 *    的 `cad.export_dxf` 也不能借“只读”绕过导出拦截；
 * 3. 会话态工具（SDF / 块编辑 / 网格 …）先拒绝——它们没有 undo；
 * 4. 只有通过上面三道闸门后，`impact === 'read'` 才放行；
 * 5. `impact` 缺失 / 未知一律拒绝（fail-closed），绝不按可写放行。
 *
 * @param {string} name 真实工具名
 * @param {'read'|'reversible'|'irreversible'|undefined} impact 声明的影响面
 * @param {{level?: 'read'|'edit'|'project'}} [options] 当前项目权限；缺省 L1
 * @returns {{access:'read'}|{access:'write'}|{access:'project'}|{access:'reject',reason:string}}
 */
export function classifyToolAccess(name, impact, options = {}) {
  const toolName = typeof name === 'string' ? name : ''
  if (toolName === '') return reject(toolName, '工具名为空')
  const level = isAiPermissionLevel(options?.level)
    ? options.level
    : AI_PERMISSION_LEVEL_DEFAULT
  // 项目级操作（当前项目的文件、导入导出/保存、求解）是**正面清单**：
  //  - 只有 L2 放行，且执行前还要走宿主确认；
  //  - L0/L1 拒绝；L0/L1 下的求解保留旧的可读原因（用户动作，不是 AI 动作）。
  // 这一步必须排在名字黑名单 / impact=read 之前，否则 file.read、cad.export_dxf
  // 这类声明 read 的项目操作会借“只读”绕过 L2。
  if (isAiProjectOperation(toolName)) {
    if (level !== 'project') {
      if (isAiSolveTool(toolName)) return reject(toolName, AI_SOLVE_BLOCKED_REASON)
      return reject(toolName, AI_PROJECT_PERMISSION_REQUIRED_REASON)
    }
    if (impact !== 'read' && impact !== 'reversible' && impact !== 'irreversible') {
      return reject(
        toolName,
        `${toolName} 没有声明可识别的影响面（impact=${String(impact)}）；无法确认操作性质，已拒绝`,
      )
    }
    return { access: 'project' }
  }
  // 求解是**用户动作**，不是 AI 动作：即使工具声明成 read（不改文档），
  // 也必须在这里拒绝，且要排在最前面——否则最常见的 `struct.run`（read）
  // 会直接放行。工具表里已经不暴露它，这一层是 defense in depth：旧对话 /
  // 脚本 / 被改过的客户端拿真实名直调也过不去。
  if (isAiSolveTool(toolName)) return reject(toolName, AI_SOLVE_BLOCKED_REASON)
  // 块就地编辑（二维）：按名字 + 精确 impact 放行，必须排在名字黑名单/会话态之前。
  // 只放这三个名字；`save` 的 `reversible` 恰好是一条 undo 的文档写，
  // `enter`/`cancel` 的 `read` 不写文档。声明错 impact 的调用直接拒绝。
  if (SELECTION_SESSION_TOOLS.has(toolName)) {
    if (impact !== 'reversible') {
      return reject(
        toolName,
        `${toolName} 只改会话选择、不写文档；必须声明 impact='reversible'，不能冒充只读或不可恢复写`,
      )
    }
    return { access: 'read' }
  }
  if (BLOCK_EDIT_READ_TOOLS.has(toolName)) {
    if (impact !== 'read') {
      return reject(
        toolName,
        `${toolName} 只切换块编辑会话态、不写文档；必须声明 impact='read'，否则无法用 undo 对账`,
      )
    }
    return { access: 'read' }
  }
  if (BLOCK_EDIT_WRITE_TOOLS.has(toolName)) {
    if (impact !== 'reversible') {
      return reject(
        toolName,
        `${toolName} 写回块定义必须声明 impact='reversible'（一次保存 = 一条 undo）`,
      )
    }
    if (level === 'read') return reject(toolName, AI_READ_ONLY_BLOCKED_REASON)
    return { access: 'write' }
  }
  // L0：除上面显式放行的会话选择 / 块编辑入口外，任何不是 read 的调用都拒绝。
  if (level === 'read' && impact !== 'read') {
    return reject(toolName, AI_READ_ONLY_BLOCKED_REASON)
  }
  // 名字黑名单排在 read 之前：`cad.export_dxf` 声明为 read，但它仍然是导出，
  // 不能因为“不写文档”就允许模型/只读角色把整份图纸下载走。
  for (const pattern of REJECT_NAME_PATTERNS) {
    if (pattern.test(toolName)) {
      return reject(toolName, `${toolName} 是导出/导入/存盘/会话态操作，不属于可撤销的文档层写；请改用文档编辑工具`)
    }
  }
  // 会话态工具同样排在 read 之前：即使声明 read，也没有 undo 可对账。
  if (SESSION_ONLY_TOOLS.has(toolName)) {
    return reject(toolName, `${toolName} 只改会话内核/选择/视图，不写文档 store，没有可对账的 undo；请改用文档编辑工具`)
  }
  // 影响面缺失 / 未知：fail-closed。不能把“没声明”当成“可写”。
  if (impact !== 'read' && impact !== 'reversible' && impact !== 'irreversible') {
    return reject(
      toolName,
      `${toolName} 没有声明可识别的影响面（impact=${String(impact)}）；无法确认可撤销性，已拒绝`,
    )
  }
  // 批量沙箱写工具必须在 `impact === 'read'` 之前拦截校验：即使错误声明为 `read`，
  // 也绝不能放行给只读角色（planner/reviewer），必须显式声明 `impact === 'reversible'`。
  if (UNDOABLE_BATCH_TOOLS.has(toolName)) {
    if (impact !== 'reversible') {
      return reject(
        toolName,
        `${toolName} 是批量写工具，必须声明 impact='reversible' 才允许在单条 undo 事务中执行`,
      )
    }
    return { access: 'write' }
  }
  if (impact === 'read') return { access: 'read' }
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
