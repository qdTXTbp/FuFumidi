# 更新签名与验签

> FuFumidi 现在有**三层**不同用途的签名，别混：
> 1. **Kachina 更新 metadata 签名（Ed25519）** — 现行应用内更新主路径，更新器替换文件前强制验签；
> 2. **旧安装包签名清单 `update-manifest.json`（Ed25519）** — 旧版应用下载安装包 / 旧客户端兼容用；
> 3. **Authenticode** — Windows / SmartScreen 认发布者，见文末附录。
>
> 私钥统一在构建机 `E:\ed25519-private.pem`（不入库），公钥分别是 kachina 的
> `native/utils/metadata.rs::UPDATE_PUBKEY` 与主应用的 `main/update_sign.js::UPDATE_PUBKEY`（同一把）。

## 一、Kachina 更新 metadata 签名（现行主路径）

`scripts/build-kachina.ps1` 的 `gen` 传 `--sign-key $env:FUFUMIDI_UPDATE_KEY`（也可直接传 `--sign-key <pem>`），
builder 用 Ed25519 对 metadata 安全字段的规范 JSON 签名，写入 `RepoMetadata.signature`（标准 base64，64 字节）：

签名载荷（`native/utils/metadata.rs::RepoMetadata::signing_payload`）：

```json
{
  "repo_name": "...",        // 空字符串时省略
  "tag_name": "x.y.z",       // 必含
  "hashed": [ ...FileMeta ], // 必含
  "patches": [ ... ],        // 空时省略
  "installer": { ... },      // None 时省略
  "deletes": [ ... ]         // 空时省略
}
```

- 序列化后对**所有层级的对象键做升序排序**再紧凑输出，builder 与 native 共用同一实现，保证逐字节一致。
- 不纳入签名：`packing_info`、`data_split_hint`（pack 阶段会重写/计算），以及 `signature` 自身。
- 嵌入安装包时（`pack::embed_metadata_bytes`）只清空 `packing_info` 并排序键，`signature` 保留。

验签：

- `Build/kachina.config.json` 必须设 `"verifyUpdateSignature": true`（对应 native `ProjectConfig.verify_update_signature`）；
- native `run_dfs_install` 在 `pick_metadata` 之后调用 `verify_update_signature()`：缺签名、base64/长度非法、
  签名不匹配或公钥非法都会返回错误并附着 `PKG_BROKEN`，在写 `pending.json`/备份/替换之前就中止；
- 本地调试构建可不带 `--sign-key`，但该产物**不能发布**（正式客户端会以 `PKG_BROKEN` 拒绝）；
- 发布前抽查：`release/update/metadata-V.json` 的 `signature` 非空，且安装包内嵌入 metadata 带同一字段。

密钥轮换：更新 `UPDATE_PUBKEY`（native 与 JS 各一处）→ 发一次全量版（老版本只认老公钥，旧版用户升到新版后才用新公钥）。

## 二、旧安装包签名清单 `update-manifest.json`（兼容层）

> 现行新版本不再自己下载安装包做应用内更新；以下流程保留给 `update:download` 兼容路径与 ≤7.9.1 旧客户端。

签名对象（规范串，换行分隔，签的是串不是文件）：

```
fufumidi-update/v1
<version>
<fileName>
<sha256(安装包)>
```

`fileName` 必须等于下载资产名：kachina 更新器与兼容下载都指向 **`FuFumidi.Install.exe`**，
所以签名时固定 `--name FuFumidi.Install.exe`（beta 通道同名覆盖上传）。

`main/update.js` 的 `update:download`（兼容/手动下载）仍会：

1. 从 CNB latest/beta、GitHub latest/beta 及其镜像取 `update-manifest.json`；
2. 校验文件大小 + sha256；
3. 用 `main/update_sign.js` 内嵌公钥验 Ed25519 签名；
4. 失败 → 删除安装包，返回校验失败；成功才交给后续安装。

构建与上传按[发版手册](RELEASE.md)。从 6.0.0 起每次发版都必须带 `update-manifest.json`。

## 三、运行时兼容闸门

更新只替换程序文件，不搬运 `resources/python`。新版本在启动确认阶段读取自身
`runtime-requirements.json`（`runtimeApi: 1`、所需 Python ABI 与 `python3xx.dll`），
核对安装目录里已有的 `resources/python/python.exe` 与对应 DLL；缺失或不匹配即拒绝启动：

- 现行路径：`main/kachina-update.js::verifyStartup` 中调用 `checkRuntimeRequirements`，失败写 `failed` 并退出 → Kachina 回滚；
- 旧版交接路径（`FUFUMIDI_UPDATE_TOKEN`）：`main/update-transaction.js::verifyStartup` 中 fail-closed；
- 构造更新包前 `scripts/build-update-transaction.cjs` 会断言 `app.asar` 含该清单且解包 Python 符合要求。

### 构建预检

- `node scripts/check-asar-version.js <app.asar>` 检查包版本和入口页面实际加载的脚本。
- `node scripts/check-windows-artwork.cjs <解包目录> <更新器.exe>` 比对版本号、图标。
- `node scripts/build-update-transaction.cjs <解包目录> <输出目录> <目标版本> <旧版本>=<旧解包目录>` 检查目标/基线版本、运行时清单、RVC 与图标；失败时保留原有包与签名。
- 完整安装包与旧事务包共用同一份解包产物；未签名测试包只用于隔离验收，禁止发布。

## 四、密钥管理

- 私钥：`E:\ed25519-private.pem`（发版前设置 `FUFUMIDI_UPDATE_KEY`；绝不入库）。
  热补丁复用同一把密钥，签名串是 `fufumidi-hotpatch/v1`，见 [`HOTPATCH.md`](HOTPATCH.md)。
- 公钥：`main/update_sign.js::UPDATE_PUBKEY`（SPKI DER base64）与 `kachina-installer/native/utils/metadata.rs::UPDATE_PUBKEY`（32 字节原始公钥）。
- 测试：`npm run test:update-sign`（临时密钥对全路径）；Kachina metadata 验签与自动更新由实机 E2E 覆盖（见 [`UPDATE.md`](UPDATE.md)）。

---

# 附：Windows 代码签名（Authenticode）

> 这是**两层签名**里的另一层，别和上面的 Ed25519 混了：
> Ed25519 是「应用自己验更新包」的防篡改；Authenticode 是「Windows / SmartScreen 认发布者」。

## 需要什么

- 一张代码签名证书（`.pfx` + 密码，或云签名 / 硬件 token 的签名命令）。
- `signtool.exe`（Windows SDK 自带；electron-builder 的缓存里也有一份）。

## 两条路

**A. 交给 electron-builder 签（不推荐）**

```bash
CSC_LINK=/path/cert.pfx CSC_KEY_PASSWORD=*** npx electron-builder --win nsis --x64
```

它会给包里**每一个 exe** 调一次 signtool —— 本项目的 `resources/python` 里有 100+ 个 exe，
本机实测是**小时级**（这也是 `electron-builder.local-dir.yml` 当年把 python 挪出打包流程的原因）。

**B. 只签关键文件（推荐，几秒钟）**

```bat
:: 1) 先出目录（不压缩、不签名）
npx electron-builder --win --dir -c.directories.output=release-6.4.3 -c.electronDist=D:/FuFuMIDI/_electron-dist

:: 2) 签主程序 + 增量更新器（这两处才是用户双击 / 信任的对象）
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /f cert.pfx /p *** ^
  "release-6.4.3\win-unpacked\FuFumidi.exe" "release-6.4.3\win-unpacked\FuFumidi.update.exe"

:: 3) 用**已签名**的目录打安装包（--prepackaged 复用该目录，不再重新拷贝 / 覆盖）
npx electron-builder --win nsis --x64 --prepackaged "release-6.4.3\win-unpacked" -c.directories.output=release-6.4.3

:: 4) 签安装包本身
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 /f cert.pfx /p *** ^
  "release-6.4.3\FuFumidi Setup 6.4.3.exe"
```

要点：

- **第 2 步必须在第 3 步之前**：安装包是从 `win-unpacked` 里取的，先打后签会得到
  「安装包里装着未签名主程序」。
- 第 4 步之后**不要再改任何字节**：`update-manifest.json` 的 Ed25519 签名对象包含安装包的
  sha256，所以顺序是「签 Authenticode → 再 `node scripts/sign-update.mjs` → 上传」。
- 时间戳（`/tr`）务必带：证书过期后旧安装包仍能验证。

## 校验

```bat
:: Status 期望 Valid；signtool verify 退出码 0
powershell -NoProfile -Command "Get-AuthenticodeSignature 'release-6.4.3\FuFumidi Setup 6.4.3.exe' | Format-List Status,SignerCertificate"
signtool verify /pa /v "release-6.4.3\FuFumidi Setup 6.4.3.exe"
```

## 与打包流程的两个已知坑（2026-10-31 实测）

- 语言包裁剪会被环境守卫拦：electron-builder 要一次删掉 51 个 `locales/*.pak`，触发
  「单轮 ≥50 项删除需确认」。用 `node scripts/prepare-electron-dist.mjs --out <dir>` 生成一份
  **只保留 4 种语言**的 dist，再 `-c.electronDist=<dir>` 指过去（复制时跳过，不删任何文件）。
- `electron-builder.yml` 的 `electronVersion` 必须跟 `package.json` 的 devDependency 同步。
  6.4 升级到 37 时只改了 `package.json` 与 lock，忘了 yml，结果打出来的是 33 的二进制。
