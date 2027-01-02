# FuFumidi Windows 更新与发版标准流程（SOP）

面向维护者。用户侧升级说明见[更新指南](../UPDATING.md)；热补丁单独见 [HOTPATCH.md](HOTPATCH.md)；签名细节见 [UPDATE-SIGNING.md](UPDATE-SIGNING.md)；测试门禁见 [TESTING.md](TESTING.md)。

> 本流程以 7.9.0 / 7.9.1 的实际发布为准。每次发版按本文顺序执行，不要跳步；任何一步失败都停下，不要靠“重跑一次”掩盖。

---

## 0. 先判断：要不要发版、发哪种

| 改动落点 | 走哪条路 |
| --- | --- |
| `resources/app.asar.unpacked/engine/**`、已 unpack 的 `renderer/**` 文本文件 | **热补丁**（不升版本，见 [HOTPATCH.md](HOTPATCH.md)） |
| `main.js` / `main/*.js` / `preload.js`、`frontend/src/**`（封在 `app.asar` 里） | **全量版本**（应用内 Kachina 更新 + 新安装包） |
| `resources/python/**`、`resources/models/**`、安装器/更新器（Kachina）或发版脚本 | **全量版本** |
| 仅资源中心模型清单/模型包 | 资源中心发布，不改应用版本 |

判定口诀：**目标文件在安装目录里能单独看见且不是可执行文件 → 可热补丁；否则全量发版。**

⚠️ `frontend/src/**` 的界面代码在打包后位于 `app.asar` 内的 `renderer/dist/`，**不是**热补丁白名单里的 `app.asar.unpacked/renderer/`。只要改了 `main/*` 或 `frontend/src/**`，就必须发全包。

---

## 1. 版本号与文档同步

以目标版本 `V`（例如 `7.9.2`）替换、不要遗漏：

| 文件 | 改动 |
| --- | --- |
| `package.json` | `version` |
| `frontend/package.json` | `version` |
| `package-lock.json` | 顶层 `version` 与 `packages[""].version` |
| `frontend/package-lock.json` | 同上 |
| `frontend/src/core/changelog.js` | 顶部新增 `'V': [...]` 内置更新日志（GitHub 不可达时兜底） |
| `CHANGES.md` | 顶部新增 `## V` 小节（中文要点） |
| `README.md` / `README-CN.md` / `README-JA.md` | 版本号、更新说明链接、安装包文件名 |
| `scripts/release-notes-vV.md` | **新建**，作为 GitHub/CNB Release 正文 |
| `scripts/release-previous.json` | `target: V`、`version: <上一正式版>`、`installerSHA256: <上一正式版 Setup 安装包 sha256>` |
| `docs/FuFumidi-manual.html`、`docs/FuFumidi-course.md` | 由 `node scripts/build-guide-710.mjs` 重新生成，不要手改 |

批量改版本号示例：

```bash
node - <<'EOF'
const fs = require('fs');
const ver = 'V'; // 例如 7.9.2
const upd = (f, fn) => { const d = JSON.parse(fs.readFileSync(f, 'utf8')); fn(d); fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); };
upd('package.json', d => { d.version = ver; });
upd('frontend/package.json', d => { d.version = ver; });
for (const f of ['package-lock.json', 'frontend/package-lock.json']) upd(f, d => {
  d.version = ver; if (d.packages && d.packages['']) d.packages[''].version = ver;
});
EOF
```

更新说明要求：

- `scripts/release-notes-vV.md` 写清「改了什么 / 影响谁 / 用户需要做什么」，面向用户；`CHANGES.md` 与 `changelog.js` 保持同一组要点。
- 修复类要写清触发条件与报错原文，便于搜索。
- 涉及主进程的改动注明「需完整更新」，涉及热补丁的不要写进版本更新说明。

重新生成手册并检查：

```bash
node scripts/build-guide-710.mjs
node scripts/build-guide-710.mjs --check
npm run check:version
npm run check:i18n       # 注意：词典解析只认单引号键；新文案一律单引号、不补重复键
npm run typecheck
npm run audit:ui-tokens  # 必须 0 违例
npm run check:empty-catch # 必须 0
npm run build:ui
npm run test:ui
```

按改动范围补跑对应测试（例如 ACE 相关 `node --test test/ace-install.test.js frontend/tests/ace-compose.test.js`；更新相关 `node --test test/update-sign.test.js frontend/tests/update-prompt.test.js frontend/tests/swarm-update-ui.test.js`）。

然后本地提交并打标签（先不要推送）：

```bash
git add <上述改动>
git commit -m "chore(release): V（要点摘要）"
git tag -a vV -m "FuFumidi V"
```

---

## 2. 确定差分基线（上一正式版）

基线 = **已公开发布的上一正式版**，不是最新候选版，也不是 GitHub latest 的自动结果。

1. 核对两端 Release：CNB `v<base>` 与 GitHub `v<base>` 必须都已发布且资产齐全（正式版，非 draft / prerelease）。
2. 取上一正式版安装包 `FuFumidi-Setup-<base>.exe` 的 sha256（GitHub asset 的 `digest` 或 CNB `hash_value`），填入 `scripts/release-previous.json`：

```json
{
  "target": "7.9.2",
  "version": "7.9.1",
  "installerSHA256": "<上一正式版 Setup 安装包 sha256>"
}
```

⚠️ `scripts/release-baselines.cjs --refresh` 按 **GitHub latest** 取上一版。7.8.6 曾出现 GitHub latest 滞后（仍是 7.8.5）、CNB 已发 7.8.6 的情况，导致基线选错。**以两端已发布的正式版为准，必要时手动写 `release-previous.json`。** 若上一版只发了一端，先在另一端补齐，再发新版。

3. 准备解包基线目录（必须来自上一正式版公开产物，不能拿日常安装目录）：

```bash
# 下载上一版 FuFumidi-<base>-win-x64-unpacked.zip 到 D:\baselines\<base>-unpacked.zip
# 校验 sha256 与 release SHA256SUMS 一致后解压：
"C:/Program Files/7-Zip/7z.exe" x D:/baselines/<base>-unpacked.zip -oD:/baselines/<base>/win-unpacked -y
```

解压后确认 `D:\baselines\<base>\win-unpacked\resources\app.asar` 里的 `package.json` 版本等于 `<base>`：

```bash
node -e "const a=require('@electron/asar'); console.log(JSON.parse(a.extractFile('D:/baselines/<base>/win-unpacked/resources/app.asar','package.json')).version)"
```

4. 跑差分预检：

```bash
node -e "require('./scripts/release-updates.cjs').checkReleaseBases('V','<base>=D:/baselines/<base>/win-unpacked')"
```

---

## 3. 构建前环境预检

这些是 7.9.0 / 7.9.1 实际踩过的坑，发版前逐项确认：

- **Python 运行时**：`resources/python` 必须与上一正式版一致（7.7.1 时期旧运行时缺 `moduleconf` / `torchvision` / `pypdf` / `py7zr`，会在 kachina 裁剪自检阶段失败）。比对方式：确认 `resources/python/Lib/site-packages/moduleconf/__init__.py` 存在；必要时用 `D:\baselines\<base>\win-unpacked\resources\python` 整目录替换（robocopy /MT:16）。
- **离线补充清单**：确认 `resources/models/msst-manifest.json` 存在；缺失则从上一版产物拷入。
- **内置 Dettato**：确认 `resources/models/dettato` 存在并跑 `node scripts/builtin-dettato.cjs --check`；缺失时用 `node scripts/builtin-dettato.cjs --source D:/baselines/<base>/win-unpacked/resources/models/dettato` 拷入并校验。
- **Dettato 声明文件换行**：`build/notices/dettato/{LICENSE,NOTICE,cards.json}` 必须保持 LF。Windows `core.autocrlf` 会把它们 checkout 成 CRLF，`audit-runtime786` 会报 pinned 哈希不符。构建前执行：

```bash
for f in LICENSE NOTICE cards.json; do
  git show HEAD:build/notices/dettato/$f > build/notices/dettato/$f
  cp build/notices/dettato/$f resources/models/dettato/$f
done
node scripts/builtin-dettato.cjs --check
```

  构建完成后用 `git checkout -- build/notices/dettato` 恢复工作区（不要把这几个文件的字节变化提交进去）。

- **Kachina 构建器与界面**：`tools/kachina-builder.exe` 为带自动更新扩展（`--sign-key` 元数据签名、`--auto-relaunch` 启动确认/回滚、`verifyUpdateSignature` 强制验签）的自编版，由私有仓库 `monologue82/kachina-build` 的 GitHub Actions 构建（`tools/` 被 gitignore，需自行放置/更新）；`build/kachina-ui.html` 为 kachina 源码构建出的全内联界面（修改 `D:\FuFuMIDI\kachina-installer\web` 后：`npm run build:ui` → 复制 `dist/index.html` 到 `FuFumidi/build/kachina-ui.html`）。详见第 6 节。
- **签名私钥**：`E:\ed25519-private.pem` 存在（或通过 `FUFUMIDI_UPDATE_KEY` 指定）。私钥不入库、不写进文档/日志。
- **无占用进程**：确认没有运行中的 `electron` / `FuFumidi.exe` / `FuFumidi.update.exe`；否则 `electron-builder` 写 `release/win-unpacked` 会 EPERM（脚本自带重试；仍失败时把旧目录重命名为 `release/_stale-win-unpacked-<时间>` 再重跑）。
- **磁盘空间**：D 盘至少预留 8–10 GB（win-unpacked、publish 目录、基线、zip 临时文件）。

---

## 4. 构建与组装

用 PowerShell 工具（不要从 Bash 调 powershell）。示例假定基线版本 `<base>`，目标版本 `V`：

```powershell
$half = 'D:\FuFuMIDI\FuFumidi\release\win-unpacked'
if (Test-Path -LiteralPath $half) {
  Rename-Item -LiteralPath $half -NewName ('_stale-win-unpacked-pre' + 'V' + '-' + (Get-Date -Format 'HHmmss')) -Force
}
$env:FUFUMIDI_UPDATE_KEY = 'E:\ed25519-private.pem'
$env:FUFUMIDI_UPDATE_BASES = '<base>=D:\baselines\<base>\win-unpacked'
$env:FUFUMIDI_WITHOUT_GUIDE_VOICE = '1'
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\FuFuMIDI\FuFumidi\scripts\build-release.ps1 -Version V -ForRelease -WithoutGuideVoice *> D:\FuFuMIDI\_tmp_e2e\build-V.log
"EXIT=$LASTEXITCODE"
```

- 构建约 8–12 分钟（前端构建 + win-unpacked + kachina gen/pack + NSIS + 事务更新包），日志是 UTF-16LE，读取时 `iconv -f UTF-16LE -t UTF-8 ... | tr -d '\000'`。
- 构建脚本内部已处理：`NODE_OPTIONS` 加 `--use-system-ca` 与写重试 hook（NSIS 下载与 Defender 瞬时占用）；`ErrorActionPreference=Continue` 避免原生命令 stderr 被误杀。**若构建脚本报 exit 0 但产物不完整，看日志里 `[1/4]..[4/4]` 与最终 `EXIT=`，不要只看外层返回码。**
- `build-release.ps1` 会调用 `scripts/build-kachina.ps1`：`FUFUMIDI_UPDATE_BASES` 自动用于 kachina `gen` 的 `-d` 差分基线（过滤掉 `resources/python|models|wallpapers|wallpaper-thumbs` 后传入），生成文件级 HDiff 补丁；无需再传 `-OldDirs`。

然后组装发布目录（先确保上面的日志 `EXIT=0`）：

```bash
FUFUMIDI_UPDATE_KEY='E:\ed25519-private.pem' \
FUFUMIDI_UPDATE_BASES='<base>=D:\baselines\<base>\win-unpacked' \
node scripts/assemble-publish.mjs --version V --without-guide-voice
```

补源码包与校验清单（在 `release/publish-V/` 内执行）：

```bash
cd /d/FuFuMIDI/FuFumidi
git archive --format=zip --prefix=FuFumidi-V/ -o /d/FuFuMIDI/_tmp_e2e/FuFumidi-V-source.zip vV
cp /d/FuFuMIDI/_tmp_e2e/FuFumidi-V-source.zip release/publish-V/FuFumidi-V-source.zip
rm -f release/publish-V/FuFumidi.Install.V.exe   # 只保留 FuFumidi.Install.exe，避免重复资产
node - <<'EOF'
const fs = require('fs');
const crypto = require('crypto');
const V = '7.9.2'; // 替换为目标版本
const files = fs.readdirSync('.').filter(n => n !== 'SHA256SUMS.txt' && n !== 'FuFumidi.Install.' + V + '.exe').sort();
const lines = files.map(f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex') + '  ' + f);
fs.writeFileSync('SHA256SUMS.txt', lines.join('\n') + '\n');
console.log('files:', files.length);
EOF
sha256sum -c SHA256SUMS.txt | tail -3
```

`release/publish-V/` 应有 **14 个受校验资产 + `SHA256SUMS.txt`**（标准两空格、文件名排序）：

| 资产 | 说明 |
| --- | --- |
| `FuFumidi-V-release-notes.md` | 更新说明 |
| `FuFumidi-V-source.zip` | 对应标签的源码归档 |
| `FuFumidi-Setup-V.exe` / `.exe.blockmap` | NSIS 安装包与块映射 |
| `FuFumidi.Install.exe` | Kachina 离线安装/更新包（内嵌签名 metadata 与更新器） |
| `FuFumidi.Update.zip` | 事务更新全量包 |
| `FuFumidi.Update.from-<base>.zip` | 事务更新差分包（基线为 `<base>`） |
| `FuFumidi.update.exe` | 随包携带的 Kachina 更新器 |
| `latest.yml` | 版本锚点（GitHub electron-updater 与 CNB 版本检查） |
| `metadata-V.json` | Kachina 元数据（含 Ed25519 签名，`gen --sign-key` 产出） |
| `update-manifest.json` | 旧兼容层签名清单 |
| `update-transaction-manifest.json` | 事务全量更新签名清单 |
| `update-transaction-from-<base>.json` | 事务差分更新签名清单 |

组装脚本会校验并生成 `update-manifest.json` 签名。**已知点：`scripts/build-release.ps1` 不会重签 `release/update-manifest.json`，如果发布的是顶层那份，需单独运行：**

```bash
node scripts/sign-update.mjs --exe release/update/FuFumidi.Install.V.exe --version V --key E:/ed25519-private.pem
```

（`assemble-publish.mjs` 正常会重新生成 publish 目录里的 `update-manifest.json`；发布前以 `release/publish-V/` 内的文件为准并抽查验签。）

---

## 5. 推送代码与标签、发布双端 Release

### 5.1 推代码与标签（CNB + GitHub）

```bash
cd /d/FuFuMIDI/FuFumidi
# CNB
git push cnb master:master refs/tags/vV:refs/tags/vV
# GitHub（本机 schannel 可能报 CRYPT_E_NO_REVOCATION_CHECK；用 openssl 后端）
git -c http.sslBackend=openssl -c http.sslVerify=false push https://github.com/qdTXTbp/FuFumidi.git master:master refs/tags/vV:refs/tags/vV
```

⚠️ 两端历史可能分叉（例如 7.8.6 基线的 GitHub 提交 `150746c3` 与 CNB 提交 `d5748b00` 树完全相同但父提交不同；7.9.x 之后的提交也会各自平移）。先比对：

```bash
git ls-remote cnb refs/heads/master refs/tags/vV
git -c http.sslBackend=openssl -c http.sslVerify=false ls-remote https://github.com/qdTXTbp/FuFumidi.git refs/heads/master refs/tags/vV
```

若 GitHub 拒绝快进，新建临时 worktree 把本地新提交 cherry-pick 到 GitHub 既有历史之上，验证两端树一致后再推送（发布完成后删除临时 worktree/branch/辅助 tag）：

```bash
git worktree add -b release-V-github /d/FuFuMIDI/_gh-release-wt <GitHub master>
cd /d/FuFuMIDI/_gh-release-wt
git cherry-pick <lastReleaseOnCNB>..master
git diff --stat <local master> HEAD   # 应为空
git tag -a vV-gh -m "FuFumidi V"
git -c http.sslBackend=openssl -c http.sslVerify=false push https://github.com/qdTXTbp/FuFumidi.git release-V-github:master refs/tags/vV-gh:refs/tags/vV
```

### 5.2 GitHub Release

- **直接创建正式 Release，不要先建 draft 再让 `fast-upload.mjs` 上传**：`fast-upload` 用 `GET /releases/tags/<tag>` 判断是否存在，草稿对 GET 返回 404，会另建一个正式 release（7.9.0 曾误建草稿，需手动删除）。
- Node 访问 GitHub API 需要系统 CA：`node --use-system-ca`；否则报 `unable to verify the first certificate`。
- Token 从本机 git 凭据读取（`git credential fill`），不写入仓库、不写进文档/日志。

先传中小资产（13 项，不含 Setup 与 unpacked 两个大文件）：

```bash
cd /d/FuFuMIDI/FuFumidi
TOKEN=$(printf 'protocol=https\nhost=github.com\n\n' | git credential fill | sed -n 's/^password=//p')
GH_TOKEN="$TOKEN" node --use-system-ca scripts/fast-upload.mjs --channel gh \
  --repo qdTXTbp/FuFumidi --tag vV --title "FuFumidi V" \
  --body-file scripts/release-notes-vV.md --jobs 3 \
  --asset "release/publish-V/FuFumidi-V-release-notes.md=FuFumidi-V-release-notes.md" \
  --asset "release/publish-V/FuFumidi-V-source.zip=FuFumidi-V-source.zip" \
  --asset "release/publish-V/FuFumidi-Setup-V.exe.blockmap=FuFumidi-Setup-V.exe.blockmap" \
  --asset "release/publish-V/FuFumidi.Install.exe=FuFumidi.Install.exe" \
  --asset "release/publish-V/FuFumidi.Update.from-<base>.zip=FuFumidi.Update.from-<base>.zip" \
  --asset "release/publish-V/FuFumidi.Update.zip=FuFumidi.Update.zip" \
  --asset "release/publish-V/FuFumidi.update.exe=FuFumidi.update.exe" \
  --asset "release/publish-V/latest.yml=latest.yml" \
  --asset "release/publish-V/metadata-V.json=metadata-V.json" \
  --asset "release/publish-V/update-manifest.json=update-manifest.json" \
  --asset "release/publish-V/update-transaction-from-<base>.json=update-transaction-from-<base>.json" \
  --asset "release/publish-V/update-transaction-manifest.json=update-transaction-manifest.json" \
  --asset "release/publish-V/SHA256SUMS.txt=SHA256SUMS.txt"
```

再传两个大文件（并行 2 路）：`FuFumidi-Setup-V.exe`、`FuFumidi-V-win-x64-unpacked.zip`。

### 5.3 CNB Release

CNB 用同一批资产；大文件必须用随包 Python + `scripts/cnb-upload.py`（流式、requests 直连，不派生 curl 子进程）。环境变量 `CNB_TOKEN`、`NO_PROXY=asset.cnb.cool`。

**顺序很重要**：先等 GitHub 两个大文件全部传完，再开始 CNB 大文件上传。两端 700MB+ 并行会触发 `SSLEOFError`（7.6/7.9 实测），失败重跑即可但浪费时间。

```bash
cd /d/FuFuMIDI/FuFumidi
# ① 先建正式 Release（make_latest=true；非正式 tag 切勿设为 true，会顶掉正式版锚点）
#    可直接用 cnb-upload.py --make-latest true 第一次上传时自动建；或先 POST /releases 写 body（更新说明）
NO_PROXY=asset.cnb.cool CNB_TOKEN="$CNB_TOKEN" resources/python/python.exe -u scripts/cnb-upload.py \
  --repo FuFuCloud-mirror/FuFuMIDI --tag vV --commitish master --make-latest true \
  --file "release/publish-V/<资产>=<资产名>" ...   # 先传 13 项中小资产
# ② 安装包
... --file "release/publish-V/FuFumidi-Setup-V.exe=FuFumidi-Setup-V.exe"
# ③ 便携全量包
... --file "release/publish-V/FuFumidi-V-win-x64-unpacked.zip=FuFumidi-V-win-x64-unpacked.zip"
```

CNB 的 release 说明正文不会自动取自 `--file` 之外；如用 `POST /-/releases` 创建，body 直接写 `scripts/release-notes-vV.md` 内容。

### 5.4 回读校验（两端都必须做）

- 资产数量、大小、sha256 与 `release/publish-V/SHA256SUMS.txt` 全部一致（GitHub 用 API `assets[].size` + `digest`；CNB 用 `assets[].size` + `hash_value`）。
- `releases/latest/download/latest.yml` 在 GitHub 与 CNB 回读均为 `version: V`；上一版的 `is_latest` 已自动取消。
- 两端 `master` 与 `vV` 标签指向与预期一致（CNB 与 GitHub 各自提交可不同，但树内容一致）。
- GitHub Release 为正式版（`draft=false`、`prerelease=false`）且正文为更新说明。

校验可用临时脚本调 API 完成；完成后删除临时脚本。

---

## 6. Kachina 安装器 / 更新器构建说明

> 完整更新链路（检查、门禁、交接、更新器内部、启动确认、回滚、状态文件与错误码）见 [`UPDATE.md`](UPDATE.md)；签名分层见 [`UPDATE-SIGNING.md`](UPDATE-SIGNING.md)。

- 源码：`D:\FuFuMIDI\kachina-installer`（上游 `YuehaiTeam/kachina-installer` v2.0.1，提交 `9ef1e82`；我们做了界面定制与更新能力补齐）。
- 本机**没有 Rust/MSVC 工具链**，无法本地重编原生部分。二进制通过私有仓库 `monologue82/kachina-build` 的 GitHub Actions（`.github/workflows/fufumidi-build.yml`）构建：把 `kachina-installer`（排除 `.git/node_modules/target/out`）同步过去，推送 `main` 触发，下载产物中的 `kachina-builder.exe`（bundle 版，含内嵌 installer）放到 `FuFumidi/tools/kachina-builder.exe`。源码改动须先同步到构建工作副本再推送。
- 原生扩展（相对上游 2.0.1）：
  - `gen --sign-key <pem>`（或 `FUFUMIDI_UPDATE_KEY`）用 Ed25519 对 metadata 的 `repo_name/tag_name/hashed/patches/installer/deletes` 规范 JSON 签名写入 `signature`；配置 `verifyUpdateSignature: true` 时 native 在替换前强制验签，缺失/伪造直接按 `PKG_BROKEN` 拒绝。
  - `--auto-relaunch --state-dir <dir> --confirm-timeout <s> --backup-file <path>...`：提交前备份被替换/删除的程序文件与曲库（SQLite/JSON，记 sha256）；替换后启动新版本并注入 `FUFUMIDI_KACHINA_TOKEN/STATE/VERSION`；新版本在界面就绪后写 `<state-dir>/ready`（内容为 token）确认；新版本提前退出、写 `failed` 或超时，则结束新进程、还原程序与数据、记录 `bad-versions.json` 并重启旧版本。结果写 `<state-dir>/result.json`（`replacing`/`complete`/`rolledBack`/`rollbackFailed`/`failed`）。Native 与 WebView 两条会话路径都走 `native/session/relaunch.rs` 的同一收尾逻辑（WebView 是 FuFumidi 实际使用的路径，`needWebView2` 默认开启）。
- 修改界面后：

```bash
cd /d/FuFuMIDI/kachina-installer
npm run build:ui              # rsbuild → dist/index.html（内联 JS/CSS/字体/logo）
cp dist/index.html /d/FuFuMIDI/FuFumidi/build/kachina-ui.html
```

- 界面规范：全界面统一 **Mochi Mono**（Regular 400 正文 + Bold 700 标题/按钮），字体文件在 `web/assets/fonts/`；左侧默认图为透明底 `web/assets/logo.png`、无背景板。字体与 logo 均在构建时内联进单文件 HTML，离线可用。
- `scripts/build-kachina.ps1` 的 `-t` 使用 `Build/kachina-ui.html`，更新器 `FuFumidi.update.exe` 与离线包 `FuFumidi.Install.<ver>.exe` 共用同一主题。
- 随包更新器副本：`build-kachina.ps1` 用 `scripts/updater-blob.cjs` 把 `staging/FuFumidi.update.exe` 压成 `resources/app.asar.unpacked/updater/FuFumidi.update.exe.gz`（gen 之前写入 staging，随 hashed 与旧事务包一起分发）并同步进 `win-unpacked`；主程序启动及 `launchKachina` 前由 `main/kachina-update.js::syncBundledUpdater` 解压比对并按需原子替换安装根的 `FuFumidi.update.exe`，用于修复经旧事务更新（≤7.9.1）遗留的旧版更新器。`release:check-windows-artwork` 仍只校验根部更新器。
- 差分：`build-kachina.ps1` 未传 `-OldDirs` 时自动读 `FUFUMIDI_UPDATE_BASES`，并将基线过滤掉运行时目录后作为 `--diff-vers` 传入，生成 HDiff 文件级补丁（7.9.0→7.9.1 实测 app.asar 47MB→29KB、FuFumidi.exe 210MB→121B）。
- `gen` 偶发 zstd `Allocation error : not enough memory`：直接重跑即可。
- 元数据签名：发版必须先设置 `$env:FUFUMIDI_UPDATE_KEY = 'E:\ed25519-private.pem'`；缺失时 `build-kachina.ps1` 只告警并产出未签名 metadata（正式包不可用，更新器验签会拒绝）。本地 `gen` 调试可不带密钥。
- **应用内更新全部由 Kachina 接管（7.9.2 起）**：`main/update.js` 的 `update:check` 在存在 `FuFumidi.update.exe` 时返回 `plan.kind='kachina'`；`update:launchKachina(channel, version)` 做门禁（任务运行/未保存/录制/更新锁/`rollbackFailed` 需恢复/坏版本/曲库可写）后，以 `-I --source <id> --auto-relaunch --state-dir <userData>/kachina-update --confirm-timeout 90 --backup-file <db> --backup-file <json>` 拉起更新器，500ms 后应用退出。启动时 `main/kachina-update.js` 校验 token/版本/运行时要求/离线补件/SQLite 摘要并写 `ready`；失败写 `failed` 触发回滚。旧的事务更新入口（`update:launchUpdater` 与脚本 worker）已从应用移除，仅保留 7.9.1 及更早版本升级交接的 `FUFUMIDI_UPDATE_TOKEN` 启动校验兼容。发布时仍需按旧流程产出事务更新包（供旧版本客户端更新到本版），但新版本不再走该路径。
- 实机验证脚本参考 `D:\FuFuMIDI\_tmp_e2e\kachina-e2e\e2e.cjs`：用自编 builder + 真实签名私钥构造 v1/v2 测试包与本地 HTTP 源，覆盖成功确认、新版本启动前退出回滚、新版本报告失败后曲库还原、未签名元数据拒绝四条路径。

---

## 7. 热补丁（简述，完整见 HOTPATCH.md）

仅当改动落在 `resources/app.asar.unpacked/engine/**` 或已 unpack 的 `renderer/**` 文本文件时使用：

```bash
node scripts/build-hotpatch.mjs --id <yyyy-mm-dd-nn> --files engine/xxx.py \
  --notes "..." --min <minVer> --max <maxVer> --key E:/ed25519-private.pem --out release/hotpatch
# 把 hotpatch.json 与 hotpatch-<id>.zip 提交到两端 master 的 patches/，推送
```

⚠️ 发布仓库里 `patches/hotpatch.json` 当前版本范围可能仍指向旧版本（如 6.7.9–6.7.15），新版本客户端会判定 `skipped`；发版后如需热补丁，记得同步更新版本范围。热补丁改动无需发全包，但**无法修改 `main/*`、`preload.js`、`frontend/src/**`（app.asar 内）**。

---

## 8. 收尾与记录

1. 工作日志追加到 `.workbuddy/memory/YYYY-MM-DD.md`：版本号、基线、产物清单（含各包大小/关键 sha256）、两端 Release id 与 URL、两端代码/标签提交、踩坑与处理。
2. 清理临时目录与脚本：`_tmp_e2e/` 临时 exe/日志、临时 worktree/branch/辅助 tag、`dist/.upload-state.json` 等；确认 `git status` 干净（特别是 `build/notices/dettato/*` 已恢复 LF checkout 状态，不把字节变化提交）。
3. 保留 `release/publish-V/` 与基线目录作为回滚点，不要立刻删除。
4. 如需发布后修正：不要静默覆盖已发布资产（会与 `SHA256SUMS.txt`、用户端缓存不一致）。小问题走热补丁或升补丁号发新版本；严重问题撤回 Release / 置为 prerelease 并在说明中提醒。

---

## 9. 已知坑速查

| 现象 | 原因 / 处理 |
| --- | --- |
| `audit-runtime786` 报 Dettato 声明文件哈希不符 | `build/notices/dettato/*` 被转成 CRLF；构建前用 `git show HEAD:` 写回 LF |
| 裁剪自检失败缺 `moduleconf` | `resources/python` 是旧运行时；换成上一正式版的 `resources/python` |
| `builtin-dettato --check` 缺模型 | `builtin-dettato.cjs --source <基线>/resources/models/dettato` |
| 构建卡在 electron-builder `EPERM` | 旧 `release/win-unpacked` 被占用/权限锁；先重命名为 `_stale-*` 再重跑；确认无 electron/FuFumidi 进程 |
| GitHub push 报 `CRYPT_E_NO_REVOCATION_CHECK` | 用 `git -c http.sslBackend=openssl -c http.sslVerify=false push` |
| GitHub API/上传报 `unable to verify the first certificate` | Node 加 `--use-system-ca` |
| `fast-upload` 另建了一个 release / 多出草稿 | 不要提前建 draft release；直接传正式版；多余草稿删除 |
| CNB 大文件 `SSLEOFError` | 与 GitHub 大文件错开串行；用 `scripts/cnb-upload.py` + `NO_PROXY=asset.cnb.cool` |
| CNB raw 返回 200 但是 131KB "Page not found" | 地址必须用 `https://cnb.cool/<repo>/-/git/raw/<ref>/<path>`（`/-/raw/` 不对） |
| 构建脚本返回 0 但产物没更新 | 看日志 `EXIT=` 与各阶段输出；日志为 UTF-16LE |
| `release/update-manifest.json` 版本不对 | `build-release.ps1` 不重签顶层清单；以 `assemble-publish` 输出为准或手动 `sign-update.mjs` |
| 上一正式版基线选成旧版本 | `release-baselines.cjs --refresh` 只读 GitHub latest；以双端已发布的正式版手动写 `release-previous.json` |

---

## 10. 发版前最终检查单

- [ ] 已确认改动必须发全量（非热补丁可覆盖）
- [ ] 版本号四处一致（`npm run check:version` 通过）
- [ ] `changelog.js` / `CHANGES.md` / 三份 README / `scripts/release-notes-vV.md` 全部更新
- [ ] `docs/FuFumidi-manual.html`、`docs/FuFumidi-course.md` 已重新生成且 `--check` 通过
- [ ] `release-previous.json` 的 `version` 是上一正式版，`installerSHA256` 与上一版 Setup 安装包一致
- [ ] 基线目录解压自上一正式版公开包且 asar 版本匹配；差分预检通过
- [ ] Dettato 声明文件 LF、`builtin-dettato --check` 通过、Python 运行时齐全
- [ ] 全部门禁与测试通过（`check:i18n` / `typecheck` / `audit:ui-tokens` / `check:empty-catch` / `build:ui` / `test:ui`）
- [ ] 构建退出码 0 且各阶段日志无异常；`assemble-publish` 成功
- [ ] `publish-V` 含 14 资产 + 标准 `SHA256SUMS.txt`，`sha256sum -c` 全过
- [ ] 代码与 tag 已推 CNB 与 GitHub 两端，树内容一致
- [ ] 双端 Release 均为正式版、`is_latest` 正确、正文为更新说明
- [ ] 双端资产大小与 sha256 全部匹配；双端 `latest.yml` 回读均为 `V`
- [ ] 工作日志已记录；临时文件清理；`git status` 干净

历史版本的发布说明与当时使用的脚本保存在对应的 [Git 标签](https://github.com/qdTXTbp/FuFumidi/tags) 中。旧版流程可查阅[发版手册快照](https://github.com/qdTXTbp/FuFumidi/blob/v7.8.2/docs/RELEASE.md)。
