# R5：3dm 数据级兼容（块/实例、组、用户字符串、不透明用户数据）

> 状态：**完成（数据级）**；块实例显示/编辑 UI 留 R6。
> 关联：[ADR-0062](../../adr/0062-r5-3dm-blocks-groups-userdata.md)、
> [ADR-0061](../../adr/0061-typed-curve-storage.md)、[P251](p251-block-edit.md)。
> 验收命令与数字都在本文；真实文件是
> `/home/zhuoju36/software-automation/bio-workspaces/221125_Export 3D Model.3dm`
> （206 MiB，本机路径，不入库）。

## 1. 本批做了什么

| 层 | 内容 |
|---|---|
| `bio-geo` | 加法字段：`groups`、`selectionSets`、对象/图层/文档 `userStrings`、`userData`（opaque）、块定义 `description`；校验/克隆/序列化/旧文档兼容 |
| `tools/3dm-sidecar` | 读 `ON_InstanceDefinition` / `ON_InstanceRef` / `ON_Group` / `ON_UserStringList` / `ON_UserData` / document user text；NDJSON 加法记录；`--write-doc` 写回 |
| `bio-3dm-native` | 新记录解析 → 块定义/实例、组、用户字符串/opaque 用户数据；`--no-*` 开关；stats 计数；不展开实例 |
| `bio-3dm`（wasm） | 组、对象/图层/文档用户字符串导入导出；块保持既有 P251 映射 |
| 测试 | C++ 读/写集成 8 项、wasm 往返 3 项、native 映射 2 项、`bio-geo` 7 项；既有 sidecar 22 + 3 项全绿 |

## 2. 数据契约（摘要）

完整字段见 ADR-0062。要点：

- 文档仍 **v6**；新字段全部可选，旧文档 `undefined`，保存不凭空加键。
- 块沿用 P237 对象模型：`block-definition.objects` 是局部几何、
  `block-instance.definitionId` 是实例语义；**没有**另加顶层 `blocks[]`。
- 组/选择集成员是文档对象 id；块定义不能当成员；`grp-N`/`sel-N`。
- 用户字符串是扁平 `Record<string,string>`；`userData` 只有未知类带
  `dataBase64`，已知类只有类信息（不写回、不伪造）。
- 3dm 不存储命名选择集：导入恒空、导出 warning N/A。

NDJSON 加法（protocol 1）：

```jsonc
{"type":"block-definition","id":"<idef guid>","name":"Widget","description":"…",
 "objectCount":2,"objects":[<object 行>],"skippedByKind":{}}
{"type":"group","id":"<guid>","name":"Bracket","memberCount":2,"memberIds":["<guid>",…]}
// header/object 可选 userStrings/userData；instance-reference 行带 definitionId +
// transform（16 个数，transformOrder=row-major）
```

## 3. 真实文件统计（207 MiB / 32,158 对象）

命令：`3dm-sidecar "221125_Export 3D Model.3dm"`（默认不开 `--breps`）。

| 指标 | 数字 |
|---|---|
| 文件 | 216,050,631 B（206 MiB） |
| 对象表 | 32,158 |
| 可导入对象 | 1,602（+332 Extrusion 落成 664 个文档对象） |
| **块定义 / 块实例** | **0 / 0**（该文件没有块） |
| **组** | **485**（成员映射到文档对象；无悬空） |
| 图层 | 67；图层用户字符串 0 |
| 对象/文档用户字符串 | 0（默认模式下可导入对象没有用户字符串） |
| 用户数据（opaque） | 0（默认模式；见下） |
| 跳过 | Brep 30,552、PolyCurve 4、InstanceDefinitionObject 0 |
| sidecar 耗时 / RSS | 4.2 s / 429 MB |
| NDJSON 体积 | 1,663,678 B（R4 约 1,498,673 B，+165,005 B / +11%） |
| 文档对象 | 1,934（1,602 + 332 个轮廓曲线→extrude-surface 的第二个对象） |

**用户数据在 Brep 上**（默认模式跳过 Brep，所以不进入文档）：用
`--breps --breps-limit 400` 采样，400 个 Brep 中有 11 条未知类 opaque
（base64 保留）、5 条已知类 `ON_ThickeningUserData`（无法安全序列化，告警跳过），
另有 54 条对象用户字符串；全文件 sidecar 计数为 **51 条 opaque + 5 条已知类**。
文档级 user data 4 条，`ONX_Model_UserData` 只有原始 goo，明确不写。

结论：大文件性能没有实质退化（4.2 s vs R4 4.35 s，RSS 相同），输出多 11%
是因为加了 485 条组记录。

## 4. 往返数字

### 4.1 C++ sidecar：`--write-doc` → 再读

夹具：2 个块定义（Widget：line+arc；Assembly：嵌套 Widget 实例）、顶层 Assembly
实例（平移 x=10）、嵌套实例（x=2）、1 个组（2 成员）、对象/图层/文档用户字符串、
1 条未知类 opaque 用户数据、1 个选择集。

| 项 | 写出 summary | 重读 |
|---|---|---|
| 块定义 | 2 | 2（Widget 2 对象 / Assembly 1 嵌套实例） |
| 块实例 | 2 | 2（顶层 1 + 嵌套 1） |
| 组 | 1 | 1（2 成员） |
| 用户字符串 | 6 | 6（块定义 category + 块内 edge/hole + 对象） |
| 图层/文档用户字符串 | 1 / 1 | 1 / 1 |
| opaque 用户数据 | 1 | 1（pluginId/classId/base64 原样） |
| 选择集 | 1（N/A warning） | 0（3dm 不存储） |
| 几何对象 | point/line/polyline 等 | 类型/坐标/图层一致 |

### 4.2 wasm：导入 → 导出 → 重导入（同结构夹具）

| 项 | 导入 | 导出→重导入 |
|---|---|---|
| 块定义 | 2 | 2 |
| 顶层块实例 | 1（嵌套 1） | 1（嵌套 1，definitionId 指向 Widget） |
| 组 | 1（2 成员） | 1（2 成员） |
| 顶层对象用户字符串 | 3 | 3 |
| 块定义用户字符串 | 1 | 1 |
| 块内对象用户字符串 | 2（edge/hole） | 2 |
| 图层/文档用户字符串 | 1 / 1 | 1 / 1 |
| 变换 | insert [10,0,0] / [2,0,0] | 同 |

## 5. 测试

```bash
# C++ 构建
cmake --build tools/3dm-sidecar/build/cmake --target 3dm-sidecar -j8
# sidecar 既有 + R5
bash tools/3dm-sidecar/test/write-brep.sh     # 22 项
bash tools/3dm-sidecar/test/typed-curves.sh   # 3 项
bash tools/3dm-sidecar/test/r5-blocks.sh      # 8 项（读/开关/write-doc/opaque）

# TypeScript
./node_modules/.bin/tsc -b
./node_modules/.bin/tsc --noEmit -p packages/bio-geo/tsconfig.test.json
./node_modules/.bin/tsc --noEmit -p packages/bio-3dm/tsconfig.test.json
./node_modules/.bin/tsc --noEmit -p packages/bio-3dm-native/tsconfig.test.json
node --test packages/bio-geo/src/*.test.ts          # 144 pass
node --test packages/bio-3dm/src/*.test.ts          # 30 pass
node --test packages/bio-geo-model/src/*.test.ts    # 97 pass（含删对象级联摘组）
node --test packages/bio-3dm-native/src/import.test.ts \
  packages/bio-3dm-native/src/native-sidecar.test.ts \
  packages/bio-3dm-native/src/export.test.ts \
  packages/bio-3dm-native/src/r5.test.ts            # 52 pass
```

已知：`native.integration.test.ts` 的“wasm vs 原生类型计数”在本工作区基线就
不一致（wasm 把 AddArc/AddCircle 读成 `nurbs-curve`，原生 sidecar 读成
`arc`）；这是 R2/R3 之前的基线问题，R5 未改曲线分类，故未动。

## 6. 限制（主动声明）

1. 3dm 选择集：无公开存储 API，导入空、导出 N/A。
2. 文档级/已知类 user data：不能安全转字节，明确跳过并告警；只有未知类 opaque
   往返。
3. 块实例只支持文档可表达的相似变换；剪切/绕 X-Y 轴旋转/镜像导入时告警跳过。
4. `--write-doc` 只覆盖点/线/折线/圆弧/椭圆/NURBS/网格 + 块/组/用户数据；曲面、
   B-Rep 仍走 `--write-brep-json`，其它类型 warning 跳过。
5. 块实例的显示/编辑、块属性编辑器、选择集 UI 属于 R6。
