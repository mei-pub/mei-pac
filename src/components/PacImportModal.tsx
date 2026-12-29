import { useEffect, useState } from "react";
import { AlertTriangle, FileCode, Upload } from "lucide-react";
import type { AppGroup, PacImportStrategy } from "../types/ipc";
import { Modal } from "./UiPrimitives";

interface PacImportModalProps {
  open: boolean;
  onClose: () => void;
  groups: AppGroup[];
  defaultGroupId?: string | null;
  onImport: (params: {
    pacContent: string;
    strategy: PacImportStrategy;
    targetGroupId: string | null;
    newGroupName: string | null;
    targetId: string | null;
  }) => Promise<void>;
}

const NEW_GROUP_SENTINEL = "__new_group__";

const STRATEGY_OPTIONS: {
  id: PacImportStrategy;
  title: string;
  description: string;
  danger?: boolean;
}[] = [
  {
    id: "dedup_incremental",
    title: "去重后增量导入（推荐）",
    description: "与全库已有分组及已启用内置预设自动去重，仅将新规则追加到目标分组。",
  },
  {
    id: "overwrite_group",
    title: "不去重直接覆盖目标分组",
    description: "清空所选目标分组的现有规则，直接写入本次解析出的全部规则。",
  },
  {
    id: "clear_all_overwrite",
    title: "全量清除后全量覆盖导入",
    description: "清空所有自定义分组并禁用所有内置预设，仅保留本次导入规则在目标分组。",
    danger: true,
  },
];

export function PacImportModal({
  open,
  onClose,
  groups,
  defaultGroupId,
  onImport,
}: PacImportModalProps) {
  const [pacContent, setPacContent] = useState("");
  const [fileName, setFileName] = useState<string | null>(null);
  const [strategy, setStrategy] = useState<PacImportStrategy>("dedup_incremental");
  const [groupChoice, setGroupChoice] = useState<string>(NEW_GROUP_SENTINEL);
  const [newGroupName, setNewGroupName] = useState("导入 PAC");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setStrategy("dedup_incremental");
      if (defaultGroupId && groups.some((g) => g.id === defaultGroupId)) {
        setGroupChoice(defaultGroupId);
      } else {
        setGroupChoice(NEW_GROUP_SENTINEL);
      }
    }
  }, [open, defaultGroupId, groups]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        setPacContent(reader.result);
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  const handleSubmit = async () => {
    if (!pacContent.trim() || submitting) return;
    setSubmitting(true);
    try {
      const isNewGroup =
        groupChoice === NEW_GROUP_SENTINEL || strategy === "clear_all_overwrite";
      await onImport({
        pacContent,
        strategy,
        targetGroupId: isNewGroup ? null : groupChoice,
        newGroupName: isNewGroup ? newGroupName.trim() || "导入 PAC" : null,
        targetId: null,
      });
      setPacContent("");
      setFileName(null);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  const customGroups = groups.filter((g) => !g.is_preset);
  const presetGroups = groups.filter((g) => g.is_preset);

  return (
    <Modal open={open} onClose={onClose} title="导入 PAC 脚本规则" widthClass="max-w-xl">
      <div className="space-y-4 text-xs">
        {/* File picker + paste textarea */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="font-medium text-[var(--text-primary)]">
              PAC 脚本内容（支持 SwitchyOmega / 标准 PAC / 本软件导出脚本）
            </label>
            <label className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-medium">
              <FileCode className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>{fileName ? `已选: ${fileName}` : "选择 .pac 文件"}</span>
              <input
                type="file"
                accept=".pac,.js,.txt,application/x-ns-proxy-autoconfig"
                onChange={handleFileChange}
                className="hidden"
              />
            </label>
          </div>
          <textarea
            value={pacContent}
            onChange={(e) => setPacContent(e.target.value)}
            rows={5}
            placeholder='粘贴 PAC 脚本内容，例如 if (/(?:^|\.)example\.com$/.test(host)) return "+Proxy"; 或点击右上角选择 .pac 文件...'
            className="app-input w-full rounded-lg p-2.5 font-mono text-[11px] leading-relaxed"
          />
        </div>

        {/* Target group selection */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="block font-medium text-[var(--text-secondary)]">目标分组</label>
            <select
              value={strategy === "clear_all_overwrite" ? NEW_GROUP_SENTINEL : groupChoice}
              disabled={strategy === "clear_all_overwrite"}
              onChange={(e) => setGroupChoice(e.target.value)}
              className="app-input w-full rounded-lg px-2.5 py-1.5 text-xs"
            >
              <option value={NEW_GROUP_SENTINEL}>新建或按名称匹配分组</option>
              {customGroups.length > 0 && (
                <optgroup label="自定义分组">
                  {customGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.rules.length})
                    </option>
                  ))}
                </optgroup>
              )}
              {presetGroups.length > 0 && (
                <optgroup label="内置预设分组">
                  {presetGroups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.rules.length})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>

          {(groupChoice === NEW_GROUP_SENTINEL || strategy === "clear_all_overwrite") && (
            <div className="space-y-1">
              <label className="block font-medium text-[var(--text-secondary)]">新分组名称</label>
              <input
                type="text"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="例如：OP 或 导入 PAC"
                className="app-input w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </div>
          )}
        </div>

        {/* Import Strategy */}
        <div className="space-y-2">
          <label className="block font-medium text-[var(--text-secondary)]">导入策略</label>
          <div className="space-y-2">
            {STRATEGY_OPTIONS.map((opt) => {
              const active = strategy === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setStrategy(opt.id)}
                  className={`flex w-full cursor-pointer items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors ${
                    active
                      ? opt.danger
                        ? "border-[var(--danger)] bg-[var(--danger-soft)]"
                        : "border-[var(--primary)] bg-[var(--primary-soft)]"
                      : "border-[var(--border-subtle)] bg-[var(--bg-app)] hover:border-[var(--border-strong)]"
                  }`}
                >
                  <span
                    className={`mt-0.5 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                      active
                        ? opt.danger
                          ? "border-[var(--danger)]"
                          : "border-[var(--primary)]"
                        : "border-[var(--border-strong)]"
                    }`}
                  >
                    {active && (
                      <span
                        className={`h-2 w-2 rounded-full ${
                          opt.danger ? "bg-[var(--danger)]" : "bg-[var(--primary)]"
                        }`}
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`font-semibold ${
                        opt.danger && active
                          ? "text-[var(--danger)]"
                          : "text-[var(--text-primary)]"
                      }`}
                    >
                      {opt.title}
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {opt.description}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {strategy === "clear_all_overwrite" && (
          <div className="flex items-start gap-2 rounded-lg border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3 py-2 text-[11px] text-[var(--danger)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.5} />
            <span className="leading-relaxed">
              高风险操作：执行「全量清除后全量覆盖导入」会移除当前所有自定义分组并关闭所有内置预设，建议先在设置页导出配置备份。
            </span>
          </div>
        )}

        {/* Footer actions */}
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!pacContent.trim() || submitting}
            onClick={handleSubmit}
            className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium ${
              strategy === "clear_all_overwrite"
                ? "bg-[var(--danger)] text-white hover:opacity-90 disabled:opacity-50"
                : "btn-primary"
            }`}
          >
            <Upload className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>{submitting ? "导入中..." : "确认导入 PAC"}</span>
          </button>
        </div>
      </div>
    </Modal>
  );
}
