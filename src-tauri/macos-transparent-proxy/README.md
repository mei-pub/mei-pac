# MeiRoute macOS Transparent Proxy System Extension (Proxifier 风格)

本目录包含 macOS `NETransparentProxyProvider` 系统扩展源码（无虚拟网卡、不占用系统代理，将匹配流量透明转发至本地 Mihomo `127.0.0.1:17890`）。

## 启用前置条件（Apple 平台限制）
1. 在 Apple Developer Portal 为 `com.mei.route` 与 `com.mei.route.transparent-proxy` 开启 `Network Extensions`（`App Proxy`）能力并生成 Developer ID Provisioning Profile。
2. 使用 `Developer ID Application` 证书签名并嵌入至：
   `MeiRoute.app/Contents/Library/SystemExtensions/MeiRouteTransparentProxy.systemextension`
3. 完成公证后，在 MeiRoute 设置页选择「macOS 透明代理扩展」即可按需激活。

> 提示：若暂未配置 Apple Developer Portal Profile，推荐直接使用同页的 **「透明接管 (TUN)」** 模式，同样不占用系统代理且支持按进程 (`PROCESS-NAME`) 与域名白名单分流。
