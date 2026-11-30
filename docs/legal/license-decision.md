# 许可证决策记录：MIT OR Apache-2.0 双许可（P223）

> 状态：**已定** —— 采用 **MIT OR Apache-2.0 双许可**。
> 决策日期：**2026-11-29**。决策人：项目负责人（架构负责人 / CTO）。
> 范围：本仓库（BiO）的对外许可口径、贡献者授权与发布元数据。
> **本轮不改产品代码**，只改许可文件、文档、包元数据与校验脚本。
> 相关文件：[`LICENSE`](../../LICENSE)、[`LICENSE-MIT`](../../LICENSE-MIT)、
> [`LICENSE-APACHE`](../../LICENSE-APACHE)、[`NOTICE`](../../NOTICE)、
> [`README.md`](../../README.md)、[`CONTRIBUTING.md`](../../CONTRIBUTING.md)、
> [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md)。

---

## 1. 结论

本仓库自 **2026-11-29** 起以 **MIT OR Apache-2.0** 双许可分发：

| 项 | 值 |
|---|---|
| SPDX 表达式 | `MIT OR Apache-2.0` |
| MIT 全文 | [`LICENSE`](../../LICENSE) 下半部分（`LICENSE` 顶部是双许可说明） |
| MIT 逐字副本 | [`LICENSE-MIT`](../../LICENSE-MIT)（供工具与打包识别） |
| Apache-2.0 全文 | [`LICENSE-APACHE`](../../LICENSE-APACHE)（逐字，未改写） |
| 下游选择 | **任选其一**，选择其一即视为接受该许可的全部条款 |
| 根与各包的 `license` 字段 | `"MIT OR Apache-2.0"`（根 + `packages/*` + `examples/*`） |
| 回归检查 | `node scripts/check-legal.mjs`（`pnpm check:legal`） |

`MIT OR Apache-2.0` 是 SPDX 的**析取**表达式，含义是"二选一"，**不是**
"同时受两份许可约束"。Apache-2.0 那一支提供明示专利授权与专利报复条款，
是本轮切换的动机；MIT 那一支保留最轻的下游义务，供不接受专利/商标条款的
使用方选择。

---

## 2. 为什么从"事实上的 MIT"切到双许可

### 2.1 切换前的事实

| 载体 | 切换前 |
|---|---|
| `LICENSE` | MIT 全文，**没有** Apache-2.0 全文 |
| `README` badge / 文案 | MIT |
| 根与全部 `package.json` | `"license": "MIT"` |
| `NOTICE` | "依据 MIT OR Apache-2.0 双许可分发" ← **只有这一处** |

也就是说，双许可**只存在于一句声明里**：没有 Apache-2.0 全文、没有
`package.json` 的 SPDX 表达式、没有贡献者授权。这种状态对本仓库和下游都不好：
下游可能据此认为拿到了 Apache-2.0 的专利授权，而仓库无法给出全文与相应声明。

### 2.2 两条路，选了"把双许可做实"

当时的可选路径：

| 路径 | 含义 |
|---|---|
| A. 收敛为 MIT | 以既有事实为准，删除 NOTICE 里的双许可表述。义务最轻，但主动放弃专利授权这一诉求 |
| **B. 把双许可做实（已选）** | 补齐 Apache-2.0 全文、SPDX 表达式、README/NOTICE 文案、贡献者授权与回归检查，让声明变成可执行的事实 |

**选择 B 的理由**：Apache-2.0 的 §3 专利授权与 §3 专利报复终止，是大型企业
采购与开源合规审查里最常见的诉求；而 MIT 分支让不想接受专利/商标条款的
下游仍有选择。代价是本节 §4–§6 的义务与贡献者授权工作，这些在本轮一次性
补齐并记录。

> 教训（写给下一个改许可的人）：**许可声明必须先于或同步于文本落地**。
> 只改一句话、不补全文与元数据，会得到一个"看起来双许可、实际单许可"的
> 仓库——比老老实实单许可更危险。

---

## 3. 本轮落地的内容（可复核清单）

| # | 动作 | 文件 |
|---|---|---|
| 1 | 新增 Apache-2.0 全文（逐字，201 行，含 APPENDIX） | `LICENSE-APACHE` |
| 2 | 新增 MIT 逐字副本 | `LICENSE-MIT` |
| 3 | `LICENSE` 顶部加双许可说明（选择方式、分发要求、SPDX），下半部分保留 MIT 全文 | `LICENSE` |
| 4 | `NOTICE` 恢复双许可表述 + 保留第三方清单与标准化内容声明 | `NOTICE` |
| 5 | 根与 31 个 workspace `package.json` 的 `license` 改为 `MIT OR Apache-2.0` | `package.json`、`packages/*`、`examples/*` |
| 6 | 各包补 `repository`（含 `directory`）、`homepage`、`bugs` | 同上 |
| 7 | 各发布意图包的 `files` 补 `LICENSE`、`LICENSE-MIT`、`LICENSE-APACHE`、`NOTICE` | 同上 |
| 8 | `README` badge 与 "License" 段改为双许可，链到全部许可文件 | `README.md` |
| 9 | `CONTRIBUTING` 明确贡献按双许可授权、DCO 必需、可选 CLA 草案 | `CONTRIBUTING.md` |
| 10 | 校验脚本：三份许可存在、根/包 SPDX 一致、NOTICE/README 含双许可、发布包 `files` 齐全 | `scripts/check-legal.mjs` |
| 11 | 发布意图清单（check 的输入） | `docs/legal/publish-intent.json` |
| 12 | 贡献者身份核查：历史提交无外部人类贡献者，追溯无需额外确认 | `docs/legal/contribution-audit.md` |

---

## 4. 双许可下各方的权利与义务

### 4.1 下游（使用者 / 分发者）

- **任选其一**：只用 MIT，或只用 Apache-2.0。用哪份，就遵守哪份。
- **选 MIT 时**：保留版权声明与许可声明即可，无 NOTICE 义务（但本仓库仍建议
  一并保留 `NOTICE`，因为里面有第三方归属与标准化内容声明）。
- **选 Apache-2.0 时**：
  - 随附 Apache-2.0 全文，保留版权/专利/商标/归属声明（§4）；
  - 传递 `NOTICE` 文件中的归属声明（§4(d)）——本仓库的 `NOTICE` 已含版权行、
    第三方清单与标准化内容声明，**不要删减后转发**；
  - 修改过的文件要"显著标注已修改"（§4(b)）；
  - 不得使用本项目的商标做背书（§6）；专利授权与专利报复见 §3；
  - 担保与责任限制见 §7/§8。
- **两种选择共同点**：都不提供担保；OCCT（LGPL-2.1）的义务**不因选择而改变**。

### 4.2 本仓库（贡献者 / 维护者）

- 新增贡献必须按 `MIT OR Apache-2.0` 授权（DCO，见 §5）；
- 分发产物时随附所选许可全文 + `NOTICE`；
- 不改写许可全文；要改许可（例如加 GPL 分支）必须走同样的决策记录流程。

---

## 5. 贡献者授权（本轮必须讲清的部分）

### 5.1 现状与风险

- 本轮之前的 `CONTRIBUTING.md` / DCO 措辞是"以 **MIT** 授权本项目"。
- 双许可意味着同一份贡献**也可以**按 Apache-2.0 分发（含专利授权），这是
  比 MIT 更宽的授权范围；
- **一般规则**：若存在外部人类贡献者，历史贡献需要逐条补同意，否则
  Apache-2.0 分支对这些代码的覆盖是不完整的（MIT 分支不受影响——它本来就
  在授权范围内）。
- **本仓库的实际核查结论（2026-11-29）**：历史贡献**全部来自项目负责人
  本人（`zhuoju36 / Zhuoju Huang`，同一邮箱）及其开发代理的自动化提交**
  （`开发代理 / dev-agent`，非人类贡献者），**没有外部人类贡献者**。
  因此双许可的**追溯无需额外确认**——负责人本次的决定本身即覆盖全部历史
  代码。核查方法与逐项证据见
  [`contribution-audit.md`](contribution-audit.md)（含 `git shortlog -sne --all`
  的实际输出、`Co-Authored-By` trailer 清点、`Signed-off-by` 计数）。

### 5.2 处置

| 贡献来源 | 处置 |
|---|---|
| 项目负责人本人（`zhuoju36` 的两个显示名） | ✅ **已核实**：覆盖全部历史提交；本次决策即确认 |
| 开发代理 / dev-agent 的自动化提交 | ✅ **已核实**：同一人的自动化身份，不是外部贡献者；著作权归属负责人，无需单独同意 |
| 未来的外部贡献 | 通过更新后的 DCO 覆盖（`Signed-off-by` 即声明按双许可授权） |
| 若将来发现遗漏的外部人类贡献 | 回到一般规则：逐条补书面同意（"同意我的贡献按 MIT OR Apache-2.0 分发"），记录到 §8.3；拿不到同意的，保留 MIT 分支、**不要**在 Apache-2.0 分支声明覆盖该部分 |

### 5.3 DCO 措辞（`CONTRIBUTING.md` 已采用）

提交必须带 `Signed-off-by`（DCO 1.1，<https://developercertificate.org/>），
含义是"我有权提交，并同意按本项目的 `MIT OR Apache-2.0` 双许可分发"。

### 5.4 可选 CLA 草案（不强制）

本仓库**不要求** CLA。若将来出现需要更明确授权（例如企业贡献、专利承诺、
再许可）的场景，可用下面这份最小草案，放在 `docs/legal/` 下并由贡献者签署：

```
BiO 贡献者许可协议（草案，未启用）

1. 定义："贡献"指你提交给本项目的代码、文档、数据或其他材料。
2. 版权许可：你授予本项目维护者及下游接收者一项永久的、全球的、非独占的、
   免费的、不可撤销的版权许可，允许按 MIT OR Apache-2.0 复制、修改、分发
   你的贡献，并允许为满足上述许可而进行必要的再许可。
3. 专利许可：你授予一项永久的、全球的、非独占的、免费的、不可撤销的专利
   许可，允许制造、使用、销售、许诺销售、进口与你的贡献相关的产品；若你
   对任何主体就本项目提起专利诉讼，本许可自起诉之日起终止。
4. 你声明：你有权作出上述授权；贡献为原创或已标明第三方来源与许可；贡献
   不含你无权披露的机密信息。
5. 你不提供任何担保。
6. 本协议不改变你对自己贡献的著作权归属。

签署人：____________  日期：____________
```

启用 CLA 之前不要把它放进 `CONTRIBUTING.md` 的强制流程；它与 DCO 二选一，
不是叠加。

---

## 6. 与 LGPL-2.1（OCCT / opencascade.js）共存

这是本轮**最容易被误判**的一点：

- `opencascade.js`（内含 OCCT）是 **LGPL-2.1**，不是 MIT/Apache-2.0；
- 双许可只覆盖**本仓库自己的代码**，不会改变 OCCT 的义务；
- 现有用法（独立 `.wasm` 文件 + 运行时加载 + 不修改 OCCT 源码）属于 LGPL 下
  最省事的情形：可替换、不追加限制；
- **Apache-2.0 与 LGPL-2.1 的兼容性需要按链接方式判断**。FSF 的立场是
  Apache-2.0 与 GPLv2 不兼容、与 GPLv3 兼容；LGPL-2.1 的兼容性要看具体用法。
  我们的"独立 wasm 文件"通常不构成衍生作品，所以两种许可选择都不受影响；
  但**如果有人把 OCCT 静态合并进同一产物**，就必须重新做兼容性分析，不能
  沿用本文结论；
- 因此：分发时随附 LGPL 全文、保持 wasm 可替换、指明源码获取方式（详见
  `THIRD_PARTY_LICENSES.md` §4）。**不要**因为项目选了 Apache-2.0 就以为
  可以省略这些步骤。

---

## 7. 发布前清单（本轮不发布，但元数据已对齐）

`scripts/check-legal.mjs` 已把 1–5 变成机器检查；6–8 是人工动作：

1. `LICENSE`、`LICENSE-MIT`、`LICENSE-APACHE`、`NOTICE` 存在且非空；
2. 根与所有包 `license` 字段 === `MIT OR Apache-2.0`；
3. `NOTICE` 与 `README` 都含双许可表述；
4. 发布意图包（`docs/legal/publish-intent.json`）的 `files` 含
   `LICENSE`、`LICENSE-MIT`、`LICENSE-APACHE`、`NOTICE`；
5. 已存在的包内许可副本若与根不一致，报错（防漂移）；
6. **打包前把四份文件复制进每个待发布包目录**（monorepo 里许可文件只在根，
   `npm pack` 不会向上找）：

   ```bash
   cd packages
   for d in */; do
     [ -f "$d/package.json" ] || continue
     cp ../LICENSE ../LICENSE-MIT ../LICENSE-APACHE ../NOTICE "$d"
   done
   ```

7. 去掉 `"private": true`（当前全部为 `true`，不会误发）；
8. 发布前过一遍 [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md) 的
   分发义务表，尤其 §4（LGPL 的 OCCT wasm）。

第 6 步本轮**没有**复制 31 份副本：本轮不发布，复制出来的文件只会在根更新后
漂移。check 校验的是 `files` 元数据，并对**已存在**的副本做一致性校验。

---

## 8. 决策记录与遗留风险

### 8.1 决策

| 日期 | 决定 | 决定人 |
|---|---|---|
| 2026-11-29 | 采用 `MIT OR Apache-2.0` 双许可；补齐 Apache 全文、SPDX 表达式、文档与检查；贡献者按双许可授权 | 项目负责人 / CTO |

### 8.2 遗留风险

- **历史贡献的追溯**：✅ **已核实，无遗留**。`git shortlog -sne --all` 只出现
  5 个身份、2 个邮箱，全部属于项目负责人本人或其自动化代理（见
  [`contribution-audit.md`](contribution-audit.md)）；历史提交也没有
  `Signed-off-by`（DCO 是自本轮起才要求），这不影响授权，因为贡献者只有
  负责人本人。若将来发现遗漏的外部人类贡献，按 §5.2 补同意。
- **`../draft-rs` 与 `../femrs` 有同样的表述缺口**：两个兄弟仓库的 `NOTICE`
  写 "MIT OR Apache-2.0"，但仓库里只有 MIT 全文。它们要么补 `LICENSE-APACHE`
  与 SPDX 表达式，要么把 `NOTICE` 收敛为 MIT。属于**其他仓库的文件所有权**，
  本轮不改。建议各自单开任务按本文同样口径处理。
- **`NOTICE` 的第三方清单会随依赖漂移**：`check-legal.mjs` 只校验许可口径与
  文档存在性，**不比对第三方版本**（那需要解析 lockfile 并逐包读上游
  `license`，超出本轮范围）。升级依赖时手工同步 `THIRD_PARTY_LICENSES.md`
  与 `NOTICE`。
- **许可不可撤回**：本轮之前已按 MIT 发布的版本，下游仍可继续按 MIT 使用；
  Apache-2.0 选项从 **2026-11-29** 起适用。对外说明时不要把它写成"旧版本也
  适用 Apache-2.0"。
- **贡献者统计会随提交增长**：`contribution-audit.md` 记录的是 2026-11-29
  的实际输出；新增提交（尤其是外部贡献者）会改变它，复核命令见该文 §6。
  外部贡献者首次出现时，必须回到 §5.2 的一般规则处理授权。

### 8.3 贡献者同意记录

| 日期 | 贡献者/来源 | 方式（核查/确认） | 覆盖范围 |
|---|---|---|---|
| 2026-11-29 | 项目负责人 `zhuoju36 / Zhuoju Huang`（同一邮箱 `zhuoju36@hotmail.com`） | 负责人决策 + `contribution-audit.md` 的 git 历史核查 | 全仓库历史提交中的全部人类贡献 |
| 2026-11-29 | `开发代理 / dev-agent`（`dev@bio.local`、`dev@local`，同一人的自动化身份） | 同上：非人类贡献者，著作权归属负责人 | 自动化生成的提交，无需单独同意 |
| 2026-11-29 | `Co-Authored-By: Claude / Cursor / DeepSeek Harness / CTO` trailer | 工具与内部角色署名，不是独立权利主体 | 不产生额外授权需求 |
| 未来 | 外部人类贡献者（**当前为 0**） | 更新后的 DCO（`Signed-off-by`）自动覆盖；若出现 DCO 之前的贡献，按 §5.2 补同意并记入本表 | 按贡献范围逐条登记 |

---

## 9. 不做什么

- 不改产品代码、UI、验收脚本；
- 不改写任何许可全文（Apache-2.0 与 MIT 都是逐字复制）；
- 不发布、不 push、不 merge main；
- 不启用 CLA（只提供草案）。
