# Replica A · 镜头与落点精修（FuFumidi 7.0 适配）

- `orchestra.mjs`：A 包原样 renderer（无外部依赖，sha256 `fdf57b31cc8847cccb5f8e8bffdf6e5a669ff48756722765904ff59eb2e86459`），未改一字。
- `adapter.mjs`：FuFumidi 曲目文档 → A 输入映射 + 有状态宿主控制器。
- `index.mjs`：同时导出 adapter 与 A 原有全部导出。
- 测试：`frontend/tests/viz-replica-a.test.mjs`（`node --test frontend/tests/viz-replica-a.test.mjs`）。

## 导出 API（`adapter.mjs` / `index.mjs`）

```js
mapFuFumidiSong(source, options?)
//   source: FuFumidi song 文档（app.currentSong.song）或 currentSong 条目（{name, song}）
//   options: { title? }
//   → { title, duration, tempoMap:[{time,bpm}], tracks:[{index,name}], notes:[{start,duration,end,pitch,velocity,channel,track,isDrum,trackName,program?}] }

prepareFuFumidiSong(source, options?)
//   → A.prepareOrchestraSong() 的 prepared 对象（可复用给多帧/导出）

drawFuFumidiFrame(ctx, seconds, sourceOrPrepared, width, height, options?)
//   单帧渲染；seconds 是歌曲绝对秒。sourceOrPrepared 可为 song 文档或 prepared。

createFuFumidiVizA(target, options?) → controller
//   target: canvas / OffscreenCanvas / 2D ctx
//   options: { labels:'auto'|'all'|false|'off', layout:'auto'|'wide'|'portrait', focus:boolean,
//              terraces:boolean, useCurrentTransform:boolean, autoResize:boolean, dpr:number, resizeTarget:Element }
//   controller:
//     setSong(source) → 状态（映射 + prepare + 在最后时间点重绘；初始 0s）
//     seek(seconds) / renderAt(seconds) → A 的渲染摘要（时间可寻址、无帧间记忆）
//     resize(cssWidth, cssHeight, dpr?) → { width, height }（物理像素；非法尺寸返回 null）
//     getState(seconds?) → { time, beat, bpm, duration, noteCount, activeLanes, actors }
//     getMappedSong() → 当前映射结果（调试用）
//     destroy() → 断开 resize 监听 + 释放；之后各方法返回 null / 不动作
//     canvas → 目标 canvas 只读引用
```

## 映射约定

- **时间**：音符 `start/end` 是 tick；优先用 `song.baseSec(tick)` 得秒（与 player 同一时间轴）；缺失时按 `tpb + tempoMap[].tick/us` 积分（SMPTE 走 `fps*ticksPerFrame`）。不把 tick 当秒。
- **tempoMap**：FuFumidi `{tick, us, sec}` → `{time: baseSec(tick), bpm: 60e6/us}`；A 的 `bt(prepared, t)` 积分得到四分音符拍数（`tick/tpb`）。
- **力度**：FuFumidi `vel` 是 MIDI 0–127，适配层统一 `clamp(vel,0,127)/127` 给 A。`vel=1` 不会被 A 误当成满力度。
- **音高**：`note.midi` → `pitch`（四舍五入夹到 0–127）。
- **轨道/通道**：`track` = 轨数组下标；`channel` = note.ch ?? track.ch（0–15）；`isDrum` = channel 9 / note.isDrum / 轨标记。
- **乐器**：优先 `song.chanStateAt(channel, startTick).program`（含中途 program change，跨轨通道状态），否则 `track.program`。A 用 program 选 10 类声部并把标签定为 GM 乐器名；鼓走鼓件名（底鼓/军鼓/踩镲…）；无 program 时可用轨名/通道名。
- **duration**：优先 `song.totalSec`（播放器/导出的总时长），否则最后音符结束时刻；A 内部至少 0.05s。
- **过滤**：无效、负起点、`end <= start`、`vel <= 0` 的音符跳过（与 A 的输入过滤规则一致）。
- **空曲**：`notes=[]`，A 仍可绘制 HUD/空舞台；`prepared.duration` 至少 0.05s。
- 不传 `lane`，不使用 A 的 `preset:'mountain-king*'`：通用曲目一律走 A 的 custom 模式（无内置指挥、通用 HUD、10 类声部）。

## 推荐宿主接入点

1. **ViewViz.vue**：新增一个可视化页签（mode `'orchestra'` / `'a'`）→ 同页面挂 `<canvas>`；创建时
   `viz = createFuFumidiVizA(canvas, { labels:'auto', autoResize:true, dpr:Math.min(devicePixelRatio||1,2) })`；
   `watch(currentSong, () => viz.setSong(currentSong.value?.song))`；rAF 里 `viz.seek(player.currentSec())`
   （A 要**秒**：`player.currentSec()` 或 `song.baseSec(player.currentTick())`；现有 `drawRoll` 里传的是 tick，不要混用）。
   离开页面/切走模式时 `viz.destroy()`（KeepAlive deactivated 时至少停 rAF）。
2. **ViewConvert.vue 视频导出**：在 `drawOne`（或 `drawVideoFrame` 的 `mode === 'waterfall'` 分支）
   用 `drawFuFumidiFrame(ctx, startSec + tSec, prepared, W, H, options)`；或先
   `prepared = prepareFuFumidiSong(song)` 一次，再每帧 `drawOrchestra(ctx, startSec + tSec, prepared, W, H, options)`。
   注意导出时 `tSec` 是相对区间起点，A 需要**绝对秒**（`startSec + tSec`）；若外层已有 `ctx.scale(ds,ds)`，
   传 `useCurrentTransform:true`（否则 A 会 `setTransform(1,0,0,1,0,0)` 重置宿主缩放）。
   视频导出推荐 `autoResize:false`（直接用 `drawFuFumidiFrame` / `drawOrchestra` 每帧设 W,H，不依赖 DOM）。
3. **UI 选项**：A 支持 `labels:'auto'|'all'|false`、`layout:'auto'|'wide'|'portrait'`、`focus:false`（固定旧相机）。
   视频导出可传 `labels:false` 做无字版。

## 已知限制 / 注意

- A 是**浅色画布**（BG `#e9e8e0`），自带 HUD/标题/4 段进度与通用尾卡；与现有深色主题、背景设置、后处理泛光不是一套。
  当前未接入 stores/vizbg（背景/主题/水印）与 `drawVizWaterfallPost` 后处理链。
- 通用（custom）曲目没有内置的指挥与「山魔王」章节故事；尾部约 3.75s 会按 A 的规则淡入通用尾卡。
- 不读取静音/独奏轨（`tr.muted`）状态；A 会渲染全部传入音符。若需要静音过滤，宿主可先拷贝曲目只保留未静音轨再 setSong。
- 不传 `beats` 覆盖；变速由 tempoMap 积分。A 的横向间距按四分音符拍（bpm 的 beat），不按拍号小节。
- A 的 `song.tracks` 仅用于标签回退；声部族由 program/通道/鼓旗标决定，属于 A 的排版策略（不删音符、不改音频）。
- `autoResize` 读取目标元素 `getBoundingClientRect()`（或 `clientWidth/clientHeight`）× dpr；默认 dpr 上限 2。
  元素隐藏（0×0）时不 resize；导出/离屏场景建议 `autoResize:false` 并显式 `resize(w,h,dpr)`。
- A renderer 不保证所有音符都有独立方块（极短/同声部重叠共享支撑面）；这是 A 自带策略。
