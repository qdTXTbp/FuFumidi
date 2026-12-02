# FuFumidi 6.7.12（插件系统热修）

## 插件安装

- 修复插件中心图标破图：支持 emoji、URL、data URL、相对路径和加载失败回退。
- 修复升级 EPERM：新版本安装到 .store/<id>/<version>+<build>，不再移动正在使用的旧目录。
- 新增 registry、卸载 tombstone、.trash 启动清理。
- 旧版扁平插件继续兼容加载；升级后保留旧目录作回退。

## 插件使用

- 已安装页新增「详情」「打开」「卸载」。
- 插件 iframe 宿主运行旧版 ui.js，只暴露 pickFile 与 plugins.invoke。
- 命令面板显示已启用插件命令。
- 插件默认 worker 隔离、1 MiB 参数上限、5 分钟超时。
- engine.run 权限实际校验。
- manifest Ed25519 验签：验签失败拒绝安装，未签名/缺公钥明确标记。

## 验收

- 前端测试 712/712 通过。
- 插件升级、重启加载、卸载/重装、worker、UI、命令面板、签名状态均已实测。
