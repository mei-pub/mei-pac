---
title: 已知技术坑与避坑清单
summary: 汇总 PAC 协议、macOS/Windows 系统代理、Mihomo 配置与浏览器缓存的常见陷阱。
tags: [memory, pitfalls, pac, sysproxy, mihomo]
updated: 2026-12-29
---

# 已知技术坑与避坑清单

1. **PAC 内不要对域名调用 `dnsResolve()`**：慢 DNS 或被污染域名会导致浏览器整页卡死，IP/CIDR 规则仅匹配字面量 IP。
2. **HTTPS URL 路径剥离**：现代浏览器调用 `FindProxyForURL(url, host)` 前会剥离 HTTPS 路径与 query；PAC 测试器必须复刻此行为，避免给用户制造假阳性。
3. **手动代理覆盖 PAC**：macOS 同时开 WebProxy 与 AutoProxy、Windows 同时开 `ProxyEnable=1` 与 `AutoConfigURL` 会导致 PAC 失效；开启 Mei-PAC 时必须先快照并关闭手动代理。
4. **浏览器缓存 PAC**：PAC HTTP 服务必须返回 `Cache-Control: no-store, max-age=0`，且规则/模式/诊断切换时通过 `?v=<rev>` 更新系统 PAC URL 触发刷新。
5. **局域网拉取 PAC**：开启局域网监听时，必须按 HTTP 请求的 `Host` 头动态替换 PAC 内返回的代理主机地址，不能写死 `127.0.0.1`。
6. **macOS `127.0.0.2` 需 root**：不要试图用多回环 IP 规避多端口。
