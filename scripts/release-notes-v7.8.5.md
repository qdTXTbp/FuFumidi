# FuFumidi 7.8.5

- MuScriptor 1.3B 在显存紧张时优先使用 CUDA 半精度，支持设置分段批量和解码候选数。
- 修复 MIROS 加载图像依赖导致的启动失败，加强 YourMT3+ 和 MIROS 安装完整性检查，为 Dettato 增加下载源。
- Aria-AMT 分任务写入并补足末尾上下文。MuScriptor 对齐写入异常时按原事件时间重试。

旧的模型包如显示未安装，请在资源中心重新下载。模型文件独立于程序更新。
