# FuFumidi Windows 发版手册

用户升级请看[更新指南](../UPDATING.md)。维护者按[提交和发布约定](../.github/CODING_GUIDELINES.md)准备源码、标签和发行包。

## 1. 准备版本

- 同步应用和前端版本、锁文件、应用内更新日志、[变更记录](../CHANGES.md)及中、英、日三份 README。为待发版本编写 `scripts/release-notes-v<版本>.md`。
- 运行 `node --use-system-ca scripts/release-baselines.cjs --refresh`，核对并提交 [上一正式版记录](../scripts/release-previous.json)。核实目标版本、上一正式版版本号及安装器 SHA-256。排除草稿和预发布。
- 运行 `node scripts/build-guide-710.mjs` 同步[离线手册](FuFumidi-manual.html)和[课程](FuFumidi-course.md)，用 `--check` 检查一致性。文件名保持不变，正文版本来自根目录的 `package.json`。
- 按[测试清单](TESTING.md)运行检查，核对模型、许可和公开包内容。合并源码后为相应提交创建版本标签，确认远端标签和本地构建来源一致。

## 2. 构建与组装

从上一正式版的已验证发行物准备干净的 Windows 解包目录。保留 `FuFumidi.exe` 和 `resources/app.asar`，避免使用日常安装目录。通过 `FUFUMIDI_UPDATE_KEY` 配置本地签名私钥，按[签名说明](UPDATE-SIGNING.md)分别检查更新清单签名和 Windows 程序签名。

以下示例在仓库根目录运行，适用于不含导览配音的公开包。将示例基线路径替换为实际位置。

```powershell
$version = (Get-Content -Raw package.json | ConvertFrom-Json).version
$base = (Get-Content -Raw scripts/release-previous.json | ConvertFrom-Json).version
$env:FUFUMIDI_UPDATE_BASES = "$base=D:\baselines\$base\win-unpacked"
$env:FUFUMIDI_WITHOUT_GUIDE_VOICE = '1'
./scripts/build-release.ps1 -Version $version -ForRelease -WithoutGuideVoice
if (!$? -or $LASTEXITCODE -ne 0) { throw 'Build failed' }
node scripts/assemble-publish.mjs --version $version
if ($LASTEXITCODE -ne 0) { throw 'Assembly failed' }
```

从同一份 `release/win-unpacked` 生成安装器、便携包和更新包。核对 `release/publish-<版本>` 中的 `SHA256SUMS.txt`、文件大小和实际摘要。复用便携包的 `--skip-zip` 仍会重新验证内容。

| 用途 | 核对内容 |
| --- | --- |
| 完整安装及便携运行 | NSIS 安装器、分块文件、便携 ZIP、`latest.yml` |
| 应用内更新 | `FuFumidi.Update.zip` 和 `update-transaction-manifest.json` |
| 差分更新 | 上一正式版对应的 `FuFumidi.Update.from-<基线>.zip` 和 `update-transaction-from-<基线>.json` |
| 旧客户端 | 兼容安装器、更新器、版本元数据和 `update-manifest.json` |
| 公开资料 | 发行说明、校验清单及对应标签的源码 |

## 3. 测试和发布

1. 对 GitHub 草稿逐项核对附件。供只读 CI 使用的候选包应先公开为预发布，保持当前正式版入口不变。
2. 使用候选安装器资产 ID 运行 `install-e2e`。覆盖新装、卸载、从上一正式版升级、差分回退到全量、中断恢复和图标刷新。用独立曲库实际打开应用，确认重启后曲目、歌单和工程仍在。
3. 发布正式版并同步 CNB。使用[镜像校验逻辑](../scripts/mirror-app-release.mjs)检查应用版本、签名与配套文件。资源包独立保留。测试通道与正式通道分别验证，避免将预发布或资源标签设为最新正式版。
4. 从两端公开入口回读版本、文件大小与摘要，确认更新清单可以验签。保留回滚点和验收记录，再清理重复构建与临时文件。

历史版本的发布说明与当时使用的脚本保存在对应的 [Git 标签](https://github.com/qdTXTbp/FuFumidi/tags) 中。旧版流程可查阅[发版手册快照](https://github.com/qdTXTbp/FuFumidi/blob/v7.8.2/docs/RELEASE.md)。
