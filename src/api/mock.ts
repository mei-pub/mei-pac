import type {
  ActiveConnectionInfo,
  AppCapabilities,
  AppGroup,
  AppSettings,
  AppStateSnapshot,
  ChannelExitIpInfo,
  ChannelRuntimeStatus,
  DiscoveryMode,
  DiscoveryProbeResult,
  DiscoveryStatus,
  DiscoveryTelemetrySnapshot,
  ExtensionGuideInfo,
  ExternalPortConfig,
  LogEntry,
  ManualProxyConflict,
  MihomoConnectionsSnapshot,
  MihomoRuntimeStatus,
  PacEvalResult,
  PacImportResult,
  PacImportStrategy,
  PacPreviewRule,
  PacStructuredPreview,
  PersistedState,
  ProxyMode,
  RuleAction,
  RuleType,
  StrategyChannel,
  SubscriptionSummaryWithRaw,
  TrafficSample,
  UnifiedNodeInfo,
} from "../types/ipc";

function resolveMockEmbeddedCore(): boolean {
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  const modeParam = params.get("edition");
  if (modeParam === "meiroute") return true;
  if (modeParam === "mei-pac") return false;
  return false;
}

const HAS_EMBEDDED_CORE = resolveMockEmbeddedCore();

let mockCounter = 100;
const nextId = (prefix: string) => `${prefix}-${++mockCounter}`;

let mockPacRevision = 3;
let mockSysProxyActive = true;
let mockDiscoveryStartedAt: number | null = null;
let mockMihomoRunning = true;

let mockState: PersistedState = {
  schema_version: 1,
  proxy_mode: "whitelist",
  settings: {
    pac_port: 17888,
    pac_listen_policy: { type: "loopback_only" },
    main_proxy_port: 17890,
    main_proxy_listen_policy: { type: "loopback_only" },
    browser_proxy_port: 17895,
    browser_proxy_listen_policy: { type: "loopback_only" },
    autostart: false,
    silent_start: false,
    theme: "system",
    log_level: "info",
    auto_check_update: true,
    discovery_timeout_secs: 180,
    network_takeover_mode: "pac",
    system_proxy_bypass: [
      "localhost",
      "127.0.0.1",
      "::1",
      "10.0.0.0/8",
      "172.16.0.0/12",
      "192.168.0.0/16",
      "*.local",
    ],
    tun_enabled: false,
    tun_stack: "mixed",
    tun_dns_hijack: true,
    ipv6_enabled: false,
    delay_test_url: "https://www.gstatic.com/generate_204",
    tray_quick_actions: ["discovery_incremental", "copy_browser_port", "copy_pac_url"],
    auto_adapt_network_change: true,
  },
  preset_overlay: { groups: {} },
  custom_groups: [
    {
      id: "custom-dev",
      name: "本地开发常用",
      category: "开发工具",
      enabled: true,
      is_preset: false,
      target_id: HAS_EMBEDDED_CORE ? "ch-main-fast" : "ext-default",
      rules: [
        {
          id: "r-dev-1",
          rule_type: "domain_suffix",
          pattern: "npmjs.org",
          action: "proxy",
          enabled: true,
          source: "manual",
          note: "包镜像加速",
        },
        {
          id: "r-dev-2",
          rule_type: "domain_exact",
          pattern: "registry.npmmirror.com",
          action: "direct",
          enabled: true,
          source: "manual",
          note: "国内镜像例外直连",
        },
      ],
    },
  ],
  browser_groups: [
    {
      id: "browser_default",
      name: "浏览器默认",
      category: "browser",
      enabled: true,
      is_preset: false,
      target_id: null,
      rules: [
        {
          id: "br-r-1",
          rule_type: "domain_suffix",
          pattern: "github.com",
          action: "proxy",
          enabled: true,
          source: "manual",
        },
      ],
    },
  ],
  external_ports: [
    {
      id: "ext-default",
      name: "主外部代理",
      host: "127.0.0.1",
      port: 7890,
      protocol: "http",
      is_default: true,
      enabled: true,
    },
    {
      id: "ext-socks",
      name: "备用 SOCKS5",
      host: "127.0.0.1",
      port: 1080,
      protocol: "socks5",
      is_default: false,
      enabled: true,
    },
  ],
  strategy_channels: [
    {
      id: "ch-main-fast",
      name: "极速浏览",
      enabled: true,
      channel_kind: { type: "main_port" },
      strategy: { type: "fastest", tolerance_ms: 45, interval_secs: 300 },
      subscription_ids: ["sub-alpha", "sub-beta"],
      keyword_filter: "HK|SG|JP",
    },
    {
      id: "ch-main-ai",
      name: "AI 固定节点",
      enabled: true,
      channel_kind: { type: "main_port" },
      strategy: {
        type: "fixed",
        node_ref: { subscription_id: "sub-alpha", node_name: "US-LosAngeles-01" },
        block_on_missing: true,
        fallback_node: null,
      },
      subscription_ids: ["sub-alpha"],
      keyword_filter: null,
    },
    {
      id: "ch-main-quota",
      name: "大流量下载",
      enabled: true,
      channel_kind: { type: "main_port" },
      strategy: { type: "quota_first", min_remaining_gb: 20, interval_secs: 300 },
      subscription_ids: [],
      keyword_filter: null,
    },
    {
      id: "ch-main-media",
      name: "流媒体专线",
      enabled: true,
      channel_kind: { type: "main_port" },
      strategy: { type: "fastest", tolerance_ms: 60, interval_secs: 600 },
      subscription_ids: ["sub-gamma"],
      keyword_filter: "SG|TW",
    },
    {
      id: "ch-stand-browser",
      name: "浏览器独立端口",
      enabled: true,
      channel_kind: {
        type: "standalone_port",
        port: 17891,
        listen_policy: { type: "loopback_only" },
      },
      strategy: { type: "fastest", tolerance_ms: 50, interval_secs: 300 },
      subscription_ids: ["sub-alpha"],
      keyword_filter: "JP",
    },
    {
      id: "ch-stand-lan",
      name: "终端与局域网直通",
      enabled: true,
      channel_kind: {
        type: "standalone_port",
        port: 17892,
        listen_policy: { type: "lan_all" },
      },
      strategy: { type: "quota_first", min_remaining_gb: 15, interval_secs: 300 },
      subscription_ids: ["sub-beta", "sub-delta"],
      keyword_filter: null,
    },
  ],
};

let mockPresetGroups: AppGroup[] = [
  {
    id: "preset-github",
    name: "GitHub 与代码托管",
    category: "开发工具",
    enabled: true,
    is_preset: true,
    target_id: HAS_EMBEDDED_CORE ? "ch-main-fast" : "ext-default",
    rules: [
      {
        id: "pg-1",
        rule_type: "domain_suffix",
        pattern: "github.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
      {
        id: "pg-2",
        rule_type: "domain_suffix",
        pattern: "githubusercontent.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
      {
        id: "pg-3",
        rule_type: "domain_suffix",
        pattern: "githubassets.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
    ],
  },
  {
    id: "preset-ai",
    name: "AI 助手与模型服务",
    category: "AI 工具",
    enabled: true,
    is_preset: true,
    target_id: HAS_EMBEDDED_CORE ? "ch-main-ai" : "ext-default",
    rules: [
      {
        id: "pa-1",
        rule_type: "domain_suffix",
        pattern: "openai.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
      {
        id: "pa-2",
        rule_type: "domain_suffix",
        pattern: "anthropic.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
      {
        id: "pa-3",
        rule_type: "domain_suffix",
        pattern: "claude.ai",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
    ],
  },
  {
    id: "preset-google",
    name: "Google 服务",
    category: "搜索与文档",
    enabled: true,
    is_preset: true,
    target_id: HAS_EMBEDDED_CORE ? "ch-main-fast" : "ext-default",
    rules: [
      {
        id: "pgo-1",
        rule_type: "domain_suffix",
        pattern: "google.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
      {
        id: "pgo-2",
        rule_type: "domain_suffix",
        pattern: "googleapis.com",
        action: "proxy",
        enabled: true,
        source: "preset",
      },
    ],
  },
];

let mockDiscovery: DiscoveryStatus = {
  active: false,
  mode: "incremental",
  started_at_ms: null,
  timeout_secs: 180,
  remaining_secs: 0,
  observer_port: null,
  captured_count: 0,
  target_app: null,
};

let mockSubscriptions: SubscriptionSummaryWithRaw[] = [
  {
    id: "sub-alpha",
    name: "Alpha Cloud 专线",
    url: "https://sub.alpha.example/clash.yaml",
    enabled: true,
    node_count: 24,
    provider_count: 1,
    userinfo: {
      upload: 12 * 1024 ** 3,
      download: 68 * 1024 ** 3,
      total: 200 * 1024 ** 3,
      expire: Math.floor(Date.now() / 1000) + 86400 * 24,
    },
    manual_quota_gb: null,
    remaining_gb: 120.0,
    last_updated: Math.floor(Date.now() / 1000) - 900,
    update_interval_mins: 720,
  },
  {
    id: "sub-beta",
    name: "Beta Transit 节点",
    url: "https://sub.beta.example/profile.yaml",
    enabled: true,
    node_count: 18,
    provider_count: 0,
    userinfo: {
      upload: 35 * 1024 ** 3,
      download: 112 * 1024 ** 3,
      total: 200 * 1024 ** 3,
      expire: Math.floor(Date.now() / 1000) + 86400 * 11,
    },
    manual_quota_gb: null,
    remaining_gb: 53.0,
    last_updated: Math.floor(Date.now() / 1000) - 3600,
    update_interval_mins: 1440,
  },
  {
    id: "sub-gamma",
    name: "Gamma Stream",
    url: null,
    enabled: true,
    node_count: 10,
    provider_count: 0,
    userinfo: null,
    manual_quota_gb: 85,
    remaining_gb: 85,
    last_updated: Math.floor(Date.now() / 1000) - 7200,
    update_interval_mins: null,
  },
  {
    id: "sub-delta",
    name: "Delta Backup",
    url: "https://sub.delta.example/sub.yaml",
    enabled: true,
    node_count: 12,
    provider_count: 0,
    userinfo: {
      upload: 4 * 1024 ** 3,
      download: 14 * 1024 ** 3,
      total: 100 * 1024 ** 3,
      expire: Math.floor(Date.now() / 1000) + 86400 * 42,
    },
    manual_quota_gb: null,
    remaining_gb: 82.0,
    last_updated: Math.floor(Date.now() / 1000) - 1800,
    update_interval_mins: null,
  },
];

let mockNodes: UnifiedNodeInfo[] = [
  {
    namespaced_name: "sub-alpha::HK-IEPL-01",
    subscription_id: "sub-alpha",
    subscription_name: "Alpha Cloud 专线",
    original_name: "HK-IEPL-01",
    node_type: "trojan",
    server: "hk1.alpha.example.net",
    port: 443,
    udp: true,
    delay_ms: 42,
  },
  {
    namespaced_name: "sub-alpha::JP-Tokyo-02",
    subscription_id: "sub-alpha",
    subscription_name: "Alpha Cloud 专线",
    original_name: "JP-Tokyo-02",
    node_type: "vless",
    server: "jp2.alpha.example.net",
    port: 8443,
    udp: true,
    delay_ms: 78,
  },
  {
    namespaced_name: "sub-alpha::US-LosAngeles-01",
    subscription_id: "sub-alpha",
    subscription_name: "Alpha Cloud 专线",
    original_name: "US-LosAngeles-01",
    node_type: "trojan",
    server: "us1.alpha.example.net",
    port: 443,
    udp: true,
    delay_ms: 146,
  },
  {
    namespaced_name: "sub-beta::SG-Direct-01",
    subscription_id: "sub-beta",
    subscription_name: "Beta Transit 节点",
    original_name: "SG-Direct-01",
    node_type: "ss",
    server: "sg1.beta.example.net",
    port: 10443,
    udp: true,
    delay_ms: 68,
  },
  {
    namespaced_name: "sub-gamma::TW-Media-01",
    subscription_id: "sub-gamma",
    subscription_name: "Gamma Stream",
    original_name: "TW-Media-01",
    node_type: "vmess",
    server: "tw1.gamma.example.net",
    port: 443,
    udp: false,
    delay_ms: 95,
  },
  {
    namespaced_name: "sub-delta::DE-Frankfurt-01",
    subscription_id: "sub-delta",
    subscription_name: "Delta Backup",
    original_name: "DE-Frankfurt-01",
    node_type: "hysteria2",
    server: "de1.delta.example.net",
    port: 443,
    udp: true,
    delay_ms: 214,
  },
];

let mockChannelStatuses: Record<string, ChannelRuntimeStatus> = {
  "ch-main-fast": {
    channel_id: "ch-main-fast",
    selected_node: "sub-alpha::HK-IEPL-01",
    delay_ms: 42,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
  "ch-main-ai": {
    channel_id: "ch-main-ai",
    selected_node: "sub-alpha::US-LosAngeles-01",
    delay_ms: 146,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
  "ch-main-quota": {
    channel_id: "ch-main-quota",
    selected_node: "sub-alpha::JP-Tokyo-02",
    delay_ms: 78,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
  "ch-main-media": {
    channel_id: "ch-main-media",
    selected_node: "sub-gamma::TW-Media-01",
    delay_ms: 95,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
  "ch-stand-browser": {
    channel_id: "ch-stand-browser",
    selected_node: "sub-alpha::JP-Tokyo-02",
    delay_ms: 78,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
  "ch-stand-lan": {
    channel_id: "ch-stand-lan",
    selected_node: "sub-delta::DE-Frankfurt-01",
    delay_ms: 214,
    blocked_reason: null,
    last_evaluated_unix: Math.floor(Date.now() / 1000),
  },
};

let mockLogSeq = 10;
let mockLogs: LogEntry[] = [
  {
    id: 1,
    timestamp_ms: Date.now() - 45000,
    level: "info",
    source: "app",
    message: "应用初始化完成",
  },
  {
    id: 2,
    timestamp_ms: Date.now() - 44000,
    level: "info",
    source: "pac",
    message: "本地 PAC 服务已启动，监听端口 :17888",
  },
  {
    id: 3,
    timestamp_ms: Date.now() - 42000,
    level: "info",
    source: "sysproxy",
    message: "已开启系统 PAC 接管: http://127.0.0.1:17888/proxy.pac?rev=3",
  },
  ...(HAS_EMBEDDED_CORE
    ? [
        {
          id: 4,
          timestamp_ms: Date.now() - 40000,
          level: "info",
          source: "mihomo",
          message: "内置内核已启动 (v1.19.10)，主端口 :17890，控制器 127.0.0.1:19090",
        },
        {
          id: 5,
          timestamp_ms: Date.now() - 32000,
          level: "info",
          source: "mihomo",
          message: "RESTful API listening at: 127.0.0.1:19090",
        },
        {
          id: 6,
          timestamp_ms: Date.now() - 18000,
          level: "warn",
          source: "mihomo",
          message: "Proxy sub-delta::DE-Frankfurt-01 latency elevated (214ms)",
        },
      ]
    : []),
  {
    id: 7,
    timestamp_ms: Date.now() - 6000,
    level: "debug",
    source: "pac",
    message: "PAC 脚本已热更新至 rev #3",
  },
];

let mockUploadTotal = 184 * 1024 * 1024;
let mockDownloadTotal = 1420 * 1024 * 1024;
let mockTrafficHistory: TrafficSample[] = Array.from({ length: 40 }, (_, i) => {
  const down = Math.floor(120_000 + Math.sin(i * 0.4) * 90_000 + Math.random() * 60_000);
  const up = Math.floor(24_000 + Math.cos(i * 0.35) * 15_000 + Math.random() * 12_000);
  return {
    timestamp_ms: Date.now() - (40 - i) * 1000,
    up_bps: Math.max(2048, up),
    down_bps: Math.max(8192, down),
    upload_total: mockUploadTotal - (40 - i) * 28_000,
    download_total: mockDownloadTotal - (40 - i) * 180_000,
    memory_bytes: 38 * 1024 * 1024 + (i % 5) * 512 * 1024,
  };
});

let mockConnections: ActiveConnectionInfo[] = [
  {
    id: "conn-gh-01",
    host: "api.github.com",
    dst_port: "443",
    network: "tcp",
    rule: "DOMAIN-SUFFIX (github.com)",
    chains: ["sub-alpha::HK-IEPL-01", "ch-main-fast"],
    upload: 48_200,
    download: 612_400,
    start: new Date(Date.now() - 95_000).toISOString(),
  },
  {
    id: "conn-ai-02",
    host: "api.openai.com",
    dst_port: "443",
    network: "tcp",
    rule: "DOMAIN-SUFFIX (openai.com)",
    chains: ["sub-alpha::US-LosAngeles-01", "ch-main-ai"],
    upload: 124_800,
    download: 1_942_000,
    start: new Date(Date.now() - 42_000).toISOString(),
  },
  {
    id: "conn-cl-03",
    host: "claude.ai",
    dst_port: "443",
    network: "tcp",
    rule: "DOMAIN-SUFFIX (claude.ai)",
    chains: ["sub-alpha::US-LosAngeles-01", "ch-main-ai"],
    upload: 31_400,
    download: 428_900,
    start: new Date(Date.now() - 18_000).toISOString(),
  },
  {
    id: "conn-gg-04",
    host: "www.googleapis.com",
    dst_port: "443",
    network: "udp",
    rule: "DOMAIN-SUFFIX (googleapis.com)",
    chains: ["sub-alpha::JP-Tokyo-02", "ch-stand-browser"],
    upload: 16_100,
    download: 284_300,
    start: new Date(Date.now() - 12_000).toISOString(),
  },
];

function tickMockTraffic() {
  if (!mockMihomoRunning) return;
  const down = Math.floor(80_000 + Math.random() * 420_000);
  const up = Math.floor(12_000 + Math.random() * 85_000);
  mockDownloadTotal += down;
  mockUploadTotal += up;
  mockTrafficHistory = [
    ...mockTrafficHistory.slice(-59),
    {
      timestamp_ms: Date.now(),
      up_bps: up,
      down_bps: down,
      upload_total: mockUploadTotal,
      download_total: mockDownloadTotal,
      memory_bytes: 39 * 1024 * 1024 + Math.floor(Math.random() * 3 * 1024 * 1024),
    },
  ];
}

function allGroups(): AppGroup[] {
  return [...mockPresetGroups, ...mockState.custom_groups];
}

function currentDiscoveryStatus(): DiscoveryStatus {
  if (!mockDiscovery.active || !mockDiscoveryStartedAt) return mockDiscovery;
  const elapsed = Math.floor((Date.now() - mockDiscoveryStartedAt) / 1000);
  const remaining = Math.max(0, mockDiscovery.timeout_secs - elapsed);
  const captured = Math.min(18, 2 + Math.floor(elapsed / 2));
  if (remaining === 0) {
    mockDiscovery = { ...mockDiscovery, active: false, remaining_secs: 0, captured_count: captured };
    mockDiscoveryStartedAt = null;
  } else {
    mockDiscovery = { ...mockDiscovery, remaining_secs: remaining, captured_count: captured };
  }
  return mockDiscovery;
}

function buildSnapshot(): AppStateSnapshot {
  const pacUrl = `http://127.0.0.1:${mockState.settings.pac_port}/proxy.pac?rev=${mockPacRevision}`;
  return {
    state: structuredClone(mockState),
    groups: structuredClone(allGroups()),
    pac_url: pacUrl,
    pac_port: mockState.settings.pac_port,
    pac_revision: mockPacRevision,
    sysproxy_status: mockSysProxyActive
      ? { kind: "active", pac_url: pacUrl }
      : { kind: "inactive" },
    manual_proxy_conflict: null,
    discovery_status: currentDiscoveryStatus(),
  };
}

function buildPacScript(): string {
  const proxyTarget = HAS_EMBEDDED_CORE
    ? `PROXY 127.0.0.1:${mockState.settings.main_proxy_port}`
    : (() => {
        const def = mockState.external_ports.find((p) => p.is_default && p.enabled) ?? mockState.external_ports[0];
        if (!def) return "DIRECT";
        return `${def.protocol === "socks5" ? "SOCKS5" : "PROXY"} ${def.host}:${def.port}`;
      })();

  if (mockState.proxy_mode === "direct") {
    return `// Mei-PAC Generated Script (rev ${mockPacRevision}, mode: direct)\nfunction FindProxyForURL(url, host) {\n  return "DIRECT";\n}\n`;
  }
  if (mockState.proxy_mode === "global") {
    return `// Mei-PAC Generated Script (rev ${mockPacRevision}, mode: global)\nfunction FindProxyForURL(url, host) {\n  if (isPlainHostName(host) || host === "127.0.0.1" || host === "localhost") return "DIRECT";\n  return "${proxyTarget}";\n}\n`;
  }

  const suffixes = allGroups()
    .filter((g) => g.enabled)
    .flatMap((g) => g.rules.filter((r) => r.enabled && r.action === "proxy"))
    .map((r) => r.pattern);

  return [
    `// Generated PAC Script (rev ${mockPacRevision}, mode: smart-connect)`,
    `// Whitelist-first: unmatched hosts always return DIRECT. No dnsResolve().`,
    `var PROXY_SUFFIXES = ${JSON.stringify(suffixes, null, 2)};`,
    ``,
    `function FindProxyForURL(url, host) {`,
    `  if (isPlainHostName(host) || host === "localhost" || host === "127.0.0.1") {`,
    `    return "DIRECT";`,
    `  }`,
    `  var h = host.toLowerCase();`,
    `  for (var i = 0; i < PROXY_SUFFIXES.length; i++) {`,
    `    var s = PROXY_SUFFIXES[i].toLowerCase();`,
    `    if (h === s || h.slice(-(s.length + 1)) === "." + s) {`,
    `      return "${proxyTarget}";`,
    `    }`,
    `  }`,
    `  return "DIRECT";`,
    `}`,
  ].join("\n");
}

export const mockBackend = {
  async getAppCapabilities(): Promise<AppCapabilities> {
    return {
      has_embedded_core: HAS_EMBEDDED_CORE,
      app_version: "0.1.0",
      edition: HAS_EMBEDDED_CORE ? "meiroute" : "mei-pac",
    };
  },

  async getState(): Promise<AppStateSnapshot> {
    return buildSnapshot();
  },

  async setProxyMode(mode: ProxyMode): Promise<AppStateSnapshot> {
    mockState.proxy_mode = mode;
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async setSysproxyEnabled(enabled: boolean): Promise<AppStateSnapshot> {
    mockSysProxyActive = enabled;
    return buildSnapshot();
  },

  async saveAppGroup(group: AppGroup): Promise<AppStateSnapshot> {
    if (group.is_preset) {
      mockPresetGroups = mockPresetGroups.map((g) => (g.id === group.id ? group : g));
    } else {
      const exists = mockState.custom_groups.some((g) => g.id === group.id);
      if (exists) {
        mockState.custom_groups = mockState.custom_groups.map((g) => (g.id === group.id ? group : g));
      } else {
        mockState.custom_groups = [...mockState.custom_groups, { ...group, id: group.id || nextId("custom") }];
      }
    }
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async deleteCustomGroup(groupId: string): Promise<AppStateSnapshot> {
    mockState.custom_groups = mockState.custom_groups.filter((g) => g.id !== groupId);
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async toggleGroupEnabled(groupId: string, enabled: boolean): Promise<AppStateSnapshot> {
    mockPresetGroups = mockPresetGroups.map((g) => (g.id === groupId ? { ...g, enabled } : g));
    mockState.custom_groups = mockState.custom_groups.map((g) => (g.id === groupId ? { ...g, enabled } : g));
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async quickAddRule(
    groupId: string,
    ruleType: RuleType,
    value: string,
    action: RuleAction,
    targetId: string | null,
  ): Promise<AppStateSnapshot> {
    const newRule = {
      id: nextId("rule"),
      rule_type: ruleType,
      pattern: value.trim(),
      action,
      enabled: true,
      target_id: targetId,
      source: "manual" as const,
      note: null,
    };
    const updateList = (list: AppGroup[]) =>
      list.map((g) => (g.id === groupId ? { ...g, rules: [...g.rules, newRule] } : g));
    mockPresetGroups = updateList(mockPresetGroups);
    mockState.custom_groups = updateList(mockState.custom_groups);
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async saveExternalPorts(ports: ExternalPortConfig[]): Promise<AppStateSnapshot> {
    mockState.external_ports = ports;
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async saveSettings(settings: AppSettings): Promise<AppStateSnapshot> {
    mockState.settings = settings;
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async previewPac(): Promise<string> {
    return buildPacScript();
  },

  async getPacStructuredPreview(): Promise<PacStructuredPreview> {
    const proxyTarget = HAS_EMBEDDED_CORE
      ? `PROXY 127.0.0.1:${mockState.settings.main_proxy_port}`
      : (() => {
          const def =
            mockState.external_ports.find((p) => p.is_default && p.enabled) ??
            mockState.external_ports[0];
          return def
            ? `${def.protocol === "socks5" ? "SOCKS5" : "PROXY"} ${def.host}:${def.port}`
            : "DIRECT";
        })();

    const directRules: PacPreviewRule[] = [];
    const proxyRules: PacPreviewRule[] = [];
    for (const g of allGroups()) {
      if (!g.enabled) continue;
      for (const r of g.rules) {
        if (!r.enabled) continue;
        const item: PacPreviewRule = {
          group_name: g.name,
          rule_type: r.rule_type,
          pattern: r.pattern,
          action: r.action,
          target_directive: r.action === "direct" ? "DIRECT" : proxyTarget,
        };
        if (r.action === "direct") directRules.push(item);
        else proxyRules.push(item);
      }
    }

    return {
      proxy_mode: mockState.proxy_mode,
      diagnostic_mode: mockDiscovery.active ? mockDiscovery.mode : null,
      default_directive: proxyTarget,
      fallback_directive: mockState.proxy_mode === "global" ? proxyTarget : "DIRECT",
      total_rules: directRules.length + proxyRules.length,
      stages: [
        {
          id: "lan_bypass",
          order: 1,
          title: "局域网与回环直连",
          description: "本机回环、单标签主机名、.local 及私网段始终直连，零 DNS 阻塞。",
          action_summary: "DIRECT",
          rules: [
            {
              group_name: "内置系统保护",
              rule_type: "domain_suffix",
              pattern: "localhost / *.local",
              action: "direct",
              target_directive: "DIRECT",
            },
            {
              group_name: "内置系统保护",
              rule_type: "ip_cidr",
              pattern: "127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16",
              action: "direct",
              target_directive: "DIRECT",
            },
          ],
        },
        {
          id: "direct_exceptions",
          order: 2,
          title: "例外直连规则",
          description: "优先于代理规则评估，命中即强制直连。",
          action_summary: "DIRECT",
          rules: directRules,
        },
        {
          id: "proxy_rules",
          order: 3,
          title: "智能代理规则",
          description: "按 精确域名 → 最长后缀 → 字面 IP/CIDR → URL 模式 顺序匹配。",
          action_summary: proxyTarget,
          rules: proxyRules,
        },
        {
          id: "fallback",
          order: 4,
          title: "兜底策略",
          description: "白名单优先：未命中任何智能连接规则的流量一律直连放行。",
          action_summary: mockState.proxy_mode === "global" ? proxyTarget : "DIRECT",
          rules: [],
        },
      ],
    };
  },

  async evaluatePacUrl(rawUrl: string): Promise<PacEvalResult> {
    const trimmed = rawUrl.trim();
    const withScheme = trimmed.includes("://") ? trimmed : `https://${trimmed}`;
    let parsed: URL;
    try {
      parsed = new URL(withScheme);
    } catch {
      throw new Error("无效的 URL 格式");
    }
    const isHttps = parsed.protocol === "https:";
    const httpsPathStripped = isHttps && (parsed.pathname !== "/" || Boolean(parsed.search));
    const normalizedUrl = isHttps ? `${parsed.protocol}//${parsed.host}/` : parsed.toString();
    const host = parsed.hostname.toLowerCase();

    if (mockState.proxy_mode === "direct") {
      return {
        decision: "DIRECT",
        matched_rule: "直连暂停模式",
        normalized_url: normalizedUrl,
        https_path_stripped: httpsPathStripped,
      };
    }

    const proxyTarget = HAS_EMBEDDED_CORE
      ? `PROXY 127.0.0.1:${mockState.settings.main_proxy_port}`
      : (() => {
          const def = mockState.external_ports.find((p) => p.is_default && p.enabled) ?? mockState.external_ports[0];
          return def ? `${def.protocol === "socks5" ? "SOCKS5" : "PROXY"} ${def.host}:${def.port}` : "DIRECT";
        })();

    if (mockState.proxy_mode === "global") {
      return {
        decision: proxyTarget,
        matched_rule: "全局代理模式",
        normalized_url: normalizedUrl,
        https_path_stripped: httpsPathStripped,
      };
    }

    for (const group of allGroups()) {
      if (!group.enabled) continue;
      for (const rule of group.rules) {
        if (!rule.enabled) continue;
        const p = rule.pattern.toLowerCase();
        const hit =
          rule.rule_type === "domain_exact"
            ? host === p
            : host === p || host.endsWith(`.${p}`);
        if (hit) {
          return {
            decision: rule.action === "direct" ? "DIRECT" : proxyTarget,
            matched_rule: `${group.name} · ${rule.pattern} (${rule.action === "direct" ? "例外直连" : "智能代理"})`,
            normalized_url: normalizedUrl,
            https_path_stripped: httpsPathStripped,
          };
        }
      }
    }

    return {
      decision: "DIRECT",
      matched_rule: null,
      normalized_url: normalizedUrl,
      https_path_stripped: httpsPathStripped,
    };
  },

  async exportConfigJson(): Promise<string> {
    return JSON.stringify(mockState, null, 2);
  },

  async importConfigJson(json: string): Promise<AppStateSnapshot> {
    const parsed = JSON.parse(json) as PersistedState;
    if (!parsed || typeof parsed !== "object" || !parsed.settings) {
      throw new Error("配置 JSON 结构不合法");
    }
    mockState = parsed;
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async checkSysproxyConflict(): Promise<ManualProxyConflict | null> {
    return null;
  },

  async getLogDirPath(): Promise<string> {
    return "~/Library/Logs/MeiPAC";
  },

  async listRunningApps(): Promise<string[]> {
    return ["Cursor", "Google Chrome", "Discord", "Telegram", "Python", "node", "Slack"];
  },

  async startDiscovery(
    mode: DiscoveryMode,
    timeoutSecs?: number | null,
    targetApp?: string | null,
  ): Promise<DiscoveryStatus> {
    const secs = timeoutSecs ?? mockState.settings.discovery_timeout_secs;
    const normalizedApp = targetApp?.trim() ? targetApp.trim() : null;
    mockDiscoveryStartedAt = Date.now();
    mockDiscovery = {
      active: true,
      mode,
      started_at_ms: mockDiscoveryStartedAt,
      timeout_secs: secs,
      remaining_secs: secs,
      observer_port: 17910,
      captured_count: 2,
      target_app: normalizedApp,
    };
    return mockDiscovery;
  },

  async stopDiscoveryAndProbe(): Promise<DiscoveryProbeResult> {
    const mode = mockDiscovery.mode;
    mockDiscovery = {
      ...mockDiscovery,
      active: false,
      remaining_secs: 0,
      observer_port: null,
    };
    mockDiscoveryStartedAt = null;

    return {
      mode,
      captured_count: 5,
      suggestions: [
        {
          host: "api.cursor.sh",
          port: 443,
          process_name: "Cursor",
          hit_count: 14,
          direct_ok: false,
          direct_status: "timeout",
          direct_latency_ms: null,
          proxy_ok: true,
          proxy_status: "reachable",
          proxy_latency_ms: 86,
          recommended: true,
          already_in_rules: false,
        },
        {
          host: "repo.cursor.sh",
          port: 443,
          process_name: "Cursor",
          hit_count: 6,
          direct_ok: false,
          direct_status: "reset",
          direct_latency_ms: null,
          proxy_ok: true,
          proxy_status: "reachable",
          proxy_latency_ms: 92,
          recommended: true,
          already_in_rules: false,
        },
        {
          host: "static.huggingface.co",
          port: 443,
          process_name: "Python",
          hit_count: 9,
          direct_ok: false,
          direct_status: "timeout",
          direct_latency_ms: null,
          proxy_ok: true,
          proxy_status: "reachable",
          proxy_latency_ms: 118,
          recommended: true,
          already_in_rules: false,
        },
        {
          host: "cdn.jsdelivr.net",
          port: 443,
          process_name: "Chrome",
          hit_count: 11,
          direct_ok: true,
          direct_status: "reachable",
          direct_latency_ms: 34,
          proxy_ok: true,
          proxy_status: "reachable",
          proxy_latency_ms: 72,
          recommended: false,
          already_in_rules: false,
        },
      ],
      wildcard_suggestions: [
        {
          base_domain: "cursor.sh",
          suggested_pattern: "*.cursor.sh",
          matched_domains: ["api.cursor.sh", "repo.cursor.sh"],
        },
      ],
    };
  },

  async getDiscoveryStatus(): Promise<DiscoveryStatus> {
    return currentDiscoveryStatus();
  },

  async getDiscoveryTelemetry(): Promise<DiscoveryTelemetrySnapshot> {
    const st = currentDiscoveryStatus();
    const now = Date.now();
    return {
      active: st.active,
      mode: st.mode,
      target_app: st.target_app ?? null,
      observer_port: st.observer_port ?? null,
      remaining_secs: st.remaining_secs,
      timeout_secs: st.timeout_secs,
      source_counts: st.active
        ? { observer: 2, mihomo: 1, socket: 1 }
        : { observer: 0, mihomo: 0, socket: 0 },
      events: st.active
        ? [
            {
              id: "daily-cloudcode-pa.googleapis.com:443",
              timestamp_ms: now - 400,
              source: "socket",
              process_name: "Antigravity",
              parent_process: "Gemini",
              pid: 4821,
              host: "daily-cloudcode-pa.googleapis.com",
              resolved_ip: "142.250.190.46",
              port: 443,
              protocol: "HTTPS",
              phase: "done",
              direct_status: "tls_error",
              direct_latency_ms: null,
              proxy_status: "reachable",
              proxy_latency_ms: 142,
              hit_count: 4,
              matched_target_app: true,
              note: "直连 TLS SNI 握手被重置 · 子进程归属自 Gemini",
            },
            {
              id: "generativelanguage.googleapis.com:443",
              timestamp_ms: now - 900,
              source: "mihomo",
              process_name: "Gemini",
              parent_process: null,
              pid: 4800,
              host: "generativelanguage.googleapis.com",
              resolved_ip: "142.250.199.10",
              port: 443,
              protocol: "HTTPS",
              phase: "done",
              direct_status: "timeout",
              direct_latency_ms: null,
              proxy_status: "reachable",
              proxy_latency_ms: 118,
              hit_count: 6,
              matched_target_app: true,
              note: "直连 TLS 握手超时",
            },
          ]
        : [],
    };
  },

  async applyDiscoverySuggestions(
    groupId: string,
    newGroupName: string | null,
    targetId: string | null,
    domains: string[],
    asSuffix: boolean,
  ): Promise<AppStateSnapshot> {
    const newRules = domains.map((d) => ({
      id: nextId("disc"),
      rule_type: (asSuffix ? "domain_suffix" : "domain_exact") as RuleType,
      pattern: d.replace(/^\*\./, ""),
      action: "proxy" as const,
      enabled: true,
      target_id: targetId,
      source: "discovery" as const,
      note: "自动探测写入",
    }));

    if (newGroupName && newGroupName.trim()) {
      mockState.custom_groups.push({
        id: nextId("custom"),
        name: newGroupName.trim(),
        category: "自动探测",
        enabled: true,
        is_preset: false,
        target_id: targetId,
        rules: newRules,
      });
    } else {
      const append = (list: AppGroup[]) =>
        list.map((g) => (g.id === groupId ? { ...g, rules: [...g.rules, ...newRules] } : g));
      mockPresetGroups = append(mockPresetGroups);
      mockState.custom_groups = append(mockState.custom_groups);
    }

    mockPacRevision += 1;
    return buildSnapshot();
  },

  async pruneDiscoveryRules(domains: string[]): Promise<AppStateSnapshot> {
    const targets = new Set(domains.map((d) => d.trim().replace(/^\*\./, "").toLowerCase()));
    mockState.custom_groups = mockState.custom_groups.map((g) => ({
      ...g,
      rules: g.rules.filter(
        (r) => !targets.has(r.pattern.trim().replace(/^\*\./, "").toLowerCase()),
      ),
    }));
    mockPacRevision += 1;
    return buildSnapshot();
  },

  // MeiRoute (embedded core) mock commands
  async listSubscriptions(): Promise<SubscriptionSummaryWithRaw[]> {
    return structuredClone(mockSubscriptions);
  },

  async addSubscriptionUrl(name: string, url: string): Promise<SubscriptionSummaryWithRaw[]> {
    const id = nextId("sub");
    mockSubscriptions.push({
      id,
      name: name.trim(),
      url: url.trim(),
      enabled: true,
      node_count: 8,
      provider_count: 0,
      userinfo: {
        upload: 0,
        download: 5 * 1024 ** 3,
        total: 100 * 1024 ** 3,
        expire: Math.floor(Date.now() / 1000) + 86400 * 30,
      },
      manual_quota_gb: null,
      remaining_gb: 95,
      last_updated: Math.floor(Date.now() / 1000),
    });
    mockNodes.push({
      namespaced_name: `${id}::HK-Edge-01`,
      subscription_id: id,
      subscription_name: name.trim(),
      original_name: "HK-Edge-01",
      node_type: "vless",
      delay_ms: 56,
    });
    return structuredClone(mockSubscriptions);
  },

  async importSubscriptionYaml(
    name: string,
    _yamlContent: string,
    manualQuotaGb: number | null,
  ): Promise<SubscriptionSummaryWithRaw[]> {
    const id = nextId("sub");
    mockSubscriptions.push({
      id,
      name: name.trim(),
      url: null,
      enabled: true,
      node_count: 6,
      provider_count: 0,
      userinfo: null,
      manual_quota_gb: manualQuotaGb,
      remaining_gb: manualQuotaGb,
      last_updated: Math.floor(Date.now() / 1000),
    });
    mockNodes.push({
      namespaced_name: `${id}::SG-Local-01`,
      subscription_id: id,
      subscription_name: name.trim(),
      original_name: "SG-Local-01",
      node_type: "trojan",
      delay_ms: 71,
    });
    return structuredClone(mockSubscriptions);
  },

  async refreshSubscription(subId: string): Promise<SubscriptionSummaryWithRaw[]> {
    mockSubscriptions = mockSubscriptions.map((s) =>
      s.id === subId ? { ...s, last_updated: Math.floor(Date.now() / 1000) } : s,
    );
    return structuredClone(mockSubscriptions);
  },

  async updateSubscriptionMeta(params: {
    subId: string;
    name: string;
    url: string | null;
    enabled: boolean;
    updateIntervalMins: number | null;
  }): Promise<SubscriptionSummaryWithRaw[]> {
    mockSubscriptions = mockSubscriptions.map((s) =>
      s.id === params.subId
        ? {
            ...s,
            name: params.name.trim() || s.name,
            url: params.url?.trim() ? params.url.trim() : s.url ? null : null,
            enabled: params.enabled,
            update_interval_mins: params.updateIntervalMins,
          }
        : s,
    );
    mockNodes = mockNodes.map((n) =>
      n.subscription_id === params.subId
        ? { ...n, subscription_name: params.name.trim() || n.subscription_name }
        : n,
    );
    return structuredClone(mockSubscriptions);
  },

  async refreshAllSubscriptions(): Promise<SubscriptionSummaryWithRaw[]> {
    const now = Math.floor(Date.now() / 1000);
    mockSubscriptions = mockSubscriptions.map((s) =>
      s.enabled && s.url ? { ...s, last_updated: now } : s,
    );
    return structuredClone(mockSubscriptions);
  },

  async deleteSubscription(subId: string): Promise<SubscriptionSummaryWithRaw[]> {
    mockSubscriptions = mockSubscriptions.filter((s) => s.id !== subId);
    mockNodes = mockNodes.filter((n) => n.subscription_id !== subId);
    return structuredClone(mockSubscriptions);
  },

  async setSubscriptionManualQuota(
    subId: string,
    manualQuotaGb: number | null,
  ): Promise<SubscriptionSummaryWithRaw[]> {
    mockSubscriptions = mockSubscriptions.map((s) =>
      s.id === subId
        ? {
            ...s,
            manual_quota_gb: manualQuotaGb,
            remaining_gb: manualQuotaGb ?? s.remaining_gb,
          }
        : s,
    );
    return structuredClone(mockSubscriptions);
  },

  async getUnifiedNodes(): Promise<UnifiedNodeInfo[]> {
    return structuredClone(mockNodes);
  },

  async saveBrowserGroups(groups: AppGroup[]): Promise<AppStateSnapshot> {
    mockState.browser_groups = groups;
    return buildSnapshot();
  },

  async cloneMainChannelsToBrowser(): Promise<AppStateSnapshot> {
    const main = mockState.strategy_channels.filter((c) => c.channel_kind.type === "main_port");
    for (const ch of main) {
      mockState.strategy_channels.push({
        ...structuredClone(ch),
        id: nextId("ch-br"),
        name: `${ch.name} (浏览器)`,
        channel_kind: { type: "browser_port" },
      });
    }
    return buildSnapshot();
  },

  async saveStrategyChannels(channels: StrategyChannel[]): Promise<AppStateSnapshot> {
    mockState.strategy_channels = channels;
    for (const ch of channels) {
      if (!mockChannelStatuses[ch.id]) {
        mockChannelStatuses[ch.id] = {
          channel_id: ch.id,
          selected_node: mockNodes[0]?.namespaced_name ?? null,
          delay_ms: mockNodes[0]?.delay_ms ?? null,
          blocked_reason: null,
          last_evaluated_unix: Math.floor(Date.now() / 1000),
        };
      }
    }
    mockPacRevision += 1;
    return buildSnapshot();
  },

  async getChannelStatuses(): Promise<Record<string, ChannelRuntimeStatus>> {
    return structuredClone(mockChannelStatuses);
  },

  async triggerStrategyEvaluation(): Promise<Record<string, ChannelRuntimeStatus>> {
    const now = Math.floor(Date.now() / 1000);
    for (const key of Object.keys(mockChannelStatuses)) {
      const current = mockChannelStatuses[key];
      mockChannelStatuses[key] = {
        ...current,
        delay_ms: current.delay_ms ? Math.max(24, current.delay_ms + Math.floor(Math.random() * 14 - 7)) : 65,
        last_evaluated_unix: now,
      };
    }
    return structuredClone(mockChannelStatuses);
  },

  async getMihomoStatus(): Promise<MihomoRuntimeStatus> {
    const intervals = mockState.strategy_channels
      .filter((c) => c.enabled)
      .map((c) =>
        c.strategy.type === "fastest" || c.strategy.type === "quota_first"
          ? c.strategy.interval_secs
          : null,
      )
      .filter((v): v is number => v != null);
    const schedulerInterval = intervals.length > 0 ? Math.min(...intervals) : 300;
    return {
      running: mockMihomoRunning,
      version: mockMihomoRunning ? "v1.19.10" : null,
      binary_path: "/Applications/MeiRoute.app/Contents/MacOS/mihomo",
      work_dir: "~/Library/Application Support/MeiRoute/mihomo",
      controller_port: mockMihomoRunning ? 19090 : null,
      main_proxy_port: mockState.settings.main_proxy_port,
      active_channels: mockState.strategy_channels.filter((c) => c.enabled).length,
      total_nodes: mockNodes.length,
      scheduler_interval_secs: Math.min(3600, Math.max(15, schedulerInterval)),
      last_error: null,
    };
  },

  async startMihomo(): Promise<MihomoRuntimeStatus> {
    mockMihomoRunning = true;
    return mockBackend.getMihomoStatus();
  },

  async stopMihomo(): Promise<MihomoRuntimeStatus> {
    mockMihomoRunning = false;
    return mockBackend.getMihomoStatus();
  },

  async restartMihomo(): Promise<MihomoRuntimeStatus> {
    mockMihomoRunning = true;
    return mockBackend.getMihomoStatus();
  },

  async testAllNodesDelay(): Promise<Record<string, number>> {
    mockMihomoRunning = true;
    const delays: Record<string, number> = {};
    mockNodes = mockNodes.map((n) => {
      const next = Math.max(24, (n.delay_ms ?? 90) + Math.floor(Math.random() * 18 - 9));
      delays[n.namespaced_name] = next;
      return { ...n, delay_ms: next };
    });
    await mockBackend.triggerStrategyEvaluation();
    return delays;
  },

  async testSingleNodeDelay(namespacedName: string): Promise<number | null> {
    mockMihomoRunning = true;
    let measured: number | null = null;
    mockNodes = mockNodes.map((n) => {
      if (n.namespaced_name !== namespacedName) return n;
      measured = Math.max(22, (n.delay_ms ?? 85) + Math.floor(Math.random() * 16 - 8));
      return { ...n, delay_ms: measured };
    });
    return measured;
  },

  async getAppLogs(params?: {
    level?: string | null;
    source?: string | null;
    search?: string | null;
    limit?: number | null;
  }): Promise<LogEntry[]> {
    const lvl = params?.level?.trim().toLowerCase();
    const src = params?.source?.trim().toLowerCase();
    const kw = params?.search?.trim().toLowerCase();
    let list = mockLogs.filter((entry) => {
      if (lvl && lvl !== "all" && entry.level !== lvl) return false;
      if (src && src !== "all" && entry.source !== src) return false;
      if (kw && !entry.message.toLowerCase().includes(kw) && !entry.source.toLowerCase().includes(kw)) {
        return false;
      }
      return true;
    });
    if (params?.limit != null && list.length > params.limit) {
      list = list.slice(list.length - params.limit);
    }
    return structuredClone(list);
  },

  async clearAppLogs(): Promise<void> {
    mockLogs = [
      {
        id: ++mockLogSeq,
        timestamp_ms: Date.now(),
        level: "info",
        source: "app",
        message: "日志缓冲已清空",
      },
    ];
  },

  async checkExitIps(): Promise<ChannelExitIpInfo[]> {
    const now = Date.now();
    const results: ChannelExitIpInfo[] = [
      {
        target_id: "direct",
        label: "本机直连",
        node_name: null,
        port: null,
        ip: "114.242.198.42",
        country: "中国",
        city: "北京",
        isp: "China Unicom",
        latency_ms: 28,
        error: null,
        checked_at_ms: now,
      },
    ];
    if (mockMihomoRunning) {
      results.push({
        target_id: "main_port",
        label: "主策略端口",
        node_name: "sub-alpha::HK-IEPL-01",
        port: mockState.settings.main_proxy_port,
        ip: "203.198.74.115",
        country: "中国香港",
        city: "香港",
        isp: "HKT Limited",
        latency_ms: 46,
        error: null,
        checked_at_ms: now,
      });
      for (const ch of mockState.strategy_channels) {
        if (!ch.enabled || ch.channel_kind.type !== "standalone_port") continue;
        const st = mockChannelStatuses[ch.id];
        const isJp = (st?.selected_node ?? "").includes("JP");
        results.push({
          target_id: ch.id,
          label: ch.name,
          node_name: st?.selected_node ?? null,
          port: ch.channel_kind.port,
          ip: isJp ? "103.152.220.88" : "185.220.101.64",
          country: isJp ? "日本" : "德国",
          city: isJp ? "东京" : "法兰克福",
          isp: isJp ? "NTT Communications" : "Hetzner Online",
          latency_ms: isJp ? 82 : 216,
          error: null,
          checked_at_ms: now,
        });
      }
    }
    return results;
  },

  async getMihomoConnections(): Promise<MihomoConnectionsSnapshot> {
    if (!mockMihomoRunning) {
      return { download_total: 0, upload_total: 0, memory: 0, connections: [] };
    }
    tickMockTraffic();
    const last = mockTrafficHistory[mockTrafficHistory.length - 1];
    return {
      download_total: mockDownloadTotal,
      upload_total: mockUploadTotal,
      memory: last?.memory_bytes ?? 39 * 1024 * 1024,
      connections: structuredClone(mockConnections),
    };
  },

  async closeMihomoConnection(id: string): Promise<void> {
    mockConnections = mockConnections.filter((c) => c.id !== id);
    mockLogs.push({
      id: ++mockLogSeq,
      timestamp_ms: Date.now(),
      level: "info",
      source: "mihomo",
      message: `已手动断开连接 ${id}`,
    });
  },

  async closeAllMihomoConnections(): Promise<void> {
    mockConnections = [];
    mockLogs.push({
      id: ++mockLogSeq,
      timestamp_ms: Date.now(),
      level: "info",
      source: "mihomo",
      message: "已手动断开全部活跃连接",
    });
  },

  async getTrafficHistory(): Promise<TrafficSample[]> {
    if (!mockMihomoRunning) return [];
    tickMockTraffic();
    return structuredClone(mockTrafficHistory);
  },

  async importPacRules(params: {
    pacContent: string;
    strategy: PacImportStrategy;
    targetGroupId: string | null;
    newGroupName: string | null;
    targetId: string | null;
  }): Promise<PacImportResult> {
    const parsed: { rule_type: RuleType; pattern: string; action: RuleAction }[] = [];
    const seen = new Set<string>();
    const addParsed = (rule_type: RuleType, pattern: string, action: RuleAction) => {
      const norm = pattern.trim().replace(/^\.+|\.+$/g, "").toLowerCase();
      if (!norm || norm === "localhost" || norm === "127.0.0.1") return;
      const key = `${rule_type}:${norm}`;
      if (!seen.has(key)) {
        seen.add(key);
        parsed.push({ rule_type, pattern: norm, action });
      }
    };

    for (const line of params.pacContent.split(/\r?\n/)) {
      const omega = line.match(/\/([^/]+)\/[a-zA-Z]*\.test\(\s*(?:host|h)\s*\)\s*\)\s*\{?\s*return\s+["']([^"']+)["']/);
      if (omega) {
        const body = omega[1];
        const action: RuleAction = omega[2].trim().toUpperCase() === "DIRECT" ? "direct" : "proxy";
        if (body.startsWith("(?:^|\\.)") && body.endsWith("$")) {
          addParsed("domain_suffix", body.slice(7, -1).replace(/\\\./g, "."), action);
        } else if (body.startsWith("^") && body.endsWith("$")) {
          const val = body.slice(1, -1).replace(/\\\./g, ".");
          if (/^\d+\.\d+\.\d+\.\d+$/.test(val)) {
            addParsed("ip_cidr", `${val}/32`, action);
          } else {
            addParsed("domain_exact", val, action);
          }
        } else if (body.endsWith("$")) {
          addParsed("domain_suffix", body.slice(0, -1).replace(/\\\./g, "."), action);
        }
        continue;
      }
      const dnsDom = line.match(/dnsDomainIs\(\s*(?:host|h)\s*,\s*["']([^"']+)["']\s*\)[^{;\n]*\{?\s*return\s+["']([^"']+)["']/);
      if (dnsDom) {
        addParsed("domain_suffix", dnsDom[1], dnsDom[2].trim().toUpperCase() === "DIRECT" ? "direct" : "proxy");
      }
    }

    if (parsed.length === 0) {
      throw new Error("未从 PAC 内容中解析出任何有效规则");
    }

    const existingPatterns = new Set<string>();
    for (const g of [...mockPresetGroups, ...mockState.custom_groups]) {
      if (g.is_preset && !g.enabled) continue;
      for (const r of g.rules) {
        if (r.enabled) existingPatterns.add(r.pattern.toLowerCase());
      }
    }

    let skipped = 0;
    const toAdd =
      params.strategy === "dedup_incremental"
        ? parsed.filter((p) => {
            if (existingPatterns.has(p.pattern)) {
              skipped += 1;
              return false;
            }
            existingPatterns.add(p.pattern);
            return true;
          })
        : parsed;

    const newRules = toAdd.map((r) => ({
      id: nextId("pac"),
      rule_type: r.rule_type,
      pattern: r.pattern,
      action: r.action,
      enabled: true,
      target_id: null,
      source: "manual" as const,
      note: "Imported from PAC",
    }));

    if (params.strategy === "clear_all_overwrite") {
      mockState.custom_groups = [];
      mockPresetGroups = mockPresetGroups.map((g) => ({ ...g, enabled: false }));
    }

    const groupName = params.newGroupName?.trim() || "导入 PAC";
    let targetGroup =
      (params.targetGroupId
        ? mockState.custom_groups.find((g) => g.id === params.targetGroupId) ??
          mockPresetGroups.find((g) => g.id === params.targetGroupId)
        : mockState.custom_groups.find(
            (g) => g.name.toLowerCase() === groupName.toLowerCase(),
          )) ?? null;

    if (!targetGroup) {
      targetGroup = {
        id: nextId("pac-grp"),
        name: groupName,
        category: "导入规则",
        enabled: true,
        is_preset: false,
        target_id: params.targetId,
        rules: newRules,
      };
      mockState.custom_groups.push(targetGroup);
    } else {
      targetGroup.enabled = true;
      if (params.strategy === "dedup_incremental") {
        targetGroup.rules = [...targetGroup.rules, ...newRules];
      } else {
        targetGroup.rules = newRules;
      }
    }

    mockPacRevision += 1;
    const snapshot = await this.getState();
    return {
      parsed_total: parsed.length,
      added: newRules.length,
      skipped_duplicates: skipped,
      group_id: targetGroup.id,
      group_name: targetGroup.name,
      snapshot,
    };
  },

  async getExtensionInfo(): Promise<ExtensionGuideInfo> {
    const port = mockState.settings.pac_port;
    return {
      bridge_url: `http://127.0.0.1:${port}/api/v1`,
      bridge_port: port,
      bridge_online: true,
      extension_dir: "/Users/demo/Documents/MeiSmartHelper",
      exists: true,
    };
  },

  async openExtensionFolder(): Promise<string> {
    return "/Users/demo/Documents/MeiSmartHelper";
  },
};
