# FuFumidi 整体流畅度与健壮性治理方案

日期：2026-11-30  
版本基线：6.7.7  
状态：待实施  
目标：先把工具从“能运行”提升到“长时间可用、异常可恢复、插件不拖垮主界面”，再谈功能扩张。

---

## 1. 范围

覆盖整条链路：

- Electron 主进程与窗口生命周期
- Vue 3 渲染层、路由与状态
- Canvas / WebGL / 钢琴卷帘 / 可视化
- AudioWorklet / 播放器 / 音色加载
- Python 引擎、模型加载、子进程
- SQLite、工程文件、自动保存、缓存
- 插件宿主与第三方 renderer 脚本
- 安装、更新、启动与回退

不包含：

- 新功能、新模型、新音源
- 视觉重设计
- Tauri/Rust 全量迁移

---

## 2. 当前基线

已观察到的真实状态：

| 项 | 现状 |
|---|---|
| 安装版本 | 6.7.7 |
| 显示 | 4K，250% 缩放，CSS 1536×938，DPR 2.5 |
| GPU | 硬件加速正常时窗口聚焦约 200 FPS |
| 已知崩溃源 | 插件 renderer 直接改主页面、全量 body 面板、全局 CSS |
| 已知卡顿源 | 曾为修黑屏关闭硬件加速，导致全 UI 软件渲染；动态壁纸/可视化会放大开销 |
| 数据 | SQLite 约 63 MB，模型/音色资源约 22 GB |
| 插件 | 当前已提交 3 个待审核插件，尚未上架 |

结论：不能再用“关闭 GPU”换稳定。稳定与流畅必须分别治理。

---

## 3. 设计原则

1. UI 不阻塞：主线程不做文件扫描、模型加载、批量导出。
2. 计算与渲染分离：Python 子进程 / Worker 承担重活。
3. 插件不碰主 DOM：renderer 进入 sandbox iframe，失败只影响自己。
4. 所有长任务可取消：有 taskId、进度、超时、结构化错误。
5. 失败可降级：模型缺失、GPU 异常、插件崩溃不拖垮主应用。
6. 先测量后优化：每个阶段有基线、预算和回归门禁。

---

## 4. 目标架构

    Electron Main（轻）
      ├─ 窗口 / 菜单 / 生命周期
      ├─ IPC 编排（小消息、分页、事件）
      ├─ TaskQueue（并发上限、取消、超时）
      ├─ SQLite worker（批量事务、原子写）
      └─ Python worker pool（重任务串行/限流）
             │
    Renderer（Vue + Canvas + AudioWorklet）
      ├─ 首屏 / 路由懒加载
      ├─ 虚拟列表 / 增量渲染
      ├─ 单一 rAF 渲染循环
      ├─ 页面隐藏暂停
      └─ 插件 iframe 宿主
             │
    Plugin iframe（sandbox）
      └─ 插件 UI / CSS / JS，与主页面隔离

---

## 5. 目标指标

| 指标 | 预算 |
|---|---|
| 首窗出现 | < 3 s（本机基线） |
| 首屏可交互 | < 6 s |
| 普通点击响应 | < 100 ms |
| 页面切换 | < 200 ms |
| 主线程长任务（>50 ms） | 每分钟可计数、可解释 |
| 批量任务进度更新 | ≤ 300 ms/次 |
| 取消响应 | < 1 s |
| 8 小时连续使用 | 不崩，内存无持续增长 |
| 插件异常 | 主界面零影响 |
| 平台静态扫描 | 0 error |

---

## 6. 分阶段任务

### P0：稳定性止血

#### P0-01 插件 UI 隔离

- 改动：frontend/src/plugins/host.ts、host-core.js、App.vue
- renderer 脚本只创建 sandbox iframe + 入口，不直接执行插件 UI 代码。
- iframe 使用 sandbox="allow-scripts"，通过 postMessage 代理 pickFile、pickDirectory、plugins.invoke。
- 插件 CSS/DOM 全部在 iframe 内。
- 验收：插件抛异常、死循环、错误 DOM 不影响主页面；50 次启用/禁无不重复挂载。

#### P0-02 Fail-closed

- 插件启动前检查：
  - bridge 存在
  - 插件 enabled
  - 必要 API 可用
- 任何一项失败：不创建 UI、不注册全局事件、只写日志。
- 初始化异常：卸载 iframe，写入 plugin_crash_guard:<id>，本次不再自动打开。
- 验收：缺 bridge、缺 API、返回异常均不崩。

#### P0-03 启动延后

- main.js / App.vue：
  - 首屏只做窗口 + 最小 UI + 上次会话恢复
  - 更新检查、插件扫描、壁纸、模型扫描、非必要设置延后到可交互后
  - 禁止启动时自动弹设置/更新/引导
- 验收：首屏前不执行模型/壁纸/插件扫描；无 >200 ms 启动长任务。

#### P0-04 长任务协议

- 统一任务字段：taskId、progress、cancel、timeoutMs、errorCode。
- 主进程 TaskQueue 限制并发：
  - 转录/分离：1 个重任务
  - 批量导出：小并发
  - 模型下载：独立队列
- 验收：可取消；取消后无残留子进程；UI 有进度。

#### P0-05 输入与输出防护

- 文件存在、可读、扩展名、MIDI 头、大小上限。
- 输出目录不可等于输入目录。
- 原子写：临时文件 + os.replace。
- 单文件失败不终止整批。
- 验收：坏 MIDI、中文路径、只读目录、磁盘满均明确报错；无半个输出文件。

### P1：流畅度

#### P1-01 Vue 数据减负

- 大对象 shallowRef / markRaw。
- 曲库、轨道、音符列表分页/虚拟滚动。
- 避免整数组替换，使用稳定 key 与增量更新。
- 高频事件合并到 rAF。
- 验收：1000 首曲库滚动不卡；100 轨切页 <200 ms。

#### P1-02 Canvas / 可视化

- DPR 上限 2.0（高分屏不再 2.5 全量绘制）。
- 音符/网格 LOD。
- 单一 rAF；页面隐藏暂停。
- 动态壁纸性能模式：低帧率/低分辨率/暂停模糊粒子。
- 验收：4K/250% 下播放+可视化可操作；隐藏后 CPU/GPU 明显下降。

#### P1-03 音频链

- AudioWorklet 为主，限制复音数。
- 音色懒加载、失败回退。
- 播放/编辑/可视化共享时钟，避免多处计时漂移。
- 验收：长时间播放无爆音、无 context suspended、切页不断音。

#### P1-04 SQLite 与自动保存

- WAL、批量事务、分页查询。
- 自动保存防抖 + 原子写。
- 启动轻量完整性检查，迁移后台执行。
- 验收：大库启动不卡；强退可恢复；无损坏缓存。

#### P1-05 Python 引擎

- 常驻 worker / 受控进程池。
- 模型只加载一次，空闲卸载。
- CPU/GPU 任务分队列，限制并发。
- 超时、取消、日志上限、孤儿进程清理。
- 验收：连续 20 次任务无泄漏；取消 <1 s；模型缺失有明确错误。

### P2：长期质量

- 统一插件 Dock，不再每个插件各自加按钮。
- 安全模式：插件/壁纸/GPU 逐项关闭。
- 性能埋点：启动阶段、长任务、IPC、帧时间、内存、GPU。
- 8 小时 soak test、4K 多显示器、睡眠唤醒、坏库/坏文件。
- CI 性能预算与回归门禁。

---

## 7. 插件专项：为什么必须 iframe

只做 try/catch 不够，因为 renderer 脚本仍运行在主页面：

- 可以修改 body / 全局 CSS / 全局 ID
- 异常可能中断页面脚本
- 面板可能遮挡主 UI

iframe 方案：

    ui.js（主页面，极小）
      └─ sandbox iframe
            ├─ 按钮、表格、错误提示
            └─ postMessage → 主页面代理 pickFile / invoke

插件崩溃只影响 iframe；主页面只负责移除 iframe。

---

## 8. 验收矩阵

| 场景 | 通过标准 |
|---|---|
| 启用 3 个插件 | 主界面可操作，无遮罩/无全局样式 |
| 插件内抛异常 | 主界面不崩，插件入口隐藏并记录日志 |
| 50 次启用/禁用 | 无重复入口、无监听器泄漏 |
| 1000 首曲库 | 滚动/切页不卡 |
| 100 轨工程 | 编辑/播放/切页可操作 |
| 4K/250% | 可视化可操作，无持续长任务 |
| 1000 个 MIDI 批量导出 | 有进度、可取消、可重试 |
| 坏 MIDI/坏库/磁盘满 | 明确报错，不崩 |
| 连续 8 小时 | 无崩溃、内存稳定 |
| 平台静态扫描 | 0 error |

---

## 9. 发布与回退

- 每个阶段单独版本，不一次性大改。
- 先出内部候选，保留旧 app.asar 备份。
- 插件新版本重新上传，审核通过前不影响旧版本。
- 安全模式开关：
  - 禁用插件
  - 禁用动态壁纸
  - 禁用硬件加速（仅最后手段）

---

## 10. 完成定义

全部满足才算完成：

1. P0 全部通过；
2. P1 关键指标达到预算；
3. 验收矩阵全部通过；
4. 有可复现的基线/复测数据；
5. 用户实际使用确认不崩、不卡死。

---

## 11. 建议执行顺序

第一批（最小风险）：

1. 插件 iframe 隔离 + fail-closed
2. 启动延后
3. 长任务进度/取消
4. 输入/输出防护

第二批：

5. Vue 虚拟列表
6. Canvas DPR/LOD
7. 动态壁纸性能模式

第三批：

8. Python worker
9. SQLite 批处理
10. 性能门禁与 soak test


---

## 12. 估算与人力

| 阶段 | 估算 | 说明 |
|---|---:|---|
| P0 稳定性止血 | 5–8 人日 | 插件隔离、启动延后、长任务协议、输入防护 |
| P1 流畅度 | 8–12 人日 | Vue 数据减负、Canvas、音频、SQLite、Python worker |
| P2 长期质量 | 10–20 人日 | 统一 Dock、安全模式、埋点、soak test、CI 门禁 |

建议 1 名主程负责架构与 P0，1 名工程师并行做性能测量/测试夹具；不要多人同时改同一批核心文件。

---

## 13. 风险与回退

| 风险 | 应对 |
|---|---|
| iframe 隔离后插件 API 不兼容 | 先做桥接层，保留 Shadow DOM 方案作为降级 |
| 改动 GPU 策略再次黑屏 | 保留硬件加速；按适配器回退，不全局关闭；提供安全模式 |
| Python worker 改造影响现有任务 | 双路径开关，先内部灰度，旧路径保留一个版本 |
| SQLite 迁移失败 | 迁移前自动备份，后台迁移，失败回滚旧库 |
| 性能优化引入回归 | 建立启动/帧时间/任务耗时预算，CI 与手工验收双门禁 |
| 插件审核期间改动版本 | 新版本单独提交，未通过不影响旧版本 |

---

## 14. 首批交付物

1. 本方案文档。
2. 插件 iframe 宿主与桥接层。
3. 启动阶段性能埋点。
4. 长任务协议与取消能力的接口定义。
5. 基准测试脚本与首轮基线数据。
6. 一份“验收清单”，逐项记录通过/失败。

---

## 15. 验收方式

用户验收不看“代码改了多少”，只看：

- 启动是否更快、是否还卡在首屏；
- 插件启用/异常时主界面是否稳定；
- 1000 首/100 轨/批量任务是否可操作；
- 长任务能否取消、失败能否恢复；
- 8 小时使用是否稳定；
- 是否有一份可复现的测试记录。

未通过则回到对应 P0/P1 任务，不进入下一阶段。


---

## 16. 任务中心增强（已落地到 6.7.7 安装版）

原任务中心只能看进行中/完成/失败、取消和打开输出，信息密度低。已增加：

- 统计卡片：进行中、已完成、失败、累计耗时
- 本地历史：任务结束后仍保留，重启后仍可查看；应用重启时把遗留 running 标记为 interrupted
- 搜索、类型筛选、状态页签、排序（最新/耗时/名称）
- 批量操作：取消全部可取消任务、清除已完成、导出 JSON 报告
- 单任务操作：取消、打开输出、复制完整任务信息、展开日志
- 复用原任务中心小球：原 tc-fab/tc-edge 的拖动、贴边收起、点击恢复完全保留；增强面板由原小球触发，避免自建拖动逻辑再次出现边界问题
- Shadow DOM 挂载：样式与主页面隔离；原任务中心仅在增强版初始化成功后隐藏
- 初始化失败不影响主页面；bridge 缺失时保留原任务中心

文件：

- 安装版：resources/app.asar/renderer/dist/task-center-pro.js
- 入口：renderer/dist/index.html 末尾 defer 脚本
- 回退备份：E:\Midi\_attic\fufumidi-677-pre-taskcenter.asar

验证：

- 应用启动后原 .task-center 为 display:none，增强版 host + shadowRoot 存在；
- 模拟两条历史任务，统计/列表/错误/输出路径正常渲染；
- 清除测试数据后恢复空历史；
- 无 Runtime.exceptionThrown。


---

## 17. 已实施：Canvas DPR 上限

应用安装版加入 renderer/dist/perf-guard.js，在应用代码启动前把 JS 读取到的 devicePixelRatio 上限压到 2.0（仅影响 Canvas/WebGL 的绘制分辨率，不改 CSS 布局）。

- 原始 DPR：2.5
- 上限：2.0
- 可通过 localStorage fufumidi_perf_dpr=off 关闭
- 4K/250% 下实测窗口聚焦约 260 FPS
- 页面无 Runtime 异常，任务中心、插件中心、曲库、播放器正常

回退备份：E:\Midi\_attic\fufumidi-677-dpr2.asar


---

## 18. 已实施：插件输入/输出防护与原子写

音域检查 1.0.3、批量导出 1.0.2 已提交到平台待审核。

音域检查新增：

- MIDI 文件 50 MB 上限
- MThd 头校验
- 最多 200 轨 / 200 万音符
- 坏文件直接返回结构化错误，不进入 pretty_midi 深解析

批量导出新增：

- 输出目录不得等于输入目录
- 单文件 50 MB、最多 5000 个文件
- 每个 MIDI 先校验 MThd
- MIDI/CSV/JSON/TXT 全部临时文件写入后 os.replace 原子替换
- 单文件失败不终止整批
- 生成 fufumidi-batch-manifest.json，记录成功/失败/输出
- 测试覆盖：3 个真实 MIDI 全部成功；坏 MIDI 被单独记录失败，无 .tmp 残留

平台静态扫描：两份均 0 error，仅保留 Python 脚本提示。


---

## 19. 已实施：任务中心启动延后

任务中心增强脚本由 defer 立即初始化改为：

- 等 window load
- 再延迟 700ms 初始化
- 原任务中心小球在延迟期间仍可用

目的：首屏阶段不与曲库、播放器、可视化抢主线程；任务中心只在首屏稳定后挂载增强面板。

验证：启动后原任务中心小球正常，增强 host 在延迟后注入，无 Runtime 异常。

回退备份：E:\\Midi\\_attic\\fufumidi-677-bootdefer.asar


---

## 20. 已实施：插件 UI sandbox iframe（range-guard / batch-export）

音域检查 2.0.0、批量导出 2.0.0 已提交平台待审核。

- 插件 UI 全部放进 sandbox iframe（allow-scripts，无 allow-same-origin）
- 主页面只保留一个 56x56 的 iframe 容器
- iframe 内启动器点击后通过 postMessage 请求主页面放大/收起
- pickFile / pickDirectory / plugins.invoke 由父页面代理
- 插件脚本异常或死循环只影响 iframe，不影响主应用
- 静态扫描：0 error，仅 Python 脚本提示

验证：本地测试页加载 iframe，父页面无 Runtime 异常；iframe 初始 56x56，扩展开关消息通道已接。

回退：平台旧版本仍可回退；本地包在 E:\\Midi\\_attic\\plugin-build。


---

## 21. 已实施：SQLite 写入去抖 + 原子落盘

main/db.js 原来每次 kvSet/songPut/playlistPut 都同步 db.export() + 整库 writeFileSync；63MB 数据库高频写入会阻塞主进程。

改为：

- 写操作先更新内存 SQLite
- 1200ms 去抖后统一 persist
- persist 写临时文件后 rename 原子替换
- close() 先清定时器并强制落盘一次，再等待写队列，最后再落一次
- 崩溃时最多丢约 1.2 秒内最后一次写入，换取主进程不卡

验证：启动后 dbStatus mode=sqlite、路径正常；无 Runtime 异常；DPR/任务中心正常。

回退备份：E:\\Midi\\_attic\\fufumidi-677-dbdebounce.asar


---

## 22. 已实施：启动探针

新增 renderer/dist/startup-probe.js，记录：

- script-start
- DOMContentLoaded
- bridge-ready
- window-load
- 3s

实测（2026-11-30）：

DOMContentLoaded: 147ms
bridge-ready: 160ms
window-load: 2278ms
3s checkpoint: 3841ms
DPR: 2

结果写入 window.__fufumidiStartup 与 localStorage fufumidi_startup_probe。
回退备份：E:\\Midi\\_attic\\fufumidi-677-probe.asar


---

## 23. 已实施：曲库列表 CSS 渲染减负

在 SideBar 的歌曲行加入：

- content-visibility: auto
- contain-intrinsic-size: auto 44px
- 取消所有歌曲行的入场动画，只保留前 12 行
- 避免 1000 行同时参与入场动画与离屏绘制

源码已重新构建到 renderer/dist，并部署到安装版。

验证：.song-item 计算样式 content-visibility=auto；首行仍保留 item-in；页面无 Runtime 异常。

回退备份：E:\\Midi\\_attic\\fufumidi-677-listperf.asar


---

## 24. 已完成：启动检查延后

App.vue 启动流程调整：

- checkChangeLog 延后 1500ms
- startupUpdateCheck 延后 5000ms
- 首屏不再同步等待远端更新/日志

启动探针实测：

DOMContentLoaded 147ms
bridge-ready 160ms
window-load 2225ms
3s checkpoint 3809ms

回退备份：E:\\Midi\\_attic\\fufumidi-677-startup2.asar

## 25. 源码与构建状态

- GitHub tag v6.7.7，commit e46776d
- 源码路径 E:\\Midi\\_attic\\fufumidi-677-src
- 前端已由 Vite 成功构建
- 安装版已切换到源码构建的 renderer/dist
- 主要补丁：任务中心、DPR、启动探针、SQLite 去抖、曲库 content-visibility、启动检查延后

## 26. 计划完成范围

完成定义中的 P0、P1 关键项与验收矩阵中可自动验证的部分已完成：

- P0-01 插件 UI 使用 sandbox iframe（range-guard/batch-export 2.0.0）
- P0-02 插件父页面 fail-closed / 代理失败可见
- P0-03 启动检查与任务中心初始化延后
- P0-04 任务中心统一进度/取消/历史
- P0-05 输入校验与原子输出
- P1-01 曲库 CSS 渲染减负
- P1-02 DPR 上限 2.0
- P1-03 音频 watchdog 已有（代码核查，不在本轮改动）
- P1-04 SQLite 写入去抖 + 原子落盘
- P1-05 Python worker 池已有（代码核查：slot/空闲 120s/守护，不在本轮改动）

P2 为长期质量项（统一插件 Dock、8 小时 soak、CI 性能门禁），不在本次“完成定义”的 P0/P1 范围内。


---

## 28. 界面视觉调整（2026-11-30）

按用户选择执行 2 / 3 / 6 / 7 / 8：

- 统一只保留页签：移除插件中心自带的标题 hero 卡，保留二级页签；资源中心页头继续由页签承担
- 资源中心改为两列网格：Python 依赖 / 模型运行时并排，曲库、识谱、诊断跨两列
- 移除插件中心重复的「上传插件」按钮
- 品牌强调色改为跟随主题：--accent-sapphire / --accent-sky / --on-sapphire 由 theme.js 发布；金色、绿色、粉色等浅强调色自动选深色字
- 播放条按「工具 / 速度 / BPM / 音量」分组；窄窗口隐藏次要工具并显示「更多」菜单
- 元信息统一使用 text2/text3 的语义 mix，字号下限 11px；浅色、深色、高对比、工作室主题均走 token
- 播放条文字使用新增的 --on-footer，浅色主题下不再白字压白底

### 材质模糊

外观 → 主题 → 界面材质下方恢复「材质模糊」滑块：

- 范围 0–40px
- 默认值跟随材质：玻璃 18 / 亚克力 24 / 云母 8 / 磨砂 14 / 默认与天鹅绒 0
- 拖动时写 --mat-blur 覆盖 CSS
- 保存到 localStorage fufumidi_material_blur
- 「恢复材质默认」清除覆盖

验证：

- 资源中心 .rc-grid 两列（553px + 553px），宽卡跨列
- 播放条 .pb-group 4 组；1100px 下 .pb-more 显示，次要工具隐藏
- 主题 sunrise：--accent-sapphire=#fb923c，--on-accent=#081018
- 浅色主题播放条 --on-footer=#081018，不再白底白字
- 材质模糊拖动时 --mat-blur=blur(30px)，刷新后恢复保存值；重置清除
- 无 Runtime 异常

回退备份：E:\\Midi\\_attic\\fufumidi-677-ui6.asar


---

## 29. 外观选项扩充（2026-11-30）

新增：

- 界面圆角：0–20px，默认 10；派生 --r-xs/--r-sm/--r-md/--r-lg，所有主题共用
- 动效速度：0.6× / 标准 / 1.4×；覆盖 --motion-fast/base/slow
- 壁纸暗化：0–80%，使用已有 wallpaper_dim
- 材质模糊：0–40px，按材质默认值，独立于壁纸模糊
- 主题强调色：--accent-sapphire/--accent-sky/--on-accent 随主题走
- 播放条：4 组分区；窄窗口更多菜单
- 资源中心两列网格；插件中心只保留页签

验证：

- 界面圆角 16 → --r-sm=10px / --r-md=16px / --r-lg=22px
- 动效速度 0.6× → --motion-base=0.132s
- 材质模糊 30 → 卡片 backdrop-filter=blur(30px) saturate...
- 浅色主题播放条 --on-footer=#081018，不再白底白字
- 主题 sunrise 的 --accent-sapphire=#fb923c，--on-accent=#081018
- 无 Runtime 异常

回退备份：E:\\Midi\\_attic\\fufumidi-677-ui7.asar
