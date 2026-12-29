import { useCallback, useEffect, useRef, useState } from "react";
import {
  Search,
  Pause,
  Play,
  Trash2,
  Download,
  RefreshCw,
  ScrollText,
} from "lucide-react";
import type { LogEntry } from "../types/ipc";
import { Badge } from "../components/UiPrimitives";

interface LogsPageProps {
  hasEmbeddedCore: boolean;
  onFetchLogs: (params?: {
    level?: string | null;
    source?: string | null;
    search?: string | null;
    limit?: number | null;
  }) => Promise<LogEntry[]>;
  onClearLogs: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

const LEVELS: { id: string; label: string }[] = [
  { id: "all", label: "全部" },
  { id: "info", label: "Info" },
  { id: "warn", label: "Warn" },
  { id: "error", label: "Error" },
  { id: "debug", label: "Debug" },
];

const SOURCE_LABELS: Record<string, string> = {
  app: "应用",
  pac: "PAC",
  sysproxy: "系统代理",
  discovery: "自动探测",
  mihomo: "路由内核",
};

function levelTone(level: string): "primary" | "warning" | "danger" | "muted" {
  switch (level) {
    case "error":
      return "danger";
    case "warn":
      return "warning";
    case "debug":
      return "muted";
    default:
      return "primary";
  }
}

function formatLogTime(tsMs: number): string {
  const d = new Date(tsMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  const ms = String(d.getMilliseconds()).padStart(3, "0");
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function LogsPage({
  hasEmbeddedCore,
  onFetchLogs,
  onClearLogs,
  onNotify,
}: LogsPageProps) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<string>("all");
  const [source, setSource] = useState<string>("all");
  const [search, setSearch] = useState<string>("");
  const [paused, setPaused] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(false);
  const listRef = useRef<HTMLDivElement | null>(null);

  const sources = [
    { id: "all", label: "全部来源" },
    { id: "app", label: "应用" },
    { id: "pac", label: "PAC" },
    { id: "sysproxy", label: "系统代理" },
    { id: "discovery", label: "自动探测" },
    ...(hasEmbeddedCore ? [{ id: "mihomo", label: "路由内核" }] : []),
  ];

  const loadLogs = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const items = await onFetchLogs({
          level: level === "all" ? null : level,
          source: source === "all" ? null : source,
          search: search.trim() ? search.trim() : null,
          limit: 500,
        });
        setLogs(items);
      } catch (err) {
        if (!silent) {
          onNotify("error", err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [level, source, search, onFetchLogs, onNotify],
  );

  useEffect(() => {
    void loadLogs(false);
  }, [loadLogs]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      void loadLogs(true);
    }, 2000);
    return () => window.clearInterval(timer);
  }, [paused, loadLogs]);

  const handleClear = async () => {
    try {
      await onClearLogs();
      setLogs([]);
      onNotify("success", "运行日志已清空");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleExport = () => {
    const lines = logs.map(
      (entry) =>
        `[${new Date(entry.timestamp_ms).toISOString()}] [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`,
    );
    const blob = new Blob([lines.join("\n") + "\n"], {
      type: "text/plain;charset=utf-8",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mei-logs-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.log`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    onNotify("success", `已导出 ${logs.length} 条日志`);
  };

  return (
    <div className="animate-fade-slide flex h-full min-h-[420px] flex-col gap-3.5">
      {/* Filter & Action Toolbar */}
      <section className="surface-card shrink-0 rounded-xl p-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Level pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {LEVELS.map((item) => {
              const active = level === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setLevel(item.id)}
                  className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-[var(--primary)] text-white"
                      : "bg-[var(--bg-app)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          {/* Right actions */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setPaused((v) => !v)}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              {paused ? (
                <>
                  <Play className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
                  <span>继续刷新</span>
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5 text-[var(--warning)]" strokeWidth={1.75} />
                  <span>暂停刷新</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => void loadLogs(false)}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
              title="立即刷新"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span className="hidden sm:inline">刷新</span>
            </button>

            <button
              type="button"
              onClick={handleExport}
              disabled={logs.length === 0}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span className="hidden sm:inline">导出 .log</span>
            </button>

            <button
              type="button"
              onClick={() => void handleClear()}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--danger)] hover:border-[var(--danger)]/40"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span className="hidden sm:inline">清空</span>
            </button>
          </div>
        </div>

        {/* Search + Source Filter Row */}
        <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
              strokeWidth={1.75}
            />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索日志关键字或来源模块..."
              className="app-input w-full rounded-lg py-1.5 pr-3 pl-8 text-xs"
            />
          </div>

          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="app-input rounded-lg px-2.5 py-1.5 text-xs sm:w-40"
          >
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>

          <span className="shrink-0 text-[11px] text-[var(--text-muted)]">
            共 {logs.length} 条 · {paused ? "已暂停" : "每 2s 自动刷新"}
          </span>
        </div>
      </section>

      {/* Log Stream Container */}
      <section className="surface-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl">
        <div
          ref={listRef}
          className="min-h-0 flex-1 overflow-y-auto divide-y divide-[var(--border-subtle)] font-mono text-[11px]"
        >
          {logs.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-14 text-[var(--text-muted)]">
              <ScrollText className="h-7 w-7 opacity-40" strokeWidth={1.5} />
              <p className="font-sans text-xs">暂无匹配的运行日志</p>
            </div>
          ) : (
            [...logs].reverse().map((entry) => (
              <div
                key={entry.id}
                className="flex flex-wrap items-start gap-x-2.5 gap-y-1 px-3.5 py-2 hover:bg-[var(--bg-hover)]/60 sm:flex-nowrap"
              >
                <span className="shrink-0 text-[var(--text-muted)]">
                  {formatLogTime(entry.timestamp_ms)}
                </span>
                <span className="shrink-0">
                  <Badge tone={levelTone(entry.level)}>{entry.level.toUpperCase()}</Badge>
                </span>
                <span className="shrink-0 rounded bg-[var(--bg-app)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                  {SOURCE_LABELS[entry.source] ?? entry.source}
                </span>
                <span className="min-w-0 flex-1 break-all text-[var(--text-primary)]">
                  {entry.message}
                </span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
