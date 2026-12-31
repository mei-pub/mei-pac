import { useState } from "react";
import {
  ShieldCheck,
  AlertTriangle,
  Copy,
  Check,
  Radar,
  Plus,
  Plug,
  GitBranch,
  RefreshCw,
  ArrowRight,
  Cpu,
  Globe,
  Activity,
  ArrowDown,
  ArrowUp,
  Puzzle,
} from "lucide-react";
import type {
  AppStateSnapshot,
  ChannelExitIpInfo,
  ChannelRuntimeStatus,
  ChannelsTab,
  DiscoveryMode,
  MihomoRuntimeStatus,
  PageId,
  RuleAction,
  RuleType,
  TrafficSample,
} from "../types/ipc";
import { Badge, StatusDot, Switch, delayTone } from "../components/UiPrimitives";
import { formatBytes, formatSpeed } from "./ConnectionsPage";

interface OverviewPageProps {
  hasEmbeddedCore: boolean;
  snapshot: AppStateSnapshot;
  mihomoStatus: MihomoRuntimeStatus | null;
  channelStatuses: Record<string, ChannelRuntimeStatus>;
  exitIps: ChannelExitIpInfo[];
  checkingExitIps: boolean;
  trafficHistory: TrafficSample[];
  onCheckExitIps: () => Promise<void>;
  onToggleSysProxy: (enabled: boolean) => void;
  onQuickAddRule: (params: {
    groupId: string;
    ruleType: RuleType;
    value: string;
    action: RuleAction;
    targetId: string | null;
  }) => Promise<void>;
  onCheckConflict: () => Promise<void>;
  onStartDiscovery: (mode: DiscoveryMode) => Promise<void>;
  onEvaluateChannels: () => Promise<void>;
  onCopyPacUrl: () => void;
  onNavigate: (page: PageId, channelsTab?: ChannelsTab) => void;
}

export function OverviewPage({
  hasEmbeddedCore,
  snapshot,
  mihomoStatus,
  channelStatuses,
  exitIps,
  checkingExitIps,
  trafficHistory,
  onCheckExitIps,
  onToggleSysProxy,
  onQuickAddRule,
  onCheckConflict,
  onStartDiscovery,
  onEvaluateChannels,
  onCopyPacUrl,
  onNavigate,
}: OverviewPageProps) {
  const [groupId, setGroupId] = useState(snapshot.groups[0]?.id ?? "");
  const [ruleType, setRuleType] = useState<RuleType>("domain_suffix");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<RuleAction>("proxy");
  const [submitting, setSubmitting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [checkingConflict, setCheckingConflict] = useState(false);
  const [evaluating, setEvaluating] = useState(false);

  const pacActive = snapshot.sysproxy_status.kind !== "inactive";
  const takeoverMode = snapshot.state.settings.network_takeover_mode ?? "pac";
  const takeoverLabel =
    takeoverMode === "tun"
      ? "透明接管 (TUN)"
      : takeoverMode === "transparent_proxy"
        ? "透明代理扩展"
        : takeoverMode === "system_proxy"
          ? "系统代理直连"
          : "系统 PAC";
  const takeoverEndpoint =
    takeoverMode === "tun"
      ? "utun 虚拟网卡 · 不占系统代理"
      : takeoverMode === "transparent_proxy"
        ? "macOS 透明代理扩展 · 不占系统代理"
        : takeoverMode === "system_proxy"
          ? `127.0.0.1:${snapshot.state.settings.main_proxy_port}`
          : snapshot.pac_url;
  const enabledGroups = snapshot.groups.filter((g) => g.enabled);
  const enabledRuleCount = enabledGroups.reduce(
    (sum, g) => sum + g.rules.filter((r) => r.enabled).length,
    0,
  );
  const activePorts = snapshot.state.external_ports.filter((p) => p.enabled);
  const defaultPort =
    activePorts.find((p) => p.is_default) ?? activePorts[0] ?? null;

  const modeLabel =
    snapshot.state.proxy_mode === "whitelist"
      ? "智能连接"
      : snapshot.state.proxy_mode === "global"
        ? "全局代理"
        : "直连暂停";

  const modeTone =
    snapshot.state.proxy_mode === "whitelist"
      ? "success"
      : snapshot.state.proxy_mode === "global"
        ? "warning"
        : "muted";

  const handleCopy = () => {
    onCopyPacUrl();
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleQuickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetGroupId = groupId || snapshot.groups[0]?.id;
    if (!targetGroupId || !pattern.trim()) return;
    setSubmitting(true);
    try {
      await onQuickAddRule({
        groupId: targetGroupId,
        ruleType,
        value: pattern.trim(),
        action,
        targetId: null,
      });
      setPattern("");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="animate-fade-slide space-y-5">
      {/* Manual Proxy Conflict Warning Banner */}
      {snapshot.manual_proxy_conflict && (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-4 py-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]"
              strokeWidth={1.75}
            />
            <div className="text-xs">
              <p className="font-semibold text-[var(--text-primary)]">
                检测到系统手动代理冲突（{snapshot.manual_proxy_conflict.service_name}）
              </p>
              <p className="mt-0.5 text-[var(--text-secondary)]">
                {snapshot.manual_proxy_conflict.reason}
                {snapshot.manual_proxy_conflict.http_proxy
                  ? ` · HTTP: ${snapshot.manual_proxy_conflict.http_proxy}`
                  : ""}
                {snapshot.manual_proxy_conflict.socks_proxy
                  ? ` · SOCKS: ${snapshot.manual_proxy_conflict.socks_proxy}`
                  : ""}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={checkingConflict}
            onClick={async () => {
              setCheckingConflict(true);
              try {
                await onCheckConflict();
              } finally {
                setCheckingConflict(false);
              }
            }}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${checkingConflict ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            <span>重新检测</span>
          </button>
        </div>
      )}

      {/* Top 3-Tier Responsive Status Cards */}
      <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
        {/* Card 1: Smart Connect & Network Takeover Status */}
        <div className="surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary)]">
                <ShieldCheck className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </div>
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  智能连接 · {takeoverLabel}
                </p>
                <div className="mt-0.5 flex items-center gap-2">
                  <span className="text-sm font-semibold text-[var(--text-primary)]">
                    {modeLabel}
                  </span>
                  <Badge tone={modeTone}>{pacActive ? "已接管" : "未接管"}</Badge>
                </div>
              </div>
            </div>
            <Switch
              checked={pacActive}
              onChange={onToggleSysProxy}
              ariaLabel={`切换${takeoverLabel}`}
            />
          </div>

          <div className="mt-4 flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-app)] px-2.5 py-1.5 text-[11px]">
            <span className="truncate font-mono text-[var(--text-secondary)]">
              {takeoverEndpoint}
            </span>
            <div className="flex shrink-0 items-center gap-2">
              {takeoverMode === "pac" && (
                <button
                  type="button"
                  onClick={handleCopy}
                  className="shrink-0 cursor-pointer text-[var(--primary)] hover:underline"
                  title="复制 PAC 地址"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
                  ) : (
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate("takeover")}
                className="shrink-0 cursor-pointer font-medium text-[var(--primary)] hover:underline"
              >
                切换接管
              </button>
            </div>
          </div>

          <div className="mt-3 flex items-center justify-between text-[11px] text-[var(--text-muted)]">
            <span>
              启用 {enabledGroups.length} 个分组 · {enabledRuleCount} 条规则
            </span>
            <span>rev #{snapshot.pac_revision}</span>
          </div>
        </div>

        {/* Card 2: Exit / Embedded Core Status */}
        {hasEmbeddedCore ? (
          <div className="surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--success-soft)] text-[var(--success)]">
                  <Cpu className="h-[18px] w-[18px]" strokeWidth={1.75} />
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--text-muted)]">内置路由内核</p>
                  <div className="mt-0.5 flex items-center gap-2">
                    <StatusDot
                      tone={mihomoStatus?.running ? "success" : "danger"}
                      pulse={Boolean(mihomoStatus?.running)}
                    />
                    <span className="text-sm font-semibold text-[var(--text-primary)]">
                      {mihomoStatus?.running ? "运行正常" : "待启动"}
                    </span>
                  </div>
                </div>
              </div>
              <Badge tone="primary">:{snapshot.state.settings.main_proxy_port}</Badge>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
              <div className="rounded-lg bg-[var(--bg-app)] px-2.5 py-2">
                <p className="text-[11px] text-[var(--text-muted)]">启用策略通道</p>
                <p className="mt-0.5 font-semibold text-[var(--text-primary)]">
                  {mihomoStatus?.active_channels ??
                    snapshot.state.strategy_channels.filter((c) => c.enabled).length}
                </p>
              </div>
              <div className="rounded-lg bg-[var(--bg-app)] px-2.5 py-2">
                <p className="text-[11px] text-[var(--text-muted)]">节点池总数</p>
                <p className="mt-0.5 font-semibold text-[var(--text-primary)]">
                  {mihomoStatus?.total_nodes ?? 0}
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => onNavigate("channels", "main")}
              className="mt-3 flex cursor-pointer items-center justify-between text-[11px] font-medium text-[var(--primary)] hover:underline"
            >
              <span>管理主端口与独立端口通道</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        ) : (
          <div className="surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--success-soft)] text-[var(--success)]">
                  <Plug className="h-[18px] w-[18px]" strokeWidth={1.75} />
                </div>
                <div>
                  <p className="text-xs font-medium text-[var(--text-muted)]">默认代理出口</p>
                  <p className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                    {defaultPort ? defaultPort.name : "未配置外部端口"}
                  </p>
                </div>
              </div>
              {defaultPort && (
                <Badge tone="primary">{defaultPort.protocol.toUpperCase()}</Badge>
              )}
            </div>

            <div className="mt-4 rounded-lg bg-[var(--bg-app)] px-2.5 py-2 font-mono text-xs text-[var(--text-secondary)]">
              {defaultPort ? `${defaultPort.host}:${defaultPort.port}` : "请先添加外部代理端口"}
            </div>

            <button
              type="button"
              onClick={() => onNavigate("ports")}
              className="mt-3 flex cursor-pointer items-center justify-between text-[11px] font-medium text-[var(--primary)] hover:underline"
            >
              <span>已启用 {activePorts.length} 个外部代理端口</span>
              <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        )}

        {/* Card 3: Isolated Auto-Discovery Quick Entry */}
        <div className="surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4 sm:col-span-2 xl:col-span-1">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[var(--warning-soft)] text-[var(--warning)]">
                <Radar className="h-[18px] w-[18px]" strokeWidth={1.75} />
              </div>
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">隔离式自动探测</p>
                <p className="mt-0.5 text-sm font-semibold text-[var(--text-primary)]">
                  {snapshot.discovery_status.active
                    ? `录制中 · 剩余 ${snapshot.discovery_status.remaining_secs}s`
                    : "自动发现缺失域名"}
                </p>
              </div>
            </div>
            {snapshot.discovery_status.active && (
              <Badge tone="warning">已捕获 {snapshot.discovery_status.captured_count}</Badge>
            )}
          </div>

          <p className="mt-3 text-xs leading-relaxed text-[var(--text-secondary)]">
            零 MITM 无解密，仅观察目标主机并并发验证直连/代理可达性，超时自动还原系统代理。
          </p>

          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                if (!snapshot.discovery_status.active) {
                  await onStartDiscovery("incremental");
                }
                onNavigate("discovery");
              }}
              className="btn-primary flex-1 cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              {snapshot.discovery_status.active ? "查看探测进度" : "增量发现"}
            </button>
            <button
              type="button"
              onClick={async () => {
                if (!snapshot.discovery_status.active) {
                  await onStartDiscovery("full_direct");
                }
                onNavigate("discovery");
              }}
              className="btn-secondary flex-1 cursor-pointer rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              全量发现
            </button>
          </div>
        </div>
      </div>

      {/* Quick Add Smart-Connect Rule */}
      <section className="surface-card rounded-xl p-4">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              快速添加智能连接规则
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              添加后即时热更新 PAC 脚本，未命中规则的流量始终保持默认直连。
            </p>
          </div>
          <button
            type="button"
            onClick={() => onNavigate("rules")}
            className="cursor-pointer text-xs font-medium text-[var(--primary)] hover:underline"
          >
            全部规则
          </button>
        </div>

        <form
          onSubmit={handleQuickAdd}
          className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-12"
        >
          <select
            value={groupId || snapshot.groups[0]?.id || ""}
            onChange={(e) => setGroupId(e.target.value)}
            className="app-input rounded-lg px-2.5 py-2 text-xs lg:col-span-3"
          >
            {snapshot.groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </select>

          <select
            value={ruleType}
            onChange={(e) => setRuleType(e.target.value as RuleType)}
            className="app-input rounded-lg px-2.5 py-2 text-xs lg:col-span-2"
          >
            <option value="domain_suffix">域名后缀</option>
            <option value="domain_exact">精确域名</option>
            <option value="ip_cidr">IP / CIDR</option>
            <option value="url_pattern">URL 通配</option>
          </select>

          <input
            type="text"
            value={pattern}
            onChange={(e) => setPattern(e.target.value)}
            placeholder="例如 openai.com 或 api.github.com"
            className="app-input rounded-lg px-3 py-2 font-mono text-xs lg:col-span-4"
          />

          <select
            value={action}
            onChange={(e) => setAction(e.target.value as RuleAction)}
            className="app-input rounded-lg px-2.5 py-2 text-xs lg:col-span-1"
          >
            <option value="proxy">智能代理</option>
            <option value="direct">例外直连</option>
          </select>

          <button
            type="submit"
            disabled={submitting || !pattern.trim()}
            className="btn-primary flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium lg:col-span-2"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{submitting ? "添加中..." : "添加规则"}</span>
          </button>
        </form>
      </section>

      {/* Browser Extension Quick Entry Banner */}
      <section className="surface-card surface-card-hover flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary)]">
            <Puzzle className="h-[18px] w-[18px]" strokeWidth={1.5} />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-[var(--text-primary)]">
              浏览器扩展引导 · 安装 Chrome 助手自动捕获失败请求
            </p>
            <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
              访问受限网页时一键智能归并主域名并写入本地规则，即时热更新 PAC。
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => onNavigate("extension")}
          className="btn-secondary flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
        >
          <span>查看安装引导</span>
          <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.5} />
        </button>
      </section>

      {/* MeiRoute Live Traffic Mini Card & Exit IP Board */}
      {hasEmbeddedCore && (
        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12">
          {/* Live Traffic Mini Card */}
          <section className="surface-card flex flex-col justify-between rounded-xl p-4 lg:col-span-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  实时流量
                </h2>
              </div>
              <button
                type="button"
                onClick={() => onNavigate("connections")}
                className="flex cursor-pointer items-center gap-1 text-xs font-medium text-[var(--primary)] hover:underline"
              >
                <span>流量与连接</span>
                <ArrowRight className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            </div>

            {(() => {
              const latest = trafficHistory[trafficHistory.length - 1] ?? null;
              const samples = trafficHistory.slice(-24);
              const maxV = Math.max(
                1024,
                ...samples.map((s) => Math.max(s.down_bps, s.up_bps)),
              );
              const buildMiniPath = (getter: (s: TrafficSample) => number) => {
                if (samples.length < 2) return "";
                const step = 220 / (samples.length - 1);
                return samples
                  .map(
                    (s, i) =>
                      `${i === 0 ? "M" : "L"}${(i * step).toFixed(1)},${(44 - (getter(s) / maxV) * 38).toFixed(1)}`,
                  )
                  .join(" ");
              };
              return (
                <>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <div className="rounded-lg bg-[var(--bg-app)] px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <ArrowDown className="h-3 w-3 text-[var(--primary)]" strokeWidth={1.75} />
                        <span>下载</span>
                      </div>
                      <p className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {formatSpeed(latest?.down_bps ?? 0)}
                      </p>
                      <p className="text-[10px] text-[var(--text-muted)]">
                        累计 {formatBytes(latest?.download_total ?? 0)}
                      </p>
                    </div>
                    <div className="rounded-lg bg-[var(--bg-app)] px-2.5 py-2">
                      <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                        <ArrowUp className="h-3 w-3 text-[var(--success)]" strokeWidth={1.75} />
                        <span>上传</span>
                      </div>
                      <p className="mt-0.5 font-mono text-xs font-semibold text-[var(--text-primary)]">
                        {formatSpeed(latest?.up_bps ?? 0)}
                      </p>
                      <p className="text-[10px] text-[var(--text-muted)]">
                        累计 {formatBytes(latest?.upload_total ?? 0)}
                      </p>
                    </div>
                  </div>

                  <div className="mt-3 rounded-lg bg-[var(--bg-app)] px-2 py-1.5">
                    <svg viewBox="0 0 220 46" className="h-11 w-full">
                      {samples.length >= 2 ? (
                        <>
                          <path
                            d={buildMiniPath((s) => s.down_bps)}
                            fill="none"
                            stroke="var(--primary)"
                            strokeWidth="1.75"
                            strokeLinejoin="round"
                          />
                          <path
                            d={buildMiniPath((s) => s.up_bps)}
                            fill="none"
                            stroke="var(--success)"
                            strokeWidth="1.5"
                            strokeLinejoin="round"
                          />
                        </>
                      ) : (
                        <line
                          x1="0"
                          y1="42"
                          x2="220"
                          y2="42"
                          stroke="var(--border-subtle)"
                          strokeDasharray="3 3"
                        />
                      )}
                    </svg>
                  </div>
                </>
              );
            })()}
          </section>

          {/* Active Strategy Exit IP Display Board */}
          <section className="surface-card rounded-xl p-4 lg:col-span-8">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Globe className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  生效策略出口 IP
                </h2>
              </div>
              <button
                type="button"
                disabled={checkingExitIps}
                onClick={() => void onCheckExitIps()}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${checkingExitIps ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                />
                <span>{checkingExitIps ? "检测中..." : "检测出口 IP"}</span>
              </button>
            </div>

            {exitIps.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-[var(--border-subtle)] py-6 text-xs text-[var(--text-muted)]">
                <p>点击「检测出口 IP」并发查看本机直连、主策略端口与独立端口的真实出口信息</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {exitIps.map((item) => {
                  const location = [item.country, item.city].filter(Boolean).join(" · ");
                  const shortNode = item.node_name
                    ? item.node_name.split("::").pop()
                    : null;
                  return (
                    <div
                      key={item.target_id}
                      className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <StatusDot
                            tone={item.error ? "danger" : item.ip ? "success" : "muted"}
                          />
                          <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          {item.port != null && (
                            <Badge tone="muted">:{item.port}</Badge>
                          )}
                        </div>
                        {item.latency_ms != null ? (
                          <Badge tone={delayTone(item.latency_ms)}>
                            {item.latency_ms}ms
                          </Badge>
                        ) : item.error ? (
                          <Badge tone="danger">检测失败</Badge>
                        ) : null}
                      </div>

                      <div className="mt-1.5 flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-xs font-medium text-[var(--text-primary)]">
                          {item.ip ?? (item.error ? "无法获取出口 IP" : "--")}
                        </span>
                        {shortNode && (
                          <span className="max-w-[140px] truncate font-mono text-[10px] text-[var(--text-muted)]">
                            {shortNode}
                          </span>
                        )}
                      </div>

                      <p className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                        {item.error
                          ? item.error
                          : [location || "归属地未知", item.isp].filter(Boolean).join(" · ")}
                      </p>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* MeiRoute Live Strategy Channels Summary */}
      {hasEmbeddedCore && (
        <section className="surface-card rounded-xl p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                策略通道实时命中
              </h2>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={evaluating}
                onClick={async () => {
                  setEvaluating(true);
                  try {
                    await onEvaluateChannels();
                  } finally {
                    setEvaluating(false);
                  }
                }}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${evaluating ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                />
                <span>重测通道</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate("channels", "main")}
                className="cursor-pointer text-xs font-medium text-[var(--primary)] hover:underline"
              >
                配置通道
              </button>
            </div>
          </div>

          {snapshot.state.strategy_channels.length === 0 ? (
            <p className="py-6 text-center text-xs text-[var(--text-muted)]">
              尚未配置策略通道，前往「策略通道」创建主端口或独立端口通道。
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {snapshot.state.strategy_channels.map((ch) => {
                const st = channelStatuses[ch.id];
                const isFixedMissingBlock =
                  ch.strategy.type === "fixed" &&
                  Boolean(st?.blocked_reason) &&
                  (st?.blocked_reason?.toLowerCase().includes("fixed node missing") ||
                    st?.selected_node === "REJECT");
                const isUnhealthyWaiting = !isFixedMissingBlock && Boolean(st?.blocked_reason);
                const strategyText =
                  ch.strategy.type === "fixed"
                    ? "固定节点"
                    : ch.strategy.type === "fastest"
                      ? "速度优先"
                      : "余量优先";
                const nodeShort = st?.selected_node
                  ? st.selected_node.split("::").pop()
                  : "待评估";

                return (
                  <div
                    key={ch.id}
                    className={`rounded-lg border p-3 transition-colors ${
                      isFixedMissingBlock
                        ? "border-[var(--danger)]/40 bg-[var(--danger-soft)]/50"
                        : isUnhealthyWaiting
                          ? "border-[var(--warning)]/40 bg-[var(--warning-soft)]/40"
                          : "border-[var(--border-subtle)] bg-[var(--bg-app)]/70"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <StatusDot
                          tone={
                            isFixedMissingBlock
                              ? "danger"
                              : isUnhealthyWaiting
                                ? "warning"
                                : ch.enabled
                                  ? "success"
                                  : "muted"
                          }
                        />
                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                          {ch.name}
                        </span>
                      </div>
                      <Badge tone={ch.channel_kind.type === "standalone_port" ? "primary" : "muted"}>
                        {ch.channel_kind.type === "standalone_port"
                          ? `:${ch.channel_kind.port}`
                          : "主端口"}
                      </Badge>
                    </div>

                    <div className="mt-2 flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-mono text-[var(--text-secondary)]">
                        {isFixedMissingBlock
                          ? st?.blocked_reason
                          : isUnhealthyWaiting
                            ? "暂未测得可用节点"
                            : nodeShort}
                      </span>
                      {isFixedMissingBlock ? (
                        <Badge tone="danger">防漂移阻断</Badge>
                      ) : isUnhealthyWaiting ? (
                        <Badge tone="warning">待测速选优</Badge>
                      ) : (
                        <Badge tone={delayTone(st?.delay_ms)}>
                          {st?.delay_ms != null ? `${st.delay_ms}ms` : "--"}
                        </Badge>
                      )}
                    </div>

                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                      <span>{strategyText}</span>
                      <span>
                        {ch.subscription_ids.length > 0
                          ? `限定 ${ch.subscription_ids.length} 个订阅`
                          : "全部订阅"}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
