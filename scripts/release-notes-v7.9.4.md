# FuFumidi 7.9.4

- **ACE Music V1 Flash 0.4.4 国内源**　ACE Music V1 Flash 0.4.4 命令行（Windows / Linux / macOS）已放入 CNB 自建模型仓库（`FuFuCloud-mirror/Models@model-packs-v1`），应用内安装默认改为从 CNB 下载并沿用固定的 SHA-256 校验；下载源选择“国外 / GitHub”时仍可使用上游地址兜底。模型权重继续由 CNB 优先提供。
- **音游剧院开场预绘**　在倒计时开始前预绘剧院开场画面，减少演奏首段的长帧；支持失焦暂停、退出和取消，自定义背景与经典竞技保持原路径。
- **长曲五线谱与总谱修复**　连续谱段末行两端对齐，保留真正曲末的自然收尾，分段不重复标记速度与拍号；总谱默认收起当前分段的空声部并保留乐器名、跨小节延音；分页预览默认适宽，可滚动并切换整页，MusicXML 导出仍完整。
- **验证 Kachina 更新器**　7.9.3 起应用内更新由随包 Kachina 更新器接管；本版用于验证 7.9.3 → 7.9.4 的在线更新、元数据验签、曲库备份、启动确认与失败回滚。

本版涉及主程序，需要完整更新。模型按需下载。[ACE Music](https://acemusic.ai) 权重遵循 [社区许可](https://huggingface.co/ACE-Music/ACE-Music-V1-Flash/blob/main/LICENSE)。Tsumugi 权重仅限非商业使用。
