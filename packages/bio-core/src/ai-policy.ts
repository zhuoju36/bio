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
