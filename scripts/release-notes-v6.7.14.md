# FuFumidi 6.7.14（更新线路尊重设置）

## 问题

设置里选了「国内源」，应用内更新却仍然走 `gh-proxy.com`，下到一半
`err decoding response body: operation timed out`，最后安装目录里缺文件
（比如 `resources/app.asar.unpacked/engine/singing/openutau/diffsinger/preview.py`）。
更麻烦的是**下次更新会再次去补同一批文件、再次超时**，于是频繁复现。

## 原因

更新前挑线路的规则是「把最近成功过的源提到最前」。而这条记录会被
**拉版本信息成功**时覆盖 —— 那只是一个几 KB 的 `latest.yml`。
小请求能通，不代表能下 163 MB 的安装包。于是只要某次 gh-proxy 拉版本成功过，
即使你在设置里指定了国内源，更新仍会被推回 gh-proxy。

## 修复

- 你在「设置 → 下载源」或更新面板里**明确指定了线路**时，直接以你的选择为准，
  不再被历史记录覆盖
- 只有留空（自动）时才参考「最近成功过的源」来提速

## 已经损坏的安装怎么恢复

本版**不会**自动修复缺失的文件。请：

1. 下载完整安装包覆盖安装一次
   （`FuFumidiData`、`resources/python`、`resources/models`、`wallpapers` 都不会被删）
2. 之后再走应用内更新

## 升级后请验

1. 设置 → 下载源选「国内（CNB）」
2. 帮助 → 检查更新：线路应为 CNB，而不是 gh-proxy
3. 更新过程中不再出现 `ERR_RESPONSE_BODY_ERROR`
