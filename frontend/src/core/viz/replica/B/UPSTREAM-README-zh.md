# B：JMBox 原版 Neo Trail

B 使用 [JMBox WebUI 原版 NeoRenderer](https://github.com/haveyouwantto/JMBox-webui/blob/6355b998e7c2182c1db8b0f81a99a5ffa6478dd5/src/main/ui/neo-renderer.js) 的 Neo Trail，不使用之前的仿制渲染器。固定提交 6355b998e7c2182c1db8b0f81a99a5ffa6478dd5（2026-10-30 UTC），[MIT 许可证](https://github.com/haveyouwantto/JMBox-webui/blob/6355b998e7c2182c1db8b0f81a99a5ffa6478dd5/LICENSE)，© 2024 haveyouwantto。

- vendor/neo-renderer.mjs：唯一源代码修改是首行相对导入路径。原版方块、光尾链接、相机、颗粒和色彩代码不变。
- vendor/waterfall-helpers.mjs：从同一提交的 src/main/ui/waterfall.js 原文抽取调色板、节拍线及依赖。无需 Three.js、PicoAudio、SF2，也未重新分发网站部署包。
- vendor/LICENSE-JMBox-WebUI.txt：上游许可证全文。
- create-renderer.mjs：FuFumidi 适配器，负责 MIDI 事件和节拍映射、Canvas 隔离、跳转和时间传递。默认角度 60°、普通弧线、贪心连接，与网站及固定提交默认相同。不声称部署站构建文件或作者视频的设置、MIDI 与此逐字节相同。

接口：createBRenderer(events, options)。MIDI 事件使用 start、duration、pitch、velocity（0–1）、channel；options 可传 duration、tempos、meter、ticksPerQuarter、ticksPerSecond、neoTrailTilt、neoTrailSingleArc、neoTrailLinkMode、neoLegacyPalette。调用 render(ctx,t,width,height) 绘制，seek(t) 丢弃瞬时状态。内部画布限制为 2560×1440 物理像素；连接/粒子画面仍按原版引擎计算。适配器不管理音频，也不联网。

用离线 Chromium 测过 45,204 音符的 56分30秒 MIDI；含前段、中段和高密度尾段，112 个 960×540 采样帧、拖动定位及双实例切换，无外部 HTTP 请求或页面异常。采样不等同整曲逐帧验证或 Windows 帧率保证。

原 Git blob（GitHub API 与本地 git hash-object 验证一致）：neo-renderer.js b07c79b57fc19562f16cbb0099644642affccd6e；waterfall.js 40214d6f64cac7a1ecf60641ab3d3ca3c597f68f；LICENSE afd739731ccd7cdbb75d9ceb28d5b5580830e14a。
