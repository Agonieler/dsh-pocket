# Third-party notices

DSH Pocket 的 MIT 许可只覆盖本仓库的代码。APK 和运行环境中包含以下第三方组件，它们遵循各自的许可。

## PRoot

- 项目：https://github.com/termux/proot
- 预编译：https://github.com/ahmed-alnassif/proot
- 许可：GPL-2.0-or-later
- 用途：在 Android 用户态提供 chroot 风格的路径/权限映射
- 分发形式：APK 的 `jniLibs/arm64-v8a/libproot.so`、`libprootloader.so`

PRoot 以独立可执行文件形式随 APK 分发，源代码可从上述仓库获取。DSH Pocket 对 PRoot 未做修改。

## Ubuntu Base

- 项目：https://cdimage.ubuntu.com/ubuntu-base/
- 许可：Ubuntu 各组件的自由软件许可（GPL/LGPL/MIT/BSD 等）
- 用途：APK 内置的 arm64 rootfs
- 构建：`scripts/build-rootfs.sh`，从 Ubuntu Base 24.04.5 安装 `ca-certificates`、`curl`、`git`、`python3`、`ripgrep` 等

## Node.js

- 项目：https://nodejs.org/
- 许可：MIT 及第三方许可（见 Node 发行版中的 LICENSE）
- 用途：rootfs 内运行 dsh-mobile 和 DSH

## Apache Commons Compress / Commons IO

- 项目：https://commons.apache.org/proper/commons-compress/
- 许可：Apache-2.0
- 用途：Android 端解压 rootfs tar.gz

## DeepSeek Harness (`@deepseek-ai/dsh`)

- 来源：npm registry
- 许可：以 npm 包内声明为准
- 分发：**不随 APK 分发**，由用户在设备上安装

## 字体与图标

App 图标、控制台图标为本仓库原创的简单几何图形，MIT 许可。
