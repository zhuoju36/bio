# `@building-in-one/bio-geom-kernel`

geom-rs 后端（第四运行时 `BIO_GEOMETRY_RUNTIME=geom`）的 Node 适配层：把
`geom-sidecar --model` 的常驻 NDJSON 会话适配成 `@building-in-one/bio-solid`
的 `SolidKernel` 契约。P316。

```ts
import { GeomRustKernelFactory } from '@building-in-one/bio-geom-kernel'

const kernel = await new GeomRustKernelFactory().create() // 不 spawn，懒启动
const box = await kernel.create({ kind: 'box', size: [1, 1, 1] })
const union = await kernel.boolean('union', box.bodyId, other.bodyId)
const { mesh } = await kernel.tessellate(union.bodyId)
await kernel.close()
```

## 分层

| 层 | 包 | 职责 |
|---|---|---|
| 契约 | `@building-in-one/bio-solid` | `SolidKernel`、能力表、错误码（跨后端） |
| 中性几何 | `@building-in-one/bio-geom` | `geom-sidecar` 的 Node 二进制发现、B-Rep 模型 |
| 本包 | `@building-in-one/bio-geom-kernel` | `--model` 会话 + 契约适配（Node-only） |

本包只从 Node 导入（spawn 进程、读 `/proc`），不进浏览器包；也没有把
`SolidKernel` 的曲线/曲面/IO 接口伪装成可用——未绑定的入口显式报错。

## 能力表（`geomKernelCapabilities`）

| 能力 | 值 | 理由 |
|---|---|---|
| `backend` | `geom` | 第四后端 |
| `brep` | `true` | 实体建体 + 精确布尔已绑定（`/api/solid/*` 实体路径） |
| `curve` / `surface` | `false` | `--model` 没有曲线/曲面 op，本包也不实现对应 Kernel |
| 高级能力（控制网/trim/untrim/blend/fillet/match/network/…） | `false` | 未绑定；闸门回 `geometry-native-required`（要它们换 native OCCT） |

`create` 实际绑定：`box` / `cylinder` / `cone`（尖锥或上下等半径的圆柱等价体）/
`torus`（本包扩展，`size = [majorRadius, minorRadius]`，`position` 为环心）。
`sphere` 明确 `solid-invalid-parameter`：geom-sidecar 没有球体构造。

## 语义差（契约 ↔ sidecar）

- **box 原点**：契约从原点起，sidecar 以 center 为中心 → 适配器传
  `center = size/2 + position`。
- **transform 就地替换**：sidecar 产生新 id 并保留源；适配器维护
  `契约 bodyId → sidecar id`，成功后 dispose 源，失败时旧 body 保持可用。
- **质量属性**：create/boolean/transform 的响应只带面数（boolean 另带
  volume/area），适配器补一次 `query` 拿 centroid/bounds；`inertia` 是契约
  可选字段，geom 不提供（省略而不是填 0）。
- **圆台**：sidecar 的 cone 只有单一 radius；`radius2 === 0` 映射尖锥、
  `radius2 === radius1` 映射圆柱，其余明确参数错误。
- **import / export**：本阶段不绑定 → `solid-kernel-unavailable`（503），
  不静默返回空字节。

## 二进制发现与生命周期

复用 `@building-in-one/bio-geom/node` 的 `resolveGeomSidecarBin`：

```
GEOM_SIDECAR_BIN（显式，无效时立即失败、不回退）
> 仓库 / 兄弟目录 geom-rs/target/{release,debug}
> 随包 bin/ > cwd 相对位置 > PATH
```

- **懒启动**：构造/选择不 spawn，第一次请求才解析并启动；`close()` 发
  `{"op":"close"}`、等退出（缺省 1s 宽限后 SIGKILL）。
- **串行**：响应没有请求 id，所有调用走一条 Promise 队列（同一时刻一个在途
  请求），不允许绕过队列写 stdin。
- **超时 = 杀进程**：单请求超时 → `solid-timeout`；进程随之丢失，body 表清空
  （真实语义），下一条调用自动 spawn 新会话。
- **崩溃自动重启**：进程退出/坏行 → `solid-kernel-crashed`，下一次请求重新
  spawn；旧 body id 会得到 `solid-body-not-found`。
- **旧构建识别**：不认识 `--model` 的 geom-sidecar 会以
  `solid-kernel-unavailable` 报告并给出重建/`GEOM_SIDECAR_BIN` 指引。

### 部署必读：release 二进制必须与本源同步

发现顺序**优先 `target/release`**，而 `--model` 是后加的模式。所以：

- `Cargo.toml`/`--model` 相关改动合入后，**必须重建 release**：
  `cargo build --release -p geom-sidecar`
- 若现场只能拿到旧 release（不认识 `--model`），显式指定 debug 或自建路径：
  `GEOM_SIDECAR_BIN=/path/to/geom-sidecar`
- 忽略这条的症状是"每一个请求都 503"，日志里是"不支持 `--model`（旧构建）"，
  **不是**内核坏了。集成测试在探测失败时会 **skip 并说明**，不会失败——
  CI 绿不代表现场可用，部署后请跑一次 `{"op":"status"}` 冒烟。

## 错误映射

| sidecar `code` | 契约错误码 | HTTP |
|---|---|---|
| `body-not-found` | `solid-body-not-found` | 404 |
| `invalid-parameter` | `solid-invalid-parameter` | 400 |
| `operation-failed` | `solid-operation-failed` | 422 |
| `unsupported-kind` | `solid-invalid-parameter`（`field:'kind'`，带可读原因） | 400 |
| 进程不可用/超时/崩溃 | `solid-kernel-unavailable` / `solid-timeout` / `solid-kernel-crashed` | 503 |

## 测试

- `src/session.test.ts`、`src/kernel.test.ts`：`test/fake-sidecar.mjs` 协议替身
  （无需 Rust 二进制；锁进程边界、字段映射、错误码）。
- `examples/bio-demo-web/src/solid-geom-kernel.integration.test.ts`：真实
  `geom-sidecar --model` 的解析体积对拍（容差 1e-9）、tessellate 结构、
  import/export 不可用、服务层体积；二进制缺失或不支持 `--model` 时显式 skip。
