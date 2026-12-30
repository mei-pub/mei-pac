import { useCallback, useEffect, useState } from "react";
import * as api from "./api/tauri";
import type {
  AppCapabilities,
  AppStateSnapshot,
  DiscoveryTelemetrySnapshot,
} from "./types/ipc";
import { DiscoveryWhiteboxHud } from "./components/DiscoveryWhiteboxHud";

export default function DiscoveryRadarWindowApp() {
  const [capabilities, setCapabilities] = useState<AppCapabilities | null>(null);
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null);
  const [telemetry, setTelemetry] = useState<DiscoveryTelemetrySnapshot | null>(null);
  const [toast, setToast] = useState<{ tone: "ok" | "err"; msg: string } | null>(null);

  // Force transparent root (html, body AND #root) so the macOS native transparent window shows desktop behind the dark scrim
  useEffect(() => {
    document.documentElement.style.background = "transparent";
    document.body.style.background = "transparent";
    const rootEl = document.getElementById("root");
    if (rootEl) rootEl.style.background = "transparent";
    document.documentElement.classList.add("dark");
  }, []);

  const showToast = useCallback((tone: "ok" | "err", msg: string) => {
    setToast({ tone, msg });
    window.setTimeout(() => setToast(null), 2600);
  }, []);

  const closeWindow = useCallback(() => {
    void api.closeDiscoveryRadarWindow();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        closeWindow();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closeWindow]);

  const loadMeta = useCallback(async () => {
    try {
      const [caps, snap] = await Promise.all([api.getAppCapabilities(), api.getState()]);
      setCapabilities(caps);
      setSnapshot(snap);
    } catch {
      // ignore transient errors
    }
  }, []);

  useEffect(() => {
    void loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    let cancelled = false;
    let timerId: number | null = null;
    const poll = async () => {
      if (cancelled) return;
      let nextDelay = 650;
      if (!document.hidden) {
        try {
          const t = await api.getDiscoveryTelemetry();
          if (!cancelled) {
            setTelemetry(t);
            nextDelay = t.active ? 650 : 2000;
          }
        } catch {
          nextDelay = 1500;
        }
      } else {
        nextDelay = 2000;
      }
      if (!cancelled) {
        timerId = window.setTimeout(() => void poll(), nextDelay);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timerId != null) window.clearTimeout(timerId);
    };
  }, []);

  const handleApplySuggestions = async (params: {
    groupId: string;
    newGroupName: string | null;
    targetId: string | null;
    domains: string[];
    asSuffix: boolean;
  }) => {
    try {
      const next = await api.applyDiscoverySuggestions(params);
      setSnapshot(next);
      showToast("ok", `已提交 ${params.domains.length} 条策略规则并热更新`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handlePruneRules = async (domains: string[]) => {
    try {
      const next = await api.pruneDiscoveryRules(domains);
      setSnapshot(next);
      showToast("ok", `已移出/禁用 ${domains.length} 个主机的代理规则并回归直连`);
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  };

  const handleStopDiscovery = async () => {
    try {
      await api.stopDiscoveryAndProbe();
      showToast("ok", "已停止自动探测并还原系统代理");
      await loadMeta();
    } catch (err) {
      showToast("err", err instanceof Error ? err.message : String(err));
    }
  };

  const hasEmbeddedCore = capabilities?.has_embedded_core ?? false;
  const targetOptions = snapshot
    ? hasEmbeddedCore
      ? snapshot.state.strategy_channels.map((ch) => ({
          id: ch.id,
          label:
            ch.channel_kind.type === "standalone_port"
              ? `${ch.name} (独立 :${ch.channel_kind.port})`
              : ch.channel_kind.type === "browser_port"
                ? `${ch.name} (浏览器)`
                : `${ch.name} (主端口)`,
        }))
      : snapshot.state.external_ports.map((p) => ({
          id: p.id,
          label: `${p.name} (${p.host}:${p.port})`,
        }))
    : [];

  return (
    <div
      onMouseDown={closeWindow}
      className="fixed inset-0 flex items-center justify-center p-3 sm:p-5"
      style={{ backgroundColor: "rgba(15, 23, 42, 0.48)" }}
    >
      <div
        onMouseDown={(e) => e.stopPropagation()}
        className="relative flex h-[92vh] w-[95vw] flex-col"
      >
        {toast && (
          <div
            className={`pointer-events-none absolute top-3 left-1/2 z-50 -translate-x-1/2 rounded-lg border px-4 py-2 font-mono text-xs font-medium shadow-lg ${
              toast.tone === "ok"
                ? "border-sky-400/50 bg-slate-800/95 text-sky-100"
                : "border-rose-400/50 bg-rose-950/95 text-rose-100"
            }`}
          >
            {toast.msg}
          </div>
        )}

        {telemetry && snapshot ? (
          <DiscoveryWhiteboxHud
            standalone
            telemetry={telemetry}
            groups={snapshot.groups}
            targetOptions={targetOptions}
            defaultNewGroupName={telemetry.target_app}
            onApplySuggestions={handleApplySuggestions}
            onPruneRules={handlePruneRules}
            onStopDiscovery={telemetry.active ? handleStopDiscovery : undefined}
            onCloseStandalone={closeWindow}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center rounded-2xl border border-sky-400/35 bg-[#121c2e] font-mono text-xs text-sky-200">
            正在初始化白盒实时探测台...
          </div>
        )}
      </div>
    </div>
  );
}
