# @zhuoju36/bio-plugin-ai

AI 助手：把工具表交给模型，驱动图纸编辑。按
[ADR-0016](../../docs/adr/0016-llm-as-caller.md)，模型是**一等调用方，不是一等层**——
它只负责把人的意图翻译成一串工具调用，不持有状态、不做判定。

## 两个半边

| 半边 | 位置 | 职责 |
|---|---|---|
| 服务端 | `src/index.ts` | `ctx.ai.chat()`：转发到 OpenAI 兼容接口。**密钥只在这里** |
| 客户端 | `client/` | 面板 + 工具调用循环（`agent.js`） |

密钥不进浏览器是刻意的：浏览器能读到的东西，用户也能读到，
而一个能花额度的 key 不该出现在页面里。客户端只 POST `/api/ai/chat`。

## 循环是怎么跑的

```
用户一句话
   ↓
agent.run()  ── chat({ messages, tools }) ──▶  /api/ai/chat ──▶ 模型
   ↓                                                    │
   │◀────────── message（可能带 tool_calls）────────────┘
   ↓
tools.call(name, args)   ← window.__draftTools（由另一个插件提供）
   ↓
{ ok, result } 写回历史，继续下一轮（直到没有 tool_calls 或到上限）
```

三条刻意的决定：

- **回给模型的是规范值（JSON），不是给人看的那句话。** 混在一起，模型就会去解析散文取 id。
- **工具失败不中断循环。** 模型看到 `{ ok: false, error, issues }` 才能自我修正。
- **有上限**（缺省 8 次）。没有上限的循环会烧额度，也会让"它到底在干什么"变得不可解释。

## 什么时候会问用户

只有**不可恢复**的操作会问——判据是"用户能不能把数据拿回来"，不是"听起来危不危险"：

| `impact` | 例子 | 行为 |
|---|---|---|
| `read` | `get_state` · `query_entities` | 直接做 |
| `reversible` | `move` · `delete` · `array_*` | 直接做（能撤销就是安全的） |
| `irreversible` | `save_dxf` | **面板里点"确认执行"才做** |

实现上分三层，各管一件：

- 工具声明 `impact`（缺省 `irreversible`，漏标只会多问一次）；
- `runTool` 在参数校验之后拦下，返回 `requiresConfirmation` 且**不执行**；
- 面板把确认渲染成一行，"确认执行 / 取消"——模型没有资格替用户点头。

## 软依赖 CAD

清单里对 CAD 只有 `recommends`：没有图纸能力时这个插件照常加载，
面板会出现，只是会说"当前没有图纸能力"，而不是消失或给假按钮
（ADR-0016 §六、ADR-0011 的降级语义）。

## 配置

| 项 | 缺省 | 说明 |
|---|---|---|
| `baseUrl` | `https://api.deepseek.com` | OpenAI 兼容的根地址，路径自动补 `/chat/completions` |
| `model` | `deepseek-chat` | 模型名 |
| `apiKey` | 空 | 留空则读 `BIO_AI_API_KEY` |

未配置时 `/api/ai/status` 报 `configured: false`，面板据此提示怎么配；
`/api/ai/chat` 会返回一条**可操作**的错误，而不是一句 "unauthorized"。

## 测试

```
node --test packages/bio-plugin-ai/test/*.test.js   # 12 个：工具调用循环
node --test packages/bio-plugin-ai/src/*.test.ts    # 7 个：供应商返回体的归一化
```

循环用假模型 + 假工具跑，不需要网络也不需要浏览器；归一化用假 `fetch` 跑，
钉住的是"content 为 null 但有 tool_calls""choices 为空""错误体是纯文本"这类形状问题。
