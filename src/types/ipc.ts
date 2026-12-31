export interface AppCapabilities {
  has_embedded_core: boolean;
  app_version: string;
  edition: "mei-pac" | "meiroute" | string;
}

export type ProxyMode = "whitelist" | "global" | "direct";
export type NetworkTakeoverMode = "pac" | "system_proxy" | "tun" | "transparent_proxy";
export type TunElevationMode = "prompt_each_time" | "persistent_once";
export type RuleType =
  | "domain_exact"
  | "domain_suffix"
  | "ip_cidr"
  | "url_pattern"
  | "process_name";
export type RuleAction = "proxy" | "direct";
export type RuleSource = "manual" | "preset" | "discovery";
export type ProxyProtocol = "http" | "socks5";
export type DiscoveryMode = "incremental" | "full_direct" | "prune";
export type PacImportStrategy = "dedup_incremental" | "overwrite_group" | "clear_all_overwrite";

export interface PacImportResult {
  parsed_total: number;
  added: number;
  skipped_duplicates: number;
  group_id: string;
  group_name: string;
  snapshot: AppStateSnapshot;
}
export type ProbeStatus =
  | "pending"
  | "reachable"
  | "timeout"
  | "reset"
  | "tls_error"
  | "dns_error";

export type ListenPolicy =
  | { type: "loopback_only" }
  | { type: "lan_all" }
  | { type: "custom"; ip: string };

export type ChannelKind =
  | { type: "main_port" }
  | { type: "browser_port" }
  | { type: "standalone_port"; port: number; listen_policy?: ListenPolicy | null };

export interface NodeRef {
  subscription_id: string;
  node_name: string;
}

export type ChannelStrategy =
  | {
      type: "fixed";
      node_ref: NodeRef;
      block_on_missing: boolean;
      fallback_node?: NodeRef | null;
    }
  | {
      type: "fastest";
      tolerance_ms: number;
      interval_secs: number;
    }
  | {
      type: "quota_first";
      min_remaining_gb: number;
      interval_secs: number;
    };

export interface StrategyChannel {
  id: string;
  name: string;
  enabled: boolean;
  channel_kind: ChannelKind;
  strategy: ChannelStrategy;
  subscription_ids: string[];
  keyword_filter?: string | null;
  excluded_nodes?: NodeRef[];
}

export interface ExternalPortConfig {
  id: string;
  name: string;
  host: string;
  port: number;
  protocol: ProxyProtocol;
  is_default: boolean;
  enabled: boolean;
}

export interface AppSettings {
  pac_port: number;
  pac_listen_policy: ListenPolicy;
  main_proxy_port: number;
  main_proxy_listen_policy: ListenPolicy;
  browser_proxy_port: number;
  browser_proxy_listen_policy: ListenPolicy;
  autostart: boolean;
  silent_start: boolean;
  theme: string;
  log_level: string;
  auto_check_update: boolean;
  discovery_timeout_secs: number;
  network_takeover_mode: NetworkTakeoverMode;
  system_proxy_bypass: string[];
  tun_enabled: boolean;
  tun_stack: string;
  tun_dns_hijack: boolean;
  tun_elevation_mode?: TunElevationMode;
  ipv6_enabled: boolean;
  delay_test_url: string;
  tray_quick_actions?: string[];
  auto_adapt_network_change?: boolean;
}

export interface RuleItem {
  id: string;
  rule_type: RuleType;
  pattern: string;
  action: RuleAction;
  enabled: boolean;
  target_id?: string | null;
  source: RuleSource;
  note?: string | null;
}

export interface AppGroup {
  id: string;
  name: string;
  category: string;
  icon?: string | null;
  enabled: boolean;
  is_preset: boolean;
  target_id?: string | null;
  rules: RuleItem[];
}

export interface GroupOverlay {
  enabled?: boolean | null;
  target_id?: string | null;
  disabled_rule_ids: string[];
  added_rules: RuleItem[];
}

export interface PresetOverlay {
  groups: Record<string, GroupOverlay>;
}

export interface PersistedState {
  schema_version: number;
  proxy_mode: ProxyMode;
  sysproxy_enabled?: boolean;
  settings: AppSettings;
  preset_overlay: PresetOverlay;
  custom_groups: AppGroup[];
  browser_groups: AppGroup[];
  external_ports: ExternalPortConfig[];
  strategy_channels: StrategyChannel[];
}

export type SysProxyStatus =
  | { kind: "inactive" }
  | { kind: "active"; pac_url: string }
  | { kind: "manual_fallback"; pac_url: string; reason: string };

export interface ManualProxyConflict {
  service_name: string;
  http_proxy?: string | null;
  https_proxy?: string | null;
  socks_proxy?: string | null;
  reason: string;
}

export interface DiscoveryStatus {
  active: boolean;
  mode: DiscoveryMode;
  started_at_ms?: number | null;
  timeout_secs: number;
  remaining_secs: number;
  observer_port?: number | null;
  captured_count: number;
  target_app?: string | null;
}

export interface AppStateSnapshot {
  state: PersistedState;
  groups: AppGroup[];
  pac_url: string;
  pac_port: number;
  pac_revision: number;
  sysproxy_status: SysProxyStatus;
  manual_proxy_conflict?: ManualProxyConflict | null;
  discovery_status: DiscoveryStatus;
}

export interface PacEvalResult {
  decision: string;
  matched_rule?: string | null;
  normalized_url: string;
  https_path_stripped: boolean;
}

export interface PacPreviewRule {
  group_name: string;
  rule_type: RuleType;
  pattern: string;
  action: RuleAction;
  target_directive: string;
}

export interface PacPreviewStage {
  id: string;
  order: number;
  title: string;
  description: string;
  action_summary: string;
  rules: PacPreviewRule[];
}

export interface PacStructuredPreview {
  proxy_mode: ProxyMode;
  diagnostic_mode?: DiscoveryMode | null;
  default_directive: string;
  fallback_directive: string;
  total_rules: number;
  stages: PacPreviewStage[];
}

export interface ProbeSuggestion {
  host: string;
  port: number;
  process_name?: string | null;
  hit_count: number;
  direct_ok: boolean;
  direct_status: ProbeStatus;
  direct_latency_ms?: number | null;
  proxy_ok: boolean;
  proxy_status: ProbeStatus;
  proxy_latency_ms?: number | null;
  recommended: boolean;
  already_in_rules: boolean;
}

export interface WildcardSuggestion {
  base_domain: string;
  suggested_pattern: string;
  matched_domains: string[];
}

export interface DiscoveryProbeResult {
  mode: DiscoveryMode;
  captured_count: number;
  suggestions: ProbeSuggestion[];
  wildcard_suggestions: WildcardSuggestion[];
}

export interface LiveProbeEvent {
  id: string;
  timestamp_ms: number;
  source: "observer" | "mihomo" | "socket" | string;
  process_name?: string | null;
  parent_process?: string | null;
  pid?: number | null;
  host: string;
  resolved_ip?: string | null;
  port: number;
  protocol: string;
  phase: "captured" | "probing" | "done" | string;
  direct_status: ProbeStatus;
  direct_latency_ms?: number | null;
  proxy_status: ProbeStatus;
  proxy_latency_ms?: number | null;
  hit_count: number;
  matched_target_app: boolean;
  note?: string | null;
}

export interface DiscoverySourceCounts {
  observer: number;
  mihomo: number;
  socket: number;
  rules?: number;
}

export interface DiscoveryTelemetrySnapshot {
  active: boolean;
  mode: DiscoveryMode;
  target_app?: string | null;
  observer_port?: number | null;
  remaining_secs: number;
  timeout_secs: number;
  source_counts: DiscoverySourceCounts;
  events: LiveProbeEvent[];
}

// MeiRoute (embedded core) types:
export interface SubscriptionUserinfo {
  upload: number;
  download: number;
  total: number;
  expire?: number | null;
}

export interface SubscriptionSummaryWithRaw {
  id: string;
  name: string;
  url?: string | null;
  enabled: boolean;
  node_count: number;
  provider_count: number;
  userinfo?: SubscriptionUserinfo | null;
  manual_quota_gb?: number | null;
  remaining_gb?: number | null;
  last_updated?: number | null;
  update_interval_mins?: number | null;
}

export interface UnifiedNodeInfo {
  namespaced_name: string;
  subscription_id: string;
  subscription_name: string;
  original_name: string;
  node_type: string;
  server?: string | null;
  port?: number | null;
  udp?: boolean | null;
  delay_ms?: number | null;
}

export interface ChannelRuntimeStatus {
  channel_id: string;
  selected_node?: string | null;
  delay_ms?: number | null;
  blocked_reason?: string | null;
  last_evaluated_unix: number;
}

export interface MihomoRuntimeStatus {
  running: boolean;
  version?: string | null;
  binary_path?: string | null;
  work_dir: string;
  controller_port?: number | null;
  main_proxy_port: number;
  active_channels: number;
  total_nodes: number;
  scheduler_interval_secs: number;
  last_error?: string | null;
}

export interface TunElevationStatus {
  mode: TunElevationMode;
  persistent_installed: boolean;
  tun_active: boolean;
  helper_path: string;
  sudoers_path: string;
  detail: string;
}

export interface TransparentProxyStatus {
  supported_os: boolean;
  extension_bundled: boolean;
  active: boolean;
  bundle_id: string;
  detail: string;
}

// Wave 3: In-App Log Center, Exit IP Board, Traffic & Active Connections
export interface LogEntry {
  id: number;
  timestamp_ms: number;
  level: "info" | "warn" | "error" | "debug" | string;
  source: string;
  message: string;
}

export interface ChannelExitIpInfo {
  target_id: string;
  label: string;
  node_name?: string | null;
  port?: number | null;
  ip?: string | null;
  country?: string | null;
  city?: string | null;
  isp?: string | null;
  latency_ms?: number | null;
  error?: string | null;
  checked_at_ms: number;
}

export interface ActiveConnectionInfo {
  id: string;
  host: string;
  dst_port: string;
  network: string;
  rule: string;
  chains: string[];
  upload: number;
  download: number;
  start: string;
}

export interface MihomoConnectionsSnapshot {
  download_total: number;
  upload_total: number;
  memory: number;
  connections: ActiveConnectionInfo[];
}

export interface TrafficSample {
  timestamp_ms: number;
  up_bps: number;
  down_bps: number;
  upload_total: number;
  download_total: number;
  memory_bytes: number;
}

export interface ExtensionGuideInfo {
  bridge_url: string;
  bridge_port: number;
  bridge_online: boolean;
  extension_dir: string;
  exists: boolean;
}

export interface TunDnsConflictInfo {
  has_conflict: boolean;
  detected_apps: string[];
  loopback_dns_detected: boolean;
  reason: string;
  recommended_action: string;
}

// UI-only navigation types
export type PageId =
  | "overview"
  | "takeover"
  | "rules"
  | "discovery"
  | "ports"
  | "channels"
  | "subs"
  | "connections"
  | "pac"
  | "extension"
  | "logs"
  | "settings";

export type ChannelsTab = "main" | "browser" | "standalone";
export type ThemeMode = "system" | "light" | "dark";

export type TrayQuickActionId =
  | "discovery_incremental"
  | "discovery_full"
  | "copy_browser_port"
  | "copy_pac_url"
  | "open_takeover"
  | "open_browser_channel"
  | "open_rules"
  | "open_connections"
  | "open_logs"
  | "toggle_autostart";

export interface TrayQuickActionMeta {
  id: TrayQuickActionId;
  label: string;
  description: string;
  fullOnly?: boolean;
}

export const DEFAULT_TRAY_QUICK_ACTIONS: TrayQuickActionId[] = [
  "discovery_incremental",
  "copy_browser_port",
  "copy_pac_url",
];

export const TRAY_QUICK_ACTION_CATALOG: TrayQuickActionMeta[] = [
  {
    id: "discovery_incremental",
    label: "增量探测",
    description: "一键开启增量自动探测并跳转到白盒实时探测台",
  },
  {
    id: "discovery_full",
    label: "全量探测",
    description: "临时纯直连隔离排查新应用全部域名并打开白盒探测台",
  },
  {
    id: "copy_browser_port",
    label: "复制浏览器专属端口",
    description: "一键复制浏览器专属多策略端口地址（如 127.0.0.1:17895）",
    fullOnly: true,
  },
  {
    id: "copy_pac_url",
    label: "复制 PAC 地址",
    description: "复制本地 PAC 规则脚本地址，方便给其他设备或工具使用",
  },
  {
    id: "open_takeover",
    label: "网络接管中心",
    description: "直达网络接管页面，查看实时拓扑并切换 PAC / 系统代理 / TUN / 透明扩展",
  },
  {
    id: "open_browser_channel",
    label: "浏览器专属通道",
    description: "直达「策略通道 → 浏览器专属端口」管理多策略与浏览器规则",
    fullOnly: true,
  },
  {
    id: "open_rules",
    label: "智能连接规则",
    description: "快速打开规则分组与白名单管理页面",
  },
  {
    id: "open_connections",
    label: "实时连接监控",
    description: "快速查看当前活跃连接、流量走势与链路分布",
    fullOnly: true,
  },
  {
    id: "open_logs",
    label: "运行日志",
    description: "快速打开应用与内核实时日志中心",
  },
  {
    id: "toggle_autostart",
    label: "开机自启动开关",
    description: "在快捷托盘内直接切换开机自启动状态",
  },
];
