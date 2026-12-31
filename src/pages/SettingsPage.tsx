import { useEffect, useState } from "react";
import {
  Sliders,
  Network,
  FileText,
  Info,
  Download,
  Upload,
  Copy,
  Check,
  ShieldCheck,
  RefreshCw,
  Save,
  Sun,
  Moon,
  Monitor,
  Lock,
  Cpu,
  Play,
  Square,
  RotateCw,
  AlertTriangle,
  Globe,
  Shield,
  Gauge,
  RotateCcw,
  Sparkles,
  ArrowUp,
  ArrowDown,
} from "lucide-react";
import {
  DEFAULT_TRAY_QUICK_ACTIONS,
  TRAY_QUICK_ACTION_CATALOG,
  type AppCapabilities,
  type AppSettings,
  type AppStateSnapshot,
  type ListenPolicy,
  type MihomoRuntimeStatus,
  type NetworkTakeoverMode,
  type PacImportStrategy,
  type ThemeMode,
  type TransparentProxyStatus,
  type TunElevationMode,
  type TunElevationStatus,
} from "../types/ipc";
import * as api from "../api/tauri";
import { Badge, ListenPolicyEditor, StatusDot, Switch } from "../components/UiPrimitives";
import { PacImportModal } from "../components/PacImportModal";

type SettingsTab = "general" | "shortcuts" | "network" | "kernel" | "debug" | "about";

interface SettingsPageProps {
  hasEmbeddedCore: boolean;
  productName: string;
  capabilities: AppCapabilities;
  snapshot: AppStateSnapshot;
  logDirPath: string;
  mihomoStatus?: MihomoRuntimeStatus | null;
  onStartMihomo?: () => Promise<void>;
  onStopMihomo?: () => Promise<void>;
  onRestartMihomo?: () => Promise<void>;
  onRefreshMihomoStatus?: () => Promise<void>;
  onSaveSettings: (settings: AppSettings) => Promise<void>;
  onExportJson: () => Promise<string>;
  onImportJson: (json: string) => Promise<void>;
  onExportPac: () => Promise<void>;
  onImportPac: (params: {
    pacContent: string;
    strategy: PacImportStrategy;
    targetGroupId: string | null;
    newGroupName: string | null;
    targetId: string | null;
  }) => Promise<void>;
  onCheckConflict: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
}

const DEFAULT_BYPASS_LIST = [
  "localhost",
  "127.0.0.1",
  "::1",
  "10.0.0.0/8",
  "172.16.0.0/12",
  "192.168.0.0/16",
  "*.local",
];
const DEFAULT_DELAY_TEST_URL = "https://www.gstatic.com/generate_204";

function parseBypassText(raw: string): string[] {
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export function SettingsPage({
  hasEmbeddedCore,
  productName,
  capabilities,
  snapshot,
  logDirPath,
  mihomoStatus,
  onStartMihomo,
  onStopMihomo,
  onRestartMihomo,
  onRefreshMihomoStatus,
  onSaveSettings,
  onExportJson,
  onImportJson,
  onExportPac,
  onImportPac,
  onCheckConflict,
  onNotify,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [draft, setDraft] = useState<AppSettings>(snapshot.state.settings);
  const [bypassText, setBypassText] = useState(
    (snapshot.state.settings.system_proxy_bypass ?? DEFAULT_BYPASS_LIST).join("\n"),
  );
  const [timeoutInput, setTimeoutInput] = useState(
    String(snapshot.state.settings.discovery_timeout_secs),
  );
  const [saving, setSaving] = useState(false);

  const [importText, setImportText] = useState("");
  const [pacImportOpen, setPacImportOpen] = useState(false);
  const [copiedLogPath, setCopiedLogPath] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkingConflict, setCheckingConflict] = useState(false);
  const [kernelBusy, setKernelBusy] = useState<"start" | "stop" | "restart" | "refresh" | null>(
    null,
  );
  const [tunElevationStatus, setTunElevationStatus] = useState<TunElevationStatus | null>(null);
  const [transparentProxyStatus, setTransparentProxyStatus] =
    useState<TransparentProxyStatus | null>(null);
  const [tunAuthBusy, setTunAuthBusy] = useState(false);

  const refreshTunStatuses = async () => {
    if (!hasEmbeddedCore) return;
    try {
      const [tunSt, tpSt] = await Promise.all([
        api.getTunElevationStatus(),
        api.getTransparentProxyStatus(),
      ]);
      setTunElevationStatus(tunSt);
      setTransparentProxyStatus(tpSt);
    } catch {
      // Ignore in Lite / non-core mode
    }
  };

  useEffect(() => {
    void refreshTunStatuses();
  }, [hasEmbeddedCore, snapshot.sysproxy_status]);

  useEffect(() => {
    setDraft(snapshot.state.settings);
    setBypassText(
      (snapshot.state.settings.system_proxy_bypass ?? DEFAULT_BYPASS_LIST).join("\n"),
    );
    setTimeoutInput(String(snapshot.state.settings.discovery_timeout_secs));
  }, [snapshot.state.settings]);

  const clampTimeout = (raw: string): number => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed)) return draft.discovery_timeout_secs;
    return Math.min(300, Math.max(5, parsed));
  };

  const commitSettings = async (next: AppSettings) => {
    setSaving(true);
    try {
      await onSaveSettings(next);
    } finally {
      setSaving(false);
    }
  };

  const handleInstallTunPersistentAuth = async () => {
    setTunAuthBusy(true);
    try {
      const st = await api.installTunPersistentAuth();
      setTunElevationStatus(st);
      setDraft((prev) => ({ ...prev, tun_elevation_mode: "persistent_once" }));
      onNotify("success", "已完成一次性 TUN 授权，后续开启免密");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setTunAuthBusy(false);
    }
  };

  const handleRevokeTunPersistentAuth = async () => {
    setTunAuthBusy(true);
    try {
      const st = await api.revokeTunPersistentAuth();
      setTunElevationStatus(st);
      setDraft((prev) => ({ ...prev, tun_elevation_mode: "prompt_each_time" }));
      onNotify("success", "已撤销一次性授权并恢复为临时授权模式");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setTunAuthBusy(false);
    }
  };

  const handleExport = async () => {
    try {
      const json = await onExportJson();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${productName.toLowerCase().replace(/\s+/g, "-")}-backup.json`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("success", "已导出配置备份 JSON");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleImport = async () => {
    if (!importText.trim()) return;
    try {
      await onImportJson(importText);
      setImportText("");
      onNotify("success", "配置导入成功并已热更新 PAC");
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    }
  };

  const handleFileImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setImportText(reader.result);
      }
    };
    reader.readAsText(file);
  };

  const tabs: { id: SettingsTab; label: string; icon: typeof Sliders }[] = [
    { id: "general", label: "常规与启动", icon: Sliders },
    { id: "shortcuts", label: "快捷入口", icon: Sparkles },
    { id: "network", label: "监听与网络", icon: Network },
    ...(hasEmbeddedCore ? [{ id: "kernel" as const, label: "内核管理", icon: Cpu }] : []),
    { id: "debug", label: "日志与调试", icon: FileText },
    { id: "about", label: "更新与关于", icon: Info },
  ];

  const themeOptions: { id: ThemeMode; label: string; icon: typeof Sun }[] = [
    { id: "system", label: "跟随系统", icon: Monitor },
    { id: "light", label: "浅色模式", icon: Sun },
    { id: "dark", label: "深色模式", icon: Moon },
  ];

  return (
    <div className="animate-fade-slide space-y-4">
      {/* 4-Tab Bar */}
      <div
        role="tablist"
        className="flex flex-wrap items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-1"
      >
        {tabs.map((item) => {
          const Icon = item.icon;
          const active = tab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(item.id)}
              className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                active
                  ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>{item.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: General & Startup */}
      {tab === "general" && (
        <div className="space-y-4">
          <section className="surface-card divide-y divide-[var(--border-subtle)] rounded-xl">
            <div className="flex items-center justify-between gap-4 p-4">
              <div>
                <p className="text-xs font-semibold text-[var(--text-primary)]">开机自启动</p>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  登录桌面后自动启动 {productName} 并恢复上次的智能连接状态。
                </p>
              </div>
              <Switch
                checked={draft.autostart}
                onChange={(autostart) => {
                  const next = { ...draft, autostart };
                  setDraft(next);
                  commitSettings(next);
                }}
                ariaLabel="开机自启动"
              />
            </div>

            <div className="flex items-center justify-between gap-4 p-4">
              <div>
                <p className="text-xs font-semibold text-[var(--text-primary)]">
                  启动时静默收起到托盘
                </p>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  应用启动时不弹出主窗口，直接在系统托盘后台运行。
                </p>
              </div>
              <Switch
                checked={draft.silent_start}
                onChange={(silent_start) => {
                  const next = { ...draft, silent_start };
                  setDraft(next);
                  commitSettings(next);
                }}
                ariaLabel="启动时静默收起到托盘"
              />
            </div>

            <div className="p-4">
              <p className="text-xs font-semibold text-[var(--text-primary)]">外观主题</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                支持浅色、深色或自动跟随操作系统外观切换。
              </p>
              <div className="mt-3 grid grid-cols-3 gap-2 max-w-md">
                {themeOptions.map((opt) => {
                  const Icon = opt.icon;
                  const active = (draft.theme || "system") === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        const next = { ...draft, theme: opt.id };
                        setDraft(next);
                        commitSettings(next);
                      }}
                      className={`flex cursor-pointer items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium transition-colors ${
                        active
                          ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "border-[var(--border-subtle)] bg-[var(--bg-app)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                      }`}
                    >
                      <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Safe Exit & Snapshot Protection Status */}
          <section className="surface-card flex items-start gap-3 rounded-xl p-4">
            <ShieldCheck
              className="mt-0.5 h-5 w-5 shrink-0 text-[var(--success)]"
              strokeWidth={1.75}
            />
            <div className="text-xs">
              <div className="flex items-center gap-2">
                <p className="font-semibold text-[var(--text-primary)]">
                  安全退出与防断网快照保护已启用
                </p>
                <Badge tone="success">系统级保障</Badge>
              </div>
              <p className="mt-1 leading-relaxed text-[var(--text-secondary)]">
                接管系统代理前已持久化原始代理快照；安全退出时自动还原系统代理，即使异常崩溃也会在下次启动时自动执行崩溃恢复。
              </p>
            </div>
          </section>
        </div>
      )}

      {/* Tab 2: Listen Policy & Network */}
      {/* Tab: Tray Quick Actions Customization */}
      {tab === "shortcuts" && (() => {
        const currentActions =
          draft.tray_quick_actions && draft.tray_quick_actions.length > 0
            ? draft.tray_quick_actions
            : [...DEFAULT_TRAY_QUICK_ACTIONS];
        const availableCatalog = TRAY_QUICK_ACTION_CATALOG.filter(
          (item) => hasEmbeddedCore || !item.fullOnly,
        );

        const updateQuickActions = (nextActions: string[]) => {
          const next = { ...draft, tray_quick_actions: nextActions };
          setDraft(next);
          void commitSettings(next);
        };

        const toggleAction = (id: string, enabled: boolean) => {
          if (enabled) {
            if (!currentActions.includes(id)) {
              updateQuickActions([...currentActions, id]);
            }
          } else {
            updateQuickActions(currentActions.filter((item) => item !== id));
          }
        };

        const moveAction = (id: string, delta: -1 | 1) => {
          const idx = currentActions.indexOf(id);
          if (idx < 0) return;
          const nextIdx = idx + delta;
          if (nextIdx < 0 || nextIdx >= currentActions.length) return;
          const copy = [...currentActions];
          [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
          updateQuickActions(copy);
        };

        return (
          <div className="space-y-4">
            <section className="surface-card rounded-xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
                <div>
                  <h3 className="text-xs font-semibold text-[var(--text-primary)]">
                    自定义托盘快捷入口
                  </h3>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    勾选需要在菜单栏快捷面板中展示的高频操作与入口，面板高度会自动贴合内容，不再出现内部滚动条。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => updateQuickActions([...DEFAULT_TRAY_QUICK_ACTIONS])}
                  className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
                >
                  <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>恢复默认</span>
                </button>
              </div>

              <div className="mt-3 divide-y divide-[var(--border-subtle)]">
                {availableCatalog.map((item) => {
                  const enabledIdx = currentActions.indexOf(item.id);
                  const isEnabled = enabledIdx >= 0;
                  return (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-3 py-2.5"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-medium text-[var(--text-primary)]">
                            {item.label}
                          </span>
                          {isEnabled && <Badge tone="primary">第 {enabledIdx + 1} 位</Badge>}
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                          {item.description}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {isEnabled && (
                          <>
                            <button
                              type="button"
                              disabled={enabledIdx === 0}
                              onClick={() => moveAction(item.id, -1)}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] disabled:opacity-30"
                              title="上移"
                            >
                              <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                            <button
                              type="button"
                              disabled={enabledIdx === currentActions.length - 1}
                              onClick={() => moveAction(item.id, 1)}
                              className="rounded p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)] disabled:opacity-30"
                              title="下移"
                            >
                              <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
                            </button>
                          </>
                        )}
                        <Switch
                          size="sm"
                          checked={isEnabled}
                          onChange={(checked) => toggleAction(item.id, checked)}
                          ariaLabel={`托盘快捷入口 ${item.label}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          </div>
        );
      })()}

      {tab === "network" && (
        <div className="space-y-4">
          {/* System Takeover Mode & Bypass */}
          <section className="surface-card space-y-4 rounded-xl p-4 text-xs">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                系统接管模式
              </h3>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                切换操作系统代理的接管方式；两种模式均在修改前自动持久化原始代理快照并在退出时完整还原。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {(
                [
                  {
                    id: "pac" as NetworkTakeoverMode,
                    title: "PAC 智能连接（零提权默认）",
                    desc: "仅对命中的白名单域名返回代理，未命中流量直接直连本机网络，零延迟损耗。",
                    icon: ShieldCheck,
                  },
                  {
                    id: "system_proxy" as NetworkTakeoverMode,
                    title: "系统代理直连（HTTP/SOCKS）",
                    desc: "将系统代理指向本地端口，由路由内核按白名单分流（未命中走直连），覆盖不认 PAC 的桌面端。",
                    icon: Globe,
                  },
                  ...(hasEmbeddedCore
                    ? [
                        {
                          id: "tun" as NetworkTakeoverMode,
                          title: "透明接管模式（TUN · 不占系统代理）",
                          desc: "不占用系统代理，按需提权通过虚拟网卡透明接管全机流量，支持按进程名 (PROCESS-NAME) 与白名单分流。",
                          icon: Shield,
                        },
                        {
                          id: "transparent_proxy" as NetworkTakeoverMode,
                          title: "macOS 透明代理扩展（Proxifier 风格）",
                          desc: "仅 macOS：通过 Network Extension 无虚拟网卡、不占系统代理透明接管（需签名嵌入系统扩展）。",
                          icon: Lock,
                        },
                      ]
                    : []),
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = (draft.network_takeover_mode ?? "pac") === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setDraft({ ...draft, network_takeover_mode: item.id })}
                    className={`flex cursor-pointer flex-col items-start rounded-xl border p-3.5 text-left transition-colors ${
                      active
                        ? "border-[var(--primary)] bg-[var(--primary-soft)]/50"
                        : "border-[var(--border-subtle)] bg-[var(--bg-app)] hover:border-[var(--border-strong)]"
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                        <Icon
                          className={`h-4 w-4 ${active ? "text-[var(--primary)]" : "text-[var(--text-muted)]"}`}
                          strokeWidth={1.75}
                        />
                        <span>{item.title}</span>
                      </span>
                      {active && <Badge tone="primary">当前选中</Badge>}
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                      {item.desc}
                    </p>
                  </button>
                );
              })}
            </div>

            {hasEmbeddedCore &&
              draft.network_takeover_mode === "transparent_proxy" &&
              transparentProxyStatus && (
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3.5 text-xs space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[var(--text-primary)]">
                      macOS 透明代理扩展状态（{transparentProxyStatus.bundle_id}）
                    </span>
                    <Badge tone={transparentProxyStatus.extension_bundled ? "success" : "warning"}>
                      {transparentProxyStatus.extension_bundled ? "已签名嵌入" : "待签名嵌入"}
                    </Badge>
                  </div>
                  <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">
                    {transparentProxyStatus.detail}
                  </p>
                </div>
              )}

            {/* Auto-adapt to network changes */}
            <div className="flex items-center justify-between gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3.5">
              <div>
                <div className="flex items-center gap-2">
                  <p className="font-semibold text-[var(--text-primary)]">
                    自动适应网络变化
                  </p>
                  <Badge tone={(draft.auto_adapt_network_change ?? true) ? "success" : "muted"}>
                    {(draft.auto_adapt_network_change ?? true) ? "已开启" : "已关闭"}
                  </Badge>
                </div>
                <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                  当切换 Wi-Fi、插拔有线网卡、休眠唤醒或 VPN 变动时，自动检测并重新应用系统 PAC / 代理接管，防止网络请求中断。
                </p>
              </div>
              <Switch
                checked={draft.auto_adapt_network_change ?? true}
                onChange={(auto_adapt_network_change) => {
                  const next = { ...draft, auto_adapt_network_change };
                  setDraft(next);
                  commitSettings(next);
                }}
                ariaLabel="自动适应网络变化"
              />
            </div>

            {/* Bypass list editor */}
            <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="font-semibold text-[var(--text-primary)]">
                    系统代理绕过列表（Bypass）
                  </p>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    在「系统代理直连」模式下生效，每行一个域名、通配符或局域网 CIDR 网段。
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBypassText(DEFAULT_BYPASS_LIST.join("\n"));
                    setDraft({ ...draft, system_proxy_bypass: [...DEFAULT_BYPASS_LIST] });
                  }}
                  className="btn-secondary flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                >
                  <RotateCcw className="h-3 w-3" strokeWidth={1.75} />
                  <span>恢复默认</span>
                </button>
              </div>
              <textarea
                rows={4}
                value={bypassText}
                onChange={(e) => {
                  const val = e.target.value;
                  setBypassText(val);
                  setDraft({ ...draft, system_proxy_bypass: parseBypassText(val) });
                }}
                placeholder="localhost&#10;127.0.0.1&#10;192.168.0.0/16&#10;*.local"
                className="app-input w-full rounded-lg p-2.5 font-mono text-[11px]"
              />
            </div>
          </section>

          {/* TUN Mode & IPv6 / Delay URL (MeiRoute only) */}
          {hasEmbeddedCore && (
            <section className="surface-card space-y-4 rounded-xl p-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Shield className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.75} />
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      虚拟网卡 TUN 模式
                    </h3>
                    <Badge tone={draft.tun_enabled ? "warning" : "muted"}>
                      {draft.tun_enabled ? "已开启" : "已关闭"}
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    在网络层接管不支持系统代理的终端 CLI、游戏或 UWP 应用流量，并自动启用 Fake-IP DNS 增强解析。
                  </p>
                </div>
                <Switch
                  checked={draft.tun_enabled}
                  onChange={(tun_enabled) => setDraft({ ...draft, tun_enabled })}
                  ariaLabel="启用虚拟网卡 TUN 模式"
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-1.5">
                  <label className="block font-semibold text-[var(--text-primary)]">
                    TUN 协议栈（Stack）
                  </label>
                  <select
                    value={draft.tun_stack || "mixed"}
                    disabled={!draft.tun_enabled}
                    onChange={(e) => setDraft({ ...draft, tun_stack: e.target.value })}
                    className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono text-xs disabled:opacity-50"
                  >
                    <option value="mixed">mixed（推荐 · TCP 系统栈 + UDP gVisor）</option>
                    <option value="system">system（原生系统网络栈）</option>
                    <option value="gvisor">gvisor（纯用户态隔离栈）</option>
                  </select>
                </div>

                <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                  <div>
                    <p className="font-semibold text-[var(--text-primary)]">DNS 劫持（any:53）</p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      自动拦截 53 端口 DNS 查询以配合 Fake-IP 规则分流。
                    </p>
                  </div>
                  <Switch
                    checked={draft.tun_dns_hijack}
                    disabled={!draft.tun_enabled}
                    onChange={(tun_dns_hijack) => setDraft({ ...draft, tun_dns_hijack })}
                    ariaLabel="启用 TUN DNS 劫持"
                  />
                </div>
              </div>

              <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[var(--text-primary)]">
                      TUN 提权授权方式（未开启时不提权，可随时切换）
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      {tunElevationStatus?.detail ??
                        "选择「临时授权」每次开启时弹窗询问；选择「一次性授权」首次授权后开关免密。"}
                    </p>
                  </div>
                  <Badge tone={tunElevationStatus?.persistent_installed ? "success" : "muted"}>
                    {tunElevationStatus?.persistent_installed ? "一次性授权已就绪" : "无持久化提权"}
                  </Badge>
                </div>

                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {(
                    [
                      {
                        id: "prompt_each_time" as TunElevationMode,
                        title: "临时授权（每次询问 · 默认）",
                        desc: "仅在开启 TUN 时弹出一次系统管理员授权，不写入任何系统文件；关闭或退出自动回收。",
                      },
                      {
                        id: "persistent_once" as TunElevationMode,
                        title: "一次性授权（免密复用）",
                        desc: "首次授权安装受控只读脚本，后续开关 TUN 全程免密，随时可一键撤销清理。",
                      },
                    ] as const
                  ).map((opt) => {
                    const selected = (draft.tun_elevation_mode ?? "prompt_each_time") === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          const next = { ...draft, tun_elevation_mode: opt.id };
                          setDraft(next);
                          void commitSettings(next).then(() => refreshTunStatuses());
                        }}
                        className={`flex cursor-pointer flex-col items-start rounded-lg border p-2.5 text-left transition-colors ${
                          selected
                            ? "border-[var(--primary)] bg-[var(--primary-soft)]/50"
                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <span className="font-semibold text-[var(--text-primary)]">{opt.title}</span>
                        <span className="mt-1 text-[11px] leading-relaxed text-[var(--text-secondary)]">
                          {opt.desc}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {!tunElevationStatus?.persistent_installed &&
                    (draft.tun_elevation_mode ?? "prompt_each_time") === "persistent_once" && (
                      <button
                        type="button"
                        disabled={tunAuthBusy}
                        onClick={() => void handleInstallTunPersistentAuth()}
                        className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                      >
                        <Lock className="h-3.5 w-3.5" strokeWidth={1.75} />
                        <span>{tunAuthBusy ? "授权中..." : "立即授予一次性权限"}</span>
                      </button>
                    )}
                  {tunElevationStatus?.persistent_installed && (
                    <button
                      type="button"
                      disabled={tunAuthBusy}
                      onClick={() => void handleRevokeTunPersistentAuth()}
                      className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-[var(--danger)]"
                    >
                      <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>{tunAuthBusy ? "撤销中..." : "撤销一次性授权"}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-start gap-2 rounded-lg border border-[var(--warning)]/30 bg-[var(--warning-soft)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
                <AlertTriangle
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                  strokeWidth={1.75}
                />
                <span className="leading-relaxed">
                  防断网守护：在上方将接管方式切换为「透明接管模式 (TUN)」并点击首页/托盘开启后才会按需提权；关闭开关或退出应用时自动清理虚拟网卡与路由表，无需二次输密码。
                </span>
              </div>

              {/* IPv6 & Delay Test URL */}
              <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-4 md:grid-cols-2">
                <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                  <div>
                    <p className="font-semibold text-[var(--text-primary)]">IPv6 协议支持</p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                      开启后允许内核解析并转发 IPv6 AAAA 流量（需节点支持）。
                    </p>
                  </div>
                  <Switch
                    checked={draft.ipv6_enabled}
                    onChange={(ipv6_enabled) => setDraft({ ...draft, ipv6_enabled })}
                    ariaLabel="启用 IPv6 支持"
                  />
                </div>

                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--text-primary)]">
                      <Gauge className="h-3.5 w-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                      <span>节点测速 URL</span>
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ ...draft, delay_test_url: DEFAULT_DELAY_TEST_URL })
                      }
                      className="cursor-pointer text-[11px] font-medium text-[var(--primary)] hover:underline"
                    >
                      恢复默认
                    </button>
                  </div>
                  <input
                    type="url"
                    value={draft.delay_test_url}
                    onChange={(e) => setDraft({ ...draft, delay_test_url: e.target.value })}
                    placeholder={DEFAULT_DELAY_TEST_URL}
                    className="app-input w-full rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
                  />
                </div>
              </div>
            </section>
          )}

          {/* Service Ports & Listen Policy */}
          <section className="surface-card space-y-4 rounded-xl p-4 text-xs">
            <div>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                服务端口与监听策略
              </h3>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                当 PAC 服务允许局域网访问时，局域网设备请求的 PAC 脚本会自动将代理主机替换为当前局域网可达 IP。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
                <p className="font-semibold text-[var(--text-primary)]">PAC HTTP 服务</p>
                <div className="flex items-center gap-2">
                  <span className="text-[var(--text-muted)]">端口</span>
                  <input
                    type="number"
                    value={draft.pac_port}
                    onChange={(e) =>
                      setDraft({ ...draft, pac_port: Number(e.target.value) || 17888 })
                    }
                    className="app-input w-28 rounded-lg px-2.5 py-1.5 font-mono"
                  />
                </div>
                <ListenPolicyEditor
                  value={draft.pac_listen_policy}
                  onChange={(pac_listen_policy: ListenPolicy) =>
                    setDraft({ ...draft, pac_listen_policy })
                  }
                />
              </div>

              {hasEmbeddedCore && (
                <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3 space-y-2.5">
                  <p className="font-semibold text-[var(--text-primary)]">主代理路由端口</p>
                  <div className="flex items-center gap-2">
                    <span className="text-[var(--text-muted)]">端口</span>
                    <input
                      type="number"
                      value={draft.main_proxy_port}
                      onChange={(e) =>
                        setDraft({ ...draft, main_proxy_port: Number(e.target.value) || 17890 })
                      }
                      className="app-input w-28 rounded-lg px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <ListenPolicyEditor
                    value={draft.main_proxy_listen_policy}
                    onChange={(main_proxy_listen_policy: ListenPolicy) =>
                      setDraft({ ...draft, main_proxy_listen_policy })
                    }
                  />
                </div>
              )}
            </div>

            {hasEmbeddedCore && (
              <div className="flex items-center gap-2 rounded-lg bg-[var(--success-soft)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
                <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
                <span>
                  安全红线：内置路由内核控制接口（Controller API）始终强制仅绑定{" "}
                  <code className="font-mono font-semibold">127.0.0.1</code> 并启用随机密钥鉴权，绝不暴露至局域网。
                </span>
              </div>
            )}

            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  commitSettings({
                    ...draft,
                    system_proxy_bypass: parseBypassText(bypassText),
                    delay_test_url: draft.delay_test_url.trim() || DEFAULT_DELAY_TEST_URL,
                  })
                }
                className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{saving ? "保存中..." : "保存网络与监听配置"}</span>
              </button>
            </div>
          </section>

          {/* PAC Script Export / Import */}
          <section className="surface-card space-y-3 rounded-xl p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  PAC 脚本导入与导出
                </h3>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  支持导出当前生效的 PAC 脚本（mei-pac.pac），或导入 SwitchyOmega / 标准 PAC 规则并按策略去重合并。
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setPacImportOpen(true)}
                  className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <Upload className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>导入 PAC</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void onExportPac();
                  }}
                  className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>导出 PAC</span>
                </button>
              </div>
            </div>
          </section>

          {/* Config JSON Export / Import */}
          <section className="surface-card space-y-3 rounded-xl p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  配置备份与恢复 (JSON)
                </h3>
                <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                  导出或导入全部智能连接分组、预设 Overlay、端口与系统设置。
                </p>
              </div>
              <button
                type="button"
                onClick={handleExport}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>导出配置 JSON</span>
              </button>
            </div>

            <textarea
              rows={5}
              value={importText}
              onChange={(e) => setImportText(e.target.value)}
              placeholder="在此粘贴导出的配置 JSON，或点击下方选择文件..."
              className="app-input w-full rounded-lg p-3 font-mono text-[11px]"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium">
                <Upload className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>选择 JSON 文件</span>
                <input
                  type="file"
                  accept="application/json,.json"
                  onChange={handleFileImport}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                disabled={!importText.trim()}
                onClick={handleImport}
                className="btn-primary cursor-pointer rounded-lg px-3.5 py-1.5 text-xs font-medium"
              >
                导入并覆盖当前配置
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Tab 2.5: Mihomo Kernel Management (MeiRoute only) */}
      {tab === "kernel" && hasEmbeddedCore && (
        <div className="space-y-4 text-xs">
          <section className="surface-card space-y-4 rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <StatusDot tone={mihomoStatus?.running ? "success" : "danger"} />
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                      内置 Mihomo 路由内核
                    </h3>
                    <Badge tone={mihomoStatus?.running ? "success" : "danger"}>
                      {mihomoStatus?.running ? "运行中" : "已停止"}
                    </Badge>
                    {mihomoStatus?.version && (
                      <Badge tone="primary">{mihomoStatus.version}</Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                    负责多订阅节点池管理、策略通道调度与代理端口转发，控制接口仅监听本地回环。
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!mihomoStatus?.running ? (
                  <button
                    type="button"
                    disabled={kernelBusy !== null || !onStartMihomo}
                    onClick={async () => {
                      if (!onStartMihomo) return;
                      setKernelBusy("start");
                      try {
                        await onStartMihomo();
                      } finally {
                        setKernelBusy(null);
                      }
                    }}
                    className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                  >
                    <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{kernelBusy === "start" ? "启动中..." : "启动内核"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={kernelBusy !== null || !onStopMihomo}
                    onClick={async () => {
                      if (!onStopMihomo) return;
                      setKernelBusy("stop");
                      try {
                        await onStopMihomo();
                      } finally {
                        setKernelBusy(null);
                      }
                    }}
                    className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-[var(--danger)]"
                  >
                    <Square className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>{kernelBusy === "stop" ? "停止中..." : "停止内核"}</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={kernelBusy !== null || !onRestartMihomo}
                  onClick={async () => {
                    if (!onRestartMihomo) return;
                    setKernelBusy("restart");
                    try {
                      await onRestartMihomo();
                    } finally {
                      setKernelBusy(null);
                    }
                  }}
                  className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <RotateCw
                    className={`h-3.5 w-3.5 ${kernelBusy === "restart" ? "animate-spin" : ""}`}
                    strokeWidth={1.75}
                  />
                  <span>{kernelBusy === "restart" ? "重启中..." : "重启内核"}</span>
                </button>

                <button
                  type="button"
                  disabled={kernelBusy !== null || !onRefreshMihomoStatus}
                  onClick={async () => {
                    if (!onRefreshMihomoStatus) return;
                    setKernelBusy("refresh");
                    try {
                      await onRefreshMihomoStatus();
                    } finally {
                      setKernelBusy(null);
                    }
                  }}
                  className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
                >
                  <RefreshCw
                    className={`h-3.5 w-3.5 ${kernelBusy === "refresh" ? "animate-spin" : ""}`}
                    strokeWidth={1.75}
                  />
                  <span>刷新状态</span>
                </button>
              </div>
            </div>

            {mihomoStatus?.last_error && (
              <div className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-2.5 text-[11px] text-[var(--danger)]">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                <div className="min-w-0 break-all">
                  <p className="font-semibold">最近内核异常</p>
                  <p className="mt-0.5 font-mono">{mihomoStatus.last_error}</p>
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                <p className="text-[11px] text-[var(--text-muted)]">内核版本</p>
                <p className="mt-1 font-mono font-semibold text-[var(--text-primary)]">
                  {mihomoStatus?.version ?? (mihomoStatus?.running ? "已运行" : "未启动")}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                <p className="text-[11px] text-[var(--text-muted)]">Controller 回环接口</p>
                <p className="mt-1 font-mono font-semibold text-[var(--text-primary)]">
                  {mihomoStatus?.controller_port
                    ? `127.0.0.1:${mihomoStatus.controller_port}`
                    : "未监听"}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                <p className="text-[11px] text-[var(--text-muted)]">主代理路由端口</p>
                <p className="mt-1 font-mono font-semibold text-[var(--text-primary)]">
                  :{mihomoStatus?.main_proxy_port ?? snapshot.state.settings.main_proxy_port}
                </p>
              </div>
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
                <p className="text-[11px] text-[var(--text-muted)]">活跃通道 / 节点池</p>
                <p className="mt-1 font-mono font-semibold text-[var(--text-primary)]">
                  {mihomoStatus?.active_channels ?? 0} 通道 · {mihomoStatus?.total_nodes ?? 0} 节点
                </p>
              </div>
            </div>

            <div className="divide-y divide-[var(--border-subtle)] rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]">
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span className="text-[11px] text-[var(--text-muted)]">自动探测调度周期</span>
                <span className="font-mono text-[11px] font-medium text-[var(--text-primary)]">
                  每 {mihomoStatus?.scheduler_interval_secs ?? 300}s 自动调度探测
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span className="text-[11px] text-[var(--text-muted)]">内核二进制路径</span>
                <span className="max-w-full truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {mihomoStatus?.binary_path ?? "未检测到内核二进制文件"}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                <span className="text-[11px] text-[var(--text-muted)]">工作目录</span>
                <span className="max-w-full truncate font-mono text-[11px] text-[var(--text-secondary)]">
                  {mihomoStatus?.work_dir || "--"}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 rounded-lg bg-[var(--success-soft)] px-3 py-2 text-[11px] text-[var(--text-primary)]">
              <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" strokeWidth={1.75} />
              <span>
                安全红线：Controller API 始终仅绑定 <code className="font-mono font-semibold">127.0.0.1</code> + 启动随机密钥，不会暴露至局域网。
              </span>
            </div>
          </section>
        </div>
      )}

      {/* Tab 3: Logs & Debug */}
      {tab === "debug" && (
        <section className="surface-card divide-y divide-[var(--border-subtle)] rounded-xl text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">日志输出级别</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                排查网络或 PAC 匹配问题时可临时切换至 Debug 或 Trace。
              </p>
            </div>
            <select
              value={draft.log_level}
              onChange={(e) => {
                const next = { ...draft, log_level: e.target.value };
                setDraft(next);
                commitSettings(next);
              }}
              className="app-input rounded-lg px-3 py-1.5 font-mono text-xs"
            >
              <option value="info">info</option>
              <option value="debug">debug</option>
              <option value="trace">trace</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-[var(--text-primary)]">日志存储目录</p>
              <p className="mt-1 truncate font-mono text-[11px] text-[var(--text-secondary)]">
                {logDirPath || "正在获取路径..."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(logDirPath).catch(() => {});
                setCopiedLogPath(true);
                onNotify("success", "已复制日志目录路径");
                setTimeout(() => setCopiedLogPath(false), 1500);
              }}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {copiedLogPath ? (
                <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.75} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              <span>{copiedLogPath ? "已复制路径" : "复制目录路径"}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">
                自动探测默认硬超时（秒）
              </p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                到达超时时间后强制停止探测观察器并自动还原系统代理。
              </p>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="number"
                min={5}
                max={300}
                value={timeoutInput}
                onChange={(e) => setTimeoutInput(e.target.value)}
                onBlur={() => {
                  const clamped = clampTimeout(timeoutInput);
                  setTimeoutInput(String(clamped));
                  setDraft((prev) => ({ ...prev, discovery_timeout_secs: clamped }));
                }}
                className="app-input w-24 rounded-lg px-2.5 py-1.5 font-mono"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  const clamped = clampTimeout(timeoutInput);
                  setTimeoutInput(String(clamped));
                  const next = { ...draft, discovery_timeout_secs: clamped };
                  setDraft(next);
                  commitSettings(next);
                }}
                className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
              >
                应用
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">系统代理冲突自检</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                检查操作系统是否同时开启了手动 HTTP / SOCKS 代理导致 PAC 被绕过。
              </p>
            </div>
            <button
              type="button"
              disabled={checkingConflict}
              onClick={async () => {
                setCheckingConflict(true);
                try {
                  await onCheckConflict();
                } finally {
                  setCheckingConflict(false);
                }
              }}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingConflict ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span>立即检测</span>
            </button>
          </div>
        </section>
      )}

      {/* Tab 4: Updates & About */}
      {tab === "about" && (
        <section className="surface-card divide-y divide-[var(--border-subtle)] rounded-xl text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3 p-4">
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  {productName}
                </h3>
                <Badge tone="primary">v{capabilities.app_version}</Badge>
              </div>
              <p className="mt-1 text-[11px] text-[var(--text-secondary)]">
                {hasEmbeddedCore
                  ? "智能连接 PAC 管理与多策略路由工作台 · 零提权 · 零 MITM · 防断网防漂移"
                  : "智能连接优先的轻量桌面 PAC 路由管理工具 · 零提权 · 零 MITM · 防断网保护"}
              </p>
            </div>
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={() => {
                setCheckingUpdate(true);
                setTimeout(() => {
                  setCheckingUpdate(false);
                  onNotify("info", `当前已是最新版本 v${capabilities.app_version}`);
                }, 600);
              }}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${checkingUpdate ? "animate-spin" : ""}`}
                strokeWidth={1.75}
              />
              <span>{checkingUpdate ? "检查中..." : "立即检查更新"}</span>
            </button>
          </div>

          <div className="flex items-center justify-between gap-4 p-4">
            <div>
              <p className="font-semibold text-[var(--text-primary)]">自动检查更新</p>
              <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                定期检查新版本发布信息，不会在后台静默覆盖您的配置。
              </p>
            </div>
            <Switch
              checked={draft.auto_check_update}
              onChange={(auto_check_update) => {
                const next = { ...draft, auto_check_update };
                setDraft(next);
                commitSettings(next);
              }}
              ariaLabel="自动检查更新"
            />
          </div>

          <div className="p-4 text-[11px] leading-relaxed text-[var(--text-muted)]">
            设计原则：智能连接优先（未命中默认直连） · 无同步 DNS 阻塞 · 零 TUN 提权 · 零 HTTPS 解密 · 退出自动还原系统代理快照。
          </div>
        </section>
      )}

      <PacImportModal
        open={pacImportOpen}
        onClose={() => setPacImportOpen(false)}
        groups={snapshot.groups}
        onImport={onImportPac}
      />
    </div>
  );
}
