# ADR-0005：平台门面服务与平台自有的插件清单层

- **状态**：已接受
- **日期**：2026-11-18
- **影响**：插件 API 的形状、插件的装载方式

---

## 背景

P1 需要回答两个具体问题：

1. 平台的服务（空间索引、协调、profile 注册表）如何暴露给插件？
2. 插件如何被装载——直接调用？还是配置文件？第三方装载器？

---

## 决策一：平台服务收拢到单一门面 `ctx.bio`

平台服务**不**平铺成 `ctx.coordination` / `ctx.spatial` / `ctx.profiles`，
而是收拢为一个门面服务 `ctx.bio`，其下挂各能力：

```ts
ctx.bio.spatial
ctx.bio.coordination
ctx.bio.profiles
ctx.bio.plugins
```

### 理由

**撞名风险由所有插件承担。** Cordis 的惯例是每个服务占一个 `ctx.<key>`，
但 `coordination`、`spatial`、`profiles` 这类通用名极易与第三方插件的槽位撞名。
平台服务是**每个**插件都要用的，撞名的代价由全体插件承担——这是最不该承担风险的地方。

**插件不应直接依赖 Cordis 的 API**（[ADR-0002](0002-cordis-adapter-layer.md)）。
门面让"平台能力"成为**一个**命名空间，插件面对的是平台契约而不是运行时细节。

**命名空间留给插件。** 插件自己的服务（`ctx.mep`、`ctx.render`、`ctx.struct`）
占据各自清晰的槽位，不会与平台能力混淆。

### 被否方案

| 方案 | 否决理由 |
|---|---|
| 平铺 `ctx.coordination` 等 | 通用名撞名风险由全体插件承担 |
| 每个专业一个平台槽位（`ctx.struct` 等） | 核心不应知道专业；专业模型是插件的事 |
| 插件直接访问 `ctx.core` 等内部对象 | 重新引入对运行时内部的耦合 |

### 后果

- 插件访问平台能力的写法统一为 `ctx.bio.*`
- 平台新增能力时，门面加一个属性即可，不新增 ctx 槽位

---

## 决策二：平台自带插件清单层，而非直接采用 Cordis loader 的配置树

平台的插件装载走**自有的清单格式**（`PluginManifest`），
由宿主实现校验、兼容性检查、依赖排序与装载：

```ts
await host.load([
  { id: 'struct', entry: '@acme/struct-plugin', sdkRange: '^0.1.0', trustLevel: 'partner' },
])
```

### 理由

**清单要承载平台特有的语义。** Cordis loader 的 `EntryOptions` 有
`inject` / `config` / `disabled`，但没有平台需要的：

| 字段 | 用途 |
|---|---|
| `sdkRange` | 契约版本兼容性检查——插件声明自己兼容哪个契约范围 |
| `trustLevel` | 可信级别（official / partner / community / experimental） |
| `capabilities` | 能力声明，可被索引与展示 |
| `requires` | 插件间依赖，决定装载顺序 |

**清单是可展示的。** 它是纯数据，可以被索引、被 UI 展示、被审计——
一个"某个模型的结果由哪个插件、什么可信级别产出"的问题，
需要清单层才能回答。

**装载失败必须显式。** 清单层对每一条清单给出
`loaded / skipped / failed` 的结论与原因，不静默吞掉。

### 插件入口的解析基准

清单里的 `entry` **必须从应用根目录解析**（`HostOptions.pluginRoot`，
缺省 `process.cwd()`），而不是从宿主包自己的位置。

理由：插件是**应用**装的，不是平台库装的。若从宿主包解析，
`@scope/some-plugin` 只有宿主恰好依赖它时才能解析到。

> 这个缺陷最初被 npm 的扁平提升掩盖了。迁到 pnpm 的严格 node_modules 布局后立刻暴露：
> 示例插件解析失败，并给出「无法从应用根目录解析插件入口」。
> 顺带说明：应用要在自己的 `package.json` 里**声明它用到的插件** —— 这是正确语义，
> 而不是把插件塞进平台库的依赖。

### 依赖排序

按 `requires` 做**拓扑排序**，环与缺失依赖都**显式失败**——
静默改变装载顺序会让插件在不可预测的时刻拿到未就绪的依赖。

注意这与 Cordis 的 `inject` 是**两层不同的机制**：

| 机制 | 粒度 | 语义 |
|---|---|---|
| 清单 `requires` | 插件之间 | 整个插件的装载顺序 |
| Cordis `inject` | 服务之间 | 构造某服务前，其依赖服务须已就绪 |

### 被否方案

| 方案 | 否决理由 |
|---|---|
| 直接用 `@cordisjs/plugin-loader` 的配置树 | 缺 `sdkRange` / `trustLevel` / `capabilities`；配置树面向"启用/禁用"，不面向"兼容性声明" |
| 只用 `ctx.use()` 程序化装载 | 无法表达兼容性、信任级别与依赖顺序；部署时需写代码 |
| 自定义 YAML 格式 | JSON 已够用；YAML 引入解析依赖与缩进歧义 |

### 后果

- 平台多维护一层清单格式（已冻结于 `PluginManifest`）
- Cordis loader 仍可作为**进阶**装载路径并存，但不在 v0 契约内

---

## 附：Cordis 的 traceable proxy 语义

Cordis 的服务是**逐次访问新建的代理对象**，因此：

```ts
ctx.bio === ctx.bio   // false
```

这是 Cordis 的既定语义（代理会携带当前 fiber 的作用域信息）。
平台**不**改变它，但必须在文档中写明，否则插件作者会把它当成 bug。

宿主侧缓存了一份门面引用，使 `host.bio` 在多次访问间保持同一对象；
插件侧请比较**属性**而非引用。

---

## 关联

- `docs/ARCHITECTURE.md` §3、§5.2
- `packages/host/src/services.ts`（门面）
- `packages/host/src/manifest.ts`（清单装载）
- `packages/sdk/src/index.ts`（`PluginContext` 扩展点）
- [ADR-0002](0002-cordis-adapter-layer.md)
