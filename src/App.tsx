import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { Menu, PanelTopOpen } from "lucide-react";
import * as api from "./api/tauri";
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
  ExternalPortConfig,
  MihomoRuntimeStatus,
  PacImportStrategy,
  PageId,
  ProxyMode,
  RuleAction,
  RuleType,
  StrategyChannel,
  SubscriptionSummaryWithRaw,
  TrafficSample,
  UnifiedNodeInfo,
} from "./types/ipc";
import { Sidebar, getNavItems } from "./components/Sidebar";
import { ModeSwitchBar } from "./components/ModeSwitchBar";
import { TrayPopover } from "./components/TrayPopover";
import { StatusDot, ToastContainer, type ToastItem } from "./components/UiPrimitives";
import { OverviewPage } from "./pages/OverviewPage";
import { RulesPage } from "./pages/RulesPage";
import { DiscoveryPage } from "./pages/DiscoveryPage";
import { ExternalPortsPage } from "./pages/ExternalPortsPage";
import { StrategyChannelsPage } from "./pages/StrategyChannelsPage";
import { SubscriptionsPage } from "./pages/SubscriptionsPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { PacTesterPage } from "./pages/PacTesterPage";
import { ExtensionGuidePage } from "./pages/ExtensionGuidePage";
import { LogsPage } from "./pages/LogsPage";
import { SettingsPage } from "./pages/SettingsPage";

const INITIAL_CAPABILITIES: AppCapabilities = {
  has_embedded_core: false,
  app_version: "0.1.0",
  edition: "mei-pac",
};

function useViewportSize() {
  const [size, setSize] = useState(() => ({
    width: typeof window !== "undefined" ? window.innerWidth : 1040,
    height: typeof window !== "undefined" ? window.innerHeight : 680,
  }));

  useEffect(() => {
    const onResize = () => {
      setSize({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  return size;
}

export default function App() {
  const { width, height } = useViewportSize();
  const layoutTier: "wide" | "rail" | "drawer" =
    width >= 960 ? "wide" : width >= 680 ? "rail" : "drawer";
  const compactHeight = height < 540;

  const [capabilities, setCapabilities] = useState<AppCapabilities>(INITIAL_CAPABILITIES);
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null);
  const [logDirPath, setLogDirPath] = useState("");
  const [loading, setLoading] = useState(true);

  // MeiRoute embedded-core state
  const [subscriptions, setSubscriptions] = useState<SubscriptionSummaryWithRaw[]>([]);
  const [nodes, setNodes] = useState<UnifiedNodeInfo[]>([]);
  const [channelStatuses, setChannelStatuses] = useState<Record<string, ChannelRuntimeStatus>>({});
  const [mihomoStatus, setMihomoStatus] = useState<MihomoRuntimeStatus | null>(null);
  const [exitIps, setExitIps] = useState<ChannelExitIpInfo[]>([]);
  const [checkingExitIps, setCheckingExitIps] = useState(false);
  const [trafficHistory, setTrafficHistory] = useState<TrafficSample[]>([]);

  // Discovery probe results
  const [probeResult, setProbeResult] = useState<DiscoveryProbeResult | null>(null);

  // Navigation & overlay state
  const [activePage, setActivePage] = useState<PageId>("overview");
  const [channelsTab, setChannelsTab] = useState<ChannelsTab>("main");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [trayOpen, setTrayOpen] = useState(false);

  // Toast notifications
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(0);

  const notify = useCallback(
    (tone: ToastItem["tone"], message: string) => {
      const id = ++toastSeq.current;
      setToasts((prev) => [...prev.slice(-3), { id, tone, message }]);
      setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 3600);
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const hasEmbeddedCore = capabilities.has_embedded_core;
  const productName = hasEmbeddedCore ? "MeiRoute" : "Mei PAC";

  const refreshCoreData = useCallback(async () => {
    const [subs, unifiedNodes, statuses, coreStatus] = await Promise.all([
      api.listSubscriptions(),
      api.getUnifiedNodes(),
      api.getChannelStatuses(),
      api.getMihomoStatus(),
    ]);
    setSubscriptions(subs);
    setNodes(unifiedNodes);
    setChannelStatuses(statuses);
    setMihomoStatus(coreStatus);
  }, []);

  // Initial bootstrap
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const caps = await api.getAppCapabilities();
        if (cancelled) return;
        setCapabilities(caps);

        const [stateSnap, logPath] = await Promise.all([
          api.getState(),
          api.getLogDirPath().catch(() => ""),
        ]);
        if (cancelled) return;
        setSnapshot(stateSnap);
        setLogDirPath(logPath);

        if (caps.has_embedded_core) {
          await refreshCoreData();
        }
      } catch (err) {
        if (!cancelled) {
          notify("error", err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [notify, refreshCoreData]);

  // Sync document title
  useEffect(() => {
    document.title = productName;
  }, [productName]);

  // Listen for navigation events from the native tray popover window & sync state on focus
  useEffect(() => {
    const refreshLive = () => {
      void api.getState().then(setSnapshot).catch(() => {});
      if (hasEmbeddedCore) {
        void refreshCoreData().catch(() => {});
      }
    };

    window.addEventListener("focus", refreshLive);

    let unlisten: (() => void) | null = null;
    let disposed = false;
    if (api.isTauriRuntime()) {
      void listen<{ page: PageId; channels_tab?: ChannelsTab | null }>(
        "tray-navigate",
        (event) => {
          const { page, channels_tab } = event.payload;
          if (page) {
            setActivePage(page);
          }
          if (channels_tab) {
            setChannelsTab(channels_tab);
          }
          refreshLive();
        },
      ).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    }

    return () => {
      disposed = true;
      window.removeEventListener("focus", refreshLive);
      unlisten?.();
    };
  }, [hasEmbeddedCore, refreshCoreData]);

  // Sync light / dark / system theme
  const themeSetting = snapshot?.state.settings.theme ?? "system";
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");

    const apply = () => {
      const dark = themeSetting === "dark" || (themeSetting === "system" && mq.matches);
      root.classList.toggle("dark", dark);
    };

    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themeSetting]);

  // Guard invalid page if edition changes
  useEffect(() => {
    if (
      !hasEmbeddedCore &&
      (activePage === "channels" || activePage === "subs" || activePage === "connections")
    ) {
      setActivePage("overview");
    } else if (hasEmbeddedCore && activePage === "ports") {
      setActivePage("overview");
    }
  }, [hasEmbeddedCore, activePage]);

  // Poll traffic history for Overview mini-card when in MeiRoute overview
  useEffect(() => {
    if (!hasEmbeddedCore || activePage !== "overview") return;
    let cancelled = false;
    const poll = async () => {
      try {
        const hist = await api.getTrafficHistory();
        if (!cancelled) setTrafficHistory(hist);
      } catch {
        // ignore transient polling errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasEmbeddedCore, activePage]);

  // Poll discovery status every 1s while active
  const discoveryActive = snapshot?.discovery_status.active ?? false;
  useEffect(() => {
    if (!discoveryActive) return;
    const timer = window.setInterval(async () => {
      try {
        const nextStatus = await api.getDiscoveryStatus();
        setSnapshot((prev) =>
          prev ? { ...prev, discovery_status: nextStatus } : prev,
        );
        if (!nextStatus.active) {
          const fresh = await api.getState();
          setSnapshot(fresh);
        }
      } catch {
        // Ignore transient polling errors
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [discoveryActive]);

  // Unified IPC action handlers
  const handleNavigate = (page: PageId, tab?: ChannelsTab) => {
    setActivePage(page);
    if (tab) setChannelsTab(tab);
  };

  const handleSetMode = async (mode: ProxyMode) => {
    try {
      const next = await api.setProxyMode(mode);
      setSnapshot(next);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleSysProxy = async (enabled: boolean) => {
    try {
      const next = await api.setSysproxyEnabled(enabled);
      setSnapshot(next);
      const isDirectProxy = next.state.settings.network_takeover_mode === "system_proxy";
      notify(
        "success",
        enabled
          ? isDirectProxy
            ? "系统代理直连已开启"
            : "系统 PAC 接管已开启"
          : "已停用并还原系统代理",
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveSettings = async (settings: AppSettings) => {
    try {
      const next = await api.saveSettings(settings);
      setSnapshot(next);
      if (hasEmbeddedCore) {
        api.getMihomoStatus().then(setMihomoStatus).catch(() => {});
      }
      notify("success", "系统设置已保存");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleAutostart = async (autostart: boolean) => {
    if (!snapshot) return;
    await handleSaveSettings({ ...snapshot.state.settings, autostart });
  };

  const handleCopyPacUrl = () => {
    if (!snapshot) return;
    navigator.clipboard?.writeText(snapshot.pac_url).catch(() => {});
    notify("success", "已复制 PAC 地址");
  };

  const handleQuickAddRule = async (params: {
    groupId: string;
    ruleType: RuleType;
    value: string;
    action: RuleAction;
    targetId: string | null;
  }) => {
    try {
      const next = await api.quickAddRule(params);
      setSnapshot(next);
      notify("success", `已添加规则 ${params.value}`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveGroup = async (group: AppGroup) => {
    try {
      const next = await api.saveAppGroup(group);
      setSnapshot(next);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteCustomGroup = async (groupId: string) => {
    try {
      const next = await api.deleteCustomGroup(groupId);
      setSnapshot(next);
      notify("success", "已删除自定义分组");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggleGroupEnabled = async (groupId: string, enabled: boolean) => {
    try {
      const next = await api.toggleGroupEnabled(groupId, enabled);
      setSnapshot(next);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportPac = async () => {
    try {
      const script = await api.previewPac();
      const blob = new Blob([script], {
        type: "application/x-ns-proxy-autoconfig;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "mei-pac.pac";
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify("success", "已导出 PAC 脚本 (mei-pac.pac)");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportPac = async (params: {
    pacContent: string;
    strategy: PacImportStrategy;
    targetGroupId: string | null;
    newGroupName: string | null;
    targetId: string | null;
  }) => {
    try {
      const res = await api.importPacRules(params);
      setSnapshot(res.snapshot);
      notify(
        "success",
        `已导入至「${res.group_name}」：共解析 ${res.parsed_total} 条，新增 ${res.added} 条，去重跳过 ${res.skipped_duplicates} 条`,
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
      throw err;
    }
  };

  const handleSaveExternalPorts = async (ports: ExternalPortConfig[]) => {
    try {
      const next = await api.saveExternalPorts(ports);
      setSnapshot(next);
      notify("success", "外部代理端口已更新");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckConflict = async () => {
    try {
      const conflict = await api.checkSysproxyConflict();
      setSnapshot((prev) => (prev ? { ...prev, manual_proxy_conflict: conflict } : prev));
      if (conflict) {
        notify("warning", `检测到手动代理冲突：${conflict.service_name}`);
      } else {
        notify("success", "系统代理状态正常，无手动代理冲突");
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleStartDiscovery = async (
    mode: DiscoveryMode,
    timeoutSecs?: number | null,
    targetApp?: string | null,
  ) => {
    try {
      const status = await api.startDiscovery(mode, timeoutSecs, targetApp);
      setSnapshot((prev) => (prev ? { ...prev, discovery_status: status } : prev));
      const scopeHint = status.target_app ? `（限定应用：${status.target_app}）` : "";
      notify(
        "info",
        (mode === "incremental" ? "已开启增量发现模式" : "已开启全量发现模式") + scopeHint,
      );
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopAndProbe = async () => {
    try {
      const result = await api.stopDiscoveryAndProbe();
      setProbeResult(result);
      const fresh = await api.getState();
      setSnapshot(fresh);
      notify("success", `探测完成，共捕获 ${result.captured_count} 个域名`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleApplyDiscovery = async (params: {
    groupId: string;
    newGroupName: string | null;
    targetId: string | null;
    domains: string[];
    asSuffix: boolean;
  }) => {
    try {
      const next = await api.applyDiscoverySuggestions(params);
      setSnapshot(next);
      setProbeResult(null);
      notify("success", `已将 ${params.domains.length} 条域名写入智能连接规则`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handlePruneDiscoveryRules = async (domains: string[]) => {
    try {
      const next = await api.pruneDiscoveryRules(domains);
      setSnapshot(next);
      setProbeResult(null);
      notify("success", `已将 ${domains.length} 个主机从代理规则中移出/禁用并回归直连`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  // MeiRoute handlers
  const handleSaveChannels = async (channels: StrategyChannel[]) => {
    try {
      const next = await api.saveStrategyChannels(channels);
      setSnapshot(next);
      await refreshCoreData();
      notify("success", "策略通道已保存并同步");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleEvaluateChannels = async () => {
    try {
      const statuses = await api.triggerStrategyEvaluation();
      setChannelStatuses(statuses);
      const [freshNodes, coreStatus] = await Promise.all([
        api.getUnifiedNodes(),
        api.getMihomoStatus(),
      ]);
      setNodes(freshNodes);
      setMihomoStatus(coreStatus);
      if (!coreStatus.running) {
        notify(
          "error",
          coreStatus.last_error
            ? `内核未运行：${coreStatus.last_error}`
            : "内置 Mihomo 内核未运行，请前往「设置 → 内核管理」启动",
        );
      } else {
        const measuredCount = freshNodes.filter((n) => n.delay_ms != null).length;
        notify("success", `已完成 ${measuredCount} 个节点测速并更新策略通道`);
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestAllNodesDelay = async () => {
    try {
      const delays = await api.testAllNodesDelay();
      const [freshNodes, statuses, coreStatus] = await Promise.all([
        api.getUnifiedNodes(),
        api.getChannelStatuses(),
        api.getMihomoStatus(),
      ]);
      setNodes(freshNodes);
      setChannelStatuses(statuses);
      setMihomoStatus(coreStatus);
      const measuredCount = Object.keys(delays).length;
      notify("success", `已完成 ${measuredCount} 个节点测速并更新策略通道`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleTestSingleNodeDelay = async (namespacedName: string): Promise<number | null> => {
    try {
      const ms = await api.testSingleNodeDelay(namespacedName);
      setNodes((prev) =>
        prev.map((n) => (n.namespaced_name === namespacedName ? { ...n, delay_ms: ms } : n)),
      );
      return ms;
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
      return null;
    }
  };

  const handleStartMihomo = async () => {
    try {
      const status = await api.startMihomo();
      setMihomoStatus(status);
      await refreshCoreData();
      notify("success", `内置内核已启动${status.version ? ` (${status.version})` : ""}`);
    } catch (err) {
      const status = await api.getMihomoStatus().catch(() => null);
      if (status) setMihomoStatus(status);
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopMihomo = async () => {
    try {
      const status = await api.stopMihomo();
      setMihomoStatus(status);
      notify("info", "内置内核已停止");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleRestartMihomo = async () => {
    try {
      const status = await api.restartMihomo();
      setMihomoStatus(status);
      await refreshCoreData();
      notify("success", `内置内核已重启${status.version ? ` (${status.version})` : ""}`);
    } catch (err) {
      const status = await api.getMihomoStatus().catch(() => null);
      if (status) setMihomoStatus(status);
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshMihomoStatus = async () => {
    try {
      const status = await api.getMihomoStatus();
      setMihomoStatus(status);
      notify("info", status.running ? "内核运行状态正常" : "内核当前未运行");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleSaveBrowserGroups = async (groups: AppGroup[]) => {
    try {
      const next = await api.saveBrowserGroups(groups);
      setSnapshot(next);
      notify("success", "浏览器专属规则已更新并热重载");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleCloneMainToBrowser = async () => {
    try {
      const next = await api.cloneMainChannelsToBrowser();
      setSnapshot(next);
      await refreshCoreData();
      notify("success", "已将主路由端口策略复制到浏览器专属端口");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddSubUrl = async (name: string, url: string) => {
    try {
      const subs = await api.addSubscriptionUrl(name, url);
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", `已添加订阅「${name}」`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleImportYaml = async (
    name: string,
    yamlContent: string,
    manualQuotaGb: number | null,
  ) => {
    try {
      const subs = await api.importSubscriptionYaml(name, yamlContent, manualQuotaGb);
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", `已导入本地订阅「${name}」`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshSub = async (subId: string) => {
    try {
      const subs = await api.refreshSubscription(subId);
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", "订阅已刷新");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleUpdateSubMeta = async (params: {
    subId: string;
    name: string;
    url: string | null;
    enabled: boolean;
    updateIntervalMins: number | null;
  }) => {
    try {
      const subs = await api.updateSubscriptionMeta(params);
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", `已更新订阅「${params.name}」`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleRefreshAllSubs = async () => {
    try {
      const subs = await api.refreshAllSubscriptions();
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", "全部远程订阅已刷新");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleDeleteSub = async (subId: string) => {
    try {
      const subs = await api.deleteSubscription(subId);
      setSubscriptions(subs);
      await refreshCoreData();
      notify("success", "已删除订阅");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleSetManualQuota = async (subId: string, manualQuotaGb: number | null) => {
    try {
      const subs = await api.setSubscriptionManualQuota(subId, manualQuotaGb);
      setSubscriptions(subs);
      notify("success", "剩余流量标注已更新");
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleCheckExitIps = async () => {
    setCheckingExitIps(true);
    try {
      const results = await api.checkExitIps();
      setExitIps(results);
      const okCount = results.filter((r) => Boolean(r.ip)).length;
      notify("success", `出口 IP 检测完成（${okCount}/${results.length} 可达）`);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setCheckingExitIps(false);
    }
  };

  const handleImportJson = async (json: string) => {
    const next = await api.importConfigJson(json);
    setSnapshot(next);
    if (hasEmbeddedCore) {
      await refreshCoreData();
    }
  };

  const currentNav = getNavItems(hasEmbeddedCore).find((n) => n.id === activePage);
  const pageTitle = currentNav?.label ?? "概览";

  if (loading || !snapshot) {
    return (
      <div className="flex h-screen items-center justify-center bg-[var(--bg-app)] text-xs text-[var(--text-muted)]">
        正在加载 {productName}...
      </div>
    );
  }

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[var(--bg-app)] text-[var(--text-primary)]">
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* 3-Tier Adaptive Sidebar */}
        <Sidebar
          hasEmbeddedCore={hasEmbeddedCore}
          productName={productName}
          activePage={activePage}
          onSelectPage={(p) => handleNavigate(p)}
          sysProxyStatus={snapshot.sysproxy_status}
          pacPort={snapshot.pac_port}
          discoveryActive={snapshot.discovery_status.active}
          onToggleSysProxy={handleToggleSysProxy}
          layoutTier={layoutTier}
          compactHeight={compactHeight}
          drawerOpen={drawerOpen}
          onCloseDrawer={() => setDrawerOpen(false)}
        />

        {/* Main Column */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Fixed Top Header */}
          <header
            className={`flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 ${
              compactHeight ? "h-[42px]" : "h-[52px]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {layoutTier === "drawer" && (
                <button
                  type="button"
                  onClick={() => setDrawerOpen(true)}
                  aria-label="打开导航菜单"
                  className="rounded-lg p-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                >
                  <Menu className="h-4 w-4" strokeWidth={1.75} />
                </button>
              )}
              <h1 className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                {pageTitle}
              </h1>
              {snapshot.discovery_status.active && (
                <button
                  type="button"
                  onClick={() => handleNavigate("discovery")}
                  className="hidden cursor-pointer items-center gap-1.5 rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--warning)] sm:inline-flex"
                >
                  <StatusDot tone="warning" pulse />
                  <span>探测中 {snapshot.discovery_status.remaining_secs}s</span>
                </button>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <ModeSwitchBar
                mode={snapshot.state.proxy_mode}
                onChange={handleSetMode}
                compact={width < 680}
              />

              <button
                type="button"
                onClick={() => setTrayOpen((v) => !v)}
                aria-label="打开快捷托盘面板"
                title="快捷托盘面板"
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors ${
                  trayOpen
                    ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                }`}
              >
                <PanelTopOpen className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span className="hidden md:inline">快捷面板</span>
              </button>
            </div>
          </header>

          {/* Independent Scrolling Main Content */}
          <main
            className={`min-h-0 flex-1 ${
              activePage === "rules" || activePage === "logs" || activePage === "discovery"
                ? "overflow-hidden p-4"
                : "overflow-y-auto p-4 md:p-5"
            }`}
          >
            {activePage === "overview" && (
              <OverviewPage
                hasEmbeddedCore={hasEmbeddedCore}
                snapshot={snapshot}
                mihomoStatus={mihomoStatus}
                channelStatuses={channelStatuses}
                exitIps={exitIps}
                checkingExitIps={checkingExitIps}
                trafficHistory={trafficHistory}
                onCheckExitIps={handleCheckExitIps}
                onToggleSysProxy={handleToggleSysProxy}
                onQuickAddRule={handleQuickAddRule}
                onCheckConflict={handleCheckConflict}
                onStartDiscovery={(mode) => handleStartDiscovery(mode)}
                onEvaluateChannels={handleEvaluateChannels}
                onCopyPacUrl={handleCopyPacUrl}
                onNavigate={handleNavigate}
              />
            )}

            {activePage === "rules" && (
              <RulesPage
                hasEmbeddedCore={hasEmbeddedCore}
                snapshot={snapshot}
                isNarrow={width < 680}
                onSaveGroup={handleSaveGroup}
                onDeleteCustomGroup={handleDeleteCustomGroup}
                onToggleGroupEnabled={handleToggleGroupEnabled}
                onQuickAddRule={handleQuickAddRule}
                onExportPac={handleExportPac}
                onImportPac={handleImportPac}
              />
            )}

            {activePage === "discovery" && (
              <DiscoveryPage
                hasEmbeddedCore={hasEmbeddedCore}
                snapshot={snapshot}
                probeResult={probeResult}
                onListRunningApps={api.listRunningApps}
                onStartDiscovery={handleStartDiscovery}
                onStopAndProbe={handleStopAndProbe}
                onApplySuggestions={handleApplyDiscovery}
                onPruneRules={handlePruneDiscoveryRules}
              />
            )}

            {activePage === "ports" && !hasEmbeddedCore && (
              <ExternalPortsPage
                ports={snapshot.state.external_ports}
                onSavePorts={handleSaveExternalPorts}
              />
            )}

            {activePage === "channels" && hasEmbeddedCore && (
              <StrategyChannelsPage
                activeTab={channelsTab}
                onChangeTab={setChannelsTab}
                settings={snapshot.state.settings}
                channels={snapshot.state.strategy_channels}
                browserGroups={snapshot.state.browser_groups ?? []}
                channelStatuses={channelStatuses}
                subscriptions={subscriptions}
                nodes={nodes}
                exitIps={exitIps}
                checkingExitIps={checkingExitIps}
                onCheckExitIps={handleCheckExitIps}
                onSaveChannels={handleSaveChannels}
                onSaveBrowserGroups={handleSaveBrowserGroups}
                onCloneMainToBrowser={handleCloneMainToBrowser}
                onSaveSettings={handleSaveSettings}
                onEvaluateChannels={handleEvaluateChannels}
                onNotify={notify}
              />
            )}

            {activePage === "subs" && hasEmbeddedCore && (
              <SubscriptionsPage
                subscriptions={subscriptions}
                nodes={nodes}
                onAddSubUrl={handleAddSubUrl}
                onImportYaml={handleImportYaml}
                onRefreshSub={handleRefreshSub}
                onRefreshAllSubs={handleRefreshAllSubs}
                onUpdateSubMeta={handleUpdateSubMeta}
                onDeleteSub={handleDeleteSub}
                onSetManualQuota={handleSetManualQuota}
                onTestAllNodesDelay={handleTestAllNodesDelay}
                onTestSingleNodeDelay={handleTestSingleNodeDelay}
                onNotify={notify}
              />
            )}

            {activePage === "connections" && hasEmbeddedCore && (
              <ConnectionsPage
                mihomoRunning={Boolean(mihomoStatus?.running)}
                onFetchConnections={api.getMihomoConnections}
                onFetchTrafficHistory={api.getTrafficHistory}
                onCloseConnection={api.closeMihomoConnection}
                onCloseAllConnections={api.closeAllMihomoConnections}
                onNotify={notify}
              />
            )}

            {activePage === "pac" && (
              <PacTesterPage
                pacRevision={snapshot.pac_revision}
                pacUrl={snapshot.pac_url}
                onLoadPacScript={api.previewPac}
                onLoadStructuredPreview={api.getPacStructuredPreview}
                onEvaluateUrl={api.evaluatePacUrl}
                onNotify={notify}
              />
            )}

            {activePage === "extension" && (
              <ExtensionGuidePage
                productName={productName}
                pacPort={snapshot.pac_port}
                onFetchInfo={api.getExtensionInfo}
                onOpenFolder={api.openExtensionFolder}
                onNotify={notify}
              />
            )}

            {activePage === "logs" && (
              <LogsPage
                hasEmbeddedCore={hasEmbeddedCore}
                onFetchLogs={api.getAppLogs}
                onClearLogs={api.clearAppLogs}
                onNotify={notify}
              />
            )}

            {activePage === "settings" && (
              <SettingsPage
                hasEmbeddedCore={hasEmbeddedCore}
                productName={productName}
                capabilities={capabilities}
                snapshot={snapshot}
                logDirPath={logDirPath}
                mihomoStatus={mihomoStatus}
                onStartMihomo={handleStartMihomo}
                onStopMihomo={handleStopMihomo}
                onRestartMihomo={handleRestartMihomo}
                onRefreshMihomoStatus={handleRefreshMihomoStatus}
                onSaveSettings={handleSaveSettings}
                onExportJson={api.exportConfigJson}
                onImportJson={handleImportJson}
                onExportPac={handleExportPac}
                onImportPac={handleImportPac}
                onCheckConflict={handleCheckConflict}
                onNotify={notify}
              />
            )}
          </main>
        </div>
      </div>

      {/* In-App Quick Tray Popover */}
      <TrayPopover
        open={trayOpen}
        onClose={() => setTrayOpen(false)}
        hasEmbeddedCore={hasEmbeddedCore}
        productName={productName}
        snapshot={snapshot}
        mihomoStatus={mihomoStatus}
        channelStatuses={channelStatuses}
        subscriptions={subscriptions}
        onSetMode={handleSetMode}
        onToggleSysProxy={handleToggleSysProxy}
        onToggleAutostart={handleToggleAutostart}
        onStartDiscovery={(mode) => {
          handleStartDiscovery(mode);
        }}
        onCopyPacUrl={handleCopyPacUrl}
        onEvaluateChannels={handleEvaluateChannels}
        onNavigate={handleNavigate}
      />

      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
