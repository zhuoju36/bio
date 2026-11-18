# ADR-0002：Cordis 置于适配层之下，平台契约不依赖其 API

- **状态**：已接受
- **日期**：2026-11-18
- **影响**：运行时层的实现边界与插件 API 的稳定性策略

---

## 背景

平台选定 Cordis 作为插件运行时。核实到的上游状态：

- npm `latest` = `4.0.0-rc.13`（2026-11-12），`next` = `4.0.0-beta.5` → **RC 阶段**
- 上游 README 明写：*"Cordis is under active development. The API is not yet stable and may change without notice."*
- 生态规模小（单主维护者），MIT 许可
- 核心能力（已核实）：服务槽位 `ctx.<key>`、`inject` 依赖声明（**加载顺序由依赖表达**）、
  五种事件分发模式（emit / waterfall / parallel / serial / bail）、
  可逆副作用（`ctx.effect()`）、`isolate` / `intercept`（按 entry 或 label 隔离服务实现）

## 决策

**Cordis 作为 L0 运行时的实现，放在平台契约之下。**

- 对外承诺的是 `@building-one/core` 的契约，**不是** Cordis 的 API；
- 插件通过 `ctx.buildingOne.*` 访问平台能力，不直接触碰 Cordis 内部 API；
- Cordis 版本**锁定**在经过验证的 minor 版本，升级需走 `rfcs/` 流程。

## 理由

**RC 阶段意味着 API 会变。** 若插件直接依赖 Cordis 的 API，
一次上游 breaking change 会同时击穿所有插件——这在开源平台上代价极高。

**这个模式本项目已经验证过。** `femrs` 里 `fem-linalg` 这一层存在的全部意义，
就是"隔离第三方 `algebra_linear` 的 API 变动"（见 `femrs/ROADMAP.md` §2.1）。
把同一个模式提升到平台层，是把已验证的做法复用，而不是引入新东西。

**Cordis 的能力与平台需求高度契合**：
- `inject` 依赖声明 → 插件加载顺序由依赖表达，不需要平台自己实现编排
- `isolate` → 不同插件可以各自提供 `ctx.render` 而不互相覆盖
- 可逆副作用 → 热重载时资源正确释放
- 事件分发模式 → 跨专业事件传播有成熟语义

## 被否方案

| 方案 | 否决理由 |
|---|---|
| 插件直接依赖 Cordis API | 上游 breaking change 会击穿全部插件；平台失去替换运行时的能力 |
| 自己写插件运行时 | 重造 `inject` / 生命周期 / HMR / 依赖解析；无差异化收益 |
| 等待 Cordis v4 正式版再用 | 时间不可控；且 v4 正式版并不保证 API 不再变——上游已明说不稳定 |

## 后果

**正面**
- 平台可在必要时替换运行时（甚至换成浏览器内实现）而不影响插件生态
- 插件 API 的稳定性由平台自己掌控，走 semver + RFC 流程

**负面**
- 多一层抽象，需要维护 Cordis ↔ building-one 的映射
- 部分 Cordis 能力（如 `waterfall` 中间件）不能直接暴露给插件

**中立**
- 必须维护"平台契约 ↔ Cordis"的映射测试，防止上游升级悄悄改变行为

## 附：为什么**不用** waterfall 事件做跨专业决策

Cordis 的 `waterfall` 是环绕式中间件，下游可以影响上游决策。
在联邦架构中用它做跨专业协作，等于重新引入中心化协调者，与
[ADR-0001](0001-federated-discipline-models.md) 冲突。

因此 building-one 的事件约定是：**跨专业一律 `emit`（观察性），
决策类交互走请求-响应式服务方法**。见 `docs/ARCHITECTURE.md` §5.2。

## 关联

- `docs/ARCHITECTURE.md` §3、§4、§5.2
- `packages/core/src/events.ts`
- 未决问题 Q5（与 Cordis 的版本绑定策略）
