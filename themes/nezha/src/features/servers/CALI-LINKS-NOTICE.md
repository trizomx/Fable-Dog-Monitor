# Cali-Lite 链路卡片来源

外观、卡片标记结构和曲线算法移植自 trizomx 的 Cali-Lite 0.20.108（`src/assets/services.css`、`src/assets/service-links.js`）。只调整了 React 数据绑定、作用域和主题切换选择器，不复制 Halo 页面或服务订阅逻辑。动态图直接移植自该版本的 `src/assets/homedash-loading-collapse.js`，保留加载波形、曲线渐显、插值和平移；Fable 仅增加模块包装、可按上报频率扩展的时间窗和暂停动画的控制。

原样式含对 [Nezha Dash 卡片中性边框、阴影和标题层级](https://github.com/hamster1963/nezha-dash/tree/5da4105f15077180071a2c473f00a2490c90ab47) 的参考（Apache-2.0，见主题现有 LICENSE）；本文档保留 Cali-Lite MIT 通知。

已展开曲线的尾点缓动参考 [Liveline 0.0.7](https://github.com/benjitaylor/liveline)（MIT，Copyright © 2025–2026 Benji Taylor）。仅借鉴尾点缓动与收敛判定，不引入完整绘图库。

MIT License

Copyright (c) 2026 trizomx
Copyright (c) 2025-2026 Benji Taylor (Liveline tail easing)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
