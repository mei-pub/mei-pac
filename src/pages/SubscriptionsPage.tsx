import { Fragment, useMemo, useState } from "react";
import {
  Plus,
  FileUp,
  RefreshCw,
  Trash2,
  Search,
  Gauge,
  Edit3,
  Layers,
  Copy,
  Check,
  Settings2,
  ChevronDown,
  ChevronRight,
  Clock,
  ArrowUpDown,
} from "lucide-react";
import type { SubscriptionSummaryWithRaw, UnifiedNodeInfo } from "../types/ipc";
import { Badge, Modal, Switch, computeQuotaStats, delayTone } from "../components/UiPrimitives";

type NodeSortMode = "default" | "delay_asc" | "name_asc";

interface SubscriptionsPageProps {
  subscriptions: SubscriptionSummaryWithRaw[];
  nodes: UnifiedNodeInfo[];
  onAddSubUrl: (name: string, url: string) => Promise<void>;
  onImportYaml: (name: string, yaml: string, manualQuotaGb: number | null) => Promise<void>;
  onRefreshSub: (subId: string) => Promise<void>;
  onRefreshAllSubs: () => Promise<void>;
  onUpdateSubMeta: (params: {
    subId: string;
    name: string;
    url: string | null;
    enabled: boolean;
    updateIntervalMins: number | null;
  }) => Promise<void>;
  onDeleteSub: (subId: string) => Promise<void>;
  onSetManualQuota: (subId: string, manualQuotaGb: number | null) => Promise<void>;
  onTestAllNodesDelay: () => Promise<void>;
  onTestSingleNodeDelay: (namespacedName: string) => Promise<number | null>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

const INTERVAL_OPTIONS: { label: string; value: string }[] = [
  { label: "仅手动更新", value: "" },
  { label: "每 6 小时", value: "360" },
  { label: "每 12 小时", value: "720" },
  { label: "每 24 小时", value: "1440" },
];

function formatIntervalBadge(mins?: number | null): string | null {
  if (!mins || mins <= 0) return null;
  if (mins % 60 === 0) return `每 ${mins / 60}h`;
  return `每 ${mins}m`;
}

export function SubscriptionsPage({
  subscriptions,
  nodes,
  onAddSubUrl,
  onImportYaml,
  onRefreshSub,
  onRefreshAllSubs,
  onUpdateSubMeta,
  onDeleteSub,
  onSetManualQuota,
  onTestAllNodesDelay,
  onTestSingleNodeDelay,
  onNotify,
}: SubscriptionsPageProps) {
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [subName, setSubName] = useState("");
  const [subUrl, setSubUrl] = useState("");

  const [yamlModalOpen, setYamlModalOpen] = useState(false);
  const [yamlName, setYamlName] = useState("");
  const [yamlContent, setYamlContent] = useState("");
  const [yamlQuota, setYamlQuota] = useState("");

  const [quotaModalSub, setQuotaModalSub] = useState<SubscriptionSummaryWithRaw | null>(null);
  const [quotaInput, setQuotaInput] = useState("");

  const [editModalSub, setEditModalSub] = useState<SubscriptionSummaryWithRaw | null>(null);
  const [editName, setEditName] = useState("");
  const [editUrl, setEditUrl] = useState("");
  const [editEnabled, setEditEnabled] = useState(true);
  const [editInterval, setEditInterval] = useState("");

  const [nodeSearch, setNodeSearch] = useState("");
  const [filterSubId, setFilterSubId] = useState<string>("all");
  const [filterProto, setFilterProto] = useState<string>("all");
  const [sortMode, setSortMode] = useState<NodeSortMode>("default");
  const [hideUntested, setHideUntested] = useState(false);
  const [expandedNode, setExpandedNode] = useState<string | null>(null);

  const [busySubId, setBusySubId] = useState<string | null>(null);
  const [refreshingAll, setRefreshingAll] = useState(false);
  const [copiedSubId, setCopiedSubId] = useState<string | null>(null);
  const [testingAll, setTestingAll] = useState(false);
  const [testedAllOnce, setTestedAllOnce] = useState(false);
  const [testingNode, setTestingNode] = useState<string | null>(null);
  const [timedOutNodes, setTimedOutNodes] = useState<Record<string, boolean>>({});
  const [submitting, setSubmitting] = useState(false);

  const hasRemoteSubs = useMemo(
    () => subscriptions.some((s) => s.enabled && Boolean(s.url)),
    [subscriptions],
  );

  const availableProtos = useMemo(() => {
    const set = new Set<string>();
    for (const n of nodes) {
      const p = n.node_type.trim().toLowerCase();
      if (p) set.add(p);
    }
    return Array.from(set).sort();
  }, [nodes]);

  const filteredNodes = useMemo(() => {
    const q = nodeSearch.trim().toLowerCase();
    const list = nodes.filter((n) => {
      if (filterSubId !== "all" && n.subscription_id !== filterSubId) return false;
      if (filterProto !== "all" && n.node_type.toLowerCase() !== filterProto) return false;
      if (hideUntested && (n.delay_ms == null || n.delay_ms <= 0)) return false;
      if (!q) return true;
      return (
        n.original_name.toLowerCase().includes(q) ||
        n.subscription_name.toLowerCase().includes(q) ||
        n.node_type.toLowerCase().includes(q) ||
        (n.server ?? "").toLowerCase().includes(q)
      );
    });

    if (sortMode === "delay_asc") {
      return [...list].sort((a, b) => {
        const da = a.delay_ms != null && a.delay_ms > 0 ? a.delay_ms : Number.MAX_SAFE_INTEGER;
        const db = b.delay_ms != null && b.delay_ms > 0 ? b.delay_ms : Number.MAX_SAFE_INTEGER;
        if (da !== db) return da - db;
        return a.original_name.localeCompare(b.original_name);
      });
    }
    if (sortMode === "name_asc") {
      return [...list].sort((a, b) => a.original_name.localeCompare(b.original_name));
    }
    return list;
  }, [nodes, filterSubId, filterProto, hideUntested, nodeSearch, sortMode]);

  const handleAddUrl = async () => {
    if (!subName.trim() || !subUrl.trim()) return;
    setSubmitting(true);
    try {
      await onAddSubUrl(subName.trim(), subUrl.trim());
      setSubName("");
      setSubUrl("");
      setUrlModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleImportYaml = async () => {
    if (!yamlName.trim() || !yamlContent.trim()) return;
    setSubmitting(true);
    try {
      const parsedQuota = yamlQuota.trim() ? Number(yamlQuota) : null;
      await onImportYaml(
        yamlName.trim(),
        yamlContent,
        parsedQuota != null && Number.isFinite(parsedQuota) ? parsedQuota : null,
      );
      setYamlName("");
      setYamlContent("");
      setYamlQuota("");
      setYamlModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveQuota = async () => {
    if (!quotaModalSub) return;
    setSubmitting(true);
    try {
      const val = quotaInput.trim() ? Number(quotaInput) : null;
      await onSetManualQuota(
        quotaModalSub.id,
        val != null && Number.isFinite(val) ? Math.max(0, val) : null,
      );
      setQuotaModalSub(null);
    } finally {
      setSubmitting(false);
    }
  };

  const openEditModal = (sub: SubscriptionSummaryWithRaw) => {
    setEditModalSub(sub);
    setEditName(sub.name);
    setEditUrl(sub.url ?? "");
    setEditEnabled(sub.enabled);
    setEditInterval(sub.update_interval_mins ? String(sub.update_interval_mins) : "");
  };

  const handleSaveEdit = async () => {
    if (!editModalSub || !editName.trim()) return;
    setSubmitting(true);
    try {
      const parsedMins = editInterval.trim() ? Number.parseInt(editInterval, 10) : null;
      await onUpdateSubMeta({
        subId: editModalSub.id,
        name: editName.trim(),
        url: editUrl.trim() ? editUrl.trim() : null,
        enabled: editEnabled,
        updateIntervalMins: parsedMins && Number.isFinite(parsedMins) ? parsedMins : null,
      });
      setEditModalSub(null);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyUrl = (sub: SubscriptionSummaryWithRaw) => {
    if (!sub.url) return;
    navigator.clipboard?.writeText(sub.url).catch(() => {});
    setCopiedSubId(sub.id);
    onNotify("success", `已复制「${sub.name}」订阅链接`);
    window.setTimeout(() => {
      setCopiedSubId((prev) => (prev === sub.id ? null : prev));
    }, 1500);
  };

  return (
    <div className="animate-fade-slide space-y-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            多订阅管理与统一节点池
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            支持多 Clash YAML 订阅（含 proxies 与 proxy-providers），节点自动按订阅命名空间隔离。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={refreshingAll || !hasRemoteSubs}
            onClick={async () => {
              setRefreshingAll(true);
              try {
                await onRefreshAllSubs();
              } finally {
                setRefreshingAll(false);
              }
            }}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshingAll ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            <span>{refreshingAll ? "更新中..." : "全部更新"}</span>
          </button>
          <button
            type="button"
            disabled={testingAll || nodes.length === 0}
            onClick={async () => {
              setTestingAll(true);
              try {
                await onTestAllNodesDelay();
                setTestedAllOnce(true);
                setTimedOutNodes({});
              } finally {
                setTestingAll(false);
              }
            }}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Gauge className={`h-3.5 w-3.5 ${testingAll ? "animate-spin" : ""}`} strokeWidth={1.75} />
            <span>{testingAll ? "测速中..." : "全部测速"}</span>
          </button>
          <button
            type="button"
            onClick={() => setYamlModalOpen(true)}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <FileUp className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>导入本地 YAML</span>
          </button>
          <button
            type="button"
            onClick={() => setUrlModalOpen(true)}
            className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>添加订阅链接</span>
          </button>
        </div>
      </div>

      {/* Subscription Cards */}
      {subscriptions.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center rounded-xl py-12 text-center">
          <Layers className="h-8 w-8 text-[var(--text-muted)]/50" strokeWidth={1.5} />
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            暂未添加订阅，可添加订阅 URL 或导入本地 Clash YAML 文件。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
          {subscriptions.map((sub) => {
            const stats = computeQuotaStats(sub);
            const pct = stats.percent ?? 0;
            const barColor =
              pct > 35
                ? "bg-[var(--success)]"
                : pct > 15
                  ? "bg-[var(--warning)]"
                  : "bg-[var(--danger)]";
            const intervalLabel = formatIntervalBadge(sub.update_interval_mins);

            return (
              <div
                key={sub.id}
                className={`surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4 transition-opacity ${
                  sub.enabled ? "" : "opacity-65"
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                          {sub.name}
                        </span>
                        <Badge tone={sub.url ? "primary" : "muted"}>
                          {sub.url ? "远程订阅" : "本地 YAML"}
                        </Badge>
                        {intervalLabel && (
                          <Badge tone="muted">
                            <span className="inline-flex items-center gap-0.5">
                              <Clock className="h-2.5 w-2.5" strokeWidth={1.75} />
                              <span>{intervalLabel}</span>
                            </span>
                          </Badge>
                        )}
                      </div>
                      <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {sub.node_count} 个节点
                        {sub.provider_count > 0 ? ` · ${sub.provider_count} 个 Provider` : ""}
                        {!sub.enabled ? " · 已停用" : ""}
                      </p>
                    </div>

                    <Switch
                      checked={sub.enabled}
                      onChange={async (nextEnabled) => {
                        setBusySubId(sub.id);
                        try {
                          await onUpdateSubMeta({
                            subId: sub.id,
                            name: sub.name,
                            url: sub.url ?? null,
                            enabled: nextEnabled,
                            updateIntervalMins: sub.update_interval_mins ?? null,
                          });
                        } finally {
                          setBusySubId(null);
                        }
                      }}
                      ariaLabel={`启用或停用订阅 ${sub.name}`}
                    />
                  </div>

                  {/* Quota bar */}
                  <div className="mt-3 rounded-lg bg-[var(--bg-app)] p-2.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-muted)]">
                        剩余流量 · {stats.sourceLabel}
                      </span>
                      <span className="font-mono font-medium text-[var(--text-primary)]">
                        {stats.remainingGb != null
                          ? stats.totalGb != null
                            ? `${stats.remainingGb.toFixed(1)} / ${stats.totalGb.toFixed(0)} GB`
                            : `${stats.remainingGb.toFixed(1)} GB`
                          : "未标注"}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-[var(--bg-muted)]">
                      <div
                        className={`h-full rounded-full transition-all duration-300 ${barColor}`}
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-3.5 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setQuotaModalSub(sub);
                      setQuotaInput(sub.manual_quota_gb != null ? String(sub.manual_quota_gb) : "");
                    }}
                    className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline"
                  >
                    <Edit3 className="h-3 w-3" strokeWidth={1.75} />
                    <span>手动标注余量</span>
                  </button>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => openEditModal(sub)}
                      className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                      title="编辑订阅信息"
                    >
                      <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>
                    {sub.url && (
                      <button
                        type="button"
                        onClick={() => handleCopyUrl(sub)}
                        className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                        title="复制订阅链接"
                      >
                        {copiedSubId === sub.id ? (
                          <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
                        ) : (
                          <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                        )}
                      </button>
                    )}
                    {sub.url && (
                      <button
                        type="button"
                        disabled={busySubId === sub.id}
                        onClick={async () => {
                          setBusySubId(sub.id);
                          try {
                            await onRefreshSub(sub.id);
                          } finally {
                            setBusySubId(null);
                          }
                        }}
                        className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                        title="刷新订阅"
                      >
                        <RefreshCw
                          className={`h-3.5 w-3.5 ${busySubId === sub.id ? "animate-spin" : ""}`}
                          strokeWidth={1.75}
                        />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteSub(sub.id)}
                      className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                      title="删除订阅"
                    >
                      <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Unified Node Pool Table */}
      <section className="surface-card overflow-hidden rounded-xl">
        <div className="space-y-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                统一节点池 ({filteredNodes.length})
              </h3>
              <div className="flex flex-wrap gap-1">
                <button
                  type="button"
                  onClick={() => setFilterSubId("all")}
                  className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium ${
                    filterSubId === "all"
                      ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                      : "text-[var(--text-muted)] hover:bg-[var(--bg-muted)]"
                  }`}
                >
                  全部订阅
                </button>
                {subscriptions.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setFilterSubId(s.id)}
                    className={`cursor-pointer rounded-md px-2 py-0.5 text-[11px] font-medium ${
                      filterSubId === s.id
                        ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                        : "text-[var(--text-muted)] hover:bg-[var(--bg-muted)]"
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-[var(--text-secondary)] select-none">
                <input
                  type="checkbox"
                  checked={hideUntested}
                  onChange={(e) => setHideUntested(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[var(--border-strong)] accent-[var(--primary)]"
                />
                <span>隐藏超时/未测速</span>
              </label>

              <div className="relative flex items-center">
                <ArrowUpDown
                  className="pointer-events-none absolute left-2 h-3 w-3 text-[var(--text-muted)]"
                  strokeWidth={1.75}
                />
                <select
                  value={sortMode}
                  onChange={(e) => setSortMode(e.target.value as NodeSortMode)}
                  aria-label="节点排序方式"
                  className="app-input rounded-lg py-1 pr-2.5 pl-6 text-[11px]"
                >
                  <option value="default">默认排序</option>
                  <option value="delay_asc">延迟升序</option>
                  <option value="name_asc">名称排序</option>
                </select>
              </div>

              <div className="relative w-full sm:w-48">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  strokeWidth={1.75}
                />
                <input
                  type="text"
                  value={nodeSearch}
                  onChange={(e) => setNodeSearch(e.target.value)}
                  placeholder="搜索节点、地址或协议..."
                  className="app-input w-full rounded-lg py-1 pr-2.5 pl-8 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Protocol Filter Chips */}
          {availableProtos.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-[var(--text-muted)]">协议筛选：</span>
              <button
                type="button"
                onClick={() => setFilterProto("all")}
                className={`cursor-pointer rounded-md px-2 py-0.5 font-medium ${
                  filterProto === "all"
                    ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                    : "bg-[var(--bg-app)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                }`}
              >
                全部协议
              </button>
              {availableProtos.map((proto) => (
                <button
                  key={proto}
                  type="button"
                  onClick={() => setFilterProto(proto)}
                  className={`cursor-pointer rounded-md px-2 py-0.5 font-mono uppercase ${
                    filterProto === proto
                      ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary)]"
                      : "bg-[var(--bg-app)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {proto}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/70 text-[11px] text-[var(--text-muted)]">
                <th className="px-4 py-2 font-medium">节点名称</th>
                <th className="px-4 py-2 font-medium">所属订阅</th>
                <th className="px-4 py-2 font-medium">协议</th>
                <th className="px-4 py-2 text-right font-medium">延迟</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredNodes.map((node) => {
                const isExpanded = expandedNode === node.namespaced_name;
                return (
                  <Fragment key={node.namespaced_name}>
                    <tr
                      onClick={() =>
                        setExpandedNode((prev) =>
                          prev === node.namespaced_name ? null : node.namespaced_name,
                        )
                      }
                      className="cursor-pointer hover:bg-[var(--bg-hover)]"
                    >
                      <td className="px-4 py-2 font-mono font-medium text-[var(--text-primary)]">
                        <span className="inline-flex items-center gap-1.5">
                          {isExpanded ? (
                            <ChevronDown
                              className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                              strokeWidth={1.75}
                            />
                          ) : (
                            <ChevronRight
                              className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                              strokeWidth={1.75}
                            />
                          )}
                          <span>{node.original_name}</span>
                        </span>
                      </td>
                      <td className="px-4 py-2 text-[var(--text-secondary)]">
                        {node.subscription_name}
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone="muted">{node.node_type.toUpperCase()}</Badge>
                      </td>
                      <td
                        className="px-4 py-2 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={testingNode === node.namespaced_name || testingAll}
                          onClick={async () => {
                            setTestingNode(node.namespaced_name);
                            try {
                              const ms = await onTestSingleNodeDelay(node.namespaced_name);
                              setTimedOutNodes((prev) => ({
                                ...prev,
                                [node.namespaced_name]: ms == null,
                              }));
                            } finally {
                              setTestingNode(null);
                            }
                          }}
                          title="点击单节点测速"
                          className="inline-flex cursor-pointer items-center transition-opacity hover:opacity-80 disabled:cursor-wait"
                        >
                          {testingNode === node.namespaced_name ? (
                            <Badge tone="muted">
                              <span className="inline-flex items-center gap-1">
                                <RefreshCw className="h-3 w-3 animate-spin" strokeWidth={1.75} />
                                <span>测速中</span>
                              </span>
                            </Badge>
                          ) : node.delay_ms != null ? (
                            <Badge tone={delayTone(node.delay_ms)}>{node.delay_ms} ms</Badge>
                          ) : timedOutNodes[node.namespaced_name] || testedAllOnce ? (
                            <Badge tone="danger">超时</Badge>
                          ) : (
                            <Badge tone="muted">未测速</Badge>
                          )}
                        </button>
                      </td>
                    </tr>
                    {isExpanded && (
                      <tr className="bg-[var(--bg-app)]/60">
                        <td colSpan={4} className="px-6 py-2.5 text-[11px]">
                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                            <div>
                              <span className="text-[var(--text-muted)]">服务器地址：</span>
                              <span className="font-mono text-[var(--text-primary)]">
                                {node.server
                                  ? node.port != null
                                    ? `${node.server}:${node.port}`
                                    : node.server
                                  : "未知"}
                              </span>
                            </div>
                            <div>
                              <span className="text-[var(--text-muted)]">UDP 转发：</span>
                              <span className="font-medium text-[var(--text-primary)]">
                                {node.udp === true
                                  ? "支持"
                                  : node.udp === false
                                    ? "不支持"
                                    : "未标注"}
                              </span>
                            </div>
                            <div className="truncate">
                              <span className="text-[var(--text-muted)]">完整 ID：</span>
                              <span className="font-mono text-[var(--text-secondary)]">
                                {node.namespaced_name}
                              </span>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              {filteredNodes.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-[var(--text-muted)]">
                    暂无匹配的节点
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Add URL Modal */}
      <Modal
        open={urlModalOpen}
        title="添加远程订阅链接"
        onClose={() => setUrlModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setUrlModalOpen(false)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !subName.trim() || !subUrl.trim()}
              onClick={handleAddUrl}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {submitting ? "拉取中..." : "添加订阅"}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">订阅名称</label>
            <input
              type="text"
              value={subName}
              onChange={(e) => setSubName(e.target.value)}
              placeholder="例如：服务商 A 专线"
              className="app-input w-full rounded-lg px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
              Clash 订阅 URL
            </label>
            <input
              type="url"
              value={subUrl}
              onChange={(e) => setSubUrl(e.target.value)}
              placeholder="https://example.com/clash.yaml"
              className="app-input w-full rounded-lg px-3 py-2 font-mono"
            />
          </div>
        </div>
      </Modal>

      {/* Import Local YAML Modal */}
      <Modal
        open={yamlModalOpen}
        title="导入本地 Clash YAML"
        onClose={() => setYamlModalOpen(false)}
        widthClass="max-w-xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setYamlModalOpen(false)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !yamlName.trim() || !yamlContent.trim()}
              onClick={handleImportYaml}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {submitting ? "导入中..." : "导入 YAML"}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">名称</label>
              <input
                type="text"
                value={yamlName}
                onChange={(e) => setYamlName(e.target.value)}
                placeholder="例如：自建节点配置"
                className="app-input w-full rounded-lg px-3 py-2"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                手动剩余额度 (GB，可选)
              </label>
              <input
                type="number"
                step="0.5"
                value={yamlQuota}
                onChange={(e) => setYamlQuota(e.target.value)}
                placeholder="例如：100"
                className="app-input w-full rounded-lg px-3 py-2 font-mono"
              />
            </div>
          </div>
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
              YAML 内容
            </label>
            <textarea
              rows={8}
              value={yamlContent}
              onChange={(e) => setYamlContent(e.target.value)}
              placeholder="粘贴包含 proxies 或 proxy-providers 的 Clash YAML 内容..."
              className="app-input w-full rounded-lg p-3 font-mono text-[11px]"
            />
          </div>
        </div>
      </Modal>

      {/* Edit Subscription Metadata Modal */}
      <Modal
        open={Boolean(editModalSub)}
        title={`编辑订阅 · ${editModalSub?.name ?? ""}`}
        onClose={() => setEditModalSub(null)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setEditModalSub(null)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !editName.trim()}
              onClick={handleSaveEdit}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {submitting ? "保存中..." : "保存修改"}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">订阅名称</label>
            <input
              type="text"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="app-input w-full rounded-lg px-3 py-2"
            />
          </div>
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
              订阅链接 URL（本地 YAML 可留空）
            </label>
            <input
              type="url"
              value={editUrl}
              onChange={(e) => setEditUrl(e.target.value)}
              placeholder="https://example.com/clash.yaml"
              className="app-input w-full rounded-lg px-3 py-2 font-mono"
            />
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                自动更新间隔
              </label>
              <select
                value={editInterval}
                onChange={(e) => setEditInterval(e.target.value)}
                className="app-input w-full rounded-lg px-3 py-2 text-xs"
              >
                {INTERVAL_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2">
              <span className="font-medium text-[var(--text-secondary)]">启用此订阅</span>
              <Switch
                checked={editEnabled}
                onChange={setEditEnabled}
                ariaLabel="启用此订阅"
              />
            </div>
          </div>
        </div>
      </Modal>

      {/* Manual Quota Override Modal */}
      <Modal
        open={Boolean(quotaModalSub)}
        title={`手动标注剩余流量 · ${quotaModalSub?.name ?? ""}`}
        onClose={() => setQuotaModalSub(null)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setQuotaModalSub(null)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleSaveQuota}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              保存额度
            </button>
          </>
        }
      >
        <div className="space-y-2.5 text-xs">
          <p className="text-[var(--text-secondary)]">
            当订阅未提供 Subscription-Userinfo 响应头或需要覆盖剩余额度时，可手动设置剩余流量（GB），留空将清除手动标注。
          </p>
          <input
            type="number"
            step="0.5"
            value={quotaInput}
            onChange={(e) => setQuotaInput(e.target.value)}
            placeholder="输入剩余 GB，留空清除"
            className="app-input w-full rounded-lg px-3 py-2 font-mono"
          />
        </div>
      </Modal>
    </div>
  );
}
