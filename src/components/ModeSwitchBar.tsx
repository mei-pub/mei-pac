import { ShieldCheck, Globe, PauseCircle } from "lucide-react";
import type { ProxyMode } from "../types/ipc";

interface ModeSwitchBarProps {
  mode: ProxyMode;
  onChange: (mode: ProxyMode) => void;
  disabled?: boolean;
  compact?: boolean;
}

const MODES: { id: ProxyMode; label: string; shortLabel: string; icon: typeof ShieldCheck }[] = [
  { id: "whitelist", label: "智能连接", shortLabel: "智能", icon: ShieldCheck },
  { id: "global", label: "全局代理", shortLabel: "全局", icon: Globe },
  { id: "direct", label: "直连暂停", shortLabel: "直连", icon: PauseCircle },
];

export function ModeSwitchBar({
  mode,
  onChange,
  disabled = false,
  compact = false,
}: ModeSwitchBarProps) {
  return (
    <div
      role="tablist"
      aria-label="代理模式切换"
      className="inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-muted)] p-0.5"
    >
      {MODES.map((item) => {
        const Icon = item.icon;
        const active = mode === item.id;
        const activeColor =
          item.id === "whitelist"
            ? "text-[var(--success)]"
            : item.id === "global"
              ? "text-[var(--warning)]"
              : "text-[var(--text-secondary)]";

        return (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={active}
            disabled={disabled}
            onClick={() => onChange(item.id)}
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-md font-medium transition-all duration-150 disabled:cursor-not-allowed disabled:opacity-50 ${
              compact ? "px-2 py-1 text-[11px]" : "px-2.5 py-1 text-xs"
            } ${
              active
                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            <Icon
              className={`h-3.5 w-3.5 shrink-0 ${active ? activeColor : "text-current"}`}
              strokeWidth={1.75}
            />
            <span>{compact ? item.shortLabel : item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
