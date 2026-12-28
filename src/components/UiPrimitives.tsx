import type { ReactNode } from "react";
import { X, CheckCircle2, AlertTriangle, Info, XCircle } from "lucide-react";
import type { ListenPolicy, SubscriptionSummaryWithRaw } from "../types/ipc";

export type BadgeTone = "primary" | "success" | "warning" | "danger" | "muted";

export function Badge({
  tone = "muted",
  children,
  className = "",
}: {
  tone?: BadgeTone;
  children: ReactNode;
  className?: string;
}) {
  const toneStyle: Record<BadgeTone, string> = {
    primary: "bg-[var(--primary-soft)] text-[var(--primary)]",
    success: "bg-[var(--success-soft)] text-[var(--success)]",
    warning: "bg-[var(--warning-soft)] text-[var(--warning)]",
    danger: "bg-[var(--danger-soft)] text-[var(--danger)]",
    muted: "bg-[var(--muted-badge-bg)] text-[var(--text-secondary)]",
  };
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap ${toneStyle[tone]} ${className}`}
    >
      {children}
    </span>
  );
}

export function StatusDot({
  tone = "muted",
  pulse = false,
}: {
  tone?: BadgeTone;
  pulse?: boolean;
}) {
  const colorMap: Record<BadgeTone, string> = {
    primary: "bg-[var(--primary)]",
    success: "bg-[var(--success)]",
    warning: "bg-[var(--warning)]",
    danger: "bg-[var(--danger)]",
    muted: "bg-[var(--text-muted)]",
  };
  return (
    <span className="relative inline-flex h-2 w-2 shrink-0">
      {pulse && (
        <span
          className={`absolute inline-flex h-full w-full rounded-full opacity-60 animate-ping ${colorMap[tone]}`}
        />
      )}
      <span className={`relative inline-flex h-2 w-2 rounded-full ${colorMap[tone]}`} />
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  disabled = false,
  ariaLabel,
  size = "md",
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  size?: "sm" | "md";
}) {
  const dims =
    size === "sm"
      ? { track: "h-4.5 w-8", thumb: "h-3.5 w-3.5", on: "translate-x-3.5", off: "translate-x-0.5" }
      : { track: "h-5 w-9", thumb: "h-4 w-4", on: "translate-x-4", off: "translate-x-0.5" };

  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex shrink-0 cursor-pointer items-center rounded-full transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] disabled:cursor-not-allowed disabled:opacity-50 ${dims.track} ${
        checked ? "bg-[var(--primary)]" : "bg-[var(--border-strong)]"
      }`}
    >
      <span
        className={`pointer-events-none inline-block transform rounded-full bg-white shadow-sm transition-transform duration-150 ${dims.thumb} ${
          checked ? dims.on : dims.off
        }`}
      />
    </button>
  );
}

export function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  widthClass = "max-w-lg",
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  widthClass?: string;
}) {
  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`popover-panel animate-popover flex max-h-[86vh] w-full flex-col overflow-hidden rounded-xl ${widthClass}`}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] px-4 py-3">
          <h3 className="text-sm font-semibold text-[var(--text-primary)]">{title}</h3>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
            aria-label="关闭"
          >
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">{children}</div>
        {footer && (
          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/60 px-4 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>
  );
}

export function ListenPolicyEditor({
  value,
  onChange,
  compact = false,
}: {
  value: ListenPolicy;
  onChange: (next: ListenPolicy) => void;
  compact?: boolean;
}) {
  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "space-y-2"}>
      <select
        value={value.type}
        onChange={(e) => {
          const t = e.target.value;
          if (t === "loopback_only") onChange({ type: "loopback_only" });
          else if (t === "lan_all") onChange({ type: "lan_all" });
          else onChange({ type: "custom", ip: value.type === "custom" ? value.ip : "192.168.1.10" });
        }}
        className="app-input rounded-lg px-2.5 py-1.5 text-xs font-medium"
      >
        <option value="loopback_only">仅本机 (127.0.0.1)</option>
        <option value="lan_all">允许局域网 (0.0.0.0)</option>
        <option value="custom">自定义监听 IP</option>
      </select>
      {value.type === "custom" && (
        <input
          type="text"
          value={value.ip}
          onChange={(e) => onChange({ type: "custom", ip: e.target.value })}
          placeholder="例如 192.168.1.100"
          className="app-input w-40 rounded-lg px-2.5 py-1.5 font-mono text-xs"
        />
      )}
    </div>
  );
}

export function formatListenPolicy(policy?: ListenPolicy | null): string {
  if (!policy) return "仅本机 (127.0.0.1)";
  switch (policy.type) {
    case "loopback_only":
      return "仅本机 (127.0.0.1)";
    case "lan_all":
      return "局域网 (0.0.0.0)";
    case "custom":
      return `自定义 (${policy.ip})`;
  }
}

export function listenHostForCopy(policy?: ListenPolicy | null): string {
  if (!policy || policy.type === "loopback_only") return "127.0.0.1";
  if (policy.type === "custom" && policy.ip.trim()) return policy.ip.trim();
  return "127.0.0.1";
}

export function delayTone(delayMs?: number | null): BadgeTone {
  if (delayMs == null) return "muted";
  if (delayMs < 120) return "success";
  if (delayMs < 260) return "warning";
  return "danger";
}

export function computeQuotaStats(sub: SubscriptionSummaryWithRaw): {
  remainingGb: number | null;
  totalGb: number | null;
  percent: number | null;
  sourceLabel: string;
} {
  if (sub.manual_quota_gb != null) {
    return {
      remainingGb: sub.manual_quota_gb,
      totalGb: null,
      percent: Math.min(100, Math.max(8, Math.round((sub.manual_quota_gb / 200) * 100))),
      sourceLabel: "手动标注",
    };
  }
  if (sub.userinfo && sub.userinfo.total > 0) {
    const totalGb = sub.userinfo.total / 1024 ** 3;
    const usedGb = (sub.userinfo.upload + sub.userinfo.download) / 1024 ** 3;
    const rem = Math.max(0, totalGb - usedGb);
    const pct = Math.min(100, Math.max(0, Math.round((rem / totalGb) * 100)));
    return {
      remainingGb: rem,
      totalGb,
      percent: pct,
      sourceLabel: "订阅上报",
    };
  }
  if (sub.remaining_gb != null) {
    return {
      remainingGb: sub.remaining_gb,
      totalGb: null,
      percent: 50,
      sourceLabel: "估算额度",
    };
  }
  return { remainingGb: null, totalGb: null, percent: null, sourceLabel: "未知额度" };
}

export interface ToastItem {
  id: number;
  tone: "success" | "error" | "info" | "warning";
  message: string;
}

export function ToastContainer({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="pointer-events-none fixed right-4 bottom-4 z-50 flex flex-col gap-2">
      {toasts.map((t) => {
        const Icon =
          t.tone === "success"
            ? CheckCircle2
            : t.tone === "error"
              ? XCircle
              : t.tone === "warning"
                ? AlertTriangle
                : Info;
        const iconColor =
          t.tone === "success"
            ? "text-[var(--success)]"
            : t.tone === "error"
              ? "text-[var(--danger)]"
              : t.tone === "warning"
                ? "text-[var(--warning)]"
                : "text-[var(--primary)]";

        return (
          <div
            key={t.id}
            className="popover-panel animate-popover pointer-events-auto flex max-w-sm items-center gap-2.5 rounded-lg px-3.5 py-2.5 text-xs text-[var(--text-primary)]"
          >
            <Icon className={`h-4 w-4 shrink-0 ${iconColor}`} strokeWidth={1.75} />
            <span className="flex-1 leading-relaxed">{t.message}</span>
            <button
              type="button"
              onClick={() => onDismiss(t.id)}
              className="text-[var(--text-muted)] hover:text-[var(--text-primary)]"
              aria-label="关闭提示"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
