# 插件管理（设置页：启用 / 禁用）

> 对应真机验收 [`p154-acceptance.mjs`](ui-mockups/real/p154-acceptance.mjs)（67/67）
> 与 `examples/bio-demo-web/src/plugin-overrides.ts`、`profile-switch.ts`。

## 1. 它是什么 / 不是什么

**是**：在当前 profile（`examples/bio-demo-web/src/profiles.ts` 的命名组合）里，
把某几个插件**关掉**或**重新打开**，并让服务端立即按新组合重建运行时。

**不是**：

- 安装 / 卸载 / 升级插件——插件清单来自代码里的 profile 与已安装的依赖包；
- 热插拔单个插件——客户端插件没有卸载编排，所以统一走"整页重载"（与切换专业
  同一条结构性保证）；
- 关闭某个插件里的某个功能——那是插件自己的配置（设置页的「插件配置」分区，
  由 `/api/settings` 的 schema 驱动），与"装不装它"是两件事。

## 2. 架构：profile + overrides + reconfigure

```
profiles.ts (代码)            DATA_DIR/plugin-overrides.json (实例数据)
  struct { AI, workbench,        { "version": 1,
           solver, multistory,      "profiles": { "struct": ["bio-plugin-ai"] } }
           struct, tools, files }              │
              │                                │ 按 profile id 取禁用集合
              └───────────────┬────────────────┘
                              ▼
                    applyOverrides(profile, disabled)
                    → 过滤 manifests（空层去掉）
                              ▼
          ProfileSwitchController.reconfigure(filtered profile)
          #publish(null) → dispose() → resetSession() → apply()
                              ▼
                  成功：返回 { reload: true } → 客户端 location.replace('/')
```

- **禁用集合按 profile id 隔离**：`struct` 关掉 AI 不影响 `cad-only` 的 AI；
  切到别的 profile 再切回来，`struct` 的开关仍生效（`switchTo` 也会按目标
  profile 的开关过滤，见 `resolveProfile`）。
- **不写 `active-profile.json`**：专业没变，只是插件组合变了。
- 存在 `plugin-overrides.json` 里的是 **id 列表**，不是整个清单：profile 改了
  （新增/删除/重排插件）之后数据仍然可解释；新增插件默认启用，不会被历史数据
  误关。

### 为什么过滤 manifests 而不是写 `manifest.disabled`

`composeProfile` 支持 `disabled: true`，但本功能选择在装配前**过滤掉**：

- `/api/plugins` 是开关表的唯一权威来源（含被禁用项），不需要再让装配报告
  重复记录一遍"被禁用"；
- 过滤后 `clientModules` / 能力表直接就是新环境，客户端不需要再理解一层
  "清单里有但它没装"。

代价是 `bootReport.disabled` 为空（开关状态看 `/api/plugins.disabled`）。这是
有意的单一事实来源。

## 3. 存储与启动规范化

文件：`<DATA_DIR>/plugin-overrides.json`（`BIO_DATA_DIR`，默认 `~/.bio`），
原子写（同目录临时文件 + rename）。

```json
{ "version": 1, "profiles": { "struct": ["bio-plugin-ai"] } }
```

启动时：

1. `readPluginOverrides` 读文件；缺失 → 全部启用；坏 JSON / 未知 version /
   畸形字段 → **空覆盖 + warning**，绝不阻塞启动；
2. `normalizeOverrides` 把每个 profile 的集合规范化：
   - 未知插件 id 丢弃（避免拼写错误永久残留）；
   - 缺少 `requires` 级联项的自动补全（手工编辑/旧版本文件）；
   - 覆盖了全部插件的条目**整条忽略**（至少保留一个启用插件）；
3. `applyOverrides` 过滤启动实际装配的 profile；
4. **先过滤再预检**：`preflightDraftModule` 按实际装配的插件判断是否需要 CAD
   （在 `cad-only` 里关掉 CAD 后，重启不再要求 `DRAFT_MODULE`）。

规范化只改内存视图，**不静默改写用户文件**；所有异常都带 warning 显示在
`/api/plugins.warnings`。

## 4. HTTP API

### `GET /api/plugins`

仅在当前有可用环境时返回（切换/重建期间走通用 503）：

```json
{
  "ok": true,
  "profile": { "id": "struct", "name": "结构设计", "description": "…" },
  "plugins": [
    {
      "id": "bio-plugin-struct-solver-femrs",
      "name": "femrs 求解器",
      "entry": "./src/femrs-plugin.ts",
      "trustLevel": "official",
      "requires": ["bio-plugin-struct-workbench"],
      "provides": ["structSolvers"],
      "client": false,
      "server": true,
      "enabled": true,
      "note": "降级装配：缺 …"
    }
  ],
  "disabled": [],
  "warnings": []
}
```

- `plugins` 是**基础 profile 的完整清单**（含被禁用项），按清单层顺序；
- `enabled` 只看禁用集合与装配失败，不由客户端推导；
- 类型列口径（清单没有显式 server 标志，按**贡献面**推导）：
  - `client` = 有客户端模块；
  - `server` = 声明了 `provides` / `capabilities` / `requires` / `recommends`；
  - 两者都有 = 服务端 + 客户端；`bio-plugin-files` 是纯客户端面板（server=false）。

### `POST /api/plugins/toggle`

```json
{ "id": "bio-plugin-ai", "enabled": false, "confirm": true }
```

成功（200）：

```json
{
  "ok": true, "reload": true, "unchanged": false,
  "profile": { "id": "struct", "name": "结构设计" },
  "plugins": [ … ], "disabled": ["bio-plugin-ai"],
  "dependents": [{ "id": "…", "name": "…" }],
  "warnings": []
}
```

客户端收到 `reload:true` 后 `location.replace('/')`；API **不**替客户端重载。
幂等请求（状态本来就是目标值）返回 `reload:false, unchanged:true`，不重建运行时、
不重载页面。

失败：

| 状态 | code | 场景 |
|---|---|---|
| 400 | `plugin-unknown` | id 不在当前 profile 的清单里（id 永远来自清单，不猜） |
| 400 | `plugin-toggle-invalid` / `invalid-json` | 请求体缺字段 / 不是 JSON |
| 409 | `plugin-toggle-needs-confirm` | **禁用**时当前有打开的项目且未带 `confirm:true` |
| 409 | `plugin-toggle-needs-dependency` | 启用时直接 `requires` 仍被禁用；message 列出先启用谁 |
| 409 | `plugin-last-enabled` | 禁用后没有任何启用插件（含级联导致） |
| 409 | `profile-switch-in-progress` / `profile-reconfigure-busy` | 已有重建/求解在途 |
| 500 | `plugin-toggle-persist-failed` | 运行时已切换，但写 `plugin-overrides.json` 失败 |
| 500 | `profile-switch-failed` 等 | 目标组合装配失败（控制器已回滚到变更前环境） |
| 503 | `profile-switching` / `profile-unavailable` | 重建/切换期间或服务不可用 |

规则：

- **级联禁用**：禁用 P 时，所有（传递）`requires` 含 P 的插件一起禁用；响应
  `dependents` 列出它们，客户端确认框必须先把它们说清楚（**不静默级联**）。
- **至少保留一个启用插件**：最后一个（含级联到最后一个）直接 409。
- **启用不自动满足依赖**：先启用 `requires` 里的插件，否则 409；不做静默自动启用。
- **先动运行时、再落盘**：成功响应前运行时已经是新组合；写盘失败会把运行时
  切回变更前的组合并返回 500，避免"界面禁用成功、重启又恢复"的假成功。写盘
  失败且回滚也失败时，按 `profile-switch` 的 `profile-unavailable` 语义处理。

## 5. 重启 / 重载语义

| 事件 | 结果 |
|---|---|
| 禁用/启用成功 | 服务端 dispose → 清会话 → apply 过滤后 profile；客户端整页重载 |
| 打开的项目 | **会被关闭**（`resetSession`）；服务端在禁用时要求 `confirm:true`，客户端对所有开关都先弹确认 |
| 装配失败 | 控制器回滚到**变更前实际环境**（可能本身就是过滤版），返回 500；页面不重载 |
| 写盘失败 | 运行时回滚到变更前组合，返回 500；页面不重载 |
| 进程重启 | 从 `plugin-overrides.json` 恢复；仍然按 profile id 隔离 |
| 切换专业 | `switchTo` 按目标 profile 自己的禁用集合过滤；**不会**让别的 profile 的开关串进来 |

### 客户端确认

分区用浏览器原生 `window.confirm`（同步、一次性确认），不是仓库的
`openDialog`：`openDialog` 是**非模态**窗口，适合"边看模型边填表"，不适合
"这次操作会关闭项目并整页刷新"这种必须当场答完的确认。没有 `confirm`
（非浏览器环境）时**不做变更**，避免静默级联/刷新。

## 6. 边界与已知取舍

- **不能安装 / 卸载 / 升级**插件，也不能改插件清单（那是代码与依赖包的事）；
- **不能热替换单个插件**：整页重载丢弃旧客户端实例，这是刻意的结构性保证
  （客户端插件没有卸载编排）；
- **禁用核心插件会降能力**：例如禁用 `bio-plugin-struct-workbench` 会级联关掉
  求解器/特化/工具表，`/api/solve`、`/api/struct/*` 会按现有能力检查返回 503；
- **禁用纯客户端插件**（如文件管理器）只影响界面，不影响服务端能力；
- 有未保存修改时，客户端与服务端都只以 `confirm` 为准；服务端不知道浏览器里的
  "未保存"标记，界面的二次确认是产品行为，API 的 `confirm` 是显式事实。

## 7. 测试

- 纯函数：`examples/bio-demo-web/src/plugin-overrides.test.ts`
  （坏文件、原子写、profile 隔离、级联、最后插件、依赖冲突、空层、启动规范化）；
- 状态机：`examples/bio-demo-web/src/profile-switch.test.ts`
  （`reconfigure` 顺序、同 id 不短路、不写 active-profile、失败回滚到过滤版、
  忙/确认/串行/预检）；
- 真机：`node docs/ui-mockups/real/p154-acceptance.mjs`（端口 5215，67/67）。
