import { useEffect, useMemo, useState } from "react";
import {
  ShieldCheck,
  Globe,
  Shield,
  Lock,
  Power,
  Activity,
  ArrowUp,
  ArrowDown,
  Radio,
  RotateCcw,
  CheckCircle2,
  AlertTriangle,
  Sparkles,
  Sliders,
} from "lucide-react";
import type {
  ActiveConnectionInfo,
  AppSettings,
  AppStateSnapshot,
  ChannelRuntimeStatus,
  MihomoConnectionsSnapshot,
  NetworkTakeoverMode,
  PageId,
  StrategyChannel,
  TrafficSample,
  TransparentProxyStatus,
  TunDnsConflictInfo,
  TunElevationMode,
  TunElevationStatus,
} from "../types/ipc";
import * as api from "../api/tauri";
import { Badge, Switch } from "../components/UiPrimitives";

interface TakeoverPageProps {
  hasEmbeddedCore: boolean;
  snapshot: AppStateSnapshot;
  channels: StrategyChannel[];
  channelStatuses: Record<string, ChannelRuntimeStatus>;
  onToggleSysProxy: (enabled: boolean) => Promise<void>;
  onChangeTakeoverMode?: (mode: NetworkTakeoverMode) => Promise<void>;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onNavigate: (page: PageId) => void;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

interface ModeMeta {
  id: NetworkTakeoverMode;
  title: string;
  shortTitle: string;
  badge: string;
  badgeTone: "success" | "primary" | "warning" | "muted";
  occupiesSysProxy: boolean;
  needsElevation: boolean;
  desktopSupport: string;
  interceptorTitle: string;
  interceptorSub: string;
  summary: string;
  fullOnly?: boolean;
  icon: typeof ShieldCheck;
}

const MODE_CATALOG: ModeMeta[] = [
  {
    id: "pac",
    title: "PAC 智能连接",
    shortTitle: "PAC 模式",
    badge: "零提权默认",
    badgeTone: "success",
    occupiesSysProxy: true,
    needsElevation: false,
    desktopSupport: "浏览器 / 原生 App",
    interceptorTitle: "PAC 脚本引擎",
    interceptorSub: "浏览器执行 proxy.pac · 未命中直接绕过内核",
    summary: "最轻量、零提权；浏览器与原生 App 按白名单分流，但 Go/gRPC 等不执行 PAC 的桌面端不会生效。",
    icon: ShieldCheck,
  },
  {
    id: "system_proxy",
    title: "系统代理直连",
    shortTitle: "系统代理",
    badge: "零提权全桌面",
    badgeTone: "primary",
    occupiesSysProxy: true,
    needsElevation: false,
    desktopSupport: "浏览器 + 桌面端/CLI",
    interceptorTitle: "macOS 系统代理",
    interceptorSub: "HTTP/HTTPS/SOCKS → 本地路由内核白名单分流",
    summary: "零提权且覆盖 Gemini.app 等不认 PAC 的桌面端；未命中白名单仍走 MATCH,DIRECT 本机直连。",
    icon: Globe,
  },
  {
    id: "tun",
    title: "透明接管 (TUN)",
    shortTitle: "透明接管 TUN",
    badge: "不占系统代理",
    badgeTone: "warning",
    occupiesSysProxy: false,
    needsElevation: true,
    desktopSupport: "全机 + 按进程规则",
    interceptorTitle: "utun 虚拟网卡 + Redir-Host",
    interceptorSub: "按需提权透明拦截 · 支持 PROCESS-NAME 进程分流",
    summary: "完全不占用系统代理，默认关闭零提权；开启时支持临时询问或一次性免密，附带 0.5s 防断网守护。",
    fullOnly: true,
    icon: Shield,
  },
  {
    id: "transparent_proxy",
    title: "macOS 透明代理扩展",
    shortTitle: "透明代理扩展",
    badge: "Proxifier 风格",
    badgeTone: "muted",
    occupiesSysProxy: false,
    needsElevation: true,
    desktopSupport: "无虚拟网卡 · macOS",
    interceptorTitle: "NETransparentProxyProvider",
    interceptorSub: "macOS 系统扩展 Socket 层转发 · 无虚拟网卡",
    summary: "与 Proxifier 同源的 macOS Network Extension 方案，不建虚拟网卡、不占系统代理（需签名嵌入扩展）。",
    fullOnly: true,
    icon: Lock,
  },
];

function formatRate(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return "0 B/s";
  if (bps < 1024) return `${Math.round(bps)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${(bps / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function isDirectChain(chains: string[]): boolean {
  return chains.some((c) => c.toUpperCase() === "DIRECT");
}

function isBrowserPortConn(conn: ActiveConnectionInfo): boolean {
  return conn.rule.toLowerCase().includes("inname") || conn.rule.includes("browser_port");
}

function resolveFlowTarget(conn: ActiveConnectionInfo, channels: StrategyChannel[]): string {
  if (isDirectChain(conn.chains)) return "DIRECT";
  for (const chain of conn.chains) {
    if (chain.startsWith("ch_")) {
      const id = chain.slice(3);
      const found = channels.find((c) => c.id === id);
      if (found) return found.name;
    }
  }
  const leaf = conn.chains[0] ?? "PROXY";
  return leaf.includes("::") ? leaf.split("::").pop() ?? leaf : leaf;
}

export function TakeoverPage({
  hasEmbeddedCore,
  snapshot,
  channels,
  channelStatuses,
  onToggleSysProxy,
  onChangeTakeoverMode,
  onSaveSettings,
  onNavigate,
  onNotify,
}: TakeoverPageProps) {
  const settings = snapshot.state.settings;
  const currentMode: NetworkTakeoverMode = settings.network_takeover_mode ?? "pac";
  const takeoverActive = snapshot.sysproxy_status.kind !== "inactive";

  const [inspectedMode, setInspectedMode] = useState<NetworkTakeoverMode>(currentMode);
  const [busyModeSwitch, setBusyModeSwitch] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [tunAuthBusy, setTunAuthBusy] = useState(false);

  const [tunStatus, setTunStatus] = useState<TunElevationStatus | null>(null);
  const [tpStatus, setTpStatus] = useState<TransparentProxyStatus | null>(null);
  const [dnsConflict, setDnsConflict] = useState<TunDnsConflictInfo | null>(null);
  const [connsSnapshot, setConnsSnapshot] = useState<MihomoConnectionsSnapshot | null>(null);
  const [latestSample, setLatestSample] = useState<TrafficSample | null>(null);

  useEffect(() => {
    setInspectedMode(currentMode);
  }, [currentMode]);

  const refreshElevationStatuses = async () => {
    if (!hasEmbeddedCore) return;
    try {
      const [tun, tp, conflict] = await Promise.all([
        api.getTunElevationStatus(),
        api.getTransparentProxyStatus(),
        api.detectTunDnsConflict(),
      ]);
      setTunStatus(tun);
      setTpStatus(tp);
      setDnsConflict(conflict);
    } catch {
      // Ignore in Lite mode
    }
  };

  useEffect(() => {
    void refreshElevationStatuses();
  }, [hasEmbeddedCore, snapshot.sysproxy_status, settings.tun_elevation_mode]);

  // Real-time traffic & connection telemetry polling (1.5s)
  useEffect(() => {
    if (!hasEmbeddedCore) return;
    let cancelled = false;

    const poll = async () => {
      try {
        const [conns, history] = await Promise.all([
          api.getMihomoConnections(),
          api.getTrafficHistory(),
        ]);
        if (cancelled) return;
        setConnsSnapshot(conns);
        setLatestSample(history.length > 0 ? history[history.length - 1] : null);
      } catch {
        // Core may be restarting
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), 1500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [hasEmbeddedCore]);

  const availableModes = useMemo(
    () => MODE_CATALOG.filter((m) => hasEmbeddedCore || !m.fullOnly),
    [hasEmbeddedCore],
  );
  const activeMeta =
    availableModes.find((m) => m.id === inspectedMode) ?? availableModes[0];
  const isPreviewingOther = inspectedMode !== currentMode;

  // Aggregate real traffic metrics from live Mihomo connections
  const liveStats = useMemo(() => {
    const list = connsSnapshot?.connections ?? [];
    let proxyCount = 0;
    let directCount = 0;
    let browserCount = 0;
    for (const c of list) {
      if (isBrowserPortConn(c)) browserCount += 1;
      if (isDirectChain(c.chains)) directCount += 1;
      else proxyCount += 1;
    }

    const topFlows = [...list]
      .sort((a, b) => b.upload + b.download - (a.upload + a.download))
      .slice(0, 6);

    const upBps = latestSample?.up_bps ?? 0;
    const downBps = latestSample?.down_bps ?? 0;
    const totalBps = upBps + downBps;

    return {
      totalConns: list.length,
      proxyCount,
      directCount,
      browserCount,
      topFlows,
      upBps,
      downBps,
      totalBps,
    };
  }, [connsSnapshot, latestSample]);

  // Real-traffic-driven animation speed (zero traffic -> paused/standby; higher real throughput -> faster flow)
  const hasRealTraffic = liveStats.totalBps > 64 || liveStats.totalConns > 0;
  const shouldAnimateProxyPath = isPreviewingOther
    ? true
    : hasEmbeddedCore
      ? liveStats.proxyCount > 0 || (takeoverActive && liveStats.totalBps > 64)
      : takeoverActive;
  const shouldAnimateDirectPath = isPreviewingOther
    ? true
    : hasEmbeddedCore
      ? liveStats.directCount > 0 || (takeoverActive && inspectedMode === "pac")
      : takeoverActive;
  const shouldAnimateBrowserPath = isPreviewingOther
    ? hasEmbeddedCore
    : hasEmbeddedCore && liveStats.browserCount > 0;

  const flowDurationSec = useMemo(() => {
    if (isPreviewingOther) return 1.8;
    if (liveStats.totalBps <= 64) return 2.4;
    // Scale smoothly from ~2.2s (1 KB/s) down to ~0.45s (10 MB/s+)
    const logVal = Math.log10(Math.max(1024, liveStats.totalBps));
    return Number(Math.max(0.45, Math.min(2.2, 3.2 - logVal * 0.36)).toFixed(2));
  }, [isPreviewingOther, liveStats.totalBps]);

  const activeMainChannel = useMemo(() => {
    const ch =
      channels.find((c) => c.enabled && c.channel_kind.type === "main_port") ?? channels[0];
    if (!ch) return null;
    const st = channelStatuses[ch.id];
    const node = st?.selected_node ? st.selected_node.split("::").pop() : null;
    return { name: ch.name, node, delayMs: st?.delay_ms ?? null };
  }, [channels, channelStatuses]);

  const handleApplyMode = async (mode: NetworkTakeoverMode) => {
    setInspectedMode(mode);
    if (mode === currentMode) return;
    setBusyModeSwitch(true);
    try {
      if (onChangeTakeoverMode) {
        await onChangeTakeoverMode(mode);
      } else {
        await onSaveSettings({ ...settings, network_takeover_mode: mode });
        const label = MODE_CATALOG.find((m) => m.id === mode)?.title ?? mode;
        onNotify("success", `已将接管方式切换为「${label}」（未主动开启不会触发提权）`);
      }
    } finally {
      setBusyModeSwitch(false);
    }
  };

  const handleMasterToggle = async (nextEnabled: boolean) => {
    setToggling(true);
    try {
      await onToggleSysProxy(nextEnabled);
      await refreshElevationStatuses();
    } finally {
      setToggling(false);
    }
  };

  const handleSelectElevationMode = async (mode: TunElevationMode) => {
    await onSaveSettings({ ...settings, tun_elevation_mode: mode });
    await refreshElevationStatuses();
  };

  const handleInstallPersistentAuth = async () => {
    setTunAuthBusy(true);
    try {
      const st = await api.installTunPersistentAuth();
      setTunStatus(st);
      onNotify("success", "已完成一次性 TUN 授权，后续开启免密");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setTunAuthBusy(false);
    }
  };

  const handleRevokePersistentAuth = async () => {
    setTunAuthBusy(true);
    try {
      const st = await api.revokeTunPersistentAuth();
      setTunStatus(st);
      onNotify("success", "已撤销一次性授权，恢复为临时授权模式");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setTunAuthBusy(false);
    }
  };

  const desktopIntercepted = inspectedMode !== "pac";
  const pacBypassDirectVisible = inspectedMode === "pac";

  return (
    <div className="animate-fade-slide flex h-full min-h-0 flex-col gap-2.5 overflow-hidden">
      {/* Top Status & Master Takeover Control */}
      <section className="surface-card flex shrink-0 flex-wrap items-center justify-between gap-2.5 rounded-xl px-3.5 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <div
            className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${
              takeoverActive
                ? "border-[var(--success)]/30 bg-[var(--success-soft)] text-[var(--success)]"
                : "border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-muted)]"
            }`}
          >
            <Power className="h-4 w-4" strokeWidth={2} />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h2 className="text-xs font-semibold text-[var(--text-primary)]">
                当前生效：{MODE_CATALOG.find((m) => m.id === currentMode)?.title ?? currentMode}
              </h2>
              <Badge tone={takeoverActive ? "success" : "muted"}>
                {takeoverActive ? "运行中" : "已停用（零提权）"}
              </Badge>
              <Badge tone="primary">
                {snapshot.state.proxy_mode === "whitelist"
                  ? "白名单优先"
                  : snapshot.state.proxy_mode === "global"
                    ? "全局代理"
                    : "直连暂停"}
              </Badge>
            </div>
            <p className="truncate text-[10.5px] text-[var(--text-muted)]">
              {currentMode === "tun" || currentMode === "transparent_proxy"
                ? "不占用 macOS 系统代理，仅开启接管时按需提权。"
                : `系统代理端口 :${currentMode === "pac" ? snapshot.pac_port : settings.main_proxy_port}，退出自动还原快照。`}
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={toggling}
          onClick={() => void handleMasterToggle(!takeoverActive)}
          className={`${
            takeoverActive ? "btn-secondary text-[var(--danger)]" : "btn-primary"
          } flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium`}
        >
          <Power className="h-3.5 w-3.5" strokeWidth={1.9} />
          <span>
            {toggling
              ? "切换中..."
              : takeoverActive
                ? `停用${MODE_CATALOG.find((m) => m.id === currentMode)?.shortTitle ?? "接管"}`
                : `开启${MODE_CATALOG.find((m) => m.id === currentMode)?.shortTitle ?? "接管"}`}
          </span>
        </button>
      </section>

      {/* Real-Traffic-Driven Dynamic Architecture Topology HUD (flex-1, zero scroll) */}
      <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#060d19] text-slate-100 shadow-lg">
        {/* HUD Header Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 bg-slate-950/70 px-3.5 py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <Radio
              className={`h-3.5 w-3.5 ${
                hasRealTraffic && !isPreviewingOther
                  ? "animate-pulse text-emerald-400"
                  : "text-sky-400"
              }`}
              strokeWidth={2}
            />
            <span className="font-semibold tracking-tight text-slate-100">
              实时流量拓扑与工作原理视图
            </span>
            <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-300">
              {isPreviewingOther
                ? `对比预览：${activeMeta.title}`
                : hasRealTraffic
                  ? `真实流量驱动 · 脉冲 ${flowDurationSec}s`
                  : "实时待机 · 有流量时自动点亮"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10.5px] text-slate-300">
            <span className="inline-flex items-center gap-1 text-emerald-400">
              <ArrowDown className="h-3 w-3" strokeWidth={2} />
              {formatRate(liveStats.downBps)}
            </span>
            <span className="inline-flex items-center gap-1 text-sky-400">
              <ArrowUp className="h-3 w-3" strokeWidth={2} />
              {formatRate(liveStats.upBps)}
            </span>
            <span className="inline-flex items-center gap-1 text-slate-400">
              <Activity className="h-3 w-3" strokeWidth={2} />
              活跃 {liveStats.totalConns}（代理 {liveStats.proxyCount} · 直连{" "}
              {liveStats.directCount}）
            </span>
          </div>
        </div>

        {/* Interactive SVG Pipeline Canvas */}
        <div
          className="relative flex min-h-0 flex-1 items-center justify-center px-3 py-1.5"
          style={{
            backgroundImage:
              "radial-gradient(circle at 20% 20%, rgba(14,165,233,0.10), transparent 42%), radial-gradient(circle at 82% 75%, rgba(16,185,129,0.09), transparent 45%), linear-gradient(to right, rgba(148,163,184,0.05) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.05) 1px, transparent 1px)",
            backgroundSize: "100% 100%, 100% 100%, 24px 24px, 24px 24px",
          }}
        >
          <svg
            viewBox="0 0 960 310"
            preserveAspectRatio="xMidYMid meet"
            className="h-full max-h-full w-full select-none"
            role="img"
            aria-label={`${activeMeta.title} 工作原理与实时流量拓扑图`}
          >
            <defs>
              <linearGradient id="flow-proxy" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#38bdf8" />
                <stop offset="100%" stopColor="#10b981" />
              </linearGradient>
              <linearGradient id="flow-direct" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#64748b" />
                <stop offset="100%" stopColor="#38bdf8" />
              </linearGradient>
              <linearGradient id="flow-browser" x1="0%" y1="0%" x2="100%" y2="0%">
                <stop offset="0%" stopColor="#a78bfa" />
                <stop offset="100%" stopColor="#38bdf8" />
              </linearGradient>
              <filter id="hud-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Stage column headers */}
            <text x="110" y="20" textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="600">
              1. 本机应用流量源
            </text>
            <text x="355" y="20" textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="600">
              2. 接管拦截层（核心差异）
            </text>
            <text x="605" y="20" textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="600">
              3. 白名单与策略引擎
            </text>
            <text x="845" y="20" textAnchor="middle" fill="#64748b" fontSize="10" fontWeight="600">
              4. 真实出口分流
            </text>

            {/* === PATHS: Stage 1 -> Stage 2 === */}
            {/* Browser/Native App -> Interceptor */}
            <path
              d="M 196 76 C 232 76, 236 124, 266 124"
              fill="none"
              stroke="rgba(56,189,248,0.22)"
              strokeWidth="2.5"
            />
            {shouldAnimateProxyPath && (
              <path
                d="M 196 76 C 232 76, 236 124, 266 124"
                fill="none"
                stroke="url(#flow-proxy)"
                strokeWidth="2.5"
                strokeDasharray="8 10"
                className="animate-flow-dash"
                style={{ animationDuration: `${flowDurationSec}s` }}
                filter="url(#hud-glow)"
              />
            )}

            {/* Desktop / CLI / gRPC -> Interceptor (or Bypassed in PAC mode!) */}
            {desktopIntercepted ? (
              <>
                <path
                  d="M 196 168 C 232 168, 236 154, 266 154"
                  fill="none"
                  stroke="rgba(16,185,129,0.25)"
                  strokeWidth="2.5"
                />
                {shouldAnimateProxyPath && (
                  <path
                    d="M 196 168 C 232 168, 236 154, 266 154"
                    fill="none"
                    stroke="url(#flow-proxy)"
                    strokeWidth="2.5"
                    strokeDasharray="8 10"
                    className="animate-flow-dash"
                    style={{ animationDuration: `${flowDurationSec}s` }}
                    filter="url(#hud-glow)"
                  />
                )}
              </>
            ) : (
              <>
                {/* In PAC mode, Desktop/gRPC bypasses PAC straight to Direct */}
                <path
                  d="M 196 178 C 360 225, 580 232, 756 236"
                  fill="none"
                  stroke="rgba(245,158,11,0.45)"
                  strokeWidth="1.8"
                  strokeDasharray="5 5"
                />
                <rect
                  x="398"
                  y="206"
                  width="174"
                  height="20"
                  rx="10"
                  fill="#1f1608"
                  stroke="rgba(245,158,11,0.45)"
                />
                <text x="485" y="219" textAnchor="middle" fill="#fbbf24" fontSize="9.5" fontWeight="600">
                  不执行 PAC · 直接绕过发往本机直连
                </text>
              </>
            )}

            {/* Browser Extension Dedicated Port (:17895) -> Mihomo directly */}
            {hasEmbeddedCore && (
              <>
                <path
                  d="M 196 266 C 350 266, 440 250, 514 198"
                  fill="none"
                  stroke="rgba(167,139,250,0.22)"
                  strokeWidth="2"
                />
                {shouldAnimateBrowserPath && (
                  <path
                    d="M 196 266 C 350 266, 440 250, 514 198"
                    fill="none"
                    stroke="url(#flow-browser)"
                    strokeWidth="2.5"
                    strokeDasharray="7 9"
                    className="animate-flow-dash"
                    style={{ animationDuration: `${Math.max(0.7, flowDurationSec)}s` }}
                  />
                )}
              </>
            )}

            {/* === PATHS: Stage 2 -> Stage 3 (Matched traffic) === */}
            <path
              d="M 444 138 C 476 138, 482 138, 514 138"
              fill="none"
              stroke="rgba(56,189,248,0.25)"
              strokeWidth="3"
            />
            {shouldAnimateProxyPath && (
              <path
                d="M 444 138 C 476 138, 482 138, 514 138"
                fill="none"
                stroke="url(#flow-proxy)"
                strokeWidth="3"
                strokeDasharray="9 9"
                className="animate-flow-dash"
                style={{ animationDuration: `${flowDurationSec}s` }}
                filter="url(#hud-glow)"
              />
            )}

            {/* PAC mode: unmatched traffic goes from PAC Engine straight to DIRECT bypassing Mihomo */}
            {pacBypassDirectVisible && (
              <>
                <path
                  d="M 444 162 C 530 198, 640 218, 756 226"
                  fill="none"
                  stroke="rgba(56,189,248,0.32)"
                  strokeWidth="2"
                  strokeDasharray="6 6"
                  className={shouldAnimateDirectPath ? "animate-flow-dash" : ""}
                  style={{ animationDuration: `${flowDurationSec * 1.25}s` }}
                />
                <text x="580" y="205" textAnchor="middle" fill="#7dd3fc" fontSize="9.5">
                  未命中白名单 → 绕过内核零损耗直连
                </text>
              </>
            )}

            {/* === PATHS: Stage 3 -> Stage 4 (Proxy & Direct exits) === */}
            {/* Engine -> Proxy Exit */}
            <path
              d="M 696 122 C 724 122, 728 96, 756 96"
              fill="none"
              stroke="rgba(16,185,129,0.25)"
              strokeWidth="3"
            />
            {shouldAnimateProxyPath && (
              <path
                d="M 696 122 C 724 122, 728 96, 756 96"
                fill="none"
                stroke="#10b981"
                strokeWidth="3"
                strokeDasharray="8 10"
                className="animate-flow-dash"
                style={{ animationDuration: `${flowDurationSec}s` }}
                filter="url(#hud-glow)"
              />
            )}

            {/* Engine -> Direct Exit (MATCH,DIRECT) */}
            <path
              d="M 696 156 C 724 156, 728 214, 756 214"
              fill="none"
              stroke="rgba(56,189,248,0.25)"
              strokeWidth="2.5"
            />
            {shouldAnimateDirectPath && (
              <path
                d="M 696 156 C 724 156, 728 214, 756 214"
                fill="none"
                stroke="url(#flow-direct)"
                strokeWidth="2.5"
                strokeDasharray="7 11"
                className="animate-flow-dash"
                style={{ animationDuration: `${flowDurationSec * 1.15}s` }}
              />
            )}

            {/* === COL 1: SOURCE NODES === */}
            <g>
              <rect
                x="22"
                y="42"
                width="174"
                height="68"
                rx="12"
                fill="#0f172a"
                stroke="rgba(56,189,248,0.45)"
                strokeWidth="1.2"
              />
              <circle cx="38" cy="62" r="4" fill="#38bdf8" />
              <text x="48" y="66" fill="#f1f5f9" fontSize="11.5" fontWeight="600">
                浏览器 / 原生 App
              </text>
              <text x="34" y="84" fill="#94a3b8" fontSize="9.5">
                Chrome · Safari · URLSession
              </text>
              <text x="34" y="99" fill="#38bdf8" fontSize="9.5" fontWeight="500">
                ✓ 全面兼容当前接管方式
              </text>
            </g>

            <g>
              <rect
                x="22"
                y="132"
                width="174"
                height="72"
                rx="12"
                fill="#0f172a"
                stroke={
                  desktopIntercepted ? "rgba(16,185,129,0.5)" : "rgba(245,158,11,0.5)"
                }
                strokeWidth="1.2"
              />
              <circle
                cx="38"
                cy="152"
                r="4"
                fill={desktopIntercepted ? "#10b981" : "#f59e0b"}
              />
              <text x="48" y="156" fill="#f1f5f9" fontSize="11.5" fontWeight="600">
                桌面端 / CLI / gRPC
              </text>
              <text x="34" y="174" fill="#94a3b8" fontSize="9.5">
                Gemini.app · agy · 终端工具
              </text>
              <text
                x="34"
                y="191"
                fill={desktopIntercepted ? "#34d399" : "#fbbf24"}
                fontSize="9.5"
                fontWeight="600"
              >
                {desktopIntercepted
                  ? "✓ 已纳入当前接管链路"
                  : "⚠ PAC 模式不拦截此类应用"}
              </text>
            </g>

            {hasEmbeddedCore && (
              <g>
                <rect
                  x="22"
                  y="226"
                  width="174"
                  height="74"
                  rx="12"
                  fill="#0f172a"
                  stroke={
                    liveStats.browserCount > 0
                      ? "rgba(167,139,250,0.7)"
                      : "rgba(148,163,184,0.28)"
                  }
                  strokeWidth="1.2"
                />
                <circle
                  cx="38"
                  cy="246"
                  r="4"
                  fill={liveStats.browserCount > 0 ? "#a78bfa" : "#64748b"}
                />
                <text x="48" y="250" fill="#f1f5f9" fontSize="11.5" fontWeight="600">
                  浏览器专属插件
                </text>
                <text x="34" y="268" fill="#94a3b8" fontSize="9.5" fontFamily="monospace">
                  127.0.0.1:{settings.browser_proxy_port} (独立规则)
                </text>
                <text x="34" y="285" fill="#c4b5fd" fontSize="9.5">
                  活跃连接：{liveStats.browserCount} 条
                </text>
              </g>
            )}

            {/* === COL 2: INTERCEPTOR NODE (CHANGES BY MODE) === */}
            <g>
              <rect
                x="266"
                y="78"
                width="178"
                height="118"
                rx="14"
                fill="#0b172a"
                stroke={
                  inspectedMode === "tun"
                    ? "rgba(245,158,11,0.75)"
                    : inspectedMode === "transparent_proxy"
                      ? "rgba(167,139,250,0.7)"
                      : "rgba(56,189,248,0.7)"
                }
                strokeWidth="1.6"
              />
              <text x="355" y="102" textAnchor="middle" fill="#f8fafc" fontSize="12" fontWeight="700">
                {activeMeta.interceptorTitle}
              </text>
              <text x="355" y="120" textAnchor="middle" fill="#94a3b8" fontSize="9.5">
                {inspectedMode === "pac"
                  ? `127.0.0.1:${snapshot.pac_port}/proxy.pac`
                  : inspectedMode === "system_proxy"
                    ? `HTTP/SOCKS → 127.0.0.1:${settings.main_proxy_port}`
                    : inspectedMode === "tun"
                      ? `Stack: ${settings.tun_stack || "mixed"} · DNS 劫持`
                      : "macOS System Extension"}
              </text>

              {/* System Proxy Occupancy Pill */}
              <rect
                x="284"
                y="134"
                width="142"
                height="20"
                rx="10"
                fill={
                  activeMeta.occupiesSysProxy
                    ? "rgba(56,189,248,0.14)"
                    : "rgba(16,185,129,0.16)"
                }
                stroke={
                  activeMeta.occupiesSysProxy
                    ? "rgba(56,189,248,0.4)"
                    : "rgba(16,185,129,0.5)"
                }
              />
              <text
                x="355"
                y="147"
                textAnchor="middle"
                fill={activeMeta.occupiesSysProxy ? "#7dd3fc" : "#34d399"}
                fontSize="9.5"
                fontWeight="600"
              >
                {activeMeta.occupiesSysProxy
                  ? "占用系统代理（退出自动还原）"
                  : "✓ 系统代理空闲未占用"}
              </text>

              {/* Elevation Pill */}
              <rect
                x="284"
                y="162"
                width="142"
                height="20"
                rx="10"
                fill={
                  activeMeta.needsElevation
                    ? "rgba(245,158,11,0.14)"
                    : "rgba(16,185,129,0.12)"
                }
                stroke={
                  activeMeta.needsElevation
                    ? "rgba(245,158,11,0.4)"
                    : "rgba(16,185,129,0.35)"
                }
              />
              <text
                x="355"
                y="175"
                textAnchor="middle"
                fill={activeMeta.needsElevation ? "#fbbf24" : "#6ee7b7"}
                fontSize="9.5"
                fontWeight="600"
              >
                {!activeMeta.needsElevation
                  ? "✓ 零提权 · 无需管理员密码"
                  : inspectedMode === "tun"
                    ? (settings.tun_elevation_mode ?? "prompt_each_time") === "persistent_once"
                      ? "按需提权 · 一次性授权免密"
                      : "按需提权 · 每次开启询问"
                    : tpStatus?.extension_bundled
                      ? "扩展已嵌入 · 按需激活"
                      : "需签名嵌入系统扩展"}
              </text>
            </g>

            {/* === COL 3: ROUTING ENGINE NODE === */}
            <g>
              <rect
                x="514"
                y="84"
                width="182"
                height="112"
                rx="14"
                fill="#0b172a"
                stroke="rgba(16,185,129,0.55)"
                strokeWidth="1.4"
              />
              <text x="605" y="108" textAnchor="middle" fill="#f8fafc" fontSize="12" fontWeight="700">
                {hasEmbeddedCore ? "Mihomo 策略路由核心" : "PAC / 外部代理端口"}
              </text>
              <text
                x="605"
                y="126"
                textAnchor="middle"
                fill="#94a3b8"
                fontSize="9.5"
                fontFamily="monospace"
              >
                {hasEmbeddedCore
                  ? `127.0.0.1:${settings.main_proxy_port} · rev #${snapshot.pac_revision}`
                  : `PAC rev #${snapshot.pac_revision}`}
              </text>
              <text x="605" y="146" textAnchor="middle" fill="#6ee7b7" fontSize="9.5">
                {inspectedMode === "pac"
                  ? "白名单命中 → 多策略通道"
                  : "域名 + PROCESS-NAME 精准分流"}
              </text>
              <rect
                x="534"
                y="158"
                width="142"
                height="22"
                rx="6"
                fill="rgba(15,23,42,0.9)"
                stroke="rgba(51,65,85,0.8)"
              />
              <text
                x="605"
                y="173"
                textAnchor="middle"
                fill="#cbd5e1"
                fontSize="9.5"
                fontFamily="monospace"
              >
                {snapshot.state.proxy_mode === "global"
                  ? "兜底: MATCH,PROXY"
                  : "兜底: MATCH,DIRECT"}
              </text>
            </g>

            {/* === COL 4: EXIT NODES === */}
            <g>
              <rect
                x="756"
                y="54"
                width="182"
                height="86"
                rx="12"
                fill="#071e1a"
                stroke="rgba(16,185,129,0.65)"
                strokeWidth="1.4"
              />
              <circle
                cx="772"
                cy="74"
                r="4.5"
                fill="#10b981"
                className={liveStats.proxyCount > 0 ? "animate-pulse" : ""}
              />
              <text x="783" y="78" fill="#ecfdf5" fontSize="11.5" fontWeight="700">
                代理策略出口 (PROXY)
              </text>
              <text x="768" y="98" fill="#6ee7b7" fontSize="10" fontFamily="monospace">
                {activeMainChannel
                  ? `${activeMainChannel.name}${activeMainChannel.delayMs ? ` · ${activeMainChannel.delayMs}ms` : ""}`
                  : "外部代理端口"}
              </text>
              <text x="768" y="114" fill="#94a3b8" fontSize="9.5">
                {activeMainChannel?.node ? `当前节点: ${activeMainChannel.node}` : "白名单命中流量"}
              </text>
              <text x="768" y="130" fill="#34d399" fontSize="9.5" fontWeight="600">
                实时连接：{liveStats.proxyCount} 条
              </text>
            </g>

            <g>
              <rect
                x="756"
                y="174"
                width="182"
                height="86"
                rx="12"
                fill="#0c192c"
                stroke="rgba(56,189,248,0.5)"
                strokeWidth="1.3"
              />
              <circle
                cx="772"
                cy="194"
                r="4.5"
                fill="#38bdf8"
                className={liveStats.directCount > 0 ? "animate-pulse" : ""}
              />
              <text x="783" y="198" fill="#f0f9ff" fontSize="11.5" fontWeight="700">
                本机直连出口 (DIRECT)
              </text>
              <text x="768" y="218" fill="#7dd3fc" fontSize="10">
                国内网站 · 局域网 · 未命中流量
              </text>
              <text x="768" y="234" fill="#94a3b8" fontSize="9.5">
                不消耗节点流量 · 零中转延迟
              </text>
              <text x="768" y="250" fill="#38bdf8" fontSize="9.5" fontWeight="600">
                实时连接：{liveStats.directCount} 条
              </text>
            </g>
          </svg>
        </div>

        {/* Live Active Connections Strip (Single-Line Compact) */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-slate-800/80 bg-slate-950/60 px-3.5 py-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <span className="shrink-0 text-[10.5px] font-medium text-slate-400">实时流：</span>
            {liveStats.topFlows.length === 0 ? (
              <span className="truncate text-[10.5px] text-slate-500">
                暂无活跃连接，产生网络请求时自动展示真实命中去向
              </span>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto">
                {liveStats.topFlows.slice(0, 4).map((c) => {
                  const direct = isDirectChain(c.chains);
                  const target = resolveFlowTarget(c, channels);
                  return (
                    <span
                      key={c.id}
                      className={`inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                        direct
                          ? "border-sky-500/25 bg-sky-500/10 text-sky-200"
                          : "border-emerald-500/30 bg-emerald-500/10 text-emerald-200"
                      }`}
                      title={`${c.host}:${c.dst_port} (${c.rule})`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${direct ? "bg-sky-400" : "bg-emerald-400"}`}
                      />
                      <span className="max-w-[120px] truncate">{c.host}</span>
                      <span className="text-slate-400">→</span>
                      <span className="font-semibold">{target}</span>
                      <span className="text-[9px] text-slate-400">
                        {formatBytes(c.upload + c.download)}
                      </span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
          {hasEmbeddedCore && (
            <button
              type="button"
              onClick={() => onNavigate("connections")}
              className="shrink-0 cursor-pointer text-[10.5px] text-sky-400 hover:underline"
            >
              全部连接 →
            </button>
          )}
        </div>
      </section>

      {/* 4-Mode Interactive Selector Cards (Compact, Zero Overflow) */}
      <section className="grid shrink-0 grid-cols-2 gap-2 lg:grid-cols-4">
        {availableModes.map((item) => {
          const Icon = item.icon;
          const isCurrent = currentMode === item.id;
          const isInspected = inspectedMode === item.id;
          return (
            <div
              key={item.id}
              onClick={() => setInspectedMode(item.id)}
              className={`surface-card flex cursor-pointer flex-col justify-between rounded-xl p-2.5 transition-all ${
                isInspected
                  ? "border-[var(--primary)] ring-1 ring-[var(--primary)]/30"
                  : "hover:border-[var(--border-strong)]"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <Icon
                      className={`h-3.5 w-3.5 shrink-0 ${
                        isCurrent ? "text-[var(--primary)]" : "text-[var(--text-muted)]"
                      }`}
                      strokeWidth={1.8}
                    />
                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {item.shortTitle}
                    </span>
                  </div>
                  <Badge tone={item.badgeTone}>{item.badge}</Badge>
                </div>

                <p className="mt-1.5 line-clamp-2 text-[10.5px] leading-snug text-[var(--text-secondary)]">
                  {item.summary}
                </p>
              </div>

              <div className="mt-2 flex items-center justify-between border-t border-[var(--border-subtle)] pt-1.5">
                {isCurrent ? (
                  <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--success)]">
                    <CheckCircle2 className="h-3 w-3" strokeWidth={2} />
                    <span>当前使用</span>
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busyModeSwitch}
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleApplyMode(item.id);
                    }}
                    className="btn-secondary cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-medium"
                  >
                    切换使用
                  </button>
                )}
                <span className="text-[10px] text-[var(--text-muted)]">
                  {isInspected && !isCurrent ? "预览中" : item.desktopSupport}
                </span>
              </div>
            </div>
          );
        })}
      </section>

      {/* Compact Single-Row Contextual Control Bar */}
      {inspectedMode === "tun" && hasEmbeddedCore && (
        <section className="surface-card flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[var(--text-primary)]">TUN 授权：</span>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5">
              {(
                [
                  { id: "prompt_each_time" as TunElevationMode, label: "临时授权（每次询问）" },
                  { id: "persistent_once" as TunElevationMode, label: "一次性授权（免密）" },
                ] as const
              ).map((opt) => {
                const selected = (settings.tun_elevation_mode ?? "prompt_each_time") === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => void handleSelectElevationMode(opt.id)}
                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                      selected
                        ? "bg-[var(--primary)] text-white"
                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <Badge tone={tunStatus?.persistent_installed ? "success" : "muted"}>
              {tunStatus?.persistent_installed ? "一次性授权已就绪" : "未写入持久化提权"}
            </Badge>
            {dnsConflict?.has_conflict && (settings.tun_dns_hijack ?? true) ? (
              <button
                type="button"
                title={dnsConflict.reason}
                onClick={async () => {
                  await onSaveSettings({ ...settings, tun_dns_hijack: false });
                  onNotify("success", "已关闭 TUN DNS 劫持，与本机 DNS 软件兼容共存");
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning)] hover:opacity-90"
              >
                <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.8} />
                <span>
                  {dnsConflict.detected_apps.length > 0
                    ? `检测到 ${dnsConflict.detected_apps[0]} DNS 冲突 · 关闭劫持`
                    : "检测到本机 DNS 冲突 · 关闭劫持"}
                </span>
              </button>
            ) : !(settings.tun_dns_hijack ?? true) ? (
              <button
                type="button"
                title="点击可重新开启 TUN DNS 劫持"
                onClick={async () => {
                  await onSaveSettings({ ...settings, tun_dns_hijack: true });
                  onNotify("info", "已开启 TUN DNS 劫持");
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              >
                <ShieldCheck className="h-3 w-3 shrink-0 text-[var(--success)]" strokeWidth={1.8} />
                <span>DNS 劫持已关（兼容共存）</span>
              </button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!tunStatus?.persistent_installed &&
              (settings.tun_elevation_mode ?? "prompt_each_time") === "persistent_once" && (
                <button
                  type="button"
                  disabled={tunAuthBusy}
                  onClick={() => void handleInstallPersistentAuth()}
                  className="btn-primary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                >
                  <Lock className="h-3 w-3" strokeWidth={1.75} />
                  <span>{tunAuthBusy ? "授权中..." : "立即授权"}</span>
                </button>
              )}
            {tunStatus?.persistent_installed && (
              <button
                type="button"
                disabled={tunAuthBusy}
                onClick={() => void handleRevokePersistentAuth()}
                className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium text-[var(--danger)]"
              >
                <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
                <span>{tunAuthBusy ? "撤销中..." : "撤销一次性授权"}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate("rules")}
              className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
            >
              <Sparkles className="h-3 w-3 text-[var(--primary)]" strokeWidth={1.75} />
              <span>进程规则</span>
            </button>
          </div>
        </section>
      )}

      {inspectedMode === "transparent_proxy" && hasEmbeddedCore && (
        <section className="surface-card flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" strokeWidth={1.75} />
            <Badge tone={tpStatus?.extension_bundled ? "success" : "warning"}>
              {tpStatus?.extension_bundled ? "已签名嵌入" : "待本地签名嵌入"}
            </Badge>
            <span className="truncate text-[11px] text-[var(--text-secondary)]">
              {tpStatus?.detail ?? "支持使用本地 Developer ID 签名构建系统扩展并嵌入 App"}
            </span>
          </div>
          <button
            type="button"
            onClick={() => void handleApplyMode("tun")}
            className="btn-secondary shrink-0 cursor-pointer rounded-lg px-2.5 py-1 text-[11px] font-medium"
          >
            先切回 TUN
          </button>
        </section>
      )}

      {(inspectedMode === "pac" || inspectedMode === "system_proxy") && (
        <section className="surface-card flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2 text-xs">
          <div className="flex items-center gap-2.5">
            <Switch
              size="sm"
              checked={settings.auto_adapt_network_change ?? true}
              onChange={(auto_adapt_network_change) =>
                void onSaveSettings({ ...settings, auto_adapt_network_change })
              }
              ariaLabel="自动适应网络变化"
            />
            <span className="font-medium text-[var(--text-primary)]">自动适应网络变化</span>
            {snapshot.manual_proxy_conflict && currentMode === "pac" && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--warning)]">
                <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>检测到系统手动代理冲突</span>
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => onNavigate("settings")}
            className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
          >
            <Sliders className="h-3 w-3" strokeWidth={1.75} />
            <span>高级网络与绕过设置</span>
          </button>
        </section>
      )}
    </div>
  );
}
