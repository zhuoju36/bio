# ADR-0014：cordis loader 作为运行时引擎，而非条目模型

- **状态**：已接受
- **日期**：2026-11-19
- **影响**：`installLoader` / `createProfileRuntime`、bio-host 新增 4 个 peer 依赖

---

## 背景

[ADR-0013](0013-settings-from-config-schema.md) 定下了"设置从插件 Config schema 派生"。
但设置页改完配置**需要不重启就生效**——BiO 自己的 `loadPlugins` 是一次性的，没有热更新。
一个改完要重启的设置页，在用户眼里等于假设置页。

因此需要一套运行时引擎。候选是 cordis 的 loader（`@cordisjs/plugin-loader`，
DSH 也用它）。

问题：是**改为**它的条目模型（`EntryOptions` 取代 `PluginManifest`），
还是**接上**它（manifest 保持契约，loader 做引擎）？

---

## 决策

### 一、不改为，要接上

两者不是同一层东西：

| | BiO 的 `PluginManifest` | cordis 的 `EntryOptions` |
|---|---|---|
| 是什么 | **声明契约**：插件是谁、可不可信、要什么 | **运行时引擎**：怎么装载、怎么热更新、怎么隔离 |
| 字段 | `sdkRange` `trustLevel` `provides` `requires` `recommends` | `id` `name` `config` `group` `disabled` `inject` `isolate` `intercept` |
| 变更 | 一次性装载 | 可变，`entry.update()` → `refresh()` |

与 [ADR-0002](0002-cordis-adapter-layer.md) 同一条原则：**框架不泄漏进契约，但承担运行时。**

### 二、分工

```
BiO 的职责（loader 没有）              loader 的职责
├── sdkRange 契约版本兼容              ├── 装载与卸载
├── trustLevel 信任级别                ├── 热更新（entry.update → refresh）
├── requires / recommends 条目依赖      ├── isolate / intercept（按条目隔离服务）
└── 结构化装载结果（含降级说明）         └── group 嵌套组
```

`apply()` 的顺序是：**composeProfile → 校验清单 → 硬依赖排序 → 交给 loader**。
loader 拿到的永远已经是"干净"的条目。

### 三、`isolate` / `group` 暂不接

v0 只覆盖**装载 + 热改配置**两条路径。`isolate`（按条目隔离服务 realm）与
`group`（嵌套组）留到确有需要时再接——它们不影响现在的契约形状。

### 四、`installLoader` 封装一个硬性顺序

**必须先设 `ctx.baseUrl`，再挂 Loader。**

实测踩出来的坑：loader 的 `import()` 读的是 **`ctx.baseUrl`**（Context 属性，
不是 `loader.config.baseUrl`），而且 `Loader` 构造时就用它初始化了内部模块解析器。
顺序反了会得到：

```
[logger.error] Invalid URL      ← 只有这一行
create() 返回成功               ← 条目 id 照常返回
entry.fiber === undefined       ← 插件根本没挂载
```

**这是最恶劣的一类失败：不报错、返回成功、插件不在。**
所以把这个顺序封进 `installLoader()`，并让 `createProfileRuntime()`
在 `ctx.baseUrl` 缺失或不一致时**立即抛错**，而不是等条目静默不挂载。

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 改为 loader 的 `EntryOptions` 作为唯一条目模型 | 丢掉 `trustLevel` / `sdkRange` / `recommends`（ADR-0005、ADR-0011 的根基） |
| 不接 loader，自己写热更新 | 重写 isolate/intercept/group 的全部语义，成本远超接线 |
| 保留 `loadPlugins` 作为唯一路径 | 没有热更新，ADR-0013 的设置页无法落地 |
| 直接把 `loader.config.baseUrl` 当作解析基准 | 实测无效——loader 读的是 `ctx.baseUrl` |

---

## 后果

**正面**
- 拿到热更新：设置页改完配置原地重挂，不重启
- 拿到 `isolate`/`intercept`/`group` 的后续可能性（暂未接）
- `PluginManifest` 作为契约不变，ADR-0005 / ADR-0011 不受影响
- 结构化装载结果（`failed` / `degraded` / `disabled`）仍由 BiO 产出

**负面**
- bio-host 新增 4 个依赖：`@cordisjs/fs` `@cordisjs/fs-node` `@cordisjs/include` `@cordisjs/loader`
  （cordis 声明的 peer，README 里已记录；缺任一条目就会挂载失败）
- 多一层适配（manifest → `EntryOptions`）
- `installLoader` 的顺序约束是**隐式契约**，只能靠封装与断言保护
- loader 仍是 `1.0.0-rc.9`，API 可能变动

**中立**
- `updateConfig` 目前对所有字段一视同仁。`volatile` 的语义是"热改不重算"，
  是否同时触发重算由上层决定——这条留给设置服务（ADR-0013 待做部分）

---

## 关联

- [ADR-0002](0002-cordis-adapter-layer.md)（cordis 适配层）· [ADR-0005](0005-platform-facade-and-manifest.md)（清单层）· [ADR-0011](0011-cad-editing-as-base-profession.md)（软依赖）· [ADR-0012](0012-discipline-profiles.md)（profile）· [ADR-0013](0013-settings-from-config-schema.md)（设置）
- 实现：`packages/bio-host/src/loader-adapter.ts`
