# @building-in-one/bio-plugin-pv-study

屋顶分布式光伏方案摘要插件（ADR-0108 M0），随 `@building-in-one/bio-bundle-pv` 基础包安装。

## 提供什么

- 右栏「方案摘要」面板：只读显示屋面数、阵列块数、组件数、直流容量（kWp）与组件面积（m²）；
- 「光伏」Ribbon 中的「方案摘要」命令；
- 消费 `pv.project.v1`，不直接 import 布置插件，也不自己重算摘要。

## 边界

M0 只显示布置摘要，没有气象、遮挡、发电量、损耗或报告。`pv.result.v1` 由 M1 的真正评估能力发布；本包不会在 M0 伪造结果。服务缺失或项目尚未载入时面板显示可读原因。
