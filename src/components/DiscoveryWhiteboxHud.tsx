import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Radio,
  GitBranch,
  ZoomIn,
  ZoomOut,
  Scan,
  Maximize2,
  X,
  Square,
  Pause,
  Play,
} from "lucide-react";
import type {
  AppGroup,
  DiscoveryTelemetrySnapshot,
  LiveProbeEvent,
  ProbeStatus,
} from "../types/ipc";
import {
  DISCOVERY_STATUS_META,
  DiscoveryResultTable,
  formatDiscoveryProcessName,
  isDiscoveryDirectBlocked,
  isDiscoveryPruneRecommended,
  isDiscoveryRecommended,
  type DiscoveryTargetOption,
} from "./DiscoveryResultTable";

interface DiscoveryWhiteboxHudProps {
  standalone?: boolean;
  telemetry: DiscoveryTelemetrySnapshot;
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
  onOpenStandaloneWindow?: () => void;
  onCloseStandalone?: () => void;
  onStopDiscovery?: () => Promise<void>;
}

// Colorblind-safe (Okabe-Ito inspired: Amber / Sky Blue / Magenta / Slate)
type NodeHealthState = "recommended" | "direct_ok" | "both_blocked" | "probing";

const NODE_PALETTE: Record<
  NodeHealthState,
  { label: string; color: string; stroke: string; dash?: string }
> = {
  recommended: {
    label: "建议代理（直连受阻 · 代理可通）",
    color: "#f59e0b",
    stroke: "rgba(245,158,11,0.75)",
    dash: "6 4",
  },
  direct_ok: {
    label: "直连正常",
    color: "#38bdf8",
    stroke: "rgba(56,189,248,0.55)",
  },
  both_blocked: {
    label: "双路受阻",
    color: "#e879f9",
    stroke: "rgba(232,121,249,0.75)",
    dash: "2 4",
  },
  probing: {
    label: "探测中",
    color: "#94a3b8",
    stroke: "rgba(148,163,184,0.45)",
    dash: "3 3",
  },
};

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
  "com.hk", "org.hk", "co.jp", "ne.jp", "or.jp", "com.tw", "org.tw", "com.au", "com.sg",
  "com.my", "com.br", "com.mx", "co.kr", "co.nz", "co.in", "co.za",
]);

function toApexDomain(host: string): string {
  const clean = host.trim().toLowerCase().replace(/\.$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function toLevel2Group(host: string): { key: string; label: string } {
  const clean = host.trim().toLowerCase().replace(/\.$/, "");
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(clean);
  if (ipv4) {
    return { key: `ip16:${ipv4[1]}.${ipv4[2]}`, label: `${ipv4[1]}.${ipv4[2]}.*.*` };
  }
  if (clean.includes(":")) {
    return { key: `ip6:${clean}`, label: clean };
  }
  const apex = toApexDomain(clean);
  return { key: `apex:${apex}`, label: `*.${apex}` };
}

function classifyNodeState(directStatus: ProbeStatus, proxyStatus: ProbeStatus): NodeHealthState {
  if (directStatus === "pending") return "probing";
  const dFail = DISCOVERY_STATUS_META[directStatus]?.isFail ?? false;
  if (!dFail) return "direct_ok";
  if (proxyStatus === "reachable") return "recommended";
  if (proxyStatus === "pending") return "probing";
  return "both_blocked";
}

const STATE_PRIORITY: Record<NodeHealthState, number> = {
  recommended: 3,
  both_blocked: 2,
  probing: 1,
  direct_ok: 0,
};

interface TreeLeafNode {
  id: string;
  host: string;
  sub: string;
  protocol: string;
  port: number;
  state: NodeHealthState;
  y: number;
}

interface TreeDomainNode {
  id: string;
  label: string;
  state: NodeHealthState;
  expanded: boolean;
  children: TreeLeafNode[];
  y: number;
}

interface TreeProcNode {
  id: string;
  name: string;
  parent: string | null;
  totalConns: number;
  state: NodeHealthState;
  expanded: boolean;
  domains: TreeDomainNode[];
  y: number;
}

function renderStatusShape(state: NodeHealthState, cx: number, cy: number) {
  const color = NODE_PALETTE[state].color;
  if (state === "recommended") {
    return (
      <polygon
        points={`${cx},${cy - 5} ${cx + 5},${cy} ${cx},${cy + 5} ${cx - 5},${cy}`}
        fill={color}
      />
    );
  }
  if (state === "direct_ok") {
    return <circle cx={cx} cy={cy} r={4} fill={color} />;
  }
  if (state === "both_blocked") {
    return <circle cx={cx} cy={cy} r={4.5} fill="none" stroke={color} strokeWidth={2} />;
  }
  return (
    <circle
      cx={cx}
      cy={cy}
      r={4}
      fill="none"
      stroke={color}
      strokeDasharray="2 2"
      strokeWidth={1.5}
    />
  );
}

export function DiscoveryWhiteboxHud({
  standalone = false,
  telemetry,
  groups,
  targetOptions,
  defaultNewGroupName,
  onApplySuggestions,
  onPruneRules,
  onOpenStandaloneWindow,
  onCloseStandalone,
  onStopDiscovery,
}: DiscoveryWhiteboxHudProps) {
  const isPrune = telemetry.mode === "prune";
  const [selectedProcess, setSelectedProcess] = useState<string | null>(null);
  const [paused, setPaused] = useState(false);
  const [frozenEvents, setFrozenEvents] = useState<LiveProbeEvent[] | null>(null);

  // Explicit user expand/collapse overrides for Level 1 (Process) & Level 2 (Domain/IP Group)
  const [procExpandOverrides, setProcExpandOverrides] = useState<Record<string, boolean>>({});
  const [domainExpanded, setDomainExpanded] = useState<Record<string, boolean>>({});

  const activeEvents = paused && frozenEvents ? frozenEvents : telemetry.events;

  const togglePause = () => {
    if (!paused) {
      setFrozenEvents(telemetry.events);
      setPaused(true);
    } else {
      setFrozenEvents(null);
      setPaused(false);
    }
  };

  // Interactive pan & zoom state for SVG topology
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scale, setScale] = useState<number>(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const dragOriginRef = useRef<{
    x: number;
    y: number;
    panX: number;
    panY: number;
    moved: boolean;
  } | null>(null);
  const autoFittedRef = useRef(false);

  const visibleBase = useMemo(() => {
    if (!telemetry.target_app) return activeEvents;
    return activeEvents.filter((e) => e.matched_target_app);
  }, [activeEvents, telemetry.target_app]);

  const stats = useMemo(() => {
    const procs = new Set<string>();
    let blocked = 0;
    let recommended = 0;
    for (const ev of visibleBase) {
      procs.add(formatDiscoveryProcessName(ev));
      if (isDiscoveryDirectBlocked(ev)) blocked += 1;
      if (isPrune ? isDiscoveryPruneRecommended(ev) : isDiscoveryRecommended(ev)) {
        recommended += 1;
      }
    }
    return {
      total: visibleBase.length,
      blocked,
      recommended,
      processCount: procs.size,
    };
  }, [visibleBase, isPrune]);

  // Build true 3-level Tree Layout (Col 1: Process -> Col 2: Apex/IP Group -> Col 3: Concrete Requests)
  // Zero crossing curves!
  const treeLayout = useMemo(() => {
    const procBuckets = new Map<
      string,
      {
        name: string;
        parent: string | null;
        totalConns: number;
        state: NodeHealthState;
        domains: Map<
          string,
          {
            id: string;
            label: string;
            state: NodeHealthState;
            children: Map<string, Omit<TreeLeafNode, "y">>;
          }
        >;
      }
    >();

    for (const ev of visibleBase) {
      const pName = formatDiscoveryProcessName(ev);
      const st = classifyNodeState(ev.direct_status, ev.proxy_status);

      let pBucket = procBuckets.get(pName);
      if (!pBucket) {
        pBucket = {
          name: pName,
          parent: ev.parent_process ?? null,
          totalConns: 0,
          state: st,
          domains: new Map(),
        };
        procBuckets.set(pName, pBucket);
      }
      pBucket.totalConns += 1;
      if (STATE_PRIORITY[st] > STATE_PRIORITY[pBucket.state]) {
        pBucket.state = st;
      }
      if (!pBucket.parent && ev.parent_process) {
        pBucket.parent = ev.parent_process;
      }

      const { key: dKey, label: dLabel } = toLevel2Group(ev.host);
      const domainId = `${pName}::${dKey}`;
      let dBucket = pBucket.domains.get(domainId);
      if (!dBucket) {
        dBucket = {
          id: domainId,
          label: dLabel,
          state: st,
          children: new Map(),
        };
        pBucket.domains.set(domainId, dBucket);
      }
      if (STATE_PRIORITY[st] > STATE_PRIORITY[dBucket.state]) {
        dBucket.state = st;
      }

      const leafId = `${domainId}::${ev.id}`;
      const existingLeaf = dBucket.children.get(leafId);
      if (!existingLeaf || STATE_PRIORITY[st] > STATE_PRIORITY[existingLeaf.state]) {
        const dMeta = DISCOVERY_STATUS_META[ev.direct_status] ?? DISCOVERY_STATUS_META.pending;
        const pMeta = DISCOVERY_STATUS_META[ev.proxy_status] ?? DISCOVERY_STATUS_META.pending;
        const dPart =
          ev.direct_latency_ms != null ? `直连 ${ev.direct_latency_ms}ms` : `直连 ${dMeta.label}`;
        const pPart =
          ev.proxy_latency_ms != null ? `代理 ${ev.proxy_latency_ms}ms` : `代理 ${pMeta.label}`;
        dBucket.children.set(leafId, {
          id: leafId,
          host: ev.host,
          sub: `${dPart} · ${pPart}`,
          protocol: ev.protocol,
          port: ev.port,
          state: st,
        });
      }
    }

    // Sort processes cleanly: anomalous first, then alphabetical
    const sortedProcs = Array.from(procBuckets.values()).sort(
      (a, b) =>
        STATE_PRIORITY[b.state] - STATE_PRIORITY[a.state] || a.name.localeCompare(b.name),
    );

    const ROW_H = 44;
    const TOP_PAD = 18;
    let cursorSlot = 0;
    let hasLevel2 = false;
    let hasLevel3 = false;

    const nodes: TreeProcNode[] = [];

    for (const p of sortedProcs) {
      // Default: in incremental/full mode expand anomalous processes; in prune mode expand processes with direct_ok candidates
      const defaultOpen = isPrune ? p.state === "direct_ok" : p.state !== "direct_ok";
      const isProcExpanded = procExpandOverrides[p.name] ?? defaultOpen;

      const sortedDomains = Array.from(p.domains.values()).sort(
        (a, b) =>
          STATE_PRIORITY[b.state] - STATE_PRIORITY[a.state] || a.label.localeCompare(b.label),
      );

      if (!isProcExpanded || sortedDomains.length === 0) {
        const y = TOP_PAD + cursorSlot * ROW_H;
        cursorSlot += 1;
        nodes.push({
          id: p.name,
          name: p.name,
          parent: p.parent,
          totalConns: p.totalConns,
          state: p.state,
          expanded: false,
          domains: sortedDomains.map((d) => ({
            id: d.id,
            label: d.label,
            state: d.state,
            expanded: false,
            children: [],
            y,
          })),
          y,
        });
        continue;
      }

      hasLevel2 = true;
      const domainNodes: TreeDomainNode[] = [];

      for (const d of sortedDomains) {
        const isDomExpanded = Boolean(domainExpanded[d.id]);
        const sortedLeaves = Array.from(d.children.values()).sort(
          (a, b) =>
            STATE_PRIORITY[b.state] - STATE_PRIORITY[a.state] || a.host.localeCompare(b.host),
        );

        if (!isDomExpanded || sortedLeaves.length === 0) {
          const y = TOP_PAD + cursorSlot * ROW_H;
          cursorSlot += 1;
          domainNodes.push({
            id: d.id,
            label: d.label,
            state: d.state,
            expanded: false,
            children: sortedLeaves.map((l) => ({ ...l, y })),
            y,
          });
        } else {
          hasLevel3 = true;
          const leafNodes: TreeLeafNode[] = [];
          for (const l of sortedLeaves) {
            const ly = TOP_PAD + cursorSlot * ROW_H;
            cursorSlot += 1;
            leafNodes.push({ ...l, y: ly });
          }
          const midY = (leafNodes[0].y + leafNodes[leafNodes.length - 1].y) / 2;
          domainNodes.push({
            id: d.id,
            label: d.label,
            state: d.state,
            expanded: true,
            children: leafNodes,
            y: midY,
          });
        }
      }

      const procMidY = (domainNodes[0].y + domainNodes[domainNodes.length - 1].y) / 2;
      nodes.push({
        id: p.name,
        name: p.name,
        parent: p.parent,
        totalConns: p.totalConns,
        state: p.state,
        expanded: true,
        domains: domainNodes,
        y: procMidY,
      });

      // Small breathing gap between expanded process subtrees
      cursorSlot += 0.35;
    }

    const totalHeight = Math.max(220, Math.ceil(TOP_PAD * 2 + cursorSlot * ROW_H));
    const totalWidth = hasLevel3 ? 1020 : hasLevel2 ? 660 : 320;

    return { nodes, totalWidth, totalHeight, hasLevel2, hasLevel3 };
  }, [visibleBase, procExpandOverrides, domainExpanded, isPrune]);

  const toggleProcNode = (procName: string, currentlyExpanded: boolean) => {
    setProcExpandOverrides((prev) => ({ ...prev, [procName]: !currentlyExpanded }));
  };

  const toggleDomainNode = (domainId: string) => {
    setDomainExpanded((prev) => ({ ...prev, [domainId]: !prev[domainId] }));
  };

  const expandAllTree = () => {
    const nextProcs: Record<string, boolean> = {};
    const nextDoms: Record<string, boolean> = {};
    for (const p of treeLayout.nodes) {
      nextProcs[p.name] = true;
      for (const d of p.domains) {
        nextDoms[d.id] = true;
      }
    }
    setProcExpandOverrides(nextProcs);
    setDomainExpanded(nextDoms);
  };

  const collapseAllTree = () => {
    const nextProcs: Record<string, boolean> = {};
    for (const p of treeLayout.nodes) {
      nextProcs[p.name] = false;
    }
    setProcExpandOverrides(nextProcs);
    setDomainExpanded({});
  };

  const fitToViewport = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp) {
      setScale(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const vw = vp.clientWidth || 860;
    const vh = vp.clientHeight || 300;
    const sx = (vw - 24) / treeLayout.totalWidth;
    const sy = (vh - 20) / treeLayout.totalHeight;
    const nextScale = Math.max(0.45, Math.min(1.15, Math.min(sx, sy)));
    setScale(Number(nextScale.toFixed(2)));
    setPan({
      x: Math.round(Math.max(12, (vw - treeLayout.totalWidth * nextScale) / 2)),
      y: Math.round(Math.max(8, (vh - treeLayout.totalHeight * nextScale) / 2)),
    });
  }, [treeLayout.totalWidth, treeLayout.totalHeight]);

  // Keep latest fitToViewport in a ref so live telemetry ticks NEVER wipe user's pan/zoom!
  const fitToViewportRef = useRef(fitToViewport);
  fitToViewportRef.current = fitToViewport;

  useEffect(() => {
    if (treeLayout.nodes.length > 0 && !autoFittedRef.current) {
      autoFittedRef.current = true;
      fitToViewportRef.current();
    }
  }, [treeLayout.nodes.length]);

  useEffect(() => {
    if (autoFittedRef.current) {
      fitToViewportRef.current();
    }
  }, [standalone, treeLayout.hasLevel3]);

  const zoomBy = useCallback((delta: number) => {
    setScale((prev) => Number(Math.max(0.4, Math.min(2.5, prev + delta)).toFixed(2)));
  }, []);

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 0.12 : -0.12);
  };

  const handleCanvasKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "+" || e.key === "=") {
      e.preventDefault();
      zoomBy(0.15);
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault();
      zoomBy(-0.15);
    } else if (e.key === "0") {
      e.preventDefault();
      fitToViewport();
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragOriginRef.current = {
      x: e.clientX,
      y: e.clientY,
      panX: pan.x,
      panY: pan.y,
      moved: false,
    };
    // IMPORTANT: Do NOT call setPointerCapture on pointerdown!
    // In WebKit/WKWebView, capturing on pointerdown retargets pointerup & click away from child SVG <g> nodes,
    // which prevents Level 1 / Level 2 tree expand clicks from firing. Only capture once an actual drag starts.
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const origin = dragOriginRef.current;
    if (!origin) return;
    const dx = e.clientX - origin.x;
    const dy = e.clientY - origin.y;
    if (!origin.moved && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      origin.moved = true;
      setDragging(true);
      if (!e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.setPointerCapture(e.pointerId);
      }
    }
    if (origin.moved) {
      setPan({ x: origin.panX + dx, y: origin.panY + dy });
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    setDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    window.setTimeout(() => {
      dragOriginRef.current = null;
    }, 0);
  };

  const progressPct =
    telemetry.timeout_secs > 0
      ? Math.max(0, Math.min(100, (telemetry.remaining_secs / telemetry.timeout_secs) * 100))
      : 0;

  const containerClass = standalone
    ? "relative flex h-full w-full flex-col overflow-hidden rounded-2xl border border-sky-400/35 bg-[#121c2e] text-slate-100 shadow-[0_24px_80px_rgba(2,6,23,0.65)]"
    : "relative overflow-hidden rounded-2xl border border-sky-400/30 bg-[#121c2e] text-slate-100 shadow-[0_12px_36px_rgba(2,6,23,0.35)]";

  // Column geometry constants
  const COL1_X = 16;
  const COL1_W = 240;
  const COL2_X = 340;
  const COL2_W = 276;
  const COL3_X = 700;
  const COL3_W = 304;
  const NODE_H = 34;

  return (
    <section className={containerClass} aria-label="白盒实时探测台">
      <div
        className="pointer-events-none absolute inset-0 opacity-20"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(148,163,184,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.16) 1px, transparent 1px)",
          backgroundSize: "28px 28px",
        }}
      />

      <div className={`relative flex flex-col gap-3.5 p-4 ${standalone ? "h-full min-h-0" : ""}`}>
        {/* Top HUD Telemetry Bar */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-slate-600/50 pb-3">
          <div className="flex items-center gap-2.5">
            <span className="relative flex h-3 w-3">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-sky-400 opacity-75" />
              <span className="relative inline-flex h-3 w-3 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf8]" />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono text-xs font-semibold tracking-wider text-sky-200">
                  WHITEBOX TELEMETRY RADAR
                </span>
                <span
                  className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${
                    isPrune
                      ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                      : "border-sky-400/40 bg-sky-500/15 text-sky-200"
                  }`}
                >
                  {isPrune ? "减量探测 · 直连回迁" : "增量探测 · 补漏代理"}
                </span>
                <span className="rounded border border-slate-500/50 bg-[#1b2a44] px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                  OBS :{telemetry.observer_port ?? "--"}
                </span>
                {telemetry.target_app && (
                  <span className="rounded border border-violet-400/40 bg-violet-500/20 px-1.5 py-0.5 font-mono text-[10px] text-violet-100">
                    TREE: {telemetry.target_app} + 子进程
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-3 font-mono text-[10px] text-slate-300">
                {(isPrune || (telemetry.source_counts.rules ?? 0) > 0) && (
                  <span>现有规则审计: {telemetry.source_counts.rules ?? 0}</span>
                )}
                <span>OBS 观察代理: {telemetry.source_counts.observer}</span>
                <span>MIHOMO 镜像: {telemetry.source_counts.mihomo}</span>
                {!isPrune && <span>SOCK 嗅探: {telemetry.source_counts.socket}</span>}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="rounded-lg border border-slate-600/70 bg-[#1b2a44] px-2.5 py-1 text-center">
              <div className="font-mono text-[9.5px] text-slate-300">总捕获</div>
              <div className="font-mono text-sm font-bold text-white">{stats.total}</div>
            </div>
            <div
              className={`rounded-lg border px-2.5 py-1 text-center ${
                isPrune
                  ? "border-sky-400/50 bg-sky-500/15"
                  : "border-amber-400/50 bg-amber-500/15"
              }`}
            >
              <div
                className={`font-mono text-[9.5px] ${
                  isPrune ? "text-sky-200" : "text-amber-200"
                }`}
              >
                {isPrune ? "建议直连" : "建议代理"}
              </div>
              <div
                className={`font-mono text-sm font-bold ${
                  isPrune ? "text-sky-300" : "text-amber-300"
                }`}
              >
                {stats.recommended}
              </div>
            </div>
            <div className="rounded-lg border border-slate-600/70 bg-[#1b2a44] px-2.5 py-1 text-center">
              <div className="font-mono text-[9.5px] text-slate-300">
                {isPrune ? "分组/进程" : "进程数"}
              </div>
              <div className="font-mono text-sm font-bold text-sky-200">{stats.processCount}</div>
            </div>
            {standalone && onStopDiscovery && (
              <button
                type="button"
                onClick={() => void onStopDiscovery()}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-amber-500/50 bg-amber-500/20 px-3 py-2 font-mono text-[11px] font-medium text-amber-200 hover:bg-amber-500/30"
              >
                <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>停止探测</span>
              </button>
            )}
            {standalone && onCloseStandalone ? (
              <button
                type="button"
                onClick={onCloseStandalone}
                title="关闭全屏探测台 (Esc)"
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-600/70 bg-slate-800/80 px-2.5 py-2 font-mono text-[11px] font-medium text-slate-200 hover:border-cyan-400/50 hover:text-white"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>关闭 (Esc)</span>
              </button>
            ) : onOpenStandaloneWindow ? (
              <button
                type="button"
                onClick={onOpenStandaloneWindow}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-2.5 py-2 font-mono text-[11px] font-medium text-cyan-200 hover:bg-cyan-500/25"
              >
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>全屏探测台</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Countdown Progress Bar */}
        <div className="h-1 w-full shrink-0 overflow-hidden rounded-full bg-slate-800">
          <div
            className="h-full rounded-full bg-gradient-to-r from-cyan-400 via-sky-400 to-amber-400 transition-all duration-500"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        {/* 3-Level Expandable Mindmap Tree Topology */}
        <div className="flex shrink-0 flex-col rounded-xl border border-slate-600/60 bg-[#162236]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-600/50 bg-[#1a2942]/80 px-3 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-2 font-mono text-sky-200">
              <GitBranch className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>实时树形拓扑</span>
              <span className="text-[10px] text-slate-300">
                （{isPrune ? "规则分组/进程" : "进程"} → 主域/网段 → 请求明细 · 点击节点 ▶/▼ 逐级展开收起）
              </span>
              <button
                type="button"
                onClick={togglePause}
                className={`inline-flex cursor-pointer items-center gap-1 rounded px-2 py-0.5 text-[10px] transition-colors ${
                  paused
                    ? "border border-violet-400/60 bg-violet-500/25 text-violet-100"
                    : "border border-slate-500/70 bg-[#223352] text-slate-200 hover:border-sky-400/60 hover:text-white"
                }`}
              >
                {paused ? (
                  <Play className="h-3 w-3" strokeWidth={1.75} />
                ) : (
                  <Pause className="h-3 w-3" strokeWidth={1.75} />
                )}
                <span>{paused ? "继续刷新" : "暂停画面"}</span>
              </button>
              {treeLayout.nodes.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={expandAllTree}
                    className="cursor-pointer rounded border border-slate-500/70 bg-[#223352] px-2 py-0.5 text-[10px] text-slate-200 hover:border-sky-400/60 hover:text-white"
                  >
                    展开全部
                  </button>
                  <button
                    type="button"
                    onClick={collapseAllTree}
                    className="cursor-pointer rounded border border-slate-500/70 bg-[#223352] px-2 py-0.5 text-[10px] text-slate-200 hover:border-sky-400/60 hover:text-white"
                  >
                    全部收起
                  </button>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap items-center gap-2.5 font-mono text-[10px] text-slate-200">
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-2.5 rotate-45 bg-[#f59e0b]" />
                  <span>{isPrune ? "仍需代理" : "建议代理"}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#38bdf8]" />
                  <span>{isPrune ? "建议直连" : "直连正常"}</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-2.5 rounded-full border-2 border-[#e879f9]" />
                  <span>双路受阻</span>
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block h-2.5 w-2.5 rounded-full border border-dashed border-slate-300" />
                  <span>探测中</span>
                </span>
              </div>

              <div className="inline-flex items-center gap-1 rounded-lg border border-slate-500/60 bg-[#1f304d] p-0.5 font-mono text-[10px]">
                <button
                  type="button"
                  onClick={() => zoomBy(-0.15)}
                  title="缩小 (-)"
                  className="cursor-pointer rounded p-1 text-slate-200 hover:bg-slate-700 hover:text-sky-200"
                >
                  <ZoomOut className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <span className="w-10 text-center text-slate-200">{Math.round(scale * 100)}%</span>
                <button
                  type="button"
                  onClick={() => zoomBy(0.15)}
                  title="放大 (+)"
                  className="cursor-pointer rounded p-1 text-slate-200 hover:bg-slate-700 hover:text-sky-200"
                >
                  <ZoomIn className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
                <button
                  type="button"
                  onClick={fitToViewport}
                  title="自适应画布 (快捷键 0)"
                  className="inline-flex cursor-pointer items-center gap-1 rounded px-1.5 py-1 text-sky-200 hover:bg-slate-700"
                >
                  <Scan className="h-3 w-3" strokeWidth={1.75} />
                  <span>自适应</span>
                </button>
              </div>
            </div>
          </div>

          {treeLayout.nodes.length === 0 ? (
            <div className="flex h-40 flex-col items-center justify-center gap-2 font-mono text-xs text-slate-400">
              <Radio className="h-6 w-6 animate-pulse text-cyan-400" strokeWidth={1.5} />
              <span>正在监听三源流量（Observer / Mihomo / Socket 进程树），请操作目标应用...</span>
            </div>
          ) : (
            <div
              ref={viewportRef}
              tabIndex={0}
              onWheel={handleWheel}
              onKeyDown={handleCanvasKeyDown}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`relative w-full overflow-hidden select-none focus:outline-none ${
                standalone ? "h-[45vh] min-h-[290px]" : "h-[250px]"
              } ${dragging ? "cursor-grabbing" : "cursor-grab"}`}
              title="滚轮缩放 · 拖拽平移 · 点击 ▶/▼ 逐级展开收起树形节点 · 快捷键 +/-/0"
            >
              <div
                style={{
                  transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
                  transformOrigin: "0 0",
                  width: `${treeLayout.totalWidth}px`,
                  height: `${treeLayout.totalHeight}px`,
                }}
              >
                <svg
                  width={treeLayout.totalWidth}
                  height={treeLayout.totalHeight}
                  viewBox={`0 0 ${treeLayout.totalWidth} ${treeLayout.totalHeight}`}
                  role="img"
                  aria-label="进程-主域-请求三级树形拓扑图"
                >
                  {/* Tree Edges: Level 1 -> Level 2 and Level 2 -> Level 3 (Zero Crossings!) */}
                  {treeLayout.nodes.map((proc) => {
                    if (!proc.expanded) return null;
                    const dimmed = selectedProcess && selectedProcess !== proc.name;
                    const pRightX = COL1_X + COL1_W;
                    const pMidY = proc.y + NODE_H / 2;

                    return (
                      <g key={`edges-${proc.id}`} opacity={dimmed ? 0.14 : 1}>
                        {proc.domains.map((dom) => {
                          const dPal = NODE_PALETTE[dom.state];
                          const dMidY = dom.y + NODE_H / 2;
                          const c1 = pRightX + 46;
                          const c2 = COL2_X - 46;

                          return (
                            <g key={`edge-d-${dom.id}`}>
                              <path
                                d={`M ${pRightX} ${pMidY} C ${c1} ${pMidY}, ${c2} ${dMidY}, ${COL2_X} ${dMidY}`}
                                fill="none"
                                stroke={dPal.color}
                                strokeOpacity={dom.state === "recommended" ? 0.85 : 0.45}
                                strokeWidth={dom.state === "recommended" ? 2 : 1.3}
                                strokeDasharray={dPal.dash}
                              />
                              {dom.expanded &&
                                dom.children.map((leaf) => {
                                  const lPal = NODE_PALETTE[leaf.state];
                                  const dRightX = COL2_X + COL2_W;
                                  const lMidY = leaf.y + NODE_H / 2;
                                  return (
                                    <path
                                      key={`edge-l-${leaf.id}`}
                                      d={`M ${dRightX} ${dMidY} C ${dRightX + 42} ${dMidY}, ${COL3_X - 42} ${lMidY}, ${COL3_X} ${lMidY}`}
                                      fill="none"
                                      stroke={lPal.color}
                                      strokeOpacity={leaf.state === "recommended" ? 0.85 : 0.5}
                                      strokeWidth={leaf.state === "recommended" ? 1.8 : 1.2}
                                      strokeDasharray={lPal.dash}
                                    />
                                  );
                                })}
                            </g>
                          );
                        })}
                      </g>
                    );
                  })}

                  {/* Tree Nodes: Level 1 (Process), Level 2 (Apex/IP Group), Level 3 (Concrete Requests) */}
                  {treeLayout.nodes.map((proc) => {
                    const isSel = selectedProcess === proc.name;
                    const dimmed = selectedProcess && !isSel;
                    const pPal = NODE_PALETTE[proc.state];

                    return (
                      <g key={`tree-${proc.id}`}>
                        {/* Level 1: Process Node */}
                        <g opacity={dimmed ? 0.35 : 1}>
                          <g
                            onClick={() => {
                              if (dragOriginRef.current?.moved) return;
                              setSelectedProcess(isSel ? null : proc.name);
                            }}
                            className="cursor-pointer"
                          >
                            <rect
                              x={COL1_X}
                              y={proc.y}
                              width={COL1_W}
                              height={NODE_H}
                              rx={8}
                              fill={isSel ? "#1e4b6e" : "#1f304d"}
                              stroke={isSel ? "#38bdf8" : pPal.stroke}
                              strokeWidth={isSel ? 2 : 1.3}
                            />
                            {renderStatusShape(proc.state, COL1_X + 15, proc.y + NODE_H / 2)}
                            <text
                              x={COL1_X + 28}
                              y={proc.y + 15}
                              fill="#f1f5f9"
                              fontSize="11"
                              fontWeight="600"
                              fontFamily="ui-monospace, monospace"
                            >
                              {proc.name.length > 16 ? `${proc.name.slice(0, 15)}…` : proc.name}
                            </text>
                            <text
                              x={COL1_X + 28}
                              y={proc.y + 27}
                              fill={proc.parent ? "#c4b5fd" : "#94a3b8"}
                              fontSize="9"
                              fontFamily="ui-monospace, monospace"
                            >
                              {proc.parent
                                ? `← ${proc.parent} · ${proc.totalConns}`
                                : `${proc.domains.length} 组 · ${proc.totalConns} 请求`}
                            </text>
                          </g>

                          {/* Level 1 Tree Expand/Collapse Toggle */}
                          <g
                            onClick={(e) => {
                              e.stopPropagation();
                              if (dragOriginRef.current?.moved) return;
                              toggleProcNode(proc.name, proc.expanded);
                            }}
                            className="cursor-pointer"
                          >
                            <rect
                              x={COL1_X + COL1_W - 46}
                              y={proc.y + 8}
                              width={38}
                              height={18}
                              rx={9}
                              fill={
                                proc.expanded
                                  ? "rgba(56,189,248,0.16)"
                                  : "rgba(245,158,11,0.18)"
                              }
                              stroke={proc.expanded ? "#38bdf8" : "#f59e0b"}
                              strokeWidth={0.9}
                            />
                            <text
                              x={COL1_X + COL1_W - 27}
                              y={proc.y + 20}
                              textAnchor="middle"
                              fill={proc.expanded ? "#7dd3fc" : "#fcd34d"}
                              fontSize="9"
                              fontFamily="ui-monospace, monospace"
                            >
                              {proc.expanded ? "▼" : `▶${proc.domains.length}`}
                            </text>
                          </g>
                        </g>

                        {/* Level 2: Apex Domain / IP Group Nodes */}
                        {proc.expanded &&
                          proc.domains.map((dom) => {
                            const dPal = NODE_PALETTE[dom.state];
                            return (
                              <g key={`dom-group-${dom.id}`} opacity={dimmed ? 0.16 : 1}>
                                <g
                                  onClick={() => {
                                    if (dragOriginRef.current?.moved) return;
                                    toggleDomainNode(dom.id);
                                  }}
                                  className="cursor-pointer"
                                >
                                  <rect
                                    x={COL2_X}
                                    y={dom.y}
                                    width={COL2_W}
                                    height={NODE_H}
                                    rx={8}
                                    fill={dom.expanded ? "#263d63" : "#1e2e49"}
                                    stroke={dom.expanded ? "#38bdf8" : dPal.stroke}
                                    strokeWidth={dom.expanded ? 1.7 : 1.2}
                                  />
                                  {renderStatusShape(dom.state, COL2_X + 15, dom.y + NODE_H / 2)}
                                  <text
                                    x={COL2_X + 28}
                                    y={dom.y + 15}
                                    fill="#f8fafc"
                                    fontSize="10.5"
                                    fontWeight="600"
                                    fontFamily="ui-monospace, monospace"
                                  >
                                    {dom.label.length > 20
                                      ? `${dom.label.slice(0, 19)}…`
                                      : dom.label}
                                  </text>
                                  <text
                                    x={COL2_X + 28}
                                    y={dom.y + 27}
                                    fill="#94a3b8"
                                    fontSize="9"
                                    fontFamily="ui-monospace, monospace"
                                  >
                                    {dom.expanded
                                      ? "点击收起明细"
                                      : `点击展开 ${dom.children.length} 条请求`}
                                  </text>
                                  <rect
                                    x={COL2_X + COL2_W - 58}
                                    y={dom.y + 8}
                                    width={50}
                                    height={18}
                                    rx={9}
                                    fill={
                                      dom.expanded
                                        ? "rgba(56,189,248,0.22)"
                                        : "rgba(56,189,248,0.12)"
                                    }
                                    stroke="#38bdf8"
                                    strokeWidth={0.85}
                                  />
                                  <text
                                    x={COL2_X + COL2_W - 33}
                                    y={dom.y + 20}
                                    textAnchor="middle"
                                    fill="#7dd3fc"
                                    fontSize="9"
                                    fontFamily="ui-monospace, monospace"
                                  >
                                    {dom.expanded ? "▼ 收起" : `▶ ${dom.children.length}`}
                                  </text>
                                </g>

                                {/* Level 3: Concrete Request Endpoint Nodes */}
                                {dom.expanded &&
                                  dom.children.map((leaf) => {
                                    const lPal = NODE_PALETTE[leaf.state];
                                    return (
                                      <g key={`leaf-${leaf.id}`}>
                                          <rect
                                            x={COL3_X}
                                            y={leaf.y}
                                            width={COL3_W}
                                            height={NODE_H}
                                            rx={8}
                                            fill="#1a2942"
                                            stroke={lPal.stroke}
                                            strokeWidth={1.2}
                                          />
                                        {renderStatusShape(
                                          leaf.state,
                                          COL3_X + 15,
                                          leaf.y + NODE_H / 2,
                                        )}
                                        <text
                                          x={COL3_X + 28}
                                          y={leaf.y + 15}
                                          fill="#e2e8f0"
                                          fontSize="10"
                                          fontWeight="500"
                                          fontFamily="ui-monospace, monospace"
                                        >
                                          {leaf.host.length > 24
                                            ? `${leaf.host.slice(0, 23)}…`
                                            : leaf.host}
                                        </text>
                                        <text
                                          x={COL3_X + 28}
                                          y={leaf.y + 27}
                                          fill="#94a3b8"
                                          fontSize="8.8"
                                          fontFamily="ui-monospace, monospace"
                                        >
                                          {leaf.sub}
                                        </text>
                                        <rect
                                          x={COL3_X + COL3_W - 68}
                                          y={leaf.y + 8}
                                          width={60}
                                          height={18}
                                          rx={9}
                                          fill="rgba(15,23,42,0.9)"
                                          stroke={lPal.stroke}
                                          strokeWidth={0.8}
                                        />
                                        <text
                                          x={COL3_X + COL3_W - 38}
                                          y={leaf.y + 20}
                                          textAnchor="middle"
                                          fill={lPal.color}
                                          fontSize="8.5"
                                          fontFamily="ui-monospace, monospace"
                                        >
                                          {leaf.protocol}:{leaf.port}
                                        </text>
                                      </g>
                                    );
                                  })}
                              </g>
                            );
                          })}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          )}
        </div>

        {/* Shared Reusable Multi-Select & Batch Commit Table */}
        <DiscoveryResultTable
          variant="hud"
          mode={telemetry.mode}
          events={activeEvents}
          targetApp={telemetry.target_app}
          selectedProcess={selectedProcess}
          onClearProcessFilter={() => setSelectedProcess(null)}
          groups={groups}
          targetOptions={targetOptions}
          defaultNewGroupName={defaultNewGroupName}
          onApplySuggestions={onApplySuggestions}
          onPruneRules={onPruneRules}
        />
      </div>
    </section>
  );
}
