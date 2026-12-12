# `@building-in-one/bio-plugin-site`

建筑方案场地规划与基准插件（[ADR-0065](../../docs/adr/0065-arch-scheme-site-planning.md) **M0：契约与角色模型**）。

## 装到哪

**只**通过官方 addon `@building-in-one/bio-bundle-addon-site` 叠加到
`arch-scheme`；`modeling`（纯三维建模）、`cad-only`、`struct`、`bim` 都不装。
`examples/bio-demo-web/src/profile-bundle.test.ts` 用真实 addon 钉住"不泄漏"。

## M0 提供什么

| 贡献 | 位置 |
|---|---|
| `SiteContext` 校验/归一化（`{ok,errors}`，不抛） | `client/site-context.js` |
| 紧凑 JSON 序列化 / 解析（坏 JSON 给 reason，不抛） | `client/site-context.js` |
| `userStrings` 角色标记（`site-boundary` / `setback` / `terrain` / `context-body`） | `client/site-context.js` |
| 从 `ArchDocument` 取闭合红线多边形 + shoelace 面积 | `client/site-context.js` |
| 文档级读写（`GET /api/geo/state`、`POST /api/geo/document`） | `client/site-session.js` |
| 红线绑定（对象 role + 文档 `siteBoundary`） | `client/site-session.js` |
| 只读服务 `site.context.v1`（发布到 `api.services`） | `client/index.js` |
| 跨插件服务注册表 `PluginServices` | `packages/bio-ui/src/plugin-services.ts` |

M0 **不注册** Ribbon 页签、面板、命令或 AI 工具（M1/M2 再做）。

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

## 已知限制（M0 没做）

- Ribbon「场地」页签（`order: 92`）与任何面板/UI；
- 退界线生成（M1；曲线偏移能力已有）；
- 控高包络、超界体块高亮；
- 周边现状白模导入/显隐；
- 地形网格（等高线/TIN）；
- `site.*` AI 工具（`get_context` / `set_location` / `bind_boundary` /
  `generate_setback` / `check_envelope`）；
- cad3d 文档变更事件与阳光插件联动（M2）。

## 测试

```bash
node --test packages/bio-plugin-site/client/test/*.test.js
```

- `site-context.test.js`：归一化/越界、序列化往返、坏 JSON reason、角色标记
  不动其它键、polygonArea（含退化）、闭合折线/复合曲线/整圆校验、文档读取；
- `site-session.test.js`：注入假 fetch，断言 read/write/bind 的 URL+body、
  保留其它 userStrings、HTTP 500 返回 `ok:false`、写后订阅通知、两次写顺序；
- `index.test.js`：有 services 时 provide、旧宿主 notify 一次、卸载撤销。
