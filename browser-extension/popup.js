"use strict";

const DEFAULT_BRIDGE_PORT = 17888;
const DEFAULT_BROWSER_PROXY_PORT = 17895;
const NEW_GROUP_VALUE = "__new__";
const DIRECT_CHANNEL_VALUE = "__direct__";
const DEFAULT_GROUP_ID = "browser_default";

const STORAGE_KEYS = {
  BRIDGE_PORT: "mei_pac_port",
  AUTO_RELOAD: "mei_auto_reload_tab",
};

const MULTI_PART_TLDS = new Set([
  "co.uk", "org.uk", "gov.uk", "ac.uk", "com.cn", "net.cn", "org.cn", "gov.cn", "edu.cn",
  "com.hk", "org.hk", "net.hk", "co.jp", "ne.jp", "or.jp", "com.tw", "org.tw",
  "com.au", "com.sg", "com.my", "com.br", "com.mx", "co.kr", "co.nz", "co.in", "co.za",
]);

const ERROR_LABELS = {
  TIMEOUT_HANG: "响应超时",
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
  autoReloadTab: true,
  connected: false,
  defaultGroupId: DEFAULT_GROUP_ID,
  channels: [], // BrowserPort channels only
  groups: [], // browser_groups only
  activeTab: "editor", // "editor" | "rules"
  currentTabId: null,
  currentTabHost: null,
  currentTabUrl: null,
  levelBaseHost: null,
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

  siteStatusCard: document.getElementById("siteStatusCard"),
  siteStatusDot: document.getElementById("siteStatusDot"),
  siteStatusHost: document.getElementById("siteStatusHost"),
  siteStatusDesc: document.getElementById("siteStatusDesc"),
  siteStatusActionBtn: document.getElementById("siteStatusActionBtn"),

  omegaFormTitle: document.getElementById("omegaFormTitle"),
  cancelEditBtn: document.getElementById("cancelEditBtn"),
  condTypeSelect: document.getElementById("condTypeSelect"),
  condPatternInput: document.getElementById("condPatternInput"),
  toggleWildcardBtn: document.getElementById("toggleWildcardBtn"),
  domainLevelChips: document.getElementById("domainLevelChips"),
  channelSelect: document.getElementById("channelSelect"),
  groupSelect: document.getElementById("groupSelect"),
  smartMatchBadge: document.getElementById("smartMatchBadge"),
  newGroupRow: document.getElementById("newGroupRow"),
  newGroupInput: document.getElementById("newGroupInput"),
  autoReloadToggle: document.getElementById("autoReloadToggle"),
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

function buildDomainLevelCandidates(rawHost) {
  const clean = normalizeHost(rawHost);
  if (!clean) return [];
  if (isIPv4(clean)) {
    return [{ type: "ip_cidr", pattern: `${clean}/32`, label: `${clean}/32` }];
  }
  if (clean.includes(":")) {
    return [{ type: "domain_exact", pattern: clean, label: clean }];
  }

  const parts = clean.split(".").filter(Boolean);
  if (parts.length < 2) {
    return [{ type: "domain_exact", pattern: clean, label: clean }];
  }

  const apex = extractApexDomain(clean);
  const apexPartsCount = apex.split(".").length;
  const candidates = [];
  const seen = new Set();

  // From broadest (*.apex) down to sub-level wildcards
  for (let take = apexPartsCount; take < parts.length; take += 1) {
    const suffix = parts.slice(parts.length - take).join(".");
    const pattern = `*.${suffix}`;
    if (!seen.has(`s:${pattern}`)) {
      seen.add(`s:${pattern}`);
      candidates.push({ type: "domain_suffix", pattern, label: pattern });
    }
  }

  // Exact host match
  candidates.push({ type: "domain_exact", pattern: clean, label: clean });
  return candidates;
}

function matchRuleAgainstHost(rule, host, fullUrl) {
  if (!rule || !rule.enabled || !host) return false;
  const cleanHost = normalizeHost(host);
  const pat = normalizeHost(rule.pattern);
  if (!pat) return false;

  if (rule.rule_type === "domain_exact") {
    return cleanHost === pat;
  }
  if (rule.rule_type === "domain_suffix") {
    return cleanHost === pat || cleanHost.endsWith(`.${pat}`);
  }
  if (rule.rule_type === "ip_cidr") {
    const cidrHost = rule.pattern.split("/")[0].trim().toLowerCase();
    return cleanHost === cidrHost;
  }
  if (rule.rule_type === "url_pattern" && fullUrl) {
    return cleanHost === pat || cleanHost.endsWith(`.${pat}`);
  }
  return false;
}

function resolveChannelName(targetId, groupTargetId) {
  const effectiveId = targetId || groupTargetId || null;
  if (effectiveId) {
    const found = state.channels.find((c) => c.id === effectiveId && c.enabled);
    if (found) return found.name;
  }
  const fallback = state.channels.find((c) => c.enabled);
  return fallback ? fallback.name : "默认浏览器策略";
}

function findMatchingBrowserRule(host, fullUrl = "") {
  const cleanHost = normalizeHost(host);
  if (!cleanHost) return null;

  let directMatch = null;
  let exactProxyMatch = null;
  let suffixProxyMatch = null;
  let otherProxyMatch = null;

  for (const group of state.groups) {
    if (!group.enabled) continue;
    for (const rule of group.rules || []) {
      if (!matchRuleAgainstHost(rule, cleanHost, fullUrl)) continue;
      if (rule.action === "direct") {
        directMatch = {
          group,
          rule,
          isDirect: true,
          targetName: "DIRECT (直连)",
        };
        break;
      }
      if (rule.rule_type === "domain_exact" && !exactProxyMatch) {
        exactProxyMatch = {
          group,
          rule,
          isDirect: false,
          targetName: resolveChannelName(rule.target_id, group.target_id),
        };
      } else if (rule.rule_type === "domain_suffix") {
        const curLen = normalizeHost(rule.pattern).length;
        const prevLen = suffixProxyMatch
          ? normalizeHost(suffixProxyMatch.rule.pattern).length
          : -1;
        if (curLen > prevLen) {
          suffixProxyMatch = {
            group,
            rule,
            isDirect: false,
            targetName: resolveChannelName(rule.target_id, group.target_id),
          };
        }
      } else if (!otherProxyMatch) {
        otherProxyMatch = {
          group,
          rule,
          isDirect: false,
          targetName: resolveChannelName(rule.target_id, group.target_id),
        };
      }
    }
    if (directMatch) break;
  }

  return directMatch || exactProxyMatch || suffixProxyMatch || otherProxyMatch;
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

function maybeAutoReloadTab() {
  if (!state.autoReloadTab || state.currentTabId === null) return;
  const tabId = state.currentTabId;
  setTimeout(() => {
    void chrome.tabs.reload(tabId);
  }, 160);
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

function renderDomainLevelChips() {
  const baseHost = state.levelBaseHost || normalizeHost(els.condPatternInput.value);
  const candidates = buildDomainLevelCandidates(baseHost);
  els.domainLevelChips.innerHTML = "";

  if (candidates.length <= 1) {
    els.domainLevelChips.classList.add("hidden");
    return;
  }

  const currentType = els.condTypeSelect.value;
  const currentPattern = els.condPatternInput.value.trim().toLowerCase();

  els.domainLevelChips.classList.remove("hidden");
  for (const cand of candidates) {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive =
      currentType === cand.type && currentPattern === cand.pattern.toLowerCase();
    btn.className = `level-chip${isActive ? " is-active" : ""}`;
    btn.textContent = cand.label;
    btn.title = cand.type === "domain_exact" ? "精确匹配该主机名" : "通配该域名及其子域";
    btn.addEventListener("click", () => {
      els.condTypeSelect.value = cand.type;
      els.condPatternInput.value = cand.pattern;
      updateSaveBtnState();
      renderDomainLevelChips();
      scheduleSmartMatch(cand.pattern);
    });
    els.domainLevelChips.appendChild(btn);
  }
}

function renderSiteStatusCard() {
  if (!state.currentTabHost) {
    els.siteStatusCard.classList.add("hidden");
    return;
  }

  els.siteStatusCard.classList.remove("hidden", "is-proxy", "is-direct");
  els.siteStatusHost.textContent = state.currentTabHost;

  if (!state.connected) {
    els.siteStatusCard.classList.add("is-direct");
    els.siteStatusDesc.textContent = "客户端未连接，暂无法查看规则命中";
    els.siteStatusActionBtn.classList.add("hidden");
    return;
  }

  const match = findMatchingBrowserRule(state.currentTabHost, state.currentTabUrl || "");
  els.siteStatusActionBtn.classList.remove("hidden");

  if (match) {
    const displayPat =
      match.rule.rule_type === "domain_suffix" && !match.rule.pattern.startsWith("*.")
        ? `*.${match.rule.pattern}`
        : match.rule.pattern;
    els.siteStatusCard.classList.add(match.isDirect ? "is-direct" : "is-proxy");
    els.siteStatusDesc.textContent = `命中 ${displayPat} → ${match.targetName}`;
    els.siteStatusActionBtn.textContent = "编辑规则";
    els.siteStatusActionBtn.onclick = () => enterEditMode(match.group.id, match.rule);
  } else {
    els.siteStatusCard.classList.add("is-direct");
    els.siteStatusDesc.textContent = "未命中浏览器规则 → 直连 (DIRECT)";
    els.siteStatusActionBtn.textContent = "一键代理";
    els.siteStatusActionBtn.onclick = () => {
      void quickAddHosts([state.currentTabHost], { preferSmartGroup: true });
    };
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

async function querySmartGroup(rawHost) {
  const host = normalizeHost(rawHost);
  if (!state.connected || !host) return null;
  try {
    const base = `http://127.0.0.1:${state.bridgePort}`;
    const res = await fetchJson(`${base}/api/v1/browser/match-group`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host }),
    });
    if (res.ok && res.data && res.data.group_id) {
      return res.data;
    }
  } catch {
    // Silent fallback
  }
  return null;
}

async function runSmartGroupMatch(rawHost) {
  if (!state.connected || state.userTouchedGroup || state.editingRule) return;
  const host = normalizeHost(rawHost);
  if (!host) {
    els.smartMatchBadge.classList.add("hidden");
    return;
  }
  const matched = await querySmartGroup(host);
  if (matched) {
    if (state.groups.some((g) => g.id === matched.group_id)) {
      els.groupSelect.value = matched.group_id;
      els.newGroupRow.classList.add("hidden");
    }
    const tag =
      matched.matched_by === "default"
        ? "默认分组"
        : `智能匹配 · ${matched.group_name}`;
    els.smartMatchBadge.textContent = tag;
    els.smartMatchBadge.title = matched.reason || tag;
    els.smartMatchBadge.classList.remove("hidden");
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
    state.levelBaseHost = clean;
    if (isIPv4(clean)) {
      els.condTypeSelect.value = "ip_cidr";
      els.condPatternInput.value = `${clean}/32`;
    } else {
      els.condTypeSelect.value = "domain_suffix";
      els.condPatternInput.value = `*.${extractApexDomain(clean)}`;
    }
    void runSmartGroupMatch(clean);
  }
  renderDomainLevelChips();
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
  state.levelBaseHost = normalizeHost(rule.pattern);

  if (rule.action === "direct") {
    renderChannelSelect(DIRECT_CHANNEL_VALUE);
  } else {
    renderChannelSelect(rule.target_id || (state.channels[0]?.id ?? ""));
  }

  renderGroupSelect(groupId);
  renderDomainLevelChips();
  switchTab("editor");
  updateSaveBtnState();
  els.condPatternInput.focus();
}

function toggleWildcardMode() {
  const raw = els.condPatternInput.value.trim();
  const type = els.condTypeSelect.value;
  const fallbackHost = state.levelBaseHost || state.currentTabHost || normalizeHost(raw);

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
  renderDomainLevelChips();
  updateSaveBtnState();
  scheduleSmartMatch(els.condPatternInput.value);
}

async function clearAddedHostsFromTab(hosts) {
  if (state.currentTabId === null || !hosts.length) return;
  const lowerSet = new Set(hosts.map((h) => normalizeHost(h)));
  state.failures = state.failures.filter((f) => !lowerSet.has(normalizeHost(f.host)));
  for (const h of lowerSet) {
    state.selectedFailures.delete(h);
  }
  try {
    await chrome.runtime.sendMessage({
      type: "REMOVE_TAB_FAILURE_HOSTS",
      tabId: state.currentTabId,
      hosts: Array.from(lowerSet),
    });
  } catch {
    // Ignore
  }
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
      showResultBanner("ok", `规则已更新（${res.data.group_name}）`, !state.autoReloadTab);
      enterCreateMode(null);
      await refreshBrowserState();
      maybeAutoReloadTab();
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
      await clearAddedHostsFromTab([normalizeHost(rawPattern)]);
      showResultBanner("ok", msg, !state.autoReloadTab);
      await refreshBrowserState();
      maybeAutoReloadTab();
    }
  } catch {
    showResultBanner("error", "无法连接本地客户端，请确认应用正在运行", false);
  } finally {
    state.submitting = false;
    updateSaveBtnState();
  }
}

async function quickAddHosts(hosts, { preferSmartGroup = true } = {}) {
  if (!state.connected || state.submitting || !hosts || hosts.length === 0) return;

  const channelVal = els.channelSelect.value;
  const isDirect = channelVal === DIRECT_CHANNEL_VALUE;
  const action = isDirect ? "direct" : "proxy";
  const targetId = isDirect ? null : channelVal || null;
  let groupVal = els.groupSelect.value;

  const seen = new Set();
  const rules = [];
  const cleanedHosts = [];
  for (const host of hosts) {
    const clean = normalizeHost(host);
    if (!clean) continue;
    cleanedHosts.push(clean);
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

  if (preferSmartGroup && !state.userTouchedGroup && cleanedHosts.length === 1) {
    const matched = await querySmartGroup(cleanedHosts[0]);
    if (matched?.group_id && state.groups.some((g) => g.id === matched.group_id)) {
      groupVal = matched.group_id;
    }
  }

  const payload = { target_id: targetId, rules };
  if (groupVal === NEW_GROUP_VALUE) {
    payload.new_group_name = els.newGroupInput.value.trim() || "浏览器分组";
  } else {
    payload.group_id = groupVal || state.defaultGroupId;
  }

  state.submitting = true;
  hideResultBanner();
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
      showResultBanner("error", res.data?.error || "写入规则失败", false);
      return;
    }
    await clearAddedHostsFromTab(cleanedHosts);
    const msg =
      rules.length === 1
        ? `已添加 ${rules[0].rule_type === "domain_suffix" ? `*.${rules[0].pattern}` : rules[0].pattern} 到「${res.data.group_name}」`
        : `已批量写入 ${res.data.added} 条，跳过重复 ${res.data.skipped_duplicates} 条（${res.data.group_name}）`;
    showResultBanner("ok", msg, !state.autoReloadTab);
    await refreshBrowserState();
    maybeAutoReloadTab();
  } catch {
    showResultBanner("error", "连接本地客户端失败", false);
  } finally {
    state.submitting = false;
    updateSaveBtnState();
  }
}

async function handleBatchAddFailures() {
  const unmatchedHosts = state.failures
    .filter((item) => {
      const m = findMatchingBrowserRule(item.host, item.sampleUrl);
      return !m || m.isDirect;
    })
    .map((item) => item.host);

  const targets =
    state.selectedFailures.size > 0
      ? Array.from(state.selectedFailures)
      : unmatchedHosts;
  await quickAddHosts(targets, { preferSmartGroup: false });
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

  const unmatchedCount = state.failures.filter((item) => {
    const m = findMatchingBrowserRule(item.host, item.sampleUrl);
    return !m || m.isDirect;
  }).length;
  const batchTargetCount =
    state.selectedFailures.size > 0 ? state.selectedFailures.size : unmatchedCount;
  els.batchAddFailuresBtn.classList.toggle("hidden", batchTargetCount === 0 || !state.connected);
  els.batchAddFailuresBtn.textContent =
    state.selectedFailures.size > 0
      ? `一键添加 (${state.selectedFailures.size})`
      : `一键添加全部 (${unmatchedCount})`;

  els.failureList.innerHTML = "";
  if (count === 0) {
    els.failureList.classList.add("hidden");
    els.emptyState.classList.remove("hidden");
    return;
  }

  els.failureList.classList.remove("hidden");
  els.emptyState.classList.add("hidden");

  for (const item of state.failures) {
    const match = state.connected ? findMatchingBrowserRule(item.host, item.sampleUrl) : null;
    const isCoveredProxy = Boolean(match && !match.isDirect);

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
      renderFailureList();
    });

    const hostSpan = document.createElement("span");
    hostSpan.className = "failure-host";
    hostSpan.textContent = item.host;
    hostSpan.title = item.sampleUrl || item.host;

    row.appendChild(cb);
    if (item.isMainFrame) {
      const mfTag = document.createElement("span");
      mfTag.className = "main-frame-tag";
      mfTag.textContent = "主页面";
      row.appendChild(mfTag);
    }
    row.appendChild(hostSpan);

    const meta = document.createElement("div");
    meta.className = "failure-meta";

    const errTag = document.createElement("span");
    errTag.className = `error-tag${item.error === "TIMEOUT_HANG" ? " tag-timeout" : ""}`;
    errTag.textContent =
      item.count > 1 ? `${formatErrorLabel(item.error)} ×${item.count}` : formatErrorLabel(item.error);
    meta.appendChild(errTag);

    if (isCoveredProxy) {
      const covTag = document.createElement("span");
      covTag.className = "error-tag tag-covered";
      covTag.textContent = "已配规则";
      covTag.title = `已命中规则 → ${match.targetName}`;
      meta.appendChild(covTag);
    }

    row.appendChild(meta);

    const actions = document.createElement("div");
    actions.className = "failure-actions";

    if (!isCoveredProxy) {
      const quickBtn = document.createElement("button");
      quickBtn.type = "button";
      quickBtn.className = "failure-quick-add-btn";
      quickBtn.textContent = "一键添加";
      quickBtn.disabled = !state.connected || state.submitting;
      quickBtn.title = `直接将 *.${extractApexDomain(item.host)} 添加到当前通道`;
      quickBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void quickAddHosts([item.host], { preferSmartGroup: true });
      });
      actions.appendChild(quickBtn);
    }

    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.className = "failure-pick-btn";
    pickBtn.textContent = "编辑";
    pickBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      enterCreateMode(item.host);
      els.condPatternInput.focus();
    });
    actions.appendChild(pickBtn);

    row.appendChild(actions);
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
    renderSiteStatusCard();
    renderFailureList();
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
    renderSiteStatusCard();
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
    state.currentTabUrl = tab.url || null;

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
    state.selectedFailures = new Set();

    const initialHost = failures[0]?.host || state.currentTabHost;
    if (initialHost && !els.condPatternInput.value.trim()) {
      enterCreateMode(initialHost);
    }
  } catch {
    state.failures = [];
    state.selectedFailures = new Set();
  }
  renderSiteStatusCard();
  renderFailureList();
}

function bindEvents() {
  els.proxyMasterToggle.addEventListener("change", () => {
    void toggleMasterProxy(els.proxyMasterToggle.checked);
  });

  els.autoReloadToggle.addEventListener("change", () => {
    state.autoReloadTab = els.autoReloadToggle.checked;
    void chrome.storage.local.set({
      [STORAGE_KEYS.AUTO_RELOAD]: state.autoReloadTab,
    });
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

  els.condTypeSelect.addEventListener("change", () => {
    renderDomainLevelChips();
    updateSaveBtnState();
  });

  els.condPatternInput.addEventListener("input", () => {
    const normalized = normalizeHost(els.condPatternInput.value);
    if (normalized && normalized.includes(".")) {
      state.levelBaseHost = normalized;
    }
    renderDomainLevelChips();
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
    const saved = await chrome.storage.local.get([
      STORAGE_KEYS.BRIDGE_PORT,
      STORAGE_KEYS.AUTO_RELOAD,
    ]);
    if (Number.isInteger(saved[STORAGE_KEYS.BRIDGE_PORT])) {
      state.bridgePort = saved[STORAGE_KEYS.BRIDGE_PORT];
    }
    if (typeof saved[STORAGE_KEYS.AUTO_RELOAD] === "boolean") {
      state.autoReloadTab = saved[STORAGE_KEYS.AUTO_RELOAD];
    }
  } catch {
    // Use defaults
  }
  els.portInput.value = String(state.bridgePort);
  els.autoReloadToggle.checked = state.autoReloadTab;

  await loadProxyState();
  await loadActiveTabAndFailures();
  await connectClient();
}

void init();
