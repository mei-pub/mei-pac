import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Cpu,
  Network,
  Pause,
  Play,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import type { MihomoConnectionsSnapshot, TrafficSample } from "../types/ipc";
import { Badge } from "../components/UiPrimitives";

interface ConnectionsPageProps {
  mihomoRunning: boolean;
  onFetchConnections: () => Promise<MihomoConnectionsSnapshot>;
  onFetchTrafficHistory: () => Promise<TrafficSample[]>;
  onCloseConnection: (id: string) => Promise<void>;
  onCloseAllConnections: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatSpeed(bps: number): string {
  return `${formatBytes(bps)}/s`;
}

export function TrafficAreaChart({
  samples,
  height = 176,
}: {
  samples: TrafficSample[];
  height?: number;
}) {
  const width = 640;
  const padTop = 14;
  const padBottom = 22;
  const padLeft = 8;
  const padRight = 8;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;

  const series = useMemo(() => {
    const padded: TrafficSample[] =
      samples.length >= 2
        ? samples
        : [
            {
              timestamp_ms: Date.now() - 1000,
              up_bps: 0,
              down_bps: 0,
              upload_total: 0,
              download_total: 0,
              memory_bytes: 0,
            },
            {
              timestamp_ms: Date.now(),
              up_bps: samples[0]?.up_bps ?? 0,
              down_bps: samples[0]?.down_bps ?? 0,
              upload_total: samples[0]?.upload_total ?? 0,
              download_total: samples[0]?.download_total ?? 0,
              memory_bytes: samples[0]?.memory_bytes ?? 0,
            },
          ];

    const maxVal = Math.max(
      1024,
      ...padded.map((s) => Math.max(s.down_bps, s.up_bps)),
    );
    const stepX = plotW / Math.max(1, padded.length - 1);

    const buildPaths = (getter: (s: TrafficSample) => number) => {
      const pts = padded.map((s, idx) => {
        const x = padLeft + idx * stepX;
        const y = padTop + plotH - (getter(s) / maxVal) * plotH;
        return [x, y] as const;
      });
      const line = pts
        .map(([x, y], i) => `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`)
        .join(" ");
      const baseY = (padTop + plotH).toFixed(1);
      const firstX = pts[0][0].toFixed(1);
      const lastX = pts[pts.length - 1][0].toFixed(1);
      const area = `${line} L${lastX},${baseY} L${firstX},${baseY} Z`;
      return { line, area };
    };

    return {
      maxVal,
      down: buildPaths((s) => s.down_bps),
      up: buildPaths((s) => s.up_bps),
    };
  }, [samples, plotW, plotH]);

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full overflow-visible"
        style={{ height }}
        role="img"
        aria-label="近 60 秒实时上传与下载速率趋势图"
      >
        <defs>
          <linearGradient id="meiDownGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0.02" />
          </linearGradient>
          <linearGradient id="meiUpGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--success)" stopOpacity="0.24" />
            <stop offset="100%" stopColor="var(--success)" stopOpacity="0.02" />
          </linearGradient>
        </defs>

        {/* Horizontal grid lines */}
        {[0, 0.5, 1].map((ratio) => {
          const y = padTop + plotH * ratio;
          const labelVal = series.maxVal * (1 - ratio);
          return (
            <g key={ratio}>
              <line
                x1={padLeft}
                y1={y}
                x2={width - padRight}
                y2={y}
                stroke="var(--border-subtle)"
                strokeDasharray="3 3"
                strokeWidth="1"
              />
              <text
                x={width - padRight}
                y={Math.max(10, y - 3)}
                textAnchor="end"
                className="fill-[var(--text-muted)] font-mono text-[10px]"
              >
                {formatSpeed(labelVal)}
              </text>
            </g>
          );
        })}

        {/* Download area & line */}
        <path d={series.down.area} fill="url(#meiDownGrad)" />
        <path
          d={series.down.line}
          fill="none"
          stroke="var(--primary)"
          strokeWidth="2"
          strokeLinejoin="round"
        />

        {/* Upload area & line */}
        <path d={series.up.area} fill="url(#meiUpGrad)" />
        <path
          d={series.up.line}
          fill="none"
          stroke="var(--success)"
          strokeWidth="1.75"
          strokeLinejoin="round"
        />

        {/* Bottom axis caption */}
        <text
          x={padLeft}
          y={height - 4}
          className="fill-[var(--text-muted)] text-[10px]"
        >
          60 秒前
        </text>
        <text
          x={width - padRight}
          y={height - 4}
          textAnchor="end"
          className="fill-[var(--text-muted)] text-[10px]"
        >
          当前
        </text>
      </svg>
    </div>
  );
}

export function ConnectionsPage({
  mihomoRunning,
  onFetchConnections,
  onFetchTrafficHistory,
  onCloseConnection,
  onCloseAllConnections,
  onNotify,
}: ConnectionsPageProps) {
  const [snapshot, setSnapshot] = useState<MihomoConnectionsSnapshot>({
    download_total: 0,
    upload_total: 0,
    memory: 0,
    connections: [],
  });
  const [history, setHistory] = useState<TrafficSample[]>([]);
  const [search, setSearch] = useState("");
  const [paused, setPaused] = useState(false);
  const [loading, setLoading] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [closingAll, setClosingAll] = useState(false);

  const refresh = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      try {
        const [conns, hist] = await Promise.all([
          onFetchConnections(),
          onFetchTrafficHistory(),
        ]);
        setSnapshot(conns);
        setHistory(hist);
      } catch (err) {
        if (!silent) {
          onNotify("error", err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [onFetchConnections, onFetchTrafficHistory, onNotify],
  );

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  useEffect(() => {
    if (paused) return;
    const timer = window.setInterval(() => {
      void refresh(true);
    }, 1500);
    return () => window.clearInterval(timer);
  }, [paused, refresh]);

  const latest = history[history.length - 1] ?? null;

  const filteredConnections = useMemo(() => {
    const kw = search.trim().toLowerCase();
    if (!kw) return snapshot.connections;
    return snapshot.connections.filter(
      (c) =>
        c.host.toLowerCase().includes(kw) ||
        c.dst_port.toLowerCase().includes(kw) ||
        c.rule.toLowerCase().includes(kw) ||
        c.network.toLowerCase().includes(kw) ||
        c.chains.some((ch) => ch.toLowerCase().includes(kw)),
    );
  }, [snapshot.connections, search]);

  const handleCloseOne = async (id: string) => {
    setClosingId(id);
    try {
      await onCloseConnection(id);
      setSnapshot((prev) => ({
        ...prev,
        connections: prev.connections.filter((c) => c.id !== id),
      }));
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setClosingId(null);
    }
  };

  const handleCloseAll = async () => {
    setClosingAll(true);
    try {
      await onCloseAllConnections();
      setSnapshot((prev) => ({ ...prev, connections: [] }));
      onNotify("success", "已断开全部活跃连接");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setClosingAll(false);
    }
  };

  return (
    <div className="animate-fade-slide space-y-4">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>实时下载</span>
            <ArrowDown className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.75} />
          </div>
          <p className="mt-1.5 font-mono text-base font-semibold text-[var(--text-primary)]">
            {formatSpeed(latest?.down_bps ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            累计 {formatBytes(snapshot.download_total)}
          </p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>实时上传</span>
            <ArrowUp className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
          </div>
          <p className="mt-1.5 font-mono text-base font-semibold text-[var(--text-primary)]">
            {formatSpeed(latest?.up_bps ?? 0)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            累计 {formatBytes(snapshot.upload_total)}
          </p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>内核内存</span>
            <Cpu className="h-3.5 w-3.5 text-[var(--warning)]" strokeWidth={1.75} />
          </div>
          <p className="mt-1.5 font-mono text-base font-semibold text-[var(--text-primary)]">
            {formatBytes(snapshot.memory)}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            {mihomoRunning ? "内核运行正常" : "内核未运行"}
          </p>
        </div>

        <div className="surface-card rounded-xl p-3.5">
          <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
            <span>活跃连接</span>
            <Network className="h-3.5 w-3.5 text-[var(--primary)]" strokeWidth={1.75} />
          </div>
          <p className="mt-1.5 font-mono text-base font-semibold text-[var(--text-primary)]">
            {snapshot.connections.length}
          </p>
          <p className="mt-1 text-[11px] text-[var(--text-muted)]">
            {paused ? "已暂停监控" : "实时采样中"}
          </p>
        </div>
      </div>

      {/* 60s Real-Time Traffic Chart */}
      <section className="surface-card rounded-xl p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              近 60 秒实时速率
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              每秒采样内置路由内核上下行字节速率
            </p>
          </div>
          <div className="flex items-center gap-3 text-[11px]">
            <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <span className="h-2 w-2 rounded-full bg-[var(--primary)]" />
              下载速率
            </span>
            <span className="flex items-center gap-1.5 text-[var(--text-secondary)]">
              <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
              上传速率
            </span>
            <button
              type="button"
              onClick={() => setPaused((v) => !v)}
              className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium"
            >
              {paused ? (
                <>
                  <Play className="h-3 w-3 text-[var(--success)]" strokeWidth={1.75} />
                  <span>继续</span>
                </>
              ) : (
                <>
                  <Pause className="h-3 w-3 text-[var(--warning)]" strokeWidth={1.75} />
                  <span>暂停</span>
                </>
              )}
            </button>
          </div>
        </div>

        <TrafficAreaChart samples={history} height={172} />
      </section>

      {/* Active Connections Table */}
      <section className="surface-card rounded-xl p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              活跃连接列表
            </h2>
            <Badge tone="muted">{filteredConnections.length}</Badge>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]"
                strokeWidth={1.75}
              />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="筛选主机、规则或代理链..."
                className="app-input w-48 rounded-lg py-1.5 pr-3 pl-8 text-xs sm:w-60"
              />
            </div>

            <button
              type="button"
              onClick={() => void refresh(false)}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span className="hidden sm:inline">刷新</span>
            </button>

            <button
              type="button"
              disabled={closingAll || snapshot.connections.length === 0}
              onClick={() => void handleCloseAll()}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-[var(--danger)] hover:border-[var(--danger)]/40 disabled:opacity-50"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>断开全部连接</span>
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[11px] font-medium text-[var(--text-muted)]">
                <th className="py-2 pr-3">目标主机</th>
                <th className="py-2 pr-3">协议</th>
                <th className="py-2 pr-3">命中规则</th>
                <th className="py-2 pr-3">代理链</th>
                <th className="py-2 pr-3 text-right">上传 / 下载</th>
                <th className="py-2 text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {filteredConnections.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="py-10 text-center text-xs text-[var(--text-muted)]"
                  >
                    {mihomoRunning ? "当前无匹配活跃连接" : "内置路由内核未运行"}
                  </td>
                </tr>
              ) : (
                filteredConnections.map((conn) => {
                  const chainDisplay = conn.chains
                    .map((c) => c.split("::").pop() ?? c)
                    .join(" → ");
                  return (
                    <tr
                      key={conn.id}
                      className="hover:bg-[var(--bg-hover)]/60"
                    >
                      <td className="max-w-[220px] truncate py-2 pr-3 font-mono text-[11px] text-[var(--text-primary)]">
                        {conn.host}
                        {conn.dst_port ? `:${conn.dst_port}` : ""}
                      </td>
                      <td className="py-2 pr-3">
                        <Badge tone="muted">
                          {(conn.network || "tcp").toUpperCase()}
                        </Badge>
                      </td>
                      <td className="max-w-[180px] truncate py-2 pr-3 font-mono text-[11px] text-[var(--text-secondary)]">
                        {conn.rule || "--"}
                      </td>
                      <td className="max-w-[180px] truncate py-2 pr-3 text-[11px] text-[var(--text-secondary)]">
                        {chainDisplay || "DIRECT"}
                      </td>
                      <td className="py-2 pr-3 text-right font-mono text-[11px] whitespace-nowrap text-[var(--text-secondary)]">
                        <span className="text-[var(--success)]">
                          ↑ {formatBytes(conn.upload)}
                        </span>
                        <span className="mx-1 text-[var(--text-muted)]">/</span>
                        <span className="text-[var(--primary)]">
                          ↓ {formatBytes(conn.download)}
                        </span>
                      </td>
                      <td className="py-2 text-right">
                        <button
                          type="button"
                          disabled={closingId === conn.id}
                          onClick={() => void handleCloseOne(conn.id)}
                          title="断开此连接"
                          className="inline-flex cursor-pointer items-center justify-center rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-40"
                        >
                          <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
