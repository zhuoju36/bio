# P354：AI 流式可靠性 + 3dm Embind 生命周期 + 多边形截面防护

> 审查报告剩余 P2 的收口记录。范围：`bio-plugin-ai` 流式层、`bio-3dm` 导入/
> 导出生命周期、`bio-struct-analysis` 的 `polygon` 截面几何守卫、`bio-core`
> 版本范围语义。未改公开 API 的既有语义（只新增可选测试/调优参数）。

## 1. AI 流式

| 问题 | 修复 |
|---|---|
| 120s 超时被折叠成 `AbortError`，编排层会当成"用户 /stop"而不再发起新 step | 新增 `TimeoutError`（`code=timeout`，消息明确"不是你点了停止"）；`AbortError` 只表示用户停止。用户停止优先于超时 |
| 429 / 5xx 直接失败 | 最多 3 次尝试；5xx 指数退避（500ms 起、单次上限 8s）；429/5xx 优先尊重 `Retry-After`（秒数或 HTTP 日期，上限 30s）；4xx 不重试 |
| 重试把 120s 变成"每次重试各 120s" | 超时信号只创建一次，覆盖全部重试与退避等待 |
| 取消后仍可能重试 | 退避等待可中止；用户停止/超时立即退出，不再发下一次请求 |
| 错误提示混在 message 里 | `httpStreamError` 保留供应商原文（`模型接口返回 <status>：<原文>`），另带 `status/code/retryable`；服务端 NDJSON 的 `error` 事件透传这些字段 |
| 客户端 `decoder.decode()` / `ndjson.finish()` 尾字节顺序 | 先 flush `TextDecoder`（多字节字符可能跨最后一块），再 `ndjson.push(tail)`，最后 `finish()`；补 byte 级跨块测试 |
| 客户端错误分类 | `classifyChatError` / `describeChatError`：aborted/timeout/rate-limit/server/auth/network/http；取消永不重试；面板只在原文后追加一句提示 |

新增/更新覆盖：超时（fetch 卡住、成功正文卡住、错误正文卡住）、用户停止、
429 + Retry-After、5xx 指数退避与上限、4xx 不重试、尾字节跨块、错误元数据。

## 2. 3dm（rhino3dm Embind）

- 新增 `EmbindDisposer`：作用域结束逆序 `.delete()`，去重、容错，业务异常优先。
- `import3dm` / `export3dm` 全路径显式释放 `File3dm`、对象/图层/实例定义表、
  `File3dmObject`、`ObjectAttributes`、`Layer`、几何、NURBS 点/节点列表、
  `Transform`、`InstanceReference`、Mesh 顶点/面/法线列表。
- `import3dm` 在交给 wasm 前校验：非 `Uint8Array`、空、负/非整数 `byteLength`、
  超过 64 MiB、`byteLength` 读取抛错，全部报 `bio-3dm-invalid` 可操作错误。
- 首尾重复点按闭合标记去重；其余零长度边/重复点显式失败。

## 3. 多边形截面（`POLYGON_SHAPE`）

- 自交/非相邻边接触/重合（含 T 型接触）显式失败，消息点名两条边。
- 非正/非有限面积、`Iu/Iv`、`Iuv`、周长、`maxDx/maxDy` 显式失败，不再把
  0/负惯性矩交给刚度矩阵。
- 首尾重复的闭合点先去重；顺时针/逆时针仍等价。

## 4. 版本范围

`satisfies(version, '')` 改为 `false`（空字符串是"没写范围"，不是通配）；
通配只认 `*`。与函数原有文档一致。

## 5. 验收

```bash
pnpm run build
pnpm run typecheck
pnpm test                      # 1645 tests, 0 fail
node docs/ui-mockups/real/p354-acceptance.mjs   # 48/48 PASS
```

P354 集成（真实 Node HTTP + 真实 rhino3dm wasm）：流式成功/尾字节/429
Retry-After/5xx 退避/重试上限/401 不重试/3xx 拒绝/超时/停止 + 3dm 往返与
Embind delete 计数 + 负 byteLength + 空范围。日志：
`docs/ui-mockups/real/p354-verify-log.txt`。

回归（原脚本）：

| 回归 | 结果 |
|---|---|
| p235 dock | 73/73 PASS |
| p273 上下文/自动应用 | 92/92 PASS |
| p294 gizmo + DXF | 62/62 PASS |
| p296 钢结构插件 | 133/133 PASS |

## 6. 未修 / 风险（如实）

1. 3dm 的"防泄漏"用**显式 delete 调用计数**验证，不是 wasm 堆 RSS 曲线；
   长跑进程仍建议用 heap 采样看峰值。
2. `Retry-After` 上限 30s 是产品取舍：服务商要求更久时不会等满，直接报错。
3. 客户端不自己做 429/5xx 重试（重试在服务端流式层）；客户端只分类提示。
4. 多边形自交检查是 O(n²)；常规建筑截面（几十到几百点）足够，超大点集
   （上万点）需要扫描线算法，本轮未做。
5. 3dm 64 MiB 上限沿用 P322；没有分块导入。
