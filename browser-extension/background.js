"use strict";

const SESSION_STORAGE_KEY = "mei_tab_failures_v2";
const PROXY_ENABLED_KEY = "mei_browser_proxy_enabled";
const PROXY_PORT_KEY = "mei_browser_proxy_port";
const DEFAULT_BROWSER_PROXY_PORT = 17895;
const BADGE_BG_COLOR = "#E11D48";
const BADGE_TEXT_COLOR = "#FFFFFF";
const MAX_HOSTS_PER_TAB = 200;
const REQUEST_TIMEOUT_MS = 5000;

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

// Non-proxy / client-side errors ignored by SwitchyOmega-style request monitoring
const IGNORED_ERRORS = new Set([
  "net::ERR_ABORTED",
  "net::ERR_BLOCKED_BY_CLIENT",
  "net::ERR_CACHE_MISS",
  "net::ERR_BLOCKED_BY_RESPONSE",
  "net::ERR_BLOCKED_BY_ORB",
  "net::ERR_CANCELED",
  "net::ERR_FAILED",
  "net::ERR_UNKNOWN_URL_SCHEME",
  "net::ERR_FILE_NOT_FOUND",
]);

/**
 * @typedef {{
 *   host: string,
 *   error: string,
 *   errorCount: number,
 *   timeoutCount: number,
 *   count: number,
 *   lastSeen: number,
 *   sampleUrl: string,
 *   isMainFrame: boolean
 * }} FailureEntry
 */

/** @type {Map<number, Map<string, FailureEntry>>} */
const tabFailures = new Map();

/**
 * @type {Map<string, {
 *   tabId: number,
 *   host: string,
 *   url: string,
 *   isMainFrame: boolean,
 *   timer: ReturnType<typeof setTimeout> | null,
 *   timedOut: boolean
 * }>}
 */
const inFlightRequests = new Map();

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
              const errorCount = Number(item.errorCount) || 0;
              const timeoutCount = Number(item.timeoutCount) || 0;
              const total = Number(item.count) || Math.max(1, errorCount + timeoutCount);
              hostMap.set(item.host, {
                host: item.host,
                error: String(item.error || "UNKNOWN"),
                errorCount,
                timeoutCount,
                count: total,
                lastSeen: Number(item.lastSeen) || Date.now(),
                sampleUrl: String(item.sampleUrl || ""),
                isMainFrame: Boolean(item.isMainFrame),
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

function clearTabInFlight(tabId) {
  for (const [reqId, entry] of inFlightRequests.entries()) {
    if (entry.tabId === tabId) {
      if (entry.timer) clearTimeout(entry.timer);
      inFlightRequests.delete(reqId);
    }
  }
}

function getOrCreateHostMap(tabId) {
  let hostMap = tabFailures.get(tabId);
  if (!hostMap) {
    hostMap = new Map();
    tabFailures.set(tabId, hostMap);
  }
  return hostMap;
}

function evictIfNeeded(hostMap) {
  if (hostMap.size >= MAX_HOSTS_PER_TAB) {
    const oldestKey = hostMap.keys().next().value;
    if (oldestKey !== undefined) {
      hostMap.delete(oldestKey);
    }
  }
}

async function recordTimeout(tabId, host, url, isMainFrame) {
  await ensureHydrated();
  const hostMap = getOrCreateHostMap(tabId);
  const existing = hostMap.get(host);
  if (existing) {
    existing.timeoutCount += 1;
    existing.count = existing.errorCount + existing.timeoutCount;
    if (existing.errorCount === 0) {
      existing.error = "TIMEOUT_HANG";
    }
    existing.lastSeen = Date.now();
    existing.sampleUrl = url || existing.sampleUrl;
    existing.isMainFrame = existing.isMainFrame || isMainFrame;
  } else {
    evictIfNeeded(hostMap);
    hostMap.set(host, {
      host,
      error: "TIMEOUT_HANG",
      errorCount: 0,
      timeoutCount: 1,
      count: 1,
      lastSeen: Date.now(),
      sampleUrl: url || "",
      isMainFrame: Boolean(isMainFrame),
    });
  }
  schedulePersist();
  await updateBadge(tabId);
}

async function releaseTimeoutForHost(tabId, host) {
  await ensureHydrated();
  const hostMap = tabFailures.get(tabId);
  if (!hostMap) return;
  const existing = hostMap.get(host);
  if (!existing) return;
  if (existing.timeoutCount > 0) {
    existing.timeoutCount -= 1;
  }
  existing.count = existing.errorCount + existing.timeoutCount;
  if (existing.count <= 0) {
    hostMap.delete(host);
    if (hostMap.size === 0) {
      tabFailures.delete(tabId);
    }
  }
  schedulePersist();
  await updateBadge(tabId);
}

async function clearHostFailure(tabId, host) {
  await ensureHydrated();
  const hostMap = tabFailures.get(tabId);
  if (!hostMap || !hostMap.delete(host)) return;
  if (hostMap.size === 0) {
    tabFailures.delete(tabId);
  }
  schedulePersist();
  await updateBadge(tabId);
}

async function recordHardError(tabId, host, url, error, isMainFrame) {
  await ensureHydrated();
  const hostMap = getOrCreateHostMap(tabId);
  const existing = hostMap.get(host);
  if (existing) {
    existing.errorCount += 1;
    existing.count = existing.errorCount + existing.timeoutCount;
    existing.error = error || existing.error;
    existing.lastSeen = Date.now();
    existing.sampleUrl = url || existing.sampleUrl;
    existing.isMainFrame = existing.isMainFrame || isMainFrame;
  } else {
    evictIfNeeded(hostMap);
    hostMap.set(host, {
      host,
      error: error || "UNKNOWN",
      errorCount: 1,
      timeoutCount: 0,
      count: 1,
      lastSeen: Date.now(),
      sampleUrl: url || "",
      isMainFrame: Boolean(isMainFrame),
    });
  }
  schedulePersist();
  await updateBadge(tabId);
}

function finishInFlight(requestId) {
  const entry = inFlightRequests.get(requestId);
  if (!entry) return null;
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  inFlightRequests.delete(requestId);
  return entry;
}

// 1. Track every request start & reset tab state on main_frame navigation/reload (SwitchyOmega pattern)
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (!details || typeof details.tabId !== "number" || details.tabId < 0) {
      return;
    }

    const isMainFrame = details.type === "main_frame";
    if (isMainFrame) {
      clearTabInFlight(details.tabId);
      void (async () => {
        await ensureHydrated();
        if (tabFailures.delete(details.tabId)) {
          await persistNow();
        }
        await updateBadge(details.tabId);
      })();
    }

    const host = extractHttpHost(details.url);
    if (!host || isIgnoredHost(host)) {
      return;
    }

    const prev = inFlightRequests.get(details.requestId);
    if (prev?.timer) {
      clearTimeout(prev.timer);
    }

    const entry = {
      tabId: details.tabId,
      host,
      url: details.url || "",
      isMainFrame,
      timedOut: false,
      timer: null,
    };

    entry.timer = setTimeout(() => {
      const current = inFlightRequests.get(details.requestId);
      if (!current || current.timedOut) return;
      current.timedOut = true;
      current.timer = null;
      void recordTimeout(current.tabId, current.host, current.url, current.isMainFrame);
    }, REQUEST_TIMEOUT_MS);

    inFlightRequests.set(details.requestId, entry);
  },
  { urls: ["<all_urls>"] }
);

// 2. Cancel hang timer as soon as server responds or redirects
function handleRequestAlive(details) {
  if (!details) return;
  const entry = finishInFlight(details.requestId);
  if (entry && entry.timedOut) {
    void releaseTimeoutForHost(entry.tabId, entry.host);
  }
}

chrome.webRequest.onHeadersReceived.addListener(handleRequestAlive, {
  urls: ["<all_urls>"],
});
chrome.webRequest.onBeforeRedirect.addListener(handleRequestAlive, {
  urls: ["<all_urls>"],
});
chrome.webRequest.onResponseStarted.addListener(handleRequestAlive, {
  urls: ["<all_urls>"],
});

// 3. Auto-clear host failure when a request to that host completes successfully (< 400)
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (!details || typeof details.tabId !== "number" || details.tabId < 0) {
      return;
    }
    const entry = finishInFlight(details.requestId);
    const host = entry?.host || extractHttpHost(details.url);
    if (typeof details.statusCode === "number" && details.statusCode > 0 && details.statusCode < 400) {
      if (host && !isIgnoredHost(host)) {
        void clearHostFailure(details.tabId, host);
      }
    } else if (entry && entry.timedOut) {
      void releaseTimeoutForHost(entry.tabId, entry.host);
    }
  },
  { urls: ["<all_urls>"] }
);

// 4. Record real network errors & filter out client/noise errors
chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    if (!details || typeof details.tabId !== "number" || details.tabId < 0) {
      return;
    }
    const entry = finishInFlight(details.requestId);
    const host = entry?.host || extractHttpHost(details.url);
    const isMainFrame = entry ? entry.isMainFrame : details.type === "main_frame";

    void (async () => {
      if (entry && entry.timedOut) {
        await releaseTimeoutForHost(entry.tabId, entry.host);
      }
      if (IGNORED_ERRORS.has(details.error)) {
        return;
      }
      if (!host || isIgnoredHost(host)) {
        return;
      }
      await recordHardError(
        details.tabId,
        host,
        details.url || entry?.url || "",
        details.error,
        isMainFrame
      );
    })();
  },
  { urls: ["<all_urls>"] }
);

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabInFlight(tabId);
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
        ? Array.from(hostMap.values()).sort((a, b) => {
            if (a.isMainFrame !== b.isMainFrame) return a.isMainFrame ? -1 : 1;
            return b.lastSeen - a.lastSeen;
          })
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
        clearTabInFlight(tabId);
        tabFailures.delete(tabId);
        await persistNow();
        await updateBadge(tabId);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  if (message.type === "REMOVE_TAB_FAILURE_HOSTS") {
    void (async () => {
      await ensureHydrated();
      const tabId = Number(message.tabId);
      const hosts = Array.isArray(message.hosts) ? message.hosts : [];
      if (Number.isInteger(tabId) && tabId >= 0 && hosts.length > 0) {
        const hostMap = tabFailures.get(tabId);
        if (hostMap) {
          for (const h of hosts) {
            hostMap.delete(String(h).toLowerCase());
          }
          if (hostMap.size === 0) {
            tabFailures.delete(tabId);
          }
          await persistNow();
          await updateBadge(tabId);
        }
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
