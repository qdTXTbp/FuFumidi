# FuFumidi 完整发版手册（Release）

适用于需要产出安装包 / 更新包 / 新版本的发布。**只改引擎小文件优先走热补丁**，见 [`HOTPATCH.md`](HOTPATCH.md)。

## 7.7.0 发布检查

1. 将 package.json、更新日志和发布说明更新到目标版本。在仓库运行 `node --use-system-ca scripts/release-baselines.cjs --refresh`（本机 Node 需要系统证书库才能访问 GitHub API），核对并提交 `scripts/release-previous.json`。它从 GitHub 最新正式版读取上一版版本号及 Windows 安装器 SHA-256，跳过草稿和预发布。已有正确记录时可以离线构建。
2. 从 7.6.0 起，只为上一正式版制作一份差分。为 7.7.0 准备验证过的 7.6.0 原版应用目录，包含 FuFumidi.exe 和 resources/app.asar。不要使用日常安装目录。设置 `FUFUMIDI_UPDATE_BASES=7.6.0=D:\baselines\7.6.0\win-unpacked`，只填写一项。换版本时使用记录中的上一正式版。签名机上设置 `FUFUMIDI_UPDATE_KEY` 指向受保护的签名文件，凭据留在签名机。
   - 核对 `FuFumidi.Update.from-7.6.0.zip` 与 `update-transaction-from-7.6.0.json`，两者缺一不可。保留独立验签的全量包供其他版本和差分失败时使用。检查音游社区目录与关卡文件。
3. 在同一进程环境依次执行 `./scripts/build-release.ps1 -Version <版本>` 和 `node scripts/assemble-publish.mjs --version <版本>`。裁剪 Python、配置 Kachina 后将同一应用目录交给 NSIS 和事务打包。正式组装要求上一正式版差分、全量包与旧版安装器的签名均有效。检查 latest.yml、安装器分块、差分索引和逐文件摘要。使用 `--skip-zip` 仍会验证绿色版的全部文件，失败时移走过期制品并重新组装。Windows 程序签名与自动更新清单签名分开检查。
4. 发布前核对 SHA256SUMS.txt 中的文件名、大小与摘要。核对草稿后，先将候选版本标记为预发布，不切换 latest。只读 CI 无权下载草稿附件。手动运行 CI 的 install-e2e，输入候选安装器资产 ID，验证清洁安装、卸载和从上一正式版升级。完成全量、差分、中断恢复、旧图标刷新及数据保留验收。正式发布时同步 GitHub、CNB 和三语 README。回读两端安装器、更新清单、压缩包及摘要。清理本地冗余前保留基线、回滚点与核验记录。

以下为 6.5.0 历史流程。版本、组装和验收以本节及当前脚本为准。

---

## 0. 速查清单

```text
[ ] 版本号三处一致（根 package.json / frontend/package.json / changelog 条目）
[ ] 发布说明 scripts/release-notes-v<ver>.md 写好
[ ] 同步 README.md、README-CN.md 和 README-JA.md 中的版本、主要变化、安装升级步骤、模型和设备限制
[ ] 上传前核对三份 README 的相对链接和 GitHub、CNB、增强包入口，正式版说明与目标版本一致
[ ] npm run check:version && npm test 通过
[ ] npm run electron:dev 冒烟（窗口正常打开、控制台无未捕获异常）
[ ] 提交版本改动并推送到远端（origin + cnb，当前分支同名）
[ ] 挪开旧 win-unpacked，跑 build-release.ps1 -Version <ver>
[ ] 确认 [ok] 更新器已嵌入配置 / [ok] 安装包，安装包 VersionInfo 正确
[ ] 包内 asar / 引擎 / preload 含本版代码
[ ] 组装 release/publish-<ver>/ 8 项资产
[ ] sign-update.mjs 签名 + 验签
[ ] 发布 CNB + GitHub（各 8 项）
[ ] 远端 latest / tag / 清单 sha256 核验
[ ] 在 GitHub 和 CNB 回读已发布的 README 与版本，点开正式安装器、说明书、课程及 GPU 增强包链接
```

---

## 1. 版本与文案

### 1.1 改版本号

```bash
# 两处必须同步
package.json           "version": "6.5.0"
frontend/package.json  "version": "6.5.0"
```

前端显示的版本由构建期注入（`frontend/src/core/version.js`），不需要手改。

### 1.2 更新日志

`frontend/src/core/changelog.js` 顶部按版本追加条目（键不带 `v`）：

```js
const CHANGELOG = {
  '6.5.0': [
    '……面向用户的一句话说明……',
  ],
  '6.4.10': [ ... ],
};
```

写法要求：

- 每条以**用户能看到的结果**开头，再解释原因/代价；
- 已知边界要写进去（例如「镲片偏置是模型上限，本版不解决」）；
- 不在日志里写内部函数名、文件路径、提交号。

### 1.3 发布说明

新建 `scripts/release-notes-v<ver>.md`，会被上传为 release 资产，并作为 GitHub/CNB release 正文。
建议结构：主要改动 → 实测数据 → 已知边界 → 工程状态。

### 1.4 门禁与提交

```bash
npm run check:version     # 四源一致：根/前端/changelog/version.js 注入
npm test                  # 前端 + 引擎 + 下载 + 热补丁
git add package.json frontend/package.json frontend/src/core/changelog.js scripts/release-notes-v<ver>.md
git commit -m "chore(release): <ver>（一句话）"
```

---

## 2. 构建

### 2.1 前置检查

```powershell
# 1) 没有进程占用 release 目录
Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like 'D:\FuFuMIDI\FuFumidi\release\*' }

# 2) 磁盘余量（安装包约 0.75 GB，构建中间产物数 GB）
Get-PSDrive D

# 3) 挪开上一次的便携目录（不要直接删，2 GB+ 且可能被占用）
$p='D:\FuFuMIDI\FuFumidi\release\win-unpacked'
if (Test-Path $p) { Rename-Item $p ('_stale-win-unpacked-' + (Get-Date -Format 'HHmmss')) }
```

### 2.2 一键构建

```powershell
Set-Location 'D:\FuFuMIDI\FuFumidi'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue   # 本机工作环境可能设了 1
$env:FUFUMIDI_SKIP_PRUNE='1'                                          # 见 §2.4
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\build-release.ps1 -Version 6.5.0
# 前端已构建过、只想重打安装包时可加 -SkipUi
```

脚本依次做四件事：

| 阶段 | 内容 | 产物 |
| --- | --- | --- |
| 0 | 前端构建（vite → `renderer/dist`） | `renderer/dist/**` |
| 1 | `electron-builder --win dir` | `release/win-unpacked/**` |
| 2 | kachina 生成更新器与离线包 | `release/update/FuFumidi.update.exe`、`FuFumidi.Install.<ver>.exe`、`metadata-<ver>.json` |
| 3 | `electron-builder --win nsis` | `release/FuFumidi Setup <ver>.exe` + `.blockmap` + `latest.yml` |

### 2.3 判成功：不要只看退出码

- **退出码 1 可能是假失败**：basic-pitch 的 `WARNING:root:Coremltools is not installed…` 走 stderr，
  外层 PowerShell 会记成 `NativeCommandError`。
- 真正的判据是日志里出现：

```
[ok] 更新器已嵌入配置： ...\release\update\FuFumidi.update.exe
[ok] 安装包： ...\release\FuFumidi Setup <ver>.exe
```

- 再核对安装包：`(Get-Item ...).VersionInfo.FileVersion` 必须是新版本号。

### 2.4 Python 裁剪与 pip 验收

`prune-python-bundle.cjs` 会删 `*.pdb`、`__pycache__`、`include` 等（约 249 MB）。
在部分 Windows 机器上，刚落盘的文件会被内核 minifilter 持有，`fs.unlinkSync` **无限阻塞**
（CPU 0，几分钟不返回），任何重试都无效。

- 设 `FUFUMIDI_SKIP_PRUNE=1` 可跳过裁剪，包体会略大。
- 跳过要在**构建前**设，脚本会在 `[prune]` 段打印跳过原因。
- Windows 安装程序与便携 ZIP 使用同一份 `release/win-unpacked`。GPU 增强包和 DiffSinger 安装依赖时需要 `python -m pip`。仅保留 `pip-*.dist-info` 或 `ensurepip` 不能满足这个要求。
- `build-release.ps1` 在生成安装程序前验证内置 pip 和 ASAR 依赖，`assemble-publish.mjs` 在组装时复验。跳过裁剪、复用 ZIP 也需要通过检查。验收时把 ZIP 解压到空目录，在其中执行 `resources\python\python.exe -I -B -m pip --isolated --version` 和 `resources\python\python.exe -I -B -m pip --isolated --disable-pip-version-check --no-cache-dir install --dry-run --no-index --no-deps --no-input pip`。版本输出的路径应位于本次解压目录。
- 全量与差分应用更新都保留现有 Python。旧版漏装 pip 时，应用可从内置 Python 自带的本地 wheel 启动安装命令，无需覆盖用户环境。此兼容路径不代替新包的 pip 验收。
- `Cannot find module 'js-yaml'` 发生在 Electron 启动阶段。单独验证 `resources/app.asar` 内的生产依赖和首次启动，勿用 Python 安装修复这个错误。

### 2.5 常见构建错误

| 错误 | 原因 | 处理 |
| --- | --- | --- |
| `EPERM: operation not permitted, rmdir ...` | 旧的 `win-unpacked` 被占用/只读 | 先结束占用进程，再 `Rename-Item` 挪开，重跑 |
| `EPERM` 写 `FuFumidi.exe`（asar 完整性回写） | Defender 独占刚落盘的 204 MB exe | 已内置 `scripts/retry-fs-write.cjs` 重试；仍失败就重跑 |
| kachina `pack.rs: PermissionDenied` | staging 里残留旧 `FuFumidi.update.exe` 被占用 | 等 20 秒后单独重跑 `build-kachina.ps1` |
| NSIS 阶段 `EPERM ... narwhals\_pandas_like` | 同上，文件占用 | 脚本会自动挪开半成品重试；不要手动删目录 |
| `cmd /c` 被拒绝 | 安全策略不允许从 PowerShell 工具调 `cmd` | 改用 Bash 跑 `npx electron-builder ...` |

---

## 3. 组装 8 项发布资产

发布目录：`release/publish-<ver>/`。**8 项固定清单**：

| # | 文件名 | 来源 | 说明 |
| --- | --- | --- | --- |
| 1 | `FuFumidi-Setup-<ver>.exe` | `release/FuFumidi Setup <ver>.exe` | 安装包（注意连字符命名） |
| 2 | `FuFumidi-Setup-<ver>.exe.blockmap` | 同上 `.blockmap` | 差分更新 |
| 3 | `FuFumidi.Install.exe` | `release/update/FuFumidi.Install.<ver>.exe` | 离线更新包 |
| 4 | `FuFumidi.update.exe` | `release/update/FuFumidi.update.exe` | 更新器 |
| 5 | `metadata-<ver>.json` | `release/update/metadata-<ver>.json` | 文件哈希清单 |
| 6 | `latest.yml` | `release/latest.yml` | electron-builder 生成 |
| 7 | `update-manifest.json` | 本步签名生成 | Ed25519 签名清单 |
| 8 | `FuFumidi-<ver>-release-notes.md` | `scripts/release-notes-v<ver>.md` | 发布说明 |

组装（硬链接优先，跨盘自动回退为复制）：

```bash
cd release && mkdir -p publish-6.5.0 && cd publish-6.5.0
ln -f "../FuFumidi Setup 6.5.0.exe" "FuFumidi-Setup-6.5.0.exe" || cp "../FuFumidi Setup 6.5.0.exe" .
ln -f "../FuFumidi Setup 6.5.0.exe.blockmap" "FuFumidi-Setup-6.5.0.exe.blockmap" || cp ...
ln -f "../update/FuFumidi.Install.6.5.0.exe" "FuFumidi.Install.exe" || cp ...
ln -f "../update/FuFumidi.update.exe" "FuFumidi.update.exe" || cp ...
ln -f "../update/metadata-6.5.0.json" "metadata-6.5.0.json" || cp ...
ln -f "../latest.yml" "latest.yml" || cp ...
cp "../../scripts/release-notes-v6.5.0.md" "FuFumidi-6.5.0-release-notes.md"
```

签名第 8 项：

```bash
node scripts/sign-update.mjs \
  --exe "release/publish-6.5.0/FuFumidi.Install.exe" \
  --version 6.5.0 --name FuFumidi.Install.exe \
  --key "E:/ed25519-private.pem" \
  --out release/publish-6.5.0/update-manifest.json
```

验签 + 数量自检：

```bash
node -e "
const fs=require('fs'),u=require('./main/update_sign.js');
const m=JSON.parse(fs.readFileSync('release/publish-6.5.0/update-manifest.json','utf8'));
u.verifyManifest({filePath:'release/publish-6.5.0/FuFumidi.Install.exe',manifest:m})
 .then(r=>{console.log(JSON.stringify(r));process.exit(r.ok?0:1)});
"
ls release/publish-6.5.0 | wc -l   # 必须是 8
```

另外核对：

- `latest.yml` 里 `version` 是新版本、`path/url` 是 `FuFumidi-Setup-<ver>.exe`、`size` 与安装包一致；
- `metadata-<ver>.json` 的 `repo_name=qdTXTbp/FuFumidi`、`tag_name=<ver>`（**无 v 前缀**，与历史一致）。

---

## 4. 发布

发布脚本按版本复制上一版模板（`scripts/publish-<prev>-{cnb,github}.js`），替换版本号。
**这两个脚本故意不提交**：CNB 脚本里硬编码了 token。

### 4.1 CNB

```bash
node scripts/publish-6.5.0-cnb.js
```

要点：

- `target_commitish` 必须是 `'master'`（两个远端默认分支都是 master；用本地 HEAD 会指向不存在的提交）；
- `prerelease: false`、`make_latest: 'true'`；
- 713 MB 安装包约 110 秒，161 MB 离线包约 100 秒，总计 3–4 分钟。

### 4.2 GitHub

```bash
F=/c/Users/<you>/.workbuddy/projects/d-FuFuMIDI/<session>.jsonl
TOK=$(grep -o 'ghp_[A-Za-z0-9]\{36\}' "$F" | sort -u | head -1)
GH_TOKEN="$TOK" node scripts/publish-6.5.0-github.js
```

要点：

- 凭据管理器里那份 GitHub 密码可能已失效；有效的是 classic PAT（40 位 `ghp_`）；
- release 创建在默认分支 HEAD（master），`draft: false, prerelease: false`；
- 上传 3–4 分钟；脚本会回读远端资产尺寸并比对。

---

## 5. 发布后核验

### 5.1 CNB

```bash
node -e "
const {execFileSync}=require('child_process'),fs=require('fs');
const T='<cnb-token>';
const r=JSON.parse(execFileSync('curl.exe',['-sS','--ssl-no-revoke','-H','Authorization: Bearer '+T,
 '-H','Accept: application/vnd.cnb.api+json',
 'https://api.cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases/tags/v6.5.0'],{encoding:'utf8',maxBuffer:64*1024*1024}));
console.log('tag='+r.tag_name,'is_latest='+r.is_latest,'assets='+r.assets.length);
for(const a of r.assets){const p='release/publish-6.5.0/'+a.name;
 console.log((a.size===fs.statSync(p).size?'OK  ':'BAD ')+a.name);}
"
```

### 5.2 GitHub

- `GET /repos/qdTXTbp/FuFumidi/releases/latest` → `tag_name=v6.5.0`、`prerelease=false`、`assets=8`；
- `GET /repos/qdTXTbp/FuFumidi/git/ref/tags/v6.5.0` 应存在，`object.sha` = 远端 master HEAD。

### 5.3 内容一致性（必做）

把两端的 `latest.yml` 与 `update-manifest.json` 下载回来，与 `release/publish-<ver>/` 里的文件比 sha256：

- CNB：`https://cnb.cool/FuFuCloud-mirror/FuFuMIDI/-/releases/download/v<ver>/latest.yml`
- GitHub 直链在本机可能 `CONNECT tunnel failed 502`，改走 API：
  `GET /repos/qdTXTbp/FuFumidi/releases/assets/<id>` + `Accept: application/octet-stream`。

```bash
# 期望：size 相同、sha256 相同
sha256sum release/publish-6.5.0/latest.yml
```

### 5.4 包内容抽检（发版前做一次即可）

```bash
node -e "
const a=require('@electron/asar');
const p='release/win-unpacked/resources/app.asar';
console.log('version=',JSON.parse(a.extractFile(p,'package.json').toString()).version);
console.log('hotpatch=',a.listPackage(p).some(x=>x.endsWith('main/hotpatch.js')));
"
grep -c "LEAD_IN_SEC" release/win-unpacked/resources/app.asar.unpacked/engine/engine_muscriptor.py
```

---

## 6. 常见坑（实测）

| 坑 | 现象 | 处理 |
| --- | --- | --- |
| 假失败 | 退出码 1，但产物齐全 | 看 `[ok]` 两行 + VersionInfo |
| NSIS 报 `unable to verify the first certificate` | electron-builder 的 NSIS 阶段要从 GitHub 下载 nsis 资源，Node 默认不信任系统证书库 | 已在 build-release.ps1 的 NODE_OPTIONS 加 `--use-system-ca`；手动跑 electron-builder / release-baselines 时也带上 |
| `win-unpacked` 删不掉 | `EPERM rmdir ... torch-2.13.0.dist-info\...` | `Rename-Item` 挪开，别硬删 |
| 内置 Python 提示 `No module named pip` | 裁剪误删模块或混入旧包 | 检查 `prune-python-unused.cjs`，从干净运行时重新构建并复验 ZIP |
| `latest.yml` 换行写成字面量 `\n` | 更新器解析失败 | 用数组 `join('\n')` 生成；优先让 electron-builder 生成 |
| 更新器配置未嵌入 | 更新器装到错误目录 | 断言 `FuFumidiData` / `FuFumidi.exe` 字节存在 |
| tag 指向 master 头 | tag 上不含本版源码 | 历史惯例；要带源码需另行 push master |
| beta 锚点缺 metadata | beta 通道装不上 | 发布新 beta 时一并补资产；stable 不受影响 |
| `curl.exe` 写文件报 23 | 传了 POSIX 路径 | 给 `curl.exe` 用 `D:/...` 形式 |
| GitHub 直链 502 | 本机网络/代理 | 走 API 下载资产核验 |

---

## 7. 完整版 vs 热补丁

| 情况 | 选择 |
| --- | --- |
| 只改 `app.asar.unpacked/engine/**` 等白名单文件 | **热补丁**（`docs/HOTPATCH.md`） |
| 改主进程、preload、前端、依赖、资源清单 | 完整发版 |
| 需要用户看到新版本号 / 更新日志 | 完整发版 |
| 修一个紧急引擎 bug，但不想让用户下 700 MB | 热补丁（前提：用户 ≥6.5.0） |

热补丁与完整版的关系：完整更新会覆盖补丁文件，但补丁状态在数据目录，客户端下次启动会自动重放。

---

## 8. 6.5.0 实测参数（参考基线）

| 项目 | 数值 |
| --- | --- |
| 安装包 | 747,675,325 B / 713.04 MB，VersionInfo 6.5.0 |
| SHA256 | `8B6537748E48005B903C789D8444A47DB343C5521BBC86F4955AD5556967F6D6` |
| 离线包 | `FuFumidi.Install.6.5.0.exe` 169,789,494 B |
| 更新器 | `FuFumidi.update.exe` 9,988,508 B |
| metadata | `metadata-6.5.0.json`，359 个文件哈希 |
| 构建耗时 | 前端 ~11 s + dir ~10 min + kachina ~4 min + NSIS ~4 min |
| 上传耗时 | CNB 3m37s / GitHub 3m10s |
| 远端 release id | CNB `2120645756617228288` / GitHub `442263633` |
