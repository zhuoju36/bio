# ADR-0013：设置从插件 Config schema 派生

- **状态**：已接受
- **日期**：2026-11-18
- **影响**：新增 `defineConfig`（零依赖 schema）、`ctx.settings` 契约、三层配置合并

---

## 背景

[ADR-0012](0012-discipline-profiles.md) 引入专业 profile 之后，BiO 有了
"装配层 + 每条目的 config"，与 DSH 的 settings 所依附的结构同构。
因此上一轮"BiO 没有这层，照搬会把两件事拧在一起"的反对**不再成立**。

问题变成：能否**完全参考** DSH 的 settings 设计。

---

## 前置事实（决定了方案）

**cordis 4.x 的 `Component.Config` 接受的是 `@standard-schema/spec`，不是某个具体库。**

```
lib/index.js:301  function resolveConfig(runtime, config) {
                    if (!runtime.Config) return config;
                    const result = runtime.Config["~standard"].validate(config);
                    if (result.issues) throw new ValidationError(result.issues);
                    return result.value;
                  }
```

`StandardSchemaV1` 只要求一个形状：

```ts
{ "~standard": { version: 1, vendor: string, validate(value) => { value } | { issues } } }
```

**结论：BiO 不需要引入 schemastery（DSH 的 fork），也不需要任何第三方 schema 库。**
一个约 120 行、满足该 interface 的实现即可直接当插件 `Config` 用。

已实测验证（`packages/bio-host/src/config-schema.integration.test.ts`）：
BiO 自写的 `defineConfig` 被 cordis 直接接受、补默认值、拒绝非法配置。

---

## 决策

### 一、设置页从插件 `Config` schema 派生，插件不写设置 UI

与 DSH 同一条原则：

> **加一个设置不需要写界面代码。** 插件声明 schema，表单自动生成。

BiO 的实现路径：

```
插件类 static Config = defineConfig({...})
  → cordis 校验并补默认值
  → schema.describe() 序列化为表单描述（JSON 安全，可发给浏览器）
  → 设置页按描述渲染
```

### 二、schema 自己写，不引入 schemastery

| 方案 | 结论 |
|---|---|
| `@deepseek-ai/schemastery`（DSH fork） | ❌ 把 BiO 绑到 DSH 的技术栈 |
| 上游 `schemastery` | ❌ 契约包零依赖约定被破坏（ADR-0004） |
| zod / valibot | ❌ 同上，且体积远超需要 |
| **`defineConfig`（本 ADR）** | ✅ 零依赖，满足 Standard Schema，含表单元数据 |

字段种类只做四种：`boolean` / `number` / `string` / `select`。
**刻意不做**：嵌套对象、联合类型、条件字段——设置页用不到，
而这些正是让 schema 库变重的东西。需要时再扩展。

### 三、三层合并直接落在 profile 的层上

DSH 的 `schema default → composition base → user layer` 在 BiO 里有天然对应：

```
schema default            ← defineConfig 里的 default
profile 前面层的 config    ← composeProfile 的累积结果
profile 用户层的 config    ← 用户自己的 profile 目录
```

`composeProfile` 已经实现了前两层的深合并；第三层是用户 profile 目录。
**不需要为设置再造一套合并逻辑。**

### 四、写入落在用户 profile 层

DSH 写进 `cordis.patch.yml`；BiO 写进用户数据目录下的 profile 层：

```
~/.bio/profiles/<name>/profile.json
```

这不违反 ADR-0012 §七（profile 是实例数据，不是仓库内容）。

### 五、三个必须照抄的机制

**① `volatile`** —— 区分"热改不重算"与"改完要重算"。

BiO 里它的含义更具体：改梁截面要重新派生 + 重新求解；
改显示倍数不重算。没有这个标记，设置页只能一刀切地重算或一刀切地不重算。

**② 密钥脱敏 + 按路径编辑** —— 这一条最容易踩坑。

设置页拿到的是**脱敏后的不完整视图**（密钥值永不过线）。
如果用 `replace` 从脱敏文档重建整节，会**静默删掉所有密钥**。
所以写入 API 必须有按路径编辑的形式（DSH 的 `mutate`）。

> BiO 目前没有密钥类配置。但一旦接 LLM/外部服务就会有。
> 这条不是现在要实现的，是**现在就要把 API 形状留对**。

**③ 基于 revision 的乐观并发** —— 两个设置页同时改，
后写的不能静默覆盖先写的。DSH 用 `expectedRevision` + `SettingsConflictError`。

### 六、一处不照抄

DSH 的 settings 绑定 Cordis **loader 的条目模型**
（`configEditor.configuration()` / `edit(entry, …)`）。
BiO 有自己的 `composeProfile` + `loadPlugins`，**两套条目模型并列会打架**
（ADR-0012 已就同一问题否决过照搬 `PatchOptions`）。

因此 `ctx.settings` 建在 **`BioProfile` + 自己的 profile 持久化**上，
不依赖 cordis loader。

---

## 实现状态

| 项 | 状态 |
|---|---|
| `defineConfig`（零依赖 schema，Standard Schema 兼容） | ✅ 已实现，10 个单元测试 |
| cordis 接受性验证 | ✅ 已实测（4 个集成测试） |
| 表单描述 `describe()`（JSON 可序列化） | ✅ 已实现 |
| `volatile` 查询 `isVolatile()` | ✅ 已实现 |
| `ctx.settings` 服务（describe/update/mutate/revision） | ✅ 已实现（`@building-in-one/bio-settings`，20 个测试） |
| 按路径编辑 `mutate` | ✅ 已实现 |
| 文件持久化（`~/.bio/settings/<ns>.json`） | ✅ 已实现（临时文件 + 改名，不留半截 JSON） |
| 设置 UI（导航 + 内容栏，schema 派生表单） | ✅ 已实现（`bio-ui` 的 `renderConfigForm`） |
| 脱敏（密钥类配置） | ⬜ 待做（届时接入 LLM/外部服务凭据） |
| 两锚点解析 | ✅ 已实现（ADR-0012 §六 兑现） |

---

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 引入 `@deepseek-ai/schemastery` | 把 BiO 绑到 DSH 技术栈 |
| 引入 zod / valibot | 契约包零依赖约定被破坏，体积远超需要 |
| 每个插件自己写设置 UI | 加一个设置就要改界面，随插件数线性膨胀 |
| 设置存在插件自己手里 | 换 profile 就丢；院级定制无从表达 |
| 照搬 DSH 的 `configEditor` 依赖 | 两套条目模型并列会打架 |

---

## 后果

**正面**
- 加设置不写界面代码
- 零新增依赖守住 ADR-0004
- 三层合并直接复用 `composeProfile`，没有第二套配置系统
- API 形状预留了脱敏与按路径编辑，将来接密钥不用改契约

**负面**
- schema 只有四种字段，复杂配置要拆平（可接受，设置页本就不该复杂）
- `ctx.settings` 与 `ctx.profile` 的边界要讲清（设置是装配的视图，不是另一份配置）
- 用户 profile 的写回依赖两锚点解析（ADR-0012 §六待补）

---

## 关联

- [ADR-0012](0012-discipline-profiles.md)（专业 profile）· [ADR-0005](0005-platform-facade-and-manifest.md)（清单层）· [ADR-0004](0004-license-constraints.md)（零依赖约定）
- 实现：`packages/bio-core/src/config.ts`
- 参考：DSH `packages/settings/settings/src/index.ts`（`SettingsForms`）
