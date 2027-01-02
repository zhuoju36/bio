# 隐私说明（PRIVACY）

> 本文回答一个问题：**用 BiO 的时候，你的数据去了哪里。**
> 事实核查时间：2026-11-29（P223）。文中每条结论都指向具体代码位置，便于复核。
> 相关文件：[`DISCLAIMER.md`](DISCLAIMER.md)、[`SECURITY.md`](SECURITY.md)、
> [`NOTICE`](NOTICE)。

---

## 0. 一句话

**本地优先**：项目数据、模型、计算结果、AI 会话都落在**你自己机器**的目录里，
默认不外发；唯一的外发是**你主动使用 AI 助手时**把对话上下文发给模型提供方
（默认 DeepSeek）。**没有遥测、没有统计、没有崩溃上报、前端不加载任何外部资源。**

---

## 1. 本地优先：数据落在哪

### 1.1 实例数据目录（默认 `~/.bio`）

由 `examples/bio-demo-web/server.ts` 决定：
`BIO_DATA_DIR` 环境变量优先，否则 `<用户主目录>/.bio`（ADR-0012 §七：设置是
实例数据，不在仓库里）。

| 路径 | 内容 | 敏感性 |
|---|---|---|
| `<DATA_DIR>/settings/<插件名>.json` | 各插件设置。**若你在设置页填了 AI 的 API Key，它会以明文存在这里** | 高（密钥） |
| `<DATA_DIR>/ai-sessions/<id>.json` | AI 会话快照：完整对话 `messages` + 事件流 `events`（含工具调用参数与结果） | 高（可能含项目数据） |
| `<DATA_DIR>/arch-geo.json` | 三维几何文档（构件的内存态快照，原子写） | 中（项目数据） |
| `<DATA_DIR>/workspace-roots.json` | 工作区根目录注册表（你添加过的项目目录路径） | 中（本机路径） |
| `<DATA_DIR>/plugin-overrides.json` | 插件启用/禁用覆盖 | 低 |
| `<DATA_DIR>/active-profile.json` | 当前配置（Profile）的选择 | 低 |
| `<DATA_DIR>/struct-results/<guid>/<inputHash>.bin.gz`<br>（可用 `BIO_RESULTS_DIR` 覆盖根目录） | 求解结果的服务端缓存（gzip + `v8.serialize`，跨 Node 大版本失效） | 中（工程结果） |
| `<DATA_DIR>` 之外：工作区项目目录 | `project.json`（项目输入）与你自己的图纸/模型文件 | 高（项目数据） |

默认的工作区根是 `~/bio-projects`（`BIO_WORKSPACE_DIR` 只用于首次播种）。

### 1.2 浏览器本地存储（localStorage）

只在浏览器里，不上传。**不含文档内容**：

| 键 | 用途 |
|---|---|
| `bio-ai.session-id.v1` | AI 会话 id（刷新后按 id 恢复会话） |
| `bio-ai.command-history.v1` | AI 面板的命令历史 |
| `bio-plugin-struct.display.v1` | 结构视图显示偏好（颜色/线宽/变形开关等） |
| `bio.cad3d.cplanes.v1` | 工作平面（CPlane）偏好 |
| `bio-ui.locale.v1` | 界面语言 |
| `bio-ui.layout.v1` | 布局偏好 |

这些键在隐私模式/被策略禁用时会退化为内存（不写盘、不报错）。
**本应用不设置 Cookie**（服务端代码中没有 `Set-Cookie`）。

---

## 2. AI 对话会发送给模型提供方

这是本软件**唯一**把数据发到本机之外的路径。

### 2.1 发给谁

| 提供方 | 地址 | 何时使用 |
|---|---|---|
| **DeepSeek**（默认） | `https://api.deepseek.com` | 默认配置；模型 `deepseek-flash`（可换 `deepseek-v4-pro`） |
| **Kimi（Moonshot）** | `https://api.moonshot.cn/v1` | 设置里把 provider 改成 `kimi` |
| `fake`（本地假提供方） | 不出网 | 测试/演示；用于不花费用、不联网的回归 |

配置与预设集中在 `packages/bio-plugin-ai/src/index.ts`。

### 2.2 发什么

一次 AI 请求包含：

1. **系统提示词**：基础规则 + 结构领域知识 + 角色叠加 + **动态上下文**
   （当前文档摘要、当前选择、校验 issues、工具表、锁定状态、profile 能力）；
2. **你的消息**；
3. **工具调用与工具结果**：为了让模型能读模型/改图纸，工具结果里可能包含
   **构件 id、坐标、荷载、验算结论、结果数值**等工程数据；
4. 模型的回复。

也就是说：**开了 AI 就等于把当前项目的相关片段交给模型提供方**。这些内容
在对方服务器上的保留、使用与训练策略由其隐私政策决定，**本仓库无法控制**。

### 2.3 不想发出去怎么办

- **不用 AI**：关掉 AI 插件即可，其余功能（建模、求解、验算、导入导出）全部
  在本地完成，不联网；
- **用假提供方**：`AI_PROVIDER=fake`（测试用，不产生真实智能）；
- **换提供方/自建网关**：把 `baseUrl` 指向企业自建的 OpenAI 兼容网关，
  由网关审计与脱敏；
- **脱敏后再问**：不要把客户名、地址、合同信息粘进对话。

### 2.4 API Key

- 读取顺序：设置里显式填的 Key → 提供方环境变量（`DEEPSEEK_API_KEY` /
  `MOONSHOT_API_KEY` / `KIMI_API_KEY`）→ 回退 `BIO_AI_API_KEY`；
- **推荐用环境变量**：设置页填的 Key 会明文落在 `<DATA_DIR>/settings/*.json`；
- Key 只用于向该提供方发请求；不写日志、不进 commit（见 `SECURITY.md` §7）。

---

## 3. 无默认遥测（已核实）

核查方式：在 `packages/`、`examples/`、`scripts/` 全量检索
`telemetry`、`analytics`、`sentry`、`posthog`、`mixpanel`、`umami`、`ga4`，
并逐个检查依赖清单。

结论：

- **没有任何遥测/统计/崩溃上报代码**，依赖里也没有相应 SDK；
- **前端不加载任何外部资源**：`index.html` 无 CDN、无外部字体、无统计脚本；
  代码里出现的 `fetch` 全部指向同源的 `/api/*`（本地服务）；
- 唯一的外部域名是 `api.deepseek.com` 与 `api.moonshot.cn`（AI，需主动使用）；
- 若将来引入任何遥测，**必须先改本文件与 `NOTICE`**，并默认关闭/可选开启。

---

## 4. 文件导入与上传

- 导入（DXF/DWG、3DM、glTF/GLB、OBJ/STL/PLY、STEP 等）由**本地服务进程**读取
  你指定的文件；文件不会因此上传到任何云服务；
- 服务**默认只监听 `127.0.0.1`**（`server.listen(PORT, '127.0.0.1')`），
  局域网/公网默认访问不到；
- 注意：**本地服务没有内置鉴权**。把它绑定到非回环地址或放到公网反代后面时，
  访问控制与传输加密必须由你自行配置（见 `SECURITY.md` §4.1）。

---

## 5. 企业自托管建议

1. **部署在受控网络**：单机或内网；不要默认把端口暴露给公网；
2. **数据目录放加密卷**：`BIO_DATA_DIR` 指到加密盘/受管盘，并纳入备份策略
   （结果缓存可丢，`project.json` 不能丢）；
3. **AI 走企业网关**：把 `baseUrl` 指向内部 OpenAI 兼容网关，统一审计、脱敏、
   限流；没有合规网关时，建议直接关闭 AI；
4. **Key 由环境注入**：用部署平台的 Secret 机制，不落配置文件；
5. **多用户隔离**：一个实例一个 `BIO_DATA_DIR` + 一个 OS 账号，**不要**多个
   用户共享同一目录（服务没有账号体系）；
6. **审计**：关注 `<DATA_DIR>/ai-sessions/` 与 `settings/` 的访问权限；离职/项目
   结束时按 §6 清理。

---

## 6. 数据删除

本软件没有"云端账号"，所以删除就是删本机文件：

```bash
# 1) 项目文件：在项目目录里自行删除（或先备份）
# 2) AI 会话、结果缓存、设置（含可能的 API Key）
rm -rf ~/.bio/ai-sessions ~/.bio/struct-results
rm -f  ~/.bio/settings/*.json ~/.bio/arch-geo.json

# 3) 浏览器本地存储：DevTools → Application → Local Storage → 删除上述键
#    （或直接清空该站点的存储）
```

注意：

- 删除 `~/.bio` 整目录 = 清空所有实例数据（**先备份 `project.json`**）；
- 浏览器 localStorage 里的内容不会因为删服务端文件而消失，要单独清；
- 已经发给模型提供方的对话**不在本机**，删除本机会话不会撤回对方持有的副本；
  如涉密，请按提供方的数据删除渠道处理；
- 备份/快照/磁盘镜像里可能残留已删文件——涉密数据用加密盘并做安全擦除。

---

## 7. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-11-29 | 首版（P223）：按代码核实数据目录、localStorage 键、AI 提供方与"无遥测"结论 |
