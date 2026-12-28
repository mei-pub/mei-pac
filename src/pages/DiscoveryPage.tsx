import { useMemo, useState } from "react";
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
} from "lucide-react";
import type {
  AppStateSnapshot,
  DiscoveryMode,
  DiscoveryProbeResult,
  ProbeStatus,
} from "../types/ipc";
import { RadarIllustration } from "../components/BrandLogo";
import { Badge, Switch } from "../components/UiPrimitives";

interface DiscoveryPageProps {
  hasEmbeddedCore: boolean;
  snapshot: AppStateSnapshot;
  probeResult: DiscoveryProbeResult | null;
  onStartDiscovery: (mode: DiscoveryMode, timeoutSecs?: number | null) => Promise<void>;
  onStopAndProbe: () => Promise<void>;
  onApplySuggestions: (params: {
    groupId: string;
    newGroupName: string | null;
    targetId: string | null;
    domains: string[];
    asSuffix: boolean;
  }) => Promise<void>;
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
  onStartDiscovery,
  onStopAndProbe,
  onApplySuggestions,
}: DiscoveryPageProps) {
  const status = snapshot.discovery_status;
  const [selectedMode, setSelectedMode] = useState<DiscoveryMode>(status.mode || "incremental");
  const [busy, setBusy] = useState(false);

  // Selection & merge controls for probe result
  const [selectedHosts, setSelectedHosts] = useState<Record<string, boolean>>({});
  const [wildcardMerge, setWildcardMerge] = useState(true);
  const [asSuffix, setAsSuffix] = useState(true);
  const [targetGroupMode, setTargetGroupMode] = useState<"existing" | "new">("existing");
  const [targetGroupId, setTargetGroupId] = useState<string>(snapshot.groups[0]?.id ?? "");
  const [newGroupName, setNewGroupName] = useState("");
  const [targetExitId, setTargetExitId] = useState<string>("");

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

  const handleStart = async () => {
    setBusy(true);
    try {
      setSelectedHosts({});
      await onStartDiscovery(selectedMode, snapshot.state.settings.discovery_timeout_secs);
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    try {
      setSelectedHosts({});
      await onStopAndProbe();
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
        newGroupName: targetGroupMode === "new" ? newGroupName.trim() || "自动探测分组" : null,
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
    <div className="animate-fade-slide space-y-5">
      {/* Mode Selector + Radar Control Card */}
      <section className="surface-card rounded-xl p-5">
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
                    <Clock className="h-3 w-3" strokeWidth={1.75} />
                    录制中 · 剩余 {formatCountdown(status.remaining_secs)}
                  </Badge>
                ) : (
                  <Badge tone="muted">待命</Badge>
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
                    当前模式：{status.mode === "incremental" ? "增量发现" : "全量发现"}
                  </span>
                </div>
              )}
            </div>
          </div>

          <div className="flex w-full shrink-0 items-center gap-2 md:w-auto">
            {!status.active ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleStart}
                className="btn-primary flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium md:w-auto"
              >
                <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{busy ? "启动中..." : "开始探测"}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={handleStop}
                className="flex w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg bg-[var(--warning)] px-4 py-2 text-xs font-medium text-white hover:opacity-95 disabled:opacity-50 md:w-auto"
              >
                <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{busy ? "正在并发探测..." : "停止并批量探测"}</span>
              </button>
            )}
          </div>
        </div>

        {/* Mode Radio Cards */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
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
      </section>

      {/* Probe Results Section */}
      {probeResult && (
        <section className="surface-card overflow-hidden rounded-xl">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
            <div>
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  探测建议清单（捕获 {probeResult.captured_count} 项）
                </h3>
              </div>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                已自动勾选「直连异常但代理可通」的推荐域名，支持按同主域一键归并通配符。
              </p>
            </div>

            {probeResult.wildcard_suggestions.length > 0 && (
              <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-1.5">
                <GitMerge className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.75} />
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
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" strokeWidth={1.75} />
                      ) : (
                        <XCircle className="h-3 w-3 text-[var(--danger)]" strokeWidth={1.75} />
                      )}
                      <span className="text-[var(--text-secondary)]">
                        直连：{PROBE_STATUS_LABEL[item.direct_status]}
                        {item.direct_latency_ms != null ? ` ${item.direct_latency_ms}ms` : ""}
                      </span>
                    </span>

                    <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-app)] px-2 py-1">
                      {item.proxy_ok ? (
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" strokeWidth={1.75} />
                      ) : (
                        <XCircle className="h-3 w-3 text-[var(--danger)]" strokeWidth={1.75} />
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
                  <option value="existing">写入已有分组</option>
                  <option value="new">创建新分组</option>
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
                    placeholder="输入新分组名称"
                    className="app-input w-40 rounded-lg px-2.5 py-1.5 text-xs"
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
                <CheckSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>确认写入 ({finalDomains.length} 条)</span>
              </button>
            </div>
          )}
        </section>
      )}

      {/* Safety reminder when no probe result yet */}
      {!probeResult && !status.active && (
        <div className="flex items-center gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)]">
          <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
          <span>
            探测模式内置硬超时保护（当前默认 {snapshot.state.settings.discovery_timeout_secs} 秒），即使意外退出也会在重启时自动恢复系统代理快照。
          </span>
        </div>
      )}
    </div>
  );
}
