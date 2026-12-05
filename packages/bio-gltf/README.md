# @building-in-one/bio-gltf

glTF 2.0 / GLB 交换格式：**导入为 `ArchDocument` v5、导出为 GLB 字节**。
只做格式转换，不碰 UI / HTTP；上层（cad3d、服务层）拿同一对同步函数。

```ts
import { importGltf, exportGltf } from '@building-in-one/bio-gltf'

const { document, warnings } = importGltf(bytes)   // GLB 或 glTF JSON → ArchDocument v5
const { bytes: out, mimeType } = exportGltf(document) // ArchDocument v5 → GLB
```

- `importGltf(bytes)`：坏字节 / 非 glTF 2.0 / GLB 结构损坏 / 外部 `.bin`
  抛 `BioGltfError`（`code: 'bio-gltf-invalid'`）；文件能读但个别 primitive
  模式不支持、拓扑无法判定时，跳过并写 `warnings`，不静默丢数据。
- `exportGltf(document)`：先跑 `validateArchDocument`，不合法直接抛
  `bio-gltf-invalid`；未覆盖的对象类型写 `warnings` 并跳过，不伪造几何。
  当前固定输出 **GLB**（`mimeType: 'model/gltf-binary'`）。

## 为什么不用 three / @gltf-transform

任务优先“不引入新依赖”。导出只需要拼 glTF JSON + GLB 二进制 chunk，手写
反而能精确控制 4 字节对齐、accessor min/max 与 extras；导入只需要读取
POSITION/NORMAL/索引三类 accessor。全部逻辑在 `src/` 内，约 2k 行（含测试），
不依赖 DOM / wasm / 网络。

## GLB 布局

```text
12 字节头（magic 'glTF' / version 2 / 总长度）
JSON chunk（'JSON'）      —— 按 4 字节用空格 0x20 补齐
BIN chunk（'BIN\0'，可选）—— 按 4 字节用 0x00 补齐
```

每个 ArchDocument 对象 → 一个 glTF `mesh` + `node`（点/线也各占一个
primitive），因此对象数、图层归属与类型都能往返：

```jsonc
{
  "asset": { "extras": { "bio": { "units": "m", "tolerance": 1e-6 } } },
  "scenes": [{
    "extras": { "bio": { "layers": [/* LayerDef[] */], "currentLayerId": "ly-2" } }
  }],
  "nodes": [{
    "extras": {
      "bio": {
        "layerId": "ly-2",
        "objectId": "cv-1",
        "kind": "nurbs-curve",
        // 曲线派生提示：Bio→Bio 往返按构造器精确重建（第三方可忽略）
        "primitive": { "kind": "circle", "center": [0, 0, 0], "normal": [0, 0, 1], "radius": 2 }
      }
    }
  }]
}
```

`extras` 是 glTF 允许携带任意数据的标准位置，不需要注册自定义扩展，也不会
影响只读 glTF 查看器。

## 支持的类型

曲线统一后文档**只存 `nurbs-curve`**，导出按派生提示（`curvePrimitive`）分派：

| ArchDocument | glTF primitive | 说明 |
|---|---|---|
| `mesh` | `TRIANGLES`（POSITION/indices，可选 NORMAL） | 整数索引用 `UNSIGNED_INT`；无索引 TRIANGLES 导入时自动补索引 |
| `point` | `POINTS` | 每个点对象一个 primitive |
| `nurbs-curve`（提示 `line`） | `LINES` | 两个端点，精确；导入还原成一次 NURBS |
| `nurbs-curve`（提示 `polyline`） | `LINES` | 显式写 `(0,1),(1,2)…` 索引，折线顶点数不受奇偶限制；闭合补首点 |
| `nurbs-curve`（提示 `circle` / `ellipse`） | `LINES` | 采样 64 段（65 点，闭合） |
| `nurbs-curve`（提示 `arc`） | `LINES` | 采样 32 段（33 点） |
| `nurbs-curve`（提示 `spline`） | `LINES` | 沿用 `bio-geo.sampleCurve`：按节点区间细分 |
| `nurbs-curve`（无提示的自由 NURBS） | `LINES` | 同样采样折线；**无法精确还原**（见“有损”） |

颜色：对象 `style.color` 优先，其次图层颜色，写入材质
`pbrMetallicRoughness.baseColorFactor`（sRGB→线性转换）；没有颜色时不写材质
（glTF 默认材质）。导入时 `baseColorFactor` 反向转回 `style.color`。

**M6 不支持（导出告警跳过）**：`trimmed-curve`、`offset-curve`、全部
`*-surface`（平面/拉伸/旋转/放样/扫掠/patch）。glTF 的 `TRIANGLE_STRIP` /
`TRIANGLE_FAN` / `LINE_STRIP` / `LINE_LOOP` 导入时告警跳过；Draco /
meshopt / 其它压缩扩展不支持（没有 POSITION accessor 的 primitive 会告警）。

## 导入：LINES → `nurbs-curve`（+ primitive）

优先读 `extras.bio.primitive`：它是 Bio 导出时写下的派生提示，导入按
`bio-geo` 构造器精确重建 line/polyline/circle/arc/ellipse/spline（采样误差
<1e-9）。提示缺失（外部 glTF）、字段非法或构造器判定退化时，才退回下面的
拓扑推断：

glTF 的 LINES 只是无序线段对，不携带“这是一条折线”的信息。导入按**端点
坐标**建图：

1. 每个连通分量只有一条简单链 → `nurbs-curve`（提示 `polyline`，`closed: false`）；
2. 所有顶点度数为 2 → 一个环 → `nurbs-curve`（提示 `polyline`，`closed: true`，
   不重复首点）；
3. 只有一条线段 → `nurbs-curve`（提示 `line`）；
4. 出现分叉（度数 > 2）或无法连成单链 → **告警**，拆成逐段 `line`，
   绝不猜一个可能改变几何的连接顺序。

LINES 自带坐标，不再为顶点创建 point 对象。

## 节点变换

导入会把 glTF node 的 `matrix` 或 TRS（`translation` / `rotation` /
`scale`）沿父子链乘起来，把变换**烘焙**到顶点坐标；法向用 3×3 余子式
（逆转置）变换后归一化。非单位变换会写一条 warning，便于调用方知道坐标
已经过转换。

## 单位与容差

- 导出固定写 `asset.extras.bio.units = 'm'` 与当前 `tolerance`；
- 导入时 `tolerance` 合法（有限且 > 0）就恢复，否则用默认 `1e-6 m` 并告警；
- `asset.extras.bio.units` 不是 `m` 时**只告警、不隐式缩放**：ArchDocument
  只允许米，悄悄乘系数会让“文件说 mm、文档说 m”的偏差更难发现；
- glTF 规范本身以米为单位，普通 glTF 文件（没有 `bio` extras）按米读取。

## 与 GLB 契约的已知偏差（有损）

1. **曲线采样**：glTF 本体没有精确 NURBS/圆锥曲线，曲线一律写成采样折线
   （对第三方读取者有损）。Bio→Bio 往返靠 `extras.bio.primitive` 精确重建六种
   初等曲线；**无提示的自由 NURBS 无法还原**，导入后退化为 `polyline`
   （`note: 这是唯一保留的近似路径`）。
2. **样式只保留颜色**：`style.name` / `visible` / `locked` 不写入 glTF；
   图层颜色/可见/锁定通过 `extras.bio.layers` 原样保留。
3. **外部 buffer 不支持**：只读 GLB BIN chunk 与内嵌 base64 `data:` URI；
   `.gltf` + 旁路 `.bin` 需要调用方先把 buffer 内嵌。
4. **不支持 glTF 扩展网格**：Draco / meshopt 等压缩数据没有普通 accessor
   时，该 primitive 告警跳过。

## 依赖与许可

本包**没有新增运行期依赖**：

| 依赖 | 版本 | 许可 | 说明 |
|---|---|---|---|
| [`@building-in-one/bio-geo`](../bio-geo) | workspace | MIT（本仓库） | 只取 `ArchDocument` 契约、`sampleCurve`、`encodeMesh`、校验器 |

未使用 `three`、`@gltf-transform/core` 或任何 glTF 解析库；base64 解码为
`src/base64.ts` 的纯 JS 实现（与 `bio-geo` 同口径：非法字符返回
`undefined`，不静默忽略）。本包自身许可为 MIT（与仓库一致）。

glTF 规范与 `extras.bio` 字段设计参考 Khronos glTF 2.0 Specification
（MIT 许可的公开规范，不包含代码）。

## 测试

```bash
node --test packages/bio-gltf/src/*.test.ts
```

纯 Node、无外部 glTF 夹具：测试直接解析导出的 GLB 头/JSON/BIN chunk，
覆盖往返对象数/类型/bbox/体积、图层 extras、空文档、glTF JSON + 内嵌
base64、坏字节/非 glTF/未知 primitive、六种初等曲线的 extras 精确往返
（采样误差 <1e-9）、曲线采样段数、LINES 分叉拓扑、节点 TRS 烘焙与交错
bufferView，以及不支持类型的告警。
