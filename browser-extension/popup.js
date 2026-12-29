"use strict";

const DEFAULT_PORT = 17888;
const NEW_GROUP_VALUE = "__new__";
const STORAGE_KEYS = {
  PORT: "mei_pac_port",
  LAST_GROUP: "mei_last_group_id",
  MERGE_APEX: "mei_merge_apex",
};

const MULTI_PART_TLDS = new Set([
  "co.uk",
  "org.uk",
  "gov.uk",
  "ac.uk",
  "com.cn",
  "net.cn",
  "org.cn",
  "gov.cn",
  "edu.cn",
  "com.hk",
  "org.hk",
  "net.hk",
  "edu.hk",
  "gov.hk",
  "co.jp",
  "ne.jp",
  "or.jp",
  "ac.jp",
  "go.jp",
  "com.tw",
  "org.tw",
  "net.tw",
  "edu.tw",
  "gov.tw",
  "com.au",
  "net.au",
  "org.au",
  "com.sg",
  "com.my",
  "com.br",
  "com.mx",
  "co.kr",
  "co.nz",
  "co.in",
  "co.id",
  "co.th",
  "com.vn",
  "com.tr",
  "com.ar",
  "com.ua",
  "co.za",
  "com.ph",
  "com.pk",
  "com.eg",
  "com.sa",
  "com.ng",
  "com.co",
  "com.pe",
]);

const ERROR_LABELS = {
  "net::ERR_CONNECTION_TIMED_OUT": "连接超时",
  "net::ERR_TIMED_OUT": "请求超时",
  "net::ERR_CONNECTION_RESET": "连接重置",
  "net::ERR_CONNECTION_CLOSED": "连接关闭",
  "net::ERR_CONNECTION_REFUSED": "连接拒绝",
  "net::ERR_NAME_NOT_RESOLVED": "DNS 失败",
  "net::ERR_SSL_PROTOCOL_ERROR": "SSL 错误",
  "net::ERR_SSL_VERSION_OR_CIPHER_MISMATCH": "SSL 错误",
  "net::ERR_CERT_AUTHORITY_INVALID": "证书异常",
  "net::ERR_CERT_COMMON_NAME_INVALID": "证书不匹配",
  "net::ERR_EMPTY_RESPONSE": "空响应",
  "net::ERR_QUIC_PROTOCOL_ERROR": "QUIC 失败",
  "net::ERR_HTTP2_PROTOCOL_ERROR": "H2 失败",
  "net::ERR_TUNNEL_CONNECTION_FAILED": "隧道失败",
  "net::ERR_PROXY_CONNECTION_FAILED": "代理失败",
  "net::ERR_ADDRESS_UNREACHABLE": "不可达",
  "net::ERR_NETWORK_ACCESS_DENIED": "访问被拒",
  MANUAL_CURRENT_HOST: "当前页",
};

const PROXY_MODE_LABELS = {
  whitelist: "白名单模式",
  global: "全局模式",
  direct: "直连模式",
};

const state = {
  port: DEFAULT_PORT,
  connected: false,
  health: null,
  groups: [],
  targets: [],
  lastGroupId: "",
  mergeApex: true,
  currentTabId: null,
  currentTabHost: null,
  items: [], // { host, error, count, lastSeen, sampleUrl, manual }
  selectedHosts: new Set(),
  submitting: false,
};

const els = {
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  proxyModeTag: document.getElementById("proxyModeTag"),
  portToggleBtn: document.getElementById("portToggleBtn"),
  portPanel: document.getElementById("portPanel"),
  portInput: document.getElementById("portInput"),
  portSaveBtn: document.getElementById("portSaveBtn"),
  offlineBanner: document.getElementById("offlineBanner"),

  failureCountBadge: document.getElementById("failureCountBadge"),
  addCurrentHostBtn: document.getElementById("addCurrentHostBtn"),
  clearBtn: document.getElementById("clearBtn"),
  failureList: document.getElementById("failureList"),
  emptyState: document.getElementById("emptyState"),
  emptyAddCurrentBtn: document.getElementById("emptyAddCurrentBtn"),
  emptyAddCurrentLabel: document.getElementById("emptyAddCurrentLabel"),

  mergeToggle: document.getElementById("mergeToggle"),
  strategyHint: document.getElementById("strategyHint"),
  previewBlock: document.getElementById("previewBlock"),
  previewCount: document.getElementById("previewCount"),
  previewChips: document.getElementById("previewChips"),

  groupSelect: document.getElementById("groupSelect"),
  newGroupRow: document.getElementById("newGroupRow"),
  newGroupInput: document.getElementById("newGroupInput"),
  targetRow: document.getElementById("targetRow"),
  targetSelect: document.getElementById("targetSelect"),

  resultBanner: document.getElementById("resultBanner"),
  resultText: document.getElementById("resultText"),
  reloadTabBtn: document.getElementById("reloadTabBtn"),
  submitBtn: document.getElementById("submitBtn"),
  submitBtnText: document.getElementById("submitBtnText"),
};

function isIPv4(host) {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!match) return false;
  return (
    Number(match[1]) <= 255 &&
    Number(match[2]) <= 255 &&
    Number(match[3]) <= 255 &&
    Number(match[4]) <= 255
  );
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
    return (
      host === "::1" ||
      host === "::" ||
      host.startsWith("fe80:") ||
      host.startsWith("fc") ||
      host.startsWith("fd")
    );
  }
  if (isIPv4(host)) {
    const [a, b] = host.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  return !host.includes(".");
}

function extractRegistrableDomain(host) {
  const clean = host.toLowerCase().replace(/\.$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) {
    return clean;
  }
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function buildGeneratedRules() {
  const rules = [];
  const seen = new Set();

  for (const item of state.items) {
    if (!state.selectedHosts.has(item.host)) continue;
    const host = item.host.toLowerCase().replace(/\.$/, "");
    let rule;

    if (isIPv4(host)) {
      const cidr = `${host}/32`;
      rule = {
        rule_type: "ip_cidr",
        pattern: cidr,
        display: cidr,
        badge: "IP",
      };
    } else if (state.mergeApex) {
      const apex = extractRegistrableDomain(host);
      rule = {
        rule_type: "domain_suffix",
        pattern: apex,
        display: `*.${apex}`,
        badge: "SUFFIX",
      };
    } else {
      rule = {
        rule_type: "domain_exact",
        pattern: host,
        display: host,
        badge: "EXACT",
      };
    }

    const key = `${rule.rule_type}:${rule.pattern}`;
    if (!seen.has(key)) {
      seen.add(key);
      rules.push(rule);
    }
  }

  return rules;
}

function formatErrorLabel(errCode) {
  if (!errCode) return "请求失败";
  if (ERROR_LABELS[errCode]) return ERROR_LABELS[errCode];
  return errCode.replace(/^net::ERR_/, "").slice(0, 18);
}

async function fetchJson(url, options = {}, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    const text = await resp.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { ok: resp.ok, status: resp.status, data };
  } finally {
    clearTimeout(timer);
  }
}

function setStatusPill(mode, text) {
  els.statusPill.classList.remove("status-checking", "status-ok", "status-offline");
  els.statusPill.classList.add(mode);
  els.statusText.textContent = text;
}

function hideResultBanner() {
  els.resultBanner.classList.add("hidden");
  els.resultBanner.classList.remove("banner-ok", "banner-error");
  els.reloadTabBtn.classList.add("hidden");
}

function showResultBanner(kind, message, allowReload = false) {
  els.resultBanner.classList.remove("hidden", "banner-ok", "banner-error");
  els.resultBanner.classList.add(kind === "ok" ? "banner-ok" : "banner-error");
  els.resultText.textContent = message;
  if (allowReload && state.currentTabId !== null) {
    els.reloadTabBtn.classList.remove("hidden");
  } else {
    els.reloadTabBtn.classList.add("hidden");
  }
}

function renderGroupsAndTargets() {
  const prevValue = els.groupSelect.value || state.lastGroupId;
  els.groupSelect.innerHTML = "";

  for (const g of state.groups) {
    const opt = document.createElement("option");
    opt.value = g.id;
    const countLabel = typeof g.rule_count === "number" ? ` (${g.rule_count} 条)` : "";
    const tag = g.is_preset ? " · 预设" : "";
    opt.textContent = `${g.name}${countLabel}${tag}`;
    els.groupSelect.appendChild(opt);
  }

  const newOpt = document.createElement("option");
  newOpt.value = NEW_GROUP_VALUE;
  newOpt.textContent = "+ 新建分组...";
  els.groupSelect.appendChild(newOpt);

  const hasPrev = state.groups.some((g) => g.id === prevValue);
  if (hasPrev) {
    els.groupSelect.value = prevValue;
  } else if (state.groups.length > 0 && prevValue !== NEW_GROUP_VALUE) {
    // Prefer an existing "浏览器扩展" custom group if present, else first group
    const extGroup = state.groups.find(
      (g) => !g.is_preset && g.name === "浏览器扩展"
    );
    els.groupSelect.value = extGroup ? extGroup.id : state.groups[0].id;
  } else {
    els.groupSelect.value = NEW_GROUP_VALUE;
  }

  updateNewGroupVisibility();

  // Optional strategy channel / target port selector if bridge exposes `targets`
  if (state.targets.length > 0) {
    els.targetSelect.innerHTML = "";
    const defaultOpt = document.createElement("option");
    defaultOpt.value = "";
    defaultOpt.textContent = "跟随分组默认通道";
    els.targetSelect.appendChild(defaultOpt);

    for (const t of state.targets) {
      const opt = document.createElement("option");
      opt.value = t.id || "";
      const portInfo = t.port ? ` (:${t.port})` : "";
      opt.textContent = `${t.name || t.id}${portInfo}`;
      els.targetSelect.appendChild(opt);
    }
    els.targetRow.classList.remove("hidden");
  } else {
    els.targetRow.classList.add("hidden");
  }
}

function updateNewGroupVisibility() {
  const isNew = els.groupSelect.value === NEW_GROUP_VALUE;
  els.newGroupRow.classList.toggle("hidden", !isNew);
  if (isNew && !els.newGroupInput.value.trim() && state.currentTabHost) {
    els.newGroupInput.placeholder = `例如：浏览器扩展 或 ${extractRegistrableDomain(state.currentTabHost)}`;
  }
}

function canOfferCurrentHost() {
  if (!state.currentTabHost) return false;
  return !state.items.some((item) => item.host === state.currentTabHost);
}

function renderFailureList() {
  const count = state.items.length;
  els.failureCountBadge.textContent = String(count);
  els.failureCountBadge.classList.toggle("has-items", count > 0);

  const showAddCurrent = canOfferCurrentHost();
  els.addCurrentHostBtn.classList.toggle("hidden", !(count > 0 && showAddCurrent));
  els.clearBtn.classList.toggle("hidden", count === 0);

  els.failureList.innerHTML = "";

  if (count === 0) {
    els.failureList.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    if (showAddCurrent) {
      els.emptyAddCurrentBtn.classList.remove("hidden");
      els.emptyAddCurrentLabel.textContent = `加入当前域名 (${state.currentTabHost})`;
    } else {
      els.emptyAddCurrentBtn.classList.add("hidden");
    }
  } else {
    els.failureList.classList.remove("hidden");
    els.emptyState.classList.add("hidden");

    for (const item of state.items) {
      const checked = state.selectedHosts.has(item.host);
      const row = document.createElement("label");
      row.className = `failure-item${checked ? " is-selected" : ""}`;

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.className = "failure-checkbox";
      cb.checked = checked;
      cb.addEventListener("change", () => {
        if (cb.checked) {
          state.selectedHosts.add(item.host);
        } else {
          state.selectedHosts.delete(item.host);
        }
        row.classList.toggle("is-selected", cb.checked);
        renderPreviewAndSubmit();
      });

      const hostSpan = document.createElement("span");
      hostSpan.className = "failure-host";
      hostSpan.textContent = item.host;
      hostSpan.title = item.sampleUrl || item.host;

      const meta = document.createElement("span");
      meta.className = "failure-meta";

      const errTag = document.createElement("span");
      errTag.className = `error-tag${item.manual ? " tag-manual" : ""}`;
      errTag.textContent = formatErrorLabel(item.error);
      errTag.title = item.manual ? "手动加入的当前标签页域名" : item.error;
      meta.appendChild(errTag);

      if (!item.manual) {
        const cnt = document.createElement("span");
        cnt.className = "fail-count";
        cnt.textContent = `×${item.count}`;
        meta.appendChild(cnt);
      }

      row.appendChild(cb);
      row.appendChild(hostSpan);
      row.appendChild(meta);
      els.failureList.appendChild(row);
    }
  }

  renderPreviewAndSubmit();
}

function renderPreviewAndSubmit() {
  const rules = buildGeneratedRules();

  els.strategyHint.textContent = state.mergeApex
    ? "自动提取主域名后缀，覆盖关联子域"
    : "按失败请求的精确主机名生成规则";

  if (rules.length > 0) {
    els.previewBlock.classList.remove("hidden");
    els.previewCount.textContent = `${rules.length} 条`;
    els.previewChips.innerHTML = "";

    for (const rule of rules) {
      const chip = document.createElement("span");
      chip.className = "rule-chip";
      chip.title = `${rule.rule_type}: ${rule.pattern}`;

      const pat = document.createElement("span");
      pat.className = "rule-chip-pattern";
      pat.textContent = rule.display;

      const badge = document.createElement("span");
      badge.className = "rule-chip-type";
      badge.textContent = rule.badge;

      chip.appendChild(pat);
      chip.appendChild(badge);
      els.previewChips.appendChild(chip);
    }
  } else {
    els.previewBlock.classList.add("hidden");
    els.previewChips.innerHTML = "";
  }

  const canSubmit = state.connected && !state.submitting && rules.length > 0;
  els.submitBtn.disabled = !canSubmit;

  if (state.submitting) {
    els.submitBtnText.textContent = "正在写入客户端...";
  } else if (rules.length > 0) {
    els.submitBtnText.textContent = `写入客户端并生效 (${rules.length} 条)`;
  } else {
    els.submitBtnText.textContent = "写入客户端并生效";
  }
}

async function connectClient() {
  setStatusPill("status-checking", "检测中...");
  els.proxyModeTag.classList.add("hidden");
  els.offlineBanner.classList.add("hidden");

  const base = `http://127.0.0.1:${state.port}`;
  try {
    const healthRes = await fetchJson(`${base}/api/v1/health`, {}, 2200);
    if (!healthRes.ok || !healthRes.data || healthRes.data.status !== "ok") {
      throw new Error("Health check failed");
    }

    state.connected = true;
    state.health = healthRes.data;
    const appName = healthRes.data.app || "Mei PAC";
    setStatusPill("status-ok", `已连接 ${appName}`);

    const modeLabel = PROXY_MODE_LABELS[healthRes.data.proxy_mode];
    if (modeLabel) {
      els.proxyModeTag.textContent = modeLabel;
      els.proxyModeTag.classList.remove("hidden");
    }

    const groupsRes = await fetchJson(`${base}/api/v1/groups`, {}, 2500);
    if (groupsRes.ok && groupsRes.data) {
      if (Array.isArray(groupsRes.data)) {
        state.groups = groupsRes.data;
        state.targets = [];
      } else {
        state.groups = Array.isArray(groupsRes.data.groups)
          ? groupsRes.data.groups
          : [];
        state.targets = Array.isArray(groupsRes.data.targets)
          ? groupsRes.data.targets
          : [];
      }
    } else {
      state.groups = [];
      state.targets = [];
    }

    renderGroupsAndTargets();
  } catch {
    state.connected = false;
    state.health = null;
    state.groups = [];
    state.targets = [];
    setStatusPill("status-offline", "未连接客户端");
    els.offlineBanner.classList.remove("hidden");
    renderGroupsAndTargets();
  }

  renderPreviewAndSubmit();
}

async function loadActiveTabAndFailures() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab || typeof tab.id !== "number") {
      renderFailureList();
      return;
    }

    state.currentTabId = tab.id;
    state.currentTabHost = null;

    if (tab.url) {
      try {
        const parsed = new URL(tab.url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          const h = parsed.hostname.toLowerCase();
          if (!isIgnoredHost(h)) {
            state.currentTabHost = h;
          }
        }
      } catch {
        // Non-standard URL
      }
    }

    const resp = await chrome.runtime.sendMessage({
      type: "GET_TAB_FAILURES",
      tabId: tab.id,
    });

    const failures = Array.isArray(resp?.failures) ? resp.failures : [];
    state.items = failures.map((f) => ({
      host: f.host,
      error: f.error || "UNKNOWN",
      count: Number(f.count) || 1,
      lastSeen: Number(f.lastSeen) || Date.now(),
      sampleUrl: f.sampleUrl || "",
      manual: false,
    }));

    state.selectedHosts = new Set(state.items.map((i) => i.host));
  } catch {
    state.items = [];
    state.selectedHosts = new Set();
  }

  renderFailureList();
}

function addCurrentHostToList() {
  if (!canOfferCurrentHost()) return;
  const host = state.currentTabHost;
  state.items.unshift({
    host,
    error: "MANUAL_CURRENT_HOST",
    count: 1,
    lastSeen: Date.now(),
    sampleUrl: "",
    manual: true,
  });
  state.selectedHosts.add(host);
  hideResultBanner();
  renderFailureList();
}

async function handleClearFailures() {
  if (state.currentTabId !== null) {
    try {
      await chrome.runtime.sendMessage({
        type: "CLEAR_TAB_FAILURES",
        tabId: state.currentTabId,
      });
    } catch {
      // Ignore background messaging error
    }
  }
  state.items = [];
  state.selectedHosts.clear();
  hideResultBanner();
  renderFailureList();
}

async function handleSubmit() {
  const rules = buildGeneratedRules();
  if (!state.connected || rules.length === 0 || state.submitting) {
    return;
  }

  const selectedGroup = els.groupSelect.value;
  const payload = {
    rules: rules.map((r) => ({
      pattern: r.pattern,
      rule_type: r.rule_type,
      action: "proxy",
    })),
  };

  if (selectedGroup === NEW_GROUP_VALUE) {
    const customName = els.newGroupInput.value.trim();
    payload.new_group_name = customName || "浏览器扩展";
  } else if (selectedGroup) {
    payload.group_id = selectedGroup;
  }

  if (state.targets.length > 0 && els.targetSelect.value) {
    payload.target_id = els.targetSelect.value;
  }

  state.submitting = true;
  hideResultBanner();
  renderPreviewAndSubmit();

  try {
    const base = `http://127.0.0.1:${state.port}`;
    const res = await fetchJson(
      `${base}/api/v1/rules/batch-add`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      6000
    );

    if (!res.ok || !res.data || res.data.ok === false) {
      const errMsg = res.data?.error || `写入失败 (HTTP ${res.status})`;
      showResultBanner("error", errMsg, false);
      return;
    }

    const added = Number(res.data.added) || 0;
    const skipped = Number(res.data.skipped_duplicates) || 0;
    const groupName = res.data.group_name || "";
    const resolvedGroupId = res.data.group_id || "";

    if (resolvedGroupId) {
      state.lastGroupId = resolvedGroupId;
      await chrome.storage.local.set({
        [STORAGE_KEYS.LAST_GROUP]: resolvedGroupId,
      });
    }

    const summary = groupName
      ? `已写入 ${added} 条，去重跳过 ${skipped} 条（${groupName}）`
      : `已写入 ${added} 条，去重跳过 ${skipped} 条`;
    showResultBanner("ok", summary, true);

    // Refresh groups list to reflect new counts / newly created group
    await connectClient();
    if (resolvedGroupId && state.groups.some((g) => g.id === resolvedGroupId)) {
      els.groupSelect.value = resolvedGroupId;
      updateNewGroupVisibility();
    }
  } catch (err) {
    const msg =
      err?.name === "AbortError"
        ? "连接本地客户端超时，请确认应用正在运行"
        : "无法连接到本地客户端，请检查 PAC 服务状态";
    showResultBanner("error", msg, false);
  } finally {
    state.submitting = false;
    renderPreviewAndSubmit();
  }
}

function bindEvents() {
  els.portToggleBtn.addEventListener("click", () => {
    const willOpen = els.portPanel.classList.contains("hidden");
    els.portPanel.classList.toggle("hidden", !willOpen);
    els.portToggleBtn.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      els.portInput.focus();
      els.portInput.select();
    }
  });

  const applyPort = async () => {
    const parsed = Number.parseInt(els.portInput.value, 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      els.portInput.value = String(state.port);
      return;
    }
    state.port = parsed;
    await chrome.storage.local.set({ [STORAGE_KEYS.PORT]: parsed });
    hideResultBanner();
    await connectClient();
  };

  els.portSaveBtn.addEventListener("click", () => {
    void applyPort();
  });

  els.portInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void applyPort();
    }
  });

  els.addCurrentHostBtn.addEventListener("click", addCurrentHostToList);
  els.emptyAddCurrentBtn.addEventListener("click", addCurrentHostToList);
  els.clearBtn.addEventListener("click", () => {
    void handleClearFailures();
  });

  els.mergeToggle.addEventListener("change", () => {
    state.mergeApex = els.mergeToggle.checked;
    void chrome.storage.local.set({
      [STORAGE_KEYS.MERGE_APEX]: state.mergeApex,
    });
    renderPreviewAndSubmit();
  });

  els.groupSelect.addEventListener("change", () => {
    const val = els.groupSelect.value;
    updateNewGroupVisibility();
    if (val && val !== NEW_GROUP_VALUE) {
      state.lastGroupId = val;
      void chrome.storage.local.set({ [STORAGE_KEYS.LAST_GROUP]: val });
    } else if (val === NEW_GROUP_VALUE) {
      els.newGroupInput.focus();
    }
  });

  els.submitBtn.addEventListener("click", () => {
    void handleSubmit();
  });

  els.reloadTabBtn.addEventListener("click", () => {
    if (state.currentTabId !== null) {
      void chrome.tabs.reload(state.currentTabId);
      window.close();
    }
  });
}

async function init() {
  bindEvents();

  try {
    const saved = await chrome.storage.local.get([
      STORAGE_KEYS.PORT,
      STORAGE_KEYS.LAST_GROUP,
      STORAGE_KEYS.MERGE_APEX,
    ]);
    if (
      Number.isInteger(saved[STORAGE_KEYS.PORT]) &&
      saved[STORAGE_KEYS.PORT] >= 1024 &&
      saved[STORAGE_KEYS.PORT] <= 65535
    ) {
      state.port = saved[STORAGE_KEYS.PORT];
    }
    if (typeof saved[STORAGE_KEYS.LAST_GROUP] === "string") {
      state.lastGroupId = saved[STORAGE_KEYS.LAST_GROUP];
    }
    if (typeof saved[STORAGE_KEYS.MERGE_APEX] === "boolean") {
      state.mergeApex = saved[STORAGE_KEYS.MERGE_APEX];
    }
  } catch {
    // Use defaults
  }

  els.portInput.value = String(state.port);
  els.mergeToggle.checked = state.mergeApex;

  await Promise.all([loadActiveTabAndFailures(), connectClient()]);
}

void init();
