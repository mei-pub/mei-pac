import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import * as api from "./api/tauri";
import type {
  AppCapabilities,
  AppStateSnapshot,
  ChannelRuntimeStatus,
  ChannelsTab,
  DiscoveryMode,
  MihomoRuntimeStatus,
  NetworkTakeoverMode,
  PageId,
  ProxyMode,
  SubscriptionSummaryWithRaw,
  TunDnsConflictInfo,
} from "./types/ipc";
import { TrayPopover } from "./components/TrayPopover";

const INITIAL_CAPABILITIES: AppCapabilities = {
  has_embedded_core: false,
  app_version: "0.1.0",
  edition: "mei-pac",
};

export default function TrayWindowApp() {
  const [capabilities, setCapabilities] = useState<AppCapabilities>(INITIAL_CAPABILITIES);
  const [snapshot, setSnapshot] = useState<AppStateSnapshot | null>(null);
  const [mihomoStatus, setMihomoStatus] = useState<MihomoRuntimeStatus | null>(null);
  const [channelStatuses, setChannelStatuses] = useState<Record<string, ChannelRuntimeStatus>>({});
  const [subscriptions, setSubscriptions] = useState<SubscriptionSummaryWithRaw[]>([]);
  const [tunDnsPrompt, setTunDnsPrompt] = useState<{
    conflict: TunDnsConflictInfo;
    kind: "enable_takeover" | "switch_to_tun_active";
  } | null>(null);

  const loadData = useCallback(async () => {
    try {
      const [caps, stateSnap] = await Promise.all([
        api.getAppCapabilities(),
        api.getState(),
      ]);
      setCapabilities(caps);
      setSnapshot(stateSnap);

      if (caps.has_embedded_core) {
        const [coreStatus, statuses, subs] = await Promise.all([
          api.getMihomoStatus(),
          api.getChannelStatuses(),
          api.listSubscriptions(),
        ]);
        setMihomoStatus(coreStatus);
        setChannelStatuses(statuses);
        setSubscriptions(subs);
      }
    } catch {
      // Ignore transient load errors in tray popover
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  // Reload live data whenever the tray popover opens or regains focus
  useEffect(() => {
    const onFocus = () => {
      void loadData();
    };
    window.addEventListener("focus", onFocus);

    let unlisten: (() => void) | null = null;
    let disposed = false;
    if (api.isTauriRuntime()) {
      void listen("tray-popover-refresh", () => {
        void loadData();
      }).then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisten = fn;
        }
      });
    }

    return () => {
      disposed = true;
      window.removeEventListener("focus", onFocus);
      unlisten?.();
    };
  }, [loadData]);

  // Sync light / dark / system theme from persisted settings
  const themeSetting = snapshot?.state.settings.theme ?? "system";
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");

    const apply = () => {
      const dark = themeSetting === "dark" || (themeSetting === "system" && mq.matches);
      root.classList.toggle("dark", dark);
    };

    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [themeSetting]);

  const hasEmbeddedCore = capabilities.has_embedded_core;
  const productName = hasEmbeddedCore ? "MeiRoute" : "Mei PAC";

  const handleSetMode = async (mode: ProxyMode) => {
    try {
      const next = await api.setProxyMode(mode);
      setSnapshot(next);
    } catch {
      // ignore
    }
  };

  const handleToggleSysProxy = async (enabled: boolean) => {
    if (
      enabled &&
      hasEmbeddedCore &&
      snapshot &&
      snapshot.state.settings.network_takeover_mode === "tun" &&
      (snapshot.state.settings.tun_dns_hijack ?? true)
    ) {
      try {
        const conflict = await api.detectTunDnsConflict();
        if (conflict.has_conflict) {
          setTunDnsPrompt({ conflict, kind: "enable_takeover" });
          return;
        }
      } catch {
        // ignore
      }
    }
    try {
      const next = await api.setSysproxyEnabled(enabled);
      setSnapshot(next);
    } catch {
      // ignore
    }
  };

  const handleChangeTakeoverMode = async (mode: NetworkTakeoverMode) => {
    if (!snapshot) return;
    if (
      mode === "tun" &&
      hasEmbeddedCore &&
      snapshot.sysproxy_status.kind !== "inactive" &&
      (snapshot.state.settings.tun_dns_hijack ?? true)
    ) {
      try {
        const conflict = await api.detectTunDnsConflict();
        if (conflict.has_conflict) {
          setTunDnsPrompt({ conflict, kind: "switch_to_tun_active" });
          return;
        }
      } catch {
        // ignore
      }
    }
    try {
      const next = await api.saveSettings({
        ...snapshot.state.settings,
        network_takeover_mode: mode,
      });
      setSnapshot(next);
    } catch {
      // ignore
    }
  };

  const handleResolveTunDnsConflict = async (
    choice: "disable_and_enable" | "keep_and_enable" | "cancel",
  ) => {
    if (!snapshot || !tunDnsPrompt) return;
    const promptKind = tunDnsPrompt.kind;
    setTunDnsPrompt(null);
    if (choice === "cancel") return;

    try {
      if (choice === "disable_and_enable" || promptKind === "switch_to_tun_active") {
        const next = await api.saveSettings({
          ...snapshot.state.settings,
          ...(choice === "disable_and_enable" ? { tun_dns_hijack: false } : {}),
          ...(promptKind === "switch_to_tun_active" ? { network_takeover_mode: "tun" } : {}),
        });
        setSnapshot(next);
      }
      if (promptKind === "enable_takeover") {
        const enabledSnap = await api.setSysproxyEnabled(true);
        setSnapshot(enabledSnap);
      }
    } catch {
      // ignore
    }
  };

  const handleToggleAutostart = async (autostart: boolean) => {
    if (!snapshot) return;
    try {
      const next = await api.saveSettings({ ...snapshot.state.settings, autostart });
      setSnapshot(next);
    } catch {
      // ignore
    }
  };

  const handleCopyPacUrl = () => {
    if (!snapshot) return;
    navigator.clipboard?.writeText(snapshot.pac_url).catch(() => {});
  };

  const handleEvaluateChannels = async () => {
    try {
      const [statuses, coreStatus] = await Promise.all([
        api.triggerStrategyEvaluation(),
        api.getMihomoStatus(),
      ]);
      setChannelStatuses(statuses);
      setMihomoStatus(coreStatus);
    } catch {
      // ignore
    }
  };

  const handleStartDiscovery = (mode: DiscoveryMode) => {
    void api
      .startDiscovery(mode)
      .catch(() => {})
      .finally(() => {
        void api.openMainWindow("discovery");
      });
  };

  const handleNavigate = (page: PageId, channelsTab?: ChannelsTab) => {
    void api.openMainWindow(page, channelsTab);
  };

  const handleOpenConsole = () => {
    void api.openMainWindow();
  };

  const handleSafeQuit = () => {
    void api.safeQuit();
  };

  const handleClose = () => {
    void api.hideTrayPopover();
  };

  const handleContentHeightChange = useCallback((height: number) => {
    void api.resizeTrayPopover(height);
  }, []);

  if (!snapshot) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--bg-elevated)] text-xs text-[var(--text-muted)]">
        正在加载 {productName}...
      </div>
    );
  }

  return (
    <TrayPopover
      open
      standalone
      onContentHeightChange={handleContentHeightChange}
      onClose={handleClose}
      onOpenConsole={handleOpenConsole}
      onSafeQuit={handleSafeQuit}
      hasEmbeddedCore={hasEmbeddedCore}
      productName={productName}
      snapshot={snapshot}
      mihomoStatus={mihomoStatus}
      channelStatuses={channelStatuses}
      subscriptions={subscriptions}
      onSetMode={handleSetMode}
      onToggleSysProxy={handleToggleSysProxy}
      onChangeTakeoverMode={handleChangeTakeoverMode}
      tunDnsConflictPrompt={tunDnsPrompt?.conflict ?? null}
      onResolveTunDnsConflict={handleResolveTunDnsConflict}
      onToggleAutostart={handleToggleAutostart}
      onStartDiscovery={handleStartDiscovery}
      onCopyPacUrl={handleCopyPacUrl}
      onEvaluateChannels={handleEvaluateChannels}
      onNavigate={handleNavigate}
    />
  );
}
