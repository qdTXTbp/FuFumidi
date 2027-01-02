# 应用更新机制（Kachina 全量接管）

> 自 7.9.2 起，FuFumidi 的应用内更新全部交给随包携带的 Kachina 更新器
> （`FuFumidi.update.exe`）：应用只负责「检查版本 → 门禁 → 交接 → 启动校验 → 就绪回执」，
> 下载、验签、增量/差分重建、原子替换、重启确认与回滚都在更新器内完成。
> 旧的事务更新（`update:launchUpdater` 与脚本 worker）已从应用移除，仅在启动侧保留
> 对 7.9.1 及更早版本升级交接的 `FUFUMIDI_UPDATE_TOKEN` 兼容。
> 发布步骤见 [`RELEASE.md`](RELEASE.md)，签名细节见 [`UPDATE-SIGNING.md`](UPDATE-SIGNING.md)。

## 0. 全链路一览

```
发布侧 build-kachina.ps1：gen --sign-key 签名 metadata → pack 离线包 FuFumidi.Install.exe
        │
应用 update:check：CNB latest.yml / GitHub API 双源解析 → plan {kind:'kachina'|'installer'}
        │ 用户确认
应用 update:launchKachina：门禁检查 → prepareLaunch（曲库落盘 + 备份清单）
        │  spawn: -I --source <id> --auto-relaunch --state-dir <dir> --confirm-timeout 90 --backup-file ...
        │  500ms 后 app.quit()（更新锁随进程释放）
        ▼
Kachina 更新器（WebView 静默路径）
  拉取打包元数据 → Ed25519 验签 → 写 pending → 下载/差分重建到 staging
  → prepare_backup（程序文件 + --backup-file 曲库，记 sha256）→ 原子提交 → 清理 staging
        │  handle_auto_relaunch
        ├─ 成功：spawn 新版本（注入 TOKEN/STATE/VERSION）→ 轮询 ready / failed / 进程退出 / 超时
        │      ready == token → 写 result complete、清备份、删 pending/ready
        │      失败/超时/提前退出 → kill 新进程 → 还原程序与曲库 → bad-versions.json
        │                          → result rolledBack → 重启旧版本
        └─ 提交前失败（验签/下载等）→ result failed → 重启旧版本（无备份可还原）
新版本启动：FUFUMIDI_KACHINA_TOKEN → kachina-update.verifyStartup（令牌/版本/运行时/离线补件/曲库摘要）
        │  通过后正常建窗；app:ui-ready → acknowledge 写 ready（token）→ db.commitUpdate → 离线补件恢复
        │  失败 → reportFailure 写 failed 后 exit(1) → 更新器回滚
```

## 1. 发布侧（应用拿到的包是怎么来的）

1. `scripts/build-release.ps1 -Version x.y.z`：先出 `release/win-unpacked`，再调用 `scripts/build-kachina.ps1`。
2. `build-kachina.ps1`：
   - 拷贝 `win-unpacked` 到 staging（排除 `resources/python|models|wallpapers|wallpaper-thumbs`），`scripts/update-offline.cjs` 准备离线补件；
   - `pack -c Build/kachina.config.json -o <staging>/FuFumidi.update.exe` 生成更新器；
   - `gen -j 4 -i <staging> -m metadata-x.y.z.json -o hashed-x.y.z -r qdTXTbp/FuFumidi -t x.y.z [--diff-vers <过滤后的旧版目录>] --sign-key <pem> -u <staging>/FuFumidi.update.exe -p FuFumidi.update.exe`；
     - `--sign-key`（或环境变量 `FUFUMIDI_UPDATE_KEY`）给 metadata 的 `repo_name/tag_name/hashed/patches/installer/deletes` 规范 JSON 签名，写入 `signature`；缺失时只告警，产出未签名 metadata，正式客户端会拒绝；
     - `FUFUMIDI_UPDATE_BASES` 自动生成与 staging 同构的过滤旧版目录并作为 `--diff-vers` 传入，产出 HDiff 文件级补丁；
   - 把 gen 回写过配置的更新器同步回 `win-unpacked/` 与 `release/update/`（NSIS 打包前必须完成，否则安装包里是旧更新器）；
   - `pack -c ... -m metadata-x.y.z.json -d hashed-x.y.z -o FuFumidi.Install.x.y.z.exe` 生成离线包（打包模式下 metadata、文件块、补丁都在一个 exe 里）。
3. `build-release.ps1` 还会用 `scripts/build-update-transaction.cjs` 产出旧版客户端用的 `FuFumidi.Update.zip` / 差分包与签名清单，并打 NSIS；`assemble-publish.mjs` 统一校验、生成 `update-manifest.json` 并汇总 14 项资产 + `SHA256SUMS.txt`。
4. 双端上传（GitHub Releases / CNB Releases），发布后 `latest.yml`、`metadata`、`FuFumidi.Install.exe` 生效。`Build/kachina.config.json` 必须保持 `"verifyUpdateSignature": true`。

## 2. 检查更新（`main/update.js::update:check`）

- 同时查询 CNB（`latest.yml`，beta 通道为 `releases/download/beta/latest.yml`）与 GitHub API（多镜像回退），按通道过滤预发布后取版本更高者（同版本优先 GitHub 以取 release 说明）。正式通道硬拒测试版（CNB 锚点被测试版污染时忽略该源）。
- 通道以 `settings.update_channel` 为准（旧客户端残留的 localStorage 不生效）。
- 计划 `plan`：
  - 安装目录存在 `FuFumidi.update.exe`（且 win32）→ `{ kind: 'kachina', bytes }`；
  - 缺失（便携包等）→ `{ kind: 'installer', bytes }`，前端退回打开发布页下载完整安装包。
- 前端 `App.vue`（启动后自动检查）与 `SettingsPanel.vue`（手动检查）弹确认框；已是最新或远端更旧都有对应文案；`updatePrompt()` 只区分 kachina / installer 两种方式，不再出现“差分包/兼容更新器”。

## 3. 门禁与交接（`main/update.js::update:launchKachina(channel, version)`）

按顺序检查，任一失败都**不退出应用**并把锁释放：

| 条件 | 返回码 |
| --- | --- |
| 非 Windows 或非打包版 | `MANUAL_INSTALL` |
| 长任务中心有 running 任务 | `TASKS_RUNNING` |
| 进程内更新锁已被占用 | `BUSY` |
| 安装目录缺 `FuFumidi.update.exe` | `COMPAT_MISSING` |
| 上次结果 `rollbackFailed` | `RECOVERY_REQUIRED` |
| 上次结果 `rolledBack` 且同目标版本；或 `bad-versions.json` 含目标版本 | `ROLLED_BACK_VERSION` |
| `prepareLaunch` 中 `db.ensurePersisted()` 返回 false / 抛错（曲库写不了盘） | `UPDATE_FAILED` |
| spawn 抛错或子进程 `error` 事件 | `UPDATE_FAILED` |

- `prepareLaunch({ app, db })`（`main/kachina-update.js`）：创建 `<userData>/kachina-update`，清掉旧的 `ready`/`failed`，确保曲库已落盘，收集要备份的数据文件 `[dbPath, jsonPath]`。
- 选源：`orderedUpdateSources(ch)` 取首位 id（`download_source` 默认自动→国内优先 `cnb`，全球优先 `github`；可选手选线路提到最前；beta 通道 id 加 `-beta` 后缀）。源 id 必须与 `Build/kachina.config.json` 的 `source[].id` 一致。
- 拉起参数：
  `FuFumidi.update.exe -I --source <id> --auto-relaunch --state-dir <userData>/kachina-update --confirm-timeout 90 --backup-file <dbPath> --backup-file <jsonPath>`
  `-I` = 非交互（隐藏 WebView 窗口自动开始）；spawn 成功 500ms 后 `app.quit()`，更新锁保持到进程退出。
- 前端启动失败提示 + `installerFallback.offer(...)`（`UPDATE_FAILED` 时由用户确认后打开发布页）；设置页保留「打开完整安装包下载页」。

## 4. 更新器内部（`kachina-installer` 自编版）

源码：`D:\FuFuMIDI\kachina-installer`；二进制：`FuFumidi/tools/kachina-builder.exe`（由私有仓库 `monologue82/kachina-build` Actions 构建，产物替换后随 `pack` 进入更新器/安装包）。相关原生扩展：

- **元数据验签**：`gen --sign-key <pem>` 签名；`RepoMetadata::verify_update_signature` 用内嵌公钥（与 `main/update_sign.js` 同一把）校验。`project.verifyUpdateSignature`（对应 JSON `verifyUpdateSignature`）为 true 时，`run_dfs_install` 在 `pick_metadata` 后立即验签，失败返回 `PKG_BROKEN`。
- **自动更新模式**：`--auto-relaunch --state-dir <dir> --confirm-timeout <s> --backup-file <path>...`（CLI 隐藏参数）。
  - `run_dfs_install`：写 `<state>/pending.json`（目标版本、安装路径、主程序名）；
  - `dfs_staged` 提交前：`prepare_backup` 把本次所有会被替换/删除的程序文件与 `--backup-file` 数据复制到 `<state>/backup/files|data`，记录 sha256，写 `backup/manifest.json`（随机 token、版本、程序/数据清单）与 `result.json {phase:"replacing"}`，清旧 `ready/failed`；
  - 提交阶段：`prepare_process` 在 `auto_relaunch` 下最多等旧应用退出 10s（40×250ms）；随后原子替换；
  - 收尾：Native（`host/native.rs`）与 WebView（`session/commands.rs::handle_start`）两条路径都调用 `session/relaunch.rs::handle_auto_relaunch`——FuFumidi 未关闭 `needWebView2`，实际命中 **WebView 路径**，处理完 `handle.close()` 退出进程。
- `finish_update`：spawn 新版本（`CREATE_NEW_PROCESS_GROUP`，注入 `FUFUMIDI_KACHINA_TOKEN/STATE/VERSION`），每 200ms 轮询：
  - `<state>/ready` 内容 == manifest.token → 成功：删 `ready/failed/pending` 与 backup，写 `result.json {phase:"complete"}`；
  - `<state>/failed` 非空 → 失败；子进程提前退出/被关闭 → 失败；超过 `confirm_timeout`（默认 90s，最小 5s）→ 失败；
  - 失败：`kill` 新进程 → 等 600ms → `restore_backup`（还原程序文件；新增文件删除；数据文件按 sha256 备份还原）→ `bad-versions.json` 追加版本 → 写 `rolledBack` → 再次启动旧版本；还原有任何失败则写 `rollbackFailed` 并保留备份。
- 提交前失败（验签/下载/替换失败）：`abort_update` 若存在备份清单则按回滚流程还原；否则 `relaunch_current` 重启旧版本并写 `result.json {phase:"failed", reason}`。
- 取消 / 无需更新（`already_latest`）：`relaunch_current` 重启当前版本并写 `complete`/`failed`。
- 中途关闭更新器窗口（`--auto-relaunch` 模式，见 `host/mod.rs::request_close`）：
  - 下载/暂存阶段（尚未开始替换，取消可用）：弹确认框；确认取消后取消令牌生效，本次更新中止并**自动重新启动旧版本**（程序文件未动，`result.json` 记 `failed`/`update cancelled`）；
  - 提交替换开始后到等待新版本就绪确认（取消不可用）：关窗请求被忽略，更新器继续完成替换与 `ready`/超时回滚，结束后自行关闭窗口并拉起对应版本；
  - 若更新器进程被外部强杀（任务管理器/断电）：未到替换阶段时旧版文件完好，手动启动旧版即可；替换完成后新版本文件已在盘上，手动启动新版本即可，但失去自动回滚保护（备份留在 `backup/`，下次更新前会重建，下次启动不会因 `replacing` 状态被拦截）。

### 4.1 更新器自身的更新

更新器二进制有两层保障，不需要独立的自更新通道或单独发更新器：

1. **Kachina 更新时自替换**：`gen -u <staging>/FuFumidi.update.exe -p FuFumidi.update.exe` 会把更新器从普通文件列表里剔除，作为独立的 updater 任务编进 metadata/离线包；应用内更新在替换程序文件的同时替换正在运行的 `FuFumidi.update.exe`（`self_replaced` + 延迟清理 staging），更新完成后安装根的更新器就是新版本随包的二进制。
2. **主程序启动/拉更新前同步随包副本（自愈）**：
   - 发布侧 `build-kachina.ps1` 在 `gen` 之前把当次更新器 gzip 成 `staging/resources/app.asar.unpacked/updater/FuFumidi.update.exe.gz`（脚本 `scripts/updater-blob.cjs`），作为普通 hashed 文件进入每次更新，并在 gen 后同步进 `win-unpacked`（NSIS 与旧事务更新包都会带上）。用 gzip 是为了让它与根部更新器字节不同，不被 gen 的 updater 去重逻辑从 `hashed` 剔除；
   - 主程序 `main/kachina-update.js::syncBundledUpdater`：在应用启动（`main.js`，拿到日志之后）以及 `update:launchKachina` 启动更新器前，读取 `resources/app.asar.unpacked/updater/FuFumidi.update.exe.gz` → gunzip → 与安装根 `FuFumidi.update.exe` 比较 sha256；一致则不动，不一致（缺失/旧版/被改）则写临时文件并原子 rename 替换；
   - 更新会话启动确认期（存在 `FUFUMIDI_KACHINA_TOKEN` / `FUFUMIDI_UPDATE_TOKEN`）跳过同步，此时更新器正在运行且刚完成自替换；非 win32 / 非打包版跳过；随包副本损坏或替换失败返回 `ok:false` 且**保留旧更新器**，`launchKachina` 会以 `UPDATE_FAILED` 中止而不是拿不兼容的旧更新器去更新；
   - 覆盖场景：≤7.9.1 用户经旧事务更新升到 7.9.2 时旧事务白名单不替换根部更新器，首次启动 7.9.2 时即由该同步把 2.0.1 旧更新器换成随包新版；之后每次 Kachina 更新也会同时更新根部更新器与随包副本。

## 5. 新版本启动校验与就绪回执（`main/kachina-update.js` + `main.js`）

- 启动时环境变量分支：
  - `FUFUMIDI_KACHINA_TOKEN` → `KachinaUpdate.verifyStartup`：
    1. `FUFUMIDI_KACHINA_STATE` 与 token 必填，token 必须等于 `<state>/backup/manifest.json` 里的 token；
    2. manifest.version 必须等于 `app.getVersion()`；
    3. `checkRuntimeRequirements(root, app.asar)`（Python 运行时/清单，缺则拒绝）；
    4. `Offline.applicable(version)` 时 `Offline.preflight(root, dataRoot)`（离线补件）；
    5. 数据目录可读、曲库 `db.status()` 正常；若 manifest 记录该曲库文件原有内容，则 `db.verifyUpdateDatabase(dbFile, entry.sha256)` 校验 SQLite 摘要；
    6. 任一失败 → `reportFailure` 写 `<state>/failed` 后 `app.exit(1)`，更新器随即回滚。
  - `FUFUMIDI_UPDATE_TOKEN` → `update-transaction.verifyStartup` / `acknowledge`（**仅** 7.9.1 及更早版本的旧事务更新器升级交接用）。
- 正常启动后监听 `app:ui-ready`：Kachina 路径调用 `KachinaUpdate.acknowledge`——原子写 `<state>/ready`（内容为 token，先写临时文件再 rename）→ `db.commitUpdate()` 释放更新期只读保护（`main/db.js` 在检测到任一更新 token 环境变量时 holdPersistence）→ 若适用则 `Offline.resume` 恢复离线补件。写失败或抛错则 `reportFailure` + 退出，触发回滚。
- `main.js` 在启动校验通过前不刷新图标；ACK 后刷新（`refreshIcons(true)`）。
- `update:protectionStatus` 返回 `previousUpdate()`：先读 `<userData>/kachina-update/result.json`，读不到才回落旧位置 `<installRoot>/.fufumidi-update-result.json`（过渡兼容）。

## 6. 状态与结果文件

目录：`<userData>/kachina-update/`（`app.getPath('userData')`）。

| 文件 | 生产者 | 内容 / 用途 |
| --- | --- | --- |
| `pending.json` | 更新器（验签通过后） | 目标版本、exe 名、安装路径；仅用于失败/取消时重启旧版定位 |
| `backup/manifest.json` | 更新器（提交前） | `token`、`version`、`install_path`、`exe_name`、`program_files[]`（rel/existed/backup）、`data_files[]`（original/existed/backup/sha256）、`created_at` |
| `backup/files/`、`backup/data/` | 更新器 | 程序文件与曲库备份（成功后删除） |
| `result.json` | 更新器 | `{phase, version?, reason?, at}`；phase ∈ `replacing` / `complete` / `rolledBack` / `rollbackFailed` / `failed`；应用启动门禁与开始菜单提示读取 |
| `bad-versions.json` | 更新器 | 已回滚版本号数组，`launchKachina` 据此返回 `ROLLED_BACK_VERSION` |
| `ready` | 新版本应用 | token；更新器确认成功依据 |
| `failed` | 新版本应用 | `token\n错误详情`；更新器立即回滚依据 |

## 7. 错误码速查

- `MANUAL_INSTALL`：非 Windows/非打包版，引导用完整安装包。
- `TASKS_RUNNING` / `BUSY`：有任务/已有更新进行中。
- `COMPAT_MISSING`：便携包或更新器缺失。
- `RECOVERY_REQUIRED`：上次回滚未完成（`rollbackFailed`），需先恢复应用与曲库。
- `ROLLED_BACK_VERSION`：该版本曾启动失败并已回滚，阻止对同一版本再次自动更新；下一版本放行。
- `UPDATE_FAILED`：曲库不可写、spawn 失败等；前端弹 `updateFailure` 并可打开发布页兜底。
- 更新器内部：`PKG_BROKEN`（含签名无效/缺失）、元数据不可达、下载/空间/提交失败等 → `result.json` 对应 phase。

## 8. 验证与测试

- 单元/集成（Node）：
  - `test/swarm-update-delta-fallback.test.js` — `update:launchKachina` 参数、选源、门禁、锁释放、退出延迟；
  - `test/swarm-update-data-safety.test.js` — 曲库损坏回退 JSON、`ensurePersisted` 落盘/只读/抛错中止更新；
  - `test/swarm-update-preference-legacy.test.js`、`test/update-cnb-710.test.js` — `update:check` 的 CNB/GitHub 解析、通道守卫、plan 形态；
  - `frontend/tests/swarm-update-ui.test.js`、`frontend/tests/update-prompt.test.js` — 提示文案、兜底控制器与 SFC 接线；
  - `npm run test:update-sign` / `test:update-util` / `test:update-channel`；
  - 引擎侧原生 Rust 逻辑（`gen` 签名、`verify_update_signature`、`relaunch.rs`）通过 CI 构建与实机 E2E 验证。
- 实机 E2E：`D:\FuFuMIDI\_tmp_e2e\kachina-e2e\e2e.cjs`（本机测试夹具，不入库）用自编 builder + 真实私钥构造 v1/v2 测试包与本地 HTTP 源，覆盖：
  1. 正常更新 + 新版本写 `ready` → `complete`，文件换新、备份清理；
  2. 新版本未确认提前退出 → `rolledBack`，程序还原、`bad-versions.json` 记录；
  3. 新版本写 `failed` 且曲库被改脏 → 回滚后程序与曲库（`--backup-file`）均还原；
  4. 未签名 metadata → `PKG_BROKEN: missing metadata signature` 拒绝，文件未动、重启旧版。
- 发版前门禁：`npm run typecheck`、`npm run check:i18n`、`npm run audit:ui-tokens`、`npm run check:empty-catch`、`npm run check:version`、`npm run build:ui`、`npm run test:ui`。

## 9. 已知边界与后续

- 旧版（≤7.9.1）客户端仍用旧事务更新包升级；新版本不再消费 `FuFumidi.Update*.zip`，但发版时必须继续产出它们直到旧客户端退场。
- `main/update-transaction.js` 仍保留给启动交接兼容与 `checkRuntimeRequirements`，不再有 `update:launchUpdater`。
- Tauri 桥（`frontend/src/bridge/tauri.js`）仍保留旧 `launchUpdater` 字段，桌面 Electron 更新不走该分支。
- 本次改动涉及 `main/*` 与前端，必须发全包（无法走热补丁）；热补丁见 [`HOTPATCH.md`](HOTPATCH.md)。
- 发布时 `FUFUMIDI_UPDATE_KEY` 必须指向 `E:\ed25519-private.pem` 且 `Build/kachina.config.json` 的 `verifyUpdateSignature` 保持 `true`，否则新客户端会拒绝未签名 metadata。
