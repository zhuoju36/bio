# 协调服务契约（`ctx.coordination`）

> 对应实现：`packages/bio-core/src/coordination.ts`
> 状态：**v0.1 草案**

---

## 0. 为什么协调层是核心

在组合式架构下，**没有共享模型**。五个专业各自持有自己的模型，彼此不引用。
如果没有协调层，平台就只是"五个互不相干的软件装在一个壳子里"——比集中式更糟，
因为它连共享数据的幻觉都没有。

协调层是**唯一的跨专业汇聚点**，也是平台网络效应的来源：
> 新增一个专业插件，它立刻参与跨专业协调，**不需要任何中心化集成**。

因此协调层归核心。但**协调层本身不含任何专业规则**——
它提供的是机制（参与者注册、规则注册、执行、状态流转），
具体规则（"管撞梁"）由插件提供。

---

## 1. 参与模型

### 1.1 Contributor（参与者）

一个专业模型插件向协调服务注册一个 contributor：

```ts
interface Contributor {
  readonly discipline: Discipline
  readonly model: DisciplineModel
  candidates(rule: string, scope: CoordScope): readonly ElementRecord[]
  geometry(guid: Guid): GeometryRef | undefined
}
```

`candidates()` 是**粗筛**：按规则与范围返回可能相关的对象。
协调服务据此避免全量两两比较——在任何真实项目规模下那都不可行。

`geometry()` 取**精确几何**，用于相交判定。几何以内容寻址 blob 引用，
核心不缓存几何内容，只缓存引用。

> **性能约定**：`candidates()` 必须返回**明显少于**该专业全部对象的集合。
> 若某规则的候选集接近全量，说明规则设计有问题，应先按楼层/专业分桶。

### 1.2 Checker（规则）

```ts
interface Checker {
  readonly rule: string          // 全局唯一，如 'mep.pipe.beam-clash'
  readonly severity: IssueSeverity
  readonly description: string
  check(scope: CoordScope, contributors: readonly Contributor[]): readonly Issue[]
}
```

checker 是**纯函数式**的：给定同样的 scope 与 contributors，应产出同样的 issues。
它不应持有状态，也不应直接修改任何专业模型。

---

## 2. 执行模型

```ts
const issues = ctx.coordination.run({ storeys: [guidOfStorey3] })
```

一次 `run()` 的流程：

1. 取当前注册的 contributor 快照
2. 依次执行每个 checker
3. 合并问题，按**确定性 id** 去重
4. 更新状态：
   - 新检出的问题 → `open`
   - 之前存在、本轮仍检出 → **保留既有人工处置状态**
   - 之前存在、本轮未检出 → `resolved`（保留历史，不删除）

### 2.1 确定性 id

```ts
makeIssueId(rule, subjects)  // → `${rule}@${fnv1a(sortedKeys)}`
```

同一规则作用于同一组对象 → 同一 id。这让 `run()` 成为**幂等**操作：
已确认（acknowledged）的问题不会因为重新检查而"复活"。

> 这条性质对工程软件至关重要——协调检查往往被反复触发，
> 若每次都把问题重新打开，用户会失去对系统的信任。

### 2.2 触发时机

| 触发 | 说明 |
|---|---|
| **手动** | 用户在协调面板点"重新检查" |
| **事件驱动** | 某专业模型发出 `element.changed` → 宿主调度一次 run |
| **节流** | 事件驱动必须**节流**：批量建模时可能产生上千次变更 |

> 事件驱动的 run 应由宿主统一节流（例如按 500 ms 窗口合并），
> 具体策略属宿主职责，不在插件契约内。

### 2.2 协调层不缓存"矛盾状态机"

每次 `run()` 都从各专业模型**现读**数据。协调层不维护跨专业的依赖边，
也不缓存"谁依赖谁"——因为**横向根本没有依赖**。

后果很实际：

- 某专业改了什么，协调层下次核对自然看到新值，**不需要失效通知**；
- 不存在"某个专业忘了通知对方导致漏检"这类 bug；
- 协调层的实现是无状态的，横向规模不会带来状态一致性问题。

> 横向核对**不触发**任何专业模型的重算——它只是"再比一次"。
> 详见 [ADR-0006](adr/0006-vertical-recompute-horizontal-reconciliation.md)。

---

## 3. 问题模型

```ts
interface Issue {
  readonly id: string
  readonly rule: string
  readonly severity: IssueSeverity
  readonly status: IssueStatus
  readonly subjects: readonly DisciplineRef[]   // 参与冲突的跨专业对象
  readonly location?: BBox
  readonly detail: string
  readonly detectedAt: string
  readonly detectedBy: string                   // 检查器标识（含版本）
}
```

| 字段 | 约定 |
|---|---|
| `subjects` | **至少两个**，且应来自不同专业——同专业内部的冲突不属于"协调"范畴 |
| `severity` | 由 checker 声明；协调服务不重新分级 |
| `detectedBy` | 必须含版本，便于复现与追责 |
| `detail` | 人可读的描述，面向审查者 |

### 3.1 状态机

```
        ┌──────────► dismissed
        │              （忽略，不再报告）
   open │
        ├──► acknowledged（已确认，处理中）
        │         │
        │         └──► resolved
        │
        └──► resolved（自动：本轮未再检出）
```

| 状态 | 含义 | 再次检出时 |
|---|---|---|
| `open` | 新发现，未处理 | 保持 `open` |
| `acknowledged` | 已确认，处理中 | **保持 `acknowledged`**（不重置） |
| `resolved` | 已解决 | 回到 `open`（问题复现） |
| `dismissed` | 判定为可接受，已忽略 | 保持 `dismissed` |

> `resolved` → `open` 的复现语义由实现保证：若问题 id 再次出现且旧状态是 `resolved`，
> 新条目以 `open` 建立（不是覆盖旧条目），这样历史可追溯。

---

## 4. 协调视图（Coordination View）

协调服务的产物不止是问题列表，还需要一个**统一的显示载体**：

- 多个专业的几何叠加显示
- 问题高亮与定位
- 按专业 / 楼层 / 严重程度过滤

这需要一个"能把各专业几何画在一起"的能力。v0 方案：

```
协调视图 = 各专业导出的 IFC 交换视图 + 问题定位信息
```

即：协调视图用 **IFC 作为统一显示载体**，问题通过 `subjects` 的 guid 映射到 IFC 元素。
这样不需要平台自己发明一套跨专业显示模型。

> 依赖前置：各专业必须导出时**保持 guid 不变**，否则问题无法回指到几何。
> 这是 [identity-and-spatial.md](identity-and-spatial.md) 中"guid 全局唯一且与 IFC 无损互转"的直接原因。

---

## 5. 插件侧示例

一个"管道与梁碰撞"的 checker：

```ts
export const pipeBeamClash: Checker = {
  rule: 'mep.pipe.beam-clash',
  severity: 'major',
  description: '给排水管道与结构梁几何碰撞',

  check(scope, contributors) {
    const mep = contributors.find((c) => c.discipline === 'mep')
    const struct = contributors.find((c) => c.discipline === 'struct')
    if (!mep || !struct) return []

    const pipes = mep.candidates(this.rule, scope)
    const beams = struct.candidates(this.rule, scope)
    if (pipes.length === 0 || beams.length === 0) return []

    const issues: Issue[] = []
    for (const pipe of pipes) {
      const pipeGeom = mep.geometry(pipe.guid)
      if (!pipeGeom?.bbox) continue

      for (const beam of beams) {
        const beamGeom = struct.geometry(beam.guid)
        if (!beamGeom?.bbox) continue
        if (!bboxOverlap(pipeGeom.bbox, beamGeom.bbox)) continue   // 粗筛

        if (!exactIntersect(pipeGeom, beamGeom)) continue            // 精确判定
        issues.push({
          id: makeIssueId(this.rule, [
            { discipline: 'mep', guid: pipe.guid },
            { discipline: 'struct', guid: beam.guid },
          ]),
          rule: this.rule,
          severity: this.severity,
          status: 'open',
          subjects: [
            { discipline: 'mep', guid: pipe.guid },
            { discipline: 'struct', guid: beam.guid },
          ],
          location: intersectBBox(pipeGeom.bbox, beamGeom.bbox),
          detail: `管道 ${pipe.name ?? pipe.guid} 与梁 ${beam.name ?? beam.guid} 碰撞`,
          detectedAt: '',
          detectedBy: 'mep-pipe-clash/0.1.0',
        })
      }
    }
    return issues
  },
}
```

---

## 6. 契约稳定性

| 元素 | 稳定性承诺 |
|---|---|
| `CoordinationService` 接口方法 | 契约内稳定，遵循 semver |
| `Issue` / `IssueSeverity` / `IssueStatus` | 契约内稳定 |
| `Contributor` / `Checker` 接口 | 契约内稳定 |
| `makeIssueId` | 契约内稳定；id 格式一旦发布不再更改 |
| 问题 id 的计算方式 | **冻结**——历史问题库依赖 id 的确定性 |
| `CoordinationServiceImpl` 的具体行为 | 实现细节，可在 minor 版本改进 |

> 新增 severity 取值属于**破坏性变更**（插件可能穷举匹配）；
> 新增 IssueStatus 同理。两者都必须走 `rfcs/` 流程。
