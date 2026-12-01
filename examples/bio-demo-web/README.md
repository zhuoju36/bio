# BiO 最小可交互 UI

左栏选工作区、主屏与右侧留给插件面板——外壳与面板分离。

```bash
# 1. 构建工作区（外壳是独立机制包，要先构建）
cd <仓库根目录>
pnpm install && pnpm run build

# 2. femrs 的 WASM（只需一次）
cd ../femrs
cargo build -p fem-wasm --target wasm32-unknown-unknown --release
wasm-bindgen --target nodejs --out-dir crates/fem-wasm/pkg --out-name femrs \
  target/wasm32-unknown-unknown/release/fem_wasm.wasm

# 3. 启动
cd ../bio
pnpm run demo:web          # → http://127.0.0.1:5199
```

> 若 WASM 不在默认位置，用 `FEMRS_MODULE=/path/to/femrs.js pnpm run demo:web` 指定。

**可选**：图纸的「交点打断」需要 draft-geom 的几何内核：

```bash
cd ../draft-rs
cargo build -p draft-geom --target wasm32-unknown-unknown --release
wasm-bindgen --target nodejs --out-dir pkg-geom --out-name draft_geom \
  target/wasm32-unknown-unknown/release/draft_geom.wasm
```

服务端会自动探测 `../draft-rs/pkg-geom/draft_geom.js`；也可以用
`DRAFT_GEOM_MODULE=/path/to/draft_geom.js` 指定。没有它，其余功能不受影响。

## 图纸内核（`DRAFT_MODULE`）与 profile 预检

`struct` profile **不装 CAD 插件**，启动不需要任何图纸内核。`cad-only`（以及任何
装配层包含 `bio-plugin-cad` 的 profile）需要 draft-rs 的 Node 产物 `draft_io.js`：

```bash
# draft-rs 仓库
cargo build -p draft-io --target wasm32-unknown-unknown --release
wasm-bindgen --target nodejs --out-dir pkg --out-name draft_io \
  target/wasm32-unknown-unknown/release/draft_io.wasm

# BiO 仓库
DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js BIO_PROFILE=cad-only pnpm run demo:web
```

路径解析优先级：显式 `DRAFT_MODULE` → 兼容别名 `BIO_DRAFT_MODULE` → 没有。
**不自动探测** `draft-rs` 的位置：开发机真实路径只出现在本节与验收脚本里，产品
代码不硬编码对另一个仓库的依赖。路径只做**存在性预检**（绝对路径 → `realpath` →
普通文件 → `.js` → 可读），不 import/执行模块。

启动与切换都会先预检目标 profile 是否需要 CAD：

| 场景 | 行为 |
|---|---|
| `BIO_PROFILE=struct`，未设置 `DRAFT_MODULE` | 正常启动（struct 不装 CAD） |
| `BIO_PROFILE=cad-only`，未设置/路径无效 | **启动快速失败**：打印一次可操作诊断并以非 0 退出，不会带病启动到切 cad-only 才炸 |
| `struct` 下 `POST /api/profile/switch` 到 `cad-only`，模块不可用 | **dispose 之前**返回 409 `draft-module-missing` / `draft-module-unreadable`；服务仍停在 struct，原界面/端点完整 |
| 模块可用后切换 | 200，正常 `dispose`/`apply`，CAD 插件拿到解析后的路径 |

启动失败日志示例（缺模块时**只打印一次**，不刷屏）：

```text
[bio-demo] 启动预检失败：当前 profile（cad-only）需要 CAD 插件（bio-plugin-cad），但 DRAFT_MODULE 不可用：未设置 DRAFT_MODULE（也没有设置兼容别名 BIO_DRAFT_MODULE）。请设置 DRAFT_MODULE=/path/to/draft-rs/pkg/draft_io.js 后重启服务；不需要图纸时改用 BIO_PROFILE=struct 启动。
```

契约、错误码与真机验收见
[`docs/ui-mockups/real/p103-draft-preflight.md`](../../docs/ui-mockups/real/p103-draft-preflight.md)。

## 布局

![门式刚架](docs/shell-portal-frame.png)

```
┌──────────┬────────────────────────┬──────────────┐
│ 左栏     │  主屏（槽位 + 标签页）   │ 右侧（槽位）  │
│ 平台所有  │  插件贡献面板            │ 插件贡献面板  │
├──────────┴────────────────────────┴──────────────┤
│ 状态栏（平台所有）                                  │
└───────────────────────────────────────────────────┘
```

| 区域 | 归属 | 内容 |
|---|---|---|
| 左栏 | **平台** | 工作区选择、面板开关、设置入口 |
| 主屏槽位 | 插件 | 结构视口（three.js） |
| 右侧槽位 | 插件 | 属性 / 分析 / 结果（三段常驻）+ 平衡校核（结果区内的区域贡献） |
| 状态栏 | 平台 | 求解器版本、耗时、输入哈希 |
| 设置页 | 平台壳 + 插件分区 | 显示设置、模型与单位 |

![设置抽屉](docs/shell-settings.png)

## 三层职责

与 [ADR-0009](../../docs/adr/0009-ui-shared-components.md) 的 L5 分层对应：

| 层 | 本示例中的东西 | 归属 |
|---|---|---|
| **机制层** | 左栏、槽位、标签页、设置抽屉、状态栏、提示 | `@building-in-one/bio-ui`（核心机制包） |
| **共享组件层** | （尚未抽出，见下方"为什么不早抽"） | — |
| **专业内容层** | 结构视口、平衡校核、设置分区 | 插件 `client/*.js`（面板 + 区域贡献） |

**外壳不知道"专业"是什么。** 它不知道梁、结点、求解器——
3D 视口、结果表、属性编辑器对它而言都只是"面板"。

## 面板注册

```js
shell.registerPanel({
  id: 'struct-viewport',
  title: '结构视口',
  slot: 'main',        // 'main' | 'right'
  order: 10,
  icon: '◫',
  mount(container, context) {
    // 画东西……
    return () => { /* 卸载：释放 WebGL、取消动画帧、移除 DOM */ }
  },
})

shell.registerSettingsSection({
  id: 'bio.display',
  title: '显示',
  render(container) { return () => {} },
})
```

**切换工作区时外壳会卸载并重新挂载面板**，面板因此只需在 `mount` 里按
`context.workspaceId` 加载数据，不必自己监听工作区变化。

## 工作区

| id | 名称 | 说明 |
|---|---|---|
| `portal-frame` | 门式刚架 | 6 m 跨、4 m 高；两根框架 B1/B2 分两段以产生跨中结点 |
| `cantilever` | 悬臂梁 | 6 m 悬臂，端部 20 kN；解析解 δ = PL³/3EI |
| `plate` | 四边简支方板 | 4 m × 4 m、面厚 150 mm（4×4 网格 = 16 个 `surface`，派生 `shell4`；边梁为 `frame`）；四边简支、面荷载 10 kN/m² |
| `two-story-staged` | 两层框架（三阶段） | 两层（每层 3 m）、6 m × 4 m；三阶段施工：一层 → 二层 → 楼面梁格 + 板自重 |
| `space-truss` | 大跨度网架 | 35×35 正放四角锥、2521 结点 / 约 9800 根 `frame`；前端性能夹具（不是工程校核算例，杆件按刚接框架单元建模） |

```bash
# URL 参数便于分享与截图
?workspace=cantilever&scale=150&tab=viewport&settings=1
```

### 磁盘项目与工作区根目录

除了上面的演示夹具，左栏还会列出**磁盘项目**：某个根目录下含 `project.json`
的目录（深度 ≤3）。根目录是可在「设置 → 工作区根目录」里添加/改名/移除的
列表（服务端权威，持久化在 `BIO_DATA_DIR/workspace-roots.json`）：

| 规则 | 说明 |
|---|---|
| 默认根 | 没有配置文件时，用 `BIO_WORKSPACE_DIR`（已设置）或 `~/bio-projects` 播种 `id=default` 的根；目录不存在则创建。**已有配置后不再看 env** |
| 工作区 id | `<根 id>:<相对 POSIX 路径>`，如 `default:测试项目`、`work:子目录/项目` |
| 旧 id | `fs:<相对路径>` 仍然可用，一律解析到 `default` 根；`project.json` 不迁移、不改写 |
| 夹具 id | `portal-frame` 等不变 |
| 移除根 | **只取消显示，不删除文件**；当前打开的项目属于该根时服务端阻止（先保存、切换到其它项目再移除）；`default` 根不能移除（旧 `fs:` id 的解析锚），可改名/改路径 |
| 嵌套根 | 允许；跨根发现按 canonical 路径去重，重复的项目只显示一次 |

相关端点：

```bash
GET  /api/workspace/roots                     # 根快照（exists/writable/projectCount/warnings）
POST /api/workspace/roots                     # {action: add|update|remove, ...}
GET  /api/workspaces                          # 夹具 + 全部根的磁盘项目
GET  /api/workspace/files?root=<id>&path=<rel># 按根只读浏览（root 缺省 = default）
POST /api/workspace/create                    # {root?, parent, name}
POST /api/workspace/save                      # 按会话当前项目原子写回
```

新建项目对话框顶部有根下拉，路径预览显示 `根名/相对路径/项目名`；
文件管理器面板顶部同样有根选择器。真机验收见
[docs/ui-mockups/real/p84-workspace-roots.md](docs/ui-mockups/real/p84-workspace-roots.md)。

## 算例验证

| 校验 | 结果 |
|---|---|
| 悬臂梁挠度 vs δ = PL³/3EI | −8.8889 mm，相对误差 **2e-16** |
| 门式刚架跨中挠度（30×60 cm 梁，60 kN） | −1.015 mm |
| 整体平衡 ΣF、ΣM | 三个工况全部为零（界面右上角实时显示） |

## ⚠️ 坐标约定（踩过的坑）

平台约定**右手系、Z 轴向上**（[identity-and-spatial.md](../../docs/identity-and-spatial.md)）。
本项目早期演示模型误用 Y-up，导致：

- `defaultSectionFrame` 按 Z-up 推导截面宽高方向 →
  深梁的**强轴被当成弱轴**，挠度正好差 (h/b)³ = 4 倍；
- 这是**静默错误**：数字看起来正常、平衡校核也通过，只有和解析解对照才暴露。

现已修正，并加了回归测试钉住截面方向约定（`defaultSectionFrame` 的三个方向用例）。
渲染侧也要注意：three.js 的相机与 `GridHelper` 默认 Y-up，需显式指定 `camera.up`
并把网格转到 XY 平面；半球光同样默认沿 Y 轴，要换成环境光 + 方向光。

## 前端为什么不做计算

前端只负责画和点。所有数值来自 `/api/solve`：

```
文档（ProjectDocument v5；v4 在读取时自动迁移到 v5 并回传 migratedFrom）
  → ctx.structAnalysis.open(document)      ← 编排归工作台，服务端不缓存结果
  → 模型检查 → 派生规则（结点合并、截面方向）→ 分析模型 IR
  → 求解器注册表 pick() → femrs WASM 内核（逐工况求解，组合按叠加原理）
  → 位移 / 支座反力 + provenance（结果按 inputHash 绑定文档）
```

装配上，求解链路由三个插件组成：**`bio-plugin-struct-workbench`（装配根与编排）
+ `bio-struct-solver-femrs`（求解器）+ `bio-plugin-struct-multistory`（特化）**。
旧 `bio-plugin-struct` 仍提供图纸提取与客户端面板，它的 `derive`/`solve` 已标废弃。

## 为什么不早抽共享组件层

ADR-0009 的结论：**只有一个专业面板时抽共享层必然抽错**，
正确时机是第二个专业出现时。

目前只有结构一个专业，因此 `ui-base` 尚未建立；
`bio-ui` 已备好面板复用的通用样式类（`.bio-field`、`.bio-kv`、`.bio-button`），
但还没有跨专业共享的**组件**。

## 图纸（CAD 基础能力）

主屏的「图纸」标签是一个可编辑的 2D 图纸视口：

![图纸视口](docs/draft-viewport.png)

| 能力 | 说明 |
|---|---|
| 读 DXF/DWG | 服务端用 `draft-rs`（acadrust）解析，浏览器不解析格式 |
| 平移/缩放/适应窗口 | 滚轮以光标为中心缩放 |
| 图层开关 | 右侧「图纸图层」面板 |
| 选择/移动/删除/画线 | 撤销重做复用 `bio-core` 的 `CommandStack` |
| 导出 DXF | 经服务端写出，与读取互逆 |

![编辑](docs/draft-edit.png)

**「提取构件」是结构专业的规则，不是平台能力**：

![提取构件](docs/draft-extract.png)

```
图纸（bio-draft 平台契约）── 提取规则（bio-struct-from-draft 专业）──▶ 结构模型
```

63 图元 → 37 构件（22 梁 / 15 柱）→ 派生 30 结点 / 37 单元。
平台只给"遍历、按图层查询"，"梁图层上的线是梁"是结构专业的判断。

**URL 参数**：`?tab=draft`、`?hide=轴网,梁`、`?demo=edit`、`?demo=extract`

## 界面也归插件（客户端插件）

![客户端插件装配](docs/client-plugins-struct.png)

应用（`public/app.js`）**不 import 任何面板**。它只做四件事：
创建外壳 → 问 `/api/profile` → 动态 import 各插件的客户端模块 → 调用 `apply(api)`。

| 插件 | 客户端模块 | 贡献 |
|---|---|---|
| `bio-plugin-cad` | `client/index.js` | 图纸视口、图纸图层、显示设置 |
| `bio-plugin-struct` | `client/index.js` | 3D 视口、平衡校核（贡献到结果区）、显示设置、**工作区列表** |

换 `BIO_PROFILE=cad-only` 之后：

![cad-only](docs/client-plugins-cad-only.png)

- 结构插件不加载 → 它的视口面板、平衡校核区域、显示设置、**工作区选择**全部消失
- 状态栏：`profile cad-only · 客户端插件 2 · 能力 cad + ai`（CAD + AI 是每个
  profile 都有的基线；新截图见 `docs/ui-mockups/real/p86-02-cad-profile.png`）

**工作区由插件提供**：门式刚架/悬臂梁（以及用于演示 v1 升级的「悬臂梁（v1 旧版）」）
是结构算例，不是应用的通用概念，所以左栏工作区选择是结构插件通过
`api.setWorkspaces()` 声明的。

客户端插件加载失败会显示**不会自动消失的横幅**——
toast 会消失，但"少了半块界面"不该消失。

## 切换专业（受控 profile 切换）

「文件 → 系统 → 切换专业」把演示从 `struct` 切到 `cad-only`，或反向切回。
这是 ADR-0012「同一二进制、不同 profile 得到不同工作环境」在界面上的入口。

```
客户端：菜单列出 availableProfiles → （有未保存标记时二次确认）
      → POST /api/profile/switch { profileId, confirm:true }
服务端：active=null（期间所有 /api/* 503 profile-switching）
      → runtime.dispose() → runtime.apply(target)
      → 重建能力表/clientModules/事件桥 → 原子写 DATA_DIR/active-profile.json
客户端：200 → location.replace('/') 整页重载（不带旧 ?workspace=）
```

- **为什么整页重载**：客户端插件没有卸载编排，原地热切换会让旧 profile 的
  面板/命令/事件订阅残留。整页重载让"旧界面必须消失"成为结构性保证；服务端
  仍完成真正的 dispose/apply（不是重启进程）。
- **保护**：正在求解或有进行中的 `/api/*` 请求 → 409；当前有打开文档而未确认
  → 409 `profile-switch-needs-confirm`（消息写明会关闭项目、未保存修改会丢失）。
- **失败回滚**：目标 profile 装配失败（抛错或装配报告有 `failed`）时，先 dispose
  残留、再重新 apply 原 profile，返回 500 + 可读原因；回滚也失败则进入
  `profile-unavailable`，所有 `/api/*` 503 并提示重启。
- **旧端点**：当前能力不存在时返回 503 + 可操作消息（缺哪个插件、去「文件 →
  系统 → 切换专业」换回来），绝不访问已 dispose 的服务。清单见
  [`docs/ui-mockups/real/p86-profile-switch.md`](../../docs/ui-mockups/real/p86-profile-switch.md)。
- **持久化与启动优先级**：选择写到 `DATA_DIR/active-profile.json`（原子写）。
  启动按 **`BIO_PROFILE` > 持久化选择 > `struct`**：显式环境变量是部署方意图，
  不会被上一次的界面选择悄悄绕过；设了 `BIO_PROFILE` 时界面切换仍生效并写盘，
  但重启回到 env。持久化 id 未知/文件损坏只告警并退回默认，不阻塞启动。

真机验收：`docs/ui-mockups/real/p86-acceptance.mjs`（50 / 50）与
`p86-verify-log.txt`；切换契约、503 端点清单、遗留见
`docs/ui-mockups/real/p86-profile-switch.md`。

## 已知限制

- 不自动发现 `draft_io.js`：部署方必须显式设置 `DRAFT_MODULE`（或 `BIO_DRAFT_MODULE`）；预检只校验路径，不校验 wasm 产物本身是否可用
- 尚无撤销/重做 UI（`CommandStack` 在 P2-c 已就绪，未接界面）
- 尚无内力云图（只显示变形后形状）
- 单元均布荷载暂不支持（适配层显式拒绝）
- 设置未持久化（刷新即恢复默认）
