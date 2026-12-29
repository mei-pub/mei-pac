import { useState } from "react";
import {
  Copy,
  Radar,
  RefreshCw,
  ChevronRight,
  AlertTriangle,
  Check,
  LayoutDashboard,
  Power,
  X,
} from "lucide-react";
import type {
  AppStateSnapshot,
  ChannelRuntimeStatus,
  ChannelsTab,
  DiscoveryMode,
  MihomoRuntimeStatus,
  PageId,
  ProxyMode,
  SubscriptionSummaryWithRaw,
} from "../types/ipc";
import { ModeSwitchBar } from "./ModeSwitchBar";
import { Badge, StatusDot, Switch, computeQuotaStats, delayTone } from "./UiPrimitives";

interface TrayPopoverProps {
  open: boolean;
  onClose: () => void;
  standalone?: boolean;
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
  onToggleAutostart,
  onStartDiscovery,
  onCopyPacUrl,
  onEvaluateChannels,
  onNavigate,
}: TrayPopoverProps) {
  const [channelTab, setChannelTab] = useState<ChannelsTab>("main");
  const [copied, setCopied] = useState(false);

  if (!open) return null;

  const pacActive = snapshot.sysproxy_status.kind !== "inactive";
  const mainChannels = snapshot.state.strategy_channels.filter(
    (c) => c.channel_kind.type === "main_port",
  );
  const standaloneChannels = snapshot.state.strategy_channels.filter(
    (c) => c.channel_kind.type === "standalone_port",
  );

  const visibleChannels = channelTab === "main" ? mainChannels : standaloneChannels;
  const shownChannels = visibleChannels.slice(0, 3);
  const hiddenChannelCount = Math.max(0, visibleChannels.length - 3);

  const shownSubs = subscriptions.slice(0, 3);
  const hiddenSubCount = Math.max(0, subscriptions.length - 3);

  const handleCopy = () => {
    onCopyPacUrl();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const content = (
    <div
      onMouseDown={standalone ? undefined : (e) => e.stopPropagation()}
      className={
        standalone
          ? "flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg-elevated)]"
          : "popover-panel animate-popover absolute top-12 right-3 flex max-h-[calc(100vh-64px)] w-[310px] flex-col overflow-hidden rounded-xl"
      }
    >
      {/* Top summary header */}
      <div className="flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-3.5 py-2.5">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">
              {productName} 快捷托盘
            </span>
            <Badge tone={pacActive ? "success" : "muted"}>
              {pacActive ? "PAC 运行中" : "已停用"}
            </Badge>
          </div>
          {hasEmbeddedCore && (
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              内核{mihomoStatus?.running ? "运行中" : "未启动"} · 主端口 {mainChannels.length} · 独立端口{" "}
              {standaloneChannels.length}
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

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3.5">
          {/* System PAC + Mode Switch */}
          <div className="flex items-center justify-between rounded-lg bg-[var(--bg-app)] px-3 py-2">
            <div className="flex items-center gap-2">
              <Power
                className={`h-3.5 w-3.5 ${pacActive ? "text-[var(--success)]" : "text-[var(--text-muted)]"}`}
                strokeWidth={1.75}
              />
              <span className="text-xs font-medium text-[var(--text-primary)]">系统 PAC 接管</span>
            </div>
            <Switch
              size="sm"
              checked={pacActive}
              onChange={onToggleSysProxy}
              ariaLabel="系统 PAC 接管开关"
            />
          </div>

          <div className="flex justify-center">
            <ModeSwitchBar
              mode={snapshot.state.proxy_mode}
              onChange={onSetMode}
              compact
            />
          </div>

          {/* MeiRoute Dual-Tab Channel Status */}
          {hasEmbeddedCore && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-2.5">
              <div className="mb-2 flex items-center justify-between">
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
                    onClick={() => setChannelTab("standalone")}
                    className={`cursor-pointer rounded px-2 py-0.5 font-medium transition-colors ${
                      channelTab === "standalone"
                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    独立端口 ({standaloneChannels.length})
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
                  暂无{channelTab === "main" ? "主端口" : "独立端口"}通道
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
                        className="flex items-center justify-between gap-2 rounded-md bg-[var(--bg-surface)] px-2 py-1.5 text-[11px]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <StatusDot
                              tone={blocked ? "danger" : ch.enabled ? "success" : "muted"}
                            />
                            <span className="truncate font-medium text-[var(--text-primary)]">
                              {ch.name}
                            </span>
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
                  className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--primary-soft)]"
                >
                  <span>查看全部 ({visibleChannels.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          )}

          {/* MeiRoute Multi-Provider Quota Bars */}
          {hasEmbeddedCore && (
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-2.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)]">
                  服务商剩余流量
                </span>
                <span className="text-[10px] text-[var(--text-muted)]">
                  共 {subscriptions.length} 个订阅
                </span>
              </div>

              {shownSubs.length === 0 ? (
                <p className="py-1.5 text-center text-[11px] text-[var(--text-muted)]">
                  暂未添加订阅
                </p>
              ) : (
                <div className="space-y-2">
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
              )}

              {hiddenSubCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    onNavigate("subs");
                    onClose();
                  }}
                  className="mt-2 flex w-full cursor-pointer items-center justify-center gap-1 rounded-md py-1 text-[11px] font-medium text-[var(--primary)] hover:bg-[var(--primary-soft)]"
                >
                  <span>查看全部 ({subscriptions.length})</span>
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              )}
            </div>
          )}

          {/* Quick Actions */}
          <div className="space-y-1.5">
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onStartDiscovery("incremental");
                  onNavigate("discovery");
                  onClose();
                }}
                className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
              >
                <Radar className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.75} />
                <span>增量探测</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onStartDiscovery("full_direct");
                  onNavigate("discovery");
                  onClose();
                }}
                className="btn-secondary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 text-[11px] font-medium"
              >
                <Radar className="h-3.5 w-3.5 text-[var(--warning)]" strokeWidth={1.75} />
                <span>全量探测</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleCopy}
              className="btn-secondary flex w-full cursor-pointer items-center justify-between rounded-lg px-3 py-1.5 text-xs"
            >
              <span className="flex items-center gap-2">
                {copied ? (
                  <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                )}
                <span>{copied ? "已复制 PAC 地址" : "复制 PAC 地址"}</span>
              </span>
              <span className="font-mono text-[10px] text-[var(--text-muted)]">
                :{snapshot.pac_port}
              </span>
            </button>

            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] px-3 py-2">
              <span className="text-xs text-[var(--text-primary)]">开机自启动</span>
              <Switch
                size="sm"
                checked={snapshot.state.settings.autostart}
                onChange={onToggleAutostart}
                ariaLabel="开机自启动快捷开关"
              />
            </div>
          </div>
      </div>

      {(onOpenConsole || onSafeQuit) && (
        <div className="flex shrink-0 items-center gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2.5">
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
