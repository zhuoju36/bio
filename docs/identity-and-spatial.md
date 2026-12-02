# 标识与空间契约

> 对应实现：`packages/bio-core/src/identity.ts`、`packages/bio-core/src/spatial.ts`
> 状态：**v0.1 草案**
> 术语（结点 / 节点 / 空间节点 的区分）见 [terminology.md](terminology.md)

---

## 0. 一句话

**全平台唯一标识是 IFC 兼容的 22 字符 GlobalId；空间索引是轻量定位器，不是 BIM 模型。**

---

## 1. 标识

### 1.1 为什么选 IFC GlobalId

候选方案与取舍：

| 方案 | 长度 | 与 IFC 互转 | 取舍 |
|---|---|---|---|
| **IFC GlobalId**（22 字符 base64 变体） | 22 | ✅ 无损 | ✅ **采用** |
| UUIDv4（36 字符带连字符） | 36 | ❌ 需映射表 | 需维护 guid↔ifcGuid 映射，是持续的 bug 源 |
| UUIDv4（32 位十六进制无连字符） | 32 | ❌ 需映射表 | 同上 |
| 整数自增 ID | 短 | ❌ | 跨系统合并时冲突 |
| 复合键（专业 + 序号） | 短 | ❌ | 无法跨专业引用 |

**决定性理由**：与 IFC **无损互转**意味着导出/导入不需要任何映射表。
组合式架构里同一个构件会在多个专业模型、多个 IFC 文件、多个协调视图之间流转，
任何一处映射错位都会让协调问题指错对象。

### 1.2 编码格式

buildingSMART 的 GlobalId 压缩格式：128 位 UUID → 22 字符。

```
字符表: 0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$
长度:   22 字符（承载 132 位，其中 4 位填充）
首字符: 只可能为 0/1/2/3（因为高 2 位之外必须为 0）
```

```
首字节          → 2 字符（高 2 位 + 低 6 位）
其后每 3 字节   → 4 字符
2 + 5×4 = 22 字符，覆盖 16 字节
```

### 1.3 API

```ts
type IfcGuid = string & { readonly __brand: 'IfcGuid' }
type Guid = IfcGuid

encodeIfcGuid(uuid: string): IfcGuid    // UUID → GlobalId
decodeIfcGuid(guid: IfcGuid): string     // GlobalId → UUID（无损）
isIfcGuid(value: unknown): value is IfcGuid
newGuid(): IfcGuid
```

**往返保证**：`decodeIfcGuid(encodeIfcGuid(u)) === u`，`encodeIfcGuid(decodeIfcGuid(g)) === g`。
单元测试 `packages/bio-core/src/core.test.ts` 对此做了 64 次随机往返断言。

### 1.4 品牌类型

`Guid` 是**品牌类型**（branded type），不是普通 `string`：

```ts
function f(guid: Guid) { ... }
f('随便一个字符串')  // ← 编译期报错
```

这是刻意为之。把任意字符串当 GUID 传入是本平台最常见的低级错误来源，
而这类错误**不会在运行时炸**——它会静默地指向一个不存在的对象。

### 1.5 全局唯一性的责任边界

平台**保证**的是：

- 标识格式合法、长度固定、与 IFC 无损互转
- 同一项目内由平台分配的元素标识不重复

平台**不保证**：

- 跨项目的标识不重复（复制项目会复制标识——这是**期望行为**，因为复制后的模型应保持引用关系）
- 用户手写的标识合法（手写标识必须经 `isIfcGuid` 校验）

---

## 2. 空间索引

### 2.1 它是什么，不是什么

```ts
interface SpatialNode {
  readonly guid: Guid
  readonly kind: 'project' | 'site' | 'building' | 'storey' | 'space' | 'zone'
  readonly name: string
  readonly parent?: Guid
  readonly children: readonly Guid[]
  readonly bbox?: BBox
}
```

| ✅ 它有 | ❌ 它没有 |
|---|---|
| 标识、名字、父子关系、包围盒 | 几何（网格/B-rep） |
| 楼层与房间的定位能力 | 属性集 |
| 跨专业的"同一层"锚点 | 材料 |
| — | 完整 BIM 模型语义 |

> ⚠️ **这是本契约最容易被误解的地方。**
> 空间索引**不是**轻量版 BIM 模型。它的唯一职责是回答：
> *"各专业说的『S-3 层』是同一层吗？"*
> 任何往里塞几何、属性、材料的改动都破坏了它与专业模型之间的职责边界。

### 2.2 与 IFC 空间层级的对应

| IFC | 空间索引 `kind` |
|---|---|
| `IfcProject` | `project` |
| `IfcSite` | `site` |
| `IfcBuilding` | `building` |
| `IfcBuildingStorey` | `storey` |
| `IfcSpace` | `space` |
| `IfcZone` | `zone` |
| `IfcGridAxis` | `grid`（轴线） |

导出到 IFC 时，这套层级**恰好就是** IFC 的空间层级，因此**不需要额外的转换**——
只要 guid 保持不变，导出的 IFC 天然携带同样的空间结构。

### 2.3 API

```ts
interface SpatialIndex {
  get(guid: Guid): SpatialNode | undefined
  byPath(path: string): SpatialNode | undefined   // '示例项目/S-3/ROOM-101'
  storeys(): readonly SpatialNode[]
  spacesIn(storey: Guid): readonly SpatialNode[]
  ancestors(guid: Guid): readonly SpatialNode[]
  descendants(guid: Guid): readonly SpatialNode[]
}
```

**路径语法**：`/` 分隔的**名字**链。段以 `#` 开头时按 guid 匹配：

```
示例项目/S-3              → 楼层节点
示例项目/S-3/ROOM-101     → 房间节点
#0eV…/S-3                → 用 guid 指定父节点
```

> **名字的唯一性**：路径解析要求**同级同名唯一**。若模型中存在重名，
> `byPath` 返回**第一个**匹配项——这是确定的，但不一定是用户想要的。
> 建议在模型构建期校验同级重名并告警。

### 2.4 谁拥有空间索引

**核心拥有**。这是少数"看起来属于某个专业、实际必须全局统一"的东西：

- 建筑说"S-3"、结构说"3F"、暖通说"L3 标高 +12.600"——三者必须指向同一个 `storey` 节点
- 如果各专业各自维护空间树，跨专业引用就无从谈起

空间索引由**建筑专业模型**在导入/建模时产生，但**存放在核心**，
通过 `ctx.spatial` 服务提供给所有专业。

---

## 3. 单位与坐标系

这两个不属于标识，但与之强耦合——**它们必须在同一层被统一**。

### 3.1 约定

| 项 | 约定 |
|---|---|
| 长度单位 | 米（m），在 `project.json` 中显式声明 |
| 角度 | 弧度（内部），显示层自行转换 |
| 坐标系 | 右手系，Z 轴向上 |
| 项目基点 | 每个项目记录一个基点偏移，大坐标/倾斜项目据此归一 |

### 3.2 为什么必须显式声明

**IFC 文件之间的单位不一致是常态**，不同工具导出的文件混用 mm 与 m。
若平台"聪明地猜测"，错误会静默传播到荷载与尺寸计算里，
在工程场景下这是灾难级的。

规则：
- 单位写在**项目级**配置，不写在单个文件里
- 导入外部 IFC 时**读取**其单位并换算到项目单位，换算过程记录在导入日志中
- 任何单位换算都必须留痕，不允许静默

---

## 4. 材料引用

材料与标识同属"共享但不属于任何专业"的范畴：

- 结构模型里的"混凝土 C30"与建筑模型里的"C30"**必须是同一 ID**
- 否则无法回答"结构算的强度等级对应建筑画的是什么材料"

```ts
interface MaterialRef {
  readonly guid: Guid
  readonly name: string
  /** 材料属性包；具体内容由专业定义（结构看强度等级，暖通看导热系数） */
  readonly properties: Readonly<Record<string, unknown>>
}
```

> 材料**属性**由各专业解释，材料**身份**由核心统一。
> 这与空间索引是同一个模式：共享身份，不共享语义。

---

## 5. 契约稳定性

| 元素 | 承诺 |
|---|---|
| IFC GUID 编码格式 | **冻结**——历史模型依赖它 |
| `Guid` 品牌类型 | 契约内稳定 |
| 空间节点 `kind` 取值 | 契约内稳定；新增取值属 minor |
| `SpatialNode` 字段 | 契约内稳定 |
| 路径语法 | 契约内稳定；新增语法特性属 minor |
| `SpatialIndexImpl` 内部结构 | 实现细节 |
