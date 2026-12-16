# FuFumidi 插件使用与开发

## 用户使用

1. 打开「资源 → 插件中心」。
2. 在「插件中心」页签选择正式通道，下载并安装。
3. 安装确认页会显示名称、版本、作者、入口和声明的权限；确认后安装。
4. 切到「已安装」：
   - 开关：启用/禁用插件。禁用会停止插件运行时。
   - 打开：有界面的插件在沙箱 iframe 中打开；不在应用页面里执行插件全局脚本。
   - 卸载：先停止插件，再把目录移到插件根目录的 `.trash`；可选择保留设置。
   - 重新扫描：手动放入插件目录后刷新。
5. 插件目录：

```text
%APPDATA%/FuFumidi/fufumidi/plugins/<插件目录>/
```

插件是本地可信代码；只安装来源可信的包。

## 插件结构

最小插件：

```text
my-plugin/
  plugin.json
  index.js
```

`plugin.json` 示例：

```json
{
  "id": "my-plugin",
  "name": "我的插件",
  "version": "1.0.0",
  "author": "作者",
  "description": "一句话说明",
  "entry": "index.js",
  "renderer": "ui.js",
  "commands": ["hello"],
  "apiVersion": 1,
  "permissions": ["engine.run", "settings", "ui"]
}
```

- `id`：小写字母/数字/`-`/`_`，安装目录必须与 id 一致。
- `entry`：CommonJS 入口，导出 `activate(ctx)` 或函数。
- `renderer`：可选旧版 UI 脚本。现在在 sandbox iframe 中运行，只提供受限桥。
- `commands`：命令名列表。
- `apiVersion`：新插件声明 `1`（当前支持的 Plugin API 版本）；不声明时按旧版兼容模式加载并在插件中心提示。声明的 API 版本高于应用支持版本时，安装和加载都会被拒绝。
- `permissions`：可选能力声明。声明 `apiVersion` 后，主进程只向插件开放列出的可选能力（`commands`/`log` 始终可用；可选：`engine` 或 `engine.run`、`settings`、`ui`、`events`、`app`）。旧插件未声明 `apiVersion` 时保留旧兼容行为：未列出 `engine` 就没有引擎调用权限，其余旧能力继续可用。

## 插件入口 API

```js
module.exports = {
  activate(ctx) {
    ctx.commands.register('hello', async (payload) => {
      return { ok: true, message: 'hello' };
    });
    ctx.log('ready');
  },
  deactivate() {}
};
```

可用能力：

- `ctx.commands.register(name, fn)`
- `ctx.engine.run(args, { script, timeoutMs })`（声明 `engine.run` 权限）
- `ctx.settings.get/set`
- `ctx.log(...)`
- `ctx.ui.broadcast/notify`
- `ctx.events.on/emit`
- `ctx.app.getSongMeta()`

默认 worker 隔离；命令参数上限 1 MiB，执行超时 5 分钟，超时会终止并禁用插件。

## 渲染层 UI

旧版 `ui.js` 由应用注入到 sandbox iframe：

- iframe 有 `#plugin-panel` 容器。
- `window.fuBridge.pickFile(opts)` 打开系统文件选择器。
- `window.fuBridge.plugins.invoke(id, command, payload)` 调用插件命令。
- 不提供 `fs`、`child_process` 或应用 DOM。
- 应用会在 iframe load 后派发 `fuplugin:<id>:ready`，旧 UI 可据此首次渲染。

## 安装与升级

- 安装包先下载到缓存，展示清单后才解压。
- 升级前先 `quiesce` 旧运行时；备份目录在插件根目录 `.backup`，同卷短路径。
- Windows 文件占用错误会重试；仍失败则保留旧版本并返回原因。
- 卸载目录在 `.trash`，扫描插件时会跳过 `.backup`/`.trash`/`.staging` 等隐藏目录。

## 安全边界

- 插件默认 worker，不直接进入主进程。
- 插件 UI 不注入应用 body；使用 sandbox iframe 和 postMessage。
- 引擎调用需声明 `engine.run`；文件选择走系统对话框。
- manifest 可带 Ed25519 signature。应用可用 plugin_signing_pubkey 设置或 FUFUMIDI_PLUGIN_PUBKEY 环境变量提供公钥；验签失败会拒绝安装，未签名/缺少公钥只标记状态。
- 当前平台包显示「未签名」；正式发布前应给插件包补签名。
- 不要安装能读取敏感文件的未知插件。

## 开发自检

```bash
npm run build:ui
npm run test:ui
npm run check:i18n
```

插件界面改动必须在隔离的 7.0 验证环境（不要使用日常安装目录）里打开验证：安装、启用、打开、禁用、卸载、重启各走一遍。
