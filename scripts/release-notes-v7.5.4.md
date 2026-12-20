# FuFumidi 7.5.4

## 乐谱更紧凑，单轨钢琴也能分手练习

- 在「音乐 → 乐谱 → 五线谱」打开单轨钢琴曲。自动分谱会参考音区、和弦与时值，把右手放在上谱表，左手放在下谱表。可切换双手、只看左手、只看右手或单谱表。
- 在「显示」里可手动设定分界键，适合修正交叉手或密集和弦。点击「导出 → 当前分谱 · XML」可保存所选手的谱面。分手只改变显示和分谱导出，源 MIDI 与播放保持原样。
- 缩放并入小节导航，导出历史与格式限制收进导出菜单。缩小窗口时工具栏会自动收紧。

- 长谱改用本地后台排版，按阅读位置加载页面。新增按拍连符、节拍网格、小节光标、纸张底色和专注读谱。按住 Shift 点击小节可扩选，Ctrl 加滚轮可缩放。
- 支持三档排版间距，可选「整理节奏」修整轻微偏拍。打印和导出包含完整页面，不带高亮和播放光标。

## 工作台

调教和翻唱改为工作台内的页签，切换时保留工程栏、页签和编辑状态。调教中的声库与声库制作也可原位切换。

## 国内下载与便携版

- 修复切换下载源后，旧测速线路仍可能优先生效的问题。应用更新和便携包优先走所选线路，显示实际下载主机和速度。所选线路不可用时自动回退。
- 新增「设置 → 更新 → 下载便携版 ZIP」。选择目录后，应用会核对官方 SHA-256 清单再保存，保留同名文件。浏览器中的下载由浏览器自行处理。
- 恢复 Windows 完整安装包和便携版内置 Python 的 pip。通过应用更新时保留原有 Python 环境。如果旧环境缺少 pip，应用安装依赖时会临时调用随 Python 一起提供的 pip 副本。

## 安装与更新

- Windows x64 首次安装选 `FuFumidi-Setup-7.5.4.exe`，免安装选 `FuFumidi-7.5.4-win-x64-unpacked.zip`。可在 [CNB 国内发布页](https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases) 或 [GitHub 发布页](https://github.com/qdTXTbp/FuFumidi/releases/tag/v7.5.4) 下载。
- 请先备份工程、原始素材和 FuFumidiData。旧版无法启动、反复下载或需要在命令行直接使用 pip 时，退出程序后使用完整安装包，或将便携版完整解压至新目录。确认可以启动后再迁移数据。
- 提供从 7.0.0、7.5.0、7.5.1、7.5.2、7.5.3 升级的差分包及全量程序更新。更新清单已签名，Windows 安装程序无 Authenticode 签名。课程采用文字版。

**English**  Stable tuning and cover tabs, compact score controls, a two-staff piano view with separate hand exports, preferred download routing and verified portable ZIP downloads. Full builds include pip. Back up projects before updating.

**日本語**  調声とカバーのタブ切り替え時の表示のずれを修正しました。楽譜の操作欄を小さくし、ピアノの両手表示と片手ごとの書き出しに対応しました。ダウンロード先の優先設定を修正し、ZIP の検証と pip の同梱を改善しました。更新前にプロジェクトをバックアップしてください。
