# @building-in-one/bio-solar

BiO 太阳几何与遮挡的纯计算库（ADR-0108 M0），从日照插件下沉而来：

- 太阳位置与轨迹；
- 时间窗采样；
- 三角面 BVH 与射线求交；
- 累计日照分钟数。

本包不依赖 DOM、three 或插件实现，浏览器、Worker 与 Node 测试使用同一份公式。日照插件只保留界面、场景 provider 与结果展示。
