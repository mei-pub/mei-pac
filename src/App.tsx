import { useEffect, useState } from "react";
import { Shield } from "lucide-react";
import { getAppCapabilities } from "./api/tauri";
import type { AppCapabilities } from "./types/ipc";

const FALLBACK_CAPABILITIES: AppCapabilities = {
  has_embedded_core: false,
  app_version: "0.1.0",
  edition: "mei-pac",
};

export default function App() {
  const [capabilities, setCapabilities] = useState<AppCapabilities>(FALLBACK_CAPABILITIES);

  useEffect(() => {
    let cancelled = false;
    getAppCapabilities()
      .then((caps) => {
        if (!cancelled) {
          setCapabilities(caps);
        }
      })
      .catch(() => {
        // Fallback when previewed outside Tauri runtime.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const productName = capabilities.has_embedded_core ? "MeiRoute" : "Mei PAC";

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 p-6 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <div className="flex max-w-md flex-col items-center gap-4 rounded-2xl border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 dark:bg-indigo-400/15 dark:text-indigo-400">
          <Shield className="h-6 w-6" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{productName}</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">
          白名单优先 PAC 路由管理 · v{capabilities.app_version}
        </p>
      </div>
    </main>
  );
}
