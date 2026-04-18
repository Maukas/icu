"use strict";

const STORAGE_KEY = "icuConnectionGraphState";
const MAX_REQUESTS_PER_TAB = 800;
const MAX_TABS = 20;
const BLOCK_RULE_ID_START = 1000;
const AUTO_BLOCK_RULE_ID_START = 100000;
const IMPORTED_BLOCK_RULE_ID_START = 200000;
const CHROME_MAX_DYNAMIC_RULES = 30000;
const DYNAMIC_RULE_MARGIN_RATIO = 0.05;
const MAX_ACTIVE_BLOCK_RULES = Math.floor(CHROME_MAX_DYNAMIC_RULES * (1 - DYNAMIC_RULE_MARGIN_RATIO));
const SAVE_DELAY_MS = 500;
const WEB_URL_FILTER = { urls: ["http://*/*", "https://*/*"] };
const EASYLIST_SOURCES = [
  {
    id: "easylist",
    label: "EasyList",
    url: "https://easylist.to/easylist/easylist.txt"
  },
  {
    id: "easyprivacy",
    label: "EasyPrivacy",
    url: "https://easylist.to/easylist/easyprivacy.txt"
  }
];
const BLOCKED_RESOURCE_TYPES = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "other"
];
const BUILTIN_BLOCKLIST = [
  { host: "doubleclick.net", category: "ads" },
  { host: "googlesyndication.com", category: "ads" },
  { host: "googleadservices.com", category: "ads" },
  { host: "googletagservices.com", category: "ads" },
  { host: "adsrvr.org", category: "ads" },
  { host: "adnxs.com", category: "ads" },
  { host: "advertising.com", category: "ads" },
  { host: "adform.net", category: "ads" },
  { host: "adroll.com", category: "ads" },
  { host: "adsafeprotected.com", category: "ads" },
  { host: "bidswitch.net", category: "ads" },
  { host: "casalemedia.com", category: "ads" },
  { host: "criteo.com", category: "ads" },
  { host: "criteo.net", category: "ads" },
  { host: "lijit.com", category: "ads" },
  { host: "media.net", category: "ads" },
  { host: "openx.net", category: "ads" },
  { host: "outbrain.com", category: "ads" },
  { host: "pubmatic.com", category: "ads" },
  { host: "rubiconproject.com", category: "ads" },
  { host: "sharethrough.com", category: "ads" },
  { host: "smartadserver.com", category: "ads" },
  { host: "taboola.com", category: "ads" },
  { host: "triplelift.com", category: "ads" },
  { host: "yieldmo.com", category: "ads" },
  { host: "google-analytics.com", category: "tracker" },
  { host: "googletagmanager.com", category: "tracker" },
  { host: "hotjar.com", category: "tracker" },
  { host: "fullstory.com", category: "tracker" },
  { host: "mouseflow.com", category: "tracker" },
  { host: "quantserve.com", category: "tracker" },
  { host: "scorecardresearch.com", category: "tracker" },
  { host: "segment.io", category: "tracker" },
  { host: "mixpanel.com", category: "tracker" },
  { host: "amplitude.com", category: "tracker" },
  { host: "heap.io", category: "tracker" },
  { host: "optimizely.com", category: "tracker" },
  { host: "facebook.net", category: "tracker" },
  { host: "connect.facebook.net", category: "tracker" }
];
const BUILTIN_BLOCKLIST_BY_HOST = new Map(BUILTIN_BLOCKLIST.map((entry, index) => [
  entry.host,
  {
    ...entry,
    ruleId: AUTO_BLOCK_RULE_ID_START + index
  }
]));

let state = {
  tabs: {},
  blockedHosts: {},
  allowedHosts: {},
  importedHosts: {},
  importedMeta: null,
  autoBlockEnabled: false,
  paused: false,
  updatedAt: Date.now()
};

const pendingRequests = new Map();
let saveTimer = null;
let stateReady = initializeState();

function sendRuntimeMessage(message) {
  chrome.runtime.sendMessage(message).catch(() => undefined);
}

async function initializeState() {
  await restoreState();
  await syncBlockRules().catch(() => undefined);
}

function restoreState() {
  return chrome.storage.local.get(STORAGE_KEY).then((stored) => {
    const nextState = stored[STORAGE_KEY];
    if (nextState && typeof nextState === "object") {
      state = {
        tabs: nextState.tabs && typeof nextState.tabs === "object" ? nextState.tabs : {},
        blockedHosts: normalizeBlockedHosts(nextState.blockedHosts),
        allowedHosts: normalizeAllowedHosts(nextState.allowedHosts),
        importedHosts: normalizeImportedHosts(nextState.importedHosts),
        importedMeta: normalizeImportedMeta(nextState.importedMeta),
        autoBlockEnabled: Boolean(nextState.autoBlockEnabled),
        paused: Boolean(nextState.paused),
        updatedAt: nextState.updatedAt || Date.now()
      };
    }
  }).catch(() => {
    state = { tabs: {}, blockedHosts: {}, allowedHosts: {}, importedHosts: {}, importedMeta: null, autoBlockEnabled: false, paused: false, updatedAt: Date.now() };
  });
}

function scheduleSave() {
  state.updatedAt = Date.now();
  if (saveTimer) {
    clearTimeout(saveTimer);
  }
  saveTimer = setTimeout(() => {
    saveTimer = null;
    chrome.storage.local.set({ [STORAGE_KEY]: state }).catch(() => undefined);
  }, SAVE_DELAY_MS);
}

function normalizeHost(hostname) {
  if (!hostname) {
    return "";
  }
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

function normalizeBlockedHost(value) {
  if (!value || typeof value !== "string") {
    return "";
  }

  const raw = value.trim().toLowerCase().replace(/^\*\./, "");
  if (!raw || raw === "__navigation__") {
    return "";
  }

  if (raw.includes("://")) {
    return getHost(raw);
  }

  try {
    return normalizeHost(new URL(`https://${raw}`).hostname);
  } catch {
    return "";
  }
}

function normalizeBlockedHosts(value) {
  const blockedHosts = {};
  const entries = Array.isArray(value)
    ? value.map((host) => [host, { host }])
    : Object.entries(value || {});

  entries.forEach(([key, entry]) => {
    const host = normalizeBlockedHost((entry && entry.host) || key);
    if (!host) {
      return;
    }
    const ruleId = Number(entry && entry.ruleId);
    blockedHosts[host] = {
      host,
      ruleId: Number.isFinite(ruleId) && ruleId >= BLOCK_RULE_ID_START ? ruleId : getNextRuleId(blockedHosts),
      createdAt: Number(entry && entry.createdAt) || Date.now()
    };
  });

  return blockedHosts;
}

function normalizeAllowedHosts(value) {
  const allowedHosts = {};
  const entries = Array.isArray(value) ? value : Object.keys(value || {});

  entries.forEach((key) => {
    const host = normalizeBlockedHost(key);
    if (host) {
      allowedHosts[host] = {
        host,
        createdAt: Number(value && value[key] && value[key].createdAt) || Date.now()
      };
    }
  });

  return allowedHosts;
}

function normalizeImportedHosts(value) {
  const importedHosts = {};
  const entries = Array.isArray(value)
    ? value.map((host) => [host, { host }])
    : Object.entries(value || {});

  entries.slice(0, MAX_ACTIVE_BLOCK_RULES).forEach(([key, entry], index) => {
    const host = normalizeBlockedHost((entry && entry.host) || key);
    if (!isValidImportedHost(host)) {
      return;
    }
    const ruleId = Number(entry && entry.ruleId);
    importedHosts[host] = {
      host,
      ruleId: Number.isFinite(ruleId) && ruleId >= IMPORTED_BLOCK_RULE_ID_START ? ruleId : IMPORTED_BLOCK_RULE_ID_START + index,
      category: "imported",
      importedAt: Number(entry && entry.importedAt) || Date.now()
    };
  });

  return importedHosts;
}

function normalizeImportedMeta(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  return {
    importedAt: Number(value.importedAt) || 0,
    hostCount: Number(value.hostCount) || 0,
    parsedHostCount: Number(value.parsedHostCount) || 0,
    truncated: Boolean(value.truncated),
    maxDynamicRules: Number(value.maxDynamicRules) || CHROME_MAX_DYNAMIC_RULES,
    ruleBudget: Number(value.ruleBudget) || MAX_ACTIVE_BLOCK_RULES,
    marginRatio: Number(value.marginRatio) || DYNAMIC_RULE_MARGIN_RATIO,
    reservedRuleCount: Number(value.reservedRuleCount) || 0,
    sources: Array.isArray(value.sources) ? value.sources : [],
    error: typeof value.error === "string" ? value.error : ""
  };
}

function getHost(value) {
  if (!value || typeof value !== "string") {
    return "";
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return normalizeHost(url.hostname);
  } catch {
    return "";
  }
}

function getOrigin(value) {
  if (!value || typeof value !== "string") {
    return "";
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return "";
    }
    return url.origin;
  } catch {
    return "";
  }
}

function isWebUrl(value) {
  return Boolean(getHost(value));
}

function sameSite(a, b) {
  if (!a || !b) {
    return false;
  }
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

function getBlockedHosts() {
  return Object.keys(getBudgetedActiveBlockEntries()).sort();
}

function getManualBlockedHosts() {
  return Object.keys(state.blockedHosts || {}).sort();
}

function getAutoBlockedHosts() {
  if (!state.autoBlockEnabled) {
    return [];
  }

  return Object.values(getBudgetedActiveBlockEntries())
    .filter((entry) => entry.source === "auto" || entry.source === "imported")
    .map((entry) => entry.host)
    .sort();
}

function getImportedHostCount() {
  return Object.keys(state.importedHosts || {}).length;
}

function getAllowedHosts() {
  return Object.keys(state.allowedHosts || {}).sort();
}

function isBlockedHost(host) {
  return Boolean(getMatchingActiveBlockEntry(host));
}

function isAutoBlockedHost(host) {
  const autoHost = getMatchingAutomaticHost(host);
  return Boolean(autoHost && state.autoBlockEnabled && !state.allowedHosts[autoHost]);
}

function hostMatches(host, blockedHost) {
  return Boolean(host && blockedHost && (host === blockedHost || host.endsWith(`.${blockedHost}`)));
}

function getMatchingBuiltinHost(host) {
  const normalizedHost = normalizeBlockedHost(host);
  if (!normalizedHost) {
    return "";
  }
  if (BUILTIN_BLOCKLIST_BY_HOST.has(normalizedHost)) {
    return normalizedHost;
  }
  return BUILTIN_BLOCKLIST.find((entry) => hostMatches(normalizedHost, entry.host))?.host || "";
}

function getMatchingImportedHost(host) {
  const normalizedHost = normalizeBlockedHost(host);
  if (!normalizedHost) {
    return "";
  }
  if (state.importedHosts[normalizedHost]) {
    return normalizedHost;
  }
  return Object.keys(state.importedHosts || {}).find((entryHost) => hostMatches(normalizedHost, entryHost)) || "";
}

function getMatchingAutomaticHost(host) {
  return getMatchingBuiltinHost(host) || getMatchingImportedHost(host);
}

function getMatchingManualHost(host) {
  const normalizedHost = normalizeBlockedHost(host);
  if (!normalizedHost) {
    return "";
  }
  if (state.blockedHosts[normalizedHost]) {
    return normalizedHost;
  }
  return Object.keys(state.blockedHosts || {}).find((blockedHost) => hostMatches(normalizedHost, blockedHost)) || "";
}

function getMatchingActiveBlockEntry(host) {
  const normalizedHost = normalizeBlockedHost(host);
  if (!normalizedHost) {
    return null;
  }
  const entries = getBudgetedActiveBlockEntries();
  if (entries[normalizedHost]) {
    return entries[normalizedHost];
  }
  const blockedHost = Object.keys(entries).find((entryHost) => hostMatches(normalizedHost, entryHost));
  return blockedHost ? entries[blockedHost] : null;
}

function getNextRuleId(source = state.blockedHosts) {
  const maxRuleId = Object.values(source || {}).reduce((max, entry) => {
    const ruleId = Number(entry && entry.ruleId);
    return Number.isFinite(ruleId) ? Math.max(max, ruleId) : max;
  }, BLOCK_RULE_ID_START - 1);
  return maxRuleId + 1;
}

function createBlockRule(entry) {
  const condition = {
    requestDomains: [entry.host],
    resourceTypes: BLOCKED_RESOURCE_TYPES
  };
  if (entry.domainType) {
    condition.domainType = entry.domainType;
  }

  return {
    id: entry.ruleId,
    priority: 1,
    action: { type: "block" },
    condition
  };
}

function getActiveBlockEntries() {
  const entries = {};
  Object.values(state.blockedHosts || {}).forEach((entry) => {
    entries[entry.host] = {
      ...entry,
      source: "manual"
    };
  });

  if (state.autoBlockEnabled) {
    BUILTIN_BLOCKLIST_BY_HOST.forEach((entry, host) => {
      if (!state.allowedHosts[host] && !entries[host]) {
        entries[host] = {
          host,
          ruleId: entry.ruleId,
          category: entry.category,
          source: "auto"
        };
      }
    });

    Object.values(state.importedHosts || {}).forEach((entry) => {
      if (!state.allowedHosts[entry.host] && !entries[entry.host]) {
        entries[entry.host] = {
          ...entry,
          source: "imported"
        };
      }
    });
  }

  return entries;
}

function getBudgetedActiveBlockEntries() {
  const budgetedEntries = {};
  Object.entries(getActiveBlockEntries())
    .slice(0, MAX_ACTIVE_BLOCK_RULES)
    .forEach(([host, entry]) => {
      budgetedEntries[host] = entry;
    });
  return budgetedEntries;
}

function getImportedHostBudget() {
  const reservedHosts = new Set(Object.keys(state.blockedHosts || {}));
  BUILTIN_BLOCKLIST_BY_HOST.forEach((entry, host) => {
    if (!state.allowedHosts[host]) {
      reservedHosts.add(host);
    }
  });
  return Math.max(0, MAX_ACTIVE_BLOCK_RULES - reservedHosts.size);
}

async function syncBlockRules() {
  const rules = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = rules.map((rule) => rule.id);
  const addRules = Object.values(getBudgetedActiveBlockEntries()).map(createBlockRule);
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

async function blockHost(value) {
  const host = normalizeBlockedHost(value);
  if (!host) {
    throw new Error("Invalid host");
  }
  const autoHost = getMatchingAutomaticHost(host);
  delete state.allowedHosts[host];
  if (autoHost) {
    delete state.allowedHosts[autoHost];
  }
  if (!state.blockedHosts[host]) {
    state.blockedHosts[host] = {
      host,
      ruleId: getNextRuleId(),
      createdAt: Date.now()
    };
  }
  await syncBlockRules();
  scheduleSave();
  sendRuntimeMessage(createBlockRulesMessage());
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return host;
}

async function unblockHost(value) {
  const host = normalizeBlockedHost(value);
  if (!host) {
    throw new Error("Invalid host");
  }
  const manualHost = getMatchingManualHost(host);
  const autoHost = getMatchingAutomaticHost(host);

  if (manualHost) {
    delete state.blockedHosts[manualHost];
  }
  if (state.autoBlockEnabled && autoHost) {
    state.allowedHosts[autoHost] = {
      host: autoHost,
      createdAt: Date.now()
    };
  }
  await syncBlockRules();
  scheduleSave();
  sendRuntimeMessage(createBlockRulesMessage());
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return manualHost || autoHost || host;
}

async function setAutoBlockEnabled(enabled) {
  state.autoBlockEnabled = Boolean(enabled);
  await syncBlockRules();
  scheduleSave();
  sendRuntimeMessage(createBlockRulesMessage());
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return state.autoBlockEnabled;
}

async function importEasyLists() {
  const importedAt = Date.now();
  const hostSources = new Map();
  const sources = [];
  const previousImportedHosts = state.importedHosts;
  const previousImportedMeta = state.importedMeta;
  const previousAutoBlockEnabled = state.autoBlockEnabled;

  for (const source of EASYLIST_SOURCES) {
    const response = await fetch(source.url, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`${source.label}: HTTP ${response.status}`);
    }

    const text = await response.text();
    const parsedHosts = parseAdblockDomainRules(text);
    parsedHosts.forEach((host) => {
      if (!hostSources.has(host)) {
        hostSources.set(host, new Set());
      }
      hostSources.get(host).add(source.id);
    });
    sources.push({
      id: source.id,
      label: source.label,
      url: source.url,
      parsedHostCount: parsedHosts.length
    });
  }

  const allHosts = Array.from(hostSources.keys()).sort();
  const importedHostBudget = getImportedHostBudget();
  const selectedHosts = allHosts.slice(0, importedHostBudget);
  const importedHosts = {};

  selectedHosts.forEach((host, index) => {
    importedHosts[host] = {
      host,
      ruleId: IMPORTED_BLOCK_RULE_ID_START + index,
      category: "imported",
      lists: Array.from(hostSources.get(host) || []),
      importedAt
    };
  });

  state.importedHosts = importedHosts;
  state.importedMeta = {
    importedAt,
    hostCount: selectedHosts.length,
    parsedHostCount: allHosts.length,
    truncated: allHosts.length > selectedHosts.length,
    maxDynamicRules: CHROME_MAX_DYNAMIC_RULES,
    ruleBudget: MAX_ACTIVE_BLOCK_RULES,
    marginRatio: DYNAMIC_RULE_MARGIN_RATIO,
    reservedRuleCount: MAX_ACTIVE_BLOCK_RULES - importedHostBudget,
    sources,
    error: ""
  };
  state.autoBlockEnabled = true;
  try {
    await syncBlockRules();
  } catch (error) {
    state.importedHosts = previousImportedHosts;
    state.importedMeta = previousImportedMeta;
    state.autoBlockEnabled = previousAutoBlockEnabled;
    await syncBlockRules().catch(() => undefined);
    throw error;
  }
  scheduleSave();
  sendRuntimeMessage(createBlockRulesMessage());
  sendRuntimeMessage({ type: "GRAPH_UPDATED" });
  return state.importedMeta;
}

function parseAdblockDomainRules(text) {
  const hosts = new Set();

  (text || "").split(/\r?\n/).forEach((rawLine) => {
    const host = parseAdblockDomainRule(rawLine);
    if (host) {
      hosts.add(host);
    }
  });

  return Array.from(hosts);
}

function parseAdblockDomainRule(rawLine) {
  const line = String(rawLine || "").trim();
  if (!line || line.startsWith("!") || line.startsWith("[") || line.startsWith("@@")) {
    return "";
  }
  if (line.includes("##") || line.includes("#@#") || line.includes("#?#") || line.includes("#$#")) {
    return "";
  }
  if (!line.startsWith("||")) {
    return "";
  }

  const optionsIndex = line.indexOf("$");
  const filter = optionsIndex === -1 ? line : line.slice(0, optionsIndex);
  const options = optionsIndex === -1 ? "" : line.slice(optionsIndex + 1).toLowerCase();
  if (options.includes("badfilter") || options.includes("domain=") || options.includes("~third-party")) {
    return "";
  }

  const pattern = filter.slice(2);
  const separatorIndex = pattern.search(/[\/\^\*\?\|]/);
  const host = separatorIndex === -1 ? pattern : pattern.slice(0, separatorIndex);
  const separator = separatorIndex === -1 ? "" : pattern[separatorIndex];

  if (separator && separator !== "^") {
    return "";
  }

  const normalizedHost = normalizeBlockedHost(host);
  return isValidImportedHost(normalizedHost) ? normalizedHost : "";
}

function isValidImportedHost(host) {
  if (!host || host.length > 253 || !host.includes(".")) {
    return false;
  }
  if (!/^[a-z0-9.-]+$/.test(host) || host.includes("..") || host.startsWith(".") || host.endsWith(".")) {
    return false;
  }
  return host.split(".").every((part) => {
    return part.length > 0 && part.length <= 63 && !part.startsWith("-") && !part.endsWith("-");
  });
}

function getBlockRulesPayload() {
  return {
    autoBlockEnabled: state.autoBlockEnabled,
    autoBlocklistSize: BUILTIN_BLOCKLIST.length + getImportedHostCount(),
    autoBlockedHosts: getAutoBlockedHosts(),
    blockedHosts: getBlockedHosts(),
    manualBlockedHosts: getManualBlockedHosts(),
    allowedHosts: getAllowedHosts(),
    importedHostCount: getImportedHostCount(),
    importedMeta: state.importedMeta,
    maxDynamicRules: CHROME_MAX_DYNAMIC_RULES,
    ruleBudget: MAX_ACTIVE_BLOCK_RULES
  };
}

function createBlockRulesMessage() {
  return {
    type: "BLOCK_RULES_UPDATED",
    ...getBlockRulesPayload()
  };
}

function makeGraph(tabId, pageUrl = "", title = "") {
  const pageHost = getHost(pageUrl);
  const graph = {
    tabId,
    title: title || "",
    pageUrl: pageUrl || "",
    pageHost,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    totalRequests: 0,
    failedRequests: 0,
    firstPartyRequests: 0,
    thirdPartyRequests: 0,
    nodes: {},
    links: {},
    requests: []
  };

  if (pageHost) {
    ensureNode(graph, pageHost, "page", pageUrl);
  }

  return graph;
}

function getGraph(tabId, pageUrl = "", title = "") {
  if (!state.tabs[tabId]) {
    state.tabs[tabId] = makeGraph(tabId, pageUrl, title);
    pruneTabs();
  }

  const graph = state.tabs[tabId];
  if (title && graph.title !== title) {
    graph.title = title;
  }
  if (pageUrl && isWebUrl(pageUrl) && graph.pageUrl !== pageUrl) {
    graph.pageUrl = pageUrl;
    graph.pageHost = getHost(pageUrl);
    ensureNode(graph, graph.pageHost, "page", pageUrl);
  }

  return graph;
}

function resetGraph(tabId, pageUrl = "", title = "") {
  state.tabs[tabId] = makeGraph(tabId, pageUrl, title);
  pruneTabs();
  scheduleSave();
  sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId });
  return state.tabs[tabId];
}

function ensureNode(graph, id, role = "domain", url = "") {
  if (!id) {
    return null;
  }
  if (!graph.nodes[id]) {
    graph.nodes[id] = {
      id,
      label: id === "__navigation__" ? "Navigation" : id,
      role,
      url: url || "",
      origin: getOrigin(url),
      count: 0,
      failed: 0,
      firstSeen: Date.now(),
      lastSeen: Date.now(),
      methods: {},
      resourceTypes: {},
      statusGroups: {}
    };
  }

  const node = graph.nodes[id];
  if (role === "page") {
    node.role = "page";
  }
  if (url && !node.url) {
    node.url = url;
    node.origin = getOrigin(url);
  }
  return node;
}

function statusGroup(statusCode) {
  if (!statusCode) {
    return "error";
  }
  return `${Math.floor(statusCode / 100)}xx`;
}

function bumpMetric(bucket, key, amount = 1) {
  const metricKey = key || "unknown";
  bucket[metricKey] = (bucket[metricKey] || 0) + amount;
}

function linkKey(source, target) {
  return `${source} -> ${target}`;
}

function pickSourceHost(details, graph, pending) {
  const pendingSource = pending && pending.sourceHost;
  const initiatorHost = getHost(details.initiator);
  const documentHost = getHost(details.documentUrl);
  const parentHost = getHost(details.parentFrameUrl);

  if (pendingSource) {
    return pendingSource;
  }
  if (initiatorHost) {
    return initiatorHost;
  }
  if (documentHost) {
    return documentHost;
  }
  if (parentHost) {
    return parentHost;
  }
  if (details.type === "main_frame") {
    return "__navigation__";
  }
  return graph.pageHost || "__navigation__";
}

function requestKey(details) {
  return `${details.tabId}:${details.requestId}`;
}

function clearPendingRequestsForTab(tabId) {
  Array.from(pendingRequests.keys()).forEach((key) => {
    if (key.startsWith(`${tabId}:`)) {
      pendingRequests.delete(key);
    }
  });
}

function clearAllPendingRequests() {
  pendingRequests.clear();
}

function recordRequest(details, extra = {}) {
  if (state.paused || details.tabId < 0 || !isWebUrl(details.url)) {
    return;
  }

  const pendingKey = requestKey(details);
  const pending = pendingRequests.get(pendingKey);
  pendingRequests.delete(pendingKey);

  const targetHost = getHost(details.url);
  if (!targetHost) {
    return;
  }

  const graph = getGraph(details.tabId);
  if (!graph.pageHost && details.type === "main_frame") {
    graph.pageUrl = details.url;
    graph.pageHost = targetHost;
    ensureNode(graph, targetHost, "page", details.url);
  }

  const sourceHost = pickSourceHost(details, graph, pending);
  const isFailed = Boolean(extra.error);
  const method = details.method || (pending && pending.method) || "GET";
  const resourceType = details.type || (pending && pending.resourceType) || "other";
  const status = extra.statusCode || details.statusCode || 0;
  const startedAt = pending && pending.startedAt ? pending.startedAt : details.timeStamp;
  const duration = startedAt ? Math.max(0, Math.round(details.timeStamp - startedAt)) : 0;
  const firstParty = sameSite(targetHost, graph.pageHost);
  const now = Date.now();

  const sourceNode = ensureNode(graph, sourceHost, sourceHost === "__navigation__" ? "source" : "domain");
  const targetNode = ensureNode(graph, targetHost, firstParty ? "first-party" : "third-party", details.url);
  const key = linkKey(sourceHost, targetHost);

  if (!graph.links[key]) {
    graph.links[key] = {
      id: key,
      source: sourceHost,
      target: targetHost,
      count: 0,
      failed: 0,
      methods: {},
      resourceTypes: {},
      statusGroups: {},
      firstSeen: now,
      lastSeen: now
    };
  }

  const link = graph.links[key];
  link.count += 1;
  link.lastSeen = now;
  graph.totalRequests += 1;
  graph.updatedAt = now;

  sourceNode.count += 1;
  sourceNode.lastSeen = now;
  targetNode.count += 1;
  targetNode.lastSeen = now;
  link.count = Math.max(link.count, 1);

  bumpMetric(sourceNode.methods, method);
  bumpMetric(targetNode.methods, method);
  bumpMetric(link.methods, method);
  bumpMetric(sourceNode.resourceTypes, resourceType);
  bumpMetric(targetNode.resourceTypes, resourceType);
  bumpMetric(link.resourceTypes, resourceType);
  bumpMetric(sourceNode.statusGroups, statusGroup(status));
  bumpMetric(targetNode.statusGroups, statusGroup(status));
  bumpMetric(link.statusGroups, statusGroup(status));

  if (firstParty) {
    graph.firstPartyRequests += 1;
  } else {
    graph.thirdPartyRequests += 1;
  }

  if (isFailed || status >= 400) {
    graph.failedRequests += 1;
    sourceNode.failed += 1;
    targetNode.failed += 1;
    link.failed += 1;
  }

  graph.requests.unshift({
    id: details.requestId,
    url: details.url,
    source: sourceHost,
    target: targetHost,
    method,
    resourceType,
    status,
    error: extra.error || "",
    duration,
    firstParty,
    timestamp: now
  });

  if (graph.requests.length > MAX_REQUESTS_PER_TAB) {
    graph.requests.length = MAX_REQUESTS_PER_TAB;
  }

  scheduleSave();
  sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId: details.tabId });
}

function pruneTabs() {
  const entries = Object.entries(state.tabs);
  if (entries.length <= MAX_TABS) {
    return;
  }

  entries
    .sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0))
    .slice(0, entries.length - MAX_TABS)
    .forEach(([tabId]) => {
      delete state.tabs[tabId];
    });
}

function getSerializableGraph(tabId) {
  const graph = state.tabs[tabId];
  return annotateGraph(graph ? structuredClone(graph) : makeGraph(tabId));
}

function getAllGraphs() {
  return Object.values(state.tabs)
    .map((graph) => annotateGraph(structuredClone(graph)))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function annotateGraph(graph) {
  graph.blockedHosts = getBlockedHosts();
  graph.manualBlockedHosts = getManualBlockedHosts();
  graph.autoBlockedHosts = getAutoBlockedHosts();
  graph.allowedHosts = getAllowedHosts();
  graph.autoBlockEnabled = state.autoBlockEnabled;
  graph.autoBlocklistSize = BUILTIN_BLOCKLIST.length + getImportedHostCount();
  graph.importedHostCount = getImportedHostCount();
  graph.importedMeta = state.importedMeta;
  graph.maxDynamicRules = CHROME_MAX_DYNAMIC_RULES;
  graph.ruleBudget = MAX_ACTIVE_BLOCK_RULES;
  Object.values(graph.nodes || {}).forEach((node) => {
    node.blocked = isBlockedHost(node.id);
    node.autoBlocked = isAutoBlockedHost(node.id);
  });
  (graph.requests || []).forEach((request) => {
    request.blocked = isBlockedHost(request.target);
    request.autoBlocked = isAutoBlockedHost(request.target);
  });
  return graph;
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  stateReady.then(() => {
    if (state.paused || details.tabId < 0 || !isWebUrl(details.url)) {
      return;
    }

    if (details.type === "main_frame") {
      resetGraph(details.tabId, details.url);
    }

    const pageGraph = getGraph(details.tabId);
    pendingRequests.set(requestKey(details), {
      startedAt: details.timeStamp,
      method: details.method || "GET",
      resourceType: details.type || "other",
      sourceHost: getHost(details.initiator) || getHost(details.documentUrl) || getHost(details.parentFrameUrl) || (details.type === "main_frame" ? "__navigation__" : pageGraph.pageHost)
    });

    if (pendingRequests.size > 3000) {
      const staleKeys = Array.from(pendingRequests.keys()).slice(0, 500);
      staleKeys.forEach((key) => pendingRequests.delete(key));
    }
  });
}, WEB_URL_FILTER);

chrome.webRequest.onCompleted.addListener((details) => {
  stateReady.then(() => recordRequest(details));
}, WEB_URL_FILTER);

chrome.webRequest.onErrorOccurred.addListener((details) => {
  stateReady.then(() => recordRequest(details, { error: details.error || "Network error" }));
}, WEB_URL_FILTER);

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  stateReady.then(() => {
    const graph = state.tabs[tabId];
    if (!graph) {
      return;
    }
    if (changeInfo.title && graph.title !== changeInfo.title) {
      graph.title = changeInfo.title;
      graph.updatedAt = Date.now();
      scheduleSave();
    }
    if (changeInfo.url && isWebUrl(changeInfo.url)) {
      graph.pageUrl = changeInfo.url;
      graph.pageHost = getHost(changeInfo.url);
      ensureNode(graph, graph.pageHost, "page", changeInfo.url);
      graph.updatedAt = Date.now();
      scheduleSave();
    }
    if (tab && tab.title && graph.title !== tab.title) {
      graph.title = tab.title;
      graph.updatedAt = Date.now();
      scheduleSave();
    }
  });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  stateReady.then(() => {
    delete state.tabs[tabId];
    scheduleSave();
    sendRuntimeMessage({ type: "GRAPH_UPDATED", tabId });
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  stateReady.then(async () => {
    const type = message && message.type;

    if (type === "GET_GRAPH") {
      sendResponse({
        ok: true,
        graph: getSerializableGraph(message.tabId),
        paused: state.paused,
        ...getBlockRulesPayload()
      });
      return;
    }

    if (type === "GET_ALL_GRAPHS") {
      sendResponse({
        ok: true,
        graphs: getAllGraphs(),
        paused: state.paused,
        ...getBlockRulesPayload()
      });
      return;
    }

    if (type === "CLEAR_TAB") {
      const graph = resetGraph(message.tabId, message.pageUrl || "", message.title || "");
      clearPendingRequestsForTab(message.tabId);
      sendResponse({ ok: true, graph: annotateGraph(structuredClone(graph)), paused: state.paused, ...getBlockRulesPayload() });
      return;
    }

    if (type === "CLEAR_ALL") {
      state.tabs = {};
      clearAllPendingRequests();
      scheduleSave();
      sendRuntimeMessage({ type: "GRAPH_UPDATED" });
      sendResponse({ ok: true, graphs: [], paused: state.paused, ...getBlockRulesPayload() });
      return;
    }

    if (type === "SET_PAUSED") {
      state.paused = Boolean(message.paused);
      if (state.paused) {
        clearAllPendingRequests();
      }
      scheduleSave();
      sendRuntimeMessage({ type: "GRAPH_UPDATED" });
      sendResponse({ ok: true, paused: state.paused });
      return;
    }

    if (type === "BLOCK_HOST") {
      const host = await blockHost(message.host);
      sendResponse({ ok: true, host, ...getBlockRulesPayload() });
      return;
    }

    if (type === "UNBLOCK_HOST") {
      const host = await unblockHost(message.host);
      sendResponse({ ok: true, host, ...getBlockRulesPayload() });
      return;
    }

    if (type === "SET_AUTO_BLOCK_ENABLED") {
      const autoBlockEnabled = await setAutoBlockEnabled(message.enabled);
      sendResponse({ ok: true, autoBlockEnabled, ...getBlockRulesPayload() });
      return;
    }

    if (type === "IMPORT_EASYLISTS") {
      const importedMeta = await importEasyLists();
      sendResponse({ ok: true, importedMeta, ...getBlockRulesPayload() });
      return;
    }

    if (type === "OPEN_DASHBOARD") {
      const tabId = Number.isFinite(message.tabId) ? String(message.tabId) : "";
      const url = chrome.runtime.getURL(`src/dashboard/dashboard.html${tabId ? `?tabId=${encodeURIComponent(tabId)}` : ""}`);
      await chrome.tabs.create({ url });
      sendResponse({ ok: true });
      return;
    }

    sendResponse({ ok: false, error: "Unknown message type" });
  }).catch((error) => {
    sendResponse({ ok: false, error: error.message });
  });

  return true;
});
