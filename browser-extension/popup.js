"use strict";

const DEFAULT_BRIDGE_PORT = 17888;
const DEFAULT_BROWSER_PROXY_PORT = 17895;
const NEW_GROUP_VALUE = "__new__";
const DIRECT_CHANNEL_VALUE = "__direct__";
const DEFAULT_GROUP_ID = "browser_default";

const STORAGE_KEYS = {
  BRIDGE_PORT: "mei_pac_port",
};

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
  "com.hk", "org.hk", "net.hk", "co.jp", "ne.jp", "or.jp", "com.tw", "org.tw",
  "com.au", "com.sg", "com.my", "com.br", "com.mx", "co.kr", "co.nz", "co.in", "co.za",
]);

const ERROR_LABELS = {
  "net::ERR_CONNECTION_TIMED_OUT": "连接超时",
  "net::ERR_TIMED_OUT": "请求超时",
  "net::ERR_CONNECTION_RESET": "连接重置",
  "net::ERR_CONNECTION_CLOSED": "连接关闭",
  "net::ERR_CONNECTION_REFUSED": "连接拒绝",
  "net::ERR_NAME_NOT_RESOLVED": "DNS 失败",
  "net::ERR_SSL_PROTOCOL_ERROR": "SSL 错误",
  "net::ERR_TUNNEL_CONNECTION_FAILED": "隧道失败",
  "net::ERR_PROXY_CONNECTION_FAILED": "代理失败",
  "net::ERR_ADDRESS_UNREACHABLE": "不可达",
};

const state = {
  bridgePort: DEFAULT_BRIDGE_PORT,
  browserProxyPort: DEFAULT_BROWSER_PROXY_PORT,
  proxyEnabled: false,
  connected: false,
  defaultGroupId: DEFAULT_GROUP_ID,
  channels: [], // BrowserPort channels only
  groups: [], // browser_groups only
  activeTab: "editor", // "editor" | "rules"
  currentTabId: null,
  currentTabHost: null,
  failures: [],
  selectedFailures: new Set(),
  editingRule: null, // { groupId, ruleId } | null
  userTouchedGroup: false,
  matchTimer: null,
  submitting: false,
};

const els = {
  statusPill: document.getElementById("statusPill"),
  statusText: document.getElementById("statusText"),
  browserPortTag: document.getElementById("browserPortTag"),
  portToggleBtn: document.getElementById("portToggleBtn"),
  portPanel: document.getElementById("portPanel"),
  portInput: document.getElementById("portInput"),
  portSaveBtn: document.getElementById("portSaveBtn"),
  offlineBanner: document.getElementById("offlineBanner"),

  proxySwitchCard: document.getElementById("proxySwitchCard"),
  proxySwitchTitle: document.getElementById("proxySwitchTitle"),
  proxySwitchSub: document.getElementById("proxySwitchSub"),
  proxyMasterToggle: document.getElementById("proxyMasterToggle"),

  tabEditorBtn: document.getElementById("tabEditorBtn"),
  tabRulesBtn: document.getElementById("tabRulesBtn"),
  totalRulesBadge: document.getElementById("totalRulesBadge"),
  tabEditorPanel: document.getElementById("tabEditorPanel"),
  tabRulesPanel: document.getElementById("tabRulesPanel"),

  omegaFormTitle: document.getElementById("omegaFormTitle"),
  cancelEditBtn: document.getElementById("cancelEditBtn"),
  condTypeSelect: document.getElementById("condTypeSelect"),
  condPatternInput: document.getElementById("condPatternInput"),
  toggleWildcardBtn: document.getElementById("toggleWildcardBtn"),
  channelSelect: document.getElementById("channelSelect"),
  groupSelect: document.getElementById("groupSelect"),
  smartMatchBadge: document.getElementById("smartMatchBadge"),
  newGroupRow: document.getElementById("newGroupRow"),
  newGroupInput: document.getElementById("newGroupInput"),
  saveConditionBtn: document.getElementById("saveConditionBtn"),
  saveConditionText: document.getElementById("saveConditionText"),

  failureCountBadge: document.getElementById("failureCountBadge"),
  batchAddFailuresBtn: document.getElementById("batchAddFailuresBtn"),
  clearBtn: document.getElementById("clearBtn"),
  failureList: document.getElementById("failureList"),
  emptyState: document.getElementById("emptyState"),

  rulesSearchInput: document.getElementById("rulesSearchInput"),
  rulesGroupFilter: document.getElementById("rulesGroupFilter"),
  rulesListContainer: document.getElementById("rulesListContainer"),

  resultBanner: document.getElementById("resultBanner"),
  resultText: document.getElementById("resultText"),
  reloadTabBtn: document.getElementById("reloadTabBtn"),
};

function isIPv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  return Number(m[1]) <= 255 && Number(m[2]) <= 255 && Number(m[3]) <= 255 && Number(m[4]) <= 255;
}

function normalizeHost(raw) {
  if (!raw) return "";
  let s = raw.trim().toLowerCase();
  if (s.includes("://")) {
    try {
      s = new URL(s).hostname.toLowerCase();
    } catch {
      s = s.split("://")[1].split("/")[0];
    }
  }
  s = s.replace(/^\*\./, "").replace(/^\./, "").replace(/\.$/, "");
  if (s.includes(":") && !s.startsWith("[")) {
    s = s.split(":")[0];
  }
  return s;
}

function extractApexDomain(host) {
  const clean = normalizeHost(host);
  if (!clean || isIPv4(clean) || clean.includes(":")) return clean;
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (MULTI_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function formatErrorLabel(errCode) {
  if (!errCode) return "失败";
  return ERROR_LABELS[errCode] || errCode.replace(/^net::ERR_/, "").slice(0, 14);
}

async function fetchJson(url, options = {}, timeoutMs = 3000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { ...options, signal: controller.signal });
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

function showResultBanner(kind, message, allowReload = false) {
  els.resultBanner.classList.remove("hidden", "banner-ok", "banner-error");
  els.resultBanner.classList.add(kind === "ok" ? "banner-ok" : "banner-error");
  els.resultText.textContent = message;
  els.reloadTabBtn.classList.toggle("hidden", !(allowReload && state.currentTabId !== null));
}

function hideResultBanner() {
  els.resultBanner.classList.add("hidden");
  els.resultBanner.classList.remove("banner-ok", "banner-error");
  els.reloadTabBtn.classList.add("hidden");
}

function renderProxySwitch() {
  els.proxyMasterToggle.checked = state.proxyEnabled;
  els.proxySwitchCard.classList.toggle("is-enabled", state.proxyEnabled);
  if (state.proxyEnabled) {
    els.proxySwitchTitle.textContent = `浏览器代理已开启 · :${state.browserProxyPort}`;
    els.proxySwitchSub.textContent = `通过客户端浏览器专属端口 127.0.0.1:${state.browserProxyPort} 智能分流`;
  } else {
    els.proxySwitchTitle.textContent = "浏览器代理已关闭（直连）";
    els.proxySwitchSub.textContent = "当前浏览器直连，开启后将通过客户端浏览器专属端口代理";
  }
}

async function loadProxyState() {
  try {
    const resp = await chrome.runtime.sendMessage({ type: "GET_PROXY_STATE" });
    if (resp?.ok) {
      state.proxyEnabled = Boolean(resp.enabled);
      if (resp.port) state.browserProxyPort = Number(resp.port);
    }
  } catch {
    // Ignore
  }
  renderProxySwitch();
}

async function toggleMasterProxy(enabled) {
  const resp = await chrome.runtime.sendMessage({
    type: "SET_PROXY_STATE",
    enabled,
    port: state.browserProxyPort,
  });
  if (resp?.ok) {
    state.proxyEnabled = resp.enabled;
    state.browserProxyPort = resp.port;
    renderProxySwitch();
    showResultBanner(
      "ok",
      enabled
        ? `已开启浏览器代理（127.0.0.1:${resp.port}）`
        : "已关闭浏览器代理，切换为浏览器直连",
      true
    );
  } else {
    els.proxyMasterToggle.checked = state.proxyEnabled;
    showResultBanner("error", resp?.error || "切换浏览器代理状态失败", false);
  }
}

function switchTab(tab) {
  state.activeTab = tab;
  const isEditor = tab === "editor";
  els.tabEditorBtn.classList.toggle("is-active", isEditor);
  els.tabEditorBtn.setAttribute("aria-selected", String(isEditor));
  els.tabRulesBtn.classList.toggle("is-active", !isEditor);
  els.tabRulesBtn.setAttribute("aria-selected", String(!isEditor));
  els.tabEditorPanel.classList.toggle("hidden", !isEditor);
  els.tabRulesPanel.classList.toggle("hidden", isEditor);
  if (!isEditor) {
    renderRulesList();
  }
}

function renderChannelSelect(selectedValue = null) {
  const prev = selectedValue !== null ? selectedValue : els.channelSelect.value;
  els.channelSelect.innerHTML = "";

  const enabledChannels = state.channels.filter((c) => c.enabled);
  if (enabledChannels.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "默认浏览器策略通道";
    els.channelSelect.appendChild(opt);
  } else {
    for (const ch of enabledChannels) {
      const opt = document.createElement("option");
      opt.value = ch.id;
      opt.textContent = `● ${ch.name}`;
      els.channelSelect.appendChild(opt);
    }
  }

  const directOpt = document.createElement("option");
  directOpt.value = DIRECT_CHANNEL_VALUE;
  directOpt.textContent = "○ 直接连接 (DIRECT)";
  els.channelSelect.appendChild(directOpt);

  if (prev && Array.from(els.channelSelect.options).some((o) => o.value === prev)) {
    els.channelSelect.value = prev;
  } else if (enabledChannels.length > 0) {
    els.channelSelect.value = enabledChannels[0].id;
  }
}

function renderGroupSelect(selectedValue = null) {
  const prev = selectedValue !== null ? selectedValue : els.groupSelect.value;
  els.groupSelect.innerHTML = "";

  for (const g of state.groups) {
    const opt = document.createElement("option");
    opt.value = g.id;
    const defaultTag = g.id === state.defaultGroupId ? " · 内置默认" : "";
    opt.textContent = `${g.name} (${g.rules?.length || 0} 条)${defaultTag}`;
    els.groupSelect.appendChild(opt);
  }

  const newOpt = document.createElement("option");
  newOpt.value = NEW_GROUP_VALUE;
  newOpt.textContent = "+ 新建浏览器分组...";
  els.groupSelect.appendChild(newOpt);

  if (prev && (prev === NEW_GROUP_VALUE || state.groups.some((g) => g.id === prev))) {
    els.groupSelect.value = prev;
  } else {
    els.groupSelect.value = state.defaultGroupId;
  }

  els.newGroupRow.classList.toggle("hidden", els.groupSelect.value !== NEW_GROUP_VALUE);

  // Sync filter dropdown in Rules tab
  const filterPrev = els.rulesGroupFilter.value;
  els.rulesGroupFilter.innerHTML = '<option value="__all__">全部分组</option>';
  for (const g of state.groups) {
    const opt = document.createElement("option");
    opt.value = g.id;
    opt.textContent = `${g.name} (${g.rules?.length || 0})`;
    els.rulesGroupFilter.appendChild(opt);
  }
  if (filterPrev && Array.from(els.rulesGroupFilter.options).some((o) => o.value === filterPrev)) {
    els.rulesGroupFilter.value = filterPrev;
  }

  const totalRules = state.groups.reduce((sum, g) => sum + (g.rules?.length || 0), 0);
  els.totalRulesBadge.textContent = String(totalRules);
}

function updateSaveBtnState() {
  const hasPattern = els.condPatternInput.value.trim().length > 0;
  els.saveConditionBtn.disabled = !state.connected || !hasPattern || state.submitting;
  if (state.submitting) {
    els.saveConditionText.textContent = "保存中...";
  } else if (state.editingRule) {
    els.saveConditionText.textContent = "保存修改";
  } else {
    els.saveConditionText.textContent = "添加条件";
  }
}

async function runSmartGroupMatch(rawHost) {
  if (!state.connected || state.userTouchedGroup || state.editingRule) return;
  const host = normalizeHost(rawHost);
  if (!host) {
    els.smartMatchBadge.classList.add("hidden");
    return;
  }
  try {
    const base = `http://127.0.0.1:${state.bridgePort}`;
    const res = await fetchJson(`${base}/api/v1/browser/match-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host }),
    });
    if (res.ok && res.data && res.data.group_id) {
      if (state.groups.some((g) => g.id === res.data.group_id)) {
        els.groupSelect.value = res.data.group_id;
        els.newGroupRow.classList.add("hidden");
      }
      const tag =
        res.data.matched_by === "default"
          ? "默认分组"
          : `智能匹配 · ${res.data.group_name}`;
      els.smartMatchBadge.textContent = tag;
      els.smartMatchBadge.title = res.data.reason || tag;
      els.smartMatchBadge.classList.remove("hidden");
    }
  } catch {
    // Silent fallback
  }
}

function scheduleSmartMatch(rawHost) {
  if (state.matchTimer) clearTimeout(state.matchTimer);
  state.matchTimer = setTimeout(() => {
    void runSmartGroupMatch(rawHost);
  }, 180);
}

function enterCreateMode(prefillHost = null) {
  state.editingRule = null;
  state.userTouchedGroup = false;
  els.omegaFormTitle.textContent = "添加条件到浏览器专属通道";
  els.cancelEditBtn.classList.add("hidden");

  if (prefillHost) {
    const clean = normalizeHost(prefillHost);
    if (isIPv4(clean)) {
      els.condTypeSelect.value = "ip_cidr";
      els.condPatternInput.value = `${clean}/32`;
    } else {
      els.condTypeSelect.value = "domain_suffix";
      els.condPatternInput.value = `*.${extractApexDomain(clean)}`;
    }
    void runSmartGroupMatch(clean);
  }
  updateSaveBtnState();
}

function enterEditMode(groupId, rule) {
  state.editingRule = { groupId, ruleId: rule.id };
  state.userTouchedGroup = true;
  els.omegaFormTitle.textContent = "编辑浏览器通道规则";
  els.cancelEditBtn.classList.remove("hidden");
  els.smartMatchBadge.classList.add("hidden");

  els.condTypeSelect.value = rule.rule_type || "domain_suffix";
  els.condPatternInput.value =
    rule.rule_type === "domain_suffix" && !rule.pattern.startsWith("*.")
      ? `*.${rule.pattern}`
      : rule.pattern;

  if (rule.action === "direct") {
    renderChannelSelect(DIRECT_CHANNEL_VALUE);
  } else {
    renderChannelSelect(rule.target_id || (state.channels[0]?.id ?? ""));
  }

  renderGroupSelect(groupId);
  switchTab("editor");
  updateSaveBtnState();
  els.condPatternInput.focus();
}

function toggleWildcardMode() {
  const raw = els.condPatternInput.value.trim();
  const type = els.condTypeSelect.value;
  const fallbackHost = state.currentTabHost || normalizeHost(raw);

  if (type === "domain_suffix") {
    els.condTypeSelect.value = "domain_exact";
    els.condPatternInput.value = fallbackHost || normalizeHost(raw);
  } else {
    const base = normalizeHost(raw || fallbackHost);
    if (base) {
      els.condTypeSelect.value = "domain_suffix";
      els.condPatternInput.value = `*.${extractApexDomain(base)}`;
    }
  }
  updateSaveBtnState();
  scheduleSmartMatch(els.condPatternInput.value);
}

async function handleSaveCondition() {
  if (!state.connected || state.submitting) return;
  const rawPattern = els.condPatternInput.value.trim();
  if (!rawPattern) return;

  const ruleType = els.condTypeSelect.value;
  const channelVal = els.channelSelect.value;
  const isDirect = channelVal === DIRECT_CHANNEL_VALUE;
  const action = isDirect ? "direct" : "proxy";
  const targetId = isDirect ? null : channelVal || null;
  const groupVal = els.groupSelect.value;

  state.submitting = true;
  hideResultBanner();
  updateSaveBtnState();

  const base = `http://127.0.0.1:${state.bridgePort}`;
  try {
    if (state.editingRule) {
      const { groupId, ruleId } = state.editingRule;
      const body = {
        pattern: rawPattern,
        rule_type: ruleType,
        action,
        target_id: targetId,
        new_group_id: groupVal !== NEW_GROUP_VALUE ? groupVal : groupId,
      };
      const res = await fetchJson(
        `${base}/api/v1/browser/rules/${encodeURIComponent(groupId)}/${encodeURIComponent(ruleId)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        5000
      );
      if (!res.ok || !res.data?.ok) {
        showResultBanner("error", res.data?.error || `更新失败 (HTTP ${res.status})`, false);
        return;
      }
      showResultBanner("ok", `规则已更新（${res.data.group_name}）`, true);
      enterCreateMode(null);
      await refreshBrowserState();
    } else {
      const payload = {
        target_id: targetId,
        rules: [{ pattern: rawPattern, rule_type: ruleType, action, target_id: targetId }],
      };
      if (groupVal === NEW_GROUP_VALUE) {
        payload.new_group_name = els.newGroupInput.value.trim() || "浏览器分组";
      } else {
        payload.group_id = groupVal || state.defaultGroupId;
      }
      const res = await fetchJson(
        `${base}/api/v1/browser/rules`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
        5000
      );
      if (!res.ok || !res.data?.ok) {
        showResultBanner("error", res.data?.error || `添加失败 (HTTP ${res.status})`, false);
        return;
      }
      const msg =
        res.data.added > 0
          ? `已添加到「${res.data.group_name}」并立即生效`
          : `规则已存在于「${res.data.group_name}」（跳过重复）`;
      showResultBanner("ok", msg, true);
      await refreshBrowserState();
    }
  } catch {
    showResultBanner("error", "无法连接本地客户端，请确认应用正在运行", false);
  } finally {
    state.submitting = false;
    updateSaveBtnState();
  }
}

async function handleBatchAddFailures() {
  if (!state.connected || state.submitting || state.selectedFailures.size === 0) return;

  const channelVal = els.channelSelect.value;
  const isDirect = channelVal === DIRECT_CHANNEL_VALUE;
  const action = isDirect ? "direct" : "proxy";
  const targetId = isDirect ? null : channelVal || null;
  const groupVal = els.groupSelect.value;

  const seen = new Set();
  const rules = [];
  for (const host of state.selectedFailures) {
    const clean = normalizeHost(host);
    if (!clean) continue;
    const rule = isIPv4(clean)
      ? { pattern: `${clean}/32`, rule_type: "ip_cidr", action, target_id: targetId }
      : { pattern: extractApexDomain(clean), rule_type: "domain_suffix", action, target_id: targetId };
    const key = `${rule.rule_type}:${rule.pattern}`;
    if (!seen.has(key)) {
      seen.add(key);
      rules.push(rule);
    }
  }
  if (rules.length === 0) return;

  const payload = { target_id: targetId, rules };
  if (groupVal === NEW_GROUP_VALUE) {
    payload.new_group_name = els.newGroupInput.value.trim() || "浏览器分组";
  } else {
    payload.group_id = groupVal || state.defaultGroupId;
  }

  state.submitting = true;
  updateSaveBtnState();
  try {
    const base = `http://127.0.0.1:${state.bridgePort}`;
    const res = await fetchJson(
      `${base}/api/v1/browser/rules`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      5000
    );
    if (!res.ok || !res.data?.ok) {
      showResultBanner("error", res.data?.error || "批量写入失败", false);
      return;
    }
    showResultBanner(
      "ok",
      `已批量写入 ${res.data.added} 条，跳过重复 ${res.data.skipped_duplicates} 条（${res.data.group_name}）`,
      true
    );
    await refreshBrowserState();
  } catch {
    showResultBanner("error", "连接本地客户端失败", false);
  } finally {
    state.submitting = false;
    updateSaveBtnState();
  }
}

async function handleToggleRuleEnabled(groupId, ruleId, enabled) {
  const base = `http://127.0.0.1:${state.bridgePort}`;
  const res = await fetchJson(
    `${base}/api/v1/browser/rules/${encodeURIComponent(groupId)}/${encodeURIComponent(ruleId)}`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
    4000
  );
  if (res.ok && res.data?.ok) {
    await refreshBrowserState();
  } else {
    showResultBanner("error", res.data?.error || "更新规则状态失败", false);
  }
}

async function handleDeleteRule(groupId, ruleId) {
  const base = `http://127.0.0.1:${state.bridgePort}`;
  const res = await fetchJson(
    `${base}/api/v1/browser/rules/${encodeURIComponent(groupId)}/${encodeURIComponent(ruleId)}`,
    { method: "DELETE" },
    4000
  );
  if (res.ok && res.data?.ok) {
    showResultBanner("ok", "规则已从浏览器专属通道删除", false);
    await refreshBrowserState();
  } else {
    showResultBanner("error", res.data?.error || "删除规则失败", false);
  }
}

function renderFailureList() {
  const count = state.failures.length;
  els.failureCountBadge.textContent = String(count);
  els.failureCountBadge.classList.toggle("has-items", count > 0);
  els.clearBtn.classList.toggle("hidden", count === 0);
  els.batchAddFailuresBtn.classList.toggle("hidden", state.selectedFailures.size === 0 || !state.connected);

  els.failureList.innerHTML = "";
  if (count === 0) {
    els.failureList.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    return;
  }

  els.failureList.classList.remove("hidden");
  els.emptyState.classList.add("hidden");

  for (const item of state.failures) {
    const row = document.createElement("div");
    row.className = `failure-item${state.selectedFailures.has(item.host) ? " is-selected" : ""}`;

    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "failure-checkbox";
    cb.checked = state.selectedFailures.has(item.host);
    cb.addEventListener("change", () => {
      if (cb.checked) state.selectedFailures.add(item.host);
      else state.selectedFailures.delete(item.host);
      row.classList.toggle("is-selected", cb.checked);
      els.batchAddFailuresBtn.classList.toggle(
        "hidden",
        state.selectedFailures.size === 0 || !state.connected
      );
    });

    const hostSpan = document.createElement("span");
    hostSpan.className = "failure-host";
    hostSpan.textContent = item.host;
    hostSpan.title = item.sampleUrl || item.host;

    const errTag = document.createElement("span");
    errTag.className = "error-tag";
    errTag.textContent = formatErrorLabel(item.error);

    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.className = "failure-pick-btn";
    pickBtn.textContent = "填入编辑";
    pickBtn.addEventListener("click", () => {
      enterCreateMode(item.host);
      els.condPatternInput.focus();
    });

    row.appendChild(cb);
    row.appendChild(hostSpan);
    row.appendChild(errTag);
    row.appendChild(pickBtn);
    els.failureList.appendChild(row);
  }
}

function renderRulesList() {
  const query = els.rulesSearchInput.value.trim().toLowerCase();
  const groupFilter = els.rulesGroupFilter.value;
  els.rulesListContainer.innerHTML = "";

  const groupsToShow = state.groups.filter(
    (g) => groupFilter === "__all__" || g.id === groupFilter
  );

  let renderedCount = 0;

  for (const grp of groupsToShow) {
    const matchedRules = (grp.rules || []).filter((r) => {
      if (!query) return true;
      return (
        r.pattern.toLowerCase().includes(query) ||
        grp.name.toLowerCase().includes(query)
      );
    });

    if (matchedRules.length === 0 && query) continue;

    const block = document.createElement("div");
    block.className = "rule-group-block";

    const header = document.createElement("div");
    header.className = "rule-group-header";
    const title = document.createElement("span");
    title.textContent =
      grp.id === state.defaultGroupId ? `${grp.name}（内置默认）` : grp.name;
    const cnt = document.createElement("span");
    cnt.textContent = `${matchedRules.length} 条`;
    header.appendChild(title);
    header.appendChild(cnt);
    block.appendChild(header);

    if (matchedRules.length === 0) {
      const empty = document.createElement("div");
      empty.className = "empty-state-compact";
      empty.textContent = "暂无规则";
      block.appendChild(empty);
    } else {
      for (const rule of matchedRules) {
        renderedCount += 1;
        const row = document.createElement("div");
        row.className = `rule-row${rule.enabled ? "" : " is-disabled"}`;

        const left = document.createElement("div");
        left.className = "rule-row-left";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = Boolean(rule.enabled);
        cb.title = "启用/禁用规则";
        cb.addEventListener("change", () => {
          void handleToggleRuleEnabled(grp.id, rule.id, cb.checked);
        });

        const pat = document.createElement("span");
        pat.className = "rule-pattern-text";
        pat.textContent =
          rule.rule_type === "domain_suffix" ? `*.${rule.pattern}` : rule.pattern;
        pat.title = `${rule.rule_type}: ${rule.pattern}`;

        left.appendChild(cb);
        left.appendChild(pat);

        const targetTag = document.createElement("span");
        targetTag.className = "rule-target-tag";
        if (rule.action === "direct") {
          targetTag.textContent = "DIRECT";
        } else {
          const ch = state.channels.find((c) => c.id === rule.target_id);
          targetTag.textContent = ch ? ch.name : "默认策略";
        }

        const actions = document.createElement("div");
        actions.className = "rule-row-actions";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "mini-icon-btn";
        editBtn.title = "编辑规则";
        editBtn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 20h9"></path><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"></path></svg>';
        editBtn.addEventListener("click", () => enterEditMode(grp.id, rule));

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "mini-icon-btn danger";
        delBtn.title = "删除规则";
        delBtn.innerHTML =
          '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path></svg>';
        delBtn.addEventListener("click", () => void handleDeleteRule(grp.id, rule.id));

        actions.appendChild(editBtn);
        actions.appendChild(delBtn);

        row.appendChild(left);
        row.appendChild(targetTag);
        row.appendChild(actions);
        block.appendChild(row);
      }
    }

    els.rulesListContainer.appendChild(block);
  }

  if (renderedCount === 0 && query) {
    els.rulesListContainer.innerHTML =
      '<div class="empty-state-compact">未找到匹配的浏览器通道规则</div>';
  }
}

async function refreshBrowserState() {
  const base = `http://127.0.0.1:${state.bridgePort}`;
  const brRes = await fetchJson(`${base}/api/v1/browser/state`, {}, 2500);
  if (brRes.ok && brRes.data) {
    state.browserProxyPort = Number(brRes.data.browser_proxy_port) || DEFAULT_BROWSER_PROXY_PORT;
    state.defaultGroupId = brRes.data.default_group_id || DEFAULT_GROUP_ID;
    state.channels = Array.isArray(brRes.data.channels) ? brRes.data.channels : [];
    state.groups = Array.isArray(brRes.data.groups) ? brRes.data.groups : [];

    els.browserPortTag.textContent = `专属 :${state.browserProxyPort}`;
    els.browserPortTag.classList.remove("hidden");

    // If proxy is currently enabled and port changed on client, sync chrome.proxy automatically
    if (state.proxyEnabled) {
      void chrome.runtime.sendMessage({
        type: "SET_PROXY_STATE",
        enabled: true,
        port: state.browserProxyPort,
      });
    }
    renderProxySwitch();
    renderChannelSelect();
    renderGroupSelect();
    if (state.activeTab === "rules") {
      renderRulesList();
    }
  }
}

async function connectClient() {
  setStatusPill("status-checking", "检测中...");
  els.offlineBanner.classList.add("hidden");

  const base = `http://127.0.0.1:${state.bridgePort}`;
  try {
    const healthRes = await fetchJson(`${base}/api/v1/health`, {}, 2200);
    if (!healthRes.ok || !healthRes.data || healthRes.data.status !== "ok") {
      throw new Error("Health check failed");
    }
    state.connected = true;
    setStatusPill("status-ok", `已连接 ${healthRes.data.app || "MeiRoute"}`);
    await refreshBrowserState();
    if (els.condPatternInput.value.trim()) {
      void runSmartGroupMatch(els.condPatternInput.value);
    }
  } catch {
    state.connected = false;
    state.channels = [];
    state.groups = [];
    setStatusPill("status-offline", "未连接客户端");
    els.offlineBanner.classList.remove("hidden");
    els.browserPortTag.classList.add("hidden");
    renderChannelSelect();
    renderGroupSelect();
  }

  renderFailureList();
  updateSaveBtnState();
}

async function loadActiveTabAndFailures() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs?.[0];
    if (!tab || typeof tab.id !== "number") return;
    state.currentTabId = tab.id;

    if (tab.url) {
      try {
        const parsed = new URL(tab.url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          const h = normalizeHost(parsed.hostname);
          if (h && h !== "localhost" && h !== "127.0.0.1") {
            state.currentTabHost = h;
          }
        }
      } catch {
        // Ignore
      }
    }

    const resp = await chrome.runtime.sendMessage({
      type: "GET_TAB_FAILURES",
      tabId: tab.id,
    });
    const failures = Array.isArray(resp?.failures) ? resp.failures : [];
    state.failures = failures;
    state.selectedFailures = new Set(failures.map((f) => f.host));

    // Pre-fill SwitchyOmega condition editor with first failed host or current tab host
    const initialHost = failures[0]?.host || state.currentTabHost;
    if (initialHost && !els.condPatternInput.value.trim()) {
      enterCreateMode(initialHost);
    }
  } catch {
    state.failures = [];
    state.selectedFailures = new Set();
  }
  renderFailureList();
}

function bindEvents() {
  els.proxyMasterToggle.addEventListener("change", () => {
    void toggleMasterProxy(els.proxyMasterToggle.checked);
  });

  els.tabEditorBtn.addEventListener("click", () => switchTab("editor"));
  els.tabRulesBtn.addEventListener("click", () => switchTab("rules"));

  els.portToggleBtn.addEventListener("click", () => {
    const open = els.portPanel.classList.contains("hidden");
    els.portPanel.classList.toggle("hidden", !open);
    els.portToggleBtn.setAttribute("aria-expanded", String(open));
  });

  const applyBridgePort = async () => {
    const parsed = Number.parseInt(els.portInput.value, 10);
    if (!Number.isInteger(parsed) || parsed < 1024 || parsed > 65535) {
      els.portInput.value = String(state.bridgePort);
      return;
    }
    state.bridgePort = parsed;
    await chrome.storage.local.set({ [STORAGE_KEYS.BRIDGE_PORT]: parsed });
    hideResultBanner();
    await connectClient();
  };

  els.portSaveBtn.addEventListener("click", () => void applyBridgePort());
  els.portInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void applyBridgePort();
    }
  });

  els.toggleWildcardBtn.addEventListener("click", toggleWildcardMode);
  els.cancelEditBtn.addEventListener("click", () => enterCreateMode(state.currentTabHost));

  els.condPatternInput.addEventListener("input", () => {
    updateSaveBtnState();
    scheduleSmartMatch(els.condPatternInput.value);
  });

  els.condPatternInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      void handleSaveCondition();
    }
  });

  els.groupSelect.addEventListener("change", () => {
    state.userTouchedGroup = true;
    els.smartMatchBadge.classList.add("hidden");
    const isNew = els.groupSelect.value === NEW_GROUP_VALUE;
    els.newGroupRow.classList.toggle("hidden", !isNew);
    if (isNew) els.newGroupInput.focus();
  });

  els.saveConditionBtn.addEventListener("click", () => void handleSaveCondition());
  els.batchAddFailuresBtn.addEventListener("click", () => void handleBatchAddFailures());

  els.clearBtn.addEventListener("click", async () => {
    if (state.currentTabId !== null) {
      await chrome.runtime.sendMessage({
        type: "CLEAR_TAB_FAILURES",
        tabId: state.currentTabId,
      });
    }
    state.failures = [];
    state.selectedFailures.clear();
    renderFailureList();
  });

  els.rulesSearchInput.addEventListener("input", renderRulesList);
  els.rulesGroupFilter.addEventListener("change", renderRulesList);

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
    const saved = await chrome.storage.local.get([STORAGE_KEYS.BRIDGE_PORT]);
    if (Number.isInteger(saved[STORAGE_KEYS.BRIDGE_PORT])) {
      state.bridgePort = saved[STORAGE_KEYS.BRIDGE_PORT];
    }
  } catch {
    // Use default
  }
  els.portInput.value = String(state.bridgePort);

  await loadProxyState();
  await loadActiveTabAndFailures();
  await connectClient();
}

void init();
