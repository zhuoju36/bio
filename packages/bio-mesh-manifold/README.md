# @building-in-one/bio-mesh-manifold

`@building-in-one/bio-mesh` 的 **manifold-3d wasm** 适配（M5a / P173）。

## 依赖与许可

| 依赖 | 版本 | 许可 | 体积 | 用途 |
|---|---|---|---|---|
| [`manifold-3d`](https://www.npmjs.com/package/manifold-3d) | 3.5.5 | Apache-2.0 | wasm **542,744 B（约 530 KiB）** | 网格并/差/交、体积/面积 |
| [`meshoptimizer`](https://www.npmjs.com/package/meshoptimizer) | 1.3.0 | MIT | 内嵌 wasm，JS 简化器约 68 KiB | 减面 |

两者都是运行期依赖，版本**精确锁定**（不写 `^`）：manifold 的 wasm 行为与
meshoptimizer 的网格简化结果都和版本强相关，锁死便于复现验收数字。

## 减面为什么选 meshoptimizer 而不是 `manifold.simplify`

- `manifold.simplify(tolerance)` 只接受**绝对容差**，要命中"减到 50%"必须二分
  容差、反复调用 wasm；结果三角数不可控。
- `meshoptimizer` 的 `MeshoptSimplifier.simplify` 直接接受
  `target_index_count` 与相对误差上界，`targetRatio` 一一对应；且只做索引重排、
  不新建顶点，体积复核可以直接复用原顶点坐标。

本期实现：焊接 → 去退化 → 统一朝向后调用 meshoptimizer，再压缩未引用顶点。
`targetError` 是**相对**误差（默认 0.01）；`targetRatio` 缺省 0.5。

## 能力

- `createMesh` / `importMesh`：结构校验后进会话（坏索引、NaN 直接
  `mesh-invalid-parameter`）；**非流形网格允许进入会话**，由 `info.manifold`
  如实报告，方便先修复再布尔。
- `boolean` / `simplify`：要求输入焊接后仍是流形，否则 `mesh-not-manifold`，
  **不把非流形硬塞给 manifold**。`boolean` 结果带 `{info, stats}`（水密检查）。
- `split` / `trim`：平面切割走 `bio-mesh` 纯函数（不碰 wasm，开放网格也能切）；
  `trim` 的边界模式把闭合折线拉伸成棱柱后走实体布尔，因此要求闭合流形。
- `join`：多网格拼接（不是布尔），按容差焊接；共享面会暴露成非流形边。
- `extractEdges`：只读提取边界/特征边线，不产生新网格。
- `repair`：焊接 / 去退化 / 统一朝向，统计边界边与非流形边；v1 **不补洞**。
- `remesh`：先 `repair` 再调用 `@building-in-one/bio-mesh` 的 `remeshMesh`（各向同性
  三角重网格：目标边长 / 迭代 / 边界保留 / 投影 / 三角数上限）；结果产生新 id，
  输入保留；参数、非流形与安全上限分别报 `mesh-invalid-parameter` /
  `mesh-not-manifold` / `mesh-operation-failed`。
- `exportMesh` / `importMesh`：OBJ / STL / PLY。
- `measure`：离散体积/面积/包围盒/流形标记；
- `readMesh`：返回会话网格的深拷贝，给 UI 渲染/下载用（原 SPI 清单只列了
  概要方法，但渲染拿不到 positions/indices 就无法工作）。

## M3/P250 新增

`split` / `trim` / `join` / `extractEdges` 四个 SPI 方法；`boolean` 返回值从
`MeshInfo` 升级为 `{meshId, info, stats}`（与 M1/M2 的产新网格返回值同形）。

## 未实现（M5b / 后续）

- 孔洞自动填补、SubD、QuadRemesh；
- 四边/混合网格、UV、材质分组；
- glTF / 3MF；
- 多线程/worker 隔离（当前 wasm 在调用方线程，Node 与浏览器都一样）。
