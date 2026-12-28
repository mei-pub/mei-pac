import { useEffect, useState } from "react";
import { Play, Copy, Check, RefreshCw, ShieldAlert, Terminal, CheckCircle2 } from "lucide-react";
import type { PacEvalResult } from "../types/ipc";
import { Badge } from "../components/UiPrimitives";

interface PacTesterPageProps {
  pacRevision: number;
  pacUrl: string;
  onLoadPacScript: () => Promise<string>;
  onEvaluateUrl: (rawUrl: string) => Promise<PacEvalResult>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

export function PacTesterPage({
  pacRevision,
  pacUrl,
  onLoadPacScript,
  onEvaluateUrl,
  onNotify,
}: PacTesterPageProps) {
  const [rawUrl, setRawUrl] = useState("https://api.github.com/repos/tauri-apps/tauri");
  const [evalResult, setEvalResult] = useState<PacEvalResult | null>(null);
  const [evaluating, setEvaluating] = useState(false);

  const [script, setScript] = useState("");
  const [loadingScript, setLoadingScript] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  const fetchScript = async () => {
    setLoadingScript(true);
    try {
      const content = await onLoadPacScript();
      setScript(content);
    } finally {
      setLoadingScript(false);
    }
  };

  useEffect(() => {
    fetchScript();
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
            <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{evaluating ? "计算中..." : "测试命中"}</span>
          </button>
        </form>

        {evalResult && (
          <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3.5 text-xs space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className={`h-4 w-4 ${isDirect ? "text-[var(--text-muted)]" : "text-[var(--success)]"}`}
                  strokeWidth={1.75}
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
                  strokeWidth={1.75}
                />
                <span>
                  已触发浏览器 HTTPS 路径剥离：出于隐私保护，浏览器不会把 HTTPS 路径与查询参数传给 PAC，因此仅基于主机名匹配。
                </span>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Readonly PAC Script Preview */}
      <section className="surface-card overflow-hidden rounded-xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-4 py-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
            <h3 className="text-sm font-semibold text-[var(--text-primary)]">
              PAC 脚本源码预览（只读）
            </h3>
            <Badge tone="muted">rev #{pacRevision}</Badge>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loadingScript}
              onClick={fetchScript}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingScript ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span>刷新</span>
            </button>
            <button
              type="button"
              onClick={handleCopyScript}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              {copiedScript ? (
                <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              <span>{copiedScript ? "已复制" : "复制脚本"}</span>
            </button>
          </div>
        </div>

        <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-app)]/70 px-4 py-2 font-mono text-[11px] text-[var(--text-muted)]">
          PAC 地址：{pacUrl}
        </div>

        <pre className="max-h-[420px] overflow-auto bg-[var(--bg-app)] p-4 font-mono text-[11px] leading-relaxed text-[var(--text-primary)]">
          {script || "// 正在加载 PAC 脚本..."}
        </pre>
      </section>
    </div>
  );
}
