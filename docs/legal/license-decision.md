# 许可证决策记录：保持 MIT（P223）

> 状态：**已定**（2026-11-29，P223）。
> 范围：本仓库（bio）的**对外许可口径**。不改动 `LICENSE` 正文，不改动任何
> 产品代码。
> 相关文件：[`LICENSE`](../../LICENSE)、[`NOTICE`](../../NOTICE)、
> [`README.md`](../../README.md)、[`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md)。

---

## 1. 结论

**本仓库继续以 MIT 单许可分发。** 本轮只做两件事：

1. 把 `NOTICE` 里"依据 MIT OR Apache-2.0 双许可分发"的错误声明改为 MIT，
   与 `LICENSE`、`README`、各 `package.json` 的事实一致；
2. 把"如果要专利授权该怎么做"写成可执行的步骤（本文 §4、§5），**但不执行**。

不擅自扩大授权，是本轮的核心取舍。

---

## 2. 事实核对（2026-11-29）

| 载体 | 实际内容 | 是否一致 |
|---|---|---|
| `LICENSE` | MIT 全文（"MIT License"，2026 bio contributors） | 基准 |
| `README.md` badge | `license-MIT` | ✅ |
| 根 `package.json` | `"license": "MIT"` | ✅ |
| `packages/*/package.json`（29 个） | 全部 `"license": "MIT"` | ✅ |
| `examples/*/package.json`（2 个） | 全部 `"license": "MIT"` | ✅ |
| `NOTICE`（改动前） | "依据 MIT OR Apache-2.0 双许可分发。您可以任选其一。" | ❌ 与其他全部载体矛盾 |
| `NOTICE`（改动前，femrs 段） | "有限元内核 femrs … 依据 MIT OR Apache-2.0 分发" | ❌ `../femrs/LICENSE` 是 MIT |

也就是说：**错误声明只有 `NOTICE` 一处**，不是许可证本身有问题。

这条不一致已由 `scripts/check-legal.mjs`（`pnpm check:legal`）固定成回归检查：
`NOTICE` 一旦再次出现 `MIT OR Apache-2.0` 字样就失败。

---

## 3. 为什么是 MIT，而不是补一份 Apache-2.0

要把"双许可"变成事实，成本不在改一句话：

| 若要 Apache-2.0 成为有效选项 | MIT 单许可 | 双许可 / Apache-2.0 |
|---|---|---|
| 许可全文 | 已有 `LICENSE` | 必须新增 Apache-2.0 全文（`LICENSE-APACHE`），并说明选择方式 |
| `package.json` `license` | `"MIT"` | `"MIT OR Apache-2.0"`（SPDX 表达式）或 `"Apache-2.0"`，**29+2 个包逐改** |
| `NOTICE` | 已有 | 须保留上游 NOTICE、不得追加限制；若换为纯 Apache-2.0，还要维护自身 NOTICE |
| 修改声明 | MIT 不要求 | Apache-2.0 §4(b)：须在修改过的文件中标注"已修改" |
| 专利条款 | 无（MIT 不涉及专利明示授权） | §3 明示专利授权 + §3 专利报复终止 |
| 商标 | 无条款 | §6：不得使用许可方商标（除非合理描述性使用） |
| 贡献者同意 | 已在 `CONTRIBUTING.md` 的 DCO 中声明"以 MIT 授权" | 双许可意味着同一份贡献**也可以**按 Apache-2.0 分发，属于扩大授权范围，需要贡献者明确同意；只保留 MIT 选项则无法覆盖 Apache 分支 |
| 下游合规成本 | 最低（保留版权与许可声明即可） | 需要读 NOTICE、标注修改、处理专利与商标条款 |
| 与 LGPL-2.1 的 OCCT wasm 共存 | 现有用法（独立 wasm 文件、可替换）风险可控 | **需要重新评估**：Apache-2.0 与 LGPL-2.1 的兼容性取决于链接方式，不能照搬现有结论 |

关键判断：**贡献者只有在"以 MIT 授权"这件事上有记录**（DCO 声明写的是本项目
当前许可证）。把 Apache-2.0 加进来，等于对未来分发方式做出一项新的、带专利
与商标义务的承诺，而没有取得贡献者同意。在缺少同意记录的前提下，`NOTICE`
单方面写"MIT OR Apache-2.0"属于**声明了一个没有依据的授权选项**——比不写更
危险：下游可能据此认为拿到了专利授权。

所以本轮采取保守处理：**以既有事实为准，收敛到 MIT**。

---

## 4. 如果将来确实需要专利授权：切换到 Apache-2.0 的步骤

先回答三个前置问题，任一为"否"就不要切：

1. **是否需要明示专利授权？** MIT 不授予专利许可（只有版权许可）。若产品要
   进入对大企业采购/开源合规审查敏感的场景，Apache-2.0 的 §3 是常见诉求。
2. **所有历史贡献者是否同意把贡献也按 Apache-2.0 分发？** 需要可核对的同意
   记录（邮件、issue、DCO 之外的明确声明）。拿不到同意就必须保留 MIT 选项，
   走 §5 的双许可路线。
3. **OCCT / opencascade.js（LGPL-2.1）的用法是否仍然"可替换的独立库"？**
   若是，许可选择不受影响；若被静态合并进同一产物，先解决 LGPL 义务再谈
   Apache-2.0。

三个前置问题都为"是"时，按顺序执行：

1. **新增全文**：`LICENSE-APACHE`（Apache License 2.0 原文，逐字，不改写）。
2. **改 `LICENSE` 的定位**：`LICENSE` 保留 MIT 全文，并在文件头说明
   "本项目以 Apache-2.0 分发；MIT 全文仅作为历史版本与已发布分支的许可存续"，
   或直接以 `LICENSE-APACHE` 为主许可并让 `LICENSE` 指向它。**不要**在一个
   文件里手写两个许可的摘要——摘要必然与全文漂移。
3. **改 `NOTICE`**：去掉"MIT OR Apache-2.0"的历史说明，写清当前许可、
   版权人、以及第三方组件清单（`THIRD_PARTY_LICENSES.md` 仍为权威细节）。
4. **改所有 `package.json`**：`"license": "Apache-2.0"`（29 个 `packages/*`
   + 2 个 `examples/*` + 根），一个都不能漏，否则
   `node scripts/check-legal.mjs` 会失败。
5. **改 `README`**：badge 与 "License" 段。
6. **改 `CONTRIBUTING.md`**：DCO 声明里的许可措辞（"the MIT License" →
   "the Apache License, Version 2.0"），并说明切换日期与适用范围。
7. **标"已修改"**：按 Apache-2.0 §4(b)，对本仓库分发出去的、相对上游被修改的
   文件添加修改说明。内部开发分支不需要逐文件标注，但**发布产物**需要能说明。
8. **重核第三方清单**：`THIRD_PARTY_LICENSES.md` 逐项过一遍。重点：
   - OCCT / opencascade.js：LGPL-2.1 与 Apache-2.0 的兼容性**按链接方式**判断，
     独立 wasm 文件加载通常不受影响，但必须由法务确认，不能沿用本文结论；
   - manifold-3d（Apache-2.0）：双向兼容，仍需在 `NOTICE` 保留其归属；
   - 其余 MIT / ISC 组件与 Apache-2.0 无冲突。
9. **记录**：在本文追加一节"YYYY-MM-DD 切换至 Apache-2.0"，写清原因、
   同意的贡献者名单、以及旧版本仍按 MIT 授权的声明。

**影响面**（切到 Apache-2.0 后）：下游需读 NOTICE、标注修改、遵守商标条款；
专利报复条款会改变部分企业的采用意愿；历史版本（已按 MIT 发布的）**不能**
被追认为 Apache-2.0——许可不可撤回，旧版本永远可按 MIT 使用。这一点必须在
切换说明里写清，否则会出现"下游声称旧版本也受专利授权"的误解。

---

## 5. 如果改成 "MIT OR Apache-2.0" 双许可

与 §4 的差别只有"贡献者同意"和"下游选择"：

- 需要**额外的选择说明**（通常写在 `LICENSE` 顶部或 `README`）："你可以任选
  其一；选择其一即视为接受该许可的全部条款。"
- 双许可下，同一份代码可以被按 MIT 或 Apache-2.0 分发，所以贡献者的授权
  范围必须覆盖两者。**这是本轮不做双许可的直接原因**：现有 DCO 只授权 MIT。
- 若只是为了"想给下游一个专利选项"而不想重新取得同意，可行做法是**保持 MIT**
  并在 `README` 里说明"本项目不提供明示专利授权；需要专利承诺的合作请单独
  联系"。诚实，且不制造虚假选项。

---

## 6. 发布前清单（本轮不发布，但元数据已对齐）

`scripts/check-legal.mjs` 已把下面 1–4 变成机器检查；5–7 是人工动作：

1. 每个有发布意图的包，`files` 必须含 `LICENSE` 与 `NOTICE`
   （发布意图清单见 [`publish-intent.json`](publish-intent.json)）；
2. 每个包的 `license` 字段必须与根 `LICENSE` 一致（当前 MIT）；
3. `NOTICE` 不得再出现 `MIT OR Apache-2.0`；
4. `README` 必须链到 `LICENSE` / `NOTICE` / `THIRD_PARTY_LICENSES.md` /
   `DISCLAIMER.md`；
5. **打包前把根 `LICENSE`、`NOTICE` 复制进每个待发布包目录**（monorepo 里
   许可文件只在根，`npm pack` 不会向上找）。复制出来的文件必须与根**逐字
   一致**——`check-legal.mjs` 会对已存在的副本做一致性校验，防止漂移；
6. 去掉 `"private": true`（现在全部为 `true`，不会误发）；
7. 发布前过一遍 [`THIRD_PARTY_LICENSES.md`](../../THIRD_PARTY_LICENSES.md)
   的分发义务表，特别是 LGPL 的 OCCT wasm。

第 5 步的复制脚本本轮没有落地：`package.json` 里加 `prepack` 会引入一个每次
`pnpm pack` 都跑的副作用，而本轮不发布，先把它写成清单更合适。

---

## 7. 遗留风险与不在本轮范围

- **`../draft-rs` 与 `../femrs` 有同样的表述漂移**：两个兄弟仓库的 `NOTICE`
  都写 "MIT OR Apache-2.0"，而它们的 `LICENSE` 都是 MIT 全文。属于**其他仓库
  的文件所有权**，本轮不改。建议各自单开一个任务按本文同样口径处理——否则
  平台与内核的许可声明会长期互相矛盾。
- **`NOTICE` 里的第三方清单会随依赖漂移**：`check-legal.mjs` 只校验许可口径
  与文档存在性，**不比对第三方版本**（那需要解析 lockfile 并逐包取上游
  `license` 字段，超出本轮范围）。升级依赖时按
  `THIRD_PARTY_LICENSES.md` 的"维护方式"一节手工同步。
- **不改 `LICENSE` 正文**：本轮只改声明，不动授权本身。任何修改 `LICENSE`
  的行为都应当是独立任务，并同时处理 `LICENSE` 与所有 `package.json`。
