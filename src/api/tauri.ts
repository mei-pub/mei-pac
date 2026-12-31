import { invoke } from "@tauri-apps/api/core";
import type {
  AppCapabilities,
  AppGroup,
  AppSettings,
  AppStateSnapshot,
  ChannelExitIpInfo,
  ChannelRuntimeStatus,
  ChannelsTab,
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
  PacStructuredPreview,
  PageId,
  ProxyMode,
  RuleAction,
  RuleType,
  StrategyChannel,
  SubscriptionSummaryWithRaw,
  TrafficSample,
  TransparentProxyStatus,
  TunDnsConflictInfo,
  TunElevationStatus,
  UnifiedNodeInfo,
} from "../types/ipc";
import { mockBackend } from "./mock";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

// 1. Capabilities
export async function getAppCapabilities(): Promise<AppCapabilities> {
  if (!isTauriRuntime()) return mockBackend.getAppCapabilities();
  return invoke<AppCapabilities>("get_app_capabilities");
}

// 2. Core PAC & State Commands
export async function getState(): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.getState();
  return invoke<AppStateSnapshot>("get_state");
}

export async function setProxyMode(mode: ProxyMode): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.setProxyMode(mode);
  return invoke<AppStateSnapshot>("set_proxy_mode", { mode });
}

export async function setSysproxyEnabled(enabled: boolean): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.setSysproxyEnabled(enabled);
  return invoke<AppStateSnapshot>("set_sysproxy_enabled", { enabled });
}

export async function saveAppGroup(group: AppGroup): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.saveAppGroup(group);
  return invoke<AppStateSnapshot>("save_app_group", { group });
}

export async function deleteCustomGroup(groupId: string): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.deleteCustomGroup(groupId);
  return invoke<AppStateSnapshot>("delete_custom_group", { groupId });
}

export async function toggleGroupEnabled(
  groupId: string,
  enabled: boolean,
): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.toggleGroupEnabled(groupId, enabled);
  return invoke<AppStateSnapshot>("toggle_group_enabled", { groupId, enabled });
}

export async function quickAddRule(params: {
  groupId: string;
  ruleType: RuleType;
  value: string;
  action: RuleAction;
  targetId: string | null;
}): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) {
    return mockBackend.quickAddRule(
      params.groupId,
      params.ruleType,
      params.value,
      params.action,
      params.targetId,
    );
  }
  return invoke<AppStateSnapshot>("quick_add_rule", params);
}

export async function saveExternalPorts(ports: ExternalPortConfig[]): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.saveExternalPorts(ports);
  return invoke<AppStateSnapshot>("save_external_ports", { ports });
}

export async function saveSettings(settings: AppSettings): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.saveSettings(settings);
  return invoke<AppStateSnapshot>("save_settings", { settings });
}

export async function previewPac(): Promise<string> {
  if (!isTauriRuntime()) return mockBackend.previewPac();
  return invoke<string>("preview_pac");
}

export async function getPacStructuredPreview(): Promise<PacStructuredPreview> {
  if (!isTauriRuntime()) return mockBackend.getPacStructuredPreview();
  return invoke<PacStructuredPreview>("get_pac_structured_preview");
}

export async function evaluatePacUrl(rawUrl: string): Promise<PacEvalResult> {
  if (!isTauriRuntime()) return mockBackend.evaluatePacUrl(rawUrl);
  return invoke<PacEvalResult>("evaluate_pac_url", { rawUrl });
}

export async function exportConfigJson(): Promise<string> {
  if (!isTauriRuntime()) return mockBackend.exportConfigJson();
  return invoke<string>("export_config_json");
}

export async function importConfigJson(json: string): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.importConfigJson(json);
  return invoke<AppStateSnapshot>("import_config_json", { json });
}

export async function importPacRules(params: {
  pacContent: string;
  strategy: PacImportStrategy;
  targetGroupId: string | null;
  newGroupName: string | null;
  targetId: string | null;
}): Promise<PacImportResult> {
  if (!isTauriRuntime()) return mockBackend.importPacRules(params);
  return invoke<PacImportResult>("import_pac_rules", params);
}

export async function checkSysproxyConflict(): Promise<ManualProxyConflict | null> {
  if (!isTauriRuntime()) return mockBackend.checkSysproxyConflict();
  return invoke<ManualProxyConflict | null>("check_sysproxy_conflict");
}

export async function getLogDirPath(): Promise<string> {
  if (!isTauriRuntime()) return mockBackend.getLogDirPath();
  return invoke<string>("get_log_dir_path");
}

export async function getExtensionInfo(): Promise<ExtensionGuideInfo> {
  if (!isTauriRuntime()) return mockBackend.getExtensionInfo();
  return invoke<ExtensionGuideInfo>("get_extension_info");
}

export async function openExtensionFolder(): Promise<string> {
  if (!isTauriRuntime()) return mockBackend.openExtensionFolder();
  return invoke<string>("open_extension_folder");
}

export async function saveBrowserGroups(groups: AppGroup[]): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.saveBrowserGroups(groups);
  return invoke<AppStateSnapshot>("save_browser_groups", { groups });
}

// 3. Auto-Discovery Commands
export async function listRunningApps(): Promise<string[]> {
  if (!isTauriRuntime()) return mockBackend.listRunningApps();
  return invoke<string[]>("list_running_apps");
}

export async function startDiscovery(
  mode: DiscoveryMode,
  timeoutSecs?: number | null,
  targetApp?: string | null,
): Promise<DiscoveryStatus> {
  if (!isTauriRuntime()) return mockBackend.startDiscovery(mode, timeoutSecs, targetApp);
  return invoke<DiscoveryStatus>("start_discovery", {
    mode,
    timeoutSecs: timeoutSecs ?? null,
    targetApp: targetApp?.trim() ? targetApp.trim() : null,
  });
}

export async function stopDiscoveryAndProbe(): Promise<DiscoveryProbeResult> {
  if (!isTauriRuntime()) return mockBackend.stopDiscoveryAndProbe();
  return invoke<DiscoveryProbeResult>("stop_discovery_and_probe");
}

export async function getDiscoveryStatus(): Promise<DiscoveryStatus> {
  if (!isTauriRuntime()) return mockBackend.getDiscoveryStatus();
  return invoke<DiscoveryStatus>("get_discovery_status");
}

export async function getDiscoveryTelemetry(): Promise<DiscoveryTelemetrySnapshot> {
  if (!isTauriRuntime()) return mockBackend.getDiscoveryTelemetry();
  return invoke<DiscoveryTelemetrySnapshot>("get_discovery_telemetry");
}

export async function openDiscoveryRadarWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_discovery_radar_window");
}

export async function closeDiscoveryRadarWindow(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("close_discovery_radar_window");
}

export async function applyDiscoverySuggestions(params: {
  groupId: string;
  newGroupName: string | null;
  targetId: string | null;
  domains: string[];
  asSuffix: boolean;
}): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) {
    return mockBackend.applyDiscoverySuggestions(
      params.groupId,
      params.newGroupName,
      params.targetId,
      params.domains,
      params.asSuffix,
    );
  }
  return invoke<AppStateSnapshot>("apply_discovery_suggestions", params);
}

export async function pruneDiscoveryRules(domains: string[]): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) {
    return mockBackend.pruneDiscoveryRules(domains);
  }
  return invoke<AppStateSnapshot>("prune_discovery_rules", { domains });
}

// 4. Embedded Core (MeiRoute) Commands
export async function listSubscriptions(): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.listSubscriptions();
  return invoke<SubscriptionSummaryWithRaw[]>("list_subscriptions");
}

export async function addSubscriptionUrl(
  name: string,
  url: string,
): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.addSubscriptionUrl(name, url);
  return invoke<SubscriptionSummaryWithRaw[]>("add_subscription_url", { name, url });
}

export async function importSubscriptionYaml(
  name: string,
  yamlContent: string,
  manualQuotaGb: number | null,
): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) {
    return mockBackend.importSubscriptionYaml(name, yamlContent, manualQuotaGb);
  }
  return invoke<SubscriptionSummaryWithRaw[]>("import_subscription_yaml", {
    name,
    yamlContent,
    manualQuotaGb,
  });
}

export async function refreshSubscription(subId: string): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.refreshSubscription(subId);
  return invoke<SubscriptionSummaryWithRaw[]>("refresh_subscription", { subId });
}

export async function updateSubscriptionMeta(params: {
  subId: string;
  name: string;
  url: string | null;
  enabled: boolean;
  updateIntervalMins: number | null;
}): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.updateSubscriptionMeta(params);
  return invoke<SubscriptionSummaryWithRaw[]>("update_subscription_meta", params);
}

export async function refreshAllSubscriptions(): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.refreshAllSubscriptions();
  return invoke<SubscriptionSummaryWithRaw[]>("refresh_all_subscriptions");
}

export async function deleteSubscription(subId: string): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.deleteSubscription(subId);
  return invoke<SubscriptionSummaryWithRaw[]>("delete_subscription", { subId });
}

export async function setSubscriptionManualQuota(
  subId: string,
  manualQuotaGb: number | null,
): Promise<SubscriptionSummaryWithRaw[]> {
  if (!isTauriRuntime()) return mockBackend.setSubscriptionManualQuota(subId, manualQuotaGb);
  return invoke<SubscriptionSummaryWithRaw[]>("set_subscription_manual_quota", {
    subId,
    manualQuotaGb,
  });
}

export async function getUnifiedNodes(): Promise<UnifiedNodeInfo[]> {
  if (!isTauriRuntime()) return mockBackend.getUnifiedNodes();
  return invoke<UnifiedNodeInfo[]>("get_unified_nodes");
}

export async function saveStrategyChannels(
  channels: StrategyChannel[],
): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.saveStrategyChannels(channels);
  return invoke<AppStateSnapshot>("save_strategy_channels", { channels });
}

export async function cloneMainChannelsToBrowser(): Promise<AppStateSnapshot> {
  if (!isTauriRuntime()) return mockBackend.cloneMainChannelsToBrowser();
  return invoke<AppStateSnapshot>("clone_main_channels_to_browser");
}

export async function getChannelStatuses(): Promise<Record<string, ChannelRuntimeStatus>> {
  if (!isTauriRuntime()) return mockBackend.getChannelStatuses();
  return invoke<Record<string, ChannelRuntimeStatus>>("get_channel_statuses");
}

export async function triggerStrategyEvaluation(): Promise<Record<string, ChannelRuntimeStatus>> {
  if (!isTauriRuntime()) return mockBackend.triggerStrategyEvaluation();
  return invoke<Record<string, ChannelRuntimeStatus>>("trigger_strategy_evaluation");
}

export async function getMihomoStatus(): Promise<MihomoRuntimeStatus> {
  if (!isTauriRuntime()) return mockBackend.getMihomoStatus();
  return invoke<MihomoRuntimeStatus>("get_mihomo_status");
}

export async function startMihomo(): Promise<MihomoRuntimeStatus> {
  if (!isTauriRuntime()) return mockBackend.startMihomo();
  return invoke<MihomoRuntimeStatus>("start_mihomo");
}

export async function stopMihomo(): Promise<MihomoRuntimeStatus> {
  if (!isTauriRuntime()) return mockBackend.stopMihomo();
  return invoke<MihomoRuntimeStatus>("stop_mihomo");
}

export async function restartMihomo(): Promise<MihomoRuntimeStatus> {
  if (!isTauriRuntime()) return mockBackend.restartMihomo();
  return invoke<MihomoRuntimeStatus>("restart_mihomo");
}

export async function testAllNodesDelay(): Promise<Record<string, number>> {
  if (!isTauriRuntime()) return mockBackend.testAllNodesDelay();
  return invoke<Record<string, number>>("test_all_nodes_delay");
}

export async function testSingleNodeDelay(namespacedName: string): Promise<number | null> {
  if (!isTauriRuntime()) return mockBackend.testSingleNodeDelay(namespacedName);
  return invoke<number | null>("test_single_node_delay", { namespacedName });
}

// 5. In-App Logs (Mei PAC & MeiRoute)
export async function getAppLogs(params?: {
  level?: string | null;
  source?: string | null;
  search?: string | null;
  limit?: number | null;
}): Promise<LogEntry[]> {
  if (!isTauriRuntime()) return mockBackend.getAppLogs(params);
  return invoke<LogEntry[]>("get_app_logs", {
    level: params?.level ?? null,
    source: params?.source ?? null,
    search: params?.search ?? null,
    limit: params?.limit ?? null,
  });
}

export async function clearAppLogs(): Promise<void> {
  if (!isTauriRuntime()) return mockBackend.clearAppLogs();
  return invoke<void>("clear_app_logs");
}

// 6. Exit IP Board & Traffic/Connections (MeiRoute)
export async function checkExitIps(): Promise<ChannelExitIpInfo[]> {
  if (!isTauriRuntime()) return mockBackend.checkExitIps();
  return invoke<ChannelExitIpInfo[]>("check_exit_ips");
}

export async function getMihomoConnections(): Promise<MihomoConnectionsSnapshot> {
  if (!isTauriRuntime()) return mockBackend.getMihomoConnections();
  return invoke<MihomoConnectionsSnapshot>("get_mihomo_connections");
}

export async function closeMihomoConnection(id: string): Promise<void> {
  if (!isTauriRuntime()) return mockBackend.closeMihomoConnection(id);
  return invoke<void>("close_mihomo_connection", { id });
}

export async function closeAllMihomoConnections(): Promise<void> {
  if (!isTauriRuntime()) return mockBackend.closeAllMihomoConnections();
  return invoke<void>("close_all_mihomo_connections");
}

export async function getTrafficHistory(): Promise<TrafficSample[]> {
  if (!isTauriRuntime()) return mockBackend.getTrafficHistory();
  return invoke<TrafficSample[]>("get_traffic_history");
}

export async function getTunElevationStatus(): Promise<TunElevationStatus> {
  if (!isTauriRuntime()) {
    return {
      mode: "prompt_each_time",
      persistent_installed: false,
      tun_active: false,
      helper_path: "/usr/local/libexec/meiroute-tun-helper.sh",
      sudoers_path: "/etc/sudoers.d/meiroute-tun",
      detail: "当前为临时授权模式（默认零提权，仅开启 TUN 时弹窗询问）",
    };
  }
  return invoke<TunElevationStatus>("get_tun_elevation_status");
}

export async function installTunPersistentAuth(): Promise<TunElevationStatus> {
  if (!isTauriRuntime()) {
    return {
      mode: "persistent_once",
      persistent_installed: true,
      tun_active: false,
      helper_path: "/usr/local/libexec/meiroute-tun-helper.sh",
      sudoers_path: "/etc/sudoers.d/meiroute-tun",
      detail: "已完成一次性授权，下次开启 TUN 无需输入密码",
    };
  }
  return invoke<TunElevationStatus>("install_tun_persistent_auth");
}

export async function revokeTunPersistentAuth(): Promise<TunElevationStatus> {
  if (!isTauriRuntime()) {
    return {
      mode: "prompt_each_time",
      persistent_installed: false,
      tun_active: false,
      helper_path: "/usr/local/libexec/meiroute-tun-helper.sh",
      sudoers_path: "/etc/sudoers.d/meiroute-tun",
      detail: "已撤销一次性授权，恢复为临时授权模式",
    };
  }
  return invoke<TunElevationStatus>("revoke_tun_persistent_auth");
}

export async function getTransparentProxyStatus(): Promise<TransparentProxyStatus> {
  if (!isTauriRuntime()) {
    return {
      supported_os: true,
      extension_bundled: false,
      active: false,
      bundle_id: "com.mei.route.transparent-proxy",
      detail: "Mock 模式：未嵌入签名系统扩展",
    };
  }
  return invoke<TransparentProxyStatus>("get_transparent_proxy_status");
}

export async function detectTunDnsConflict(): Promise<TunDnsConflictInfo> {
  if (!isTauriRuntime()) {
    return {
      has_conflict: false,
      detected_apps: [],
      loopback_dns_detected: false,
      reason: "Mock 模式：未检测到 DNS 冲突。",
      recommended_action: "可正常保持 TUN DNS 劫持开启。",
    };
  }
  return invoke<TunDnsConflictInfo>("detect_tun_dns_conflict");
}

// 7. Native Window & Tray Popover Controls
export async function openMainWindow(
  page?: PageId,
  channelsTab?: ChannelsTab,
): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("open_main_window", {
    page: page ?? null,
    channelsTab: channelsTab ?? null,
  });
}

export async function hideTrayPopover(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("hide_tray_popover");
}

export async function resizeTrayPopover(height: number): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("resize_tray_popover", { height });
}

export async function safeQuit(): Promise<void> {
  if (!isTauriRuntime()) return;
  return invoke<void>("safe_quit");
}
