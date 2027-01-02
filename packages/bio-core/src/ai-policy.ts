/**
 * AI 调用方的**领域硬约束**：求解只能由用户触发。
 *
 * 为什么把这张表放在契约包而不是 AI 插件里：同一组工具名要在三个地方同时生效——
 *
 *  1. AI 工具表（`/api/tools` 合并层、`agent.js` 的 function schema）；
 *  2. 客户端策略层（`bio-plugin-ai/client/document-policy.js`）；
 *  3. 服务端工具网关（`examples/bio-demo-web/src/tool-gateway.ts`）。
 *
 * 三处各抄一份名字，迟早会漏一处；漏掉的那一处就是"AI 仍能求解"的缺口。
 * 工具名是**契约**（`<命名空间>.<动作>`），放这里不引入运行时依赖，浏览器与
 * Node 都能直接引用（与 `tools.ts` 同包）。
 *
 * ## 为什么是"隐藏 + 拒绝"两层
 *
 * 只从工具表里删掉是**可用性**措施，不是安全边界：旧对话、脚本、被改过的
 * 客户端、或将来某个宿主仍可能拿着真实名直接调用。因此策略层与网关还要按
 * 名字拒绝一次——`defense in depth` 的落点是"即使名字出现在请求里也不执行"。
 *
 * ## 用户/命令行求解不受影响
 *
 * 用户点「求解」/ F5 走的是宿主 `/api/solve*` 与工作台能力，不经过 AI 工具
 * 网关；命令行/CI 的求解同样走那条路径。本表只约束 **AI 调用方**。
 */

/** AI 永远不得调用的求解工具（真实名，带命名空间）。 */
export const AI_SOLVE_TOOLS: readonly string[] = Object.freeze([
  'struct.run',
  'struct.run_staged',
])

/** 快速判定用集合；与 {@link AI_SOLVE_TOOLS} 同源，避免两处漂移。 */
const AI_SOLVE_TOOL_SET: ReadonlySet<string> = new Set(AI_SOLVE_TOOLS)

/**
 * 拒绝时给模型/用户看的**可读原因**。
 *
 * 三条信息缺一不可：谁触发（用户）、AI 的职责边界（建模前 + 数据处理）、
 * 不得伪造结果。模型被拒后会把这句转述给用户，不能只说"越权"。
 */
export const AI_SOLVE_BLOCKED_REASON =
  '求解必须由用户点击/命令触发；AI 只做求解前建模与求解后数据处理' +
  '（可以读取已有结果、检查是否过期、建议用户点击求解），不得调用求解工具，也不得伪造求解结果。'

/**
 * 是否是 AI 不得调用的求解工具。
 *
 * @param name 真实工具名（不是发给模型的点号替换名）
 */
export function isAiSolveTool(name: unknown): boolean {
  return typeof name === 'string' && AI_SOLVE_TOOL_SET.has(name)
}

/**
 * AI 助手对**当前项目**的权限级别（ADR-0084）。
 *
 * - `read`：L0 只读；
 * - `edit`：L1 安全编辑（默认，只自动应用可 undo 的文档写）；
 * - `project`：L2 项目受控（项目文件、导入导出/保存、求解，逐次确认）。
 *
 * 级别是对当前项目的上限，不是跨项目授权；工作区不是授权单位。
 */
export type AiPermissionLevel = 'read' | 'edit' | 'project'

/** 合法级别（稳定顺序；界面按此渲染）。 */
export const AI_PERMISSION_LEVELS: readonly AiPermissionLevel[] = Object.freeze([
  'read',
  'edit',
  'project',
])

/** 没有显式授权时的默认级别。 */
export const AI_PERMISSION_LEVEL_DEFAULT: AiPermissionLevel = 'edit'

/** 外部输入 → 已知级别；未知值返回 false（fail-closed，调用方回退默认 L1）。 */
export function isAiPermissionLevel(value: unknown): value is AiPermissionLevel {
  return value === 'read' || value === 'edit' || value === 'project'
}

/**
 * 需要逐次确认的 L2 项目操作（真实工具名）。
 *
 * 这是**正面清单**：不在表里的导出 / 打开 / 新建 / 脚本 / 任意文件接口即使
 * 声明成 `read` 也不会被 L2 放行。打开与新建项目、另存为会跨出“当前项目”，
 * 故意不在此列。
 */
export const AI_PROJECT_OPERATION_TOOLS: readonly string[] = Object.freeze([
  // 当前项目的文本文件管理（宿主实现，ADR-0084）。
  'file.list',
  'file.read',
  'file.write',
  'file.delete',
  // 项目生命周期与导入导出。
  'struct.save',
  'struct.export_model',
  'struct.export_results',
  'struct.export_material_takeoff',
  'struct.export_quantity_takeoff',
  'cad.file_save',
  'cad.export_dxf',
  'cad.export_layout',
  'cad.export_3dm',
  'cad.mesh_export',
  'cad.import_dxf',
  'cad.import_3dm',
  'cad.mesh_import',
  // 求解：L2 下可以发起，但每次都需要用户确认。
  ...AI_SOLVE_TOOLS,
])

const AI_PROJECT_OPERATION_SET: ReadonlySet<string> = new Set(AI_PROJECT_OPERATION_TOOLS)

/** 是否是 L2 才允许的项目级操作。 */
export function isAiProjectOperation(name: unknown): boolean {
  return typeof name === 'string' && AI_PROJECT_OPERATION_SET.has(name)
}

/** L0 只读：写工具和项目操作都不执行。 */
export const AI_READ_ONLY_BLOCKED_REASON =
  '当前 AI 权限是 L0 只读：不得修改文档、项目文件或发起求解，只允许读取与回答。'

/** L1 / 未开放 L2 时，项目级操作的可读拒绝原因。 */
export const AI_PROJECT_PERMISSION_REQUIRED_REASON =
  '项目级操作需要把 AI 权限切到 L2 项目受控，并且每次执行前由用户确认；当前权限只允许读取与可撤销的文档编辑。'

/** 项目级操作缺少用户确认时的统一原因（客户端确认框与服务端网关共用语义）。 */
export const AI_PROJECT_CONFIRMATION_REQUIRED_REASON =
  '项目级操作每次都需要用户在宿主确认框中明确允许；未确认、被拒绝或权限已变化时不得执行。'
