# 安全说明

## 边界

DSH Pocket 在 Android App 沙箱内运行一个 PRoot 用户态环境。**PRoot 不是安全沙箱**：guest 内的进程拥有 App 的全部 Android 权限，可以读写 App 私有目录，并在授权范围内访问手机存储。

DSH 本身是一个能执行命令的编码 Agent。只在你信任的模型服务商和提示词下使用；不要让它处理你不想暴露的凭据。

## 本地服务

- 控制台监听 `127.0.0.1:7080`，不监听局域网地址。
- 控制台 API 需要页面内注入的随机 token（`X-Panel-Token`），并校验 `Origin`。
- DSH 引擎监听 `127.0.0.1:3080`，使用官方 `dsh web` 的 token URL；token 存在 App 私有目录的 `run/engine.json` 中。
- 同一个设备上的其他 App 理论上可以访问 `127.0.0.1` 端口，但拿不到控制台 token；不要把控制台端口转发到公网。

## 数据

- 所有数据保存在 App 私有目录：`/data/data/com.agonieler.dshpocket/files/rootfs/...`
- 没有遥测、没有云端中转、没有账号体系。
- 模型请求由 DSH 直接发往你配置的服务商；API Key 存在 guest 的 `~/.dsh` 里。
- 卸载 App 会删除全部数据。

## 供应链

- PRoot 使用固定版本和 SHA256 校验的预编译产物。
- rootfs 由本仓库的 GitHub Actions 从 Ubuntu Base 构建，构建脚本公开。
- DSH 由设备从 npm registry 安装，不在 APK 内分发；registry 可在控制台修改。
- APK 使用仓库内的公开测试签名，只适合侧载；正式发布应换成私有 release keystore。

## 报告问题

请开 GitHub issue，说明版本、设备和复现步骤。**不要**在 issue 里贴 API Key、token、完整日志中的隐私路径。需要日志时先脱敏。
