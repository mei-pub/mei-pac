import { useState } from "react";
import { Plus, Trash2, Star, Plug, Edit3 } from "lucide-react";
import type { ExternalPortConfig, ProxyProtocol } from "../types/ipc";
import { Badge, Modal, Switch } from "../components/UiPrimitives";

interface ExternalPortsPageProps {
  ports: ExternalPortConfig[];
  onSavePorts: (ports: ExternalPortConfig[]) => Promise<void>;
}

interface PortDraft {
  id: string;
  name: string;
  host: string;
  port: string;
  protocol: ProxyProtocol;
  is_default: boolean;
  enabled: boolean;
}

const EMPTY_DRAFT: PortDraft = {
  id: "",
  name: "",
  host: "127.0.0.1",
  port: "7890",
  protocol: "http",
  is_default: false,
  enabled: true,
};

export function ExternalPortsPage({ ports, onSavePorts }: ExternalPortsPageProps) {
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<PortDraft>(EMPTY_DRAFT);
  const [saving, setSaving] = useState(false);

  const openCreate = () => {
    setDraft({ ...EMPTY_DRAFT, is_default: ports.length === 0 });
    setModalOpen(true);
  };

  const openEdit = (p: ExternalPortConfig) => {
    setDraft({
      id: p.id,
      name: p.name,
      host: p.host,
      port: String(p.port),
      protocol: p.protocol,
      is_default: p.is_default,
      enabled: p.enabled,
    });
    setModalOpen(true);
  };

  const handleSaveDraft = async () => {
    const portNum = Number(draft.port);
    if (!draft.name.trim() || !draft.host.trim() || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return;
    }
    setSaving(true);
    try {
      const nextItem: ExternalPortConfig = {
        id: draft.id || `ext-${Date.now()}`,
        name: draft.name.trim(),
        host: draft.host.trim(),
        port: portNum,
        protocol: draft.protocol,
        is_default: draft.is_default,
        enabled: draft.enabled,
      };

      let nextList = draft.id
        ? ports.map((p) => (p.id === draft.id ? nextItem : p))
        : [...ports, nextItem];

      if (nextItem.is_default) {
        nextList = nextList.map((p) => ({ ...p, is_default: p.id === nextItem.id }));
      }
      await onSavePorts(nextList);
      setModalOpen(false);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (id: string, enabled: boolean) => {
    await onSavePorts(ports.map((p) => (p.id === id ? { ...p, enabled } : p)));
  };

  const handleSetDefault = async (id: string) => {
    await onSavePorts(ports.map((p) => ({ ...p, is_default: p.id === id })));
  };

  const handleDelete = async (id: string) => {
    const remaining = ports.filter((p) => p.id !== id);
    if (remaining.length > 0 && !remaining.some((p) => p.is_default)) {
      remaining[0] = { ...remaining[0], is_default: true };
    }
    await onSavePorts(remaining);
  };

  return (
    <div className="animate-fade-slide space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">外部代理端口管理</h2>
          <p className="mt-0.5 text-xs text-[var(--text-muted)]">
            配置本机或局域网已有的 HTTP / SOCKS5 代理出口，并在智能连接分组中按需绑定。
          </p>
        </div>
        <button
          type="button"
          onClick={openCreate}
          className="btn-primary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium"
        >
          <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>添加代理端口</span>
        </button>
      </div>

      {ports.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center rounded-xl py-14 text-center">
          <Plug className="h-8 w-8 text-[var(--text-muted)]/50" strokeWidth={1.5} />
          <p className="mt-2 text-xs text-[var(--text-muted)]">
            暂未配置外部代理端口，点击右上角「添加代理端口」开始配置。
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ports.map((p) => (
            <div
              key={p.id}
              className={`surface-card surface-card-hover flex flex-col justify-between rounded-xl p-4 ${
                p.enabled ? "" : "opacity-60"
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-semibold text-[var(--text-primary)]">
                        {p.name}
                      </span>
                      {p.is_default && <Badge tone="primary">默认出口</Badge>}
                    </div>
                    <p className="mt-1 font-mono text-xs text-[var(--text-secondary)]">
                      {p.protocol.toUpperCase()} · {p.host}:{p.port}
                    </p>
                  </div>
                  <Switch
                    size="sm"
                    checked={p.enabled}
                    onChange={(enabled) => handleToggleEnabled(p.id, enabled)}
                    ariaLabel={`启用 ${p.name}`}
                  />
                </div>
              </div>

              <div className="mt-4 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                {!p.is_default ? (
                  <button
                    type="button"
                    onClick={() => handleSetDefault(p.id)}
                    className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--primary)] hover:underline"
                  >
                    <Star className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>设为默认</span>
                  </button>
                ) : (
                  <span className="text-[11px] text-[var(--text-muted)]">全局默认回退出口</span>
                )}

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openEdit(p)}
                    className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]"
                    title="编辑"
                  >
                    <Edit3 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(p.id)}
                    className="rounded p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                    title="删除"
                  >
                    <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal
        open={modalOpen}
        title={draft.id ? "编辑外部代理端口" : "添加外部代理端口"}
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              disabled={saving || !draft.name.trim() || !draft.host.trim()}
              onClick={handleSaveDraft}
              className="btn-primary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
            >
              {saving ? "保存中..." : "保存"}
            </button>
          </>
        }
      >
        <div className="space-y-3 text-xs">
          <div>
            <label className="mb-1 block font-medium text-[var(--text-secondary)]">名称</label>
            <input
              type="text"
              value={draft.name}
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              placeholder="例如：本机代理 / 公司 HTTP 出口"
              className="app-input w-full rounded-lg px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <div className="col-span-2">
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">主机地址</label>
              <input
                type="text"
                value={draft.host}
                onChange={(e) => setDraft({ ...draft, host: e.target.value })}
                placeholder="127.0.0.1"
                className="app-input w-full rounded-lg px-3 py-2 font-mono"
              />
            </div>
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">端口</label>
              <input
                type="number"
                value={draft.port}
                onChange={(e) => setDraft({ ...draft, port: e.target.value })}
                className="app-input w-full rounded-lg px-3 py-2 font-mono"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="mb-1 block font-medium text-[var(--text-secondary)]">协议</label>
              <select
                value={draft.protocol}
                onChange={(e) => setDraft({ ...draft, protocol: e.target.value as ProxyProtocol })}
                className="app-input w-full rounded-lg px-2.5 py-2"
              >
                <option value="http">HTTP</option>
                <option value="socks5">SOCKS5</option>
              </select>
            </div>
            <div className="flex items-end pb-1.5">
              <label className="flex cursor-pointer items-center gap-2 text-[var(--text-secondary)]">
                <input
                  type="checkbox"
                  checked={draft.is_default}
                  onChange={(e) => setDraft({ ...draft, is_default: e.target.checked })}
                  className="accent-[var(--primary)]"
                />
                <span>设为默认出口</span>
              </label>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
