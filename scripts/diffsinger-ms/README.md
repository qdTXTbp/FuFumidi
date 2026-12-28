# DiffSinger 声库目录同步

「资源中心 → 模型管理 → DiffSinger」中《原神》和《崩坏：星穹铁道》角色的来源与维护方式。原创歌手独立维护在 [diffsinger-singers.json](../../main/diffsinger-singers.json)。

## 数据来源

- 仓库：[ModelScope `aihobbyist/ACG-DiffSinger-VoiceDB`](https://www.modelscope.cn/models/aihobbyist/ACG-DiffSinger-VoiceDB)
- 作者：**@红血球AE3803**
- 许可：**CC-BY-NC-4.0**（非商用；训练语音版权归对应游戏公司，仅供二次创作，严禁倒卖与商用）
- 覆盖：**原神** + **崩坏：星穹铁道**

## 文件说明

| 文件 | 作用 |
| --- | --- |
| `sync.mjs` | 同步脚本：从 ModelScope 官方 API 抽取完整文件清单，生成静态目录模块 |
| `repo-files.snapshot.json` | 上游文件清单快照（离线兜底 + 差异比对） |
| `../../main/diffsinger-ms-catalog.js` | **自动生成**的角色目录，含占位文件和仅有部分模型的 ZIP，勿手工编辑 |
| `../../main/diffsinger-packages.js` | 排除不完整的角色声库，合并原创歌手，检查声库及声码器的安装状态 |

## 用法

```bash
# 从官方 API 重新抓取并生成（推荐，需联网）
node scripts/diffsinger-ms/sync.mjs

# 用本地快照离线生成
node scripts/diffsinger-ms/sync.mjs --offline

# 离线校验生成目录与本地快照是否一致（退出码 2 表示不一致）
node scripts/diffsinger-ms/sync.mjs --check
```

## 设计要点

1. **完整列出、不遗漏、不截断**
   脚本递归遍历仓库全部目录（深度 ≤ 6，带重试），把所有 `.zip` 逐个抽入目录，按
   `作品 → 分类 → 角色` 三级结构组织。7.8.2 核对的快照共 **171** 条，其中 **160** 条可直装。

2. **占位文件识别**
   上游部分条目标记为 134 字节占位（如「原神/纳塔」下 8 个），脚本以
   `PLACEHOLDER_MAX_BYTES`（64 KB）阈值自动标记 `placeholder: true`，
   安装清单不展示这些占位包。生成文件中的 `STATS.available` 仅排除了占位文件。
   其余 163 个包中，可可利亚、帕姆、昔涟缺少共用的 `sr5_2` 声学模型，安装清单还会按文件摘要排除这三个包。

3. **全球同源下载**
   每个条目的 `url` 由 `msFileUrl()` 生成，格式固定为：

   ```
   https://www.modelscope.cn/api/v1/models/aihobbyist/ACG-DiffSinger-VoiceDB/repo?Revision=master&FilePath=<URL编码的相对路径>
   ```

   该地址为 ModelScope 官方直连（302 跳转到官方 CDN），不做任何镜像替换、
   不改 host、不加代理参数，保证全球用户内容、下载地址与下载结果一致。

4. **可维护性**
   联网运行 `sync.mjs` 时确认输出为 `[online]`。上游请求失败会回退至本地快照。
   检查 ZIP 路径、大小和 SHA-256 的变化，尤其留意同名文件更新。
   对新包和替换包核实权重、配置及授权后再开放下载，并运行 `node --test test/diffsinger-audit.test.js`。

## 回归验证

生成后建议抽样校验下载地址仍可解析（应返回 `206` 且 ZIP 魔数为 `504b0304`）：

```bash
node -e "const c=require('./main/diffsinger-ms-catalog.js');const m=c.BY_PATH.get('原神/蒙德城/丽莎.zip');fetch(m.url,{headers:{Range:'bytes=0-3','User-Agent':'Mozilla/5.0'}}).then(r=>r.arrayBuffer()).then(b=>console.log(r.status,Buffer.from(b).toString('hex')))"
```
