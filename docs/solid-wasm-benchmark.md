# OCCT wasm 内存基准（简单立方体）

> 目的：给 `bio-solid` wasm 后端一个**可复现的容量预算**，而不是凭感觉估"大装配"。
> 结论用于 ADR-0054 的降级策略：编辑 ≤5k–10k 体、查看/查询 ≤50k 体；超限切原生。

## 1. 环境与方法

- `opencascade.js@1.1.1` 完整构建（`dist/opencascade.wasm.wasm` **48.9 MB** raw；
  该构建 Emscripten `maximum: 2147483648` → **2 GB 线性内存上限**）
- Node 24，加载时传 `wasmBinary`（避免 Node 下 `locateFile` + `fetch` 的路径问题）
- 每件：`new BRepPrimAPI_MakeBox_1(1,1,1).Shape()`，`maker.delete()`，**保留 Shape**
- 不网格化、不建选择集/面边映射、不做布尔、不保留特征历史
- 记录 `oc.HEAPU8.byteLength`（wasm 线性内存）与 `process.memoryUsage().rss`

```js
const opencascade = require('opencascade.js/dist/opencascade.wasm.js') // 需按 CommonJS/ESM 形态适配
const oc = await new opencascade({ wasmBinary: fs.readFileSync('opencascade.wasm.wasm') })
const shapes = []
for (let i = 0; i < N; i++) {
  const maker = new oc.BRepPrimAPI_MakeBox_1(1, 1, 1)
  shapes.push(maker.Shape())
  maker.delete()
}
console.log(oc.HEAPU8.byteLength, process.memoryUsage().rss)
```

## 2. 实测

| 立方体数 | wasm heap | 增量 | 每件 | Node RSS | 耗时 |
|---|---|---|---|---|---|
| 10,000 | 110.6 MB | +46.6 MB | 4.8 KB | 624 MB | 15.6 s |
| 50,000 | 476.0 MB | +412 MB | 8.4 KB | 1.00 GB | 47.9 s |
| 100,000 | 955.5 MB | +892 MB | 9.1 KB | 1.46 GB | 75.4 s |
| 200,000 | 1,916 MB | +1,852 MB | 9.5 KB | 2.36 GB | 151.6 s |

- 初始 heap 64 MB；200k 时已到 1.9 GB，接近 2 GB 上限；再往上会 OOM。
- 每件递增来自 allocator/碎片/拓扑对象，不是常量；**20 万裸简单体是硬上限**。

## 3. 如何换算到真实装配

```
N_max ≈ (M_wasm − M_base) / (C_body + C_topo + C_mesh + C_select + C_history)
```

- 上表 `C_body ≈ 9.5 KB` 是**裸简单体**；
- 真实零件：一个 1k 面的实体可能 **100 KB–1 MB+**，不是 9.5 KB；
- 网格化每件另加三角形/法线/索引（立方体 ~12 三角形，约 0.5–1 KB；复杂件按面数增长）；
- 选择/高亮/BVH/面边映射另加 **每件数 KB 到数十 KB**；
- 布尔/倒角瞬时内存是输入的 **2–5×**，操作峰值远高于稳态；
- 浏览器还有 GPU 缓冲与 JS heap，与 wasm 2 GB 分离，但标签页总内存有限。

## 4. 规模建议

| 规模 | 唯一体数（简单件） | 内存 | wasm 适用性 |
|---|---|---|---|
| 小型 | <1k | <50 MB | 轻松 |
| 中型 | 1k–10k | 50–500 MB | **wasm 舒适区** |
| 大型 | 10k–50k | 0.5–2 GB | 看/查可以，编辑风险高 |
| 超大型 | >50k | >2 GB | **原生** |

- **编辑**：≤5k–10k 体（布尔/倒角/拾取/树/表都随 n 变慢；部分 O(n²)）。
- **查看/查询**：≤50k 体；用实例化（同一 BRep + 变换）可承载更多实例。
- 复杂零件按"面/边总数"另算，不按体数。

## 5. 复现与后续

- 基准脚本未入库（依赖 66 MB npm 包）；需要时按 §1 在本机安装 `opencascade.js@1.1.1` 运行。
- 后续要补：
  1. 真实 STEP 零件（单件 100–10k 面）的每件内存；
  2. 网格化 + faceId/edgeId 映射后的每件开销；
  3. 布尔操作峰值内存；
  4. 100k 实例（共享 BRep）的实例内存与渲染开销。
