import { useEffect, useMemo, useState } from "react";
import {
  Play,
  Square,
  CheckSquare,
  Sparkles,
  CheckCircle2,
  XCircle,
  Clock,
  GitMerge,
  ShieldCheck,
  Globe,
  AppWindow,
  RefreshCw,
  Search,
  Maximize2,
} from "lucide-react";
import type {
  AppStateSnapshot,
  DiscoveryMode,
  DiscoveryProbeResult,
  DiscoveryTelemetrySnapshot,
  ProbeStatus,
} from "../types/ipc";
import { getDiscoveryTelemetry, openDiscoveryRadarWindow } from "../api/tauri";
import { RadarIllustration } from "../components/BrandLogo";
import { DiscoveryResultTable } from "../components/DiscoveryResultTable";
import { Badge, Switch } from "../components/UiPrimitives";

interface DiscoveryPageProps {
  hasEmbeddedCore: boolean;
  snapshot: AppStateSnapshot;
  probeResult: DiscoveryProbeResult | null;
  onListRunningApps: () => Promise<string[]>;
  onStartDiscovery: (
    mode: DiscoveryMode,
    timeoutSecs?: number | null,
    targetApp?: string | null,
  ) => Promise<void>;
  onStopAndProbe: () => Promise<void>;
  onApplySuggestions: (params: {
    groupId: string;
    newGroupName: string | null;
    targetId: string | null;
    domains: string[];
    asSuffix: boolean;
  }) => Promise<void>;
  onPruneRules: (domains: string[]) => Promise<void>;
}

const PROBE_STATUS_LABEL: Record<ProbeStatus, string> = {
  pending: "待测",
  reachable: "可通",
  timeout: "超时",
  reset: "重置",
  tls_error: "TLS 异常",
  dns_error: "DNS 失败",
};

export function DiscoveryPage({
  hasEmbeddedCore,
  snapshot,
  probeResult,
  onListRunningApps,
  onStartDiscovery,
  onStopAndProbe,
  onApplySuggestions,
  onPruneRules,
}: DiscoveryPageProps) {
  const status = snapshot.discovery_status;
  const [selectedMode, setSelectedMode] = useState<DiscoveryMode>(status.mode || "incremental");
  const isPrunePath = selectedMode === "prune";
  const [scopeMode, setScopeMode] = useState<"global" | "app">(
    status.target_app ? "app" : "global",
  );
  const [targetApp, setTargetApp] = useState<string>(status.target_app ?? "");
  const [appSearch, setAppSearch] = useState("");
  const [runningApps, setRunningApps] = useState<string[]>([]);
  const [loadingApps, setLoadingApps] = useState(false);
  const [lastSessionTargetApp, setLastSessionTargetApp] = useState<string | null>(
    status.target_app ?? null,
  );
  const [busy, setBusy] = useState(false);
  const [telemetry, setTelemetry] = useState<DiscoveryTelemetrySnapshot | null>(null);

  useEffect(() => {
    if (!status.active) return;
    let cancelled = false;
    const poll = async () => {
      try {
        const snap = await getDiscoveryTelemetry();
        if (!cancelled) setTelemetry(snap);
      } catch {
        // ignore transient poll errors
      }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 600);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [status.active]);

  // Selection & merge controls for probe result
  const [selectedHosts, setSelectedHosts] = useState<Record<string, boolean>>({});
  const [wildcardMerge, setWildcardMerge] = useState(true);
  const [asSuffix, setAsSuffix] = useState(true);
  const [targetGroupMode, setTargetGroupMode] = useState<"existing" | "new">("existing");
  const [targetGroupId, setTargetGroupId] = useState<string>(snapshot.groups[0]?.id ?? "");
  const [newGroupName, setNewGroupName] = useState("");
  const [targetExitId, setTargetExitId] = useState<string>("");

  const fetchRunningApps = async () => {
    setLoadingApps(true);
    try {
      const apps = await onListRunningApps();
      setRunningApps(apps);
    } catch {
      setRunningApps([]);
    } finally {
      setLoadingApps(false);
    }
  };

  useEffect(() => {
    if (scopeMode === "app" && runningApps.length === 0) {
      fetchRunningApps();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeMode]);

  useEffect(() => {
    if (status.active && status.target_app) {
      setLastSessionTargetApp(status.target_app);
    }
  }, [status.active, status.target_app]);

  // When probe results arrive from an app-scoped session, default Step-2 to creating a dedicated group for that app
  useEffect(() => {
    if (probeResult && lastSessionTargetApp) {
      setTargetGroupMode("new");
      setNewGroupName(lastSessionTargetApp);
    }
  }, [probeResult, lastSessionTargetApp]);

  const filteredApps = useMemo(() => {
    const q = appSearch.trim().toLowerCase();
    if (!q) return runningApps;
    return runningApps.filter((app) => app.toLowerCase().includes(q));
  }, [runningApps, appSearch]);

  // Compute effective selected hosts (default to recommended & not already in rules)
  const effectiveSelection = useMemo(() => {
    if (!probeResult) return new Set<string>();
    const set = new Set<string>();
    for (const s of probeResult.suggestions) {
      const explicit = selectedHosts[s.host];
      const chosen =
        explicit !== undefined ? explicit : s.recommended && !s.already_in_rules;
      if (chosen) set.add(s.host);
    }
    return set;
  }, [probeResult, selectedHosts]);

  // Compute final domains after optional wildcard merge
  const finalDomains = useMemo(() => {
    if (!probeResult) return [];
    const chosen = new Set(effectiveSelection);
    if (!wildcardMerge) return Array.from(chosen);

    const merged = new Set<string>();
    const consumed = new Set<string>();

    for (const wc of probeResult.wildcard_suggestions) {
      const matchedInChosen = wc.matched_domains.filter((d) => chosen.has(d));
      if (matchedInChosen.length >= 2) {
        merged.add(wc.suggested_pattern);
        for (const d of matchedInChosen) consumed.add(d);
      }
    }

    for (const d of chosen) {
      if (!consumed.has(d)) merged.add(d);
    }
    return Array.from(merged);
  }, [probeResult, effectiveSelection, wildcardMerge]);

  const targetOptions = hasEmbeddedCore
    ? snapshot.state.strategy_channels.map((ch) => ({
        id: ch.id,
        label:
          ch.channel_kind.type === "standalone_port"
            ? `${ch.name} (独立 :${ch.channel_kind.port})`
            : `${ch.name} (主端口)`,
      }))
    : snapshot.state.external_ports.map((p) => ({
        id: p.id,
        label: `${p.name} (${p.host}:${p.port})`,
      }));

  const effectiveTargetApp = scopeMode === "app" ? targetApp.trim() || null : null;
  const canStart = !busy && (scopeMode === "global" || Boolean(targetApp.trim()));

  const handleStart = async () => {
    if (!canStart) return;
    setBusy(true);
    try {
      setSelectedHosts({});
      setTelemetry(null);
      setLastSessionTargetApp(effectiveTargetApp);
      await onStartDiscovery(
        selectedMode,
        snapshot.state.settings.discovery_timeout_secs,
        effectiveTargetApp,
      );
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      setSelectedHosts({});
      await onStopAndProbe();
      try {
        const finalSnap = await getDiscoveryTelemetry();
        if (finalSnap.events.length > 0) setTelemetry(finalSnap);
      } catch {
        // ignore
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApply = async () => {
    if (finalDomains.length === 0) return;
    setBusy(true);
    try {
      await onApplySuggestions({
        groupId: targetGroupMode === "existing" ? targetGroupId || snapshot.groups[0]?.id || "" : "",
        newGroupName:
          targetGroupMode === "new"
            ? newGroupName.trim() || lastSessionTargetApp || "自动探测分组"
            : null,
        targetId: targetExitId || null,
        domains: finalDomains,
        asSuffix,
      });
    } finally {
      setBusy(false);
    }
  };

  const toggleHost = (host: string, current: boolean) => {
    setSelectedHosts((prev) => ({ ...prev, [host]: !current }));
  };

  const formatCountdown = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  };

  return (
    <div className="animate-fade-slide flex h-full min-h-0 flex-col gap-3">
      {/* Mode Selector + Radar Control Card */}
      <section className="surface-card shrink-0 rounded-xl p-4">
        <div className="flex flex-col items-start justify-between gap-5 md:flex-row md:items-center">
          <div className="flex items-center gap-4">
            <div className="text-[var(--primary)]">
              <RadarIllustration active={status.active} size={88} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  隔离式自动探测
                </h2>
                {status.active ? (
                  <Badge tone="warning">
                    <Clock className="h-3 w-3" strokeWidth={1.5} />
                    录制中 · 剩余 {formatCountdown(status.remaining_secs)}
                  </Badge>
                ) : (
                  <Badge tone="muted">待命</Badge>
                )}
                {status.active && status.target_app && (
                  <Badge tone="primary">
                    <AppWindow className="h-3 w-3" strokeWidth={1.5} />
                    限定应用：{status.target_app}
                  </Badge>
                )}
              </div>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-[var(--text-secondary)]">
                开启后临时启动本地观察器并记录访问的目标域名（绝不解密 HTTPS 流量），停止时并发比对直连与代理可达性，超时后自动还原系统代理。
              </p>
              {status.active && (
                <div className="mt-2 flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                  <span>观察端口：:{status.observer_port ?? "--"}</span>
                  <span>已捕获域名：{status.captured_count} 个</span>
                  <span>
                    当前模式：
                    {status.mode === "prune"
                      ? "减量探测（直连回迁）"
                      : status.mode === "incremental"
                        ? "增量发现"
                        : "全量发现"}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex w-full shrink-0 items-center gap-2 md:w-auto">
            {!status.active ? (
              <button
                type="button"
                disabled={!canStart}
                onClick={handleStart}
                className="btn-primary flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium md:w-auto"
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>{busy ? "启动中..." : "开始探测"}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleStop}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[var(--warning)] px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50 md:w-auto"
              >
                <Square className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>{busy ? "正在并发探测..." : "停止并批量探测"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Scope Selector: Global vs Single App */}
        <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">探测范围</span>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                disabled={status.active}
                onClick={() => setScopeMode("global")}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  scopeMode === "global"
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Globe className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>全局探测</span>
              </button>
              <button
                type="button"
                disabled={status.active}
                onClick={() => setScopeMode("app")}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  scopeMode === "app"
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <AppWindow className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>限定单个应用</span>
              </button>
            </div>
          </div>

          {scopeMode === "app" && (
            <div className="mt-3 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  disabled={status.active}
                  value={targetApp}
                  onChange={(e) => setTargetApp(e.target.value)}
                  placeholder="输入目标应用 / 进程名（如 Cursor、Chrome、Discord）或从下方选择"
                  className="app-input min-w-[220px] flex-1 rounded-lg px-2.5 py-1.5 text-xs"
                />
                <div className="relative w-44">
                  <Search
                    className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                    strokeWidth={1.5}
                  />
                  <input
                    type="text"
                    disabled={status.active}
                    value={appSearch}
                    onChange={(e) => setAppSearch(e.target.value)}
                    placeholder="筛选运行中应用..."
                    className="app-input w-full rounded-lg py-1.5 pr-2.5 pl-8 text-xs"
                  />
                </div>
                <button
                  type="button"
                  disabled={status.active || loadingApps}
                  onClick={fetchRunningApps}
                  className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${loadingApps ? "animate-spin" : ""}`}
                    strokeWidth={1.5}
                  />
                  <span>刷新列表</span>
                </button>
              </div>

              <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                {filteredApps.slice(0, 40).map((app) => {
                  const selected = targetApp.trim().toLowerCase() === app.toLowerCase();
                  return (
                    <button
                      key={app}
                      type="button"
                      disabled={status.active}
                      onClick={() => setTargetApp(app)}
                      className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors disabled:cursor-not-allowed ${
                        selected
                          ? "bg-[var(--primary)] text-white"
                          : "bg-[var(--bg-app)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {app}
                    </button>
                  );
                })}
                {!loadingApps && filteredApps.length === 0 && (
                  <span className="text-[11px] text-[var(--text-muted)]">
                    未找到匹配的运行中应用，可直接在上方手动输入进程关键词。
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[var(--text-muted)]">
                仅过滤归属该应用的连接，探测完成后默认一键创建名为「{targetApp.trim() || "目标应用"}」的专属智能连接分组。
              </p>
            </div>
          )}
        </div>

        {/* Two-Path Selector: 增量探测 vs 减量探测 */}
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text-primary)]">探测路径</span>
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
              <button
                type="button"
                disabled={status.active}
                onClick={() => {
                  if (selectedMode === "prune") setSelectedMode("incremental");
                }}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  !isPrunePath
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>增量探测（补漏加代理）</span>
              </button>
              <button
                type="button"
                disabled={status.active}
                onClick={() => setSelectedMode("prune")}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  isPrunePath
                    ? "bg-emerald-600 text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <span>减量探测（直连回迁）</span>
              </button>
            </div>
          </div>

          {!isPrunePath ? (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={status.active}
                onClick={() => setSelectedMode("incremental")}
                className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  selectedMode === "incremental"
                    ? "border-[var(--primary)] bg-[var(--primary-soft)]/50"
                    : "border-[var(--border-subtle)] bg-[var(--bg-app)]/60 hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    增量发现（基于当前智能连接 PAC）
                  </span>
                  <Badge tone="primary">推荐</Badge>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  保留当前已生效的智能连接规则，仅捕捉落入直连兜底的新域名，快速查漏补缺。
                </p>
              </button>

              <button
                type="button"
                disabled={status.active}
                onClick={() => setSelectedMode("full_direct")}
                className={`cursor-pointer rounded-xl border p-3.5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
                  selectedMode === "full_direct"
                    ? "border-[var(--warning)] bg-[var(--warning-soft)]/50"
                    : "border-[var(--border-subtle)] bg-[var(--bg-app)]/60 hover:border-[var(--border-strong)]"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    全量发现（纯 Direct 隔离观察）
                  </span>
                  <Badge tone="warning">全量排查</Badge>
                </div>
                <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                  临时绕过现有规则以纯直连观察目标应用全部请求，适合全新应用的完整域名梳理。
                </p>
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/5 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  减量探测（规则瘦身 · 直连回迁）
                </span>
                <Badge tone="success">优化直连体验</Badge>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                自动对现有代理规则（尤其是 IP 地址与历史域名）及当前走代理的活跃连接重新进行直连可达性探测；筛选出如今已可直接连通的目标，支持一键移出/禁用代理规则并回归直连。
              </p>
            </div>
          )}
        </div>
      </section>

      {/* Compact Zero-Scroll Whitebox Radar Summary + Monitor-Overlay Launcher */}
      {telemetry && (status.active || telemetry.events.length > 0) && (() => {
        const isTelemetryPrune = telemetry.mode === "prune";
        const recommendedList = telemetry.events.filter((e) =>
          isTelemetryPrune
            ? e.direct_status === "reachable"
            : (e.direct_status === "timeout" ||
                e.direct_status === "reset" ||
                e.direct_status === "tls_error" ||
                e.direct_status === "dns_error") &&
              e.proxy_status === "reachable",
        );
        return (
          <section className="relative shrink-0 overflow-hidden rounded-xl border border-sky-400/35 bg-[#121c2e] px-4 py-3 text-slate-100 shadow-[0_8px_24px_rgba(2,6,23,0.22)]">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                <span className="relative flex h-3 w-3 shrink-0">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
                  <span className="relative inline-flex h-3 w-3 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
                </span>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold tracking-wider text-sky-200">
                      WHITEBOX TELEMETRY RADAR
                    </span>
                    <span className="rounded border border-slate-500/50 bg-[#1b2a44] px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                      {isTelemetryPrune
                        ? `RULES ${telemetry.source_counts.rules ?? 0} · MIHOMO ${telemetry.source_counts.mihomo}`
                        : `OBS ${telemetry.source_counts.observer} · MIHOMO ${telemetry.source_counts.mihomo} · SOCK ${telemetry.source_counts.socket}`}
                    </span>
                  </div>
                  <p className="mt-1 font-mono text-[11px] text-slate-300">
                    已捕获 <strong className="text-white">{telemetry.events.length}</strong> 条 ·
                    {isTelemetryPrune ? "建议直连 " : "建议代理 "}
                    <strong className={isTelemetryPrune ? "text-sky-300" : "text-amber-300"}>
                      {recommendedList.length}
                    </strong>{" "}
                    条
                    {recommendedList.length > 0 && (
                      <>
                        {" "}
                        · 最新：
                        <span className={isTelemetryPrune ? "text-sky-200" : "text-amber-200"}>
                          {recommendedList
                            .slice(0, 3)
                            .map((r) => r.host)
                            .join(" / ")}
                        </span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => void openDiscoveryRadarWindow()}
                className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-sky-400/50 bg-sky-500/20 px-4 py-2 font-mono text-xs font-semibold text-sky-100 shadow-[0_0_16px_rgba(56,189,248,0.2)] transition-colors hover:bg-sky-500/30"
              >
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>打开全屏白盒探测台</span>
              </button>
            </div>
          </section>
        );
      })()}

      {/* Shared Reusable Results & Multi-Batch Commit Table right inside DiscoveryPage */}
      {telemetry && telemetry.events.length > 0 && (
        <section className="surface-card flex min-h-0 flex-1 flex-col rounded-xl p-3.5">
          <DiscoveryResultTable
            variant="page"
            mode={telemetry.mode}
            events={telemetry.events}
            targetApp={telemetry.target_app}
            groups={snapshot.groups}
            targetOptions={targetOptions}
            defaultNewGroupName={lastSessionTargetApp}
            onApplySuggestions={onApplySuggestions}
            onPruneRules={onPruneRules}
          />
        </section>
      )}

      {/* Probe Results Section (only when no live telemetry table is displayed) */}
      {probeResult && !(telemetry && telemetry.events.length > 0) && (
        <section className="surface-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.5} />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  探测建议清单（捕获 {probeResult.captured_count} 项）
                </h3>
                {lastSessionTargetApp && (
                  <Badge tone="primary">已限定应用：{lastSessionTargetApp}</Badge>
                )}
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                已自动勾选「直连异常但代理可通」的推荐域名，支持按同主域一键归并通配符。
              </p>
            </div>

            {probeResult.wildcard_suggestions.length > 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5">
                <GitMerge className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.5} />
                <span className="text-xs text-[var(--text-primary)]">同主域通配符归并</span>
                <Switch
                  size="sm"
                  checked={wildcardMerge}
                  onChange={setWildcardMerge}
                  ariaLabel="启用同主域通配符归并"
                />
              </div>
            )}
          </div>

          {/* Wildcard preview chips */}
          {wildcardMerge && probeResult.wildcard_suggestions.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--primary-soft)]/35 px-4 py-2 text-[11px]">
              <span className="font-medium text-[var(--primary)]">归并预览：</span>
              {probeResult.wildcard_suggestions.map((wc) => (
                <Badge key={wc.base_domain} tone="primary">
                  {wc.suggested_pattern.startsWith("*.")
                    ? wc.suggested_pattern
                    : `*.${wc.suggested_pattern}`}
                  （合并 {wc.matched_domains.length} 个子域）
                </Badge>
              ))}
            </div>
          )}

          {/* Suggestions List */}
          <div className="divide-y divide-[var(--border-subtle)]">
            {probeResult.suggestions.map((item) => {
              const checked = effectiveSelection.has(item.host);
              return (
                <div
                  key={`${item.host}:${item.port}`}
                  onClick={() => toggleHost(item.host, checked)}
                  className="flex cursor-pointer flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-xs hover:bg-[var(--bg-hover)]"
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => {}}
                      className="h-3.5 w-3.5 rounded accent-[var(--primary)]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate font-mono font-medium text-[var(--text-primary)]">
                          {item.host}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)]">
                          :{item.port}
                        </span>
                        {item.process_name && (
                          <Badge tone="muted">{item.process_name}</Badge>
                        )}
                        {item.recommended && <Badge tone="success">建议加入</Badge>}
                        {item.already_in_rules && <Badge tone="primary">已在规则中</Badge>}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        命中 {item.hit_count} 次
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-app)] px-2 py-1">
                      {item.direct_ok ? (
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" strokeWidth={1.5} />
                      ) : (
                        <XCircle className="h-3 w-3 text-[var(--danger)]" strokeWidth={1.5} />
                      )}
                      <span className="text-[var(--text-secondary)]">
                        直连：{PROBE_STATUS_LABEL[item.direct_status]}
                        {item.direct_latency_ms != null ? ` ${item.direct_latency_ms}ms` : ""}
                      </span>
                    </span>

                    <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-app)] px-2 py-1">
                      {item.proxy_ok ? (
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" strokeWidth={1.5} />
                      ) : (
                        <XCircle className="h-3 w-3 text-[var(--danger)]" strokeWidth={1.5} />
                      )}
                      <span className="text-[var(--text-secondary)]">
                        代理：{PROBE_STATUS_LABEL[item.proxy_status]}
                        {item.proxy_latency_ms != null ? ` ${item.proxy_latency_ms}ms` : ""}
                      </span>
                    </span>
                  </div>
                </div>
              );
            })}

            {probeResult.suggestions.length === 0 && (
              <p className="py-8 text-center text-xs text-[var(--text-muted)]">
                本次探测未捕获到需要新增的域名。
              </p>
            )}
          </div>

          {/* Apply Bar */}
          {probeResult.suggestions.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={targetGroupMode}
                  onChange={(e) => setTargetGroupMode(e.target.value as "existing" | "new")}
                  className="app-input rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="new">
                    {lastSessionTargetApp ? `新建分组：${lastSessionTargetApp}` : "创建新分组"}
                  </option>
                  <option value="existing">写入已有分组</option>
                </select>

                {targetGroupMode === "existing" ? (
                  <select
                    value={targetGroupId || snapshot.groups[0]?.id || ""}
                    onChange={(e) => setTargetGroupId(e.target.value)}
                    className="app-input rounded-lg px-2.5 py-1.5 text-xs"
                  >
                    {snapshot.groups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder={lastSessionTargetApp || "输入新分组名称"}
                    className="app-input w-44 rounded-lg px-2.5 py-1.5 text-xs"
                  />
                )}

                <select
                  value={targetExitId}
                  onChange={(e) => setTargetExitId(e.target.value)}
                  className="app-input rounded-lg px-2.5 py-1.5 text-xs"
                >
                  <option value="">默认出口</option>
                  {targetOptions.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>

                <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)]">
                  <input
                    type="checkbox"
                    checked={asSuffix}
                    onChange={(e) => setAsSuffix(e.target.checked)}
                    className="accent-[var(--primary)]"
                  />
                  <span>以域名后缀匹配写入</span>
                </label>
              </div>

              <button
                type="button"
                disabled={busy || finalDomains.length === 0}
                onClick={handleApply}
                className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium"
              >
                <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>确认写入 ({finalDomains.length} 条)</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Safety reminder when no probe result or live telemetry yet */}
      {!probeResult && !status.active && !(telemetry && telemetry.events.length > 0) && (
        <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)]">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--success)]" strokeWidth={1.5} />
          <span>
            探测模式内置硬超时保护（当前默认 {snapshot.state.settings.discovery_timeout_secs} 秒），即使意外退出也会在重启时自动恢复系统代理快照。
          </span>
        </div>
      )}
    </div>
  );
}
