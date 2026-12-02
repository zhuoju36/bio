# 设计草案：AI 助手内置轻量 Python 沙箱运行时（基于 Pyodide WASM）

- **状态**：草案（Draft — 待插件更新与外部插件分发体系完成后启动实施）
- **目标包名**：`@building-in-one/bio-plugin-python-sandbox`（可选独立插件，不进入核心包体积）
- **适用范围**：`struct` / `modeling` / `arch-scheme` / `cad-only` 全工作台 AI 助手
- **依赖边界**：仅依赖 `@building-in-one/bio-sdk`（遵守 `sdk → host → core` 单向依赖边界）

---

## 1. 背景与目标

### 1.1 为什么需要脚本执行能力
当前 BiO AI 助手已具备 250+ 条结构、钢/混凝土设计、二维/三维 CAD 工具，但面对以下高频工程场景仍存在明显短板：
- **参数化批量生成**：按数学公式批量生成空间网架、变截面拱肋、规律排布的构件与荷载；
- **复杂后处理与统计**：对求解结果做自定义包络、楼层指标二次统计、材料工程量清单汇总、CSV/Markdown 表格整理；
- **辅助手算与核对**：执行自定义截面特性估算、荷载导算、单位换算与多方案参数敏感性对比。

仅靠 LLM 逐条串行调用工具既慢又浪费上下文 token，且大模型直接心算数值容易产生幻觉。引入一个**确定性、强沙箱、可审计**的脚本执行环境，是提升工程 AI 实用性的关键拼图。

### 1.2 为什么选择 Python + Pyodide（WASM）
1. **AI 代码生成准确率最高**：大模型对 Python 科学计算与几何参数化脚本的掌握显著优于其他语言。
2. **工程师复核成本最低**：土木/结构/建筑工程师普遍熟悉 Python（Grasshopper / Dynamo / OpenSeesPy），能够直接阅读并复核 AI 生成的脚本源码。
3. **Pyodide（WASM）天然强沙箱、零宿主机依赖**：
   - 运行在独立 Worker 的 WebAssembly 虚拟机中，默认**无宿主机文件系统访问、无网络访问、无子进程执行权限**，彻底隔离提示词注入带来的本地安全风险；
   - 跨 Windows / macOS / Linux 一致运行，避免用户本机缺失 `python3` 或环境冲突；
   - 原生支持 `math`、`json`、`csv`、`statistics` 及可选 `numpy`，足以覆盖 95% 的工程脚本需求；
   - 按需下载并缓存至本地运行时目录，不增大 `@building-in-one/bio` 初始安装包体积。

---

## 2. 总体架构与数据流

```text
┌──────────────────────────────────────────────────────────────────────┐
│  AI Agent（bio-plugin-ai）                                            │
│   ├─ Phase A：python.run_analysis（只读计算 / 统计 / 坐标生成）         │
│   └─ Phase B：python.run_batch_ops（受控批量写操作提案）                │
└───────────────────────────────┬──────────────────────────────────────┘
                                │ 经由平台工具网关（ToolRegistry）
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│  @building-in-one/bio-plugin-python-sandbox                          │
│   ├─ 1. 构造只读上下文快照（doc / results / selection / units）        │
│   ├─ 2. 派发到隔离 Worker（Node worker_threads，预留 Web Worker 适配）  │
│   │      └─ Pyodide WASM 实例（无 FS / 无网络 / 硬超时 / 内存上限）     │
│   ├─ 3. 回收 stdout / stderr / JSON 结果 / 收集的 ops 清单             │
│   └─ 4. Phase B：将 ops 清单逐条送入 document-policy 校验               │
│          └─ 合并为单步可撤销事务，进入共享 Ctrl+Z /「撤销本轮」栈        │
└──────────────────────────────────────────────────────────────────────┘
```

### 核心设计原则
1. **读-算分离**：Python 沙箱永远只拿到工程文档与求解结果的**只读深拷贝快照**，不能直接修改内存中的 `ProjectDocument` / `ArchDocument` 或磁盘文件。
2. **策略不可绕过**：Phase B 中 Python 脚本产出的任何写操作都必须以结构化工具调用清单返回，由现有 `document-policy.js` 统一裁决（禁止导出、禁止触发求解、禁止嵌套调用脚本），并严格做 undo 栈深度对账。
3. **不替代确定性求解器**：有限元求解仍必须由 `femrs` 完成，规范验算仍走确定性设计插件；Python 仅承担前后处理、参数化构造与辅助计算，输出必须带 `source: 'python-sandbox'` 标记与完整源码供注册工程师复核。

---

## 3. 安全模型与资源隔离（硬性红线）

| 安全维度 | 约束措施 |
|---|---|
| **文件系统隔离** | 仅暴露 WASM 内存虚拟文件系统（Emscripten MEMFS），**禁止**挂载宿主机目录（不启用 NODEFS / WORKERFS）。 |
| **网络隔离** | Worker 内禁用/覆盖 `fetch`、`XMLHttpRequest`、`WebSocket` 与 `pyodide.http`，脚本无法外联任何地址（防 SSRF 与数据外泄）。 |
| **执行超时** | 默认单次执行上限 **15 s**（可配置上限 **60 s**）；超时后由宿主强制 `worker.terminate()` 终止死循环，并惰性重建干净 Worker。 |
| **内存上限** | Node `worker_threads` 配置 `resourceLimits`（如 `maxOldGenerationSizeMb: 512`），WASM 内存触顶时明确返回可操作错误而不拖垮主服务进程。 |
| **输出与载荷上限** | `stdout` / `stderr` 截断上限 **8 KB**；返回结构化 `result` JSON 上限 **64 KB**；单次 `run_batch_ops` 最多产出 **200 条**写操作。 |
| **执行态隔离** | 每次调用在独立的全局字典（fresh globals）中执行，避免前一次失败脚本污染全局符号；内存超限或超时后强制销毁重建 Worker。 |
| **审计可追溯** | 每次执行的完整源码、参数摘要、耗时、`stdout`/`stderr` 与结果原样记录在当前 AI 对话气泡中，支持工程师一键展开审查与复制。 |

---

## 4. AI 工具契约设计

### 4.1 Phase A：`python.run_analysis`（只读计算与统计）

- **影响级别**：`impact: 'read'`（不修改文档，无需确认卡，受沙箱超时与资源上限保护）
- **输入参数**：
  ```ts
  interface PythonRunAnalysisInput {
    /** 待执行的 Python 3 源码（UTF-8，长度上限 32 KB） */
    readonly code: string
    /** 可选：需要注入到 `bio_ctx` 的只读上下文范围，默认 ['summary', 'selection'] */
    readonly context?: readonly ('summary' | 'document' | 'results' | 'selection')[]
    /** 可选：预加载内置科学计算包，目前仅允许白名单 ['numpy'] */
    readonly packages?: readonly ('numpy')[]
    /** 可选：超时毫秒数（1000 ~ 60000，默认 15000） */
    readonly timeoutMs?: number
  }
  ```
- **返回结构**：
  ```ts
  interface PythonRunAnalysisOutput {
    readonly ok: boolean
    readonly source: 'python-sandbox'
    readonly durationMs: number
    readonly stdout: string
    readonly stderr: string
    /** 脚本赋值给全局变量 `RESULT`（或调用 `bio.set_result(...)`）的 JSON 序列化结果 */
    readonly result?: unknown
    readonly truncated?: boolean
    readonly error?: {
      readonly code: 'timeout' | 'runtime-error' | 'memory-limit' | 'output-too-large' | 'runtime-unavailable'
      readonly message: string
      readonly traceback?: string
    }
  }
  ```

### 4.2 Phase B：`python.run_batch_ops`（受控批量写操作）

- **影响级别**：`impact: 'reversible'`（仅当全部生成的子操作均属于允许的文档可逆写工具时放行；单步事务可一键撤销）
- **执行流程**：
  1. Python 脚本在沙箱内通过 `bio.emit(tool_name, args)` 收集待执行的操作列表 `ops`（只收集数据，沙箱内不执行任何写动作）；
  2. 沙箱退出后，宿主逐条检查 `ops`：
     - 数量不超过上限（默认 200）；
     - 每条 `tool_name` 必须经由 `document-policy.js` 判定为允许的文档写工具（严禁 `export_*`、`save_*`、`struct.run`、`python.*` 递归调用等）；
     - 若存在任意违规项，整批**零写入拒绝**并把具体违规项回传给 AI 修正；
  3. 校验全部通过后，由宿主开启文档批量事务依次执行，合并为**1 条可撤销记录**写入共享撤销栈，支持 `Ctrl+Z` 与回合末「撤销本轮」。

---

## 5. Python 侧内置桥接模块（`bio`）

在每次脚本执行前，沙箱自动预注入轻量内置模块 `bio`：

```python
import bio

# 1. 读取只读上下文（遵循 BiO 术语：工程模型用 members/joints，分析结果用 nodes/elements）
doc = bio.get_document()       # dict | None
results = bio.get_results()    # dict | None
sel = bio.get_selection()      # dict
units = bio.get_units()        # {'length': 'm', 'force': 'kN', ...}

# 2. 返回结构化计算结果（表格、数值字典、统计汇总）
bio.set_result({"total_steel_kg": 12480.5, "by_section": [...]})

# 3. Phase B 专用：声明批量文档写操作（仅收集，退出沙箱后由策略网关校验并执行）
bio.emit("struct.add_member", {"start": [0, 0, 0], "end": [6, 0, 0], "section": "H400x200"})
```

### 典型使用场景示例（参数化工程量统计）
```python
import math
import bio

doc = bio.get_document()
summary = {}
for m in doc.get("members", []):
    sec = m.get("sectionId", "unknown")
    p1, p2 = m["start"], m["end"]
    length = math.dist(p1, p2)
    summary[sec] = round(summary.get(sec, 0.0) + length, 3)

bio.set_result({"length_by_section_m": summary})
```

---

## 6. 运行时分发、离线缓存与合规

1. **按需加载，不膨胀核心包**：
   - `@building-in-one/bio-plugin-python-sandbox` 插件包自身仅包含 TS/JS 胶水代码（< 50 KB）；
   - Pyodide 运行时资产（核心 WASM + Python stdlib + 可选 `numpy` wheel）在用户首次启用或首次调用时按需下载并缓存至：
     - POSIX：`~/.bio/runtime/pyodide/<version>/`
     - Windows：`%APPDATA%\BiO\runtime\pyodide\<version>\`
   - 下载完成后强制校验 **SHA-256**；支持通过环境变量 `BIO_PYODIDE_DIR` 指向离线本地目录（与 `FEMRS_MODULE` / `BIO_OCCT_NATIVE_BIN` 一致，方便内网/离线工程环境使用）。
2. **降级与显式失败**：
   - 若用户未启用该插件、未下载运行时或处于离线且无本地缓存，工具显式返回 `runtime-unavailable` 并给出可操作指引（在「设置 → Python 沙箱」下载或设置 `BIO_PYODIDE_DIR`），绝不静默降级或伪造计算结果。
3. **开源许可合规**：
   - Pyodide 采用 **MPL-2.0** 许可（文件级 copyleft，与 `draft-rs` 中 `acadrust` 同口径，不传染 BiO 平台及其 MIT OR Apache-2.0 许可）；
   - 落地时须同步登记至主仓库 `THIRD_PARTY_LICENSES.md` 与 `docs/legal/publish-intent.json`。

---

## 7. 前端交互与可复核体验

1. **设置页分区（`设置 → Python 沙箱`）**：
   - 显示运行时状态（未安装 / 已缓存版本 / 离线路径）、磁盘占用、「下载/校验运行时」与「清理缓存」按钮；
   - 可配置单次超时上限（5–60 s）与是否启用 `numpy`。
2. **AI 对话面板展示**：
   - 工具调用卡片默认显示标题（如「Python 计算 · 42 ms」）、关键输出摘要与结构化结果表格；
   - 提供可折叠的「查看源码」区域（复用安全 Markdown 代码块渲染）与「复制脚本」按钮，确保每一步脚本计算透明、可审计、可复现。

---

## 8. 分阶段实施路线与验收标准

> **前置条件**：待插件自动更新（Phase 1/2）与外部插件分发体系稳定后启动。

| 阶段 | 交付范围 | 核心验收标准 |
|---|---|---|
| **M1（运行时与只读沙箱）** | `packages/bio-plugin-python-sandbox` 骨架、Worker 隔离、Pyodide 懒加载与缓存校验、`python.run_analysis` 工具与单测 | 1. 死循环 100% 在超时后终止并自动恢复；<br>2. 尝试读 `/etc/passwd` 或发网络请求 100% 被阻断；<br>3. `math` / `numpy` 计算与工程文档统计端到端通过。 |
| **M2（AI 规则与可复核 UI）** | 接入 `bio-plugin-ai` 规则包指引、设置页运行时管理面板、对话气泡源码折叠与复制 | 1. 未安装运行时显式提示且不崩；<br>2. AI 气泡正确渲染源码、`stdout` 与异常 traceback。 |
| **M3（受控批量写操作）** | `python.run_batch_ops` + `bio.emit()` + `document-policy` 批量网关 + 单步事务撤销对账 | 1. 批量生成 50 根构件仅产生 1 步 `Ctrl+Z` 撤销记录；<br>2. 脚本夹带 `export_dxf` / `struct.run` 时整批零写入拒绝。 |

---

## 9. 明确不做项（Non-Goals）

- **不开放宿主机任意 Python 环境执行**：不默认调用用户本机 `python3` / `pip`，避免环境碎片化与沙箱逃逸。
- **不支持任意第三方 PyPI 包联网安装**：运行时内严禁 `micropip.install()` 联网拉取未知代码，仅开放经校验的内置白名单包（初期仅标准库 + `numpy`）。
- **不取代确定性计算内核**：不把有限元求解、规范验算或 B-Rep 实体建模逻辑搬进 Python 脚本。
- **不内置重型 IDE / Notebook**：定位为 AI 协作与工程师复核用的轻量脚本执行器，不做完整 Jupyter Notebook 界面。
