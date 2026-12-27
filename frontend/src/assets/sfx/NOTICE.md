# FuFumidi 界面音效

本目录 11 个 48 kHz 单声道 16 位 PCM WAV 由 FuFumidi 项目原创，采用项目根目录的 MIT 许可。生成过程只使用固定种子噪声、短时共振和瞬态包络。所有参数保存在 `scripts/generate-ui-sfx.mjs`。

- `fu-click`、`fu-navigate` 和 `fu-adjust` 分别用于点击、导航和调节。
- `fu-toggle` 和 `fu-toggle-off` 区分开启与关闭。
- `fu-notify`、`fu-success`、`fu-error` 分别用于任务开始、成功与失败。
- `fu-complete-bright`、`fu-complete-soft` 和 `fu-complete-short` 是转录完成的三种提示。

在项目根目录执行 `node scripts/generate-ui-sfx.mjs` 校验所有文件。修改合成参数后可用 `node scripts/generate-ui-sfx.mjs --write` 重建，再同步 `docs/VENDOR.md` 并更新许可清单。
