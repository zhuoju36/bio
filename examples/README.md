# examples —— 可运行示例

本目录存放**可运行**的示例。示例是契约的活文档：
当契约与示例不一致时，以契约为准并修示例（示例的 CI 会失败）。

## 示例清单

| 示例 | 演示什么 | 阶段 | 状态 |
|---|---|---|---|
| `hello-plugin/` | 最小插件：声明依赖、注册服务、响应事件；程序化装载与清单装载 | P1 | ✅ 可运行 |
| `struct-model/` | 结构专业模型：节点/单元/约束/荷载集的最小实现 | P2 | 计划 |
| `fem-solver/` | 把 `femrs` 接入 `ctx.solver`：worker 隔离 + provenance | P2 | 计划 |
| `ifc-profile/` | 结构 profile：IDS + 投影器 + 校验 | P3 | 计划 |
| `coordination/` | 一个跨专业 checker（管撞梁）+ 协调视图 | P4 | 计划 |
| `end-to-end/` | 完整演示脚本 | P5 | 计划 |

## 约定

- 每个示例自带 `README.md`，说明**它演示什么**与**怎么跑**；
- 示例必须**零配置可跑**（不依赖私有数据、不需要环境变量）；
- 示例使用的 API 必须是公开契约，不得引用内部实现；
- 示例的失败必须**显式失败**，不做静默兜底。

## 现在能跑什么

```bash
npm run build
npm run demo -w @building-one-example/hello-plugin
```

`hello-plugin` 演示：挂载插件 → 触发平台事件 → 观察结果 → 卸载 → 重新挂载，
以及按清单装载（含契约版本不匹配时的跳过行为）。详见
[`hello-plugin/README.md`](hello-plugin/README.md)。

## 测试覆盖

`npm test` 共 51 个单元测试：

| 包 | 覆盖内容 |
|---|---|
| `packages/core` | IFC GUID 无损编解码、空间索引（路径/楼层/祖先）、协调服务状态迁移与幂等重跑、profile 注册表、版本范围匹配、依赖图（失效传递/拓扑序/环检测）、命令栈（撤销/重做/原子组合） |
| `packages/host` | 宿主启动与门面服务、插件 `inject` 依赖顺序、事件响应、卸载即撤销、重新挂载的干净状态、清单校验/拓扑排序/装载/跳过/失败 |
