# Replica B · JMBox Neo Trail（FuFumidi 7.0 可视化整合）

把 B 源包里的 **JMBox WebUI 原版 Neo Trail** 完整纳入 FuFumidi：保留原渲染器、粒子、
光尾连接、相机、色彩与许可证，只在外围加 FuFumidi 的 song → events 适配。

## 来源与许可证

- 上游：[JMBox WebUI](https://github.com/haveyouwantto/JMBox-webui)，固定提交
  `6355b998e7c2182c1db8b0f81a99a5ffa6478dd5`，MIT，© 2024 haveyouwantto。
- `vendor/LICENSE-JMBox-WebUI.txt`：上游 MIT 许可证全文，未改。
- `vendor/neo-renderer.mjs`：来自 B 源包 `jmbox/vendor/neo-renderer.mjs`；相比上游
  `src/main/ui/neo-renderer.js` 唯一修改是首行相对导入路径。**本仓库未再修改**。
- `vendor/waterfall-helpers.mjs`：来自同一提交 `src/main/ui/waterfall.js` 的调色板 /
  节拍线依赖抽取（B 源包原样）。**本仓库未再修改**。
- `UPSTREAM-README-zh.md`：B 源包 `jmbox/README-zh.md` 原文。

固定副本校验值（sha256，测试里钉住）：

| 文件 | sha256 |
|---|---|
| `vendor/neo-renderer.mjs` | `b521bbb1e7b072e8f53955a6e64be723048423a203ed6ead0ae1d7041a422189` |
| `vendor/waterfall-helpers.mjs` | `bfcf0f9beca3511bab49996bb65cfe0d4da5e01d3b2dd7bdd21a4ba052164614` |
| `vendor/LICENSE-JMBox-WebUI.txt` | `2568c0d0309a7cc59dc777be6d380f704fdc52dfbebf507ff678037cea7fa4bc` |

上游 README 记录的原始 Git blob：neo-renderer.js `b07c79b57fc19562f16cbb0099644642affccd6e`、
waterfall.js `40214d6f64cac7a1ecf60641ab3d3ca3c597f68f`、LICENSE
`afd739731ccd7cdbb75d9ceb28d5b5580830e14a`（本包 LICENSE 与之逐字节一致）。

## 文件

- `create-renderer.mjs`：FuFumidi 适配器。`createBRenderer(events, options)`（源包同名 API）
  + `createSongRenderer(song, options)` / `createBRendererFromSong`（直接接 FuFumidi song）。
- `from-song.mjs`：FuFumidi song 字段 → B events / tempo / meter / options 的纯映射。
- `index.js`：统一出口（`index.mjs` 是与 A 包一致的别名出口）。
- `vendor/*`：原版渲染器与许可证（未改）。

## 导出 API

```js
import {
  createSongRenderer, createBRenderer, createBRendererFromSong,
  mapSongToB, unwrapSong, songToBEvents, songToBRenderOptions,
  songTempoTrack, songMeterTrack, tickToSeconds, toJMBoxMidi,
  logicalWidth, logicalHeight, upstreamCommit,
} from './replica/B/index.js';
```

- `mapSongToB(song, options = {})` → `{ events, options }`，可直接 `createBRenderer(events, options)`。
  `song` 可为 FuFumidi song 文档，或 `app.currentSong` 条目 `{ name, song }`（经 `unwrapSong`，与 A 包一致）。
- `createSongRenderer(song, options = {})` → renderer（内部即 `createBRenderer(mapSongToB(...))`，同样接受 wrapper）。
- Renderer（冻结对象）：`width`（1280）、`height`（720）、`duration`（秒）、
  `getStats()` → `{ duration, notes, engine: 'JMBox Neo Trail', upstreamCommit }`、
  `render(ctx, t, width = 1280, height = 720)`、`seek(t)`、`dispose()`。
- `options` 透传 B 渲染设置：`neoTrailTilt`（默认 60，上游 clamp 34–86）、
  `neoTrailLinkMode`（`'greedy'` 默认 / `'lookahead'`）、`neoTrailSingleArc`（默认 false）、
  `neoLegacyPalette`、`showBarLines`、`maxNoteDuration`、`fixedDeltaTime`、`duration`；
  节奏字段（`tempos` / `meter` / `ticksPerQuarter` / SMPTE 的 `ticksPerSecond`）由 song 生成。
- `toJMBoxMidi(events, options)` 保持 B 源包语义：events 用秒 + `velocity` 0..1（也兼容 `t/end/duration` 别名）。

## FuFumidi song → B 映射（字段来源已核对 `frontend/src/core/midi.js`）

`parseMidi` / `buildSong` 产生的 song 结构：

| song 字段 | 来源 / 单位 | B 侧 |
|---|---|---|
| `notes[].start`、`notes[].end` | 解析出的 tick（不是秒） | `start`、`end`（秒）经 `song.baseSec(tick)` 换算，含变速与 SMPTE；`duration = end - start` |
| `notes[].midi` | 0–127 整数 | `pitch`（非整数或越界丢弃） |
| `notes[].vel` | **MIDI 1–127**（见 `parseMidi` 写入 note-on 字节；`encodeMidi` 按 1–127 clamp，缺省 100） | `midiVelocity = clamp(round(vel), 1, 127)`，`velocity = midiVelocity / 127`（0–1）；缺省按 100 → 100/127 |
| `notes[].ch` → `track.ch` → 0 | 逐音符 MIDI 通道，轨级兜底 | `channel`（0–15）；`isDrum = channel === 9` |
| `tracks[].index`（兜底数组下标） | 原始 MIDI 轨序号 | `track` |
| 数组下标 `ti` | `song.tracks` 顺序 | `trackIndex` |
| `tracks[].name` | 轨名 | `trackName` |
| `song.tpb` | 每四分音符 tick 数 | `ticksPerQuarter`（缺省 480） |
| `song.tempoMap[{tick, us, sec}]` | 微秒/四分音符 + 秒 | `tempos[{tick, time, bpm}]`，`bpm = 60e6/us`，`time = sec`（B 的 `tempoTrack` 期望 `time`，直接传原表会失败） |
| `song.sigMap[{tick, num, den}]` | 拍号（已展开的二进制分母，如 8） | `meter[{tick, numerator, denominator}]` |
| `song.smpte` | `{fps, ticksPerFrame}` | `ticksPerSecond = fps * ticksPerFrame`，适配器据此关小节线（B 的拍号线依赖 PPQ 时间表） |
| `song.totalSec` | 曲长（秒） | `duration`；缺失时用最后事件 + 0.65 s（或调用方显式 `options.duration`） |

事件同时带 `track/trackIndex/trackName/isDrum/midiVelocity` 元数据供宿主使用。
B 只用 `channel` 决定配色与光尾分组，轨道字段不改变 B 的绘制。

非法音符（非有限 tick、负起点秒、非整数/越界音高）与源包 `toJMBoxMidi` 一样跳过；
`end < start` 按 `end = start` 处理（B 渲染器最少 0.04s）。空曲/无轨返回空 events，不抛错。

## 生命周期

- **首帧**：构造时 `neo.resize()` 建立内部画布布局，`setMidiData(data)` 装载 score；
  第一次 `render` 无论 t=0 或中途秒数都会直接画一帧并 `drawImage` 到宿主 ctx，不依赖音频。
- **resize**：每次 `render(ctx, t, width, height)` 用「逻辑 CSS 宽高 × dpr」重算，
  变化时调用上游 `neo.resize()`（上游读取本适配器提供的 `getBoundingClientRect`）。
  内部物理像素上限 2560×1440（dpr 上限 2），通过 `ctx.drawImage(canvas,0,0,width,height)` 映射到目标。
  宿主只改 canvas CSS 尺寸、在下一帧把新 `width/height` 传入即可；不要传物理像素。
- **seek**：`seek(t)` 清空 `particles` / `energy`、重置模式布局（Trail 相机）并 `_resync(t)`；
  它不立即宿主绘制，**之后调用 `render(ctx,t,w,h)` 出帧**。渲染时若时间回退 >1ms 或跳进 >0.45s，
  也会自动走同一个 seek 路径。
- **dispose**：幂等；调用上游 `dispose()` 清状态，之后 `render` / `seek` 均为空操作，`getStats()` 仍可读。

## 主线程接入建议

1. **ViewViz.vue**：将 B 作为一个可视化引擎选项（例如 `engine: 'replica-b'`）。切歌或换曲时
   `old.dispose()` 后 `createSongRenderer(song, { neoTrailTilt: 60, ... })`，可用 `WeakMap<song, renderer>` 缓存；
   离开页面 / 卸载时 dispose。
2. 实时时钟用秒：`const sec = player.currentSec()`（或 `song.baseSec(player.currentTick())`），
   直接把 `sec` 传给 `render(ctx, sec, cssW, cssH)`。播放器循环/拖动时若时间跳变，适配器会自动 seek；
   手动 `seek(sec)` 后仍需由 rAF 调一次 `render`。B 绘制自己的整幅背景，不要叠加现有 `paintVizBg`
   或复用 `drawVizWaterfallPost` 的图元；现有的频谱 / 波形 / 和弦卡片可以保持独立。
3. **ViewConvert.vue**：导出侧已有相对起点秒 `tSec`（当前链路从 0 开始），直接传给 B；
   每段导出的第一帧前 `renderer.seek(0)`（并 `dispose` 上一次）。在 `ctx.scale(ds, ds)` 的逻辑坐标下传
   `W / ds` 与 `VIZ_REF_H`（与现有瀑布导出同尺度的逻辑宽高）。B 不依赖音频缓冲。
   导出建议传 `fixedDeltaTime: 1 / fps`，避免逐帧快跑时粒子/相机的 `performance.now()` 步长不稳定。
4. B 自己会铺背景并覆盖整个宿主画布；若要和现有 UI 背景叠放，由宿主用裁剪或过渡处理。
   `seek` 不触发宿主重绘，务必在下一帧调 `render`。

## 已知限制

- **B 原版限制，未改**：配色与光尾连接按 MIDI `channel` 分组；不同轨若共用同一通道会共用颜色/连接。
  轨道信息只在事件元数据里保留。
- 渲染器内部缓冲最多 2560×1440 物理像素，4K 导出或高 dpr 时由宿主缩放，清晰度不等同于原生分辨率。
- 上游 `renderFrame` 的粒子/相机 delta 默认取 `performance.now()` 的真实间隔，且多处 `Math.random()`
  （星点、粒子等）；**逐帧离线导出无法保证两次运行逐像素一致**。传 `fixedDeltaTime: 1/fps` 只能稳住
  delta 量纲，不能消除随机性；需要确定性导出时请在接入层知悉这一点。
- `seek` 重置 Trail 相机会回到初始中心再逐渐收敛（上游 `layout` 语义）；不会改变音符时间。
- 没有 tempoMap 的 song 只能按默认 120 BPM 画小节线（音符秒数若来自 `baseSec` 仍准确）；SMPTE 曲目关闭小节线。
- 未复制源包 `shared/midi.mjs` / `preview-audio.mjs`：FuFumidi 用自己的 `core/midi.js` 解析与音频；
  本包不联网、不管理音频。

## 测试

在仓库根目录运行：

```bash
node --test frontend/tests/viz-replica-b.test.mjs
```

测试用 Node 内置 test runner + 轻量 Canvas2D/DOM mock：校验 vendor 校验值与许可证、真实
`encodeMidi → parseMidi → buildSong` 曲目与手工曲目的字段映射（秒/变速/多轨/鼓通道）、
SMPTE、空曲、`createBRenderer` 直连接口、首帧/seek/resize/dispose 以及高 dpr 缓冲上限。

