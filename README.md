# DSH Pocket

**把 DeepSeek Harness 装进手机，DSH 版本还能单独升级。**

[![Build Android APK](https://github.com/Agonieler/dsh-pocket/actions/workflows/build-apk.yml/badge.svg)](https://github.com/Agonieler/dsh-pocket/actions/workflows/build-apk.yml)

DSH Pocket 是一个独立 Android App：内置 PRoot、Ubuntu 24.04 rootfs 和 Node.js 24，在手机本地跑完整的 DeepSeek Harness Web UI。**不需要电脑、不需要 Root、不需要 Termux。**

和“把 DSH 焊死在 APK 里”的做法不同，DSH 是第一次启动时从 npm 装进 rootfs 的。之后在 App 的控制台里就能检查更新、切换版本、失败回滚——**升级 DSH 不用重新下载 APK**。

---

## 现在能做什么

- 手机本地运行 DSH：WebView 直接打开 `127.0.0.1` 上的 DSH Web UI
- DSH 版本管理：安装、更新、切换、回滚、删除旧版本
- 更新失败自动回滚：新版本起不来就切回上一个版本
- 本地控制台：版本、引擎状态、日志、端口、更新通道都在一个页面里
- 前台服务保活：退到后台、锁屏后 DSH 继续跑（带常驻通知）
- 手机存储挂载：guest 里的 `/mnt/phone` 指向 `/storage/emulated/0`（需要系统授权）

## 下载与安装

到 [Releases](https://github.com/Agonieler/dsh-pocket/releases) 下载最新的 `dsh-pocket-arm64.apk`。

- 架构：`arm64-v8a`（2017 年后的绝大多数手机）
- 系统：Android 9（API 28）及以上
- 首次启动：解压约 120 MB 运行环境，然后在控制台里安装 DSH（需要联网，约 700 MB–1.3 GB）
- 建议预留 3 GB 以上空间

APK 使用仓库内固定的公开测试签名（v2），同一签名的后续版本可以直接覆盖安装。这个签名不是私密发布密钥，下载后请核对 Release 里的 SHA256。

### 首次启动

1. 安装 APK，打开 App，等待“正在解压 Linux 运行环境”
2. 进入控制台后点 **安装 DSH**（默认 `latest` 通道）
3. 安装完成后引擎会自动启动
4. 点 **打开 DSH**，进入 DeepSeek Harness Web UI
5. 在 DSH 里配置 API Key / 模型，就可以用了

底部三个按钮：**控制台** / **DSH** / **刷新**。右上角菜单可以重启运行时、看日志、加电池优化白名单。

## 为什么 DSH 可以直接更新

DSH 不打包进 APK，而是装在 rootfs 的独立版本目录里：

```
/root/.dsh-pocket/
├── versions/
│   ├── 0.2.2-rc.5/     # 完整 npm 安装
│   └── 0.2.2-rc.4/
├── current -> versions/0.2.2-rc.5
├── config.json
└── run/engine.json
```

更新流程：

1. 从 npm registry 解析目标版本
2. 安装到 `versions/.staging-*`
3. 运行 `dsh --version` 自检
4. 原子切换 `current` 符号链接
5. 重启引擎并做健康检查
6. 新版本失败 → 自动切回旧版本并重启

所以 APK 只负责“提供 Linux + Node + 控制台”，DSH 的迭代完全走 npm。控制台里还能改 registry（国内默认 `registry.npmmirror.com`）。

## 架构

```
┌──────────────────────────────────────────────┐
│ Android App（Java + WebView）                 │
│  MainActivity ── RuntimeService（前台服务）    │
│        │                 │                    │
│        │                 ▼                    │
│        │            proot（arm64）             │
│        │                 │                    │
│        │        Ubuntu 24.04 rootfs           │
│        │         ├─ Node.js 24                │
│        │         ├─ dsh-mobile 控制台 :7080    │
│        │         └─ DSH 引擎 :3080（npm 安装） │
│        └──── WebView ─────────────────────────┘
└──────────────────────────────────────────────┘
```

- **proot**：用户态 chroot，不需要 Root；二进制来自固定版本的 [proot 构建](https://github.com/ahmed-alnassif/proot)
- **rootfs**：Ubuntu 24.04 arm64，含 bash、git、curl、python3、Node 24
- **控制台**：项目自带的零依赖 Node 服务（`lib/panel.mjs`），负责 DSH 安装、更新、日志和配置
- **App**：只做三件事——解压 rootfs、拉起 proot、显示 WebView

更细的说明见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)。

## 自己构建

### 云端（推荐）

推送到 `main` 或打 `v*` tag，GitHub Actions 会自动：

1. 下载固定版本的 PRoot
2. 构建 arm64 Ubuntu rootfs（带 Node 24 和 dsh-pocket）
3. Gradle 构建 release APK（固定签名）
4. 上传 artifact；`main` 分支同时更新 `latest-build` Release

工作流：`.github/workflows/build-apk.yml`。首次构建约 20–30 分钟，rootfs 会走 Actions 缓存。

### 本地

需要 JDK 17、Android SDK 35，以及 Docker（脚本会用 arm64 容器安装 guest 软件包；arm64 主机则直接 chroot）：

```bash
bash scripts/fetch-proot.sh
bash scripts/build-rootfs.sh android/app/src/main/assets/rootfs.bin
cd android
gradle :app:assembleRelease
```

产物：`android/app/build/outputs/apk/release/app-release.apk`。

## 命令行（可选）

同一套运行时也能在 Termux / 任意 Linux 上跑（需要 Node.js ≥ 24.9）：

```bash
node bin/dsh-mobile.mjs install          # 安装 latest
node bin/dsh-mobile.mjs start            # 启动引擎
node bin/dsh-mobile.mjs update           # 更新 DSH
node bin/dsh-mobile.mjs status           # 查看状态
node bin/dsh-mobile.mjs panel            # 前台运行控制台
node bin/dsh-mobile.mjs doctor           # 环境自检
```

设置 `DSH_POCKET_HOME` 可以换运行目录。控制台默认 `127.0.0.1:7080`，引擎默认 `127.0.0.1:3080`。

## 目录

```
bin/dsh-mobile.mjs        CLI 入口
lib/                      installer / engine / panel / registry
lib/panel/                控制台前端（原生 HTML/CSS/JS）
android/                  Android App（Java + WebView）
scripts/fetch-proot.sh    下载固定版本 PRoot
scripts/build-rootfs.sh   构建 APK 内置 rootfs
test/                     Node 单元测试
docs/                     架构和 Android 说明
```

## 已知限制

- 仅 `arm64-v8a`；x86 模拟器不适用
- 首次安装 DSH 需要联网，npm 包较大（安装后约 700 MB）
- APK 使用仓库内固定的公开测试签名；同一签名的版本可以直接覆盖安装
- rootfs 只在首次启动解压；**清除应用数据/卸载会删除 DSH 版本和会话**；DSH 的 `~/.dsh` 也在 rootfs 内
- proot 不是安全沙箱：DSH 能访问 App 沙箱和已授权的手机存储
- 不通过 Google Play 分发

## 安全

- 控制台只监听 `127.0.0.1`，API 需要页面内注入的随机 token
- DSH 引擎使用官方 `dsh web` 的 token URL
- 没有遥测、没有云端中转；模型请求由 DSH 直接发往你配置的服务商

发现安全问题请开 issue，不要贴 API Key。

## 许可

本项目代码 MIT。内置的 PRoot（GPL-2.0+）、Ubuntu rootfs、Node.js 和前端依赖遵循各自许可，详见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

DSH 本身不随 APK 分发，由用户在设备上从 npm 安装。
