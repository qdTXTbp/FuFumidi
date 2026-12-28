# Windows GPU 增强包

适用于使用 Python 3.12 运行时的 Windows x64 桌面版。先在设置中确认设备和运行时，再选择匹配的增强包。主程序通过[应用更新](../UPDATING.md)单独升级。

## 通用转录与双显卡

Basic Pitch 会按所选 DirectML 设备分别建立会话。CUDA 采用完整的单精度运算以降低弱音判定差异。用同一段 185 秒合成音频，在开启「减少八度误音」时，RTX 5070 Ti Laptop 的 CUDA 和 Radeon 610M 的 DirectML 都与 CPU 输出一致。部分算子仍由 CPU 执行。不同素材和设备的速度可能不同，见[验证记录](plans/2026-12-17-7.1-validation.md#d9-转录调教与跨版本验证)。

## 选择适合的包

| 电脑或任务 | 选择 | 下载体积与分卷 | 当前验证范围 |
| --- | --- | --- | --- |
| NVIDIA，运行 PyTorch 或 ONNX 模型 | CUDA | 2,971,895,728 字节，45 卷 | RTX 5070 Ti Laptop 上的 CUDA 矩阵、ONNX CUDA 推理和 RVC 合成模型变声 |
| 支持 Windows ROCm 的 AMD 显卡 | ROCm | 1,929,157,714 字节，29 卷 | SDK、文件、CRC 与模拟路由。待兼容 AMD 真机验证 |
| Intel 的兼容显卡 | Intel XPU | 1,165,203,307 字节，18 卷 | 21 个依赖包及 XPU 版组件导入。待 Intel 真机验证 |
| 多显卡电脑、核显、其他具备 DirectML 支持的设备，主要用 Basic Pitch 或兼容 ONNX 模型 | ONNX DirectML | 24,448,785 字节，单文件 | Radeon 610M 与 RTX 5070 Ti 上的真实 ONNX 推理和设备切换 |

支持范围依赖显卡架构、驱动及模型算子。可先核对 [AMD 的 Windows 安装说明](https://rocm.docs.amd.com/projects/radeon-ryzen/en/docs-7.2/docs/install/installrad/windows/install-pytorch.html) 和 [Intel GPU 的 PyTorch 文档](https://github.com/pytorch/pytorch/blob/main/docs/source/notes/get_start_xpu.md)。DirectML 包不为 PyTorch 提供加速。兼容性或性能不理想时可保留 CPU 路径。核显处理小任务时，计算和数据传输开销可能高于 CPU。

## 安装和验证

1. 结束转录、分离和歌声任务。在设置中打开 GPU 页面，先检查运行时版本和数据盘空间。
2. 在预打包增强包列表选择与本机运行时及显卡匹配的包，点击“下载并安装”。下载遇到网络故障时重试，程序会校验已有分卷后复用。主动取消会清理下载缓存。
3. 离线电脑可以从 [GPU 增强包仓库](https://github.com/qdTXTbp/FuFumidi/releases/tag/gpu-v2) 下载同一前缀的全部文件。例如 Intel 需要 fufumidi-gpu-xpu-710.zip.001 到 .018 和同名 .zip.sha256。放在同一文件夹，在本地导入中选第一卷即可。DirectML 选择 .zip，保留旁边的 .zip.sha256。请使用可信的原始来源。
4. 点击“验证并启用”。多显卡用户可在独立 DirectML 包选择具体设备再验证。检查设备名和任务结果中的实际后端。已安装的包可并存，同一引擎进程一次选用一套计算运行库。 覆盖安装 DirectML 包时会在之前验证成功的显卡编号上重新运算，验证失败保留原包。卸载后重装会重新选卡。迁移数据目录后启动引擎会检查并重建缺失或指向错误的运行库联接。
5. 用同一小段音频，固定模型、精度和参数，分别运行 CPU 与目标后端。首轮预热后再计时，核对输出时长、结果质量和显存。模型不支持或运行失败时，查看回退提示。

## 翻唱时如何看设备

分离与变声可以使用不同设备。原有的“GPU”选项跟随已启用的 CUDA、ROCm 或 XPU 运行库。当前仅启用 ONNX DirectML 时，RVC 使用 CPU。旧工程无需修改设备字段。

当显卡不支持当前算子或显存不足时，变声会放弃该段未完成的音频，改在 CPU 上从头重算。后续片段沿用 CPU，避免反复触发相同的显卡错误。下次启动任务会重新检查设备。缺权重或音频损坏时应先修复文件。

## 排查

- 看不到包时，检查网络与 GitHub 访问。也可以使用本地导入。
- 校验失败时，按文件名重新下载报错的分卷，避免把不同版本或不同分卷尺寸的包放在一起。
- 验证失败时，先检查厂商驱动、Python 版本和支持的架构。双显卡机器先试另一个设备。若新版 CUDA 不支持旧卡，可尝试保留的 7.0 CUDA 包并实测。
- 显存不足时缩小分块、关闭其他计算任务，再重试。向维护者反馈时附上显卡型号、驱动、包名、模型和错误信息，去掉个人路径与凭据。

## 维护

在干净 Windows x64、CPython 3.12 环境执行 node build-gpu-package.js，后接 cuda、rocm、xpu 或 dml。每次使用新的 GPU_PACKAGE_OUT 目录。GitHub Actions 的 GPU packages for Windows 支持手动构建并逐文件比对 SHA-256。该工作流只生成构建产物。发布时保留旧文件，先核对全部分卷，再添加对应的 .zip.sha256。
