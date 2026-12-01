# 架构

DSH Pocket 由三层组成：Android 壳、PRoot 运行层、DSH 版本层。三层之间只通过文件、HTTP 和进程退出码交互，方便单独替换。

## 组件

| 组件 | 位置 | 职责 |
| --- | --- | --- |
| `MainActivity` | `android/.../MainActivity.java` | WebView、底部栏、文件选择、日志对话框 |
| `RuntimeService` | `android/.../RuntimeService.java` | 前台服务、唤醒锁、proot 进程生命周期、失败重启 |
| `RuntimeManager` | `android/.../RuntimeManager.java` | 解压 rootfs、拷贝 proot、拼 proot 命令、读引擎 URL |
| rootfs | APK assets `rootfs.bin`（gzip 压缩的 tar） | Ubuntu 24.04 + Node 24 + `dsh-mobile` |
| 控制台 | `lib/panel.mjs` + `lib/panel/` | 安装/更新/回滚 DSH，展示日志和配置 |
| 引擎 | `@deepseek-ai/dsh` | `dsh web`，默认 `127.0.0.1:3080` |

## 启动顺序

1. `MainActivity.onCreate` 启动 `RuntimeService`。
2. Service 进入前台，申请 `PARTIAL_WAKE_LOCK`。
3. `RuntimeManager.ensureRootfs`：
   - 首次启动把 `assets/rootfs.bin` 复制到 `files/rootfs.tar.gz`（运行时临时文件）；
   - 用 Commons Compress 解压到 `files/rootfs`（保留符号链接和可执行位）；
   - 写入 `files/rootfs/.ready`，删除压缩包。
4. `RuntimeManager.startPanel`：
   - 从 `nativeLibraryDir` 复制 `libproot.so` / `libprootloader.so` 到 `files/bin`；
   - 启动 proot，guest 内执行 `dsh-mobile panel --foreground --port 7080`。
5. Service 轮询 `http://127.0.0.1:7080/api/health`，就绪后把 `RuntimeStatus.ready` 置真。
6. `MainActivity` 轮询到 ready，隐藏解压页，WebView 打开控制台。

## proot 命令

```text
proot --kill-on-exit --link2symlink -0 \
  -r <files>/rootfs \
  -b /dev -b /proc -b /sys \
  -b /storage/emulated/0:/mnt/phone \
  -w /root \
  /usr/bin/env -i \
    HOME=/root \
    PATH=/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    TERM=xterm-256color LANG=C.UTF-8 TZ=Asia/Shanghai \
  /bin/bash -lc \
    "exec /usr/local/bin/dsh-mobile panel --foreground --host 127.0.0.1 --port 7080"
```

环境变量：

- `PROOT_TMP_DIR=<files>/tmp`
- `PROOT_LOADER=<files>/bin/loader`
- `PROOT_NO_SECCOMP=1`

`targetSdk` 固定为 28。Android 10 起，target ≥ 29 的 App 不能执行自己数据目录里的文件，而 proot 需要执行 rootfs 里的 `bash`/`node`。侧载场景不受 Play 的 targetSdk 要求影响。

## 目录

```text
/data/data/com.agonieler.dshpocket/files/
├── rootfs/                     # Ubuntu 24.04
│   ├── .ready
│   ├── opt/node/               # Node 24
│   ├── root/ dsh-pocket/       # CLI + 控制台代码
│   ├── root/.dsh-pocket/       # 版本、配置、日志、状态
│   └── root/.dsh/              # DSH 自己的数据（会话、凭据）
├── bin/proot
├── bin/loader
├── logs/runtime.log
└── tmp/
```

guest 内的 `dsh-mobile` 包装脚本：

```sh
#!/bin/sh
export PATH=/opt/node/bin:$PATH
exec /opt/node/bin/node /root/dsh-pocket/bin/dsh-mobile.mjs "$@"
```

## DSH 版本状态机

```text
install:
  resolve → staging npm install → dsh --version → prune → rename → current → start

update:
  resolve → install → switch current → restart engine
      ├─ health ok  → cleanup old versions
      └─ health fail → switch back → restart old → 报错

use/rollback:
  switch current → restart engine
      └─ fail → switch back → restart old
```

版本目录结构：

```text
~/.dsh-pocket/versions/<version>/
├── package.json
├── node_modules/@deepseek-ai/dsh/
└── .dsh-pocket.json     # installedAt / node / registry / size
```

`current` 是指向 `versions/<version>` 的相对符号链接。切换用“临时链接 + rename”，避免中途出现半个链接。

## 健康检查

DSH `dsh web` 打印的 URL 带 `?token=`。访问该 URL 会返回 `303` 并种下 cookie；不带 token 返回 `401`。因此健康检查把 `2xx/3xx` 都视为存活，`401` 视为进程在但未通过鉴权。

## 为什么用 Ubuntu 而不是 Termux

DSH 依赖若干带原生扩展的 npm 包（`sharp`、`node-pty`、`koffi` 等）。Termux 使用 Bionic，npm 上的 `linux-arm64` 预编译产物是 glibc 的，直接跑容易在原生模块上失败。Ubuntu rootfs 提供 glibc，proot 只负责路径/权限映射，兼容性最好。

## 构建流水线

```text
scripts/fetch-proot.sh   → jniLibs/arm64-v8a/libproot.so + libprootloader.so
scripts/build-rootfs.sh  → assets/rootfs.bin
assets/rootfs.bin        → APK
```

rootfs 在 x86_64 runner 上通过 Docker arm64 容器 + `chroot` 构建；构建时**不安装 DSH**，只装 Node 和运行时。DSH 由用户在设备上从 npm 安装，这样：
- APK 不重新分发 DSH；
- DSH 可以独立更新；
- rootfs 体积可控。

## 已知边界

- proot 不是安全边界，DSH 进程拥有 App 的全部权限。
- 首次安装 DSH 需要访问 npm registry；控制台可切换 registry。
- rootfs 只解压一次；清除应用数据会同时删除 DSH 版本和会话。
- APK 使用公开测试签名，正式分发应换成私有 release keystore。
