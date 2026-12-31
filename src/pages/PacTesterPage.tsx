import { useEffect, useMemo, useState } from "react";
import {
  Play,
  Copy,
  Check,
  RefreshCw,
  ShieldAlert,
  Terminal,
  CheckCircle2,
  Layers,
  Search,
  ChevronDown,
  ChevronRight,
  ArrowDown,
} from "lucide-react";
import type { PacEvalResult, PacStructuredPreview, ProxyMode, RuleType } from "../types/ipc";
import { Badge } from "../components/UiPrimitives";

interface PacTesterPageProps {
  pacRevision: number;
  pacUrl: string;
  onLoadPacScript: () => Promise<string>;
  onLoadStructuredPreview: () => Promise<PacStructuredPreview>;
  onEvaluateUrl: (rawUrl: string) => Promise<PacEvalResult>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

const MODE_LABELS: Record<ProxyMode, string> = {
  whitelist: "智能连接（白名单优先）",
  global: "全局代理",
  direct: "直连暂停",
};

const RULE_TYPE_LABELS: Record<RuleType, string> = {
  domain_exact: "精确域名",
  domain_suffix: "域名后缀",
  ip_cidr: "IP / CIDR",
  url_pattern: "URL 模式",
  process_name: "进程名",
};

export function PacTesterPage({
  pacRevision,
  pacUrl,
  onLoadPacScript,
  onLoadStructuredPreview,
  onEvaluateUrl,
  onNotify,
}: PacTesterPageProps) {
  const [rawUrl, setRawUrl] = useState("https://api.github.com/repos/tauri-apps/tauri");
  const [evalResult, setEvalResult] = useState<PacEvalResult | null>(null);
  const [evaluating, setEvaluating] = useState(false);

  const [activeTab, setActiveTab] = useState<"visual" | "source">("visual");
  const [previewSearch, setPreviewSearch] = useState("");
  const [collapsedStages, setCollapsedStages] = useState<Record<string, boolean>>({});

  const [structured, setStructured] = useState<PacStructuredPreview | null>(null);
  const [script, setScript] = useState("");
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  const fetchPreviewData = async () => {
    setLoadingPreview(true);
    try {
      const [content, visual] = await Promise.all([
        onLoadPacScript(),
        onLoadStructuredPreview(),
      ]);
      setScript(content);
      setStructured(visual);
    } finally {
      setLoadingPreview(false);
    }
  };

  useEffect(() => {
    fetchPreviewData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pacRevision]);

  const handleEvaluate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rawUrl.trim()) return;
    setEvaluating(true);
    try {
      const res = await onEvaluateUrl(rawUrl.trim());
      setEvalResult(res);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setEvaluating(false);
    }
  };

  const handleCopyScript = () => {
    navigator.clipboard?.writeText(script).catch(() => {});
    setCopiedScript(true);
    onNotify("success", "已复制 PAC 脚本内容");
    setTimeout(() => setCopiedScript(false), 1500);
  };

  const toggleStageCollapse = (stageId: string) => {
    setCollapsedStages((prev) => ({ ...prev, [stageId]: !prev[stageId] }));
  };

  const filteredStages = useMemo(() => {
    if (!structured) return [];
    const q = previewSearch.trim().toLowerCase();
    return structured.stages.map((stage) => {
      if (!q) return stage;
      const matchedRules = stage.rules.filter(
        (r) =>
          r.pattern.toLowerCase().includes(q) ||
          r.group_name.toLowerCase().includes(q) ||
          r.target_directive.toLowerCase().includes(q) ||
          RULE_TYPE_LABELS[r.rule_type].toLowerCase().includes(q),
      );
      return { ...stage, rules: matchedRules };
    });
  }, [structured, previewSearch]);

  const isDirect = evalResult?.decision.toUpperCase() === "DIRECT";

  return (
    <div className="animate-fade-slide space-y-5">
      {/* Browser-Accurate URL Tester */}
      <section className="surface-card rounded-xl p-4">
        <div className="mb-3">
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            浏览器等效 PAC 命中测试
          </h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            严格模拟现代浏览器对 HTTPS 请求的路径剥离行为（仅保留协议与主机），确保测试结果与真实访问一致。
          </p>
        </div>

        <form onSubmit={handleEvaluate} className="flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={rawUrl}
            onChange={(e) => setRawUrl(e.target.value)}
            placeholder="输入完整 URL，例如 https://api.github.com/v3/users"
            className="app-input min-w-[220px] flex-1 rounded-lg px-3 py-2 font-mono text-xs"
          />
          <button
            type="submit"
            disabled={evaluating || !rawUrl.trim()}
            className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium"
          >
            <Play className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>{evaluating ? "计算中..." : "测试命中"}</span>
          </button>
        </form>

        {evalResult && (
          <div className="mt-4 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className={`h-4 w-4 ${isDirect ? "text-[var(--text-muted)]" : "text-[var(--success)]"}`}
                  strokeWidth={1.5}
                />
                <span className="font-semibold text-[var(--text-primary)]">路由决策：</span>
                <Badge tone={isDirect ? "muted" : "success"}>{evalResult.decision}</Badge>
              </div>
              {evalResult.matched_rule ? (
                <Badge tone="primary">命中规则：{evalResult.matched_rule}</Badge>
              ) : (
                <Badge tone="muted">未命中规则 · 默认直连兜底</Badge>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-secondary)]">
              <span className="text-[var(--text-muted)]">PAC 实际接收 URL：</span>
              <code className="rounded bg-[var(--bg-surface)] px-2 py-0.5 font-mono text-[var(--text-primary)]">
                {evalResult.normalized_url}
              </code>
            </div>

            {evalResult.https_path_stripped && (
              <div className="flex items-start gap-2 rounded-lg bg-[var(--warning-soft)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
                <ShieldAlert
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                  strokeWidth={1.5}
                />
                <span>
                  已触发浏览器 HTTPS 路径剥离：出于隐私保护，浏览器不会把 HTTPS 路径与查询参数传给 PAC，因此仅基于主机名匹配。
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Dual-View PAC Preview Card */}
      <section className="surface-card overflow-hidden rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-0.5">
              <button
                type="button"
                onClick={() => setActiveTab("visual")}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "visual"
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Layers className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>可视化规则视图</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab("source")}
                className={`flex cursor-pointer items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                  activeTab === "source"
                    ? "bg-[var(--primary)] text-white"
                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Terminal className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>PAC 源码视图</span>
              </button>
            </div>
            <Badge tone="muted">rev #{pacRevision}</Badge>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingPreview}
              onClick={fetchPreviewData}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingPreview ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
              <span>刷新</span>
            </button>
            {activeTab === "source" && (
              <button
                type="button"
                onClick={handleCopyScript}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              >
                {copiedScript ? (
                  <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.5} />
                ) : (
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>{copiedScript ? "已复制" : "复制脚本"}</span>
              </button>
            )}
          </div>
        </div>

        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-4 py-2 font-mono text-[11px] text-[var(--text-muted)]">
          PAC 地址：{pacUrl}
        </div>

        {activeTab === "visual" ? (
          <div className="space-y-4 p-4">
            {/* Summary & Search Bar */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {structured && (
                  <>
                    <Badge tone="primary">{MODE_LABELS[structured.proxy_mode]}</Badge>
                    <Badge tone="muted">生效规则 {structured.total_rules} 条</Badge>
                    <Badge tone="muted">默认出口 {structured.default_directive}</Badge>
                    <Badge tone="muted">兜底 {structured.fallback_directive}</Badge>
                  </>
                )}
              </div>

              <div className="relative w-full sm:w-64">
                <Search
                  className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                  strokeWidth={1.5}
                />
                <input
                  type="text"
                  value={previewSearch}
                  onChange={(e) => setPreviewSearch(e.target.value)}
                  placeholder="过滤域名、分组或目标出口..."
                  className="app-input w-full rounded-lg py-1.5 pr-2.5 pl-8 text-xs"
                />
              </div>
            </div>

            {/* Priority Waterfall Cards */}
            <div className="space-y-2.5">
              {filteredStages.map((stage, idx) => {
                const collapsed = Boolean(collapsedStages[stage.id]);
                const stageTone =
                  stage.id === "proxy_rules"
                    ? "success"
                    : stage.id === "direct_exceptions"
                      ? "warning"
                      : stage.id === "lan_bypass"
                        ? "primary"
                        : "muted";
                const hasRules = stage.rules.length > 0;
                return (
                  <div key={stage.id}>
                    <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)]/45">
                      <button
                        type="button"
                        onClick={() => hasRules && toggleStageCollapse(stage.id)}
                        className={`flex w-full items-start justify-between gap-3 px-3.5 py-3 text-left ${
                          hasRules ? "cursor-pointer hover:bg-[var(--bg-hover)]" : "cursor-default"
                        }`}
                      >
                        <div className="flex min-w-0 items-start gap-2.5">
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[var(--primary-soft)] font-mono text-[11px] font-semibold text-[var(--primary)]">
                            {stage.order}
                          </span>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-semibold text-[var(--text-primary)]">
                                {stage.title}
                              </span>
                              <Badge tone={stageTone}>{stage.action_summary}</Badge>
                              {stage.id !== "fallback" && (
                                <Badge tone="muted">{stage.rules.length} 条</Badge>
                              )}
                            </div>
                            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                              {stage.description}
                            </p>
                          </div>
                        </div>

                        {hasRules && (
                          <span className="mt-0.5 shrink-0 text-[var(--text-muted)]">
                            {collapsed ? (
                              <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
                            ) : (
                              <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
                            )}
                          </span>
                        )}
                      </button>

                      {hasRules && !collapsed && (
                        <div className="max-h-64 divide-y divide-[var(--border-subtle)] overflow-y-auto border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                          {stage.rules.map((rule, rIdx) => (
                            <div
                              key={`${stage.id}-${rule.pattern}-${rIdx}`}
                              className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs hover:bg-[var(--bg-hover)]"
                            >
                              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                                <span className="truncate font-mono font-medium text-[var(--text-primary)]">
                                  {rule.pattern}
                                </span>
                                <Badge tone="muted">{RULE_TYPE_LABELS[rule.rule_type]}</Badge>
                                <Badge tone="primary">{rule.group_name}</Badge>
                              </div>
                              <Badge tone={rule.action === "proxy" ? "success" : "muted"}>
                                {rule.target_directive}
                              </Badge>
                            </div>
                          ))}
                        </div>
                      )}

                      {!hasRules && stage.id !== "fallback" && (
                        <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-[11px] text-[var(--text-muted)]">
                          {previewSearch.trim()
                            ? "当前过滤条件下此阶段无匹配规则。"
                            : "当前未配置此阶段规则，评估将自动进入下一优先级。"}
                        </div>
                      )}
                    </div>

                    {idx < filteredStages.length - 1 && (
                      <div className="flex justify-center py-1 text-[var(--text-muted)]/60">
                        <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                      </div>
                    )}
                  </div>
                );
              })}

              {!structured && (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">
                  正在加载可视化 PAC 规则视图...
                </div>
              )}
            </div>
          </div>
        ) : (
          <pre className="max-h-[460px] overflow-auto bg-[var(--bg-app)] p-4 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
            {script || "// 正在加载 PAC 脚本..."}
          </pre>
        )}
      </section>
    </div>
  );
}
