# FuFumidi 7.8.3 交互审查

在仓库根目录使用已安装的 `frontend` 依赖。输出目录必须显式指定，命令不会覆盖已有清单。

```powershell
node --test scripts/qa783/audit-interaction.test.mjs
node scripts/qa783/audit-interaction.mjs --out ./qa-output/static
node scripts/qa783/audit-interaction.mjs --out ./qa-output/checked --evidence ./qa-output/evidence.json
```

## 阅读清单

- `interaction-audit.csv` 包含源码行列、指纹、控件语义、动作预期、事件绑定、处理入口、键盘替代、取消线索、禁用与焦点、实测结果和证据。位置从 1 开始，CSV 使用带 BOM 的 UTF-8。
- `interaction-audit.md` 按页面汇总，再逐控件列出审查结果。Vue 循环渲染的不同曲目或音轨只计一个模板定义。只组合子组件或只展示内容的文件可能没有直接交互节点。
- 程序遍历 Vue 模板 AST，并核对同名模板 ref 的监听器、直接操作框架和 CSS 中的光标、悬停及焦点线索。CSS 按末级选择器匹配，动态样式、继承、全局委托、子组件内部行为和画布命中范围要在应用中复核。标记为“视觉候选”的外观线索可能仅用于装饰。
- 标签文本并入对应可见输入框，隐藏输入框的可见代理单独记录。过滤静态隐藏内容、装饰图标和纯阻止冒泡的容器。绑定了事件的遮罩、显式角色与视觉上的伪控件仍需复核。
- P0 优先检查文件及列表拖放、曲库和音游中的拖动、进度定位。普通点击、原生滑块和仅绑定按下事件的控件不会因页面或父容器样式自动升至 P0。P1 覆盖工作台、面板、画布及专业工具。P2 收录其余入口。优先级描述复核顺序。以实际操作确认缺陷、影响和修复方案。
- 静态命中不会改变“未实测”。“通过”仅对应同一行记录的手势、场景和数据。按钮能点击无法证明工程落盘、导出质量、触摸笔和实体硬件行为。审查覆盖率只能依据明确的实测证据计算。

## 添加实操证据

复制 CSV 的“控件位置”和“控件指纹”，将每个已观察节点整理成一条 JSON 记录。下列占位内容须换成本轮真实值。

```json
[
  {
    "key": "<仓库相对路径:行:列>",
    "fingerprint": "<16位控件指纹>",
    "observed": "<实际执行的输入与操作>",
    "result": "<实际观察到的界面和数据变化>",
    "undo": "<取消或撤销的验证结果，未试请直写>",
    "status": "部分通过",
    "proof": "reports/session.json#step-1"
  }
]
```

`proof` 相对证据 JSON 所在目录，必须指向目录内非空文件。锚点用于人工定位步骤。工具只验证文件、位置、指纹和字段，提交人须核对对应步骤、来源版本与实际结果。报告和证据映射请保留在独立 QA 目录，避免登记隐私路径、原曲和用户资料。

同一节点可合并多次操作并注明复测情况。状态限“通过”“部分通过”“失败”“阻塞”。重复记录、位置变更、控件指纹不符或证据丢失均会中止生成。指纹覆盖模板属性和语义；处理逻辑、依赖或运行环境变化后仍需复验，勿自动沿用旧结论。

## 7.8.3 的针对性验证

2026-12-29 在 Windows 上用 Node.js 24.22.3 执行以下命令，120 项通过，失败、跳过和取消均为 0。覆盖静态审查器、手势、历史记录、轨道与歌词、动效和相关组件。测试数量与 UI 清单中的实际操作计数分开。

```powershell
node --test scripts/qa783/audit-interaction.test.mjs frontend/tests/interaction-recovery-783.test.mjs frontend/tests/studio-gesture-783.test.mjs frontend/tests/swarm-tune-store.test.mjs frontend/tests/lyrics-to-singer.test.js frontend/tests/vocal-gesture-783.test.mjs frontend/tests/motion-coverage.test.js
```

桌面复验使用本轮独立前端构建、当前工作区主进程、隔离的应用数据和测试副本。启用 `FUFUMIDI_E2E=1` 与 `FUFUMIDI_E2E_HIDDEN=1`，按 1600 × 930、缩放 1 倍串行运行。向窗口发送键鼠输入，测试桩仅为系统文件选择与保存框提供固定路径。验证范围限以下操作，未实测触摸、手写笔、系统文件对话框交互或全部设备。

| 模块 | 验收内容 | 结果 | 隔离 QA 目录内的证据 |
| --- | --- | --- | --- |
| 离线回归 | 上述七个测试文件 | 120 项通过 | `i5/tests-i3.log` |
| 编辑 | 载入 25 音测试 MIDI，全选，编辑首音力度，应用后导出。撤销与重做后各再导出一次 | 独立读取三份 SMF 的起音，第一个音的力度依次为 37、80、37，其余 24 音的力度、全部音高和起音时间保持不变。测试源文件字节不变 | `i5/i3-24378-report.json` 和 `i5/artifacts/data-24378/i3-velocity-{1,2,3}.mid` |
| 调教 | 两条轨道用手柄拖动、Esc 取消、拖放后 Ctrl+Z、上下方向键、行内改名和 F2 改名 | 取消与撤销恢复原顺序，键盘双向移动成立。行内 Esc 恢复原值，Enter 提交。F2 输入后可撤销 | `i5/i3-vox-24379-report.json` |

两次桌面操作均未记录控制台错误或未捕获异常。这里的 MIDI 校验范围为 NoteOn 及源文件保护，其余 MIDI 事件和音符结束时间需用对应回归验证。
