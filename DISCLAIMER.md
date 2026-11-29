# 免责声明（DISCLAIMER）

> 本文件是**工程用途与责任边界**的声明，不能替代 [`LICENSE`](LICENSE) 的许可
> 条款（MIT 与 Apache-2.0 都"不提供担保、限制责任"，那是法律上的兜底）；
> 两者一起读。
> 简体中文为主，英文摘要见文末。最后修订：2026-11-29（P223）。

---

## 一句话

**BiO 是设计辅助工具，不是设计责任的承担者。** 它帮你画、帮你算、帮你查，
但**不能**替你签署、不能作为审查依据、不能替代注册工程师的判断。

---

## 1. 本软件**不用于**下列用途

1. **施工图审查**：审查机构出具的审查意见必须基于人工审图与法定计算书，
   本软件的任何输出（模型、计算书草稿、校验结论、导出文件）都不是审查依据；
2. **签字与盖章**：注册工程师的签章只能基于其本人复核过的成果。本软件不
   产生、也不代表任何执业签章；
3. **竣工验收 / 交付依据**：验收以法定资料与现场实体为准，不以本软件输出为准；
4. **施工放样与加工下料**：导出的几何（3DM / glTF / OBJ / STL / PLY / STEP /
   DXF）可能因单位、精度、三角化、含圆角与否而与真实构件存在偏差，**不得**
   直接用于下料、加工或放样；
5. **法定计算书**：软件可以生成计算书**草稿**，但草稿不构成法定计算书，
   必须由注册工程师按项目采用的规范版本复核、修改并签署；
6. **规范符合性的最终判定**：软件给出的是"按本软件实现的判据算出来的结论"，
   不是"符合规范"的法律认定（见 §6）。

---

## 2. 必须由注册工程师人工复核的内容

| 内容 | 为什么必须复核 |
|---|---|
| **结构计算结果** | 有限元结果依赖建模假定（约束、释放、荷载路径、施工阶段）。假定错了，数值再收敛也是错的。本软件**不会**替你判断假定是否成立 |
| **规范验算结论** | 判据只覆盖已实现的少数条文（当前为 GB 50011-2010 5.5.1 层间位移角、GB 50017-2017 6.1.1 抗弯等），**未覆盖**的条文会显式跳过（`skipped`），跳过不等于通过 |
| **AI 输出** | 可能出错、可能幻觉，见 §4 |
| **导出文件** | 单位（文档层 SI / 界面工程单位）、截面圆角、三角化精度、坐标系与图层，都可能在导出时丢失或改变 |
| **参数与材料取值** | 材料库是**常用值**不是规范表；强度随板厚分组变化；`thicknessAssumed` 为真时用的是默认档而非实测厚度 |
| **不可逆操作** | 删除、批量修改、覆盖保存等，见 §4 |

**复核的最低要求**：至少用一条**独立路径**核对关键量（手算简支梁、与既有
成熟软件对拍、量级与平衡校核），并记录复核人、复核日期、所用规范版本。

---

## 3. 不提供担保，使用风险自担

在适用法律允许的最大范围内，本软件按 **"AS IS"（现状）** 提供，**不提供任何
明示或默示的担保**，包括但不限于：适销性、特定用途适用性、不侵权、计算的
正确性、结果的可靠性、无中断或无错误运行。

**使用本软件的全部风险由使用者承担。** 因使用或无法使用本软件导致的任何
直接、间接、附带、特殊、惩罚性或后果性损失（包括但不限于工程返工、工期
延误、罚款、人身伤害、财产损失、数据丢失、利润损失），作者与贡献者**不承担
责任**——即使已被告知可能发生此类损失。具体条款以 [`LICENSE`](LICENSE) 为准。

---

## 4. AI 功能的特别提示

本软件的 AI 助手由大语言模型驱动（默认 DeepSeek，可配 Kimi，见
[`PRIVACY.md`](PRIVACY.md)）：

1. **会出错**：模型可能生成不存在的构件、错误的数值、看似合理但违反规范的
   做法（幻觉）。**任何 AI 建议在采纳前都必须由人核对**；
2. **不保证可复现**：同一提示在不同时间/不同模型版本下可能给出不同结果；
3. **写操作有确认闸门**：会改变文档的操作按 ADR-0016 走"提案 → 人工确认 →
   执行"，**不要**为了让流程顺畅而绕过确认；
4. **不可逆操作需人工确认**：删除、覆盖、批量修改等操作，请先备份
   （`project.json` 与 `BIO_DATA_DIR` 下的内容）；
5. **不要把密钥写进对话或文档**：API Key 用环境变量注入，见 `SECURITY.md`；
6. **AI 不是规范解释者**：它对条文的"解释"不构成规范解释（见 §6）。

---

## 5. 用户责任

使用本软件即表示你理解并同意：

1. **项目数据由你负责**：备份、版本管理、权限与保密。软件按"本地优先"设计，
   数据落在你控制的目录（见 `PRIVACY.md`），因此**丢失或泄露的责任在你**；
2. **你上传/导入的第三方模型与图纸由你负责**：包括其版权、许可与保密义务。
   导入他人的 DWG/DXF/3DM/IFC/STEP 等文件前，确认你有权使用；
3. **导出文件的用途由你负责**：交给谁、用于什么阶段、是否需要签章，均由你
   决定并承担后果；
4. **合规由你负责**：项目所在地的法规、审图要求、企业质量管理体系，不会因为
   使用了本软件而自动满足；
5. **部署与安全由你负责**：自托管实例的端口暴露、访问控制、密钥管理，见
   `SECURITY.md` 与 `PRIVACY.md`。

---

## 6. 与规范/标准文本无关，不替代现行规范

1. 本仓库**不包含**任何标准、规范或技术法规的文本（核查见
   [`docs/legal/standards-data.md`](docs/legal/standards-data.md)）；
2. 软件里只有**验算所需的数值与判据口径**（例如限值 1/550、材料强度设计值），
   并标注出处条文号与版本。这些数值**不是**规范原文，也不构成对条文的解释；
3. **规范以官方发布的现行版本为准**。标准会修订、勘误、局部废止；本软件的
   实现可能滞后于最新版本，也可能只覆盖部分条文。判断"是否满足现行规范"
   必须由人对照**项目采用的规范版本**完成；
4. 本软件与标准编制机构、出版机构**无隶属关系**，也未获其背书；
5. 计算书/报告里出现的条文号与限值，是为了**可追溯与可复核**，不是为了
   宣称"经本软件验算即符合规范"。

---

## 7. 出口管制与职业责任

本软件不针对特定司法辖区的执业资格要求做适配。在需要注册执业资格的场合，
**执业责任始终由签署人承担**；本软件的作者与贡献者不因软件输出而承担任何
职业责任。

---

## English summary (non-binding)

**BiO is a design aid, not a substitute for professional engineering judgment.**
It must not be used as a basis for construction-document review, professional
sign-off, completion acceptance, fabrication, or as a statutory calculation
report. All structural results, code checks, AI-generated content, and exported
files **must be independently verified by a licensed/registered engineer** who is
responsible for the design.

The software is provided "AS IS", without warranty of any kind, express or
implied, and you use it entirely at your own risk; the authors and contributors
accept no liability for any loss arising from its use (see `LICENSE`). AI features
can be wrong or hallucinate, irreversible operations require human confirmation,
and you are responsible for your project data, for any third-party models you
import, and for how you use exported files.

This repository contains no standard or code text. Numeric values and acceptance
criteria used by the norm plugins are annotated with their source clause and
edition; they do not replace, interpret, or reproduce the current standards, which
always govern. This document is an engineering-practice disclaimer and does not
modify the license terms.
