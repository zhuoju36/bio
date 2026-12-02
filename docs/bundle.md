# bundle：可组合、可分发、可锁定的装配单元（P230）

- 状态：P230 **第一步**——契约 / 组合 / 包 / 测试。不含 UI、安装器、npm 发布。
- 关联：ADR-0012（同二进制不同 profile）、`docs/p8.1-arch-scheme-profile.md`、
  `docs/architecture/repo-split-strategy.md`（"bundle 从字符串变成真包"）。
- 代码：`packages/bio-bundle`（契约）、`packages/bio-bundle-arch-scheme`（官方 base）。

## 1. 为什么需要 bundle

profile 回答"这次装哪些插件"，是**命名组合**；但它一直只是仓库里手写的
`layers` 字面量。要交付给用户、要装第三方扩展，需要三件它现在没有的东西：

1. **可分发**：带版本、发布者、描述、依赖的清单，可以整体安装；
2. **可校验**：清单是外部输入（registry / 用户机器上的 JSON），必须能给出
   可读诊断而不是在 `.map` 上崩掉；
3. **可锁定**：装完要留下 lock，回答"这台机器上是哪几个 bundle、哪几层、
   哪些插件、哪个版本"，出问题能复现。

bundle 就是这三件事的载体。profile 仍然是装配结果，**不是**被替换掉的概念。

```
base bundle（arch-scheme）
   └── layers[0] AI 助手（bio-plugin-ai）
   └── layers[1] 命令运行时（bio-plugin-command）
   └── layers[2] 三维视口薄插件（bio-plugin-viewport，Phase 6）
   └── layers[3] 三维 CAD（bio-plugin-cad3d）
addon bundle（第三方，可选）…叠加/显式覆盖…
        ↓ composeBundles()
BioProfile + lock + diagnostics
```

## 2. 两个包

| 包 | 职责 |
|---|---|
| `@building-in-one/bio-bundle` | 类型、`validateBioBundle`、`composeBundles`、semver 判定。不碰文件系统/网络/UI。 |
| `@building-in-one/bio-bundle-arch-scheme` | 官方 base：`ARCH_SCHEME_BUNDLE` + `createArchSchemeProfile()` + 分发用 `bundle.json`。 |

`bundle.json` 不是第二份事实来源：`src/manifest.ts` 是唯一来源，根目录 json 由
`src/manifest.test.ts` 同源校验（不一致即失败）。

## 3. 清单字段

`BioBundleManifest`（完整定义见 `packages/bio-bundle/src/types.ts`）：

| 字段 | 说明 |
|---|---|
| `schemaVersion: 1` | 清单格式版本；不兼容变更时升版本 |
| `kind: 'base' \| 'addon'` | base 是组合起点，addon 只能叠在 base 上 |
| `id` / `name` / `description` | id 全局唯一（小写字母数字 `.-_`），profile 的 id/name/description 取自 base |
| `version` | bundle 自身 semver |
| `publisher` | `{ id, name?, official?, verified? }`：**仅展示/信任元数据** |
| `extends` | addon 必填：`'base-id'` 或 `{ bundle, range? }` |
| `layers` | **有序** `ProfileLayer[]`，复用 bio-core 的层/插件 manifest 类型 |
| `capabilities` | 合并去重的能力标签，只进 lock 供 UI/审计 |
| `permissions` | 声明权限；第一版只用于校验 `overrides` |
| `overrides` | 要**显式替换**的 layer id（需要 `profile.override`） |
| `conflicts` | 互斥 bundle id；命中即失败 |
| `engines.bio` | 兼容的宿主 BiO 版本范围（给了 `bioVersion` 才校验） |
| `order` | addon 叠加顺序（默认 0，升序，稳定排序） |

semver 是**简化实现**（`src/semver.ts`）：支持 `^ ~ >= <= > < =`、精确版本、
`*`、`||`；不支持 `x` 通配、连字符区间、tag。bundle 版本由本仓库自己发，
这个范围足够，且行为完全可测。将来接完整 registry 时换成熟实现即可。

## 4. 组合规则（`composeBundles`）

### 4.1 角色与扩展

- `base.kind` 必须是 `base`；`addons[].kind` 必须是 `addon`；
- addon 必须声明 `extends`，且必须指向本次组合的 base；
  带 `range` 时 base 版本必须满足；
- `engines.bio`：给了 `bioVersion` 就逐个校验；没给就不阻塞（无从判定）。

### 4.2 顺序

1. base 的 layers 原序在前；
2. addons 按 `order` 升序稳定排序（未声明 = 0；相同 order 保持输入顺序）；
3. 每个 addon 的新层追加在末尾；**显式覆盖**的层原地替换（见 §5）。

**publisher 不参与排序**：没有"官方优先"这种隐式规则。

### 4.3 合并

- `capabilities`：base → addons 顺序合并去重；lock 里的 capabilities **排序**，
  与 addon 输入顺序无关；
- layer id 必须唯一（覆盖除外）；manifest id **跨层**也必须唯一；
- 重复 layer id / manifest id → diagnostic，整体失败（见 §6）。

### 4.4 互斥

`conflicts` 是 bundle id 列表，**任一方声明都算**（base 可以声明与某 addon 互斥，
addon 也可以声明与 base 或另一个 addon 互斥）。命中即整体失败并指出双方。

### 4.5 覆盖（显式替换）

addon 要换掉已有层，必须同时满足：

1. `permissions` 含 `profile.override`；
2. `overrides` 里列出目标 layer id，且该 layer 已存在（base 或更早的 addon）；
3. addon 提供一个**同 id 的 layer**。

替换保持原位置（不追加到末尾），lock 的 `layers[].bundle` 记录替换者。
后续 addon 再覆盖同一层时，后应用者生效。

示例：

```ts
const addon: BioBundleManifest = {
  schemaVersion: 1,
  kind: 'addon',
  id: 'office-addon',
  name: '办公 addon',
  version: '0.2.0',
  publisher: { id: 'acme' }, // 第三方：规则与官方完全相同
  extends: { bundle: 'arch-scheme', range: '^0.1.0' },
  permissions: ['ui.ribbon', 'profile.override'],
  overrides: ['@building-in-one/bio-bundle-ai'],
  layers: [
    {
      bundle: '@building-in-one/bio-bundle-ai',
      manifests: [{ id: 'bio-plugin-ai-office', entry: '...', client: './client/index.js' }],
    },
  ],
  capabilities: ['office.layout'],
}
```

## 5. 官方与第三方同规则

`publisher.official` / `publisher.verified` **只写进展示与信任提示**：

- 不参与排序 → 官方 addon 不会"自动排前面"；
- 不授予权限 → 官方 addon 的 `overrides` 同样需要 `profile.override`；
- 不自动允许覆盖 → 覆盖只看 `permissions` + `overrides` + 同 id layer；
- lock 里只记录 `publisherId`，官方标记不进入装配结果，因此**同一组输入在
  official 与否下 profile/lock 完全一致**（测试钉住）。

这不是"对官方不友好"，而是让用户能从 lock 读出真实装配原因：任何覆盖都能
追溯到某条显式权限，而不是某个身份。

## 6. 失败策略：全有或全无

- `validateBioBundle` **不抛异常**，返回 `{ path, message, code? }[]`；
- `composeBundles` 任一条诊断即整体失败：`ok: false`、`profile: null`、
  `lock: null`、`applied: []`，`diagnostics` 是中文可读问题；
- **不做**"跳过坏 addon 继续装"的半装配——半装配的 profile 会让用户以为
  能力装上了，而 lock 又无法表达"缺了一块"；UI 应显示诊断并让用户修正输入。

诊断码（稳定，供测试/UI 判断）：`bundle.invalid`、`bundle.base-kind`、
`bundle.addon-kind`、`bundle.duplicate-id`、`bundle.extends-missing`、
`bundle.extends-mismatch`、`bundle.extends-range`、`bundle.conflict`、
`engine.incompatible`、`engine.version-invalid`、`layer.duplicate`、
`manifest.duplicate`、`override.permission`、`override.unknown-layer`、
`override.layer-missing`。

## 7. lock

```ts
interface BioBundleLock {
  schemaVersion: 1
  profileId: string
  bundles: { id, version, publisherId, kind }[]   // base 在前，addons 按装配顺序
  layers: { id, bundle, manifests: string[] }[]   // id=layer id；bundle=提供它的 bundle
  capabilities: string[]                          // 合并去重后排序
}
```

- **确定性**：不写 `generatedAt`（可选字段，第一版不填），层/清单按装配顺序，
  capabilities 排序；同一组输入重复组合得到逐字节相同的 lock，可直接比较/入库；
- lock 回答"装了什么、谁提供的、哪些插件"，不记录"怎么拼的"（拼法由清单决定）。

## 8. 宿主接入

`examples/bio-demo-web/src/profiles.ts` 里 `arch-scheme` 不再手写层：

```ts
const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE })
if (composition.profile === null) throw new Error(...diagnostics...)
export const ARCH_SCHEME_PROFILE: BioProfile = composition.profile
```

- `STRUCT_PROFILE` / `CAD_ONLY_PROFILE` **仍手写**：只有 `arch-scheme` 抽成
  官方 base；Phase 6 给 `STRUCT_PROFILE` 手写层新增了与 base 同内容的
  `@building-in-one/bio-bundle-viewport` 层（`modeling` 复用 base 的 layers）；
- `PROFILES` 顺序、`findProfile` 与既有层语义不变；Phase 6 只新增视口层，
  装配报告顺序与期望清单由 `profile-bundle.test.ts` / `profile-assembly.test.ts`
  钉住；
- 环境变量 `BIO_BUNDLE_ADDONS`（逗号分隔包名、动态 import 外部 addon）**未做**：
  它需要安装器/加载顺序/失败回滚语义，属于下一步。

## 9. 未做 / 后续

| 项 | 状态 |
|---|---|
| 清单校验 + 组合 + lock | ✅ P230 第一步 |
| 官方 base `arch-scheme` 抽取 | ✅ |
| `bundle.json` 同源校验 | ✅ |
| UI 展示诊断 / bundle 管理页 | ❌ 下一步 |
| 安装器（registry、下载、签名、写 lock 到用户机器） | ❌ 后续独立一层 |
| `BIO_BUNDLE_ADDONS` 动态 addon 加载 | ❌ 需要安装器语义后再做 |
| npm 发布（去 `private`、复制许可文件） | ❌ 本轮不做 |
| SDF / 注释拆成独立 layer | ❌ 现为 cad3d 内置能力；等真实需求再拆 |
| `order` 之外的 `after`/依赖式排序 | ❌ 第一版只要 `order` |
| 完整 semver 语义 | ❌ 简化实现，够当前自发布使用 |

## 10. 测试

```bash
node --test packages/bio-bundle/src/*.test.ts packages/bio-bundle-arch-scheme/src/*.test.ts
node --test examples/bio-demo-web/src/profile-*.test.ts
```

覆盖：schema 校验（id/version/kind/extends/layers 唯一性/权限 overrides）、
base 单组、第三方与官方 addon 同规则、order、重复 layer/manifest、无权限覆盖、
显式覆盖替换与 lock 来源、extends 不匹配/区间不满足、engines、conflicts、
lock 确定性、失败全空，以及 arch base 与旧手写 profile 逐字段相等。
