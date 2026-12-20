# FuFumidi 7.5.3

- 卷帘、乐谱与工作台共享选区，变拍乐段也能按小节选择和循环。
- 曲库可按艺术家、专辑、流派、标签及曲名查找，支持全角和半角搜索。
- 导出时切换内置音色或 SoundFont 会更新 MIDI 混音。改进翻唱草稿恢复和 DiffSinger 模型下载。
- 修正识谱时部分 2/4、3/4 乐段的拍号误判。

- 保存最近 16 步、总计不超过 2 MiB 的可移植编辑历史。重开后支持 MIDI、歌词、编排与歌声撤销和重做。遇到未嵌入的素材、外部声库绝对路径等依赖，历史在该步截断。翻唱草稿保留自己的版本历史。
- 翻唱 A/B 可选区间循环。新合成的 DiffSinger 乐句使用浮点缓存，避免再次渲染时的量化误差。新缓存约为旧缓存的两倍，旧缓存仍可读。

## Windows 安装与更新

首次安装下载 FuFumidi-Setup-7.5.3.exe，便携使用 FuFumidi-7.5.3-win-x64-unpacked.zip。请先备份工程、原始素材和 FuFumidiData。旧版无法启动或重复下载时，退出后用完整安装包覆盖安装，便携版解压至新目录。

提供 7.0.0、7.5.0、7.5.1、7.5.2 的差分包及全量更新。更新清单已签名，Windows 安装程序无 Authenticode 签名。课程采用文字版。未在兼容 Intel XPU 和 AMD ROCm 设备上验证推理。

**English**  Shared selections, faster library search, corrected MIDI mix caching and improved meter detection. Back up projects before updating.

**日本語**  選択範囲の共有、曲検索の高速化、音色変更後のミックスと拍子認識を改善しました。更新前にプロジェクトをバックアップしてください。
