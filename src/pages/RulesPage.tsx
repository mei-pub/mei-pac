import { useEffect, useState } from "react";
import {
  Search,
  Plus,
  Trash2,
  ArrowLeft,
  ShieldCheck,
  Layers,
  Globe,
  CornerDownRight,
} from "lucide-react";
import type {
  AppGroup,
  AppStateSnapshot,
  RuleAction,
  RuleItem,
  RuleType,
} from "../types/ipc";
import { Badge, Modal, Switch } from "../components/UiPrimitives";

interface RulesPageProps {
  hasEmbeddedCore: boolean;
  snapshot: AppStateSnapshot;
  isNarrow: boolean;
  onSaveGroup: (group: AppGroup) => Promise<void>;
  onDeleteCustomGroup: (groupId: string) => Promise<void>;
  onToggleGroupEnabled: (groupId: string, enabled: boolean) => Promise<void>;
  onQuickAddRule: (params: {
    groupId: string;
    ruleType: RuleType;
    value: string;
    action: RuleAction;
    targetId: string | null;
  }) => Promise<void>;
}

const RULE_TYPE_LABELS: Record<RuleType, string> = {
  domain_suffix: "域名后缀",
  domain_exact: "精确域名",
  ip_cidr: "IP / CIDR",
  url_pattern: "URL 通配",
};

const SOURCE_LABELS = {
  preset: "内置预设",
  manual: "手动添加",
  discovery: "自动探测",
} as const;

export function RulesPage({
  hasEmbeddedCore,
  snapshot,
  isNarrow,
  onSaveGroup,
  onDeleteCustomGroup,
  onToggleGroupEnabled,
  onQuickAddRule,
}: RulesPageProps) {
  const [search, setSearch] = useState("");
  const [selectedGroupId, setSelectedGroupId] = useState<string>(
    snapshot.groups[0]?.id ?? "",
  );
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);

  // Add rule inline state
  const [newRuleType, setNewRuleType] = useState<RuleType>("domain_suffix");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [newRuleAction, setNewRuleAction] = useState<RuleAction>("proxy");

  // New group modal state
  const [createOpen, setCreateOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupCategory, setNewGroupCategory] = useState("自定义应用");

  useEffect(() => {
    if (!snapshot.groups.some((g) => g.id === selectedGroupId) && snapshot.groups.length > 0) {
      setSelectedGroupId(snapshot.groups[0].id);
    }
  }, [snapshot.groups, selectedGroupId]);

  const filteredGroups = snapshot.groups.filter((g) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      g.name.toLowerCase().includes(q) ||
      g.category.toLowerCase().includes(q) ||
      g.rules.some((r) => r.pattern.toLowerCase().includes(q))
    );
  });

  const selectedGroup =
    snapshot.groups.find((g) => g.id === selectedGroupId) ?? snapshot.groups[0] ?? null;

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
        label: `${p.name} (${p.protocol.toUpperCase()} ${p.host}:${p.port})`,
      }));

  const handleUpdateGroupTarget = async (targetId: string) => {
    if (!selectedGroup) return;
    await onSaveGroup({
      ...selectedGroup,
      target_id: targetId || null,
    });
  };

  const handleToggleRuleEnabled = async (rule: RuleItem) => {
    if (!selectedGroup) return;
    const updatedRules = selectedGroup.rules.map((r) =>
      r.id === rule.id ? { ...r, enabled: !r.enabled } : r,
    );
    await onSaveGroup({ ...selectedGroup, rules: updatedRules });
  };

  const handleToggleRuleAction = async (rule: RuleItem) => {
    if (!selectedGroup) return;
    const nextAction: RuleAction = rule.action === "proxy" ? "direct" : "proxy";
    const updatedRules = selectedGroup.rules.map((r) =>
      r.id === rule.id ? { ...r, action: nextAction } : r,
    );
    await onSaveGroup({ ...selectedGroup, rules: updatedRules });
  };

  const handleDeleteRule = async (ruleId: string) => {
    if (!selectedGroup) return;
    const updatedRules = selectedGroup.rules.filter((r) => r.id !== ruleId);
    await onSaveGroup({ ...selectedGroup, rules: updatedRules });
  };

  const handleAddRule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !newRulePattern.trim()) return;
    await onQuickAddRule({
      groupId: selectedGroup.id,
      ruleType: newRuleType,
      value: newRulePattern.trim(),
      action: newRuleAction,
      targetId: null,
    });
    setNewRulePattern("");
  };

  const handleCreateGroup = async () => {
    if (!newGroupName.trim()) return;
    const id = `custom-${Date.now()}`;
    await onSaveGroup({
      id,
      name: newGroupName.trim(),
      category: newGroupCategory.trim() || "自定义应用",
      icon: null,
      enabled: true,
      is_preset: false,
      target_id: null,
      rules: [],
    });
    setSelectedGroupId(id);
    setNewGroupName("");
    setCreateOpen(false);
    if (isNarrow) setMobileDetailOpen(true);
  };

  const showList = !isNarrow || !mobileDetailOpen;
  const showDetail = !isNarrow || mobileDetailOpen;

  return (
    <div className="animate-fade-slide flex h-full min-h-0 gap-4">
      {/* Left Master List */}
      {showList && (
        <div
          className={`surface-card flex min-h-0 flex-col overflow-hidden rounded-xl ${
            isNarrow ? "w-full" : "w-[272px] shrink-0"
          }`}
        >
          <div className="space-y-2 border-b border-[var(--border-subtle)] p-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--text-primary)]">
                智能连接分组 ({snapshot.groups.length})
              </span>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="btn-primary flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>新建分组</span>
              </button>
            </div>
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                strokeWidth={1.75}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜索分组或域名..."
                className="app-input w-full rounded-lg py-1.5 pr-2.5 pl-8 text-xs"
              />
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto p-2">
            {filteredGroups.map((group) => {
              const active = selectedGroup?.id === group.id;
              const enabledCount = group.rules.filter((r) => r.enabled).length;
              return (
                <div
                  key={group.id}
                  onClick={() => {
                    setSelectedGroupId(group.id);
                    if (isNarrow) setMobileDetailOpen(true);
                  }}
                  className={`flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 transition-colors ${
                    active
                      ? "bg-[var(--primary-soft)] text-[var(--text-primary)]"
                      : "hover:bg-[var(--bg-hover)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-medium text-[var(--text-primary)]">
                        {group.name}
                      </span>
                      {group.is_preset && <Badge tone="primary">Overlay</Badge>}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {group.category} · {enabledCount}/{group.rules.length} 条生效
                    </p>
                  </div>
                  <div onClick={(e) => e.stopPropagation()}>
                    <Switch
                      size="sm"
                      checked={group.enabled}
                      onChange={(enabled) => onToggleGroupEnabled(group.id, enabled)}
                      ariaLabel={`启用或禁用 ${group.name}`}
                    />
                  </div>
                </div>
              );
            })}
            {filteredGroups.length === 0 && (
              <p className="py-8 text-center text-xs text-[var(--text-muted)]">
                未找到匹配的规则分组
              </p>
            )}
          </div>
        </div>
      )}

      {/* Right Detail Pane */}
      {showDetail && (
        <div className="surface-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl">
          {selectedGroup ? (
            <>
              {/* Detail Header */}
              <div className="border-b border-[var(--border-subtle)] p-4">
                {isNarrow && (
                  <button
                    type="button"
                    onClick={() => setMobileDetailOpen(false)}
                    className="mb-2.5 flex cursor-pointer items-center gap-1 text-xs font-medium text-[var(--primary)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>返回分组列表</span>
                  </button>
                )}

                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                        {selectedGroup.name}
                      </h2>
                      <Badge tone={selectedGroup.is_preset ? "primary" : "muted"}>
                        {selectedGroup.is_preset ? "内置预设 · Overlay" : "自定义分组"}
                      </Badge>
                      <Badge tone="muted">{selectedGroup.category}</Badge>
                    </div>
                    {selectedGroup.is_preset && (
                      <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                        修改与新增规则以 Overlay 叠加层保存，后续预设升级不会覆盖您的自定义项。
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <Switch
                      checked={selectedGroup.enabled}
                      onChange={(enabled) => onToggleGroupEnabled(selectedGroup.id, enabled)}
                      ariaLabel="启用该分组"
                    />
                    {!selectedGroup.is_preset && (
                      <button
                        type="button"
                        onClick={async () => {
                          await onDeleteCustomGroup(selectedGroup.id);
                          setMobileDetailOpen(false);
                        }}
                        className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                        title="删除自定义分组"
                      >
                        <Trash2 className="h-4 w-4" strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                </div>

                {/* Exit Binding */}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <span className="flex items-center gap-1.5 text-xs text-[var(--text-secondary)]">
                    <CornerDownRight className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{hasEmbeddedCore ? "绑定策略通道：" : "绑定代理出口："}</span>
                  </span>
                  <select
                    value={selectedGroup.target_id ?? ""}
                    onChange={(e) => handleUpdateGroupTarget(e.target.value)}
                    className="app-input rounded-lg px-2.5 py-1 text-xs"
                  >
                    <option value="">
                      {hasEmbeddedCore ? "默认主端口路由" : "默认外部代理端口"}
                    </option>
                    {targetOptions.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Inline Add Rule Form */}
              <form
                onSubmit={handleAddRule}
                className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/60 px-4 py-2.5"
              >
                <select
                  value={newRuleType}
                  onChange={(e) => setNewRuleType(e.target.value as RuleType)}
                  className="app-input rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="domain_suffix">域名后缀</option>
                  <option value="domain_exact">精确域名</option>
                  <option value="ip_cidr">IP / CIDR</option>
                  <option value="url_pattern">URL 通配</option>
                </select>
                <input
                  type="text"
                  value={newRulePattern}
                  onChange={(e) => setNewRulePattern(e.target.value)}
                  placeholder="输入域名或规则，如 claude.ai"
                  className="app-input min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5 font-mono text-xs"
                />
                <select
                  value={newRuleAction}
                  onChange={(e) => setNewRuleAction(e.target.value as RuleAction)}
                  className="app-input rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="proxy">智能代理</option>
                  <option value="direct">例外直连</option>
                </select>
                <button
                  type="submit"
                  disabled={!newRulePattern.trim()}
                  className="btn-primary flex cursor-pointer items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>添加</span>
                </button>
              </form>

              {/* Rule List */}
              <div className="min-h-0 flex-1 divide-y divide-[var(--border-subtle)] overflow-y-auto">
                {selectedGroup.rules.map((rule) => (
                  <div
                    key={rule.id}
                    className={`flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs transition-colors hover:bg-[var(--bg-hover)] ${
                      rule.enabled ? "" : "opacity-55"
                    }`}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <Switch
                        size="sm"
                        checked={rule.enabled}
                        onChange={() => handleToggleRuleEnabled(rule)}
                        ariaLabel={`启用规则 ${rule.pattern}`}
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono font-medium text-[var(--text-primary)]">
                            {rule.pattern}
                          </span>
                          <Badge tone="muted">{RULE_TYPE_LABELS[rule.rule_type]}</Badge>
                          <Badge tone="muted">{SOURCE_LABELS[rule.source]}</Badge>
                        </div>
                        {rule.note && (
                          <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {rule.note}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {(() => {
                        const isBasePresetRule =
                          selectedGroup.is_preset && rule.source === "preset";
                        return (
                          <button
                            type="button"
                            disabled={isBasePresetRule}
                            onClick={() => {
                              if (!isBasePresetRule) handleToggleRuleAction(rule);
                            }}
                            title={
                              isBasePresetRule
                                ? "内置预设规则不可直接改写动作，请先禁用此条再新增一条例外规则"
                                : "点击切换智能代理 / 例外直连"
                            }
                            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                              isBasePresetRule
                                ? "cursor-not-allowed opacity-75"
                                : "cursor-pointer"
                            } ${
                              rule.action === "proxy"
                                ? "bg-[var(--success-soft)] text-[var(--success)]"
                                : "bg-[var(--muted-badge-bg)] text-[var(--text-secondary)]"
                            }`}
                          >
                            {rule.action === "proxy" ? (
                              <>
                                <ShieldCheck className="h-3 w-3" strokeWidth={1.75} />
                                <span>智能代理</span>
                              </>
                            ) : (
                              <>
                                <Globe className="h-3 w-3" strokeWidth={1.75} />
                                <span>例外直连</span>
                              </>
                            )}
                          </button>
                        );
                      })()}

                      {!(selectedGroup.is_preset && rule.source === "preset") && (
                        <button
                          type="button"
                          onClick={() => handleDeleteRule(rule.id)}
                          className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          title="删除规则"
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      )}
                    </div>
                  </div>
                ))}

                {selectedGroup.rules.length === 0 && (
                  <div className="flex flex-col items-center justify-center py-12 text-center">
                    <Layers
                      className="h-8 w-8 text-[var(--text-muted)]/50"
                      strokeWidth={1.5}
                    />
                    <p className="mt-2 text-xs text-[var(--text-muted)]">
                      当前分组暂无规则，可在上方输入框直接添加。
                    </p>
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="flex flex-1 items-center justify-center p-8 text-xs text-[var(--text-muted)]">
              请选择或创建一个智能连接分组
            </div>
          )}
        </div>
      )}

      {/* Create Custom Group Modal */}
      <Modal
        open={createOpen}
        title="新建智能连接分组"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setCreateOpen(false)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={!newGroupName.trim()}
              onClick={handleCreateGroup}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              创建分组
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              分组名称
            </label>
            <input
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="例如：公司研发服务 / 流媒体"
              className="app-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
              分类标签
            </label>
            <input
              type="text"
              value={newGroupCategory}
              onChange={(e) => setNewGroupCategory(e.target.value)}
              placeholder="例如：开发工具"
              className="app-input w-full rounded-lg px-3 py-2 text-xs"
            />
          </div>
        </div>
      </Modal>
    </div>
  );
}
