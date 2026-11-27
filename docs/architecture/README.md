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
