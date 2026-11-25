# P76 验收：AI 助手设置的用户反馈 / UX（secret 不回显 · 测试连接 · 面板即时同步）

- 分支：`feat-ai-ux`
- 基线：`063e452`
- 工作目录：`/home/zhuoju36/software-automation/bio-wt/ai-ux`
- 验收时间：2026-11-25
- 演示地址：`http://127.0.0.1:5187/`（Playwright Chromium 真机）
- 实现提交：`feat-ai-ux` 上本任务的提交（`git log --oneline -1`）

> 端口说明：任务给的 `5169` 在本机被另一个 worktree 的演示服务（`/tmp/bio-p74-baseline`）
> 占用，`5170`/`5171` 也被其它代理占用。按"不抢别人端口"的约定，本次验收改用
> `5187`，脚本用 `BIO_DEMO_URL` 指定，不写死端口。演示服务的数据目录隔离在
> `/tmp/p76-bio-data`，不影响用户的 `~/.bio`。

## 1. 要解决的问题

用户改完 API Key / 服务商 / 模型后，界面上只有一句 `已生效`，但：

1. 不知道**服务端**有没有读到 key（key 可能来自环境变量，也可能根本没配）；
2. 不知道这个 key **能不能用**；
3. 设置页保存后 AI 面板不更新，必须刷新页面才看到变化；
4. `/api/settings` 把 `apiKey` **明文**回给浏览器——这是安全问题，不是 UX 问题。

本轮用"真实状态 + 真校验"解决 1–3，用 `secret` 字段契约解决 4。

## 2. `secret` 字段契约（`bio-core` → `bio-settings` → `bio-ui`）

### 2.1 声明

`packages/bio-core/src/config.ts` 的 `kind:'string'` 增加可选 `secret?: boolean`；
`AI_CONFIG.apiKey` 设为 `secret: true`。`describe()` 原样透传该标记
（浏览器据此渲染密码框），校验与持久化行为**不变**（插件拿到的仍是真值）。

### 2.2 回传掩码（`bio-settings`）

`describe()` / `/api/settings` 的每条 entry：

| 字段 | 普通字段 | `secret: true` 字段 |
|---|---|---|
| `value` | 有效值 | **空串** |
| `base` | profile 基线 | **空串**（键保留） |
| `user` | 用户层覆盖 | **空串**（键保留 = 覆盖标记） |
| `secrets` | 不出现 | `{ apiKey: true/false }`（有效值是否非空） |

- 明文只留在服务端内存/磁盘与 `apply(ns, config)` 的生效路径里；
- `user.apiKey` 抹成空串而不是删键：设置页用"键是否存在"标「已覆盖」，
  语义与"未填"一致（插件会按服务商回退环境变量），不改变行为；
- `reset` 后 `secrets.apiKey=false`、`user` 消失。

### 2.3 表单（`bio-ui/config-form`）

- `secret` 字段渲染 `type="password"` + `autocomplete="new-password"`；
- **永不回填服务端值**（服务端给的是空串）；控件里只可能是用户本次输入；
- 占位：未配置 `未配置`；已配置 `已配置（不显示；输入新值可替换）`，
  由 `secrets` 决定；
- `update(values, secrets?)` 只更新占位，不覆盖用户正在输入的值。

> 为什么保存后输入框还留着用户刚敲的 key？因为清空 key 需要一次 `change` 事件；
> 如果保存后立刻清空，用户就只剩「恢复默认」一条清空路径（会连服务商/模型一起清）。
> 文本框里是**用户本次输入**，不是服务端回显；重新打开设置页时输入框为空、占位
> 「已配置」——验收里用独立标签页验证了这一点。

## 3. 「测试连接」契约（`bio-plugin-ai` + demo server）

### 3.1 服务实现 `verifyAiConnection()`

- 请求：`GET {baseUrl}/models`，`Authorization: Bearer <key>`，**8 秒超时**；
- **不调用 `/chat`**：不消耗 token、不产生费用；
- 成功（HTTP 2xx）：`{ ok:true, latencyMs, models?: string[], modelFound?: boolean }`；
  返回体形状不认识时 `models/modelFound` 留空，不猜；
- 401/403：`ok:false`，`API Key 无效或没有权限（HTTP 401）…` + 服务端原文（截断）；
- 404/405：`接口不支持模型列表…`，提示该服务商可能没有 OpenAI 兼容 `/models`，
  可改「接口地址」或保存后直接发一条对话验证；
- 超时：`连接超时（8 秒）：无法访问 …；检查网络、代理或「接口地址」`；
- 网络错误：`无法连接 {url}：{底层原因}…`；
- 缺 key：不发请求，返回点名环境变量的可操作错误；
- **永不抛异常**（除实现缺陷），全部折成 `{ ok:false, error }`。

### 3.2 端点 `POST /api/ai/verify`

| 情形 | HTTP | 响应体 |
|---|---|---|
| profile 没装 AI 插件 | 503 | `{ok:false, latencyMs:0, error}` |
| 未配置 key | **400** | `{ok:false, latencyMs:0, error: "未配置 API Key：… DEEPSEEK_API_KEY / MOONSHOT_API_KEY …"}` |
| 已配置，成功 | **200** | `{ok:true, latencyMs, models, modelFound}` |
| 已配置，key 无效 / 网络失败 | **200** | `{ok:false, latencyMs, error: "…HTTP 401…"}` |
| verify 自身抛异常 | 502 | `{ok:false, latencyMs:0, error: "测试连接时服务端异常：…"}` |

"key 无效/网络失败"是**测试结论**，所以用 200 + `ok:false`；只有真正的服务端故障
才是 5xx。响应构造抽在 `examples/bio-demo-web/src/ai-verify.ts`，HTTP 层只贴状态码。

## 4. 设置页反馈（demo `settings-sections.js`）

只在 `entry.ns === 'bio-plugin-ai'` 分区的表单底部追加（其它插件不显示）：

```
[恢复默认]  改动即时生效，不需要重启
已保存 · 服务端已读到 API Key（DeepSeek · deepseek-flash）      ← 成功色
[测试连接]  （测试结论，失败时红字，模型不在列表时警告色）
```

### 4.1 状态条（三态）

| 时机 | 文案 | 颜色 |
|---|---|---|
| 打开设置 / 保存成功 + `configured:true` | `已保存 · 服务端已读到 API Key（{provider} · {model}）` | 成功（`.is-ok`） |
| 打开设置 / 保存成功 + `configured:false` | `已保存 · 未检测到 API Key（设置 DEEPSEEK_API_KEY / MOONSHOT_API_KEY，或在此填写）` | 警告（`--bio-warn`） |
| `/api/ai/status` 读取失败 | `无法读取服务端状态：{error}` | 错误（`.is-error`） |

- 打开设置页立刻求值一次（重开设置看到的是服务端现状，不是上次渲染的残影）；
- 每次保存/恢复后重新 `GET /api/ai/status`，不根据表单值推断"已配置"——
  key 可能来自环境变量；
- 所有文案经 `t()` 现取；语言切换时用最近一次真实结果重画状态条与测试结论，
  不重新请求。

### 4.2 「测试连接」按钮（三态）

| 状态 | 表现 |
|---|---|
| 未配置 | disabled；tooltip：`未配置 API Key，无法测试连接：先在「API Key」里填写，或设置环境变量。` |
| 点击中 | 按钮 `测试中…`、禁用；右侧结论清空 |
| 成功 | `连接成功 · {ms} ms · 模型 {model} 可用`（成功色）；`modelFound:false` 时警告色：`但模型 {model} 不在可用列表（服务端返回 {count} 个模型）` |
| 失败 | `连接失败 · {服务端原因}`（红色）——真实 401 / 超时 / 端点不支持，不伪造成功 |

### 4.3 面板即时同步（`bio-plugin-ai/client/panel.js`）

- 面板挂载时仍走 `readStatus`（可注入，保持既有测试结构）；
- 另监听 `window` 的 `bio:settings-changed`（设置保存/恢复后派发），
  事件到达后**重新 `GET /api/ai/status`** 并更新抽屉头的 `DeepSeek · deepseek-flash`
  ↔ `未配置 API Key（设置 → AI 助手）`，**不刷新页面**；
- 未配置时 `title` 给出完整指引（设置 → AI 助手 / 环境变量）；
- 卸载时移除监听（不留给下一个面板）；
- 测试注入 `options.events`（默认 `globalThis`），用 `EventTarget` 模拟事件。

## 5. 真机验收（38 项全部通过）

完整日志见 [p76-ai-ux-log.txt](p76-ai-ux-log.txt)，脚本
[p76-acceptance.mjs](p76-acceptance.mjs)。演示服务使用假 key
`sk-p76-dummy-not-used`，只触发一次真实的 `GET https://api.deepseek.com/models`
鉴权失败（401）；**不调用任何真实 LLM，也不伪造成功响应**。

### 5.1 设置页状态条

![设置状态条](p76-01-ai-settings-status.png)

保存假 key 后：密码框（用户本次输入，掩码显示）、状态条
`已保存 · 服务端已读到 API Key（DeepSeek · deepseek-flash）`、"测试连接"可点。
同时 `/api/ai/status` 由 `configured:false` 变为 `true`（脚本用 curl 断言）。

### 5.2 测试连接真实失败

![测试连接失败](p76-02-ai-test-fail.png)

点击后显示 `连接失败 · API Key 无效或没有权限（HTTP 401）：检查「API Key」是否填错、
过期或被吊销。 服务端说明：{"error":…}`，红色；按钮恢复可点。原因来自真实响应。

### 5.3 面板即时同步

![面板同步](p76-03-ai-panel-sync.png)

同一页面内清空 key → 状态条 `已保存 · 未检测到 API Key…`（警告色），关闭设置抽屉后
AI 抽屉头从 `DeepSeek · deepseek-flash` 变回 `未配置 API Key（设置 → AI 助手）`。
脚本在页面里放了一个 `window.__p76NoReload` 标记，结束时仍为 `true`，证明**没有刷新页面**。

### 5.4 明文不回显（脚本断言）

- `/api/settings` 返回体字符串 **不含** `sk-p76-dummy-not-used`；
- `value.apiKey === ''`、`secrets.apiKey === true`、`user.apiKey === ''`（键存在）；
- 另开一个标签页重新打开设置：API Key 输入框为空、占位
  `已配置（不显示；输入新值可替换）`；
- 控制台 0 错误。

## 6. 验证命令与结果

| 命令 | 结果 |
|---|---|
| `pnpm run build` | 通过 |
| `pnpm test` | 通过（4 组，全部 0 fail） |
| `node --test packages/*/src/*.test.ts` | **2581 项，2558 pass / 23 skipped / 0 fail**（基线 2562；新增 19：core 1 + settings 5 + config-form 4 + AI verify 9） |
| `node --test packages/*/test/*.js` | **259 pass / 0 fail**（本次未改） |
| `node --test packages/bio-plugin-struct-workbench/client/test/*.test.js` | **675 pass / 0 fail**（本次未改） |
| `node --test examples/bio-demo-web/src/*.test.ts` | **381 项，381 pass / 0 fail**（基线 377；新增 verify 端点 4） |
| `node --test packages/bio-plugin-ai/src/*.test.ts` | **26 pass / 0 fail**（原 17 + verify 9） |
| `node --test packages/bio-plugin-ai/test/*.test.js` | **17 pass / 0 fail**（未改） |
| `node --test packages/bio-plugin-ai/client/test/*.test.js` | **11 pass / 0 fail**（原 10 + 设置同步 1） |
| `node --test packages/bio-core/src/*.test.ts` | **87 pass / 0 fail**（新增 secret 透传 1） |
| `node --test packages/bio-settings/src/*.test.ts` | **25 pass / 0 fail**（原 20 + secret 掩码 5） |
| `node --test packages/bio-ui/src/*.test.ts` | **188 pass / 0 fail**（原 184 + config-form 4） |
| `pnpm run typecheck` | 通过（21 个 tsconfig.test.json + 各包 `tsc --noEmit`） |
| `node scripts/i18n-coverage.mjs` | **61.5%**（1611 / catalog 1552；基线 61.1%） |
| `node docs/ui-mockups/real/p76-acceptance.mjs` | **38 项，通过 38，失败 0**；控制台 0 错误 |

## 7. 遗留 / 已知限制

1. **`/models` 不是所有服务商都支持**：404/405 时提示"该服务商可能没有 OpenAI 兼容
   `/models`，可保存后直接发一条对话验证"，不误报成 key 无效；若以后要支持无
   `/models` 的服务商，需要另加"试调用最小对话"的二次验证（会消耗 token，需用户确认）。
2. **`modelFound:false` 只是提示**：服务商可能接受模型别名/延迟上线，所以不把
   "模型不在列表"判为连接失败，只给警告色——最终以对话为准。
3. **清空 key 依赖输入框里的本次输入**：保存后输入框保留用户刚敲的值（掩码），
   清空它即发 `apiKey: ''`；重新打开设置页时输入框为空，此时只能用「恢复默认」
   清空用户层（会同时清服务商/模型覆盖）。若要做"只清 key"的显式按钮，应单独加
   一个 `清除 API Key` 动作，本轮未加。
4. **环境变量优先于"未配置"**：`/api/ai/status` 的 `configured` 是服务端解析后的
   结果（含环境变量回退），所以界面上"已读到 API Key"不等于"用户层里存了 key"。
   这正是状态条不根据表单值推断的原因。
5. **旧验收脚本 `p73-acceptance.mjs` 有一处断言已被本任务取代**：它断言设置页
   API Key 输入框回显 `sk-p73-dummy-not-used`，本轮安全修复后该断言不再成立
   （也不应成立）。P73 文档保留为历史验收记录，不重跑；P76 用"重新打开设置页
   输入框为空"覆盖了"不回显"的正向断言。
