import { useState } from "react";
import {
  Plus,
  Edit3,
  Trash2,
  Copy,
  Check,
  RefreshCw,
  AlertTriangle,
  Sliders,
  Network,
  Save,
  Clock,
  Gauge,
  Globe,
  Compass,
  CopyPlus,
  Layers,
  Search,
  X,
  Ban,
} from "lucide-react";
import type {
  AppGroup,
  AppSettings,
  ChannelExitIpInfo,
  ChannelRuntimeStatus,
  ChannelStrategy,
  ChannelsTab,
  ListenPolicy,
  NodeRef,
  RuleAction,
  RuleType,
  StrategyChannel,
  SubscriptionSummaryWithRaw,
  UnifiedNodeInfo,
} from "../types/ipc";
import {
  Badge,
  ListenPolicyEditor,
  Modal,
  StatusDot,
  Switch,
  delayTone,
  formatListenPolicy,
  listenHostForCopy,
} from "../components/UiPrimitives";

interface StrategyChannelsPageProps {
  activeTab: ChannelsTab;
  onChangeTab: (tab: ChannelsTab) => void;
  settings: AppSettings;
  channels: StrategyChannel[];
  browserGroups: AppGroup[];
  channelStatuses: Record<string, ChannelRuntimeStatus>;
  subscriptions: SubscriptionSummaryWithRaw[];
  nodes: UnifiedNodeInfo[];
  exitIps: ChannelExitIpInfo[];
  checkingExitIps: boolean;
  onCheckExitIps: () => Promise<void>;
  onSaveChannels: (channels: StrategyChannel[]) => Promise<void>;
  onSaveBrowserGroups: (groups: AppGroup[]) => Promise<void>;
  onCloneMainToBrowser: () => Promise<void>;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onEvaluateChannels: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

interface ChannelDraft {
  id: string;
  name: string;
  enabled: boolean;
  kind: "main_port" | "browser_port" | "standalone_port";
  standalonePort: string;
  standaloneListen: ListenPolicy;
  strategyType: "fastest" | "quota_first" | "fixed";
  toleranceMs: string;
  intervalSecs: string;
  minRemainingGb: string;
  fixedSubId: string;
  fixedNodeName: string;
  blockOnMissing: boolean;
  fallbackSubId: string;
  fallbackNodeName: string;
  subscriptionIds: string[];
  keywordFilter: string;
  excludedNodes: NodeRef[];
}

function nodeRefKey(ref: NodeRef): string {
  return `${ref.subscription_id}::${ref.node_name}`;
}

function matchesKeyword(keyword: string, originalName: string, namespacedName: string): boolean {
  const kw = keyword.trim();
  if (!kw) return true;
  try {
    const re = new RegExp(kw, "i");
    return re.test(originalName) || re.test(namespacedName);
  } catch {
    const lower = kw.toLowerCase();
    return (
      originalName.toLowerCase().includes(lower) || namespacedName.toLowerCase().includes(lower)
    );
  }
}

export function StrategyChannelsPage({
  activeTab,
  onChangeTab,
  settings,
  channels,
  browserGroups,
  channelStatuses,
  subscriptions,
  nodes,
  exitIps,
  checkingExitIps,
  onCheckExitIps,
  onSaveChannels,
  onSaveBrowserGroups,
  onCloneMainToBrowser,
  onSaveSettings,
  onEvaluateChannels,
  onNotify,
}: StrategyChannelsPageProps) {
  const [mainPortInput, setMainPortInput] = useState(String(settings.main_proxy_port));
  const [mainListenPolicy, setMainListenPolicy] = useState<ListenPolicy>(
    settings.main_proxy_listen_policy,
  );
  const [savingMain, setSavingMain] = useState(false);

  const [browserPortInput, setBrowserPortInput] = useState(
    String(settings.browser_proxy_port ?? 17895),
  );
  const [browserListenPolicy, setBrowserListenPolicy] = useState<ListenPolicy>(
    settings.browser_proxy_listen_policy ?? { type: "loopback_only" },
  );
  const [savingBrowser, setSavingBrowser] = useState(false);
  const [cloningBrowser, setCloningBrowser] = useState(false);

  // Quick-add browser rule state
  const [brRulePattern, setBrRulePattern] = useState("");
  const [brRuleType, setBrRuleType] = useState<RuleType>("domain_suffix");
  const [brRuleAction, setBrRuleAction] = useState<RuleAction>("proxy");
  const [brRuleTargetId, setBrRuleTargetId] = useState("");
  const [brRuleGroupId, setBrRuleGroupId] = useState(browserGroups[0]?.id ?? "browser_default");
  const [savingBrRules, setSavingBrRules] = useState(false);

  const [evaluating, setEvaluating] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<ChannelDraft | null>(null);
  const [excludeSearch, setExcludeSearch] = useState("");
  const [savingDraft, setSavingDraft] = useState(false);

  const mainChannels = channels.filter((c) => c.channel_kind.type === "main_port");
  const browserChannels = channels.filter((c) => c.channel_kind.type === "browser_port");
  const standaloneChannels = channels.filter((c) => c.channel_kind.type === "standalone_port");

  const openCreateModal = (kind: "main_port" | "browser_port" | "standalone_port") => {
    const firstNode = nodes[0];
    const usedPorts = new Set(
      standaloneChannels.map((c) =>
        c.channel_kind.type === "standalone_port" ? c.channel_kind.port : 0,
      ),
    );
    let suggestedPort = settings.main_proxy_port + 1;
    while (usedPorts.has(suggestedPort)) suggestedPort += 1;

    setDraft({
      id: "",
      name: "",
      enabled: true,
      kind,
      standalonePort: String(suggestedPort),
      standaloneListen: { type: "loopback_only" },
      strategyType: "fastest",
      toleranceMs: "50",
      intervalSecs: "300",
      minRemainingGb: "15",
      fixedSubId: firstNode?.subscription_id ?? "",
      fixedNodeName: firstNode?.original_name ?? "",
      blockOnMissing: true,
      fallbackSubId: "",
      fallbackNodeName: "",
      subscriptionIds: [],
      keywordFilter: "",
      excludedNodes: [],
    });
    setExcludeSearch("");
    setModalOpen(true);
  };

  const openEditModal = (ch: StrategyChannel) => {
    const kind = ch.channel_kind;
    const st = ch.strategy;
    setDraft({
      id: ch.id,
      name: ch.name,
      enabled: ch.enabled,
      kind: kind.type,
      standalonePort:
        kind.type === "standalone_port"
          ? String(kind.port)
          : String(settings.main_proxy_port + 1),
      standaloneListen:
        kind.type === "standalone_port" && kind.listen_policy
          ? kind.listen_policy
          : { type: "loopback_only" },
      strategyType: st.type,
      toleranceMs: st.type === "fastest" ? String(st.tolerance_ms) : "50",
      intervalSecs:
        st.type === "fastest" || st.type === "quota_first" ? String(st.interval_secs ?? 300) : "300",
      minRemainingGb: st.type === "quota_first" ? String(st.min_remaining_gb) : "15",
      fixedSubId: st.type === "fixed" ? st.node_ref.subscription_id : nodes[0]?.subscription_id ?? "",
      fixedNodeName: st.type === "fixed" ? st.node_ref.node_name : nodes[0]?.original_name ?? "",
      blockOnMissing: st.type === "fixed" ? st.block_on_missing : true,
      fallbackSubId: st.type === "fixed" && st.fallback_node ? st.fallback_node.subscription_id : "",
      fallbackNodeName: st.type === "fixed" && st.fallback_node ? st.fallback_node.node_name : "",
      subscriptionIds: [...ch.subscription_ids],
      keywordFilter: ch.keyword_filter ?? "",
      excludedNodes: [...(ch.excluded_nodes ?? [])],
    });
    setExcludeSearch("");
    setModalOpen(true);
  };

  const handleSaveMainPort = async () => {
    const portNum = Number(mainPortInput);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      onNotify("error", "主路由端口需在 1024–65535 之间");
      return;
    }
    setSavingMain(true);
    try {
      await onSaveSettings({
        ...settings,
        main_proxy_port: portNum,
        main_proxy_listen_policy: mainListenPolicy,
      });
    } finally {
      setSavingMain(false);
    }
  };

  const handleSaveBrowserPort = async () => {
    const portNum = Number(browserPortInput);
    if (!Number.isInteger(portNum) || portNum < 1024 || portNum > 65535) {
      onNotify("error", "浏览器专属端口需在 1024–65535 之间");
      return;
    }
    if (portNum === settings.main_proxy_port) {
      onNotify("error", "浏览器专属端口不能与主路由端口相同");
      return;
    }
    setSavingBrowser(true);
    try {
      await onSaveSettings({
        ...settings,
        browser_proxy_port: portNum,
        browser_proxy_listen_policy: browserListenPolicy,
      });
    } finally {
      setSavingBrowser(false);
    }
  };

  const handleCloneMainToBrowser = async () => {
    setCloningBrowser(true);
    try {
      await onCloneMainToBrowser();
    } finally {
      setCloningBrowser(false);
    }
  };

  const handleCopyBrowserAddress = () => {
    const host = listenHostForCopy(settings.browser_proxy_listen_policy);
    const addr = `${host}:${settings.browser_proxy_port}`;
    navigator.clipboard?.writeText(addr).catch(() => {});
    setCopiedId("__browser_port__");
    onNotify("success", `已复制浏览器专属端口地址 ${addr}`);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const handleQuickAddBrowserRule = async () => {
    const pat = brRulePattern.trim();
    if (!pat) return;
    setSavingBrRules(true);
    try {
      const targetGroupId =
        browserGroups.some((g) => g.id === brRuleGroupId)
          ? brRuleGroupId
          : browserGroups[0]?.id ?? "browser_default";
      const nextGroups = browserGroups.map((g) => {
        if (g.id !== targetGroupId) return g;
        return {
          ...g,
          rules: [
            ...g.rules,
            {
              id: `br_rule_${Date.now()}`,
              rule_type: brRuleType,
              pattern: pat.replace(/^\*\./, ""),
              action: brRuleAction,
              enabled: true,
              target_id: brRuleAction === "direct" ? null : brRuleTargetId || null,
              source: "manual" as const,
            },
          ],
        };
      });
      await onSaveBrowserGroups(nextGroups);
      setBrRulePattern("");
    } finally {
      setSavingBrRules(false);
    }
  };

  const handleToggleBrowserRule = async (groupId: string, ruleId: string, enabled: boolean) => {
    const nextGroups = browserGroups.map((g) =>
      g.id === groupId
        ? { ...g, rules: g.rules.map((r) => (r.id === ruleId ? { ...r, enabled } : r)) }
        : g,
    );
    await onSaveBrowserGroups(nextGroups);
  };

  const handleDeleteBrowserRule = async (groupId: string, ruleId: string) => {
    const nextGroups = browserGroups.map((g) =>
      g.id === groupId ? { ...g, rules: g.rules.filter((r) => r.id !== ruleId) } : g,
    );
    await onSaveBrowserGroups(nextGroups);
  };

  const handleSaveDraft = async () => {
    if (!draft || !draft.name.trim()) return;
    const clampInterval = (raw: string) => {
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed)) return 300;
      return Math.min(3600, Math.max(15, parsed));
    };

    let strategy: ChannelStrategy;
    if (draft.strategyType === "fastest") {
      strategy = {
        type: "fastest",
        tolerance_ms: Math.max(0, Number(draft.toleranceMs) || 50),
        interval_secs: clampInterval(draft.intervalSecs),
      };
    } else if (draft.strategyType === "quota_first") {
      strategy = {
        type: "quota_first",
        min_remaining_gb: Math.max(0, Number(draft.minRemainingGb) || 10),
        interval_secs: clampInterval(draft.intervalSecs),
      };
    } else {
      if (!draft.fixedSubId || !draft.fixedNodeName) {
        onNotify("error", "固定节点策略必须指定目标节点");
        return;
      }
      strategy = {
        type: "fixed",
        node_ref: {
          subscription_id: draft.fixedSubId,
          node_name: draft.fixedNodeName,
        },
        block_on_missing: draft.blockOnMissing,
        fallback_node:
          !draft.blockOnMissing && draft.fallbackSubId && draft.fallbackNodeName
            ? {
                subscription_id: draft.fallbackSubId,
                node_name: draft.fallbackNodeName,
              }
            : null,
      };
    }

    const standalonePortNum = Number(draft.standalonePort);
    if (
      draft.kind === "standalone_port" &&
      (!Number.isInteger(standalonePortNum) || standalonePortNum < 1024 || standalonePortNum > 65535)
    ) {
      onNotify("error", "独立端口号需在 1024–65535 之间");
      return;
    }

    const nextChannel: StrategyChannel = {
      id: draft.id || `ch-${Date.now()}`,
      name: draft.name.trim(),
      enabled: draft.enabled,
      channel_kind:
        draft.kind === "standalone_port"
          ? {
              type: "standalone_port",
              port: standalonePortNum,
              listen_policy: draft.standaloneListen,
            }
          : draft.kind === "browser_port"
            ? { type: "browser_port" }
            : { type: "main_port" },
      strategy,
      subscription_ids: draft.subscriptionIds,
      keyword_filter: draft.keywordFilter.trim() || null,
      excluded_nodes: draft.strategyType === "fixed" ? [] : draft.excludedNodes,
    };

    setSavingDraft(true);
    try {
      const nextList = draft.id
        ? channels.map((c) => (c.id === draft.id ? nextChannel : c))
        : [...channels, nextChannel];
      await onSaveChannels(nextList);
      setModalOpen(false);
    } finally {
      setSavingDraft(false);
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    await onSaveChannels(channels.map((c) => (c.id === id ? { ...c, enabled } : c)));
  };

  const handleDelete = async (id: string) => {
    await onSaveChannels(channels.filter((c) => c.id !== id));
  };

  const handleCopyStandaloneAddress = (ch: StrategyChannel) => {
    if (ch.channel_kind.type !== "standalone_port") return;
    const host = listenHostForCopy(ch.channel_kind.listen_policy);
    const addr = `${host}:${ch.channel_kind.port}`;
    navigator.clipboard?.writeText(addr).catch(() => {});
    setCopiedId(ch.id);
    onNotify("success", `已复制独立端口地址 ${addr}`);
    setTimeout(() => setCopiedId(null), 1500);
  };

  const toggleDraftSub = (subId: string) => {
    if (!draft) return;
    const exists = draft.subscriptionIds.includes(subId);
    setDraft({
      ...draft,
      subscriptionIds: exists
        ? draft.subscriptionIds.filter((id) => id !== subId)
        : [...draft.subscriptionIds, subId],
    });
  };

  const toggleDraftExcludedNode = (ref: NodeRef) => {
    if (!draft) return;
    const key = nodeRefKey(ref);
    const exists = draft.excludedNodes.some((item) => nodeRefKey(item) === key);
    setDraft({
      ...draft,
      excludedNodes: exists
        ? draft.excludedNodes.filter((item) => nodeRefKey(item) !== key)
        : [...draft.excludedNodes, ref],
    });
  };

  const handleTriggerEvaluate = async () => {
    setEvaluating(true);
    try {
      await onEvaluateChannels();
    } finally {
      setEvaluating(false);
    }
  };

  const renderChannelCard = (ch: StrategyChannel) => {
    const st = channelStatuses[ch.id];
    const isFixedMissingBlock =
      ch.strategy.type === "fixed" &&
      Boolean(st?.blocked_reason) &&
      (st?.blocked_reason?.toLowerCase().includes("fixed node missing") ||
        st?.selected_node === "REJECT");
    const isUnhealthyWaiting = !isFixedMissingBlock && Boolean(st?.blocked_reason);
    const nodeShort = st?.selected_node ? st.selected_node.split("::").pop() : "待评估";
    const subNames = ch.subscription_ids
      .map((id) => subscriptions.find((s) => s.id === id)?.name ?? id)
      .filter(Boolean);

    const strategyBadge =
      ch.strategy.type === "fixed"
        ? { label: "固定节点", tone: "warning" as const }
        : ch.strategy.type === "fastest"
          ? { label: `速度优先 (${ch.strategy.tolerance_ms}ms)`, tone: "primary" as const }
          : { label: `余量优先 (≥${ch.strategy.min_remaining_gb}GB)`, tone: "success" as const };

    const scheduleInterval =
      ch.strategy.type === "fastest" || ch.strategy.type === "quota_first"
        ? ch.strategy.interval_secs ?? 300
        : null;

    return (
      <div
        key={ch.id}
        className={`surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4 ${
          isFixedMissingBlock
            ? "border-[var(--danger)]/50"
            : isUnhealthyWaiting
              ? "border-[var(--warning)]/40"
              : ""
        } ${ch.enabled ? "" : "opacity-60"}`}
      >
        <div>
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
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
                <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                  {ch.name}
                </span>
                <Badge tone={strategyBadge.tone}>{strategyBadge.label}</Badge>
              </div>
              {ch.channel_kind.type === "standalone_port" && (
                <p className="mt-1 font-mono text-xs text-[var(--text-secondary)]">
                  :{ch.channel_kind.port} · {formatListenPolicy(ch.channel_kind.listen_policy)}
                </p>
              )}
            </div>
            <Switch
              size="sm"
              checked={ch.enabled}
              onChange={(enabled) => handleToggleEnabled(ch.id, enabled)}
              ariaLabel={`启用通道 ${ch.name}`}
            />
          </div>

          {/* Live runtime node & delay */}
          <div
            className={`mt-3 flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs ${
              isFixedMissingBlock
                ? "bg-[var(--danger-soft)]"
                : isUnhealthyWaiting
                  ? "bg-[var(--warning-soft)]"
                  : "bg-[var(--bg-app)]"
            }`}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              {isFixedMissingBlock && (
                <AlertTriangle
                  className="h-3.5 w-3.5 shrink-0 text-[var(--danger)]"
                  strokeWidth={1.75}
                />
              )}
              {isUnhealthyWaiting && (
                <Gauge
                  className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                  strokeWidth={1.75}
                />
              )}
              <span
                className={`truncate font-mono ${
                  isFixedMissingBlock
                    ? "font-medium text-[var(--danger)]"
                    : isUnhealthyWaiting
                      ? "font-medium text-[var(--warning)]"
                      : "text-[var(--text-primary)]"
                }`}
              >
                {isFixedMissingBlock
                  ? st?.blocked_reason
                  : isUnhealthyWaiting
                    ? "暂未测得可用节点"
                    : nodeShort}
              </span>
            </div>
            {isFixedMissingBlock ? (
              <Badge tone="danger">防漂移阻断</Badge>
            ) : isUnhealthyWaiting ? (
              <button
                type="button"
                disabled={evaluating}
                onClick={handleTriggerEvaluate}
                className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md border border-[var(--warning)]/40 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--warning)] transition-colors hover:bg-[var(--warning-soft)]"
              >
                <RefreshCw
                  className={`h-3 w-3 ${evaluating ? "animate-spin" : ""}`}
                  strokeWidth={1.75}
                />
                <span>立即测速选优</span>
              </button>
            ) : (
              <Badge tone={delayTone(st?.delay_ms)}>
                {st?.delay_ms != null ? `${st.delay_ms}ms` : "--"}
              </Badge>
            )}
          </div>

          {/* Subscription filter chips, keyword & schedule interval */}
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px]">
            {subNames.length > 0 ? (
              subNames.map((name) => (
                <Badge key={name} tone="muted">
                  {name}
                </Badge>
              ))
            ) : (
              <Badge tone="muted">全部订阅节点池</Badge>
            )}
            {ch.keyword_filter && <Badge tone="primary">过滤: {ch.keyword_filter}</Badge>}
            {(ch.strategy.type === "fastest" || ch.strategy.type === "quota_first") &&
              (ch.excluded_nodes?.length ?? 0) > 0 && (
                <Badge tone="warning">排除 {ch.excluded_nodes!.length} 节点</Badge>
              )}
            {scheduleInterval != null && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-app)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                <Clock className="h-3 w-3" strokeWidth={1.75} />
                <span>每 {scheduleInterval}s 自动调度探测</span>
              </span>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
          {ch.channel_kind.type === "standalone_port" ? (
            <button
              type="button"
              onClick={() => handleCopyStandaloneAddress(ch)}
              className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline"
            >
              {copiedId === ch.id ? (
                <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              <span>{copiedId === ch.id ? "已复制地址" : "复制代理地址"}</span>
            </button>
          ) : (
            <span className="text-[11px] text-[var(--text-muted)]">
              挂载于主端口 :{settings.main_proxy_port}
            </span>
          )}

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openEditModal(ch)}
              className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
              title="编辑通道"
            >
              <Edit3 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              onClick={() => handleDelete(ch.id)}
              className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
              title="删除通道"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="animate-fade-slide space-y-4">
      {/* Dual-Tab Switcher & Global Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "main"}
            onClick={() => onChangeTab("main")}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "main"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Sliders className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>主端口策略通道 ({mainChannels.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "browser"}
            onClick={() => onChangeTab("browser")}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "browser"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Compass className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>浏览器专属端口 ({browserChannels.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "standalone"}
            onClick={() => onChangeTab("standalone")}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
              activeTab === "standalone"
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Network className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>独立端口策略 ({standaloneChannels.length})</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={checkingExitIps}
            onClick={() => void onCheckExitIps()}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Globe
              className={`h-3.5 w-3.5 ${checkingExitIps ? "animate-pulse text-[var(--primary)]" : ""}`}
              strokeWidth={1.75}
            />
            <span>{checkingExitIps ? "检测出口 IP 中..." : "检测出口 IP"}</span>
          </button>

          <button
            type="button"
            disabled={evaluating}
            onClick={handleTriggerEvaluate}
            className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${evaluating ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            <span>{evaluating ? "测速选优中..." : "立即测速并选优"}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              openCreateModal(
                activeTab === "main"
                  ? "main_port"
                  : activeTab === "browser"
                    ? "browser_port"
                    : "standalone_port",
              )
            }
            className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>
              {activeTab === "main"
                ? "新建主端口通道"
                : activeTab === "browser"
                  ? "新建浏览器策略"
                  : "新建独立端口"}
            </span>
          </button>
        </div>
      </div>

      {/* Compact Exit IP Summary Strip */}
      {exitIps.length > 0 && (
        <section className="surface-card rounded-xl p-3.5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
              <Globe className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.75} />
              <span>出口 IP 检测结果</span>
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">
              共 {exitIps.length} 个出口
            </span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {exitIps.map((item) => {
              const loc = [item.country, item.city].filter(Boolean).join(" · ");
              return (
                <div
                  key={item.target_id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-2.5 py-2 text-[11px]"
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="truncate font-semibold text-[var(--text-primary)]">
                      {item.label}
                      {item.port != null ? ` :${item.port}` : ""}
                    </span>
                    {item.latency_ms != null ? (
                      <Badge tone={delayTone(item.latency_ms)}>{item.latency_ms}ms</Badge>
                    ) : item.error ? (
                      <Badge tone="danger">失败</Badge>
                    ) : null}
                  </div>
                  <p className="mt-1 truncate font-mono text-[var(--text-secondary)]">
                    {item.ip ?? "--"}
                  </p>
                  <p className="mt-0.5 truncate text-[10px] text-[var(--text-muted)]">
                    {item.error ?? ([loc, item.isp].filter(Boolean).join(" · ") || "未知归属地")}
                  </p>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Tab 1: Main Port Config Bar + Channels */}
      {activeTab === "main" && (
        <>
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <span className="font-semibold text-[var(--text-primary)]">主多策略路由端口</span>
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">端口</span>
                <input
                  type="number"
                  value={mainPortInput}
                  onChange={(e) => setMainPortInput(e.target.value)}
                  className="app-input w-24 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <ListenPolicyEditor
                value={mainListenPolicy}
                onChange={setMainListenPolicy}
                compact
              />
            </div>
            <button
              type="button"
              disabled={savingMain}
              onClick={handleSaveMainPort}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{savingMain ? "应用中..." : "保存主端口"}</span>
            </button>
          </div>

          {mainChannels.length === 0 ? (
            <div className="surface-card rounded-xl py-12 text-center text-xs text-[var(--text-muted)]">
              暂无主端口策略通道，点击右上角「新建主端口通道」创建。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {mainChannels.map(renderChannelCard)}
            </div>
          )}
        </>
      )}

      {/* Tab 2: Browser Dedicated Port (Multi-Strategy + Isolated Browser Rules) */}
      {activeTab === "browser" && (
        <>
          <div className="surface-card flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <div className="flex items-center gap-1.5">
                <Compass className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                <span className="font-semibold text-[var(--text-primary)]">浏览器专属多策略端口</span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[var(--text-muted)]">端口</span>
                <input
                  type="number"
                  value={browserPortInput}
                  onChange={(e) => setBrowserPortInput(e.target.value)}
                  className="app-input w-24 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                />
              </div>
              <ListenPolicyEditor
                value={browserListenPolicy}
                onChange={setBrowserListenPolicy}
                compact
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleCopyBrowserAddress}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              >
                {copiedId === "__browser_port__" ? (
                  <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
                ) : (
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
                <span>复制代理地址</span>
              </button>
              <button
                type="button"
                disabled={cloningBrowser || mainChannels.length === 0}
                onClick={() => void handleCloneMainToBrowser()}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                title="将主路由端口的多组策略复制到浏览器专属端口"
              >
                <CopyPlus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{cloningBrowser ? "复制中..." : "从主端口复制策略"}</span>
              </button>
              <button
                type="button"
                disabled={savingBrowser}
                onClick={() => void handleSaveBrowserPort()}
                className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{savingBrowser ? "应用中..." : "保存浏览器端口"}</span>
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5 text-xs text-[var(--text-secondary)]">
            浏览器插件仅读写此专属端口下的策略与规则分组，与系统主端口规则彻底隔离；未命中浏览器规则的流量默认直连（白名单优先）。
          </div>

          {browserChannels.length === 0 ? (
            <div className="surface-card rounded-xl py-10 text-center text-xs text-[var(--text-muted)]">
              暂无浏览器专属策略，可点击上方「从主端口复制策略」或右上角「新建浏览器策略」。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {browserChannels.map(renderChannelCard)}
            </div>
          )}

          {/* Isolated Browser Rule Groups Manager */}
          <section className="surface-card rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Layers className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                  浏览器专属规则分组（与插件实时同步）
                </h3>
                <Badge tone="muted">
                  {browserGroups.reduce((acc, g) => acc + g.rules.length, 0)} 条规则
                </Badge>
              </div>
            </div>

            {/* Quick-Add Browser Rule Bar */}
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/60 p-2.5 text-xs">
              <select
                value={brRuleType}
                onChange={(e) => setBrRuleType(e.target.value as RuleType)}
                className="app-input rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="domain_suffix">域名通配符 (*.)</option>
                <option value="domain_exact">域名精确</option>
                <option value="ip_cidr">IP / CIDR</option>
                <option value="url_pattern">URL 通配符</option>
              </select>
              <input
                type="text"
                value={brRulePattern}
                onChange={(e) => setBrRulePattern(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleQuickAddBrowserRule();
                }}
                placeholder="例如：*.github.com"
                className="app-input min-w-[180px] flex-1 rounded-lg px-2.5 py-1.5 font-mono text-xs"
              />
              <select
                value={brRuleAction === "direct" ? "__direct__" : brRuleTargetId}
                onChange={(e) => {
                  if (e.target.value === "__direct__") {
                    setBrRuleAction("direct");
                    setBrRuleTargetId("");
                  } else {
                    setBrRuleAction("proxy");
                    setBrRuleTargetId(e.target.value);
                  }
                }}
                className="app-input rounded-lg px-2 py-1.5 text-xs"
              >
                <option value="">默认浏览器策略</option>
                {browserChannels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.name}
                  </option>
                ))}
                <option value="__direct__">直接连接 (DIRECT)</option>
              </select>
              <select
                value={brRuleGroupId}
                onChange={(e) => setBrRuleGroupId(e.target.value)}
                className="app-input rounded-lg px-2 py-1.5 text-xs"
              >
                {browserGroups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={savingBrRules || !brRulePattern.trim()}
                onClick={() => void handleQuickAddBrowserRule()}
                className="btn-primary flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>添加规则</span>
              </button>
            </div>

            {/* Browser Groups List */}
            <div className="space-y-2.5">
              {browserGroups.map((grp) => (
                <div
                  key={grp.id}
                  className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold text-[var(--text-primary)]">
                        {grp.name}
                      </span>
                      {grp.id === "browser_default" && <Badge tone="primary">内置默认分组</Badge>}
                      <Badge tone="muted">{grp.rules.length} 条</Badge>
                    </div>
                  </div>
                  {grp.rules.length === 0 ? (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      暂无规则，可通过上方快速添加或在浏览器插件内添加。
                    </p>
                  ) : (
                    <div className="divide-y divide-[var(--border-subtle)]">
                      {grp.rules.map((rule) => {
                        const targetLabel =
                          rule.action === "direct"
                            ? "DIRECT"
                            : browserChannels.find((c) => c.id === rule.target_id)?.name ??
                              "默认浏览器策略";
                        return (
                          <div
                            key={rule.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-1.5 text-xs"
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <Switch
                                size="sm"
                                checked={rule.enabled}
                                onChange={(en) => void handleToggleBrowserRule(grp.id, rule.id, en)}
                                ariaLabel={`启用规则 ${rule.pattern}`}
                              />
                              <Badge tone="muted">{rule.rule_type}</Badge>
                              <span className="truncate font-mono text-[var(--text-primary)]">
                                {rule.rule_type === "domain_suffix"
                                  ? `*.${rule.pattern}`
                                  : rule.pattern}
                              </span>
                            </div>
                            <div className="flex items-center gap-2">
                              <Badge tone={rule.action === "direct" ? "muted" : "primary"}>
                                {targetLabel}
                              </Badge>
                              <button
                                type="button"
                                onClick={() => void handleDeleteBrowserRule(grp.id, rule.id)}
                                className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                                title="删除规则"
                              >
                                <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {/* Tab 3: Standalone Port Channels */}
      {activeTab === "standalone" && (
        <>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-xs text-[var(--text-secondary)]">
            独立端口策略会单独暴露专用代理端口（如给浏览器插件、终端工具或局域网设备直连使用），与主端口策略通道完全隔离。
          </div>

          {standaloneChannels.length === 0 ? (
            <div className="surface-card rounded-xl py-12 text-center text-xs text-[var(--text-muted)]">
              暂无独立端口策略，点击右上角「新建独立端口」创建专用直通端口。
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {standaloneChannels.map(renderChannelCard)}
            </div>
          )}
        </>
      )}

      {/* Create / Edit Channel Modal */}
      <Modal
        open={modalOpen && Boolean(draft)}
        title={
          draft?.id
            ? "编辑策略通道"
            : draft?.kind === "standalone_port"
              ? "新建独立端口策略"
              : draft?.kind === "browser_port"
                ? "新建浏览器专属策略"
                : "新建主端口策略通道"
        }
        onClose={() => setModalOpen(false)}
        widthClass="max-w-xl"
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={savingDraft || !draft?.name.trim()}
              onClick={handleSaveDraft}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {savingDraft ? "保存中..." : "保存通道"}
            </button>
          </>
        }
      >
        {draft && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                  通道名称
                </label>
                <input
                  type="text"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  placeholder="例如：极速浏览 / AI 固定节点"
                  className="app-input w-full rounded-lg px-3 py-2"
                />
              </div>

              <div>
                <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                  路由策略
                </label>
                <select
                  value={draft.strategyType}
                  onChange={(e) =>
                    setDraft({
                      ...draft,
                      strategyType: e.target.value as "fastest" | "quota_first" | "fixed",
                    })
                  }
                  className="app-input w-full rounded-lg px-2.5 py-2"
                >
                  <option value="fastest">速度优先（低延迟自动择优）</option>
                  <option value="quota_first">剩余流量优先</option>
                  <option value="fixed">固定节点（防 IP 漂移）</option>
                </select>
              </div>
            </div>

            {draft.kind === "standalone_port" && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
                <p className="font-medium text-[var(--text-primary)]">独立端口配置</p>
                <div className="flex flex-wrap items-center gap-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[var(--text-muted)]">监听端口</span>
                    <input
                      type="number"
                      value={draft.standalonePort}
                      onChange={(e) => setDraft({ ...draft, standalonePort: e.target.value })}
                      className="app-input w-24 rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <ListenPolicyEditor
                    value={draft.standaloneListen}
                    onChange={(p) => setDraft({ ...draft, standaloneListen: p })}
                    compact
                  />
                </div>
              </div>
            )}

            {/* Strategy Specific Fields */}
            {draft.strategyType === "fastest" && (
              <div className="space-y-3 rounded-lg bg-[var(--bg-app)] p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[var(--text-secondary)]">延迟容差 (ms)</label>
                    <input
                      type="number"
                      min={0}
                      value={draft.toleranceMs}
                      onChange={(e) => setDraft({ ...draft, toleranceMs: e.target.value })}
                      className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--text-secondary)]">
                      自动探测调度周期 (秒)
                    </label>
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={draft.intervalSecs}
                      onChange={(e) => setDraft({ ...draft, intervalSecs: e.target.value })}
                      className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">快捷周期：</span>
                  {[60, 180, 300, 600].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setDraft({ ...draft, intervalSecs: String(sec) })}
                      className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        Number(draft.intervalSecs) === sec
                          ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>
            )}

            {draft.strategyType === "quota_first" && (
              <div className="space-y-3 rounded-lg bg-[var(--bg-app)] p-3">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="mb-1 block text-[var(--text-secondary)]">
                      最低剩余流量门槛 (GB)
                    </label>
                    <input
                      type="number"
                      step="0.5"
                      min={0}
                      value={draft.minRemainingGb}
                      onChange={(e) => setDraft({ ...draft, minRemainingGb: e.target.value })}
                      className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[var(--text-secondary)]">
                      自动探测调度周期 (秒)
                    </label>
                    <input
                      type="number"
                      min={15}
                      max={3600}
                      value={draft.intervalSecs}
                      onChange={(e) => setDraft({ ...draft, intervalSecs: e.target.value })}
                      className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">快捷周期：</span>
                  {[60, 180, 300, 600].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => setDraft({ ...draft, intervalSecs: String(sec) })}
                      className={`cursor-pointer rounded-md border px-2 py-0.5 font-mono text-[11px] transition-colors ${
                        Number(draft.intervalSecs) === sec
                          ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      {sec}s
                    </button>
                  ))}
                </div>
              </div>
            )}

            {draft.strategyType === "fixed" && (
              <div className="space-y-3 rounded-lg bg-[var(--bg-app)] p-3">
                <div>
                  <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                    固定目标节点
                  </label>
                  <select
                    value={`${draft.fixedSubId}::${draft.fixedNodeName}`}
                    onChange={(e) => {
                      const [subId, ...rest] = e.target.value.split("::");
                      setDraft({
                        ...draft,
                        fixedSubId: subId ?? "",
                        fixedNodeName: rest.join("::"),
                      });
                    }}
                    className="app-input w-full rounded-lg px-2.5 py-2"
                  >
                    <option value="::">请选择节点...</option>
                    {nodes.map((n) => (
                      <option
                        key={n.namespaced_name}
                        value={`${n.subscription_id}::${n.original_name}`}
                      >
                        [{n.subscription_name}] {n.original_name} ({n.node_type})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-medium text-[var(--text-primary)]">
                      节点失效时阻断并告警（推荐）
                    </p>
                    <p className="text-[11px] text-[var(--text-muted)]">
                      防止敏感账号（如 AI / 金融）静默漂移至其他地区 IP。
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    checked={draft.blockOnMissing}
                    onChange={(checked) => setDraft({ ...draft, blockOnMissing: checked })}
                    ariaLabel="节点失效阻断"
                  />
                </div>

                {!draft.blockOnMissing && (
                  <div>
                    <label className="mb-1 block text-[var(--text-secondary)]">
                      可选备用节点
                    </label>
                    <select
                      value={
                        draft.fallbackSubId
                          ? `${draft.fallbackSubId}::${draft.fallbackNodeName}`
                          : ""
                      }
                      onChange={(e) => {
                        if (!e.target.value) {
                          setDraft({ ...draft, fallbackSubId: "", fallbackNodeName: "" });
                          return;
                        }
                        const [subId, ...rest] = e.target.value.split("::");
                        setDraft({
                          ...draft,
                          fallbackSubId: subId ?? "",
                          fallbackNodeName: rest.join("::"),
                        });
                      }}
                      className="app-input w-full rounded-lg px-2.5 py-2"
                    >
                      <option value="">不指定备用节点</option>
                      {nodes.map((n) => (
                        <option
                          key={n.namespaced_name}
                          value={`${n.subscription_id}::${n.original_name}`}
                        >
                          [{n.subscription_name}] {n.original_name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Subscription / Provider Multi-Select Filter Chips */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="font-medium text-[var(--text-secondary)]">
                  限定订阅服务商（多选，留空表示使用全部订阅）
                </label>
                {draft.subscriptionIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setDraft({ ...draft, subscriptionIds: [] })}
                    className="cursor-pointer text-[11px] text-[var(--primary)] hover:underline"
                  >
                    清空限定
                  </button>
                )}
              </div>
              {subscriptions.length === 0 ? (
                <p className="text-[11px] text-[var(--text-muted)]">暂无订阅可供筛选</p>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {subscriptions.map((sub) => {
                    const selected = draft.subscriptionIds.includes(sub.id);
                    return (
                      <button
                        key={sub.id}
                        type="button"
                        onClick={() => toggleDraftSub(sub.id)}
                        className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                          selected
                            ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        {sub.name} ({sub.node_count})
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Keyword / Region Filter */}
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                地区 / 关键词过滤（可选，支持竖线分隔如 HK|SG|JP）
              </label>
              <input
                type="text"
                value={draft.keywordFilter}
                onChange={(e) => setDraft({ ...draft, keywordFilter: e.target.value })}
                placeholder="例如：HK|SG|JP"
                className="app-input w-full rounded-lg px-3 py-2 font-mono"
              />
            </div>

            {/* Excluded Nodes Selector (Fastest / QuotaFirst only) */}
            {(draft.strategyType === "fastest" || draft.strategyType === "quota_first") && (() => {
              const excludedKeys = new Set(draft.excludedNodes.map(nodeRefKey));
              const query = excludeSearch.trim().toLowerCase();
              const eligibleNodes = nodes.filter(
                (n) =>
                  (draft.subscriptionIds.length === 0 ||
                    draft.subscriptionIds.includes(n.subscription_id)) &&
                  matchesKeyword(draft.keywordFilter, n.original_name, n.namespaced_name),
              );
              const visibleNodes = query
                ? eligibleNodes.filter(
                    (n) =>
                      n.original_name.toLowerCase().includes(query) ||
                      n.subscription_name.toLowerCase().includes(query),
                  )
                : eligibleNodes;

              return (
                <div className="space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <Ban className="h-3.5 w-3.5 text-[var(--warning)]" strokeWidth={1.75} />
                      <label className="font-medium text-[var(--text-secondary)]">
                        排除特定节点（如高计费倍率节点，不参与自动选优）
                      </label>
                      {draft.excludedNodes.length > 0 && (
                        <Badge tone="warning">{draft.excludedNodes.length}</Badge>
                      )}
                    </div>
                    {draft.excludedNodes.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setDraft({ ...draft, excludedNodes: [] })}
                        className="cursor-pointer text-[11px] text-[var(--primary)] hover:underline"
                      >
                        清空排除
                      </button>
                    )}
                  </div>

                  {draft.excludedNodes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {draft.excludedNodes.map((ref) => {
                        const subName =
                          subscriptions.find((s) => s.id === ref.subscription_id)?.name ??
                          ref.subscription_id;
                        return (
                          <span
                            key={nodeRefKey(ref)}
                            className="inline-flex items-center gap-1 rounded-md border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-2 py-0.5 text-[11px] text-[var(--warning)]"
                          >
                            <span className="max-w-[180px] truncate">
                              [{subName}] {ref.node_name}
                            </span>
                            <button
                              type="button"
                              onClick={() => toggleDraftExcludedNode(ref)}
                              className="cursor-pointer rounded p-0.5 hover:bg-[var(--warning)]/15"
                              aria-label={`取消排除 ${ref.node_name}`}
                            >
                              <X className="h-3 w-3" strokeWidth={2} />
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                      strokeWidth={1.75}
                    />
                    <input
                      type="text"
                      value={excludeSearch}
                      onChange={(e) => setExcludeSearch(e.target.value)}
                      placeholder={`搜索候选节点（当前共 ${eligibleNodes.length} 个）...`}
                      className="app-input w-full rounded-lg py-1.5 pl-8 pr-3 text-xs"
                    />
                  </div>

                  {visibleNodes.length === 0 ? (
                    <p className="py-2 text-center text-[11px] text-[var(--text-muted)]">
                      {eligibleNodes.length === 0
                        ? "当前订阅与关键词条件下暂无候选节点"
                        : "未找到匹配的候选节点"}
                    </p>
                  ) : (
                    <div className="max-h-40 space-y-1 overflow-y-auto pr-1">
                      {visibleNodes.map((n) => {
                        const ref: NodeRef = {
                          subscription_id: n.subscription_id,
                          node_name: n.original_name,
                        };
                        const excluded = excludedKeys.has(nodeRefKey(ref));
                        return (
                          <label
                            key={n.namespaced_name}
                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-[11px] transition-colors ${
                              excluded
                                ? "border-[var(--warning)]/50 bg-[var(--warning-soft)]/60 text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                            }`}
                          >
                            <div className="flex min-w-0 items-center gap-2">
                              <input
                                type="checkbox"
                                checked={excluded}
                                onChange={() => toggleDraftExcludedNode(ref)}
                                className="h-3.5 w-3.5 shrink-0 accent-[var(--warning)]"
                              />
                              <span
                                className={`truncate font-mono ${excluded ? "line-through opacity-75" : ""}`}
                              >
                                {n.original_name}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 text-[10px] text-[var(--text-muted)]">
                              <span className="max-w-[90px] truncate">{n.subscription_name}</span>
                              {n.delay_ms != null && (
                                <Badge tone={delayTone(n.delay_ms)}>{n.delay_ms}ms</Badge>
                              )}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })()}
          </div>
        )}
      </Modal>
    </div>
  );
}
