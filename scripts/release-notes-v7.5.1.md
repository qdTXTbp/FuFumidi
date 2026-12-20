# FuFumidi 7.5.1

**建议使用翻唱草稿的用户升级。** 本次修复了带历史记录的 `.fufucover` 草稿首次另存可能失败的问题。

- 翻唱试听和整曲渲染写入同一文件时，A/B 对比会移除已被覆盖的旧版本。要保留两次结果，请使用不同的文件名。
- DiffSinger 乐句试听切换到整轨渲染时，进度条不再倒退。
- MIDI 循环录音结束时，自动抬起踏板的事件不再覆盖下一段开头的踏板操作。
- 修正音 MAD 采样器的循环边界，避免视频在重新起拍时误取尾帧。
- 音乐工坊显示当前应用版本。公开版提供文字教程和练习，不附讲解录音。

## Windows 下载与升级

**升级前先保存工程，并备份草稿、原始音频和重要导出文件。** 在「设置 → 更新」中检查升级。7.0.0 和 7.5.0 各有对应的差分包，由更新器按版本和本地文件选择。差分不适用时可使用独立验签的全量更新。请勿手动解压更新包覆盖程序目录。

- 新装或手动升级选 `FuFumidi-Setup-7.5.1.exe`。
- Windows x64 便携版选 `FuFumidi-7.5.1-win-x64-unpacked.zip`。

Windows 安装器没有 Authenticode 签名。请从 [GitHub](https://github.com/qdTXTbp/FuFumidi/releases/tag/v7.5.1) 或 [CNB](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases) 下载，核对 `SHA256SUMS.txt` 后再运行。

## English

**Recommended for users of cover drafts.** This patch fixes an error when saving the first copy of a `.fufucover` draft with take history. A/B comparison drops overwritten takes when previews and full renders share a path. Use separate filenames to keep both.

DiffSinger progress no longer jumps backward when a phrase preview falls back to full rendering. Loop recording preserves pedal events at the start of the next section. The sampler now selects the correct video frame when a loop restarts. Music Workshop shows the installed version and includes written lessons and exercises without narration.

**Save projects and back up drafts, original audio and exports before updating.** Open **Settings → Updates**. Separate deltas are available for 7.0.0 and 7.5.0. The updater can verify a full update separately if a delta does not apply. For manual installation, choose the setup EXE above or the portable x64 ZIP. The Windows installer has no Authenticode signature. Check your download against `SHA256SUMS.txt` before running it.
