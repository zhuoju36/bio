# @building-in-one/bio-bundle

bundle 组合契约：**清单校验 + base/addon 组合 + 确定性 lock**（P230 第一步）。

- 不解析文件系统、不联网、不安装、不做 UI——安装器是后续独立一层；
- 组合产物仍是 bio-core 的 `BioProfile`，只拼接层，不引入第二套条目模型；
- 官方与第三方 bundle 走完全相同的规则：`publisher.official` 只进展示/信任元数据，
  不参与排序、不授予权限、不自动允许覆盖。

```ts
import { composeBundles, validateBioBundle } from '@building-in-one/bio-bundle'

const composition = composeBundles({ base, addons, bioVersion: '0.1.0' })
if (!composition.ok) {
  // diagnostics 是中文可读问题；失败时 profile/lock 均为 null（全有或全无）
  for (const diagnostic of composition.diagnostics) console.error(diagnostic.message)
}
```

完整规则见仓库 `docs/bundle.md`。

## 测试

```bash
node --test src/*.test.ts
```

许可：MIT OR Apache-2.0。
