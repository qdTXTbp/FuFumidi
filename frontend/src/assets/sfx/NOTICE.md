# 音效来源 · HarmonyOS Sound Kit

本目录的 8 个 WAV 来自 **[Site02/harmonyos-sound-kit](https://github.com/Site02/harmonyos-sound-kit)**
（commit `7be3b764d1242bb285645d1c1ec048fe6bdd0861`，2026-09-17），
即华为 HarmonyOS 官方音效库 <https://developer.huawei.com/consumer/cn/design/harmonyos-sound/> 的本地化整理。

来源仓库的许可说明（README「许可」）：

> 音频版权归华为所有，本站仅做本地化整理便于开发使用。代码片段与脚本可自由使用。

（该仓库未附 SPDX 许可证文件；音频用于 FuFumidi 的界面交互反馈。）

## 用到的文件

| 文件 | 套件里的用法 | FuFumidi cue |
| --- | --- | --- |
| `ui_click_01.wav` | 通用按钮点击（最轻最百搭） | `click` |
| `ui_click_08.wav` | 开关切换 | `toggle` |
| `notification_operation_succeed_01.wav` | 操作成功 | `success`（任务完成） |
| `notification_wrong_01.wav` | 错误 / 失败 | `error`（任务失败 / 转录失败） |
| `notification_message_01.wav` | 消息提示 | `notify` |
| `notification_operation_succeed_03.wav` | 操作成功 · 短（亮） | `complete`（清亮） |
| `notification_operation_succeed_02.wav` | 操作成功 · 二号 | `complete`（柔和） |
| `notification_sent_successfully_01.wav` | 发送成功 · 短 | `complete`（短促） |

cue 映射 / 音量裁剪 / 最小重播间隔都在 `frontend/src/core/sfx.js` 的 `SFX_CUES` 里。
