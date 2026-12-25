# P263 原生 OCCT：K3 完整 `SolidKernel` 核心实测

> 状态：**完成（2026-11-30）**。分支 `feat-native-kernel-main`，基于 main
> `a3e334bc`。结论先行：原生 sidecar 已把 `SolidKernel` 的**核心 body 契约**
> 真实绑上——建体/布尔/变换/网格/查询/BREP·STL IO/dispose；数值是 OCCT 的
> 精确积分与三角化，不是客户端假造。STEP/IGES 因最小构建未编 DataExchange
> **明确 false**；曲线/曲面构造/B-rep 编辑仍拒绝。
>
> 关联：[native-occt-k3.md](../../native-occt-k3.md)（设计/边界）、
> [native-occt-sidecar.md](../../native-occt-sidecar.md)（协议/构建）、
> ADR-0054（wasm 优先、native 按需）。
> 验收：`docs/ui-mockups/real/p263-acceptance.mjs`（**≥20 断言**；真机项在
> 无 binary 时显式 SKIP）。

## 1. 交付清单

| 层 | 内容 |
|---|---|
| C++ sidecar | 新增 `createBody` / `booleanBody` / `transformBody` / `tessellateBody` / `queryBody` / `disposeBody` / `importBody` / `exportBody`；body 句柄 `body-N` 与 `shape-N` 分开 |
| 协议 | `protocolVersion` 仍为 1（纯加法）；逐能力字段；新结果校验（mass/查询/导出/边折线） |
| 客户端 | `NativeOcctSidecar` 的 8 个 body 方法 + 输入校验 + 能力闸门 |
| 内核 | `NativeOcctKernel` 实现 `create/boolean/transform/tessellate/query/import/export/dispose`；`status()` 报 body 数/id |
| 测试 | 单测 81 条（有 binary）/ 59 条 + 2 skip（无 binary）；真机 11 条 |
| 验收 | `p263-acceptance.mjs`，纯函数 + 真机两层 |

## 2. 真机数字（OCCT 7.9.1，sidecar 538 KB）

| 操作 | 结果 |
|---|---|
| `create box [1,2,3]` | V=6，A=22，F=6，centroid=(0.5,1,1.5)，bounds=[0,0,0]-[1,2,3] |
| `create sphere r=1` | V=4.188790204786391，A=12.566370614359172，F=1 |
| `create cylinder r=1,h=2` | V=6.283185307179585，A=18.849555921538755，F=3 |
| `create cone r1=1,r2=0,h=1` | V=1.0471975511965979，A=7.584475591748157，F=2 |
| `position [10,20,30]` 箱 | bounds=[10,20,30]-[11,21,31] |
| `boolean union`（两个 1³ 偏移 0.5） | V=1.5，F=14 |
| `boolean cut` / `common`（两个 1³ 偏移 0.5） | 各 V=0.5 |
| `transform` scale=2 + translate(10,0,0)（1×2×3） | V=48，A=88，bounds=[10,0,0]-[12,4,6]，bodyId 不变 |
| `query mass withInertia`（1×2×3） | Ixx=6.5（=m/12·(dy²+dz²)），9 项行主序 |
| `tessellate`（coarse）1×2×3 箱 | F=6，T=12，**edges=12** |
| `query ray` origin(-1,1,1.5), dir(1,0,0) | distance=1，point.x=0，faceId∈[0,6) |
| `export brep`（1×2×3） | 2,474 B，可 `import brep` 读回 V=6/F=6 |
| `export stl`（12 三角） | 684 B = 84 + 50×12（二进制头 + uint32 数） |
| `export/import step`、`iges` | `solid-unsupported-format`（HTTP 400），不假成功 |
| `dispose` | 首次 `true`，再次 `false`；随后查询 `solid-body-not-found` |

## 3. 能力表（实际绑定）

`KernelCapabilities`：`surfaceControlNet=true`、`untrim=true`；
`curve/surface/brep/trimHistory/surfaceBlend/surfaceFillet/surfaceMatch/
surfaceNetwork` 仍 false。

握手能力：`solidKernel=true`；`bodyCreate/bodyBoolean/bodyTransform/
bodyTessellate/bodyQuery/bodyDispose=true`；`brepImport/brepExport/stlExport=
true`；`stepImport/igesImport/stepExport/igesExport=false`（最小构建没有
DataExchange）。

## 4. 明确仍拒绝

- `GeoCurveKernel` / 曲面构造（extrude/revolve/loft/sweep/patch）/
  `GeoBrepKernel`（圆角/抽壳/修剪/缝合/偏移/加厚/截面）；
- 曲面混合/圆角/匹配/网格；
- 真正的 untrim（trimmed face + 历史）与 `trimHistory`；
- STEP/IGES（需要重新编 DataExchange；许可/体积再评估）；
- demo `/api/solid/*` 的 native 分支（服务层仍只接 wasm `SolidKernelClient`
  形状；本期 native HTTP 仍是 `/api/native/surface/*` 与
  `/api/native/brep/mesh-to-nurbs`）。

## 5. 复现

```bash
# 1) sidecar（OCCT 已按 K2 构建到 /tmp/occt/install）
native/occt-sidecar/scripts/build-sidecar.sh \
  --build-dir /tmp/bio-occt-sidecar-build-p263 \
  --prefix /tmp/bio-occt-sidecar-p263

# 2) 单测 + 真机
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p263/bin/bio-occt-sidecar \
  node --test packages/bio-occt-native/src/*.test.ts

# 3) 验收（≥20 断言）
BIO_OCCT_NATIVE_BIN=/tmp/bio-occt-sidecar-p263/bin/bio-occt-sidecar \
  node docs/ui-mockups/real/p263-acceptance.mjs
```

无 binary 时第 2/3 步的真机项打印 `SKIP` 并计入 skipped；纯函数/源检查仍
执行，**不是"跳过即通过"**。
