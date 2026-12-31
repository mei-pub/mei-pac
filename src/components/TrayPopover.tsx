import { useEffect, useRef, useState } from "react";
import {
  Copy,
  Radar,
  RefreshCw,
  ChevronRight,
  AlertTriangle,
  Check,
  LayoutDashboard,
  Network,
  Power,
  X,
  Compass,
  ShieldCheck,
  Activity,
  ScrollText,
  SlidersHorizontal,
} from "lucide-react";
import {
  DEFAULT_TRAY_QUICK_ACTIONS,
  type AppStateSnapshot,
  type ChannelRuntimeStatus,
  type ChannelsTab,
  type DiscoveryMode,
  type MihomoRuntimeStatus,
  type NetworkTakeoverMode,
  type PageId,
  type ProxyMode,
  type SubscriptionSummaryWithRaw,
  type TunDnsConflictInfo,
} from "../types/ipc";
import { ModeSwitchBar } from "./ModeSwitchBar";
import {
  Badge,
  StatusDot,
  Switch,
  computeQuotaStats,
  delayTone,
  listenHostForCopy,
} from "./UiPrimitives";

interface TrayPopoverProps {
  open: boolean;
  onClose: () => void;
  standalone?: boolean;
  onContentHeightChange?: (height: number) => void;
  onOpenConsole?: () => void;
  onSafeQuit?: () => void;
  hasEmbeddedCore: boolean;
  productName: string;
  snapshot: AppStateSnapshot;
  mihomoStatus: MihomoRuntimeStatus | null;
  channelStatuses: Record<string, ChannelRuntimeStatus>;
  subscriptions: SubscriptionSummaryWithRaw[];
  onSetMode: (mode: ProxyMode) => void;
  onToggleSysProxy: (enabled: boolean) => void;
  onChangeTakeoverMode?: (mode: NetworkTakeoverMode) => void;
  tunDnsConflictPrompt?: TunDnsConflictInfo | null;
  onResolveTunDnsConflict?: (choice: "disable_and_enable" | "keep_and_enable" | "cancel") => void;
  onToggleAutostart: (enabled: boolean) => void;
  onStartDiscovery: (mode: DiscoveryMode) => void;
  onCopyPacUrl: () => void;
  onEvaluateChannels: () => void;
  onNavigate: (page: PageId, channelsTab?: ChannelsTab) => void;
}

export function TrayPopover({
  open,
  onClose,
  standalone = false,
  onContentHeightChange,
  onOpenConsole,
  onSafeQuit,
  hasEmbeddedCore,
  productName,
  snapshot,
  mihomoStatus,
  channelStatuses,
  subscriptions,
  onSetMode,
  onToggleSysProxy,
  onChangeTakeoverMode,
  tunDnsConflictPrompt,
  onResolveTunDnsConflict,
  onToggleAutostart,
  onStartDiscovery,
  onCopyPacUrl,
  onEvaluateChannels,
  onNavigate,
}: TrayPopoverProps) {
  const [channelTab, setChannelTab] = useState<ChannelsTab>("main");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!standalone || !open || !onContentHeightChange || !rootRef.current) return;
    const el = rootRef.current;
    const report = () => {
      const h = Math.ceil(el.scrollHeight);
      if (h > 100) onContentHeightChange(h);
    };
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [standalone, open, onContentHeightChange, channelTab, snapshot, subscriptions.length]);

  if (!open) return null;

  const pacActive = snapshot.sysproxy_status.kind !== "inactive";
  const mainChannels = snapshot.state.strategy_channels.filter(
    (c) => c.channel_kind.type === "main_port",
  );
  const browserChannels = snapshot.state.strategy_channels.filter(
    (c) => c.channel_kind.type === "browser_port",
  );
  const standaloneChannels = snapshot.state.strategy_channels.filter(
    (c) => c.channel_kind.type === "standalone_port",
  );

  const visibleChannels =
    channelTab === "main"
      ? mainChannels
      : channelTab === "browser"
        ? browserChannels
        : standaloneChannels;
  const shownChannels = visibleChannels.slice(0, 3);
  const hiddenChannelCount = Math.max(0, visibleChannels.length - 3);

  const shownSubs = subscriptions.slice(0, 2);
  const hiddenSubCount = Math.max(0, subscriptions.length - 2);

  const quickActions = (
    snapshot.state.settings.tray_quick_actions?.length
      ? snapshot.state.settings.tray_quick_actions
      : DEFAULT_TRAY_QUICK_ACTIONS
  ).filter((id) => {
    if (!hasEmbeddedCore && (id === "copy_browser_port" || id === "open_browser_channel" || id === "open_connections")) {
      return false;
    }
    return true;
  });

  const markCopied = (key: string) => {
    setCopiedKey(key);
    window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1500);
  };

  const handleCopyPac = () => {
    onCopyPacUrl();
    markCopied("pac");
  };

  const handleCopyBrowserPort = () => {
    const host = listenHostForCopy(snapshot.state.settings.browser_proxy_listen_policy);
    const port = snapshot.state.settings.browser_proxy_port ?? 17895;
    navigator.clipboard?.writeText(`${host}:${port}`).catch(() => {});
    markCopied("browser_port");
  };

  const buttonQuickActions = quickActions.filter((id) => id !== "toggle_autostart");
  const showAutostartToggle = quickActions.includes("toggle_autostart");

  const renderQuickActionBtn = (id: string) => {
    switch (id) {
      case "discovery_incremental":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onStartDiscovery("incremental");
              onNavigate("discovery");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <Radar className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            <span className="truncate">增量探测</span>
          </button>
        );
      case "discovery_full":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onStartDiscovery("full_direct");
              onNavigate("discovery");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <Radar className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" strokeWidth={1.75} />
            <span className="truncate">全量探测</span>
          </button>
        );
      case "copy_browser_port":
        return (
          <button
            key={id}
            type="button"
            onClick={handleCopyBrowserPort}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            {copiedKey === "browser_port" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
            ) : (
              <Compass className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            )}
            <span className="truncate">
              {copiedKey === "browser_port"
                ? "已复制端口"
                : `浏览器 :${snapshot.state.settings.browser_proxy_port ?? 17895}`}
            </span>
          </button>
        );
      case "copy_pac_url":
        return (
          <button
            key={id}
            type="button"
            onClick={handleCopyPac}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            {copiedKey === "pac" ? (
              <Check className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
            ) : (
              <Copy className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.75} />
            )}
            <span className="truncate">
              {copiedKey === "pac" ? "已复制 PAC" : `PAC :${snapshot.pac_port}`}
            </span>
          </button>
        );
      case "open_browser_channel":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onNavigate("channels", "browser");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <Compass className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            <span className="truncate">浏览器通道</span>
          </button>
        );
      case "open_rules":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onNavigate("rules");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
            <span className="truncate">智能规则</span>
          </button>
        );
      case "open_connections":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onNavigate("connections");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <Activity className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            <span className="truncate">实时连接</span>
          </button>
        );
      case "open_logs":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onNavigate("logs");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <ScrollText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.75} />
            <span className="truncate">运行日志</span>
          </button>
        );
      case "open_takeover":
        return (
          <button
            key={id}
            type="button"
            onClick={() => {
              onNavigate("takeover");
              onClose();
            }}
            className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
          >
            <Network className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            <span className="truncate">网络接管</span>
          </button>
        );
      default:
        return null;
    }
  };

  const content = (
    <div
      ref={rootRef}
      onMouseDown={standalone ? undefined : (e) => e.stopPropagation()}
      className={
        standalone
          ? "flex w-full flex-col bg-[var(--bg-elevated)]"
          : "popover-panel animate-popover absolute top-12 right-3 flex max-h-[calc(100vh-48px)] w-[348px] flex-col overflow-hidden rounded-xl"
      }
    >
      {/* Top summary header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {productName} 快捷托盘
            </span>
            <Badge tone={pacActive ? "success" : "muted"}>
              {pacActive ? "接管中" : "已停用"}
            </Badge>
          </div>
          {hasEmbeddedCore && (
            <p className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)]">
              内核{mihomoStatus?.running ? "运行中" : "未启动"} · 主 {mainChannels.length} · 浏览器{" "}
              {browserChannels.length} · 独立 {standaloneChannels.length}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭托盘面板"
          className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
        >
          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
        </button>
      </div>

      <div className={standalone ? "space-y-2.5 p-3" : "min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3"}>
        {/* Network Takeover Switch + Mode Selector */}
        <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <Power
                className={`h-3.5 w-3.5 shrink-0 ${pacActive ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}
                strokeWidth={1.75}
              />
              <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                {snapshot.state.settings.network_takeover_mode === "tun"
                  ? "透明接管 (TUN)"
                  : snapshot.state.settings.network_takeover_mode === "transparent_proxy"
                    ? "透明代理扩展"
                    : snapshot.state.settings.network_takeover_mode === "system_proxy"
                      ? "系统代理直连"
                      : "系统 PAC 接管"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  onNavigate("takeover");
                  onClose();
                }}
                className="cursor-pointer text-[10.5px] font-medium text-[var(--primary)] hover:underline"
              >
                接管中心
              </button>
              <Switch
                size="sm"
                checked={pacActive}
                onChange={onToggleSysProxy}
                ariaLabel="网络接管开关"
              />
            </div>
          </div>

          {onChangeTakeoverMode && (
            <div
              className={`grid gap-1 rounded-md bg-[var(--bg-muted)] p-0.5 text-[10.5px] ${
                hasEmbeddedCore ? "grid-cols-4" : "grid-cols-2"
              }`}
            >
              {(
                [
                  { id: "pac", label: "PAC" },
                  { id: "system_proxy", label: "系统代理" },
                  ...(hasEmbeddedCore
                    ? [
                        { id: "tun", label: "TUN" },
                        { id: "transparent_proxy", label: "透明扩展" },
                      ]
                    : []),
                ] as { id: NetworkTakeoverMode; label: string }[]
              ).map((opt) => {
                const active = (snapshot.state.settings.network_takeover_mode ?? "pac") === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangeTakeoverMode(opt.id)}
                    className={`cursor-pointer truncate rounded px-1.5 py-1 font-medium transition-colors ${
                      active
                        ? "bg-[var(--bg-surface)] text-[var(--primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}

          {tunDnsConflictPrompt && onResolveTunDnsConflict && (
            <div className="space-y-1.5 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-2 text-[11px]">
              <div className="flex items-start gap-1.5">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]" strokeWidth={1.8} />
                <p className="leading-snug text-[var(--text-primary)]">
                  {tunDnsConflictPrompt.detected_apps.length > 0
                    ? `检测到 ${tunDnsConflictPrompt.detected_apps.join("、")} 可能与 TUN DNS 劫持冲突。`
                    : "检测到本机回环 DNS 可能与 TUN DNS 劫持冲突。"}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onResolveTunDnsConflict("disable_and_enable")}
                  className="btn-primary flex-1 cursor-pointer rounded-md px-2 py-1 text-[10.5px] font-medium"
                >
                  关闭劫持并开启（推荐）
                </button>
                <button
                  type="button"
                  onClick={() => onResolveTunDnsConflict("keep_and_enable")}
                  className="btn-secondary cursor-pointer rounded-md px-2 py-1 text-[10.5px] font-medium"
                >
                  仍开启
                </button>
                <button
                  type="button"
                  onClick={() => onResolveTunDnsConflict("cancel")}
                  className="btn-secondary cursor-pointer rounded-md px-2 py-1 text-[10.5px] text-[var(--text-muted)]"
                >
                  取消
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex justify-center">
          <ModeSwitchBar
            mode={snapshot.state.proxy_mode}
            onChange={onSetMode}
            compact
          />
        </div>

        {/* MeiRoute 3-Tab Channel Status (Main / Browser / Standalone) */}
        {hasEmbeddedCore && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-2.5">
            <div className="mb-2 flex items-center justify-between gap-1.5">
              <div className="inline-flex rounded-md bg-[var(--bg-muted)] p-0.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => setChannelTab("main")}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                    channelTab === "main"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  主端口 ({mainChannels.length})
                </button>
                <button
                  type="button"
                  onClick={() => setChannelTab("browser")}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                    channelTab === "browser"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  浏览器 ({browserChannels.length})
                </button>
                <button
                  type="button"
                  onClick={() => setChannelTab("standalone")}
                  className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                    channelTab === "standalone"
                      ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                      : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  独立 ({standaloneChannels.length})
                </button>
              </div>
              <button
                type="button"
                onClick={onEvaluateChannels}
                title="重测策略通道"
                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--primary)]"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>

            {shownChannels.length === 0 ? (
              <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">
                暂无
                {channelTab === "main"
                  ? "主端口"
                  : channelTab === "browser"
                    ? "浏览器专属端口"
                    : "独立端口"}
                策略
              </p>
            ) : (
              <div className="space-y-1.5">
                {shownChannels.map((ch) => {
                  const st = channelStatuses[ch.id];
                  const blocked = Boolean(st?.blocked_reason);
                  const nodeShort = st?.selected_node
                    ? st.selected_node.split("::").pop()
                    : "未选定";

                  return (
                    <div
                      key={ch.id}
                      onClick={() => {
                        onNavigate("channels", channelTab);
                        onClose();
                      }}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-md bg-[var(--bg-surface)] px-2 py-1.5 text-[11px] hover:ring-1 hover:ring-[var(--primary)]/30"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <StatusDot
                            tone={blocked ? "danger" : ch.enabled ? "success" : "muted"}
                          />
                          <span className="truncate font-medium text-[var(--text-primary)]">
                            {ch.name}
                          </span>
                          {ch.channel_kind.type === "browser_port" && (
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                              :{snapshot.state.settings.browser_proxy_port ?? 17895}
                            </span>
                          )}
                          {ch.channel_kind.type === "standalone_port" && (
                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                              :{ch.channel_kind.port}
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                          {blocked ? st?.blocked_reason : nodeShort}
                        </p>
                      </div>
                      {blocked ? (
                        <Badge tone="danger">
                          <AlertTriangle className="h-3 w-3" strokeWidth={1.75} />
                          阻断
                        </Badge>
                      ) : (
                        <Badge tone={delayTone(st?.delay_ms)}>
                          {st?.delay_ms != null ? `${st.delay_ms}ms` : "--"}
                        </Badge>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {hiddenChannelCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  onNavigate("channels", channelTab);
                  onClose();
                }}
                className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--primary-soft)]"
              >
                <span>查看全部 ({visibleChannels.length})</span>
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>
        )}

        {/* MeiRoute Multi-Provider Quota Bars */}
        {hasEmbeddedCore && shownSubs.length > 0 && (
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-2.5">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                服务商剩余流量
              </span>
              <span className="text-[10px] text-[var(--text-muted)]">
                共 {subscriptions.length} 个订阅
              </span>
            </div>

            <div className="space-y-1.5">
              {shownSubs.map((sub) => {
                const stats = computeQuotaStats(sub);
                const pct = stats.percent ?? 0;
                const barColor =
                  pct > 35
                    ? "bg-[var(--success)]"
                    : pct > 15
                      ? "bg-[var(--warning)]"
                      : "bg-[var(--danger)]";
                return (
                  <div key={sub.id} className="space-y-1">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="truncate font-medium text-[var(--text-primary)]">
                        {sub.name}
                      </span>
                      <span className="shrink-0 font-mono text-[10px] text-[var(--text-secondary)]">
                        {stats.remainingGb != null
                          ? `${stats.remainingGb.toFixed(1)} GB`
                          : "未标注"}
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            {hiddenSubCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  onNavigate("subs");
                  onClose();
                }}
                className="mt-1.5 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md py-0.5 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--primary-soft)]"
              >
                <span>查看全部 ({subscriptions.length})</span>
                <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>
        )}

        {/* Customizable High-Frequency Quick Entries */}
        <div className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/50 p-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
              快捷入口
            </span>
            <button
              type="button"
              onClick={() => {
                onNavigate("settings");
                onClose();
              }}
              className="inline-flex cursor-pointer items-center gap-1 text-[10.5px] text-[var(--primary)] hover:underline"
              title="前往设置自定义快捷入口"
            >
              <SlidersHorizontal className="h-3 w-3" strokeWidth={1.75} />
              <span>自定义</span>
            </button>
          </div>

          {buttonQuickActions.length > 0 && (
            <div className="grid grid-cols-2 gap-1.5">
              {buttonQuickActions.map(renderQuickActionBtn)}
            </div>
          )}

          {showAutostartToggle && (
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5">
              <span className="text-[11px] text-[var(--text-primary)]">开机自启动</span>
              <Switch
                size="sm"
                checked={snapshot.state.settings.autostart}
                onChange={onToggleAutostart}
                ariaLabel="开机自启动快捷开关"
              />
            </div>
          )}

          {buttonQuickActions.length === 0 && !showAutostartToggle && (
            <p className="py-1 text-center text-[11px] text-[var(--text-muted)]">
              暂无启用项，点击右上角「自定义」添加
            </p>
          )}
        </div>
      </div>

      {(onOpenConsole || onSafeQuit) && (
        <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
          {onOpenConsole && (
            <button
              type="button"
              onClick={onOpenConsole}
              className="btn-primary flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              <LayoutDashboard className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>打开控制台</span>
            </button>
          )}
          {onSafeQuit && (
            <button
              type="button"
              onClick={onSafeQuit}
              title="还原系统代理并安全退出"
              className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--danger)] hover:border-[var(--danger)]/40 hover:bg-[var(--danger-soft)]"
            >
              <Power className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>安全退出</span>
            </button>
          )}
        </div>
      )}
    </div>
  );

  if (standalone) {
    return content;
  }

  return (
    <div className="fixed inset-0 z-40" onMouseDown={onClose}>
      {content}
    </div>
  );
}
