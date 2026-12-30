"use strict";

const SESSION_STORAGE_KEY = "mei_tab_failures_v1";
const PROXY_ENABLED_KEY = "mei_browser_proxy_enabled";
const PROXY_PORT_KEY = "mei_browser_proxy_port";
const DEFAULT_BROWSER_PROXY_PORT = 17895;
const BADGE_BG_COLOR = "#E11D48";
const BADGE_TEXT_COLOR = "#FFFFFF";
const MAX_HOSTS_PER_TAB = 200;

async function applyBrowserProxy(enabled, port) {
  const safePort =
    Number.isInteger(port) && port >= 1024 && port <= 65535
      ? port
      : DEFAULT_BROWSER_PROXY_PORT;
  try {
    if (enabled) {
      await chrome.proxy.settings.set({
        value: {
          mode: "fixed_servers",
          rules: {
            singleProxy: {
              scheme: "http",
              host: "127.0.0.1",
              port: safePort,
            },
            bypassList: ["localhost", "127.0.0.1", "::1", "<local>"],
          },
        },
        scope: "regular",
      });
    } else {
      await chrome.proxy.settings.set({
        value: { mode: "direct" },
        scope: "regular",
      });
    }
    await chrome.storage.local.set({
      [PROXY_ENABLED_KEY]: Boolean(enabled),
      [PROXY_PORT_KEY]: safePort,
    });
    return { ok: true, enabled: Boolean(enabled), port: safePort };
  } catch (err) {
    return {
      ok: false,
      enabled: Boolean(enabled),
      port: safePort,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function restoreProxyState() {
  try {
    const saved = await chrome.storage.local.get([
      PROXY_ENABLED_KEY,
      PROXY_PORT_KEY,
    ]);
    if (typeof saved[PROXY_ENABLED_KEY] === "boolean") {
      const port = Number(saved[PROXY_PORT_KEY]) || DEFAULT_BROWSER_PROXY_PORT;
      await applyBrowserProxy(saved[PROXY_ENABLED_KEY], port);
    }
  } catch {
    // Ignore restore failure on cold start
  }
}

const IGNORED_ERRORS = new Set([
  "net::ERR_ABORTED",
  "net::ERR_BLOCKED_BY_CLIENT",
  "net::ERR_CACHE_MISS",
]);

/** @type {Map<number, Map<string, { host: string, error: string, count: number, lastSeen: number, sampleUrl: string }>>} */
const tabFailures = new Map();

/** @type {Promise<void> | null} */
let hydrationPromise = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let persistTimer = null;

function isPrivateOrLocalIPv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;

  const a = Number(match[1]);
  const b = Number(match[2]);
  const c = Number(match[3]);
  const d = Number(match[4]);
  if (a > 255 || b > 255 || c > 255 || d > 255) return true;

  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isIgnoredHost(rawHost) {
  if (!rawHost) return true;
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  // IPv6 literal (loopback, link-local, ULA, or raw IPv6)
  if (host.includes(":")) {
    if (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd") ||
      host.startsWith("::ffff:127.") ||
      host.startsWith("::ffff:10.") ||
      host.startsWith("::ffff:192.168.")
    ) {
      return true;
    }
    return false;
  }

  if (isPrivateOrLocalIPv4(host)) {
    return true;
  }

  // Ignore single-label intranet hostnames without dots
  if (!host.includes(".")) {
    return true;
  }

  return false;
}

function extractHttpHost(urlStr) {
  if (!urlStr || typeof urlStr !== "string") return null;
  try {
    const parsed = new URL(urlStr);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function serializeState() {
  const out = {};
  for (const [tabId, hostMap] of tabFailures.entries()) {
    if (hostMap.size === 0) continue;
    out[String(tabId)] = Array.from(hostMap.values());
  }
  return out;
}

async function persistNow() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    await chrome.storage.session.set({
      [SESSION_STORAGE_KEY]: serializeState(),
    });
  } catch {
    // Session storage may be unavailable in restricted contexts
  }
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void persistNow();
  }, 120);
}

function ensureHydrated() {
  if (!hydrationPromise) {
    hydrationPromise = (async () => {
      try {
        const stored = await chrome.storage.session.get(SESSION_STORAGE_KEY);
        const raw = stored?.[SESSION_STORAGE_KEY];
        if (!raw || typeof raw !== "object") return;
        for (const [tabKey, list] of Object.entries(raw)) {
          const tabId = Number(tabKey);
          if (!Number.isInteger(tabId) || tabId < 0 || !Array.isArray(list)) {
            continue;
          }
          let hostMap = tabFailures.get(tabId);
          if (!hostMap) {
            hostMap = new Map();
            tabFailures.set(tabId, hostMap);
          }
          for (const item of list) {
            if (!item || typeof item.host !== "string") continue;
            if (!hostMap.has(item.host)) {
              hostMap.set(item.host, {
                host: item.host,
                error: String(item.error || "UNKNOWN"),
                count: Number(item.count) || 1,
                lastSeen: Number(item.lastSeen) || Date.now(),
                sampleUrl: String(item.sampleUrl || ""),
              });
            }
          }
        }
      } catch {
        // Ignore hydration errors on cold start
      }
    })();
  }
  return hydrationPromise;
}

async function updateBadge(tabId) {
  if (typeof tabId !== "number" || tabId < 0) return;
  const hostMap = tabFailures.get(tabId);
  const count = hostMap ? hostMap.size : 0;
  const text = count > 0 ? (count > 99 ? "99+" : String(count)) : "";

  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (count > 0) {
      await chrome.action.setBadgeBackgroundColor({
        tabId,
        color: BADGE_BG_COLOR,
      });
      if (typeof chrome.action.setBadgeTextColor === "function") {
        await chrome.action.setBadgeTextColor({
          tabId,
          color: BADGE_TEXT_COLOR,
        });
      }
    }
  } catch {
    // Tab may have been closed concurrently
  }
}

async function recordFailure(details) {
  if (!details || typeof details.tabId !== "number" || details.tabId < 0) {
    return;
  }
  if (IGNORED_ERRORS.has(details.error)) {
    return;
  }

  const host = extractHttpHost(details.url);
  if (!host || isIgnoredHost(host)) {
    return;
  }

  await ensureHydrated();

  let hostMap = tabFailures.get(details.tabId);
  if (!hostMap) {
    hostMap = new Map();
    tabFailures.set(details.tabId, hostMap);
  }

  const existing = hostMap.get(host);
  if (existing) {
    existing.count += 1;
    existing.error = details.error || existing.error;
    existing.lastSeen = Date.now();
    existing.sampleUrl = details.url || existing.sampleUrl;
  } else {
    if (hostMap.size >= MAX_HOSTS_PER_TAB) {
      const oldestKey = hostMap.keys().next().value;
      if (oldestKey !== undefined) {
        hostMap.delete(oldestKey);
      }
    }
    hostMap.set(host, {
      host,
      error: details.error || "UNKNOWN",
      count: 1,
      lastSeen: Date.now(),
      sampleUrl: details.url || "",
    });
  }

  schedulePersist();
  await updateBadge(details.tabId);
}

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    void recordFailure(details);
  },
  { urls: ["<all_urls>"] }
);

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading" && changeInfo.url) {
    void (async () => {
      await ensureHydrated();
      if (tabFailures.delete(tabId)) {
        await persistNow();
      }
      await updateBadge(tabId);
    })();
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await ensureHydrated();
    if (tabFailures.delete(tabId)) {
      await persistNow();
    }
  })();
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type === "GET_TAB_FAILURES") {
    void (async () => {
      await ensureHydrated();
      const tabId = Number(message.tabId);
      const hostMap =
        Number.isInteger(tabId) && tabId >= 0 ? tabFailures.get(tabId) : null;
      const failures = hostMap
        ? Array.from(hostMap.values()).sort((a, b) => b.lastSeen - a.lastSeen)
        : [];
      sendResponse({ ok: true, tabId, failures });
    })();
    return true;
  }

  if (message.type === "CLEAR_TAB_FAILURES") {
    void (async () => {
      await ensureHydrated();
      const tabId = Number(message.tabId);
      if (Number.isInteger(tabId) && tabId >= 0) {
        tabFailures.delete(tabId);
        await persistNow();
        await updateBadge(tabId);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === "GET_PROXY_STATE") {
    void (async () => {
      try {
        const saved = await chrome.storage.local.get([
          PROXY_ENABLED_KEY,
          PROXY_PORT_KEY,
        ]);
        const enabled = Boolean(saved[PROXY_ENABLED_KEY]);
        const port = Number(saved[PROXY_PORT_KEY]) || DEFAULT_BROWSER_PROXY_PORT;
        sendResponse({ ok: true, enabled, port });
      } catch (err) {
        sendResponse({
          ok: false,
          enabled: false,
          port: DEFAULT_BROWSER_PROXY_PORT,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
    return true;
  }

  if (message.type === "SET_PROXY_STATE") {
    void (async () => {
      const res = await applyBrowserProxy(
        Boolean(message.enabled),
        Number(message.port) || DEFAULT_BROWSER_PROXY_PORT
      );
      sendResponse(res);
    })();
    return true;
  }

  return false;
});

void ensureHydrated();
void restoreProxyState();
