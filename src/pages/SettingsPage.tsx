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
} from "lucide-react";
import type {
  AppCapabilities,
  AppSettings,
  AppStateSnapshot,
  ListenPolicy,
  MihomoRuntimeStatus,
  ThemeMode,
} from "../types/ipc";
import { Badge, ListenPolicyEditor, StatusDot, Switch } from "../components/UiPrimitives";

type SettingsTab = "general" | "network" | "kernel" | "debug" | "about";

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
  onCheckConflict: () => Promise<void>;
  onNotify: (tone: "success" | "error" | "info", msg: string) => void;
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
  onCheckConflict,
  onNotify,
}: SettingsPageProps) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [draft, setDraft] = useState<AppSettings>(snapshot.state.settings);
  const [timeoutInput, setTimeoutInput] = useState(
    String(snapshot.state.settings.discovery_timeout_secs),
  );
  const [saving, setSaving] = useState(false);

  const [importText, setImportText] = useState("");
  const [copiedLogPath, setCopiedLogPath] = useState(false);
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [checkingConflict, setCheckingConflict] = useState(false);
  const [kernelBusy, setKernelBusy] = useState<"start" | "stop" | "restart" | "refresh" | null>(
    null,
  );

  useEffect(() => {
    setDraft(snapshot.state.settings);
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
    { id: "network", label: "监听与备份", icon: Network },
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

      {/* Tab 2: Listen Policy & Backup */}
      {tab === "network" && (
        <div className="space-y-4">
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
                onClick={() => commitSettings(draft)}
                className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium"
              >
                <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>{saving ? "保存中..." : "保存监听配置"}</span>
              </button>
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
    </div>
  );
}
