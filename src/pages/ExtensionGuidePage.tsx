import { useCallback, useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  CheckCircle2,
  Copy,
  FolderOpen,
  Globe,
  Layers,
  Lock,
  Puzzle,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  AlertTriangle,
} from "lucide-react";
import type { ExtensionGuideInfo } from "../types/ipc";
import { Badge, StatusDot, type ToastItem } from "../components/UiPrimitives";

interface ExtensionGuidePageProps {
  productName: string;
  pacPort: number;
  onFetchInfo: () => Promise<ExtensionGuideInfo>;
  onOpenFolder: () => Promise<string>;
  onNotify: (tone: ToastItem["tone"], message: string) => void;
}

const BROWSER_EXTENSION_URLS = [
  { id: "chrome", label: "Chrome", url: "chrome://extensions" },
  { id: "edge", label: "Edge", url: "edge://extensions" },
  { id: "arc", label: "Arc", url: "arc://extensions" },
  { id: "brave", label: "Brave", url: "brave://extensions" },
] as const;

const WORKFLOW_STEPS = [
  {
    step: "01",
    title: "访问受限网站",
    desc: "正常浏览网页，扩展在后台静默监听当前标签页失败的网络请求。",
    icon: Globe,
  },
  {
    step: "02",
    title: "角标提示失败域名数",
    desc: "当页面出现连接超时、重置或无法访问的资源时，扩展图标角标实时显示计数。",
    icon: AlertTriangle,
  },
  {
    step: "03",
    title: "勾选并智能归并主域名",
    desc: "点开扩展弹窗勾选目标域名，启用「智能归并主域名」自动聚合多级子域。",
    icon: Sparkles,
  },
  {
    step: "04",
    title: "写入客户端即时热更新",
    desc: "通过本地回环桥接写入客户端规则分组，PAC 脚本毫秒级重新编译生效。",
    icon: ShieldCheck,
  },
  {
    step: "05",
    title: "刷新页面验证",
    desc: "刷新当前网页即可验证代理分流效果，无需重启浏览器或客户端。",
    icon: RotateCw,
  },
] as const;

export function ExtensionGuidePage({
  productName,
  pacPort,
  onFetchInfo,
  onOpenFolder,
  onNotify,
}: ExtensionGuidePageProps) {
  const [info, setInfo] = useState<ExtensionGuideInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [openingFolder, setOpeningFolder] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadInfo = useCallback(
    async (silent = false) => {
      if (!silent) setRefreshing(true);
      try {
        const res = await onFetchInfo();
        setInfo(res);
      } catch (err) {
        onNotify("error", err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onFetchInfo, onNotify],
  );

  useEffect(() => {
    void loadInfo(true);
  }, [loadInfo, pacPort]);

  const copyText = (key: string, text: string, label: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    onNotify("success", `已复制${label}`);
    window.setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1600);
  };

  const handleOpenFolder = async () => {
    setOpeningFolder(true);
    try {
      const openedPath = await onOpenFolder();
      await loadInfo(true);
      onNotify("success", `已打开扩展目录：${openedPath}`);
    } catch (err) {
      onNotify("error", err instanceof Error ? err.message : String(err));
    } finally {
      setOpeningFolder(false);
    }
  };

  const bridgeUrl = info?.bridge_url ?? `http://127.0.0.1:${pacPort}/api/v1`;
  const bridgeOnline = info?.bridge_online ?? false;
  const extensionDir = info?.extension_dir ?? "";
  const extensionExists = info?.exists ?? false;

  return (
    <div className="animate-fade-slide space-y-5">
      {/* 1. Local Extension Bridge Status Card */}
      <section className="surface-card rounded-xl p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--primary-soft)] text-[var(--primary)]">
              <Puzzle className="h-5 w-5" strokeWidth={1.5} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                  本地扩展桥接服务
                </h2>
                <Badge tone={bridgeOnline ? "success" : "danger"}>
                  <StatusDot
                    tone={bridgeOnline ? "success" : "danger"}
                    pulse={bridgeOnline}
                  />
                  <span>{loading ? "检测中" : bridgeOnline ? "在线" : "离线"}</span>
                </Badge>
              </div>
              <p className="mt-1 text-xs text-[var(--text-secondary)]">
                为 Chromium 浏览器扩展提供本地规则同步与实时状态查询接口，与 {productName} PAC 服务同端口运行。
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyText("bridge", bridgeUrl, "桥接地址")}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              {copiedKey === "bridge" ? (
                <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.5} />
              ) : (
                <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
              )}
              <span>复制桥接地址</span>
            </button>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void loadInfo(false)}
              className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
                strokeWidth={1.5}
              />
              <span>刷新状态</span>
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-12">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2.5 lg:col-span-6">
            <p className="text-[11px] font-medium text-[var(--text-muted)]">
              本地桥接地址（Local Bridge API）
            </p>
            <p className="mt-1 truncate font-mono text-xs font-semibold text-[var(--text-primary)]">
              {bridgeUrl}
            </p>
          </div>

          <div className="flex items-start gap-2.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2.5 lg:col-span-6">
            <Lock
              className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]"
              strokeWidth={1.5}
            />
            <div className="text-xs">
              <p className="font-medium text-[var(--text-primary)]">
                仅本机回环访问（Loopback Only）
              </p>
              <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
                写接口强制校验本机回环来源（127.0.0.1），即使开启局域网共享，局域网其他设备也无法调用写接口修改规则。
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* 2. Three-Step Installation & Usage Guide */}
      <section className="space-y-3.5">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              三步安装与使用引导
            </h2>
            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
              一次加载即可在任意网页快速捕获失败域名并同步写入 {productName} 智能连接规则。
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-2">
          {/* Step 1: Open Extension Directory */}
          <div className="surface-card flex flex-col justify-between rounded-xl p-4">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary-soft)] font-mono text-xs font-semibold text-[var(--primary)]">
                    1
                  </span>
                  <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                    第 1 步 · 打开扩展目录
                  </h3>
                </div>
                <Badge tone={extensionExists ? "success" : "warning"}>
                  {extensionExists ? "已就绪" : "未找到目录"}
                </Badge>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                客户端已将内置浏览器扩展同步至本机数据目录，点击下方按钮即可直接在系统文件管理器中定位该文件夹。
              </p>

              <div className="mt-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 py-2">
                <p className="text-[11px] text-[var(--text-muted)]">本机扩展目录路径</p>
                <p
                  className="mt-0.5 break-all font-mono text-[11px] text-[var(--text-primary)]"
                  title={extensionDir}
                >
                  {extensionDir || "正在解析本地扩展目录..."}
                </p>
              </div>

              {!loading && !extensionExists && (
                <div className="mt-2.5 flex items-start gap-2 rounded-lg border border-[var(--warning)]/40 bg-[var(--warning-soft)] px-3 py-2 text-[11px] text-[var(--text-secondary)]">
                  <AlertTriangle
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--warning)]"
                    strokeWidth={1.5}
                  />
                  <span>
                    未检测到扩展文件（manifest.json），请点击「刷新状态」重试或重新安装客户端。
                  </span>
                </div>
              )}
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={openingFolder || !extensionExists}
                onClick={() => void handleOpenFolder()}
                className="btn-primary flex flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium"
              >
                <FolderOpen className="h-4 w-4" strokeWidth={1.5} />
                <span>{openingFolder ? "正在打开..." : "打开扩展目录"}</span>
              </button>

              <button
                type="button"
                disabled={!extensionDir}
                onClick={() => copyText("ext-dir", extensionDir, "扩展目录路径")}
                className="btn-secondary flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-medium"
              >
                {copiedKey === "ext-dir" ? (
                  <Check className="h-3.5 w-3.5 text-[var(--success)]" strokeWidth={1.5} />
                ) : (
                  <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>复制路径</span>
              </button>
            </div>
          </div>

          {/* Step 2: Load Extension in Browser */}
          <div className="surface-card flex flex-col justify-between rounded-xl p-4">
            <div>
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary-soft)] font-mono text-xs font-semibold text-[var(--primary)]">
                  2
                </span>
                <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                  第 2 步 · 在浏览器中加载扩展
                </h3>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                复制下方对应浏览器的扩展管理页地址并粘贴到地址栏打开：
              </p>

              <div className="mt-3 grid grid-cols-2 gap-2">
                {BROWSER_EXTENSION_URLS.map((item) => {
                  const isCopied = copiedKey === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => copyText(item.id, item.url, `${item.label} 扩展页地址`)}
                      className="flex cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)] px-2.5 py-2 text-left transition-colors hover:border-[var(--primary)] hover:bg-[var(--primary-soft)]/40"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-[var(--text-primary)]">
                          {item.label}
                        </p>
                        <p className="truncate font-mono text-[10px] text-[var(--text-muted)]">
                          {item.url}
                        </p>
                      </div>
                      {isCopied ? (
                        <Check
                          className="h-3.5 w-3.5 shrink-0 text-[var(--success)]"
                          strokeWidth={1.5}
                        />
                      ) : (
                        <Copy
                          className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]"
                          strokeWidth={1.5}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              <ol className="mt-3.5 space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3 text-xs text-[var(--text-secondary)]">
                <li className="flex items-start gap-2">
                  <CheckCircle2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--primary)]"
                    strokeWidth={1.5}
                  />
                  <span>在浏览器扩展页右上角开启「开发者模式」</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--primary)]"
                    strokeWidth={1.5}
                  />
                  <span>点击左上角「加载已解压的扩展程序」</span>
                </li>
                <li className="flex items-start gap-2">
                  <CheckCircle2
                    className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--primary)]"
                    strokeWidth={1.5}
                  />
                  <span>
                    选择刚才打开的{" "}
                    <code className="rounded bg-[var(--bg-muted)] px-1 py-0.5 font-mono text-[11px] text-[var(--text-primary)]">
                      MeiSmartHelper（macOS 位于「文稿」目录，浏览器可直接选取）
                    </code>{" "}
                    文件夹即可完成安装
                  </span>
                </li>
              </ol>
            </div>
          </div>
        </div>

        {/* Step 3: Workflow Visualization */}
        <div className="surface-card rounded-xl p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[var(--primary-soft)] font-mono text-xs font-semibold text-[var(--primary)]">
                3
              </span>
              <h3 className="text-sm font-semibold text-[var(--text-primary)]">
                第 3 步 · 网页请求失败一键智能补充
              </h3>
            </div>
            <Badge tone="primary">零手动查域名</Badge>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            {WORKFLOW_STEPS.map((item, idx) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.step}
                  className="relative flex flex-col justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--primary-soft)] text-[var(--primary)]">
                        <Icon className="h-4 w-4" strokeWidth={1.5} />
                      </div>
                      <span className="font-mono text-[11px] font-semibold text-[var(--text-muted)]">
                        {item.step}
                      </span>
                    </div>
                    <p className="mt-2.5 text-xs font-semibold text-[var(--text-primary)]">
                      {item.title}
                    </p>
                    <p className="mt-1 text-[11px] leading-relaxed text-[var(--text-muted)]">
                      {item.desc}
                    </p>
                  </div>
                  {idx < WORKFLOW_STEPS.length - 1 && (
                    <ArrowRight
                      className="mt-2 hidden h-3.5 w-3.5 self-end text-[var(--text-muted)] lg:block"
                      strokeWidth={1.5}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 3. Architecture Principles Card */}
      <section className="surface-card rounded-xl p-4 sm:p-5">
        <div className="flex items-center gap-2">
          <Layers className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.5} />
          <h2 className="text-sm font-semibold text-[var(--text-primary)]">
            架构原则与联动说明
          </h2>
        </div>

        <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <ShieldCheck className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.5} />
              <span>插件零配置存储</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
              浏览器扩展仅负责采集当前标签页失败请求与提交动作，不在浏览器内单独持久化规则列表，避免双端状态漂移。
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <Layers className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.5} />
              <span>规则统一归客户端管理</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
              通过扩展新增的域名均写入 {productName} 对应的智能连接分组，可统一在客户端内编辑、导出、备份与复用。
            </p>
          </div>

          <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-app)]/70 p-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
              <SlidersHorizontal className="h-4 w-4 text-[var(--primary)]" strokeWidth={1.5} />
              <span>与 PAC 端口自动联动</span>
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-[var(--text-muted)]">
              扩展默认连接本机 PAC 端口（当前 <span className="font-mono text-[var(--text-primary)]">:{info?.bridge_port ?? pacPort}</span>）；如在系统设置中修改了 PAC 端口，可在插件右上角同步端口。
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
