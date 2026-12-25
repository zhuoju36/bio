# ADR-0062：3dm 数据级兼容（块/实例、组、用户字符串、不透明用户数据）

状态：已接受（2026-12-06，R5）
影响：`bio-geo` 文档 v6 **加法字段**、`tools/3dm-sidecar` 线协议、`bio-3dm`
（wasm）、`bio-3dm-native`（C++ sidecar）、`--write-doc` 写回
关联：ADR-0061（类型化曲线）/ ADR-0060（B-Rep 存储）、
[P237/B1 块契约](../../packages/bio-geo/src/blocks.test.ts)、
[P251 块编辑与 3dm 映射](../archive/deliveries/p251-block-edit.md)

## 背景

R2–R4 把曲线做到 Rhino 级保真；但 3dm 的**数据层**仍缺四类东西：

1. 原生 C++ 路径（`bio-3dm-native`）明确跳过 `InstanceDefinition` /
   `InstanceReference`，只有 wasm 的 `bio-3dm` 能导入块；
2. 组（`ON_Group` + 对象属性里的 group index）没有文档模型；
3. 用户字符串（`ON_UserStringList`）与不透明用户数据（`ON_UserData`）全部丢弃；
4. 命名选择集在 3dm 里没有公开存储入口，文档层也没有对应字段。

用户要求先做**数据级**兼容；块实例的显示/编辑 UI 另开 R6。所以本 ADR 只回答
“数据怎么存、怎么往返、哪些明确不做”，不做交互。

## 决策

### 1. 文档仍是 v6，全部加法字段

不升 v7：现有 v6 文档没有这些键是合法的，`parseArchDocument` 打开后保持
`undefined`；`cloneArchDocument` 也不会凭空补空数组/空对象。写出时才按“有没有
内容”决定是否落键。这样旧文档、R2/R3 类型化曲线契约与 3dm 类型计数都不动。

新增字段（`bio-geo/src/types.ts`）：

```ts
interface GeoGroupDef        { id: `grp-N`; name: string; objectIds: GeoObjectId[] }
interface GeoSelectionSetDef { id: `sel-N`; name: string; objectIds: GeoObjectId[] }
interface GeoUserDataEntry   { pluginId: string; classId?: string; className?: string;
                               dataBase64?: string; archiveVersion?: number }

interface GeoObjectMeta { userStrings?: Record<string,string>
                          userData?: GeoUserDataEntry[] }
type GeoObjectDef = GeoObjectCore & GeoObjectMeta   // 所有 kind 共享

interface LayerDef { …; userStrings?: Record<string,string> }
interface ArchDocument { …;
  groups?: GeoGroupDef[]
  selectionSets?: GeoSelectionSetDef[]
  userStrings?: Record<string,string>
  userData?: GeoUserDataEntry[]
}
```

**块不新增顶层 `blocks[]`**：P237 已经把块定义/实例做成文档对象
（`block-definition` 的 `objects` 是局部几何，`block-instance` 的
`definitionId/insert/rotation/scale` 是实例语义）。任务建议里的
`blocks: [{id,name,basePoint,objects}]` 与已实现的块契约冲突；R5 只给块定义补
可选 `description`（3dm 实例定义的说明），不重做块模型。这样块内部对象仍不进
顶层 `objects`、实例不会被展开成普通对象，R2/R3 类型计数不受影响。

### 2. 引用完整性在写闸门判

- 组/选择集的成员必须是文档中真实存在的对象 id；**不能是块定义**（库对象不在
  模型空间，3dm 里也没有这种成员）；
- 同一组内成员不能重复；组/选择集 id 形如 `grp-1`/`sel-1`，名称 1..64、无控制
  字符、不区分大小写唯一（与图层/块名同口径）；
- 用户字符串是扁平字符串表（键 1..256、值 ≤8192、最多 256 条）；不透明用户数据
  最多 64 条、单条 base64 ≤8 MiB，`dataBase64` 缺失表示“只有类信息、没有可安全
  保留的字节”，**合法但不会被写回**，绝不补一段假字节。

### 3. 3dm sidecar 线协议（protocol 1 的加法记录）

新增两种 `type`（以及 header/object/done 的加法字段）：

```jsonc
// header（可选）
{"type":"header", …,
 "layers":[{…,"userStrings":{"discipline":"structure"}}],
 "userStrings":{"site":"r5"}}

// 块定义（定义内几何复用 object 行形状；嵌套实例只写 definitionId）
{"type":"block-definition","id":"<idef guid>","index":1,"name":"Widget",
 "description":"…","objectCount":2,"objects":[<object 行>,…],
 "skippedByKind":{…}}

// 组（成员是 3dm 对象 GUID）
{"type":"group","id":"<group guid>","index":1,"name":"Bracket",
 "memberCount":2,"memberIds":["<guid>","<guid>"]}

// object 行（可选）
{…,"userStrings":{"role":"marker"},
 "userData":[{"pluginId":"<uuid>","classId":"<uuid>","className":"…",
              "dataBase64":"…","archiveVersion":80}]}

// instance-reference（顶层或定义内嵌套）
{"type":"object","kind":"instance-reference","definitionId":"<idef guid>",
 "transform":[16 个数],"transformOrder":"row-major"}
```

开关：`--blocks` / `--groups` / `--user-data` 默认**全开**，
`--no-blocks` / `--no-groups` / `--no-user-data` 关闭；关闭后输出与 R4 一致。
Python 回退后端不输出块定义（它没有实现定义内几何导入）；Node 侧不得把“Python
后端没有块”当成“文件里没有块”。

`done.stats` 追加 `blockDefinitions` / `blockInstances` / `groups` /
`userStrings` / `userDataOpaque` / `userDataUnsupported` /
`blockDefinitionsFailed`。未输出成 object 行的对象（例如被跳过的 Brep）即使带
用户字符串/用户数据也不计入这些数，避免报告对不上。

### 4. 写回

- **wasm 路径**：`bio-3dm` 导出把 `groups`/`userStrings`/`selectionSets` 写进
  3dm；组表先建、对象属性后挂 group index；块定义内部几何的 userStrings 也写。
- **原生路径**：新增 `3dm-sidecar --write-doc <bio-arch.json> --out <file.3dm>`。
  支持 point/line/polyline/arc/ellipse/nurbs-curve/mesh + 块定义/实例 + 组 +
  图层/对象/文档用户字符串 + 未知类不透明用户数据；其它类型写 warning 跳过，
  **不伪造**。`selectionSets` 显式 N/A（summary.selectionSets 计数 + warning）。
- DWG 仍只读。

### 5. 明确 N/A

| 项 | 结论 | 原因 |
|---|---|---|
| 命名选择集 | 3dm **不存储** | OpenNURBS/rhino3dm 没有公开 API；导入永远空，导出 warning |
| 文档级 user data | 保留计数 + warning，不写 | `ONX_Model_UserData` 只暴露 `ON_3dmGoo` 原始字节，无安全类型化入口 |
| 已知类 user data | 跳过 + 聚合 warning | 只能通过插件自己的 Read/Write 解释；没有通用字节导出 |
| 未知类 user data | **opaque 往返** | `ON_UnknownUserData` 有 classId/applicationId/原始 buffer |
| 剪切/绕 X-Y 轴旋转/镜像的块实例 | 导入告警跳过 | 文档只表达平移 + 绕 Z 旋转 + 三轴缩放，不做近似 |
| 块实例显示/编辑、块属性编辑器、选择集 UI | R6 | 本批只做数据 |

## 后果

- 旧 v6 文档零改动可打开、保存；新增字段只在有内容时出现。
- 3dm 往返：块定义/实例保持实例语义（不展开），组/用户字符串/未知用户数据可
  往返；变换只支持文档可表达的相似变换。
- 大文件性能不退化：206 MiB 文件默认输出多约 160 KB（+11%），sidecar 4.2 s /
  RSS 429 MB，与 R4 的 4.35 s 在噪声内。
- 已知限制会出现在 `warnings` 与 `stats`，不会静默丢数据。
