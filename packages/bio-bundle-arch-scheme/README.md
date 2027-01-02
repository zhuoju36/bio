# @building-in-one/bio-bundle-arch-scheme

**建筑方案官方 Base Bundle**：三维 CAD + 三维视口薄插件 + AI 助手，供宿主
组合出 `arch-scheme` profile；`modeling` 是独立装配，层内容与它的 Base 层一致。

- `ARCH_SCHEME_BUNDLE`：清单的单一事实来源（`src/manifest.ts`）；
- `createArchSchemeBaseProfile()`：组合出 `BioProfile`；
- 根目录 `bundle.json`：对外分发形态，由 `src/manifest.test.ts` 与源码同源校验。

```ts
import { ARCH_SCHEME_BUNDLE, createArchSchemeBaseProfile } from '@building-in-one/bio-bundle-arch-scheme'
import { composeBundles } from '@building-in-one/bio-bundle'

const composition = composeBundles({ base: ARCH_SCHEME_BUNDLE })
console.log(composition.lock?.capabilities) // ['ai.chat', 'bio.command.dock', 'cad3d', 'viewport3d']
const profile = createArchSchemeBaseProfile()
```

这不是 UI 或安装器：插件业务代码仍各自归属，本包只提供装配数据。
完整规则见仓库 `docs/bundle.md`。

许可：MIT OR Apache-2.0。
