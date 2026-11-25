# P78 验收：模型锁下「轴网生成」的 Proxy 不变量修复

> 既有前端 bug：工作台桥接源用 `Object.defineProperties` 挂 `generate` /
> `previewGeneration` / `undo`（默认 non-writable、non-configurable），
> `withModelLock` 的 Proxy `get` 陷阱却返回守卫函数。违反 ECMAScript 规定的
> 代理不变量，读 `source.generate` 直接抛 `TypeError`，「轴网生成」对话框打不开。
>
> 分支：`fix-lock-proxy`（基线 `951f02e`）
> 真机地址：`http://127.0.0.1:5167/`（脚本自起，隔离数据目录 `/tmp/bio-p78-data`）
> 截图：[p78-01-locked-grid-dialog.png](./p78-01-locked-grid-dialog.png)（锁定态 +
> 轴网生成对话框）、[p78-02-unlocked-grid.png](./p78-02-unlocked-grid.png)
> （解锁后对话框仍能打开）
> 逐步日志：[p78-verify-log.txt](./p78-verify-log.txt)
> 复跑：`node docs/ui-mockups/real/p78-acceptance.mjs`（Playwright Chromium，端口 5167）

## 一、验收结论

| 项 | 结果 |
|---|---|
| 未锁定点「轴网生成」 | **PASS**：对话框打开，标题「轴网生成」，自动预演 `POST /api/struct/preview-generate` → 200 |
| 旧实现对照 | 读 `source.generate` 抛 `'get' on proxy: property 'generate' is a read-only and non-configurable data property ...`，命令在 `openGenerateDialog` 里失败 |
| 锁定模型（对话框已开） | **PASS**：对话框不关（非模态），状态栏「模型已锁定 · 编辑已停用」，命令标题变「解锁模型」 |
| 锁定态点对话框「生成」 | **PASS**：底部显示「模型已锁定：解锁后才能参数化生成（工具栏「模型」页 → 解锁）。」，0 次 `POST /api/struct/generate`，窗口保持打开 |
| 锁定态点功能区「轴网生成」 | **PASS**：按现有锁定语义在入口提示同一句可操作原因，不打开窗口、不抛 Proxy 错误 |
| 解锁后再点「轴网生成」 | **PASS**：对话框再次打开，状态栏「模型已解锁 · 编辑恢复」 |
| 全流程控制台 | **PASS**：0 error，0 条 Proxy 不变量 TypeError |
| 断言总数 | **PASS（24/24）**（日志末行） |

## 二、根因：Proxy `get` 不变量 vs. 非可配置只读数据属性

`examples/bio-demo-web/public/struct-workbench-bridge.js` 末尾：

```js
Object.defineProperties(withResults, {
  previewGeneration: { value: generation.previewGeneration, enumerable: true },
  generate: { value: generation.generate, enumerable: true },
  undo: { value: undoer.undo, enumerable: true },
})
```

`defineProperty` 的 `writable` / `configurable` 默认都是 `false`，所以
`generate` 与 `undo` 是**非可配置、只读的数据属性**（`previewGeneration`
虽然也只读，但它不是写方法，Proxy 原样返回原值，不违反不变量）。

`withModelLock` 旧实现用 `new Proxy(source, { get(...) { ... return wrapper } })`
对写方法返回守卫函数。ECMAScript 的代理 `[[Get]]` 规定：若目标自有属性是
**非可配置、只读的数据属性**，陷阱返回值必须与 `targetDesc.value` 是同一个值，
否则抛 TypeError。于是：

```text
READ THREW: 'get' on proxy: property 'generate' is a read-only and non-configurable
data property on the proxy target but the proxy did not return its actual value
(expected 'async()=>({ok:true})' but got 'async (...args) => {...}')
```

### 引入时间（git log）

| 提交 | 日期 | 做了什么 |
|---|---|---|
| `6f59022` | 2026-11-23 | 桥接首次用 `Object.defineProperties` 挂 `previewGeneration` / `generate`（非可配置只读） |
| `c2a4e4b` | 2026-11-25 | 清结果命令接入，`defineProperties` 移到 `withResults` 并加上 `undo` |
| **`a9aa5b7`** | **2026-11-25** | **新增模型锁：`withModelLock` 用 Proxy 包写方法 → 与上面的只读属性冲突，bug 从这次合并进入** |

### 影响面

- 演示宿主所有工作区（门式刚架 / 网架等）只要数据源来自桥接源，**未锁定时
  点「轴网生成」100% 失败**：`openGenerateDialog` 在入口读 `source.generate`
  做能力检查时抛 TypeError，命令只弹「轴网生成窗口打不开：…」。
- 对话框已经打开后再锁定，点「生成」时读 `source.generate` 同样抛；异常被
  `submit()` 的 `try/catch` 折成底部错误，显示的是 TypeError 而不是锁定原因。
- `undo` 同样是非可配置只读，但当前客户端没有从包装源读 `undo` 的路径
  （Ctrl+Z 走宿主保存的原始 `structWorkbench`，且宿主自己检查 `modelLocked`），
  属于**潜在**风险，本次一并消除。
- `save*` 等其余写方法由桥接层以 `configurable: true` 挂载，不触发该不变量；
  这也是为什么只有「生成 / 撤销」暴露。

## 三、修复：普通对象包装（不再用会改变属性值的 Proxy）

`withModelLock` 现在遍历 `Reflect.ownKeys(source)`，逐个
`Object.getOwnPropertyDescriptor`：

| 源属性 | 包装对象上的属性 |
|---|---|
| 写方法（`save*` / `generate*` / `undo`） | **访问器**：`get` 在锁定时返回稳定守卫、解锁时返回 `source[key]` **原函数**；`set` 转发回源 |
| 其它 getter/setter（`stale` / `analysisBlocked` / `derivationFingerprint`） | 访问器，`get` / `set` 每次 `call(source)` 转发，**不复制求值结果** |
| 普通数据属性（`document` / `on` / `previewGeneration` / `reload` …） | 原样复制描述符（`enumerable` 等不变） |

包装对象是**另一份新对象**，它的 `generate` 是访问器而不是只读数据属性，
所以不存在"必须返回原值"的约束；同时预览、求解、事件、快照 getter 的行为与
旧实现一致。

### 方案对比

| 方案 | 结论 |
|---|---|
| 继续用 Proxy，`get` 返回原值 | 做不到：锁定就必须返回守卫函数，必然违反不变量 |
| `{ ...source }` / `Object.assign` | 展开会把 `stale` / `analysisBlocked` 的 **getter 求值成首帧快照**，界面永远显示旧结果状态 |
| `Object.create(source)` | getter 能走原型链，但自有写方法要另设；属性枚举/身份语义更绕，且 `this` 指向包装对象 |
| **逐属性描述符的普通对象包装（采用）** | 不触碰源属性描述符、getter 实时、写方法可切换、解锁后返回原函数本身 |

### 保持不变的契约

- 锁定时写方法零调用，返回 `{ ok:false, error:{ code:'model-locked', message } }`；
  文案仍由 `blockedNotice` 给出（含动作名与解锁路径）。
- 解锁后方法可用；`guarded.generate === source.generate`（同一函数对象）。
- `stale` / `analysisBlocked` 仍实时读原对象。
- `locked` 状态与 `bio:struct-lock-changed` 事件未改（测试继续通过）。
- 读方法、事件订阅、`enumerable` 保持；桥接源契约未改。

### 已知边界（写进代码注释）

写方法的守卫只在**从包装对象现读**时生效；调用方必须像现有客户端那样在调用点
读 `source.xxx(...)`，不要先在解锁时缓存函数引用再跨锁使用。当前所有写入口
（对话框、树/表删除、命令）都是调用点现读，未发现缓存引用的路径。

## 四、测试与验证

### 新增回归（`client/test/model-lock.test.js`，24 → 26 条）

1. **非可配置只读 `generate` 形状**：`Object.defineProperty(raw, 'generate',
   { writable:false, configurable:false, enumerable:true })` + `withModelLock`
   → 读取不抛；锁定调用被拦（零原函数调用、`model-locked` + 动作文案）；
   解锁返回原函数并真的调用到原函数；`enumerable` 保持。
2. **桥接源三个 `defineProperties` 方法（generate/undo/previewGeneration）**：
   锁定/解锁来回 3 轮，生成与撤销每轮都被拦/都可用；只读预览始终可用；
   带 `this` 的 `stale` getter 实时读源、setter 转发回源。

既有 guard 测试（写方法零调用、读方法透传、空源原样返回、动作矩阵、事件、
解锁删结果流程等）一条未放宽。

### 命令与数字（实际输出）

```text
$ pnpm run build
（exit 0）

$ pnpm test
ℹ tests 2584   ℹ pass 2561   ℹ fail 0   ℹ skipped 23   ← TS 测试组
ℹ tests 259    ℹ pass 259    ℹ fail 0
ℹ tests 682    ℹ pass 682    ℹ fail 0                  ← 客户端（基线 680，+2）
ℹ tests 413    ℹ pass 413    ℹ fail 0
TEST_EXIT=0

$ node --test packages/bio-plugin-struct-workbench/client/test/*.test.js
ℹ tests 682  ℹ pass 682  ℹ fail 0
（model-lock.test.js 单文件：tests 26 / pass 26）

$ pnpm run typecheck
TYPECHECK_EXIT=0

$ node scripts/i18n-coverage.mjs
已收录（字面量原文与 catalog 中文值完全一致）：1617 条（61.6%）
I18N_EXIT=0
```

`pnpm test` 合计 **3938 例 / 3915 pass / 23 skip / 0 fail**（skip 为仓库既有）。

### 真机验收（24/24）

环境：端口 5167、Playwright Chromium
（`/home/zhuoju36/.cache/ms-playwright/chromium-1234/chrome-linux64/chrome`）、
隔离数据目录 `/tmp/bio-p78-data`；服务按 PID 启动/停止，未触碰 5168–5186。

截图 01 是**锁定态 + 轴网生成对话框**：锁定按钮已变「解锁模型」、状态栏
「模型已锁定 · 编辑已停用（模型页 → 解锁）」、右下角锁定提示与对话框同时存在。
截图 02 是解锁后再次打开的对话框，状态栏「模型已解锁 · 编辑恢复」。

> **与任务描述的一处差异（如实记录）**：任务验收写的是「锁定模型 → 点
> 『轴网生成』→ 对话框能打开」。现有锁定语义在命令入口就调用
> `guardModelEdit(store.state, 'generate')`，锁定态点击**故意**只给可操作提示、
> 不打开对话框（`workbench.lock.blocked`）。按「不改锁定语义」的边界，本次
> 没有把入口守卫后移。因此锁定态对话框截图是先打开对话框、再点「锁定模型」
> 取得的（对话框非模态，锁定不会关闭它）；同时额外验证了「锁定态点功能区
> 『轴网生成』→ 不打开窗口、给锁定提示、无 Proxy 错误」。
> 若要让锁定态也能打开对话框，需要单独裁决把写闸门从命令入口移到「生成」
> 提交处，那属于锁定交互语义变更，不在本 bug 修复范围。

## 五、其它 Proxy / 包装点排查

```text
$ grep -rn "new Proxy\|Proxy(" packages examples --include=*.js --include=*.ts --include=*.mjs | grep -v node_modules
packages/bio-plugin-cad/test/viewport.smoke.test.js   （测试替身）
packages/bio-plugin-struct-workbench/client/lazy-array.js:43
packages/bio-plugin-struct-workbench/client/model-lock.js（本次已改，注释中提及）
```

- `lazy-array.js`：Proxy 目标是**空数组**，只拦截 `get` / `has` 计算下标；
  目标上唯一的非可配置自有数据属性是 `length`，但它是 `writable: true`，
  不触发"必须返回原值"的不变量；没有 `getOwnPropertyDescriptor` / `ownKeys`
  陷阱。**无同类风险**。
- 其余 `Object.defineProperty` 挂载点（桥接 `save*`、`clearResults`、宿主
  `run`）都是 `configurable: true`，即使用 Proxy 也不会触发该不变量；本次仍
  统一改成普通对象包装，避免以后新增"非可配置只读写方法"时重蹈覆辙。
- 普通对象包装的剩余注意点已写进 `model-lock.js` 注释：源的方法集合必须在
  `withModelLock` 之前挂完（当前 `app.js` 在 `loadClientPlugins` 之前完成
  `createHttpStructWorkbenchSource` + `attachSolveBridge`，桥接内部也在返回前
  挂完 `generate` / `undo` / `clearResults`）。

## 六、边界确认

- 未改锁定语义、`bio:struct-lock-changed` 事件、桥接源契约；
- 未改求解器、新建项目、术语与 i18n 文案；
- 只改 `packages/bio-plugin-struct-workbench/client/model-lock.js` 与其测试，
  另加本验收脚本/文档/截图；未动主工作副本。
