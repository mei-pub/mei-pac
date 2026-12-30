import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  Check,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { AppGroup, DiscoveryMode, LiveProbeEvent, ProbeStatus } from "../types/ipc";

export interface DiscoveryTargetOption {
  id: string;
  label: string;
}

export const DISCOVERY_STATUS_META: Record<
  ProbeStatus,
  { label: string; color: string; bg: string; isFail: boolean }
> = {
  pending: {
    label: "探测中",
    color: "#94a3b8",
    bg: "rgba(148,163,184,0.16)",
    isFail: false,
  },
  reachable: {
    label: "可通",
    color: "#38bdf8",
    bg: "rgba(56,189,248,0.16)",
    isFail: false,
  },
  timeout: {
    label: "超时",
    color: "#f59e0b",
    bg: "rgba(245,158,11,0.18)",
    isFail: true,
  },
  reset: {
    label: "重置",
    color: "#f59e0b",
    bg: "rgba(245,158,11,0.2)",
    isFail: true,
  },
  tls_error: {
    label: "TLS 阻断",
    color: "#f59e0b",
    bg: "rgba(245,158,11,0.22)",
    isFail: true,
  },
  dns_error: {
    label: "DNS 失败",
    color: "#e879f9",
    bg: "rgba(232,121,249,0.2)",
    isFail: true,
  },
};

export const DISCOVERY_SOURCE_BADGE: Record<
  string,
  { label: string; color: string; border: string }
> = {
  observer: { label: "OBS", color: "#38bdf8", border: "rgba(56,189,248,0.45)" },
  mihomo: { label: "MIHOMO", color: "#c4b5fd", border: "rgba(196,181,253,0.45)" },
  socket: { label: "SOCK", color: "#2dd4bf", border: "rgba(45,212,191,0.45)" },
  rules: { label: "RULES", color: "#34d399", border: "rgba(52,211,153,0.45)" },
};

export function isDiscoveryDirectBlocked(ev: LiveProbeEvent): boolean {
  return DISCOVERY_STATUS_META[ev.direct_status]?.isFail ?? false;
}

export function isDiscoveryRecommended(ev: LiveProbeEvent): boolean {
  return isDiscoveryDirectBlocked(ev) && ev.proxy_status === "reachable";
}

export function isDiscoveryPruneRecommended(ev: LiveProbeEvent): boolean {
  return ev.direct_status === "reachable";
}

export function formatDiscoveryProcessName(ev: LiveProbeEvent): string {
  if (ev.process_name && ev.process_name.trim()) return ev.process_name.trim();
  return "未识别进程（短连接）";
}

interface DiscoveryResultTableProps {
  variant?: "hud" | "page";
  mode?: DiscoveryMode;
  events: LiveProbeEvent[];
  targetApp?: string | null;
  selectedProcess?: string | null;
  onClearProcessFilter?: () => void;
  groups: AppGroup[];
  targetOptions: DiscoveryTargetOption[];
  defaultNewGroupName?: string | null;
  onApplySuggestions: (params: {
    groupId: string;
    newGroupName: string | null;
    targetId: string | null;
    domains: string[];
    asSuffix: boolean;
  }) => Promise<void>;
  onPruneRules?: (domains: string[]) => Promise<void>;
  maxHeightClass?: string;
}

export function DiscoveryResultTable({
  variant = "hud",
  mode = "incremental",
  events,
  targetApp,
  selectedProcess = null,
  onClearProcessFilter,
  groups,
  targetOptions,
  defaultNewGroupName,
  onApplySuggestions,
  onPruneRules,
  maxHeightClass,
}: DiscoveryResultTableProps) {
  const isHud = variant === "hud";
  const isPrune = mode === "prune";
  const [filterMode, setFilterMode] = useState<"recommended" | "blocked" | "all">("recommended");
  const [showUnmatched, setShowUnmatched] = useState(false);
  const [search, setSearch] = useState("");

  // Multi-select & multi-batch commit state
  const [selectedHosts, setSelectedHosts] = useState<Set<string>>(() => new Set());
  const [submittedHosts, setSubmittedHosts] = useState<Set<string>>(() => new Set());

  // Reset transient selection state when switching between Incremental and Prune modes
  useEffect(() => {
    setSelectedHosts(new Set());
    setSubmittedHosts(new Set());
    setFilterMode("recommended");
  }, [mode]);
  const [commitGroupId, setCommitGroupId] = useState<string>(groups[0]?.id ?? "__new__");
  const [commitNewGroupName, setCommitNewGroupName] = useState<string>(
    defaultNewGroupName || "自动探测分组",
  );
  const [commitTargetId, setCommitTargetId] = useState<string>("");
  const [commitAsSuffix, setCommitAsSuffix] = useState<boolean>(true);
  const [committing, setCommitting] = useState<boolean>(false);

  const visibleBase = useMemo(() => {
    if (!targetApp || showUnmatched) return events;
    return events.filter((e) => e.matched_target_app);
  }, [events, targetApp, showUnmatched]);

  const counts = useMemo(() => {
    let blocked = 0;
    let recommended = 0;
    for (const ev of visibleBase) {
      if (isDiscoveryDirectBlocked(ev)) blocked += 1;
      if (isPrune ? isDiscoveryPruneRecommended(ev) : isDiscoveryRecommended(ev)) {
        recommended += 1;
      }
    }
    return {
      total: visibleBase.length,
      blocked,
      recommended,
      unmatchedHidden: events.length - visibleBase.length,
    };
  }, [visibleBase, events.length, isPrune]);

  const filteredEvents = useMemo(() => {
    const q = search.trim().toLowerCase();
    return visibleBase.filter((ev) => {
      if (selectedProcess && formatDiscoveryProcessName(ev) !== selectedProcess) {
        return false;
      }
      if (filterMode === "blocked" && !isDiscoveryDirectBlocked(ev)) return false;
      if (filterMode === "recommended") {
        if (isPrune ? !isDiscoveryPruneRecommended(ev) : !isDiscoveryRecommended(ev)) {
          return false;
        }
      }
      if (q) {
        const hay = `${ev.host} ${ev.resolved_ip ?? ""} ${ev.process_name ?? ""} ${ev.parent_process ?? ""} ${ev.protocol} ${ev.note ?? ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [visibleBase, selectedProcess, filterMode, search, isPrune]);

  const toggleHostSelection = (host: string) => {
    setSelectedHosts((prev) => {
      const next = new Set(prev);
      if (next.has(host)) next.delete(host);
      else next.add(host);
      return next;
    });
  };

  const allFilteredSelected =
    filteredEvents.length > 0 && filteredEvents.every((ev) => selectedHosts.has(ev.host));

  const toggleSelectAllFiltered = () => {
    setSelectedHosts((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const ev of filteredEvents) next.delete(ev.host);
      } else {
        for (const ev of filteredEvents) next.add(ev.host);
      }
      return next;
    });
  };

  const selectAllRecommended = () => {
    const next = new Set(selectedHosts);
    for (const ev of visibleBase) {
      const ok = isPrune ? isDiscoveryPruneRecommended(ev) : isDiscoveryRecommended(ev);
      if (ok && !submittedHosts.has(ev.host)) {
        next.add(ev.host);
      }
    }
    setSelectedHosts(next);
  };

  const handleBatchCommit = async () => {
    const domains = Array.from(selectedHosts);
    if (domains.length === 0 || committing) return;
    setCommitting(true);
    try {
      if (isPrune) {
        if (onPruneRules) {
          await onPruneRules(domains);
        }
      } else {
        const isNew = commitGroupId === "__new__" || !groups.some((g) => g.id === commitGroupId);
        await onApplySuggestions({
          groupId: isNew ? "" : commitGroupId,
          newGroupName: isNew ? commitNewGroupName.trim() || "自动探测分组" : null,
          targetId: commitTargetId || null,
          domains,
          asSuffix: commitAsSuffix,
        });
      }
      setSubmittedHosts((prev) => {
        const next = new Set(prev);
        for (const d of domains) next.add(d);
        return next;
      });
      setSelectedHosts(new Set());
    } finally {
      setCommitting(false);
    }
  };

  const tableContainerCls = isHud
    ? `overflow-auto rounded-xl border border-slate-600/50 bg-[#162236] ${maxHeightClass ?? "min-h-0 flex-1"}`
    : `overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] ${maxHeightClass ?? "min-h-0 flex-1"}`;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      {/* Filter Tabs & Search Row */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              {
                id: "recommended",
                label: isPrune
                  ? `建议直连 (${counts.recommended})`
                  : `建议代理 (${counts.recommended})`,
              },
              {
                id: "blocked",
                label: isPrune ? `仍需代理 (${counts.blocked})` : `直连受阻 (${counts.blocked})`,
              },
              { id: "all", label: `全部 (${counts.total})` },
            ] as const
          ).map((tab) => {
            const active = filterMode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterMode(tab.id)}
                className={`cursor-pointer rounded-md px-2.5 py-1 font-mono text-[11px] transition-colors ${
                  active
                    ? isHud
                      ? isPrune
                        ? "bg-sky-500/25 text-sky-100 ring-1 ring-sky-400/70"
                        : "bg-amber-500/25 text-amber-100 ring-1 ring-amber-400/70"
                      : "bg-[var(--primary)] text-white"
                    : isHud
                      ? "bg-[#1b2a44] text-slate-300 hover:text-white"
                      : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                {tab.label}
              </button>
            );
          })}

          {counts.recommended > 0 && (
            <button
              type="button"
              onClick={selectAllRecommended}
              className={`cursor-pointer rounded-md px-2 py-1 font-mono text-[10.5px] transition-colors ${
                isHud
                  ? isPrune
                    ? "border border-sky-400/50 bg-sky-500/15 text-sky-200 hover:bg-sky-500/25"
                    : "border border-amber-400/50 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25"
                  : isPrune
                    ? "border border-sky-500/40 bg-sky-500/10 text-sky-700 hover:bg-sky-500/20 dark:text-sky-300"
                    : "border border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300"
              }`}
            >
              {isPrune ? "一键全选建议直连" : "一键全选建议代理"}
            </button>
          )}

          {selectedProcess && onClearProcessFilter && (
            <button
              type="button"
              onClick={onClearProcessFilter}
              className="cursor-pointer rounded-md border border-cyan-500/40 bg-cyan-500/15 px-2 py-1 font-mono text-[10.5px] text-cyan-300 hover:bg-cyan-500/25"
            >
              进程: {selectedProcess} ×
            </button>
          )}

          {targetApp && counts.unmatchedHidden > 0 && (
            <button
              type="button"
              onClick={() => setShowUnmatched((v) => !v)}
              className={`inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 font-mono text-[10px] ${
                isHud
                  ? "border border-slate-700 bg-slate-900/80 text-slate-300 hover:border-cyan-500/40"
                  : "border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
              }`}
            >
              {showUnmatched ? (
                <EyeOff className="h-3 w-3" strokeWidth={1.75} />
              ) : (
                <Eye className="h-3 w-3" strokeWidth={1.75} />
              )}
              <span>
                {showUnmatched ? "隐藏其他进程" : `显示其他进程 (+${counts.unmatchedHidden})`}
              </span>
            </button>
          )}
        </div>

        <div className="relative w-52">
          <Search
            className={`pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 ${
              isHud ? "text-slate-500" : "text-[var(--text-muted)]"
            }`}
            strokeWidth={1.75}
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选域名 / IP / 进程..."
            className={
              isHud
                ? "w-full rounded-lg border border-slate-600/70 bg-[#1b2a44] py-1 pr-2.5 pl-8 font-mono text-[11px] text-slate-100 placeholder:text-slate-400 focus:border-sky-400 focus:outline-none"
                : "app-input w-full rounded-lg py-1 pr-2.5 pl-8 font-mono text-[11px]"
            }
          />
        </div>
      </div>

      {/* Multi-batch Strategy Commit / Prune Action Bar */}
      {(selectedHosts.size > 0 || filterMode === "recommended") && (
        <div
          className={`flex shrink-0 flex-wrap items-center gap-2 rounded-xl px-3 py-2 text-[11px] ${
            isHud
              ? isPrune
                ? "border border-sky-400/40 bg-[#1a2942] text-slate-100"
                : "border border-amber-400/40 bg-[#1a2942] text-slate-100"
              : "border border-[var(--border-subtle)] bg-[var(--bg-app)]/80 text-[var(--text-primary)]"
          }`}
        >
          <span
            className={`font-mono font-semibold ${
              isHud ? (isPrune ? "text-sky-300" : "text-amber-300") : "text-[var(--primary)]"
            }`}
          >
            已选 {selectedHosts.size} 项
          </span>

          {isPrune ? (
            <span className={isHud ? "text-slate-300" : "text-[var(--text-secondary)]"}>
              选中的域名 / IP 已可直接连通，提交后将从对应代理规则中移出或禁用并回归直连。
            </span>
          ) : (
            <>
              <select
                value={commitGroupId}
                onChange={(e) => setCommitGroupId(e.target.value)}
                className={
                  isHud
                    ? "rounded-md border border-slate-600 bg-[#142033] px-2 py-1 text-[11px] text-slate-100 focus:border-sky-400 focus:outline-none"
                    : "app-input rounded-md px-2 py-1 text-[11px]"
                }
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    分组: {g.name}
                  </option>
                ))}
                <option value="__new__">+ 新建分组...</option>
              </select>

              {commitGroupId === "__new__" && (
                <input
                  type="text"
                  value={commitNewGroupName}
                  onChange={(e) => setCommitNewGroupName(e.target.value)}
                  placeholder="输入新分组名称"
                  className={
                    isHud
                      ? "w-32 rounded-md border border-slate-600 bg-[#142033] px-2 py-1 text-[11px] text-slate-100 focus:border-sky-400 focus:outline-none"
                      : "app-input w-32 rounded-md px-2 py-1 text-[11px]"
                  }
                />
              )}

              <select
                value={commitTargetId}
                onChange={(e) => setCommitTargetId(e.target.value)}
                className={
                  isHud
                    ? "rounded-md border border-slate-600 bg-[#142033] px-2 py-1 text-[11px] text-slate-100 focus:border-sky-400 focus:outline-none"
                    : "app-input rounded-md px-2 py-1 text-[11px]"
                }
              >
                <option value="">默认策略通道</option>
                {targetOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>

              <label
                className={`inline-flex cursor-pointer items-center gap-1.5 ${
                  isHud ? "text-slate-200" : "text-[var(--text-secondary)]"
                }`}
              >
                <input
                  type="checkbox"
                  checked={commitAsSuffix}
                  onChange={(e) => setCommitAsSuffix(e.target.checked)}
                  className="accent-amber-400"
                />
                <span>按后缀 (*.域名)</span>
              </label>
            </>
          )}

          <div className="ml-auto flex items-center gap-2">
            {selectedHosts.size > 0 && (
              <button
                type="button"
                onClick={() => setSelectedHosts(new Set())}
                className={`cursor-pointer rounded-md px-2 py-1 ${
                  isHud
                    ? "text-slate-300 hover:text-white"
                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                清空勾选
              </button>
            )}
            <button
              type="button"
              disabled={selectedHosts.size === 0 || committing}
              onClick={() => void handleBatchCommit()}
              className={
                isHud
                  ? isPrune
                    ? "inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-500 px-3 py-1 font-semibold text-slate-950 hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-45"
                    : "inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-amber-400 px-3 py-1 font-semibold text-slate-950 hover:bg-amber-300 disabled:cursor-not-allowed disabled:opacity-45"
                  : "btn-primary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1 font-medium disabled:cursor-not-allowed disabled:opacity-45"
              }
            >
              {isPrune ? (
                <Trash2 className="h-3 w-3" strokeWidth={2} />
              ) : (
                <Send className="h-3 w-3" strokeWidth={2} />
              )}
              <span>
                {committing
                  ? "提交中..."
                  : isPrune
                    ? `移出代理规则 · 回归直连 (${selectedHosts.size})`
                    : `提交选中策略 (${selectedHosts.size})`}
              </span>
            </button>
          </div>
        </div>
      )}

      {/* Telemetry Results Table */}
      <div className={tableContainerCls}>
        <table className="w-full text-left font-mono text-[11px]">
          <thead
            className={`sticky top-0 text-[10px] uppercase ${
              isHud
                ? "bg-[#1d2c47] text-slate-300"
                : "bg-[var(--bg-muted)] text-[var(--text-muted)]"
            }`}
          >
            <tr className={isHud ? "border-b border-slate-600/60" : "border-b border-[var(--border-subtle)]"}>
              <th className="w-8 px-2.5 py-2">
                <input
                  type="checkbox"
                  checked={allFilteredSelected}
                  onChange={toggleSelectAllFiltered}
                  aria-label="全选当前列表"
                  className="cursor-pointer accent-amber-400"
                />
              </th>
              <th className="px-2 py-2">来源</th>
              <th className="px-2 py-2">进程 / 父进程</th>
              <th className="px-2 py-2">目标域名 & IP</th>
              <th className="px-2 py-2">协议</th>
              <th className="px-2 py-2">直连 (TCP+TLS)</th>
              <th className="px-2 py-2">代理探针</th>
              <th className="px-2 py-2">诊断说明</th>
            </tr>
          </thead>
          <tbody
            className={
              isHud
                ? "divide-y divide-slate-800/70"
                : "divide-y divide-[var(--border-subtle)]"
            }
          >
            {filteredEvents.length === 0 ? (
              <tr>
                <td
                  colSpan={8}
                  className={`px-3 py-6 text-center ${
                    isHud ? "text-slate-500" : "text-[var(--text-muted)]"
                  }`}
                >
                  暂无匹配的探测记录
                </td>
              </tr>
            ) : (
              filteredEvents.map((ev) => {
                const src = DISCOVERY_SOURCE_BADGE[ev.source] ?? DISCOVERY_SOURCE_BADGE.observer;
                const dMeta = DISCOVERY_STATUS_META[ev.direct_status] ?? DISCOVERY_STATUS_META.pending;
                const pMeta = DISCOVERY_STATUS_META[ev.proxy_status] ?? DISCOVERY_STATUS_META.pending;
                const checked = selectedHosts.has(ev.host);
                const wasSubmitted = submittedHosts.has(ev.host);

                return (
                  <tr
                    key={ev.id}
                    onClick={() => toggleHostSelection(ev.host)}
                    className={`cursor-pointer transition-colors ${
                      checked
                        ? isHud
                          ? isPrune
                            ? "bg-sky-500/15"
                            : "bg-amber-500/15"
                          : "bg-[var(--primary-soft)]"
                        : isHud
                          ? "hover:bg-[#1e2f4b]"
                          : "hover:bg-[var(--bg-hover)]"
                    }`}
                  >
                    <td className="px-2.5 py-2" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleHostSelection(ev.host)}
                        className="cursor-pointer accent-amber-400"
                      />
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span
                        className="rounded px-1.5 py-0.5 text-[9.5px] font-semibold"
                        style={{
                          color: src.color,
                          border: `1px solid ${src.border}`,
                          background: isHud ? "rgba(15,23,42,0.8)" : "transparent",
                        }}
                      >
                        {src.label}
                      </span>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <div
                        className={`flex items-center gap-1 ${
                          isHud ? "text-slate-200" : "text-[var(--text-primary)]"
                        }`}
                      >
                        <Cpu className="h-3 w-3 shrink-0 text-cyan-500" strokeWidth={1.75} />
                        <span>{formatDiscoveryProcessName(ev)}</span>
                      </div>
                      {ev.parent_process && (
                        <div
                          className={`text-[9.5px] ${
                            isHud ? "text-violet-300" : "text-[var(--text-muted)]"
                          }`}
                        >
                          ← {ev.parent_process}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2">
                      <div
                        className={`flex items-center gap-1.5 ${
                          isHud ? "text-slate-100" : "text-[var(--text-primary)]"
                        }`}
                      >
                        <Globe className="h-3 w-3 shrink-0 text-sky-500" strokeWidth={1.75} />
                        <span className="max-w-[200px] truncate" title={ev.host}>
                          {ev.host}
                        </span>
                        <span className={isHud ? "text-slate-500" : "text-[var(--text-muted)]"}>
                          :{ev.port}
                        </span>
                        {wasSubmitted && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-sky-500/20 px-1.5 py-0.5 text-[9px] text-sky-500 dark:text-sky-300">
                            <Check className="h-2.5 w-2.5" strokeWidth={2} />
                            已提交
                          </span>
                        )}
                      </div>
                      {ev.resolved_ip && ev.resolved_ip !== ev.host && (
                        <div
                          className={`text-[9.5px] ${
                            isHud ? "text-slate-400" : "text-[var(--text-muted)]"
                          }`}
                        >
                          {ev.resolved_ip}
                        </div>
                      )}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap text-sky-500 dark:text-sky-300">
                      {ev.protocol}
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                        style={{ color: dMeta.color, background: dMeta.bg }}
                      >
                        {dMeta.isFail ? (
                          <ShieldAlert className="h-3 w-3" strokeWidth={1.75} />
                        ) : (
                          <Activity className="h-3 w-3" strokeWidth={1.75} />
                        )}
                        <span>
                          {dMeta.label}
                          {ev.direct_latency_ms != null ? ` ${ev.direct_latency_ms}ms` : ""}
                        </span>
                      </span>
                    </td>
                    <td className="px-2 py-2 whitespace-nowrap">
                      <span
                        className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px]"
                        style={{ color: pMeta.color, background: pMeta.bg }}
                      >
                        <ShieldCheck className="h-3 w-3" strokeWidth={1.75} />
                        <span>
                          {pMeta.label}
                          {ev.proxy_latency_ms != null ? ` ${ev.proxy_latency_ms}ms` : ""}
                        </span>
                      </span>
                    </td>
                    <td
                      className={`max-w-[180px] truncate px-2 py-2 text-[10px] ${
                        isHud ? "text-slate-400" : "text-[var(--text-muted)]"
                      }`}
                    >
                      {isPrune &&
                      ev.direct_latency_ms != null &&
                      ev.proxy_latency_ms != null &&
                      ev.proxy_latency_ms > ev.direct_latency_ms ? (
                        <span className="text-emerald-400">
                          直连更快 -{ev.proxy_latency_ms - ev.direct_latency_ms}ms
                        </span>
                      ) : (
                        ev.note ||
                        (ev.phase === "probing" ? "正在并发探测..." : `命中 ×${ev.hit_count}`)
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
