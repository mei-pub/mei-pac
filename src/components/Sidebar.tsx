import type { ComponentType } from "react";
import {
  LayoutDashboard,
  Network,
  ShieldCheck,
  Radar,
  Plug,
  GitBranch,
  Layers,
  Activity,
  Terminal,
  Puzzle,
  ScrollText,
  Settings,
  X,
  Power,
} from "lucide-react";
import type { NetworkTakeoverMode, PageId, SysProxyStatus } from "../types/ipc";
import { BrandLogo } from "./BrandLogo";
import { StatusDot, Switch } from "./UiPrimitives";

export interface NavItemDef {
  id: PageId;
  label: string;
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
}

export function getNavItems(hasEmbeddedCore: boolean): NavItemDef[] {
  const base: NavItemDef[] = [
    { id: "overview", label: "概览", icon: LayoutDashboard },
    { id: "takeover", label: "网络接管", icon: Network },
    { id: "rules", label: "智能连接", icon: ShieldCheck },
    { id: "discovery", label: "自动探测", icon: Radar },
  ];

  if (hasEmbeddedCore) {
    base.push(
      { id: "channels", label: "策略通道", icon: GitBranch },
      { id: "subs", label: "订阅与节点", icon: Layers },
      { id: "connections", label: "流量与连接", icon: Activity },
    );
  } else {
    base.push({ id: "ports", label: "代理端口", icon: Plug });
  }

  base.push(
    { id: "pac", label: "PAC 预览与测试", icon: Terminal },
    { id: "extension", label: "浏览器扩展", icon: Puzzle },
    { id: "logs", label: "运行日志", icon: ScrollText },
    { id: "settings", label: "系统设置", icon: Settings },
  );
  return base;
}

interface SidebarProps {
  hasEmbeddedCore: boolean;
  productName: string;
  activePage: PageId;
  onSelectPage: (page: PageId) => void;
  sysProxyStatus: SysProxyStatus;
  takeoverMode?: NetworkTakeoverMode;
  pacPort: number;
  mainProxyPort?: number;
  discoveryActive: boolean;
  onToggleSysProxy: (enabled: boolean) => void;
  layoutTier: "wide" | "rail" | "drawer";
  compactHeight: boolean;
  drawerOpen: boolean;
  onCloseDrawer: () => void;
}

export function Sidebar({
  hasEmbeddedCore,
  productName,
  activePage,
  onSelectPage,
  sysProxyStatus,
  takeoverMode = "pac",
  pacPort,
  mainProxyPort = 17890,
  discoveryActive,
  onToggleSysProxy,
  layoutTier,
  compactHeight,
  drawerOpen,
  onCloseDrawer,
}: SidebarProps) {
  const navItems = getNavItems(hasEmbeddedCore);
  const pacActive = sysProxyStatus.kind !== "inactive";
  const takeoverShortLabel =
    takeoverMode === "tun"
      ? "透明接管 TUN"
      : takeoverMode === "transparent_proxy"
        ? "透明代理扩展"
        : takeoverMode === "system_proxy"
          ? "系统代理直连"
          : "系统 PAC";
  const takeoverSubText =
    takeoverMode === "tun"
      ? "utun 虚拟网卡 · 不占系统代理"
      : takeoverMode === "transparent_proxy"
        ? "macOS 透明代理 · 不占系统代理"
        : takeoverMode === "system_proxy"
          ? `127.0.0.1:${mainProxyPort}`
          : `127.0.0.1:${pacPort}/proxy.pac`;

  const handleSelect = (page: PageId) => {
    onSelectPage(page);
    if (layoutTier === "drawer") onCloseDrawer();
  };

  // Compact icon rail (680px - 959px)
  if (layoutTier === "rail") {
    return (
      <aside className="flex h-full w-[60px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        <div
          className={`flex shrink-0 items-center justify-center border-b border-[var(--border-subtle)] ${
            compactHeight ? "h-[42px]" : "h-[52px]"
          }`}
        >
          <BrandLogo hasEmbeddedCore={hasEmbeddedCore} size={compactHeight ? 24 : 28} />
        </div>

        <nav className="min-h-0 flex-1 space-y-1 overflow-y-auto px-1.5 py-2.5">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                title={item.label}
                aria-label={item.label}
                onClick={() => handleSelect(item.id)}
                className={`relative flex w-full cursor-pointer items-center justify-center rounded-lg py-2.5 transition-colors duration-150 ${
                  active
                    ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                }`}
              >
                <Icon className="h-[18px] w-[18px]" strokeWidth={1.75} />
                {item.id === "discovery" && discoveryActive && (
                  <span className="absolute top-1.5 right-1.5">
                    <StatusDot tone="warning" pulse />
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="shrink-0 border-t border-[var(--border-subtle)] p-2">
          <button
            type="button"
            title={`${takeoverShortLabel}${pacActive ? "运行中" : "已停用"}`}
            onClick={() => onToggleSysProxy(!pacActive)}
            className={`flex w-full cursor-pointer items-center justify-center rounded-lg py-2 transition-colors ${
              pacActive
                ? "bg-[var(--success-soft)] text-[var(--success)]"
                : "bg-[var(--bg-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Power className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
      </aside>
    );
  }

  const sidebarBody = (
    <div className="flex h-full w-[216px] shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {/* Brand header */}
      <div
        className={`flex shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4 ${
          compactHeight ? "h-[42px]" : "h-[52px]"
        }`}
      >
        <div className="flex items-center gap-2.5 overflow-hidden">
          <BrandLogo hasEmbeddedCore={hasEmbeddedCore} size={compactHeight ? 24 : 28} />
          <span className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
            {productName}
          </span>
        </div>
        {layoutTier === "drawer" && (
          <button
            type="button"
            onClick={onCloseDrawer}
            aria-label="关闭导航抽屉"
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        )}
      </div>

      {/* Independent scrolling nav */}
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2.5 py-2.5">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-xs font-medium transition-colors duration-150 ${
                compactHeight ? "py-1.5" : "py-2"
              } ${
                active
                  ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" strokeWidth={1.75} />
              <span className="flex-1 truncate text-left">{item.label}</span>
              {item.id === "discovery" && discoveryActive && <StatusDot tone="warning" pulse />}
            </button>
          );
        })}
      </nav>

      {/* Bottom network takeover status footer */}
      <div className="shrink-0 border-t border-[var(--border-subtle)] p-2.5">
        {compactHeight ? (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-muted)] px-2.5 py-1.5">
            <button
              type="button"
              onClick={() => handleSelect("takeover")}
              title="打开网络接管中心"
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 overflow-hidden text-left hover:text-[var(--primary)]"
            >
              <StatusDot tone={pacActive ? "success" : "muted"} />
              <span className="truncate text-[11px] font-medium text-[var(--text-primary)]">
                {takeoverShortLabel}
              </span>
            </button>
            <Switch
              size="sm"
              checked={pacActive}
              onChange={onToggleSysProxy}
              ariaLabel={`切换${takeoverShortLabel}`}
            />
          </div>
        ) : (
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-app)] p-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => handleSelect("takeover")}
                title="点击切换网络接管模式"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
              >
                <StatusDot tone={pacActive ? "success" : "muted"} pulse={pacActive} />
                <span className="truncate text-xs font-semibold text-[var(--text-primary)] hover:text-[var(--primary)]">
                  {pacActive ? `${takeoverShortLabel}运行中` : `${takeoverShortLabel}已停用`}
                </span>
              </button>
              <Switch
                size="sm"
                checked={pacActive}
                onChange={onToggleSysProxy}
                ariaLabel={`切换${takeoverShortLabel}`}
              />
            </div>
            <button
              type="button"
              onClick={() => handleSelect("takeover")}
              className="mt-1.5 block w-full cursor-pointer truncate text-left font-mono text-[11px] text-[var(--text-muted)] hover:text-[var(--primary)]"
            >
              {takeoverSubText}
            </button>
          </div>
        )}
      </div>
    </div>
  );

  // Slide-out drawer (< 680px)
  if (layoutTier === "drawer") {
    if (!drawerOpen) return null;
    return (
      <div className="fixed inset-0 z-40 flex">
        <div
          className="fixed inset-0 bg-slate-950/40 backdrop-blur-[1px]"
          onClick={onCloseDrawer}
        />
        <div className="animate-drawer relative z-10 h-full">{sidebarBody}</div>
      </div>
    );
  }

  return sidebarBody;
}
