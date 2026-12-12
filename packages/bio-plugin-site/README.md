# `@building-in-one/bio-plugin-site`

建筑方案场地规划与基准插件（[ADR-0065](../../docs/adr/0065-arch-scheme-site-planning.md)
**M1：Ribbon + 定位 + 红线退距 + 控高包络**；M0 的契约与角色模型是它的基础）。

## 装到哪

**只**通过官方 addon `@building-in-one/bio-bundle-addon-site` 叠加到
`arch-scheme`；`modeling`（纯三维建模）、`cad-only`、`struct`、`bim` 都不装。
`examples/bio-demo-web/src/profile-bundle.test.ts` 用真实 addon 钉住"不泄漏"。

## 提供什么

| 贡献 | 位置 |
|---|---|
| Ribbon 页签「场地」（`id: 'site'`，`order: 92`） | `client/index.js` |
| 命令 `site.locate` / `site.boundary` / `site.setback` / `site.envelope` / `site.report` | `client/index.js` |
| 「场地参数」面板（城市/经纬度/海拔/真北罗盘、红线、退距、控高、摘要） | `client/site-panel.js` |
| 场景 provider（控高包络棱柱、超界体块红框、退界线） | `client/scene-provider.js` |
| 二维内缩（内法向 + miter + 截断 + 自交校验） | `client/offset-polygon.js` |
| 控高/超界纯逻辑（射线法、包络棱柱、ear clipping） | `client/envelope.js` |
| 界面状态（面板与 provider 共享）+ 城市预设 | `client/site-state.js` |
| `SiteContext` 校验/归一化、角色标记、闭合对象取多边形 | `client/site-context.js` |
| 文档级读写、红线绑定、退界线生成 | `client/site-session.js` |
| 只读服务 `site.context.v1`（发布到 `api.services`） | `client/index.js` |
| 跨插件服务注册表 `PluginServices` | `packages/bio-ui/src/plugin-services.ts` |

M1 **不注册** `site.*` AI 工具（那是 M2；`pnpm run check:ai-tools` 的 285/17
数量不变）。

## 数据契约（M0 冻结）

```ts
interface SiteContext {
  version: 1
  location: {
    cityName?: string
    lat: number          // [-90, 90]
    lng: number          // [-180, 180]
    altitude?: number    // 有限数（可为负，例如低于海平面）
    trueNorthDeg: number // 输入 [-360, 360]，归一化到 (-180, 180]
  }
  siteBoundary?: {
    objectId: string
    netArea?: number     // 有限且 > 0
    polygon2d?: number[][] // 至少 3 个 [x, y]（忽略 Z）
  }
  constraints?: {
    maxHeight?: number   // 有限且 > 0
    setbackRules?: { default?: number; bySide?: Record<string, number> }
    maxFar?: number      // 有限且 > 0
    maxDensity?: number  // 有限且 > 0
  }
  contextOccluders?: string[]
}
```

### 校验口径

- `normalizeSiteContext` **不抛异常**，返回 `{ ok: true, value }` 或
  `{ ok: false, errors: string[] }`（测试钉住）。只有 `serializeSiteContext`
  在拿到非法结构时抛 `TypeError`——它只被写路径调用，坏数据必须在那里暴露。
- 未知字段丢弃；缺失必填（`version` / `location.lat` / `location.lng` /
  `location.trueNorthDeg`）→ 非法；`version !== 1` → 非法（不做隐式迁移）。
- 真北输入 `[-360, 360]`，输出归一化到 `(-180, 180]`（`-180` 归到 `180`，
  避免同一方向两种写法）。
- 面积 / 控高 / 退距 / 容积率必须有限且 `> 0`；`altitude` 只要求有限。
- 空约束对象、空退距规则表归一化时省略，不写出空壳。

## `userStrings` 键与 undo

| 键 | 级别 | 值 |
|---|---|---|
| `bio.site.context.v1` | 文档级 | 紧凑 JSON（字段顺序稳定、无空白） |
| `bio.site.role` | 对象级 | `site-boundary` / `setback` / `terrain` / `context-body` |

角色标记只增删 `bio.site.role`，其它键原样保留，返回**新对象**（不可变）。

**写路径与 undo 的取舍**：

- `writeContext` 先 `GET /api/geo/state` 再 `POST /api/geo/document`，一次写 =
  **一条 undo**；发出的是"旧文档 userStrings + 场地上下文键"，因为文档级接口
  是**整体替换**语义，只发一个键会清空别的插件/用户的键。
- `bindBoundary` 需要写**两个不同资源**：对象 `userStrings`（
  `POST /api/geo/update`）与文档 `userStrings`（`POST /api/geo/document`）。
  两个端点无法合并到同一条 undo，所以 M0 **如实做成两次写、两条 undo**；
  任一失败都返回 `{ok:false}`，不宣称成功（可能留下"对象有角色、文档还没写
  area"的中间态，M2 的重试/修复能力再处理）。
- 绑定前要求文档已有可用 `SiteContext`：经纬度/真北不能由"绑定红线"凭空造
  出来。
- `generateSetback`（M1）先 `POST /api/geo/script`（create 退界线 + 给同一对象
  写 `bio.site.role='setback'`，一次事务 = **一条 undo**），再
  `POST /api/geo/document` 写 `constraints.setbackRules`（**第二条 undo**）。
  脚本失败（`cv-{counters.curve+1}` 的 id 预测落空）时**原子零写入**，退回
  "`POST /api/geo/objects` + `POST /api/geo/update`"（共三条 undo），返回值里
  `undoCount` 如实告诉调用方这次是几条。

## 退距与控高的算法口径（M1）

- **内缩方向**：由 shoelace 有向面积判定环方向，每条边沿**内法向**平移自己的
  退距（CCW 内法向 `(-dy, dx)`、CW 内法向 `(dy, -dx)`）。退距恒为正数。
- **退距规则**：`default` + `bySide`（方向 `east/south/west/north`，也接受
  中文 `东/南/西/北`）+ `bySide['edge-N']` / `byEdge[N]`（1 基边序号）；
  优先级 `byEdge` > `bySide[edge-N]` > `bySide[方向]` > `default`；某条边没有
  规则时**整体失败**，不默认 0。未知键直接失败（拼写错误不会静默失效）。
- **miter 截断**：miter 长度超过 `miterLimit × max(退距)`（默认 8）时沿角平分线
  截断到上限，并在 `warnings` 里报告——不产生长尖刺、不静默自交；代价是尖角
  附近"少退一点"，这一点写在 warn 的 message 里。
- **输出校验**：面积 > 0、方向不变、面积变小、简单多边形（O(n²) 段相交检测），
  以及"未截断顶点离红线边界 ≥ 最小退距"（挡住"退距大于内切尺寸时偏移线在中心
  交叉绕出反向小环"这种看着正常其实非法的结果）。
- **包络**：红线多边形按 `constraints.maxHeight` 竖直挤出（底面 Z = 红线 Z，
  通常 0），单位 **mm**；`BufferGeometry` 自建、半透明双面、`depthWrite:false`。
- **超界**：体块 `maxZ > maxHeight` → 高度超界；体块顶点落在**退界线**（没有
  退界线时用红线）外 → 水平超界；**边界上的点算不超界**（射线法 + 1e-6 mm
  容差）。顶点超过 20000 个/场景时抽稀，并如实标 `truncated`。
- **面积口径**：文档存 **mm²**，面板按 `1 m² = 1e6 mm²` 显示 m²。

## 只读服务 `site.context.v1`

客户端模块在 `apply(api)` 里发布：

```js
api.services.provide('site.context.v1', {
  get(): SiteContext | null,
  subscribe(listener: (context: SiteContext | null) => void): () => void,
})
```

- `get()`：最近一次读到/写入的快照；没有则 `null`（不是空对象，避免消费者
  把"没配置"当成"配置为 0"）。
- `subscribe()`：订阅时立即回调一次当前值，之后只在**本插件自己的写操作**
  成功后回调。
- 服务 id 形如 `<plugin>.<name>.v<major>`，由 `PluginServices` 校验；同 id
  重复发布抛错，撤销幂等。

**降级**：旧宿主可以没有 `api.services`。此时不伪造服务：`api.notify` 一次
可读原因，`apply` 正常返回；没有 `fetch` 同样如实降级。

## 变更推送：M0 的边界

**外部改文档不会自动推送**：在 CAD 视口里移动红线、另一标签页保存、打开
`.3dm`，本会话的 `get()` 都不会自动更新，也不会通知订阅方。M0 **刻意不做
轮询**（轮询会把"没变"也变成流量，并在视口高刷新时抖动）；M2 由 cad3d 的
文档变更事件接入，同时接通与日照/指标的联动验证。

## 已知限制（M1 没做）

- **视口点选北向没有做**：facade 的 `api.viewport` 只转发 provider 注册与只读
  网格快照，没有指针/射线事件回调，插件拿不到"用户点了视口哪里"。M1 的替代
  方案是面板罗盘：点击罗盘任意方向即把真北设到该方向。
- **退界线图层没有沿用红线**：`POST /api/geo/objects` 与脚本 create 都不接受
  `layerId`，新对象一律进**当前图层**；改图层要再发一次
  `/api/geo/layers/assign`（又一条 undo），M1 不做这件悄悄改图层的事。
- **曲线偏移能力没有复用 `bio-geo` 的曲线 offset**：退界线直接从红线的多边形
  顶点算（`offset-polygon.js`），所以退界线是**折线**；圆弧红线会按其采样多边形
  退距，不是精确圆弧偏移。
- 周边现状白模导入/显隐、地形网格（等高线/TIN）；
- `site.*` AI 工具（`get_context` / `set_location` / `bind_boundary` /
  `generate_setback` / `check_envelope`）——M2；
- cad3d 文档变更事件与日照插件联动（M2）。
- 外部改文档不推送（M0 边界延续）：面板/命令自己的写会推送，别的标签页/视口里
  改文档不会。

## 测试

```bash
node --test packages/bio-plugin-site/client/test/*.test.js
```

- `site-context.test.js`：归一化/越界、序列化往返、坏 JSON reason、角色标记
  不动其它键、polygonArea（含退化）、闭合折线/复合曲线/整圆校验、文档读取；
- `site-session.test.js`：注入假 fetch，断言 read/write/bind/generateSetback 的
  URL+body、保留其它 userStrings、HTTP 500 返回 `ok:false`、写后订阅通知、
  绑定两次写、退距的 undo 条数（脚本 1 条 + 文档 1 条 / 回退 3 条）；
- `offset-polygon.test.js`：等距内缩面积、逐边不同退距的坐标、尖角 miter 截断、
  退距过大/退化/自交输入的拒绝、L 形凹多边形、CW 输入；
- `envelope.test.js`：包络棱柱顶点数、高度超界、水平射线法、边界点归属、
  空网格/无快照、抽样截断、凹多边形三角化；
- `site-panel.test.js`：城市切换写 context、越界拒绝、闭合对象候选与两次写、
  退距失败 reason 且不创建对象、退距成功 2 条 undo、包络开关、罗盘点选北向、
  视口降级；
- `site-provider.test.js`：build 后包络 mesh（顶点数/透明双面）、sceneMesh
  变化后超界列表与红框更新、退界线颜色、dispose 后 ownership 归零；
- `site-wiring.test.js`：页签/命令/面板/provider 注册与卸载、`site.context.v1`
  写后推送（不轮询）、旧宿主降级、报告命令；
- `index.test.js`：有 services 时 provide、旧宿主 notify 一次、卸载撤销。
