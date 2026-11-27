# 结构专业 profile（struct）架构图

![struct profile architecture](struct-profile-architecture.png)

## 分层

1. **客户端（浏览器）**：`bio-host` 外壳 + `bio-ui` 设计令牌 + 各客户端插件
   （结构工作台面板、3D 视口、AI 助手、文件/工作区）。所有面板只读服务端状态，
   编辑走 HTTP 命令（可撤销），显示不写文档。
2. **应用宿主（HTTP/SSE）**：`examples/bio-demo-web` 提供
   `/api/struct/*`（文档编辑）、`/api/solve*`（worker_threads 求解）、
   `/api/tools*`（工具网关闭环校验）、`/api/ai/*`（流式/会话/计划）、
   `/api/workspace/*`（工作区与导入导出）。
3. **结构核心（packages）**：`bio-struct-analysis` 契约与校验 →
   `bio-struct-model` 存储/派生 → `bio-struct-solver-femrs` 适配；
   `StructWorkbench` 是唯一编排点（锁/撤销/结果缓存/inputHash）；
   特化（multistory）与图纸提取（struct-from-draft）只登记能力，不参与派生。
4. **内核与平台基础**：femrs（Rust→wasm：frame3d、shell3/4、plate3/4、
   membrane3/4、hex8/tet4/hex8-tl；静力/模态/屈曲/P-Δ/非线性/弧长/时程/阶段）、
   draft-rs（DXF 读写）、`bio-core`/`bio-sdk`/`bio-host`（cordis 装配、
   能力图、工具注册表、设计令牌/i18n/设置）。
5. **数据与状态**：`ProjectDocument`（工作区文档）、派生 IR 与求解结果
   （`inputHash` 绑定）、AI 会话（append-only 事件）、SSE 事件与命令栈撤销。

## 关键不变量

- 只有一份当前文档；UI/HTTP/AI 三个入口都改同一份 `ProjectDocument`。
- 结果只对 `inputHash` 相同的文档有效；文档一变即过期。
- 写操作必须过 `StructWorkbench`（锁、撤销、校验），AI 也不例外（经工具网关）。
- AI 只通过工具网关产生副作用：客户端白名单 + 服务端逐次校验 + 无通用 exec/网络/文件直写。

## 重新生成

```bash
python3 docs/architecture/draw-struct-architecture.py
```

脚本需要 Pillow 与文泉驿正黑（`/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc`）。
架构变动时同步更新本 README 与脚本中的分层文字，再重新生成 PNG。

## Profile 与平台公共底座的关系

**结论：组合关系，不是继承，也不是代码分叉。**

```
平台公共底座（专业中立）
  bio-core    插件运行时 / 能力图 / profile-layer-manifest 契约 / 工具注册表 / 命令·事件
  bio-host    浏览器外壳 / 客户端插件装载 / API facade / 降级报告
  bio-sdk     客户端与插件契约类型
  bio-ui      设计令牌与面板原语   bio-i18n / bio-settings / bio-draft（通用图纸模型）
        ▲ 提供扩展点（服务注册表 · 工具注册表 · 面板槽位 · 能力标签）
        │ 单向依赖：底座 ← 专业包；底座源码不 import 任何 struct 包
        │
  profile = struct（声明式清单，不含实现）
  BioProfile { id, name, description, layers: ProfileLayer[] }
  ProfileLayer { bundle, manifests: PluginManifest[] }   ← 后层可覆盖/禁用前层
        │
  STRUCT_PROFILE = [ AI_LAYER, STRUCT_LAYER ]
    ├ bio-plugin-struct-workbench   provides: structSolvers / structSpecializations
    │                               / structMetrics / structAnalysis
    ├ bio-plugin-struct-solver-femrs provides: structSolvers   requires: workbench
    ├ bio-plugin-struct-multistory   provides: 特化/指标
    ├ bio-plugin-struct              提供图纸提取（struct.extract）
    ├ bio-plugin-struct-tools        只登记工具（struct.tools）
    └ bio-plugin-files               纯客户端面板
  AI_LAYER（bio-plugin-ai）是**平台公共层**，struct 与 cad-only 共用。
```

**四条边界规则**

1. **底座不知道专业**：`bio-core`/`bio-host`/`bio-sdk`/`bio-ui` 不 import `bio-struct-*`；
   专业包只依赖底座契约（服务面、工具协议、设计令牌）。
2. **清单即装配**：profile 只声明 `entry/provides/capabilities/requires/client/config`；
   装载顺序由能力图与注入推导，缺根时装配报告**如实失败/降级**，不靠隐式顺序。
3. **同一时刻一个 active profile**：HTTP 层按 `capabilities` 决定挂载哪些端点（缺失返回 503）；
   客户端按 `clientModules` 装载；切换 = `dispose → apply → 整页重载`，失败回滚，
   选择持久化（`BIO_PROFILE` > `DATA_DIR/active-profile.json` > 默认 `struct`）。
4. **专业隔离**：struct 故意不装 CAD；跨专业不混改文档。需要图纸能力时切 profile，
   而不是在 struct 里塞一个 CAD 依赖。

## 代码仓库

| 仓库 | 本地目录 | 远程（只推送 `main`） |
|---|---|---|
| bio 平台 | `software-automation/bio` | https://github.com/zhuoju36/bio.git |
| fem-rs 内核 | `software-automation/fem-rs`（旧名 `femrs` 保留软链） | https://github.com/zhuoju36/fem-rs.git |
| draft-rs 图纸 | `software-automation/draft-rs` | https://github.com/zhuoju36/draft-rs.git |

约定：**只推送 `main` 分支**；功能开发在 worktree + feature 分支完成，经独立复核后合并 main，再推送。
验收截图不入库（`.gitignore`），由 `pXXX-acceptance.mjs` 本地/CI 生成。
